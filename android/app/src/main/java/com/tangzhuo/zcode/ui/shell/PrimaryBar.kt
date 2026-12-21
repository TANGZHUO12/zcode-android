package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle

/**
 * 竖屏手机的第一栏（用户 2026-12-07 定）：原来左侧的 dock 横过来放在顶上，竖屏里没有左侧栏。
 *
 * ```
 * │ 新建任务   工作流   插件市场   项目列表   设置   个人中心 │   ← 六项等分宽度，从左到右就是 dock 从上到下的顺序
 * ```
 *
 * 图标、小字、选中标记（涂鸦是马克笔圈，国风是一方朱印）、「项目列表」上的红点蓝点都和 dock 是同一套
 * （复用 Dock.kt 里的东西），所以两种布局是同一个样子。小字一直显示：窗口再窄它也放得下，系统字体放得很大时放不下就省略，
 * 不收成只有图标。软键盘弹起来也不收这一栏（用户 2026-12-07 定）。
 *
 * 系统的状态栏在最上面照常显示；这一栏画在它的下面，不进挖孔那一块——安全区在界面的根上统一留（`MainActivity`），
 * 这里不再自己留。
 */
@Composable
fun PrimaryBar(model: AppModel, modifier: Modifier = Modifier) {
    val page by model.page.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val doodle = LocalResolvedArtStyle.current.skin
    // 小字跟着界面语言变：语言一变这个 remember 的键就变，列表跟着重取；平时不重新分配。
    val entries = remember(AppLanguage.current) { dockEntries() }
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        entries.forEach { entry ->
            val active = page == entry.page
            val badge = if (entry.page == AppModel.Page.Projects) attentionBadge(doodle, tasks, activity) else null
            Box(Modifier.weight(1f)) {
                DockItem(entry, active = active, badge = badge, showLabel = true) { model.open(entry.page) }
            }
        }
    }
}
