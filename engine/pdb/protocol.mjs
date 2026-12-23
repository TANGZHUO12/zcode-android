export const PDB_SERVER_NAME = "zcode_pdb";
export const PDB_LIMITS = Object.freeze({
  expression: 512,
  stack: 32,
  frameMax: 31,
  output: 65536,
  defaultTimeoutMs: 60_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 120_000,
});

const resumeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    timeoutMs: {
      type: "integer",
      minimum: PDB_LIMITS.minTimeoutMs,
      maximum: PDB_LIMITS.maxTimeoutMs,
      default: PDB_LIMITS.defaultTimeoutMs,
      description: "本次最多等待恢复/停下的毫秒数，默认 60000（1000–120000）；超时不杀目标进程",
    },
  },
};

const startSchema = {
  type: "object",
  additionalProperties: false,
  required: ["runtime", "path"],
  properties: {
    runtime: { type: "string", enum: ["builtin", "external"], description: "必选；builtin=内置 Python（独立调试 worker），external=外置 Python（须已装且开启），不自动切换" },
    path: { type: "string", maxLength: 4096, description: "当前工作区内普通 .py 的绝对真实路径；不含 ..、不经软链" },
    args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 4096 }, description: "传给脚本 sys.argv[1:] 的参数，放在 -- 之后" },
  },
};
const breakSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "line"],
  properties: {
    path: { type: "string", maxLength: 4096, description: "工作区内 .py 的绝对真实路径，不含 ..、不经软链" },
    line: { type: "integer", minimum: 1, maximum: 2147483647, description: "可执行源码的正整数行号（注释/空行不可设）" },
  },
};
const frameSchema = {
  type: "object",
  additionalProperties: false,
  properties: { frame: { type: "integer", minimum: 0, maximum: 31, description: "栈帧序号（0 为当前帧，默认 0）" } },
};
const sourceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "line"],
  properties: {
    path: { type: "string", maxLength: 4096, description: "工作区内 .py 的绝对真实路径" },
    line: { type: "integer", minimum: 1, maximum: 2147483647 },
    context: { type: "integer", minimum: 0, maximum: 50, default: 4, description: "上下各读行数，默认 4（0–50）；单行最多截取 400 字符" },
  },
};
const empty = { type: "object", additionalProperties: false };

export const PDB_TOOL_DEFINITIONS = Object.freeze([
  { name: "pdb_start", description: "建立受控调试会话，返回 state: ready（目标尚未执行）；先设断点，首次 pdb_continue 启动并停在首个可执行行；不 attach、不自动切运行时", inputSchema: startSchema },
  { name: "pdb_stop", description: "结束当前调试会话并回收目标/调试 worker 及进程组（重复调用安全）", inputSchema: empty },
  { name: "pdb_restart", description: "用同一 runtime、脚本和参数重启，重放结构化断点；重新核验运行时与路径", inputSchema: empty },
  { name: "pdb_break", description: "在工作区 Python 文件的可执行行设无条件断点（最多 128 个）；不支持条件表达式", inputSchema: breakSchema },
  { name: "pdb_breakpoint_list", description: "列出当前结构化断点", inputSchema: empty },
  { name: "pdb_breakpoint_delete", description: "按断点编号删除", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "integer", minimum: 1, maximum: 2147483647 } } } },
  { name: "pdb_continue", description: "运行到下一断点、异常暂停或退出（未首次运行时先启动并停首个可执行行）", inputSchema: resumeSchema },
  { name: "pdb_step", description: "单步进入工作区内的 Python 函数（停在库内部行时不展开库内位置）", inputSchema: resumeSchema },
  { name: "pdb_next", description: "单步越过当前行", inputSchema: resumeSchema },
  { name: "pdb_finish", description: "运行到当前函数返回后的调用者位置", inputSchema: resumeSchema },
  { name: "pdb_backtrace", description: "读取当前停住位置的最多 32 帧调用栈", inputSchema: empty },
  { name: "pdb_locals", description: "安全读取当前/指定帧的非 _ 开头局部变量（最多 64 个，受深度与总预算限制）；自定义对象仅给类型和 id，不调用 repr/str", inputSchema: frameSchema },
  { name: "pdb_print", description: "只读变量名、数据字段链和常量下标（整数含负索引/字符串键，不支持切片）；禁止算术、调用、赋值、下划线名称与属性描述器", inputSchema: { ...frameSchema, required: ["expression"], properties: { ...frameSchema.properties, expression: { type: "string", minLength: 1, maxLength: 512 } } } },
  { name: "pdb_source", description: "按 path 和 line 读取工作区源码；context 为上下各读行数（默认 4，单行最多 400 字符）；不执行模块 loader", inputSchema: sourceSchema },
  { name: "pdb_output", description: "增量读取并清空目标 stdout/stderr 有界缓冲（上限约 64 KiB/流，溢出丢弃最旧字节并在 dropped*Bytes/truncated 报告）", inputSchema: empty },
  { name: "pdb_state", description: "查看固定 runtime、目标、运行状态（ready/running/stopped/exiting/exited）、位置、退出信息和断点", inputSchema: empty },
]);

export const PDB_TOOLS = Object.freeze(PDB_TOOL_DEFINITIONS.map((tool) => tool.name));
export const PDB_FORBIDDEN_TOOL_NAMES = Object.freeze([
  "pdb_eval", "pdb_exec", "pdb_command", "pdb_interact", "pdb_attach", "pdb_jump",
  "pdb_condition", "pdb_alias", "pdb_run", "pdb_set", "pdb_display",
]);
