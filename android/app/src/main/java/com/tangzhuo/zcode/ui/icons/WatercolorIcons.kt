package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/watercolor/scripts/install_icons.py 生成，不要手改。
// 图标清单在 素材/watercolor/gen/prompts.sh 的 ALL_ICONS（与 素材/gen/prompts.sh 的 51 个语义 ID 完全一致、顺序一致）。
// 独立水彩极简流水线：不改 DoodleIcons.kt，不写 doodle_* 资源。

/**
 * 水彩极简风格的图标：LibTV（Seedream 5.5，透明背景）按文字 + 两张风格参考图生成，
 * 统一透明底、居中留白、无贴纸白边（见 `素材/watercolor/`）。墨线负责识别，透明水彩按语义固定分配颜色
 * （水蓝 = 新建 / 发送；嫩叶绿 = 项目与文件；青绿 = 数据 / 安全 / 浏览；暖黄 = 工作流 / 命令 / 终端；
 * 杏粉 = 设置 / 个人；玫粉 = 对话 / 插件；淡紫 = 模型 / 技能 / 运行时），不是全蓝。
 * 与 [DoodleIcon] 一一对应，资源名 `watercolor_<id>`，xhdpi / xxhdpi / xxxhdpi 三档齐全。
 * 缺失任何一项都会在编译期暴露，不做静默回退。
 */
enum class WatercolorIcon(@DrawableRes val res: Int) {
    DockNewTask(R.drawable.watercolor_dock_new_task),
    DockWorkflow(R.drawable.watercolor_dock_workflow),
    DockMarket(R.drawable.watercolor_dock_market),
    DockProjects(R.drawable.watercolor_dock_projects),
    DockSettings(R.drawable.watercolor_dock_settings),
    DockAccount(R.drawable.watercolor_dock_account),
    TabChat(R.drawable.watercolor_tab_chat),
    TabPreview(R.drawable.watercolor_tab_preview),
    TabFiles(R.drawable.watercolor_tab_files),
    SetGeneral(R.drawable.watercolor_set_general),
    SetAppearance(R.drawable.watercolor_set_appearance),
    SetModel(R.drawable.watercolor_set_model),
    SetBrowser(R.drawable.watercolor_set_browser),
    SetPermissions(R.drawable.watercolor_set_permissions),
    SetVault(R.drawable.watercolor_set_vault),
    SetPersonalization(R.drawable.watercolor_set_personalization),
    SetBehavior(R.drawable.watercolor_set_behavior),
    SetMemory(R.drawable.watercolor_set_memory),
    SetSubagents(R.drawable.watercolor_set_subagents),
    SetPlugin(R.drawable.watercolor_set_plugin),
    SetMcp(R.drawable.watercolor_set_mcp),
    SetSkill(R.drawable.watercolor_set_skill),
    SetCommands(R.drawable.watercolor_set_commands),
    SetHooks(R.drawable.watercolor_set_hooks),
    SetUsage(R.drawable.watercolor_set_usage),
    SetProjects(R.drawable.watercolor_set_projects),
    SetArchives(R.drawable.watercolor_set_archives),
    SetTerminal(R.drawable.watercolor_set_terminal),
    SetNas(R.drawable.watercolor_set_nas),
    SetDocuments(R.drawable.watercolor_set_documents),
    SetCli(R.drawable.watercolor_set_cli),
    SetFeedback(R.drawable.watercolor_set_feedback),
    TabTerminal(R.drawable.watercolor_tab_terminal),
    BrowserScreenshot(R.drawable.watercolor_browser_screenshot),
    BrowserRecord(R.drawable.watercolor_browser_record),
    ToolLibtv(R.drawable.watercolor_tool_libtv),
    ToolPython(R.drawable.watercolor_tool_python),
    ToolFfmpeg(R.drawable.watercolor_tool_ffmpeg),
    ToolRust(R.drawable.watercolor_tool_rust),
    ToolCurl(R.drawable.watercolor_tool_curl),
    ToolJdk(R.drawable.watercolor_tool_jdk),
    ToolDart(R.drawable.watercolor_tool_dart),
    ToolR(R.drawable.watercolor_tool_r),
    ToolOctave(R.drawable.watercolor_tool_octave),
    ToolPhp(R.drawable.watercolor_tool_php),
    ToolImagemagick(R.drawable.watercolor_tool_imagemagick),
    ToolDotnet(R.drawable.watercolor_tool_dotnet),
    ToolSqlline(R.drawable.watercolor_tool_sqlline),
    ToolSsh(R.drawable.watercolor_tool_ssh),
    ToolOcr(R.drawable.watercolor_tool_ocr),
    ToolLatex(R.drawable.watercolor_tool_latex),
}

