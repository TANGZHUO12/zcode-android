package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch

/**
 * 设置 → CLI（1.6.6）。用户 2026-12-13 定的分工：
 *
 * - **装**：在对话里让模型装（它手里有 `cli_install`，装完立刻能用）。**这里没有安装入口**。
 * - **看**：已装的工具、版本、占用、凭据和缓存占多少、装的时间；还有能装但没装的那些（只是说明，没有按钮）。
 * - **删**：每个已装的都能删。**必须真删**——程序目录、注册表里那一条、它自己的家（登录凭据和缓存）一起删干净，
 *   删完模型那边立刻用不了。删之前二次确认，说明会失去什么（登录要重做）。
 * - **清除登录凭据**：只删它的家（`files/cli-home/<名字>`），程序留着；删之前二次确认，说明「会退出登录、清掉缓存，
 *   程序还在，要重新登录」。
 *
 * 为什么装不在这里：装的动作要往 `files/cli` 里写，那是护栏的受保护目录，界面进程也写不进去；
 * 引擎进程里那个服务负责装，模型经 MCP 工具调它。界面只走「看」「清除登录凭据」「删」三条接口（engine/cli/http.mjs）。
 */
@Composable
internal fun CliSection(model: AppModel) {
    val ready = model.engine.state.collectAsState().value as? EngineState.Ready
    val state by model.cli.state.collectAsState()
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf<String?>(null) }
    var confirmClear by remember { mutableStateOf<String?>(null) }

    // 进页面读一次；引擎重启（端口变了）也重读。上一次留下的提示语（「已删除…」）顺手清掉，别留到下次进来看。
    LaunchedEffect(ready?.cliPort) {
        model.cli.clearNotice()
        if (ready != null) model.cli.load(ready.cliPort, ready.cliToken)
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth().padding(12.dp)) {
        // 这一栏的定位：只负责看和删
        Column(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ZCodeTheme.colors.card).padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text("这里是已装的命令行工具", style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(
                "装工具在对话里让模型装就行（比如「装个 libtv」），装完当场能用，不用来这里。这里只负责看、清除登录凭据和删。",
                style = ZCodeType.uiSm,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "每个工具装在 App 自己的目录里，登录凭据存在它自己的家里——模型读不到。可以只清除登录凭据（程序留着），" +
                    "也可以整个删掉；删掉会把凭据一起清掉，下次要重新登录。",
                style = ZCodeType.uiXs,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        state.error?.let { message ->
            Text(message, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error)
        }
        state.notice?.let { message ->
            Text(message, style = ZCodeType.uiSm, color = ZCodeTheme.colors.success)
        }

        Text("已装", style = ZCodeType.uiBaseSemiBold, color = MaterialTheme.colorScheme.onSurface)
        if (state.loading && state.tools.isEmpty()) {
            Text("正在读…", style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else if (state.tools.isEmpty() && state.broken.isEmpty()) {
            Text(
                "还没有装任何工具。在对话里让模型装一个（它能装的清单在下面）——装完这里就会出现，也能在这里删。",
                style = ZCodeType.uiSm,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        state.tools.forEach { tool ->
            val busy = tool.name in state.busy
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ZCodeTheme.colors.card).padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(tool.name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                        Text("v${tool.version}", style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            if (tool.kind == "glibc") "官方 Linux 版" else "安卓版",
                            style = ZCodeType.uiXs,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        "共 ${formatBytes(tool.bytes)}" +
                            " · " + (if (tool.homeBytes > 0) "凭据和缓存 ${formatBytes(tool.homeBytes)}" else "还没登录") +
                            (tool.installedAt?.let { " · 装于 ${it.take(10)}" } ?: ""),
                        style = ZCodeType.uiXs,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Column(
                    modifier = Modifier.padding(start = 8.dp),
                    horizontalAlignment = Alignment.End,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    ZButton(
                        "清除登录",
                        onClick = { confirmClear = tool.name },
                        // 没登录过（家里什么都没有）就没什么可清的：置灰，别让人白点。
                        enabled = !busy && tool.homeBytes > 0,
                    )
                    ZButton(
                        if (busy) "处理中…" else "删除",
                        onClick = { confirm = tool.name },
                        danger = true,
                        enabled = !busy,
                    )
                }
            }
        }

        // 注册表里有、目录已经不在了的（装坏了、或者被手工删过）：也给一个清掉的办法，别让它永远挂着。
        state.broken.forEach { name ->
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ZCodeTheme.colors.card).padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                    Text("程序文件已经不在了（装了一半，或者被删过），只剩一条记录", style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
                }
                ZButton(
                    "清除记录",
                    onClick = { confirm = name },
                    danger = true,
                    enabled = name !in state.busy,
                )
            }
        }

        if (state.available.isNotEmpty()) {
            ZDivider()
            Text("能装的（在对话里让模型装）", style = ZCodeType.uiBaseSemiBold, color = MaterialTheme.colorScheme.onSurface)
            state.available.forEach { item ->
                Column(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ZCodeTheme.colors.card).padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(item.name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                        Text("v${item.version}", style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(item.description, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(
                        "在对话里说「装个 ${item.name}」，模型会自己装好。",
                        style = ZCodeType.uiXs,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        if (confirm != null) {
            val name = confirm!!
            ConfirmDialog(
                title = "删除「$name」？",
                description = "会把它的程序、它的登录凭据和缓存一起删掉，删了要重新装、重新登录。工作区里的文件不受影响。",
                confirmLabel = "删除",
                onConfirm = {
                    confirm = null
                    scope.launch {
                        if (ready == null) {
                            model.cli.clearNotice()
                            return@launch
                        }
                        model.cli.remove(ready.cliPort, ready.cliToken, name)
                    }
                },
                onDismiss = { confirm = null },
            )
        }

        if (confirmClear != null) {
            val name = confirmClear!!
            ConfirmDialog(
                title = "清除「$name」的登录凭据？",
                description = "会退出登录、清掉它自己存的缓存。程序还在，不用重装，下次用要先重新登录。工作区里的文件不受影响。",
                confirmLabel = "清除",
                onConfirm = {
                    confirmClear = null
                    scope.launch {
                        if (ready == null) {
                            model.cli.clearNotice()
                            return@launch
                        }
                        model.cli.clearHome(ready.cliPort, ready.cliToken, name)
                    }
                },
                onDismiss = { confirmClear = null },
            )
        }
    }
}
