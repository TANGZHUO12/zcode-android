// 把无线调试登记进 ZCode 的配置（名字 zcode_adbw）。1.6.5 起登记的是引擎进程里那个回环接口（http.mjs）的
// http 型 MCP 服务——不再是 stdio 子进程：那样服务起在模型那一侧的进程里，读不到钥匙目录（护栏）。
// 配置里其它内容原样保留；每次启动重写这一条（引擎每次启动地址和令牌都会变）。
//
// 两条规矩：
//   - **一直登记**，不看有没有配对设备（用户 2026-12-11 定：工具固定存在，像电脑上的 adb）。没配对时工具也在，
//     只是每次调用都回「先到设置里配对」（tools.mjs）。所以在设置里配完马上能用，不用重启引擎；
//   - 这些工具**不进免确认清单**：它们能执行命令、装应用，必须每次走 App 自己的权限确认。
//     旧版本（九个工具那一版）就算写进去过，这里也主动拿掉。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { disallowTools } from "../allowlist.mjs";

export const ADBW_SERVER_NAME = "zcode_adbw";
/** 现在给模型的六个工具（不带 mcp__ 前缀）。 */
export const ADBW_TOOL_NAMES = ["adbw_devices", "adbw_connect", "adbw_shell", "adbw_push", "adbw_pull", "adbw_install"];
/** 1.6.5 早期版本登记过、现在不给模型的三个（配对、扫端口、忘记改到设置页里做）。免确认清单里也要把它们拿掉。 */
export const RETIRED_TOOL_NAMES = ["adbw_pair", "adbw_scan", "adbw_forget"];
/**
 * ZCode 调 MCP 工具默认 30 秒就放弃。最长的工具是 adbw_shell（5 分钟）和 adbw_install / push / pull
 * （各 5 分钟），服务器级超时放宽到 6 分钟，盖得住。
 */
export const MCP_SERVER_TIMEOUT_MS = 360_000;

/**
 * 登记。返回 server 配置。
 * @param {{
 *   home: string, url: string, token: string, log?: (message: string) => void,
 * }} options url 是引擎进程里 http.mjs 的 MCP 地址（http://127.0.0.1:端口/mcp），token 是它的令牌。
 */
export function registerAdbwServer({ home, url, token, log = () => {} } = {}) {
  const file = join(home, ".zcode", "cli", "config.json");
  const config = read(file) ?? {};
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };

  // 无论登记成不成功，这些工具都不许留在免确认清单里。
  disallowTools(config, [...ADBW_TOOL_NAMES, ...RETIRED_TOOL_NAMES].map((name) => `mcp__${ADBW_SERVER_NAME}__${name}`));

  if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url) || typeof token !== "string" || !token) {
    log("cannot register the adb tools: the engine's adb service has no usable address");
    delete servers[ADBW_SERVER_NAME];
    if (write(file, config)) log("adb tools removed from the ZCode config (no service)");
    return undefined;
  }
  servers[ADBW_SERVER_NAME] = {
    type: "http",
    url,
    headers: { Authorization: `Bearer ${token}` },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(file, config)) {
    log("cannot write the ZCode config; the adb tools are not registered");
    return undefined;
  }
  log(`adb tools registered (${ADBW_TOOL_NAMES.length} tools, in-engine http service; every call needs approval)`);
  return servers[ADBW_SERVER_NAME];
}

function read(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function write(file, config) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}
