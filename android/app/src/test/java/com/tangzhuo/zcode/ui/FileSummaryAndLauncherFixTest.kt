package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * FileSummary 英文品牌替换（不动中文 Zh）与桌面图标当前生成入口 / 旧脚本防误覆盖的真实行为测试。
 */
class FileSummaryAndLauncherFixTest {

    private fun repoRoot(): File {
        val candidates = listOf(File("."), File(".."), File("../.."), File("../../.."))
        return candidates.firstOrNull { File(it, "素材/brand/process_brand.py").isFile }?.canonicalFile
            ?: error("找不到仓库根目录（工作目录 ${File(".").absolutePath}）")
    }

    private fun sha256(file: File): String =
        MessageDigest.getInstance("SHA-256").digest(file.readBytes()).joinToString("") { "%02x".format(it) }

    private fun currentLauncherPngHashes(root: File): Map<String, String> {
        val res = File(root, "android/app/src/main/res")
        val files = res.walkTopDown().filter {
            it.isFile && (it.name.startsWith("ic_launcher_") || it.name.startsWith("ic_stat_zcode")) && it.extension == "png"
        }.toList()
        return files.associate { it.absolutePath to sha256(it) }.also {
            assertTrue("应存在桌面图标 PNG 文件", files.isNotEmpty())
        }
    }

    private fun nodeBinary(root: File): String {
        val bundled = File(root, "tools/node-v24.14.0-darwin-arm64/bin/node")
        if (bundled.isFile && bundled.canExecute()) return bundled.absolutePath
        val pathDirs = System.getenv("PATH").orEmpty().split(File.pathSeparator)
        val onPath = pathDirs.map { File(it, "node") }.firstOrNull { it.isFile && it.canExecute() }
        if (onPath != null) return onPath.absolutePath
        return "node"
    }

