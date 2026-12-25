package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import android.util.Log
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.layout.Measured
import androidx.compose.ui.layout.VerticalAlignmentLine
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZRadiusXl
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.artSurface
import androidx.compose.ui.draw.alpha
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.markerHighlight
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 设置页的通用部件，照上游 `settings/SettingsPageParts.tsx`、`components/ui/switch.tsx`、
 * `settings/SettingsSegmentedTabs.tsx`。
 */

/** SettingsCard 的 ColumnScope 接收者（现有调用点顶层都不用 weight/align，保持源码兼容）。 */
private object SettingsCardScope : ColumnScope {
    override fun Modifier.weight(weight: Float, fill: Boolean): Modifier = this
    override fun Modifier.align(alignment: Alignment.Horizontal): Modifier = this
    override fun Modifier.alignBy(alignmentLine: VerticalAlignmentLine): Modifier = this
    override fun Modifier.alignBy(alignmentLineBlock: (Measured) -> Int): Modifier = this
}

/**
 * 卡片（上游 SettingsGroupCard）：统一走主题的 [ArtSurface.Card] 表面契约（涂鸦是卡片底 + 墨线框，水彩是卡片外框贴图或兜底纸面）。
 * 相邻子项之间留固定 1dp 空档，并在空档里调用 [com.tangzhuo.zcode.ui.theme.ArtStyleSpec.drawRowDivider] 画当前主题的行分隔线——
 * 不再拿 `MaterialTheme.colorScheme.outline` 铺满卡片底靠行间距露色（那会让水彩整卡底变成深线色、分隔线过深、外框被行底色盖住）。
 */
@Composable
fun SettingsCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val cardColor = ZCodeTheme.colors.card
    val shape = rememberSketchShape(12.dp, seed = 10, wobble = 0.8.dp)
    val resolved = LocalResolvedArtStyle.current
    val gapPx = with(LocalDensity.current) { 1.dp.roundToPx() }
    val gapCenters = remember { mutableListOf<Float>() }
    Layout(
        content = { SettingsCardScope.content() },
        modifier = modifier
            .fillMaxWidth()
            .artSurface(
                surface = ArtSurface.Card,
                shape = shape,
                fill = cardColor,
                border = DoodleTheme.colors.inkSoft,
                borderWidth = 1.1.dp,
            )
            .drawBehind {
                for (top in gapCenters) {
                    resolved.spec.drawRowDivider(this, resolved, top, gapPx.toFloat())
                }
            },
        measurePolicy = MeasurePolicy { measurables, constraints ->
            val childConstraints = constraints.copy(minWidth = 0, minHeight = 0)
            val placeables = measurables.map { it.measure(childConstraints) }
            val width = (placeables.maxOfOrNull { it.width } ?: 0).coerceIn(constraints.minWidth, constraints.maxWidth)
            val contentHeight = placeables.sumOf { it.height } + gapPx * (placeables.size - 1).coerceAtLeast(0)
            val height = contentHeight.coerceIn(constraints.minHeight, constraints.maxHeight)
            layout(width, height) {
                gapCenters.clear()
                var y = 0
                placeables.forEachIndexed { index, placeable ->
                    placeable.placeRelative(0, y)
                    y += placeable.height
                    if (index < placeables.lastIndex) {
                        gapCenters += y.toFloat()
                        y += gapPx
                    }
                }
            }
        },
    )
}

/**
 * 卡片里的一行设置（上游 SettingsRow）：标题、说明，右边是控件。
 * 手机上宽度不够，[wide] 的控件（输入框、下拉框）换到文字下面靠右；开关、短按钮留在同一行的右侧
 * （上游窄屏 compact-web 的规则）。
 *
 * [detail] 是挂在整行下面的补充内容（上游 SettingsRow 的 detail，比如「有未保存的修改」这类提示），
 * 只有这一行自己的状态需要提醒时才传。
 */
@Composable
fun SettingsRow(
    title: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    wide: Boolean = false,
    detail: (@Composable () -> Unit)? = null,
    control: @Composable RowScope.() -> Unit,
) {
    val card = ZCodeTheme.colors.card
    val text: @Composable () -> Unit = {
        Column {
            Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            if (description != null) {
                Text(description, style = ZCodeType.uiBase.copy(lineHeight = 24.sp), color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(top = 4.dp))
            }
        }
    }
    Column(modifier.fillMaxWidth().background(card)) {
        if (wide) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                text()
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically, content = control)
            }
        } else {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Box(Modifier.weight(1f)) { text() }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = control)
            }
        }
        if (detail != null) Box(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) { detail() }
    }
}

