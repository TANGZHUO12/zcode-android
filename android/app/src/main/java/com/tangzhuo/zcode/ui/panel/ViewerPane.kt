package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.ui.components.ZButton

import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.webkit.WebView
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import java.io.File

/**
 * 「查看」面板（1.5.9，用户 2026-12-08 定）：看一个文件。上游右侧栏的「预览」就是文件查看器，没有地址栏——
 * 带地址栏、能输网址的是内置浏览器面板。
 *
 * 它原来是「预览」标签页里的一个小面板，只认文本和图片，PDF、Word、Excel、PPT 一律显示打不开。现在挪到「文件」标签页下：
 * 在文件树里点一个文件，就留在这一页看；文本、代码、图片还是原生画，文档交给一套网页库画（[DocumentViewer]）。
 * 头上多了两个动作——分享、存到下载文件夹（[FileActions]）：工作区在 App 的私有目录里，不这样拿不出去。
 *
 * 和 Mac 版不一样的、手机上的：文本和代码按等宽字原样显示，不做语法高亮；Markdown 按源码显示（不做富渲染）。
 */
@Composable
fun ViewerPane(model: AppModel) {
    val path by model.previewPath.collectAsStateWithLifecycle()
    val recent by model.recentPreviews.collectAsStateWithLifecycle()
    val colors = ZCodeTheme.colors
    val current = path
    if (current == null) {
        // 还没看任何文件：一句说明加最近看过的几个。
        Column(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Zh.FILE_MANAGER_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            if (recent.isNotEmpty()) {
                for (file in recent) {
                    Text(
                        file.substringAfterLast('/'),
                        style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)))
                            .zClickable { model.openPreview(file) }.padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
            }
        }
        return
    }
    val appContext = LocalContext.current.applicationContext
    val roots = remember(current, appContext) { DocumentViewer.rootsForPreview(appContext, current) }
    var text by remember(current) { mutableStateOf<JsonObject?>(null) }
    var image by remember(current) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var failed by remember(current) { mutableStateOf(false) }
    val document = DocumentViewer.isDocument(current)
    val legacy = DocumentViewer.isLegacy(current)
    val allowed = remember(current, roots) { FileActions.fileWithinRoots(current, roots) != null }
    LaunchedEffect(current, roots) {
        failed = false
        if (!allowed) {
            failed = true
            return@LaunchedEffect
        }
        if (document || legacy) return@LaunchedEffect
        // 视频、音频不用读内容：交给下面的播放器（1.6.6）
        if (isVideoName(current) || isAudioName(current)) return@LaunchedEffect
        try {
            if (isImageName(current)) {
                val media = model.store.activeServices?.fileReadMedia(current)
                val encoded = media?.str("dataBase64")
                // 解码在 IO 线程做；数据坏了就是打不开。
                image = encoded?.let { data ->
                    withContext(Dispatchers.IO) {
                        runCatching { Base64.decode(data, Base64.DEFAULT) }.getOrNull()?.let { bytes -> BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
                    }
                }
                failed = image == null
            } else {
                val slice = model.store.activeServices?.fileReadText(current)
                // 只看一次读完、没截断的文本；截断了或不是文本（isBinary）都算打不开。
                failed = slice == null || slice.str("truncated") == "true" || slice.str("isBinary") == "true"
                text = slice
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            failed = true
        }
    }
    val clipboard = LocalClipboardManager.current
    val material = MaterialTheme.colorScheme
    val fileActions = rememberFileActions(roots)
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(32.dp).padding(start = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            // 回到文件面板（挑别的文件）。
            ZIconButton(ZIcons.ArrowLeft, onClick = { model.openPanel(AppModel.Panel.Files) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.COMMON_BACK)
            Text(current.substringAfterLast('/'), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            // HTML 文件：交给内置浏览器去看（它只接受允许范围内的本地文件，和护栏同一个范围）。
            if (current.substringAfterLast('.', "").lowercase() in setOf("html", "htm")) {
                ZIconButton(ZIcons.Globe, onClick = { model.openInBrowser(Uri.fromFile(File(current)).toString()) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.WORKSPACE_FILE_TREE_OPEN_IN_BROWSER)
            }
            ZIconButton(ZIcons.Share2, onClick = { fileActions.share(current) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Texts.FILE_SHARE)
            ZIconButton(ZIcons.Download, onClick = { fileActions.saveToDownloads(current) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Texts.FILE_SAVE_TO_DOWNLOADS)
            ZIconButton(ZIcons.Copy, onClick = { clipboard.setText(AnnotatedString(current)) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.APP_HEADER_COPY_PATH)
        }
        val content = text?.str("content")
        val bitmap = image
        when {
            !allowed || failed -> Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                Text(Zh.WORKSPACE_FILE_TREE_OPEN_FAILED, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }
            legacy -> Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                Text(Texts.VIEWER_LEGACY_FORMAT, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }
            document -> DocumentView(current) { roots }
            isVideoName(current) -> VideoPlayer(current)
            isAudioName(current) -> AudioPlayer(current)
            bitmap != null -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                Image(bitmap.asImageBitmap(), contentDescription = null, modifier = Modifier.fillMaxWidth().padding(8.dp))
            }
            content != null -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                Text(content, style = ZCodeType.monoSm, color = material.onSurface, modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp))
            }
            else -> Box(Modifier.fillMaxWidth().height(48.dp), contentAlignment = Alignment.Center) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
            }
        }
    }
}

/** 文档：交给 WebView 里的网页库去画。画好之前转圈，失败时把页面给出的中文原因显示出来。 */
@Composable
private fun DocumentView(path: String, allowedRoots: () -> List<String>) {
    val context = LocalContext.current
    // 一个文件一个 WebView：换了文件就整个重开，不吃上一个文档的任何状态。
    val webView = remember(path, context) { DocumentViewer.createWebView(context, allowedRoots) }
    var state by remember(path) { mutableStateOf<DocumentViewer.State?>(null) }
    Box(Modifier.fillMaxSize()) {
        AndroidView(
            factory = { webView.also { it.loadUrl(DocumentViewer.url(path)) } },
            modifier = Modifier.fillMaxSize(),
        )
        // 轮询页面报告的状态（页面是异步画出来的：取文件、渲染都要时间）。
        LaunchedEffect(webView) {
            while (state !is DocumentViewer.Ready && state !is DocumentViewer.Failed) {
                val raw = withContext(Dispatchers.Main) { evaluate(webView, DocumentViewer.STATE_SCRIPT) }
                state = DocumentViewer.parseState(raw) ?: state
                if (state !is DocumentViewer.Ready && state !is DocumentViewer.Failed) delay(150)
            }
        }
        DisposableEffect(webView) { onDispose { webView.destroy() } }
        when (val current = state) {
            null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 16.dp, 1.5.dp)
            }
            is DocumentViewer.Failed -> Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                Text(current.message, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
            }
            is DocumentViewer.Ready -> Unit
        }
    }
}

