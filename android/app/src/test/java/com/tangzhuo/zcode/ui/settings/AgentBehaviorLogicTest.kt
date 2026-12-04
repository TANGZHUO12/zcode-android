package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 「行为与工具」页各项设置的默认值和动态工作流那一行的规则（对照上游 validationAppSettings.ts、DynamicWorkflowModeSetting.tsx）。 */
class AgentBehaviorLogicTest {
    @Test
    fun `settings that were never written fall back to their defaults`() {
        for (settings in listOf(null, jsonObj())) {
            assertEquals("off", AgentBehaviorSettings.toolSearchMode(settings))
            assertTrue(AgentBehaviorSettings.nativeSearchEnhancementsEnabled(settings))
            assertFalse(AgentBehaviorSettings.totalTokensReminderEnabled(settings))
            assertTrue(AgentBehaviorSettings.agentAlwaysBackgroundEnabled(settings))
            assertTrue(AgentBehaviorSettings.askUserQuestionAutoResolutionEnabled(settings))
            assertFalse(AgentBehaviorSettings.pluginAutoRecommendationEnabled(settings))
            assertFalse(AgentBehaviorSettings.modelIoFullRetentionEnabled(settings))
            assertTrue(AgentBehaviorSettings.showReasoning(settings))
            assertFalse(AgentBehaviorSettings.showTodos(settings))
        }
    }

    @Test
    fun `written settings are read back`() {
        val settings = jsonObj(
            "toolSearchMode" to "local",
            "nativeSearchEnhancementsEnabled" to false,
            "totalTokensReminderEnabled" to true,
            "agentAlwaysBackgroundEnabled" to false,
            "askUserQuestionAutoResolutionEnabled" to false,
            "pluginAutoRecommendationEnabled" to true,
            "modelIoFullRetentionEnabled" to true,
            "messageStreamShowReasoning" to false,
            "messageStreamShowTodos" to true,
        )
        assertEquals("local", AgentBehaviorSettings.toolSearchMode(settings))
        assertFalse(AgentBehaviorSettings.nativeSearchEnhancementsEnabled(settings))
        assertTrue(AgentBehaviorSettings.totalTokensReminderEnabled(settings))
        assertFalse(AgentBehaviorSettings.agentAlwaysBackgroundEnabled(settings))
        assertFalse(AgentBehaviorSettings.askUserQuestionAutoResolutionEnabled(settings))
        assertTrue(AgentBehaviorSettings.pluginAutoRecommendationEnabled(settings))
        assertTrue(AgentBehaviorSettings.modelIoFullRetentionEnabled(settings))
        assertFalse(AgentBehaviorSettings.showReasoning(settings))
        assertTrue(AgentBehaviorSettings.showTodos(settings))
    }

    @Test
    fun `followup mode is guide only when the user explicitly picked it`() {
        assertEquals("guide", AgentBehaviorSettings.followupMode(jsonObj("zcodeInteractionBehavior" to "guide")))
        assertEquals("queue", AgentBehaviorSettings.followupMode(jsonObj("zcodeInteractionBehavior" to "queue")))
        assertEquals("queue", AgentBehaviorSettings.followupMode(jsonObj()))
        // 设置还没读到：不知道用户要什么，不往会话里发命令。
        assertNull(AgentBehaviorSettings.followupMode(null))
    }

    @Test
    fun `the dynamic workflow row needs a snapshot with an offered mode`() {
        assertNull(dynamicWorkflowSettingView(null))
        assertNull(dynamicWorkflowSettingView(jsonObj("mode" to "alwaysOn", "enabled" to true)))
        assertNull(dynamicWorkflowSettingView(jsonObj("offeredMode" to "something-else")))
    }

    @Test
    fun `the dynamic workflow row shows the effective mode and the offered one`() {
        // 手机上实测的返回：没选过，生效的就是服务端提供的。
        val plain = dynamicWorkflowSettingView(jsonObj("mode" to "onDemand", "enabled" to true, "source" to "default", "offeredMode" to "onDemand"))
        assertEquals(DynamicWorkflowSettingView("onDemand", "onDemand"), plain)
        // 用户明确选了「始终开启」。
        val chosen = dynamicWorkflowSettingView(jsonObj("mode" to "alwaysOn", "enabled" to true, "source" to "default", "offeredMode" to "onDemand", "userMode" to "alwaysOn"))
        assertEquals(DynamicWorkflowSettingView("alwaysOn", "onDemand"), chosen)
        // 生效模式读不懂时按提供的模式显示。
        val broken = dynamicWorkflowSettingView(jsonObj("mode" to "later-version", "offeredMode" to " disabled "))
        assertEquals(DynamicWorkflowSettingView("disabled", "disabled"), broken)
    }

    @Test
    fun `picking the offered mode deletes the user's choice`() {
        assertEquals("", dynamicWorkflowModePatch("onDemand", "onDemand"))
        assertEquals("alwaysOn", dynamicWorkflowModePatch("alwaysOn", "onDemand"))
        assertEquals("", dynamicWorkflowModePatch("disabled", "disabled"))
    }
}
