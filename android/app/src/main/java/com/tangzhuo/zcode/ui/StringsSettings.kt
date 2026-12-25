package com.tangzhuo.zcode.ui

/**
 * 设置页的词条（区域词条文件）：以后从 ui/settings 下抽出来的散落中文都放这里，别再往 Texts.kt 里堆。
 * 结构和 Texts.kt 一样分三段，常量名三处一一对应、顺序也一致：
 * - StringsSettingsTable：中文原文，逐字照搬原来写死的那句，不改写；
 * - StringsSettingsEn：英文，名字和中文表一一对应；
 * - StringsSettings：入口，调用点写 `StringsSettings.XXX`，每条按当前语言取英文表或中文表，缺英文回落中文（[uiText]）。
 *
 * 加一条要三处一起加（[UiStringsCompletenessTest] 缺一条就红），改中文也要看一眼英文。还没翻的英文先留空串，
 * 入口会回落中文；但缺内容检查不许留着空的提交。带占位符的（{count} 这些）两边用一样的名字，在用的地方替换。
 * 带数量的句子分两条：数量是 1 用 `…_ONE` 那条，其余用带 {count} 的那条（照上游 `<id>One` 的规矩，见 plural）。
 *
 * 命名：按页加前缀，全大写蛇形——权限页 `PERMISSION_` / `FILE_ACCESS_`、NAS 页 `NAS_`、CLI 页 `CLI_`、模型页 `MODEL_`……
 * 前缀后面照句子的意思起名（`CLI_DELETE`），别用位置（`ROW_3_TEXT`）。上游语言包里已经有同样一句的，用 Zh 里的，不重复加。
 *
 * 除了设置页自己，下面这几处回给用户看的话也放这里（都是界面上画出来的字，没有别的地方放）：
 *  - 数据层（data/）抛给界面显示的报错和提示：设置页的 Store 多半在这里，和会话有关的几条也一并收着；
 *  - 「权限 → 无线调试」那一条路在引擎进程这一侧的 Kotlin（engine/AdbwSetup、AdbwKeyVault）；
 *  - 装自己编出来的 App（build/）、登录通知（notify/）、连服务端（rpc/）。
 * 所以 data、engine、build、notify、rpc 会反过来引用这个文件（notify 本来就在用 ui 的 Zh）。
 * 给模型看的（媒体工具的报错、发给模型的提示模板、写进状态文件给引擎读的协议字句）不进这里：这次只做界面。
 */

/** 设置页文案的中文原文。 */
object StringsSettingsTable {
    // ---- 设置 → 使用统计：额度卡右上角「剩余 {numbers} {unit}」的单位和模板（UsageStatsLogic.kt 的 remainingText）----

    /** 额度的计量单位：按量的积分（智谱按积分计的套餐，接口里是 CREDIT_LIMIT）。 */
    const val USAGE_QUOTA_UNIT_CREDITS = "积分"
    /** 额度的计量单位：token（按 token 计的套餐，接口里是 TOKENS_LIMIT；上游中文也写 tokens）。 */
    const val USAGE_QUOTA_UNIT_TOKENS = "tokens"
    /** 额度的计量单位：次数（每月的工具调用、MCP 额度）。 */
    const val USAGE_QUOTA_UNIT_CALLS = "次"
    /** 额度卡右上角那行「剩余 X / Y 单位」（模板 剩余 {numbers} {unit}；英文是「X / Y credits left」）：{numbers} 是数字，{unit} 是上面的单位。 */
    const val USAGE_QUOTA_REMAINING = "剩余 {numbers} {unit}"

    // ---- 设置 → 通用：更新卡片下面的「问题反馈」（GeneralSection.kt 的 FeedbackCard；用户 2026-12-17 定，只说明、不做按钮）----

    const val GENERAL_FEEDBACK_TITLE = "问题反馈"
    const val GENERAL_FEEDBACK_DESCRIPTION = "App 有什么问题，可以发邮件给作者：ttzz0012@163.com"

    // ---- 设置 → CLI：页头、分组、按钮（CliLogic.kt、CliSection.kt）----

    /** 设置 → CLI 已装卡片上的「删除」按钮（原来写死在 CliLogic.kt 里）。 */
    const val CLI_DELETE = "删除"
    const val CLI_INTRO_TITLE = "命令行扩展工具"
    const val CLI_INTRO_BODY = "给模型和终端按需安装官方 Linux 版命令行工具。安装、开关、切换使用方式和删除都在这里由你自己管，模型不能自己装，也不能删。"
    // 页头第三段里加粗的那半句（只许读写的范围后面，用「、」接上不许碰的）。
    const val CLI_INTRO_NOTE_PREFIX = "每个工具装在 App 自己的目录里，只能读写当前工作区、自己家和本项目依赖目录，"
    const val CLI_INTRO_NOTE_BOLD = "不能碰下载文件夹"
    const val CLI_INTRO_NOTE_SUFFIX = "、其他项目和 App 凭据。关掉开关后模型和终端都不能用它，对应的使用说明也会从「技能」里消失（打开开关后回来），程序、登录态和已装数据会保留；删除工具不会动工作区里的文件。"
    const val CLI_INSTALLED_HEADER = "已装"
    const val CLI_LOADING_TEXT = "正在读…"
    const val CLI_EMPTY_INSTALLED_TEXT = "还没有装任何工具。点下面的条目看介绍，按需要在这里直接安装。不装不影响 App 原本的功能。"
    /** 坏记录（注册表里有、程序目录不在了）卡片上的黄字。 */
    const val CLI_BROKEN_WARNING = "程序文件已经不在了（装了一半，或者被删过），只剩一条记录"
    const val CLI_AVAILABLE_HEADER = "能装的"
    /** 「能装的」下面那句：能装的不少于三个用第一条，一两个用第二条。 */
    const val CLI_AVAILABLE_SUBTITLE_ALL = "下面这些工具按需要点开看介绍再装。不装不影响 App 原本的功能。"
    const val CLI_AVAILABLE_SUBTITLE_PARTIAL = "点开下面条目看介绍再装。不装不影响 App 原本的功能。"
    const val CLI_ALL_INSTALLED_TEXT = "清单里的工具都已经装好了。"
    const val CLI_MODE_SECTION_TITLE = "使用方式"
    const val CLI_INSTALLING_TITLE = "正在下载并安装…"
    const val CLI_INSTALLING_BUTTON_TEXT = "正在下载安装…"
    const val CLI_INSTALLING_HINT = "大包最多允许下载 {minutes} 分钟；核对校验值并装好后会自动删掉下载包。"
    // 设备内存建议：写了专门介绍的工具各一句（ffmpeg、外置 Python、外置 JDK、外置 Dart、外置 R、外置 Octave、外置 PHP、外置 ImageMagick、外置 C#、外置 SQLLine）。Python 的那句 1.6.8 以前和 ffmpeg 共用一句，Python 的介绍和确认框里
    // 就带着「ffmpeg 做 4K 软编」——那是别的工具的事；JDK 和 Dart 的那句口径同 Rust 的「建议 12 GB 内存及以上」，前面先说运行时占用的量级；R、Octave、PHP 和 ImageMagick 建议的是 8 GB，C# 会编译建议的是 12 GB，SQLLine 离不开 JDK、同样建议 12 GB。
    // ImageMagick 和 C# 的内存上限（预留 / 看门狗）还是估计值，界面文案里不写具体数字，等真机量过再对齐。
    const val CLI_MEMORY_ADVICE = "适合 12 GB 内存及以上的手机；内存小的手机可能带不动（ffmpeg 做 4K 软编时尤其吃内存）。"
    const val CLI_MEMORY_ADVICE_PYTHON = "适合 12 GB 内存及以上的手机；内存小的手机跑大表或重计算时可能带不动。"
    const val CLI_MEMORY_ADVICE_JDK = "运行时占内存不少（堆上限 1024 MB，Gradle 大工程峰值约 1.7 GB），建议 12 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_DART = "运行时一般占 130–180 MB 内存，大程序占得更多，建议 12 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_R = "运行时一般占 50–300 MB 内存（写大的 CSV、做大的回归时更多），建议 8 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_OCTAVE = "运行时基线约 40 MB，内存全看矩阵多大（解 2000 阶的方程组要 700 MB 以上），建议 8 GB 内存及以上的手机使用。"
    // 和清单里 php / imagemagick / dotnet / sqlline 条目的 memoryNote 逐字一样；详情页和确认框在引擎没给 memoryNote 时用它兜底。
    const val CLI_MEMORY_ADVICE_PHP = "建议 8 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_IMAGEMAGICK = "建议 8 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_DOTNET = "建议 12 GB 内存及以上的手机使用。"
    const val CLI_MEMORY_ADVICE_SQLINE = "建议 12 GB 内存及以上的手机使用。"
    const val CLI_INSTALL = "安装"
    const val CLI_CLEAR_LOGIN = "清除登录"
    /** 已装卡片的「删除」按钮在删除进行中的字样；其它动作进行中都是「处理中…」。 */
    const val CLI_DELETING = "删除中…"
    const val CLI_WORKING = "处理中…"
    const val CLI_CLEAR_RECORD = "清除记录"
    const val CLI_CLEAR = "清除"
    // 父工具卡片底下子项的区块小标题，以及父工具装着但关着时的提示（CliSection.kt / CliLogic.kt）；{name} 由 CliLogic 按父工具填。
    const val CLI_SUBOPTION_TITLE = "{name} 的可选扩展"
    const val CLI_SUBOPTION_NEEDS_PARENT = "需要先打开 {name}才能使用"

    // ---- 设置 → CLI：已装卡片（元信息行、停用说明、两档）----

    /** 「共 71.0 MB · 凭据和缓存 2.00 MB · 装于 2026-12-14」这一行，四段各自一条，中间的「 · 」不分语言。 */
    const val CLI_TOTAL_SIZE = "共 {size}"
    const val CLI_CREDENTIALS_SIZE = "凭据和缓存 {size}"
    const val CLI_NOT_LOGGED_IN = "还没登录"
    const val CLI_OWN_DATA_SIZE = "自身数据 {size}"
    const val CLI_INSTALLED_AT = "装于 {date}"
    // 开关关着时的说明。四种说法只差「留着」的是什么：要登录的（登录态）、Python（项目依赖）、ffmpeg（什么都不提）、其它（数据）。
    const val CLI_DISABLED_HINT_AUTH = "已停用（模型和终端都不能用，程序和登录态留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"
    const val CLI_DISABLED_HINT_PYTHON = "已停用（模型和终端都不能用，程序和项目依赖留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"
    const val CLI_DISABLED_HINT_FFMPEG = "已停用（模型和终端都不能用，程序留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"
    const val CLI_DISABLED_HINT_OTHER = "已停用（模型和终端都不能用，程序和数据留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"
    /** 「使用方式」下面每一行：档位名，冒号，一句说明。 */
    const val CLI_MODE_LINE = "{name}：{desc}"
    /** 默认档的名字后面带的标记（CliStore.ModeOption.label）。 */
    const val CLI_DEFAULT_MODE_MARK = "（默认）"
    /** 两档的名字。引擎的清单只给档位的 id（necessary / heavy），名字是这里给的。 */
    const val CLI_MODE_NECESSARY_NAME = "省着用"
    const val CLI_MODE_HEAVY_NAME = "大活优先"
    // 两档的一句话说明（引擎没报 shortDesc 时用）：Python、ffmpeg、JDK、ImageMagick 各一套，其它工具用最后那套通用的。
    const val CLI_MODE_DESC_PYTHON_NECESSARY = "平时用内置 Python，做不了再找外置。"
    const val CLI_MODE_DESC_PYTHON_HEAVY = "装包、跑几分钟的数据处理和长脚本直接走外置，小活仍走内置。"
    const val CLI_MODE_DESC_FFMPEG_NECESSARY = "平时用内置媒体工具，做不了再找 ffmpeg。"
    const val CLI_MODE_DESC_FFMPEG_HEAVY = "长视频、批量处理和复杂滤镜直接走 ffmpeg，看帧和常规小活仍走内置。"
    const val CLI_MODE_DESC_JDK_NECESSARY = "平时用项目级 JDK 17（java / javac）；外置 JDK 只用于它没有的完整版工具（javap / javadoc / jlink / jmod…）或新版本语法。"
    const val CLI_MODE_DESC_JDK_HEAVY = "大工程、需要完整版工具链时直接用外置 JDK。"
    const val CLI_MODE_DESC_IMAGEMAGICK_NECESSARY = "平时用内置图像工具，做不了再找 ImageMagick。"
    const val CLI_MODE_DESC_IMAGEMAGICK_HEAVY = "成批、大图、多步处理直接走 ImageMagick，常规小活仍用内置图像工具。"
    // SQLLine 和内置 Python 的 sqlite3 重叠：平时省着用内置 python_run，要表结构 / 输出格式 / .sql 脚本再用它。
    const val CLI_MODE_DESC_SQLINE_NECESSARY = "平时查 SQLite 用内置 python_run；要看表结构、换输出格式、跑 .sql 脚本时才用 SQLLine。"
    const val CLI_MODE_DESC_SQLINE_HEAVY = "成批的 SQL、大库、要反复查时直接用 SQLLine；单条简单查询仍可用内置 python_run。"
    // OCR 和模型直接读图重叠：平时零星图片先让支持读图的模型看，要稳定逐行文字和坐标再用它。
    const val CLI_MODE_DESC_OCR_NECESSARY = "平时零星图片先让支持读图的模型直接看；要稳定的逐行文字和坐标、或模型读不清时才用 OCR（外置）。"
    const val CLI_MODE_DESC_OCR_HEAVY = "成批图片、多页扫描件、反复识别直接用 OCR（外置）；单张能直接看清的图仍可由模型读。"
    const val CLI_MODE_DESC_NECESSARY = "平时用内置工具，做不了再找外置。"
    const val CLI_MODE_DESC_HEAVY = "重活和批量处理优先走外置，常规小活仍走内置。"

    // ---- 设置 → CLI：能装的卡片，和引擎没报清单时用的离线默认表（data/CliStore.kt）----

    /** 「下载约 27 MB · 装好约 75 MB · 不用登录 · 点开看介绍」这一行。 */
    const val CLI_DOWNLOAD_SIZE = "下载约 {size} MB"
    const val CLI_INSTALLED_SIZE = "装好约 {size} MB"
    const val CLI_NEEDS_LOGIN = "需要登录"
    const val CLI_NO_LOGIN = "不用登录"
    const val CLI_TAP_FOR_DETAILS = "点开看介绍"
    // 离线默认表：引擎没给（或者这一版引擎还没带上）显示名、一句话简介时用。本来就是英文名的（libtv / rust）保留原名；
    // 外置的 ffmpeg / curl 和其它外置工具一样带「（外置）」（英文按惯例写 (external)）。
    const val CLI_NAME_PYTHON = "Python（外置）"
    const val CLI_NAME_JDK = "JDK（外置）"
    const val CLI_NAME_DART = "Dart（外置）"
    // R 的显示名在界面上叫「R工程（外置）」，英文是 R Projects (external)。
    const val CLI_NAME_R = "R工程（外置）"
    // Octave 在界面上也不叫本名，叫「科学计算（外置）」，英文是 Scientific Computing (external)。
    const val CLI_NAME_OCTAVE = "科学计算（外置）"
    // PHP 的显示名照引擎清单里的叫法（engine/i18n 的 catalog.php.displayName），英文是 PHP (external)。
    const val CLI_NAME_PHP = "PHP（外置）"
    // ImageMagick 和 C# 的显示名同样照引擎清单（catalog.imagemagick.displayName / catalog.dotnet.displayName）。
    const val CLI_NAME_IMAGEMAGICK = "ImageMagick（外置）"
    const val CLI_NAME_DOTNET = "C#（外置）"
    // SQLLine（外置）的显示名照引擎清单（catalog.sqlline.displayName）。
    const val CLI_NAME_SQLINE = "SQLLine（外置）"
    // ffmpeg / curl 也是外置工具，显示名带「（外置）」。
    const val CLI_NAME_FFMPEG = "ffmpeg（外置）"
    const val CLI_NAME_CURL = "curl（外置）"
    const val CLI_NAME_OCR = "OCR（外置）"
    const val CLI_NAME_LATEX = "LaTeX（外置）"
    const val CLI_SUMMARY_LIBTV = "LibTV 命令行：操作画布、生成图片和视频、下载产物。"
    const val CLI_SUMMARY_PYTHON = "独立的命令行 Python 3.13，自带 pip，可按项目装第三方包。"
    const val CLI_SUMMARY_FFMPEG = "专业音视频命令行工具：无损快剪、MP3、GIF、软字幕、4K 与批量处理。"
    const val CLI_SUMMARY_RUST = "官方 Rust 工具链（rustc / cargo / 标准库）：写、编、跑 Rust 工程。"
    const val CLI_SUMMARY_CURL = "完整的命令行 HTTP / HTTPS 客户端：上传、断点续传、cookie、看响应头。"
    const val CLI_SUMMARY_OCR = "PP-OCRv6 small 中文 / 英文 OCR（Apache-2.0，不用 OpenCV）：识别工作区里的图片，输出文本或带坐标的 JSON；借外置 Python 3.13 运行，要先装好并打开 Python（外置）。下载约 93 MB，首次在项目里运行会离线解压约 167 MB 到项目依赖目录。"
    const val CLI_SUMMARY_LATEX = "XeLaTeX + ctex + Fandol 中文排版（TeX Live 2020）：把工作区里的 .tex 编成文字可选中的 PDF，支持公式和常用宏包；借外置 Python 3.13 运行，要先装好并打开 Python（外置）。下载约 122 MB、装好约 141 MB，首次项目运行再离线解出约 87 MB。"
    const val CLI_LICENSE_OCR = "Apache-2.0（RapidOCRLite 代码 / PP-OCRv6 small det/rec + PP-OCRv4 mobile 方向分类 / PaddleOCR）+ MIT（onnxruntime）+ 各依赖许可见 LICENSES/"
    const val CLI_LICENSE_LATEX = "TeX Live 汇编许可（LPPL / GPL / OFL 等，逐包见 LICENSES/）"
    const val CLI_MEMORY_ADVICE_OCR = "建议 8 GB 内存及以上的手机使用；大图或多页建议分批，最长边限制 1600。"
    const val CLI_MEMORY_ADVICE_LATEX = "建议 8 GB 内存及以上的手机使用；大文档编译期间不要并行 OCR / 大计算。"
    const val CLI_SUMMARY_JDK = "完整版 OpenJDK 21 LTS（Temurin），与项目级 JDK 17 并存、不接管 java / javac：带 javap / javadoc / jlink / jmod / jshell 等全套工具。"
    // 和引擎清单里给设置页的那句简介（engine/i18n 的 catalog.dart.description）逐字一样：引擎连不上时卡片上看到的是同一句话。
    const val CLI_SUMMARY_DART = "官方 Dart SDK 3.13.7：写、编、跑 Dart 程序（dart run / compile / pub / analyze / test）；编出来的可执行文件可以在当前工作区里直接运行。"
    // 和引擎清单里给设置页的那句简介（engine/i18n 的 catalog.r.description）逐字一样：引擎连不上时卡片上看到的是同一句话。
    const val CLI_SUMMARY_R = "R 4.5.1（CRAN 的 Debian 11 官方包）：统计计算、数据处理、建模和出图（png / svg / pdf）；预装 base 和 15 个推荐包，装不了新版本的包（没有编译器）。"
    // 同上，和 catalog.octave.description 逐字一样。
    const val CLI_SUMMARY_OCTAVE = "GNU Octave 6.2.0（开源软件，不是 MATLAB；语法和 MATLAB 高度兼容）：矩阵运算、解方程、FFT、拟合这类数值计算；只能算不能画图，要图就把结果存成 CSV 交给 Python 画。"
    // 同上，和 catalog.php.description 逐字一样。
    const val CLI_SUMMARY_PHP = "PHP 8.4（Debian 13 官方包，命令行 php）：跑 PHP 脚本、连 SQLite、处理图片（gd）、发 HTTPS 请求、用 Composer 管依赖；没有 fpm / apache / pear / mysqli，不能用 mail()、System V IPC、FFI。下载约 35 MB、装好约 111 MB。"
    // 同上，和 catalog.imagemagick.description 逐字一样。
    const val CLI_SUMMARY_IMAGEMAGICK = "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置做不到的 TIFF / PSD / 相机 RAW / SVG、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版，以及 PS / EPS 栅格化（Ghostscript）和 PDF 页面图复杂后处理；普通 PDF 优先 document_screenshot / 内置 pdftoppm。下载约 52 MB、装好约 147 MB。"
    // 同上，和 catalog.dotnet.description 逐字一样。
    const val CLI_SUMMARY_DOTNET = "微软官方 .NET 10 SDK（长期支持版）：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core；下载源只有微软官方服务器。下载约 237 MB、装好约 689 MB。"
    // 同上，和 catalog.sqlline.description 逐字一样；许可兜底是引擎没报 license 时详情页副标题用的那一串。
    const val CLI_SUMMARY_SQLINE = "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。"
    const val CLI_LICENSE_SQLINE = "BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）"
    /** 装好的提示里跟在名字后面的版本号（「已装好「libtv」（v1.2.0），…」）；没有版本号就不带。 */
    const val CLI_VERSION_SUFFIX = "（v{version}）"

    // ---- 设置 → CLI：工具详情页（CliLogic.cliToolDetail）----

    /** 副标题里跟在版本号后面的那一截：「v9.1 · 官方 Linux 版 · GPL-3.0」。 */
    const val CLI_OFFICIAL_LINUX = "官方 Linux 版"
    const val CLI_DETAIL_WHAT = "这是什么"
    const val CLI_DETAIL_WHAT_CAN_DO = "能干什么"
    const val CLI_DETAIL_LOGIN = "要不要登录"
    const val CLI_DETAIL_SIZE = "占多大地方"
    const val CLI_DETAIL_HOW_TO_USE = "怎么用"
    const val CLI_DETAIL_PYTHON_DIFF = "和内置 Python 有什么区别"
    // Python 的详情页比别的工具多两节（占多大地方与依赖管理、哪些装不了），这是它们的标题，正文在下面。
    const val CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING = "占多大地方与依赖管理"
    const val CLI_DETAIL_MEMORY = "设备内存建议"
    const val CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING = "哪些装不了"
    const val CLI_DETAIL_FFMPEG_DIFF = "和内置媒体工具有什么区别"
    const val CLI_DETAIL_JDK_DIFF = "和项目级 JDK 17 什么关系"
    // 「要不要登录」那一节的正文：不用登录的工具和「清单里有、没写专门介绍」的工具都用这两条。
    const val CLI_DETAIL_NO_LOGIN = "不需要登录，装完当场就能用，不用重启引擎。"
    const val CLI_DETAIL_LOGIN_REQUIRED = "需要登录，登录凭据存在它自己的独立目录里，模型读不到。"
    // libtv
    const val CLI_DETAIL_LIBTV_WHAT = "LibTV 官方的 Linux 命令行工具，装在 App 自己的目录里，带着护栏运行。"
    const val CLI_DETAIL_LIBTV_CAN_DO = "让模型在对话里直接操作 LibTV：查看工作区和画布、建节点生成图片或视频、查看进度，并把产物下载到当前工作区。"
    const val CLI_DETAIL_LIBTV_LOGIN = "需要登录。装好后，在对话里让模型跑登录命令（浏览器授权或手机号验证码），由你自己完成登录。登录凭据存在它自己的独立目录里，模型读不到；以后随时可以在这里点「清除登录」退出，不用删程序。"
    const val CLI_DETAIL_LIBTV_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包），平时只会多出少量缓存。"
    const val CLI_DETAIL_LIBTV_HOW = "装完当场就能用，不用重启引擎。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。之后在对话里直接让模型操作 LibTV 就行。"
    // 外置 Python
    const val CLI_DETAIL_PYTHON_WHAT = "一套完整的官方 Linux 版 CPython 3.13，装在 App 的扩展工具目录里，受窄权限护栏约束（只能碰当前工作区、自己家和本项目依赖目录，不能碰下载文件夹）。"
    const val CLI_DETAIL_PYTHON_BUILTIN = "• 内置 Python（原本就有）：App 自带，模型用 python_run 跑。启动极快，预装了 numpy、pandas、openpyxl、Pillow 和四个免 pip 包组，但没有 pip，也不能起子进程。"
    const val CLI_DETAIL_PYTHON_EXTERNAL = "• 外置 Python（这一份）：完整命令行 Python，自带 pip，能装内置清单外的纯 Python 包和兼容预编译包，也能在终端和 shell 管道里直接跑。"
    const val CLI_DETAIL_PYTHON_COEXIST = "• 装好后两套共存，默认「省着用」（平时走内置，做不了再找外置），也可以切到「大活优先」。「技能」里会自动多出一份分工说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_PYTHON_SIZE = "下载约 {dlMb} MB，装好本体约占 {instMb} MB（装完自动删掉下载包，不留 pip 下载缓存）。以后按项目装的第三方包统一归在「设置 → 项目管理 → 项目依赖」里，和 node_modules、Go、JDK 一起看占用和一键清理；卸载外置 Python 时不会跟着删各项目已装的包。"
    const val CLI_DETAIL_PYTHON_LIMITS = "需要现场编译 C / Rust 源码的包、依赖桌面图形窗口（如 tkinter / PyQt）或 GPU 的包在手机上装不了也跑不了。"
    // ffmpeg
    const val CLI_DETAIL_FFMPEG_WHAT = "独立的命令行音视频处理工具（来源：FFmpeg-Builds 官方月末稳定构建，GPL-3.0 协议，仅安装 ffmpeg 这一个程序，不含 ffprobe / ffplay），受窄权限护栏约束，不碰下载文件夹。"
    const val CLI_DETAIL_FFMPEG_BUILTIN = "• 内置 15 个媒体工具（原本就有）：走手机系统硬件编解码，常规 1080p 剪辑、转码、烧硬字幕省电不发烫，还能直接看抽帧图；限制是只出 H.264 MP4、默认 1080p 封顶、不出 MP3 / GIF、不支持无损快剪和软字幕轨。"
    const val CLI_DETAIL_FFMPEG_EXTERNAL = "• 外置 ffmpeg（这一份）：补齐无损快剪与换封装（-c copy）、MP3 / GIF / MKV / WebM / H.265、软字幕轨、4K 与超大文件流式处理、不变调变速、画中画 / 去水印等高级滤镜，以及批量命令行处理。"
    const val CLI_DETAIL_FFMPEG_NOTE = "• 注意：ffmpeg 在手机上只能 CPU 软编，重编码比内置更耗电、4K 软编很吃内存（可达 1 GB 以上）。装好后默认「省着用」（平时用内置，做不了再用它），也可以切到「大活优先」。「技能」里会自动多出一份使用和分工说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_FFMPEG_SIZE = "下载完整官方包约 {dlMb} MB，只提取安装 ffmpeg 一个程序，装好约占 {instMb} MB（装完自动删掉下载包和临时文件）。"
    // 外置 JDK
    const val CLI_DETAIL_JDK_WHAT = "完整版 OpenJDK 21 LTS（Temurin / Adoptium 官方构建），带 javap / javadoc / jlink / jmod / jshell 等全套工具。来源是官方地址加清华镜像，由你在这里自己下载安装，不随 App 包分发，许可为 GPL-2.0-with-classpath-exception。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_JDK_PROJECT = "• 项目级 JDK 17（原本就有）：每个项目第一次用到时自动下载的裁剪版，继续管 java / javac / Gradle / zc build 这些入口，行为一条不变。"
    const val CLI_DETAIL_JDK_EXTERNAL = "• 外置 JDK（这一份）：与项目级 JDK 17 并存，不接管 java / javac 这些名字。主入口 jdk 直接当 java 用（jdk -version、jdk Hello.java），完整版工具用带前缀的入口：jdk-javac / jdk-jar / jdk-javap / jdk-javadoc / jdk-jmod / jdk-jlink / jdk-keytool / jdk-jshell。"
    const val CLI_DETAIL_JDK_COEXIST = "• 装好后默认「省着用」（平时用项目级 JDK 17，外置 JDK 只补它没有的完整版工具和新版本语法），也可以切到「大活优先」。「技能」里会自动多出一份分工说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_JDK_SQLINE = "• 装好之后，还可以在它底下加装 SQLLine（外置）：这是一个借它运行的命令行 SQL 控制台（JDBC），可选；不装不影响 JDK 本身。"
    const val CLI_DETAIL_JDK_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 Dart（1.6.9）：App 里没有内置 Dart，所以没有「和内置工具什么关系」那一节，也不提两档。
    const val CLI_DETAIL_DART_WHAT = "官方 Dart SDK 3.13.7，入口只有 dart 一个，子命令写成 dart run / compile / pub / analyze / test 这些。版本钉在 3.13.7 没跟着往上走：3.14 起要求比 App 自带的 2.31 更新的 glibc，在手机上加载不了。来源是官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 BSD-3-Clause。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_DART_CAN_DO = "• 写、编、跑 Dart 程序都用它：dart run 跑脚本，dart analyze 做静态检查，dart test 跑测试，dart pub 管理依赖（默认走国内镜像，不用自己配）。"
    const val CLI_DETAIL_DART_EXE = "• dart compile exe 能把程序编成可执行文件，编出来的文件放在当前工作区里就能直接运行；它的权限比装好的工具更窄（拿不到工具自己的家）。"
    const val CLI_DETAIL_DART_SWITCH = "• App 里没有内置的 Dart，它和内置工具不重叠，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_DART_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 R（1.7.0）：App 里也没有内置 R，照 Dart 的样子来。「能干什么」下面四条：出图（格式照清单写 png / svg / pdf；真机验过中文直接能显示、`pdf()` 设备除外）、入口、哪些包装不了（最容易踩的限制）、只有开关不分两档。
    const val CLI_DETAIL_R_WHAT = "R 4.5.1，用的是 CRAN 给 Debian 11 出的官方包。来源是官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 GPL。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_R_CAN_DO = "• 统计计算、数据处理、建模和出图都用它：图出成 png / svg / pdf 文件，图上的中文标题正常显示（两个中文字体随 R 一起装；要中文的 PDF 用 cairo_pdf()）；手机上没有显示服务器，开不了图形窗口，出图都走文件。"
    const val CLI_DETAIL_R_ENTRY = "• 入口只有 r 一个。跑脚本写成 r --slave --no-echo -f 脚本.R；另有一个 r-script 入口，等于这一串（相当于官方的 Rscript）。"
    const val CLI_DETAIL_R_LIMITS = "• 装不了新版本的包：手机上没有编译器，预装的库也是只读的，能用的就是随 R 预装的 base 和 15 个推荐包。"
    const val CLI_DETAIL_R_SWITCH = "• App 里没有内置的 R，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_R_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 GNU Octave（1.7.0，界面叫「科学计算」）：照 R 的结构来。「是什么」里写明开源软件、不是 MATLAB；「能干什么」下面五条：数值计算、
    // 只能算不能画图（plot 在这台手机上不出图，要图存成 CSV 交给内置 Python 画）、入口、用不了的、只有开关不分两档。
    const val CLI_DETAIL_OCTAVE_WHAT = "GNU Octave 6.2.0，Debian 11 的官方包。它是开源软件，不是 MATLAB，语法和 MATLAB 高度兼容，多数 .m 脚本不用改就能跑。来源是官方归档加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 GPL-3。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_OCTAVE_CAN_DO = "• 数值计算都用它：矩阵运算、线性方程、特征值、FFT、插值与拟合、常微分方程（ode45 / ode15s）、线性规划与整数规划（glpk）、凸包与三角化（convhull / delaunay / voronoi）。"
    const val CLI_DETAIL_OCTAVE_NO_PLOT = "• 只能算不能画图：plot 这类画图命令在这台手机上不出图。要图就把结果用 csvwrite 存成 CSV，交给 App 内置的 Python（matplotlib）画。中文文件名、中文输出都正常。"
    const val CLI_DETAIL_OCTAVE_ENTRY = "• 入口只有 octave 一个（就是命令行版的 octave-cli，没有图形界面）。跑一段代码写 octave --eval \"…\"，跑脚本写 octave 脚本.m。"
    const val CLI_DETAIL_OCTAVE_LIMITS = "• 用不了这些：Octave 的扩展包（statistics / signal / optim 这些）装不了；Octave 6.2 自己没有 linprog，线性规划用 glpk；音频读写和界面工具包那几个模块没带；没有 Simulink，也没有 MATLAB 的工具箱。"
    const val CLI_DETAIL_OCTAVE_SWITCH = "• App 里没有内置的 Octave，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_OCTAVE_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 PHP（1.7.x）：App 里没有内置 PHP，照 R / Octave 的结构来；「能干什么」下面四条：能干的 + 扩展、入口、用不了的、只有开关不分两档。
    // 清单的 memoryNote 已经填了（建议 8 GB），详情页有「设备内存建议」一节，安装确认框里也会出现那一句。
    const val CLI_DETAIL_PHP_WHAT = "PHP 8.4.29，用的是 Debian 13 的官方包（只有命令行 php，不带网页服务器）。来源是 Debian 官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 PHP-3.01。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_PHP_CAN_DO = "• 跑 PHP 脚本、连 SQLite、处理图片、发 HTTPS 请求都用它：带 29 个扩展（curl、gd、intl、mbstring、xml 一族、sqlite3 / pdo_sqlite、zip、bcmath、bz2、opcache、readline 等），HTTPS 证书校验有效；Composer 不随工具带，要用就把官方 composer.phar 下到当前工作区，用 php composer.phar 调。"
    const val CLI_DETAIL_PHP_ENTRY = "• 入口只有 php 一个。跑脚本写 php 脚本.php（后面可以跟参数），跑一段代码写 php -r \"…\"；没有 php-fpm、apache、phpdbg 这些别的入口。"
    const val CLI_DETAIL_PHP_LIMITS = "• 用不了这些：没有 fpm / apache / pear / mysqli，没有编译器、装不了扩展，也不能连 MySQL / PostgreSQL；不能用 mail()（安卓上没有 sendmail）、System V IPC 那几个扩展和 FFI。"
    const val CLI_DETAIL_PHP_SWITCH = "• App 里没有内置的 PHP，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_PHP_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 ImageMagick（1.7.x）：有两档，只管模型平时先用内置还是先用外置，装的内容不分档；「能干什么」下面四条：能力、入口（shell imagemagick / cli_run program）、PDF 与 PS/EPS 路由与加固、两档说明。
    const val CLI_DETAIL_IMAGEMAGICK_WHAT = "ImageMagick 7.1.1，用的是 Debian 13 的官方包（111 个包），带 Ghostscript 10.05 和文泉驿微米黑、正黑两个中文字体。来源是 Debian 官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 ImageMagick License（类 Apache-2.0），各依赖库许可见安装目录 LICENSES/。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_IMAGEMAGICK_CAN_DO = "• 补足内置图像工具做不到的：TIFF / PSD / ICO / 相机 RAW、SVG 转 PNG 等格式、透明通道、多图合成、动图逐帧、批量处理（mogrify）、拼图（montage）、精细滤镜和文字排版；单张常规转格式、压缩、加水印优先内置 image_convert / image_edit。"
    const val CLI_DETAIL_IMAGEMAGICK_ENTRY = "• 入口：交互 shell 主函数是 imagemagick（子命令跟在函数名后，如 imagemagick convert in.png out.jpg、imagemagick identify a.png），另有 8 个同名 shell 映射函数 convert / identify / mogrify / composite / montage / compare / conjure / stream（conjure 因 MSL 被安全策略禁用）；cli_run 主入口写 name=imagemagick、不传 program（args 可带 convert 子命令），映射入口写 program=convert（或 identify 等）、args 不再重复子命令。"
    const val CLI_DETAIL_IMAGEMAGICK_LIMITS = "• PDF / PS 路由与加固：普通 PDF 不优先走 ImageMagick / Ghostscript——直接看页用 document_screenshot，文字/页数用 read_document / pdftotext / pdfinfo，工作区 PNG/JPEG/PPM 优先内置 pdftoppm；只有 PS / EPS 栅格化（靠一起装的 Ghostscript）或已转出 PDF 页面图的复杂后处理才用外置 ImageMagick。安全策略禁用了 MSL（conjure 不能用）、联网取图（HTTPS 等）、管道和 @ 文件。"
    const val CLI_DETAIL_IMAGEMAGICK_SWITCH = "• 装好后两套共存，默认「省着用」（内置图像工具够用就用内置，内置做不到的才用它），也可以切到「大活优先」（成批、大图、多步处理直接用它）；两档只管模型平时先用内置还是先用外置，装的内容不分档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_IMAGEMAGICK_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 C# / .NET SDK（1.7.x）：App 里没有内置 .NET，只有开关；会编译，编出来的程序能在当前工作区里直接跑。
    const val CLI_DETAIL_DOTNET_WHAT = "微软官方 .NET 10 SDK（长期支持版，支持到 2028 年 11 月），自带 ASP.NET Core 和完整的语言、时区数据（ICU）。来源只有微软官方服务器（国内没有镜像），由你在这里自己下载安装，不随 App 包分发，许可为 MIT（.NET SDK），OpenSSL、ICU 的许可见安装目录 LICENSES/。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_DOTNET_CAN_DO = "• 新建、编译、运行、测试、发布 C# 工程都用它：dotnet new 新建，dotnet build 编译，dotnet run 直接跑，dotnet test 跑测试，dotnet publish 发布；自带 ASP.NET Core 和完整的语言、时区数据（ICU）。"
    const val CLI_DETAIL_DOTNET_COMPILE = "• 会编译：编出来的程序可以在当前工作区里直接运行（和 JDK / Rust / Dart 一样）。"
    const val CLI_DETAIL_DOTNET_NUGET = "• 下第三方零件包（NuGet）的源安装时就配好了（官方 + 华为云），不用自己配。"
    const val CLI_DETAIL_DOTNET_ENTRY = "• 入口只有 dotnet 一个，子命令写成 dotnet <子命令>。"
    const val CLI_DETAIL_DOTNET_LIMITS = "• 下载源只有微软官方服务器，国内没有镜像，网络慢时下载会比较久。"
    const val CLI_DETAIL_DOTNET_SWITCH = "• App 里没有内置的 .NET，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_DOTNET_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 外置 SQLLine（1.7.4）：是 JDK（外置）卡片底下的可选子项，借 JDK 的 java 运行。有两档（和内置 Python 的 sqlite3 重叠）。
    // 照 PHP / C# 的五节结构（是什么、能干什么、占多大地方、设备内存建议、要不要登录）；「能干什么」下面六条：能力、怎么用（只能非交互）、入口、限制、要先装并打开 JDK、两档说明。
    const val CLI_DETAIL_SQLINE_WHAT = "SQLLine 1.12.0，官方发布的带全部依赖的 jar（含 JLine、jansi、JNA），一个通过 JDBC 执行 SQL 的命令行控制台；Apache Hive 的 Beeline 就是从它分出去的。来源是 Maven Central 和国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）。它自带 SQLite、MySQL、PostgreSQL 三个纯 Java 的 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15）。它借外置 JDK 的 java 运行，受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_SQLINE_CAN_DO = "• 能干什么：看表结构（!tables / !columns）、成批跑 SQL、切换输出格式（table / csv / tsv / json 等）、跑 .sql 脚本；直接读写工作区里的 SQLite 文件（.sqlite / .db），和内置 Python 的 sqlite3 是同一种文件；也能用 JDBC 连 MySQL / PostgreSQL（地址、用户名、密码由用户给）。"
    const val CLI_DETAIL_SQLINE_HOW = "• 怎么用：模型通过 cli_run 调，只能非交互（用 -e 执行后退出），没有交互式终端。"
    const val CLI_DETAIL_SQLINE_ENTRY = "• 入口只有 sqlline 一个。"
    const val CLI_DETAIL_SQLINE_LIMITS = "• 用不了这些：没有 CSV 导入（要导数据用内置 Python）；SQLite 数据库文件必须在当前工作区里；MySQL / PostgreSQL 只能连网络可达的库（本机没有数据库服务端），连接时需要的地址、用户名和密码由用户提供。"
    const val CLI_DETAIL_SQLINE_JDK = "• 要先装好并打开 JDK（外置）：它借 JDK 的 java 运行；JDK 没装或被关掉时用不了，卸载 JDK 前要先卸载它。"
    const val CLI_DETAIL_SQLINE_SWITCH = "• 装好后两套共存，默认「省着用」（平时查 SQLite 用内置 python_run；要看表结构、换输出格式、跑 .sql 脚本时才用 SQLLine），也可以切到「大活优先」（成批的 SQL、大库、要反复查时直接用 SQLLine）；两档只管模型平时先用内置还是先用 SQLLine，装的内容不分档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_SQLINE_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    // 清单里有、没写专门介绍的工具：「占多大地方」一节是两段（下载、装好）用逗号拼起来再接一句。
    const val CLI_DETAIL_DOWNLOAD = "下载约 {dlMb} MB"
    const val CLI_DETAIL_INSTALLED_SIZE = "装好约占 {instMb} MB"
    const val CLI_DETAIL_SIZE_LINE = "{parts}（装完自动删掉下载包）。"
    const val CLI_LIST_COMMA = "，"

