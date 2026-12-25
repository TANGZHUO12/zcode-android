package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.File
import java.io.FileInputStream
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.serialization.json.JsonObject

/**
 * 文档查看用的网页和它的 WebView（1.5.9，用户 2026-12-08 定：文档在「文件」标签页的「查看」面板里看）。
 *
 * PDF、Word、Excel、PPT 在安卓上都没有现成的渲染办法，所以用一套网页库来画（安装包里 assets/viewer/ 的一套，
 * 由 tools/fetch-viewer-assets.mjs 生成：pdf.js、docx-preview、SheetJS、pptx-renderer）。页面约定见 viewer.js 的头部：
 * `index.html?type=<pdf|docx|xlsx|pptx>&src=<文件地址>&page=<页码>`，画完第一屏把 `window.__zcodeViewerReady` 设成 true，
 * 失败把原因（跟着界面语言，中文或英文）放进 `window.__zcodeViewerError`；`&mode=shot` 是给模型截图用的（只画第一页、不带工具条）。
 *
 * 地址都在同一个虚拟域名下面（appassets.androidplatform.net，安卓给 WebView 资源用的保留域名），**不联网**：
 *  - `/assets/viewer/…` 是安装包里的网页和库，从 assets 里读；页面文字跟着界面语言——英文读 assets/viewer-en-US/ 里的同名文件，
 *    那里没有的（pdf.js、第三方库）照旧读 assets/viewer/（见 [LocalizedAssets]）；
 *  - `/file?path=…` 是文档本身的字节，从手机上的文件读。只给 [allowedRoots] 里那些目录下面的文件——
 *    页面里的脚本是第三方的、文档的内容也是别人写的，不能让它们读到这个 App 的其它东西；
 *  - 别的地址一律不给（返回空的 404），所以就算页面里被塞了外链也出不去。
 *
 * 用户看（ViewerPane.kt）和模型截图（给模型的第一页图像）共用这里。
 */
internal object DocumentViewer {
    const val HOST = "appassets.androidplatform.net"
    const val ASSET_PREFIX = "/assets/viewer/"
    const val ASSET_DIR = "viewer"
    const val FILE_PATH = "/file"

    /** 交给网页库画出来的格式。 */
    val DOCUMENT_EXTENSIONS = setOf("pdf", "docx", "xlsx", "pptx")

    /** 旧版 Office 格式：那几个库都不认，只能提示另存为新格式。 */
    val LEGACY_EXTENSIONS = setOf("doc", "xls", "ppt")

    /** 图片文件：用户在「查看」面板里看走原生画法（ViewerPane.kt），不进这里；给模型看（document_screenshot）走 image.html。 */
    val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp")

    fun extension(path: String): String = path.substringAfterLast('.', "").lowercase()

    /**
     * 页面可以读哪些目录下面的文件：当前工作区、下载文件夹、这个 App 在共享存储上的两个目录。
     * 不放开整个 App 目录——那里有引擎、凭据和别的项目的文件，文档页面（第三方库 + 别人写的文档内容）不需要也不能读到它们。
     */
    fun roots(context: Context, workspace: String?): List<String> =
        listOfNotNull(workspace, "/storage/emulated/0/Download", context.getExternalFilesDir(null)?.path, context.obbDir?.path)
            .mapNotNull { runCatching { File(it).canonicalPath }.getOrNull() }

    /**
     * 查看面板的允许根按被预览文件自身所属工作区计算，而不是当前 UI 所在任务：
     * 冷启动、归档任务和 recentPreviews 跨工作区打开旧文件时，不能因为 activeWorkspace 回落到新任务目录就误拒。
     * 不在任何工作区下的文件只给 Download、App 外部 files 和 OBB；这些根同时必须在 FileProvider 中登记，分享才可用。
     */
    fun rootsForPreview(context: Context, path: String): List<String> {
        val external = roots(context, null)
        val workspaceRoot = runCatching { File(context.filesDir, "home/.zcode/workspace").canonicalPath }.getOrNull()
        val owner = previewWorkspaceRoot(workspaceRoot, path) ?: return external
        return roots(context, owner)
    }

