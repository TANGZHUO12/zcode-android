import { join } from "node:path";
import { disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";
import { DEBUG_BROKER_PORT_ENV, DEBUG_BROKER_TOKEN_ENV } from "../debug-mcp.mjs";
import { PDB_SERVER_NAME, PDB_TOOLS, PDB_FORBIDDEN_TOOL_NAMES } from "./protocol.mjs";

export { PDB_SERVER_NAME };
export const PDB_TOOL_NAMES = PDB_TOOLS;
export const PDB_DISALLOWED_TOOL_NAMES = Object.freeze([...PDB_TOOLS, ...PDB_FORBIDDEN_TOOL_NAMES]);
export const MCP_SERVER_TIMEOUT_MS = 180_000;

const fullName = (tool) => `mcp__${PDB_SERVER_NAME}__${tool}`;

export function pdbAllToolNames() {
  return PDB_TOOL_NAMES.map(fullName);
}

export function pdbDisallowedToolNames() {
  return PDB_DISALLOWED_TOOL_NAMES.map(fullName);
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
 * 登记 zcode_pdb：每会话 stdio 代理 + :engine broker。所有工具与禁用名移出免确认清单（默认需要审批，
 * 用户选择「始终允许」后由 ZCode 自己的权限设置决定是否再逐次确认）。
 */
export function registerPdbServer({ home, nodeBin, engineDir, broker, log = () => {} } = {}) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; PDB tools not registered and config left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  disallowTools(config, pdbDisallowedToolNames());

  const brokerUsable = Boolean(broker)
    && Number.isInteger(broker.port) && broker.port > 0 && broker.port <= 65535
    && typeof broker.token === "string" && broker.token.length > 0;
  const usable = typeof nodeBin === "string" && nodeBin.length > 0
    && typeof engineDir === "string" && engineDir.length > 0
    && brokerUsable;
  if (!usable) {
    log("cannot register the PDB tools: no node launcher, engine dir, or debug broker");
    delete servers[PDB_SERVER_NAME];
    if (write(home, config)) log("PDB tools removed from the ZCode config (no engine broker)");
    return undefined;
  }
  // 整条替换旧的 http/type/url 残留登记；env 只给 broker 回环端口和令牌，不给 Python 桥令牌。
  servers[PDB_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "pdb", "agent-server.mjs")],
    env: {
      [DEBUG_BROKER_PORT_ENV]: String(broker.port),
      [DEBUG_BROKER_TOKEN_ENV]: broker.token,
    },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(home, config)) {
    log("cannot write the ZCode config; PDB is not registered");
    return undefined;
  }
  log(`PDB tools registered (${PDB_TOOLS.length} tools, stdio per session via engine broker, not in allowlist)`);
  return servers[PDB_SERVER_NAME];
}
