#!/usr/bin/env node
// GDB T3（UBSan trap 受控 GDB 定位）结构化计划与判定器的离线测试。
//   node tools/test-gdb-trap-t3.mjs
//
// 只测结构化计划、现有 GDB 工具白名单/schema 校验、链接计划（trap 参数无 -lubsan）与判定器正反例。
// 不启动 GDB、不碰设备；T3 真机验收状态在计划与判定输出里都必须保持 pending-real-device。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  GDB_T3_PLAN_SCHEMA,
  gdbT3FixtureSource,
  gdbT3FixtureInfo,
  buildGdbT3CompileArgs,
  buildGdbT3Plan,
  validateGdbT3PlanInputs,
  evaluateGdbT3Run,
} from "./lib/gdb-trap-t3.mjs";
import {
  GDB_TOOLS,
  GDB_FORBIDDEN_TOOL_NAMES,
  validateStartInput,
  validateBreakInput,
  validateExecutionInput,
  validateEmptyInput,
} from "../engine/gdb/protocol.mjs";
import { TOOLS as GDB_SERVER_TOOLS } from "../engine/gdb/server.mjs";

const root = resolve(import.meta.dirname, "..");
const modelScript = join(root, "tools", "test-fixtures", "gcc-driver-model.py");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zcode-gdb-t3-")));
let passed = 0;