    /** 返回被预览文件所属的那个工作区根；不在工作区根下时返回 null。 */
    internal fun previewWorkspaceRoot(workspaceRoot: String?, path: String): String? {
        val root = workspaceRoot?.takeIf { it.isNotBlank() }?.let { runCatching { File(it).canonicalPath }.getOrNull() } ?: return null
        val file = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
        val owner = file.path.takeIf { it.startsWith("$root/") }?.removePrefix("$root/")?.substringBefore('/') ?: return null
        return "$root/$owner"
    }

    fun isDocument(path: String): Boolean = extension(path) in DOCUMENT_EXTENSIONS

    fun isLegacy(path: String): Boolean = extension(path) in LEGACY_EXTENSIONS

    fun isImage(path: String): Boolean = extension(path) in IMAGE_EXTENSIONS

    /**
     * 打开一个文档的地址。[page] 从 1 起；[shot] 为 true 是给模型截图的模式：只画 page 那一页、不带工具条。
     * [paper] 是 `document_pdf` 的纸张模式（1.6.1）：按纸张窗口排版那一页，并滚到 [sx]、[sy]（CSS 像素，
     * Excel 分块时用），页面把内容矩形写进 `window.__zcodeViewerContent`（见 [PAPER_STATE_SCRIPT]）。
     */
    fun url(path: String, page: Int = 1, shot: Boolean = false, paper: Boolean = false, sx: Int = 0, sy: Int = 0): String {
        val file = "$FILE_PATH?path=${percentEncode(path)}"
        val mode = when {
            paper -> "&mode=paper&sx=${sx.coerceAtLeast(0)}&sy=${sy.coerceAtLeast(0)}"
            shot -> "&mode=shot"
            else -> ""
        }
        return "https://$HOST${ASSET_PREFIX}index.html?type=${extension(path)}&src=${percentEncode(file)}&page=${page.coerceAtLeast(1)}$mode"
    }

    /**
     * `document_screenshot` 的 page 参数（1.6.0）：PDF 的页码、PPT 的幻灯片号、Excel 的工作表序号、Word 的第几屏，从 1 起。
     * 没给、给的不是一个正数，都算第一页。（图片不走这里：它没有「页」，由 [loadImage] 直接读。）
     */
    internal fun shotPage(page: Double?): Int =
        page?.takeIf { it.isFinite() && it >= 1 }?.toInt()?.coerceAtLeast(1) ?: 1

    /**
     * 读一张图片给模型看（1.6.0）：系统解码器按需采样解码（大图不会把内存撑爆），再按 EXIF 把照片摆正，
     * 最后把宽度缩到 [maxCssWidth] × 2 像素以内（和文档截图一样，1 个 CSS 像素对应 2 个图像像素）。
     * 打不开返回 null。**不走 WebView**：把图片放进网页里画时页面高度会塌成 0，画出来是一张白图（2026-12-09 真机）。
     */
    internal fun loadImage(file: File, maxCssWidth: Int): android.graphics.Bitmap? {
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val pixelsWide = (maxCssWidth.coerceIn(240, 960) * 2)
        val options = android.graphics.BitmapFactory.Options().apply {
            inSampleSize = imageSampleSize(bounds.outWidth, bounds.outHeight, pixelsWide)
            inPreferredConfig = android.graphics.Bitmap.Config.ARGB_8888
        }
        val decoded = android.graphics.BitmapFactory.decodeFile(file.path, options) ?: return null
        // 先按 EXIF 摆正（会多出一张图就把解码出来的那张回收掉），再把宽度压到目标以内。
        val upright = applyExifRotation(decoded, file)
        if (upright !== decoded) decoded.recycle()
        val targetWidth = upright.width.coerceAtMost(pixelsWide)
        if (targetWidth == upright.width) return upright
        val targetHeight = (upright.height.toLong() * targetWidth / upright.width).toInt().coerceAtLeast(1)
        val scaled = android.graphics.Bitmap.createScaledBitmap(upright, targetWidth, targetHeight, true)
        if (scaled !== upright) upright.recycle()
        return scaled
    }

