package com.tangzhuo.zcode.data

import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.UUID

/**
 * 使用上报的纯 JVM 单测：编号生成/复用、首次写失败不发送、HTTP(S) 地址与请求体、网络失败静默。
 * 全部注入 fake transport，不联网、不碰 Android Context。
 */
class UsageReporterTest {
    private val endpoint = "https://usage.example.test/v1/usage/report"

    private class FakeInstallationIdStore(
        var value: String? = null,
        var writeResult: Boolean = true,
        var throwOnWrite: Boolean = false,
    ) : InstallationIdStore {
        val writes = mutableListOf<String>()
        val reads = mutableListOf<String?>()

        override fun read(): String? {
            reads += value
            return value
        }

        override fun write(id: String): Boolean {
            writes += id
            if (throwOnWrite) throw IllegalStateException("disk unavailable")
            if (writeResult) value = id
            return writeResult
        }
    }

    private class FakeTransport(private val failure: Throwable? = null) : UsageTransport {
        val calls = mutableListOf<Pair<String, String>>()

        override fun post(endpoint: String, jsonBody: String) {
            calls += endpoint to jsonBody
            failure?.let { throw it }
        }
    }

    private fun reporter(
        store: InstallationIdStore,
        transport: UsageTransport,
        reportEndpoint: String = endpoint,
    ): UsageReporter = UsageReporter(store, transport, reportEndpoint, Dispatchers.Unconfined)

    private fun installationIdOf(body: String): String {
        val doc = Json.parseToJsonElement(body).jsonObject
        assertEquals("请求体只能有 installationId 一个字段", setOf("installationId"), doc.keys)
        assertTrue("请求体要足够小", body.length < 128)
        return doc.getValue("installationId").jsonPrimitive.content
    }

    @Test
    fun `first report generates and saves a random UUID then reuses it on every report`() {
        val store = FakeInstallationIdStore()
        val transport = FakeTransport()
        val reporter = reporter(store, transport)

        reporter.report()
        assertEquals(1, transport.calls.size)
        assertEquals(1, store.writes.size)
        val firstId = installationIdOf(transport.calls[0].second)
        assertEquals(store.value, firstId)
        assertEquals(firstId, store.writes[0])
        UUID.fromString(firstId) // 是合法 UUID
        assertEquals(endpoint, transport.calls[0].first)

        reporter.report()
        reporter.report()
        assertEquals(3, transport.calls.size)
        assertEquals("已有编号不能重新生成或再写", 1, store.writes.size)
        assertTrue(transport.calls.all { installationIdOf(it.second) == firstId })
    }

    @Test
    fun `a persisted installation id survives a new reporter instance and upgrades`() {
        val store = FakeInstallationIdStore()
        reporter(store, FakeTransport()).report()
        val persisted = store.value!!
        val writesBefore = store.writes.size

        // 新实例模拟 App 重开/覆盖升级后重新创建 UsageReporter：同一个 SharedPreferences 里还是那个编号。
        val secondTransport = FakeTransport()
        reporter(store, secondTransport).report()
        assertEquals(persisted, installationIdOf(secondTransport.calls.single().second))
        assertEquals(writesBefore, store.writes.size)
    }

    @Test
    fun `if the first save fails nothing is sent`() {
        val refused = FakeInstallationIdStore(writeResult = false)
        val refusedTransport = FakeTransport()
        reporter(refused, refusedTransport).report()
        assertTrue("没保存成功就不能发送", refusedTransport.calls.isEmpty())
        assertEquals(1, refused.writes.size)
        assertNull(refused.value)

        val throwing = FakeInstallationIdStore(throwOnWrite = true)
        val throwingTransport = FakeTransport()
        reporter(throwing, throwingTransport).report()
        assertTrue("写设置抛异常也不能发送", throwingTransport.calls.isEmpty())
        assertEquals(1, throwing.writes.size)
        assertNull(throwing.value)
    }

    @Test
    fun `after a failed save a later report can generate and save again`() {
        val store = FakeInstallationIdStore(writeResult = false)
        val transport = FakeTransport()
        val reporter = reporter(store, transport)
        reporter.report()
        assertTrue(transport.calls.isEmpty())

        store.writeResult = true
        reporter.report()
        assertEquals(1, transport.calls.size)
        val id = installationIdOf(transport.calls.single().second)
        assertEquals(id, store.value)
        assertEquals(id, store.writes.last())
    }

    @Test
    fun `a blank endpoint means disabled and does not touch prefs or network`() {
        for (blank in listOf("", "   ")) {
            val store = FakeInstallationIdStore()
            val transport = FakeTransport()
            reporter(store, transport, reportEndpoint = blank).report()
            assertTrue(transport.calls.isEmpty())
            assertTrue("留空时也不用生成编号", store.writes.isEmpty())
        }
    }

    @Test
    fun `a non HTTPS endpoint is rejected`() {
        val store = FakeInstallationIdStore()
        val transport = FakeTransport()
        reporter(store, transport, reportEndpoint = "http://usage.example.test/v1/usage/report").report()
        assertTrue(transport.calls.isEmpty())
        assertTrue(store.writes.isEmpty())
    }

    @Test
    fun `a network failure is swallowed and the same id is sent next time`() {
        val store = FakeInstallationIdStore()
        val failing = FakeTransport(failure = IOException("offline"))
        reporter(store, failing).report() // 不能抛给调用方
        assertEquals(1, failing.calls.size)
        val id = installationIdOf(failing.calls.single().second)

        val working = FakeTransport()
        reporter(store, working).report()
        assertEquals(id, installationIdOf(working.calls.single().second))
        assertEquals(1, store.writes.size)
    }
}
