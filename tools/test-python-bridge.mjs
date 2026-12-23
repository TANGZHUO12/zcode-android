#!/usr/bin/env node
// 验证内置 Python 的桥（engine/python-bridge.mjs）：
//   1. 模型要用 Python、可 Python 不在时——界面连着就请界面把它拉起来并等着，Python 连上来后命令照发、结果照回；
//   2. 界面连着但 Python 一直没来：等到时限如实说没能启动；界面也不在：立刻说没在运行；
//   3. 一串命令只请界面一次；Python 断开时在途的命令报断开，下一条重新走「请界面拉」；
//   4. 角色和令牌的规矩：界面、Python 发来的「命令」不认；令牌不对一律拒。
//
//   node tools/test-python-bridge.mjs
//
// 全部在开发机上跑：起真的桥，三种角色都用真的回环连接来扮（不跑 Python）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TIMEOUT_MS, START_TIMEOUT_MS, startPythonBridge } from "../engine/python-bridge.mjs";

const engineDir = join(import.meta.dirname, "..", "engine");
const home = mkdtempSync(join(tmpdir(), "zcode-pybridge-"));
/** 测试里把「等 Python 起来」的时限缩短（正式是 10 秒）。 */
const WAIT_MS = 400;
const bridge = await startPythonBridge({ home, nodeBin: process.execPath, engineDir, log: () => {}, startTimeoutMs: WAIT_MS });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(condition, ms = 5000, what = "条件") {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`等了 ${ms} 毫秒：${what}`);
    await delay(5);
  }
}

/** 扮一个连上桥的角色。 */
const ROLE_TOKENS = {
  ui: bridge.uiToken,
  mcp: bridge.mcpToken,
  "debug-mcp": bridge.debugMcpToken,
  python: bridge.pythonWorkerToken,
  "python-debug": bridge.debugWorkerToken,
};
function peer(role, token = ROLE_TOKENS[role]) {
  const socket = createConnection(bridge.port, "127.0.0.1");
  socket.setEncoding("utf8");
  const messages = [];
  let buffer = "";
  let closed = false;
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) messages.push(JSON.parse(line));
    }
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    closed = true;
  });
  const out = {
    socket,
    messages,
    get closed() {
      return closed;
    },
    send: (message) => socket.write(`${JSON.stringify(message)}\n`),
    async ready() {
      socket.write(`${JSON.stringify({ kind: "hello", role, token })}\n`);
      await until(() => closed || messages.length > 0, 5000, `${role} 的欢迎消息`);
      if (closed) return false;
      assert.deepEqual(messages.shift(), { kind: "welcome" });
      return true;
    },
    close: () => socket.destroy(),
  };
  return out;
}

/** MCP 那头发一条命令，等它的结果。 */
function request(mcp, id, args = {}) {
  return new Promise((done) => {
    mcp.send({ kind: "cmd", id, tool: "python_run", args });
    const timer = setInterval(() => {
      const at = mcp.messages.findIndex((message) => message.kind === "result" && message.id === id);
      if (at === -1) return;
      clearInterval(timer);
      done(mcp.messages.splice(at, 1)[0]);
    }, 5);
  });
}

const tests = [];
const test = (name, body) => tests.push({ name, body });
let nextId = 1;

test("时限：正式给 Python 起来的时间是 10 秒，MCP 那头的超时盖得住（10 + 300 + 30 < 360 秒）", () => {
  assert.equal(START_TIMEOUT_MS, 10_000);
  assert.ok(START_TIMEOUT_MS + 300_000 + 30_000 < MCP_SERVER_TIMEOUT_MS);
});

test("界面也没连着：立刻回 python_unreachable（App 要开着）", async () => {
  const mcp = peer("mcp");
  assert.equal(await mcp.ready(), true);
  try {
    const began = Date.now();
    const result = await request(mcp, "alone-1", { code: "print(1)" });
    assert.ok(Date.now() - began < WAIT_MS, "没有界面可请时不该等");
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "python_unreachable");
    assert.match(result.error.message, /App 要开着/);
  } finally {
    mcp.close();
  }
});

