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

        // 下载总时限：dotnet 20 分钟，ocr 15 分钟，latex 30 分钟，其它工具 10 分钟。
        assertEquals(
            "大包最多允许下载 20 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("dotnet", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "大包最多允许下载 15 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("ocr", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "大包最多允许下载 30 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("latex", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )
        assertEquals(
            "大包最多允许下载 10 分钟；核对校验值并装好后会自动删掉下载包。",
            cliJobBanner(CliStore.InstallJob("php", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), emptyList()).hintText,
        )

        // 清单 / 列表里带了 downloadTimeoutMs 时优先用它（毫秒换算成分钟）；字段也能从 JSON 里解析出来。
        val ocrWithTimeout = CliStore.Available(
            "ocr", "OCR（外置）", "5.0.0a18", "", 0L, 0L, false, null, null, null,
            requires = "python", runtime = "python", downloadTimeoutMs = 15 * 60_000L,
        )
        val parsedTimeout = CliStore.parseList(
            """{"ok":true,"installed":[{"name":"ocr","version":"5.0.0a18","downloadTimeoutMs":900000}],"available":[{"name":"latex","version":"2020","downloadTimeoutMs":1800000}]}""",
        )
        assertEquals(900_000L, parsedTimeout.tools.single().downloadTimeoutMs)
        assertEquals(1_800_000L, parsedTimeout.available.single().downloadTimeoutMs)
        val customTimeout = ocrWithTimeout.copy(downloadTimeoutMs = 25 * 60_000L)
        assertTrue(
            cliJobBanner(CliStore.InstallJob("ocr", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), listOf(customTimeout), emptyList())
                .hintText.contains("25 分钟"),
        )
        val latexTool = CliStore.Tool(
            "latex", "LaTeX（外置）", "2020.20210202-3", true, null, emptyList(), false, 0L, 147_734_115L, null,
            requires = "python", runtime = "python", downloadTimeoutMs = 40 * 60_000L,
        )
        assertTrue(
            cliJobBanner(CliStore.InstallJob("latex", CliStore.PHASE_DOWNLOAD, 0L, 0L, null), emptyList(), listOf(latexTool))
                .hintText.contains("40 分钟"),
        )
        assertEquals(15, cliDownloadTimeoutMinutes("ocr"))
        assertEquals(15, cliDownloadTimeoutMinutes("ocr", 900_000L))
        assertEquals(30, cliDownloadTimeoutMinutes("latex"))
        assertEquals(10, cliDownloadTimeoutMinutes("php"))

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
        val existingNames = listOf("libtv", "python", "ffmpeg", "curl", "rust", "jdk", "dart", "r", "octave", "php", "imagemagick", "dotnet")
        // 1.7.4 加 sqlline / ssh，1.7.5 保留 ocr / latex（位置可能在末尾或父工具旁边），1.7.7 加 pandoc（末尾）；老工具的相对顺序不变，Godot 本版撤下。
        val addedLater = listOf("sqlline", "ssh", "ocr", "latex", "pandoc").filter { it in names }
        assertEquals(existingNames, names.filter { it !in addedLater })
        assertEquals((existingNames + addedLater).sorted(), names.sorted())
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
        // sqlline 的字节数先在包清单常量里核对（清单条目还没加进来时也照样核；清单加了以后上面循环还会再核一次）。
        val sqllinePackages = File(manifestFile.parentFile, "sqlline-packages.mjs").takeIf { it.isFile } ?: return
        val packageText = sqllinePackages.readText()
        fun sqllineConstant(konst: String): Long =
            Regex("""^export const $konst = ([\d_]+);""", RegexOption.MULTILINE).find(packageText)?.groupValues?.get(1)?.replace("_", "")?.toLong()
                ?: error("sqlline-packages.mjs 里没有常量 $konst")
        assertEquals(
            "sqlline 的 downloadBytes 和包清单对不上（改 data/CliStore.kt 的 defaultDownloadBytes）",
            sqllineConstant("SQLLINE_DOWNLOAD_BYTES"),
            CliStore.defaultDownloadBytes("sqlline"),
        )
        assertEquals(
            "sqlline 的 installedBytes 和包清单对不上（改 data/CliStore.kt 的 defaultInstalledBytes）",
            sqllineConstant("SQLLINE_INSTALLED_BYTES"),
            CliStore.defaultInstalledBytes("sqlline"),
        )
        // 1.7.4 的 ssh：两个字节数也对着生成器算出来的常量（engine/cli/ssh-packages.mjs）。
        val sshPackages = File(manifestFile.parentFile, "ssh-packages.mjs").takeIf { it.isFile } ?: return
        val sshText = sshPackages.readText()
        fun sshConstant(konst: String): Long =
            Regex("""^export const $konst = ([\d_]+);""", RegexOption.MULTILINE).find(sshText)?.groupValues?.get(1)?.replace("_", "")?.toLong()
                ?: error("ssh-packages.mjs 里没有常量 $konst")
        assertEquals(
            "ssh 的 downloadBytes 和包清单对不上（改 data/CliStore.kt 的 defaultDownloadBytes）",
            sshConstant("SSH_DOWNLOAD_BYTES"),
            CliStore.defaultDownloadBytes("ssh"),
        )
        assertEquals(
            "ssh 的 installedBytes 和包清单对不上（改 data/CliStore.kt 的 defaultInstalledBytes）",
            sshConstant("SSH_INSTALLED_BYTES"),
            CliStore.defaultInstalledBytes("ssh"),
        )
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
        // r 不配两档，没有两档的短说明；显示名带「（外置）」，叫「R工程（外置）」。
        assertEquals("R工程（外置）", CliStore.defaultDisplayName("r", null))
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
        assertEquals("R工程（外置）", card.displayName)
        assertEquals("v4.5.1", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 145 MB", card.metaLine)
        assertNull(card.disabledHint)
        // 关掉开关：走通用的那条停用说明（程序和数据留着）。
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val rAvail = page.availableCards.single()
        assertEquals("R工程（外置）", rAvail.displayName)
        assertEquals(CliStore.defaultSummary("r"), rAvail.summary)
        assertEquals("下载约 86 MB · 装好约 146 MB · 不用登录 · 点开看介绍", rAvail.footerLine)

        // 装好 / 删掉的提示：r 和 dart 一样没有两档，走「其它」那两条。
        assertEquals(
            "已装好「R工程（外置）」（v4.5.1），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("r", rAvail.item))
        assertEquals(
            "已删除「R工程（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("r", "R工程（外置）", broken = false),
        )
    }

    @Test
    fun `r detail and confirm dialogs say no new packages switch only and no login`() {
        val r = CliStore.Available(
            "r",
            "R工程（外置）",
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
        assertEquals("R工程（外置）", detail.title)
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
        assertEquals("安装「R工程（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("86 MB") && install.description.contains("146 MB"))
        assertTrue(install.description.contains("8 GB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：工作区里的文件不受影响。
        val rTool = CliStore.Tool("r", "R工程（外置）", "4.5.1", true, null, emptyList(), false, 0L, 152_279_441L, null)
        val remove = cliRemoveConfirmDialog(rTool)
        assertEquals("删除「R工程（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 R"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `octave offline defaults match the manifest and finalized copy`() {
        // 引擎还没报出清单时的离线默认表：显示名、一句话简介（和引擎清单里 octave 条目的 description 逐字一样）、下载与装好字节数。
        // octave 不配两档；界面上不叫本名，叫「科学计算（外置）」。
        assertEquals("科学计算（外置）", CliStore.defaultDisplayName("octave", null))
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
        assertEquals("科学计算（外置）", card.displayName)
        assertEquals("v6.2.0", card.versionLabel)
        assertFalse(card.showModeSelector) // 不配两档，卡片上没有「使用方式」
        assertFalse(card.showClearLogin)
        assertEquals("共 111 MB", card.metaLine)
        assertNull(card.disabledHint)
        assertEquals(StringsSettings.CLI_DISABLED_HINT_OTHER, cliDisabledHint(card.tool.copy(enabled = false)))

        val octaveAvail = page.availableCards.single()
        assertEquals("科学计算（外置）", octaveAvail.displayName)
        assertEquals(CliStore.defaultSummary("octave"), octaveAvail.summary)
        assertEquals("下载约 40 MB · 装好约 112 MB · 不用登录 · 点开看介绍", octaveAvail.footerLine)

        // 装好 / 删掉的提示：octave 和 r 一样没有两档，走「其它」那两条。
        assertEquals(
            "已装好「科学计算（外置）」（v6.2.0），对应的使用技能也已出现。现在就能用。",
            CliStore.installSuccessNotice(card.tool),
        )
        assertEquals(CliStore.installSuccessNotice(card.tool), CliStore.installSuccessNoticeFallback("octave", octaveAvail.item))
        assertEquals(
            "已删除「科学计算（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("octave", "科学计算（外置）", broken = false),
        )
    }

    @Test
    fun `octave detail and confirm dialogs say not matlab compute only and no login`() {
        val octave = CliStore.Available(
            "octave",
            "科学计算（外置）",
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
        assertEquals("科学计算（外置）", detail.title)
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
        assertEquals("安装「科学计算（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("40 MB") && install.description.contains("112 MB"))
        assertTrue(install.description.contains("8 GB"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertFalse(install.description.contains("默认「省着用」"))

        // 卸载确认框：工作区里的文件不受影响。
        val octaveTool = CliStore.Tool("octave", "科学计算（外置）", "6.2.0", true, null, emptyList(), false, 0L, 116_549_412L, null)
        val remove = cliRemoveConfirmDialog(octaveTool)
        assertEquals("删除「科学计算（外置）」？", remove.title)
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
            "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置做不到的 TIFF / PSD / 相机 RAW / SVG、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版，以及 PS / EPS 栅格化（Ghostscript）和 PDF 页面图复杂后处理；普通 PDF 优先 document_screenshot / 内置 pdftoppm。下载约 52 MB、装好约 147 MB。",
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
            "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置做不到的 TIFF / PSD / 相机 RAW / SVG、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版，以及 PS / EPS 栅格化（Ghostscript）和 PDF 页面图复杂后处理；普通 PDF 优先 document_screenshot / 内置 pdftoppm。下载约 52 MB、装好约 147 MB。",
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
        assertTrue(body.contains("TIFF / PSD / ICO / 相机 RAW") && body.contains("SVG 转 PNG") && body.contains("透明通道") && body.contains("动图逐帧"))
        assertFalse(body.contains("TIFF / PSD / 相机 RAW / SVG / PDF"))
        assertTrue(body.contains("mogrify") && body.contains("montage") && body.contains("文字排版"))
        assertTrue(body.contains("imagemagick convert in.png out.jpg"))
        assertFalse("详情正文不能教裸 magick 命令", Regex("(?<!image)magick\\b", RegexOption.IGNORE_CASE).containsMatchIn(body))
        assertTrue(body.contains("8 个同名 shell 映射函数 convert / identify"))
        assertTrue(body.contains("name=imagemagick") && body.contains("不传 program"))
        assertTrue(body.contains("program=convert") && body.contains("args 不再重复子命令"))
        assertTrue(body.contains("conjure 因 MSL 被安全策略禁用"))
        assertTrue(body.contains("普通 PDF 不优先走 ImageMagick / Ghostscript") && body.contains("PS / EPS 栅格化") && body.contains("复杂后处理"))
        assertTrue(body.contains("document_screenshot") && body.contains("pdftoppm") && body.contains("禁用了 MSL"))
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

    @Test
    fun `sqlline offline defaults match the manifest and finalized copy`() {
        // 离线默认表：显示名、一句话简介（和引擎清单 / 英文表逐字一样）、下载与装好字节数、两档短说明、内存建议、依赖关系。
        assertEquals("SQLLine（外置）", CliStore.defaultDisplayName("sqlline", null))
        assertEquals(
            "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。",
            CliStore.defaultSummary("sqlline"),
        )
        assertEquals(19_276_275L, CliStore.defaultDownloadBytes("sqlline"))
        assertEquals(20_569_863L, CliStore.defaultInstalledBytes("sqlline"))
        assertEquals(
            "平时查 SQLite 用内置 python_run；要看表结构、换输出格式、跑 .sql 脚本时才用 SQLLine。",
            CliStore.defaultModeShortDesc("sqlline", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "成批的 SQL、大库、要反复查时直接用 SQLLine；单条简单查询仍可用内置 python_run。",
            CliStore.defaultModeShortDesc("sqlline", CliStore.MODE_HEAVY),
        )
        assertEquals("", CliStore.defaultModeShortDesc("sqlline", "unknown"))
        assertEquals("建议 12 GB 内存及以上的手机使用。", CliStore.defaultMemoryNote("sqlline"))
        assertEquals("jdk", CliStore.defaultRequires("sqlline"))
        assertEquals("jdk", CliStore.defaultRuntime("sqlline"))
        assertEquals("https://github.com/julianhyde/sqlline", CliStore.defaultUpstream("sqlline"))
        assertEquals("BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）", CliStore.defaultLicense("sqlline"))
        // 别的工具没有 requirements / runtime / 这些兜底。
        assertNull(CliStore.defaultRequires("jdk"))
        assertNull(CliStore.defaultRuntime("python"))
        assertNull(CliStore.defaultMemoryNote("php"))
        assertNull(CliStore.defaultLicense("php"))
        assertNull(CliStore.defaultUpstream("php"))

        // 服务器只报了名字和版本（没有大小、简介、modes、requires、runtime）：按离线默认表补齐。
        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"sqlline","version":"1.12.0","hasAuth":false}]}""")
            .available.single()
        assertEquals("SQLLine（外置）", item.displayName)
        assertEquals("1.12.0", item.version)
        assertEquals(CliStore.defaultSummary("sqlline"), item.description)
        assertEquals(19_276_275L, item.downloadBytes)
        assertEquals(20_569_863L, item.installedBytes)
        assertEquals("jdk", item.requires)
        assertEquals("jdk", item.runtime)
        assertEquals("建议 12 GB 内存及以上的手机使用。", item.memoryNote)
        assertEquals("BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）", item.license)
        assertEquals("https://github.com/julianhyde/sqlline", item.upstream)
        assertFalse(item.hasAuth)
        assertEquals("下载约 19 MB · 装好约 20 MB · 不用登录 · 点开看介绍", cliAvailableFooterLine(item))

        // 已装卡片：服务器只报名字、版本、开关和两档，requires / runtime 缺省也按离线表补成 jdk。
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "sqlline", "version": "1.12.0", "enabled": true, "mode": "necessary",
                  "modes": ["necessary", "heavy"], "hasAuth": false, "homeBytes": 0, "installedBytes": 20569863 }
              ],
              "available": []
            }
        """.trimIndent()
        val snapshot = CliStore.parseList(json)
        val tool = snapshot.tools.single()
        assertEquals("jdk", tool.requires)
        assertEquals("jdk", tool.runtime)
        assertEquals("SQLLine（外置）", tool.displayName)
        assertEquals("v1.12.0", cliVersionLabel(tool.version))
        assertEquals(
            listOf(
                "省着用：平时查 SQLite 用内置 python_run；要看表结构、换输出格式、跑 .sql 脚本时才用 SQLLine。",
                "大活优先：成批的 SQL、大库、要反复查时直接用 SQLLine；单条简单查询仍可用内置 python_run。",
            ),
            cliModeExplanationLines(tool),
        )

        // 装好 / 删掉的提示：有两档，删掉时说明 JDK（外置）不受影响。
        assertEquals(
            "已装好「SQLLine（外置）」（v1.12.0），对应的使用技能也已出现。默认「省着用」，现在就能用。",
            CliStore.installSuccessNotice(tool),
        )
        assertEquals(CliStore.installSuccessNotice(tool), CliStore.installSuccessNoticeFallback("sqlline", item))
        assertEquals(
            "已删除「SQLLine（外置）」：程序和对应技能都清掉了。JDK（外置）不受影响，以后要用可以随时重装。",
            CliStore.removeSuccessNotice("sqlline", "SQLLine（外置）", broken = false),
        )
    }

    @Test
    fun `ssh offline defaults match the manifest and finalized copy`() {
        // 离线默认表：显示名、简介（和引擎 catalog.ssh.description 逐字一样）、下载 / 装好字节数、许可、上游、内存建议。
        assertEquals("SSH（外置）", CliStore.defaultDisplayName("ssh", null))
        assertEquals(
            "OpenSSH 10.0p2 客户端（Debian 13 官方包）：ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent，能连远程主机执行命令、传文件、做端口转发，也能让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4。下载约 5 MB、装好约 15 MB。",
            CliStore.defaultSummary("ssh"),
        )
        assertEquals(5_505_680L, CliStore.defaultDownloadBytes("ssh"))
        assertEquals(15_933_391L, CliStore.defaultInstalledBytes("ssh"))
        assertEquals("OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/", CliStore.defaultLicense("ssh"))
        assertEquals("https://www.openssh.com/", CliStore.defaultUpstream("ssh"))
        assertEquals("客户端占用不大（启动前按 64 MB 预留）；建议 8 GB 内存及以上的手机使用。", CliStore.defaultMemoryNote("ssh"))
        assertNull(CliStore.defaultRequires("ssh"))
        assertNull(CliStore.defaultRuntime("ssh"))

        val item = CliStore.parseList("""{"ok":true,"installed":[],"available":[{"name":"ssh","version":"10.0p2","hasAuth":false}]}""")
            .available.single()
        assertEquals("SSH（外置）", item.displayName)
        assertEquals("10.0p2", item.version)
        assertEquals(CliStore.defaultSummary("ssh"), item.description)
        assertEquals(5_505_680L, item.downloadBytes)
        assertEquals(15_933_391L, item.installedBytes)
        assertEquals("下载约 6 MB · 装好约 16 MB · 不用登录 · 点开看介绍", cliAvailableFooterLine(item))
        assertEquals(
            "已删除「SSH（外置）」：程序、工具家里的密钥和对应技能都清掉了。工作区里的文件不受影响，以后要用可以随时重装。",
            CliStore.removeSuccessNotice("ssh", "SSH（外置）", broken = false),
        )
    }

    @Test
    fun `ssh detail and confirm dialogs explain key-only ipv4 only risks and switch only`() {
        val ssh = CliStore.Available(
            "ssh",
            "SSH（外置）",
            "10.0p2",
            "OpenSSH 10.0p2 客户端（Debian 13 官方包）：ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent，能连远程主机执行命令、传文件、做端口转发，也能让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4。下载约 5 MB、装好约 15 MB。",
            5_505_680L,
            15_933_391L,
            false,
            "OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/",
            "https://www.openssh.com/",
            "客户端占用不大（启动前按 64 MB 预留）；建议 8 GB 内存及以上的手机使用。",
        )
        val detail = cliToolDetail(ssh)
        assertEquals("SSH（外置）", detail.title)
        assertEquals("v10.0p2 · 官方 Linux 版 · OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/", detail.subtitle)
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("OpenSSH 10.0p2"))
        assertTrue(body.contains("18 个包") && body.contains("glibc 2.41"))
        assertTrue(body.contains("ssh 在远程主机上执行命令") && body.contains("scp / sftp 传文件"))
        assertTrue(body.contains("-L / -R / -D 端口转发"))
        assertTrue(body.contains("GIT_SSH_COMMAND / GIT_SSH_VARIANT=ssh"))
        assertTrue(body.contains("主入口 ssh") && body.contains("ssh-keygen") && body.contains("ssh-agent"))
        assertTrue(body.contains("ssh-copy-id 是脚本"))
        assertTrue(body.contains("没有伪终端") && body.contains("只能密钥认证"))
        assertTrue(body.contains("只能连 IPv4"))
        assertTrue(body.contains("files/cli-home/ssh/.ssh"))
        assertTrue(body.contains("私钥外传") && body.contains("restrict / from="))
        assertTrue(body.contains("只有开关、不分「省着用 / 大活优先」两档"))
        assertEquals("下载约 6 MB，装好约占 16 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        assertEquals(
            "客户端占用不大（启动前按 64 MB 预留）；建议 8 GB 内存及以上的手机使用。",
            detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single(),
        )

        val install = cliInstallConfirmDialog(ssh)
        assertFalse(install.danger)
        assertEquals("安装「SSH（外置）」？", install.title)
        assertTrue(install.description.contains("6 MB") && install.description.contains("16 MB"))
        assertTrue(install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_SSH))
        assertTrue(install.description.contains("App 里没有内置的 SSH，它只有开关、不分两档"))

        val remove = cliRemoveConfirmDialog(CliStore.Tool("ssh", "SSH（外置）", "10.0p2", true, null, emptyList(), false, 0L, 15_933_391L, null))
        assertEquals("删除「SSH（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 SSH 程序"))
        assertTrue(remove.description.contains("生成的密钥和 known_hosts"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `requires and runtime parse from installed and available entries`() {
        val json = """
            {
              "ok": true,
              "installed": [
                { "name": "jdk", "version": "21.0.13.1", "enabled": true, "modes": ["necessary", "heavy"],
                  "hasAuth": false, "homeBytes": 0, "installedBytes": 362366641 },
                { "name": "sqlline", "version": "1.12.0", "enabled": true, "modes": ["necessary", "heavy"],
                  "hasAuth": false, "homeBytes": 0, "installedBytes": 20569863,
                  "requires": "jdk", "runtime": "jdk" }
              ],
              "available": [
                { "name": "php", "version": "8.4.29", "hasAuth": false },
                { "name": "sqlline", "version": "1.12.0", "hasAuth": false, "requires": "jdk", "runtime": "jdk" }
              ]
            }
        """.trimIndent()
        val snapshot = CliStore.parseList(json)
        val tools = snapshot.tools.associateBy { it.name }
        assertNull(tools.getValue("jdk").requires)
        assertNull(tools.getValue("jdk").runtime)
        assertEquals("jdk", tools.getValue("sqlline").requires)
        assertEquals("jdk", tools.getValue("sqlline").runtime)
        val available = snapshot.available.associateBy { it.name }
        assertNull(available.getValue("php").requires)
        assertNull(available.getValue("php").runtime)
        assertEquals("jdk", available.getValue("sqlline").requires)
        assertEquals("jdk", available.getValue("sqlline").runtime)
        // 别的工具就算以后带上了这两个键也照常解析。
        val explicit = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"custom","version":"1.0","requires":"python","runtime":"python"}]}""",
        ).available.single()
        assertEquals("python", explicit.requires)
        assertEquals("python", explicit.runtime)
    }

    @Test
    fun `sqlline detail and confirm dialogs explain sqlite jdk prerequisite and two modes`() {
        val sqlline = CliStore.Available(
            "sqlline",
            "SQLLine（外置）",
            "1.12.0",
            "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。",
            19_276_275L,
            20_569_863L,
            false,
            "BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）",
            "https://github.com/julianhyde/sqlline",
            "建议 12 GB 内存及以上的手机使用。",
            requires = "jdk",
            runtime = "jdk",
        )

        val detail = cliToolDetail(sqlline)
        assertEquals("SQLLine（外置）", detail.title)
        assertEquals(
            "v1.12.0 · 官方 Linux 版 · BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）",
            detail.subtitle,
        )
        // 照 PHP / C# 的五节结构。
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("SQLLine 1.12.0") && body.contains("带全部依赖的 jar"))
        assertTrue(body.contains("JDBC") && body.contains("Apache Hive") && body.contains("Beeline"))
        assertTrue(body.contains("!tables") && body.contains("!columns") && body.contains("成批跑 SQL"))
        assertTrue(body.contains("table / csv / tsv / json") && body.contains(".sql 脚本"))
        assertTrue(body.contains(".sqlite / .db") && body.contains("内置 Python 的 sqlite3"))
        assertTrue(body.contains("cli_run") && body.contains("-e") && body.contains("非交互"))
        assertTrue(body.contains("入口只有 sqlline 一个"))
        assertTrue(body.contains("SQLite、MySQL、PostgreSQL 三个纯 Java 的 JDBC 驱动") && body.contains("sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15"))
        assertTrue(body.contains("也能用 JDBC 连 MySQL / PostgreSQL"))
        assertFalse(body.contains("只带 SQLite"))
        assertTrue(body.contains("没有 CSV 导入") && body.contains("内置 Python"))
        assertTrue(body.contains("数据库文件必须在当前工作区里"))
        assertTrue(body.contains("要先装好并打开 JDK（外置）") && body.contains("卸载 JDK 前要先卸载它"))
        assertTrue(body.contains("默认「省着用」") && body.contains("大活优先") && body.contains("装的内容不分档"))
        assertTrue(body.contains("BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）"))
        assertFalse(body.contains("项目级 JDK"))
        assertEquals("下载约 19 MB，装好约占 20 MB（装完自动删掉下载包）。", detail.sections.first { it.heading == "占多大地方" }.paragraphs.single())
        assertEquals("建议 12 GB 内存及以上的手机使用。", detail.sections.first { it.heading == "设备内存建议" }.paragraphs.single())

        // 安装确认框：大小、内存建议、要先装并打开 JDK（外置）、两档都要说清。
        val install = cliInstallConfirmDialog(sqlline)
        assertFalse(install.danger)
        assertEquals("安装「SQLLine（外置）」？", install.title)
        assertEquals("安装", install.confirmLabel)
        assertTrue(install.description.contains("19 MB") && install.description.contains("20 MB"))
        assertTrue(install.description.contains("建议 12 GB 内存及以上的手机使用。"))
        assertTrue(install.description.contains("要先装好并打开 JDK（外置）"))
        assertTrue(install.description.contains("默认「省着用」"))
        assertFalse(install.description.contains("只有开关、不分两档"))

        // 卸载确认框：JDK（外置）和工作区里的文件都不受影响。
        val sqllineTool = CliStore.Tool(
            "sqlline", "SQLLine（外置）", "1.12.0", true, "necessary", emptyList(), false, 0L, 20_569_863L, null,
            requires = "jdk", runtime = "jdk",
        )
        val remove = cliRemoveConfirmDialog(sqllineTool)
        assertEquals("删除「SQLLine（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("外置 SQLLine"))
        assertTrue(remove.description.contains("JDK（外置）"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `sqlline is a sub option under the jdk card and never in the available list`() {
        val jdkInstalled = """{"name":"jdk","version":"21.0.13.1","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":362366641}"""
        val jdkDisabled = """{"name":"jdk","version":"21.0.13.1","enabled":false,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":362366641}"""
        val sqllineInstalled = """{"name":"sqlline","version":"1.12.0","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":20569863,"requires":"jdk","runtime":"jdk"}"""
        val sqllineAvailable = """{"name":"sqlline","version":"1.12.0","hasAuth":false,"requires":"jdk","runtime":"jdk"}"""

        // 1) JDK 没装：没有子项，sqlline 哪儿都不出现（连「能装的」里也没有），只在 JDK 的详情里有那一句。
        val noJdk = parseCliListToPageModel(
            """{"ok":true,"installed":[],"available":[$jdkInstalled,$sqllineAvailable]}""",
        )
        assertTrue(noJdk.installedCards.isEmpty())
        assertEquals(listOf("jdk"), noJdk.availableCards.map { it.item.name })
        assertTrue(noJdk.installedCards.none { it.subOption != null })
        assertTrue(noJdk.availableCards.none { it.item.name == "sqlline" })
        val jdkDetailBody = cliToolDetail(noJdk.availableCards.single().item).sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(jdkDetailBody.contains("装好之后，还可以在它底下加装 SQLLine（外置）"))
        assertFalse(noJdk.showAllInstalledNote)

        // 2) JDK 装着、开着，sqlline 没装：子项给安装入口和详情；不在「能装的」里；「全装了」不出现（子项还能装）。
        val jdkOn = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled],"available":[$sqllineAvailable]}""",
        )
        assertEquals(1, jdkOn.installedCards.size)
        val jdkCardOn = jdkOn.installedCards.single()
        assertEquals("jdk", jdkCardOn.tool.name)
        assertNotNull(jdkCardOn.subOption)
        val subAvailable = jdkCardOn.subOption!!
        assertNull(subAvailable.tool)
        assertNull(subAvailable.installed)
        assertEquals("sqlline", subAvailable.item?.name)
        assertEquals("SQLLine（外置）", subAvailable.available?.displayName)
        assertEquals(CliStore.defaultSummary("sqlline"), subAvailable.available?.summary)
        assertEquals("下载约 19 MB · 装好约 20 MB · 不用登录 · 点开看介绍", subAvailable.available?.footerLine)
        assertNull(subAvailable.hint)
        assertTrue(jdkOn.availableCards.isEmpty())
        assertFalse(jdkOn.showAllInstalledNote)
        // 子项的详情照 sqlline 的定稿文案。
        val subDetail = cliToolDetail(subAvailable.item!!)
        assertEquals("SQLLine（外置）", subDetail.title)
        assertTrue(subDetail.sections.any { it.heading == "设备内存建议" && it.paragraphs.first().contains("12 GB") })

        // 3) JDK 装着、关着，sqlline 没装：子项照给（安装入口在、卡片带提示）；同样不在「能装的」里。
        val jdkOff = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkDisabled],"available":[$sqllineAvailable]}""",
        )
        val jdkCardOff = jdkOff.installedCards.single()
        assertFalse(jdkCardOff.enabled)
        assertNotNull(jdkCardOff.subOption)
        assertEquals("sqlline", jdkCardOff.subOption?.item?.name)
        // 提示挂在子项上（安装按钮在界面上置灰）。
        assertEquals("需要先打开 JDK（外置）才能使用", jdkCardOff.subOption?.hint)
        assertTrue(jdkOff.availableCards.isEmpty())
        assertFalse(jdkOff.showAllInstalledNote)

        // 4) JDK 装着、开着，sqlline 装着：子项给已装卡片（开关、档位、卸载）；sqlline 不在顶层「已装」里。
        val allInstalled = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled,$sqllineInstalled],"available":[]}""",
        )
        assertEquals(listOf("jdk"), allInstalled.installedCards.map { it.tool.name })
        val subInstalled = allInstalled.installedCards.single().subOption!!
        assertEquals("sqlline", subInstalled.tool?.name)
        assertNull(subInstalled.available)
        assertNull(subInstalled.hint)
        val subCard = subInstalled.installed!!
        assertTrue(subCard.enabled)
        assertTrue(subCard.showModeSelector)
        assertEquals("necessary", subCard.selectedMode)
        assertEquals(listOf("necessary" to "省着用（默认）", "heavy" to "大活优先"), subCard.modeOptions)
        assertEquals(
            listOf(
                "省着用：平时查 SQLite 用内置 python_run；要看表结构、换输出格式、跑 .sql 脚本时才用 SQLLine。",
                "大活优先：成批的 SQL、大库、要反复查时直接用 SQLLine；单条简单查询仍可用内置 python_run。",
            ),
            subCard.modeLines,
        )
        assertFalse(subCard.showClearLogin)
        assertTrue(subCard.metaLine.contains("MB"))
        assertTrue(allInstalled.availableCards.isEmpty())
        // 所有工具都装了（清单里 sqlline 是 JDK 的子项），「全装了」那句要出现。
        assertTrue(allInstalled.showAllInstalledNote)

        // 5) JDK 装着但关着，sqlline 装着：子项照给，带「需要先打开 JDK（外置）」的提示。
        val installedWithJdkOff = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkDisabled,$sqllineInstalled],"available":[]}""",
        )
        val offSub = installedWithJdkOff.installedCards.single().subOption!!
        assertEquals("sqlline", offSub.tool?.name)
        assertEquals("需要先打开 JDK（外置）才能使用", offSub.hint)
        assertTrue(installedWithJdkOff.showAllInstalledNote)

        // 6) sqlline 自己的开关关着：子项是已装卡片，但收起档位、显示停用说明；JDK 开着时没有 JDK 提示。
        val sqllineOff = sqllineInstalled.replace("\"enabled\":true", "\"enabled\":false")
        val subSelfOff = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled,$sqllineOff],"available":[]}""",
        ).installedCards.single().subOption!!
        assertFalse(subSelfOff.installed!!.enabled)
        assertFalse(subSelfOff.installed!!.showModeSelector)
        assertNotNull(subSelfOff.installed!!.disabledHint)
        assertNull(subSelfOff.hint)

        // 7) 别的工具还能装时照常排在「能装的」里，只把 sqlline 拿掉。
        val withOther = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled],"available":[$sqllineAvailable,{"name":"php","version":"8.4.29","hasAuth":false}]}""",
        )
        assertEquals(listOf("php"), withOther.availableCards.map { it.item.name })
        assertFalse(withOther.showAllInstalledNote)
        assertEquals("sqlline", withOther.installedCards.single().subOption?.item?.name)
    }

    @Test
    fun `python parent attaches ocr and latex as multiple sub options`() {
        val pythonInstalled = """{"name":"python","version":"3.13.18","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val ocrAvailable = """{"name":"ocr","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""
        val latexAvailable = """{"name":"latex","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""

        // Python 装着、开着，ocr / latex 都还没装：两个子项都挂在 Python 卡片底下，顶层「能装的」里没有它们。
        val page = parseCliListToPageModel(
            """{"ok":true,"installed":[$pythonInstalled],"available":[$ocrAvailable,$latexAvailable]}""",
        )
        assertEquals(listOf("python"), page.installedCards.map { it.tool.name })
        val python = page.installedCards.single()
        assertEquals("Python（外置）", python.displayName)
        assertEquals("Python 的可选扩展", python.subOptionTitle)
        assertEquals(listOf("ocr", "latex"), python.subOptions.map { it.item?.name })
        assertTrue(python.subOptions.all { it.installed == null && it.available != null && it.hint == null })
        assertTrue(page.availableCards.isEmpty())
        assertFalse(page.showAllInstalledNote)
        // 两个子项的详情都按各自 item 拿到（不在顶层重复列）。
        page.installedCards.single().subOptions.forEach { sub ->
            assertNotNull(cliToolDetail(sub.item!!))
        }

        // 引擎没报子项的 requires 时，CliStore 的离线默认表也能把它们挂到 Python 底下。
        val fallback = parseCliListToPageModel(
            """{"ok":true,"installed":[$pythonInstalled],"available":[{"name":"ocr","version":"1.0.0","hasAuth":false},{"name":"latex","version":"1.0.0","hasAuth":false}]}""",
        )
        assertEquals(listOf("ocr", "latex"), fallback.installedCards.single().subOptions.map { it.item?.name })
        assertEquals("python", CliStore.defaultRequires("ocr"))
        assertEquals("python", CliStore.defaultRuntime("latex"))
    }

    @Test
    fun `python parent mixes one installed child and one available child`() {
        val pythonInstalled = """{"name":"python","version":"3.13.18","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val ocrInstalled = """{"name":"ocr","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":1024,"requires":"python","runtime":"python"}"""
        val latexAvailable = """{"name":"latex","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""

        val page = parseCliListToPageModel(
            """{"ok":true,"installed":[$pythonInstalled,$ocrInstalled],"available":[$latexAvailable]}""",
        )
        assertEquals(listOf("python"), page.installedCards.map { it.tool.name })
        val subOptions = page.installedCards.single().subOptions
        assertEquals(2, subOptions.size)
        assertEquals("ocr", subOptions[0].tool?.name)
        assertNull(subOptions[0].available)
        assertNull(subOptions[0].hint)
        assertEquals("latex", subOptions[1].item?.name)
        assertNull(subOptions[1].installed)
        assertNull(subOptions[1].hint)
        // 子项还能装（latex），「全装了」不出现。
        assertTrue(page.availableCards.isEmpty())
        assertFalse(page.showAllInstalledNote)
    }

    @Test
    fun `python parent with both children installed shows both under the parent`() {
        val pythonInstalled = """{"name":"python","version":"3.13.18","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val ocrInstalled = """{"name":"ocr","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":1024,"requires":"python","runtime":"python"}"""
        val latexInstalled = """{"name":"latex","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":2048,"requires":"python","runtime":"python"}"""

        val page = parseCliListToPageModel(
            """{"ok":true,"installed":[$pythonInstalled,$ocrInstalled,$latexInstalled],"available":[]}""",
        )
        assertEquals(listOf("python"), page.installedCards.map { it.tool.name })
        val python = page.installedCards.single()
        assertEquals("Python 的可选扩展", python.subOptionTitle)
        assertEquals(listOf("ocr", "latex"), python.subOptions.map { it.tool?.name })
        assertTrue(python.subOptions.all { it.installed != null && it.available == null && it.hint == null })
        assertTrue(page.availableCards.isEmpty())
        assertTrue(page.showAllInstalledNote)
    }

    @Test
    fun `python parent disabled hints every child and missing parent hides them`() {
        val pythonEnabled = """{"name":"python","version":"3.13.18","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val pythonDisabled = """{"name":"python","version":"3.13.18","enabled":false,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val ocrInstalled = """{"name":"ocr","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":1024,"requires":"python","runtime":"python"}"""
        val ocrAvailable = """{"name":"ocr","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""
        val latexAvailable = """{"name":"latex","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""

        // 父工具停用：装了的和没装的子项都带「先打开 Python（外置）」的提示。
        val disabled = parseCliListToPageModel(
            """{"ok":true,"installed":[$pythonDisabled,$ocrInstalled],"available":[$latexAvailable]}""",
        )
        val pythonOff = disabled.installedCards.single()
        assertEquals(listOf("ocr", "latex"), pythonOff.subOptions.map { it.item?.name ?: it.tool?.name })
        assertTrue(pythonOff.subOptions.all { it.hint == "需要先打开 Python（外置）才能使用" })
        // 详情页里的同一提示也按父工具找。
        val latexItem = pythonOff.subOptions.first { it.item?.name == "latex" }.item!!
        assertEquals("需要先打开 Python（外置）才能使用", cliSubOptionBlockedHint(disabled, latexItem))

        // 父工具没装：子项哪儿都不出现（连「能装的」里也没有），只留父工具自己可装。
        val noParent = parseCliListToPageModel(
            """{"ok":true,"installed":[$ocrInstalled],"available":[$pythonEnabled,$ocrAvailable,$latexAvailable]}""",
        )
        assertTrue(noParent.installedCards.isEmpty())
        assertEquals(listOf("python"), noParent.availableCards.map { it.item.name })
        assertTrue(noParent.installedCards.none { it.subOptions.isNotEmpty() })
        assertFalse(noParent.showAllInstalledNote)
    }

    @Test
    fun `jdk and python each keep their own sub options at the same time`() {
        val jdkInstalled = """{"name":"jdk","version":"21.0.13.1","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":362366641}"""
        val sqllineInstalled = """{"name":"sqlline","version":"1.12.0","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":20569863,"requires":"jdk","runtime":"jdk"}"""
        val pythonInstalled = """{"name":"python","version":"3.13.18","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":78643200}"""
        val ocrInstalled = """{"name":"ocr","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":1024,"requires":"python","runtime":"python"}"""
        val latexInstalled = """{"name":"latex","version":"1.0.0","enabled":true,"modes":[],"hasAuth":false,"homeBytes":0,"installedBytes":2048,"requires":"python","runtime":"python"}"""
        val sqllineAvailable = """{"name":"sqlline","version":"1.12.0","hasAuth":false,"requires":"jdk","runtime":"jdk"}"""
        val latexAvailable = """{"name":"latex","version":"1.0.0","hasAuth":false,"requires":"python","runtime":"python"}"""

        val allInstalled = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled,$sqllineInstalled,$pythonInstalled,$ocrInstalled,$latexInstalled],"available":[]}""",
        )
        assertEquals(listOf("jdk", "python"), allInstalled.installedCards.map { it.tool.name })
        val jdkCard = allInstalled.installedCards.first { it.tool.name == "jdk" }
        val pythonCard = allInstalled.installedCards.first { it.tool.name == "python" }
        assertEquals("JDK 的可选扩展", jdkCard.subOptionTitle)
        assertEquals(listOf("sqlline"), jdkCard.subOptions.map { it.tool?.name })
        assertEquals("Python 的可选扩展", pythonCard.subOptionTitle)
        assertEquals(listOf("ocr", "latex"), pythonCard.subOptions.map { it.tool?.name })
        assertEquals("sqlline", jdkCard.subOption?.tool?.name)
        assertTrue(allInstalled.showAllInstalledNote)

        // 同时还有子项可装：按各自的 requires 归属，不串到另一张父卡片里。
        val mixed = parseCliListToPageModel(
            """{"ok":true,"installed":[$jdkInstalled,$pythonInstalled,$ocrInstalled],"available":[$sqllineAvailable,$latexAvailable]}""",
        )
        assertEquals(listOf("jdk", "python"), mixed.installedCards.map { it.tool.name })
        assertEquals(
            listOf("sqlline"),
            mixed.installedCards.first { it.tool.name == "jdk" }.subOptions.map { it.item?.name ?: it.tool?.name },
        )
        assertEquals(
            listOf("ocr", "latex"),
            mixed.installedCards.first { it.tool.name == "python" }.subOptions.map { it.item?.name ?: it.tool?.name },
        )
        assertTrue(mixed.availableCards.isEmpty())
        assertFalse(mixed.showAllInstalledNote)
    }

    @Test
    fun `offline display names mark external tools with the external suffix`() {
        assertEquals("ffmpeg（外置）", CliStore.defaultDisplayName("ffmpeg", null))
        assertEquals("curl（外置）", CliStore.defaultDisplayName("curl", null))
        assertEquals("R工程（外置）", CliStore.defaultDisplayName("r", null))
        assertEquals("科学计算（外置）", CliStore.defaultDisplayName("octave", null))
        // libtv 保持不动；引擎给了 displayName 就照引擎的。
        assertEquals("libtv", CliStore.defaultDisplayName("libtv", null))
        assertEquals("ffmpeg", CliStore.defaultDisplayName("ffmpeg", "ffmpeg"))

        val available = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"ffmpeg","version":"9.1","hasAuth":false},{"name":"curl","version":"7.74.0","hasAuth":false}]}""",
        ).available
        assertEquals(listOf("ffmpeg（外置）", "curl（外置）"), available.map { it.displayName })
        assertEquals("安装「ffmpeg（外置）」？", cliInstallConfirmDialog(available[0]).title)
        assertEquals("安装「curl（外置）」？", cliInstallConfirmDialog(available[1]).title)
    }

    @Test
    fun `ocr mode descriptions and fallback install notice carry two modes`() {
        assertEquals(
            "平时零星图片先让支持读图的模型直接看；要稳定的逐行文字和坐标、或模型读不清时才用 OCR（外置）。",
            CliStore.defaultModeShortDesc("ocr", CliStore.MODE_NECESSARY),
        )
        assertEquals(
            "成批图片、多页扫描件、反复识别直接用 OCR（外置）；单张能直接看清的图仍可由模型读。",
            CliStore.defaultModeShortDesc("ocr", CliStore.MODE_HEAVY),
        )
        assertEquals("", CliStore.defaultModeShortDesc("ocr", "unknown"))
        val tool = CliStore.parseList(
            """{"ok":true,"installed":[{"name":"ocr","version":"5.0.0a18","enabled":true,"modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":97807232}],"available":[]}""",
        ).tools.single()
        assertEquals(
            listOf(
                "省着用：平时零星图片先让支持读图的模型直接看；要稳定的逐行文字和坐标、或模型读不清时才用 OCR（外置）。",
                "大活优先：成批图片、多页扫描件、反复识别直接用 OCR（外置）；单张能直接看清的图仍可由模型读。",
            ),
            cliModeExplanationLines(tool),
        )
        val expectedNotice = "已装好「OCR（外置）」（v5.0.0a18），对应的使用技能也已出现。默认「省着用」，现在就能用。"
        assertEquals(expectedNotice, CliStore.installSuccessNotice(tool))
        val available = CliStore.Available("ocr", "OCR（外置）", "5.0.0a18", "", 0L, 0L, false, null, null, null)
        assertEquals(expectedNotice, CliStore.installSuccessNoticeFallback("ocr", available))
    }

    @Test
    fun `default install dialog keeps Chinese copy unchanged with and without memory note`() {
        val item = CliStore.Available(
            "custom", "自定义工具", "1.0.0", "简介", 1_000_000L, 2_000_000L, false, null, null, "建议 8 GB 内存及以上的手机使用。",
        )
        assertEquals(
            "需要联网下载约 1 MB，装好约占 2 MB（装完自动删掉下载包）。建议 8 GB 内存及以上的手机使用。装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。",
            cliInstallConfirmDialog(item).description,
        )
        assertEquals(
            "需要联网下载约 1 MB，装好约占 2 MB（装完自动删掉下载包）。装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。",
            cliInstallConfirmDialog(item.copy(memoryNote = null)).description,
        )
    }

    @Test
    fun `ocr detail install and remove explain python prerequisite project deps and modes`() {
        val item = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"ocr","version":"5.0.0a18","hasAuth":false}]}""",
        ).available.single()
        assertEquals("OCR（外置）", item.displayName)
        assertEquals("python", item.requires)
        assertEquals("python", item.runtime)
        assertEquals(96_993_731L, item.downloadBytes)
        assertEquals(97_807_232L, item.installedBytes)
        val detail = cliToolDetail(item)
        assertEquals("OCR（外置）", detail.title)
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("PP-OCRv6 small"))
        assertTrue(body.contains("Python（外置）") && body.contains("要先装好并打开 Python（外置）"))
        assertTrue(body.contains("167 MB") && body.contains("ocr-site"))
        assertTrue(body.contains("不能直接读 PDF"))
        assertTrue(body.contains("内置 pdftoppm") && body.contains("普通 PDF 不默认走 ImageMagick") && body.contains("PS / EPS"))
        assertFalse(body.contains("扫描页先用 document_screenshot 或 ImageMagick"))
        assertTrue(body.contains("默认「省着用」") && body.contains("大活优先"))
        assertTrue(body.contains("卸载 OCR 不删各项目依赖") && body.contains("设置 → 项目管理 → 项目依赖"))
        assertTrue(detail.sections.first { it.heading == "占多大地方" }.paragraphs.single().contains("下载约 93 MB，装好约占 94 MB"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("安装「OCR（外置）」？", install.title)
        assertTrue(install.description.contains("93 MB") && install.description.contains("94 MB"))
        assertTrue(install.description.contains("建议 8 GB 内存及以上的手机使用；大图或多页建议分批，最长边限制 1600。"))
        assertTrue(install.description.contains("要先装好并打开 Python（外置）"))
        assertTrue(install.description.contains("默认「省着用」"))
        assertTrue(install.description.contains("卸载不删各项目依赖") && install.description.contains("设置 → 项目管理 → 项目依赖"))
        val tool = CliStore.Tool(
            "ocr", "OCR（外置）", "5.0.0a18", true, "necessary", emptyList(), false, 0L, 97_807_232L, null,
            requires = "python", runtime = "python",
        )
        val remove = cliRemoveConfirmDialog(tool)
        assertEquals("删除「OCR（外置）」？", remove.title)
        assertTrue(remove.description.contains("外置 OCR 程序"))
        assertTrue(remove.description.contains("Python（外置）"))
        assertTrue(remove.description.contains("ocr-site") && remove.description.contains("设置 → 项目管理 → 项目依赖"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
        assertTrue(CliStore.removeSuccessNotice("ocr", "OCR（外置）", broken = false).contains("ocr-site"))
    }

    @Test
    fun `latex detail install and remove explain python prerequisite project deps and switch only`() {
        val item = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"latex","version":"2020.20210202-3","hasAuth":false}]}""",
        ).available.single()
        assertEquals("LaTeX（外置）", item.displayName)
        assertEquals("python", item.requires)
        assertEquals("python", item.runtime)
        assertEquals(127_336_340L, item.downloadBytes)
        assertEquals(147_734_115L, item.installedBytes)
        val detail = cliToolDetail(item)
        assertEquals("LaTeX（外置）", detail.title)
        assertEquals(listOf("这是什么", "能干什么", "占多大地方", "设备内存建议", "要不要登录"), detail.sections.map { it.heading })
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("XeLaTeX") && body.contains("ctex") && body.contains("Fandol"))
        assertTrue(body.contains("Python（外置）") && body.contains("要先装好并打开 Python（外置）"))
        assertTrue(body.contains("latex-texmf") && body.contains("87 MB") && body.contains("xelatex.fmt"))
        assertTrue(body.contains("tikz / pgf") && body.contains("biblatex") && body.contains("不能联网装宏包"))
        assertTrue(body.contains("只有开关、不分「省着用 / 大活优先」两档"))
        assertTrue(body.contains("卸载 LaTeX 不删各项目依赖") && body.contains("设置 → 项目管理 → 项目依赖"))
        assertTrue(detail.sections.first { it.heading == "占多大地方" }.paragraphs.single().contains("下载约 122 MB，装好约占 141 MB"))
        val install = cliInstallConfirmDialog(item)
        assertEquals("安装「LaTeX（外置）」？", install.title)
        assertTrue(install.description.contains("122 MB") && install.description.contains("141 MB"))
        assertTrue(install.description.contains("建议 8 GB 内存及以上的手机使用；大文档编译期间不要并行 OCR / 大计算。"))
        assertTrue(install.description.contains("要先装好并打开 Python（外置）"))
        assertTrue(install.description.contains("只有开关、不分两档"))
        assertTrue(install.description.contains("卸载不删各项目依赖") && install.description.contains("设置 → 项目管理 → 项目依赖"))
        val tool = CliStore.Tool(
            "latex", "LaTeX（外置）", "2020.20210202-3", true, null, emptyList(), false, 0L, 147_734_115L, null,
            requires = "python", runtime = "python",
        )
        val remove = cliRemoveConfirmDialog(tool)
        assertEquals("删除「LaTeX（外置）」？", remove.title)
        assertTrue(remove.description.contains("外置 LaTeX 程序"))
        assertTrue(remove.description.contains("Python（外置）"))
        assertTrue(remove.description.contains("latex-texmf") && remove.description.contains("设置 → 项目管理 → 项目依赖"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
        assertTrue(CliStore.removeSuccessNotice("latex", "LaTeX（外置）", broken = false).contains("latex-texmf"))
    }

    @Test
    fun `pandoc offline defaults match the manifest and switch only generic copy`() {
        // 1.7.7：离线默认表——显示名、简介（和引擎 catalog.pandoc.description 逐字一样）、下载 / 装好字节数、许可、上游、内存建议。
        // 独立工具：自己就是原生程序，不借任何运行时（没有 requires / runtime），只有开关、没有档位，也没有专属的项目依赖，
        // 详情 / 安装 / 删除确认都走通用文案。
        assertEquals("Pandoc（外置）", CliStore.defaultDisplayName("pandoc", null))
        assertEquals(
            "Pandoc 3.1.11.1（Debian 13 官方包，通用文档格式转换器）：把工作区里的 Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook 等转成 docx / pptx / html / epub / odt / LaTeX 等常用格式，补内置文档工具做不到的整篇互转和 rst / org / textile / man / docbook 等文本标记格式读写（读不了 doc / ppt / pptx，pptx 只写不读）；不能直接出 PDF——要可选文字的中文 PDF，先用它生成 .tex 再交给 LaTeX（外置）编译。下载约 27 MB、装好约 206 MB。",
            CliStore.defaultSummary("pandoc"),
        )
        assertEquals(27_432_972L, CliStore.defaultDownloadBytes("pandoc"))
        assertEquals(215_236_547L, CliStore.defaultInstalledBytes("pandoc"))
        assertEquals(
            "GPL-2.0-or-later（Pandoc 本体、pandoc-data；模板为 GPL-2.0-or-later / BSD-3-Clause 双许可）+ 各依赖库许可见 LICENSES/",
            CliStore.defaultLicense("pandoc"),
        )
        assertEquals("https://pandoc.org/", CliStore.defaultUpstream("pandoc"))
        assertEquals("建议 8 GB 内存及以上；长文档建议 12 GB。", CliStore.defaultMemoryNote("pandoc"))
        assertNull(CliStore.defaultRequires("pandoc"))
        assertNull(CliStore.defaultRuntime("pandoc"))

        val item = CliStore.parseList(
            """{"ok":true,"installed":[],"available":[{"name":"pandoc","version":"3.1.11.1+ds-2","hasAuth":false}]}""",
        ).available.single()
        assertEquals("Pandoc（外置）", item.displayName)
        assertEquals("3.1.11.1+ds-2", item.version)
        assertEquals(CliStore.defaultSummary("pandoc"), item.description)
        assertEquals(27_432_972L, item.downloadBytes)
        assertEquals(215_236_547L, item.installedBytes)
        assertNull(item.requires)
        assertNull(item.runtime)
        assertEquals("下载约 27 MB · 装好约 206 MB · 不用登录 · 点开看介绍", cliAvailableFooterLine(item))
        assertEquals(
            "已删除「Pandoc（外置）」：程序和对应技能都清掉了。以后要用可以随时重装。",
            CliStore.removeSuccessNotice("pandoc", "Pandoc（外置）", broken = false),
        )

        val detail = cliToolDetail(item)
        assertEquals("Pandoc（外置）", detail.title)
        assertTrue(detail.subtitle.contains("GPL-2.0-or-later"))
        val body = detail.sections.flatMap { it.paragraphs }.joinToString("\n")
        assertTrue(body.contains("通用文档格式转换器") && body.contains("不能直接出 PDF"))
        assertTrue(body.contains(StringsSettings.CLI_MEMORY_ADVICE_PANDOC))

        val install = cliInstallConfirmDialog(item)
        assertFalse(install.danger)
        assertEquals("安装「Pandoc（外置）」？", install.title)
        assertTrue(install.description.contains("27 MB") && install.description.contains("206 MB"))
        assertTrue(install.description.contains(StringsSettings.CLI_MEMORY_ADVICE_PANDOC))
        assertTrue(install.description.contains("装完当场能用，不用重启引擎"))
        assertFalse(install.description.contains("省着用"))

        val remove = cliRemoveConfirmDialog(
            CliStore.Tool("pandoc", "Pandoc（外置）", "3.1.11.1+ds-2", true, null, emptyList(), false, 0L, 215_236_547L, null),
        )
        assertEquals("删除「Pandoc（外置）」？", remove.title)
        assertTrue(remove.danger)
        assertTrue(remove.description.contains("「Pandoc（外置）」程序"))
        assertTrue(remove.description.contains("工作区里的文件不受影响"))
    }

    @Test
    fun `every installed CLI always uses reinstall label and title even when legacy updateAvailable is true`() {
        val pageLegacyFlag = parseCliListToPageModel(
            """{"ok":true,"installed":[{"name":"pandoc","version":"3.1.11.1+ds-2","enabled":false,"mode":null,"installedBytes":215236547,"updateAvailable":true},{"name":"libtv","version":"old-version","enabled":true,"installedBytes":1,"updateAvailable":true}],"available":[]}""",
        )
        val cards = pageLegacyFlag.installedCards
        assertEquals(2, cards.size)
        for (card in cards) {
            assertFalse("CLI 版本/附件全部钉死，不提供更新", card.updateAvailable)
            assertEquals(StringsSettings.CLI_REINSTALL_BUTTON, card.updateActionLabel)
            assertNull(card.updateHint)
            assertEquals("重装「${card.tool.displayName}」？", cliReinstallTitle(card.tool))
        }

        val pageNormal = parseCliListToPageModel(
            """{"ok":true,"installed":[{"name":"pandoc","version":"3.1.11.1+ds-2","enabled":true,"installedBytes":215236547}],"available":[]}""",
        )
        val normal = pageNormal.installedCards.single()
        assertFalse(normal.updateAvailable)
        assertEquals(StringsSettings.CLI_REINSTALL_BUTTON, normal.updateActionLabel)
        assertNull(normal.updateHint)
        assertEquals("重装「Pandoc（外置）」？", cliReinstallTitle(normal.tool))
        assertTrue(StringsSettings.CLI_REINSTALL_CONFIRM_DESC.contains("开关") && StringsSettings.CLI_REINSTALL_CONFIRM_DESC.contains("工作区"))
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
