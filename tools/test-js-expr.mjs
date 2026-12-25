#!/usr/bin/env node
// 只读封闭文法 expr.mjs 纯单测：覆盖全部允许语法、全部反例类别、深度/节点/长度/预算上限与短路边界。
import assert from "node:assert/strict";
import {
  parseExpression,
  evaluateExpression,
  evaluateAst,
  tokenizeExpression,
  JsExprError,
  EXPR_LIMITS,
  BANNED_ROOTS,
  BANNED_PROPERTY_KEYS,
} from "../engine/js/expr.mjs";

let passed = 0;
const test = async (name, body) => {
  await body();
  passed += 1;
  console.log(`ok  ${name}`);
};

// 构造只读 mock 宿主：任何函数调用/普通 getter 都不存在，纯数据 + 远程引用桩。
function makeHost(vars = {}, objects = {}) {
  const getPropCalls = [];
  const lookupCalls = [];
  return {
    calls: { getPropCalls, lookupCalls },
    async lookupVar(name) {
      lookupCalls.push(name);
      return Object.hasOwn(vars, name) ? { found: true, value: vars[name] } : { found: false };
    },
    async getProp(obj, key) {
      getPropCalls.push([obj, key]);
      assert.notEqual(key, "__proto__");
      assert.notEqual(key, "prototype");
      assert.notEqual(key, "constructor");
      if (typeof obj === "string") {
        if (key === "length") return obj.length;
        if (/^\d+$/.test(key)) return obj[Number(key)];
        throw new JsExprError(`mock string unsupported prop ${key}`);
      }
      if (obj && obj.__jsRemote) {
        const data = objects[obj.objectId] || {};
        return Object.hasOwn(data, key) ? data[key] : undefined;
      }
      throw new JsExprError("mock primitive no member");
    },
  };
}

const remote = (objectId, type = "object", extra = {}) => ({ __jsRemote: true, objectId, type, ...extra });

await test("允许语法：字面量、局部/闭包/module 变量（由宿主决定）、静态成员、字面量下标、可选链", async () => {
  const vars = {
    local: remote("o1"),
    closureVal: 7,
    modStr: "hello",
    nil: null,
  };
  const objects = {
    o1: { nested: remote("oNested"), x: 10, nul: null, "0": "zero" },
    oNested: { deep: 42 },
  };
  const evalWith = async (expr) => (await evaluateExpression(expr, makeHost(vars, objects))).value;
  assert.equal(await evalWith("closureVal + 1"), 8);
  assert.equal(await evalWith("modStr"), "hello");
  assert.equal(await evalWith("local.x"), 10);
  assert.equal(await evalWith("local['0']"), "zero");
  assert.equal(await evalWith("local.nested.deep"), 42);
  assert.equal(await evalWith("nil?.missing"), undefined);
});

await test("正向完整求值矩阵", async () => {
  const vars = {
    a: 10, b: 3, s: "abc", flag: true, zero: 0, one: 1, nil: null, undef: undefined,
    obj: remote("o1"), fn: remote("ofn", "function"), obj2: remote("o1"), other: remote("o2"),
  };
  const objects = {
    o1: { x: 5, y: remote("oSub"), s: "hi", strKey: "k" },
    oSub: { z: 99 },
    ofn: {},
  };
  const evalWith = async (expr) => (await evaluateExpression(expr, makeHost(vars, objects))).value;

  assert.equal(await evalWith("1 + 2 * 3"), 7);
  assert.equal(await evalWith("(1 + 2) * 3"), 9);
  assert.equal(await evalWith("a % b"), 1);
  assert.equal(await evalWith("a - b / 3"), 9);
  assert.equal(await evalWith("a === 10"), true);
  assert.equal(await evalWith("a !== 10"), false);
  assert.equal(await evalWith("!flag"), false);
  assert.equal(await evalWith("!!flag"), true);
  assert.equal(await evalWith("typeof a"), "number");
  assert.equal(await evalWith("typeof s"), "string");
  assert.equal(await evalWith("typeof obj"), "object");
  assert.equal(await evalWith("typeof fn"), "function");
  assert.equal(await evalWith("typeof nil"), "object");
  assert.equal(await evalWith("+s.length"), 3);
  assert.equal(await evalWith("-b"), -3);
  assert.equal(await evalWith("s.length"), 3);
  assert.equal(await evalWith("s[0]"), "a");
  assert.equal(await evalWith("s['1']"), "b");
  assert.equal(await evalWith("obj.x + obj.y.z"), 104);
  assert.equal(await evalWith("obj['x']"), 5);
  assert.equal(await evalWith("obj.y['z']"), 99);
  assert.equal(await evalWith("nil?.x?.y"), undefined);
  assert.equal(await evalWith("undef?.['x']"), undefined);
  assert.equal(await evalWith("obj.nul?.deep ?? 123"), 123, "缺失自有属性返回 undefined 后可走 ??");
  assert.equal(await evalWith("obj.nonexistent"), undefined);
  assert.equal(await evalWith("obj === obj2"), true, "同一 objectId 远程引用恒等比较不触目标");
  assert.equal(await evalWith("obj === other"), false);
  assert.equal(await evalWith("obj !== 5"), true);
  assert.equal(await evalWith("null ?? 42"), 42);
  assert.equal(await evalWith("(a ?? 1) || 2"), 10);
  assert.equal(await evalWith("true && false || true"), true);
  assert.equal(await evalWith("undef === undefined"), true);
  assert.equal(await evalWith("true !== false"), true);
});

