// CLI 在引擎进程里的服务：给模型用的 MCP 工具（三个）和给设置页用的三条接口。1.6.6。
//
// 为什么在引擎进程里：装的时候要往 files/cli 里写，那是护栏的受保护目录，模型那一侧的进程写不进去（红线一）。
// 和无线调试同一个形态：MCP 工具跑在引擎进程里，模型经回环上的 http 型 MCP 接口调（/mcp）；设置页走 /cli/list、
// /cli/remove、/cli/clear-home（只有看、删、清登录凭据）。
//
// 工具（模型手里只有这三个，**没有删除**——删只能用户在设置页做）：
//   cli_list      已装的、以及清单里能装的
//   cli_install   装清单里的一个（模型可以装：用户说「装个 libtv」，它自己装完就能用）
//   cli_run       跑一次已装的工具（参数和命令行一样）
//
// 免确认清单：只读的 cli_list 进；cli_install 和 cli_run 不进（一个写磁盘、一个执行命令，都要用户点确认）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { disallowTools, allowTools } from "../allowlist.mjs";
import { installTool, removeTool, listNames } from "./install.mjs";
import { runTool } from "./run.mjs";
import { CATALOG, homeDir, installedTools, readRegistry, removeDirectory } from "./state.mjs";

export const CLI_SERVER_NAME = "zcode_cli";
export const CLI_TOOLS = ["cli_list", "cli_install", "cli_run"];
/** 服务器级超时：最长的一次 cli_run 是 10 分钟。 */
export const MCP_SERVER_TIMEOUT_MS = 660_000;

const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 4096;

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

