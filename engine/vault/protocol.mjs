// 密码箱的共用规则（1.7.4）：桥文字协议、字段形状、错误码。网关（gateway.mjs）和模型侧工具服务（server.mjs）共用。
//
// 模型侧只有三个操作：存（vault_save / save）、列（vault_list / list）、删（vault_delete / delete）。
// **没有读密码的端点，也没有读密码的工具**——这里的表故意只有这三个，以后也不加读。
//
// 桥（界面进程里的抽象命名空间套接字 zcode_vault）一行一个 JSON，UTF-8，请求 → 响应 → 关：
//   请求  {"id":"<32 位十六进制>","op":"save"|"list"|"delete","name":"…","secret":"…","kind":"…","username":"…","url":"…","notes":"…"}
//   成功  {"id":"…","ok":true,"result":{…}}
//   失败  {"id":"…","ok":false,"error":"user_cancelled|wrong_pin|locked_out|not_enabled|invalid|rate_limited|internal","message":"<中文>","retryAfterSeconds":<仅 locked_out>}
//
// 回应在交给模型之前按这里的形状**收窄**：只留文档里那几个字段（尤其是列表绝不含密码、解密材料或别的多余字段）。
import { randomBytes } from "node:crypto";

export const VAULT_SERVER_NAME = "zcode_vault";
/** 界面进程监听的抽象命名空间套接字的名字（Node 连它要加前缀 \0，见 gateway.mjs）。 */
export const VAULT_SOCKET_NAME = "zcode_vault";
/** 模型看到的三个工具（不带 mcp__ 前缀）。没有读密码的工具。 */
export const VAULT_TOOLS = Object.freeze(["vault_save", "vault_list", "vault_delete"]);
/** 网关只认这三种操作；没有 read / get。 */
export const VAULT_OPS = Object.freeze(["save", "list", "delete"]);
/** 网关只有这三个 HTTP 端点（回环地址，POST）。没有 /vault/read 或 /vault/get。 */
export const VAULT_ENDPOINTS = Object.freeze({
  "/vault/save": "save",
  "/vault/list": "list",
  "/vault/delete": "delete",
});
export const VAULT_ERROR_CODES = Object.freeze([
  "user_cancelled",
  "wrong_pin",
  "locked_out",
  "not_enabled",
  "invalid",
  "rate_limited",
  "internal",
]);
/** 界面侧的规矩（在工具说明和技能里写清；这里留一份给测试和说明对齐，网关不替界面判）。 */
export const VAULT_LIMITS = Object.freeze({
  nameMin: 1,
  nameMax: 64,
  secretMax: 4096,
  fieldMax: 256,
  maxEntries: 500,
  minIntervalMs: 10_000,
});
/** 确认框 / 详情里 secret 的显示掩码（和 ui/conversation/Interactions.kt 的 VAULT_SECRET_MASK 一致）。 */
export const SECRET_MASK = "••••••";

/** 桥请求的 id：32 位十六进制（16 字节随机数）。 */
export function newRequestId() {
  return randomBytes(16).toString("hex");
}

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const OPTIONAL_SAVE_FIELDS = ["kind", "username", "url", "notes"];

/**
 * 校验并收窄工具传来的参数（纯函数）。返回 `{ ok: true, body }` 或 `{ ok: false, message }`。
 * 只做「协议形状」的检查（必填、字符串）；长度 / 条数 / 频率那些界面侧的规矩由界面弹窗那边判，不在这里替它做。
 */
export function validateVaultInput(op, input) {
  if (!VAULT_OPS.includes(op)) return { ok: false, message: `密码箱没有这个操作：${String(op)}` };
  const value = input == null ? {} : input;
  if (!plainObject(value)) return { ok: false, message: "请求体要是一个 JSON 对象" };
  if (op === "list") return { ok: true, body: {} };
  if (typeof value.name !== "string" || value.name.length === 0) {
    return { ok: false, message: op === "save" ? "保存要给出条目名字（name）" : "删除要给出条目名字（name）" };
  }
  if (op === "delete") return { ok: true, body: { name: value.name } };
  if (typeof value.secret !== "string" || value.secret.length === 0) {
    return { ok: false, message: "保存要给出密码（secret）" };
  }
  const body = { name: value.name, secret: value.secret };
  for (const field of OPTIONAL_SAVE_FIELDS) {
    const fieldValue = value[field];
    if (fieldValue === undefined || fieldValue === null) continue;
    if (typeof fieldValue !== "string") return { ok: false, message: `参数 ${field} 要是字符串` };
    body[field] = fieldValue;
  }
  return { ok: true, body };
}

