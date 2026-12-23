import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { BuiltinPdbSession } from "../engine/pdb/bridge-client.mjs";
import { makeTempDir, sleep } from "./lib/debug-test-env.mjs";

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeFixture() {
  const base = makeTempDir("zc-pdb-lifecycle-");
  const workspace = join(base, "ws");
  mkdirSync(workspace, { recursive: true });
  const target = join(workspace, "main.py");
  writeFileSync(target, "x = 1\ny = 2\n");
  const availability = { builtin: { installed: true, enabled: true, version: "3.13" } };
  return { workspace, startArgs: { runtime: "builtin", path: target }, availability };
}

function makeInst(index) {
  return {
    index,
    events: [],
    closeCalls: 0,
    closeSyncCalls: 0,
    closeGate: null,
    async call(action) {
      if (action === "state") return { state: "ready" };
      if (action === "breakpoint_list") return [];
      if (action === "break") return { id: 1, line: 1 };
      return { ok: true };
    },
    async readOutput() { return { stdout: "", stderr: "" }; },
    async close() {
      this.closeCalls += 1;
      if (this.closeGate) await this.closeGate.promise;
    },
    closeSync() {
      this.closeSyncCalls += 1;
      this.closeCalls += 1;
    },
  };
}

test("并发/重复 pdb_stop：合并同一轮收尾、同一适配器只 dispose 一次、slot 不泄漏", async (t) => {
  const fx = makeFixture();
  const inst1 = makeInst(1);
  const gate = deferred();
  inst1.closeGate = gate;
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: { builtin: () => inst1 },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  assert.equal(slots, 1);

  const p1 = server.callTool("pdb_stop", {});
  const p2 = server.callTool("pdb_stop", {});
  await sleep(20);
  assert.equal(inst1.closeCalls, 1, "两个并发 stop 不能并发重复 close 同一适配器");
  gate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.isError, false);
  assert.equal(r2.isError, false);
  assert.equal(JSON.parse(r1.text).stopped, true);
  assert.equal(JSON.parse(r2.text).stopped, true);
  assert.equal(inst1.closeCalls, 1);
  assert.equal(slots, 0);
  assert.equal(server.hasSession(), false);
});

test("P1-2 精确反例：stop#1(慢) → 排队 start S1 → stop#2(合并复用 stopPromise)：两个 stop 返回后 hasSession=false、无新 adapter", async (t) => {
  const fx = makeFixture();
  let adapterCalls = 0;
  const made = [];
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: {
      builtin: () => {
        adapterCalls += 1;
        const inst = makeInst(adapterCalls);
        made.push(inst);
        return inst;
      },
    },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  assert.equal(adapterCalls, 1);
  const oldInst = made[0];
  const closeGate = deferred();
  oldInst.closeGate = closeGate;

  const stop1P = server.callTool("pdb_stop", {});
  await sleep(20);
  // stop#1 慢收尾在途：S1 进入 stop 屏障排队。
  const s1P = server.callTool("pdb_start", fx.startArgs);
  await sleep(20);
  // stop#2 在 S1 之后到达（合并到同一 stopPromise，但必须递增 stopSeq 使 S1 作废）。
  const stop2P = server.callTool("pdb_stop", {});
  await sleep(20);
  assert.equal(adapterCalls, 1, "S1 仍应在屏障中排队，未提前创建新 adapter");

  closeGate.resolve();
  const [r1, r2, rs1] = await Promise.all([stop1P, stop2P, s1P]);
  assert.equal(r1.isError, false, r1.text);
  assert.equal(r2.isError, false, r2.text);
  assert.equal(rs1.isError, true, `S1 排在 stop#2 之前，必须被更新的 stop 作废而非启动：${rs1.text}`);
  assert.equal(adapterCalls, 1, "两个 stop 返回后绝不能有 S1 创建的新 adapter");
  assert.equal(server.hasSession(), false);
  assert.equal(slots, 0);
  assert.equal(oldInst.closeCalls, 1, "并发合并 stop 不重复 close 旧适配器");

  await sleep(50);
  assert.equal(server.hasSession(), false, "两个 stop 返回后也不得迟到冒出会话");
  assert.equal(adapterCalls, 1);
});

