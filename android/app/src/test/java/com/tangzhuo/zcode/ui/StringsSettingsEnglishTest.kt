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
import com.tangzhuo.zcode.ui.settings.cliRemoveConfirmDialog
import com.tangzhuo.zcode.ui.settings.cliToolDetail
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
        // R 的名字不带「(external)」；简介和引擎英文表里的 catalog.r.description 逐字一样。
        assertEquals("R Projects", CliStore.defaultDisplayName("r", null))
        assertEquals(
            "R 4.5.1 (CRAN's official Debian 11 package): statistical computing, data processing, modeling, and plotting (png / svg / pdf); comes with base and 15 recommended packages; newer versions of packages cannot be installed (no compiler).",
            CliStore.defaultSummary("r"),
        )
        // Octave 在界面上叫 Scientific Computing（和引擎英文表的 catalog.octave.displayName 一样）；简介和 catalog.octave.description 逐字一样。
        assertEquals("Scientific Computing", CliStore.defaultDisplayName("octave", null))
        assertEquals(
            "GNU Octave 6.2.0 (open source, not MATLAB; largely MATLAB-compatible syntax): matrices, linear systems, FFT, fitting and other numerical computing; it computes only and does not plot — save the results as CSV and plot them with Python.",
            CliStore.defaultSummary("octave"),
        )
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
        assertEquals("R Projects", detail.title)
        assertEquals("v4.5.1 · Official Linux build · GPL-2.0-or-later / GPL-3.0", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("r --slave --no-echo -f") && body.contains("r-script"))
        assertTrue(body, body.contains("Newer packages can't be installed"))
        assertTrue(body, body.contains("no display server"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “R Projects”?", install.title)
        assertTrue(install.description, install.description.startsWith("Downloads about 86 MB over the network and takes about 146 MB once installed (the download is deleted automatically afterwards)."))
        assertTrue(install.description, install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_R + " It works as soon as it's installed"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("r", "R Projects", "4.5.1", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “R Projects”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_R, remove.description)
    }

    @Test
    fun `the scientific computing cards and dialogs are english and say compute only no modes`() {
        AppLanguage.current = AppLanguage.EN_US
        // 引擎只报了名字和版本：显示名、简介、大小都从离线默认表补，跟着界面语言走。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"octave","version":"6.2.0","hasAuth":false}]}""").available.single()
        assertEquals("About 40 MB download · About 112 MB installed · No sign-in needed · Tap for details", cliAvailableFooterLine(item))
        val detail = cliToolDetail(item)
        assertEquals("Scientific Computing", detail.title)
        assertEquals("v6.2.0 · Official Linux build · GPL-3.0-or-later", detail.subtitle)
        assertEquals(listOf("What it is", "What it can do", "Disk space", "Recommended device memory", "Sign-in"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body, body.contains("open-source software, not MATLAB"))
        assertTrue(body, body.contains("computes only and does not plot") && body.contains("csvwrite") && body.contains("matplotlib"))
        assertTrue(body, body.contains("octave --eval") && body.contains("octave script.m"))
        assertTrue(body, body.contains("no linprog") && body.contains("no Simulink"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("Install “Scientific Computing”?", install.title)
        assertTrue(install.description, install.description.startsWith("Downloads about 40 MB over the network and takes about 112 MB once installed (the download is deleted automatically afterwards)."))
        assertTrue(install.description, install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_OCTAVE + " It works as soon as it's installed"))
        assertTrue(install.description, install.description.contains("no modes"))
        assertFalse(install.description, install.description.contains("As needed"))
        val remove = cliRemoveConfirmDialog(CliStore.Tool("octave", "Scientific Computing", "6.2.0", true, null, emptyList(), false, 0L, 1000L, null))
        assertEquals("Delete “Scientific Computing”?", remove.title)
        assertEquals(StringsSettings.CLI_REMOVE_DESC_OCTAVE, remove.description)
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
        assertTrue(cliInstallConfirmDialog(withNote).description.contains("afterwards).Recommended for phones with 12 GB of RAM or more. It works"))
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
        // 涂鸦zcode 是 App 的名字，英文里也照写。
        val leaks = StringsSettings::class.java.declaredMethods
            .filter { it.name.startsWith("get") && it.parameterCount == 0 && it.returnType == String::class.java }
            .map { it.name.removePrefix("get") to (it.invoke(StringsSettings) as String).replace("涂鸦zcode", "") }
            .filter { (_, value) -> cjk.containsMatchIn(value) }
        assertTrue("英文下还露着中文：$leaks", leaks.isEmpty())
    }
}
