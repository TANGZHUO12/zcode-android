package com.tangzhuo.zcode.engine

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File

/**
 * GCC 16.2.0 工具链（1.6.0；用户 2026-12-09 定：交叉编好、真机验证过的 GCC 进安装包）。
 *
 * 和 [GoToolchain] 是同一种摆法，但数据不是 zip 是 tar.xz（app 自带 files/bin/xz，所以用 xz；手机上 toybox 的
 * `tar -J` 会去 exec 外部 xz，探针里没有，正式 App 有）：
 *  - 要执行的 12 个程序（gcc、g++、cc1、cc1plus、collect2、as、ld、nm、strip、objcopy、gcc-ar、gcc-ranlib）以
 *    lib*.so 的名字在安装库目录里（tools/pack-gcc-toolchain.py 打的）；
 *  - 头文件、crt、libgcc、sysroot 在 assets/gcc/gcc-runtime.tar.xz 里，首次启动解到 files/gcc/<版本>/，
 *    设成只读，留一个 .installed 标记；每个版本只解一次，换了版本把旧的删掉。
 *
 * 为什么数据包必须无硬链接：普通 App 身份在 app_data_file 上建硬链接会被 SELinux 拒绝（真机探针 §3.1），解压直接失败。
 * 打包脚本已经把链接展开成普通文件，这里只管解。
 *
 * 解压用 `files/bin/bash -c 'xz -dc | tar -xf - -C <目录>'`：xz 是 Asset 里的 xz？不是——是 1.5.8 就带在
 * files/bin 里的那个（tools/fetch-build-tools.py，符号链接到 libxzbin.so）；tar 是系统的 toybox。PATH 带着
 * files/bin，所以脚本里直接写 xz / tar 就行。整包从 assets 流进 xz 的标准输入，不落临时文件。
 *
 * 解出来的这棵树只是「资源」：里面没有任何要执行的东西（bin/、libexec/、aarch64-linux-android/bin/ 打包时就去掉了）。
 * GCC 驱动靠 realpath(argv[0]) 推前缀，推不到 files/ 这里，所以编译时那 5 个 -B / --sysroot / -isystem 必须显式给，
 * 见 engine/gcc-tools.mjs。解出来的绝对路径写进 files/run/gcc-home，那个 shell 函数照着它拼参数。
 *
 * 失败只记日志、不阻塞引擎启动：GCC 用不了不该把 ZCode 本身也拖死。
 */
object GccToolchain {
    private const val TAG = "GccToolchain"
    private const val VERSION_ASSET = "gcc/gcc-version.txt"
    private const val RUNTIME_ASSET = "gcc/gcc-runtime.tar.xz"

    /** files/bin 里的命令名 → 安装库目录里的程序。名字和文件名对应关系见 tools/pack-gcc-toolchain.py。 */
    private val PROGRAMS = listOf(
        "gcc" to "libzcgcc.so",
        "g++" to "libzcgpp.so",
        "cc1" to "libzccc1.so",
        "cc1plus" to "libzccc1plus.so",
        "collect2" to "libzccollect2.so",
        "as" to "libzcas.so",
        "ld" to "libzcld.so",
        "nm" to "libzcnm.so",
        "strip" to "libzcstrip.so",
        "objcopy" to "libzcobjcopy.so",
        // GCC 自带的 binutils ar / ranlib。PATH 上的 ar / ranlib 还是 TinyCC 工程的那个（libzcar.so），不覆盖。
        "gcc-ar" to "libzcgccar.so",
        "gcc-ranlib" to "libzcgccranlib.so",
    )

    /** 解压出来的版本；安装库里没有 libzcgcc.so 的包（老包）返回 null。 */
    private fun version(context: Context): String? = runCatching {
        context.assets.open(VERSION_ASSET).bufferedReader().use { it.readLine()?.trim()?.take(16) }
    }.getOrNull()?.takeIf { it.length == 16 }

    fun root(context: Context): File = File(context.filesDir, "gcc")

    /** 安装包里带没带 GCC（以 libzcgcc.so 在不在为准）。 */
    fun shipped(context: Context): Boolean = File(context.applicationInfo.nativeLibraryDir, "libzcgcc.so").exists()

    /** 当前版本的 GCC 根目录（files/gcc/<版本>）；没装或没解压过返回 null。 */
    fun home(context: Context): File? {
        val current = version(context) ?: return null
        val home = File(root(context), current)
        return home.takeIf { File(it, ".installed").isFile }
    }

