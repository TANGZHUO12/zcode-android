package com.tangzhuo.zcode.engine

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder

/**
 * 跑 Python 的服务：`android:process=":python"`，独立进程。
 *
 * 为什么独立：脚本可能卡死、吃光内存、把进程搞崩。放在独立进程里，界面和引擎不受影响，超时/内存超限时直接杀这个进程。
 * 界面进程绑着它（BIND_AUTO_CREATE），被杀之后系统会重新拉起来；桥的地址随绑定 Intent 带过来。
 */
class PythonService : Service() {
    private val binder = Binder()

    override fun onBind(intent: Intent?): IBinder {
        if (intent != null && intent.getIntExtra(EXTRA_PORT, 0) > 0) {
            PythonHost.start(this, intent.getIntExtra(EXTRA_PORT, 0), intent.getStringExtra(EXTRA_TOKEN) ?: "")
        }
        return binder
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_NOT_STICKY

    companion object {
        const val EXTRA_PORT = "port"
        const val EXTRA_TOKEN = "token"
    }
}