    // ---- 设置 → CLI：确认框 ----

    const val CLI_INSTALL_TITLE = "安装「{name}」？"
    // 安装确认框的正文。{advice} 是设备内存建议那一句（上面几条 CLI_MEMORY_ADVICE 之一，或者引擎给的 memoryNote）。
    const val CLI_INSTALL_DESC_LIBTV = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失；第一次用前需要自己登录 LibTV 账号。"
    const val CLI_INSTALL_DESC_PYTHON = "需要联网下载约 {dlMb} MB，装好本体约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；默认「省着用」，「技能」里会多出一份分工说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_FFMPEG = "需要联网下载约 {dlMb} MB，只安装 ffmpeg 程序（约占 {instMb} MB，装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；默认「省着用」，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_JDK = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice} 装完当场能用，不用重启引擎；与项目级 JDK 17 并存、不接管 java / javac 这些名字，默认「省着用」，「技能」里会多出一份分工说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_DART = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；App 里没有内置的 Dart，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_R = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；App 里没有内置的 R，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_OCTAVE = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；App 里没有内置的 Octave，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_PHP = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；App 里没有内置的 PHP，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_IMAGEMAGICK = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；默认「省着用」（内置图像工具够用就用内置，内置做不到的才用它），也可以切到「大活优先」，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_DOTNET = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}下载源只有微软官方服务器，国内没有镜像，网络慢时下载会比较久。装完当场能用，不用重启引擎；App 里没有内置的 .NET，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_INSTALL_DESC_SQLINE = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）；默认「省着用」，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    // 没写专门介绍的工具：第一段，然后引擎给的内存建议（可能没有），最后一段。
    const val CLI_INSTALL_SIZE_DEFAULT = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    /** 有内存建议时的第一段（中文和 CLI_INSTALL_SIZE_DEFAULT 一样以「。」结尾，{advice} 直接接在后面）。 */
    const val CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}"
    const val CLI_INSTALL_TAIL_DEFAULT = "装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_REMOVE_TITLE = "删除「{name}」？"
    // 卸载确认框的正文：libtv / 要登录的工具、Python、ffmpeg、JDK、Dart、R、Octave、PHP、ImageMagick、C# 各一条，其它工具一条。都收在「工作区里的文件不受影响」上。
    const val CLI_REMOVE_DESC_LIBTV = "会把它的程序、登录凭据、缓存，以及「技能」里对应的那份使用说明一起删掉，删了以后要用得在这里重新装、重新登录。工作区里的文件不受影响。"
    const val CLI_REMOVE_DESC_PYTHON = "会把外置 Python 程序、它自己目录里的数据，以及「技能」里对应的那份使用规划一起删掉。App 自带的内置 Python 和工作区里的文件不受影响；各项目之前装过的第三方包留在「项目管理 → 项目依赖」里，按需要单独清理。"
    const val CLI_REMOVE_DESC_FFMPEG = "会把 ffmpeg 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。App 自带的 15 个内置媒体工具和工作区里的文件都不受影响。"
    const val CLI_REMOVE_DESC_JDK = "会把外置 JDK 程序、它自己目录里的数据，以及「技能」里对应的那份分工说明一起删掉。项目级 JDK 17 不受影响，java / javac / Gradle / zc build 照旧；工作区里的文件也不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_DART = "会把外置 Dart SDK 程序、它自己目录里的数据（包括 dart pub 下载的包缓存），以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_R = "会把外置 R 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_OCTAVE = "会把外置 Octave 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_PHP = "会把外置 PHP 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_IMAGEMAGICK = "会把外置 ImageMagick 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_DOTNET = "会把外置 C#（.NET SDK）程序、它自己目录里的数据（包括 NuGet 配置），以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_SQLINE = "会把外置 SQLLine 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。JDK（外置）和工作区里的文件不受影响，以后要用可以随时在这里重装。"
    const val CLI_REMOVE_DESC_OTHER = "会把「{name}」程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响。"
    const val CLI_CLEAR_RECORD_TITLE = "清除「{name}」的记录？"
    const val CLI_CLEAR_RECORD_DESC = "程序文件本来就不在了，只会清掉这条失效记录以及残留的缓存和技能。工作区里的文件不受影响。"
    const val CLI_CLEAR_LOGIN_TITLE = "清除「{name}」的登录凭据？"
    const val CLI_CLEAR_LOGIN_DESC = "会退出登录、清掉它自己存的缓存。程序还在，不用重装，下次用要先重新登录。工作区里的文件不受影响。"

    // ---- 设置 → CLI：安装进度横幅 ----

    const val CLI_PROGRESS_DOWNLOAD = "正在下载「{name}」：{received} / {total}（{percent}%）"
    const val CLI_PROGRESS_DOWNLOADED = "正在下载「{name}」：已下载 {received}"
    const val CLI_PROGRESS_CONNECTING = "正在连接下载「{name}」…"
    const val CLI_PROGRESS_VERIFY = "正在核对「{name}」校验值…"
    const val CLI_PROGRESS_UNPACK = "正在解压「{name}」…"
    const val CLI_PROGRESS_SWAP = "正在安装「{name}」并配置技能…"
    const val CLI_PROGRESS_DONE = "「{name}」已装好"
    const val CLI_PROGRESS_GENERIC = "正在下载并安装「{name}」…"
    /** 已经有别的工具在装时，再点安装给的话（和引擎回的 cli.anotherInstalling 是同一句）。 */
    const val CLI_BUSY_CONFLICT = "正在装「{name}」，等它装完再试。同一时刻只能装一个。"

    // ---- 设置 → CLI：装完 / 删完 / 换档之后的就地提示（data/CliStore.kt）----

    // 装好的提示三种：要登录的、有两档的（默认「省着用」）、其它。{version} 是 CLI_VERSION_SUFFIX，没有版本号就是空串。
    const val CLI_INSTALLED_NOTICE_AUTH = "已装好「{name}」{version}，对应的使用技能也已出现。现在就能用，第一次用先让模型帮你发起登录。"
    const val CLI_INSTALLED_NOTICE_MODES = "已装好「{name}」{version}，对应的使用技能也已出现。默认「省着用」，现在就能用。"
    const val CLI_INSTALLED_NOTICE = "已装好「{name}」{version}，对应的使用技能也已出现。现在就能用。"
    // 删掉的提示：坏记录、libtv、Python、ffmpeg、JDK 各一条，其它工具一条。
    const val CLI_REMOVED_NOTICE_BROKEN = "已清除「{name}」的失效记录。"
    const val CLI_REMOVED_NOTICE_LIBTV = "已删除「{name}」：程序、登录凭据、缓存和对应技能都清掉了。要用可以随时在这里重新装。"
    const val CLI_REMOVED_NOTICE_PYTHON = "已删除「{name}」：程序和对应技能都清掉了。内置 Python 不受影响，以后要用可以随时重装。"
    const val CLI_REMOVED_NOTICE_FFMPEG = "已删除「{name}」：程序和对应技能都清掉了。内置媒体工具不受影响，以后要用可以随时重装。"
    const val CLI_REMOVED_NOTICE_JDK = "已删除「{name}」：程序和对应技能都清掉了。项目级 JDK 17 不受影响，以后要用可以随时重装。"
    const val CLI_REMOVED_NOTICE_SQLINE = "已删除「{name}」：程序和对应技能都清掉了。JDK（外置）不受影响，以后要用可以随时重装。"
    const val CLI_REMOVED_NOTICE = "已删除「{name}」：程序和对应技能都清掉了。以后要用可以随时重装。"
    const val CLI_CLEAR_LOGIN_NOTICE = "已清除「{name}」的登录凭据和缓存：程序还在，不用重装，下次用要重新登录。"
    const val CLI_MODE_CHANGED = "已切到「{name}」。已经开着的任务可查工具列表，新建任务自动按新方式用。"

    // ---- 设置 → CLI：报错条上的话（data/CliStore.kt）----

    const val CLI_SERVICE_UNAVAILABLE = "CLI 服务没起来（引擎刚启动，或者这一版没带）"
    const val MCP_NOT_READY = "引擎还没有就绪，暂时不能修改 MCP；请稍后再试"
    const val NAS_MCP_CONFLICT = "MCP 里已有一个不同的手动 nas 配置。为保留你的配置，这次没有覆盖；请先把它改名或删除。"
    const val NAS_USER_SKILL_KEPT = "检测到你自己改过或建立的 nas 技能，已原样保留；App 只移除自己安装的副本。"
    const val NAS_EDIT_IN_SETTINGS = "App 配对的 NAS 请在「NAS 辅助」页修改；要手动改 MCP，请先关闭 NAS，或另建一个不同名字的服务器。"
    const val NAS_REPAIR_FAILED = "NAS 状态还没核对成功，请打开 MCP 或技能页刷新后重试。"
    const val NOTIFICATION_TASK_NOT_FOUND = "通知对应的任务暂时没有找到，可能已被删除或还未同步完成。"
    const val CLI_LOAD_FAILED = "读不到命令行工具列表"
    const val CLI_INSTALL_FAILED_FALLBACK = "没装成，已清掉半截文件，请检查网络或空间后重试。"
    const val CLI_POLL_FAILED = "查询安装进度中断，请稍后刷新查看安装结果。"
    const val CLI_REMOVE_FAILED = "没删掉，请稍后重试。"
    const val CLI_CLEAR_HOME_FAILED = "没清掉，请稍后重试。"
    const val CLI_SET_ENABLED_FAILED = "切换开关失败，请稍后重试。"
    const val CLI_SET_MODE_FAILED = "切换使用方式失败，请稍后重试。"
    const val CLI_ERROR_UNAUTHORIZED = "CLI 管理凭证已失效，请重启引擎后再试。"
    const val CLI_ERROR_UNSUPPORTED = "当前引擎版本不支持这项操作。"
    const val CLI_ERROR_BAD_STATUS = "引擎暂时没有正常响应（状态 {code}），请稍后重试。"
    const val CLI_ERROR_CONNECT = "连不上引擎的 CLI 服务，请稍后重试。"
    const val CLI_ERROR_TIMEOUT = "等待引擎响应超时，请稍后重试。"

    // ---- 设置 → 项目管理 → 项目依赖（DependencyCleanup.kt）----

    const val DEP_TITLE = "项目依赖"
    const val DEP_DESCRIPTION = "各项目装过的包（node_modules）和各项目的工具缓存（Go、Rust 下载的依赖和编译缓存）。归档和删除会话都不会动它们；清掉之后这个项目下的所有会话下次运行都要重新装（需要联网）。"
    const val DEP_SCANNING = "正在扫描…"
    const val DEP_LAST_SCAN = "上次扫描：{time}（共 {count} 个项目）"
    const val DEP_LAST_SCAN_ONE = "上次扫描：{time}（共 1 个项目）"
    const val DEP_NOT_SCANNED = "还没扫描"
    const val DEP_SCAN_BUSY = "扫描中…"
    const val DEP_RESCAN = "重新扫描"
    const val DEP_NO_PROJECTS = "还没有项目。"
    /** 一个项目一行里的大小：「依赖 12 MB · 工具缓存 340 MB」，哪一项没占地方就不写。 */
    const val DEP_NONE = "没有依赖"
    const val DEP_SIZE_DEPS = "依赖 {size}"
    const val DEP_SIZE_CACHES = "工具缓存 {size}"
    /** 「清理」：每个项目后面的红色按钮，也是确认框的确认按钮。 */
    const val DEP_CLEAN_UP = "清理"
    // 不属于任何还在的项目的缓存：项目删掉之后留下的（orphan），和不在项目里时产生的（stray）。
    const val DEP_ORPHANS_TITLE = "不属于任何项目的缓存"
    const val DEP_CACHE = "缓存"
    const val DEP_STRAY_NAME = "不在项目里时产生的"
    /** 这两种缓存的大小后面接的说明（前面的大小和「 · 」不分语言）。 */
    const val DEP_ORPHAN_NOTE = "项目目录已经不在了"
    const val DEP_STRAY_NOTE = "脚本直接调用工具时留下的"
    // 清理确认框正文里列出来的两项：「依赖（node_modules，12 MB）和工具缓存和项目级依赖（…，340 MB）」。
    const val DEP_PART_DEPS = "依赖（node_modules，{size}）"
    const val DEP_PART_CACHES = "工具缓存和项目级依赖（下载的 Python 包、JDK / Kotlin / Gradle、编译缓存，{size}）"
    const val DEP_AND = "和"
    const val DEP_CONFIRM_TITLE = "清理这个项目的依赖？"
    const val DEP_CONFIRM_BODY = "「{name}」的{parts}会被删掉。这个项目下的所有会话下次运行都要重新装依赖，需要联网。会话记录和项目文件不受影响。"
    const val DEP_CLEANED_PROJECT = "已清理「{name}」，腾出 {size}。"
    const val DEP_NOTHING_PROJECT = "这个项目没有可以清理的东西。"
    const val DEP_ORPHAN_CONFIRM_TITLE = "清掉这个项目的缓存？"
    const val DEP_ORPHAN_CONFIRM_BODY = "项目目录 {path} 已经不在了，这份缓存（{size}）没人在用。清掉不影响任何项目。"
    // 清掉之后的提示两种缓存共用。
    const val DEP_CLEANED = "已清掉，腾出 {size}。"
    const val DEP_NOTHING = "这里没有可以清理的东西。"
    const val DEP_PARTIAL = "部分未清理（已腾出 {size}）：有些项没删掉，可稍后重试。"
    const val DEP_STRAY_CONFIRM_TITLE = "清掉这些缓存？"
    const val DEP_STRAY_CONFIRM_BODY = "这些缓存（{size}）是不在项目里时直接调用工具产生的，清掉只是下次重新下载、重新编译。不影响任何项目。"

    // ---- 设置 → 权限 → 无线调试（PermissionsSection.kt、engine/AdbwSetup.kt、engine/AdbwKeyVault.kt）----

    // 表单那一页自己的字。「引擎没在运行，暂时配不了。」是 Texts.ADBW_ENGINE_DOWN，这里不重复。
    const val ADBW_CODE_PLACEHOLDER = "留空 = 只连接"
    /** 已配对的设备还没报上型号时，设备那一行开头的字。 */
    const val ADBW_MODEL_UNKNOWN = "型号还没认出来"
    // 配对之后给用户看的一句话（AdbwForm.pairNotice）：连上了写型号、或者只写「那台设备」；没连上、失败各一条。
    const val ADBW_PAIR_FAILED = "配对失败，请重新打开对方的配对窗口再试。"
    const val ADBW_PAIR_CONNECTED_MODEL = "已连上：{model}。之后在对话里就能让模型操作它。"
    const val ADBW_PAIR_CONNECTED = "已连上那台设备。之后在对话里就能让模型操作它。"
    const val ADBW_PAIR_OK_NOT_CONNECTED = "配对成功了，但还没连上。"
    /** 上面那句后面另起一行接的话（开头带换行）；中间可能还夹着引擎给的 warning。 */
    const val ADBW_PAIR_OK_NOT_CONNECTED_HINT = "\n稍后让模型连一次；或者确认那台设备的「无线调试」开着、和这台在同一个 Wi-Fi。"
    // 和引擎里的无线调试接口说话时的报错。
    const val ADBW_NO_REPLY = "引擎没有应答（HTTP {code}）"
    const val ADBW_BAD_REPLY = "引擎的应答看不懂"
    const val ADBW_NOT_UP = "引擎里的无线调试接口没有起来"
    const val ADBW_STATUS_FAILED = "读取状态失败"
    const val ADBW_FORGOTTEN = "已忘记那台设备。对方设备上还记着这台手机，可以在它的开发者选项 → 无线调试里删掉。"
    const val ADBW_FORGET_FAILED = "没有忘掉，请再试一次。"
    // 地址、配对码两栏没填对时的提示。
    const val ADBW_BAD_ADDRESS = "「IP 地址和端口」要写成 192.168.1.5:37215 这样。配对时填对方「使用配对码配对设备」窗口上那个；已经配过对、只连接时填「无线调试」主页上那个。"
    const val ADBW_BAD_CODE = "配对码是 6 位数字，在那台设备的配对窗口上显示；已经配过对的可以留空。"
    // 系统密钥库的通道（AdbwKeyVault）回给引擎、引擎再回给设置页的报错。
    const val ADBW_VAULT_FAILED = "系统密钥库没能完成这次操作（{error}）"

    // ---- 其它设置页上零散的几处 ----

    /** 体验套餐每个模型的小卡右下：「剩余 1,234 / 总量 5,000」。 */
    const val PLAN_QUOTA_REMAINING_TOTAL = "剩余 {remaining} / 总量 {total}"
    /** 资源页顶上选项目的菜单：同名的项目分不清时，名字后面带上它的上一级目录。 */
    const val SCOPE_PROJECT_LABEL = "{name}（{dir}）"
    /** 工作流详情页读不到时的报错：原因后面用冒号接服务端给的细节。 */
    const val WORKFLOW_ERROR_DETAIL = "：{detail}"
    /** 工作流历史里，全局工作流的某次运行是哪个项目跑的。 */
    const val WORKFLOW_RUN_PROJECT = "项目：{name}"

    // ---- 数据层回给界面的话（data/）----

    /** 各个 Store 在还没连上服务端时给的同一句话。 */
    const val SERVER_NOT_CONNECTED = "还没有连上服务端"
    const val SERVER_ZCODE_NOT_CONNECTED = "涂鸦打工人还没连上"
    const val ACCOUNT_NO_AUTHORIZE_URL = "服务端没有返回授权地址"
    // 任务那边的提示（AppStore、ConversationSession）。
    const val APP_RESTART_FAILED = "重启失败，请查看任务状态后重试"
    const val APP_SESSION_NOT_READY = "这个任务的连接还没就绪（等了 {seconds} 秒）。稍等一下再发；一直这样就把这个任务重新打开一次。"
    const val APP_ACTION_FAILED = "操作失败"
    const val APP_ADD_PROJECT_FAILED = "添加项目失败"
    const val APP_SESSION_GONE = "这个任务的后台已经被回收，重新连它也没成功。把这个任务重新打开一次再发。"
    const val COMMAND_SEND_FAILED = "命令发送失败"
    const val COMMAND_NO_ACK = "服务端 {seconds} 秒内没有确认这条命令，它可能已经生效了——先看一眼对话里有没有它，没有的话再发一次。"
    const val TOPIC_SUBSCRIBE_FAILED = "订阅失败"
    const val TOPIC_NO_SUBSCRIPTION_ID = "服务端没有返回订阅标识"
    // 附件上传（AttachmentUploader）。
    const val UPLOAD_TOO_LARGE = "附件超过 {limit} MB（实际 {size} MB）"
    const val UPLOAD_NO_REF = "服务端没有返回附件引用"
    const val UPLOAD_BAD_PROGRESS = "服务端返回的上传进度不对"
    const val UPLOAD_NO_PROGRESS = "服务端没有返回上传进度"
    // NAS 辅助（NasClient）。
    const val NAS_ADDRESS_SCHEME = "地址要以 http:// 或 https:// 开头"
    const val NAS_ADDRESS_INVALID = "这个地址看不懂。写成 192.168.1.5 或 http://192.168.1.5:8787 这样"
    const val NAS_ADDRESS_NOT_LAN = "只能连家里局域网的 NAS 地址（比如 192.168.1.5），不支持公网地址"
    const val NAS_PACKAGE_EMPTY = "下载包是空的"
    // 插件界面（PluginUi）。
    const val PLUGIN_UI_NO_PAGE = "插件没有返回网页（{uri}）"
    const val PLUGIN_UI_NOT_PAGE = "插件返回的不是网页（{type}）"
    const val PLUGIN_UI_NO_MIME_TYPE = "没有类型"
    const val PLUGIN_UI_NO_HTML_TEXT = "插件没有把网页作为文本返回"
    const val PLUGIN_UI_TOO_LARGE = "插件网页超过 16 MiB"
    /** 永久删除已归档会话，哪一条没删成时列出来的：「标题 — 原因」，服务端没给原因就是这一句。 */
    const val PROJECT_TREE_NO_RESULT = "没有返回结果"
    // 检查更新（UpdateStore）。「检查更新失败」是 Texts.UPDATE_FAILED，这里不重复。
    const val UPDATE_CHECK_HTTP = "检查更新失败：服务器返回 HTTP {code}"
    const val UPDATE_CHECK_EMPTY = "检查更新失败：服务器返回了空内容"
    const val UPDATE_CHECK_BAD_MANIFEST = "检查更新失败：服务器返回的不是有效的清单"
    /** 清单里没写版本名时的叫法（界面上写「版本 新版本」）。 */
    const val UPDATE_VERSION_FALLBACK = "新版本"
    const val UPDATE_DOWNLOAD_HTTP = "下载失败：服务器返回 HTTP {code}"
    const val UPDATE_DOWNLOAD_EMPTY = "下载失败：服务器没有返回内容"
    const val UPDATE_DOWNLOAD_INCOMPLETE = "下载不完整（{read} / {total} 字节），请重试"
    const val UPDATE_CHECKSUM_FAILED = "下载的文件校验没过（SHA-256 和清单不一致），已删除；请重试"
    const val UPDATE_SAVE_FAILED = "下载好了，但没能存到 {name}"
    const val UPDATE_NETWORK_ERROR = "网络不通：{message}"
    const val UPDATE_INSTALLING = "正在准备安装…"
    const val UPDATE_WAITING_CONFIRMATION = "安装请求已提交，请在系统弹窗中点「安装」。"
    const val UPDATE_APK_MISSING_RETRY = "缓存的安装包已不存在，请重新下载后再安装。"
    // 连服务端（rpc/ZCodeConnection、data/ZCodeServices）。
    const val RPC_CONNECT_FAILED = "连接服务端失败"
    const val RPC_HANDSHAKE_TIMEOUT = "服务端 {seconds} 秒内没有完成握手"
    const val RPC_HELLO_NO_OBJECT = "helloConversationV4 没有返回对象"
    // 应用文档里删除被拒绝的原因（AppDocuments.deleteAppDoc）。前十二条是一个字节都不动就拒绝的理由，
    // 后四条是递归删的时候中途失败的（已经删掉的算删掉了）。
    const val APP_DOC_REFUSE_RELATIVE = "不是工作区里的相对路径"
    const val APP_DOC_REFUSE_NOT_WORKSPACE = "不是 App 自己的工作区"
    const val APP_DOC_REFUSE_WORKSPACE_DIR = "读不到工作区目录"
    const val APP_DOC_REFUSE_OUTSIDE_DIR = "不在工作区目录之下"
    const val APP_DOC_REFUSE_ROOT = "工作区根目录不能删除"
    const val APP_DOC_REFUSE_CONFIG = "项目配置（.zcode）受保护"
    const val APP_DOC_REFUSE_GIT = "版本记录（.git）受保护"
    const val APP_DOC_REFUSE_DEPENDENCY = "依赖请到「项目管理」里清理"
    const val APP_DOC_REFUSE_BUSY = "有任务正在这个工作区里运行"
    const val APP_DOC_REFUSE_TARGET_DIR = "读不到目标位置"
    const val APP_DOC_REFUSE_TARGET_OUTSIDE = "目标不在工作区之内"
    const val APP_DOC_REFUSE_GONE = "文件已经不在了"
    const val APP_DOC_FAIL_DELETE_LINK = "删不掉链接 {name}"
    const val APP_DOC_FAIL_READ = "读不到 {name}"
    const val APP_DOC_FAIL_OUTSIDE = "{name} 不在工作区之内"
    const val APP_DOC_FAIL_DELETE = "删不掉 {name}"

    // ---- 装自己编出来的 App（build/ApkInstaller.kt、build/InstallResultReceiver.kt）----

    const val APK_INSTALL_NO_PERMISSION = "还没有给涂鸦打工人「安装未知应用」的权限"
    const val APK_INSTALL_NOT_FOUND = "找不到 {path}"
    // 系统装完之后的提示条（也写进状态文件给引擎那边的 zc install-status 读）。
    const val APK_INSTALLED = "已安装 {name}"
    /** 装好的 App 连名字都读不到时，提示条里就叫它这个。 */
    const val APK_DEFAULT_APP_NAME = "应用"
    const val APK_INSTALL_CANCELLED = "用户取消了安装"
    const val APK_INSTALL_NO_REASON = "系统没有说明原因（状态码 {code}）"
    const val APK_NOT_INSTALLED = "没有安装：{reason}"

    // ---- 通知（notify/LoginNotifier.kt）----

    const val NOTICE_CHANNEL_LOGIN = "登录与任务"
    const val NOTICE_SIGNED_IN_TITLE = "登录完成"
    const val NOTICE_SIGNED_IN_TEXT = "点按回到涂鸦打工人"

    // ---- 引擎起停的失败原因（engine/EngineController.kt）----

    const val ENGINE_EXITED_DURING_STARTUP = "引擎启动时退出（代码 {code}）"
    const val ENGINE_START_TIMEOUT = "引擎启动超时"
    const val ENGINE_EXITED = "引擎已退出（代码 {code}）"
    const val ENGINE_PROCESS_ENDED = "引擎进程已结束"
    const val ENGINE_FAILED_REASON = "引擎启动失败：{reason}"
    const val ENGINE_FGS_REFUSED = "系统拒绝启动前台服务，引擎未开始安装"
    const val ENGINE_INSTALL_ERROR = "安装引擎组件失败：{reason}"

    // ---- 设置 → 密码箱（1.7.4；ui/settings/VaultSection.kt、ui/vault/VaultPinDialog.kt、data/VaultBridge.kt）----

    const val VAULT_TITLE = "密码箱"
    /** 设置页顶部提示原文（用户 2026-12-19 定，逐字不改）。 */
    const val VAULT_WARNING = "密码箱的防护力有限，重要密码还是不要往里放。"
    const val VAULT_WARNING_WEAK = "6 位密码只有一百万种组合。"
    const val VAULT_WARNING_DEVICE = "密码箱只在这台手机上能打开，忘记密码、换手机或卸载重装，里面的东西就找不回来。"
    const val VAULT_ENABLE_TITLE = "开启密码箱"
    const val VAULT_ENABLE_DESC = "需要连续输入两遍 6 位数字密码；密码只由您记住，App 不保存它。"
    const val VAULT_ENABLED = "密码箱已开启"
    const val VAULT_LOCKED_DESC = "输入 6 位密码后才能查看和管理里面的条目。"
    const val VAULT_UNLOCK = "解锁"
    const val VAULT_LOCK = "锁定"
    const val VAULT_UNLOCKED = "已解锁"
    const val VAULT_ADD = "新增"
    const val VAULT_EMPTY = "还没有条目。"
    const val VAULT_ENTER_PIN_TITLE = "输入密码箱密码"
    const val VAULT_ENTER_PIN_DESC = "请输入 6 位数字密码。"
    const val VAULT_SETUP_TITLE = "设置密码箱密码"
    const val VAULT_SETUP_FIRST = "输入 6 位数字密码。"
    const val VAULT_SETUP_SECOND = "再输入一遍。"
    const val VAULT_SETUP_MISMATCH = "两次输入的不一致，请重新输入。"
    const val VAULT_WRONG_PIN = "密码不对，请重试。"
    const val VAULT_LOCKED_OUT = "输错次数太多，请 {seconds} 秒后再试。"
    const val VAULT_DEVICE_KEY_MISSING = "这台手机上的设备钥匙不见了，密码箱打不开。箱子文件没有改动。"
    const val VAULT_DEVICE_KEY_FAILED = "设备钥匙对不上，密码箱打不开（换过手机或恢复过系统？）。箱子文件没有改动。"
    const val VAULT_CORRUPT = "密码箱文件打不开：可能被改过或损坏了。"
    const val VAULT_IO_FAILED = "密码箱读写失败，请再试一次。"
    const val VAULT_CREATED = "密码箱已开启。"
    const val VAULT_CREATE_FAILED = "没有开启成功，请再试一次。"
    const val VAULT_DELETE_CONFIRM_TITLE = "删除「{name}」？"
    const val VAULT_DELETE_CONFIRM_DESC = "删除后找不回来。"
    const val VAULT_DELETED = "已删除。"
    const val VAULT_COPIED = "已复制。"
    const val VAULT_SHOW = "显示"
    const val VAULT_HIDE = "隐藏"
    const val VAULT_COPY = "复制"
    const val VAULT_EDIT = "改"
    const val VAULT_DELETE = "删"
    const val VAULT_ADD_TITLE = "新增条目"
    const val VAULT_EDIT_TITLE = "修改条目"
    const val VAULT_FIELD_NAME = "名字"
    const val VAULT_FIELD_KIND = "类别"
    const val VAULT_FIELD_USERNAME = "账号"
    const val VAULT_FIELD_URL = "网址"
    const val VAULT_FIELD_NOTES = "备注"
    const val VAULT_FIELD_SECRET = "密码"
    const val VAULT_NAME_PLACEHOLDER = "例如：NAS 登录"
    const val VAULT_KIND_PLACEHOLDER = "例如：密码"
    const val VAULT_FIELD_REQUIRED = "名字和密码不能为空。"
    const val VAULT_LIMIT_NAME = "名字最多 64 个字。"
    const val VAULT_LIMIT_FIELD = "类别、账号、网址、备注每项最多 256 个字。"
    const val VAULT_LIMIT_SECRET = "密码最多 4096 个字。"
    const val VAULT_LIMIT_ENTRIES = "密码箱最多存 500 条。"
    const val VAULT_SAVED = "已保存。"
    const val VAULT_SAVE_FAILED = "保存失败，请再试一次。"
    const val VAULT_DELETE_FAILED = "删除失败，请再试一次。"
    const val VAULT_LOAD_FAILED = "读取密码箱失败，请再试一次。"
    const val VAULT_PROMPT_SAVE = "模型要存一条「{name}」，请输入密码箱密码。"
    const val VAULT_PROMPT_LIST = "模型要查看密码箱里的条目，请输入密码箱密码。"
    const val VAULT_PROMPT_DELETE = "模型要删除一条「{name}」，请输入密码箱密码。"
    const val VAULT_PROMPT_PRIVACY = "密码只在 App 里输入，不会发给模型。"
    const val VAULT_PIN_BACKSPACE = "删除一位"
    const val VAULT_PIN_ENTERED = "已输入 {count} 位"

    // ---- 设置 → CLI：外置 SSH（1.7.4；图标 DoodleIcon.ToolSsh、随行技能 cli-ssh、清单字段 passwd）----
    const val CLI_NAME_SSH = "SSH（外置）"
    const val CLI_SUMMARY_SSH = "OpenSSH 10.0p2 客户端（Debian 13 官方包）：ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent，能连远程主机执行命令、传文件、做端口转发，也能让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4。下载约 5 MB、装好约 15 MB。"
    const val CLI_LICENSE_SSH = "OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/"
    const val CLI_MEMORY_ADVICE_SSH = "客户端占用不大（启动前按 64 MB 预留）；建议 8 GB 内存及以上的手机使用。"
    const val CLI_DETAIL_SSH_WHAT = "OpenSSH 10.0p2，用的是 Debian 13 的官方包（18 个包，用第二套 glibc 2.41）。来源是 Debian 官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 OpenSSH 许可（BSD 式），各依赖库许可见安装目录 LICENSES/。受窄权限护栏约束：只能读写当前工作区和它自己的家，下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_SSH_CAN_DO = "• 能干什么：ssh 在远程主机上执行命令；scp / sftp 传文件；-L / -R / -D 端口转发；装了并打开时引擎会给 git 预置 GIT_SSH_COMMAND / GIT_SSH_VARIANT=ssh，git 也能走 git@… / ssh:// 地址。"
    const val CLI_DETAIL_SSH_ENTRY = "• 入口：主入口 ssh，另有 scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent 六个入口；ssh-copy-id 是脚本、经启动器跑不了，不要调。"
    const val CLI_DETAIL_SSH_LIMITS = "• 硬限制：没有伪终端，只能密钥认证（密钥不能设口令；密码、口令和未知主机的确认都做不了，未知主机直接拒绝、不挂起）；只能连 IPv4；密钥和 known_hosts 在工具自己的家（files/cli-home/ssh/.ssh），模型用 ssh-keygen 生成密钥、公钥要用户自己去服务器 / GitHub 添加。"
    const val CLI_DETAIL_SSH_RISK = "• 注意：模型能通过 scp / sftp 把工具家里的私钥外传；护栏管文件、管不到网络，远端权限等于那把密钥在服务器上的权限。密码箱里的 SSH 密钥条目做好之前，请用专门的低权限密钥，并在服务器 authorized_keys 里加 restrict / from= 限制。"
    const val CLI_DETAIL_SSH_SWITCH = "• App 里没有内置的 SSH，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_SSH_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    const val CLI_INSTALL_DESC_SSH = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；App 里没有内置的 SSH，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"
    const val CLI_REMOVE_DESC_SSH = "会把外置 SSH 程序、它自己目录里的数据（包括生成的密钥和 known_hosts），以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响，以后要用可以随时在这里重装（重装后要重新生成 / 添加密钥）。"
    const val CLI_REMOVED_NOTICE_SSH = "已删除「{name}」：程序、工具家里的密钥和对应技能都清掉了。工作区里的文件不受影响，以后要用可以随时重装。"

    // ---- 设置 → CLI：外置 OCR / LaTeX（1.7.5）----
    // OCR：Python（外置）卡片下的子项，借外置 Python 3.13 运行；项目依赖 ocr-site 首次运行时离线解压。
    const val CLI_DETAIL_OCR_WHAT = "PP-OCRv6 small 中文 / 英文 OCR（Apache-2.0，不用 OpenCV），版本钉死（rapidocrlite 5.0.0a18 + onnxruntime 1.32.0 + PP-OCRv6 small det/rec + PP-OCRv4 mobile 方向分类）。本地模型、不联网，来源是随工具带的载荷（14 个 wheel + 4 个模型），由你在这里自己下载安装，不随 App 包分发，许可为 Apache-2.0（RapidOCRLite 代码 / PP-OCRv6 small det/rec + PP-OCRv4 mobile 方向分类 / PaddleOCR）+ MIT（onnxruntime）+ 各依赖许可见安装目录 LICENSES/。它借外置 Python 3.13 运行，受窄权限护栏约束：只能读写当前工作区、它自己的家和本项目依赖目录（ocr-site），下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_OCR_CAN_DO = "• 能干什么：识别当前工作区里的 PNG / JPEG / WebP / BMP 等图片里的中文、英文和数字，默认按行输出文本；--json 给出每行的 text、score 和四点坐标 box；默认最长边缩到 1600（不放大），支持 --score 置信度阈值、--max-side、--no-cls 和 --output 写回工作区。"
    const val CLI_DETAIL_OCR_ENTRY = "• 入口只有 ocr 一个：ocr 图片.png、ocr 图片.png --json；模型通过 cli_run 调，交互 shell 里也可直接写 ocr。"
    const val CLI_DETAIL_OCR_LIMITS = "• 用不了这些：不能直接读 PDF（普通 PDF 文字用 read_document、看页用 document_screenshot；要给 OCR 转工作区 PNG 优先在模型 shell 里跑内置 pdftoppm，普通 PDF 不默认走 ImageMagick，ImageMagick 只接 PS / EPS 或已转出页面图的复杂后处理）；不做可搜索 PDF、版面重建、表格结构化，也不保证手写体；不联网下载模型、不自动调内置工具、不提供常驻服务；超过 8000 万像素的图会被拒绝。"
    const val CLI_DETAIL_OCR_PYTHON = "• 要先装好并打开 Python（外置）：它是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行；Python 没装或被关掉时不能装、也不能用，卸载 Python 前要先卸载它。"
    const val CLI_DETAIL_OCR_SWITCH = "• 装好后默认「省着用」（零星图片先让支持读图的模型直接看；要稳定的逐行文字和坐标、或模型读不清时才用 OCR），也可以切到「大活优先」（成批图片、多页扫描件、反复识别直接用 OCR）；两档只管模型先直接看图还是先用 OCR，装的内容不分档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_OCR_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）；首次在项目里运行会离线解压约 167 MB 到项目依赖目录（ocr-site），换项目或清理后会离线重解；卸载 OCR 不删各项目依赖，仍留在「设置 → 项目管理 → 项目依赖」里按项目清理。"
    const val CLI_INSTALL_DESC_OCR = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；它是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行，要先装好并打开 Python（外置）；首次在项目里运行会离线解压约 167 MB 到项目依赖目录；默认「省着用」，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失；卸载不删各项目依赖，仍在「设置 → 项目管理 → 项目依赖」里按项目清理。"
    const val CLI_REMOVE_DESC_OCR = "会把外置 OCR 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。Python（外置）和工作区里的文件不受影响；各项目首次运行时解出的 OCR 依赖（项目依赖 ocr-site）不会被删，仍留在「设置 → 项目管理 → 项目依赖」里按项目清理，以后要用可以随时在这里重装。"
    const val CLI_REMOVED_NOTICE_OCR = "已删除「{name}」：程序和对应技能都清掉了。Python（外置）不受影响，各项目的 OCR 项目依赖（ocr-site）不删，仍在「设置 → 项目管理 → 项目依赖」里按项目清理；以后要用可以随时重装。"
    // LaTeX：Python（外置）卡片下的子项，借外置 Python 3.13 运行；项目依赖 latex-texmf 首次运行时离线解压。
    const val CLI_DETAIL_LATEX_WHAT = "XeLaTeX + ctex + Fandol 中文排版（TeX Live 2020，版本 2020.20210202-3，来自 Debian 11 官方包）。来源是 Debian 官方地址加国内镜像，由你在这里自己下载安装，不随 App 包分发，许可为 TeX Live 汇编许可（LPPL / GPL / OFL 等，逐包见安装目录 LICENSES/）。它借外置 Python 3.13 运行，受窄权限护栏约束：只能读写当前工作区、它自己的家和本项目依赖目录（latex-texmf），下载文件夹、别的项目、引擎和凭据都碰不到。"
    const val CLI_DETAIL_LATEX_CAN_DO = "• 能干什么：把工作区里的 .tex 用 XeLaTeX 两段编译（xelatex -no-pdf → xdvipdfmx）排成文字可选中的 PDF，默认输出到 .zcode/artifacts/latex/；支持中文（ctexart / ctexbook / ctexrep，Fandol 宋 / 黑 / 楷 / 仿宋）、公式和常用宏包。"
    const val CLI_DETAIL_LATEX_ENTRY = "• 入口只有 latex 一个：latex build 报告.tex（build 可省略）、latex which 宏包.sty、latex prepare；输入的 .tex 和插图必须在当前工作区里，输出也只能写工作区。"
    const val CLI_DETAIL_LATEX_LIMITS = "• 用不了这些：没有 tikz / pgf、tcolorbox、enumitem、biblatex、multirow、makecell、siunitx、titlesec、tocloft、xurl、cleveref 这些宏包；没有 pdfLaTeX / LuaLaTeX、bibtex / biber / tlmgr / Perl，不能联网装宏包，也不支持 shell-escape。"
    const val CLI_DETAIL_LATEX_PYTHON = "• 要先装好并打开 Python（外置）：它是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行；Python 没装或被关掉时不能装、也不能用，卸载 Python 前要先卸载它。"
    const val CLI_DETAIL_LATEX_SWITCH = "• App 里没有内置的 LaTeX，所以只有开关、不分「省着用 / 大活优先」两档。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。"
    const val CLI_DETAIL_LATEX_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）；首次在项目里运行会离线解出约 87 MB 到项目依赖目录（latex-texmf），第一次编译还会生成 xelatex.fmt；卸载 LaTeX 不删各项目依赖，仍留在「设置 → 项目管理 → 项目依赖」里按项目清理。"
    const val CLI_INSTALL_DESC_LATEX = "需要联网下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。{advice}装完当场能用，不用重启引擎；它是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行，要先装好并打开 Python（外置）；首次在项目里运行会离线解出约 87 MB 到项目依赖目录；App 里没有内置的 LaTeX，它只有开关、不分两档，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失；卸载不删各项目依赖，仍在「设置 → 项目管理 → 项目依赖」里按项目清理。"
    const val CLI_REMOVE_DESC_LATEX = "会把外置 LaTeX 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。Python（外置）和工作区里的文件不受影响；各项目首次运行时解出的 LaTeX 依赖（项目依赖 latex-texmf）不会被删，仍留在「设置 → 项目管理 → 项目依赖」里按项目清理，以后要用可以随时在这里重装。"
    const val CLI_REMOVED_NOTICE_LATEX = "已删除「{name}」：程序和对应技能都清掉了。Python（外置）不受影响，各项目的 LaTeX 项目依赖（latex-texmf）不删，仍在「设置 → 项目管理 → 项目依赖」里按项目清理；以后要用可以随时重装。"

    // Pandoc（外置）（1.7.7）：独立工具，Debian 13 官方包，只有开关、没有项目依赖；这里保留引擎不可达时的离线默认。
    const val CLI_NAME_PANDOC = "Pandoc（外置）"
    const val CLI_SUMMARY_PANDOC = "Pandoc 3.1.11.1（Debian 13 官方包，通用文档格式转换器）：把工作区里的 Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook 等转成 docx / pptx / html / epub / odt / LaTeX 等常用格式，补内置文档工具做不到的整篇互转和 rst / org / textile / man / docbook 等文本标记格式读写（读不了 doc / ppt / pptx，pptx 只写不读）；不能直接出 PDF——要可选文字的中文 PDF，先用它生成 .tex 再交给 LaTeX（外置）编译。下载约 27 MB、装好约 206 MB。"
    const val CLI_LICENSE_PANDOC = "GPL-2.0-or-later（Pandoc 本体、pandoc-data；模板为 GPL-2.0-or-later / BSD-3-Clause 双许可）+ 各依赖库许可见 LICENSES/"
    const val CLI_MEMORY_ADVICE_PANDOC = "建议 8 GB 内存及以上；长文档建议 12 GB。"
    // Pandoc 详情弹窗的分节文案（中英成对维护；详情分支在 CliLogic.cliToolDetail）。
    const val CLI_DETAIL_PANDOC_WHAT = "Debian 13 官方 Pandoc 3.1.11.1（通用文档格式转换器），独立外置工具（不借 Python / JDK），只有开关、没有档位。"
    const val CLI_DETAIL_PANDOC_CAN_DO = "整篇互转：Markdown / HTML / rst / org / textile / man / docbook 等 → docx / pptx / html / epub / odt / LaTeX；docx / epub / odt 也能反转回 Markdown。"
    const val CLI_DETAIL_PANDOC_LIMITS = "不能直接出 PDF；doc / ppt / pptx 读不了（pptx 只写不读）；没有 xlsx 写出器；不做常驻 serve。"
    const val CLI_DETAIL_PANDOC_PDF = "要可选文字的中文 PDF：用 --template=zcode 出 .tex，再交 LaTeX（外置）编译，最后用内置文档工具回读文字层和看版面。"
    const val CLI_DETAIL_PANDOC_SWITCH = "只有开关，没有档位；版本与附件钉死，没有「更新」或「附件修复」。"
    const val CLI_DETAIL_PANDOC_SIZE = "下载约 {dlMb} MB，装好约占 {instMb} MB（装完自动删掉下载包）。"
    const val CLI_REINSTALL_BUTTON = "重装"
    const val CLI_REINSTALL_CONFIRM_TITLE = "重装「{name}」？"
    const val CLI_REINSTALL_CONFIRM_DESC = "会重新下载并覆盖程序目录与附件（模板、样式、来源清单等），保留当前开关、档位和工具家数据；工作区文件不受影响。"

    // ---- 设置 → 外观：美术风格（时尚涂鸦 / 水彩极简两套；新国风体是独立字体，见 Texts.SETTINGS_UI_FONT_GUOFENG）----
    const val APPEARANCE_ART_STYLE = "美术风格"
    const val APPEARANCE_ART_STYLE_DESCRIPTION = "选择界面和控件的视觉风格；界面字体可在下面单独设置。"
    const val APPEARANCE_ART_STYLE_DOODLE = "时尚涂鸦"
    const val APPEARANCE_ART_STYLE_WATERCOLOR = "水彩极简"
}

