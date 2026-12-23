// GDB T3（UBSan trap 在 App 内受控 GDB 下的定位）结构化计划与结果判定（纯函数，不启动 GDB、不碰设备）。
//
// 位置说明：纯离线测试 / 验收计划 helper，放在 tools/lib/ 下供测试与验收脚本引用；不打进 engine/，
// 也不随 engine.zip 发到生产引擎（生产引擎只保留受控 gdb_* 工具本身，不给模型不可执行的生产路径）。
//
// 边界：
//   - T3 真机验收按用户/调研约定留给主线在 App 会话里执行（adb 驱动不了模型会话里的 gdb_* 工具）。
//     本模块只提供可离线测试的结构化计划、参数校验和判定器；在拿到真实设备 transcript 并判 pass 之前，
//     deviceVerification 一律是 "pending-real-device"，绝不把 Mac 静态/夹具验证写成 T3 已通过。
//   - 只使用现有 16 个白名单 gdb_* 工具（protocol.mjs 的 GDB_TOOLS 与各自的 validate*Input），不新增工具，
//     不开任意 MI / shell / Python / attach / target remote / 内存写 / 函数调用，不放松 ptrace 或 LD_PRELOAD 护栏。
//   - GDB 对 aarch64 UBSan trap（brk）的停住形态（signal-received SIGTRAP、si_code/TRAP_BRKPT 与内部断点区分、
//     信号重放）正是 T3 真机要回答的问题；判定器只认真实信号与源码位置证据，不认报告文本、不靠 WILL_FAIL。
import { basename } from "node:path";
import {
  GDB_TOOLS,
  GDB_FORBIDDEN_TOOL_NAMES,
  validateStartInput,
  validateBreakInput,
  validateExecutionInput,
  validateEmptyInput,
} from "../../engine/gdb/protocol.mjs";

export const GDB_T3_PLAN_SCHEMA = "zcode.ubsan-trap.gdb-t3";
export const GDB_T3_PLAN_VERSION = 1;

const BEFORE_MARKER = "/* ZCODE_T3_BEFORE_LINE */";
const UB_MARKER = "/* ZCODE_T3_UB_LINE */";

/** T3 专用 C 夹具：正常输出一段后做 volatile 有符号加法溢出（INT_MAX + 1，前端稳定插桩的默认 undefined 项）。 */
export function gdbT3FixtureSource() {
  return [
    "#include <limits.h>",
    "#include <stdio.h>",
    "",
    "static volatile int t3_lhs = INT_MAX;",
    "static volatile int t3_rhs = 1;",
    "static volatile int t3_marker = 0;",
    "",
    "int main(void) {",
    "    int r = 0;",
    '    puts("T3_BEFORE");',
    "    fflush(stdout);",
    `    t3_marker = 1; ${BEFORE_MARKER}`,
    `    r = t3_lhs + t3_rhs; ${UB_MARKER}`,
    '    printf("T3_CONTINUED %d\\n", r);',
    "    return 0;",
    "}",
    "",
  ].join("\n");
}

/** 从夹具源码真实行号算出断点行和预期 trap 行，避免手抄行号漂移。 */
export function gdbT3FixtureInfo() {
  const source = gdbT3FixtureSource();
  const lines = source.split("\n");
  const beforeHits = lines.map((text, i) => (text.includes(BEFORE_MARKER) ? i + 1 : 0)).filter(Boolean);
  const trapHits = lines.map((text, i) => (text.includes(UB_MARKER) ? i + 1 : 0)).filter(Boolean);
  if (beforeHits.length !== 1 || trapHits.length !== 1 || trapHits[0] !== beforeHits[0] + 1) {
    throw new Error("GDB T3 夹具标记行不唯一或不相邻");
  }
  return {
    fileName: "zcode_ubsan_t3.c",
    source,
    markers: { before: BEFORE_MARKER, trap: UB_MARKER },
    beforeLine: beforeHits[0],
    trapLine: trapHits[0],
    normalExpectedOutputLine: "T3_CONTINUED",
    beforeStdoutLine: "T3_BEFORE",
  };
}

/** 直接用内置 GCC 编译 T3 夹具的共享库参数（含 -g -O0、API29 与钉死的 trap 参数，无 -lubsan）。 */
export function buildGdbT3CompileArgs({ sourcePath, target }) {
  return [
    "-g", "-O0",
    "-mandroid-version-min=29",
    "-fno-sanitize=all", "-fno-sanitize-trap=all",
    "-fsanitize=undefined", "-fsanitize-trap=undefined",
    "-shared", "-fPIC", "-nostartfiles", "-Wl,-e,main",
    sourcePath, "-o", target, "-lgcc", "-lc",
  ];
}

function plainPath(value, label) {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\0") || value.includes(":")) {
    throw new Error(`${label} 必须是无冒号/控制字符的绝对路径`);
  }
  if (value.split("/").includes("..")) throw new Error(`${label} 不能含 ..`);
  return value;
}

