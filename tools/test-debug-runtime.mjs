import test from "node:test";
import assert from "node:assert/strict";
import {
  DebugRuntimeError,
  selectDebugRuntime,
  assertSessionRuntime,
  classFileMajor,
  assertClassRuntime,
  validateMainClass,
  validateProgramArgs,
  validateToolInput,
} from "../engine/debug-runtime.mjs";

const available = {
  project: { installed: true, enabled: true, version: "17" },
  external: { installed: true, enabled: true, version: "21" },
  builtin: { installed: true, enabled: true, version: "3.13" },
};

function classBytes(major) {
  const bytes = Buffer.alloc(10);
  bytes.writeUInt32BE(0xcafebabe, 0);
  bytes.writeUInt16BE(0, 4);
  bytes.writeUInt16BE(major, 6);
  return bytes;
}

function code(fn, codePrefix) {
  assert.throws(fn, (error) => error instanceof DebugRuntimeError && typeof error.code === "string" && (!codePrefix || error.code.startsWith(codePrefix)));
}

test("运行时只返回显式选择，不自动回退；__proto__ 等原型键不能当运行时", () => {
  assert.equal(selectDebugRuntime("jdb", "project", available).classMajor, 61);
  assert.equal(selectDebugRuntime("jdb", "external", available).classMajor, 65);
  assert.equal(selectDebugRuntime("pdb", "builtin", available).name, "builtin");
  for (const bad of ["__proto__", "constructor", "toString", "auto", "", null, undefined, 1]) {
    code(() => selectDebugRuntime("jdb", bad, available), "runtime.invalid");
    code(() => assertClassRuntime(classBytes(61), bad), "runtime.invalid");
  }
});

test("未安装、停用、版本变化和具体不可用原因都会失败（assertSessionRuntime 实际生效）", () => {
  code(() => selectDebugRuntime("jdb", "project", {}));
  code(() => selectDebugRuntime("jdb", "project", { project: { installed: true, enabled: false } }));
  assert.throws(
    () => selectDebugRuntime("jdb", "project", { project: { installed: false, enabled: false, message: "缺 lib/libjdwp.so，请先补库" } }),
    /缺 lib\/libjdwp\.so.*不会切换到其它运行时/,
  );
  const session = { kind: "jdb", runtime: "project", version: "17" };
  assert.equal(assertSessionRuntime(session, available).name, "project");
  code(() => assertSessionRuntime(session, { project: { installed: true, enabled: true, version: "17.0.2" } }), "runtime.changed");
  code(() => assertSessionRuntime(session, { project: { installed: true, enabled: false, version: "17" } }), "runtime.disabled");
  code(() => assertSessionRuntime(session, {}), "runtime.notInstalled");
  for (const badSession of [null, {}, { kind: "jdb", runtime: { name: "project" }, version: "17" }, { kind: "jdb", runtime: "project" }]) {
    code(() => assertSessionRuntime(badSession, available), "session.invalid");
  }
});

test("class 主版本读取和 JDK 17/21 边界", () => {
  assert.equal(classFileMajor(classBytes(61)), 61);
  assert.equal(assertClassRuntime(classBytes(61), "project"), 61);
  assert.equal(assertClassRuntime(classBytes(65), "external"), 65);
  code(() => assertClassRuntime(classBytes(65), "project"), "target.classTooNew");
  code(() => classFileMajor(Buffer.from("not a class file")), "target.invalidClass");
});

test("主类名只接受 Java 二进制类名", () => {
  assert.equal(validateMainClass("demo.Main"), "demo.Main");
  assert.equal(validateMainClass("demo.Main$Nested"), "demo.Main$Nested");
  for (const value of ["", "../Main", "demo/Main", "demo..Main", "demo.Main:help", "1demo.Main", "demo.Main --version", "a".repeat(257)]) {
    code(() => validateMainClass(value), "target.invalidMainClass");
  }
});

test("程序参数保持字符串数组并限制数量、长度和 NUL", () => {
  assert.deepEqual(validateProgramArgs(["hello", "中文"]), ["hello", "中文"]);
  code(() => validateProgramArgs("hello"));
  code(() => validateProgramArgs([null]));
  code(() => validateProgramArgs(["a\0b"]));
  code(() => validateProgramArgs(Array(65).fill("")));
  code(() => validateProgramArgs(["x".repeat(4097)]));
  assert.deepEqual(validateProgramArgs(["-agentlib:jdwp=bad"]), ["-agentlib:jdwp=bad"]);
});

test("validateToolInput 本地按 schema 复核整数/类型/未知字段/默认值且不修改入参", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["line"],
    properties: {
      line: { type: "integer", minimum: 1, maximum: 100 },
      context: { type: "integer", minimum: 0, maximum: 50, default: 4 },
      mode: { type: "string", enum: ["a", "b"], pattern: "^[ab]$" },
      items: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", maxLength: 5 } },
    },
  };
  const input = { line: 3 };
  const out = validateToolInput(schema, input);
  assert.deepEqual(out, { line: 3, context: 4 });
  assert.deepEqual(input, { line: 3 }, "原参数对象不被填 default 修改");
  for (const bad of [
    { line: true }, { line: 1.5 }, { line: "1" }, { line: 0 }, { line: 101 }, { line: NaN }, { line: Infinity },
    { line: 1, workspace: "/evil" }, {}, { line: 1, mode: "c" }, { line: 1, mode: "a".repeat(1) && "aa" },
    { line: 1, items: [] }, { line: 1, items: Array(4).fill("x") }, { line: 1, items: ["123456"] },
    "not-object", [1, 2], null,
  ]) {
    if (bad === null) assert.deepEqual(validateToolInput({ type: "object", additionalProperties: false }, bad), {});
    else code(() => validateToolInput(schema, bad), "schema.invalid");
  }
  assert.deepEqual(validateToolInput(schema, { line: 100, context: 0, mode: "a", items: ["ab"] }), { line: 100, context: 0, mode: "a", items: ["ab"] });
});
