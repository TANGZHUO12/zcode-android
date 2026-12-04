package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.File
import android.util.Base64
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 「预览」面板（上游右侧栏的 `PreviewPane`）：只读地看一个文件。规格在 `docs/design/预览面板-实现规格.md`。
 * 上游 4.0.0 的「预览」就是文件查看器（文本、代码、图片这些），没有地址栏——带地址栏、能输网址的是内置浏览器面板。
 *
 * 和 Mac 版不一样的、手机上的：文本和代码按等宽字原样显示，不做语法高亮；图片显示出来；
 * Markdown 按源码显示（不做富渲染）；其它二进制（PDF、Office 文档、SVG 的图形渲染）不给看，只说明打不开。
 */
@Composable
fun PreviewPane(model: AppModel) {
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
                        modifier = Modifier.clip(RoundedCornerShape(6.dp))
                            .zClickable { model.openPreview(file) }.padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
            }
        }
        return
    }
    var text by remember(current) { mutableStateOf<JsonObject?>(null) }
    var image by remember(current) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var failed by remember(current) { mutableStateOf(false) }
    LaunchedEffect(current) {
        failed = false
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
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(32.dp).padding(start = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // 返回到文件面板（挑别的文件）。
            ZIconButton(ZIcons.ArrowLeft, onClick = { model.openPanel(AppModel.Panel.Files) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.COMMON_BACK)
            Text(current.substringAfterLast('/'), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            // HTML 文件：交给内置浏览器去看（它只接受允许范围内的本地文件，和护栏同一个范围）。
            if (current.substringAfterLast('.', "").lowercase() in setOf("html", "htm")) {
                ZIconButton(ZIcons.Globe, onClick = { model.openInBrowser(Uri.fromFile(File(current)).toString()) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.WORKSPACE_FILE_TREE_OPEN_IN_BROWSER)
            }
            ZIconButton(ZIcons.Copy, onClick = { clipboard.setText(AnnotatedString(current)) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.APP_HEADER_COPY_PATH)
        }
        val content = text?.str("content")
        val bitmap = image
        when {
            failed -> Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                Text(Zh.WORKSPACE_FILE_TREE_OPEN_FAILED, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }
            bitmap != null -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                Image(bitmap.asImageBitmap(), contentDescription = null, modifier = Modifier.fillMaxWidth().padding(8.dp))
            }
            content != null -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                Text(content, style = ZCodeType.monoSm, color = material.onSurface, modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp))
            }
            else -> Box(Modifier.fillMaxWidth().height(48.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 1.5.dp, color = colors.foregroundSubtle)
            }
        }
    }
}

/** 按文件名判断是不是常见的图片（和上游 `readMediaPreview` 支持的类型对齐，取常用的几种）。 */
internal fun isImageName(path: String): Boolean {
    val extension = path.substringAfterLast('.', "").lowercase()
    return extension in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp")
}
