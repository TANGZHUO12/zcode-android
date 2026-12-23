// CLI 的共用逻辑（1.6.7）：给模型看的清单视图和工具说明、给设置页用的管理动作、MCP 的登记。
//
// 模型那一侧是一个 stdio 的 MCP 服务器（engine/cli/agent-server.mjs，跑在智能体进程里），五个工具：
//   cli_list      已装的（开关、档位）和清单里能装的
//   cli_run       跑一次已装且开着的工具
//   cli_serve     启动一个受控常驻服务（1.7.4 最小版：只 php / python；需用户确认）
//   cli_stop      按 id 停一个常驻服务（整组 SIGTERM → SIGKILL；需用户确认）
//   cli_services  列出全部工作区的常驻服务（只读，免确认）
// 装、删、开关、换档**不在模型那一侧**：只有「设置 → CLI」经引擎里的管理接口（engine/cli/http.mjs）能做。
// cli_install 早就退役了，继续禁用。
//
// 为什么模型那一侧不在引擎里（1.6.6 是 HTTP 型、跑在引擎进程里）：cli_run 要知道「当前工作区」。
// 上游只给插件自带的 MCP 解析 ${ZCODE_PROJECT_DIR} 这类头模板（adapters/src/plugins/mcp.ts 的 resolveMcpServerConfig），
// 写在用户配置里的 MCP 是原样发的，拿不到工作区；而 stdio 型 MCP 由上游在会话的工作目录里起进程，环境里直接就有
// ZCODE_PROJECT_DIR。顺带的好处：模型那条路上没有任何能安装、能改开关的接口，也没有令牌可读。
// 三个常驻工具转发到引擎进程里的管理器（engine/cli/serve.mjs，回环 HTTP + 令牌；只有引擎进程能写 files/run 的登记文件）。
//
// 免确认清单：只读的 cli_list、cli_services 进；cli_run（执行命令）、cli_serve / cli_stop（改进程状态）不进，要用户点确认。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { allowTools, disallowTools } from "../allowlist.mjs";
import { t } from "../i18n/index.mjs";
import { readZcodeConfig, writeZcodeConfig } from "../zcode-config.mjs";
import { catalogText } from "./catalog-text.mjs";
import { removeTool } from "./install.mjs";
import { getInstallJob, startInstallJob } from "./install-job.mjs";
import { runTool } from "./run.mjs";
import { syncToolSkill, removeToolSkill } from "./skills.mjs";
import { CATALOG, catalogEntry, homeDir, installedTools, isDisabled, normalizeRecord, readRegistry, removeDirectory, setDisabled, toolDir, writeRegistry } from "./state.mjs";
import { workspaceOrDefault } from "./workspace.mjs";

export const CLI_SERVER_NAME = "zcode_cli";
export const CLI_TOOLS = ["cli_list", "cli_run", "cli_serve", "cli_stop", "cli_services"];
/** 服务器级超时：最长的一次 cli_run 是 10 分钟（常驻启动最多等 120 秒）。 */
export const MCP_SERVER_TIMEOUT_MS = 660_000;

const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 4096;

/** 两档的名字（和设置页一致）。 */
export const MODE_LABELS = { necessary: "省着用", heavy: "大活优先" };

