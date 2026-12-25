package com.tangzhuo.zcode.engine

import android.content.Context
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest
import java.util.Collections
import java.util.IdentityHashMap
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream

/** 普通 python_run / 调试 worker 的启动去重键：角色 + 端口 + token + requestKey + canonical workspace。 */
internal data class PythonWorkerKey(
    val role: String,
    val port: Int,
    val token: String,
    val requestKey: String,
    val canonicalWorkspace: String,
) {
    val debug: Boolean get() = role == "python-debug"
}

/** Python 子进程状态：Starting / Failed 绝不携带端口或 token，Ready 才携带完整 port + token。 */
sealed interface PythonWorkerState {
    data object Idle : PythonWorkerState
    data class Starting(val role: String) : PythonWorkerState
    data class Ready(val role: String, val port: Int, val token: String, val pid: Int = -1) : PythonWorkerState
    data class Failed(val role: String, val reason: String) : PythonWorkerState
}

/** 可被协调器管理的子进程句柄（生产包 java.lang.Process，单测可注入假子进程）。 */
internal interface PythonChildHandle {
    val isAlive: Boolean
    val pid: Int
    fun destroy()
    fun awaitExit(): Int
}

private class PythonProcessHandle(
    val process: Process,
    val key: PythonWorkerKey,
) : PythonChildHandle {
    override val isAlive: Boolean get() = process.isAlive
    override val pid: Int get() = runCatching {
        Process::class.java.getDeclaredField("pid").apply { isAccessible = true }.getInt(process)
    }.getOrDefault(-1)

    override fun destroy() {
        runCatching { process.destroy() }
    }

    override fun awaitExit(): Int = runCatching { process.waitFor() }.getOrDefault(-1)
}

/**
 * Python 子进程启动协调器（纯 Kotlin，JVM 可直接单测）：
 *  - 独立串行后台线程（executor）依次做 prepareRuntime → 写配置 → 起子进程；不拿锁做 IO；
 *  - 普通角色与调试角色各自独立槽位、独立状态与 generation，绝不混用或误杀对方；
 *  - 按 (role, port, token, requestKey, canonicalWorkspace) 去重：Starting 中或 Ready 存活时相同 key 重复投递直接忽略；
 *  - 每次新启动 / 替换 / 停止都递增 generation：排队或运行中的旧任务在每个阶段前后检查代次，过期立即中止；
 *    即使子进程刚拉起就发现已过期，也当场杀掉并清理，绝不发布；
 *  - 普通 worker 崩溃后沿用原退避策略重启；调试 worker 退出绝不自动重启。
 */
