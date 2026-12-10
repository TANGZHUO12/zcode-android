#!/usr/bin/env node
// 不经过模型，直接给 App 的 :python 进程发一段 Python（1.6.4；做法照 browser-bridge-call.mjs）。
//
//   ZCODE_DEVICE=emu-portrait tools/python-bridge-call.mjs '<参数 JSON>'
//   例：ZCODE_DEVICE=emu-portrait tools/python-bridge-call.mjs '{"code":"print(1+1)"}'
//       ZCODE_DEVICE=emu-portrait tools/python-bridge-call.mjs '{"path":"/…/脚本.py","cwd":"/…/工作区"}'
//
// 以「MCP 进程」的身份连上引擎里的 Python 桥（engine/python-bridge.mjs），发一条 python_run，把结果打印出来。
//
// 什么时候用：验证 Python 那一层的护栏——要跑的代码是「故意越界」的探针，不该让模型来发；
// 而且正式包读不到桥的端口和令牌，只能在调试包上这么发。
// 要知道的：
//   - 先 source tools/env.sh（要 node）。
//   - 桥的端口和令牌从设备的 files/home/.zcode/python-bridge.json 读，所以 App 得是可调试的。
//   - 指令等桥的欢迎消息到了再发。
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const PACKAGE = "com.tangzhuo.zcode.android";
const [argsJson, timeoutArg] = process.argv.slice(2);
if (!argsJson) {
  process.stderr.write("用法：tools/python-bridge-call.mjs '<参数 JSON>' [最多等多少秒]\n");
  process.exit(2);
}
const args = JSON.parse(argsJson);
const device = join(resolve(import.meta.dirname), "device.sh");

/** 对设备执行一句 adb（经过 device.sh，由 ZCODE_DEVICE 选设备）。 */
function adb(...parameters) {
  const result = spawnSync("bash", [device, ...parameters], { encoding: "utf8" });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "").trim() || `adb ${parameters.join(" ")} 失败`);
  return result.stdout;
}

let port;
let token;
let local;
try {
  const bridge = JSON.parse(adb("shell", `run-as ${PACKAGE} cat files/home/.zcode/python-bridge.json`).replace(/\r/g, ""));
  port = bridge.port;
  token = bridge.token;
  if (!port || !token) throw new Error("引擎还没起来，或者这个构建没有内置 Python");
  local = Number(adb("forward", "tcp:0", `tcp:${port}`).trim());
  if (!local) throw new Error("adb forward 没有拿到端口");
} catch (error) {
  process.stderr.write(`准备失败：${error.message}\n`);
  process.exit(1);
}

const limitSeconds = Number(timeoutArg || 330);
const socket = createConnection({ host: "127.0.0.1", port: local });
socket.setEncoding("utf8");
const id = randomUUID();
const began = Date.now();
let buffer = "";
let sent = false;
let answered = false;

function finish(lines, code = 0) {
  if (answered) return;
  answered = true;
  for (const line of [].concat(lines)) console.log(line);
  socket.destroy();
  try {
    adb("forward", "--remove", `tcp:${local}`);
  } catch {
    // 收尾失败不影响结果。
  }
  process.exit(code);
}

setTimeout(() => finish([`python_run：${limitSeconds} 秒没有回音`], 1), limitSeconds * 1000);
socket.on("connect", () => socket.write(`${JSON.stringify({ kind: "hello", role: "mcp", token })}\n`));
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
    if (message.kind === "welcome") {
      if (!sent) {
        sent = true;
        socket.write(`${JSON.stringify({ kind: "cmd", id, tool: "python_run", args })}\n`);
      }
      continue;
    }
    if (message.kind !== "result" || message.id !== id) continue;
    const ms = Date.now() - began;
    if (!message.ok) return finish([`python_run 失败（${ms} ms）：${JSON.stringify(message.error)}`], 1);
    const result = message.result || {};
    const out = [];
    if (result.timedOut) out.push("（超时：进程被结束）");
    if (result.memoryLimit) out.push("（内存超限：进程被结束）");
    if (result.stdout) out.push(`--- 标准输出 ---\n${result.stdout.replace(/\n$/, "")}`);
    if (result.stderr) out.push(`--- 标准错误 ---\n${result.stderr.replace(/\n$/, "")}`);
    out.push(`退出码 ${result.exitCode}，用时 ${ms} ms`);
    return finish(out, result.exitCode === 0 ? 0 : 1);
  }
});
socket.on("error", (error) => finish([`连不上桥：${error.message}`], 1));
socket.on("close", () => finish([sent ? "桥断开了连接，没有回音" : "桥没接受这次连接（多半是 App 的界面进程还没连上桥）"], 1));
