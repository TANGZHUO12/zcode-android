// 把文档读取服务登记进 ZCode 的 MCP 配置（和 browser-bridge.mjs 登记浏览器工具是同一种做法）。
// 配置里其它内容原样保留；每次启动重写这一条（node 启动器和引擎目录每次重装都会变）。
import { join } from "node:path";
import { allowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";

export const DOCUMENTS_SERVER_NAME = "zcode_documents";
export const DOCUMENT_TOOLS = ["read_document", "docx_lint", "xlsx_lint", "pptx_lint"];
/** ZCode 调 MCP 工具默认 30 秒就放弃；读大文档要更久。 */
const SERVER_TIMEOUT_MS = 120_000;

/** 登记（enabled 固定为 true：文档读取没有开关，它是基础能力）。返回 server 配置。 */
export function registerDocumentsServer({ home, nodeBin, engineDir, log = () => {} }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    // 读不懂就当成空配置写回去，会把用户别的 MCP、免确认清单、登录令牌一起冲掉；原文件一个字节都不动。
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the document tool is not registered and the file was left untouched`);
    return undefined;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[DOCUMENTS_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "documents", "server.mjs")],
    enabled: true,
    timeoutMs: SERVER_TIMEOUT_MS,
  };
  allowTools(config, DOCUMENT_TOOLS.map((tool) => `mcp__${DOCUMENTS_SERVER_NAME}__${tool}`));
  try {
    writeZcodeConfig(home, config);
    log(`documents tools registered (${DOCUMENT_TOOLS.length} tool)`);
  } catch (error) {
    log(`cannot write the ZCode config; the document tool is not registered: ${error.message}`);
  }
  return servers[DOCUMENTS_SERVER_NAME];
}
