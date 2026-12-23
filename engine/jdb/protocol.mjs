import { MAIN_CLASS_PATTERN } from "../debug-runtime.mjs";

export const JDB_SERVER_NAME = "zcode_jdb";
export const JDB_LIMITS = Object.freeze({
  expression: 512,
  stack: 32,
  threads: 128,
  locals: 64,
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
      minimum: JDB_LIMITS.minTimeoutMs,
      maximum: JDB_LIMITS.maxTimeoutMs,
      default: JDB_LIMITS.defaultTimeoutMs,
      description: "本次最多等待恢复/停下的毫秒数，默认 60000（1000–120000）；超时不杀目标 JVM",
    },
  },
};

const startSchema = {
  type: "object",
  additionalProperties: false,
  required: ["runtime", "mainClass", "classPath"],
  properties: {
    runtime: { type: "string", enum: ["project", "external"], description: "必选；project=项目 JDK 17（class≤61），external=外置 JDK 21（class≤65），不会自动切换" },
    mainClass: { type: "string", maxLength: 256, pattern: MAIN_CLASS_PATTERN, description: "主类的 Java 二进制类名（如 demo.Main）；主类 .class 必须在目录型 classpath 项下唯一存在，不能只放在 jar 里" },
    classPath: { type: "array", minItems: 1, maxItems: 128, items: { type: "string", maxLength: 4096, description: "工作区或当前项目允许依赖根内的绝对真实路径（目录或 .jar）；不含 ..、不经软链" }, description: "类目录及允许的依赖 jar 路径列表" },
    args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 4096 }, description: "传给 main(String[]) 的参数，位于 mainClass 之后；不能改 JVM 参数" },
  },
};
const breakSchema = {
  type: "object",
  additionalProperties: false,
  required: ["className", "line"],
  properties: {
    className: { type: "string", maxLength: 256, pattern: MAIN_CLASS_PATTERN, description: "Java 二进制类名（内嵌类用 $）" },
    line: { type: "integer", minimum: 1, maximum: 2147483647 },
  },
};
const empty = { type: "object", additionalProperties: false };

export const JDB_TOOL_DEFINITIONS = Object.freeze([
  { name: "jdb_start", description: "以反向 JDWP 启动自有目标 JVM，返回 ready（入口前挂起，不自动停在 main）；先 jdb_break 再 jdb_continue；不 attach、目标不监听端口", inputSchema: startSchema },
  { name: "jdb_stop", description: "结束调试并回收 helper、目标 JVM 及各自进程组（重复调用安全）", inputSchema: empty },
  { name: "jdb_restart", description: "以同一 runtime、主类、classpath 和参数重启并重放断点；重新核验运行时、软链与 class 版本", inputSchema: empty },
  { name: "jdb_break", description: "按 Java 类名和正行号设无条件断点（最多 128 个）；类未加载时记为 pending 待类准备断点", inputSchema: breakSchema },
  { name: "jdb_breakpoint_list", description: "列出当前断点及 pending 待类准备状态", inputSchema: empty },
  { name: "jdb_breakpoint_delete", description: "按断点编号删除（含待类准备断点的 ClassPrepareRequest）", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "integer", minimum: 1, maximum: 2147483647 } } } },
  { name: "jdb_continue", description: "运行到下一断点或目标退出；未加载类断点在类准备阶段失效时作为 breakpointWarnings 报告、不中断会话", inputSchema: resumeSchema },
  { name: "jdb_step", description: "单步进入（需处于 stopped 状态，StepRequest 触发即清）", inputSchema: resumeSchema },
  { name: "jdb_next", description: "单步越过（需处于 stopped 状态）", inputSchema: resumeSchema },
  { name: "jdb_finish", description: "运行到当前方法返回后的调用者位置（需处于 stopped 状态）", inputSchema: resumeSchema },
  { name: "jdb_backtrace", description: "只读本次停住线程的最多 32 帧调用栈（按区间取帧，不整栈拉取）；不能切线程", inputSchema: empty },
  { name: "jdb_locals", description: "安全读取本次停住线程第 0 帧的非 _ 开头局部变量（最多 64 个，受深度与总预算限制）；需 -g 编译；不调用目标方法", inputSchema: empty },
  { name: "jdb_print", description: "只支持局部变量、this.字段链和 [非负整数] 数组下标（每段最多一个下标）；禁止方法调用、赋值、算术、arr.length 和目标 toString；固定读第 0 帧", inputSchema: { type: "object", additionalProperties: false, required: ["expression"], properties: { expression: { type: "string", minLength: 1, maxLength: 512 } } } },
  { name: "jdb_threads", description: "只读列出目标 JVM 线程（最多 128 个）及状态/挂起情况；不能用来切换 locals/backtrace 的线程", inputSchema: empty },
  { name: "jdb_output", description: "增量读取并清空目标 JVM stdout/stderr 有界缓冲（每流约 64 KiB，溢出计入 dropped*Bytes/truncated）", inputSchema: empty },
  { name: "jdb_state", description: "查看固定 runtime、主类、状态、位置与断点（含 classMajor）", inputSchema: empty },
]);

export const JDB_TOOLS = Object.freeze(JDB_TOOL_DEFINITIONS.map((tool) => tool.name));
export const JDB_FORBIDDEN_TOOL_NAMES = Object.freeze([
  "jdb_attach", "jdb_connect", "jdb_eval", "jdb_invoke", "jdb_command", "jdb_set",
  "jdb_redefine", "jdb_read", "jdb_run", "jdb_monitor", "jdb_interrupt", "jdb_pop",
]);
