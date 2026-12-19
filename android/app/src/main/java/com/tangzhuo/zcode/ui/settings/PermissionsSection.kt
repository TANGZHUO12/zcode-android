package com.tangzhuo.zcode.ui.settings

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.activity.compose.LocalActivity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.ActivityCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.engine.AdbwSetup
import com.tangzhuo.zcode.engine.FileAccessScope
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 设置里的「权限」分区。ZCode 桌面版没有这一页——这是安卓平台自己的东西，照涂鸦版 DSH 的「设置 → 权限设置」做
 * （`docs/01` 第 9 条「权限按 DSH」、第 38 条「所有带权限开关的都放这里」）。
 *
 * 每一行是一项系统权限：右边的开关反映现在给没给；点开关去申请，或者跳到对应的系统设置页；
 * 从系统设置或授权框回来时重新看一眼状态。只放 ZCode 用得到的（`docs/02` 的权限表）：
 *
 *  - 基础能力：网络访问、后台常驻（这两项不用申请，只显示状态）；任务通知、通知声音
 *    （Mac 版常规页里的这两个开关在这里，和系统的通知权限合在一起：没权限先去要权限，有了权限再当开关用）。
 *  - 文件：所有文件访问；文件访问范围（开了所有文件访问之后选：仅 Download 文件夹 / 整个存储，`docs/01` 第 41 条）。
 *  - 后台运行：这台设备的名字和「在最近任务里锁住卡片」的提示；电池优化豁免。
 *  - 开发：安装自己编出来的 App（在手机上编安卓 App 时安装用；不做安卓开发不需要开，用户 2026-12-05 定）。
 *
 * DSH 权限页里的其它项（DSH 自己的文件三档、麦克风、短信、位置、定时任务）ZCode 用不到，不放。
 */
