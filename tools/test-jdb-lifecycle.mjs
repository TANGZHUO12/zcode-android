import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createConnection, createServer as createNetServer } from "node:net";
import { randomBytes } from "node:crypto";
import { delimiter, join } from "node:path";
import { JsonChild, killPidGroup } from "../engine/debug-session.mjs";
import { startJdbProcess } from "../engine/jdb/process.mjs";
import { createJdbServer } from "../engine/jdb/server.mjs";

function killGroupSafe(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) return;
  killPidGroup(pid, "SIGKILL");
}
import {
  JDB_JAR, groupAlive, makeTempDir, resolveJdkHome, resolvePython, sleep, waitUntil,
} from "./lib/debug-test-env.mjs";

const TARGET_SRC = `public class LifeTarget {
  public static void main(String[] args) throws Exception {
    int marker = 11;
    System.out.println("LIFE_BEGIN");
    for (int i = 0; i < 10; i++) {
      marker = marker + 1;
    }
    Thread.sleep(100);
    System.out.println("LIFE_END=" + marker);
  }
}
`;

function compileFixture(jdkMajor) {
  const javaHome = resolveJdkHome(jdkMajor);
  assert.ok(javaHome, `需要本机 JDK ${jdkMajor}`);
  const bin = join(javaHome, "bin");
  const base = makeTempDir(`zc-jdi-life-${jdkMajor}-`);
  const classes = join(base, "classes");
  mkdirSync(classes, { recursive: true });
  const src = join(base, "LifeTarget.java");
  writeFileSync(src, TARGET_SRC);
  execFileSync(join(bin, "javac"), ["--release", "17", "-g", "-d", classes, src]);
  const uniqueJar = join(base, "life-unique-jdb.jar");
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
      `-Dzcode.jdb.nonce=${nonce}`,
      `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`,
      "-cp", classes, "LifeTarget",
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

// ============================ Item 1：process.mjs 生命周期 ============================

test("process.mjs target 不存在路径（ENOENT）与非法 command 负例：宿主 Node 不死、不触发 uncaughtException、helper 组全回收", { timeout: 60_000 }, async (t) => {
  const f = compileFixture(17);
  for (const badTarget of [
    () => ({ command: join(f.base, "nonexistent-java-binary-12345"), args: ["-version"], options: { cwd: f.base, env: process.env } }),
    () => ({ command: "", args: ["-version"], options: { cwd: f.base, env: process.env } }),
  ]) {
    let uncaught = 0;
    const onUncaught = () => { uncaught += 1; };
    process.on("uncaughtException", onUncaught);
    const t0 = Date.now();
    try {
      await assert.rejects(
        startJdbProcess({
          helperLaunch: f.helperLaunch,
          targetLaunch: badTarget,
          listenTimeoutMs: 10_000,
          acceptTimeoutMs: 20_000,
        }),
        /目标 JVM|spawn|ENOENT|PID|accept|error/i,
      );
    } finally {
      process.off("uncaughtException", onUncaught);
    }
    assert.equal(uncaught, 0, "spawn ENOENT 绝不能演变成 Node uncaughtException 崩宿主");
    assert.ok(Date.now() - t0 < 15_000, "spawn 失败必须立即中止而非等 accept 超时");
    await waitUntil(() => f.helperPids().length === 0, 5000, "spawn 失败后 helper JVM 必须全部回收");
    assert.deepEqual(f.helperPids(), []);
  }
});

test("process.mjs：常驻 error 监听保留、race 临时 error/exit 成对清理、close() 缓存并返回同一个 closePromise 且双组回收", { timeout: 60_000 }, async (t) => {
  const f = compileFixture(21);
  const session = await startJdbProcess({
    helperLaunch: f.helperLaunch,
    targetLaunch: f.targetLaunch,
  });
  const helperPgid = session.helper.pgid;
  const targetPgid = session.target.pid;
  t.after(() => { session.closeSync("cleanup"); });
  assert.equal(session.closed, false);
  // race 的临时 error 监听已在 finally 成对移除：只剩常驻 error 兜底监听
  assert.equal(session.target.listenerCount("error"), 1, `race error 监听未清理干净：${session.target.listenerCount("error")}`);

  assert.equal((await session.call("state")).state, "ready");
  const p1 = session.close();
  const p2 = session.close();
  assert.equal(p1, p2, "重复/并发调用 close() 必须返回严格同一个 closePromise 引用");
  assert.ok(p1 instanceof Promise);
  await p1;
  assert.equal(session.closed, true);
  assert.equal(await session.close(), undefined, "已 settle 后 close() 仍返回同一 promise，await 结果为 undefined");
  await waitUntil(() => !groupAlive(helperPgid) && !groupAlive(targetPgid), 5000, "helper 与 target 两个进程组都必须回收");
  assert.equal(groupAlive(helperPgid), false);
  assert.equal(groupAlive(targetPgid), false);
  assert.deepEqual(f.helperPids(), []);
});

// ============================ Item 2：jdb/server.mjs stop 在途禁止 start/restart 交错误导成功 ============================

test("jdb/server.mjs：stop 在途时 start/restart 同步拒绝绝不返回误导 ready、adapter 不被误拉；并发 stop 共享结果；adapterEpoch 保留", { timeout: 30_000 }, async (t) => {
  const fxBase = makeTempDir("zc-jdb-stop-race-");
  const classes = join(fxBase, "classes");
  mkdirSync(classes, { recursive: true });
  const hdr = Buffer.alloc(10);
  hdr.writeUInt32BE(0xcafebabe, 0);
  hdr.writeUInt16BE(65, 6);
  writeFileSync(join(classes, "Demo.class"), hdr);
  const startArgs = { runtime: "external", mainClass: "Demo", classPath: [classes] };

  const closeGate = { promise: null, resolve: null };
  closeGate.promise = new Promise((r) => { closeGate.resolve = r; });
  let adapterCalls = 0;
  const made = [];
  const server = createJdbServer({
    workspace: fxBase,
    availability: { external: { installed: true, enabled: true, version: "21" } },
    adapters: {
      external: async () => {
        adapterCalls += 1;
        const my = adapterCalls;
        const inst = {
          events: [],
          closeCalls: 0,
          async call(action) { return action === "state" ? { state: "ready" } : {}; },
          async readOutput() { return { stdout: "", stderr: "" }; },
          async close() {
            inst.closeCalls += 1;
            if (my === 1) await closeGate.promise; // 第一个会话的 close 挂起，使 stop 停在在途状态
          },
          closeSync() {},
        };
        made.push(inst);
        return inst;
      },
    },
  });
  t.after(() => server.close());

  assert.equal((await server.callTool("jdb_start", startArgs)).isError, false);
  assert.equal(adapterCalls, 1);

  let stop1Done = false;
  const stopP = server.callTool("jdb_stop", {}).then((r) => { stop1Done = true; return r; });
  const stop2P = server.callTool("jdb_stop", {}); // 并发第二个 stop 共享同一收尾
  await sleep(40);
  assert.equal(stop1Done, false, "测试前提：stop 仍在在途未返回");

  // stop 未返回时 start / restart 必须立即明确失败（不得返回 ready 成功，也不得新建适配器）
  const startDuring = await server.callTool("jdb_start", startArgs);
  assert.equal(startDuring.isError, true, `stop 在途 start 不得成功：${startDuring.text}`);
  assert.match(startDuring.text, /正在停止|尚未返回/);
  const restartDuring = await server.callTool("jdb_restart", {});
  assert.equal(restartDuring.isError, true, `stop 在途 restart 不得成功：${restartDuring.text}`);
  assert.match(restartDuring.text, /正在停止|尚未返回/);
  assert.equal(adapterCalls, 1, "stop 在途被拒绝的 start/restart 绝不能触发 adapter 创建新会话");
  assert.equal(server.hasSession(), false);

  closeGate.resolve();
  const [stop1, stop2] = await Promise.all([stopP, stop2P]);
  assert.equal(stop1.isError, false);
  assert.equal(stop2.isError, false);
  assert.deepEqual(JSON.parse(stop1.text), { state: "exited", stopped: true });
  assert.deepEqual(JSON.parse(stop2.text), { state: "exited", stopped: true });

  // stop 返回后立即 start 恢复正常，不被残留 stop 状态卡住
  const afterStart = await server.callTool("jdb_start", startArgs);
  assert.equal(afterStart.isError, false, afterStart.text);
  assert.equal(server.hasSession(), true);
  await server.callTool("jdb_stop", {});

  // 保留 adapterEpoch 防误杀结构核对：WeakMap 标记与 stop 旧代过滤逻辑仍在
  const src = readFileSync(join(import.meta.dirname, "..", "engine", "jdb", "server.mjs"), "utf8");
  assert.ok(src.includes("const adapterEpoch = new WeakMap()") && src.includes("adapterEpoch.get(item)"));
  await server.close();
});

// ============================ Item 6：MITM 伪造 reply 语义小包 OOM / error body / 重复 id 反例 ============================

function int32be(v) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v, 0);
  return b;
}

