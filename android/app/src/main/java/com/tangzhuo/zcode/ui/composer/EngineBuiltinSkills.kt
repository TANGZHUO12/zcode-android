package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.JsonObject

/**
 * 安装包自带的内置技能（`engine/skills/<名字>/SKILL.md`，引擎启动时装进 `~/.zcode/skills/<名字>/`）在界面上的英文介绍（1.6.9）。
 *
 * 这些技能的介绍是从 SKILL.md 的文件头读来的，而 SKILL.md 是给模型看的，不翻（「只做界面层」）；所以英文界面下由这里另给一份，
 * 模型读到的仍是中文。取介绍的地方都从这里走：「设置 → 技能」的列表行和详情，输入框上方 `/`、`$` 面板和 `@` 面板里技能的那一组
 * （都是 MentionSources）。中文界面下显示的仍是服务端给的那一句原文。
 *
 * 和 BuiltinSkills.kt 不是一批：那份是生成的，管官方插件里的技能，中英两套都有；这份是手写的，只有英文，中文就是原文。
 * 键是技能的目录名（和它的 `name` 一致）。引擎加了一份内置技能要在这里补一条，EngineBuiltinSkillsTest 会红。
 * 介绍是照原文译的，占位符、命令名、工具名、路径照原样；dynamic-workflows 的说明本来就是从上游的英文译成中文的，这里用回上游原句。
 */
object EngineBuiltinSkills {
    /** 内置技能的目录名 → 英文介绍。 */
    val descriptionsEn: Map<String, String> = mapOf(
        "c-go-projects" to "For writing, compiling and running C/C++ (cc / tcc for quick builds, gcc / g++ for C17/C++17 and -O2, Makefile) and Go (go build cross-compiling, gofmt, go vet, go-run / go-test to run wasm) on this Android phone: what compiles, whether the result runs, and what is not supported. For Rust use the external Rust tool (install it in Settings → CLI; see the cli-rust skill).",
        "cli" to "For using the official Linux (glibc) command-line extension tools on this phone (libtv, external Python, ffmpeg, curl, external Rust, external JDK, external Dart, R Projects, Scientific Computing (GNU Octave), PHP (external), ImageMagick (external), C# (external)): the two ways to run them, the narrow permission boundary (never touch Download), and how to reply when a tool is not installed or switched off. The model only has cli_list and cli_run; installing, removing, toggling and switching modes are done by the user in Settings → CLI.",
        "documents" to "Reading and writing documents. Read: docx, xlsx, pptx, pdf, rtf, odt, epub, plus plain-text files such as txt and csv in GBK/GB18030 (when the user sends a file or Read returns garbled text); write: Word/docx (reports, contracts, official documents, résumés, papers), Excel/xlsx (tables, budgets, data analysis, summaries) and PPT/pptx (slides, reports, pitches, training decks), and also edit existing Office files, self-check, evaluate Excel formulas (xlsx_calc, to verify results), convert to image-only PDF and take screenshots to check the layout.",
        "dynamic-workflows" to "Use when writing, debugging, or resubmitting a dynamic-workflow script for the CreateWorkflow tool: choosing subagent topology, typing subagent results, fanning out over files or git, gating loops on world.run commands, testing pieces with EvalWorkflowSnippet, planner-reviewer loops, confirming findings before reporting them, report() salvage, the report shape a run returns, publishing artifacts the user opens, leaving typed holes to fill mid-run, and handling a backgrounded run.",
        "git" to "For version control with real git commands on this phone and syncing with repositories on GitHub / Gitee: clone, commit, push, pull, branch, merge, rebase, stash, submodule and tag; configuring http / https remotes and tokens; the boundaries (committer identity, hooks that cannot run on the phone, no ssh / git-lfs); and asking the user to confirm before pushing.",
        "java-projects" to "For writing, compiling and running Java / Kotlin / Gradle on this Android phone, including building Android apps (APKs) directly; JDK, Kotlin, Gradle and the Android SDK skeleton are project-level dependencies, installed automatically the first time they are used. Plain Java + XML uses zc build; Kotlin / Compose / AndroidX uses zc init --gradle followed by gradle assembleDebug.",
        "media" to "For working with images, video, audio and subtitles on this phone: inspecting media, converting formats, compressing and editing images, extracting frames, making videos, cutting, transcoding and changing speed, extracting and replacing audio tracks, mixing and normalizing, generating SRT files, and burning subtitles into the picture. Covers the image size limit (in pixels), where paths and outputs go, how to check progress and cancel long jobs by jobId, and what cannot be done (no voice-over generation, no transcription, and MP4 cannot hold subtitle tracks). For formats or operations the built-in image tools can't handle (TIFF, PSD, camera RAW, SVG, PDF, compositing, animation frames), use ImageMagick (external; see the cli-imagemagick skill) once installed.",
        "nas" to "For when the user has installed the NAS tool station on their NAS and connected to it (the tool list then contains nas_info / nas_run / nas_job / nas_list / nas_read / nas_write / nas_link / nas_doctor): which jobs the phone should handle itself rather than passing to the NAS, which ones belong on the NAS, the difference between the two working modes (As needed and Prefer NAS), what to do about queuing, how files move back and forth, and the rules for task directories. Without these tools the user is not connected to a NAS; do not go looking for one.",
        "npm-packages" to "For installing npm packages (third-party JS libraries) for a project on this phone: there is no npm / npx / yarn here, it uses the pnpm bundled with the App, and the frontend toolchain works (Vite 7 / 8, vitest 3, TypeScript, esbuild). Packages with native modules (.node dynamic libraries) can be installed only for the few verified ones on the list (lightningcss, @tailwindcss/oxide, rolldown); the guide gives substitutes and what to do when things go wrong.",
        "python-run" to "For running Python 3.13 scripts on the phone (reading CSV/JSON, computing with numpy / pandas, processing Excel and images, querying SQLite and remote databases, formatting code). It lists the libraries available, what cannot be done, and the time and memory limits; use it to run scripts, do a quick calculation, batch-process files, analyze data or query a database with SQL. R scripts / `.rds` / `.RData` or an explicit mention of R go to R Projects (cli-r); MATLAB-style `.m` scripts go to Scientific Computing (cli-octave, which only computes and does not plot); `.php` scripts / Composer projects go to PHP (external; see the cli-php skill); `.cs` / `.csproj` / `.sln` files and C# projects go to C# (external; see the cli-dotnet skill); image format conversion (TIFF / PSD / camera RAW / SVG / PDF), compositing, animation frames, batch edits or fine filters go to ImageMagick (external; see the cli-imagemagick skill).",
        "zcode-browser" to "Use the App's built-in browser to open web pages, read page content, click, type and scroll, turn web pages into PDFs, render pages as images to look at (browser_screenshot), manage your own tabs (browser_tabs), and render documents as images or convert them to PDF (document_screenshot / document_pdf); to record a session, ask the user to tap Record in the browser and then read the saved file. Use this tool group (13 tools) to view pages, look things up, operate things on a page, check how a page or document looks, or save as PDF.",
        "涂鸦zcode使用引导" to "Read this before working in 涂鸦zcode (ZCode on an Android phone): this is not a computer but the App's own process. It explains where files can be written, what is on PATH, which programs can run (including the twelve command-line extension tools, among them PHP (external), ImageMagick (external) and C# (external)), where temporary files go, which old quirks have been fixed and no longer need workarounds, and what it means when a command prints nothing, is refused, is blocked, or is not found — an overview of the command-line environment, the place to start for terminal / shell / command line / PATH.",
    )

