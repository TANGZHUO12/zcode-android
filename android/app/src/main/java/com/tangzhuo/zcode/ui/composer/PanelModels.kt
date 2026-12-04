package com.tangzhuo.zcode.ui.composer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeColors
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.serialization.json.JsonObject
import androidx.compose.foundation.layout.size
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.str

/** 面板里的一个可选项：怎么画，选中之后做什么。 */
class PanelEntry(
    val id: String,
    val content: @Composable () -> Unit,
    val choose: () -> Unit,
    val disabled: Boolean = false,
    /** `/` 面板里的候选；其它面板为 null。 */
    val suggestion: PromptSuggestion? = null,
)

/** 一个开着的面板的全部内容。 */
class PanelModel(
    val rows: List<PanelRow>,
    val entries: List<PanelEntry>,
    val hasActiveQuery: Boolean,
    val emptyText: String,
    val description: String,
    /** `/` 面板：上下键到头就停，默认选评分最好的那一项。其它面板：循环，跳过不可选的。 */
    val isSlash: Boolean,
) {
    /** 面板刚打开或者查询词变了，键盘默认选中的项：`/` 面板选评分最好的，其它选第一个可选的。 */
    fun initialSelection(query: String?): Int =
        if (isSlash) PromptTriggers.bestSuggestionIndex(entries.mapNotNull { it.suggestion }, query) else PanelNavigation.coerce(0, entries)
}

/** 面板里上下键怎么走（上游 MentionPlugin 是循环的，SlashCommandPlugin 是到头就停）。 */
object PanelNavigation {
    fun next(current: Int, delta: Int, entries: List<PanelEntry>, wrap: Boolean): Int {
        if (entries.isEmpty()) return 0
        if (!wrap) return (current + delta).coerceIn(0, entries.size - 1)
        var next = wrapIndex(current, delta, entries.size)
        repeat(entries.size) {
            if (!entries[next].disabled) return next
            next = wrapIndex(next, if (delta >= 0) 1 else -1, entries.size)
        }
        return current
    }

    /** 候选首次出现或异步更新之后，把选中项收敛到可选的条目上。 */
    fun coerce(current: Int, entries: List<PanelEntry>): Int {
        if (entries.isEmpty()) return 0
        val bounded = current.coerceIn(0, entries.size - 1)
        if (!entries[bounded].disabled) return bounded
        val firstEnabled = entries.indexOfFirst { !it.disabled }
        return if (firstEnabled >= 0) firstEnabled else bounded
    }

    private fun wrapIndex(current: Int, delta: Int, count: Int): Int = ((current + delta) % count + count) % count
}

private class PanelBuilder(private val isSlash: Boolean) {
    private val sections = ArrayList<PanelSection>()
    private val entries = ArrayList<PanelEntry>()

    fun add(id: String, title: String, options: List<PanelEntry>, emptyText: String, loading: Boolean = false, errorText: String? = null, showHeader: Boolean = false) {
        entries += options
        sections += PanelSection(id, title, options.map { PanelOption(it.id, it.disabled, it.content) }, emptyText, loading, Texts.CATEGORY_LOADING, errorText, showHeader = showHeader)
    }

    fun build(hasActiveQuery: Boolean, emptyText: String, description: String, keep: (PanelSection) -> Boolean): PanelModel {
        val shown = sections.filter(keep)
        return PanelModel(buildPanelRows(shown), entries, hasActiveQuery, emptyText, description, isSlash)
    }
}

private fun mentionEntry(item: MentionItem, insert: (MentionItem) -> Unit, content: @Composable () -> Unit) =
    PanelEntry(item.id, content, { insert(item) }, item.disabled)

private fun slashEntry(suggestion: PromptSuggestion, insert: (PromptSuggestion) -> Unit) =
    PanelEntry(suggestion.id, { SlashOptionContent(suggestion.label, suggestion) }, { insert(suggestion) }, false, suggestion)

/** `/` 面板里选中的技能、子智能体、命令，插进输入框时的书面形式（上游 buildSlashApplyMentionPayload）。 */
fun PromptSuggestion.toMentionItem(): MentionItem = when {
    id.startsWith("skill:") -> MentionItem(id, MentionCategory.Skills, value, description, value, MentionMarkdown.skill(value, path))
    id.startsWith("subagent:") -> MentionItem(id, MentionCategory.Subagents, value, description, value, MentionMarkdown.subagent(value))
    else -> MentionItem(id, MentionCategory.Commands, value, description, value, "/$value")
}