/**
 * 生成 GDB T3 计划（纯数据、可 JSON 序列化）。
 * target：工作区内待调试 .so 绝对路径；sourceFile：对应源码绝对路径（gdb_break 用 文件:行号，避免重名 main 歧义）。
 */
export function buildGdbT3Plan({ target, sourceFile, args = [] } = {}) {
  plainPath(target, "target");
  if (!target.endsWith(".so")) throw new Error("target 必须是以 .so 结尾的共享库目标");
  plainPath(sourceFile, "sourceFile");
  const info = gdbT3FixtureInfo();
  const { beforeLine, trapLine } = info;

  const steps = [
    {
      step: 1,
      tool: "gdb_start",
      input: { target, args },
      expect: { kind: "session-started" },
    },
    {
      step: 2,
      tool: "gdb_break",
      input: { location: `${sourceFile}:${beforeLine}` },
      expect: { kind: "breakpoint-set", locationLine: beforeLine },
    },
    {
      step: 3,
      tool: "gdb_continue",
      input: { timeoutMs: 15000 },
      expect: { kind: "breakpoint-stop", fileBasename: basename(sourceFile), line: beforeLine },
    },
    {
      step: 4,
      tool: "gdb_continue",
      input: { timeoutMs: 15000 },
      expect: {
        kind: "trap-signal-stop",
        reason: "signal-received",
        signal: "SIGTRAP",
        fileBasename: basename(sourceFile),
        line: trapLine,
      },
    },
    {
      step: 5,
      tool: "gdb_backtrace",
      input: {},
      expect: { kind: "source-backtrace", fileBasename: basename(sourceFile), beforeLine, trapLine },
    },
    {
      step: 6,
      tool: "gdb_stop",
      input: {},
      expect: { kind: "session-stopped" },
    },
  ];

  const plan = {
    schema: GDB_T3_PLAN_SCHEMA,
    version: GDB_T3_PLAN_VERSION,
    deviceStatus: "pending-real-device",
    realDeviceVerified: false,
    fixture: {
      fileName: info.fileName,
      beforeLine,
      trapLine,
      beforeStdoutLine: info.beforeStdoutLine,
      expectedNormalOutputLine: info.normalExpectedOutputLine,
    },
    build: {
      shellCompileArgs: buildGdbT3CompileArgs({ sourcePath: sourceFile, target }),
      ctestOrRunCommand: ["zc-run", target],
      cmakeEquivalent: {
        target: "zcode_t3",
        helper: "zcode_enable_sanitizer(zcode_t3 undefined-trap)",
        note: "CMakeLists 用 option() 开关包住该调用；编译加 -g -O0（不 strip），CMakeCache 里不写任何 -lubsan。",
      },
    },
    target,
    sourceFile,
    steps,
    cleanup: { tool: "gdb_stop", input: {} },
    boundaries: [
      "仅用现有白名单 gdb_* 工具；无任意 MI、shell、Python、attach、target remote，不放松 ptrace / LD_PRELOAD。",
      "GDB 对 UBSan brk 的实际停住/信号重放行为由真机 T3 实测决定；Mac 上的计划与判定器测试不等于 T3 通过。",
      "预期失败信号是 SIGTRAP，不是 SIGABRT(134) 或正常退出；trap 模式不产生 sanitizer 报告文本。",
    ],
  };
  const checked = validateGdbT3PlanInputs(plan);
  if (!checked.ok) throw new Error(`GDB T3 计划内部校验失败：${checked.message}`);
  return plan;
}

/** 用 protocol.mjs 的真实校验器逐项核对计划：工具在白名单内、无禁用工具、参数形状全部合法。 */
export function validateGdbT3PlanInputs(plan) {
  if (!plan || plan.schema !== GDB_T3_PLAN_SCHEMA || !Array.isArray(plan.steps)) {
    return { ok: false, message: "计划 schema 不对" };
  }
  for (const step of plan.steps) {
    if (!GDB_TOOLS.includes(step.tool) || GDB_FORBIDDEN_TOOL_NAMES.includes(step.tool)) {
      return { ok: false, message: `第 ${step.step} 步工具不在白名单：${step.tool}` };
    }
    let res;
    switch (step.tool) {
      case "gdb_start": res = validateStartInput(step.input); break;
      case "gdb_break": res = validateBreakInput(step.input); break;
      case "gdb_continue":
      case "gdb_step":
      case "gdb_next":
      case "gdb_finish":
        res = validateExecutionInput(step.input);
        break;
      default:
        res = validateEmptyInput(step.input);
        break;
    }
    if (!res.ok) return { ok: false, message: `第 ${step.step} 步 ${step.tool} 参数不合法：${res.message}` };
  }
  if (plan.cleanup.tool !== "gdb_stop" || !validateEmptyInput(plan.cleanup.input).ok) {
    return { ok: false, message: "cleanup 工具不合法" };
  }
  const compileArgs = plan.build && Array.isArray(plan.build.shellCompileArgs) ? plan.build.shellCompileArgs : [];
  if (compileArgs.includes("-lubsan") || compileArgs.includes("-fsanitize-trap=vptr")) {
    return { ok: false, message: "编译参数含禁止项 -lubsan / vptr trap" };
  }
  return { ok: true };
}

