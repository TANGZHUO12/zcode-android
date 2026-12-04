package com.tangzhuo.zcode.ui.panel

import kotlin.math.max
import kotlin.math.min

/**
 * 树图的排布（squarified treemap，Bruls 等人 2000 年的算法，也是 d3-hierarchy 的默认做法）：
 * 把一组带权重的方块铺进一个矩形，让每个方块的长宽比尽量接近 1。
 *
 * 做法：方块按权重从大到小，沿着矩形较短的那条边一行一行地铺；每往一行里加一个方块都比较一下，
 * 这一行最差的那个长宽比有没有变好，变差了就把这一行定下来、从剩下的矩形里重新起一行。
 * 这里只是纯计算，画法和数据见 TreemappingPane。
 */

/** 区域里的一个矩形（单位由调用方定，dp 或像素）。 */
internal data class TreeMapBox(val left: Float, val top: Float, val width: Float, val height: Float) {
    val area: Float get() = width * height
}

/**
 * 把 [weights] 铺进 [bounds]。返回的矩形和 [weights] 一一对应（顺序不变）。
 * 权重就是面积：按权重占全部权重的比例分 [bounds] 的面积。权重不大于 0 的方块宽高都是 0。
 */
internal fun squarifyLayout(weights: List<Double>, bounds: TreeMapBox): List<TreeMapBox> {
    if (weights.isEmpty()) return emptyList()
    val total = weights.filter { it > 0 && it.isFinite() }.sum()
    val none = TreeMapBox(bounds.left, bounds.top, 0f, 0f)
    if (total <= 0 || bounds.width <= 0f || bounds.height <= 0f) return weights.map { none }

    // 面积：权重换算成 bounds 里的实际面积。
    val areas = weights.map { if (it > 0 && it.isFinite()) (it / total * bounds.area).toFloat() else 0f }
    val result = arrayOfNulls<TreeMapBox>(weights.size)
    val order = weights.indices.filter { areas[it] > 0f }.sortedByDescending { areas[it] }
    var rest = bounds
    var row = mutableListOf<Int>()
    var start = 0
    while (start < order.size) {
        val next = order[start]
        if (row.isEmpty() || worstRatio(row, areas, rest) >= worstRatio(row + next, areas, rest)) {
            row += next
            start++
            continue
        }
        layRow(row, areas, rest, result)
        rest = remainder(row, areas, rest)
        row = mutableListOf()
    }
    layRow(row, areas, rest, result)
    return result.map { it ?: none }
}

/** 一行铺下去之后最差的那个长宽比（越小越方正）。 */
private fun worstRatio(row: List<Int>, areas: List<Float>, box: TreeMapBox): Float {
    val short = min(box.width, box.height)
    if (short <= 0f || row.isEmpty()) return Float.MAX_VALUE
    val sum = row.sumOf { areas[it].toDouble() }.toFloat()
    val largest = row.maxOf { areas[it] }
    val smallest = row.minOf { areas[it] }
    if (sum <= 0f || smallest <= 0f) return Float.MAX_VALUE
    return max(short * short * largest / (sum * sum), sum * sum / (short * short * smallest))
}

/** 这一行沿矩形较短的那条边铺开。 */
private fun layRow(row: List<Int>, areas: List<Float>, box: TreeMapBox, result: Array<TreeMapBox?>) {
    if (row.isEmpty()) return
    val sum = row.sumOf { areas[it].toDouble() }.toFloat()
    if (sum <= 0f) {
        for (index in row) result[index] = TreeMapBox(box.left, box.top, 0f, 0f)
        return
    }
    var offset = 0f
    for (index in row) {
        val length = areas[index] / sum
        result[index] = if (box.width >= box.height) {
            // 短边是高：这一行竖着排，占左边宽 sum / height 的一列。
            val columnWidth = sum / box.height
            TreeMapBox(box.left, box.top + offset * box.height, columnWidth, length * box.height)
        } else {
            // 短边是宽：这一行横着排，占上边高 sum / width 的一行。
            val rowHeight = sum / box.width
            TreeMapBox(box.left + offset * box.width, box.top, length * box.width, rowHeight)
        }
        offset += length
    }
}

/** 铺完一行之后剩下的矩形。 */
private fun remainder(row: List<Int>, areas: List<Float>, box: TreeMapBox): TreeMapBox {
    val sum = row.sumOf { areas[it].toDouble() }.toFloat()
    return if (box.width >= box.height) {
        val columnWidth = min(sum / box.height, box.width)
        TreeMapBox(box.left + columnWidth, box.top, box.width - columnWidth, box.height)
    } else {
        val rowHeight = min(sum / box.width, box.height)
        TreeMapBox(box.left, box.top + rowHeight, box.width, box.height - rowHeight)
    }
}
