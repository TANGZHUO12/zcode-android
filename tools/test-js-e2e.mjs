#!/usr/bin/env node
// zcode_js Mac 真实 Worker fd3 E2E（无 mock：真实 spawn 目标、真实控制 Worker connectToMainThread + 独占 fd3、真实预载护栏文件）。
// 运行：node tools/test-js-e2e.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, symlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createJsServer } from "../engine/js/server.mjs";
import { createJsTargetSession, JsTargetSession } from "../engine/js/session.mjs";
import { JS_SERVER_NAME, JS_TOOLS, JS_FORBIDDEN_TOOL_NAMES } from "../engine/js/protocol.mjs";
import {
  createEngineFixture, makeDocxBuffer, isGroupAlive, waitGroupGone, callOk, callFail, sleep, makeTempRoot, SRC_ENGINE_DIR,
} from "./test-js-helpers.mjs";

const fixture = createEngineFixture({ scratch: makeTempRoot("zcode-js-e2e-") });
const targetNodeBin = process.execPath;
const allServers = new Set();
const trackedPgids = new Set();

function makeServer(ws, extra = {}) {
  const baseEnv = fixture.makeBaseEnv({
    ZCODE_ACCESS_TOKEN: "ENGINE_ACCESS_TOKEN_TRAP_123456",
    ZCODE_CLI_ADMIN_TOKEN: "CLI_ADMIN_TOKEN_TRAP_7890",
    ZCODE_DEBUG_BROKER_TOKEN: "BROKER_TOKEN_TRAP_ABC",
    ZCODE_PYTHON_BRIDGE_TOKEN: "PY_BRIDGE_TOKEN_TRAP_DEF",
    HTTP_PROXY: "http://user:proxy_password@127.0.0.1:59999",
    NODE_OPTIONS: "--inspect=0.0.0.0:9229",
    LD_PRELOAD: "/nonexistent/should-not-be-preloaded.so",
    ...(extra.baseEnv || {}),
  });
  const s = createJsServer({
    workspace: ws,
    engineDir: fixture.engineDir,
    nativeDir: join(fixture.appDir, "native-empty"),
    nodeBin: targetNodeBin,
    verifyNodeBin: targetNodeBin,
    baseEnv,
    log: () => {},
    ...extra,
  });
  allServers.add(s);
  return s;
}

async function runGroup(name, fn) {
  const ws = fixture.createWorkspace(name);
  const server = makeServer(ws);
  try {
    await fn(ws, server);
    await server.close("group done");
    server.closeSync();
  } catch (error) {
    await server.close("group failed").catch(() => {});
    server.closeSync();
    throw error;
  }
}

let passed = 0;
const _tests = [];
const test = (name, body) => _tests.push([name, body]);

test("CJS 首行前暂停、stdoutAtPause 空、目标内 execArgv/env/inspector 干净、参数 --inspect 仅字面量", async () => {
  await runGroup("e2e-cjs", async (ws, server) => {
    const script = join(ws, "main.cjs");
    const dumpPath = join(ws, "dump.json");
    writeFileSync(script, [
      "const first = 1;",
      "process.stdout.write('after line1\\n');",
      "const info = {",
      "  execArgv: process.execArgv,",
      "  execPath: process.execPath,",
      "  hasAccessToken: 'ZCODE_ACCESS_TOKEN' in process.env,",
      "  hasCliAdmin: 'ZCODE_CLI_ADMIN_TOKEN' in process.env,",
      "  hasDebugBroker: 'ZCODE_DEBUG_BROKER_TOKEN' in process.env,",
      "  hasHttpProxy: 'HTTP_PROXY' in process.env,",
      "  nodeOptions: process.env.NODE_OPTIONS || '',",
      "  ldPreload: process.env.LD_PRELOAD || null,",
      "  inspectorUrl: require('node:inspector').url() || null,",
      "  argvTail: process.argv.slice(2),",
      "};",
      `require('node:fs').writeFileSync(${JSON.stringify(dumpPath)}, JSON.stringify(info));`,
      "process.stdout.write('saved\\n');",
    ].join("\n"));

    const st = await callOk(server, "js_start", { path: script, args: ["--inspect=127.0.0.1:9777", "--debug"] });
    trackedPgids.add(st.pgid);
    assert.equal(st.state, "stopped");
    assert.equal(st.entryPaused, true);
    assert.equal(st.location.line, 1);
    assert.equal(st.location.path, script);
    assert.equal(st.stdoutAtPause, "");
    assert.equal((await callOk(server, "js_output", {})).stdout, "");

    const bt = await callOk(server, "js_backtrace", {});
    assert(bt.frames.length >= 1);
    for (const f of bt.frames) {
      assert(!("scopeChain" in f) && !("this" in f), "帧不得包含原始 scopeChain/this");
      if (!f.inWorkspace) assert(!("scopes" in f), "非工作区帧不得带 scopes");
    }

    // 断在独立语句行 line 2（对象字面量属性行不是独立语句位置，V8 会顺延）
    const bp = await callOk(server, "js_break", { path: script, line: 2 });
    assert.equal((await callOk(server, "js_breakpoint_list", {})).length, 1);
    const c1 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(c1.state, "stopped");
    assert.equal(c1.location.line, 2);
    assert.equal(c1.stdoutAtPause, "", "停在 line 2 断点时 line 2 的 stdout 尚未执行");

    await callOk(server, "js_breakpoint_delete", { id: bp.id });
    assert.equal((await callOk(server, "js_breakpoint_list", {})).length, 0);
    await callFail(server, "js_break", { path: script, line: 4, condition: "true" });

    const fin = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(fin.state, "exited");
    assert.equal(fin.exitCode, 0);
    assert.equal(fin.signal, null);

    const info = JSON.parse(readFileSync(dumpPath, "utf8"));
    assert(!info.execArgv.some((a) => a.includes("bootstrap.mjs")), `execArgv 含 bootstrap：${info.execArgv}`);
    assert(!info.execArgv.some((a) => a.startsWith("--inspect") || a.startsWith("--debug")));
    assert(!info.execArgv.includes("--import"));
    assert.equal(info.hasAccessToken, false);
    assert.equal(info.hasCliAdmin, false);
    assert.equal(info.hasDebugBroker, false);
    assert.equal(info.hasHttpProxy, false);
    assert(!info.nodeOptions.includes("--inspect"));
    assert(!info.nodeOptions.includes("bootstrap.mjs"));
    assert.equal(info.ldPreload, null);
    assert.equal(info.inspectorUrl, null);
    assert.equal(info.execPath, targetNodeBin);
    assert.deepEqual(info.argvTail, ["--inspect=127.0.0.1:9777", "--debug"]);

    assert.equal((await callOk(server, "js_output", {})).stdout, "after line1\nsaved\n");
    assert.equal((await callOk(server, "js_output", {})).stdout, "");
    assert.equal((await callOk(server, "js_state", {})).state, "exited");
    await callOk(server, "js_stop", {});
    assert(await waitGroupGone(st.pgid, 3000), "目标进程组在退出后应彻底消失");
  });
});

