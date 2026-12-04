package com.tangzhuo.zcode.ui.icons

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * 主内容区下半部分面板的开关键图标（用户 2026-12-04 定，`docs/01` 第 42 条）。
 * 桌面版的面板在右侧，它的开关键画的是「往左拉」；这里的面板在下面，所以自己画一个「往上拉」：
 * 上面一个朝上的箭头，下面一条是面板。不在生成的 ZIcons.kt 里（那个文件是脚本从 lucide 生成的）。
 */
val PanelBottomIcon: ImageVector by lazy {
    ImageVector.Builder(name = "panel-bottom", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).apply {
        path(fill = null, stroke = SolidColor(Color.Black), strokeLineWidth = 1.5f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round) {
            moveTo(5f, 15f); horizontalLineTo(19f); verticalLineTo(19f); horizontalLineTo(5f); close()
        }
        path(fill = null, stroke = SolidColor(Color.Black), strokeLineWidth = 1.5f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round) {
            moveTo(12f, 12f); verticalLineTo(4f)
            moveTo(8.5f, 7.5f); lineTo(12f, 4f); lineTo(15.5f, 7.5f)
        }
    }.build()
}