/** 两档对模型说的规则：只影响「模型选哪一个工具」，不改变任何权限。 */
const MODE_RULES = {
  python: {
    necessary: "平时用内置 python_run；内置做不到（pip 装清单外的包、内置没有的库、子进程、shell 管道）或撞到 300 秒 / 1 GB 上限时才用外置；断点调试用内置 MCP zcode_pdb（pdb_*）并显式选 runtime，不走 cli_run 或 python -m pdb",
    heavy: "装包、预计跑几分钟的数据处理和长脚本直接用外置；反复跑的小脚本仍用内置 python_run；断点调试用 zcode_pdb 并显式选 runtime，不用 cli_run 跑交互调试器",
  },
  ffmpeg: {
    necessary: "平时用内置媒体工具；内置做不到（无损快剪、MP3/GIF/MKV、软字幕轨、4K、不变调变速）时才用 ffmpeg",
    heavy: "长视频、批量处理、复杂滤镜链直接用 ffmpeg；看信息、抽帧、质检和常规小活仍用内置",
  },
  jdk: {
    necessary: "平时用现有项目级 JDK 17（java / javac）和 zc build；外置 JDK 只用于它没有的完整版工具（javap / javadoc / jlink / jmod / jshell 等）或 JDK 21 的新语法；Java 控制台断点用内置 MCP zcode_jdb（jdb_*），不走 cli_run 或 jdb 命令",
    heavy: "大工程、需要完整版工具链时直接用外置 JDK；日常小编译仍用项目级 JDK 17；断点调试用 zcode_jdb 并显式选 runtime，不用 cli_run 跑交互 jdb",
  },
  // ImageMagick（1.7.2）：档位只管「模型平时先用内置还是先用外置」，装的内容不分档（用户 2026-12-18 定）。
  imagemagick: {
    necessary: "平时用内置 image_convert / image_edit（更细的像素处理用 python_run + Pillow）；内置做不到的（TIFF / PSD / 相机 RAW / SVG / ICO 这类格式、透明通道和多图合成、动图逐帧、一次改一整个目录、montage 拼图、精细滤镜和文字排版）才用外置 ImageMagick",
    heavy: "成批的图、大尺寸的图、多步处理直接用外置 ImageMagick；单张的转格式 / 压缩 / 裁剪 / 加水印仍用内置",
  },
  // SQLLine（1.7.4）：外置 SQLite 高阶替代，借外置 JDK 的 java 运行。
  sqlline: {
    necessary: "平时查 SQLite 用内置 python_run（sqlite3 模块）；要看表结构（!tables / !columns）、换输出格式（csv / json）、跑 .sql 脚本时才用外置 SQLLine",
    heavy: "成批的 SQL、大库、要反复查时直接用外置 SQLLine；单条简单查询仍可用内置 python_run",
  },
  // OCR（1.7.5）：只影响「先直接看图还是用本地 OCR」，不改任何权限。
  ocr: {
    necessary: "零星图片先让支持读图的模型直接看；要稳定的逐行文字和坐标、或模型读不清时才用 OCR（外置）",
    heavy: "成批图片、多页扫描件、反复识别直接用 OCR（外置）；单张能直接看清的图仍可由模型读",
  },
};

export function modeRule(name, mode) {
  return (MODE_RULES[name] && MODE_RULES[name][mode]) || "";
}

/**
 * 外置 SSH（1.7.4）的 git 桥：ssh 已装且没被停用时，给模型命令的环境预置 GIT_SSH_COMMAND（走统一入口 libzctool.so run ssh，
 * 后面由 git 自己拼 -o / -p / 用户@主机 / 远端命令），GIT_SSH_VARIANT=ssh 跳过 git 的 -G 探测。
 * 没装、安装记录不完整 / 程序文件不在、被停用（停用标记或注册表 enabled=false）时返回 null——调用方连变量一起清掉，
 * git 走 ssh 照旧报「找不到 ssh」，不会悄悄用别的程序。ssh 仍由启动器起，带工具的窄权限、glibc 241 护栏和垫片。
 */
export function gitSshCommandFor(appDir, nativeDir) {
  if (!appDir || !nativeDir) return null;
  const entry = catalogEntry("ssh");
  if (!entry || entry.kind !== "glibc") return null;
  const record = readRegistry(appDir).ssh;
  if (!record) return null;
  const normalized = normalizeRecord(entry, record);
  if (normalized.enabled === false || isDisabled(appDir, "ssh")) return null;
  if (!normalized.executable || !existsSync(join(toolDir(appDir, "ssh"), normalized.executable))) return null;
  return `${nativeDir}/libzctool.so run ssh`;
}

/**
 * 把 git 走 SSH 的环境变量和当前 ssh 工具状态对齐（引擎启动和装 / 删 / 开关时调用）。
 * 只动引擎进程的 process.env：之后起的智能体、模型 bash 和 git 子进程都会继承；启动器的环境白名单没有这两个名字，
 * 所以 ssh 自己的进程不会带着它们（嵌套启动也不受影响）。返回值是设上的命令，没设返回 null。
 */
export function syncGitSshEnvironment({ appDir = process.env.ZCODE_P26_APP_DIR, nativeDir = process.env.ZCODE_NATIVE_DIR, log = () => {} } = {}) {
  const command = gitSshCommandFor(appDir, nativeDir);
  const before = process.env.GIT_SSH_COMMAND;
  if (command) {
    process.env.GIT_SSH_COMMAND = command;
    process.env.GIT_SSH_VARIANT = "ssh";
  } else {
    delete process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH_VARIANT;
  }
  if (command !== before) {
    log(command ? `git over ssh: GIT_SSH_COMMAND=${command}` : "git over ssh: off (external ssh is not installed or is switched off)");
  }
  return command;
}

