import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { join } from "node:path";
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { applyWorkerReplacement, resolveBridgeDebugWorkspace, startPythonBridge } from "../engine/python-bridge.mjs";
import { BuiltinPdbSession, startBuiltinPdb } from "../engine/pdb/bridge-client.mjs";
import { NODE_BIN, ENGINE_DIR, makeTempDir, sleep, waitUntil } from "./lib/debug-test-env.mjs";

function listFiles(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

class Peer {
  constructor(port, token, role, { autoReply = false, requestKey, rawHello } = {}) {
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.autoReply = autoReply;
    this.role = role;
    this.socket = connect({ host: "127.0.0.1", port });
    this.socket.setEncoding("utf8");
    let buffer = "";
    this.socket.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (message.kind === "welcome" && this._resolveWelcomed) {
          const resolveWelcome = this._resolveWelcomed;
          this._resolveWelcomed = null;
          resolveWelcome(true);
        }
        if (autoReply && message.kind === "cmd") {
          setTimeout(() => {
            this.send({ kind: "result", id: message.id, ok: true, result: { tool: message.tool, role: this.role, action: message.args?.action || "run" } });
          }, 2);
        }
        const wi = this.waiters.findIndex((item) => {
          try { return item.predicate(message); } catch { return false; }
        });
        if (wi >= 0) {
          const [item] = this.waiters.splice(wi, 1);
          clearTimeout(item.timer);
          item.resolve(message);
        } else {
          this.messages.push(message);
        }
      }
    });
    this.socket.on("error", () => {});
    this.socket.on("close", () => {
      this.closed = true;
      if (this._resolveWelcomed) {
        const resolveWelcome = this._resolveWelcomed;
        this._resolveWelcomed = null;
        resolveWelcome(false);
      }
      for (const item of this.waiters.splice(0)) {
        clearTimeout(item.timer);
        item.reject(new Error(`peer ${role} closed while waiting`));
      }
    });
    this.welcomed = new Promise((resolve) => {
      this._resolveWelcomed = resolve;
      const timer = setTimeout(() => {
        if (this._resolveWelcomed) {
          this._resolveWelcomed = null;
          resolve(false);
        }
      }, 3000);
      timer.unref?.();
    });
    this.ready = this.welcomed.then((ok) => {
      if (!ok) throw new Error(`peer ${role} hello 被拒（未收到 welcome）`);
      return true;
    });
    this.ready.catch(() => {});

    this.socket.once("connect", () => {
      const hello = rawHello || {
        kind: "hello", role, token,
        ...(requestKey !== undefined ? { requestKey } : {}),
      };
      this.send(hello);
    });
  }

  send(message) {
    if (!this.socket.destroyed) this.socket.write(`${JSON.stringify(message)}\n`);
  }

  waitFor(predicate, timeoutMs = 3000) {
    const index = this.messages.findIndex((m) => predicate(m));
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const item = { predicate, resolve, timer: null };
      item.timer = setTimeout(() => {
        const at = this.waiters.indexOf(item);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error(`peer ${this.role} wait timeout; pending=${JSON.stringify(this.messages.slice(-5))}`));
      }, timeoutMs);
      this.waiters.push(item);
    });
  }

  cmd(id, tool, args = {}) {
    this.send({ kind: "cmd", id, tool, args });
    return this.waitFor((m) => m.kind === "result" && m.id === id);
  }

  close() {
    this.socket.destroy();
  }
}

