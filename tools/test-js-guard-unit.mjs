#!/usr/bin/env node
// zcode_js 护栏纯单测：
// - 目标环境从零白名单（无 token/代理密码/桥环境；NODE_OPTIONS 只含护栏预载与允许运行时项；LD_PRELOAD libzcjshard.so 最前；NODE_PATH realpath 核验）
// - execArgv / NODE_OPTIONS 清理精确按自身 URL/realpath（绝不 endsWith 误删业务同名 bootstrap.mjs）
// - CDP 方法 + 参数 + objectId/breakpointId/scriptId 归属 + 事件双侧白名单
// - register.mjs 全 disallowTools、禁用名全在禁用清单、config.json 不写 broker token、zcode_js 不进入任何默认启动参数
// - 架构静态自检：engine/js 无 HTTP/TCP LISTEN、无独立 broker、无 eval/Function/vm 执行目标表达式
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  buildTargetEnv, buildTargetLaunchSpec, buildTargetLdPreload, isTargetScriptExtension,
} from "../engine/js/target-env.mjs";
import {
  cleanExecArgvTokens, cleanNodeOptionsEnv, tokenizeNodeOptions, isSensitiveEnvKey, stripSensitiveEnvInPlace,
} from "../engine/js/env-rules.mjs";
import {
  assertCdpAllowed, assertWorkerOpAllowed, isAllowedCdpEvent, CdpGuardError,
  ALLOWED_CDP_METHODS, FORBIDDEN_CDP_METHODS, ALLOWED_CDP_EVENTS,
} from "../engine/js/cdp-guard.mjs";
import { parseProcStatusFields, resolveSelfDumpable, readSelfProcStatus } from "../engine/js/proc-status.mjs";
import { JS_TOOLS, JS_FORBIDDEN_TOOL_NAMES, JS_TOOL_DEFINITIONS, JS_SERVER_NAME } from "../engine/js/protocol.mjs";
import {
  registerJsServer, jsDisallowedToolNames, jsAllToolNames, JS_DISALLOWED_TOOL_NAMES,
} from "../engine/js/register.mjs";
import { createJsServer } from "../engine/js/server.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const ENGINE_DIR = join(ROOT, "engine");
const NODE_BIN = process.execPath;
const scratch = mkdtempSync(join(tmpdir(), "zcode-js-guard-"));

let passed = 0;
const test = (name, body) => {
  body();
  passed += 1;
  console.log(`ok  ${name}`);
};

