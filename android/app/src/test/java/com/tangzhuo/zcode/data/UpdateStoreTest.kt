package com.tangzhuo.zcode.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.util.UUID

/**
 * 检查更新的纯逻辑（`UpdateStore`）：清单怎么解析、什么样的清单算「有新版本」、下载文件的文件名怎么清理。
 * 读网络和下载不测（那要真联网）；版本比较用的是清单里的 versionCode 和手机上这个包的 versionCode。
 */
class UpdateStoreTest {
    private fun manifest(
        versionCode: Long = 2026120701,
        versionName: String = "1.5.2",
        apkUrl: String = "https://example.com/apps/tuya-zcode/tuya-zcode-1.5.2.apk.bin",
        sha256: String = "abc123",
        sizeBytes: Long = 123456789,
        changelog: String = "1. 修好了某个问题\n2. 加了检查更新",
    ) = """
        {
          "channel": "tuya-zcode",
          "versionCode": $versionCode,
          "versionName": "$versionName",
          "apkUrl": "$apkUrl",
          "sha256": "$sha256",
          "sizeBytes": $sizeBytes,
          "changelog": "$changelog",
          "publishedAt": "2026-12-06T21:30:00+08:00"
        }
    """.trimIndent()

    @Test
    fun `a full manifest is parsed`() {
        val info = UpdateStore.parseManifest(manifest())
        assertEquals(UpdateStore.Info(
            versionCode = 2026120701,
            versionName = "1.5.2",
            apkUrl = "https://example.com/apps/tuya-zcode/tuya-zcode-1.5.2.apk.bin",
            sha256 = "abc123",
            sizeBytes = 123456789,
            changelog = "1. 修好了某个问题\n2. 加了检查更新",
        ), info)
    }

    @Test
    fun `a bigger versionCode means there is an update`() {
        val info = UpdateStore.parseManifest(manifest(versionCode = 2026120701))!!
        assertTrue(info.versionCode > 2026120617)
        val same = UpdateStore.parseManifest(manifest(versionCode = 2026120617))!!
        assertFalse(same.versionCode > 2026120617)
        val older = UpdateStore.parseManifest(manifest(versionCode = 2026120601))!!
        assertFalse(older.versionCode > 2026120617)
    }

    @Test
    fun `a manifest without a version or a download address is not an update`() {
        assertNull(UpdateStore.parseManifest("""{"versionName": "1.5.2", "apkUrl": "https://example.com/a.apk.bin"}"""))
        assertNull(UpdateStore.parseManifest("""{"versionCode": 2026120701, "versionName": "1.5.2"}"""))
        assertNull(UpdateStore.parseManifest("""{"versionCode": 2026120701, "apkUrl": "  "}"""))
    }

    @Test
    fun `something that is not a manifest object is an error`() {
        for (text in listOf("", "不是 JSON", "[]", "\"文字\"")) {
            try {
                UpdateStore.parseManifest(text)
                fail("「$text」应该被当成坏清单")
            } catch (expected: UpdateError) {
                assertTrue(expected.message!!.contains("清单"))
            }
        }
    }

    @Test
    fun `missing optional fields fall back to sensible values`() {
        val info = UpdateStore.parseManifest("""{"versionCode": 2026120701, "apkUrl": "https://example.com/a.apk.bin"}""")!!
        assertEquals("新版本", info.versionName)
        assertEquals(0L, info.sizeBytes)
        assertEquals("", info.sha256)
        assertEquals("", info.changelog)
    }

    @Test
    fun `the downloaded file name keeps only safe characters`() {
        assertEquals("1.5.2", UpdateStore.safeName("1.5.2"))
        assertEquals("tuya-zcode-1.5.2", UpdateStore.safeName("tuya-zcode-1.5.2"))
        // 发布时填的版本名可能带斜杠、空格、中文：文件名里不能出现（会变成另一个目录）。
        assertEquals("1.5.2-rc-1", UpdateStore.safeName("1.5.2 rc/1"))
        assertEquals("update", UpdateStore.safeName("///"))
        assertEquals("update", UpdateStore.safeName(""))
        assertFalse(UpdateStore.safeName("../evil").contains('/'))
    }

    @Test
    fun `the update prompt is shown once per new version and starts over after installing a new version`() {
        val info = UpdateStore.parseManifest(manifest())!!
        val newer = UpdateStore.parseManifest(manifest(versionCode = 2026120901, versionName = "1.6.0"))!!
        // 没提示过：要提示。
        assertFalse(UpdateStore.alreadyPrompted(null, installed = 2026120801, target = info))
        // 在同一个版本上提示过这个新版本、用户没理：不再提示。
        val shown = 2026120801L to 2026120701L
        assertTrue(UpdateStore.alreadyPrompted(shown, installed = 2026120801, target = info))
        // 又出了更新的版本：那是新的一次，要提示。
        assertFalse(UpdateStore.alreadyPrompted(shown, installed = 2026120801, target = newer))
        // 装了新版本之后重新计数：又看到同一个新版本，也再提示一次。
        assertFalse(UpdateStore.alreadyPrompted(shown, installed = 2026120902, target = newer))
        // 记录坏了（读不出数字）就当没提示过。
        assertFalse(UpdateStore.alreadyPrompted(null to null, installed = 2026120801, target = info))
    }

