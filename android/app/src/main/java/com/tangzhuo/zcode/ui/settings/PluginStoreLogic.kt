package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.composer.MentionCategory
import com.tangzhuo.zcode.ui.composer.MentionData
import com.tangzhuo.zcode.ui.composer.MentionItem
import com.tangzhuo.zcode.ui.composer.MentionMarkdown
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.text.Collator
import java.util.Locale

/**
 * 插件页和插件市场页的纯逻辑（上游 `settings/pluginStoreListing.ts`、`pluginCapabilityProjection.ts`、`pluginConfigPatch.ts`、
 * `pluginStoreOrdering.ts`、`officialMarketplaceAutoRefresh.ts`、`pluginManagedResourceGroups.ts`）。
 * 市场里铺开的列表完全是前端的投影：把插件总览里的目录条目、运行时的插件信息和已安装记录按 ID 并成一份。
 */

/** 商店里的一个条目（上游 `StorePluginItem`）。 */
data class StorePluginItem(
    val id: String,
    val name: String,
    val marketplace: String,
    val installed: Boolean,
    /** 被卸掉的内置插件：安装按钮走「恢复」。 */
    val restorable: Boolean,
    /** 已安装，但它的市场源已经没了：还能用、能管，但不能更新。 */
    val orphaned: Boolean,
    /** 市场目录里这一条（显示名、描述、图标、分类、示例提示词……）。 */
    val listing: JsonObject?,
    /** 目录条目本身。 */
    val summary: JsonObject?,
    /** 运行时的插件信息（已发现的已安装插件才有）：启用态、组件、配置项。 */
    val info: JsonObject?,
    /** 已安装记录（更新状态、安装时间）。 */
    val installedMeta: JsonObject?,
) {
    /** 显示名：只认目录里和完整 ID 对得上的那一条，没有就把标识写成名字。 */
    val displayName: String get() = listing?.let { localizedText(it.sub("displayNameI18n"), it.str("displayName")) } ?: canonicalPluginName(name)

    /** 描述：目录条目的、运行时的、已安装记录的，取第一个有的；多语言字段取中文。 */
    val description: String? get() = localizedText(listing?.sub("descriptionI18n"), summary?.str("description") ?: info?.str("description") ?: installedMeta?.str("description"))
}

/** 商店里没有它就不能装：目录最新版带扩展（常驻代码），而这个版本的 ZCode 跑不了它。 */
fun isStoreItemInstallBlocked(item: StorePluginItem): Boolean = !item.installed && !item.restorable && isExtensionIncompatible(item.listing)

/** 这个 App 的插件 API 版本（上游 `EXTENSION_API_VERSION`）。 */
const val EXTENSION_API_VERSION = "1.4.0"

private val ENGINE_RANGE_PATTERN = Regex("""^(\^)?(\d+)\.(\d+)\.(\d+)$""")

/** 扩展要求的插件 API 版本和本机兼不兼容（上游 `isExtensionEngineCompatible`）。只认 `^x.y.z` 和精确版本两种写法。 */
fun isExtensionEngineCompatible(range: String, hostVersion: String = EXTENSION_API_VERSION): Boolean {
    // 第 1 组是可选的 ^，第 2–4 组才是主版本、次版本、修订号。
    fun parse(value: String): List<Int>? = ENGINE_RANGE_PATTERN.find(value.trim())?.let { match -> listOf(match.groupValues[2], match.groupValues[3], match.groupValues[4]).map(String::toInt) }
    val required = parse(range) ?: return false
    val host = parse(hostVersion) ?: return false
    fun compare(a: List<Int>, b: List<Int>): Int = (a[0] - b[0]).takeIf { it != 0 } ?: (a[1] - b[1]).takeIf { it != 0 } ?: (a[2] - b[2])
    val caret = range.trim().startsWith("^")
    if (!caret) return compare(required, host) == 0
    if (required[0] != host[0]) return false
    // ^0.y.z 按 semver 只匹配同一 0.y。
    if (required[0] == 0 && required[1] != host[1]) return false
    return compare(host, required) >= 0
}

/** 目录里的这一版带扩展，而本机跑不了它。没有扩展摘要（不带扩展）时不挡，装上后由扩展进程去判。 */
fun isExtensionIncompatible(listing: JsonObject?): Boolean {
    val range = listing?.pathStr("extensionSummary", "engines", "zcode") ?: return false
    return !isExtensionEngineCompatible(range)
}

