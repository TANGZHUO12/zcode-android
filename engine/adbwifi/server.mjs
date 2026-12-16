// 无线调试的 MCP 服务：六个工具（adbw_devices / connect / shell / push / pull / install）。
// 实现在 tools.mjs，协议在 lib/ 里；怎么交给模型用见 http.mjs 和 register.mjs。
//
// 为什么做成 MCP 服务：对方设备的路径（/data、/sdcard）会经过模型的命令行，被本机的文件护栏
// 当成越界拦下（经验总结第 6 节第 3 条）；工具是结构化参数，不经过命令行护栏，而且能保持一条长连接。
//
// 为什么在引擎进程里跑（1.6.5 改）：私钥在受保护目录里，模型那一侧的进程读不到（护栏），
// 工具必须在引擎进程里执行。这个文件是「处理器」（工具表 + 一条 MCP 消息怎么应答），
// 由 http.mjs 挂到回环地址上给模型的智能体进程调用。
//
// 环境变量：
//   ZCODE_ADBW_HOME       本机身份（私钥）和配对记录的目录，主程序指向 App 私有目录下一个受保护的位置。
//                         读不到就拒绝启动（私钥不能落在临时目录里）。
//   ZCODE_ADBW_KEYVAULT   系统密钥库通道的套接字文件（keyvault.mjs）。有它私钥加密存，没有就明文存（只在电脑上调试时）。
//
// 协议：MCP 的一条消息是一个 JSON-RPC 2.0 对象。只实现 initialize / ping / tools/list / tools/call。
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { toUser } from "../i18n/index.mjs";
import { createRunner, TOOLS } from "./tools.mjs";
import { keyVaultFromEnv } from "./keyvault.mjs";

export { TOOLS };
/** 工具名（登记和测试用）。 */
export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

/**
 * App 里私钥只许加密存：没有密钥库通道就拒绝启动（createRunner 的 plainOk）。
 * 只有电脑上调试才允许明文——没设 ZCODE_ADBW_HOME（测试里目录是显式传的），或者明确说可以（ZCODE_ADBW_ALLOW_PLAIN=1）。
 */
export function plainIdentityAllowed(env = process.env) {
  return env.ZCODE_ADBW_ALLOW_PLAIN === "1" || !(typeof env.ZCODE_ADBW_HOME === "string" && env.ZCODE_ADBW_HOME.trim());
}

/**
 * 建处理器（引擎进程里的 http.mjs 和测试都用它，不用起子进程）。
 * @param {{
 *   home?: string, vault?: object | null, plainOk?: boolean, log?: Function, checkCommand?: Function, refusalText?: Function,
 *   pathRules?: { scope: string, rules: object | null },
 *   checkPermission?: Function, now?: Function, scanOptions?: object,
 * }} options
 */
export function createAdbwServer(options = {}) {
  const runner = createRunner({ plainOk: plainIdentityAllowed(), ...options });
  const callTool = async (name, args) => {
    try {
      const text = await runner.call(name, args ?? {});
      return { text: String(text), isError: false };
    } catch (error) {
      // 命令底线的拒绝文字、没配对设备的提示原样返回（带了给模型看的完整说明），别的错误加上「无法完成」，
      // 但不加堆栈、不回显参数（配对码、私钥都不能出现在结果里）。
      const text = error && error.plain ? String(error.message) : `无法完成：${error && error.message ? error.message : String(error)}`;
      return { text, isError: true };
    }
  };
  return {
    tools: TOOLS,
    home: runner.home,
    callTool,
    // 设置页用的三样（下面 pair / status 的说明）。文案按界面语言取：包在 toUser 里，runner 里共用那段代码的 t() 就知道
    // 这一次是替设置页跑的；上面 callTool 是给模型的，不包，一律中文。
    /** 设置页用：配对一台设备并连一次。出错抛 Error（文字给用户看）。 */
    pair: (input) => toUser(() => runner.pairDevice(input)),
    /** 设置页用：忘掉那台设备。 */
    forget: () => runner.forget(),
    /** 设置页用：配没配、配的哪台、连没连着。 */
    status: () => toUser(() => runner.status()),
    close: () => runner.close(),
  };
}

/** 处理一条 JSON-RPC 消息；返回要写回去的对象（通知返回 undefined）。 */
export async function handleMessage(server, message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
  if (message.id === undefined || message.id === null) return undefined; // 通知：不用回
  const { id, method, params } = message;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "zcode-adbw", version: "1.0.0" },
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: server.tools } };
  if (method === "tools/call") {
    const name = params && params.name;
    if (!server.tools.some((tool) => tool.name === name)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${name}（只有 ${TOOL_NAMES.join(" / ")}）` } };
    }
    const outcome = await server.callTool(name, (params && params.arguments) || {});
    return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: outcome.text }], isError: outcome.isError } };
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
}

/**
 * stdio 入口：只在电脑上调试用（管道里一行一个 JSON-RPC 消息）。
 * **App 里不走这条**——那样服务起在模型那一侧的进程里，读不到钥匙目录（护栏），工具第一步就会失败。
 * 读不到 ZCODE_ADBW_HOME 就拒绝启动（退出码 2，stderr 说明原因）。
 * @param {{ home?: string, log?: (message: string) => void, input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} [options]
 */
export function startStdio({ home, log, input = process.stdin, output = process.stdout } = {}) {
  const writeLog = log || ((message) => process.stderr.write(`adbw-mcp: ${message}\n`));
  let server;
  try {
    server = createAdbwServer({ home, vault: keyVaultFromEnv(), log: writeLog });
  } catch (error) {
    process.stderr.write(`adbw-mcp: ${error.message}\n`);
    process.exitCode = 2;
    return undefined;
  }
  const send = (message) => {
    if (message !== undefined) output.write(`${JSON.stringify(message)}\n`);
  };

  const inFlight = new Set();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    const text = line.trim();
    if (text === "") return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const task = (async () => {
      try {
        send(await handleMessage(server, message));
      } catch (error) {
        writeLog(`处理消息失败：${error && error.message ? error.message : error}`);
        if (message && message.id !== undefined && message.id !== null) {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: `内部错误：${error && error.message ? error.message : error}` } });
        }
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  });
  lines.on("close", () => {
    // 还在跑的工具给它一点时间把结果写出去；最多等 5 秒。
    const deadline = Date.now() + 5000;
    const tick = setInterval(() => {
      if (inFlight.size === 0 || Date.now() > deadline) {
        clearInterval(tick);
        server.close();
        process.exit(0);
      }
    }, 50);
    tick.unref?.();
  });
  writeLog(`ready (${TOOL_NAMES.length} tools)`);
  return server;
}

// 直接运行时才接 stdin/stdout（被测试 import 时什么都不做）。
const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) startStdio();
