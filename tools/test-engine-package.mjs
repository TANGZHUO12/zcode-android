#!/usr/bin/env node
// 验证引擎包的拷贝清单没漏东西。清单是 engine/build-engine.mjs 里手写的一串
// `await cp(join(engineDir, "X"), join(stageDir, "X"), …)`——2026-12-13 漏过一次：main.mjs 是新的，它 import 的
// media-bridge.mjs、cli/、cli-tools.mjs 没加进清单，引擎启动时那几个服务静默不启动。
// 这里不出包、不跑构建，只读文件：
//   1. 清单：从 build-engine.mjs 的源码里认出「从 engine/ 拷进暂存目录」的条目（单文件、整目录）。
//   2. 正着查：引擎自己的脚本（engine/ 根下的脚本，和整目录拷走的子目录里的脚本；build-engine.mjs 自己和
//      vendor/、node_modules/ 下的第三方代码不算）import / require 的每一个相对路径的本地文件，都要被清单盖住——
//      清单里有这个名字，或者落在某个整目录条目下面。
//   3. 反着查：清单里列的文件 / 目录在 engine/ 下要真的在。
//   4. 拿 engine/ 的临时拷贝做反向验证：加一条清单外的 import、删一行 cp、清单换了写法，check 都要报出来；
//      跑完核对 engine/ 下真文件的 sha256 一个都没变。
//
// 不查的（每次跑都会把相关清单打出来）：
//   - node: 内置模块和裸包名（它们在 node_modules 里，不归这份清单管）；
//   - 参数不是字符串字面量的 import / require（变量、join(...)、模板字符串拼的）——新加了要自己看一眼指的是不是清单里的东西；
//   - 按路径加载、不是 import 的文件（--require 的预载脚本、MCP 命令行、App 拉起来的程序）。2026-12-13 一起漏的
//     media-mcp.mjs 就是这种，上面第 2 条管不到它：清单里哪些文件属于这一类，列在最后。
//
//   source tools/env.sh && node tools/test-engine-package.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

const engineDir = join(import.meta.dirname, "..", "engine");
const BUILD_SCRIPT = "build-engine.mjs";
// 出包时自己生成的目录：不在清单里，这个测试也不读。
const BUILD_OUTPUT = new Set(["out", ".build", "logs"]);
// 第三方代码：整目录拷走，有它们自己的 MANIFEST.sha256 核对；不当作「引擎自己的脚本」来扫。
const THIRD_PARTY = new Set(["vendor", "node_modules"]);
const SCRIPT_EXTENSIONS = new Set([".mjs", ".cjs", ".js", ".mts", ".cts"]);
// 没写扩展名时依次补的那几个；是个目录的话找它下面的 index.*（require 的规矩）。
const EXTENSIONS = [".mjs", ".cjs", ".js", ".json", ".node"];
const isScript = (name) => SCRIPT_EXTENSIONS.has(posix.extname(name));