/** 「添加」区里的命令标签：`/goal`、`/workflow`。 */
private fun slashMention(value: String) = MentionItem("slash:$value", MentionCategory.Commands, value, "", value, "/$value")

/** 文件搜索的结果和状态。 */
data class FileSearch(val items: List<MentionItem> = emptyList(), val loading: Boolean = false, val error: String? = null)

typealias CatalogSnapshot = ComposerCatalog.Snapshot<List<JsonObject>>

/** `/` 面板：命令、技能、子智能体三组，顺序固定（上游 slashCommandPanelSections）。 */
fun buildSlashPanel(
    query: String,
    commands: List<JsonObject>,
    skills: CatalogSnapshot,
    agents: CatalogSnapshot,
    insert: (PromptSuggestion) -> Unit,
): PanelModel {
    val builder = PanelBuilder(isSlash = true)
    val commandSuggestions = MentionSources.commandSuggestions(commands)
    fun section(id: String, title: String, suggestions: List<PromptSuggestion>, emptyText: String, loading: Boolean, error: String?) =
        builder.add(id, title, suggestions.map { slashEntry(it, insert) }, emptyText, loading, error)

    section(
        "commands", Texts.GROUP_COMMANDS, PromptTriggers.filterSuggestions(commandSuggestions, query),
        if (commandSuggestions.isEmpty()) Texts.SLASH_EMPTY_UNAVAILABLE else Texts.SLASH_EMPTY_RESULTS, loading = false, error = null,
    )
    section(
        "skills", Texts.GROUP_SKILLS, PromptTriggers.filterSuggestions(MentionSources.skillSuggestions(skills.items), query),
        Texts.GROUP_SKILLS_EMPTY, skills.loading, skills.error,
    )
    section(
        "subagents", Texts.GROUP_SUBAGENTS, PromptTriggers.filterSuggestions(MentionSources.subagentSuggestions(agents.items), query),
        Texts.GROUP_SUBAGENTS_EMPTY, agents.loading, agents.error,
    )
    return builder.build(query.isNotBlank(), Texts.SLASH_EMPTY_RESULTS, Texts.SLASH_SEARCH_HINT, keep = { true })
}

/**
 * `@` `$` `#` 面板。`@` 是插件、文件、会话三组；`$` 只有技能；`#` 是会话，按项目分组。
 * 没内容的组不显示（上游 buildVisibleMentionGroups）。
 */
fun buildTriggerPanel(
    trigger: PromptTrigger,
    query: String,
    plugins: CatalogSnapshot,
    skills: CatalogSnapshot,
    files: FileSearch,
    tasks: List<JsonObject>,
    projects: List<JsonObject>,
    workspacePath: String,
    insert: (MentionItem) -> Unit,
): PanelModel {
    val builder = PanelBuilder(isSlash = false)
    when (trigger) {
        PromptTrigger.Mention -> {
            builder.add(
                "plugins", Texts.GROUP_PLUGINS,
                PromptTriggers.filterMentionItems(MentionSources.pluginItems(plugins.items), query).map { mentionEntry(it, insert) { PluginOptionContent(it) } },
                Texts.GROUP_PLUGINS_EMPTY, plugins.loading, plugins.error,
            )
            builder.add(
                "files", Texts.GROUP_FILES,
                files.items.map { mentionEntry(it, insert) { FileOptionContent(it) } },
                Texts.GROUP_FILES_EMPTY, files.loading, files.error,
            )
            builder.add(
                "sessions", Texts.GROUP_SESSIONS,
                PromptTriggers.filterMentionItems(MentionSources.sessionItems(tasks, workspacePath), query).map { mentionEntry(it, insert) { SessionOptionContent(it) } },
                Texts.GROUP_SESSIONS_EMPTY,
            )
        }

        PromptTrigger.Skill -> builder.add(
            "skills", Texts.GROUP_SKILLS,
            PromptTriggers.filterMentionItems(MentionSources.skillItems(skills.items), query).map { mentionEntry(it, insert) { SkillOptionContent(it) } },
            Texts.GROUP_SKILLS_EMPTY, skills.loading, skills.error,
        )

        PromptTrigger.Session -> {
            // `#` 能引用所有工作区的会话：按项目分组，每组最多 20 条。
            val nameOf = projects.associate { it.str("id") to it.str("name").orEmpty() }
            for ((projectId, groupTasks) in tasks.groupBy { it.str("projectId") }) {
                val items = PromptTriggers.filterMentionItems(MentionSources.sessionItems(groupTasks, workspacePath), query, limit = 20)
                builder.add(
                    projectId ?: "ungrouped",
                    nameOf[projectId]?.takeIf { it.isNotBlank() } ?: Texts.UNGROUPED_TASKS,
                    items.map { mentionEntry(it, insert) { SessionOptionContent(it) } },
                    Texts.GROUP_SESSIONS_EMPTY,
                    showHeader = true,
                )
            }
        }

        PromptTrigger.Slash -> Unit
    }
    val description = when (trigger) {
        PromptTrigger.Session -> Texts.SESSIONS_SEARCH_HINT
        PromptTrigger.Skill -> Texts.SKILLS_SEARCH_HINT
        else -> Texts.MENTION_SEARCH_HINT
    }
    return builder.build(query.isNotBlank(), Texts.MENTION_EMPTY_RESULTS, description, keep = ::isVisibleSection)
}

