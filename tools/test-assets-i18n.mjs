#!/usr/bin/env node
// 核对内置网页资产的英文那一套（会被全量测试循环跑到）：
//
//   node tools/test-assets-i18n.mjs
//
// 中文是默认那一套，原样不动：assets/viewer/、assets/terminal/、assets/nas-guide.txt。别的语言是「覆盖层」，只放带文案的
// 手写文件，文件名和中文那一份一样，加载时按当前界面语言取（放法和取法见 ui/panel/LocalizedAssets.kt）：
//   viewer/<文件>        → viewer-en-US/<文件>       只放手写的页面文件；pdf.js、第三方库没有语言，照旧读 viewer/ 里的
//   terminal/index.html  → terminal-en-US/index.html
//   nas-guide.txt        → nas-guide-en-US.txt
//
// 这里核对：
//   1. 覆盖层里文件齐全也不多：中文的手写文件里，只要页面文字或字符串里有中文，英文就得有同名的一份；
//      中文只在注释里的（viewer.css）不放，白占一份没有意义
//   2. 英文每一份和中文同名文件「代码一样、只换了文案」：去掉注释、把字符串换成占位之后两边逐字相同
//   3. 字符串逐条配对、两边条数相等：不含中文的（'opened'、'error' 这种）必须原样一样；含中文的那条，英文里不能再有中文、
//      不能是空的、不能带网址。注释不翻（注释是给改代码的人看的，照旧写中文）
//   4. 英文页面里的本地引用都指得到文件（先找英文那一份，再找中文那一份），pdf.js 那几个路径原样没动
//   5. 英文页面脚本语法没问题（node --check；<script> 里那段用 vm 解析一遍）
//   6. 中文那一份没被改动：和 ZH_SHA256 里钉着的指纹一致
//   7. NAS 说明：英文和中文行数相等，空行的位置、每行的缩进都一样，英文里没有中文
//   8. res/values-en/strings.xml 和 values/strings.xml 条目一一对应、顺序相同、占位符一样，英文里没有中文（app_name 是品牌名，不翻）
//   9. 加载处确实按语言取：DocumentViewer、TerminalPane 读 asset 时经过 LocalizedAssets
//
// 只需要开发机上的 Node 24（先 source tools/env.sh），不碰手机、不跑 Gradle。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import vm from "node:vm";
import { AUTHORED_FILES } from "./fetch-viewer-assets.mjs";

const root = resolve(import.meta.dirname, "..");
const assets = join(root, "android", "app", "src", "main", "assets");
const res = join(root, "android", "app", "src", "main", "res");
const panel = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "panel");
const read = (file) => readFileSync(file, "utf8");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`需要 Node 24（当前 ${process.versions.node}，先 source tools/env.sh）`);
  process.exit(1);
}

// 覆盖层的语言 tag：要和 AppLanguage.EN_US 的 tag 对上（目录名后缀就是它）。
const TAG = "en-US";
// 手写的页面文件，按目录分。中文只在注释里的文件不会有英文那一份（第 1 项会算出来）。
const AUTHORED = { viewer: AUTHORED_FILES, terminal: ["index.html"] };
const NAS_GUIDE = "nas-guide.txt";

// 中文那一份的指纹。改了中文页面的文字或结构，第 6 项会报对不上：先把英文那一份照着改好，再把新指纹换进来。
const ZH_SHA256 = {
  "viewer/index.html": "d55d557e25e326b0942f8016f5e1edf890c5ec8bd4874f0aa2cf8f0747cb2d1e",
  "viewer/viewer.js": "b621523d48a5b91c3a894fd46dc2ce024082737c9d577bdc321f85e624b94304",
  "viewer/pdf-view.js": "177f4cc9f17c1c4c24d052db62e58d3fe0e8b08457f609781e93a4ca580fac33",
  "viewer/docx-view.js": "5399d770bfa7c9a0d5a46c96512523e51b69b7a956e1d0324f8a5a3ce67fb1d5",
  "viewer/xlsx-view.js": "c70139e35cec0b4fa3c9c4fbd598d05b850d249485dee3fd74e1a7aa81c399d5",
  "viewer/pptx-view.js": "2c31bfc483934798f9ac94405ec648e5a5c1bc3c4e702c2216cc826c079fa81e",
  "terminal/index.html": "819b9eb8f679519bb37fa50b18c4c2e65d0f40d9b89ad2be8cd8a1c8a8c8270c",
  "nas-guide.txt": "77ac13636c13601762590a379ebc7a343cf498b6aab4a3b3db0a59af350a6820",
};

