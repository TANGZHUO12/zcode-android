package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec

/**
 * 画一个语义图标（LibTV 生成、处理成透明底贴图）。[size] 是显示的边长；图本身是正方形的。
 * 图标解析由当前主题的 [com.tangzhuo.zcode.ui.theme.ArtStyleSpec.icons] 提供：涂鸦是 doodle_* 资源，水彩是 watercolor_* 资源。
 * 共享控件只读契约，不自己按风格写 when 分支。
 */
@Composable
fun DoodleImage(icon: DoodleIcon, size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val painter = painterResource(LocalArtStyleSpec.current.icons.resolve(icon))
    Image(painter = painter, contentDescription = contentDescription, modifier = modifier.size(size))
}