/** 设置页文案的英文。 */
object StringsSettingsEn {
    // ---- 设置 → 使用统计：额度卡右上角「剩余 {numbers} {unit}」的单位和模板（UsageStatsLogic.kt 的 remainingText）----

    const val USAGE_QUOTA_UNIT_CREDITS = "credits"
    const val USAGE_QUOTA_UNIT_TOKENS = "tokens"
    const val USAGE_QUOTA_UNIT_CALLS = "calls"
    const val USAGE_QUOTA_REMAINING = "{numbers} {unit} left"

    // ---- 设置 → 通用：更新卡片下面的「问题反馈」（GeneralSection.kt 的 FeedbackCard）----

    const val GENERAL_FEEDBACK_TITLE = "Feedback"
    const val GENERAL_FEEDBACK_DESCRIPTION = "If something goes wrong with the app, you can email the author: ttzz0012@163.com"

    // ---- 设置 → CLI：页头、分组、按钮（CliLogic.kt、CliSection.kt）----

    const val CLI_DELETE = "Delete"
    const val CLI_INTRO_TITLE = "Command-line extensions"
    const val CLI_INTRO_BODY = "Install official Linux command-line tools for the model and the terminal as needed. Installing, toggling, switching how they're used and deleting them are all managed here by you; the model can't install them or delete them on its own."
    // 和中文一样是三段拼起来的：前半句、加粗的那半句、后半句。
    const val CLI_INTRO_NOTE_PREFIX = "Each tool is installed in the app's own directory and can read and write only the current workspace, its own home and this project's dependency folders; it "
    const val CLI_INTRO_NOTE_BOLD = "cannot touch the Downloads folder"
    const val CLI_INTRO_NOTE_SUFFIX = " or other projects and app credentials. Once the switch is off, neither the model nor the terminal can use it, and its instructions disappear from “Skills” (they come back when you turn it on again); the program, sign-in state and installed data are kept. Deleting a tool never touches files in the workspace."
    const val CLI_INSTALLED_HEADER = "Installed"
    const val CLI_LOADING_TEXT = "Loading…"
    const val CLI_EMPTY_INSTALLED_TEXT = "No tools installed yet. Tap an entry below to see what it does and install it here if you need it. Not installing anything doesn't affect the app's existing features."
    const val CLI_BROKEN_WARNING = "The program files are gone (a half-finished install, or they were deleted); only a record is left"
    const val CLI_AVAILABLE_HEADER = "Available"
    const val CLI_AVAILABLE_SUBTITLE_ALL = "Tap a tool below to read about it before installing. Not installing anything doesn't affect the app's existing features."
    const val CLI_AVAILABLE_SUBTITLE_PARTIAL = "Tap an entry below to read about it before installing. Not installing anything doesn't affect the app's existing features."
    const val CLI_ALL_INSTALLED_TEXT = "Every tool in the catalog is installed."
    const val CLI_MODE_SECTION_TITLE = "Usage"
    const val CLI_INSTALLING_TITLE = "Downloading and installing…"
    const val CLI_INSTALLING_BUTTON_TEXT = "Downloading and installing…"
    const val CLI_INSTALLING_HINT = "Large packages may take up to {minutes} minutes to download; the download is deleted automatically once the checksum is verified and the tool is installed."
    const val CLI_MEMORY_ADVICE = "Suited to phones with 12 GB of RAM or more; phones with less memory may struggle (ffmpeg's 4K software encoding is especially memory-hungry)."
    const val CLI_MEMORY_ADVICE_PYTHON = "Suited to phones with 12 GB of RAM or more; phones with less memory may struggle with large spreadsheets or heavy computation."
    const val CLI_MEMORY_ADVICE_JDK = "It uses a fair amount of memory at runtime (heap limit 1024 MB; Gradle peaks at about 1.7 GB on large projects), so a phone with 12 GB of RAM or more is recommended."
    const val CLI_MEMORY_ADVICE_DART = "It normally uses 130–180 MB of RAM at runtime, and more for large programs, so a phone with 12 GB of RAM or more is recommended."
    const val CLI_MEMORY_ADVICE_R = "It normally uses 50–300 MB of RAM at runtime (more when writing large CSV files or fitting large regressions), so a phone with 8 GB of RAM or more is recommended."
    const val CLI_MEMORY_ADVICE_OCTAVE = "It uses about 40 MB of RAM as a baseline at runtime, and the rest depends entirely on how big the matrices are (solving a 2000×2000 system of equations takes over 700 MB), so a phone with 8 GB of RAM or more is recommended."
    // PHP / ImageMagick / C# / SQLLine 的那句和清单里对应条目的 memoryNote 逐字一样；引擎没给 memoryNote 时用它兜底。
    const val CLI_MEMORY_ADVICE_PHP = "Recommended for phones with 8 GB of RAM or more."
    const val CLI_MEMORY_ADVICE_IMAGEMAGICK = "Recommended for phones with 8 GB of RAM or more."
    const val CLI_MEMORY_ADVICE_DOTNET = "Recommended for phones with 12 GB of RAM or more."
    const val CLI_MEMORY_ADVICE_SQLINE = "Recommended for phones with 12 GB of RAM or more."
    const val CLI_INSTALL = "Install"
    const val CLI_CLEAR_LOGIN = "Clear login"
    const val CLI_DELETING = "Deleting…"
    const val CLI_WORKING = "Working…"
    const val CLI_CLEAR_RECORD = "Clear record"
    const val CLI_CLEAR = "Clear"
    // 父工具卡片底下子项的区块小标题，以及父工具装着但关着时的提示（CliSection.kt / CliLogic.kt）；{name} 由 CliLogic 按父工具填。
    const val CLI_SUBOPTION_TITLE = "Optional add-ons for {name}"
    const val CLI_SUBOPTION_NEEDS_PARENT = "Switch on {name} first to use it"

    // ---- 设置 → CLI：已装卡片（元信息行、停用说明、两档）----

    const val CLI_TOTAL_SIZE = "{size} in total"
    const val CLI_CREDENTIALS_SIZE = "Credentials & cache {size}"
    const val CLI_NOT_LOGGED_IN = "Not signed in"
    const val CLI_OWN_DATA_SIZE = "Own data {size}"
    const val CLI_INSTALLED_AT = "Installed {date}"
    const val CLI_DISABLED_HINT_AUTH = "Disabled (neither the model nor the terminal can use it; the program and sign-in state are kept, and its instructions disappear from “Skills” until you turn it back on)"
    const val CLI_DISABLED_HINT_PYTHON = "Disabled (neither the model nor the terminal can use it; the program and project dependencies are kept, and its instructions disappear from “Skills” until you turn it back on)"
    const val CLI_DISABLED_HINT_FFMPEG = "Disabled (neither the model nor the terminal can use it; the program is kept, and its instructions disappear from “Skills” until you turn it back on)"
    const val CLI_DISABLED_HINT_OTHER = "Disabled (neither the model nor the terminal can use it; the program and data are kept, and its instructions disappear from “Skills” until you turn it back on)"
    const val CLI_MODE_LINE = "{name}: {desc}"
    // 中文的标记紧贴在名字后面，英文的标记前面空一格（「As needed (default)」，和 NAS 的两档一个写法）。
    const val CLI_DEFAULT_MODE_MARK = " (default)"
    const val CLI_MODE_NECESSARY_NAME = "As needed"
    const val CLI_MODE_HEAVY_NAME = "Heavy jobs first"
    const val CLI_MODE_DESC_PYTHON_NECESSARY = "Use the built-in Python by default and fall back to the external one only when it can't do the job."
    const val CLI_MODE_DESC_PYTHON_HEAVY = "Installing packages, minutes-long data processing and long scripts go straight to the external one; small jobs still use the built-in one."
    const val CLI_MODE_DESC_FFMPEG_NECESSARY = "Use the built-in media tools by default and fall back to ffmpeg only when they can't do the job."
    const val CLI_MODE_DESC_FFMPEG_HEAVY = "Long videos, batch processing and complex filters go straight to ffmpeg; frame extraction and routine small jobs still use the built-in tools."
    const val CLI_MODE_DESC_JDK_NECESSARY = "Use the project-level JDK 17 (java / javac) by default; the external JDK is only for the full tools it lacks (javap / javadoc / jlink / jmod…) or newer language features."
    const val CLI_MODE_DESC_JDK_HEAVY = "Large projects and anything that needs the full toolset go straight to the external JDK."
    const val CLI_MODE_DESC_IMAGEMAGICK_NECESSARY = "Use the built-in image tools by default and fall back to ImageMagick only when they can't do the job."
    const val CLI_MODE_DESC_IMAGEMAGICK_HEAVY = "Batch work, very large images and multi-step processing go straight to ImageMagick; routine small jobs still use the built-in image tools."
    // SQLLine 和内置 Python 的 sqlite3 重叠：平时省着用内置 python_run，要表结构 / 输出格式 / .sql 脚本再用它。
    const val CLI_MODE_DESC_SQLINE_NECESSARY = "Use the built-in python_run for routine SQLite queries; use SQLLine only when you need to inspect table structures, change the output format or run .sql scripts."
    const val CLI_MODE_DESC_SQLINE_HEAVY = "Batch SQL, large databases and repeated queries go straight to SQLLine; a single simple query can still use the built-in python_run."
    const val CLI_MODE_DESC_OCR_NECESSARY = "For the occasional image, let a vision-capable model look at it directly first; use OCR (external) only when you need stable line-by-line text with coordinates, or the model can't read it clearly."
    const val CLI_MODE_DESC_OCR_HEAVY = "Batch images, multi-page scans and repeated recognition go straight to OCR (external); a single image the model can read clearly can still be read by the model."
    const val CLI_MODE_DESC_NECESSARY = "Use the built-in tools by default and fall back to the external one only when they can't do the job."
    const val CLI_MODE_DESC_HEAVY = "Heavy jobs and batch processing prefer the external one; routine small jobs still use the built-in one."

