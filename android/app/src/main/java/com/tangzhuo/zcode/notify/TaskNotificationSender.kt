package com.tangzhuo.zcode.notify

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.ui.MainActivity

/** :engine 里唯一的任务通知出口；渠道、权限、声音、点击行为与原 TaskNotifier 相同。 */
internal class TaskNotificationSender(private val context: Context) {
    fun show(notice: TaskNotice, sound: Boolean) {
        try {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (!manager.areNotificationsEnabled()) {
                Log.i(TAG, "notifications disabled: ${notice.key}")
                return
            }
            val channel = manager.getNotificationChannel(CHANNEL_ID)
            // 不在 :engine 里新建或修改渠道：渠道只由界面进程按用户现有设置创建，缺失时宁可不发。
            if (channel == null || channel.importance == NotificationManager.IMPORTANCE_NONE) {
                Log.i(TAG, "channel unavailable: ${notice.key}")
                return
            }
            val open = Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_TASK_ID, notice.taskId)
            val contentIntent = PendingIntent.getActivity(
                context,
                notice.key.hashCode(),
                open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_zcode)
                .setContentTitle(notice.title)
                .setContentText(notice.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(notice.body))
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .setSilent(!sound)
                .build()
            manager.notify(notice.key, notice.key.hashCode(), notification)
            Log.i(TAG, "shown: ${notice.key}")
        } catch (error: Exception) {
            // 通知失败不改变任务状态，也绝不能拖垮引擎进程。日志不带正文 / 命令 / 参数。
            Log.w(TAG, "cannot show ${notice.key}: ${error.javaClass.simpleName}")
        }
    }

    /** 审批被处理、切换任务或 UI 死亡后撤下对应通知；其它任务的通知不受影响。 */
    fun cancel(key: String) {
        runCatching {
            context.getSystemService(NotificationManager::class.java).cancel(key, key.hashCode())
        }.onFailure { Log.w(TAG, "cannot cancel $key: ${it.javaClass.simpleName}") }
    }

    companion object {
        private const val TAG = "TaskNoticeSender"
        private const val CHANNEL_ID = TaskNotifier.CHANNEL_ID
    }
}
