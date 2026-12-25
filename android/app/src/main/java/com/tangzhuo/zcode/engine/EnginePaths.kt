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

    /**
     * 引擎入口在服务端开始监听后写入：{ port, token, url, pid, ... }。
     * 1.7.4 起放在 run/private（秘密目录，模型那边读写都不许：文件护栏的 SECRET_ROOTS 里）；access-token 和
     * CLI 管理令牌的临时交接文件 cli-admin-token 也在同一目录。
     * files/run 本身保持可读（guard-rules.json 要给统一入口和启动器读）。
     */
    fun statusFile(context: Context) = File(context.filesDir, "run/private/engine-status.json")

    /**
     * CLI 设置页的管理令牌（1.6.7）：界面进程经 Intent 交给 :engine，启动 Node 之前写在这里（0600），
     * 引擎入口读一次后立刻删除。不走环境变量（环境变量会留在 /proc/<引擎进程>/environ 里，unsetenv 抹不掉），
     * 也不写进状态文件；和状态文件、access-token 一样在秘密目录（模型读不到也写不了）。
     */
    fun cliAdminTokenFile(context: Context) = File(context.filesDir, "run/private/cli-admin-token")

    /** NAS 开关与期望配对配置的一次性启动交接；含钥匙，只能放秘密目录，引擎读取后立刻删除。 */
    fun nasStartupFile(context: Context) = File(context.filesDir, "run/private/nas-startup.json")

    /**
     * 用户在通知栏点了「停止引擎」：引擎进程在停之前写下开机后的毫秒数。界面进程发现引擎没了时先看它——
     * 是用户停的就不再把引擎拉起来（时间不晚于界面这次启动引擎的时刻的，是以前留下的，不算）。
     */
    fun stopRequestFile(context: Context) = File(context.filesDir, "run/engine-stop.requested")

    fun tmpDir(context: Context) = File(context.cacheDir, "tmp")

    fun certsDir(context: Context) = File(context.filesDir, "certs")

    /** 在这台手机上编安卓 App 用的签名密钥（引擎第一次启动时生成，相当于安卓开发里的 debug.keystore）。只许读（文件护栏）。 */
    fun signingDir(context: Context) = File(context.filesDir, "signing")

    /** 上一次安装自己编出来的 App 的结果，界面进程写、`zc install-status` 读。 */
    fun installStatusFile(context: Context) = File(context.filesDir, "run/install-status.json")

    /**
     * 无线调试私钥的保险箱通道（AdbwKeyVault）的名字：引擎进程里，Node 和同进程的 Kotlin 之间用。
     * 只是个名字（取 App 私有目录下的一个路径，保证只有这个 App 用得上），磁盘上不建文件——安卓的本机套接字在抽象命名空间里。
     * 只在本进程里用（那一头核对来连的进程号），引擎每次启动时重建。
     */
    fun adbwKeyVaultName(context: Context) = File(context.filesDir, "run/adbw-keyvault.sock").absolutePath
}
