// 把 git 服务登记进 ZCode 的 MCP 配置（和 documents/register.mjs 是同一种做法）。
// 配置里其它内容原样保留；每次启动重写这一条（node 启动器和引擎目录每次重装都会变）。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AUTO_APPROVED, TOOLS } from "./index.mjs";

export const GIT_SERVER_NAME = "zcode_git";
/** 克隆、拉、推可能很慢（手机网络）：服务器级的超时要盖过最慢的那个操作。 */
const SERVER_TIMEOUT_MS = 420_000;

/**
 * 登记。返回 server 配置。
 * 八个工具进 allowedTools（免确认）；git_push 不进——推到远端是对外的动作，每次都要用户确认。
 */
export function registerGitServer({ home, nodeBin, engineDir, log = () => {} }) {
  const file = join(home, ".zcode", "cli", "config.json");
  const config = read(file) ?? {};
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[GIT_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "git", "server.mjs")],
    enabled: true,
    timeoutMs: SERVER_TIMEOUT_MS,
  };
  const allowed = new Set(Array.isArray(config.allowedTools) ? config.allowedTools.filter((item) => typeof item === "string") : []);
  for (const name of AUTO_APPROVED) allowed.add(`mcp__${GIT_SERVER_NAME}__${name}`);
  // 升级上来的人可能留着旧版本免确认的 git_push：去掉，让它回到「要确认」。
  allowed.delete(`mcp__${GIT_SERVER_NAME}__git_push`);
  config.allowedTools = [...allowed];
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, file);
    log(`git tools registered (${TOOLS.length} tools; git_push needs confirmation)`);
  } catch (error) {
    log(`cannot write the ZCode config; the git tools are not registered: ${error.message}`);
  }
  return servers[GIT_SERVER_NAME];
}

function read(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
