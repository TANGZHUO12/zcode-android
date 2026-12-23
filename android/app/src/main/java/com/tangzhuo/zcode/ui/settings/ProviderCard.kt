package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZLinkButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ProviderLogos
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle

/** 上游 MODEL_PROVIDER_TEXT_IDLE_TRIGGER_MS：输入停下来这么久就自动保存。 */
private const val IDLE_SAVE_MS = 1_200L

/** 服务商图标（上游 ProviderLogo）：按配置里的 `logo.key` 找 ZCode 内置的图标，没有素材就回退成通用的盒子图标。 */
@Composable
internal fun ProviderLogo(logo: JsonObject?, modifier: Modifier = Modifier) {
    val key = logo?.str("key")?.takeIf { logo?.str("type") == "builtin" }
    val dark = ZCodeTheme.colors.isDark
    val vector = when (key) {
        "bigmodel" -> ProviderLogos.Bigmodel
        "openrouter" -> if (dark) ProviderLogos.OpenrouterDark else ProviderLogos.Openrouter
        "opencode" -> if (dark) ProviderLogos.OpencodeDark else ProviderLogos.Opencode
        else -> null
    }
    val bitmap = key?.let(ProviderLogos::bitmapRes) ?: 0
    when {
        vector != null -> Image(vector, contentDescription = null, modifier)
        bitmap != 0 -> Image(painterResource(bitmap), contentDescription = null, modifier, contentScale = ContentScale.Fit)
        else -> Icon(ZIcons.Package, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = modifier)
    }
}

/** 状态点（上游 ProviderStatusIndicator）：8 的实心圆。没启用是最淡的颜色，能用的绿色，其余警告色。 */
@Composable
internal fun ProviderStatusDot(provider: JsonObject?, modifier: Modifier = Modifier) {
    // 没有可看的服务商时什么都不画。
    if (provider == null) return
    val colors = ZCodeTheme.colors
    val color = when {
        provider?.bool("enabled", true) == false -> colors.foregroundSubtlest
        provider?.bool("executable") == true -> colors.success
        else -> colors.warning
    }
    Box(modifier.size(8.dp).clip(rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))).background(color))
}

/** 字段上方的小标题（上游 `mb-1 block text-ui-base text-foreground-subtle`）。 */
@Composable
private fun FieldLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = modifier.padding(bottom = 4.dp))
}

/** 只读的值（预置服务商的接口地址和格式）：边框盒子，右边一把小锁，空值显示「-」。 */
@Composable
private fun ReadOnlyValue(label: String, value: String) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 32.dp)
            .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .background(ZCodeTheme.colors.card)
            .border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(value.ifBlank { "-" }, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
        Icon(ZIcons.LockKeyhole, contentDescription = Zh.SETTINGS_MODEL_PROVIDER_READ_ONLY_FIELD.replace("{field}", label), tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(14.dp))
    }
}

/** 没有模型时的空态：虚线框、信息图标和一句说明。 */
@Composable
private fun EmptyModels() {
    val outline = MaterialTheme.colorScheme.outline
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = 4.dp)
            .height(48.dp)
            .drawBehind {
                drawRoundRect(
                    outline,
                    style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(5f, 4f))),
                    cornerRadius = CornerRadius(8.dp.toPx()),
                )
            }
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(ZIcons.Info, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
        Text(Zh.SETTINGS_MODEL_PROVIDER_MODELS_EMPTY, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

/** 行上的小图标按钮：24×24 的点按区里一个 14 的图标；[loading] 时换成转圈、点不动。 */
@Composable
private fun RowIcon(icon: ImageVector, label: String, enabled: Boolean, loading: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(enabled = enabled && !loading, shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)), onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 14.dp, 1.5.dp)
        else Icon(icon, contentDescription = label, tint = ZCodeTheme.colors.foregroundSubtle.copy(alpha = if (enabled) 1f else 0.4f), modifier = Modifier.size(14.dp))
    }
}

