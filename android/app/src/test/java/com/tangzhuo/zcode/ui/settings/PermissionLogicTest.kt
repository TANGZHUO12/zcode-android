package com.tangzhuo.zcode.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import com.tangzhuo.zcode.engine.FileAccessScope
import com.tangzhuo.zcode.ui.Texts
import org.junit.Test

/** 「权限」分区里任务通知开关的判断（对照涂鸦版 DSH 的 PermissionsSection / PermissionCatalog）。 */
class PermissionLogicTest {
    @Test
    fun `without the permission the switch asks for it first`() {
        // 能弹框的系统：先弹系统的授权框；偏好开没开都不影响。
        assertEquals(NotificationToggle.RequestPermission, notificationToggle(granted = false, enabled = false, runtimeRequestSupported = true))
        assertEquals(NotificationToggle.RequestPermission, notificationToggle(granted = false, enabled = true, runtimeRequestSupported = true))
        // 不能弹框的系统（Android 13 以前）：直接去通知设置。
        assertEquals(NotificationToggle.OpenSettings, notificationToggle(granted = false, enabled = false, runtimeRequestSupported = false))
    }

    @Test
    fun `with the permission the switch is just the preference`() {
        assertEquals(NotificationToggle.SetEnabled(true), notificationToggle(granted = true, enabled = false, runtimeRequestSupported = true))
        assertEquals(NotificationToggle.SetEnabled(false), notificationToggle(granted = true, enabled = true, runtimeRequestSupported = false))
    }

    @Test
    fun `a refused request leads to system settings only when the system will never ask again`() {
        // 给了：什么都不用做。
        assertNull(afterNotificationRequest(granted = true, canAskAgain = false))
        // 没给，但系统以后还肯弹框：等用户下次再点，不硬拉去设置。
        assertNull(afterNotificationRequest(granted = false, canAskAgain = true))
        // 没给，系统也不会再弹了（用户固定拒绝了）：带去系统的通知设置。
        assertEquals(NotificationToggle.OpenSettings, afterNotificationRequest(granted = false, canAskAgain = false))
    }

    @Test
    fun `the file access scope defaults to the narrow one and each one explains what it really blocks`() {
        assertEquals(FileAccessScope.Downloads, FileAccessScope.fromKey(null))
        assertEquals(FileAccessScope.Downloads, FileAccessScope.fromKey("nonsense"))
        assertEquals(FileAccessScope.Storage, FileAccessScope.fromKey("storage"))
        assertEquals(Texts.FILE_ACCESS_SCOPE_DOWNLOADS_DESC, fileScopeDescription(FileAccessScope.Downloads))
        assertEquals(Texts.FILE_ACCESS_SCOPE_STORAGE_DESC, fileScopeDescription(FileAccessScope.Storage))
        // 那一档 narrower 的说明必须如实说到 Bash 挡不住刻意绕过（docs/01 第 41 条）。
        assertTrue(Texts.FILE_ACCESS_SCOPE_DOWNLOADS_DESC.contains("挡不住"))
    }
}
