package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
    fun `document_screenshot and document_pdf accept exactly docx pptx xlsx pdf and supported images (not html odt epub md or old office)`() {
        // BrowserSession.documentScreenshot / documentPdf 用的正是 isImage || isDocument（isLegacy 另拦）：
        // cli-pandoc 技能写的「只支持 docx / pptx / xlsx / PDF / 图片，不认 HTML / ODT / EPUB / Markdown / doc / ppt」与这里逐一对齐。
        for (name in listOf("a.docx", "a.pptx", "a.xlsx", "a.pdf")) {
            assertTrue("$name 该算文档", DocumentViewer.isDocument(name) || DocumentViewer.isLegacy(name))
            assertFalse("$name 不是 legacy", DocumentViewer.isLegacy(name))
        }
        assertEquals(setOf("png", "jpg", "jpeg", "webp", "gif", "bmp"), DocumentViewer.IMAGE_EXTENSIONS)
        for (img in listOf("p.png", "p.JPG", "p.jpeg", "p.webp", "p.gif", "p.bmp")) {
            assertTrue("$img 该算图片", DocumentViewer.isImage(img))
            assertFalse(DocumentViewer.isDocument(img))
        }
        for (bad in listOf("a.html", "a.htm", "a.odt", "a.epub", "a.md", "a.markdown", "a.xlsm", "a.docm", "a.pptm", "a.svg", "a.tif")) {
            assertFalse("$bad 不能被 document_screenshot / document_pdf 画", DocumentViewer.isDocument(bad) || DocumentViewer.isImage(bad) || DocumentViewer.isLegacy(bad))
        }
        for (legacy in listOf("a.doc", "a.ppt", "a.xls")) {
            assertTrue(DocumentViewer.isLegacy(legacy))
        }
        // document_screenshot 的 page：默认第 1 页，非正数 / NaN / 无穷大也回第 1 页（图片不走 page）。
        assertEquals(1, DocumentViewer.shotPage(null))
        assertEquals(1, DocumentViewer.shotPage(0.0))
        assertEquals(1, DocumentViewer.shotPage(-2.0))
        assertEquals(1, DocumentViewer.shotPage(Double.NaN))
        assertEquals(5, DocumentViewer.shotPage(5.0))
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
    fun `file actions revalidate canonical roots and reject symlink escapes`() {
        val workspace = File(temporary.root, "ws").apply { mkdir() }
        val allowed = File(workspace, "ok.pdf").apply { writeText("ok") }
        val outside = File(temporary.root, "secret.json").apply { writeText("secret") }
        val link = File(workspace, "escape.json")
        java.nio.file.Files.createSymbolicLink(link.toPath(), outside.toPath())
        assertEquals(allowed.canonicalPath, FileActions.fileWithinRoots(allowed.path, listOf(workspace.path))?.path)
        assertEquals(allowed.canonicalPath, FileActions.fileWithinRoots(File(workspace, "sub/../ok.pdf").path, listOf(workspace.path))?.path)
        assertNull(FileActions.fileWithinRoots(outside.path, listOf(workspace.path)))
        assertNull(FileActions.fileWithinRoots(link.path, listOf(workspace.path)))
        assertNull(FileActions.fileWithinRoots(allowed.path, emptyList()))
        assertNull(FileActions.fileWithinRoots(allowed.path, listOf("/")))
        val sibling = File(temporary.root, "ws-sibling").apply { mkdir() }
        val lookalike = File(sibling, "lookalike.pdf").apply { writeText("not inside ws") }
        assertNull(FileActions.fileWithinRoots(lookalike.path, listOf(workspace.path)))
        assertNull(FileActions.fileWithinRoots(allowed.path, listOf(sibling.path)))
    }

    @Test
    fun `preview roots follow the file owner instead of the currently active workspace`() {
        val workspaceRoot = File(temporary.root, "home/.zcode/workspace").apply { mkdirs() }
        val first = File(workspaceRoot, "project-a").apply { mkdir() }
        val second = File(workspaceRoot, "project-b").apply { mkdir() }
        val old = File(second, "old.pdf").apply { writeText("old") }
        assertEquals(first.canonicalPath, DocumentViewer.previewWorkspaceRoot(workspaceRoot.path, File(first, "a.pdf").path))
        assertEquals(second.canonicalPath, DocumentViewer.previewWorkspaceRoot(workspaceRoot.path, old.path))
        assertNull(DocumentViewer.previewWorkspaceRoot(workspaceRoot.path, File(temporary.root, "outside.pdf").path))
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
