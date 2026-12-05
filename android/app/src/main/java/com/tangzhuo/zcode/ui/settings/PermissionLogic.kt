package com.tangzhuo.zcode.ui.settings

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.tangzhuo.zcode.engine.FileAccessScope
import com.tangzhuo.zcode.ui.Texts

/**
 * 「权限」分区的纯逻辑：系统现在给了哪些权限、点一下开关该做什么、跳哪个系统页面。
 * 照涂鸦版 DSH 的 `feature/settings/PermissionCatalog.kt` 和 `KeepAliveLauncher.kt`，只留 ZCode 用得到的四项
 * （通知、电池优化豁免、所有文件访问、安装自己编出来的 App）。
 */

/** 系统现在给了哪些权限。 */
data class SystemGrants(
    val notifications: Boolean,
    val batteryExempt: Boolean,
    val allFiles: Boolean,
    /** 「安装未知应用」：装这台手机上自己编出来的 App 要用。 */
    val installApps: Boolean = false,
)

/** 现读一遍系统状态（不能缓存：用户随时可能在系统设置里改）。 */
fun readSystemGrants(context: Context): SystemGrants = SystemGrants(
    // Android 13 起通知是运行时权限；更早的系统只有「总开关」。areNotificationsEnabled 两种都认。
    notifications = NotificationManagerCompat.from(context).areNotificationsEnabled(),
    batteryExempt = context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true,
    allFiles = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Environment.isExternalStorageManager()
    } else {
        // Android 10 没有「所有文件访问」，用的是旧的读写存储权限。
        ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    },
    installApps = context.packageManager.canRequestPackageInstalls(),
)

/** 在这台手机上，通知权限能不能用弹框申请（Android 13 起）。更早的系统只能去设置页开。 */
fun notificationRuntimeRequestSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

/** 点「任务通知」的开关该做什么。 */
sealed interface NotificationToggle {
    /** 弹系统的授权框。 */
    data object RequestPermission : NotificationToggle

    /** 跳到系统里这个 App 的通知设置。 */
    data object OpenSettings : NotificationToggle

    /** 权限有了，这就是个普通的开关：在开和关之间切。 */
    data class SetEnabled(val enabled: Boolean) : NotificationToggle
}

/**
 * @param granted 系统让不让发通知。[enabled] 是「任务通知」这个偏好现在开没开。
 * @param runtimeRequestSupported 这台手机能不能用弹框申请通知权限（见 [notificationRuntimeRequestSupported]）；不能的话只能去设置页。
 */
fun notificationToggle(granted: Boolean, enabled: Boolean, runtimeRequestSupported: Boolean): NotificationToggle = when {
    !granted -> if (runtimeRequestSupported) NotificationToggle.RequestPermission else NotificationToggle.OpenSettings
    else -> NotificationToggle.SetEnabled(!enabled)
}

/**
 * 弹完系统的授权框还是没给：如果系统以后也不会再弹了（用户选了「不再询问」，或者在系统设置里关掉并且固定了），
 * 就改去系统的通知设置页；以后还问得出来的就什么都不做，等用户下次再点。
 *
 * @param canAskAgain 系统还肯不肯再弹框（`shouldShowRequestPermissionRationale`）。
 */
fun afterNotificationRequest(granted: Boolean, canAskAgain: Boolean): NotificationToggle? = when {
    granted || canAskAgain -> null
    else -> NotificationToggle.OpenSettings
}

private fun Context.packageUri(): Uri = Uri.parse("package:$packageName")

private fun appDetails(context: Context) =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, context.packageUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

fun notificationSettingsIntent(context: Context) =
    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/** 系统的「把 ZCode 加入忽略电池优化名单」确认框。 */
fun batteryExemptionRequestIntent(context: Context) =
    Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, context.packageUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/** 系统里这个 App 的「应用电池用量」页（可以在这里把 ZCode 设成「不受限制」）。是个隐藏的入口，不是每台机器都有。 */
fun appBatteryUsageIntent(context: Context) =
    Intent("android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL", context.packageUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

fun allFilesAccessIntent(context: Context) =
    Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, context.packageUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/** 系统里这个 App 的「允许来自此来源的应用」页：装自己编出来的 App 要在这里打开。 */
fun installAppsIntent(context: Context) =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, context.packageUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/**
 * 按先后试着打开这些系统页面，第一个能打开的为止；都打不开就退到这个 App 的详情页。返回有没有打开成功。
 * 隐式启动不需要包可见性，所以这里直接试，不用先 resolve。
 *
 * @param start 怎么启动一个页面。界面里要用「要结果」的方式启动（见 `PermissionsSection`）：从系统页面回来时才有回调，
 *  能在那儿重读系统的状态。打不开时抛异常就行，这里会接着试下一个。
 */
fun openSystemPage(context: Context, intents: List<Intent>, start: (Intent) -> Unit): Boolean {
    for (intent in intents) {
        if (runCatching { start(intent) }.isSuccess) return true
    }
    return runCatching { start(appDetails(context)) }.isSuccess
}

/** 文件访问范围每一档的说明（`docs/01` 第 41 条）：如实写明这一档挡得住什么。 */
fun fileScopeDescription(scope: FileAccessScope): String = when (scope) {
    FileAccessScope.Downloads -> Texts.FILE_ACCESS_SCOPE_DOWNLOADS_DESC
    FileAccessScope.Storage -> Texts.FILE_ACCESS_SCOPE_STORAGE_DESC
}
