package com.tangzhuo.zcode.engine

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.os.Bundle
import android.os.Parcel
import android.os.SystemClock
import android.system.Os
import android.util.Log
import com.tangzhuo.zcode.notify.NotificationUiState
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom

sealed interface EngineState {
    /** 已请求启动，等待服务端开始监听。 */
    data object Starting : EngineState

    /** 服务端已就绪：回环地址、端口和访问令牌，界面用它连接。 */
    data class Ready(
        val host: String,
        val port: Int,
        val token: String,
        val version: String,
        /** 内置浏览器的桥（engine/browser-bridge.mjs）的端口和令牌；没有就是 0 和空串。 */
        val browserPort: Int = 0,
        val browserToken: String = "",
        /** 内置 Python 的桥（engine/python-bridge.mjs）的端口和令牌；没有就是 0 和空串。 */
        val pythonPort: Int = 0,
        val pythonToken: String = "",
        /** 终端网关（engine/terminal-gateway.mjs）的端口和令牌；没有就是 0 和空串。 */
        val terminalPort: Int = 0,
        val terminalToken: String = "",
        /** 无线调试在引擎里的接口（engine/adbwifi/http.mjs）：设置页拿它去配对、忘记、看状态；没起来就是 0 和空串。 */
        val adbwPort: Int = 0,
        val adbwToken: String = "",
        /** CLI（engine/cli/http.mjs，1.6.6）：端口和给模型用的令牌来自状态文件；设置页改用独立的 [cliAdminToken]。 */
        val cliPort: Int = 0,
        val cliToken: String = "",
        /** 媒体的桥（engine/media-bridge.mjs，1.6.6）：界面进程用它把 :media 拉起来；没起来就是 0 和空串。 */
        val mediaPort: Int = 0,
        val mediaToken: String = "",
        /** CLI 管理接口（`/cli/` 路径，1.6.7）的独立令牌：界面进程经 Intent 交给引擎，再经秘密目录里的临时文件交给引擎读一次（读后即删），不进环境变量。 */
        val cliAdminToken: String = "",
        /** 普通 python_run worker 连 Python 桥的专属令牌（来自秘密状态文件 pythonBridge.pythonWorkerToken，不给 UI 桥本身用）。 */
        val pythonWorkerToken: String = "",
    ) : EngineState {
        val httpUrl: String get() = "http://$host:$port"
    }

    /**
     * 启动失败（熔断触发、内层 FGS 拒绝或明确不可自动恢复的安装/启动失败）：[reason] 给用户看。
     * 不携带任何端口或 token，不自动重启，由设置页 / 启动屏提供手动重试。
     */
    data class Failed(val reason: String) : EngineState

    /** 引擎没在运行。[reason] 给用户看；[autoRestart] 为 true 表示控制器会按退避自动重启。 */
    data class Down(val reason: String?, val autoRestart: Boolean) : EngineState
}

/** 熔断器决策（纯 Kotlin，可 JVM 单测）：10 分钟窗口内连续失败超过 [maxFailures] 次后停止自动重启。 */
internal data class BreakerDecision(val autoRestart: Boolean, val retryDelayMs: Long, val failureCount: Int)

internal class EngineCircuitBreaker(
    private val maxFailures: Int = 3,
    private val windowMs: Long = 10 * 60_000L,
) {
    private var failures = 0
    private var firstFailureAt = 0L

    @Synchronized
    fun recordFailure(nowMs: Long): BreakerDecision {
        if (nowMs - firstFailureAt > windowMs) {
            failures = 0
            firstFailureAt = nowMs
        }
        failures++
        if (failures > maxFailures) {
            return BreakerDecision(autoRestart = false, retryDelayMs = 0L, failureCount = failures)
        }
        return BreakerDecision(
            autoRestart = true,
            retryDelayMs = 1_000L shl (failures - 1),
            failureCount = failures,
        )
    }

    @Synchronized
    fun reset() {
        failures = 0
        firstFailureAt = 0L
    }
}

