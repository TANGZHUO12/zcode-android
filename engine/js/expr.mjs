// 只读表达式封闭文法：tokenizer / parser / 解释器。零依赖（不使用 eval / Function / vm）。
// 允许：局部/闭包/module 变量（由宿主 lookupVar 决定作用域）、自有数据静态成员 .x、字面量下标 ["k"] / [0]、
//       可选链 ?. 与 ?.[k]、字面量、一元 !/typeof/+/-、二元算术 + - * / %、严格比较 ===/!==、&&/||/?? 短路。
// 禁止：调用、new、赋值、++/--、await、import、模板字符串、正则、对象/数组字面量、三元、位运算、注释拆词、
//       转义标识符、根 process/global/globalThis/require/eval/Function/module、__proto__/prototype/constructor（解码后比对）。

export const EXPR_LIMITS = Object.freeze({
  length: 512,
  depth: 16,
  nodes: 64,
  keyLength: 128,
});

export class JsExprError extends Error {
  constructor(message, code = "expr_invalid") {
    super(message);
    this.name = "JsExprError";
    this.code = code;
  }
}

export const BANNED_ROOTS = new Set(["process", "global", "globalThis", "require", "eval", "Function", "module"]);
export const BANNED_PROPERTY_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const BANNED_KEYWORDS = new Set([
  "new", "function", "class", "async", "await", "yield", "import", "this", "void", "delete",
  "in", "instanceof", "of", "return", "do", "if", "else", "for", "while", "switch", "case", "throw", "typeof",
]);
const LITERAL_KEYWORDS = new Set(["true", "false", "null", "undefined"]);
const INVISIBLE_RE = /[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;
const DIGIT_RE = /[0-9]/;

function assertPropertyKeyAllowed(key) {
  if (typeof key !== "string") throw new JsExprError("属性名必须是字符串", "expr_key_type");
  if (key.length > EXPR_LIMITS.keyLength) throw new JsExprError("属性名过长（上限 128 字符）", "expr_key_len");
  if (BANNED_PROPERTY_KEYS.has(key)) {
    throw new JsExprError(`禁止访问属性 ${JSON.stringify(key)}（__proto__/prototype/constructor）`, "expr_prop_banned");
  }
  if (INVISIBLE_RE.test(key) || key.includes("\\")) {
    throw new JsExprError("属性名不能包含不可见控制字符或反斜杠", "expr_key_char");
  }
}

function isHex(ch) {
  return ch !== undefined && /^[0-9a-fA-F]$/.test(ch);
}

function scanHex(text, start, count, what) {
  let val = 0;
  for (let i = 0; i < count; i += 1) {
    const ch = text[start + i];
    if (!isHex(ch)) throw new JsExprError(`${what} 转义缺少 ${count} 位十六进制数字`, "expr_escape");
    val = val * 16 + parseInt(ch, 16);
  }
  return val;
}

export function tokenizeExpression(source) {
  if (typeof source !== "string") throw new JsExprError("表达式必须是字符串", "expr_type");
  if (source.length === 0 || source.trim().length === 0) throw new JsExprError("表达式不能为空", "expr_empty");
  if (source.length > EXPR_LIMITS.length) throw new JsExprError(`表达式长度不能超过 ${EXPR_LIMITS.length} 字符`, "expr_len");
  if (INVISIBLE_RE.test(source)) throw new JsExprError("表达式不能包含零宽或双向控制字符", "expr_invisible");

  const tokens = [];
  let i = 0;
  const push = (type, value, pos) => tokens.push({ type, value, pos });

  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { i += 1; continue; }

    if (ch === "\\") throw new JsExprError("禁止转义标识符（\\ 不能出现在标识符或运算符外）", "expr_escape_ident");

    if (ch === "`") throw new JsExprError("禁止模板字符串", "expr_template");

    if (ch === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
      throw new JsExprError("禁止注释拆词（表达式中不允许注释）", "expr_comment");
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      let out = "";
      i += 1;
      while (i < source.length && source[i] !== quote) {
        const c = source[i];
        const code = c.charCodeAt(0);
        if (code < 0x20) throw new JsExprError("字符串字面量不能包含原始控制字符或换行", "expr_str_ctrl");
        if (c !== "\\") { out += c; i += 1; continue; }
        i += 1;
        if (i >= source.length) throw new JsExprError("字符串转义不完整", "expr_escape");
        const esc = source[i++];
        if (esc === "\\" || esc === "'" || esc === '"') out += esc;
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "v") out += "\v";
        else if (esc === "0") {
          if (DIGIT_RE.test(source[i] || "")) throw new JsExprError("禁止八进制转义", "expr_octal");
          out += "\u0000";
        } else if (esc === "x") {
          const v = scanHex(source, i, 2, "\\x");
          i += 2;
          out += String.fromCharCode(v);
        } else if (esc === "u") {
          if (source[i] === "{") {
            i += 1;
            let hex = "";
            while (i < source.length && source[i] !== "}") {
              if (!isHex(source[i]) || hex.length >= 6) throw new JsExprError("\\u{...} 转义非法", "expr_escape");
              hex += source[i++];
            }
            if (source[i] !== "}" || hex.length === 0) throw new JsExprError("\\u{...} 转义未闭合", "expr_escape");
            i += 1;
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff) throw new JsExprError("\\u{...} 码点超出范围", "expr_escape");
            out += String.fromCodePoint(cp);
          } else {
            const v = scanHex(source, i, 4, "\\u");
            i += 4;
            out += String.fromCharCode(v);
          }
        } else {
          throw new JsExprError(`不支持的字符串转义 \\${esc}`, "expr_escape_unknown");
        }
      }
      if (source[i] !== quote) throw new JsExprError("字符串字面量未闭合", "expr_str_open");
      i += 1;
      push("str", out, start);
      continue;
    }

    if (DIGIT_RE.test(ch) || (ch === "." && DIGIT_RE.test(source[i + 1] || ""))) {
      const start = i;
      if (ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X")) {
        i += 2;
        const hexStart = i;
        while (i < source.length && isHex(source[i])) i += 1;
        if (i === hexStart) throw new JsExprError("十六进制字面量缺少数字", "expr_num");
      } else {
        while (i < source.length && DIGIT_RE.test(source[i])) i += 1;
        if (source[i] === ".") {
          i += 1;
          while (i < source.length && DIGIT_RE.test(source[i])) i += 1;
        }
        if (source[i] === "e" || source[i] === "E") {
          i += 1;
          if (source[i] === "+" || source[i] === "-") i += 1;
          const expStart = i;
          while (i < source.length && DIGIT_RE.test(source[i])) i += 1;
          if (i === expStart) throw new JsExprError("科学计数法指数缺少数字", "expr_num");
        }
      }
      const raw = source.slice(start, i);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new JsExprError("数字字面量不是有限数值", "expr_num_finite");
      if (i < source.length && (IDENT_PART_RE.test(source[i]) || source[i] === "\\")) {
        throw new JsExprError(`数字字面量后紧跟非法字符：${raw.slice(0, 32)}`, "expr_num_suffix");
      }
      push("num", value, start);
      continue;
    }

    if (IDENT_START_RE.test(ch)) {
      const start = i;
      while (i < source.length && IDENT_PART_RE.test(source[i])) i += 1;
      if (source[i] === "\\") throw new JsExprError("禁止转义标识符", "expr_escape_ident");
      push("ident", source.slice(start, i), start);
      continue;
    }

    // 多字符与明确拒绝的运算符分支
    const three = source.slice(i, i + 3);
    if (three === "===" || three === "!==") { push("punct", three, i); i += 3; continue; }
    if (three === "...") throw new JsExprError("禁止展开运算符 ...", "expr_spread");

    const two = source.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === "??") { push("punct", two, i); i += 2; continue; }
    if (two === "?.") {
      if (DIGIT_RE.test(source[i + 2] || "")) throw new JsExprError("不支持数字开头的可选链三元歧义写法", "expr_optchain_num");
      push("punct", two, i); i += 2; continue;
    }
    if (two === "==") throw new JsExprError("禁止 ==，只允许 ===", "expr_loose_eq");
    if (two === "!=") throw new JsExprError("禁止 !=，只允许 !==", "expr_loose_neq");
    if (two === "++" || two === "--") throw new JsExprError("禁止自增/自减运算", "expr_incdec");
    if (two === "=>") throw new JsExprError("禁止箭头函数", "expr_arrow");
    if (["+=", "-=", "*=", "/=", "%=", "<=", ">=", "<<", ">>", "**", "??"].includes(two)) {
      if (two !== "??") throw new JsExprError(`禁止运算符 ${two}（禁止赋值/幂/位移/比较或复合写法）`, "expr_op_banned");
    }
    if (["&", "|", "^", "~"].includes(ch)) throw new JsExprError(`禁止位运算 ${ch}（仅支持 && 与 || 短路逻辑）`, "expr_bitwise");

    if ("()[]".includes(ch)) { push("punct", ch, i); i += 1; continue; }
    if (ch === ".") { push("punct", ".", i); i += 1; continue; }
    if (["+", "-", "*", "%", "!"].includes(ch)) { push("punct", ch, i); i += 1; continue; }
    if (ch === "/") { push("punct", "/", i); i += 1; continue; }
    if (ch === "=") throw new JsExprError("禁止赋值运算", "expr_assign");
    if (ch === "?") throw new JsExprError("禁止三元运算符", "expr_ternary");
    if (ch === ":") throw new JsExprError("禁止冒号/三元语法", "expr_colon");
    if (ch === ",") throw new JsExprError("禁止逗号运算符", "expr_comma");
    if (ch === "{" || ch === "}") throw new JsExprError("禁止对象字面量/块语法", "expr_object_lit");
    if (ch === ";") throw new JsExprError("禁止多语句分号", "expr_semicolon");
    if (ch === "<" || ch === ">") throw new JsExprError(`比较运算仅允许 === 与 !==（不允许 ${ch}）`, "expr_cmp_banned");
    throw new JsExprError(`非法字符 ${JSON.stringify(ch)}`, "expr_char");
  }

  push("eof", null, source.length);
  return tokens;
}