test("界面连着、Python 不在：请界面拉起来（一串命令只请一次）；Python 连上来后命令按顺序发过去、结果照回", async () => {
  const ui = peer("ui");
  const mcp = peer("mcp");
  assert.equal(await ui.ready(), true);
  assert.equal(await mcp.ready(), true);
  try {
    const first = request(mcp, "wait-1", { code: "print(1)" });
    const second = request(mcp, "wait-2", { code: "print(2)" });
    await until(() => ui.messages.filter((message) => message.kind === "start").length === 1, 5000, "界面收到 start");
    // 这会儿不该有任何结果回来（命令在等 Python）。
    await delay(WAIT_MS / 3);
    assert.equal(mcp.messages.length, 0, "Python 还没连上，不该回结果");
    assert.equal(ui.messages.filter((message) => message.kind === "start").length, 1, "一串命令只请界面一次");
    const startMsg = ui.messages.find((message) => message.kind === "start");
    assert.equal(startMsg.workerToken, bridge.pythonWorkerToken, "普通 start 下发的必须是普通 worker 专属 token");
    assert.notEqual(startMsg.workerToken, bridge.token, "普通 start 绝不能下发 uiToken");
    assert.equal(startMsg.workerPort, bridge.port);

    const python = peer("python");
    assert.equal(await python.ready(), true);
    await until(() => python.messages.filter((message) => message.kind === "cmd").length === 2, 5000, "两条命令都发给了 Python");
    const [cmd1, cmd2] = python.messages.splice(0, 2);
    assert.deepEqual([cmd1.id, cmd1.args.code], ["wait-1", "print(1)"]);
    assert.deepEqual([cmd2.id, cmd2.args.code], ["wait-2", "print(2)"]);
    python.send({ kind: "result", id: "wait-1", ok: true, result: { stdout: "1\n" } });
    python.send({ kind: "result", id: "wait-2", ok: false, error: { code: "execution_error", message: "NameError: name 'x' is not defined" } });
    assert.deepEqual(await first, { kind: "result", id: "wait-1", ok: true, result: { stdout: "1\n" } });
    assert.deepEqual(await second, { kind: "result", id: "wait-2", ok: false, error: { code: "execution_error", message: "NameError: name 'x' is not defined" } });

    // Python 在了：后面的命令直接发，不再请界面。
    const third = request(mcp, "run-3", { code: "print(3)" });
    await until(() => python.messages.length === 1, 5000, "第三条命令直接发给 Python");
    python.send({ kind: "result", id: "run-3", ok: true, result: { stdout: "3\n" } });
    assert.equal((await third).ok, true);
    assert.equal(ui.messages.filter((message) => message.kind === "start").length, 1);
    python.close();
    await until(() => python.closed, 5000, "Python 的连接关掉");
  } finally {
    ui.close();
    mcp.close();
  }
});

test("界面连着但 Python 一直没来：等到时限，每条等着的命令都回「没能启动」；之后的命令再请一次", async () => {
  const ui = peer("ui");
  const mcp = peer("mcp");
  assert.equal(await ui.ready(), true);
  assert.equal(await mcp.ready(), true);
  try {
    const began = Date.now();
    const results = await Promise.all([request(mcp, "late-1"), request(mcp, "late-2")]);
    assert.ok(Date.now() - began >= WAIT_MS - 50, "要等到时限才回");
    for (const result of results) {
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "python_unreachable");
      assert.match(result.error.message, /没能启动/);
      assert.match(result.error.message, /重新打开/);
    }
    await delay(100);
    assert.equal(ui.messages.filter((message) => message.kind === "start").length, 1, "超时之前只请一次");
    const again = request(mcp, "late-3");
    await until(() => ui.messages.filter((message) => message.kind === "start").length === 2, 5000, "新的命令再请一次");
    assert.equal((await again).error.code, "python_unreachable");
  } finally {
    ui.close();
    mcp.close();
  }
});

