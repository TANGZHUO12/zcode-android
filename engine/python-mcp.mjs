#!/usr/bin/env node
// 内置 Python 的工具服务：一个 stdio 的 MCP 服务器，只有一个工具 python_run。
//
//   智能体 → 这里 → 引擎里的桥（python-bridge.mjs）→ App 的 :python 进程（PythonHost）→ zcode_runner.run
//
// 环境变量（登记配置时由 python-bridge.mjs 写进去）：
//   ZCODE_PYTHON_BRIDGE_PORT    桥监听的回环端口
//   ZCODE_PYTHON_BRIDGE_TOKEN   连接桥用的令牌
//
// 协议是 MCP 的 stdio 传输：一行一个 JSON-RPC 2.0 消息。只实现智能体会用到的四个方法。
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

/** 一次调用最多等多久：python_run 的 timeoutMs（上限 300 秒）再加 30 秒余量。 */
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const MARGIN_MS = 30_000;

const TOOL = {
  name: "python_run",
  description:
    "在手机上真的跑一段 Python 3.13 脚本，回标准输出、标准错误和退出码。" +
    "能用的第三方库：numpy、pandas（数据分析）、openpyxl（Excel）、python-dateutil、Pillow（处理图片；不支持 WebP / HEIC / AVIF / TIFF / SVG）、requests（联网）、PyYAML、black（格式化）、isort（整理 import）、pyflakes / pycodestyle / mccabe（检查；flake8 本身没有），" +
    "以及 matplotlib 3.8.4（画图；第一次用先运行 `zc_dep_ensure py-data` 装这个项目的包，约 9 MB、有进度；之后本项目一直能用）。" +
    "matplotlib 只能用 Agg 后端：不要开交互窗口，用 savefig 存 PNG / SVG / PDF 到工作区（.zcode/artifacts/<会话ID>/）；中文要自己用 font_manager.addfont 登记系统字体；内存上限约 1 GB（1048576 KB），图不要太大。" +
    "处理 PDF（合并、拆分、旋转、加密）可以用 pypdf，先 `zc_dep_ensure py-pdf`。" +
    "查 SQLite 用标准库 sqlite3（CSV 导入也用它）；连 MySQL / PostgreSQL / Redis 先 `zc_dep_ensure py-db`（纯 Python 的驱动，约 1 MB；连远程库默认只查、改之前先问用户，密码不写进文件）。要 SQLite 的表结构、成批 SQL、csv / json 输出或跑 `.sql` 脚本，且用户装了 SQLLine（外置）时走 `cli-sqlline`（借外置 JDK 运行，自带 SQLite / MySQL / PostgreSQL 驱动，没有 CSV 导入）。" +
    "改已有的 Word / PPT：先 `zc_dep_ensure py-office`（lxml + python-docx + python-pptx + XlsxWriter，共 7 个 wheel），之后用 docx / pptx 库改，版式保留；lxml 只在原生护栏开着时可用（默认开）。新建 Word / PPT 仍可用 documents 技能里随包的 docx / pptxgenjs。脚本不能起子进程、不能用 ctypes、multiprocessing 能 import 但起不了进程、不能 import java（内置 Python 的审计钩子硬拒子进程；外置 Python 可以用 ctypes 加载 `zc-tool cc python` 编的纯 C 库）；内置 Python 不接外置桥、不会自动调外置工具，外置工具也不会调内置 Python；" +
    "文件只能在 App 自己的目录和 Download 里读写（和别的工具一样）；跨侧交接只走工作区文件（模型 shell 的 $TMPDIR 是 App 缓存、外置工具没权限，不能用于交接）。" +
    "默认 60 秒超时（最多 300 秒），超时或内存超过约 1 GB 会结束 Python 进程、下次调用自动重启。" +
    "asyncio 可以用（1.6.5 修好了：TaskGroup、超时、回环 socket 都行）。" +
    // 内置 / 外置的分工（用户 2026-12-14 定：分工规则要写进模型总能看到的工具说明）。写死的一句，不带开关状态——这个进程读不到清单。
    "这是内置 Python；需要 pip、内置没有的库、子进程时才用外置（见 `cli-python` 技能，用户装了才有）。" +
    "另有几条路（都要用户装了才有）：用户点名 R、给的是 R 脚本或 `.rds` / `.RData` 走 `cli-r`（「R工程」）；MATLAB 风格 `.m` 脚本、点名 MATLAB / Octave、矩阵 / 线性方程 / FFT / 数值积分走 `cli-octave`（「科学计算」，GNU Octave，不是 MATLAB；只算不画，图回到这里用 matplotlib 画）；用户点名 PHP、给的是 `.php` 脚本、`composer.json` 项目或 PHP 网页 / 接口走 `cli-php`（「PHP（外置）」）；用户给的是 `.csproj` / `.sln` 工程、点名 C# / .NET 或 ASP.NET Core 走 `cli-dotnet`（「C#（外置）」）；图片格式 / 批量处理（内置图像工具和 Pillow 做不到的）走 `cli-imagemagick`（「ImageMagick（外置）」，单张常规仍先用内置 `image_convert` / `image_edit`）；要看 SQLite 表结构、成批跑 SQL、要 csv / json 输出或跑 `.sql` 脚本走 `cli-sqlline`（「SQLLine（外置）」，借外置 JDK 运行；平时查一条仍用本工具，CSV 导入仍用本工具）；连远程主机、`scp` / `sftp` 传文件、端口转发或让 git 走 SSH 走 `cli-ssh`（「SSH（外置）」，只能密钥认证、没有交互终端、只能连 IPv4）；要识别图片 / 扫描件里的文字走 `cli-ocr`（「OCR（外置）」，PP-OCRv6 small 本地模型、不联网；它是「Python（外置）」卡片子项，先装并开 Python）；要把 `.tex` 编成中文 PDF 走 `cli-latex`（「LaTeX（外置）」，也是「Python（外置）」卡片子项，先装并开 Python；能力和缺宏包限制以正文为准）。这些随行技能没出现就是没装，如实说、不要主动劝装；脚本 / 构建系统里调外置工具走 `zc-tool run`（见 `cli` 技能）。",
  inputSchema: {
    type: "object",
    properties: {
      code: { type: "string", description: "要跑的代码（和 path 二选一）" },
      path: { type: "string", description: "或者：一个 .py 文件的绝对路径" },
      args: { type: "array", items: { type: "string" }, description: "传给脚本的命令行参数（sys.argv[1:]）" },
      cwd: { type: "string", description: "工作目录（默认是 App 的主目录）" },
      stdin: { type: "string", description: "标准输入的内容" },
      timeoutMs: { type: "number", description: "最多跑多久，默认 60000，上限 300000" },
    },
  },
};

