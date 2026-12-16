#!/usr/bin/env node
// 核对生成的界面文案表（会被全量测试循环跑到）：
//
//   node tools/test-strings.mjs
//
// 查 android/app/src/main/java/com/tangzhuo/zcode/ui/Zh.kt 和上游语言包对不对得上：
//   1. ZhTable / EnTable 常量名一一对应、数量相等，都和上游 zh-CN.ts 的词条数一致；
//   2. EnTable 的值里没有残留中文——除两类：上游英文原文就带中文的（品牌名、语言名这类，见 EN_CJK_ALLOWED，
//      如实列出让人判断）、上游英文缺的回落中文条目；
//   3. 回落中文的条目正好是上游 en-US.ts 里缺的那些；ICU 复数的那几条改成了普通 {count} 占位；
//   4. Zh 入口里每个属性在两张表里都有对应，两张表的常量也都进了入口；
//   5. ZhTable 的值和上游 zh-CN.ts 逐条一致（id 和文案都对上）；
//   6. 生成器重跑一遍产物不变（跑之前先确认没有人在跑 gradle，有人跑就跳过这一步）。
import { readFileSync } from "node:fs";
import { statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(import.meta.dirname, "..");
const zhFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "Zh.kt");
const localeFile = join(root, "upstream", "ZCode", "packages", "ui", "src", "i18n", "locales", "zh-CN.ts");
const enLocaleFile = join(root, "upstream", "ZCode", "packages", "ui", "src", "i18n", "locales", "en-US.ts");
// gen-strings.mjs 重新生成前要确认没人跑 gradle（锁目录存在 = 有人）。
const gradleLock = join(tmpdir(), "zcode-android-gradle.lock");

// 值有三种写法：双引号字符串、单引号字符串（少数几条，比如文案里带双引号的）、反引号模板。
const VALUE = /^ {2}"([^"]+)":\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`),?\s*$/gm;
const ICU_PATTERN = /\{\s*\w+\s*,\s*plural\s*,/;
// 上游英文原文里就带着中文（或日文）的词条：品牌名、语言自己的名字、回复语言的示例，这些不是翻译漏的。
const EN_CJK_ALLOWED = [
  "login.singleLogin.switchToDomestic",
  "settings.replyLanguagePlaceholder",
  "settings.memory.viewer.updated.weekdayZh",
  "settings.locale.zh-CN",
  "sidebar.settings.locale.zh-CN",
];
// 上游有 3 条把复数写成 ICU 语法，生成器把它们改成了普通 {count} 占位（gen-strings.mjs 的 ICU_PLAIN）。
const ICU_IDS = ["extensions.logs.copied", "chat.toolCall.session.found", "chat.toolCall.session.count"];

let failures = 0;
const ok = (what, detail = "") => console.log(`  ✓ ${what}${detail ? `（${detail}）` : ""}`);
const bad = (what, detail = "") => { failures += 1; console.log(`  ✗ ${what}${detail ? `：${detail}` : ""}`); };
const same = (cond, what, detail = "") => (cond ? ok(what, detail) : bad(what, detail));

/** 从 Kotlin 常量行里取字符串值（生成器的写法是 JSON 转义再转义 $，按转义规则扫到闭引号为止）。 */
function readKotlinString(line, from) {
  const start = line.indexOf('"', from);
  if (start < 0) throw new Error(`这行里没有字符串：${line}`);
  let out = "";
  for (let i = start + 1; i < line.length; i += 1) {
    if (line[i] === '"') return out;
    if (line[i] === "\\") { i += 1; out += line[i] === "n" ? "\n" : line[i]; }
    else out += line[i];
  }
  throw new Error(`字符串没有闭引号：${line}`);
}

/** 把 Zh.kt 的两张表拆出来：每行是「const val 名字 = 值 // id（后面可能跟着回落/ICU 的说明）」。 */
function parseTable(source, objectName) {
  const start = source.indexOf(`object ${objectName} {`);
  if (start < 0) throw new Error(`Zh.kt 里没有 object ${objectName}`);
  const end = source.indexOf("\n}", start);
  const map = new Map();
  const notes = new Map();
  for (const line of source.slice(start, end).split("\n")) {
    const m = line.match(/^    const val ([A-Za-z0-9_]+) = /);
    if (!m) continue;
    // 行尾注释里除了词条 id，还可能注明「上游英文缺这条，回落中文原文」「上游是 ICU 复数…」。
    const comment = line.slice(line.lastIndexOf(" // ") + 4).trim();
    const sep = comment.indexOf(" ·");
    const id = sep < 0 ? comment : comment.slice(0, sep);
    map.set(id, readKotlinString(line, m[0].length - 1));
    notes.set(id, sep < 0 ? "" : comment.slice(sep + 2));
  }
  return { map, notes };
}

/** 把 Zh 入口拆出来：每行是「val 名字 get() = if (english) EnTable.名字 else ZhTable.名字 // id」。 */
function parseEntry(source) {
  const start = source.indexOf("object Zh {");
  if (start < 0) throw new Error("Zh.kt 里没有 object Zh");
  const end = source.indexOf("\n}", start);
  const entry = new Map();
  for (const line of source.slice(start, end).split("\n")) {
    const m = line.match(/^    val ([A-Za-z0-9_]+) get\(\) = if \(english\) EnTable\.([A-Za-z0-9_]+) else ZhTable\.([A-Za-z0-9_]+) \/\/ (.+)$/);
    if (m) entry.set(m[4].trim(), [m[1], m[2], m[3]]);
  }
  return entry;
}

/** 把一个上游语言包解析成词条表（和 gen-strings.mjs 同一套规则）。 */
function parseLocale(file) {
  const source = readFileSync(file, "utf8");
  const entries = [];
  for (const match of source.matchAll(VALUE)) {
    const raw = match[2];
    const text = raw.startsWith("`") ? raw.slice(1, -1) : raw.startsWith("'") ? singleQuoted(raw) : JSON.parse(raw);
    entries.push([match[1], text]);
  }
  return new Map(entries);
}

function singleQuoted(raw) {
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== "\\") { out += body[i]; continue; }
    const next = body[i + 1];
    i += 1;
    if (next === "u") { out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16)); i += 4; }
    else if (next === "x") { out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16)); i += 2; }
    else out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" }[next] ?? next;
  }
  return out;
}