test("ESM 首行前暂停、js_source 只读与 schema 多余字段拒绝", async () => {
  await runGroup("e2e-esm", async (ws, server) => {
    writeFileSync(join(ws, "helper.mjs"), "export const BASE = 40;\nexport function inc(v) { return v + 2; }\n");
    const script = join(ws, "main.mjs");
    writeFileSync(script, [
      "import { BASE, inc } from './helper.mjs';",
      "const answer = inc(BASE);",
      "process.stdout.write('esm answer=' + answer + '\\n');",
    ].join("\n"));

    const st = await callOk(server, "js_start", { path: script });
    trackedPgids.add(st.pgid);
    assert.equal(st.state, "stopped");
    assert.equal(st.stdoutAtPause, "");
    assert(st.location.path === script && st.location.line <= 2);

    const loc = await callOk(server, "js_locals", {});
    assert(loc.variables.some((v) => v.name === "inc"));

    const src = await callOk(server, "js_source", { path: script, line: 2, context: 1 });
    assert(src.lines.some((l) => l.line === 2 && l.text.includes("inc(BASE)")));
    await callFail(server, "js_source", { path: script, line: 2, extra: 1 });

    const fin = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(fin.exitCode, 0);
    assert.match(fin.stdoutTail, /esm answer=42/);
  });
});

test("step / next / finish 精确行号与闭包局部变量", async () => {
  await runGroup("e2e-steps", async (ws, server) => {
    const script = join(ws, "steps.cjs");
    writeFileSync(script, [
      "function leaf(a) {",        // 1
      "  const doubled = a * 2;",   // 2
      "  return doubled + 1;",      // 3
      "}",                          // 4
      "function mid(x) {",          // 5
      "  const inner = leaf(x);",   // 6
      "  return inner + 10;",       // 7
      "}",                          // 8
      "const r = mid(5);",          // 9
      "const done = r + 0;",        // 10
      "process.stdout.write('steps done=' + done + '\\n');", // 11
    ].join("\n"));

    const st = await callOk(server, "js_start", { path: script });
    trackedPgids.add(st.pgid);
    assert.equal(st.location.line, 9, "function 声明不占顶层执行行，首行顶层可执行语句为第 9 行");
    assert.equal(st.stdoutAtPause, "");

    // 从入口暂停行 next：越过 mid 调用停在 line 10
    const n1 = await callOk(server, "js_next", { timeoutMs: 10_000 });
    assert.equal(n1.state, "stopped");
    assert.equal(n1.location.line, 10, `next 应停在 10 行，实际 ${n1.location.line}`);

    // restart 回到入口 line 9（无断点重放数为 0），从 line 9 step 进 mid
    const rr = await callOk(server, "js_restart", {});
    assert.equal(rr.entryPaused, true);
    assert.equal(rr.replayedCount, 0);

    const s1 = await callOk(server, "js_step", { timeoutMs: 10_000 });
    assert.equal(s1.state, "stopped");
    assert.equal(s1.location.line, 6, `step 应进入 mid 停在第 6 行，实际 ${s1.location.line}`);

    const n2 = await callOk(server, "js_next", { timeoutMs: 10_000 });
    assert.equal(n2.location.line, 7);
    const locals = await callOk(server, "js_locals", {});
    assert.equal(locals.variables.find((v) => v.name === "inner")?.value, 11, "next 越过 leaf 后 inner 已算出 11");

    const f1 = await callOk(server, "js_finish", { timeoutMs: 10_000 });
    assert.equal(f1.state, "stopped");
    assert(f1.location.inWorkspace && (f1.location.line === 9 || f1.location.line === 10));

    const fin = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(fin.exitCode, 0);
    assert(fin.stdoutTail.includes("steps done=21"), fin.stdoutTail);

    // 显式断在函数内 line 7：continue 从入口 line 9 停在 line 7
    await callOk(server, "js_restart", {});
    await callOk(server, "js_break", { path: script, line: 7 });
    const cbp = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(cbp.state, "stopped");
    assert.equal(cbp.location.line, 7);
    await callOk(server, "js_stop");
  });
});