let failures = 0;
const ok = (what, detail = "") => console.log(`  ✓ ${what}${detail ? `（${detail}）` : ""}`);
const bad = (what, detail = "") => { failures += 1; console.log(`  ✗ ${what}${detail ? `：${detail}` : ""}`); };
const same = (condition, what, detail = "") => (condition ? ok(what, detail) : bad(what, detail));

/** 一个字符算不算「中文」：汉字、假名、谚文，加上跟着它们走的 CJK 标点和全角符号（，。：「」（）、全角的＋－）。 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
const hasCjk = (text) => CJK.test(text);
/** 一个引用是不是外部地址（协议开头或 // 开头）。 */
const isExternal = (reference) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference);

/** 骨架里字符串占的位置。NUL 不会出现在源码里。 */
const PLACEHOLDER = "\u0000";

/** 两个字符串第一处不一样的位置；完全一样返回 -1。 */
function firstDiff(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) if (left[index] !== right[index]) return index;
  return left.length === right.length ? -1 : length;
}

/** 从 [index] 到行尾（不含换行；[limit] 之内找不到就是 [limit]）。 */
function lineEnd(source, index, limit) {
  const found = source.indexOf("\n", index);
  return found < 0 || found > limit ? limit : found;
}

/** 读一段用引号包起来的字符串。[index] 指向开头的引号；返回 [闭引号之后的位置, 引号里面的原文]。 */
function readQuoted(source, index, limit, quote) {
  let cursor = index + 1;
  while (cursor < limit) {
    const char = source[cursor];
    if (char === "\\") { cursor += 2; continue; }
    if (char === quote) return [cursor + 1, source.slice(index + 1, cursor)];
    if (char === "\n") break;
    cursor += 1;
  }
  throw new Error(`第 ${index} 个字符开始的字符串没有闭引号`);
}

/** [index] 指向模板字符串里 ${ 的那个 {；返回和它配对的 } 的位置。里面的字符串、嵌套模板、注释都跳过不计。 */
function matchBrace(source, index, limit) {
  let depth = 0;
  let cursor = index;
  while (cursor < limit) {
    const char = source[cursor];
    if (char === '"' || char === "'") { cursor = readQuoted(source, cursor, limit, char)[0]; continue; }
    if (char === "`") { cursor = skipTemplate(source, cursor, limit); continue; }
    if (char === "/" && source[cursor + 1] === "/") { cursor = lineEnd(source, cursor, limit); continue; }
    if (char === "/" && source[cursor + 1] === "*") {
      const end = source.indexOf("*/", cursor + 2);
      cursor = end < 0 || end + 2 > limit ? limit : end + 2;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return cursor;
    }
    cursor += 1;
  }
  throw new Error(`第 ${index} 个字符的 { 没有配对的 }`);
}

/** [index] 指向开头的反引号；返回这段模板字符串收尾反引号之后的位置（里面 ${…} 的部分交给 matchBrace）。 */
function skipTemplate(source, index, limit) {
  let cursor = index + 1;
  while (cursor < limit) {
    const char = source[cursor];
    if (char === "\\") { cursor += 2; continue; }
    if (char === "`") return cursor + 1;
    if (char === "$" && source[cursor + 1] === "{") { cursor = matchBrace(source, cursor + 1, limit) + 1; continue; }
    cursor += 1;
  }
  throw new Error(`第 ${index} 个字符开始的模板字符串没有收尾`);
}

/** 这些关键字后面紧跟的 / 是正则的开头，不是除号。 */
const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/** / 在这个位置是正则的开头吗：前面是运算符、括号、上面这些关键字就是；前面是个值（名字、数字、右括号）就是除号。 */
function startsRegex(last, word) {
  if (!last || !/[A-Za-z0-9_$)\]]/.test(last)) return true;
  return REGEX_KEYWORDS.has(word);
}