function frameReply(id, errorCode, body) {
  const len = 11 + body.length;
  const f = Buffer.alloc(len);
  f.writeUInt32BE(len, 0);
  f.writeInt32BE(id, 4);
  f[8] = 0x80;
  f.writeUInt16BE(errorCode, 9);
  body.copy(f, 11);
  return f;
}

/**
 * MITM 假对端：helper 门岗连接 ↔ 本测试真实 JVM actor。
 * 转发全部真实握手/VM_INIT/早期 JDWP 包，只按 plan 伪造指定 reply：
 *  - mode = forgedCount：替换匹配 (cs, cmd) 的首次 reply body 为恶意 count（如 0x7fffffff）的小包；
 *  - mode = errorBody：把匹配 (cs, cmd) 的首次 reply 改成 errorCode=10 但附带非空 body；
 *  - mode = duplicateId：把匹配 (cs, cmd) 的真实 reply 连续发两遍（第二遍即迟到/重复 id）。
 */
function startMitmRogue(port, classesDir, javaBin, name, plan) {
  const state = { name, forged: false, closed: false, actorPid: 0, gateSock: null, srv: null, a2cRawBytes: 0, c2aRawBytes: 0, forgedCountActual: 0 };
  return new Promise((resolve, reject) => {
    const pendingReqs = new Map();
    let actorSock = null;
    let gateSock = null;
    let earlyRaw = [];
    let c2aParseBuf = Buffer.alloc(0);
    let a2cHeadBuf = Buffer.alloc(0);
    let a2cFrameBuf = Buffer.alloc(0);
    let hsA2CDone = false;
    let forgedOnce = false;
    let actor = null;

    // C2A：纯原始字节直写 actor（或缓存到 actorSock 就绪后按序原样写入），另拷贝解析命令 id 表，绝不改写流
    gateSock = createConnection({ host: "127.0.0.1", port });
    state.gateSock = gateSock;
    gateSock.on("error", () => {});
    gateSock.on("data", (chunk) => {
      state.c2aRawBytes += chunk.length;
      // 解析侧拷贝：前 14 字节是 helper 传输握手，跳过后按帧解析 JDI 命令
      c2aParseBuf = Buffer.concat([c2aParseBuf, chunk]);
      if (c2aParseBuf.length >= 14) {
        // 只跳过第一个 14 字节一次
        if (!state.c2aHsSkipped) { c2aParseBuf = c2aParseBuf.subarray(14); state.c2aHsSkipped = true; }
        while (c2aParseBuf.length >= 11) {
          const len = c2aParseBuf.readUInt32BE(0);
          if (len < 11 || len > 1_048_576 || c2aParseBuf.length < len) break;
          const fr = c2aParseBuf.subarray(0, len);
          c2aParseBuf = c2aParseBuf.subarray(len);
          if ((fr[8] & 0xff) === 0x00) pendingReqs.set(fr.readInt32BE(4), { cs: fr[9], cmd: fr[10] });
        }
      }
      if (actorSock && !actorSock.destroyed) {
        actorSock.write(chunk);
      } else {
        earlyRaw.push(Buffer.from(chunk));
      }
    });
    gateSock.on("close", () => {
      state.closed = true;
      try { actorSock?.destroy(); } catch {}
      try { srv.close(); } catch {}
    });

    const drainA2CFrames = () => {
      while (a2cFrameBuf.length >= 11) {
        const len = a2cFrameBuf.readUInt32BE(0);
        if (len < 11 || len > 1_048_576 || a2cFrameBuf.length < len) break;
        const frame = a2cFrameBuf.subarray(0, len);
        a2cFrameBuf = a2cFrameBuf.subarray(len);
        const id = frame.readInt32BE(4);
        const req = pendingReqs.get(id);
        if (req) pendingReqs.delete(id);

        if (!forgedOnce && req && req.cs === plan.cs && req.cmd === plan.cmd && (frame[8] & 0xff) === 0x80) {
          forgedOnce = true;
          state.forged = true;
          state.forgedCountActual += 1;
          if (plan.mode === "forgedCount") {
            const body = plan.arrayOuterTag ? Buffer.concat([Buffer.from([0x4c]), int32be(0x7fffffff)]) : int32be(0x7fffffff);
            gateSock.write(frameReply(id, 0, body));
          } else if (plan.mode === "errorBody") {
            gateSock.write(frameReply(id, 10, Buffer.from([1, 2, 3, 4])));
          } else if (plan.mode === "duplicateId") {
            gateSock.write(frame);
            gateSock.write(frame);
          }
          continue;
        }
        if (!forgedOnce && !gateSock.destroyed) gateSock.write(frame);
      }
    };

    const onActorData = (chunk) => {
      state.a2cRawBytes += chunk.length;
      if (!hsA2CDone) {
        a2cHeadBuf = Buffer.concat([a2cHeadBuf, chunk]);
        if (a2cHeadBuf.length < 14) return;
        gateSock.write(a2cHeadBuf.subarray(0, 14));
        a2cFrameBuf = Buffer.from(a2cHeadBuf.subarray(14));
        a2cHeadBuf = Buffer.alloc(0);
        hsA2CDone = true;
        drainA2CFrames();
      } else {
        a2cFrameBuf = Buffer.concat([a2cFrameBuf, chunk]);
        drainA2CFrames();
      }
    };

    const srv = createNetServer((sock) => {
      actorSock = sock;
      sock.on("error", () => {});
      sock.on("data", onActorData);
      for (const buf of earlyRaw) sock.write(buf);
      earlyRaw = [];
    });
    state.srv = srv;
    srv.listen(0, "127.0.0.1", () => {
      const actorPort = srv.address().port;
      gateSock.once("connect", () => {
        actor = spawn(javaBin, [
          "-Xmx128m",
          `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:${actorPort}`,
          "-cp", classesDir, "LifeTarget",
        ], { stdio: ["ignore", "pipe", "pipe"], detached: true });
        state.actorPid = actor.pid;
        state.actor = actor;
        state.actorExit = null;
        actor.on("exit", (code, sig) => { state.actorExit = { code, sig }; });
        resolve(state);
      });
    });
    setTimeout(() => { if (!state.actor) reject(new Error(`${name} MITM setup timeout`)); }, 10000).unref();
  });
}