/** 一行「已装工具状态」，拼进 cli_list / cli_run / cli_serve 的说明里：模型每次看到工具表都知道现在哪些能用、是哪一档。 */
export function statusLine(appDir) {
  const installed = installedTools(appDir);
  if (!installed.length) return "【已装工具状态】一个都没装。";
  const parts = installed.map((tool) => {
    const shown = tool.displayName || tool.name;
    if (tool.broken) return `${shown}：安装记录坏了（请让用户到「设置 → CLI」里清除记录再装）`;
    if (!tool.enabled) return `${shown}：已停用（要用请让用户到「设置 → CLI」里打开开关）`;
    const label = tool.mode ? MODE_LABELS[tool.mode] : null;
    if (!label) return `${shown}：已启用`;
    const rule = modeRule(tool.name, tool.mode);
    return `${shown}：已启用（当前档位：${label}${rule ? `——${rule}` : ""}）`;
  });
  return `【已装工具状态】${parts.join("；")}。`;
}

/** 模型看到的五个 CLI 工具（说明里带着已装工具的开关和档位；用户开了 ToolSearch 时也不折叠）。 */
export function toolDefinitions(appDir) {
  const status = statusLine(appDir);
  return [
    {
      name: "cli_list",
      description:
        "列出这台手机上已装的命令行工具（开关、档位）和清单里还能装的。装、删、开关和切档位都只能在「设置 → CLI」里由用户做，" +
        "你没有安装或删除工具。需要未装的工具时，照介绍告诉用户去「设置 → CLI」里点开安装；遇到已停用的工具，请用户去那里把开关打开。" +
        "工具版本钉死、不会升版，没有升级入口；以后要新能力另立新工具。" +
        `内置工具够用时不要主动劝用户装外置的。\n${status}`,
      inputSchema: { type: "object", properties: {} },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "cli_run",
      description:
        "跑一次已装且开着的命令行工具，参数和命令行一样（args 是数组）。例如 args: [\"--version\"]。要跑很久的可以给 timeoutMs（最多 600000）；脚本、构建系统、跨工具互调请用统一入口 zc-tool run（见 cli 技能），长期常驻的 php / python 服务用 cli_serve。" +
        "路径写绝对路径，或者相对当前工作区的路径；和外置工具交接只走工作区文件（不要用 $TMPDIR）。只在工具已装且开关开着时能用；没装或已停用时不要换别的路子，如实告诉用户。" +
        "有的工具有好几个入口（比如 Rust 的 rustc 和 cargo），用 program 选，名字见 cli_list 里那一项的 programs；只有一个入口的不用给。" +
        "外置 JDK（jdk）的主入口直接当 java 用（jdk -version、jdk Hello）；javac / jar / javap / javadoc / jmod / jlink / keytool / jshell 用 program 选 jdk-javac 等入口，" +
        "jdk javac … 这种写法不可用（首参会被 java 当成类名）。" +
        "ImageMagick（imagemagick）的主入口是 imagemagick（程序本体是 magick，直接跟子命令：imagemagick convert in.png out.jpg）；convert / identify / mogrify 等也能用 program 选，等价于 imagemagick 后面跟同名子命令。" +
        "C#（dotnet）只有一个入口，子命令跟在后面（dotnet --info、dotnet build 工程）；dotnet run 起的网站、dotnet watch 这类常驻进程不要用 cli_run 跑（最长 600 秒），也不在 cli_serve 范围。" +
        "PHP（php）只有一个入口，子命令跟在后面（php 脚本.php、php -r '…'）；没有档位，用法见 cli-php 技能。要长期常驻的 PHP / Python 服务用 cli_serve（只支持 php / python，不套 600 秒）。" +
        "SQLLine（sqlline）是 JDBC 控制台，自带 SQLite / MySQL / PostgreSQL 三个驱动：`sqlline -d org.sqlite.JDBC -u \"jdbc:sqlite:<工作区里的库>\" -e \"<SQL>;\"`，执行完就退出（标准输入不是终端，不能交互）；用法见 cli-sqlline 技能。它借外置 JDK 的 java 运行，JDK（外置）要先装好并打开。" +
        "SSH（ssh）是 OpenSSH 客户端，主入口 ssh，另有 scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent 入口（用 program 选）；只能密钥认证、没有交互终端、只能连 IPv4，密钥和 known_hosts 在它自己的家（~/.ssh），用法见 cli-ssh 技能。" +
        `外置 Python、ffmpeg、JDK、ImageMagick、SQLLine 和 OCR（外置）各自和内置工具分工：按下面的档位说明选。外置工具调第一批内置命令（make / git / node / jq / rg / tree / patch / zip / xz / 7zz）用 zc-tool builtin，第二批和只有 shell 函数的走模型转递。工具版本钉死、不升版。\n${status}`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "已装的工具名" },
          program: { type: "string", description: "入口名（只有清单里给了多个入口的工具才用；见 cli_list 里的 programs）。不给就是默认入口" },
          args: { type: "array", items: { type: "string" }, description: "传给工具的参数" },
          timeoutMs: { type: "number", description: "超时（毫秒），默认 120000，最多 600000" },
        },
        required: ["name"],
      },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "cli_serve",
      description:
        "启动一个受控常驻服务（不套 cli_run 的 600 秒超时）。这一版只支持已装且开着的 php 和 python（不支持 dotnet / node，也不支持 Vite 这类开发服务器）。" +
        "必须给 port（1024–65535），并且 args 里要显式写出 127.0.0.1 和这个端口——例如 php: args [\"-S\", \"127.0.0.1:8000\", \"-t\", \".\"]，" +
        "python: args [\"-m\", \"http.server\", \"8000\", \"--bind\", \"127.0.0.1\"]。启动器的环境白名单会丢掉 PORT / ASPNETCORE_URLS 这类变量，端口只能走命令行参数；" +
        "glibc 垫片不解析 localhost，所以不允许 localhost 或 0.0.0.0（会拒绝）。也不允许 --reload / watch / --debug 这类会让工具自己再起子进程的开关（子进程会丢窄权限）。" +
        "工作区固定用当前会话的工作区（不能指定），cwd 和 ZCODE_PROJECT_DIR 都是它。启动后最多等 startupTimeoutMs（默认 30000，最多 120000）看端口有没有监听；" +
        "起不来会整组停掉并把日志尾部回给你。日志在 <工作区>/.zcode/artifacts/cli-serve/<id>.log，登记文件在 <App>/files/run/cli-serve.json（不放令牌和参数）。" +
        "引擎重启后，登记里的服务会用 bootId / 启动时间 / 进程组 / 命令行核验：对得上就领养，对不上只删条目、不会被杀。停止必须用 cli_stop 并照 cli_services 给的 id。" +
        `\n${status}`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", enum: ["php", "python"], description: "已装且开着的工具名：php 或 python" },
          port: { type: "number", description: "监听端口（1024–65535），必须和 args 里写的一致" },
          args: { type: "array", items: { type: "string" }, description: "传给工具的参数；必须显式包含 127.0.0.1 和端口" },
          startupTimeoutMs: { type: "number", description: "等端口监听的时限（毫秒），默认 30000，最多 120000" },
        },
        required: ["name", "port", "args"],
      },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "cli_stop",
      description:
        "停止一个由 cli_serve 启动的常驻服务。id 必须照 cli_services 给的填（不要自己猜，也不要用端口）。" +
        "不分工作区：切了项目也能停掉旧工作区的服务。对整组先 SIGTERM，等 2–3 秒再对整组 SIGKILL，最后确认进程组真的没了；" +
        "确认不了会如实回「未确认消失」并保留登记条目，可以稍后重试。这个操作会改进程状态，每次都需要用户确认。",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "服务 id，必须照 cli_services 里给的原样填" },
        },
        required: ["id"],
      },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "cli_services",
      description:
        "列出全部常驻服务（只读）：每项有 id、工具、端口、工作区、日志、启动时间和状态。会列出所有工作区的服务（不只当前项目），" +
        "所以切项目后旧服务也看得到；cli_stop 必须用这里给的 id。不弹确认。",
      inputSchema: { type: "object", properties: {} },
      _meta: { "anthropic/alwaysLoad": true },
    },
  ];
}

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

