package com.tangzhuo.zcode.engine

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.Binder
import android.os.IBinder
import android.os.Parcel
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.os.PowerManager
import android.system.Os
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.NasPrefs
import com.tangzhuo.zcode.notify.EngineTaskNotifier
import com.tangzhuo.zcode.notify.NotificationUiState
import com.tangzhuo.zcode.ui.MainActivity
import com.tangzhuo.zcode.ui.StringsSettings
import io.github.jackwener.dsh.engine.NodeRuntime
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/** 启动协调器的线程安全状态（不携带任何半成品端口/token）。 */
internal sealed interface EngineLaunchState {
    data object Idle : EngineLaunchState
    data class Failed(val reason: String, val fgsFailure: Boolean = false) : EngineLaunchState
    data object Installing : EngineLaunchState
    data object StartingNode : EngineLaunchState
    data object NodeLaunched : EngineLaunchState
    data object Stopped : EngineLaunchState
}

/**
 * EngineService 的纯 Kotlin 启动协调器（P0-7，JVM 单测可直接注入 fake 驱动）：
 *  - 内层 startForeground 先成功才进入安装；失败记线程安全 Failed 状态并回调 onStopSelf（Service 里走 stopSelf，不安装）；
 *  - startGeneration 单调递增 + started/stopping 去重：连续 start / bind 不重复起安装、不重复起 Node；
 *  - 安装与 Node 前准备跑在独立安装线程 [installThread]；launchNode 内部另起独立 Node 工作线程；
 *  - 通知启动只在 Node 拉起后作为旁路 runCatching 调用，通知异常绝不进入引擎失败分支。
 */
internal class EngineServiceLauncher(
    private val startForeground: () -> Unit,
    private val runInstall: (cancelCheck: () -> Boolean) -> File,
    private val launchNode: (engineDir: File, adminToken: String, generation: Long) -> Unit,
    private val onStopSelf: (reason: String, fgsFailure: Boolean) -> Unit,
    private val onNotifierStart: () -> Unit = {},
    private val recordFailure: (reason: String, fgsFailure: Boolean) -> Unit = { _, _ -> },
    private val threadFactory: (String, () -> Unit) -> Thread = { name, body -> Thread(body, name) },
) {
    private val lock = Any()
    private val _state = MutableStateFlow<EngineLaunchState>(EngineLaunchState.Idle)
    val state: StateFlow<EngineLaunchState> = _state.asStateFlow()

    @Volatile
    var startGeneration: Long = 0L
        private set

    private var foregroundOk = false
    private var foregroundFailure: String? = null
    private var stopping = false
    private var nodeLaunched = false
    private var installThread: Thread? = null

    /** 内层 startForeground（幂等）：失败只记录一次、回调一次 stopSelf。 */
    fun ensureForeground(): Boolean = synchronized(lock) {
        if (foregroundOk) return true
        if (stopping) return false
        foregroundFailure?.let { return false }
        try {
            startForeground()
            foregroundOk = true
            true
        } catch (t: Throwable) {
            val reason = t.message ?: t.javaClass.simpleName
            foregroundFailure = reason
            _state.value = EngineLaunchState.Failed(reason, fgsFailure = true)
            runCatching { recordFailure(reason, true) }
            runCatching { onStopSelf(reason, true) }
            false
        }
    }

    /** 立即返回；只有真正受理一次新启动时才起后台安装线程并返回 true。 */
    fun start(adminToken: String): Boolean {
        if (!ensureForeground()) return false
        val worker: Thread = synchronized(lock) {
            if (stopping || foregroundFailure != null) return false
            // startGeneration 去重：安装中、Node 拉起中、Node 已拉起都不再起第二个安装。
            if (installThread != null || nodeLaunched) return false
            startGeneration += 1
            val myGen = startGeneration
            _state.value = EngineLaunchState.Installing
            val w = threadFactory("engine-install-$myGen") { runInstallCycle(myGen, adminToken) }
            installThread = w
            w
        }
        worker.start()
        return true
    }

    fun isStopping(): Boolean = synchronized(lock) { stopping }

    private fun isCancelled(gen: Long): Boolean = synchronized(lock) {
        stopping || gen != startGeneration || Thread.currentThread().isInterrupted
    }

    private fun runInstallCycle(gen: Long, adminToken: String) {
        try {
            if (isCancelled(gen)) return
            val dir = runInstall { isCancelled(gen) }
            if (isCancelled(gen)) return
            synchronized(lock) {
                if (stopping || gen != startGeneration || nodeLaunched) return
                _state.value = EngineLaunchState.StartingNode
            }
            launchNode(dir, adminToken, gen)
            synchronized(lock) {
                if (stopping || gen != startGeneration) return
                nodeLaunched = true
            }
            _state.value = EngineLaunchState.NodeLaunched
            // 通知只是旁路：起不来只少通知，绝不进入引擎启动失败关闭逻辑。
            runCatching { onNotifierStart() }
        } catch (t: Throwable) {
            if (isCancelled(gen)) return
            val msg = t.message ?: t.javaClass.simpleName
            _state.value = EngineLaunchState.Failed(msg, fgsFailure = false)
            runCatching { recordFailure(msg, false) }
            runCatching { onStopSelf(msg, false) }
        }
    }

    /** 停止并作废当前代次：打断安装线程、取消外部解压子进程；幂等。 */
    fun stop() {
        var toInterrupt: Thread? = null
        synchronized(lock) {
            if (!stopping) {
                stopping = true
                startGeneration += 1
                toInterrupt = installThread
                installThread = null
                _state.value = EngineLaunchState.Stopped
            }
        }
        toInterrupt?.interrupt()
        ExternalExtractRunner.stopAll()
    }
}

