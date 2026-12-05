package com.tangzhuo.zcode.engine

import android.content.Context
import java.io.File

/**
 * 「在这台手机上编安卓 App」的工具包（不装 JDK）：把 assets 里的 build-tools.zip 解压到 files/build-tools/<版本>，
 * 每个版本只解一次。在 :engine 进程里、启动 Node 之前执行。
 *
 * 包里是 ECJ（编译 Java）、d8（转 dex）、apksigner（签名）——三个都已经是 dex 的 jar，借系统自带的 Java 运行时
 * （/system/bin/app_process）跑——外加编译时对着它编的 android.jar 和一个 LambdaMetafactory 的占位 jar。
 * aapt2 和它的共享库不走这里：它们是要执行的程序，安卓只让执行安装包库目录里的，所以以 libaapt2.so 等的名字直接打进库目录。
 *
 * 解出来的文件一律设成只读：安卓 14 起可写的 dex 文件不许动态加载（`Writable dex file … is not allowed`，
 * 整个进程会直接崩）；文件护栏（engine/file-guard.cjs）也把这个目录列为只许读。
 */
object BuildToolsInstaller {
    private const val ASSET = "build-tools"

    fun root(context: Context): File = File(context.filesDir, "build-tools")

    /** 当前版本的工具目录；没解过就解。 */
    fun dir(context: Context): File = EngineInstaller.installAssetZip(context, ASSET, root(context), "build tools")

    /** 解压（如果需要）并把里面的文件设成只读。返回工具目录。 */
    fun install(context: Context): File {
        val dir = dir(context)
        var count = 0
        dir.walkTopDown().filter { it.isFile && it.name != ".installed" && it.canWrite() }.forEach { file ->
            file.setReadOnly()
            count++
        }
        return dir
    }
}
