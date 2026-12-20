#!/usr/bin/env node
// 受控常驻 serve 的纯逻辑测试（1.7.4）：不连真机、不启动真的工具，只用假 /proc 数据、假时钟和临时目录。
//
//   source tools/env.sh && node tools/test-cli-serve.mjs
//
// 钉住的规矩：
//   - 端口 1024–65535 必填；参数必须显式写 127.0.0.1 和端口；拒绝 localhost / 0.0.0.0 / --reload / watch / --debug
//   - 只允许 php / python；startupTimeoutMs 默认 30 秒、最多 120 秒
//   - 登记文件原子写、0600，不放令牌和参数；写失败原文件不变、临时文件不残留
//   - 孤儿核验：bootId + 启动时间 + pgrp == pid + cmdline；对得上领养，对不上只删条目（绝不杀 pid）
//   - 停止顺序：整组 SIGTERM → 等 2–3 秒 → 整组 SIGKILL → 确认进程组消失；等不到回未确认并保留条目；只按 pgid 不按端口
//   - 日志：工作区里逐级拒绝符号链接；O_NOFOLLOW + O_EXCL、0600；读尾部也 O_NOFOLLOW
import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTotalMemKb, resolveRssLimitKb } from "../engine/cli/run.mjs";
import { CATALOG, catalogEntry } from "../engine/cli/state.mjs";
import {
  argHasLoopbackHost,
  argHasPort,
  createServeManager,
  defaultGroupAlive,
  forbiddenServeSwitch,
  normalizeServeArgs,
  normalizeStartupTimeoutMs,
  parseProcCmdline,
  parseProcStat,
  PHP_OPCACHE_ARGS,
  prepareServeLog,
  probeLoopbackPort,
  readServeLogTail,
  readServeRegistry,
  reconcileServeEntries,
  reconcileServeRegistry,
  serveLaunchArgs,
  serveRegistryFile,
  stopServiceGroup,
  validatePort,
  validateServeArgs,
  validateServeTool,
  verifyServiceEntry,
  writeServeRegistry,
} from "../engine/cli/serve.mjs";

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const root = mkdtempSync(join(tmpdir(), "zc-cli-serve-"));

/** /proc/<pid>/stat 的假内容：comm 里可以有空格和括号；state/ppid/pgrp/starttime 可调。 */
function statLine({ pid, comm = "php", state = "S", ppid = 1, pgrp = pid, starttime = 555 }) {
  const fields = [state, ppid, pgrp, pgrp, 0, pgrp, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20, 0, 1, 0, starttime];
  return `${pid} (${comm}) ${fields.join(" ")}`;
}

function cmdline(tokens) {
  return `${tokens.join("\u0000")}\u0000`;
}

function fakeEntry(overrides = {}) {
  const pid = overrides.pid ?? 1234;
  return {
    id: "srv-1",
    tool: "php",
    pid,
    pgid: pid,
    startTicks: 555,
    bootId: "boot-a",
    port: 8000,
    workspace: "/w",
    log: "/w/.zcode/artifacts/cli-serve/srv-1.log",
    startedAt: "2026-12-19T00:00:00.000Z",
    state: "running",
    ...overrides,
  };
}

function phpCmdline(port = 8000) {
  return cmdline([
    "/data/app/lib/libld231.so",
    "--library-path",
    "/data/data/pkg/files/engine/glibc",
    "/data/data/pkg/files/cli/php/bin/php",
    "-S",
    `127.0.0.1:${port}`,
    "-t",
    ".",
  ]);
}

