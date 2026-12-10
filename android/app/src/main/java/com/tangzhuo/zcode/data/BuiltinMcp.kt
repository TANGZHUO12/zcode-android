package com.tangzhuo.zcode.data

/**
 * 安装包自带的 MCP 服务：浏览器、文档、Python 这三个，引擎每次启动都会重新登记（engine/main.mjs）。
 * 设置里它们不能删除——删了下次启动又会被登记回来，那个删除只会骗人（用户 2026-12-09 要求，和内置技能只能开关是同一个道理）。
 * `nas` 不算：那是用户自己配对出来的，配对和解除都由用户做。
 * `zcode_git` 也不算了：1.6.2 起版本管理用的是真的 git 命令，那九个工具的 MCP 服务已经退役；引擎启动时会把它从老用户的
 * 配置里清掉（engine/git-tools.mjs），清掉之前它在设置里就是个能删的普通条目。
 */
object BuiltinMcp {
    val SERVER_NAMES: Set<String> = setOf("zcode_browser", "zcode_documents", "zcode_python")

    fun isBuiltin(name: String?): Boolean = name != null && name in SERVER_NAMES
}
