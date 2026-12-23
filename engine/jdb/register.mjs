import { join } from "node:path";
import { disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";
import { DEBUG_BROKER_PORT_ENV, DEBUG_BROKER_TOKEN_ENV } from "../debug-mcp.mjs";
import { JDB_SERVER_NAME, JDB_TOOLS, JDB_FORBIDDEN_TOOL_NAMES } from "./protocol.mjs";

export { JDB_SERVER_NAME };
export const JDB_TOOL_NAMES = JDB_TOOLS;
export const JDB_DISALLOWED_TOOL_NAMES = Object.freeze([...JDB_TOOLS, ...JDB_FORBIDDEN_TOOL_NAMES]);
export const MCP_SERVER_TIMEOUT_MS = 180_000;

const fullName = (tool) => `mcp__${JDB_SERVER_NAME}__${tool}`;

export function jdbAllToolNames() {
  return JDB_TOOL_NAMES.map(fullName);
}

export function jdbDisallowedToolNames() {
  return JDB_DISALLOWED_TOOL_NAMES.map(fullName);
}

function write(home, config) {
  try {
    writeZcodeConfig(home, config);
    return true;
  } catch {
    return false;
  }
}

export function registerJdbServer({ home, nodeBin, engineDir, broker, log = () => {} } = {}) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; JDB tools not registered and config left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  disallowTools(config, jdbDisallowedToolNames());

  const brokerUsable = Boolean(broker)
    && Number.isInteger(broker.port) && broker.port > 0 && broker.port <= 65535
    && typeof broker.token === "string" && broker.token.length > 0;
  const usable = typeof nodeBin === "string" && nodeBin.length > 0
    && typeof engineDir === "string" && engineDir.length > 0
    && brokerUsable;
  if (!usable) {
    log("cannot register the JDB tools: no node launcher, engine dir, or debug broker");
    delete servers[JDB_SERVER_NAME];
    if (write(home, config)) log("JDB tools removed from the ZCode config (no engine broker)");
    return undefined;
  }
  servers[JDB_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "jdb", "agent-server.mjs")],
    env: {
      [DEBUG_BROKER_PORT_ENV]: String(broker.port),
      [DEBUG_BROKER_TOKEN_ENV]: broker.token,
    },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(home, config)) {
    log("cannot write the ZCode config; JDB is not registered");
    return undefined;
  }
  log(`JDB tools registered (${JDB_TOOLS.length} tools, stdio per session via engine broker, not in allowlist)`);
  return servers[JDB_SERVER_NAME];
}