for (const major of [17, 21]) {
  test(`pre-nonce 语义门岗（JDK ${major}）：伪造 ClassesBySignature classesCount / Object.GetValues / Array.GetValues count 小包 OOM、error reply 带 body、重复 id 全部被拒且后续正确 nonce 目标 ready`, { timeout: 120_000 }, async (t) => {
    const f = compileFixture(major);
    const javaBin = join(f.bin, "java");
    const helperArgs = f.helperLaunch().args.map((a) => (a === "-Xmx256m" ? "-Xmx192m" : a));
    const helper = new JsonChild(f.helperLaunch().command, helperArgs, { ...f.helperLaunch().options, controlFd: 1, name: `sem-mitm-${major}` });
    const helperPgid = helper.pgid;
    const mitms = [];
    let target = null;
    t.after(async () => {
      for (const m of mitms) {
        try { m.gateSock?.destroy(); } catch {}
        try { m.srv?.close(); } catch {}
        try { killGroupSafe(m.actorPid, "SIGKILL"); } catch {}
        try { m.actor?.kill("SIGKILL"); } catch {}
      }
      if (target) { try { killGroupSafe(target.pid, "SIGKILL"); } catch {} }
      helper.closeSync("cleanup");
    });

    const listening = await helper.call("listen", {}, 10_000);
    const port = listening.port;
    const address = `127.0.0.1:${port}`;

    mitms.push(await startMitmRogue(port, f.classes, javaBin, "ClassesBySignature-count", { cs: 1, cmd: 2, mode: "forgedCount" }));
    mitms.push(await startMitmRogue(port, f.classes, javaBin, "ObjectReference.GetValues-count", { cs: 9, cmd: 2, mode: "forgedCount" }));
    mitms.push(await startMitmRogue(port, f.classes, javaBin, "ArrayReference.GetValues-count", { cs: 13, cmd: 2, mode: "forgedCount", arrayOuterTag: true }));
    mitms.push(await startMitmRogue(port, f.classes, javaBin, "error-reply-with-body", { cs: 1, cmd: 2, mode: "errorBody" }));
    mitms.push(await startMitmRogue(port, f.classes, javaBin, "duplicate-reply-id", { cs: 1, cmd: 2, mode: "duplicateId" }));

    // 给 5 个 MITM 的假门岗 socket 全部先建立 TCP 连接（已按 connect 顺序依次 push，backlog 顺序确定）
    const correctNonce = randomBytes(32).toString("hex");
    const ts = f.targetLaunch(address, correctNonce);
    target = spawn(ts.command, ts.args, { cwd: ts.options.cwd, env: ts.options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });

    const accepted = await helper.call("accept", { targetPid: target.pid, nonce: correctNonce, timeoutMs: 30000 }, 45000);
    assert.equal(accepted.state, "ready", `后续正确 nonce 真目标必须 ready：${JSON.stringify(accepted)}`);
    assert.equal(accepted.port, port);
    assert.equal(accepted.rejectedPeers, mitms.length, `rejected 数量必须与 MITM rogues 数精确一致：${JSON.stringify({ r: accepted.rejectedPeers, n: mitms.length })}`);
    for (const m of mitms) {
      assert.equal(m.forged, true, `攻击脚本 ${m.name} 未伪造：${JSON.stringify({ forged: m.forged, closed: m.closed, c2aBytes: m.c2aBytes, a2cBytes: m.a2cBytes, hsSentToActor: m.hsSentToActor, hsSentToGate: m.hsSentToGate, actorSockConn: m.actorSockConn, actorPid: m.actorPid, hsHex: m.hsHexToActor, a2cRaw: m.a2cRawBytes, c2aRaw: m.c2aRawBytes, actorExit: m.actorExit })}`);
      await waitUntil(() => m.closed, 5000, `${m.name} 门岗连接被 helper 关闭`);
    }

    assert.equal(helper.child.exitCode, null, `helper 不得 OOM 崩溃：${helper.stderr.slice(-600)}`);
    assert.ok(!helper.stderr.includes("OutOfMemoryError"), `不得出现 OutOfMemoryError：${helper.stderr.slice(-800)}`);
    assert.ok(!helper.stderr.includes("ArrayIndexOutOfBoundsException"));
    assert.ok(!helper.stderr.includes(correctNonce));

    // 真目标正常断点调试
    await helper.call("break", { className: "LifeTarget", line: 5 });
    await helper.call("continue");
    const deadline = Date.now() + 10_000;
    let stopped = false;
    while (Date.now() < deadline && !stopped) {
      const st = await helper.call("state");
      if (st.state === "stopped") stopped = true;
      else await sleep(30);
    }
    assert.equal(stopped, true, "真目标必须命中断点");
    await helper.call("continue");
    const exDeadline = Date.now() + 10_000;
    while (Date.now() < exDeadline) {
      const st = await helper.call("state");
      if (st.state === "exited") break;
      if (st.state === "stopped") await helper.call("continue");
      await sleep(30);
    }
    assert.equal((await helper.call("state")).state, "exited");

    await helper.close();
    killGroupSafe(target.pid, "SIGKILL");
    await waitUntil(() => !groupAlive(helperPgid), 5000);
    assert.deepEqual(f.helperPids(), []);
  });
}

