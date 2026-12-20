#!/usr/bin/env node
// GDB 服务的离线端到端验证：用假的 MI2 子进程（tools/test-fixtures/fake-gdb-mi.mjs）冒充 libzcgdb.so，
// 检查真正 spawn 的参数、环境、命令序列、会话生命周期、超时、进程组回收、restart、stdio MCP。
//
//   node tools/test-gdb.mjs
//
// 不碰真机、不需要真的 GDB。守住：
//   1. 固定命令行 $ZCODE_NATIVE_DIR/libzcgdb.so --nx --nh -q --interpreter=mi2 --data-directory=<…>；
//   2. GDB 子进程 LD_PRELOAD 只有 libzcgdbfs.so（绝不 libzcguard），带专用沙箱规则环境变量，不带引擎令牌 / observe / PYTHON*；
//   3. 目标由 GDB 直接 run libzcrun.so -- <argv0> <工作区目标.so> <args…>；目标环境从零构造（护栏规则、HOME、PATH、LC_ALL、
//      固定 LD_LIBRARY_PATH=nativeDir）；auto-load / may-call-functions 关闭；runner 符号被 symbol-file 清掉；
//   4. 断点只认函数名 / 工作区文件:行号（拒裸地址）；print 禁函数调用；memory / source 受限；
//   5. restart 起新 GDB 进程（新 PID）并重放结构化断点，不带任何地址；
//   6. stop / 超时 / 服务关闭 / 信号把 GDB 与从 =thread-group-started 记下的目标 pid/进程组回收；
//      超时/退出后状态正确；单并发；输出上限；失败关闭；
//   7. stdio MCP 只是转发代理；引擎侧 broker 按 /proc 身份/cwd 校验工作区，关闭时回收会话。
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGdbServer } from "../engine/gdb/server.mjs";
import {
  GDB_BROKER_PORT_ENV,
  GDB_BROKER_TOKEN_ENV,
  GDB_PROC_ROOT_ENV,
  GDB_SANDBOX_RULES_ENV,
  GDB_TOOLS,
  validateEmptyInput,
} from "../engine/gdb/protocol.mjs";
import { startGdbBroker, verifyProxyIdentity } from "../engine/gdb/broker.mjs";
import { GDB_SANDBOX_DEFAULT_FILE, parseGdbSandboxRulesText } from "../engine/gdb/sandbox.mjs";
import { isAllowedMiCommand } from "../engine/gdb/mi.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "zcode-gdb-")));
const fixture = fileURLToPath(new URL("./test-fixtures/fake-gdb-mi.mjs", import.meta.url));
const engineDir = fileURLToPath(new URL("../engine/", import.meta.url));
const agentServerPath = join(engineDir, "gdb", "agent-server.mjs");
const tests = [];
const test = (name, body) => tests.push({ name, body });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
};

async function waitUntil(check, timeoutMs = 3000, message = "条件一直不成立") {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(message);
    await delay(30);
  }
}

