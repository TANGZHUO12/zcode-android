#!/usr/bin/env node
// 把 ZCode 的十套代码主题（上游 lib/codePreviewPreferences.ts 的 CODE_PREVIEW_THEME_OPTIONS）的颜色
// 从 shiki 的主题数据里提出来，生成 Compose 这边能用的 SyntaxTheme：
//
//   node tools/gen-code-themes.mjs
//
// 渲染库（dev.snipme:highlights）只有九种语法类别，所以这里用几个代表性的 TextMate scope 去 shiki 的
// 规则里取色（最具体的那条规则赢），而不是逐条搬规则。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const themesDir = join(root, "upstream", "ZCode", "node_modules", "@shikijs", "themes", "dist");
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "theme", "CodeThemes.kt");

/** 顺序照上游。 */
const THEMES = [
  "github-light", "github-dark", "vitesse-light", "vitesse-dark", "min-light", "min-dark",
  "github-light-high-contrast", "github-dark-high-contrast", "catppuccin-latte", "catppuccin-mocha",
];

/**
 * 渲染库的每个槽位用哪些 token 去取色（前面的优先）。一个 token 的 scope 是一串从粗到细的名字
 * （比如 `source.ts` → `keyword.control.ts`），主题里的规则只要等于其中某一级、或是它的前缀就算命中。
 */
const PROBES = {
  keyword: [["source.ts", "keyword.control.ts"], ["source.ts", "storage.type.ts"], ["source", "keyword"]],
  string: [["source.ts", "string.quoted.double.ts"], ["source", "string"]],
  literal: [["source.ts", "constant.numeric.decimal.ts"], ["source", "constant.numeric"], ["source", "constant"]],
  comment: [["source.ts", "comment.line.double-slash.ts"], ["source", "comment.line"], ["source", "comment"]],
  multilineComment: [["source.ts", "comment.block.ts"], ["source", "comment.block"], ["source", "comment"]],
  metadata: [["source.ts", "meta.decorator.ts", "entity.name.function.ts"], ["source.java", "meta.annotation.java", "entity.name.type.java"], ["source", "entity.name.function"], ["source", "entity.name"]],
  punctuation: [["source.ts", "punctuation.terminator.statement.ts"], ["source", "punctuation.terminator"], ["source", "punctuation"], ["source", "keyword.operator"]],
  mark: [["markup", "heading"], ["markup", "bold"], ["text", "entity.name.tag"]],
};

function load(id) {
  const text = readFileSync(join(themesDir, `${id}.mjs`), "utf8");
  const literal = text.match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
  if (!literal) throw new Error(`no theme data in ${id}.mjs`);
  return JSON.parse(JSON.parse(literal[1]));
}

/** TextMate 的匹配：规则的 scope 命中 token 的某一级 scope（相等，或是它的前缀）就算命中，最具体的那条赢。 */
function colorFor(theme, probes) {
  for (const scopes of probes) {
    let best = null;
    let bestLength = -1;
    for (const rule of theme.tokenColors) {
      const foreground = rule.settings?.foreground;
      if (!foreground || !rule.scope) continue;
      for (const scope of [].concat(rule.scope)) {
        const hit = scopes.some((level) => level === scope || level.startsWith(`${scope}.`));
        if (hit && scope.length >= bestLength) {
          best = foreground;
          bestLength = scope.length;
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/** "#abc"、"#aabbcc"、"#aabbccdd" → Kotlin 的 ARGB Int。原色里的透明度不要（代码块的底是不透明的卡片色），一律不透明。 */
function argb(hex) {
  let value = hex.replace("#", "");
  if (value.length === 3) value = value.split("").map((c) => c + c).join("");
  const n = Number.parseInt("ff" + value.slice(0, 6), 16);
  return n > 0x7fffffff ? `0x${(n >>> 0).toString(16).toUpperCase()}.toInt()` : `0x${n.toString(16).toUpperCase()}`;
}

const entries = THEMES.map((id) => {
  const theme = load(id);
  // 默认文字色：一般取 editor.foreground；min 这两套没有这个键，用的是第一条不带 scope 的规则。
  const code = theme.colors["editor.foreground"] ?? theme.tokenColors.find((rule) => !rule.scope)?.settings?.foreground;
  if (!code) throw new Error(`no default foreground in ${id}`);
  const slots = { code };
  for (const [slot, probes] of Object.entries(PROBES)) slots[slot] = colorFor(theme, probes) ?? code;
  return `        "${id}" to SyntaxTheme(\n` +
    `            key = "${id}",\n` +
    Object.entries(slots).map(([slot, hex]) => `            ${slot} = ${argb(hex)},`).join("\n") + "\n" +
    `        ),`;
});

const source = `package com.tangzhuo.zcode.ui.theme

// 由 tools/gen-code-themes.mjs 从 shiki 的主题数据生成，不要手改；要换主题就改脚本顶部的清单再重新生成。

import dev.snipme.highlights.model.SyntaxTheme

/**
 * ZCode 的十套代码主题，颜色取自 shiki 的同名主题（上游 \ CODE_PREVIEW_THEME_OPTIONS \）。
 * 渲染库只分九种语法类别，每个类别的颜色是按几个代表性的 TextMate scope 从主题规则里取的。
 */
object CodeThemes {
    private val themes: Map<String, SyntaxTheme> = mapOf(
${entries.join("\n")}
    )

    /** 按 shiki 的主题 ID 取；不认识的 ID 退回 GitHub Light。 */
    fun get(id: String): SyntaxTheme = themes[id] ?: themes.getValue("github-light")
}
`.replace("\\ CODE_PREVIEW_THEME_OPTIONS \\", "CODE_PREVIEW_THEME_OPTIONS");

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, source);
console.log(`code themes: ${THEMES.length} → ${outFile}`);