async function startHarness(t, options = {}) {
  const home = makeTempDir("zcode-bridge-test-");
  const wsRoot = join(home, ".zcode", "workspace");
  mkdirSync(wsRoot, { recursive: true });
  const makeWorkspace = (name) => {
    const dir = join(wsRoot, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const wsA = makeWorkspace("ws-a");
  const wsB = makeWorkspace("ws-b");
  const bridge = await startPythonBridge({ home, nodeBin: NODE_BIN, engineDir: ENGINE_DIR, log: () => {}, startTimeoutMs: 400, ...options });
  const peers = [];
  const tokens = {
    ui: bridge.uiToken,
    mcp: bridge.mcpToken,
    "debug-mcp": bridge.debugMcpToken,
    python: bridge.pythonWorkerToken,
    "python-debug": bridge.debugWorkerToken,
  };
  const make = (role, opts = {}) => {
    const peer = new Peer(bridge.port, opts.token !== undefined ? opts.token : tokens[role], role, opts);
    peers.push(peer);
    return peer;
  };
  t.after(() => {
    for (const peer of peers) peer.close();
    bridge.close();
  });
  return { bridge, make, home, tokens, wsRoot, wsA, wsB, makeWorkspace };
}

/** 完整走一遍安全调试启动：debug-mcp 发 start → ui 收到带 requestKey/workspace 的 start → 按 start 消息拉调试 worker hello。 */
async function startDebugSession({ make, bridge, ui, mcp, id = "start-1", autoReply = true, workspace }) {
  assert.ok(workspace, "测试必须显式传 broker 验证工作区");
  const pendingStart = mcp.cmd(id, "pdb_debug", { action: "start", workspace, target: `${workspace}/a.py` });
  const startMsg = await ui.waitFor((m) => m.kind === "start" && m.role === "python-debug" && m.requestKey !== undefined);
  assert.equal(startMsg.workerToken, bridge.debugWorkerToken);
  assert.equal(startMsg.workerPort, bridge.port);
  assert.equal(startMsg.workspace, workspace, "UI start 必须携带 broker 验证后的 canonical workspace");
  assert.equal(typeof startMsg.requestKey, "string");
  assert.ok(startMsg.requestKey.length >= 32);
  const worker = make("python-debug", { autoReply, token: startMsg.workerToken, requestKey: startMsg.requestKey });
  assert.equal(await worker.welcomed, true, "持正确 workerToken + requestKey 的调试 worker 必须能 hello");
  return { pendingStart, startMsg, worker };
}

test("五把令牌两两独立；桥写到磁盘上的配置只有普通 mcpToken，绝无调试/ui 令牌", async (t) => {
  const { bridge, home } = await startHarness(t);
  const all = [bridge.uiToken, bridge.mcpToken, bridge.pythonWorkerToken, bridge.debugWorkerToken, bridge.debugMcpToken];
  assert.equal(new Set(all).size, 5, "五个角色 token 必须互不相同");
  assert.ok(all.every((x) => typeof x === "string" && x.length >= 32));
  assert.equal(bridge.token, bridge.uiToken, "句柄 token 保持为 uiToken 供 UI role=ui 使用");

  const diskBridge = JSON.parse(readFileSync(join(home, ".zcode", "python-bridge.json"), "utf8"));
  assert.deepEqual(diskBridge, { port: bridge.port, token: bridge.mcpToken });
  const cfgText = readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8");
  assert.ok(cfgText.includes(bridge.mcpToken));

  for (const file of listFiles(home)) {
    const text = readFileSync(file, "utf8");
    assert.ok(!text.includes(bridge.debugMcpToken), `调试 MCP token 泄漏到磁盘文件 ${file}`);
    assert.ok(!text.includes(bridge.debugWorkerToken), `调试 worker token 泄漏到磁盘文件 ${file}`);
    assert.ok(!text.includes(bridge.uiToken), `uiToken 不应由桥写到磁盘文件 ${file}`);
  }
});

test("跨角色令牌矩阵冒充全部拒绝（5×4=20 组 + 非字符串 token）", async (t) => {
  const { bridge, make, tokens } = await startHarness(t);
  for (const [role, own] of Object.entries(tokens)) {
    for (const [otherRole, bad] of Object.entries(tokens)) {
      if (otherRole === role || own === bad) continue;
      const impostor = make(role, {
        token: bad,
        requestKey: role === "python-debug" ? randomBytes(24).toString("hex") : undefined,
      });
      assert.equal(await impostor.welcomed, false, `${otherRole} 的 token 绝不能冒充 ${role}`);
    }
  }
  for (const bad of [undefined, null, "", 123, true, {}, []]) {
    const impostor = make("mcp", { rawHello: { kind: "hello", role: "mcp", token: bad } });
    assert.equal(await impostor.welcomed, false, `非字符串 token ${JSON.stringify(bad)} 必须拒绝`);
  }
  assert.ok(bridge.port > 0);
});

test("普通/调试分流与角色工具硬隔离：普通 MCP 禁 pdb_debug，调试 MCP 禁 python_run，普通执行不被调试抢占", async (t) => {
  const { make, bridge, wsA, wsB } = await startHarness(t);
  const ui = make("ui");
  const normal = make("python", { autoReply: true });
  const m1 = make("debug-mcp");
  const mOrd = make("mcp");
  const mOther = make("debug-mcp");
  for (const p of [ui, normal, m1, mOrd, mOther]) assert.equal(await p.welcomed, true);

  // 普通 MCP 持真 mcpToken 也绝不能发 pdb_debug，且不会触发 UI 拉调试 worker。
  for (const action of ["start", "state", "stop"]) {
    const r = await mOrd.cmd(`evil-${action}`, "pdb_debug", { action });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "tool_not_allowed");
  }
  assert.equal(ui.messages.filter((m) => m.kind === "start").length, 0, "普通 MCP 不能请 UI 拉调试 worker");

  // 调试 MCP 也绝不能发 python_run。
  const wrongTool = await m1.cmd("evil-run", "python_run", { code: "print(1)" });
  assert.equal(wrongTool.ok, false);
  assert.equal(wrongTool.error.code, "tool_not_allowed");

  const { pendingStart, worker: debug } = await startDebugSession({ make, bridge, ui, mcp: m1, workspace: wsA });
  assert.equal((await pendingStart).ok, true);

  // m1 持有调试所有权时：普通 MCP 跑 python_run 照常且直接发给普通 worker。
  const normalRes = await mOrd.cmd("n1", "python_run", { code: "print(1)" });
  assert.equal(normalRes.ok, true);
  assert.equal(normalRes.result.tool, "python_run");
  assert.ok(normal.messages.filter((m) => m.kind === "cmd").every((m) => m.tool === "python_run"));

  // 另一个 debug-mcp 不是 owner：不能抢占、不能操控会话。
  const busy = await mOther.cmd("d2", "pdb_debug", { action: "start", workspace: wsB });
  assert.equal(busy.ok, false);
  assert.equal(busy.error.code, "debug_busy");
  const notOwner = await mOther.cmd("d3", "pdb_debug", { action: "state" });
  assert.equal(notOwner.ok, false);
  assert.equal(notOwner.error.code, "debug_not_owner");

  // 原地 restart 被桥拒绝（不发给 worker）。
  const restartTry = await m1.cmd("r1", "pdb_debug", { action: "restart" });
  assert.equal(restartTry.ok, false);
  assert.equal(restartTry.error.code, "unsupported_action");
  assert.ok(!debug.messages.some((m) => m.args?.action === "restart"), "原地 restart 不得下发给 worker");

  // 事件只发 owner；普通 MCP 关闭不影响调试会话。
  debug.send({ kind: "event", event: "stopped", line: 7 });
  const ev = await m1.waitFor((m) => m.kind === "event" && m.event === "stopped");
  assert.equal(ev.line, 7);
  assert.equal(mOther.messages.filter((m) => m.kind === "event").length, 0);
  mOrd.close();
  await sleep(80);
  assert.equal(debug.closed, false);
  assert.equal((await m1.cmd("after-mcp-close", "pdb_debug", { action: "state" })).ok, true);

  // ui / python / python-debug 角色发 cmd 一律忽略。
  ui.send({ kind: "cmd", id: "from-ui", tool: "python_run", args: {} });
  normal.send({ kind: "cmd", id: "from-py", tool: "python_run", args: {} });
  debug.send({ kind: "cmd", id: "from-dbg", tool: "pdb_debug", args: {} });
  await sleep(80);
  assert.equal(ui.messages.filter((m) => m.id === "from-ui").length, 0);
  assert.equal(normal.messages.filter((m) => m.id === "from-py").length, 0);
  assert.equal(debug.messages.filter((m) => m.id === "from-dbg").length, 0);
});

test("调试 requestKey 绑定 hello：错/缺/非字符串 key 拒绝且不扰动在途 start；key 一次性消费防重放抢槽", async (t) => {
  const { make, bridge, wsA } = await startHarness(t);
  const ui = make("ui");
  const m1 = make("debug-mcp");
  assert.equal(await ui.welcomed, true);
  assert.equal(await m1.welcomed, true);

  const pendingStart = m1.cmd("s1", "pdb_debug", { action: "start", workspace: wsA });
  const startMsg = await ui.waitFor((m) => m.kind === "start");
  const key = startMsg.requestKey;
  assert.ok(key.length >= 16);

  // 未通过的假 worker 全部拒在门外，且不得消费 expectedKey、不得影响在途 start。
  for (const extra of [
    { requestKey: undefined },
    { requestKey: "short" },
    { requestKey: "0".repeat(48) },
    { requestKey: 12345 },
    { requestKey: null },
    { requestKey: "k".repeat(129) },
  ]) {
    const bad = make("python-debug", { token: bridge.debugWorkerToken, ...extra });
    assert.equal(await bad.welcomed, false, `错误 requestKey ${JSON.stringify(extra)} 必须拒绝`);
  }
  const wrongTokenWorker = make("python-debug", { token: bridge.pythonWorkerToken, requestKey: key });
  assert.equal(await wrongTokenWorker.welcomed, false, "普通 worker token 不能冒充调试 worker");
  const emptyTokenWorker = make("python-debug", { token: "", requestKey: key });
  assert.equal(await emptyTokenWorker.welcomed, false);

  assert.equal(m1.messages.filter((m) => m.kind === "result" && m.id === "s1").length, 0, "假 worker 尝试不能让在途 start 失败或完成");

  // 真 worker 到达。
  const good = make("python-debug", { autoReply: true, token: bridge.debugWorkerToken, requestKey: key });
  assert.equal(await good.welcomed, true);
  assert.equal((await pendingStart).ok, true);

  // 重放同一个 requestKey 的第二个进程必须被拒，且不能顶掉 good 或清掉 m1 owner。
  const replay = make("python-debug", { autoReply: true, token: bridge.debugWorkerToken, requestKey: key });
  assert.equal(await replay.welcomed, false, "已消费的 requestKey 不得再次通过 hello");
  await sleep(60);
  assert.equal(good.closed, false, "重放 key 不得替换或杀死当前合法调试 worker");
  const st = await m1.cmd("s2", "pdb_debug", { action: "state" });
  assert.equal(st.ok, true);
  assert.equal(st.result.role, "python-debug");

  // 没有任何在途 start 波时（expectedKey 为 null），任意随机 key 也不能连入调试槽位。
  const spontaneous = make("python-debug", { token: bridge.debugWorkerToken, requestKey: randomBytes(24).toString("hex") });
  assert.equal(await spontaneous.welcomed, false);
  assert.equal((await m1.cmd("s3", "pdb_debug", { action: "state" })).ok, true);
});

test("applyWorkerReplacement：worker_replaced 必清 debugOwner 并报告旧 owner/worker；初次接入保留 owner", () => {
  const ownerObj = { name: "owner-mcp" };
  const w1 = { name: "worker-1" };
  const w2 = { name: "worker-2" };

  const slot = { owner: ownerObj, worker: w1 };
  const res = applyWorkerReplacement(slot, w2);
  assert.equal(res.replaced, true);
  assert.equal(res.prevOwner, ownerObj);
  assert.equal(res.prevWorker, w1);
  assert.equal(slot.worker, w2);
  assert.equal(slot.owner, null, "worker_replaced 必须清 debugOwner，旧 owner 不能再指挥替换后的 worker");

  const fresh = { owner: ownerObj, worker: null };
  const init = applyWorkerReplacement(fresh, w1);
  assert.equal(init.replaced, false);
  assert.equal(init.prevOwner, ownerObj);
  assert.equal(init.prevWorker, null);
  assert.equal(fresh.worker, w1);
  assert.equal(fresh.owner, ownerObj, "初次接入 worker 不是替换，保留 start 建立的 owner");

  const same = applyWorkerReplacement({ owner: ownerObj, worker: w1 }, w1);
  assert.equal(same.replaced, false);

  // 结构性核对：桥 hello 路径确实调用了 applyWorkerReplacement 并在 replaced 时通知旧 owner / 断开旧 worker。
  const src = readFileSync(join(ENGINE_DIR, "python-bridge.mjs"), "utf8");
  assert.ok(src.includes("applyWorkerReplacement(debugSlot, socket)"));
  assert.ok(src.includes('reason: "worker_replaced"'));
  assert.ok(src.includes("prevWorker.destroy()"));
});

test("调试 start 超时同时清 debugOwner 与 expectedKey；随后新波用新 requestKey；旧 worker 晚到 close 不清新 owner", async (t) => {
  const { make, bridge, wsA, wsB } = await startHarness(t);
  const ui = make("ui");
  assert.equal(await ui.welcomed, true);

  const m1 = make("debug-mcp");
  assert.equal(await m1.welcomed, true);
  const timedOut = await m1.cmd("t1", "pdb_debug", { action: "start", workspace: wsA });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, "python_unreachable");
  const start1 = ui.messages.find((m) => m.kind === "start");
  assert.ok(start1 && typeof start1.requestKey === "string");

  // 超时后旧 requestKey 作废：迟到的 worker 不能凭它接入。
  const lateWorker = make("python-debug", { token: bridge.debugWorkerToken, requestKey: start1.requestKey });
  assert.equal(await lateWorker.welcomed, false, "start 超时后 expectedKey 必须清除");

  // 另一个 debug-mcp 现在能立即 start（无残留 owner），拿到新 requestKey。
  const m2 = make("debug-mcp");
  assert.equal(await m2.welcomed, true);
  const pending2 = m2.cmd("t2", "pdb_debug", { action: "start", workspace: wsB });
  ui.messages.length = 0; // 清掉第一波已消费过的 start 通知
  const start2 = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== start1.requestKey);
  assert.equal(start2.workspace, wsB);
  const w2 = make("python-debug", { autoReply: true, token: start2.workerToken, requestKey: start2.requestKey });
  assert.equal(await w2.welcomed, true);
  assert.equal((await pending2).ok, true);

  // m2 stop 会触发桥 retireDebugWorker（销毁 w2、清 owner）；紧接着 m1 起新会话用 w3。
  // w2 的 close 事件无论何时被处理，都绝不能清掉 w3 对应的 m1 owner。
  await m2.cmd("t3", "pdb_debug", { action: "stop" });
  const pending3 = m1.cmd("t4", "pdb_debug", { action: "start", workspace: wsA });
  const start3 = await ui.waitFor((m) => m.kind === "start" && m !== start2 && m.requestKey !== start2.requestKey);
  const w3 = make("python-debug", { autoReply: true, token: start3.workerToken, requestKey: start3.requestKey });
  assert.equal(await w3.welcomed, true);
  assert.equal((await pending3).ok, true);
  await waitUntil(() => w2.closed, 2000, "旧调试 worker 已被回收关闭");
  await sleep(100);

  const s3 = await m1.cmd("t5", "pdb_debug", { action: "state" });
  assert.equal(s3.ok, true, `旧 worker close 误清了新 owner：${JSON.stringify(s3)}`);
  assert.ok(!m1.messages.some((m) => m.kind === "event" && m.event === "exited" && m.reason === "worker_closed"));
});

