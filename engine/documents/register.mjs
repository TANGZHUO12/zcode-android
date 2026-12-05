// 把文档读取服务登记进 ZCode 的 MCP 配置（和 browser-bridge.mjs 登记浏览器工具是同一种做法）。
// 配置里其它内容原样保留；每次启动重写这一条（node 启动器和引擎目录每次重装都会变）。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DOCUMENTS_SERVER_NAME = "zcode_documents";
export const DOCUMENT_TOOLS = ["read_document"];
/** ZCode 调 MCP 工具默认 30 秒就放弃；读大文档要更久。 */
const SERVER_TIMEOUT_MS = 120_000;

/** 登记（enabled 固定为 true：文档读取没有开关，它是基础能力）。返回 server 配置。 */
export function registerDocumentsServer({ home, nodeBin, engineDir, log = () => {} }) {
  const file = join(home, ".zcode", "cli", "config.json");
  const config = read(file) ?? {};
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[DOCUMENTS_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "documents", "server.mjs")],
    enabled: true,
    timeoutMs: SERVER_TIMEOUT_MS,
  };
  const allowed = new Set(Array.isArray(config.allowedTools) ? config.allowedTools.filter((item) => typeof item === "string") : []);
  for (const tool of DOCUMENT_TOOLS) allowed.add(`mcp__${DOCUMENTS_SERVER_NAME}__${tool}`);
  config.allowedTools = [...allowed];
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, file);
    log(`documents tools registered (${DOCUMENT_TOOLS.length} tool)`);
  } catch (error) {
    log(`cannot write the ZCode config; the document tool is not registered: ${error.message}`);
  }
  return servers[DOCUMENTS_SERVER_NAME];
}

function read(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
