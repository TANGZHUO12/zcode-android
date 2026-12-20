package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/scripts/install_icons.py 生成，不要手改：图标清单在 素材/gen/prompts.sh 的 ALL_ICONS，
// 改了就重新生成（gen-all.sh）、处理（process_icons.py）、安装（install_icons.py）。

/**
 * 涂鸦风的图标：LibTV（Seedream 5.5）按文字生成、处理成贴纸的透明底图（见 `素材/`）。
 * 用在左侧 dock、项目列表页的三个标签页、设置的分区顶条、浏览器面板工具条（截图、录屏）上。界面里其它小图标还是线画的 ZIcons。
 * 每一项的名字就是图标 id 的驼峰写法，资源名是 doodle_<id>（三个密度档里各有一张同名的）。
 */
enum class DoodleIcon(@DrawableRes val res: Int) {
    DockNewTask(R.drawable.doodle_dock_new_task),
    DockWorkflow(R.drawable.doodle_dock_workflow),
    DockMarket(R.drawable.doodle_dock_market),
    DockProjects(R.drawable.doodle_dock_projects),
    DockSettings(R.drawable.doodle_dock_settings),
    DockAccount(R.drawable.doodle_dock_account),
    TabChat(R.drawable.doodle_tab_chat),
    TabPreview(R.drawable.doodle_tab_preview),
    TabFiles(R.drawable.doodle_tab_files),
    SetGeneral(R.drawable.doodle_set_general),
    SetAppearance(R.drawable.doodle_set_appearance),
    SetModel(R.drawable.doodle_set_model),
    SetBrowser(R.drawable.doodle_set_browser),
    SetPermissions(R.drawable.doodle_set_permissions),
    SetVault(R.drawable.doodle_set_vault),
    SetPersonalization(R.drawable.doodle_set_personalization),
    SetBehavior(R.drawable.doodle_set_behavior),
    SetMemory(R.drawable.doodle_set_memory),
    SetSubagents(R.drawable.doodle_set_subagents),
    SetPlugin(R.drawable.doodle_set_plugin),
    SetMcp(R.drawable.doodle_set_mcp),
    SetSkill(R.drawable.doodle_set_skill),
    SetCommands(R.drawable.doodle_set_commands),
    SetHooks(R.drawable.doodle_set_hooks),
    SetUsage(R.drawable.doodle_set_usage),
    SetProjects(R.drawable.doodle_set_projects),
    SetArchives(R.drawable.doodle_set_archives),
    SetTerminal(R.drawable.doodle_set_terminal),
    SetNas(R.drawable.doodle_set_nas),
    SetDocuments(R.drawable.doodle_set_documents),
    SetCli(R.drawable.doodle_set_cli),
    SetFeedback(R.drawable.doodle_set_feedback),
    TabTerminal(R.drawable.doodle_tab_terminal),
    BrowserScreenshot(R.drawable.doodle_browser_screenshot),
    BrowserRecord(R.drawable.doodle_browser_record),
    ToolLibtv(R.drawable.doodle_tool_libtv),
    ToolPython(R.drawable.doodle_tool_python),
    ToolFfmpeg(R.drawable.doodle_tool_ffmpeg),
    ToolRust(R.drawable.doodle_tool_rust),
    ToolCurl(R.drawable.doodle_tool_curl),
    ToolJdk(R.drawable.doodle_tool_jdk),
    ToolDart(R.drawable.doodle_tool_dart),
    ToolR(R.drawable.doodle_tool_r),
    ToolOctave(R.drawable.doodle_tool_octave),
    ToolPhp(R.drawable.doodle_tool_php),
    ToolImagemagick(R.drawable.doodle_tool_imagemagick),
    ToolDotnet(R.drawable.doodle_tool_dotnet),
    ToolSqlline(R.drawable.doodle_tool_sqlline),
    ToolSsh(R.drawable.doodle_tool_ssh),
    ToolOcr(R.drawable.doodle_tool_ocr),
    ToolLatex(R.drawable.doodle_tool_latex),
}
