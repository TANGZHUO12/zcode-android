package com.tangzhuo.zcode.data

/**
 * 「读一份列表，换目标后旧的那次回来得再晚也不许覆盖新的」——技能、命令、钩子几页的仓库共用的一个机关。
 * 每次读取先领一张票；回来时票不是最新的就丢掉。
 */
internal class RequestGate {
    private var latest = 0

    fun open(): Int = ++latest

    fun isCurrent(ticket: Int): Boolean = ticket == latest

    /** 让在途的读取全部作废（断开连接）。 */
    fun invalidate() {
        latest++
    }
}
