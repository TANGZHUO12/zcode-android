package com.tangzhuo.zcode.ui.components

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.CodeThemes
import com.tangzhuo.zcode.ui.theme.LocalCodeStyle
import com.tangzhuo.zcode.ui.theme.LocalUiFontScale
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import dev.snipme.highlights.Highlights
import dev.snipme.highlights.model.BoldHighlight
import dev.snipme.highlights.model.ColorHighlight
import dev.snipme.highlights.model.SyntaxLanguage
import dev.snipme.highlights.model.SyntaxTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 代码的行高：上游代码查看器里 13px 的字配 20px 的行高，按这个比例随字号走。 */
private const val CODE_LINE_HEIGHT_RATIO = 20f / 13f

/** Markdown 代码块的语言标签换成高亮库认识的语言。不认识的（json、yaml、html 这些）用默认规则：只给字符串、数字、注释着色。 */
fun syntaxLanguage(language: String?): SyntaxLanguage {
    val name = language?.trim()?.lowercase()?.substringBefore(' ')?.takeIf { it.isNotEmpty() } ?: return SyntaxLanguage.DEFAULT
    return when (name) {
        "js", "javascript", "mjs", "cjs", "jsx" -> SyntaxLanguage.JAVASCRIPT
        "ts", "typescript", "mts", "cts", "tsx" -> SyntaxLanguage.TYPESCRIPT
        "sh", "bash", "shell", "zsh", "console" -> SyntaxLanguage.SHELL
        "py", "python", "python3" -> SyntaxLanguage.PYTHON
        "rb", "ruby" -> SyntaxLanguage.RUBY
        "c++", "cc", "cpp", "cxx" -> SyntaxLanguage.CPP
        "c#", "cs", "csharp" -> SyntaxLanguage.CSHARP
        "go", "golang" -> SyntaxLanguage.GO
        "kt", "kts", "kotlin" -> SyntaxLanguage.KOTLIN
        "rs", "rust" -> SyntaxLanguage.RUST
        "coffee", "coffeescript" -> SyntaxLanguage.COFFEESCRIPT
        "dart" -> SyntaxLanguage.DART
        "swift" -> SyntaxLanguage.SWIFT
        "php" -> SyntaxLanguage.PHP
        "java" -> SyntaxLanguage.JAVA
        "c" -> SyntaxLanguage.C
        "perl" -> SyntaxLanguage.PERL
        else -> SyntaxLanguage.DEFAULT
    }
}

/** 给一段代码按主题着色：关键字、字符串、数字、注释……各用主题里对应的颜色。 */
fun highlightCode(code: String, language: SyntaxLanguage, theme: SyntaxTheme): AnnotatedString = buildAnnotatedString {
    append(code)
    val highlights = Highlights.Builder().code(code).language(language).theme(theme).build().getHighlights()
    for (highlight in highlights) {
        val start = highlight.location.start.coerceIn(0, code.length)
        val end = highlight.location.end.coerceIn(start, code.length)
        if (end <= start) continue
        when (highlight) {
            is ColorHighlight -> addStyle(SpanStyle(color = Color(highlight.rgb)), start, end)
            is BoldHighlight -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), start, end)
        }
    }
}

/**
 * 一段着色好的代码（上游 CodeViewer）。字号和主题由参数给，不跟着界面字号和界面主题走。
 * 流式输出期间不高亮（[highlight] 为 false）：每来一段就重新分词太费，等输出完再着色，上游也是这样。
 *
 * @param color 没有着色的文字用什么颜色；默认是代码主题自己的默认文字色。
 */
@Composable
fun CodeText(
    code: String,
    language: String?,
    themeId: String,
    fontSizePx: Int,
    wrapLongLines: Boolean,
    modifier: Modifier = Modifier,
    highlight: Boolean = true,
    color: Color = Color(CodeThemes.get(themeId).code),
) {
    val parsed = remember(language) { syntaxLanguage(language) }
    val theme = remember(themeId) { CodeThemes.get(themeId) }
    val annotated by produceState<AnnotatedString?>(null, code, parsed, theme, highlight) {
        value = if (!highlight) null else withContext(Dispatchers.Default) { highlightCode(code, parsed, theme) }
    }
    val text = annotated ?: AnnotatedString(code)
    val textStyle = ZCodeType.monoBase.copy(fontSize = fontSizePx.sp, lineHeight = (fontSizePx * CODE_LINE_HEIGHT_RATIO).sp)
    // 代码字号是独立的：这里把界面字号的缩放抵消掉，只留系统自己的字体大小。
    val density = LocalDensity.current
    val scale = LocalUiFontScale.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale / scale)) {
        if (wrapLongLines) {
            Text(text, style = textStyle, color = color, modifier = modifier.fillMaxWidth())
        } else {
            Box(modifier.horizontalScroll(rememberScrollState())) {
                Text(text, style = textStyle, color = color, softWrap = false, maxLines = Int.MAX_VALUE)
            }
        }
    }
}