const port = Number(process.env.ZCODE_PYTHON_BRIDGE_PORT || 0);
const token = process.env.ZCODE_PYTHON_BRIDGE_TOKEN || "";
if (!port || !token) {
  process.stderr.write("python-mcp: the bridge is not configured\n");
  process.exit(2);
}

let socket;
let announceWelcome = null;
const waiting = new Map();

function send(message) {
  if (socket && !socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}

function failWaiting(reason) {
  for (const [id, entry] of waiting) {
    clearTimeout(entry.timer);
    waiting.delete(id);
    entry.resolve({ ok: false, error: { code: "python_unreachable", message: reason } });
  }
}

function connect() {
  socket = createConnection({ host: "127.0.0.1", port });
  socket.setEncoding("utf8");
  socket.setNoDelay(true);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the bridge did not answer")), 10_000);
    announceWelcome = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.once("connect", () => send({ kind: "hello", role: "mcp", token }));
    socket.once("close", () => reject(new Error("the bridge closed the connection")));
    socket.once("error", (error) => reject(error));
  });
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line === "") continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.kind === "welcome" && announceWelcome) {
        const announce = announceWelcome;
        announceWelcome = null;
        announce();
      } else if (message.kind === "result" && waiting.has(message.id)) {
        const entry = waiting.get(message.id);
        clearTimeout(entry.timer);
        waiting.delete(message.id);
        entry.resolve({ ok: message.ok === true, ...(message.ok === true ? { result: message.result ?? {} } : { error: message.error ?? { code: "execution_error", message: "unknown error" } }) });
      }
    }
  });
  socket.on("error", () => failWaiting("the bridge is unreachable"));
  socket.on("close", () => failWaiting("the bridge is unreachable"));
  return ready;
}

