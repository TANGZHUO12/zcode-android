import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { createJdbServer } from "../engine/jdb/server.mjs";
import { rssGroupKb } from "../engine/debug-session.mjs";
import { JdbProcessSession } from "../engine/jdb/process.mjs";
import { startDebugBroker } from "../engine/debug-broker.mjs";
import {
  ENGINE_DIR, NODE_BIN, makeTempDir, makeWorkspaceFixture, sleep, writeFakeProc, writeStatusRss,
} from "./lib/debug-test-env.mjs";

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const KINDS = {
  pdb: {
    create: createPdbServer,
    start: "pdb_start", stop: "pdb_stop", restart: "pdb_restart", state: "pdb_state", cont: "pdb_continue",
    runtime: "external", version: "3.13",
  },
  jdb: {
    create: createJdbServer,
    start: "jdb_start", stop: "jdb_stop", restart: "jdb_restart", state: "jdb_state", cont: "jdb_continue",
    runtime: "external", version: "21",
  },
};

function makeKindFixture(kind) {
  const k = KINDS[kind];
  const base = makeTempDir(`zc-epoch-${kind}-`);
  const workspace = kind === "pdb" ? join(base, "ws") : join(base, "ws");
  mkdirSync(workspace, { recursive: true });
  let startArgs;
  if (kind === "pdb") {
    const py = join(workspace, "main.py");
    writeFileSync(py, "x = 1\n");
    startArgs = { runtime: k.runtime, path: py };
  } else {
    const classes = join(workspace, "classes");
    mkdirSync(classes, { recursive: true });
    const hdr = Buffer.alloc(10);
    hdr.writeUInt32BE(0xcafebabe, 0);
    hdr.writeUInt16BE(65, 6);
    writeFileSync(join(classes, "Demo.class"), hdr);
    startArgs = { runtime: k.runtime, mainClass: "Demo", classPath: [classes] };
  }
  const availability = { [k.runtime]: { installed: true, enabled: true, version: k.version } };
  return { k, base, workspace, startArgs, availability };
}

function makeInst(index) {
  const inst = {
    index,
    events: [],
    closeCalls: 0,
    closeSyncCalls: 0,
    sawState: false,
    hangStateGate: null,
    async call(action) {
      if (action === "state") {
        inst.sawState = true;
        if (inst.hangStateGate) return inst.hangStateGate.promise;
        return { state: "ready" };
      }
      if (action === "breakpoint_list") return [];
      if (action === "break") return { line: 2 };
      return { ok: true };
    },
    async waitEvent() {
      if (inst.waitEventImpl) return inst.waitEventImpl();
      return { kind: "stopped", line: 3 };
    },
    async readOutput() { return { stdout: "", stderr: "" }; },
    async close() { inst.closeCalls += 1; },
    closeSync() { inst.closeSyncCalls += 1; inst.closeCalls += 1; },
  };
  return inst;
}

function makeServerFor(kind, fx, adapterFn, acquireSessionSlot) {
  return fx.k.create({
    workspace: fx.workspace,
    availability: fx.availability,
    adapters: { external: adapterFn },
    ...(acquireSessionSlot ? { acquireSessionSlot } : {}),
  });
}

