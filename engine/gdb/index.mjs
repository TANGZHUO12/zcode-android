// GDB 服务的统一出口（主程序接这一处就行）：
//   const { registerGdbServer } = await import("./gdb/index.mjs");
//   registerGdbServer({ home, nodeBin, engineDir, log });
// 模型那一侧是每个会话一个 stdio MCP（engine/gdb/agent-server.mjs，上游按会话工作目录起它）。
export { GDB_FORBIDDEN_TOOL_NAMES, GDB_SANDBOX_RULES_ENV, GDB_SERVER_NAME, GDB_TOOLS, GDB_LIMITS } from "./protocol.mjs";
export { startGdbBroker, verifyProxyIdentity, parseProcStat } from "./broker.mjs";
export { createGdbServer, handleMessage, TOOLS, TOOL_NAMES } from "./server.mjs";
export {
  GDB_DISALLOWED_TOOL_NAMES,
  GDB_TOOL_NAMES,
  MCP_SERVER_TIMEOUT_MS,
  gdbAllToolNames,
  gdbDisallowedToolNames,
  registerGdbServer,
} from "./register.mjs";