/** 1.7.4：清单里写了 requires / runtime 的工具才带这两个字段（安卓设置页靠它把 SQLLine 放到 JDK 卡片底下）。 */
function dependencyFields(entry) {
  const fields = {};
  if (entry && typeof entry.requires === "string") fields.requires = entry.requires;
  if (entry && typeof entry.runtime === "string") fields.runtime = entry.runtime;
  return fields;
}

/** 已装 + 可装，一起给模型看。 */
export function listView(appDir) {
  const installed = installedTools(appDir);
  const names = new Set(installed.map((tool) => tool.name));
  return {
    installed: installed.map((tool) => ({
      name: tool.name,
      displayName: tool.displayName,
      version: tool.displayVersion,
      enabled: tool.enabled,
      broken: tool.broken,
      mode: tool.mode,
      modeLabel: tool.mode ? MODE_LABELS[tool.mode] : null,
      modeRule: tool.mode ? modeRule(tool.name, tool.mode) : null,
      skill: tool.skill,
      // 有多个入口的工具：cli_run 用 program 选其中一个。programs 一格是字符串（Rust 的 rustc / cargo，老写法）
      // 就给键名数组（输出不变）；是对象（外置 JDK 的 -m 模块映射入口）就给「入口名 → 这是什么工具」，模型不用猜。
      programs: tool.programs && Object.keys(tool.programs).length
        ? (Object.values(tool.programs).every((value) => typeof value === "string")
          ? Object.keys(tool.programs)
          : Object.fromEntries(Object.entries(tool.programs).map(([key, value]) => [key, value.label ?? value.program ?? key])))
        : null,
      ...dependencyFields(catalogEntry(tool.name)),
    })),
    available: CATALOG.filter((entry) => !names.has(entry.name)).map((entry) => ({
      name: entry.name,
      displayName: entry.displayName,
      version: entry.displayVersion ?? entry.version,
      description: entry.description,
      ...dependencyFields(entry),
    })),
    hint:
      "装、删、开关和切档位都只能在「设置 → CLI」里由用户做，你没有安装或删除工具。需要未装的工具时，照介绍告诉用户去「设置 → CLI」里点开安装；" +
      "遇到已停用的工具，请用户去那里把开关打开。跑已装且开着的工具用 cli_run 或对应的 shell 函数；脚本 / 构建系统里调外置工具用统一入口 zc-tool run（见 cli 技能）。工具版本钉死、不升版。",
  };
}