internal class PythonLaunchCoordinator(
    private val prepareRuntime: (shouldAbort: () -> Boolean) -> Boolean,
    private val writeConfig: (key: PythonWorkerKey, artifacts: MutableMap<String, Any?>, shouldAbort: () -> Boolean) -> Boolean,
    private val startChild: (key: PythonWorkerKey, artifacts: MutableMap<String, Any?>, shouldAbort: () -> Boolean) -> PythonChildHandle?,
    private val onChildGone: (handle: PythonChildHandle) -> Unit = {},
    private val scheduleRestart: (delayMs: Long, task: () -> Unit) -> Unit = { delayMs, task ->
        Thread({
            try {
                Thread.sleep(delayMs)
            } catch (_: InterruptedException) {
                return@Thread
            }
            task()
        }, "zcode-python-restart").apply { isDaemon = true }.start()
    },
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "python-worker-launch").apply { isDaemon = true }
    },
) {
    private val lock = Any()

    private val _normalState = MutableStateFlow<PythonWorkerState>(PythonWorkerState.Idle)
    private val _debugState = MutableStateFlow<PythonWorkerState>(PythonWorkerState.Idle)
    val normalState: StateFlow<PythonWorkerState> = _normalState.asStateFlow()
    val debugState: StateFlow<PythonWorkerState> = _debugState.asStateFlow()

    private class Slot(val debug: Boolean) {
        val role: String get() = if (debug) "python-debug" else "python"
        var generation = 0L
        var key: PythonWorkerKey? = null
        var wanted = false
        var pipelineQueued = false
        var child: PythonChildHandle? = null
        var startedAt = 0L
        var restarts = 0
    }

    private val normal = Slot(false)
    private val debug = Slot(true)
    private val handleKeys = Collections.synchronizedMap(IdentityHashMap<PythonChildHandle, PythonWorkerKey>())
    private val cleanedHandles = Collections.synchronizedSet(Collections.newSetFromMap(IdentityHashMap<PythonChildHandle, Boolean>()))

    fun state(role: String): StateFlow<PythonWorkerState> =
        if (role == PythonService.ROLE_DEBUG) debugState else normalState

    private fun slotFor(debugFlag: Boolean): Slot = if (debugFlag) debug else normal

    private fun stateFor(debugFlag: Boolean, value: PythonWorkerState) {
        if (debugFlag) _debugState.value = value else _normalState.value = value
    }

    private fun isAttemptWanted(debugFlag: Boolean, gen: Long): Boolean = synchronized(lock) {
        val s = slotFor(debugFlag)
        s.generation == gen && s.wanted
    }

    fun submit(key: PythonWorkerKey) {
        if (key.port !in 1..65535 || key.token.isEmpty()) return
        val myGen: Long
        val toKill: PythonChildHandle?
        synchronized(lock) {
            val slot = slotFor(key.debug)
            // 去重：同一 key 已在队列/正在准备或子进程仍活着 -> 直接忽略（覆盖连续 start + onBind 重复投递）。
            if (slot.wanted && slot.key == key && (slot.pipelineQueued || slot.child?.isAlive == true)) return
            slot.generation += 1
            myGen = slot.generation
            slot.key = key
            slot.wanted = true
            slot.restarts = 0
            slot.pipelineQueued = true
            toKill = slot.child
            slot.child = null
            stateFor(key.debug, PythonWorkerState.Starting(key.role))
        }
        toKill?.let { old ->
            runCatching { old.destroy() }
            cleanupHandleOnce(old)
        }
        executor.execute { runPipeline(key, myGen) }
    }

    private fun runPipeline(key: PythonWorkerKey, myGen: Long) {
        val debugFlag = key.debug
        val artifacts = HashMap<String, Any?>()
        val shouldAbort: () -> Boolean = { Thread.currentThread().isInterrupted || !isAttemptWanted(debugFlag, myGen) }
        try {
            if (shouldAbort()) return finishAborted(debugFlag, myGen)
            val prepOk = try {
                prepareRuntime(shouldAbort)
            } catch (t: Throwable) {
                false
            }
            if (!prepOk) return finishFailure(debugFlag, myGen, "python runtime preparation failed or interrupted")
            if (shouldAbort()) return finishAborted(debugFlag, myGen)

            val cfgOk = try {
                writeConfig(key, artifacts, shouldAbort)
            } catch (t: Throwable) {
                false
            }
            if (!cfgOk) return finishFailure(debugFlag, myGen, "python config write failed or interrupted")
            if (shouldAbort()) return finishAborted(debugFlag, myGen)

            val handle = try {
                startChild(key, artifacts, shouldAbort)
            } catch (t: Throwable) {
                null
            }
            if (handle == null) {
                if (shouldAbort()) return finishAborted(debugFlag, myGen)
                return finishFailure(debugFlag, myGen, "python process failed to start")
            }
            handleKeys[handle] = key
            val published = synchronized(lock) {
                val slot = slotFor(debugFlag)
                if (slot.generation != myGen || !slot.wanted) {
                    false
                } else {
                    slot.child = handle
                    slot.startedAt = clockMs()
                    slot.pipelineQueued = false
                    stateFor(debugFlag, PythonWorkerState.Ready(key.role, key.port, key.token, handle.pid))
                    true
                }
            }
            if (!published) {
                runCatching { handle.destroy() }
                cleanupHandleOnce(handle)
                return
            }
            // 看子进程的线程独立，不占串行启动线程。
            Thread({
                val exitCode = runCatching { handle.awaitExit() }.getOrDefault(-1)
                onChildExited(debugFlag, handle, exitCode)
            }, if (debugFlag) "zcode-python-debug-watch" else "zcode-python-watch").apply { isDaemon = true }.start()
        } catch (t: Throwable) {
            finishFailure(debugFlag, myGen, t.message ?: t.javaClass.simpleName)
        }
    }

    private fun finishAborted(debugFlag: Boolean, myGen: Long) {
        synchronized(lock) {
            val slot = slotFor(debugFlag)
            if (slot.generation == myGen) {
                slot.pipelineQueued = false
                if (!slot.wanted) stateFor(debugFlag, PythonWorkerState.Idle)
            }
        }
    }

    private fun finishFailure(debugFlag: Boolean, myGen: Long, reason: String) {
        synchronized(lock) {
            val slot = slotFor(debugFlag)
            if (slot.generation != myGen) return // 旧代失败不回写，绝不覆盖新代状态
            slot.pipelineQueued = false
            if (!slot.wanted) {
                stateFor(debugFlag, PythonWorkerState.Idle)
            } else {
                slot.wanted = false // 失败后不自动重试安装；下次显式 start 同 key 仍可重试
                stateFor(debugFlag, PythonWorkerState.Failed(slot.role, reason))
            }
        }
    }

    private fun onChildExited(debugFlag: Boolean, handle: PythonChildHandle, exitCode: Int) {
        cleanupHandleOnce(handle)
        var restart: (() -> Unit)? = null
        synchronized(lock) {
            val slot = slotFor(debugFlag)
            val isCurrent = slot.child === handle
            if (isCurrent) slot.child = null
            if (debugFlag) {
                if (isCurrent) {
                    slot.wanted = false
                    slot.pipelineQueued = false
                    stateFor(
                        true,
                        if (exitCode == 0) PythonWorkerState.Idle
                        else PythonWorkerState.Failed(slot.role, "debug worker exited (code $exitCode)"),
                    )
                }
            } else if (isCurrent) {
                if (slot.wanted && slot.key != null) {
                    // 普通 worker 按原策略退避重启：活过 10 秒清零退避计数，最多 5 秒一次。
                    if (clockMs() - slot.startedAt > 10_000) slot.restarts = 0
                    slot.restarts += 1
                    val delayMs = minOf(200L * slot.restarts, 5_000L)
                    val myGen = slot.generation
                    val restartKey = slot.key!!
                    slot.pipelineQueued = true
                    stateFor(false, PythonWorkerState.Starting(slot.role))
                    restart = {
                        scheduleRestart(delayMs) {
                            val stillWanted = synchronized(lock) {
                                slot.generation == myGen && slot.wanted && slot.pipelineQueued
                            }
                            if (stillWanted) executor.execute { runPipeline(restartKey, myGen) }
                        }
                    }
                } else if (slot.wanted == false) {
                    stateFor(false, PythonWorkerState.Idle)
                }
            }
        }
        restart?.invoke()
    }

    private fun cleanupHandleOnce(handle: PythonChildHandle, key: PythonWorkerKey? = null) {
        if (!cleanedHandles.add(handle)) return
        handleKeys.remove(handle)
        runCatching { onChildGone(handle) }
    }

    fun stopRole(debugFlag: Boolean) {
        val oldChild: PythonChildHandle?
        val oldKey: PythonWorkerKey?
        synchronized(lock) {
            val slot = slotFor(debugFlag)
            slot.generation += 1
            slot.wanted = false
            slot.pipelineQueued = false
            slot.restarts = 0
            oldChild = slot.child
            oldKey = slot.key
            slot.child = null
            slot.key = null
            stateFor(debugFlag, PythonWorkerState.Idle)
        }
        oldChild?.let {
            runCatching { it.destroy() }
            cleanupHandleOnce(it, oldKey)
        }
    }

    fun stopAll() {
        stopRole(false)
        stopRole(true)
    }

    fun shutdownExecutor() {
        stopAll()
        runCatching { executor.shutdownNow() }
    }
}

