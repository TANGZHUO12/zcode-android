package com.tangzhuo.zcode.ui.settings

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Alignment
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.UpdateStore
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.DoodleImage
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import androidx.compose.foundation.layout.height

/**
 * 设置里的「常规」（上游 `settingsPageHelpers.tsx` 的 GeneralSectionContent）。
 *
 * Mac 版这一页有 19 项。这里只放后端真的会用、而且在安卓上有对应概念的（用户 2026-12-04 定的做法，`docs/01` 第 36 条）：
 * 目前是网络代理三项——服务端读它决定模型请求和智能体子进程的网络出口（`packages/services/src/node.ts`）。
 * Mac 版这一页里的「任务通知」「通知声音」是带系统权限的开关，按 `docs/01` 第 38 条放在「权限」分区（`PermissionsSection.kt`）。
 * 其余的去处见 `docs/02`「设置页」一节：桌面专属的不做；依赖还没做的功能的（终端字体、引导）等功能做的时候一起接。
 */
@Composable
fun GeneralSection(model: AppModel) {
    val context = LocalContext.current
    SettingsSectionFrame(model, Zh.SETTINGS_SYSTEM_TITLE) {
        SettingsCard {
            ProxyRow(
                title = Zh.SETTINGS_HTTP_PROXY,
                description = Zh.SETTINGS_HTTP_PROXY_DESCRIPTION,
                placeholder = Zh.SETTINGS_HTTP_PROXY_PLACEHOLDER,
                key = "httpProxy",
                model = model,
            )
            ProxyRow(
                title = Zh.SETTINGS_HTTP_PROXY_NO_PROXY,
                description = Zh.SETTINGS_HTTP_PROXY_NO_PROXY_DESCRIPTION,
                placeholder = Zh.SETTINGS_HTTP_PROXY_NO_PROXY_PLACEHOLDER,
                key = "httpProxyNoProxy",
                model = model,
                // 多条规则用英文逗号隔开；保存时去掉多余的空格和空项。
                normalize = { value -> value.split(',').map(String::trim).filter(String::isNotEmpty).joinToString(",") },
            )
            ProxyRow(
                title = Zh.SETTINGS_HTTP_PROXY_CA_CERT_PATH,
                description = Zh.SETTINGS_HTTP_PROXY_CA_CERT_PATH_DESCRIPTION,
                placeholder = Zh.SETTINGS_HTTP_PROXY_CA_CERT_PATH_PLACEHOLDER,
                key = "httpProxyCaCertPath",
                model = model,
            )
        }
        // 版本号和检查更新（原来是单独一行居中的版本号；用户 2026-12-06 要求在这里能检查更新、下载、安装）。
        UpdateCard(model)
        // 更新的下面：问题反馈的邮箱（用户 2026-12-17 定：只放一行说明，不做按钮）。
        FeedbackCard()
    }
}

/**
 * 问题反馈（1.7.0）：一行说明加作者的邮箱，放在「通用」里更新那一张卡的下面。用户说「不用怎么着，就是增加一个邮箱地址说明」，
 * 所以不放按钮、不调邮件应用；左边是信封的涂鸦贴纸（LibTV 生成，和分区图标同一套画风）。
 */