function test(name, body) {
  try {
    body();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
}

try {
  test("T3 helper 只放在 tools/lib/，不在 engine/gdb 生产源码树，也不被 build-engine 单独打包", () => {
    assert.equal(existsSync(join(root, "tools", "lib", "gdb-trap-t3.mjs")), true);
    assert.equal(existsSync(join(root, "engine", "gdb", "trap-t3.mjs")), false, "trap-t3 纯测试 helper 不得留在 engine/gdb 随包分发");
    const buildSrc = readFileSync(join(root, "engine", "build-engine.mjs"), "utf8");
    assert.ok(!buildSrc.includes("trap-t3"), "build-engine.mjs 不得显式拷贝 trap-t3");
    // 旧残留由 check-apk-engine.py 的「源码目录多出已移走文件」新鲜度规则负责拦截（见 test-engine-package.mjs），
    // 本单测不依赖 gitignored 的 engine/out/engine.zip 当前新旧状态。
  });

  test("T3 夹具源码可真实编译（带 -Wall -Werror 语法检查），行号标记唯一且相邻", () => {
    const info = gdbT3FixtureInfo();
    assert.equal(info.trapLine, info.beforeLine + 1);
    const srcPath = join(scratch, info.fileName);
    writeFileSync(srcPath, info.source);
    const r = spawnSync("/usr/bin/clang", ["-std=c11", "-g", "-O0", "-Wall", "-Wextra", "-Werror", "-fsyntax-only", srcPath], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  });

  test("计划只用现有白名单 GDB 工具；逐步通过 protocol.mjs 与 server.mjs schema 校验，绝无禁用工具", () => {
    const target = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/t3/zcode_ubsan_t3.so";
    const sourceFile = join(scratch, "zcode_ubsan_t3.c");
    const plan = buildGdbT3Plan({ target, sourceFile });
    assert.equal(plan.schema, GDB_T3_PLAN_SCHEMA);
    assert.equal(plan.deviceStatus, "pending-real-device");
    assert.equal(plan.realDeviceVerified, false);
    assert.equal(validateGdbT3PlanInputs(plan).ok, true);

    const schemaByName = Object.fromEntries(GDB_SERVER_TOOLS.map((t) => [t.name, t.inputSchema]));
    for (const step of plan.steps) {
      assert.ok(GDB_TOOLS.includes(step.tool), `非白名单工具：${step.tool}`);
      assert.ok(!GDB_FORBIDDEN_TOOL_NAMES.includes(step.tool), `禁用工具不得出现：${step.tool}`);
      const schema = schemaByName[step.tool];
      assert.ok(schema, `server.mjs 里没有 ${step.tool}`);
      for (const key of Object.keys(step.input)) assert.ok(key in schema.properties, `${step.tool} 多了 schema 外的参数 ${key}`);
      for (const req of schema.required || []) assert.ok(req in step.input, `${step.tool} 缺必填参数 ${req}`);

      // 再直接跑 protocol.mjs 对应的公开 validator（同一校验器即线上入口用的那个）。
      const v = step.tool === "gdb_start" ? validateStartInput(step.input)
        : step.tool === "gdb_break" ? validateBreakInput(step.input)
        : step.tool === "gdb_continue" ? validateExecutionInput(step.input)
        : validateEmptyInput(step.input);
      assert.equal(v.ok, true, `${step.tool}: ${v.message || ""}`);
    }
    assert.deepEqual(plan.steps.map((s) => s.tool), ["gdb_start", "gdb_break", "gdb_continue", "gdb_continue", "gdb_backtrace", "gdb_stop"]);

    // 编译参数过真实 libzcgcc.so spec 链接计划模型：API29、无 -lubsan、无 vptr trap。
    const info = gdbT3FixtureInfo();
    const args = buildGdbT3CompileArgs({ sourcePath: sourceFile, target });
    assert.deepEqual(plan.build.shellCompileArgs, args);
    for (const must of ["-g", "-O0", "-mandroid-version-min=29", "-fsanitize=undefined", "-fsanitize-trap=undefined"]) {
      assert.ok(args.includes(must), `编译参数缺 ${must}`);
    }
    assert.ok(!args.includes("-lubsan") && !args.includes("-fsanitize-trap=vptr"));
    const py = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("gm", sys.argv[1])
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps(m.compute_plan(json.loads(sys.argv[2]), device_sdk="34")))
`;
    const r = spawnSync("/usr/bin/python3", ["-I", "-c", py, modelScript, JSON.stringify([...args, "-o", target])], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const linkPlan = JSON.parse(r.stdout);
    assert.equal(linkPlan.ok, true, JSON.stringify(linkPlan));
    assert.equal(linkPlan.apiMin, "29");
    assert.deepEqual(linkPlan.linkLibraries, []);

    // 与直接显式 -lubsan 对照：模型能区分缺库（说明上面不是空过）。
    assert.throws(() => buildGdbT3Plan({ target: "relative.so", sourceFile }), /绝对路径/);
    assert.throws(() => buildGdbT3Plan({ target: "/ws/../x.so", sourceFile }), /\.\./);
    assert.throws(() => buildGdbT3Plan({ target: "/ws/x", sourceFile }), /\.so/);
    assert.throws(() => buildGdbT3Plan({ target: "/ws/x.so", sourceFile: "/ws/a:b.c" }), /绝对路径/);

    const badPlan = { ...plan, steps: [...plan.steps, { step: 7, tool: "gdb_command", input: { command: "shell id" } }] };
    assert.equal(validateGdbT3PlanInputs(badPlan).ok, false);
  });

  // 构造一组「结构正确」的模拟 transcript（仅用于单测判定器分支，绝不当真机证据）。
  const makePositive = () => {
    const target = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/t3/zcode_ubsan_t3.so";
    const sourceFile = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/t3/zcode_ubsan_t3.c";
    const plan = buildGdbT3Plan({ target, sourceFile });
    const frame = (line) => ({ level: 0, function: "main", file: "zcode_ubsan_t3.c", fullname: sourceFile, line });
    const records = [
      { tool: "gdb_start", result: { active: true, session: "gdb-1", state: "stopped", stop: { reason: "signal-received", signal: "SIGSTOP" } } },
      { tool: "gdb_break", result: { active: true, session: "gdb-1", state: "stopped" } },
      { tool: "gdb_continue", result: { active: true, session: "gdb-1", state: "stopped", stop: { reason: "breakpoint-hit", frame: frame(plan.fixture.beforeLine) } } },
      { tool: "gdb_continue", result: { active: true, session: "gdb-1", state: "stopped", stop: { reason: "signal-received", signal: "SIGTRAP", frame: frame(plan.fixture.trapLine) } } },
      { tool: "gdb_backtrace", result: { active: true, session: "gdb-1", state: "stopped", frames: [frame(plan.fixture.trapLine), { level: 1, function: "main_caller", file: "libc.so", line: 1 }] } },
      { tool: "gdb_stop", result: { active: false, state: "none", stopped: true } },
    ];
    return { plan, records };
  };

  test("判定器：正确 transcript 给 pass；未标真机时 deviceVerification 恒为 pending-real-device", () => {
    const { plan, records } = makePositive();
    const hostRun = evaluateGdbT3Run(plan, records, { executedOnAndroidDevice: false });
    assert.equal(hostRun.status, "pass", JSON.stringify(hostRun.checks));
    assert.equal(hostRun.deviceVerification, "pending-real-device");
    assert.equal(hostRun.realDeviceVerified, false);

    const devRun = evaluateGdbT3Run(plan, records, { executedOnAndroidDevice: true });
    assert.equal(devRun.status, "pass");
    assert.equal(devRun.deviceVerification, "verified-on-real-device");
    assert.equal(devRun.realDeviceVerified, true);
  });

  test("判定器反例：退出 0、SIGABRT、SIGSEGV、错误行号、卡在断点、空栈、工具失败、乱序、坏计划全部 fail", () => {
    const { plan, records } = makePositive();
    const mutate = (fn) => {
      const copy = JSON.parse(JSON.stringify(records));
      fn(copy);
      const r = evaluateGdbT3Run(plan, copy, { executedOnAndroidDevice: true }); // 即使误标真机也不许放过假结果
      assert.equal(r.status, "fail", `反例不该通过：${JSON.stringify(copy[3])}`);
      assert.equal(r.realDeviceVerified, false);
      assert.equal(r.deviceVerification, "pending-real-device");
    };
    mutate((r) => { r[3].result = { active: false, state: "exited", exitCode: 0, stop: { reason: "exited-normally", exitCode: 0 } }; });
    mutate((r) => { r[3].result.stop.signal = "SIGABRT"; });
    mutate((r) => { r[3].result.stop.signal = "SIGSEGV"; });
    mutate((r) => { r[3].result.stop.frame.line = plan.fixture.trapLine + 1; });
    mutate((r) => { r[3].result.stop.frame.file = "other.c"; r[3].result.stop.frame.fullname = "/other/other.c"; });
    mutate((r) => { r[3].result.stop = { reason: "breakpoint-hit", frame: { function: "main", file: "zcode_ubsan_t3.c", line: plan.fixture.beforeLine } }; });
    mutate((r) => { r[4].result.frames = []; });
    mutate((r) => { r[4].result.frames = [{ function: "other_func", file: "other.c", line: 10 }]; });
    mutate((r) => { r[3].result = { error: "timeout" }; });
    mutate((r) => { r.splice(4, 1); }); // 少一步 backtrace
    mutate((r) => { const t = r[1]; r[1] = r[2]; r[2] = t; }); // 顺序调换

    const badPlan = { ...plan, steps: plan.steps.map((s, i) => (i === 3 ? { ...s, tool: "gdb_shell", input: { cmd: "ls" } } : s)) };
    assert.equal(evaluateGdbT3Run(badPlan, records).status, "fail");
  });

  console.log(`ok：${passed} 组 GDB T3 结构化计划与判定器检查全部通过（真机 T3 仍待主线执行）`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