/**
 * 把一段 JS 切成片段：{ type: "code" | "comment" | "string" }。模板字符串按「一段固定文字一个 string」切开，里面的 ${…}
 * 当作一段 JS 递归切（表达式里的字符串也算一个 string）。正则字面量算 code。
 */
function jsTokens(source, from = 0, to = source.length) {
  const tokens = [];
  let code = "";
  let last = "";
  let word = "";
  const flush = () => { if (code) { tokens.push({ type: "code", text: code }); code = ""; } };
  // 记下上一个有意义的字符和紧挨着的单词（空白、注释不算）：判断 / 是除号还是正则的开头要用。
  const significant = (char) => {
    if (/\s/.test(char)) return;
    last = char;
    word = /[A-Za-z0-9_$]/.test(char) ? word + char : "";
  };
  let cursor = from;
  while (cursor < to) {
    const char = source[cursor];
    if (char === "/" && source[cursor + 1] === "/") {
      flush();
      const end = lineEnd(source, cursor, to);
      tokens.push({ type: "comment", text: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (char === "/" && source[cursor + 1] === "*") {
      flush();
      const end = source.indexOf("*/", cursor + 2);
      if (end < 0 || end + 2 > to) throw new Error(`第 ${cursor} 个字符开始的注释没有收尾`);
      tokens.push({ type: "comment", text: source.slice(cursor, end + 2) });
      cursor = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      flush();
      const [end, text] = readQuoted(source, cursor, to, char);
      tokens.push({ type: "string", text });
      cursor = end;
      significant(")");
      continue;
    }
    if (char === "`") {
      flush();
      // 一整个模板字符串算一条：几段固定文字各是一个 string，用同一个 template 编号归到一起。
      const template = templateSerial++;
      let start = cursor + 1;
      cursor = start;
      for (;;) {
        if (cursor >= to) throw new Error(`第 ${start - 1} 个字符开始的模板字符串没有收尾`);
        if (source[cursor] === "\\") { cursor += 2; continue; }
        if (source[cursor] === "`") {
          tokens.push({ type: "string", text: source.slice(start, cursor), template });
          cursor += 1;
          break;
        }
        if (source[cursor] === "$" && source[cursor + 1] === "{") {
          tokens.push({ type: "string", text: source.slice(start, cursor), template });
          const close = matchBrace(source, cursor + 1, to);
          tokens.push(...jsTokens(source, cursor + 2, close));
          cursor = close + 1;
          start = cursor;
          continue;
        }
        cursor += 1;
      }
      significant(")");
      continue;
    }
    if (char === "/" && startsRegex(last, word)) {
      // 正则字面量：跳过转义和字符类，找到收尾的 /；后面跟的标志位也一起算进去。
      let end = cursor + 1;
      let inClass = false;
      while (end < to) {
        const current = source[end];
        if (current === "\\") { end += 2; continue; }
        if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        else if (current === "/" && !inClass) break;
        else if (current === "\n") break;
        end += 1;
      }
      end += 1;
      while (end < to && /[a-z]/.test(source[end])) end += 1;
      code += source.slice(cursor, end);
      cursor = end;
      significant("/");
      continue;
    }
    code += char;
    cursor += 1;
    significant(char);
  }
  flush();
  return tokens;
}

/** 把一段 CSS 切成片段：注释、字符串，其余都是 code。 */
function cssTokens(source) {
  const tokens = [];
  let code = "";
  for (let cursor = 0; cursor < source.length;) {
    const char = source[cursor];
    if (char === "/" && source[cursor + 1] === "*") {
      if (code) { tokens.push({ type: "code", text: code }); code = ""; }
      const end = source.indexOf("*/", cursor + 2);
      if (end < 0) throw new Error("CSS 注释没有收尾");
      tokens.push({ type: "comment", text: source.slice(cursor, end + 2) });
      cursor = end + 2;
    } else if (char === '"' || char === "'") {
      if (code) { tokens.push({ type: "code", text: code }); code = ""; }
      const [end, text] = readQuoted(source, cursor, source.length, char);
      tokens.push({ type: "string", text });
      cursor = end;
    } else {
      code += char;
      cursor += 1;
    }
  }
  if (code) tokens.push({ type: "code", text: code });
  return tokens;
}

/** 读一个标签（[start] 指向 <），返回 [标签之后的位置, 片段, 标签名（小写）]。属性值单独算 string，并记下属性名。 */
function readTag(source, start) {
  const tokens = [];
  let code = "";
  let cursor = start + 1;
  for (;;) {
    if (cursor >= source.length) throw new Error("标签没有收尾");
    const char = source[cursor];
    if (char === ">") {
      code += char;
      break;
    }
    if (char === '"' || char === "'") {
      const [end, text] = readQuoted(source, cursor, source.length, char);
      const attr = /([A-Za-z_:][\w:.-]*)\s*=\s*$/.exec(code)?.[1];
      tokens.push({ type: "code", text: code });
      code = "";
      tokens.push({ type: "string", text, attr });
      cursor = end;
      continue;
    }
    code += char;
    cursor += 1;
  }
  tokens.push({ type: "code", text: code });
  const name = /^<\/?([A-Za-z][\w:-]*)/.exec(source.slice(start, start + 64))?.[1]?.toLowerCase() ?? "";
  return [cursor + 1, tokens, name];
}

/**
 * 把一份 HTML 切成片段。标签算 code，标签里的属性值算 string（记下属性名）；标签之间的页面文字算 string（文字两头的空白算 code，
 * 换行和缩进的差别会在 code 里现形）；<!-- --> 是 comment；<style>、<script> 里的内容交给 cssTokens / jsTokens。
 */
function htmlTokens(source) {
  const tokens = [];
  const pushText = (text) => {
    const core = text.trim();
    if (!core) { tokens.push({ type: "code", text }); return; }
    const lead = text.slice(0, text.indexOf(core));
    tokens.push({ type: "code", text: lead });
    tokens.push({ type: "string", text: core });
    tokens.push({ type: "code", text: text.slice(lead.length + core.length) });
  };
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf("<", cursor);
    if (start < 0) { pushText(source.slice(cursor)); break; }
    if (start > cursor) pushText(source.slice(cursor, start));
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("-->", start + 4);
      if (end < 0) throw new Error("HTML 注释没有收尾");
      tokens.push({ type: "comment", text: source.slice(start, end + 3) });
      cursor = end + 3;
      continue;
    }
    const [end, tagTokens, name] = readTag(source, start);
    tokens.push(...tagTokens);
    cursor = end;
    const opening = source[start + 1] !== "/" && !/\/\s*>$/.test(source.slice(start, end));
    if (opening && (name === "script" || name === "style")) {
      const close = new RegExp(`</${name}\\s*>`, "i").exec(source.slice(end));
      if (!close) throw new Error(`<${name}> 没有收尾`);
      const bodyEnd = end + close.index;
      tokens.push(...(name === "script" ? jsTokens(source.slice(end, bodyEnd)) : cssTokens(source.slice(end, bodyEnd))));
      const [after, closeTokens] = readTag(source, bodyEnd);
      tokens.push(...closeTokens);
      cursor = after;
    }
  }
  return tokens;
}

/** 模板字符串的编号，每解析一个文件从 0 数起（中英两份结构一样，编号也就一一对应）。 */
let templateSerial = 0;

/** 按扩展名把一个页面文件切成片段。 */
function parseFile(file) {
  templateSerial = 0;
  if (file.endsWith(".html")) return htmlTokens(read(file));
  if (file.endsWith(".css")) return cssTokens(read(file));
  return jsTokens(read(file));
}

/** 把片段变成两样东西：骨架（注释丢掉、字符串换成占位符）和按出现顺序排好的字符串。 */
function analyze(tokens) {
  let skeleton = "";
  const strings = [];
  for (const token of tokens) {
    if (token.type === "comment") continue;
    if (token.type === "code") skeleton += token.text;
    else {
      skeleton += PLACEHOLDER;
      strings.push(token);
    }
  }
  return { skeleton, strings };
}

/** 骨架从第 [at] 个字符起不一样时，取那一处前后的几十个字符给人看。 */
function around(text, at) {
  return text.slice(Math.max(0, at - 30), at + 30).replaceAll(PLACEHOLDER, "□").replaceAll("\n", "⏎");
}

/** 一份资源文件里的 <string> 条目：[名字, 值]，按出现的顺序。 */
function stringEntries(file) {
  const body = read(file).replace(/<!--[\s\S]*?-->/g, "");
  const entries = [...body.matchAll(/<string\s+name="([^"]+)"\s*>([^<]*)<\/string>/g)].map((match) => [match[1], match[2]]);
  if (entries.length !== (body.match(/<string\b/g) ?? []).length) throw new Error(`${relative(root, file)} 里有 <string> 写法认不出来`);
  return entries;
}

/** 安卓字符串资源里的占位符（%1$s、%s、%d 这些），按出现的顺序。 */
const placeholders = (text) => text.match(/%(?:\d+\$)?[a-zA-Z]/g) ?? [];

console.log("test-assets-i18n：核对内置网页资产的英文那一套");

// 1. 覆盖层里文件齐全也不多。
const pairs = [];
for (const [base, authored] of Object.entries(AUTHORED)) {
  const overlayDir = join(assets, `${base}-${TAG}`);
  const needed = authored.filter((name) => analyze(parseFile(join(assets, base, name))).strings.some((unit) => hasCjk(unit.text)));
  const present = existsSync(overlayDir) ? readdirSync(overlayDir).sort() : [];
  const issues = [];
  if (present.some((name) => !statSync(join(overlayDir, name)).isFile())) issues.push("里面有子目录");
  const missing = needed.filter((name) => !present.includes(name));
  if (missing.length > 0) issues.push(`缺 ${missing.join("、")}`);
  const extra = present.filter((name) => !needed.includes(name));
  if (extra.length > 0) issues.push(`多出 ${extra.join("、")}（中文只在注释里的不放）`);
  same(issues.length === 0, `${base}-${TAG}/：中文带文案的手写文件都有同名的一份，也没有多余的`, issues.length ? issues.join("；") : `${needed.length} 个：${needed.join("、")}`);
  for (const name of needed) if (present.includes(name)) pairs.push({ base, name, zh: join(assets, base, name), en: join(overlayDir, name) });
}

// 2. 代码一样、只换了文案。
for (const pair of pairs) {
  pair.zhAnalysis = analyze(parseFile(pair.zh));
  pair.enAnalysis = analyze(parseFile(pair.en));
  const at = firstDiff(pair.zhAnalysis.skeleton, pair.enAnalysis.skeleton);
  pair.sameCode = at < 0;
  const what = `${pair.base}/${pair.name}：代码和中文那一份一样，只换了文案`;
  if (at < 0) ok(what);
  else bad(what, `骨架从第 ${at} 个字符起不一样：中文「${around(pair.zhAnalysis.skeleton, at)}」 英文「${around(pair.enAnalysis.skeleton, at)}」`);
}

// 3. 字符串逐条配对。
let translated = 0;
for (const pair of pairs.filter((item) => item.sameCode)) {
  let count = 0;
  let kept = 0;
  const issues = [];
  // 模板字符串按一整个算一条：几段固定文字里只要有一段不是空白，就不算翻空了。
  const templatesOf = (units) => {
    const groups = new Map();
    for (const unit of units) {
      if (unit.template !== undefined) groups.set(unit.template, [...(groups.get(unit.template) ?? []), unit.text]);
    }
    return groups;
  };
  const chineseTemplates = templatesOf(pair.zhAnalysis.strings);
  const englishTemplates = templatesOf(pair.enAnalysis.strings);
  for (const [index, unit] of pair.zhAnalysis.strings.entries()) {
    if (unit.template !== undefined) continue;
    const english = pair.enAnalysis.strings[index];
    const where = `第 ${index + 1} 条「${unit.text}」`;
    if (unit.attr === "lang") {
      if (unit.text !== "zh-CN" || english.text !== TAG) issues.push(`<html lang>：中文「${unit.text}」英文「${english.text}」`);
      continue;
    }
    if (!hasCjk(unit.text)) {
      if (english.text !== unit.text) issues.push(`${where}不含中文，英文却改成了「${english.text}」`);
      else kept += 1;
      continue;
    }
    count += 1;
    if (hasCjk(english.text)) issues.push(`${where}英文里还留着中文`);
    else if (!english.text.trim()) issues.push(`${where}英文是空的`);
    else if (/:\/\/|\/\//.test(english.text)) issues.push(`${where}英文里带了网址`);
  }
  for (const [id, parts] of chineseTemplates) {
    const englishParts = englishTemplates.get(id) ?? [];
    const label = `模板字符串「${parts.join("${…}")}」`;
    if (!parts.some(hasCjk)) {
      if (englishParts.join("\n") !== parts.join("\n")) issues.push(`${label}不含中文，英文却改成了「${englishParts.join("${…}")}」`);
      else kept += 1;
      continue;
    }
    count += 1;
    if (englishParts.some(hasCjk)) issues.push(`${label}英文里还留着中文`);
    else if (!englishParts.some((part) => part.trim())) issues.push(`${label}英文是空的`);
    else if (englishParts.some((part) => /:\/\/|\/\//.test(part))) issues.push(`${label}英文里带了网址`);
  }
  translated += count;
  same(issues.length === 0, `${pair.base}/${pair.name}：字符串逐条对上了`, issues.length ? issues.join("；") : `${count} 条翻了，其余 ${kept} 条不含中文的原样一样`);
}
same(pairs.every((pair) => pair.sameCode), `含中文的字符串一共 ${translated} 条，逐条对上了英文`);

// 4. 本地引用指得到文件；没有任何外部地址。
const pdfRefs = ["./pdfjs/build/pdf.worker.min.js", "./pdfjs/cmaps/", "./pdfjs/standard_fonts/", "./pdfjs/wasm/", "./pdfjs/build/pdf.min.js"];
for (const pair of pairs.filter((item) => item.sameCode)) {
  const source = read(pair.en);
  const attrRefs = [...source.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((match) => match[1]);
  const scriptRefs = [...source.matchAll(/(?:from|import)\s*\(?\s*["'](\.\/[^"']+)["']/g)].map((match) => match[1])
    .concat([...source.matchAll(/new\s+URL\(\s*["'](\.\/[^"']+)["']/g)].map((match) => match[1]));
  const issues = [];
  if (attrRefs.concat(scriptRefs).some(isExternal)) issues.push("有外部地址");
  if (/\/(?:Users|home|private|var\/folders)\//.test(source)) issues.push("有本机绝对路径");
  if (pair.enAnalysis.strings.some((unit) => /https?:\/\//i.test(unit.text))) issues.push("字符串里有 http(s) 地址");
  if (pair.base === "viewer") {
    // 页面地址没变，相对引用按覆盖层的规矩找：先英文那一份，再中文那一份。
    const lost = attrRefs.filter((reference) => reference.startsWith("./")).concat(scriptRefs)
      .map((reference) => reference.split(/[?#]/)[0])
      .filter((name) => !existsSync(join(assets, `${pair.base}-${TAG}`, name)) && !existsSync(join(assets, pair.base, name)));
    if (lost.length > 0) issues.push(`引用的文件找不到：${lost.join("、")}`);
    if (pair.name === "pdf-view.js" && !pdfRefs.every((reference) => source.includes(reference))) issues.push("pdf.js 的 worker、cmaps、标准字体、wasm 路径变了");
  } else {
    // 终端页的引用是写死映射到 assets/terminal/ 的那几个文件（见 TerminalPane.kt），英文页必须和中文页引用得一样。
    const chinese = [...read(pair.zh).matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((match) => match[1]);
    if (attrRefs.join(" ") !== chinese.join(" ")) issues.push(`引用和中文那一份不一样：${attrRefs.join("、")}`);
    const lost = attrRefs.filter((reference) => !reference.startsWith("/") || !existsSync(join(assets, pair.base, reference.slice(1))));
    if (lost.length > 0) issues.push(`引用的文件在 assets/${pair.base}/ 里找不到：${lost.join("、")}`);
  }
  same(issues.length === 0, `${pair.base}-${TAG}/${pair.name}：引用都指得到文件，没有外部地址`, issues.join("；"));
}

// 5. 语法没问题。
for (const pair of pairs) {
  let issue = "";
  if (pair.name.endsWith(".js")) {
    const check = spawnSync(process.execPath, ["--check", pair.en], { encoding: "utf8" });
    if (check.status !== 0) issue = (check.stderr ?? "").trim().split("\n")[0];
  } else if (pair.name.endsWith(".html")) {
    const scripts = [...read(pair.en).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).filter((script) => script.trim());
    for (const script of scripts) {
      try { new vm.Script(script); } catch (error) { issue = error.message; }
    }
  }
  same(!issue, `${pair.base}-${TAG}/${pair.name}：语法正确`, issue);
}

// 6. 中文那一份没被改动。
const stale = Object.keys(ZH_SHA256).filter((name) => sha256(join(assets, name)) !== ZH_SHA256[name]);
same(stale.length === 0, "中文那一份没被改动（和钉着的指纹一致）", `${Object.keys(ZH_SHA256).length} 个文件`);
if (stale.length > 0) {
  console.log(`    改过了：${stale.join("、")}。先把英文那一份照着改好，再把 ZH_SHA256 里这几行换成：`);
  for (const name of stale) console.log(`      "${name}": "${sha256(join(assets, name))}",`);
}
same(pairs.every((pair) => ZH_SHA256[`${pair.base}/${pair.name}`] !== undefined), "指纹表登记了每一份有英文对应的中文文件");

// 7. NAS 说明。
const guideZh = read(join(assets, NAS_GUIDE));
const guideEnFile = join(assets, `nas-guide-${TAG}.txt`);
if (!existsSync(guideEnFile)) bad(`assets/nas-guide-${TAG}.txt 在`);
else {
  const guideEn = read(guideEnFile);
  const shape = (text) => text.split("\n").map((line) => (/^\s*$/.test(line) ? "" : `-${line.match(/^\s*/)[0].length}`));
  const linesZh = guideZh.split("\n").length;
  const linesEn = guideEn.split("\n").length;
  const issues = [];
  if (linesZh !== linesEn) issues.push(`行数 ${linesZh} / ${linesEn}`);
  if (shape(guideZh).join("|") !== shape(guideEn).join("|")) issues.push("空行的位置或缩进对不上");
  if (hasCjk(guideEn)) issues.push("英文里还有中文");
  if (/:\/\/|\/\//.test(guideEn)) issues.push("英文里有网址");
  same(issues.length === 0, `nas-guide-${TAG}.txt：和中文逐行对上了`, issues.length ? issues.join("；") : `${guideZh.split("\n").filter((line) => hasCjk(line)).length} 行`);
}

// 8. 通知等系统级文案。
const zhStrings = stringEntries(join(res, "values", "strings.xml"));
const enStringsFile = join(res, "values-en", "strings.xml");
if (!existsSync(enStringsFile)) bad("res/values-en/strings.xml 在");
else {
  const enStrings = stringEntries(enStringsFile);
  const inOrder = zhStrings.length === enStrings.length && zhStrings.every(([name], index) => enStrings[index][0] === name);
  same(inOrder, "values-en/strings.xml 和 values/strings.xml 条目一一对应、顺序相同", `${zhStrings.length} / ${enStrings.length} 条`);
  // app_name 是品牌名（里面本来就有汉字），不翻；其余的把品牌名去掉之后不能再有中文、不能是空的，占位符和中文一样。
  const brand = zhStrings.find(([name]) => name === "app_name")?.[1] ?? "";
  for (const [index, [name, value]] of zhStrings.entries()) {
    const english = enStrings[index]?.[1];
    if (english === undefined) break;
    const issues = [];
    if (name === "app_name") { if (english !== value) issues.push("品牌名不该翻"); }
    else if (hasCjk(english.split(brand).join(""))) issues.push("还有中文");
    if (!english.trim()) issues.push("是空的");
    if (placeholders(value).join() !== placeholders(english).join()) issues.push(`占位符不一样（${placeholders(english).join("、")}）`);
    same(issues.length === 0, `strings.xml：${name} = ${JSON.stringify(english)}`, issues.join("；"));
  }
}

// 9. 加载处经过 LocalizedAssets（不然英文那一份放得再全也读不到）。
for (const [file, what] of [["DocumentViewer.kt", "文档查看页"], ["TerminalPane.kt", "终端页"]]) {
  const source = read(join(panel, file));
  same(/LocalizedAssets\.open\(/.test(source) && /LocalizedAssets\.(?:inDirectory|standalone)\(/.test(source), `${what}的加载处按语言取（${file} 经过 LocalizedAssets）`);
}

if (failures > 0) {
  console.log(`test-assets-i18n：${failures} 处对不上`);
  process.exit(1);
}
console.log("test-assets-i18n：全部对上");