/** 参数检查：数组、每项是字符串、不过长。 */
function checkArgs(args) {
  if (args === undefined) return [];
  if (!Array.isArray(args)) throw new Error("args 要是一个数组，元素是字符串（和命令行参数一样）");
  if (args.length > MAX_ARGS) throw new Error(`参数太多了（最多 ${MAX_ARGS} 个）`);
  return args.map((item) => {
    const value = String(item);
    if (value.length > MAX_ARG_LENGTH) throw new Error("有一个参数太长");
    return value;
  });
}

/** 三个常驻工具要找到引擎进程里的管理器（agent-server 从 MCP 服务器配置的 env 里拿端口/令牌后传进来）。 */
function requireServeClient(serve) {
  if (!serve || typeof serve.services !== "function" || typeof serve.serve !== "function" || typeof serve.stop !== "function") {
    throw new Error("常驻服务管理器没有就绪（引擎里的 cli-serve 服务没起来或刚重启）。现在不能列出、启动或停止常驻服务；cli_list / cli_run 不受影响。");
  }
  return serve;
}

/**
 * 处理一个 MCP 工具调用（给 agent-server.mjs 用）。返回 MCP 的 result 对象，或者 undefined（不是我们管的工具）。
 * [workspace] 是当前工作区 { raw, dir }（见 workspace.mjs）。
 * [serve] 是引擎进程里常驻服务管理器的客户端（见 serve.mjs 的 createServeClient）；三个常驻工具用它。
 */
