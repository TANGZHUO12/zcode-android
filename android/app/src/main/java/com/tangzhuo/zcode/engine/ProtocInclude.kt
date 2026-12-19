package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File

/**
 * protoc 的标准 .proto 库（1.7.x）。
 *
 * 20 个标准 .proto（google/protobuf/ 下的 .proto）是 assets 里的 protoc-include.zip，首次启动时解到 files/protoc/<版本>/，
 * 每个版本只解一次、只读（和 Go、GCC 的数据包同一种做法，见 [EngineInstaller.installAssetZip]）。
 * 这是受保护目录：模型不能往里写（engine/file-guard.cjs 的 APP_PROTECTED_ROOTS 有 files/protoc，PythonHost.kt 同步）。
 *
 * 要执行的 protoc 和三个 upb 插件在安装库目录里（libprotocbin.so 等，见 [EngineInstaller]）。模型命令里的 protoc
 * 函数（engine/protoc-tools.mjs）通过环境变量 ZCODE_PROTOC_INCLUDE 或 files/protoc/<版本>/ 找到这个目录，追加到 -I 的最后。
 */
object ProtocInclude {
    private const val TAG = "ProtocInclude"

    /** assets/protoc-include.sha256 的前 16 位：和 [EngineInstaller.installAssetZip] 认的目录名是同一个算法。 */
    fun versionDir(sha256Text: String): String = sha256Text.trim().take(16)

    /** 安装包里带没带 protoc（以 protoc 程序在不在为准）。 */
    fun shipped(context: Context): Boolean = File(context.applicationInfo.nativeLibraryDir, "libprotocbin.so").exists()

    /** 当前版本的标准 .proto 目录（files/protoc/<版本>/）；安装包里没带 protoc 时返回 null。 */
    fun includeDir(context: Context): File? {
        if (!shipped(context)) return null
        return runCatching {
            val expected = versionDir(context.assets.open("protoc-include.sha256").bufferedReader().use { it.readText() })
            val dir = EngineInstaller.installAssetZip(context, "protoc-include", File(context.filesDir, "protoc"), "protoc include")
            check(dir.name == expected) { "protoc include unpacked to ${dir.name}, expected $expected" }
            dir
        }.onFailure { Log.w(TAG, "unpacking assets/protoc-include.zip failed", it) }.getOrNull()
    }

    /** 解压（如果需要）标准库。安装包里没带 protoc 时返回 null；失败只记日志，不影响引擎启动。 */
    fun install(context: Context): File? {
        if (!shipped(context)) return null
        return includeDir(context)?.also { Log.i(TAG, "protoc include ready at ${it.name}") }
    }
}