test("调试 start 失败回包释放 owner 并回收旧 worker；后续 start 走新 requestKey 新 worker；owner 断开回收", async (t) => {
  const { make, bridge, wsA, wsB } = await startHarness(t);
  const ui = make("ui");
  const m1 = make("debug-mcp");
  const m2 = make("debug-mcp");
  for (const p of [ui, m1, m2]) assert.equal(await p.welcomed, true);

  // m1 start 失败后 owner 必须释放、旧 worker 必须被桥销毁（绝不把失败 worker 留给下一波）。
  const p1 = m1.cmd("f1", "pdb_debug", { action: "start", workspace: wsA });
  const s1 = await ui.waitFor((m) => m.kind === "start");
  const w1 = make("python-debug", { token: s1.workerToken, requestKey: s1.requestKey });
  assert.equal(await w1.welcomed, true);
  const cmd1 = await w1.waitFor((m) => m.kind === "cmd");
  assert.equal(cmd1.args.workspace, wsA, "下发给 worker 的 start 参数也带同一 workspace");
  w1.send({ kind: "result", id: cmd1.id, ok: false, error: { code: "target_error", message: "boom" } });
  assert.equal((await p1).ok, false);
  await waitUntil(() => w1.closed, 2000, "start 失败的旧调试 worker 被桥销毁");

  const p2 = m2.cmd("f2", "pdb_debug", { action: "start", workspace: wsB });
  const s2 = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== s1.requestKey);
  assert.equal(s2.workspace, wsB);
  assert.notEqual(s2.requestKey, s1.requestKey, "新一波 start 必须用新 requestKey，不复用旧 worker");
  const w2 = make("python-debug", { token: s2.workerToken, requestKey: s2.requestKey });
  assert.equal(await w2.welcomed, true);
  const cmd2 = await w2.waitFor((m) => m.kind === "cmd" && m.args?.action === "start");
  assert.equal(cmd2.args.workspace, wsB);
  w2.send({ kind: "result", id: cmd2.id, ok: true, result: { state: "ready" } });
  assert.equal((await p2).ok, true);
  assert.equal(w1.messages.filter((m) => m.kind === "cmd" && m.args?.action === "start").length, 0, "w1 在首次 start（已消费断言）之外绝不再收到第二次 start");

  m2.close();
  await waitUntil(() => w2.closed, 2000, "debug owner（debug-mcp）断开后桥回收当前调试 worker w2");
});

