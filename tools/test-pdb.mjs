import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonChild } from "../engine/debug-session.mjs";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { createPdbAdapters, startExternalPdb } from "../engine/pdb/runtimes.mjs";
import {
  PDB_DRIVER, makeFakeNativeDir, makeTempDir, pidAlive, resolvePython, sleep, waitUntil,
} from "./lib/debug-test-env.mjs";
import { cpSync } from "node:fs";

function parseOk(outcome) {
  assert.equal(outcome.isError, false, outcome.text);
  return JSON.parse(outcome.text);
}

function continueUntil(server, predicate = () => true, maxSteps = 30) {
  return (async () => {
    for (let i = 0; i < maxSteps; i++) {
      const r = await server.callTool("pdb_continue", { timeoutMs: 15_000 });
      const data = r.isError ? null : JSON.parse(r.text);
      if (data && data.kind === "exited") return { event: data, exited: true };
      assert.equal(r.isError, false, r.text);
      if (predicate(data)) return { event: data, exited: false };
    }
    throw new Error("continueUntil 超过步数");
  })();
}

function makeLocalDriverAdapter(python) {
  return async ({ workspace, target, args }) => {
    const child = new JsonChild(python, [PDB_DRIVER, "--workspace", workspace, "--target", target, "--", ...args], {
      cwd: workspace, env: process.env, controlFd: 3, name: "pdb-local-test", detached: true,
    });
    try {
      await child.waitEvent("ready", () => true, 15_000);
      return child;
    } catch (error) {
      await child.close();
      throw error;
    }
  };
}

test("PDB 16 工具全状态机（本地 driver 适配器 + createPdbServer）：断点/步进/安全查看/源码/输出/restart/stop", { timeout: 60_000 }, async (t) => {
  const root = makeTempDir("zc-pdb-server-");
  const target = join(root, "demo.py");
  writeFileSync(target, [
    "def calculate():",
    "    local = 7",
    "    text = 'hello'",
    "    return local + 1",
    "print('before')",
    "result = calculate()",
    "print('result', result)",
    "",
  ].join("\n"));

  const server = createPdbServer({
    workspace: root,
    availability: {
      external: { installed: true, enabled: true, version: "3.13-ext" },
      builtin: { installed: true, enabled: true, version: "3.13" },
    },
    adapters: { external: makeLocalDriverAdapter(resolvePython()), builtin: makeLocalDriverAdapter(resolvePython()) },
  });
  t.after(() => server.close());
  assert.equal(server.tools.length, 16);
  assert.equal(new Set(server.toolNames).size, 16);

  const started = parseOk(await server.callTool("pdb_start", { runtime: "external", path: target, args: [] }));
  assert.equal(started.state, "ready");
  assert.equal(started.runtime.version, "3.13-ext");

  const p1 = parseOk(await server.callTool("pdb_break", { path: target, line: 2 }));
  const p2 = parseOk(await server.callTool("pdb_break", { path: target, line: 7 }));
  assert.equal(parseOk(await server.callTool("pdb_breakpoint_list")).length, 2);
  parseOk(await server.callTool("pdb_breakpoint_delete", { id: p2.id }));
  assert.equal(parseOk(await server.callTool("pdb_breakpoint_list")).length, 1);
  assert.ok(p1.id >= 1);

  // 首次 continue 停首行（第 1 行 def）
  const initial = parseOk(await server.callTool("pdb_continue"));
  assert.equal(initial.kind, "stopped");
  assert.equal(initial.line, 1);
  const hit = parseOk(await server.callTool("pdb_continue"));
  assert.equal(hit.line, 2);

  // next 到第 3 行后 local=7 已赋值
  parseOk(await server.callTool("pdb_next")); // 停在第 3 行 text = 'hello' 之前
  const locals = parseOk(await server.callTool("pdb_locals"));
  assert.equal(locals.local.value, 7);
  assert.equal(parseOk(await server.callTool("pdb_print", { expression: "local" })).value, 7);
  parseOk(await server.callTool("pdb_next")); // 执行 text 赋值，停在第 4 行
  assert.equal(parseOk(await server.callTool("pdb_print", { expression: "text" })).value, "hello");

  // 危险表达式与下划线拒绝且会话不断
  for (const expression of ["local()", "__import__('os')", "local = 9", "local + 1", "local.__class__", "items[0:2]"]) {
    const r = await server.callTool("pdb_print", { expression });
    assert.equal(r.isError, true, expression);
  }

  const src = parseOk(await server.callTool("pdb_source", { path: target, line: 2, context: 1 }));
  assert.equal(src.lines.length, 3);
  assert.match(src.lines[1].text, /local = 7/);

  const stack = parseOk(await server.callTool("pdb_backtrace"));
  assert.equal(stack[0].function, "calculate");
  assert.ok(stack.length <= 32);

  // finish 离开 calculate 回到模块
  parseOk(await server.callTool("pdb_finish"));
  const final = await continueUntil(server, () => false);
  assert.equal(final.exited, true);
  assert.equal(final.event.code, 0);
  const out = parseOk(await server.callTool("pdb_output"));
  assert.match(out.stdout, /before\nresult 8/);

  // 重启重放断点，restart 后仍是 ready
  const restarted = parseOk(await server.callTool("pdb_restart"));
  assert.equal(restarted.state, "ready");
  assert.equal(restarted.breakpoints.length, 1);
  parseOk(await server.callTool("pdb_stop"));
  await server.close();
});

