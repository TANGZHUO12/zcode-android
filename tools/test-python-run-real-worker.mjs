import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startPythonBridge } from "../engine/python-bridge.mjs";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { createPdbAdapters, pdbAvailability } from "../engine/pdb/runtimes.mjs";
import { depsRoot } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, NODE_BIN, PDB_WORKER, makeTempDir, pidAlive, resolvePython, sleep, waitUntil,
} from "./lib/debug-test-env.mjs";

// 普通 python_run + 内置 PDB 同场组合链（无任何 stub worker / stub zcode_runner / 假回包 socket）：
// - 普通侧：真实子进程跑 engine/python-worker.py 的 __main__ 主循环，子进程内真实执行 zcode_runner.boot 封存与审计钩子，
//   连入测试侧在 127.0.0.1 启动的生产 startPythonBridge；测试侧 mcp 角色经回环桥发 python_run 核对 stdout/exitCode/后续调用。
// - 调试侧：生产 createPdbServer + createPdbAdapters + pdbAvailability，经同一回环桥的 debug-mcp/ui 协议由测试侧 UI
//   （对应真机 PythonHost 的 UI start 监听角色，Mac 上没有 Kotlin 进程）拉起真实 engine/python-debug-worker.py，
//   同样真实执行 zcode_runner.boot（PYTHONPATH 只指向真实 android/app/src/main/python 包目录，不放任何替身 zcode_runner.py）。
// - Mac 宿主边界（非产品逻辑替身）：Android 的 libzcpython 启动器在 Mac 上对应直接 spawn python3.13 -B <worker脚本>；
//   zcode_runner 的 Chaquopy 目录名映射到本机 CPython 3.13 stdlib 目录，nativeGuard=false（bionic libzcguard 不在 Mac 加载），
//   文件护栏由 zcode_runner 自带审计钩子真实执行（含真实 deny 规则 -> exitCode 126 验证）。

const ROOT = dirname(ENGINE_DIR);
const RUNNER_DIR = join(ROOT, "android", "app", "src", "main", "python");
const NORMAL_WORKER = join(ENGINE_DIR, "python-worker.py");
const PROJECT_PACKAGES = ["py-data", "py-pdf", "py-db", "py-office"];

function parseOutcome(outcome) {
  assert.equal(outcome.isError, false, outcome.text);
  return JSON.parse(outcome.text);
}

/** 与 PythonHost.projectBucketDir / depsRoot 同算法：<home>/.zcode/projects/<hash>。 */
function bucketDirFor(home, workspace) {
  return dirname(depsRoot({ home, cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } }));
}

function putSitePackage(bucketDir, group, moduleName, version) {
  const pkgDir = join(bucketDir, "deps", group, "site-packages", moduleName);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "__init__.py"), `VALUE = ${JSON.stringify(version)}\n`);
}

function connectLoopback(port, token, role) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setEncoding("utf8");
    socket.setNoDelay(true);
    let buffer = "";
    const inbox = [];
    const waiters = [];
    const handlers = new Set();

    const deliver = (msg) => {
      for (const fn of [...handlers]) fn(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        let matched = false;
        try { matched = w.predicate(msg); } catch { /* 忽略谓词异常 */ }
        if (matched) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(msg);
          return;
        }
      }
      inbox.push(msg);
      if (inbox.length > 2000) inbox.shift();
    };

    socket.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try { deliver(JSON.parse(line)); } catch { /* 非 JSON 行忽略 */ }
      }
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      for (const w of waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error(`回环 ${role} 连接已关闭`));
      }
    });

    const api = {
      socket,
      send: (msg) => socket.write(`${JSON.stringify(msg)}\n`),
      close: () => { try { socket.destroy(); } catch { /* 忽略 */ } },
      onMessage: (fn) => { handlers.add(fn); return () => handlers.delete(fn); },
      next: (predicate = () => true, timeoutMs = 10_000, label = "桥消息") => {
        const at = inbox.findIndex((m) => { try { return predicate(m); } catch { return false; } });
        if (at >= 0) return Promise.resolve(inbox.splice(at, 1)[0]);
        return new Promise((res, rej) => {
          const w = { predicate, resolve: res, reject: rej, timer: null };
          w.timer = setTimeout(() => {
            const pos = waiters.indexOf(w);
            if (pos >= 0) waiters.splice(pos, 1);
            rej(new Error(`等待超时：${label}`));
          }, timeoutMs);
          w.timer.unref?.();
          waiters.push(w);
        });
      },
    };

    // 先注册 welcome 等待（同步进入 waiters），再发起 connect/hello，不丢早到消息。
    api.next((m) => m.kind === "welcome", 5000, `${role} welcome`).then(() => resolve(api), reject);
    socket.once("connect", () => socket.write(`${JSON.stringify({ kind: "hello", role, token })}\n`));
    socket.once("error", reject);
  });
}

