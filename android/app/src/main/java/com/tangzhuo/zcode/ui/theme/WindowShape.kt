package com.tangzhuo.zcode.ui.theme

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * 窗口的形状（竖屏版，用户 2026-12-07 定）：同一个安装包，按窗口的形状选布局，不看型号。
 *
 * - [TopBars]：竖屏手机，窗口明显比宽的高（高 ≥ 宽 × [TALL_ASPECT]）。**没有左侧栏**：原来 dock 上的六项横过来放在顶上，
 *   是第一栏；页面自己的子选项（设置的各分区、项目列表的下拉和三个标签页）是第二栏；内容在两栏下面。
 *   系统的状态栏（时间、电量）照常显示在最上面，App 的东西都在它下面（安全区在界面的根上统一留，见 `MainActivity`）。
 * - [LeftDock]：其它形状（两台方屏机是 1:1；手机横过来、平板那种宽的窗口）。一直是左侧 dock 的老布局，原样不动，
 *   算是方屏机的特殊支持。
 *
 * 宽高要取「整个窗口」的，不能取内容区被软键盘压矮之后的高度，见 `AppShell` 里取值的地方。
 */
enum class WindowShape { LeftDock, TopBars }

/** 高达到宽的这个倍数就算竖屏手机。方屏是 1:1，竖屏手机是 1.8~2.2 倍；中间那段（平板、折叠屏半开）归哪边都能用。 */
const val TALL_ASPECT = 1.2f

/**
 * 窗口是多少 dp 宽、多少 dp 高，该用哪种布局。
 * 用「高 ÷ 宽」比，不写成「高 ≥ 宽 × 倍数」：432÷360 这种正好 1.2 的算竖屏，乘法会差一个浮点数的尾数把它算到另一边去。
 */
fun windowShapeFor(widthDp: Float, heightDp: Float): WindowShape =
    if (widthDp > 0f && heightDp / widthDp >= TALL_ASPECT) WindowShape.TopBars else WindowShape.LeftDock

val LocalWindowShape = staticCompositionLocalOf { WindowShape.LeftDock }
