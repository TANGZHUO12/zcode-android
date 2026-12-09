package com.tangzhuo.zcode.engine

import android.content.Context
import android.os.Process as AndroidProcess
import android.os.SystemClock
import android.util.Log
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipInputStream

/**
 * `:python` 进程里的宿主：启动 Python、解包、封存（`zcode_runner.boot`）、连上引擎里的桥、一条一条地执行命令。
 *
 * 和 DSH-Android 的关系：进程模型和「Python 跑在独立进程里」是同一个思路；封存那一套（预加载原生模块、
 * 拆掉 Chaquopy 的导入机制和 Java 互调入口、装审计钩子的护栏）是在 P26 上从零做的，
 * 依据是 2026-12-06 的小样实测（engine/docs 之外，结论写在 docs/02「内置 Python」一节）。
 *
 * 超时和内存由看门狗盯着：到点就把结果先发回去，再结束这个进程——跑飞的 Python 线程停不下来，只能杀进程。
 * 进程被杀之后，界面进程那边绑着这个服务（BIND_AUTO_CREATE），系统会把它重新拉起来。
 */
object PythonHost {
    private const val TAG = "zcode-python"
    const val DEFAULT_TIMEOUT_MS = 60_000L
    const val MAX_TIMEOUT_MS = 300_000L
    /** 常驻内存的上限（KB）。超过了按超时一样处理：先回结果，再结束进程。 */
    const val MEMORY_LIMIT_KB = 512_000L

    @Volatile
    private var started = false
    @Volatile
    private var bridgePort = 0
    @Volatile
    private var bridgeToken = ""
    private val running = AtomicBoolean(false)
    private val currentId = AtomicReference("")
    private var writer: BufferedWriter? = null
    private val writeLock = Any()
    private var runner: PyObject? = null
    private var bootReport = ""

    /**
     * 启动（一个进程里只真正启动一次 Python）。[port]/[token] 是引擎里桥的地址；已经启动过、但地址变了就重连。
     * 从 :main 进程绑过来的时候由 [PythonService.onBind] 调。
     */
    fun start(context: Context, port: Int, token: String) {
        if (port <= 0) return
        synchronized(this) {
            if (started) {
                // 引擎重启了：桥的端口变了，重新连一次（Python 本身不重启）。
                if (port != bridgePort || token != bridgeToken) {
                    bridgePort = port
                    bridgeToken = token
                    writer?.let { runCatching { it.close() } }
                    writer = null
                    connect(context)
                }
                return
            }
            started = true
            bridgePort = port
            bridgeToken = token
        }
        try {
            val beganAt = SystemClock.elapsedRealtime()
            val extracted = extract(context)
            val extractedAt = SystemClock.elapsedRealtime()
            val guard = runCatching { nativeGuard(context) }.getOrElse { "未装（${it.message ?: it}）" }
            val guardedAt = SystemClock.elapsedRealtime()
            Python.start(AndroidPlatform(context))
            val pythonAt = SystemClock.elapsedRealtime()
            val module = Python.getInstance().getModule("zcode_runner")
            runner = module
            bootReport = module.callAttr("boot", config(context)).toString()
            Log.i(TAG, "python ready: 解包 ${extractedAt - beganAt} ms（$extracted），原生护栏 $guard，Python.start ${pythonAt - guardedAt} ms，封存 ${SystemClock.elapsedRealtime() - pythonAt} ms；${module.callAttr("probe_cold")}")
            Log.i(TAG, "boot 报告：$bootReport")
            connect(context)
            Executors.newSingleThreadScheduledExecutor().scheduleAtFixedRate({ watchdog() }, 500, 500, TimeUnit.MILLISECONDS)
        } catch (error: Throwable) {
            Log.e(TAG, "python host failed to start", error)
        }
    }

    /**
     * 把 JDK 用的同一个原生护栏（`libzcguard.so`）预加载进 `:python` 进程，返回写进启动日志的结果。
     * 必须在 `Python.start()` 之前调：`libpython3.12.so` 和各个包的原生扩展都是之后才加载的，护栏要赶在
     * 它们前面才能包住它们的 libc 调用。开关跟着「命令行增强保护」；模式这一版默认 observe。
     * 失败只记日志，不能影响 Python 启动。
     */
    private fun nativeGuard(context: Context): String {
        if (!EnginePrefs.nativeGuardEnabled(context)) return "未装（命令行增强保护关着）"
        // 和模型命令那边一样：「整个存储」那一档不限制范围，这一层就不装。
        if (EnginePrefs.fileAccessScope(context) == FileAccessScope.Storage) return "未装（文件访问范围是整个存储，这一层不限制范围）"
        val mode = EnginePrefs.pythonGuardMode(context)
        val reason = NativeGuardPreload.install(context, mode)
        if (reason == null) return "已装（libzcguard.so，规则 files/run/guard-rules.json，模式 $mode）"
        return "未装（规则 files/run/guard-rules.json，模式 $mode：$reason）"
    }

