package com.tangzhuo.zcode.ui.settings

import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 设置里的「浏览器控制」（上游 `BrowserSettingsSection.tsx`）。按 `docs/01` 第 35 条只保留和内置浏览器有关的项，
 * 内置浏览器是用户 2026-12-04 定的「从简」版（`docs/02` 的「内置浏览器」）：
 *
 *  - 开启内置浏览器控制：开关在引擎启动时生效（要把六个工具登记成启用），所以换了会重启引擎；开关下面有一行提醒。
 *    模型打开网页时面板会自动展开（BrowserSession，照上游打开网址时展开右侧面板），用户可以再收起。
 *  - 清除内置浏览器缓存、清除全部浏览器数据。
 *
 * 不做的：导入 Chrome 登录状态（安卓沙箱读不到 Chrome 的数据）；单击 HTML 文件时在内置浏览器中打开（手机上没有文件树，
 *  没有读取方）；忽略证书校验（系统 WebView 上只能对出错的证书一律取消加载——放开是 Google Play 明令禁止的）。
 */
@Composable
fun BrowserSettingsSection(model: AppModel) {
    val enabled by model.browserControlEnabled.collectAsStateWithLifecycle()
    val taskRunning by model.taskRunning.collectAsStateWithLifecycle()
    // 要切到哪个值：有任务在跑时先问一句（重启引擎会中断它）。
    var pending by remember { mutableStateOf<Boolean?>(null) }
    var confirmClearAll by remember { mutableStateOf(false) }
    val context = LocalContext.current

    fun apply(value: Boolean) {
        pending = null
        model.setBrowserControlEnabled(value)
        model.store.notify(Notice.Message(if (value) Zh.SETTINGS_BROWSER_CONTROL_ENABLED_TOAST else Zh.SETTINGS_BROWSER_CONTROL_DISABLED_TOAST))
    }

    SettingsSectionFrame(model, Zh.SETTINGS_BROWSER_TITLE, needsSettings = false) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SettingsCard {
                SettingsRow(Zh.SETTINGS_BROWSER_CONTROL_TITLE, description = Texts.BROWSER_CONTROL_DESC + "\n" + Texts.BROWSER_CONTROL_RESTART_HINT) {
                    ZSwitch(checked = enabled, onCheckedChange = { pending = it })
                }
            }
            Text(
                Zh.SETTINGS_BROWSER_DATA_SECTION,
                style = ZCodeType.uiSm.copy(fontWeight = FontWeight.SemiBold),
                color = ZCodeTheme.colors.foregroundSubtlest,
                modifier = Modifier.padding(start = 4.dp, top = 8.dp),
            )
            SettingsCard {
                SettingsRow(Zh.SETTINGS_BROWSER_CLEAR_CACHE_TITLE, description = Zh.SETTINGS_BROWSER_CLEAR_CACHE_DESCRIPTION, wide = true) {
                    ZButton(
                        Zh.SETTINGS_BROWSER_CLEAR_CACHE_ACTION,
                        onClick = {
                            clearBrowserCache(context)
                            model.store.notify(Notice.Message(Zh.SETTINGS_BROWSER_CLEAR_CACHE_SUCCESS))
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SettingsRow(Zh.SETTINGS_BROWSER_CLEAR_ALL_TITLE, description = Zh.SETTINGS_BROWSER_CLEAR_ALL_DESCRIPTION, wide = true) {
                    ZButton(Zh.SETTINGS_BROWSER_CLEAR_ALL_ACTION, onClick = { confirmClearAll = true }, danger = true, modifier = Modifier.fillMaxWidth())
                }
            }
        }
    }

    pending?.let { value ->
        if (value != enabled) {
            if (taskRunning) {
                ConfirmDialog(
                    title = Texts.FILE_ACCESS_SCOPE_RESTART_TITLE,
                    description = Texts.BROWSER_CONTROL_RESTART_DESC,
                    onDismiss = { pending = null },
                    confirmLabel = Zh.COMMON_CONFIRM,
                    onConfirm = { apply(value) },
                )
            } else {
                apply(value)
            }
        } else {
            pending = null
        }
    }
    if (confirmClearAll) {
        ConfirmDialog(
            title = Zh.SETTINGS_BROWSER_CLEAR_ALL_CONFIRM_TITLE,
            description = Zh.SETTINGS_BROWSER_CLEAR_ALL_CONFIRM_DESCRIPTION,
            onDismiss = { confirmClearAll = false },
            confirmLabel = Zh.SETTINGS_BROWSER_CLEAR_ALL_CONFIRM_ACTION,
            onConfirm = {
                clearBrowserCache(context)
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().flush()
                WebStorage.getInstance().deleteAllData()
                model.store.notify(Notice.Message(Zh.SETTINGS_BROWSER_CLEAR_ALL_SUCCESS))
            },
        )
    }
}

/** 清内置浏览器的 HTTP 缓存。缓存是整个 App 共用的；新版 SDK 里清缓存的调用是实例方法，所以借一个临时的 WebView 来做。 */
private fun clearBrowserCache(context: android.content.Context) {
    val webView = WebView(context)
    webView.clearCache(true)
    webView.destroy()
}
