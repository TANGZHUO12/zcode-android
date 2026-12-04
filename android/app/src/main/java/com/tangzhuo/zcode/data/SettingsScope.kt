package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonObject

/**
 * 设置页里「用户级 / 项目级」资源的作用域（上游 `packages/ui/src/settings-scope`）：本机的「用户」，或者本机的某个项目。
 * 插件、MCP、技能、命令、钩子、子智能体这几页都用它决定列出谁的、写到哪。
 * 桌面版还有远程设备上的「用户」；这里没有远程设备，只有本机。默认是「用户」（上游的规矩：打开页面先看到用户级的）。
 */
sealed interface SettingsScope {
    /** 本机的用户级配置，对所有项目生效。 */
    data object User : SettingsScope

    /** 本机的某个项目，只对这个项目生效。 */
    data class Project(val projectId: String) : SettingsScope
}

/** 页面认作用域用的键：仓库的列表对着哪个键读的，和页面当前的作用域不一致时先不画。 */
fun SettingsScope.key(): String = when (this) {
    SettingsScope.User -> "user"
    is SettingsScope.Project -> "project:$projectId"
}

/** 项目的主目录（每个项目恰好一个目录，其中一个标着 `isPrimary`）。 */
fun projectRootPath(project: JsonObject): String? = project.objects("roots").firstOrNull { it.bool("isPrimary", false) }?.str("rootPath")

/** 项目列表里按作用域找到那个项目；是「用户」或者项目已经不在了就返回 null。 */
fun settingsScopeProject(scope: SettingsScope, projects: List<JsonObject>): JsonObject? =
    (scope as? SettingsScope.Project)?.let { wanted -> projects.firstOrNull { it.str("id") == wanted.projectId } }

/**
 * 作用域对应的目录：项目作用域是那个项目的主目录；用户作用域没有目录（各页按自己的规矩决定要不要带一个锚点目录）。
 * 项目已经不在了也返回 null——页面据此退回「用户」。
 */
fun settingsScopeWorkspacePath(scope: SettingsScope, projects: List<JsonObject>): String? = settingsScopeProject(scope, projects)?.let(::projectRootPath)