/** 已装 + 可装，一起给模型看（它才知道能装什么）。 */
export function listView(appDir) {
  const installed = installedTools(appDir);
  const names = new Set(installed.map((tool) => tool.name));
  return {
    installed: installed.map((tool) => ({
      name: tool.name,
      version: tool.version,
      kind: tool.kind,
      bytes: tool.bytes,
      installedAt: tool.installedAt,
    })),
    available: CATALOG.filter((entry) => !names.has(entry.name)).map((entry) => ({
      name: entry.name,
      version: entry.version,
      kind: entry.kind,
      description: entry.description,
      note: entry.note,
    })),
    hint: "装：cli_install（只能装 available 里的名字，不能传网址）。跑：cli_run（参数和命令行一样）。删除只能在「设置 → CLI」里由用户做。",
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
 * 处理一个 MCP 工具调用。返回 MCP 的 result 对象，或者 undefined（不是我们管的工具）。
 * 装和跑都可能慢：调用方（http.mjs）不设单次超时，服务器的 timeoutMs 在登记时给。
 */
export async function callTool(name, args, { appDir, engineDir, nativeDir, cacheDir, log = () => {} }) {
  if (!CLI_TOOLS.includes(name)) return undefined;
  try {
    if (name === "cli_list") return text(listView(appDir));
    if (name === "cli_install") {
      const wanted = String(args?.name ?? "").trim();
      if (!wanted) return text(`要装哪个？能装的是：${listNames().join("、")}。`);
      const result = await installTool(wanted, { appDir, cacheDir, log });
      if (result.already) return text(`「${wanted}」已经装好了（${result.version}）。直接用 cli_run 跑它。`);
      if (result.catalogOlder) {
        return text(`「${wanted}」已经装了 ${result.version}，清单里现在写的是 ${result.catalogVersion}（比已装的旧）。不降级，继续用 ${result.version}。`);
      }
      if (result.updated) {
        return text(`更新好了：「${wanted}」从 ${result.from} 更新到 ${result.to}。它的登录凭据和缓存没动，不用重新登录。`);
      }
      return text(`装好了：「${wanted}」${result.version}。现在可以用 cli_run 跑它（参数和命令行一样），也可以让模型在命令里直接写 \`${wanted} …\`。`);
    }
    if (name === "cli_run") {
      const wanted = String(args?.name ?? "").trim();
      if (!wanted) return text(`要跑哪个工具？已装的是：${installedTools(appDir).map((tool) => tool.name).join("、") || "（一个都没有）"}。`);
      const argv = checkArgs(args?.args);
      const result = await runTool(wanted, argv, {
        appDir,
        engineDir,
        nativeDir,
        env: process.env,
        timeoutMs: args?.timeoutMs,
        log,
      });
      const lines = [`$ ${result.command}（退出码 ${result.code}${result.timedOut ? "，超时" : ""}）`];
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

/** 设置页：已装列表 + 能和不能删的说明（设置页只管看和删，装由模型发起）。 */
export function settingsView(appDir) {
  const installed = installedTools(appDir);
  const registry = readRegistry(appDir);
  const installedNames = new Set(installed.map((tool) => tool.name));
  return {
    installed: installed.map((tool) => ({
      name: tool.name,
      version: tool.version,
      kind: tool.kind,
      bytes: tool.bytes,
      // 家目录占多少（凭据和缓存）：0 就说明还没登录过，界面上的「清除登录」可以置灰。
      homeBytes: tool.homeBytes,
      installedAt: tool.installedAt,
      home: homeDir(appDir, tool.name),
      hasHome: existsSync(homeDir(appDir, tool.name)),
    })),
    // 注册表里有、但目录已经不在的（装坏了、或者被手工删了）：也让用户能清掉。
    broken: Object.keys(registry).filter((name) => !installedNames.has(name)),
    // 设置页没有安装入口：装只在对话里由模型发起（用户 2026-12-13 定）。这里只列还没装的。
    installable: CATALOG.filter((entry) => !installedNames.has(entry.name)).map((entry) => ({
      name: entry.name,
      version: entry.version,
      description: entry.description,
    })),
  };
}

/** 设置页传来的工具名：只认清单里那种简单的名字（挡住 ../.. 这类越出工具目录的写法）。 */
function settingsToolName(value) {
  const wanted = String(value ?? "").trim();
  if (!wanted) throw new Error("要操作哪个工具？");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(wanted) || wanted.includes("..")) {
    throw new Error(`工具名不对：${wanted}`);
  }
  return wanted;
}

/** 设置页：删一个（真删）。 */
export function settingsRemove(name, { appDir, log = () => {} }) {
  return removeTool(settingsToolName(name), { appDir, log });
}

/**
 * 设置页：清除一个已装工具的登录凭据和缓存（只删它的家，程序留着）。
 * 删完核对目录真的没了；没装过的直接报错，不假装清过。
 */
export function settingsClearHome(name, { appDir, log = () => {} }) {
  const wanted = settingsToolName(name);
  const record = readRegistry(appDir)[wanted];
  if (!record) throw new Error(`没有装「${wanted}」`);
  const home = homeDir(appDir, wanted);
  removeDirectory(home);
  if (existsSync(home)) throw new Error(`清不掉：${home} 还在（可能有进程正在用它）`);
  log(`清掉了 ${wanted} 的登录凭据和缓存（程序还在）`);
  return { ok: true, name: wanted };
}

/** 登记 MCP + 免确认清单。每次启动重写这一条（地址和令牌每次都会变）。 */
export function registerCliServer({ home, url, token, log = () => {} }) {
  const file = join(home, ".zcode", "cli", "config.json");
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    config = null;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    log("cannot read the ZCode config; the cli tools are not registered");
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url) || !token) {
    delete servers[CLI_SERVER_NAME];
    log("cli tools removed from the ZCode config (no service)");
  } else {
    servers[CLI_SERVER_NAME] = {
      type: "http",
      url,
      headers: { Authorization: `Bearer ${token}` },
      enabled: true,
      timeoutMs: MCP_SERVER_TIMEOUT_MS,
    };
  }
  // 免确认清单：cli_list 只读、便宜，放进去；另两个要确认（装是写磁盘、跑是执行命令）。
  disallowTools(config, CLI_TOOLS.filter((name) => name !== "cli_list").map((name) => `mcp__${CLI_SERVER_NAME}__${name}`));
  allowTools(config, [`mcp__${CLI_SERVER_NAME}__cli_list`]);
  try {
    mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(config, null, 2));
    renameSync(temporary, file);
  } catch (error) {
    log(`cannot write the ZCode config; the cli tools are not registered: ${error.message}`);
    return undefined;
  }
  log(`cli tools registered (${CLI_TOOLS.length} tools: ${CLI_TOOLS.join(", ")}; install and run need approval)`);
  return servers[CLI_SERVER_NAME];
}