test("PDB 大变量/大输出总预算不会杀会话；整数/schema 不一致被拒也不伤会话", { timeout: 60_000 }, async (t) => {
  const root = makeTempDir("zc-pdb-budget-");
  const target = join(root, "big.py");
  const bigSource = [
    "big_str = 'B' * 300000",
    "big_arr = list(range(50000))",
    "deep = ['x' * 1500 for _ in range(16)]",
    "deep2 = [deep for _ in range(16)]",
    "deep3 = [deep2 for _ in range(16)]",
    "deep4 = [deep3 for _ in range(16)]",
    "huge_int = 10 ** 6000",
    "sur = '\\ud800middle'",
    "many = [f'v{i}' for i in range(200)]",
    "for i in range(30000): print('LINE', i, 'x' * 50)",
    "end_marker = 1",
    "# pure comment line",
    "",
  ].join("\n");
  writeFileSync(target, bigSource);
  const commentLine = bigSource.trimEnd().split("\n").length;

  const adapters = { external: makeLocalDriverAdapter(resolvePython()) };
  const server = createPdbServer({
    workspace: root,
    availability: { external: { installed: true, enabled: true, version: "3.13" } },
    adapters,
  });
  t.after(() => server.close());
  parseOk(await server.callTool("pdb_start", { runtime: "external", path: target }));
  // schema 非法输入全部 isError 且不杀会话
  for (const bad of [{ path: target, line: 1.5 }, { path: target, line: true }, { path: target, line: "3" }, { path: target, line: 0 }]) {
    const r = await server.callTool("pdb_break", bad);
    assert.equal(r.isError, true, JSON.stringify(bad));
  }
  assert.equal((await server.callTool("pdb_continue", { timeoutMs: 50 })).isError, true);
  assert.equal((await server.callTool("pdb_continue", { extraField: 1 })).isError, true);
  assert.equal((await server.callTool("pdb_break", { path: target, line: commentLine })).isError, true, "纯注释行不可设断点");

  const srcLines = (await server.callTool("pdb_source", { path: target, line: 10, context: 0 })).text;
  assert.ok(srcLines.includes("print('LINE'"));

  // 停在 for 行（第 10 行），这里变量全部已赋值
  const bpFor = parseOk(await server.callTool("pdb_break", { path: target, line: 10 }));
  void bpFor;
  parseOk(await server.callTool("pdb_continue")); // 首行 1 big_str
  const stopped = parseOk(await server.callTool("pdb_continue")); // 到断点第 10 行
  assert.equal(stopped.line, 10, JSON.stringify(stopped));

  const localsOutcome = await server.callTool("pdb_locals");
  assert.equal(localsOutcome.isError, false, localsOutcome.text);
  assert.ok(Buffer.byteLength(localsOutcome.text, "utf8") < 512 * 1024, `locals 输出超预算: ${Buffer.byteLength(localsOutcome.text, "utf8")}`);

  const bigPrint = parseOk(await server.callTool("pdb_print", { expression: "big_str" }));
  assert.equal(bigPrint.truncated, true);
  assert.ok(bigPrint.value.length <= 2048);
  const intPrint = parseOk(await server.callTool("pdb_print", { expression: "huge_int" }));
  assert.ok(intPrint.hex && intPrint.truncated);
  const surPrint = parseOk(await server.callTool("pdb_print", { expression: "sur" }));
  assert.equal(surPrint.value, "\ud800middle");

  parseOk(await server.callTool("pdb_breakpoint_delete", { id: 1 }));
  await continueUntil(server, () => false, 40);
  const out = parseOk(await server.callTool("pdb_output"));
  assert.ok(Buffer.byteLength(out.stdout, "utf8") <= 66 * 1024, `stdout 缓冲超上限: ${Buffer.byteLength(out.stdout)}`);
  assert.equal(out.truncated, true);
  assert.ok(out.droppedStdoutBytes > 1_000_000);
  // 会话完全存活，state 正常
  const st = parseOk(await server.callTool("pdb_state"));
  assert.equal(st.state, "exited");
  parseOk(await server.callTool("pdb_stop"));
  await server.close();
});

