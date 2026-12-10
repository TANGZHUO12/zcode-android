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
        bridgeOf(intent)?.let { (port, token) -> PythonHost.start(this, port, token) }
        return binder
    }

    /**
     * 界面进程在引擎重启后会再 startService 一次，把新的桥地址带过来（PythonHost.start 发现地址变了会重连）。
     * 原来这里什么都不做，地址传不到，引擎重启之后 Python 工具就连不上了。
     */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        bridgeOf(intent)?.let { (port, token) -> PythonHost.start(this, port, token) }
        return START_NOT_STICKY
    }

    /** 服务销毁（进程要退出）时把 Python 子进程收掉，不留孤儿。 */
    override fun onDestroy() {
        PythonHost.stop()
        super.onDestroy()
    }

    private fun bridgeOf(intent: Intent?): Pair<Int, String>? {
        val port = intent?.getIntExtra(EXTRA_PORT, 0) ?: 0
        return if (port > 0) port to (intent?.getStringExtra(EXTRA_TOKEN) ?: "") else null
    }

    companion object {
        const val EXTRA_PORT = "port"
        const val EXTRA_TOKEN = "token"
    }
}
