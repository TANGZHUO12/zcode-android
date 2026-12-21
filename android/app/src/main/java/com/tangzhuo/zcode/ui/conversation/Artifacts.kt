package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.panel.rememberFileActions
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 助手正文里引用到的一个文件（产物）。
 * @property path 绝对路径（相对路径已经按工作区补全）
 */
internal class ArtifactRef(val path: String)

/**
 * 从助手正文里找出「这次生成的文件」（1.5.9）。
 *
 * 模型交付文件时有几种写法，都认（和上游桌面端的产物卡片 `assistantPreviewCards.ts` 是同一套来源）：
 *  - 上游的引用指令 `::zcode-file-citation{path="…" purpose="output"}`（最明确；显示正文时把这句指令本身去掉）；
 *  - Markdown 链接 `[报告.docx](报告.docx)`、`[报告](file:///…/报告.docx)`；
 *  - 反引号里的文件名 `` `报告.docx` ``。
 * 只认常见产物格式的扩展名，链接到网页的、锚点、图片数据这些都不算，免得把正文中一串普通文字也当成文件。
 * 相对路径按当前工作区补全。文件在不在由调用方去查（[ArtifactCards]）。
 */
internal object ArtifactReferences {
    private val CITATION = Regex("::zcode-file-citation\\{([^}]*)\\}")
    private val ATTRIBUTE = Regex("(path|purpose)\\s*=\\s*(\"([^\"]*)\"|([^\\s}]+))")
    private val MARKDOWN_LINK = Regex("\\[([^\\]\\n]*)\\]\\(([^)\\s]+)(?:\\s+\"[^\"]*\")?\\)")
    private val FILE_URL = Regex("(?<![\\w/])file://[^\\s<>\"'()`]+")
    private val BACKTICKED = Regex("`([^`\\n]+\\.[A-Za-z0-9]{2,5})`")
    private val SCHEME = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")
    private const val MAX = 6

    private val DOCUMENTS = setOf("docx", "xlsx", "pptx", "pdf")
    private val IMAGES = setOf("png", "jpg", "jpeg", "gif", "webp", "svg")
    // 媒体工具（1.6.6）做出来的视频、音频、字幕也算产物：卡片上认得出、能点开播。
    private val VIDEOS = setOf("mp4", "m4v", "mov", "webm", "mkv")
    private val AUDIOS = setOf("mp3", "m4a", "aac", "wav", "flac", "ogg", "opus")
    private val SUBTITLES = setOf("srt", "vtt")
    private val OTHERS = setOf("md", "html", "htm", "txt", "csv", "json", "zip", "apk", "srt", "vtt")

    /** 显示正文用：把「产物引用」那句指令去掉（它不是写给用户看的）。别的用途的引用原样留着。 */
    fun clean(text: String): String = CITATION.replace(text) { match ->
        if (attribute(match.groupValues[1], "purpose") == "output") "" else match.value
    }

    fun extract(text: String, workspace: String?): List<ArtifactRef> {
        val found = ArrayList<String>()
        for (match in CITATION.findAll(text)) {
            val path = attribute(match.groupValues[1], "path")
            if (path.isNotEmpty()) found += path
        }
        for (match in MARKDOWN_LINK.findAll(text)) found += match.groupValues[2]
        for (match in FILE_URL.findAll(text)) found += match.value
        for (match in BACKTICKED.findAll(text)) found += match.groupValues[1]
        val seen = LinkedHashSet<String>()
        for (raw in found) {
            val path = normalize(raw, workspace) ?: continue
            seen += path
            if (seen.size >= MAX) break
        }
        return seen.map(::ArtifactRef)
    }

    /** 给人看的图标：文档、图片、其它。 */
    fun iconFor(path: String): androidx.compose.ui.graphics.vector.ImageVector = when (extension(path)) {
        in DOCUMENTS -> if (extension(path) == "pdf" || extension(path) == "docx") ZIcons.FileText else ZIcons.File
        in IMAGES -> ZIcons.Image
        in VIDEOS -> ZIcons.Image
        in AUDIOS -> ZIcons.File
        in SUBTITLES -> ZIcons.FileText
        in OTHERS -> ZIcons.File
        else -> ZIcons.File
    }

