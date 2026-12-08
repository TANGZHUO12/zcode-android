#!/usr/bin/env node
// 运行 Go 编出来的 wasm 程序（GOOS=wasip1）。模型命令里的 go-run / go-test 函数（go-tools.mjs）会带上它。
//
// 为什么要有它：手机上不能直接执行 go 编出来的程序——安卓不让 App 执行自己数据目录里的文件（和 C 工程「编出来的程序」
// 是共享库、由启动器加载是同一个原因，见 tools/native/run.c）。想在本机看到程序运行、跑测试，就把程序编成 wasm，
// 交给 App 自带的 Node 用 WASI 跑（Node 24 自带，不用另外带运行时）。给电脑或服务器用的程序照常 go build 交叉编译。
//
//   node go-wasi.mjs 程序.wasm [参数…]
//
// 护栏（红线）：wasm 程序读写文件是 Node 在自己进程里替它做的，**不经过 Node 的文件接口**，所以引擎护栏
// （file-guard.cjs 包的那一层）看不到它。能管住它的只有「预先打开哪些目录」：WASI 里没打开的目录，程序根本碰不到。
// 所以这里做两件事：① 只打开当前目录和临时目录这两处；② 打开之前先用护栏的同一个判定函数确认这两处是模型本来就能读写的
// （不是受保护的目录、不在允许范围之外），不是就拒绝运行。预开的范围写死在这里，调用方改不了。
//
// 几条实测出来的规矩（2026-12-08，小米测试机，Node 24.22；见 docs/泛办公与Go-可行性与实测.md 3.4）：
//   - 预开目录的选项名是 preopens（写成 preopen / preopenDirectories 都不报错、只是不生效）；键必须是绝对路径，Go 按它找；
//   - 必须 returnOnExit: true，并用 wasi.start() 的返回值去退出：默认写法下程序以非 0 退出时进程的退出码会变成 0，
//     go test 会把失败报成通过；
//   - 引擎开着 --jitless 的手机上没有 WebAssembly，这里如实报错；
//   - WASI（preview1）里没有网络：wasm 程序连不了网，要联网的程序得交叉编译到别的平台去跑。
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { borrowRuleFunction } = require("./guard-rules.cjs");

/** 给 wasm 程序的环境：只留它用得着的几项。 */
const ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "USER"];

/**
 * [dir] 能不能交给 wasm 程序读写：按引擎护栏的规则判，用的是和模型命令、原生护栏同一个判定函数。
 * 返回 { ok, real, reason }。
 */
function openable(dir, create, env) {
  if (!create) return { ok: false, reason: "护栏的判定函数拿不到，不知道该放行哪些目录" };
  const scope = env.ZCODE_P26_FILE_SCOPE || "downloads";
  const rules = create({ scope, appDir: env.ZCODE_P26_APP_DIR, env });
  const real = rules.realPath(dir);
  // 「整个存储」那一档护栏不限范围（判定函数不给 classify），只挡受保护的目录。
  const inside = scope === "storage" || rules.classify(real) === "rw";
  if (rules.isProtected(real)) return { ok: false, real, reason: "它是受保护的目录" };
  if (!inside) return { ok: false, real, reason: "它在允许读写的范围之外" };
  return { ok: true, real };
}

async function main() {
  const [program, ...args] = process.argv.slice(2);
  const fail = (message, code = 1) => {
    process.stderr.write(`go-wasi：${message}\n`);
    process.exit(code);
  };
  if (!program) fail("用法：node go-wasi.mjs 程序.wasm [参数…]", 2);
  if (typeof WebAssembly === "undefined") fail("这台手机上的引擎开着兼容模式（--jitless），没有 WebAssembly，运行不了 wasm 程序。交叉编译到别的平台去跑，或者只做编译和静态检查。");

  const env = process.env;
  const create = borrowRuleFunction(fileURLToPath(new URL(".", import.meta.url)), env);
  const cwd = fs.realpathSync(process.cwd());
  const tmp = fs.realpathSync(env.TMPDIR || os.tmpdir());
  // 顺序有意义：Go 找不到 PWD 时拿第一个预开目录当当前目录，所以当前目录必须排在前面。
  const places = [["当前目录", cwd]];
  if (tmp !== cwd) places.push(["临时目录", tmp]);
  const preopens = {};
  for (const [name, dir] of places) {
    const verdict = openable(dir, create, env);
    if (!verdict.ok) fail(`不运行：要把${name} ${dir} 交给 wasm 程序读写，但${verdict.reason}。回到工作区里再试。`);
    preopens[verdict.real] = verdict.real;
  }
  const childEnv = { PWD: cwd, TMPDIR: tmp };
  for (const key of ENV_KEYS) if (env[key] !== undefined) childEnv[key] = env[key];

  const { WASI } = await import("node:wasi");
  const wasi = new WASI({ version: "preview1", preopens, env: childEnv, args: [program, ...args], returnOnExit: true });
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(program), wasi.getImportObject());
  const code = wasi.start(instance);
  // 退出码必须是程序给的那个：go test 靠它分辨通过和失败。
  process.exit(typeof code === "number" ? code : 0);
}

main().catch((error) => {
  process.stderr.write(`go-wasi：没跑起来：${error && error.message ? error.message : error}\n`);
  process.exit(1);
});
