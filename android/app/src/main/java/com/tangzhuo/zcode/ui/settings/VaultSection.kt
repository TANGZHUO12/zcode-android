package com.tangzhuo.zcode.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.VaultBridge
import com.tangzhuo.zcode.data.VaultItemMeta
import com.tangzhuo.zcode.data.VaultPutInput
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.VaultActionResult
import com.tangzhuo.zcode.ui.VaultErrorKind
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import com.tangzhuo.zcode.ui.vault.VaultPinDialogHost
import com.tangzhuo.zcode.ui.vault.VaultPinEntryDialog
import com.tangzhuo.zcode.ui.vault.VaultPinSetupDialog
import kotlinx.coroutines.launch

/** 界面里「新增 / 修改条目」的表单内容。 */
private data class VaultForm(
    val id: String?,
    val name: String,
    val kind: String,
    val username: String,
    val url: String,
    val notes: String,
    val secret: String,
)

/**
 * 设置 → 密码箱（1.7.4，用户 2026-12-19 定）。入口在顶条「权限」右边那一格。
 *
 * 页面：顶部提示（原文「密码箱的防护力有限，重要密码还是不要往里放。」+ 两句实情）→ 开启开关（输两遍 6 位数字密码）
 * → 进页面先输 6 位密码 → 条目列表（名字 / 类别 / 账号；显示、复制、改、删、新增）。
 * 密码箱的密码输入窗是 [VaultPinEntryDialog]（App 自带 0–9 数字键盘、圆点、FLAG_SECURE、不走系统输入法）；
 * 模型经桥发来的请求也在这里由 [VaultPinDialogHost] 弹窗（AppModel 会把界面切到这一页）。
 */
