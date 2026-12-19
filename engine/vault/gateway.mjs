// 密码箱在引擎进程（:engine）里的网关（1.7.4）。
//
//   模型 → 智能体进程里的 stdio 工具服务（vault/agent-server.mjs、vault/server.mjs）
//        → 这里（只听 127.0.0.1 的回环 HTTP，随机端口 + 256 位令牌）
//        → 界面进程里的抽象命名空间套接字 zcode_vault（安卓侧那位同事的桥）
//
// 只有三个端点，**没有任何读密码的端点**：
//   POST /vault/save    存一条（name + secret 必填，其余可选）
//   POST /vault/list    列条目（只有名字 / 类别 / 账号，绝不含密码）
//   POST /vault/delete  按名字删一条
// 其它路径（包括 /vault/read、/vault/get 之类）一律 404；文件里也不存在能读密码的函数。
//
// 每个请求都新连一次抽象套接字 zcode_vault（Node 里写成 "\0zcode_vault"，和 adbwifi/keyvault.mjs 一样），
// 发一行 JSON，读一行 JSON 作为回应，然后关掉。界面侧每个请求都会自己弹窗让用户输密码箱密码，同一时刻只允许
// 一个请求、两次至少隔 10 秒——那些规矩在界面那边判，这里只如实转发。
//
// 连不上 / 超时 / 回复格式不对都如实回 ok:false（error 用桥的闭集里的 internal，message 是中文原因），
// 绝不伪造成功；也不把请求体（可能带着密码）写进日志或报错里。回应按 protocol.mjs 收窄，永远不带密码或解密材料。
//
// 令牌：随机 256 位，写在 MCP 服务器配置的 env 里（和浏览器 / Python / CLI / 无线调试同一种强度：模型进程读得到
// 令牌，挡的是别的 App 和误用；真正的防线是「接口里没有读密码的能力 + 界面每次自己弹窗」）。
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  VAULT_ENDPOINTS,
  VAULT_SOCKET_NAME,
  buildBridgeRequest,
  newRequestId,
  parseBridgeReply,
} from "./protocol.mjs";

const HOST = "127.0.0.1";
/** 一次桥请求最多等多久（用户可能在弹窗里输密码；不能太短）。 */
export const VAULT_BRIDGE_TIMEOUT_MS = 120_000;
/** HTTP 请求体的上限：密码最多 4096 字、其余字段 256 字，用不了多少。 */
const MAX_BODY_BYTES = 256 * 1024;
/** 桥回应的上限：界面侧条目最多 500 条，够用。 */
const MAX_REPLY_BYTES = 1024 * 1024;
/** 网关 HTTP 请求的超时：比桥的超时长一点，让桥先自己报超时。 */
const HTTP_REQUEST_TIMEOUT_MS = VAULT_BRIDGE_TIMEOUT_MS + 30_000;

export class VaultBridgeError extends Error {
  constructor(message, { requestId = "" } = {}) {
    super(message);
    this.name = "VaultBridgeError";
    this.requestId = requestId;
  }
}

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function bearerOf(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
  return match ? match[1] : "";
}

/** 连抽象套接字时名字前面要加一个空字节；电脑上的测试用普通文件套接字时传 abstract:false。 */
export function vaultSocketTarget({ abstract = true, socketName = VAULT_SOCKET_NAME } = {}) {
  return abstract ? `\0${socketName}` : socketName;
}

function waitText(ms) {
  return ms >= 1000 ? `${Math.round(ms / 1000)} 秒` : `${ms} 毫秒`;
}

function socketErrorText(error) {
  const code = error && typeof error.code === "string" ? error.code : "";
  if (code === "ENOENT") return "套接字不存在（界面进程没有在监听）";
  if (code === "ECONNREFUSED") return "连接被拒绝（界面进程没有在监听，或者密码箱还没启用）";
  if (code === "EACCES" || code === "EPERM") return "没有权限连这个套接字";
  return error && error.message ? String(error.message) : "未知错误";
}

/**
 * 向界面进程的桥发一个请求，等它回一行 JSON。
 * 连不上 / 超时 / 回复格式不对都会抛 VaultBridgeError（message 是给模型和用户看的中文，不带请求体）。
 */