    @Test
    fun `FileSummary rewind description uses BrandText in English and leaves Chinese untouched`() {
        val zhOriginal = "撤销前会重新检查当前文件内容；如果文件已被其他进程改过，本次不会写入任何文件。"
        val enOriginal = "ZCode checks current file content again before writing. If another process changed a file, no files will be written."
        assertEquals("ZhTable 中文原句不得被修改", zhOriginal, ZhTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION)
        assertEquals("EnTable 原模板保持 const 不变（渲染时经纯函数替换品牌）", enOriginal, EnTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION)

        // 纯函数行为：中文输入即使含 "ZCode" 也原样返回，绝不篡改中文；英文把 ZCode 换成传入的 BrandText。
        val zhResult = BrandDisplay.fileSummaryRewindDialogDescription(zhOriginal, enOriginal, english = false, brandName = "涂鸦打工人")
        assertEquals(zhOriginal, zhResult)
        assertEquals(
            "中文自定义串也一字不动",
            "ZCode 中文自定义不动",
            BrandDisplay.fileSummaryRewindDialogDescription("ZCode 中文自定义不动", enOriginal, english = false, brandName = "新品牌"),
        )
        val enResult = BrandDisplay.fileSummaryRewindDialogDescription(zhOriginal, enOriginal, english = true, brandName = BrandTextTable.APP_NAME)
        assertEquals("涂鸦打工人 checks current file content again before writing. If another process changed a file, no files will be written.", enResult)
        assertFalse(enResult.contains("ZCode"))

        // 走运行时语言入口（与 FileSummary 实际调用方式一致）。
        try {
            AppLanguage.current = AppLanguage.EN_US
            assertTrue(BrandDisplay.isEnglishUi())
            val runtimeEn = BrandDisplay.fileSummaryRewindDialogDescription(
                ZhTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                EnTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                BrandDisplay.isEnglishUi(),
                BrandText.APP_NAME,
            )
            assertEquals(enResult, runtimeEn)
            assertTrue(runtimeEn.startsWith(BrandText.APP_NAME))

            AppLanguage.current = AppLanguage.ZH_CN
            assertFalse(BrandDisplay.isEnglishUi())
            val runtimeZh = BrandDisplay.fileSummaryRewindDialogDescription(
                ZhTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                EnTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                BrandDisplay.isEnglishUi(),
                BrandText.APP_NAME,
            )
            assertEquals(zhOriginal, runtimeZh)
            assertEquals("运行时中文文案原句", zhOriginal, Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION)
        } finally {
            AppLanguage.current = AppLanguage.ZH_CN
        }

        val fsSrc = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui/conversation/FileSummary.kt"),
            File("app/src/main/java/com/tangzhuo/zcode/ui/conversation/FileSummary.kt"),
        ).first { it.isFile }.readText()
        assertTrue(fsSrc.contains("BrandDisplay.fileSummaryRewindDialogDescription"))
        assertTrue(fsSrc.contains("BrandText.APP_NAME"))
        assertFalse(fsSrc.contains("Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION"))
    }

    @Test
    fun `ic_launcher xml and launcher README point current generation to process_brand and mark legacy historical`() {
        val root = repoRoot()
        val xml = File(root, "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml").readText()
        assertTrue(xml.contains("python3 -I 素材/brand/process_brand.py"))
        assertFalse(xml.contains("前景和单色层由 素材/launcher/make-icons.mjs 生成"))
        // 引用的 drawable/color 资源保持不变（process_brand.py 输出同名文件）。
        assertTrue(xml.contains("android:drawable=\"@color/icon_bg\""))
        assertTrue(xml.contains("android:drawable=\"@mipmap/ic_launcher_foreground\""))
        assertTrue(xml.contains("android:drawable=\"@mipmap/ic_launcher_monochrome\""))
        assertTrue(File(root, "素材/brand/process_brand.py").isFile)

        val readme = File(root, "素材/launcher/README.md").readText()
        val currentIdx = readme.indexOf("## 当前生成入口")
        val historyIdx = readme.indexOf("## 历史归档")
        assertTrue(currentIdx >= 0 && historyIdx > currentIdx)
        val currentSection = readme.substring(currentIdx, historyIdx)
        assertTrue(currentSection.contains("python3 -I 素材/brand/process_brand.py"))
        assertFalse("当前生成入口小节不能把旧脚本列为当前用法", currentSection.contains("make-icons.mjs"))

        val script = File(root, "素材/launcher/make-icons.mjs").readText()
        assertTrue(script.contains("历史脚本") && script.contains("--allow-legacy-z-icon"))
    }

    @Test
    fun `legacy make-icons refuses by default without writing and never overwrites current icons`() {
        val root = repoRoot()
        val node = nodeBinary(root)
        val beforeHashes = currentLauncherPngHashes(root)
        val tempDir = Files.createTempDirectory("legacy-launcher-guard").toFile()
        try {
            val outDir = File(tempDir, "should-not-exist")
            val refuse = ProcessBuilder(
                node, "素材/launcher/make-icons.mjs",
                "素材/launcher/ZCode图标-涂鸦配色-五色.png", outDir.absolutePath,
            ).directory(root).redirectErrorStream(true).start()
            val output = refuse.inputStream.bufferedReader().readText()
            assertTrue("旧脚本默认拒绝应在 30 秒内退出", refuse.waitFor(30, TimeUnit.SECONDS))
            assertEquals("不加专用开关必须退出码 1 拒绝运行", 1, refuse.exitValue())
            assertTrue("报错必须指到当前入口 process_brand.py：$output", output.contains("素材/brand/process_brand.py"))
            assertFalse("拒绝运行时绝不能创建输出目录或写文件", outDir.exists())

            // 显式加历史回溯开关输出到临时目录：也不得碰现行 res 里的图标字节。
            val legacyOut = File(tempDir, "legacy-ok")
            if (File(root, "upstream/ZCode/node_modules/pngjs").exists()) {
                val legacyRun = ProcessBuilder(
                    node, "素材/launcher/make-icons.mjs", "--allow-legacy-z-icon",
                    "素材/launcher/ZCode图标-涂鸦配色-五色.png", legacyOut.absolutePath,
                ).directory(root).redirectErrorStream(true).start()
                val legacyLog = legacyRun.inputStream.bufferedReader().readText()
                assertTrue("历史回溯输出应完成：$legacyLog", legacyRun.waitFor(30, TimeUnit.SECONDS))
                assertEquals("显式历史开关输出应成功：$legacyLog", 0, legacyRun.exitValue())
                val writtenPngs = legacyOut.walkTopDown().filter { it.isFile && it.extension == "png" }.toList()
                assertTrue(writtenPngs.isNotEmpty())
                assertTrue(writtenPngs.all { it.canonicalPath.startsWith(tempDir.canonicalPath + File.separator) })
            }
            assertEquals("任何旧脚本运行前后，当前 res 里的品牌图标 PNG 字节都必须完全不变", beforeHashes, currentLauncherPngHashes(root))
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
