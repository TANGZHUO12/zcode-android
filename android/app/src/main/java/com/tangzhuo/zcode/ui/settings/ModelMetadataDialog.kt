package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZHelpIcon
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.ArtSurfaceState
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.artSurface

/** 上游 useIdleTrigger：模型 ID 输入停下来这么久就去解析推荐配置。 */
private const val IDLE_RESOLVE_MS = 1_200L

/** 「已匹配到智能配置」显示这么久后自动消失。 */
private const val MATCHED_NOTICE_MS = 3_500L

/**
 * 「添加模型 / 编辑模型配置」弹窗（上游 `ProviderModelMetadataDialog` 和它的几个部件）。
 *
 * 从上到下：标题和右上角的关闭；「智能配置」开关（没填的参数跟随 ZCode 内置的推荐值，改过的那一项转为手动管理）；
 * 正文（模型 ID、上下文窗口、最大输出 Token、折叠的「高级配置」：输入类型、模型能力、推理等级、推理参数映射）；
 * 底部的状态条（红：错误；绿：已匹配到智能配置）；页脚（重置表单、取消、保存）。
 * 只有正文滚动，标题和页脚固定。保存中整个弹窗关不掉。
 *
 * 手机上的调整（Mac 版用键盘和拖拽的地方）：占满宽度；帮助图标点一下用对话框显示说明；推理等级的换位
 * 用编辑态里的左右两个按钮代替拖拽和 Alt + 方向键；键盘上的完成键相当于失焦。
 *
 * @param original 正在编辑的模型；null 是添加。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ModelMetadataDialog(
    model: AppModel,
    provider: JsonObject,
    original: JsonObject?,
    feedback: FeedbackList,
    onDismiss: () -> Unit,
) {
    val store = model.providers
    val view = store.view.collectAsStateWithLifecycle().value
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val keyboard = LocalFocusManager.current
    val providerId = provider.str("providerId").orEmpty()
    val label = providerLabel(provider, view)
    val adding = original == null
    // 内置的模型 ID 不能改。
    val idLocked = original?.bool("builtin") == true

    var form by remember { mutableStateOf(if (original != null) editModelForm(original) else ModelForm()) }
    var inherited by remember { mutableStateOf(ModelInherited.of(original?.sub("effectiveBuiltinConfig"))) }
    var inheritedFingerprint by remember { mutableStateOf(inherited.toString()) }
    var resolving by remember { mutableStateOf(false) }
    var advancedOpen by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var matched by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val idFocus = remember { FocusRequester() }

    /** 按模型 ID 去 ZCode 内置的推荐配置里匹配（上游 useModelConfigResolution）。 */
    suspend fun resolve() {
        val id = form.modelId.trim()
        if (id.isEmpty()) return
        resolving = true
        try {
            val input = if (adding) jsonObj("providerId" to providerId, "modelId" to id)
            else jsonObj("providerId" to providerId, "originalModelId" to original?.str("modelId"), "modelId" to id, "personalConfig" to jsonObj())
            runCatching { store.resolveModelConfig(input) }.onSuccess { result ->
                val next = result.sub("inheritedConfig")
                // 匹配到一份没有问题的推荐配置、而且和之前的不一样，才提示「已匹配到智能配置」。
                if (next != null && result.objects("issues").isEmpty()) {
                    val fingerprint = next.toString()
                    if (fingerprint != inheritedFingerprint) {
                        inheritedFingerprint = fingerprint
                        matched = true
                    }
                    inherited = ModelInherited.of(next)
                }
            }
        } finally {
            resolving = false
        }
    }

    fun launchResolve() = scope.launch { resolve() }

    // 模型 ID 输入停下来就去匹配；添加模式一打开就匹配，编辑模式只在改了 ID 之后匹配。
    LaunchedEffect(form.modelId) {
        val id = form.modelId.trim()
        if (id.isNotEmpty() && (adding || id != original?.str("modelId"))) {
            delay(IDLE_RESOLVE_MS)
            resolve()
        }
    }
    LaunchedEffect(matched) {
        if (matched) {
            delay(MATCHED_NOTICE_MS)
            matched = false
        }
    }
    LaunchedEffect(Unit) { if (adding) idFocus.requestFocus() }

    /** 智能配置：开 → 丢掉手动覆盖，全部回到推荐值；关 → 把推荐值填进空着的输入框，保存时整份写死。 */
    fun setSmart(value: Boolean) {
        form = if (value) {
            ModelForm(modelId = form.modelId, reasoningLevels = inherited.reasoningLevels.joinToString("\n"), smart = true)
        } else {
            form.copy(smart = false).materialize(inherited)
        }
    }

    /** 重置表单：用推荐值重建，清掉个人填的东西，保留模型 ID。 */
    fun reset() {
        form = ModelForm(modelId = form.modelId, reasoningLevels = inherited.reasoningLevels.joinToString("\n"))
        error = null
        launchResolve()
    }

    fun save() = scope.launch {
        val invalid = validateModelForm(form, inherited)
        val config = buildModelConfig(form, inherited)
        if (config == null || invalid != null) {
            // 错在高级配置里的项时把折叠区展开。
            error = invalid
            advancedOpen = true
            return@launch
        }
        val modelId = form.modelId.trim()
        val with = { text: String -> text.replace("{provider}", label).replace("{model}", modelId) }
        saving = true
        try {
            feedback.show(Feedback("model-$modelId", FeedbackKind.Pending, with(Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVING)))
            runCatching {
                if (adding) store.addModel(providerId, modelId, config, form.smart)
                else store.saveModelDraft(
                    jsonObj(
                        "providerId" to providerId,
                        "originalModelId" to original?.str("modelId"),
                        "nextModelId" to modelId,
                        "personalConfig" to config,
                        "useRecommendedConfig" to form.smart,
                        "basedOnRevision" to view?.long("revision"),
                    ),
                )
            }.onSuccess {
                feedback.show(Feedback("model-$modelId", FeedbackKind.Success, with(Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVE_SUCCESS)))
                onDismiss()
            }.onFailure {
                val message = with(Zh.SETTINGS_MODEL_PROVIDER_MODEL_SAVE_FAILURE).replace("{error}", it.message.orEmpty())
                feedback.show(Feedback("model-$modelId", FeedbackKind.Failure, message))
                error = it.message ?: message
            }
        } finally {
            saving = false
        }
    }

    val configuration = LocalConfiguration.current
    Dialog(onDismissRequest = { if (!saving) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val dialogShape = rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))
        Column(
            Modifier
                .padding(horizontal = 16.dp)
                .fillMaxWidth()
                .heightIn(max = (configuration.screenHeightDp - 32).dp)
                .artSurface(
                    surface = ArtSurface.Dialog,
                    shape = dialogShape,
                    fill = colors.card,
                    border = DoodleTheme.colors.inkSoft,
                    borderWidth = 1.2.dp,
                    state = ArtSurfaceState(titled = true),
                )
                .padding(16.dp),
        ) {
            Box(Modifier.fillMaxWidth()) {
                Text(
                    if (adding) Zh.SETTINGS_MODEL_PROVIDER_ADD_MODEL else Zh.SETTINGS_MODEL_PROVIDER_EDIT_MODEL,
                    style = ZCodeType.uiLg,
                    color = material.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.align(Alignment.CenterStart).padding(end = 32.dp),
                )
                Box(Modifier.align(Alignment.CenterEnd).size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(enabled = !saving, shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)), onClick = onDismiss), contentAlignment = Alignment.Center) {
                    Icon(ZIcons.X, contentDescription = Zh.COMMON_CLOSE, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                }
            }
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.SETTINGS_MODEL_PROVIDER_FOLLOW_RECOMMENDED_CONFIG, style = ZCodeType.uiBase, color = material.onSurface)
                ZHelpIcon(BrandText.MODEL_HELP_FOLLOW_RECOMMENDED, Modifier.size(24.dp))
                ZSwitch(checked = form.smart, enabled = !saving, onCheckedChange = ::setSmart)
            }

            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(top = 16.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Field(Zh.SETTINGS_MODEL_PROVIDER_MODEL_ID) {
                    ZTextField(
                        value = form.modelId,
                        onValueChange = { form = form.copy(modelId = it) },
                        modifier = Modifier.fillMaxWidth().onFocusChanged { focused ->
                            if (!focused.isFocused) launchResolve()
                        },
                        placeholder = Zh.SETTINGS_MODEL_PROVIDER_MODEL_ID,
                        mono = true,
                        readOnly = idLocked,
                        enabled = !saving,
                        onSearch = { keyboard.clearFocus() },
                        focusRequester = idFocus,
                    )
                }
                Field(Zh.SETTINGS_MODEL_PROVIDER_CONTEXT_WINDOW, help = BrandText.MODEL_HELP_CONTEXT_WINDOW) {
                    ZTextField(
                        value = form.contextWindow,
                        onValueChange = { form = form.copy(contextWindow = it) },
                        modifier = Modifier.fillMaxWidth(),
                        placeholder = if (form.smart) inherited.contextWindow?.toString().orEmpty() else "",
                        numeric = true,
                        enabled = !saving,
                        onSearch = { keyboard.clearFocus() },
                    )
                }
                Field(
                    Zh.SETTINGS_MODEL_PROVIDER_MAX_OUTPUT_TOKENS,
                    help = Zh.SETTINGS_MODEL_PROVIDER_HELP_MAX_OUTPUT_TOKENS,
                    trailing = if (form.smart && resolving) {
                        {
                            LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
                        }
                    } else null,
                ) {
                    ZTextField(
                        value = form.maxOutputTokens,
                        onValueChange = { form = form.copy(maxOutputTokens = it) },
                        modifier = Modifier.fillMaxWidth(),
                        placeholder = if (form.smart) inherited.maxOutputTokens?.toString().orEmpty() else "",
                        numeric = true,
                        // 添加时还不知道是哪个模型，推荐配置无从谈起。
                        enabled = !saving && !(adding && form.modelId.isBlank()),
                        onSearch = { keyboard.clearFocus() },
                    )
                }

                // 高级配置：默认收起。
                Column {
                    val shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))
                    Row(
                        Modifier.clip(shape).zClickable(shape = shape) { advancedOpen = !advancedOpen }.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(ZIcons.ChevronRight, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp).rotate(if (advancedOpen) 90f else 0f))
                        Text(Zh.SETTINGS_MODEL_PROVIDER_ADVANCED_CONFIG, style = ZCodeType.uiBase, color = material.onSurface)
                    }
                    if (advancedOpen) {
                        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Field(Zh.SETTINGS_MODEL_PROVIDER_INPUT_MODALITIES, help = Zh.SETTINGS_MODEL_PROVIDER_HELP_INPUT_MODALITIES) {
                                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_MODALITY_TEXT, checked = true, locked = true)
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_MODALITY_IMAGE, checked = form.supportsImage ?: inherited.supportsImage, overridden = form.supportsImage != null, enabled = !saving) { form = form.copy(supportsImage = it) }
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_MODALITY_VIDEO, checked = form.supportsVideo ?: inherited.supportsVideo, overridden = form.supportsVideo != null, enabled = !saving) { form = form.copy(supportsVideo = it) }
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_MODALITY_PDF, checked = form.supportsPdf ?: inherited.supportsPdf, overridden = form.supportsPdf != null, enabled = !saving) { form = form.copy(supportsPdf = it) }
                                }
                            }
                            Field(Zh.SETTINGS_MODEL_PROVIDER_CAPABILITIES, help = Zh.SETTINGS_MODEL_PROVIDER_HELP_CAPABILITIES) {
                                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_SUPPORTS_JSON_SCHEMA_OUTPUT, checked = form.supportsJsonSchemaOutput ?: inherited.supportsJsonSchemaOutput, overridden = form.supportsJsonSchemaOutput != null, enabled = !saving) { form = form.copy(supportsJsonSchemaOutput = it) }
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_SUPPORTS_NATIVE_WEB_SEARCH, checked = form.supportsNativeWebSearch ?: inherited.supportsNativeWebSearch, overridden = form.supportsNativeWebSearch != null, enabled = !saving) { form = form.copy(supportsNativeWebSearch = it) }
                                    CheckOption(Zh.SETTINGS_MODEL_PROVIDER_SUPPORTS_MID_CONVERSATION_SYSTEM, checked = form.supportsMidConversationSystem ?: inherited.supportsMidConversationSystem, overridden = form.supportsMidConversationSystem != null, enabled = !saving) { form = form.copy(supportsMidConversationSystem = it) }
                                }
                            }
                            ReasoningLevelEditor(form.reasoningLevels, inherited.reasoningLevels, enabled = !saving) { levels -> form = form.copy(reasoningLevels = levels.joinToString("\n")) }
                            Field(Zh.SETTINGS_MODEL_PROVIDER_REASONING_LEVEL_MAPPING, help = Zh.SETTINGS_MODEL_PROVIDER_HELP_REASONING_LEVEL_MAPPING) {
                                ZTextField(
                                    value = form.reasoningMap,
                                    onValueChange = { form = form.copy(reasoningMap = it) },
                                    modifier = Modifier.fillMaxWidth().height(128.dp),
                                    placeholder = if (form.smart) inherited.reasoningMap else "",
                                    singleLine = false,
                                    minLines = 4,
                                    mono = true,
                                    enabled = !saving,
                                )
                            }
                        }
                    }
                }
            }

            // 状态条：错误优先，其次是「已匹配到智能配置」；都没有就不占高度。
            val shown = error ?: if (matched) Zh.SETTINGS_MODEL_PROVIDER_MODEL_DEFAULTS_LOADED else null
            if (shown != null) {
                val failure = error != null
                val tone = if (failure) material.error else colors.success
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 40.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(tone.copy(alpha = 0.10f)).border(1.dp, tone.copy(alpha = 0.30f), rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(if (failure) ZIcons.CircleAlert else ZIcons.CircleCheck, contentDescription = null, tint = tone, modifier = Modifier.size(16.dp))
                    Text(shown, style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium), color = tone)
                }
            }

            Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    Zh.SETTINGS_MODEL_PROVIDER_RESET_FORM,
                    style = ZCodeType.uiSm,
                    color = colors.foregroundSubtle,
                    textDecoration = TextDecoration.Underline,
                    modifier = Modifier.clip(rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))).zClickable(enabled = !saving, shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp)), onClick = ::reset).padding(vertical = 2.dp),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ZButton(Zh.COMMON_CANCEL, enabled = !saving, onClick = onDismiss)
                    ZButton(Zh.COMMON_SAVE, primary = true, loading = saving, onClick = ::save)
                }
            }
        }
    }
}

