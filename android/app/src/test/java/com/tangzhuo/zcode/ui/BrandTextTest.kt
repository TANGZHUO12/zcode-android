package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.data.BuiltinMcp
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.composer.EngineBuiltinSkills
import com.tangzhuo.zcode.ui.composer.MentionSources
import com.tangzhuo.zcode.ui.composer.toMentionItem
import com.tangzhuo.zcode.ui.components.brandVariantRes
import com.tangzhuo.zcode.ui.conversation.ToolDisplay
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

/**
 * 「涂鸦打工人」品牌文案、展示映射与已安装像素资源的单测。
 * 原则核对：
 * - 展示品牌全部换成「涂鸦打工人」；
 * - Zh.kt 不手改，品牌调用点换手写 BrandText；
 * - 内部上游 ZCode 归属（版权页脚）、Z.AI、ZCode MCP 套餐名、协议名、MCP server ID、技能内部目录/name、内部路径全部保留；
 * - 技能/面板插入值仍是内部原名和旧路径（旧路径不失效）；
 * - 品牌 PNG 像素文件与 LibTV 后处理清单里的 SHA-256 一致（防止只改文字没换像素）。
 */
class BrandTextTest {

    @After
    fun restoreLanguage() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private fun brandTableKeys(): List<String> = BrandTextTable::class.java.declaredFields
        .filter { java.lang.reflect.Modifier.isStatic(it.modifiers) && it.type == String::class.java }
        .map { it.name }

    @Test
    fun `BrandText Chinese table English table and entry are in sync and switch language`() {
        val zhFields = BrandTextTable::class.java.declaredFields.filter { java.lang.reflect.Modifier.isStatic(it.modifiers) && it.type == String::class.java }.map { it.name }
        val enFields = BrandTextEn::class.java.declaredFields.filter { java.lang.reflect.Modifier.isStatic(it.modifiers) && it.type == String::class.java }.map { it.name }
        val entryProps = BrandText::class.java.declaredMethods.filter { it.name.startsWith("get") && it.parameterCount == 0 && it.returnType == String::class.java }.map { it.name.removePrefix("get") }
        assertEquals(zhFields.sorted(), enFields.sorted())
        assertEquals(zhFields.sorted(), entryProps.sorted())

        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("涂鸦打工人", BrandText.APP_NAME)
        assertEquals("欢迎来到涂鸦打工人", BrandText.LOGIN_TITLE)
        assertEquals("登录 Z.AI，开始使用涂鸦打工人", BrandText.LOGIN_DESCRIPTION)
        assertEquals("在对话里让涂鸦打工人设计工作流，跑通之后再让它保存到项目里。未打开的项目不会出现在这里。", BrandText.WORKFLOW_HUB_EMPTY_HINT)
        assertTrue(BrandText.MODEL_HELP_CONTEXT_WINDOW.contains("\n"))

        AppLanguage.current = AppLanguage.EN_US
        assertEquals("涂鸦打工人", BrandText.APP_NAME) // 品牌名英文不翻
        assertEquals("Welcome to 涂鸦打工人", BrandText.LOGIN_TITLE)
        assertEquals("Log in to Z.AI to start using 涂鸦打工人", BrandText.LOGIN_DESCRIPTION)
        assertTrue(BrandText.LOGIN_DESCRIPTION.contains("Z.AI"))
        // 英文表除品牌词外没有其它中文，也没有旧品牌残留。
        val cjk = Regex("[\\u3400-\\u9fff]")
        for (name in brandTableKeys()) {
            val en = BrandTextEn::class.java.getField(name).get(null) as String
            val zh = BrandTextTable::class.java.getField(name).get(null) as String
            if (cjk.containsMatchIn(zh) && name != "APP_NAME") assertNotEquals("英文条目整句照抄中文: $name", zh, en)
            val stripped = en.replace("涂鸦打工人", "")
            assertFalse("英文条目 $name 有品牌外中文: $en", cjk.containsMatchIn(stripped))
            assertFalse("英文条目残留 ZCode: $en", en.contains("ZCode"))
            assertFalse("英文条目残留涂鸦zcode: $en", en.contains("涂鸦zcode", ignoreCase = true))
        }
        AppLanguage.current = AppLanguage.ZH_CN
        for (name in brandTableKeys()) {
            val zh = BrandTextTable::class.java.getField(name).get(null) as String
            assertFalse("中文条目残留涂鸦zcode: $zh", zh.contains("涂鸦zcode", ignoreCase = true))
            assertFalse("中文条目残留 ZCode: $zh", zh.contains("ZCode"))
        }
    }