// ============================ Item 4 & 6：持久化字符串测试（Latin-1 / UTF-16 emoji / >64KB / 高代理截断）与字段失败不发无界 Value ============================

test("持久化字符串测试（JDK17 与 JDK21）：Latin-1 >64KB、UTF-16 emoji >64KB、切高代理回退一码元、短串原样且连接存活", { timeout: 90_000 }, async (t) => {
  for (const major of [17, 21]) {
    const javaHome = resolveJdkHome(major);
    const java = join(javaHome, "bin", "java");
    const root = makeTempDir(`zc-jdb-str-persist-${major}-`);
    const classes = join(root, "classes");
    mkdirSync(classes, { recursive: true });
    writeFileSync(join(root, "StrPersist.java"), [
      "public class StrPersist {",
      "  public static void main(String[] a) {",
      '    String latinBig = "Z".repeat(150000);',
      '    String utf16Big = "🚀中A".repeat(30000);',
      '    String highSurCut = "x".repeat(2047) + "🚀rest";',
      '    String shortStr = "abc中🚀";',
      "    int done = latinBig.length() + utf16Big.length() + highSurCut.length() + shortStr.length();",
      "    System.out.println(\"STR_DONE=\" + done);",
      "  }",
      "}",
    ].join("\n"));
    execFileSync(join(javaHome, "bin", "javac"), ["--release", "17", "-g", "-d", classes, join(root, "StrPersist.java")]);
    const s = await startJdbProcess({
      helperLaunch: () => ({ command: java, args: ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", JDB_JAR, "ZcodeJdbDriver"], options: { cwd: root, env: process.env } }),
      targetLaunch: (address, nonce) => ({
        command: java,
        args: [`-Dzcode.jdb.nonce=${nonce}`, `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`, "-cp", classes, "StrPersist"],
        options: { cwd: root, env: process.env },
      }),
    });
    t.after(() => s.closeSync("cleanup"));
    try {
      await s.call("break", { className: "StrPersist", line: 7 });
      await s.call("continue");
      await s.waitEvent("stopped", (e) => e.location?.line === 7, 10_000);

      const lat = await s.call("print", { expression: "latinBig" });
      assert.equal(lat.length, 150000);
      assert.equal(lat.truncated, true);
      assert.equal(lat.value, "Z".repeat(2048));

      const u16 = await s.call("print", { expression: "utf16Big" });
      const expectedU16 = "🚀中A".repeat(30000);
      assert.equal(u16.length, expectedU16.length);
      assert.equal(u16.truncated, true);
      assert.ok(u16.value.length <= 2048);
      assert.equal(u16.value, expectedU16.substring(0, u16.value.length), "UTF-16 前缀必须与目标字符串逐码元一致");

      const cut = await s.call("print", { expression: "highSurCut" });
      assert.equal(cut.length, 2047 + 2 + 4, "完整字符长度不变（2053）");
      assert.equal(cut.truncated, true);
      assert.equal(cut.value, "x".repeat(2047), "截断点落在高代理时必须回退一码元，只留 2047 个 x 不带半截代理");
      assert.equal(cut.value.length, 2047);

      const sh = await s.call("print", { expression: "shortStr" });
      assert.equal(sh.length, 6);
      assert.equal(sh.truncated, false);
      assert.equal(sh.value, "abc中🚀");

      // 连接与变量视图仍正常：locals 同样正常返回且不爆帧，继续跑到退出
      const locs = await s.call("locals");
      assert.ok(locs && typeof locs === "object");
      await s.call("continue");
      await s.waitEvent("exited", () => true, 10_000);
      await sleep(80);
      const out = await s.readOutput();
      assert.match(out.stdout, /STR_DONE=/);
    } finally {
      await s.close();
    }
  }
});

const PROBE_JAVA = `
import com.sun.jdi.StringReference;
import com.sun.jdi.ReferenceType;
import com.sun.jdi.Field;
import com.sun.jdi.ArrayReference;
import com.sun.jdi.ByteValue;
import java.lang.reflect.Proxy;
import java.lang.reflect.Method;
import java.util.*;

public class BoundedStringProbe {
  static int unboundedValueCalls = 0;
  static int arrayGetValuesCalls = 0;
  static Field[] fields = new Field[2];

  static Object defaultVal(Class<?> t) {
    if (!t.isPrimitive()) return null;
    if (t == boolean.class) return false;
    if (t == byte.class) return (byte) 0;
    if (t == int.class) return 0;
    return null;
  }

  static void run() throws Exception {
    Method m = ZcodeJdbDriver.class.getDeclaredMethod("putBoundedString", Map.class, StringReference.class, int.class);
    m.setAccessible(true);

    for (int sc = 1; sc <= 3; sc++) {
      unboundedValueCalls = 0;
      arrayGetValuesCalls = 0;
      final int scenario = sc;

      ReferenceType rt = (ReferenceType) Proxy.newProxyInstance(
          BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ ReferenceType.class },
          (p, method, a) -> {
            if (method.getName().equals("allFields")) {
              if (scenario == 1) return new ArrayList<Field>();
              Field fVal = (Field) Proxy.newProxyInstance(BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ Field.class },
                  (p1, m1, a1) -> m1.getName().equals("name") ? "value" : defaultVal(m1.getReturnType()));
              Field fCoder = (Field) Proxy.newProxyInstance(BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ Field.class },
                  (p1, m1, a1) -> m1.getName().equals("name") ? "coder" : defaultVal(m1.getReturnType()));
              fields[0] = fVal;
              fields[1] = fCoder;
              return new ArrayList<>(Arrays.asList(fVal, fCoder));
            }
            return defaultVal(method.getReturnType());
          });

      ArrayReference arrProxy = (ArrayReference) Proxy.newProxyInstance(
          BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ ArrayReference.class },
          (p, method, a) -> {
            if (method.getName().equals("length")) return 100;
            if (method.getName().equals("getValues")) { arrayGetValuesCalls++; throw new AssertionError("unexpected getValues"); }
            return defaultVal(method.getReturnType());
          });
      ByteValue coderProxy = (ByteValue) Proxy.newProxyInstance(
          BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ ByteValue.class },
          (p, method, a) -> method.getName().equals("value") ? (byte) 7 : defaultVal(method.getReturnType()));

      StringReference sref = (StringReference) Proxy.newProxyInstance(
          BoundedStringProbe.class.getClassLoader(), new Class<?>[]{ StringReference.class },
          (p, method, a) -> {
            if (method.getName().equals("value") && method.getParameterCount() == 0) {
              unboundedValueCalls++;
              throw new AssertionError("UNBOUNDED value() CALLED");
            }
            if (method.getName().equals("referenceType")) return rt;
            if (method.getName().equals("getValue")) {
              if (scenario == 2) throw new RuntimeException("simulated field read failure");
              return a[0] == fields[0] ? arrProxy : coderProxy;
            }
            return defaultVal(method.getReturnType());
          });

      Map<String, Object> out = new HashMap<>();
      m.invoke(null, out, sref, 2048);
      if (!"string unavailable".equals(out.get("value"))) {
        throw new AssertionError("scenario " + sc + " expected string unavailable, got: " + out.get("value"));
      }
      if (unboundedValueCalls != 0) throw new AssertionError("unbounded value() was called: " + unboundedValueCalls);
      if (arrayGetValuesCalls != 0) throw new AssertionError("array getValues called on field failure: " + arrayGetValuesCalls);
    }
    System.out.println("BOUNDED_PROBE_OK");
  }

  public static void main(String[] args) throws Exception { run(); }
}
`;

test("字符串代理桩反例（JDK17 与 JDK21）：字段缺失/字段读取异常/非法 coder 均直接 string unavailable，绝不发出无界 Value 或数组 getValues 请求", { timeout: 60_000 }, async () => {
  for (const major of [17, 21]) {
    const home = resolveJdkHome(major);
    const base = makeTempDir(`zc-str-probe-${major}-`);
    const src = join(base, "BoundedStringProbe.java");
    writeFileSync(src, PROBE_JAVA);
    execFileSync(join(home, "bin", "javac"), ["-cp", JDB_JAR, "-d", base, src]);
    const out = execFileSync(join(home, "bin", "java"), ["-cp", `${JDB_JAR}:${base}`, "BoundedStringProbe"], { encoding: "utf8", timeout: 30_000 });
    assert.match(out, /BOUNDED_PROBE_OK/);
  }
});


// ============================ P2-1：pre-nonce 禁异步事件约束 + ready 切换微窗口回归 ============================

function captureRealVmInitFrameFor(major) {
  const java = join(resolveJdkHome(major), "bin", "java");
  return new Promise((resolve, reject) => {
    let done = false;
    let child = null;
    const srv = createNetServer((sock) => {
      sock.on("error", () => {});
      sock.write("JDWP-Handshake");
      let buf = Buffer.alloc(0);
      sock.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length < 25) return;
        if (buf.subarray(0, 14).toString("utf8") !== "JDWP-Handshake") return;
        const plen = buf.readUInt32BE(14);
        if (buf.length < 14 + plen) return;
        if (done) return;
        done = true;
        try { sock.destroy(); } catch {}
        try { srv.close(); } catch {}
        try { killGroupSafe(child && child.pid); } catch {}
        resolve(Buffer.from(buf.subarray(14, 14 + plen)));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      child = spawn(java, [`-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:${srv.address().port}`, "-version"], { stdio: "ignore", detached: true });
    });
    setTimeout(() => { if (!done) { done = true; try { srv.close(); } catch {} try { killGroupSafe(child && child.pid); } catch {} reject(new Error("capture VM_INIT timeout")); } }, 8000).unref();
  });
}

for (const major of [17, 21]) {
  test(`P2-1 pre-nonce 禁异步/非 reply 帧是有意约束（JDK ${major}）：VM_INIT 后预发非 reply 事件包被拒且后续真目标 ready；ready 后正常事件可通行`, { timeout: 60_000 }, async (t) => {
    const f = compileFixture(major);
    const vmInit = await captureRealVmInitFrameFor(major);
    const helper = new JsonChild(f.helperLaunch().command, f.helperLaunch().args, { ...f.helperLaunch().options, controlFd: 1, name: `p21-gate-${major}` });
    const helperPgid = helper.pgid;
    t.after(() => helper.closeSync("cleanup"));
    let sockRef = null;
    t.after(() => { try { sockRef?.destroy(); } catch {} });

    const listening = await helper.call("listen", {}, 10_000);
    const port = listening.port;
    const address = `127.0.0.1:${port}`;
    const sock = createConnection({ host: "127.0.0.1", port });
    sockRef = sock;
    let got = Buffer.alloc(0);
    let sockClosed = false;
    let sentStage = false;
    sock.on("error", () => {});
    sock.on("close", () => { sockClosed = true; });
    sock.on("data", (c) => {
      got = Buffer.concat([got, c]);
      if (!sentStage && got.length >= 14) {
        sentStage = true;
        // 非 reply 帧：flags=0x00、length=15、cs=64 cmd=100 + 4 字节体（帧长合法，但 pre-nonce 非 reply 必须被拒）
        const fakeEvent = Buffer.alloc(15);
        fakeEvent.writeUInt32BE(15, 0);
        fakeEvent.writeUInt32BE(99, 4);
        fakeEvent[8] = 0x00;
        fakeEvent[9] = 64;
        fakeEvent[10] = 100;
        sock.write(Buffer.concat([Buffer.from("JDWP-Handshake"), vmInit, fakeEvent]));
      }
    });
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error("rogue tcp connect timeout")), 5000);
      sock.once("connect", () => { clearTimeout(tm); resolve(); });
    });
    await sleep(200);

    const correctNonce = randomBytes(32).toString("hex");
    const ts = f.targetLaunch(address, correctNonce);
    const target = spawn(ts.command, ts.args, { cwd: ts.options.cwd, env: ts.options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    target.stderr.on("data", () => {});
    t.after(() => { try { killGroupSafe(target.pid); } catch {} });

    const accepted = await helper.call("accept", { targetPid: target.pid, nonce: correctNonce, timeoutMs: 15000 }, 25000);
    assert.equal(accepted.state, "ready");
    assert.ok(accepted.rejectedPeers >= 1, `预发非 reply 帧的假对端必须被 pre-nonce 拒绝：${JSON.stringify(accepted)}`);
    await waitUntil(() => sockClosed, 5000, "预发非 reply 的 socket 被关闭");

    // 进入 ready 后（SUSPEND_ALL 步进/断点恢复）真实运行期事件允许通过：断点命中并正常跑完
    await helper.call("break", { className: "LifeTarget", line: 5 });
    await helper.call("continue");
    let hitStopped = false;
    for (let i = 0; i < 100 && !hitStopped; i++) {
      const st = await helper.call("state");
      if (st.state === "stopped") hitStopped = true;
      else if (st.state === "exited") break;
      else await sleep(30);
    }
    assert.equal(hitStopped, true, "ready 后 SUSPEND_ALL 断点事件正常通行并停住");

    await helper.close();
    killGroupSafe(target.pid);
    await waitUntil(() => !groupAlive(helperPgid), 5000);
  });
}

