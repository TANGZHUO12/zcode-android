package com.tangzhuo.zcode

import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.ui.components.ZMarkdown
import com.tangzhuo.zcode.ui.composer.ComposerDraft
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 只在调试包里有的测试页，不出正式包。
 *
 *   am start -n com.tangzhuo.zcode.android/com.tangzhuo.zcode.DebugHarnessActivity --es mode table          表格渲染的样子
 *   am start -n com.tangzhuo.zcode.android/com.tangzhuo.zcode.DebugHarnessActivity --es mode ime             输入框（改动后的 ComposerDraft）
 *   am start -n com.tangzhuo.zcode.android/com.tangzhuo.zcode.DebugHarnessActivity --es mode ime --ez legacy true   输入框（改动前的写法，复现问题）
 *
 * 输入框那一页和 Composer.kt 里的接法一样：BasicTextField + draft.onValueChange + 相同的 keyboardOptions。
 * 每次内容变化打一行日志（标签 ZcIme）：正文、组合区、选区。
 */
class DebugHarnessActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val mode = intent.getStringExtra("mode") ?: "table"
        val legacy = intent.getBooleanExtra("legacy", false)
        setContent {
            ZCodeTheme {
                when (mode) {
                    "ime" -> ImeHarness(legacy)
                    else -> TableHarness()
                }
            }
        }
    }
}

/** 改动前的写法：写回去时不带组合区。 */
private class LegacyDraft {
    var value by mutableStateOf(TextFieldValue("", TextRange(0)))
        private set

    fun onValueChange(next: TextFieldValue) {
        if (next == value) return
        value = TextFieldValue(next.text, next.selection)
    }
}

@Composable
private fun ImeHarness(legacy: Boolean) {
    val fixed = remember { ComposerDraft() }
    val old = remember { LegacyDraft() }
    val value = if (legacy) old.value else fixed.value
    val onChange: (TextFieldValue) -> Unit = { if (legacy) old.onValueChange(it) else fixed.onValueChange(it) }
    val focus = remember { FocusRequester() }
    val color = MaterialTheme.colorScheme.onSurface
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(value) {
        Log.i("ZcIme", "legacy=$legacy text=[${value.text}] composition=${value.composition} selection=${value.selection}")
    }
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Text("输入框测试 · ${if (legacy) "改动前的写法" else "改动后的写法"}", style = ZCodeType.uiCaption)
        Spacer(Modifier.height(8.dp))
        BasicTextField(
            value = value,
            onValueChange = onChange,
            textStyle = ZCodeType.body.copy(color = color),
            cursorBrush = SolidColor(color),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Default),
            modifier = Modifier.fillMaxWidth().heightIn(min = 40.dp, max = 200.dp).focusRequester(focus).border(1.dp, Color.Gray),
        )
        Spacer(Modifier.height(12.dp))
        Text("正文：[${value.text}]", style = ZCodeType.uiCaption)
        Text("组合区：${value.composition}", style = ZCodeType.uiCaption)
        Text("选区：${value.selection}", style = ZCodeType.uiCaption)
    }
}

private const val SAMPLE_FIT = """
| 命令 | 作用 |
| --- | --- |
| `pnpm add x` | 装一个包 |
| `node a.js` | 运行脚本 |
"""

private const val SAMPLE_WRAP = """
| 功能 | 现在能不能用 | 怎么做 |
| --- | :---: | --- |
| 原生 npm 包 | 能，但做法要换 | 内置 esbuild 安卓版（+11.5MB），rollup 换成纯 wasm 版，再修文件护栏一处误伤——它会把 Vite、vitest 这种「往上层目录找配置文件」的工具拦崩 |
| 编译器工具 | 现在就能用一部分 | TypeScript 6、sucrase、Babel、webpack 都能直接装；缺的只有 esbuild。有个坑：`pnpm add typescript` 现在默认装 7.0，没有安卓版，要固定到 6.x |
| 图片处理 | 能 | 模型 `pnpm add jimp` 就能解码、旋转、缩放、压缩；更好的是 Python 加 Pillow（真机实测全过，代价是包体 +1.3MB） |
"""

private const val SAMPLE_WIDE = """
| 文件 | 路径 | 类型 | 谁在用 |
| --- | --- | --- | --- |
| libesbuild.so | /data/app/~~WbWyRmXS39X1WN97y7ctdg==/com.tangzhuo.zcode/lib/arm64/libesbuild.so | 独立程序 | Vite 的依赖预构建 |
| rollup.android-arm64.node | /data/user/0/com.tangzhuo.zcode/files/home/proj/node_modules/@rollup/rollup-android-arm64/rollup.android-arm64.node | 动态库 | Vite 的生产构建 |
"""

@Composable
private fun TableHarness() {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp)) {
        Text("① 内容少：表格按内容算宽度，多出来的空间分给各列", style = ZCodeType.uiCaption)
        Spacer(Modifier.height(6.dp))
        ZMarkdown(SAMPLE_FIT.trimIndent(), modifier = Modifier.width(360.dp))
        Spacer(Modifier.height(20.dp))
        Text("② 一格一整句话：列宽按内容算，放不下就让最宽的列换行，不显示省略号；写了 :---: 的列居中", style = ZCodeType.uiCaption)
        Spacer(Modifier.height(6.dp))
        ZMarkdown(SAMPLE_WRAP.trimIndent(), modifier = Modifier.width(360.dp))
        Spacer(Modifier.height(20.dp))
        Text("③ 每格里都是不可断开的长路径：压到最窄还放不下，整张表横向滚动", style = ZCodeType.uiCaption)
        Spacer(Modifier.height(6.dp))
        ZMarkdown(SAMPLE_WIDE.trimIndent(), modifier = Modifier.width(360.dp))
        Spacer(Modifier.height(20.dp))
    }
}
