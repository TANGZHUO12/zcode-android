#!/usr/bin/env node
// 生成 GBK/GB18030 的双字节映射表（engine/documents/gbk-table.mjs）。
//
// 为什么需要：安卓上 App 里的 Node 是 small ICU（android-env 里看到 icu_small），
// TextDecoder("gb18030") 直接报「不支持」。中文老 txt/csv 大多是 GBK，不给表就只能出乱码。
// 表只覆盖双字节部分（GBK 常用汉字、符号，占实际文件的绝大多数）；四字节的 GB18030 生僻字
// 运行时替换成「�」——这是有意的取舍，写在技能说明里。
//
//   node tools/gen-gbk-table.mjs         重新生成（开发机上跑，Node 要有完整 ICU）
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const LEAD_MIN = 0x81;
const LEAD_MAX = 0xfe;
const TRAIL_MIN = 0x40;
const TRAIL_MAX = 0xfe;
const LENGTH = (LEAD_MAX - LEAD_MIN + 1) * (TRAIL_MAX - TRAIL_MIN + 1);

const decoder = new TextDecoder("gb18030", { fatal: false });
const table = new Uint16Array(LENGTH);
let filled = 0;
for (let lead = LEAD_MIN; lead <= LEAD_MAX; lead++) {
  for (let trail = TRAIL_MIN; trail <= TRAIL_MAX; trail++) {
    if (trail === 0x7f) continue;
    const text = decoder.decode(Uint8Array.from([lead, trail]));
    if (text.length !== 1) continue;
    const code = text.codePointAt(0);
    if (code > 0xffff) continue; // 只存 BMP（双字节部分不会超出）
    table[(lead - LEAD_MIN) * (TRAIL_MAX - TRAIL_MIN + 1) + (trail - TRAIL_MIN)] = code;
    filled++;
  }
}

const base64 = Buffer.from(table.buffer, table.byteOffset, table.byteLength).toString("base64");
const out = `// 由 tools/gen-gbk-table.mjs 生成，不要手改。
// GBK/GB18030 双字节部分的映射：lead 0x${LEAD_MIN.toString(16)}-0x${LEAD_MAX.toString(16)}，trail 0x${TRAIL_MIN.toString(16)}-0x${TRAIL_MAX.toString(16)}。
// 每项是 Unicode 码位（BMP），0 表示这个组合没有字符。四字节的生僻字不在表里（运行时会变成「�」）。
export const GBK_LEAD_MIN = 0x${LEAD_MIN.toString(16)};
export const GBK_LEAD_MAX = 0x${LEAD_MAX.toString(16)};
export const GBK_TRAIL_MIN = 0x${TRAIL_MIN.toString(16)};
export const GBK_TRAIL_MAX = 0x${TRAIL_MAX.toString(16)};
export const GBK_TABLE_BASE64 =
  "${base64}";

let cached;
/** 解码成 Uint16Array（第一次调用时解一次）。 */
export function gbkTable() {
  if (!cached) cached = new Uint16Array(Buffer.from(GBK_TABLE_BASE64, "base64").buffer.slice(0));
  return cached;
}
`;
const target = resolve(import.meta.dirname, "..", "engine", "documents", "gbk-table.mjs");
writeFileSync(target, out);
console.log(`gbk-table.mjs: ${filled} 个码位，表 ${(table.byteLength / 1024).toFixed(0)} KB，文件 ${(out.length / 1024).toFixed(0)} KB`);