for (const kind of ["pdb", "jdb"]) {
  test(`P1-1 [${kind}] 在途 start 未完成时 stop：stop 等旧 start 收尾并销毁未装适配器，返回后绝不冒出会话、slot 不泄漏、随后可立即 start`, async (t) => {
    const fx = makeKindFixture(kind);
    let slots = 0;
    const gate = deferred();
    const adapterInst = makeInst(1);
    let entered = false;
    const adapterWithGate = async () => {
      entered = true;
      await gate.promise;
      return adapterInst;
    };
    const server = makeServerFor(kind, fx, adapterWithGate, () => { slots += 1; return () => { slots -= 1; }; });
    t.after(() => server.close());

    const startP = server.callTool(fx.k.start, fx.startArgs);
    await sleep(20);
    assert.equal(entered, true);
    assert.equal(server.hasSession(), false);

    let stopDone = false;
    const stopP = server.callTool(fx.k.stop, {}).then((r) => { stopDone = true; return r; });
    await sleep(30);
    assert.equal(stopDone, false, "stop 必须等在途 start 任务把未安装适配器收尾干净后再返回");
    gate.resolve();
    const [startRes, stopRes] = await Promise.all([startP, stopP]);
    assert.equal(startRes.isError, true, "被 stop 取消的旧 start 必须失败返回而非成功");
    assert.equal(stopRes.isError, false);
    assert.equal(JSON.parse(stopRes.text).stopped, true);
    assert.ok(adapterInst.closeCalls >= 1, "旧 start 产出的未安装适配器必须被 close 销毁");
    assert.equal(server.hasSession(), false);
    assert.equal(slots, 0, "会话并发 slot 必须释放无泄漏");
    await sleep(50);
    assert.equal(server.hasSession(), false, "stop 返回后绝不能又冒出旧会话");

    // stop 后立刻 start 新会话（不被 busy 拒绝）。
    const second = await server.callTool(fx.k.start, fx.startArgs);
    assert.equal(second.isError, false, second.text);
    assert.equal(server.hasSession(), true);
    await server.callTool(fx.k.stop, {});
    assert.equal(server.hasSession(), false);
  });

  test(`P1-1 [${kind}] 在途 restart 未完成时 stop：旧会话已拆、新会话未装，stop 后无残留且 slot 归零`, async (t) => {
    const fx = makeKindFixture(kind);
    const first = makeInst(1);
    let n = 0;
    const gate = deferred();
    const second = makeInst(2);
    let secondEntered = false;
    const adapterFn = async () => {
      n += 1;
      if (n === 1) return first;
      secondEntered = true;
      await gate.promise;
      return second;
    };
    let slots = 0;
    const server = makeServerFor(kind, fx, adapterFn, () => { slots += 1; return () => { slots -= 1; }; });
    t.after(() => server.close());

    assert.equal((await server.callTool(fx.k.start, fx.startArgs)).isError, false);
    assert.equal(slots, 1);
    const restartP = server.callTool(fx.k.restart, {});
    await sleep(20);
    assert.equal(secondEntered, true, "restart 应已走到创建新适配器阶段");
    assert.ok(first.closeCalls >= 1, "restart 已关闭旧会话");
    assert.equal(server.hasSession(), false);

    const stopP = server.callTool(fx.k.stop, {});
    await sleep(30);
    gate.resolve();
    const [restartRes, stopRes] = await Promise.all([restartP, stopP]);
    assert.equal(restartRes.isError, true);
    assert.equal(stopRes.isError, false);
    assert.ok(second.closeCalls >= 1, "restart 未完成的新适配器必须被销毁");
    assert.equal(server.hasSession(), false);
    assert.equal(slots, 0, "restart 被 stop 取消后 slot 不泄漏");
    await sleep(50);
    assert.equal(server.hasSession(), false);
  });

    test(`P1-1 [${kind}] 在途 state/resume 卡旧会话 RPC 时 stop 立即返回并可马上 start；旧 RPC 晚回不影响新会话、无 null 读取`, async (t) => {
    for (const mode of ["state", "resume"]) {
      const fx = makeKindFixture(kind);
      const stateGate = deferred();
      const eventGate = deferred();
      let callNum = 0;
      let instA = null;
      const adapterFn = async () => {
        callNum += 1;
        const inst = makeInst(callNum);
        if (callNum === 1) instA = inst;
        return inst;
      };
      const server = makeServerFor(kind, fx, adapterFn);
      t.after(() => server.close());
      const initRes = await server.callTool(fx.k.start, fx.startArgs);
      assert.equal(initRes.isError, false, initRes.text);

      let inflightP;
      if (mode === "state") {
        instA.hangStateGate = stateGate; // 初次 start 的 state 自检已完成，再挂起后续 state
        instA.sawState = false;
        inflightP = server.callTool(fx.k.state, {});
        await sleep(20);
        assert.equal(instA.sawState, true, "旧 state 调用必须已进入并挂起");
      } else {
        instA.waitEventImpl = () => eventGate.promise;
        inflightP = server.callTool(fx.k.cont, {});
        await sleep(20);
      }

      const stopOutcome = await Promise.race([
        server.callTool(fx.k.stop, {}),
        sleep(1500).then(() => "STOP_HUNG_TIMEOUT"),
      ]);
      assert.notEqual(stopOutcome, "STOP_HUNG_TIMEOUT", "stop 不得被挂起的旧会话 state/continue RPC 拖死");
      assert.equal(stopOutcome.isError, false);

      const startNew = await server.callTool(fx.k.start, fx.startArgs);
      assert.equal(startNew.isError, false, `stop 返回后必须能立即 start（不得被旧任务 busy 占位挡住）：${startNew.text}`);
      assert.equal(server.hasSession(), true);

      stateGate.resolve({ state: "stopped", staleMarker: "OLD-SESSION" });
      eventGate.resolve({ kind: "stopped", line: 999, staleMarker: "OLD-SESSION" });
      const oldRes = await inflightP;
      assert.equal(oldRes.isError, true, `旧任务晚回必须失败（stale epoch）：${oldRes.text}`);
      assert.doesNotMatch(oldRes.text, /Cannot read properties|null is not an object/i);

      const checkNow = await server.callTool(fx.k.state, {});
      assert.equal(checkNow.isError, false, checkNow.text);
      assert.equal(JSON.parse(checkNow.text).state, "ready", "旧任务晚回绝不能改变新会话状态");
      await server.callTool(fx.k.stop, {});
    }
  });

  test(`P1-1 [${kind}] closeSync 与 close 在 adapter 创建 promise 未 resolve 时调用：晚到的适配器立即销毁，不留孤儿`, async (t) => {
    const fx = makeKindFixture(kind);
    for (const how of ["closeSync", "close"]) {
      const gate = deferred();
      const lateInst = makeInst(1);
      let entered = false;
      const server = makeServerFor(kind, fx, async () => { entered = true; await gate.promise; return lateInst; });
      t.after(() => server.close());
      const startP = server.callTool(fx.k.start, fx.startArgs);
      await sleep(20);
      assert.equal(entered, true);

      if (how === "closeSync") {
        server.closeSync("test closeSync");
        gate.resolve();
        const r = await startP;
        assert.equal(r.isError, true);
        await sleep(20);
        assert.ok(lateInst.closeSyncCalls + lateInst.closeCalls >= 1, "closeSync 后晚到的适配器必须立即 closeSync/close");
      } else {
        const closeP = server.close("test close");
        await sleep(20);
        gate.resolve();
        await closeP;
        const r = await startP;
        assert.equal(r.isError, true);
      }
      assert.ok(lateInst.closeCalls >= 1 || lateInst.closeSyncCalls >= 1);
      assert.equal(server.hasSession(), false);
    }
  });
}

