#!/usr/bin/env node
// 验证 ZCode 配置的读写（engine/zcode-config.mjs）和四个登记模块在「配置读不出来」时的行为：
//   1. 文件不存在 → missing（第一次启动，可以写）；正常文件 → ok，读到的和文件里一致；
//   2. 坏 JSON / 空文件 / 顶层是数组（或 null、字符串、数字）/ 路径上是个目录 → broken，config 为 null，
//      原因不带文件内容，原文件字节一个都不变；
//   3. 浏览器、Python、文档、无线调试四个登记模块：配置坏掉时不登记、不改文件、日志里有路径/原因/「原文件没有动」；
//      配置正常时登记的内容、免确认清单、保留的其它字段和改动前一致（这里把关心的那一条钉死）。
//
//   source tools/env.sh && node tools/test-zcode-config.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../engine/zcode-config.mjs";
import {
  MCP_SERVER_NAME as BROWSER_SERVER_NAME,
  MCP_SERVER_TIMEOUT_MS as BROWSER_TIMEOUT_MS,
  browserToolNames,
  startBrowserBridge,
} from "../engine/browser-bridge.mjs";
import { MCP_SERVER_NAME as PYTHON_SERVER_NAME, MCP_SERVER_TIMEOUT_MS as PYTHON_TIMEOUT_MS, startPythonBridge } from "../engine/python-bridge.mjs";
import { DOCUMENTS_SERVER_NAME, registerDocumentsServer } from "../engine/documents/register.mjs";
import { ADBW_SERVER_NAME, registerAdbwServer } from "../engine/adbwifi/register.mjs";

const engineDir = join(import.meta.dirname, "..", "engine");
const root = mkdtempSync(join(tmpdir(), "zcode-config-"));

/** 一个新的 home；给了 content 就写到 ~/.zcode/cli/config.json（字符串/字节原样写，用来造坏文件）。 */
function makeHome(name, content) {
  const home = join(root, name);
  mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
  if (content !== undefined) writeFileSync(zcodeConfigPath(home), content);
  return home;
}

function bytes(home) {
  return readFileSync(zcodeConfigPath(home));
}

/** 收集日志（登记模块的 log 参数）。 */
function collector() {
  const lines = [];
  return { lines, log: (message) => lines.push(String(message)) };
}

const tests = [];
const test = (name, body) => tests.push({ name, body });

test("文件不存在：missing，config 是 {}，可以写（第一次启动）", () => {
  const home = makeHome("missing");
  assert.equal(existsSync(zcodeConfigPath(home)), false);
  assert.deepEqual(readZcodeConfig(home), { config: {}, state: "missing" });

  const config = { mcp: { servers: { existing: { enabled: false } } }, permission: { allowedTools: ["Read"] } };
  writeZcodeConfig(home, config);
  // 内容和格式沿用原来四个模块的写法（两格缩进、没有结尾换行）。
  assert.equal(readFileSync(zcodeConfigPath(home), "utf8"), JSON.stringify(config, null, 2));
  // 写完再读：已经是 ok，而且读到的就是写进去的那一份。
  assert.deepEqual(readZcodeConfig(home), { config, state: "ok" });
});

test("正常文件：ok，读到的内容和文件里一致（包括嵌套的令牌、别的 MCP、技能开关）", () => {
  const expected = {
    auth: { token: "user-token-123", refresh: "r" },
    providers: [{ id: "p1", model: "m" }],
    mcp: { servers: { existing: { command: "node", enabled: false } } },
    permission: { mode: "build", allowedTools: ["Read"] },
    skills: { "python-run": true },
  };
  const home = makeHome("ok", JSON.stringify(expected, null, 2));
  const read = readZcodeConfig(home);
  assert.equal(read.state, "ok");
  assert.equal(read.reason, undefined);
  assert.deepEqual(read.config, expected);
  assert.deepEqual(JSON.parse(readFileSync(zcodeConfigPath(home), "utf8")), read.config);
});

test("坏 JSON（被读成一半）：broken，原因不带文件内容，原文件字节不变", () => {
  const home = makeHome("broken-json");
  const file = zcodeConfigPath(home);
  writeFileSync(file, '{"auth":{"token":"sk-do-not-log-this"},"mcp":{"servers":{');
  const before = bytes(home);
  const read = readZcodeConfig(home);
  assert.equal(read.state, "broken");
  assert.equal(read.config, null);
  assert.equal(typeof read.reason, "string");
  // V8 的 JSON 解析错误会把它读到的开头一段抄进消息里，这里确认我们没有把它带出来。
  assert.ok(!read.reason.includes("sk-do-not-log-this"), `原因里不能带文件内容：${read.reason}`);
  assert.ok(bytes(home).equals(before), "坏文件一个字节都不能动");
});