object PythonHost {
    private const val TAG = "zcode-python"

    /** 默认和最长执行时间（毫秒）。worker 从环境变量里读。 */
    const val DEFAULT_TIMEOUT_MS = 60_000L
    const val MAX_TIMEOUT_MS = 300_000L

    /**
     * 常驻内存的上限（KB）。超过了按超时一样处理：先回结果，再结束进程。
     * 1 GiB（用户 2026-12-13 定，`docs/01` 的 A118）。
     */
    const val MEMORY_LIMIT_KB = 1_048_576L

    @Volatile
    private var appContext: Context? = null

    private val coordinator = PythonLaunchCoordinator(
        prepareRuntime = { abort ->
            val app = appContext ?: return@PythonLaunchCoordinator false
            prepareRuntime(app, abort)
        },
        writeConfig = { key, artifacts, abort ->
            if (abort()) {
                false
            } else {
                val app = appContext
                if (app == null) {
                    false
                } else {
                    runCatching {
                        val debug = key.debug
                        val launchId = if (debug) UUID.randomUUID().toString().replace("-", "") else ""
                        val cfg = writeConfig(app, debug, if (debug) key.canonicalWorkspace else "", launchId)
                        artifacts["configFile"] = cfg
                        artifacts["launchId"] = launchId
                        true
                    }.getOrDefault(false)
                }
            }
        },
        startChild = { key, artifacts, abort ->
            val app = appContext
            if (app == null || abort()) {
                null
            } else {
                val handle = startChildProcess(app, key, artifacts, abort)
                if (handle != null && key.debug) {
                    debugLaunchFiles[handle] = Triple(
                        artifacts["configFile"] as? File,
                        artifacts["debugLibsDir"] as? File,
                        artifacts["debugTmpDir"] as? File,
                    )
                }
                handle
            }
        },
        onChildGone = { handle ->
            val dirs = debugLaunchFiles.remove(handle)
            if (dirs != null) {
                // 只回收本次调试 launch 自己的配置/软链目录/临时目录，绝不碰新会话或普通 worker 文件。
                deleteTreeNoFollowLinks(dirs.first)
                deleteTreeNoFollowLinks(dirs.second)
                deleteTreeNoFollowLinks(dirs.third)
            }
        },
    )