test("P1-2 对照语义：最新 stop#2 完成后新到的 start S2 正常启动（S1 作废、S2 的 adapterEpoch 不被旧 stop 误杀）", async (t) => {
  const fx = makeFixture();
  let adapterCalls = 0;
  const made = [];
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: {
      builtin: async () => {
        adapterCalls += 1;
        const inst = makeInst(adapterCalls);
        made.push(inst);
        return inst;
      },
    },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  const oldInst = made[0];
  const closeGate = deferred();
  oldInst.closeGate = closeGate;

  const stop1P = server.callTool("pdb_stop", {});
  await sleep(20);
  const s1P = server.callTool("pdb_start", fx.startArgs);
  await sleep(20);
  const stop2P = server.callTool("pdb_stop", {});

  closeGate.resolve();
  const [rStop1, rStop2, rS1] = await Promise.all([stop1P, stop2P, s1P]);
  assert.equal(rStop1.isError, false);
  assert.equal(rStop2.isError, false);
  assert.equal(rS1.isError, true, "S1 早于 stop#2，作废");
  assert.equal(server.hasSession(), false);
  assert.equal(adapterCalls, 1, "S1 未创建任何新 adapter");
  assert.equal(slots, 0);

  // 最新 stop 完成之后新到的 start：正常启动，且 epoch/adapterEpoch 大于 stop#1、stop#2，不会被旧 stop 残留清扫误杀。
  const rS2 = await server.callTool("pdb_start", fx.startArgs);
  assert.equal(rS2.isError, false, `最新 stop 之后新到的 S2 应正常启动：${rS2.text}`);
  assert.equal(adapterCalls, 2, "S2 创建 1 个新适配器");
  assert.equal(server.hasSession(), true);
  assert.equal(slots, 1);
  const s2Inst = made[made.length - 1];
  await sleep(50);
  assert.equal(s2Inst.closeCalls, 0, "S2 新会话不被旧 stop 的 adapterEpoch 残留清扫误杀");
  assert.equal(server.hasSession(), true);

  await server.callTool("pdb_stop", {});
  assert.equal(slots, 0);
  assert.equal(server.hasSession(), false);
});

