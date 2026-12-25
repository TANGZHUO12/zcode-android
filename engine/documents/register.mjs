// 把文档读取服务登记进 ZCode 的 MCP 配置（和 browser-bridge.mjs 登记浏览器工具是同一种做法）。
// 配置里其它内容原样保留；每次启动重写这一条（node 启动器和引擎目录每次重装都会变）。
import { join } from "node:path";
import { allowTools, disallowTools } from "../allowlist.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../zcode-config.mjs";

export const DOCUMENTS_SERVER_NAME = "zcode_documents";
/** 进免确认清单的工具：读、自检、审阅只读与 diff、交付都不改任何文件；xlsx_calc 只算不写文件（1.6.8）。 */
export const DOCUMENT_TOOLS = ["read_document", "docx_lint", "xlsx_lint", "pptx_lint", "xlsx_calc", "present_file", "document_review", "document_diff"];
/**
 * 每次调用都要用户确认的工具：
 * - xlsx_calc_write（1.6.8 用户定）会就地改用户的文件；
 * - document_edit（1.7.8）虽只另存新文件、绝不覆盖，仍会创建文档产物并改批注/修订语义，每次都要用户确认。
 * 登记时把它们从免确认清单里拿掉——以前的配置里要是留过这些名字，也不再免确认。
 */
export const DOCUMENT_CONFIRMED_TOOLS = ["xlsx_calc_write", "document_edit"];
/** ZCode 调 MCP 工具默认 30 秒就放弃；读大文档、算公式要更久。 */
const SERVER_TIMEOUT_MS = 120_000;

const fullName = (tool) => `mcp__${DOCUMENTS_SERVER_NAME}__${tool}`;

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
  allowTools(config, DOCUMENT_TOOLS.map(fullName));
  disallowTools(config, DOCUMENT_CONFIRMED_TOOLS.map(fullName));
  try {
    writeZcodeConfig(home, config);
    log(`documents tools registered (${DOCUMENT_TOOLS.length + DOCUMENT_CONFIRMED_TOOLS.length} tools)`);
  } catch (error) {
    log(`cannot write the ZCode config; the document tool is not registered: ${error.message}`);
  }
  return servers[DOCUMENTS_SERVER_NAME];
}
