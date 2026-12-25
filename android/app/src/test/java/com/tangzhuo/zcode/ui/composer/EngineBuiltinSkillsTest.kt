package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.jsonObj
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 安装包自带的内置技能（engine/skills 下那十五份）在界面上的英文介绍（EngineBuiltinSkills，1.6.9）：介绍是从 SKILL.md 读来的中文，
 * 英文界面下换成表里的英文（设置 → 技能的列表行和详情、/、$、@ 面板里的技能）；中文界面下、不在表里的技能都照旧用服务端给的。
 */
class EngineBuiltinSkillsTest {
    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    /** 引擎目录里现有的十五份内置技能，也就是表里的键（名单以 tools/test-builtin-skills.cjs 为准）。 */
    private val names = listOf("c-go-projects", "cli", "documents", "dynamic-workflows", "git", "java-projects", "media", "nas", "npm-packages", "protobuf", "python-run", "vault", "yq", "zcode-browser", "涂鸦zcode使用引导")

    /** engine/skills/ 下带着 SKILL.md 的目录（测试的工作目录是 android/app，从别处跑时再往上一级找一次）。 */
    private val engineSkills: Set<String> =
        listOf(File("../../engine/skills"), File("../engine/skills")).firstOrNull { it.isDirectory }
            ?.listFiles { file -> file.isDirectory && File(file, "SKILL.md").isFile }
            ?.map { it.name }
            ?.toSet()
            ?: error("找不到 engine/skills（工作目录是 ${File(".").absolutePath}）")

    /** 一份技能，照真机上 Skills.list 返回的样子写（[folder] 是它在 [home]/.zcode/skills/ 下的文件夹）。 */
    private fun skill(folder: String, scope: String = "user", description: String = "服务端给的介绍", home: String = "/data/user/0/app/files/home") =
        jsonObj("id" to "u:$folder", "name" to folder.substringAfter('/'), "description" to description, "path" to "$home/.zcode/skills/$folder/SKILL.md", "scope" to scope)

    @Test
    fun `the fifteen builtin skills each have an english description`() {
        // 名单先和引擎目录对上：引擎加了一份内置技能、这里没跟着补，先红在这条。
        assertEquals(names.toSet(), engineSkills)
        assertEquals(names, EngineBuiltinSkills.descriptionsEn.keys.toList())
        for (name in names) {
            val text = EngineBuiltinSkills.descriptionsEn.getValue(name)
            assertFalse("$name 的英文介绍是空的", text.isBlank())
            // 是英文，没把中文原文照抄进来：只有 App 的名字「涂鸦打工人」不翻（内部目录键名仍是旧值，不在展示文案里改）。
            assertFalse("$name 的英文介绍里有中文：$text", CJK.containsMatchIn(text.replace("涂鸦打工人", "").replace("涂鸦zcode", "")))
        }
    }

    @Test
    fun `under the default language nothing is replaced`() {
        for (name in names) assertEquals("服务端给的介绍", EngineBuiltinSkills.description(skill(name)))
        assertEquals("用户自己写的", EngineBuiltinSkills.description(skill("my-review", description = "用户自己写的")))
    }

    @Test
    fun `under english only skills in the table show the table`() {
        AppLanguage.current = AppLanguage.EN_US
        for (name in names) {
            assertEquals(EngineBuiltinSkills.descriptionsEn.getValue(name), EngineBuiltinSkills.description(skill(name, description = "中文介绍")))
        }
        // 不在表里的照旧显示服务端给的：用户自己建的；名字和内置的一样、但不是直接放在用户技能目录下的；
        // 工作区里的、插件带来的（名字一样也不算，它们的介绍是插件作者写的）。
        assertEquals("用户自己写的", EngineBuiltinSkills.description(skill("my-review", description = "用户自己写的")))
        assertEquals("我自己写的 git", EngineBuiltinSkills.description(skill("elsewhere/git", description = "我自己写的 git")))
        assertEquals("工作区的", EngineBuiltinSkills.description(skill("git", scope = "workspace", description = "工作区的", home = "/proj")))
        assertEquals("插件带的", EngineBuiltinSkills.description(skill("git", scope = "plugin", description = "插件带的", home = "/cache/pdf/0.2.11/skills")))
        // 服务端没给介绍的不凭空造一条。
        assertNull(EngineBuiltinSkills.description(skill("my-review", description = "")))
    }