/**
 * 「+」号菜单。「添加」区的顺序是用户定的：附件、画板、目标、工作流；
 * 目标只在新任务的空草稿里提供，工作流要在命令目录里有时才提供。后面是插件、文件、会话。
 */
fun buildPlusPanel(
    emptyDraft: Boolean,
    isDraft: Boolean,
    commands: List<JsonObject>,
    plugins: CatalogSnapshot,
    files: FileSearch,
    tasks: List<JsonObject>,
    workspacePath: String,
    onAttach: () -> Unit,
    onWhiteboard: () -> Unit,
    insert: (MentionItem) -> Unit,
): PanelModel {
    val builder = PanelBuilder(isSlash = false)
    val add = ArrayList<PanelEntry>()
    add += PanelEntry("attach-files", { ActionRow(ZIcons.Paperclip, Texts.ATTACHMENT) }, onAttach)
    add += PanelEntry("whiteboard", { ActionRow(ZIcons.Palette, Zh.WHITEBOARD_TITLE) }, onWhiteboard)
    if (emptyDraft && isDraft) {
        val goal = slashMention("goal")
        add += PanelEntry("add-goal", { ActionRow(ZIcons.Goal, Texts.GOAL) }, { insert(goal) })
    }
    // workflow 只在消息开头展开，但不绑定会话状态：任意会话的空草稿都提供；命令目录里没有它时不提供。
    val hasWorkflow = commands.any { it.str("name").orEmpty().trim().replace(Regex("^/+"), "") == "workflow" }
    if (emptyDraft && hasWorkflow) {
        val workflow = slashMention("workflow")
        add += PanelEntry("add-workflow", { ActionRow(ZIcons.Workflow, Texts.ADD_WORKFLOW) }, { insert(workflow) })
    }
    builder.add("add", Texts.ADD, add, emptyText = "")
    builder.add(
        "plugins", Texts.GROUP_PLUGINS,
        PromptTriggers.filterMentionItems(MentionSources.pluginItems(plugins.items), "").map { mentionEntry(it, insert) { PluginOptionContent(it) } },
        Texts.GROUP_PLUGINS_EMPTY, plugins.loading, plugins.error,
    )
    builder.add(
        "files", Texts.GROUP_FILES,
        files.items.map { mentionEntry(it, insert) { FileOptionContent(it) } },
        Texts.GROUP_FILES_EMPTY, files.loading, files.error,
    )
    builder.add(
        "sessions", Texts.GROUP_SESSIONS,
        PromptTriggers.filterMentionItems(MentionSources.sessionItems(tasks, workspacePath), "").map { mentionEntry(it, insert) { SessionOptionContent(it) } },
        Texts.GROUP_SESSIONS_EMPTY,
    )
    return builder.build(hasActiveQuery = false, emptyText = "", description = "", keep = { it.id == "add" || isVisibleSection(it) })
}

/** 「添加」区里的一行：图标加文字。 */
@Composable
private fun ActionRow(icon: ImageVector, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
        Text(label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
    }
}

/** 提及标签的颜色（上游 `text-*-node-foreground`）。画板和文件用同一种。 */
fun mentionColor(category: MentionCategory, colors: ZCodeColors) = when (category) {
    MentionCategory.Files, MentionCategory.Whiteboards -> colors.fileNode
    MentionCategory.Skills -> colors.skillNode
    MentionCategory.Commands -> colors.commandNode
    MentionCategory.Subagents -> colors.subagentNode
    MentionCategory.Sessions -> colors.sessionNode
    MentionCategory.Plugins -> colors.pluginNode
}
