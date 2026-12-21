package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZMarkdown
import com.tangzhuo.zcode.ui.components.ZRadiusXl
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * 需要用户处理的事，显示在输入框的位置（官方的规则：输入框位置一次只显示一样东西，
 * 授权卡片优先于输入框）。 kinds：permission（工具权限审批）、userInput（提问 / 计划确认）、
 * pluginInstall（插件安装审批）、workspaceHookReview（工作区 Hook 审核）。
 */
@Composable
fun PendingInteractionCard(model: ConversationModel, session: ConversationSession, modifier: Modifier = Modifier) {
    val interaction = model.pendingInteraction ?: return
    val kind = interaction.str("kind")
    val payload = interaction.sub("payload") ?: JsonObject(emptyMap())
    when (kind) {
        "permission" -> PermissionCard(interaction, payload, session, modifier)
        "userInput" -> UserInputCard(interaction, payload, session, modifier)
        else -> GenericInteractionCard(interaction, payload, session, modifier)
    }
}

/**
 * 外壳：圆角 12 的卡片，带一圈边框。[modifier] 里带着外面给的限高（对话页按可用高度封顶）；
 * 内容超过限高的部分在卡片里滚。1.7.3 之前这里既不限高也不能滚：计划正文一动辄上百行，卡片把上面
 * 带权重的时间线挤成 0、自己又被屏幕裁掉，用户只能看到最上面一截（见 ConversationPane 里放这张卡的地方）。
 */
@Composable
private fun InteractionCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clip(rememberArtStyleShape(12.dp, ZRadiusXl))
            .background(ZCodeTheme.colors.card)
            .border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, ZRadiusXl))
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        content()
    }
}

