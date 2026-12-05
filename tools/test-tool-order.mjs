#!/usr/bin/env node
// 验证工具清单的稳定化（engine 依赖的上游 core/src/tool/tool-order.ts）：
// 排序稳定、指纹只跟内容有关、冻结只挡新增。
//
//   node tools/test-tool-order.mjs
//
// 用上游自带的 tsx 直接跑 TypeScript（不需要先构建 agent）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const upstream = join(projectRoot, "upstream", "ZCode");
const modulePath = join(upstream, "apps", "zcode-cli", "packages", "core", "src", "tool", "tool-order.ts");

const script = `
import assert from "node:assert/strict";
import {
  orderToolsForModel,
  toolsetHash,
  applyToolFreeze,
} from ${JSON.stringify(modulePath)};

const tool = (name, description = "") => ({ name, description });

// 1. 内置按人工序（Read 在 Bash 前面；不在表里的排后面），其余按字节序。
const builtins = [tool("Bash"), tool("Write"), tool("Read"), tool("Edit")];
assert.deepEqual(orderToolsForModel(builtins).map((t) => t.name), ["Read", "Write", "Edit", "Bash"]);

const mixed = [tool("mcp__b__x"), tool("Zebra"), tool("mcp__a__y"), tool("Apple")];
assert.deepEqual(orderToolsForModel(mixed).map((t) => t.name), ["Apple", "Zebra", "mcp__a__y", "mcp__b__x"]);

// 2. 同样的集合、不同的输入顺序 → 排出来完全一样（这就是稳定前缀）。
const a = [tool("Read"), tool("mcp__b__t"), tool("Bash"), tool("mcp__a__t")];
const b = [tool("mcp__a__t"), tool("Bash"), tool("mcp__b__t"), tool("Read")];
assert.deepEqual(orderToolsForModel(a).map((t) => t.name), orderToolsForModel(b).map((t) => t.name));

// 3. 指纹：对象键顺序不影响；描述变了才变。
const schemaA = { type: "object", properties: { b: { type: "string" }, a: { type: "number" } } };
const schemaB = { properties: { a: { type: "number" }, b: { type: "string" } }, type: "object" };
const one = [{ name: "Read", description: "读文件", inputSchema: schemaA }];
const two = [{ name: "Read", description: "读文件", inputSchema: schemaB }];
assert.equal(toolsetHash(one), toolsetHash(two));
assert.notEqual(toolsetHash(one), toolsetHash([{ name: "Read", description: "读文件（改）", inputSchema: schemaA }]));
assert.equal(toolsetHash(one).length, 16);

// 4. 冻结：第一次记住集合；之后新增的被挡下，减少的不补。
const owner = {};
const first = applyToolFreeze(owner, [tool("Read"), tool("Bash")], true);
assert.deepEqual(first.map((t) => t.name), ["Read", "Bash"]);
const second = applyToolFreeze(owner, [tool("Read"), tool("Bash"), tool("mcp__new__tool")], true);
assert.deepEqual(second.map((t) => t.name), ["Read", "Bash"]);
const shrunk = applyToolFreeze(owner, [tool("Read")], true);
assert.deepEqual(shrunk.map((t) => t.name), ["Read"]);
// 关掉时不冻结。
const off = applyToolFreeze({}, [tool("Read"), tool("New")], false);
assert.deepEqual(off.map((t) => t.name), ["Read", "New"]);

console.log("ok");
`;

const dir = mkdtempSync(join(tmpdir(), "zcode-tool-order-"));
try {
  const file = join(dir, "check.mts");
  writeFileSync(file, script);
  const result = spawnSync("pnpm", ["exec", "tsx", file], {
    cwd: upstream,
    encoding: "utf8",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.log(result.stdout);
    console.log(result.stderr);
    process.exit(1);
  }
  assert.match(result.stdout, /ok/);
  console.log("ok：工具排序、指纹、冻结（4 组检查）全部通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