/**
 * 对话里的代码块（上游 `components/ai-elements/code-block.tsx` 的 CodeBlock 加 CodeBlockHeader）：
 * 上面一行是文件图标、小写的语言标签和两个按钮（自动换行、复制代码），下面是代码。
 * 换行的初始值取外观设置，块上的按钮只改这一块。
 */
@Composable
fun ZCodeBlock(code: String, language: String?, streaming: Boolean, modifier: Modifier = Modifier) {
    val style = LocalCodeStyle.current
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var wrap by remember(style.wrapLongLines) { mutableStateOf(style.wrapLongLines) }
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2_000)
            copied = false
        }
    }
    val label = language?.trim()?.substringBefore(' ')?.takeIf { it.isNotEmpty() }
    Column(
        modifier
            .fillMaxWidth()
            .padding(vertical = 16.dp)
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.card)
            .border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))),
    ) {
        // 顶栏（语言标签与操作按钮）不进正文选区，避免拖选或全选代码时把语言标签带进剪贴板。
        DisableSelection {
            Row(
                Modifier.fillMaxWidth().height(36.dp).padding(start = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (label != null) {
                    Icon(ZIcons.FileCode2, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                    Text(label.lowercase(), style = ZCodeType.uiBase.copy(fontFamily = ZCodeType.mono), color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Spacer(Modifier.weight(1f))
                ZIconButton(ZIcons.WrapText, selected = wrap, onClick = { wrap = !wrap }, contentDescription = Zh.CODE_BLOCK_WRAP_LINES)
                ZIconButton(
                    if (copied) ZIcons.Check else ZIcons.Copy,
                    onClick = {
                        scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("code", code))) }
                        copied = true
                    },
                    contentDescription = Zh.CODE_BLOCK_COPY_CODE,
                )
            }
        }
        Box(Modifier.padding(start = 8.dp, end = 8.dp, bottom = 12.dp)) {
            CodeText(code, language, style.themeId, style.fontSizePx, wrap, highlight = !streaming)
        }
    }
}

/** 外观页两张预览卡用的示例代码（上游 SETTINGS_PREVIEW_CODE）。 */
private const val PREVIEW_CODE = """const themePreview: ThemeConfig = {
  surface: "sidebar",
  accent: "#339CFF",
  contrast: 45,
};"""

/**
 * 外观页的代码预览卡（上游 ThemePreviewCard）：标题、当前选中的代码主题名、一个徽标（当前界面用的那套标「当前生效」，
 * 另一张标「浅色」/「深色」），下面是四行示例代码。卡片的底色是固定的浅色或深色，不跟着当前界面主题变。
 *
 * @param dark 这张卡预览的是深色主题还是浅色主题。[themeId] 是要预览的代码主题。
 */
@Composable
fun CodePreviewCard(dark: Boolean, title: String, themeId: String, active: Boolean, modifier: Modifier = Modifier) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val style = LocalCodeStyle.current
    val background = if (dark) Color(0xFF161616) else Color(0xFFF8F8F8)
    val foreground = if (dark) Color(0xFFFFFFFF) else Color(0xFF0D0D0D)
    Column(
        modifier
            .fillMaxWidth()
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.card)
            .border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = ZCodeType.uiBaseSemiBold, color = material.onSurface)
                Text(
                    com.tangzhuo.zcode.data.CODE_THEMES.firstOrNull { it.first == themeId }?.second ?: themeId,
                    style = ZCodeType.uiBase,
                    color = colors.foregroundSubtle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                if (active) Zh.SETTINGS_PREVIEW_BADGE_ACTIVE else if (dark) Zh.SETTINGS_PREVIEW_BADGE_DARK else Zh.SETTINGS_PREVIEW_BADGE_LIGHT,
                style = ZCodeType.uiXs.copy(fontWeight = FontWeight.Medium),
                color = if (active) material.onSurface else colors.foregroundSubtle,
                maxLines = 1,
                modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(if (active) colors.selected else colors.surface).padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
        // 头部和代码之间的一条线。
        Box(Modifier.fillMaxWidth().height(1.dp).background(material.outline))
        Box(Modifier.fillMaxWidth().background(background).padding(8.dp)) {
            CodeText(PREVIEW_CODE, "typescript", themeId, style.fontSizePx, style.wrapLongLines, color = foreground)
        }
    }
}
