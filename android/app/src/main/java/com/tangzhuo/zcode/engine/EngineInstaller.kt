package com.tangzhuo.zcode.engine

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File
import java.util.zip.ZipInputStream

/**
 * 把 assets 里的 engine.zip 解压到 files/engine/<版本>，每个引擎版本只做一次。在 :engine 进程里执行。
 * 做法与 DSH-Android 的 EngineInstaller 相同。
 */
object EngineInstaller {
    private const val TAG = "EngineInstaller"

    /** assets/engine.sha256 的前 16 位十六进制作为版本目录名。 */
    fun version(context: Context): String =
        context.assets.open("engine.sha256").bufferedReader().readText().trim().take(16)

    fun install(context: Context): File {
        val version = version(context)
        val root = EnginePaths.engineRoot(context)
        val dir = File(root, version)
        val marker = File(dir, ".installed")
        if (!marker.exists()) {
            Log.i(TAG, "installing engine $version")
            root.listFiles()?.filter { it.name != version }?.forEach { it.deleteRecursively() }
            dir.deleteRecursively()
            dir.mkdirs()
            ZipInputStream(context.assets.open("engine.zip").buffered()).use { zip ->
                generateSequence { zip.nextEntry }.forEach { e ->
                    val out = File(dir, e.name).canonicalFile
                    require(out.path.startsWith(dir.canonicalPath)) { "bad entry ${e.name}" }
                    if (e.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { zip.copyTo(it) }
                    }
                }
            }
            marker.writeText(version)
            Log.i(TAG, "engine $version installed")
        }
        linkTools(context)
        return dir
    }

    /**
     * targetSdk ≥ 29 时 App 只允许执行 nativeLibraryDir 里的文件，所以可执行文件都以 lib*.so 的名字
     * 放在那里；这里在 files/bin 下建符号链接，让它们能按普通名字（node、rg）被 PATH 找到。
     */
    private fun linkTools(context: Context) {
        val bin = EnginePaths.binDir(context).apply { mkdirs() }
        val nativeDir = context.applicationInfo.nativeLibraryDir
        mapOf("rg" to "librg.so", "node" to "libdshnode.so", "bash" to "libbash.so").forEach { (name, lib) ->
            val link = File(bin, name)
            val target = File(nativeDir, lib)
            if (!target.exists()) {
                Log.w(TAG, "$lib missing in nativeLibraryDir")
                return@forEach
            }
            runCatching { if (Os.readlink(link.path) == target.path) return@forEach }
            link.delete()
            Os.symlink(target.path, link.path)
        }
        linkBusyBox(File(nativeDir, "libbusybox.so"), bin)
    }

    /**
     * BusyBox（Alpine 官方仓库的 busybox-static，静态链接，v1.38.0 带三百多个小工具：ls、cp、grep、sed、awk、find、tar……）。
     * targetSdk ≥ 29 的 App 不允许执行 /system/bin 里的程序，所以模型跑命令时这些全靠它。
     * BusyBox 靠「被调用时的文件名」决定做哪件事：可执行文件叫 libbusybox.so 它不认识，
     * 所以先建一个名叫 busybox 的链接，用它问出工具列表，再给每个工具建一个指向它的链接
     * （files/bin 在 PATH 的最前面）。已经有的名字（bash、node、rg）不覆盖。
     */
    private fun linkBusyBox(busyBox: File, bin: File) {
        if (!busyBox.exists()) {
            Log.w(TAG, "libbusybox.so missing in nativeLibraryDir")
            return
        }
        val launcher = File(bin, "busybox")
        linkTo(launcher, busyBox, mustBeOurs = true)
        val applets = runCatching {
            ProcessBuilder(launcher.path, "--list").redirectErrorStream(true).start().inputStream.bufferedReader().useLines { lines ->
                lines.map(String::trim).filter(String::isNotEmpty).toList()
            }
        }.getOrElse {
            Log.w(TAG, "busybox --list failed", it)
            return
        }
        // 列表的第一行不是工具名就是没成功（比如还是「applet not found」）：一个链接都不建。
        if (applets.isEmpty() || !applets.contains("ls")) {
            Log.w(TAG, "busybox --list gave no applets: ${applets.firstOrNull()}")
            return
        }
        var linked = 0
        for (applet in applets) {
            if (applet == "busybox") continue
            if (linkTo(File(bin, applet), busyBox)) linked++
        }
        Log.i(TAG, "busybox ${applets.size} applets, $linked links created")
    }

    /**
     * 让 [link] 指向 [target]；已经指对了就不动。返回是不是新建了。
     * 已经有别的东西叫这个名字时不覆盖——BusyBox 的工具列表里也有 bash、sh，不能把 App 自带的真 bash 换成它的精简版；
     * 只有那个叫 busybox 的入口是必须指对的。
     *
     * 「别的东西」不包括我们自己建的旧链接：安卓每次覆盖安装都会换一个库目录（nativeLibraryDir），旧目录随即被系统删掉，
     * 上次建的三百多个链接就全成了死链，表现是 ls、awk 这些「全都没有」。所以指向 BusyBox 的链接一律按当前目录重建。
     */
    private fun linkTo(link: File, target: File, mustBeOurs: Boolean = false): Boolean {
        runCatching { if (Os.readlink(link.path) == target.path) return false }
        val existing = runCatching { Os.readlink(link.path) }.getOrNull()
        val taken = if (existing != null) File(existing).name != target.name else runCatching { Os.lstat(link.path); true }.getOrDefault(false)
        if (!mustBeOurs && taken) return false
        link.delete()
        Os.symlink(target.path, link.path)
        return true
    }
}
