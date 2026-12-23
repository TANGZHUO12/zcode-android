package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.ui.BrandDisplay
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.arr
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import java.util.Locale

/**
 * 把服务端返回的目录变成输入框面板里的候选项：技能、插件、子智能体、文件、会话、命令。
 * 每个函数对应上游 `packages/ui/src/mentions/providers/` 下各个 `*Provider.ts` 和 `slashCommandHelpers.ts` 里的映射。
 * 多语言字段（插件的名字、描述）按界面语言取（[AppLanguage.current]），不是写死中文。
 */
object MentionSources {
    private val pluginNameAcronyms = mapOf("aws" to "AWS", "mcp" to "MCP", "zcode" to "ZCode")

    /** 多语言字段：先精确匹配界面语言，再按语言前缀兜底，最后用默认值（上游 resolveLocalizedText）。 */
    fun localizedText(base: String?, i18n: JsonObject?): String? {
        val language = AppLanguage.current.tag
        i18n?.str(language)?.takeIf { it.isNotEmpty() }?.let { return it }
        i18n?.firstNotNullOfOrNull { (key, value) -> value.strOrNull()?.takeIf { it.isNotEmpty() && key.substringBefore('-') == language.substringBefore('-') } }
            ?.let { return it }
        return base
    }

    /** 插件没有登记显示名时把标识写成名字：`zcode-mcp-server` → `ZCode MCP Server`。 */
    fun pluginDisplayName(name: String, displayName: String?, displayNameI18n: JsonObject?): String {
        localizedText(displayName, displayNameI18n)?.let { return it }
        return name.trim().split(Regex("[-_]+")).filter { it.isNotEmpty() }.joinToString(" ") { part ->
            pluginNameAcronyms[part.lowercase(Locale.ROOT)] ?: part.substring(0, 1).uppercase(Locale.ROOT) + part.substring(1)
        }
    }

    /** 只留 ZCode 自己的技能：来源标着插件、ID 以 `glm:` 开头、或者路径在 ZCode 的技能目录或插件缓存下。 */
    fun isZcodeSkill(id: String?, path: String, scope: String?): Boolean {
        if (scope == "plugin") return true
        if (id?.startsWith("glm:") == true) return true
        val normalized = path.replace('\\', '/').lowercase(Locale.ROOT)
        return normalized.contains("/.zcode/skills/") || normalized.contains("/.zcode/cli/plugins/cache/")
    }

    /** 技能的来源标签（上游 resolveSkillSourceLabel；三个词在 StringsChat，跟着界面语言走）。 */
    fun skillSourceLabel(scope: String?): String = when (scope) {
        "workspace" -> StringsChat.SKILL_SOURCE_WORKSPACE
        "plugin" -> StringsChat.SKILL_SOURCE_PLUGIN
        else -> StringsChat.SKILL_SOURCE_USER
    }

    /**
     * 技能在面板里显示的描述，跟着界面语言走：官方插件里的内置技能用 BuiltinSkills 的表；安装包自带的内置技能
     * （engine/skills 那十二份，介绍是中文）在英文界面下用 EngineBuiltinSkills 的表；其它技能、中文界面下都用自带的。
     */
    fun skillDescription(name: String, description: String, path: String, scope: String?, pluginName: String?): String {
        val official = scope == "plugin" && (
            (pluginName?.trim()?.let { it in BuiltinSkills.officialPluginNames } == true) ||
                BuiltinSkills.officialPathMarkers.any { path.replace('\\', '/').contains(it) }
            )
        if (official) return BuiltinSkills.descriptions[name] ?: description
        return EngineBuiltinSkills.description(description, path, scope)
    }

