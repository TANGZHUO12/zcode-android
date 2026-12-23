package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.data.NasClient
import com.tangzhuo.zcode.data.UpdateError
import com.tangzhuo.zcode.data.UpdateStore
import com.tangzhuo.zcode.data.deleteAppDoc
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.engine.AdbwForm
import com.tangzhuo.zcode.ui.settings.CLI_BROKEN_WARNING
import com.tangzhuo.zcode.ui.settings.cliAvailableFooterLine
import com.tangzhuo.zcode.ui.settings.cliBusyInstallConflictText
import com.tangzhuo.zcode.ui.settings.cliInstallConfirmDialog
import com.tangzhuo.zcode.ui.settings.cliInstalledDate
import com.tangzhuo.zcode.ui.settings.cliInstallProgressText
import com.tangzhuo.zcode.ui.settings.cliInstalledMetaLine
import com.tangzhuo.zcode.ui.settings.cliJobBanner
import com.tangzhuo.zcode.ui.settings.cliModeExplanationLines
import com.tangzhuo.zcode.ui.settings.cliRemoveConfirmDialog
import com.tangzhuo.zcode.ui.settings.cliToolDetail
import com.tangzhuo.zcode.ui.settings.parseCliListToPageModel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * 从设置页和数据层抽出来的词条（StringsSettings）走一遍英文：切成英文之后，界面上那些由纯逻辑拼出来的话——已装和能装的卡片、
 * 确认框、进度、离线默认表、数据层的报错——取到的都是英文，占位符也填在英文那句的位子上。
 * 中文那一边的结果由原有单测断言着（CliLogicTest、AdbwFormTest、UpdateStoreTest、AppDocumentsTest 一条没改）；
 * 三段对不对得上见 UiStringsCompletenessTest。
 */
class StringsSettingsEnglishTest {
    @get:Rule
    val temporary = TemporaryFolder()

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试（现有中文断言靠它）。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private val python = CliStore.Available("python", "Python (external)", "3.13.18", "", 27_394_787L, 78_643_200L, false, null, null, null)

    @Test
    fun `under the default language the extracted entries are the Chinese originals`() {
        assertEquals("安装", StringsSettings.CLI_INSTALL)
        assertEquals("省着用", StringsSettings.CLI_MODE_NECESSARY_NAME)
        assertEquals("（默认）", StringsSettings.CLI_DEFAULT_MODE_MARK)
        assertEquals("Python（外置）", StringsSettings.CLI_NAME_PYTHON)
        assertEquals("ffmpeg（外置）", StringsSettings.CLI_NAME_FFMPEG)
        assertEquals("curl（外置）", StringsSettings.CLI_NAME_CURL)
        assertEquals("R工程（外置）", StringsSettings.CLI_NAME_R)
        assertEquals("科学计算（外置）", StringsSettings.CLI_NAME_OCTAVE)
        assertEquals("项目依赖", StringsSettings.DEP_TITLE)
        assertEquals("还没有连上服务端", StringsSettings.SERVER_NOT_CONNECTED)
        // 占位符原样保留，在用的地方替换。
        assertEquals("删除「{name}」？", StringsSettings.CLI_REMOVE_TITLE)
        assertEquals("上次扫描：{time}（共 {count} 个项目）", StringsSettings.DEP_LAST_SCAN)
    }