function makeEnv(name) {
  const base = join(root, name);
  const appDir = join(base, "app");
  const files = join(appDir, "files");
  const workspaceRoot = join(files, "home", ".zcode", "workspace");
  const ws = join(workspaceRoot, "ws-1");
  const ws2 = join(workspaceRoot, "ws-2");
  const nativeDir = join(base, "native");
  const gdbRoot = join(files, "gdb", "18.1");
  const dataDir = join(gdbRoot, "share", "gdb");
  const fakeState = join(base, "fake-state");
  for (const dir of [
    join(ws, "src"),
    join(ws, "build"),
    join(ws2, "build"),
    nativeDir,
    dataDir,
    join(files, "run"),
    join(files, "logs"),
    fakeState,
    join(files, "vault"),
    join(files, "run", "private"),
    join(appDir, "shared_prefs"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  let sourceText = "";
  for (let i = 1; i <= 30; i += 1) sourceText += `${i === 4 ? "  int a = 41;" : i === 5 ? "  int b = 1;" : `// line ${i}`}\n`;
  writeFileSync(join(ws, "src", "main.c"), sourceText);
  writeFileSync(join(ws, "build", "prog.so"), "dummy shared object\n");
  writeFileSync(join(ws2, "build", "other.so"), "dummy shared object 2\n");
  writeFileSync(join(ws2, "other.c"), "int main(void){return 0;}\n");
  writeFileSync(join(ws, "build", "notso.txt"), "nope\n");
  const outside = join(base, "outside.so");
  writeFileSync(outside, "outside\n");
  symlinkSync(join(ws, "build", "prog.so"), join(ws, "build", "link.so"));
  symlinkSync(join(ws, "src", "main.c"), join(ws, "src", "link.c"));
  writeFileSync(join(nativeDir, "libzcgdbfs.so"), "dummy sandbox\n");
  writeFileSync(join(nativeDir, "libzcrun.so"), "dummy runner\n");
  const wrapper = join(nativeDir, "libzcgdb.so");
  writeFileSync(wrapper, [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > "${fakeState}/argv.txt"`,
    `/usr/bin/env > "${fakeState}/env.txt"`,
    `export FAKE_GDB_STATE_DIR="${fakeState}"`,
    `exec "${process.execPath}" "${fixture}" "$@"`,
    "",
  ].join("\n"));
  chmodSync(wrapper, 0o755);
  const guardRules = join(files, "run", "guard-rules.json");
  writeFileSync(guardRules, JSON.stringify({
    rw: [realpathSync(appDir)],
    ro: ["/system"],
    protected: [join(realpathSync(appDir), "shared_prefs")],
    secret: [join(realpathSync(appDir), "shared_prefs"), join(realpathSync(appDir), "files/run/private")],
    log: join(files, "logs", "zcguard.log"),
  }));
  return { base, appDir, files, workspaceRoot, ws, ws2, nativeDir, gdbRoot, dataDir, fakeState, guardRules, outside };
}

function makeServer(env, overrides = {}) {
  return createGdbServer({
    appDir: env.appDir,
    nativeDir: env.nativeDir,
    dataDirectory: env.dataDir,
    guardRulesPath: env.guardRules,
    env: {
      ZCODE_GUARD_RULES: env.guardRules,
      ZCODE_SERVER_AUTH_TOKEN: "engine-secret-token",
      ZCODE_GUARD_MODE: "observe",
      LD_PRELOAD: "/bad/libzcguard.so",
      LD_LIBRARY_PATH: "/bad/lib",
      PYTHONHOME: "/bad/python",
      PYTHONPATH: "/bad/python/lib",
    },
    log: () => {},
    startTimeoutMs: 2500,
    commandTimeoutMs: 2500,
    ...overrides,
  });
}

function readCommands(env) {
  const file = join(env.fakeState, "commands.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function readPids(env) {
  const file = join(env.fakeState, "pids.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(Number);
}

function readEnvFile(env) {
  const text = readFileSync(join(env.fakeState, "env.txt"), "utf8");
  const envMap = {};
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) envMap[line.slice(0, index)] = line.slice(index + 1);
  }
  return envMap;
}

function readArgv(env) {
  return readFileSync(join(env.fakeState, "argv.txt"), "utf8").replace(/\n$/, "").split("\n");
}

function assertCommandsSafe(env) {
  const commands = readCommands(env);
  for (const command of commands) {
    assert.equal(isAllowedMiCommand(command.raw), true, `发了不在白名单里的命令：${command.raw}`);
    assert.ok(!/python|target remote|-target-select|dump |restore |compile|logging/i.test(command.raw), command.raw);
    const console = /-interpreter-exec console "([^"]*)"/.exec(command.raw);
    if (console) assert.ok(["symbol-file", "unset environment", "starti"].includes(console[1]), command.raw);
  }
}

async function call(server, name, args = {}) {
  const outcome = await server.callTool(name, args);
  let json = null;
  if (!outcome.isError) {
    try {
      json = JSON.parse(outcome.text);
    } catch {
      json = null;
    }
  }
  return { ...outcome, json };
}

// ── 1. start：固定命令行 + 专用沙箱 + 目标环境从零构造 ───────────────────────
test("start：固定命令行、LD_PRELOAD 只有 libzcgdbfs.so、目标环境从零构造、直接 run libzcrun.so", async () => {
  const env = makeEnv("start");
  const server = makeServer(env);
  try {
    const outcome = await call(server, "gdb_start", {
      target: join(env.ws, "build", "prog.so"),
      args: ["arg one", 'quote"x', "third"],
      argv0: "prog",
    });
    assert.equal(outcome.isError, false, outcome.text);
    assert.equal(outcome.json.state, "stopped");
    assert.equal(outcome.json.target, "ws-1/build/prog.so");
    assert.equal(outcome.json.argv0, "prog");
    assert.deepEqual(outcome.json.args, ["arg one", 'quote"x', "third"]);
    assert.equal(outcome.json.stop.reason, "signal-received");

    // 固定命令行。
    assert.deepEqual(readArgv(env), [
      "--nx",
      "--nh",
      "-q",
      "--interpreter=mi2",
      `--data-directory=${env.dataDir}`,
      "-iex",
      "set auto-load off",
      "-iex",
      "set may-call-functions off",
    ]);

    // GDB 子进程环境：只有专用沙箱的 LD_PRELOAD；没有 libzcguard、令牌、observe、PYTHON*、LD_LIBRARY_PATH。
    const gdbEnv = readEnvFile(env);
    const sandboxLib = join(env.nativeDir, "libzcgdbfs.so");
    assert.equal(gdbEnv.LD_PRELOAD, sandboxLib);
    assert.ok(!gdbEnv.LD_PRELOAD.includes("libzcguard"));
    const rulesPath = join(env.files, "run", GDB_SANDBOX_DEFAULT_FILE);
    assert.equal(gdbEnv[GDB_SANDBOX_RULES_ENV], rulesPath);
    const rulesText = readFileSync(rulesPath, "utf8");
    assert.ok(rulesText.startsWith("version=1\napp-dir="));
    const rules = parseGdbSandboxRulesText(rulesText, {
      appDir: env.appDir,
      nativeDir: env.nativeDir,
      dataDirectory: env.dataDir,
      workspaceDir: env.ws,
      runner: join(env.nativeDir, "libzcrun.so"),
    });
    assert.ok(rules.allowRead.includes(env.nativeDir));
    assert.ok(rules.allowRead.includes(env.dataDir));
    assert.ok(rules.allowRead.includes(env.ws));
    assert.ok(!rules.allowRead.includes(env.workspaceRoot), "沙箱只放当前目标所在工作区");
    assert.deepEqual(rules.allowExec, [join(env.nativeDir, "libzcrun.so")]);
    assert.ok(!rulesText.includes("\nallow-read=/proc"), "规则里不能写 /proc（原生沙箱单独判自己的 /proc）");
    for (const key of Object.keys(gdbEnv)) {
      assert.ok(!/^PYTHON|^LD_LIBRARY_PATH$|^ZCODE_SERVER|^ZCODE_CLI|^ZCODE_VAULT|^ZCODE_GUARD_MODE$|^ZCODE_GUARD_RULES$/.test(key), `GDB 环境里不该有 ${key}`);
    }
    assert.deepEqual(Object.keys(gdbEnv).filter((key) => key.startsWith("LD_")), ["LD_PRELOAD"]);
    assert.ok(!JSON.stringify(gdbEnv).includes("engine-secret-token"));
    assert.ok(!JSON.stringify(gdbEnv).includes("/bad/"));

    // 发给 GDB 的固定初始化序列和 MI 命令。
    const commands = readCommands(env);
    assertCommandsSafe(env);
    const raws = commands.map((command) => command.raw);
    for (const expected of [
      "-gdb-set confirm off",
      "-gdb-set pagination off",
      "-gdb-set width 0",
      "-gdb-set height 0",
      "-gdb-set breakpoint pending on",
      "-gdb-set startup-with-shell off",
      `-file-exec-file "${join(env.nativeDir, "libzcrun.so")}"`,
      '-interpreter-exec console "symbol-file"',
      '-interpreter-exec console "unset environment"',
      `-environment-cd "${env.ws}"`,
      '-interpreter-exec console "starti"',
    ]) {
      assert.ok(raws.includes(expected), `缺少命令：${expected}\n${raws.join("\n")}`);
    }
    // 丢掉 runner 符号必须在设断点之前（这里先断言初始化顺序；下面断点/继续测试证明 main 落在目标 .so）。
    assert.ok(raws.indexOf('-interpreter-exec console "symbol-file"') > raws.indexOf(`-file-exec-file "${join(env.nativeDir, "libzcrun.so")}"`));
    assert.ok(raws.indexOf('-interpreter-exec console "symbol-file"') < raws.indexOf('-interpreter-exec console "starti"'));
    // 目标环境从零构造：ZCODE_GUARD_RULES / HOME / PATH / LC_ALL + 固定 LD_LIBRARY_PATH=nativeDir。
    const envCommands = raws.filter((raw) => raw.startsWith("-gdb-set environment "));
    assert.equal(envCommands.length, 5);
    const envText = envCommands.join("\n");
    assert.ok(envText.includes(`ZCODE_GUARD_RULES=${env.guardRules}`));
    assert.ok(envText.includes(`HOME=${env.ws}`));
    assert.ok(envText.includes("PATH=/system/bin:/system/xbin"));
    assert.ok(envText.includes("LC_ALL=C"));
    assert.ok(envText.includes(`LD_LIBRARY_PATH=${env.nativeDir}`));
    for (const bad of ["LD_PRELOAD", "LD_LIBRARY_PATH=/bad", "PYTHON", "ZCODE_GUARD_MODE", "ZCODE_SERVER_AUTH_TOKEN", "engine-secret-token", "/bad/", "observe"]) {
      assert.ok(!envText.includes(bad), `目标环境里不该有 ${bad}：\n${envText}`);
    }
    // 直接 run libzcrun.so -- <argv0> <工作区目标.so> <args…>；参数逐个 C 字符串转义。
    const argCommand = raws.find((raw) => raw.startsWith("-exec-arguments "));
    assert.equal(argCommand, `-exec-arguments "--" "prog" "${join(env.ws, "build", "prog.so")}" "arg one" "quote\\"x" "third"`);
    // 没有 libthread_db.so.1 时不设 safe-path、不重新打开 auto-load libthread-db（保持构建默认 /nonexistent 和全局关闭）。
    assert.ok(!raws.some((raw) => raw.includes("auto-load safe-path") || raw.includes("auto-load libthread-db") || raw.includes("libthread-db-search-path")), raws.join("\n"));
    // 没在 files/bin 建 gdb、没有第二条启动路径。
    assert.ok(!raws.some((raw) => raw.includes("files/bin/gdb")));

    const state = await call(server, "gdb_state");
    assert.equal(state.json.active, true);
    assert.equal(state.json.state, "stopped");
  } finally {
    await server.close();
  }
});

test("main 断点：runner（libzcrun.so）自己也有 main 时仍命中目标 .so（symbol-file 丢掉 runner 符号）", async () => {
  const env = makeEnv("runner-main");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") })).isError, false);
    const startCommands = readCommands(env).map((command) => command.raw);
    const execIndex = startCommands.indexOf(`-file-exec-file "${join(env.nativeDir, "libzcrun.so")}"`);
    const dropIndex = startCommands.indexOf('-interpreter-exec console "symbol-file"');
    assert.ok(execIndex >= 0 && dropIndex > execIndex, "加载 runner 之后必须用无参数 symbol-file 丢掉它的符号");
    assert.equal((await call(server, "gdb_break", { location: "main" })).isError, false);
    const continued = await call(server, "gdb_continue");
    assert.equal(continued.isError, false, continued.text);
    assert.equal(continued.json.state, "stopped");
    assert.equal(continued.json.stop.reason, "breakpoint-hit");
    assert.equal(continued.json.stop.frame.file, "src/main.c", "main 必须落在目标 .so 上，不是 runner 的 main（run.c）");
    assert.equal(continued.json.stop.frame.fullname, join(env.ws, "src", "main.c"));
    assert.equal(continued.json.stop.frame.line, 12);
    const all = readCommands(env).map((command) => command.raw);
    assert.ok(all.indexOf('-interpreter-exec console "symbol-file"') < all.findIndex((raw) => raw.startsWith("-break-insert ")));
  } finally {
    await server.close();
  }
});

test("libthread-db 启动顺序：先只对可信 gdbHome/lib 设 auto-load safe-path，再只开 auto-load libthread-db，最后设 search-path", async () => {
  const env = makeEnv("libthread");
  mkdirSync(join(env.gdbRoot, "lib"), { recursive: true });
  writeFileSync(join(env.gdbRoot, "lib", "libthread_db.so.1"), "thread db\n");
  const server = makeServer(env);
  try {
    const started = await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") });
    assert.equal(started.isError, false, started.text);
    const raws = readCommands(env).map((command) => command.raw);
    const libDir = join(env.gdbRoot, "lib");
    const safeCmd = `-gdb-set auto-load safe-path ${libDir}`;
    const onCmd = "-gdb-set auto-load libthread-db on";
    const searchCmd = `-gdb-set libthread-db-search-path ${libDir}`;
    const iSafe = raws.indexOf(safeCmd);
    const iOn = raws.indexOf(onCmd);
    const iSearch = raws.indexOf(searchCmd);
    const iStarti = raws.indexOf('-interpreter-exec console "starti"');
    assert.ok(iSafe >= 0 && iOn > iSafe && iSearch > iOn && iStarti > iSearch, `顺序不对：\n${raws.join("\n")}`);
    assert.equal(raws.filter((raw) => raw === onCmd).length, 1);
    // 不能顺手放开别的 auto-load；全局 off 仍在 argv 里。
    for (const raw of raws) {
      if (!raw.includes("auto-load")) continue;
      assert.ok(raw === safeCmd || raw === onCmd, `不该发出的 auto-load 命令：${raw}`);
    }
    assert.ok(!raws.some((raw) => /local-gdbinit|python-scripts|guile-scripts|scripts-directory|auto-load on|libthread-db off/.test(raw)));
    const argv = readArgv(env);
    const iex = argv.indexOf("-iex");
    assert.ok(iex >= 0 && argv.includes("set auto-load off"), argv.join("\n"));
    assert.deepEqual(readPids(env).length, 1);
    assert.equal((await call(server, "gdb_stop")).isError, false);
  } finally {
    await server.close();
  }
});

test("libthread-db 负例：libthread_db.so.1 是符号链接时不设 safe-path、不打开 libthread-db", async () => {
  const env = makeEnv("libthread-link");
  mkdirSync(join(env.gdbRoot, "lib"), { recursive: true });
  const outside = join(env.base, "thread-db-outside.so");
  writeFileSync(outside, "x");
  symlinkSync(outside, join(env.gdbRoot, "lib", "libthread_db.so.1"));
  const server = makeServer(env);
  try {
    const started = await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") });
    assert.equal(started.isError, false, started.text);
    const raws = readCommands(env).map((command) => command.raw);
    assert.ok(!raws.some((raw) => raw.includes("auto-load safe-path") || raw.includes("auto-load libthread-db") || raw.includes("libthread-db-search-path")));
  } finally {
    await server.close();
  }
});

// ── 2. 断点 ──────────────────────────────────────────────────────────────────
test("断点：函数名 / 文件:行号 / 条件 / 忽略；裸地址和非法语法拒绝且不发 GDB 命令", async () => {
  const env = makeEnv("break");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") })).isError, false);
    const before = readCommands(env).length;
    const symbol = await call(server, "gdb_break", { location: "main", condition: "x > 2", ignore: 3 });
    assert.equal(symbol.isError, false, symbol.text);
    assert.equal(symbol.json.breakpoint.id, "bp-1");
    assert.equal(symbol.json.breakpoint.location, "main");
    assert.equal(symbol.json.breakpoint.condition, "x > 2");
    assert.equal(symbol.json.breakpoint.ignore, 3);
    const afterSymbol = readCommands(env);
    assert.equal(afterSymbol.at(-1).raw, '-break-insert -f -c "x > 2" -i 3 "main"');

    const fileLine = await call(server, "gdb_break", { location: "src/main.c:12" });
    assert.equal(fileLine.isError, false, fileLine.text);
    assert.equal(fileLine.json.breakpoint.id, "bp-2");
    assert.equal(fileLine.json.breakpoint.location, "ws-1/src/main.c:12");
    assert.equal(fileLine.json.breakpoint.file, "ws-1/src/main.c");
    assert.equal(fileLine.json.breakpoint.line, 12);
    assert.equal(readCommands(env).at(-1).raw, `-break-insert -f --source "${join(env.ws, "src", "main.c")}" --line 12`);

    const countBeforeBad = readCommands(env).length;
    for (const location of ["0x401234", "*0x401234", "1234", "main()", "main; shell", "src/../main.c:12", join(env.outside, ":1")]) {
      const bad = await call(server, "gdb_break", { location });
      assert.equal(bad.isError, true, location);
      assert.match(bad.text, /裸地址|断点|工作区|\.\.|符号链接|不存在/, location);
    }
    assert.equal((await call(server, "gdb_break", { location: "main", condition: "helper()" })).isError, true);
    assert.equal((await call(server, "gdb_break", { location: "main", ignore: -1 })).isError, true);
    assert.equal((await call(server, "gdb_break", { location: "main", extra: true })).isError, true);
    assert.equal((await call(server, "gdb_break", { location: join(env.ws, "build", "link.so") + ":1" })).isError, true);
    assert.equal((await call(server, "gdb_break", { location: "src/missing.c:1" })).isError, true);
    writeFileSync(join(env.ws2, "build", "other.so"), "dummy shared object 2\n");
    writeFileSync(join(env.ws2, "other.c"), "int main(void){return 0;}\n");
    assert.equal((await call(server, "gdb_break", { location: join(env.ws2, "other.c") + ":1" })).isError, true);
    assert.equal(readCommands(env).length, countBeforeBad, "被拒的断点不该发任何 GDB 命令");

    const list = await call(server, "gdb_breakpoint_list");
    assert.deepEqual(list.json.breakpoints.map((bp) => bp.id), ["bp-1", "bp-2"]);
    assert.ok(!list.text.includes("0x"), "断点列表不能带地址");

    const deleted = await call(server, "gdb_breakpoint_delete", { id: "bp-1" });
    assert.equal(deleted.isError, false, deleted.text);
    assert.equal(deleted.json.deleted, "bp-1");
    assert.equal(readCommands(env).at(-1).raw, "-break-delete 1");
    assert.deepEqual((await call(server, "gdb_breakpoint_list")).json.breakpoints.map((bp) => bp.id), ["bp-2"]);
    assert.equal((await call(server, "gdb_breakpoint_delete", { id: "bp-1" })).isError, true);
    assert.equal((await call(server, "gdb_breakpoint_delete", { id: "bp-9; shell" })).isError, true);
    assertCommandsSafe(env);
  } finally {
    await server.close();
  }
});

// ── 3. 执行 / 查看 ───────────────────────────────────────────────────────────
test("执行与查看：continue / step / next / finish / backtrace / locals / print / memory / source", async () => {
  const env = makeEnv("run");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") })).isError, false);
    assert.equal((await call(server, "gdb_break", { location: "main" })).isError, false);

    const continued = await call(server, "gdb_continue");
    assert.equal(continued.isError, false, continued.text);
    assert.equal(continued.json.state, "stopped");
    assert.equal(continued.json.stop.reason, "breakpoint-hit");
    assert.equal(continued.json.stop.frame.function, "main");
    assert.equal(continued.json.stop.frame.file, "src/main.c");
    assert.equal(continued.json.stop.frame.line, 12);
    assert.ok(continued.json.output.includes("target: hello"));
    assert.ok(!continued.text.includes("0x7f0000001234"), "停下状态不保存 / 不返回 ASLR 地址");

    const backtrace = await call(server, "gdb_backtrace");
    assert.equal(backtrace.isError, false, backtrace.text);
    assert.equal(backtrace.json.frames.length, 2);
    assert.deepEqual(backtrace.json.frames[0], {
      level: 0, function: "main", file: "src/main.c", fullname: join(env.ws, "src", "main.c"), line: 12,
    });
    assert.ok(!backtrace.text.includes("0x"), "backtrace 不带地址");

    const locals = await call(server, "gdb_locals");
    assert.equal(locals.isError, false, locals.text);
    assert.deepEqual(locals.json.locals, [
      { name: "x", type: "int", value: "42" },
      { name: "name", type: "char *", value: '0x7f0000004567 "hi"' },
    ]);

    const printed = await call(server, "gdb_print", { expression: "a + b" });
    assert.equal(printed.isError, false, printed.text);
    assert.equal(printed.json.expression, "a + b");
    assert.equal(printed.json.value, "3");
    const addressPrint = await call(server, "gdb_print", { expression: "&x" });
    assert.equal(addressPrint.json.value, "0x7f0000008888");

    const countBefore = readCommands(env).length;
    for (const expression of ["foo()", "p->fn(1)", "(fp)(2)", "x = 1", "$pc", "a; shell id", "a\nb"]) {
      const bad = await call(server, "gdb_print", { expression });
      assert.equal(bad.isError, true, JSON.stringify(expression));
    }
    assert.equal(readCommands(env).length, countBefore, "被拒的 print 不该发 GDB 命令");
    const missing = await call(server, "gdb_print", { expression: "missing" });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /No symbol/);

    const memory = await call(server, "gdb_memory", { address: "0x7f0000001234", length: 4 });
    assert.equal(memory.isError, false, memory.text);
    assert.equal(memory.json.hex, "deadbeef");
    assert.equal(memory.json.length, 4);
    assert.equal(memory.json.ascii, "....");
    const memory8 = await call(server, "gdb_memory", { address: "0X7F0000001234", length: 8 });
    assert.equal(memory8.json.hex, "deadbeefcafebabe");
    assert.equal(readCommands(env).at(-1).raw, "-data-read-memory-bytes 0x7f0000001234 8");
    const countBeforeMem = readCommands(env).length;
    for (const args of [{ address: "1234" }, { address: "0x1; shell id" }, { address: "0x1", length: 0 }, { address: "0x1", length: 257 }]) {
      assert.equal((await call(server, "gdb_memory", args)).isError, true, JSON.stringify(args));
    }
    assert.equal(readCommands(env).length, countBeforeMem);

    const source = await call(server, "gdb_source", { file: "src/main.c", line: 4, context: 1 });
    assert.equal(source.isError, false, source.text);
    assert.equal(source.json.file, "ws-1/src/main.c");
    assert.equal(source.json.startLine, 3);
    assert.equal(source.json.endLine, 5);
    assert.ok(source.json.lines.some((line) => line.line === 4 && line.text.includes("int a = 41")));
    const currentSource = await call(server, "gdb_source", {});
    assert.equal(currentSource.isError, false, currentSource.text);
    assert.equal(currentSource.json.line, 12);
    assert.ok(currentSource.json.lines.some((line) => line.line === 12));
    for (const args of [{ file: "src/link.c", line: 1 }, { file: "src/../src/main.c", line: 1 }, { file: join(env.outside), line: 1 }, { file: join(env.ws2, "other.c"), line: 1 }, { file: "src/main.c", line: 999 }]) {
      assert.equal((await call(server, "gdb_source", args)).isError, true, JSON.stringify(args));
    }

    const step = await call(server, "gdb_step");
    assert.equal(step.isError, false, step.text);
    assert.equal(step.json.stop.reason, "end-stepping-range");
    assert.equal(step.json.stop.frame.line, 13);
    const next = await call(server, "gdb_next");
    assert.equal(next.isError, false, next.text);
    assert.equal(next.json.stop.frame.line, 13);
    const finish = await call(server, "gdb_finish");
    assert.equal(finish.isError, false, finish.text);
    assert.equal(finish.json.stop.reason, "function-finished");
    assert.equal(finish.json.stop.frame.line, 20);
    const raws = readCommands(env).map((command) => command.raw);
    assert.ok(raws.includes("-exec-continue"));
    assert.ok(raws.includes("-exec-step"));
    assert.ok(raws.includes("-exec-next"));
    assert.ok(raws.includes("-exec-finish"));
    assert.ok(raws.includes("-stack-list-frames"));
    assert.ok(raws.includes("-stack-list-locals --simple-values"));
    assert.ok(raws.includes('-data-evaluate-expression "a + b"'));
    assertCommandsSafe(env);

    // 再 continue：目标正常退出，GDB 进程被回收，状态是对的。
    const pid = readPids(env)[0];
    const exited = await call(server, "gdb_continue");
    assert.equal(exited.isError, false, exited.text);
    assert.equal(exited.json.state, "exited");
    assert.equal(exited.json.exitCode, 0);
    await waitUntil(() => !alive(pid), 3000, "目标退出后 GDB 进程没有回收");
    const afterExit = await call(server, "gdb_continue");
    assert.equal(afterExit.isError, true);
    assert.match(afterExit.text, /已经退出|gdb_restart/);
    const state = await call(server, "gdb_state");
    assert.equal(state.json.state, "exited");
  } finally {
    await server.close();
  }
});