test("目标环境从零白名单：注入全部令牌/桥/代理密码/NODE_OPTIONS/LD_PRELOAD 一律不带入", () => {
  const baseEnv = {
    HOME: "/home/u", PATH: "/usr/bin", TMPDIR: "/tmp", TZ: "Asia/Shanghai", LANG: "zh_CN.UTF-8",
    ZCODE_ACCESS_TOKEN: "engine-access-secret",
    ZCODE_CLI_ADMIN_TOKEN: "cli-admin-secret",
    ZCODE_DEBUG_BROKER_TOKEN: "debug-broker-secret",
    ZCODE_DEBUG_BROKER_PORT: "43210",
    ZCODE_PYTHON_BRIDGE_TOKEN: "py-bridge-secret",
    PYTHON_DEBUG_TOKEN: "tok",
    BROWSER_BRIDGE_TOKEN: "bb",
    HTTP_PROXY: "http://user:password@127.0.0.1:7890",
    HTTPS_PROXY: "http://user:password@127.0.0.1:7890",
    ALL_PROXY: "socks5://u:p@127.0.0.1:1080",
    http_proxy: "http://u:p@x",
    NODE_AUTH_TOKEN: "npm-tok",
    npm_config__authToken: "npm-auth",
    LD_PRELOAD: "/tmp/evil.so",
    LD_LIBRARY_PATH: "/tmp/evil-lib",
    NODE_OPTIONS: "--inspect=0.0.0.0:9229 --debug-brk --import file:///tmp/evil.mjs --require /tmp/evil.cjs",
    NODE_PATH: "/tmp/evil-modules",
    ZCODE_STATUS_FILE: "/secret/status.json",
  };
  const env = buildTargetEnv({ engineDir: ENGINE_DIR, nativeDir: join(scratch, "empty-native"), nodeBin: NODE_BIN, workspaceReal: scratch, baseEnv });
  for (const [k, v] of Object.entries(env)) {
    assert(!String(v).includes("secret"), `泄露 secret：${k}`);
    assert(!String(v).includes("password"), `泄露代理密码：${k}`);
    assert(!String(v).includes("evil"), `带入了注入路径：${k}=${v}`);
  }
  for (const forbidden of ["ZCODE_ACCESS_TOKEN", "ZCODE_CLI_ADMIN_TOKEN", "ZCODE_DEBUG_BROKER_TOKEN", "ZCODE_DEBUG_BROKER_PORT", "ZCODE_STATUS_FILE", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "NODE_AUTH_TOKEN", "npm_config__authToken", "LD_LIBRARY_PATH"]) {
    assert(!(forbidden in env), `不应包含 ${forbidden}`);
  }
  // NODE_OPTIONS：恰好只有 file-guard 与 android-env 两个 --require 预载
  const toks = tokenizeNodeOptions(env.NODE_OPTIONS);
  assert.deepEqual(toks, ["--require", realpathSync(join(ENGINE_DIR, "file-guard.cjs")), "--require", realpathSync(join(ENGINE_DIR, "android-env.cjs"))]);
  assert(!("--inspect=0.0.0.0:9229" in env));
  assert.equal(env.LD_PRELOAD, undefined);
  assert.equal(env.NODE_PATH, realpathSync(join(ENGINE_DIR, "vendor/office/node_modules")));

  // 明确允许的运行时项生效，非白名单运行时项直接拒绝
  const env2 = buildTargetEnv({ engineDir: ENGINE_DIR, nativeDir: join(scratch, "empty-native"), nodeBin: NODE_BIN, workspaceReal: scratch, baseEnv, runtimeNodeOptions: ["--max-old-space-size=512"] });
  assert(env2.NODE_OPTIONS.includes("--max-old-space-size=512"));
  assert.throws(() => buildTargetEnv({ engineDir: ENGINE_DIR, nativeDir: scratch, nodeBin: NODE_BIN, workspaceReal: scratch, baseEnv, runtimeNodeOptions: ["--inspect=9229"] }), /不允许的 NODE_OPTIONS/);

  // isSensitiveEnvKey / stripSensitiveEnvInPlace 防御层
  assert(isSensitiveEnvKey("ZCODE_PYTHON_BRIDGE_TOKEN"));
  assert(isSensitiveEnvKey("HTTP_PROXY"));
  assert(!isSensitiveEnvKey("ZCODE_ENGINE_DIR"));
  const obj = { SAFE: "1", ZCODE_DEBUG_BROKER_TOKEN: "x", HTTP_PROXY: "http://u:p@h" };
  stripSensitiveEnvInPlace(obj);
  assert.deepEqual(obj, { SAFE: "1" });
});