    // 记录每个调试 launch 专属目录：key = handle，退出/替换时只清它自己的一份。
    private val debugLaunchFiles = Collections.synchronizedMap(IdentityHashMap<PythonChildHandle, Triple<File?, File?, File?>>())

    /** 普通 worker 状态流（Idle / Starting / Ready / Failed）。 */
    val normalState: StateFlow<PythonWorkerState> get() = coordinator.normalState

    /** 调试 worker 状态流（Idle / Starting / Ready / Failed）。 */
    val debugState: StateFlow<PythonWorkerState> get() = coordinator.debugState

    fun state(role: String): StateFlow<PythonWorkerState> = coordinator.state(role)

    /**
     * 界面进程绑上（或者引擎重启后又 start 了一次）调这里：非阻塞投递到后台串行线程。
     * 端口和 token 没变、子进程活着或正在启动就什么都不做；变了才换新的普通子进程。
     */
    fun start(context: Context, port: Int, token: String) {
        if (port !in 1..65535 || token.isEmpty()) return
        appContext = context.applicationContext
        coordinator.submit(PythonWorkerKey(PythonService.ROLE_NORMAL, port, token, "", ""))
    }

    /**
     * 独立受控调试 worker；与普通 python_run 子进程并存、各自独立解释器。
     * 同一 key（端口、token、requestKey、canonical workspace 都一致）去重；key 不同才替换本角色 worker，绝不影响普通 worker。
     */
    fun startDebug(context: Context, port: Int, token: String, requestKey: String = "", workspace: String = "") {
        if (port !in 1..65535 || token.isEmpty() || requestKey.isEmpty() || projectBucketName(workspace) == null) {
            Log.e(TAG, "refusing debug worker launch without dedicated token, requestKey or workspace")
            return
        }
        val app = context.applicationContext
        appContext = app
        if (!isDirectChildDirectory(File(EnginePaths.homeDir(app), ".zcode/workspace"), workspace)) {
            Log.e(TAG, "refusing debug worker launch for untrusted workspace")
            return
        }
        val canonicalWs = runCatching { File(workspace).canonicalFile.path }.getOrDefault(workspace)
        coordinator.submit(PythonWorkerKey(PythonService.ROLE_DEBUG, port, token, requestKey, canonicalWs))
    }