/** 行首的偏移表：之后按偏移查行号（从 1 数）。 */
function lineStartsOf(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** 报错里引用源码的那一句：压成一行，太长就截掉。 */
function oneLine(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 110 ? `${flat.slice(0, 110)}…` : flat;
}

/** 字符串字面量的正文 → 实际的值（处理转义；反斜杠加换行的续行去掉）。 */
function cooked(raw) {
  return raw.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (all, braced, hex4, hex2, other) => {
    if (braced) return String.fromCodePoint(Number.parseInt(braced, 16));
    if (hex4) return String.fromCharCode(Number.parseInt(hex4, 16));
    if (hex2) return String.fromCharCode(Number.parseInt(hex2, 16));
    return { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" }[other] ?? other;
  });
}

// 这些词后面只能跟操作数，所以 / 一定是正则的开头（别的标识符后面是运算符的位置，/ 是除号）。
const BEFORE_REGEX = new Set(["return", "case", "typeof", "instanceof", "in", "of", "new", "delete", "void", "do", "else", "yield", "await", "throw"]);
// 这几个词开的括号，右括号后面是语句的开头，可以紧跟正则：if (x) /re/.test(x)。
const CONTROL_PAREN = new Set(["if", "while", "for", "with"]);
// 标识符：开头的 _ 不在 ID_Start 里（它是连接标点），要单独加上。
const IDENT_START = /[\p{ID_Start}$_]/u;
const IDENT_PART = /[\p{ID_Continue}$\u200c\u200d]/u;
const IDENTIFIER = "[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*";

/** 从 at（开头的 /）找正则字面量的收尾；同一行里收不了尾的就不是正则（是除号），返回 null。 */
function regexpEnd(source, at) {
  let inClass = false;
  for (let i = at + 1; i < source.length; i += 1) {
    const char = source[i];
    if (char === "\n") return null;
    if (char === "\\") i += 1;
    else if (inClass) inClass = char !== "]";
    else if (char === "[") inClass = true;
    else if (char === "/") {
      let end = i + 1;
      while (end < source.length && IDENT_PART.test(source[end])) end += 1;
      return { bodyEnd: i + 1, end };
    }
  }
  return null;
}

/**
 * 一份 JS 源码的词法视图。只服务「找 import」和「读清单」，不是完整的词法分析：
 *   mask      和源码等长：注释、字符串、模板字面量、正则字面量的正文都换成空格（换行留着，行号不变），代码原样。
 *             在它上面找 import / cp，就不会被注释和字符串里长得像的那几行骗到——build-tools/apkzip.mjs 第 4 行
 *             是一行注释掉的 import，build-engine.mjs 里还有一段模板字符串包着的 Python。
 *   literals  字符串字面量，按开引号的偏移查：{ end, value, interpolated }。
 */
function lex(source, file) {
  const size = source.length;
  const literals = new Map();
  // 模板字面量：正文压一层（kind "text"）；中间的 ${ … } 是代码，再压一层（kind "code"），数着花括号等到配对的 }。
  const templates = [];
  let mask = "";
  let codeFrom = 0;
  let at = 0;
  // 代码里没闭合的 ( 各是谁开的：if / while / for / with 开的那一个，右括号后面可以紧跟正则。
  const parens = [];
  let lastWord = "";
  let afterDot = false;
  // 上一个记号。后面的 / 是正则还是除号，JS 里只看左边就分得清——二元除号的前面必须是操作数：
  //   operand（标识符、数字、字符串、正则）、expr（调用和分组的右括号、下标的右括号、++、--）后面是运算符的位置，/ 是除号；
  //   punct、keyword（return、case 这些）、control（if (…) 的右括号）、block（代码里的 }）后面是操作数的位置，/ 开启正则。
  // 分错了不是小事：把正则当除号，它里面的引号会被当成字符串的开头，后面整段错位，夹在中间的 import 就悄悄看不见了
  // （file-guard.cjs 里全是带引号的正则）。不能往右看下一个 / 来猜：除号右边的操作数里本来就可能带着含斜杠的字符串。
  let prev = "punct";
  const fail = (offset, what) => {
    throw new Error(`第 ${source.slice(0, offset).split("\n").length} 行的${what}没有收尾`);
  };
  // 把 [from, to) 换成空格，换行留着。
  const blank = (from, to) => {
    mask += source.slice(codeFrom, from) + source.slice(from, to).replace(/[^\n]/g, " ");
    codeFrom = to;
  };

  if (source.startsWith("#!")) {
    const end = source.indexOf("\n");
    blank(0, end < 0 ? size : end);
    at = end < 0 ? size : end;
  }
  while (at < size) {
    const char = source[at];
    const top = templates[templates.length - 1];
    if (top && top.kind === "text") {
      if (char === "\\") at += 2;
      else if (char === "`") {
        if (!top.interpolated) top.head = source.slice(top.textFrom, at);
        blank(top.textFrom, at);
        literals.set(top.start, { end: at + 1, value: top.interpolated ? null : cooked(top.head), interpolated: top.interpolated });
        templates.pop();
        at += 1;
        prev = "operand";
        lastWord = "";
      } else if (char === "$" && source[at + 1] === "{") {
        blank(top.textFrom, at);
        top.interpolated = true;
        templates.push({ kind: "code", braces: 0 });
        at += 2;
        prev = "punct";
      } else at += 1;
      continue;
    }
    if (char === " " || char === "\n" || char === "\t" || char === "\r" || char === "\f" || char === "\v") {
      at += 1;
    } else if (char === "/" && source[at + 1] === "/") {
      const end = source.indexOf("\n", at);
      blank(at, end < 0 ? size : end);
      at = end < 0 ? size : end;
    } else if (char === "/" && source[at + 1] === "*") {
      const end = source.indexOf("*/", at + 2);
      if (end < 0) fail(at, "块注释");
      blank(at, end + 2);
      at = end + 2;
    } else if (char === '"' || char === "'") {
      let end = at + 1;
      while (end < size && source[end] !== char && source[end] !== "\n") end += source[end] === "\\" ? 2 : 1;
      if (end >= size || source[end] !== char) fail(at, "字符串");
      literals.set(at, { end: end + 1, value: cooked(source.slice(at + 1, end)), interpolated: false });
      blank(at + 1, end);
      at = end + 1;
      prev = "operand";
      lastWord = "";
    } else if (char === "`") {
      templates.push({ kind: "text", start: at, textFrom: at + 1, interpolated: false, head: "" });
      at += 1;
    } else if (char === "/" && prev !== "operand" && prev !== "expr") {
      // 操作数后面的 / 是除号，走不进这里；进来的开正则字面量，同一行里收不了尾的才当除号。
      const end = regexpEnd(source, at);
      if (end) {
        blank(at + 1, end.bodyEnd - 1);
        at = end.end;
        prev = "operand";
        lastWord = "";
      } else {
        at += 1;
        prev = "punct";
      }
    } else if (char === "}" && top && top.kind === "code" && top.braces === 0) {
      // 这个 } 和模板的 ${ 配对：回到模板正文。
      templates.pop();
      const text = templates[templates.length - 1];
      if (!text || text.kind !== "text") fail(at, "模板字面量");
      text.textFrom = at + 1;
      at += 1;
    } else if (IDENT_START.test(char)) {
      let end = at + 1;
      while (end < size && IDENT_PART.test(source[end])) end += 1;
      // obj.in、a.return 里的那个词是属性名，不是关键字。
      prev = !afterDot && BEFORE_REGEX.has(source.slice(at, end)) ? "keyword" : "operand";
      lastWord = source.slice(at, end);
      afterDot = false;
      at = end;
    } else if (char >= "0" && char <= "9") {
      let end = at + 1;
      while (end < size && /[0-9A-Za-z_$]/.test(source[end])) end += 1;
      prev = "operand";
      lastWord = "";
      at = end;
    } else {
      // 后置的 ++ / -- 后面是运算符的位置（x++ / 2），和单独的 + 不一样（x + /re/.test(y)）。
      if ((char === "+" || char === "-") && source[at + 1] === char) {
        at += 2;
        prev = "expr";
        lastWord = "";
        afterDot = false;
        continue;
      }
      if (top && top.kind === "code") top.braces += char === "{" ? 1 : char === "}" ? -1 : 0;
      if (char === "(") {
        parens.push(!afterDot && CONTROL_PAREN.has(lastWord));
        prev = "punct";
      } else if (char === ")") prev = parens.pop() ? "control" : "expr";
      else if (char === "]") prev = "expr";
      else if (char === "}") prev = "block";
      else prev = "punct";
      afterDot = char === ".";
      lastWord = "";
      at += 1;
    }
  }
  if (templates.length > 0) fail(size - 1, "模板字面量");
  return { mask: mask + source.slice(codeFrom), literals };
}

/** 从开括号找到和它配对的闭括号（在 mask 上数：字符串里的括号已经是空格，不会捣乱）。 */
function closeParen(mask, open) {
  for (let depth = 0, i = open; i < mask.length; i += 1) {
    if (mask[i] === "(") depth += 1;
    else if (mask[i] === ")" && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** 调用的第一个实参整个就是一个字符串字面量时，返回开引号的偏移；不是（变量、拼接、带 ${} 的模板）就返回 null。 */
function literalArgument(mask, literals, at) {
  while (true) {
    while (/\s/.test(mask[at] ?? "")) at += 1;
    if (mask[at] === "(") at += 1;
    else break;
  }
  // 字面量后面必须紧跟 , 或 )：'./' + name 这种拼出来的，开头那段字面量不是路径。
  if (literals.has(at) && /^\s*[),]/.test(mask.slice(literals.get(at).end))) return at;
  // import(new URL("./x.mjs", import.meta.url).href)：字面量就在里面，按本文件所在目录解析，和直接写 "./x.mjs" 一样。
  const viaUrl = /^new\s+URL\s*\(/.exec(mask.slice(at, at + 32));
  if (viaUrl) {
    let inner = at + viaUrl[0].length;
    while (/\s/.test(mask[inner] ?? "")) inner += 1;
    if (literals.has(inner) && /^\s*,\s*import\s*\.\s*meta\s*\.\s*url\s*\)/.test(mask.slice(literals.get(inner).end))) return inner;
  }
  return null;
}

/** from 前面最近的 import / export 在哪：多行的 import，引用时从声明开头引。 */
function declarationStart(mask, fromIndex) {
  const window = mask.slice(Math.max(0, fromIndex - 4000), fromIndex);
  const keyword = /\b(import|export)\b(?![\s\S]*\b(?:import|export)\b)/.exec(window);
  return keyword ? fromIndex - window.length + keyword.index : fromIndex;
}

/**
 * 一份脚本里所有指向别的模块的地方（静态 import、export … from、import()、require()），按出现顺序。
 * 每一项：{ line, value, interpolated, code }。value 是字符串字面量的值；判断不了的是 null——模板字符串拼的
 * （interpolated 为真）和参数根本不是字面量的（变量、join(...)）。
 */
function moduleReferences(source, file) {
  const { mask, literals } = lex(source, file);
  const starts = lineStartsOf(source);
  const found = [];
  const atLine = (offset) => lineAt(starts, offset);
  for (const m of mask.matchAll(/\bimport\s*(["'`])/g)) {
    const quoteAt = m.index + m[0].length - 1;
    const literal = literals.get(quoteAt);
    found.push({ at: quoteAt, line: atLine(quoteAt), value: literal.value, interpolated: false, code: oneLine(source.slice(m.index, literal.end)) });
  }
  for (const m of mask.matchAll(/\bfrom\s*(["'`])/g)) {
    const quoteAt = m.index + m[0].length - 1;
    const literal = literals.get(quoteAt);
    found.push({ at: quoteAt, line: atLine(quoteAt), value: literal.value, interpolated: false, code: oneLine(source.slice(declarationStart(mask, m.index), literal.end)) });
  }

  // require 可能被起了别的名字（const req = createRequire(…)，下划线开头的也有），createRequire 自己也可能被改了名、
  // 或者带着前缀（import { createRequire as cr } …；Node 24 的 process.getBuiltinModule("module").createRequire(…)）。
  // 这条链一路认下去，不然那种调用既不查也不列，悄悄漏掉。
  // 名字拼进正则之前把 $ 转义掉，不然 require$1 里的 $ 成了行尾锚点，永远匹配不上。
  const escapeRegex = (name) => name.replaceAll("$", "\\$");
  const factories = new Set(["createRequire"]);
  for (const m of mask.matchAll(new RegExp(`\\bimport\\s*\\{[^}]*\\bcreateRequire\\s+as\\s+(${IDENTIFIER})`, "gu"))) factories.add(m[1]);
  const FACTORY = [...factories].map(escapeRegex).join("|");
  const loaders = new Set(["require"]);
  // 赋值号的右边到工厂调用之间不能隔着 = ; 和换行：不然无分号风格里上一条语句的变量会被当成本条的别名。
  // 赋值可以是 x = …，也可以是 x ??= …、x ||= …、x &&= …。
  for (const m of mask.matchAll(new RegExp(`(${IDENTIFIER})\\s*(?:\\?\\?|\\|\\||&&)?=(?![=>])[^=;\\n]*?\\b(?:${FACTORY})\\s*\\(`, "gu"))) loaders.add(m[1]);
  const calls = [];
  // async import(url) { … } 是类方法叫 import，不是动态 import。
  for (const m of mask.matchAll(new RegExp(`(?<!\\basync\\s+)(?<![\\w$])(import|${[...loaders].map(escapeRegex).join("|")})\\s*\\(`, "g"))) {
    // obj.require(…)、a?.import(…) 是属性，不是 require；…require(…) 是展开，算。
    if (/(?<!\.)\.\s*$/.test(mask.slice(Math.max(0, m.index - 4), m.index))) continue;
    calls.push({ at: m.index, open: m.index + m[0].length - 1 });
  }
  for (const m of mask.matchAll(new RegExp(`\\b(?:${FACTORY})\\s*\\(`, "g"))) {
    // createRequire(…)(…) 直接调用：第一个括号里可以再套括号，所以要在 mask 上找配对的右括号。
    let next = closeParen(mask, m.index + m[0].length - 1) + 1;
    while (/\s/.test(mask[next] ?? "")) next += 1;
    if (mask[next] === "(") calls.push({ at: m.index, open: next });
  }
  for (const { at, open } of calls.sort((a, b) => a.at - b.at)) {
    const code = oneLine(source.slice(at, closeParen(mask, open) + 1));
    const quoteAt = literalArgument(mask, literals, open + 1);
    const literal = quoteAt === null ? null : literals.get(quoteAt);
    found.push({ at, line: atLine(at), value: literal ? literal.value : null, interpolated: Boolean(literal?.interpolated), code });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** 按顶层的逗号拆实参；每个实参给出骨架（字符串换成 S、空白去掉）和其中字符串的值。 */
function argumentsOf(mask, literals, open, close) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = start; i <= close; i += 1) {
    const char = mask[i];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    if ((char === "," && depth === 0) || i === close) {
      if (mask.slice(start, i).trim() !== "") {
        let shape = "";
        const values = [];
        for (let j = start; j < i; ) {
          const literal = literals.get(j);
          if (literal) {
            shape += "S";
            values.push(literal.value);
            j = literal.end;
          } else {
            if (!/\s/.test(mask[j])) shape += mask[j];
            j += 1;
          }
        }
        args.push({ shape, values });
      }
      start = i + 1;
    }
  }
  return args;
}

/** offset 处包着它的那句代码（`async function main()`、`if (x)`……）；不在块里是空串。 */
function blockHeader(mask, offset) {
  let level = 0;
  for (let i = offset - 1; i >= 0; i -= 1) {
    const char = mask[i];
    if (char === "}") level += 1;
    else if (char === "{") {
      if (level === 0) return mask.slice(Math.max(mask.lastIndexOf(";", i), mask.lastIndexOf("{", i - 1), mask.lastIndexOf("}", i - 1)) + 1, i).replace(/\s+/g, " ").trim();
      level -= 1;
    }
  }
  return "";
}

const depthOf = (mask, offset) => {
  let depth = 0;
  for (let i = 0; i < offset; i += 1) depth += mask[i] === "{" ? 1 : mask[i] === "}" ? -1 : 0;
  return depth;
};

const FROM_ENGINE = /^join\(engineDir((?:,S)+)\)$/;
const INTO_STAGE = /^join\(stageDir((?:,S)+)\)$/;

/**
 * 从 build-engine.mjs 的源码里读出拷贝清单。每一条 cp(源, 目标)，只要目标是 join(stageDir, …)，就记下它在暂存目录里的路径；
 * 源也是 join(engineDir, …) 的才是「本项目的脚本」（own：反着查和「该加哪一行」只看这些，带 recursive: true 的是整目录）。
 * 返回 { entries: [{ path, directory, own, line }], problems }。
 */
function parseCopyList(source) {
  const { mask, literals } = lex(source, BUILD_SCRIPT);
  const starts = lineStartsOf(source);
  const entries = [];
  const problems = [];
  const own = [];
  for (const call of mask.matchAll(/(?<![\w$.])cp\s*\(/g)) {
    const open = call.index + call[0].length - 1;
    const [first, second, options] = argumentsOf(mask, literals, open, closeParen(mask, open));
    if (!second || !INTO_STAGE.test(second.shape)) continue; // 不是拷进暂存目录的
    const fromEngine = Boolean(first && FROM_ENGINE.test(first.shape));
    const path = second.values.join("/");
    const directory = Boolean(options && /recursive:true/.test(options.shape));
    const line = lineAt(starts, call.index);
    entries.push({ path, directory, own: fromEngine, line });
    if (!fromEngine) continue;
    own.push({ path, line, at: call.index });
    if (options && /\bfilter:/.test(options.shape)) {
      problems.push(`build-engine.mjs 第 ${line} 行拷 ${path} 时带了 filter：排除了什么这里判断不了，只能当它整个都在——去核对一下被排除的有没有被 import`);
    }
  }

  // 本项目的每一条都要单独写在一行上（前面只有空白和 await）、并且在同一层：写进 if / for 的块里就是有条件的拷贝，
  // 条件不成立时包里就没有这个文件，下面的检查却当它一直在。
  let baseline;
  for (const entry of own) baseline = Math.min(baseline ?? depthOf(mask, entry.at), depthOf(mask, entry.at));
  const outer = new Set();
  for (const entry of own) {
    const head = mask.slice(mask.lastIndexOf("\n", entry.at) + 1, entry.at);
    const depth = depthOf(mask, entry.at);
    if (!/^\s*(?:await\s+)?$/.test(head)) {
      problems.push(`build-engine.mjs 第 ${entry.line} 行的 cp 前面还有别的代码（${head.trim()}）：它挂在某个条件下？有条件的拷贝这里判断不了`);
    } else if (depth > baseline) {
      problems.push(`build-engine.mjs 第 ${entry.line} 行的 cp 写在 \`${blockHeader(mask, entry.at)}\` 的块里（别的都在第 ${baseline} 层）：有条件的拷贝，条件不成立时包里就没有 ${entry.path}`);
    } else {
      const header = blockHeader(mask, entry.at);
      if (header && !/\bfunction\b|=>/.test(header)) outer.add(header);
    }
  }
  for (const header of outer) problems.push(`build-engine.mjs 拷引擎脚本的那几行外面是 \`${header}\`：有条件的拷贝，条件不成立时整个清单都不在包里`);
  return { entries, problems };
}

/** 照 build-engine.mjs 现在的写法，拷 name 的那一行。 */
function copyLine(name, directory) {
  const parts = name.split("/").map((part) => JSON.stringify(part)).join(", ");
  return `await cp(join(engineDir, ${parts}), join(stageDir, ${parts})${directory ? ", { recursive: true }" : ""});`;
}

/**
 * 对任意一个 engine 目录跑一遍，只读不写。返回：
 *   problems  每一条都能照着改（哪个脚本第几行 import 了什么、build-engine.mjs 里加哪一行）
 *   skipped   参数不是字符串字面量的 import / require：判断不了，没查
 *   counts    一共看了多少。其中的 byPath（清单里没被任何脚本 import 过的文件）和 unlisted（根下既不在清单里、
 *             也没人 import 的脚本）不是问题，是提醒：靠路径加载的文件这个检查管不到，要自己看。
 */
function check(dir) {
  const problems = [];
  const skipped = [];
  const importersOf = new Map();
  const imported = new Set();
  const counts = { files: 0, dirs: 0, scripts: 0, relative: 0, ignored: 0, thirdParty: [], byPath: [], unlisted: [] };
  const types = new Map();
  const typeOf = (path) => {
    if (!types.has(path)) {
      const stats = statSync(join(dir, path), { throwIfNoEntry: false });
      types.set(path, stats ? (stats.isDirectory() ? "dir" : "file") : null);
    }
    return types.get(path);
  };

  const { entries, problems: manifestProblems } = parseCopyList(readFileSync(join(dir, BUILD_SCRIPT), "utf8"));
  const own = entries.filter((entry) => entry.own);
  problems.push(...manifestProblems);
  // 一条都没认出来，多半是清单的写法变了；这时不能因为清单是空的、没东西可对就算过。
  if (own.length === 0) problems.push("build-engine.mjs 里一条 cp(join(engineDir, …), join(stageDir, …)) 都没认出来：清单的写法变了？这个测试的 parseCopyList 得跟着改");

  // 反着查：清单里的条目在 engine/ 下要真的在。
  for (const entry of own) {
    const type = typeOf(entry.path);
    if (type === null) problems.push(`拷贝清单里的 ${entry.path} 在 engine/ 下不存在（build-engine.mjs 第 ${entry.line} 行）：名字写错了？`);
    else if (type === "dir" && !entry.directory) problems.push(`拷贝清单里的 ${entry.path} 是个目录，却按单文件拷的（build-engine.mjs 第 ${entry.line} 行）：少了 { recursive: true }`);
    counts[entry.directory ? "dirs" : "files"] += 1;
  }

  // 正着查：根下的脚本 + 整目录条目里的脚本。
  const scripts = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isScript(entry.name) && entry.name !== BUILD_SCRIPT)
    .map((entry) => entry.name);
  const collect = (path) => {
    for (const entry of readdirSync(join(dir, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) {
        if (THIRD_PARTY.has(entry.name)) counts.thirdParty.push(`${child}/`);
        else collect(child);
      } else if (isScript(entry.name)) scripts.push(child);
    }
  };
  for (const entry of own) {
    if (!entry.directory || typeOf(entry.path) !== "dir") continue;
    // 按目录名认第三方代码：清单条目本身叫 vendor，或者它下面的子目录叫 vendor / node_modules，都不进去。
    if (THIRD_PARTY.has(entry.path)) counts.thirdParty.push(`${entry.path}/`);
    else collect(entry.path);
  }
  counts.scripts = scripts.length;
  counts.thirdParty = [...new Set(counts.thirdParty)].sort();

  for (const script of scripts.sort()) {
    let references;
    try {
      references = moduleReferences(readFileSync(join(dir, script), "utf8"), script);
    } catch (error) {
      problems.push(`${script} 读不懂（${error.message}）：看不懂就不算过`);
      continue;
    }
    for (const ref of references) {
      if (ref.value === null) {
        skipped.push(`${script}:${ref.line}  ${ref.code}${ref.interpolated ? "  （模板字符串拼的路径）" : ""}`);
        continue;
      }
      if (!/^\.{1,2}(\/|$)/.test(ref.value)) {
        counts.ignored += 1; // node: 内置模块、裸包名
        continue;
      }
      counts.relative += 1;
      const target = posix.normalize(`${posix.dirname(script)}/${ref.value}`);
      if (target === ".." || target.startsWith("../")) {
        problems.push(`${script} 第 ${ref.line} 行：${ref.code} 跑到 engine/ 外面去了（${ref.value}）：引擎包里只装 engine/ 下的东西，手机上找不到它`);
        continue;
      }
      // 是目录就按目录算（Node 会在它里面找 index.* / main，盖没盖住看的是这个目录）；是文件按补扩展名的规矩找。
      const extensionless = posix.basename(target).lastIndexOf(".") <= 0;
      const existing = (typeOf(target) === "dir" ? [target] : [target]
        .concat(extensionless ? EXTENSIONS.map((e) => `${target}${e}`) : [], extensionless ? EXTENSIONS.map((e) => `${target}/index${e}`) : []))
        .filter((path) => typeOf(path));
      if (existing.length === 0) {
        problems.push(`${script} 第 ${ref.line} 行：${ref.code} —— engine/ 下没有这个文件（补上扩展名、找 index.* 也都没有），引擎包里不会有它`);
        continue;
      }
      for (const path of existing) {
        imported.add(path);
        if (!covered(entries, path)) importersOf.set(path, [...(importersOf.get(path) ?? []), `  ${script} 第 ${ref.line} 行：${ref.code}`]);
      }
    }
  }
  for (const [path, importers] of importersOf) {
    // 根下的文件照 main.mjs 那样按单文件加；目录和子目录里的文件照 cli/、deps/ 那样整目录加。
    const [top] = path.split("/");
    const listed = entries.find((entry) => entry.own && entry.path === top);
    const fix = top === path && typeOf(path) !== "dir" ? copyLine(path, false) : `${copyLine(top, true)}${listed && !listed.directory ? `（第 ${listed.line} 行那一条少了 { recursive: true }）` : ""}`;
    problems.push([
      `引擎包里漏了 ${path}：文件在 engine/ 下，可 build-engine.mjs 的拷贝清单里没有它。下面这些 import 在手机上找不到文件：`,
      ...importers,
      `  build-engine.mjs 里加这一行：  ${fix}`,
    ].join("\n"));
  }
  // 没被任何脚本 import 过的文件，是靠路径加载的入口（--require 的预载脚本、MCP 命令行、App 拉起来的程序）：
  // 它们在不在清单里，上面的检查管不到，只能列出来让人自己看。2026-12-13 漏的 media-mcp.mjs 就是这种。
  counts.byPath = own.filter((entry) => !entry.directory && !imported.has(entry.path)).map((entry) => entry.path);
  counts.unlisted = scripts.filter((path) => !path.includes("/") && !imported.has(path) && !covered(entries, path));
  return { problems, skipped, counts };
}

/** 清单盖没盖住 engine/ 下的这个路径：清单里有它，或者它在某个整目录条目下面。 */
function covered(entries, path) {
  return entries.some((entry) => entry.path === path || (entry.directory && path.startsWith(`${entry.path}/`)));
}

/**
 * engine/ 下除出包目录以外的每个文件的 sha256。这个测试自始至终只读 engine/，反向验证全在临时拷贝上做；
 * 跑完再算一遍，和开跑前比。
 */
function digestTree(dir, prefix = "") {
  const digests = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (BUILD_OUTPUT.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(digests, digestTree(path, `${prefix}${entry.name}/`));
    else digests[`${prefix}${entry.name}`] = createHash("sha256").update(readFileSync(path)).digest("hex");
  }
  return digests;
}

/**
 * 只拷 check 会读的那部分：根下的文件都是脚本和小配置，整个拷；子目录里只拷脚本和 JSON，别的目录建个空壳
 * （check 只问它在不在，不读里面的二进制）；out/、.build/、logs/ 整个不要。
 * 「拷贝和原件查出来的一样」那一组盯着这个拷法有没有漏。
 */
function copyForCheck(from, to, atRoot = true) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (BUILD_OUTPUT.has(entry.name)) continue;
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(target, { recursive: true });
      copyForCheck(source, target, false);
    } else if (atRoot || isScript(entry.name) || entry.name.endsWith(".json")) copyFileSync(source, target);
  }
}

/** 在文件末尾加一行，返回它的行号。 */
function appendLine(file, text) {
  const content = readFileSync(file, "utf8");
  const padded = content === "" || content.endsWith("\n") ? content : `${content}\n`;
  writeFileSync(file, `${padded}${text}\n`);
  return padded.split("\n").length;
}

/** 把文件里的第一处 from 换成 to。找不到 from 说明被改的东西换了样子，这个测试要跟着改。 */
function replaceIn(file, from, to) {
  const content = readFileSync(file, "utf8");
  assert.ok(content.includes(from), `${file} 里找不到要改的那一段：${from}`);
  writeFileSync(file, content.replace(from, () => to));
}

/** 一行源码在文件里是第几行。 */
function lineOf(file, text) {
  const line = readFileSync(file, "utf8").split("\n").indexOf(text) + 1;
  assert.ok(line > 0, `${file} 里找不到这一行：${text}`);
  return line;
}

// 先拍快照、再建临时目录：拍快照这一步要是抛了（engine/ 不在之类），不至于留下一个空的临时目录。
const before = digestTree(engineDir);
const root = mkdtempSync(join(tmpdir(), "zc-engine-package-"));
let real;

/** engine/ 下真文件的 sha256 和开跑前一样。这个测试只读不写，变了就是出事了。 */
function assertUntouched() {
  const after = digestTree(engineDir);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]);
  assert.deepEqual(changed, [], `engine/ 下的真文件被动过了：${changed.join("、")}`);
}

/** 在 engine/ 的一份新拷贝上改一处、跑 check；拷贝用完就删。mutate 返回的东西原样交回来（比如加的那行的行号）。 */
function checkAfter(mutate) {
  const copy = mkdtempSync(join(root, "copy-"));
  try {
    copyForCheck(engineDir, copy);
    // 先改后查。写成 { result: check(copy), info: mutate(copy) } 是先查后改，等于没改。
    const info = mutate(copy);
    return { result: check(copy), info };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const tests = [];
const test = (name, body) => tests.push({ name, body });

test("真工程：清单里的条目都在，引擎脚本的相对 import 都在清单里", () => {
  real = check(engineDir);
  assert.equal(real.problems.length, 0, real.problems.join("\n\n"));
});

test("临时拷贝和原件查出来的一样（后面的改动都在拷贝上做）", () => {
  const { result } = checkAfter(() => {});
  assert.deepEqual(result, real);
});

test("各种写法：认得出的都查，不该算的不算，判断不了的列出来", () => {
  const sample = join(mkdtempSync(join(root, "sample-")), "engine");
  mkdirSync(sample);
  for (const dir of ["lib/sub", "orphan-dir"]) mkdirSync(join(sample, dir), { recursive: true });
  // 注释掉的那一条不算在清单里；server 那一条不是从 engine/ 拷的，不反着查；typo.mjs 在清单里、可文件不存在。
  writeFileSync(join(sample, BUILD_SCRIPT), [
    'import { cp } from "node:fs/promises";',
    "async function main() {",
    '  await cp(join(engineDir, "main.mjs"), join(stageDir, "main.mjs"));',
    '  await cp(join(engineDir, "listed.mjs"), join(stageDir, "listed.mjs"));',
    '  await cp(join(engineDir, "lib"), join(stageDir, "lib"), { recursive: true });',
    '  await cp(join(engineDir, "typo.mjs"), join(stageDir, "typo.mjs"));',
    '  // await cp(join(engineDir, "commented-out.mjs"), join(stageDir, "commented-out.mjs"));',
    '  await cp(join(serverDist, "entry.js"), join(stageDir, "server", "entry.js"));',
    "}",
    "",
  ].join("\n"));
  // 每一项：这一行源码、报错里该引用的那一句、该报的原因。只有源码一项的说明不该报。
  // 引到的那一句不带行尾的分号和注释。
  const lines = [
    ['import "./side-effect.mjs";', 'import "./side-effect.mjs"', "没有这个文件"], // 只 import、不 from
    ['import listed from "./listed.mjs";'], // 清单里的单文件
    ['import { b } from "./lib/b.js";'], // 整目录条目下面的
    ['import { c } from "./lib/c";'], // 没写扩展名：补成 lib/c.js
    ['import { e } from "./lib/sub";'], // 目录：找它下面的 index.js
    ['export { d } from "./re-exported.mjs";', 'export { d } from "./re-exported.mjs"', "没有这个文件"],
    ['import fs from "node:fs";'], // 内置模块：不查
    ['import { WebSocket } from "ws";'], // 裸包名：不查
    ['const outside = require("../outside.mjs");', 'require("../outside.mjs")', "跑到 engine/ 外面去了"],
    ['const lazy = await import("./dynamic.mjs");', 'import("./dynamic.mjs")', "没有这个文件"], // 动态 import，字面量
    ['const viaUrl = await import(new URL("./via-url.mjs", import.meta.url).href);', 'import(new URL("./via-url.mjs", import.meta.url).href)', "没有这个文件"], // 套了一层 new URL
    ["const built = await import(`./built/${name}.mjs`);"], // 模板字符串拼的：跳过，列在 skipped 里
    ["const entryModule = await import(pathToFileURL(entry).href);"], // 参数不是字面量：跳过，列在 skipped 里
    ["const joined = require('./' + name);"], // 字面量后面还拼着变量：判断不了，跳过，列在 skipped 里
    ["class Loader { async import(url) { return url; } }"], // 类方法叫 import：不是动态 import，什么都不算
    ['import { createRequire } from "node:module";'],
    ["const require = createRequire(import.meta.url);"],
    ['const rules = require("./rules.json");', 'require("./rules.json")', "引擎包里漏了 rules.json"], // createRequire 之后的 require
    ["const direct = createRequire(import.meta.url)(\"./direct.mjs\");", 'createRequire(import.meta.url)("./direct.mjs")', "没有这个文件"],
    ['const nested = createRequire(path.join(here, "x.cjs"))("./nested-call.mjs");', 'createRequire(path.join(here, "x.cjs"))("./nested-call.mjs")', "没有这个文件"], // 括号里套括号
    ["const req = createRequire(import.meta.url);"],
    ['const aliased = req("./aliased.mjs");', 'req("./aliased.mjs")', "没有这个文件"], // require 的别名
    ["const _req = createRequire(import.meta.url);"],
    ['const under = _req("./under.mjs");', '_req("./under.mjs")', "没有这个文件"], // 别名以下划线开头（_ 不在 ID_Start 里，容易漏）
    ['const t = process.getBuiltinModule("node:module").createRequire(import.meta.url);'],
    ['const viaBuiltin = t("./via-builtin.mjs");', 't("./via-builtin.mjs")', "没有这个文件"], // Node 24 的写法：带前缀的 createRequire，赋给变量再用
    ["const req$ = createRequire(import.meta.url);"],
    ['const dollar = req$("./dollar.mjs");', 'req$("./dollar.mjs")', "没有这个文件"], // 名字里带 $（拼进正则要转义）
    ["let backup;"],
    ["backup ??= createRequire(import.meta.url);"],
    ['const nullish = backup("./nullish.mjs");', 'backup("./nullish.mjs")', "没有这个文件"], // 用 ??= 赋的别名
    ['module.exports = { ...require("./spread.mjs") };', 'require("./spread.mjs")', "没有这个文件"], // 展开里的 require（前面紧挨着一个点）
    ['import "./orphan-dir";', 'import "./orphan-dir"', "引擎包里漏了 orphan-dir"], // 清单外的目录
    ['obj.require("./in-property.mjs");'], // 属性访问，不是 require：不算
    ['// import { commented } from "./commented.mjs";'], // 注释里的：不算
    ['const text = "require(\'./in-string.mjs\')";'], // 字符串里的：不算
    ["const pattern = /require\\(([\"'])\\.\\/in-regexp\\.mjs\\1\\)/;"], // 正则里的两种引号：不算
    ["const lookalike = `import(\"./in-template.mjs\")`;"], // 模板字符串正文里的：不算
    ["const nested = `a${ `b${ require(\"./in-template-code.mjs\") }` }`;", 'require("./in-template-code.mjs")', "没有这个文件"], // 模板的 ${} 里是代码：算
  ];
  const multi = ["import {", "  x, y,", '} from "./multi.mjs";']; // 多行的 import：行号算字面量那一行
  const source = [...lines.map(([text]) => text), ...multi].join("\n");
  const lineNumberOf = (text) => source.split("\n").indexOf(text) + 1;
  writeFileSync(join(sample, "main.mjs"), `${source}\n`);
  for (const [name, content] of [
    ["listed.mjs", "export default 1;\n"],
    ["rules.json", "{}\n"],
    ["lib/b.js", "export const b = 1;\n"],
    ["lib/c.js", "export const c = 1;\n"],
    ["lib/sub/index.js", "export const e = 1;\n"],
    ["orphan-dir/index.js", "export {};\n"],
    ["lonely.mjs", "export const unused = 1;\n"], // 根下的脚本：不在清单里，也没人 import 它——不算问题，列在 unlisted 里提醒
  ]) {
    writeFileSync(join(sample, name), content);
  }

  const { problems, skipped, counts } = check(sample);
  const report = problems.join("\n");
  const expected = [
    ...lines.flatMap(([text, code, reason]) => (code ? [[lineNumberOf(text), code, reason]] : [])),
    [lineNumberOf(multi[2]), 'import { x, y, } from "./multi.mjs"', "没有这个文件"],
  ];
  for (const [line, code, reason] of expected) {
    assert.ok(problems.some((problem) => problem.includes(`main.mjs 第 ${line} 行：${code}`) && problem.includes(reason)), `没报出来，或者行号、引用的源码不对：第 ${line} 行 ${code}\n${report}`);
  }
  // 多出来的一条是 typo.mjs：清单里有、engine/ 下没有。
  assert.equal(problems.length, expected.length + 1, `多报了或者少报了：\n${report}`);
  assert.ok(problems.some((problem) => problem.includes("typo.mjs 在 engine/ 下不存在")), report);
  for (const name of ["commented.mjs", "in-string.mjs", "in-regexp.mjs", "in-template.mjs", "in-property.mjs"]) assert.equal(report.includes(name), false, `不该算的算了：${name}\n${report}`);
  assert.ok(report.includes(`加这一行：  await cp(join(engineDir, "orphan-dir"), join(stageDir, "orphan-dir"), { recursive: true });`), report);
  assert.equal(report.includes("orphan-dir/index.js"), false, `目录按目录算，不该把里面的 index.js 再报一遍：\n${report}`);
  // 判断不了的三处：行号和源码都如实列出来；类方法那个 async import 不算。
  assert.deepEqual(skipped, [
    `main.mjs:${lineNumberOf(lines[11][0])}  ` + "import(`./built/${name}.mjs`)" + "  （模板字符串拼的路径）",
    `main.mjs:${lineNumberOf(lines[12][0])}  import(pathToFileURL(entry).href)`,
    `main.mjs:${lineNumberOf(lines[13][0])}  require('./' + name)`,
  ]);
  assert.deepEqual([counts.files, counts.dirs, counts.relative, counts.ignored], [3, 1, 21, 3]);
  // 清单里没被 import 过的只有 main.mjs 自己（入口）和 typo.mjs；lonely.mjs 不在清单里也没人 import：都不是问题，只提醒。
  assert.deepEqual([counts.byPath, counts.unlisted], [["main.mjs", "typo.mjs"], ["lonely.mjs"]]);
});

test("拷贝里加一条 import：文件在 engine/ 下、清单里没有 → 报出来，给出该加的那一行", () => {
  const added = 'import { startOrphan } from "./orphan-service.mjs"';
  const { result, info } = checkAfter((copy) => {
    writeFileSync(join(copy, "orphan-service.mjs"), "export function startOrphan() {}\n");
    return appendLine(join(copy, "main.mjs"), `${added};`);
  });
  const [problem] = result.problems;
  assert.equal(result.problems.length, 1, `应当只报这一条，实际：\n${result.problems.join("\n\n")}`);
  assert.ok(problem.includes("引擎包里漏了 orphan-service.mjs"), problem);
  assert.ok(problem.includes(`  main.mjs 第 ${info} 行：${added}`), problem);
  assert.ok(problem.endsWith('  build-engine.mjs 里加这一行：  await cp(join(engineDir, "orphan-service.mjs"), join(stageDir, "orphan-service.mjs"));'), problem);

  // import 的文件连 engine/ 下都没有：更要报。
  const ghost = checkAfter((copy) => appendLine(join(copy, "main.mjs"), 'import "./ghost.mjs";')).result.problems;
  assert.equal(ghost.length, 1, ghost.join("\n\n"));
  assert.match(ghost[0], /main\.mjs 第 \d+ 行：import "\.\/ghost\.mjs" —— engine\/ 下没有这个文件/);
});

test("拷贝里删掉一行已有的 cp → 报出来，import 它的每一处都列上", () => {
  const allowlist = 'await cp(join(engineDir, "allowlist.mjs"), join(stageDir, "allowlist.mjs"));';
  const { result } = checkAfter((copy) => replaceIn(join(copy, BUILD_SCRIPT), `${allowlist}\n`, ""));
  const [problem] = result.problems;
  assert.equal(result.problems.length, 1, `应当只报这一条，实际：\n${result.problems.join("\n\n")}`);
  assert.ok(problem.includes("引擎包里漏了 allowlist.mjs"), problem);
  // 根下的脚本和子目录里的脚本（../allowlist.mjs）都靠它。
  for (const [script, text] of [
    ["browser-bridge.mjs", 'import { allowTools, disallowTools } from "./allowlist.mjs";'],
    ["cli/server.mjs", 'import { allowTools, disallowTools } from "../allowlist.mjs";'],
  ]) {
    assert.ok(problem.includes(`  ${script} 第 ${lineOf(join(engineDir, script), text)} 行：${text.replace(/;$/, "")}`), problem);
  }
  assert.ok(problem.endsWith(`  build-engine.mjs 里加这一行：  ${allowlist}`), problem);
});

test("拷贝里删掉整目录那一行 → 报出来，给出带 recursive 的那一行", () => {
  const cli = 'await cp(join(engineDir, "cli"), join(stageDir, "cli"), { recursive: true });';
  const { result } = checkAfter((copy) => replaceIn(join(copy, BUILD_SCRIPT), `${cli}\n`, ""));
  assert.ok(result.problems.length > 0, "删掉 cli/ 那一行，什么都没报");
  const missing = result.problems.map((problem) => /^引擎包里漏了 (\S+)：/.exec(problem)?.[1]);
  // 目录不在清单里，它里面的脚本就不再被扫，所以列出来的是 main.mjs 直接 import 的那两个；修法都是整目录那一行，加上去里面的也就回来了。
  for (const path of ["cli/http.mjs", "cli/server.mjs"]) assert.ok(missing.includes(path), `没报 ${path}：\n${result.problems.join("\n\n")}`);
  assert.ok(missing.length >= 2 && missing.every((path) => path?.startsWith("cli/")), `只该报 cli/ 下面的：\n${result.problems.join("\n\n")}`);
  for (const problem of result.problems) assert.ok(problem.endsWith(`  build-engine.mjs 里加这一行：  ${cli}`), problem);
});

test("清单换了写法要看出来：写进块里的、带 filter 的、一条都认不出的", () => {
  const build = (copy) => join(copy, BUILD_SCRIPT);
  const media = 'await cp(join(engineDir, "media-paths.mjs"), join(stageDir, "media-paths.mjs"));';
  // 有条件的拷贝：条件不成立时包里就没有它，这个检查却当它一直在。
  const inBlock = checkAfter((copy) => replaceIn(build(copy), media, `if (someFlag) {\n    ${media}\n  }`)).result.problems;
  assert.equal(inBlock.length, 1, inBlock.join("\n\n"));
  assert.match(inBlock[0], /第 \d+ 行的 cp 写在 `if \(someFlag\)` 的块里/);
  const inline = checkAfter((copy) => replaceIn(build(copy), media, `if (someFlag) ${media}`)).result.problems;
  assert.equal(inline.length, 1, inline.join("\n\n"));
  assert.match(inline[0], /第 \d+ 行的 cp 前面还有别的代码（if \(someFlag\) await）/);
  // 带 filter：排除了什么判断不了。
  const filtered = checkAfter((copy) => replaceIn(build(copy), 'join(stageDir, "cli"), { recursive: true }', 'join(stageDir, "cli"), { recursive: true, filter: (s) => !s.includes("x") }')).result.problems;
  assert.equal(filtered.length, 1, filtered.join("\n\n"));
  assert.match(filtered[0], /第 \d+ 行拷 cli 时带了 filter/);
  // 一条都认不出来（比如 engineDir 改了名）。
  const renamed = checkAfter((copy) => writeFileSync(build(copy), readFileSync(build(copy), "utf8").replaceAll("engineDir", "engineFolder"))).result.problems;
  assert.ok(renamed.some((problem) => problem.includes("一条 cp(join(engineDir, …), join(stageDir, …)) 都没认出来")), renamed.join("\n\n"));
});

test("engine/ 下的真文件一个字都没变", assertUntouched);

let passed = 0;
let failure;
for (const { name, body } of tests) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failure = `失败：${name}\n${error && error.stack ? error.stack : error}`;
    break;
  }
}
rmSync(root, { recursive: true, force: true });
// 前面某一组没过、没走到最后一组时，真文件有没有被动过还是要说一句：那比别的失败都严重。
if (failure) {
  try {
    assertUntouched();
  } catch (error) {
    failure += `\n\n${error && error.message ? error.message : error}`;
  }
  console.error(failure);
  process.exit(1);
}
const { counts, skipped } = real;
console.log(`拷贝清单：build-engine.mjs 从 engine/ 拷走 ${counts.files} 个文件、${counts.dirs} 个目录，都在 engine/ 下。`);
console.log(`引擎脚本 ${counts.scripts} 个，相对路径的 import / require ${counts.relative} 条，全在清单里；node: 内置模块和裸包名 ${counts.ignored} 条不查。`);
if (counts.thirdParty.length > 0) console.log(`第三方代码没扫：${counts.thirdParty.join("、")}（整目录拷走，有它们自己的清单核对）。`);
  if (skipped.length > 0) {
    console.log(`判断不了、没查的 ${skipped.length} 处（import / require 的参数不是字符串字面量）——新加了要自己看一眼指的是不是清单里的东西：`);
    for (const item of skipped) console.log(`  ${item}`);
  }
  if (counts.byPath.length > 0) {
    console.log(`清单里有 ${counts.byPath.length} 个文件没被任何脚本 import 过——它们是靠路径加载的入口（预载脚本、MCP 命令行、App 拉起来的程序），在不在清单里这个检查管不到：`);
    console.log(`  ${counts.byPath.join("、")}`);
  }
  if (counts.unlisted.length > 0) console.log(`要看一眼：根下这几个脚本既不在清单里、也没有脚本 import 它们（没用的脚本？还是也靠路径加载、该进清单？）：${counts.unlisted.join("、")}`);
  console.log(`ok：${passed} 组检查全部通过`);
process.exit(0);
