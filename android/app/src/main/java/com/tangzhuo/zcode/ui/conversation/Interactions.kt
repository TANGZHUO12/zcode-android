package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import com.tangzhuo.zcode.ui.components.ZRadiusXl
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 需要用户处理的事，显示在输入框的位置（官方的规则：输入框位置一次只显示一样东西，
 * 授权卡片优先于输入框）。 kinds：permission（工具权限审批）、userInput（提问 / 计划确认）、
 * pluginInstall（插件安装审批）、workspaceHookReview（工作区 Hook 审核）。
 */
@Composable
fun PendingInteractionCard(model: ConversationModel, session: ConversationSession) {
    val interaction = model.pendingInteraction ?: return
    val kind = interaction.str("kind")
    val payload = interaction.sub("payload") ?: JsonObject(emptyMap())
    when (kind) {
        "permission" -> PermissionCard(interaction, payload, session)
        "userInput" -> UserInputCard(interaction, payload, session)
        else -> GenericInteractionCard(interaction, payload, session)
    }
}

/** 外壳：圆角 12 的卡片，带一圈边框。 */
@Composable
private fun InteractionCard(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clip(ZRadiusXl)
            .background(ZCodeTheme.colors.card)
            .border(1.dp, MaterialTheme.colorScheme.outline, ZRadiusXl)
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
        modifier = Modifier.clip(RoundedCornerShape(ZSizes.radiusSm)).background(colors.interactionConfirmationSurface).padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** 工具权限审批：标题、要执行的内容、每个选项一个按钮。 */
@Composable
private fun PermissionCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val options = payload.objects("options")
    var feedback by remember(interactionId) { mutableStateOf("") }
    fun answer(optionId: String, freeText: String? = null) {
        scope.launch { session.resolveInteraction(interactionId, optionId, freeText) }
    }
    InteractionCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AwaitingBadge(Texts.AWAITING_APPROVAL)
            Text(Texts.NEED_PERMISSION, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        }
        payload.str("toolName")?.let { Text(it, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface) }
        payload.str("summary")?.takeIf { it.isNotBlank() }?.let { Text(it, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface) }
        (payload.str("detail") ?: payload.pathStr("display", "title"))?.takeIf { it.isNotBlank() }?.let {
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
 */
@Composable
private fun UserInputCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val questions = payload.objects("questions")
    val simpleOptions = payload.objects("options")
    val freeText = payload.bool("freeText") == true
    val picks = remember(interactionId) { mutableStateMapOf<String, List<String>>() }
    var text by remember(interactionId) { mutableStateOf("") }

    fun submit(action: String, content: JsonObject) {
        scope.launch { session.resolveInteractionWithContent(interactionId, action, content) }
    }

    InteractionCard {
        payload.str("prompt")?.takeIf { it.isNotBlank() }?.let { Text(it, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface) }
        if (questions.isNotEmpty()) {
            questions.forEach { question ->
                val questionText = question.str("question") ?: ""
                val multi = question.bool("multiSelect") == true
                val chosen = picks[questionText].orEmpty()
                question.str("header")?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
                Text(questionText, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    question.objects("options").forEach { option ->
                        val value = option.str("value") ?: return@forEach
                        val selected = value in chosen
                        OptionRow(
                            label = option.str("label") ?: value,
                            description = option.str("description"),
                            selected = selected,
                        ) {
                            picks[questionText] = when {
                                selected -> chosen - value
                                multi -> chosen + value
                                else -> listOf(value)
                            }
                        }
                    }
                }
            }
        } else {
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
            ZTextField(value = text, onValueChange = { text = it }, placeholder = StringsChat.INTERACTION_ANSWER_PLACEHOLDER, modifier = Modifier.fillMaxWidth(), singleLine = false)
        }
        Row(modifier = Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (questions.isNotEmpty()) {
                ZButton(Texts.CANCEL, onClick = { submit("cancel", jsonObj()) })
                ZButton(
                    Texts.CONFIRM,
                    onClick = {
                    val content = jsonObj(*questions.map { question ->
                        val key = question.str("question") ?: ""
                        val values = picks[key].orEmpty()
                        key to (if (values.isNotEmpty()) values else listOf(text))
                    }.toTypedArray())
                        submit("accept", content)
                    },
                    primary = true,
                    enabled = questions.all { picks[it.str("question")].orEmpty().isNotEmpty() || text.isNotBlank() },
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
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(ZSizes.radiusLg))
            .zClickable(shape = RoundedCornerShape(ZSizes.radiusLg), selected = selected, onClick = onClick)
            .border(1.dp, if (selected) colors.foregroundSubtle else MaterialTheme.colorScheme.outline, RoundedCornerShape(ZSizes.radiusLg))
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        if (!description.isNullOrBlank()) Text(description, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
    }
}

/** 其它类型的交互（插件安装、Hook 审核）：先显示内容；有选项就给按钮。 */
@Composable
private fun GenericInteractionCard(interaction: JsonObject, payload: JsonObject, session: ConversationSession) {
    val scope = rememberCoroutineScope()
    val interactionId = interaction.str("interactionId") ?: return
    val options = payload.objects("options")
    InteractionCard {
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