@Composable
fun PermissionsSection(model: AppModel) {
    val prefs = model.uiPrefs
    val taskNotifications by prefs.taskNotifications.collectAsStateWithLifecycle()
    val notificationSound by prefs.notificationSound.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val activity = LocalActivity.current
    // 用户可能刚从系统设置或授权框回来：回到前台、或者申请返回之后，都重新读一遍系统的状态。
    val inForeground by model.inForeground.collectAsStateWithLifecycle()
    var requestTick by remember { mutableIntStateOf(0) }
    val grants = remember(inForeground, requestTick) { readSystemGrants(context) }

    // 跳系统页面一律用「要结果」的方式启动：从那个页面回来时回调一定会触发，在这里把系统的状态重读一遍。
    // 不能只靠「回到前台」：电池优化的豁免确认框是盖在上面的对话框式页面，本页不会经历「停止 → 重新开始」，
    // 在确认框里点了允许、回来之后开关还停在关（2026-12-04 用户实测）。
    val systemPageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { requestTick++ }
    fun open(intents: List<android.content.Intent>) = openSystemPage(context, intents) { intent ->
        // 「要结果」的启动不能带「新任务」标志（带了结果会立刻以取消返回）；这里是从 Activity 启动的，本来也不需要它。
        systemPageLauncher.launch(android.content.Intent(intent).apply { flags = flags and android.content.Intent.FLAG_ACTIVITY_NEW_TASK.inv() })
    }

    val requestNotification = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { result ->
        // 系统没弹框（权限被固定拒绝了）或者用户拒绝了：以后还问得出来就等下次再点，问不出来了就直接带去系统设置。
        if (!result) {
            val canAskAgain = activity?.let { ActivityCompat.shouldShowRequestPermissionRationale(it, Manifest.permission.POST_NOTIFICATIONS) } ?: true
            if (afterNotificationRequest(granted = false, canAskAgain = canAskAgain) != null) open(listOf(notificationSettingsIntent(context)))
        }
        requestTick++
    }

    fun perform(toggle: NotificationToggle) {
        when (toggle) {
            NotificationToggle.RequestPermission -> requestNotification.launch(Manifest.permission.POST_NOTIFICATIONS)
            NotificationToggle.OpenSettings -> open(listOf(notificationSettingsIntent(context)))
            is NotificationToggle.SetEnabled -> prefs.setTaskNotifications(toggle.enabled)
        }
    }

    // 开关开着 = 系统让发通知，并且「任务通知」这个偏好也开着。
    val notificationsOn = grants.notifications && taskNotifications

    SettingsSectionFrame(model, Texts.PERMISSIONS) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionCaption(Texts.PERMISSION_GROUP_BASICS)
            SettingsCard {
                SettingsRow(Texts.PERMISSION_NETWORK, description = Texts.PERMISSION_NETWORK_DESC) { StaticTag(Texts.PERMISSION_REQUIRED) }
                SettingsRow(Texts.PERMISSION_BACKGROUND_SERVICE, description = Texts.PERMISSION_BACKGROUND_SERVICE_DESC) { StaticTag(Texts.PERMISSION_ALWAYS_ON) }
                SettingsRow(Zh.SETTINGS_NOTIFICATION, description = Texts.PERMISSION_NOTIFICATIONS_DESC) {
                    ZSwitch(checked = notificationsOn, onCheckedChange = { perform(notificationToggle(grants.notifications, taskNotifications, notificationRuntimeRequestSupported())) })
                }
                // 通知声音是任务通知的子项：任务通知没开时它也没意义。
                SettingsRow(Zh.SETTINGS_NOTIFICATION_SOUND, description = Zh.SETTINGS_NOTIFICATION_SOUND_DESCRIPTION) {
                    ZSwitch(checked = notificationSound, enabled = notificationsOn, onCheckedChange = prefs::setNotificationSound)
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionCaption(Texts.PERMISSION_GROUP_FILES)
            SettingsCard {
                // 这几项是纯粹的系统权限：点开关就是打开对应的系统页面，在那里开或者关。
                SettingsRow(Texts.PERMISSION_FILES, description = Texts.PERMISSION_FILES_DESC) {
                    ZSwitch(checked = grants.allFiles, onCheckedChange = { open(listOf(allFilesAccessIntent(context))) })
                }
                // 文件访问范围（docs/01 第 41 条）：开了「所有文件访问」才有意义。换了要重启引擎，有任务在跑时先问一句。
                val fileScope by model.fileAccessScope.collectAsStateWithLifecycle()
                val taskRunning by model.taskRunning.collectAsStateWithLifecycle()
                var confirmScope by remember { mutableStateOf<FileAccessScope?>(null) }
                // 下拉比较宽：放到说明文字下面占满一行（不这样它会被挤成 0 宽、文字一个字一行）。
                SettingsRow(
                    Texts.FILE_ACCESS_SCOPE,
                    description = (if (grants.allFiles) fileScopeDescription(fileScope) else Texts.FILE_ACCESS_SCOPE_NEEDS_ALL_FILES) +
                        "\n" + Texts.FILE_ACCESS_SCOPE_RESTART_HINT,
                    wide = true,
                    // 默认那一档能读哪儿、怎么中转文件：红字提前说清（用户 2026-12-19 要求）。字体字号和上面的说明一样，只改颜色。
                    detail = {
                        Text(
                            Texts.FILE_ACCESS_SCOPE_NOTICE,
                            style = ZCodeType.uiBase.copy(lineHeight = 24.sp),
                            color = MaterialTheme.colorScheme.error,
                        )
                    },
                ) {
                    ZSelect(
                        value = fileScope.key,
                        options = listOf(FileAccessScope.Downloads.key to Texts.FILE_ACCESS_SCOPE_DOWNLOADS, FileAccessScope.Storage.key to Texts.FILE_ACCESS_SCOPE_STORAGE),
                        onSelect = { key -> confirmScope = FileAccessScope.fromKey(key) },
                        enabled = grants.allFiles,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                confirmScope?.let { wanted ->
                    if (taskRunning) {
                        ConfirmDialog(
                            title = Texts.FILE_ACCESS_SCOPE_RESTART_TITLE,
                            description = Texts.FILE_ACCESS_SCOPE_RESTART_DESC,
                            onDismiss = { confirmScope = null },
                            confirmLabel = Zh.COMMON_CONFIRM,
                            onConfirm = { model.setFileAccessScope(wanted) },
                        )
                    } else {
                        model.setFileAccessScope(wanted)
                        confirmScope = null
                    }
                }
                // 命令行增强保护（1.5.8）：模型跑的命令和终端外面再套一层原生护栏，按真实路径检查文件访问
                // （上面那一档管的是「哪里能碰」，这一层管的是「检查得够不够严」）。换了同样要重启引擎。
                val nativeGuard by model.nativeGuard.collectAsStateWithLifecycle()
                var confirmGuard by remember { mutableStateOf<Boolean?>(null) }
                SettingsRow(Texts.NATIVE_GUARD, description = Texts.NATIVE_GUARD_DESC + "\n" + Texts.FILE_ACCESS_SCOPE_RESTART_HINT) {
                    ZSwitch(checked = nativeGuard, onCheckedChange = { confirmGuard = it })
                }
                confirmGuard?.let { wanted ->
                    if (taskRunning) {
                        ConfirmDialog(
                            title = Texts.FILE_ACCESS_SCOPE_RESTART_TITLE,
                            description = Texts.NATIVE_GUARD_RESTART_DESC,
                            onDismiss = { confirmGuard = null },
                            confirmLabel = Zh.COMMON_CONFIRM,
                            onConfirm = { model.setNativeGuard(wanted) },
                        )
                    } else {
                        model.setNativeGuard(wanted)
                        confirmGuard = null
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionCaption(Texts.PERMISSION_GROUP_BACKGROUND)
            SettingsCard {
                SettingsRow(deviceTitle(), description = Texts.PERMISSION_RECENTS_LOCK) {}
                SettingsRow(Texts.PERMISSION_BATTERY, description = Texts.PERMISSION_BATTERY_DESC) {
                    ZSwitch(
                        checked = grants.batteryExempt,
                        onCheckedChange = {
                            // 没豁免时先弹系统的确认框，弹不出来就去这个 App 的电池用量页；已经豁免了就打开电池用量页，可以在那里改回去。
                            open(if (grants.batteryExempt) listOf(appBatteryUsageIntent(context)) else listOf(batteryExemptionRequestIntent(context), appBatteryUsageIntent(context)))
                        },
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionCaption(Texts.PERMISSION_GROUP_DEVELOPMENT)
            SettingsCard {
                // 纯粹的系统权限：点开关就是打开系统那个页面，在那里开或者关。开了之后每次安装仍要用户在系统弹窗里点「安装」。
                SettingsRow(Texts.PERMISSION_INSTALL_APPS, description = Texts.PERMISSION_INSTALL_APPS_DESC) {
                    ZSwitch(checked = grants.installApps, onCheckedChange = { open(listOf(installAppsIntent(context))) })
                }
            }
        }

        // 对外无线调试（1.6.5，用户 2026-12-11 定）：不是开关——在这里配对一次，之后模型一直能用；只连一台。
        // 配对要那台设备屏幕上的配对码，所以只能由用户在这里做（模型手里没有配对的工具）；模型的每一步操作照旧要点确认。
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionCaption(Texts.PERMISSION_GROUP_DEBUG)
            val adbw by model.adbw.state.collectAsStateWithLifecycle()
            val adbwWorking by model.adbw.working.collectAsStateWithLifecycle()
            val adbwNotice by model.adbw.notice.collectAsStateWithLifecycle()
            var pairing by remember { mutableStateOf(false) }
            var address by remember { mutableStateOf("") }
            var code by remember { mutableStateOf("") }
            var confirmForget by remember { mutableStateOf(false) }
            // 回到这一页时重读一遍：对方设备的无线调试可能刚开关过，连接还在不在要重新看。
            LaunchedEffect(inForeground) { model.adbw.refresh() }
            SettingsCard {
                if (pairing) {
                    SettingsRow(Texts.ADBW, description = Texts.ADBW_PAIR_DESC) {}
                    SettingsRow(Texts.ADBW_FIELD_ADDRESS, description = Texts.ADBW_FIELD_ADDRESS_HINT, wide = true) {
                        ZTextField(address, { address = it }, Modifier.fillMaxWidth(), placeholder = "192.168.1.5:37215", mono = true, enabled = !adbwWorking)
                    }
                    SettingsRow(Texts.ADBW_FIELD_CODE, wide = true) {
                        ZTextField(code, { code = it }, Modifier.fillMaxWidth(), placeholder = StringsSettings.ADBW_CODE_PLACEHOLDER, numeric = true, enabled = !adbwWorking)
                    }
                    adbwNotice?.let { notice -> AdbwFooter { Text(notice, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.weight(1f)) } }
                    AdbwFooter {
                        ZButton(Zh.COMMON_CANCEL, enabled = !adbwWorking, onClick = { pairing = false; model.adbw.clearNotice() })
                        ZButton(Texts.ADBW_CONNECT, primary = true, loading = adbwWorking, onClick = { model.adbw.pair(address, code) })
                    }
                    if (adbwWorking) AdbwFooter { Text(Texts.ADBW_BUSY, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.weight(1f)) }
                } else {
                    when (val current = adbw) {
                        AdbwSetup.State.EngineDown -> SettingsRow(Texts.ADBW, description = Texts.ADBW_ENGINE_DOWN) {}
                        is AdbwSetup.State.Failed -> SettingsRow(Texts.ADBW, description = current.message) {
                            ZButton(Zh.COMMON_RETRY, outline = true, onClick = model.adbw::refresh)
                        }
                        is AdbwSetup.State.Ready -> {
                            val device = current.device
                            if (device == null) {
                                SettingsRow(Texts.ADBW, description = Texts.ADBW_DESC) {
                                    ZButton(Texts.ADBW_PAIR, primary = true, onClick = { model.adbw.clearNotice(); pairing = true })
                                }
                            } else {
                                SettingsRow(
                                    Texts.ADBW_PAIRED,
                                    description =
                                        "${device.model.ifBlank { StringsSettings.ADBW_MODEL_UNKNOWN }}  ${device.host}\n" +
                                            (if (current.connected) Texts.ADBW_CONNECTED else Texts.ADBW_NOT_CONNECTED) + "\n" + Texts.ADBW_DESC,
                                ) {}
                                AdbwFooter {
                                    ZButton(Texts.ADBW_REPAIR, enabled = !adbwWorking, onClick = { model.adbw.clearNotice(); pairing = true })
                                    ZButton(Texts.ADBW_FORGET, danger = true, enabled = !adbwWorking, onClick = { confirmForget = true })
                                }
                            }
                        }
                    }
                    adbwNotice?.let { notice -> AdbwFooter { Text(notice, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.weight(1f)) } }
                }
            }
            if (confirmForget) {
                ConfirmDialog(
                    title = Texts.ADBW_FORGET_TITLE,
                    description = Texts.ADBW_FORGET_DESC,
                    onDismiss = { confirmForget = false },
                    confirmLabel = Texts.ADBW_FORGET,
                    onConfirm = { confirmForget = false; model.adbw.forget() },
                )
            }
        }
    }
}

/** 设置卡片里靠右放按钮（或者一句结果）的一行：和 [SettingsRow] 同样的内边距和底色。 */
@Composable
private fun AdbwFooter(content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(ZCodeTheme.colors.card).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** 分组的小标题。 */
@Composable
private fun SectionCaption(text: String) {
    Text(text, style = ZCodeType.uiSm.copy(fontWeight = FontWeight.SemiBold), color = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.padding(start = 4.dp))
}

/** 不用申请的那几项右边的状态字（「必需」「常开」）。 */
@Composable
private fun StaticTag(text: String) {
    Text(text, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtlest)
}

/** 这台设备的名字：厂商 · Android 版本。P26 报的是「Xelex · Android 14」。 */
private fun deviceTitle(): String =
    "${Build.MANUFACTURER.replaceFirstChar { it.uppercaseChar() }} · Android ${Build.VERSION.RELEASE}"
