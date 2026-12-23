package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.BrandDisplay
import kotlinx.serialization.json.JsonObject

/**
 * 技能、命令页的搜索过滤和分组（上游 `settings/pluginManagedResourceGroups.ts`）。
 * [local] 是用户自己建的（和工作区里的），[plugin] 是启用着的插件自带的。
 */
data class ResourceGroups(val local: List<JsonObject>, val plugin: List<JsonObject>)

/**
 * 搜索匹配：关键词两头的空白去掉、不分大小写；[fields] 里任何一个包含它就算命中。空关键词全都命中。
 */
fun matchesResourceQuery(query: String, vararg fields: String?): Boolean {
    val keyword = query.trim().lowercase()
    if (keyword.isEmpty()) return true
    return fields.any { it?.lowercase()?.contains(keyword) == true }
}

/** 同一个文件在两个目录里都读得到时只留先看到的那个（路径不分大小写）。 */
private fun dedupeByPath(items: List<JsonObject>): List<JsonObject> {
    val seen = HashSet<String>()
    return items.filter { seen.add(it.str("path").orEmpty().replace('\\', '/').lowercase()) }
}

/** 技能：插件自带的（scope = plugin）归一类，其余归一类。按名字、描述、所属插件搜索。 */
fun groupSkills(skills: List<JsonObject>, query: String): ResourceGroups {
    val local = ArrayList<JsonObject>()
    val plugin = ArrayList<JsonObject>()
    for (skill in dedupeByPath(skills)) {
        if (!matchesResourceQuery(query, skill.str("name"), BrandDisplay.skillDisplayName(skill), skill.str("description"), skill.str("pluginName"))) continue
        if (skill.str("scope") == "plugin") plugin += skill else local += skill
    }
    return ResourceGroups(local, plugin)
}

/**
 * 这个技能是不是安装包自带的内置技能（[builtinNames] 是内置技能的目录名，见 `EngineInstaller.builtinSkillNames`）。
 * 看它装在用户技能目录的哪个文件夹里：引擎每次启动都按安装包里的那份还原这些技能，所以设置里它们只能开关、不能删除。
 * 插件自带的、工作区里的都不算（名字碰巧一样也不算）。
 */
fun isBuiltinSkill(skill: JsonObject, builtinNames: Set<String>): Boolean {
    if (builtinNames.isEmpty() || skill.str("scope") != "user") return false
    // 软链导入的技能，sourcePath 才指向 `~/.zcode/skills/<名字>` 下的那一个（上游删技能也是用它）。
    val file = skill.str("sourcePath")?.takeIf { it.isNotBlank() } ?: skill.str("path")?.takeIf { it.isNotBlank() } ?: return false
    // 必须直接放在 `…/.zcode/skills/<文件夹>/` 下面；文件夹里再套一层的、放在别处的都不算。
    val segments = file.replace('\\', '/').split('/')
    if (segments.size < 4 || segments[segments.size - 3] != "skills" || segments[segments.size - 4] != ".zcode") return false
    return segments[segments.size - 2] in builtinNames
}

/** 用户自己写的命令（来源是 ZCode、不是插件带的）。 */
fun isUserCommand(command: JsonObject): Boolean = command.str("source") == "user"

/** 命令：用户自己写的归一类，其余（插件自带的）归一类。用户命令按名字、描述、提示词搜索，插件的再加所属插件。 */
fun groupCommands(commands: List<JsonObject>, query: String): ResourceGroups {
    val local = ArrayList<JsonObject>()
    val plugin = ArrayList<JsonObject>()
    for (command in commands) {
        if (isUserCommand(command)) {
            if (matchesResourceQuery(query, command.str("name"), command.str("description"), command.str("prompt"))) local += command
        } else {
            if (matchesResourceQuery(query, command.str("name"), command.str("description"), command.str("pluginName"))) plugin += command
        }
    }
    return ResourceGroups(local, plugin)
}

/** 按所属插件分组，组名用插件在界面上显示的名字，按名字排序。 */
fun <T> groupByPlugin(items: List<T>, pluginId: (T) -> String?, pluginName: (T) -> String?, overview: JsonObject?): List<Triple<String, String, List<T>>> =
    items.groupBy { pluginId(it) ?: pluginName(it).orEmpty() }
        .map { (id, group) -> Triple(id, pluginDisplayName(id, pluginName(group.first()).orEmpty(), overview), group) }
        .sortedBy { it.second }

/** 一个条目启没启用；没写就是启用。 */
fun enabledOrDefault(item: JsonObject): Boolean = item.bool("enabled") ?: true