/** 已安装记录说有更新（`update-available` 或 `version-changed`），且最新版兼容。CLI 只按版本号报更新，目录最新版不兼容时本机不提示。 */
fun hasInstallableUpdate(meta: JsonObject?): Boolean {
    val status = meta?.str("updateStatus")
    return (status == "update-available" || status == "version-changed") && !isExtensionIncompatible(meta.sub("listing"))
}

/** 能不能就地更新：不是孤立安装，且有能装的更新。 */
fun canUpdatePlugin(item: StorePluginItem?): Boolean = item != null && !item.orphaned && hasInstallableUpdate(item.installedMeta)

/** 项目目录里声明的插件还没被本机用户信任：智能体强制停用它，开关锁着，只能先「信任」。 */
fun isWorkspaceTrustPending(item: StorePluginItem): Boolean = item.info?.pathStr("workspaceTrust", "state") == "pending"

/** 已退出市场的旧版会话恢复入口（上游 `isPluginStoreVisible`）。 */
const val RETIRED_STORE_PLUGIN_ID = "restore-legacy-sessions@zcode-plugins-official"

fun isPluginStoreVisible(pluginId: String): Boolean = pluginId != RETIRED_STORE_PLUGIN_ID

/** 只有 ZCode 官方市场的条目算「公开」分段（上游 `isPublicStoreMarketplaceId`）。 */
fun isPublicStoreMarketplaceId(id: String): Boolean = id == PluginStore.OFFICIAL_MARKETPLACE

/**
 * 把插件总览并成商店条目（上游 `buildStoreItems`）。条目来自三处，按先后合并：
 * 目录里的 → 可恢复的内置 → 只在运行时发现的（目录里没有的）。缺包的（`packageStatus = missing`）不进商店。
 * [overview] 为 null 表示总览没读到：这时来源是未知的，不能把插件判成「市场来源已缺失」。
 */
fun buildStoreItems(plugins: List<JsonObject>, overview: JsonObject?): List<StorePluginItem> {
    val infoById = plugins.associateBy { it.str("id").orEmpty() }
    val metaById = overview?.objects("installedPlugins").orEmpty().associateBy { it.str("id").orEmpty() }
    val marketplaceIds = overview?.objects("marketplaces").orEmpty().mapNotNull { it.str("id") }.toSet()
    val items = LinkedHashMap<String, StorePluginItem>()

    for (summary in overview?.objects("availablePlugins").orEmpty()) {
        val id = summary.str("id").orEmpty()
        val info = infoById[id]
        items[id] = StorePluginItem(
            id = id,
            name = summary.str("name").orEmpty(),
            marketplace = summary.str("marketplace").orEmpty(),
            installed = if (info?.str("packageStatus") == "missing") false else summary.bool("installed") == true || info != null,
            restorable = false,
            orphaned = false,
            listing = summary.sub("listing"),
            summary = summary,
            info = info,
            installedMeta = metaById[id],
        )
    }
    for (summary in overview?.objects("restorableBuiltins").orEmpty()) {
        val id = summary.str("id").orEmpty()
        val existing = items[id]
        if (existing != null) {
            // 目录里已经有它（内置插件卸掉后同时留在完整目录和「可恢复」两处）：只有它不归用户所有时才改成「可恢复」。
            if (existing.installed || existing.installedMeta != null || existing.info != null) continue
            items[id] = existing.copy(installed = false, restorable = true, listing = existing.listing ?: summary.sub("listing"), summary = existing.summary ?: summary)
            continue
        }
        items[id] = StorePluginItem(id, summary.str("name").orEmpty(), summary.str("marketplace").orEmpty(), installed = false, restorable = true, orphaned = false, listing = summary.sub("listing"), summary = summary, info = null, installedMeta = null)
    }
    for (info in plugins) {
        val id = info.str("id").orEmpty()
        if (items.containsKey(id) || info.str("packageStatus") == "missing") continue
        items[id] = StorePluginItem(
            id = id,
            name = info.str("name").orEmpty(),
            marketplace = info.str("marketplace").orEmpty(),
            installed = true,
            restorable = false,
            // 只有从市场装的、目录又确认没有它的来源时才算孤立；内置的和内联的不能由「目录里没有」推出来。
            orphaned = overview != null && info.str("source") == "cache" && info.str("marketplace") !in marketplaceIds,
            listing = null,
            summary = null,
            info = info,
            installedMeta = metaById[id],
        )
    }
    return items.values.toList()
}

