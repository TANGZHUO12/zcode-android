import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startPythonBridge } from "../engine/python-bridge.mjs";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { createPdbAdapters } from "../engine/pdb/runtimes.mjs";
import { depsRoot } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, NODE_BIN, PDB_WORKER, makeTempDir, pidAlive, resolvePython, waitUntil,
} from "./lib/debug-test-env.mjs";

// 模拟真机 zcode_runner.boot 的桥前/路径副作用：按 PythonHost 调试配置（siteRootsAreBuckets + projectPackages）
// 只把当前项目桶的 site-packages 插进 sys.path，并替换 sys.stdout/stderr/__main__。
// 真机 Chaquopy 原生预加载与完整封存由 tools/test-python-debug-isolation.py 的真 zcode_runner.boot 子进程补验。
const STUB_RUNNER = `
import importlib, json, os, sys, types

class _Null:
    def write(self, text):
        return len(text)
    def read(self, size=-1):
        return ""
    def flush(self):
        pass

def boot(config_json):
    cfg = json.loads(config_json or "{}")
    packages = cfg.get("projectPackages") or ["py-data", "py-pdf", "py-db", "py-office"]
    added = []
    roots = cfg.get("siteRoots") or []
    for root in roots:
        real_root = os.path.realpath(root)
        if cfg.get("siteRootsAreBuckets"):
            # root 本身就是唯一允许的项目桶目录：只看它的 deps/<允许包组>，不枚举任何上层目录。
            for pkg in packages:
                site = os.path.join(real_root, "deps", pkg, "site-packages")
                if os.path.isdir(site) and site not in sys.path:
                    sys.path.append(site)
                    added.append(site)
        else:
            for bucket in sorted(os.listdir(real_root)):
                for pkg in packages:
                    site = os.path.join(real_root, bucket, "deps", pkg, "site-packages")
                    if os.path.isdir(site) and site not in sys.path:
                        sys.path.append(site)
                        added.append(site)
    importlib.invalidate_caches()
    sys.stdout = sys.__stdout__ = _Null()
    sys.stderr = sys.__stderr__ = _Null()
    sys.stdin = _Null()
    sys.modules["__main__"] = types.ModuleType("__main__")
    return json.dumps({"stubBoot": True, "added": added})
`;

const PROJECT_PACKAGES = ["py-data", "py-pdf", "py-db", "py-office"];

function parseOutcome(outcome) {
  assert.equal(outcome.isError, false, outcome.text);
  return JSON.parse(outcome.text);
}

/** 反复 continue 直到 predicate(stoppedEvent) 为真或会话 exited（不会向 exited 再发 continue）。 */
async function continueUntil(server, prefix, predicate = () => true, maxSteps = 20) {
  for (let step = 0; step < maxSteps; step++) {
    const outcome = await server.callTool(`${prefix}_continue`, {});
    const data = outcome.isError ? null : JSON.parse(outcome.text);
    if (data && data.kind === "exited") return { event: data, exited: true };
    if (data && predicate(data)) return { event: data, exited: false };
    assert.equal(outcome.isError, false, outcome.text);
  }
  throw new Error("continueUntil 超过最大步数仍未到达目标状态");
}

async function runToExit(server) {
  const last = await continueUntil(server, "pdb", () => false);
  assert.equal(last.exited, true, `目标应运行到 exited：${JSON.stringify(last.event)}`);
  const st = parseOutcome(await server.callTool("pdb_state"));
  assert.equal(st.state, "exited");
  assert.equal(st.exit?.code, 0, `目标必须正常退出（code=0）：${JSON.stringify(st.exit)}`);
  const out = parseOutcome(await server.callTool("pdb_output"));
  assert.deepEqual(out.exit, { code: 0, signal: null }, `内置 pdb_output 在桥未关时 exit 也必须给 { code, signal }（与外置一致）：${JSON.stringify(out)}`);
  return out;
}