test("properties 下钻、getter 不执行、句柄归属与跨暂停作废、print 正反例且不杀会话", async () => {
  await runGroup("e2e-props-print", async (ws, server) => {
    const script = join(ws, "obj.cjs");
    writeFileSync(script, [
      "const item = { a: { b: { c: 42, arr: [7, 8] } }, name: 'zcode', count: 5, get evilGetter() { throw new Error('getter must not run'); } };", // 1
      "function scopeFn(v) {",      // 2
      "  const localNum = v + 3 + (item.count - 5);", // 3（引用 item 使其进入 scopeFn 闭包作用域）
      "  const marker = 777;",       // 4
      "  process.stdout.write('hit\\n');", // 5
      "  return marker + localNum;", // 6
      "}",                          // 7
      "scopeFn(9);",                // 8
      "scopeFn(10);",               // 9
    ].join("\n"));
    await callOk(server, "js_start", { path: script });
    await callOk(server, "js_break", { path: script, line: 5 });
    const c1 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(c1.state, "stopped");
    trackedPgids.add(c1.pgid);

    const locals = await callOk(server, "js_locals", { frame: 0 });
    const vMap = Object.fromEntries(locals.variables.map((v) => [v.name, v]));
    assert.equal(vMap.v.value, 9);
    assert.equal(vMap.localNum.value, 12);
    assert(locals.boundary.includes("Proxy") && locals.boundary.includes("bound getter"));
    assert(typeof vMap.item.handle === "string");

    const props1 = await callOk(server, "js_properties", { handle: vMap.item.handle, maxProperties: 64 });
    const pm = Object.fromEntries(props1.properties.map((p) => [p.name, p]));
    assert.equal(pm.count.value, 5);
    assert.equal(pm.name.value, "zcode");
    assert(pm.evilGetter.accessor === true, "getter 应列为 accessor 且不调用（调用会抛错）");
    assert.equal("value" in pm.evilGetter, false);

    // 下钻 a -> b -> arr
    const pA = await callOk(server, "js_properties", { handle: pm.a.handle });
    const pmA = Object.fromEntries(pA.properties.map((p) => [p.name, p]));
    const pB = await callOk(server, "js_properties", { handle: pmA.b.handle });
    const pmB = Object.fromEntries(pB.properties.map((p) => [p.name, p]));
    assert.equal(pmB.c.value, 42);
    const pArr = await callOk(server, "js_properties", { handle: pmB.arr.handle });
    const pArrMap = Object.fromEntries(pArr.properties.map((p) => [p.name, p]));
    assert.equal(pArrMap["0"].value, 7);
    assert.equal(pArrMap["1"].value, 8);
    assert.equal(pArrMap.length.value, 2);

    // 伪造句柄 broker 侧直接拒
    await callFail(server, "js_properties", { handle: "h999999" });

    // print 正向
    const checks = [
      ["item.count + localNum * 2", 29],
      ["item.a.b.arr[1] === 8 && item.name === 'zcode'", true],
      ["item.a?.b?.c ?? 0", 42],
      ["item.a.missing?.deep ?? 'fallback'", "fallback"],
      ["typeof item", "object"],
      ["typeof localNum", "number"],
      ["!(localNum === 12)", false],
      ["item.name.length", 5],
      ["item.name[0]", "z"],
      ["1 || missingLocalVarNeverRead", 1],
      ["'x' ?? missingLocalVarNeverRead", "x"],
    ];
    for (const [expr, expected] of checks) {
      const r = await callOk(server, "js_print", { expression: expr });
      assert.equal(r.result.value, expected, `print(${expr}) => ${JSON.stringify(r.result)} 期望 ${expected}`);
    }

    // print 反例：全返回错误且目标仍然暂停存活
    for (const expr of [
      "process.exit(1)",
      "item.evilGetter",
      "item.constructor",
      "item.prototype",
      'item["\\u005f_proto__"]',
      "item.count = 6",
      "scopeFn(1)",
      "item.toString()",
      "globalThis",
      "new Object()",
    ]) {
      await callFail(server, "js_print", { expression: expr });
    }
    assert.equal((await callOk(server, "js_state", {})).state, "stopped", "反例 print 不得杀死或恢复目标");
    assert.equal((await callOk(server, "js_print", { expression: "marker" })).result.value, 777);

    // 第二次暂停：旧句柄作废
    const c2 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(c2.state, "stopped");
    await callFail(server, "js_properties", { handle: vMap.item.handle });
    const loc2 = await callOk(server, "js_locals", {});
    assert.equal(loc2.variables.find((v) => v.name === "v")?.value, 10);

    const fin = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(fin.exitCode, 0);
  });
});

test("同步死循环 pause / 保持 / resume / 二次 pause / stop 杀整组（含孙进程）", async () => {
  await runGroup("e2e-loop", async (ws, server) => {
    const script = join(ws, "loop.cjs");
    writeFileSync(script, [
      "process.stdout.write('before loop\\n');",
      "const { spawn } = require('node:child_process');",
      "const gc = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });",
      "let count = 0;",
      "while (true) {",
      "  count++;",
      "}",
    ].join("\n"));
    // 行号：1 stdout, 2 require, 3 spawn gc, 4 let count, 5 while, 6 count++

    const st = await callOk(server, "js_start", { path: script });
    trackedPgids.add(st.pgid);
    const c1 = await callOk(server, "js_continue", { timeoutMs: 1800 });
    assert.equal(c1.state, "running");
    assert.equal(c1.timedOut, true);

    // 一次 pause：中断忙循环
    const p1 = await callOk(server, "js_pause", { timeoutMs: 10_000 });
    assert.equal(p1.state, "stopped");
    assert.equal(p1.location.path, script);
    assert(p1.location.line === 5 || p1.location.line === 6, `pause 应停在循环行：${p1.location.line}`);

    // 保持暂停：隔 350ms 计数器不变、再次 pause 返回 alreadyPaused
    const l1 = await callOk(server, "js_locals", {});
    const cnt1 = l1.variables.find((v) => v.name === "count")?.value;
    assert.equal(typeof cnt1, "number");
    await sleep(350);
    const pStay = await callOk(server, "js_pause", { timeoutMs: 5000 });
    assert.equal(pStay.state, "stopped");
    assert.equal(pStay.alreadyPaused, true);
    const lStay = await callOk(server, "js_locals", {});
    assert.equal(lStay.variables.find((v) => v.name === "count")?.value, cnt1, "保持暂停时计数器必须冻结");

    // resume：恢复运行后计数器明显增长（随后 short timeout 返回 timedOut）
    const c2 = await callOk(server, "js_continue", { timeoutMs: 1000 });
    assert.equal(c2.timedOut, true);
    assert.equal(c2.state, "running");

    // 二次 pause
    const p2 = await callOk(server, "js_pause", { timeoutMs: 10_000 });
    assert.equal(p2.state, "stopped");
    const l2 = await callOk(server, "js_locals", {});
    const cnt2 = l2.variables.find((v) => v.name === "count")?.value;
    assert(cnt2 > cnt1, `resume 后计数器应增长（${cnt1} -> ${cnt2}）`);

    // stop：绕过/正常杀整个 pgid（含同组孙进程 gc）
    const sres = await callOk(server, "js_stop", {});
    assert.equal(sres.stopped, true);
    assert(await waitGroupGone(st.pgid, 5000), "js_stop 后整个进程组（含孙进程）必须消失");
  });
});