export function parseExpression(source) {
  const tokens = tokenizeExpression(source);
  let pos = 0;
  let nodeCount = 0;
  let recursion = 0;

  const peek = () => tokens[pos];
  const isPunct = (v) => peek().type === "punct" && peek().value === v;
  const consume = () => tokens[pos++];
  const expectPunct = (v, what) => {
    if (!isPunct(v)) throw new JsExprError(`期望 ${v}${what ? `（${what}）` : ""}，收到 ${peek().type === "eof" ? "结尾" : JSON.stringify(peek().value)}`, "expr_expected");
    return consume();
  };
  const makeNode = (node) => {
    nodeCount += 1;
    if (nodeCount > EXPR_LIMITS.nodes) throw new JsExprError(`表达式 AST 节点数超过 ${EXPR_LIMITS.nodes}`, "expr_nodes");
    return node;
  };

  function withRecursion(fn) {
    recursion += 1;
    if (recursion > 128) throw new JsExprError("表达式嵌套过深", "expr_nesting");
    try { return fn(); } finally { recursion -= 1; }
  }

  function parseIndexLiteral() {
    const t = peek();
    if (t.type === "str") {
      consume();
      assertPropertyKeyAllowed(t.value);
      return t.value;
    }
    if (t.type === "num") {
      consume();
      if (!Number.isSafeInteger(t.value) || Math.abs(t.value) > 1_000_000_000) {
        throw new JsExprError("数字字面量下标必须是绝对值不超过 1e9 的安全整数", "expr_index_num");
      }
      return String(t.value);
    }
    if (isPunct("-") && tokens[pos + 1]?.type === "num") {
      consume();
      const numTok = consume();
      const val = -numTok.value;
      if (!Number.isSafeInteger(val) || Math.abs(val) > 1_000_000_000) {
        throw new JsExprError("负数字面量下标必须是安全整数", "expr_index_num");
      }
      return String(val);
    }
    throw new JsExprError("下标 [ ] 内只允许字符串或数字字面量（禁止变量、表达式、函数调用）", "expr_index_dynamic");
  }

  function parsePrimary() {
    const t = peek();
    if (t.type === "num" || t.type === "str") {
      consume();
      return makeNode({ type: "Literal", value: t.value });
    }
    if (t.type === "punct" && t.value === "(") {
      consume();
      const inner = parseCoalesce();
      expectPunct(")", "括号闭合");
      return makeNode({ type: "Group", expr: inner });
    }
    if (t.type === "punct" && t.value === "[") throw new JsExprError("禁止数组字面量", "expr_array_lit");
    if (t.type === "ident") {
      consume();
      if (LITERAL_KEYWORDS.has(t.value)) {
        const v = t.value === "true" ? true : t.value === "false" ? false : t.value === "null" ? null : undefined;
        return makeNode({ type: "Literal", value: v });
      }
      if (BANNED_ROOTS.has(t.value)) throw new JsExprError(`禁止访问根标识符 ${t.value}`, "expr_root_banned");
      if (BANNED_KEYWORDS.has(t.value)) throw new JsExprError(`禁止关键字 ${t.value}`, "expr_keyword_banned");
      return makeNode({ type: "Identifier", name: t.value });
    }
    if (t.type === "eof") throw new JsExprError("表达式意外结束", "expr_eof");
    throw new JsExprError(`此处不允许符号 ${JSON.stringify(t.value)}（不支持正则字面量、调用参数或语句）`, "expr_token");
  }

  function parsePostfix() {
    let expr = parsePrimary();
    for (;;) {
      if (isPunct(".")) {
        consume();
        const t = peek();
        if (t.type !== "ident") throw new JsExprError("点号 . 后必须是静态属性名", "expr_dot_name");
        consume();
        assertPropertyKeyAllowed(t.value);
        expr = makeNode({ type: "Member", object: expr, property: t.value, optional: false });
        continue;
      }
      if (isPunct("?.")) {
        consume();
        if (isPunct("(")) throw new JsExprError("禁止可选链函数调用 ?.(...)", "expr_opt_call");
        if (isPunct("[")) {
          consume();
          const key = parseIndexLiteral();
          expectPunct("]", "下标闭合");
          expr = makeNode({ type: "Member", object: expr, property: key, optional: true });
          continue;
        }
        const t = peek();
        if (t.type !== "ident") throw new JsExprError("?. 后必须是静态属性名或 [字面量]", "expr_opt_name");
        consume();
        assertPropertyKeyAllowed(t.value);
        expr = makeNode({ type: "Member", object: expr, property: t.value, optional: true });
        continue;
      }
      if (isPunct("[")) {
        consume();
        const key = parseIndexLiteral();
        expectPunct("]", "下标闭合");
        expr = makeNode({ type: "Member", object: expr, property: key, optional: false });
        continue;
      }
      if (isPunct("(")) throw new JsExprError("禁止函数调用（不接受 (...) 调用后缀）", "expr_call");
      break;
    }
    return expr;
  }

  function parseUnary() {
    return withRecursion(() => {
      const t = peek();
      if (t.type === "punct" && (t.value === "!" || t.value === "+" || t.value === "-")) {
        consume();
        return makeNode({ type: "Unary", op: t.value, argument: parseUnary() });
      }
      if (t.type === "ident" && t.value === "typeof") {
        consume();
        return makeNode({ type: "Unary", op: "typeof", argument: parseUnary() });
      }
      return parsePostfix();
    });
  }

  function binaryLevel(nextFn, ops, typeName) {
    return () => withRecursion(() => {
      let left = nextFn();
      for (;;) {
        const t = peek();
        if (t.type === "punct" && ops.includes(t.value)) {
          consume();
          const right = nextFn();
          left = makeNode({ type: typeName, op: t.value, left, right });
        } else break;
      }
      return left;
    });
  }

  const parseMultiplicative = binaryLevel(parseUnary, ["*", "/", "%"], "Binary");
  const parseAdditive = binaryLevel(parseMultiplicative, ["+", "-"], "Binary");
  const parseEquality = binaryLevel(parseAdditive, ["===", "!=="], "Binary");
  const parseAnd = binaryLevel(parseEquality, ["&&"], "Logical");
  const parseOr = binaryLevel(parseAnd, ["||"], "Logical");
  const parseCoalesce = binaryLevel(parseOr, ["??"], "Logical");

  const ast = parseCoalesce();
  if (peek().type !== "eof") {
    throw new JsExprError(`表达式末尾有多余符号：${JSON.stringify(peek().value)}`, "expr_trailing");
  }

  function checkNode(node) {
    if (!node || typeof node !== "object") throw new JsExprError("AST 节点非法", "expr_ast");
    if (node.type === "Logical") {
      const leftOp = node.left.type === "Logical" ? node.left.op : null;
      const rightOp = node.right.type === "Logical" ? node.right.op : null;
      if (node.op === "??" && (leftOp === "&&" || leftOp === "||" || rightOp === "&&" || rightOp === "||")) {
        throw new JsExprError("?? 与 &&/|| 混用时必须用括号明确分组", "expr_nullish_mix");
      }
      if ((node.op === "&&" || node.op === "||") && (leftOp === "??" || rightOp === "??")) {
        throw new JsExprError("?? 与 &&/|| 混用时必须用括号明确分组", "expr_nullish_mix");
      }
    }
    let children = [];
    if (node.type === "Group" || node.type === "Unary") children = [node.type === "Group" ? node.expr : node.argument];
    else if (node.type === "Binary" || node.type === "Logical") children = [node.left, node.right];
    else if (node.type === "Member") children = [node.object];
    let maxChild = 0;
    for (const c of children) maxChild = Math.max(maxChild, checkNode(c));
    return 1 + maxChild;
  }

  const depth = checkNode(ast);
  if (depth > EXPR_LIMITS.depth) throw new JsExprError(`表达式深度 ${depth} 超过上限 ${EXPR_LIMITS.depth}`, "expr_depth");
  return Object.freeze({ ast, depth, nodes: nodeCount });
}