    /** `$` 面板里的技能。同名的只留一个：工作区的优先，其次插件的，最后用户的。 */
    fun skillItems(skills: List<JsonObject>): List<MentionItem> {
        val priority = mapOf("workspace" to 0, "plugin" to 1, "user" to 2)
        val unique = LinkedHashMap<String, JsonObject>()
        for (skill in skills) {
            val key = skill.str("name").orEmpty().trim().lowercase(Locale.ROOT)
            val current = unique[key]
            if (current == null || (priority[skill.str("scope")] ?: 3) < (priority[current.str("scope")] ?: 3)) unique[key] = skill
        }
        return unique.values.map { skill ->
            val name = skill.str("name").orEmpty()
            val path = skill.str("path").orEmpty()
            val scope = skill.str("scope")
            val ownDescription = skill.str("description").orEmpty()
            val description = BrandDisplay.polishDescription(skillDescription(name, ownDescription, path, scope, skill.str("pluginName"))).orEmpty()
            val displayLabel = BrandDisplay.skillDisplayName(name)
            val source = skillSourceLabel(scope)
            MentionItem(
                id = "skill:${skill.str("id").orEmpty()}",
                category = MentionCategory.Skills,
                // label/value/markdown 保持内部技能 name 与路径不动（选中后插入和发给模型的都是原名），只把面板上的显示名放 displayLabel。
                label = name,
                displayLabel = displayLabel,
                description = if (description.isNotEmpty()) "$source · $description" else source,
                value = name,
                markdown = MentionMarkdown.skill(name, path.takeIf { it.isNotEmpty() }),
                keywords = listOf(name, ownDescription, description, scope.orEmpty(), displayLabel).distinct(),
                data = MentionData(path = path, scope = scope),
            )
        }
    }

    /** `/` 面板里的技能，标签带 `$`。 */
    fun skillSuggestions(skills: List<JsonObject>): List<PromptSuggestion> =
        skillItems(skills).map { item ->
            PromptSuggestion(
                id = item.id,
                trigger = PromptTrigger.Slash,
                value = item.value,
                label = "\$${item.displayLabel ?: item.value}",
                description = item.description,
                keywords = (item.keywords + listOf("skill", "skills", item.value)).distinct(),
                path = item.data?.path,
            )
        }

    /** `@` 面板里的插件。只留启用了的；同名冲突的留在列表里但不可选。 */
    fun pluginItems(plugins: List<JsonObject>): List<MentionItem> = plugins.filter { it.bool("enabled", false) }.map { plugin ->
        val name = plugin.str("name").orEmpty()
        val pluginId = plugin.str("pluginId").orEmpty()
        val conflict = plugin.arr("conflictingPluginIds").size > 0
        MentionItem(
            id = "plugin:$pluginId",
            category = MentionCategory.Plugins,
            label = name,
            description = localizedText(plugin.str("description"), plugin.sub("descriptionI18n")).orEmpty(),
            value = pluginId,
            markdown = MentionMarkdown.plugin(name, pluginId),
            keywords = (
                listOfNotNull(name, pluginId, plugin.str("marketplace"), plugin.str("displayName")) +
                    plugin.sub("displayNameI18n")?.values?.mapNotNull { it.strOrNull() }.orEmpty()
                ).distinct(),
            data = MentionData(pluginId = pluginId, icon = plugin.str("icon")),
            displayLabel = pluginDisplayName(name, plugin.str("displayName"), plugin.sub("displayNameI18n")),
            disabled = conflict,
            disabledReason = if (conflict) Texts.PLUGIN_CONFLICT else null,
        )
    }

    /** `/` 面板里的命令。`plan` 不在里面：它是输入框自己的操作（模式菜单里的计划开关）。 */
    fun commandSuggestions(commands: List<JsonObject>): List<PromptSuggestion> = commands.flatMap { command ->
        val value = command.str("name").orEmpty().trim().replace(Regex("^/+"), "")
        if (value.isEmpty() || value.equals("plan", ignoreCase = true)) return@flatMap emptyList()
        val description = command.str("description").orEmpty()
        val hint = command.str("inputHint").orEmpty()
        listOf(
            PromptSuggestion(
                id = "slash:$value",
                trigger = PromptTrigger.Slash,
                value = value,
                label = hint.trim().ifEmpty { "/$value" },
                description = description,
                keywords = listOf(value, command.str("name").orEmpty(), description, hint).distinct(),
            ),
        )
    }