test("LD_PRELOAD：nativeDir/libzcjshard.so 放最前，再接原生护栏 libzcguard.so", () => {
  const nativeDir = join(scratch, "native-ok");
  mkdirSync(nativeDir, { recursive: true });
  writeFileSync(join(nativeDir, "libzcjshard.so"), "fake-shard");
  writeFileSync(join(nativeDir, "libzcguard.so"), "fake-guard");
  const r = buildTargetLdPreload({ nativeDir });
  assert.deepEqual(r.preload.split(":").map((p) => basename(p)), ["libzcjshard.so", "libzcguard.so"]);
  assert.deepEqual(r.preload.split(":"), [realpathSync(join(nativeDir, "libzcjshard.so")), realpathSync(join(nativeDir, "libzcguard.so"))]);
  assert(r.shardIncluded && r.guardIncluded);
  // libzcjshard.so 是软链指到别处 -> 不采信
  rmSync(join(nativeDir, "libzcjshard.so"));
  symlinkSync(join(nativeDir, "libzcguard.so"), join(nativeDir, "libzcjshard.so"));
  const r2 = buildTargetLdPreload({ nativeDir });
  assert.equal(r2.shardIncluded, false);
  assert.equal(r2.preload, realpathSync(join(nativeDir, "libzcguard.so")));
  // 缺 libzcjshard.so 在 Linux/Android 由 bootstrap 的「不可 dump」自验兜底：纯解析断言
  assert.equal(parseProcStatusFields("Name:\tnode\nDumpable:\t0\nVmRSS:\t 12345 kB\n").dumpable, 0);
  assert.equal(parseProcStatusFields("Name:\tnode\nDumpable:\t1\n").rssKb, null);
  // 内核不输出 Dumpable 行时解析成 null，不能当成 0
  assert.equal(parseProcStatusFields("Name:\tnode\nVmRSS:\t 12345 kB\n").dumpable, null);
  assert.equal(parseProcStatusFields("Name:\tnode\nVmRSS:\t 12345 kB\n").rssKb, 12345);
});

test("不可 dump 自验：内核不给 Dumpable 行时按 /proc 文件属主判定，定不了仍按失败", () => {
  // 有 Dumpable 行（实时值）时以它为准，属主不参与
  assert.equal(resolveSelfDumpable({ statusText: "Dumpable:\t0\n", ownerUid: 501, selfEuid: 501 }), 0);
  assert.equal(resolveSelfDumpable({ statusText: "Dumpable:\t1\n", ownerUid: 0, selfEuid: 501 }), 1);
  // 小米 Pad android14-6.1 没有这一行：不可 dump 的进程 /proc 文件属主是 root（2026-12-25 真机实测）
  assert.equal(resolveSelfDumpable({ statusText: "Name:\tnode\nVmRSS:\t 1 kB\n", ownerUid: 0, selfEuid: 10305 }), 0);
  assert.equal(resolveSelfDumpable({ statusText: "", ownerUid: 0, selfEuid: 10305 }), 0);
  // 加固库没生效：进程可 dump，属主是自己 -> 必须判成 1 让 bootstrap 杀组
  assert.equal(resolveSelfDumpable({ statusText: "", ownerUid: 10305, selfEuid: 10305 }), 1);
  // 定不了 -> null，调用方按失败处理：读不到属主、属主是别的 uid、进程自己是 root（属主恒为 0 分不出来）
  assert.equal(resolveSelfDumpable({ statusText: null, ownerUid: null, selfEuid: 10305 }), null);
  assert.equal(resolveSelfDumpable({ statusText: "", ownerUid: 999, selfEuid: 10305 }), null);
  assert.equal(resolveSelfDumpable({ statusText: "", ownerUid: 0, selfEuid: 0 }), null);
  assert.equal(resolveSelfDumpable({ statusText: "", ownerUid: 0 }), null);
  assert.equal(resolveSelfDumpable(), null);
  // 真读一次本进程：macOS 上没有 /proc，返回 linuxLike:false（bootstrap 只在 Linux/Android 判定）
  const self = readSelfProcStatus();
  if (process.platform === "linux" || process.platform === "android") {
    assert.equal(self.linuxLike, true);
    assert(Number.isSafeInteger(self.dumpable) || self.dumpable === null);
  } else {
    assert.deepEqual(self, { linuxLike: false, rssKb: null, dumpable: null, detail: "not-linux" });
  }
});

