package com.tangzhuo.zcode.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.util.Log
import androidx.core.app.NotificationCompat
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.data.ConversationSession
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.UiPrefs
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * 任务通知（上游 `hooks/useTaskNotifications.ts` 加桌面端的 `desktopNotifications.ts`）。照 Mac 版的规则：
 *
 *  - 有任务刚跑完或出错：发「任务已完成」/「任务出错」，正文是任务标题；
 *  - 当前打开的任务在等确认、等回复、等批准计划：发对应的提示（只发新出现的，已经在等的不重复发）；
 *  - App 在前台时一条都不发（用户正看着）；同一条 3 秒内不重复发；
 *  - 点通知打开那个任务。总开关和「通知声音」在设置的常规页里。
 *
 * 任务摘要来自 AppStore 的实时状态；交互来自当前会话的快照。刚订阅上时拿到的第一份数据只当基线，
 * 不拿它发通知（否则一打开 App 就把早就结束的任务都通知一遍）。
 */
class TaskNotifier(
    private val context: Context,
    private val openIntent: (String) -> Intent,
    private val activity: StateFlow<Map<String, JsonObject>>,
    private val session: StateFlow<ConversationSession?>,
    private val prefs: UiPrefs,
    private val inForeground: StateFlow<Boolean>,
    private val scope: CoroutineScope,
) {
    /** 上一次的任务摘要，用来找「刚结束」的任务。null 表示还没拿到第一份。 */
    private var previous: Map<String, JsonObject>? = null

    /** 当前会话里已经见过的交互 ID；换会话后重置。 */
    private var seenInteractions: Pair<String, Set<String>>? = null

    /** 最近发过的通知：去重键 → 发送时刻。 */
    private val recent = HashMap<String, Long>()

    init {
        scope.launch {
            activity.collect { now ->
                val before = previous
                previous = now
                if (before != null) terminalNotices(before, now).forEach(::show)
            }
        }
        scope.launch {
            session.collectLatest { current ->
                if (current == null) {
                    seenInteractions = null
                    return@collectLatest
                }
                current.model.collect { model ->
                    if (model == null) return@collect
                    val ids = model.pendingInteractions.mapNotNull { it.str("interactionId") }.toSet()
                    val seen = seenInteractions
                    if (seen == null || seen.first != model.sessionId) {
                        seenInteractions = model.sessionId to ids
                        return@collect
                    }
                    interactionNotices(model.sessionId, seen.second, model.pendingInteractions, model.title).forEach(::show)
                    seenInteractions = model.sessionId to seen.second + ids
                }
            }
        }
    }

    private fun show(notice: TaskNotice) {
        if (notice.title.isBlank() || notice.body.isBlank()) return
        // 两个开关各管一件事：用户在设置里关了「任务通知」；或者 App 正在前台（用户看着呢）。都不发。
        if (!prefs.taskNotifications.value) return
        if (inForeground.value) {
            Log.i(TAG, "app is in the foreground, not showing: ${notice.key}")
            return
        }
        val now = System.currentTimeMillis()
        recent.entries.removeAll { now - it.value >= DEDUPE_WINDOW_MS }
        val last = recent[notice.key]
        if (last != null && now - last < DEDUPE_WINDOW_MS) return
        recent[notice.key] = now

        val manager = context.getSystemService(NotificationManager::class.java)
        // 渠道只由 UI 进程按原参数幂等确保存在；Android 不会用重复创建覆盖用户后来改过的系统设置。
        ensureChannel(context)
        if (!manager.areNotificationsEnabled()) {
            Log.i(TAG, "notifications are disabled for this app in system settings, not showing: ${notice.key}")
            return
        }
        // 只把「任务通知」这个子渠道关掉时，总开关仍然是开的。
        // 不查这一层就会继续打「shown」，其实系统根本没展示。
        val channel = manager.getNotificationChannel(CHANNEL_ID)
        if (channel != null && channel.importance == NotificationManager.IMPORTANCE_NONE) {
            Log.i(TAG, "channel $CHANNEL_ID is disabled, not showing: ${notice.key}")
            return
        }
        val intent = openIntent(notice.taskId)
        val contentIntent = PendingIntent.getActivity(context, notice.key.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zcode)
            .setContentTitle(notice.title)
            .setContentText(notice.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notice.body))
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            // 关掉「通知声音」就不出声（渠道的声音是给别的通知留的）。
            .setSilent(!prefs.notificationSound.value)
            .build()
        try {
            manager.notify(notice.key.hashCode(), notification)
            Log.i(TAG, "shown: ${notice.key}")
        } catch (error: SecurityException) {
            Log.w(TAG, "no notification permission", error)
        }
    }

    companion object {
        private const val TAG = "TaskNotifier"
        internal const val CHANNEL_ID = "task_notifications"

        /** 只在 UI 进程调用；渠道已存在时不重建、不改用户当前的重要性或声音设置。 */
        internal fun ensureChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            val channel = NotificationChannel(CHANNEL_ID, Zh.SETTINGS_NOTIFICATION, NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build())
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }

        /** 上游 TASK_NOTIFICATION_DEDUPE_WINDOW_MS。 */
        private const val DEDUPE_WINDOW_MS = 3_000L
    }
}
