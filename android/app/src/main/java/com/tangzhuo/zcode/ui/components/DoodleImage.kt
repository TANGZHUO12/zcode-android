package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import com.tangzhuo.zcode.ui.icons.DoodleIcon

/** 画一个涂鸦风的图标（LibTV 生成、处理成贴纸的图）。[size] 是显示的边长；图本身是正方形的。 */
@Composable
fun DoodleImage(icon: DoodleIcon, size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val painter = painterResource(icon.res)
    Image(painter = painter, contentDescription = contentDescription, modifier = modifier.size(size))
}
