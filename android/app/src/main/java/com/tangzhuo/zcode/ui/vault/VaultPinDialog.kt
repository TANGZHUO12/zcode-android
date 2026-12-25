package com.tangzhuo.zcode.ui.vault

import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.VaultPromptRequest
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import kotlinx.coroutines.delay
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.ArtSurfaceState
import com.tangzhuo.zcode.ui.theme.artSurface

/**
 * 6 位数字密码输入的状态（不碰 Compose，单测能直接跑）：只收 0–9、最长 6 位；界面只通过这个对象追加 / 退格，
 * 没有任何文本输入框，所以不经过系统输入法、也不能粘贴。
 */
class VaultPinInput(private val maxLength: Int = PIN_LENGTH) {
    var digits: String = ""
        private set

    val isComplete: Boolean get() = digits.length == maxLength

    fun appendDigit(digit: Char): Boolean {
        if (digit !in '0'..'9') return false
        if (digits.length >= maxLength) return false
        digits += digit
        return true
    }

    fun backspace(): Boolean {
        if (digits.isEmpty()) return false
        digits = digits.dropLast(1)
        return true
    }

    fun clear() {
        digits = ""
    }

    companion object {
        const val PIN_LENGTH = 6
    }
}

sealed interface VaultPinSetupResult {
    /** 第一遍收下了，该输第二遍。 */
    data object Next : VaultPinSetupResult

    /** 两遍一致。 */
    data class Complete(val pin: String) : VaultPinSetupResult

    /** 两遍不一致，已经清掉第一遍，请从头输。 */
    data object Mismatch : VaultPinSetupResult

    data object Invalid : VaultPinSetupResult
}

/** 开启时「输两遍 6 位数字密码」的状态机。 */
class VaultPinSetupState {
    private var first: String? = null

    val isRepeat: Boolean get() = first != null

    fun submit(pin: String): VaultPinSetupResult {
        if (pin.length != VaultPinInput.PIN_LENGTH || pin.any { it !in '0'..'9' }) return VaultPinSetupResult.Invalid
        val saved = first
        if (saved == null) {
            first = pin
            return VaultPinSetupResult.Next
        }
        if (saved == pin) return VaultPinSetupResult.Complete(pin)
        first = null
        return VaultPinSetupResult.Mismatch
    }

    fun reset() {
        first = null
    }
}

/** 模型请求的输入窗文案（只有操作和名字；绝不含密码）。 */
fun vaultPromptMessage(request: VaultPromptRequest): String = when (request.op) {
    "save" -> StringsSettings.VAULT_PROMPT_SAVE.replace("{name}", request.name)
    "delete" -> StringsSettings.VAULT_PROMPT_DELETE.replace("{name}", request.name)
    else -> StringsSettings.VAULT_PROMPT_LIST
}

/**
 * 密码箱密码输入窗（1.7.4，用户 2026-12-19 定）：
 *  - App 自己的原生 Dialog 窗口；这里没有文本输入框，**自带 0–9 数字键盘**，不触发 / 不走系统输入法；
 *  - 输入只显示成圆点；窗口加 FLAG_SECURE（禁止截屏 / 录屏）、隐藏软键盘；不提供复制粘贴；
 *  - 密码只留在界面进程的回调参数里，不写文件、不进日志、不发给引擎；模型没有办法往里输任何东西。
 */
