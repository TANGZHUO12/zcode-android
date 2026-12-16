#!/usr/bin/env node
// 从 ZCode 源码生成官方内置技能的描述表（中文、英文两套 + 按当前语言取值的入口）：
//
//   node tools/gen-builtin-skills.mjs
//
// 源头是 upstream/ZCode/packages/ui/src/lib/builtinSkillI18n.ts：`/` 和 `$` 面板对官方插件里的技能
// 用这张表替换成界面语言的描述（技能自带的描述多是英文）。表里每条有 zh-CN 和 en-US 两份，做法和 gen-strings.mjs
// 一样两份都取上，由入口按界面语言挑。产物：android/app/src/main/java/com/tangzhuo/zcode/ui/composer/BuiltinSkills.kt，
// 不要手改。三个部分：
//
//   descriptionsTable  中文原文，逐条照抄 zh-CN（中文文案一个字节不动）；
//   descriptionsEn     同一批技能的英文，照抄 en-US，键和中文表一一对应。上游英文缺的（没有 en-US、或者是空串）
//                      回落中文原文（行尾注明）；
//   descriptions       入口，调用点只看它：当前语言是英文取英文表，否则取中文表。
//
// 换了上游版本后在仓库根目录重跑这个脚本。
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = readFileSync(
  join(root, "upstream", "ZCode", "packages", "ui", "src", "lib", "builtinSkillI18n.ts"),
  "utf8",
);
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "composer", "BuiltinSkills.kt");

