package com.tangzhuo.zcode.engine

import android.content.Context
import java.io.File

/**
 * `:python` 进程的原生护栏预加载器（`libzcpreload.so`，源码 `tools/native/preload.c`，1.6.1）。
 *
 * 为什么要有它：`:python` 是系统直接拉起来的常驻进程，不在模型命令的进程树里，没有 LD_PRELOAD 带来的
 * `libzcguard.so`。模型把原生扩展写进 App 可写目录，Python 加载它时直接走 libc，绕开 zcode_runner 的审计钩子
 * （和 lxml 那条先例一样）。所以在 `Python.start()` 之前、`libpython3.12.so` 还没加载的时候，把 JDK 用的
 * **同一个**护栏库以 `RTLD_GLOBAL` 加载进本进程：之后加载的 libpython 和各个包的原生扩展都经过它的 libc 包装。
 * 规则读引擎写的同一份 `files/run/guard-rules.json`；Python 自己的审计钩子保持不动。
 */
object NativeGuardPreload {
    /** 系统 loadLibrary 是 local 组，这一步只是把加载器拿进来；护栏本身由它的 zc_preload 用 RTLD_GLOBAL dlopen。 */
    private val loaded = runCatching { System.loadLibrary("zcpreload") }.isSuccess

    @JvmStatic
    private external fun preload(guardLib: String, rulesPath: String, mode: String): Int

    /**
     * 安装；成功返回 null，跳过或失败返回原因。调用方只把原因写进启动日志，不能因此不启动 Python。
     * 规则文件不存在时不自己造：它由引擎启动时写（engine/guard-rules.cjs），`:python` 可能比引擎先绑过来。
     */
    fun install(context: Context, mode: String): String? {
        if (!loaded) return "libzcpreload.so 没装上"
        val guard = File(context.applicationInfo.nativeLibraryDir, "libzcguard.so")
        if (!guard.isFile) return "安装目录里没有 ${guard.name}"
        val rules = File(context.filesDir, "run/guard-rules.json")
        if (!rules.isFile) return "还没有 ${rules.path}（引擎还没写）"
        val code = runCatching { preload(guard.path, rules.path, mode) }
            .getOrElse { return "调 libzcpreload 失败：$it" }
        return if (code == 0) null else "libzcguard.so 加载失败（返回 $code）"
    }
}
