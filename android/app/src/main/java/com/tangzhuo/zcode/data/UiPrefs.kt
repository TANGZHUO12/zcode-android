package com.tangzhuo.zcode.data

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 界面字体（安卓自有的设置，上游没有；用户 2026-12-08 提的「增加一个跟随系统」，1.7.6 加新国风体）：
 * 涂鸦体（时尚涂鸦的默认）、跟随系统（水彩极简的默认）、新国风体（独立字体，保留，不属于某套皮肤）。
 * `zcode-ui-font` 里存的是用户的**显式选择**；键不存在或值认不出都算没选过，实际字体由美术风格的默认字体决定。
 */
enum class FontMode(val key: String) {
    Doodle("doodle"), System("system"), Guofeng("guofeng");

    companion object {
        /**
         * 读 `zcode-ui-font`：只有明确存过的这三种才算显式选择；键不存在（null）或认不出的坏值都返回 null（没有覆盖）。
         * 不能沿用「认不出回落 Doodle」的旧解析——那会把所有没选过字体的老用户都当成显式涂鸦体，切风格时字体就不跟着换了。
         */
        fun overrideFromKey(key: String?): FontMode? = entries.firstOrNull { it.key == key }
    }
}

/**
 * 美术风格：1.7.7 起主线只保留时尚涂鸦（默认）和水彩极简两套皮肤。国风简约皮肤退役，
 * 但「新国风体」作为独立字体保留（见 [FontMode.Guofeng]）。
 *
 * 每种风格带一个默认字体（[defaultFont]）：涂鸦默认涂鸦体，水彩默认跟随系统字体（不新增字体键）。
 * 用户在「界面字体」里显式选过（`fontOverride != null`，哪怕正好等于默认项）就用用户的，没选过才跟风格默认。
 *
 * 持久化键：`doodle` / `watercolor`。历史键 `ukiyoe` 和异常写入的 `guofeng` 在 [fromKey] 读取时非破坏地回落到 [Doodle]：
 * 只返回解析结果，**绝不重写或清空用户 SharedPreferences**，也不动 `zcode-ui-font`。
 */
enum class ArtStyle(val key: String, val defaultFont: FontMode) {
    Doodle("doodle", FontMode.Doodle),
    /** 水彩极简：默认跟随系统字体（[FontMode.System]，不新增字体键）。 */
    Watercolor("watercolor", FontMode.System);

    companion object {
        /** 已退役的国风简约皮肤存储键：仅用于读取回退兼容，不再是可选风格。 */
        const val LEGACY_UKIYOE_KEY = "ukiyoe"

        /** 异常版本可能写入的小写风格名：同样按退役风格处理，回退涂鸦。 */
        const val LEGACY_GUOFENG_NAME_KEY = "guofeng"

        /** 读 `zcode-ui-art-style`：老用户没有这个键、存过退役的 `ukiyoe`/`guofeng`、或者值认不出，都回退时尚涂鸦。 */
        fun fromKey(key: String?): ArtStyle = entries.firstOrNull { it.key == key } ?: Doodle
    }
}

/**
 * 美术风格和界面字体的纯解析模型（不依赖 Android；[UiPrefs] 的读写也走这里的规则，纯 JVM 测试直接测它）。
 * 两套风格（时尚涂鸦 / 水彩极简）共用同一套规则：风格换不换字体键、字体键换不换风格键。
 *
 * - [artStyle]：存下来的风格，退役键或认不出的值回落 [ArtStyle.Doodle]；
 * - [fontOverride]：用户显式选过的字体（含显式选择的「跟随系统」），键不存在或值认不出是 null；
 * - [effectiveFont]：显式覆盖 ?: 风格的默认字体（不持久化算好的结果，每次启动现算）。
 *
 * 两个偏好各存各的键：换风格不写字体键（用户显式选过的字体不被切风格覆盖），换字体也不写风格键。
 */
