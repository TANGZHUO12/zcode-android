package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/ukiyoe/scripts/install_icons.py 生成，不要手改。
// 图标清单在 素材/ukiyoe/gen/prompts.sh 的 ALL_ICONS（与 素材/gen/prompts.sh 的 51 个语义 ID 完全一致）。
// 独立国风简约流水线：不改 DoodleIcons.kt，不写 doodle_* 资源。

/**
 * 国风简约风格的图标：LibTV（Seedream 5.5）按文字生成，统一透明底、居中留白、无贴纸白边（见 `素材/ukiyoe/`）。
 * 与 [DoodleIcon] 一一对应，资源名 `ukiyoe_<id>`，xhdpi / xxhdpi / xxxhdpi 三档齐全。
 * 缺失任何一项都会在编译期暴露，不做静默回退。
 */
enum class UkiyoeIcon(@DrawableRes val res: Int) {
    DockNewTask(R.drawable.ukiyoe_dock_new_task),
    DockWorkflow(R.drawable.ukiyoe_dock_workflow),
    DockMarket(R.drawable.ukiyoe_dock_market),
    DockProjects(R.drawable.ukiyoe_dock_projects),
    DockSettings(R.drawable.ukiyoe_dock_settings),
    DockAccount(R.drawable.ukiyoe_dock_account),
    TabChat(R.drawable.ukiyoe_tab_chat),
    TabPreview(R.drawable.ukiyoe_tab_preview),
    TabFiles(R.drawable.ukiyoe_tab_files),
    SetGeneral(R.drawable.ukiyoe_set_general),
    SetAppearance(R.drawable.ukiyoe_set_appearance),
    SetModel(R.drawable.ukiyoe_set_model),
    SetBrowser(R.drawable.ukiyoe_set_browser),
    SetPermissions(R.drawable.ukiyoe_set_permissions),
    SetVault(R.drawable.ukiyoe_set_vault),
    SetPersonalization(R.drawable.ukiyoe_set_personalization),
    SetBehavior(R.drawable.ukiyoe_set_behavior),
    SetMemory(R.drawable.ukiyoe_set_memory),
    SetSubagents(R.drawable.ukiyoe_set_subagents),
    SetPlugin(R.drawable.ukiyoe_set_plugin),
    SetMcp(R.drawable.ukiyoe_set_mcp),
    SetSkill(R.drawable.ukiyoe_set_skill),
    SetCommands(R.drawable.ukiyoe_set_commands),
    SetHooks(R.drawable.ukiyoe_set_hooks),
    SetUsage(R.drawable.ukiyoe_set_usage),
    SetProjects(R.drawable.ukiyoe_set_projects),
    SetArchives(R.drawable.ukiyoe_set_archives),
    SetTerminal(R.drawable.ukiyoe_set_terminal),
    SetNas(R.drawable.ukiyoe_set_nas),
    SetDocuments(R.drawable.ukiyoe_set_documents),
    SetCli(R.drawable.ukiyoe_set_cli),
    SetFeedback(R.drawable.ukiyoe_set_feedback),
    TabTerminal(R.drawable.ukiyoe_tab_terminal),
    BrowserScreenshot(R.drawable.ukiyoe_browser_screenshot),
    BrowserRecord(R.drawable.ukiyoe_browser_record),
    ToolLibtv(R.drawable.ukiyoe_tool_libtv),
    ToolPython(R.drawable.ukiyoe_tool_python),
    ToolFfmpeg(R.drawable.ukiyoe_tool_ffmpeg),
    ToolRust(R.drawable.ukiyoe_tool_rust),
    ToolCurl(R.drawable.ukiyoe_tool_curl),
    ToolJdk(R.drawable.ukiyoe_tool_jdk),
    ToolDart(R.drawable.ukiyoe_tool_dart),
    ToolR(R.drawable.ukiyoe_tool_r),
    ToolOctave(R.drawable.ukiyoe_tool_octave),
    ToolPhp(R.drawable.ukiyoe_tool_php),
    ToolImagemagick(R.drawable.ukiyoe_tool_imagemagick),
    ToolDotnet(R.drawable.ukiyoe_tool_dotnet),
    ToolSqlline(R.drawable.ukiyoe_tool_sqlline),
    ToolSsh(R.drawable.ukiyoe_tool_ssh),
    ToolOcr(R.drawable.ukiyoe_tool_ocr),
    ToolLatex(R.drawable.ukiyoe_tool_latex),
}

