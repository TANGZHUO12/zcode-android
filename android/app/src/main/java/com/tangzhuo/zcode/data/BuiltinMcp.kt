package com.tangzhuo.zcode.data

/**
 * 安装包自带的 MCP 服务：浏览器、文档、Python、无线调试、CLI、媒体、密码箱、受控 GDB、受控 PDB、受控 JDB，引擎每次启动都会重新登记（engine/main.mjs）。
 * 设置里它们不能删除——删了下次启动又会被登记回来，那个删除只会骗人（用户 2026-12-09 要求，和内置技能只能开关是同一个道理）。
 * `nas` 不算：那是用户自己配对出来的，配对和解除都由用户做。
 * `zcode_git` 也不算了：1.6.2 起版本管理用的是真的 git 命令，那九个工具的 MCP 服务已经退役；引擎启动时会把它从老用户的
 * 配置里清掉（engine/git-tools.mjs），清掉之前它在设置里就是个能删的普通条目。
 */
object BuiltinMcp {
    // 1.6.6：补上 zcode_adbw（1.6.5 漏了，设置里能删它、删了下次启动又回来）、zcode_cli 和 zcode_media。
    // 媒体那一条是 2026-12-13 复核时补的：当时注释写着「做进来之后也加在这里」，实际没加，等于又留了一个「能删、删了又回来」的。
    // 1.7.4：补上 zcode_vault（密码箱，三个工具，没有读密码的入口）。1.7.5：补上 zcode_gdb（16 个结构化调试工具）。
    // PDB / JDB 也是内置 MCP（各 16 个结构化工具）。1.7.8 再加 zcode_js（受控 JS 调试器，内置 MCP 共 11 个），不进设置 → CLI 的 17 个外置工具名额。
    val SERVER_NAMES: Set<String> = setOf("zcode_browser", "zcode_documents", "zcode_python", "zcode_adbw", "zcode_cli", "zcode_media", "zcode_vault", "zcode_gdb", "zcode_pdb", "zcode_jdb", "zcode_js")

    fun isBuiltin(name: String?): Boolean = name != null && name in SERVER_NAMES
}