    @Test
    fun `preserved items keep Z AI upstream copyright ZCode MCP plan and protocol identifiers`() {
        // Z.AI 保留
        assertTrue(BrandText.LOGIN_DESCRIPTION.contains("Z.AI"))
        // 上游版权归属保留（不改 Zh.kt，也不换调用点）
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("© 2026 ZCode All rights reserved.", Zh.LOGIN_COPYRIGHT)
        // ZCode MCP 套餐名与说明保留
        assertEquals("ZCode MCP", Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP)
        assertEquals("ZCode MCP", Zh.SETTINGS_USAGE_ENTITLEMENT_SERVER_MCP_USAGE)
        assertTrue(Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP_DESCRIPTION.contains("ZCode"))
        // 技能内部目录 name 与 MCP server ID 集合不动
        assertTrue(EngineBuiltinSkills.descriptionsEn.containsKey("涂鸦zcode使用引导"))
        assertTrue(EngineBuiltinSkills.descriptionsEn.containsKey("zcode-browser"))
        assertTrue(BuiltinMcp.SERVER_NAMES.containsAll(listOf("zcode_browser", "zcode_documents", "zcode_python", "zcode_adbw", "zcode_cli", "zcode_media", "zcode_vault", "zcode_gdb")))
        // OAuth 协议 scheme / 回调 host 不动（Manifest 里的 zcode://oauth/callback 与内部包名保留）
        val manifest = File(resDir().parentFile, "AndroidManifest.xml").readText()
        assertTrue(manifest.contains("android:scheme=\"zcode\" android:host=\"oauth\" android:path=\"/callback\""))
        assertTrue(manifest.contains("android:label=\"@string/app_name\""))
    }

    @Test
    fun `startup permission settings login strings use new brand`() {
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("涂鸦打工人", BrandText.APP_NAME)
        assertEquals("正在连接涂鸦打工人…", StringsChat.STARTUP_CONNECTING)
        assertEquals("正在启动涂鸦打工人…", StringsChat.STARTUP_STARTING)
        assertEquals("涂鸦打工人还没连上", StringsSettings.SERVER_ZCODE_NOT_CONNECTED)
        assertEquals("还没有给涂鸦打工人「安装未知应用」的权限", StringsSettings.APK_INSTALL_NO_PERMISSION)
        assertEquals("点按回到涂鸦打工人", StringsSettings.NOTICE_SIGNED_IN_TEXT)
        assertTrue(StringsChat.STARTUP_CONNECTING.contains("涂鸦打工人"))
        assertTrue(Texts.PLACEHOLDER_NEW_TASK.contains("涂鸦打工人"))
        assertTrue(Texts.PERMISSION_FILES_DESC.contains("涂鸦打工人"))
        assertTrue(Texts.PERMISSION_INSTALL_APPS_DESC.contains("涂鸦打工人"))
        assertTrue(Texts.FILE_ACCESS_SCOPE_DOWNLOADS_DESC.contains("涂鸦打工人"))
        assertTrue(Texts.FILE_ACCESS_SCOPE_STORAGE_DESC.contains("涂鸦打工人"))
        assertTrue(Texts.PERMISSION_RECENTS_LOCK.contains("涂鸦打工人"))
        // .zcode 内部路径不动
        assertTrue(StringsSettings.APP_DOC_REFUSE_CONFIG.contains(".zcode"))
        assertTrue(Texts.APP_DOCS_INTRO.contains(".zcode"))

        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Connecting to 涂鸦打工人…", StringsChat.STARTUP_CONNECTING)
        assertEquals("Starting 涂鸦打工人…", StringsChat.STARTUP_STARTING)
        assertEquals("涂鸦打工人 isn't connected yet", StringsSettings.SERVER_ZCODE_NOT_CONNECTED)
        assertTrue(StringsSettings.APK_INSTALL_NO_PERMISSION.contains("涂鸦打工人"))
        assertTrue(StringsSettings.NOTICE_SIGNED_IN_TEXT.contains("涂鸦打工人"))

        // res/values*/strings.xml 的 app_name、通知与权限文案同步换品牌，条目名与顺序不变。
        val zhXml = readRes("values/strings.xml").readText()
        val enXml = readRes("values-en/strings.xml").readText()
        assertTrue(zhXml.contains("<string name=\"app_name\">涂鸦打工人</string>"))
        assertTrue(enXml.contains("<string name=\"app_name\">涂鸦打工人</string>"))
        assertFalse(zhXml.contains("涂鸦zcode"))
        assertFalse(enXml.contains("涂鸦zcode"))
        assertFalse(zhXml.contains("ZCode"))
        assertFalse(enXml.contains("ZCode"))
        assertTrue(zhXml.contains("<string name=\"engine_notification_stop\">停止引擎</string>"))
    }

