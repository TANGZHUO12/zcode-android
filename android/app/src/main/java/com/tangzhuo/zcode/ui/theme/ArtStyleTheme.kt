package com.tangzhuo.zcode.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/**
 * 共享主题的绘制辅助：形状轮廓转 Path、按当前 [ArtStyleSpec] 分发角色形状 / 表面 / 菜单 / 分隔线。
 * 所有浅深都从当前 [LocalResolvedArtStyle] 显式读出后传给 spec，不读任何 spec 上的全局字段。
 */

internal fun Shape.outlinePath(size: androidx.compose.ui.geometry.Size, direction: LayoutDirection, density: Density): Path =
    when (val outline = createOutline(size, direction, density)) {
        is Outline.Rectangle -> Path().apply { addRect(outline.rect) }
        is Outline.Rounded -> Path().apply { addRoundRect(outline.roundRect) }
        is Outline.Generic -> outline.path
    }

/** 给共享控件用的角色形状：由当前 [ArtStyleSpec] 提供（涂鸦保持调用方 [fallback]，水彩按形状尺寸保持圆/胶囊或盒子）。 */
@Composable
fun rememberArtStyleShape(radius: Dp, fallback: Shape): Shape {
    val artStyle = LocalArtStyle.current
    val spec = LocalArtStyleSpec.current
    return remember(artStyle, spec, radius, fallback) {
        spec.roleShape(radius, fallback)
    }
}

/**
 * 给一块表面铺当前主题的皮肤（卡片、对话框、菜单、输入框、按钮），共享控件统一从这里进。
 * 在内边距和点击之前调用，只改绘制，不改尺寸和内边距。
 */
@Composable
fun Modifier.artSurface(
    surface: ArtSurface,
    shape: Shape,
    fill: Color,
    border: Color? = null,
    borderWidth: Dp = 1.1.dp,
    echo: Color? = null,
    state: ArtSurfaceState = ArtSurfaceState.Default,
): Modifier {
    val spec = LocalArtStyleSpec.current
    val dark = LocalResolvedArtStyle.current.dark
    return spec.surface(this, surface, shape, fill, border, borderWidth, echo, state, dark)
}

/** Material 菜单外壳里面内容层的皮肤，见 [ArtStyleSpec.menuContent]。放在菜单内容那层 Column 的最前面。 */
@Composable
fun Modifier.menuSkin(): Modifier {
    val dark = LocalResolvedArtStyle.current.dark
    return LocalArtStyleSpec.current.menuContent(this, dark)
}

/** 一条占满宽、固定 1dp 占位的细分隔线。 */
@Composable
fun Modifier.themedDivider(): Modifier {
    val dark = LocalResolvedArtStyle.current.dark
    return LocalArtStyleSpec.current.divider(this, MaterialTheme.colorScheme.outline, dark)
}
