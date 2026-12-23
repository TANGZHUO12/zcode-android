package com.tangzhuo.zcode.engine

import android.content.Context
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream

/**
 * `:python` 进程里的 Python 宿主。1.6.4 起 Python 跑在**子进程**里，不再用 JNI 在 App 进程里起解释器。
 *
 * 为什么换：`libzcguard.so` 只有排在 libc 前面才拦得住文件访问；用 `System.loadLibrary`/`dlopen` 后加载的库排在系统库后面，
 * Python 里带原生代码的库（SQLite 的 ATTACH、ssl 的证书加载）能绕开 Python 那一层的检查（2026-12-11 实测：
 * 往范围外和受保护目录写文件成功、护栏没有记录）。改成由我们执行 `libzcpython.so`，执行时带上 `LD_PRELOAD=libzcguard.so`，
 * 和 node 那边一样——护栏对任何原生代码都按真实路径拦。
 *
 * 这个类只做四件事：准备好运行时（把安装包里的标准库/包放到磁盘上）、写 boot 配置、起子进程并带好环境、管它的生死。
 * 收命令、执行、回结果都在子进程里的 `engine/python-worker.py`；超时和内存超限由 worker 先把结果发回、再结束自己，
 * 这里再起一个新的（和原来杀 :python 进程的效果一样，只是现在杀的是子进程，`:python` 服务本身不受影响）。
 */
enum class PythonDebugStartAction { REUSE, START, REPLACE }

object PythonHost {
    private const val TAG = "zcode-python"

    /** 默认和最长执行时间（毫秒）。worker 从环境变量里读。 */
    const val DEFAULT_TIMEOUT_MS = 60_000L
    const val MAX_TIMEOUT_MS = 300_000L

    /**
     * 常驻内存的上限（KB）。超过了按超时一样处理：先回结果，再结束进程。
     * 1 GiB（用户 2026-12-13 定，`docs/01` 的 A118）；从 1.5.1 到 1.6.5 是 512_000（500MB）。
     * 这个数不按设备算，但它仍在 45% 的总量预算之内（A73）：4GB 内存的设备预算约 1.8GB，放得下。
     * 改它的时候一起改：engine/python-worker.py 的缺省值、engine/python-mcp.mjs 的工具说明和超限提示、
     * tools/python-selfcheck/10-env.py 的断言，以及 python-run / documents / nas 三份技能里的说法。
     */
    const val MEMORY_LIMIT_KB = 1_048_576L

    private val lock = Any()
    private var process: Process? = null
    private var debugProcess: Process? = null
    private var debugPort = 0
    private var debugToken = ""
    private var debugRequestKey = ""
    private var debugWorkspace = ""
    private var debugStartedAt = 0L
    private var wanted = false
    private var stopping = false
    private var currentPort = 0
    private var currentToken = ""
    private var restarts = 0
    private var appContext: Context? = null
    private var startedAt = 0L

    /**
     * 界面进程绑上（或者引擎重启后又 start 了一次）调这里。端口和令牌没变、子进程还活着就什么都不做；
     * 变了（引擎重启、桥换了地址）就换一个新的子进程。
     */
    fun start(context: Context, port: Int, token: String) {
        if (port <= 0) return
        val app = context.applicationContext
        appContext = app
        synchronized(lock) {
            stopping = false
            wanted = true
            val alive = process?.isAlive == true
            if (alive && port == currentPort && token == currentToken) return
            currentPort = port
            currentToken = token
            if (alive) {
                // 引擎重启了，桥的地址变了：旧子进程连的是旧桥，直接换掉。
                Log.i(TAG, "bridge moved to port $port; restarting the python process")
                process?.destroy()
                process = null
            }
            spawn(app)
        }
    }