enum class PluginStoreSegment { Public, Community, Personal }

/** 条目属于哪个分段：官方市场里发布者是社区的进「社区」，其余进「公开」；别的市场源都算「个人」。 */
fun pluginStoreSegment(item: StorePluginItem): PluginStoreSegment = when {
    !isPublicStoreMarketplaceId(item.marketplace) -> PluginStoreSegment.Personal
    item.listing?.str("publisherType") == "community" -> PluginStoreSegment.Community
    else -> PluginStoreSegment.Public
}

/** 带界面的插件（「应用插件」专区）。已安装的看运行时信息，没装的看目录宣传的组件类型。 */
fun isUiPluginItem(item: StorePluginItem): Boolean {
    if (item.info != null) return item.info.objects("uiSurfaces").isNotEmpty()
    val types = item.installedMeta?.strings("componentTypes") ?: item.summary?.strings("componentTypes")
    return types != null && "ui" in types
}

/** 商店里搜索：标识、ID、市场、显示名、描述、分类、作者都能搜到（拼音没做）。 */
fun storeItemMatches(item: StorePluginItem, query: String): Boolean =
    matchesResourceQuery(
        query,
        item.name, item.id, item.marketplace, item.displayName, item.description,
        item.listing?.str("category"), item.listing?.str("author"),
    )

// ── 分段、分类、Featured ───────────────────────────────────────────────────

/** 分类归并只影响展示：`guides` 并进「实用工具」。 */
fun resolvePluginStoreCategory(category: String?): String? = category?.trim()?.let { if (it == "guides") "utilities" else it }?.ifEmpty { null }

/** 没有分类的条目归到这里，排在最后。 */
const val FALLBACK_PLUGIN_STORE_CATEGORY = "other"

/** 已知分类的默认先后。 */
val PLUGIN_STORE_CATEGORY_ORDER = listOf("productivity", "developer-tools", "utilities", "finance", "legal", "template")

/** 已知分类的中文名（词条 `settings.plugins.store.category.*`）；不认识的分类原样显示。 */
fun pluginStoreCategoryLabel(category: String): String = when (category) {
    "developer-tools" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_DEVELOPER_TOOLS
    "productivity" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_PRODUCTIVITY
    "utilities" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_UTILITIES
    "legal" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_LEGAL
    "template" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_TEMPLATE
    "finance" -> Zh.SETTINGS_PLUGINS_STORE_CATEGORY_FINANCE
    else -> category
}

