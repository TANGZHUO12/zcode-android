package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.engine.EngineController
import com.tangzhuo.zcode.ui.StringsSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** 「设置 → CLI」纯逻辑单测：列表 JSON 归一化、老用户兜底、按钮显隐、两档文案、确认框、进度和报错脱敏。 */
class CliLogicTest {

    @Test
    fun `legacy libtv record without enabled or hasAuth stays enabled with auth fallback`() {
        // 模拟 1.6.6 老用户：注册表和 /cli/list 里没有 enabled / hasAuth / displayName / modes，大小字段是旧的 bytes。
        val legacyJson = """
            {
              "installed": [
                {
                  "name": "libtv",
                  "version": "1.2.0",
                  "kind": "glibc",
                  "bytes": 72351744,
                  "homeBytes": 0,
                  "installedAt": "2026-12-13T10:20:30.000Z"
                }
              ],
              "broken": ["broken-old"],
              "installable": [
                {
                  "name": "python",
                  "version": "3.13.18",
                  "description": "独立的命令行 Python 3.13，自带 pip，可按项目装第三方包。"
                }
              ]
            }
        """.trimIndent()

        val page = parseCliListToPageModel(legacyJson)
        assertEquals(1, page.installedCards.size)
        val libtv = page.installedCards.single()
        assertTrue(libtv.enabled)
        assertNull(libtv.disabledHint)
        assertEquals("libtv", libtv.displayName)
        assertEquals("v1.2.0", libtv.versionLabel)
        assertTrue(libtv.showClearLogin)
        assertFalse(libtv.clearLoginEnabled) // homeBytes == 0 时置灰
        assertFalse(libtv.showModeSelector) // libtv 无 modes，不显示使用方式
        assertTrue(libtv.metaLine.contains("还没登录"))
        // 「装于」写的是当地日期（时刻 10:20Z 在东八区还是当天），写法跟界面语言的日期格式。
        assertTrue(libtv.metaLine.contains("装于 2026年12月13日"))

        // 1.6.6 顶层 broken 数组兼容
        assertEquals(1, page.brokenCards.size)
        assertEquals("broken-old", page.brokenCards.single().displayName)
        assertEquals("清除记录", page.brokenCards.single().actionLabel)

        // 1.6.6 installable 字段兼容 + python 的 hasAuth 兜底为 false
        assertEquals(1, page.availableCards.size)
        val pyAvail = page.availableCards.single()
        assertEquals("Python（外置）", pyAvail.displayName)
        assertFalse(pyAvail.item.hasAuth)
        assertEquals("下载约 27 MB · 装好约 75 MB · 不用登录 · 点开看介绍", pyAvail.footerLine)
    }