test("空文件（含只有空白）：没有数据，和不存在一样——missing，照常可以登记", () => {
  // 以前登记模块对空文件就是当空配置、照常登记的；不许把它拦成「坏了」——没有数据可丢，工具得照常能用。
  for (const [name, content] of [["empty", ""], ["blank", " \n\t\n"]]) {
    const home = makeHome(`empty-${name}`);
    writeFileSync(zcodeConfigPath(home), content);
    assert.deepEqual(readZcodeConfig(home), { config: {}, state: "missing" }, name);
    const registered = registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
    assert.ok(registered, `${name}：文档服务要照常登记`);
    assert.equal(readZcodeConfig(home).state, "ok", name);
  }
});

test("顶层不是普通对象（数组、字符串、null、数字）：broken，原文件字节不变", () => {
  for (const [name, content] of [["array", "[1,2,3]"], ["string", '"hello"'], ["null", "null"], ["number", "42"]]) {
    const home = makeHome(`broken-top-${name}`);
    const file = zcodeConfigPath(home);
    writeFileSync(file, content);
    const before = bytes(home);
    const read = readZcodeConfig(home);
    assert.equal(read.state, "broken", name);
    assert.equal(read.config, null, name);
    assert.match(read.reason, /not a JSON object/, name);
    assert.ok(bytes(home).equals(before), `${name}：文件不能动`);
  }
});

test("读不出来（配置路径上是个目录）：broken，不写、不碰", () => {
  const home = makeHome("broken-dir");
  const file = zcodeConfigPath(home);
  mkdirSync(file);
  const read = readZcodeConfig(home);
  assert.equal(read.state, "broken");
  assert.equal(read.config, null);
  assert.match(read.reason, /cannot read the file/);
  assert.equal(statSync(file).isDirectory(), true);
});

test("结构不对（mcp.servers 是真值、又不是对象）：broken，登记不抛错、文件字节不变", () => {
  const cases = [
    ["string", JSON.stringify({ auth: { token: "keep-me" }, mcp: { servers: "oops" } }), /mcp\.servers is a string/],
    ["array", JSON.stringify({ auth: { token: "keep-me" }, mcp: { servers: ["a", "b"] } }), /mcp\.servers is an array/],
    ["number", JSON.stringify({ mcp: { servers: 7 } }), /mcp\.servers is a number/],
    ["true", JSON.stringify({ mcp: { servers: true } }), /mcp\.servers is a boolean/],
  ];
  for (const [name, content, reason] of cases) {
    const home = makeHome(`broken-shape-${name}`);
    writeFileSync(zcodeConfigPath(home), content);
    const before = bytes(home);
    const read = readZcodeConfig(home);
    assert.equal(read.state, "broken", name);
    assert.equal(read.config, null, name);
    assert.match(read.reason, reason, name);
    // 以前这种配置会让登记当场抛 TypeError（浏览器、Python 两条桥是在监听回调里抛，引擎进程整个被带走）；
    // 现在各模块都是不登记、不写、不抛。这里拿同步的文档登记来验。
    const logs = collector();
    assert.doesNotThrow(() => registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: logs.log }), name);
    assert.equal(registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: logs.log }), undefined, name);
    assert.equal(logs.lines.some((line) => line.includes("cannot read the ZCode config")), true, `${name}：日志里要说明原因`);
    assert.ok(!logs.lines.join("\n").includes("keep-me"), `${name}：日志里不能带配置内容`);
    assert.ok(bytes(home).equals(before), `${name}：文件不能动`);
  }
});

