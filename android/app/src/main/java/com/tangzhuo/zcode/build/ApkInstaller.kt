package com.tangzhuo.zcode.build

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.util.Log
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.ui.StringsSettings
import org.json.JSONObject
import java.io.File
import java.time.Instant

private const val TAG = "ApkInstaller"

/** 安装请求没发出去的原因。[code] 会原样回到引擎那边（`zc install` 据此决定退出码和提示）。 */
class InstallFailure(val code: String, message: String) : Exception(message)

/** 把一次安装的进展记到状态文件里，引擎那边 `zc install-status` 读它。 */
internal fun writeInstallState(context: Context, status: String, packageName: String?, message: String?, apk: String?) {
    runCatching {
        val file = EnginePaths.installStatusFile(context)
        file.parentFile?.mkdirs()
        file.writeText(
            JSONObject()
                .put("status", status)
                .put("packageName", packageName ?: JSONObject.NULL)
                .put("message", message ?: JSONObject.NULL)
                .put("apk", apk ?: JSONObject.NULL)
                .put("time", Instant.now().toString())
                .toString(2),
        )
    }.onFailure { Log.w(TAG, "cannot write the install status", it) }
}

/**
 * 把模型在这台手机上编出来的 APK 装进系统（`docs/02`「在手机上编安卓 App」）。
 *
 * 只有界面进程能做：要拿着界面的上下文开系统的安装会话。引擎那边的 `zc install` 经 browser-bridge 把请求转过来
 * （tool = `install_apk`，见 [com.tangzhuo.zcode.ui.panel.BrowserSession]）。
 *
 * 需要用户给过「安装未知应用」的权限（清单里的 `REQUEST_INSTALL_PACKAGES` + 「设置 → 权限 → 安装自己编出来的 App」）。
 * 即使给了，每次安装系统也都会弹确认框、由用户点「安装」——这是安卓的规定，也是这里的底线：
 * 模型只能「请求安装」，装不装最终由用户决定。所以这个类不做、也做不到静默安装。
 */
class ApkInstaller(private val context: Context) {

    /** 用户给没给「安装未知应用」的权限。 */
    fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    /**
     * 请求安装 [apkPath]。立刻返回：系统随后弹确认框，最终结果由 [InstallResultReceiver] 写进状态文件。
     * 发不出去时抛 [InstallFailure]。
     */
    fun request(apkPath: String, launch: Boolean) {
        // 这两句原因用户看得到（检查更新装不上时显示在更新卡片上），所以走 ui/StringsSettings、按界面语言取。
        if (!canInstall()) throw InstallFailure("permission_required", StringsSettings.APK_INSTALL_NO_PERMISSION)
        val file = File(apkPath).canonicalFile
        if (!file.isFile) throw InstallFailure("not_found", StringsSettings.APK_INSTALL_NOT_FOUND.replace("{path}", apkPath))
        writeInstallState(context, "pending", null, null, file.path)

        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setInstallReason(PackageManager.INSTALL_REASON_USER)
        }
        val sessionId = installer.createSession(params)
        try {
            installer.openSession(sessionId).use { session ->
                session.openWrite("base.apk", 0, file.length()).use { output ->
                    file.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                // 结果回给 InstallResultReceiver；请求号用会话号，免得先后两次安装串了结果。
                // 这个 PendingIntent 必须是可变的（FLAG_MUTABLE）：安卓 14 起系统要往里填安装结果和确认框的 Intent，
                // 给成不可变的会直接报错「The commit() status receiver should come from a mutable PendingIntent」。
                // 指向的是我们自己不导出的接收器，系统之外没人能拿到它。
                val intent = Intent(context, InstallResultReceiver::class.java)
                    .putExtra(InstallResultReceiver.EXTRA_LAUNCH, launch)
                    .putExtra(InstallResultReceiver.EXTRA_APK, file.path)
                val pending = PendingIntent.getBroadcast(context, sessionId, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
                session.commit(pending.intentSender)
            }
            Log.i(TAG, "install requested for $apkPath (session $sessionId)")
        } catch (failure: Exception) {
            runCatching { installer.abandonSession(sessionId) }
            Log.w(TAG, "cannot request the install of $apkPath", failure)
            throw InstallFailure("session_failed", failure.message ?: failure.toString())
        }
    }
}
