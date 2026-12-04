package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.composer.MentionCategory
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 插件页和插件市场页的纯逻辑（对照上游 `pluginStoreListing.ts`、`pluginCapabilityProjection.ts`、`pluginConfigPatch.ts` 等）。 */
class PluginStoreLogicTest {
    private val official = PluginStore.OFFICIAL_MARKETPLACE

    /** 一个目录条目里的显示信息。 */
    private fun listing(displayName: String? = null, category: String? = null, publisherType: String? = null, extra: JsonObject = jsonObj()): JsonObject =
        JsonObject(jsonObj("displayName" to displayName, "category" to category, "publisherType" to publisherType) + extra)

    private fun item(id: String, name: String = id.substringBefore('@'), marketplace: String = official, installed: Boolean = false, listing: JsonObject? = null) =
        StorePluginItem(id, name, marketplace, installed, restorable = false, orphaned = false, listing = listing, summary = null, info = null, installedMeta = null)

    /** 运行时的插件信息。 */
    private fun info(id: String, source: String = "cache", marketplace: String = official, extra: JsonObject = jsonObj()): JsonObject =
        JsonObject(jsonObj("id" to id, "name" to id.substringBefore('@'), "source" to source, "marketplace" to marketplace) + extra)

    @Test
    fun `an extension engine range is compatible only within the same major version`() {
        assertTrue(isExtensionEngineCompatible("^1.4.0"))
        assertTrue(isExtensionEngineCompatible("1.4.0"))
        assertTrue(isExtensionEngineCompatible("^1.3.0"))
        assertFalse(isExtensionEngineCompatible("^1.5.0"))
        assertFalse(isExtensionEngineCompatible("^2.0.0"))
        assertFalse(isExtensionEngineCompatible("1.3.0"))
        assertFalse(isExtensionEngineCompatible("bogus"))
        assertFalse(isExtensionEngineCompatible("^1.4"))
        // ^0.y.z 只匹配同一 0.y。
        assertTrue(isExtensionEngineCompatible("^0.1.2", "0.1.9"))
        assertFalse(isExtensionEngineCompatible("^0.1.2", "0.2.0"))
        // 没有扩展摘要不挡；有而不兼容才挡，而且只挡没装的。
        assertFalse(isExtensionIncompatible(null))
        val compatible = jsonObj("extensionSummary" to jsonObj("engines" to jsonObj("zcode" to "^1.4.0")))
        assertFalse(isExtensionIncompatible(compatible))
        val incompatible = jsonObj("extensionSummary" to jsonObj("engines" to jsonObj("zcode" to "^2.0.0")))
        assertTrue(isExtensionIncompatible(incompatible))
        assertTrue(isStoreItemInstallBlocked(item("a@zcode-plugins-official", listing = incompatible)))
        assertFalse(isStoreItemInstallBlocked(item("a@zcode-plugins-official", listing = incompatible).copy(installed = true)))
        assertFalse(isStoreItemInstallBlocked(item("a@zcode-plugins-official", listing = incompatible).copy(restorable = true)))
    }

