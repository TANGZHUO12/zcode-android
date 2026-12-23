import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection, createServer as createNetServer } from "node:net";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { JsonChild, killPidGroup } from "../engine/debug-session.mjs";
import { startJdbProcess } from "../engine/jdb/process.mjs";
import {
  JDB_JAR, groupAlive, makeTempDir, resolveJdkHome, resolvePython, sleep, waitUntil,
} from "./lib/debug-test-env.mjs";

const TARGET_SRC = `public class GateTarget {
  public static void main(String[] args) throws Exception {
    int marker = 11;
    System.out.println("GATE_TARGET_BEGIN");
    for (int i = 0; i < 10; i++) {
      marker = marker + 1;
    }
    Thread.sleep(150);
    System.out.println("GATE_TARGET_END=" + marker);
  }
}
`;

function nonceArg(nonce) {
  assert.match(nonce, /^[0-9a-f]{64}$/);
  return `-Dzcode.jdb.nonce=${nonce}`;
}



/** 从真实目标 JVM 抓一份该 JDK 真实生成的 VM_INIT 完整帧（11 字节头 + body），供脚本化假对端回放。 */
function captureRealVmInitFrame(jdkMajor) {
  const java = join(resolveJdkHome(jdkMajor), "bin", "java");
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, frame) => {
      if (done) return;
      done = true;
      try { srv.close(); } catch {}
      if (child) { try { process.kill(-child.pid, "SIGKILL"); } catch {} try { child.kill("SIGKILL"); } catch {} }
      if (err) reject(err); else resolve(frame);
    };
    const srv = createNetServer((sock) => {
      sock.on("error", () => {});
      sock.write("JDWP-Handshake");
      let buf = Buffer.alloc(0);
      sock.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length < 14 + 11) return;
        const hs = buf.subarray(0, 14).toString("utf8");
        if (hs !== "JDWP-Handshake") return finish(new Error(`bad peer hs: ${hs}`));
        const pktLen = buf.readUInt32BE(14);
        if (buf.length < 14 + pktLen) return;
        finish(null, Buffer.from(buf.subarray(14, 14 + pktLen)));
      });
    });
    let child = null;
    srv.listen(0, "127.0.0.1", () => {
      child = spawn(java, [
        `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:${srv.address().port}`,
        "-version",
      ], { stdio: "ignore", detached: true });
    });
    setTimeout(() => finish(new Error("capture VM_INIT timeout")), 8000).unref();
  });
}

function jdwpHeader(length, flags = 0, cmdSet = 64, cmd = 100) {
  const b = Buffer.alloc(11);
  b.writeUInt32BE(length >>> 0, 0);
  b.writeUInt32BE(0x11223344, 4);
  b[8] = flags;
  b[9] = cmdSet;
  b[10] = cmd;
  return b;
}

const sleepLocal = (ms) => new Promise((r) => setTimeout(r, ms));