@Composable
private fun FeedbackCard() {
    SettingsCard {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            DoodleImage(DoodleIcon.SetFeedback, size = 28.dp)
            Column {
                Text(StringsSettings.GENERAL_FEEDBACK_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(
                    StringsSettings.GENERAL_FEEDBACK_DESCRIPTION,
                    style = ZCodeType.uiBase.copy(lineHeight = 24.sp),
                    color = ZCodeTheme.colors.foregroundSubtle,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }
    }
}

/**
 * 版本 + 检查更新：读 COS 上的清单、比内部版本号；有新版本就在这一张卡片里下载、安装（[UpdateStore]）。
 * 按钮只有一个是主操作，随状态换：检查更新 → 下载更新 → 安装更新；失败时按失败的那一步重试。
 */
@Composable
private fun UpdateCard(model: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by model.updates.state.collectAsStateWithLifecycle()
    val info = state.info
    val permission = remember { installAppsIntent(context) }
    val lifecycleOwner = LocalLifecycleOwner.current
    // 权限页返回 ON_RESUME：只消费一次性标志重查权限（不自动 install、不 check、不额外上报）。
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) model.updates.onResume()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    SettingsCard {
        SettingsRow(
            title = Texts.APP_VERSION.replace("{version}", appVersionName(context)),
            description = when {
                state.installing -> StringsSettings.UPDATE_INSTALLING
                state.awaitingConfirmation && (state.phase == UpdateStore.Phase.Downloaded || state.phase == UpdateStore.Phase.Failed) ->
                    StringsSettings.UPDATE_WAITING_CONFIRMATION
                else -> when (state.phase) {
                UpdateStore.Phase.Idle -> Texts.UPDATE_DESCRIPTION
                UpdateStore.Phase.Checking -> Texts.UPDATE_CHECKING
                UpdateStore.Phase.UpToDate -> Texts.UPDATE_UP_TO_DATE
                UpdateStore.Phase.Available -> Texts.UPDATE_AVAILABLE.replace("{version}", info?.versionName.orEmpty())
                UpdateStore.Phase.Downloading -> Texts.UPDATE_DOWNLOADING
                UpdateStore.Phase.Downloaded -> Texts.UPDATE_DOWNLOADED
                UpdateStore.Phase.Failed -> state.error ?: Texts.UPDATE_FAILED
                }
            },
            detail = {
                when {
                    state.phase == UpdateStore.Phase.Downloading -> Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                        val progress = state.progress
                        LocalArtStyleSpec.current.linearProgress(Modifier.fillMaxWidth().height(4.dp), if (progress >= 0) progress else null, ZCodeTheme.colors.brand)
                        if (state.totalBytes > 0) {
                            Text(
                                "${mb(state.downloadedBytes)} / ${mb(state.totalBytes)} MB",
                                style = ZCodeType.uiXs,
                                color = ZCodeTheme.colors.foregroundSubtle,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                    }
                    state.phase == UpdateStore.Phase.Available && info != null && info.changelog.isNotBlank() -> Text(
                        info.changelog.trim(),
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
                    )
                    state.phase == UpdateStore.Phase.Failed && state.needsInstallPermission -> Text(
                        Texts.UPDATE_NEED_PERMISSION,
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.warning,
                        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
                    )
                }
            },
            control = {
                when {
                    state.phase == UpdateStore.Phase.Failed && state.needsInstallPermission ->
                        ZButton(
                            Texts.UPDATE_OPEN_PERMISSION,
                            onClick = {
                                model.updates.markPermissionSettingsOpened()
                                runCatching { context.startActivity(permission) }
                            },
                            enabled = !state.installing,
                        )
                    state.phase == UpdateStore.Phase.Downloaded || (state.phase == UpdateStore.Phase.Failed && state.file != null) ->
                        ZButton(
                            Texts.UPDATE_INSTALL,
                            onClick = { scope.launch { model.updates.install() } },
                            primary = true,
                            enabled = !state.installing,
                            loading = state.installing,
                        )
                    state.phase == UpdateStore.Phase.Available ||
                        (state.phase == UpdateStore.Phase.Failed && info != null && !state.needsInstallPermission) ->
                        ZButton(Texts.UPDATE_DOWNLOAD, onClick = { scope.launch { model.updates.download() } }, primary = true)
                    state.phase == UpdateStore.Phase.Checking ->
                        ZButton(Texts.UPDATE_CHECK, onClick = {}, enabled = false, loading = true)
                    state.phase == UpdateStore.Phase.Downloading ->
                        ZButton(Texts.UPDATE_DOWNLOAD, onClick = {}, enabled = false, loading = true)
                    else -> ZButton(Texts.UPDATE_CHECK, onClick = { scope.launch { model.updates.check() } })
                }
            },
        )
    }
}

/** 下载进度里的兆数：一位小数。 */
private fun mb(bytes: Long): String = "%.1f".format(bytes / 1048576.0)

/** 装在手机上的这一版的版本名（来自构建配置里的 versionName）。 */
@Suppress("DEPRECATION")
private fun appVersionName(context: Context): String =
    runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty() }.getOrDefault("")

/**
 * 网络代理的一行（上游 `settingsPageHelpers.tsx` 的代理三行）：标题、说明，下面是等宽的输入框和「保存」。
 * 输入只改草稿，点「保存」（或按键盘上的完成键）才写进服务端的设置；没改动时「保存」是灰的。
 * 清空输入再保存表示删掉这一项。服务端收下后提示要重启才生效。
 */
@Composable
private fun ProxyRow(title: String, description: String, placeholder: String, key: String, model: AppModel, normalize: (String) -> String = { it.trim() }) {
    val settings by model.settings.settings.collectAsStateWithLifecycle()
    val saved = settings?.str(key).orEmpty()
    var draft by remember(saved) { mutableStateOf(saved) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val keyboard = LocalFocusManager.current

    fun save() {
        if (draft == saved || saving) return
        keyboard.clearFocus()
        saving = true
        scope.launch {
            try {
                model.settings.update(jsonObj(key to normalize(draft)))
                model.store.notify(Notice.Message(Zh.SETTINGS_HTTP_PROXY_SAVED_HINT))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                model.store.notify(Notice.Message(error.message ?: error.toString()))
            } finally {
                saving = false
            }
        }
    }

    Column(Modifier.fillMaxWidth().background(ZCodeTheme.colors.card).padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column {
            Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(description, style = ZCodeType.uiBase.copy(lineHeight = 24.sp), color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(top = 4.dp))
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZTextField(
                value = draft,
                onValueChange = { draft = it },
                modifier = Modifier.weight(1f),
                placeholder = placeholder,
                mono = true,
                enabled = !saving,
                onSearch = { save() },
            )
            ZButton(Zh.SETTINGS_DATA_BASE_DIR_SAVE, primary = true, enabled = draft != saved && !saving, loading = saving, onClick = ::save)
        }
    }
}