test("默认 file-guard 组合 spawn：只保留精确受信 shard+guard，observe 与额外 preload 不得渗入", () => {
  const nativeDir = join(scratch, "native-compose");
  mkdirSync(nativeDir, { recursive: true });
  writeFileSync(join(nativeDir, "libzcjshard.so"), "fake-shard");
  writeFileSync(join(nativeDir, "libzcguard.so"), "fake-guard");
  const script = `
    const assert = require("node:assert/strict");
    const cp = require("node:child_process");
    const guard = process.env.ZCODE_NATIVE_DIR + "/libzcguard.so";
    const shard = process.env.ZCODE_NATIVE_DIR + "/libzcjshard.so";
    let captured = null;
    // 在 file-guard 安装前替换底层 spawn：只截获最终参数，不 exec，也不加载任何测试 .so。
    cp.spawn = (file, args, options) => { captured = { file, args, options }; return { fake: true }; };
    require(process.env.ZCODE_TEST_FILE_GUARD);
    function call(preload, explicitMode) {
      const env = { PATH: process.env.PATH, MARKER: "keep", ZCODE_GUARD_RULES: "caller-rules" };
      if (preload !== undefined) env.LD_PRELOAD = preload;
      if (explicitMode !== undefined) env.ZCODE_GUARD_MODE = explicitMode;
      const before = { ...env };
      const result = cp.spawn(process.execPath, [], { env });
      assert.deepEqual(result, { fake: true });
      assert.deepEqual(env, before, "不得改写调用方 env");
      assert.equal(captured.options.env.MARKER, "keep");
      return captured.options.env;
    }
    const pair = shard + ":" + guard;
    const managed = call(pair);
    assert.equal(managed.LD_PRELOAD, pair, "精确受信 shard+guard 必须原样保留");
    assert.equal("ZCODE_GUARD_MODE" in managed, false, "JS 目标不得继承 observe");
    const managedWithObserve = call(pair, "observe");
    assert.equal(managedWithObserve.LD_PRELOAD, pair);
    assert.equal("ZCODE_GUARD_MODE" in managedWithObserve, false, "显式 observe 也不能弱化 JS 目标");
    for (const preload of [guard, guard + ":" + shard, pair + ":/tmp/evil.so", "/tmp/evil.so", undefined]) {
      const env = call(preload);
      assert.equal(env.LD_PRELOAD, guard, "普通/额外 preload 仍按原规则收成 guard");
      assert.equal(env.ZCODE_GUARD_MODE, "observe", "普通路径保留既有 observe 传播");
    }
    process.stdout.write("ok");
  `;
  const env = {
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: process.env.HOME || scratch,
    TMPDIR: process.env.TMPDIR || tmpdir(),
    ZCODE_TEST_FILE_GUARD: join(ENGINE_DIR, "file-guard.cjs"),
    ZCODE_ENGINE_DIR: ENGINE_DIR,
    ZCODE_P26_APP_DIR: ROOT,
    ZCODE_P26_FILE_SCOPE: "downloads",
    ZCODE_NATIVE_GUARD: "1",
    ZCODE_NATIVE_DIR: nativeDir,
    ZCODE_GUARD_RULES: join(scratch, "guard-rules.json"),
    ZCODE_GUARD_MODE: "observe",
  };
  const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, "ok");
});

test("NODE_PATH：只注入 realpath 核验且在引擎内真实存在的 office node_modules（拒绝越界软链）", () => {
  const eng = join(scratch, "eng-nodepath");
  mkdirSync(eng, { recursive: true });
  writeFileSync(join(eng, "file-guard.cjs"), "");
  writeFileSync(join(eng, "android-env.cjs"), "");
  mkdirSync(join(eng, "vendor/office/node_modules"), { recursive: true });
  const outsideDir = join(scratch, "outside-modules");
  mkdirSync(outsideDir, { recursive: true });
  // documents/vendor/office/node_modules 是指向引擎外的软链 -> 不得注入
  mkdirSync(join(eng, "documents/vendor/office"), { recursive: true });
  symlinkSync(outsideDir, join(eng, "documents/vendor/office/node_modules"));
  const baseEnv = { NODE_PATH: `${outsideDir}:/tmp/anything` };
  const env = buildTargetEnv({ engineDir: eng, nodeBin: NODE_BIN, workspaceReal: scratch, baseEnv });
  assert.equal(env.NODE_PATH, realpathSync(join(eng, "vendor/office/node_modules")));
  assert(!env.NODE_PATH.includes(outsideDir));
  // 非软链路径段经符号链接父目录解析越界 -> realDirIfExists / inside 拒绝
});