    @Test
    fun `the slash and mention panels describe builtin skills in the interface language`() {
        val skills = listOf(skill("git", description = "在这台手机上用真正的 git 命令做版本管理"), skill("my-review", description = "审查代码"))
        assertEquals(listOf("用户 · 在这台手机上用真正的 git 命令做版本管理", "用户 · 审查代码"), MentionSources.skillItems(skills).map { it.description })
        AppLanguage.current = AppLanguage.EN_US
        val git = EngineBuiltinSkills.descriptionsEn.getValue("git")
        // @ 面板（技能那一组）和 $ 面板（斜杠命令那一组）用的是同一份英文；用户自己建的照旧。
        assertEquals(listOf("User · $git", "User · 审查代码"), MentionSources.skillItems(skills).map { it.description })
        assertEquals(listOf("User · $git", "User · 审查代码"), MentionSources.skillSuggestions(skills).map { it.description })
    }

    @Test
    fun `the routing descriptions mention SQLLine SSH OCR LaTeX Pandoc and the seventeen tools`() {
        for (name in listOf("cli", "python-run", "涂鸦zcode使用引导")) {
            val text = EngineBuiltinSkills.descriptionsEn.getValue(name)
            assertTrue("$name 的英文介绍里应该提到 SQLLine (external)：$text", text.contains("SQLLine (external)"))
            assertTrue("$name 的英文介绍里应该提到 SSH (external)：$text", text.contains("SSH (external)"))
        }
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        assertTrue(guide, guide.contains("seventeen command-line extension tools"))
        assertFalse(guide, guide.contains("sixteen command-line extension tools"))
        assertFalse(guide, guide.contains("fourteen"))
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        assertTrue(cli, cli.contains("17 tools"))
        assertFalse(cli, cli.contains("16 tools"))
        assertFalse(cli, cli.contains("fourteen"))
        // 1.7.7：Pandoc（外置）是独立工具（不是 Python 子项），不能直接出 PDF，走 cli-pandoc。
        for (name in listOf("cli", "涂鸦zcode使用引导")) {
            val text = EngineBuiltinSkills.descriptionsEn.getValue(name)
            for (needle in listOf("Pandoc (external)", "OCR (external)", "LaTeX (external)", "ffmpeg (external)", "curl (external)", "R Projects (external)", "Scientific Computing (external)")) {
                assertTrue("$name 的英文介绍里应该提到 $needle：$text", text.contains(needle))
            }
            assertFalse("$name 的英文介绍不该再包含 Godot：$text", text.contains("Godot"))
        }
        assertTrue(cli, cli.contains("cli-pandoc"))
        assertTrue(cli, cli.contains("--template=zcode"))
        val pythonRun = EngineBuiltinSkills.descriptionsEn.getValue("python-run")
        assertTrue(pythonRun.contains("cli-sqlline"))
        assertTrue(pythonRun.contains("cli-ssh"))
        assertTrue(pythonRun.contains("cli-ocr"))
        assertTrue(pythonRun.contains("cli-latex"))
        assertTrue("pythonRun 里缺 OCR (external)：$pythonRun", pythonRun.contains("OCR (external)"))
        assertTrue("pythonRun 里缺 LaTeX (external)：$pythonRun", pythonRun.contains("LaTeX (external)"))
        assertTrue(EngineBuiltinSkills.descriptionsEn.getValue("git").contains("cli-ssh"))
    }

    @Test
    fun `documents media and python-run English intros share the unified PDF route and selectable text PDF path`() {
        for (name in listOf("documents", "media", "python-run")) {
            val text = EngineBuiltinSkills.descriptionsEn.getValue(name)
            for (needle in listOf("document_screenshot", "pdftoppm", "pdftotext", "pdfinfo", "read_document", "PS / EPS", "Pandoc (external)", "LaTeX (external)", "--template=zcode", "latex build")) {
                assertTrue("$needle missing from $name description: $text", text.contains(needle))
            }
            for (stale in listOf("camera RAW, SVG, PDF", "SVG / PDF)", "TIFF, PSD, camera RAW, SVG, PDF")) {
                assertFalse("$name description still routes ordinary PDF to ImageMagick via $stale", text.contains(stale))
            }
        }
    }

