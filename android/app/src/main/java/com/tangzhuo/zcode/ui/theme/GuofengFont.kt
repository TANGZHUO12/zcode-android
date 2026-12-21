package com.tangzhuo.zcode.ui.theme

import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.tangzhuo.zcode.R

/**
 * 新国风体的字（1.7.6「国风简约」；设置里的显示名是「新国风体」，真实字体是霞鹜文楷 GB / LXGW WenKai GB，
 * SIL OFL 1.1，见 `docs/licenses`）。英文、数字、标点和中文共用这一套字，资源由字体流水线从官方文件整理而来
 * （`res/font/zcode_guofeng_regular.ttf`、`zcode_guofeng_medium.ttf`）。
 *
 * 和涂鸦体只有 Regular 不同，这里把真实的 Medium 文件同时挂到 Medium 和 SemiBold 两档：界面里「半粗」的标题和标签
 * 用 Medium 的字形，不靠系统合成假粗（`ZCodeType` 对非涂鸦体保留真实字重，见 Theme.kt）。
 */
val GuofengDisplay = FontFamily(
    Font(R.font.zcode_guofeng_regular, FontWeight.Normal),
    Font(R.font.zcode_guofeng_medium, FontWeight.Medium),
    Font(R.font.zcode_guofeng_medium, FontWeight.SemiBold),
)