async function main() {
  await test("端口校验：1024–65535 的整数；拒绝字符串、小数、越界、空", () => {
    assert.equal(validatePort(1024), 1024);
    assert.equal(validatePort(8080), 8080);
    assert.equal(validatePort(65535), 65535);
    for (const bad of [undefined, null, "", "8000", 0, 80, 1023, 65536, 8000.5, NaN, Infinity, -1, true]) {
      assert.throws(() => validatePort(bad), /port/, `${JSON.stringify(bad)} 该被拒`);
    }
  });

  await test("工具白名单：只允许 php 和 python；dotnet / node / 其它一律拒绝", () => {
    assert.equal(validateServeTool("php"), "php");
    assert.equal(validateServeTool("python"), "python");
    assert.equal(validateServeTool(" python "), "python");
    for (const bad of ["dotnet", "node", "ffmpeg", "php8", "../php", "", undefined]) {
      assert.throws(() => validateServeTool(bad), /php 和 python/, `${JSON.stringify(bad)} 该被拒`);
    }
  });

  await test("startupTimeoutMs：默认 30 秒，最多 120 秒、至少 1 秒", () => {
    assert.equal(normalizeStartupTimeoutMs(undefined), 30_000);
    assert.equal(normalizeStartupTimeoutMs(null), 30_000);
    assert.equal(normalizeStartupTimeoutMs(500), 1_000);
    assert.equal(normalizeStartupTimeoutMs(45_000), 45_000);
    assert.equal(normalizeStartupTimeoutMs(999_999), 120_000);
    for (const bad of [0, -1, "30000", NaN, Infinity]) {
      assert.throws(() => normalizeStartupTimeoutMs(bad), /startupTimeoutMs/);
    }
  });

  await test("args 校验：php / python 两种标准写法通过；必须显式写 127.0.0.1 和端口", () => {
    assert.equal(validateServeArgs(["-S", "127.0.0.1:8000", "-t", "."], 8000), null);
    assert.equal(validateServeArgs(["-m", "http.server", "8000", "--bind", "127.0.0.1"], 8000), null);
    assert.equal(validateServeArgs(["-m", "http.server", "--bind=127.0.0.1", "--port=8000"], 8000), null);
    assert.equal(argHasLoopbackHost("127.0.0.1"), true);
    assert.equal(argHasLoopbackHost("127.0.0.1:8000"), true);
    assert.equal(argHasLoopbackHost("--bind=127.0.0.1"), true);
    assert.equal(argHasLoopbackHost("127.0.0.2"), false);
    assert.equal(argHasPort("8000", 8000), true);
    assert.equal(argHasPort("127.0.0.1:8000", 8000), true);
    assert.equal(argHasPort("--port=8000", 8000), true);
    assert.equal(argHasPort("8001", 8000), false);
    // 少主机、少端口、端口对不上、主机不是 127.0.0.1 都拒。
    assert.match(validateServeArgs(["-m", "http.server", "8000"], 8000), /127\.0\.0\.1 和端口 8000/);
    assert.match(validateServeArgs(["-m", "http.server", "8000", "--bind", "127.0.0.2"], 8000), /127\.0\.0\.1 和端口 8000/);
    assert.match(validateServeArgs(["-S", "127.0.0.1:8001"], 8000), /127\.0\.0\.1 和端口 8000/);
    // 参数形状。
    assert.deepEqual(normalizeServeArgs(undefined), []);
    assert.deepEqual(normalizeServeArgs(["a", "b"]), ["a", "b"]);
    assert.throws(() => normalizeServeArgs("nope"), /数组/);
    assert.throws(() => normalizeServeArgs([1]), /字符串/);
    assert.throws(() => normalizeServeArgs(Array.from({ length: 65 }, () => "x")), /参数太多/);
    assert.throws(() => normalizeServeArgs(["x".repeat(4097)]), /太长/);
    assert.throws(() => normalizeServeArgs(["a\u0000b"]), /NUL/);
  });

  await test("参数校验：拒绝 localhost / 0.0.0.0（大小写、--host= 写法都算）", () => {
    for (const stats of [
      ["-S", "localhost:8000"],
      ["-m", "http.server", "8000", "--bind", "LOCALHOST"],
      ["-m", "http.server", "8000", "--bind=localhost"],
    ]) {
      const problem = validateServeArgs(stats, 8000);
      assert.match(problem, /localhost/, `${stats.join(" ")} 该因 localhost 被拒`);
      assert.match(problem, /127\.0\.0\.1/);
    }
    for (const stats of [
      ["-m", "http.server", "8000", "--bind", "0.0.0.0"],
      ["-S", "0.0.0.0:8000"],
      ["-m", "http.server", "8000", "--bind=0.0.0.0"],
    ]) {
      const problem = validateServeArgs(stats, 8000);
      assert.match(problem, /0\.0\.0\.0/, `${stats.join(" ")} 该因 0.0.0.0 被拒`);
    }
    // localhost 和 0.0.0.0 的拒绝优先于「缺 127.0.0.1」：报错说的是禁用原因。
    assert.match(validateServeArgs(["-m", "http.server", "8000"], 8000), /必须显式写出 127\.0\.0\.1/);
  });

  await test("参数校验：拒绝 --reload / watch / --debug 这类会自己起子进程的开关，并在报错里说明窄权限", () => {
    const cases = [
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--reload"],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--reload=true"],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--reload-dir", "."],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "watch"],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--watch"],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--debug"],
      ["-m", "http.server", "8000", "--bind", "127.0.0.1", "--debug-port", "1234"],
    ];
    for (const stats of cases) {
      const problem = validateServeArgs(stats, 8000);
      assert.ok(problem, `${stats.join(" ")} 该被拒`);
      assert.match(problem, /子进程/);
      assert.match(problem, /窄权限/);
    }
    assert.equal(forbiddenServeSwitch("--reload"), "--reload");
    assert.equal(forbiddenServeSwitch("watch"), "watch");
    assert.equal(forbiddenServeSwitch("--debug"), "--debug");
    // php -r 是执行代码，不是 reload，不能误伤；文件名里带 watch 也不能误伤。
    assert.equal(forbiddenServeSwitch("-r"), null);
    assert.equal(forbiddenServeSwitch("watch_server.py"), null);
    assert.equal(validateServeArgs(["-S", "127.0.0.1:8000", "-r", "echo 1;"], 8000), null);
    assert.equal(validateServeArgs(["-m", "http.server", "8000", "--bind", "127.0.0.1", "watch_server.py"], 8000), null);
  });

  await test("php 启动参数前置关 opcache 的两个 -d（cli-server 不认 opcache.enable_cli=0）；python 不加；参数校验不被误伤", () => {
    const phpArgs = ["-S", "127.0.0.1:8000", "-t", "."];
    assert.deepEqual(PHP_OPCACHE_ARGS, ["-d", "opcache.enable=0", "-d", "opcache.enable_cli=0"]);
    const launched = serveLaunchArgs("php", phpArgs);
    assert.deepEqual(launched, [...PHP_OPCACHE_ARGS, ...phpArgs], "php 的 -d 要加在用户参数前面");
    assert.deepEqual(serveLaunchArgs("python", ["-m", "http.server", "8000", "--bind", "127.0.0.1"]), ["-m", "http.server", "8000", "--bind", "127.0.0.1"], "python 不加 -d");
    // 加的 -d 不能被现有校验误伤：不触发禁用开关，原参数仍能过 127.0.0.1 + 端口校验。
    assert.equal(validateServeArgs(launched, 8000), null);
    for (const arg of PHP_OPCACHE_ARGS) assert.equal(forbiddenServeSwitch(arg), null, `${arg} 不该被当成禁用开关`);
    assert.equal(argHasLoopbackHost(launched.at(-3)), true);
    assert.equal(argHasPort(launched.at(-3), 8000), true);
    // 原有拒绝规则照样生效。
    assert.match(validateServeArgs(["-S", "localhost:8000"], 8000), /localhost/);
    assert.match(validateServeArgs(["-S", "127.0.0.1:8000", "--reload"], 8000), /子进程/);
  });

  await test("登记文件：原子写（临时文件 + rename）、0600、读到的是数组、没有临时文件残留；写失败原文件不变", () => {
    const app = join(root, "registry-app");
    const file = serveRegistryFile(app);
    assert.equal(file, join(app, "files", "run", "cli-serve.json"));
    assert.deepEqual(readServeRegistry(file), []);
    const entries = [fakeEntry({ id: "srv-a", pid: 111 }), fakeEntry({ id: "srv-b", pid: 222, tool: "python", port: 8100 })];
    writeServeRegistry(file, entries);
    assert.deepEqual(readServeRegistry(file), entries);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(app, "files", "run")), ["cli-serve.json"], "不该留下临时文件");
    // 覆盖写：内容换成新的，仍然可解析、0600。
    writeServeRegistry(file, [fakeEntry({ id: "srv-c", pid: 333 })]);
    assert.deepEqual(readServeRegistry(file).map((item) => item.id), ["srv-c"]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    // 序列化失败 / 写失败：原文件一个字节都不变、不留临时文件。
    const before = readFileSync(file, "utf8");
    const circular = { id: "bad" };
    circular.self = circular;
    assert.throws(() => writeServeRegistry(file, [circular]));
    assert.equal(readFileSync(file, "utf8"), before);
    assert.deepEqual(readdirSync(join(app, "files", "run")), ["cli-serve.json"]);
    // 坏文件 / 非数组：当空表，不抛。
    writeFileSync(file, "{ broken");
    assert.deepEqual(readServeRegistry(file), []);
    writeFileSync(file, JSON.stringify({ not: "array" }));
    assert.deepEqual(readServeRegistry(file), []);
  });

  await test(" /proc 解析：comm 里有空格和括号也能取到 starttime（第 22 个字段）、pgrp、state", () => {
    const parsed = parseProcStat(statLine({ pid: 777, comm: "php (built-in) )", state: "S", ppid: 1, pgrp: 777, starttime: 123456 }));
    assert.equal(parsed.pid, 777);
    assert.equal(parsed.comm, "php (built-in) )");
    assert.equal(parsed.state, "S");
    assert.equal(parsed.ppid, 1);
    assert.equal(parsed.pgrp, 777);
    assert.equal(parsed.starttime, 123456);
    assert.equal(parseProcStat("garbage"), null);
    assert.equal(parseProcStat("12 (x) S 1"), null);
    assert.deepEqual(parseProcCmdline("a\u0000b c\u0000"), ["a", "b c"]);
    assert.deepEqual(parseProcCmdline(""), []);
  });

  await test("孤儿核验：bootId / 启动时间 / pgrp == pid / cmdline 全对才通过；每一项不对都拒绝", () => {
    const entry = fakeEntry({ id: "srv-good", pid: 1234, startTicks: 555, port: 8000 });
    const goodOptions = {
      currentBootId: "boot-a",
      readStat: () => statLine({ pid: 1234, pgrp: 1234, starttime: 555 }),
      readCmdline: () => phpCmdline(8000),
    };
    assert.deepEqual(verifyServiceEntry(entry, goodOptions), { ok: true });

    // bootId 不同：设备重启过，不该读 /proc，也不该杀。
    let statCalls = 0;
    const reboot = verifyServiceEntry(entry, {
      ...goodOptions,
      currentBootId: "boot-b",
      readStat: () => { statCalls += 1; return statLine({ pid: 1234, starttime: 555 }); },
    });
    assert.equal(reboot.ok, false);
    assert.match(reboot.reason, /bootId/);
    assert.equal(statCalls, 0, "bootId 不同就不该去读 /proc");
    // 读不到当前 bootId：不放行。
    assert.equal(verifyServiceEntry(entry, { ...goodOptions, currentBootId: null }).ok, false);
    // 进程不在、僵尸、pgrp 不对、启动时间不同（pid 被复用）、命令行不对、不是启动器起的、端口不对、工具不认识。
    const cases = [
      [{ readStat: () => { throw new Error("ENOENT"); } }, /已经不在了/],
      [{ readStat: () => statLine({ pid: 1234, pgrp: 1234, starttime: 555, state: "Z" }) }, /僵尸/],
      [{ readStat: () => statLine({ pid: 1234, pgrp: 999, starttime: 555 }) }, /进程组不对/],
      [{ readStat: () => statLine({ pid: 1234, pgrp: 1234, starttime: 556 }) }, /启动时间不同/],
      [{ readStat: () => "broken" }, /读不懂/],
      [{ readCmdline: () => { throw new Error("ENOENT"); } }, /读不到进程命令行/],
      [{ readCmdline: () => cmdline(["libzccli.so", "/data/data/pkg/files/cli/php/bin/php", "-S", "127.0.0.1:8000"]) }, /启动器的标志/],
      [{ readCmdline: () => phpCmdline(8000).replace("files/cli/php/", "files/cli/python/") }, /不是 php 的工具程序/],
      [{ readCmdline: () => phpCmdline(8001) }, /127\.0\.0\.1 和登记的端口/],
    ];
    for (const [override, pattern] of cases) {
      const verdict = verifyServiceEntry(entry, { ...goodOptions, ...override });
      assert.equal(verdict.ok, false, `${publicKeys(override)} 该被拒`);
      assert.match(verdict.reason, pattern);
    }
    assert.equal(verifyServiceEntry(fakeEntry({ port: 80 }), goodOptions).ok, false);
    assert.equal(verifyServiceEntry(fakeEntry({ tool: "dotnet" }), goodOptions).ok, false);
    assert.equal(verifyServiceEntry(fakeEntry({ pgid: 9999 }), goodOptions).ok, false);
    assert.equal(verifyServiceEntry(fakeEntry({ bootId: "" }), goodOptions).ok, false);
  });

  await test("领养 / 清理分支：核验通过的领养并归一成 running；不过的只进 dropped（只有 id/reason，不杀任何进程）", () => {
    const good = fakeEntry({ id: "srv-good", pid: 2001, pgid: 2001, startTicks: 10 });
    const badBoot = fakeEntry({ id: "srv-boot", pid: 2002, pgid: 2002, bootId: "boot-old", startTicks: 10 });
    const badTime = fakeEntry({ id: "srv-time", pid: 2003, pgid: 2003, startTicks: 999 });
    const badGroup = fakeEntry({ id: "srv-group", pid: 2004, pgid: 2004, startTicks: 10 });
    const dead = fakeEntry({ id: "srv-dead", pid: 2005, pgid: 2005, startTicks: 10 });
    const options = {
      currentBootId: "boot-a",
      readStat: (pid) => {
        if (pid === 2005) throw new Error("ENOENT");
        return statLine({ pid, pgrp: pid === 2004 ? 999 : pid, starttime: pid === 2003 ? 11 : 10 });
      },
      readCmdline: () => phpCmdline(8000),
    };
    const result = reconcileServeEntries([good, badBoot, badTime, badGroup, dead], options);
    assert.deepEqual(result.adopted.map((item) => item.id), ["srv-good"]);
    assert.equal(result.adopted[0].state, "running");
    assert.deepEqual(result.dropped.map((item) => item.id).sort(), ["srv-boot", "srv-dead", "srv-group", "srv-time"]);
    for (const dropped of result.dropped) {
      assert.deepEqual(Object.keys(dropped).sort(), ["id", "reason"]);
      assert.ok(dropped.reason);
    }
    // 写回登记：只留领养的项，状态是 running；文件里原来的坏项被清掉。
    const app = join(root, "reconcile-app");
    const file = serveRegistryFile(app);
    writeServeRegistry(file, [good, badBoot, dead]);
    const reconciled = reconcileServeRegistry(file, options);
    assert.equal(reconciled.wrote, true);
    assert.deepEqual(reconciled.adopted.map((item) => item.id), ["srv-good"]);
    assert.equal(reconciled.dropped.length, 2);
    const after = readServeRegistry(file);
    assert.deepEqual(after.map((item) => item.id), ["srv-good"]);
    assert.equal(after[0].state, "running");
    assert.equal(existsSync(file), true);
    // 文件不存在：空表，不创建文件。
    const missing = serveRegistryFile(join(root, "no-such-app"));
    const none = reconcileServeRegistry(missing, options);
    assert.deepEqual(none, { adopted: [], dropped: [], wrote: false });
    assert.equal(existsSync(missing), false);
  });

  await test("停止顺序（假时钟）：SIGTERM 整组先发；消失就不用 SIGKILL；不消失等满 2.5 秒再 SIGKILL 整组", async () => {
    // 1) SIGTERM 就退：只发一次 SIGTERM，目标必须是 -pgid。
    {
      let clock = 0;
      let alive = true;
      const signals = [];
      const result = await stopServiceGroup(fakeEntry({ pid: 3001, pgid: 3001 }), {
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        groupAlive: () => alive,
        kill: (target, signal) => {
          signals.push([target, signal]);
          if (signal === "SIGTERM") alive = false;
        },
      });
      assert.deepEqual(signals, [[-3001, "SIGTERM"]]);
      assert.deepEqual(result, { stopped: true, signal: "SIGTERM" });
    }
    // 2) SIGTERM 不退、SIGKILL 才退：两次信号之间正好等满 termGraceMs（默认 2.5 秒）。
    {
      let clock = 0;
      let alive = true;
      const signals = [];
      let termAt = -1;
      let killAt = -1;
      const result = await stopServiceGroup(fakeEntry({ pid: 3002, pgid: 3002 }), {
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        groupAlive: () => alive,
        kill: (target, signal) => {
          signals.push([target, signal]);
          if (signal === "SIGTERM") termAt = clock;
          if (signal === "SIGKILL") { killAt = clock; alive = false; }
        },
      });
      assert.deepEqual(signals, [[-3002, "SIGTERM"], [-3002, "SIGKILL"]]);
      assert.equal(killAt - termAt, 2_500);
      assert.deepEqual(result, { stopped: true, signal: "SIGKILL" });
    }
    // 3) SIGKILL 之后还在：等满 killWaitMs，如实回 stopped: false（调用方保留条目）。
    {
      let clock = 0;
      const signals = [];
      const result = await stopServiceGroup(fakeEntry({ pid: 3003, pgid: 3003 }), {
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        groupAlive: () => true,
        kill: (target, signal) => { signals.push([target, signal]); },
      });
      assert.deepEqual(signals, [[-3003, "SIGTERM"], [-3003, "SIGKILL"]]);
      assert.equal(result.stopped, false);
      assert.equal(result.signal, "SIGKILL");
      assert.equal(clock, 2_500 + 1_500);
    }
    // 4) 一开始整组就没了：一次信号都不发，直接算停止（让调用方删条目）。
    {
      const signals = [];
      const result = await stopServiceGroup(fakeEntry({ pid: 3004, pgid: 3004 }), {
        groupAlive: () => false,
        kill: (...args) => { signals.push(args); },
      });
      assert.deepEqual(signals, []);
      assert.equal(result.stopped, true);
      assert.equal(result.alreadyGone, true);
    }
    // 5) 条目的 pgid 不等于 pid：拒绝，绝不按端口或单个 pid 杀。
    {
      const signals = [];
      await assert.rejects(
        () => stopServiceGroup(fakeEntry({ pid: 3005, pgid: 9999 }), { groupAlive: () => true, kill: (...args) => { signals.push(args); } }),
        /进程组不对/,
      );
      assert.deepEqual(signals, []);
    }
    // 6) 默认实现在不存在的进程上返回 false，不会抛。
    assert.equal(defaultGroupAlive(999_999_999), false);
  });

  await test("管理器：重启时领养并保留；stop 停不掉时保留条目，停掉才删条目（只杀 -pgid）", async () => {
    const app = join(root, "manager-app");
    mkdirSync(join(app, "files", "run"), { recursive: true });
    const file = serveRegistryFile(app);
    const adoptedEntry = fakeEntry({ id: "srv-adopt", pid: 4321, pgid: 4321, startTicks: 777, port: 8100, bootId: "boot-a" });
    writeServeRegistry(file, [adoptedEntry]);

    // 情况 1：SIGTERM + SIGKILL 后进程组消失 → 条目删掉。
    {
      let alive = true;
      let clock = 0;
      const signals = [];
      const manager = createServeManager({
        appDir: app,
        engineDir: root,
        nativeDir: join(root, "native"),
        log: () => {},
        readBootId: () => "boot-a",
        readStat: (pid) => statLine({ pid, pgrp: pid, starttime: 777 }),
        readCmdline: () => phpCmdline(8100),
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        groupAlive: () => alive,
        kill: (target, signal) => {
          signals.push([target, signal]);
          if (signal === "SIGKILL") alive = false;
        },
      });
      const reconciled = manager.reconcile();
      assert.equal(reconciled.adopted.length, 1);
      assert.equal(manager.services()[0].state, "running");
      const result = await manager.stop("srv-adopt");
      assert.equal(result.stopped, true);
      assert.deepEqual(signals, [[-4321, "SIGTERM"], [-4321, "SIGKILL"]]);
      assert.deepEqual(manager.services(), []);
      assert.deepEqual(readServeRegistry(file), []);
    }

    // 情况 2：怎么杀都不消失 → 如实回 stopped:false / 「未确认消失」，条目保留。
    {
      writeServeRegistry(file, [adoptedEntry]);
      let clock = 0;
      const manager = createServeManager({
        appDir: app,
        engineDir: root,
        nativeDir: join(root, "native"),
        log: () => {},
        readBootId: () => "boot-a",
        readStat: (pid) => statLine({ pid, pgrp: pid, starttime: 777 }),
        readCmdline: () => phpCmdline(8100),
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        groupAlive: () => true,
        kill: () => {},
      });
      manager.reconcile();
      const result = await manager.stop("srv-adopt");
      assert.equal(result.stopped, false);
      assert.match(result.note, /未确认消失/);
      assert.equal(manager.services().length, 1);
      assert.equal(readServeRegistry(file).length, 1);
      await assert.rejects(() => manager.stop("srv-nope"), /没有这个常驻服务 id/);
    }

    // 情况 3：登记里的坏条目在重启时只删条目，不调用 kill。
    {
      writeServeRegistry(file, [adoptedEntry, fakeEntry({ id: "srv-stale", pid: 5555, pgid: 5555, bootId: "boot-old", startTicks: 1 })]);
      const kills = [];
      const manager = createServeManager({
        appDir: app,
        engineDir: root,
        nativeDir: join(root, "native"),
        log: () => {},
        readBootId: () => "boot-a",
        readStat: (pid) => statLine({ pid, pgrp: pid, starttime: 777 }),
        readCmdline: () => phpCmdline(8100),
        kill: (...args) => { kills.push(args); },
      });
      const reconciled = manager.reconcile();
      assert.deepEqual(reconciled.adopted.map((item) => item.id), ["srv-adopt"]);
      assert.deepEqual(reconciled.dropped.map((item) => item.id), ["srv-stale"]);
      assert.deepEqual(kills, [], "清理孤儿条目绝不能杀任何进程");
      assert.deepEqual(readServeRegistry(file).map((item) => item.id), ["srv-adopt"]);
    }
  });

  await test("管理器启动 php 时实际交给统一入口的参数带两个 -d；python 原样", async () => {
    const spawnApp = join(root, "serve-spawn-app");
    const defaultWorkspace = join(spawnApp, "files", "home", ".zcode", "workspace", "default");
    mkdirSync(join(spawnApp, "files", "cli", "php", "bin"), { recursive: true });
    mkdirSync(join(spawnApp, "files", "cli", "python", "bin"), { recursive: true });
    mkdirSync(join(spawnApp, "files", "run"), { recursive: true });
    mkdirSync(defaultWorkspace, { recursive: true });
    writeFileSync(join(spawnApp, "files", "cli", "php", "bin", "php"), "x");
    writeFileSync(join(spawnApp, "files", "cli", "python", "bin", "python3.13"), "x");
    writeFileSync(join(spawnApp, "files", "cli", "registry.json"), JSON.stringify({
      php: { name: "php", version: "1.0.0", kind: "glibc", executable: "bin/php" },
      python: { name: "python", version: "1.0.0", kind: "glibc", executable: "bin/python3.13" },
    }));
    writeFileSync(join(spawnApp, "files", "run", "guard-rules.json"), "{}");
    const calls = [];
    let nextPid = 5001;
    let idCounter = 0;
    const manager = createServeManager({
      appDir: spawnApp,
      engineDir: root,
      nativeDir: join(root, "native"),
      env: { PATH: "/system/bin" },
      log: () => {},
      readBootId: () => "boot-a",
      readStat: (pid) => statLine({ pid, starttime: 555 }),
      spawnProcess: (command, spawnArgs, options) => {
        const pid = nextPid++;
        calls.push({ command, spawnArgs, options, pid });
        return { pid, once() {}, unref() {}, kill() {} };
      },
      portIsFree: async () => true,
      probe: async () => true,
      newId: () => `srv-${++idCounter}`,
    });
    const phpService = await manager.serve({
      tool: "php",
      port: 8080,
      args: ["-S", "127.0.0.1:8080", "-t", "."],
      workspace: defaultWorkspace,
    });
    assert.equal(phpService.state, "running");
    assert.equal(calls[0].command, join(root, "native", "libzctool.so"));
    assert.deepEqual(calls[0].spawnArgs, [
      "run", "--program", "bin/php", "php",
      "-d", "opcache.enable=0", "-d", "opcache.enable_cli=0",
      "-S", "127.0.0.1:8080", "-t", ".",
    ]);
    const pythonService = await manager.serve({
      tool: "python",
      port: 8081,
      args: ["-m", "http.server", "8081", "--bind", "127.0.0.1"],
      workspace: defaultWorkspace,
    });
    assert.equal(pythonService.state, "running");
    assert.deepEqual(calls[1].spawnArgs, [
      "run", "--program", "bin/python3.13", "python",
      "-m", "http.server", "8081", "--bind", "127.0.0.1",
    ]);
  });

  await test("日志安全：父目录 realpath 在工作区里；逐级拒绝符号链接；O_NOFOLLOW + O_EXCL、0600；读尾部也拒绝软链", () => {
    const workspaceRaw = join(root, "ws-log");
    mkdirSync(workspaceRaw, { recursive: true });
    const workspace = realpathSync(workspaceRaw);
    const handle = prepareServeLog(workspace, "srv-log1");
    assert.equal(handle.path, join(workspace, ".zcode", "artifacts", "cli-serve", "srv-log1.log"));
    assert.equal(statSync(handle.path).mode & 0o777, 0o600);
    closeSync(handle.fd);

    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "TOP-SECRET");

    // 读尾部：O_NOFOLLOW，不会顺着软链读工作区外的文件。
    const logDir = join(workspace, ".zcode", "artifacts", "cli-serve");
    symlinkSync(join(outside, "secret.txt"), join(logDir, "srv-evil.log"));
    assert.equal(readServeLogTail(join(logDir, "srv-evil.log")), "", "读日志尾巴不能跟软链");
    // 尾部长截断：只留最后几字节并加省略号。
    writeFileSync(join(logDir, "srv-tail.log"), `${"a".repeat(100)}TAIL`);
    const tail = readServeLogTail(join(logDir, "srv-tail.log"), 8);
    assert.ok(tail.endsWith("TAIL"));
    assert.ok(tail.startsWith("…"));
    // 同一 id 再建日志：O_EXCL 拒绝覆盖。
    assert.throws(() => prepareServeLog(workspace, "srv-log1"), /EEXIST|file already exists/i);

    // 逐级符号链接：.zcode 指向工作区外 → 拒绝，外面不能被写。
    const ws2Raw = join(root, "ws-link");
    mkdirSync(ws2Raw, { recursive: true });
    const ws2 = realpathSync(ws2Raw);
    symlinkSync(outside, join(ws2, ".zcode"));
    assert.throws(() => prepareServeLog(ws2, "srv-link"), /符号链接|不在工作区/);
    assert.equal(existsSync(join(outside, "artifacts")), false);
    // 更深的 cli-serve 目录是软链也不行。
    const ws3Raw = join(root, "ws-link2");
    mkdirSync(join(ws3Raw, ".zcode", "artifacts"), { recursive: true });
    const ws3 = realpathSync(ws3Raw);
    symlinkSync(outside, join(ws3, ".zcode", "artifacts", "cli-serve"));
    assert.throws(() => prepareServeLog(ws3, "srv-link2"), /符号链接|不在工作区/);
    assert.equal(existsSync(join(outside, "srv-link2.log")), false);
    // 不合法的 id 直接拒（挡路径穿越）。
    assert.throws(() => prepareServeLog(workspace, "../evil"), /id 不合法/);
    // 文件不是目录：.zcode 是普通文件 → 拒绝。
    const ws4Raw = join(root, "ws-file");
    mkdirSync(ws4Raw, { recursive: true });
    const ws4 = realpathSync(ws4Raw);
    writeFileSync(join(ws4, ".zcode"), "not a dir");
    assert.throws(() => prepareServeLog(ws4, "srv-file"), /不是目录/);
  });

  await test("rssLimitPercent：纯 helper 规则；/proc/meminfo 读不到回退 rssLimitKb，没有就禁用并记日志；serve tick 共用", async () => {
    assert.equal(resolveRssLimitKb({ rssLimitKb: 1024 }, 10_000), 1024);
    assert.equal(resolveRssLimitKb({ rssLimitPercent: 10 }, 10_000), 1000);
    assert.equal(resolveRssLimitKb({ rssLimitPercent: 10, rssLimitKb: 2048 }, null), 2048);
    const logs = [];
    assert.equal(resolveRssLimitKb({ rssLimitPercent: 10 }, null, { log: (line) => logs.push(line), name: "x" }), 0);
    assert.ok(logs.some((line) => line.includes("禁用内存看门狗")));
    assert.equal(resolveRssLimitKb({ rssLimitPercent: 0, rssLimitKb: 2048 }, 10_000, { log: (line) => logs.push(line) }), 2048);
    const proc = join(root, "fake-proc");
    mkdirSync(proc, { recursive: true });
    writeFileSync(join(proc, "meminfo"), "MemTotal:       8192000 kB\nMemFree: 1 kB\n");
    assert.equal(readTotalMemKb(proc), 8192000);
    assert.equal(readTotalMemKb(join(root, "no-proc")), null);

    const app = join(root, "rss-serve-app");
    mkdirSync(join(app, "files", "run"), { recursive: true });
    writeFileSync(join(app, "files", "run", "guard-rules.json"), "{}");
    writeServeRegistry(serveRegistryFile(app), [fakeEntry({ id: "srv-rss", tool: "php", pid: 1234, pgid: 1234, port: 8200, startTicks: 555 })]);
    const php = catalogEntry("php");
    const saved = { rssLimitKb: php.rssLimitKb, rssLimitPercent: php.rssLimitPercent };
    php.rssLimitPercent = 10;
    php.rssLimitKb = 0;
    const kills = [];
    let alive = true;
    try {
      const manager = createServeManager({
        appDir: app,
        engineDir: root,
        nativeDir: join(root, "native"),
        log: () => {},
        readBootId: () => "boot-a",
        readStat: (pid) => statLine({ pid, pgrp: pid, starttime: 555 }),
        readCmdline: () => phpCmdline(8200),
        groupAlive: () => alive,
        rssOfGroup: () => 5000,
        readTotalMemKb: () => 10_000,
        sleep: async () => {},
        kill: (target, signal) => {
          kills.push([target, signal]);
          if (signal === "SIGKILL") alive = false;
        },
      });
      assert.equal(manager.reconcile().adopted.length, 1);
      manager.tick();
      assert.deepEqual(kills, [[-1234, "SIGKILL"]], "5000 kB > 10% of 10000 kB，应当停掉整组");
    } finally {
      php.rssLimitKb = saved.rssLimitKb;
      php.rssLimitPercent = saved.rssLimitPercent;
    }
  });

  await test("端口探测：没人监听返回 false；有人在 127.0.0.1 上监听时返回 true", async () => {
    const { createServer } = await import("node:net");
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    assert.equal(await probeLoopbackPort(port, { timeoutMs: 500 }), true);
    await new Promise((resolve) => server.close(resolve));
    assert.equal(await probeLoopbackPort(port, { timeoutMs: 200 }), false);
  });

  console.log(failures.length ? `\n${failures.length} 组没过：\n${failures.map((line) => `  - ${line}`).join("\n")}` : `\nok：${passed} 组全部通过`);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(failures.length ? 1 : 0);
}

function publicKeys(object) {
  return Object.keys(object).filter((key) => ["readStat", "readCmdline"].includes(key)).join("+");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