/** 官方市场里排序靠前的分类和插件（官方接口下发的展示配置，按编程 / 办公两种模式各一份；这里只用编程的）。 */
data class PluginStoreModeOrder(val categoryOrder: List<String> = emptyList(), val pluginOrder: Map<String, List<String>> = emptyMap()) {
    companion object {
        fun parse(json: JsonObject?): PluginStoreModeOrder? = json?.let {
            PluginStoreModeOrder(
                categoryOrder = it.strings("categoryOrder").map(String::trim).filter(String::isNotEmpty).distinct(),
                pluginOrder = it.sub("pluginOrder")?.mapValues { (_, value) -> ((value as? JsonArray)?.mapNotNull { element -> (element as? JsonPrimitive)?.content?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()).distinct() }.orEmpty(),
            )
        }
    }
}

private fun ranks(order: List<String>): Map<String, Int> = order.withIndex().associate { (index, key) -> key to index }

private fun compareRanks(order: Map<String, Int>?, left: String, right: String): Int {
    if (order == null) return 0
    return (order[left] ?: order.size) - (order[right] ?: order.size)
}

private fun compareCategories(left: String, right: String): Int {
    if (left == right) return 0
    if (left == FALLBACK_PLUGIN_STORE_CATEGORY) return 1
    if (right == FALLBACK_PLUGIN_STORE_CATEGORY) return -1
    val a = PLUGIN_STORE_CATEGORY_ORDER.indexOf(left)
    val b = PLUGIN_STORE_CATEGORY_ORDER.indexOf(right)
    if (a != -1 && b != -1) return a - b
    if (a != -1) return -1
    if (b != -1) return 1
    return if (left < right) -1 else 1
}

/** 官方的四个文档插件排在各自分类的最前面。 */
private val DOCUMENT_PLUGIN_RANKS = ranks(listOf("pdf", "presentations", "spreadsheets", "documents").map { "$it@${PluginStore.OFFICIAL_MARKETPLACE}" })

private fun compareDocumentPluginPriority(leftId: String, rightId: String): Int = compareRanks(DOCUMENT_PLUGIN_RANKS, leftId, rightId)

/** 像上游的 `a || b || c` 那样把几个比较依次试下去：前一个分出胜负（不是 0）就不看后面的。 */
private infix fun Int.orElse(next: () -> Int): Int = if (this != 0) this else next()

/** 中文按读音排（上游是 `localeCompare`）。 */
private val displayCollator: Collator = Collator.getInstance(Locale.SIMPLIFIED_CHINESE)

/** 两个条目按显示名排。 */
fun compareByDisplayName(left: StorePluginItem, right: StorePluginItem): Int = displayCollator.compare(left.displayName, right.displayName)

/**
 * 纯展示排序（上游 `sortPluginStoreEntries`）：官方配置里的分类顺序优先，其余分类按默认顺序（「其他」最后），
 * 类内官方配置的插件顺序优先，再是文档插件，最后按显示名。
 */
fun <T> sortPluginStoreEntries(items: List<T>, order: PluginStoreModeOrder?, project: (T) -> StorePluginItem): List<T> {
    val categoryRanks = order?.let { ranks(it.categoryOrder) }
    val pluginRanks = order?.let { it.pluginOrder.mapValues { (_, ids) -> ranks(ids) } }
    return items.mapIndexed { index, item ->
        val entry = project(item)
        SortKey(item, entry, index, resolvePluginStoreCategory(entry.listing?.str("category")) ?: FALLBACK_PLUGIN_STORE_CATEGORY)
    }.sortedWith { left, right ->
        compareRanks(categoryRanks, left.category, right.category) orElse { compareCategories(left.category, right.category) } orElse {
            compareRanks(pluginRanks?.get(left.category), left.entry.id, right.entry.id)
        } orElse { compareDocumentPluginPriority(left.entry.id, right.entry.id) } orElse { compareByDisplayName(left.entry, right.entry) } orElse { left.index - right.index }
    }.map { it.item }
}

/** 排序时用的一行：原来的条目、它的目录信息、原来的位置、归并后的分类。 */
private class SortKey<T>(val item: T, val entry: StorePluginItem, val index: Int, val category: String)

class StoreCategoryGroup(val category: String, val items: List<StorePluginItem>)

/** 公开分段按分类分组；分组之间的先后就是 [sortPluginStoreEntries] 排出来的先后。 */
fun groupItemsByCategory(items: List<StorePluginItem>, order: PluginStoreModeOrder?): List<StoreCategoryGroup> =
    sortPluginStoreEntries(items, order) { it }.groupBy { resolvePluginStoreCategory(it.listing?.str("category")) ?: FALLBACK_PLUGIN_STORE_CATEGORY }
        .map { (category, group) -> StoreCategoryGroup(category, group) }

/** Featured：官方市场源里 `featured` 名单上的条目，按名单的先后；按名字找，同名只取第一个。名单里没有就为空。 */
fun selectFeaturedItems(publicItems: List<StorePluginItem>, marketplaces: List<JsonObject>): List<StorePluginItem> {
    val byName = publicItems.associateByTo(LinkedHashMap()) { it.name }
    val seen = mutableSetOf<String>()
    return marketplaces.filter { isPublicStoreMarketplaceId(it.str("id").orEmpty()) }
        .flatMap { it.strings("featured") }
        .mapNotNull(byName::get)
        .filter { seen.add(it.id) }
}

/** 市场源在界面上显示的名字：Claude 官方市场有专门的名字，其余用登记时的名字，没有就用 ID。 */
fun resolveMarketplaceDisplayName(marketplaceId: String, marketplaces: List<JsonObject>, claudeCodePluginsLabel: String): String =
    if (marketplaceId == PluginStore.CLAUDE_MARKETPLACE) claudeCodePluginsLabel else marketplaces.firstOrNull { it.str("id") == marketplaceId }?.str("name") ?: marketplaceId

class PersonalMarketplaceGroup(val marketplace: String, val title: String, val items: List<StorePluginItem>)

/**
 * 个人分段按市场源分组，最近刷新的市场排最前（上游 `sortPersonalMarketplaceGroups`）；组内按显示名。
 * ISO 时间串的字典序就是时间序，没有刷新时间的沉底。
 */
fun personalMarketplaceGroups(personalItems: List<StorePluginItem>, marketplaces: List<JsonObject>, claudeCodePluginsLabel: String): List<PersonalMarketplaceGroup> {
    val lastUpdatedById = marketplaces.mapNotNull { m -> m.str("id")?.let { it to (m.str("lastUpdated") ?: "") } }.toMap()
    return personalItems.groupBy { it.marketplace }
        .map { (marketplace, items) ->
            PersonalMarketplaceGroup(marketplace, resolveMarketplaceDisplayName(marketplace, marketplaces, claudeCodePluginsLabel), items.sortedWith(::compareByDisplayName))
        }
        .sortedWith { left, right ->
            val byTime = (lastUpdatedById[right.marketplace] ?: "").compareTo(lastUpdatedById[left.marketplace] ?: "")
            if (byTime != 0) byTime else displayCollator.compare(left.title, right.title)
        }
}

/** 市场源管理的排序：两个官方源固定在最前（ZCode 的、Claude 的），其余按最近刷新时间倒序，没刷新过的沉底，再按名字。 */
fun sortMarketplaceSources(marketplaces: List<JsonObject>): List<JsonObject> {
    val officialRank = ranks(listOf(PluginStore.OFFICIAL_MARKETPLACE, PluginStore.CLAUDE_MARKETPLACE))
    return marketplaces.sortedWith { left, right ->
        val leftRank = officialRank[left.str("id").orEmpty()]
        val rightRank = officialRank[right.str("id").orEmpty()]
        if (leftRank != null || rightRank != null) {
            if (leftRank == null) return@sortedWith 1
            if (rightRank == null) return@sortedWith -1
            return@sortedWith leftRank - rightRank
        }
        val leftAt = left.str("lastUpdated") ?: ""
        val rightAt = right.str("lastUpdated") ?: ""
        if (leftAt != rightAt) return@sortedWith rightAt.compareTo(leftAt)
        val byName = displayCollator.compare(left.str("name").orEmpty(), right.str("name").orEmpty())
        if (byName != 0) byName else left.str("id").orEmpty().compareTo(right.str("id").orEmpty())
    }
}

/** 官方市场不可移除：移了启动时又会被补种，只会造成「删了又回来」的困惑。 */
fun isRemovableMarketplace(marketplace: JsonObject): Boolean = marketplace.str("id") !in setOf(PluginStore.OFFICIAL_MARKETPLACE, PluginStore.CLAUDE_MARKETPLACE)

// ── 登录区域 ───────────────────────────────────────────────────────────────

enum class PluginLoginRegion { CN, Global, None, Unknown }

/**
 * 商店按登录区域定向（上游 `resolvePluginLoginRegion`）：`zai` 是海外入口，`zai_cn`（旧渠道 `bigmodel` 也算）是国内入口。
 * 登录态还没读到时是 [PluginLoginRegion.Unknown]——不能当成「没登录」，否则首屏会把定向插件闪出来。
 */
fun resolvePluginLoginRegion(activeProvider: String?, loading: Boolean, readFailed: Boolean): PluginLoginRegion = when {
    loading || readFailed -> PluginLoginRegion.Unknown
    activeProvider == "zai" -> PluginLoginRegion.Global
    activeProvider == "zai_cn" || activeProvider == "bigmodel" -> PluginLoginRegion.CN
    else -> PluginLoginRegion.None
}

/**
 * 商店浏览列表里显不显示这个条目：已安装的始终显示（不然装了的插件会从商店里消失）；条目没声明 `regions` 的都显示；
 * 没登录时不筛选；区域未知时不能断定它属于本区域，先藏起带 `regions` 的。
 */
fun isPluginVisibleForLoginRegion(item: StorePluginItem, region: PluginLoginRegion): Boolean {
    if (item.installed || item.info != null) return true
    val regions = item.listing?.strings("regions") ?: emptyList()
    if (regions.isEmpty() || region == PluginLoginRegion.None) return true
    return region != PluginLoginRegion.Unknown && region.name.lowercase(Locale.ROOT) in regions
}

// ── 设置里的插件页 ─────────────────────────────────────────────────────────

/** 内置插件：来源是 official、又没有已安装记录的（内置插件从不写 installed_plugins.json）。 */
fun selectBuiltInPlugins(plugins: List<JsonObject>, installedPlugins: List<JsonObject>): List<JsonObject> {
    val installedIds = installedPlugins.mapNotNullTo(mutableSetOf()) { it.str("id") }
    return plugins.filter { it.str("source") == "official" && it.str("id") !in installedIds }
}

class PluginSettingsGroups(val installed: List<JsonObject>, val builtIn: List<JsonObject>)

/**
 * 设置页的两组：「已安装」是其余的，「内置」是 [builtInPluginIds] 里的（按文档插件优先排）。
 * 缺包的（`packageStatus = missing`）哪组都不进，免得出现「在已安装分组里却是没安装的状态」。
 */
fun partitionPluginsForSettings(plugins: List<JsonObject>, builtInPluginIds: Set<String>): PluginSettingsGroups {
    val materialized = plugins.filter { it.str("packageStatus") != "missing" }
    return PluginSettingsGroups(
        installed = materialized.filter { it.str("id") !in builtInPluginIds },
        builtIn = materialized.filter { it.str("id") in builtInPluginIds }.sortedWith { left, right -> compareDocumentPluginPriority(left.str("id").orEmpty(), right.str("id").orEmpty()) },
    )
}

/** 管理列表里一个插件的显示名和描述：目录里有它的条目就用目录的（中文），没有就把标识写成名字、用运行时信息里的描述。 */
fun managedPluginDisplay(plugin: JsonObject, item: StorePluginItem?): Pair<String, String?> =
    if (item != null && item.id == plugin.str("id")) item.displayName to item.description
    else canonicalPluginName(plugin.str("name").orEmpty()) to plugin.str("description")

/** 设置页的搜索：标识、ID、市场、显示名、描述，外加目录里各种语言的名字。 */
fun filterPluginsByQuery(plugins: List<JsonObject>, query: String, itemsById: Map<String, StorePluginItem> = emptyMap()): List<JsonObject> {
    if (query.isBlank()) return plugins
    return plugins.filter { plugin ->
        val item = itemsById[plugin.str("id").orEmpty()]
        val (name, description) = managedPluginDisplay(plugin, item)
        matchesResourceQuery(query, plugin.str("name"), plugin.str("id"), plugin.str("marketplace"), name, description) ||
            matchesResourceQuery(query, plugin.str("name"), item?.listing?.str("displayName"), *item?.listing?.sub("displayNameI18n")?.values?.mapNotNull { (it as? JsonPrimitive)?.content }?.toTypedArray().orEmpty())
    }
}

// ── 详情 ───────────────────────────────────────────────────────────────────

/** 详情里组件分区的先后：MCP 服务器 → 技能 → 命令 → 子智能体 → Hooks。 */
val DETAIL_SECTION_ORDER = listOf("mcp", "skill", "command", "agent", "hook")

/** 一组同类组件：类型、数量、每一项的名字和描述。 */
class PluginComponentGroup(val kind: String, val count: Int, val items: List<Pair<String, String?>>)

/** 把「组件」那份数据（`[{ kind, items: [{ name, description? }] }]`）并成按类型分的组，空的类型不要，按 [DETAIL_SECTION_ORDER] 排。 */
fun componentGroups(components: List<JsonObject>): List<PluginComponentGroup> {
    val byKind = components.filter { it.objects("items").isNotEmpty() }.associate { group ->
        val items = group.objects("items")
        group.str("kind").orEmpty() to PluginComponentGroup(group.str("kind").orEmpty(), items.size, items.map { it.str("name").orEmpty() to it.str("description") })
    }
    return DETAIL_SECTION_ORDER.mapNotNull(byKind::get)
}

// ── 配置 ───────────────────────────────────────────────────────────────────

/** 一次配置保存要写的东西：[options] 是改了的键的值，[clearOptionKeys] 是要清掉、恢复继承的键。 */
class PluginConfigPatch(val options: JsonObject, val clearOptionKeys: List<String>) {
    val isEmpty: Boolean get() = options.isEmpty() && clearOptionKeys.isEmpty()
}

/**
 * 构造配置保存的补丁（上游 `buildPluginConfigPatch`）。`configuredOptions` 是当前作用域生效的值，不能整份写回，
 * 否则在项目页只改一个字段，也会把用户级 / 默认的其它字段固化成项目覆盖。只收这次产生了草稿（[drafts] 里有这个键）的字段。
 * 草稿是 `null` 表示显式清除；密钥类的空字符串表示「不改」；数字类型的不是有限数就丢弃。
 */
fun buildPluginConfigPatch(userConfig: JsonObject, drafts: Map<String, JsonElement>): PluginConfigPatch {
    val options = LinkedHashMap<String, JsonElement>()
    val clear = mutableListOf<String>()
    for ((key, element) in userConfig) {
        val option = element as? JsonObject ?: continue
        val draft = drafts[key] ?: continue
        if (draft is JsonNull) {
            clear += key
            continue
        }
        if (option.bool("sensitive") == true && draft is JsonPrimitive && draft.isString && draft.content.isEmpty()) continue
        if (option.str("type") == "number") {
            val numeric = (draft as? JsonPrimitive)?.content?.toDoubleOrNull()
            if (numeric != null && numeric.isFinite()) options[key] = JsonPrimitive(numeric)
            continue
        }
        options[key] = draft
    }
    return PluginConfigPatch(JsonObject(options), clear)
}

// ── 立即试用 ───────────────────────────────────────────────────────────────

/**
 * 「立即试用」预填进新任务输入框的那段话（上游 `buildPluginStoreTryPrompt`）：先是插件提及的书面形式，
 * 后面跟着示例提示词（没有就只有提及）。不自动发送。
 */
fun buildPluginStoreTryPrompt(item: StorePluginItem, prompt: String): String {
    val mention = MentionMarkdown.plugin(item.displayName, item.id)
    val normalized = prompt.trim()
    return if (normalized.isEmpty()) mention else "$mention $normalized"
}

/** 一行信息（开发者、类别、版本）或一个外链（网站、隐私政策、服务条款）。 */
class PluginInfoRow(val label: String, val value: String, val url: Boolean = false)

/** 详情页信息区：目录优先，运行时信息和 describe 的元数据回退；哪一项没有值就不列。外链只放行 https。 */
fun pluginInfoRows(item: StorePluginItem, describeMetadata: JsonObject?): List<PluginInfoRow> {
    val listing = item.listing
    val rows = mutableListOf<PluginInfoRow>()
    (listing?.str("author") ?: item.info?.str("author") ?: describeMetadata?.str("author"))?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_DEVELOPER, it) }
    resolvePluginStoreCategory(listing?.str("category"))?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_CATEGORY, pluginStoreCategoryLabel(it)) }
    (item.info?.str("version") ?: item.installedMeta?.str("version") ?: item.summary?.str("version") ?: describeMetadata?.str("version"))
        ?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_VERSION, it) }
    fun https(vararg candidates: String?) = candidates.firstOrNull { it != null && it.startsWith("https://") }
    https(listing?.str("homepage"), item.info?.str("homepage"), describeMetadata?.str("homepage"))?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_WEBSITE, it, url = true) }
    https(listing?.str("privacyPolicy"))?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_PRIVACY_POLICY, it, url = true) }
    https(listing?.str("termsOfService"))?.let { rows += PluginInfoRow(Zh.SETTINGS_PLUGINS_STORE_INFO_TERMS_OF_SERVICE, it, url = true) }
    return rows
}