test("P2 按 pgid 汇总 RSS：同组多进程求和，排除异 pgid 与僵尸（Z），comm 含括号不误切", () => {
  const procRoot = makeTempDir("zc-fake-proc-rss-");
  const addProc = (pid, pgrp, state, rssKb) => {
    mkdirSync(join(procRoot, String(pid)), { recursive: true });
    // fields[0]=state, fields[1]=ppid, fields[2]=pgrp, fields[19]=starttime
    const fields = Array(20).fill("0");
    fields[0] = state;
    fields[2] = String(pgrp);
    fields[19] = "12345";
    writeFileSync(join(procRoot, String(pid), "stat"), `${pid} (my (proc) name) ${fields.join(" ")}\n`);
    writeStatusRss(procRoot, pid, rssKb);
  };
  addProc(100, 100, "S", 30_000);
  addProc(101, 100, "S", 20_000);
  addProc(102, 100, "Z", 999_999); // 僵尸不计
  addProc(201, 200, "S", 888_888); // 异组不计
  assert.equal(rssGroupKb(100, procRoot), 50_000);
  assert.equal(rssGroupKb(200, procRoot), 888_888);

  // JdbProcessSession.rssKb 同时汇总 helper.pgid 组与 target.pid 组。
  addProc(202, 200, "S", 50_000);
  const fakeHelper = { pgid: 100, child: { once() {} } };
  const fakeTarget = { pid: 200, once() {}, kill() {} };
  const sess = new JdbProcessSession(fakeHelper, fakeTarget);
  assert.equal(sess.rssKb(procRoot), 50_000 + 888_888 + 50_000);
  assert.deepEqual(sess.childPids(), [100, 200]);
});

