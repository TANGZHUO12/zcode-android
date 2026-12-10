package com.tangzhuo.zcode.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 安装包自带的 MCP 服务在设置里不能删除：认名字，只认那三个。 */
class BuiltinMcpTest {
    @Test
    fun `the engine-provided servers are builtin and the retired git one is not`() {
        // zcode_git 不算内置：1.6.2 起那九个工具退役了，老用户配置里留下的那一条要能看、要能删。
        assertFalse(BuiltinMcp.isBuiltin("zcode_git"))
        for (name in listOf("zcode_browser", "zcode_documents", "zcode_python")) {
            assertTrue(name, BuiltinMcp.isBuiltin(name))
        }
    }

    @Test
    fun `the nas server and anything the user added are not builtin`() {
        assertFalse(BuiltinMcp.isBuiltin("nas"))
        assertFalse(BuiltinMcp.isBuiltin("my-server"))
        assertFalse(BuiltinMcp.isBuiltin(""))
        assertFalse(BuiltinMcp.isBuiltin(null))
    }
}
