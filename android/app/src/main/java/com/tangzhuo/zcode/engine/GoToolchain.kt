package com.tangzhuo.zcode.engine

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File

/**
 * Go 工具链（1.5.9；用户 2026-12-08 定：Go 做整套、全进安装包）。
 *
 * 要执行的六个程序（go、gofmt、compile、link、asm、vet）以 lib*.so 的名字直接打进安装库目录
 * （tools/fetch-go-toolchain.py 编的，是为安卓编并链接了系统库的那一种——为什么不能直接用官方发行包见那个脚本的头部）。
 * 标准库的源码和数据是 assets 里的 go.zip，首次启动时解到 files/go/<版本>/，每个版本只解一次、一律只读
 * （和「在手机上编安卓 App」的工具包同一种做法，见 [BuildToolsInstaller]）。
 *
 * Go 要求它的工具都在 GOROOT/pkg/tool/<系统>_<架构>/ 这样一个有层级的目录里，而安装库目录是平的、名字必须像 lib*.so。
 * 所以在解出来的 GOROOT 里放符号链接：bin/go、bin/gofmt、pkg/tool/android_arm64/ 下的每一项各自指到安装库目录里对应的程序。
 * 安卓每次覆盖安装都会换一个库目录，上一次建的链接就成了死链，所以每次引擎启动都核对一遍（和 [EngineInstaller] 给
 * files/bin 建链接是同一个道理）。
 *
 * 工具本身不放进 files/bin：Go 有个工具就叫 link，放进去会遮住系统的 link 命令。PATH 上只有 go 和 gofmt 两个入口
 * （那两个链接由 [EngineInstaller] 建）。
 */
object GoToolchain {
    private const val TAG = "GoToolchain"
    private const val ASSET = "go"

    /** GOROOT 里的位置 → 安装库目录里的程序。程序名和文件名的对应关系见 tools/fetch-go-toolchain.py。 */
    private val PROGRAMS = mapOf(
        "bin/go" to "libzcgo.so",
        "bin/gofmt" to "libzcgofmt.so",
        "pkg/tool/android_arm64/compile" to "libzcgo_compile.so",
        "pkg/tool/android_arm64/link" to "libzcgo_link.so",
        "pkg/tool/android_arm64/asm" to "libzcgo_asm.so",
        "pkg/tool/android_arm64/vet" to "libzcgo_vet.so",
    )

    fun root(context: Context): File = File(context.filesDir, "go")

    /** 当前版本的 GOROOT；没解过就解。 */
    fun home(context: Context): File = EngineInstaller.installAssetZip(context, ASSET, root(context), "go toolchain")

    /** 安装包里带没带 Go（以 go 这个程序在不在为准）。 */
    fun shipped(context: Context): Boolean = File(context.applicationInfo.nativeLibraryDir, "libzcgo.so").exists()

    /** 解压（如果需要）、把里面的文件设成只读、建好符号链接。返回 GOROOT；安装包里没带 Go 时返回 null。 */
    fun install(context: Context): File? {
        if (!shipped(context)) return null
        val home = home(context)
        var count = 0
        home.walkTopDown().filter { it.isFile && it.name != ".installed" && it.canWrite() }.forEach { file ->
            file.setReadOnly()
            count++
        }
        linkPrograms(context, home)
        Log.i(TAG, "go toolchain ready at ${home.name} ($count files made read-only)")
        return home
    }

    /** GOROOT 里的每个位置一条符号链接，指向安装库目录里对应的程序；已经指对的不动。 */
    private fun linkPrograms(context: Context, home: File) {
        val nativeDir = context.applicationInfo.nativeLibraryDir
        var linked = 0
        for ((place, lib) in PROGRAMS) {
            val target = File(nativeDir, lib)
            if (!target.exists()) {
                Log.w(TAG, "$lib missing in nativeLibraryDir: $place will not work")
                continue
            }
            val link = File(home, place)
            // 「读旧链接」要单独判断：第一次安装时这个链接还不存在，readlink 会抛 ENOENT。
            // 和建链接放在同一个 runCatching 里的话，异常会直接跳到失败处理，链接就一个都建不出来（真机上踩到过）。
            val already = runCatching { Os.readlink(link.path) == target.path }.getOrDefault(false)
            if (already) continue
            runCatching {
                link.parentFile?.mkdirs()
                link.delete()
                Os.symlink(target.path, link.path)
                linked++
            }.onFailure { Log.w(TAG, "linking $place failed", it) }
        }
        Log.i(TAG, "go programs linked ($linked)")
    }
}