console.log("test-strings：核对 ui/Zh.kt 和上游语言包");

const zh = parseLocale(localeFile);
const en = parseLocale(enLocaleFile);
const zhSource = readFileSync(zhFile, "utf8");
const zhTable = parseTable(zhSource, "ZhTable").map;
const enNotes = parseTable(zhSource, "EnTable").notes;
const enTable = parseTable(zhSource, "EnTable").map;
const entry = parseEntry(zhSource);
const zhIds = [...zhTable.keys()];
const enIds = [...enTable.keys()];
const entryIds = [...entry.keys()];

// 1. 常量名一一对应、数量相等、和上游中文表对得上。
same(zhIds.length === enIds.length, "ZhTable 和 EnTable 数量相等", `${zhIds.length} / ${enIds.length}`);
same(zhIds.every((id, i) => enIds[i] === id), "ZhTable 和 EnTable 常量名一一对应（顺序也一致）");
same(zhIds.length === zh.size, "ZhTable 数量和上游 zh-CN.ts 词条数一致", `${zhIds.length} / ${zh.size}`);
same(enIds.length === zh.size, "EnTable 数量和上游 zh-CN.ts 词条数一致", `${enIds.length} / ${zh.size}`);

// 2. EnTable 值里没有残留中文（除了上游原文就带中文的和回落中文的）。
const cjk = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]/;
const upstreamMissing = zhIds.filter((id) => !en.has(id));
const cjkInEn = enIds.filter((id) => cjk.test(enTable.get(id)));
const unexpectedCjk = cjkInEn.filter((id) => !EN_CJK_ALLOWED.includes(id) && !upstreamMissing.includes(id));
same(unexpectedCjk.length === 0, "EnTable 值里没有不该出现的中文", unexpectedCjk.join("、"));
if (cjkInEn.length > 0) {
  console.log("    EnTable 里带中文/日文的值（如实列出）：");
  for (const id of cjkInEn) {
    const why = upstreamMissing.includes(id) ? "上游英文缺，回落中文" : EN_CJK_ALLOWED.includes(id) ? "上游英文原文如此" : "不该出现！";
    console.log(`      ${id} = ${JSON.stringify(enTable.get(id))}（${why}）`);
  }
}

// 3. 回落中文的条目正好是上游英文缺的那些；ICU 的改成了 {count}。
const fallbackIds = enIds.filter((id) => enTable.get(id) === zhTable.get(id) && upstreamMissing.includes(id));
same(
  fallbackIds.length === upstreamMissing.length,
  "回落中文的条目正好是上游英文缺的那些", `缺 ${upstreamMissing.length} 条：${upstreamMissing.join("、")}`,
);
same(upstreamMissing.every((id) => enNotes.get(id)?.startsWith("上游英文缺")), "这几条在行尾注明了回落");
same(ICU_IDS.every((id) => en.has(id) && ICU_PATTERN.test(en.get(id))), "清单里的 3 条 ICU 复数词条上游还在");
same(ICU_IDS.every((id) => !ICU_PATTERN.test(enTable.get(id)) && enTable.get(id).includes("{count}")), "这 3 条在 EnTable 里改成了普通 {count} 占位");
const anyIcuLeft = enIds.filter((id) => ICU_PATTERN.test(enTable.get(id)));
same(anyIcuLeft.length === 0, "EnTable 里没有残留 ICU 复数原文", anyIcuLeft.join("、"));

// 4. Zh 入口和两张表互相覆盖。
same(entryIds.length === zhIds.length, "Zh 入口属性数量和表一致", `${entryIds.length} / ${zhIds.length}`);
same(entryIds.every((id) => { const [name, enName, zhName] = entry.get(id); return name === enName && name === zhName; }), "Zh 入口三处名字互相对应");
same(zhIds.every((id) => entry.has(id)), "ZhTable 的每个常量都在 Zh 入口里有属性", zhIds.filter((id) => !entry.has(id)).join("、"));

// 5. ZhTable 的值和上游 zh-CN.ts 逐条一致。
const zhDiff = zhIds.filter((id) => zh.get(id) !== zhTable.get(id)).concat([...zh.keys()].filter((id) => !zhTable.has(id)));
same(zhDiff.length === 0, "ZhTable 的值和上游 zh-CN.ts 逐条一致", zhDiff.slice(0, 5).join("、"));

// 6. 生成器重跑一遍产物不变（有 gradle 在跑就跳过，等下一轮再查）。
try {
  statSync(gradleLock);
  console.log(`  – 跳过「重跑产物不变」：有人在跑 gradle（${gradleLock}）`);
} catch {
  execFileSync(process.execPath, [join(root, "tools", "gen-strings.mjs")], { cwd: root, stdio: "ignore" });
  same(readFileSync(zhFile, "utf8") === zhSource, "生成器重跑一遍产物逐字节相同");
}

if (failures > 0) {
  console.log(`test-strings：${failures} 处对不上`);
  process.exit(1);
}
console.log("test-strings：全部对上");
