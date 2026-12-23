package com.tangzhuo.zcode.ui.components

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import androidx.compose.ui.unit.Dp
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.theme.LocalArtStyle

/**
 * 应用内品牌变体的资源映射（两张都是 LibTV 生成的「涂鸦打工人」安全帽+画笔母题图，像素与旧 Z 徽章彻底无关）：
 * - 时尚涂鸦（[ArtStyle.Doodle]）→ `brand_variant_doodle`（马克笔涂鸦小人贴纸，与 doodle_* 图标同风格）；
 * - 水彩极简（[ArtStyle.Watercolor]）→ `brand_variant_watercolor`（细墨线 + 朱红/玉绿淡彩晕染，与该风格清爽按钮/图标协调）。
 *
 * 和 DoodleImage 一样对 [ArtStyle] 穷尽 `when`、不加 `else`：以后新增美术风格时编译期必须补对应变体。
 */
@DrawableRes
fun brandVariantRes(style: ArtStyle): Int = when (style) {
    ArtStyle.Doodle -> R.drawable.brand_variant_doodle
    ArtStyle.Watercolor -> R.drawable.brand_variant_watercolor
}

/** 当前美术风格对应的「涂鸦打工人」应用内品牌变体（登录页、个人中心、空白页水印共用）。 */
@Composable
fun BrandVariantImage(size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val painter = painterResource(brandVariantRes(LocalArtStyle.current))
    Image(painter = painter, contentDescription = contentDescription, contentScale = ContentScale.Fit, modifier = modifier.size(size))
}

/** 空白页问候语背后的低透明度品牌变体水印（替代旧的大 Z 线框水印）。 */
@Composable
fun BrandVariantWatermark(modifier: Modifier = Modifier) {
    val dark = LocalResolvedArtStyle.current.dark
    Image(
        painter = painterResource(brandVariantRes(LocalArtStyle.current)),
        contentDescription = null,
        contentScale = ContentScale.Fit,
        alpha = if (dark) 0.22f else 0.18f,
        modifier = modifier,
    )
}

/** 启动/通知/桌面共用的通用品牌标（能同时搭配两套美术风格）。 */
@Composable
fun UniversalBrandMark(size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val painter = painterResource(R.drawable.brand_mark)
    Image(painter = painter, contentDescription = contentDescription, contentScale = ContentScale.Fit, modifier = modifier.size(size))
}