export function askBridge(request, {
  abstract = true,
  socketName = VAULT_SOCKET_NAME,
  timeoutMs = VAULT_BRIDGE_TIMEOUT_MS,
  connect = createConnection,
} = {}) {
  const target = vaultSocketTarget({ abstract, socketName });
  return new Promise((resolve, reject) => {
    let settled = false;
    let connected = false;
    let buffer = "";
    let timer;
    let socket;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket && typeof socket.destroy === "function") socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const fail = (message) => finish(new VaultBridgeError(message, { requestId: request.id }));
    try {
      socket = connect(target);
    } catch (error) {
      reject(new VaultBridgeError(
        `连不上密码箱界面（zcode_vault 套接字）：${socketErrorText(error)}`,
        { requestId: request.id },
      ));
      return;
    }
    if (typeof socket.setEncoding === "function") socket.setEncoding("utf8");
    if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    timer = setTimeout(
      () => fail(`密码箱界面没有回应（等了 ${waitText(timeoutMs)}；可能正在弹窗里等用户输入，或者界面进程不在）`),
      timeoutMs,
    );
    if (typeof timer.unref === "function") timer.unref();

    socket.once("connect", () => {
      connected = true;
      try {
        socket.end(`${JSON.stringify(request)}\n`);
      } catch (error) {
        fail(`连不上密码箱界面（zcode_vault 套接字）：${error && error.message ? error.message : error}`);
      }
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_REPLY_BYTES) {
        fail("密码箱的回复太大，已放弃");
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      if (line === "") {
        fail("密码箱的回复格式不对：第一行是空的");
        return;
      }
      let reply;
      try {
        reply = parseBridgeReply(line, { id: request.id, op: request.op });
      } catch (error) {
        fail(`密码箱的回复格式不对：${error && error.message ? error.message : error}`);
        return;
      }
      finish(null, reply);
    });
    socket.once("error", (error) => {
      if (connected) fail(`和密码箱界面的连接出错：${error && error.message ? error.message : error}`);
      else fail(`连不上密码箱界面（zcode_vault 套接字）：${socketErrorText(error)}`);
    });
    socket.once("end", () => {
      if (settled) return;
      if (buffer.trim() !== "") fail("密码箱的回复格式不对：回复没有换行");
      else fail("密码箱界面没有回复就断开了");
    });
    socket.once("close", () => {
      if (!settled) fail("密码箱界面没有回复就断开了");
    });
  });
}

/**
 * 建网关的纯逻辑部分（respond 用）。[connect] 只给测试换掉（默认 net.createConnection）。
 * 没有任何读密码的方法。
 */
export function createVaultGateway({
  abstract = true,
  socketName = VAULT_SOCKET_NAME,
  timeoutMs = VAULT_BRIDGE_TIMEOUT_MS,
  connect = createConnection,
  makeId = newRequestId,
  forward: customForward,
  log = () => {},
} = {}) {
  if (typeof customForward === "function") return { abstract, socketName, timeoutMs, forward: customForward, log };
  async function forward(op, input) {
    const id = makeId();
    const built = buildBridgeRequest(op, input, id);
    if (!built.ok) {
      const error = new Error(built.message);
      error.code = "invalid";
      error.requestId = built.id;
      throw error;
    }
    return askBridge(built.request, { abstract, socketName, timeoutMs, connect });
  }
  return { abstract, socketName, timeoutMs, forward, log };
}

/**
 * 应答一个 HTTP 请求（纯函数，测试直接调）。返回 `{ status, body }`。
 * 路径只有 VAULT_ENDPOINTS 里那三个；没有读密码的端点。
 */
export async function respond(gateway, token, { method, url, authorization, body } = {}) {
  const json = (status, value) => ({ status, body: value });
  if (!sameToken(bearerOf(authorization), token)) return json(401, { error: "unauthorized" });

  const pathname = String(url || "/").split("?")[0];
  const op = VAULT_ENDPOINTS[pathname];
  if (!op) return json(404, { error: "not found" });
  if (String(method || "").toUpperCase() !== "POST") return json(405, { error: "method not allowed" });

  const raw = body === undefined || body === null ? "" : String(body);
  let input = {};
  if (raw.trim() !== "") {
    try {
      input = JSON.parse(raw);
    } catch {
      return json(200, { id: newRequestId(), ok: false, error: "invalid", message: "请求体不是合法的 JSON" });
    }
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return json(200, { id: newRequestId(), ok: false, error: "invalid", message: "请求体要是一个 JSON 对象" });
  }

  try {
    const reply = await gateway.forward(op, input);
    return json(200, reply);
  } catch (error) {
    const requestId = error && error.requestId ? error.requestId : newRequestId();
    const code = error && error.code === "invalid" ? "invalid" : "internal";
    const message = error && error.message ? String(error.message) : "密码箱没有完成这个请求";
    return json(200, { id: requestId, ok: false, error: code, message });
  }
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

/**
 * 起网关：只听 127.0.0.1、随机端口、随机 256 位令牌。
 * 返回 `{ port, token, close }`。
 */
export async function startVaultGateway({
  token = randomBytes(32).toString("hex"),
  abstract = true,
  socketName = VAULT_SOCKET_NAME,
  timeoutMs = VAULT_BRIDGE_TIMEOUT_MS,
  connect = createConnection,
  makeId = newRequestId,
  forward,
  log = () => {},
} = {}) {
  const gateway = createVaultGateway({ abstract, socketName, timeoutMs, connect, makeId, forward, log });
  const http = createServer(async (req, res) => {
    let outcome;
    try {
      outcome = await respond(gateway, token, {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req),
      });
    } catch (error) {
      log(`vault gateway: ${error && error.message ? error.message : error}`);
      outcome = { status: 500, body: { id: newRequestId(), ok: false, error: "internal", message: "密码箱网关内部出错" } };
    }
    if (res.writableEnded) return;
    res.writeHead(outcome.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(outcome.body === undefined ? "" : JSON.stringify(outcome.body));
  });
  http.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
  http.headersTimeout = 60_000;
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, HOST, resolve);
  });
  const { port } = http.address();
  log(`vault gateway listening on ${HOST}:${port} (bridge socket: ${abstract ? `@${socketName}` : socketName})`);
  return {
    port,
    token,
    close: () => new Promise((resolve) => http.close(() => resolve())),
  };
}