/** 字段：小标题（可带帮助图标和右侧的小部件），下面是输入。 */
@Composable
private fun Field(label: String, help: String? = null, trailing: (@Composable () -> Unit)? = null, content: @Composable () -> Unit) {
    Column {
        Row(Modifier.fillMaxWidth().height(28.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (trailing != null) trailing()
            if (help != null) ZHelpIcon(help, Modifier.size(24.dp))
        }
        content()
    }
}

/**
 * 按钮样式的勾选项（上游 ProviderModelModalityOptions）：高 36、一圈边框，前面一个 16 的勾选框。
 * [locked] 是必选项（文本）：恒为选中、带着一把小锁、点不动。[overridden] 表示这项被手动改过，边框带一点主色。
 */
@Composable
private fun CheckOption(label: String, checked: Boolean, locked: Boolean = false, overridden: Boolean = false, enabled: Boolean = true, onCheckedChange: ((Boolean) -> Unit)? = null) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    val box = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))
    Row(
        Modifier
            .height(36.dp)
            .clip(shape)
            .border(1.dp, if (overridden) material.primary.copy(alpha = 0.35f) else material.outline, shape)
            .zClickable(enabled = enabled && onCheckedChange != null && !locked, role = androidx.compose.ui.semantics.Role.Checkbox, shape = shape) { onCheckedChange?.invoke(!checked) }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.size(16.dp).clip(box).background(if (checked) material.primary else colors.surfaceHover).border(1.dp, if (checked) Color.Transparent else material.outline, box), contentAlignment = Alignment.Center) {
            if (checked) Icon(ZIcons.Check, contentDescription = null, tint = material.onPrimary, modifier = Modifier.size(12.dp))
        }
        Text(label, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1)
        if (locked) Icon(ZIcons.LockKeyhole, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
    }
}

