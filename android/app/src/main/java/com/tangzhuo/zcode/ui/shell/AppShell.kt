package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.account.AccountPage
import com.tangzhuo.zcode.ui.conversation.ConversationPane
import com.tangzhuo.zcode.ui.settings.PluginStorePage
import com.tangzhuo.zcode.ui.settings.SettingsPage
import com.tangzhuo.zcode.ui.settings.WorkflowsPage
import com.tangzhuo.zcode.ui.theme.LocalUiScale
import com.tangzhuo.zcode.ui.theme.LocalWindowShape
import com.tangzhuo.zcode.ui.theme.WindowShape
import com.tangzhuo.zcode.ui.theme.uiScaleFor
import com.tangzhuo.zcode.ui.theme.windowShapeFor

/**
 * 整个界面的外壳。同一个安装包按窗口的形状选布局（用户 2026-12-07 定，见 `WindowShape.kt`），两种布局里六个页面
 * 各自的内容是同一份代码，每个页面里的状态（滚到哪、在哪个二级页）各存一份，切走再切回来还在。
 * 背景一直是 ZCode 自己的素色。
 *
 * 竖屏手机（[WindowShape.TopBars]）：**没有左侧栏**。
 * ```
 * ┌────────────────────────────────┐
 * │ 新建任务 工作流 插件市场 项目列表 设置 个人中心 │  ← 第一栏（PrimaryBar.kt）：原来 dock 上的六项
 * ├────────────────────────────────┤
 * │ 这一页的子选项                      │  ← 第二栏：页面自己的顶条（设置的分区、项目列表的下拉和标签页）；没有的页面就不占地方
 * │       当前这一页的内容              │
 * └────────────────────────────────┘
 * ```
 *
 * 方屏机（[WindowShape.LeftDock]，特殊支持，原样不动）：
 * ```
 * ┌────┬──────────────────────┐
 * │    │                      │
 * │ D │  六个页面里的当前这一页 │
 * │ O │                      │
 * │ C │                      │
 * │ K │                      │
 * └────┴──────────────────────┘
 * ```
 */
@Composable
fun AppShell(model: AppModel) {
    val page by model.page.collectAsStateWithLifecycle()
    val holder = rememberSaveableStateHolder()
    // 形状和尺寸档都按「整个窗口」算，取系统给的窗口宽高（Configuration）：它不随软键盘变。
    // 不能拿下面 BoxWithConstraints 量的内容区高度来算——键盘一弹它就矮了一截，打字打到一半布局会翻个个儿。
    val configuration = LocalConfiguration.current
    val widthDp = configuration.screenWidthDp.toFloat()
    val heightDp = configuration.screenHeightDp.toFloat()
    val shape = remember(widthDp, heightDp) { windowShapeFor(widthDp, heightDp) }
    // 两档尺寸（Q25 一档、P26 一档）按窗口的短边定，见 UiScale.kt。竖屏手机的宽度不到 520dp，落在基准那一档。
    val scale = remember(widthDp, heightDp) { uiScaleFor(minOf(widthDp, heightDp)) }
    CompositionLocalProvider(LocalWindowShape provides shape, LocalUiScale provides scale) {
        val background = MaterialTheme.colorScheme.background
        when (shape) {
            WindowShape.TopBars -> Column(Modifier.fillMaxSize().background(background)) {
                PrimaryBar(model)
                HorizontalSquiggleDivider()
                Box(Modifier.weight(1f).fillMaxWidth()) { CurrentPage(model, page, holder) }
            }
            WindowShape.LeftDock -> Row(Modifier.fillMaxSize().background(background)) {
                Dock(model)
                SquiggleDivider()
                Box(Modifier.weight(1f).fillMaxHeight()) { CurrentPage(model, page, holder) }
            }
        }
    }
}

/** 六个页面里的当前这一页。 */
@Composable
private fun CurrentPage(model: AppModel, page: AppModel.Page, holder: androidx.compose.runtime.saveable.SaveableStateHolder) {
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
