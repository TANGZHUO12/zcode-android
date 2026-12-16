package com.tangzhuo.zcode.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.ui.StringsSettings

/**
 * 「登录完成」的通知。登录的授权网页在系统浏览器里打开时（Q25 版的行办法），用户授权完通常还停在浏览器里，
 * 而登录已经在后台完成了；发这条通知，点一下就回到 App，不用去最近任务里翻。
 * 和任务通知走同一套开关（权限页的「任务通知」，`TaskNotifier`）；没给通知权限时就不发，不影响登录本身。
 */
object LoginNotifier {
    private const val TAG = "LoginNotifier"
    private const val CHANNEL_ID = "task_notifications"
    const val NOTIFICATION_ID = 0x5A11

    fun notifySignedIn(context: Context, openIntent: Intent) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, StringsSettings.NOTICE_CHANNEL_LOGIN, NotificationManager.IMPORTANCE_DEFAULT).apply { setShowBadge(false) })
        }
        if (!manager.areNotificationsEnabled()) {
            Log.i(TAG, "notifications disabled, skip")
            return
        }
        val contentIntent = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zcode)
            .setContentTitle(StringsSettings.NOTICE_SIGNED_IN_TITLE)
            .setContentText(StringsSettings.NOTICE_SIGNED_IN_TEXT)
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify(NOTIFICATION_ID, notification) }
            .onFailure { Log.w(TAG, "cannot show", it) }
    }
}
