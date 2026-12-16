package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.TerminalCheck
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch

/**
 * 设置里的「终端」（1.5.8，用户 2026-12-08 定：「在设置里面，在钩子后面加一个终端的设置项，最好是能自查本机能否打开终端，
 * 如果不行的话就无法打开这个开关，如果可以的话，用户可以自行打开，但默认是关闭」）。
 *
 * 进页面先自查：真的让引擎开一个伪终端、跑一条命令。不行的话（或者引擎没起来）开关是灰的，并写明原因；
 * 行的话开关可点，但默认关。开了之后项目页才有第四个标签。字体、字号照「外观」页里界面字号那几行的写法。
 */
@Composable
fun TerminalSection(model: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val engineState by model.engine.state.collectAsStateWithLifecycle()
    val ready = engineState as? EngineState.Ready
    val enabled by model.terminalEnabled.collectAsStateWithLifecycle()
    var check by remember { mutableStateOf<TerminalCheck>(TerminalCheck.Checking) }
    var font by remember { mutableStateOf(EnginePrefs.terminalFont(context)) }
    var fontSize by remember { mutableStateOf(EnginePrefs.terminalFontSize(context)) }
    var checkedPort by remember { mutableStateOf(-1) }

    // 引擎就绪了（或者重启换了端口）就重新自查一次：换开关要重启引擎，重启完得知道还能不能用。
    // 切了界面语言也算一次：自查结果里「不能用」的原因是界面上画出来的文案，要按新语言再取一遍——引擎没起来只是换个说法，
    // 不用真去探；上次是能用的也不用再探（那一行不带原因）；只有上次探出来不能用的才重新探一次。
    LaunchedEffect(ready?.terminalPort, AppLanguage.current) {
        val current = ready
        if (current == null || current.terminalPort <= 0) {
            check = TerminalCheck.Unavailable(Texts.TERMINAL_CHECK_ENGINE_DOWN)
            return@LaunchedEffect
        }
        if (checkedPort == current.terminalPort && check is TerminalCheck.Ok) return@LaunchedEffect
        check = TerminalCheck.Checking
        check = model.probeTerminal(current)
        checkedPort = current.terminalPort
    }

    SettingsSectionFrame(model, Texts.SETTINGS_TERMINAL_TITLE, description = Texts.TERMINAL_INTRO, needsSettings = false) {
        SettingsCard {
            SettingsRow(Texts.TERMINAL_ENABLE, description = Texts.TERMINAL_ENABLE_DESC) {
                val ok = check is TerminalCheck.Ok
                Column(horizontalAlignment = Alignment.End) {
                    ZSwitch(checked = enabled && ok, enabled = ok, onCheckedChange = { wanted -> if (wanted) scope.launch { model.setTerminalEnabled(true) } else model.setTerminalEnabled(false) })
                    Text(
                        when (val state = check) {
                            TerminalCheck.Checking -> Texts.TERMINAL_CHECKING
                            is TerminalCheck.Ok -> Texts.TERMINAL_CHECK_OK
                            is TerminalCheck.Unavailable -> state.reason
                        },
                        style = ZCodeType.uiXs,
                        color = ZCodeTheme.colors.foregroundSubtle,
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(180.dp),
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(Texts.TERMINAL_APPEARANCE_TITLE, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
            Text(Texts.TERMINAL_APPEARANCE_DESC, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        }
        SettingsCard {
            // 终端字体：对应上游的 terminalFontFamily（输入框，空着就是用系统的等宽字体）。
            SettingsRow(Texts.TERMINAL_FONT, description = Texts.TERMINAL_FONT_DESC, wide = true) {
                var draft by remember(font) { mutableStateOf(font) }
                val keyboard = LocalFocusManager.current
                ZTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    modifier = Modifier.fillMaxWidth().onFocusChanged {
                        if (!it.isFocused && draft.trim() != font) {
                            font = draft.trim()
                            EnginePrefs.setTerminalFont(context, font)
                        }
                    },
                    placeholder = Texts.TERMINAL_FONT_PLACEHOLDER,
                    singleLine = true,
                    onSearch = { keyboard.clearFocus() },
                )
            }
            // 字号：照「外观」页里界面字号那几行的写法（数字靠右、失焦生效、超范围夹回去），范围是终端自己的（10–32）。
            SettingsRow(Texts.TERMINAL_FONT_SIZE, description = Texts.TERMINAL_FONT_SIZE_DESC) {
                var draft by remember(fontSize) { mutableStateOf(fontSize.toString()) }
                val keyboard = LocalFocusManager.current
                fun commit() {
                    val next = draft.trim().toIntOrNull()
                        ?.coerceIn(EnginePrefs.MIN_TERMINAL_FONT_SIZE_PX, EnginePrefs.MAX_TERMINAL_FONT_SIZE_PX)
                        ?: EnginePrefs.DEFAULT_TERMINAL_FONT_SIZE_PX
                    draft = next.toString()
                    if (next != fontSize) {
                        fontSize = next
                        EnginePrefs.setTerminalFontSize(context, next)
                    }
                }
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
        }

        if (check is TerminalCheck.Unavailable) {
            InlineNoticeBar(Texts.TERMINAL_UNAVAILABLE_HINT, NoticeTone.Warning)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Texts.TERMINAL_RECHECK, enabled = check !is TerminalCheck.Checking && ready != null && ready.terminalPort > 0, onClick = {
                scope.launch {
                    val current = ready ?: return@launch
                    check = TerminalCheck.Checking
                    check = model.probeTerminal(current)
                }
            })
        }
        Text(Texts.TERMINAL_LIMITS, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
    }
}