    @Test
    fun `store items come from the catalog then the restorable builtins then the runtime-only plugins`() {
        val overview = jsonObj(
            "marketplaces" to listOf(jsonObj("id" to official), jsonObj("id" to "gone-market")),
            "availablePlugins" to listOf(
                jsonObj("id" to "pdf@$official", "name" to "pdf", "marketplace" to official, "installed" to false, "listing" to jsonObj("displayName" to "PDF")),
                jsonObj("id" to "broken@$official", "name" to "broken", "marketplace" to official),
            ),
            "installedPlugins" to listOf(jsonObj("id" to "old@removed-market", "updateStatus" to "update-available")),
            "restorableBuiltins" to listOf(
                jsonObj("id" to "visualize@$official", "name" to "visualize", "marketplace" to official, "listing" to jsonObj("displayName" to "交互视图")),
                jsonObj("id" to "pdf@$official", "name" to "pdf", "marketplace" to official),
            ),
        )
        val plugins = listOf(
            info("pdf@$official"),
            info("broken@$official", extra = jsonObj("packageStatus" to "missing")),
            info("visualize@$official", source = "official"),
            info("old@removed-market", marketplace = "removed-market"),
            info("inline@local", source = "inline", marketplace = "local"),
        )
        val items = buildStoreItems(plugins, overview).associateBy { it.id }

        // 目录里的 pdf 同时在「可恢复」里出现：它有运行时信息，归用户所有，保持「已安装」。
        assertTrue(items.getValue("pdf@$official").installed)
        assertFalse(items.getValue("pdf@$official").restorable)
        assertEquals("PDF", items.getValue("pdf@$official").displayName)
        assertNotNull(items.getValue("pdf@$official").info)
        // 缺包的（missing）目录里仍有它，所以还在条目里，但不算已安装。
        assertFalse(items.getValue("broken@$official").installed)
        // 内置的卸掉后在「可恢复」里：目录里没有它，所以改成可恢复（哪怕运行时还能看到它）。
        assertTrue(items.getValue("visualize@$official").restorable)
        assertFalse(items.getValue("visualize@$official").installed)
        assertEquals("交互视图", items.getValue("visualize@$official").displayName)
        // 只在运行时发现的：从市场装的、来源已经没了 → 孤立；内联的不算。
        assertTrue(items.getValue("old@removed-market").orphaned)
        assertEquals("update-available", items.getValue("old@removed-market").installedMeta?.str("updateStatus"))
        assertFalse(items.getValue("inline@local").orphaned)
        assertEquals(setOf("pdf@$official", "broken@$official", "visualize@$official", "old@removed-market", "inline@local"), items.keys)
    }

    @Test
    fun `an orphan is not called orphaned when the catalog itself failed to load`() {
        val plugin = listOf(info("old@removed-market", marketplace = "removed-market"))
        assertTrue(buildStoreItems(plugin, jsonObj("marketplaces" to emptyList<Any>())).single().orphaned)
        assertFalse(buildStoreItems(plugin, null).single().orphaned)
        // 孤立的插件不能更新，哪怕记录里留着「有更新」。
        val orphan = buildStoreItems(plugin, jsonObj("marketplaces" to emptyList<Any>(), "installedPlugins" to listOf(jsonObj("id" to "old@removed-market", "updateStatus" to "update-available")))).single()
        assertTrue(hasInstallableUpdate(orphan.installedMeta))
        assertFalse(canUpdatePlugin(orphan))
    }

    @Test
    fun `an update counts only when the record says so and the newest version is compatible`() {
        assertFalse(hasInstallableUpdate(null))
        assertFalse(hasInstallableUpdate(jsonObj("updateStatus" to "none")))
        assertTrue(hasInstallableUpdate(jsonObj("updateStatus" to "update-available")))
        assertTrue(hasInstallableUpdate(jsonObj("updateStatus" to "version-changed")))
        assertFalse(hasInstallableUpdate(jsonObj("updateStatus" to "update-available", "listing" to jsonObj("extensionSummary" to jsonObj("engines" to jsonObj("zcode" to "^9.0.0"))))))
        assertFalse(canUpdatePlugin(null))
    }

    @Test
    fun `items are split into public community and personal and ui plugins are told apart`() {
        assertEquals(PluginStoreSegment.Public, pluginStoreSegment(item("a@$official")))
        assertEquals(PluginStoreSegment.Community, pluginStoreSegment(item("a@$official", listing = jsonObj("publisherType" to "community"))))
        assertEquals(PluginStoreSegment.Personal, pluginStoreSegment(item("a@mine", marketplace = "mine")))
        assertFalse(isUiPluginItem(item("a@$official", listing = jsonObj())))
        assertTrue(isUiPluginItem(item("a@$official", listing = jsonObj()).copy(summary = jsonObj("componentTypes" to listOf("skill", "ui")))))
        assertTrue(isUiPluginItem(item("a@$official").copy(installedMeta = jsonObj("componentTypes" to listOf("ui")))))
        // 已安装的以运行时信息为准。
        assertFalse(isUiPluginItem(item("a@$official").copy(installed = true, summary = jsonObj("componentTypes" to listOf("ui")), info = jsonObj("uiSurfaces" to emptyList<Any>()))))
        assertTrue(isPluginStoreVisible("pdf@$official"))
        assertFalse(isPluginStoreVisible(RETIRED_STORE_PLUGIN_ID))
    }