test("stop 慢收尾期间进入的 start（含两个并发 start）：等 stop 屏障再跑，stop 返回时不带新会话且新会话不被旧 adapterEpoch 清扫误杀", async (t) => {
  const fx = makeFixture();
  let adapterCalls = 0;
  const made = [];
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: {
      builtin: () => {
        adapterCalls += 1;
        const inst = makeInst(adapterCalls);
        made.push(inst);
        return inst;
      },
    },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  const oldInst = made[0];
  const closeGate = deferred();
  oldInst.closeGate = closeGate;

  let stopDone = false;
  const stopP = server.callTool("pdb_stop", {}).then((r) => { stopDone = true; return r; });
  await sleep(20);
  assert.equal(stopDone, false, "stop 应卡在旧适配器慢 close 上");
  assert.equal(server.hasSession(), false, "stop 一进入就同步摘除旧会话");

  // stop 还在 await closeGate 时发来 start（此时 state.active 已被 stop 清空，旧代码会直接穿插创建适配器）。
  const startA = server.callTool("pdb_start", fx.startArgs);
  const startB = server.callTool("pdb_start", fx.startArgs);
  await sleep(30);
  assert.equal(adapterCalls, 1, "stop 未收尾完成前不得穿插调用 adapter() 创建新会话");
  assert.equal(stopDone, false);

  closeGate.resolve();
  const stopRes = await stopP;
  assert.equal(stopRes.isError, false, stopRes.text);
  assert.equal(oldInst.closeCalls, 1);

  const [ra, rb] = await Promise.all([startA, startB]);
  // 两个并发 start 在 stop 结束后先后取新 epoch：最多一个安装成功，败者以 stale epoch 干净失败并释放资源。
  assert.equal(ra.isError && rb.isError, false, `至少一个 start 应成功：A=${ra.text} B=${rb.text}`);
  const results = [ra, rb];
  assert.equal(results.filter((r) => !r.isError).length, 1, `两个并发 start 不应都报失败或同时存活：A=${ra.text} B=${rb.text}`);

  // 新会话必须活着且从未被旧 stop 的残留清扫 close 掉；失败 start 的临时适配器已全部销毁。
  assert.equal(server.hasSession(), true);
  assert.ok(oldInst.closeCalls >= 1);
  const live = made.filter((inst) => inst !== oldInst && inst.closeCalls === 0);
  assert.equal(live.length, 1, `必须恰好剩 1 个未关闭的新适配器：${JSON.stringify(made.map((i) => [i.index, i.closeCalls]))}`);
  const failedNew = made.filter((inst) => inst !== oldInst && inst !== live[0]);
  for (const inst of failedNew) assert.ok(inst.closeCalls >= 1, `未安装成功的适配器 #${inst.index} 必须被 dispose`);
  assert.equal(slots, 1, "只能有当前活会话占用一个 slot，失败 start 不得泄漏 slot");

  const st = await server.callTool("pdb_state", {});
  assert.equal(st.isError, false, st.text);
  await server.callTool("pdb_stop", {});
  assert.equal(slots, 0);
  assert.equal(server.hasSession(), false);
});

test("在途 restart 撞 stop、stop 在途又插 start：旧 restart 被取消并销毁半成品，stop 干净返回后新 start 正常接管", async (t) => {
  const fx = makeFixture();
  const first = makeInst(1);
  const second = makeInst(2);
  const third = makeInst(3);
  const secondCreatedGate = deferred();
  const secondMayReturnGate = deferred();
  let n = 0;
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: {
      builtin: async () => {
        n += 1;
        if (n === 1) return first;
        if (n === 2) {
          secondCreatedGate.resolve();
          await secondMayReturnGate.promise;
          return second;
        }
        return third;
      },
    },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  assert.equal(slots, 1);

  const restartP = server.callTool("pdb_restart", {});
  await secondCreatedGate.promise;
  await sleep(10);
  assert.ok(first.closeCalls >= 1, "restart 进入创建新适配器前已拆旧会话");
  assert.equal(server.hasSession(), false);

  let stopDone = false;
  const stopP = server.callTool("pdb_stop", {}).then((r) => { stopDone = true; return r; });
  const afterStopStart = server.callTool("pdb_start", fx.startArgs);
  await sleep(30);
  assert.equal(stopDone, false, "stop 必须等已在途的 restart 任务收尾，不得提前放行后续 start 穿插");

  secondMayReturnGate.resolve();
  const [restartRes, stopRes, startRes] = await Promise.all([restartP, stopP, afterStopStart]);
  assert.equal(restartRes.isError, true, "被 stop 取消的在途 restart 必须失败返回");
  assert.equal(stopRes.isError, false, stopRes.text);
  assert.equal(startRes.isError, false, `stop 返回后屏障放行的新 start 必须成功：${startRes.text}`);
  assert.ok(second.closeCalls >= 1, "在途 restart 晚到的适配器必须由 finally 销毁");
  assert.equal(server.hasSession(), true);
  assert.equal(third.closeCalls, 0, "当前有效的新会话绝不能被旧 stop 误杀");
  assert.equal(slots, 1, "slot 计数应恰好为当前会话的 1");

  await server.callTool("pdb_stop", {});
  assert.equal(slots, 0);
  assert.equal(server.hasSession(), false);
});