    /**
     * 独立受控调试 worker；与普通 python_run 子进程并存、各自独立解释器。
     * workspace 必须来自 broker 验证后由桥转交的当前项目目录（files/home/.zcode/workspace 下一层真实目录）。
     * 带新 requestKey 的新一波 start（比如上一次 stop 后立刻 restart）会替换还没退完的旧 worker，保证全新解释器；
     * 同一波 start 的重复 Intent 投递（startService + bindService/onBind）且工作区一致时才去重，绝不跨工作区复用。
     */
    fun startDebug(context: Context, port: Int, token: String, requestKey: String = "", workspace: String = "") {
        if (port <= 0 || token.isEmpty() || requestKey.isEmpty() || projectBucketName(workspace) == null) {
            Log.e(TAG, "refusing debug worker launch without dedicated token, requestKey or workspace")
            return
        }
        val app = context.applicationContext
        appContext = app
        if (!isDirectChildDirectory(File(EnginePaths.homeDir(app), ".zcode/workspace"), workspace)) {
            Log.e(TAG, "refusing debug worker launch for untrusted workspace")
            return
        }
        synchronized(lock) {
            stopping = false
            val alive = debugProcess?.isAlive == true
            val sameBridge = alive && port == debugPort && token == debugToken
            val decision = decideDebugStart(
                alive = alive,
                sameBridge = sameBridge,
                sameRequestKey = requestKey == debugRequestKey,
                requestKeyProvided = requestKey.isNotEmpty(),
                sameWorkspace = workspace == debugWorkspace,
            )
            if (decision == PythonDebugStartAction.REUSE) return
            if (alive) {
                Log.i(TAG, "replacing python debug process for a fresh debug session")
                debugProcess?.destroy()
                debugProcess = null
            }
            debugPort = port
            debugToken = token
            debugRequestKey = requestKey
            debugWorkspace = workspace
            spawn(app, debug = true, workspace = workspace)
        }
    }

    /** 服务销毁时调：不要再拉新的了。 */
    fun stop() {
        synchronized(lock) {
            stopping = true
            wanted = false
            process?.destroy()
            process = null
            debugProcess?.destroy()
            debugProcess = null
        }
    }

