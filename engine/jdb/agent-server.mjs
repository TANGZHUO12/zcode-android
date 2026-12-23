#!/usr/bin/env node
// zcode_jdb 每会话 stdio MCP 代理：只做转发，真正的 createJdbServer 与 JDI 会话在引擎 :engine broker 里。
import { serveDebugProxy } from "../debug-mcp.mjs";
import { JDB_SERVER_NAME, JDB_TOOL_DEFINITIONS } from "./protocol.mjs";

serveDebugProxy({
  kind: "jdb",
  name: JDB_SERVER_NAME,
  version: "1.0.0",
  tools: JDB_TOOL_DEFINITIONS,
});
