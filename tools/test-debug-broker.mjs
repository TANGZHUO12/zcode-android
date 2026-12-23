import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { startDebugBroker, verifyDebugProxyIdentity } from "../engine/debug-broker.mjs";
import { DEBUG_BROKER_PORT_ENV, DEBUG_BROKER_TOKEN_ENV, DEBUG_PROC_ROOT_ENV } from "../engine/debug-mcp.mjs";
import { depById, depDir } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, JDB_JAR, NODE_BIN, PDB_DRIVER, groupAlive, makeFakeNativeDir, makeTempDir,
  makeWorkspaceFixture, pidAlive, removeFakeProc, resolveJdkHome, resolvePython, sleep, waitUntil,
  writeFakeProc, writeStatusRss,
} from "./lib/debug-test-env.mjs";

function makeProcFixture(base) {
  const procRoot = join(base, "proc");
  mkdirSync(procRoot, { recursive: true });
  return procRoot;
}

class StdioMcpClient {
  constructor(script, { cwd, env }) {
    this.child = spawn(NODE_BIN, [script], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.child.pid;
    this.stderr = "";
    this.pending = new Map();
    this.nextId = 1;
    this.child.stderr.on("data", (c) => { this.stderr += c.toString("utf8"); });
    this.child.stdout.on("data", () => {});
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
    });
    this.child.once("exit", (code, signal) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`stdio proxy 退出（${signal || code}）stderr=${this.stderr.slice(-500)}`));
      }
      this.pending.clear();
    });
    this.closedByUs = false;
  }

  request(method, params = {}, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时 ${method}；proxy stderr=${this.stderr.slice(-500)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}, timeoutMs = 30_000) {
    const reply = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    if (reply.error) throw new Error(`JSON-RPC error ${reply.error.code}: ${reply.error.message}`);
    return { text: reply.result.content[0].text, isError: Boolean(reply.result.isError) };
  }

  close() {
    this.closedByUs = true;
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    try { this.child.stdin.end(); } catch {}
    try { this.child.kill("SIGKILL"); } catch {}
  }
}

function httpPost(port, token, path, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = httpRequest({
      host: "127.0.0.1", port, path, method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": payload.length },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, body: parsed, raw: text });
      });
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

/** 找到指定工作区里 driver.py 的进程组 ID（leader pid == pgid）。 */
async function findPythonDriverPgids() {
  const out = execFileSync("ps", ["-axo", "pid=,pgid=,command="], { encoding: "utf8" });
  const result = [];
  for (const line of out.split("\n")) {
    if (!line.includes("driver.py") || !line.includes("--workspace")) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+/.exec(line);
    if (m) result.push({ pid: Number(m[1]), pgid: Number(m[2]), line });
  }
  return result;
}

test("verifyDebugProxyIdentity：pid/starttime/cmdline/cwd/软链全部强核验", () => {
  const base = makeTempDir("zc-broker-id-");
  const appDir = join(base, "app");
  const ws = makeWorkspaceFixture(appDir, "ws-1");
  mkdirSync(join(ws, "sub"), { recursive: true });
  const outside = join(base, "outside");
  mkdirSync(outside, { recursive: true });
  const procRoot = makeProcFixture(base);
  const nodeBin = process.execPath;
  const scriptPdb = join(ENGINE_DIR, "pdb", "agent-server.mjs");
  const scriptJdb = join(ENGINE_DIR, "jdb", "agent-server.mjs");
  const expectedScripts = { pdb: scriptPdb, jdb: scriptJdb };

  writeFakeProc(procRoot, 101, { startTime: "5555", cmdline: [nodeBin, scriptPdb], cwd: ws, exe: nodeBin });
  const ok = verifyDebugProxyIdentity({ procRoot, pid: 101, startTime: "5555", kind: "pdb", appDir, expectedScripts, expectedExe: nodeBin });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.workspace, ws);

  // PID 复用（startTime 不符）
  assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 101, startTime: "5556", kind: "pdb", appDir, expectedScripts }).ok, false);
  // 用 pdb 脚本身份请求 jdb 会话（跨 kind）
  assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 101, startTime: "5555", kind: "jdb", appDir, expectedScripts }).ok, false);
  // cwd 非一层 workspace（ws 的子目录 / workspace 根 / 外部）
  for (const badCwd of [join(ws, "sub"), join(appDir, "files", "home", ".zcode", "workspace"), outside]) {
    writeFakeProc(procRoot, 102, { startTime: "1", cmdline: [nodeBin, scriptPdb], cwd: badCwd, exe: nodeBin });
    assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 102, startTime: "1", kind: "pdb", appDir, expectedScripts }).ok, false, `badCwd=${badCwd}`);
  }
  // 带 -e 或多余参数的 cmdline 拒绝
  writeFakeProc(procRoot, 103, { startTime: "1", cmdline: [nodeBin, "-e", "evil", scriptPdb], cwd: ws, exe: nodeBin });
  assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 103, startTime: "1", kind: "pdb", appDir, expectedScripts }).ok, false);
  // exe 指向别的程序
  writeFakeProc(procRoot, 104, { startTime: "1", cmdline: [nodeBin, scriptPdb], cwd: ws, exe: "/bin/sh" });
  assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 104, startTime: "1", kind: "pdb", appDir, expectedScripts, expectedExe: nodeBin }).ok, false);
  // 不存在的 pid
  assert.equal(verifyDebugProxyIdentity({ procRoot, pid: 999999, startTime: "1", kind: "pdb", appDir, expectedScripts }).ok, false);
  void scriptJdb;
});