    @Test
    fun `skill display mapping changes only screen label and keeps internal name value and path`() {
        val internalName = "涂鸦zcode使用引导"
        val path = "/data/user/0/app/files/home/.zcode/skills/涂鸦zcode使用引导/SKILL.md"
        val skill = jsonObj("id" to "u:guide", "name" to internalName, "description" to "在涂鸦zcode里工作前先读这份说明", "path" to path, "scope" to "user")

        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("涂鸦打工人使用引导", BrandDisplay.skillDisplayName(internalName))
        assertEquals("内置浏览器", BrandDisplay.skillDisplayName("zcode-browser"))
        assertEquals("go-projects", BrandDisplay.skillDisplayName("go-projects"))

        val items = MentionSources.skillItems(listOf(skill))
        val item = items.single()
        // 屏幕显示名是新的，插入和模型收到的 label / value / markdown 路径仍是旧的内部事实。
        assertEquals("涂鸦打工人使用引导", item.displayLabel)
        assertEquals(internalName, item.label)
        assertEquals(internalName, item.value)
        assertTrue(item.markdown.contains(path))
        assertTrue(item.markdown.contains(internalName))
        assertTrue(item.description.contains("涂鸦打工人使用引导") || item.description.contains("涂鸦打工人"))
        assertFalse(item.description.contains("涂鸦zcode"))
        assertTrue(item.keywords.contains("涂鸦打工人使用引导")) // 按新名字也能搜到

        val suggestions = MentionSources.skillSuggestions(listOf(skill))
        assertEquals(internalName, suggestions.single().value)
        assertEquals("\$涂鸦打工人使用引导", suggestions.single().label)
        assertEquals(path, suggestions.single().path)
        val roundTrip = suggestions.single().toMentionItem()
        assertEquals(internalName, roundTrip.value)
        assertEquals(path, roundTrip.data?.path ?: path) // toMentionItem 走 value/path 构造，路径在 markdown 里
        assertTrue(roundTrip.markdown.contains(path))

        // 内置技能识别（看路径里的目录名）照旧通过，不因为展示名换了而失效。
        assertTrue(com.tangzhuo.zcode.ui.settings.isBuiltinSkill(skill, setOf(internalName)))

        // 对话流 Skill 工具行的技能名也走展示映射，普通技能不受影响。
        val row = ConversationRow(jsonObj("rowId" to 1L, "kind" to "toolCall", "toolName" to "Skill", "input" to jsonObj("skill" to internalName)))
        assertEquals("涂鸦打工人使用引导", ToolDisplay.intent(row))
        val normalRow = ConversationRow(jsonObj("rowId" to 2L, "kind" to "toolCall", "toolName" to "Skill", "input" to jsonObj("skill" to "go-projects")))
        assertEquals("go-projects", ToolDisplay.intent(normalRow))

        AppLanguage.current = AppLanguage.EN_US
        assertEquals("涂鸦打工人 Guide", BrandDisplay.skillDisplayName(internalName))
        assertEquals(internalName, MentionSources.skillItems(listOf(skill)).single().value)
    }

    @Test
    fun `mcp display mapping gives friendly names for builtin IDs and leaves custom IDs alone`() {
        AppLanguage.current = AppLanguage.ZH_CN
        for (id in BuiltinMcp.SERVER_NAMES) {
            val shown = BrandDisplay.mcpDisplayName(id)
            assertTrue("内置 MCP 展示名不能为空", shown.isNotBlank())
            assertFalse("内置 MCP 展示名不应暴露 zcode ID: $id -> $shown", shown.contains("zcode", ignoreCase = true))
        }
        assertEquals("内置浏览器", BrandDisplay.mcpDisplayName("zcode_browser"))
        assertEquals("密码箱", BrandDisplay.mcpDisplayName("zcode_vault"))
        assertEquals("PDB 调试", BrandDisplay.mcpDisplayName("zcode_pdb"))
        assertEquals("JDB 调试", BrandDisplay.mcpDisplayName("zcode_jdb"))
        assertEquals("JS 调试", BrandDisplay.mcpDisplayName("zcode_js"))
        assertEquals("my-custom-mcp", BrandDisplay.mcpDisplayName("my-custom-mcp"))
        assertEquals("nas", BrandDisplay.mcpDisplayName("nas"))

        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Built-in browser", BrandDisplay.mcpDisplayName("zcode_browser"))
        assertEquals("Password vault", BrandDisplay.mcpDisplayName("zcode_vault"))
        assertEquals("PDB debugging", BrandDisplay.mcpDisplayName("zcode_pdb"))
        assertEquals("JDB debugging", BrandDisplay.mcpDisplayName("zcode_jdb"))
    }