test("调试 start 的 workspace 必须落在 broker 可信根下一层；模型/普通角色伪造不触发 UI 拉 worker、不污染 owner", async (t) => {
  const { make, bridge, home, wsRoot, wsA, makeWorkspace } = await startHarness(t);
  const ui = make("ui");
  const m1 = make("debug-mcp");
  const m2 = make("debug-mcp");
  const normal = make("mcp");
  for (const p of [ui, m1, m2, normal]) assert.equal(await p.welcomed, true);

  const outside = join(home, "outside-ws");
  mkdirSync(outside, { recursive: true });
  const nested = makeWorkspace("ws-a/nested");
  const linkLeaf = join(wsRoot, "link-leaf");
  symlinkSync(wsA, linkLeaf);
  const missing = join(wsRoot, "missing-dir");
  const invalidValues = [undefined, "", "relative/ws", wsRoot, outside, nested, linkLeaf, missing, 123, null];
  assert.equal(resolveBridgeDebugWorkspace(home, wsA), wsA);
  for (const bad of invalidValues) assert.equal(resolveBridgeDebugWorkspace(home, bad), null, `应拒绝非可信 workspace: ${String(bad)}`);

  let index = 0;
  for (const bad of invalidValues) {
    index += 1;
    const args = { action: "start", target: `${wsA}/a.py` };
    if (bad !== undefined) args.workspace = bad;
    const r = await m1.cmd(`bad-ws-${index}`, "pdb_debug", args);
    assert.equal(r.ok, false, `workspace=${String(bad)} 不应启动`);
    assert.equal(r.error.code, "invalid_workspace");
  }
  // 普通 mcpToken 角色即使带真 workspace 也不能发 pdb_debug。
  const normalTry = await normal.cmd("normal-fake-pdb", "pdb_debug", { action: "start", workspace: wsA, target: `${wsA}/a.py` });
  assert.equal(normalTry.ok, false);
  assert.equal(normalTry.error.code, "tool_not_allowed");
  await sleep(40);
  assert.equal(ui.messages.filter((m) => m.kind === "start").length, 0, "非法 workspace / 普通角色均不得请 UI 拉调试 worker");

  // 一连串拒绝没有留下 owner/expectedKey 残留：另一个 debug-mcp 可立即正常 start。
  const okStart = await startDebugSession({ make, bridge, ui, mcp: m2, workspace: wsA });
  assert.equal((await okStart.pendingStart).ok, true);
  assert.equal(okStart.worker.closed, false);
});