/** 把一次工具调用交给桥，等 :python 进程的结果。 */
async function call(args) {
  if (!socket || socket.destroyed) await connect();
  const id = randomUUID();
  const wanted = Number(args && args.timeoutMs);
  const base = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const timeoutMs = base + MARGIN_MS;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ ok: false, error: { code: "timeout", message: `python_run 超过 ${Math.round(timeoutMs / 1000)} 秒没有结果`, sideEffect: "uncertain" } });
    }, timeoutMs);
    waiting.set(id, { resolve, timer });
    send({ kind: "cmd", id, tool: "python_run", args });
  });
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

/** 把结果 JSON 写成给模型看的一段文字（和 git、documents 的风格一致）。 */
function describe(result) {
  const lines = [];
  if (result.timedOut) {
    lines.push(`超时：脚本跑了 ${Math.round((result.durationMs || 0) / 1000)} 秒还没结束，Python 进程已经被结束，下次调用会自动重启。`);
    lines.push("要跑更久：把 timeoutMs 调大（最多 300000），或者把任务拆成几段。");
    return lines.join("\n");
  }
  if (result.memoryLimit) {
    return `内存超限：脚本占用了 ${Math.round((result.rssKb || 0) / 1024)} MB（上限 1 GB），Python 进程已经被结束，下次调用会自动重启。分批处理，或者别一次把大数据读进内存。`;
  }
  if (result.stdout) lines.push(`--- 标准输出 ---\n${result.stdout.replace(/\n$/, "")}`);
  if (result.stderr) lines.push(`--- 标准错误 ---\n${result.stderr.replace(/\n$/, "")}`);
  if (result.truncated) lines.push(`（输出太长，截到 ${Math.round((result.stdout || "").length)} 字符；完整内容请写进文件再看）`);
  lines.push(`退出码 ${result.exitCode}，用时 ${result.durationMs} ms`);
  return lines.join("\n");
}

async function onMessage(message) {
  if (message.id === undefined || message.id === null) return; // 通知：不用回
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode-python", version: "1.0.0" },
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: [TOOL] });
    return;
  }
  if (method === "tools/call") {
    const name = params && params.name;
    if (name !== TOOL.name) {
      replyError(id, -32602, `unknown tool: ${name}（只有 ${TOOL.name}）`);
      return;
    }
    let outcome;
    try {
      outcome = await call((params && params.arguments) || {});
    } catch (error) {
      outcome = { ok: false, error: { code: "python_unreachable", message: (error && error.message) || String(error) } };
    }
    if (!outcome.ok) {
      reply(id, { content: [{ type: "text", text: `Python 没能执行：${outcome.error.code} —— ${outcome.error.message}` }], isError: true });
      return;
    }
    reply(id, { content: [{ type: "text", text: describe(outcome.result) }], isError: false });
    return;
  }
  replyError(id, -32601, `method not found: ${method}`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const text = line.trim();
  if (text === "") return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  onMessage(message).catch((error) => {
    process.stderr.write(`python-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
lines.on("close", () => {
  if (waiting.size === 0) process.exit(0);
  setTimeout(() => process.exit(0), 5000).unref();
  const done = setInterval(() => {
    if (waiting.size === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 50);
});
process.stderr.write("python-mcp: ready\n");