test("P2-1 ready 切换突发回归（JDK17 与 JDK21 各 6 轮连续会话）：nonce 门岗刚放开即密集发命令不丢包不误断，且 ready 处无 pending.clear()", { timeout: 90_000 }, async (t) => {
  for (const major of [17, 21]) {
    const f = compileFixture(major);
    for (let round = 0; round < 6; round++) {
      const session = await startJdbProcess({ helperLaunch: f.helperLaunch, targetLaunch: f.targetLaunch });
      t.after(() => session.closeSync("cleanup round"));
      try {
        // ready 刚返回立即并发发出 break / continue / state，让 relay 在语义开关刚关闭后的首批帧压力下跑
        const [br, st0] = await Promise.all([
          session.call("break", { className: "LifeTarget", line: 5 }),
          session.call("state"),
        ]);
        assert.ok(br && typeof br.line === "number");
        assert.equal(st0.state, "ready");
        await session.call("continue");
        await session.waitEvent("stopped", (e) => e.location?.line === 5, 10_000);
        await session.call("continue");
        await session.waitEvent("exited", () => true, 10_000);
        await sleep(40);
        const out = await session.readOutput();
        assert.match(out.stdout, /LIFE_END=21/, `第 ${round} 轮输出不完整：${out.stdout}`);
      } finally {
        await session.close();
      }
      assert.equal(f.helperPids().length, 0);
    }
  }

  const javaSrc = readFileSync(join(import.meta.dirname, "..", "engine", "jdb", "ZcodeJdbDriver.java"), "utf8");
  assert.ok(javaSrc.includes("不要放开为任意事件") && javaSrc.includes("SUSPEND_ALL") && javaSrc.includes("suspend=y"));
  // 取最后一个（ready 安装处）guard.semanticEnabled = false; 到 emit(resultReplyObject 之间检查不含 pending.clear()
  const vmInstallIdx = javaSrc.indexOf("vm = attemptVm;");
  assert.ok(vmInstallIdx > 0);
  const readySyncStart = javaSrc.lastIndexOf("synchronized (this)", vmInstallIdx);
  const readyPart = javaSrc.slice(readySyncStart, vmInstallIdx);
  assert.ok(readyPart.includes("guard.semanticEnabled = false;"), "ready 安装块必须关闭语义开关");
  assert.ok(!readyPart.includes("guard.pending.clear()"), "ready 安装块不得再执行 pending.clear()");
  assert.ok(javaSrc.includes("pr == null") && javaSrc.includes("if (guard.semanticEnabled) throw new IOException(\"unknown duplicate or late reply id\")"));
});