    @Test
    fun `the manifest address is the tuya-zcode-android folder, never the square-screen one`() {
        // 竖屏版的清单在 apps/tuya-zcode-android/（同一个桶里用户 2026-12-07 新建的目录）。
        assertEquals("https://tuyaos-update-1443675672.cos.ap-guangzhou.myqcloud.com/apps/tuya-zcode-android/version.json", UpdateStore.MANIFEST_URL)
        // 方屏版的清单在 apps/tuya-zcode/，上面的包是给两台方屏机的。竖屏版读到它会推错包，所以永远不能是它
        // （目录名只差一个后缀，改地址的时候最容易写错，所以单独钉一条）。
        assertFalse(UpdateStore.MANIFEST_URL.contains("/apps/tuya-zcode/"))
    }

    // ── 检查更新时触发使用上报（注入 fake，不联网）────────────────────────

    private class FakeUsageTransport(private val failure: Throwable? = null) : UsageTransport {
        val calls = mutableListOf<String>()

        override fun post(endpoint: String, jsonBody: String) {
            calls += jsonBody
            failure?.let { throw it }
        }
    }

    private class FakeInstallationIdStore(
        var value: String? = null,
        var writeResult: Boolean = true,
    ) : InstallationIdStore {
        val writes = mutableListOf<String>()

        override fun read(): String? = value

        override fun write(id: String): Boolean {
            writes += id
            if (writeResult) value = id
            return writeResult
        }
    }

    private class FakePromptStore(var record: Pair<Long?, Long?> = null to null) : UpdatePromptStore {
        override fun read(): Pair<Long?, Long?> = record

        override fun write(installed: Long, target: Long) {
            record = installed to target
        }
    }

    private fun bodyId(body: String): String {
        val doc = Json.parseToJsonElement(body).jsonObject
        assertEquals(setOf("installationId"), doc.keys)
        return doc.getValue("installationId").jsonPrimitive.content
    }

    private fun updateStore(
        transport: UsageTransport,
        ids: InstallationIdStore = FakeInstallationIdStore(),
        promptStore: FakePromptStore = FakePromptStore(),
        manifestText: String = manifest(versionCode = 2026120701),
        clock: () -> Long = { 0L },
        installedVersion: Long = 2026120617L,
    ): UpdateStore = UpdateStore(
        usageReporter = UsageReporter(
            store = ids,
            transport = transport,
            endpoint = "https://usage.example.test/v1/usage/report",
            dispatcher = Dispatchers.Unconfined,
        ),
        manifestLoader = { manifestText },
        promptStore = promptStore,
        clock = clock,
        versionCode = { installedVersion },
    )

    @Test
    fun `automatic and manual update checks both report once and share the same installation id`() = runBlocking {
        val ids = FakeInstallationIdStore()
        val transport = FakeUsageTransport()
        val store = updateStore(transport, ids)

        store.checkOnLaunch()
        assertEquals("自动检查触发一次上报", 1, transport.calls.size)
        val firstId = bodyId(transport.calls[0])
        UUID.fromString(firstId)
        assertEquals(1, ids.writes.size)
        assertEquals(UpdateStore.Phase.Idle, store.state.value.phase)
        assertNotNull("自动检查仍然能弹出更新提示", store.prompt.value)

        // 同一次打开里再调 checkOnLaunch 还是只查一次，不会多上报一次。
        store.checkOnLaunch()
        assertEquals(1, transport.calls.size)

        store.check()
        assertEquals("手动检查触发一次上报", 2, transport.calls.size)
        assertEquals(UpdateStore.Phase.Available, store.state.value.phase)
        assertEquals(firstId, bodyId(transport.calls[1]))

        store.check()
        assertEquals("反复手动检查每次都上报且编号不变", 3, transport.calls.size)
        assertEquals(firstId, bodyId(transport.calls[2]))
        assertEquals("编号只保存一次，不随检查重新生成", 1, ids.writes.size)
        assertEquals("每条检查链只接一次线，不重复上报", 3, transport.calls.size)

        // 重开 App（新的 UpdateStore）自动检查仍复用已保存的编号。
        val relaunchTransport = FakeUsageTransport()
        updateStore(relaunchTransport, ids).checkOnLaunch()
        assertEquals(1, relaunchTransport.calls.size)
        assertEquals(firstId, bodyId(relaunchTransport.calls[0]))
        assertEquals(1, ids.writes.size)
    }

    @Test
    fun `a failing usage report does not break either update check`() = runBlocking {
        val transport = FakeUsageTransport(failure = IOException("offline"))
        val store = updateStore(transport)

        store.checkOnLaunch()
        assertEquals(1, transport.calls.size)
        assertNotNull("上报失败不影响自动检查的更新提示", store.prompt.value)

        store.check()
        assertEquals(2, transport.calls.size)
        assertEquals(UpdateStore.Phase.Available, store.state.value.phase)
        assertNull(store.state.value.error)
        assertNotNull(store.state.value.info)
    }

    @Test
    fun `an unsaved installation id skips reporting without breaking the update check`() = runBlocking {
        val ids = FakeInstallationIdStore(writeResult = false)
        val transport = FakeUsageTransport()
        val store = updateStore(transport, ids)

        store.check()
        assertTrue("首次保存失败不发送", transport.calls.isEmpty())
        assertEquals(UpdateStore.Phase.Available, store.state.value.phase)
        assertNull(store.state.value.error)
        assertEquals(1, ids.writes.size)
    }
}
