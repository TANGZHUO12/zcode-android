#!/usr/bin/env node
// 控制协议（fd3）与 server 状态机纯单测（不 spawn 真实 OS 进程，注入 fake child 与 killImpl 精确记录 pgid 信号）：
// - 乱序 reply 配对、未知 id / 重复 id / 坏帧 / 超限行 / 非白名单事件 / EOF fail closed 杀组
// - getProperties 墙钟超时同步作废句柄并杀本次 pgid；旧 timer / 迟到 reply 绝不杀新 pgid
// - stderr “Debugger listening on ”完整行（跨 chunk 拼行）不变量
// - stop 合并 stopSeq、busy 绕过、启动中途 closeSync、迟到 factory、断点重放、禁用工具拒绝
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Duplex, PassThrough } from "node:stream";
import { mkdtempSync, writeFileSync, realpathSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsTargetSession } from "../engine/js/session.mjs";
import { createJsServer } from "../engine/js/server.mjs";
import { JS_TOOLS, JS_FORBIDDEN_TOOL_NAMES, JS_LIMITS } from "../engine/js/protocol.mjs";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zcode-js-proto-")));
const ws = join(scratch, "ws");
mkdirSync(ws, { recursive: true });
const scriptPath = join(ws, "main.js");
writeFileSync(scriptPath, "let x = 1;\n");

class FakeControl extends Duplex {
  constructor() {
    super();
    this.written = [];
    this.buf = "";
  }
  _read() {}
  _write(chunk, _enc, cb) {
    this.buf += chunk.toString("utf8");
    let i;
    while ((i = this.buf.indexOf("\n")) !== -1) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      this.written.push(line);
    }
    cb();
  }
  emitFromWorker(objOrText) {
    const s = typeof objOrText === "string" ? objOrText : `${JSON.stringify(objOrText)}\n`;
    this.push(Buffer.from(s, "utf8"));
  }
  lastWritten() {
    return this.written.length ? JSON.parse(this.written[this.written.length - 1]) : null;
  }
}

class FakeChild extends EventEmitter {
  constructor(pid = 950001) {
    super();
    this.pid = pid;
    this.exitCode = null;
    this.signalCode = null;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.control = new FakeControl();
    this.stdio = [null, this.stdout, this.stderr, this.control];
    this.killedSignals = [];
  }
  kill(sig = "SIGKILL") {
    this.killedSignals.push(sig);
    return true;
  }
}