test("PDB 运行时停用/restart 软链替换的拒绝与无回退；外部目标经真实 startExternalPdb 及孙进程回收", { timeout: 60_000 }, async (t) => {
  const base = makeTempDir("zc-pdb-ext-real-");
  const appDir = join(base, "app");
  const nativeDir = join(base, "native");
  const workspace = join(base, "ws");
  mkdirSync(join(appDir, "files", "cli", "python", "zcode-debug"), { recursive: true });
  cpSync(PDB_DRIVER, join(appDir, "files", "cli", "python", "zcode-debug", "driver.py"));

  // 真实 startExternalPdb 需要一个假 nativeDir/libzctool.so：用 fake nativeDir 包装器 exec 真 Python。
  makeFakeNativeDir({
    nativeDir, appDir, python: resolvePython(),
    java21: "/usr/bin/true", java17: "/usr/bin/true",
  });

  const target = join(workspace, "run.py");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(target, [
    "import subprocess",
    "p = subprocess.Popen(['sleep', '30'])",
    "child_pid = p.pid",
    "print('SPAWNED=' + str(child_pid))",
    "x = 1",
    "",
  ].join("\n"));

  let extEnabled = true;
  const server = createPdbServer({
    workspace,
    availability: () => ({
      external: { installed: true, enabled: extEnabled, version: "3.13" },
      builtin: { installed: true, enabled: true, version: "3.13" },
    }),
    adapters: createPdbAdapters({ appDir, nativeDir, pythonBridge: null }),
  });
  t.after(() => server.close());

  // 不装 python 模块（helpers only）—— startExternalPdb 直接驱动 driver，不 import 第三方
  parseOk(await server.callTool("pdb_start", { runtime: "external", path: target }));
  // 让脚本先 spawn 出 sleep 子进程：第一次 continue 停 line 1，再 break 到第 4 行后 continue 命中
  parseOk(await server.callTool("pdb_break", { path: target, line: 4 }));
  parseOk(await server.callTool("pdb_continue")); // line 1
  const hit = parseOk(await server.callTool("pdb_continue")); // line 4（import/subprocess/Popen 已跑完）
  assert.equal(hit.line, 4);
  // 第 4 行是 print，第 3 行 child_pid = p.pid 已执行 -> locals 可读 child_pid
  const locals = parseOk(await server.callTool("pdb_locals"));
  const childPid = locals.child_pid.value;
  assert.ok(Number.isSafeInteger(childPid) && pidAlive(childPid), `子进程应在运行：${childPid}`);

  // 运行时中途被停用：非 stop 工具立即拒绝且不自动切内置；pdb_stop 仍然可用。
  extEnabled = false;
  const rejectedContinue = await server.callTool("pdb_continue", {});
  assert.equal(rejectedContinue.isError, true);
  assert.match(rejectedContinue.text, /停用|不会切换到其它运行时/);
  const stopWhileDisabled = parseOk(await server.callTool("pdb_stop"));
  assert.equal(stopWhileDisabled.state, "exited");
  await waitUntil(() => !pidAlive(childPid), 8000, "stop 回收外置调试进程组中的 sleep 孙进程");

  // 运行时恢复后测软链替换：start 后把另一个 .py 换成指向外部的软链，restart 必须拒绝。
  extEnabled = true;
  const linkTarget = join(workspace, "link.py");
  writeFileSync(linkTarget, "y = 1\n");
  parseOk(await server.callTool("pdb_start", { runtime: "external", path: linkTarget }));
  const outsideFile = join(base, "outside.py");
  writeFileSync(outsideFile, "y = 2\n");
  // 删除原文件放软链（restart 重新 resolveWorkspaceFile 必须抓到软链）
  const { rmSync } = await import("node:fs");
  rmSync(linkTarget);
  symlinkSync(outsideFile, linkTarget);
  const restartSymlink = await server.callTool("pdb_restart");
  assert.equal(restartSymlink.isError, true, "restart 未抓到软链替换");
  assert.match(restartSymlink.text, /符号链接|软链|真实路径/);
  parseOk(await server.callTool("pdb_stop"));
  await server.close();
});