    private fun spawn(context: Context, debug: Boolean = false, workspace: String = "") {
        var debugConfigFile: File? = null
        var workerLibsDir: File? = null
        var workerTmpDir: File? = null
        var startedChild: Process? = null
        try {
            val beganAt = SystemClock.elapsedRealtime()
            prepareRuntime(context)
            val nativeDir = context.applicationInfo.nativeLibraryDir
            val launcher = File(nativeDir, "libzcpython.so")
            if (!launcher.isFile) {
                Log.e(TAG, "缺少 Python 启动器：${launcher.path}")
                return
            }
            val engineDir = engineDir(context) ?: run {
                Log.e(TAG, "找不到引擎目录里的 python worker")
                return
            }
            val worker = File(engineDir, workerFileName(debug))
            if (!worker.isFile) {
                Log.e(TAG, "缺少 Python worker：${worker.path}")
                return
            }
            val bucket = if (debug) projectBucketName(workspace).orEmpty() else ""
            val launchId = if (debug) UUID.randomUUID().toString().replace("-", "") else ""
            val configFile = writeConfig(context, debug, workspace, launchId)
            debugConfigFile = configFile.takeIf { debug }
            // 普通 worker 仍用全局 ~/.zcode/python-libs（行为不变）；调试 worker 的共享库软链目录与临时目录都放在当前项目桶内，
            // 按 launchId 隔离（ProjectCaches 可见/可清理）：libsDir 供 LD_LIBRARY_PATH 与 worker 软链使用，tmpDir 作本次调试的 TMPDIR，
            // 既不写全局/公共目录，也不会跨项目或跨会话串用临时文件与同名 .so。退出/失败只 NOFOLLOW 删除本 launch 这两个目录。
            val libsDir = if (debug) {
                debugLibsDir(EnginePaths.homeDir(context), bucket, launchId).also { workerLibsDir = it }
            } else {
                File(EnginePaths.homeDir(context), ".zcode/python-libs")
            }
            val launchTmpDir = if (debug) {
                debugTmpDir(EnginePaths.homeDir(context), bucket, launchId).also { workerTmpDir = it }
            } else {
                EnginePaths.tmpDir(context)
            }
            val files = context.filesDir
            val builder = ProcessBuilder(launcher.path, worker.path)
            builder.redirectErrorStream(true)
            val logFile = File(EnginePaths.logsDir(context), logFileName(debug))
            builder.redirectOutput(ProcessBuilder.Redirect.appendTo(logFile))
            val env = builder.environment()
            env["HOME"] = EnginePaths.homeDir(context).path
            env["TMPDIR"] = launchTmpDir.apply { mkdirs() }.path
            env["PATH"] = "${EnginePaths.binDir(context).path}:/system/bin:/system/xbin"
            // libpython 和扩展模块（math、zlib、_sqlite3…）都在安装库目录里；Pillow 自己的库在 site/chaquopy/lib，
            // 由 zcode_runner 在封存前用全局可见的方式加载。这里把安装库目录显式放进搜索路径，免得扩展模块找不到 libpython。
            env["LD_LIBRARY_PATH"] = listOf(
                nativeDir,
                File(context.filesDir, "chaquopy-ext/site/chaquopy/lib").path,
                libsDir.apply { mkdirs() }.path,
            ).joinToString(":")
            env["PYTHONPATH"] = pythonPath(context)
            env["ZCODE_PY_CONFIG"] = configFile.path
            env["ZCODE_PY_BRIDGE_PORT"] = (if (debug) debugPort else currentPort).toString()
            env["ZCODE_PY_BRIDGE_TOKEN"] = if (debug) debugToken else currentToken
            if (debug) {
                env["ZCODE_PY_DEBUG_REQUEST_KEY"] = debugRequestKey
                env["ZCODE_PY_DEBUG_LIBS_DIR"] = libsDir.path
            } else {
                env.remove("ZCODE_PY_DEBUG_REQUEST_KEY")
                env.remove("ZCODE_PY_DEBUG_LIBS_DIR")
            }
            env["ZCODE_PY_MEMORY_KB"] = MEMORY_LIMIT_KB.toString()
            env["ZCODE_PY_TIMEOUT_MS"] = DEFAULT_TIMEOUT_MS.toString()
            env["ZCODE_PY_MAX_TIMEOUT_MS"] = MAX_TIMEOUT_MS.toString()
            // 原生护栏：和执行 node 命令时同一套。开关跟着「命令行增强保护」；「整个存储」那一档不限制范围，不装。
            val guard = File(nativeDir, "libzcguard.so")
            val guardEnabled = EnginePrefs.nativeGuardEnabled(context) && EnginePrefs.fileAccessScope(context) != FileAccessScope.Storage
            if (guardEnabled && guard.isFile) {
                env["LD_PRELOAD"] = guard.path
                env["ZCODE_GUARD_RULES"] = File(files, "run/guard-rules.json").path
                // 「只记录一轮」（诊断包才认，files/run/guard-observe.flag）：这一轮里 Python 也只记录不拦，和模型的命令一致。
                val observeRound = (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
                    File(files, "run/guard-observe.flag").isFile
                env["ZCODE_GUARD_MODE"] = if (observeRound) "observe" else EnginePrefs.pythonGuardMode(context)
            }
            val started = builder.start()
            startedChild = started
            synchronized(lock) {
                if (debug) {
                    debugProcess = started
                    debugStartedAt = SystemClock.elapsedRealtime()
                } else {
                    process = started
                    startedAt = SystemClock.elapsedRealtime()
                }
            }
            Log.i(TAG, "python process started (pid ${pidOf(started)}, ${SystemClock.elapsedRealtime() - beganAt} ms, debug=$debug, guard=${if (guardEnabled) EnginePrefs.pythonGuardMode(context) else "off"})")
            Thread({ watch(started, debug, debugConfigFile, workerLibsDir, workerTmpDir) }, if (debug) "zcode-python-debug-watch" else "zcode-python-watch").start()
        } catch (error: Throwable) {
            if (debug) {
                // builder.start() 成功后若 Log/Thread.start/OOM 等抛异常，watch 线程可能从未启动：必须先杀掉已拉起子进程再 NOFOLLOW 清理，绝不留下脱管调试进程。
                synchronized(lock) {
                    if (startedChild != null && debugProcess === startedChild) debugProcess = null
                }
                stopOrphanedDebugChildAndCleanup(startedChild, debugConfigFile, workerLibsDir, workerTmpDir)
            }
            Log.e(TAG, "cannot start the python process (debug=$debug)", error)
        }
    }

    /** 子进程的 pid。Process.pid() 在有的安卓版本上没有，反射读字段，读不到就记成 -1。 */
    private fun pidOf(process: Process): Int = runCatching {
        Process::class.java.getDeclaredField("pid").apply { isAccessible = true }.getInt(process)
    }.getOrDefault(-1)

    /** 看着子进程：普通 worker 按原策略重启；调试 worker 退出只清自己的引用并回收本 launch 的配置/软链目录/临时目录，绝不自动重启或误删新会话/项目资源。 */
    private fun watch(child: Process, debug: Boolean = false, debugConfigFile: File? = null, debugLibsDir: File? = null, debugTmpDirFile: File? = null) {
        val code = runCatching { child.waitFor() }.getOrDefault(-1)
        Log.i(TAG, "python process exited (code $code, debug=$debug)")
        synchronized(lock) {
            if (debug) {
                if (debugProcess === child) debugProcess = null
            } else {
                if (process === child) process = null
                if (stopping || !wanted) return
                // 活过 10 秒说明不是「一起来就崩」，把退避计数清零；连着崩就慢慢拉长，最多 5 秒。
                if (SystemClock.elapsedRealtime() - startedAt > 10_000) restarts = 0
                restarts += 1
                val delay = minOf(200L * restarts, 5_000L)
                Log.i(TAG, "restarting the python process in $delay ms")
                val context = appContext
                if (context == null) return
                Thread({
                    Thread.sleep(delay)
                    val shouldSpawn = synchronized(lock) { !stopping && wanted && process == null }
                    if (shouldSpawn) spawn(context)
                }, "zcode-python-restart").start()
            }
        }
        if (debug) {
            deleteTreeNoFollowLinks(debugConfigFile)
            deleteTreeNoFollowLinks(debugLibsDir)
            deleteTreeNoFollowLinks(debugTmpDirFile)
        }
    }

    /**
     * 把安装包里的运行时放到磁盘上：
     *  - `files/chaquopy/`：标准库和引导的压缩包（`.imy`）、引导用的原生模块（math、zlib 这些），给子进程当 PYTHONPATH；
     *  - `files/chaquopy-ext/`：pip 包装出来的 site、app，以及标准库的原生模块（导入只认真实文件）。
     * 按安装时间戳判断要不要重做（覆盖安装后重做一次）。
     */
    @Synchronized
    private fun prepareRuntime(context: Context) {
        val root = File(context.filesDir, "chaquopy")
        val ext = File(context.filesDir, "chaquopy-ext")
        val stamp = File(ext, ".stamp")
        val apkTime = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime }.getOrDefault(0L)
        if (stamp.exists() && stamp.readText().trim() == apkTime.toString() && File(root, "stdlib-common.imy").isFile) return
        val beganAt = SystemClock.elapsedRealtime()
        // 1. 压缩包和引导原生模块（Chaquopy 原来在 Python.start 时做，现在我们自己做）。
        root.deleteRecursively()
        copyAssetTree(context, "chaquopy", root)
        // 2. pip 包和标准库的原生模块解成真实文件（zipimport 读不了 .so）。
        var files = 0
        for ((asset, target) in listOf("requirements-common.imy" to "site", "app.imy" to "app", "stdlib-arm64-v8a.imy" to "stdlib-native")) {
            val dir = File(ext, target)
            dir.deleteRecursively()
            ZipInputStream(context.assets.open("chaquopy/$asset")).use { zip ->
                while (true) {
                    val entry = zip.nextEntry ?: break
                    if (!ZipEntrySafety.isInsideDirectory(dir, entry.name)) throw IllegalStateException("压缩包里有越界的条目：${entry.name}")
                    val out = File(dir, entry.name)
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
        ext.mkdirs()
        stamp.writeText(apkTime.toString())
        Log.i(TAG, "runtime prepared: $files files, ${SystemClock.elapsedRealtime() - beganAt} ms")
    }

    /** 把 assets 下的一整棵目录复制到 [target]（子进程要按文件路径读，不能用 AssetManager 直接打开）。 */
    private fun copyAssetTree(context: Context, assetPath: String, target: File) {
        val children = context.assets.list(assetPath) ?: return
        if (children.isEmpty()) {
            target.parentFile?.mkdirs()
            context.assets.open(assetPath).use { input -> target.outputStream().use { input.copyTo(it) } }
            return
        }
        target.mkdirs()
        for (child in children) copyAssetTree(context, "$assetPath/$child", File(target, child))
    }

    /** 引擎目录（`files/engine/<版本>`）：worker 脚本在那里。 */
    private fun engineDir(context: Context): File? {
        val version = runCatching { context.assets.open("engine.sha256").bufferedReader().readText().trim().take(16) }.getOrNull() ?: return null
        val dir = File(EnginePaths.engineRoot(context), version)
        return dir.takeIf { File(it, "python-worker.py").isFile }
    }

    /** 子进程的 PYTHONPATH：标准库和引导的压缩包、引导原生模块、解出来的 site / app / 标准库原生模块。 */
    private fun pythonPath(context: Context): String {
        val chaquopy = File(context.filesDir, "chaquopy")
        val ext = File(context.filesDir, "chaquopy-ext")
        return listOf(
            File(chaquopy, "stdlib-common.imy"),
            File(chaquopy, "stdlib-arm64-v8a.imy"),
            File(chaquopy, "bootstrap.imy"),
            File(chaquopy, "bootstrap-native/arm64-v8a"),
            File(ext, "stdlib-native"),
            File(ext, "site"),
            File(ext, "app"),
        ).joinToString(":") { it.path }
    }

    /** boot 配置写到文件里交给 worker（普通 worker 沿用固定文件名；调试 worker 每次启动独立文件，避免晚启动的旧进程读到新配置）。 */
    private fun writeConfig(context: Context, debug: Boolean, workspace: String, launchId: String): File {
        val name = if (debug) "python-debug-config-$launchId.json" else configFileName(false)
        val file = File(context.filesDir, "run/$name").apply { parentFile?.mkdirs() }
        file.writeText(config(context, debug, workspace))
        return file
    }

    /** 以下纯函数给 JVM 单测直接钉住启动配置映射（普通 worker / 调试 worker 绝不混用脚本、配置和日志）。 */
    internal fun workerFileName(debug: Boolean): String = if (debug) "python-debug-worker.py" else "python-worker.py"

    internal fun logFileName(debug: Boolean): String = if (debug) "python-debug.log" else "python.log"

    internal fun configFileName(debug: Boolean): String = if (debug) "python-debug-config.json" else "python-config.json"

    internal fun decideDebugStart(
        alive: Boolean,
        sameBridge: Boolean,
        sameRequestKey: Boolean,
        requestKeyProvided: Boolean,
        sameWorkspace: Boolean = true,
    ): PythonDebugStartAction = when {
        !alive -> PythonDebugStartAction.START
        !sameBridge || !sameWorkspace -> PythonDebugStartAction.REPLACE
        requestKeyProvided && !sameRequestKey -> PythonDebugStartAction.REPLACE
        else -> PythonDebugStartAction.REUSE
    }

    /** 与 engine/project-tools.mjs / project-deps.mjs 的 normalizeProjectRoot 完全一致：只归一 /data/user/0 别名。 */
    internal fun normalizeProjectRoot(root: String): String = when {
        root == "/data/user/0" -> "/data/data"
        root.startsWith("/data/user/0/") -> "/data/data" + root.removePrefix("/data/user/0")
        else -> root
    }

    /** 当前项目桶名：sha256(normalizeProjectRoot(workspace)) 前 16 位小写十六进制，与 depsRoot 同算法。 */
    internal fun projectBucketName(workspace: String): String? {
        if (workspace.length !in 2..4096 || !workspace.startsWith("/") || workspace.any { it.isISOControl() }) return null
        val normalized = normalizeProjectRoot(workspace).trimEnd('/').ifEmpty { "/" }
        val digest = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray(Charsets.UTF_8))
        val hex = "0123456789abcdef"
        val out = StringBuilder(digest.size * 2)
        for (byte in digest) {
            val v = byte.toInt() and 0xff
            out.append(hex[v ushr 4]).append(hex[v and 0x0f])
        }
        return out.toString().take(16)
    }

    /** 纯 JVM 可测：目录解析真实路径后必须是 root 正好下一层真实目录（不信任符号链接叶或子目录）。 */
    internal fun isDirectChildDirectory(root: File, childPath: String): Boolean {
        if (childPath.length !in 2..4096 || !childPath.startsWith("/") || childPath.any { it.isISOControl() }) return false
        if (runCatching { java.nio.file.Files.isSymbolicLink(File(childPath).toPath()) }.getOrDefault(true)) return false
        val canonicalRoot = runCatching { root.canonicalFile }.getOrNull() ?: return false
        val canonicalChild = runCatching { File(childPath).canonicalFile }.getOrNull() ?: return false
        return canonicalChild.isDirectory && canonicalChild.parentFile == canonicalRoot && canonicalChild.name.isNotEmpty()
    }

    /** 普通 worker：siteRoots 为 projects 父目录（行为不变）；调试 worker：siteRoots 只有当前项目桶目录。 */
    internal fun projectSiteRoots(projectsRoot: File, debug: Boolean, bucket: String): List<String> =
        if (debug) listOf(File(projectsRoot, bucket).path) else listOf(projectsRoot.path)

    /** 当前项目桶目录：<home>/.zcode/projects/<项目桶哈希>（ProjectCaches 的项目桶目录）。 */
    internal fun projectBucketDir(home: File, bucket: String): File = File(home, ".zcode/projects/$bucket")

    /** 调试 worker 专属共享库软链目录：在当前项目桶内 <桶>/python-debug-libs/<本次启动 id>，ProjectCaches 可见，不在全局 python-libs/python-libs-debug 下。 */
    internal fun debugLibsDir(home: File, bucket: String, launchId: String): File =
        File(projectBucketDir(home, bucket), "python-debug-libs/$launchId")

    /** 调试 worker 本次启动专属临时目录 TMPDIR：在当前项目桶内 <桶>/python-debug-tmp/<本次启动 id>，普通 python_run 不用它。 */
    internal fun debugTmpDir(home: File, bucket: String, launchId: String): File =
        File(projectBucketDir(home, bucket), "python-debug-tmp/$launchId")

    /**
     * 调试 spawn 在 builder.start() 成功后发生异常的兜底回收（仅调试分支调用，普通 python_run 路径不变）：
     * 先 destroy（SIGTERM），500ms 未退出则 destroyForcibly（SIGKILL）并短等回收，最后 NOFOLLOW 清理本 launch 的配置/软链目录/临时目录。
     * 纯 JVM 可测（不调用 android.util.Log），超时均有上限，绝不无限阻塞。
     */
    internal fun stopOrphanedDebugChildAndCleanup(child: Process?, configFile: File?, libsDir: File?, tmpDir: File?) {
        if (child != null) {
            runCatching { child.destroy() }
            val exitedAfterTerm = runCatching { child.waitFor(500, TimeUnit.MILLISECONDS) }.getOrDefault(false)
            if (!exitedAfterTerm) {
                runCatching { child.destroyForcibly() }
                runCatching { child.waitFor(1_000, TimeUnit.MILLISECONDS) }
            }
        }
        deleteTreeNoFollowLinks(configFile)
        deleteTreeNoFollowLinks(libsDir)
        deleteTreeNoFollowLinks(tmpDir)
    }

    /**
     * 逐项 NOFOLLOW（lstat 语义）安全删除：绝不使用 File.deleteRecursively/walkBottomUp。
     * stdlib 的 deleteRecursively 内部走 FileTreeWalk → File.isDirectory/listFiles 会跟随目录软链，
     * 而 libs_dir 里恰恰放着指向项目 .so 的软链（甚至可能是同名 .so 的目录软链或根目录被替换成软链）。
     * 这里遇软链（含断链、根软链）只 deleteIfExists 删链接本身；只有 lstat 确认为真实目录才展开子项。
     * 已知理论 TOCTOU 窗口：公开 Files.newDirectoryStream 在 JDK/Android Unix provider 上返回普通 DirectoryStream 而非
     * SecureDirectoryStream（不可经公共 API 取得 dir_fd 相对删除），故 lstat 判为目录与打开目录之间存在极小同 UID 并发换链窗口。
     * 正常退出清理发生在 child.waitFor() 确认目标进程已死之后，目标本身无法竞争；不对内部 provider 用反射以免引入不兼容实现。
     */
    internal fun deleteTreeNoFollowLinks(target: File?): Boolean {
        if (target == null) return true
        val path = target.toPath()
        val attrs = try {
            Files.readAttributes(path, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        } catch (error: NoSuchFileException) {
            return true
        } catch (error: Throwable) {
            return false
        }
        if (attrs.isSymbolicLink || !attrs.isDirectory) {
            return try {
                Files.deleteIfExists(path)
                true
            } catch (error: Throwable) {
                false
            }
        }
        var allOk = true
        try {
            Files.newDirectoryStream(path).use { stream ->
                for (entry in stream) {
                    if (!deleteTreeNoFollowLinks(entry.toFile())) allOk = false
                }
            }
        } catch (error: Throwable) {
            allOk = false
        }
        return try {
            Files.deleteIfExists(path)
            allOk
        } catch (error: Throwable) {
            false
        }
    }

    /** 护栏的规则（最长前缀优先）：App 自己的目录可读写，其中几处敏感的不可碰；Python 自己的目录只读；系统目录只读。 */
    private fun config(context: Context, debug: Boolean = false, workspace: String = ""): String {
        val app = context.applicationInfo.dataDir
        val chaquopy = File(context.filesDir, "chaquopy").path
        val packageName = context.packageName
        val home = EnginePaths.homeDir(context)
        // 项目级 Python 包（zc_dep_install py-data）：装在 <home>/.zcode/projects/<名字>/deps/py-data/site-packages。
        // 普通 python_run 仍只给 projects 父目录（每次 run 全桶扫描行为不变）；内置调试 worker 只给当前项目桶目录，
        // 并带 siteRootsAreBuckets=true / debugWorkspace，nativeLoadRoots 同样只含该桶，绝不扫描其它桶。
        val projectsRoot = File(home, ".zcode/projects")
        val bucket = if (debug) projectBucketName(workspace).orEmpty() else ""
        if (debug && bucket.isNotEmpty()) projectBucketDir(home, bucket).mkdirs()
        val siteRoots = projectSiteRoots(projectsRoot, debug, bucket)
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
            // 1.7.4：访问令牌和引擎状态挪进 files/run/private（秘密目录），Python 也碰不到。
            rule(File(app, "files/run/private").path, "deny"),
            rule(File(app, "files/logs").path, "deny"),
            rule(File(app, "files/build-tools").path, "deny"),
            rule(File(app, "files/go").path, "deny"),
            // 2026-12-11 补：GCC 的头文件和运行库、给 Node 用的证书清单。名单只有一份（engine/file-guard.cjs 的
            // APP_PROTECTED_ROOTS），这里必须跟着它——tools/test-file-guard.cjs 对着这段源码钉着两边一致。
            rule(File(app, "files/gcc").path, "deny"),
            // CMake / CTest / Ninja 的版本化资源和受保护稳定视图（1.7.6）：和 GCC 数据一样只许读不许写。
            rule(File(app, "files/cmake").path, "deny"),
            rule(File(app, "files/share").path, "deny"),
            // protoc 的标准 .proto 库（1.7.x）：和 GCC 的数据一样只许读不许写（名单跟着 engine/file-guard.cjs）。
            rule(File(app, "files/protoc").path, "deny"),
            // 内置 Poppler 运行资源与 current 软链：与 file-guard APP_PROTECTED_ROOTS 同步为受保护（deny），
            // 不进秘密目录名单（file-guard 侧允许读、禁止写）；PythonHost 也不注入任何 Poppler/fontconfig 环境变量。
            rule(File(app, "files/poppler").path, "deny"),
            // GDB 的运行数据（1.7.5）：和 protoc 一样只由 App 安装，Python 不能改写。
            rule(File(app, "files/gdb").path, "deny"),
            rule(File(app, "files/certs").path, "deny"),
            rule(File(app, "files/signing").path, "deny"),
            // 对外无线调试的本机钥匙和配对记录（1.6.5）：和签名密钥一个待遇，Python 里也碰不到。
            rule(File(app, "files/adbw").path, "deny"),
            // 命令行工具（1.6.6）：装好的程序不许改写；它的家（登录凭据、缓存）连读都不许——只有那个工具自己的进程碰得到。
            rule(File(app, "files/cli").path, "deny"),
            rule(File(app, "files/cli-home").path, "deny"),
            // 密码箱（1.7.4）：箱子文件只由界面进程读写，Python 里也碰不到（名单跟着 engine/file-guard.cjs）。
            rule(File(app, "files/vault").path, "deny"),
            rule(File(home, ".zcode/v2").path, "deny"),
            rule(File(app, "shared_prefs").path, "deny"),
            rule(File(app, "databases").path, "deny"),
            rule(File(app, "lib").path, "deny"),
        )
        val json = JSONObject()
            .put("chaquopyDir", chaquopy)
            .put("siteDir", File(context.filesDir, "chaquopy-ext/site").path)
            .put("appDir", File(context.filesDir, "chaquopy-ext/app").path)
            // 允许加载原生模块的目录（zcode_runner 的审计钩子按它判）：标准库的、引导的，再加上 pip 包所在的 site——
            // 随包带的 Pillow 这类带原生扩展的包，扩展模块（_imaging.so）就在 site 里，不列进来 import PIL 会被拦（2026-12-07 真机上踩到）。
            // site 在两边护栏里都是只读，所以模型往里写不了、换不了这些模块。
            .put("nativeDirs", JSONArray(listOf(File(context.filesDir, "chaquopy-ext/stdlib-native").path, "$chaquopy/bootstrap-native/arm64-v8a", File(context.filesDir, "chaquopy-ext/site").path)))
            // 项目级包的目录：nativeLoadRoots 只用来「允许加载原生模块」，不塞进 nativeDirs（否则 boot 会把目录顶层所有 .so 挨个 import）。
            .put("siteRoots", JSONArray(siteRoots))
            .put("nativeLoadRoots", JSONArray(siteRoots))
            // matplotlib 的配置目录（字体缓存之类）默认会去 $HOME/.config，那个位置护栏不让写，所以指到 App 目录里。
            .put("mplConfigDir", File(home, ".zcode/mplconfig").apply { mkdirs() }.path)
            .put("rules", JSONArray(rules))
            // lxml 的开关跟着原生护栏：护栏真拦着才放它进来（zcode_runner 里检查）。
            .put("nativeGuard", EnginePrefs.nativeGuardEnabled(context) && EnginePrefs.fileAccessScope(context) != FileAccessScope.Storage
                && EnginePrefs.pythonGuardMode(context) == "enforce")
        if (debug) {
            json.put("siteRootsAreBuckets", true).put("debugWorkspace", workspace)
        }
        return json.toString()
    }
}
