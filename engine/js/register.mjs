import { join } from "node:path";
import { disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";
import { JS_SERVER_NAME, JS_SERVER_VERSION, JS_TOOLS, JS_FORBIDDEN_TOOL_NAMES } from "./protocol.mjs";

export { JS_SERVER_NAME, JS_SERVER_VERSION, JS_FORBIDDEN_TOOL_NAMES };
export const JS_TOOL_NAMES = JS_TOOLS;
export const MCP_SERVER_TIMEOUT_MS = 180_000;

const fullName = (tool) => `mcp__${JS_SERVER_NAME}__${tool}`;

// 既清完整 MCP 工具名，也清裸名与通配残留，确保所有 js_* 工具（含禁用名）都不在免确认清单里。
export const JS_DISALLOWED_TOOL_NAMES = Object.freeze([
  ...new Set([
    ...JS_TOOLS,
    ...JS_FORBIDDEN_TOOL_NAMES,
  ].flatMap((name) => [name, fullName(name)])),
  `mcp__${JS_SERVER_NAME}__*`,
]);

export function jsAllToolNames() {
  return JS_TOOLS.map(fullName);
}

export function jsDisallowedToolNames() {
  return [...JS_DISALLOWED_TOOL_NAMES];
}

function write(home, config) {
  try {
    writeZcodeConfig(home, config);
    return true;
  } catch {
    return false;
  }
}

/**
 * 登记 zcode_js：每会话 stdio MCP 进程自含控制器（没有独立 HTTP broker、没有 TCP LISTEN、不写 broker token）。
 * 所有工具与禁用名都走 disallowTools（默认需要审批）；zcode_js 不写进任何内置 MCP 以外的默认启动参数。
 */
export function registerJsServer({ home, nodeBin, engineDir, nativeDir, log = () => {} } = {}) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; JS tools not registered and config left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  disallowTools(config, jsDisallowedToolNames());

  const usable = typeof nodeBin === "string" && nodeBin.length > 0
    && typeof engineDir === "string" && engineDir.length > 0;
  if (!usable) {
    log("cannot register the JS tools: missing node launcher or engine dir");
    delete servers[JS_SERVER_NAME];
    if (write(home, config)) log("JS tools removed from the ZCode config (not usable)");
    return undefined;
  }

  const env = { ZCODE_ENGINE_DIR: engineDir };
  if (typeof nativeDir === "string" && nativeDir.length > 0) env.ZCODE_NATIVE_DIR = nativeDir;

  servers[JS_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "js", "agent-server.mjs")],
    env,
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(home, config)) {
    log("cannot write the ZCode config; JS is not registered");
    return undefined;
  }
  log(`JS tools registered (${JS_TOOLS.length} tools, self-contained stdio MCP per session, all approval-gated)`);
  return servers[JS_SERVER_NAME];
}