    @Test
    fun `polishDescription replaces only app old brand and never upstream attribution or Z AI`() {
        assertEquals("欢迎来到涂鸦打工人", BrandDisplay.polishDescription("欢迎来到涂鸦zcode"))
        assertEquals("上游 ZCode 协议与 Z.AI 套餐不变", BrandDisplay.polishDescription("上游 ZCode 协议与 Z.AI 套餐不变"))
        assertEquals(null, BrandDisplay.polishDescription(null))
    }

    @Test
    fun `brand variant resource mapping is exhaustive and non-aliased`() {
        assertEquals(R.drawable.brand_variant_doodle, brandVariantRes(ArtStyle.Doodle))
        assertEquals(R.drawable.brand_variant_watercolor, brandVariantRes(ArtStyle.Watercolor))
        assertNotEquals(brandVariantRes(ArtStyle.Doodle), brandVariantRes(ArtStyle.Watercolor))
        assertNotEquals(0, brandVariantRes(ArtStyle.Doodle))
        assertNotEquals(0, brandVariantRes(ArtStyle.Watercolor))
    }

    @Test
    fun `installed brand PNGs match processed manifest hashes dimensions and RGBA pixels`() {
        val manifestFile = repoFile("素材/brand/manifest/processed.json")
        val root = Json.parseToJsonElement(manifestFile.readText()).jsonObject
        val outputs = root.getValue("outputs").jsonArray
        assertTrue(outputs.size >= 18)
        val res = resDir()
        val repoRoot = findRepoRoot()
        for (entry in outputs) {
            val obj = entry.jsonObject
            val rel = obj.getValue("path").jsonPrimitive.content
            val target = File(repoRoot, rel)
            assertTrue("资源文件不存在: $rel", target.isFile)
            val bytes = target.readBytes()
            assertEquals("PNG 哈希与 processed.json 不一致（像素不是核验过的版本）: $rel", obj.getValue("sha256").jsonPrimitive.content, sha256Hex(bytes))
            // PNG 文件头：8 字节签名 + IHDR 长度(4) + "IHDR"(4) + width(4) + height(4) + bitDepth(1) + colorType(1)
            assertEquals("不是 PNG: $rel", 0x89, bytes[0].toInt() and 0xff)
            val w = ((bytes[16].toInt() and 0xff) shl 24) or ((bytes[17].toInt() and 0xff) shl 16) or ((bytes[18].toInt() and 0xff) shl 8) or (bytes[19].toInt() and 0xff)
            val h = ((bytes[20].toInt() and 0xff) shl 24) or ((bytes[21].toInt() and 0xff) shl 16) or ((bytes[22].toInt() and 0xff) shl 8) or (bytes[23].toInt() and 0xff)
            assertEquals(obj.getValue("width").jsonPrimitive.content.toInt(), w)
            assertEquals(obj.getValue("height").jsonPrimitive.content.toInt(), h)
            assertEquals("PNG 必须是 RGBA（colorType=6）", 6, bytes[25].toInt() and 0xff)
            if (rel.startsWith("android/app/src/main/res/")) {
                // res 里的图片名字保持不变
                assertTrue(File(res, rel.removePrefix("android/app/src/main/res/")).isFile)
            }
        }
        // 三张应用内/启动品牌图互不相同（不是同一张图复制三遍）。
        val brandResFiles = listOf(
            File(res, "drawable-nodpi/brand_mark.png"),
            File(res, "drawable-nodpi/brand_variant_doodle.png"),
            File(res, "drawable-nodpi/brand_variant_watercolor.png"),
        )
        assertEquals(3, brandResFiles.map { sha256Hex(it.readBytes()) }.toSet().size)
        // 文件名与内部资源 ID 保持兼容：通知小图标仍叫 ic_stat_zcode.png，桌面层文件名不变。
        for (dens in listOf("mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi")) {
            assertTrue(File(res, "drawable-$dens/ic_stat_zcode.png").isFile)
            assertTrue(File(res, "mipmap-$dens/ic_launcher_foreground.png").isFile)
            assertTrue(File(res, "mipmap-$dens/ic_launcher_monochrome.png").isFile)
        }
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun findRepoRoot(): File {
        for (candidate in listOf(File("."), File(".."), File("../.."), File("../../.."))) {
            val f = File(candidate, "素材/brand/manifest/processed.json")
            if (f.isFile) return candidate.canonicalFile
        }
        error("找不到仓库根目录（工作目录是 ${File(".").absolutePath}）")
    }

    private fun repoFile(rel: String): File = File(findRepoRoot(), rel)

    private fun resDir(): File {
        val f1 = File("src/main/res")
        if (f1.isDirectory) return f1
        return File("app/src/main/res")
    }

    private fun readRes(rel: String): File = File(resDir(), rel)
}