/**
 * 语义映射：涂鸦图标枚举 -> 水彩极简图标枚举。
 * `when` 穷尽且没有 else：漏掉任何一个图标都会编译失败，不会静默回退到 doodle_* 资源。
 */
fun DoodleIcon.watercolor(): WatercolorIcon = when (this) {
    DoodleIcon.DockNewTask -> WatercolorIcon.DockNewTask
    DoodleIcon.DockWorkflow -> WatercolorIcon.DockWorkflow
    DoodleIcon.DockMarket -> WatercolorIcon.DockMarket
    DoodleIcon.DockProjects -> WatercolorIcon.DockProjects
    DoodleIcon.DockSettings -> WatercolorIcon.DockSettings
    DoodleIcon.DockAccount -> WatercolorIcon.DockAccount
    DoodleIcon.TabChat -> WatercolorIcon.TabChat
    DoodleIcon.TabPreview -> WatercolorIcon.TabPreview
    DoodleIcon.TabFiles -> WatercolorIcon.TabFiles
    DoodleIcon.SetGeneral -> WatercolorIcon.SetGeneral
    DoodleIcon.SetAppearance -> WatercolorIcon.SetAppearance
    DoodleIcon.SetModel -> WatercolorIcon.SetModel
    DoodleIcon.SetBrowser -> WatercolorIcon.SetBrowser
    DoodleIcon.SetPermissions -> WatercolorIcon.SetPermissions
    DoodleIcon.SetVault -> WatercolorIcon.SetVault
    DoodleIcon.SetPersonalization -> WatercolorIcon.SetPersonalization
    DoodleIcon.SetBehavior -> WatercolorIcon.SetBehavior
    DoodleIcon.SetMemory -> WatercolorIcon.SetMemory
    DoodleIcon.SetSubagents -> WatercolorIcon.SetSubagents
    DoodleIcon.SetPlugin -> WatercolorIcon.SetPlugin
    DoodleIcon.SetMcp -> WatercolorIcon.SetMcp
    DoodleIcon.SetSkill -> WatercolorIcon.SetSkill
    DoodleIcon.SetCommands -> WatercolorIcon.SetCommands
    DoodleIcon.SetHooks -> WatercolorIcon.SetHooks
    DoodleIcon.SetUsage -> WatercolorIcon.SetUsage
    DoodleIcon.SetProjects -> WatercolorIcon.SetProjects
    DoodleIcon.SetArchives -> WatercolorIcon.SetArchives
    DoodleIcon.SetTerminal -> WatercolorIcon.SetTerminal
    DoodleIcon.SetNas -> WatercolorIcon.SetNas
    DoodleIcon.SetDocuments -> WatercolorIcon.SetDocuments
    DoodleIcon.SetCli -> WatercolorIcon.SetCli
    DoodleIcon.SetFeedback -> WatercolorIcon.SetFeedback
    DoodleIcon.TabTerminal -> WatercolorIcon.TabTerminal
    DoodleIcon.BrowserScreenshot -> WatercolorIcon.BrowserScreenshot
    DoodleIcon.BrowserRecord -> WatercolorIcon.BrowserRecord
    DoodleIcon.ToolLibtv -> WatercolorIcon.ToolLibtv
    DoodleIcon.ToolPython -> WatercolorIcon.ToolPython
    DoodleIcon.ToolFfmpeg -> WatercolorIcon.ToolFfmpeg
    DoodleIcon.ToolRust -> WatercolorIcon.ToolRust
    DoodleIcon.ToolCurl -> WatercolorIcon.ToolCurl
    DoodleIcon.ToolJdk -> WatercolorIcon.ToolJdk
    DoodleIcon.ToolDart -> WatercolorIcon.ToolDart
    DoodleIcon.ToolR -> WatercolorIcon.ToolR
    DoodleIcon.ToolOctave -> WatercolorIcon.ToolOctave
    DoodleIcon.ToolPhp -> WatercolorIcon.ToolPhp
    DoodleIcon.ToolImagemagick -> WatercolorIcon.ToolImagemagick
    DoodleIcon.ToolDotnet -> WatercolorIcon.ToolDotnet
    DoodleIcon.ToolSqlline -> WatercolorIcon.ToolSqlline
    DoodleIcon.ToolSsh -> WatercolorIcon.ToolSsh
    DoodleIcon.ToolOcr -> WatercolorIcon.ToolOcr
    DoodleIcon.ToolLatex -> WatercolorIcon.ToolLatex
}
