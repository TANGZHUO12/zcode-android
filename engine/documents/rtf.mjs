// RTF：剥掉控制字，留下文字。支持常见的段落/换行/制表/Unicode 转义；
// 字体表、颜色表、样式表、图片、页眉页脚这些「不是正文」的组整个跳过。
import { readFileSync } from "node:fs";
import { decodeText } from "./zip.mjs";
import { LIMITS, parseLineRange } from "./limits.mjs";

const SKIP_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr",
  "footerl", "footerr", "footnote", "annotation", "field", "fldinst", "listtable", "listoverridetable",
  "rsidtbl", "generator", "themedata", "colorschememapping", "latentstyles", "datastore", "xmlnstbl",
]);

/** 读 rtf。options：{ range（行范围） } */
export function readRtf(file, options = {}) {
  const { text, encoding } = decodeText(readFileSync(file));
  const plain = strip(text);
  const lines = plain.split("\n");
  const note = encoding === "utf-8" ? "" : `；按 ${encoding} 解码`;
  // 只看结构（mode=outline）：rtf 里没有可靠的标题信息，只报行数。
  if (options.mode === "outline") {
    return { outline: true, summary: `[rtf] 共 ${lines.length} 行${note}（rtf 没有结构信息，用 range 参数分段读）`, markdown: "" };
  }
  // 行范围和纯文本是同一套写法（"100-200" / "50" / 不写）。原来结束行不生效：to 永远算到文件末尾（2026-12-07 修）。
  const wanted = parseLineRange(options.range, lines.length, LIMITS.defaultLines);
  const more = wanted.to < lines.length ? `；还有 ${lines.length - wanted.to} 行，用 range="${wanted.to + 1}-${Math.min(lines.length, wanted.to + LIMITS.defaultLines)}" 继续` : "";
  return {
    summary: `[rtf] ${lines.length} 行${note}；本次 ${wanted.from}-${wanted.to} 行${more}`,
    markdown: lines.slice(wanted.from - 1, wanted.to).join("\n"),
  };
}

/** 把 RTF 源码变成纯文字。 */
export function strip(source) {
  let out = "";
  let index = 0;
  // 每层花括号一个状态：这一层要不要整段跳过（进了字体表之类）。
  const stack = [];
  let skipping = false;
  let unicodeSkip = 0; // \uN 后面的替代字符数（\uN? 的 ? 是一个替代字符，要吃掉）

  const pushText = (ch) => {
    if (unicodeSkip > 0) {
      unicodeSkip -= 1;
      return;
    }
    if (!skipping) out += ch;
  };

  while (index < source.length) {
    const ch = source[index];
    if (ch === "{") {
      stack.push(skipping);
      index += 1;
      // 组开头紧跟 \* 的，整组是「可忽略的目的」。
      if (source.startsWith("\\*", index)) skipping = true;
      continue;
    }
    if (ch === "}") {
      skipping = stack.length > 0 ? stack.pop() : false;
      index += 1;
      continue;
    }
    if (ch === "\\") {
      const next = source[index + 1];
      if (next === undefined) break;
      if (next === "'") {
        // \'hh：一个字节（中文 RTF 一般不用，遇到就按 latin1 放进去）
        const hex = source.slice(index + 2, index + 4);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) pushText(String.fromCharCode(code));
        index += 4;
        continue;
      }
      if (!/[a-zA-Z]/.test(next)) {
        // 转义字符：\\ \{ \} 等
        const map = { "\\": "\\", "{": "{", "}": "}", "~": "\u00a0", "-": "", _: "-" };
        if (next in map) pushText(map[next]);
        index += 2;
        continue;
      }
      // 控制字：字母 + 可选参数 + 可选一个空格
      let cursor = index + 1;
      let word = "";
      while (cursor < source.length && /[a-zA-Z]/.test(source[cursor])) {
        word += source[cursor];
        cursor += 1;
      }
      let parameter = "";
      if (source[cursor] === "-" || /[0-9]/.test(source[cursor] ?? "")) {
        if (source[cursor] === "-") {
          parameter += "-";
          cursor += 1;
        }
        while (cursor < source.length && /[0-9]/.test(source[cursor])) {
          parameter += source[cursor];
          cursor += 1;
        }
      }
      if (source[cursor] === " ") cursor += 1;
      index = cursor;

      if (SKIP_DESTINATIONS.has(word)) {
        skipping = true;
        continue;
      }
      if (word === "par" || word === "line" || word === "sect" || word === "row") {
        if (!skipping) out += "\n";
      } else if (word === "tab") {
        if (!skipping) out += "\t";
      } else if (word === "cell") {
        if (!skipping) out += " | ";
      } else if (word === "u" && parameter !== "") {
        let code = Number(parameter);
        if (code < 0) code += 65536;
        pushText(String.fromCharCode(code));
        unicodeSkip = 1;
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      index += 1;
      continue;
    }
    pushText(ch);
    index += 1;
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