function httpPost(port, token, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body));
    const req = httpRequest({
      host: "127.0.0.1", port, path: "/v1/call", method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": payload.length },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

test("P2 broker 单会话默认内存预算：PDB 外置对齐 1 GiB，JDB 默认 2 GiB，同 1.1 GiB 进程组 RSS 只拦 PDB", async (t) => {
  const base = makeTempDir("zc-broker-rss-diff-");
  const appDir = join(base, "app");
  const wsPdb = makeWorkspaceFixture(appDir, "ws-pdb");
  const wsJdb = makeWorkspaceFixture(appDir, "ws-jdb");
  const procRoot = join(base, "proc");
  mkdirSync(procRoot, { recursive: true });
  const nodeBin = NODE_BIN;
  const pdbScript = join(ENGINE_DIR, "pdb", "agent-server.mjs");
  const jdbScript = join(ENGINE_DIR, "jdb", "agent-server.mjs");
  // 两个假代理身份：PDB 代理 pid=8001，JDB 代理 pid=8002。
  writeFakeProc(procRoot, 8001, { startTime: "7001", cmdline: [nodeBin, pdbScript], cwd: wsPdb, exe: nodeBin });
  writeFakeProc(procRoot, 8002, { startTime: "7002", cmdline: [nodeBin, jdbScript], cwd: wsJdb, exe: nodeBin });

  // 两套 adapter 都返回假会话（rssKb 返回 1.1 GiB ≈ 1126400 KiB），不真起进程。
  const fakeSessionAdapter = () => {
    const inst = {
      events: [],
      closed: 0,
      async call(action) { return action === "state" ? { state: "ready" } : {}; },
      async readOutput() { return { stdout: "", stderr: "" }; },
      rssKb() { return 1_126_400; }, // 1.1 GiB
      async close() { this.closed += 1; },
      closeSync() { this.closed += 1; },
    };
    return Promise.resolve(inst);
  };
  const pdbTarget = join(wsPdb, "m.py");
  writeFileSync(pdbTarget, "x = 1\n");
  const jClasses = join(wsJdb, "classes");
  mkdirSync(jClasses, { recursive: true });
  const hdr = Buffer.alloc(10);
  hdr.writeUInt32BE(0xcafebabe, 0);
  hdr.writeUInt16BE(65, 6);
  writeFileSync(join(jClasses, "Demo.class"), hdr);

  const broker = await startDebugBroker({
    appDir, nativeDir: join(base, "native"), engineDir: ENGINE_DIR, nodeBin,
    procRoot, log: () => {}, exitHook: false, rssWatchIntervalMs: 0, reapIntervalMs: 0,
    maxDebugRssKb: 0, // 只测单会话默认上限差分，关掉全局汇总预算干扰
    serverOptions: {
      availability: {
        builtin: { installed: true, enabled: true, version: "3.13" },
        external: { installed: true, enabled: true, version: "3.13" },
        project: { installed: true, enabled: true, version: "21" },
      },
      adapters: { external: fakeSessionAdapter, builtin: fakeSessionAdapter, project: fakeSessionAdapter },
      dependencyRoots: [],
    },
  });
  t.after(() => broker.close());

  const rPdb = await httpPost(broker.port, broker.token, {
    kind: "pdb", pid: 8001, startTime: "7001", name: "pdb_start", args: { runtime: "external", path: pdbTarget },
  });
  assert.equal(rPdb.status, 200, JSON.stringify(rPdb.body));
  assert.equal(rPdb.body.result.isError, false, JSON.stringify(rPdb.body));

  const rJdb = await httpPost(broker.port, broker.token, {
    kind: "jdb", pid: 8002, startTime: "7002", name: "jdb_start", args: { runtime: "external", mainClass: "Demo", classPath: [jClasses] },
  });
  assert.equal(rJdb.status, 200, JSON.stringify(rJdb.body));
  assert.equal(rJdb.body.result.isError, false, JSON.stringify(rJdb.body));

  await broker.checkMemoryBudget();
  assert.equal(broker.activeSessionCount, 1, "1.1 GiB 时 PDB（默认上限 1 GiB）被结束，JDB（默认上限 2 GiB）保留");
  // 验证留下的是 JDB（JDB state 仍能调），PDB 已被预算结束（状态查询失败）。
  const stJ = await httpPost(broker.port, broker.token, {
    kind: "jdb", pid: 8002, startTime: "7002", name: "jdb_state", args: {},
  });
  assert.equal(stJ.body.result.isError, false, `JDB 会话应保留：${JSON.stringify(stJ.body)}`);
  await broker.close();
  assert.equal(broker.activeSessionCount, 0);
});