/**
 * 一个分区的内容区（上游 SettingsPage 的正文）：可滚动，左右各留 16；顶部是分区标题（24 号半粗，旁边可以带徽标
 * 和右侧的操作），往下是各张卡片，卡片之间隔 32。进入时重读一遍设置：别处也会改设置。
 * 快照还没到时显示「加载中...」；没读到、手里又没有旧快照时显示原因和「重试」。
 *
 * [needsSettings]：这一页要不要等服务端的设置快照。个性化页编辑的是一个文件、不读设置，传 false。
 */
@Composable
fun SettingsSectionFrame(
    model: AppModel,
    title: String,
    modifier: Modifier = Modifier,
    badge: String? = null,
    description: String? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
    needsSettings: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) {
    val settings by model.settings.settings.collectAsStateWithLifecycle()
    val loading by model.settings.loading.collectAsStateWithLifecycle()
    val error by model.settings.error.collectAsStateWithLifecycle()
    val engineState by model.engine.state.collectAsStateWithLifecycle()
    if (needsSettings) LaunchedEffect(Unit) { model.settings.refresh() }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val spec = LocalArtStyleSpec.current
    val badgeShape = rememberArtStyleShape(ZSizes.radiusMd, ZRadiusMd)
    Column(modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, style = ZCodeType.settingsTitle, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (badge != null) {
                Text(
                    badge,
                    style = ZCodeType.uiXs.copy(fontWeight = FontWeight.SemiBold),
                    color = material.onSurface,
                    maxLines = 1,
                    modifier = Modifier.border(1.dp, material.outline, badgeShape).padding(horizontal = 8.dp, vertical = 3.dp),
                )
            }
            if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
        }
        description?.let { Text(it, style = ZCodeType.uiBase, color = colors.foregroundSubtle) }
        // 引擎启动失败（含熔断后不再自动重启 / 内层 FGS 拒绝）：即使设置快照还没拉到，也在每个设置页显示原因与手动重试。
        val engineFailureReason = when (val es = engineState) {
            is EngineState.Failed -> es.reason
            is EngineState.Down -> if (!es.autoRestart) es.reason else null
            else -> null
        }
        if (engineFailureReason != null) {
            SettingsErrorCard(
                message = StringsSettings.ENGINE_FAILED_REASON.replace("{reason}", engineFailureReason),
                onRetry = { model.engine.retry() },
            )
        }
        when {
            !needsSettings || settings != null -> Column(verticalArrangement = Arrangement.spacedBy(32.dp), content = content)
            loading -> Row(Modifier.padding(vertical = 24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                spec.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                Text(Zh.COMMON_LOADING, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }

            error != null -> error?.let { SettingsErrorCard(it) { model.settings.refresh() } }
            // 还没开始读（刚连上）：先给一个「加载中」的卡片占位，免得整页空白。
            else -> PlanLoadingCard()
        }
    }
}

/**
 * 出错的卡片（上游的 Alert）：一句话说明原因，右边可以带「重试」（[onRetry] 为空就没有按钮）。
 */
@Composable
fun SettingsErrorCard(message: String, modifier: Modifier = Modifier, onRetry: (() -> Unit)? = null) {
    val rounded = rememberSketchShape(12.dp, seed = 10, wobble = 0.8.dp)
    Row(
        modifier
            .fillMaxWidth()
            .artSurface(
                surface = ArtSurface.Card,
                shape = rounded,
                fill = ZCodeTheme.colors.surface,
                border = DoodleTheme.colors.inkSoft,
                borderWidth = 1.1.dp,
            )
            .padding(start = 16.dp, top = 12.dp, end = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(message, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
        if (onRetry != null) ZButton(Zh.COMMON_RETRY, outline = true, onClick = onRetry)
    }
}

/**
 * 改一项设置，失败时把原因提示给用户。上游只在个别项上有失败提示，这里每一项都提示，免得没改成却看不出来。
 * [errorMessage] 是这项设置自己的失败文案；不传就把服务端的原因直接显示出来。
 */
fun CoroutineScope.saveSetting(model: AppModel, patch: JsonObject, errorMessage: String? = null): Job = launch {
    try {
        model.settings.update(patch)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        Log.w("SettingsParts", "update settings failed", error)
        model.store.notify(Notice.Message(errorMessage ?: error.message ?: error.toString()))
    }
}

/** 刷新按钮（上游 SettingsResourceHeaderActions 里的刷新）：28 的方框按钮；刷新中换成转圈、点不动。 */
@Composable
fun SettingsRefreshButton(refreshing: Boolean, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val spec = LocalArtStyleSpec.current
    val shape = rememberArtStyleShape(ZSizes.radiusLg, ZRadius)
    Box(
        Modifier
            .size(28.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(shape)
            .sketchBorder(shape, DoodleTheme.colors.ink, width = 1.1.dp)
            .zClickable(enabled = enabled && !refreshing, shape = shape, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (refreshing) {
            spec.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 16.dp, 1.5.dp)
        } else {
            Icon(ZIcons.RefreshCcw, contentDescription = label, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
        }
    }
}

/** 徽标（上游 SettingsBadge）：浅底色的小标签，放在标题旁边。 */
@Composable
fun SettingsBadge(text: String, modifier: Modifier = Modifier) {
    val shape = rememberArtStyleShape(ZSizes.radiusMd, ZRadiusMd)
    Text(
        text,
        style = ZCodeType.uiBaseMedium,
        color = ZCodeTheme.colors.foregroundSubtle,
        maxLines = 1,
        modifier = modifier.clip(shape).background(ZCodeTheme.colors.surface).padding(horizontal = 10.dp, vertical = 4.dp),
    )
}

/**
 * 开关（上游 Switch）：默认尺寸轨道 32×18、滑块 16；[small] 是 28×16、滑块 14（模型行上的那种）。
 * 四个方向各留 12 / 8 的点按区，触屏上好点。
 */
@Composable
fun ZSwitch(checked: Boolean, onCheckedChange: (Boolean) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, small: Boolean = false) {
    val roles = LocalResolvedArtStyle.current.roles
    val trackWidth = if (small) 28.dp else 32.dp
    val trackHeight = if (small) 16.dp else 18.dp
    val thumb = if (small) 14.dp else 16.dp
    val offset by animateDpAsState(if (checked) trackWidth - thumb - 2.dp else 0.dp, label = "thumb")
    // 涂鸦皮肤：轨道是手画的一道，开着时是雾霭蓝的一笔，关着时是一道淡墨；滑块是一小团纸色。
    // 国风：切角轨道，开着是玉绿、关着是墨线；滑块是一方小印（浅色纸/深色墨夜），对比度 ≥ 3。
    val trackShape = rememberSketchShape(9.dp, seed = 11, wobble = 0.4.dp)
    val thumbShape = rememberArtStyleShape(4.dp, CircleShape)
    val trackColor = if (checked) roles.switchTrackOn else roles.switchTrackOff
    val thumbColor = roles.switchThumb
    Box(
        modifier
            .zClickable(enabled = enabled, role = Role.Switch, shape = CircleShape) { onCheckedChange(!checked) }
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Box(
            Modifier.size(trackWidth, trackHeight).alpha(if (enabled) 1f else 0.4f).clip(trackShape)
                .background(trackColor)
                .padding(1.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            Box(Modifier.size(thumb).offset(x = offset).clip(thumbShape).background(thumbColor))
        }
    }
}

/** 分段切换（上游 SettingsSegmentedTabs）：高 32 的胶囊底，选中的一段是背景色加圆角。 */
@Composable
fun <T> SettingsSegmentedTabs(items: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    val roles = LocalResolvedArtStyle.current.roles
    // 涂鸦皮肤：外框是手画的一道，选中的那一段背后划了一道马克笔。
    // 国风：外框是切角墨线，选中段是干净的朱砂底 + 朱红字。
    val frame = rememberSketchShape(16.dp, seed = 12, wobble = 0.5.dp)
    val segment = rememberSketchShape(14.dp, seed = 13, wobble = 0.5.dp)
    Row(modifier.clip(frame).background(ZCodeTheme.colors.surface).sketchBorder(frame, DoodleTheme.colors.inkSoft, width = 1.dp).padding(2.dp)) {
        items.forEach { item ->
            val active = item == selected
            val activeColor = roles.activeTabText
            Text(
                label(item),
                style = ZCodeType.uiBaseMedium,
                color = if (active) activeColor else ZCodeTheme.colors.foregroundSubtle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .clip(segment)
                    .then(if (active) Modifier.markerHighlight(roles.activeTabFill) else Modifier)
                    .zClickable(shape = segment) { onSelect(item) }
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
    }
}