data class ArtStylePreference(
    val artStyle: ArtStyle,
    val fontOverride: FontMode?,
) {
    val effectiveFont: FontMode get() = fontOverride ?: artStyle.defaultFont

    /** 换美术风格：只改风格，字体覆盖原样保留。 */
    fun withArtStyle(style: ArtStyle): ArtStylePreference = copy(artStyle = style)

    /** 换字体：只改字体覆盖，美术风格不动。 */
    fun withFont(font: FontMode): ArtStylePreference = copy(fontOverride = font)

    /** 在菜单里选中某一项后的模型：只要是合法字体键就形成显式覆盖，即使点的是当前显示的默认项。 */
    fun withMenuFontSelection(key: String): ArtStylePreference =
        fontFromMenuKey(key)?.let(::withFont) ?: this

    companion object {
        /** 偏好键名（[UiPrefs] 读写用，测试也按这两个键核对）。 */
        const val KEY_ART_STYLE = "zcode-ui-art-style"
        const val KEY_UI_FONT = "zcode-ui-font"

        /** 从两个键的原值解析（键不存在传 null）。纯函数，不写回存储。 */
        fun fromKeys(artStyleKey: String?, fontKey: String?): ArtStylePreference =
            ArtStylePreference(ArtStyle.fromKey(artStyleKey), FontMode.overrideFromKey(fontKey))

        /**
         * 字体菜单点选解析：点任何有效项都返回对应的 [FontMode]（形成显式覆盖），包括当前正在显示的默认项。
         * 不能在 UI 里写「key != 当前有效字体才保存」——否则水彩下点「跟随系统」不会落字体键，之后切回涂鸦会突然变涂鸦体。
         */
        fun fontFromMenuKey(key: String?): FontMode? = FontMode.overrideFromKey(key)

        /** 换风格时要写的唯一一个键值：只有风格键，绝不带字体键。 */
        fun artStyleWrite(style: ArtStyle): Pair<String, String> = KEY_ART_STYLE to style.key

        /** 换字体时要写的唯一一个键值：只有字体键，绝不带风格键。 */
        fun fontWrite(font: FontMode): Pair<String, String> = KEY_UI_FONT to font.key
    }
}

/** 界面主题（上游存在本地的 `zcode-theme`：system / zai-dark / zai-light）。 */
enum class ThemeMode(val key: String) {
    System("system"), Dark("zai-dark"), Light("zai-light");

    companion object {
        fun fromKey(key: String?): ThemeMode = entries.firstOrNull { it.key == key } ?: System
    }
}

/**
 * 代码主题的选项，先后和名字照上游 `lib/codePreviewPreferences.ts` 的 `CODE_PREVIEW_THEME_OPTIONS`
 * （名字是主题的英文品牌名，上游也不翻译）。值是 shiki 的主题 ID。
 */
val CODE_THEMES: List<Pair<String, String>> = listOf(
    "github-light" to "GitHub Light",
    "github-dark" to "GitHub Dark",
    "vitesse-light" to "Vitesse Light",
    "vitesse-dark" to "Vitesse Dark",
    "min-light" to "Minimal Light",
    "min-dark" to "Minimal Dark",
    "github-light-high-contrast" to "GitHub HC Light",
    "github-dark-high-contrast" to "GitHub HC Dark",
    "catppuccin-latte" to "Catppuccin Latte",
    "catppuccin-mocha" to "Catppuccin Mocha",
)

/** 界面字号和代码字号的可选范围（上游 MIN_UI_FONT_SIZE_PX / MAX_UI_FONT_SIZE_PX）。 */
const val MIN_FONT_SIZE_PX = 12
const val MAX_FONT_SIZE_PX = 20

/**
 * 整套界面的文字是按 14 号写的（上游 `--ui-font-size` 的默认值，各档字号都是它加减出来的）。
 * 界面字号的缩放 = 界面字号 ÷ 这个值，和默认值是多少无关。
 */
const val BASE_UI_FONT_SIZE_PX = 14

/**
 * 只属于这台设备的界面偏好——上游存在浏览器 localStorage 里的那些：界面主题、美术风格、界面字体、界面字号、
 * 代码主题和显示方式、任务通知。它们只决定界面上怎么显示、要不要发通知，不参与服务端的行为，所以和服务端的设置（[SettingsStore]）分开存。
 * 每一项都是改完即存、立刻生效。
 */