test("execArgv 精确按自身路径 URL 清理：不误删业务同名 bootstrap.mjs，剔除所有 inspect/debug", () => {
  const selfPath = "/opt/engine/js/bootstrap.mjs";
  const selfReal = "/opt/engine/js/bootstrap.mjs";
  const selfUrl = pathToFileURL(selfPath).href;
  const self = { selfPath, selfReal, selfUrl };
  const input = [
    "--disable-sigusr1",
    "--inspect=127.0.0.1:9229",
    "--inspect-brk",
    "--inspect-port", "9333",
    "--debug", "123",
    "--debug-port=4444",
    "--import", selfPath,
    "--import", selfUrl,
    `--import=${selfUrl}`,
    "--import", "/ws/business/bootstrap.mjs",       // 同名业务模块：必须保留！
    "--import=/ws/business/bootstrap.mjs",
    "--import", "/ws/bootstrap.mjs",                  // 路径后缀相同但非自身：保留！
    "--max-old-space-size=512",
  ];
  const out = cleanExecArgvTokens(input, self);
  assert.deepEqual(out, [
    "--disable-sigusr1",
    "--import", "/ws/business/bootstrap.mjs",
    "--import=/ws/business/bootstrap.mjs",
    "--import", "/ws/bootstrap.mjs",
    "--max-old-space-size=512",
  ]);
  assert(out.every((t) => !t.startsWith("--inspect") && !t.startsWith("--debug")));

  // cleanNodeOptionsEnv：非护栏预载与 inspect 全去掉，保留护栏预载（realpath 去重）与允许运行时项，且无嵌套引号
  const fg = realpathSync(join(ENGINE_DIR, "file-guard.cjs"));
  const ae = realpathSync(join(ENGINE_DIR, "android-env.cjs"));
  const nopts = cleanNodeOptionsEnv(`--require=${fg} --import=${selfUrl} --inspect=0.0.0.0:9229 --max-old-space-size=700`, {
    ...self,
    guardPreloadReals: [fg, ae],
  });
  const ntoks = tokenizeNodeOptions(nopts);
  assert.deepEqual(ntoks, ["--require", fg, "--max-old-space-size=700"]);
  assert(ae || true);
});

test("buildTargetLaunchSpec：libdshnode.so + --disable-sigusr1 --import bootstrap -- script [args]，detached、无 shell、无 TCP 参数", () => {
  const libNode = join(scratch, "libdshnode.so");
  const script = "/ws/project/main.js";
  const spec = buildTargetLaunchSpec({
    engineDir: ENGINE_DIR,
    nativeDir: join(scratch, "native-none"),
    nodeBin: libNode,
    workspaceReal: "/ws/project",
    targetScript: script,
    scriptArgs: ["--inspect=127.0.0.1:9999", "--debug", "x"],
    cwd: "/ws/project",
    baseEnv: { NODE_OPTIONS: "--inspect=127.0.0.1:9229" },
  });
  assert.equal(spec.command, libNode);
  assert.deepEqual(spec.args, ["--disable-sigusr1", "--import", join(realpathSync(ENGINE_DIR), "js/bootstrap.mjs"), "--", script, "--inspect=127.0.0.1:9999", "--debug", "x"]);
  const beforeDash = spec.args.slice(0, spec.args.indexOf("--"));
  assert(beforeDash.every((a) => !a.startsWith("--inspect") && !a.startsWith("--debug")));
  assert.equal(spec.options.detached, true);
  assert.equal(spec.options.shell, false);
  assert.deepEqual(spec.options.stdio, ["ignore", "pipe", "pipe", "pipe"]);
  assert(!JSON.stringify(spec).includes("9229\" --"));
  assert(isTargetScriptExtension("a.js") && isTargetScriptExtension("b.cjs") && isTargetScriptExtension("c.mjs") && !isTargetScriptExtension("d.txt"));
});