async function pythonRun(mcp, id, args, timeoutMs = 25_000) {
  mcp.send({ kind: "cmd", id, tool: "python_run", args });
  const reply = await mcp.next((m) => m.kind === "result" && m.id === id, timeoutMs, `python_run ${id}`);
  assert.equal(reply.ok, true, `python_run ${id} 桥返回失败：${JSON.stringify(reply.error)}`);
  assert.ok(reply.result && typeof reply.result === "object", `python_run ${id} 缺 result 对象`);
  return reply.result;
}

async function continuePdbUntil(server, predicate, maxSteps = 12) {
  for (let step = 0; step < maxSteps; step++) {
    const outcome = await server.callTool("pdb_continue", { timeoutMs: 20_000 });
    const data = outcome.isError ? null : JSON.parse(outcome.text);
    if (data && data.kind === "exited") return { event: data, exited: true };
    if (data && predicate(data)) return { event: data, exited: false };
    assert.equal(outcome.isError, false, outcome.text);
  }
  throw new Error("pdb_continue 超过最大步数仍未到目标状态");
}

function tailText(value, max = 32 * 1024) {
  return value.length > max ? value.slice(-max) : value;
}

test("真实 python-worker.py 主循环 + 真 zcode_runner.boot：回环桥 python_run 多脚本，内置 PDB start/restart/stop 全程普通 worker PID 不变", { timeout: 150_000 }, async (t) => {
  const pythonBin = resolvePython();
  assert.ok(existsSync(pythonBin), `找不到 Python 解释器：${pythonBin}`);
  const cfgProbe = spawnSync(pythonBin, ["-I", "-B", "-c", "import json,sysconfig;print(json.dumps(sysconfig.get_paths()))"], { encoding: "utf8" });
  assert.equal(cfgProbe.status, 0, `读取 Python sysconfig 失败：${cfgProbe.stderr}`);
  const pyPaths = JSON.parse(cfgProbe.stdout);
  const stdlibReal = realpathSync(pyPaths.stdlib);
  const platstdlibReal = realpathSync(pyPaths.platstdlib);
  const nativeDirs = [...new Set([stdlibReal, platstdlibReal])];

  const base = makeTempDir("zc-real-worker-e2e-");
  const appDir = join(base, "app");
  const home = join(appDir, "files", "home");
  const privateDir = join(appDir, "files", "run", "private");
  const runConfigDir = join(appDir, "files", "run");
  const projectsRoot = join(home, ".zcode", "projects");
  const wsRoot = join(home, ".zcode", "workspace");
  const nativeDir = join(base, "native");
  for (const dir of [privateDir, projectsRoot, nativeDir]) mkdirSync(dir, { recursive: true });
  const secretFile = join(privateDir, "secret.txt");
  writeFileSync(secretFile, "bridge-private-secret-must-not-be-readable");

  const projA = join(wsRoot, "proj-a");
  mkdirSync(projA, { recursive: true });
  const projAReal = realpathSync(projA);
  const bucketA = bucketDirFor(home, projAReal);
  putSitePackage(bucketA, "py-data", "same_pkg", "bucket-A-real-v1");

  const makeBootConfig = ({ runDir, siteRoots, nativeLoadRoots, debug = false, ws = null }) => {
    for (const rel of ["chaquopy", "site", "app/files/engine", "mplconfig"]) {
      mkdirSync(join(runDir, rel), { recursive: true });
    }
    return {
      chaquopyDir: join(runDir, "chaquopy"),
      siteDir: join(runDir, "site"),
      appDir: join(runDir, "app"),
      mplConfigDir: join(runDir, "mplconfig"),
      nativeDirs,
      siteRoots,
      nativeLoadRoots,
      projectPackages: PROJECT_PACKAGES,
      nativeGuard: false,
      ...(debug ? { siteRootsAreBuckets: true, debugWorkspace: ws } : {}),
      rules: [
        { path: appDir, mode: "rw" },
        { path: home, mode: "rw" },
        { path: join(runDir, "chaquopy"), mode: "ro" },
        { path: join(runDir, "site"), mode: "ro" },
        ...nativeDirs.map((p) => ({ path: p, mode: "ro" })),
        { path: "/dev", mode: "rw" },
        { path: privateDir, mode: "deny" },
      ],
    };
  };

  const bridge = await startPythonBridge({ home, nodeBin: NODE_BIN, engineDir: ENGINE_DIR, log: () => {} });

  const normalWorkers = [];
  const debugWorkers = [];
  const uiErrors = [];
  let ui = null;
  let mcp = null;
  let pdbServer = null;

  t.after(async () => {
    try { if (pdbServer) await pdbServer.close("test teardown"); } catch { /* 尽力收尾 */ }
    if (mcp) mcp.close();
    if (ui) ui.close();
    try { bridge.close(); } catch { /* 忽略 */ }
    await sleep(200);
    for (const item of [...normalWorkers, ...debugWorkers]) {
      try { process.kill(-item.child.pid, "SIGKILL"); } catch { /* 已退出 */ }
      try { item.child.kill("SIGKILL"); } catch { /* 已退出 */ }
    }
    await sleep(100);
    try { rmSync(base, { recursive: true, force: true }); } catch { /* 临时目录清理尽力而为 */ }
  });

  try {
    // 1. 测试侧 UI 角色（对应 PythonHost 的桥 ui 监听）：按桥 start 下发参数拉起真实 worker 脚本。
    ui = await connectLoopback(bridge.port, bridge.uiToken, "ui");
    ui.onMessage((msg) => {
      if (!msg || msg.kind !== "start") return;
      try {
        if (msg.role === "python") {
          assert.equal(msg.workerToken, bridge.pythonWorkerToken, "普通 worker start 必须下发 pythonWorkerToken");
          assert.notEqual(msg.workerToken, bridge.token, "普通 worker 不得拿 uiToken 启动");
          if (normalWorkers.length > 0) return; // PythonHost 单实例：已拉起普通 worker 时不重复起
          const configPath = join(runConfigDir, "python-config.json");
          const normalTmp = join(home, ".zcode", "tmp");
          mkdirSync(normalTmp, { recursive: true });
          mkdirSync(dirname(configPath), { recursive: true });
          writeFileSync(configPath, JSON.stringify(makeBootConfig({
            runDir: join(base, "run-normal"),
            siteRoots: [projectsRoot],
            nativeLoadRoots: [projectsRoot],
          })));
          const child = spawn(pythonBin, ["-B", NORMAL_WORKER], {
            cwd: base,
            env: {
              ...process.env,
              HOME: home,
              TMPDIR: normalTmp,
              PYTHONDONTWRITEBYTECODE: "1",
              PYTHONPATH: RUNNER_DIR,
              ZCODE_PY_CONFIG: configPath,
              ZCODE_PY_BRIDGE_PORT: String(msg.workerPort),
              ZCODE_PY_BRIDGE_TOKEN: msg.workerToken,
              ZCODE_PY_MEMORY_KB: "1048576",
              ZCODE_PY_TIMEOUT_MS: "60000",
              ZCODE_PY_MAX_TIMEOUT_MS: "300000",
            },
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          });
          const rec = { child, pid: child.pid, configPath, logs: "", exitCode: null, signalCode: null };
          child.stdout.on("data", (c) => { rec.logs = tailText(rec.logs + c.toString("utf8")); });
          child.stderr.on("data", (c) => { rec.logs = tailText(rec.logs + c.toString("utf8")); });
          child.on("exit", (code, sig) => { rec.exitCode = code; rec.signalCode = sig; });
          normalWorkers.push(rec);
          return;
        }

        if (msg.role === "python-debug") {
          assert.equal(msg.workerToken, bridge.debugWorkerToken, "调试 worker start 必须下发 debugWorkerToken");
          assert.ok(typeof msg.requestKey === "string" && msg.requestKey.length >= 32, "调试 start 缺一次性 requestKey");
          const ws = realpathSync(msg.workspace);
          assert.equal(ws, projAReal, "调试 worker 工作区必须是当前项目工作区");
          const bucket = bucketDirFor(home, ws);
          const launchId = `l${debugWorkers.length + 1}-${msg.requestKey.slice(0, 8)}`;
          const libsDir = join(bucket, "python-debug-libs", launchId);
          const tmpDir = join(bucket, "python-debug-tmp", launchId);
          mkdirSync(libsDir, { recursive: true });
          mkdirSync(tmpDir, { recursive: true });
          const configPath = join(runConfigDir, `python-debug-config-${launchId}.json`);
          writeFileSync(configPath, JSON.stringify(makeBootConfig({
            runDir: join(base, `run-debug-${launchId}`),
            siteRoots: [bucket],
            nativeLoadRoots: [bucket],
            debug: true,
            ws,
          })));
          const child = spawn(pythonBin, ["-B", PDB_WORKER], {
            cwd: base,
            env: {
              ...process.env,
              HOME: home,
              TMPDIR: tmpDir,
              PYTHONDONTWRITEBYTECODE: "1",
              PYTHONPATH: RUNNER_DIR,
              ZCODE_PY_CONFIG: configPath,
              ZCODE_PY_BRIDGE_PORT: String(msg.workerPort),
              ZCODE_PY_BRIDGE_TOKEN: msg.workerToken,
              ZCODE_PY_DEBUG_REQUEST_KEY: msg.requestKey,
              ZCODE_PY_DEBUG_LIBS_DIR: libsDir,
              ZCODE_PDB_IDLE_SECONDS: "60",
            },
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          });
          const rec = {
            child, pid: child.pid, ws, bucket, libsDir, tmpDir, configPath, requestKey: msg.requestKey,
            logs: "", exitCode: null, signalCode: null,
          };
          child.stdout.on("data", (c) => { rec.logs = tailText(rec.logs + c.toString("utf8")); });
          child.stderr.on("data", (c) => { rec.logs = tailText(rec.logs + c.toString("utf8")); });
          child.on("exit", (code, sig) => { rec.exitCode = code; rec.signalCode = sig; });
          debugWorkers.push(rec);
        }
      } catch (error) {
        uiErrors.push(String(error?.stack || error));
      }
    });

    mcp = await connectLoopback(bridge.port, bridge.mcpToken, "mcp");

    const dumpLogs = () => [
      ...normalWorkers.map((w) => `normal pid=${w.pid} exit=${w.exitCode}:\n${w.logs}`),
      ...debugWorkers.map((w) => `debug pid=${w.pid} exit=${w.exitCode}:\n${w.logs}`),
    ].join("\n");

    try {
      // ── A1. 第一段真实用户脚本：触发桥经 ui start 拉起真 python-worker.py 并 boot 封存 ──
      const code1 = [
        "import os, sys, json, hashlib",
        "payload = hashlib.sha256(b'real-worker-payload').hexdigest()[:16]",
        "with open('run1-state.txt', 'w', encoding='utf-8') as f:",
        "    f.write('saved:' + payload)",
        "import same_pkg",
        "stdin_val = sys.stdin.read()",
        "print('SCRIPT1_OK=' + payload)",
        "print('BUCKET_PKG=' + same_pkg.VALUE)",
        "print('ARGV=' + json.dumps(sys.argv[1:], ensure_ascii=False))",
        "print('STDIN=' + stdin_val)",
        "print('PID=' + str(os.getpid()))",
        "print('TOKEN_ENV_CLEAN=' + str('ZCODE_PY_BRIDGE_TOKEN' not in os.environ and 'ZCODE_PY_BRIDGE_PORT' not in os.environ))",
        "try:",
        "    import zcode_runner",
        "    print('RUNNER_IMPORT_LEAK')",
        "except ImportError:",
        "    print('RUNNER_SEALED=1')",
        "try:",
        "    import ctypes",
        "    print('CTYPES_IMPORT_LEAK')",
        "except ImportError:",
        "    print('CTYPES_BLOCKED=1')",
        "",
      ].join("\n");
      const r1 = await pythonRun(mcp, "real-run-1", { code: code1, cwd: projAReal, args: ["alpha", "beta 2"], stdin: "stdin-from-test", timeoutMs: 20_000 }, 45_000);
      assert.equal(normalWorkers.length, 1, `第一段脚本后应恰好拉起 1 个普通 worker：${dumpLogs()}`);
      const normalWorker = normalWorkers[0];
      const normalPid = normalWorker.pid;
      assert.equal(r1.exitCode, 0, `脚本 1 exitCode 非 0：stderr=${r1.stderr}\nworker logs=${normalWorker.logs}`);
      assert.equal(r1.stderr, "", `脚本 1 stderr 应空：${r1.stderr}`);
      const lines1 = r1.stdout.trim().split("\n");
      const expectedDigest1 = spawnSync(pythonBin, ["-I", "-c", "import hashlib;print(hashlib.sha256(b'real-worker-payload').hexdigest()[:16])"], { encoding: "utf8" }).stdout.trim();
      assert.ok(lines1.includes(`SCRIPT1_OK=${expectedDigest1}`), `脚本 1 stdout 不符：${r1.stdout}`);
      assert.ok(lines1.includes("BUCKET_PKG=bucket-A-real-v1"), `脚本 1 未导入项目桶包：${r1.stdout}`);
      assert.ok(lines1.includes('ARGV=["alpha", "beta 2"]'), `脚本 1 argv 不符：${r1.stdout}`);
      assert.ok(lines1.includes("STDIN=stdin-from-test"), `脚本 1 stdin 不符：${r1.stdout}`);
      assert.ok(lines1.includes(`PID=${normalPid}`), `脚本必须在真 python-worker.py 进程内执行（期望 PID ${normalPid}）：${r1.stdout}`);
      assert.ok(lines1.includes("TOKEN_ENV_CLEAN=True"), `桥 token/port 环境变量未擦除：${r1.stdout}`);
      assert.ok(lines1.includes("RUNNER_SEALED=1") && !lines1.includes("RUNNER_IMPORT_LEAK"), `真 boot 封存后 zcode_runner 应不可再 import：${r1.stdout}`);
      assert.ok(lines1.includes("CTYPES_BLOCKED=1") && !lines1.includes("CTYPES_IMPORT_LEAK"), `真 boot 封存后 ctypes 应被拦：${r1.stdout}`);
      assert.match(normalWorker.logs, /zcode-python-worker: boot 完成，\d+ ms：\{/, `worker 日志必须记录真实 zcode_runner.boot 完成：${normalWorker.logs}`);
      assert.deepEqual(uiErrors, [], `UI start 处理出现断言异常：${uiErrors}`);

      // ── A2. 第二段真实用户脚本：读上一段写的文件、继续计算、仍同一普通 worker 进程 ──
      const code2 = [
        "import os",
        "saved = open('run1-state.txt', encoding='utf-8').read()",
        "nums = [n * n for n in range(5)]",
        "print('SCRIPT2_READ=' + saved)",
        "print('SCRIPT2_SUM=' + str(sum(nums)))",
        "print('PID=' + str(os.getpid()))",
        "",
      ].join("\n");
      const r2 = await pythonRun(mcp, "real-run-2", { code: code2, cwd: projAReal }, 25_000);
      assert.equal(r2.exitCode, 0, `脚本 2 失败：${r2.stderr}`);
      assert.ok(r2.stdout.includes(`SCRIPT2_READ=saved:${expectedDigest1}`), `脚本 2 没读到脚本 1 落盘结果：${r2.stdout}`);
      assert.ok(r2.stdout.includes("SCRIPT2_SUM=30"), `脚本 2 计算结果不对：${r2.stdout}`);
      assert.ok(r2.stdout.includes(`PID=${normalPid}`), `脚本 2 应复用同一普通 worker 进程：${r2.stdout}`);
      assert.equal(normalWorkers.length, 1);

      // ── A3. 非零退出码与真实审计钩子 deny（exitCode 126）后，后续 python_run 仍正常 ──
      const exitSeven = await pythonRun(mcp, "real-run-exit7", { code: "import sys\nprint('BEFORE_EXIT_7')\nsys.exit(7)\n", cwd: projAReal });
      assert.equal(exitSeven.exitCode, 7, `SystemExit(7) 应回 exitCode=7：${JSON.stringify(exitSeven)}`);
      assert.ok(exitSeven.stdout.includes("BEFORE_EXIT_7"));

      const denyRead = await pythonRun(mcp, "real-run-deny", {
        code: `print(open(${JSON.stringify(secretFile)}, encoding='utf-8').read())\n`,
        cwd: projAReal,
      });
      assert.equal(denyRead.exitCode, 126, `读取 deny 目录必须由真审计钩子判 PermissionError -> exitCode=126：${JSON.stringify(denyRead)}`);
      assert.match(denyRead.stderr, /文件访问范围/, `deny stderr 应来自 zcode_runner 审计钩子：${denyRead.stderr}`);
      assert.ok(!denyRead.stdout.includes("bridge-private-secret"), "deny 规则下绝不能读出秘密内容");

      const run3 = await pythonRun(mcp, "real-run-3", { code: "print('AFTER_NONZERO_OK', 6 * 7)\nimport os\nprint('PID=' + str(os.getpid()))\n", cwd: projAReal });
      assert.equal(run3.exitCode, 0);
      assert.ok(run3.stdout.includes("AFTER_NONZERO_OK 42"));
      assert.ok(run3.stdout.includes(`PID=${normalPid}`));

      // 普通 worker 默认 preload_project_libs 的全局 python-libs 目录状态（用于后面核对调试 worker 不污染它）。
      const globalLibsDir = join(home, ".zcode", "python-libs");
      const globalLibsBefore = existsSync(globalLibsDir) ? readdirSync(globalLibsDir).sort() : null;

      // ── A4. 同一测试内启动内置 PDB 会话（真 python-debug-worker.py + 真 zcode_runner.boot）──
      const targetPy = join(projAReal, "target_under_pdb.py");
      const targetLines = [
        "import same_pkg",
        "base_value = 21",
        "print('PDB_TARGET_BEGIN', same_pkg.VALUE)",
        "doubled = base_value * 2",
        "try:",
        "    import zcode_runner",
        "    print('PDB_RUNNER_LEAK')",
        "except ImportError:",
        "    print('PDB_RUNNER_SEALED=1')",
        "print('PDB_TARGET_END', doubled)",
        "",
      ];
      writeFileSync(targetPy, targetLines.join("\n"));
      const bpLine = 4;

      const adapters = createPdbAdapters({
        appDir,
        nativeDir,
        pythonBridge: { port: bridge.port, debugMcpToken: bridge.debugMcpToken },
      });
      pdbServer = createPdbServer({
        workspace: projAReal,
        availability: () => pdbAvailability({ appDir }),
        adapters,
      });

      const started1 = parseOutcome(await pdbServer.callTool("pdb_start", { runtime: "builtin", path: targetPy }));
      assert.equal(started1.state, "ready", JSON.stringify(started1));
      assert.equal(debugWorkers.length, 1, `pdb_start 必须拉起第 1 个真实调试 worker：${dumpLogs()}`);
      const dw1 = debugWorkers[0];
      assert.notEqual(dw1.pid, normalPid, "内置调试 worker 必须是独立于普通 worker 的 OS 进程");
      assert.ok(!/boot 失败|Traceback \(most recent call last\)/.test(dw1.logs), `调试 worker 启动/boot 不得报错：${dw1.logs}`);

      parseOutcome(await pdbServer.callTool("pdb_break", { path: targetPy, line: bpLine }));
      const hit1 = await continuePdbUntil(pdbServer, (ev) => ev.kind === "stopped" && ev.line === bpLine);
      assert.equal(hit1.exited, false, JSON.stringify(hit1.event));
      assert.equal(hit1.event.line, bpLine, JSON.stringify(hit1.event));
      const locals1 = parseOutcome(await pdbServer.callTool("pdb_locals"));
      assert.equal(locals1.base_value?.value, 21, `pdb_locals 应读到真实局部变量 base_value=21：${JSON.stringify(locals1)}`);

      // PDB 停在断点时，普通 python_run 立即在普通 worker 上返回正确结果。
      const duringPdb = await pythonRun(mcp, "normal-during-pdb", { code: "import os\nprint('NORMAL_DURING_PDB', 123 + 456, os.getpid())\n", cwd: projAReal }, 10_000);
      assert.equal(duringPdb.exitCode, 0, `调试期间普通 python_run 失败：${duringPdb.stderr}`);
      assert.ok(duringPdb.stdout.includes(`NORMAL_DURING_PDB 579 ${normalPid}`), `调试期间普通脚本应在原普通 worker PID 上跑：${duringPdb.stdout}`);
      assert.equal(pidAlive(normalPid), true);
      assert.equal(pidAlive(dw1.pid), true);

      // ── A5. pdb_restart：调试 worker 换新 PID/新 requestKey，普通 worker PID 不变 ──
      const restarted = parseOutcome(await pdbServer.callTool("pdb_restart", {}));
      assert.equal(restarted.state, "ready", JSON.stringify(restarted));
      await waitUntil(() => debugWorkers.length === 2, 15_000, "pdb_restart 拉起第 2 个全新调试 worker");
      const dw2 = debugWorkers[1];
      assert.notEqual(dw2.pid, dw1.pid, "restart 必须换全新调试 worker 进程");
      assert.notEqual(dw2.requestKey, dw1.requestKey, "restart 必须使用全新 requestKey");
      await waitUntil(() => !pidAlive(dw1.pid), 10_000, "restart 后旧调试 worker 进程退出");
      assert.equal(pidAlive(normalPid), true, "pdb_restart 不得杀掉普通 worker");

      const duringRestart = await pythonRun(mcp, "normal-after-restart", { code: "import os\nprint('NORMAL_AFTER_RESTART', 7 * 8, os.getpid())\n", cwd: projAReal }, 10_000);
      assert.equal(duringRestart.exitCode, 0);
      assert.ok(duringRestart.stdout.includes(`NORMAL_AFTER_RESTART 56 ${normalPid}`));

      // 重放断点后跑到退出，核对调试目标本身真实执行输出（确认调试 worker 也是真解释器真跑脚本）。
      const hitAfterRestart = await continuePdbUntil(pdbServer, (ev) => ev.kind === "stopped" && ev.line === bpLine);
      assert.equal(hitAfterRestart.exited, false, JSON.stringify(hitAfterRestart.event));
      const toExit = await continuePdbUntil(pdbServer, () => false);
      assert.equal(toExit.exited, true, JSON.stringify(toExit.event));
      const outRestart = parseOutcome(await pdbServer.callTool("pdb_output"));
      assert.match(outRestart.stdout, /PDB_TARGET_BEGIN bucket-A-real-v1/);
      assert.match(outRestart.stdout, /PDB_RUNNER_SEALED=1/);
      assert.doesNotMatch(outRestart.stdout, /PDB_RUNNER_LEAK/);
      assert.match(outRestart.stdout, /PDB_TARGET_END 42/);

      // ── A6. pdb_stop：调试 worker 回收、自清理本 launch 目录；普通 worker 不受影响 ──
      const stopped = parseOutcome(await pdbServer.callTool("pdb_stop", {}));
      assert.equal(stopped.stopped, true);
      await waitUntil(() => !pidAlive(dw2.pid), 10_000, "pdb_stop 后调试 worker 退出");
      await waitUntil(
        () => !existsSync(dw2.configPath) && !existsSync(dw2.libsDir) && !existsSync(dw2.tmpDir),
        10_000,
        "调试 worker 退出时自行 NOFOLLOW 清理本 launch config/libs/tmp",
      );
      await pdbServer.close("after builtin stop check");
      pdbServer = null;

      const afterPdbStop = await pythonRun(mcp, "normal-after-pdb-stop", {
        code: "import os\nprint('NORMAL_AFTER_PDB_STOP', os.getpid(), open('run1-state.txt').read())\n",
        cwd: projAReal,
      }, 10_000);
      assert.equal(afterPdbStop.exitCode, 0, `PDB stop 后普通 python_run 失败：${afterPdbStop.stderr}`);
      assert.ok(afterPdbStop.stdout.includes(`NORMAL_AFTER_PDB_STOP ${normalPid} saved:${expectedDigest1}`), afterPdbStop.stdout);
      assert.equal(normalWorker.child.exitCode, null, "普通 worker 全程不得退出");
      assert.equal(normalWorkers.length, 1, "全程普通 worker 只启动过一次、PID 从未变化");
      assert.deepEqual(uiErrors, [], `全流程 UI 回调断言错误：${uiErrors}`);

      const globalLibsAfter = existsSync(globalLibsDir) ? readdirSync(globalLibsDir).sort() : null;
      assert.deepEqual(globalLibsAfter, globalLibsBefore, "调试会话不得改动普通 worker 的全局 python-libs 内容");
      assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")), "不得创建公共 python-libs-debug");
    } catch (error) {
      for (const line of dumpLogs().split("\n")) t.diagnostic(line);
      throw error;
    }
  } finally {
    // t.after 统一做进程/连接/临时目录兜底清理。
  }
});
