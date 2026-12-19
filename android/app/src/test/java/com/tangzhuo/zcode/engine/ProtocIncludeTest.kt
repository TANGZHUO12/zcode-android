package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** protoc 的标准 .proto 库：目录名用 assets/protoc-include.sha256 的前 16 位（和 EngineInstaller.installAssetZip 同一个算法）。 */
class ProtocIncludeTest {
    @Test
    fun `the version directory is the first sixteen hex digits of the sha256`() {
        val sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
        assertEquals("0123456789abcdef", ProtocInclude.versionDir(sha))
        assertEquals("abcdef0123456789", ProtocInclude.versionDir("  abcdef0123456789ffff\n"))
        assertEquals("short", ProtocInclude.versionDir(" short \n"))
    }

    @Test
    fun `the link table and installer include protoc and the upb plugins`() {
        // 和 tools/test-command-tools.cjs 一样读源码：安装时建的链接表在 EngineInstaller.linkTools 里，
        // ProtocInclude.install 由 EngineInstaller.install 调用（工作目录是 android/app，从仓库根跑时再往下一层找）。
        fun source(name: String): String =
            listOf(File("src/main/java/com/tangzhuo/zcode/engine/$name"), File("android/app/src/main/java/com/tangzhuo/zcode/engine/$name"))
                .firstOrNull { it.isFile }?.readText()
                ?: error("找不到 $name（工作目录是 ${File(".").absolutePath}）")

        val installer = source("EngineInstaller.kt")
        for ((name, lib) in listOf(
            "protoc" to "libprotocbin.so",
            "protoc-gen-upb" to "libprotocgenupb.so",
            "protoc-gen-upb_minitable" to "libprotocgenupbminitable.so",
            "protoc-gen-upbdefs" to "libprotocgenupbdefs.so",
        )) {
            assertEquals(true, Regex("\"$name\" to \"$lib\"").containsMatchIn(installer))
        }
        assertEquals(true, installer.contains("ProtocInclude.install(context)"))
        val include = source("ProtocInclude.kt")
        assertEquals(true, include.contains("installAssetZip(context, \"protoc-include\", File(context.filesDir, \"protoc\"), \"protoc include\")"))
    }
}