    @Test
    fun `items are grouped by category in the default order with the official order first when given`() {
        val a = item("a@$official", listing = jsonObj("category" to "finance"))
        val b = item("b@$official", listing = jsonObj("category" to "productivity"))
        val c = item("c@$official", listing = jsonObj("category" to "other"))
        val d = item("d@$official", listing = jsonObj("category" to "guides"))
        val e = item("e@$official")
        assertEquals(listOf("productivity", "utilities", "finance", "other"), groupItemsByCategory(listOf(a, b, c, d, e), null).map { it.category })
        // guides 并进实用工具；没写分类的归「其他」。
        assertEquals(listOf("d@$official"), groupItemsByCategory(listOf(d), null).single().items.map { it.id })
        assertEquals("utilities", resolvePluginStoreCategory(" guides "))
        assertNull(resolvePluginStoreCategory("  "))
        assertEquals(Zh.SETTINGS_PLUGINS_STORE_CATEGORY_DEVELOPER_TOOLS, pluginStoreCategoryLabel("developer-tools"))
        assertEquals("游戏/3D", pluginStoreCategoryLabel("游戏/3D"))

        val a2 = item("a2@$official", listing = listing(category = "finance", displayName = "Beta"))
        val order = PluginStoreModeOrder.parse(jsonObj("categoryOrder" to listOf("finance", "other"), "pluginOrder" to jsonObj("finance" to listOf("a@$official", "a2@$official"))))!!
        val groups = groupItemsByCategory(listOf(a2, c, a), order)
        assertEquals(listOf("finance", "other"), groups.map { it.category })
        // 类内官方指定的顺序优先于显示名。
        assertEquals(listOf("a@$official", "a2@$official"), groups.first().items.map { it.id })
        assertNull(PluginStoreModeOrder.parse(null))
        assertEquals(PluginStoreModeOrder(), PluginStoreModeOrder.parse(jsonObj()))
    }

    @Test
    fun `the official document plugins sort first inside their category and the rest by display name`() {
        val inProductivity = "productivity"
        val pdf = item("pdf@$official", listing = listing(category = inProductivity, displayName = "PDF"))
        val sheets = item("spreadsheets@$official", listing = listing(category = inProductivity))
        val alpha = item("alpha@mine", "alpha", "mine", listing = listing(category = inProductivity, displayName = "Alpha"))
        val zeta = item("zeta@mine", "zeta", "mine", listing = listing(category = inProductivity))
        // 外市场里同名的 pdf 不享有的文档插件的优先，按它自己的显示名排。
        val sameName = item("pdf@mine", "pdf", "mine", listing = listing(category = inProductivity))
        val sorted = sortPluginStoreEntries(listOf(zeta, sameName, alpha, pdf, sheets), null) { it }
        assertEquals(listOf("pdf@$official", "spreadsheets@$official", "alpha@mine", "pdf@mine", "zeta@mine"), sorted.map { it.id })
    }

    @Test
    fun `featured follows the official marketplace list by name`() {
        val a = item("a@$official", "a")
        val marketplaces = listOf(
            // 个人市场即使写了 featured 也不算。
            jsonObj("id" to "mine", "featured" to listOf("a")),
            jsonObj("id" to official, "featured" to listOf("missing", "a", "a")),
        )
        assertEquals(listOf("a@$official"), selectFeaturedItems(listOf(a), marketplaces).map { it.id })
        assertTrue(selectFeaturedItems(listOf(a), listOf(jsonObj("id" to official))).isEmpty())
        assertTrue(selectFeaturedItems(listOf(a), marketplaces.reversed()).isEmpty().not() && selectFeaturedItems(emptyList(), marketplaces).isEmpty())
    }

