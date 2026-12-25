package com.tangzhuo.zcode.engine

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder

data class PythonWorkerRequest(val port: Int, val token: String, val role: String, val requestKey: String, val workspace: String = "")

/**
 * 跑 Python 的服务：`android:process=":python"`，独立进程。
 * 普通 worker（python-worker.py）与内置受控调试 worker（python-debug-worker.py）都是这个服务里的子进程，
 * 各自独立解释器、独立配置和日志，互不共享 sys.modules。
 */
class PythonService : Service() {
    private val binder = Binder()

    override fun onBind(intent: Intent?): IBinder {
        startWorker(intent)
        return binder
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startWorker(intent)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        PythonHost.stop()
        super.onDestroy()
    }

    /** 只解析、校验并投递到 PythonHost 的后台串行工作线程；本方法立即返回，绝不在服务主线程 prepareRuntime/起子进程。 */
    private fun startWorker(intent: Intent?) {
        val request = parseWorkerRequest(
            port = intent?.getIntExtra(EXTRA_PORT, 0) ?: 0,
            token = intent?.getStringExtra(EXTRA_TOKEN),
            role = intent?.getStringExtra(EXTRA_ROLE),
            requestKey = intent?.getStringExtra(EXTRA_REQUEST_KEY),
            workspace = intent?.getStringExtra(EXTRA_WORKSPACE),
        ) ?: return
        if (!isValidWorkerLaunch(request)) return
        if (request.role == ROLE_DEBUG) {
            PythonHost.startDebug(this, request.port, request.token, request.requestKey, request.workspace)
        } else {
            PythonHost.start(this, request.port, request.token)
        }
    }

    companion object {
        const val EXTRA_PORT = "port"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_ROLE = "role"
        const val EXTRA_REQUEST_KEY = "requestKey"
        const val EXTRA_WORKSPACE = "workspace"
        const val ROLE_NORMAL = "python"
        const val ROLE_DEBUG = "python-debug"

        /** 纯逻辑（JVM 单测直接测）：端口必须 1..65535；role 白名单只有 python-debug 走调试，其它归一成 python。 */
        internal fun parseWorkerRequest(port: Int, token: String?, role: String?, requestKey: String?, workspace: String? = null): PythonWorkerRequest? {
            if (port !in 1..65535) return null
            val cleanRole = if (role == ROLE_DEBUG) ROLE_DEBUG else ROLE_NORMAL
            val cleanKey = requestKey
                ?.takeIf { it.isNotEmpty() && it.length <= 128 && it.none { ch -> ch.isISOControl() } }
                .orEmpty()
            val cleanWorkspace = if (cleanRole == ROLE_DEBUG) {
                workspace?.takeIf { isAbsoluteWorkspaceSyntax(it) }.orEmpty()
            } else {
                ""
            }
            return PythonWorkerRequest(port, token ?: "", cleanRole, cleanKey, cleanWorkspace)
        }

        private fun isAbsoluteWorkspaceSyntax(value: String): Boolean =
            value.length in 2..4096 && value.startsWith("/") && value.none { ch -> ch.isISOControl() }

        /** 纯逻辑：端口 1..65535，worker 必须有自己的专属 token；调试 worker 还必须带非空 requestKey 与绝对 workspace。 */
        internal fun isValidWorkerLaunch(request: PythonWorkerRequest): Boolean {
            if (request.port !in 1..65535 || request.token.isEmpty()) return false
            return request.role != ROLE_DEBUG || (request.requestKey.isNotEmpty() && isAbsoluteWorkspaceSyntax(request.workspace))
        }
    }
}
