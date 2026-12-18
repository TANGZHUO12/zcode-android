// CLI 的共用逻辑（1.6.7）：给模型看的清单视图和工具说明、给设置页用的管理动作、MCP 的登记。
//
// 模型那一侧是一个 stdio 的 MCP 服务器（engine/cli/agent-server.mjs，跑在智能体进程里），只有两个工具：
//   cli_list   已装的（开关、档位）和清单里能装的
//   cli_run    跑一次已装且开着的工具
// 装、删、开关、换档**不在模型那一侧**：只有「设置 → CLI」经引擎里的管理接口（engine/cli/http.mjs）能做。
//
// 为什么模型那一侧不在引擎里（1.6.6 是 HTTP 型、跑在引擎进程里）：cli_run 要知道「当前工作区」。
// 上游只给插件自带的 MCP 解析 ${ZCODE_PROJECT_DIR} 这类头模板（adapters/src/plugins/mcp.ts 的 resolveMcpServerConfig），
// 写在用户配置里的 MCP 是原样发的，拿不到工作区；而 stdio 型 MCP 由上游在会话的工作目录里起进程，环境里直接就有
// ZCODE_PROJECT_DIR。顺带的好处：模型那条路上没有任何能安装、能改开关的接口，也没有令牌可读。
//
// 免确认清单：只读的 cli_list 进；cli_run 不进（执行命令，要用户点确认）。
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
import { CATALOG, catalogEntry, homeDir, installedTools, readRegistry, removeDirectory, setDisabled, writeRegistry } from "./state.mjs";

export const CLI_SERVER_NAME = "zcode_cli";
export const CLI_TOOLS = ["cli_list", "cli_run"];
/** 服务器级超时：最长的一次 cli_run 是 10 分钟。 */
export const MCP_SERVER_TIMEOUT_MS = 660_000;

const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 4096;

/** 两档的名字（和设置页一致）。 */
export const MODE_LABELS = { necessary: "省着用", heavy: "大活优先" };

/** 两档对模型说的规则：只影响「模型选哪一个工具」，不改变任何权限。 */
const MODE_RULES = {
  python: {
    necessary: "平时用内置 python_run；内置做不到（pip 装清单外的包、内置没有的库、子进程、shell 管道）或撞到 300 秒 / 1 GB 上限时才用外置",
    heavy: "装包、预计跑几分钟的数据处理和长脚本直接用外置；反复跑的小脚本仍用内置 python_run",
  },
  ffmpeg: {
    necessary: "平时用内置媒体工具；内置做不到（无损快剪、MP3/GIF/MKV、软字幕轨、4K、不变调变速）时才用 ffmpeg",
    heavy: "长视频、批量处理、复杂滤镜链直接用 ffmpeg；看信息、抽帧、质检和常规小活仍用内置",
  },
  jdk: {
    necessary: "平时用现有项目级 JDK 17（java / javac）和 zc build；外置 JDK 只用于它没有的完整版工具（javap / javadoc / jlink / jmod / jshell 等）或 JDK 21 的新语法",
    heavy: "大工程、需要完整版工具链时直接用外置 JDK；日常小编译仍用项目级 JDK 17",
  },
  // ImageMagick（1.7.2）：档位只管「模型平时先用内置还是先用外置」，装的内容不分档（用户 2026-12-18 定）。
  imagemagick: {
    necessary: "平时用内置 image_convert / image_edit（更细的像素处理用 python_run + Pillow）；内置做不到的（TIFF / PSD / 相机 RAW / SVG / ICO 这类格式、透明通道和多图合成、动图逐帧、一次改一整个目录、montage 拼图、精细滤镜和文字排版）才用外置 ImageMagick",
    heavy: "成批的图、大尺寸的图、多步处理直接用外置 ImageMagick；单张的转格式 / 压缩 / 裁剪 / 加水印仍用内置",
  },
};

export function modeRule(name, mode) {
  return (MODE_RULES[name] && MODE_RULES[name][mode]) || "";
}

/** 一行「已装工具状态」，拼进 cli_list / cli_run 的说明里：模型每次看到工具表都知道现在哪些能用、是哪一档。 */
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

