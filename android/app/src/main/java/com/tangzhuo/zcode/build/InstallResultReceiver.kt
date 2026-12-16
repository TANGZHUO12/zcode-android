package com.tangzhuo.zcode.build

import android.content.pm.PackageInstaller
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import com.tangzhuo.zcode.ui.StringsSettings

/**
 * 系统安装会话的回调（[ApkInstaller.request] 里 commit 时给的 PendingIntent 指到这里）。跑在界面进程。
 *
 * 三种情况：
 *  - 要用户确认：系统把确认框的 Intent 一起发来，这里把它打开，用户点了「安装」系统才真装；
 *  - 成功：记下结果；请求里带了「装完打开」就把新装的 App 打开；
 *  - 失败：记下原因，给用户看一下（模型那边靠 `zc install-status` 读到同样的原因）。
 * 提示条和原因里的字在 ui/StringsSettings，按界面语言取。
 */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val packageName = intent.getStringExtra(PackageInstaller.EXTRA_PACKAGE_NAME)
        val launch = intent.getBooleanExtra(EXTRA_LAUNCH, false)
        val apk = intent.getStringExtra(EXTRA_APK)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmation = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirmation != null) {
                    runCatching { context.startActivity(confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                        .onFailure { Log.w(TAG, "cannot show the install confirmation", it) }
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                writeInstallState(context, "success", packageName, null, apk)
                val label = runCatching { context.packageManager.getApplicationLabel(context.packageManager.getApplicationInfo(packageName!!, 0)).toString() }.getOrNull()
                toast(context, StringsSettings.APK_INSTALLED.replace("{name}", label ?: packageName ?: StringsSettings.APK_DEFAULT_APP_NAME))
                if (launch && packageName != null) {
                    val open = context.packageManager.getLaunchIntentForPackage(packageName)
                    if (open == null) {
                        Log.w(TAG, "cannot find how to open $packageName (is it visible to this app? see <queries>)")
                    } else {
                        runCatching { context.startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                            .onFailure { Log.w(TAG, "cannot open $packageName", it) }
                    }
                }
            }
            else -> {
                // 用户点了「取消」也算失败，原因写清楚，免得模型以为是自己编得不对。
                val reason = if (status == PackageInstaller.STATUS_FAILURE_ABORTED) StringsSettings.APK_INSTALL_CANCELLED else (intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: StringsSettings.APK_INSTALL_NO_REASON.replace("{code}", status.toString()))
                writeInstallState(context, "failure", packageName, reason, apk)
                toast(context, StringsSettings.APK_NOT_INSTALLED.replace("{reason}", reason))
                Log.i(TAG, "install failed ($status): $reason")
            }
        }
    }

    private fun toast(context: Context, text: String) {
        Handler(Looper.getMainLooper()).post { Toast.makeText(context, text, Toast.LENGTH_LONG).show() }
    }

    companion object {
        private const val TAG = "InstallResult"
        const val EXTRA_LAUNCH = "com.tangzhuo.zcode.build.LAUNCH"
        const val EXTRA_APK = "com.tangzhuo.zcode.build.APK"
    }
}