function stopFrameMatchesSource(frame, expectedBasename) {
  if (!frame || typeof frame !== "object") return false;
  const file = typeof frame.file === "string" ? frame.file : "";
  const full = typeof frame.fullname === "string" ? frame.fullname : "";
  return basename(file) === expectedBasename || basename(full) === expectedBasename;
}

function summarizeResult(result) {
  if (!result || typeof result !== "object") return { type: typeof result };
  const out = {};
  if (typeof result.state === "string") out.state = result.state;
  if (result.stop && typeof result.stop === "object") {
    out.reason = result.stop.reason;
    if (result.stop.signal) out.signal = result.stop.signal;
    if (result.stop.frame && typeof result.stop.frame.line === "number") out.line = result.stop.frame.line;
  }
  if (result.exitCode !== undefined) out.exitCode = result.exitCode;
  if (Array.isArray(result.frames)) out.frameCount = result.frames.length;
  if (result.active === false) out.active = false;
  return out;
}

function checkStepExpectation(step, result) {
  const fail = (name, detail) => ({ name, ok: false, detail: { ...detail, observed: summarizeResult(result) } });
  if (!result || typeof result !== "object" || result.ok === false || result.error) {
    return fail(step.expect.kind, { message: "工具调用未返回成功对象" });
  }
  const exp = step.expect;
  switch (exp.kind) {
    case "session-started":
      return { name: exp.kind, ok: result.active === true && typeof result.session === "string", detail: { observed: summarizeResult(result) } };
    case "breakpoint-set":
      return { name: exp.kind, ok: result.active === true && step.input.location.endsWith(`:${exp.locationLine}`), detail: { observed: summarizeResult(result) } };
    case "breakpoint-stop": {
      const st = result.stop || {};
      const ok = result.state === "stopped"
        && st.reason === "breakpoint-hit"
        && stopFrameMatchesSource(st.frame, exp.fileBasename)
        && st.frame.line === exp.line;
      return { name: exp.kind, ok, detail: { expectedLine: exp.line, observed: summarizeResult(result) } };
    }
    case "trap-signal-stop": {
      const st = result.stop || {};
      const ok = result.state === "stopped"
        && st.reason === exp.reason
        && st.signal === exp.signal
        && st.frame && typeof st.frame.line === "number"
        && st.frame.line === exp.line
        && stopFrameMatchesSource(st.frame, exp.fileBasename);
      return {
        name: exp.kind,
        ok,
        detail: {
          expectedSignal: exp.signal,
          expectedLine: exp.line,
          expectedReason: exp.reason,
          note: ok ? "真实 SIGTRAP 且停在源码预期行" : "未同时满足 signal-received + SIGTRAP + 预期源码行；不得改写为通过",
          observed: summarizeResult(result),
        },
      };
    }
    case "source-backtrace": {
      const frames = Array.isArray(result.frames) ? result.frames : [];
      const hit = frames.some((f) => stopFrameMatchesSource(f, exp.fileBasename)
        && typeof f.line === "number" && f.line >= exp.beforeLine && f.line <= exp.trapLine
        && typeof f.function === "string" && f.function.length > 0);
      return { name: exp.kind, ok: hit, detail: { observed: summarizeResult(result) } };
    }
    case "session-stopped":
      return { name: exp.kind, ok: result.active === false, detail: { observed: summarizeResult(result) } };
    default:
      return fail(exp.kind, { message: `未知期望类型 ${exp.kind}` });
  }
}

/**
 * 判定一次 T3 执行记录（纯函数）。
 * records：[{ tool, result }]（与 plan.steps 一一对应，按实际执行顺序给出）。
 * opts.executedOnAndroidDevice：必须由主线在真实 App 会话里执行后置 true；主机夹具/模拟数据传 false。
 */
export function evaluateGdbT3Run(plan, records, { executedOnAndroidDevice = false } = {}) {
  const valid = validateGdbT3PlanInputs(plan);
  const checks = [];
  if (!valid.ok) {
    checks.push({ name: "plan-inputs-valid", ok: false, detail: { message: valid.message } });
  }
  const list = Array.isArray(records) ? records : [];
  checks.push({
    name: "transcript-length-and-order",
    ok: valid.ok && list.length === plan.steps.length && list.every((r, i) => r && r.tool === plan.steps[i].tool),
    detail: { expectedSteps: plan.steps.map((s) => s.tool), actualSteps: list.map((r) => (r ? r.tool : null)) },
  });
  if (checks.every((c) => c.ok)) {
    for (let i = 0; i < plan.steps.length; i += 1) {
      checks.push(checkStepExpectation(plan.steps[i], list[i].result));
    }
  }
  const pass = checks.every((c) => c.ok);
  const verifiedOnDevice = pass && executedOnAndroidDevice === true;
  return {
    status: pass ? "pass" : "fail",
    deviceVerification: verifiedOnDevice ? "verified-on-real-device" : "pending-real-device",
    realDeviceVerified: verifiedOnDevice,
    checks,
  };
}
