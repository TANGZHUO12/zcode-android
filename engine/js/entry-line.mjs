// 纯静态词法扫描：找入口脚本第一个「顶层可执行语句」所在的行号（1 起始）。
// 目的：V8 对 function 声明行的断点会绑进函数体内（调用时才停，或解析到内部行），不能直接用 lineNumber:0。
// 本模块只做词法扫描与括号深度统计，不 eval、不编译、不执行任何目标代码；失败时保守回退 1。

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;

function isIdentStart(ch) { return ch !== undefined && IDENT_START.test(ch); }
function isIdentPart(ch) { return ch !== undefined && IDENT_PART.test(ch); }

export function firstTopLevelStatementLine(source) {
  if (typeof source !== "string" || source.length === 0) return 1;
  const text = source.slice(0, 2 * 1024 * 1024);
  const n = text.length;
  let i = 0;
  let line = 1;
  const tokens = [];

  // Node 的 hashbang 位于源码开头时是注释，不是首个可执行 token；保留换行给下面的真实行号统计。
  if (text.startsWith("#!")) while (i < n && text[i] !== "\n") i += 1;

  const regexAllowedBefore = (prev) => {
    if (!prev) return true;
    if (prev.type === "punct") return prev.v !== ")" && prev.v !== "]" && prev.v !== "++" && prev.v !== "--";
    if (prev.type === "ident") return new Set(["return", "typeof", "void", "delete", "in", "of", "instanceof", "new", "case", "throw", "yield", "await", "else", "do"]).has(prev.v);
    return false;
  };

  while (i < n) {
    const ch = text[i];
    if (ch === "\n") { line += 1; i += 1; continue; }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") { i += 1; continue; }

    if (ch === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < n && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const startLine = line;
      const q = ch;
      i += 1;
      while (i < n && text[i] !== q) {
        if (text[i] === "\\") {
          if (text[i + 1] === "\n") line += 1;
          i += 2;
        } else {
          if (text[i] === "\n") line += 1;
          i += 1;
        }
      }
      i += 1;
      tokens.push({ type: "str", v: "<str>", line: startLine });
      continue;
    }

    // 模板字符串（含 ${...} 嵌套大括号配平跳过）
    if (ch === "`") {
      const startLine = line;
      i += 1;
      const braceStack = []; // 每个未闭合 ${ 记录起始时的局部深度
      while (i < n) {
        const c = text[i];
        if (c === "\n") { line += 1; i += 1; continue; }
        if (c === "\\") {
          if (text[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (braceStack.length === 0 && c === "`") { i += 1; break; }
        if (c === "$" && text[i + 1] === "{") {
          braceStack.push(0);
          i += 2;
          continue;
        }
        if (braceStack.length > 0) {
          const top = braceStack.length - 1;
          if (c === "{") { braceStack[top] += 1; i += 1; continue; }
          if (c === "}") {
            if (braceStack[top] === 0) { braceStack.pop(); i += 1; continue; }
            braceStack[top] -= 1; i += 1; continue;
          }
          if (c === "'" || c === '"') {
            const qq = c; i += 1;
            while (i < n && text[i] !== qq) {
              if (text[i] === "\\") {
                if (text[i + 1] === "\n") line += 1;
                i += 2;
              } else {
                if (text[i] === "\n") line += 1;
                i += 1;
              }
            }
            i += 1; continue;
          }
        }
        i += 1;
      }
      tokens.push({ type: "str", v: "<tpl>", line: startLine });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      while (i < n && isIdentPart(text[i])) i += 1;
      tokens.push({ type: "ident", v: text.slice(start, i), line: startLine });
      continue;
    }
    if (DIGIT.test(ch)) {
      const startLine = line;
      while (i < n && /[0-9a-zA-Z_.]/.test(text[i])) i += 1;
      tokens.push({ type: "num", v: "<num>", line: startLine });
      continue;
    }

    if (ch === "/" && regexAllowedBefore(tokens[tokens.length - 1])) {
      // 正则字面量：跳过到未转义 /（含字符类 [...]）
      const startLine = line;
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = text[i];
        if (c === "\n") { line += 1; break; } // 容错：异常正则跨行不强行吞全文
        if (c === "\\") {
          if (text[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) { i += 1; break; }
        i += 1;
      }
      while (i < n && /[a-z]/i.test(text[i])) i += 1;
      tokens.push({ type: "regex", v: "<re>", line: startLine });
      continue;
    }

    tokens.push({ type: "punct", v: ch, line });
    i += 1;
  }

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let atStmtStart = true;
  let inFnDecl = false;
  let fnBodyStartDepth = null;

  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    const v = t.v;

    if (inFnDecl) {
      if (v === "{") {
        braceDepth += 1;
        if (fnBodyStartDepth === null && parenDepth === 0 && bracketDepth === 0) fnBodyStartDepth = braceDepth;
      } else if (v === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (fnBodyStartDepth !== null && braceDepth < fnBodyStartDepth) {
          inFnDecl = false;
          fnBodyStartDepth = null;
          braceDepth = 0;
          atStmtStart = true;
        }
      } else if (v === "(") parenDepth += 1;
      else if (v === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (v === "[") bracketDepth += 1;
      else if (v === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }

    const prevParen = parenDepth;
    const prevBrack = bracketDepth;
    const atTop = braceDepth === 0 && prevParen === 0 && prevBrack === 0;

    if (atTop && atStmtStart) {
      if (v === ";" || v === "}" || v === "," || v === "export" || v === "default") {
        // 分隔符 / export 修饰：保持在语句起点（export 与 default 不写大括号，安全继续看下一个 token）
        continue;
      }
      if (v === "function") {
        inFnDecl = true;
        fnBodyStartDepth = null;
        atStmtStart = false;
        continue;
      }
      if (v === "async" && tokens[k + 1] && tokens[k + 1].v === "function") {
        k += 1; // 同时跳过 function（下一轮进入 inFnDecl 处理函数头与函数体）
        inFnDecl = true;
        fnBodyStartDepth = null;
        atStmtStart = false;
        continue;
      }
      return t.line;
    }

    // 非语句起点（通常只在跳过注释/结构符之外的路径到达）：统一维护括号深度
    if (v === "(") parenDepth += 1;
    else if (v === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (v === "[") bracketDepth += 1;
    else if (v === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (v === "{") braceDepth += 1;
    else if (v === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      if (braceDepth === 0) atStmtStart = true;
    } else if (v === ";" && atTop) {
      atStmtStart = true;
    }
  }

  return 1;
}
