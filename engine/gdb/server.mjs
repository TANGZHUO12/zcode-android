// GDB 服务的 MCP 工具表与实现（stdio 入口在 agent-server.mjs，登记在 register.mjs）。
//
// 模型只能用这些结构化工具：
//   start / stop / restart、断点（函数名或工作区文件:行号，拒裸地址）、continue / step / next / finish、
//   backtrace / locals / print（禁函数调用）、受限 memory（0x 地址 + 最大 256 字节）、受限 source（只读工作区文件）、
//   state。没有任何转发任意 GDB 命令 / shell / python / attach / target remote / dump / restore / compile /
//   set logging / source 命令的工具。
//
// 每个会话一个 GDB 子进程：固定命令行 $ZCODE_NATIVE_DIR/libzcgdb.so --nx --nh -q --interpreter=mi2
// --data-directory=<files/gdb/…>；LD_PRELOAD 只有 libzcgdbfs.so；目标由 GDB 直接 run libzcrun.so --
// <argv0> <工作区目标.so> <args…>，目标带着 libzcrun 里的护栏和可信 ZCODE_GUARD_RULES，环境从零构造。
// 同一个服务同一时刻只做一个操作、只开一个会话；超时 / 退出 / stop 都把整个进程组回收；restart 起新进程
// （新 ASLR），只重放结构化断点（不保存任何地址）。
import { basename } from "node:path";
import {
  GDB_LIMITS,
  GDB_TOOLS,
  truncateText,
  validateBreakInput,
  validateBreakpointIdInput,
  validateEmptyInput,
  validateExecutionInput,
  validateMemoryInput,
  validatePrintInput,
  validateRestartInput,
  validateSourceInput,
  validateStartInput,
} from "./protocol.mjs";
import {
  buildGdbEnvironment,
  buildTargetEnvironment,
  gdbArguments,
  GdbConfigError,
  deriveGdbHome,
  libthreadDbStartupCommands,
  resolveAppDir,
  resolveDataDirectory,
  resolveGuardRules,
  resolveNativeTools,
  resolveWorkspace,
  resolveWorkspaceSourceFile,
  readSourceSlice,
  runnerArguments,
  validateWorkspaceTarget,
} from "./target.mjs";
import { planGdbSandboxRules } from "./sandbox.mjs";
import { writeGdbSandboxRulesForProcess } from "./rules-writer.mjs";
import { frameOf, miArguments, miQuote } from "./mi.mjs";
import { GdbSession, GdbSessionError } from "./session.mjs";

const toolText = (value) => JSON.stringify(value, null, 2);