/** 多语言的字符串列表（示例提示词）：界面语言的、同语言的、默认的，取第一个非空的。 */
fun localizedList(listing: JsonObject?, baseKey: String, i18nKey: String): List<String> {
    val i18n = listing?.sub(i18nKey)
    val tag = AppLanguage.current.tag
    i18n?.strings(tag)?.takeIf { it.isNotEmpty() }?.let { return it }
    val sameLanguage = i18n?.entries?.firstOrNull { it.key.startsWith(tag.substringBefore('-')) }?.value?.let { (it as? JsonArray)?.mapNotNull { v -> (v as? JsonPrimitive)?.content } }.orEmpty()
    if (sameLanguage.isNotEmpty()) return sameLanguage
    return listing?.strings(baseKey).orEmpty()
}

/** 详情页里未安装插件的「含常驻代码」说明：扩展申请的权限（已知的档位换成界面上的说法，不认识的原样显示）；完全访问另起一行提醒。 */
class PluginExtensionNotice(val grants: List<String>, val fullAccess: Boolean)

private val EXTENSION_GRANTS = listOf("sessions.read", "sessions.write", "sessions.fullAccess", "notifications")

/** 扩展申请的权限档位在界面上的说法。每次现取：词条按当前语言取值，不能存成顶层的表。 */
private fun extensionGrantLabel(grant: String): String = when (grant) {
    "sessions.read" -> Zh.EXTENSIONS_GRANTS_TIER_SESSIONS_READ
    "sessions.write" -> Zh.EXTENSIONS_GRANTS_TIER_SESSIONS_WRITE
    "sessions.fullAccess" -> Zh.EXTENSIONS_GRANTS_TIER_SESSIONS_FULL_ACCESS
    "notifications" -> Zh.EXTENSIONS_GRANTS_TIER_NOTIFICATIONS
    else -> grant
}

