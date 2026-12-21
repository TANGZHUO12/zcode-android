package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.data.FontMode
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CODE_THEMES
import com.tangzhuo.zcode.data.MAX_FONT_SIZE_PX
import com.tangzhuo.zcode.data.MIN_FONT_SIZE_PX
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.CodePreviewCard
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 设置里的「外观」（上游 `settingsCodePreview.tsx` 的 AppearanceSectionContent）：界面设置、代码设置、代码预览。
 * 这几项都是只属于这台设备的偏好（`UiPrefs`），改完即存、立刻生效，没有保存按钮。
 *
 * 和 Mac 版的差别：「字体平滑」只有 macOS 有，不做；「显示行号」只对文件预览和差异视图生效，那两个面板做了再加。
 * 手机上放不下的下拉框换到文字下面占满一行（上游给手机 Web 的规则），数字输入框和开关留在标题右边。
 */
@Composable
fun AppearanceSection(model: AppModel) {
    val prefs = model.uiPrefs
    val theme by prefs.theme.collectAsStateWithLifecycle()
    val artStyle by prefs.artStyle.collectAsStateWithLifecycle()
    val uiFontSizePx by prefs.uiFontSizePx.collectAsStateWithLifecycle()
    val fontOverride by prefs.fontOverride.collectAsStateWithLifecycle()
    val language by prefs.language.collectAsStateWithLifecycle()
    val engineState by model.engine.state.collectAsStateWithLifecycle()
    val lightCodeTheme by prefs.lightCodeTheme.collectAsStateWithLifecycle()
    val darkCodeTheme by prefs.darkCodeTheme.collectAsStateWithLifecycle()
    val wrapCodeLines by prefs.wrapCodeLines.collectAsStateWithLifecycle()
    val codeFontSizePx by prefs.codeFontSizePx.collectAsStateWithLifecycle()

    SettingsSectionFrame(model, Zh.SETTINGS_APPEARANCE_TITLE) {
        SectionTitle(Zh.SETTINGS_APPEARANCE_INTERFACE_TITLE, Zh.SETTINGS_APPEARANCE_INTERFACE_DESCRIPTION)
        SettingsCard {
            SettingsRow(Zh.SETTINGS_THEME_MODE, description = Zh.SETTINGS_THEME_MODE_DESCRIPTION, wide = true) {
                ZSelect(
                    value = theme.key,
                    options = listOf(
                        ThemeMode.System.key to Zh.SETTINGS_THEME_MODE_SYSTEM,
                        ThemeMode.Dark.key to Zh.SETTINGS_THEME_MODE_ZAI_DARK,
                        ThemeMode.Light.key to Zh.SETTINGS_THEME_MODE_ZAI_LIGHT,
                    ),
                    onSelect = { key -> prefs.setTheme(ThemeMode.fromKey(key)) },
                    modifier = Modifier.fillMaxWidth(),
                    icon = { key -> if (key == ThemeMode.System.key) ZIcons.Monitor else if (key == ThemeMode.Dark.key) ZIcons.Moon else ZIcons.Sun },
                )
            }
            // 美术风格（1.7.6，安卓自有；用户定的位置：界面主题下面、界面字号上面）：时尚涂鸦（默认）或国风简约。
            // 改风格只写 zcode-ui-art-style，不动显式选过的字体；没选过字体的人实际字体跟着风格默认。
            SettingsRow(StringsSettings.APPEARANCE_ART_STYLE, description = StringsSettings.APPEARANCE_ART_STYLE_DESCRIPTION, wide = true) {
                ZSelect(
                    value = artStyle.key,
                    options = listOf(
                        ArtStyle.Doodle.key to StringsSettings.APPEARANCE_ART_STYLE_DOODLE,
                        ArtStyle.Guofeng.key to StringsSettings.APPEARANCE_ART_STYLE_GUOFENG,
                    ),
                    onSelect = { key -> prefs.setArtStyle(ArtStyle.fromKey(key)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            SettingsRow(Zh.SETTINGS_UI_FONT_SIZE, description = Zh.SETTINGS_UI_FONT_SIZE_DESCRIPTION) {
                FontSizeInput(uiFontSizePx) { prefs.setUiFontSizePx(it) }
            }
            // 界面字体（安卓自有的设置，上游没有；1.7.6 加新国风体）：涂鸦体 / 跟随系统 / 新国风体，只有三项，
            // 没有第四项「跟随风格」。当前值显示显式选择，没选过就显示当前风格的默认字体；选了就存成显式覆盖，切风格不改它。
            SettingsRow(Texts.SETTINGS_UI_FONT, description = Texts.SETTINGS_UI_FONT_DESCRIPTION, wide = true) {
                ZSelect(
                    value = (fontOverride ?: artStyle.defaultFont).key,
                    options = listOf(
                        FontMode.Doodle.key to Texts.SETTINGS_UI_FONT_DOODLE,
                        FontMode.System.key to Texts.SETTINGS_UI_FONT_SYSTEM,
                        FontMode.Guofeng.key to Texts.SETTINGS_UI_FONT_GUOFENG,
                    ),
                    onSelect = { key ->
                        // 点一下当前显示的默认字体不算显式覆盖；否则只是打开菜单再点原项，也会永久失去风格默认联动。
                        if (key != (fontOverride ?: artStyle.defaultFont).key) {
                            FontMode.overrideFromKey(key)?.let(prefs::setFont)
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            // 界面语言（安卓自有的设置，上游没有切换项；放「外观」里是用户定的）。选项用各语言自己的写法，
            // 不随界面语言翻译；选完存下并立即生效。引擎那边回给设置页的文案（CLI、无线调试的提示）只在引擎启动时读一次语言，
            // 所以那一部分要重启引擎才换得过来：引擎在跑就先问一句（重启会中断正在跑的任务），和「文件访问范围」那几项一个做法。
            // 这一行自己的四句（下面的提示和确认框）在 Texts 里（LOCALE_*）。
            var restartEngineForLanguage by remember { mutableStateOf(false) }
            SettingsRow(Zh.SETTINGS_LOCALE, description = Zh.SETTINGS_LOCALE_DESCRIPTION + "\n" + Texts.LOCALE_ENGINE_HINT, wide = true) {
                ZSelect(
                    value = language.tag,
                    options = AppLanguage.entries.map { it.tag to it.nativeName },
                    onSelect = { key ->
                        val next = AppLanguage.fromTag(key)
                        if (next != language) {
                            // 偏好先存下，界面立刻跟着变；引擎那边另说（下面问一句）。没在跑就不用问，下次启动自然按新语言来。
                            prefs.setLanguage(next)
                            if (engineState !is EngineState.Down) restartEngineForLanguage = true
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (restartEngineForLanguage) {
                ConfirmDialog(
                    title = Texts.LOCALE_RESTART_TITLE,
                    description = Texts.LOCALE_RESTART_DESC,
                    onDismiss = { restartEngineForLanguage = false },
                    confirmLabel = Texts.LOCALE_RESTART_CONFIRM,
                    // 和「断开连接」同一条路（EngineController.restart）：先停、等旧进程退干净再拉起，新进程按新语言取文案。
                    onConfirm = { model.restartEngine() },
                )
            }
        }

        SectionTitle(Zh.SETTINGS_APPEARANCE_CODE_TITLE, Zh.SETTINGS_APPEARANCE_CODE_DESCRIPTION)
        SettingsCard {
            SettingsRow(Zh.SETTINGS_LIGHT_THEME, description = Zh.SETTINGS_LIGHT_THEME_DESCRIPTION, wide = true) {
                ZSelect(lightCodeTheme, CODE_THEMES, onSelect = prefs::setLightCodeTheme, modifier = Modifier.fillMaxWidth())
            }
            SettingsRow(Zh.SETTINGS_DARK_THEME, description = Zh.SETTINGS_DARK_THEME_DESCRIPTION, wide = true) {
                ZSelect(darkCodeTheme, CODE_THEMES, onSelect = prefs::setDarkCodeTheme, modifier = Modifier.fillMaxWidth())
            }
            SettingsRow(Zh.SETTINGS_WRAP_LONG_LINES, description = Zh.SETTINGS_WRAP_LONG_LINES_DESCRIPTION) {
                ZSwitch(checked = wrapCodeLines, onCheckedChange = prefs::setWrapCodeLines)
            }
            SettingsRow(Zh.SETTINGS_FONT_SIZE, description = Zh.SETTINGS_FONT_SIZE_DESCRIPTION) {
                FontSizeInput(codeFontSizePx) { prefs.setCodeFontSizePx(it) }
            }
        }

        // 这一块的标题比上面两块小一号（上游如此）。两张卡在窄屏上上下排。
        SectionTitle(Zh.SETTINGS_PREVIEW_SECTION_TITLE, Zh.SETTINGS_PREVIEW_DESCRIPTION, small = true)
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            CodePreviewCard(dark = false, title = Zh.SETTINGS_PREVIEW_LIGHT, themeId = lightCodeTheme, active = theme != ThemeMode.Dark)
            CodePreviewCard(dark = true, title = Zh.SETTINGS_PREVIEW_DARK, themeId = darkCodeTheme, active = theme == ThemeMode.Dark)
        }
    }
}

/** 区块的标题和一句说明（上游：标题 16 号半粗，说明 14 号浅色、行高 24）。 */
@Composable
private fun SectionTitle(title: String, description: String, small: Boolean = false) {
    val colors = ZCodeTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = if (small) ZCodeType.uiBaseSemiBold else ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        Text(description, style = ZCodeType.uiBase.copy(lineHeight = 24.sp), color = colors.foregroundSubtle)
    }
}

/**
 * 字号输入框（上游 FontSizeInput）：112 宽、数字靠右、后面跟一个「px」。输入时只改草稿，失去焦点（或按键盘上的完成键）
 * 才生效；不是数字就退回原来的值，超出范围的夹到范围内。
 */
@Composable
private fun FontSizeInput(value: Int, onCommit: (Int) -> Unit) {
    var draft by remember(value) { mutableStateOf(value.toString()) }
    val keyboard = LocalFocusManager.current
    fun commit() {
        val next = draft.trim().toIntOrNull()?.coerceIn(MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX) ?: value
        draft = next.toString()
        if (next != value) onCommit(next)
    }
    // 照上游：数字靠右，右边留 32 给「px」，「px」贴着右缘往里 8。
    Box(Modifier.width(112.dp)) {
        ZTextField(
            value = draft,
            onValueChange = { text -> if (text.length <= 2 && text.all(Char::isDigit)) draft = text },
            modifier = Modifier.fillMaxWidth().onFocusChanged { if (!it.isFocused) commit() },
            numeric = true,
            align = TextAlign.End,
            endPadding = 32.dp,
            onSearch = { keyboard.clearFocus() },
        )
        Text("px", style = ZCodeType.uiLg, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.align(Alignment.CenterEnd).padding(end = 8.dp))
    }
}
