package com.tangzhuo.zcode.data

/**
 * 安装包自带的 MCP 服务：浏览器、文档、git、Python 这四个，引擎每次启动都会重新登记（engine/main.mjs）。
 * 设置里它们不能删除——删了下次启动又会被登记回来，那个删除只会骗人（用户 2026-12-09 要求，和内置技能只能开关是同一个道理）。
 * `nas` 不算：那是用户自己配对出来的，配对和解除都由用户做。
 */
object BuiltinMcp {
    val SERVER_NAMES: Set<String> = setOf("zcode_browser", "zcode_documents", "zcode_git", "zcode_python")

    fun isBuiltin(name: String?): Boolean = name != null && name in SERVER_NAMES
}
