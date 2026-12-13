package com.tangzhuo.zcode.engine

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder

/**
 * 媒体处理进程（1.6.6，`:media`）：所有会话共用一个。
 *
 * 为什么单独一个进程：媒体能力全在安卓平台 API 上（Media3 / MediaCodec / Bitmap），Node 调不到；放在界面进程里会和
 * 滑动、打字抢资源（合成一条 60 秒的片子要占图形处理器和内存）。所以照 `:python` 的做法：界面进程绑着它起，
 * 跑完空闲由系统回收；它的内存算进 45% 的预算（MediaHost 开工前会查）。
 *
 * 和界面进程只通过 Intent 交接：桥的端口和令牌随 Intent 带过来。绑上（onBind）和每次 start（onStartCommand）都交给
 * [MediaHost.start]——引擎重启之后端口和令牌会变，MediaHost 发现地址变了就关掉旧连接、连新的。
 * 以前这里只在 host 不存在时才新建，旧连接断了也不换，引擎一重启媒体工具就永久失效（和 PythonService 以前同一个毛病）。
 */
class MediaService : Service() {
    private val binder = Binder()

    override fun onBind(intent: Intent?): IBinder {
        bridgeOf(intent)?.let { (port, token) -> MediaHost.start(this, port, token) }
        return binder
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        bridgeOf(intent)?.let { (port, token) -> MediaHost.start(this, port, token) }
        return START_NOT_STICKY
    }

    /** 服务销毁（进程要退出）时把宿主收掉：不再连桥、转码线程退出。 */
    override fun onDestroy() {
        MediaHost.stop()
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
