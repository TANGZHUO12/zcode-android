#!/usr/bin/env node
// 从 ZCode 的中文语言包生成界面文案常量：
//
//   node tools/gen-strings.mjs
//
// 源头是 upstream/ZCode/packages/ui/src/i18n/locales/zh-CN.ts。产物是
// android/app/src/main/java/com/tangzhuo/zcode/ui/Zh.kt：每个词条一个常量，名字由词条 id 转成大写蛇形
// （chat.queue.title → CHAT_QUEUE_TITLE，chat.longRunning.elapsedSeconds → CHAT_LONG_RUNNING_ELAPSED_SECONDS），后面注明 id。带占位符的词条原样保留 `{count}` 这类占位符。
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = readFileSync(join(root, "upstream", "ZCode", "packages", "ui", "src", "i18n", "locales", "zh-CN.ts"), "utf8");
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "Zh.kt");

const entries = [];
// 值有三种写法：双引号字符串、单引号字符串（少数几条，比如文案里带双引号的）、反引号模板。
const VALUE = /^ {2}"([^"]+)":\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`),?\s*$/gm;
for (const match of source.matchAll(VALUE)) {
  const id = match[1];
  const raw = match[2];
  const text = raw.startsWith("`") ? raw.slice(1, -1) : raw.startsWith("'") ? parseSingleQuoted(raw) : JSON.parse(raw);
  entries.push([id, text]);
}
const expected = source.split("\n").filter((line) => /^ {2}"[^"]+":\s*["'`]/.test(line)).length;
if (entries.length < expected) throw new Error(`只解析到 ${entries.length} 条，源文件里至少有 ${expected} 条；格式可能变了`);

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

const lines = entries.map(([id, text]) => `    const val ${nameOf(id)} = ${kotlin(text)} // ${id}`);
writeFileSync(
  outFile,
  `package com.tangzhuo.zcode.ui

// 由 tools/gen-strings.mjs 从 ZCode 的中文语言包生成（packages/ui/src/i18n/locales/zh-CN.ts），不要手改。
// 界面文案一律从这里取原文，常量名后面注着词条 id。带占位符的（{count} 等）在用的地方替换。

/** ZCode 界面的全部中文文案。 */
object Zh {
${lines.join("\n")}
}
`,
);
console.log(`generated ${entries.length} strings → ${outFile}`);