    @Test
    fun `documents description separates file-guard read rules from screenshot and pdf fixed roots`() {
        val docs = EngineBuiltinSkills.descriptionsEn.getValue("documents")
        for (needle in listOf(
            "no fixed four-root allowlist", "file-guard", "secret and protected directory rules",
            "fixed four readable roots", "belong only to document_screenshot / document_pdf", "outside those four roots",
        )) {
            assertTrue("$needle missing from documents description: $docs", docs.contains(needle))
        }
        assertFalse(docs.contains("must land in the workspace or Download first (not"))
        assertFalse(docs.contains("model-shell or external outputs must land"))
    }

    @Test
    fun `the yq description covers built-in routing security limits and workspace handoff`() {
        val text = EngineBuiltinSkills.descriptionsEn.getValue("yq")
        for (needle in listOf(
            "built-in yq", "v4.55.1", "Android/arm64", "not an external CLI tool", "Settings → CLI", "zc-tool builtin", "ten commands",
            "workspace model relay", "--security-*", "system operator", "write-any-path", "unsafe shell", "Lua / shell / sh",
            "--from-file", "--split-exp-file", "--front-matter", ".yq", "regular non-symlink", "canonical paths", "split-exp",
            "-p / -o", "without colors", "-e", "jq", "PyYAML", "Node", "read_document", "workspace handoff",
        )) {
            assertTrue("$needle missing from yq description: $text", text.contains(needle))
        }
        assertFalse(text.contains("Godot"))
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        assertTrue("cli description should mention built-in yq routing: $cli", cli.contains("built-in yq command is not one of the 17 external tools"))
        assertTrue("cli description should say yq is not in zc-tool builtin: $cli", cli.contains("not in zc-tool builtin"))
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        assertTrue("guide description should mention built-in yq routing: $guide", guide.contains("built-in yq command"))
        assertTrue("guide description should say yq is not an external CLI tool: $guide", guide.contains("not an external CLI tool"))
    }

    @Test
    fun `the c-go description covers the controlled gdb tools and their limits`() {
        val text = EngineBuiltinSkills.descriptionsEn.getValue("c-go-projects")
        for (needle in listOf("16", "gdb_start", "gdb_break", "gdb_continue", "gdb_locals", "-g -O0", "strip", "bionic", "attach", "arbitrary GDB/MI commands", "Python/Guile", "external tools", "approval")) {
            assertTrue("$needle missing from c-go-projects description: $text", text.contains(needle))
        }
    }

    @Test
    fun `the c-go description covers built-in CMake Ninja CTest and the bionic Ninja limit`() {
        val text = EngineBuiltinSkills.descriptionsEn.getValue("c-go-projects")
        for (needle in listOf("CMake", "Ninja", "CTest", "Ninja generator", "bionic")) {
            assertTrue("$needle missing from c-go-projects description: $text", text.contains(needle))
        }
    }

    @Test
    fun `the 1_7_5 descriptions mention new tools prerequisites project caches and serve limits`() {
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        for (needle in listOf("17 tools", "OCR (external)", "LaTeX (external)", "Project Management", "PP-OCRv6 small", "offline", "Python card", "php / python")) {
            assertTrue("$needle missing from cli description: $cli", cli.contains(needle))
        }
        assertFalse(cli.contains("Godot"))
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        for (needle in listOf("seventeen", "OCR (external)", "LaTeX (external)", "Project Management", "gdb_*", "offline")) {
            assertTrue("$needle missing from guide description: $guide", guide.contains(needle))
        }
        assertFalse(guide.contains("Godot"))
        val docs = EngineBuiltinSkills.descriptionsEn.getValue("documents")
        assertTrue(docs.contains("OCR (external)"))
        assertTrue("documents 里缺 LaTeX (external)：$docs", docs.contains("LaTeX (external)"))
        val pythonRun = EngineBuiltinSkills.descriptionsEn.getValue("python-run")
        assertTrue("pythonRun 里缺 OCR (external)：$pythonRun", pythonRun.contains("OCR (external)"))
        assertTrue("pythonRun 里缺 LaTeX (external)：$pythonRun", pythonRun.contains("LaTeX (external)"))
        assertTrue(pythonRun.contains("Python (external) card"))
        val browser = EngineBuiltinSkills.descriptionsEn.getValue("zcode-browser")
        assertFalse(browser.contains("Godot"))
        assertTrue(browser.contains("serve whitelist"))
        val java = EngineBuiltinSkills.descriptionsEn.getValue("java-projects")
        assertTrue(java.contains("jdk-cache"))
        assertTrue(java.contains("GRADLE_USER_HOME"))
    }

