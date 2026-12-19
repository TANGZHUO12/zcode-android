#!/usr/bin/env node
// 不经过模型，直接试内置浏览器的工具（2026-12-07 做 browser_screenshot 时写的）。
//
//   ZCODE_DEVICE=emu-portrait tools/browser-bridge-call.mjs <工具名> '<参数 JSON>' [存图的前缀]
//   例：ZCODE_DEVICE=emu-portrait tools/browser-bridge-call.mjs browser_screenshot '{}' /tmp/zcode-android/shot
//
// 以「MCP 进程」的身份连上引擎里的桥（engine/browser-bridge.mjs），发一条命令，把结果打印出来；
// 结果里随带的图（browser_screenshot 的 images）存成 <前缀>-0.jpg、<前缀>-1.jpg……
//
// 什么时候用：测 App 在后台时的截图——界面里发不了消息，只能这样发。
// 要知道的：
//   - 先 source tools/env.sh（要 node）。
//   - 桥的端口和令牌从设备的 files/run/private/engine-status.json 读，所以 App 得是可调试的（调试包、诊断包）；
//     正式包读不了，那边只能让模型自己调。
//   - App 要停在「项目列表」页，浏览器面板才展开得了（停在「新建任务」页时 browser_open 会回「还没打开过页面」）。
//   - 指令等桥的欢迎消息到了再发：抢在握手之前发会被当成非法连接丢掉。

import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";

const PACKAGE = "com.tangzhuo.zcode.android";
const [tool, argsJson, prefix] = process.argv.slice(2);
if (!tool) {
  process.stderr.write("用法：tools/browser-bridge-call.mjs <工具名> '<参数 JSON>' [存图的前缀]\n");
  process.exit(2);
}
const args = JSON.parse(argsJson || "{}");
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
  const status = JSON.parse(adb("shell", `run-as ${PACKAGE} cat files/run/private/engine-status.json`).replace(/\r/g, ""));
  port = status.browserBridge?.port;
  token = status.browserBridge?.token;
  if (!port || !token) throw new Error("引擎还没起来，或者这个构建没有内置浏览器");
  // 桥在设备自己的回环地址上：转一个本机端口过去（tcp:0 让 adb 挑一个空着的）。
  local = Number(adb("forward", "tcp:0", `tcp:${port}`).trim());
  if (!local) throw new Error("adb forward 没有拿到端口");
} catch (error) {
  process.stderr.write(`准备失败：${error.message}\n`);
  process.exit(1);
}

const socket = createConnection({ host: "127.0.0.1", port: local });
socket.setEncoding("utf8");
const id = randomUUID();
const began = Date.now();
let buffer = "";
let sent = false;
let answered = false;

function finish(lines) {
  if (answered) return;
  answered = true;
  for (const line of [].concat(lines)) console.log(line);
  socket.destroy();
  runCatching(() => adb("forward", "--remove", `tcp:${local}`));
  process.exit(0);
}

function runCatching(action) {
  try {
    action();
  } catch {
    // 收尾失败不影响结果。
  }
}

setTimeout(() => finish(`${tool}：70 秒没有回音（桥给它的上限，browser_screenshot 是 60 秒）`), 70_000);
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
        socket.write(`${JSON.stringify({ kind: "cmd", id, tool, args })}\n`);
      }
      continue;
    }
    if (message.kind !== "result" || message.id !== id) continue;
    const ms = Date.now() - began;
    if (!message.ok) return finish([`${tool} 失败（${ms} ms）：${JSON.stringify(message.error)}`]);
    const { images, ...rest } = message.result;
    const out = [`${tool} 成功（${ms} ms）：${JSON.stringify(rest)}`];
    (images || []).forEach((image, index) => {
      const file = `${prefix || "browser-shot"}-${index}.jpg`;
      writeFileSync(file, Buffer.from(image.data, "base64"));
      out.push(`  图 ${index + 1}/${images.length}：${file}（${image.mime}，质量 ${image.quality}，约 ${Math.round((image.data.length * 3) / 4)} 字节）`);
    });
    return finish(out);
  }
});
socket.on("error", (error) => finish(`连不上桥：${error.message}`));
socket.on("close", () => finish(sent ? "桥断开了连接，没有回音" : "桥没接受这次连接（多半是 App 的界面进程还没连上桥：等引擎就绪、App 在前台再来）"));