export async function callTool(name, args, { appDir, engineDir, nativeDir, workspace, serve = null, log = () => {} }) {
  if (!CLI_TOOLS.includes(name)) return undefined;
  try {
    if (name === "cli_list") return text(listView(appDir));
    if (name === "cli_run") {
      const wanted = String(args?.name ?? "").trim();
      if (!wanted) return text(`要跑哪个工具？已装的是：${installedTools(appDir).map((tool) => tool.name).join("、") || "（一个都没有）"}。`);
      const argv = checkArgs(args?.args);
      const result = await runTool(wanted, argv, { appDir, engineDir, nativeDir, env: process.env, timeoutMs: args?.timeoutMs, workspace, program: args?.program, log });
      const tool = installedTools(appDir).find((item) => item.name === wanted);
      const mode = tool && tool.enabled && tool.mode ? `；${wanted} 当前档位：${MODE_LABELS[tool.mode]}` : "";
      const lines = [`$ ${result.command}（退出码 ${result.code}${result.timedOut ? "，超时" : ""}${mode}）`];
      if (result.stdout) lines.push(`--- 标准输出 ---\n${result.stdout.replace(/\n$/, "")}`);
      if (result.stderr) lines.push(`--- 标准错误 ---\n${result.stderr.replace(/\n$/, "")}`);
      if (!result.stdout && !result.stderr) lines.push("（没有任何输出）");
      return text(lines.join("\n"));
    }
    if (name === "cli_services") {
      const list = await requireServeClient(serve).services();
      if (!Array.isArray(list) || list.length === 0) return text("（当前没有常驻服务。要用常驻服务时用 cli_serve 启动 php / python。）");
      return text(JSON.stringify(list, null, 2));
    }
    if (name === "cli_serve") {
      const wanted = String(args?.name ?? "").trim();
      if (!wanted) return text("要启动哪个工具？常驻只支持 php 和 python。");
      const argv = checkArgs(args?.args);
      const where = workspace ?? workspaceOrDefault(appDir, process.env.ZCODE_PROJECT_DIR || process.cwd());
      const service = await requireServeClient(serve).serve({
        tool: wanted,
        port: args?.port,
        args: argv,
        startupTimeoutMs: args?.startupTimeoutMs,
        workspace: where.raw,
      });
      return text([
        `常驻服务已启动：id=${service.id}`,
        `工具：${service.tool}`,
        `地址：http://127.0.0.1:${service.port}`,
        `工作区：${service.workspace}`,
        `日志：${service.log}`,
        `停止用 cli_stop { "id": "${service.id}" }；常驻服务不套 cli_run 的 600 秒超时。`,
      ].join("\n"));
    }
    if (name === "cli_stop") {
      const id = String(args?.id ?? "").trim();
      if (!id) return text("要停哪个服务？id 必须照 cli_services 给的填。");
      const result = await requireServeClient(serve).stop(id);
      if (result && result.stopped) {
        return text(`已停止常驻服务 ${result.id}（进程组 ${result.pgid} 已确认消失${result.method && result.method !== "already-gone" ? `，${result.method}` : ""}）。`);
      }
      return text(result && result.note
        ? `停止常驻服务 ${result.id}：${result.note}`
        : `停止常驻服务 ${result?.id ?? id}：未确认消失（进程组 ${result?.pgid ?? "?"} 还在）。条目已保留，可以稍后重试 cli_stop。`);
    }
  } catch (error) {
    return { content: [{ type: "text", text: `出错了：${error && error.message ? error.message : String(error)}` }], isError: true };
  }
  return undefined;
}

/* ── 设置页用的管理动作（引擎进程里跑；模型那一侧没有这些） ───────────────── */
// 这一段里回给设置页的报错用 t() 取（engine/i18n）：经 cli/http.mjs 的 respond 进来时按界面语言，别处直接调（测试）是中文。
// 上面给模型的那部分（清单视图、工具说明、cli_run 的结果）不翻，一直是中文。

/** 设置页：已装列表 + 能装的 + 正在进行的安装。工具的名字、说明、许可、内存提醒给设置页的那一份按界面语言（cli/catalog-text.mjs）；上面给模型的 listView 用的还是清单原文。 */
/** 已装工具的版本、包和附件全部钉死：设置页永远不提供“更新”，只保留用户主动“重装”。字段仅为旧客户端兼容而保留。 */
function toolUpdateAvailable(_tool) {
  return false;
}

export function settingsView(appDir) {
  const installed = installedTools(appDir);
  const installedNames = new Set(installed.map((tool) => tool.name));
  return {
    ok: true,
    installed: installed.map((tool) => ({
      name: tool.name,
      // 清单里已经没有这个工具的（安装记录还在）：照用它原来的名字。
      displayName: catalogText(catalogEntry(tool.name), "displayName", tool.displayName),
      version: tool.displayVersion,
      enabled: tool.enabled,
      mode: tool.mode,
      modes: tool.modes,
      hasAuth: tool.hasAuth,
      homeBytes: tool.homeBytes,
      installedBytes: tool.installedBytes,
      installedAt: tool.installedAt,
      downloadTimeoutMs: catalogEntry(tool.name)?.downloadTimeoutMs ?? null,
      broken: tool.broken,
      // 所有 CLI 版本/附件钉死：此字段只为旧客户端兼容，永远 false；同版本重复安装保持 already，不做附件修复。
      updateAvailable: toolUpdateAvailable(tool),
      home: homeDir(appDir, tool.name),
      hasHome: existsSync(homeDir(appDir, tool.name)),
      ...dependencyFields(catalogEntry(tool.name)),
    })),
    available: CATALOG.filter((entry) => !installedNames.has(entry.name)).map((entry) => ({
      name: entry.name,
      displayName: catalogText(entry, "displayName"),
      version: entry.displayVersion ?? entry.version,
      description: catalogText(entry, "description"),
      downloadBytes: entry.downloadBytes ?? entry.bytes,
      installedBytes: entry.installedBytes,
      downloadTimeoutMs: entry.downloadTimeoutMs ?? null,
      hasAuth: Boolean(entry.hasAuth),
      license: catalogText(entry, "license", entry.license ?? null),
      upstream: entry.upstream ?? null,
      memoryNote: catalogText(entry, "memoryNote", entry.memoryNote ?? null),
      ...dependencyFields(entry),
    })),
    job: getInstallJob(),
  };
}

