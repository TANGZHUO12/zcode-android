package com.tangzhuo.zcode.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 安装包自带的 MCP 服务在设置里不能删除：认名字，只认那四个。 */
class BuiltinMcpTest {
    @Test
    fun `the four engine-provided servers are builtin`() {
        for (name in listOf("zcode_browser", "zcode_documents", "zcode_git", "zcode_python")) {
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