test("以前能用的形状现在照常用（不许因为多了一道检查就不让登记）", () => {
  // 这些形状登记模块本来就容错（allowlist.mjs 的 object()/strings()，各模块的 `|| {}` 和 typeof 判断），以前都照常登记。
  const cases = [
    ["permission 不是对象", { auth: { token: "t" }, permission: 7 }],
    ["permission 是 null", { auth: { token: "t" }, permission: null }],
    ["allowedTools 不是数组", { auth: { token: "t" }, permission: { allowedTools: "mcp__x__y" } }],
    ["mcp 不是对象", { auth: { token: "t" }, mcp: "oops" }],
    ["servers 是 null", { auth: { token: "t" }, mcp: { servers: null } }],
    ["servers 是空串", { auth: { token: "t" }, mcp: { servers: "" } }],
    ["servers 是 false", { auth: { token: "t" }, mcp: { servers: false } }],
  ];
  cases.forEach(([name, config], index) => {
    const home = makeHome(`tolerant-${index}`, JSON.stringify(config));
    const read = readZcodeConfig(home);
    assert.equal(read.state, "ok", `${name}：应当照常可读`);
    const registered = registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
    assert.ok(registered, `${name}：文档服务要照常登记`);
    const after = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
    assert.ok(after.mcp.servers[DOCUMENTS_SERVER_NAME], `${name}：登记的那一条要写进文件`);
    assert.equal(after.auth.token, "t", `${name}：别的内容原样保留`);
  });
});

test("结构正常（有 mcp.servers、permission.allowedTools）：ok", () => {
  const home = makeHome("shape-ok");
  writeFileSync(zcodeConfigPath(home), JSON.stringify({ mcp: { servers: {} }, permission: { allowedTools: [] } }));
  const read = readZcodeConfig(home);
  assert.equal(read.state, "ok");
  assert.deepEqual(Object.keys(read.config).sort(), ["mcp", "permission"]);
});

test("写失败：先写 .tmp 再 rename，原文件保持原状", () => {
  const home = makeHome("write-fail", JSON.stringify({ keep: true }, null, 2));
  const file = zcodeConfigPath(home);
  const before = bytes(home);
  // 让「写临时文件」这一步失败（路径上是个目录）。
  mkdirSync(`${file}.tmp`);
  assert.throws(() => writeZcodeConfig(home, { replaced: true }));
  assert.ok(bytes(home).equals(before), "写失败时原文件不能动");
});

test("浏览器：配置坏了不登记、不写文件，日志里有路径、原因和「原文件没有动」", async () => {
  const home = makeHome("browser-broken");
  const file = zcodeConfigPath(home);
  writeFileSync(file, '{"auth":{"token":"sk-browser-secret"},"mcp":');
  const before = bytes(home);
  const { lines, log } = collector();
  const bridge = await startBrowserBridge({ home, nodeBin: process.execPath, engineDir, enabled: true, log });
  try {
    assert.ok(bytes(home).equals(before), "配置坏掉时浏览器登记不能写文件");
    const line = lines.find((message) => message.includes(file));
    assert.ok(line, `日志里要有文件路径：\n${lines.join("\n")}`);
    assert.match(line, /not valid JSON/);
    assert.match(line, /left untouched/);
    assert.ok(!lines.join("\n").includes("sk-browser-secret"), "日志里不能带文件内容");
  } finally {
    bridge.close();
  }
});

test("浏览器：配置正常时登记的内容和改动前一致（只改自己那一条，别的原样保留）", async () => {
  const home = makeHome("browser-ok");
  const before = {
    auth: { token: "keep-me" },
    mcp: { servers: { other: { command: "node", args: ["x"] } } },
    permission: { mode: "build", allowedTools: ["Read"] },
  };
  writeFileSync(zcodeConfigPath(home), JSON.stringify(before, null, 2));
  const { log } = collector();
  const bridge = await startBrowserBridge({ home, nodeBin: process.execPath, engineDir, enabled: true, log });
  try {
    const config = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
    assert.deepEqual(config.mcp.servers[BROWSER_SERVER_NAME], {
      command: process.execPath,
      args: [join(engineDir, "browser-mcp.mjs")],
      env: { ZCODE_BROWSER_BRIDGE_PORT: String(bridge.port), ZCODE_BROWSER_BRIDGE_TOKEN: bridge.token },
      enabled: true,
      timeoutMs: BROWSER_TIMEOUT_MS,
    });
    assert.deepEqual(config.mcp.servers.other, before.mcp.servers.other, "别的服务器原样保留");
    assert.deepEqual(config.auth, before.auth, "用户的令牌不能被冲掉");
    assert.deepEqual(config.permission, { mode: "build", allowedTools: ["Read", ...browserToolNames()] });
    assert.equal(config.allowedTools, undefined, "清单不能写在顶层");
    assert.deepEqual(Object.keys(config).sort(), ["auth", "mcp", "permission"]);
  } finally {
    bridge.close();
  }
});

