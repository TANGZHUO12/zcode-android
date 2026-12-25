// 审阅 / diff / 编辑共用的小工具：JSON 清洁（无 undefined、无孤立代理、非有限数归零）、游标编码、XML 片段与 paraId 生成。

import { createHash } from "node:crypto";
import { hasLoneSurrogate, sliceWellFormed } from "./xml-safe.mjs";

export const REVIEW_VERSION = 1;

/**
 * 上游普通 MCP ToolEntry 的 resultBudget 为 maxModelBytes=50_000 / maxInlineBytes=100_000（strategy=truncate, direction=head）。
 * 超 50,000 UTF-8 字节会被按 head 截断并加后缀（JSON 被破坏、尾部 nextCursor 丢失）。
 * 这里给单块 JSON 文本设 45,000B 硬上限：低于 50,000B 留 5,000B 安全余量，也远低于 maxInlineBytes=100,000，不抬全局预算。
 */
export const MAX_MCP_TEXT_JSON_BYTES = 45_000;

/** UTF-8 字节数：传入字符串直接量，传入对象按 JSON.stringify 后的字符串量。 */
export function utf8ByteLength(value) {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

/** 良构字符串按 UTF-8 字节硬截断：不劈开代理对、结果本身无孤立代理且 byteLength <= maxBytes。 */
export function fitUtf8String(value, maxBytes) {
  const s = String(value ?? "").toWellFormed();
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
  let lo = 0, hi = s.length, best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    let end = mid;
    if (end > 0 && end < s.length) {
      const c = s.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    const piece = s.slice(0, end);
    if (Buffer.byteLength(piece, "utf8") <= maxBytes) {
      if (end > best) best = end;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return s.slice(0, best);
}

/** 游标条件绑定指纹：固定 22 字符 base64url（128 bit），避免把长过滤串直接塞进 cursor。 */
export function bindingHash(payload) {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("base64url").slice(0, 22);
}

export const REVIEW_LIMITS = Object.freeze({
  defaultLimit: 100,
  maxLimit: 500,
  defaultMaxChars: 120 * 1024,
  maxMaxChars: 200 * 1024,
  minMaxChars: 1024,
  maxItemTextChars: 32768,
  maxItemsInModel: 50000,
});

/** 递归生成纯 JSON 值：对象省略 undefined/function/symbol，数组填 null，BigInt 转字符串，字符串转良构（无孤立代理）。 */
export function jsonSafe(value, depth = 0) {
  if (depth > 40) throw new Error("JSON 结构嵌套过深");
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
  if (value === null) return null;
  const t = typeof value;
  if (t === "string") return value.toWellFormed();
  if (t === "number") return Number.isFinite(value) ? value : null;
  if (t === "boolean") return value;
  if (t === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => {
    const x = jsonSafe(v, depth + 1);
    return x === undefined ? null : x;
  });
  if (value instanceof Map) {
    const out = {};
    for (const [k, v] of value) {
      const x = jsonSafe(v, depth + 1);
      if (x !== undefined) out[String(k)] = x;
    }
    return out;
  }
  if (t === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      const x = jsonSafe(value[key], depth + 1);
      if (x !== undefined) out[key] = x;
    }
    return out;
  }
  return String(value);
}

export function assertNoLoneSurrogatesInJsonValue(value) {
  if (typeof value === "string") {
    if (hasLoneSurrogate(value)) throw new Error("输出含孤立代理字符");
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) assertNoLoneSurrogatesInJsonValue(v);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertNoLoneSurrogatesInJsonValue(k);
      assertNoLoneSurrogatesInJsonValue(v);
    }
  }
}

export function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(raw, label = "cursor") {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new Error(`${label} 格式非法`);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new Error(`${label} 无法解码（不是有效游标）`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label} 内容不是对象`);
  return parsed;
}

export function clampInt(value, defaultValue, min, max, label) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} 要是 ${min}..${max} 的整数（收到 ${value}）`);
  return n;
}

export function parseDoneValue(value) {
  if (value === undefined || value === null || value === "") return false;
  const v = String(value).toLowerCase();
  if (v === "1" || v === "true" || v === "on") return true;
  if (v === "0" || v === "false" || v === "off") return false;
  return null;
}

export function isOnOffValue(value) {
  return ["0", "1", "true", "false", "on", "off"].includes(String(value).toLowerCase());
}

export function nextParaIdGenerator(usedSet) {
  const used = usedSet instanceof Set ? usedSet : new Set(usedSet || []);
  let counter = 1;
  return () => {
    while (counter < 0x7fffffff) {
      const hex = (counter++ & 0x7fffffff).toString(16).toUpperCase().padStart(8, "0");
      if (hex !== "00000000" && !used.has(hex)) {
        used.add(hex);
        return hex;
      }
    }
    throw new Error("可用的 w14:paraId 已耗尽");
  };
}

export function cleanText(s, max = REVIEW_LIMITS.maxItemTextChars) {
  if (s === null || s === undefined) return s === null ? null : "";
  const w = String(s).toWellFormed();
  return w.length > max ? sliceWellFormed(w, max) : w;
}

export function parseIntStrict(value, label) {
  if (value === undefined || value === null || !/^-?\d+$/.test(String(value))) throw new Error(`${label} 必须是整数（收到 ${value}）`);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`${label} 超出安全整数范围`);
  return n;
}

export function mergeUnsupported(target, source) {
  if (!Array.isArray(source)) return;
  for (const item of source) {
    if (!item) continue;
    if (typeof item === "string") target.push({ feature: item, reason: item });
    else target.push(jsonSafe(item));
  }
}
