package com.tangzhuo.zcode.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit

/**
 * 两档尺寸：同一个 APK 同时适配 Q25 和 P26（用户 2026-12-05 定）。
 *
 * 两台屏都是 3.5 英寸见方，但显示密度不一样：P26 是 1440×1440、416dpi，换算成布局单位约 554dp 见方；
 * Q25 是 720×720、物理 208dpi 而系统把显示密度覆盖成了 232dpi，约 497dp 见方。同样一个 dp，在 Q25 上占的像素
 * 换算回物理长度比在 P26 上长一成（232 / 208 ≈ 1.115）。所以按窗口短边分两档：
 *
 * - 不到 520dp：Q25 这一档，尺寸用基准值（倍数 1）；
 * - 520dp 及以上：P26 这一档，尺寸放大一成（倍数 1.1），两台上 dock、图标、顶条、标签页的实际物理大小就一样了。
 *
 * 只有「外壳的尺寸」跟着档位走（[Dp.scaled]、[TextUnit.scaled]）：dock 的宽和图标、各页顶条和标签页的高度、图标的大小。
 * 文字的字号不跟着走——那是用户在「设置 → 外观」里自己调的；细线、留白、手绘抖动的幅度也不放大。
 * 判断只看窗口的实际大小，不看型号（P26 把自己的型号也报成 Q25）。
 */
val LocalUiScale = staticCompositionLocalOf { 1f }

/** 到了这个宽度（dp）算 P26 那一档。 */
const val REGULAR_MIN_WIDTH_DP = 520f

/** P26 那一档的放大倍数：两台的物理长度之比。 */
const val REGULAR_SCALE = 1.1f

/** 窗口短边是多少 dp，该用几倍的尺寸。 */
fun uiScaleFor(shortSideDp: Float): Float = if (shortSideDp >= REGULAR_MIN_WIDTH_DP) REGULAR_SCALE else 1f

/** 按当前档位放大的尺寸。 */
@Composable
fun Dp.scaled(): Dp = this * LocalUiScale.current

/** 按当前档位放大的字号（只给外壳上那几处不是用户调的字用）。 */
@Composable
fun TextUnit.scaled(): TextUnit = this * LocalUiScale.current