    @Test
    fun `personal items are grouped by marketplace with the most recently refreshed one first`() {
        val claude = PluginStore.CLAUDE_MARKETPLACE
        val marketplaces = listOf(
            jsonObj("id" to "old", "name" to "Old", "lastUpdated" to "2026-01-01T00:00:00.000Z"),
            jsonObj("id" to "fresh", "name" to "Fresh", "lastUpdated" to "2026-06-01T00:00:00.000Z"),
            jsonObj("id" to "never", "name" to "Never"),
            jsonObj("id" to claude, "name" to claude),
        )
        val groups = personalMarketplaceGroups(
            listOf(item("z@old", "z", "old"), item("a@old", "a", "old"), item("k@never", "k", "never"), item("c@$claude", "c", claude)),
            marketplaces, "Claude Code 插件",
        )
        // 最近刷新的排最前；都没刷新过的按显示名沉底。
        assertEquals(listOf("old", "claude-plugins-official", "never"), groups.map { it.marketplace })
        assertEquals(listOf("a@old", "z@old"), groups[0].items.map { it.id })
        assertEquals("Old", groups[0].title)
        assertEquals("Claude Code 插件", groups[1].title)
        assertEquals("Claude Code 插件", resolveMarketplaceDisplayName(claude, marketplaces, "Claude Code 插件"))
        assertEquals("unknown-id", resolveMarketplaceDisplayName("unknown-id", marketplaces, "Claude Code 插件"))

        // 市场源管理：两个官方源固定在前，其余按刷新时间倒序，没刷新过的沉底。
        val sorted = sortMarketplaceSources(marketplaces.reversed()).map { it.str("id") }
        assertEquals(listOf(claude, "fresh", "old", "never"), sorted)
        assertTrue(isRemovableMarketplace(jsonObj("id" to "mine")))
        assertFalse(isRemovableMarketplace(jsonObj("id" to official)))
        assertFalse(isRemovableMarketplace(jsonObj("id" to claude)))
    }

    @Test
    fun `the login region decides which regional plugins are shown`() {
        assertEquals(PluginLoginRegion.Unknown, resolvePluginLoginRegion(null, loading = true, readFailed = false))
        assertEquals(PluginLoginRegion.Unknown, resolvePluginLoginRegion("zai_cn", loading = false, readFailed = true))
        assertEquals(PluginLoginRegion.Global, resolvePluginLoginRegion("zai", loading = false, readFailed = false))
        assertEquals(PluginLoginRegion.CN, resolvePluginLoginRegion("zai_cn", loading = false, readFailed = false))
        assertEquals(PluginLoginRegion.CN, resolvePluginLoginRegion("bigmodel", loading = false, readFailed = false))
        assertEquals(PluginLoginRegion.None, resolvePluginLoginRegion(null, loading = false, readFailed = false))

        val cnOnly = item("cn@$official", listing = jsonObj("regions" to listOf("cn")))
        val plain = item("plain@$official")
        assertTrue(isPluginVisibleForLoginRegion(cnOnly, PluginLoginRegion.CN))
        assertFalse(isPluginVisibleForLoginRegion(cnOnly, PluginLoginRegion.Global))
        assertFalse(isPluginVisibleForLoginRegion(cnOnly, PluginLoginRegion.Unknown))
        assertTrue(isPluginVisibleForLoginRegion(cnOnly, PluginLoginRegion.None))
        assertTrue(isPluginVisibleForLoginRegion(plain, PluginLoginRegion.Unknown))
        assertTrue(isPluginVisibleForLoginRegion(cnOnly.copy(installed = true), PluginLoginRegion.Global))
    }