// ── 4. restart ───────────────────────────────────────────────────────────────
test("restart：新 GDB 进程（新 PID）、重放结构化断点、不保存地址、可换参数", async () => {
  const env = makeEnv("restart");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["one"] })).isError, false);
    assert.equal((await call(server, "gdb_break", { location: "main", condition: "x > 1", ignore: 2 })).isError, false);
    assert.equal((await call(server, "gdb_break", { location: "src/main.c:12" })).isError, false);
    const firstPid = readPids(env)[0];
    const mark = readCommands(env).length;
    const firstState = await call(server, "gdb_state");
    assert.deepEqual(firstState.json.breakpoints.map((bp) => bp.id), ["bp-1", "bp-2"]);
    assert.ok(!firstState.text.includes("0x"));

    const restarted = await call(server, "gdb_restart", {});
    assert.equal(restarted.isError, false, restarted.text);
    assert.equal(restarted.json.state, "stopped");
    assert.deepEqual(restarted.json.breakpoints.map((bp) => bp.id), ["bp-1", "bp-2"]);
    assert.deepEqual(restarted.json.breakpoints.map((bp) => bp.location), ["main", "ws-1/src/main.c:12"]);
    assert.ok(!restarted.text.includes("0x"), "restart 结果不能带地址");
    const pids = readPids(env);
    assert.equal(pids.length, 2);
    assert.notEqual(pids[1], firstPid);
    await waitUntil(() => !alive(firstPid), 3000, "restart 没有回收旧 GDB 进程");
    const replay = readCommands(env).slice(mark).map((command) => command.raw);
    const replayBreaks = replay.filter((raw) => raw.startsWith("-break-insert "));
    assert.equal(replayBreaks.length, 2);
    assert.ok(replayBreaks.includes('-break-insert -f -c "x > 1" -i 2 "main"'));
    assert.ok(replayBreaks.includes(`-break-insert -f --source "${join(env.ws, "src", "main.c")}" --line 12`));
    assert.ok(!replayBreaks.some((raw) => raw.includes("0x")), "重放断点不能带地址");

    const mark2 = readCommands(env).length;
    const changed = await call(server, "gdb_restart", { args: ["two", "with space"], argv0: "renamed" });
    assert.equal(changed.isError, false, changed.text);
    assert.equal(changed.json.argv0, "renamed");
    assert.deepEqual(changed.json.args, ["two", "with space"]);
    assert.equal(readPids(env).length, 3);
    const newExec = readCommands(env).slice(mark2).map((command) => command.raw).find((raw) => raw.startsWith("-exec-arguments "));
    assert.equal(newExec, `-exec-arguments "--" "renamed" "${join(env.ws, "build", "prog.so")}" "two" "with space"`);
    assert.ok(!changed.text.includes("0x"));
    assertCommandsSafe(env);
  } finally {
    await server.close();
  }
});