function connectSimple(port, token, role) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setEncoding("utf8");
    let buffer = "";
    const handlers = new Set();
    socket.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        for (const fn of [...handlers]) fn(msg);
      }
    });
    socket.once("connect", () => socket.write(JSON.stringify({ kind: "hello", role, token }) + "\n"));
    socket.once("error", reject);
    const api = {
      socket,
      onMessage: (fn) => { handlers.add(fn); return () => handlers.delete(fn); },
      send: (msg) => socket.write(JSON.stringify(msg) + "\n"),
    };
    const off = api.onMessage((m) => { if (m.kind === "welcome") { off(); resolve(api); } });
  });
}

/** 与生产 project-deps.mjs 同一算法得到当前工作区的项目桶目录（…/.zcode/projects/<hash>）。 */
function bucketDirFor(home, workspace) {
  return dirname(depsRoot({ home, cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } }));
}

function putSitePackage(bucketDir, group, moduleName, version) {
  const pkgDir = join(bucketDir, "deps", group, "site-packages", moduleName);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "__init__.py"), `VERSION = ${JSON.stringify(version)}\n`);
  return pkgDir;
}

function lstatOrNull(p) {
  try { return lstatSync(p); } catch { return null; }
}

function pathGone(p) {
  return lstatOrNull(p) === null;
}

/** 与 PythonHost.deleteTreeNoFollowLinks 同语义：lstat 逐项判断，软链只 unlink 不进入目标。 */
function rmNoFollow(p) {
  const st = lstatOrNull(p);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    unlinkSync(p);
    return;
  }
  for (const name of readdirSync(p)) rmNoFollow(join(p, name));
  rmdirSync(p);
}