test("自然退出 0、exit(7)（原样保留退出码）与 js_restart 后再运行", async () => {
  await runGroup("e2e-exits", async (ws, server) => {
    const s7 = join(ws, "exit7.cjs");
    writeFileSync(s7, "process.stdout.write('exiting with 7\\n');\nprocess.exit(7);\n");
    const st1 = await callOk(server, "js_start", { path: s7 });
    trackedPgids.add(st1.pgid);
    const e1 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(e1.state, "exited");
    assert.equal(e1.exitCode, 7);
    assert.equal(e1.signal, null);
    assert(await waitGroupGone(st1.pgid, 3000));
    await callFail(server, "js_continue"); // 已退出后不能 continue

    const rr = await callOk(server, "js_restart", {});
    assert.equal(rr.state, "stopped");
    const e2 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(e2.exitCode, 7);
    await callOk(server, "js_stop");

    const s0 = join(ws, "exit0.cjs");
    writeFileSync(s0, "process.stdout.write('natural zero\\n');\nprocess.exit(0);\n");
    await callOk(server, "js_start", { path: s0 });
    const z = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(z.exitCode, 0);
    assert.equal(z.signal, null);
    await callOk(server, "js_stop", {});

    // 自然跑完（不显式 process.exit）退出 0
    const sN = join(ws, "natural.cjs");
    writeFileSync(sN, "process.stdout.write('ran to end\\n');\n");
    await callOk(server, "js_start", { path: sN });
    const nat = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(nat.state, "exited");
    assert.equal(nat.exitCode, 0);
  });
});

test("EOF 杀组：broker 关闭自身 fd3 端 与 目标主线程关闭 fd3，均整组消亡", async () => {
  const ws = fixture.createWorkspace("e2e-eof");
  const mkTarget = (name, src) => {
    const p = join(ws, name);
    writeFileSync(p, src);
    return p;
  };
  const baseOpts = {
    workspace: ws,
    engineDir: fixture.engineDir,
    nativeDir: join(fixture.appDir, "native-empty"),
    nodeBin: targetNodeBin,
    baseEnv: fixture.makeBaseEnv(),
  };

  // Case A：目标循环中，broker 侧直接 destroy fd3
  const tA = mkTarget("loop-a.cjs", "process.stdout.write('A running\\n');\nwhile (true) {}\n");
  const sA = new JsTargetSession({ ...baseOpts, target: tA });
  trackedPgids.add(sA.pgid);
  await sA.start({ breakpoints: [] });
  sA.resume("continue").catch(() => {});
  await sleep(300);
  assert(isGroupAlive(sA.pgid), "EOF 前目标组应活着");
  sA.control.destroy();
  assert(await waitGroupGone(sA.pgid, 5000), "broker 端关闭 fd3 后必须杀整个目标组");
  sA.closeSync();

  // Case B：目标业务代码自己 closeSync(3)，Worker 独占 socket 感知 EOF/错误并 fail closed 杀组
  const tB = mkTarget("close-b.cjs", "process.stdout.write('B closing fd3\\n');\nrequire('node:fs').closeSync(3);\nsetInterval(() => {}, 1000);\n");
  const sB = new JsTargetSession({ ...baseOpts, target: tB });
  await sB.start({ breakpoints: [] });
  trackedPgids.add(sB.pgid);
  sB.resume("continue").catch(() => {});
  assert(await waitGroupGone(sB.pgid, 5000), "目标侧关 fd3 后控制 Worker 必须 fail closed 杀整组");
  sB.closeSync();
});

