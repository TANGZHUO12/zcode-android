package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.ui.theme.ZCodeTheme

/**
 * 工作区外壳的布局状态：左栏宽度和面板高度占比。两个都可拖动调整，并且跨重组、跨进程重建保留。
 */
class ShellLayoutState(initialSidebarWidthDp: Float, initialPanelRatio: Float) {
    /** 左侧栏宽度（dp）。 */
    var sidebarWidthDp by mutableFloatStateOf(initialSidebarWidthDp)
        private set

    /** 面板占主内容区的高度比例。 */
    var panelRatio by mutableFloatStateOf(initialPanelRatio)
        private set

    fun resizeSidebar(deltaDp: Float, screenWidthDp: Float) {
        sidebarWidthDp = (sidebarWidthDp + deltaDp).coerceIn(SIDEBAR_MIN_DP, screenWidthDp * SIDEBAR_MAX_SCREEN_RATIO)
    }

    fun resizePanel(deltaDp: Float, contentHeightDp: Float) {
        if (contentHeightDp <= 0f) return
        panelRatio = (panelRatio - deltaDp / contentHeightDp).coerceIn(PANEL_MIN_RATIO, PANEL_MAX_RATIO)
    }

    companion object {
        /** 桌面版左栏默认 264px；手机屏只有约 554dp 宽，取 208dp 留出足够的内容区（用户看过 220dp 后要求再收窄一点）。 */
        const val SIDEBAR_DEFAULT_DP = 208f
        const val SIDEBAR_MIN_DP = 176f
        const val SIDEBAR_MAX_SCREEN_RATIO = 0.5f
        const val PANEL_DEFAULT_RATIO = 0.5f
        const val PANEL_MIN_RATIO = 0.2f
        const val PANEL_MAX_RATIO = 0.8f

        val Saver = listSaver<ShellLayoutState, Float>(
            save = { listOf(it.sidebarWidthDp, it.panelRatio) },
            restore = { ShellLayoutState(it.getOrElse(0) { SIDEBAR_DEFAULT_DP }, it.getOrElse(1) { PANEL_DEFAULT_RATIO }) },
        )
    }
}

@Composable
fun rememberShellLayoutState(): ShellLayoutState =
    rememberSaveable(saver = ShellLayoutState.Saver) { ShellLayoutState(ShellLayoutState.SIDEBAR_DEFAULT_DP, ShellLayoutState.PANEL_DEFAULT_RATIO) }

/**
 * 工作区的外壳。结构照 ZCode 桌面版的 WorkspaceShellLayout，按方形屏做了一处调整：
 *
 * ┌──────────┬──────────────────────────┐
 * │          │ 顶栏                      │
 * │ 左侧栏   ├──────────────────────────┤
 * │          │ 对话（时间线 + 输入区）     │
 * │          ├──────────────────────────┤ ← 可拖动的分界线
 * │          │ 面板（浏览器 / 预览 / 文件） │
 * └──────────┴──────────────────────────┘
 *
 * 桌面版的面板在右侧展开。这里的屏幕是方的、左侧栏又占了不小宽度，右边再分就太窄，
 * 所以面板改在主内容区的下半部分展开，左侧栏不受影响（用户指定，见 docs/01-决策与对齐.md）。
 */
@Composable
fun WorkspaceShell(
    sidebarVisible: Boolean,
    sidebar: @Composable () -> Unit,
    header: @Composable () -> Unit,
    conversation: @Composable () -> Unit,
    layout: ShellLayoutState,
    modifier: Modifier = Modifier,
    panel: (@Composable () -> Unit)? = null,
    panelBar: @Composable () -> Unit = {},
) {
    BoxWithConstraints(modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        val screenWidth = maxWidth.value
        val screenHeight = maxHeight.value
        Row(Modifier.fillMaxSize()) {
            if (sidebarVisible) {
                Box(Modifier.width(layout.sidebarWidthDp.dp).fillMaxHeight()) { sidebar() }
                ResizeHandle(horizontal = true, onDrag = { layout.resizeSidebar(it, screenWidth) })
            }
            Column(Modifier.weight(1f).fillMaxHeight()) {
                header()
                if (panel == null) {
                    Box(Modifier.weight(1f)) { conversation() }
                } else {
                    Box(Modifier.weight(1f - layout.panelRatio)) { conversation() }
                    ResizeHandle(horizontal = false, onDrag = { layout.resizePanel(it, screenHeight) })
                    Column(Modifier.weight(layout.panelRatio).background(ZCodeTheme.colors.panel)) {
                        panelBar()
                        Box(Modifier.weight(1f)) { panel() }
                    }
                }
            }
        }
    }
}

/** 面板之间的拖拽把手：12dp 的命中区，中间一条 2dp 的指示线。 */
@Composable
private fun ResizeHandle(horizontal: Boolean, onDrag: (Float) -> Unit) {
    val colors = ZCodeTheme.colors
    val density = LocalDensity.current
    Box(
        Modifier
            .then(if (horizontal) Modifier.width(12.dp).fillMaxHeight() else Modifier.fillMaxWidth().height(12.dp))
            .pointerInput(Unit) {
                detectDragGestures { change, dragAmount ->
                    change.consume()
                    val px = if (horizontal) dragAmount.x else dragAmount.y
                    onDrag(with(density) { px.toDp() }.value)
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        val line = colors.foregroundSubtlest.copy(alpha = colors.foregroundSubtlest.alpha * 0.5f)
        Box(
            Modifier
                .then(if (horizontal) Modifier.width(2.dp).fillMaxHeight() else Modifier.fillMaxWidth().height(2.dp))
                .background(line),
        )
    }
}