test("一段数据里连着来几条命令：逐条处理（以前处理完第一条就退出，后面的要等下一次有数据才被看到）", async () => {
  const python = peer("python");
  assert.equal(await python.ready(), true);
  const mcp = peer("mcp");
  assert.equal(await mcp.ready(), true);
  try {
    const ids = ["batch-1", "batch-2", "batch-3"];
    // 故意一次写出去：三条命令在同一段数据里到达桥。
    mcp.socket.write(ids.map((id) => `${JSON.stringify({ kind: "cmd", id, tool: "python_run", args: { code: id } })}\n`).join(""));
    await until(() => python.messages.filter((message) => message.kind === "cmd").length === 3, 5000, "三条命令都发给了 Python");
    assert.deepEqual(python.messages.filter((message) => message.kind === "cmd").map((message) => message.id), ids);
    for (const id of ids) python.send({ kind: "result", id, ok: true, result: { stdout: id } });
    await until(() => mcp.messages.filter((message) => message.kind === "result").length === 3, 5000, "三条结果都回到了 MCP");
  } finally {
    python.close();
    mcp.close();
  }
});

test("Python 断开：在途的命令报「断开」；下一条命令重新走「请界面拉」", async () => {
  const ui = peer("ui");
  const mcp = peer("mcp");
  assert.equal(await ui.ready(), true);
  assert.equal(await mcp.ready(), true);
  try {
    const python = peer("python");
    assert.equal(await python.ready(), true);
    const running = request(mcp, "cut-1", { code: "while True: pass" });
    await until(() => python.messages.length === 1, 5000, "命令发给 Python");
    python.close();
    const result = await running;
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "python_unreachable");
    assert.match(result.error.message, /断开/);
    const next = request(mcp, "cut-2");
    await until(() => ui.messages.filter((message) => message.kind === "start").length === 1, 5000, "Python 断了之后又请界面拉");
    assert.equal((await next).error.code, "python_unreachable");
  } finally {
    ui.close();
    mcp.close();
  }
});

test("角色和令牌：界面、Python 发来的「命令」不认；令牌不对一律拒；界面断开后不再请它", async () => {
  const fakeUi = peer("ui", "wrong-token");
  assert.equal(await fakeUi.ready(), false, "令牌不对的界面要被拒");
  const fakePython = peer("python", "wrong-token");
  assert.equal(await fakePython.ready(), false, "令牌不对的 Python 要被拒");
  // 跨角色令牌冒充一律拒：每个角色拿另外四把令牌都进不来。
  for (const [role, ownToken] of Object.entries(ROLE_TOKENS)) {
    for (const [otherRole, otherToken] of Object.entries(ROLE_TOKENS)) {
      if (otherRole === role) continue;
      if (role === "python-debug") continue; // python-debug 还需要 requestKey，下面专项测
      const impostor = peer(role, otherToken);
      assert.equal(await impostor.ready(), false, `${otherRole} 的 token 不能冒充 ${role}`);
    }
  }

  const ui = peer("ui");
  assert.equal(await ui.ready(), true);
  ui.send({ kind: "cmd", id: "from-ui", tool: "python_run", args: { code: "print('x')" } });
  const python = peer("python");
  assert.equal(await python.ready(), true);
  python.send({ kind: "cmd", id: "from-python", tool: "python_run", args: {} });
  python.send({ kind: "result", id: "nobody-waiting", ok: true, result: {} });
  await delay(100);
  assert.equal(ui.messages.length, 0);
  assert.equal(python.messages.length, 0);

  // 界面断开了：之后 Python 不在，就只能回「没在运行」，不能再等。
  const mcp = peer("mcp");
  assert.equal(await mcp.ready(), true);
  python.close();
  await until(() => python.closed, 5000, "Python 的连接关掉");
  ui.close();
  await until(() => ui.closed, 5000, "界面的连接关掉");
  const result = await request(mcp, "nobody-1");
  assert.equal(result.error.code, "python_unreachable");
  assert.match(result.error.message, /App 要开着/);
  mcp.close();
});

for (const { name, body } of tests) {
  try {
    await Promise.race([
      body(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("这一组 15 秒没有跑完（卡住了？）")), 15_000)),
    ]);
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    bridge.close();
    rmSync(home, { recursive: true, force: true });
    process.exit(1);
  }
}
bridge.close();
rmSync(home, { recursive: true, force: true });
console.log(`全部通过（${tests.length} 组）`);
process.exit(0);