/**
 * 语义映射：涂鸦图标枚举 -> 国风简约图标枚举。
 * `when` 穷尽且没有 else：漏掉任何一个图标都会编译失败，不会静默回退到 doodle_* 资源。
 */
fun DoodleIcon.ukiyoe(): UkiyoeIcon = when (this) {
    DoodleIcon.DockNewTask -> UkiyoeIcon.DockNewTask
    DoodleIcon.DockWorkflow -> UkiyoeIcon.DockWorkflow
    DoodleIcon.DockMarket -> UkiyoeIcon.DockMarket
    DoodleIcon.DockProjects -> UkiyoeIcon.DockProjects
    DoodleIcon.DockSettings -> UkiyoeIcon.DockSettings
    DoodleIcon.DockAccount -> UkiyoeIcon.DockAccount
    DoodleIcon.TabChat -> UkiyoeIcon.TabChat
    DoodleIcon.TabPreview -> UkiyoeIcon.TabPreview
    DoodleIcon.TabFiles -> UkiyoeIcon.TabFiles
    DoodleIcon.SetGeneral -> UkiyoeIcon.SetGeneral
    DoodleIcon.SetAppearance -> UkiyoeIcon.SetAppearance
    DoodleIcon.SetModel -> UkiyoeIcon.SetModel
    DoodleIcon.SetBrowser -> UkiyoeIcon.SetBrowser
    DoodleIcon.SetPermissions -> UkiyoeIcon.SetPermissions
    DoodleIcon.SetVault -> UkiyoeIcon.SetVault
    DoodleIcon.SetPersonalization -> UkiyoeIcon.SetPersonalization
    DoodleIcon.SetBehavior -> UkiyoeIcon.SetBehavior
    DoodleIcon.SetMemory -> UkiyoeIcon.SetMemory
    DoodleIcon.SetSubagents -> UkiyoeIcon.SetSubagents
    DoodleIcon.SetPlugin -> UkiyoeIcon.SetPlugin
    DoodleIcon.SetMcp -> UkiyoeIcon.SetMcp
    DoodleIcon.SetSkill -> UkiyoeIcon.SetSkill
    DoodleIcon.SetCommands -> UkiyoeIcon.SetCommands
    DoodleIcon.SetHooks -> UkiyoeIcon.SetHooks
    DoodleIcon.SetUsage -> UkiyoeIcon.SetUsage
    DoodleIcon.SetProjects -> UkiyoeIcon.SetProjects
    DoodleIcon.SetArchives -> UkiyoeIcon.SetArchives
    DoodleIcon.SetTerminal -> UkiyoeIcon.SetTerminal
    DoodleIcon.SetNas -> UkiyoeIcon.SetNas
    DoodleIcon.SetDocuments -> UkiyoeIcon.SetDocuments
    DoodleIcon.SetCli -> UkiyoeIcon.SetCli
    DoodleIcon.SetFeedback -> UkiyoeIcon.SetFeedback
    DoodleIcon.TabTerminal -> UkiyoeIcon.TabTerminal
    DoodleIcon.BrowserScreenshot -> UkiyoeIcon.BrowserScreenshot
    DoodleIcon.BrowserRecord -> UkiyoeIcon.BrowserRecord
    DoodleIcon.ToolLibtv -> UkiyoeIcon.ToolLibtv
    DoodleIcon.ToolPython -> UkiyoeIcon.ToolPython
    DoodleIcon.ToolFfmpeg -> UkiyoeIcon.ToolFfmpeg
    DoodleIcon.ToolRust -> UkiyoeIcon.ToolRust
    DoodleIcon.ToolCurl -> UkiyoeIcon.ToolCurl
    DoodleIcon.ToolJdk -> UkiyoeIcon.ToolJdk
    DoodleIcon.ToolDart -> UkiyoeIcon.ToolDart
    DoodleIcon.ToolR -> UkiyoeIcon.ToolR
    DoodleIcon.ToolOctave -> UkiyoeIcon.ToolOctave
    DoodleIcon.ToolPhp -> UkiyoeIcon.ToolPhp
    DoodleIcon.ToolImagemagick -> UkiyoeIcon.ToolImagemagick
    DoodleIcon.ToolDotnet -> UkiyoeIcon.ToolDotnet
    DoodleIcon.ToolSqlline -> UkiyoeIcon.ToolSqlline
    DoodleIcon.ToolSsh -> UkiyoeIcon.ToolSsh
    DoodleIcon.ToolOcr -> UkiyoeIcon.ToolOcr
    DoodleIcon.ToolLatex -> UkiyoeIcon.ToolLatex
}