test("CDP 方法白名单：所有 evaluate/callFunctionOn/setVariable/Profiler/Target/NodeWorker 等全禁", () => {
  const ctx = {
    isWorkspaceUrl: (u) => u.startsWith("file:///ws/"),
    isOwnedBreakpoint: (id) => id === "bp1",
    isWorkspaceScriptId: (id) => id === "s1",
    isOwnedObjectId: (id) => id === "obj-owned-1",
  };
  assert.equal(ALLOWED_CDP_METHODS.length, 10);
  const mustForbid = new Set([
    "Runtime.evaluate", "Runtime.callFunctionOn", "Debugger.evaluateOnCallFrame",
    "Debugger.setVariableValue", "Debugger.restartFrame", "Debugger.setReturnValue",
    "Debugger.setScriptSource", "Runtime.runScript", "Runtime.compileScript", "Runtime.terminateExecution",
    ...FORBIDDEN_CDP_METHODS,
  ]);
  for (const m of mustForbid) {
    assert.throws(() => assertCdpAllowed(m, {}, ctx), CdpGuardError, `应禁 CDP 方法 ${m}`);
  }
  for (const prefix of ["HeapProfiler", "Profiler", "Target", "NodeWorker", "NodeRuntime"]) {
    assert.throws(() => assertCdpAllowed(`${prefix}.anything`, {}, ctx), CdpGuardError);
  }
  // 全部白名单方法用合法参数可以通过
  assert.deepEqual(assertCdpAllowed("Debugger.enable", {}, ctx), { method: "Debugger.enable", params: {} });
  for (const m of ["Debugger.resume", "Debugger.pause", "Debugger.stepOver", "Debugger.stepInto", "Debugger.stepOut"]) {
    assert.deepEqual(assertCdpAllowed(m, {}, ctx).params, {});
  }
  assert.equal(assertCdpAllowed("Debugger.setBreakpointByUrl", { url: "file:///ws/a.js", lineNumber: 2 }, ctx).params.lineNumber, 2);
  assert.deepEqual(assertCdpAllowed("Runtime.getProperties", { objectId: "obj-owned-1" }, ctx).params, { objectId: "obj-owned-1", ownProperties: true });
  assert.equal(assertCdpAllowed("Debugger.getScriptSource", { scriptId: "s1" }, ctx).method, "Debugger.getScriptSource");
});

test("CDP 参数与归属：condition/terminateOnResume/urlRegex/原型下钻/非归属 objectId、scriptId、breakpointId 全拒", () => {
  const ctx = {
    isWorkspaceUrl: (u) => u === "file:///ws/a.js",
    isOwnedBreakpoint: (id) => id === "bp1",
    isWorkspaceScriptId: (id) => id === "s1",
    isOwnedObjectId: (id) => id === "owned",
  };
  const bad = [
    ["Debugger.setBreakpointByUrl", { url: "file:///ws/a.js", lineNumber: 0, condition: "true" }],
    ["Debugger.setBreakpointByUrl", { url: "file:///ws/a.js", lineNumber: 0, condition: "" }],
    ["Debugger.setBreakpointByUrl", { url: "file:///ws/a.js", lineNumber: 0, urlRegex: ".*" }],
    ["Debugger.setBreakpointByUrl", { url: "file:///outside/a.js", lineNumber: 0 }],
    ["Debugger.setBreakpointByUrl", { url: "file:///ws/a.js", lineNumber: -1 }],
    ["Debugger.resume", { terminateOnResume: true }],
    ["Debugger.resume", { terminateOnResume: false }],
    ["Debugger.stepInto", { skipList: ["1"] }],
    ["Runtime.getProperties", { objectId: "not-owned", ownProperties: true }],
    ["Runtime.getProperties", { objectId: "owned", ownProperties: false }],
    ["Runtime.getProperties", { objectId: "owned", accessorPropertiesOnly: true }],
    ["Debugger.getScriptSource", { scriptId: "other-script" }],
    ["Debugger.removeBreakpoint", { breakpointId: "other-bp" }],
  ];
  for (const [m, p] of bad) assert.throws(() => assertCdpAllowed(m, p, ctx), CdpGuardError, JSON.stringify([m, p]));
  // 缺谓词时 fail closed
  assert.throws(() => assertCdpAllowed("Runtime.getProperties", { objectId: "owned" }, {}), CdpGuardError);
  assert.throws(() => assertCdpAllowed("Debugger.getScriptSource", { scriptId: "s1" }, {}), CdpGuardError);
});

