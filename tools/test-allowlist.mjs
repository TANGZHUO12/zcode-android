#!/usr/bin/env node
// 验证免确认清单的读写（engine/allowlist.mjs）：浏览器、文档、媒体、CLI、无线调试几个登记模块和 git-tools.mjs（清理旧登记）共用的那一小块。
//
//   node tools/test-allowlist.mjs
//
// 全部在开发机上跑，不需要手机、不需要网络、不碰真实用户数据。
// 这一条是钉着 2026-12-08 查明的那个 bug：清单原来写在配置的顶层（上游不读那一层），所以这些工具每次都要用户点确认。
import assert from "node:assert/strict";
import { allowTools, disallowTools } from "../engine/allowlist.mjs";

let passed = 0;
const test = (name, body) => {
  try {
    body();
    passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
};

const NAMES = ["mcp__zcode_documents__read_document", "mcp__zcode_browser__browser_open"];
/** 1.6.1 加的浏览器工具：和别的浏览器工具登记在同一个清单里。 */
const DOCUMENT_PDF = "mcp__zcode_browser__document_pdf";

test("空配置：清单落在 permission.allowedTools 里，顶层没有 allowedTools", () => {
  const config = {};
  allowTools(config, NAMES);
  assert.deepEqual(config, { permission: { allowedTools: NAMES } });
});

test("配置里别的内容和 permission 里的别的项原样保留", () => {
  const config = { keep: true, mcp: { servers: { a: 1 } }, permission: { mode: "build", allowedTools: ["Read"] } };
  allowTools(config, NAMES);
  assert.equal(config.keep, true);
  assert.deepEqual(config.mcp, { servers: { a: 1 } });
  assert.equal(config.permission.mode, "build");
  assert.deepEqual(config.permission.allowedTools, ["Read", ...NAMES]);
});

test("已有的清单是并进去，不是盖掉；重复的只留一个", () => {
  const config = { permission: { allowedTools: ["Read", NAMES[0]] } };
  allowTools(config, NAMES);
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[0], NAMES[1]]);
});

test("旧版本留在顶层的 allowedTools 删掉（上游从来不读它，里面只可能是我们自己写进去的名字）", () => {
  const config = { allowedTools: ["mcp__zcode_browser__browser_open", "Read"], permission: { mode: "plan" } };
  allowTools(config, [NAMES[0]]);
  assert.equal(config.allowedTools, undefined);
  assert.deepEqual(config.permission, { mode: "plan", allowedTools: [NAMES[0]] });
});

test("清单里不是字符串的条目丢掉；permission 不是对象时当成空的", () => {
  const config = { permission: { allowedTools: ["Read", 42, null] } };
  allowTools(config, NAMES);
  assert.deepEqual(config.permission.allowedTools, ["Read", ...NAMES]);
  const broken = { permission: ["not", "an", "object"] };
  allowTools(broken, NAMES);
  assert.deepEqual(broken.permission, { allowedTools: NAMES });
});

test("同一个配置先后登记两个服务：两边的工具都在", () => {
  const config = {};
  allowTools(config, [NAMES[0]]);
  allowTools(config, [NAMES[1]]);
  assert.deepEqual(config.permission.allowedTools, NAMES);
});

test("拿掉：只去掉点名的那个，其余留着；顶层那份一样删掉", () => {
  const config = { allowedTools: ["Read"], permission: { mode: "yolo", allowedTools: ["Read", NAMES[0], NAMES[1]] } };
  disallowTools(config, [NAMES[0]]);
  assert.equal(config.permission.mode, "yolo");
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[1]]);
  assert.equal(config.allowedTools, undefined);
});

test("拿掉一个不在清单里的名字：什么都不变", () => {
  const config = { permission: { allowedTools: ["Read"] } };
  disallowTools(config, [NAMES[0]]);
  assert.deepEqual(config, { permission: { allowedTools: ["Read"] } });
});

test("登记再拿掉（旧版本给 git 工具免确认、现在要收回的情形）：两次之后清单里没有它", () => {
  const config = {};
  allowTools(config, ["mcp__zcode_git__git_status", "mcp__zcode_git__git_push"]);
  disallowTools(config, ["mcp__zcode_git__git_push"]);
  assert.deepEqual(config.permission.allowedTools, ["mcp__zcode_git__git_status"]);
});

test("document_pdf 并进已有清单、再拿掉：别的浏览器工具和文档工具都不受影响（1.6.1）", () => {
  const config = { permission: { allowedTools: ["Read", NAMES[1]] } };
  allowTools(config, [DOCUMENT_PDF]);
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[1], DOCUMENT_PDF]);
  // 重复登记只留一个。
  allowTools(config, [DOCUMENT_PDF]);
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[1], DOCUMENT_PDF]);
  // 拿掉时只去掉它自己。
  disallowTools(config, [DOCUMENT_PDF]);
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[1]]);
  // 浏览器工具和文档服务的名字同时在清单里时，拿掉 document_pdf 也不会碰它们。
  allowTools(config, [NAMES[0], DOCUMENT_PDF]);
  disallowTools(config, [DOCUMENT_PDF]);
  assert.deepEqual(config.permission.allowedTools, ["Read", NAMES[1], NAMES[0]]);
});

console.log(`ok：${passed} 组检查全部通过`);
