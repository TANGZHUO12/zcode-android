package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.DynamicWorkflowMode
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * 设置里的「行为与工具」（上游 `settingsPageHelpers.tsx` 的 AgentBehaviorSectionContent）：两张卡片，改完即存。
 *
 * 每一项都对照过后端确实会读（`docs/02`「设置页」一节）：前三项和后面几项在新建会话时下发给智能体；
 * 「提问自动继续」「插件自动推荐」「完整保留模型 I/O」改完还会立刻同步给在跑的智能体（`SettingsStore.update`）；
 * 「交互行为」要给当前会话补发一条命令（`AppModel`）；「显示思考过程」「显示待办」只管对话怎么画（`ui/conversation/RowVisibility.kt`）。
 * Mac 版这一页还有一项「回复语言」，这里不做：它的后端只在桌面版的 main 进程里，我们这种服务器模式下智能体永远收不到。
 */
@Composable
fun AgentBehaviorSection(model: AppModel) {
    val settings by model.settings.settings.collectAsStateWithLifecycle()
    val loading by model.settings.loading.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // 上游只有「插件自动推荐」有保存中的状态（存的时候开关点不动）。
    var pluginSaving by remember { mutableStateOf(false) }

    SettingsSectionFrame(model, Zh.SETTINGS_AGENT_BEHAVIOR_TITLE) {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            SettingsCard {
                SettingsRow(
                    Zh.SETTINGS_TOOL_SEARCH,
                    description = Zh.SETTINGS_TOOL_SEARCH_DESCRIPTION,
                    wide = true,
                    // 标题下面还有一段「实验性功能」的说明。
                    detail = {
                        Text(Zh.SETTINGS_TOOL_SEARCH_EXPERIMENTAL_NOTICE, style = ZCodeType.uiSm.copy(lineHeight = 20.sp), color = ZCodeTheme.colors.foregroundSubtle)
                    },
                ) {
                    ZSelect(
                        value = AgentBehaviorSettings.toolSearchMode(settings),
                        options = listOf(
                            AgentBehaviorSettings.TOOL_SEARCH_AUTO to Zh.SETTINGS_TOOL_SEARCH_AUTO,
                            AgentBehaviorSettings.TOOL_SEARCH_LOCAL to Zh.SETTINGS_TOOL_SEARCH_LOCAL,
                            AgentBehaviorSettings.TOOL_SEARCH_OFF to Zh.SETTINGS_TOOL_SEARCH_OFF,
                        ),
                        onSelect = { scope.saveSetting(model, jsonObj("toolSearchMode" to it)) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SwitchRow(
                    Zh.SETTINGS_NATIVE_SEARCH_ENHANCEMENTS,
                    Zh.SETTINGS_NATIVE_SEARCH_ENHANCEMENTS_DESCRIPTION,
                    AgentBehaviorSettings.nativeSearchEnhancementsEnabled(settings),
                ) { scope.saveSetting(model, jsonObj("nativeSearchEnhancementsEnabled" to it)) }
                SwitchRow(
                    Zh.SETTINGS_TOTAL_TOKENS_REMINDER,
                    Zh.SETTINGS_TOTAL_TOKENS_REMINDER_DESCRIPTION,
                    AgentBehaviorSettings.totalTokensReminderEnabled(settings),
                ) { scope.saveSetting(model, jsonObj("totalTokensReminderEnabled" to it)) }
                SwitchRow(
                    Zh.SETTINGS_AGENT_ALWAYS_BACKGROUND,
                    Zh.SETTINGS_AGENT_ALWAYS_BACKGROUND_DESCRIPTION,
                    AgentBehaviorSettings.agentAlwaysBackgroundEnabled(settings),
                ) { scope.saveSetting(model, jsonObj("agentAlwaysBackgroundEnabled" to it)) }
            }

            SettingsCard {
                SettingsRow(Zh.SETTINGS_ZCODE_INTERACTION_BEHAVIOR, description = BrandText.INTERACTION_BEHAVIOR_DESCRIPTION, wide = true) {
                    ZSelect(
                        value = AgentBehaviorSettings.followupMode(settings) ?: AgentBehaviorSettings.FOLLOWUP_QUEUE,
                        options = listOf(
                            AgentBehaviorSettings.FOLLOWUP_QUEUE to Zh.SETTINGS_ZCODE_INTERACTION_BEHAVIOR_OPTION_QUEUE,
                            AgentBehaviorSettings.FOLLOWUP_GUIDE to Zh.SETTINGS_ZCODE_INTERACTION_BEHAVIOR_OPTION_GUIDE,
                        ),
                        onSelect = { scope.saveSetting(model, jsonObj("zcodeInteractionBehavior" to it)) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SwitchRow(
                    Zh.SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION,
                    Zh.SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION_DESCRIPTION,
                    AgentBehaviorSettings.askUserQuestionAutoResolutionEnabled(settings),
                ) { scope.saveSetting(model, jsonObj("askUserQuestionAutoResolutionEnabled" to it)) }
                SwitchRow(
                    Zh.SETTINGS_PLUGIN_AUTO_RECOMMENDATION,
                    Zh.SETTINGS_PLUGIN_AUTO_RECOMMENDATION_DESCRIPTION,
                    AgentBehaviorSettings.pluginAutoRecommendationEnabled(settings),
                    enabled = !loading && !pluginSaving,
                ) { enabled ->
                    pluginSaving = true
                    scope.launch {
                        try {
                            model.settings.update(jsonObj("pluginAutoRecommendationEnabled" to enabled))
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (error: Exception) {
                            model.store.notify(Notice.Message(Zh.SETTINGS_PLUGIN_AUTO_RECOMMENDATION_SAVE_ERROR))
                        } finally {
                            pluginSaving = false
                        }
                    }
                }
                DynamicWorkflowModeRow(model)
                SwitchRow(
                    Zh.SETTINGS_MODEL_IO_FULL_RETENTION,
                    Zh.SETTINGS_MODEL_IO_FULL_RETENTION_DESCRIPTION,
                    AgentBehaviorSettings.modelIoFullRetentionEnabled(settings),
                ) { scope.saveSetting(model, jsonObj("modelIoFullRetentionEnabled" to it)) }
                SwitchRow(
                    Zh.SETTINGS_MESSAGE_STREAM_SHOW_REASONING,
                    Zh.SETTINGS_MESSAGE_STREAM_SHOW_REASONING_DESCRIPTION,
                    AgentBehaviorSettings.showReasoning(settings),
                ) { scope.saveSetting(model, jsonObj("messageStreamShowReasoning" to it)) }
                SwitchRow(
                    Zh.SETTINGS_MESSAGE_STREAM_SHOW_TODOS,
                    Zh.SETTINGS_MESSAGE_STREAM_SHOW_TODOS_DESCRIPTION,
                    AgentBehaviorSettings.showTodos(settings),
                ) { scope.saveSetting(model, jsonObj("messageStreamShowTodos" to it)) }
            }
        }
    }
}

/** 右边是一个开关的设置行。 */
@Composable
private fun SwitchRow(title: String, description: String, checked: Boolean, enabled: Boolean = true, onCheckedChange: (Boolean) -> Unit) {
    SettingsRow(title, description = description) { ZSwitch(checked = checked, enabled = enabled, onCheckedChange = onCheckedChange) }
}

/**
 * 「动态工作流」（上游 DynamicWorkflowModeSetting）：下拉里三项各带图标和一句说明，服务端提供的默认模式标着「默认」。
 * 快照没读到、或者服务端没给出默认模式时整行不显示。选完要经过「写设置 → 同步给智能体 → 重读快照」，
 * 这几百毫秒里先显示用户刚选的值。
 */
@Composable
private fun DynamicWorkflowModeRow(model: AppModel) {
    val config by model.dynamicWorkflow.config.collectAsStateWithLifecycle()
    val syncing by model.dynamicWorkflow.syncing.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val view = remember(config) { dynamicWorkflowSettingView(config) }
    if (view == null) return
    var pending by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(view.mode) { if (pending == view.mode) pending = null }

    SettingsRow(Zh.SETTINGS_DYNAMIC_WORKFLOW, description = Zh.SETTINGS_DYNAMIC_WORKFLOW_DESCRIPTION, wide = true) {
        ZSelect(
            value = pending ?: view.mode,
            options = DynamicWorkflowMode.ALL.map { it to dynamicWorkflowLabel(it) },
            onSelect = { next ->
                pending = next
                scope.launch {
                    try {
                        model.settings.update(jsonObj("dynamicWorkflowMode" to dynamicWorkflowModePatch(next, view.offeredMode)))
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        pending = null
                        model.store.notify(Notice.Message(Zh.SETTINGS_DYNAMIC_WORKFLOW_SAVE_ERROR))
                    }
                }
            },
            modifier = Modifier.fillMaxWidth(),
            icon = ::dynamicWorkflowIcon,
            description = ::dynamicWorkflowLabelDescription,
            badge = { if (it == view.offeredMode) Zh.SETTINGS_DYNAMIC_WORKFLOW_DEFAULT_TAG else null },
            enabled = !syncing,
        )
    }
}

private fun dynamicWorkflowLabel(mode: String): String = when (mode) {
    DynamicWorkflowMode.DISABLED -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_DISABLED
    DynamicWorkflowMode.ON_DEMAND -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ON_DEMAND
    else -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ALWAYS_ON
}

private fun dynamicWorkflowLabelDescription(mode: String): String? = when (mode) {
    // 「关闭」那一项的说明用我们自己的话：上游那句提到「自动化页」，这个 App 里没有自动化（定时）这回事。
    DynamicWorkflowMode.DISABLED -> Texts.DYNAMIC_WORKFLOW_DISABLED_DESCRIPTION
    DynamicWorkflowMode.ON_DEMAND -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ON_DEMAND_DESCRIPTION
    else -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ALWAYS_ON_DESCRIPTION
}

/** 三个图标都从「两个方框加连线」出发：始终开启是完整的；通过命令启用的第二个方框是淡的（上游是虚线）；关闭多一道斜线。 */
private fun dynamicWorkflowIcon(mode: String): ImageVector = when (mode) {
    DynamicWorkflowMode.DISABLED -> ZIcons.DynamicWorkflowOff
    DynamicWorkflowMode.ON_DEMAND -> ZIcons.DynamicWorkflowOnCommand
    else -> ZIcons.DynamicWorkflowAlwaysOn
}