@Composable
fun VaultSection(model: AppModel) {
    val enabled by model.vaultEnabled.collectAsStateWithLifecycle()
    val unlocked by model.vaultUnlocked.collectAsStateWithLifecycle()
    val items by model.vaultItems.collectAsStateWithLifecycle()
    val lockedUntil by model.vaultLockedUntilMs.collectAsStateWithLifecycle()
    val prompt by model.vaultPrompt.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var setupOpen by remember { mutableStateOf(false) }
    var setupBusy by remember { mutableStateOf(false) }
    var setupError by remember { mutableStateOf<String?>(null) }
    var unlockOpen by remember { mutableStateOf(false) }
    var unlocking by remember { mutableStateOf(false) }
    var unlockError by remember { mutableStateOf<String?>(null) }
    var form by remember { mutableStateOf<VaultForm?>(null) }
    var formBusy by remember { mutableStateOf(false) }
    var formError by remember { mutableStateOf<String?>(null) }
    var deleteTarget by remember { mutableStateOf<VaultItemMeta?>(null) }
    var revealed by remember { mutableStateOf<Pair<String, String>?>(null) }

    LaunchedEffect(Unit) {
        model.vaultRefresh()
        // 进页面先输密码（已经开着、还没解锁时自动弹一次；取消之后可以用「解锁」按钮再弹）。
        if (model.vaultEnabled.value && !model.vaultUnlocked.value) {
            unlockError = null
            unlockOpen = true
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            // 离开密码箱页就把设置页里的解锁会话收掉（VMK 清零）；下次进来还要重新输密码。
            model.vaultLock()
        }
    }

    SettingsSectionFrame(model, StringsSettings.VAULT_TITLE, needsSettings = false) {
        VaultNotice()
        if (!enabled) {
            SettingsCard {
                SettingsRow(
                    title = StringsSettings.VAULT_ENABLE_TITLE,
                    description = StringsSettings.VAULT_ENABLE_DESC,
                ) {
                    ZSwitch(checked = false, onCheckedChange = { on ->
                        if (on) {
                            setupError = null
                            setupOpen = true
                        }
                    })
                }
            }
        } else {
            SettingsCard {
                SettingsRow(
                    title = StringsSettings.VAULT_ENABLED,
                    description = if (unlocked) StringsSettings.VAULT_UNLOCKED else StringsSettings.VAULT_LOCKED_DESC,
                ) {
                    if (unlocked) {
                        ZButton(StringsSettings.VAULT_LOCK, onClick = {
                            revealed = null
                            model.vaultLock()
                        })
                    } else {
                        ZButton(StringsSettings.VAULT_UNLOCK, primary = true, onClick = {
                            unlockError = null
                            unlockOpen = true
                        })
                    }
                }
            }
            if (unlocked) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(StringsSettings.VAULT_UNLOCKED, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
                    ZButton(StringsSettings.VAULT_ADD, primary = true, onClick = {
                        formError = null
                        form = VaultForm(id = null, name = "", kind = "", username = "", url = "", notes = "", secret = "")
                    })
                }
                if (items.isEmpty()) {
                    Text(StringsSettings.VAULT_EMPTY, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
                } else {
                    SettingsCard {
                        items.forEach { item ->
                            val showing = revealed?.first == item.id
                            Column(
                                Modifier.fillMaxWidth().background(ZCodeTheme.colors.card).padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(item.name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                                    val meta = listOf(item.kind, item.username).filter { it.isNotBlank() }.joinToString(" · ")
                                    if (meta.isNotEmpty()) {
                                        Text(meta, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                                    }
                                }
                                if (showing) {
                                    Text(revealed?.second.orEmpty(), style = ZCodeType.uiBase.copy(fontFamily = FontFamily.Monospace), color = MaterialTheme.colorScheme.onSurface)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    ZButton(if (showing) StringsSettings.VAULT_HIDE else StringsSettings.VAULT_SHOW, outline = true, onClick = {
                                        if (showing) {
                                            revealed = null
                                        } else {
                                            scope.launch {
                                                when (val result = model.vaultReveal(item.id)) {
                                                    is VaultActionResult.Ok -> revealed = item.id to result.value
                                                    is VaultActionResult.Failed -> {
                                                        revealed = null
                                                        if (result.kind != VaultErrorKind.Closed) {
                                                            model.store.notify(Notice.Message(vaultErrorText(result.kind, result.retryAfterSeconds)))
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    })
                                    ZButton(StringsSettings.VAULT_COPY, outline = true, onClick = {
                                        scope.launch {
                                            val secret = if (showing) revealed?.second else null
                                            val value = secret ?: when (val result = model.vaultReveal(item.id)) {
                                                is VaultActionResult.Ok -> result.value
                                                is VaultActionResult.Failed -> {
                                                    if (result.kind != VaultErrorKind.Closed) {
                                                        model.store.notify(Notice.Message(vaultErrorText(result.kind, result.retryAfterSeconds)))
                                                    }
                                                    return@launch
                                                }
                                            }
                                            val copied = runCatching {
                                                val clipboard = context.getSystemService(ClipboardManager::class.java)
                                                clipboard.setPrimaryClip(ClipData.newPlainText("password", value))
                                            }.isSuccess
                                            model.store.notify(Notice.Message(if (copied) StringsSettings.VAULT_COPIED else StringsSettings.VAULT_IO_FAILED))
                                        }
                                    })
                                    ZButton(StringsSettings.VAULT_EDIT, outline = true, onClick = {
                                        scope.launch {
                                            when (val result = model.vaultEntry(item.id)) {
                                                is VaultActionResult.Ok -> {
                                                    val payload = result.value
                                                    formError = null
                                                    form = VaultForm(
                                                        id = item.id,
                                                        name = payload.name,
                                                        kind = payload.kind,
                                                        username = payload.username,
                                                        url = payload.url,
                                                        notes = payload.notes,
                                                        secret = payload.secret,
                                                    )
                                                }
                                                is VaultActionResult.Failed -> {
                                                    if (result.kind != VaultErrorKind.Closed) {
                                                        model.store.notify(Notice.Message(vaultErrorText(result.kind, result.retryAfterSeconds)))
                                                    }
                                                }
                                            }
                                        }
                                    })
                                    ZButton(StringsSettings.VAULT_DELETE, danger = true, onClick = {
                                        deleteTarget = item
                                    })
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 开启：输两遍 6 位数字密码。
    if (setupOpen) {
        VaultPinSetupDialog(
            busy = setupBusy,
            error = setupError,
            onSubmit = { pin ->
                scope.launch {
                    setupBusy = true
                    when (val result = model.vaultCreate(pin)) {
                        is VaultActionResult.Ok -> {
                            setupBusy = false
                            setupOpen = false
                            setupError = null
                            model.store.notify(Notice.Message(StringsSettings.VAULT_CREATED))
                        }
                        is VaultActionResult.Failed -> {
                            setupBusy = false
                            if (result.kind == VaultErrorKind.Closed) {
                                // 开启途中已经锁定/被更新代次取代：不弹误导性的失败提示。
                                setupOpen = false
                                setupError = null
                            } else {
                                setupError = vaultErrorText(result.kind, result.retryAfterSeconds)
                            }
                        }
                    }
                }
            },
            onCancel = {
                if (!setupBusy) {
                    setupOpen = false
                    setupError = null
                }
            },
        )
    }

    // 设置页解锁（模型请求的输入窗由 VaultPinDialogHost 显示，两者不同时出现）。
    if (unlockOpen && enabled && !unlocked && prompt == null) {
        VaultPinEntryDialog(
            title = StringsSettings.VAULT_ENTER_PIN_TITLE,
            message = StringsSettings.VAULT_ENTER_PIN_DESC,
            error = unlockError,
            busy = unlocking,
            lockedUntilMs = lockedUntil,
            onConfirm = { pin ->
                scope.launch {
                    unlocking = true
                    when (val result = model.vaultUnlock(pin)) {
                        is VaultActionResult.Ok -> {
                            unlocking = false
                            unlockOpen = false
                            unlockError = null
                        }
                        is VaultActionResult.Failed -> {
                            unlocking = false
                            if (result.kind == VaultErrorKind.Closed) {
                                unlockOpen = false
                                unlockError = null
                            } else {
                                unlockError = if (result.kind == VaultErrorKind.LockedOut) null else vaultErrorText(result.kind, result.retryAfterSeconds)
                            }
                        }
                    }
                }
            },
            onCancel = {
                if (!unlocking) {
                    unlockOpen = false
                    unlockError = null
                }
            },
        )
    }

    // 模型发来的请求：自己的输入窗，密码不进引擎。
    VaultPinDialogHost(model)

    // 删除确认。
    deleteTarget?.let { target ->
        ConfirmDialog(
            title = StringsSettings.VAULT_DELETE_CONFIRM_TITLE.replace("{name}", target.name),
            description = StringsSettings.VAULT_DELETE_CONFIRM_DESC,
            confirmLabel = com.tangzhuo.zcode.ui.Zh.COMMON_DELETE,
            onDismiss = { deleteTarget = null },
            onConfirm = {
                deleteTarget = null
                scope.launch {
                    when (val result = model.vaultDelete(target.id)) {
                        is VaultActionResult.Ok -> {
                            if (revealed?.first == target.id) revealed = null
                            model.store.notify(Notice.Message(StringsSettings.VAULT_DELETED))
                        }
                        is VaultActionResult.Failed -> {
                            if (result.kind != VaultErrorKind.Closed) {
                                model.store.notify(Notice.Message(vaultErrorText(result.kind, result.retryAfterSeconds)))
                            }
                        }
                    }
                }
            },
        )
    }

    // 新增 / 修改条目。
    form?.let { current ->
        ZDialog(
            onDismissRequest = { if (!formBusy) form = null },
            title = if (current.id == null) StringsSettings.VAULT_ADD_TITLE else StringsSettings.VAULT_EDIT_TITLE,
        ) {
            Column(
                // 让表单吃掉头部与底部按钮之外的剩余高度并自己滚动，
                // 小屏或弹出软键盘时「取消 / 保存」也始终留在弹窗里。
                Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FormField(StringsSettings.VAULT_FIELD_NAME) {
                    ZTextField(
                        value = current.name,
                        onValueChange = { form = current.copy(name = it); formError = null },
                        placeholder = StringsSettings.VAULT_NAME_PLACEHOLDER,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                FormField(StringsSettings.VAULT_FIELD_KIND) {
                    ZTextField(
                        value = current.kind,
                        onValueChange = { form = current.copy(kind = it); formError = null },
                        placeholder = StringsSettings.VAULT_KIND_PLACEHOLDER,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                FormField(StringsSettings.VAULT_FIELD_USERNAME) {
                    ZTextField(value = current.username, onValueChange = { form = current.copy(username = it); formError = null }, modifier = Modifier.fillMaxWidth())
                }
                FormField(StringsSettings.VAULT_FIELD_URL) {
                    ZTextField(value = current.url, onValueChange = { form = current.copy(url = it); formError = null }, modifier = Modifier.fillMaxWidth())
                }
                FormField(StringsSettings.VAULT_FIELD_NOTES) {
                    ZTextField(value = current.notes, onValueChange = { form = current.copy(notes = it); formError = null }, modifier = Modifier.fillMaxWidth())
                }
                FormField(StringsSettings.VAULT_FIELD_SECRET) {
                    ZTextField(
                        value = current.secret,
                        onValueChange = { form = current.copy(secret = it); formError = null },
                        password = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (formError != null) {
                    Text(formError.orEmpty(), style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error)
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                ZButton(com.tangzhuo.zcode.ui.Zh.COMMON_CANCEL, enabled = !formBusy, onClick = { form = null })
                ZButton(
                    com.tangzhuo.zcode.ui.Zh.COMMON_SAVE,
                    primary = true,
                    loading = formBusy,
                    enabled = !formBusy,
                    onClick = {
                        val cleanName = current.name.trim()
                        val cleanKind = current.kind.trim().ifBlank { "password" }
                        val problem = when {
                            cleanName.isEmpty() || current.secret.isEmpty() -> StringsSettings.VAULT_FIELD_REQUIRED
                            cleanName.length > VaultBridge.MAX_NAME_CHARS -> StringsSettings.VAULT_LIMIT_NAME
                            listOf(cleanKind, current.username, current.url, current.notes).any { it.length > VaultBridge.MAX_FIELD_CHARS } -> StringsSettings.VAULT_LIMIT_FIELD
                            current.secret.length > VaultBridge.MAX_SECRET_CHARS -> StringsSettings.VAULT_LIMIT_SECRET
                            else -> null
                        }
                        if (problem != null) {
                            formError = problem
                        } else {
                            formError = null
                            formBusy = true
                            scope.launch {
                                val result = model.vaultSave(
                                    current.id,
                                    VaultPutInput(
                                        name = cleanName,
                                        secret = current.secret,
                                        kind = cleanKind,
                                        username = current.username,
                                        url = current.url,
                                        notes = current.notes,
                                    ),
                                )
                                formBusy = false
                                when (result) {
                                    is VaultActionResult.Ok -> {
                                        form = null
                                        model.store.notify(Notice.Message(StringsSettings.VAULT_SAVED))
                                    }
                                    is VaultActionResult.Failed -> if (result.kind == VaultErrorKind.Closed) {
                                        // 保存途中锁定：不弹「保存失败」。
                                        form = null
                                        formError = null
                                    } else {
                                        formError = if (result.kind == VaultErrorKind.Invalid) StringsSettings.VAULT_SAVE_FAILED else vaultErrorText(result.kind, result.retryAfterSeconds)
                                        if (result.kind == VaultErrorKind.DeviceKeyMissing || result.kind == VaultErrorKind.DeviceKeyMismatch || result.kind == VaultErrorKind.Corrupt) {
                                            model.store.notify(Notice.Message(vaultErrorText(result.kind, result.retryAfterSeconds)))
                                        }
                                    }
                                }
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun VaultNotice() {
    val shape = rememberSketchShape(12.dp, seed = 31, wobble = 0.8.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(ZCodeTheme.colors.surface)
            .sketchBorder(shape, DoodleTheme.colors.inkSoft, width = 1.1.dp)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(StringsSettings.VAULT_WARNING, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        Text(StringsSettings.VAULT_WARNING_WEAK, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        Text(StringsSettings.VAULT_WARNING_DEVICE, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

private fun vaultErrorText(kind: VaultErrorKind, retryAfterSeconds: Long): String = when (kind) {
    VaultErrorKind.WrongPin -> StringsSettings.VAULT_WRONG_PIN
    VaultErrorKind.LockedOut -> StringsSettings.VAULT_LOCKED_OUT.replace("{seconds}", retryAfterSeconds.toString())
    VaultErrorKind.DeviceKeyMissing -> StringsSettings.VAULT_DEVICE_KEY_MISSING
    VaultErrorKind.DeviceKeyMismatch -> StringsSettings.VAULT_DEVICE_KEY_FAILED
    VaultErrorKind.Corrupt -> StringsSettings.VAULT_CORRUPT
    VaultErrorKind.Invalid -> StringsSettings.VAULT_FIELD_REQUIRED
    VaultErrorKind.Io -> StringsSettings.VAULT_IO_FAILED
    VaultErrorKind.Closed -> StringsSettings.VAULT_LOCKED_DESC
}