// ── 5. 超时 / 进程组 / 单并发 / 输出上限 ─────────────────────────────────────
test("超时：等不到停下就杀掉 GDB 和从 thread-group-started 记下的目标（含 detach 目标组）", async () => {
  const env = makeEnv("timeout");
  const server = makeServer(env, { commandTimeoutMs: 800 });
  try {
    const started = await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child", "gdb-hang"] });
    assert.equal(started.isError, false, started.text);
    const pid = readPids(env)[0];
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "假目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    assert.ok(alive(targetPid));
    const hung = await call(server, "gdb_continue");
    assert.equal(hung.isError, true);
    assert.match(hung.text, /没有回应|超时/);
    await waitUntil(() => !alive(pid) && !alive(targetPid), 3000, "超时后 GDB/目标进程还在");
    const state = await call(server, "gdb_state");
    assert.equal(state.json.state, "failed");
    const stopped = await call(server, "gdb_stop");
    assert.equal(stopped.isError, false);
    assert.equal(stopped.json.active, false);
  } finally {
    await server.close();
  }
});

test("进程组回收：gdb_stop 同时杀掉 GDB 和它起的目标子进程；close 也会收尾", async () => {
  const env = makeEnv("pgid");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] })).isError, false);
    const pid = readPids(env)[0];
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "假 GDB 没起子进程");
    const childPid = Number(readFileSync(childFile, "utf8").trim());
    assert.ok(Number.isInteger(childPid) && childPid > 0);
    assert.ok(alive(pid));
    assert.ok(alive(childPid));
    const stopped = await call(server, "gdb_stop");
    assert.equal(stopped.isError, false, stopped.text);
    assert.equal(stopped.json.stopped, true);
    await waitUntil(() => !alive(pid) && !alive(childPid), 3000, "stop 没有把整组回收");
    assert.equal((await call(server, "gdb_state")).json.active, false);
    assert.equal((await call(server, "gdb_stop")).json.stopped, false);

    // close 也回收
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] })).isError, false);
    const pids = readPids(env);
    const pid2 = pids.at(-1);
    const childPid2 = Number(readFileSync(childFile, "utf8").trim());
    await server.close();
    await waitUntil(() => !alive(pid2) && !alive(childPid2), 3000, "close 没有回收整组");
  } finally {
    await server.close();
  }
});

test("单并发：上一条命令没结束时下一条被拒；结束后恢复；输出上限会截断", async () => {
  const env = makeEnv("busy");
  const server = makeServer(env, { commandTimeoutMs: 3000 });
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["gdb-slow"] })).isError, false);
    const pending = call(server, "gdb_continue");
    await delay(60);
    const busy = await call(server, "gdb_state");
    assert.equal(busy.isError, true);
    assert.match(busy.text, /正在执行/);
    const finished = await pending;
    assert.equal(finished.isError, false, finished.text);
    assert.equal(finished.json.state, "exited");
    assert.equal((await call(server, "gdb_state")).isError, false);
  } finally {
    await server.close();
  }

  const envSmall = makeEnv("output-cap");
  const small = makeServer(envSmall, { maxOutputBytes: 150 });
  try {
    const started = await call(small, "gdb_start", { target: join(envSmall.ws, "build", "prog.so") });
    assert.equal(started.isError, false);
    const state = await call(small, "gdb_state");
    assert.equal(state.isError, false);
    assert.ok(state.text.includes("输出已截断"));
    assert.ok(Buffer.byteLength(state.text, "utf8") <= 150 + 32);
  } finally {
    await small.close();
  }
});