await test("&& / || / ?? 短路：右侧绝不求值", async () => {
  let rightTouched = 0;
  const vars = { f: false, t: true, n: null, v: 0 };
  const host = {
    async lookupVar(name) {
      if (name === "rightSide") { rightTouched += 1; throw new Error("右侧不应被求值"); }
      return { found: Object.hasOwn(vars, name), value: vars[name] };
    },
    async getProp() { rightTouched += 1; return 1; },
  };
  assert.equal(await evaluateExpression("f && rightSide", host).then((r) => r.value), false);
  assert.equal(await evaluateExpression("v && rightSide", host).then((r) => r.value), 0);
  assert.equal(await evaluateExpression("t || rightSide", host).then((r) => r.value), true);
  assert.equal(await evaluateExpression("t ?? rightSide", host).then((r) => r.value), true);
  assert.equal(rightTouched, 0, "短路右侧一次也没被触碰");
  // 非短路情形确实会访问右侧：
  assert.equal(await evaluateExpression("n ?? 42", host).then((r) => r.value), 42);
  assert.equal(await evaluateExpression("f || 7", host).then((r) => r.value), 7);
});

await test("反例：所有调用形式、new、赋值、await、import、模板、正则、字面量对象/数组、三元", async () => {
  const negatives = [
    ["f()", /调用/],
    ["obj.method()", /调用/],
    ["(f)()", /调用/],
    ["a?.(1)", /可选链函数调用/],
    ["obj?.m(1)", /调用/],
    ["new Foo()", /关键字 new|此处不允许符号/],
    ["new Foo", /关键字 new/],
    ["a = 1", /禁止赋值/],
    ["a += 1", /禁止赋值|复合/],
    ["a *= 2", /禁止赋值|复合/],
    ["++a", /自增/],
    ["a--", /自增/],
    ["await foo", /关键字 await/],
    ["import('x')", /关键字 import/],
    ["import.meta", /关键字 import/],
    ["`hello`", /模板字符串/],
    ["`${a}`", /模板字符串/],
    ["/abc/", /此处不允许符号|正则/],
    ["/foo/.test(s)", /此处不允许符号|正则/],
    ["{ a: 1 }", /对象字面量/],
    ["({ a: 1 })", /对象字面量/],
    ["[1, 2]", /数组字面量/],
    ["[]", /数组字面量/],
    ["a ? b : c", /三元/],
    ["a ?? b || c", /括号明确分组/],
    ["a && b ?? c", /括号明确分组/],
    ["== 1", /==/],
    ["a == b", /只允许 ===/],
    ["a != b", /只允许 !==/],
    ["a < b", /=== 与 !==/],
    ["a >= b", /=== 与 !==/],
    ["this.x", /关键字 this/],
    ["this", /关键字 this/],
    ["void 0", /关键字 void/],
    ["delete obj.x", /关键字 delete/],
    ["a, b", /逗号/],
    ["1; process.exit()", /分号|元字符|禁止/],
    ["x in obj", /关键字 in/],
    ["a instanceof B", /关键字 instanceof/],
    ["a & b", /位运算/],
    ["a | b", /位运算/],
    ["a ^ b", /位运算/],
    ["a ** b", /幂|运算/],
    ["...a", /展开/],
  ];
  for (const [expr] of negatives) {
    assert.throws(() => parseExpression(expr), JsExprError, `应拒绝表达式：${expr}`);
  }
});

await test("反例：7 个禁止根标识符在所有位置（裸用、成员链、typeof、短路左侧）", async () => {
  assert.equal(BANNED_ROOTS.size, 7);
  for (const root of ["process", "global", "globalThis", "require", "eval", "Function", "module"]) {
    assert.throws(() => parseExpression(root), JsExprError, root);
    assert.throws(() => parseExpression(`${root}.x`), JsExprError, `${root}.x`);
    assert.throws(() => parseExpression(`typeof ${root}`), JsExprError, `typeof ${root}`);
    assert.throws(() => parseExpression(`0 && ${root}`), JsExprError, `短路左侧仍解析并拒绝根 ${root}`);
  }
});