    @Test
    fun `the settings page splits plugins into installed and built in and leaves out the missing ones`() {
        val plugins = listOf(
            info("zeta@$official", source = "official"),
            info("pdf@$official", source = "official"),
            info("mine@market", marketplace = "market"),
            info("ghost@$official", source = "official", extra = jsonObj("packageStatus" to "missing")),
        )
        val builtInIds = selectBuiltInPlugins(plugins, emptyList()).mapNotNull { it.str("id") }.toSet()
        // 这里只看来源是不是 official；缺包的要到分组那一步才被剔掉。
        assertEquals(setOf("zeta@$official", "pdf@$official", "ghost@$official"), builtInIds)
        // 有已安装记录的官方插件算「已安装」（内置插件从不写这份记录）。
        assertTrue(selectBuiltInPlugins(plugins, listOf(jsonObj("id" to "pdf@$official"))).map { it.str("id") }.none { it == "pdf@$official" })
        val groups = partitionPluginsForSettings(plugins, builtInIds)
        assertEquals(listOf("mine@market"), groups.installed.map { it.str("id") })
        assertEquals(listOf("pdf@$official", "zeta@$official"), groups.builtIn.map { it.str("id") })
    }

    @Test
    fun `the settings search looks at every name the plugin goes by`() {
        val plugin = info("pdf@$official", extra = jsonObj("description" to "Create PDFs"))
        val item = item("pdf@$official", listing = jsonObj("displayName" to "PDF", "displayNameI18n" to jsonObj("zh-CN" to "PDF 文档"))).copy(info = plugin)
        assertEquals("PDF 文档" to "Create PDFs", managedPluginDisplay(plugin, item))
        assertEquals("Pdf" to "Create PDFs", managedPluginDisplay(plugin, null))
        assertEquals("Pdf" to "Create PDFs", managedPluginDisplay(plugin, item("other@$official")))
        assertTrue(filterPluginsByQuery(listOf(plugin), "", mapOf("pdf@$official" to item)).size == 1)
        assertTrue(filterPluginsByQuery(listOf(plugin), "文档", mapOf("pdf@$official" to item)).size == 1)
        assertTrue(filterPluginsByQuery(listOf(plugin), "create", mapOf("pdf@$official" to item)).size == 1)
        assertTrue(filterPluginsByQuery(listOf(plugin), "zcode-plugins", mapOf("pdf@$official" to item)).size == 1)
        assertTrue(filterPluginsByQuery(listOf(plugin), "nothing").isEmpty())
    }

    @Test
    fun `the store search matches id marketplace names description category and author`() {
        val item = item("a@$official", "a", listing = jsonObj("displayName" to "Alpha", "descriptionI18n" to jsonObj("zh-CN" to "甲工具"), "category" to "finance", "author" to "Z.ai"))
        for (query in listOf("a", "@zcode-plugins-official", "alpha", "甲", "finance", "z.ai")) assertTrue(query, storeItemMatches(item, query))
        assertFalse(storeItemMatches(item, "zzz"))
        assertEquals("甲工具", item.description)
    }

    @Test
    fun `component groups follow the detail order and skip the empty ones`() {
        val groups = componentGroups(
            listOf(
                jsonObj("kind" to "hook", "items" to emptyList<Any>()),
                jsonObj("kind" to "skill", "items" to listOf(jsonObj("name" to "pdf", "description" to "Create PDFs"))),
                jsonObj("kind" to "mcp", "items" to listOf(jsonObj("name" to "pdf-server"))),
            ),
        )
        assertEquals(listOf("mcp", "skill"), groups.map { it.kind })
        assertEquals(listOf("pdf-server" to null), groups[0].items)
        assertEquals(1, groups[1].count)
    }

