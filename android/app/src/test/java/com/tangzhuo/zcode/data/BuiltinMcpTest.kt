package com.tangzhuo.zcode.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 安装包自带的 MCP 服务在设置里不能删除：认名字，只认引擎每次启动都会登记的那几个。 */
class BuiltinMcpTest {
    @Test
    fun `the engine-provided servers are builtin and the retired git one is not`() {
        // zcode_git 不算内置：1.6.2 起那九个工具退役了，老用户配置里留下的那一条要能看、要能删。
        assertFalse(BuiltinMcp.isBuiltin("zcode_git"))
        // 无线调试、CLI、媒体、密码箱、GDB 都是引擎每次启动登记的，漏一个就是「设置里能删、删了下次又回来」。
        for (name in listOf("zcode_browser", "zcode_documents", "zcode_python", "zcode_adbw", "zcode_cli", "zcode_media", "zcode_vault", "zcode_gdb", "zcode_pdb", "zcode_jdb", "zcode_js")) {
            assertTrue(name, BuiltinMcp.isBuiltin(name))
        }
        org.junit.Assert.assertEquals(
            setOf("zcode_browser", "zcode_documents", "zcode_python", "zcode_adbw", "zcode_cli", "zcode_media", "zcode_vault", "zcode_gdb", "zcode_pdb", "zcode_jdb", "zcode_js"),
            BuiltinMcp.SERVER_NAMES,
        )
    }

    @Test
    fun `the nas server and anything the user added are not builtin`() {
        assertFalse(BuiltinMcp.isBuiltin("nas"))
        assertFalse(BuiltinMcp.isBuiltin("my-server"))
        assertFalse(BuiltinMcp.isBuiltin(""))
        assertFalse(BuiltinMcp.isBuiltin(null))
    }
}