    // ---- 设置 → CLI：能装的卡片，和引擎没报清单时用的离线默认表（data/CliStore.kt）----

    const val CLI_DOWNLOAD_SIZE = "About {size} MB download"
    const val CLI_INSTALLED_SIZE = "About {size} MB installed"
    const val CLI_NEEDS_LOGIN = "Sign-in required"
    const val CLI_NO_LOGIN = "No sign-in needed"
    const val CLI_TAP_FOR_DETAILS = "Tap for details"
    // 名字里带「外置」的照引擎英文表里的叫法（engine/i18n/en-US.mjs 的 catalog.*.displayName）：写「(external)」。
    const val CLI_NAME_PYTHON = "Python (external)"
    const val CLI_NAME_JDK = "JDK (external)"
    const val CLI_NAME_DART = "Dart (external)"
    // R 的中文叫「R工程（外置）」，英文按其它外置工具的惯例写「R Projects (external)」。
    const val CLI_NAME_R = "R Projects (external)"
    // Octave 在界面上叫「科学计算（外置）」，英文写「Scientific Computing (external)」。
    const val CLI_NAME_OCTAVE = "Scientific Computing (external)"
    // PHP 的英文名照引擎英文表里的 catalog.php.displayName。
    const val CLI_NAME_PHP = "PHP (external)"
    // ImageMagick 和 C# 的英文名照引擎英文表里的 catalog.imagemagick.displayName / catalog.dotnet.displayName。
    const val CLI_NAME_IMAGEMAGICK = "ImageMagick (external)"
    const val CLI_NAME_DOTNET = "C# (external)"
    // SQLLine 的英文名照引擎英文表里的 catalog.sqlline.displayName。
    const val CLI_NAME_SQLINE = "SQLLine (external)"
    // ffmpeg / curl 也是外置工具，英文同样带「(external)」。
    const val CLI_NAME_FFMPEG = "ffmpeg (external)"
    const val CLI_NAME_CURL = "curl (external)"
    const val CLI_NAME_OCR = "OCR (external)"
    const val CLI_NAME_LATEX = "LaTeX (external)"
    const val CLI_SUMMARY_LIBTV = "LibTV command line: work with canvases, generate images and videos, and download the results."
    const val CLI_SUMMARY_PYTHON = "A standalone command-line Python 3.13 with pip; install third-party packages per project."
    const val CLI_SUMMARY_FFMPEG = "A professional audio/video command-line tool: lossless trimming, MP3, GIF, soft subtitles, 4K and batch processing."
    const val CLI_SUMMARY_RUST = "The official Rust toolchain (rustc / cargo / standard library): write, build and run Rust projects."
    const val CLI_SUMMARY_CURL = "A complete command-line HTTP / HTTPS client: uploads, resumable downloads, cookies and response headers."
    const val CLI_SUMMARY_OCR = "PP-OCRv6 small Chinese / English OCR (Apache-2.0, no OpenCV): recognize images in the workspace and return text or JSON with coordinates. It runs on external Python 3.13, so install and switch on Python (external) first. About 93 MB to download; the first run in a project unpacks about 167 MB offline into the project dependency directory."
    const val CLI_SUMMARY_LATEX = "XeLaTeX + ctex + Fandol Chinese typesetting (TeX Live 2020): compile .tex files in the workspace into PDFs with selectable text, with formulas and common packages. It runs on external Python 3.13, so install and switch on Python (external) first. About 122 MB to download and about 141 MB installed; the first run in a project unpacks about 87 MB offline."
    const val CLI_LICENSE_OCR = "Apache-2.0 (RapidOCRLite code / PP-OCRv6 small det/rec + PP-OCRv4 mobile direction classification / PaddleOCR) + MIT (onnxruntime) + dependency licenses in LICENSES/"
    const val CLI_LICENSE_LATEX = "TeX Live collection licenses (LPPL / GPL / OFL and others, per package in LICENSES/)"
    const val CLI_MEMORY_ADVICE_OCR = "Recommended for phones with 8 GB of RAM or more; split large images or batches, with the longest side limited to 1600."
    const val CLI_MEMORY_ADVICE_LATEX = "Recommended for phones with 8 GB of RAM or more; do not run OCR or other heavy jobs in parallel with large document builds."
    const val CLI_SUMMARY_JDK = "Full OpenJDK 21 LTS (Temurin) that coexists with the project-level JDK 17 without taking over java / javac: the complete toolset including javap / javadoc / jlink / jmod / jshell."
    const val CLI_SUMMARY_DART = "Official Dart SDK 3.13.7: write, build, and run Dart programs (dart run / compile / pub / analyze / test); the executables you build can run directly in the current workspace."
    const val CLI_SUMMARY_R = "R 4.5.1 (CRAN's official Debian 11 package): statistical computing, data processing, modeling, and plotting (png / svg / pdf); comes with base and 15 recommended packages; newer versions of packages cannot be installed (no compiler)."
    const val CLI_SUMMARY_OCTAVE = "GNU Octave 6.2.0 (open source, not MATLAB; largely MATLAB-compatible syntax): matrices, linear systems, FFT, fitting and other numerical computing; it computes only and does not plot — save the results as CSV and plot them with Python."
    const val CLI_SUMMARY_PHP = "PHP 8.4 (official Debian 13 package, CLI php): run PHP scripts, use SQLite, process images (gd), make HTTPS requests, and manage dependencies with Composer; no fpm / apache / pear / mysqli, and mail(), System V IPC and FFI are unavailable. About 35 MB download, about 111 MB installed."
    const val CLI_SUMMARY_IMAGEMAGICK = "ImageMagick 7.1.1 (official Debian 13 package, with Ghostscript): fills gaps in built-in image tools — TIFF / PSD / camera RAW / SVG, transparency, compositing, animation frames, batch edits, filters and text layout — plus PS / EPS (via Ghostscript) and complex post-processing of PDF page images; ordinary PDFs go to document_screenshot / built-in pdftoppm first. About 52 MB download, about 147 MB installed."
    const val CLI_SUMMARY_DOTNET = "Official Microsoft .NET 10 SDK (long-term support): create, build, run, test and publish C# projects, ASP.NET Core included; downloads come only from Microsoft's own servers. About 237 MB download, about 689 MB installed."
    // SQLLine 的英文简介和引擎英文表里的 catalog.sqlline.description 逐字一样；许可兜底是引擎没报 license 时详情页副标题用的那一串。
    const val CLI_SUMMARY_SQLINE = "SQLLine 1.12.0: a command-line SQL console over JDBC with three JDBC drivers built in — SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15). It opens .sqlite / .db files in the workspace directly, can connect to MySQL / PostgreSQL, and is a more capable alternative to the built-in SQLite. It runs on the external JDK's java, so install and switch on JDK (external) first. About 19 MB to download and about 20 MB installed."
    const val CLI_LICENSE_SQLINE = "BSD-3-Clause (SQLLine, JLine) + Apache-2.0 (sqlite-jdbc, jansi, JNA) + GPL-2.0 with FOSS License Exception (mysql-connector-j) + BSD-2-Clause (postgresql)"
    const val CLI_VERSION_SUFFIX = " (v{version})"

    // ---- 设置 → CLI：工具详情页（CliLogic.cliToolDetail）----