export const TOOLS = [
  {
    name: "gdb_start",
    description:
      "启动一个调试会话，调试当前工作区里的一个 .so 程序（内置 GCC 编出来的：导出 main 的共享库，例如 gcc -g -O0 编出来的程序）。" +
      "target 要是当前工作区里的普通 .so 的绝对路径，不能是软链接、不能带 ..；args 是传给目标程序的参数，argv0 可选。" +
      "GDB 由引擎在独立受控进程里运行，只直接 run libzcrun.so -- <argv0> <target> <args…>；目标仍然带着文件护栏和 ptrace 底线。" +
      "不给方向 GDB 命令行、没有 attach、不能调试别的进程、不能执行 shell / python / 任意命令 / 写文件。" +
      "启动后目标先停在入口（还没加载目标 .so）；先设断点（符号或 工作区文件:行号），再 gdb_continue。" +
      "同一时刻只开一个会话；每次调用（包括只读）都要用户确认。",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "当前工作区里的 .so 绝对路径（普通文件，不能是软链接或带 ..）" },
        args: { type: "array", items: { type: "string" }, description: "传给目标程序的参数（最多 64 个）" },
        argv0: { type: "string", description: "目标程序看到的 argv[0]；不给就用目标文件名" },
      },
      required: ["target"],
    },
  },
  {
    name: "gdb_stop",
    description: "结束当前调试会话：杀掉 GDB 和它调试的目标（整组回收），清掉会话状态和断点。没有会话时也返回成功。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gdb_restart",
    description:
      "重新开始：结束当前 GDB 进程，按同样的 target / args（或这里新给的 target / args / argv0）起一个新的 GDB 进程，" +
      "重新停在入口，并把之前设好的结构化断点重新下发一遍（ASLR 每次都会变，地址一个都不保存）。" +
      "换参数或换工作区里的另一个 .so 用它；目标校验、护栏规则检查每次都重做。",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "换一个当前工作区里的 .so 绝对路径（不给就沿用）" },
        args: { type: "array", items: { type: "string" }, description: "新的目标参数（不给就沿用）" },
        argv0: { type: "string", description: "新的 argv[0]（不给就沿用；换 target 时默认用新文件名）" },
      },
    },
  },
  {
    name: "gdb_break",
    description:
      "设一个断点。location 只能是函数名（如 main、helper）或 工作区文件:行号（如 src/main.c:12，绝对路径或相对当前工作区目录）。" +
      "不接受裸地址（0x…、数字、*0x…）。目标 .so 还没加载时是待定断点，加载后自动生效；有两个 main 时用 文件:行号 区分。" +
      "condition 可选（只看值的表达式，不支持函数调用）；ignore 可选（忽略前 N 次命中）。返回断点 id（bp-1 这种）。",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "函数名，或 工作区文件:行号（拒绝裸地址）" },
        condition: { type: "string", description: "停止条件表达式（禁止函数调用、赋值和 $ 便利变量）" },
        ignore: { type: "integer", minimum: 0, description: "忽略前 N 次命中" },
      },
      required: ["location"],
    },
  },
  {
    name: "gdb_breakpoint_list",
    description: "列出当前会话保存的结构化断点（只含 id、位置、条件、忽略次数；不含任何地址）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gdb_breakpoint_delete",
    description: "按 id（bp-1 这种）删除一个断点。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "断点 id，例如 bp-1" } },
      required: ["id"],
    },
  },
  {
    name: "gdb_continue",
    description:
      "继续运行到下一个断点、目标退出或超时。返回停在哪里（reason / frame 的文件、函数、行号）、目标输出和会话状态。" +
      "目标退出后这一轮会话结束，要重来用 gdb_restart。超时会结束调试会话（不会留下 GDB / 目标进程）。",
    inputSchema: {
      type: "object",
      properties: { timeoutMs: { type: "integer", minimum: 1000, maximum: 60000, description: "最多等多久（毫秒），默认 15000" } },
    },
  },
  {
    name: "gdb_step",
    description: "单步进入（一行源码 / 一条指令），停在哪里会返回；规则同 gdb_continue。",
    inputSchema: {
      type: "object",
      properties: { timeoutMs: { type: "integer", minimum: 1000, maximum: 60000, description: "最多等多久（毫秒）" } },
    },
  },
  {
    name: "gdb_next",
    description: "单步跳过（越过函数调用），停在哪里会返回；规则同 gdb_continue。",
    inputSchema: {
      type: "object",
      properties: { timeoutMs: { type: "integer", minimum: 1000, maximum: 60000, description: "最多等多久（毫秒）" } },
    },
  },
  {
    name: "gdb_finish",
    description: "跑完当前函数并停下，停在哪里会返回；规则同 gdb_continue。",
    inputSchema: {
      type: "object",
      properties: { timeoutMs: { type: "integer", minimum: 1000, maximum: 60000, description: "最多等多久（毫秒）" } },
    },
  },
  {
    name: "gdb_backtrace",
    description: "看当前停下位置的调用栈（最多 32 层：函数、文件、行号）。只读。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gdb_locals",
    description: "看当前停下位置的局部变量：名字、类型、值。只读。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gdb_print",
    description:
      "求一个表达式的值（如 a + b、p->name、arr[3]）。只看值：禁止函数调用（foo()、p->fn() 都会被拒）、" +
      "禁止赋值、禁止 $ 便利变量 / 寄存器、禁止分号和控制字符。只读。",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string", description: "只看值的表达式（不能调用函数）" } },
      required: ["expression"],
    },
  },
  {
    name: "gdb_memory",
    description:
      "读一小段内存：address 是 0x 开头的十六进制地址（最多 16 位），length 默认 64、最大 256 字节。返回十六进制和可打印字符。" +
      "地址每次运行都可能不同（ASLR），重启后旧地址不作数；不保存地址。只读。",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x 开头的十六进制地址" },
        length: { type: "integer", minimum: 1, maximum: 256, description: "读多少字节，默认 64" },
      },
      required: ["address"],
    },
  },
  {
    name: "gdb_source",
    description:
      "看当前工作区里源文件的几行：file（工作区相对或绝对路径）和 line（行号），context 是上下各看几行（0–20，默认 5）。" +
      "都不给时看当前停下位置的源文件行。只读工作区里的普通文件（拒绝软链接和 ..），不是 GDB 的 source 命令，不执行任何脚本。只读。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "工作区里的源文件（相对或绝对路径）" },
        line: { type: "integer", minimum: 1, description: "行号" },
        context: { type: "integer", minimum: 0, maximum: 20, description: "上下各看几行（默认 5）" },
      },
    },
  },
  {
    name: "gdb_state",
    description: "看当前调试会话状态：有没有会话、目标、参数、停在哪个函数/文件/行、断点列表、退出码。只读。",
    inputSchema: { type: "object", properties: {} },
  },
];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