/**
 * 把一次操作拼成桥请求（纯函数）。返回 `{ ok: true, request }` 或 `{ ok: false, id, message }`。
 * 请求里只带文档里列出的字段，别的都不带。
 */
export function buildBridgeRequest(op, input, id = newRequestId()) {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) {
    return { ok: false, id: newRequestId(), message: "请求 id 要 32 位十六进制" };
  }
  const checked = validateVaultInput(op, input);
  if (!checked.ok) return { ok: false, id, message: checked.message };
  return { ok: true, request: { id, op, ...checked.body } };
}

export class VaultProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = "VaultProtocolError";
  }
}

/** 解析桥回复的一行文本（纯函数）：合法就返回收窄后的回应，协议不对抛 VaultProtocolError。 */
export function parseBridgeReply(text, { id, op } = {}) {
  let reply;
  try {
    reply = JSON.parse(String(text));
  } catch {
    throw new VaultProtocolError("不是合法的 JSON");
  }
  return normalizeBridgeReply(reply, { id, op });
}

/** 校验并收窄桥回的 JSON 对象（不把原始内容带进报错里）。 */
export function normalizeBridgeReply(reply, { id, op } = {}) {
  if (!plainObject(reply)) throw new VaultProtocolError("回复不是一个 JSON 对象");
  if (id !== undefined && reply.id !== id) throw new VaultProtocolError("回复的 id 对不上");
  if (typeof reply.ok !== "boolean") throw new VaultProtocolError("回复里没有 ok");
  if (reply.ok === true) {
    if (!plainObject(reply.result)) throw new VaultProtocolError("成功的回复里没有 result 对象");
    return { id: reply.id, ok: true, result: sanitizeResult(op, reply.result) };
  }
  if (typeof reply.error !== "string" || !VAULT_ERROR_CODES.includes(reply.error)) {
    throw new VaultProtocolError("出错回复里的 error 不认识");
  }
  if (typeof reply.message !== "string" || reply.message.length === 0) {
    throw new VaultProtocolError("出错回复里没有 message");
  }
  const response = { id: reply.id, ok: false, error: reply.error, message: reply.message };
  if (reply.error === "locked_out") {
    const retry = reply.retryAfterSeconds;
    if (typeof retry !== "number" || !Number.isFinite(retry) || retry < 0) {
      throw new VaultProtocolError("locked_out 的回复里没有 retryAfterSeconds");
    }
    response.retryAfterSeconds = retry;
  }
  return response;
}

/**
 * 按操作收窄成功结果：只留文档里写的字段。
 * 列表尤其要紧——界面那头本来就不回密码，这里再把多余字段全丢掉，模型永远看不到密码或解密材料。
 */
export function sanitizeResult(op, result) {
  if (op === "save") {
    if (typeof result.entryId !== "string" || !result.entryId) throw new VaultProtocolError("保存结果里没有 entryId");
    if (typeof result.name !== "string") throw new VaultProtocolError("保存结果里的 name 不是字符串");
    if (typeof result.overwrote !== "boolean") throw new VaultProtocolError("保存结果里没有 overwrote");
    return { entryId: result.entryId, name: result.name, overwrote: result.overwrote };
  }
  if (op === "list") {
    if (!Array.isArray(result.entries)) throw new VaultProtocolError("列表结果里没有 entries 数组");
    if (result.entries.length > VAULT_LIMITS.maxEntries) throw new VaultProtocolError("列表条目超过上限");
    const entries = result.entries.map((entry, index) => {
      if (!plainObject(entry)) throw new VaultProtocolError(`第 ${index + 1} 个条目不是对象`);
      if (typeof entry.entryId !== "string" || !entry.entryId) throw new VaultProtocolError(`第 ${index + 1} 个条目没有 entryId`);
      if (typeof entry.name !== "string") throw new VaultProtocolError(`第 ${index + 1} 个条目的 name 不是字符串`);
      const kind = entry.kind == null ? "" : entry.kind;
      const username = entry.username == null ? "" : entry.username;
      if (typeof kind !== "string" || typeof username !== "string") {
        throw new VaultProtocolError(`第 ${index + 1} 个条目的 kind / username 不是字符串`);
      }
      // 只回这四个字段；secret / password / 解密材料之类的多余字段一律丢掉。
      return { entryId: entry.entryId, name: entry.name, kind, username };
    });
    return { entries };
  }
  if (op === "delete") {
    if (result.deleted !== true) throw new VaultProtocolError("删除结果不是 deleted: true");
    return { deleted: true };
  }
  throw new VaultProtocolError("不知道要收窄哪个操作的结果");
}