test("Python：配置坏了不登记、不写文件，日志里有原因", async () => {
  const home = makeHome("python-broken");
  const file = zcodeConfigPath(home);
  writeFileSync(file, '{"mcp":{"servers":{"keep":{"enabled":true}}'); // 少一个右括号
  const before = bytes(home);
  const { lines, log } = collector();
  const bridge = await startPythonBridge({ home, nodeBin: process.execPath, engineDir, log });
  try {
    assert.ok(bytes(home).equals(before), "配置坏掉时 Python 登记不能写文件");
    const line = lines.find((message) => message.includes(file));
    assert.ok(line, `日志里要有文件路径：\n${lines.join("\n")}`);
    assert.match(line, /not valid JSON/);
    assert.match(line, /left untouched/);
  } finally {
    bridge.close();
  }
});

test("Python：配置正常时登记的内容和改动前一致（python_run 不进免确认清单）", async () => {
  const home = makeHome("python-ok");
  const before = { permission: { allowedTools: ["Read"] }, keep: { deep: [1, 2] } };
  writeFileSync(zcodeConfigPath(home), JSON.stringify(before, null, 2));
  const { log } = collector();
  const bridge = await startPythonBridge({ home, nodeBin: process.execPath, engineDir, log });
  try {
    const config = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
    assert.deepEqual(config.mcp.servers[PYTHON_SERVER_NAME], {
      command: process.execPath,
      args: [join(engineDir, "python-mcp.mjs")],
      env: { ZCODE_PYTHON_BRIDGE_PORT: String(bridge.port), ZCODE_PYTHON_BRIDGE_TOKEN: bridge.mcpToken },
      enabled: true,
      timeoutMs: PYTHON_TIMEOUT_MS,
    });
    assert.equal(bridge.mcpToken !== bridge.uiToken && bridge.mcpToken !== bridge.debugMcpToken, true, "普通 python MCP 只能用专属 mcpToken");
    assert.equal(JSON.stringify(config).includes(bridge.debugMcpToken), false, "zcode 配置里绝不能出现调试 MCP 令牌");
    assert.equal(JSON.stringify(config).includes(bridge.debugWorkerToken), false, "zcode 配置里绝不能出现调试 worker 令牌");
    // python_run 执行任意代码，必须每次走 ZCode 自己的审批：登记不能顺手把它加进清单。
    assert.deepEqual(config.permission, before.permission);
    assert.deepEqual(config.keep, before.keep);
  } finally {
    bridge.close();
  }
});

test("文档：配置坏了不登记、不写文件（顶层是数组也不例外），日志里有原因", () => {
  const home = makeHome("documents-broken");
  const file = zcodeConfigPath(home);
  // 旧写法把顶层数组也当成空配置，会把用户配置覆盖掉；这里钉住它现在属于 broken。
  writeFileSync(file, '[{"token":"sk-documents-secret"}]');
  const before = bytes(home);
  const { lines, log } = collector();
  assert.equal(registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log }), undefined);
  assert.ok(bytes(home).equals(before), "配置坏掉时文档登记不能写文件");
  const line = lines.find((message) => message.includes(file));
  assert.ok(line, `日志里要有文件路径：\n${lines.join("\n")}`);
  assert.match(line, /an array/);
  assert.match(line, /left untouched/);
  assert.ok(!lines.join("\n").includes("sk-documents-secret"), "日志里不能带文件内容");
});

