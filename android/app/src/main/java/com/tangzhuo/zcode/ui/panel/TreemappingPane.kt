package com.tangzhuo.zcode.ui.panel

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ArtNativeSkin
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.flow.flowOf

/**
 * 「Treemapping」面板（上游 `TreemappingPane.tsx`）：当前这一轮里模型动过的文件，每个一个方块，面积看增删行数，
 * 颜色看是写入、修改、删除还是只看过。数据从当前会话这一轮的工具调用里算（[buildTreemapData]），不需要额外的接口。
 * 规格（只读调研）在 `docs/design/Treemapping面板-实现规格.md`。
 *
 * 和 Mac 版不一样的、手机上的：Mac 版是按目录一层层套的盒子，面板只有两百多 dp 高，套下来几乎看不见东西，
 * 这里照规格的建议摊平成一张树图（[squarifyLayout]）；点一个方块，下面一行显示它的详情（上游常驻一条底栏，手机上选中才出现）；
 * 上游的 Live / Snapshot 胶囊和「文件 / Diff / 查看」三个汇总并成头上的一行。
 * 上游 4.0.0 自己已经把这个面板的入口拔掉了；这里照做并给它入口（`docs/01` 第 50 条）。
 */
@Composable
fun TreemappingPane(model: AppModel) {
    // 当前打开的会话和它的行；没有打开任务时都是空的。换了会话才换成读另一个会话的行。
    val session by model.store.session.collectAsState()
    val conversation by remember(session) { session?.model ?: flowOf<ConversationModel?>(null) }.collectAsState(initial = null)
    val workspace = session?.workspacePath.orEmpty()
    val data = remember(conversation?.rows, workspace) {
        conversation?.rows?.let { buildTreemapData(lastTurnRows(it), workspace) } ?: TreemapData.EMPTY
    }
    var selected by remember(data) { mutableStateOf<FileActivity?>(null) }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val success = colors.success
    val warning = colors.warning
    val error = material.error
    // 「只看过」的颜色：涂鸦保留原来的蓝；国风用主题的青玉色，不再写死蓝色。
    // 用当前主题已解析的原生皮肤做穷尽 when（无 else），不是 ArtStyle != Doodle 的兜底分支。
    val viewed = when (LocalResolvedArtStyle.current.nativeSkin) {
        is ArtNativeSkin.Doodle -> Color(0xFF5B9BD5)
        is ArtNativeSkin.Guofeng -> colors.iconBlue
    }
    val accent = colors.accent
    val textMeasurer = rememberTextMeasurer()
    val nameStyle = TextStyle(fontSize = 10.sp, fontFamily = FontFamily.Monospace, color = material.onSurface)
    val diffStyle = TextStyle(fontSize = 9.sp, fontFamily = FontFamily.Monospace, color = colors.foregroundSubtle)
    val weights = data.files.map { it.weight }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(28.dp).padding(start = 12.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(Zh.TREEMAPPING_TITLE, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            Text(Zh.TREEMAPPING_SCOPE_CURRENT, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        Text(
            (if (data.live) Zh.TREEMAPPING_BADGE_LIVE else Zh.TREEMAPPING_BADGE_SNAPSHOT) + " · " +
                "${data.files.size} ${Zh.TREEMAPPING_SUMMARY_FILES} · +${data.added} -${data.removed} · ${data.views} ${Zh.TREEMAPPING_SUMMARY_VIEWS}",
            style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 12.dp, end = 12.dp),
        )
        if (data.files.isEmpty()) {
            Column(Modifier.fillMaxWidth().weight(1f).padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically)) {
                Text(
                    if (data.runningWithoutPath > 0) Zh.TREEMAPPING_EMPTY_RUNNING.replace("{count}", data.runningWithoutPath.toString()) else Zh.TREEMAPPING_EMPTY_TITLE,
                    style = ZCodeType.uiBaseMedium, color = material.onSurface,
                )
                if (data.runningWithoutPath == 0) Text(Zh.TREEMAPPING_EMPTY_DESCRIPTION, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
            }
        } else {
            val picked = selected
            Canvas(
                Modifier.fillMaxWidth().weight(1f).padding(8.dp).pointerInput(weights, picked) {
                    detectTapGestures { offset ->
                        val hit = squarifyLayout(weights, TreeMapBox(0f, 0f, size.width.toFloat(), size.height.toFloat()))
                            .indexOfFirst { offset.x >= it.left && offset.x <= it.left + it.width && offset.y >= it.top && offset.y <= it.top + it.height }
                        selected = if (hit >= 0) data.files[hit] else null
                    }
                },
            ) {
                val boxes = squarifyLayout(weights, TreeMapBox(0f, 0f, size.width, size.height))
                val radius = CornerRadius(6.dp.toPx())
                val inset = 1.dp.toPx()
                for ((index, activity) in data.files.withIndex()) {
                    val box = boxes[index]
                    if (box.width <= inset * 2 || box.height <= inset * 2) continue
                    val tint = tintOf(activity.kind, success, warning, error, viewed)
                    val corner = Offset(box.left + inset, box.top + inset)
                    val rectSize = Size(box.width - inset * 2, box.height - inset * 2)
                    val chosen = activity == picked
                    drawRoundRect(tint.copy(alpha = 0.15f), corner, rectSize, radius)
                    drawRoundRect(if (chosen) accent else tint, corner, rectSize, radius, style = Stroke(width = (if (chosen) 2.dp else 1.dp).toPx()))
                    val padding = 4.dp.toPx()
                    val innerWidth = (rectSize.width - padding * 2).toInt()
                    if (innerWidth > 24.dp.toPx().toInt() && rectSize.height > 24.dp.toPx()) {
                        val style = if (activity.kind == FileChange.DELETED) nameStyle.copy(textDecoration = TextDecoration.LineThrough) else nameStyle
                        val name = textMeasurer.measure(
                            AnnotatedString(activity.path.substringAfterLast('/')), style, softWrap = false, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = innerWidth),
                        )
                        drawText(name, topLeft = Offset(corner.x + padding, corner.y + padding))
                        if (activity.added + activity.removed > 0 && rectSize.height > name.size.height + padding * 2 + diffStyle.fontSize.toPx()) {
                            val diff = textMeasurer.measure(AnnotatedString("+${activity.added} -${activity.removed}"), diffStyle, softWrap = false, maxLines = 1, constraints = Constraints(maxWidth = innerWidth))
                            drawText(diff, topLeft = Offset(corner.x + padding, corner.y + padding + name.size.height))
                        }
                    }
                }
            }
            picked?.let { activity ->
                Column(
                    Modifier.fillMaxWidth().border(1.dp, material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            activity.path.substringAfterLast('/'), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            textDecoration = if (activity.kind == FileChange.DELETED) TextDecoration.LineThrough else null, modifier = Modifier.weight(1f),
                        )
                        Text("+${activity.added}", style = ZCodeType.uiSm, color = success)
                        Text("-${activity.removed}", style = ZCodeType.uiSm, color = error)
                    }
                    Text(
                        listOf(activity.kind.label, Zh.TREEMAPPING_SUMMARY_VIEWS + ": " + activity.views).joinToString(" · "),
                        style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    Text(activity.path, style = ZCodeType.uiXs.copy(fontFamily = FontFamily.Monospace), color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** 每种变化的颜色（上游：写入绿、修改黄、删除红、只看过是蓝）。 */
private fun tintOf(kind: FileChange, success: Color, warning: Color, error: Color, viewed: Color): Color = when (kind) {
    FileChange.WRITTEN -> success
    FileChange.MODIFIED -> warning
    FileChange.DELETED -> error
    FileChange.VIEWED -> viewed
}