    /**
     * 解码时的采样倍数（纯函数，给单测）：2 的幂，解码出来仍然不小于 [maxWidth]（小了再放大就糊了）。
     * 1 表示原样解码。
     */
    internal fun imageSampleSize(width: Int, height: Int, maxWidth: Int): Int {
        if (width <= 0 || height <= 0 || maxWidth <= 0) return 1
        var sample = 1
        while (width / (sample * 2) >= maxWidth) sample *= 2
        return sample
    }

    /** 按 EXIF 的 Orientation 把照片摆正（手机拍的照片往往是「躺着」存的）。旋转不了就原样返回。 */
    private fun applyExifRotation(bitmap: android.graphics.Bitmap, file: File): android.graphics.Bitmap {
        val orientation = runCatching { android.media.ExifInterface(file.path).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, android.media.ExifInterface.ORIENTATION_NORMAL) }
            .getOrDefault(android.media.ExifInterface.ORIENTATION_NORMAL)
        val matrix = android.graphics.Matrix()
        when (orientation) {
            android.media.ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            android.media.ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            android.media.ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            android.media.ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            android.media.ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            android.media.ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f) }
            android.media.ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f) }
            else -> return bitmap
        }
        return runCatching { android.graphics.Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true) }.getOrDefault(bitmap)
    }

    /**
     * 地址里的一段（UTF-8 百分号转义）。自己写而不用 android.net.Uri.encode：一是这个类要能在 JVM 单测里跑
     * （android.net.Uri 在单测里是 not mocked），二是只需要管住 query 里的这几个字符，规则简单，不用查平台行为。
     */
    internal fun percentEncode(text: String): String {
        val out = StringBuilder(text.length)
        for (byte in text.toByteArray(Charsets.UTF_8)) {
            val value = byte.toInt() and 0xFF
            val char = value.toChar()
            if (char.isLetterOrDigit() && value < 0x80 || char in "-._~") out.append(char)
            else out.append('%').append("0123456789ABCDEF"[value shr 4]).append("0123456789ABCDEF"[value and 0x0F])
        }
        return out.toString()
    }

    /** [percentEncode] 的逆运算（地址里的路径要还原成文件系统里的名字）。 */
    internal fun percentDecode(text: String): String {
        if (!text.contains('%')) return text
        val bytes = java.io.ByteArrayOutputStream(text.length)
        var index = 0
        while (index < text.length) {
            val char = text[index]
            if (char == '%' && index + 2 < text.length) {
                val code = text.substring(index + 1, index + 3).toIntOrNull(16)
                if (code != null) {
                    bytes.write(code)
                    index += 3
                    continue
                }
            }
            // 没转义的字符按 UTF-8 写回去（可能本来就是中文）。
            bytes.write(char.toString().toByteArray(Charsets.UTF_8))
            index++
        }
        return String(bytes.toByteArray(), Charsets.UTF_8)
    }

    /** 读取页面的状态：还在画（null）、画好了（[Ready]）、失败了（[Failed]）。 */
    internal sealed interface State
    internal object Ready : State
    internal class Failed(val message: String) : State

    /** 页面里那段报告状态的脚本（evaluateJavascript 用）。返回的是一段 JSON 文本：null 或一个字符串。 */
    internal const val STATE_SCRIPT =
        "(function(){if(window.__zcodeViewerError)return 'error:'+window.__zcodeViewerError;" +
            "if(window.__zcodeViewerReady)return 'ready:'+(window.__zcodeViewerPages||0);return null})()"

    /** 把 evaluateJavascript 的结果翻译成状态（它交回来的是一段 JSON：null 或者一个带引号的字符串）。 */
    internal fun parseState(value: String?): State? {
        val raw = value?.trim().orEmpty()
        if (raw.isEmpty() || raw == "null") return null
        val text = if (raw.length >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) percentDecode(raw.substring(1, raw.length - 1).replace("\\\"", "\"")) else raw
        return when {
            text.startsWith("error:") -> Failed(text.removePrefix("error:"))
            text.startsWith("ready:") -> Ready
            else -> null
        }
    }

    /** 等页面报告「画完了」（给离屏渲染器用）。 */
    internal const val READY_SCRIPT = "(window.__zcodeViewerReady === true || !!window.__zcodeViewerError)"

    /**
     * 纸张模式（`mode=paper`）的状态：页面画好了没有、失败原因、这份文档几页、内容在哪（CSS 像素）。
     * 和 [STATE_SCRIPT] 一样交回一段 JSON 文字；`content` 就是页面写进 `window.__zcodeViewerContent` 的那个矩形
     * （`x` / `y` / `width` / `height` / `scrollX` / `scrollY`，见 viewer.js 的 applyPaperState）。
     */
    internal const val PAPER_STATE_SCRIPT =
        "(function(){var c=window.__zcodeViewerContent||null;return JSON.stringify({" +
            "ready:window.__zcodeViewerReady===true,error:window.__zcodeViewerError||''," +
            "pages:window.__zcodeViewerPages||0,content:c})})()"

    /**
     * 离屏渲染器拦到请求时用这个：和 [createWebView] 里那套一样，只给页面资源和允许目录里的文档，别的都不给。
     * （离屏渲染器自己建的 WebView 只做这一层，所以要单独给一次。）
     * 不认识的地址回空的 404（[none]）而不是 null：返回 null 会让 WebView 自己去请求（可能就出网了）。
     */
    internal fun serve(request: WebResourceRequest, context: Context, roots: List<String>): WebResourceResponse? {
        val url = runCatching { Uri.parse(request.url.toString()) }.getOrNull() ?: return none()
        return when {
            url.host == HOST && url.path == FILE_PATH -> serveFile(url.getQueryParameter("path"), roots)
            url.host == HOST && url.path?.startsWith(ASSET_PREFIX) == true -> serveAsset(context, url.path!!.removePrefix(ASSET_PREFIX))
            else -> none()
        }
    }

    /**
     * 把一张图存成 PNG，放在调用方给的 [dir] 里（[BrowserSession] 给的是本次会话的产物文件夹，见 [BrowserOutputDir]）。
     * [label] 是文件名的开头（「文档首屏-名字」「文档第 N 页-名字」「图片-名字」）。返回文件。
     */
    internal fun savePng(dir: File, bitmap: android.graphics.Bitmap, label: String): File {
        val file = File(dir, "${BrowserCapturePlan.safeName(label)}-${BrowserCapturePlan.timeStamp()}.png")
        java.io.FileOutputStream(file).use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        return file
    }

    /** 随工具结果直接发给模型看的那一张图（JPEG，base64，压在能直接内联的大小以内）；压不到就不传。 */
    internal fun inlineJpeg(bitmap: android.graphics.Bitmap): JsonObject? {
        // JPEG 没有透明通道：先铺一层白底再压，透明的地方就不会变成黑块（截图和带透明的 PNG 都会碰到）。
        val source = if (bitmap.config == android.graphics.Bitmap.Config.ARGB_8888) {
            android.graphics.Bitmap.createBitmap(bitmap.width, bitmap.height, android.graphics.Bitmap.Config.ARGB_8888).also { opaque ->
                android.graphics.Canvas(opaque).apply {
                    drawColor(android.graphics.Color.WHITE)
                    drawBitmap(bitmap, 0f, 0f, null)
                }
            }
        } else {
            bitmap
        }
        try {
            return BrowserCapturePlan.inlineAttempts(source.width, source.height).firstNotNullOfOrNull { (width, height, quality) ->
                val scaled = if (width == source.width && height == source.height) source else android.graphics.Bitmap.createScaledBitmap(source, width, height, true)
                try {
                    val out = java.io.ByteArrayOutputStream()
                    scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, out)
                    val bytes = out.toByteArray()
                    if (bytes.size > BrowserCapturePlan.INLINE_MAX_BYTES) null
                    else jsonObj("mime" to "image/jpeg", "data" to android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
                } finally {
                    if (scaled !== source) scaled.recycle()
                }
            }
        } finally {
            if (source !== bitmap) source.recycle()
        }
    }

    private val ASSET_MIME = mapOf(
        "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
        "json" to "application/json", "map" to "application/json", "wasm" to "application/wasm",
        "bcmap" to "application/octet-stream", "pfb" to "application/octet-stream", "ttf" to "font/ttf",
        "woff" to "font/woff", "woff2" to "font/woff2", "svg" to "image/svg+xml", "png" to "image/png",
        "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif", "webp" to "image/webp",
        "txt" to "text/plain", "md" to "text/plain", "lic" to "text/plain",
    )

    /** 文档类型对应的 MIME（分享时也用它）。 */
    fun mimeOf(path: String): String = when (extension(path)) {
        "pdf" -> "application/pdf"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        else -> ASSET_MIME[extension(path)] ?: "application/octet-stream"
    }

    /** 建一个专门用来看文档的 WebView。[allowedRoots] 每次请求时现问：哪些目录下面的文件可以给页面读。 */
    @SuppressLint("SetJavaScriptEnabled")
    fun createWebView(context: Context, allowedRoots: () -> List<String>): WebView {
        val appContext = context.applicationContext
        return WebView(appContext).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            // 升级之后 assets 里的库换了，不能吃旧缓存。
            settings.cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
            // 手指缩放交给 WebView（页面自己关了双击缩放）；文档里的＋/－按钮是页面自己画的。
            settings.setSupportZoom(true)
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val url = runCatching { Uri.parse(request.url.toString()) }.getOrNull() ?: return none()
                    return when {
                        url.host == HOST && url.path == FILE_PATH -> serveFile(url.getQueryParameter("path"), allowedRoots())
                        url.host == HOST && url.path?.startsWith(ASSET_PREFIX) == true -> serveAsset(appContext, url.path!!.removePrefix(ASSET_PREFIX))
                        else -> none()
                    }
                }

                // 页面里的链接一律不跟着走（文档里可能带超链接）：点开外部网址不是这个面板的事。
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
            }
        }
    }

    private fun none(): WebResourceResponse =
        WebResourceResponse("text/plain", null, 404, "Not Found", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))

    private fun serveAsset(context: Context, relative: String): WebResourceResponse {
        val name = relative.substringBefore('?')
        if (name.isEmpty() || name.split('/').any { it == ".." || it.isEmpty() }) return none()
        // 先读当前界面语言的那一份（assets/viewer-en-US/），没有再读默认那一套（assets/viewer/）。
        val stream = LocalizedAssets.open(context, LocalizedAssets.inDirectory(ASSET_DIR, name)) ?: return none()
        return WebResourceResponse(ASSET_MIME[name.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream", null, stream)
    }

    /** 文档本身的字节：只给允许的目录下面的、确实存在的文件。 */
    private fun serveFile(path: String?, roots: List<String>): WebResourceResponse {
        if (path.isNullOrBlank()) return none()
        val file = File(path)
        val real = runCatching { file.canonicalPath }.getOrNull() ?: return none()
        val allowed = roots.any { root -> real == root || real.startsWith(root.trimEnd('/') + "/") }
        if (!allowed || !file.isFile) return none()
        return WebResourceResponse(mimeOf(path), null, FileInputStream(file))
    }
}
