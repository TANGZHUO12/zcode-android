package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.engine.EngineController
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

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
        assertTrue(libtv.metaLine.contains("装于 2026-12-13"))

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
        assertEquals("共 75.0 MB · 装于 2026-12-14", python.metaLine)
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
        assertEquals("共 71.0 MB · 凭据和缓存 2.00 MB · 装于 2026-12-14", libtv.metaLine)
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
}
