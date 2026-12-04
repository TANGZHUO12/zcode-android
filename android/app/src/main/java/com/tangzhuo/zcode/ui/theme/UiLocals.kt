package com.tangzhuo.zcode.ui.theme

import androidx.compose.runtime.staticCompositionLocalOf
import com.tangzhuo.zcode.data.UiPrefs

/**
 * 界面字号的缩放（上游的「界面字号」）：只放大文字，图标和布局尺寸不变。上游是把 `--ui-font-size` 这个基准
 * 调大调小、所有 `text-ui-*` 跟着变；这里把系统的字体缩放乘上这个比例，效果一样。代码字号不受它影响。
 */
val LocalUiFontScale = staticCompositionLocalOf { 1f }

/** 代码块的显示偏好：当前界面用的代码主题（浅色界面是浅色主题，深色界面是深色主题）、长行自动换行、代码字号。 */
data class CodeStyle(val themeId: String, val wrapLongLines: Boolean, val fontSizePx: Int)

val LocalCodeStyle = staticCompositionLocalOf { CodeStyle(UiPrefs.DEFAULT_LIGHT_CODE_THEME, wrapLongLines = false, fontSizePx = UiPrefs.DEFAULT_CODE_FONT_SIZE_PX) }