/** 从引擎环境 / 参数解析出本次启动要用到的全部可信路径（每次 start / restart 都重新解析）。 */
function resolveRuntime(options) {
  const env = options.env || process.env;
  const appDirInput = options.appDir || env.ZCODE_P26_APP_DIR;
  const app = resolveAppDir({ appDir: appDirInput, env });
  const nativeTools = resolveNativeTools({ nativeDir: options.nativeDir, env });
  const dataDirectory = resolveDataDirectory({ appDir: appDirInput, dataDirectory: options.dataDirectory, gdbHome: options.gdbHome, env });
  const workspace = resolveWorkspace({ appDir: appDirInput, workspace: options.workspace, workspaceRoot: options.workspaceRoot, env });
  const guard = resolveGuardRules({ guardRulesPath: options.guardRulesPath, env, appDir: app.canonical, workspaceRoot: workspace.root });
  const gdbHome = deriveGdbHome(dataDirectory);
  return {
    env,
    app,
    nativeTools,
    dataDirectory,
    gdbHome,
    workspace,
    guardRulesPath: guard.path,
    guardRules: guard.rules,
  };
}

function summarizeStop(stop) {
  if (!stop || typeof stop !== "object") return { reason: "unknown" };
  const rawFrame = stop.frame || (Array.isArray(stop.frames) ? stop.frames[0] : null);
  const frame = frameOf(rawFrame);
  const out = { reason: typeof stop.reason === "string" ? stop.reason : "" };
  if (typeof stop["signal-name"] === "string") out.signal = stop["signal-name"];
  if (frame) {
    // 只留函数、文件、行号；不保存任何地址（ASLR 每次重启都会变）。
    out.frame = {
      level: frame.level,
      function: frame.function,
      file: frame.file,
      fullname: frame.fullname,
      line: frame.line,
    };
  }
  if (typeof stop["exit-code"] === "string") out.exitCode = parseExitCode(stop["exit-code"]);
  if (typeof stop.reason === "string" && stop.reason.startsWith("exited")) {
    if (out.exitCode === undefined) out.exitCode = stop.reason === "exited-normally" ? 0 : null;
  }
  return out;
}