function setupBrokerEnv(t) {
  const base = makeTempDir("zc-broker-live-");
  const appDir = join(base, "app");
  const nativeDir = join(base, "native");
  const wsA = makeWorkspaceFixture(appDir, "ws-a");
  const wsB = makeWorkspaceFixture(appDir, "ws-b");
  const procRoot = makeProcFixture(base);

  // 真实 external helper 与 fake 原生启动器
  mkdirSync(join(appDir, "files", "cli", "python", "zcode-debug"), { recursive: true });
  copyFileSync(PDB_DRIVER, join(appDir, "files", "cli", "python", "zcode-debug", "driver.py"));
  mkdirSync(join(appDir, "files", "cli", "python", "bin"), { recursive: true });
  writeFileSync(join(appDir, "files", "cli", "python", "bin", "python3.13"), "elf-test-stub");
  mkdirSync(join(appDir, "files", "cli"), { recursive: true });
  writeFileSync(join(appDir, "files", "cli", "registry.json"), JSON.stringify({
    python: { executable: "bin/python3.13", version: "3.13.18", enabled: true },
  }));
  makeFakeNativeDir({
    nativeDir, appDir, python: resolvePython(),
    java21: join(resolveJdkHome(21), "bin", "java"),
    java17: join(resolveJdkHome(17), "bin", "java"),
  });
  // P0-1 项目 JDB 护栏 fail-closed 契约：需要 nativeDir 下非软链普通文件 libzcguard.so，以及 realpath 精确为
  // <appDir>/files/run/guard-rules.json 且含非空 rw 数组的规则文件（macOS 宿主不消费 LD_PRELOAD，路径/权限校验仍真实执行）。
  writeFileSync(join(nativeDir, "libzcguard.so"), "fake-guard-lib-for-mac-host");
  mkdirSync(join(appDir, "files", "run"), { recursive: true });
  writeFileSync(join(appDir, "files", "run", "guard-rules.json"), JSON.stringify({ rw: [appDir] }));

  // 项目 JDK 标记 + libjdwp（供 JDB project 适配器真实走 libzcjava -> 宿主 JDK 17）
  const projectOpts = { home: join(appDir, "files", "home"), cwd: wsA, env: { ZCODE_PROJECT_DIR: wsA } };
  const jdkDir = depDir("jdk", projectOpts);
  mkdirSync(join(jdkDir, "lib"), { recursive: true });
  writeFileSync(join(jdkDir, "lib", "libjdwp.so"), "jdwp-test");
  const dep = depById("jdk");
  writeFileSync(join(jdkDir, ".zcode-dep.json"), JSON.stringify({ version: dep.version, sha256: dep.sha256 }));

  // JDB Demo 类编译进 wsA/classes
  const classes = join(wsA, "classes");
  mkdirSync(classes, { recursive: true });
  writeFileSync(join(wsA, "Demo.java"), [
    "public class Demo {",
    "  public static void main(String[] args) {",
    "    int local = 7;",
    "    System.out.println(local);",
    "  }",
    "}",
    "",
  ].join("\n"));
  execFileSync(join(resolveJdkHome(17), "bin", "javac"), ["--release", "17", "-g", "-d", classes, join(wsA, "Demo.java")]);

  const clients = [];
  const brokers = [];
  t.after(async () => {
    for (const b of brokers) {
      try { await b.close(); } catch {}
    }
    for (const c of clients) c.close();
  });

  async function startBroker(extra = {}) {
    const broker = await startDebugBroker({
      appDir,
      nativeDir,
      engineDir: ENGINE_DIR,
      nodeBin: NODE_BIN,
      env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_NATIVE_DIR: nativeDir },
      procRoot,
      reapIntervalMs: 150,
      rssWatchIntervalMs: 0, // 内存预算用显式 checkMemoryBudget() 确定性触发
      exitHook: false,
      ...extra,
    });
    brokers.push(broker);
    return broker;
  }

  async function startProxy(kind, workspace) {
    const script = join(ENGINE_DIR, kind, "agent-server.mjs");
    const broker = brokers[brokers.length - 1];
    const client = new StdioMcpClient(script, {
      cwd: workspace,
      env: {
        PATH: `${process.env.PATH || ""}`,
        ZCODE_P26_APP_DIR: appDir,
        ZCODE_NATIVE_DIR: nativeDir,
        [DEBUG_BROKER_PORT_ENV]: String(broker.port),
        [DEBUG_BROKER_TOKEN_ENV]: broker.token,
        [DEBUG_PROC_ROOT_ENV]: procRoot,
      },
    });
    writeFakeProc(procRoot, client.pid, {
      startTime: `88${client.pid}`,
      cmdline: [NODE_BIN, script],
      cwd: workspace,
      exe: NODE_BIN,
    });
    clients.push(client);
    return client;
  }

  return { base, appDir, nativeDir, wsA, wsB, procRoot, startBroker, startProxy, clients };
}

