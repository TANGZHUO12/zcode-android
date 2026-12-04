package com.tangzhuo.zcode.engine

import android.content.Context
import java.io.File

/** 引擎相关的目录。:main 和 :engine 两个进程共用同一个 filesDir，靠这些路径交接状态。 */
object EnginePaths {
    /** 引擎根目录：每个引擎版本一个子目录 engine/<版本>。 */
    fun engineRoot(context: Context) = File(context.filesDir, "engine")

    /** 放指向可执行文件的符号链接（node、rg）。 */
    fun binDir(context: Context) = File(context.filesDir, "bin")

    /** 引擎的 HOME，也是 ZCode 数据（~/.zcode）和默认工作目录所在。 */
    fun homeDir(context: Context) = File(context.filesDir, "home")

    fun logsDir(context: Context) = File(context.filesDir, "logs").apply { mkdirs() }

    /** 当前这次运行的 Node stderr/stdout。 */
    fun currentLog(context: Context) = File(logsDir(context), "engine.log")

    /** 引擎入口在服务端开始监听后写入：{ port, token, url, pid, ... }。 */
    fun statusFile(context: Context) = File(context.filesDir, "run/engine-status.json")

    fun tmpDir(context: Context) = File(context.cacheDir, "tmp")

    fun certsDir(context: Context) = File(context.filesDir, "certs")
}