    @Test
    fun `a config patch only carries the fields the user touched`() {
        val userConfig = jsonObj(
            "apiKey" to jsonObj("type" to "string", "sensitive" to true, "required" to true),
            "scale" to jsonObj("type" to "number", "default" to 2),
            "verbose" to jsonObj("type" to "boolean", "default" to false),
            "outDir" to jsonObj("type" to "directory"),
        )
        // 没碰任何字段：什么都不写，免得凭空造出一份项目覆盖。
        assertTrue(buildPluginConfigPatch(userConfig, emptyMap()).isEmpty)
        val patch = buildPluginConfigPatch(
            userConfig,
            mapOf(
                "apiKey" to JsonPrimitive(""), "scale" to JsonPrimitive("3"), "verbose" to JsonPrimitive(true),
                "outDir" to JsonNull, "unknown" to JsonPrimitive("x"),
            ),
        )
        // 密钥留空表示不改；数字转成数；null 是显式清除；不在配置项里的键不收。
        assertEquals(setOf("scale", "verbose"), patch.options.keys)
        assertEquals(3.0, (patch.options["scale"] as JsonPrimitive).doubleOrNull)
        assertEquals(true, (patch.options["verbose"] as JsonPrimitive).booleanOrNull)
        assertEquals(listOf("outDir"), patch.clearOptionKeys)
        // 数字填得不是数：丢弃。
        assertTrue(buildPluginConfigPatch(userConfig, mapOf("scale" to JsonPrimitive("soon"))).isEmpty)
        assertEquals(JsonPrimitive("k"), buildPluginConfigPatch(userConfig, mapOf("apiKey" to JsonPrimitive("k"))).options["apiKey"])
    }

    @Test
    fun `a config option shows the draft then the configured value then the default`() {
        val plugin = jsonObj("configuredOptions" to jsonObj("scale" to 3))
        assertEquals("3", pluginOptionValue(plugin, "scale", jsonObj("type" to "number", "default" to 2), null).content)
        assertEquals("2", pluginOptionValue(jsonObj(), "scale", jsonObj("type" to "number", "default" to 2), null).content)
        assertEquals("", pluginOptionValue(jsonObj(), "out", jsonObj("type" to "directory"), null).content)
        assertEquals("false", pluginOptionValue(jsonObj(), "flag", jsonObj("type" to "boolean"), null).content)
        assertEquals("", pluginOptionValue(plugin, "scale", jsonObj("type" to "number"), JsonNull).content)
        assertEquals("5", pluginOptionValue(plugin, "scale", jsonObj("type" to "number"), JsonPrimitive("5")).content)
    }

    @Test
    fun `try now prefills the plugin mention followed by the prompt`() {
        val item = item("pdf@$official", listing = jsonObj("displayName" to "PDF"))
        assertEquals("[@PDF](plugin://pdf@$official)", buildPluginStoreTryPrompt(item, ""))
        assertEquals("[@PDF](plugin://pdf@$official) Make one", buildPluginStoreTryPrompt(item, "  Make one "))
    }

    @Test
    fun `the info section lists what is there and links only https`() {
        val base = item("a@$official", listing = jsonObj("author" to "Z.ai", "category" to "productivity", "homepage" to "http://insecure.test", "privacyPolicy" to "https://x/privacy"))
        val rows = pluginInfoRows(base.copy(info = info("a@$official", extra = jsonObj("version" to "0.2.0"))), null)
        assertEquals(listOf(Zh.SETTINGS_PLUGINS_STORE_INFO_DEVELOPER, Zh.SETTINGS_PLUGINS_STORE_INFO_CATEGORY, Zh.SETTINGS_PLUGINS_STORE_INFO_VERSION, Zh.SETTINGS_PLUGINS_STORE_INFO_PRIVACY_POLICY), rows.map { it.label })
        assertEquals("0.2.0", rows[2].value)
        assertTrue(rows[3].url)
        // 网站回退到运行时信息里的，但只放行 https；分类不认识时原样显示。
        val https = pluginInfoRows(base.copy(info = info("a@$official", extra = jsonObj("homepage" to "https://x"))), jsonObj("version" to "1.0.0"))
        assertEquals(Zh.SETTINGS_PLUGINS_STORE_INFO_WEBSITE, https[3].label)
        assertTrue(pluginInfoRows(item("a@$official"), null).isEmpty())
        assertEquals("游戏/3D", pluginInfoRows(item("a@$official", listing = jsonObj("category" to "游戏/3D")), null).single().value)
    }

