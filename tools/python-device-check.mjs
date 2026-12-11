#!/usr/bin/env node
// 在设备上跑一份 Python 自检脚本（走 Python 桥直接发给 App，不经过模型）。1.6.5 加。
//
//   ZCODE_DEVICE=emu-16k node tools/python-device-check.mjs guard
//   ZCODE_DEVICE=xiaomi ZCODE_SERIAL_XIAOMI=<地址> node tools/python-device-check.mjs python
//
//   guard   护栏穿透体检：tools/python-guard-audit.py——在封存之后的真环境里把能想到的绕法逐条试
//   python  全量功能自检：tools/python-selfcheck/*.py 按文件名顺序拼起来——标准库、随包的包、项目级包组各真调一遍
//
// 要诊断包（正式包读不到桥的端口和令牌）；先 source tools/env.sh。设备由 ZCODE_DEVICE 定（见 tools/device.sh）。
// 第二个参数是最多等多少秒（默认 300）。脚本的退出码原样带回来：全过是 0，有一条不过就是 1。
// 自检脚本是分几份写的（公共框架 00 一份、每个功能区各一份）：每份都能在电脑上单独验，见 docs/03。
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const [which, timeoutArg] = process.argv.slice(2);
const here = import.meta.dirname;
let code;
if (which === "guard") {
  code = readFileSync(join(here, "python-guard-audit.py"), "utf8");
} else if (which === "python") {
  const folder = join(here, "python-selfcheck");
  code = readdirSync(folder).filter((name) => name.endsWith(".py")).sort().map((name) => readFileSync(join(folder, name), "utf8")).join("\n\n");
} else {
  process.stderr.write("用法：node tools/python-device-check.mjs <guard|python> [最多等多少秒]\n");
  process.exit(2);
}
const args = JSON.stringify({ code, timeoutMs: 240000 });
const result = spawnSync(process.execPath, [join(here, "python-bridge-call.mjs"), args, timeoutArg || "300"], { stdio: "inherit" });
process.exit(result.status === null ? 1 : result.status);