// ============================ VM_START 事件所有权：确定性回归 ============================

test("JDI eventLoop 确定性回归：遗留 VM_START 集合不得被事件泵二次 resume", { timeout: 60_000 }, () => {
  const javaHome = resolveJdkHome(17);
  assert.ok(javaHome, "需要本机 JDK 17");
  const base = makeTempDir("zc-jdi-vmstart-");
  const classes = join(base, "classes");
  mkdirSync(classes, { recursive: true });
  const source = join(import.meta.dirname, "test-fixtures", "JdbVmStartResumeHarness.java");
  execFileSync(join(javaHome, "bin", "javac"), [
    "--release", "17", "--add-modules", "jdk.jdi", "-d", classes, source,
  ], { timeout: 30_000 });
  const output = execFileSync(join(javaHome, "bin", "java"), [
    "--add-modules", "jdk.jdi", "-cp", `${classes}${delimiter}${JDB_JAR}`, "JdbVmStartResumeHarness",
  ], { encoding: "utf8", timeout: 30_000 });
  assert.match(output, /VMStartEvent set\.resume calls=0/);
});

// ============================ P2-3：失败路径 Promise.race 5 秒兜底 timer 清理/unref，不空挂 ============================

test("P2-3 失败路径兜底 timer 不空挂：多次 ENOENT 失败快速返回且活动 Timer 资源数不增加", { timeout: 60_000 }, async () => {
  const f = compileFixture(17);
  const timeoutsBefore = process.getActiveResourcesInfo ? process.getActiveResourcesInfo().filter((r) => r === "Timeout").length : 0;
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) {
    await assert.rejects(startJdbProcess({
      helperLaunch: f.helperLaunch,
      targetLaunch: () => ({ command: join(f.base, "missing-target-exe-999"), args: [], options: { cwd: f.base, env: process.env } }),
      acceptTimeoutMs: 20_000,
    }));
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 15_000, `5 次失败总耗时 ${elapsed}ms 不应异常拖延`);
  await sleep(100);
  const timeoutsAfter = process.getActiveResourcesInfo ? process.getActiveResourcesInfo().filter((r) => r === "Timeout").length : 0;
  assert.ok(timeoutsAfter <= timeoutsBefore, `失败后不得遗留未清 5s Timer：before=${timeoutsBefore} after=${timeoutsAfter}`);

  const pmSrc = readFileSync(join(import.meta.dirname, "..", "engine", "jdb", "process.mjs"), "utf8");
  assert.ok(pmSrc.includes("clearTimeout(timer)"), "process.mjs 必须在 finally 里 clearTimeout");
  assert.ok(pmSrc.includes("timer.unref()"), "兜底 timer 也必须 unref 兜底");
  assert.ok(!pmSrc.includes("Promise.race([session.close(), new Promise"), "不得保留未 clearTimeout 的 Promise.race 裸 timer");
});