    /** `/` 面板里的子智能体：只留启用了的，同名的按「工作区 → 用户 → 其它」留一个。来源标签上游写死为英文。 */
    fun subagentSuggestions(agents: List<JsonObject>): List<PromptSuggestion> {
        val unique = LinkedHashMap<String, JsonObject>()
        for (agent in agents) {
            val name = agent.str("name").orEmpty().trim()
            if (!agent.bool("enabled", false) || name.isEmpty()) continue
            val current = unique[name.lowercase(Locale.ROOT)]
            if (current == null || subagentPriority(agent) < subagentPriority(current)) unique[name.lowercase(Locale.ROOT)] = agent
        }
        return unique.values.map { agent ->
            val name = agent.str("name").orEmpty()
            val sourceLabel = when {
                agent.str("scope") == "workspace" -> "Workspace"
                agent.str("source") == "plugin" -> "Plugin"
                agent.str("source") == "built-in" -> "Built-in"
                else -> "User"
            }
            val description = agent.str("description").orEmpty()
            val model = agent.sub("modelSelection")?.let { "${it.str("providerId")}/${it.str("modelId")}" }
            PromptSuggestion(
                id = "subagent:${agent.str("id").orEmpty()}",
                trigger = PromptTrigger.Slash,
                value = name,
                label = name,
                description = if (description.isNotEmpty()) "$sourceLabel · $description" else sourceLabel,
                keywords = listOfNotNull(name, description, agent.str("scope"), agent.str("source"), sourceLabel, model, agent.str("path")).distinct(),
            )
        }
    }

    private fun subagentPriority(agent: JsonObject): Int = when {
        agent.str("scope") == "workspace" -> 0
        agent.str("source") == "user" -> 1
        else -> 2
    }

    /** `@` 面板里的文件。主目录下的文件用相对路径，项目附加目录里的用绝对路径。 */
    fun fileItems(entries: List<JsonObject>, rootPath: String, workspacePath: String): List<MentionItem> {
        val rootName = AttachmentMetadata.fileName(rootPath)
        return entries.map { entry ->
            val path = entry.str("path").orEmpty()
            val name = entry.str("name") ?: AttachmentMetadata.fileName(path)
            val kind = if (entry.str("type") == "directory") "directory" else "file"
            val mentionPath = if (rootPath == workspacePath) entry.str("relativePath") ?: path else path
            MentionItem(
                id = "file:$path",
                category = MentionCategory.Files,
                label = name,
                description = entry.str("relativePath").orEmpty(),
                value = mentionPath,
                markdown = MentionMarkdown.file(mentionPath, name, kind),
                keywords = listOf(entry.str("relativePath").orEmpty(), path),
                data = MentionData(kind = kind, path = path, relativePath = entry.str("relativePath"), rootName = rootName),
            )
        }
    }

    /** 同一个文件可能从主目录和附加目录各搜到一次，按路径去重。 */
    fun uniqueFiles(items: List<MentionItem>): List<MentionItem> {
        val seen = HashSet<String>()
        return items.filter { seen.add(it.data?.path ?: it.id) }
    }

    /**
     * 会话候选（上游 collectSessionMentionItems）：从别处迁移来的会话不算；
     * 当前工作区的排前面，然后按最近更新；同一个会话有多条记录时取最新的。
     */
    fun sessionItems(tasks: List<JsonObject>, currentWorkspacePath: String?): List<MentionItem> {
        val bySession = LinkedHashMap<String, JsonObject>()
        for (task in tasks) {
            if (task.str("migrationSource") != null) continue
            val id = task.str("taskId") ?: continue
            val current = bySession[id]
            if (current == null || (task.long("updatedAt") ?: 0) > (current.long("updatedAt") ?: 0)) bySession[id] = task
        }
        return bySession.values
            .sortedWith(
                compareBy<JsonObject> { if (it.str("workspacePath") == currentWorkspacePath) 0 else 1 }
                    .thenByDescending { it.long("updatedAt") ?: 0 }
                    .thenByDescending { it.long("createdAt") ?: 0 }
                    .thenBy { it.str("title").orEmpty() },
            )
            .map(::sessionItem)
    }

    fun sessionItem(task: JsonObject): MentionItem {
        val sessionId = task.str("taskId").orEmpty()
        val title = task.str("title").orEmpty().replace(Regex("""^#(?:sess|session)_[a-zA-Z0-9._-]+\s*"""), "").trim()
        val label = title.ifEmpty { UNTITLED_SESSION }
        val workspace = task.str("workspacePath")?.trim().orEmpty().ifEmpty { task.str("workspaceIdentity")?.trim().orEmpty() }
        return MentionItem(
            id = "session:$sessionId",
            category = MentionCategory.Sessions,
            label = label,
            description = AttachmentMetadata.fileName(workspace),
            value = sessionId,
            markdown = MentionMarkdown.session(sessionId, label),
            keywords = listOfNotNull(
                task.str("title"), sessionId, task.str("workspacePath"), task.str("workspaceIdentity"), task.str("model"), task.str("provider"),
            ),
        )
    }

    /** 上游写死的英文兜底名。 */
    private const val UNTITLED_SESSION = "Untitled session"
}