/** 会话档位链，低到高：高档包含低档。 */
private val SESSION_GRANT_CHAIN = listOf("sessions.read", "sessions.write", "sessions.fullAccess")

/** [held] 是否覆盖 [needed]：相同，或会话档位链上 [held] 更高（完全访问 ⊇ 读写会话 ⊇ 读取会话）。 */
private fun grantCovers(held: String, needed: String): Boolean {
    if (held == needed) return true
    val heldRank = SESSION_GRANT_CHAIN.indexOf(held)
    val neededRank = SESSION_GRANT_CHAIN.indexOf(needed)
    return heldRank >= 0 && neededRank >= 0 && heldRank > neededRank
}

/** 去重并去掉被覆盖的档位，按固定顺序返回最小集合（上游 `normalizeGrants`）：读取 + 读写 → 只留读写。 */
fun normalizeExtensionGrants(grants: List<String>): List<String> {
    val unique = grants.toSet()
    return EXTENSION_GRANTS.filter { grant -> grant in unique && unique.none { other -> other != grant && grantCovers(other, grant) } }
}

fun pluginExtensionNotice(item: StorePluginItem): PluginExtensionNotice? {
    val summary = item.listing?.sub("extensionSummary") ?: return null
    if (item.installed) return null
    val grants = summary.strings("grants")
    val known = grants.filter { it in EXTENSION_GRANTS }
    val labels = normalizeExtensionGrants(known) + grants.filter { it !in EXTENSION_GRANTS }.distinct()
    return PluginExtensionNotice(labels.map(::extensionGrantLabel), fullAccess = "sessions.fullAccess" in known)
}