/** 徽标（上下文窗口、视觉）：20 高的小标签，浅底色加一圈边。 */
@Composable
private fun Badge(text: String, modifier: Modifier = Modifier, mono: Boolean = false) {
    val shape = rememberArtStyleShape(if (mono) 6.dp else 10.dp, RoundedCornerShape(if (mono) 6.dp else 10.dp))
    Text(
        text,
        style = if (mono) ZCodeType.uiSm.copy(fontFamily = ZCodeType.mono) else ZCodeType.uiXs.copy(fontWeight = FontWeight.Medium),
        color = ZCodeTheme.colors.foregroundSubtle,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.height(20.dp).clip(shape).background(ZCodeTheme.colors.surface).border(1.dp, MaterialTheme.colorScheme.outline, shape).padding(horizontal = if (mono) 6.dp else 4.dp),
    )
}

/**
 * 服务商详情卡（上游 `InlineEditableProviderCard` 和 `ProviderCardSections`）。从上到下：
 * 头部（图标、名称、启用开关、「更多」菜单）、[statusSection]（套餐的状态卡）、连接区（Base URL、API 格式）、
 * API Key、模型区。
 *
 * 改动都是自动保存的：输入停下来 1.2 秒、失去焦点、换下拉选项时保存；名称只在确认后保存（上游的规则：
 * 正在输入的名字不算数）。进行中的操作和结果用 [feedback] 显示在详情底部。
 *
 * @param headerVisible 名称显示在卡片头。一家的套餐页把名称放在页面头部，这里就不重复。
 * @param headerActionsVisible 头部右侧的启用开关和「更多」。
 * @param nameEditable 名称能不能改。预置的不能改（它的名字就是固定的 API Key 入口）。
 * @param readOnlyEndpoints 接口地址和格式只读。预置的和套餐的都是只读。
 * @param onDelete 传了才有「删除」菜单项（自定义供应商才有）。
 */
