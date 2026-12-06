package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.elements.MarkdownCheckBox
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownAnnotator
import com.mikepenz.markdown.model.markdownPadding
import com.mikepenz.markdown.model.rememberMarkdownState
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 对话里的 Markdown 正文。字号层级照 ZCode 的规则：h1 = text-ui-xl、h2 = text-ui-lg、
 * h3–h6 = text-ui-base（靠字重区分），行内代码用 text-ui-sm 的等宽字体。
 *
 * 解析方式有两处特意定死（渲染库 `MarkdownStateImpl` 的默认行为不适合放在列表里）：
 *  - 首次同步解析（`immediate`）：一块正文刚组合出来就有真实高度。库默认是异步的，会先画一个高度为 0 的空盒子，
 *    几百毫秒后才撑开——列表先按错误的高度排版，滚动位置全乱。
 *  - 内容变化时保留上一版（`retainState`）：流式输出时每来一段文字内容就变一次，库默认会先退回「加载中」，
 *    正文整块消失再出现，看起来就是闪屏。
 */
/**
 * @param streaming 这段正文还在往外流：代码块先不高亮，等输出完再着色（上游 `enableSyntaxHighlighting={!renderStreaming}`）。
 */
@Composable
fun ZMarkdown(text: String, modifier: Modifier = Modifier, streaming: Boolean = false) {
    val state = rememberMarkdownState(content = text, retainState = true, immediate = true)
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val body = ZCodeType.body.copy(color = material.onSurface)
    val code = ZCodeType.monoBase.copy(color = material.onSurface)
    Markdown(
        markdownState = state,
        colors = markdownColor(
            text = material.onSurface,
            codeBackground = colors.tag,
            inlineCodeBackground = colors.markdownInlineCode,
            dividerColor = material.outline,
            tableBackground = colors.surface,
        ),
        typography = markdownTypography(
            h1 = ZCodeType.uiXl.copy(color = material.onSurface),
            h2 = ZCodeType.uiLg.copy(color = material.onSurface),
            h3 = ZCodeType.uiBaseSemiBold.copy(color = material.onSurface),
            h4 = ZCodeType.uiBaseSemiBold.copy(color = material.onSurface),
            h5 = ZCodeType.uiBaseMedium.copy(color = material.onSurface),
            h6 = ZCodeType.uiBase.copy(color = material.onSurface),
            text = body,
            code = code,
            inlineCode = ZCodeType.uiSm.copy(fontFamily = FontFamily.Monospace, color = material.onSurface),
            quote = body.copy(color = colors.foregroundSubtle),
            paragraph = body,
            ordered = body,
            bullet = body,
            list = body,
            textLink = TextLinkStyles(SpanStyle(color = colors.iconBlue, fontWeight = FontWeight.Medium)),
            table = ZCodeType.uiCaption.copy(color = material.onSurface),
        ),
        padding = markdownPadding(block = 6.dp),
        annotator = markdownAnnotator(),
        components = markdownComponents(
            checkbox = { MarkdownCheckBox(it.content, it.node, it.typography.text) },
            codeFence = { MarkdownCodeFence(it.content, it.node, style = it.typography.code) { code, language, _ -> ZCodeBlock(code, language, streaming) } },
            codeBlock = { MarkdownCodeBlock(it.content, it.node, style = it.typography.code) { code, language, _ -> ZCodeBlock(code, language, streaming) } },
            // 表格换成自己的（见 MarkdownTable.kt）：库自带的那一个每格只显示一行，长的内容全被截成省略号。
            table = { ZMarkdownTable(it.content, it.node, style = it.typography.table) },
        ),
        modifier = modifier,
    )
}
