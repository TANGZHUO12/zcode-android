#!/usr/bin/env node
// zcode_pdb 每会话 stdio MCP 代理：只做转发，真正的 createPdbServer 与调试目标在引擎 :engine broker 里。
import { serveDebugProxy } from "../debug-mcp.mjs";
import { PDB_SERVER_NAME, PDB_TOOL_DEFINITIONS } from "./protocol.mjs";

serveDebugProxy({
  kind: "pdb",
  name: PDB_SERVER_NAME,
  version: "1.0.0",
  tools: PDB_TOOL_DEFINITIONS,
});
