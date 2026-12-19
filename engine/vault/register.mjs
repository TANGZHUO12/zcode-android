// 把密码箱登记进 ZCode 的配置（名字 zcode_vault）。1.7.4。
//
// 模型那一侧是智能体进程里的 stdio MCP 服务器（vault/agent-server.mjs），三个工具只转发给引擎进程里的网关
// （vault/gateway.mjs，回环 HTTP + 令牌）。每次启动重写这一条（端口和令牌每次都会变）；配置里其它内容原样保留。
//
// 两条规矩：
//   - 一直登记（和无线调试一样）：密码箱没开 / 没设密码时工具也在，每次调用由界面如实回 not_enabled / 错误，不装死；
//   - 三个工具**全部不进免确认清单**：存 / 列 / 删都碰密码箱，每次都要用户确认；登记时显式 disallowTools，
//     以前配置里就算留过名字也拿掉。每次调用界面自己还会再弹一个密码箱密码输入窗。
import { join } from "node:path";
import { disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";
import { VAULT_SERVER_NAME, VAULT_TOOLS } from "./protocol.mjs";

export { VAULT_SERVER_NAME };
/** 三个工具名（不带 mcp__ 前缀）。 */
export const VAULT_TOOL_NAMES = VAULT_TOOLS;
/** 服务器级超时：要比网关等桥的 120 秒长。 */
export const MCP_SERVER_TIMEOUT_MS = 180_000;

const fullName = (tool) => `mcp__${VAULT_SERVER_NAME}__${tool}`;

/** 三个工具在 ZCode 里的全名（测试和登记用）。 */
export function vaultAllToolNames() {
  return VAULT_TOOLS.map(fullName);
}

/**
 * 登记。返回 server 配置。配置读不懂时一个字节都不动（见 zcode-config.mjs）。
 * @param {{ home: string, nodeBin: string, engineDir: string, port: number, token: string, log?: (message: string) => void }} options
 */
export function registerVaultServer({ home, nodeBin, engineDir, port, token, log = () => {} } = {}) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    // 读不懂就当成空配置写回去，会把用户别的 MCP、免确认清单、登录令牌一起冲掉；原文件一个字节都不动。
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the vault tools are not registered and the file was left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };

  // 无论登记成不成功，三个工具都不许留在免确认清单里。没有读密码的工具，所以这里也只有三个名字。
  disallowTools(config, vaultAllToolNames());

  const usable = typeof nodeBin === "string" && nodeBin && engineDir
    && Number.isInteger(port) && port > 0
    && typeof token === "string" && token.length > 0;
  if (!usable) {
    log("cannot register the vault tools: the engine's vault gateway has no usable address");
    delete servers[VAULT_SERVER_NAME];
    if (write(home, config)) log("vault tools removed from the ZCode config (no service)");
    return undefined;
  }
  servers[VAULT_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "vault", "agent-server.mjs")],
    env: {
      ZCODE_VAULT_GATEWAY_PORT: String(port),
      ZCODE_VAULT_GATEWAY_TOKEN: token,
    },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(home, config)) {
    log("cannot write the ZCode config; the vault tools are not registered");
    return undefined;
  }
  log(`vault tools registered (${VAULT_TOOLS.join(", ")}; every call needs approval)`);
  return servers[VAULT_SERVER_NAME];
}

/** 真正的写入在共用模块里；这里只把失败变成 false（原文件不动），调用方照原来的分支处理。 */
function write(home, config) {
  try {
    writeZcodeConfig(home, config);
    return true;
  } catch {
    return false;
  }
}