test("stdio 代理 + :engine broker 端到端：工具表、拒绝伪造 workspace、token/跨 kind 拒绝、真实 external PDB 适配器全链", { timeout: 60_000 }, async (t) => {
  const h = setupBrokerEnv(t);
  const broker = await h.startBroker();
  const proxy = await h.startProxy("pdb", h.wsA);

  const init = await proxy.request("initialize", {});
  assert.equal(init.result.serverInfo.name, "zcode_pdb");
  const list = await proxy.request("tools/list");
  assert.equal(list.result.tools.length, 16);

  // 代理在不可信 cwd 启动时：broker 也拒绝（不信请求里的 workspace 参数）
  const target = join(h.wsA, "t.py");
  writeFileSync(target, "x = 7\nprint('X=' + str(x))\n");

  // 伪造 workspace 字段进工具 args：schema additionalProperties:false 拒绝
  const forgedArg = await proxy.callTool("pdb_start", { runtime: "external", path: target, workspace: h.wsB });
  assert.equal(forgedArg.isError, true, "工具 args 里塞 workspace 必须被拒");
  // 伪造 workspace 字段进 HTTP 顶层 body：broker 直接 400
  const httpBad = await httpPost(broker.port, broker.token, "/v1/call", {
    kind: "pdb", pid: proxy.pid, startTime: `88${proxy.pid}`, name: "pdb_state", args: {}, workspace: h.wsB,
  });
  assert.equal(httpBad.status, 400);
  // 错 token：401
  const badToken = await httpPost(broker.port, "wrong-token", "/v1/call", {
    kind: "pdb", pid: proxy.pid, startTime: `88${proxy.pid}`, name: "pdb_state", args: {},
  });
  assert.equal(badToken.status, 401);
  // 用 pdb 代理身份冒名请求 kind=jdb：403（cmdline 是 pdb 代理不是 jdb 代理）
  const spoofKind = await httpPost(broker.port, broker.token, "/v1/call", {
    kind: "jdb", pid: proxy.pid, startTime: `88${proxy.pid}`, name: "jdb_state", args: {},
  });
  assert.equal(spoofKind.status, 403);

  // 真走一遍 external PDB（经真实 startExternalPdb + fake libzctool exec 宿主 Python）
  const started = await proxy.callTool("pdb_start", { runtime: "external", path: target });
  assert.equal(started.isError, false, started.text);
  assert.equal(JSON.parse(started.text).state, "ready");
  await proxy.callTool("pdb_break", { path: target, line: 2 });
  await proxy.callTool("pdb_continue"); // ready -> 首行 line 1
  const hit = JSON.parse((await proxy.callTool("pdb_continue")).text);
  assert.equal(hit.line, 2);
  const locals = JSON.parse((await proxy.callTool("pdb_locals")).text);
  assert.equal(locals.x.value, 7);

  // /v1/close 与 /v1/call 同等强核身份：缺 kind、冒用另一 kind、伪造 starttime 都不能关闭会话。
  const closeIdentity = { pid: proxy.pid, startTime: `88${proxy.pid}` };
  const missingKind = await httpPost(broker.port, broker.token, "/v1/close", closeIdentity);
  assert.equal(missingKind.status, 403);
  const wrongKind = await httpPost(broker.port, broker.token, "/v1/close", { ...closeIdentity, kind: "jdb" });
  assert.equal(wrongKind.status, 403);
  const staleTime = await httpPost(broker.port, broker.token, "/v1/close", { ...closeIdentity, kind: "pdb", startTime: "1" });
  assert.equal(staleTime.status, 403);
  assert.equal(broker.activeSessionCount, 1, "伪造关闭请求不得影响现有会话");
  const closed = await httpPost(broker.port, broker.token, "/v1/close", { ...closeIdentity, kind: "pdb" });
  assert.equal(closed.status, 200);
  assert.equal(broker.activeSessionCount, 0, "完整身份关闭后释放并发槽位");
});

