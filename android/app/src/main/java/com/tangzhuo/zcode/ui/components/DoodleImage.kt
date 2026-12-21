package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.theme.DoodleArtStyleSpec
import com.tangzhuo.zcode.ui.theme.GuofengArtStyleSpec
import com.tangzhuo.zcode.ui.theme.LocalArtStyle

/**
 * 画一个语义图标（LibTV 生成、处理成透明底贴图）。[size] 是显示的边长；图本身是正方形的。
 * 图标解析由当前主题的 [ArtStyleSpec] 提供：涂鸦原样使用 doodle_* 资源，国风简约使用 ukiyoe_* 资源
 * （枚举常量 [ArtStyle.Guofeng]，存储键 "ukiyoe"）。
 *
 * 这里对 [ArtStyle] 做穷尽 `when`，没有 `else` 兜底：新增第三种风格时编译期就会在这里暴露，
 * 不会静默回退到涂鸦图或国风图。
 */
@Composable
fun DoodleImage(icon: DoodleIcon, size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val res = when (LocalArtStyle.current) {
        ArtStyle.Doodle -> DoodleArtStyleSpec.icons.resolve(icon)
        ArtStyle.Guofeng -> GuofengArtStyleSpec.icons.resolve(icon)
    }
    val painter = painterResource(res)
    Image(painter = painter, contentDescription = contentDescription, modifier = modifier.size(size))
}