    /** 按角色停止（普通 / 调试互不干扰）。 */
    fun stopRole(role: String) {
        coordinator.stopRole(role == PythonService.ROLE_DEBUG)
    }

    /** 服务销毁时调：中止在途运行时准备、停掉两个角色的子进程；可再次 start 恢复。 */
    fun stop() {
        coordinator.stopAll()
        ExternalExtractRunner.stopAll()
    }

    /** 起子进程（在 PythonLaunchCoordinator 的串行后台线程上执行；prepareRuntime 已由前一步完成）。 */
    private fun startChildProcess(
        context: Context,
        key: PythonWorkerKey,
        artifacts: MutableMap<String, Any?>,
        shouldAbort: () -> Boolean,
    ): PythonChildHandle? {
        val debug = key.debug
        val workspace = key.canonicalWorkspace
        var debugConfigFile: File? = artifacts["configFile"] as? File
        var workerLibsDir: File? = null
        var workerTmpDir: File? = null
        var startedChild: Process? = null
        return try {
            val beganAt = SystemClock.elapsedRealtime()
            val nativeDir = context.applicationInfo.nativeLibraryDir
            val launcher = File(nativeDir, "libzcpython.so")
            if (!launcher.isFile) {
                Log.e(TAG, "缺少 Python 启动器：${launcher.path}")
                return null
            }
            val engineDir = engineDir(context) ?: run {
                Log.e(TAG, "找不到引擎目录里的 python worker")
                return null
            }
            val worker = File(engineDir, workerFileName(debug))
            if (!worker.isFile) {
                Log.e(TAG, "缺少 Python worker：${worker.path}")
                return null
            }
            val bucket = if (debug) projectBucketName(workspace).orEmpty() else ""
            val launchId = artifacts["launchId"] as? String ?: UUID.randomUUID().toString().replace("-", "")
            if (debug) {
                workerLibsDir = debugLibsDir(EnginePaths.homeDir(context), bucket, launchId)
                workerTmpDir = debugTmpDir(EnginePaths.homeDir(context), bucket, launchId)
            }
            artifacts["debugLibsDir"] = workerLibsDir
            artifacts["debugTmpDir"] = workerTmpDir
            val libsDir = if (debug) {
                workerLibsDir!!
            } else {
                File(EnginePaths.homeDir(context), ".zcode/python-libs")
            }
            val launchTmpDir = if (debug) {
                workerTmpDir!!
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
            env["LD_LIBRARY_PATH"] = listOf(
                nativeDir,
                File(context.filesDir, "chaquopy-ext/site/chaquopy/lib").path,
                libsDir.apply { mkdirs() }.path,
            ).joinToString(":")
            env["PYTHONPATH"] = pythonPath(context)
            env["ZCODE_PY_CONFIG"] = (debugConfigFile ?: File(context.filesDir, "run/${configFileName(false)}")).path
            env["ZCODE_PY_BRIDGE_PORT"] = key.port.toString()
            env["ZCODE_PY_BRIDGE_TOKEN"] = key.token
            if (debug) {
                env["ZCODE_PY_DEBUG_REQUEST_KEY"] = key.requestKey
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
                val observeRound = (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
                    File(files, "run/guard-observe.flag").isFile
                env["ZCODE_GUARD_MODE"] = if (observeRound) "observe" else EnginePrefs.pythonGuardMode(context)
            }
            // 起子进程前最后一次确认没有被要求停止。
            if (shouldAbort()) {
                cleanupDebugLaunchArtifacts(debugConfigFile, workerLibsDir, workerTmpDir)
                return null
            }
            val started = builder.start()
            startedChild = started
            if (shouldAbort()) {
                // 刚拉起就被要求停止：当场回收，绝不留下脱管进程。
                stopOrphanedDebugChildAndCleanup(started, null, null, null)
                cleanupDebugLaunchArtifacts(debugConfigFile, workerLibsDir, workerTmpDir)
                return null
            }
            Log.i(TAG, "python process started (pid ${pidOf(started)}, ${SystemClock.elapsedRealtime() - beganAt} ms, debug=$debug, guard=${if (guardEnabled) EnginePrefs.pythonGuardMode(context) else "off"})")
            PythonProcessHandle(started, key)
        } catch (error: Throwable) {
            if (startedChild != null) {
                stopOrphanedDebugChildAndCleanup(startedChild, debugConfigFile, workerLibsDir, workerTmpDir)
            } else if (debug) {
                cleanupDebugLaunchArtifacts(debugConfigFile, workerLibsDir, workerTmpDir)
            }
            Log.e(TAG, "cannot start the python process (debug=$debug)", error)
            null
        }
    }

    private fun cleanupDebugLaunchArtifacts(configFile: File?, libsDir: File?, tmpDir: File?) {
        deleteTreeNoFollowLinks(configFile)
        deleteTreeNoFollowLinks(libsDir)
        deleteTreeNoFollowLinks(tmpDir)
    }

    /** 子进程的 pid。 */
    private fun pidOf(process: Process): Int = runCatching {
        Process::class.java.getDeclaredField("pid").apply { isAccessible = true }.getInt(process)
    }.getOrDefault(-1)

    /** 把安装包里的运行时放到磁盘上（JVM 核在 prepareRuntimeInto，staging 完成后原子就位）。 */
    private fun prepareRuntime(context: Context, shouldAbort: () -> Boolean): Boolean {
        val apkTime = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime }.getOrDefault(0L)
        return prepareRuntimeInto(
            filesDir = context.filesDir,
            apkTime = apkTime,
            source = RuntimeAssetSource(
                list = { path -> runCatching { context.assets.list(path) }.getOrNull() },
                open = { path -> context.assets.open(path) },
            ),
            shouldAbort = shouldAbort,
        )
    }

    /** 引擎目录（`files/engine/<版本>`）：worker 脚本在那里。 */
    private fun engineDir(context: Context): File? {
        val version = runCatching { context.assets.open("engine.sha256").bufferedReader().readText().trim().take(16) }.getOrNull() ?: return null
        val dir = File(EnginePaths.engineRoot(context), version)
        return dir.takeIf { File(it, "python-worker.py").isFile }
    }

    /** 子进程的 PYTHONPATH。 */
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

    private fun writeConfig(context: Context, debug: Boolean, workspace: String, launchId: String): File {
        val name = if (debug) "python-debug-config-$launchId.json" else configFileName(false)
        val file = File(context.filesDir, "run/$name").apply { parentFile?.mkdirs() }
        file.writeText(config(context, debug, workspace))
        return file
    }

    // 以下纯函数给 JVM 单测直接钉住启动配置映射（普通 worker / 调试 worker 绝不混用脚本、配置和日志）。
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

    internal fun normalizeProjectRoot(root: String): String = when {
        root == "/data/user/0" -> "/data/data"
        root.startsWith("/data/user/0/") -> "/data/data" + root.removePrefix("/data/user/0")
        else -> root
    }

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

    internal fun isDirectChildDirectory(root: File, childPath: String): Boolean {
        if (childPath.length !in 2..4096 || !childPath.startsWith("/") || childPath.any { it.isISOControl() }) return false
        if (runCatching { Files.isSymbolicLink(File(childPath).toPath()) }.getOrDefault(true)) return false
        val canonicalRoot = runCatching { root.canonicalFile }.getOrNull() ?: return false
        val canonicalChild = runCatching { File(childPath).canonicalFile }.getOrNull() ?: return false
        return canonicalChild.isDirectory && canonicalChild.parentFile == canonicalRoot && canonicalChild.name.isNotEmpty()
    }

    internal fun projectSiteRoots(projectsRoot: File, debug: Boolean, bucket: String): List<String> =
        if (debug) listOf(File(projectsRoot, bucket).path) else listOf(projectsRoot.path)

    internal fun projectBucketDir(home: File, bucket: String): File = File(home, ".zcode/projects/$bucket")

    internal fun debugLibsDir(home: File, bucket: String, launchId: String): File =
        File(projectBucketDir(home, bucket), "python-debug-libs/$launchId")

    internal fun debugTmpDir(home: File, bucket: String, launchId: String): File =
        File(projectBucketDir(home, bucket), "python-debug-tmp/$launchId")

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
            rule(File(app, "files/run/private").path, "deny"),
            rule(File(app, "files/logs").path, "deny"),
            rule(File(app, "files/build-tools").path, "deny"),
            rule(File(app, "files/go").path, "deny"),
            rule(File(app, "files/gcc").path, "deny"),
            rule(File(app, "files/cmake").path, "deny"),
            rule(File(app, "files/share").path, "deny"),
            rule(File(app, "files/protoc").path, "deny"),
            rule(File(app, "files/poppler").path, "deny"),
            rule(File(app, "files/gdb").path, "deny"),
            rule(File(app, "files/certs").path, "deny"),
            rule(File(app, "files/signing").path, "deny"),
            rule(File(app, "files/adbw").path, "deny"),
            rule(File(app, "files/cli").path, "deny"),
            rule(File(app, "files/cli-home").path, "deny"),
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
            .put("nativeDirs", JSONArray(listOf(File(context.filesDir, "chaquopy-ext/stdlib-native").path, "$chaquopy/bootstrap-native/arm64-v8a", File(context.filesDir, "chaquopy-ext/site").path)))
            .put("siteRoots", JSONArray(siteRoots))
            .put("nativeLoadRoots", JSONArray(siteRoots))
            .put("mplConfigDir", File(home, ".zcode/mplconfig").apply { mkdirs() }.path)
            .put("rules", JSONArray(rules))
            .put("nativeGuard", EnginePrefs.nativeGuardEnabled(context) && EnginePrefs.fileAccessScope(context) != FileAccessScope.Storage
                && EnginePrefs.pythonGuardMode(context) == "enforce")
        if (debug) {
            json.put("siteRootsAreBuckets", true).put("debugWorkspace", workspace)
        }
        return json.toString()
    }
}

