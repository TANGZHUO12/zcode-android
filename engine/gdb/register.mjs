// 把 GDB 工具登记进 ZCode 的 MCP 配置（名字 zcode_gdb，stdio 型服务，和 CLI / 密码箱同一套做法）。
//
// 为什么仍是 stdio 而不是全局 HTTP MCP：上游按会话的工作目录起 stdio MCP 进程（cwd 就是会话工作区），
// 每次工具调用仍走 ZCode 自己的权限确认。真正的 GDB 会话在引擎进程（:engine）里：这里的 stdio MCP 只做转发，
// 把请求发给引擎进程里的 GDB broker（回环 HTTP + 随机令牌）；broker 从 /proc/<代理 pid>/cwd 计算当前工作区、
// 从 cmdline 核对代理身份，不信任请求里的路径，也不受模型侧文件护栏 / 原生护栏影响。
//
//   - 一直登记（不管 GDB 装没装好）：没装好 / 缺护栏规则 / 缺沙箱规则时，gdb_start 会如实拒绝（失败关闭）。
//   - 每次启动重写这一条；旧的 http 型 zcode_gdb（带 url / headers / 令牌）会被整条替换掉，不留假服务；
//     nodeBin / 引擎目录 / broker 不可用时整条删掉。配置读不懂一个字节都不动。
//   - **所有 gdb_* 工具都不进免确认清单**：register 时显式 disallowTools（当前工具 + 方案里明确禁掉的名字都拿掉）。
//     每次调用都走 ZCode 自己的权限确认；模型没有任意 GDB 命令 / shell / python / attach 的入口。
//   - env 只给本引擎 broker 的端口和随机令牌（不再依赖给代理进程发 ZCODE_NATIVE_GUARD=0：GDB 已不在代理进程
//     里 spawn，真正写 files/run、起 GDB 和在引擎进程里由 server.mjs 从零构造环境）。
import { join } from "node:path";
import { disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";
import {
  GDB_BROKER_PORT_ENV,
  GDB_BROKER_TOKEN_ENV,
  GDB_SERVER_NAME,
  GDB_TOOLS,
  GDB_FORBIDDEN_TOOL_NAMES,
} from "./protocol.mjs";

export { GDB_SERVER_NAME };
/** 当前给模型的工具名（不带 mcp__ 前缀）。 */
export const GDB_TOOL_NAMES = GDB_TOOLS;
/** 登记时要从免确认清单里拿掉的全部名字（当前工具 + 明确禁掉的名字）。 */
export const GDB_DISALLOWED_TOOL_NAMES = Object.freeze([...GDB_TOOLS, ...GDB_FORBIDDEN_TOOL_NAMES]);
/** 服务器级超时：盖住最长 60 秒的 continue / step 和确认时间。 */
export const MCP_SERVER_TIMEOUT_MS = 180_000;

const fullName = (tool) => `mcp__${GDB_SERVER_NAME}__${tool}`;

/** 全部 gdb 工具在 ZCode 里的全名（测试和登记用）。 */
export function gdbAllToolNames() {
  return GDB_TOOL_NAMES.map(fullName);
}

/** 登记时要从免确认清单里删掉的全名。 */
export function gdbDisallowedToolNames() {
  return GDB_DISALLOWED_TOOL_NAMES.map(fullName);
}

/**
 * 登记。返回 server 配置；nodeBin / engineDir / 引擎 broker 不可用时删掉整条并返回 undefined。
 * @param {{ home: string, nodeBin: string, engineDir: string, broker?: {port: number, token: string}, log?: (message: string) => void }} options
 */
export function registerGdbServer({ home, nodeBin, engineDir, broker, log = () => {} } = {}) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the gdb tools are not registered and the file was left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };

  // 无论登记成不成功，任何 gdb 工具都不许留在免确认清单里。
  disallowTools(config, gdbDisallowedToolNames());

  const brokerUsable = Boolean(broker)
    && Number.isInteger(broker.port) && broker.port > 0 && broker.port <= 65535
    && typeof broker.token === "string" && broker.token.length > 0;
  const usable = typeof nodeBin === "string" && nodeBin.length > 0
    && typeof engineDir === "string" && engineDir.length > 0
    && brokerUsable;
  if (!usable) {
    log("cannot register the gdb tools: no node launcher, engine dir, or GDB broker");
    delete servers[GDB_SERVER_NAME];
    if (write(home, config)) log("gdb tools removed from the ZCode config (no service)");
    return undefined;
  }
  // 整条替换：以前版本留下的 http 型登记（type/url/headers/令牌）在这里被清掉，不会留下指向失效地址的假服务。
  servers[GDB_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "gdb", "agent-server.mjs")],
    env: {
      [GDB_BROKER_PORT_ENV]: String(broker.port),
      [GDB_BROKER_TOKEN_ENV]: broker.token,
    },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  if (!write(home, config)) {
    log("cannot write the ZCode config; the gdb tools are not registered");
    return undefined;
  }
  log(`gdb tools registered (${GDB_TOOL_NAMES.length} tools, stdio per session; every call needs approval)`);
  return servers[GDB_SERVER_NAME];
}

function write(home, config) {
  try {
    writeZcodeConfig(home, config);
    return true;
  } catch {
    return false;
  }
}
