package com.tangzhuo.zcode.engine

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.io.PrintWriter
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 媒体执行器（1.6.6，跑在 `:media` 进程里）：连引擎的媒体桥（角色 media），收命令、干活、回结果。
 *
 * 四条规矩（用户 2026-12-13 对齐过）：
 * 1. **同一时刻只跑一个重活**（合成、转码、烧字幕、音频、图片处理、抽帧）：进程级的一把锁，前台后台都先拿锁，
 *    拿不到立刻回话、不排队；重活在拿到锁之后、开工之前查 45% 的总预算，不够就拒绝并说清原因。
 *    轻的（看信息、探测、质检、只搬数据、生成字幕文件）不占重活锁，但另有并发名额（同一时刻最多 4 个），满了也立刻回话。
 *    以前只有前台任务占那个标志，后台任务根本不占：两个后台任务、或者一前一后，都能同时跑，内存翻倍。
 * 2. **数据过手不留**：一帧一帧、一块一块地走，手里只有一张全尺寸位图；进程之间只传路径，不传内容。像素上限见 MediaTools。
 * 3. **任务式**：长任务可以立刻回 jobId，media_status 查进度、media_cancel 取消；做完的结果留 10 分钟（最多 32 条）。
 * 4. **能被叫停**：每个在途的请求都有句柄。桥等不到结果了会按 id 发 cancel，模型的 media_cancel 按 jobId——
 *    两条路都落到同一个句柄上：标成取消、取消协程，干活的循环看见就停、删掉半截的 .part。
 *    以前前台任务超时之后没人通知媒体进程，重活锁一直被占到它自己跑完。进程被杀时任务就是失败（不自动重来）。
 *
 * 进程级的入口在 companion（[start] / [stop]）：界面进程每次带上端口和令牌来，地址变了就换连接。
 */