/**
 * 界面进程里的引擎管理器：拉起 :engine 进程、等待服务端就绪、异常退出后按退避重启。
 *
 * 两个进程只通过文件交接：引擎入口在服务端开始监听后写 `run/private/engine-status.json`（地址、端口、令牌），
 * 进程结束时写 `logs/last-exit.txt`。对 :engine 只绑定不带 BIND_AUTO_CREATE —— 引擎崩溃后系统
 * 不会自己把服务重建起来（重建出来的进程里没有 Node），重启完全由这里掌握。
 */
class EngineController(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _state = MutableStateFlow<EngineState>(EngineState.Down(null, autoRestart = false))
    val state: StateFlow<EngineState> = _state.asStateFlow()

    private var bound = false
    private var wantRunning = false
    private var startedAt = 0L
    private var pollJob: Job? = null
    private var restartJob: Job? = null
    private val breaker = EngineCircuitBreaker(BREAKER_COUNT, BREAKER_WINDOW_MS)

    /** CLI 管理令牌（32 字节 hex）：界面进程启动时生成，经 Intent 传给 EngineService（由它写进秘密目录的临时文件交给引擎读一次）。 */
    private var cliAdminToken: String = generateCliAdminToken()

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            // 如果 `:engine` 在界面进程被回收期间一直活着，这里把引擎实际拿着的那把管理令牌同步回来。
            val runningToken = fetchCliAdminToken(service)
            if (!runningToken.isNullOrBlank() && runningToken != cliAdminToken) {
                cliAdminToken = runningToken
                val current = _state.value
                if (current is EngineState.Ready) {
                    _state.value = current.copy(cliAdminToken = runningToken)
                }
            }
        }

        /** 只在 :engine 进程意外消失时被调用（正常 unbind 不会）。 */
        override fun onServiceDisconnected(name: ComponentName?) = onEngineLost()
    }

    /** 确保引擎在运行：已经在跑就直接报告就绪，否则拉起并等待。 */
    fun start() {
        wantRunning = true
        restartJob?.cancel()
        if (_state.value is EngineState.Ready) return
        liveStatus()?.let { status ->
            Log.i(TAG, "engine already running on port ${status.port}")
            // 现在这次运行的起点从现在算：之前留下的「用户停止」凭据都比它早，不会被当成这次是用户停的。
            startedAt = SystemClock.elapsedRealtime()
            _state.value = readyState(status)
            bind()
            return
        }
        _state.value = EngineState.Starting
        startedAt = SystemClock.elapsedRealtime()
        pollJob?.cancel()
        runCatching { EngineService.startupFailureFile(context).delete() }
        val intent = Intent(context, EngineService::class.java)
            .putExtra(EngineService.EXTRA_CLI_ADMIN_TOKEN, cliAdminToken)
        runCatching { context.startForegroundService(intent) }
            .onFailure {
                Log.e(TAG, "startForegroundService failed", it)
                _state.value = EngineState.Failed(it.message ?: StringsSettings.ENGINE_FGS_REFUSED)
                return
            }
        watchStartup()
    }

    /** 手动重试（设置页 / 启动屏失败按钮）：清掉熔断计数重新启动一次；已在 Ready 时不动。 */
    fun retry() {
        breaker.reset()
        start()
    }

    /** 用户主动停止：之后不再自动重启。 */
    fun stop() {
        wantRunning = false
        pollJob?.cancel()
        restartJob?.cancel()
        unbind()
        context.stopService(Intent(context, EngineService::class.java))
        _state.value = EngineState.Down(null, autoRestart = false)
    }

    /**
     * 重启引擎（登出之后用；上游这时是重启整个 App）。先停掉，等旧进程退干净再拉起：
     * 停服务是异步的，马上启动的话会接上还没退的旧进程。
     */
    fun restart() {
        stop()
        _state.value = EngineState.Starting
        restartJob = scope.launch {
            val deadline = SystemClock.elapsedRealtime() + RESTART_WAIT_MS
            while (liveStatus() != null && SystemClock.elapsedRealtime() < deadline) delay(100)
            restartJob = null
            start()
        }
    }

    fun close() {
        wantRunning = false
        pollJob?.cancel()
        restartJob?.cancel()
        unbind()
        scope.cancel()
    }

    /**
     * 告诉引擎进程现在有没有任务在跑：有的话它拿着唤醒锁，设备不会睡着；都结束了就放开。
     * 引擎进程自己不知道任务状态（状态在界面进程这边），所以由这里转告。
     */
    fun setTaskRunning(running: Boolean) {
        if (_state.value !is EngineState.Ready) return
        runCatching {
            context.startService(
                Intent(context, EngineService::class.java)
                    .setAction(EngineService.ACTION_KEEP_AWAKE)
                    .putExtra(EngineService.EXTRA_RUNNING, running),
            )
        }.onFailure { Log.w(TAG, "cannot tell the engine whether tasks are running", it) }
    }

    /** 同步通知偏好 / 前台 / 当前会话；Binder 只用于 UI 死亡检测，不落盘。 */
    internal fun syncNotifications(snapshot: NotificationUiState, uiBinder: IBinder) {
        if (_state.value !is EngineState.Ready) return
        runCatching {
            context.startService(
                Intent(context, EngineService::class.java)
                    .setAction(EngineService.ACTION_SYNC_NOTIFICATIONS)
                    .putExtra(EngineService.EXTRA_TASK_NOTIFICATIONS, snapshot.taskNotifications)
                    .putExtra(EngineService.EXTRA_NOTIFICATION_SOUND, snapshot.notificationSound)
                    .putExtra(EngineService.EXTRA_IN_FOREGROUND, snapshot.inForeground)
                    .putExtra(EngineService.EXTRA_ACTIVE_SESSION, snapshot.activeSessionId)
                    .putExtra(EngineService.EXTRA_ACTIVE_WORKSPACE, snapshot.activeWorkspacePath)
                    .putExtra(EngineService.EXTRA_UI_BINDER, Bundle().apply { putBinder(EngineService.EXTRA_UI_BINDER, uiBinder) }),
            )
        }.onFailure { Log.w(TAG, "cannot sync task notification state", it) }
    }

    private fun watchStartup() {
        pollJob = scope.launch {
            val deadline = SystemClock.elapsedRealtime() + START_TIMEOUT_MS
            while (isActive) {
                liveStatus()?.let { status ->
                    Log.i(TAG, "engine ready on port ${status.port} after ${SystemClock.elapsedRealtime() - startedAt} ms")
                    _state.value = readyState(status)
                    bind()
                    return@launch
                }
                startupFailureSince(startedAt)?.let { failure ->
                    Log.w(TAG, "engine reported startup failure (fatal=${failure.fatal}): ${failure.reason}")
                    unbind()
                    if (failure.fatal) {
                        // 内层 FGS 拒绝不自动重试，直接给原因和手动重试。
                        _state.value = EngineState.Failed(failure.reason)
                    } else {
                        lost(failure.reason)
                    }
                    return@launch
                }
                exitRecordSince(startedAt)?.let { exit ->
                    Log.w(TAG, "engine exited during startup: $exit")
                    lost(StringsSettings.ENGINE_EXITED_DURING_STARTUP.replace("{code}", exit.code.toString()))
                    return@launch
                }
                if (SystemClock.elapsedRealtime() > deadline) {
                    Log.w(TAG, "engine did not become ready in ${START_TIMEOUT_MS} ms")
                    unbind()
                    context.stopService(Intent(context, EngineService::class.java))
                    lost(StringsSettings.ENGINE_START_TIMEOUT)
                    return@launch
                }
                delay(POLL_MS)
            }
        }
    }

    private fun onEngineLost() {
        unbind()
        // 是用户在通知栏点的「停止引擎」：不拉，界面显示「引擎已停止」。
        if (stoppedByUser()) {
            wantRunning = false
            _state.value = EngineState.Down(null, autoRestart = false)
            return
        }
        if (!wantRunning) return
        val exit = exitRecordSince(startedAt)
        lost(if (exit != null) StringsSettings.ENGINE_EXITED.replace("{code}", exit.code.toString()) else StringsSettings.ENGINE_PROCESS_ENDED)
    }

    /** 记一次失败并按退避安排重启；短时间内失败太多次就停下，等用户手动操作。 */
    private fun lost(reason: String) {
        val decision = breaker.recordFailure(SystemClock.elapsedRealtime())
        if (!decision.autoRestart) {
            Log.w(TAG, "engine failed ${decision.failureCount} times; not restarting automatically")
            _state.value = EngineState.Failed(reason)
            return
        }
        _state.value = EngineState.Down(reason, autoRestart = true)
        restartJob?.cancel()
        restartJob = scope.launch {
            delay(decision.retryDelayMs)
            if (wantRunning) start()
        }
    }

    private fun bind() {
        if (bound) return
        // BIND_IMPORTANT：引擎崩溃时界面进程立刻得到通知，同时提高引擎进程的优先级。
        val intent = Intent(context, EngineService::class.java)
            .putExtra(EngineService.EXTRA_CLI_ADMIN_TOKEN, cliAdminToken)
        bound = context.bindService(intent, connection, Context.BIND_IMPORTANT)
    }

    private fun fetchCliAdminToken(service: IBinder?): String? {
        if (service == null) return null
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken(EngineService.BINDER_DESCRIPTOR)
            if (!service.transact(EngineService.TRANSACTION_GET_CLI_ADMIN_TOKEN, data, reply, 0)) return null
            reply.readException()
            reply.readString()?.takeIf { it.isNotBlank() }
        } catch (error: Throwable) {
            Log.w(TAG, "cannot read cli admin token from running engine", error)
            null
        } finally {
            data.recycle()
            reply.recycle()
        }
    }

    private fun unbind() {
        if (!bound) return
        runCatching { context.unbindService(connection) }
        bound = false
    }

    /**
     * 引擎是不是用户在通知栏停掉的。凭据是引擎进程停之前写下的开机毫秒数（EngineService 的 ACTION_STOP）：
     * 不早于界面这次启动引擎的时刻才算数；更早的是以前留下的，顺手删掉。看过就删。
     */
    private fun stoppedByUser(): Boolean {
        val file = EnginePaths.stopRequestFile(context)
        val at = runCatching { file.readText().trim().toLongOrNull() }.getOrNull() ?: return false
        file.delete()
        return at >= startedAt
    }

    private data class Status(
        val host: String,
        val port: Int,
        val token: String,
        val version: String,
        val browserPort: Int = 0,
        val browserToken: String = "",
        val pythonPort: Int = 0,
        val pythonToken: String = "",
        val terminalPort: Int = 0,
        val terminalToken: String = "",
        val adbwPort: Int = 0,
        val adbwToken: String = "",
        val cliPort: Int = 0,
        val cliToken: String = "",
        val mediaPort: Int = 0,
        val mediaToken: String = "",
        val pythonWorkerToken: String = "",
    )

    private fun readyState(status: Status): EngineState.Ready = EngineState.Ready(
        host = status.host,
        port = status.port,
        token = status.token,
        version = status.version,
        browserPort = status.browserPort,
        browserToken = status.browserToken,
        pythonPort = status.pythonPort,
        pythonToken = status.pythonToken,
        terminalPort = status.terminalPort,
        terminalToken = status.terminalToken,
        adbwPort = status.adbwPort,
        adbwToken = status.adbwToken,
        cliPort = status.cliPort,
        cliToken = status.cliToken,
        mediaPort = status.mediaPort,
        mediaToken = status.mediaToken,
        pythonWorkerToken = status.pythonWorkerToken,
        cliAdminToken = cliAdminToken,
    )

    /** 读引擎写下的状态文件，并确认那个进程还活着（防止读到上一次运行的残留）。 */
    private fun liveStatus(): Status? {
        val file = EnginePaths.statusFile(context)
        if (!file.isFile) return null
        return runCatching {
            val json = JSONObject(file.readText())
            val pid = json.optInt("pid", -1)
            val port = json.optInt("port", -1)
            if (pid <= 0 || port <= 0) return null
            Os.kill(pid, 0)
            val bridge = json.optJSONObject("browserBridge")
            val python = json.optJSONObject("pythonBridge")
            val terminal = json.optJSONObject("terminalGateway")
            val adbw = json.optJSONObject("adbw")
            val cli = json.optJSONObject("cli")
            val media = json.optJSONObject("mediaBridge")
            Status(
                json.optString("host").ifBlank { "127.0.0.1" }, port, json.optString("token"), json.optString("version"),
                bridge?.optInt("port", 0) ?: 0, bridge?.optString("token").orEmpty(),
                python?.optInt("port", 0) ?: 0, python?.optString("token").orEmpty(),
                terminal?.optInt("port", 0) ?: 0, terminal?.optString("token").orEmpty(),
                adbw?.optInt("port", 0) ?: 0, adbw?.optString("token").orEmpty(),
                cli?.optInt("port", 0) ?: 0, cli?.optString("token").orEmpty(),
                media?.optInt("port", 0) ?: 0, media?.optString("token").orEmpty(),
                python?.optString("pythonWorkerToken").orEmpty(),
            )
        }.getOrNull()
    }

    private data class StartupFailure(val reason: String, val fatal: Boolean)

    private fun startupFailureSince(sinceElapsed: Long): StartupFailure? {
        val file = EngineService.startupFailureFile(context)
        if (!file.isFile) return null
        return runCatching {
            val now = System.currentTimeMillis()
            val ageWindowMs = SystemClock.elapsedRealtime() - sinceElapsed
            if (file.lastModified() < now - ageWindowMs - 2_000) return null
            val json = JSONObject(file.readText())
            val reason = json.optString("reason").takeIf { it.isNotBlank() } ?: return null
            StartupFailure(reason, json.optBoolean("fatal", false))
        }.getOrNull()
    }

    private data class ExitRecord(val time: Long, val code: Int)

    private fun exitRecordSince(sinceElapsed: Long): ExitRecord? {
        val file = File(EnginePaths.logsDir(context), "last-exit.txt")
        if (!file.isFile) return null
        return runCatching {
            val fields = file.readLines().mapNotNull { l -> l.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0] to it[1] } }.toMap()
            val time = fields["time"]?.toLongOrNull() ?: return null
            // startedAt 是 elapsedRealtime 时钟，记录里是墙钟；用文件修改时间近似比较。
            if (file.lastModified() < System.currentTimeMillis() - (SystemClock.elapsedRealtime() - sinceElapsed) - 2_000) return null
            ExitRecord(time, fields["code"]?.toIntOrNull() ?: -1)
        }.getOrNull()
    }

    companion object {
        private const val TAG = "EngineController"
        private const val POLL_MS = 200L
        private const val START_TIMEOUT_MS = 90_000L
        private const val RESTART_WAIT_MS = 10_000L
        private const val BREAKER_COUNT = 3
        private const val BREAKER_WINDOW_MS = 10 * 60_000L

        /** 生成 32 字节随机十六进制管理令牌（64 位小写 hex）。 */
        internal fun generateCliAdminToken(): String {
            val bytes = ByteArray(32)
            SecureRandom().nextBytes(bytes)
            return bytes.joinToString("") { "%02x".format(it) }
        }
    }
}