/**
 * 在页面里跑一段脚本、拿它交回来的结果。`WebView.evaluateJavascript` 是回调式的（本身返回 Unit），
 * 所以包成挂起函数；拿不到结果（页面已经关了）就返回 null。
 */
private suspend fun evaluate(webView: WebView, script: String): String? = suspendCancellableCoroutine { continuation ->
    runCatching { webView.evaluateJavascript(script) { value -> if (continuation.isActive) continuation.resume(value) } }
        .onFailure { if (continuation.isActive) continuation.resume(null) }
}

/** 视频：用系统自带的播放器控件（Media3 的 UI 模块没引，省一两 MB）。 */
@Composable
private fun VideoPlayer(path: String) {
    val context = LocalContext.current
    AndroidView(
        factory = { ctx ->
            android.widget.VideoView(ctx).apply {
                setVideoPath(path)
                setOnPreparedListener { it.isLooping = false }
                setOnErrorListener { _, _, _ -> true }
            }
        },
        modifier = Modifier.fillMaxSize().padding(8.dp),
    )
}

/** 音频：一个播放/暂停按钮 + 时长文字（系统 MediaPlayer）。 */
@Composable
private fun AudioPlayer(path: String) {
    var playing by remember(path) { mutableStateOf(false) }
    var duration by remember(path) { mutableStateOf(0) }
    var ready by remember(path) { mutableStateOf(false) }
    var failed by remember(path) { mutableStateOf(false) }
    // 异步准备（prepareAsync）：同步的 prepare() 在主线程上等整段音频读完，一段长的录音会把界面卡住甚至无响应。
    val player = remember(path) {
        android.media.MediaPlayer().apply {
            setOnPreparedListener { duration = it.duration; ready = true }
            setOnErrorListener { _, _, _ -> failed = true; true }
            setOnCompletionListener { playing = false }
            runCatching { setDataSource(path); prepareAsync() }.onFailure { failed = true }
        }
    }
    DisposableEffect(player) { onDispose { runCatching { player.release() } } }
    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        // 文件名后面括号里的那几句是界面文案（中文全角括号紧贴文件名，英文半角括号前面带一个空格，都写在词条里）。
        Text(
            path.substringAfterLast('/') + when {
                failed -> StringsChat.VIEWER_AUDIO_FAILED_SUFFIX
                !ready -> StringsChat.VIEWER_AUDIO_PREPARING_SUFFIX
                else -> StringsChat.VIEWER_AUDIO_DURATION_SUFFIX.replace("{seconds}", (duration / 1000).toString())
            },
            style = ZCodeType.uiBase,
            color = MaterialTheme.colorScheme.onSurface,
        )
        ZButton(
            if (playing) Zh.CHAT_TARGET_PAUSE else StringsChat.VIEWER_AUDIO_PLAY,
            onClick = {
                runCatching {
                    if (playing) player.pause() else player.start()
                    playing = !playing
                }
            },
            enabled = ready && !failed,
        )
        Text(StringsChat.VIEWER_AUDIO_EDIT_HINT, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

internal fun isVideoName(path: String): Boolean =
    path.substringAfterLast('.', "").lowercase() in setOf("mp4", "m4v", "mov", "webm", "mkv")

internal fun isAudioName(path: String): Boolean =
    path.substringAfterLast('.', "").lowercase() in setOf("mp3", "m4a", "aac", "wav", "flac", "ogg", "opus")

/** 按文件名判断是不是常见的图片（和上游 `readMediaPreview` 支持的类型对齐，取常用的几种）。 */
internal fun isImageName(path: String): Boolean {
    val extension = path.substringAfterLast('.', "").lowercase()
    return extension in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp")
}