class MediaHost private constructor(private val context: Context, private val port: Int, private val token: String) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 在途的请求：请求 id（后台任务另有 jobId）→ 句柄。请求一结束就删，不攒。 */
    private val inFlight = ConcurrentHashMap<String, Handle>()

    /** 后台任务做完的结果：留 10 分钟、最多 32 条。查到之后不删——模型常常是「启动 → 隔几十秒查一次」。 */
    private val finished = ResultCache<FinishedJob>(MAX_FINISHED, FINISHED_TTL_MS)

    @Volatile
    private var socket: Socket? = null
    @Volatile
    private var writer: PrintWriter? = null
    @Volatile
    private var closed = false

    /** 一个在途请求的句柄：取消标志、协程引用、进度、结果。桥按 id 发 cancel、模型按 jobId 发 media_cancel，都落到它身上。 */
    private class Handle(val id: String, val tool: String) {
        @Volatile var jobId: String? = null
        @Volatile var cancelled = false
        @Volatile var done = false
        @Volatile var job: Job? = null
        /** 这个请求手里有没有重活锁。用原子量：放锁只能放一次（放两次锁就等于没了）。 */
        val holdsHeavy = AtomicBoolean(false)
        /** 同上，轻活的并发名额。 */
        val holdsLight = AtomicBoolean(false)
        @Volatile var progress: JSONObject = JSONObject().put("stage", "开始")
        @Volatile var result: JSONObject? = null
        @Volatile var error: String? = null
        val startedAt = System.currentTimeMillis()
    }

    private class FinishedJob(val tool: String, val result: JSONObject?, val error: String?, val startedAt: Long, val finishedAt: Long)

    fun start() {
        if (port <= 0) {
            Log.w(TAG, "no bridge port; media tools stay unavailable")
            return
        }
        // 预览图的目录每次启动清空：上一次留下的预览图是给上一次的模型看的
        runCatching { File(context.cacheDir, PREVIEW_DIR).deleteRecursively() }
        scope.launch {
            runCatching { serve() }.onFailure { Log.w(TAG, "media bridge connection closed", it) }
            socket = null
            writer = null
        }
    }

    private suspend fun serve() {
        val connection = Socket()
        connection.connect(InetSocketAddress("127.0.0.1", port), CONNECT_TIMEOUT_MS)
        connection.tcpNoDelay = true
        socket = connection
        val output = PrintWriter(OutputStreamWriter(connection.getOutputStream(), Charsets.UTF_8))
        writer = output
        output.println(JSONObject(mapOf("kind" to "hello", "role" to "media", "token" to token)).toString())
        output.flush()
        val reader = BufferedReader(InputStreamReader(connection.getInputStream(), Charsets.UTF_8))
        while (true) {
            val line = reader.readLine() ?: break
            val message = runCatching { JSONObject(line) }.getOrNull() ?: continue
            when (message.optString("kind")) {
                "cmd" -> {
                    val id = message.optString("id")
                    val tool = message.optString("tool")
                    val args = message.optJSONObject("args") ?: JSONObject()
                    if (id.isNotEmpty() && tool.isNotEmpty()) scope.launch { handleCommand(id, tool, args) }
                }
                // 桥等不到结果了（超时，或者发起它的连接断了）：按 id 叫停，前台的请求 id、后台的 jobId 都认
                "cancel" -> stopHandle(inFlight[message.optString("id")])
                "welcome" -> Log.i(TAG, "media host connected")
            }
        }
    }

    private suspend fun handleCommand(id: String, tool: String, args: JSONObject) {
        // 查进度、取消不占重活
        when (tool) {
            "media_status" -> {
                val jobId = args.optString("jobId")
                sendResult(id, statusOf(jobId), null)
                return
            }
            "media_cancel" -> {
                cancelJob(id, args.optString("jobId"))
                return
            }
        }
        val handle = Handle(id, tool)
        inFlight[id] = handle
        if (args.optBoolean("background", false) && tool in JOB_TOOLS) {
            // 后台任务的锁归任务自己（见 startJob），不能走到下面那个 finally 里被放掉
            startJob(handle, args)
            return
        }
        try {
            handle.job = currentCoroutineContext().job
            if (MediaRules.needsHeavy(tool)) acquireHeavy(tool, handle) else acquireLight(handle)
            val result = MediaTools(context, onProgress = { sendProgress(id, it) }, cancelled = { handle.cancelled }).execute(tool, args)
            handle.result = result
            handle.done = true
            sendResult(id, result, null)
        } catch (cancelled: CancellationException) {
            handle.done = true
            sendResult(id, null, CANCELLED)
        } catch (error: Throwable) {
            Log.w(TAG, "media tool failed: $tool", error)
            handle.done = true
            sendResult(id, null, friendly(error))
        } finally {
            releaseHeavy(handle)
            releaseLight(handle)
            inFlight.remove(id, handle)
        }
    }

    /**
     * 后台任务。占锁、查预算都在回话之前做完——占不到、内存不够，立刻告诉模型，不给它一个注定失败的任务号。
     * 锁从拿到起就归任务：协程不管怎么结束（跑完了、抛了、还没开始就被取消）都会走到 invokeOnCompletion，锁一定放、句柄一定删。
     */
    private fun startJob(handle: Handle, args: JSONObject) {
        val jobId = "media-" + System.currentTimeMillis().toString(36) + "-" + (1000..9999).random()
        handle.jobId = jobId
        inFlight[jobId] = handle
        try {
            acquireHeavy(handle.tool, handle)
        } catch (error: Throwable) {
            releaseHeavy(handle)
            inFlight.remove(jobId, handle)
            inFlight.remove(handle.id, handle)
            sendResult(handle.id, null, friendly(error))
            return
        }
        val job = scope.launch {
            var result: JSONObject? = null
            var error: String? = null
            try {
                val tools = MediaTools(context, onProgress = { progress -> handle.progress = progress; sendProgress(handle.id, progress) }, cancelled = { handle.cancelled })
                result = tools.execute(handle.tool, args)
            } catch (cancelled: CancellationException) {
                error = CANCELLED
            } catch (failure: Throwable) {
                Log.w(TAG, "media job failed: ${handle.tool}", failure)
                error = friendly(failure)
            }
            handle.result = result
            handle.error = error
            handle.done = true
            handle.progress = JSONObject().put("stage", if (result != null) "完成" else "失败")
            finished.put(jobId, FinishedJob(handle.tool, result, error, handle.startedAt, System.currentTimeMillis()))
        }
        handle.job = job
        job.invokeOnCompletion {
            releaseHeavy(handle)
            inFlight.remove(jobId, handle)
            inFlight.remove(handle.id, handle)
        }
        sendResult(handle.id, JSONObject().put("jobId", jobId).put("started", true), null)
    }

    /** 重活先拿进程级的锁，拿到之后再查预算。两样都是开工之前的事。 */
    private fun acquireHeavy(tool: String, handle: Handle) {
        if (!MediaRules.needsHeavy(tool)) return
        if (!heavyLock.tryAcquire()) throw IllegalStateException(BUSY)
        handle.holdsHeavy.set(true)
        if (!budgetAllows(tool)) throw IllegalStateException(budgetRefusal())
    }

    private fun releaseHeavy(handle: Handle) {
        if (handle.holdsHeavy.compareAndSet(true, false)) heavyLock.release()
    }

    /**
     * 轻活（看信息、探测、质检、只搬数据的、生成字幕文件）不占重活锁，但同一时刻最多跑 [MAX_LIGHT] 个：
     * 它们每个都要开 MediaMetadataRetriever / MediaExtractor，来多了照样把进程拖垮。名额满了立刻回话，不排队。重活不走这里。
     */
    private fun acquireLight(handle: Handle) {
        if (!lightLock.tryAcquire()) throw IllegalStateException(BUSY_LIGHT)
        handle.holdsLight.set(true)
    }

    private fun releaseLight(handle: Handle) {
        if (handle.holdsLight.compareAndSet(true, false)) lightLock.release()
    }

    private fun statusOf(jobId: String): JSONObject {
        inFlight[jobId]?.let { handle ->
            return JSONObject().put("jobId", jobId).put("done", false).put("tool", handle.tool)
                .put("elapsedMs", System.currentTimeMillis() - handle.startedAt).put("progress", handle.progress)
        }
        val done = finished.get(jobId) ?: return JSONObject().put("error", "没有这个任务（可能已经结束超过 10 分钟，或者进程重启过）")
        val status = JSONObject().put("jobId", jobId).put("done", true).put("tool", done.tool).put("elapsedMs", done.finishedAt - done.startedAt)
        done.result?.let { status.put("result", it) }
        done.error?.let { status.put("error", it) }
        return status
    }

    private fun cancelJob(replyId: String, jobId: String) {
        val handle = inFlight[jobId]
        if (handle == null) {
            val why = if (finished.get(jobId) != null) "这个任务已经结束了" else "没有这个任务（可能已经结束超过 10 分钟，或者进程重启过）"
            sendResult(replyId, JSONObject().put("error", why), null)
            return
        }
        stopHandle(handle)
        sendResult(replyId, JSONObject().put("ok", true).put("jobId", jobId).put("cancelled", true), null)
    }

    /** 叫停一个在途的请求：标成取消、取消协程。干活的循环看见标志就停，停在哪儿就在哪儿把 .part 删掉。 */
    private fun stopHandle(handle: Handle?) {
        if (handle == null) return
        handle.cancelled = true
        handle.job?.cancel()
    }

    /** 关掉：在途的任务全部叫停、断开连接；等它们真的停下（最多 5 秒）——要放掉手里的编解码器、删掉半截产物。 */
    private fun shutdown(quitTransformerThread: Boolean) {
        closed = true
        for (id in inFlight.keys.toList()) stopHandle(inFlight[id])
        runCatching { socket?.close() }
        socket = null
        writer = null
        scope.cancel()
        Thread({
            val deadline = System.currentTimeMillis() + 5_000
            while (inFlight.isNotEmpty() && System.currentTimeMillis() < deadline) {
                try {
                    Thread.sleep(50)
                } catch (interrupted: InterruptedException) {
                    break
                }
            }
            if (quitTransformerThread) TransformerThread.quit()
        }, "media-host-close").start()
    }

    private fun sendProgress(id: String, progress: JSONObject) {
        writer?.let { out ->
            out.println(JSONObject(mapOf("kind" to "progress", "id" to id, "progress" to progress)).toString())
            out.flush()
        }
    }

    private fun sendResult(id: String, result: JSONObject?, error: String?) {
        writer?.let { out ->
            val message = if (error == null) {
                JSONObject(mapOf("kind" to "result", "id" to id, "ok" to true, "result" to (result ?: JSONObject())))
            } else {
                JSONObject(mapOf("kind" to "result", "id" to id, "ok" to false, "error" to JSONObject(mapOf("code" to "execution_error", "message" to error))))
            }
            out.println(message.toString())
            out.flush()
        }
    }

    /** 给模型看的错误话：自己抛的都是写好的人话；别的不带一句话时至少把类名带上。 */
    private fun friendly(error: Throwable): String = error.message?.takeIf { it.isNotBlank() } ?: error.toString()

    /** 开工前查预算：后台进程（同一个 uid，界面进程不算）加起来 + 这个任务预计要的，不超过设备内存的 45%。 */
    private fun budgetAllows(tool: String): Boolean {
        val manager = context.getSystemService(ActivityManager::class.java) ?: return true
        val info = ActivityManager.MemoryInfo()
        manager.getMemoryInfo(info)
        val totalMb = info.totalMem / (1024L * 1024L)
        val budgetMb = totalMb * 45 / 100
        val usedMb = processesUsedKb() / 1024L
        val wantedMb = MediaRules.estimateMb(tool)
        // 读不到（0）就不拦：宁可漏拦，也不要因为读不到数字就不让用户干活。
        if (usedMb <= 0) return true
        if (usedMb + wantedMb <= budgetMb) return true
        Log.w(TAG, "media budget: used ${usedMb}MB + wanted ${wantedMb}MB > ${budgetMb}MB (of ${totalMb}MB)")
        return false
    }

    private fun budgetRefusal(): String =
        "内存不够，这个任务没有开始。App 的后台进程加起来要留在这台设备内存的 45% 以内。可以：降到 720p、缩短时长（成片最长 120 秒）、先关掉别的任务，或者等它跑完再试。"

    /**
     * 同一个 uid 的所有进程的 **PSS** 之和（kB）——读 /proc/<pid>/smaps_rollup 的 Pss 行；读不到的（老内核、没权限）
     * 退回那个进程的 VmRSS。**界面进程不算**（它自己就有一两百 MB，算进去等于白白吃掉一大块预算；
     * 判据和 tools/native/java.c 一样，见 MediaRules.isUiProcess）。读不到返回 0。
     *
     * 2026-12-15：以前是把各进程的 VmRSS 直接相加。这个 App 有好几个 Node 进程（引擎、智能体、MCP 子进程）共享
     * libnode 等库页，每个进程的 VmRSS 里都算了一遍，加起来虚高一倍多（平板实测 RSS 合计 1.5 GB、PSS 只有 ~0.67 GB），
     * 媒体工具开工前的 45% 预算被误拒。和 tools/native/mem-budget.h 用同一套算法（C 那边也是 PSS + 退回 VmRSS）。
     */
    private fun processesUsedKb(): Long {
        val uid = android.os.Process.myUid()
        val packageName = context.packageName
        var total = 0L
        val entries = File("/proc").list() ?: return 0
        for (name in entries) {
            if (name.toIntOrNull() == null) continue
            val status = runCatching { File("/proc/$name/status").readLines() }.getOrNull() ?: continue
            var processUid = -1
            var rss = -1L
            for (line in status) {
                if (line.startsWith("Uid:")) processUid = line.split(Regex("\\s+")).getOrNull(1)?.toIntOrNull() ?: -1
                else if (line.startsWith("VmRSS:")) rss = line.split(Regex("\\s+")).getOrNull(1)?.toLongOrNull() ?: -1L
            }
            if (processUid != uid || rss <= 0) continue
            // cmdline 读不到的不当成界面进程（宁可多算、拒绝开工，也不要少算）
            val cmdline = runCatching { File("/proc/$name/cmdline").readBytes().toString(Charsets.ISO_8859_1) }.getOrDefault("")
            if (MediaRules.isUiProcess(cmdline, packageName)) continue
            val pss = runCatching {
                File("/proc/$name/smaps_rollup").useLines { lines ->
                    lines.firstOrNull { it.startsWith("Pss:") }?.split(Regex("\\s+"))?.getOrNull(1)?.toLongOrNull()
                }
            }.getOrNull() ?: -1L
            total += if (pss > 0) pss else rss
        }
        return total
    }

    companion object {
        private const val TAG = "MediaHost"
        private const val CONNECT_TIMEOUT_MS = 5_000
        /** 给模型看的预览图放在缓存目录的这个子目录里（MediaTools 写），每次启动清空。 */
        private const val PREVIEW_DIR = "media-preview"
        private const val BUSY = "媒体进程正在跑另一个重活（同一时刻只能跑一个）。等它跑完再试。"
        private const val MAX_LIGHT = 4
        private const val BUSY_LIGHT = "媒体进程正忙着，稍等再试（看信息、探测这种轻的活，同一时刻最多跑 $MAX_LIGHT 个）。"
        private const val CANCELLED = "任务已取消，半截的产物已经删掉"
        private const val MAX_FINISHED = 32
        private const val FINISHED_TTL_MS = 10L * 60_000
        /** 能以后台任务方式跑的工具（和 media-mcp.mjs 里说的一样）。 */
        private val JOB_TOOLS = setOf("video_make", "video_edit", "subtitle_burn", "audio_edit")

        /**
         * 进程级的重活锁。MediaHost 换了一代（引擎重启、换了连接）锁还是这一把：旧任务没真停下之前，新任务照样拿不到。
         * 以前的标志是每个 host 各一份，而且只有前台任务占。
         */
        private val heavyLock = Semaphore(1)
        /** 轻活的并发名额，也是进程级的：同上，换了一代 MediaHost 名额还是这 4 个。 */
        private val lightLock = Semaphore(MAX_LIGHT)
        private val gate = Any()
        private var current: MediaHost? = null
        private var currentPort = 0
        private var currentToken = ""

        /**
         * 界面进程绑上（或者引擎重启后又 start 了一次）调这里。端口和令牌没变、连接还在就什么都不做；
         * 变了（引擎重启、桥换了地址）就关掉旧的、换一条新的。
         * 以前只在 host 不存在时才新建，旧连接断了也不换——引擎一重启（端口和令牌每次都变）媒体工具就永久失效，直到这个进程被系统回收。
         * 关旧连接在别的线程上做（界面的主线程不能等）；在跑的任务被叫停、半截产物被删。
         * 转码线程不在这里退出：新的连接马上就可能在用它，等服务销毁时再退。
         */
        fun start(context: Context, port: Int, token: String) {
            if (port <= 0) return
            val app = context.applicationContext
            synchronized(gate) {
                val old = current
                if (old != null && !old.closed && port == currentPort && token == currentToken) return
                currentPort = port
                currentToken = token
                if (old != null) {
                    Log.i(TAG, "bridge moved to port $port; reconnecting")
                    old.shutdown(quitTransformerThread = false)
                }
                current = MediaHost(app, port, token).also { it.start() }
            }
        }

        /** 服务销毁时调：不再连任何桥，转码线程也退出。 */
        fun stop() {
            synchronized(gate) {
                current?.shutdown(quitTransformerThread = true)
                current = null
            }
        }
    }
}
