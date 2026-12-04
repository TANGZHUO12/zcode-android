#!/usr/bin/env node
// 从 ZCode 源码生成官方内置技能的中文描述表：
//
//   node tools/gen-builtin-skills.mjs
//
// 源头是 upstream/ZCode/packages/ui/src/lib/builtinSkillI18n.ts：`/` 和 `$` 面板对官方插件里的技能
// 用这张表替换成界面语言的描述（技能自带的描述多是英文）。界面只做中文，所以只取 zh-CN 那一份。
// 产物：android/app/src/main/java/com/tangzhuo/zcode/ui/composer/BuiltinSkills.kt，不要手改。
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

const pluginNames = stringLiterals(section("const OFFICIAL_BUILTIN_PLUGIN_NAMES", "]);"));
const pathMarkers = stringLiterals(section("const OFFICIAL_PLUGIN_PATH_MARKERS", "];"));
const table = section("const BUILTIN_SKILL_DESCRIPTIONS", "\n};");
const entries = [];
for (const match of table.matchAll(/^\s*"((?:[^"\\]|\\.)*)":\s*\{\s*"zh-CN":\s*("(?:[^"\\]|\\.)*")/gm)) {
  entries.push([JSON.parse(`"${match[1]}"`), JSON.parse(match[2])]);
}
// 源文件里每个条目正好一个 zh-CN；解析出来的条数对不上说明源文件的写法变了。
const expected = [...table.matchAll(/"zh-CN":/g)].length;
if (entries.length !== expected) throw new Error(`解析到 ${entries.length} 条内置技能描述，源文件里有 ${expected} 条；格式可能变了`);

const kotlinString = (value) => JSON.stringify(value).replace(/\$/g, "\\$");
const list = (values) => values.map((value) => `        ${kotlinString(value)},`).join("\n");

writeFileSync(
  outFile,
  `package com.tangzhuo.zcode.ui.composer

// 由 tools/gen-builtin-skills.mjs 从 ZCode 源码生成（packages/ui/src/lib/builtinSkillI18n.ts），不要手改。
// 官方插件里的内置技能在 / 和 $ 面板里显示这里的中文描述；其它技能显示自带的描述。

object BuiltinSkills {
    /** 官方内置插件的 manifest 名字。 */
    val officialPluginNames: Set<String> = setOf(
${list(pluginNames)}
    )

    /** 官方内置插件安装后的路径里都会出现的片段（插件名拿不到时按路径判断）。 */
    val officialPathMarkers: List<String> = listOf(
${list(pathMarkers)}
    )

    /** 技能名 → 中文描述。 */
    val descriptions: Map<String, String> = mapOf(
${entries.map(([name, text]) => `        ${kotlinString(name)} to ${kotlinString(text)},`).join("\n")}
    )
}
`,
);
console.log(`generated ${entries.length} builtin skill descriptions → ${outFile}`);