await test("反例：__proto__/prototype/constructor 点访问与解码后字面量下标（含 \\x、\\u、\\u{} 混合）", async () => {
  for (const p of ["__proto__", "prototype", "constructor"]) {
    assert(BANNED_PROPERTY_KEYS.has(p));
    assert.throws(() => parseExpression(`obj.${p}`), JsExprError, `.${p}`);
    assert.throws(() => parseExpression(`obj?.${p}`), JsExprError, `?.${p}`);
    assert.throws(() => parseExpression(`obj[${JSON.stringify(p)}]`), JsExprError, `["${p}"]`);
    assert.throws(() => parseExpression(`obj?.['${p}']`), JsExprError, `?.['${p}']`);
  }
  const obfuscatedKeys = [
    'obj["\\u005f\\u005fproto\\u005f\\u005f"]',
    'obj["__pro\\x74o__"]',
    'obj["\\u{5f}_proto__"]',
    'obj["\\u005f_proto__"]',
    'obj["proto\\u0074ype"]',
    'obj["construc\\u0074or"]',
    "obj['\\u005f\\u005fproto\\u005f\\u005f']",
  ];
  for (const expr of obfuscatedKeys) {
    assert.throws(() => parseExpression(expr), /禁止访问属性/, `解码后应识别原型键：${expr}`);
  }
});

await test("反例：转义标识符、注释拆词、私有/不可见字符", async () => {
  for (const expr of [
    "\\u0070rocess",
    "p\\u0072ocess.x",
    "a\\u002econstructor",
    "\\u0025",
    "pro/**/cess",
    "a/* 注释 */ + b",
    "pro//x\ncess",
    "a // comment\n+ b",
    "obj.\u200bfoo",
    "obj.\u202efoo",
  ]) {
    assert.throws(() => parseExpression(expr), JsExprError, `应拒绝：${JSON.stringify(expr)}`);
  }
});

await test("反例：下标不是字面量、模板/正则跨字符、非字符串输入、未闭合引号与括号", async () => {
  for (const expr of [
    "obj[k]", "obj[a + 1]", "obj[f()]", "obj[1, 2]", "obj['unclosed]", 'obj["a"b"]',
    "(a + b", "a + )", "", "   ", "1e999", "0x", "0x12z", "123n", "123abc", "0b12",
  ]) {
    assert.throws(() => parseExpression(expr), JsExprError, `应拒绝：${expr}`);
  }
  assert.throws(() => parseExpression(123), JsExprError);
  assert.throws(() => parseExpression(null), JsExprError);
});

await test("上限：长度 512、深度 16、节点 64（超限一律拒，边界内允许）", async () => {
  assert.equal(EXPR_LIMITS.length, 512);
  assert.equal(EXPR_LIMITS.depth, 16);
  assert.equal(EXPR_LIMITS.nodes, 64);

  // 长度：正好 512 的纯加法/空格可构造合法表达式，513 必拒。
  const base512 = "1" + " ".repeat(511);
  assert.equal(parseExpression(base512).nodes, 1);
  assert.throws(() => parseExpression(base512 + " "), /512/);

  // 深度（根节点计 1）：15 层括号 Group + 1 叶子 = 16 通过；16 层括号 + 叶子 = 17 被拒。
  const g16 = "(".repeat(15) + "a" + ")".repeat(15);
  assert.equal(parseExpression(g16).depth, 16);
  const g17 = "(".repeat(16) + "a" + ")".repeat(16);
  assert.throws(() => parseExpression(g17), /深度/);

  // 节点：平衡二叉树 40 叶 + 39 内部 = 79 节点，深度约 11（<=16），长度 < 512 -> 精确触发节点上限。
  const balanced = (leaves) => {
    if (leaves === 1) return "a";
    const left = Math.floor(leaves / 2);
    return `(${balanced(left)}+${balanced(leaves - left)})`;
  };
  const big = balanced(40);
  assert(big.length < 512);
  assert.throws(() => parseExpression(big), (e) => e instanceof JsExprError && e.code === "expr_nodes");

  const okTree = balanced(20); // 39 节点，深度 < 16
  const parsed = parseExpression(okTree);
  assert(parsed.nodes <= 64 && parsed.depth <= 16);
});

await test("成员访问安全：原型方法不下钻（宿主返回 undefined）、getter 不读、算术不触发对象转换", async () => {
  const vars = { obj: remote("o1"), getterProp: 1, n: 4 };
  const objects = { o1: { x: 2 } }; // 无 toString / valueOf / constructor 自有键
  assert.equal(await (await evaluateExpression("obj.toString", makeHost(vars, objects))).value, undefined);
  assert.equal(await (await evaluateExpression("obj.x + 3", makeHost(vars, objects))).value, 5);

  await assert.rejects(evaluateExpression("obj + 1", makeHost(vars, objects)), /对象引用/);
  await assert.rejects(evaluateExpression("obj.nope.deep", makeHost(vars, objects)), /undefined/);
  await assert.rejects(evaluateExpression("nil.x", makeHost({ nil: null })), /null/);
  assert.equal(await (await evaluateExpression("nil?.x", makeHost({ nil: null }))).value, undefined);

  // 解释器本身绝不会直接调用宿主传入的普通 JS 函数属性（宿主接口只返回原始值或远程桩）：
  const evilObj = { valueOf() { throw new Error("valueOf 被调用！"); } };
  await assert.rejects(evaluateExpression("evil + 1", makeHost({ evil: evilObj })), JsExprError);
});

console.log(`ok：${passed} 组只读表达式 AST 单测全部通过`);