    @Test
    fun `the extension notice keeps unknown grants and folds the session tiers`() {
        val item = item(
            "a@$official",
            listing = jsonObj("extensionSummary" to jsonObj("engines" to jsonObj("zcode" to "^1.4.0"), "grants" to listOf("sessions.read", "sessions.write", "notifications", "future.grant"))),
        )
        val notice = pluginExtensionNotice(item)!!
        assertEquals(listOf(Zh.EXTENSIONS_GRANTS_TIER_SESSIONS_WRITE, Zh.EXTENSIONS_GRANTS_TIER_NOTIFICATIONS, "future.grant"), notice.grants)
        assertFalse(notice.fullAccess)
        assertTrue(pluginExtensionNotice(item.copy(listing = jsonObj("extensionSummary" to jsonObj("grants" to listOf("sessions.fullAccess", "sessions.read")))))!!.fullAccess)
        // 已安装的显示「权限」区，不显示这一区；没有扩展摘要的也没有。
        assertNull(pluginExtensionNotice(item.copy(installed = true)))
        assertNull(pluginExtensionNotice(item("b@$official")))
        assertEquals(listOf("sessions.fullAccess"), normalizeExtensionGrants(listOf("sessions.read", "sessions.fullAccess", "sessions.fullAccess")))
        // 按 read、write、fullAccess、notifications 的固定顺序输出。
        assertEquals(listOf("sessions.read", "notifications"), normalizeExtensionGrants(listOf("notifications", "sessions.read")))
    }

    @Test
    fun `localized example prompts prefer chinese then the same language then the base list`() {
        assertEquals(listOf("给记账 App 设计"), localizedList(jsonObj("examplePrompts" to listOf("Design one"), "examplePromptsI18n" to jsonObj("zh-CN" to listOf("给记账 App 设计"))), "examplePrompts", "examplePromptsI18n"))
        assertEquals(listOf("甲"), localizedList(jsonObj("examplePrompts" to listOf("Design one"), "examplePromptsI18n" to jsonObj("zh-TW" to listOf("甲"))), "examplePrompts", "examplePromptsI18n"))
        assertEquals(listOf("Design one"), localizedList(jsonObj("examplePrompts" to listOf("Design one"), "examplePromptsI18n" to jsonObj("en-US" to listOf("One"))), "examplePrompts", "examplePromptsI18n"))
        assertTrue(localizedList(null, "examplePrompts", "examplePromptsI18n").isEmpty())
    }

    @Test
    fun `the catalog auto refresh waits ten minutes since the later of the last success and the last attempt`() {
        val window = PluginStore.MARKETPLACE_AUTO_REFRESH_MS
        val now = 1_000_000_000_000L
        assertTrue(PluginStore.shouldAutoRefreshMarketplace(null, 0L, now))
        assertFalse(PluginStore.shouldAutoRefreshMarketplace(now - 1, 0L, now))
        assertFalse(PluginStore.shouldAutoRefreshMarketplace(null, now - 1, now))
        assertTrue(PluginStore.shouldAutoRefreshMarketplace(now - window, 0L, now))
        // 上次成功很久了，但刚刚（失败地）试过：不重试。
        assertFalse(PluginStore.shouldAutoRefreshMarketplace(now - 10 * window, now - 1000, now))
        assertEquals("marketplace:update:all", PluginStore.marketplaceOperationKey(null))
        assertEquals("marketplace:update:zcode-plugins-official", PluginStore.marketplaceOperationKey("zcode-plugins-official"))
        assertEquals(0L, PluginStore.parseTime("1970-01-01T00:00:00.000Z"))
        assertNull(PluginStore.parseTime("yesterday"))
    }