// ── 6. 失败关闭 ─────────────────────────────────────────────────────────────
test("失败关闭：坏目标 / 缺护栏规则 / 缺沙箱库 / 坏沙箱规则 / 缺数据目录都不启动 GDB", async () => {
  const env = makeEnv("fail-closed");
  const server = makeServer(env);
  try {
    const badTargets = [
      join(env.ws, "build", "link.so"),
      join(env.ws, "build", "notso.txt"),
      `${env.ws}/build/../build/prog.so`,
      env.outside,
      "relative.so",
    ];
    for (const target of badTargets) {
      const outcome = await call(server, "gdb_start", { target });
      assert.equal(outcome.isError, true, target);
    }
    assert.deepEqual(readPids(env), [], "坏目标不该起 GDB 进程");
    assert.equal(readCommands(env).length, 0, "坏目标不该发 GDB 命令");
    assert.equal((await call(server, "gdb_state")).json.active, false);
    assert.equal((await call(server, "gdb_restart", {})).isError, true);
    assert.equal((await call(server, "gdb_continue")).isError, true);
  } finally {
    await server.close();
  }

  // 缺护栏规则（环境变量和参数都没有）。
  const envNoGuard = makeEnv("fail-noguard");
  const noGuard = createGdbServer({
    appDir: envNoGuard.appDir,
    nativeDir: envNoGuard.nativeDir,
    dataDirectory: envNoGuard.dataDir,
    env: {},
    log: () => {},
  });
  try {
    const outcome = await call(noGuard, "gdb_start", { target: join(envNoGuard.ws, "build", "prog.so") });
    assert.equal(outcome.isError, true);
    assert.match(outcome.text, /ZCODE_GUARD_RULES/);
    assert.deepEqual(readPids(envNoGuard), []);
  } finally {
    await noGuard.close();
  }

  // 缺专用沙箱 libzcgdbfs.so。
  const envNoSandbox = makeEnv("fail-nosandbox");
  rmSync(join(envNoSandbox.nativeDir, "libzcgdbfs.so"));
  const noSandbox = makeServer(envNoSandbox);
  try {
    const outcome = await call(noSandbox, "gdb_start", { target: join(envNoSandbox.ws, "build", "prog.so") });
    assert.equal(outcome.isError, true);
    assert.match(outcome.text, /专用沙箱/);
    assert.deepEqual(readPids(envNoSandbox), []);
  } finally {
    await noSandbox.close();
  }

  // 明确给了坏规则文件（版本不对）→ 不启动。
  const envBadRules = makeEnv("fail-badrules");
  const badPath = join(envBadRules.files, "run", GDB_SANDBOX_DEFAULT_FILE);
  writeFileSync(badPath, "version=2\n");
  const badRules = makeServer(envBadRules, { sandboxRulesPath: badPath });
  try {
    const outcome = await call(badRules, "gdb_start", { target: join(envBadRules.ws, "build", "prog.so") });
    assert.equal(outcome.isError, true);
    assert.match(outcome.text, /版本/);
    assert.deepEqual(readPids(envBadRules), []);
  } finally {
    await badRules.close();
  }

  // 缺数据目录。
  const envNoData = makeEnv("fail-nodata");
  const noData = createGdbServer({
    appDir: envNoData.appDir,
    nativeDir: envNoData.nativeDir,
    guardRulesPath: envNoData.guardRules,
    env: {},
    log: () => {},
  });
  try {
    const outcome = await call(noData, "gdb_start", { target: join(envNoData.ws, "build", "prog.so") });
    assert.equal(outcome.isError, true);
    assert.match(outcome.text, /数据目录/);
    assert.deepEqual(readPids(envNoData), []);
  } finally {
    await noData.close();
  }
});

test("env-only 接线：只给 ZCODE_P26_APP_DIR / ZCODE_NATIVE_DIR / ZCODE_GUARD_RULES + files/run/gdb-home 就能起；规则按当前工作区重新生成", async () => {
  const env = makeEnv("env-only");
  writeFileSync(join(env.files, "run", "gdb-home"), `${env.gdbRoot}\n`);
  const server = createGdbServer({
    env: {
      ZCODE_P26_APP_DIR: env.appDir,
      ZCODE_NATIVE_DIR: env.nativeDir,
      ZCODE_GUARD_RULES: env.guardRules,
    },
    log: () => {},
    startTimeoutMs: 2500,
    commandTimeoutMs: 2500,
  });
  try {
    const started = await call(server, "gdb_start", { target: join(env.ws2, "build", "other.so") });
    assert.equal(started.isError, false, started.text);
    assert.equal(started.json.target, "ws-2/build/other.so");
    const rulesText = readFileSync(join(env.files, "run", GDB_SANDBOX_DEFAULT_FILE), "utf8");
    assert.ok(rulesText.includes(`allow-read=${env.ws2}`));
    assert.ok(!rulesText.includes(`allow-read=${env.ws}\n`), "换工作区后规则只放当前工作区");
    assert.ok(rulesText.includes(`allow-exec=${join(env.nativeDir, "libzcrun.so")}`));
    assert.equal((await call(server, "gdb_stop")).json.stopped, true);
  } finally {
    await server.close();
  }
});

// ── 7. stdio MCP 端到端（每会话一个 stdio 代理 → 引擎侧 broker）────────────────
function fakeProcStat(pid, startTime, comm = "(node)") {
  const fields = new Array(22).fill("0");
  fields[0] = String(pid);
  fields[1] = comm;
  fields[2] = "S";
  fields[3] = "1";
  fields[4] = "1";
  fields[5] = "1";
  fields[21] = String(startTime);
  return `${fields.join(" ")}\n`;
}

function setupFakeProc(procRoot, {
  pid,
  cwd,
  startTime = "1700000000000001",
  argv = [process.execPath, agentServerPath],
  exe = process.execPath,
  comm = "(node)",
} = {}) {
  mkdirSync(procRoot, { recursive: true });
  const dir = join(procRoot, String(pid));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "stat"), fakeProcStat(pid, startTime, comm));
  writeFileSync(join(dir, "cmdline"), Buffer.from(`${argv.join("\u0000")}\u0000`));
  for (const [name, target] of [["exe", exe], ["cwd", cwd]]) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // 第一次没有
    }
    symlinkSync(target, join(dir, name));
  }
  return dir;
}

function updateFakeProcStartTime(procRoot, pid, startTime, comm = "(node)") {
  writeFileSync(join(procRoot, String(pid), "stat"), fakeProcStat(pid, startTime, comm));
}