class UiPrefs(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("zcode-ui", Context.MODE_PRIVATE)

    private val _theme = MutableStateFlow(ThemeMode.fromKey(prefs.getString(KEY_THEME, null)))
    val theme: StateFlow<ThemeMode> = _theme.asStateFlow()

    // 美术风格和界面字体一起解析：字体键没存过（老用户）是 null，实际字体由风格的默认字体决定；
    // 显式选过（旧版的 doodle / system 也算）就保留覆盖，切风格不改它。
    private val initialStylePreference = ArtStylePreference.fromKeys(
        prefs.getString(ArtStylePreference.KEY_ART_STYLE, null),
        prefs.getString(ArtStylePreference.KEY_UI_FONT, null),
    )

    private val _artStyle = MutableStateFlow(initialStylePreference.artStyle)
    val artStyle: StateFlow<ArtStyle> = _artStyle.asStateFlow()

    private val _fontOverride = MutableStateFlow(initialStylePreference.fontOverride)
    val fontOverride: StateFlow<FontMode?> = _fontOverride.asStateFlow()

    // 界面语言（安卓自有的设置，上游没有切换项）：存的是 tag（zh-CN / en-US），认不出的回落默认中文。
    // 读出来同时恢复进全局语言状态（AppLanguage.current）：语言是全 App 的唯一事实源，Compose 组合和
    // notify/、各 *Logic.kt 这些非组合代码读的是同一份。UiPrefs 在 AppModel 构造时创建，先于首帧组合，
    // 界面一上来就是存好的语言。
    private val _language = MutableStateFlow(AppLanguage.fromTag(prefs.getString(KEY_UI_LANGUAGE, null)))
    val language: StateFlow<AppLanguage> = _language.asStateFlow()

    init {
        AppLanguage.current = _language.value
    }

    private val _uiFontSizePx = MutableStateFlow(readFontSize(KEY_UI_FONT_SIZE, DEFAULT_UI_FONT_SIZE_PX))
    val uiFontSizePx: StateFlow<Int> = _uiFontSizePx.asStateFlow()

    private val _lightCodeTheme = MutableStateFlow(readCodeTheme(KEY_LIGHT_CODE_THEME, DEFAULT_LIGHT_CODE_THEME))
    val lightCodeTheme: StateFlow<String> = _lightCodeTheme.asStateFlow()

    private val _darkCodeTheme = MutableStateFlow(readCodeTheme(KEY_DARK_CODE_THEME, DEFAULT_DARK_CODE_THEME))
    val darkCodeTheme: StateFlow<String> = _darkCodeTheme.asStateFlow()

    private val _wrapCodeLines = MutableStateFlow(prefs.getBoolean(KEY_CODE_WRAP, false))
    val wrapCodeLines: StateFlow<Boolean> = _wrapCodeLines.asStateFlow()

    private val _codeFontSizePx = MutableStateFlow(readFontSize(KEY_CODE_FONT_SIZE, DEFAULT_CODE_FONT_SIZE_PX))
    val codeFontSizePx: StateFlow<Int> = _codeFontSizePx.asStateFlow()

    private val _taskNotifications = MutableStateFlow(prefs.getBoolean(KEY_TASK_NOTIFICATIONS, true))
    val taskNotifications: StateFlow<Boolean> = _taskNotifications.asStateFlow()

    private val _notificationSound = MutableStateFlow(prefs.getBoolean(KEY_NOTIFICATION_SOUND, true))
    val notificationSound: StateFlow<Boolean> = _notificationSound.asStateFlow()

    fun setTheme(mode: ThemeMode) {
        _theme.value = mode
        prefs.edit().putString(KEY_THEME, mode.key).apply()
    }

    /**
     * 换美术风格：只写 `zcode-ui-art-style`，绝不写字体键——用户显式选过的字体不能被切风格冲掉；
     * 没选过字体的（fontOverride = null）下次解析自然跟随新风格的默认字体。
     */
    fun setArtStyle(style: ArtStyle) {
        _artStyle.value = style
        val (key, value) = ArtStylePreference.artStyleWrite(style)
        prefs.edit().putString(key, value).apply()
    }

    /** 换界面字体：只写 `zcode-ui-font`，不动美术风格。 */
    fun setFont(mode: FontMode) {
        _fontOverride.value = mode
        val (key, value) = ArtStylePreference.fontWrite(mode)
        prefs.edit().putString(key, value).apply()
    }

    /** 界面语言：先改内存里的值（全局语言状态，界面立刻跟着变），再落到本地。 */
    fun setLanguage(language: AppLanguage) {
        _language.value = language
        AppLanguage.current = language
        prefs.edit().putString(KEY_UI_LANGUAGE, language.tag).apply()
    }

    /** 界面字号（像素，和上游同单位）。范围外的值会被夹到范围内。 */
    fun setUiFontSizePx(size: Int) = update(KEY_UI_FONT_SIZE, size.coerceIn(MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX), _uiFontSizePx)

    fun setLightCodeTheme(id: String) = update(KEY_LIGHT_CODE_THEME, id, _lightCodeTheme)

    fun setDarkCodeTheme(id: String) = update(KEY_DARK_CODE_THEME, id, _darkCodeTheme)

    fun setWrapCodeLines(wrap: Boolean) = update(KEY_CODE_WRAP, wrap, _wrapCodeLines)

    fun setCodeFontSizePx(size: Int) = update(KEY_CODE_FONT_SIZE, size.coerceIn(MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX), _codeFontSizePx)

    fun setTaskNotifications(enabled: Boolean) = update(KEY_TASK_NOTIFICATIONS, enabled, _taskNotifications)

    fun setNotificationSound(enabled: Boolean) = update(KEY_NOTIFICATION_SOUND, enabled, _notificationSound)

    /** 先改内存里的值（界面立刻跟着变），再落到本地。界面主题存的是它的键名，所以单独写。 */
    private inline fun <reified T> update(key: String, value: T, flow: MutableStateFlow<T>) {
        flow.value = value
        val editor = prefs.edit()
        when (value) {
            is String -> editor.putString(key, value)
            is Int -> editor.putInt(key, value)
            is Boolean -> editor.putBoolean(key, value)
            else -> error("不支持的类型")
        }
        editor.apply()
    }

    private fun readFontSize(key: String, default: Int) = prefs.getInt(key, default).coerceIn(MIN_FONT_SIZE_PX, MAX_FONT_SIZE_PX)

    /** 存过的主题 ID 要是已经不在清单里了（换了 ZCode 版本），退回默认的那套。 */
    private fun readCodeTheme(key: String, default: String): String =
        prefs.getString(key, default)?.takeIf { id -> CODE_THEMES.any { it.first == id } } ?: default

    companion object {
        // 主题这一项沿用了最早的键名（已经装机的用户选过的不丢）；其余键名照上游 localStorage 里那一份的子字段拆开存。
        // 美术风格和界面字体的两个键名在 ArtStylePreference 里（纯模型和 UiPrefs 共用，测试也按它们核对）。
        private const val KEY_THEME = "theme"
        private const val KEY_UI_LANGUAGE = "zcode-ui-language"
        private const val KEY_UI_FONT_SIZE = "zcode-ui-font-size-px"
        private const val KEY_LIGHT_CODE_THEME = "zcode-code-preview-light-theme"
        private const val KEY_DARK_CODE_THEME = "zcode-code-preview-dark-theme"
        private const val KEY_CODE_WRAP = "zcode-code-preview-wrap-long-lines"
        private const val KEY_CODE_FONT_SIZE = "zcode-code-preview-font-size-px"
        private const val KEY_TASK_NOTIFICATIONS = "zcode-notification-enabled"
        private const val KEY_NOTIFICATION_SOUND = "zcode-notification-sound-enabled"

        // 两项的默认值是用户 2026-12-04 在 P26 上试过定的：12 和 12（上游是 14 和 12）。默认的界面字号下整套文字缩到 6/7。
        const val DEFAULT_UI_FONT_SIZE_PX = 12
        const val DEFAULT_CODE_FONT_SIZE_PX = 12
        const val DEFAULT_LIGHT_CODE_THEME = "github-light"
        const val DEFAULT_DARK_CODE_THEME = "github-dark"
    }
}