test("同一适配器实例被后续会话再次返回时：dispose 收尾不残留 state.sessions、server.close() 有界完成不自旋", async (t) => {
  const fx = makeFixture();
  // 与 test-debug-epoch 的假适配器一样：适配器工厂多次返回同一个对象实例。
  const shared = makeInst(1);
  let slots = 0;
  const server = createPdbServer({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: { builtin: () => shared },
    acquireSessionSlot: () => { slots += 1; return () => { slots -= 1; }; },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  assert.equal((await server.callTool("pdb_stop", {})).isError, false);
  // 第二轮 start 把同一实例重新放回 state.sessions：后续 close 必须真正移除它，而不能复用已 resolved 的旧 dispose Promise。
  assert.equal((await server.callTool("pdb_start", fx.startArgs)).isError, false);
  assert.equal(server.hasSession(), true);

  const closed = await Promise.race([
    server.close("test-bounded-close").then(() => "CLOSED"),
    sleep(1500).then(() => "TIMEOUT"),
  ]);
  assert.equal(closed, "CLOSED", "server.close() 不得因复用已完成的 dispose Promise 而在 while(sessions.size>0) 中自旋");
  assert.equal(server.hasSession(), false);
  assert.equal(slots, 0);
});

test("BuiltinPdbSession.readOutput：driver output 不带 state 时也按 state 查询给出与外置一致的 exit({code,signal}|null)，并维护 lastExit", async () => {
  const s = Object.create(BuiltinPdbSession.prototype);
  s.closed = false;
  s.closeReason = "";
  s.lastExit = null;
  let targetState = "running";
  let exitInfo = null;
  let stateCalls = 0;
  s.call = async (action) => {
    if (action === "output") {
      // 真实 driver.read_output() 就只返回这些字段（无 state / exit）。
      return { stdout: "partial\n", stderr: "", droppedStdoutBytes: 0, droppedStderrBytes: 0, truncated: false };
    }
    if (action === "state") {
      stateCalls += 1;
      return { state: targetState, exit: exitInfo };
    }
    throw new Error(`unexpected action ${action}`);
  };

  // 目标仍在运行（桥未关、未退出）：exit 必须为 null，和外置一致。
  const running = await s.readOutput();
  assert.equal(running.exit, null);
  assert.equal(running.stdout, "partial\n");
  assert.equal(stateCalls, 1, "readOutput 在 output 后查询 state 判断退出状态");

  // 目标正常退出（桥仍开着，没有推式事件丢失）：exit 变为 { code, signal }。
  targetState = "exited";
  exitInfo = { code: 0 };
  const exitedClean = await s.readOutput();
  assert.deepEqual(exitedClean.exit, { code: 0, signal: null });
  assert.deepEqual(s.lastExit, { code: 0, signal: null });

  // 连接关闭后仍保留 lastExit（不再变回 null）。
  s.closed = true;
  s.closeReason = "closed";
  const afterClosed = await s.readOutput();
  assert.deepEqual(afterClosed.exit, { code: 0, signal: null });

  // 非零退出码（即使 exited 事件先到）也保持 { code, signal }。
  const s2 = Object.create(BuiltinPdbSession.prototype);
  s2.closed = false;
  s2.closeReason = "";
  s2.lastExit = null;
  s2.waiters = [];
  s2.events = [];
  s2.outRing = { push() {} };
  s2.errRing = { push() {} };
  s2.onEvent({ kind: "exited", event: "exited", code: 3, state: "exited" });
  assert.deepEqual(s2.lastExit, { code: 3, signal: null }, "onEvent 也归一化为 { code, signal }");
  s2.call = async (action) => action === "output"
    ? { stdout: "boom\n", stderr: "", droppedStdoutBytes: 0, droppedStderrBytes: 0, truncated: false }
    : { state: "exited", exit: { code: 3 } };
  const nonZero = await s2.readOutput();
  assert.deepEqual(nonZero.exit, { code: 3, signal: null });
});