@Composable
fun ProviderCard(
    model: AppModel,
    provider: JsonObject,
    feedback: FeedbackList,
    modifier: Modifier = Modifier,
    headerVisible: Boolean = true,
    headerActionsVisible: Boolean = true,
    nameEditable: Boolean = false,
    readOnlyEndpoints: Boolean = false,
    statusSection: (@Composable () -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
) {
    val store = model.providers
    val view = store.view.collectAsStateWithLifecycle().value
    val providerId = provider.str("providerId").orEmpty()
    val config = provider.sub("effectiveConfig") ?: jsonObj()
    val api = config.sub("api")
    val access = config.sub("access")
    val apiKeyAccess = isApiKeyAccess(access)
    val label = providerLabel(provider, view)
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val keyboard = LocalFocusManager.current

    var draft by remember(providerId) {
        mutableStateOf(
            ProviderDraft(
                name = label,
                apiFormat = api?.str("type") ?: API_ANTHROPIC,
                baseUrl = api?.str("baseUrl").orEmpty(),
                apiKey = if (apiKeyAccess) access?.str("apiKey").orEmpty() else "",
            ),
        )
    }
    var savingSwitch by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    // 「添加 / 编辑模型」的弹窗：null 是关着，空串是添加，其余是正在编辑的模型 ID。
    var editing by remember { mutableStateOf<String?>(null) }
    var testing by remember { mutableStateOf<String?>(null) }

    /** 把表单和当前配置的差别存到服务端。没有改动就什么都不做。 */
    suspend fun save(nameConfirmed: Boolean, enabled: Boolean? = null) {
        val current = store.view.value?.objects("providers")?.firstOrNull { it.str("providerId") == providerId } ?: provider
        val save = resolveProviderDraftSave(current, draft, readOnlyEndpoints, nameConfirmed, enabled) ?: return
        val name = providerLabel(current, view)
        feedback.show(Feedback(SAVE_KEY, FeedbackKind.Pending, Zh.SETTINGS_MODEL_PROVIDER_PROVIDER_SAVING.replace("{provider}", name)))
        runCatching { store.saveProvider(providerId, save.first, save.second?.str("providerName"), save.second?.bool("enabled")) }
            .onSuccess { feedback.show(Feedback(SAVE_KEY, FeedbackKind.Success, Zh.SETTINGS_MODEL_PROVIDER_PROVIDER_SAVE_SUCCESS.replace("{provider}", name))) }
            .onFailure { feedback.show(Feedback(SAVE_KEY, FeedbackKind.Failure, Zh.SETTINGS_MODEL_PROVIDER_PROVIDER_SAVE_FAILURE.replace("{provider}", name).replace("{error}", it.message.orEmpty()))) }
    }

    fun launchSave(nameConfirmed: Boolean, enabled: Boolean? = null) = scope.launch { save(nameConfirmed, enabled) }

    // 输入停下来一会儿就保存（名称除外）。
    LaunchedEffect(draft.apiFormat, draft.baseUrl, draft.apiKey) {
        delay(IDLE_SAVE_MS)
        save(nameConfirmed = false)
    }

    fun finishRename() {
        renaming = false
        val next = draft.name.trim()
        // 空的或没变：不出错，悄悄改回原来的名字。
        if (next.isEmpty() || next == label) draft = draft.copy(name = label) else launchSave(nameConfirmed = true)
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (headerVisible) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ProviderLogo(config.sub("logo"), Modifier.size(20.dp))
                    if (renaming) {
                        var focusedOnce by remember { mutableStateOf(false) }
                        ZTextField(
                            value = draft.name,
                            onValueChange = { draft = draft.copy(name = it) },
                            // 键盘上的完成键只收起键盘，名字在失去焦点时提交。
                            onSearch = { keyboard.clearFocus() },
                            modifier = Modifier.weight(1f).onFocusChanged { state ->
                                if (state.isFocused) focusedOnce = true else if (focusedOnce) finishRename()
                            },
                        )
                    } else {
                        Text(label, style = ZCodeType.uiLg, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                // 账号套餐类的不用开关（能不能用取决于登录状态）。
                if (headerActionsVisible && access?.str("type") != "zhipu-account") {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ZSwitch(
                            checked = provider.bool("enabled", true),
                            enabled = !savingSwitch,
                            onCheckedChange = { value ->
                                savingSwitch = true
                                scope.launch {
                                    save(nameConfirmed = false, enabled = value)
                                    savingSwitch = false
                                }
                            },
                        )
                        if (nameEditable || onDelete != null) {
                            var menu by remember { mutableStateOf(false) }
                            Box {
                                Box(Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))) { menu = true }, contentAlignment = Alignment.Center) {
                                    Icon(ZIcons.Ellipsis, contentDescription = Zh.COMMON_MORE, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                                }
                                ZMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                    if (nameEditable) {
                                        ZMenuItem(Zh.SETTINGS_MODEL_PROVIDER_RENAME_PROVIDER, icon = ZIcons.Pencil) {
                                            menu = false
                                            renaming = true
                                        }
                                    }
                                    if (onDelete != null) {
                                        if (nameEditable) ZMenuDivider()
                                        ZMenuItem(Zh.SETTINGS_MODEL_PROVIDER_DELETE, danger = true, icon = ZIcons.Trash2) {
                                            menu = false
                                            confirmDelete = true
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        statusSection?.invoke()

        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // 连接区：Base URL、API 格式。
            Column {
                FieldLabel(Zh.SETTINGS_MODEL_PROVIDER_BASE_URL)
                if (readOnlyEndpoints) {
                    ReadOnlyValue(Zh.SETTINGS_MODEL_PROVIDER_BASE_URL, api?.str("baseUrl").orEmpty())
                } else {
                    ZTextField(
                        value = draft.baseUrl,
                        onValueChange = { draft = draft.copy(baseUrl = it) },
                        modifier = Modifier.fillMaxWidth().onFocusChanged { if (!it.isFocused) launchSave(nameConfirmed = false) },
                        placeholder = Zh.SETTINGS_MODEL_PROVIDER_BASE_URL_PLACEHOLDER,
                        mono = true,
                        onSearch = { keyboard.clearFocus() },
                    )
                }
            }
            Column {
                FieldLabel(Zh.SETTINGS_MODEL_PROVIDER_API_FORMAT)
                // 名字按当前语言取值：语言一变这个 remember 的键就变，跟着重取。
                val formats = remember(AppLanguage.current) { apiFormats() }
                val format = formats.firstOrNull { it.first == draft.apiFormat }
                if (readOnlyEndpoints) {
                    ReadOnlyValue(Zh.SETTINGS_MODEL_PROVIDER_API_FORMAT, format?.second ?: draft.apiFormat)
                } else {
                    ZSelect(
                        value = draft.apiFormat,
                        options = formats,
                        onSelect = {
                            draft = draft.copy(apiFormat = it)
                            // 换了格式立刻保存，不等失焦。
                            launchSave(nameConfirmed = false)
                        },
                    )
                }
            }

            // API Key：只有用 Key 认证的服务商才有这一栏。「获取 API Key」只在按模板创建、且模板给了控制台地址时出现。
            if (apiKeyAccess) {
                val managementUrl = access?.str("apiKeyManagementUrl")?.takeIf { it.isNotBlank() && provider.str("templateId") != null }
                Column {
                    Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(Zh.SETTINGS_MODEL_PROVIDER_API_KEY, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, modifier = Modifier.weight(1f))
                        if (managementUrl != null) ZLinkButton(Zh.SETTINGS_MODEL_PROVIDER_GET_API_KEY, onClick = { model.account.openExternal(managementUrl) })
                    }
                    var visible by remember { mutableStateOf(false) }
                    Box(Modifier.fillMaxWidth()) {
                        ZTextField(
                            value = draft.apiKey,
                            onValueChange = { draft = draft.copy(apiKey = it) },
                            modifier = Modifier.fillMaxWidth().padding(end = 36.dp).onFocusChanged { if (!it.isFocused) launchSave(nameConfirmed = false) },
                            placeholder = Zh.SETTINGS_MODEL_PROVIDER_API_KEY_PLACEHOLDER,
                            password = !visible,
                            onSearch = { keyboard.clearFocus() },
                        )
                        Box(Modifier.align(Alignment.CenterEnd).size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))) { visible = !visible }, contentAlignment = Alignment.Center) {
                            Icon(if (visible) ZIcons.EyeOff else ZIcons.Eye, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
                        }
                    }
                }
            }

            // 模型区。
            val models = provider.objects("models")
            Column {
                Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(Zh.SETTINGS_MODEL_PROVIDER_MODELS, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, modifier = Modifier.weight(1f))
                    ZButton(Zh.SETTINGS_MODEL_PROVIDER_ADD_MODEL, icon = ZIcons.Plus, secondary = true, onClick = { editing = "" })
                }
                if (models.isEmpty()) {
                    EmptyModels()
                } else {
                    // 行与行之间的细线是容器底色从 1dp 的行距里露出来的。
                    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(LocalResolvedArtStyle.current.roles.rowSeparator), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        models.forEach { item ->
                            Column(Modifier.background(colors.card)) {
                                ModelRow(
                                    model = model,
                                    provider = provider,
                                    item = item,
                                    label = label,
                                    testing = testing == item.str("modelId"),
                                    feedback = feedback,
                                    flush = { save(nameConfirmed = false) },
                                    onEdit = { editing = item.str("modelId") },
                                    onTest = { testing = it },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    editing?.let { target ->
        ModelMetadataDialog(
            model = model,
            provider = provider,
            original = provider.objects("models").firstOrNull { it.str("modelId") == target },
            feedback = feedback,
            onDismiss = { editing = null },
        )
    }

    if (confirmDelete && onDelete != null) {
        ZDialog(onDismissRequest = { confirmDelete = false }, title = Zh.SETTINGS_MODEL_PROVIDER_DELETE_CONFIRM_TITLE.replace("{name}", label)) {
            Text(Zh.SETTINGS_MODEL_PROVIDER_DELETE_CONFIRM_DESCRIPTION, style = ZCodeType.uiBase, color = material.onSurface)
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.COMMON_CANCEL, onClick = { confirmDelete = false })
                ZButton(Zh.SETTINGS_MODEL_PROVIDER_DELETE_CONFIRM_ACTION, danger = true, onClick = {
                    confirmDelete = false
                    onDelete()
                })
            }
        }
    }
}

private const val SAVE_KEY = "save-provider"

/**
 * 模型行（上游 ProviderFormControls 的 ModelRowInput）：左边是模型 ID（等宽）、上下文窗口徽标、「视觉」徽标；
 * 右边依次是测试、编辑、删除（内置的模型没有）、启停小开关。配置不完整时行下多一行红字。
 */
@Composable
private fun ModelRow(
    model: AppModel,
    provider: JsonObject,
    item: JsonObject,
    label: String,
    testing: Boolean,
    feedback: FeedbackList,
    /** 测试前先把服务商上没保存的改动存掉：测试用的是已保存的配置。 */
    flush: suspend () -> Unit,
    onEdit: () -> Unit,
    onTest: (String?) -> Unit,
) {
    val store = model.providers
    val material = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val providerId = provider.str("providerId").orEmpty()
    val modelId = item.str("modelId").orEmpty()
    val effective = item.sub("effectiveConfig") ?: jsonObj()
    val inherited = ModelInherited.of(effective)
    var busy by remember { mutableStateOf(false) }
    val key = "model-$modelId"
    val identity = Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVING.replace("{provider}", label).replace("{model}", modelId)

    /** 执行一个改模型的操作，反馈条从「进行中」换成成功或失败；[retry] 是失败时给的「重试」。 */
    fun run(pending: String, success: String, failure: String, retry: (() -> Unit)? = null, action: suspend () -> Unit) = scope.launch {
        busy = true
        try {
            feedback.show(Feedback(key, FeedbackKind.Pending, pending))
            runCatching { action() }
                .onSuccess { feedback.show(Feedback(key, FeedbackKind.Success, success)) }
                .onFailure {
                    feedback.show(Feedback(key, FeedbackKind.Failure, failure.replace("{error}", it.message.orEmpty()), actionLabel = if (retry != null) Zh.COMMON_RETRY else null, onAction = retry))
                }
        } finally {
            busy = false
        }
    }

    fun test() = scope.launch {
        flush()
        onTest(modelId)
        val testKey = "test-$modelId"
        val with = { text: String -> text.replace("{provider}", label).replace("{model}", modelId) }
        feedback.show(Feedback(testKey, FeedbackKind.Pending, with(Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_CONNECTING_WITH_IDENTITY)))
        val result = runCatching { store.testConnectivity(model.store.newTaskTarget.value.workspacePath, providerId, modelId) }.getOrNull()
        if (result?.bool("success") == true) {
            feedback.show(Feedback(testKey, FeedbackKind.Success, with(Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_SUCCESS_WITH_IDENTITY), emphasize = true))
        } else {
            feedback.show(Feedback(testKey, FeedbackKind.Failure, with(Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_FAILED_WITH_IDENTITY).replace("{reason}", result?.let(::connectivityFailureReason) ?: Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_FAILED)))
        }
        onTest(null)
    }

    fun delete() = run(
        Zh.SETTINGS_MODEL_PROVIDER_MODEL_DELETING.replace("{provider}", label).replace("{model}", modelId),
        Zh.SETTINGS_MODEL_PROVIDER_MODEL_DELETE_SUCCESS.replace("{provider}", label).replace("{model}", modelId),
        Zh.SETTINGS_MODEL_PROVIDER_MODEL_DELETE_FAILURE.replace("{provider}", label).replace("{model}", modelId),
        retry = ::delete,
    ) { store.deleteModel(providerId, modelId) }

    fun setEnabled(enabled: Boolean) = run(identity, Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVE_SUCCESS.replace("{provider}", label).replace("{model}", modelId), Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVE_FAILURE.replace("{provider}", label).replace("{model}", modelId)) {
        store.setModelEnabled(providerId, modelId, enabled)
    }

    Column {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(modelId, style = ZCodeType.uiBase.copy(fontFamily = ZCodeType.mono), color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Badge(compactCount(inherited.contextWindow ?: 0L), Modifier.widthIn(max = 80.dp), mono = true)
                if (showsVisionBadge(modelId, inherited.supportsImage, provider.sub("effectiveConfig")?.sub("access"))) Badge(Zh.MODEL_CAPABILITY_VISION)
            }
            RowIcon(ZIcons.Unplug, Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL, enabled = provider.bool("enabled", true) && modelId.isNotBlank() && !busy, loading = testing, onClick = ::test)
            RowIcon(ZIcons.Pencil, Zh.SETTINGS_MODEL_PROVIDER_EDIT_MODEL, enabled = !busy, onClick = onEdit)
            if (item.bool("builtin") != true) RowIcon(ZIcons.Trash2, Zh.SETTINGS_MODEL_PROVIDER_DELETE, enabled = !busy, onClick = ::delete)
            ZSwitch(checked = item.bool("enabled", true), enabled = !busy, small = true, onCheckedChange = ::setEnabled)
        }
        modelConfigIssue(item)?.let { issue ->
            Text(issue, style = ZCodeType.uiSm, color = material.error, modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp))
        }
    }
}