/** 脚本化假对端：TCP 连上后等 helper 发来 14 字节握手再按脚本回包；始终消费收到的字节使 close 正常派发。 */
async function startScriptedRogue(port, name, plan) {
  const socket = createConnection({ host: "127.0.0.1", port });
  const state = { name, closed: false, closeAt: 0, bytesDripped: 0, helperBytes: Buffer.alloc(0) };
  socket.on("error", () => {});
  socket.on("close", () => { state.closed = true; state.closeAt = Date.now(); });
  socket.on("data", (c) => { state.helperBytes = Buffer.concat([state.helperBytes, c]); });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${name} tcp connect timeout`)), 5000);
    socket.once("connect", () => { clearTimeout(t); resolve(); });
  });
  state.run = (async () => {
    // 等 helper 发来 14 字节握手
    const deadline = Date.now() + 20_000;
    while (state.helperBytes.length < 14 && !state.closed) {
      if (Date.now() > deadline) throw new Error(`${name} never got helper handshake`);
      await sleepLocal(10);
    }
    if (state.closed) return state;
    // 支持握手回包本身慢滴灌的计划
    if (plan.handshakeReply) {
      await plan.handshakeReply(socket, state);
    } else {
      socket.write("JDWP-Handshake");
    }
    if (plan.body) await plan.body(socket, state);
    return state;
  })().catch(() => {});
  return state;
}

function compileGateFixture(jdkMajor) {
  const javaHome = resolveJdkHome(jdkMajor);
  assert.ok(javaHome, `需要本机 JDK ${jdkMajor} 用于 JDI 门岗测试`);
  const bin = join(javaHome, "bin");
  const base = makeTempDir(`zc-jdb-gate-${jdkMajor}-`);
  const classes = join(base, "classes");
  mkdirSync(classes, { recursive: true });
  const src = join(base, "GateTarget.java");
  writeFileSync(src, TARGET_SRC);
  execFileSync(join(bin, "javac"), ["--release", "17", "-g", "-d", classes, src]);
  // 复制到唯一临时路径：用 ps 精确统计本次测试拉起的 helper 进程，不混算并行测试的进程。
  const uniqueJar = join(base, "gate-unique-jdb.jar");
  copyFileSync(JDB_JAR, uniqueJar);

  const helperLaunch = () => ({
    command: join(bin, "java"),
    args: ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", uniqueJar, "ZcodeJdbDriver"],
    options: { cwd: base, env: { ...process.env } },
  });
  const targetLaunch = (address, nonce) => ({
    command: join(bin, "java"),
    args: [
      "-Xmx256m",
      nonceArg(nonce),
      `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`,
      "-cp", classes, "GateTarget",
    ],
    options: { cwd: base, env: { ...process.env } },
  });
  const helperPids = () => {
    const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
    return out.split("\n").filter((l) => l.includes(uniqueJar) && l.includes("ZcodeJdbDriver"))
      .map((l) => Number(l.trim().split(/\s+/)[0]));
  };
  return { base, bin, classes, uniqueJar, helperLaunch, targetLaunch, helperPids };
}

function isPortRefused(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const s = createConnection({ host: "127.0.0.1", port });
    const timer = setTimeout(() => { s.destroy(); resolve(false); }, timeoutMs);
    s.once("connect", () => { clearTimeout(timer); s.destroy(); resolve(false); });
    s.once("error", (err) => { clearTimeout(timer); resolve(err && err.code === "ECONNREFUSED"); });
  });
}

test("JDI 门岗 listen/accept 分步与 nonce 参数硬校验：未 listen 不能 accept、仅 listen 不可调试、坏 nonce 参数不卡住 accept 状态", { timeout: 30_000 }, async (t) => {
  const f = compileGateFixture(17);
  const hs = f.helperLaunch();
  const helper = new JsonChild(hs.command, hs.args, { ...hs.options, controlFd: 1, name: "gate-step-nonce-test" });
  const helperPgid = helper.pgid;
  t.after(() => helper.closeSync("test cleanup"));
  try {
    const goodNonce = randomBytes(32).toString("hex");
    await assert.rejects(
      helper.call("accept", { targetPid: process.pid, nonce: goodNonce, timeoutMs: 1000 }),
      /监听尚未启动|先调用 listen/,
    );
    const listening = await helper.call("listen", {}, 10_000);
    assert.ok(listening.port > 0);
    assert.equal(listening.address, `127.0.0.1:${listening.port}`);
    assert.equal((await helper.call("state")).state, "listening");
    await assert.rejects(helper.call("break", { className: "GateTarget", line: 5 }), /目标 JVM 尚未连接/);
    await assert.rejects(helper.call("listen"), /已经有一个调试监听/);

    for (const badExtra of [
      {},
      { nonce: "" },
      { nonce: "short" },
      { nonce: "A".repeat(64) },
      { nonce: "g".repeat(64) },
      { nonce: 123456 },
      { nonce: null },
    ]) {
      await assert.rejects(
        helper.call("accept", { targetPid: process.pid, timeoutMs: 1000, ...badExtra }),
        /nonce/,
      );
      assert.equal((await helper.call("state")).state, "listening", "坏 nonce 参数不得进入 accept 状态");
    }

    const began = Date.now();
    await assert.rejects(
      helper.call("accept", { targetPid: process.pid, nonce: goodNonce, timeoutMs: 1000 }, 10_000),
      /超时/,
    );
    assert.ok(Date.now() - began < 8000, "无人接入时应按 timeoutMs 有界超时返回");
    // closeFrontListener 同步关闭、清 frontServer/listenPort 并修正 listening 假状态：超时后 state 不再是 listening，可重新 listen
    const afterTimeout = await helper.call("state");
    assert.equal(afterTimeout.state, "starting", `超时关闭门岗监听后 state 必须修正为非 listening：${JSON.stringify(afterTimeout)}`);
    const relisten = await helper.call("listen", {}, 10_000);
    assert.ok(relisten.port > 0 && relisten.port !== listening.port, "frontServer 置 null 后允许重新 listen 新端口");
  } finally {
    await helper.close();
  }
  await waitUntil(() => !groupAlive(helperPgid), 5000, "helper 进程组随 close 回收");
  assert.deepEqual(f.helperPids(), []);
});

for (const major of [17, 21]) {
  test(`JDI 会话 nonce 挑战（JDK ${major}）：静默/假JDWP握手/无nonce真实JVM/错nonce真实JVM 四路假对端全部被拒且不 exit 对方，只有正确 nonce 真目标 ready 并可完整调试`, { timeout: 60_000 }, async (t) => {
    const f = compileGateFixture(major);
    const hs = f.helperLaunch();
    const helper = new JsonChild(hs.command, hs.args, { ...hs.options, controlFd: 1, name: `gate-nonce-${major}` });
    const helperPgid = helper.pgid;
    const spawnedPeers = [];
    const sockets = [];
    t.after(async () => {
      for (const s of sockets) { try { s.destroy(); } catch {} }
      for (const p of spawnedPeers) { try { killPidGroup(p.pid, "SIGKILL"); } catch {} }
      helper.closeSync("test cleanup");
      await sleep(50);
    });

    try {
      const correctNonce = randomBytes(32).toString("hex");
      const wrongNonce = randomBytes(32).toString("hex");
      assert.notEqual(correctNonce, wrongNonce);

      const listening = await helper.call("listen", {}, 10_000);
      const port = listening.port;
      const address = `127.0.0.1:${port}`;

      // 对端 A：连上后一个字节也不发的静默 TCP 连接（排在 backlog 第一）。
      let silentClosed = false;
      const silentSock = createConnection({ host: "127.0.0.1", port });
      silentSock.on("close", () => { silentClosed = true; });
      silentSock.on("error", () => {});
      silentSock.on("data", () => {}); // 持续消费对端写来的握手字节，避免 Node 暂停流延迟派发 end/close
      sockets.push(silentSock);
      await new Promise((resolve) => silentSock.once("connect", resolve));

      // 对端 B：发 JDWP-Handshake 加伪造非法包字节（假握手）。
      let fakeClosed = false;
      const fakeSock = createConnection({ host: "127.0.0.1", port });
      fakeSock.on("close", () => { fakeClosed = true; });
      fakeSock.on("error", () => {});
      fakeSock.on("data", () => {});
      sockets.push(fakeSock);
      await new Promise((resolve) => fakeSock.once("connect", resolve));
      fakeSock.write(Buffer.concat([Buffer.from("JDWP-Handshake", "utf8"), Buffer.alloc(64, 0)]));

      // 对端 C：真实 JVM 连上 JDWP，但没有 -Dzcode.jdb.nonce（系统属性不存在，返回 null）。
      const javaBin = join(f.bin, "java");
      const jdwpArg = `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`;
      const noNonceVm = spawn(javaBin, [
        "-Xmx256m", jdwpArg, "-cp", f.classes, "GateTarget",
      ], { cwd: f.base, stdio: "ignore", detached: true });
      spawnedPeers.push(noNonceVm);

      // 对端 D：真实 JVM 带错误的 -Dzcode.jdb.nonce 连上 JDWP。
      const wrongNonceVm = spawn(javaBin, [
        "-Xmx256m", nonceArg(wrongNonce), jdwpArg, "-cp", f.classes, "GateTarget",
      ], { cwd: f.base, stdio: "ignore", detached: true });
      spawnedPeers.push(wrongNonceVm);

      // 等 A/B/C/D 全部连入门岗（C/D 是 JVM，给充分启动时间；此时 helper 尚未 accept，state 必须仍为 listening）。
      await sleep(2000);
      assert.equal(noNonceVm.exitCode, null, "无 nonce 对照 JVM 在接入前不应自行退出");
      assert.equal(wrongNonceVm.exitCode, null, "错 nonce 对照 JVM 在接入前不应自行退出");
      assert.equal((await helper.call("state")).state, "listening", "accept 开始前门岗不被假连接改变状态");

      // 对端 E（真目标）：延迟 1.5s 再 exec java 的 shell 保 PID 且稍后入队，保证 A/B/C/D 先于 E 被取出。
      const ts = f.targetLaunch(address, correctNonce);
      const target = spawn("/bin/sh", ["-c", 'sleep 1.5; exec "$0" "$@"', ts.command, ...ts.args], {
        cwd: f.base, env: ts.options.env, stdio: ["ignore", "pipe", "pipe"], detached: true,
      });
      spawnedPeers.push(target);
      const targetPgid = target.pid;
      let targetOut = "";
      let targetErr = "";
      target.stdout.on("data", (c) => { targetOut += c.toString("utf8"); });
      target.stderr.on("data", (c) => { targetErr += c.toString("utf8"); });

      const accepted = await helper.call("accept", { targetPid: target.pid, nonce: correctNonce, timeoutMs: 25000 }, 35_000);
      assert.equal(accepted.state, "ready", `真目标应通过 nonce 挑战：${JSON.stringify(accepted)}`);
      assert.equal(accepted.port, port, "ready 回包 port 必须是安装前的局部 gate 端口");
      assert.equal(accepted.address, `127.0.0.1:${port}`);
      assert.ok(accepted.rejectedPeers >= 4, `A/B/C/D 四路假对端都应被拒绝并继续有界等待：${JSON.stringify(accepted)}`);
      assert.ok(!JSON.stringify(accepted).includes(correctNonce) && !JSON.stringify(accepted).includes(wrongNonce), "ready 回包不得夹带 nonce");

      // 原始假连接已被关闭；无 nonce / 错 nonce 的真实 VM 被断开连接但不被 helper exit 杀掉。
      await waitUntil(() => silentClosed, 5000, "静默假连接被关闭");
      await waitUntil(() => fakeClosed, 5000, "假握手连接被关闭");
      assert.notEqual(noNonceVm.exitCode, 137, "无 nonce 的对端 VM 不应被 helper exit(137) 强杀（可断开连接后自行结束）");
      assert.equal(noNonceVm.signalCode, null);
      assert.notEqual(wrongNonceVm.exitCode, 137, "错 nonce 的对端 VM 不应被 helper exit(137) 强杀");
      assert.equal(wrongNonceVm.signalCode, null);

      assert.equal(await isPortRefused(port), true, "ready 后旧门岗监听端口必须 ECONNREFUSED");

      // 真目标正常进入断点调试、并运行到退出。
      await helper.call("break", { className: "GateTarget", line: 5 });
      await helper.call("continue");
      const bpDeadline = Date.now() + 10_000;
      let stopped = null;
      while (Date.now() < bpDeadline && !stopped) {
        const st = await helper.call("state");
        if (st.state === "stopped") stopped = st;
        else if (st.state === "exited") break;
        else await sleep(30);
      }
      assert.ok(stopped, `目标必须在断点行停下：stderr=${targetErr}`);
      await helper.call("continue");
      const exitDeadline = Date.now() + 10_000;
      while (Date.now() < exitDeadline) {
        const st = await helper.call("state");
        if (st.state === "exited") break;
        if (st.state === "stopped") await helper.call("continue");
        await sleep(40);
      }
      assert.equal((await helper.call("state")).state, "exited");
      await sleep(80);
      assert.match(targetOut, /GATE_TARGET_BEGIN/);
      assert.match(targetOut, /GATE_TARGET_END=21/);

      // nonce 绝不写进 helper 日志/stderr。
      assert.ok(!helper.stderr.includes(correctNonce), "helper stderr 不得出现正确 nonce");
      assert.ok(!helper.stderr.includes(wrongNonce), "helper stderr 不得出现错误 nonce");

      await helper.close();
      killPidGroup(targetPgid, "SIGKILL");
      for (const p of spawnedPeers) killPidGroup(p.pid, "SIGKILL");
      await waitUntil(() => !groupAlive(helperPgid), 5000, "helper 进程组退出");
      assert.deepEqual(f.helperPids(), [], "该测试的 helper JVM 必须全部回收干净");
    } finally {
      for (const s of sockets) { try { s.destroy(); } catch {} }
      for (const p of spawnedPeers) { try { killPidGroup(p.pid, "SIGKILL"); } catch {} }
      helper.closeSync("cleanup");
    }
  });
}

for (const major of [17, 21]) {
  test(`P1逐帧转发+绝对截止（JDK ${major}，helper -Xmx128m）：len0/1/2/3/65537/坏flags/截断/慢滴灌/VM_INIT后静默 10路假对端全部拒掉且 rejectedPeers 精确同步，不误杀正确 nonce 真目标`, { timeout: 120_000 }, async (t) => {
    const vmInit = await captureRealVmInitFrame(major);
    assert.equal(vmInit.readUInt32BE(0), vmInit.length);

    const f = compileGateFixture(major);
    const helperArgs = f.helperLaunch().args.map((a) => (a === "-Xmx256m" ? "-Xmx128m" : a));
    const helper = new JsonChild(f.helperLaunch().command, helperArgs, { ...f.helperLaunch().options, controlFd: 1, name: `frame-guard-${major}` });
    const helperPgid = helper.pgid;
    const rogues = [];
    let target = null;
    t.after(async () => {
      for (const r of rogues) { try { r.socket.destroy(); } catch {} }
      if (target) { try { killPidGroup(target.pid, "SIGKILL"); } catch {} }
      helper.closeSync("test cleanup");
    });

    const listening = await helper.call("listen", {}, 10_000);
    const port = listening.port;
    const address = `127.0.0.1:${port}`;

    for (const badLen of [0, 1, 2, 3, 65537]) {
      rogues.push(await startScriptedRogue(port, `len${badLen}`, {
        body: async (sock) => {
          if (badLen === 65537) sock.write(Buffer.concat([vmInit, jdwpHeader(badLen), Buffer.alloc(32, 0x31)]));
          else sock.write(Buffer.concat([vmInit, jdwpHeader(badLen)]));
        },
      }));
    }
    rogues.push(await startScriptedRogue(port, "bad-flags", {
      body: async (sock) => { sock.write(Buffer.concat([vmInit, jdwpHeader(24, 0x55)])); },
    }));
    rogues.push(await startScriptedRogue(port, "truncated-eof", {
      body: async (sock) => {
        sock.write(Buffer.concat([vmInit, jdwpHeader(4000), Buffer.alloc(50, 0x42)]));
        await sleepLocal(50);
        sock.end();
      },
    }));
    rogues.push(await startScriptedRogue(port, "stalled-body-slow-drip", {
      body: async (sock, st) => {
        sock.write(Buffer.concat([vmInit, jdwpHeader(2000)]));
        st.dripStart = Date.now();
        for (let i = 0; i < 40 && !st.closed; i++) {
          try { sock.write(Buffer.from([i & 0xff])); st.bytesDripped += 1; } catch { break; }
          await sleepLocal(120);
        }
      },
    }));
    rogues.push(await startScriptedRogue(port, "precheck-slow-drip-body", {
      body: async (sock, st) => {
        sock.write(vmInit.subarray(0, 11));
        st.trickleBodyStart = Date.now();
        for (let i = 0; i < 18 && !st.closed; i++) {
          try { sock.write(Buffer.from([i])); st.bytesDripped += 1; } catch { break; }
          await sleepLocal(200);
        }
      },
    }));
    rogues.push(await startScriptedRogue(port, "vm-init-then-silent", {
      body: async (sock) => { sock.write(vmInit); },
    }));
    assert.equal(rogues.length, 10);

    const correctNonce = randomBytes(32).toString("hex");
    const tsReal = f.targetLaunch(address, correctNonce);
    target = spawn(tsReal.command, tsReal.args, { cwd: tsReal.options.cwd, env: tsReal.options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let targetOut = "";
    target.stdout.on("data", (c) => { targetOut += c.toString("utf8"); });
    target.stderr.on("data", () => {});

    const acceptBegan = Date.now();
    const accepted = await helper.call("accept", { targetPid: target.pid, nonce: correctNonce, timeoutMs: 30000 }, 45000);
    const acceptElapsed = Date.now() - acceptBegan;
    assert.equal(accepted.state, "ready", `真目标必须通过全部假对端正常 ready：${JSON.stringify(accepted)}`);
    assert.equal(accepted.port, port);
    assert.equal(accepted.rejectedPeers, rogues.length, `rejectedPeers 必须与拒绝的 rogues 数精确相等：${JSON.stringify({ rejected: accepted.rejectedPeers, rogues: rogues.length })}`);
    assert.ok(acceptElapsed < 28_000, `accept 不得被拖近超时（实际 ${acceptElapsed}ms）`);

    const stallRogue = rogues.find((r) => r.name === "stalled-body-slow-drip");
    assert.ok(typeof stallRogue.dripStart === "number" && stallRogue.dripStart > 0);
    assert.ok(stallRogue.bytesDripped < 35, `stalled-body 必须在 35 字节前关闭：bytes=${stallRogue.bytesDripped}`);
    const stallSpan = stallRogue.closeAt - stallRogue.dripStart;
    assert.ok(stallSpan >= 2300 && stallSpan <= 3900,
      `stalled-body close 必须在约 3s 窗口内（实际 ${stallSpan}ms，自然需 4800ms、桥截止 6000ms）`);

    const dripRogue = rogues.find((r) => r.name === "precheck-slow-drip-body");
    const dripSpan = dripRogue.closeAt - dripRogue.trickleBodyStart;
    assert.ok(dripRogue.bytesDripped < 15 && dripSpan >= 1500 && dripSpan < 3000,
      `预过滤慢滴灌应约 2s 截断：已滴 ${dripRogue.bytesDripped}/18，span=${dripSpan}ms`);

    for (const r of rogues) {
      await waitUntil(() => r.closed, 5000, `假对端 ${r.name} 应被关闭`);
      assert.ok(!r.helperBytes.toString("utf8").includes(correctNonce));
    }

    assert.equal(helper.child.exitCode, null, `helper 不应崩溃：${helper.stderr.slice(-600)}`);
    assert.ok(!helper.stderr.includes("OutOfMemoryError"));
    assert.ok(!helper.stderr.includes("ArrayIndexOutOfBoundsException"));
    assert.ok(!helper.stderr.includes(correctNonce));

    await helper.call("break", { className: "GateTarget", line: 5 });
    await helper.call("continue");
    const bpDeadline = Date.now() + 10_000;
    let stopped = null;
    while (Date.now() < bpDeadline && !stopped) {
      const st = await helper.call("state");
      if (st.state === "stopped") stopped = st;
      else if (st.state === "exited") break;
      else await sleepLocal(30);
    }
    assert.ok(stopped, "真目标必须命中断点");
    await sleepLocal(6500);
    assert.equal(target.exitCode, null, "断点暂停 6.5s 真目标仍存活");
    assert.equal((await helper.call("state")).state, "stopped");
    await helper.call("locals");
    await helper.call("continue");
    const exDeadline = Date.now() + 10_000;
    while (Date.now() < exDeadline) {
      const st = await helper.call("state");
      if (st.state === "exited") break;
      if (st.state === "stopped") await helper.call("continue");
      await sleepLocal(40);
    }
    assert.equal((await helper.call("state")).state, "exited");
    await sleepLocal(80);
    assert.match(targetOut, /GATE_TARGET_END=21/);

    await helper.close();
    killPidGroup(target.pid, "SIGKILL");
    await waitUntil(() => !groupAlive(helperPgid), 5000, "helper 进程组回收");
    assert.deepEqual(f.helperPids(), []);
  });
}

test("startJdbProcess 自动生成每会话 256 位 nonce 传给 targetLaunch 与 accept（两次会话 nonce 不同；JDK17/21 各一遍），错 nonce 配置下绝不 ready 且双组回收、目标连接前退出即拒", { timeout: 90_000 }, async (t) => {
  const seenNonces = [];
  for (const major of [17, 21]) {
    const f = compileGateFixture(major);
    const targetLaunchWrapped = (address, nonce) => {
      seenNonces.push(nonce);
      return f.targetLaunch(address, nonce);
    };
    const session = await startJdbProcess({
      helperLaunch: f.helperLaunch,
      targetLaunch: targetLaunchWrapped,
      acceptTimeoutMs: 15_000,
    });
    try {
      assert.equal((await session.call("state")).state, "ready");
      await session.call("break", { className: "GateTarget", line: 5 });
      await session.call("continue");
      await session.waitEvent("stopped", (e) => e.location?.line === 5, 10_000);
      await session.call("continue");
      await session.waitEvent("exited", () => true, 10_000);
    } finally {
      await session.close();
    }
    await waitUntil(() => f.helperPids().length === 0, 5000, "close 后 helper 组回收");
  }
  assert.equal(seenNonces.length, 2);
  assert.ok(seenNonces.every((n) => /^[0-9a-f]{64}$/.test(n)));
  assert.notEqual(seenNonces[0], seenNonces[1], "不同会话必须生成不同随机 nonce");

  // 负例：自定义 targetLaunch 无视服务端 nonce、擅自给目标固定错 nonce → 绝不为 ready，超时拒绝且错误文本不含 nonce，两组进程全回收。
  const f2 = compileGateFixture(17);
  const rogueNonce = "f".repeat(64);
  await assert.rejects(
    startJdbProcess({
      helperLaunch: f2.helperLaunch,
      targetLaunch: (address) => f2.targetLaunch(address, rogueNonce),
      acceptTimeoutMs: 1200,
    }),
    (err) => {
      assert.ok(!String(err.message).includes(rogueNonce), "抛出的错误文本不得夹带 nonce");
      return /超时|提前退出|未返回 ready/.test(err.message);
    },
  );
  await waitUntil(() => f2.helperPids().length === 0, 5000, "错 nonce 失败后 helper JVM 必须回收");
  assert.deepEqual(f2.helperPids(), []);

  // 连接前退出：目标进程未连门岗即退出，立即拒绝并回收 helper。
  await assert.rejects(
    startJdbProcess({
      helperLaunch: f2.helperLaunch,
      targetLaunch: () => ({ command: "/bin/sh", args: ["-c", "exit 42"], options: { cwd: f2.base, env: process.env } }),
      acceptTimeoutMs: 20_000,
    }),
    /提前退出/,
  );
  await waitUntil(() => f2.helperPids().length === 0, 5000, "目标连接前退出后 helper JVM 必须回收");
  assert.deepEqual(f2.helperPids(), []);
});

test("两份 jdb.jar bad_list（含 invokeMethod/newInstance/setValue/redefineClasses）与 Methodref 属主及确定性 --check", () => {
  const root = join(import.meta.dirname, "..");
  const javaSrc = readFileSync(join(root, "engine", "jdb", "ZcodeJdbDriver.java"), "utf8");
  for (const bad of ["/proc/net/tcp", "verifyProcSocketPeer", "verifyMacLsofPeer", "lsof", "socket:[", "ZCODE_JDI_PROC_ROOT", "testLsofVerifier", "invokeMethod", "newInstance", "redefineClasses", ".pdbrc"]) {
    assert.ok(!javaSrc.includes(bad), `Java 源不得包含禁用字面量：${bad}`);
  }

  // bad_list 含四个禁用方法名字节；其中 setValue 允许的唯一合法来源是配置内部监听的 Connector.Argument.setValue，
  // 通过解析 class 常量池 Methodref/InterfaceMethodref 属主逐一核对，杜绝 Field.setValue / ArrayReference.setValue 等目标值写入。
  const checkPy = [
    "import struct, sys, zipfile, subprocess, tempfile, os",
    'bad_list = [b"/proc/net/tcp", b"verifyProcSocketPeer", b"verifyMacLsofPeer", b"lsof", b"socket:[", b"ZCODE_JDI_PROC_ROOT"]',
    'method_bad_list = [b"invokeMethod", b"newInstance", b"setValue", b"redefineClasses"]',
    "def methodrefs(data):",
    "    assert data[:4] == b'\\xca\\xfe\\xba\\xbe'",
    "    n = struct.unpack('>H', data[8:10])[0]; pos = 10; cp = [None] * n; i = 1",
    "    while i < n:",
    "        tag = data[pos]; pos += 1",
    "        if tag == 1:",
    "            ln = struct.unpack('>H', data[pos:pos+2])[0]; pos += 2",
    "            cp[i] = ('u', data[pos:pos+ln]); pos += ln",
    "        elif tag in (7, 8, 16, 19, 20):",
    "            cp[i] = (tag, struct.unpack('>H', data[pos:pos+2])[0]); pos += 2",
    "        elif tag in (9, 10, 11, 12, 17, 18):",
    "            a, b = struct.unpack('>HH', data[pos:pos+4]); cp[i] = (tag, a, b); pos += 4",
    "        elif tag == 15:",
    "            cp[i] = (tag,); pos += 3",
    "        elif tag in (3, 4): pos += 4",
    "        elif tag in (5, 6): pos += 8; i += 1",
    "        else: raise RuntimeError(f'unknown cp tag {tag}')",
    "        i += 1",
    "    out = []",
    "    for entry in cp:",
    "        if entry and entry[0] in (10, 11):",
    "            _, cls_i, nt_i = entry",
    "            cls_name = cp[cp[cls_i][1]][1]",
    "            mname = cp[cp[nt_i][1]][1]",
    "            out.append((cls_name, mname))",
    "    return out",
    "for jar in sys.argv[1:]:",
    "    with zipfile.ZipFile(jar) as z:",
    "        for name in z.namelist():",
    "            if not name.endswith('.class'): continue",
    "            data = z.read(name)",
    "            for b in bad_list + [m for m in method_bad_list if m != b'setValue']:",
    "                assert b not in data, f'{jar}:{name} contains forbidden bytes {b!r}'",
    "            for owner, mname in methodrefs(data):",
    "                if mname in method_bad_list:",
    "                    assert mname == b'setValue' and owner == b'com/sun/jdi/connect/Connector$Argument', f'{jar}:{name} forbidden call {owner}.{mname}'",
    "print('BAD_LIST_AND_METHODREF_OK')",
  ].join("\n");
  const jar1 = join(root, "engine", "jdb", "jdb.jar");
  const jar2 = join(root, "engine", "cli", "jdk-support", "zcode-debug", "jdb.jar");
  assert.ok(readFileSync(jar1).equals(readFileSync(jar2)), "两份 JAR 字节必须完全一致");
  const out = execFileSync(resolvePython(), ["-I", "-c", checkPy, jar1, jar2], { encoding: "utf8" });
  assert.match(out, /BAD_LIST_AND_METHODREF_OK/);

  const chk = execFileSync(resolvePython(), ["-I", "-B", join(root, "tools", "build-debug-helpers.py"), "--check"], { cwd: root, encoding: "utf8" });
  assert.match(chk, /确定性检查通过/);
  // Java 源码不得出现无界 StringReference.value() 调用
  assert.ok(!/StringReference[^\n;]{0,60}\.value\(\)/.test(javaSrc), "不得残留 StringReference.value() 调用");
});