/**
 * 推理等级编辑器（上游 ProviderModelReasoningLevelEditor）：一排可以换位的标签，从低到高。
 * 点一个标签原地变成输入框（空值或和别的重复会被悄悄忽略，没改就不写）；标签右边的 × 删除它（只剩一个时不能删）；
 * 末尾的加号添加一个。Mac 版用拖拽或 Alt + 方向键换位，触屏上放进编辑态里用左右两个按钮。
 */
@Composable
private fun ReasoningLevelEditor(text: String, inherited: List<String>, enabled: Boolean, onChange: (List<String>) -> Unit) {
    val levels = parseReasoningLevels(text)
    // 正在编辑的下标；-1 是在添加。
    var editingIndex by remember { mutableStateOf<Int?>(null) }
    var value by remember { mutableStateOf("") }
    val keyboard = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    // 输入框是不是已经被点进去过。它刚出现的那一下会报一次「没有焦点」，那不算输入完了；
    // 只有进去过、再出来才提交（2026-12-04 用户实测：点「+」后输入框一出来就没了，加不上档位）。
    var focusedOnce by remember { mutableStateOf(false) }

    // 一进入编辑（添加或改某一个）就把光标放进输入框，不用再点一下。
    LaunchedEffect(editingIndex) {
        if (editingIndex != null) {
            focusedOnce = false
            runCatching { focusRequester.requestFocus() }
        }
    }

    fun commit() {
        val next = value.trim()
        val index = editingIndex
        if (index != null && next.isNotEmpty() && next !in levels) {
            val updated = levels.toMutableList()
            if (index < 0) updated += next else updated[index] = next
            onChange(updated)
        }
        editingIndex = null
        focusedOnce = false
    }

    fun move(index: Int, delta: Int) {
        val target = index + delta
        if (index !in levels.indices || target !in levels.indices) return
        val updated = levels.toMutableList()
        updated[index] = levels[target]
        updated[target] = levels[index]
        onChange(updated)
    }

    Column {
        Row(Modifier.fillMaxWidth().height(28.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(Zh.SETTINGS_MODEL_PROVIDER_REASONING_LEVELS_ORDERED, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, modifier = Modifier.weight(1f))
            ZHelpIcon(Zh.SETTINGS_MODEL_PROVIDER_HELP_REASONING_LEVELS_ORDERED, Modifier.size(24.dp))
        }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            levels.forEachIndexed { index, level ->
                if (editingIndex == index) {
                    Row(Modifier.height(32.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).border(1.dp, MaterialTheme.colorScheme.primary, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        ZTextField(
                            value = value,
                            onValueChange = { value = it },
                            modifier = Modifier.widthIn(min = 48.dp, max = 112.dp).focusRequester(focusRequester)
                                .onFocusChanged { if (it.isFocused) focusedOnce = true else if (focusedOnce) commit() },
                            onSearch = { keyboard.clearFocus() },
                        )
                        Icon(ZIcons.ArrowLeft, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(24.dp).zClickable(enabled = enabled && index > 0, shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))) { editingIndex = null; move(index, -1) }.padding(5.dp))
                        Icon(ZIcons.ArrowRight, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(24.dp).zClickable(enabled = enabled && index < levels.lastIndex, shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))) { editingIndex = null; move(index, 1) }.padding(5.dp))
                    }
                } else {
                    Row(
                        Modifier.height(32.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(start = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            level,
                            style = ZCodeType.uiBase,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            modifier = Modifier.clip(rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))).zClickable(enabled = enabled, shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))) {
                                editingIndex = index
                                value = level
                            }.padding(vertical = 4.dp),
                        )
                        Icon(
                            ZIcons.X,
                            contentDescription = Zh.SETTINGS_MODEL_PROVIDER_REASONING_LEVEL_DELETE,
                            tint = ZCodeTheme.colors.foregroundSubtle.copy(alpha = if (levels.size > 1) 1f else 0.3f),
                            modifier = Modifier.size(24.dp).zClickable(enabled = enabled && levels.size > 1, shape = rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))) { onChange(levels.filterIndexed { i, _ -> i != index }) }.padding(5.dp),
                        )
                    }
                }
            }
            if (editingIndex == -1) {
                ZTextField(
                    value = value,
                    onValueChange = { value = it },
                    modifier = Modifier.width(112.dp).focusRequester(focusRequester)
                        .onFocusChanged { if (it.isFocused) focusedOnce = true else if (focusedOnce) commit() },
                    placeholder = Zh.SETTINGS_MODEL_PROVIDER_REASONING_LEVEL_ADD,
                    onSearch = { keyboard.clearFocus() },
                )
            } else {
                Box(
                    Modifier.size(32.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).zClickable(enabled = enabled, shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))) {
                        editingIndex = -1
                        value = ""
                    },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(ZIcons.Plus, contentDescription = Zh.SETTINGS_MODEL_PROVIDER_REASONING_LEVEL_ADD, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}
