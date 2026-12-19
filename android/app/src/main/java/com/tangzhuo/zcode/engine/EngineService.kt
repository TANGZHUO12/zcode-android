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
import com.tangzhuo.zcode.ui.MainActivity
import io.github.jackwener.dsh.engine.NodeRuntime
import java.io.File
import java.util.Locale

/**
 * 在独立的 `:engine` 进程里运行 Node + ZCode 服务端。Node 每个进程只能初始化一次，所以 Node 退出时
 * 整个进程随之结束，由界面进程（EngineController）按需重新拉起。做法沿用 DSH-Android 的 EngineService。
 *
 * 这个进程里没有界面，但有几句给用户看的话：常驻通知上的（见 [uiText]），和保险箱通道回给界面、经引擎回到
 * 「无线调试」那一页的报错（[AdbwKeyVault]）。两句都按 App 里选的界面语言来，不跟系统语言；语言从界面偏好里读
 * （[UI_PREFS]），所以切了语言要重启引擎才换，和引擎自己的文案一样。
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

    /**
     * 这次引擎启动时由界面进程经 Intent 传进来的 CLI 管理令牌（不记日志）。启动 Node 之前写进秘密目录的
     * files/run/private/cli-admin-token 交给引擎读一次（引擎读完即删），这里留一份在内存里供界面进程回查。
     */
    @Volatile
    private var cliAdminToken: String = ""

    /** 无线调试私钥的保险箱通道（见 AdbwKeyVault）：Node 启动之前起好，停引擎时收掉。 */
    @Volatile
    private var keyVault: AdbwKeyVault.Server? = null

    /** 这个进程里存下来的界面语言（zh-CN / en-US）；从没选过就是 null，和「跟系统语言」的以前一样。 */
    private val uiLanguage: AppLanguage? by lazy {
        getSharedPreferences(UI_PREFS, MODE_PRIVATE).getString(UI_LANGUAGE_KEY, null)?.let(AppLanguage::fromTag)
    }

    override fun onCreate() {
        super.onCreate()
        // 这个进程里没有 UiPrefs，没人把存下来的界面语言恢复进 AppLanguage.current：这里自己恢复一遍，
        // 引擎这一侧回给界面的话（ui/StringsSettings 里那几条，现在只有 AdbwKeyVault 的报错）才跟得上界面语言。
        // 从没选过语言就不动它，还是默认的中文。
        uiLanguage?.let { AppLanguage.current = it }
        val channel = NotificationChannel(CHANNEL_ID, uiText(R.string.engine_notification_channel), NotificationManager.IMPORTANCE_LOW)
            .apply { setShowBadge(false) }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        // 从后台启动前台服务可能被系统拒绝；这里不让进程崩溃，交给界面进程显示错误。
        runCatching { ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) }
            .onFailure { Log.w(TAG, "startForeground refused", it) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            Log.i(TAG, "stop requested")
            // 是用户停的：停之前留个凭据（时间），界面进程发现引擎没了就不会再把它拉起来（EngineController.onEngineLost）。
            runCatching { EnginePaths.stopRequestFile(this).writeText(SystemClock.elapsedRealtime().toString()) }
            shutdown()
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
        synchronized(this) {
            if (!started) {
                started = true
                cliAdminToken = adminToken
                startNode(adminToken)
            }
        }
        return START_NOT_STICKY
    }

    /**
     * 有任务在跑的时候不让设备睡着（安卓一休眠，服务端和智能体就停住了，直到用户再点亮屏幕）。
     * 只占 CPU、不亮屏；任务都结束了就放开，空闲时不耗电。上游的「保持电脑运行」是个默认关的开关，
     * 这里不做开关——手机上不休眠才是任务能跑完的前提。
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

    private fun startNode(cliAdminToken: String) {
        val began = SystemClock.elapsedRealtime()
        runCatching {
            val engineDir = EngineInstaller.install(this)
            // 1.7.4：状态文件在 files/run/private（秘密目录）；删的是新位置，旧位置的残留由 main.mjs 启动时清掉。
            EnginePaths.statusFile(this).delete()
            // CLI 管理令牌不走环境变量（会在 /proc/<引擎进程>/environ 里留痕），每次启动写进秘密目录的临时文件；
            // 引擎启动时读一次就删。令牌为空时这一步会删掉可能残留的旧文件，引擎按空令牌处理。
            EngineEnv.writeCliAdminToken(this, cliAdminToken)
            val jitless = EnginePrefs.jitless(this)
            // 引擎的堆上限按这台设备的内存算（内存的 15%，见 EngineEnv.heapMbFor）。
            val memory = ActivityManager.MemoryInfo().also { getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
            val heapMb = EngineEnv.heapMbFor(memory.totalMem)
            // 无线调试的私钥要用系统密钥库加密，而密钥库只有这一侧调得到：先把给 Node 用的通道起好（AdbwKeyVault），
            // 再把套接字的路径告诉它。通道起不来就不给路径——引擎那一侧发现没有通道，宁可不让无线调试启动，
            // 也不把私钥明文存盘。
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
            // V8 需要较大的原生栈。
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
        }.onFailure {
            Log.e(TAG, "engine failed to start", it)
            writeExitRecord(-1, SystemClock.elapsedRealtime() - began)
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

    /** Node 跑在独立线程里，没法优雅中断，停止引擎就是结束本进程。 */
    private fun shutdown() {
        keyVault?.close()
        keyVault = null
        stopSelf()
        Process.killProcess(Process.myPid())
    }

    /**
     * 通知上的字按 App 里选的界面语言取，不跟系统语言（`res/values-en` 那一套是系统语言是英文时安卓自己挑的，
     * 和「设置 → 外观 → 界面语言」里选的不是一回事）。做法是拿存下来的语言造一个带了那个区域设置的上下文，从它里面取字符串。
     * 从没选过语言（偏好里读不到）就和以前完全一样：跟系统语言。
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
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
        if (started) Process.killProcess(Process.myPid())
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
        internal const val BINDER_DESCRIPTOR = "com.tangzhuo.zcode.engine.EngineService"
        internal const val TRANSACTION_GET_CLI_ADMIN_TOKEN = IBinder.FIRST_CALL_TRANSACTION + 1
        private const val KEEP_LOGS = 3
        /** 稳定运行超过这个时长就清零「连续异常退出」计数。 */
        private const val STABLE_RUN_MS = 60_000L
        /** 界面偏好（UiPrefs）存的文件，和里面「界面语言」那一项的键。这个进程里没有 UiPrefs，只能照它的名字读。 */
        private const val UI_PREFS = "zcode-ui"
        private const val UI_LANGUAGE_KEY = "zcode-ui-language"
    }
}