function isRemoteRef(value) {
  return Boolean(value) && typeof value === "object" && value.__jsRemote === true;
}

function truthy(value) {
  // 对象引用（含 Proxy）在 JS 中恒为真；这里不调用任何目标方法/trap 就能精确判定。
  if (isRemoteRef(value)) return true;
  return Boolean(value);
}

function typeofValue(value) {
  if (isRemoteRef(value)) return value.type === "function" ? "function" : "object";
  return typeof value;
}

function assertPlainPrimitive(value, opLabel) {
  if (isRemoteRef(value) || (value !== null && typeof value === "object")) {
    throw new JsExprError(`运算符 ${opLabel} 不支持对象引用（避免触发 valueOf/toString 副作用）`, "expr_obj_arith");
  }
  if (typeof value === "bigint") throw new JsExprError("不支持 BigInt 算术", "expr_bigint");
}

export async function evaluateAst(ast, host, { budgetChars = 16_384, maxPropReads = 96 } = {}) {
  if (!host || typeof host.lookupVar !== "function" || typeof host.getProp !== "function") {
    throw new JsExprError("只读求值宿主接口缺失", "expr_host");
  }
  const budget = { chars: budgetChars, propReads: 0 };
  const spendStr = (s) => {
    if (typeof s === "string") budget.chars -= Math.min(s.length, 4096);
    if (budget.chars < 0) throw new JsExprError("累计输出预算已耗尽", "expr_budget");
  };

  async function walk(node) {
    switch (node.type) {
      case "Literal":
        spendStr(node.value);
        return node.value;
      case "Group":
        return walk(node.expr);
      case "Identifier": {
        if (BANNED_ROOTS.has(node.name)) throw new JsExprError(`禁止访问根标识符 ${node.name}`, "expr_root_banned");
        const r = await host.lookupVar(node.name);
        if (!r || r.found !== true) {
          throw new JsExprError(`变量未在当前工作区栈帧的局部/闭包/module 作用域中找到：${node.name}`, "expr_undef_var");
        }
        const val = r.value;
        if (!isRemoteRef(val)) spendStr(val);
        return val;
      }
      case "Unary": {
        const v = await walk(node.argument);
        if (node.op === "!") return !truthy(v);
        if (node.op === "typeof") return typeofValue(v);
        assertPlainPrimitive(v, node.op);
        return node.op === "+" ? Number(v) : -Number(v);
      }
      case "Logical": {
        const l = await walk(node.left);
        if (node.op === "&&") return truthy(l) ? walk(node.right) : l;
        if (node.op === "||") return truthy(l) ? l : walk(node.right);
        return (l === null || l === undefined) ? walk(node.right) : l;
      }
      case "Binary": {
        if (node.op === "===" || node.op === "!==" ) {
          const l = await walk(node.left);
          const r = await walk(node.right);
          let eq;
          if (isRemoteRef(l) && isRemoteRef(r)) eq = l.objectId !== undefined && r.objectId !== undefined ? l.objectId === r.objectId : l.handle === r.handle;
          else if (isRemoteRef(l) || isRemoteRef(r)) eq = false;
          else eq = l === r;
          return node.op === "===" ? eq : !eq;
        }
        const l = await walk(node.left);
        const r = await walk(node.right);
        assertPlainPrimitive(l, node.op);
        assertPlainPrimitive(r, node.op);
        if (node.op === "+") {
          // 两侧都是原始值时 JS + 为纯字符串拼接或数值加法，绝不触发对象 valueOf。
          return l + r;
        }
        if (node.op === "-") return Number(l) - Number(r);
        if (node.op === "*") return Number(l) * Number(r);
        if (node.op === "/") return Number(l) / Number(r);
        if (node.op === "%") return Number(l) % Number(r);
        throw new JsExprError(`不允许的二元运算符 ${node.op}`, "expr_op");
      }
      case "Member": {
        const obj = await walk(node.object);
        const key = String(node.property);
        assertPropertyKeyAllowed(key);
        if (obj === null || obj === undefined) {
          if (node.optional) return undefined;
          throw new JsExprError(`不能读取 ${obj === null ? "null" : "undefined"} 的属性 .${key}（可用 ?. 可选链）`, "expr_null_member");
        }
        budget.propReads += 1;
        if (budget.propReads > maxPropReads) throw new JsExprError("成员读取次数超出本次只读预算", "expr_prop_budget");
        const val = await host.getProp(obj, key);
        if (!isRemoteRef(val)) spendStr(val);
        return val;
      }
      default:
        throw new JsExprError(`未知 AST 节点类型：${node.type}`, "expr_node_type");
    }
  }

  return walk(ast);
}

export async function evaluateExpression(expression, host, options) {
  const { ast, depth, nodes } = parseExpression(expression);
  const value = await evaluateAst(ast, host, options);
  return { value, depth, nodes };
}
