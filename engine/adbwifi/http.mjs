// 无线调试在引擎进程里的对外接口（1.6.5 改）：只听回环地址，两类入口——
//   POST /mcp          给模型用（MCP over HTTP，ZCode 的智能体进程连过来调工具）
//   /adbw/status、/adbw/pair、/adbw/forget    给设置页用（看状态、配对、忘记）
//
// 为什么工具跑在引擎进程里：私钥在受保护目录（files/adbw）里，模型那一侧的进程读不到（护栏连读都拦），
// 工具放在它们那边第一步就会失败（2026-12-11 平板实测）。引擎进程不受那道限制，就像电脑上的 adb 自己管着钥匙；
// 模型只通过 /mcp 调用工具，拿不到钥匙本身。
//
// 认证：每个请求都要带 `Authorization: Bearer <令牌>`。MCP 的令牌写在 ZCode 的配置里（register.mjs），
// 设置页用的同一个令牌在引擎状态文件里（main.mjs 写）。这两处模型的进程都读得到——所以令牌挡的是别的 App 和误用，
// 不是存心的模型：它拿到令牌可以自己发请求、跳过逐步确认，但命令底线在工具里照旧生效。
// 这和 Python、浏览器两条桥是同一种强度。
//
// 给设置页的那三条（/adbw/*）里的文案按界面语言取（engine/i18n）；/mcp 那条是给模型的，一律中文。
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { t, toUser } from "../i18n/index.mjs";
import { handleMessage } from "./server.mjs";

const HOST = "127.0.0.1";
/** 请求体的上限：MCP 的参数（一条命令最多 64 KB）用不了这么多。 */
const MAX_BODY_BYTES = 1024 * 1024;
/** 最长的一次调用是 adbw_shell 的 5 分钟，再留余量。 */
const REQUEST_TIMEOUT_MS = 400_000;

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

/** 出错的文字：给用户和日志看，不带堆栈、不回显请求体（配对码不能出现在任何地方）。 */
function errorText(error) {
  return error && error.message ? String(error.message) : String(error);
}

/**
 * 应答一个请求（纯函数，测试直接调）。返回 `{ status, body }`，body 是对象或 undefined。
 * @param {object} server createAdbwServer 的返回值
 * @param {{ method: string, url: string, authorization?: string, body?: string }} request
 */
export async function respond(server, token, { method, url, authorization, body }) {
  const json = (status, value) => ({ status, body: value });
  if (!sameToken(bearerOf(authorization), token)) return json(401, { error: "unauthorized" });

  const pathname = String(url || "/").split("?")[0];
  if (pathname === "/mcp") {
    // 只做「一来一回」的那一种：客户端主动发请求、这里回结果，不开服务端往回推的那条流。
    if (method !== "POST") return json(405, { error: "method not allowed" });
    let messages;
    try {
      messages = JSON.parse(body || "");
    } catch {
      return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const batch = Array.isArray(messages);
    const replies = [];
    for (const message of batch ? messages : [messages]) {
      const reply = await handleMessage(server, message);
      if (reply !== undefined) replies.push(reply);
    }
    // 全是通知（不用回）：按 MCP over HTTP 的约定回 202、不带内容。
    if (!replies.length) return json(202, undefined);
    return json(200, batch ? replies : replies[0]);
  }

  if (pathname === "/adbw/status" && method === "GET") return json(200, await server.status());
  if (pathname === "/adbw/pair" && method === "POST") {
    let input;
    try {
      input = JSON.parse(body || "{}");
    } catch {
      return json(200, { ok: false, error: toUser(() => t("adbw.pairBadJson")) });
    }
    try {
      return json(200, { ok: true, ...(await server.pair(input ?? {})) });
    } catch (error) {
      return json(200, { ok: false, error: errorText(error) });
    }
  }
  if (pathname === "/adbw/forget" && method === "POST") {
    server.forget();
    return json(200, { ok: true });
  }
  return json(404, { error: "not found" });
}

/** 起服务。返回 `{ port, url, token, close }`；url 是给 MCP 客户端的完整地址。 */
export async function startAdbwHttp({ server, token, log = () => {} }) {
  const http = createServer(async (req, res) => {
    let outcome;
    try {
      outcome = await respond(server, token, {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req),
      });
    } catch (error) {
      log(`adbw http: ${errorText(error)}`);
      outcome = { status: 500, body: { error: "internal error" } };
    }
    if (res.writableEnded) return;
    res.writeHead(outcome.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(outcome.body === undefined ? "" : JSON.stringify(outcome.body));
  });
  http.requestTimeout = REQUEST_TIMEOUT_MS;
  http.headersTimeout = 60_000;
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, HOST, resolve);
  });
  const { port } = http.address();
  log(`adbw service listening on ${HOST}:${port}`);
  return {
    port,
    token,
    url: `http://${HOST}:${port}/mcp`,
    close: () => new Promise((resolve) => http.close(() => resolve())),
  };
}