test("重复/并发 start 不复用已运行过或已连入的 worker：一律新 requestKey 新 worker", async (t) => {
  const { make, bridge, ui, wsA, wsB } = await (async () => {
    const h = await startHarness(t);
    const ui = h.make("ui");
    await ui.welcomed;
    return { ...h, ui };
  })();
  const m1 = make("debug-mcp");
  assert.equal(await m1.welcomed, true);

  // 1) 会话 1 已 ready 后再次 start（同 owner）：桥回收 w1，发新 requestKey，start 只发给 w2。
  const first = await startDebugSession({ make, bridge, ui, mcp: m1, id: "rep-1", workspace: wsA });
  assert.equal((await first.pendingStart).ok, true);
  const repeatP = m1.cmd("rep-2", "pdb_debug", { action: "start", workspace: wsA, target: `${wsA}/b.py` });
  const uiStart2 = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== first.startMsg.requestKey);
  assert.equal(uiStart2.workspace, wsA);
  const w2 = make("python-debug", { autoReply: true, token: uiStart2.workerToken, requestKey: uiStart2.requestKey });
  assert.equal(await w2.welcomed, true);
  assert.equal((await repeatP).ok, true);
  await waitUntil(() => first.worker.closed, 2000, "第二次 start 到来后旧 worker w1 被回收");
  assert.equal(first.worker.messages.filter((m) => m.kind === "cmd" && m.args?.action === "start").length, 1);
  assert.ok(w2.messages.some((m) => m.kind === "cmd" && m.args?.action === "start" && m.args?.target === `${wsA}/b.py`));

  // 2) 目标已 exited 后再次 start（w2 进程仍连着）：同样换新 worker。
  w2.send({ kind: "event", event: "exited", code: 0 });
  await m1.waitFor((m) => m.kind === "event" && m.event === "exited");
  const afterExitP = m1.cmd("rep-3", "pdb_debug", { action: "start", workspace: wsB, target: `${wsB}/c.py` });
  const uiStart3 = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== uiStart2.requestKey);
  assert.equal(uiStart3.workspace, wsB, "切换工作区的新 start 使用新 workspace");
  const w3 = make("python-debug", { autoReply: true, token: uiStart3.workerToken, requestKey: uiStart3.requestKey });
  assert.equal(await w3.welcomed, true);
  assert.equal((await afterExitP).ok, true);
  await waitUntil(() => w2.closed, 2000, "目标退出后的旧 worker w2 不被复用而是被替换");

  // 3) 上一波还在等 worker hello 时同 owner 连发两次 start：旧波作废只收 superseded，新波独占新 requestKey。
  const waveA = m1.cmd("wave-a", "pdb_debug", { action: "start", workspace: wsA });
  const uiA = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== uiStart3.requestKey);
  const waveB = m1.cmd("wave-b", "pdb_debug", { action: "start", workspace: wsB });
  const waveARes = await waveA;
  assert.equal(waveARes.ok, false);
  assert.equal(waveARes.error.code, "debug_start_superseded");
  const uiB = await ui.waitFor((m) => m.kind === "start" && m.requestKey !== uiA.requestKey);
  assert.notEqual(uiB.requestKey, uiA.requestKey);
  assert.equal(uiB.workspace, wsB);
  // 被取代的旧 requestKey 不能拿来 hello 抢槽。
  const lateA = make("python-debug", { token: uiA.workerToken, requestKey: uiA.requestKey });
  assert.equal(await lateA.welcomed, false);
  const wB = make("python-debug", { autoReply: true, token: uiB.workerToken, requestKey: uiB.requestKey });
  assert.equal(await wB.welcomed, true);
  assert.equal((await waveB).ok, true);
  const startCmdsB = wB.messages.filter((m) => m.kind === "cmd" && m.args?.action === "start");
  assert.equal(startCmdsB.length, 1, "新 worker 只收到最新一次 start，不会被灌入两波 start");
  assert.equal(startCmdsB[0].args.workspace, wsB);
  assert.ok(!wB.messages.some((m) => m.kind === "cmd" && m.id === "wave-a"));
});