    const val CLI_OFFICIAL_LINUX = "Official Linux build"
    const val CLI_DETAIL_WHAT = "What it is"
    const val CLI_DETAIL_WHAT_CAN_DO = "What it can do"
    const val CLI_DETAIL_LOGIN = "Sign-in"
    const val CLI_DETAIL_SIZE = "Disk space"
    const val CLI_DETAIL_HOW_TO_USE = "How to use it"
    const val CLI_DETAIL_PYTHON_DIFF = "How it differs from the built-in Python"
    // Python 的详情页比别的工具多两节（占多大地方与依赖管理、哪些装不了），这是它们的标题，正文在下面。
    const val CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING = "Disk space and dependency management"
    const val CLI_DETAIL_MEMORY = "Recommended device memory"
    const val CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING = "What can't be installed"
    const val CLI_DETAIL_FFMPEG_DIFF = "How it differs from the built-in media tools"
    const val CLI_DETAIL_JDK_DIFF = "How it relates to the project-level JDK 17"
    // 「要不要登录」那一节的正文：不用登录的工具和「清单里有、没写专门介绍」的工具都用这两条。
    const val CLI_DETAIL_NO_LOGIN = "No sign-in needed. It works as soon as it's installed, with no engine restart."
    const val CLI_DETAIL_LOGIN_REQUIRED = "Sign-in required. Login credentials are stored in the tool's own separate directory, where the model can't read them."
    // libtv
    const val CLI_DETAIL_LIBTV_WHAT = "LibTV's official Linux command-line tool, installed in the app's own directory and run behind guard rails."
    const val CLI_DETAIL_LIBTV_CAN_DO = "Lets the model drive LibTV straight from the conversation: browse workspaces and canvases, create nodes to generate images or videos, check progress, and download the results to the current workspace."
    const val CLI_DETAIL_LIBTV_LOGIN = "Sign-in required. After installing, ask the model in the conversation to run the login command (browser authorization or an SMS code) and complete the sign-in yourself. Login credentials are stored in the tool's own separate directory, where the model can't read them; you can sign out at any time by tapping “Clear login” here, without deleting the program."
    const val CLI_DETAIL_LIBTV_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards); it only adds a small amount of cache over time."
    const val CLI_DETAIL_LIBTV_HOW = "It works as soon as it's installed, with no engine restart. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again). After that, just ask the model to operate LibTV in the conversation."
    // 外置 Python
    const val CLI_DETAIL_PYTHON_WHAT = "A complete official Linux build of CPython 3.13, installed in the app's extension tools directory and confined by narrow guard rails (it can only touch the current workspace, its own home and this project's dependency folders, never the Downloads folder)."
    const val CLI_DETAIL_PYTHON_BUILTIN = "• Built-in Python (always there): ships with the app, and the model runs it with python_run. It starts extremely fast and comes with numpy, pandas, openpyxl, Pillow and four pip-free package bundles preinstalled, but it has no pip and can't start subprocesses."
    const val CLI_DETAIL_PYTHON_EXTERNAL = "• External Python (this one): a complete command-line Python with pip, able to install pure-Python packages beyond the built-in list and compatible prebuilt wheels, and to run directly in the terminal and in shell pipelines."
    const val CLI_DETAIL_PYTHON_COEXIST = "• Once installed the two coexist, defaulting to “As needed” (built-in by default, external only when the built-in can't do the job); you can switch to “Heavy jobs first”. A note on how work is split between them is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_PYTHON_SIZE = "About {dlMb} MB to download and about {instMb} MB for the installation itself (the download is deleted automatically afterwards, and no pip download cache is kept). Third-party packages you install per project from now on are all listed under “Settings → Project Management → Dependencies”, where you can see their size and clean them up in one tap along with node_modules, Go and JDK; deleting the external Python doesn't delete the packages already installed in each project."
    const val CLI_DETAIL_PYTHON_LIMITS = "Packages that need to compile C / Rust source on the spot, or that depend on desktop graphical windows (such as tkinter / PyQt) or a GPU, can be neither installed nor run on a phone."
    // ffmpeg
    const val CLI_DETAIL_FFMPEG_WHAT = "A standalone command-line audio/video tool (source: the official FFmpeg-Builds month-end stable build, GPL-3.0; only the ffmpeg program is installed, without ffprobe / ffplay), confined by narrow guard rails and unable to touch the Downloads folder."
    const val CLI_DETAIL_FFMPEG_BUILTIN = "• 15 built-in media tools (always there): they use the phone's system hardware codecs, so routine 1080p trimming, transcoding and burned-in subtitles are power-efficient and don't overheat, and you can view extracted frames directly; the limits are H.264 MP4 output only, a 1080p cap by default, no MP3 / GIF output, and no lossless trimming or soft subtitle tracks."
    const val CLI_DETAIL_FFMPEG_EXTERNAL = "• External ffmpeg (this one): fills in lossless trimming and remuxing (-c copy), MP3 / GIF / MKV / WebM / H.265, soft subtitle tracks, 4K and streaming of very large files, pitch-preserving speed changes, advanced filters such as picture-in-picture / watermark removal, and batch processing from the command line."
    const val CLI_DETAIL_FFMPEG_NOTE = "• Note: on a phone ffmpeg can only do software encoding on the CPU, so re-encoding uses more power than the built-in tools and 4K software encoding is very memory-hungry (it can exceed 1 GB). Once installed it defaults to “As needed” (built-in by default, ffmpeg only when that can't do the job); you can switch to “Heavy jobs first”. A usage and division-of-labour note is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_FFMPEG_SIZE = "Downloads the full official package, about {dlMb} MB, but extracts and installs only the ffmpeg program, about {instMb} MB once installed (the download and temporary files are deleted automatically afterwards)."
    // 外置 JDK
    const val CLI_DETAIL_JDK_WHAT = "The full OpenJDK 21 LTS (official Temurin / Adoptium build) with the complete toolset: javap / javadoc / jlink / jmod / jshell and more. It comes from the official site plus the Tsinghua mirror, downloaded and installed by you here rather than shipped with the app, and is licensed under GPL-2.0-with-classpath-exception. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_JDK_PROJECT = "• Project-level JDK 17 (always there): a trimmed build downloaded automatically the first time each project needs it. It keeps handling the java / javac / Gradle / zc build entry points, and its behavior doesn't change at all."
    const val CLI_DETAIL_JDK_EXTERNAL = "• External JDK (this one): coexists with the project-level JDK 17 and doesn't take over names like java / javac. The main entry point jdk is used directly as java (jdk -version, jdk Hello.java); the full toolset uses prefixed entry points: jdk-javac / jdk-jar / jdk-javap / jdk-javadoc / jdk-jmod / jdk-jlink / jdk-keytool / jdk-jshell."
    const val CLI_DETAIL_JDK_COEXIST = "• Once installed it defaults to “As needed” (the project-level JDK 17 by default; the external JDK only supplies the full tools it lacks and newer language features); you can switch to “Heavy jobs first”. A note on how work is split between them is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_JDK_SQLINE = "• After installing it, you can add SQLLine (external) underneath it: an optional command-line SQL console (JDBC) that runs on it; not installing it doesn't affect the JDK itself."
    const val CLI_DETAIL_JDK_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 Dart（1.6.9）
    const val CLI_DETAIL_DART_WHAT = "The official Dart SDK 3.13.7, with a single entry point, dart; subcommands are written as dart run / compile / pub / analyze / test and so on. The version is pinned at 3.13.7 rather than following new releases: from 3.14 on, Dart needs a newer glibc than the 2.31 bundled with the app, and won't load on the phone. It comes from the official site plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under BSD-3-Clause. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_DART_CAN_DO = "• Use it to write, build and run Dart programs: dart run runs scripts, dart analyze does static checks, dart test runs tests, and dart pub manages dependencies (through a mirror in China by default, with nothing to configure)."
    const val CLI_DETAIL_DART_EXE = "• dart compile exe builds a program into an executable that runs directly from the current workspace; it has narrower permissions than the installed tool itself (it can't reach the tool's own home)."
    const val CLI_DETAIL_DART_SWITCH = "• There's no built-in Dart in the app and it doesn't overlap with any built-in tool, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_DART_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 R（1.7.0）
    const val CLI_DETAIL_R_WHAT = "R 4.5.1, from the official Debian 11 package published by CRAN. It comes from the official site plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under GPL. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_R_CAN_DO = "• Use it for statistical computing, data processing, modeling and plotting: charts are saved as png / svg / pdf files, and Chinese titles in charts display correctly (two Chinese fonts are installed along with R; use cairo_pdf() for a PDF with Chinese); there is no display server on the phone, no graphical window can be opened, so plots always go to files."
    const val CLI_DETAIL_R_ENTRY = "• There is a single entry point, r. To run a script, write r --slave --no-echo -f script.R; there is also an r-script entry point that stands for exactly this (it works like the official Rscript)."
    const val CLI_DETAIL_R_LIMITS = "• Newer packages can't be installed: there is no compiler on the phone and the preinstalled library is read-only, so what's available is the base package and the 15 recommended packages that come with R."
    const val CLI_DETAIL_R_SWITCH = "• There's no built-in R in the app, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_R_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 GNU Octave（1.7.0，界面叫「科学计算」）
    const val CLI_DETAIL_OCTAVE_WHAT = "GNU Octave 6.2.0, from the official Debian 11 package. It's open-source software, not MATLAB; its syntax is largely MATLAB-compatible, so most .m scripts run unchanged. It comes from the official archive plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under GPL-3. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_OCTAVE_CAN_DO = "• Use it for numerical computing: matrix operations, linear systems, eigenvalues, FFT, interpolation and fitting, ordinary differential equations (ode45 / ode15s), linear and integer programming (glpk), convex hulls and triangulation (convhull / delaunay / voronoi)."
    const val CLI_DETAIL_OCTAVE_NO_PLOT = "• It computes only and does not plot: plotting commands such as plot produce no figure on this phone. For a chart, save the results as CSV with csvwrite and plot them with the app's built-in Python (matplotlib). Chinese file names and Chinese output work correctly."
    const val CLI_DETAIL_OCTAVE_ENTRY = "• There is a single entry point, octave (it's the command-line octave-cli, with no graphical interface). To run a snippet, write octave --eval \"…\"; to run a script, write octave script.m."
    const val CLI_DETAIL_OCTAVE_LIMITS = "• What doesn't work: Octave packages (statistics / signal / optim and the like) can't be installed; Octave 6.2 has no linprog of its own, so use glpk for linear programming; the audio I/O and the GUI toolkit modules aren't included; there is no Simulink and no MATLAB toolboxes."
    const val CLI_DETAIL_OCTAVE_SWITCH = "• There's no built-in Octave in the app, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_OCTAVE_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 PHP（1.7.x）
    const val CLI_DETAIL_PHP_WHAT = "PHP 8.4.29, from the official Debian 13 package (command-line php only, no web server). It comes from the official Debian archive plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under PHP-3.01. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_PHP_CAN_DO = "• Use it to run PHP scripts, use SQLite, process images and make HTTPS requests: it comes with 29 extensions (curl, gd, intl, mbstring, the xml family, sqlite3 / pdo_sqlite, zip, bcmath, bz2, opcache, readline and more), and HTTPS certificate verification works. Composer isn't bundled: to use it, download the official composer.phar into the current workspace and run php composer.phar."
    const val CLI_DETAIL_PHP_ENTRY = "• There is a single entry point, php. To run a script, write php script.php (arguments can follow); to run a snippet, write php -r \"…\". There are no other entry points such as php-fpm, apache or phpdbg."
    const val CLI_DETAIL_PHP_LIMITS = "• What doesn't work: there's no fpm / apache / pear / mysqli, no compiler and no way to install extensions, and it can't connect to MySQL / PostgreSQL; mail() (there is no sendmail on Android), the System V IPC extensions and FFI are unavailable."
    const val CLI_DETAIL_PHP_SWITCH = "• There's no built-in PHP in the app, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_PHP_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 ImageMagick（1.7.x）
    const val CLI_DETAIL_IMAGEMAGICK_WHAT = "ImageMagick 7.1.1, from the official Debian 13 package (111 packages), with Ghostscript 10.05 and two Chinese fonts (WenQuanYi Micro Hei and Zen Hei). It comes from the official Debian archive plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under the ImageMagick License (Apache-2.0-like), with dependency licenses in LICENSES/ in the install directory. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_IMAGEMAGICK_CAN_DO = "• Fills gaps in built-in image tools: formats such as TIFF / PSD / ICO / camera RAW and SVG-to-PNG, transparency, compositing, animation frames, batch processing (mogrify), montages (montage), fine-grained filters and text layout; prefer built-in image_convert / image_edit for single-image format conversion, compression or watermarks."
    const val CLI_DETAIL_IMAGEMAGICK_ENTRY = "• Entry points: in the interactive shell the main function is imagemagick (subcommand after the function name, e.g. imagemagick convert in.png out.jpg or imagemagick identify a.png), plus 8 same-named shell wrapper functions convert / identify / mogrify / composite / montage / compare / conjure / stream (conjure relies on MSL and is disabled by the security policy). In cli_run, the main entry uses name=imagemagick without program (args may carry the convert subcommand), while mapped entries use program=convert (or identify, etc.) without repeating the subcommand in args."
    const val CLI_DETAIL_IMAGEMAGICK_LIMITS = "• PDF / PS routing and hardening: ordinary PDFs do not go to ImageMagick / Ghostscript first — view pages with document_screenshot, text/page counts with read_document, pdftotext or pdfinfo, and prefer built-in pdftoppm for workspace PNG/JPEG/PPM files; external ImageMagick is only for PS / EPS rasterization (via the bundled Ghostscript) or complex post-processing of PDF page images already rasterized. The security policy disables MSL (so conjure can't be used), network fetches (HTTPS and the like), pipes and @ files."
    const val CLI_DETAIL_IMAGEMAGICK_SWITCH = "• Once installed the two coexist, defaulting to “As needed” (use the built-in image tools when they can do the job, and ImageMagick only when they can't); you can switch to “Heavy jobs first” (batch work, very large images and multi-step processing go straight to it). The two modes only decide whether the model uses the built-in tools or ImageMagick first — the installed files are the same either way. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_IMAGEMAGICK_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 C# / .NET SDK（1.7.x）
    const val CLI_DETAIL_DOTNET_WHAT = "Microsoft's official .NET 10 SDK (long-term support, supported until November 2028), with ASP.NET Core and complete language and time-zone data (ICU). It comes only from Microsoft's own servers (there is no mirror in China), downloaded and installed by you here rather than shipped with the app, and is licensed under MIT (.NET SDK); OpenSSL and ICU licenses are in LICENSES/ in the install directory. It's confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_DOTNET_CAN_DO = "• Use it to create, build, run, test and publish C# projects: dotnet new creates a project, dotnet build compiles, dotnet run runs it, dotnet test runs tests and dotnet publish publishes; ASP.NET Core and complete language and time-zone data (ICU) are included."
    const val CLI_DETAIL_DOTNET_COMPILE = "• It compiles: the programs it builds can run directly in the current workspace (like JDK / Rust / Dart)."
    const val CLI_DETAIL_DOTNET_NUGET = "• NuGet package sources are configured at install time (official plus Huawei Cloud), so there's nothing to set up by hand."
    const val CLI_DETAIL_DOTNET_ENTRY = "• There is a single entry point, dotnet; subcommands are written as dotnet <subcommand>."
    const val CLI_DETAIL_DOTNET_LIMITS = "• Downloads come only from Microsoft's own servers, with no mirror in China, so a slow network makes the download take a while."
    const val CLI_DETAIL_DOTNET_SWITCH = "• There's no built-in .NET in the app, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_DOTNET_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 外置 SQLLine（1.7.4）：JDK（外置）卡片底下的可选子项，借 JDK 的 java 运行；有两档（和内置 Python 的 sqlite3 重叠）。
    const val CLI_DETAIL_SQLINE_WHAT = "SQLLine 1.12.0, the official all-dependencies jar (bundling JLine, jansi and JNA): a command-line SQL console over JDBC; Apache Hive's Beeline was forked from it. It comes from Maven Central plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under BSD-3-Clause (SQLLine, JLine) + Apache-2.0 (sqlite-jdbc, jansi, JNA) + GPL-2.0 with FOSS License Exception (mysql-connector-j) + BSD-2-Clause (postgresql). Three pure-Java JDBC drivers are bundled: SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15). It runs on the external JDK's java and is confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_SQLINE_CAN_DO = "• What it can do: inspect table structures (!tables / !columns), run SQL in batches, switch output formats (table / csv / tsv / json and more), and run .sql scripts; it reads and writes SQLite files (.sqlite / .db) in the workspace directly, the same kind of file as the built-in Python's sqlite3; it can also connect to MySQL / PostgreSQL over JDBC (URL, username and password supplied by the user)."
    const val CLI_DETAIL_SQLINE_HOW = "• How to use it: the model calls it through cli_run, and it only runs non-interactively (use -e to run and exit); there is no interactive terminal."
    const val CLI_DETAIL_SQLINE_ENTRY = "• There is a single entry point, sqlline."
    const val CLI_DETAIL_SQLINE_LIMITS = "• What doesn't work: there is no CSV import (use the built-in Python to import data); SQLite database files must be inside the current workspace; MySQL / PostgreSQL can only be reached over the network with a URL, username and password supplied by the user (there is no database server on the phone)."
    const val CLI_DETAIL_SQLINE_JDK = "• JDK (external) must be installed and switched on first: it runs on the JDK's java; it can't run when the JDK isn't installed or is switched off, and you have to delete it before deleting the JDK."
    const val CLI_DETAIL_SQLINE_SWITCH = "• Once installed the two coexist, defaulting to “As needed” (use the built-in python_run for routine SQLite queries; use SQLLine only when you need to inspect table structures, change the output format or run .sql scripts); you can switch to “Heavy jobs first” (batch SQL, large databases and repeated queries go straight to SQLLine). The two modes only decide whether the model uses the built-in tool or SQLLine first — the installed files are the same either way. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_SQLINE_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    const val CLI_DETAIL_DOWNLOAD = "About {dlMb} MB download"
    const val CLI_DETAIL_INSTALLED_SIZE = "About {instMb} MB installed"
    const val CLI_DETAIL_SIZE_LINE = "{parts} (the download is deleted automatically afterwards)."
    const val CLI_LIST_COMMA = ", "

    // ---- 设置 → CLI：确认框 ----

    const val CLI_INSTALL_TITLE = "Install “{name}”?"
    const val CLI_INSTALL_DESC_LIBTV = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). It works as soon as it's installed, with no engine restart; a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted; before the first use you need to sign in to your LibTV account yourself."
    const val CLI_INSTALL_DESC_PYTHON = "Downloads about {dlMb} MB over the network and takes about {instMb} MB for the installation itself (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it defaults to “As needed”, and a note on how work is split is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_FFMPEG = "Downloads about {dlMb} MB over the network and installs only the ffmpeg program (about {instMb} MB; the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it defaults to “As needed”, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_JDK = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it coexists with the project-level JDK 17 without taking over names like java / javac, and defaults to “As needed”. A note on how work is split is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_DART = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; there's no built-in Dart in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_R = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; there's no built-in R in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_OCTAVE = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; there's no built-in Octave in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_PHP = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; there's no built-in PHP in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_IMAGEMAGICK = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it defaults to “As needed” (use the built-in image tools when they can do the job, and ImageMagick when they can't), and you can switch to “Heavy jobs first”; a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_DOTNET = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} Downloads come only from Microsoft's own servers, with no mirror in China, so it can take a while on a slow network. It works as soon as it's installed, with no engine restart; there's no built-in .NET in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_DESC_SQLINE = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it runs on the external JDK's java, so JDK (external) must be installed and switched on first; it defaults to “As needed”, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_INSTALL_SIZE_DEFAULT = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards)."
    // 有内存建议时用这一条：句号后空一格再接 {advice}，避免和后面的 memoryNote 粘成「afterwards).Recommended」。
    const val CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice}"
    // 中文是直接接在前一句后面的（内存建议可能没有，所以不并进上一条）；英文句子之间要空一格，空格写在这一条开头。
    const val CLI_INSTALL_TAIL_DEFAULT = " It works as soon as it's installed, with no engine restart; a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_REMOVE_TITLE = "Delete “{name}”?"
    const val CLI_REMOVE_DESC_LIBTV = "This deletes its program, login credentials and cache, together with its instructions in “Skills”; to use it again you'll have to reinstall and sign in again here. Files in the workspace are not affected."
    const val CLI_REMOVE_DESC_PYTHON = "This deletes the external Python program, the data in its own directory, and its usage guide in “Skills”. The app's built-in Python and files in the workspace are not affected; third-party packages previously installed in each project stay under “Project Management → Dependencies”, to be cleaned up separately as needed."
    const val CLI_REMOVE_DESC_FFMPEG = "This deletes the ffmpeg program, the data in its own directory, and its instructions in “Skills”. The app's 15 built-in media tools and files in the workspace are not affected."
    const val CLI_REMOVE_DESC_JDK = "This deletes the external JDK program, the data in its own directory, and its division-of-labour note in “Skills”. The project-level JDK 17 is unaffected and java / javac / Gradle / zc build carry on as before; files in the workspace are not affected either, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_DART = "This deletes the external Dart SDK program, the data in its own directory (including the package cache downloaded by dart pub), and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_R = "This deletes the external R program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_OCTAVE = "This deletes the external Octave program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_PHP = "This deletes the external PHP program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_IMAGEMAGICK = "This deletes the external ImageMagick program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_DOTNET = "This deletes the external C# (.NET SDK) program, the data in its own directory (including the NuGet configuration), and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_SQLINE = "This deletes the external SQLLine program, the data in its own directory, and its instructions in “Skills”. JDK (external) and files in the workspace are not affected, and you can reinstall here any time you need it."
    const val CLI_REMOVE_DESC_OTHER = "This deletes the “{name}” program, the data in its own directory, and its instructions in “Skills”. Files in the workspace are not affected."
    const val CLI_CLEAR_RECORD_TITLE = "Clear the record for “{name}”?"
    const val CLI_CLEAR_RECORD_DESC = "The program files are already gone; this only clears the stale record along with any leftover cache and skill. Files in the workspace are not affected."
    const val CLI_CLEAR_LOGIN_TITLE = "Clear the login credentials for “{name}”?"
    const val CLI_CLEAR_LOGIN_DESC = "This signs out and clears the cache it keeps. The program stays, so there's no need to reinstall, but you'll have to sign in again next time. Files in the workspace are not affected."

    // ---- 设置 → CLI：安装进度横幅 ----

    const val CLI_PROGRESS_DOWNLOAD = "Downloading “{name}”: {received} / {total} ({percent}%)"
    const val CLI_PROGRESS_DOWNLOADED = "Downloading “{name}”: {received} downloaded"
    const val CLI_PROGRESS_CONNECTING = "Connecting to download “{name}”…"
    const val CLI_PROGRESS_VERIFY = "Verifying the checksum for “{name}”…"
    const val CLI_PROGRESS_UNPACK = "Extracting “{name}”…"
    const val CLI_PROGRESS_SWAP = "Installing “{name}” and setting up its skill…"
    const val CLI_PROGRESS_DONE = "“{name}” is installed"
    const val CLI_PROGRESS_GENERIC = "Downloading and installing “{name}”…"
    // 和引擎英文表里的 cli.anotherInstalling 是同一句（那边名字用直引号，这边跟界面其它地方一样用弯引号）。
    const val CLI_BUSY_CONFLICT = "“{name}” is being installed. Wait for it to finish; only one install can run at a time."

    // ---- 设置 → CLI：装完 / 删完 / 换档之后的就地提示（data/CliStore.kt）----

    const val CLI_INSTALLED_NOTICE_AUTH = "“{name}”{version} is installed, and its skill is now available. You can use it right away; for the first use, ask the model to start the sign-in for you."
    const val CLI_INSTALLED_NOTICE_MODES = "“{name}”{version} is installed, and its skill is now available. It defaults to “As needed” and can be used right away."
    const val CLI_INSTALLED_NOTICE = "“{name}”{version} is installed, and its skill is now available. You can use it right away."
    const val CLI_REMOVED_NOTICE_BROKEN = "Cleared the stale record for “{name}”."
    const val CLI_REMOVED_NOTICE_LIBTV = "Deleted “{name}”: the program, login credentials, cache and its skill are all cleared. You can reinstall it here any time you need it."
    const val CLI_REMOVED_NOTICE_PYTHON = "Deleted “{name}”: the program and its skill are cleared. The built-in Python is unaffected; reinstall it any time you need it later."
    const val CLI_REMOVED_NOTICE_FFMPEG = "Deleted “{name}”: the program and its skill are cleared. The built-in media tools are unaffected; reinstall it any time you need it later."
    const val CLI_REMOVED_NOTICE_JDK = "Deleted “{name}”: the program and its skill are cleared. The project-level JDK 17 is unaffected; reinstall it any time you need it later."
    const val CLI_REMOVED_NOTICE_SQLINE = "Deleted “{name}”: the program and its skill are cleared. JDK (external) is unaffected; reinstall it any time you need it later."
    const val CLI_REMOVED_NOTICE = "Deleted “{name}”: the program and its skill are cleared. Reinstall it any time you need it later."
    const val CLI_CLEAR_LOGIN_NOTICE = "Cleared the login credentials and cache for “{name}”: the program is still there, so there's no need to reinstall, but you'll have to sign in again next time."
    const val CLI_MODE_CHANGED = "Switched to “{name}”. Tasks already open can see the tool list; new tasks use the new mode automatically."

    // ---- 设置 → CLI：报错条上的话（data/CliStore.kt）----

    const val CLI_SERVICE_UNAVAILABLE = "The CLI service isn't up (the engine has just started, or this build doesn't include it)"
    const val MCP_NOT_READY = "The engine isn't ready, so MCP settings can't be changed yet. Try again shortly."
    const val NAS_MCP_CONFLICT = "A different manual MCP entry named nas already exists. It was not overwritten; rename or remove it first."
    const val NAS_USER_SKILL_KEPT = "A modified or user-created nas skill was left untouched. The App only removes its own copy."
    const val NAS_EDIT_IN_SETTINGS = "Edit the App-paired NAS in NAS Assistance. To edit the MCP entry manually, turn NAS off first or create an entry with a different name."
    const val NAS_REPAIR_FAILED = "The NAS state couldn't be reconciled. Open MCP or Skills, refresh, and try again."
    const val NOTIFICATION_TASK_NOT_FOUND = "The task for this notification couldn't be found. It may have been deleted or hasn't finished syncing yet."
    const val CLI_LOAD_FAILED = "Couldn't load the command-line tool list"
    const val CLI_INSTALL_FAILED_FALLBACK = "Installation failed and the partial files were cleaned up. Check your network connection or free up storage, then try again."
    const val CLI_POLL_FAILED = "Stopped getting install progress. Refresh later to see how the install went."
    const val CLI_REMOVE_FAILED = "Couldn't delete it. Try again later."
    const val CLI_CLEAR_HOME_FAILED = "Couldn't clear it. Try again later."
    const val CLI_SET_ENABLED_FAILED = "Couldn't flip the switch. Try again later."
    const val CLI_SET_MODE_FAILED = "Couldn't switch the usage mode. Try again later."
    const val CLI_ERROR_UNAUTHORIZED = "The CLI admin credential has expired. Restart the engine and try again."
    const val CLI_ERROR_UNSUPPORTED = "The current engine version doesn't support this action."
    const val CLI_ERROR_BAD_STATUS = "The engine isn't responding properly right now (status {code}). Try again later."
    const val CLI_ERROR_CONNECT = "Couldn't reach the engine's CLI service. Try again later."
    const val CLI_ERROR_TIMEOUT = "Timed out waiting for the engine to respond. Try again later."

    // ---- 设置 → 项目管理 → 项目依赖（DependencyCleanup.kt）----

    const val DEP_TITLE = "Dependencies"
    const val DEP_DESCRIPTION = "Packages installed by each project (node_modules) and each project's tool caches (dependencies downloaded by Go and Rust, and their build caches). Archiving or deleting sessions never touches them; once cleared, every session under that project has to install them again the next time it runs (which needs a network connection)."
    const val DEP_SCANNING = "Scanning…"
    const val DEP_LAST_SCAN = "Last scan: {time} ({count} projects)"
    const val DEP_LAST_SCAN_ONE = "Last scan: {time} (1 project)"
    const val DEP_NOT_SCANNED = "Not scanned yet"
    const val DEP_SCAN_BUSY = "Scanning…"
    const val DEP_RESCAN = "Rescan"
    const val DEP_NO_PROJECTS = "No projects yet."
    const val DEP_NONE = "No dependencies"
    const val DEP_SIZE_DEPS = "Dependencies {size}"
    const val DEP_SIZE_CACHES = "Tool caches {size}"
    const val DEP_CLEAN_UP = "Clean up"
    const val DEP_ORPHANS_TITLE = "Caches that belong to no project"
    const val DEP_CACHE = "Cache"
    const val DEP_STRAY_NAME = "Created outside any project"
    const val DEP_ORPHAN_NOTE = "Project folder no longer exists"
    const val DEP_STRAY_NOTE = "Left behind by scripts calling tools directly"
    const val DEP_PART_DEPS = "Dependencies (node_modules, {size})"
    const val DEP_PART_CACHES = "Tool caches and project-level dependencies (downloaded Python packages, JDK / Kotlin / Gradle, build caches, {size})"
    const val DEP_AND = " and "
    const val DEP_CONFIRM_TITLE = "Clean up this project's dependencies?"
    const val DEP_CONFIRM_BODY = "“{name}”: {parts} will be deleted. Every session under this project will have to install dependencies again the next time it runs, which needs a network connection. Session history and project files are not affected."
    const val DEP_CLEANED_PROJECT = "Cleaned up “{name}”, freeing {size}."
    const val DEP_NOTHING_PROJECT = "There's nothing to clean up in this project."
    const val DEP_ORPHAN_CONFIRM_TITLE = "Clear this project's caches?"
    const val DEP_ORPHAN_CONFIRM_BODY = "The project folder {path} no longer exists, so this cache ({size}) isn't used by anything. Clearing it doesn't affect any project."
    const val DEP_CLEANED = "Cleared, freeing {size}."
    const val DEP_NOTHING = "There's nothing to clean up here."
    const val DEP_PARTIAL = "Partially cleaned ({size} freed): some items could not be removed. You can try again later."
    const val DEP_STRAY_CONFIRM_TITLE = "Clear these caches?"
    const val DEP_STRAY_CONFIRM_BODY = "These caches ({size}) were created by calling tools directly outside any project; clearing them only means they're downloaded and rebuilt next time. No project is affected."

    // ---- 设置 → 权限 → 无线调试（PermissionsSection.kt、engine/AdbwSetup.kt、engine/AdbwKeyVault.kt）----

    const val ADBW_CODE_PLACEHOLDER = "Leave empty = connect only"
    const val ADBW_MODEL_UNKNOWN = "Model not recognized yet"
    const val ADBW_PAIR_FAILED = "Pairing failed. Reopen the pairing window on the other device and try again."
    const val ADBW_PAIR_CONNECTED_MODEL = "Connected to {model}. The model can now control it from the conversation."
    const val ADBW_PAIR_CONNECTED = "Connected to that device. The model can now control it from the conversation."
    const val ADBW_PAIR_OK_NOT_CONNECTED = "Pairing succeeded, but it isn't connected yet."
    const val ADBW_PAIR_OK_NOT_CONNECTED_HINT = "\nLater, ask the model to connect once; or check that “Wireless debugging” is on, on that device, and that it's on the same Wi-Fi as this phone."
    const val ADBW_NO_REPLY = "The engine didn't answer (HTTP {code})"
    const val ADBW_BAD_REPLY = "The engine's reply can't be understood"
    const val ADBW_NOT_UP = "The engine's wireless debugging interface isn't up"
    const val ADBW_STATUS_FAILED = "Couldn't read the status"
    const val ADBW_FORGOTTEN = "That device has been forgotten. It still remembers this phone; you can remove it under its Developer options → Wireless debugging."
    const val ADBW_FORGET_FAILED = "It wasn't forgotten. Try again."
    // 「Pair device with pairing code」「Wireless debugging」是对方设备上安卓自己的页面，照安卓英文版的叫法（同 Texts.ADBW_PAIR_DESC）。
    const val ADBW_BAD_ADDRESS = "“IP address and port” must be written like 192.168.1.5:37215. When pairing, use the one shown in the other device's “Pair device with pairing code” window; when only connecting after it's already paired, use the one on the main “Wireless debugging” screen."
    const val ADBW_BAD_CODE = "The pairing code is 6 digits, shown in that device's pairing window; leave it empty if it's already paired."
    const val ADBW_VAULT_FAILED = "The system keystore couldn't complete this operation ({error})"

    // ---- 其它设置页上零散的几处 ----

    const val PLAN_QUOTA_REMAINING_TOTAL = "Remaining {remaining} / Total {total}"
    const val SCOPE_PROJECT_LABEL = "{name} ({dir})"
    const val WORKFLOW_ERROR_DETAIL = ": {detail}"
    const val WORKFLOW_RUN_PROJECT = "Project: {name}"

    // ---- 数据层回给界面的话（data/）----

    const val SERVER_NOT_CONNECTED = "Not connected to the server yet"
    const val SERVER_ZCODE_NOT_CONNECTED = "涂鸦打工人 isn't connected yet"
    const val ACCOUNT_NO_AUTHORIZE_URL = "The server didn't return an authorization URL"
    const val APP_RESTART_FAILED = "Restart failed. Check the task's status and try again"
    const val APP_SESSION_NOT_READY = "This task's connection isn't ready yet (waited {seconds} s). Send it again in a moment; if it keeps happening, reopen this task once."
    const val APP_ACTION_FAILED = "Action failed"
    const val APP_ADD_PROJECT_FAILED = "Couldn't add the project"
    const val APP_SESSION_GONE = "This task's background process was reclaimed, and reconnecting to it didn't succeed. Reopen this task once, then send it again."
    const val COMMAND_SEND_FAILED = "Couldn't send the command"
    const val COMMAND_NO_ACK = "The server didn't acknowledge this command within {seconds} s. It may already have taken effect: check the conversation for it first, and only send it again if it isn't there."
    const val TOPIC_SUBSCRIBE_FAILED = "Subscription failed"
    const val TOPIC_NO_SUBSCRIPTION_ID = "The server didn't return a subscription ID"
    const val UPLOAD_TOO_LARGE = "The attachment exceeds {limit} MB (actual size {size} MB)"
    const val UPLOAD_NO_REF = "The server didn't return an attachment reference"
    const val UPLOAD_BAD_PROGRESS = "The server returned an unexpected upload progress"
    const val UPLOAD_NO_PROGRESS = "The server didn't return upload progress"
    const val NAS_ADDRESS_SCHEME = "The address must start with http:// or https://"
    const val NAS_ADDRESS_INVALID = "This address can't be understood. Write it like 192.168.1.5 or http://192.168.1.5:8787"
    const val NAS_ADDRESS_NOT_LAN = "Only LAN NAS addresses can be connected to (for example 192.168.1.5); public addresses aren't supported"
    const val NAS_PACKAGE_EMPTY = "The downloaded package is empty"
    const val PLUGIN_UI_NO_PAGE = "The plugin returned no page ({uri})"
    const val PLUGIN_UI_NOT_PAGE = "What the plugin returned isn't a web page ({type})"
    const val PLUGIN_UI_NO_MIME_TYPE = "no type"
    const val PLUGIN_UI_NO_HTML_TEXT = "The plugin didn't return the page as text"
    const val PLUGIN_UI_TOO_LARGE = "The plugin's page exceeds 16 MiB"
    const val PROJECT_TREE_NO_RESULT = "no result"
    const val UPDATE_CHECK_HTTP = "Update check failed: the server returned HTTP {code}"
    const val UPDATE_CHECK_EMPTY = "Update check failed: the server returned empty content"
    const val UPDATE_CHECK_BAD_MANIFEST = "Update check failed: the server didn't return a valid manifest"
    const val UPDATE_VERSION_FALLBACK = "New version"
    const val UPDATE_DOWNLOAD_HTTP = "Download failed: the server returned HTTP {code}"
    const val UPDATE_DOWNLOAD_EMPTY = "Download failed: the server returned no content"
    const val UPDATE_DOWNLOAD_INCOMPLETE = "The download is incomplete ({read} / {total} bytes). Try again"
    const val UPDATE_CHECKSUM_FAILED = "The downloaded file failed verification (its SHA-256 doesn't match the manifest) and was deleted; try again"
    const val UPDATE_SAVE_FAILED = "The download finished but couldn't be saved as {name}"
    const val UPDATE_NETWORK_ERROR = "Network unreachable: {message}"
    const val UPDATE_INSTALLING = "Preparing installation…"
    const val UPDATE_WAITING_CONFIRMATION = "Install request sent. Tap \"Install\" in the system dialog."
    const val UPDATE_APK_MISSING_RETRY = "The cached APK is no longer on disk. Download it again, then install."
    const val RPC_CONNECT_FAILED = "Couldn't connect to the server"
    const val RPC_HANDSHAKE_TIMEOUT = "The server didn't finish the handshake within {seconds} s"
    const val RPC_HELLO_NO_OBJECT = "helloConversationV4 returned no object"
    const val APP_DOC_REFUSE_RELATIVE = "Not a relative path inside the workspace"
    const val APP_DOC_REFUSE_NOT_WORKSPACE = "Not one of the app's own workspaces"
    const val APP_DOC_REFUSE_WORKSPACE_DIR = "Couldn't read the workspace directory"
    const val APP_DOC_REFUSE_OUTSIDE_DIR = "Not under the workspaces directory"
    const val APP_DOC_REFUSE_ROOT = "The workspace root can't be deleted"
    const val APP_DOC_REFUSE_CONFIG = "Project config (.zcode) is protected"
    const val APP_DOC_REFUSE_GIT = "Version history (.git) is protected"
    const val APP_DOC_REFUSE_DEPENDENCY = "Clean up dependencies in “Project Management”"
    const val APP_DOC_REFUSE_BUSY = "A task is running in this workspace"
    const val APP_DOC_REFUSE_TARGET_DIR = "Couldn't read the target's location"
    const val APP_DOC_REFUSE_TARGET_OUTSIDE = "The target is outside the workspace"
    const val APP_DOC_REFUSE_GONE = "The file is already gone"
    const val APP_DOC_FAIL_DELETE_LINK = "Couldn't delete the link {name}"
    const val APP_DOC_FAIL_READ = "Couldn't read {name}"
    const val APP_DOC_FAIL_OUTSIDE = "{name} is outside the workspace"
    const val APP_DOC_FAIL_DELETE = "Couldn't delete {name}"

    // ---- 装自己编出来的 App（build/ApkInstaller.kt、build/InstallResultReceiver.kt）----

    // 涂鸦打工人 是 App 的名字，不翻（同 res/values-en/strings.xml）。
    const val APK_INSTALL_NO_PERMISSION = "涂鸦打工人 hasn't been given the “Install unknown apps” permission"
    const val APK_INSTALL_NOT_FOUND = "Couldn't find {path}"
    const val APK_INSTALLED = "Installed {name}"
    const val APK_DEFAULT_APP_NAME = "app"
    const val APK_INSTALL_CANCELLED = "The user cancelled the installation"
    const val APK_INSTALL_NO_REASON = "The system gave no reason (status code {code})"
    const val APK_NOT_INSTALLED = "Not installed: {reason}"

    // ---- 通知（notify/LoginNotifier.kt）----

    const val NOTICE_CHANNEL_LOGIN = "Sign-in & tasks"
    const val NOTICE_SIGNED_IN_TITLE = "Signed in"
    const val NOTICE_SIGNED_IN_TEXT = "Tap to go back to 涂鸦打工人"

    // ---- 引擎起停的失败原因（engine/EngineController.kt）----

    const val ENGINE_EXITED_DURING_STARTUP = "The engine exited while starting (code {code})"
    const val ENGINE_START_TIMEOUT = "The engine did not start in time"
    const val ENGINE_EXITED = "The engine exited (code {code})"
    const val ENGINE_PROCESS_ENDED = "The engine process has ended"
    const val ENGINE_FAILED_REASON = "Engine failed to start: {reason}"
    const val ENGINE_FGS_REFUSED = "The system refused the foreground service; engine installation did not start"
    const val ENGINE_INSTALL_ERROR = "Failed to install engine components: {reason}"

    // ---- 设置 → 密码箱 ----

    const val VAULT_TITLE = "Vault"
    const val VAULT_WARNING = "The vault offers limited protection. Don’t put important passwords in it."
    const val VAULT_WARNING_WEAK = "A 6-digit password has only one million combinations."
    const val VAULT_WARNING_DEVICE = "The vault can only be opened on this phone. If you forget the password, change phones, or uninstall and reinstall the app, what’s inside can’t be recovered."
    const val VAULT_ENABLE_TITLE = "Enable vault"
    const val VAULT_ENABLE_DESC = "You’ll enter a 6-digit password twice. Only you remember it; the app doesn’t store it."
    const val VAULT_ENABLED = "Vault is on"
    const val VAULT_LOCKED_DESC = "Enter your 6-digit password to view and manage entries."
    const val VAULT_UNLOCK = "Unlock"
    const val VAULT_LOCK = "Lock"
    const val VAULT_UNLOCKED = "Unlocked"
    const val VAULT_ADD = "Add"
    const val VAULT_EMPTY = "No entries yet."
    const val VAULT_ENTER_PIN_TITLE = "Enter vault password"
    const val VAULT_ENTER_PIN_DESC = "Enter your 6-digit password."
    const val VAULT_SETUP_TITLE = "Set vault password"
    const val VAULT_SETUP_FIRST = "Enter a 6-digit password."
    const val VAULT_SETUP_SECOND = "Enter it again."
    const val VAULT_SETUP_MISMATCH = "The two entries didn’t match. Try again."
    const val VAULT_WRONG_PIN = "Wrong password. Try again."
    const val VAULT_LOCKED_OUT = "Too many wrong attempts. Try again in {seconds} seconds."
    const val VAULT_DEVICE_KEY_MISSING = "The device key on this phone is missing, so the vault can’t be opened. The vault file was not changed."
    const val VAULT_DEVICE_KEY_FAILED = "The device key doesn’t match, so the vault can’t be opened (different phone or reset?). The vault file was not changed."
    const val VAULT_CORRUPT = "The vault file can’t be opened: it may have been tampered with or damaged."
    const val VAULT_IO_FAILED = "Reading or writing the vault failed. Try again."
    const val VAULT_CREATED = "Vault enabled."
    const val VAULT_CREATE_FAILED = "Couldn’t enable the vault. Try again."
    const val VAULT_DELETE_CONFIRM_TITLE = "Delete “{name}”?"
    const val VAULT_DELETE_CONFIRM_DESC = "This can’t be undone."
    const val VAULT_DELETED = "Deleted."
    const val VAULT_COPIED = "Copied."
    const val VAULT_SHOW = "Show"
    const val VAULT_HIDE = "Hide"
    const val VAULT_COPY = "Copy"
    const val VAULT_EDIT = "Edit"
    const val VAULT_DELETE = "Delete"
    const val VAULT_ADD_TITLE = "Add entry"
    const val VAULT_EDIT_TITLE = "Edit entry"
    const val VAULT_FIELD_NAME = "Name"
    const val VAULT_FIELD_KIND = "Category"
    const val VAULT_FIELD_USERNAME = "Username"
    const val VAULT_FIELD_URL = "URL"
    const val VAULT_FIELD_NOTES = "Notes"
    const val VAULT_FIELD_SECRET = "Password"
    const val VAULT_NAME_PLACEHOLDER = "e.g. NAS login"
    const val VAULT_KIND_PLACEHOLDER = "e.g. password"
    const val VAULT_FIELD_REQUIRED = "Name and password can’t be empty."
    const val VAULT_LIMIT_NAME = "The name can be at most 64 characters."
    const val VAULT_LIMIT_FIELD = "Category, username, URL and notes can each be at most 256 characters."
    const val VAULT_LIMIT_SECRET = "The password can be at most 4096 characters."
    const val VAULT_LIMIT_ENTRIES = "The vault can hold at most 500 entries."
    const val VAULT_SAVED = "Saved."
    const val VAULT_SAVE_FAILED = "Couldn’t save. Try again."
    const val VAULT_DELETE_FAILED = "Couldn’t delete. Try again."
    const val VAULT_LOAD_FAILED = "Couldn’t read the vault. Try again."
    const val VAULT_PROMPT_SAVE = "The model wants to save “{name}”. Enter your vault password."
    const val VAULT_PROMPT_LIST = "The model wants to see the entries in the vault. Enter your vault password."
    const val VAULT_PROMPT_DELETE = "The model wants to delete “{name}”. Enter your vault password."
    const val VAULT_PROMPT_PRIVACY = "The password is entered only in the app and is never sent to the model."
    const val VAULT_PIN_BACKSPACE = "Delete one digit"
    const val VAULT_PIN_ENTERED = "{count} digits entered"

    // ---- 设置 → CLI：外置 SSH（1.7.4；图标 DoodleIcon.ToolSsh、随行技能 cli-ssh、清单字段 passwd）----
    const val CLI_NAME_SSH = "SSH (external)"
    const val CLI_SUMMARY_SSH = "OpenSSH 10.0p2 client (official Debian 13 package): ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent — run commands on remote hosts, transfer files, set up port forwarding, and let git use SSH; key-based authentication only, no interactive terminal, IPv4 only. About 5 MB to download and about 15 MB installed."
    const val CLI_LICENSE_SSH = "OpenSSH license (BSD-style) + dependency licenses in LICENSES/"
    const val CLI_MEMORY_ADVICE_SSH = "The client uses little memory (64 MB reserved before launch); recommended for phones with 8 GB of RAM or more."
    const val CLI_DETAIL_SSH_WHAT = "OpenSSH 10.0p2 from Debian 13's official packages (18 packages, using the second glibc 2.41 runtime). Sources are the official Debian archive plus mirrors in China, downloaded and installed by you here rather than shipped with the app, licensed under the OpenSSH license (BSD-style) with dependency licenses in LICENSES/. It is confined by narrow guard rails: it can read and write only the current workspace and its own home, and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_SSH_CAN_DO = "• What it can do: ssh runs commands on a remote host; scp / sftp transfer files; -L / -R / -D set up port forwarding; once installed and switched on, the engine presets GIT_SSH_COMMAND / GIT_SSH_VARIANT=ssh so git also works with git@… / ssh:// URLs."
    const val CLI_DETAIL_SSH_ENTRY = "• Entries: the main entry is ssh, plus six more — scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent; ssh-copy-id is a script and cannot run through the launcher, so don't call it."
    const val CLI_DETAIL_SSH_LIMITS = "• Hard limits: there is no pseudo-terminal, so only key authentication works (keys can't have a passphrase; passwords, passphrases and unknown-host confirmation are impossible, and unknown hosts are rejected immediately without hanging); IPv4 only; keys and known_hosts live in the tool's own home (files/cli-home/ssh/.ssh); the model generates keys with ssh-keygen and the user adds the public key to the server / GitHub."
    const val CLI_DETAIL_SSH_RISK = "• Caution: the model can send the private key in the tool's home out via scp / sftp; the guard rails govern files, not the network, and remote permissions equal what that key may do on the server. Until the vault's SSH key entries are ready, use a dedicated low-privilege key and add restrict / from= restrictions in the server's authorized_keys."
    const val CLI_DETAIL_SSH_SWITCH = "• The app has no built-in SSH, so this is an on/off switch only, with no “As needed / Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_SSH_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    const val CLI_INSTALL_DESC_SSH = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; the app has no built-in SSH, so it only has an on/off switch with no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted."
    const val CLI_REMOVE_DESC_SSH = "This deletes the external SSH program, the data in its own directory (including generated keys and known_hosts), and its instructions in “Skills”. Files in the workspace are not affected, and you can reinstall here any time you need it (you will need to generate / add keys again after reinstalling)."
    const val CLI_REMOVED_NOTICE_SSH = "Deleted “{name}”: the program, the keys in the tool's home and its skill are all cleared. Files in the workspace are not affected; reinstall it any time you need it later."

    // ---- 设置 → CLI：外置 OCR / LaTeX（1.7.5）----
    // OCR: a sub-item under the Python (external) card, running on external Python 3.13; the ocr-site project dependency is unpacked offline on first run.
    const val CLI_DETAIL_OCR_WHAT = "PP-OCRv6 small Chinese / English OCR (Apache-2.0, no OpenCV), pinned to rapidocrlite 5.0.0a18 + onnxruntime 1.32.0 + PP-OCRv6 small det/rec and a PP-OCRv4 mobile direction classifier. Local models, no network; it comes from the payload bundled with the tool (14 wheels + 4 models), downloaded and installed by you here rather than shipped with the app, and is licensed under Apache-2.0 (RapidOCRLite code / PP-OCRv6 small det/rec + PP-OCRv4 mobile direction classification / PaddleOCR) + MIT (onnxruntime) + dependency licenses in LICENSES/ in the install directory. It runs on external Python 3.13 and is confined by narrow guard rails: it can read and write only the current workspace, its own home and this project's dependency directory (ocr-site), and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_OCR_CAN_DO = "• What it can do: recognize Chinese, English and digits in PNG / JPEG / WebP / BMP images in the current workspace, printing line-by-line text by default; --json returns each line's text, score and four-point box; the longest side is scaled to 1600 by default (never enlarged), and --score, --max-side, --no-cls and --output (writing back into the workspace) are supported."
    const val CLI_DETAIL_OCR_ENTRY = "• There is a single entry point, ocr: ocr image.png, ocr image.png --json; the model calls it through cli_run, and you can also type ocr directly in the interactive shell."
    const val CLI_DETAIL_OCR_LIMITS = "• What doesn't work: it can't read PDFs directly (for ordinary PDFs, read text with read_document or view pages with document_screenshot; to make workspace PNGs for OCR, prefer built-in pdftoppm in the model's shell — ordinary PDFs don't default to ImageMagick, which is only for PS / EPS or complex post-processing of rasterized pages); it doesn't produce searchable PDFs, layout reconstruction or structured tables, and doesn't guarantee handwriting; it never downloads models over the network, never calls built-in tools by itself and provides no resident service; images over 80 million pixels are rejected."
    const val CLI_DETAIL_OCR_PYTHON = "• Python (external) must be installed and switched on first: it is a sub-item under the Python (external) card and runs on external Python 3.13; when Python isn't installed or is switched off it can't be installed or used, and you have to delete it before deleting Python."
    const val CLI_DETAIL_OCR_SWITCH = "• Once installed it defaults to “As needed” (let a vision-capable model look at the occasional image directly first; use OCR only when you need stable line-by-line text with coordinates, or the model can't read it clearly); you can switch to “Heavy jobs first” (batch images, multi-page scans and repeated recognition go straight to OCR). The two modes only decide whether the model looks at images directly first or uses OCR first — the installed files are the same either way. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_OCR_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards); the first run in a project unpacks about 167 MB offline into the project dependency directory (ocr-site), and switching projects or cleaning it unpacks it offline again; deleting OCR doesn't delete each project's dependencies, which stay under “Settings → Project Management → Dependencies” to be cleaned up per project."
    const val CLI_INSTALL_DESC_OCR = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it is a sub-item under the Python (external) card and runs on external Python 3.13, so Python (external) must be installed and switched on first; the first run in a project unpacks about 167 MB offline into the project dependency directory; it defaults to “As needed”, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted; deleting it doesn't delete each project's dependencies, which stay under “Settings → Project Management → Dependencies” to be cleaned up per project."
    const val CLI_REMOVE_DESC_OCR = "This deletes the external OCR program, the data in its own directory, and its instructions in “Skills”. Python (external) and files in the workspace are not affected; the OCR dependency unpacked in each project on first run (the ocr-site project dependency) is not deleted and stays under “Settings → Project Management → Dependencies” to be cleaned up per project, and you can reinstall here any time you need it."
    const val CLI_REMOVED_NOTICE_OCR = "Deleted “{name}”: the program and its skill are cleared. Python (external) is unaffected, and each project's OCR project dependency (ocr-site) is kept and stays under “Settings → Project Management → Dependencies” to be cleaned up per project; reinstall it any time you need it later."
    // LaTeX: a sub-item under the Python (external) card, running on external Python 3.13; the latex-texmf project dependency is unpacked offline on first run.
    const val CLI_DETAIL_LATEX_WHAT = "XeLaTeX + ctex + Fandol Chinese typesetting (TeX Live 2020, version 2020.20210202-3, from official Debian 11 packages). It comes from the official Debian archive plus mirrors in China, downloaded and installed by you here rather than shipped with the app, and is licensed under the TeX Live collection licenses (LPPL / GPL / OFL and others, per package in LICENSES/ in the install directory). It runs on external Python 3.13 and is confined by narrow guard rails: it can read and write only the current workspace, its own home and this project's dependency directory (latex-texmf), and can't touch the Downloads folder, other projects, the engine or credentials."
    const val CLI_DETAIL_LATEX_CAN_DO = "• What it can do: compile .tex files in the workspace with XeLaTeX in two passes (xelatex -no-pdf → xdvipdfmx) into PDFs with selectable text, written to .zcode/artifacts/latex/ by default; it supports Chinese (ctexart / ctexbook / ctexrep, Fandol Song / Hei / Kai / FangSong), formulas and common packages."
    const val CLI_DETAIL_LATEX_ENTRY = "• There is a single entry point, latex: latex build report.tex (build is optional), latex which package.sty, latex prepare; the input .tex and figures must be in the current workspace, and output can only go inside the workspace."
    const val CLI_DETAIL_LATEX_LIMITS = "• What doesn't work: tikz / pgf, tcolorbox, enumitem, biblatex, multirow, makecell, siunitx, titlesec, tocloft, xurl and cleveref are not included; there is no pdfLaTeX / LuaLaTeX, bibtex / biber / tlmgr or Perl, no way to install packages over the network, and no shell-escape support."
    const val CLI_DETAIL_LATEX_PYTHON = "• Python (external) must be installed and switched on first: it is a sub-item under the Python (external) card and runs on external Python 3.13; when Python isn't installed or is switched off it can't be installed or used, and you have to delete it before deleting Python."
    const val CLI_DETAIL_LATEX_SWITCH = "• There's no built-in LaTeX in the app, so it just has a switch and no “As needed” / “Heavy jobs first” modes. A set of instructions is added to “Skills” automatically and disappears when the switch is turned off or the tool is deleted (it comes back when you turn the switch on again)."
    const val CLI_DETAIL_LATEX_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards); the first run in a project unpacks about 87 MB offline into the project dependency directory (latex-texmf), and the first compile also generates xelatex.fmt; deleting LaTeX doesn't delete each project's dependencies, which stay under “Settings → Project Management → Dependencies” to be cleaned up per project."
    const val CLI_INSTALL_DESC_LATEX = "Downloads about {dlMb} MB over the network and takes about {instMb} MB once installed (the download is deleted automatically afterwards). {advice} It works as soon as it's installed, with no engine restart; it is a sub-item under the Python (external) card and runs on external Python 3.13, so Python (external) must be installed and switched on first; the first run in a project unpacks about 87 MB offline into the project dependency directory; there's no built-in LaTeX in the app, so it just has a switch and no modes, and a set of instructions is added to “Skills” and disappears when the switch is turned off or the tool is deleted; deleting it doesn't delete each project's dependencies, which stay under “Settings → Project Management → Dependencies” to be cleaned up per project."
    const val CLI_REMOVE_DESC_LATEX = "This deletes the external LaTeX program, the data in its own directory, and its instructions in “Skills”. Python (external) and files in the workspace are not affected; the LaTeX dependency unpacked in each project on first run (the latex-texmf project dependency) is not deleted and stays under “Settings → Project Management → Dependencies” to be cleaned up per project, and you can reinstall here any time you need it."
    const val CLI_REMOVED_NOTICE_LATEX = "Deleted “{name}”: the program and its skill are cleared. Python (external) is unaffected, and each project's LaTeX project dependency (latex-texmf) is kept and stays under “Settings → Project Management → Dependencies” to be cleaned up per project; reinstall it any time you need it later."

    // Pandoc (external) (1.7.7): a standalone tool from the official Debian 13 package, switch only, no project dependency.
    const val CLI_NAME_PANDOC = "Pandoc (external)"
    const val CLI_SUMMARY_PANDOC = "Pandoc 3.1.11.1 (official Debian 13 package, a universal document converter): converts Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook and other files in the workspace into docx / pptx / html / epub / odt / LaTeX and other common formats, covering whole-document conversion and reading/writing text markup formats such as rst / org / textile / man / docbook that the built-in document tools do not handle (it cannot read doc, ppt or pptx; pptx is write-only). It cannot produce PDFs directly: for a Chinese PDF with selectable text, first generate .tex with it and then compile with LaTeX (external). About 27 MB to download and about 206 MB installed."
    const val CLI_LICENSE_PANDOC = "GPL-2.0-or-later (Pandoc and pandoc-data; templates dual-licensed GPL-2.0-or-later / BSD-3-Clause) + dependency licenses in LICENSES/"
    const val CLI_MEMORY_ADVICE_PANDOC = "Recommended for phones with 8 GB of RAM or more; 12 GB or more for long documents."
    // Pandoc detail dialog sections (kept in sync with the Chinese table; branch in CliLogic.cliToolDetail).
    const val CLI_DETAIL_PANDOC_WHAT = "Pandoc 3.1.11.1 from the official Debian 13 package (a universal document converter), a standalone external tool (no Python or JDK required), with a switch only and no modes."
    const val CLI_DETAIL_PANDOC_CAN_DO = "Whole-document conversion: Markdown / HTML / rst / org / textile / man / docbook and more to docx / pptx / html / epub / odt / LaTeX; docx / epub / odt can also be converted back to Markdown."
    const val CLI_DETAIL_PANDOC_LIMITS = "It cannot produce PDFs directly, cannot read doc / ppt / pptx (pptx is write-only), has no xlsx writer, and does not run as a persistent service."
    const val CLI_DETAIL_PANDOC_PDF = "For a Chinese PDF with selectable text: generate .tex with --template=zcode, compile it with LaTeX (external), then verify the text layer and layout with the built-in document tools."
    const val CLI_DETAIL_PANDOC_SWITCH = "Switch only, no modes. The version and attachments are pinned; there is no update or attachment-repair concept."
    const val CLI_DETAIL_PANDOC_SIZE = "About {dlMb} MB to download and about {instMb} MB once installed (the download is deleted automatically afterwards)."
    const val CLI_REINSTALL_BUTTON = "Reinstall"
    const val CLI_REINSTALL_CONFIRM_TITLE = "Reinstall “{name}”?"
    const val CLI_REINSTALL_CONFIRM_DESC = "Redownloads and replaces the program directory and support files (templates, styles, source list), keeping the current switch, mode, and tool home data. Workspace files are not affected."

    // ---- 设置 → 外观：美术风格（1.7.7 定为时尚涂鸦 / 水彩极简两套；内部键和资源前缀另见 UiPrefs.ArtStyle）----
    const val APPEARANCE_ART_STYLE = "Art style"
    const val APPEARANCE_ART_STYLE_DESCRIPTION = "Choose the visual style of the interface and controls; the UI font can be set separately below."
    const val APPEARANCE_ART_STYLE_DOODLE = "Doodle Chic"
    const val APPEARANCE_ART_STYLE_WATERCOLOR = "Watercolor Minimal"
}