/**
 * 在独立的 `:engine` 进程里运行 Node + ZCode 服务端。Node 每个进程只能初始化一次，所以 Node 退出时
 * 整个进程随之结束，由界面进程（EngineController）按需重新拉起。做法沿用 DSH-Android 的 EngineService。
 *
 * P0-7：`onStartCommand` / `onBind` 立即返回，安装与环境准备跑在独立安装线程，Node 跑在独立 `node-main` 线程；
 * 内层 `startForeground` 失败可靠记录并 `stopSelf`，绝不进入安装。保留更新3 NAS 启动交接与 EngineTaskNotifier 隔离。
 */
class EngineService : Service() {
    /**
     * 给界面进程绑定用：除了感知 `:engine` 进程存活，也支持在界面进程被系统回收重启后
     * 从仍在跑的 `:engine` 内存里取回同一把 CLI 管理令牌（令牌只在 `:engine` 进程内存里，且校验同 UID）。
     */
    private val binder = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (code == TRANSACTION_GET_CLI_ADMIN_TOKEN) {
                data.enforceInterface(BINDER_DESCRIPTOR)
                if (getCallingUid() != Process.myUid()) return false
                reply?.writeNoException()
                reply?.writeString(cliAdminToken)
                return true
            }
            return super.onTransact(code, data, reply, flags)
        }
    }

    /** 有任务在跑时持有的唤醒锁；空闲时为 null。 */
    private var wakeLock: PowerManager.WakeLock? = null

    @Volatile
    private var started = false

    @Volatile
    private var nodeLaunched = false

    private val shutdownCleaned = AtomicBoolean(false)

    @Volatile
    private var cliAdminToken: String = ""

    /** 无线调试私钥的保险箱通道（见 AdbwKeyVault）：Node 启动之前起好，停引擎时收掉。 */
    @Volatile
    private var keyVault: AdbwKeyVault.Server? = null

    /** 只读任务状态并在 :engine 发通知；与 Node 启动失败隔离。 */
    @Volatile
    private var taskNotifier: EngineTaskNotifier? = null

    @Volatile
    private var launcher: EngineServiceLauncher? = null

    /** 这个进程里存下来的界面语言（zh-CN / en-US）；从没选过就是 null，和「跟系统语言」的以前一样。 */
    private val uiLanguage: AppLanguage? by lazy {
        getSharedPreferences(UI_PREFS, MODE_PRIVATE).getString(UI_LANGUAGE_KEY, null)?.let(AppLanguage::fromTag)
    }

    override fun onCreate() {
        super.onCreate()
        uiLanguage?.let { AppLanguage.current = it }
        taskNotifier = runCatching { EngineTaskNotifier(this) }
            .onFailure { runCatching { Log.w(TAG, "task notifier unavailable", it) } }
            .getOrNull()
        runCatching {
            val channel = NotificationChannel(CHANNEL_ID, uiText(R.string.engine_notification_channel), NotificationManager.IMPORTANCE_LOW)
                .apply { setShowBadge(false) }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }.onFailure { Log.w(TAG, "notification channel creation failed", it) }

        val l = EngineServiceLauncher(
            startForeground = {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            },
            runInstall = { cancelCheck -> EngineInstaller.install(this, cancelCheck) },
            launchNode = { engineDir, adminToken, _ -> spawnNodeWorker(engineDir, adminToken) },
            onStopSelf = { reason, fgsFailure -> handleLaunchFailure(reason, fgsFailure) },
            onNotifierStart = { runCatching { taskNotifier?.start() }.onFailure { Log.w(TAG, "task notifier did not start", it) } },
            recordFailure = { reason, fgsFailure -> writeStartupFailureRecord(reason, fgsFailure) },
        )
        launcher = l
        // onCreate 里做内层 startForeground；失败只记录并 stopSelf，本进程后续 onStartCommand 也不会进安装。
        l.ensureForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            Log.i(TAG, "stop requested")
            // 是用户停的：停之前留个凭据（时间），界面进程发现引擎没了就不会再把它拉起来（EngineController.onEngineLost）。
            runCatching { EnginePaths.stopRequestFile(this).writeText(SystemClock.elapsedRealtime().toString()) }
            shutdown()
            return START_NOT_STICKY
        }
        // UI 同步通知偏好 / 前台 / 当前会话；只投递给通知控制器自己的 scope，不启动 Node、不碰唤醒锁。
        if (intent?.action == ACTION_SYNC_NOTIFICATIONS) {
            runCatching {
                val uiBinder = intent.getBundleExtra(EXTRA_UI_BINDER)?.getBinder(EXTRA_UI_BINDER)
                taskNotifier?.syncUiState(
                    NotificationUiState(
                        taskNotifications = intent.getBooleanExtra(EXTRA_TASK_NOTIFICATIONS, true),
                        notificationSound = intent.getBooleanExtra(EXTRA_NOTIFICATION_SOUND, true),
                        inForeground = intent.getBooleanExtra(EXTRA_IN_FOREGROUND, true),
                        activeSessionId = intent.getStringExtra(EXTRA_ACTIVE_SESSION),
                        activeWorkspacePath = intent.getStringExtra(EXTRA_ACTIVE_WORKSPACE),
                    ),
                    uiBinder,
                )
            }.onFailure { Log.w(TAG, "cannot sync notification state", it) }
            return START_NOT_STICKY
        }
        // 界面进程发来的「现在有没有任务在跑」：只管唤醒锁，不碰 Node。
        if (intent?.action == ACTION_KEEP_AWAKE) {
            synchronized(this) { if (started) setKeepAwake(intent.getBooleanExtra(EXTRA_RUNNING, false)) }
            return START_NOT_STICKY
        }
        // null intent：系统重建了服务，但这个进程里还没有 Node，而 Node 必须由一次明确的启动请求来拉起。
        if (intent == null) {
            shutdown()
            return START_NOT_STICKY
        }
        val adminToken = intent.getStringExtra(EXTRA_CLI_ADMIN_TOKEN).orEmpty()
        val accepted = runCatching { launcher?.start(adminToken) == true }.getOrDefault(false)
        if (accepted) started = true
        return START_NOT_STICKY
    }

    /**
     * 有任务在跑的时候不让设备睡着（安卓一休眠，服务端和智能体就停住了，直到用户再点亮屏幕）。
     * 只占 CPU、不亮屏；任务都结束了就放开，空闲时不耗电。
     */
    private fun setKeepAwake(running: Boolean) {
        if (running) {
            if (wakeLock?.isHeld == true) return
            val lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zcode-P26:tasks")
            lock.setReferenceCounted(false)
            lock.acquire()
            wakeLock = lock
            Log.i(TAG, "tasks running: holding a wake lock")
        } else {
            val lock = wakeLock ?: return
            wakeLock = null
            if (lock.isHeld) lock.release()
            Log.i(TAG, "no task running: wake lock released")
        }
    }

    /** 只跑在安装线程（engine-install-N）里：launchNode 只负责拉起独立 Node 工作线程并立即返回。 */
    private fun spawnNodeWorker(engineDir: File, cliAdminToken: String) {
        val began = SystemClock.elapsedRealtime()
        // 1.7.4：状态文件在 files/run/private（秘密目录）；删的是新位置，旧位置的残留由 main.mjs 启动时清掉。
        EnginePaths.statusFile(this).delete()
        // CLI 管理令牌不走环境变量（会在 /proc/<引擎进程>/environ 里留痕），每次启动写进秘密目录的临时文件；
        // 引擎启动时读一次就删。令牌为空时这一步会删掉可能残留的旧文件，引擎按空令牌处理。
        EngineEnv.writeCliAdminToken(this, cliAdminToken)
        EngineEnv.writeNasStartupState(this, NasPrefs(this).startupState().toString())
        val jitless = EnginePrefs.jitless(this)
        val memory = ActivityManager.MemoryInfo().also { getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val heapMb = EngineEnv.heapMbFor(memory.totalMem)
        keyVault = runCatching { AdbwKeyVault.Server(EnginePaths.adbwKeyVaultName(this)) }
            .onFailure { Log.w(TAG, "adbw keyvault unavailable; wireless debugging will stay off", it) }
            .getOrNull()
        val proxyApplied = EngineEnv.apply(this, engineDir, jitless, heapMb)
        keyVault?.let { Os.setenv("ZCODE_ADBW_KEYVAULT", it.name, true) }
        val log = rotateLogs()
        val logFd = ParcelFileDescriptor.open(
            log,
            ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_APPEND,
        ).detachFd()
        val args = EngineEnv.nodeArgv(engineDir, jitless, proxyApplied, heapMb).toTypedArray()
        Log.i(TAG, "starting node (jitless=$jitless, heap=${heapMb}MB of ${memory.totalMem / (1024L * 1024L)}MB, engine=${engineDir.name})")
        // V8 需要较大的原生栈；Node 跑在独立的 node-main 线程，不与安装线程耦合。
        nodeLaunched = true
        Thread(null, {
            val code = runCatching { NodeRuntime.nativeStart(args, -1, logFd, logFd) }
                .onFailure { Log.e(TAG, "node crashed", it) }
                .getOrDefault(-1)
            val ranMs = SystemClock.elapsedRealtime() - began
            Log.i(TAG, "node exited with $code after $ranMs ms")
            writeExitRecord(code, ranMs)
            if (code != 0 && ranMs < STABLE_RUN_MS) {
                if (EnginePrefs.recordAbnormalExit(this)) Log.w(TAG, "repeated abnormal engine exits: turning on jitless mode")
            } else if (ranMs > STABLE_RUN_MS) {
                EnginePrefs.clearAbnormalExits(this)
            }
            shutdown()
        }, "node-main", 16L * 1024 * 1024).start()
    }

    private fun handleLaunchFailure(reason: String, fgsFailure: Boolean) {
        Log.e(TAG, "engine launch failed (fgs=$fgsFailure): $reason")
        runCatching { writeExitRecord(-1, 0) }
        if (fgsFailure) {
            // 内层 startForeground 失败：可靠记录后 stopSelf，不进入安装，也不杀进程。
            runCatching { stopSelf() }
        } else {
            shutdown()
        }
    }

    /** 界面进程靠这个文件区分「引擎正常停止」和「异常退出」。 */
    private fun writeExitRecord(code: Int, ranMs: Long) {
        runCatching {
            File(EnginePaths.logsDir(this), "last-exit.txt")
                .writeText("time=${System.currentTimeMillis()}\ncode=$code\nranMs=$ranMs\njitless=${EnginePrefs.jitless(this)}\n")
        }
    }

    /** 把具体失败原因写给界面进程（端口/token 无关，只含原因和时间，避免 90 秒后才看到笼统超时）。 */
    private fun writeStartupFailureRecord(reason: String, fgsFailure: Boolean) {
        runCatching {
            val file = startupFailureFile(this)
            file.parentFile?.mkdirs()
            val body = JSONObject()
                .put("time", System.currentTimeMillis())
                .put("reason", reason)
                .put("fatal", fgsFailure)
                .toString()
            val tmp = File(file.parentFile, ".${file.name}.${System.nanoTime()}.tmp")
            try {
                tmp.writeText(body)
                if (!tmp.renameTo(file)) {
                    file.writeText(body)
                    tmp.delete()
                }
            } finally {
                if (tmp.exists()) tmp.delete()
            }
        }
    }

    /** engine.log → .1 → .2 → .3，保留崩溃那一次的日志。 */
    private fun rotateLogs(): File {
        val dir = EnginePaths.logsDir(this)
        val current = EnginePaths.currentLog(this)
        File(dir, "engine.log.$KEEP_LOGS").delete()
        for (i in KEEP_LOGS - 1 downTo 1) {
            File(dir, "engine.log.$i").takeIf { it.exists() }?.renameTo(File(dir, "engine.log.${i + 1}"))
        }
        current.takeIf { it.exists() }?.renameTo(File(dir, "engine.log.1"))
        return current
    }

    private fun closeNotifierSafely() {
        val notifier = taskNotifier
        taskNotifier = null
        runCatching { notifier?.close() }
    }

    private fun cleanupResources() {
        if (!shutdownCleaned.compareAndSet(false, true)) return
        runCatching { launcher?.stop() }
        closeNotifierSafely()
        runCatching { keyVault?.close() }
        keyVault = null
        runCatching { wakeLock?.takeIf { it.isHeld }?.release() }
        wakeLock = null
        ExternalExtractRunner.stopAll()
    }

    /** Node 跑在独立线程里，没法优雅中断；先中止安装/外部解压与通知，再停服务。 */
    private fun shutdown() {
        cleanupResources()
        runCatching { stopSelf() }
        if (started || nodeLaunched) {
            runCatching { Process.killProcess(Process.myPid()) }
        }
    }

    /**
     * 通知上的字按 App 里选的界面语言取，不跟系统语言。
     */
    private fun uiText(id: Int): String {
        val language = uiLanguage ?: return getString(id)
        val config = Configuration(resources.configuration).apply { setLocale(Locale.forLanguageTag(language.tag)) }
        return createConfigurationContext(config).getString(id)
    }

    private fun notification(): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            flags,
        )
        val stop = PendingIntent.getService(this, 1, Intent(this, EngineService::class.java).setAction(ACTION_STOP), flags)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zcode)
            .setContentTitle(uiText(R.string.engine_notification_title))
            .setContentText(uiText(R.string.engine_notification_text))
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(open)
            .addAction(0, uiText(R.string.engine_notification_stop), stop)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    /**
     * 用户从最近任务里划掉 App 时触发（系统因内存回收主进程时不触发）。视为「我关掉了」：
     * 停止引擎；系统回收主进程则不影响引擎，任务不中断。
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        Log.i(TAG, "task removed by user; stopping the engine")
        shutdown()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        cleanupResources()
        wakeLock = null
        if (started || nodeLaunched) runCatching { Process.killProcess(Process.myPid()) }
        super.onDestroy()
    }

    companion object {
        private const val TAG = "EngineService"
        const val CHANNEL_ID = "engine"
        const val NOTIFICATION_ID = 1001
        const val ACTION_STOP = "com.tangzhuo.zcode.engine.STOP"
        /** 界面进程用它告诉引擎「现在有没有任务在跑」（见 [EXTRA_RUNNING]），引擎据此拿放唤醒锁。 */
        const val ACTION_KEEP_AWAKE = "com.tangzhuo.zcode.engine.KEEP_AWAKE"
        const val EXTRA_RUNNING = "running"
        /** CLI 管理令牌（1.6.7）：由界面进程经 Intent 带进 `:engine`，经 files/run/private/cli-admin-token 交给引擎读一次即删，不进环境变量。 */
        const val EXTRA_CLI_ADMIN_TOKEN = "cliAdminToken"
        internal const val ACTION_SYNC_NOTIFICATIONS = "com.tangzhuo.zcode.engine.SYNC_NOTIFICATIONS"
        internal const val EXTRA_TASK_NOTIFICATIONS = "taskNotifications"
        internal const val EXTRA_NOTIFICATION_SOUND = "notificationSound"
        internal const val EXTRA_IN_FOREGROUND = "inForeground"
        internal const val EXTRA_ACTIVE_SESSION = "activeSessionId"
        internal const val EXTRA_ACTIVE_WORKSPACE = "activeWorkspacePath"
        internal const val EXTRA_UI_BINDER = "uiBinder"
        internal const val BINDER_DESCRIPTOR = "com.tangzhuo.zcode.engine.EngineService"
        internal const val TRANSACTION_GET_CLI_ADMIN_TOKEN = IBinder.FIRST_CALL_TRANSACTION + 1
        internal const val STARTUP_FAILURE_FILE = "startup-failure.txt"
        private const val KEEP_LOGS = 3
        /** 稳定运行超过这个时长就清零「连续异常退出」计数。 */
        private const val STABLE_RUN_MS = 60_000L
        /** 界面偏好（UiPrefs）存的文件，和里面「界面语言」那一项的键。这个进程里没有 UiPrefs，只能照它的名字读。 */
        private const val UI_PREFS = "zcode-ui"
        private const val UI_LANGUAGE_KEY = "zcode-ui-language"

        internal fun startupFailureFile(context: android.content.Context): File =
            File(EnginePaths.logsDir(context), STARTUP_FAILURE_FILE)
    }
}