test("worker 未连入前 stop：取消在途 start、作废 requestKey 并立即返回；迟到 worker 不能接入", async (t) => {
  const { make, bridge, wsA } = await startHarness(t);
  const ui = make("ui");
  const m1 = make("debug-mcp");
  assert.equal(await ui.welcomed, true);
  assert.equal(await m1.welcomed, true);

  const began = Date.now();
  const pendingStart = m1.cmd("inflight-s", "pdb_debug", { action: "start", workspace: wsA, target: `${wsA}/a.py` });
  const startMsg = await ui.waitFor((m) => m.kind === "start");
  const stopped = await m1.cmd("inflight-stop", "pdb_debug", { action: "stop" });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.result.state, "exited");
  const startRes = await pendingStart;
  assert.equal(startRes.ok, false);
  assert.equal(startRes.error.code, "debug_session_closed");
  assert.ok(Date.now() - began < 350, "stop 不应干等到 startTimeoutMs 超时");

  const late = make("python-debug", { token: startMsg.workerToken, requestKey: startMsg.requestKey });
  assert.equal(await late.welcomed, false, "stop 作废旧 requestKey 后迟到的 worker 必须拒绝");
  assert.equal(ui.messages.filter((m) => m.kind === "start").length, 0, "首次 start 已消费断言；stop 之后队列里不得冒出第二波 UI 启动");

  // 随后新 start 正常起全新 worker（owner/expectedKey 均已干净释放）。
  const fresh = await startDebugSession({ make, bridge, ui, mcp: m1, id: "after-stop", workspace: wsA });
  assert.equal((await fresh.pendingStart).ok, true);
  assert.notEqual(fresh.startMsg.requestKey, startMsg.requestKey);
});