/** 设置页文案入口：调用点一律从这里取，切语言不用改调用点。 */
object StringsSettings {
    // ---- 设置 → 使用统计：额度卡右上角「剩余 {numbers} {unit}」的单位和模板（UsageStatsLogic.kt 的 remainingText）----

    val USAGE_QUOTA_UNIT_CREDITS get() = uiText(StringsSettingsTable.USAGE_QUOTA_UNIT_CREDITS, StringsSettingsEn.USAGE_QUOTA_UNIT_CREDITS)
    val USAGE_QUOTA_UNIT_TOKENS get() = uiText(StringsSettingsTable.USAGE_QUOTA_UNIT_TOKENS, StringsSettingsEn.USAGE_QUOTA_UNIT_TOKENS)
    val USAGE_QUOTA_UNIT_CALLS get() = uiText(StringsSettingsTable.USAGE_QUOTA_UNIT_CALLS, StringsSettingsEn.USAGE_QUOTA_UNIT_CALLS)
    val USAGE_QUOTA_REMAINING get() = uiText(StringsSettingsTable.USAGE_QUOTA_REMAINING, StringsSettingsEn.USAGE_QUOTA_REMAINING)

    // ---- 设置 → 通用：更新卡片下面的「问题反馈」----

    val GENERAL_FEEDBACK_TITLE get() = uiText(StringsSettingsTable.GENERAL_FEEDBACK_TITLE, StringsSettingsEn.GENERAL_FEEDBACK_TITLE)
    val GENERAL_FEEDBACK_DESCRIPTION get() = uiText(StringsSettingsTable.GENERAL_FEEDBACK_DESCRIPTION, StringsSettingsEn.GENERAL_FEEDBACK_DESCRIPTION)

    // ---- 设置 → CLI：页头、分组、按钮（CliLogic.kt、CliSection.kt）----

