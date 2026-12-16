package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/** 内置网页资产按界面语言选哪一份的纯逻辑（LocalizedAssets）：中文是默认那一套；别的语言先试覆盖层，再回落默认那一套。 */
class LocalizedAssetsTest {

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `Chinese is the default set and has no overlay`() {
        // 老用户升级后什么都不变：读的就是 assets/viewer/、assets/terminal/、assets/nas-guide.txt。
        assertEquals(listOf("viewer/index.html"), LocalizedAssets.inDirectory("viewer", "index.html", AppLanguage.ZH_CN))
        assertEquals(listOf("viewer/pdfjs/build/pdf.min.js"), LocalizedAssets.inDirectory("viewer", "pdfjs/build/pdf.min.js", AppLanguage.ZH_CN))
        assertEquals(listOf("terminal/index.html"), LocalizedAssets.inDirectory("terminal", "index.html", AppLanguage.ZH_CN))
        assertEquals(listOf("nas-guide.txt"), LocalizedAssets.standalone("nas-guide.txt", AppLanguage.ZH_CN))
    }

    @Test
    fun `another language tries its overlay first, then the default set`() {
        // 覆盖层在后缀是语言 tag 的同级目录里；第三方库不在覆盖层里，排在后面的默认那一份兜底。
        assertEquals(
            listOf("viewer-en-US/index.html", "viewer/index.html"),
            LocalizedAssets.inDirectory("viewer", "index.html", AppLanguage.EN_US),
        )
        assertEquals(
            listOf("viewer-en-US/pdfjs/build/pdf.min.js", "viewer/pdfjs/build/pdf.min.js"),
            LocalizedAssets.inDirectory("viewer", "pdfjs/build/pdf.min.js", AppLanguage.EN_US),
        )
        assertEquals(listOf("terminal-en-US/index.html", "terminal/index.html"), LocalizedAssets.inDirectory("terminal", "index.html", AppLanguage.EN_US))
    }

    @Test
    fun `a standalone file carries the tag before its extension`() {
        assertEquals(listOf("nas-guide-en-US.txt", "nas-guide.txt"), LocalizedAssets.standalone("nas-guide.txt", AppLanguage.EN_US))
        // 名字里本来带点的：后缀加在最后一个点前面。没有扩展名的直接接在后面（以点开头的也算没有扩展名）。
        assertEquals(listOf("a.b-en-US.txt", "a.b.txt"), LocalizedAssets.standalone("a.b.txt", AppLanguage.EN_US))
        assertEquals(listOf("README-en-US", "README"), LocalizedAssets.standalone("README", AppLanguage.EN_US))
        assertEquals(listOf(".profile-en-US", ".profile"), LocalizedAssets.standalone(".profile", AppLanguage.EN_US))
    }

    @Test
    fun `the language is read when asked, not when the app started`() {
        // 不传语言就读全局的当前语言：WebView 每次来要文件都重新看一眼，切了语言之后下一次加载就是新语言。
        assertEquals(listOf("terminal/index.html"), LocalizedAssets.inDirectory("terminal", "index.html"))
        AppLanguage.current = AppLanguage.EN_US
        assertEquals(listOf("terminal-en-US/index.html", "terminal/index.html"), LocalizedAssets.inDirectory("terminal", "index.html"))
        assertEquals(listOf("nas-guide-en-US.txt", "nas-guide.txt"), LocalizedAssets.standalone("nas-guide.txt"))
    }

    @Test
    fun `the name is passed through untouched`() {
        // 这里只负责拼路径，名字原样接在目录后面，不做任何清洗；挡 .. 和空段的是调用方（DocumentViewer.serveAsset）。
        assertEquals(listOf("viewer-en-US/../x", "viewer/../x"), LocalizedAssets.inDirectory("viewer", "../x", AppLanguage.EN_US))
    }
}