test("文档：配置正常时登记的内容和改动前一致（并进已有清单，不冲掉浏览器工具）", () => {
  const home = makeHome("documents-ok");
  const before = {
    mcp: { servers: { zcode_browser: { enabled: true } } },
    permission: { allowedTools: ["mcp__zcode_browser__browser_open", "mcp__zcode_browser__document_pdf"] },
  };
  writeFileSync(zcodeConfigPath(home), JSON.stringify(before, null, 2));
  const { log } = collector();
  registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log });
  const config = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
  assert.deepEqual(config.mcp.servers[DOCUMENTS_SERVER_NAME], {
    command: process.execPath,
    args: [join(engineDir, "documents", "server.mjs")],
    enabled: true,
    timeoutMs: 120_000,
  });
  assert.deepEqual(config.mcp.servers.zcode_browser, before.mcp.servers.zcode_browser);
  assert.deepEqual(config.permission.allowedTools, [
    "mcp__zcode_browser__browser_open",
    "mcp__zcode_browser__document_pdf",
    "mcp__zcode_documents__read_document",
    "mcp__zcode_documents__docx_lint",
    "mcp__zcode_documents__xlsx_lint",
    "mcp__zcode_documents__pptx_lint",
    "mcp__zcode_documents__xlsx_calc",   // 1.6.8：只算不写的那个免确认；写回版 xlsx_calc_write 要用户确认
    "mcp__zcode_documents__present_file", // 1.7.8：只校验当前工作区内的文件，不写文件
    "mcp__zcode_documents__document_review", // 只读审阅批注/修订
    "mcp__zcode_documents__document_diff", // 只读语义 diff
  ]);
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__xlsx_calc_write"), "写回版不该免确认");
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__document_edit"), "审阅写工具每次都要确认");
  assert.equal(config.allowedTools, undefined);
});

test("无线调试：配置坏了不登记、不写文件，日志里有原因", () => {
  const home = makeHome("adbw-broken");
  const file = zcodeConfigPath(home);
  // 坏样本用「读了一半的 JSON」：空文件现在不算坏（没有数据），它照样能登记。
  writeFileSync(file, '{"auth":{"token":"sk-adbw-secret"},"mcp":');
  const before = bytes(home);
  const { lines, log } = collector();
  assert.equal(registerAdbwServer({ home, url: "http://127.0.0.1:43123/mcp", token: "t0ken", log }), undefined);
  assert.ok(bytes(home).equals(before), "配置坏掉时无线调试登记不能写文件");
  const line = lines.find((message) => message.includes(file));
  assert.ok(line, `日志里要有文件路径：\n${lines.join("\n")}`);
  assert.match(line, /not valid JSON/);
  assert.match(line, /left untouched/);
  assert.ok(!lines.join("\n").includes("sk-adbw-secret"), "日志里不能带配置内容");
});

test("无线调试：空文件照常登记（没有数据，不算坏）", () => {
  const home = makeHome("adbw-empty");
  writeFileSync(zcodeConfigPath(home), "");
  const registered = registerAdbwServer({ home, url: "http://127.0.0.1:43123/mcp", token: "t0ken", log: () => {} });
  assert.ok(registered, "空文件要照常登记");
  assert.equal(JSON.parse(readFileSync(zcodeConfigPath(home), "utf8")).mcp.servers.zcode_adbw.enabled, true);
});

test("无线调试：配置正常时登记的内容和改动前一致（http 服务、旧登记换掉、不进免确认清单）", () => {
  const home = makeHome("adbw-ok");
  const before = {
    keep: true,
    mcp: {
      servers: {
        zcode_documents: { enabled: true },
        zcode_adbw: { command: "node", args: ["/engine/adbwifi/server.mjs"], enabled: true },
      },
    },
    permission: {
      mode: "build",
      allowedTools: ["Read", "mcp__zcode_adbw__adbw_shell", "mcp__zcode_adbw__adbw_pair"],
    },
  };
  writeFileSync(zcodeConfigPath(home), JSON.stringify(before, null, 2));
  const { log } = collector();
  const registered = registerAdbwServer({ home, url: "http://127.0.0.1:43123/mcp", token: "t0ken", log });
  assert.deepEqual(registered, {
    type: "http",
    url: "http://127.0.0.1:43123/mcp",
    headers: { Authorization: "Bearer t0ken" },
    enabled: true,
    timeoutMs: 360_000,
  });
  const config = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
  assert.deepEqual(config.mcp.servers[ADBW_SERVER_NAME], registered);
  assert.deepEqual(config.mcp.servers.zcode_documents, { enabled: true });
  assert.deepEqual(config.permission, { mode: "build", allowedTools: ["Read"] }, "六个工具和退役的三个都必须每次走权限确认");
  assert.equal(config.keep, true);
  assert.equal(config.allowedTools, undefined);
});

let passed = 0;
for (const { name, body } of tests) {
  try {
    let timer;
    await Promise.race([
      body(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("这一组 15 秒没有跑完（卡住了？）")), 15_000);
      }),
    ]).finally(() => clearTimeout(timer));
    passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    rmSync(root, { recursive: true, force: true });
    process.exit(1);
  }
}
rmSync(root, { recursive: true, force: true });
console.log(`ok：${passed} 组检查全部通过`);
process.exit(0);
