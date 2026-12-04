package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.account.AccountPage
import com.tangzhuo.zcode.ui.theme.LocalUiScale
import com.tangzhuo.zcode.ui.theme.uiScaleFor
import com.tangzhuo.zcode.ui.conversation.ConversationPane
import com.tangzhuo.zcode.ui.settings.PluginStorePage
import com.tangzhuo.zcode.ui.settings.SettingsPage
import com.tangzhuo.zcode.ui.settings.WorkflowsPage

/**
 * 整个界面的外壳（Q25 版，用户 2026-12-05 定）：左边一条常驻的 dock，右边是当前页面。
 *
 * ```
 * ┌────┬──────────────────────┐
 * │    │                      │
 * │ D │  六个页面里的当前这一页 │
 * │ O │                      │
 * │ C │                      │
 * │ K │                      │
 * └────┴──────────────────────┘
 * ```
 *
 * 屏幕只有 720×720，放不下 P26 那样的左侧栏，所以项目和任务列表挪进了「项目列表」页，
 * 设置、账户这些原来在侧栏里的入口各占 dock 的一项。每个页面里的状态（滚到哪、在哪个二级页）各存一份，
 * 切走再切回来还在。背景一直是 ZCode 自己的素色。
 */
@Composable
fun AppShell(model: AppModel) {
    val page by model.page.collectAsStateWithLifecycle()
    val holder = rememberSaveableStateHolder()
    // 两档尺寸（Q25 一档、P26 一档）按窗口的实际短边定，见 UiScale.kt。
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scale = remember(maxWidth, maxHeight) { uiScaleFor(minOf(maxWidth, maxHeight).value) }
        CompositionLocalProvider(LocalUiScale provides scale) {
            Row(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
                Dock(model)
                SquiggleDivider()
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    holder.SaveableStateProvider(page.name) {
                        when (page) {
                            AppModel.Page.NewTask -> ConversationPane(model)
                            AppModel.Page.Projects -> ProjectsPage(model)
                            AppModel.Page.Workflows -> WorkflowsPage(model)
                            AppModel.Page.Plugins -> PluginStorePage(model)
                            AppModel.Page.Settings -> SettingsPage(model)
                            AppModel.Page.Account -> AccountPage(model)
                        }
                    }
                }
            }
        }
    }
}