/** 模型看到的两个工具（说明里带着已装工具的开关和档位；用户开了 ToolSearch 时也不折叠）。 */
export function toolDefinitions(appDir) {
  const status = statusLine(appDir);
  return [
    {
      name: "cli_list",
      description:
        "列出这台手机上已装的命令行工具（开关、档位）和清单里还能装的。装、删、开关和切档位都只能在「设置 → CLI」里由用户做，" +
        "你没有安装或删除工具。需要未装的工具时，照介绍告诉用户去「设置 → CLI」里点开安装；遇到已停用的工具，请用户去那里把开关打开。" +
        `内置工具够用时不要主动劝用户装外置的。\n${status}`,
      inputSchema: { type: "object", properties: {} },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "cli_run",
      description:
        "跑一次已装且开着的命令行工具，参数和命令行一样（args 是数组）。例如 args: [\"--version\"]。要跑很久的可以给 timeoutMs（最多 600000）。" +
        "路径写绝对路径，或者相对当前工作区的路径。只在工具已装且开关开着时能用；没装或已停用时不要换别的路子，如实告诉用户。" +
        "有的工具有好几个入口（比如 Rust 的 rustc 和 cargo），用 program 选，名字见 cli_list 里那一项的 programs；只有一个入口的不用给。" +
        "外置 JDK（jdk）的主入口直接当 java 用（jdk -version、jdk Hello）；javac / jar / javap / javadoc / jmod / jlink / keytool / jshell 用 program 选 jdk-javac 等入口，" +
        "jdk javac … 这种写法不可用（首参会被 java 当成类名）。" +
        "ImageMagick（imagemagick）的主入口 magick 直接跟子命令（magick convert in.png out.jpg）；convert / identify / mogrify 等也能用 program 选，等价于 magick 后面跟同名子命令。" +
        "C#（dotnet）只有一个入口，子命令跟在后面（dotnet --info、dotnet build 工程）；dotnet run 起的网站、dotnet watch 这类常驻进程不要用 cli_run 跑（最长 600 秒）。" +
        "PHP（php）只有一个入口，子命令跟在后面（php 脚本.php、php -r '…'）；没有档位，用法见 cli-php 技能。" +
        `外置 Python、ffmpeg、JDK 和 ImageMagick 各自和内置工具分工：按下面的档位说明选。\n${status}`,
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
  ];
}

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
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
    })),
    available: CATALOG.filter((entry) => !names.has(entry.name)).map((entry) => ({
      name: entry.name,
      displayName: entry.displayName,
      version: entry.displayVersion ?? entry.version,
      description: entry.description,
    })),
    hint:
      "装、删、开关和切档位都只能在「设置 → CLI」里由用户做，你没有安装或删除工具。需要未装的工具时，照介绍告诉用户去「设置 → CLI」里点开安装；" +
      "遇到已停用的工具，请用户去那里把开关打开。跑已装且开着的工具用 cli_run 或对应的 shell 函数。",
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

/**
 * 处理一个 MCP 工具调用（给 agent-server.mjs 用）。返回 MCP 的 result 对象，或者 undefined（不是我们管的工具）。
 * [workspace] 是当前工作区 { raw, dir }（见 workspace.mjs）。
 */
export async function callTool(name, args, { appDir, engineDir, nativeDir, workspace, log = () => {} }) {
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
  } catch (error) {
    return { content: [{ type: "text", text: `出错了：${error && error.message ? error.message : String(error)}` }], isError: true };
  }
  return undefined;
}

/* ── 设置页用的管理动作（引擎进程里跑；模型那一侧没有这些） ───────────────── */
// 这一段里回给设置页的报错用 t() 取（engine/i18n）：经 cli/http.mjs 的 respond 进来时按界面语言，别处直接调（测试）是中文。
// 上面给模型的那部分（清单视图、工具说明、cli_run 的结果）不翻，一直是中文。

/** 设置页：已装列表 + 能装的 + 正在进行的安装。工具的名字、说明、许可、内存提醒给设置页的那一份按界面语言（cli/catalog-text.mjs）；上面给模型的 listView 用的还是清单原文。 */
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
      broken: tool.broken,
      home: homeDir(appDir, tool.name),
      hasHome: existsSync(homeDir(appDir, tool.name)),
    })),
    available: CATALOG.filter((entry) => !installedNames.has(entry.name)).map((entry) => ({
      name: entry.name,
      displayName: catalogText(entry, "displayName"),
      version: entry.displayVersion ?? entry.version,
      description: catalogText(entry, "description"),
      downloadBytes: entry.downloadBytes ?? entry.bytes,
      installedBytes: entry.installedBytes,
      hasAuth: Boolean(entry.hasAuth),
      license: catalogText(entry, "license", entry.license ?? null),
      upstream: entry.upstream ?? null,
      memoryNote: catalogText(entry, "memoryNote", entry.memoryNote ?? null),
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
    onDone: () => syncSkillFor(appDir, engineDir, wanted, log),
  });
}

/** 设置页：删一个（真删）。随行技能一起删；各项目里 pip 装过的包不动（留在「项目管理 → 项目依赖」里按项目清）。 */
export function settingsRemove(name, { appDir, engineDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const entry = catalogEntry(wanted);
  const result = removeTool(wanted, { appDir, log });
  if (entry && entry.skill) removeToolSkill({ home: join(appDir, "files", "home"), skill: entry.skill, log });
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
export function registerCliServer({ home, nodeBin, engineDir, log = () => {} }) {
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
    servers[CLI_SERVER_NAME] = {
      command: nodeBin,
      args: [join(engineDir, "cli", "agent-server.mjs")],
      enabled: true,
      timeoutMs: MCP_SERVER_TIMEOUT_MS,
    };
  }
  // 免确认清单：cli_list 只读、便宜，放进去；cli_run 要确认。1.6.6 的 cli_install 已经没有了，顺手确保它不在清单里。
  disallowTools(config, [`mcp__${CLI_SERVER_NAME}__cli_run`, `mcp__${CLI_SERVER_NAME}__cli_install`]);
  allowTools(config, [`mcp__${CLI_SERVER_NAME}__cli_list`]);
  try {
    writeZcodeConfig(home, config);
  } catch (error) {
    log(`cannot write the ZCode config; the cli tools are not registered: ${error.message}`);
    return undefined;
  }
  log(`cli tools registered (${CLI_TOOLS.join(", ")}; only cli_list is without approval)`);
  return servers[CLI_SERVER_NAME];
}
