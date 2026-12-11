#!/usr/bin/env node
// 给设备上验无线调试用的「假安卓设备」（2026-12-11 加）：在开发机上起一个，一直开着，等设备来配对、连接、执行命令。
// 假设备就是 tools/test-adbw-fake-adbd.mjs 里那一个（对照 AOSP 的 adbd 写的），这里只是把它单独起起来。
//
//   node tools/adbw-fake-device.mjs [--code 123456] [--model FakePhone]
//
// 起好之后打印配对窗口的地址、配对码和调试端口。模拟器里连开发机的回环地址是 10.0.2.2。
// 只监听 127.0.0.1：模拟器经 10.0.2.2 访问得到，局域网里的别的机器访问不到。
// 配对窗口每用一次（不管成败）就关，和真机一样；这个工具会在新的端口上再开一个并打印出来。Ctrl+C 结束。
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at !== -1 && args[at + 1] ? args[at + 1] : fallback;
};
const code = option("--code", "123456");
const model = option("--model", "FakePhone 1");
if (!/^\d{6}$/.test(code)) {
  console.error("配对码要是 6 位数字");
  process.exit(2);
}

// 假设备把收到的每条命令打出来靠这个开关（它在自己模块加载时读），要先设好再加载。
process.env.ADBW_TEST_DEBUG = "1";
const { FakeDevice } = await import("./test-adbw-fake-adbd.mjs");

const device = new FakeDevice({ code, guid: "FAKE-GUID-0001", model });
const debugPort = await device.listenDebug();
console.log("假安卓设备已启动（只监听开发机的 127.0.0.1）。Ctrl+C 结束。");
console.log(`  调试端口：${debugPort}   型号 ${model}   GUID FAKE-GUID-0001`);

let running = true;
const stop = () => {
  running = false;
  device.close();
  console.log("\n假安卓设备已停止。");
  setTimeout(() => process.exit(0), 100);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

while (running) {
  const pairPort = await device.listenPairing();
  console.log(`PAIRING 10.0.2.2:${pairPort} ${code}    ← 在设备或模拟器的「无线调试」设置里填这个（地址 10.0.2.2:${pairPort}，配对码 ${code}）`);
  while (running && !device.pairingClosed) await new Promise((done) => setTimeout(done, 200));
  if (running) await new Promise((done) => setTimeout(done, 500));
}
