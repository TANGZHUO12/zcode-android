export const JS_SERVER_NAME = "zcode_js";
export const JS_SERVER_VERSION = "1.0.0";

export const JS_LIMITS = Object.freeze({
  expression: 512,
  stack: 32,
  frameMax: 31,
  maxBreakpoints: 128,
  output: 65536,
  getPropertiesTimeoutMs: 1800,
  workerGetPropertiesTimeoutMs: 1720,
  defaultTimeoutMs: 60_000,
  defaultPauseTimeoutMs: 15_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 120_000,
  rssWatchdogDefaultKb: 1024 * 1024,
  maxFd3LineBytes: 512 * 1024,
  maxSourceFileBytes: 2 * 1024 * 1024,
});

const resumeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    timeoutMs: {
      type: "integer",
      minimum: JS_LIMITS.minTimeoutMs,
      maximum: JS_LIMITS.maxTimeoutMs,
      default: JS_LIMITS.defaultTimeoutMs,
      description: "最多等待暂停/退出的毫秒数（默认 60000，1000–120000）；超时不杀目标，返回 state=running、timedOut=true，可再用 js_pause 暂停",
    },
  },
};

const pauseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    timeoutMs: {
      type: "integer",
      minimum: JS_LIMITS.minTimeoutMs,
      maximum: JS_LIMITS.maxTimeoutMs,
      default: JS_LIMITS.defaultPauseTimeoutMs,
      description: "请求 Debugger.pause 后最多等待停下的毫秒数（默认 15000，1000–120000）；超时不杀目标",
    },
  },
};

const breakpointItemSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "line"],
  properties: {
    path: { type: "string", maxLength: 4096, description: "工作区内 .js/.cjs/.mjs 脚本路径（不经软链、不越界）" },
    line: { type: "integer", minimum: 1, maximum: 2147483647, description: "1 起始行号；不支持条件表达式" },
  },
};

const startSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    path: { type: "string", maxLength: 4096, description: "直接脚本入口：工作区内 .js/.cjs/.mjs（绝对路径，或相对工作区路径）；与 packageScript 二选一" },
    packageScript: { type: "string", minLength: 1, maxLength: 128, description: "package.json scripts 中的脚本名（只读解析、Object.hasOwn 自有键）；与 path 二选一，必须同时显式给 phase" },
    packageDir: { type: "string", maxLength: 4096, description: "可选 package.json 所在目录（工作区内真实目录，默认工作区根）；packageScript 直接在该目录 spawn 目标，不经 pnpm/sh" },
    phase: { type: "string", enum: ["main", "pre", "post"], description: "packageScript 必填的显式阶段：main=scripts[name]，pre=scripts[pre+name]，post=scripts[post+name]；不自动串联生命周期" },
    args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 4096 }, description: "传给脚本的字面量参数，位于 -- 之后" },
    breakpoints: { type: "array", maxItems: 128, items: breakpointItemSchema, description: "可选初始结构化断点（无条件）：在放行入口前下发给调试 Worker 并等 ack" },
    expectedOutput: { type: "string", maxLength: 4096, description: "可选 js_verify 目标产物路径（工作区内、拒越界/软链）：启动前记录 exists/size/mtime/sha256 基线" },
  },
};

const breakSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "line"],
  properties: {
    path: { type: "string", maxLength: 4096, description: "工作区内 .js/.cjs/.mjs 脚本路径（resolveWorkspaceFile 核验，不经软链）" },
    line: { type: "integer", minimum: 1, maximum: 2147483647, description: "正整数行号（1 起始）；只支持无条件断点，拒绝 condition 参数" },
  },
};

const deleteSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "integer", minimum: 1, maximum: 2147483647, description: "js_break 返回的断点编号" } },
};

const frameSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    frame: { type: "integer", minimum: 0, maximum: 31, default: 0, description: "栈帧序号（0 为当前帧，默认 0，0–31）" },
  },
};

const propertiesSchema = {
  type: "object",
  additionalProperties: false,
  required: ["handle"],
  properties: {
    handle: { type: "string", minLength: 1, maxLength: 64, pattern: "^h[0-9]+$", description: "js_locals / js_print / js_properties 返回的对象句柄（仅当前暂停有效）" },
    maxProperties: { type: "integer", minimum: 1, maximum: 128, default: 64, description: "最多返回的自有属性数（默认 64，1–128）" },
  },
};

const printSchema = {
  type: "object",
  additionalProperties: false,
  required: ["expression"],
  properties: {
    expression: { type: "string", minLength: 1, maxLength: 512, description: "只读封闭文法表达式（长度≤512、深度≤16、节点≤64）；禁 eval/调用/赋值/getter 等" },
    frame: { type: "integer", minimum: 0, maximum: 31, default: 0, description: "栈帧序号（默认 0）" },
  },
};

const sourceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "line"],
  properties: {
    path: { type: "string", maxLength: 4096, description: "工作区内 .js/.cjs/.mjs 脚本路径（从磁盘只读，不触发模块加载）" },
    line: { type: "integer", minimum: 1, maximum: 2147483647, description: "中心行号（1 起始）" },
    context: { type: "integer", minimum: 0, maximum: 50, default: 4, description: "上下各读行数（默认 4，0–50）；单行最多 400 字符" },
  },
};

const empty = { type: "object", additionalProperties: false };

export const JS_TOOL_DEFINITIONS = Object.freeze([
  { name: "js_start", description: "启动受控 JS 调试会话：libdshnode.so --disable-sigusr1 --import bootstrap.mjs -- <脚本> [参数]，独立进程组、环境从零白名单；在入口模块首个可执行行前暂停（stdoutAtPause 是此刻已有输出，ESM 静态依赖可能已执行）。path 与 packageScript 二选一；packageScript 需显式 phase，只接受单个 node <工作区脚本>+字面量参数", inputSchema: startSchema },
  { name: "js_stop", description: "立即结束当前调试会话并按保存的 pgid SIGKILL 整个目标进程组（可绕过 busy，重复调用安全）", inputSchema: empty },
  { name: "js_restart", description: "用同一入口、参数与包目录重启调试会话，在放行前重放结构化断点；重新核验路径、入口与 expectedOutput 基线", inputSchema: empty },
  { name: "js_state", description: "查看会话状态（starting/running/stopped/exited）、固定目标、pgid、退出信息、断点与 RSS（只读，不发会阻塞目标的 CDP）", inputSchema: empty },
  { name: "js_pause", description: "请求 Debugger.pause 暂停正在运行的目标并等待停下（同步忙循环也可被中断）", inputSchema: pauseSchema },
  { name: "js_continue", description: "从暂停处继续运行到下一断点、暂停或退出；超时返回 timedOut 不杀目标", inputSchema: resumeSchema },
  { name: "js_step", description: "单步进入（Debugger.stepInto）并等待下一次暂停或退出；非工作区帧不返回 scopeChain/this", inputSchema: resumeSchema },
  { name: "js_next", description: "单步越过当前行（Debugger.stepOver）并等待下一次暂停或退出", inputSchema: resumeSchema },
  { name: "js_finish", description: "运行到当前函数返回（Debugger.stepOut）并等待下一次暂停或退出", inputSchema: resumeSchema },
  { name: "js_break", description: "在工作区 .js/.cjs/.mjs 脚本指定行设置无条件断点（最多 128 个）；禁止 condition", inputSchema: breakSchema },
  { name: "js_breakpoint_list", description: "列出当前用户结构化断点（不含内部入口首行断点）", inputSchema: empty },
  { name: "js_breakpoint_delete", description: "按断点编号删除用户断点", inputSchema: deleteSchema },
  { name: "js_backtrace", description: "读取当前暂停位置的最多 32 帧调用栈；非工作区帧剥 scopeChain/this", inputSchema: empty },
  { name: "js_locals", description: "只读当前/指定工作区栈帧的局部、闭包、块、catch、script、module 变量（最多 64 个；仅自有数据属性，普通 getter 与 bound getter 均不调用，对象给句柄）；Proxy 残余边界见 boundary 说明", inputSchema: frameSchema },
  { name: "js_properties", description: "按句柄只读对象的下一层自有数据属性（ownProperties，不调用 getter、不下钻原型；句柄仅属当前会话本次暂停且经归属核验）", inputSchema: propertiesSchema },
  { name: "js_print", description: "用封闭文法解释器只读求值表达式（禁 eval/Function/vm、禁调用/new/赋值/await/import/模板/正则/字面量对象数组/三元、禁 process/global/globalThis/require/eval/Function/module 根与 __proto__/prototype/constructor 属性）", inputSchema: printSchema },
  { name: "js_source", description: "从磁盘只读工作区内 .js/.cjs/.mjs 源码（resolveWorkspaceFile 核验、O_NOFOLLOW），不执行模块 loader", inputSchema: sourceSchema },
  { name: "js_output", description: "增量读取并清空目标 stdout/stderr 的 ByteRing 有界缓冲（约 64 KiB/流，溢出丢最旧并报告 dropped 字节）", inputSchema: empty },
  { name: "js_verify", description: "仅在目标自然退出 0 且未被 stop 时，对启动前基线（exists/size/mtime/sha256）核验 expectedOutput：大小、修改时间、SHA-256 全部未变才判旧产物（unchanged），任一变化或新产生视为已变化；在独立短子进程调用 documents/lint.mjs 与 index.mjs 纯函数；图片只提示改用 read_document", inputSchema: empty },
]);

export const JS_TOOLS = Object.freeze(JS_TOOL_DEFINITIONS.map((tool) => tool.name));
export const JS_FORBIDDEN_TOOL_NAMES = Object.freeze([
  "js_eval", "js_exec", "js_call", "js_repl", "js_attach", "js_cdp",
  "js_command", "js_inspect", "js_evaluate", "js_call_function", "js_callfunctionon",
  "js_set_variable", "js_restart_frame", "js_condition", "js_heap_snapshot", "js_profile", "js_send_cdp",
]);
