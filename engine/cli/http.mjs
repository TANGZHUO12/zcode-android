// CLI 的管理接口（1.6.7）：只给「设置 → CLI」用，跑在引擎进程里。
//
//   GET  /cli/list             已装的、能装的、正在进行的安装
//   POST /cli/install          { name }            开始装（异步，立刻返回）
//   GET  /cli/install-status   安装进度
//   POST /cli/remove           { name }            真删（目录、注册表条目、它的家、随行技能）
//   POST /cli/clear-home       { name }            只清登录凭据和缓存（只有要登录的工具有）
//   POST /cli/set-enabled      { name, enabled }   开关（关掉后模型和终端都不能用，随行技能隐藏）
//   POST /cli/set-mode         { name, mode }      换档（只影响模型选哪一个工具，不改权限）
//   POST /nas/state            { active, expectedMcp, nextMcp? }   NAS MCP + 技能 + 配置的同一事务
//
// 每个请求都要带 Authorization: Bearer <管理令牌>。这把令牌和模型没有任何关系：界面进程启动引擎时经秘密目录的
// 0600 一次性文件交进来，Node 读取后立刻删除；之后只在引擎进程内存里，不进环境变量或状态文件。
// 没配令牌就不起这个服务。
//
// 1.6.6 的 POST /mcp（给模型的 HTTP 型 MCP）没有了：模型那一侧改成了 stdio 的 agent-server.mjs。
//
// 报错里的中文（「没有装「…」」「存储空间不够」这些）按界面语言给：这个接口只回给设置页，所以 respond() 整个包在
// engine/i18n 的 toUser 里，它调到的模块（server.mjs 的管理动作、安装、下载、解包）里用 t() 取文案。
import { createServer } from "node:http";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { t, toUser } from "../i18n/index.mjs";
import {
  settingsClearHome,
  settingsInstall,
  settingsRemove,
  settingsSetEnabled,
  settingsSetMode,
  settingsView,
} from "./server.mjs";
import { getInstallJob } from "./install-job.mjs";
import { reconcileNasState } from "../builtin-skills.mjs";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024;

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function bearerOf(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
  return match ? match[1] : "";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求体太大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function errorText(error) {
  return error && error.message ? String(error.message) : String(error);
}

/** 应答一个请求（纯函数，测试直接调）。出错一律 200 + { ok: false, error: 人话 }——设置页直接拿这句话显示。 */
export function respond(adminToken, request, context) {
  // 整个应答都在「回给设置页」的路上：里面的 t() 按界面语言取（engine/i18n），异步的安装任务也从这里带着这个标记跑下去。
  return toUser(() => reply(adminToken, request, context));
}

async function reply(adminToken, { method, url, authorization, body }, context) {
  const json = (status, value) => ({ status, body: value });
  if (!adminToken) return json(503, { ok: false, error: t("cli.noAdminToken") });
  if (!sameToken(bearerOf(authorization), adminToken)) return json(401, { ok: false, error: "unauthorized" });
  const pathname = String(url || "/").split("?")[0];
  if (pathname === "/cli/list" && method === "GET") return json(200, settingsView(context.appDir));
  if (pathname === "/cli/install-status" && method === "GET") return json(200, { ok: true, job: getInstallJob() });
  const post = (handler) => {
    if (method !== "POST") return json(405, { ok: false, error: "method not allowed" });
    let input;
    try {
      input = JSON.parse(body || "{}");
    } catch {
      return json(200, { ok: false, error: t("cli.badRequest") });
    }
    try {
      return json(200, handler(input));
    } catch (error) {
      return json(200, { ok: false, error: errorText(error) });
    }
  };
  if (pathname === "/cli/install") return post((input) => settingsInstall(input?.name, context));
  if (pathname === "/cli/remove") return post((input) => settingsRemove(input?.name, context));
  if (pathname === "/cli/clear-home") return post((input) => settingsClearHome(input?.name, context));
  if (pathname === "/cli/set-enabled") return post((input) => settingsSetEnabled(input?.name, input?.enabled, context));
  if (pathname === "/cli/set-mode") return post((input) => settingsSetMode(input?.name, input?.mode, context));
  if (pathname === "/nas/state") return post((input) => reconcileNasState({
    home: context.home || join(context.appDir, "files", "home"),
    engineDir: context.engineDir,
    active: input?.active,
    expectedMcp: input?.expectedMcp,
    nextMcp: input?.nextMcp ?? input?.expectedMcp,
    strictManualConflict: true,
    log: context.log,
  }));
  return json(404, { ok: false, error: "not found" });
}

/** 起服务。返回 { port, close }；没有管理令牌就不监听（port 0）。 */
export async function startCliHttp({ appDir, engineDir, nativeDir, cacheDir, adminToken, log = () => {} }) {
  if (typeof adminToken !== "string" || adminToken.length < 32) {
    log("cli admin service not started: no admin token from the app (the settings page cannot manage CLI tools)");
    return { port: 0, close: () => Promise.resolve() };
  }
  const context = { appDir, engineDir, nativeDir, cacheDir, log };
  const http = createServer(async (req, res) => {
    let outcome;
    try {
      outcome = await respond(
        adminToken,
        {
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
          body: req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req),
        },
        context,
      );
    } catch (error) {
      log(`cli http: ${errorText(error)}`);
      outcome = { status: 500, body: { ok: false, error: "internal error" } };
    }
    if (res.writableEnded) return;
    res.writeHead(outcome.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(outcome.body === undefined ? "" : JSON.stringify(outcome.body));
  });
  http.requestTimeout = 60_000;
  http.headersTimeout = 30_000;
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, HOST, resolve);
  });
  const { port } = http.address();
  log(`cli admin service listening on ${HOST}:${port}`);
  return {
    port,
    close: () => new Promise((resolve) => http.close(() => resolve())),
  };
}