    /** 写 files/run/gcc-home（内容没变就不动）。 */
    fun homeMarker(context: Context): File = File(context.filesDir, "run/gcc-home")

    /**
     * 解压（第一次）、设成只读、建好符号链接、写下数据目录的位置。返回 GCC 根目录；安装包里没带 GCC 时返回 null。
     * 解压失败返回 null（只记日志），下次启动再试。
     */
    fun install(context: Context): File? {
        if (!shipped(context)) return null
        val current = version(context) ?: run {
            Log.w(TAG, "assets/$VERSION_ASSET is missing or too short; GCC is not installed")
            return null
        }
        val root = root(context).apply { mkdirs() }
        val home = File(root, current)
        val marker = File(home, ".installed")
        if (!marker.exists()) {
            Log.i(TAG, "installing GCC $current")
            root.listFiles()?.filter { it.name != current }?.forEach { it.deleteRecursively() }
            home.deleteRecursively()
            home.mkdirs()
            if (!extract(context, home)) {
                home.deleteRecursively()
                return null
            }
            marker.writeText(current)
            Log.i(TAG, "GCC $current installed")
        }
        var count = 0
        home.walkTopDown().filter { it.isFile && it.name != ".installed" && it.canWrite() }.forEach { file ->
            file.setReadOnly()
            count++
        }
        linkPrograms(context, home)
        writeHomeMarker(context, home)
        Log.i(TAG, "GCC ready at ${home.name} ($count files made read-only)")
        return home
    }

    /** `bash -c 'xz -dc | tar -xf - -C <home>'`，整包从 assets 流进 xz 的标准输入。 */
    private fun extract(context: Context, home: File): Boolean = runCatching {
        val bin = EnginePaths.binDir(context)
        val logFile = File(context.cacheDir, "gcc-extract.log")
        val process = ProcessBuilder(
            File(bin, "bash").path, "-c", "xz -dc | tar -xf - -C \"$1\"", "gcc-extract", home.path,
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
            Log.w(TAG, "unpacking $RUNTIME_ASSET failed (tar exit $exit): ${logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)}")
            return false
        }
        // tar 退出 0 也核对一眼关键文件：assets 被改坏时不要让后面每一步都报莫名其妙的错。
        for (rel in arrayOf("lib/gcc/aarch64-linux-android/16/libgcc.a", "sysroot/lib/libc.so", "sysroot/include/stdio.h")) {
            if (!File(home, rel).isFile) {
                Log.w(TAG, "$rel is missing after unpacking $RUNTIME_ASSET")
                return false
            }
        }
        true
    }.onFailure { Log.w(TAG, "unpacking $RUNTIME_ASSET failed", it) }.getOrDefault(false)

    /** files/bin 里每个命令一条符号链接，指向安装库目录里对应的程序；已经指对的不动。 */
    private fun linkPrograms(context: Context, home: File) {
        val bin = EnginePaths.binDir(context).apply { mkdirs() }
        val nativeDir = context.applicationInfo.nativeLibraryDir
        var linked = 0
        for ((name, lib) in PROGRAMS) {
            val target = File(nativeDir, lib)
            if (!target.exists()) {
                Log.w(TAG, "$lib missing in nativeLibraryDir: $name will not work")
                continue
            }
            val link = File(bin, name)
            // 「读旧链接」单独判断：第一次安装时链接还不存在，readlink 会抛 ENOENT。
            // 和建链接放在同一个 runCatching 里的话，异常会跳到失败处理，链接一个都建不出来（1.5.9 在真机上踩到过）。
            val already = runCatching { Os.readlink(link.path) == target.path }.getOrDefault(false)
            if (already) continue
            runCatching {
                link.delete()
                Os.symlink(target.path, link.path)
                linked++
            }.onFailure { Log.w(TAG, "linking $name failed", it) }
        }
        Log.i(TAG, "GCC programs linked ($linked)")
    }

    /** files/run/gcc-home 记着解出来的位置，engine/gcc-tools.mjs 的 gcc / g++ 函数照它拼参数。 */
    private fun writeHomeMarker(context: Context, home: File) {
        runCatching {
            val marker = homeMarker(context)
            marker.parentFile?.mkdirs()
            val text = home.path + "\n"
            if (!marker.isFile || marker.readText() != text) marker.writeText(text)
        }.onFailure { Log.w(TAG, "writing ${homeMarker(context).path} failed", it) }
    }
}