    @Test
    fun `the vault description covers the three tools and the no-read rule`() {
        val text = EngineBuiltinSkills.descriptionsEn.getValue("vault")
        for (needle in listOf("vault_save", "vault_list", "vault_delete", "never read", "dialog", "files, memory or git config", "no vault_use")) {
            assertTrue("$needle missing from vault description: $text", text.contains(needle))
        }
    }

    @Test
    fun `the 1_7_4 descriptions mention the unified entry relay browser tools and workspace handoff`() {
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        for (needle in listOf("zc-tool", "builtin", "cc", "cli_serve", "model relay", "workspace", "narrow permission")) {
            assertTrue("$needle missing from cli description: $cli", cli.contains(needle))
        }
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        assertTrue(guide, guide.contains("zc-tool"))
        assertTrue(guide, guide.contains("workspace"))
        val git = EngineBuiltinSkills.descriptionsEn.getValue("git")
        assertTrue(git, git.contains("GIT_SSH_COMMAND"))
        assertTrue(git, git.contains("vault"))
        val browser = EngineBuiltinSkills.descriptionsEn.getValue("zcode-browser")
        assertTrue(browser, browser.contains("17 tools"))
        assertTrue(browser, browser.contains("cli_serve"))
        val media = EngineBuiltinSkills.descriptionsEn.getValue("media")
        assertTrue(media, media.contains("no bridge"))
        assertTrue(media, media.contains("workspace"))
    }

    @Test
    fun `the pdb and jdb descriptions route debugging to the builtin MCPs without overstating approval`() {
        val python = EngineBuiltinSkills.descriptionsEn.getValue("python-run")
        for (needle in listOf("zcode_pdb", "16 pdb_* tools", "builtin", "external", "no silent fallback", "no raw REPL")) {
            assertTrue("python-run description missing $needle: $python", python.contains(needle))
        }
        val java = EngineBuiltinSkills.descriptionsEn.getValue("java-projects")
        for (needle in listOf("zcode_jdb", "16 jdb_* tools", "project JDK 17", "external JDK 21", "-g", "directory classpath entry", "no attach", "APK/ART")) {
            assertTrue("java-projects description missing $needle: $java", java.contains(needle))
        }
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        assertTrue(cli.contains("Controlled PDB and JDB are also built-in MCPs"))
        assertFalse(cli.contains("cli-pdb"))
        assertFalse(cli.contains("cli-jdb"))
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        assertTrue(guide.contains("zcode_pdb"))
        assertTrue(guide.contains("zcode_jdb"))
        val cgo = EngineBuiltinSkills.descriptionsEn.getValue("c-go-projects")
        assertTrue(cgo.contains("Python breakpoints use zcode_pdb"))
        assertTrue(cgo.contains("Java console breakpoints use zcode_jdb"))
        assertFalse(cgo.contains("every call needs approval"))
    }

    @Test
    fun `the js debugging descriptions cover controlled transport and read-only expression boundaries`() {
        val npm = EngineBuiltinSkills.descriptionsEn.getValue("npm-packages")
        for (needle in listOf("zcode_js", "19 js_* tools", "Worker fd3", "no HTTP broker", "TCP listener", "read-only AST", "no arbitrary evaluate", "never changes ordinary node / pnpm startup")) {
            assertTrue("npm-packages description missing $needle: $npm", npm.contains(needle))
        }
        val cli = EngineBuiltinSkills.descriptionsEn.getValue("cli")
        assertTrue(cli.contains("zcode_js"))
        assertTrue(cli.contains("19 js_* tools"))
        assertFalse(cli.contains("cli-js"))
        val guide = EngineBuiltinSkills.descriptionsEn.getValue("涂鸦zcode使用引导")
        assertTrue(guide.contains("JavaScript breakpoints use zcode_js"))
    }

    private companion object {
        val CJK = Regex("[\u3400-\u9fff]")
    }
}
