package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 「设置 → 权限 → 对外调试 → 无线调试」的表单（用户 2026-12-11 定：「IP 地址和端口」一栏、「6 位配对码」一栏）。 */
class AdbwFormTest {
    @Test
    fun `address and port go in one field`() {
        assertEquals(AdbwForm.Target("192.168.1.5", 37215), AdbwForm.parseAddress("192.168.1.5:37215"))
        assertEquals(AdbwForm.Target("192.168.1.5", 37215), AdbwForm.parseAddress("  192.168.1.5:37215  "))
        assertEquals(AdbwForm.Target("10.0.0.2", 1), AdbwForm.parseAddress("10.0.0.2:1"))
        assertEquals(AdbwForm.Target("192.168.1.5", 65535), AdbwForm.parseAddress("192.168.1.5:65535"))
    }

    @Test
    fun `addresses that cannot be right are rejected`() {
        for (bad in listOf(
            "", "192.168.1.5", "192.168.1.5:", ":37215", "192.168.1.5:0", "192.168.1.5:65536", "192.168.1.5:abc",
            "192.168.1.300:37215", "192.168.1:37215", "192.168.1.5.6:37215", "192.168.1.-5:37215", "my-pad:37215",
            "http://192.168.1.5:37215", "192.168.1.5:37215:1", "192.168.1.5 37215",
        )) {
            assertNull(bad, AdbwForm.parseAddress(bad))
        }
    }

    @Test
    fun `the pairing code is six digits and spaces in it do not count`() {
        assertEquals("123456", AdbwForm.normalizeCode("123456"))
        assertEquals("123456", AdbwForm.normalizeCode(" 123 456 "))
        for (bad in listOf("12345", "1234567", "12345a", "１２３４５６")) assertNull(bad, AdbwForm.normalizeCode(bad))
    }

    @Test
    fun `an empty pairing code means connect only`() {
        // 已经配过对、只是重开了无线调试：配对码留空，地址填「无线调试」主页上的调试端口。
        assertEquals("", AdbwForm.normalizeCode(""))
        assertEquals("", AdbwForm.normalizeCode("   "))
    }

    @Test
    fun `what the user is told afterwards`() {
        assertTrue(AdbwForm.pairNotice(ok = true, error = "", warning = "", model = "小米平板 5", connected = true).contains("已连上：小米平板 5"))
        assertTrue(AdbwForm.pairNotice(ok = true, error = "", warning = "", model = "", connected = true).contains("已连上那台设备"))
        val warn = AdbwForm.pairNotice(ok = true, error = "", warning = "在这个地址上也没有找到能用的调试端口。", model = "", connected = false)
        assertTrue(warn, warn.contains("配对成功了，但还没连上"))
        assertTrue(warn, warn.contains("没有找到能用的调试端口"))
        assertTrue(warn, warn.contains("无线调试"))
        assertEquals("配对码不对", AdbwForm.pairNotice(ok = false, error = "配对码不对", warning = "", model = "", connected = false))
        assertTrue(AdbwForm.pairNotice(ok = false, error = "", warning = "", model = "", connected = false).contains("重新打开"))
    }
}