    fun extension(path: String): String = path.substringAfterLast('.', "").lowercase()

    private fun attribute(body: String, name: String): String = ATTRIBUTE.findAll(body)
        .firstOrNull { it.groupValues[1] == name }?.let { it.groupValues[3].ifEmpty { it.groupValues[4] } }.orEmpty()

    /** 各种写法 → 绝对路径；不像产物文件的返回 null。 */
    private fun normalize(raw: String, workspace: String?): String? {
        var text = raw.trim().removePrefix("<").removeSuffix(">")
        if (text.startsWith("file://")) text = text.removePrefix("file://")
        // file:// 已去掉；还带别的协议的（http、mailto、数据地址……）不是文件。
        if (SCHEME.containsMatchIn(text)) return null
        text = text.substringBefore('#').substringBefore('?')
        if (text.isEmpty()) return null
        // 链接里的地址是转义过的（空格写成 %20）。用查看面板里那个同一个实现（纯 Kotlin，单测里能跑）。
        text = com.tangzhuo.zcode.ui.panel.DocumentViewer.percentDecode(text)
        // 视频、音频也要在这里放行：它们原来只在挑图标时认得，这里不放行，媒体工具做出来的 mp4 / m4a 就出不了卡片
        //（2026-12-13 复核时发现）。查看面板里有视频、音频的播放器，点开能播。
        if (extension(text) !in DOCUMENTS && extension(text) !in IMAGES && extension(text) !in VIDEOS && extension(text) !in AUDIOS && extension(text) !in OTHERS) return null
        // Windows 的反斜杠路径在这里没有意义，不认。
        if (text.contains('\\')) return null
        return if (text.startsWith("/")) text else workspace?.let { "$it/${text.removePrefix("./")}" }
    }
}

/**
 * 对话里的产物卡片（1.5.9，用户 2026-12-08 定）：助手一轮说完了，它正文里引用到的、确实还在工作区里的文件列成一张卡片，
 * 每个文件三个动作——查看（「文件」标签页的「查看」面板）、分享、存到下载文件夹。
 * 只列存在的文件，最多 6 个；一个都没有就不画。
 */
@Composable
internal fun ArtifactCards(app: AppModel, text: String, workspace: String?) {
    val refs = remember(text, workspace) { ArtifactReferences.extract(text, workspace) }
    val files by produceState<List<File>>(emptyList(), refs) {
        // 文件在不在要去磁盘上问，放到 IO 线程。
        value = withContext(Dispatchers.IO) { refs.mapNotNull { ref -> File(ref.path).takeIf { it.isFile } } }
    }
    if (files.isEmpty()) return
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val fileActions = rememberFileActions()
    Column(
        Modifier.widthIn(max = 720.dp).fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.card).border(1.dp, material.outline.copy(alpha = 0.35f), rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(Texts.ARTIFACTS_TITLE, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.padding(bottom = 2.dp))
        for (file in files) {
            val path = file.path
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(ArtifactReferences.iconFor(path), contentDescription = null, tint = material.onSurface, modifier = Modifier.size(18.dp))
                Column(Modifier.weight(1f)) {
                    Text(file.name, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        "${ArtifactReferences.extension(path)} · ${formatBytes(file.length())}",
                        style = ZCodeType.uiXs, color = colors.foregroundSubtle, maxLines = 1,
                    )
                }
                ZIconButton(ZIcons.Eye, onClick = { app.openPreview(path) }, size = 30.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Texts.ARTIFACT_OPEN)
                ZIconButton(ZIcons.Share2, onClick = { fileActions.share(path) }, size = 30.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Texts.FILE_SHARE)
                ZIconButton(ZIcons.Download, onClick = { fileActions.saveToDownloads(path) }, size = 30.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Texts.FILE_SAVE_TO_DOWNLOADS)
            }
        }
    }
}
