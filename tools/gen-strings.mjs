#!/usr/bin/env node
// 从 ZCode 的语言包生成界面文案常量：
//
//   node tools/gen-strings.mjs
//
// 源头是 upstream/ZCode/packages/ui/src/i18n/locales/zh-CN.ts 和 en-US.ts。产物是
// android/app/src/main/java/com/tangzhuo/zcode/ui/Zh.kt，里面三个部分：
//
//   object ZhTable  中文文案，逐条照抄 zh-CN.ts；每个词条一个 const val，名字由词条 id 转成大写蛇形
//                   （chat.queue.title → CHAT_QUEUE_TITLE，chat.longRunning.elapsedSeconds →
//                   CHAT_LONG_RUNNING_ELAPSED_SECONDS），后面注明 id。
//   object EnTable  同一批词条的英文文案，照抄 en-US.ts，常量名和 ZhTable 一一对应。上游英文缺的
//                   词条回落中文原文（行尾注明）；上游写成 ICU 复数的词条改写成普通 {count} 占位文本
//                   （行尾注明）。上游英文有而中文没有的词条不生成——清单以中文表为准。
//   object Zh       入口，全部调用点只看它：每条按当前语言（AppLanguage.current）取英文表或中文表。
//
// 带占位符的词条原样保留 {count} 这类占位符，在用的地方替换。换成上游的新版本后重跑这个脚本。
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const locales = join(root, "upstream", "ZCode", "packages", "ui", "src", "i18n", "locales");
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "Zh.kt");

// 值有三种写法：双引号字符串、单引号字符串（少数几条，比如文案里带双引号的）、反引号模板。
const VALUE = /^ {2}"([^"]+)":\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`),?\s*$/gm;
// ICU 复数的形状：{count, plural, one {…} other {…}}。
const ICU_PATTERN = /\{\s*\w+\s*,\s*plural\s*,/;

// 上游有 3 条把复数写成 ICU 语法（{count, plural, one {…} other {…}}），安卓的格式化器不认 ICU。
// 照英文原文的意思改写成不分单复数的说法；以后上游又冒出新的 ICU 词条时在这里加一条，别让坏原文溜进表里。
const ICU_PLAIN = {
  "extensions.logs.copied": "Copied {count} logs",
  "chat.toolCall.session.found": "Found {count} sessions",
  "chat.toolCall.session.count": "{count} sessions",
};

const zh = parse(join(locales, "zh-CN.ts"));
const en = parse(join(locales, "en-US.ts"));

const used = new Set();
const nameOf = (id) => {
  // 驼峰也拆开：elapsedSeconds → ELAPSED_SECONDS，名字好猜。
  const base = id.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase() || "EMPTY";
  let name = /^\d/.test(base) ? `N_${base}` : base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  used.add(name);
  return name;
};
const kotlin = (text) => JSON.stringify(text).replace(/\$/g, "\\$");

// 三部分按同一份中文词条生成（顺序、常量名都一致），所以同一个 id 两边名字相同，Zh 入口才能一键切换。
const zhLines = [];
const enLines = [];
const entryLines = [];
for (const [id, text] of zh.entries) {
  const name = nameOf(id);
  zhLines.push(`    const val ${name} = ${kotlin(text)} // ${id}`);
  const english = en.map.get(id);
  if (english === undefined) {
    // 上游英文没这条：英文表回落中文原文（默认语言内容最全，缺词条时不露 key）。
    enLines.push(`    const val ${name} = ${kotlin(text)} // ${id} ·上游英文缺这条，回落中文原文`);
  } else if (ICU_PATTERN.test(english)) {
    const plain = ICU_PLAIN[id];
    if (!plain) throw new Error(`上游英文的 ${id} 写成了 ICU 复数，gen-strings.mjs 的 ICU_PLAIN 里还没有它的普通写法：${english}`);
    enLines.push(`    const val ${name} = ${kotlin(plain)} // ${id} ·上游是 ICU 复数，改成不分单复数的 {count} 占位`);
  } else {
    enLines.push(`    const val ${name} = ${kotlin(english)} // ${id}`);
  }
  entryLines.push(`    val ${name} get() = if (english) EnTable.${name} else ZhTable.${name} // ${id}`);
}
const enOnly = [...en.map.keys()].filter((id) => !zh.map.has(id));
if (enOnly.length > 0) console.log(`上游英文有而中文没有的 ${enOnly.length} 条不生成（清单以中文表为准）：${enOnly.join("、")}`);

writeFileSync(
  outFile,
  `package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage

// 由 tools/gen-strings.mjs 从 ZCode 的语言包生成（packages/ui/src/i18n/locales/zh-CN.ts 和 en-US.ts），
// 换了上游版本后在仓库根目录重跑 node tools/gen-strings.mjs，不要手改。三个部分：
// - ZhTable：中文原文，逐条照抄 zh-CN.ts（中文文案一个字节不动）；
// - EnTable：英文原文，照抄 en-US.ts，常量名和 ZhTable 一一对应。上游英文缺的词条回落中文原文、
//   上游写成 ICU 复数的词条改成普通 {count} 占位文本（都在行尾注明）；
// - Zh：入口，界面文案一律从这里取，每条按当前语言（AppLanguage.current）取英文表或中文表。
// 常量名后面注着词条 id。带占位符的（{count} 等）在用的地方替换。上游英文有而中文没有的词条不生成。

/** ZCode 界面的全部中文文案（zh-CN.ts 原文）。 */
object ZhTable {
${zhLines.join("\n")}
}

/** 同一批词条的英文文案（en-US.ts 原文；缺的和 ICU 的见行尾注释）。 */
object EnTable {
${enLines.join("\n")}
}

/** 界面文案入口：当前语言是英文取 [EnTable]，否则取 [ZhTable]。每条取值时才查语言，切语言不用改调用点。 */
object Zh {
    // 读的是 AppLanguage.current（Compose 快照状态）：组合里经它取文案，语言一变整树重组。
    private val english: Boolean
        get() = AppLanguage.current == AppLanguage.EN_US

${entryLines.join("\n")}
}
`,
);
console.log(`generated ${zh.entries.length} strings (zh table + en table + entry points) → ${outFile}`);

/** 把一个上游语言包解析成词条表（保持文件里的先后）。 */
function parse(file) {
  const source = readFileSync(file, "utf8");
  const entries = [];
  for (const match of source.matchAll(VALUE)) {
    const id = match[1];
    const raw = match[2];
    const text = raw.startsWith("`") ? raw.slice(1, -1) : raw.startsWith("'") ? parseSingleQuoted(raw) : JSON.parse(raw);
    entries.push([id, text]);
  }
  const expected = source.split("\n").filter((line) => /^ {2}"[^"]+":\s*["'`]/.test(line)).length;
  if (entries.length < expected) throw new Error(`${file} 只解析到 ${entries.length} 条，源文件里至少有 ${expected} 条；格式可能变了`);
  return { entries, map: new Map(entries) };
}

/** 单引号字符串按 JS 的转义规则还原成文本（JSON.parse 不认单引号）。 */
function parseSingleQuoted(raw) {
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== "\\") {
      out += body[i];
      continue;
    }
    const next = body[i + 1];
    i += 1;
    if (next === "u") {
      out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16));
      i += 4;
    } else if (next === "x") {
      out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" }[next] ?? next;
    }
  }
  return out;
}