/** 取一段源码里的全部双引号字符串字面量（TypeScript 的双引号字符串和 JSON 兼容）。 */
function stringLiterals(block) {
  return [...block.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((match) => JSON.parse(match[0]));
}

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`在 builtinSkillI18n.ts 里找不到 ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`在 builtinSkillI18n.ts 里找不到 ${endMarker}`);
  return source.slice(start, end);
}

// 这两个清单的收尾不一样：插件名是 new Set([…])，收在「]);」上；路径片段是数组字面量，收在「];」上。
const pluginNames = stringLiterals(section("const OFFICIAL_BUILTIN_PLUGIN_NAMES", "]);"));
const pathMarkers = stringLiterals(section("const OFFICIAL_PLUGIN_PATH_MARKERS", "];"));

// 描述表的一条：两格缩进的 `"技能名": {` 开头，到两格缩进的 `},` 为止；中间每个语言一行，值的写法和 JSON 的双引号字符串一样。
const ENTRY = /^ {2}"((?:[^"\\]|\\.)*)":\s*\{\n([\s\S]*?)\n {2}\},?$/gm;
const FIELD = /^\s*"(zh-CN|en-US)":\s*("(?:[^"\\]|\\.)*")\s*,?\s*$/gm;

/** 一条里各个语言的值：{ "zh-CN": 文本, "en-US": 文本 }。除了这两种语言行还有别的东西，说明源文件的写法变了。 */
function parseEntry(name, body) {
  const values = {};
  for (const match of body.matchAll(FIELD)) {
    if (values[match[1]] !== undefined) throw new Error(`内置技能 ${name} 的 ${match[1]} 写了两次`);
    values[match[1]] = JSON.parse(match[2]);
  }
  if (body.replace(FIELD, "").trim() !== "") {
    throw new Error(`内置技能 ${name} 这一条里有认不出的写法（换了引号，还是加了别的语言？）：\n${body}`);
  }
  return values;
}

const table = section("const BUILTIN_SKILL_DESCRIPTIONS", "\n};");
const parsed = [];
for (const match of table.matchAll(ENTRY)) {
  const name = JSON.parse(`"${match[1]}"`);
  parsed.push([name, parseEntry(name, match[2])]);
}
// 条数对不上说明源文件的写法变了：认出的条数要等于表里的条头数，每条正好一个 zh-CN，认出英文的条数要等于表里 en-US 的个数。
const heads = [...table.matchAll(/^ {2}"(?:[^"\\]|\\.)*":\s*\{\s*$/gm)].length;
const zhExpected = [...table.matchAll(/"zh-CN":/g)].length;
const enExpected = [...table.matchAll(/"en-US":/g)].length;
if (parsed.length !== heads) throw new Error(`解析到 ${parsed.length} 条内置技能描述，源文件里有 ${heads} 条；格式可能变了`);
const withChinese = parsed.filter(([, values]) => values["zh-CN"] !== undefined).length;
const withEnglish = parsed.filter(([, values]) => values["en-US"] !== undefined).length;
if (withChinese !== zhExpected) throw new Error(`认出中文的只有 ${withChinese} 条，源文件里有 ${zhExpected} 个 zh-CN；格式可能变了`);
if (withEnglish !== enExpected) throw new Error(`认出 ${withEnglish} 条英文描述，源文件里有 ${enExpected} 个 en-US；格式可能变了`);

/** 每条：[技能名, 中文, 英文]；清单以中文为准，没有中文的那条不生成（上游的类型要求两份都有，真少了这里说一声）。
 *  上游没给英文、或者给的是空串时英文记成 undefined。 */
const entries = [];
for (const [name, values] of parsed) {
  if (values["zh-CN"] === undefined) {
    console.log(`内置技能 ${name} 没有 zh-CN，不生成`);
    continue;
  }
  entries.push([name, values["zh-CN"], values["en-US"] === "" ? undefined : values["en-US"]]);
}

const kotlinString = (value) => JSON.stringify(value).replace(/\$/g, "\\$");
const list = (values) => values.map((value) => `        ${kotlinString(value)},`).join("\n");
/** 表里的几行：`"技能名" to "描述",`，[note] 有内容的话写在行尾注释里。 */
const pairs = (rows) => rows.map(([name, text, note]) => `        ${kotlinString(name)} to ${kotlinString(text)},${note ? ` // ${note}` : ""}`).join("\n");

// 中文表照抄；英文表上游有英文的照抄，缺的回落中文原文并在行尾注明（和 gen-strings.mjs 一样）。
const zhRows = [];
const enRows = [];
const missing = [];
for (const [name, chinese, english] of entries) {
  zhRows.push([name, chinese, ""]);
  if (english === undefined) {
    missing.push(name);
    enRows.push([name, chinese, "上游英文缺这条，回落中文原文"]);
  } else {
    enRows.push([name, english, ""]);
  }
}
if (missing.length > 0) console.log(`${missing.length} 条内置技能上游没有英文，英文表回落中文原文：${missing.join("、")}`);

writeFileSync(
  outFile,
  `package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.AppLanguage

// 由 tools/gen-builtin-skills.mjs 从 ZCode 源码生成（packages/ui/src/lib/builtinSkillI18n.ts），不要手改。
// 官方插件里的内置技能在 / 和 $ 面板里显示这里的描述（技能自带的描述多是英文）；其它技能显示自带的描述。三个部分：
// - descriptionsTable：中文原文，逐条照抄 zh-CN（中文文案一个字节不动）；
// - descriptionsEn：同一批技能的英文，照抄 en-US，键和中文表一一对应。上游英文缺的回落中文原文（行尾注明）；
// - descriptions：入口，调用点只看它，按当前语言（AppLanguage.current）取上面两张表之一。
// 换了上游版本后在仓库根目录重跑 node tools/gen-builtin-skills.mjs。

object BuiltinSkills {
    /** 官方内置插件的 manifest 名字。 */
    val officialPluginNames: Set<String> = setOf(
${list(pluginNames)}
    )

    /** 官方内置插件安装后的路径里都会出现的片段（插件名拿不到时按路径判断）。 */
    val officialPathMarkers: List<String> = listOf(
${list(pathMarkers)}
    )

    /** 技能名 → 中文描述（zh-CN 原文）。 */
    val descriptionsTable: Map<String, String> = mapOf(
${pairs(zhRows)}
    )

    /** 同一批技能的英文描述（en-US 原文；上游缺的在行尾注明，回落了中文原文）。 */
    val descriptionsEn: Map<String, String> = mapOf(
${pairs(enRows)}
    )

    /** 入口：当前语言是英文取 [descriptionsEn]，否则取 [descriptionsTable]。每次取值才查语言，切语言不用改调用点。 */
    val descriptions: Map<String, String>
        get() = if (AppLanguage.current == AppLanguage.EN_US) descriptionsEn else descriptionsTable
}
`,
);
console.log(
  `generated ${entries.length} builtin skill descriptions (zh table + en table${missing.length > 0 ? `，其中 ${missing.length} 条回落中文` : ""} + entry) → ${outFile}`,
);