    val CLI_DELETE get() = uiText(StringsSettingsTable.CLI_DELETE, StringsSettingsEn.CLI_DELETE)
    val CLI_INTRO_TITLE get() = uiText(StringsSettingsTable.CLI_INTRO_TITLE, StringsSettingsEn.CLI_INTRO_TITLE)
    val CLI_INTRO_BODY get() = uiText(StringsSettingsTable.CLI_INTRO_BODY, StringsSettingsEn.CLI_INTRO_BODY)
    val CLI_INTRO_NOTE_PREFIX get() = uiText(StringsSettingsTable.CLI_INTRO_NOTE_PREFIX, StringsSettingsEn.CLI_INTRO_NOTE_PREFIX)
    val CLI_INTRO_NOTE_BOLD get() = uiText(StringsSettingsTable.CLI_INTRO_NOTE_BOLD, StringsSettingsEn.CLI_INTRO_NOTE_BOLD)
    val CLI_INTRO_NOTE_SUFFIX get() = uiText(StringsSettingsTable.CLI_INTRO_NOTE_SUFFIX, StringsSettingsEn.CLI_INTRO_NOTE_SUFFIX)
    val CLI_INSTALLED_HEADER get() = uiText(StringsSettingsTable.CLI_INSTALLED_HEADER, StringsSettingsEn.CLI_INSTALLED_HEADER)
    val CLI_LOADING_TEXT get() = uiText(StringsSettingsTable.CLI_LOADING_TEXT, StringsSettingsEn.CLI_LOADING_TEXT)
    val CLI_EMPTY_INSTALLED_TEXT get() = uiText(StringsSettingsTable.CLI_EMPTY_INSTALLED_TEXT, StringsSettingsEn.CLI_EMPTY_INSTALLED_TEXT)
    val CLI_BROKEN_WARNING get() = uiText(StringsSettingsTable.CLI_BROKEN_WARNING, StringsSettingsEn.CLI_BROKEN_WARNING)
    val CLI_AVAILABLE_HEADER get() = uiText(StringsSettingsTable.CLI_AVAILABLE_HEADER, StringsSettingsEn.CLI_AVAILABLE_HEADER)
    val CLI_AVAILABLE_SUBTITLE_ALL get() = uiText(StringsSettingsTable.CLI_AVAILABLE_SUBTITLE_ALL, StringsSettingsEn.CLI_AVAILABLE_SUBTITLE_ALL)
    val CLI_AVAILABLE_SUBTITLE_PARTIAL get() = uiText(StringsSettingsTable.CLI_AVAILABLE_SUBTITLE_PARTIAL, StringsSettingsEn.CLI_AVAILABLE_SUBTITLE_PARTIAL)
    val CLI_ALL_INSTALLED_TEXT get() = uiText(StringsSettingsTable.CLI_ALL_INSTALLED_TEXT, StringsSettingsEn.CLI_ALL_INSTALLED_TEXT)
    val CLI_MODE_SECTION_TITLE get() = uiText(StringsSettingsTable.CLI_MODE_SECTION_TITLE, StringsSettingsEn.CLI_MODE_SECTION_TITLE)
    val CLI_INSTALLING_TITLE get() = uiText(StringsSettingsTable.CLI_INSTALLING_TITLE, StringsSettingsEn.CLI_INSTALLING_TITLE)
    val CLI_INSTALLING_BUTTON_TEXT get() = uiText(StringsSettingsTable.CLI_INSTALLING_BUTTON_TEXT, StringsSettingsEn.CLI_INSTALLING_BUTTON_TEXT)
    val CLI_INSTALLING_HINT get() = uiText(StringsSettingsTable.CLI_INSTALLING_HINT, StringsSettingsEn.CLI_INSTALLING_HINT)
    val CLI_MEMORY_ADVICE get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE, StringsSettingsEn.CLI_MEMORY_ADVICE)
    val CLI_MEMORY_ADVICE_PYTHON get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_PYTHON, StringsSettingsEn.CLI_MEMORY_ADVICE_PYTHON)
    val CLI_MEMORY_ADVICE_JDK get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_JDK, StringsSettingsEn.CLI_MEMORY_ADVICE_JDK)
    val CLI_MEMORY_ADVICE_DART get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_DART, StringsSettingsEn.CLI_MEMORY_ADVICE_DART)
    val CLI_MEMORY_ADVICE_R get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_R, StringsSettingsEn.CLI_MEMORY_ADVICE_R)
    val CLI_MEMORY_ADVICE_OCTAVE get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_OCTAVE, StringsSettingsEn.CLI_MEMORY_ADVICE_OCTAVE)
    val CLI_MEMORY_ADVICE_PHP get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_PHP, StringsSettingsEn.CLI_MEMORY_ADVICE_PHP)
    val CLI_MEMORY_ADVICE_IMAGEMAGICK get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_IMAGEMAGICK, StringsSettingsEn.CLI_MEMORY_ADVICE_IMAGEMAGICK)
    val CLI_MEMORY_ADVICE_DOTNET get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_DOTNET, StringsSettingsEn.CLI_MEMORY_ADVICE_DOTNET)
    val CLI_MEMORY_ADVICE_SQLINE get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_SQLINE, StringsSettingsEn.CLI_MEMORY_ADVICE_SQLINE)
    val CLI_INSTALL get() = uiText(StringsSettingsTable.CLI_INSTALL, StringsSettingsEn.CLI_INSTALL)
    val CLI_CLEAR_LOGIN get() = uiText(StringsSettingsTable.CLI_CLEAR_LOGIN, StringsSettingsEn.CLI_CLEAR_LOGIN)
    val CLI_DELETING get() = uiText(StringsSettingsTable.CLI_DELETING, StringsSettingsEn.CLI_DELETING)
    val CLI_WORKING get() = uiText(StringsSettingsTable.CLI_WORKING, StringsSettingsEn.CLI_WORKING)
    val CLI_CLEAR_RECORD get() = uiText(StringsSettingsTable.CLI_CLEAR_RECORD, StringsSettingsEn.CLI_CLEAR_RECORD)
    val CLI_CLEAR get() = uiText(StringsSettingsTable.CLI_CLEAR, StringsSettingsEn.CLI_CLEAR)
    val CLI_SUBOPTION_TITLE get() = uiText(StringsSettingsTable.CLI_SUBOPTION_TITLE, StringsSettingsEn.CLI_SUBOPTION_TITLE)
    val CLI_SUBOPTION_NEEDS_PARENT get() = uiText(StringsSettingsTable.CLI_SUBOPTION_NEEDS_PARENT, StringsSettingsEn.CLI_SUBOPTION_NEEDS_PARENT)

    // ---- 设置 → CLI：已装卡片（元信息行、停用说明、两档）----

    val CLI_TOTAL_SIZE get() = uiText(StringsSettingsTable.CLI_TOTAL_SIZE, StringsSettingsEn.CLI_TOTAL_SIZE)
    val CLI_CREDENTIALS_SIZE get() = uiText(StringsSettingsTable.CLI_CREDENTIALS_SIZE, StringsSettingsEn.CLI_CREDENTIALS_SIZE)
    val CLI_NOT_LOGGED_IN get() = uiText(StringsSettingsTable.CLI_NOT_LOGGED_IN, StringsSettingsEn.CLI_NOT_LOGGED_IN)
    val CLI_OWN_DATA_SIZE get() = uiText(StringsSettingsTable.CLI_OWN_DATA_SIZE, StringsSettingsEn.CLI_OWN_DATA_SIZE)
    val CLI_INSTALLED_AT get() = uiText(StringsSettingsTable.CLI_INSTALLED_AT, StringsSettingsEn.CLI_INSTALLED_AT)
    val CLI_DISABLED_HINT_AUTH get() = uiText(StringsSettingsTable.CLI_DISABLED_HINT_AUTH, StringsSettingsEn.CLI_DISABLED_HINT_AUTH)
    val CLI_DISABLED_HINT_PYTHON get() = uiText(StringsSettingsTable.CLI_DISABLED_HINT_PYTHON, StringsSettingsEn.CLI_DISABLED_HINT_PYTHON)
    val CLI_DISABLED_HINT_FFMPEG get() = uiText(StringsSettingsTable.CLI_DISABLED_HINT_FFMPEG, StringsSettingsEn.CLI_DISABLED_HINT_FFMPEG)
    val CLI_DISABLED_HINT_OTHER get() = uiText(StringsSettingsTable.CLI_DISABLED_HINT_OTHER, StringsSettingsEn.CLI_DISABLED_HINT_OTHER)
    val CLI_MODE_LINE get() = uiText(StringsSettingsTable.CLI_MODE_LINE, StringsSettingsEn.CLI_MODE_LINE)
    val CLI_DEFAULT_MODE_MARK get() = uiText(StringsSettingsTable.CLI_DEFAULT_MODE_MARK, StringsSettingsEn.CLI_DEFAULT_MODE_MARK)
    val CLI_MODE_NECESSARY_NAME get() = uiText(StringsSettingsTable.CLI_MODE_NECESSARY_NAME, StringsSettingsEn.CLI_MODE_NECESSARY_NAME)
    val CLI_MODE_HEAVY_NAME get() = uiText(StringsSettingsTable.CLI_MODE_HEAVY_NAME, StringsSettingsEn.CLI_MODE_HEAVY_NAME)
    val CLI_MODE_DESC_PYTHON_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_PYTHON_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_PYTHON_NECESSARY)
    val CLI_MODE_DESC_PYTHON_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_PYTHON_HEAVY, StringsSettingsEn.CLI_MODE_DESC_PYTHON_HEAVY)
    val CLI_MODE_DESC_FFMPEG_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_FFMPEG_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_FFMPEG_NECESSARY)
    val CLI_MODE_DESC_FFMPEG_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_FFMPEG_HEAVY, StringsSettingsEn.CLI_MODE_DESC_FFMPEG_HEAVY)
    val CLI_MODE_DESC_JDK_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_JDK_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_JDK_NECESSARY)
    val CLI_MODE_DESC_JDK_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_JDK_HEAVY, StringsSettingsEn.CLI_MODE_DESC_JDK_HEAVY)
    val CLI_MODE_DESC_IMAGEMAGICK_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_IMAGEMAGICK_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_IMAGEMAGICK_NECESSARY)
    val CLI_MODE_DESC_IMAGEMAGICK_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_IMAGEMAGICK_HEAVY, StringsSettingsEn.CLI_MODE_DESC_IMAGEMAGICK_HEAVY)
    val CLI_MODE_DESC_SQLINE_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_SQLINE_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_SQLINE_NECESSARY)
    val CLI_MODE_DESC_SQLINE_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_SQLINE_HEAVY, StringsSettingsEn.CLI_MODE_DESC_SQLINE_HEAVY)
    val CLI_MODE_DESC_OCR_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_OCR_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_OCR_NECESSARY)
    val CLI_MODE_DESC_OCR_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_OCR_HEAVY, StringsSettingsEn.CLI_MODE_DESC_OCR_HEAVY)
    val CLI_MODE_DESC_NECESSARY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_NECESSARY, StringsSettingsEn.CLI_MODE_DESC_NECESSARY)
    val CLI_MODE_DESC_HEAVY get() = uiText(StringsSettingsTable.CLI_MODE_DESC_HEAVY, StringsSettingsEn.CLI_MODE_DESC_HEAVY)

    // ---- 设置 → CLI：能装的卡片，和引擎没报清单时用的离线默认表（data/CliStore.kt）----

    val CLI_DOWNLOAD_SIZE get() = uiText(StringsSettingsTable.CLI_DOWNLOAD_SIZE, StringsSettingsEn.CLI_DOWNLOAD_SIZE)
    val CLI_INSTALLED_SIZE get() = uiText(StringsSettingsTable.CLI_INSTALLED_SIZE, StringsSettingsEn.CLI_INSTALLED_SIZE)
    val CLI_NEEDS_LOGIN get() = uiText(StringsSettingsTable.CLI_NEEDS_LOGIN, StringsSettingsEn.CLI_NEEDS_LOGIN)
    val CLI_NO_LOGIN get() = uiText(StringsSettingsTable.CLI_NO_LOGIN, StringsSettingsEn.CLI_NO_LOGIN)
    val CLI_TAP_FOR_DETAILS get() = uiText(StringsSettingsTable.CLI_TAP_FOR_DETAILS, StringsSettingsEn.CLI_TAP_FOR_DETAILS)
    val CLI_NAME_PYTHON get() = uiText(StringsSettingsTable.CLI_NAME_PYTHON, StringsSettingsEn.CLI_NAME_PYTHON)
    val CLI_NAME_JDK get() = uiText(StringsSettingsTable.CLI_NAME_JDK, StringsSettingsEn.CLI_NAME_JDK)
    val CLI_NAME_DART get() = uiText(StringsSettingsTable.CLI_NAME_DART, StringsSettingsEn.CLI_NAME_DART)
    val CLI_NAME_R get() = uiText(StringsSettingsTable.CLI_NAME_R, StringsSettingsEn.CLI_NAME_R)
    val CLI_NAME_OCTAVE get() = uiText(StringsSettingsTable.CLI_NAME_OCTAVE, StringsSettingsEn.CLI_NAME_OCTAVE)
    val CLI_NAME_PHP get() = uiText(StringsSettingsTable.CLI_NAME_PHP, StringsSettingsEn.CLI_NAME_PHP)
    val CLI_NAME_IMAGEMAGICK get() = uiText(StringsSettingsTable.CLI_NAME_IMAGEMAGICK, StringsSettingsEn.CLI_NAME_IMAGEMAGICK)
    val CLI_NAME_DOTNET get() = uiText(StringsSettingsTable.CLI_NAME_DOTNET, StringsSettingsEn.CLI_NAME_DOTNET)
    val CLI_NAME_SQLINE get() = uiText(StringsSettingsTable.CLI_NAME_SQLINE, StringsSettingsEn.CLI_NAME_SQLINE)
    val CLI_NAME_FFMPEG get() = uiText(StringsSettingsTable.CLI_NAME_FFMPEG, StringsSettingsEn.CLI_NAME_FFMPEG)
    val CLI_NAME_CURL get() = uiText(StringsSettingsTable.CLI_NAME_CURL, StringsSettingsEn.CLI_NAME_CURL)
    val CLI_NAME_OCR get() = uiText(StringsSettingsTable.CLI_NAME_OCR, StringsSettingsEn.CLI_NAME_OCR)
    val CLI_NAME_LATEX get() = uiText(StringsSettingsTable.CLI_NAME_LATEX, StringsSettingsEn.CLI_NAME_LATEX)
    val CLI_SUMMARY_LIBTV get() = uiText(StringsSettingsTable.CLI_SUMMARY_LIBTV, StringsSettingsEn.CLI_SUMMARY_LIBTV)
    val CLI_SUMMARY_PYTHON get() = uiText(StringsSettingsTable.CLI_SUMMARY_PYTHON, StringsSettingsEn.CLI_SUMMARY_PYTHON)
    val CLI_SUMMARY_FFMPEG get() = uiText(StringsSettingsTable.CLI_SUMMARY_FFMPEG, StringsSettingsEn.CLI_SUMMARY_FFMPEG)
    val CLI_SUMMARY_RUST get() = uiText(StringsSettingsTable.CLI_SUMMARY_RUST, StringsSettingsEn.CLI_SUMMARY_RUST)
    val CLI_SUMMARY_CURL get() = uiText(StringsSettingsTable.CLI_SUMMARY_CURL, StringsSettingsEn.CLI_SUMMARY_CURL)
    val CLI_SUMMARY_OCR get() = uiText(StringsSettingsTable.CLI_SUMMARY_OCR, StringsSettingsEn.CLI_SUMMARY_OCR)
    val CLI_SUMMARY_LATEX get() = uiText(StringsSettingsTable.CLI_SUMMARY_LATEX, StringsSettingsEn.CLI_SUMMARY_LATEX)
    val CLI_LICENSE_OCR get() = uiText(StringsSettingsTable.CLI_LICENSE_OCR, StringsSettingsEn.CLI_LICENSE_OCR)
    val CLI_LICENSE_LATEX get() = uiText(StringsSettingsTable.CLI_LICENSE_LATEX, StringsSettingsEn.CLI_LICENSE_LATEX)
    val CLI_MEMORY_ADVICE_OCR get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_OCR, StringsSettingsEn.CLI_MEMORY_ADVICE_OCR)
    val CLI_MEMORY_ADVICE_LATEX get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_LATEX, StringsSettingsEn.CLI_MEMORY_ADVICE_LATEX)
    val CLI_SUMMARY_JDK get() = uiText(StringsSettingsTable.CLI_SUMMARY_JDK, StringsSettingsEn.CLI_SUMMARY_JDK)
    val CLI_SUMMARY_DART get() = uiText(StringsSettingsTable.CLI_SUMMARY_DART, StringsSettingsEn.CLI_SUMMARY_DART)
    val CLI_SUMMARY_R get() = uiText(StringsSettingsTable.CLI_SUMMARY_R, StringsSettingsEn.CLI_SUMMARY_R)
    val CLI_SUMMARY_OCTAVE get() = uiText(StringsSettingsTable.CLI_SUMMARY_OCTAVE, StringsSettingsEn.CLI_SUMMARY_OCTAVE)
    val CLI_SUMMARY_PHP get() = uiText(StringsSettingsTable.CLI_SUMMARY_PHP, StringsSettingsEn.CLI_SUMMARY_PHP)
    val CLI_SUMMARY_IMAGEMAGICK get() = uiText(StringsSettingsTable.CLI_SUMMARY_IMAGEMAGICK, StringsSettingsEn.CLI_SUMMARY_IMAGEMAGICK)
    val CLI_SUMMARY_DOTNET get() = uiText(StringsSettingsTable.CLI_SUMMARY_DOTNET, StringsSettingsEn.CLI_SUMMARY_DOTNET)
    val CLI_SUMMARY_SQLINE get() = uiText(StringsSettingsTable.CLI_SUMMARY_SQLINE, StringsSettingsEn.CLI_SUMMARY_SQLINE)
    val CLI_LICENSE_SQLINE get() = uiText(StringsSettingsTable.CLI_LICENSE_SQLINE, StringsSettingsEn.CLI_LICENSE_SQLINE)
    val CLI_VERSION_SUFFIX get() = uiText(StringsSettingsTable.CLI_VERSION_SUFFIX, StringsSettingsEn.CLI_VERSION_SUFFIX)

    // ---- 设置 → CLI：工具详情页（CliLogic.cliToolDetail）----

    val CLI_OFFICIAL_LINUX get() = uiText(StringsSettingsTable.CLI_OFFICIAL_LINUX, StringsSettingsEn.CLI_OFFICIAL_LINUX)
    val CLI_DETAIL_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_WHAT, StringsSettingsEn.CLI_DETAIL_WHAT)
    val CLI_DETAIL_WHAT_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_WHAT_CAN_DO, StringsSettingsEn.CLI_DETAIL_WHAT_CAN_DO)
    val CLI_DETAIL_LOGIN get() = uiText(StringsSettingsTable.CLI_DETAIL_LOGIN, StringsSettingsEn.CLI_DETAIL_LOGIN)
    val CLI_DETAIL_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_SIZE, StringsSettingsEn.CLI_DETAIL_SIZE)
    val CLI_DETAIL_HOW_TO_USE get() = uiText(StringsSettingsTable.CLI_DETAIL_HOW_TO_USE, StringsSettingsEn.CLI_DETAIL_HOW_TO_USE)
    val CLI_DETAIL_PYTHON_DIFF get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_DIFF, StringsSettingsEn.CLI_DETAIL_PYTHON_DIFF)
    val CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING, StringsSettingsEn.CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING)
    val CLI_DETAIL_MEMORY get() = uiText(StringsSettingsTable.CLI_DETAIL_MEMORY, StringsSettingsEn.CLI_DETAIL_MEMORY)
    val CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING, StringsSettingsEn.CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING)
    val CLI_DETAIL_FFMPEG_DIFF get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_DIFF, StringsSettingsEn.CLI_DETAIL_FFMPEG_DIFF)
    val CLI_DETAIL_JDK_DIFF get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_DIFF, StringsSettingsEn.CLI_DETAIL_JDK_DIFF)
    val CLI_DETAIL_NO_LOGIN get() = uiText(StringsSettingsTable.CLI_DETAIL_NO_LOGIN, StringsSettingsEn.CLI_DETAIL_NO_LOGIN)
    val CLI_DETAIL_LOGIN_REQUIRED get() = uiText(StringsSettingsTable.CLI_DETAIL_LOGIN_REQUIRED, StringsSettingsEn.CLI_DETAIL_LOGIN_REQUIRED)
    val CLI_DETAIL_LIBTV_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_LIBTV_WHAT, StringsSettingsEn.CLI_DETAIL_LIBTV_WHAT)
    val CLI_DETAIL_LIBTV_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_LIBTV_CAN_DO, StringsSettingsEn.CLI_DETAIL_LIBTV_CAN_DO)
    val CLI_DETAIL_LIBTV_LOGIN get() = uiText(StringsSettingsTable.CLI_DETAIL_LIBTV_LOGIN, StringsSettingsEn.CLI_DETAIL_LIBTV_LOGIN)
    val CLI_DETAIL_LIBTV_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_LIBTV_SIZE, StringsSettingsEn.CLI_DETAIL_LIBTV_SIZE)
    val CLI_DETAIL_LIBTV_HOW get() = uiText(StringsSettingsTable.CLI_DETAIL_LIBTV_HOW, StringsSettingsEn.CLI_DETAIL_LIBTV_HOW)
    val CLI_DETAIL_PYTHON_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_WHAT, StringsSettingsEn.CLI_DETAIL_PYTHON_WHAT)
    val CLI_DETAIL_PYTHON_BUILTIN get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_BUILTIN, StringsSettingsEn.CLI_DETAIL_PYTHON_BUILTIN)
    val CLI_DETAIL_PYTHON_EXTERNAL get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_EXTERNAL, StringsSettingsEn.CLI_DETAIL_PYTHON_EXTERNAL)
    val CLI_DETAIL_PYTHON_COEXIST get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_COEXIST, StringsSettingsEn.CLI_DETAIL_PYTHON_COEXIST)
    val CLI_DETAIL_PYTHON_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_SIZE, StringsSettingsEn.CLI_DETAIL_PYTHON_SIZE)
    val CLI_DETAIL_PYTHON_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_PYTHON_LIMITS, StringsSettingsEn.CLI_DETAIL_PYTHON_LIMITS)
    val CLI_DETAIL_FFMPEG_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_WHAT, StringsSettingsEn.CLI_DETAIL_FFMPEG_WHAT)
    val CLI_DETAIL_FFMPEG_BUILTIN get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_BUILTIN, StringsSettingsEn.CLI_DETAIL_FFMPEG_BUILTIN)
    val CLI_DETAIL_FFMPEG_EXTERNAL get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_EXTERNAL, StringsSettingsEn.CLI_DETAIL_FFMPEG_EXTERNAL)
    val CLI_DETAIL_FFMPEG_NOTE get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_NOTE, StringsSettingsEn.CLI_DETAIL_FFMPEG_NOTE)
    val CLI_DETAIL_FFMPEG_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_FFMPEG_SIZE, StringsSettingsEn.CLI_DETAIL_FFMPEG_SIZE)
    val CLI_DETAIL_JDK_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_WHAT, StringsSettingsEn.CLI_DETAIL_JDK_WHAT)
    val CLI_DETAIL_JDK_PROJECT get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_PROJECT, StringsSettingsEn.CLI_DETAIL_JDK_PROJECT)
    val CLI_DETAIL_JDK_EXTERNAL get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_EXTERNAL, StringsSettingsEn.CLI_DETAIL_JDK_EXTERNAL)
    val CLI_DETAIL_JDK_COEXIST get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_COEXIST, StringsSettingsEn.CLI_DETAIL_JDK_COEXIST)
    val CLI_DETAIL_JDK_SQLINE get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_SQLINE, StringsSettingsEn.CLI_DETAIL_JDK_SQLINE)
    val CLI_DETAIL_JDK_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_JDK_SIZE, StringsSettingsEn.CLI_DETAIL_JDK_SIZE)
    val CLI_DETAIL_DART_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_DART_WHAT, StringsSettingsEn.CLI_DETAIL_DART_WHAT)
    val CLI_DETAIL_DART_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_DART_CAN_DO, StringsSettingsEn.CLI_DETAIL_DART_CAN_DO)
    val CLI_DETAIL_DART_EXE get() = uiText(StringsSettingsTable.CLI_DETAIL_DART_EXE, StringsSettingsEn.CLI_DETAIL_DART_EXE)
    val CLI_DETAIL_DART_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_DART_SWITCH, StringsSettingsEn.CLI_DETAIL_DART_SWITCH)
    val CLI_DETAIL_DART_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_DART_SIZE, StringsSettingsEn.CLI_DETAIL_DART_SIZE)
    val CLI_DETAIL_R_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_R_WHAT, StringsSettingsEn.CLI_DETAIL_R_WHAT)
    val CLI_DETAIL_R_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_R_CAN_DO, StringsSettingsEn.CLI_DETAIL_R_CAN_DO)
    val CLI_DETAIL_R_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_R_ENTRY, StringsSettingsEn.CLI_DETAIL_R_ENTRY)
    val CLI_DETAIL_R_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_R_LIMITS, StringsSettingsEn.CLI_DETAIL_R_LIMITS)
    val CLI_DETAIL_R_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_R_SWITCH, StringsSettingsEn.CLI_DETAIL_R_SWITCH)
    val CLI_DETAIL_R_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_R_SIZE, StringsSettingsEn.CLI_DETAIL_R_SIZE)
    val CLI_DETAIL_OCTAVE_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_WHAT, StringsSettingsEn.CLI_DETAIL_OCTAVE_WHAT)
    val CLI_DETAIL_OCTAVE_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_CAN_DO, StringsSettingsEn.CLI_DETAIL_OCTAVE_CAN_DO)
    val CLI_DETAIL_OCTAVE_NO_PLOT get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_NO_PLOT, StringsSettingsEn.CLI_DETAIL_OCTAVE_NO_PLOT)
    val CLI_DETAIL_OCTAVE_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_ENTRY, StringsSettingsEn.CLI_DETAIL_OCTAVE_ENTRY)
    val CLI_DETAIL_OCTAVE_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_LIMITS, StringsSettingsEn.CLI_DETAIL_OCTAVE_LIMITS)
    val CLI_DETAIL_OCTAVE_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_SWITCH, StringsSettingsEn.CLI_DETAIL_OCTAVE_SWITCH)
    val CLI_DETAIL_OCTAVE_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_OCTAVE_SIZE, StringsSettingsEn.CLI_DETAIL_OCTAVE_SIZE)
    val CLI_DETAIL_PHP_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_WHAT, StringsSettingsEn.CLI_DETAIL_PHP_WHAT)
    val CLI_DETAIL_PHP_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_CAN_DO, StringsSettingsEn.CLI_DETAIL_PHP_CAN_DO)
    val CLI_DETAIL_PHP_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_ENTRY, StringsSettingsEn.CLI_DETAIL_PHP_ENTRY)
    val CLI_DETAIL_PHP_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_LIMITS, StringsSettingsEn.CLI_DETAIL_PHP_LIMITS)
    val CLI_DETAIL_PHP_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_SWITCH, StringsSettingsEn.CLI_DETAIL_PHP_SWITCH)
    val CLI_DETAIL_PHP_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_PHP_SIZE, StringsSettingsEn.CLI_DETAIL_PHP_SIZE)
    val CLI_DETAIL_IMAGEMAGICK_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_WHAT, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_WHAT)
    val CLI_DETAIL_IMAGEMAGICK_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_CAN_DO, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_CAN_DO)
    val CLI_DETAIL_IMAGEMAGICK_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_ENTRY, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_ENTRY)
    val CLI_DETAIL_IMAGEMAGICK_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_LIMITS, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_LIMITS)
    val CLI_DETAIL_IMAGEMAGICK_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_SWITCH, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_SWITCH)
    val CLI_DETAIL_IMAGEMAGICK_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_IMAGEMAGICK_SIZE, StringsSettingsEn.CLI_DETAIL_IMAGEMAGICK_SIZE)
    val CLI_DETAIL_DOTNET_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_WHAT, StringsSettingsEn.CLI_DETAIL_DOTNET_WHAT)
    val CLI_DETAIL_DOTNET_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_CAN_DO, StringsSettingsEn.CLI_DETAIL_DOTNET_CAN_DO)
    val CLI_DETAIL_DOTNET_COMPILE get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_COMPILE, StringsSettingsEn.CLI_DETAIL_DOTNET_COMPILE)
    val CLI_DETAIL_DOTNET_NUGET get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_NUGET, StringsSettingsEn.CLI_DETAIL_DOTNET_NUGET)
    val CLI_DETAIL_DOTNET_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_ENTRY, StringsSettingsEn.CLI_DETAIL_DOTNET_ENTRY)
    val CLI_DETAIL_DOTNET_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_LIMITS, StringsSettingsEn.CLI_DETAIL_DOTNET_LIMITS)
    val CLI_DETAIL_DOTNET_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_SWITCH, StringsSettingsEn.CLI_DETAIL_DOTNET_SWITCH)
    val CLI_DETAIL_DOTNET_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_DOTNET_SIZE, StringsSettingsEn.CLI_DETAIL_DOTNET_SIZE)
    val CLI_DETAIL_SQLINE_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_WHAT, StringsSettingsEn.CLI_DETAIL_SQLINE_WHAT)
    val CLI_DETAIL_SQLINE_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_CAN_DO, StringsSettingsEn.CLI_DETAIL_SQLINE_CAN_DO)
    val CLI_DETAIL_SQLINE_HOW get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_HOW, StringsSettingsEn.CLI_DETAIL_SQLINE_HOW)
    val CLI_DETAIL_SQLINE_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_ENTRY, StringsSettingsEn.CLI_DETAIL_SQLINE_ENTRY)
    val CLI_DETAIL_SQLINE_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_LIMITS, StringsSettingsEn.CLI_DETAIL_SQLINE_LIMITS)
    val CLI_DETAIL_SQLINE_JDK get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_JDK, StringsSettingsEn.CLI_DETAIL_SQLINE_JDK)
    val CLI_DETAIL_SQLINE_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_SWITCH, StringsSettingsEn.CLI_DETAIL_SQLINE_SWITCH)
    val CLI_DETAIL_SQLINE_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_SQLINE_SIZE, StringsSettingsEn.CLI_DETAIL_SQLINE_SIZE)
    val CLI_DETAIL_DOWNLOAD get() = uiText(StringsSettingsTable.CLI_DETAIL_DOWNLOAD, StringsSettingsEn.CLI_DETAIL_DOWNLOAD)
    val CLI_DETAIL_INSTALLED_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_INSTALLED_SIZE, StringsSettingsEn.CLI_DETAIL_INSTALLED_SIZE)
    val CLI_DETAIL_SIZE_LINE get() = uiText(StringsSettingsTable.CLI_DETAIL_SIZE_LINE, StringsSettingsEn.CLI_DETAIL_SIZE_LINE)
    val CLI_LIST_COMMA get() = uiText(StringsSettingsTable.CLI_LIST_COMMA, StringsSettingsEn.CLI_LIST_COMMA)

    // ---- 设置 → CLI：确认框 ----

    val CLI_INSTALL_TITLE get() = uiText(StringsSettingsTable.CLI_INSTALL_TITLE, StringsSettingsEn.CLI_INSTALL_TITLE)
    val CLI_INSTALL_DESC_LIBTV get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_LIBTV, StringsSettingsEn.CLI_INSTALL_DESC_LIBTV)
    val CLI_INSTALL_DESC_PYTHON get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_PYTHON, StringsSettingsEn.CLI_INSTALL_DESC_PYTHON)
    val CLI_INSTALL_DESC_FFMPEG get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_FFMPEG, StringsSettingsEn.CLI_INSTALL_DESC_FFMPEG)
    val CLI_INSTALL_DESC_JDK get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_JDK, StringsSettingsEn.CLI_INSTALL_DESC_JDK)
    val CLI_INSTALL_DESC_DART get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_DART, StringsSettingsEn.CLI_INSTALL_DESC_DART)
    val CLI_INSTALL_DESC_R get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_R, StringsSettingsEn.CLI_INSTALL_DESC_R)
    val CLI_INSTALL_DESC_OCTAVE get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_OCTAVE, StringsSettingsEn.CLI_INSTALL_DESC_OCTAVE)
    val CLI_INSTALL_DESC_PHP get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_PHP, StringsSettingsEn.CLI_INSTALL_DESC_PHP)
    val CLI_INSTALL_DESC_IMAGEMAGICK get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_IMAGEMAGICK, StringsSettingsEn.CLI_INSTALL_DESC_IMAGEMAGICK)
    val CLI_INSTALL_DESC_DOTNET get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_DOTNET, StringsSettingsEn.CLI_INSTALL_DESC_DOTNET)
    val CLI_INSTALL_DESC_SQLINE get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_SQLINE, StringsSettingsEn.CLI_INSTALL_DESC_SQLINE)
    val CLI_INSTALL_SIZE_DEFAULT get() = uiText(StringsSettingsTable.CLI_INSTALL_SIZE_DEFAULT, StringsSettingsEn.CLI_INSTALL_SIZE_DEFAULT)
    val CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE get() = uiText(StringsSettingsTable.CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE, StringsSettingsEn.CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE)
    val CLI_INSTALL_TAIL_DEFAULT get() = uiText(StringsSettingsTable.CLI_INSTALL_TAIL_DEFAULT, StringsSettingsEn.CLI_INSTALL_TAIL_DEFAULT)
    val CLI_REMOVE_TITLE get() = uiText(StringsSettingsTable.CLI_REMOVE_TITLE, StringsSettingsEn.CLI_REMOVE_TITLE)
    val CLI_REMOVE_DESC_LIBTV get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_LIBTV, StringsSettingsEn.CLI_REMOVE_DESC_LIBTV)
    val CLI_REMOVE_DESC_PYTHON get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_PYTHON, StringsSettingsEn.CLI_REMOVE_DESC_PYTHON)
    val CLI_REMOVE_DESC_FFMPEG get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_FFMPEG, StringsSettingsEn.CLI_REMOVE_DESC_FFMPEG)
    val CLI_REMOVE_DESC_JDK get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_JDK, StringsSettingsEn.CLI_REMOVE_DESC_JDK)
    val CLI_REMOVE_DESC_DART get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_DART, StringsSettingsEn.CLI_REMOVE_DESC_DART)
    val CLI_REMOVE_DESC_R get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_R, StringsSettingsEn.CLI_REMOVE_DESC_R)
    val CLI_REMOVE_DESC_OCTAVE get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_OCTAVE, StringsSettingsEn.CLI_REMOVE_DESC_OCTAVE)
    val CLI_REMOVE_DESC_PHP get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_PHP, StringsSettingsEn.CLI_REMOVE_DESC_PHP)
    val CLI_REMOVE_DESC_IMAGEMAGICK get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_IMAGEMAGICK, StringsSettingsEn.CLI_REMOVE_DESC_IMAGEMAGICK)
    val CLI_REMOVE_DESC_DOTNET get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_DOTNET, StringsSettingsEn.CLI_REMOVE_DESC_DOTNET)
    val CLI_REMOVE_DESC_SQLINE get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_SQLINE, StringsSettingsEn.CLI_REMOVE_DESC_SQLINE)
    val CLI_REMOVE_DESC_OTHER get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_OTHER, StringsSettingsEn.CLI_REMOVE_DESC_OTHER)
    val CLI_CLEAR_RECORD_TITLE get() = uiText(StringsSettingsTable.CLI_CLEAR_RECORD_TITLE, StringsSettingsEn.CLI_CLEAR_RECORD_TITLE)
    val CLI_CLEAR_RECORD_DESC get() = uiText(StringsSettingsTable.CLI_CLEAR_RECORD_DESC, StringsSettingsEn.CLI_CLEAR_RECORD_DESC)
    val CLI_CLEAR_LOGIN_TITLE get() = uiText(StringsSettingsTable.CLI_CLEAR_LOGIN_TITLE, StringsSettingsEn.CLI_CLEAR_LOGIN_TITLE)
    val CLI_CLEAR_LOGIN_DESC get() = uiText(StringsSettingsTable.CLI_CLEAR_LOGIN_DESC, StringsSettingsEn.CLI_CLEAR_LOGIN_DESC)

    // ---- 设置 → CLI：安装进度横幅 ----

    val CLI_PROGRESS_DOWNLOAD get() = uiText(StringsSettingsTable.CLI_PROGRESS_DOWNLOAD, StringsSettingsEn.CLI_PROGRESS_DOWNLOAD)
    val CLI_PROGRESS_DOWNLOADED get() = uiText(StringsSettingsTable.CLI_PROGRESS_DOWNLOADED, StringsSettingsEn.CLI_PROGRESS_DOWNLOADED)
    val CLI_PROGRESS_CONNECTING get() = uiText(StringsSettingsTable.CLI_PROGRESS_CONNECTING, StringsSettingsEn.CLI_PROGRESS_CONNECTING)
    val CLI_PROGRESS_VERIFY get() = uiText(StringsSettingsTable.CLI_PROGRESS_VERIFY, StringsSettingsEn.CLI_PROGRESS_VERIFY)
    val CLI_PROGRESS_UNPACK get() = uiText(StringsSettingsTable.CLI_PROGRESS_UNPACK, StringsSettingsEn.CLI_PROGRESS_UNPACK)
    val CLI_PROGRESS_SWAP get() = uiText(StringsSettingsTable.CLI_PROGRESS_SWAP, StringsSettingsEn.CLI_PROGRESS_SWAP)
    val CLI_PROGRESS_DONE get() = uiText(StringsSettingsTable.CLI_PROGRESS_DONE, StringsSettingsEn.CLI_PROGRESS_DONE)
    val CLI_PROGRESS_GENERIC get() = uiText(StringsSettingsTable.CLI_PROGRESS_GENERIC, StringsSettingsEn.CLI_PROGRESS_GENERIC)
    val CLI_BUSY_CONFLICT get() = uiText(StringsSettingsTable.CLI_BUSY_CONFLICT, StringsSettingsEn.CLI_BUSY_CONFLICT)

    // ---- 设置 → CLI：装完 / 删完 / 换档之后的就地提示（data/CliStore.kt）----

    val CLI_INSTALLED_NOTICE_AUTH get() = uiText(StringsSettingsTable.CLI_INSTALLED_NOTICE_AUTH, StringsSettingsEn.CLI_INSTALLED_NOTICE_AUTH)
    val CLI_INSTALLED_NOTICE_MODES get() = uiText(StringsSettingsTable.CLI_INSTALLED_NOTICE_MODES, StringsSettingsEn.CLI_INSTALLED_NOTICE_MODES)
    val CLI_INSTALLED_NOTICE get() = uiText(StringsSettingsTable.CLI_INSTALLED_NOTICE, StringsSettingsEn.CLI_INSTALLED_NOTICE)
    val CLI_REMOVED_NOTICE_BROKEN get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_BROKEN, StringsSettingsEn.CLI_REMOVED_NOTICE_BROKEN)
    val CLI_REMOVED_NOTICE_LIBTV get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_LIBTV, StringsSettingsEn.CLI_REMOVED_NOTICE_LIBTV)
    val CLI_REMOVED_NOTICE_PYTHON get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_PYTHON, StringsSettingsEn.CLI_REMOVED_NOTICE_PYTHON)
    val CLI_REMOVED_NOTICE_FFMPEG get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_FFMPEG, StringsSettingsEn.CLI_REMOVED_NOTICE_FFMPEG)
    val CLI_REMOVED_NOTICE_JDK get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_JDK, StringsSettingsEn.CLI_REMOVED_NOTICE_JDK)
    val CLI_REMOVED_NOTICE_SQLINE get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_SQLINE, StringsSettingsEn.CLI_REMOVED_NOTICE_SQLINE)
    val CLI_REMOVED_NOTICE get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE, StringsSettingsEn.CLI_REMOVED_NOTICE)
    val CLI_CLEAR_LOGIN_NOTICE get() = uiText(StringsSettingsTable.CLI_CLEAR_LOGIN_NOTICE, StringsSettingsEn.CLI_CLEAR_LOGIN_NOTICE)
    val CLI_MODE_CHANGED get() = uiText(StringsSettingsTable.CLI_MODE_CHANGED, StringsSettingsEn.CLI_MODE_CHANGED)

    // ---- 设置 → CLI：报错条上的话（data/CliStore.kt）----

    val CLI_SERVICE_UNAVAILABLE get() = uiText(StringsSettingsTable.CLI_SERVICE_UNAVAILABLE, StringsSettingsEn.CLI_SERVICE_UNAVAILABLE)
    val MCP_NOT_READY get() = uiText(StringsSettingsTable.MCP_NOT_READY, StringsSettingsEn.MCP_NOT_READY)
    val NAS_MCP_CONFLICT get() = uiText(StringsSettingsTable.NAS_MCP_CONFLICT, StringsSettingsEn.NAS_MCP_CONFLICT)
    val NAS_USER_SKILL_KEPT get() = uiText(StringsSettingsTable.NAS_USER_SKILL_KEPT, StringsSettingsEn.NAS_USER_SKILL_KEPT)
    val NAS_EDIT_IN_SETTINGS get() = uiText(StringsSettingsTable.NAS_EDIT_IN_SETTINGS, StringsSettingsEn.NAS_EDIT_IN_SETTINGS)
    val NAS_REPAIR_FAILED get() = uiText(StringsSettingsTable.NAS_REPAIR_FAILED, StringsSettingsEn.NAS_REPAIR_FAILED)
    val NOTIFICATION_TASK_NOT_FOUND get() = uiText(StringsSettingsTable.NOTIFICATION_TASK_NOT_FOUND, StringsSettingsEn.NOTIFICATION_TASK_NOT_FOUND)
    val CLI_LOAD_FAILED get() = uiText(StringsSettingsTable.CLI_LOAD_FAILED, StringsSettingsEn.CLI_LOAD_FAILED)
    val CLI_INSTALL_FAILED_FALLBACK get() = uiText(StringsSettingsTable.CLI_INSTALL_FAILED_FALLBACK, StringsSettingsEn.CLI_INSTALL_FAILED_FALLBACK)
    val CLI_POLL_FAILED get() = uiText(StringsSettingsTable.CLI_POLL_FAILED, StringsSettingsEn.CLI_POLL_FAILED)
    val CLI_REMOVE_FAILED get() = uiText(StringsSettingsTable.CLI_REMOVE_FAILED, StringsSettingsEn.CLI_REMOVE_FAILED)
    val CLI_CLEAR_HOME_FAILED get() = uiText(StringsSettingsTable.CLI_CLEAR_HOME_FAILED, StringsSettingsEn.CLI_CLEAR_HOME_FAILED)
    val CLI_SET_ENABLED_FAILED get() = uiText(StringsSettingsTable.CLI_SET_ENABLED_FAILED, StringsSettingsEn.CLI_SET_ENABLED_FAILED)
    val CLI_SET_MODE_FAILED get() = uiText(StringsSettingsTable.CLI_SET_MODE_FAILED, StringsSettingsEn.CLI_SET_MODE_FAILED)
    val CLI_ERROR_UNAUTHORIZED get() = uiText(StringsSettingsTable.CLI_ERROR_UNAUTHORIZED, StringsSettingsEn.CLI_ERROR_UNAUTHORIZED)
    val CLI_ERROR_UNSUPPORTED get() = uiText(StringsSettingsTable.CLI_ERROR_UNSUPPORTED, StringsSettingsEn.CLI_ERROR_UNSUPPORTED)
    val CLI_ERROR_BAD_STATUS get() = uiText(StringsSettingsTable.CLI_ERROR_BAD_STATUS, StringsSettingsEn.CLI_ERROR_BAD_STATUS)
    val CLI_ERROR_CONNECT get() = uiText(StringsSettingsTable.CLI_ERROR_CONNECT, StringsSettingsEn.CLI_ERROR_CONNECT)
    val CLI_ERROR_TIMEOUT get() = uiText(StringsSettingsTable.CLI_ERROR_TIMEOUT, StringsSettingsEn.CLI_ERROR_TIMEOUT)

    // ---- 设置 → 项目管理 → 项目依赖（DependencyCleanup.kt）----

    val DEP_TITLE get() = uiText(StringsSettingsTable.DEP_TITLE, StringsSettingsEn.DEP_TITLE)
    val DEP_DESCRIPTION get() = uiText(StringsSettingsTable.DEP_DESCRIPTION, StringsSettingsEn.DEP_DESCRIPTION)
    val DEP_SCANNING get() = uiText(StringsSettingsTable.DEP_SCANNING, StringsSettingsEn.DEP_SCANNING)
    val DEP_LAST_SCAN get() = uiText(StringsSettingsTable.DEP_LAST_SCAN, StringsSettingsEn.DEP_LAST_SCAN)
    val DEP_LAST_SCAN_ONE get() = uiText(StringsSettingsTable.DEP_LAST_SCAN_ONE, StringsSettingsEn.DEP_LAST_SCAN_ONE)
    val DEP_NOT_SCANNED get() = uiText(StringsSettingsTable.DEP_NOT_SCANNED, StringsSettingsEn.DEP_NOT_SCANNED)
    val DEP_SCAN_BUSY get() = uiText(StringsSettingsTable.DEP_SCAN_BUSY, StringsSettingsEn.DEP_SCAN_BUSY)
    val DEP_RESCAN get() = uiText(StringsSettingsTable.DEP_RESCAN, StringsSettingsEn.DEP_RESCAN)
    val DEP_NO_PROJECTS get() = uiText(StringsSettingsTable.DEP_NO_PROJECTS, StringsSettingsEn.DEP_NO_PROJECTS)
    val DEP_NONE get() = uiText(StringsSettingsTable.DEP_NONE, StringsSettingsEn.DEP_NONE)
    val DEP_SIZE_DEPS get() = uiText(StringsSettingsTable.DEP_SIZE_DEPS, StringsSettingsEn.DEP_SIZE_DEPS)
    val DEP_SIZE_CACHES get() = uiText(StringsSettingsTable.DEP_SIZE_CACHES, StringsSettingsEn.DEP_SIZE_CACHES)
    val DEP_CLEAN_UP get() = uiText(StringsSettingsTable.DEP_CLEAN_UP, StringsSettingsEn.DEP_CLEAN_UP)
    val DEP_ORPHANS_TITLE get() = uiText(StringsSettingsTable.DEP_ORPHANS_TITLE, StringsSettingsEn.DEP_ORPHANS_TITLE)
    val DEP_CACHE get() = uiText(StringsSettingsTable.DEP_CACHE, StringsSettingsEn.DEP_CACHE)
    val DEP_STRAY_NAME get() = uiText(StringsSettingsTable.DEP_STRAY_NAME, StringsSettingsEn.DEP_STRAY_NAME)
    val DEP_ORPHAN_NOTE get() = uiText(StringsSettingsTable.DEP_ORPHAN_NOTE, StringsSettingsEn.DEP_ORPHAN_NOTE)
    val DEP_STRAY_NOTE get() = uiText(StringsSettingsTable.DEP_STRAY_NOTE, StringsSettingsEn.DEP_STRAY_NOTE)
    val DEP_PART_DEPS get() = uiText(StringsSettingsTable.DEP_PART_DEPS, StringsSettingsEn.DEP_PART_DEPS)
    val DEP_PART_CACHES get() = uiText(StringsSettingsTable.DEP_PART_CACHES, StringsSettingsEn.DEP_PART_CACHES)
    val DEP_AND get() = uiText(StringsSettingsTable.DEP_AND, StringsSettingsEn.DEP_AND)
    val DEP_CONFIRM_TITLE get() = uiText(StringsSettingsTable.DEP_CONFIRM_TITLE, StringsSettingsEn.DEP_CONFIRM_TITLE)
    val DEP_CONFIRM_BODY get() = uiText(StringsSettingsTable.DEP_CONFIRM_BODY, StringsSettingsEn.DEP_CONFIRM_BODY)
    val DEP_CLEANED_PROJECT get() = uiText(StringsSettingsTable.DEP_CLEANED_PROJECT, StringsSettingsEn.DEP_CLEANED_PROJECT)
    val DEP_NOTHING_PROJECT get() = uiText(StringsSettingsTable.DEP_NOTHING_PROJECT, StringsSettingsEn.DEP_NOTHING_PROJECT)
    val DEP_ORPHAN_CONFIRM_TITLE get() = uiText(StringsSettingsTable.DEP_ORPHAN_CONFIRM_TITLE, StringsSettingsEn.DEP_ORPHAN_CONFIRM_TITLE)
    val DEP_ORPHAN_CONFIRM_BODY get() = uiText(StringsSettingsTable.DEP_ORPHAN_CONFIRM_BODY, StringsSettingsEn.DEP_ORPHAN_CONFIRM_BODY)
    val DEP_CLEANED get() = uiText(StringsSettingsTable.DEP_CLEANED, StringsSettingsEn.DEP_CLEANED)
    val DEP_NOTHING get() = uiText(StringsSettingsTable.DEP_NOTHING, StringsSettingsEn.DEP_NOTHING)
    val DEP_PARTIAL get() = uiText(StringsSettingsTable.DEP_PARTIAL, StringsSettingsEn.DEP_PARTIAL)
    val DEP_STRAY_CONFIRM_TITLE get() = uiText(StringsSettingsTable.DEP_STRAY_CONFIRM_TITLE, StringsSettingsEn.DEP_STRAY_CONFIRM_TITLE)
    val DEP_STRAY_CONFIRM_BODY get() = uiText(StringsSettingsTable.DEP_STRAY_CONFIRM_BODY, StringsSettingsEn.DEP_STRAY_CONFIRM_BODY)

    // ---- 设置 → 权限 → 无线调试（PermissionsSection.kt、engine/AdbwSetup.kt、engine/AdbwKeyVault.kt）----

    val ADBW_CODE_PLACEHOLDER get() = uiText(StringsSettingsTable.ADBW_CODE_PLACEHOLDER, StringsSettingsEn.ADBW_CODE_PLACEHOLDER)
    val ADBW_MODEL_UNKNOWN get() = uiText(StringsSettingsTable.ADBW_MODEL_UNKNOWN, StringsSettingsEn.ADBW_MODEL_UNKNOWN)
    val ADBW_PAIR_FAILED get() = uiText(StringsSettingsTable.ADBW_PAIR_FAILED, StringsSettingsEn.ADBW_PAIR_FAILED)
    val ADBW_PAIR_CONNECTED_MODEL get() = uiText(StringsSettingsTable.ADBW_PAIR_CONNECTED_MODEL, StringsSettingsEn.ADBW_PAIR_CONNECTED_MODEL)
    val ADBW_PAIR_CONNECTED get() = uiText(StringsSettingsTable.ADBW_PAIR_CONNECTED, StringsSettingsEn.ADBW_PAIR_CONNECTED)
    val ADBW_PAIR_OK_NOT_CONNECTED get() = uiText(StringsSettingsTable.ADBW_PAIR_OK_NOT_CONNECTED, StringsSettingsEn.ADBW_PAIR_OK_NOT_CONNECTED)
    val ADBW_PAIR_OK_NOT_CONNECTED_HINT get() = uiText(StringsSettingsTable.ADBW_PAIR_OK_NOT_CONNECTED_HINT, StringsSettingsEn.ADBW_PAIR_OK_NOT_CONNECTED_HINT)
    val ADBW_NO_REPLY get() = uiText(StringsSettingsTable.ADBW_NO_REPLY, StringsSettingsEn.ADBW_NO_REPLY)
    val ADBW_BAD_REPLY get() = uiText(StringsSettingsTable.ADBW_BAD_REPLY, StringsSettingsEn.ADBW_BAD_REPLY)
    val ADBW_NOT_UP get() = uiText(StringsSettingsTable.ADBW_NOT_UP, StringsSettingsEn.ADBW_NOT_UP)
    val ADBW_STATUS_FAILED get() = uiText(StringsSettingsTable.ADBW_STATUS_FAILED, StringsSettingsEn.ADBW_STATUS_FAILED)
    val ADBW_FORGOTTEN get() = uiText(StringsSettingsTable.ADBW_FORGOTTEN, StringsSettingsEn.ADBW_FORGOTTEN)
    val ADBW_FORGET_FAILED get() = uiText(StringsSettingsTable.ADBW_FORGET_FAILED, StringsSettingsEn.ADBW_FORGET_FAILED)
    val ADBW_BAD_ADDRESS get() = uiText(StringsSettingsTable.ADBW_BAD_ADDRESS, StringsSettingsEn.ADBW_BAD_ADDRESS)
    val ADBW_BAD_CODE get() = uiText(StringsSettingsTable.ADBW_BAD_CODE, StringsSettingsEn.ADBW_BAD_CODE)
    val ADBW_VAULT_FAILED get() = uiText(StringsSettingsTable.ADBW_VAULT_FAILED, StringsSettingsEn.ADBW_VAULT_FAILED)

    // ---- 其它设置页上零散的几处 ----

    val PLAN_QUOTA_REMAINING_TOTAL get() = uiText(StringsSettingsTable.PLAN_QUOTA_REMAINING_TOTAL, StringsSettingsEn.PLAN_QUOTA_REMAINING_TOTAL)
    val SCOPE_PROJECT_LABEL get() = uiText(StringsSettingsTable.SCOPE_PROJECT_LABEL, StringsSettingsEn.SCOPE_PROJECT_LABEL)
    val WORKFLOW_ERROR_DETAIL get() = uiText(StringsSettingsTable.WORKFLOW_ERROR_DETAIL, StringsSettingsEn.WORKFLOW_ERROR_DETAIL)
    val WORKFLOW_RUN_PROJECT get() = uiText(StringsSettingsTable.WORKFLOW_RUN_PROJECT, StringsSettingsEn.WORKFLOW_RUN_PROJECT)

    // ---- 数据层回给界面的话（data/）----

    val SERVER_NOT_CONNECTED get() = uiText(StringsSettingsTable.SERVER_NOT_CONNECTED, StringsSettingsEn.SERVER_NOT_CONNECTED)
    val SERVER_ZCODE_NOT_CONNECTED get() = uiText(StringsSettingsTable.SERVER_ZCODE_NOT_CONNECTED, StringsSettingsEn.SERVER_ZCODE_NOT_CONNECTED)
    val ACCOUNT_NO_AUTHORIZE_URL get() = uiText(StringsSettingsTable.ACCOUNT_NO_AUTHORIZE_URL, StringsSettingsEn.ACCOUNT_NO_AUTHORIZE_URL)
    val APP_RESTART_FAILED get() = uiText(StringsSettingsTable.APP_RESTART_FAILED, StringsSettingsEn.APP_RESTART_FAILED)
    val APP_SESSION_NOT_READY get() = uiText(StringsSettingsTable.APP_SESSION_NOT_READY, StringsSettingsEn.APP_SESSION_NOT_READY)
    val APP_ACTION_FAILED get() = uiText(StringsSettingsTable.APP_ACTION_FAILED, StringsSettingsEn.APP_ACTION_FAILED)
    val APP_ADD_PROJECT_FAILED get() = uiText(StringsSettingsTable.APP_ADD_PROJECT_FAILED, StringsSettingsEn.APP_ADD_PROJECT_FAILED)
    val APP_SESSION_GONE get() = uiText(StringsSettingsTable.APP_SESSION_GONE, StringsSettingsEn.APP_SESSION_GONE)
    val COMMAND_SEND_FAILED get() = uiText(StringsSettingsTable.COMMAND_SEND_FAILED, StringsSettingsEn.COMMAND_SEND_FAILED)
    val COMMAND_NO_ACK get() = uiText(StringsSettingsTable.COMMAND_NO_ACK, StringsSettingsEn.COMMAND_NO_ACK)
    val TOPIC_SUBSCRIBE_FAILED get() = uiText(StringsSettingsTable.TOPIC_SUBSCRIBE_FAILED, StringsSettingsEn.TOPIC_SUBSCRIBE_FAILED)
    val TOPIC_NO_SUBSCRIPTION_ID get() = uiText(StringsSettingsTable.TOPIC_NO_SUBSCRIPTION_ID, StringsSettingsEn.TOPIC_NO_SUBSCRIPTION_ID)
    val UPLOAD_TOO_LARGE get() = uiText(StringsSettingsTable.UPLOAD_TOO_LARGE, StringsSettingsEn.UPLOAD_TOO_LARGE)
    val UPLOAD_NO_REF get() = uiText(StringsSettingsTable.UPLOAD_NO_REF, StringsSettingsEn.UPLOAD_NO_REF)
    val UPLOAD_BAD_PROGRESS get() = uiText(StringsSettingsTable.UPLOAD_BAD_PROGRESS, StringsSettingsEn.UPLOAD_BAD_PROGRESS)
    val UPLOAD_NO_PROGRESS get() = uiText(StringsSettingsTable.UPLOAD_NO_PROGRESS, StringsSettingsEn.UPLOAD_NO_PROGRESS)
    val NAS_ADDRESS_SCHEME get() = uiText(StringsSettingsTable.NAS_ADDRESS_SCHEME, StringsSettingsEn.NAS_ADDRESS_SCHEME)
    val NAS_ADDRESS_INVALID get() = uiText(StringsSettingsTable.NAS_ADDRESS_INVALID, StringsSettingsEn.NAS_ADDRESS_INVALID)
    val NAS_ADDRESS_NOT_LAN get() = uiText(StringsSettingsTable.NAS_ADDRESS_NOT_LAN, StringsSettingsEn.NAS_ADDRESS_NOT_LAN)
    val NAS_PACKAGE_EMPTY get() = uiText(StringsSettingsTable.NAS_PACKAGE_EMPTY, StringsSettingsEn.NAS_PACKAGE_EMPTY)
    val PLUGIN_UI_NO_PAGE get() = uiText(StringsSettingsTable.PLUGIN_UI_NO_PAGE, StringsSettingsEn.PLUGIN_UI_NO_PAGE)
    val PLUGIN_UI_NOT_PAGE get() = uiText(StringsSettingsTable.PLUGIN_UI_NOT_PAGE, StringsSettingsEn.PLUGIN_UI_NOT_PAGE)
    val PLUGIN_UI_NO_MIME_TYPE get() = uiText(StringsSettingsTable.PLUGIN_UI_NO_MIME_TYPE, StringsSettingsEn.PLUGIN_UI_NO_MIME_TYPE)
    val PLUGIN_UI_NO_HTML_TEXT get() = uiText(StringsSettingsTable.PLUGIN_UI_NO_HTML_TEXT, StringsSettingsEn.PLUGIN_UI_NO_HTML_TEXT)
    val PLUGIN_UI_TOO_LARGE get() = uiText(StringsSettingsTable.PLUGIN_UI_TOO_LARGE, StringsSettingsEn.PLUGIN_UI_TOO_LARGE)
    val PROJECT_TREE_NO_RESULT get() = uiText(StringsSettingsTable.PROJECT_TREE_NO_RESULT, StringsSettingsEn.PROJECT_TREE_NO_RESULT)
    val UPDATE_CHECK_HTTP get() = uiText(StringsSettingsTable.UPDATE_CHECK_HTTP, StringsSettingsEn.UPDATE_CHECK_HTTP)
    val UPDATE_CHECK_EMPTY get() = uiText(StringsSettingsTable.UPDATE_CHECK_EMPTY, StringsSettingsEn.UPDATE_CHECK_EMPTY)
    val UPDATE_CHECK_BAD_MANIFEST get() = uiText(StringsSettingsTable.UPDATE_CHECK_BAD_MANIFEST, StringsSettingsEn.UPDATE_CHECK_BAD_MANIFEST)
    val UPDATE_VERSION_FALLBACK get() = uiText(StringsSettingsTable.UPDATE_VERSION_FALLBACK, StringsSettingsEn.UPDATE_VERSION_FALLBACK)
    val UPDATE_DOWNLOAD_HTTP get() = uiText(StringsSettingsTable.UPDATE_DOWNLOAD_HTTP, StringsSettingsEn.UPDATE_DOWNLOAD_HTTP)
    val UPDATE_DOWNLOAD_EMPTY get() = uiText(StringsSettingsTable.UPDATE_DOWNLOAD_EMPTY, StringsSettingsEn.UPDATE_DOWNLOAD_EMPTY)
    val UPDATE_DOWNLOAD_INCOMPLETE get() = uiText(StringsSettingsTable.UPDATE_DOWNLOAD_INCOMPLETE, StringsSettingsEn.UPDATE_DOWNLOAD_INCOMPLETE)
    val UPDATE_CHECKSUM_FAILED get() = uiText(StringsSettingsTable.UPDATE_CHECKSUM_FAILED, StringsSettingsEn.UPDATE_CHECKSUM_FAILED)
    val UPDATE_SAVE_FAILED get() = uiText(StringsSettingsTable.UPDATE_SAVE_FAILED, StringsSettingsEn.UPDATE_SAVE_FAILED)
    val UPDATE_NETWORK_ERROR get() = uiText(StringsSettingsTable.UPDATE_NETWORK_ERROR, StringsSettingsEn.UPDATE_NETWORK_ERROR)
    val UPDATE_INSTALLING get() = uiText(StringsSettingsTable.UPDATE_INSTALLING, StringsSettingsEn.UPDATE_INSTALLING)
    val UPDATE_WAITING_CONFIRMATION get() = uiText(StringsSettingsTable.UPDATE_WAITING_CONFIRMATION, StringsSettingsEn.UPDATE_WAITING_CONFIRMATION)
    val UPDATE_APK_MISSING_RETRY get() = uiText(StringsSettingsTable.UPDATE_APK_MISSING_RETRY, StringsSettingsEn.UPDATE_APK_MISSING_RETRY)
    val RPC_CONNECT_FAILED get() = uiText(StringsSettingsTable.RPC_CONNECT_FAILED, StringsSettingsEn.RPC_CONNECT_FAILED)
    val RPC_HANDSHAKE_TIMEOUT get() = uiText(StringsSettingsTable.RPC_HANDSHAKE_TIMEOUT, StringsSettingsEn.RPC_HANDSHAKE_TIMEOUT)
    val RPC_HELLO_NO_OBJECT get() = uiText(StringsSettingsTable.RPC_HELLO_NO_OBJECT, StringsSettingsEn.RPC_HELLO_NO_OBJECT)
    val APP_DOC_REFUSE_RELATIVE get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_RELATIVE, StringsSettingsEn.APP_DOC_REFUSE_RELATIVE)
    val APP_DOC_REFUSE_NOT_WORKSPACE get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_NOT_WORKSPACE, StringsSettingsEn.APP_DOC_REFUSE_NOT_WORKSPACE)
    val APP_DOC_REFUSE_WORKSPACE_DIR get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_WORKSPACE_DIR, StringsSettingsEn.APP_DOC_REFUSE_WORKSPACE_DIR)
    val APP_DOC_REFUSE_OUTSIDE_DIR get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_OUTSIDE_DIR, StringsSettingsEn.APP_DOC_REFUSE_OUTSIDE_DIR)
    val APP_DOC_REFUSE_ROOT get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_ROOT, StringsSettingsEn.APP_DOC_REFUSE_ROOT)
    val APP_DOC_REFUSE_CONFIG get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_CONFIG, StringsSettingsEn.APP_DOC_REFUSE_CONFIG)
    val APP_DOC_REFUSE_GIT get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_GIT, StringsSettingsEn.APP_DOC_REFUSE_GIT)
    val APP_DOC_REFUSE_DEPENDENCY get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_DEPENDENCY, StringsSettingsEn.APP_DOC_REFUSE_DEPENDENCY)
    val APP_DOC_REFUSE_BUSY get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_BUSY, StringsSettingsEn.APP_DOC_REFUSE_BUSY)
    val APP_DOC_REFUSE_TARGET_DIR get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_TARGET_DIR, StringsSettingsEn.APP_DOC_REFUSE_TARGET_DIR)
    val APP_DOC_REFUSE_TARGET_OUTSIDE get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_TARGET_OUTSIDE, StringsSettingsEn.APP_DOC_REFUSE_TARGET_OUTSIDE)
    val APP_DOC_REFUSE_GONE get() = uiText(StringsSettingsTable.APP_DOC_REFUSE_GONE, StringsSettingsEn.APP_DOC_REFUSE_GONE)
    val APP_DOC_FAIL_DELETE_LINK get() = uiText(StringsSettingsTable.APP_DOC_FAIL_DELETE_LINK, StringsSettingsEn.APP_DOC_FAIL_DELETE_LINK)
    val APP_DOC_FAIL_READ get() = uiText(StringsSettingsTable.APP_DOC_FAIL_READ, StringsSettingsEn.APP_DOC_FAIL_READ)
    val APP_DOC_FAIL_OUTSIDE get() = uiText(StringsSettingsTable.APP_DOC_FAIL_OUTSIDE, StringsSettingsEn.APP_DOC_FAIL_OUTSIDE)
    val APP_DOC_FAIL_DELETE get() = uiText(StringsSettingsTable.APP_DOC_FAIL_DELETE, StringsSettingsEn.APP_DOC_FAIL_DELETE)

    // ---- 装自己编出来的 App（build/ApkInstaller.kt、build/InstallResultReceiver.kt）----

    val APK_INSTALL_NO_PERMISSION get() = uiText(StringsSettingsTable.APK_INSTALL_NO_PERMISSION, StringsSettingsEn.APK_INSTALL_NO_PERMISSION)
    val APK_INSTALL_NOT_FOUND get() = uiText(StringsSettingsTable.APK_INSTALL_NOT_FOUND, StringsSettingsEn.APK_INSTALL_NOT_FOUND)
    val APK_INSTALLED get() = uiText(StringsSettingsTable.APK_INSTALLED, StringsSettingsEn.APK_INSTALLED)
    val APK_DEFAULT_APP_NAME get() = uiText(StringsSettingsTable.APK_DEFAULT_APP_NAME, StringsSettingsEn.APK_DEFAULT_APP_NAME)
    val APK_INSTALL_CANCELLED get() = uiText(StringsSettingsTable.APK_INSTALL_CANCELLED, StringsSettingsEn.APK_INSTALL_CANCELLED)
    val APK_INSTALL_NO_REASON get() = uiText(StringsSettingsTable.APK_INSTALL_NO_REASON, StringsSettingsEn.APK_INSTALL_NO_REASON)
    val APK_NOT_INSTALLED get() = uiText(StringsSettingsTable.APK_NOT_INSTALLED, StringsSettingsEn.APK_NOT_INSTALLED)

    // ---- 通知（notify/LoginNotifier.kt）----

    val NOTICE_CHANNEL_LOGIN get() = uiText(StringsSettingsTable.NOTICE_CHANNEL_LOGIN, StringsSettingsEn.NOTICE_CHANNEL_LOGIN)
    val NOTICE_SIGNED_IN_TITLE get() = uiText(StringsSettingsTable.NOTICE_SIGNED_IN_TITLE, StringsSettingsEn.NOTICE_SIGNED_IN_TITLE)
    val NOTICE_SIGNED_IN_TEXT get() = uiText(StringsSettingsTable.NOTICE_SIGNED_IN_TEXT, StringsSettingsEn.NOTICE_SIGNED_IN_TEXT)

    // ---- 引擎起停的失败原因（engine/EngineController.kt）----

    val ENGINE_EXITED_DURING_STARTUP get() = uiText(StringsSettingsTable.ENGINE_EXITED_DURING_STARTUP, StringsSettingsEn.ENGINE_EXITED_DURING_STARTUP)
    val ENGINE_START_TIMEOUT get() = uiText(StringsSettingsTable.ENGINE_START_TIMEOUT, StringsSettingsEn.ENGINE_START_TIMEOUT)
    val ENGINE_EXITED get() = uiText(StringsSettingsTable.ENGINE_EXITED, StringsSettingsEn.ENGINE_EXITED)
    val ENGINE_PROCESS_ENDED get() = uiText(StringsSettingsTable.ENGINE_PROCESS_ENDED, StringsSettingsEn.ENGINE_PROCESS_ENDED)
    val ENGINE_FAILED_REASON get() = uiText(StringsSettingsTable.ENGINE_FAILED_REASON, StringsSettingsEn.ENGINE_FAILED_REASON)
    val ENGINE_FGS_REFUSED get() = uiText(StringsSettingsTable.ENGINE_FGS_REFUSED, StringsSettingsEn.ENGINE_FGS_REFUSED)
    val ENGINE_INSTALL_ERROR get() = uiText(StringsSettingsTable.ENGINE_INSTALL_ERROR, StringsSettingsEn.ENGINE_INSTALL_ERROR)

    // ---- 设置 → 密码箱 ----

    val VAULT_TITLE get() = uiText(StringsSettingsTable.VAULT_TITLE, StringsSettingsEn.VAULT_TITLE)
    val VAULT_WARNING get() = uiText(StringsSettingsTable.VAULT_WARNING, StringsSettingsEn.VAULT_WARNING)
    val VAULT_WARNING_WEAK get() = uiText(StringsSettingsTable.VAULT_WARNING_WEAK, StringsSettingsEn.VAULT_WARNING_WEAK)
    val VAULT_WARNING_DEVICE get() = uiText(StringsSettingsTable.VAULT_WARNING_DEVICE, StringsSettingsEn.VAULT_WARNING_DEVICE)
    val VAULT_ENABLE_TITLE get() = uiText(StringsSettingsTable.VAULT_ENABLE_TITLE, StringsSettingsEn.VAULT_ENABLE_TITLE)
    val VAULT_ENABLE_DESC get() = uiText(StringsSettingsTable.VAULT_ENABLE_DESC, StringsSettingsEn.VAULT_ENABLE_DESC)
    val VAULT_ENABLED get() = uiText(StringsSettingsTable.VAULT_ENABLED, StringsSettingsEn.VAULT_ENABLED)
    val VAULT_LOCKED_DESC get() = uiText(StringsSettingsTable.VAULT_LOCKED_DESC, StringsSettingsEn.VAULT_LOCKED_DESC)
    val VAULT_UNLOCK get() = uiText(StringsSettingsTable.VAULT_UNLOCK, StringsSettingsEn.VAULT_UNLOCK)
    val VAULT_LOCK get() = uiText(StringsSettingsTable.VAULT_LOCK, StringsSettingsEn.VAULT_LOCK)
    val VAULT_UNLOCKED get() = uiText(StringsSettingsTable.VAULT_UNLOCKED, StringsSettingsEn.VAULT_UNLOCKED)
    val VAULT_ADD get() = uiText(StringsSettingsTable.VAULT_ADD, StringsSettingsEn.VAULT_ADD)
    val VAULT_EMPTY get() = uiText(StringsSettingsTable.VAULT_EMPTY, StringsSettingsEn.VAULT_EMPTY)
    val VAULT_ENTER_PIN_TITLE get() = uiText(StringsSettingsTable.VAULT_ENTER_PIN_TITLE, StringsSettingsEn.VAULT_ENTER_PIN_TITLE)
    val VAULT_ENTER_PIN_DESC get() = uiText(StringsSettingsTable.VAULT_ENTER_PIN_DESC, StringsSettingsEn.VAULT_ENTER_PIN_DESC)
    val VAULT_SETUP_TITLE get() = uiText(StringsSettingsTable.VAULT_SETUP_TITLE, StringsSettingsEn.VAULT_SETUP_TITLE)
    val VAULT_SETUP_FIRST get() = uiText(StringsSettingsTable.VAULT_SETUP_FIRST, StringsSettingsEn.VAULT_SETUP_FIRST)
    val VAULT_SETUP_SECOND get() = uiText(StringsSettingsTable.VAULT_SETUP_SECOND, StringsSettingsEn.VAULT_SETUP_SECOND)
    val VAULT_SETUP_MISMATCH get() = uiText(StringsSettingsTable.VAULT_SETUP_MISMATCH, StringsSettingsEn.VAULT_SETUP_MISMATCH)
    val VAULT_WRONG_PIN get() = uiText(StringsSettingsTable.VAULT_WRONG_PIN, StringsSettingsEn.VAULT_WRONG_PIN)
    val VAULT_LOCKED_OUT get() = uiText(StringsSettingsTable.VAULT_LOCKED_OUT, StringsSettingsEn.VAULT_LOCKED_OUT)
    val VAULT_DEVICE_KEY_MISSING get() = uiText(StringsSettingsTable.VAULT_DEVICE_KEY_MISSING, StringsSettingsEn.VAULT_DEVICE_KEY_MISSING)
    val VAULT_DEVICE_KEY_FAILED get() = uiText(StringsSettingsTable.VAULT_DEVICE_KEY_FAILED, StringsSettingsEn.VAULT_DEVICE_KEY_FAILED)
    val VAULT_CORRUPT get() = uiText(StringsSettingsTable.VAULT_CORRUPT, StringsSettingsEn.VAULT_CORRUPT)
    val VAULT_IO_FAILED get() = uiText(StringsSettingsTable.VAULT_IO_FAILED, StringsSettingsEn.VAULT_IO_FAILED)
    val VAULT_CREATED get() = uiText(StringsSettingsTable.VAULT_CREATED, StringsSettingsEn.VAULT_CREATED)
    val VAULT_CREATE_FAILED get() = uiText(StringsSettingsTable.VAULT_CREATE_FAILED, StringsSettingsEn.VAULT_CREATE_FAILED)
    val VAULT_DELETE_CONFIRM_TITLE get() = uiText(StringsSettingsTable.VAULT_DELETE_CONFIRM_TITLE, StringsSettingsEn.VAULT_DELETE_CONFIRM_TITLE)
    val VAULT_DELETE_CONFIRM_DESC get() = uiText(StringsSettingsTable.VAULT_DELETE_CONFIRM_DESC, StringsSettingsEn.VAULT_DELETE_CONFIRM_DESC)
    val VAULT_DELETED get() = uiText(StringsSettingsTable.VAULT_DELETED, StringsSettingsEn.VAULT_DELETED)
    val VAULT_COPIED get() = uiText(StringsSettingsTable.VAULT_COPIED, StringsSettingsEn.VAULT_COPIED)
    val VAULT_SHOW get() = uiText(StringsSettingsTable.VAULT_SHOW, StringsSettingsEn.VAULT_SHOW)
    val VAULT_HIDE get() = uiText(StringsSettingsTable.VAULT_HIDE, StringsSettingsEn.VAULT_HIDE)
    val VAULT_COPY get() = uiText(StringsSettingsTable.VAULT_COPY, StringsSettingsEn.VAULT_COPY)
    val VAULT_EDIT get() = uiText(StringsSettingsTable.VAULT_EDIT, StringsSettingsEn.VAULT_EDIT)
    val VAULT_DELETE get() = uiText(StringsSettingsTable.VAULT_DELETE, StringsSettingsEn.VAULT_DELETE)
    val VAULT_ADD_TITLE get() = uiText(StringsSettingsTable.VAULT_ADD_TITLE, StringsSettingsEn.VAULT_ADD_TITLE)
    val VAULT_EDIT_TITLE get() = uiText(StringsSettingsTable.VAULT_EDIT_TITLE, StringsSettingsEn.VAULT_EDIT_TITLE)
    val VAULT_FIELD_NAME get() = uiText(StringsSettingsTable.VAULT_FIELD_NAME, StringsSettingsEn.VAULT_FIELD_NAME)
    val VAULT_FIELD_KIND get() = uiText(StringsSettingsTable.VAULT_FIELD_KIND, StringsSettingsEn.VAULT_FIELD_KIND)
    val VAULT_FIELD_USERNAME get() = uiText(StringsSettingsTable.VAULT_FIELD_USERNAME, StringsSettingsEn.VAULT_FIELD_USERNAME)
    val VAULT_FIELD_URL get() = uiText(StringsSettingsTable.VAULT_FIELD_URL, StringsSettingsEn.VAULT_FIELD_URL)
    val VAULT_FIELD_NOTES get() = uiText(StringsSettingsTable.VAULT_FIELD_NOTES, StringsSettingsEn.VAULT_FIELD_NOTES)
    val VAULT_FIELD_SECRET get() = uiText(StringsSettingsTable.VAULT_FIELD_SECRET, StringsSettingsEn.VAULT_FIELD_SECRET)
    val VAULT_NAME_PLACEHOLDER get() = uiText(StringsSettingsTable.VAULT_NAME_PLACEHOLDER, StringsSettingsEn.VAULT_NAME_PLACEHOLDER)
    val VAULT_KIND_PLACEHOLDER get() = uiText(StringsSettingsTable.VAULT_KIND_PLACEHOLDER, StringsSettingsEn.VAULT_KIND_PLACEHOLDER)
    val VAULT_FIELD_REQUIRED get() = uiText(StringsSettingsTable.VAULT_FIELD_REQUIRED, StringsSettingsEn.VAULT_FIELD_REQUIRED)
    val VAULT_LIMIT_NAME get() = uiText(StringsSettingsTable.VAULT_LIMIT_NAME, StringsSettingsEn.VAULT_LIMIT_NAME)
    val VAULT_LIMIT_FIELD get() = uiText(StringsSettingsTable.VAULT_LIMIT_FIELD, StringsSettingsEn.VAULT_LIMIT_FIELD)
    val VAULT_LIMIT_SECRET get() = uiText(StringsSettingsTable.VAULT_LIMIT_SECRET, StringsSettingsEn.VAULT_LIMIT_SECRET)
    val VAULT_LIMIT_ENTRIES get() = uiText(StringsSettingsTable.VAULT_LIMIT_ENTRIES, StringsSettingsEn.VAULT_LIMIT_ENTRIES)
    val VAULT_SAVED get() = uiText(StringsSettingsTable.VAULT_SAVED, StringsSettingsEn.VAULT_SAVED)
    val VAULT_SAVE_FAILED get() = uiText(StringsSettingsTable.VAULT_SAVE_FAILED, StringsSettingsEn.VAULT_SAVE_FAILED)
    val VAULT_DELETE_FAILED get() = uiText(StringsSettingsTable.VAULT_DELETE_FAILED, StringsSettingsEn.VAULT_DELETE_FAILED)
    val VAULT_LOAD_FAILED get() = uiText(StringsSettingsTable.VAULT_LOAD_FAILED, StringsSettingsEn.VAULT_LOAD_FAILED)
    val VAULT_PROMPT_SAVE get() = uiText(StringsSettingsTable.VAULT_PROMPT_SAVE, StringsSettingsEn.VAULT_PROMPT_SAVE)
    val VAULT_PROMPT_LIST get() = uiText(StringsSettingsTable.VAULT_PROMPT_LIST, StringsSettingsEn.VAULT_PROMPT_LIST)
    val VAULT_PROMPT_DELETE get() = uiText(StringsSettingsTable.VAULT_PROMPT_DELETE, StringsSettingsEn.VAULT_PROMPT_DELETE)
    val VAULT_PROMPT_PRIVACY get() = uiText(StringsSettingsTable.VAULT_PROMPT_PRIVACY, StringsSettingsEn.VAULT_PROMPT_PRIVACY)
    val VAULT_PIN_BACKSPACE get() = uiText(StringsSettingsTable.VAULT_PIN_BACKSPACE, StringsSettingsEn.VAULT_PIN_BACKSPACE)
    val VAULT_PIN_ENTERED get() = uiText(StringsSettingsTable.VAULT_PIN_ENTERED, StringsSettingsEn.VAULT_PIN_ENTERED)

    // ---- 设置 → CLI：外置 SSH（1.7.4）----
    val CLI_NAME_SSH get() = uiText(StringsSettingsTable.CLI_NAME_SSH, StringsSettingsEn.CLI_NAME_SSH)
    val CLI_SUMMARY_SSH get() = uiText(StringsSettingsTable.CLI_SUMMARY_SSH, StringsSettingsEn.CLI_SUMMARY_SSH)
    val CLI_LICENSE_SSH get() = uiText(StringsSettingsTable.CLI_LICENSE_SSH, StringsSettingsEn.CLI_LICENSE_SSH)
    val CLI_MEMORY_ADVICE_SSH get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_SSH, StringsSettingsEn.CLI_MEMORY_ADVICE_SSH)
    val CLI_DETAIL_SSH_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_WHAT, StringsSettingsEn.CLI_DETAIL_SSH_WHAT)
    val CLI_DETAIL_SSH_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_CAN_DO, StringsSettingsEn.CLI_DETAIL_SSH_CAN_DO)
    val CLI_DETAIL_SSH_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_ENTRY, StringsSettingsEn.CLI_DETAIL_SSH_ENTRY)
    val CLI_DETAIL_SSH_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_LIMITS, StringsSettingsEn.CLI_DETAIL_SSH_LIMITS)
    val CLI_DETAIL_SSH_RISK get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_RISK, StringsSettingsEn.CLI_DETAIL_SSH_RISK)
    val CLI_DETAIL_SSH_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_SWITCH, StringsSettingsEn.CLI_DETAIL_SSH_SWITCH)
    val CLI_DETAIL_SSH_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_SSH_SIZE, StringsSettingsEn.CLI_DETAIL_SSH_SIZE)
    val CLI_INSTALL_DESC_SSH get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_SSH, StringsSettingsEn.CLI_INSTALL_DESC_SSH)
    val CLI_REMOVE_DESC_SSH get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_SSH, StringsSettingsEn.CLI_REMOVE_DESC_SSH)
    val CLI_REMOVED_NOTICE_SSH get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_SSH, StringsSettingsEn.CLI_REMOVED_NOTICE_SSH)

    // ---- 设置 → CLI：外置 OCR / LaTeX（1.7.5）----
    val CLI_DETAIL_OCR_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_WHAT, StringsSettingsEn.CLI_DETAIL_OCR_WHAT)
    val CLI_DETAIL_OCR_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_CAN_DO, StringsSettingsEn.CLI_DETAIL_OCR_CAN_DO)
    val CLI_DETAIL_OCR_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_ENTRY, StringsSettingsEn.CLI_DETAIL_OCR_ENTRY)
    val CLI_DETAIL_OCR_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_LIMITS, StringsSettingsEn.CLI_DETAIL_OCR_LIMITS)
    val CLI_DETAIL_OCR_PYTHON get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_PYTHON, StringsSettingsEn.CLI_DETAIL_OCR_PYTHON)
    val CLI_DETAIL_OCR_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_SWITCH, StringsSettingsEn.CLI_DETAIL_OCR_SWITCH)
    val CLI_DETAIL_OCR_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_OCR_SIZE, StringsSettingsEn.CLI_DETAIL_OCR_SIZE)
    val CLI_INSTALL_DESC_OCR get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_OCR, StringsSettingsEn.CLI_INSTALL_DESC_OCR)
    val CLI_REMOVE_DESC_OCR get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_OCR, StringsSettingsEn.CLI_REMOVE_DESC_OCR)
    val CLI_REMOVED_NOTICE_OCR get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_OCR, StringsSettingsEn.CLI_REMOVED_NOTICE_OCR)
    val CLI_DETAIL_LATEX_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_WHAT, StringsSettingsEn.CLI_DETAIL_LATEX_WHAT)
    val CLI_DETAIL_LATEX_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_CAN_DO, StringsSettingsEn.CLI_DETAIL_LATEX_CAN_DO)
    val CLI_DETAIL_LATEX_ENTRY get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_ENTRY, StringsSettingsEn.CLI_DETAIL_LATEX_ENTRY)
    val CLI_DETAIL_LATEX_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_LIMITS, StringsSettingsEn.CLI_DETAIL_LATEX_LIMITS)
    val CLI_DETAIL_LATEX_PYTHON get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_PYTHON, StringsSettingsEn.CLI_DETAIL_LATEX_PYTHON)
    val CLI_DETAIL_LATEX_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_SWITCH, StringsSettingsEn.CLI_DETAIL_LATEX_SWITCH)
    val CLI_DETAIL_LATEX_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_LATEX_SIZE, StringsSettingsEn.CLI_DETAIL_LATEX_SIZE)
    val CLI_INSTALL_DESC_LATEX get() = uiText(StringsSettingsTable.CLI_INSTALL_DESC_LATEX, StringsSettingsEn.CLI_INSTALL_DESC_LATEX)
    val CLI_REMOVE_DESC_LATEX get() = uiText(StringsSettingsTable.CLI_REMOVE_DESC_LATEX, StringsSettingsEn.CLI_REMOVE_DESC_LATEX)
    val CLI_REMOVED_NOTICE_LATEX get() = uiText(StringsSettingsTable.CLI_REMOVED_NOTICE_LATEX, StringsSettingsEn.CLI_REMOVED_NOTICE_LATEX)

    // ---- Pandoc（外置）的离线默认（1.7.7）----
    val CLI_NAME_PANDOC get() = uiText(StringsSettingsTable.CLI_NAME_PANDOC, StringsSettingsEn.CLI_NAME_PANDOC)
    val CLI_SUMMARY_PANDOC get() = uiText(StringsSettingsTable.CLI_SUMMARY_PANDOC, StringsSettingsEn.CLI_SUMMARY_PANDOC)
    val CLI_LICENSE_PANDOC get() = uiText(StringsSettingsTable.CLI_LICENSE_PANDOC, StringsSettingsEn.CLI_LICENSE_PANDOC)
    val CLI_MEMORY_ADVICE_PANDOC get() = uiText(StringsSettingsTable.CLI_MEMORY_ADVICE_PANDOC, StringsSettingsEn.CLI_MEMORY_ADVICE_PANDOC)
    val CLI_DETAIL_PANDOC_WHAT get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_WHAT, StringsSettingsEn.CLI_DETAIL_PANDOC_WHAT)
    val CLI_DETAIL_PANDOC_CAN_DO get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_CAN_DO, StringsSettingsEn.CLI_DETAIL_PANDOC_CAN_DO)
    val CLI_DETAIL_PANDOC_LIMITS get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_LIMITS, StringsSettingsEn.CLI_DETAIL_PANDOC_LIMITS)
    val CLI_DETAIL_PANDOC_PDF get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_PDF, StringsSettingsEn.CLI_DETAIL_PANDOC_PDF)
    val CLI_DETAIL_PANDOC_SWITCH get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_SWITCH, StringsSettingsEn.CLI_DETAIL_PANDOC_SWITCH)
    val CLI_DETAIL_PANDOC_SIZE get() = uiText(StringsSettingsTable.CLI_DETAIL_PANDOC_SIZE, StringsSettingsEn.CLI_DETAIL_PANDOC_SIZE)
    val CLI_REINSTALL_BUTTON get() = uiText(StringsSettingsTable.CLI_REINSTALL_BUTTON, StringsSettingsEn.CLI_REINSTALL_BUTTON)
    val CLI_REINSTALL_CONFIRM_TITLE get() = uiText(StringsSettingsTable.CLI_REINSTALL_CONFIRM_TITLE, StringsSettingsEn.CLI_REINSTALL_CONFIRM_TITLE)
    val CLI_REINSTALL_CONFIRM_DESC get() = uiText(StringsSettingsTable.CLI_REINSTALL_CONFIRM_DESC, StringsSettingsEn.CLI_REINSTALL_CONFIRM_DESC)

    // ---- 设置 → 外观：美术风格（1.7.7：时尚涂鸦 / 水彩极简）----
    val APPEARANCE_ART_STYLE get() = uiText(StringsSettingsTable.APPEARANCE_ART_STYLE, StringsSettingsEn.APPEARANCE_ART_STYLE)
    val APPEARANCE_ART_STYLE_DESCRIPTION get() = uiText(StringsSettingsTable.APPEARANCE_ART_STYLE_DESCRIPTION, StringsSettingsEn.APPEARANCE_ART_STYLE_DESCRIPTION)
    val APPEARANCE_ART_STYLE_DOODLE get() = uiText(StringsSettingsTable.APPEARANCE_ART_STYLE_DOODLE, StringsSettingsEn.APPEARANCE_ART_STYLE_DOODLE)
    val APPEARANCE_ART_STYLE_WATERCOLOR get() = uiText(StringsSettingsTable.APPEARANCE_ART_STYLE_WATERCOLOR, StringsSettingsEn.APPEARANCE_ART_STYLE_WATERCOLOR)
}
