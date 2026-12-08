package com.tangzhuo.zcode.data

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * NAS 地址的检查（`NasClient.baseOf`）：只许局域网地址。用户 2026-12-08 定「NAS 只做局域网」。
 *
 * 钉着同一天查出的缺口：原来按「:」截字符串取主机名、再拿原文拼回去，`http://192.168.1.5:8787@别的域名`
 * 截出来的是 192.168.1.5（通过检查），网络库实际连的却是「@」后面那个域名。
 */
class NasClientTest {
    /** 这个地址被拒绝时返回抛出的错误；没被拒绝返回 null。 */
    private fun rejected(input: String): Throwable? = try {
        NasClient.baseOf(input)
        null
    } catch (error: Throwable) {
        error
    }

    @Test
    fun `an address gets the default scheme and port`() {
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("192.168.1.5"))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf(" 192.168.1.5 "))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("http://192.168.1.5"))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("192.168.1.5/"))
        assertEquals("", NasClient.baseOf("   "))
    }

    @Test
    fun `scheme, explicit port and path are handled`() {
        assertEquals("http://192.168.1.5:9000", NasClient.baseOf("192.168.1.5:9000"))
        assertEquals("https://192.168.1.5:8787", NasClient.baseOf("https://192.168.1.5"))
        assertEquals("http://192.168.1.5:80", NasClient.baseOf("http://192.168.1.5:80"))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("http://192.168.1.5:8787/mcp"))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("HTTP://192.168.1.5:8787/"))
    }

    @Test
    fun `local names and private ranges are accepted`() {
        assertEquals("http://localhost:8787", NasClient.baseOf("localhost"))
        assertEquals("http://nas.local:8787", NasClient.baseOf("nas.local"))
        for (address in listOf("10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.254", "192.168.0.1", "192.168.255.254", "169.254.10.20", "127.0.0.1")) {
            assertNull("局域网地址不该被拒：$address", rejected(address))
        }
    }

    @Test
    fun `public addresses are rejected`() {
        for (address in listOf(
            "8.8.8.8", "example.com", "example.local.example.com", "100.64.0.1", "172.15.0.1", "172.32.0.1", "192.169.0.1",
            "http://1.1.1.1:8787", "https://cdn.example.com", "0.0.0.0", "192.168.1.256",
        )) {
            assertTrue("公网地址必须被拒：$address", rejected(address) is NasClient.NasError)
        }
    }

    @Test
    fun `a user info trick cannot smuggle in a foreign host`() {
        // 网络库对这种写法的理解：「@」前面是用户名和密码，真正的主机是后面那个。检查必须按同一个理解来。
        assertEquals("evil.example", "http://192.168.1.5:8787@evil.example".toHttpUrlOrNull()?.host)
        assertEquals("8.8.8.8", "http://192.168.1.5:8787@8.8.8.8".toHttpUrlOrNull()?.host)
        for (address in listOf(
            "http://192.168.1.5:8787@evil.example",
            "https://192.168.1.5@evil.example",
            "192.168.1.5:8787@evil.example",
            "http://nas.local@evil.example",
            "http://localhost@evil.example",
            "http://evil.example#192.168.1.5",
            "http://evil.example/192.168.1.5",
        )) {
            assertTrue("必须被拒：$address", rejected(address) is NasClient.NasError)
        }
        // 反过来，「@」前面是用户名、后面是局域网地址，这是合法的局域网地址；用户名那一截不带进根地址。
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("http://user:pass@192.168.1.5:8787"))
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("http://user:1234@192.168.1.5"))
    }

    @Test
    fun `malformed addresses are rejected with the lan-only or unreadable message`() {
        for (address in listOf("http://", "ftp://192.168.1.5", "192.168.1.5:abc", "192.168.1.5:99999", "http://192.168.1.5:87878")) {
            val error = rejected(address)
            assertNotNull("看不懂的地址要拒绝：$address", error)
            assertTrue(error is NasClient.NasError)
        }
        assertTrue(rejected("ftp://192.168.1.5")?.message.orEmpty().contains("http://"))
        assertTrue(rejected("8.8.8.8")?.message.orEmpty().contains("局域网"))
    }
}
