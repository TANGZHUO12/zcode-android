package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.Notice

/** 把数据层的提示翻译成给用户看的文字。 */
fun noticeText(notice: Notice): String = when (notice) {
    is Notice.Message -> notice.text
    Notice.NoUsableModel -> Texts.NOTICE_NO_MODEL
    Notice.SwitchFailed -> Texts.NOTICE_SWITCH_FAILED
    Notice.GoalInPlan -> Texts.NOTICE_GOAL_IN_PLAN
    Notice.SessionNotReady -> Texts.NOTICE_SESSION_NOT_READY
}