test("broker 死代理收割：SIGKILL 代理进程后 broker 按 /proc 死亡回收外部调试进程组", { timeout: 60_000 }, async (t) => {
  const h = setupBrokerEnv(t);
  const broker = await h.startBroker({ reapIntervalMs: 100 });
  const proxy = await h.startProxy("pdb", h.wsA);
  const loop = join(h.wsA, "loop.py");
  writeFileSync(loop, "while True:\n    pass\n");

  assert.equal((await proxy.callTool("pdb_start", { runtime: "external", path: loop })).isError, false);
  assert.equal((await proxy.callTool("pdb_continue")).isError, false);
  const procs = (await findPythonDriverPgids()).filter((p) => p.line.includes(loop));
  assert.ok(procs.length >= 1, "找到正在跑的 driver.py 进程");
  const pgid = procs[0].pgid;
  assert.equal(groupAlive(pgid), true);

  // 杀掉代理模拟异常退出，并模拟内核移除 /proc/<pid>
  proxy.child.kill("SIGKILL");
  removeFakeProc(h.procRoot, proxy.pid);
  await waitUntil(() => !groupAlive(pgid), 10000, "broker 死代理收割必须杀掉外部调试进程组");
  assert.equal(broker.activeSessionCount, 0, "会话结束后释放全局并发槽位");
});

test("broker.closeSync() 在引擎退出路径同步杀掉调试进程组（不等异步 Promise）", { timeout: 60_000 }, async (t) => {
  const h = setupBrokerEnv(t);
  const broker = await h.startBroker();
  const proxy = await h.startProxy("pdb", h.wsA);
  const target = join(h.wsA, "s.py");
  writeFileSync(target, "import time\ntime.sleep(30)\n");
  assert.equal((await proxy.callTool("pdb_start", { runtime: "external", path: target })).isError, false);
  const procs = (await findPythonDriverPgids()).filter((p) => p.line.includes(target));
  assert.ok(procs.length >= 1);
  const pgid = procs[0].pgid;
  assert.equal(groupAlive(pgid), true);
  const originalKill = process.kill;
  const groupKills = [];
  let returned = false;
  process.kill = (pid, signal) => {
    if (pid === -pgid && (signal === "SIGKILL" || signal === 9)) {
      groupKills.push(returned ? "after-return" : "before-return");
    }
    return originalKill.call(process, pid, signal);
  };
  try {
    broker.closeSync();
    returned = true;
  } finally {
    process.kill = originalKill;
  }
  assert.deepEqual(groupKills, ["before-return"], "broker.closeSync 必须在返回前向调试进程组发 SIGKILL");
  await waitUntil(() => !groupAlive(pgid), 5000, "broker.closeSync 后调试进程组完全消失");
});

