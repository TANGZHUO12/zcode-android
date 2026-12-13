// CLI 在引擎里的回环接口。1.6.6。和无线调试那条（adbwifi/http.mjs）同一个写法：
//   POST /mcp                            给模型用（MCP over HTTP，智能体进程连过来调 cli_list / cli_install / cli_run）
//   GET  /cli/list                       给设置页用（已装的、可装的、装坏的）
//   POST /cli/remove  { name }           给设置页用（真删：目录、注册表条目、它的家）
//   POST /cli/clear-home  { name }       给设置页用（只清登录凭据和缓存：删它的家，程序留着）
//   每个请求都要带 Authorization: Bearer <令牌>；令牌在引擎状态文件里（main.mjs 写），设置页拿它去调。
//
// 设置页**没有安装入口**（用户 2026-12-13 定：装由模型在对话里发起，设置里只有看和删）。
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { callTool, settingsClearHome, settingsRemove, settingsView } from "./server.mjs";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024;
/** 最长的一次调用是 cli_run 的 10 分钟，再留余量。 */
const REQUEST_TIMEOUT_MS = 700_000;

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

/** 最小 MCP 处理：initialize / tools/list / tools/call。返回应答对象；通知返回 undefined。 */
async function handleMcp(message, context) {
  if (!message || typeof message !== "object") return undefined;
  const { id, method, params } = message;
  const reply = (result) => ({ jsonrpc: "2.0", id: id ?? null, result });
  const fail = (code, text) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message: text } });
  if (method === "initialize") {
    return reply({
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode_cli", version: "1.6.6" },
    });
  }
  if (method === "notifications/initialized" || method === "initialized") return undefined;
  if (method === "ping") return reply({});
  if (method === "tools/list") {
    return reply({
      tools: [
        {
          name: "cli_list",
          description:
            "列出这台手机上已装的命令行工具，以及还能装的（第一版只有 libtv）。装之前先看这里；装只能用清单里的名字。",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "cli_install",
          description:
            "装一个命令行工具（只能装清单里的名字，不能传网址）。用户说「装个 libtv」时用它。装完立刻能用，" +
            "也可以用 shell 函数（比如 `libtv --version`）。删只能用户到「设置 → CLI」里删，你没有删除的工具。",
          inputSchema: {
            type: "object",
            properties: { name: { type: "string", description: "清单里的名字，例如 libtv" } },
            required: ["name"],
          },
        },
        {
          name: "cli_run",
          description:
            "跑一次已装的命令行工具，参数和命令行一样（args 是数组）。例如 args: [\"--version\"]。要跑很久的可以给 timeoutMs（最多 600000）。",
          inputSchema: {
            type: "object",
            properties: {
              name: { type: "string", description: "已装的工具名" },
              args: { type: "array", items: { type: "string" }, description: "传给工具的参数" },
              timeoutMs: { type: "number", description: "超时（毫秒），默认 120000，最多 600000" },
            },
            required: ["name"],
          },
        },
      ],
    });
  }
  if (method === "tools/call") {
    const name = params?.name;
    const result = await callTool(name, params?.arguments ?? {}, context);
    if (result === undefined) return fail(-32602, `没有这个工具：${name}`);
    return reply(result);
  }
  return fail(-32601, `不支持的方法：${method}`);
}

/** 应答一个请求（纯函数，测试直接调）。 */
export async function respond(token, { method, url, authorization, body }, context) {
  const json = (status, value) => ({ status, body: value });
  if (!sameToken(bearerOf(authorization), token)) return json(401, { error: "unauthorized" });
  const pathname = String(url || "/").split("?")[0];
  if (pathname === "/mcp") {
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
      const reply = await handleMcp(message, context);
      if (reply !== undefined) replies.push(reply);
    }
    if (!replies.length) return json(202, undefined);
    return json(200, batch ? replies : replies[0]);
  }
  if (pathname === "/cli/list" && method === "GET") return json(200, settingsView(context.appDir));
  if (pathname === "/cli/remove" && method === "POST") {
    let input;
    try {
      input = JSON.parse(body || "{}");
    } catch {
      return json(200, { ok: false, error: "请求的格式不对。" });
    }
    try {
      return json(200, settingsRemove(input?.name, context));
    } catch (error) {
      return json(200, { ok: false, error: errorText(error) });
    }
  }
  if (pathname === "/cli/clear-home" && method === "POST") {
    let input;
    try {
      input = JSON.parse(body || "{}");
    } catch {
      return json(200, { ok: false, error: "请求的格式不对。" });
    }
    try {
      return json(200, settingsClearHome(input?.name, context));
    } catch (error) {
      return json(200, { ok: false, error: errorText(error) });
    }
  }
  return json(404, { error: "not found" });
}

/** 起服务。返回 { port, url, token, close }。 */
export async function startCliHttp({ appDir, engineDir, nativeDir, cacheDir, log = () => {} }) {
  const token = randomBytes(32).toString("hex");
  const context = { appDir, engineDir, nativeDir, cacheDir, log };
  const http = createServer(async (req, res) => {
    let outcome;
    try {
      outcome = await respond(
        token,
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
  log(`cli service listening on ${HOST}:${port}`);
  return {
    port,
    token,
    url: `http://${HOST}:${port}/mcp`,
    close: () => new Promise((resolve) => http.close(() => resolve())),
  };
}