/** 「立即试用」插进新任务输入框的插件提及（上游 `buildPluginStoreTryMention`）：和 `@` 面板里的插件提及是同一种写法。 */
fun pluginTryMention(item: StorePluginItem): MentionItem = MentionItem(
    id = "plugin:${item.id}",
    category = MentionCategory.Plugins,
    label = item.displayName,
    value = item.id,
    markdown = MentionMarkdown.plugin(item.displayName, item.id),
    data = MentionData(pluginId = item.id, icon = item.listing?.str("icon")),
)

/** 「全部更新」每更新一个之前再判断一次这个插件还要不要更新：正在更新的不重复发，其余看最新的已安装记录。 */
fun needsPluginUpdate(installedPlugins: List<JsonObject>, busy: Set<String>, pluginId: String): Boolean {
    if ("update:$pluginId" in busy) return false
    return hasInstallableUpdate(installedPlugins.firstOrNull { it.str("id") == pluginId })
}

/** 「创建插件」要用的技能：官方的 plugin-creator，启用的、有路径的。别的来源里同名的技能不算（上游 buildPluginCreatorPrefill）。 */
fun pluginCreatorSkill(skills: List<JsonObject>): JsonObject? = skills.firstOrNull {
    it.str("name") == "plugin-creator" && it.str("pluginId") == "plugin-creator@${PluginStore.OFFICIAL_MARKETPLACE}" &&
        it.str("scope") == "plugin" && it.bool("enabled") == true && !it.str("path").isNullOrBlank()
}

/** 配置项的类型。 */
object PluginOptionType {
    const val STRING = "string"
    const val NUMBER = "number"
    const val BOOLEAN = "boolean"
    const val DIRECTORY = "directory"
    const val FILE = "file"
}

/** 一个配置项现在显示的值：草稿优先（`null` 表示已标记清除，显示为空），其次是已配置的、默认的；都没有时空串（开关是 false）。 */
fun pluginOptionValue(plugin: JsonObject, key: String, option: JsonObject, draft: JsonElement?): JsonPrimitive {
    if (draft != null) return if (draft is JsonNull) JsonPrimitive("") else draft as? JsonPrimitive ?: JsonPrimitive(draft.toString())
    (plugin.sub("configuredOptions")?.get(key) as? JsonPrimitive)?.let { return it }
    (option["default"] as? JsonPrimitive)?.let { return it }
    return if (option.str("type") == PluginOptionType.BOOLEAN) JsonPrimitive(false) else JsonPrimitive("")
}