test("BuiltinPdbSession：startBuiltinPdb 透传 broker workspace；并发 close 返回同一 Promise 且完成真实 stop/回收", async (t) => {
  const { make, bridge, wsA } = await startHarness(t);
  const ui = make("ui");
  await ui.welcomed;

  let stopCalls = 0;
  const spawned = [];
  const onStart = (msg) => {
    if (msg.kind !== "start") return;
    assert.equal(msg.workspace, wsA, "桥发给 UI 的 start 必须带 workspace");
    const w = make("python-debug", { token: msg.workerToken, requestKey: msg.requestKey });
    spawned.push(w);
    const iv = setInterval(() => {
      for (const m of [...w.messages]) {
        if (m.kind !== "cmd") continue;
        const idx = w.messages.indexOf(m);
        if (idx >= 0) w.messages.splice(idx, 1);
        if (m.args?.action === "start") {
          assert.equal(m.args.workspace, wsA);
          w.send({ kind: "result", id: m.id, ok: true, result: { state: "ready" } });
        } else if (m.args?.action === "stop") {
          stopCalls += 1;
          setTimeout(() => {
            w.send({ kind: "result", id: m.id, ok: true, result: { state: "exited" } });
          }, 80);
        }
      }
    }, 5);
    w.socket.on("close", () => clearInterval(iv));
  };
  const uiPoll = setInterval(() => {
    for (const m of [...ui.messages]) {
      if (m.kind === "start") {
        ui.messages.splice(ui.messages.indexOf(m), 1);
        onStart(m);
      }
    }
  }, 3);
  t.after(() => clearInterval(uiPoll));

  const target = join(wsA, "a.py");
  writeFileSync(target, "x = 1\n");
  const session = await startBuiltinPdb({
    port: bridge.port, token: bridge.debugMcpToken, workspace: wsA, target, args: ["--flag"], startTimeoutMs: 5000,
  });
  assert.equal(spawned.length, 1);
  assert.equal(session.token, "", "BuiltinPdbSession 握手后 token 字段已擦除");

  const p1 = session.close("first");
  const p2 = session.close("second");
  assert.strictEqual(p1, p2, "并发 close 必须返回严格相同的 Promise 实例");
  assert.strictEqual(session.close("third"), p1, "收尾完成前重复 close 也返回同一 Promise");

  let settled = false;
  p2.then(() => { settled = true; });
  await sleep(20);
  assert.equal(settled, false, "第二次 close 调用者必须等待真正的 stop 往返，而非立即 resolve(undefined)");
  await Promise.all([p1, p2]);
  assert.strictEqual(session.close("after"), p1, "close 完成后仍返回同一缓存 Promise");
  assert.equal(settled, true);
  assert.equal(stopCalls, 1, "并发 close 只向 worker 发一次 stop");
  assert.equal(session.closed, true);
  await waitUntil(() => spawned[0].closed, 2000, "stop 后桥回收调试 worker 连接");
  await assert.rejects(() => session.call("state"), (err) => err instanceof Error && err.message.length > 0);

  // closeSync 后再并发 close 同样幂等返回同一 Promise。
  const s2 = new BuiltinPdbSession(bridge.port, bridge.debugMcpToken);
  await s2.ready;
  assert.equal(s2.token, "");
  s2.closeSync("sync");
  const c1 = s2.close();
  const c2 = s2.close();
  assert.strictEqual(c1, c2);
  await c1;
});