function makeSessionWithFakeChild({ pgid = 950101, killLog = [] } = {}) {
  const kills = killLog;
  const child = new FakeChild(pgid);
  const s = new JsTargetSession({
    workspace: ws,
    target: scriptPath,
    engineDir: join(scratch, "unused-engine"),
    nodeBin: process.execPath,
    killImpl: (p, sig) => kills.push([p, sig]),
  });
  s.child = child;
  s.pgid = pgid;
  s.pid = pgid;
  s.control = child.control;
  s._attachChildStreams();
  allSessions.push(s);
  return { s, child, kills, fd3: child.control };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 生产中请求定时器按惯例 unref（不吊住 broker 退出）；单测用 ref'd keepAlive 保持事件循环直到收尾清理。
const keepAlive = setInterval(() => {}, 10_000);
const allSessions = [];
let passed = 0;
const _tests = [];
const test = (name, body) => _tests.push([name, body]);

test("乱序 reply：后发的请求先回、先发的后回，各自精确配对自己的 promise", async () => {
  const { s, fd3 } = makeSessionWithFakeChild({ pgid: 951001 });
  const p1 = s.request("ping", {}, { timeoutMs: 500 });
  const p2 = s.request("backtrace", {}, { timeoutMs: 500 });
  const lines = fd3.written.map((l) => JSON.parse(l));
  const id1 = lines[0].id;
  const id2 = lines[1].id;
  assert.notEqual(id1, id2);

  fd3.emitFromWorker({ v: 1, kind: "reply", id: id2, ok: true, result: { tag: "second" } });
  await sleep(10);
  fd3.emitFromWorker({ v: 1, kind: "reply", id: id1, ok: true, result: { tag: "first" } });

  assert.deepEqual(await p2, { tag: "second" });
  assert.deepEqual(await p1, { tag: "first" });
  assert.equal(s.faulted, false);
  await s.close();
});

test("未知 id、越界 id、重复 id reply 一律 fail closed 杀 pgid", async () => {
  for (const badReply of [
    { v: 1, kind: "reply", id: 999999, ok: true, result: {} },
    { v: 1, kind: "reply", id: -3, ok: true, result: {} },
    { v: 1, kind: "reply", id: "1", ok: true, result: {} },
  ]) {
    const kills = [];
    const { s, fd3 } = makeSessionWithFakeChild({ pgid: 951100 + kills.length, killLog: kills });
    // 固定 pgid 用于精确断言
    s.pgid = 951111;
    const p = s.request("ping");
    const id = fd3.lastWritten().id;
    fd3.emitFromWorker({ ...badReply, ...(Number.isSafeInteger(badReply.id) && badReply.id < 0 ? {} : {}) });
    await assert.rejects(p);
    assert(kills.some(([pg, sig]) => pg === 951111 && sig === "SIGKILL"), JSON.stringify(kills));
  }

  const killsDup = [];
  const { s: s2, fd3: fd3b } = makeSessionWithFakeChild({ pgid: 951222, killLog: killsDup });
  const pA = s2.request("ping");
  const reqId = fd3b.lastWritten().id;
  fd3b.emitFromWorker({ v: 1, kind: "reply", id: reqId, ok: true, result: { ok: 1 } });
  assert.deepEqual(await pA, { ok: 1 });
  assert.equal(killsDup.length, 0, "正常回复不杀组");
  // 同一 id 再回一次（已被消费）= 未知 id -> 杀组
  fd3b.emitFromWorker({ v: 1, kind: "reply", id: reqId, ok: true, result: { ok: 2 } });
  assert(killsDup.some(([pg, sig]) => pg === 951222 && sig === "SIGKILL"));
  assert.equal(s2.closeReason, "unknown_reply_id");
});

test("坏帧、超限行、未知 kind、非白名单事件均 fail closed SIGKILL 整组", async () => {
  const cases = [
    "this is not json\n",
    "null\n",
    "[1,2,3]\n",
    "\n",
    `${JSON.stringify({ v: 1, kind: "mystery" })}\n`,
    `${JSON.stringify({ v: 1, kind: "event", method: "Runtime.consoleAPICalled", params: {} })}\n`,
    `${JSON.stringify({ v: 1, kind: "event", method: "Debugger.listening", params: {} })}\n`,
    "x".repeat(JS_LIMITS.maxFd3LineBytes + 64) + "\n",
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const pgid = 952000 + i;
    const kills = [];
    const { s, fd3 } = makeSessionWithFakeChild({ pgid, killLog: kills });
    fd3.emitFromWorker(cases[i]);
    await sleep(5);
    assert(kills.some(([pg, sig]) => pg === pgid && sig === "SIGKILL"), `case ${i} 应杀 pgid ${pgid}，实际 ${JSON.stringify(kills)}`);
    assert.equal(s.faulted, true);
  }
});

test("EOF 杀组（end / close 事件）与正常退出后 EOF 不覆盖 closeReason", async () => {
  for (const mode of ["push-null", "emit-close"]) {
    const kills = [];
    const pgid = mode === "push-null" ? 953001 : 953002;
    const { s, fd3 } = makeSessionWithFakeChild({ pgid, killLog: kills });
    if (mode === "push-null") fd3.push(null); // readable 'end'
    else fd3.emit("close");                  // 'close'
    await sleep(120);
    assert(kills.some(([pg, sig]) => pg === pgid && sig === "SIGKILL"), `EOF(${mode}) 后应杀组：${JSON.stringify(kills)}`);
    assert.equal(s.closeReason, "fd3_eof");
  }

  // 已正常退出的会话 EOF：不杀 faulted，不覆盖正常退出
  const kills2 = [];
  const { s: s2, fd3: fd3b, child: child2 } = makeSessionWithFakeChild({ pgid: 953003, killLog: kills2 });
  child2.exitCode = 0;
  s2.exited = true;
  s2.exit = { code: 0, signal: null };
  s2.state = "exited";
  fd3b.end();
  await sleep(80);
  assert.equal(s2.faulted, false);
  assert.equal(s2.closeReason, "");
});

test("目标自然退出后迟到的控制帧一律忽略：不改写 closeReason、不置 faulted、不把 exited 改回 stopped", async () => {
  // 2026-12-25 复核发现：'exit' 可能早于管道排空到达，退出前写出的 reply 这时 pending 已清空，
  // 旧代码会按“未知 id”走 fail closed，把一次正常退出记成协议破坏。
  const kills = [];
  const { s, fd3, child } = makeSessionWithFakeChild({ pgid: 953004, killLog: kills });
  const resumed = s.resume("continue");
  child.exitCode = 0;
  child.emit("exit", 0, null);
  assert.equal((await resumed).exitedDuringResume, true);
  const killsAfterExit = kills.length;
  fd3.emitFromWorker({ v: 1, kind: "reply", id: 1, ok: true, result: { resumed: true } });
  fd3.emitFromWorker({ v: 1, kind: "event", method: "Debugger.paused", params: { reason: "other", pauseSeq: 1, frames: [] } });
  fd3.emitFromWorker({ v: 1, kind: "rss", rssKb: 1000, dumpable: 0 });
  await sleep(30);
  assert.equal(s.exited, true);
  assert.equal(s.state, "exited");
  assert.equal(s.faulted, false);
  assert.equal(s.closeReason, "");
  assert.equal(kills.length, killsAfterExit, "退出后迟到帧不应再触发杀组");
  // 反向约束：没退出的会话收到未知 id 仍必须 fail closed（上一条用例已钉），这里只确认本用例没有把会话提前置为 closed 以外的东西
  assert.equal(s.closeStarted, false);
});

test("stderr 完整行 “Debugger listening on ” 检测：半行不误杀、跨 chunk 拼成完整行即杀组", async () => {
  const kills = [];
  const { s, child } = makeSessionWithFakeChild({ pgid: 953010, killLog: kills });
  child.stderr.emit("data", Buffer.from("Debugger listening o"));
  await sleep(5);
  assert.equal(kills.length, 0, "未换行的半行 'Debugger listening o' 不能判为完整行");
  child.stderr.emit("data", Buffer.from("n ws://127.0.0.1:9333/abc"));
  await sleep(5);
  assert.equal(kills.length, 0, "完整 token 但还没换行仍等整行到达");
  child.stderr.emit("data", Buffer.from("\n"));
  await sleep(5);
  assert(kills.some(([pg, sig]) => pg === 953010 && sig === "SIGKILL"), "完整行出现后必须立即杀整组");
  assert.equal(s.closeReason, "stderr_debugger_listening");

  // 只含 "Debugger listening on"（末尾没有空格+URL）的行不杀
  const killsOk = [];
  const { s: sOk, child: cOk } = makeSessionWithFakeChild({ pgid: 953012, killLog: killsOk });
  cOk.stderr.emit("data", Buffer.from("Debugger listening on\nsome warning text\n"));
  await sleep(10);
  assert.equal(killsOk.length, 0);
  assert.equal(sOk.faulted, false);

  // 第二行包含完整标记 -> 杀
  cOk.stderr.emit("data", Buffer.from("Note: Debugger listening on ws://x\n"));
  await sleep(10);
  assert(killsOk.some(([pg]) => pg === 953012), "含完整标记的行一律按不变量处理");
});

test("RSS 上报与 RSS 看门狗：Worker 自报 RSS 超限杀组、dumpable 非 0 杀组", async () => {
  const kills = [];
  const { s, fd3 } = makeSessionWithFakeChild({ pgid: 953020, killLog: kills });
  s.maxRssKb = 500_000;
  fd3.emitFromWorker({ v: 1, kind: "rss", rssKb: 100_000, dumpable: 0 });
  await sleep(5);
  assert.equal(s.rssKb(), 100_000);
  assert.equal(kills.length, 0);
  fd3.emitFromWorker({ v: 1, kind: "rss", rssKb: 600_000, dumpable: 0 });
  await sleep(5);
  assert(kills.some(([pg, sig]) => pg === 953020 && sig === "SIGKILL"));
  assert.equal(s.closeReason, "rss_limit");

  const kills2 = [];
  const { fd3: fd3b } = makeSessionWithFakeChild({ pgid: 953021, killLog: kills2 });
  fd3b.emitFromWorker({ v: 1, kind: "rss", rssKb: 100_000, dumpable: 1 });
  await sleep(5);
  assert(kills2.some(([pg, sig]) => pg === 953021 && sig === "SIGKILL"));
});

test("getProperties 墙钟超时同步作废句柄并杀本次 pgid；旧超时/迟到 reply 绝不杀新 pgid", async () => {
  // 1) getProperties 超时：同步作废 ownedHandles、handleEpoch 递增，只杀 sOld 的 pgid
  const killsOld = [];
  const { s: sOld, fd3: fd3Old } = makeSessionWithFakeChild({ pgid: 954001, killLog: killsOld });
  sOld.ownedHandles.add("h1");
  const epochBefore = sOld.handleEpoch;
  const reqPromise = sOld.request("properties", { handle: "h1", maxProperties: 16 }, { getPropertiesGuard: true, timeoutMs: 60 });
  await assert.rejects(reqPromise, /getProperties|墙钟/);
  assert.equal(sOld.ownedHandles.size, 0, "句柄同步作废");
  assert(sOld.handleEpoch > epochBefore);
  assert(killsOld.some(([pg, sig]) => pg === 954001 && sig === "SIGKILL"), "必须杀旧会话自己的 pgid");

  // 2) 非 getProperties 请求超时后迟到的已知 id reply 被忽略，不误判 unknown id，也不杀新进程
  const killsA = [];
  const killsB = [];
  const { s: sA, fd3: fd3A } = makeSessionWithFakeChild({ pgid: 954010, killLog: killsA });
  const { s: sB } = makeSessionWithFakeChild({ pgid: 954011, killLog: killsB });
  void sB;
  const slow = sA.request("resume", { action: "continue" }, { timeoutMs: 40 });
  const slowId = fd3A.lastWritten().id;
  await assert.rejects(slow, /超过/);
  await sleep(20);
  assert.equal(killsA.length, 0, "普通 RPC 超时不杀组");
  fd3A.emitFromWorker({ v: 1, kind: "reply", id: slowId, ok: true, result: {} });
  await sleep(10);
  assert.equal(sA.faulted, false, "迟到的已知 id 回复被忽略，不误判未知 id");
  assert.equal(killsA.length, 0);
  assert.equal(killsB.length, 0, "新会话 pgid 完全未受影响");
  sA.closeSync();
  sB.closeSync();
});

test("工具 schema：js_break 拒绝 condition，js_start 拒绝 workspace/cmakeStep/runtime，禁用名调用无副作用", async () => {
  let factoryCalls = 0;
  const server = createJsServer({
    workspace: ws,
    sessionFactory: () => { factoryCalls += 1; return {}; },
  });
  for (const bad of [
    ["js_break", { path: scriptPath, line: 1, condition: "true" }],
    ["js_start", { path: scriptPath, cmakeStep: "build" }],
    ["js_start", { path: scriptPath, workspace: "/tmp" }],
    ["js_start", { path: scriptPath, runtime: "external" }],
  ]) {
    const r = await server.callTool(bad[0], bad[1]);
    assert.equal(r.isError, true);
  }
  for (const name of [...JS_FORBIDDEN_TOOL_NAMES, "eval", "js_exec"]) {
    const r = await server.callTool(name, { expression: "1+1" });
    assert.equal(r.isError, true);
  }
  assert.equal(factoryCalls, 0, "schema/禁用名失败在创建会话前就被拒绝");
  server.closeSync();
});

function makeFakeAdapter(overrides = {}) {
  const rec = {
    closeCalls: 0,
    closeSyncCalls: 0,
    killGroupCalls: [],
    startCalls: [],
    state: "stopped",
    exited: false,
    exit: null,
    stoppedByUser: false,
    closeReason: "",
    closeSync() { rec.closeSyncCalls += 1; },
    killGroup(sig) { rec.killGroupCalls.push(sig); },
    async close() { rec.closeCalls += 1; },
    breakpointList() { return []; },
    ...overrides,
  };
  return rec;
}

test("server 状态机：busy 时不排队，js_stop 绕过 busy 并立即同步杀组", async () => {
  let releaseResume;
  const adapter = makeFakeAdapter({
    async start() { return { state: "stopped", entryPaused: true }; },
    async resume() { await new Promise((r) => { releaseResume = r; }); },
    breakpointList() { return []; },
  });
  const server = createJsServer({ workspace: ws, sessionFactory: () => adapter });
  const startRes = await server.callTool("js_start", { path: scriptPath });
  assert.equal(startRes.isError, false);

  const inflight = server.callTool("js_continue", { timeoutMs: 5000 });
  await sleep(5);
  const busy = await server.callTool("js_state");
  assert.equal(busy.isError, true);
  assert.match(busy.text, /进行中/);

  const stopRes = await server.callTool("js_stop");
  assert.equal(stopRes.isError, false);
  assert(adapter.killGroupCalls.includes("SIGKILL"), "stop 同步杀组");
  await stopRes;
  assert.equal(server.hasSession(), false);
  releaseResume?.();
  await inflight;
  await server.close();
});

test("server 状态机：stop 合并复用 stopPromise 也先递增 stopSeq/epoch，屏障后排队 start 作废", async () => {
  let releaseClose;
  const s1 = makeFakeAdapter({
    async start() { return { state: "stopped" }; },
    async close() { await new Promise((r) => { releaseClose = r; }); },
  });
  const s2 = makeFakeAdapter({ async start() { return { state: "stopped" }; } });
  const s3 = makeFakeAdapter({ async start() { return { state: "stopped" }; } });
  const made = [s1, s2, s3];
  let idx = 0;
  const server = createJsServer({ workspace: ws, sessionFactory: () => made[idx++] });

  await server.callTool("js_start", { path: scriptPath });
  const epochBefore = server.epoch();
  const stop1 = server.callTool("js_stop");
  await sleep(5);
  const startQueued = server.callTool("js_start", { path: scriptPath });
  const stop2 = server.callTool("js_stop");
  await sleep(5);
  releaseClose?.();

  const [r1, rQ, r2] = await Promise.all([stop1, startQueued, stop2]);
  assert.equal(r1.isError, false);
  assert.equal(r2.isError, false);
  assert.equal(rQ.isError, true, "stop#1 与 stop#2 之间排队的 start 必须在屏障后作废");
  assert.equal(server.hasSession(), false);
  assert(server.epoch() > epochBefore);
  server.closeSync();
});

test("启动中途 closeSync：正在 await 的半成品会话立即被杀，js_start 以错误结束且不留会话", async () => {
  let releaseStart;
  let startEntered;
  const startedP = new Promise((r) => { startEntered = r; });
  const adapter = makeFakeAdapter({
    async start() {
      startEntered();
      await new Promise((r) => { releaseStart = r; });
      return { state: "stopped" };
    },
  });
  const server = createJsServer({ workspace: ws, sessionFactory: () => adapter });
  const p = server.callTool("js_start", { path: scriptPath });
  await startedP;
  server.closeSync("mid-start test closeSync");
  assert.equal(server.isClosed(), true);
  assert(adapter.closeSyncCalls >= 1);
  releaseStart();
  const out = await p;
  assert.equal(out.isError, true);
  assert.equal(server.hasSession(), false);
  assert(adapter.closeCalls >= 1, "未安装成功的半成品在 finally 中被 dispose");
});

test("closeSync 之后才 resolve 的 sessionFactory 半成品被立即销毁（不留孤儿）", async () => {
  let releaseFactory;
  const factoryPromise = new Promise((r) => { releaseFactory = r; });
  const adapter = makeFakeAdapter();
  const server = createJsServer({
    workspace: ws,
    sessionFactory: () => factoryPromise,
  });
  const p = server.callTool("js_start", { path: scriptPath });
  await sleep(5);
  server.closeSync("closeSync before factory resolve");
  releaseFactory(adapter);
  const res = await p;
  assert.equal(res.isError, true);
  assert(adapter.closeSyncCalls >= 1, "迟到 factory 产物收到 closeSync 清理");
  assert.equal(server.hasSession(), false);
});

test("restart 重放断点：断点在放行前随初始批次下发到新会话（不丢运行期新增断点）", async () => {
  const startsSeen = [];
  const a1 = makeFakeAdapter({
    async start(opts) { startsSeen.push(opts.breakpoints); return { state: "stopped", entryPaused: true }; },
    breakpointList() { return [{ id: 1, path: scriptPath, line: 1 }]; },
    async addBreakpoint({ path, line }) { return { id: 2, path, line }; },
  });
  const a2 = makeFakeAdapter({
    async start(opts) { startsSeen.push(opts.breakpoints); return { state: "stopped", entryPaused: true, breakpointCount: opts.breakpoints.length }; },
    breakpointList() { return [{ id: 1, path: scriptPath, line: 1 }, { id: 2, path: scriptPath, line: 2 }]; },
  });
  // 第二个断点 scriptPath line 2 对应文件第 2 行存在
  writeFileSync(scriptPath, "let x = 1;\nlet y = 2;\n");
  let current = a1;
  const server = createJsServer({ workspace: ws, sessionFactory: () => current });
  await server.callTool("js_start", { path: scriptPath });
  await server.callTool("js_break", { path: scriptPath, line: 2 });
  // 模拟 a1 运行期断点表里已有 2 项
  a1.breakpointList = () => [{ id: 1, path: scriptPath, line: 1 }, { id: 2, path: scriptPath, line: 2 }];
  current = a2;
  const r = await server.callTool("js_restart", {});
  assert.equal(r.isError, false, r.text);
  const parsed = JSON.parse(r.text);
  assert.equal(startsSeen.length, 2);
  assert.deepEqual(startsSeen[1], [{ path: realpathSync(scriptPath), line: 1 }, { path: realpathSync(scriptPath), line: 2 }]);
  assert.equal(parsed.replayedCount, 2);
  await server.close();
});

test("完整 broker 握手（fake fd3）：workerReady -> 下发初始断点 -> ack -> go -> 首行前暂停", async () => {
  const engineDir = join(scratch, "fake-eng");
  mkdirSync(join(engineDir, "js"), { recursive: true });
  writeFileSync(join(engineDir, "file-guard.cjs"), "");
  writeFileSync(join(engineDir, "android-env.cjs"), "");

  const pgid = 955001;
  const kills = [];
  const child = new FakeChild(pgid);
  const s = new JsTargetSession({
    workspace: ws,
    target: scriptPath,
    engineDir,
    nodeBin: process.execPath,
    spawnImpl: () => child,
    killImpl: (pg, sig) => kills.push([pg, sig]),
  });

  // 模拟 Worker 端对控制帧的应答（纯测试桩）
  child.control.on("data", () => {});
  let writtenBuf = "";
  const origWrite = child.control._write.bind(child.control);
  child.control._write = (chunk, enc, cb) => {
    writtenBuf += chunk.toString("utf8");
    let nl;
    while ((nl = writtenBuf.indexOf("\n")) !== -1) {
      const line = writtenBuf.slice(0, nl);
      writtenBuf = writtenBuf.slice(nl + 1);
      const m = JSON.parse(line);
      if (m.op === "setInitialBreakpoints") {
        queueMicrotask(() => child.control.emitFromWorker({
          v: 1, kind: "reply", id: m.id, ok: true,
          result: {
            ack: true,
            items: m.params.items.map((it) => ({ key: it.key, breakpointId: `v8-${it.key}`, locations: [] })),
          },
        }));
      } else if (m.op === "go") {
        queueMicrotask(() => {
          child.control.emitFromWorker({ v: 1, kind: "reply", id: m.id, ok: true, result: { released: true } });
          setTimeout(() => child.control.emitFromWorker({
            v: 1, kind: "event", method: "Debugger.paused",
            params: { reason: "other", pauseSeq: 1, hitBreakpoints: [], frames: [{ index: 0, functionName: "", path: scriptPath, line: 1, inWorkspace: true }] },
          }), 5);
        });
      }
    }
    origWrite(chunk, enc, cb);
  };

  setTimeout(() => child.control.emitFromWorker({ v: 1, kind: "workerReady", pauseSeq: 0 }), 5);
  const started = await s.start({ breakpoints: [{ path: scriptPath, line: 2 }] });
  assert.equal(started.state, "stopped");
  assert.equal(started.entryPaused, true);
  assert.equal(started.stdoutAtPause, "");
  assert.equal(s.breakpointList().length, 1);
  assert.equal(s.breakpointList()[0].line, 2);
  assert.equal(s.entryBreakpointId, "v8-__entry__");
  await s.close();
  s.closeSync();
});

test("runGetPropertiesGuarded（Worker 侧墙钟守卫）：假时钟验证 onTimeout 同步执行、句柄先作废后 reject、迟到结果忽略", async () => {
  const { runGetPropertiesGuarded, GET_PROPERTIES_TIMEOUT_MS } = await import("../engine/js/getprops-guard.mjs");
  assert(GET_PROPERTIES_TIMEOUT_MS >= 1500 && GET_PROPERTIES_TIMEOUT_MS <= 2000);

  let timerCb = null;
  let cleared = false;
  const handles = new Set(["h1", "h2"]);
  let resolveFetch;
  const fetchP = new Promise((r) => { resolveFetch = r; });
  const events = [];
  const guarded = runGetPropertiesGuarded(fetchP, {
    timeoutMs: GET_PROPERTIES_TIMEOUT_MS,
    setTimer: (cb, ms) => { assert(ms >= 1500 && ms <= 2000); timerCb = cb; return { t: 1 }; },
    clearTimer: () => { cleared = true; },
    onTimeout: () => { handles.clear(); events.push("invalidated_sync"); },
  }).then((v) => { events.push("resolved"); return v; }, (e) => { events.push("rejected:" + e.code); throw e; });

  timerCb(); // 触发墙钟超时
  await assert.rejects(guarded, (e) => e.code === "getProperties_timeout");
  assert.deepEqual(events, ["invalidated_sync", "rejected:getProperties_timeout"]);
  assert.equal(handles.size, 0, "onTimeout 内句柄已同步作废");
  // 迟到 resolve 在已超时后不再生效
  resolveFetch({ late: true });
  await sleep(5);
  assert.deepEqual(events, ["invalidated_sync", "rejected:getProperties_timeout"]);

  // 正常快速返回路径：clearTimer 被调用且 onTimeout 永不触发
  let timeoutCalled = false;
  const fast = await runGetPropertiesGuarded(Promise.resolve({ ok: 1 }), {
    timeoutMs: 1700,
    setTimer: () => ({ t: 2 }),
    clearTimer: () => {},
    onTimeout: () => { timeoutCalled = true; },
  });
  assert.deepEqual(fast, { ok: 1 });
  assert.equal(timeoutCalled, false);
  void cleared;
});

test("js_verify 被 stop 终止（即便 exitCode 0 字段残留）不给成功验证", async () => {
  const expectedPath = join(ws, "verify-stopped.docx");
  writeFileSync(expectedPath, "baseline");
  const adapter = makeFakeAdapter({
    async start() {
      this.exited = true;
      this.state = "exited";
      this.exit = { code: 0, signal: null };
      this.stoppedByUser = true;
      writeFileSync(expectedPath, "changed after stop");
      return { state: "exited", exitCode: 0, signal: null };
    },
  });
  const server = createJsServer({ workspace: ws, sessionFactory: () => adapter });
  const st = await server.callTool("js_start", { path: scriptPath, expectedOutput: expectedPath });
  assert.equal(st.isError, false, st.text);
  const v = await server.callTool("js_verify", {});
  assert.equal(v.isError, false, v.text);
  const parsed = JSON.parse(v.text);
  assert.equal(parsed.verified, false);
  assert.equal(parsed.code, "stopped");
  server.closeSync();
});

for (const [name, body] of _tests) {
  await body();
  passed += 1;
  console.log(`ok  ${name}`);
}
for (const s of allSessions) { try { s.closeSync(); } catch { /* 忽略 */ } }
for (const s of allSessions) { try { await s.close(); } catch { /* 忽略 */ } }
clearInterval(keepAlive);
console.log(`ok：${passed} 组协议与状态机单测全部通过`);