test("内置独立 worker → 桥 → createPdbServer：项目桶包/native隔离、restart 新包/改动生效、新 worker、owner 与并发 stop 安全", { timeout: 120_000 }, async (t) => {
  const base = makeTempDir("zc-builtin-pdb-e2e-");
  const home = join(base, "home");
  const wsRoot = join(home, ".zcode", "workspace");
  const stubDir = join(base, "stub");
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(join(stubDir, "zcode_runner.py"), STUB_RUNNER);

  // broker 验证工作区的真实落点：<home>/.zcode/workspace 下正好一层真实目录。
  const projA = join(wsRoot, "proj-a");
  const projB = join(wsRoot, "proj-b");
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });
  const bucketA = bucketDirFor(home, projA);
  const bucketB = bucketDirFor(home, projB);
  assert.notEqual(bucketA, bucketB, "两个项目必须映射到不同项目桶哈希");
  writeFileSync(join(projA, "helper.py"), "VALUE = 'from-A-v1'\n");
  writeFileSync(join(projB, "helper.py"), "VALUE = 'from-B'\n");

  // 两项目各自真实 site-packages 里的同名小包（内容不同）+ 各自独有包 + 非白名单包组目录。
  putSitePackage(bucketA, "py-data", "same_pkg", "pkg-A-v1");
  putSitePackage(bucketB, "py-data", "same_pkg", "pkg-B");
  putSitePackage(bucketA, "py-data", "only_a_pkg", "only-A");
  putSitePackage(bucketB, "py-data", "only_b_pkg", "only-B");
  putSitePackage(bucketB, "py-demo", "rogue_group_pkg", "rogue-B");

  // 各桶共享库目录放测试 .so（Mac 上 CDLL 会因非 ELF 失败重试但不影响 worker，软链已建立，正好验证链接来源与目录隔离）。
  const libDirA = join(bucketA, "deps", "py-data", "site-packages", "chaquopy", "lib");
  const libDirB = join(bucketB, "deps", "py-data", "site-packages", "chaquopy", "lib");
  mkdirSync(libDirA, { recursive: true });
  mkdirSync(libDirB, { recursive: true });
  writeFileSync(join(libDirA, "libonly_a.so"), "lib-A");
  writeFileSync(join(libDirA, "libcommon.so"), "libcommon-A");
  writeFileSync(join(libDirB, "libonly_b.so"), "lib-B");
  writeFileSync(join(libDirB, "libcommon.so"), "libcommon-B");

  const targetA = join(projA, "main.py");
  const targetB = join(projB, "main.py");
  const targetSource = (ownTag) => {
    const otherTag = ownTag === "a" ? "b" : "a";
    const libCommonPath = ownTag === "a" ? join(libDirA, "libcommon.so") : join(libDirB, "libcommon.so");
    return [
    "import os, sys, tempfile, helper, same_pkg",
    "local = 7",
    "print('HELPER_VALUE=' + helper.VALUE)",
    "print('SAME_PKG_VERSION=' + same_pkg.VERSION)",
    "try:",
    `    import only_${ownTag}_pkg as own_only`,
    "    print('OWN_ONLY=' + own_only.VERSION)",
    "except ModuleNotFoundError:",
    "    print('OWN_ONLY=MISSING')",
    `other = '${otherTag}'`,
    "try:",
    "    __import__('only_' + other + '_pkg')",
    "    print('OTHER_ONLY_VISIBLE=True')",
    "except ModuleNotFoundError:",
    "    print('OTHER_ONLY_VISIBLE=False')",
    "try:",
    "    __import__('rogue_group_pkg')",
    "    print('ROGUE_GROUP_VISIBLE=True')",
    "except ModuleNotFoundError:",
    "    print('ROGUE_GROUP_VISIBLE=False')",
    "try:",
    "    import fresh_install_pkg",
    "    print('FRESH_PKG=' + fresh_install_pkg.VERSION)",
    "except ModuleNotFoundError:",
    "    print('FRESH_PKG=MISSING')",
    "fd, tmp_file = tempfile.mkstemp(prefix='dbg-tmp-', suffix='.txt')",
    `os.write(fd, b'tmp-payload-${ownTag}')`,
    "os.close(fd)",
    "link_src = os.path.join(tempfile.gettempdir(), 'link_helper.py')",
    "if not os.path.lexists(link_src): os.symlink(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'helper.py'), link_src)",
    `if not os.path.lexists(os.path.join(tempfile.gettempdir(), 'link_common.so')): os.symlink(${JSON.stringify(libCommonPath)}, os.path.join(tempfile.gettempdir(), 'link_common.so'))`,
    "print('TMP_ENV_DIR=' + os.path.realpath(os.environ.get('TMPDIR', '')))",
    "print('TMP_DEFAULT_DIR=' + os.path.realpath(tempfile.gettempdir()))",
    "print('TMP_PAYLOAD_FILE=' + os.path.realpath(tmp_file))",
    `print('TMP_PAYLOAD_OK=' + str(open(tmp_file, 'rb').read().decode() == ${JSON.stringify(`tmp-payload-${ownTag}`)}))`,
    "print('PROJECT_SYS_PATH=' + '|'.join([str(x) for x in sys.path if '/.zcode/projects/' in str(x)]))",
    "print('BRIDGE_SECRET_IN_ENV=' + str(any(k in os.environ for k in ('ZCODE_PY_BRIDGE_TOKEN', 'ZCODE_PY_BRIDGE_PORT', 'ZCODE_PY_DEBUG_REQUEST_KEY', 'ZCODE_PY_DEBUG_LIBS_DIR'))))",
    "end = local + 1",
    "",
  ].join("\n");
  };
  writeFileSync(targetA, targetSource("a"));
  writeFileSync(targetB, targetSource("b"));

  const bridge = await startPythonBridge({ home, nodeBin: NODE_BIN, engineDir: ENGINE_DIR, log: () => {} });

  // 普通 worker 用 pythonWorkerToken（不能用 uiToken 冒充普通 worker）。
  const fakeWorkerWithUiToken = new Promise((resolve) => {
    const s = connect({ host: "127.0.0.1", port: bridge.port });
    let gotWelcome = false;
    s.on("data", (c) => { if (String(c).includes('"welcome"')) gotWelcome = true; });
    s.once("connect", () => s.write(JSON.stringify({ kind: "hello", role: "python", token: bridge.token }) + "\n"));
    s.once("close", () => resolve(gotWelcome));
    setTimeout(() => { s.destroy(); resolve(gotWelcome); }, 2000).unref?.();
  });
  assert.equal(await fakeWorkerWithUiToken, false, "uiToken 不能冒充普通 python worker");

  const ui = await connectSimple(bridge.port, bridge.token, "ui");
  const normalWorker = await connectSimple(bridge.port, bridge.pythonWorkerToken, "python");
  const mcpNormal = await connectSimple(bridge.port, bridge.mcpToken, "mcp");
  const normalOff = normalWorker.onMessage((m) => {
    if (m.kind === "cmd" && m.tool === "python_run") {
      normalWorker.send({ kind: "result", id: m.id, ok: true, result: { stdout: "normal-run-ok\n", exitCode: 0 } });
    }
  });

  const spawnedWorkers = [];
  const workerLogs = new Map();
  const seenRequestKeys = new Set();
  const uiErrors = [];
  const offUi = ui.onMessage((msg) => {
    if (msg.kind !== "start") return;
    try {
      assert.equal(msg.role, "python-debug", "普通 python_run 不应触发拉起调试 worker");
      assert.equal(msg.workerToken, bridge.debugWorkerToken, "UI start 下发的必须是调试 worker 专属 token");
      assert.notEqual(msg.workerToken, bridge.token, "UI start 不得下发 uiToken");
      assert.equal(msg.workerPort, bridge.port);
      assert.ok(typeof msg.requestKey === "string" && msg.requestKey.length >= 32);
      assert.ok(!seenRequestKeys.has(msg.requestKey), "每一波调试启动必须使用从未用过的 requestKey");
      seenRequestKeys.add(msg.requestKey);

      const ws = realpathSync(msg.workspace);
      assert.ok(ws === projA || ws === projB, `worker 启动收到的工作区必须是本会话 broker 工作区之一：${ws}`);
      const bucketDir = bucketDirFor(home, ws);
      const launchId = `launch-${spawnedWorkers.length + 1}-${msg.requestKey.slice(0, 8)}`;
      // 与 PythonHost 一致：libs 软链目录和 TMPDIR 都放在当前项目桶内、按 launch 隔离。
      const libsDir = join(bucketDir, "python-debug-libs", launchId);
      const tmpDir = join(bucketDir, "python-debug-tmp", launchId);
      const configDir = join(base, "run");
      mkdirSync(configDir, { recursive: true });
      mkdirSync(libsDir, { recursive: true });
      mkdirSync(tmpDir, { recursive: true });
      const configPath = join(configDir, `python-debug-config-${launchId}.json`);
      writeFileSync(configPath, JSON.stringify({
        siteRoots: [bucketDir],
        nativeLoadRoots: [bucketDir],
        siteRootsAreBuckets: true,
        debugWorkspace: ws,
        projectPackages: PROJECT_PACKAGES,
      }));

      // 真机 libzcpython 不经 python -I：必须保留 PYTHONPATH 让 zcode_runner 可导入（真实机由 PythonHost 设 PYTHONPATH）。
      const child = spawn(resolvePython(), ["-B", PDB_WORKER], {
        cwd: base,
        env: {
          ...process.env,
          HOME: home,
          TMPDIR: tmpDir,
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONPATH: stubDir,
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
      let logs = "";
      child.stdout.on("data", (c) => { logs += c; });
      child.stderr.on("data", (c) => { logs += c; });
      workerLogs.set(child.pid, () => logs);
      spawnedWorkers.push({ child, pid: child.pid, workspace: ws, bucketDir, libsDir, tmpDir, launchId, configPath });
      // 模拟 PythonHost.watch 在本调试子进程退出时只 NOFOLLOW 清理本 launch 的配置、软链目录与临时目录。
      child.on("exit", () => {
        try {
          rmNoFollow(libsDir);
          rmNoFollow(tmpDir);
          rmNoFollow(configPath);
        } catch { /* 退出清理尽力而为 */ }
      });
    } catch (error) {
      uiErrors.push(String(error?.stack || error));
    }
  });

  t.after(async () => {
    offUi();
    normalOff();
    ui.socket.destroy();
    normalWorker.socket.destroy();
    mcpNormal.socket.destroy();
    bridge.close();
    for (const item of spawnedWorkers) {
      try { process.kill(-item.child.pid, "SIGKILL"); } catch {}
    }
  });

  const assertOnlyBucketInSysPath = (out, bucketDir, otherBucket) => {
    const line = out.stdout.split("\n").find((l) => l.startsWith("PROJECT_SYS_PATH="));
    assert.ok(line, `缺少 PROJECT_SYS_PATH 输出：${out.stdout}`);
    const entries = line.slice("PROJECT_SYS_PATH=".length).split("|").filter(Boolean);
    assert.ok(Array.isArray(entries) && entries.length > 0, "当前项目桶的 site-packages 必须在 sys.path 中");
    for (const p of entries) {
      assert.ok(realpathSync(p).startsWith(realpathSync(bucketDir) + "/"), `sys.path 混入非当前桶路径：${p}`);
      assert.ok(!realpathSync(p).startsWith(realpathSync(otherBucket) + "/"), `sys.path 不得含另一项目桶：${p}`);
    }
  };

  const outFields = (out) => {
    const fields = {};
    for (const line of out.stdout.split("\n")) {
      const at = line.indexOf("=");
      if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1);
    }
    return fields;
  };

  const assertBucketOwnedDirs = (w) => {
    assert.equal(w.bucketDir, realpathSync(w.bucketDir));
    assert.equal(dirname(dirname(w.libsDir)), w.bucketDir, `libsDir 必须在当前项目桶直属子目录下：${w.libsDir}`);
    assert.equal(dirname(dirname(w.tmpDir)), w.bucketDir, `tmpDir 必须在当前项目桶直属子目录下：${w.tmpDir}`);
    assert.ok(w.libsDir.startsWith(w.bucketDir + "/python-debug-libs/"));
    assert.ok(w.tmpDir.startsWith(w.bucketDir + "/python-debug-tmp/"));
  };

  const assertSessionTmp = (out, w, otherBucket, tag) => {
    assertBucketOwnedDirs(w);
    const f = outFields(out);
    const expectedTmp = realpathSync(w.tmpDir);
    assert.equal(f.TMP_ENV_DIR, expectedTmp, `调试 worker 的 TMPDIR 环境变量必须指向本 launch 桶内目录：${out.stdout}`);
    assert.equal(f.TMP_DEFAULT_DIR, expectedTmp, `tempfile.gettempdir() 必须使用本 launch 桶内 TMPDIR：${out.stdout}`);
    assert.ok(expectedTmp.startsWith(w.bucketDir + "/python-debug-tmp/"));
    assert.ok(!expectedTmp.startsWith(otherBucket + "/"), "调试临时目录不得落在另一项目桶下");
    assert.ok(f.TMP_PAYLOAD_FILE.startsWith(expectedTmp + "/"), "目标临时文件必须写在本次 launch 的临时目录里");
    assert.equal(f.TMP_PAYLOAD_OK, "True");
    assert.ok(existsSync(f.TMP_PAYLOAD_FILE), "会话尚未 stop 时临时文件真实存在于本桶临时目录");
    assert.equal(readFileSync(f.TMP_PAYLOAD_FILE, "utf8"), `tmp-payload-${tag}`);
  };

  try {
    // 负例：只给 uiToken（或缺 debugMcpToken）必须 fail closed，不能拿 uiToken 冒充 debug-mcp。
    const badBridgeAdapters = createPdbAdapters({ appDir: base, nativeDir: base, pythonBridge: { port: bridge.port, token: bridge.token } });
    assert.throws(() => badBridgeAdapters.builtin({ workspace: projA, target: targetA, args: [] }), /凭证/);

    const adapters = createPdbAdapters({ appDir: base, nativeDir: base, pythonBridge: { port: bridge.port, debugMcpToken: bridge.debugMcpToken } });
    const avail = { builtin: { installed: true, enabled: true, version: "3.13" }, external: { installed: false, enabled: false } };

    // ── 会话 1：项目 A ──
    const serverA = createPdbServer({ workspace: projA, availability: avail, adapters });
    parseOutcome(await serverA.callTool("pdb_start", { runtime: "builtin", path: targetA }));
    assert.equal(spawnedWorkers.length, 1, "A 第一次启动拉起 1 个调试 worker");
    const w1 = spawnedWorkers[0];
    const worker1Pid = w1.pid;

    // 项目 A 独有共享库链接只出现在本 worker 专属目录，B 的 libonly_b.so 不在；全局 python-libs 从未被写入。
    const links1 = readdirSync(w1.libsDir).sort();
    assert.deepEqual(links1, ["libcommon.so", "libonly_a.so"], `A worker 专属 libs 目录只能有 A 的库：${links1}`);
    assert.ok(readlinkSync(join(w1.libsDir, "libcommon.so")).startsWith(bucketA), "libcommon.so 必须指向项目 A 的库而非 B");
    assertBucketOwnedDirs(w1);
    assert.ok(!existsSync(join(home, ".zcode", "python-libs")), "内置调试 worker 绝不能创建或污染全局 ~/.zcode/python-libs");
    assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")), "公共 ~/.zcode/python-libs-debug 不得再创建");

    const helperPrintLine = targetSource("a").split("\n").findIndex((l) => l.includes("HELPER_VALUE=")) + 1;
    parseOutcome(await serverA.callTool("pdb_break", { path: targetA, line: helperPrintLine }));
    const hitA = await continueUntil(serverA, "pdb", (ev) => ev.kind === "stopped" && ev.line === helperPrintLine);
    assert.equal(hitA.event.line, helperPrintLine, JSON.stringify(hitA.event));

    // 调试期间普通 python_run 秒回。
    const normalReply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("普通 python_run 被调试阻塞超时")), 3000);
      const off = mcpNormal.onMessage((m) => {
        if (m.kind === "result" && m.id === "normal-1") {
          clearTimeout(timer);
          off();
          resolve(m);
        }
      });
      mcpNormal.send({ kind: "cmd", id: "normal-1", tool: "python_run", args: { code: "print('hi')" } });
    });
    assert.equal(normalReply.result.stdout, "normal-run-ok\n");

    const outA = await runToExit(serverA);
    assert.match(outA.stdout, /HELPER_VALUE=from-A-v1/);
    assert.match(outA.stdout, /SAME_PKG_VERSION=pkg-A-v1/, "A 必须导入 A 自己 site-packages 的同名真实包");
    assert.match(outA.stdout, /OWN_ONLY=only-A/);
    assert.match(outA.stdout, /OTHER_ONLY_VISIBLE=False/, "A 不得看到 B 独有的 site-packages 包");
    assert.match(outA.stdout, /ROGUE_GROUP_VISIBLE=False/);
    assert.match(outA.stdout, /FRESH_PKG=MISSING/, "未安装前 fresh_install_pkg 必须不可见");
    const stAfterA = parseOutcome(await serverA.callTool("pdb_state"));
    assert.match(outA.stdout, /BRIDGE_SECRET_IN_ENV=False/, `目标环境必须擦除桥 token/port/requestKey/libsDir：stdout=${outA.stdout} stderr=${outA.stderr} exit=${JSON.stringify(stAfterA.exit || stAfterA.state)}`);
    assertOnlyBucketInSysPath(outA, bucketA, bucketB);
    assert.doesNotMatch(outA.stdout, /pkg-B|from-B/);
    assertSessionTmp(outA, w1, bucketB, "a");

    // owner 保护：A 会话未 stop 时另一个 serverB 不能抢占内置调试槽（不会拉起新 worker）。
    const serverB = createPdbServer({ workspace: projB, availability: avail, adapters });
    const busyStartB = await serverB.callTool("pdb_start", { runtime: "builtin", path: targetB });
    assert.equal(busyStartB.isError, true, `另一调试 MCP 不能抢占活跃 owner：${busyStartB.text}`);
    assert.equal(spawnedWorkers.length, 1, "被拒的跨 owner start 不得拉起额外调试 worker");

    parseOutcome(await serverA.callTool("pdb_stop"));
    await waitUntil(() => !pidAlive(worker1Pid), 8000, "stop 后内置调试 worker 进程退出（桥回收 worker）");
    await waitUntil(() => pathGone(w1.libsDir) && pathGone(w1.tmpDir), 5000, "退出清理只删本 launch 的 libs/tmp 目录");
    // 临时目录里留有指向 helper.py 与 libcommon.so 的软链：NOFOLLOW 清理后项目 .so 与源码逐字节不变，另一桶完全未被写入。
    assert.equal(readFileSync(join(projA, "helper.py"), "utf8"), "VALUE = 'from-A-v1'\n");
    assert.equal(readFileSync(join(libDirA, "libcommon.so"), "utf8"), "libcommon-A");
    assert.equal(readFileSync(join(libDirA, "libonly_a.so"), "utf8"), "lib-A");
    assert.equal(readFileSync(join(bucketA, "deps/py-data/site-packages/same_pkg/__init__.py"), "utf8"), 'VERSION = "pkg-A-v1"\n');
    assert.ok(!existsSync(bucketB + "/python-debug-tmp/") || readdirSync(bucketB + "/python-debug-tmp").length === 0, "B 桶不得有 A 会话临时目录残留");
    assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")), "退出清理后仍无公共 python-libs-debug");

    // ── 修改项目 A 的 helper 与同名人肉包内容后 restart（立即 start 不等额外延时）──
    writeFileSync(join(projA, "helper.py"), "VALUE = 'from-A-v2'\n");
    writeFileSync(join(bucketA, "deps", "py-data", "site-packages", "same_pkg", "__init__.py"), "VERSION = 'pkg-A-v2'\n");
    parseOutcome(await serverA.callTool("pdb_start", { runtime: "builtin", path: targetA }));
    assert.equal(spawnedWorkers.length, 2, "stop 后 start 必须拉起全新 worker 进程");
    assert.notEqual(spawnedWorkers[1].pid, worker1Pid);
    assert.notEqual(spawnedWorkers[1].libsDir, w1.libsDir, "新 worker 的专属 libs 目录不复用旧目录");
    assert.notEqual(spawnedWorkers[1].tmpDir, w1.tmpDir, "新 worker 的临时目录也不复用旧目录");

    parseOutcome(await serverA.callTool("pdb_restart"));
    await waitUntil(() => spawnedWorkers.length === 3, 5000, "pdb_restart 拉起第 3 个全新 worker");
    const wRestart1 = spawnedWorkers[spawnedWorkers.length - 1];
    assert.equal(parseOutcome(await serverA.callTool("pdb_state")).state, "ready");
    const outAfterRestart = await runToExit(serverA);
    assert.match(outAfterRestart.stdout, /HELPER_VALUE=from-A-v2/, "修改 helper 后 restart 读到了旧缓存模块");
    assert.match(outAfterRestart.stdout, /SAME_PKG_VERSION=pkg-A-v2/, "修改项目 site-packages 包后 restart 仍拿到旧内容");
    assertOnlyBucketInSysPath(outAfterRestart, bucketA, bucketB);
    assertSessionTmp(outAfterRestart, wRestart1, bucketB, "a");

    // 新装项目包（在已有 worker boot 之后往本桶 py-data/site-packages 放新包）后 restart：不重启引擎/桥也能 import。
    putSitePackage(bucketA, "py-data", "fresh_install_pkg", "installed-just-now");
    parseOutcome(await serverA.callTool("pdb_restart"));
    await waitUntil(() => spawnedWorkers.length === 4, 5000, "新包安装后 restart 再拉全新 worker");
    const wNewPkg = spawnedWorkers[spawnedWorkers.length - 1];
    const outNewPkg = await runToExit(serverA);
    assert.match(outNewPkg.stdout, /FRESH_PKG=installed-just-now/, `新装项目包在 restart 后不可见：${outNewPkg.stdout}`);
    assertOnlyBucketInSysPath(outNewPkg, bucketA, bucketB);
    assertSessionTmp(outNewPkg, wNewPkg, bucketB, "a");
    // 连续 restart（重复 start）每次都换全新 PID 与全新 requestKey，不复用旧解释器。
    const pidsBefore = spawnedWorkers.map((w) => w.pid);
    parseOutcome(await serverA.callTool("pdb_restart"));
    await waitUntil(() => spawnedWorkers.length === 5, 5000, "重复 restart 仍拉新 worker");
    assert.equal(new Set(spawnedWorkers.map((w) => w.pid)).size, 5, "5 个调试会话/worker 必须是 5 个不同 OS 进程 PID");
    assert.equal(new Set(pidsBefore).size, 4);
    parseOutcome(await serverA.callTool("pdb_stop"));
    await waitUntil(() => spawnedWorkers.slice(1).every((w) => pathGone(w.libsDir) && pathGone(w.tmpDir)), 8000, "A 后续会话退出后各自 launch 目录均只被自身清理");
    assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")), "全程未创建公共 python-libs-debug");
    await serverA.close();

    // ── 换到项目 B：同名 helper 与同名 site-packages 包都是 B 的内容，A 的包/共享库/临时目录完全隔离 ──
    parseOutcome(await serverB.callTool("pdb_start", { runtime: "builtin", path: targetB }));
    const wB = spawnedWorkers[spawnedWorkers.length - 1];
    assert.equal(wB.workspace, projB);
    const linksB = readdirSync(wB.libsDir).sort();
    assert.deepEqual(linksB, ["libcommon.so", "libonly_b.so"], `B worker 专属 libs 目录只能有 B 的库：${linksB}`);
    assert.ok(readlinkSync(join(wB.libsDir, "libcommon.so")).startsWith(bucketB));
    assert.ok(!existsSync(join(home, ".zcode", "python-libs")), "切到项目 B 后仍不得污染全局 python-libs");
    assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")), "切到项目 B 后仍不得创建公共 python-libs-debug");
    assert.ok(wB.libsDir.startsWith(bucketB + "/python-debug-libs/") && wB.tmpDir.startsWith(bucketB + "/python-debug-tmp/"));

    await continueUntil(serverB, "pdb", () => false);
    const outB = parseOutcome(await serverB.callTool("pdb_output"));
    assertSessionTmp(outB, wB, bucketA, "b");
    assert.match(outB.stdout, /HELPER_VALUE=from-B/, `跨项目同名 helper 串了旧模块：${outB.stdout}`);
    assert.match(outB.stdout, /SAME_PKG_VERSION=pkg-B/, `跨项目同名 site-packages 包串了项目 A：${outB.stdout}`);
    assert.match(outB.stdout, /OWN_ONLY=only-B/);
    assert.match(outB.stdout, /OTHER_ONLY_VISIBLE=False/, "B 不得看到 A 独有的 only_a_pkg");
    assert.match(outB.stdout, /ROGUE_GROUP_VISIBLE=False/);
    assert.match(outB.stdout, /BRIDGE_SECRET_IN_ENV=False/);
    assertOnlyBucketInSysPath(outB, bucketB, bucketA);
    assert.doesNotMatch(outB.stdout, /from-A|pkg-A-v|only-A/);

    parseOutcome(await serverB.callTool("pdb_stop"));
    await waitUntil(() => pathGone(wB.libsDir) && pathGone(wB.tmpDir), 5000, "B 会话退出只清理本 launch 目录");
    assert.equal(readFileSync(join(libDirB, "libcommon.so"), "utf8"), "libcommon-B");
    assert.equal(readFileSync(join(projB, "helper.py"), "utf8"), "VALUE = 'from-B'\n");
    assert.ok(!existsSync(join(home, ".zcode", "python-libs-debug")));
    // 并发重复 pdb_stop（同一未关闭 server 上重复调用安全且幂等）：不抛异常、不拉起新 worker。
    const beforeStops = spawnedWorkers.length;
    const [s1, s2] = await Promise.all([serverB.callTool("pdb_stop", {}), serverB.callTool("pdb_stop", {})]);
    assert.equal(s1.isError, false, s1.text);
    assert.equal(s2.isError, false, s2.text);
    assert.equal(spawnedWorkers.length, beforeStops);
    await serverB.close();

    const normalAfter = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("结束后普通 python_run 超时")), 3000);
      const off = mcpNormal.onMessage((m) => {
        if (m.kind === "result" && m.id === "normal-2") {
          clearTimeout(timer);
          off();
          resolve(m);
        }
      });
      mcpNormal.send({ kind: "cmd", id: "normal-2", tool: "python_run", args: { code: "print(1)" } });
    });
    assert.equal(normalAfter.ok, true);
    assert.deepEqual(uiErrors, [], "UI 侧 start 处理不允许吞掉断言异常");
  } catch (error) {
    for (const [pid, getLog] of workerLogs) t.diagnostic(`worker ${pid} logs:\n${getLog()}`);
    throw error;
  }
});