test("CDP 事件白名单（没有 Debugger.listening 事件）与 Worker 操作白名单", () => {
  assert.deepEqual([...ALLOWED_CDP_EVENTS].sort(), ["Debugger.paused", "Debugger.resumed", "Debugger.scriptParsed"]);
  assert(isAllowedCdpEvent("Debugger.paused"));
  assert(!isAllowedCdpEvent("Debugger.listening"), "不存在 Debugger.listening 这个 CDP 事件");
  assert(!isAllowedCdpEvent("Runtime.consoleAPICalled"));
  assert(!isAllowedCdpEvent("Runtime.exceptionThrown"));
  assert(!isAllowedCdpEvent("Debugger.breakpointResolved"));

  const opCtx = { isWorkspaceUrl: (u) => u.startsWith("file:///ws/") };
  assert.deepEqual(assertWorkerOpAllowed("resume", { action: "continue" }, opCtx), { action: "continue" });
  for (const [op, p] of [
    ["eval", { expression: "1" }],
    ["cdp", { method: "Runtime.evaluate", params: { expression: "1" } }],
    ["resume", { action: "restartFrame" }],
    ["properties", { handle: "obj:123" }],
    ["print", { expression: "x".repeat(513) }],
    ["print", { expression: "x", frame: 99 }],
    ["setBreakpoint", { url: "file:///outside/x.js", line: 1 }],
  ]) {
    assert.throws(() => assertWorkerOpAllowed(op, p, opCtx), CdpGuardError);
  }
});

test("protocol/register：19 个结构化 js_* 工具，禁用名齐全且绝不进入工具表，register 全 disallowTools 且不写 broker token", () => {
  assert.equal(JS_TOOLS.length, 19);
  assert.equal(JS_TOOL_DEFINITIONS.length, 19);
  assert.equal(new Set(JS_TOOLS).size, 19);
  for (const f of ["js_eval", "js_exec", "js_call", "js_repl", "js_attach", "js_cdp"]) {
    assert(JS_FORBIDDEN_TOOL_NAMES.includes(f), `${f} 必须在禁用名表`);
    assert(!JS_TOOLS.includes(f), `${f} 不能是真实工具`);
  }
  assert(jsAllToolNames().every((n) => n.startsWith(`mcp__${JS_SERVER_NAME}__`)));
  assert(jsDisallowedToolNames().length === JS_DISALLOWED_TOOL_NAMES.length);

  const home = join(scratch, "home-reg");
  mkdirSync(join(home, ".zcode/cli"), { recursive: true });
  const cfgPath = join(home, ".zcode/cli/config.json");
  const preAllowed = [
    "mcp__zcode_js__js_start", "mcp__zcode_js__js_eval", "mcp__zcode_js__js_cdp", "mcp__zcode_js__*",
    "js_start", "js_exec", "mcp__other_server__keep_me", "read",
  ];
  writeFileSync(cfgPath, JSON.stringify({ mcp: { servers: { other: { command: "x" } } }, permission: { allowedTools: preAllowed } }));
  const reg = registerJsServer({
    home, nodeBin: NODE_BIN, engineDir: ENGINE_DIR, nativeDir: "/native/dir", log: () => {},
  });
  assert(reg);
  const saved = JSON.parse(readFileSync(cfgPath, "utf8"));
  assert.deepEqual(saved.mcp.servers.zcode_js, {
    command: NODE_BIN,
    args: [join(ENGINE_DIR, "js/agent-server.mjs")],
    env: { ZCODE_ENGINE_DIR: ENGINE_DIR, ZCODE_NATIVE_DIR: "/native/dir" },
    enabled: true,
    timeoutMs: 180_000,
  });
  // config 里没有任何 broker 端口/token
  assert(!JSON.stringify(saved.mcp.servers.zcode_js).includes("TOKEN"));
  assert(!("ZCODE_DEBUG_BROKER_PORT" in saved.mcp.servers.zcode_js.env));
  assert(saved.mcp.servers.other.command === "x", "保留其他 MCP 配置不动");
  const allow = saved.permission.allowedTools;
  assert(allow.includes("mcp__other_server__keep_me") && allow.includes("read"));
  for (const dis of JS_DISALLOWED_TOOL_NAMES) assert(!allow.includes(dis), `仍在 allowedTools: ${dis}`);

  // 无 nodeBin -> 移除旧登记且仍然 disallowTools
  writeFileSync(cfgPath, JSON.stringify(saved));
  registerJsServer({ home, engineDir: ENGINE_DIR, log: () => {} });
  const afterBad = JSON.parse(readFileSync(cfgPath, "utf8"));
  assert(!("zcode_js" in afterBad.mcp.servers));

  // broken config：不覆盖原文件
  writeFileSync(cfgPath, "{ broken json with TOKEN_SECRET");
  const beforeText = readFileSync(cfgPath, "utf8");
  const rBroken = registerJsServer({ home, nodeBin: NODE_BIN, engineDir: ENGINE_DIR, log: () => {} });
  assert.equal(rBroken, undefined);
  assert.equal(readFileSync(cfgPath, "utf8"), beforeText);

  // main.mjs 的异常兜底必须走上面的“无 nodeBin 删除旧登记”分支，不能漏 nativeDir 再造一个半可用登记。
  const main = readFileSync(join(ENGINE_DIR, "main.mjs"), "utf8");
  const failureAt = main.indexOf('log("js debugger registration failed:"');
  const cleanupAt = main.indexOf("registerJsServer({ home, log })", failureAt);
  assert(failureAt >= 0 && cleanupAt > failureAt, "JS 注册失败必须不带 nodeBin 清掉旧登记");
  assert.equal(main.indexOf("registerJsServer({ home, nodeBin, engineDir, log })", failureAt), -1, "失败兜底不得重新注册缺 nativeDir 的 zcode_js");
});