function makeProcRoot(name) {
  const dir = join(root, `proc-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function startTestBroker(env, { procRoot, log = () => {} } = {}) {
  const proc = procRoot || makeProcRoot(`broker-${Math.random().toString(36).slice(2)}`);
  const broker = await startGdbBroker({
    appDir: env.appDir,
    nativeDir: env.nativeDir,
    dataDirectory: env.dataDir,
    guardRulesPath: env.guardRules,
    engineDir,
    nodeBin: process.execPath,
    env: {
      ZCODE_GUARD_RULES: env.guardRules,
      ZCODE_GDB_DATA_DIR: env.dataDir,
    },
    procRoot: proc,
    log,
    reapIntervalMs: 40,
  });
  return { broker, procRoot: proc };
}

function stdioEnvFor(env, { projectDir, extra = {}, broker = null, procRoot = null } = {}) {
  const result = {
    PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
    TMPDIR: process.env.TMPDIR || tmpdir(),
    HOME: env.base,
    ZCODE_P26_APP_DIR: env.appDir,
    ZCODE_NATIVE_DIR: env.nativeDir,
    ZCODE_ENGINE_DIR: engineDir,
    ZCODE_GUARD_RULES: env.guardRules,
    ZCODE_GDB_DATA_DIR: env.dataDir,
    ZCODE_NODE_BIN: process.execPath,
    ...extra,
  };
  if (projectDir !== undefined) result.ZCODE_PROJECT_DIR = projectDir;
  if (broker) {
    result[GDB_BROKER_PORT_ENV] = String(broker.port);
    result[GDB_BROKER_TOKEN_ENV] = broker.token;
  }
  if (procRoot) result[GDB_PROC_ROOT_ENV] = procRoot;
  return result;
}

function startAgentServer(env, options = {}) {
  const projectDir = Object.prototype.hasOwnProperty.call(options, "projectDir") ? options.projectDir : env.ws;
  const cwd = options.cwd || env.ws;
  const extra = options.extra || {};
  const broker = options.broker || null;
  const procRoot = options.procRoot || null;
  const startTime = options.startTime || "1700000000000001";
  const child = spawn(process.execPath, [agentServerPath], {
    cwd,
    env: stdioEnvFor(env, { projectDir, extra, broker, procRoot }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (procRoot) {
    setupFakeProc(procRoot, {
      pid: child.pid,
      cwd,
      startTime,
      argv: [process.execPath, agentServerPath],
      exe: process.execPath,
    });
  }
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  let exited = false;
  let exitInfo = null;
  const pending = new Map();
  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      if (procRoot) {
        try {
          rmSync(join(procRoot, String(child.pid)), { recursive: true, force: true });
        } catch {
          // 测试清理
        }
      }
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error(`agent-server exited (${code ?? signal}); stderr: ${stderr.slice(-500)}`));
      }
      pending.clear();
      resolve(exitInfo);
    });
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && message.id !== undefined && message.id !== null && pending.has(message.id)) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(item.timer);
        item.resolve(message);
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    if (stderr.length < 8192) stderr += chunk.slice(0, 8192 - stderr.length);
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params, timeoutMs = 15_000) => new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`agent-server 没有回复 ${method}；stderr: ${stderr.slice(-1000)}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: "2.0", id, method, params });
  });
  const call = async (name, args = {}) => {
    const reply = await request("tools/call", { name, arguments: args });
    if (reply.error) throw new Error(reply.error.message || "tools/call error");
    return reply.result;
  };
  const waitExit = () => (exited ? Promise.resolve(exitInfo) : exitPromise);
  const close = async () => {
    if (!exited) {
      try {
        child.stdin.end();
      } catch {
        // 已经关了
      }
    }
    const force = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 已经退出
      }
    }, 5000);
    await waitExit();
    clearTimeout(force);
  };
  return { child, request, call, close, waitExit, stderr: () => stderr, pid: child.pid, get exited() { return exited; } };
}