test("broker 全局并发预算与 RSS 内存预算看门狗真实拦截并给出可读原因", { timeout: 90_000 }, async (t) => {
  // 全局并发 = 1
  {
    const h = setupBrokerEnv(t);
    await h.startBroker({ maxActiveSessions: 1 });
    const pA = await h.startProxy("pdb", h.wsA);
    const pB = await h.startProxy("pdb", h.wsB);
    const tA = join(h.wsA, "a.py");
    const tB = join(h.wsB, "b.py");
    writeFileSync(tA, "x = 1\n");
    writeFileSync(tB, "y = 2\n");
    assert.equal((await pA.callTool("pdb_start", { runtime: "external", path: tA })).isError, false);
    const refused = await pB.callTool("pdb_start", { runtime: "external", path: tB });
    assert.equal(refused.isError, true, "第二个并发会话应该被全局并发预算拒绝");
    assert.match(refused.text, /上限/);
    assert.equal((await pA.callTool("pdb_stop")).isError, false);
    assert.equal((await pB.callTool("pdb_start", { runtime: "external", path: tB })).isError, false);
    await pB.callTool("pdb_stop");
  }

  // 单会话 RSS 预算与全局 RSS 预算（用假 procRoot 的 status VmRSS 确定性触发）
  for (const mode of ["session", "global"]) {
    const h = setupBrokerEnv(t);
    const broker = await h.startBroker(
      mode === "session"
        ? { sessionRssLimitKb: 100 * 1024, maxDebugRssKb: 10_000 * 1024 }
        : { sessionRssLimitKb: 10_000 * 1024, maxDebugRssKb: 100 * 1024 },
    );
    const proxy = await h.startProxy("pdb", h.wsA);
    const target = join(h.wsA, `mem-${mode}.py`);
    writeFileSync(target, "while True:\n    pass\n");
    assert.equal((await proxy.callTool("pdb_start", { runtime: "external", path: target })).isError, false);
    assert.equal((await proxy.callTool("pdb_continue")).isError, false); // 首次停在首行
    const pendingCont = proxy.callTool("pdb_continue", { timeoutMs: 60_000 }); // 长循环中等待恢复
    await sleep(150);
    const procs = (await findPythonDriverPgids()).filter((p) => p.line.includes(target));
    assert.ok(procs.length >= 1);
    const driverPid = procs[0].pid;
    writeStatusRss(h.procRoot, driverPid, 500 * 1024); // 假报 500 MiB RSS
    await broker.checkMemoryBudget();
    const contResult = await pendingCont;
    assert.equal(contResult.isError, true, "内存预算结束时在途 continue 必须失败返回");
    assert.match(contResult.text, /调试预算|内存.*预算/, `模型应看到内存预算结束原因：${contResult.text}`);
    await waitUntil(() => !groupAlive(procs[0].pgid), 8000, `内存预算(${mode})超限时结束会话进程组`);
    assert.equal(broker.activeSessionCount, 0, "预算回收后释放并发槽位");
    assert.equal((await proxy.callTool("pdb_start", { runtime: "external", path: target })).isError, false);
    await proxy.callTool("pdb_stop");
  }
});

test("JDB stdio 代理 + broker + 真实 startProjectJdb 适配器全链（工作区由 broker 从 /proc 算出）", { timeout: 60_000 }, async (t) => {
  const h = setupBrokerEnv(t);
  await h.startBroker();
  const proxy = await h.startProxy("jdb", h.wsA);

  const init = await proxy.request("initialize", {});
  assert.equal(init.result.serverInfo.name, "zcode_jdb");
  assert.equal((await proxy.request("tools/list")).result.tools.length, 16);

  const classes = join(h.wsA, "classes");
  const started = await proxy.callTool("jdb_start", { runtime: "project", mainClass: "Demo", classPath: [classes] });
  assert.equal(started.isError, false, started.text);
  assert.equal(JSON.parse(started.text).state, "ready");
  const bp = await proxy.callTool("jdb_break", { className: "Demo", line: 3 });
  assert.equal(bp.isError, false, bp.text);
  const hit = await proxy.callTool("jdb_continue", { timeoutMs: 15_000 });
  assert.equal(hit.isError, false, hit.text);
  assert.equal(JSON.parse(hit.text).location.line, 3);
  const stopped = await proxy.callTool("jdb_stop");
  assert.equal(stopped.isError, false, stopped.text);
});