    @Test
    fun `switching to English yields the English table and switching back restores Chinese`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Install", StringsSettings.CLI_INSTALL)
        assertEquals("As needed", StringsSettings.CLI_MODE_NECESSARY_NAME)
        assertEquals(" (default)", StringsSettings.CLI_DEFAULT_MODE_MARK)
        assertEquals("Python (external)", StringsSettings.CLI_NAME_PYTHON)
        assertEquals("ffmpeg (external)", StringsSettings.CLI_NAME_FFMPEG)
        assertEquals("curl (external)", StringsSettings.CLI_NAME_CURL)
        assertEquals("R Projects (external)", StringsSettings.CLI_NAME_R)
        assertEquals("Scientific Computing (external)", StringsSettings.CLI_NAME_OCTAVE)
        assertEquals("Dependencies", StringsSettings.DEP_TITLE)
        assertEquals("Not connected to the server yet", StringsSettings.SERVER_NOT_CONNECTED)
        assertEquals("Delete “{name}”?", StringsSettings.CLI_REMOVE_TITLE)
        assertEquals("Last scan: {time} ({count} projects)", StringsSettings.DEP_LAST_SCAN)
        // 入口是每次取值才查语言：切回中文再取就是中文，不是取过一次就定住。
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("安装", StringsSettings.CLI_INSTALL)
    }

    @Test
    fun `the aliases the existing cli test reads by name follow the language too`() {
        assertEquals(StringsSettings.CLI_BROKEN_WARNING, CLI_BROKEN_WARNING)
        AppLanguage.current = AppLanguage.EN_US
        assertEquals(StringsSettings.CLI_BROKEN_WARNING, CLI_BROKEN_WARNING)
        assertEquals("The program files are gone (a half-finished install, or they were deleted); only a record is left", CLI_BROKEN_WARNING)
    }

    // ── 设置 → CLI：离线默认表和就地提示（data/CliStore.kt）────────────────────

    @Test
    fun `the offline cli defaults are english`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("JDK (external)", CliStore.defaultDisplayName("jdk", null))
        assertEquals("ffmpeg (external)", CliStore.defaultDisplayName("ffmpeg", null))
        assertEquals("curl (external)", CliStore.defaultDisplayName("curl", null))
        // 引擎给了名字就用引擎的。
        assertEquals("Custom", CliStore.defaultDisplayName("jdk", " Custom "))
        assertEquals("libtv", CliStore.defaultDisplayName("libtv", null))
        assertEquals(
            "Use the built-in Python by default and fall back to the external one only when it can't do the job.",
            CliStore.defaultModeShortDesc("python", CliStore.MODE_NECESSARY),
        )
        assertEquals("Large projects and anything that needs the full toolset go straight to the external JDK.", CliStore.defaultModeShortDesc("jdk", CliStore.MODE_HEAVY))
        assertEquals("", CliStore.defaultModeShortDesc("jdk", "unknown"))
        assertEquals("A standalone command-line Python 3.13 with pip; install third-party packages per project.", CliStore.defaultSummary("python"))
        assertEquals("", CliStore.defaultSummary("nobody"))
        assertEquals("Dart (external)", CliStore.defaultDisplayName("dart", null))
        assertEquals(
            "Official Dart SDK 3.13.7: write, build, and run Dart programs (dart run / compile / pub / analyze / test); the executables you build can run directly in the current workspace.",
            CliStore.defaultSummary("dart"),
        )
        // R 的名字带「(external)」；简介和引擎英文表里的 catalog.r.description 逐字一样。
        assertEquals("R Projects (external)", CliStore.defaultDisplayName("r", null))
        assertEquals(
            "R 4.5.1 (CRAN's official Debian 11 package): statistical computing, data processing, modeling, and plotting (png / svg / pdf); comes with base and 15 recommended packages; newer versions of packages cannot be installed (no compiler).",
            CliStore.defaultSummary("r"),
        )
        // Octave 在界面上叫 Scientific Computing (external)（中文是「科学计算（外置）」）；简介和 catalog.octave.description 逐字一样。
        assertEquals("Scientific Computing (external)", CliStore.defaultDisplayName("octave", null))
        assertEquals(
            "GNU Octave 6.2.0 (open source, not MATLAB; largely MATLAB-compatible syntax): matrices, linear systems, FFT, fitting and other numerical computing; it computes only and does not plot — save the results as CSV and plot them with Python.",
            CliStore.defaultSummary("octave"),
        )
        // PHP 的显示名照引擎英文表（catalog.php.displayName）；简介和 catalog.php.description 逐字一样。
        assertEquals("PHP (external)", CliStore.defaultDisplayName("php", null))
        assertEquals(
            "PHP 8.4 (official Debian 13 package, CLI php): run PHP scripts, use SQLite, process images (gd), make HTTPS requests, and manage dependencies with Composer; no fpm / apache / pear / mysqli, and mail(), System V IPC and FFI are unavailable. About 35 MB download, about 111 MB installed.",
            CliStore.defaultSummary("php"),
        )
        // ImageMagick 的显示名和简介照引擎英文表（catalog.imagemagick.*），有两档自己的短说明。
        assertEquals("ImageMagick (external)", CliStore.defaultDisplayName("imagemagick", null))
        assertEquals(
            "ImageMagick 7.1.1 (official Debian 13 package, with Ghostscript): fills gaps in built-in image tools — TIFF / PSD / camera RAW / SVG, transparency, compositing, animation frames, batch edits, filters and text layout — plus PS / EPS (via Ghostscript) and complex post-processing of PDF page images; ordinary PDFs go to document_screenshot / built-in pdftoppm first. About 52 MB download, about 147 MB installed.",
            CliStore.defaultSummary("imagemagick"),
        )
        assertEquals(
            "Use the built-in image tools by default and fall back to ImageMagick only when they can't do the job.",
            CliStore.defaultModeShortDesc("imagemagick", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "Batch work, very large images and multi-step processing go straight to ImageMagick; routine small jobs still use the built-in image tools.",
            CliStore.defaultModeShortDesc("imagemagick", CliStore.MODE_HEAVY),
        )
        // C# 的显示名和简介照引擎英文表（catalog.dotnet.*），不配两档。
        assertEquals("C# (external)", CliStore.defaultDisplayName("dotnet", null))
        assertEquals(
            "Official Microsoft .NET 10 SDK (long-term support): create, build, run, test and publish C# projects, ASP.NET Core included; downloads come only from Microsoft's own servers. About 237 MB download, about 689 MB installed.",
            CliStore.defaultSummary("dotnet"),
        )
        // SQLLine 的显示名和简介照引擎英文表（catalog.sqlline.*），有两档自己的短说明；依赖和运行时都是外置 JDK。
        assertEquals("SQLLine (external)", CliStore.defaultDisplayName("sqlline", null))
        assertEquals(
            "SQLLine 1.12.0: a command-line SQL console over JDBC with three JDBC drivers built in — SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15). It opens .sqlite / .db files in the workspace directly, can connect to MySQL / PostgreSQL, and is a more capable alternative to the built-in SQLite. It runs on the external JDK's java, so install and switch on JDK (external) first. About 19 MB to download and about 20 MB installed.",
            CliStore.defaultSummary("sqlline"),
        )
        assertEquals(
            "Use the built-in python_run for routine SQLite queries; use SQLLine only when you need to inspect table structures, change the output format or run .sql scripts.",
            CliStore.defaultModeShortDesc("sqlline", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "Batch SQL, large databases and repeated queries go straight to SQLLine; a single simple query can still use the built-in python_run.",
            CliStore.defaultModeShortDesc("sqlline", CliStore.MODE_HEAVY),
        )
        assertEquals("Recommended for phones with 12 GB of RAM or more.", CliStore.defaultMemoryNote("sqlline"))
        assertEquals("jdk", CliStore.defaultRequires("sqlline"))
        assertEquals("jdk", CliStore.defaultRuntime("sqlline"))
        // SSH 的显示名和简介照引擎英文表（catalog.ssh.*）；只有开关、没有档位。
        assertEquals("SSH (external)", CliStore.defaultDisplayName("ssh", null))
        assertEquals(
            "OpenSSH 10.0p2 client (official Debian 13 package): ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent — run commands on remote hosts, transfer files, set up port forwarding, and let git use SSH; key-based authentication only, no interactive terminal, IPv4 only. About 5 MB to download and about 15 MB installed.",
            CliStore.defaultSummary("ssh"),
        )
        assertEquals("OpenSSH license (BSD-style) + dependency licenses in LICENSES/", CliStore.defaultLicense("ssh"))
        assertEquals("https://www.openssh.com/", CliStore.defaultUpstream("ssh"))
        assertEquals(5_505_680L, CliStore.defaultDownloadBytes("ssh"))
        assertEquals(15_933_391L, CliStore.defaultInstalledBytes("ssh"))
        assertEquals("The client uses little memory (64 MB reserved before launch); recommended for phones with 8 GB of RAM or more.", CliStore.defaultMemoryNote("ssh"))
    }

    @Test
    fun `the feedback row under updates names the author's email in both languages`() {
        // 设置 → 通用：更新卡片下面的「问题反馈」（用户 2026-12-17 定：只放一行说明，邮箱是作者给的）。中英两种语言邮箱一字不差。
        val email = "ttzz0012@163.com"
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("问题反馈", StringsSettings.GENERAL_FEEDBACK_TITLE)
        assertEquals("App 有什么问题，可以发邮件给作者：$email", StringsSettings.GENERAL_FEEDBACK_DESCRIPTION)
        AppLanguage.current = AppLanguage.EN_US
        try {
            assertEquals("Feedback", StringsSettings.GENERAL_FEEDBACK_TITLE)
            assertEquals("If something goes wrong with the app, you can email the author: $email", StringsSettings.GENERAL_FEEDBACK_DESCRIPTION)
        } finally {
            AppLanguage.current = AppLanguage.ZH_CN
        }
    }

    @Test
    fun `the r cards and dialogs are english and say switch only no modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"r","version":"4.5.1","hasAuth":false}]}""").available.single()
        assertEquals("About 86 MB download · About 146 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("R Projects (external)", detail.title)
        assertEquals("v4.5.1 · Official Linux build · GPL-2.0-or-later / GPL-3.0", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("r --slave --no-echo -f") && body.contains("r-script"))
        assertTrue(body, body.contains("Newer packages can't be installed"))
        assertTrue(body, body.contains("no display server"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “R Projects (external)”?", install.title)
        assertTrue(install.description, install.description.startsWith("Downloads about 86 MB over the network and takes about 146 MB once installed (the download is deleted automatically afterwards)."))
        assertTrue(install.description, install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_R + " It works as soon as it's installed"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("r", "R Projects (external)", "4.5.1", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “R Projects (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_R, remove.description)
    }

    @Test
    fun `the scientific computing cards and dialogs are english and say compute only no modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"octave","version":"6.2.0","hasAuth":false}]}""").available.single()
        assertEquals("About 40 MB download · About 112 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("Scientific Computing (external)", detail.title)
        assertEquals("v6.2.0 · Official Linux build · GPL-3.0-or-later", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("open-source software, not MATLAB"))
        assertTrue(body, body.contains("computes only and does not plot") && body.contains("csvwrite") && body.contains("matplotlib"))
        assertTrue(body, body.contains("octave --eval") && body.contains("octave script.m"))
        assertTrue(body, body.contains("no linprog") && body.contains("no Simulink"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “Scientific Computing (external)”?", install.title)
        assertTrue(install.description, install.description.startsWith("Downloads about 40 MB over the network and takes about 112 MB once installed (the download is deleted automatically afterwards)."))
        assertTrue(install.description, install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_OCTAVE + " It works as soon as it's installed"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("octave", "Scientific Computing (external)", "6.2.0", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “Scientific Computing (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_OCTAVE, remove.description)
    }

    @Test
    fun `the php cards and dialogs are english and say extensions no modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"php","version":"8.4.29","hasAuth":false}]}""").available.single()
        assertEquals("About 35 MB download · About 111 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("PHP (external)", detail.title)
        assertEquals("v8.4.29 · Official Linux build · PHP-3.01", detail.subtitle)
        // 清单的 memoryNote 已填（建议 8 GB），引擎没给时走离线兜底：有 Recommended device memory 那一节。
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("PHP 8.4.29") && body.contains("Debian 13"))
        assertTrue(body, body.contains("29 extensions") && body.contains("composer.phar") && body.contains("HTTPS certificate verification works"))
        assertTrue(body, body.contains("php script.php") && body.contains("php -r") && body.contains("php-fpm"))
        assertTrue(body, body.contains("mail()") && body.contains("System V IPC") && body.contains("FFI") && body.contains("mysqli"))
        assertEquals(
            "Recommended for phones with 8 GB of RAM or more.",
            detail.sections.first { it.heading == "Recommended device memory" }.paragraphs.single(),
        )
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “PHP (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 35 MB over the network and takes about 111 MB once installed (the download is deleted automatically afterwards). Recommended for phones with 8 GB of RAM or more. It works as soon as it's installed"),
        )
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        assertFalse(install.description, install.description.contains("  ")) // 句子之间只有一个空格

        // 引擎给了 memoryNote 时照引擎给的那句显示，不重复加空格。
        val withAdvice = item.copy(memoryNote = "Recommended for phones with 8 GB of RAM or more.")
        val adviceInstall = cliInstallConfirmDialog(withAdvice)
        assertTrue(
            adviceInstall.description,
            adviceInstall.description.contains("Recommended for phones with 8 GB of RAM or more. It works as soon as it's installed"),
        )
        val remove = cliRemoveConfirmDialog(CliStore.Tool("php", "PHP (external)", "8.4.29", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “PHP (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_PHP, remove.description)
    }

    @Test
    fun `the imagemagick cards and dialogs are english and explain two modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"imagemagick","version":"7.1.1","hasAuth":false}]}""").available.single()
        assertEquals("About 52 MB download · About 147 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("ImageMagick (external)", detail.title)
        assertEquals("v7.1.1 · Official Linux build · ImageMagick License", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("ImageMagick 7.1.1") && body.contains("Debian 13"))
        assertTrue(body, body.contains("TIFF / PSD / ICO / camera RAW") && body.contains("SVG-to-PNG") && body.contains("Ghostscript"))
        assertFalse(body.contains("TIFF / PSD / camera RAW / SVG / PDF"))
        assertTrue(body, body.contains("mogrify") && body.contains("montage") && body.contains("imagemagick convert in.png out.jpg"))
        assertFalse("详情正文不能教裸 magick 命令", Regex("(?<!image)magick\\b", RegexOption.IGNORE_CASE).containsMatchIn(body))
        assertTrue(body, body.contains("identify") && body.contains("stream"))
        assertTrue(body, body.contains("8 same-named shell wrapper functions") && body.contains("conjure") && body.contains("disabled by the security policy"))
        assertTrue(body, body.contains("name=imagemagick without program") && body.contains("program=convert"))
        assertTrue(body, body.contains("ordinary PDFs do not go to ImageMagick / Ghostscript first") && body.contains("complex post-processing") && body.contains("pdftoppm"))
        assertTrue(body, body.contains("network fetches (HTTPS and the like), pipes and @ files"))
        assertTrue(body, body.contains("dependency licenses in LICENSES/ in the install directory"))
        assertTrue(body, body.contains("As needed") && body.contains("Heavy jobs first"))
        assertTrue(body, body.contains("only decide whether the model uses the built-in tools or ImageMagick first"))
        assertTrue(body, body.contains("the installed files are the same either way"))
        assertEquals(
            "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
                .replace("{dlMb}", "52").replace("{instMb}", "147"),
            detail.sections.first { it.heading == "Disk space" }.paragraphs.single(),
        )
        assertEquals(
            "Recommended for phones with 8 GB of RAM or more.",
            detail.sections.first { it.heading == "Recommended device memory" }.paragraphs.single(),
        )
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “ImageMagick (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 52 MB over the network and takes about 147 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_IMAGEMAGICK + " It works as soon as it's installed"),
        )
        assertTrue(install.description, install.description.contains("defaults to “As needed”") && install.description.contains("“Heavy jobs first”"))
        assertFalse(install.description, install.description.contains("no modes"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("imagemagick", "ImageMagick (external)", "7.1.1", true, "necessary", emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “ImageMagick (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_IMAGEMAGICK, remove.description)
    }

    @Test
    fun `the dotnet cards and dialogs are english and say switch only microsoft source`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"dotnet","version":"10.0.405","hasAuth":false}]}""").available.single()
        assertEquals("About 237 MB download · About 689 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("C# (external)", detail.title)
        assertEquals("v10.0.405 · Official Linux build · MIT", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains(".NET 10 SDK") && body.contains("long-term support") && body.contains("November 2028"))
        assertTrue(body, body.contains("ASP.NET Core") && body.contains("ICU"))
        assertTrue(body, body.contains("OpenSSL and ICU licenses are in LICENSES/ in the install directory"))
        assertTrue(body, body.contains("dotnet new") && body.contains("dotnet build") && body.contains("dotnet test") && body.contains("dotnet publish"))
        assertTrue(body, body.contains("It compiles") && body.contains("run directly in the current workspace"))
        assertTrue(body, body.contains("NuGet") && body.contains("Huawei Cloud"))
        assertTrue(body, body.contains("single entry point, dotnet") && body.contains("dotnet <subcommand>"))
        assertTrue(body, body.contains("only from Microsoft's own servers") && body.contains("no mirror in China"))
        assertTrue(body, body.contains("no “As needed” / “Heavy jobs first” modes"))
        assertEquals(
            "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
                .replace("{dlMb}", "237").replace("{instMb}", "689"),
            detail.sections.first { it.heading == "Disk space" }.paragraphs.single(),
        )
        assertEquals(
            "Recommended for phones with 12 GB of RAM or more.",
            detail.sections.first { it.heading == "Recommended device memory" }.paragraphs.single(),
        )
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “C# (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 237 MB over the network and takes about 689 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_DOTNET),
        )
        assertTrue(install.description, install.description.contains("Downloads come only from Microsoft's own servers, with no mirror in China"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("dotnet", "C# (external)", "10.0.405", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “C# (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_DOTNET, remove.description)
    }

    @Test
    fun `the ssh cards and dialogs are english and explain key only ipv4 risks and switch only`() {
        AppLanguage.current = AppLanguage.EN_US
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"ssh","version":"10.0p2","hasAuth":false}]}""").available.single()
        assertEquals("SSH (external)", item.displayName)
        assertEquals("OpenSSH license (BSD-style) + dependency licenses in LICENSES/", item.license)
        assertEquals("The client uses little memory (64 MB reserved before launch); recommended for phones with 8 GB of RAM or more.", item.memoryNote)
        assertEquals("About 6 MB download · About 16 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("SSH (external)", detail.title)
        assertEquals("v10.0p2 · Official Linux build · OpenSSH license (BSD-style) + dependency licenses in LICENSES/", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("OpenSSH 10.0p2"))
        assertTrue(body, body.contains("18 packages") && body.contains("glibc 2.41"))
        assertTrue(body, body.contains("ssh runs commands on a remote host") && body.contains("scp / sftp transfer files"))
        assertTrue(body, body.contains("-L / -R / -D set up port forwarding"))
        assertTrue(body, body.contains("GIT_SSH_COMMAND / GIT_SSH_VARIANT=ssh"))
        assertTrue(body, body.contains("the main entry is ssh"))
        assertTrue(body, body.contains("no pseudo-terminal, so only key authentication works"))
        assertTrue(body, body.contains("IPv4 only"))
        assertTrue(body, body.contains("files/cli-home/ssh/.ssh"))
        assertTrue(body, body.contains("send the private key in the tool's home out via scp / sftp"))
        assertTrue(body, body.contains("restrict / from="))
        assertTrue(body, body.contains("on/off switch only, with no “As needed / Heavy jobs first” modes"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “SSH (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 6 MB over the network and takes about 16 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_SSH),
        )
        assertTrue(install.description, install.description.contains("the app has no built-in SSH, so it only has an on/off switch with no modes"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("ssh", "SSH (external)", "10.0p2", true, null, emptyList(), false, 0L, 15_933_391L, null))
        assertEquals("Delete “SSH (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_SSH, remove.description)
        assertTrue(remove.description, remove.description.contains("generated keys and known_hosts") && remove.description.contains("workspace"))
    }

    @Test
    fun `the ocr mode descriptions and fallback install notice are english`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals(
            "For the occasional image, let a vision-capable model look at it directly first; use OCR (external) only when you need stable line-by-line text with coordinates, or the model can't read it clearly.",
            CliStore.defaultModeShortDesc("ocr", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "Batch images, multi-page scans and repeated recognition go straight to OCR (external); a single image the model can read clearly can still be read by the model.",
            CliStore.defaultModeShortDesc("ocr", CliStore.MODE_HEAVY),
        )
        val available = CliStore.Available("ocr", "OCR (external)", "5.0.0a18", "", 0L, 0L, false, null, null, null)
        assertEquals(
            "“OCR (external)” (v5.0.0a18) is installed, and its skill is now available. It defaults to “As needed” and can be used right away.",
            CliStore.installSuccessNoticeFallback("ocr", available),
        )
        val tool = CliStore.parseList(
            """{"ok":true,"installed":[{"name":"ocr","version":"5.0.0a18","enabled":true,"modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":97807232}],"available":[]}""",
        ).tools.single()
        assertEquals(
            listOf(
                "As needed: For the occasional image, let a vision-capable model look at it directly first; use OCR (external) only when you need stable line-by-line text with coordinates, or the model can't read it clearly.",
                "Heavy jobs first: Batch images, multi-page scans and repeated recognition go straight to OCR (external); a single image the model can read clearly can still be read by the model.",
            ),
            cliModeExplanationLines(tool),
        )
        assertEquals(
            "“OCR (external)” (v5.0.0a18) is installed, and its skill is now available. It defaults to “As needed” and can be used right away.",
            CliStore.installSuccessNotice(tool),
        )
    }

    @Test
    fun `the ocr cards and dialogs are english and explain python prerequisite project deps and modes`() {
        AppLanguage.current = AppLanguage.EN_US
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"ocr","version":"5.0.0a18","hasAuth":false}]}""").available.single()
        assertEquals("OCR (external)", item.displayName)
        assertEquals("python", item.requires)
        assertEquals("python", item.runtime)
        assertEquals("About 93 MB download · About 94 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("OCR (external)", detail.title)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("PP-OCRv6 small"))
        assertTrue(body, body.contains("Python (external)") && body.contains("Python (external) must be installed and switched on first"))
        assertTrue(body, body.contains("167 MB") && body.contains("ocr-site"))
        assertTrue(body, body.contains("can't read PDFs directly"))
        assertTrue(body, body.contains("built-in pdftoppm") && body.contains("ordinary PDFs don't default to ImageMagick") && body.contains("PS / EPS"))
        assertFalse(body.contains("with document_screenshot or ImageMagick first"))
        assertTrue(body, body.contains("defaults to “As needed”") && body.contains("“Heavy jobs first”"))
        assertTrue(body, body.contains("deleting OCR doesn't delete each project's dependencies") && body.contains("Settings → Project Management → Dependencies"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “OCR (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 93 MB over the network and takes about 94 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_OCR),
        )
        assertTrue(install.description, install.description.contains("Python (external) must be installed and switched on first"))
        assertTrue(install.description, install.description.contains("defaults to “As needed”"))
        assertTrue(install.description, install.description.contains("deleting it doesn't delete each project's dependencies") && install.description.contains("Settings → Project Management → Dependencies"))
        val remove = cliRemoveConfirmDialog(
            CliStore.Tool("ocr", "OCR (external)", "5.0.0a18", true, "necessary", emptyList(), false, 0L, 97_807_232L, null, requires = "python", runtime = "python"),
        )
        assertEquals("Delete “OCR (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_OCR, remove.description)
        assertTrue(remove.description, remove.description.contains("ocr-site") && remove.description.contains("Settings → Project Management → Dependencies"))
        assertTrue(CliStore.removeSuccessNotice("ocr", "OCR (external)", broken = false).contains("ocr-site"))
    }

    @Test
    fun `the latex cards and dialogs are english and explain python prerequisite project deps and switch only`() {
        AppLanguage.current = AppLanguage.EN_US
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"latex","version":"2020.20210202-3","hasAuth":false}]}""").available.single()
        assertEquals("LaTeX (external)", item.displayName)
        assertEquals("python", item.requires)
        assertEquals("python", item.runtime)
        assertEquals("About 122 MB download · About 141 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("LaTeX (external)", detail.title)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("XeLaTeX") && body.contains("ctex") && body.contains("Fandol"))
        assertTrue(body, body.contains("Python (external)") && body.contains("Python (external) must be installed and switched on first"))
        assertTrue(body, body.contains("latex-texmf") && body.contains("87 MB") && body.contains("xelatex.fmt"))
        assertTrue(body, body.contains("tikz / pgf") && body.contains("biblatex") && body.contains("no way to install packages over the network"))
        assertTrue(body, body.contains("it just has a switch and no “As needed” / “Heavy jobs first” modes"))
        assertTrue(body, body.contains("deleting LaTeX doesn't delete each project's dependencies") && body.contains("Settings → Project Management → Dependencies"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “LaTeX (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 122 MB over the network and takes about 141 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_LATEX),
        )
        assertTrue(install.description, install.description.contains("Python (external) must be installed and switched on first"))
        assertTrue(install.description, install.description.contains("it just has a switch and no modes"))
        assertTrue(install.description, install.description.contains("deleting it doesn't delete each project's dependencies") && install.description.contains("Settings → Project Management → Dependencies"))
        val remove = cliRemoveConfirmDialog(
            CliStore.Tool("latex", "LaTeX (external)", "2020.20210202-3", true, null, emptyList(), false, 0L, 147_734_115L, null, requires = "python", runtime = "python"),
        )
        assertEquals("Delete “LaTeX (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_LATEX, remove.description)
        assertTrue(remove.description, remove.description.contains("latex-texmf") && remove.description.contains("Settings → Project Management → Dependencies"))
        assertTrue(CliStore.removeSuccessNotice("latex", "LaTeX (external)", broken = false).contains("latex-texmf"))
    }

    @Test
    fun `the sqlline cards and dialogs are english and explain jdk prerequisite and two modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小、许可、内存建议都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"sqlline","version":"1.12.0","hasAuth":false}]}""").available.single()
        assertEquals("jdk", item.requires)
        assertEquals("jdk", item.runtime)
        assertEquals("BSD-3-Clause (SQLLine, JLine) + Apache-2.0 (sqlite-jdbc, jansi, JNA) + GPL-2.0 with FOSS License Exception (mysql-connector-j) + BSD-2-Clause (postgresql)", item.license)
        assertEquals("Recommended for phones with 12 GB of RAM or more.", item.memoryNote)
        assertEquals("About 19 MB download · About 20 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("SQLLine (external)", detail.title)
        assertEquals("v1.12.0 · Official Linux build · BSD-3-Clause (SQLLine, JLine) + Apache-2.0 (sqlite-jdbc, jansi, JNA) + GPL-2.0 with FOSS License Exception (mysql-connector-j) + BSD-2-Clause (postgresql)", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("SQLLine 1.12.0") && body.contains("all-dependencies jar"))
        assertTrue(body, body.contains("Apache Hive's Beeline"))
        assertTrue(body, body.contains("!tables") && body.contains("!columns") && body.contains("run SQL in batches"))
        assertTrue(body, body.contains("table / csv / tsv / json") && body.contains(".sql scripts"))
        assertTrue(body, body.contains(".sqlite / .db") && body.contains("the built-in Python's sqlite3"))
        assertTrue(body, body.contains("cli_run") && body.contains("-e") && body.contains("non-interactively"))
        assertTrue(body, body.contains("single entry point, sqlline"))
        assertTrue(body, body.contains("Three pure-Java JDBC drivers are bundled") && body.contains("SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15)"))
        assertTrue(body, body.contains("connect to MySQL / PostgreSQL over JDBC"))
        assertFalse(body, body.contains("only the SQLite driver"))
        assertTrue(body, body.contains("no CSV import") && body.contains("current workspace"))
        assertTrue(body, body.contains("JDK (external) must be installed and switched on first"))
        assertTrue(body, body.contains("delete it before deleting the JDK"))
        assertTrue(body, body.contains("defaulting to “As needed”") && body.contains("“Heavy jobs first”"))
        assertTrue(body, body.contains("only decide whether the model uses the built-in tool or SQLLine first"))
        assertEquals(
            "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
                .replace("{dlMb}", "19").replace("{instMb}", "20"),
            detail.sections.first { it.heading == "Disk space" }.paragraphs.single(),
        )
        assertEquals(
            "Recommended for phones with 12 GB of RAM or more.",
            detail.sections.first { it.heading == "Recommended device memory" }.paragraphs.single(),
        )
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “SQLLine (external)”?", install.title)
        assertTrue(
            install.description,
            install.description.startsWith("Downloads about 19 MB over the network and takes about 20 MB once installed (the download is deleted automatically afterwards). " + StringsSettings.CLI_MEMORY_ADVICE_SQLINE + " It works as soon as it's installed"),
        )
        assertTrue(install.description, install.description.contains("JDK (external) must be installed and switched on first"))
        assertTrue(install.description, install.description.contains("defaults to “As needed”"))
        assertFalse(install.description, install.description.contains("no modes"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("sqlline", "SQLLine (external)", "1.12.0", true, "necessary", emptyList(), false, 0L, 1000L, null, requires = "jdk", runtime = "jdk"))
        assertEquals("Delete “SQLLine (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_SQLINE, remove.description)
        assertTrue(remove.description, remove.description.contains("JDK (external)") && remove.description.contains("workspace"))
    }

    @Test
    fun `the sub option titles and hints follow the parent in both languages`() {
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("{name} 的可选扩展", StringsSettings.CLI_SUBOPTION_TITLE)
        assertEquals("需要先打开 {name}才能使用", StringsSettings.CLI_SUBOPTION_NEEDS_PARENT)
        assertEquals("建议 12 GB 内存及以上的手机使用。", StringsSettings.CLI_MEMORY_ADVICE_SQLINE)
        val zhJdkDetail = cliToolDetail(CliStore.Available("jdk", "JDK（外置）", "21.0.13.1", "", 206_031_041L, 362_366_641L, false, null, null, null))
        assertTrue(zhJdkDetail.sections.flatMap { it.paragraphs }.joinToString("\n").contains("装好之后，还可以在它底下加装 SQLLine（外置）"))
        // JDK 装着但关着时，标题和子项提示按 JDK 生成。
        val zhPage = parseCliListToPageModel(
            """{"ok":true,"installed":[{"name":"jdk","version":"21.0.13.1","enabled":false,"modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":362366641}],"available":[{"name":"sqlline","version":"1.12.0","hasAuth":false}]}""",
        )
        val zhJdkCard = zhPage.installedCards.single()
        assertEquals("JDK 的可选扩展", zhJdkCard.subOptionTitle)
        assertEquals("需要先打开 JDK（外置）才能使用", zhJdkCard.subOptions.single().hint)
        assertEquals("SQLLine（外置）", zhJdkCard.subOptions.single().available?.displayName)

        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Optional add-ons for {name}", StringsSettings.CLI_SUBOPTION_TITLE)
        assertEquals("Switch on {name} first to use it", StringsSettings.CLI_SUBOPTION_NEEDS_PARENT)
        assertEquals("Recommended for phones with 12 GB of RAM or more.", StringsSettings.CLI_MEMORY_ADVICE_SQLINE)
        val enJdkDetail = cliToolDetail(CliStore.Available("jdk", "JDK (external)", "21.0.13.1", "", 206_031_041L, 362_366_641L, false, null, null, null))
        assertTrue(enJdkDetail.sections.flatMap { it.paragraphs }.joinToString("\n").contains("After installing it, you can add SQLLine (external) underneath it"))
        // JDK 装着但关着时，子项上挂着英文提示。
        val page = parseCliListToPageModel(
            """{"ok":true,"installed":[{"name":"jdk","version":"21.0.13.1","enabled":false,"modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":362366641}],"available":[{"name":"sqlline","version":"1.12.0","hasAuth":false}]}""",
        )
        val jdkCard = page.installedCards.single()
        assertEquals("Optional add-ons for JDK", jdkCard.subOptionTitle)
        assertEquals("Switch on JDK (external) first to use it", jdkCard.subOptions.single().hint)
        assertEquals("SQLLine (external)", jdkCard.subOptions.single().available?.displayName)

        // Python 父工具同样动态生成（两个子项 ocr / latex 共用同一句父工具提示）。
        val pythonPage = parseCliListToPageModel(
            """{"ok":true,"installed":[{"name":"python","version":"3.13.18","enabled":false,"modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}],"available":[{"name":"ocr","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"},{"name":"latex","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}]}""",
        )
        val pythonCard = pythonPage.installedCards.single()
        assertEquals("Python (external)", pythonCard.displayName)
        assertEquals("Optional add-ons for Python", pythonCard.subOptionTitle)
        assertEquals(listOf("ocr", "latex"), pythonCard.subOptions.map { it.item?.name })
        assertTrue(pythonCard.subOptions.all { it.hint == "Switch on Python (external) first to use it" })
    }

    @Test
    fun `the dart cards and dialogs are english and say switch only no modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"dart","version":"3.13.7","hasAuth":false}]}""").available.single()
        assertEquals("About 226 MB download · About 644 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("Dart (external)", detail.title)
        assertEquals("v3.13.7 · Official Linux build · BSD-3-Clause", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “Dart (external)”?", install.title)
        assertTrue(install.description, install.description.startsWith("Downloads about 226 MB over the network and takes about 644 MB once installed (the download is deleted automatically afterwards)."))
        assertTrue(install.description, install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_DART + " It works as soon as it's installed"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("dart", "Dart (external)", "3.13.7", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “Dart (external)”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_DART, remove.description)
    }

    @Test
    fun `the default mode is marked once in english`() {
        AppLanguage.current = AppLanguage.EN_US
        val necessary = CliStore.defaultModeOption(CliStore.MODE_NECESSARY)
        assertEquals("As needed", necessary.name)
        assertEquals("As needed (default)", necessary.label)
        assertEquals("Heavy jobs first", CliStore.defaultModeOption(CliStore.MODE_HEAVY).label)
        assertEquals(
            "Switched to “As needed”. Tasks already open can see the tool list; new tasks use the new mode automatically.",
            CliStore.modeChangedNotice(necessary),
        )
    }

    @Test
    fun `a mode list sent as ids gets english names and descriptions`() {
        AppLanguage.current = AppLanguage.EN_US
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "python", "version": "3.13.18", "enabled": true, "mode": "necessary", "modes": ["necessary", "heavy"],
                  "hasAuth": false, "homeBytes": 0, "installedBytes": 78643200 }
              ],
              "available": [ { "name": "jdk", "version": "21.0.13.1", "hasAuth": false } ]
            }
        """.trimIndent()
        val snapshot = CliStore.parseList(json)
        val tool = snapshot.tools.single()
        assertEquals("Python (external)", tool.displayName)
        assertEquals(listOf("As needed (default)", "Heavy jobs first"), tool.modes.map { it.label })
        assertEquals(listOf(true, false), tool.modes.map { it.isDefault })
        assertEquals(
            "Installing packages, minutes-long data processing and long scripts go straight to the external one; small jobs still use the built-in one.",
            tool.modes[1].shortDesc,
        )
        val jdk = snapshot.available.single()
        assertEquals("JDK (external)", jdk.displayName)
        assertEquals(CliStore.defaultSummary("jdk"), jdk.description)
    }

    @Test
    fun `the install and remove notices are english with the version filled in`() {
        AppLanguage.current = AppLanguage.EN_US
        val libtv = CliStore.Tool("libtv", "libtv", "1.2.0", true, null, emptyList(), true, 0L, 1000L, null)
        assertEquals(
            "“libtv” (v1.2.0) is installed, and its skill is now available. You can use it right away; for the first use, ask the model to start the sign-in for you.",
            CliStore.installSuccessNotice(libtv),
        )
        // 没有版本号就不带括号，句子照样连得上。
        val rust = CliStore.Tool("rust", "rust", "", true, null, emptyList(), false, 0L, 1000L, null)
        assertEquals("“rust” is installed, and its skill is now available. You can use it right away.", CliStore.installSuccessNotice(rust))
        assertEquals(
            "“Rust (external)” is installed, and its skill is now available. You can use it right away.",
            CliStore.installSuccessNoticeFallback("rust", CliStore.Available("rust", "Rust (external)", "", "", 0L, 0L, false, null, null, null)),
        )
        assertEquals(
            "Deleted “JDK (external)”: the program and its skill are cleared. The project-level JDK 17 is unaffected; reinstall it any time you need it later.",
            CliStore.removeSuccessNotice("jdk", "JDK (external)", broken = false),
        )
        assertEquals("Cleared the stale record for “old”.", CliStore.removeSuccessNotice("old", "old", broken = true))
        assertEquals(
            "Cleared the login credentials and cache for “libtv”: the program is still there, so there's no need to reinstall, but you'll have to sign in again next time.",
            CliStore.clearHomeSuccessNotice("libtv"),
        )
    }

    @Test
    fun `the cli error messages are english`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals(
            "Installation failed and the partial files were cleaned up. Check your network connection or free up storage, then try again.",
            CliStore.installFailureMessage(null),
        )
        assertEquals("Couldn't reach the engine's CLI service. Try again later.", CliStore.friendlyError("java.net.ConnectException: Failed to connect", CliStore.LOAD_FAILED))
        assertEquals("Timed out waiting for the engine to respond. Try again later.", CliStore.friendlyError("java.net.SocketTimeoutException: Read timed out", CliStore.LOAD_FAILED))
        // 引擎给的、不是技术话的报错原样留着（它按自己的语言给）。
        assertEquals("存储空间不够，请清理后再试。", CliStore.friendlyError("存储空间不够，请清理后再试。", CliStore.INSTALL_FAILED_FALLBACK))
        assertEquals("The CLI service isn't up (the engine has just started, or this build doesn't include it)", CliStore.SERVICE_UNAVAILABLE)
    }

    // ── 设置 → CLI：卡片、确认框、进度（CliLogic.kt）──────────────────────────

    @Test
    fun `the installed and available cards are english`() {
        AppLanguage.current = AppLanguage.EN_US
        val libtv = CliStore.Tool("libtv", "libtv", "1.2.0", true, null, emptyList(), true, 2_097_152L, 72_351_744L, "2026-12-14T08:00:00.000Z")
        // 「装于」写的是按设备时区算的当地日期，写法跟界面语言（日期那块的用例见 CliInstalledDateTest）。
        assertEquals("${formatBytes(libtv.totalBytes)} in total · Credentials & cache ${formatBytes(libtv.homeBytes)} · Installed ${cliInstalledDate(libtv.installedAt, language = AppLanguage.EN_US)}", cliInstalledMetaLine(libtv))
        val signedOut = libtv.copy(homeBytes = 0L, installedAt = null)
        assertEquals("${formatBytes(signedOut.totalBytes)} in total · Not signed in", cliInstalledMetaLine(signedOut))
        assertEquals("About 27 MB download · About 75 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(python))
        val libtvAvailable = CliStore.Available("libtv", "libtv", "1.2.0", "", 27_907_178L, 72_351_744L, true, null, null, null)
        assertEquals("About 27 MB download · About 69 MB installed · Sign-in required · Tap for details", cliAvailableFooterLine(libtvAvailable))
    }

    @Test
    fun `the install confirm dialog puts the sizes and the memory advice in the english sentence`() {
        AppLanguage.current = AppLanguage.EN_US
        val dialog = cliInstallConfirmDialog(python)
        assertFalse(dialog.danger)
        assertEquals("Install “Python (external)”?", dialog.title)
        assertEquals("Install", dialog.confirmLabel)
        assertTrue(dialog.description, dialog.description.startsWith("Downloads about 27 MB over the network and takes about 75 MB for the installation itself"))
        // 内存建议（另一条词条）填在 {advice} 的位子上，后面照常接下一句。
        assertTrue(dialog.description, dialog.description.contains(StringsSettings.CLI_MEMORY_ADVICE_PYTHON + " It works as soon as it's installed"))
        assertTrue(dialog.description, dialog.description.contains("defaults to “As needed”"))
        assertFalse(dialog.description, dialog.description.contains("省着用"))

        // 没写专门介绍的工具：没有内存建议时两段直接接上，中间只空一格（curl 的下载 7,598,696 字节向上取整是 8 MB）。
        val plain = CliStore.Available("curl", "curl", "7.74.0", "", 7_598_696L, 15L * 1024 * 1024, false, null, null, null)
        assertEquals(
            "Downloads about 8 MB over the network and takes about 15 MB once installed (the download is deleted automatically afterwards)." +
                " It works as soon as it's installed, with no engine restart; a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted.",
            cliInstallConfirmDialog(plain).description,
        )
        val withNote = plain.copy(memoryNote = "Recommended for phones with 12 GB of RAM or more.")
        assertEquals(
            "Downloads about 8 MB over the network and takes about 15 MB once installed (the download is deleted automatically afterwards). " +
                "Recommended for phones with 12 GB of RAM or more. It works as soon as it's installed, with no engine restart; a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted.",
            cliInstallConfirmDialog(withNote).description,
        )
        assertFalse(cliInstallConfirmDialog(withNote).description.contains("afterwards).Recommended"))
        assertFalse(cliInstallConfirmDialog(withNote).description.contains("  ")) // 句子之间只有一个空格
    }

    @Test
    fun `the remove confirm dialog is english`() {
        AppLanguage.current = AppLanguage.EN_US
        val libtv = CliStore.Tool("libtv", "libtv", "1.2.0", true, null, emptyList(), true, 100L, 1000L, null)
        val dialog = cliRemoveConfirmDialog(libtv)
        assertEquals("Delete “libtv”?", dialog.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_LIBTV, dialog.description)
        assertEquals("Delete", dialog.confirmLabel)
        assertTrue(dialog.danger)
        // 不需要登录、没写专门介绍的工具：名字填进那句话里。
        val other = CliStore.Tool("custom", "Custom", "1.0.0", true, null, emptyList(), false, 0L, 1000L, null)
        assertEquals("This deletes the “Custom” program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected.", cliRemoveConfirmDialog(other).description)
    }

    @Test
    fun `the install progress and the busy conflict text are english`() {
        AppLanguage.current = AppLanguage.EN_US
        val downloading = CliStore.InstallJob("ffmpeg", CliStore.PHASE_DOWNLOAD, 27_256_880L, 54_513_760L, null)
        assertEquals("Downloading “ffmpeg”: ${formatBytes(27_256_880L)} / ${formatBytes(54_513_760L)} (50%)", cliInstallProgressText(downloading, "ffmpeg"))
        assertEquals("Downloading “ffmpeg”: ${formatBytes(5L * 1024 * 1024)} downloaded", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_DOWNLOAD, 5L * 1024 * 1024, 0L, null), "ffmpeg"))
        assertEquals("Connecting to download “ffmpeg”…", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), "ffmpeg"))
        assertEquals("Verifying the checksum for “ffmpeg”…", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_VERIFY, 0L, 0L, null), "ffmpeg"))
        assertEquals("Extracting “ffmpeg”…", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_UNPACK, 0L, 0L, null), "ffmpeg"))
        assertEquals("Installing “ffmpeg” and setting up its skill…", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_SWAP, 0L, 0L, null), "ffmpeg"))
        assertEquals("“ffmpeg” is installed", cliInstallProgressText(CliStore.InstallJob("ffmpeg", CliStore.PHASE_DONE, 0L, 0L, null), "ffmpeg"))
        assertEquals(
            "“ffmpeg” is being installed. Wait for it to finish; only one install can run at a time.",
            cliBusyInstallConflictText(downloading, listOf(CliStore.Available("ffmpeg", "ffmpeg", "9.1", "", 0L, 0L, false, null, null, null)), emptyList()),
        )
        // 下载总时限：dotnet 20 分钟，ocr 15 分钟，latex 30 分钟，其它工具 10 分钟。
        assertEquals(
            "Large packages may take up to 20 minutes to download; the download is deleted automatically once the checksum is verified and the tool is installed.",
            cliJobBanner(CliStore.InstallJob("dotnet", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "Large packages may take up to 15 minutes to download; the download is deleted automatically once the checksum is verified and the tool is installed.",
            cliJobBanner(CliStore.InstallJob("ocr", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "Large packages may take up to 30 minutes to download; the download is deleted automatically once the checksum is verified and the tool is installed.",
            cliJobBanner(CliStore.InstallJob("latex", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "Large packages may take up to 10 minutes to download; the download is deleted automatically once the checksum is verified and the tool is installed.",
            cliJobBanner(CliStore.InstallJob("php", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        // 列表里带 downloadTimeoutMs（毫秒）时优先用它。
        val ocrWithTimeout = CliStore.Available(
            "ocr", "OCR (external)", "5.0.0a18", "", 0L, 0L, false, null, null, null,
            requires = "python", runtime = "python", downloadTimeoutMs = 25 * 60_000L,
        )
        assertTrue(
            cliJobBanner(CliStore.InstallJob("ocr", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), listOf(ocrWithTimeout), emptyList())
                .hintText.contains("25 minutes"),
        )
        val parsedTimeout = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"latex","version":"2020.20210202-3","downloadTimeoutMs":1800000}]}""",
        ).available.single()
        assertEquals(1_800_000L, parsedTimeout.downloadTimeoutMs)
    }

    // ── 项目依赖：带数量的那一句走单复数 ────────────────────────────────────────

    @Test
    fun `the last scan line uses the singular for one project in english`() {
        // 词条是取值的时候才查语言，所以要先切语言再读。
        AppLanguage.current = AppLanguage.EN_US
        val one = StringsSettings.DEP_LAST_SCAN_ONE
        val many = StringsSettings.DEP_LAST_SCAN
        assertEquals("Last scan: 12:00:00 (1 project)", plural(1, one, many).replace("{time}", "12:00:00"))
        assertEquals("Last scan: 12:00:00 (3 projects)", plural(3, one, many).replace("{time}", "12:00:00"))
        // 中文两条写出来一样：数量是 1 也还是「共 1 个项目」。
        AppLanguage.current = AppLanguage.ZH_CN
        val oneZh = StringsSettings.DEP_LAST_SCAN_ONE
        val manyZh = StringsSettings.DEP_LAST_SCAN
        assertEquals("上次扫描：12:00:00（共 1 个项目）", plural(1, oneZh, manyZh).replace("{time}", "12:00:00"))
        assertEquals("上次扫描：12:00:00（共 3 个项目）", plural(3, oneZh, manyZh).replace("{time}", "12:00:00"))
    }

    // ── 无线调试、NAS、检查更新、应用文档：引擎和数据层回给界面的话 ──────────────

    @Test
    fun `the pairing notices are english`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Connected to 小米平板 5. The model can now control it from the conversation.", AdbwForm.pairNotice(ok = true, error = "", warning = "", model = "小米平板 5", connected = true))
        assertEquals("Connected to that device. The model can now control it from the conversation.", AdbwForm.pairNotice(ok = true, error = "", warning = "", model = "", connected = true))
        val pending = AdbwForm.pairNotice(ok = true, error = "", warning = "No usable port.", model = "", connected = false)
        assertEquals(
            "Pairing succeeded, but it isn't connected yet.\nNo usable port.\nLater, ask the model to connect once; or check that “Wireless debugging” is on, on that device, and that it's on the same Wi-Fi as this phone.",
            pending,
        )
        assertEquals("Pairing failed. Reopen the pairing window on the other device and try again.", AdbwForm.pairNotice(ok = false, error = "", warning = "", model = "", connected = false))
    }

    @Test
    fun `data layer messages shown in the interface are english`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("The address must start with http:// or https://", (runCatching { NasClient.baseOf("ftp://192.168.1.5") }.exceptionOrNull() as NasClient.NasError).message)
        assertEquals("http://192.168.1.5:8787", NasClient.baseOf("192.168.1.5"))
        try {
            UpdateStore.parseManifest("[]")
            fail("「[]」应该被当成坏清单")
        } catch (expected: UpdateError) {
            assertEquals("Update check failed: the server didn't return a valid manifest", expected.message)
        }
        assertEquals("New version", UpdateStore.parseManifest("""{"versionCode":2,"apkUrl":"https://example.com/a.apk"}""")!!.versionName)
    }

    @Test
    fun `app document deletions are refused with the english reason`() {
        AppLanguage.current = AppLanguage.EN_US
        val workspaces = temporary.newFolder("workspaces")
        val workspace = temporary.newFolder("workspaces", "ws-1a2b3c4d")
        assertEquals("Not a relative path inside the workspace", deleteAppDoc(workspaces, workspace, "../outside").error)
        assertEquals("Version history (.git) is protected", deleteAppDoc(workspaces, workspace, ".git/config").error)
        assertEquals("Clean up dependencies in “Project Management”", deleteAppDoc(workspaces, workspace, "node_modules/left-pad").error)
        assertEquals("A task is running in this workspace", deleteAppDoc(workspaces, workspace, "notes.txt") { true }.error)
    }

    // ── 整张英文表 ─────────────────────────────────────────────────────────────

    @Test
    fun `no entry leaks Chinese in English mode apart from the app name`() {
        AppLanguage.current = AppLanguage.EN_US
        val cjk = Regex("[\u3400-\u9fff]")
        // 涂鸦打工人 是 App 的名字，英文里也照写。
        val leaks = StringsSettings::class.java.declaredMethods
            .filter { it.name.startsWith("get") && it.parameterCount == 0 && it.returnType == String::class.java }
            .map { it.name.removePrefix("get") to (it.invoke(StringsSettings) as String).replace("涂鸦打工人", "").replace("涂鸦zcode", "") }
            .filter { (_, value) -> cjk.containsMatchIn(value) }
        assertTrue("英文下还露着中文：$leaks", leaks.isEmpty())
    }
}