enum class PythonDebugStartAction { REUSE, START, REPLACE }

/** 运行时资产读取抽象（生产是 AssetManager，单测是内存合成文件）。 */
internal class RuntimeAssetSource(
    val list: (String) -> Array<String>?,
    val open: (String) -> InputStream,
)

/**
 * Python 运行时准备（纯 JVM 可测，P0-7）：
 *  - 快路径：`.stamp` 匹配当前 APK 时间戳且关键锚点 `stdlib-common.imy` 在 -> 直接返回 true；
 *  - 重做时全部先写进 `filesDir/.chaquopy-staging-*` 下，逐步检查 `shouldAbort()`；在 staging 里写好 `.stamp` 后，
 *    先原子替换 `chaquopy/`，最后原子替换携带 `.stamp` 的 `chaquopy-ext/`（提交标记最后就位）；
 *  - 中断/异常：只删 staging，旧的可用运行时与 `.stamp` 原样不动；下次启动可干净恢复。
 */
internal fun prepareRuntimeInto(
    filesDir: File,
    apkTime: Long,
    source: RuntimeAssetSource,
    shouldAbort: () -> Boolean = { false },
    onEntryPrepared: (index: Int) -> Unit = {},
): Boolean {
    val root = File(filesDir, "chaquopy")
    val ext = File(filesDir, "chaquopy-ext")
    val stamp = File(ext, ".stamp")
    val validStamp = runCatching { stamp.isFile && stamp.readText().trim() == apkTime.toString() }.getOrDefault(false)
    if (validStamp && File(root, "stdlib-common.imy").isFile) return true

    // 清理上次进程被杀残留的 staging（NOFOLLOW）。
    filesDir.listFiles()?.filter { it.name.startsWith(".chaquopy-staging-") }?.forEach { PythonHost.deleteTreeNoFollowLinks(it) }

    val staging = File(filesDir, ".chaquopy-staging-${UUID.randomUUID()}")
    val stageRoot = File(staging, "chaquopy")
    val stageExt = File(staging, "chaquopy-ext")
    var entryCounter = 0

    fun abortIfNeeded() {
        if (shouldAbort() || Thread.currentThread().isInterrupted) throw RuntimePreparationAborted()
    }

    fun copyTree(assetPath: String, target: File) {
        abortIfNeeded()
        val children = source.list(assetPath) ?: emptyArray()
        if (children.isEmpty()) {
            target.parentFile?.mkdirs()
            source.open(assetPath).use { input -> target.outputStream().use { out -> input.copyTo(out) } }
            entryCounter++
            onEntryPrepared(entryCounter)
            return
        }
        target.mkdirs()
        for (child in children) {
            abortIfNeeded()
            copyTree("$assetPath/$child", File(target, child))
        }
    }

    return try {
        if (!staging.mkdirs()) return false
        copyTree("chaquopy", stageRoot)
        var files = 0
        for ((asset, target) in listOf("requirements-common.imy" to "site", "app.imy" to "app", "stdlib-arm64-v8a.imy" to "stdlib-native")) {
            abortIfNeeded()
            val dir = File(stageExt, target)
            if (!dir.mkdirs() && !dir.isDirectory) return false
            ZipInputStream(source.open("chaquopy/$asset")).use { zip ->
                while (true) {
                    abortIfNeeded()
                    val entry = zip.nextEntry ?: break
                    if (!ZipEntrySafety.isInsideDirectory(dir, entry.name)) {
                        throw IllegalStateException("压缩包里有越界的条目：${entry.name}")
                    }
                    val out = File(dir, entry.name)
                    if (entry.isDirectory) {
                        out.mkdirs()
                    } else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { output -> zip.copyTo(output) }
                        out.setWritable(false, false)
                        out.setReadable(true, false)
                        files++
                    }
                    zip.closeEntry()
                    entryCounter++
                    onEntryPrepared(entryCounter)
                }
            }
        }
        abortIfNeeded()
        // .stamp 写进 staging，随 chaquopy-ext 最后一起原子就位。
        val stagedStamp = File(stageExt, ".stamp")
        stagedStamp.writeText(apkTime.toString())
        if (!stagedStamp.isFile || !File(stageRoot, "stdlib-common.imy").isFile) return false
        abortIfNeeded()

        if (!ToolchainLinks.replaceDirectory(stageRoot, root)) return false
        if (!ToolchainLinks.replaceDirectory(stageExt, ext)) {
            // root 已换，但 stamp 还是旧的 -> 下次仍会重做；不留下半成品 ext。
            return false
        }
        val nowStampOk = runCatching { stamp.isFile && stamp.readText().trim() == apkTime.toString() }.getOrDefault(false)
        if (!nowStampOk) return false
        runCatching { Log.i("zcode-python", "runtime prepared: $files files") }
        true
    } catch (aborted: RuntimePreparationAborted) {
        false
    } catch (error: Throwable) {
        runCatching { Log.e("zcode-python", "runtime prepare failed", error) }
        false
    } finally {
        PythonHost.deleteTreeNoFollowLinks(staging)
    }
}

private class RuntimePreparationAborted : Exception()