test("fork / Worker 不递归：普通 fork/Worker 继承干净 execArgv，显式 --import bootstrap 的 Worker 也只清理不嵌套，业务同名模块正常", async () => {
  await runGroup("e2e-fork-worker", async (ws, server) => {
    mkdirSync(join(ws, "business"), { recursive: true });
    writeFileSync(join(ws, "business/bootstrap.mjs"), "process.stdout.write('biz-bootstrap-ran\\n');\nexport const VALUE = 777;\n");
    writeFileSync(join(ws, "fork-child.cjs"), [
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'fork-result.json'), JSON.stringify({",
      "  pid: process.pid,",
      "  execArgv: process.execArgv,",
      "  hasImportBootstrap: process.execArgv.some((a, i) => a === '--import' && String(process.execArgv[i + 1]).includes('bootstrap.mjs')),",
      "  hasAccessToken: 'ZCODE_ACCESS_TOKEN' in process.env,",
      "}));",
      "process.exit(0);",
    ].join("\n"));
    writeFileSync(join(ws, "biz-worker.cjs"), [
      "const { parentPort } = require('node:worker_threads');",
      "parentPort.postMessage({ execArgv: process.execArgv });",
    ].join("\n"));

    writeFileSync(join(ws, "w2-inject.mjs"), "import { parentPort } from 'node:worker_threads';\nparentPort.postMessage({ execArgv: process.execArgv });\n");
    const main = join(ws, "main-fork.cjs");
    writeFileSync(main, [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const { fork } = require('node:child_process');",
      "const { Worker } = require('node:worker_threads');",
      "(async () => {",
      "  const child = fork('./fork-child.cjs', [], { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });",
      "  await new Promise((res) => child.once('exit', res));",
      "  const w1 = new Worker(path.join(__dirname, 'biz-worker.cjs'));",
      "  const m1 = await new Promise((res, rej) => { w1.once('message', res); w1.once('error', rej); });",
      "  await w1.terminate();",
      "  const bootPath = path.join(process.env.ZCODE_ENGINE_DIR, 'js', 'bootstrap.mjs');",
      "  const w2 = new Worker(path.join(__dirname, 'w2-inject.mjs'), {",
      "    execArgv: ['--import', bootPath],",
      "  });",
      "  const m2 = await new Promise((res, rej) => { w2.once('message', res); w2.once('error', rej); });",
      "  await w2.terminate();",
      "  const mod = await import('./business/bootstrap.mjs');",
      "  fs.writeFileSync(path.join(__dirname, 'fork-summary.json'), JSON.stringify({ m1, m2, dyn: mod.VALUE }));",
      "})().catch((e) => { process.stderr.write('ERR:' + e.stack + '\\n'); process.exit(5); });",
    ].join("\n"));

    const st = await callOk(server, "js_start", { path: main });
    trackedPgids.add(st.pgid);
    const fin = await callOk(server, "js_continue", { timeoutMs: 25_000 });
    assert.equal(fin.exitCode, 0, `目标应自然退出 0：${JSON.stringify(fin).slice(0, 500)}`);
    assert(fin.stdoutTail.includes("biz-bootstrap-ran"), `业务同名 bootstrap.mjs 必须正常执行：${fin.stdoutTail}`);

    const fRes = JSON.parse(readFileSync(join(ws, "fork-result.json"), "utf8"));
    assert.equal(fRes.hasImportBootstrap, false, "fork 子进程不得继承 --import bootstrap（防递归门控死锁）");
    assert(!fRes.execArgv.some((a) => String(a).includes("bootstrap.mjs")));
    assert.equal(fRes.hasAccessToken, false, "fork 子进程也不带引擎 access token");

    const summary = JSON.parse(readFileSync(join(ws, "fork-summary.json"), "utf8"));
    assert(!summary.m1.execArgv.some((a) => String(a).includes("bootstrap.mjs")), "业务 Worker execArgv 已被清理");
    assert(!summary.m2.execArgv.some((a) => String(a).includes("bootstrap.mjs")), "显式带 --import bootstrap 的非主线程分支也精确清理自身 execArgv");
    assert.equal(summary.dyn, 777);
    assert(await waitGroupGone(st.pgid, 3000));
  });
});

test("stop / restart / 断点重放（运行期新增与删除断点都按重放结果生效）", async () => {
  await runGroup("e2e-replay", async (ws, server) => {
    const script = join(ws, "replay.cjs");
    writeFileSync(script, "let a = 1;\na += 1;\nconst b = a + 10;\nprocess.stdout.write('b=' + b + '\\n');\n");
    const st = await callOk(server, "js_start", { path: script, breakpoints: [{ path: script, line: 2 }] });
    trackedPgids.add(st.pgid);
    await callOk(server, "js_break", { path: script, line: 3 });
    assert.equal((await callOk(server, "js_breakpoint_list", {})).length, 2);

    const c1 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(c1.location.line, 2);

    await callOk(server, "js_stop", {});
    assert(await waitGroupGone(st.pgid, 3000), "stop 后整组消失");
    await callOk(server, "js_stop", {}); // 重复 stop 安全

    // 重新 start -> 运行期加断点 -> restart 重放
    await callOk(server, "js_start", { path: script, breakpoints: [{ path: script, line: 2 }] });
    await callOk(server, "js_break", { path: script, line: 3 });
    const rr1 = await callOk(server, "js_restart", {});
    assert.equal(rr1.replayedCount, 2);
    assert.equal(rr1.breakpoints.length, 2);
    const rc1 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(rc1.location.line, 2, "重放的 line 2 断点必须在 continue 后真实命中");

    // 删除 line 2 断点后 restart 只重放 line 3
    const list = await callOk(server, "js_breakpoint_list", {});
    const line2Item = list.find((x) => x.line === 2);
    await callOk(server, "js_breakpoint_delete", { id: line2Item.id });
    const rr2 = await callOk(server, "js_restart", {});
    assert.equal(rr2.replayedCount, 1);
    assert.equal(rr2.breakpoints.length, 1);
    assert.equal(rr2.breakpoints[0].line, 3);
    const rc2 = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(rc2.location.line, 3, "已删的 line 2 断点不应再停，直停 line 3");
    await callOk(server, "js_stop");
  });
});

test("多会话隔离：两个独立 server 实例互不影响（pgid 隔离、句柄跨会话拒绝、stop A 不影响 B）", async () => {
  const wsA = fixture.createWorkspace("iso-a");
  const wsB = fixture.createWorkspace("iso-b");
  writeFileSync(join(wsA, "a.cjs"), "const vA = 11;\nfunction f() {\n  return vA + 1;\n}\nf();\n");
  writeFileSync(join(wsB, "b.cjs"), "const vB = 99;\nfunction g() {\n  return vB + 1;\n}\ng();\n");

  const sA = makeServer(wsA);
  const sB = makeServer(wsB);
  try {
    const stA = await callOk(sA, "js_start", { path: join(wsA, "a.cjs") });
    const stB = await callOk(sB, "js_start", { path: join(wsB, "b.cjs") });
    trackedPgids.add(stA.pgid);
    trackedPgids.add(stB.pgid);
    assert.notEqual(stA.pgid, stB.pgid);
    assert(isGroupAlive(stA.pgid) && isGroupAlive(stB.pgid));

    await callOk(sA, "js_break", { path: join(wsA, "a.cjs"), line: 4 });
    await callOk(sA, "js_continue", { timeoutMs: 10_000 });
    const locA = await callOk(sA, "js_locals", {});
    const handleA = locA.variables.find((v) => v.handle)?.handle;
    if (handleA) {
      // B 会话从未 mint 过这个 handle -> B 侧拒绝；A 自己也不能跨 session 混用 B 的 handle
      await callFail(sB, "js_properties", { handle: handleA });
    }

    await callOk(sA, "js_stop", {});
    assert(await waitGroupGone(stA.pgid, 3000), "A stop 后 A 组消失");
    assert(isGroupAlive(stB.pgid), "A stop 绝不能杀 B 的 pgid");
    assert.equal((await callOk(sB, "js_state", {})).state, "stopped");

    const finB = await callOk(sB, "js_continue", { timeoutMs: 10_000 });
    assert.equal(finB.exitCode, 0);
    await callOk(sB, "js_stop");
  } finally {
    await sA.close();
    await sB.close();
  }
});

function makeMcpClient(child) {
  let nextId = 1;
  const pending = new Map();
  let buf = "";
  let stderrTail = "";
  child.stderr.on("data", (d) => { stderrTail = (stderrTail + d.toString("utf8")).slice(-3000); });
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const { resolve: r, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        r(msg);
      }
    }
  });
  return {
    call(method, params = {}, timeoutMs = 30_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP ${method} 超时；子进程 stderr: ${stderrTail}`));
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    async tool(name, args = {}, timeoutMs = 30_000) {
      return this.call("tools/call", { name, arguments: args }, timeoutMs);
    },
  };
}

test("多会话隔离（真实 agent-server stdio MCP 子进程）：协议 19 工具、禁用名 -32602、stdin EOF 只杀自己目标组", async () => {
  const wsA = fixture.createWorkspace("mcp-a");
  const wsB = fixture.createWorkspace("mcp-b");
  writeFileSync(join(wsA, "pa.cjs"), "const x = 1;\nprocess.stdout.write('A ran\\n');\n");
  writeFileSync(join(wsB, "pb.cjs"), "const y = 2;\nprocess.stdout.write('B ran\\n');\n");

  const agentPath = join(SRC_ENGINE_DIR, "js", "agent-server.mjs");
  const spawnMcp = (ws) => {
    const env = fixture.makeBaseEnv({
      ZCODE_NODE_BIN: targetNodeBin,
      ZCODE_ENGINE_DIR: fixture.engineDir,
    });
    delete env.ZCODE_NATIVE_DIR;
    const child = spawn(targetNodeBin, [agentPath], { cwd: ws, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const exitP = new Promise((r) => child.once("exit", r));
    return { child, client: makeMcpClient(child), exitP };
  };

  const a = spawnMcp(wsA);
  const b = spawnMcp(wsB);
  try {
    const initA = await a.client.call("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(initA.result.serverInfo.name, JS_SERVER_NAME);
    const listA = await a.client.call("tools/list");
    assert.equal(listA.result.tools.length, 19);
    assert.deepEqual(listA.result.tools.map((t) => t.name).sort(), [...JS_TOOLS].sort());

    for (const forbidden of ["js_eval", "js_exec", "js_call", "js_repl", "js_attach", "js_cdp"]) {
      const r = await a.client.tool(forbidden, { expression: "1+1" });
      assert(r.error && r.error.code === -32602, `MCP 层 ${forbidden} 应返回 -32602：${JSON.stringify(r)}`);
    }
    assert(JS_FORBIDDEN_TOOL_NAMES.length >= 6);

    const sA = await a.client.tool("js_start", { path: join(wsA, "pa.cjs") });
    const sB = await b.client.tool("js_start", { path: join(wsB, "pb.cjs") });
    assert.equal(sA.result.isError, false, JSON.stringify(sA));
    assert.equal(sB.result.isError, false, JSON.stringify(sB));
    const parsedA = JSON.parse(sA.result.content[0].text);
    const parsedB = JSON.parse(sB.result.content[0].text);
    trackedPgids.add(parsedA.pgid);
    trackedPgids.add(parsedB.pgid);
    assert(isGroupAlive(parsedA.pgid) && isGroupAlive(parsedB.pgid));

    // 关闭 A 的 stdin -> agent-server 自含 closeSync 清理 A 的目标组，不影响 B
    a.child.stdin.end();
    await Promise.race([a.exitP, sleep(5000).then(() => { throw new Error("MCP A 未在 stdin EOF 后退出"); })]);
    assert(await waitGroupGone(parsedA.pgid, 4000), "A MCP 退出后 A 的目标进程组必须被回收");
    assert(isGroupAlive(parsedB.pgid), "B 的目标组不受 A 退出影响");
    const stB = await b.client.tool("js_state", {});
    assert.equal(stB.result.isError, false);
    assert.equal(JSON.parse(stB.result.content[0].text).state, "stopped");

    await b.client.tool("js_stop", {});
    assert(await waitGroupGone(parsedB.pgid, 3000));
    b.child.stdin.end();
    await Promise.race([b.exitP, sleep(5000)]);
  } finally {
    try { a.child.kill("SIGKILL"); } catch { /* 忽略 */ }
    try { b.child.kill("SIGKILL"); } catch { /* 忽略 */ }
    try { process.kill(-a.child.pid, "SIGKILL"); } catch { /* 忽略 */ }
    try { process.kill(-b.child.pid, "SIGKILL"); } catch { /* 忽略 */ }
  }
});

test("getProperties 归属/无副作用边界 + 挂起 1.5–2s 墙钟同步作废句柄并杀真实 pgid（fd3 丢包注入）", async () => {
  await runGroup("e2e-getprops-timeout", async (ws, server) => {
    const script = join(ws, "proxy-ok.cjs");
    writeFileSync(script, [
      "let trapCount = 0;",
      "const myProxy = new Proxy({ a: 1 }, { ownKeys(t) { trapCount++; return Reflect.ownKeys(t); }, get(t, k) { trapCount++; return t[k]; } });",
      "function holder() {",
      "  const localP = myProxy;",
      "  const keep = 1;",
      "  return keep;",
      "}",
      "holder();",
    ].join("\n"));
    await callOk(server, "js_start", { path: script });
    await callOk(server, "js_break", { path: script, line: 6 });
    const c = await callOk(server, "js_continue", { timeoutMs: 10_000 });
    assert.equal(c.location.line, 6);
    trackedPgids.add(c.pgid);

    const loc = await callOk(server, "js_locals", {});
    const pv = loc.variables.find((v) => v.name === "localP");
    assert(pv && pv.handle);
    const pp = await callOk(server, "js_properties", { handle: pv.handle, maxProperties: 16 });
    // 属性已裁剪为字符串/值；Proxy 的 get/ownKeys 残余边界见 boundary 字段声明
    assert(typeof pp.boundary === "string");
    const tc = await callOk(server, "js_print", { expression: "trapCount" });
    assert.equal(typeof tc.result.value, "number");
    await callOk(server, "js_stop");
  });

  // broker 侧真实墙钟杀真实 pgid：构造真实子进程与真实 Worker，仅在测试代理管道里丢弃 properties 请求帧（模拟 getProperties 永久挂起）
  const ws2 = fixture.createWorkspace("getprops-drop");
  const script2 = join(ws2, "hang.cjs");
  writeFileSync(script2, "const objA = { field1: 1, field2: 2 };\nfunction f(x) {\n  const localObj = objA;\n  return x + 1;\n}\nf(1);\n");
  const { spawn: realSpawn } = await import("node:child_process");
  const { Duplex: NodeDuplex } = await import("node:stream");
  let bridge = null;
  const spawnDroppingProperties = (command, args, opts) => {
    const real = realSpawn(command, args, opts);
    const realFd3 = real.stdio[3];
    bridge = new NodeDuplex({
      read() {},
      write(chunk, _enc, cb) {
        const text = chunk.toString("utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          let parsed = null;
          try { parsed = JSON.parse(line); } catch { /* 原样转发 */ }
          if (parsed && parsed.op === "properties") continue; // 吞掉 properties 请求：模拟 getProperties 永不回包
          realFd3.write(line + "\n");
        }
        cb();
      },
      final(cb) { realFd3.end(); cb(); },
    });
    realFd3.on("data", (d) => bridge.push(d));
    realFd3.on("end", () => bridge.push(null));
    realFd3.on("error", (e) => bridge.destroy(e));
    const facade = {
      get pid() { return real.pid; },
      get exitCode() { return real.exitCode; },
      get signalCode() { return real.signalCode; },
      stdout: real.stdout,
      stderr: real.stderr,
      stdio: [real.stdio[0], real.stdout, real.stderr, bridge],
      on: (...a) => { real.on(...a); return facade; },
      once: (...a) => { real.once(...a); return facade; },
      off: (...a) => { real.off(...a); return facade; },
      kill: (sig) => real.kill(sig),
    };
    return facade;
  };
  const s = new JsTargetSession({
    workspace: ws2,
    target: script2,
    engineDir: fixture.engineDir,
    nativeDir: join(fixture.appDir, "native-empty"),
    nodeBin: targetNodeBin,
    baseEnv: fixture.makeBaseEnv(),
    spawnImpl: spawnDroppingProperties,
  });
  trackedPgids.add(s.pgid);
  await s.start({ breakpoints: [{ path: script2, line: 4 }] });
  await s.resume("continue");
  // 命中 line 4
  await s.waitEvent("any", (e) => e.kind === "paused" || e.kind === "exit", 5000).catch(() => {});
  if (s.state !== "stopped") throw new Error("目标未停在预期断点：state=" + s.state);
  const loc = await s.locals({ frame: 0 });
  const objVar = loc.variables.find((v) => v.handle);
  assert(objVar && s.ownedHandles.size > 0, "句柄表已非空");

  const t0 = Date.now();
  let timedOutErr = null;
  try {
    await s.properties({ handle: objVar.handle, maxProperties: 16 });
  } catch (error) {
    timedOutErr = error;
  }
  const dt = Date.now() - t0;
  assert(timedOutErr && /getProperties|墙钟/.test(timedOutErr.message), "应因 getProperties 墙钟超时而失败：" + (timedOutErr && timedOutErr.message));
  assert(s.ownedHandles.size === 0, "超时后 ownedHandles 必须同步清空");
  assert(dt >= 1500 && dt <= 3500, `broker 墙钟应在约 1.8s 触发（实测 ${dt}ms）`);
  assert(await waitGroupGone(s.pgid, 5000), "超时杀组后真实 pgid 全部进程必须死亡");
  s.closeSync();

  // Worker 侧 1720ms 纯守卫参数钉住（1.5–2s 区间内）
  const { GET_PROPERTIES_TIMEOUT_MS } = await import("../engine/js/getprops-guard.mjs");
  assert(GET_PROPERTIES_TIMEOUT_MS >= 1500 && GET_PROPERTIES_TIMEOUT_MS <= 2000);
});

test("stderr “Debugger listening on ”完整行与目标内 inspector.open TCP 均判不变量破坏并杀组", async () => {
  await runGroup("e2e-invariant", async (ws, server) => {
    // 1. 目标自己伪造输出该完整行（用来验证不靠 Debugger.listening 这种不存在的事件）
    const s1 = join(ws, "fake-listen.cjs");
    writeFileSync(s1, [
      "process.stderr.write('Debugger listening o');",
      "process.stderr.write('n ws://127.0.0.1:4444/fake\\n');",
      "setInterval(() => {}, 1000);",
    ].join("\n"));
    const st1 = await callOk(server, "js_start", { path: s1 });
    trackedPgids.add(st1.pgid);
    const r1 = await server.callTool("js_continue", { timeoutMs: 15_000 });
    if (!r1.isError) { const j1 = JSON.parse(r1.text); assert(j1.state !== "running"); }
    assert(await waitGroupGone(st1.pgid, 4000), "stderr 出现完整 Debugger listening on 行必须杀整组");
    const stAfter1 = await callOk(server, "js_state", {});
    assert(stAfter1.closeReason.includes("stderr_debugger_listening") || stAfter1.signal === "SIGKILL", JSON.stringify(stAfter1).slice(0, 300));

    await callOk(server, "js_stop");

    // 2. 目标真实调用 inspector.open() 开启 TCP inspector -> 同样被杀
    const s2 = join(ws, "real-inspector.cjs");
    writeFileSync(s2, "require('node:inspector').open(0, '127.0.0.1');\nsetInterval(() => {}, 1000);\n");
    const st2 = await callOk(server, "js_start", { path: s2 });
    trackedPgids.add(st2.pgid);
    await server.callTool("js_continue", { timeoutMs: 15_000 });
    assert(await waitGroupGone(st2.pgid, 4000), "真实 inspector.open TCP 后必须杀整组，不留监听端口");
    const stAfter2 = await callOk(server, "js_state", {});
    assert(stAfter2.state === "exited" || stAfter2.closeReason, "inspector.open 后目标必须已终止");
    await callOk(server, "js_stop");
  });
});

test("真实目标启动中途 closeSync：半成品目标 pgid 立即被杀、不留孤儿、无会话残留", async () => {
  const ws = fixture.createWorkspace("e2e-mid-close");
  const script = join(ws, "slow-target.cjs");
  writeFileSync(script, "setInterval(() => {}, 1000);\n");
  let captured = null;
  const server = makeServer(ws, {
    sessionFactory: (ctx) => {
      captured = createJsTargetSession({
        workspace: ctx.workspace, target: ctx.target, args: ctx.args, cwd: ctx.cwd,
        engineDir: ctx.engineDir, nativeDir: ctx.nativeDir, nodeBin: ctx.nodeBin,
        runtimeNodeOptions: ctx.runtimeNodeOptions, baseEnv: ctx.baseEnv, maxRssKb: ctx.maxRssKb,
      });
      trackedPgids.add(captured.pgid);
      return captured;
    },
  });
  try {
    const p = server.callTool("js_start", { path: script });
    await sleep(25); // 目标已 spawn，正处于 Worker 握手/断点下发阶段
    server.closeSync("real mid-start closeSync");
    const r = await p;
    assert.equal(r.isError, true, `中途 closeSync 后 start 必须失败：${r.text}`);
    assert.equal(server.hasSession(), false);
    assert(captured && captured.pgid, "目标应已 spawn 出 pgid");
    assert(await waitGroupGone(captured.pgid, 5000), "启动中途 closeSync 后目标进程组必须全部死亡");
  } finally {
    await server.close();
  }
});

test("js_verify E2E：新产物+exit0 通过（真实子进程 lint+read）、旧产物判 unchanged、exit7/stop/图片/软链不给成功", async () => {
  await runGroup("e2e-verify", async (ws, server) => {
    const outDocx = join(ws, "out.docx");
    writeFileSync(outDocx, makeDocxBuffer("old artifact baseline content"));
    const newB64 = makeDocxBuffer("brand new generated docx content v2!").toString("base64");

    // 1) 旧产物：脚本跑完但不碰 out.docx -> exit 0 也明确报 unchanged 旧产物
    const noopScript = join(ws, "noop.cjs");
    writeFileSync(noopScript, "process.stdout.write('nothing written\\n');\n");
    await callOk(server, "js_start", { path: noopScript, expectedOutput: outDocx });
    await callOk(server, "js_continue", { timeoutMs: 10_000 });
    const vOld = await callOk(server, "js_verify", {});
    assert.equal(vOld.verified, false);
    assert.equal(vOld.code, "unchanged");
    assert.equal(vOld.stale, true);
    assert.match(vOld.message, /旧产物/);
    await callOk(server, "js_stop");

    // 2) 新产物 + 自然退出 0 -> verified true，真实跑 lintDocument + readDocument
    const genScript = join(ws, "gen.cjs");
    writeFileSync(genScript, [
      `require('node:fs').writeFileSync(${JSON.stringify(outDocx)}, Buffer.from(${JSON.stringify(newB64)}, 'base64'));`,
      "process.stdout.write('docx written\\n');",
    ].join("\n"));
    const st2 = await callOk(server, "js_start", { path: genScript, expectedOutput: outDocx });
    trackedPgids.add(st2.pgid);
    await callOk(server, "js_continue", { timeoutMs: 10_000 });
    const vNew = await callOk(server, "js_verify", {});
    assert.equal(vNew.verified, true, JSON.stringify(vNew).slice(0, 600));
    assert.equal(vNew.code, "ok");
    assert.equal(vNew.changed, true);
    assert(vNew.lint && Array.isArray(vNew.lint.must) && vNew.lint.must.length === 0);
    assert(vNew.read && vNew.read.textPreview.includes("brand new generated docx content"));
    await callOk(server, "js_stop");

    // 3) 改了产物但 exit 7 -> 不给成功验证
    const failGen = join(ws, "fail-gen.cjs");
    writeFileSync(failGen, [
      `require('node:fs').writeFileSync(${JSON.stringify(outDocx)}, Buffer.from(${JSON.stringify(newB64)}, 'base64'));`,
      `require('node:fs').appendFileSync(${JSON.stringify(outDocx)}, Buffer.from('extra-tail'));`,
      "process.exit(7);",
    ].join("\n"));
    await callOk(server, "js_start", { path: failGen, expectedOutput: outDocx });
    await callOk(server, "js_continue", { timeoutMs: 10_000 });
    const vExit7 = await callOk(server, "js_verify", {});
    assert.equal(vExit7.verified, false);
    assert.equal(vExit7.code, "nonzero_exit");
    await callOk(server, "js_stop");

    // 4) 未退出（还在暂停）-> not_exited；随后被 js_stop 终止 -> 也不给成功验证
    await callOk(server, "js_start", { path: failGen, expectedOutput: outDocx });
    const vRunning = await callOk(server, "js_verify", {});
    assert.equal(vRunning.verified, false);
    assert.equal(vRunning.code, "not_exited");
    await callOk(server, "js_stop");
    const vAfterStop = await server.callTool("js_verify", {});
    assert.equal(vAfterStop.isError || JSON.parse(vAfterStop.text).verified !== true, true);

    // 5) 图片产物 -> 只提示改用 read_document，不 lint/不 read 图片
    const imgPath = join(ws, "pic.png");
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    const imgScript = join(ws, "img.cjs");
    writeFileSync(imgScript, `require('node:fs').writeFileSync(${JSON.stringify(imgPath)}, Buffer.from([137,80,78,71,2,3,4,5]));\n`);
    await callOk(server, "js_start", { path: imgScript, expectedOutput: imgPath });
    await callOk(server, "js_continue", { timeoutMs: 10_000 });
    const vImg = await callOk(server, "js_verify", {});
    assert.equal(vImg.verified, false);
    assert.equal(vImg.code, "image");
    assert.match(vImg.message, /read_document/);
    await callOk(server, "js_stop");

    // 6) 基线时目标文件尚不存在（exists:false）-> 生成新 docx 后验证通过
    const freshPath = join(ws, "fresh.docx");
    const freshScript = join(ws, "fresh.cjs");
    writeFileSync(freshScript, `require('node:fs').writeFileSync(${JSON.stringify(freshPath)}, Buffer.from(${JSON.stringify(newB64)}, 'base64'));\n`);
    await callOk(server, "js_start", { path: freshScript, expectedOutput: freshPath });
    await callOk(server, "js_continue", { timeoutMs: 10_000 });
    const vFresh = await callOk(server, "js_verify", {});
    assert.equal(vFresh.verified, true, JSON.stringify(vFresh).slice(0, 400));
    assert.equal(vFresh.baseline.exists, false);
    await callOk(server, "js_stop");

    // 7) expectedOutput 软链 / 越界在 start 阶段即拒绝且没启动目标
    const outsideFile = join(fixture.appDir, "outside-secret.docx");
    writeFileSync(outsideFile, "outside");
    const linkPath = join(ws, "link-out.docx");
    symlinkSync(outsideFile, linkPath);
    const rSym = await server.callTool("js_start", { path: noopScript, expectedOutput: linkPath });
    assert.equal(rSym.isError, true);
    const rEsc = await server.callTool("js_start", { path: noopScript, expectedOutput: outsideFile });
    assert.equal(rEsc.isError, true);
    assert.equal(server.hasSession(), false);

    void existsSync;
    void readFileSync;
  });
});

const globalKeepAlive = setInterval(() => {}, 30_000);
try {
  for (const [name, body] of _tests) {
    await body();
    passed += 1;
    console.log(`PASS ${passed}  ${name}`);
  }
} finally {
  clearInterval(globalKeepAlive);
  for (const s of allServers) { try { s.closeSync(); } catch { /* 忽略 */ } }
  for (const s of allServers) { try { await s.close(); } catch { /* 忽略 */ } }
  for (const pgid of trackedPgids) {
    if (pgid && isGroupAlive(pgid)) { try { process.kill(-pgid, "SIGKILL"); } catch { /* 忽略 */ } }
  }
}
console.log(`ok：${passed} 组 zcode_js 真实 Worker fd3 E2E 全部通过`);