@Composable
fun VaultPinEntryDialog(
    title: String,
    message: String,
    modifier: Modifier = Modifier,
    error: String? = null,
    busy: Boolean = false,
    confirmLabel: String = Zh.COMMON_CONFIRM,
    lockedUntilMs: Long = 0L,
    onConfirm: (String) -> Unit,
    onCancel: () -> Unit,
) {
    val input = remember { VaultPinInput() }
    // 界面要跟着输入重绘：VaultPinInput 自己只是普通对象（单测直接跑它），改了它不会触发 Compose 重绘——
    // 所以这里另存一份可观察的 digits，每次按键 / 退格后同步过来（1.7.4 诊断包上「按数字没反应」就是漏了这一份）。
    var digits by remember { mutableStateOf("") }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(lockedUntilMs) {
        now = System.currentTimeMillis()
        while (now < lockedUntilMs) {
            delay(500)
            now = System.currentTimeMillis()
        }
    }
    val remainingSeconds = if (lockedUntilMs > now) ((lockedUntilMs - now + 999) / 1000) else 0L
    val locked = remainingSeconds > 0
    val enabled = !busy && !locked
    val shownError = when {
        locked -> StringsSettings.VAULT_LOCKED_OUT.replace("{seconds}", remainingSeconds.toString())
        else -> error
    }
    SecureVaultDialog(onDismissRequest = { if (!busy) onCancel() }) {
        Column(
            modifier.widthIn(max = 360.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // 说明与错误提示自己滚动；数字键盘和「取消 / 确认」固定留在弹窗里，
            // 小屏或长错误文本时也不会把按钮挤出窗口。
            Column(
                Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(title, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
                Text(message, style = ZCodeType.uiBase.copy(lineHeight = 22.sp), color = ZCodeTheme.colors.foregroundSubtle)
                PinDots(count = digits.length)
                if (!shownError.isNullOrEmpty()) {
                    Text(shownError, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (row in KEY_ROWS) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (key in row) {
                            PinKey(
                                label = key,
                                modifier = Modifier.weight(1f),
                                enabled = enabled,
                                onClick = { if (input.appendDigit(key[0])) digits = input.digits },
                            )
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ZButton(
                        Zh.COMMON_CANCEL,
                        onClick = onCancel,
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                    )
                    PinKey(
                        label = "0",
                        modifier = Modifier.weight(1f),
                        enabled = enabled,
                        onClick = { if (input.appendDigit('0')) digits = input.digits },
                    )
                    PinKey(
                        label = "⌫",
                        modifier = Modifier.weight(1f),
                        enabled = enabled && digits.isNotEmpty(),
                        description = StringsSettings.VAULT_PIN_BACKSPACE,
                        onClick = { if (input.backspace()) digits = input.digits },
                    )
                }
                ZButton(
                    confirmLabel,
                    primary = true,
                    large = true,
                    loading = busy,
                    enabled = enabled && digits.length == VaultPinInput.PIN_LENGTH,
                    onClick = {
                        val pin = digits
                        digits = ""
                        input.clear()
                        onConfirm(pin)
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/** 开启密码箱：输两遍 6 位数字密码，一致才回调。 */
@Composable
fun VaultPinSetupDialog(
    busy: Boolean,
    error: String?,
    onSubmit: (String) -> Unit,
    onCancel: () -> Unit,
) {
    val state = remember { VaultPinSetupState() }
    var stage by remember { mutableStateOf(0) }
    var mismatch by remember { mutableStateOf(false) }
    VaultPinEntryDialog(
        title = StringsSettings.VAULT_SETUP_TITLE,
        message = if (stage == 0) StringsSettings.VAULT_SETUP_FIRST else StringsSettings.VAULT_SETUP_SECOND,
        error = when {
            mismatch -> StringsSettings.VAULT_SETUP_MISMATCH
            else -> error
        },
        busy = busy,
        onConfirm = { pin ->
            when (val result = state.submit(pin)) {
                VaultPinSetupResult.Next -> {
                    mismatch = false
                    stage = 1
                }
                is VaultPinSetupResult.Complete -> {
                    mismatch = false
                    onSubmit(result.pin)
                }
                VaultPinSetupResult.Mismatch -> {
                    mismatch = true
                    stage = 0
                }
                VaultPinSetupResult.Invalid -> {
                    mismatch = true
                    stage = 0
                }
            }
        },
        onCancel = {
            state.reset()
            onCancel()
        },
    )
}

/**
 * 模型经桥发来请求时，在界面进程里弹出输入窗（不管用户停在哪一页；AppModel 会把界面切到「设置 → 密码箱」）。
 * 弹窗只有一个确认 / 取消结果，密码不离开界面进程。
 */
@Composable
fun VaultPinDialogHost(model: AppModel) {
    val prompt by model.vaultPrompt.collectAsStateWithLifecycle()
    val request = prompt ?: return
    val lockedUntil by model.vaultLockedUntilMs.collectAsStateWithLifecycle()
    val message = vaultPromptMessage(request.request) + "\n" + StringsSettings.VAULT_PROMPT_PRIVACY
    VaultPinEntryDialog(
        title = StringsSettings.VAULT_ENTER_PIN_TITLE,
        message = message,
        lockedUntilMs = lockedUntil,
        onConfirm = { pin -> model.answerVaultPrompt(com.tangzhuo.zcode.data.VaultPinOutcome.Entered(pin)) },
        onCancel = { model.answerVaultPrompt(com.tangzhuo.zcode.data.VaultPinOutcome.Cancelled) },
    )
}

@Composable
private fun SecureVaultDialog(onDismissRequest: () -> Unit, content: @Composable () -> Unit) {
    Dialog(
        onDismissRequest = onDismissRequest,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnClickOutside = false,
        ),
    ) {
        val view = LocalView.current
        val window = (view.parent as? DialogWindowProvider)?.window
        SideEffect {
            // 禁止截屏 / 录屏；输入窗没有文本框，也不会弹系统输入法。
            window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        }
        val shape = rememberSketchShape(16.dp, seed = 9, wobble = 1.0.dp)
        val doodle = DoodleTheme.colors
        Column(
            Modifier
                .padding(horizontal = 24.dp)
                .artSurface(
                    surface = ArtSurface.Dialog,
                    shape = shape,
                    fill = ZCodeTheme.colors.card,
                    border = doodle.ink,
                    borderWidth = 1.4.dp,
                    echo = doodle.inkEcho,
                    state = ArtSurfaceState(titled = false),
                )
                .padding(20.dp),
        ) {
            content()
        }
    }
}

@Composable
private fun PinDots(count: Int) {
    val material = MaterialTheme.colorScheme
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        for (index in 0 until VaultPinInput.PIN_LENGTH) {
            val filled = index < count
            val shape = CircleShape
            Box(
                Modifier
                    .size(14.dp)
                    .clip(shape)
                    .background(if (filled) material.onSurface else Color.Transparent)
                    .then(if (filled) Modifier else Modifier.border(1.5.dp, material.outline, shape)),
            )
        }
    }
}

@Composable
private fun PinKey(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    description: String? = null,
) {
    val shape = rememberSketchShape(12.dp, seed = 20 + (label.firstOrNull()?.code ?: 0), wobble = 0.6.dp)
    val material = MaterialTheme.colorScheme
    Box(
        modifier
            .height(48.dp)
            .artSurface(
                surface = ArtSurface.ButtonSecondary,
                shape = shape,
                fill = ZCodeTheme.colors.surface,
                border = DoodleTheme.colors.inkSoft,
                borderWidth = 1.1.dp,
                state = ArtSurfaceState(enabled = enabled),
            )
            .zClickable(enabled = enabled, shape = shape, onClick = onClick)
            .semantics { this.contentDescription = description ?: label }
            .padding(vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            style = ZCodeType.uiLg,
            color = if (enabled) material.onSurface else material.onSurface.copy(alpha = 0.4f),
            textAlign = TextAlign.Center,
        )
    }
}

private val KEY_ROWS = listOf(
    listOf("1", "2", "3"),
    listOf("4", "5", "6"),
    listOf("7", "8", "9"),
)
