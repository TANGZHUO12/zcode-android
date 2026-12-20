package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File

/**
 * 精简 GDB 18.1 的运行数据安装器（1.7.x）。
 *
 * 可执行的 GDB 本体是安装库目录里的 libzcgdb.so（由 tools/build-gdb.py 省掉 Python/Guile 后编出），
 * 这里只把它的数据包 assets/gdb/gdb-runtime.tar.xz 解到 files/gdb/<版本>/：
 *   share/gdb/syscalls 下的 XML 文件 —— catch syscall 用
 *   lib/libthread_db.so.1     —— GDB 运行时 dlopen 的 bionic 线程库
 *
 * 不建 files/bin/gdb 链接，不造 shell 函数：模型不能直接拿到 GDB 命令行；GDB 由主线登记的引擎侧
 * 调试 helper 以 nativeLibraryDir/libzcgdb.so 的绝对路径启动，文件访问由 libzcgdbfs.so 约束。
 *
 * 数据包没有符号链接/硬链接（和 GCC 包同一个原因：App 身份在 app_data_file 上建链接可能被 SELinux 拒），
 * 解压后全部设只读；解不开只记日志、不影响引擎启动，下次启动再试。
 */
object GdbToolchain {
    private const val TAG = "GdbToolchain"
    private const val VERSION_ASSET = "gdb/gdb-version.txt"
    private const val RUNTIME_ASSET = "gdb/gdb-runtime.tar.xz"

    /** files/gdb/<gdb-runtime.tar.xz 的 sha256 前 16 位>。 */
    fun root(context: Context): File = File(context.filesDir, "gdb")

    private fun version(context: Context): String? = runCatching {
        context.assets.open(VERSION_ASSET).bufferedReader().use { it.readLine()?.trim()?.take(16) }
    }.getOrNull()?.takeIf { it.length == 16 }

    /** 安装包里带没带 GDB（以 libzcgdb.so 在不在为准）。 */
    fun shipped(context: Context): Boolean =
        File(context.applicationInfo.nativeLibraryDir, "libzcgdb.so").isFile

    /** 当前版本的 GDB 数据根目录；没装或没解压过返回 null。 */
    fun home(context: Context): File? {
        val current = version(context) ?: return null
        val home = File(root(context), current)
        return home.takeIf { File(it, ".installed").isFile }
    }

    /** files/run/gdb-home：给主线拼 --data-directory / 沙箱 allow-read 用。 */
    fun homeMarker(context: Context): File = File(context.filesDir, "run/gdb-home")

    fun install(context: Context): File? {
        if (!shipped(context)) return null
        val current = version(context) ?: run {
            Log.w(TAG, "assets/$VERSION_ASSET is missing or too short; GDB data is not installed")
            return null
        }
        val root = root(context).apply { mkdirs() }
        val home = File(root, current)
        val marker = File(home, ".installed")
        if (!marker.exists()) {
            Log.i(TAG, "installing GDB data $current")
            root.listFiles()?.filter { it.name != current }?.forEach { it.deleteRecursively() }
            home.deleteRecursively()
            home.mkdirs()
            if (!extract(context, home)) {
                home.deleteRecursively()
                return null
            }
            marker.writeText(current)
            Log.i(TAG, "GDB data $current installed")
        }
        var count = 0
        home.walkTopDown().filter { it.isFile && it.name != ".installed" && it.canWrite() }.forEach { file ->
            file.setReadOnly()
            count++
        }
        writeHomeMarker(context, home)
        Log.i(TAG, "GDB ready at ${home.name} ($count files made read-only)")
        return home
    }

    /** `bash -c 'xz -dc | tar -xf - -C "$1"'`，整包从 assets 流进 xz 的标准输入。 */
    private fun extract(context: Context, home: File): Boolean = runCatching {
        val bin = EnginePaths.binDir(context)
        val logFile = File(context.cacheDir, "gdb-extract.log")
        val process = ProcessBuilder(
            File(bin, "bash").path, "-c", "xz -dc | tar -xf - -C \"$1\"", "gdb-extract", home.path,
        )
            .redirectErrorStream(true)
            .redirectOutput(logFile)
            .apply { environment()["PATH"] = "${bin.path}:/system/bin:/system/xbin" }
            .start()
        context.assets.open(RUNTIME_ASSET).use { input ->
            process.outputStream.use { output -> input.copyTo(output) }
        }
        val exit = process.waitFor()
        if (exit != 0) {
            Log.w(TAG, "unpacking $RUNTIME_ASSET failed (tar exit $exit: ${logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)})")
            return false
        }
        for (rel in arrayOf("share/gdb/syscalls/aarch64-linux.xml", "share/gdb/syscalls/gdb-syscalls.dtd",
            "lib/libthread_db.so.1")) {
            if (!File(home, rel).isFile) {
                Log.w(TAG, "$rel is missing after unpacking $RUNTIME_ASSET")
                return false
            }
        }
        true
    }.onFailure { Log.w(TAG, "unpacking $RUNTIME_ASSET failed", it) }.getOrDefault(false)

    /** files/run/gdb-home 记着解出来的位置；主线据此拼 --data-directory 和沙箱规则。 */
    private fun writeHomeMarker(context: Context, home: File) {
        runCatching {
            val marker = homeMarker(context)
            marker.parentFile?.mkdirs()
            val text = home.path + "\n"
            if (!marker.isFile || marker.readText() != text) marker.writeText(text)
        }.onFailure { Log.w(TAG, "writing ${homeMarker(context).path} failed", it) }
    }
}