    /**
     * Chaquopy 把 pip 包的代码留在安装包里、只把数据文件解出来，导入要靠它自家的机制。这里把它们整个解到真实目录，
     * 之后用 Python 自带的 zipimport 读（`.imy` 本身就是 zip）。按安装时间戳判断要不要重解。
     */
    private fun extract(context: Context): String {
        val root = File(context.filesDir, "chaquopy-ext")
        val stamp = File(root, ".stamp")
        val apkTime = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime }.getOrDefault(0L)
        if (stamp.exists() && stamp.readText().trim() == apkTime.toString()) return "已是最新"
        val beganAt = SystemClock.elapsedRealtime()
        var files = 0
        // 标准库的原生模块也要整个解出来：Chaquopy 只把「import 过的」解到磁盘，而我们把加载器换成了只认真实文件的；
        // 不解的话，用户脚本一 import csv（_csv 在 zip 里）就找不到（2026-12-06 在 P26 上踩到）。
        for ((asset, target) in listOf("requirements-common.imy" to "site", "app.imy" to "app", "stdlib-arm64-v8a.imy" to "stdlib-native")) {
            val dir = File(root, target)
            dir.deleteRecursively()
            ZipInputStream(context.assets.open("chaquopy/$asset")).use { zip ->
                while (true) {
                    val entry = zip.nextEntry ?: break
                    val out = File(dir, entry.name)
                    if (!out.canonicalPath.startsWith(dir.canonicalPath)) throw IllegalStateException("压缩包里有越界的条目：${entry.name}")
                    if (entry.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { zip.copyTo(it) }
                        out.setWritable(false, false)
                        out.setReadable(true, false)
                        files++
                    }
                }
            }
        }
        root.mkdirs()
        stamp.writeText(apkTime.toString())
        return "解了 $files 个文件，${SystemClock.elapsedRealtime() - beganAt} ms"
    }

    /** 护栏的规则（最长前缀优先）：App 自己的目录可读写，其中几处敏感的不可碰；Python 自己的目录只读；系统目录只读。 */
    private fun config(context: Context): String {
        val app = context.applicationInfo.dataDir
        val chaquopy = File(context.filesDir, "chaquopy").path
        val packageName = context.packageName
        val home = EnginePaths.homeDir(context)
        // 项目级 Python 包（zc_dep_install py-data）：装在 <home>/.zcode/projects/<名字>/deps/py-data/site-packages。
        // 只给这一个根；zcode_runner 开 boot 和每次 run 之前都按同样规则扫一遍（刚装好的包不用重启引擎就能 import）。
        val projectRoot = File(home, ".zcode/projects").path
        fun rule(path: String, mode: String) = JSONObject().put("path", path).put("mode", mode)
        val rules = listOf(
            rule(app, "rw"),
            rule(chaquopy, "ro"),
            rule(File(context.filesDir, "chaquopy-ext").path, "ro"),
            rule("/storage/emulated/0/Android/data/$packageName", "rw"),
            rule("/storage/emulated/0/Android/obb/$packageName", "rw"),
            rule("/storage/emulated/0/Download", "rw"),
            rule("/dev", "rw"),
            rule("/system", "ro"), rule("/vendor", "ro"), rule("/product", "ro"), rule("/odm", "ro"),
            rule("/oem", "ro"), rule("/apex", "ro"), rule("/data/app", "ro"), rule("/proc", "ro"),
            rule(File(app, "files/engine").path, "deny"),
            rule(File(app, "files/bin").path, "deny"),
            rule(File(app, "files/run").path, "deny"),
            rule(File(app, "files/logs").path, "deny"),
            rule(File(app, "files/build-tools").path, "deny"),
            rule(File(app, "files/go").path, "deny"),
            rule(File(app, "files/signing").path, "deny"),
            rule(File(app, "files/home/.zcode/v2").path, "deny"),
            rule(File(app, "shared_prefs").path, "deny"),
            rule(File(app, "databases").path, "deny"),
            rule(File(app, "lib").path, "deny"),
        )
        return JSONObject()
            .put("chaquopyDir", chaquopy)
            .put("siteDir", File(context.filesDir, "chaquopy-ext/site").path)
            .put("appDir", File(context.filesDir, "chaquopy-ext/app").path)
            // 允许加载原生模块的目录（zcode_runner 的审计钩子按它判）：标准库的、Chaquopy 引导的，再加上 pip 包所在的 site——
            // 随包带的 Pillow 这类带原生扩展的包，扩展模块（_imaging.so）就在 site 里，不列进来 import PIL 会被拦（2026-12-07 真机上踩到）。
            // site 在两边护栏里都是只读：Python 这边是上面 rules 里的 chaquopy-ext 那一条，Node 那边是 file-guard.cjs 的受保护目录，
            // 所以模型往里写不了、换不了这些模块。这个目录只由下面的 extract() 解包时写。
            .put("nativeDirs", JSONArray(listOf(File(context.filesDir, "chaquopy-ext/stdlib-native").path, "$chaquopy/bootstrap-native/arm64-v8a", File(context.filesDir, "chaquopy-ext/site").path)))
            // 项目级包的目录：只用来「允许加载原生模块」，不预加载——塞进 nativeDirs 会让 boot 把目录顶层所有 .so 挨个 import。
            // zcode_runner 会扫出 <根>/*/deps/py-data/site-packages 加进 sys.path，原生扩展再从这些地方按需加载。
            .put("siteRoots", JSONArray(listOf(projectRoot)))
            .put("nativeLoadRoots", JSONArray(listOf(projectRoot)))
            // matplotlib 的配置目录（字体缓存之类）默认会去 $HOME/.config，那个位置护栏不让写，所以指到 App 目录里。
            .put("mplConfigDir", File(home, ".zcode/mplconfig").apply { mkdirs() }.path)
            .put("rules", JSONArray(rules))
            .toString()
    }

    /** 连引擎里的桥（一行一个 JSON，和 browser-bridge 同一套协议）。断了不重连：引擎重启时 [start] 会带着新端口再调一次。 */
    private fun connect(context: Context) {
        Thread({
            try {
                val socket = Socket()
                socket.connect(InetSocketAddress("127.0.0.1", bridgePort), 10_000)
                socket.tcpNoDelay = true
                val output = BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
                synchronized(writeLock) { writer = output }
                send(JSONObject().put("kind", "hello").put("role", "python").put("token", bridgeToken))
                val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isBlank()) continue
                    val message = JSONObject(line)
                    when (message.getString("kind")) {
                        "welcome" -> Log.i(TAG, "bridge welcomed")
                        "cmd" -> handle(message)
                    }
                }
                Log.i(TAG, "bridge connection closed")
            } catch (error: Throwable) {
                Log.w(TAG, "python bridge connection failed", error)
            }
        }, "zcode-python-bridge").start()
    }

    private fun handle(message: JSONObject) {
        val id = message.getString("id")
        currentId.set(id)
        val module = runner ?: run {
            reply(id, false, null, JSONObject().put("code", "not_ready").put("message", "Python 还没有启动好"))
            return
        }
        val args = message.optJSONObject("args") ?: JSONObject()
        val timeout = args.optLong("timeoutMs", DEFAULT_TIMEOUT_MS).coerceIn(1_000L, MAX_TIMEOUT_MS)
        running.set(true)
        val worker = Executors.newSingleThreadExecutor()
        try {
            val future = worker.submit<String> { module.callAttr("run", args.toString()).toString() }
            val result = future.get(timeout, TimeUnit.MILLISECONDS)
            reply(id, true, JSONObject(result))
        } catch (error: TimeoutException) {
            reply(id, true, JSONObject().put("timedOut", true).put("durationMs", timeout))
            Log.i(TAG, "python run timed out after $timeout ms; killing the process")
            AndroidProcess.killProcess(AndroidProcess.myPid())
        } catch (error: Throwable) {
            reply(id, false, null, JSONObject().put("code", "execution_error").put("message", error.message ?: error.toString()))
        } finally {
            running.set(false)
            worker.shutdown()
        }
    }

    private fun watchdog() {
        if (!running.get()) return
        val rss = rssKb()
        if (rss <= 0 || rss <= MEMORY_LIMIT_KB) return
        Log.i(TAG, "python used ${rss / 1024} MB; killing the process")
        running.set(false)
        reply(currentId.get(), true, JSONObject().put("memoryLimit", true).put("rssKb", rss).put("message", "脚本占用的内存超过了上限"))
        AndroidProcess.killProcess(AndroidProcess.myPid())
    }

    private fun rssKb(): Long {
        return try {
            File("/proc/self/status").useLines { lines ->
                lines.firstOrNull { it.startsWith("VmRSS:") }?.substringAfter("VmRSS:")?.trim()?.substringBefore(" ")?.toLongOrNull() ?: 0L
            }
        } catch (error: Throwable) {
            0L
        }
    }

    private fun reply(id: String, ok: Boolean, result: JSONObject?, error: JSONObject? = null) {
        val message = JSONObject().put("kind", "result").put("id", id).put("ok", ok)
        if (ok) message.put("result", result) else message.put("error", error)
        send(message)
    }

    private fun send(message: JSONObject) {
        try {
            synchronized(writeLock) {
                writer?.let { it.write(message.toString()); it.newLine(); it.flush() }
            }
        } catch (error: Throwable) {
            Log.w(TAG, "cannot write to the bridge", error)
        }
    }
}