/** 等待徽标：绿色系（ZCode 规定阻塞交互的等待徽标统一用成功色）。 */
@Composable
private fun AwaitingBadge(text: String) {
    val colors = ZCodeTheme.colors
    Text(
        text,
        style = ZCodeType.uiXs,
        color = colors.interactionConfirmationForeground,
        modifier = Modifier.clip(rememberArtStyleShape(ZSizes.radiusSm, RoundedCornerShape(ZSizes.radiusSm))).background(colors.interactionConfirmationSurface).padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** 工具权限审批：标题、要执行的内容、每个选项一个按钮。 */
@Composable
private fun PermissionCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val options = payload.objects("options")
    val toolName = payload.str("toolName")
    var feedback by remember(interactionId) { mutableStateOf("") }
    fun answer(optionId: String, freeText: String? = null) {
        scope.launch { session.resolveInteraction(interactionId, optionId, freeText) }
    }
    InteractionCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AwaitingBadge(Texts.AWAITING_APPROVAL)
            Text(Texts.NEED_PERMISSION, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        }
        toolName?.let { Text(it, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface) }
        payload.str("summary")?.takeIf { it.isNotBlank() }?.let {
            Text(maskVaultSecretInText(toolName, it), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        }
        // 展开详情：payload.detail 是模型传来的工具参数（v4 里是个对象）。vault_save 的 secret 在这里也只看得到 ••••••。
        val detailText = maskedDetailText(toolName, payload["detail"])
            ?: payload.pathStr("display", "title")?.let { maskVaultSecretInText(toolName, it) }
        detailText?.takeIf { it.isNotBlank() }?.let {
            Text(
                it,
                style = ZCodeType.monoBase.copy(color = MaterialTheme.colorScheme.onSurface),
                maxLines = 12,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth().background(ZCodeTheme.colors.surface).padding(10.dp),
            )
        }
        if (payload.bool("freeText") == true) {
            ZTextField(value = feedback, onValueChange = { feedback = it }, placeholder = Zh.CHAT_PERMISSION_FEEDBACK_PLACEHOLDER, modifier = Modifier.fillMaxWidth())
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.align(Alignment.End)) {
            options.forEach { option ->
                val optionId = option.str("optionId") ?: return@forEach
                val label = option.str("label") ?: permissionLabel(option.str("kind"))
                when (option.str("kind")) {
                    "deny" -> ZButton(label, onClick = { answer(optionId, feedback.takeIf { it.isNotBlank() }) }, danger = true)
                    "allowOnce" -> ZButton(label, onClick = { answer(optionId) }, primary = true)
                    else -> ZButton(label, onClick = { answer(optionId) })
                }
            }
        }
    }
}

private fun permissionLabel(kind: String?): String = when (kind) {
    "allowOnce" -> Texts.ALLOW
    "allowAlways" -> Texts.ALLOW_ALWAYS
    "deny" -> Texts.DENY
    else -> Texts.ALLOW
}

/**
 * 提问 / 计划确认。多题时每题一组选项（可多选），最后统一提交；
 * 只有选项没有题目时，点哪个选项就答哪个。
 *
 * 计划确认（模型调 ExitPlanMode 之后等用户点头；1.7.3 修）：标题「需要权限」下面一行「实施计划」，正文是模型放在
 * `input.plan` 里的完整计划（以前这张卡根本不读这个字段，用户没地方看计划）；点「批准」直接提交；什么都不选、不填就点确认，
 * 照上游的规矩当作批准；只填字不选，就是「不批准，按这些意见改」。答案的拼法见 [interactionAnswerContent]。
 */
@Composable
private fun UserInputCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val planApproval = isPlanApproval(payload)
    val plan = if (planApproval) planApprovalMarkdown(payload) else null
    val questions = payload.objects("questions")
    val simpleOptions = payload.objects("options")
    val freeText = payload.bool("freeText") == true
    val picks = remember(interactionId) { mutableStateMapOf<String, List<String>>() }
    var text by remember(interactionId) { mutableStateOf("") }

    fun submit(action: String, content: JsonObject) {
        scope.launch { session.resolveInteractionWithContent(interactionId, action, content) }
    }

    InteractionCard(modifier) {
        if (planApproval) {
            // 计划确认：徽标 + 「需要权限」，下面一行「实施计划」，再下面是模型放在 input.plan 里的完整计划。
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AwaitingBadge(Texts.AWAITING_APPROVAL)
                Text(Zh.CHAT_PERMISSION_TITLE, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
            }
            Text(Zh.CHAT_PERMISSION_SWITCH_MODE_PLACEHOLDER, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            if (!plan.isNullOrBlank()) ZMarkdown(plan, Modifier.fillMaxWidth())
        } else {
            // 普通提问：样子和以前一样（1.7.3 只修答案的拼法，不动外观）。
            payload.str("prompt")?.takeIf { it.isNotBlank() }?.let { Text(it, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface) }
        }
        if (questions.isNotEmpty()) {
            questions.forEachIndexed { index, question ->
                val key = questionKey(index, question)
                val multi = question.bool("multiSelect") == true
                val chosen = picks[key].orEmpty()
                question.str("header")?.let { Text(if (planApproval) Texts.MODE_PLAN else it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
                // 计划确认的那句「题目」是给机器看的英文说明（Tool ExitPlanMode requires user interaction），不显示。
                if (!planApproval) Text(question.str("question").orEmpty(), style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    question.objects("options").forEach { option ->
                        val value = option.str("value") ?: return@forEach
                        val selected = value in chosen
                        val approve = planApproval && value == PLAN_APPROVAL_VALUE
                        OptionRow(
                            label = if (approve) Zh.CHAT_ELICITATION_PLAN_APPROVAL_APPROVE else option.str("label") ?: value,
                            description = if (approve) Zh.CHAT_ELICITATION_PLAN_APPROVAL_APPROVE_DESCRIPTION else option.str("description"),
                            selected = selected,
                        ) {
                            picks[key] = when {
                                selected -> chosen - value
                                multi -> chosen + value
                                else -> listOf(value)
                            }
                            // 计划确认：点「批准」直接提交，不用再点确认（照上游）；文字框里填的字不跟着这次提交走。
                            if (approve && !selected) submit("accept", interactionAnswerContent(questions, picks.toMap(), ""))
                        }
                    }
                }
            }
        } else if (!planApproval) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                simpleOptions.forEach { option ->
                    val optionId = option.str("optionId") ?: return@forEach
                    ZButton(
                        option.str("label") ?: optionId,
                        onClick = { scope.launch { session.resolveInteraction(interactionId, optionId) } },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
        if (freeText || questions.isEmpty() && simpleOptions.isEmpty()) {
            ZTextField(
                value = text,
                onValueChange = { text = it },
                placeholder = if (planApproval) Zh.CHAT_PERMISSION_FEEDBACK_PLACEHOLDER else StringsChat.INTERACTION_ANSWER_PLACEHOLDER,
                modifier = Modifier.fillMaxWidth(),
                singleLine = false,
            )
        }
        Row(modifier = Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (questions.isNotEmpty()) {
                ZButton(Texts.CANCEL, onClick = { submit("cancel", jsonObj()) })
                ZButton(
                    Texts.CONFIRM,
                    onClick = { submit("accept", interactionAnswerContent(questions, picks.toMap(), text, defaultApprove = planApproval)) },
                    primary = true,
                    // 普通提问：每道题都选了，或者填了字才能确认（和以前一样）。计划确认：什么都不填也能确认，当作批准（见上）。
                    enabled = planApproval || questions.indices.all { picks[questionKey(it, questions[it])].orEmpty().isNotEmpty() } || text.isNotBlank(),
                )
            } else if (freeText || simpleOptions.isEmpty()) {
                ZButton(
                    Texts.SEND,
                    onClick = { scope.launch { session.resolveInteraction(interactionId, null, text) } },
                    primary = true,
                    enabled = text.isNotBlank(),
                )
            }
        }
    }
}

/** 一个可点的选项：选中的用选中色加一个勾。 */
@Composable
private fun OptionRow(label: String, description: String?, selected: Boolean, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    val roles = LocalResolvedArtStyle.current.roles
    // 选中边框/文字由主题角色提供：涂鸦 activeTabBorder 为 null（仍用原 foregroundSubtle）、文字仍是 onSurface；
    // 国风是朱红线和朱红字。没有「非 Doodle 走 else」的分支。
    val selectedBorder = if (selected) roles.activeTabBorder ?: colors.foregroundSubtle else MaterialTheme.colorScheme.outline
    val labelColor = if (selected) roles.activeTabText else MaterialTheme.colorScheme.onSurface
    Column(
        Modifier
            .fillMaxWidth()
            .clip(rememberArtStyleShape(ZSizes.radiusLg, RoundedCornerShape(ZSizes.radiusLg)))
            .zClickable(shape = rememberArtStyleShape(ZSizes.radiusLg, RoundedCornerShape(ZSizes.radiusLg)), selected = selected, onClick = onClick)
            .border(1.dp, selectedBorder, rememberArtStyleShape(ZSizes.radiusLg, RoundedCornerShape(ZSizes.radiusLg)))
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(label, style = ZCodeType.uiBaseMedium, color = labelColor)
        if (!description.isNullOrBlank()) Text(description, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
    }
}

/** 其它类型的交互（插件安装、Hook 审核）：先显示内容；有选项就给按钮。 */
@Composable
private fun GenericInteractionCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val options = payload.objects("options")
    InteractionCard(modifier) {
        AwaitingBadge(Texts.AWAITING_APPROVAL)
        val title = payload.str("displayName") ?: payload.str("name") ?: payload.str("summary")?.let { firstLine(it) } ?: ""
        if (title.isNotBlank()) Text(title, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        (payload.str("description") ?: payload.str("reason"))?.takeIf { it.isNotBlank() }?.let {
            Text(it, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        }
        if (options.isNotEmpty()) {
            Row(modifier = Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                options.forEach { option ->
                    val optionId = option.str("optionId") ?: return@forEach
                    ZButton(option.str("label") ?: optionId, onClick = { scope.launch { session.resolveInteraction(interactionId, optionId) } })
                }
            }
        } else {
            Text(Texts.NOT_AVAILABLE_YET, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.widthIn(max = 420.dp).wrapContentWidth())
        }
    }
}

private fun firstLine(text: String): String = text.lineSequence().firstOrNull()?.trim().orEmpty()

// ── 密码箱确认框 / 详情里的掩码（1.7.4）──────────────────────────────────────
// vault_save 的 secret 是模型刚从用户那里拿到的明文密码：确认框（以及展开详情）里不能原样显示，
// 一律换成 ••••••。真正的取用走界面自己的输入窗，模型读不到密码箱里的密码。

internal const val VAULT_SAVE_TOOL = "mcp__zcode_vault__vault_save"
internal const val VAULT_SECRET_MASK = "••••••"

internal fun isVaultSaveTool(toolName: String?): Boolean =
    toolName == "vault_save" || toolName == VAULT_SAVE_TOOL

/**
 * 确认框 / 展开详情显示的参数文本：[detail] 是对象就转成 JSON 文本（secret 换成掩码），是字符串就把里面的
 * `"secret": "…"` 也换掉；没有 detail 返回 null（调用方再退到 display.title）。
 */
internal fun maskedDetailText(toolName: String?, detail: JsonElement?): String? {
    if (detail == null || detail is JsonNull) return null
    if (detail is JsonPrimitive) {
        val raw = detail.contentOrNull ?: return null
        return maskVaultSecretInText(toolName, raw).takeIf { it.isNotBlank() }
    }
    return maskVaultSecretInElement(toolName, detail).toString().takeIf { it.isNotBlank() }
}

/** 文本里出现 JSON 形式的 secret（普通或转义过的）时把值换成掩码；只对 vault_save 生效。 */
internal fun maskVaultSecretInText(toolName: String?, text: String): String {
    if (!isVaultSaveTool(toolName)) return text
    val plainMasked = JSON_SECRET_FIELD.replace(text) { match ->
        match.groupValues[1] + "\"" + VAULT_SECRET_MASK + "\""
    }
    return ESCAPED_JSON_SECRET_FIELD.replace(plainMasked) { match ->
        match.groupValues[1] + "\\\"" + VAULT_SECRET_MASK + "\\\""
    }
}

private fun maskVaultSecretInElement(toolName: String?, element: JsonElement): JsonElement {
    if (!isVaultSaveTool(toolName)) return element
    return when (element) {
        is JsonObject -> JsonObject(element.mapValues { (key, value) ->
            if (key == "secret") JsonPrimitive(VAULT_SECRET_MASK) else maskVaultSecretInElement(toolName, value)
        })
        is JsonArray -> JsonArray(element.map { maskVaultSecretInElement(toolName, it) })
        else -> element
    }
}

private val JSON_SECRET_FIELD = Regex("""("secret"\s*:\s*)(?:"(?:[^"\\]|\\.)*"|[^,}\s]+)""")
private val ESCAPED_JSON_SECRET_FIELD = Regex("""(\\"secret\\"\s*:\s*)(?:\\"(?:[^"\\]|\\.)*\\"|[^,}\\s]+)""")