    /**
     * 这份技能在界面上显示的介绍：当前是英文界面、并且它是上表里的内置技能，返回表里的英文；其余情况原样返回服务端给的 [description]。
     * 认内置技能只看它装在哪（和设置页判断「只能开关、不能删除」是同一条规矩，见 ResourceGroups.kt 的 isBuiltinSkill）：
     * 用户技能目录 `…/.zcode/skills/<目录名>/` 的直接下级、目录名在表里，作用域是 user。用户自己建的、工作区里的、插件带来的，
     * 名字和内置的一样也不换——它们的介绍是作者自己写的，表里没有对应的英文。
     */
    fun description(description: String, path: String, scope: String?): String {
        if (AppLanguage.current != AppLanguage.EN_US || scope != "user") return description
        return userSkillFolder(path)?.let { descriptionsEn[it] } ?: description
    }

    /** [skill] 是服务端列出来的那一条（Skills.list 的 SkillSummary，面板里的技能目录项也是这个形状）。介绍是空白的不算有。 */
    fun description(skill: JsonObject): String? =
        description(skill.str("description").orEmpty(), skill.str("path").orEmpty(), skill.str("scope")).takeIf { it.isNotBlank() }

    /** `…/.zcode/skills/<文件夹>/SKILL.md` 里的文件夹名；不是直接放在用户技能目录下的返回 null。 */
    private fun userSkillFolder(path: String): String? {
        val segments = path.replace('\\', '/').split('/')
        if (segments.size < 4 || segments[segments.size - 3] != "skills" || segments[segments.size - 4] != ".zcode") return null
        return segments[segments.size - 2]
    }
}
