package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** 把文件「拿走」时的纯逻辑（`FileActions`、`DocumentViewer`）：重名时不覆盖别人的文件；按扩展名给类型；文档地址和页面状态。 */
class FileActionsTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun `saving never overwrites an existing file`() {
        val dir = temporary.root
        File(dir, "报告.docx").writeText("旧")
        File(dir, "报告 (2).docx").writeText("也旧")
        assertEquals("报告 (3).docx", FileActions.uniqueTarget(dir, "报告.docx").name)
        assertEquals("新的.xlsx", FileActions.uniqueTarget(dir, "新的.xlsx").name)
        // 没有扩展名的、名字中间带点的。
        File(dir, "README").writeText("旧")
        File(dir, "v1.2.apk").writeText("旧")
        assertEquals("README (2)", FileActions.uniqueTarget(dir, "README").name)
        assertEquals("v1.2 (2).apk", FileActions.uniqueTarget(dir, "v1.2.apk").name)
    }

    @Test
    fun `documents get their real types, unknown files are opaque`() {
        assertEquals("application/pdf", DocumentViewer.mimeOf("/a/b.PDF"))
        assertEquals("application/vnd.openxmlformats-officedocument.wordprocessingml.document", DocumentViewer.mimeOf("/a/b.docx"))
        assertEquals("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", DocumentViewer.mimeOf("/a/b.xlsx"))
        assertEquals("application/vnd.openxmlformats-officedocument.presentationml.presentation", DocumentViewer.mimeOf("/a/b.pptx"))
        assertEquals("application/octet-stream", DocumentViewer.mimeOf("/a/b.xyz"))
        assertEquals("text/javascript", DocumentViewer.mimeOf("/a/viewer.js"))
        assertEquals("application/wasm", DocumentViewer.mimeOf("/a/x.wasm"))
    }

    @Test
    fun `which files go to the document page`() {
        assertTrue(DocumentViewer.isDocument("/w/报告.docx"))
        assertTrue(DocumentViewer.isDocument("/w/表.XLSX"))
        assertTrue(DocumentViewer.isLegacy("/w/旧.xls"))
        assertEquals(setOf("pdf", "docx", "xlsx", "pptx"), DocumentViewer.DOCUMENT_EXTENSIONS)
    }

    @Test
    fun `the address carries the file, the page and the mode, and the file comes back intact`() {
        // 不解析 android.net.Uri（单测里它是 not mocked），直接看地址字符串：自己转义、自己还原。
        val url = DocumentViewer.url("/w/我的 报告.docx", page = 3)
        assertTrue(url.startsWith("https://appassets.androidplatform.net/assets/viewer/index.html?"))
        assertTrue("type=docx" in url)
        assertTrue("page=3" in url)
        assertTrue("mode=" !in url)
        // src 编了两层：path 先转义一次（免得里面的 & 和 # 把 query 搅乱），整段地址再转义一次。解两次就是原路径。
        val encoded = url.substringAfter("src=").substringBefore("&")
        val restored = DocumentViewer.percentDecode(DocumentViewer.percentDecode(encoded))
        assertEquals("/file?path=/w/我的 报告.docx", restored)
        assertTrue("mode=shot" in DocumentViewer.url("/w/a.pdf", shot = true))
        // 页码最小是 1；文件名里带 + 的不会被当成空格。
        assertTrue("page=1" in DocumentViewer.url("/w/a.pdf", page = 0))
        assertEquals("/file?path=/w/a+b.docx", DocumentViewer.percentDecode(DocumentViewer.percentDecode(DocumentViewer.url("/w/a+b.docx").substringAfter("src=").substringBefore("&"))))
    }

    @Test
    fun `pictures are decoded natively and the page comes from the argument`() {
        assertTrue(DocumentViewer.isImage("/w/a.PNG"))
        assertTrue(DocumentViewer.isImage("/w/a.jpeg"))
        assertTrue(DocumentViewer.isImage("/w/a.webp"))
        assertTrue(DocumentViewer.isImage("/w/a.gif"))
        assertTrue(!DocumentViewer.isImage("/w/a.docx"))
        // 页码：没给、不是正数，都算第一页；给了就从那一页看。
        assertEquals(1, DocumentViewer.shotPage(null))
        assertEquals(3, DocumentViewer.shotPage(3.0))
        assertEquals(1, DocumentViewer.shotPage(0.0))
        assertEquals(1, DocumentViewer.shotPage(-2.0))
        assertEquals(1, DocumentViewer.shotPage(Double.NaN))
        // 解码大图时的采样倍数：2 的幂，解出来仍不小于目标宽度（小了再放大就糊）。图片不走网页，没有「图片页」这种地址。
        assertEquals(1, DocumentViewer.imageSampleSize(800, 600, 1920))
        assertEquals(2, DocumentViewer.imageSampleSize(4000, 3000, 1920))
        assertEquals(4, DocumentViewer.imageSampleSize(8000, 6000, 1920))
        // 刚好等于是要的宽度：不再缩小（再降一档就比目标小了）。
        assertEquals(2, DocumentViewer.imageSampleSize(3840, 2160, 1920))
        assertEquals(1, DocumentViewer.imageSampleSize(0, 0, 1920))
    }

    @Test
    fun `the page state is read from what the page reports`() {
        // evaluateJavascript 交回来的是一段 JSON 文本：还在画是 null。
        assertNull(DocumentViewer.parseState("null"))
        assertNull(DocumentViewer.parseState(null))
        assertTrue(DocumentViewer.parseState("\"ready:12\"") is DocumentViewer.Ready)
        val failed = DocumentViewer.parseState("\"error:文件是空的\"") as DocumentViewer.Failed
        assertEquals("文件是空的", failed.message)
    }
}