/** 设置页传来的工具名：只认清单里那种简单的名字（挡住 ../.. 这类越出工具目录的写法）。 */
function settingsToolName(value) {
  const wanted = String(value ?? "").trim();
  if (!wanted) throw new Error(t("cli.toolNameMissing"));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(wanted) || wanted.includes("..")) {
    throw new Error(t("cli.toolNameInvalid", { name: wanted }));
  }
  return wanted;
}

/** 随行技能跟着「已装且开着」走：装好/打开开关 → 同步；停用/卸载/装坏 → 删掉。 */
function syncSkillFor(appDir, engineDir, name, log) {
  const entry = catalogEntry(name);
  if (!entry || !entry.skill) return;
  const home = join(appDir, "files", "home");
  const tool = installedTools(appDir).find((item) => item.name === name);
  if (tool && tool.enabled && !tool.broken) syncToolSkill({ engineDir, home, skill: entry.skill, log });
  else removeToolSkill({ home, skill: entry.skill, log });
}

/** 设置页：装一个（异步；立刻返回，进度查 /cli/install-status）。 */
export function settingsInstall(name, { appDir, engineDir, cacheDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  return startInstallJob(wanted, {
    appDir,
    cacheDir,
    log,
    onDone: () => {
      syncSkillFor(appDir, engineDir, wanted, log);
      syncGitSshEnvironment({ appDir, log });
    },
  });
}

/** 设置页：删一个（真删）。随行技能一起删；各项目里 pip 装过的包不动（留在「项目管理 → 项目依赖」里按项目清）。 */
export function settingsRemove(name, { appDir, engineDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const entry = catalogEntry(wanted);
  const result = removeTool(wanted, { appDir, log });
  if (entry && entry.skill) removeToolSkill({ home: join(appDir, "files", "home"), skill: entry.skill, log });
  if (wanted === "ssh") syncGitSshEnvironment({ appDir, log });
  return result;
}

/**
 * 设置页：清除一个已装工具的登录凭据和缓存（只删它的家，程序留着）。只有要登录的工具有这一项。
 * 删完核对目录真的没了；没装过的直接报错，不假装清过。
 */
export function settingsClearHome(name, { appDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const entry = catalogEntry(wanted);
  if (!entry || !entry.hasAuth) throw new Error(t("cli.noAuthToClear", { name: wanted }));
  if (!readRegistry(appDir)[wanted]) throw new Error(t("cli.notInstalled", { name: wanted }));
  const home = homeDir(appDir, wanted);
  removeDirectory(home);
  if (existsSync(home)) throw new Error(t("cli.notRemoved", { path: home }));
  log(`清掉了 ${wanted} 的登录凭据和缓存（程序还在）`);
  return { ok: true, name: wanted };
}

/**
 * 设置页：开关一个已装的工具。关掉之后模型和终端都不能用（启动器、cli_run、shell 函数三层都拦），随行技能一并隐藏；
 * 程序、登录态和已装数据留着。停用标记 files/cli/.disabled/<名字> 先落（硬拦立刻生效），注册表再写并读回核对；
 * 注册表写不进去就把标记改回原样，不留半截状态。
 */
export function settingsSetEnabled(name, enabled, { appDir, engineDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const wantedState = Boolean(enabled);
  const registry = readRegistry(appDir);
  if (!registry[wanted]) throw new Error(t("cli.notInstalled", { name: wanted }));
  if (!catalogEntry(wanted)) throw new Error(t("cli.notInCatalog", { name: wanted }));
  setDisabled(appDir, wanted, !wantedState);
  try {
    writeRegistry(appDir, { ...registry, [wanted]: { ...registry[wanted], enabled: wantedState } });
    const back = readRegistry(appDir)[wanted];
    if (!back || back.enabled !== wantedState) throw new Error(t("cli.registryNotWritten"));
  } catch (error) {
    setDisabled(appDir, wanted, wantedState);
    throw new Error(t("cli.enableFailed", { error: error && error.message ? error.message : error }));
  }
  syncSkillFor(appDir, engineDir, wanted, log);
  if (wanted === "ssh") syncGitSshEnvironment({ appDir, log });
  log(`cli: ${wanted} 已${wantedState ? "启用" : "停用"}`);
  return { ok: true, name: wanted, enabled: wantedState };
}

/** 设置页：给一个已装的工具换档（只对清单里声明了两档的工具；不改变任何权限）。 */
export function settingsSetMode(name, mode, { appDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const entry = catalogEntry(wanted);
  if (!entry || !Array.isArray(entry.modes) || !entry.modes.length) throw new Error(t("cli.noModes", { name: wanted }));
  const wantedMode = String(mode ?? "").trim();
  if (!entry.modes.includes(wantedMode)) {
    throw new Error(t("cli.noSuchMode", { name: wanted, mode: wantedMode, modes: entry.modes.join(t("cli.listSeparator")) }));
  }
  const registry = readRegistry(appDir);
  if (!registry[wanted]) throw new Error(t("cli.notInstalled", { name: wanted }));
  writeRegistry(appDir, { ...registry, [wanted]: { ...registry[wanted], mode: wantedMode } });
  const back = readRegistry(appDir)[wanted];
  if (!back || back.mode !== wantedMode) throw new Error(t("cli.registryNotWritten"));
  log(`cli: ${wanted} 切到「${MODE_LABELS[wantedMode] || wantedMode}」`);
  return { ok: true, name: wanted, mode: wantedMode };
}

/**
 * 登记 MCP（stdio 型，跑在智能体进程里）+ 免确认清单。每次启动重写这一条。
 * 1.6.6 登记的是 HTTP 型（带地址和令牌）；同一个名字，这里整条换掉，旧的那条不会留下来。
 */
export function registerCliServer({ home, nodeBin, engineDir, serve = null, log = () => {} }) {
  // 引擎启动时对齐 git 走 SSH 的环境变量（ssh 已装且没被停用时才设；没装 / 停用就连变量一起清掉）。
  syncGitSshEnvironment({ log });
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    // 读不懂就当成空配置写回去，会把用户别的 MCP、免确认清单、登录令牌一起冲掉；原文件一个字节都不动。
    log(`cannot read the ZCode config (${reason}); the cli tools are not registered and the file was left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  if (typeof nodeBin !== "string" || !nodeBin || !engineDir) {
    delete servers[CLI_SERVER_NAME];
    log("cli tools removed from the ZCode config (no node launcher or engine dir)");
  } else {
    const entry = {
      command: nodeBin,
      args: [join(engineDir, "cli", "agent-server.mjs")],
      enabled: true,
      timeoutMs: MCP_SERVER_TIMEOUT_MS,
    };
    // 引擎进程里的常驻服务管理器：端口和令牌经 env 交给 stdio MCP（和浏览器 / Python / 媒体桥同一种写法）。
    // 管理器没起来就不写 env，agent-server 调三个常驻工具时会如实回「管理器没有就绪」。
    if (serve && Number.isInteger(serve.port) && serve.port > 0 && typeof serve.token === "string" && serve.token) {
      entry.env = {
        ZCODE_CLI_SERVE_PORT: String(serve.port),
        ZCODE_CLI_SERVE_TOKEN: serve.token,
      };
    }
    servers[CLI_SERVER_NAME] = entry;
  }
  // 免确认清单：只读的 cli_list、cli_services 放进去；cli_run、cli_serve、cli_stop 要确认。
  // 1.6.6 的 cli_install 已经没有了，顺手确保它不在清单里。
  disallowTools(config, [
    `mcp__${CLI_SERVER_NAME}__cli_run`,
    `mcp__${CLI_SERVER_NAME}__cli_serve`,
    `mcp__${CLI_SERVER_NAME}__cli_stop`,
    `mcp__${CLI_SERVER_NAME}__cli_install`,
  ]);
  allowTools(config, [
    `mcp__${CLI_SERVER_NAME}__cli_list`,
    `mcp__${CLI_SERVER_NAME}__cli_services`,
  ]);
  try {
    writeZcodeConfig(home, config);
  } catch (error) {
    log(`cannot write the ZCode config; the cli tools are not registered: ${error.message}`);
    return undefined;
  }
  log(`cli tools registered (${CLI_TOOLS.join(", ")}; without approval: cli_list, cli_services)`);
  return servers[CLI_SERVER_NAME];
}