    @Test
    fun `a workspace plugin waits for trust and update all skips the ones already being updated`() {
        val pending = item("a@$official").copy(info = info("a@$official", extra = jsonObj("workspaceTrust" to jsonObj("state" to "pending"))))
        assertTrue(isWorkspaceTrustPending(pending))
        assertFalse(isWorkspaceTrustPending(pending.copy(info = info("a@$official"))))
        assertFalse(isWorkspaceTrustPending(item("b@$official")))

        val installed = listOf(jsonObj("id" to "a", "updateStatus" to "update-available"), jsonObj("id" to "b", "updateStatus" to "none"))
        assertTrue(needsPluginUpdate(installed, emptySet(), "a"))
        assertFalse(needsPluginUpdate(installed, setOf("update:a"), "a"))
        assertFalse(needsPluginUpdate(installed, emptySet(), "b"))
        assertFalse(needsPluginUpdate(installed, emptySet(), "missing"))
    }

    @Test
    fun `try now builds the same plugin mention as the composer picker and create plugin only trusts the official creator`() {
        val item = item("pdf@$official", listing = listing(displayName = "PDF"))
        val mention = pluginTryMention(item)
        assertEquals("plugin:pdf@$official", mention.id)
        assertEquals(MentionCategory.Plugins, mention.category)
        assertEquals("PDF", mention.label)
        assertEquals("[@PDF](plugin://pdf@$official)", mention.markdown)
        assertEquals("pdf@$official", mention.data?.pluginId)

        val officialCreator = jsonObj("name" to "plugin-creator", "pluginId" to "plugin-creator@$official", "scope" to "plugin", "enabled" to true, "path" to "/p/SKILL.md")
        assertEquals(officialCreator, pluginCreatorSkill(listOf(officialCreator)))
        // 别的来源里同名的、停用的、没有路径的都不算。
        assertNull(pluginCreatorSkill(listOf(jsonObj("name" to "plugin-creator", "pluginId" to "plugin-creator@mine", "scope" to "plugin", "enabled" to true, "path" to "/p"))))
        assertNull(pluginCreatorSkill(listOf(jsonObj("name" to "plugin-creator", "pluginId" to "plugin-creator@$official", "scope" to "plugin", "enabled" to false, "path" to "/p"))))
        assertNull(pluginCreatorSkill(listOf(jsonObj("name" to "plugin-creator", "pluginId" to "plugin-creator@$official", "scope" to "plugin", "enabled" to true))))
        assertNull(pluginCreatorSkill(emptyList()))
    }

    @Test
    fun `plugin warnings are the warning diagnostics that belong to this plugin`() {
        val diagnostics = listOf(
            jsonObj("pluginId" to "a", "severity" to "warning", "message" to "w1"),
            jsonObj("pluginId" to "a", "severity" to "error", "message" to "e1"),
            jsonObj("pluginId" to "b", "severity" to "warning", "message" to "w2"),
        )
        assertEquals(listOf("w1"), pluginWarningsFor(diagnostics, "a").map { it.str("message") })
        assertTrue(pluginWarningsFor(diagnostics, null).isEmpty())
        assertEquals(Zh.SETTINGS_PLUGINS_DETAIL_VERSION_CHANGED, updateBannerText(item("a").copy(installed = true, installedMeta = jsonObj("updateStatus" to "version-changed"))))
        assertEquals(Zh.SETTINGS_PLUGINS_DETAIL_UPDATE_AVAILABLE.replace("{version}", "1.1.0"), updateBannerText(item("a").copy(installed = true, installedMeta = jsonObj("updateStatus" to "update-available", "latestVersion" to "1.1.0"))))
        assertNull(updateBannerText(item("a").copy(installed = true, installedMeta = jsonObj("updateStatus" to "none"))))
    }
}