    @Test
    fun `enabled defaults to true when missing null or non-boolean and false only for strict false`() {
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "libtv", "version": "1.2.0", "installedBytes": 1024 },
                { "name": "python", "version": "3.13.18", "enabled": null, "installedBytes": 1024 },
                { "name": "ffmpeg", "version": "n9.1-7-gb19b76de55", "enabled": "false", "installedBytes": 1024 },
                { "name": "disabled-tool", "version": "1.0.0", "enabled": false, "installedBytes": 1024 }
              ],
              "available": [],
              "job": null
            }
        """.trimIndent()

        val snapshot = CliStore.parseList(json)
        val byName = snapshot.tools.associateBy { it.name }
        assertTrue(byName.getValue("libtv").enabled)
        assertTrue(byName.getValue("python").enabled)
        assertTrue(byName.getValue("ffmpeg").enabled)
        assertFalse(byName.getValue("disabled-tool").enabled)

        // hasAuth 兜底只对 libtv 为 true，其余全部为 false
        assertTrue(byName.getValue("libtv").hasAuth)
        assertFalse(byName.getValue("python").hasAuth)
        assertFalse(byName.getValue("ffmpeg").hasAuth)
        assertFalse(byName.getValue("disabled-tool").hasAuth)

        // ffmpeg 版本号按规格显示为 9.1
        assertEquals("9.1", byName.getValue("ffmpeg").version)
    }

    @Test
    fun `full 1_6_7 list response maps installed broken available and mode selector rules`() {
        val json = """
            {
              "ok": true,
              "installed": [
                {
                  "name": "libtv",
                  "displayName": "libtv",
                  "version": "1.2.0",
                  "enabled": true,
                  "mode": null,
                  "modes": [],
                  "hasAuth": true,
                  "homeBytes": 4096,
                  "installedBytes": 72351744,
                  "installedAt": "2026-12-14T08:00:00.000Z",
                  "broken": false
                },
                {
                  "name": "python",
                  "displayName": "Python（外置）",
                  "version": "3.13.18",
                  "enabled": true,
                  "mode": "heavy",
                  "modes": [
                    { "id": "necessary", "label": "省着用（默认）", "shortDesc": "平时用内置 Python，做不了再找外置。" },
                    { "id": "heavy", "label": "大活优先", "shortDesc": "装包、跑几分钟的数据处理和长脚本直接走外置，小活仍走内置。" }
                  ],
                  "hasAuth": false,
                  "homeBytes": 0,
                  "installedBytes": 78643200,
                  "installedAt": "2026-12-14T09:00:00.000Z",
                  "broken": false
                },
                {
                  "name": "ffmpeg",
                  "displayName": "ffmpeg",
                  "version": "n9.1-7-gb19b76de55",
                  "enabled": false,
                  "mode": "necessary",
                  "modes": ["necessary", "heavy"],
                  "hasAuth": false,
                  "homeBytes": 2048,
                  "installedBytes": 136314880,
                  "installedAt": "2026-12-14T10:00:00.000Z",
                  "broken": false
                },
                {
                  "name": "corrupted",
                  "displayName": "损坏工具",
                  "broken": true
                }
              ],
              "available": [],
              "job": null
            }
        """.trimIndent()

        val page = parseCliListToPageModel(json)
        assertEquals(3, page.installedCards.size)
        assertEquals(1, page.brokenCards.size)
        assertTrue(page.showAllInstalledNote)

        // libtv：有清除登录（已登录故可点），无使用方式
        val libtv = page.installedCards[0]
        assertTrue(libtv.showClearLogin)
        assertTrue(libtv.clearLoginEnabled)
        assertFalse(libtv.showModeSelector)
        assertTrue(libtv.metaLine.contains("凭据和缓存"))
        assertFalse(libtv.metaLine.contains("还没登录"))

        // python：无清除登录，绝不显示「还没登录」；开启且有两档 → 展开使用方式
        val python = page.installedCards[1]
        assertFalse(python.showClearLogin)
        assertFalse(python.clearLoginEnabled)
        assertFalse(python.metaLine.contains("还没登录"))
        assertFalse(python.metaLine.contains("凭据"))
        assertEquals("共 75.0 MB · 装于 2026年12月14日", python.metaLine)
        assertTrue(python.showModeSelector)
        assertEquals("heavy", python.selectedMode)
        assertEquals(
            listOf("necessary" to "省着用（默认）", "heavy" to "大活优先"),
            python.modeOptions,
        )
        assertEquals(
            listOf(
                "省着用：平时用内置 Python，做不了再找外置。",
                "大活优先：装包、跑几分钟的数据处理和长脚本直接走外置，小活仍走内置。",
            ),
            python.modeLines,
        )

        // ffmpeg：开关关着 → 收起使用方式、显示停用说明，有 homeBytes 时显示「自身数据」而非「凭据和缓存」或「还没登录」
        val ffmpeg = page.installedCards[2]
        assertEquals("v9.1", ffmpeg.versionLabel)
        assertFalse(ffmpeg.enabled)
        assertFalse(ffmpeg.showModeSelector)
        assertFalse(ffmpeg.showClearLogin)
        assertTrue(ffmpeg.metaLine.contains("自身数据"))
        assertFalse(ffmpeg.metaLine.contains("还没登录"))
        assertFalse(ffmpeg.metaLine.contains("凭据"))
        assertNotNull(ffmpeg.disabledHint)
        assertTrue(ffmpeg.disabledHint!!.contains("「技能」"))

        // 坏记录独立展示
        val broken = page.brokenCards.single()
        assertEquals("corrupted", broken.broken.name)
        assertEquals("损坏工具", broken.displayName)
        assertEquals(CLI_BROKEN_WARNING, broken.warningText)
        assertEquals("清除记录", broken.actionLabel)
    }

    @Test
    fun `string-array modes normalize fallback mode and ffmpeg mode descriptions`() {
        val json = """
            {
              "ok": true,
              "installed": [
                {
                  "name": "ffmpeg",
                  "version": "9.1",
                  "enabled": true,
                  "mode": "unknown-mode",
                  "modes": ["necessary", "heavy"],
                  "hasAuth": false,
                  "homeBytes": 0,
                  "installedBytes": 136314880
                }
              ],
              "available": []
            }
        """.trimIndent()

        val card = parseCliListToPageModel(json).installedCards.single()
        assertTrue(card.showModeSelector)
        assertEquals(CliStore.MODE_NECESSARY, card.selectedMode)
        assertEquals(
            listOf(
                "省着用：平时用内置媒体工具，做不了再找 ffmpeg。",
                "大活优先：长视频、批量处理和复杂滤镜直接走 ffmpeg，看帧和常规小活仍走内置。",
            ),
            card.modeLines,
        )
        assertEquals(
            "已切到「省着用」。已经开着的任务可查工具列表，新建任务自动按新方式用。",
            CliStore.modeChangedNotice("省着用（默认）"),
        )
        assertEquals(
            "已切到「大活优先」。已经开着的任务可查工具列表，新建任务自动按新方式用。",
            CliStore.modeChangedNotice("大活优先"),
        )
    }

    @Test
    fun `available cards footer sizes and detail copy match draft for all three tools`() {
        val json = """
            {
              "ok": true,
              "installed": [],
              "available": [
                {
                  "name": "libtv",
                  "displayName": "libtv",
                  "version": "1.2.0",
                  "description": "LibTV 命令行：操作画布、生成图片和视频、下载产物。",
                  "downloadBytes": 27907178,
                  "installedBytes": 72351744,
                  "hasAuth": true
                },
                {
                  "name": "python",
                  "displayName": "Python（外置）",
                  "version": "3.13.18",
                  "description": "独立的命令行 Python 3.13，自带 pip，可按项目装第三方包。",
                  "downloadBytes": 27394787,
                  "installedBytes": 78643200,
                  "hasAuth": false
                },
                {
                  "name": "ffmpeg",
                  "displayName": "ffmpeg",
                  "version": "n9.1-7-gb19b76de55",
                  "description": "专业音视频命令行工具：无损快剪、MP3、GIF、软字幕、4K 与批量处理。",
                  "downloadBytes": 54513760,
                  "installedBytes": 136314880,
                  "hasAuth": false,
                  "license": "GPL-3.0"
                }
              ]
            }
        """.trimIndent()

        val page = parseCliListToPageModel(json)
        assertTrue(page.showEmptyInstalled)
        assertEquals(CLI_AVAILABLE_SUBTITLE_ALL, page.availableSubtitle)
        assertEquals(3, page.availableCards.size)

        val libtv = page.availableCards[0]
        val python = page.availableCards[1]
        val ffmpeg = page.availableCards[2]

        assertEquals("下载约 27 MB · 装好约 69 MB · 需要登录 · 点开看介绍", libtv.footerLine)
        assertEquals("下载约 27 MB · 装好约 75 MB · 不用登录 · 点开看介绍", python.footerLine)
        assertEquals("下载约 52 MB · 装好约 130 MB · 不用登录 · 点开看介绍", ffmpeg.footerLine)
        assertEquals("v9.1", ffmpeg.versionLabel)

        val pyDetail = cliToolDetail(python.item)
        assertEquals("Python（外置）", pyDetail.title)
        assertTrue(pyDetail.sections.any { it.heading == "设备内存建议" && it.paragraphs.first().contains("12 GB") })
        assertTrue(pyDetail.sections.any { it.paragraphs.any { p -> p.contains("项目管理 → 项目依赖") } })

        val ffDetail = cliToolDetail(ffmpeg.item)
        assertTrue(ffDetail.subtitle.contains("GPL-3.0"))
        assertTrue(ffDetail.sections.any { it.heading == "设备内存建议" && it.paragraphs.first().contains("12 GB") })

        // 安装确认框：主操作非危险红色，Python 和 ffmpeg 含 12 GB 内存建议
        val libtvInstall = cliInstallConfirmDialog(libtv.item)
        assertFalse(libtvInstall.danger)
        assertEquals("安装「libtv」？", libtvInstall.title)
        assertTrue(libtvInstall.description.contains("27 MB") && libtvInstall.description.contains("69 MB"))

        val pyInstall = cliInstallConfirmDialog(python.item)
        assertFalse(pyInstall.danger)
        assertTrue(pyInstall.description.contains("12 GB"))

        val ffInstall = cliInstallConfirmDialog(ffmpeg.item)
        assertFalse(ffInstall.danger)
        assertTrue(ffInstall.description.contains("52 MB") && ffInstall.description.contains("130 MB"))
        assertTrue(ffInstall.description.contains("12 GB"))
    }

    @Test
    fun `all four uninstall confirm dialogs match draft copy`() {
        val libtv = CliStore.Tool("libtv", "libtv", "1.2.0", true, null, emptyList(), true, 100L, 1000L, null)
        val python = CliStore.Tool("python", "Python（外置）", "3.13.18", true, "necessary", emptyList(), false, 0L, 1000L, null)
        val ffmpeg = CliStore.Tool("ffmpeg", "ffmpeg", "9.1", true, "necessary", emptyList(), false, 0L, 1000L, null)
        val broken = CliStore.BrokenTool("python", "Python（外置）")

        val dLibtv = cliRemoveConfirmDialog(libtv)
        assertEquals("删除「libtv」？", dLibtv.title)
        assertTrue(dLibtv.description.contains("登录凭据") && dLibtv.description.contains("工作区里的文件不受影响"))
        assertTrue(dLibtv.danger)

        val dPython = cliRemoveConfirmDialog(python)
        assertEquals("删除「Python（外置）」？", dPython.title)
        assertTrue(dPython.description.contains("内置 Python"))
        assertTrue(dPython.description.contains("项目管理 → 项目依赖"))
        assertFalse(dPython.description.contains("登录凭据"))

        val dFfmpeg = cliRemoveConfirmDialog(ffmpeg)
        assertEquals("删除「ffmpeg」？", dFfmpeg.title)
        assertTrue(dFfmpeg.description.contains("15 个内置媒体工具"))
        assertFalse(dFfmpeg.description.contains("登录凭据"))

        val dBroken = cliBrokenRemoveConfirmDialog(broken)
        assertEquals("清除「Python（外置）」的记录？", dBroken.title)
        assertEquals("清除记录", dBroken.confirmLabel)
        assertTrue(dBroken.description.contains("失效记录"))

        val dClear = cliClearLoginConfirmDialog(libtv)
        assertEquals("清除「libtv」的登录凭据？", dClear.title)
        assertEquals("清除", dClear.confirmLabel)
    }

    @Test
    fun `install job progress covers download percentage phases and stale finished jobs`() {
        val available = listOf(
            CliStore.Available("ffmpeg", "ffmpeg", "9.1", "", 54_513_760L, 136_314_880L, false, "GPL-3.0", null, null),
        )
        val downloading = CliStore.InstallJob("ffmpeg", CliStore.PHASE_DOWNLOAD, 27_256_880L, 54_513_760L, null)
        val banner = cliJobBanner(downloading, available, emptyList())
        assertEquals(CLI_INSTALLING_TITLE, banner.title)
        assertTrue(banner.progressText.contains("50%"))
        assertTrue(banner.progressText.contains("MB"))
        assertEquals(0.5f, banner.progressFraction!!, 0.01f)

        val unknownTotal = CliStore.InstallJob("ffmpeg", CliStore.PHASE_DOWNLOAD, 5L * 1024L * 1024L, 0L, null)
        assertNull(cliInstallProgressFraction(unknownTotal))
        assertTrue(cliInstallProgressText(unknownTotal, "ffmpeg").contains("已下载"))

        val verify = CliStore.InstallJob("ffmpeg", CliStore.PHASE_VERIFY, 54_513_760L, 54_513_760L, null)
        assertNull(cliInstallProgressFraction(verify))
        assertTrue(cliInstallProgressText(verify, "ffmpeg").contains("校验值"))

        val unpack = CliStore.InstallJob("ffmpeg", CliStore.PHASE_UNPACK, 0L, 0L, null)
        assertTrue(cliInstallProgressText(unpack, "ffmpeg").contains("解压"))

        val swap = CliStore.InstallJob("ffmpeg", CliStore.PHASE_SWAP, 0L, 0L, null)
        assertTrue(cliInstallProgressText(swap, "ffmpeg").contains("安装"))

        // 互斥提示
        assertEquals(
            "正在装「ffmpeg」，等它装完再试。同一时刻只能装一个。",
            cliBusyInstallConflictText(downloading, available, emptyList()),
        )

        // 下载总时限：dotnet 在清单里放宽到 20 分钟，其它工具照旧 10 分钟。
        assertEquals(
            "大包最多允许下载 20 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("dotnet", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "大包最多允许下载 10 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("php", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )

        // /cli/list 里已经 done 或 failed 的旧任务不挂进度横幅
        val doneList = """{"ok":true,"installed":[],"available":[],"job":{"name":"ffmpeg","phase":"done","received":1,"total":1}}"""
        assertNull(parseCliListToPageModel(doneList).jobBanner)

        // /cli/install-status 解析 failed 任务
        val failedStatus = CliStore.parseInstallStatus(
            """{"ok":true,"job":{"name":"ffmpeg","phase":"failed","received":0,"total":0,"error":"存储空间不够，请清理后再试。"}}""",
        )
        assertNotNull(failedStatus)
        assertEquals(CliStore.PHASE_FAILED, failedStatus!!.phase)
        assertEquals("存储空间不够，请清理后再试。", CliStore.installFailureMessage(failedStatus.error))
    }

    @Test
    fun `error sanitization keeps Chinese messages and strips stack traces`() {
        assertEquals(
            "下载超时（超过 10 分钟），已清掉半截文件。",
            CliStore.installFailureMessage("下载超时（超过 10 分钟），已清掉半截文件。"),
        )
        assertEquals(
            CliStore.INSTALL_FAILED_FALLBACK,
            CliStore.installFailureMessage("java.lang.IllegalStateException: boom\n\tat com.tangzhuo.Foo.bar(Foo.kt:12)"),
        )
        assertEquals(
            CliStore.INSTALL_FAILED_FALLBACK,
            CliStore.installFailureMessage("Error: ENOENT\n    at Object.openSync (node:fs:585:3)"),
        )
        assertEquals(
            "连不上引擎的 CLI 服务，请稍后重试。",
            CliStore.friendlyError("java.net.ConnectException: Failed to connect to /127.0.0.1:12345", CliStore.LOAD_FAILED),
        )
        assertEquals(
            "等待引擎响应超时，请稍后重试。",
            CliStore.friendlyError("java.net.SocketTimeoutException: Read timed out", CliStore.LOAD_FAILED),
        )
        assertEquals(
            "下载卡住了",
            CliStore.friendlyError("下载卡住了\n    at download (install.mjs:99)", CliStore.INSTALL_FAILED_FALLBACK),
        )
    }

    @Test
    fun `generated cli admin token is 32 random bytes in lowercase hex`() {
        val first = EngineController.generateCliAdminToken()
        val second = EngineController.generateCliAdminToken()
        assertEquals(64, first.length)
        assertTrue(first.matches(Regex("^[0-9a-f]{64}$")))
        assertNotEquals(first, second)
    }

    @Test
    fun `engine 1_6_7 settingsView wire payload totals installedBytes plus homeBytes and honors draft copy`() {
        val wireJson = """
            {
              "ok": true,
              "installed": [
                {
                  "name": "libtv",
                  "displayName": "libtv",
                  "version": "1.2.0",
                  "enabled": true,
                  "mode": null,
                  "modes": null,
                  "hasAuth": true,
                  "homeBytes": 2097152,
                  "installedBytes": 72351744,
                  "installedAt": "2026-12-14T08:00:00.000Z",
                  "broken": false
                }
              ],
              "available": [
                {
                  "name": "python",
                  "displayName": "Python（外置）",
                  "version": "3.13.18",
                  "description": "外置 Python 3.13（支持 pip 安装第三方包、运行子进程和内置环境没有的库）。",
                  "downloadBytes": 27394787,
                  "installedBytes": 78643200,
                  "hasAuth": false,
                  "license": "PSF-2.0",
                  "upstream": "https://github.com/astral-sh/python-build-standalone",
                  "memoryNote": "建议 12 GB 内存及以上的手机使用。"
                },
                {
                  "name": "ffmpeg",
                  "displayName": "ffmpeg",
                  "version": "9.1",
                  "description": "外置 ffmpeg 9.1：补足内置媒体工具做不到的能力。",
                  "downloadBytes": 54513760,
                  "installedBytes": 136314880,
                  "hasAuth": false,
                  "license": "GPL-3.0-or-later",
                  "upstream": "https://github.com/FFmpeg-Builds/FFmpeg-Builds",
                  "memoryNote": "建议 12 GB 内存及以上的手机使用，尤其是处理高分辨率视频时。"
                }
              ],
              "job": null
            }
        """.trimIndent()

        val page = parseCliListToPageModel(wireJson)
        val libtv = page.installedCards.single()
        // 69 MB 程序 + 2 MB 家目录 = 71.0 MB 总占用
        assertEquals(74_448_896L, libtv.tool.totalBytes)
        assertEquals("共 71.0 MB · 凭据和缓存 2.00 MB · 装于 2026年12月14日", libtv.metaLine)
        assertFalse(libtv.showModeSelector)

        // 卡片摘要与 12 GB 内存建议按定稿文案展示。1.6.8 起 Python 和 ffmpeg 各用自己那句：Python 的确认框里不再带着
        // 「ffmpeg 做 4K 软编」——那是别的工具的事。
        val pyCard = page.availableCards[0]
        assertEquals("独立的命令行 Python 3.13，自带 pip，可按项目装第三方包。", pyCard.summary)
        assertTrue(cliInstallConfirmDialog(pyCard.item).description.contains("适合 12 GB 内存及以上的手机；内存小的手机跑大表或重计算时可能带不动。"))
        assertFalse(cliInstallConfirmDialog(pyCard.item).description.contains("ffmpeg"))

        val ffCard = page.availableCards[1]
        assertEquals("专业音视频命令行工具：无损快剪、MP3、GIF、软字幕、4K 与批量处理。", ffCard.summary)
        assertTrue(cliInstallConfirmDialog(ffCard.item).description.contains("（ffmpeg 做 4K 软编时尤其吃内存）"))
        assertTrue(cliToolDetail(ffCard.item).subtitle.contains("GPL-3.0-or-later"))
    }

    @Test
    fun `jdk offline defaults match finalized copy for names modes sizes and notices`() {
        // 引擎还没报出清单时的离线默认表：显示名、两档短说明、一句话简介、下载与装好字节数。
        assertEquals("JDK（外置）", CliStore.defaultDisplayName("jdk", null))
        assertEquals(
            "平时用项目级 JDK 17（java / javac）；外置 JDK 只用于它没有的完整版工具（javap / javadoc / jlink / jmod…）或新版本语法。",
            CliStore.defaultModeShortDesc("jdk", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "大工程、需要完整版工具链时直接用外置 JDK。",
            CliStore.defaultModeShortDesc("jdk", CliStore.MODE_HEAVY),
        )
        assertEquals("", CliStore.defaultModeShortDesc("jdk", "unknown"))
        val summary = CliStore.defaultSummary("jdk")
        assertTrue(summary.contains("项目级 JDK 17"))
        assertTrue(summary.contains("不接管"))
        assertEquals(206_031_041L, CliStore.defaultDownloadBytes("jdk"))
        assertEquals(362_366_641L, CliStore.defaultInstalledBytes("jdk"))

        // 服务器发的是字符串数组 modes：两档说明应落到 jdk 专属文案，而不是通用兜底。
        val json = """
            {
              "ok": true,
              "installed": [
                {
                  "name": "jdk",
                  "version": "21.0.13.1",
                  "enabled": true,
                  "mode": "necessary",
                  "modes": ["necessary", "heavy"],
                  "hasAuth": false,
                  "homeBytes": 0,
                  "installedBytes": 362366641
                }
              ],
              "available": [
                { "name": "jdk", "version": "21.0.13.1", "hasAuth": false }
              ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val jdkCard = page.installedCards.single()
        assertEquals("JDK（外置）", jdkCard.displayName)
        assertEquals("v21.0.13.1", jdkCard.versionLabel)
        assertTrue(jdkCard.showModeSelector)
        assertFalse(jdkCard.showClearLogin)
        assertEquals(
            listOf(
                "省着用：平时用项目级 JDK 17（java / javac）；外置 JDK 只用于它没有的完整版工具（javap / javadoc / jlink / jmod…）或新版本语法。",
                "大活优先：大工程、需要完整版工具链时直接用外置 JDK。",
            ),
            jdkCard.modeLines,
        )

        // 能装卡片：简介走离线默认表，底部小字按默认字节数估算（206,031,041 → 197 MB；362,366,641 → 346 MB）。
        val jdkAvail = page.availableCards.single()
        assertEquals("JDK（外置）", jdkAvail.displayName)
        assertEquals(CliStore.defaultSummary("jdk"), jdkAvail.summary)
        assertEquals("下载约 197 MB · 装好约 346 MB · 不用登录 · 点开看介绍", jdkAvail.footerLine)

        // 安装成功与删除成功的就地提示：jdk 按两档工具和「与项目级 JDK 17 并存」的口径。
        assertTrue(CliStore.installSuccessNotice(jdkCard.tool).contains("默认「省着用」"))
        assertTrue(CliStore.installSuccessNoticeFallback("jdk", jdkAvail.item).contains("默认「省着用」"))
        assertTrue(CliStore.removeSuccessNotice("jdk", "JDK（外置）", broken = false).contains("项目级 JDK 17 不受影响"))
    }

    @Test
    fun `jdk detail and confirm dialogs explain coexistence with project JDK 17`() {
        val jdk = CliStore.Available(
            "jdk",
            "JDK（外置）",
            "21.0.13.1",
            "完整版 OpenJDK 21 LTS（Temurin），与项目级 JDK 17 并存、不接管 java / javac：带 javap / javadoc / jlink / jmod / jshell 等全套工具。",
            206_031_041L,
            362_366_641L,
            false,
            "GPL-2.0-with-classpath-exception",
            "https://adoptium.net/",
            "建议 12 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(jdk)
        assertEquals("JDK（外置）", detail.title)
        assertTrue(detail.subtitle.contains("GPL-2.0-with-classpath-exception"))
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("项目级 JDK 17"))
        assertTrue(body.contains("不接管"))
        assertTrue(body.contains("jdk-javac") && body.contains("jdk-jshell"))
        assertTrue(
            detail.sections.any {
                it.heading == "设备内存建议" && it.paragraphs.first().contains("1024 MB") && it.paragraphs.first().contains("12 GB")
            },
        )
        assertTrue(
            detail.sections.any {
                it.heading == "占多大地方" && it.paragraphs.first().contains("197 MB") && it.paragraphs.first().contains("346 MB")
            },
        )

        // 安装确认框：内存提醒、与项目级 JDK 17 并存和默认档位都要说清。
        val install = cliInstallConfirmDialog(jdk)
        assertFalse(install.danger)
        assertEquals("安装「JDK（外置）」？", install.title)
        assertTrue(install.description.contains("197 MB") && install.description.contains("346 MB"))
        assertTrue(install.description.contains("12 GB"))
        assertTrue(install.description.contains("不接管"))
        assertTrue(install.description.contains("默认「省着用」"))

        // 卸载确认框：项目级 JDK 17 和工作区文件都不受影响。
        val jdkTool = CliStore.Tool("jdk", "JDK（外置）", "21.0.13.1", true, "necessary", emptyList(), false, 0L, 1000L, null)
        val remove = cliRemoveConfirmDialog(jdkTool)
        assertEquals("删除「JDK（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("项目级 JDK 17"))
        assertTrue(remove.description.contains("不受影响"))
    }

    @Test
    fun `offline byte tables match the engine manifest entry by entry`() {
        // 离线默认表里的下载 / 装好字节数是照引擎清单抄的；清单换了版本这边没跟着改，引擎没连上时设置页显示的大小就是错的
        // （1.6.9 盘点时发现 curl 的下载、rust 的装好两处已经对不上）。这里直接拿清单文件逐个核对，名字以清单为准。
        val manifestFile = listOf(File("../../engine/cli/state.mjs"), File("../engine/cli/state.mjs"))
            .firstOrNull { it.isFile } ?: error("找不到 engine/cli/state.mjs（工作目录是 ${File(".").absolutePath}）")
        val manifest = manifestFile.readText()
        val names = Regex("""^    name: "([a-z0-9-]+)",?$""", RegexOption.MULTILINE).findAll(manifest).map { it.groupValues[1] }.toList()
        assertEquals(listOf("libtv", "python", "ffmpeg", "curl", "rust", "jdk", "dart", "r", "octave", "php", "imagemagick", "dotnet"), names)
        for (name in names) {
            val entry = manifest.entry(name)
            assertEquals(
                "$name 的 downloadBytes 和清单对不上（改 data/CliStore.kt 的 defaultDownloadBytes）",
                entry.bytes("downloadBytes", manifestFile),
                CliStore.defaultDownloadBytes(name),
            )
            assertEquals(
                "$name 的 installedBytes 和清单对不上（改 data/CliStore.kt 的 defaultInstalledBytes）",
                entry.bytes("installedBytes", manifestFile),
                CliStore.defaultInstalledBytes(name),
            )
        }
    }

    @Test
    fun `dart offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎 catalog.dart.description 逐字一样）。dart 不配两档，没有两档的短说明。
        assertEquals("Dart（外置）", CliStore.defaultDisplayName("dart", null))
        assertEquals(
            "官方 Dart SDK 3.13.7：写、编、跑 Dart 程序（dart run / compile / pub / analyze / test）；编出来的可执行文件可以在当前工作区里直接运行。",
            CliStore.defaultSummary("dart"),
        )

        // 服务器只报了名字和版本（没有大小、简介、modes）：卡片按离线默认表补齐（236,443,245 → 226 MB；675,146,306 → 644 MB）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "dart", "version": "3.13.7", "enabled": true, "modes": null, "hasAuth": false, "homeBytes": 0, "installedBytes": 675146306 }
              ],
              "available": [ { "name": "dart", "version": "3.13.7", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("Dart（外置）", card.displayName)
        assertEquals("v3.13.7", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 644 MB", card.metaLine)
        assertNull(card.disabledHint)
        // 关掉开关：走通用的那条停用说明（程序和数据留着）。
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val dartAvail = page.availableCards.single()
        assertEquals("Dart（外置）", dartAvail.displayName)
        assertEquals(CliStore.defaultSummary("dart"), dartAvail.summary)
        assertEquals("下载约 226 MB · 装好约 644 MB · 不用登录 · 点开看介绍", dartAvail.footerLine)

        // 装好 / 删掉的提示：dart 没有两档，也没有要单独交代「谁不受影响」的内置对应物，走「其它」那两条。
        assertEquals(
            "已装好「Dart（外置）」（v3.13.7），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("dart", dartAvail.item))
        assertEquals(
            "已删除「Dart（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("dart", "Dart（外置）", broken = false),
        )
    }

    @Test
    fun `dart detail and confirm dialogs say switch only no modes and no login`() {
        val dart = CliStore.Available(
            "dart",
            "Dart（外置）",
            "3.13.7",
            "官方 Dart SDK 3.13.7：写、编、跑 Dart 程序（dart run / compile / pub / analyze / test）；编出来的可执行文件可以在当前工作区里直接运行。",
            236_443_245L,
            675_146_306L,
            false,
            "BSD-3-Clause",
            "https://dart.dev/",
            "建议 12 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(dart)
        assertEquals("Dart（外置）", detail.title)
        assertEquals("v3.13.7 · 官方 Linux 版 · BSD-3-Clause", detail.subtitle)
        // 没有「和内置工具什么关系」那一节（App 里没有内置 Dart）。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("dart run") && body.contains("dart compile exe"))
        assertTrue(body.contains("当前工作区里就能直接运行")) // 编出来的程序在工作区里直接跑
        assertTrue(body.contains("只有开关")) // 不配两档
        assertTrue(body.contains("3.13.7")) // 说清版本为什么钉在这一版
        assertFalse(body.contains("项目级 JDK")) // 不带 JDK 那套分工说明
        assertEquals("下载约 226 MB，装好约占 644 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        val memory = detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single()
        assertTrue(memory.contains("12 GB") && memory.contains("130–180 MB"))

        // 安装确认框：大小、内存建议、「只有开关、不分两档」都要说清。
        val install = cliInstallConfirmDialog(dart)
        assertFalse(install.danger)
        assertEquals("安装「Dart（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("226 MB") && install.description.contains("644 MB"))
        assertTrue(install.description.contains("12 GB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：pub 下载的包缓存跟着工具一起删，工作区里的文件不受影响。
        val dartTool = CliStore.Tool("dart", "Dart（外置）", "3.13.7", true, null, emptyList(), false, 0L, 675_146_306L, null)
        val remove = cliRemoveConfirmDialog(dartTool)
        assertEquals("删除「Dart（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("dart pub"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `r offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 r 条目的 description 逐字一样）、下载与装好字节数。
        // r 不配两档，没有两档的短说明；显示名不带「外置」，叫「R工程」。
        assertEquals("R工程", CliStore.defaultDisplayName("r", null))
        assertEquals(
            "R 4.5.1（CRAN 的 Debian 11 官方包）：统计计算、数据处理、建模和出图（png / svg / pdf）；预装 base 和 15 个推荐包，装不了新版本的包（没有编译器）。",
            CliStore.defaultSummary("r"),
        )
        assertEquals(89_226_950L, CliStore.defaultDownloadBytes("r"))
        assertEquals(152_279_441L, CliStore.defaultInstalledBytes("r"))

        // 服务器只报了名字和版本（没有大小、简介、modes）：卡片按离线默认表补齐。两处换算成 MB 的口径不一样：
        // 「能装的」卡片和确认框向上取整（89,226,950 → 86 MB；152,279,441 → 146 MB），已装卡片那一行走 formatBytes 四舍五入（152,279,441 → 145 MB）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "r", "version": "4.5.1", "enabled": true, "modes": null, "hasAuth": false, "homeBytes": 0, "installedBytes": 152279441 }
              ],
              "available": [ { "name": "r", "version": "4.5.1", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("R工程", card.displayName)
        assertEquals("v4.5.1", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 145 MB", card.metaLine)
        assertNull(card.disabledHint)
        // 关掉开关：走通用的那条停用说明（程序和数据留着）。
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val rAvail = page.availableCards.single()
        assertEquals("R工程", rAvail.displayName)
        assertEquals(CliStore.defaultSummary("r"), rAvail.summary)
        assertEquals("下载约 86 MB · 装好约 146 MB · 不用登录 · 点开看介绍", rAvail.footerLine)

        // 装好 / 删掉的提示：r 和 dart 一样没有两档，走「其它」那两条。
        assertEquals(
            "已装好「R工程」（v4.5.1），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("r", rAvail.item))
        assertEquals(
            "已删除「R工程」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("r", "R工程", broken = false),
        )
    }

    @Test
    fun `r detail and confirm dialogs say no new packages switch only and no login`() {
        val r = CliStore.Available(
            "r",
            "R工程",
            "4.5.1",
            "R 4.5.1（CRAN 的 Debian 11 官方包）：统计计算、数据处理、建模和出图（png / svg / pdf）；预装 base 和 15 个推荐包，装不了新版本的包（没有编译器）。",
            89_226_950L,
            152_279_441L,
            false,
            "GPL-2.0-or-later / GPL-3.0",
            "https://www.r-project.org/",
            "建议 8 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(r)
        assertEquals("R工程", detail.title)
        assertEquals("v4.5.1 · 官方 Linux 版 · GPL-2.0-or-later / GPL-3.0", detail.subtitle)
        // 和 dart 一样没有「和内置工具什么关系」那一节（App 里没有内置 R）。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("CRAN") && body.contains("Debian 11")) // 说清是哪来的包
        assertTrue(body.contains("不随 App 包分发")) // 不随 App 分发，由用户自己下载安装
        assertTrue(body.contains("中文标题") && body.contains("png / svg / pdf")) // 出图（清单里现在是 png / svg / pdf），中文标题正常
        assertTrue(body.contains("开不了图形窗口") && body.contains("出图都走文件")) // 手机上没有显示服务器，开不了图形窗口，出图都走文件（文案里不再写 X11）
        assertTrue(body.contains("r --slave --no-echo -f") && body.contains("r-script")) // 入口
        assertTrue(body.contains("装不了新版本的包") && body.contains("15 个推荐包")) // 最容易踩的限制
        assertTrue(body.contains("只有开关")) // 不配两档
        assertFalse(body.contains("项目级 JDK")) // 不带 JDK 那套分工说明
        assertEquals("下载约 86 MB，装好约占 146 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        val memory = detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single()
        assertTrue(memory.contains("8 GB") && memory.contains("50–300 MB"))

        // 安装确认框：大小、内存建议、「只有开关、不分两档」都要说清。
        val install = cliInstallConfirmDialog(r)
        assertFalse(install.danger)
        assertEquals("安装「R工程」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("86 MB") && install.description.contains("146 MB"))
        assertTrue(install.description.contains("8 GB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：工作区里的文件不受影响。
        val rTool = CliStore.Tool("r", "R工程", "4.5.1", true, null, emptyList(), false, 0L, 152_279_441L, null)
        val remove = cliRemoveConfirmDialog(rTool)
        assertEquals("删除「R工程」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 R"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `octave offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 octave 条目的 description 逐字一样）、下载与装好字节数。
        // octave 不配两档；界面上不叫本名，叫「科学计算」。
        assertEquals("科学计算", CliStore.defaultDisplayName("octave", null))
        assertEquals(
            "GNU Octave 6.2.0（开源软件，不是 MATLAB；语法和 MATLAB 高度兼容）：矩阵运算、解方程、FFT、拟合这类数值计算；只能算不能画图，要图就把结果存成 CSV 交给 Python 画。",
            CliStore.defaultSummary("octave"),
        )
        assertEquals(41_898_946L, CliStore.defaultDownloadBytes("octave"))
        assertEquals(116_549_412L, CliStore.defaultInstalledBytes("octave"))

        // 服务器只报了名字和版本（没有大小、简介、modes）：卡片按离线默认表补齐。向上取整是 41,898,946 → 40 MB、116,549,412 → 112 MB；
        // 已装卡片那一行四舍五入是 111 MB（口径的差别见上面 r 那条的注释）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "octave", "version": "6.2.0", "enabled": true, "modes": null, "hasAuth": false, "homeBytes": 0, "installedBytes": 116549412 }
              ],
              "available": [ { "name": "octave", "version": "6.2.0", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("科学计算", card.displayName)
        assertEquals("v6.2.0", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 111 MB", card.metaLine)
        assertNull(card.disabledHint)
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val octaveAvail = page.availableCards.single()
        assertEquals("科学计算", octaveAvail.displayName)
        assertEquals(CliStore.defaultSummary("octave"), octaveAvail.summary)
        assertEquals("下载约 40 MB · 装好约 112 MB · 不用登录 · 点开看介绍", octaveAvail.footerLine)

        // 装好 / 删掉的提示：octave 和 r 一样没有两档，走「其它」那两条。
        assertEquals(
            "已装好「科学计算」（v6.2.0），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("octave", octaveAvail.item))
        assertEquals(
            "已删除「科学计算」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("octave", "科学计算", broken = false),
        )
    }

    @Test
    fun `octave detail and confirm dialogs say not matlab compute only and no login`() {
        val octave = CliStore.Available(
            "octave",
            "科学计算",
            "6.2.0",
            "GNU Octave 6.2.0（开源软件，不是 MATLAB；语法和 MATLAB 高度兼容）：矩阵运算、解方程、FFT、拟合这类数值计算；只能算不能画图，要图就把结果存成 CSV 交给 Python 画。",
            41_898_946L,
            116_549_412L,
            false,
            "GPL-3.0-or-later",
            "https://octave.org/",
            "建议 8 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(octave)
        assertEquals("科学计算", detail.title)
        assertEquals("v6.2.0 · 官方 Linux 版 · GPL-3.0-or-later", detail.subtitle)
        // 和 r 一样的五节（App 里没有内置 Octave）。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("GNU Octave 6.2.0") && body.contains("Debian 11")) // 是什么、哪来的包
        assertTrue(body.contains("开源软件，不是 MATLAB")) // 用户定的：写明不是 MATLAB
        assertTrue(body.contains(".m 脚本不用改就能跑")) // 语法和 MATLAB 兼容
        assertTrue(body.contains("不随 App 包分发")) // 由用户自己下载安装
        assertTrue(body.contains("ode45") && body.contains("glpk") && body.contains("convhull")) // 数值计算清单
        assertTrue(body.contains("只能算不能画图") && body.contains("csvwrite") && body.contains("matplotlib")) // 不出图：存成 CSV 交给内置 Python 画
        assertTrue(body.contains("中文文件名")) // 中文文件名、中文输出正常
        assertTrue(body.contains("octave --eval") && body.contains("octave 脚本.m") && body.contains("octave-cli")) // 入口
        assertTrue(body.contains("没有 linprog") && body.contains("扩展包") && body.contains("Simulink")) // 用不了的
        assertTrue(body.contains("只有开关")) // 不配两档
        assertFalse(body.contains("项目级 JDK")) // 不带 JDK 那套分工说明
        assertEquals("下载约 40 MB，装好约占 112 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        val memory = detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single()
        assertTrue(memory.contains("8 GB") && memory.contains("40 MB") && memory.contains("700 MB"))

        // 安装确认框：大小、内存建议、「只有开关、不分两档」都要说清。
        val install = cliInstallConfirmDialog(octave)
        assertFalse(install.danger)
        assertEquals("安装「科学计算」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("40 MB") && install.description.contains("112 MB"))
        assertTrue(install.description.contains("8 GB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：工作区里的文件不受影响。
        val octaveTool = CliStore.Tool("octave", "科学计算", "6.2.0", true, null, emptyList(), false, 0L, 116_549_412L, null)
        val remove = cliRemoveConfirmDialog(octaveTool)
        assertEquals("删除「科学计算」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 Octave"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `php offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 php 条目的 description 逐字一样）、下载与装好字节数。
        // php 不配两档；界面上就叫「PHP（外置）」。
        assertEquals("PHP（外置）", CliStore.defaultDisplayName("php", null))
        assertEquals(
            "PHP 8.4（Debian 13 官方包，命令行 php）：跑 PHP 脚本、连 SQLite、处理图片（gd）、发 HTTPS 请求、用 Composer 管依赖；没有 fpm / apache / pear / mysqli，不能用 mail()、System V IPC、FFI。下载约 35 MB、装好约 111 MB。",
            CliStore.defaultSummary("php"),
        )
        assertEquals(35_862_236L, CliStore.defaultDownloadBytes("php"))
        assertEquals(115_845_805L, CliStore.defaultInstalledBytes("php"))

        // 服务器只报了名字和版本（没有大小、简介、modes）：卡片按离线默认表补齐。向上取整是 35,862,236 → 35 MB、115,845,805 → 111 MB；
        // 已装卡片那一行四舍五入是 110 MB（口径的差别见上面 r 那条的注释）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "php", "version": "8.4.29", "enabled": true, "modes": null, "hasAuth": false, "homeBytes": 0, "installedBytes": 115845805 }
              ],
              "available": [ { "name": "php", "version": "8.4.29", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("PHP（外置）", card.displayName)
        assertEquals("v8.4.29", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 110 MB", card.metaLine)
        assertNull(card.disabledHint)
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val phpAvail = page.availableCards.single()
        assertEquals("PHP（外置）", phpAvail.displayName)
        assertEquals(CliStore.defaultSummary("php"), phpAvail.summary)
        assertEquals("下载约 35 MB · 装好约 111 MB · 不用登录 · 点开看介绍", phpAvail.footerLine)

        // 装好 / 删掉的提示：php 和 r / octave 一样没有两档，走「其它」那两条。
        assertEquals(
            "已装好「PHP（外置）」（v8.4.29），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("php", phpAvail.item))
        assertEquals(
            "已删除「PHP（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("php", "PHP（外置）", broken = false),
        )
    }

    @Test
    fun `php detail and confirm dialogs explain extensions limits and switch only`() {
        val php = CliStore.Available(
            "php",
            "PHP（外置）",
            "8.4.29",
            "PHP 8.4（Debian 13 官方包，命令行 php）：跑 PHP 脚本、连 SQLite、处理图片（gd）、发 HTTPS 请求、用 Composer 管依赖；没有 fpm / apache / pear / mysqli，不能用 mail()、System V IPC、FFI。下载约 35 MB、装好约 111 MB。",
            35_862_236L,
            115_845_805L,
            false,
            "PHP-3.01",
            "https://www.php.net/",
            "建议 8 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(php)
        assertEquals("PHP（外置）", detail.title)
        assertEquals("v8.4.29 · 官方 Linux 版 · PHP-3.01", detail.subtitle)
        // 和 r / octave 一样没有「和内置工具什么关系」那一节（App 里没有内置 PHP）；清单的 memoryNote 已填，有「设备内存建议」一节。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("PHP 8.4.29") && body.contains("Debian 13")) // 是什么、哪来的包
        assertTrue(body.contains("不随 App 包分发")) // 由用户自己下载安装
        assertTrue(body.contains("29 个扩展") && body.contains("gd") && body.contains("sqlite3 / pdo_sqlite") && body.contains("curl")) // 扩展
        assertTrue(body.contains("HTTPS 证书校验有效") && body.contains("composer.phar")) // HTTPS 证书校验、Composer
        assertTrue(body.contains("php 脚本.php") && body.contains("php -r") && body.contains("php-fpm")) // 入口
        assertTrue(body.contains("mail()") && body.contains("System V IPC") && body.contains("FFI") && body.contains("mysqli")) // 用不了的
        assertTrue(body.contains("只有开关")) // 不配两档
        assertFalse(body.contains("项目级 JDK")) // 不带 JDK 那套分工说明
        assertEquals("下载约 35 MB，装好约占 111 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        assertEquals("建议 8 GB 内存及以上的手机使用。", detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single())
        assertTrue(detail.sections.first { it.heading == "要不要登录" }.paragraphs.single().contains("不需要登录"))

        // 安装确认框：大小、内存建议和「只有开关、不分两档」都要说清。
        val install = cliInstallConfirmDialog(php)
        assertFalse(install.danger)
        assertEquals("安装「PHP（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("35 MB") && install.description.contains("111 MB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertTrue(install.description.contains("建议 8 GB 内存及以上的手机使用。装完当场能用"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 引擎没给 memoryNote 时走 CLI_MEMORY_ADVICE_PHP 兜底：详情照旧有那一节，确认框也插进同一句。
        val fallback = php.copy(memoryNote = "")
        val fallbackDetail = cliToolDetail(fallback)
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), fallbackDetail.sections.map { it.heading })
        assertEquals("建议 8 GB 内存及以上的手机使用。", fallbackDetail.sections.first { it.heading == "设备内存建议" }.paragraphs.single())
        val fallbackInstall = cliInstallConfirmDialog(fallback)
        assertTrue(fallbackInstall.description.contains("建议 8 GB 内存及以上的手机使用。装完当场能用"))

        // 卸载确认框：工作区里的文件不受影响。
        val phpTool = CliStore.Tool("php", "PHP（外置）", "8.4.29", true, null, emptyList(), false, 0L, 115_845_805L, null)
        val remove = cliRemoveConfirmDialog(phpTool)
        assertEquals("删除「PHP（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 PHP"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `imagemagick offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 imagemagick 条目的 description 逐字一样）、下载与装好字节数、两档短说明。
        assertEquals("ImageMagick（外置）", CliStore.defaultDisplayName("imagemagick", null))
        assertEquals(
            "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置图像工具做不到的——TIFF / PSD / 相机 RAW / SVG / PDF 等格式、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版。下载约 52 MB、装好约 147 MB。",
            CliStore.defaultSummary("imagemagick"),
        )
        assertEquals(53_730_088L, CliStore.defaultDownloadBytes("imagemagick"))
        assertEquals(153_526_362L, CliStore.defaultInstalledBytes("imagemagick"))
        assertEquals(
            "平时用内置图像工具，做不了再找 ImageMagick。",
            CliStore.defaultModeShortDesc("imagemagick", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "成批、大图、多步处理直接走 ImageMagick，常规小活仍用内置图像工具。",
            CliStore.defaultModeShortDesc("imagemagick", CliStore.MODE_HEAVY),
        )
        assertEquals("", CliStore.defaultModeShortDesc("imagemagick", "unknown"))

        // 服务器只报了名字和版本：能装卡片按离线默认表补齐（53,730,088 → 52 MB；153,526,362 → 147 MB）。
        // 已装卡片那一行四舍五入是 146 MB（口径的差别见上面 r 那条的注释）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "imagemagick", "version": "7.1.1", "enabled": true, "mode": "necessary",
                  "modes": ["necessary", "heavy"], "hasAuth": false, "homeBytes": 0, "installedBytes": 153526362 }
              ],
              "available": [ { "name": "imagemagick", "version": "7.1.1", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("ImageMagick（外置）", card.displayName)
        assertEquals("v7.1.1", card.versionLabel)
        assertTrue(card.showModeSelector) // 有两档
        assertFalse(card.showClearLogin)
        assertEquals("共 146 MB", card.metaLine)
        assertEquals(
            listOf(
                "省着用：平时用内置图像工具，做不了再找 ImageMagick。",
                "大活优先：成批、大图、多步处理直接走 ImageMagick，常规小活仍用内置图像工具。",
            ),
            card.modeLines,
        )
        assertNull(card.disabledHint)
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val imagemagickAvail = page.availableCards.single()
        assertEquals("ImageMagick（外置）", imagemagickAvail.displayName)
        assertEquals(CliStore.defaultSummary("imagemagick"), imagemagickAvail.summary)
        assertEquals("下载约 52 MB · 装好约 147 MB · 不用登录 · 点开看介绍", imagemagickAvail.footerLine)

        // 有两档的工具：装好提示说「默认省着用」，删掉提示走通用那条。
        assertEquals(
            "已装好「ImageMagick（外置）」（v7.1.1），对应的使用技能也已出现。默认「省着用」，现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(
            CliStore.installSuccessNotice(card.tool),
            CliStore.installSuccessNoticeFallback("imagemagick", imagemagickAvail.item),
        )
        assertEquals(
            "已删除「ImageMagick（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("imagemagick", "ImageMagick（外置）", broken = false),
        )
    }

    @Test
    fun `imagemagick detail and confirm dialogs explain formats two modes and no login`() {
        val imagemagick = CliStore.Available(
            "imagemagick",
            "ImageMagick（外置）",
            "7.1.1",
            "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置图像工具做不到的——TIFF / PSD / 相机 RAW / SVG / PDF 等格式、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版。下载约 52 MB、装好约 147 MB。",
            53_730_088L,
            153_526_362L,
            false,
            "ImageMagick License（类 Apache-2.0）+ 各依赖库许可见 LICENSES/",
            "https://imagemagick.org/",
            "建议 8 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(imagemagick)
        assertEquals("ImageMagick（外置）", detail.title)
        assertEquals("v7.1.1 · 官方 Linux 版 · ImageMagick License（类 Apache-2.0）+ 各依赖库许可见 LICENSES/", detail.subtitle)
        // 和 r / octave / php 一样没有「和内置工具什么关系」那一节，五节结构。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("ImageMagick 7.1.1") && body.contains("Debian 13") && body.contains("111 个包"))
        assertTrue(body.contains("Ghostscript") && body.contains("文泉驿微米黑、正黑"))
        assertTrue(body.contains("不随 App 包分发")) // 由用户自己下载安装
        assertTrue(body.contains("TIFF / PSD / 相机 RAW / SVG / PDF") && body.contains("透明通道") && body.contains("多图合成") && body.contains("动图逐帧"))
        assertTrue(body.contains("mogrify") && body.contains("montage") && body.contains("文字排版"))
        assertTrue(body.contains("magick convert in.png out.jpg"))
        assertTrue(body.contains("7 个可用的映射入口 convert / identify / mogrify / composite / montage / compare / stream"))
        assertTrue(body.contains("conjure 靠 MSL，被安全策略禁用"))
        assertTrue(body.contains("读 PDF / PS / EPS 靠一起装的 Ghostscript") && body.contains("禁用了 MSL"))
        assertTrue(body.contains("联网取图（HTTPS 等）、管道和 @ 文件"))
        assertTrue(body.contains("各依赖库许可见安装目录 LICENSES/"))
        // 两档只是模型平时先用内置还是先用外置，装的内容不分档。
        assertTrue(body.contains("默认「省着用」") && body.contains("大活优先"))
        assertTrue(body.contains("只管模型平时先用内置还是先用外置") && body.contains("装的内容不分档"))
        assertFalse(body.contains("项目级 JDK"))
        assertEquals("下载约 52 MB，装好约占 147 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        val memory = detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single()
        assertTrue(memory.contains("8 GB"))
        // 内存预留 / 看门狗还没真机量过，界面文案里不写这两个数。
        assertFalse(memory.contains("512 MB") || memory.contains("1.5 GB"))

        // 安装确认框：大小、内存建议、两档说明都要说清。
        val install = cliInstallConfirmDialog(imagemagick)
        assertFalse(install.danger)
        assertEquals("安装「ImageMagick（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("52 MB") && install.description.contains("147 MB"))
        assertTrue(install.description.contains("8 GB"))
        assertTrue(install.description.contains("建议 8 GB 内存及以上的手机使用。装完当场能用"))
        assertTrue(install.description.contains("默认「省着用」") && install.description.contains("大活优先"))
        assertFalse(install.description.contains("只有开关、不分两档"))

        // 卸载确认框：工作区里的文件不受影响。
        val imagemagickTool = CliStore.Tool("imagemagick", "ImageMagick（外置）", "7.1.1", true, "necessary", emptyList(), false, 0L, 153_526_362L, null)
        val remove = cliRemoveConfirmDialog(imagemagickTool)
        assertEquals("删除「ImageMagick（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 ImageMagick"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `dotnet offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 dotnet 条目的 description 逐字一样）、下载与装好字节数。
        // dotnet 不配两档，没有两档的短说明。
        assertEquals("C#（外置）", CliStore.defaultDisplayName("dotnet", null))
        assertEquals(
            "微软官方 .NET 10 SDK（长期支持版）：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core；下载源只有微软官方服务器。下载约 237 MB、装好约 689 MB。",
            CliStore.defaultSummary("dotnet"),
        )
        assertEquals(247_754_596L, CliStore.defaultDownloadBytes("dotnet"))
        assertEquals(722_463_382L, CliStore.defaultInstalledBytes("dotnet"))

        // 服务器只报了名字和版本：能装卡片按离线默认表补齐（247,754,596 → 237 MB；722,463,382 → 689 MB）。
        // 已装卡片那一行走 formatBytes 四舍五入是 689 MB（口径的差别见上面 r 那条的注释）。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "dotnet", "version": "10.0.405", "enabled": true, "modes": null, "hasAuth": false, "homeBytes": 0, "installedBytes": 722463382 }
              ],
              "available": [ { "name": "dotnet", "version": "10.0.405", "hasAuth": false } ]
            }
        """.trimIndent()
        val page = parseCliListToPageModel(json)
        val card = page.installedCards.single()
        assertEquals("C#（外置）", card.displayName)
        assertEquals("v10.0.405", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 689 MB", card.metaLine)
        assertNull(card.disabledHint)
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val dotnetAvail = page.availableCards.single()
        assertEquals("C#（外置）", dotnetAvail.displayName)
        assertEquals(CliStore.defaultSummary("dotnet"), dotnetAvail.summary)
        assertEquals("下载约 237 MB · 装好约 689 MB · 不用登录 · 点开看介绍", dotnetAvail.footerLine)

        // 装好 / 删掉的提示：dotnet 没有两档，走「其它」那两条。
        assertEquals(
            "已装好「C#（外置）」（v10.0.405），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("dotnet", dotnetAvail.item))
        assertEquals(
            "已删除「C#（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("dotnet", "C#（外置）", broken = false),
        )
    }

    @Test
    fun `dotnet detail and confirm dialogs explain compilation nuget and microsoft-only download`() {
        val dotnet = CliStore.Available(
            "dotnet",
            "C#（外置）",
            "10.0.405",
            "微软官方 .NET 10 SDK（长期支持版）：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core；下载源只有微软官方服务器。下载约 237 MB、装好约 689 MB。",
            247_754_596L,
            722_463_382L,
            false,
            "MIT（.NET SDK）；OpenSSL、ICU 的许可见 LICENSES/",
            "https://dotnet.microsoft.com/",
            "建议 12 GB 内存及以上的手机使用。",
        )

        val detail = cliToolDetail(dotnet)
        assertEquals("C#（外置）", detail.title)
        assertEquals("v10.0.405 · 官方 Linux 版 · MIT（.NET SDK）；OpenSSL、ICU 的许可见 LICENSES/", detail.subtitle)
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("微软官方 .NET 10 SDK") && body.contains("长期支持版") && body.contains("2028 年 11 月"))
        assertTrue(body.contains("ASP.NET Core") && body.contains("ICU"))
        assertTrue(body.contains("不随 App 包分发") && body.contains("MIT"))
        assertTrue(body.contains("OpenSSL、ICU 的许可见安装目录 LICENSES/"))
        assertTrue(body.contains("C# 工程") && body.contains("dotnet new") && body.contains("dotnet build") && body.contains("dotnet test") && body.contains("dotnet publish"))
        assertTrue(body.contains("会编译") && body.contains("当前工作区里直接运行")) // 编出来的程序在工作区里直接跑
        assertTrue(body.contains("NuGet") && body.contains("官方 + 华为云"))
        assertTrue(body.contains("入口只有 dotnet 一个") && body.contains("dotnet <子命令>"))
        assertTrue(body.contains("下载源只有微软官方服务器") && body.contains("国内没有镜像"))
        assertTrue(body.contains("只有开关") && body.contains("不分「省着用 / 大活优先」两档"))
        assertFalse(body.contains("项目级 JDK"))
        assertEquals("下载约 237 MB，装好约占 689 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        val memory = detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single()
        assertTrue(memory.contains("12 GB"))
        // 内存预留 / 看门狗也是估计值，界面文案里不写这两个数（别被「12 GB」里的「2 GB」骗到）。
        assertFalse(memory.contains("768 MB") || Regex("""(?<!\d)2 GB""").containsMatchIn(memory))

        // 安装确认框：大小、内存建议、只有微软一个源、只有开关不分两档都要说清。
        val install = cliInstallConfirmDialog(dotnet)
        assertFalse(install.danger)
        assertEquals("安装「C#（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("237 MB") && install.description.contains("689 MB"))
        assertTrue(install.description.contains("12 GB"))
        assertTrue(install.description.contains("建议 12 GB 内存及以上的手机使用。下载源只有微软官方服务器，国内没有镜像"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：工作区里的文件不受影响。
        val dotnetTool = CliStore.Tool("dotnet", "C#（外置）", "10.0.405", true, null, emptyList(), false, 0L, 722_463_382L, null)
        val remove = cliRemoveConfirmDialog(dotnetTool)
        assertEquals("删除「C#（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 C#"))
        assertTrue(remove.description.contains("NuGet 配置"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    /** 清单里 [name] 那一个条目的正文：从 `name: "x",` 这一行到这一个条目收尾的 `  },` 为止（条目里嵌套的对象缩进都更深，不会撞上）。 */
    private fun String.entry(name: String): String {
        val start = indexOf("\n    name: \"$name\",")
        assertTrue("清单里没有 $name 这个条目", start >= 0)
        val end = indexOf("\n  },", start + 1)
        assertTrue("清单里 $name 这个条目没有收尾", end > start)
        return substring(start + 1, end)
    }

    /**
     * 条目里这个字段的字节数：`字段: 数字` 或者 `字段: 数字 * MB`（清单顶上的 MB 是 1024 * 1024），也可以是 `字段: 常量名`，
     * 或者几项加起来（dotnet 的 downloadBytes 是 DOTNET_BYTES + DOTNET_EXTRA_BYTES）。
     * 常量先在清单自己里找定义，找不到就照 import 它的那一行去同目录的文件里找（octave / php / imagemagick 的数是生成器算出来的常量，
     * 分别定义在 engine/cli/octave-packages.mjs、php-packages.mjs、imagemagick-packages.mjs 里）；数组求和的常量（DOTNET_EXTRA_BYTES）
     * 就把数组里各项的 bytes 加起来。找不到定义就报错，不悄悄跳过这一项。
     */
    private fun String.bytes(field: String, manifestFile: File): Long {
        val value = Regex("""^    $field: (.+),$""", RegexOption.MULTILINE).find(this)?.groupValues?.get(1)?.trim()
            ?: error("条目里没有 $field：$this")
        return value.resolveBytes(manifestFile)
    }

    private fun String.resolveBytes(manifestFile: File): Long {
        val value = trim()
        if (value.contains("+")) return value.split("+").sumOf { it.trim().resolveBytes(manifestFile) }
        Regex("""^([\d_]+)( \* MB)?$""").find(value)?.let { match ->
            val number = match.groupValues[1].replace("_", "").toLong()
            return if (match.groupValues[2].isEmpty()) number else number * 1024L * 1024L
        }
        val constant = Regex("""^([A-Za-z_][A-Za-z0-9_]*)$""").find(value)?.groupValues?.get(1) ?: error("清单里认不出字节数的值：$value")
        val definition = Regex("""^(?:export )?const $constant = ([\d_]+);?$""", RegexOption.MULTILINE)
        val manifest = manifestFile.readText()
        definition.find(manifest)?.let { return it.groupValues[1].replace("_", "").toLong() }
        // 数组求和（dotnet 的 DOTNET_EXTRA_BYTES = DOTNET_EXTRA_PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0)）：把数组里各项的 bytes 加起来。
        val reduce = Regex(
            """^(?:export )?const $constant = ([A-Za-z_][A-Za-z0-9_]*)\.reduce\(\(sum, \w+\) => sum \+ \w+\.bytes, 0\);?$""",
            RegexOption.MULTILINE,
        ).find(manifest)
        if (reduce != null) {
            val array = reduce.groupValues[1]
            val arrayBody = Regex("""^(?:export )?const $array = \[(.*?)^\];""", setOf(RegexOption.MULTILINE, RegexOption.DOT_MATCHES_ALL)).find(manifest)
                ?.groupValues?.get(1) ?: error("清单里没有数组 $array 的定义")
            return Regex("""\bbytes: ([\d_]+),""").findAll(arrayBody).sumOf { it.groupValues[1].replace("_", "").toLong() }
        }
        val importedFrom = Regex("""import \{[^}]*\b$constant\b[^}]*\} from "\./([^"]+)";""").find(manifest)
            ?: error("清单里没有常量 $constant 的定义，也没有 import 它的语句")
        val source = File(manifestFile.parentFile, importedFrom.groupValues[1])
        return definition.find(source.readText())?.groupValues?.get(1)?.replace("_", "")?.toLong()
            ?: error("${source.path} 里没有常量 $constant 的定义")
    }
}