test("stdio MCP：代理只转发，broker 按 /proc cwd 校验工作区；tools/list 与调用；跨工作区目标被拒；stdin 关闭回收 GDB 和目标", async () => {
  const env = makeEnv("stdio");
  const { broker, procRoot } = await startTestBroker(env, { procRoot: makeProcRoot("stdio") });
  const agent = startAgentServer(env, { broker, procRoot });
  try {
    const init = await agent.request("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "zcode_gdb");
    const list = await agent.request("tools/list", {});
    assert.deepEqual(list.result.tools.map((tool) => tool.name), [...GDB_TOOLS]);
    for (const forbidden of ["gdb_call", "gdb_shell", "gdb_python", "gdb_attach", "gdb_target_remote", "gdb_dump", "gdb_restore", "gdb_compile", "gdb_set_logging"]) {
      assert.ok(!list.result.tools.some((tool) => tool.name === forbidden), forbidden);
    }
    assert.equal((await agent.request("ping", {})).result !== undefined, true);
    const state0 = await agent.call("gdb_state", {});
    assert.equal(state0.isError, false);
    assert.equal(JSON.parse(state0.content[0].text).active, false);

    // 当前会话是 ws-1：ws-2 的 .so 即使绝对路径、真实存在，也不是当前工作区。
    const other = await agent.call("gdb_start", { target: join(env.ws2, "build", "other.so") });
    assert.equal(other.isError, true);
    assert.match(other.content[0].text, /工作区/);
    assert.deepEqual(readPids(env), []);
    const started = await agent.call("gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] });
    assert.equal(started.isError, false, JSON.stringify(started));
    assert.equal(JSON.parse(started.content[0].text).state, "stopped");
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "假目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid = readPids(env).at(-1);
    assert.ok(alive(targetPid), "目标应该还活着");
    const stopped = await agent.call("gdb_stop", {});
    assert.equal(stopped.isError, false);
    await waitUntil(() => !alive(gdbPid) && !alive(targetPid), 3000, "stdio stop 没有回收 GDB/目标");

    // 再起一个带目标的会话，然后 stdin 关闭（上游不要这个服务了）：代理通知 broker 回收 GDB 和目标。
    const started2 = await agent.call("gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] });
    assert.equal(started2.isError, false, JSON.stringify(started2));
    const targetPid2 = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid2 = readPids(env).at(-1);
    assert.ok(alive(targetPid2));
    await agent.close();
    await waitUntil(() => !alive(gdbPid2) && !alive(targetPid2), 5000, "stdin 关闭后 GDB/目标没有回收");
    assertCommandsSafe(env);
  } finally {
    await agent.close();
    await broker.close();
  }
});

test("stdio MCP：不信任 ZCODE_PROJECT_DIR；只按真实 cwd（broker 从 /proc 校验）认工作区；不可信 cwd 工具表为空", async () => {
  const env = makeEnv("stdio-untrusted");
  const { broker, procRoot } = await startTestBroker(env, { procRoot: makeProcRoot("stdio-untrusted") });
  try {
    // 环境里的 ZCODE_PROJECT_DIR 指向子目录（不可信）：不算数；cwd 是可信工作区 ws-1，工具照常可用。
    const ignoredEnv = startAgentServer(env, { projectDir: join(env.ws, "src"), cwd: env.ws, broker, procRoot });
    try {
      const list = await ignoredEnv.request("tools/list", {});
      assert.deepEqual(list.result.tools.map((tool) => tool.name), [...GDB_TOOLS]);
      const state = await ignoredEnv.call("gdb_state", {});
      assert.equal(state.isError, false);
      assert.equal(JSON.parse(state.content[0].text).active, false);
    } finally {
      await ignoredEnv.close();
    }
    // 真实 cwd 是工作区子目录（不是正好一层的当前工作区）：工具表为空，调用被拒。
    const subCwd = startAgentServer(env, { projectDir: env.ws, cwd: join(env.ws, "src"), broker, procRoot });
    try {
      const list = await subCwd.request("tools/list", {});
      assert.deepEqual(list.result.tools, []);
      const call = await subCwd.call("gdb_start", { target: join(env.ws, "build", "prog.so") });
      assert.equal(call.isError, true);
      assert.match(call.content[0].text, /没就绪|工作区/);
      assert.deepEqual(readPids(env), []);
    } finally {
      await subCwd.close();
    }
    const missing = startAgentServer(env, { cwd: env.base, projectDir: undefined, broker, procRoot });
    try {
      const list = await missing.request("tools/list", {});
      assert.deepEqual(list.result.tools, [], "没有可信的当前工作区时不列工具（不退回所有工作区）");
      const call = await missing.call("gdb_start", { target: join(env.ws, "build", "prog.so") });
      assert.equal(call.isError, true);
      assert.deepEqual(readPids(env), []);
    } finally {
      await missing.close();
    }
    // 上游 cwd 是会话工作区时（没有 ZCODE_PROJECT_DIR 环境变量）也按 cwd 认。
    const viaCwd = startAgentServer(env, { cwd: env.ws, projectDir: undefined, broker, procRoot });
    try {
      const list = await viaCwd.request("tools/list", {});
      assert.deepEqual(list.result.tools.map((tool) => tool.name), [...GDB_TOOLS]);
      const state = await viaCwd.call("gdb_state", {});
      assert.equal(state.isError, false);
    } finally {
      await viaCwd.close();
    }
  } finally {
    await broker.close();
  }
});

test("stdio MCP：SIGTERM（引擎断开）也回收 GDB 与从 thread-group-started 记录的目标", async () => {
  const env = makeEnv("stdio-term");
  const { broker, procRoot } = await startTestBroker(env, { procRoot: makeProcRoot("stdio-term") });
  const agent = startAgentServer(env, { broker, procRoot });
  try {
    const started = await agent.call("gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] });
    assert.equal(started.isError, false, JSON.stringify(started));
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "假目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid = readPids(env).at(-1);
    assert.ok(alive(targetPid));
    agent.child.kill("SIGTERM");
    await agent.waitExit();
    await waitUntil(() => !alive(gdbPid) && !alive(targetPid), 4000, "SIGTERM 后 GDB/目标没有回收");
  } finally {
    await agent.close();
    await broker.close();
  }
});

async function brokerRequest(connection, pathname, body, { token = connection.token, method = "POST" } = {}) {
  const response = await fetch(`http://127.0.0.1:${connection.port}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}),
  });
  let json = null;
  const text = await response.text();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: response.status, json, text };
}

function updateFakeProcLink(procRoot, pid, name, target) {
  const link = join(procRoot, String(pid), name);
  try {
    rmSync(link, { force: true });
  } catch {
    // 第一次没有
  }
  symlinkSync(target, link);
}

function writeFakeProcCmdline(procRoot, pid, argv) {
  writeFileSync(join(procRoot, String(pid), "cmdline"), Buffer.from(`${argv.join("\u0000")}\u0000`));
}

test("broker：身份校验（token / pid 启动时间 / cmdline / cwd / exe）、路径伪造、PID 复用与关闭回收", async () => {
  const env = makeEnv("broker-identity");
  const procRoot = makeProcRoot("broker-identity");
  const { broker } = await startTestBroker(env, { procRoot });
  const pid = 424242;
  const startTime = "1712345678901234";
  const nextStartTime = "1712345678999999";
  setupFakeProc(procRoot, { pid, cwd: env.ws, startTime });
  const stateBody = { pid, startTime, name: "gdb_state", args: {} };
  try {
    // token 不对。
    const badToken = await brokerRequest(broker, "/v1/call", stateBody, { token: "wrong-token" });
    assert.equal(badToken.status, 401);

    const ok = await brokerRequest(broker, "/v1/call", stateBody);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.result.isError, false);
    assert.equal(JSON.parse(ok.json.result.text).active, false);

    // 请求里带 workspace / cwd 之类字段：不接受，不能当事实。
    for (const extra of [{ workspace: env.ws2 }, { cwd: env.ws2 }, { workspaceDir: env.ws2 }, { appDir: env.ws2 }]) {
      const forged = await brokerRequest(broker, "/v1/call", { ...stateBody, ...extra });
      assert.equal(forged.status, 400, JSON.stringify(extra));
    }
    // 只给 ws-2 的目标：broker 按 /proc cwd（ws-1）判当前工作区，必须被拒。
    const forgedTarget = await brokerRequest(broker, "/v1/call", {
      pid,
      startTime,
      name: "gdb_start",
      args: { target: join(env.ws2, "build", "other.so") },
    });
    assert.equal(forgedTarget.status, 200, forgedTarget.text);
    assert.equal(forgedTarget.json.result.isError, true);
    assert.match(forgedTarget.json.result.text, /工作区/);
    assert.deepEqual(readPids(env), []);

    // 启动时间不对。
    const mismatch = await brokerRequest(broker, "/v1/call", { ...stateBody, startTime: "999999999" });
    assert.equal(mismatch.status, 403);
    assert.match(mismatch.json.reason, /PID|身份/);

    // 命令行不是本引擎的 gdb 代理（这里模拟 node -e ...），拒。
    writeFakeProcCmdline(procRoot, pid, [process.execPath, "-e", "console.log(1)"]);
    const badCmd = await brokerRequest(broker, "/v1/call", stateBody);
    assert.equal(badCmd.status, 403, badCmd.text);
    writeFakeProcCmdline(procRoot, pid, [process.execPath, agentServerPath]);
    // 多了 --require 之类参数也拒。
    writeFakeProcCmdline(procRoot, pid, [process.execPath, "--require", "x", agentServerPath]);
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody)).status, 403);
    writeFakeProcCmdline(procRoot, pid, [process.execPath, agentServerPath]);

    // cwd 不在可信工作区（ws-1/src 或 app 根）都拒；改回 ws-1 恢复。
    updateFakeProcLink(procRoot, pid, "cwd", join(env.ws, "src"));
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody)).status, 403);
    updateFakeProcLink(procRoot, pid, "cwd", env.base);
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody)).status, 403);
    updateFakeProcLink(procRoot, pid, "cwd", env.ws);
    // exe 不是本 App 的 Node 启动器也拒。
    updateFakeProcLink(procRoot, pid, "exe", "/bin/sh");
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody)).status, 403);
    updateFakeProcLink(procRoot, pid, "exe", process.execPath);
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody)).status, 200);

    // 起一个会话，再模拟 PID 被复用（同一 pid，starttime 变了）：旧 startTime 的请求必须被拒，旧会话被回收。
    const startedOld = await brokerRequest(broker, "/v1/call", {
      pid,
      startTime,
      name: "gdb_start",
      args: { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] },
    });
    assert.equal(startedOld.status, 200, startedOld.text);
    assert.equal(startedOld.json.result.isError, false, startedOld.json.result.text);
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "旧会话目标没起");
    const oldTargetPid = Number(readFileSync(childFile, "utf8").trim());
    const oldGdbPid = readPids(env).at(-1);
    assert.ok(alive(oldTargetPid) && alive(oldGdbPid));

    updateFakeProcStartTime(procRoot, pid, nextStartTime);
    const oldAfterReuse = await brokerRequest(broker, "/v1/call", stateBody);
    assert.equal(oldAfterReuse.status, 403);
    const newStartTime = nextStartTime;
    const fresh = await brokerRequest(broker, "/v1/call", { pid, startTime: newStartTime, name: "gdb_state", args: {} });
    assert.equal(fresh.status, 200, fresh.text);
    assert.equal(JSON.parse(fresh.json.result.text).active, false, "新 pid+startTime 不能继承旧会话");
    await waitUntil(() => !alive(oldGdbPid) && !alive(oldTargetPid), 3000, "PID 复用后旧会话没有回收");

    // 新身份起一个会话，再用 /v1/close 通知回收.
    const startedNew = await brokerRequest(broker, "/v1/call", {
      pid,
      startTime: newStartTime,
      name: "gdb_start",
      args: { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] },
    });
    assert.equal(startedNew.status, 200, startedNew.text);
    assert.equal(startedNew.json.result.isError, false, startedNew.json.result.text);
    await waitUntil(() => existsSync(childFile), 2000, "新会话目标没起");
    const newTargetPid = Number(readFileSync(childFile, "utf8").trim());
    const newGdbPid = readPids(env).at(-1);
    assert.ok(alive(newTargetPid) && alive(newGdbPid));
    const closed = await brokerRequest(broker, "/v1/close", { pid, startTime: newStartTime });
    assert.equal(closed.status, 200, closed.text);
    await waitUntil(() => !alive(newGdbPid) && !alive(newTargetPid), 3000, "/v1/close 没有回收 GDB/目标");
    const afterClose = await brokerRequest(broker, "/v1/call", { pid, startTime: newStartTime, name: "gdb_state", args: {} });
    assert.equal(afterClose.status, 200);
    assert.equal(JSON.parse(afterClose.json.result.text).active, false);

    // GET / 其它路径不工作.
    assert.equal((await brokerRequest(broker, "/v1/call", stateBody, { method: "GET" })).status, 405);
    assert.equal((await brokerRequest(broker, "/nope", {})).status, 404);
  } finally {
    await broker.close();
  }
});

test("broker：close / closeSync / 代理死亡都会回收全部 GDB 和目标", async () => {
  // 1) broker.close() 清理多个代理会话。
  const env = makeEnv("broker-close");
  const procRoot = makeProcRoot("broker-close");
  const { broker } = await startTestBroker(env, { procRoot });
  const pids = [510001, 510002];
  const targets = [];
  const gdbs = [];
  try {
    for (let i = 0; i < pids.length; i += 1) {
      const pid = pids[i];
      const startTime = `17123000000000${i}`;
      setupFakeProc(procRoot, { pid, cwd: env.ws, startTime });
      const started = await brokerRequest(broker, "/v1/call", {
        pid,
        startTime,
        name: "gdb_start",
        args: { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] },
      });
      assert.equal(started.status, 200, started.text);
      assert.equal(started.json.result.isError, false, started.json.result.text);
      const childFile = join(env.fakeState, "child.pid");
      await waitUntil(() => existsSync(childFile), 2000, "broker close 用例目标没起");
      targets.push(Number(readFileSync(childFile, "utf8").trim()));
      gdbs.push(readPids(env).at(-1));
    }
    assert.ok(gdbs.every(alive) && targets.every(alive));
    await broker.close();
    await waitUntil(() => gdbs.every((pid) => !alive(pid)) && targets.every((pid) => !alive(pid)), 4000, "broker.close 没有回收全部");
  } finally {
    await broker.close();
  }

  // 2) 代理进程直接死掉（不调 /v1/close）：reaper 按 /proc 发现后回收。
  const env2 = makeEnv("broker-reap");
  const procRoot2 = makeProcRoot("broker-reap");
  const started2 = await startTestBroker(env2, { procRoot: procRoot2 });
  const broker2 = started2.broker;
  try {
    const pid = 520001;
    const startTime = "1712400000000001";
    setupFakeProc(procRoot2, { pid, cwd: env2.ws, startTime });
    const started = await brokerRequest(broker2, "/v1/call", {
      pid,
      startTime,
      name: "gdb_start",
      args: { target: join(env2.ws, "build", "prog.so"), args: ["spawn-child"] },
    });
    assert.equal(started.status, 200, started.text);
    const childFile = join(env2.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "reaper 用例目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid = readPids(env2).at(-1);
    assert.ok(alive(gdbPid) && alive(targetPid));
    // 模拟代理死亡：/proc/<pid> 不再存在.
    rmSync(join(procRoot2, String(pid)), { recursive: true, force: true });
    await waitUntil(() => !alive(gdbPid) && !alive(targetPid), 4000, "代理死亡后 reaper 没有回收 GDB/目标");
  } finally {
    await broker2.close();
  }

  // 3) closeSync 同步杀掉 GDB 与目标（引擎退出路径）。
  const env3 = makeEnv("broker-closesync");
  const procRoot3 = makeProcRoot("broker-closesync");
  const broker3 = await startTestBroker(env3, { procRoot: procRoot3 });
  try {
    const pid = 530001;
    const startTime = "1712500000000001";
    setupFakeProc(procRoot3, { pid, cwd: env3.ws, startTime });
    const started = await brokerRequest(broker3.broker, "/v1/call", {
      pid,
      startTime,
      name: "gdb_start",
      args: { target: join(env3.ws, "build", "prog.so"), args: ["spawn-child"] },
    });
    assert.equal(started.status, 200, started.text);
    const childFile = join(env3.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "closeSync 用例目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid = readPids(env3).at(-1);
    assert.ok(alive(gdbPid) && alive(targetPid));
    broker3.broker.closeSync();
    await waitUntil(() => !alive(gdbPid) && !alive(targetPid), 3000, "broker.closeSync 没有回收 GDB/目标");
  } finally {
    await broker3.broker.close();
  }
});

test("stdio MCP 代理：broker 不可用时只回报连接失败，不在代理进程自己 spawn GDB", async () => {
  const env = makeEnv("stdio-nobroker");
  const procRoot = makeProcRoot("stdio-nobroker");
  const { broker: deadBroker } = await startTestBroker(env, { procRoot });
  await deadBroker.close();
  const agent = startAgentServer(env, { broker: deadBroker, procRoot });
  try {
    const list = await agent.request("tools/list", {});
    assert.deepEqual(list.result.tools.map((tool) => tool.name), [...GDB_TOOLS]);
    const call = await agent.call("gdb_start", { target: join(env.ws, "build", "prog.so") });
    assert.equal(call.isError, true);
    assert.match(call.content[0].text, /连不上 GDB 引擎服务|GDB 引擎服务/);
    assert.deepEqual(readPids(env), [], "代理进程不能在本地直接 spawn GDB");
    assert.equal(existsSync(join(env.files, "run", "gdb-sandbox.rules")), false, "代理进程不能在本地写 files/run");
  } finally {
    await agent.close();
  }
});

test("GDB 意外退出也杀掉记录在案的目标（不留 detach 后的目标），状态标 failed", async () => {
  const env = makeEnv("gdb-crash");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["spawn-child"] })).isError, false);
    const childFile = join(env.fakeState, "child.pid");
    await waitUntil(() => existsSync(childFile), 2000, "假目标没起");
    const targetPid = Number(readFileSync(childFile, "utf8").trim());
    const gdbPid = readPids(env).at(-1);
    assert.ok(alive(targetPid));
    process.kill(gdbPid, "SIGKILL");
    await waitUntil(() => !alive(gdbPid) && !alive(targetPid), 3000, "GDB 崩溃后目标没有回收");
    const state = await call(server, "gdb_state");
    assert.equal(state.json.state, "failed");
  } finally {
    await server.close();
  }
});

test("file-guard 已装时沙箱规则改由 write-rules helper 落盘（/proc 外的路径也能写 files/run）", async () => {
  const env = makeEnv("rules-helper");
  const symbol = Symbol.for("zcode.p26.fileGuard");
  const had = Object.prototype.hasOwnProperty.call(globalThis, symbol);
  const previous = globalThis[symbol];
  globalThis[symbol] = { rules: {} };
  try {
    const server = makeServer(env);
    try {
      const started = await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") });
      assert.equal(started.isError, false, started.text);
      const rulesPath = join(env.files, "run", GDB_SANDBOX_DEFAULT_FILE);
      assert.ok(existsSync(rulesPath));
      assert.ok(readFileSync(rulesPath, "utf8").includes(`allow-read=${env.ws}`));
      assert.equal((await call(server, "gdb_stop")).isError, false);
    } finally {
      await server.close();
    }
  } finally {
    if (had) globalThis[symbol] = previous;
    else delete globalThis[symbol];
  }
});

test("close 竞态：start 途中（还没写入 record）close 拒绝新调用、回收已起的 GDB 进程、不再写回 record", async () => {
  const env = makeEnv("close-start");
  const server = makeServer(env);
  const log = [];
  try {
    const startPromise = server.callTool("gdb_start", { target: join(env.ws, "build", "prog.so"), args: ["gdb-slow-start"] });
    await waitUntil(() => readPids(env).length >= 1, 3000, "启动途中没有看到真实 GDB 进程");
    const gdbPid = readPids(env)[0];
    assert.ok(alive(gdbPid));
    await server.close();
    const outcome = await startPromise;
    assert.equal(outcome.isError, true, outcome.text);
    assert.match(outcome.text, /已关闭/);
    await waitUntil(() => !alive(gdbPid), 3000, "start 途中 close 后 GDB 进程还在");
    for (const [name, args] of [["gdb_state", {}], ["gdb_start", { target: join(env.ws, "build", "prog.so") }], ["gdb_stop", {}]]) {
      const after = await server.callTool(name, args);
      assert.equal(after.isError, true, name);
      assert.match(after.text, /已关闭/, name);
    }
    assert.deepEqual(readPids(env).length, 1, "close 后不能又写出新的 record / 进程");
    await server.close();
    log.push("closed");
  } finally {
    await server.close();
  }
});

test("close 竞态：restart 途中（新 GDB 还没写回 record）close 回收新进程、旧进程也已回收、之后拒绝调用", async () => {
  const env = makeEnv("close-restart");
  const server = makeServer(env);
  try {
    assert.equal((await call(server, "gdb_start", { target: join(env.ws, "build", "prog.so") })).isError, false);
    const oldPid = readPids(env)[0];
    assert.equal((await call(server, "gdb_break", { location: "main" })).isError, false);
    const restartPromise = server.callTool("gdb_restart", { args: ["gdb-slow-start"] });
    await waitUntil(() => readPids(env).length >= 2, 3000, "restart 途中没有看到新的 GDB 进程");
    const newPid = readPids(env).at(-1);
    await waitUntil(() => !alive(oldPid), 3000, "restart 中途旧 GDB 没回收");
    assert.ok(alive(newPid));
    await server.close();
    const outcome = await restartPromise;
    assert.equal(outcome.isError, true, outcome.text);
    assert.match(outcome.text, /已关闭/);
    await waitUntil(() => !alive(newPid), 3000, "restart 途中 close 后新 GDB 进程还在");
    const after = await server.callTool("gdb_state", {});
    assert.equal(after.isError, true);
    assert.match(after.text, /已关闭/);
    assert.equal(readPids(env).length, 2, "close 后不能又写出新的 record / 进程");
  } finally {
    await server.close();
  }
});

// ── 8. 危险工具名 / 注入 ────────────────────────────────────────────────────
test("危险工具名全部拒绝；模型输入拼不出额外的 MI 命令", async () => {
  const env = makeEnv("injection");
  const server = makeServer(env);
  try {
    for (const name of ["gdb_call", "gdb_shell", "gdb_python", "gdb_attach", "gdb_target_remote", "gdb_dump", "gdb_restore", "gdb_compile", "gdb_set_logging", "gdb_source_command", "gdb_command", "gdb_mi"]) {
      const outcome = await call(server, name, { command: "id" });
      assert.equal(outcome.isError, true, name);
      assert.match(outcome.text, /没有这个工具/, name);
    }
    assert.equal(validateEmptyInput({}).ok, true);

    const injection = [
      `" ; shell id ; "`,
      `main"\n-interpreter-exec console "shell id`,
      `foo()`,
      `0x401234`,
      `main; python import os`,
    ];
    for (const location of injection) {
      assert.equal((await call(server, "gdb_break", { location })).isError, true, location);
    }
    assert.equal((await call(server, "gdb_start", { target: `${env.ws}/build/prog.so"; shell "` })).isError, true);
    assert.deepEqual(readCommands(env), []);
    assert.deepEqual(readPids(env), []);
  } finally {
    await server.close();
  }
});

// ── 跑 ──────────────────────────────────────────────────────────────────────
let passed = 0;
try {
  const filter = process.env.ZCODE_TEST_FILTER || "";
  for (const { name, body } of tests) {
    if (filter && !name.includes(filter)) continue;
    try {
      let timer;
      await Promise.race([
        body(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("这一组 30 秒没有跑完（卡住了？）")), 30_000);
        }),
      ]).finally(() => clearTimeout(timer));
      passed += 1;
    } catch (error) {
      console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
      rmSync(root, { recursive: true, force: true });
      process.exit(1);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`ok：${passed} 组 GDB 离线端到端检查全部通过`);