test("静态边界：zcode_js 不进入任何默认 Node/npm/cli_serve/上游 server 启动参数；engine/js 无 LISTEN/HTTP broker", () => {
  const defaultFiles = [
    "engine/npm/launch.mjs", "engine/npm-tools.mjs", "engine/cli/serve.mjs", "engine/cli/server.mjs",
    "engine/cli/run.mjs", "engine/cli/runtime-launch.mjs", "engine/main.mjs",
  ];
  for (const rel of defaultFiles) {
    const txt = readFileSync(join(ROOT, rel), "utf8");
    assert(!txt.includes("zcode_js") && !txt.includes("js/agent-server"), `${rel} 不应默认接入 zcode_js`);
  }
  for (const f of readdirSync(join(ENGINE_DIR, "js"))) {
    if (!f.endsWith(".mjs")) continue;
    const txt = readFileSync(join(ENGINE_DIR, "js", f), "utf8");
    assert(!txt.includes("serveDebugProxy"), `${f} 不得调用 serveDebugProxy（转发旧 broker）`);
    assert(!/createServer\s*\(/.test(txt), `${f} 不得创建 HTTP/TCP server`);
    assert(!/\.listen\s*\(/.test(txt), `${f} 不得调用 .listen(`);
  }
  // 工具表确实只有 19 个且工具名全以 js_ 开头、schema additionalProperties:false
  const srv = createJsServer({ workspace: scratch, engineDir: ENGINE_DIR });
  assert.equal(srv.tools.length, 19);
  assert(srv.toolNames.every((t) => t.startsWith("js_")));
  for (const t of srv.tools) assert.equal(t.inputSchema.additionalProperties, false, `${t.name} schema 必须拒绝多余参数（如 condition/workspace）`);
});

console.log(`ok：${passed} 组 zcode_js 护栏/环境/CDP/登记单测全部通过`);