function parseExitCode(text) {
  const value = String(text).trim();
  if (/^[0-7]+$/.test(value) && value.length > 1 && value.startsWith("0")) return parseInt(value, 8);
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function applyStop(record, stop) {
  const summary = summarizeStop(stop);
  record.lastStop = summary;
  if (summary.reason.startsWith("exited")) {
    record.state = "exited";
    record.exitInfo = { code: summary.exitCode ?? null };
  } else {
    record.state = "stopped";
    record.exitInfo = null;
  }
}

function publicBreakpoint(def) {
  const out = { id: def.id, location: def.displayLocation };
  if (def.kind === "symbol") out.symbol = def.symbol;
  else {
    out.file = def.file;
    out.line = def.line;
  }
  if (def.condition) out.condition = def.condition;
  if (def.ignore > 0) out.ignore = def.ignore;
  return out;
}

function stateSnapshot(record, extra = {}) {
  if (!record) return { active: false, state: "none", ...extra };
  return {
    active: true,
    session: record.id,
    state: record.state,
    target: record.target.relative,
    argv0: record.argv0,
    args: record.args,
    breakpoints: record.breakpoints.map(publicBreakpoint),
    stop: record.lastStop || null,
    exitCode: record.exitInfo ? record.exitInfo.code : null,
    ...extra,
  };
}

/**
 * -gdb-set 是 CLI 直通（set environment VAR=VALUE），GDB 的 set environment 不做引号解析，
 * 所以这里不加引号，并且拒绝会让 CLI 拆分出错的值（空白、引号、反斜杠、控制字符）。
 * 这些值都来自引擎构造（工作区路径、护栏规则路径、固定 PATH 等），正常都不含这些字符。
 */
function environmentSetCommand(key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new GdbConfigError("目标环境变量名不对");
  if (typeof value !== "string" || value.length === 0 || /[\u0000-\u001f\u007f"'\\]/.test(value) || /\s/.test(value)) {
    throw new GdbConfigError(`目标环境变量 ${key} 的值里有不能安全写入 GDB 的字符`);
  }
  return `-gdb-set environment ${key}=${value}`;
}

function buildBreakCommand(def) {
  let command = "-break-insert -f";
  if (def.condition) command += ` -c ${miQuote(def.condition)}`;
  if (def.ignore > 0) command += ` -i ${def.ignore}`;
  if (def.kind === "symbol") {
    command += ` ${miQuote(def.symbol)}`;
  } else {
    command += ` --source ${miQuote(def.absFile)} --line ${def.line}`;
  }
  return command;
}

async function insertBreakpoint(record, def, timeoutMs) {
  const outcome = await record.process.sendCommand(buildBreakCommand(def), { timeoutMs });
  const raw = outcome.result && outcome.result.results ? outcome.result.results.bkpt : null;
  const bkpt = Array.isArray(raw) ? raw[0] : raw;
  const number = bkpt && typeof bkpt.number === "string" ? Number(bkpt.number) : NaN;
  if (!Number.isInteger(number) || number <= 0) throw new GdbSessionError("GDB 没有返回断点编号");
  return number;
}

function requireSession(record) {
  if (!record) throw new GdbSessionError("没有调试会话；先 gdb_start");
  return record;
}

function requireStopped(record) {
  requireSession(record);
  if (record.state === "exited") throw new GdbSessionError("目标已经退出；用 gdb_restart 重新开始");
  if (!record.process || !record.process.isAlive() || record.state !== "stopped") {
    throw new GdbSessionError("目标当前没有停下（或调试会话已结束）；用 gdb_restart 重新开始");
  }
  return record;
}

/** 建处理器。测试直接调 call(name, args)，不用起 stdio 进程。 */
export function createGdbServer(options = {}) {
  const log = typeof options.log === "function" ? options.log : () => {};
  const state = {
    busy: false,
    record: null,
    counter: 0,
    closed: false,
    closePromise: null,
    active: null,
    // 从 GdbSession 创建起就跟踪（包括还没写进 state.record 的 start / restart 途中）；close 要全部回收。
    sessions: new Set(),
  };
  const closedError = () => new GdbSessionError("GDB 服务已关闭");

  async function disposeSession(session) {
    if (!session) return;
    try {
      if (typeof session.kill === "function") await session.kill();
    } catch {
      // 已退出 / 已关闭
    } finally {
      state.sessions.delete(session);
    }
  }
  const commandTimeoutDefault = Number.isInteger(options.commandTimeoutMs) && options.commandTimeoutMs > 0
    ? options.commandTimeoutMs
    : GDB_LIMITS.defaultCommandTimeoutMs;
  const startTimeout = Number.isInteger(options.startTimeoutMs) && options.startTimeoutMs > 0
    ? options.startTimeoutMs
    : GDB_LIMITS.startTimeoutMs;

  function sessionOptions(runtime) {
    return {
      gdbBin: runtime.nativeTools.gdbBin,
      gdbArgs: gdbArguments({ dataDirectory: runtime.dataDirectory }),
      gdbEnv: runtime.gdbEnv,
      cwd: runtime.target.workspaceDir,
      spawn: options.spawn,
      log,
      startTimeoutMs: startTimeout,
      commandTimeoutMs: commandTimeoutDefault,
      maxOutputBytes: options.maxOutputBytes ?? GDB_LIMITS.maxOutputBytes,
      maxStreamBytes: options.maxStreamBytes ?? GDB_LIMITS.maxStreamBytes,
      maxStderrBytes: options.maxStderrBytes ?? GDB_LIMITS.maxStderrBytes,
      maxMiLineBytes: options.maxMiLineBytes ?? GDB_LIMITS.maxMiLineBytes,
    };
  }

  async function spawnStarted(runtime, target, args, argv0) {
    if (state.closed) throw closedError();
    const sandbox = planGdbSandboxRules({
      options: { sandboxRules: options.sandboxRules, sandboxRulesPath: options.sandboxRulesPath },
      env: runtime.env,
      appDir: runtime.app.canonical,
      nativeDir: runtime.nativeTools.dir,
      dataDirectory: runtime.dataDirectory,
      workspaceDir: target.workspaceDir,
      runner: runtime.nativeTools.runner,
      gdbHome: runtime.gdbHome,
      guardRulesPath: runtime.guardRulesPath,
    });
    if (sandbox.needsWrite) {
      await writeGdbSandboxRulesForProcess({
        path: sandbox.path,
        text: sandbox.text,
        appDir: sandbox.appDir,
        log,
        spawn: options.rulesSpawn,
        nodeBin: options.rulesNodeBin,
        timeoutMs: options.rulesTimeoutMs,
      });
      if (state.closed) throw closedError();
    }
    const targetEnv = buildTargetEnvironment({
      guardRulesPath: runtime.guardRulesPath,
      workspaceDir: target.workspaceDir,
      nativeDir: runtime.nativeTools.dir,
    });
    const gdbEnv = buildGdbEnvironment({
      sandboxLib: runtime.nativeTools.sandboxLib,
      sandboxRulesPath: sandbox.path,
    });
    const next = {
      ...runtime,
      sandboxPath: sandbox.path,
      gdbEnv,
      target: { ...target, input: target.input },
    };
    const session = new GdbSession(sessionOptions(next));
    state.sessions.add(session);
    if (state.closed) {
      await disposeSession(session);
      throw closedError();
    }
    try {
      await session.start();
      if (state.closed) throw closedError();
      const quick = commandTimeoutDefault;
      const setupCommands = [
        "-gdb-set confirm off",
        "-gdb-set pagination off",
        "-gdb-set width 0",
        "-gdb-set height 0",
        "-gdb-set breakpoint pending on",
        "-gdb-set startup-with-shell off",
        `-file-exec-file ${miQuote(next.nativeTools.runner)}`,
        // 丢掉 runner（libzcrun.so）的符号表：之后 main / 文件:行号 设的断点只是待定断点，只会落在 dlopen 进来的目标 .so 上，
        // 不会命中 libzcrun.so 自己的 main。
        '-interpreter-exec console "symbol-file"',
        '-interpreter-exec console "unset environment"',
        ...Object.entries(targetEnv)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => environmentSetCommand(key, value)),
        `-environment-cd ${miQuote(target.workspaceDir)}`,
        `-exec-arguments ${miArguments(runnerArguments({ argv0, targetReal: target.real, args }))}`,
      ];
      // libthread-db：全局 auto-load off 之后只对可信、已校验的 gdbHome/lib 设 safe-path，再只重新打开
      // auto-load libthread-db，最后设 search-path（顺序不能反；路径不接受模型输入）。
      setupCommands.push(...libthreadDbStartupCommands({ gdbHome: next.gdbHome, appDir: runtime.app.canonical }));
      for (const command of setupCommands) {
        if (state.closed) throw closedError();
        await session.sendCommand(command, { timeoutMs: quick });
        if (state.closed) throw closedError();
      }
      const started = await session.sendCommand('-interpreter-exec console "starti"', {
        waitForStop: true,
        timeoutMs: startTimeout,
      });
      if (state.closed) throw closedError();
      return { session, started, runtime: next };
    } catch (error) {
      await disposeSession(session);
      if (state.closed) throw closedError();
      throw error;
    }
  }

  async function failRecord(record) {
    if (!record) return;
    const process = record.process;
    record.process = null;
    await disposeSession(process);
    if (record.state !== "exited") record.state = "failed";
  }

  async function cleanupRecordProcess(record) {
    if (!record) return;
    const process = record.process;
    record.process = null;
    await disposeSession(process);
  }

  function makeRecord(id, runtime, target, args, argv0, session, started) {
    const record = {
      id,
      createdAt: Date.now(),
      runtime,
      target: { real: target.real, relative: target.relative, workspaceDir: target.workspaceDir, input: target.input },
      args,
      argv0,
      breakpoints: [],
      nextBp: 1,
      process: session,
      state: "stopped",
      lastStop: null,
      exitInfo: null,
    };
    if (started && started.stop) applyStop(record, started.stop);
    if (session && typeof session === "object") {
      session.onExit = () => {
        state.sessions.delete(session);
        if (record.process !== session) return;
        record.process = null;
        if (record.state !== "exited") record.state = "failed";
      };
      if (typeof session.isAlive === "function" && !session.isAlive() && record.state !== "exited") {
        state.sessions.delete(session);
        record.process = null;
        record.state = "failed";
      }
    }
    return record;
  }

  async function finishIfExited(record) {
    if (!record || record.state !== "exited" || !record.process) return;
    const process = record.process;
    record.process = null;
    await disposeSession(process);
  }

  async function execution(record, command, input) {
    const checked = validateExecutionInput(input);
    if (!checked.ok) throw new GdbSessionError(checked.message);
    requireStopped(record);
    const timeoutMs = checked.value.timeoutMs ?? commandTimeoutDefault;
    let outcome;
    try {
      outcome = await record.process.sendCommand(command, { waitForStop: true, timeoutMs });
    } catch (error) {
      await failRecord(record);
      throw error;
    }
    if (outcome.stop) applyStop(record, outcome.stop);
    await finishIfExited(record);
    return stateSnapshot(record, {
      stop: record.lastStop || null,
      output: truncateText(outcome.output || "", GDB_LIMITS.maxStreamBytes),
      outputTruncated: Boolean(outcome.outputTruncated),
    });
  }

  const handlers = {
    async gdb_start(input) {
      const checked = validateStartInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      if (state.record && !["exited", "failed"].includes(state.record.state)) {
        throw new GdbSessionError("已经有一个调试会话；先 gdb_stop，或用 gdb_restart 重新开始");
      }
      if (state.record) await cleanupRecordProcess(state.record);
      const runtime = resolveRuntime(options);
      const target = validateWorkspaceTarget({ target: checked.target, workspace: runtime.workspace });
      target.input = checked.target;
      const args = checked.args;
      const argv0Input = checked.argv0;
      const argv0 = argv0Input || basename(target.real);
      const started = await spawnStarted(runtime, target, args, argv0);
      if (state.closed) {
        await disposeSession(started.session);
        throw closedError();
      }
      state.counter += 1;
      const record = makeRecord(`gdb-${state.counter}`, started.runtime, target, args, argv0, started.session, started.started);
      await finishIfExited(record);
      if (state.closed) {
        await cleanupRecordProcess(record);
        throw closedError();
      }
      state.record = record;
      return stateSnapshot(record);
    },

    async gdb_stop() {
      const record = state.record;
      if (!record) return { active: false, state: "none", stopped: false };
      state.record = null;
      await cleanupRecordProcess(record);
      return { active: false, state: "none", stopped: true };
    },

    async gdb_restart(input) {
      const checked = validateRestartInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const old = requireSession(state.record);
      const change = checked.value;
      const runtime = resolveRuntime(options);
      const targetInput = change.target ?? old.target.input;
      const target = validateWorkspaceTarget({ target: targetInput, workspace: runtime.workspace });
      target.input = targetInput;
      const args = change.args !== undefined ? change.args : old.args;
      let argv0;
      if (change.argv0 !== undefined) argv0 = change.argv0;
      else if (change.target !== undefined) argv0 = basename(target.real);
      else argv0 = old.argv0;
      const savedBreakpoints = old.breakpoints.map((bp) => ({ ...bp }));
      await cleanupRecordProcess(old);
      old.process = null;
      old.state = "failed";
      const started = await spawnStarted(runtime, target, args, argv0);
      if (state.closed) {
        await disposeSession(started.session);
        throw closedError();
      }
      state.counter += 1;
      const candidate = makeRecord(`gdb-${state.counter}`, started.runtime, target, args, argv0, started.session, started.started);
      try {
        for (const saved of savedBreakpoints) {
          const def = { ...saved, gdbNumber: null };
          if (def.kind === "fileLine") {
            const resolved = resolveWorkspaceSourceFile({
              file: def.absFile,
              workspace: candidate.runtime.workspace,
              contextBase: candidate.target.workspaceDir,
              scopeRoot: candidate.target.workspaceDir,
              what: "断点文件",
            });
            def.absFile = resolved.real;
          }
          def.gdbNumber = await insertBreakpoint(candidate, def, commandTimeoutDefault);
          candidate.breakpoints.push(def);
        }
      } catch (error) {
        await failRecord(candidate);
        old.state = "failed";
        if (state.closed) throw closedError();
        throw error;
      }
      candidate.nextBp = old.nextBp;
      await finishIfExited(candidate);
      if (state.closed) {
        await cleanupRecordProcess(candidate);
        throw closedError();
      }
      state.record = candidate;
      return stateSnapshot(candidate);
    },

    async gdb_break(input) {
      const checked = validateBreakInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      if (record.breakpoints.length >= GDB_LIMITS.maxBreakpoints) {
        throw new GdbSessionError(`断点最多 ${GDB_LIMITS.maxBreakpoints} 个`);
      }
      const parsed = checked.value;
      const def = {
        id: `bp-${record.nextBp}`,
        kind: parsed.location.kind,
        symbol: parsed.location.kind === "symbol" ? parsed.location.symbol : null,
        file: parsed.location.kind === "fileLine" ? parsed.location.file : null,
        absFile: null,
        line: parsed.location.kind === "fileLine" ? parsed.location.line : null,
        condition: parsed.condition,
        ignore: parsed.ignore,
        displayLocation: parsed.location.kind === "symbol"
          ? parsed.location.symbol
          : `${parsed.location.file}:${parsed.location.line}`,
        gdbNumber: null,
      };
      if (def.kind === "fileLine") {
        const resolved = resolveWorkspaceSourceFile({
          file: def.file,
          workspace: record.runtime.workspace,
          contextBase: record.target.workspaceDir,
          scopeRoot: record.target.workspaceDir,
          what: "断点文件",
        });
        def.absFile = resolved.real;
        def.file = resolved.relative;
        def.displayLocation = `${resolved.relative}:${def.line}`;
      }
      try {
        def.gdbNumber = await insertBreakpoint(record, def, commandTimeoutDefault);
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      record.breakpoints.push(def);
      record.nextBp += 1;
      return stateSnapshot(record, { breakpoint: publicBreakpoint(def) });
    },

    async gdb_breakpoint_list() {
      const record = state.record;
      return {
        active: Boolean(record),
        state: record ? record.state : "none",
        breakpoints: record ? record.breakpoints.map(publicBreakpoint) : [],
      };
    },

    async gdb_breakpoint_delete(input) {
      const checked = validateBreakpointIdInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      const index = record.breakpoints.findIndex((bp) => bp.id === checked.value.id);
      if (index === -1) throw new GdbSessionError(`没有这个断点：${checked.value.id}`);
      const def = record.breakpoints[index];
      if (!Number.isInteger(def.gdbNumber)) throw new GdbSessionError("这个断点没有编号");
      try {
        await record.process.sendCommand(`-break-delete ${def.gdbNumber}`, { timeoutMs: commandTimeoutDefault });
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      record.breakpoints.splice(index, 1);
      return stateSnapshot(record, { deleted: def.id });
    },

    async gdb_continue(input) {
      return execution(state.record, "-exec-continue", input);
    },

    async gdb_step(input) {
      return execution(state.record, "-exec-step", input);
    },

    async gdb_next(input) {
      return execution(state.record, "-exec-next", input);
    },

    async gdb_finish(input) {
      return execution(state.record, "-exec-finish", input);
    },

    async gdb_backtrace(input) {
      const checked = validateEmptyInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      let outcome;
      try {
        outcome = await record.process.sendCommand("-stack-list-frames", { timeoutMs: commandTimeoutDefault });
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      const stack = outcome.result && outcome.result.results && Array.isArray(outcome.result.results.stack)
        ? outcome.result.results.stack
        : [];
      const frames = stack
        .slice(0, GDB_LIMITS.maxBacktraceFrames)
        .map((item) => frameOf(item))
        .filter(Boolean)
        .map((frame) => ({
          level: frame.level,
          function: frame.function,
          file: frame.file,
          fullname: frame.fullname,
          line: frame.line,
        }));
      return stateSnapshot(record, {
        frames,
        framesTruncated: stack.length > GDB_LIMITS.maxBacktraceFrames,
      });
    },

    async gdb_locals(input) {
      const checked = validateEmptyInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      let outcome;
      try {
        outcome = await record.process.sendCommand("-stack-list-locals --simple-values", { timeoutMs: commandTimeoutDefault });
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      const raw = outcome.result && outcome.result.results && Array.isArray(outcome.result.results.locals)
        ? outcome.result.results.locals
        : [];
      const locals = raw.map((item) => ({
        name: item && typeof item.name === "string" ? item.name : "",
        type: item && typeof item.type === "string" ? item.type : "",
        value: item && typeof item.value === "string" ? item.value : "",
      }));
      return stateSnapshot(record, { locals });
    },

    async gdb_print(input) {
      const checked = validatePrintInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      let outcome;
      try {
        outcome = await record.process.sendCommand(`-data-evaluate-expression ${miQuote(checked.value.expression)}`, {
          timeoutMs: commandTimeoutDefault,
        });
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      const results = outcome.result && outcome.result.results ? outcome.result.results : {};
      if (typeof results.value !== "string") throw new GdbSessionError("GDB 没有返回值");
      return stateSnapshot(record, {
        expression: checked.value.expression,
        value: results.value,
      });
    },

    async gdb_memory(input) {
      const checked = validateMemoryInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireStopped(state.record);
      const { address, length } = checked.value;
      let outcome;
      try {
        outcome = await record.process.sendCommand(`-data-read-memory-bytes ${address} ${length}`, {
          timeoutMs: commandTimeoutDefault,
        });
      } catch (error) {
        if (error && error.timeout) await failRecord(record);
        throw error;
      }
      const blocks = outcome.result && outcome.result.results && Array.isArray(outcome.result.results.memory)
        ? outcome.result.results.memory
        : [];
      let hex = "";
      for (const block of blocks) {
        if (block && typeof block.contents === "string" && /^[0-9a-fA-F]*$/.test(block.contents)) hex += block.contents;
      }
      hex = hex.toLowerCase().slice(0, length * 2);
      if (hex.length === 0) throw new GdbSessionError("GDB 没有读到内存");
      const bytes = [];
      for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
      let ascii = "";
      for (const byte of bytes) ascii += byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".";
      return stateSnapshot(record, { address, length: bytes.length, hex, ascii });
    },

    async gdb_source(input) {
      const checked = validateSourceInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      const record = requireSession(state.record);
      let fileInput = checked.value.file;
      let line = checked.value.line;
      if (fileInput !== null && line === null) throw new GdbSessionError("给 file 的时候也要给 line");
      if (fileInput === null) {
        const frame = record.lastStop && record.lastStop.frame ? record.lastStop.frame : null;
        const candidate = frame ? (frame.fullname || frame.file) : "";
        if (!candidate || !frame || !Number.isInteger(frame.line)) {
          throw new GdbSessionError("当前没有停下位置，请给 file 和 line");
        }
        fileInput = candidate;
        line = frame.line;
      }
      const resolved = resolveWorkspaceSourceFile({
        file: fileInput,
        workspace: record.runtime.workspace,
        contextBase: record.target.workspaceDir,
        scopeRoot: record.target.workspaceDir,
        what: "源文件",
      });
      const slice = readSourceSlice({ file: resolved.real, line, context: checked.value.context });
      return stateSnapshot(record, {
        file: resolved.relative,
        line,
        startLine: slice.startLine,
        endLine: slice.endLine,
        totalLines: slice.totalLines,
        lines: slice.lines,
      });
    },

    async gdb_state(input) {
      const checked = validateEmptyInput(input);
      if (!checked.ok) throw new GdbSessionError(checked.message);
      return stateSnapshot(state.record);
    },
  };

  return {
    tools: TOOLS,
    async callTool(name, args = {}) {
      if (!Object.prototype.hasOwnProperty.call(handlers, name)) {
        return { text: `没有这个工具：${name}`, isError: true };
      }
      if (state.closed) return { text: "GDB 服务已关闭", isError: true };
      if (state.busy) return { text: "GDB 正在执行上一条操作，请稍后再试。", isError: true };
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        return { text: "工具参数要是一个 JSON 对象。", isError: true };
      }
      state.busy = true;
      let task = null;
      task = (async () => {
        try {
          const result = await handlers[name](args);
          return { text: truncateText(toolText(result), options.maxOutputBytes ?? GDB_LIMITS.maxOutputBytes), isError: false };
        } catch (error) {
          const message = error && error.message ? String(error.message) : String(error);
          log(`gdb tool ${name}: ${message}`);
          return { text: message, isError: true };
        } finally {
          state.busy = false;
          if (state.active === task) state.active = null;
        }
      })();
      state.active = task;
      return task;
    },
    /** 同步收尾（引擎进程退出 / broker.closeSync 用）：不等事件循环，直接杀 GDB 与记录在案的目标组。 */
    closeSync() {
      state.closed = true;
      const record = state.record;
      state.record = null;
      const sessions = new Set(state.sessions);
      if (record && record.process) sessions.add(record.process);
      for (const session of sessions) {
        try {
          if (typeof session.killSync === "function") session.killSync();
          else if (typeof session.kill === "function") Promise.resolve(session.kill()).catch(() => {});
        } catch {
          // 退出路径尽力而为
        }
      }
      state.sessions.clear();
    },
    async close() {
      if (state.closePromise) return state.closePromise;
      state.closed = true;
      const record = state.record;
      state.record = null;
      state.closePromise = (async () => {
        const killTracked = async () => {
          const sessions = new Set(state.sessions);
          if (record && record.process) sessions.add(record.process);
          await Promise.allSettled([...sessions].map((session) => disposeSession(session)));
        };
        await killTracked();
        // 正在进行的 start / restart 可能还没写进 state.record：等它收尾后再扫一遍期间出现的 session。
        if (state.active) {
          try {
            await state.active;
          } catch {
            // callTool 已经转成 isError 结果
          }
          await killTracked();
        }
      })();
      return state.closePromise;
    },
  };
}

/** 处理一条 JSON-RPC 消息；返回要写回去的对象（通知返回 undefined）。 */
export async function handleMessage(server, message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
  if (message.id === undefined || message.id === null) return undefined;
  const { id, method, params } = message;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "zcode_gdb", version: "1.0.0" },
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: server.tools } };
  if (method === "tools/call") {
    const name = params && params.name;
    if (!TOOL_NAMES.includes(name)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${name}（只有 ${TOOL_NAMES.join(" / ")}）` } };
    }
    const outcome = await server.callTool(name, (params && params.arguments) || {});
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: outcome.text }], isError: outcome.isError },
    };
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
}
