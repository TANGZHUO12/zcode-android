// CLI 环境（1.6.6）：清单、装、删、更新、跑、接口。电脑上能测的部分都测；真机上跑 glibc 程序的部分在 `npm run` 之外
// （要平板，见 docs/1.6.6 的实测节）。
//
//   node tools/test-cli.mjs
//
// 钉住的规矩：
//   - 清单里的条目完整（名字、版本、sha256、大小、入口），只能装清单里的名字（不能传网址）；listNames 从清单派生
//   - 装：下载 → 核对大小/sha256 → 解包 → 核对入口 → 原子改名 → 注册表写新读回核对
//   - 装：同一时刻只装一个（并发第二次立刻回「正在装」）
//   - 装：下载流式计数（超过清单大小就停）、总超时 / 没数据超时都抛中文原因；失败不留半截包和半个工具
//   - 装：装之前清掉上次留下的 .staging-* / .old-*；更新（旧→新）换程序、家不动；清单更旧时不降级
//   - 跑：只跑 glibc；环境变量只给白名单（不带 NODE_OPTIONS）；超时把整个进程组带走
//   - 启动器给工具的环境也是白名单（电脑上把 ldlaunch.c 编一份，直接问它哪一项留）；cli_run 给的变量都在这份白名单里
//   - 跑之前把这个工具的家目录建回来（设置页「清除登录」会把它删掉）
//   - shell 函数自己设 ZCODE_GUARD_RULES，不靠模型 shell 的环境里碰巧有
//   - 删：目录、注册表条目、它的家一起删，删完核对真的没了（真删，不是藏起来）
//   - 清除登录凭据：只删家，程序留着；没装过的报错
//   - 设置页只有看、删、清凭据（settingsView 里没有安装动作；installable 不含已装的），模型手里只有三个工具、没有删除
//   - 接口：令牌不对拒绝；/cli/list、/cli/remove、/cli/clear-home、/mcp 的 tools/list 和 tools/call
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installShellFunctions } from "../engine/cli-tools.mjs";
import { CATALOG, homeDir, installedTools, readRegistry, toolDir } from "../engine/cli/state.mjs";
import { installTool, listNames, removeTool } from "../engine/cli/install.mjs";
import { runTool, toolEnvironment } from "../engine/cli/run.mjs";
import { CLI_TOOLS, callTool, settingsView } from "../engine/cli/server.mjs";
import { respond } from "../engine/cli/http.mjs";

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 造一个最小 zip（单条目、store 方式，不压缩）。 */
function zipOf(name, content) {
  const fileName = Buffer.from(name, "utf8");
  const body = Buffer.from(content);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(0, 8); // store
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(body.length, 22);
  header.writeUInt16LE(fileName.length, 26);
  header.writeUInt16LE(0, 28);
  const local = Buffer.concat([header, fileName, body]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(0, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  central.writeUInt32LE(0, 42); // 本地头在文件开头
  const directory = Buffer.concat([central, fileName]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

/**
 * 启动器的三段纯逻辑——给工具的环境白名单（keep_for_tool）、拆路径（split_parent）、工具名（plain_name）——在电脑上直接问。
 * 做法是把它编成一个小程序，一条一条地问。它的 main 跑不了（要 /proc/self/exe 在 /data/app 下面），所以把 main 换个名字带着、不调。
 * 要这台机器上的 C 编译器（cc）：编不出来是环境问题，直接报错，不要悄悄跳过——跳过了启动器的白名单就没人验。
 */
function launcherLogic() {
  const native = new URL("../tools/native/", import.meta.url).pathname;
  const source = join(root, "launcher-logic.c");
  const program = join(root, "launcher-logic");
  writeFileSync(source, [
    "/* 由 tools/test-cli.mjs 生成。电脑上验启动器的三段纯逻辑；不跑它的 main。 */",
    "#define main launcher_main",
    '#include "ldlaunch.c"',
    "#undef main",
    "#include <stdio.h>",
    "int main(int argc, char **argv) {",
    "    if (argc != 3) return 64;",
    '    if (strcmp(argv[1], "keep") == 0) return keep_for_tool(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "name") == 0) return plain_name(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "split") == 0) {',
    "        char parent[PATH_MAX], leaf[256];",
    "        if (!split_parent(argv[2], parent, sizeof parent, leaf, sizeof leaf)) { printf(\"ERR\\n\"); return 0; }",
    "        printf(\"%s|%s\\n\", parent, leaf);",
    "        return 0;",
    "    }",
    "    return 65;",
    "}",
    "",
  ].join("\n"));
  const built = spawnSync("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", `-I${native}`, source, "-o", program], { encoding: "utf8" });
  if (built.error) throw new Error(`找不到 C 编译器 cc，编不出启动器的逻辑测试：${built.error.message}`);
  assert.equal(built.status, 0, `编不出启动器的逻辑测试：\n${built.stderr}`);
  assert.equal(built.stderr, "", `编启动器有警告：\n${built.stderr}`);
  const ask = (command, argument) => {
    const result = spawnSync(program, [command, argument], { encoding: "utf8" });
    assert.ok(result.status === 0 || result.status === 1, `问启动器 ${command} ${JSON.stringify(argument)} 没答上来：${result.stderr}`);
    return result;
  };
  return {
    keeps: (entry) => ask("keep", entry).status === 0,
    nameOk: (name) => ask("name", name).status === 0,
    split: (path) => ask("split", path).stdout.trim(),
  };
}

const root = mkdtempSync(join(tmpdir(), "zc-cli-"));
const appDir = join(root, "app");
const cacheDir = join(root, "cache");
const cliRoot = join(appDir, "files", "cli");
const engineDir = new URL("../engine/", import.meta.url).pathname;
const nativeDir = join(root, "native");
mkdirSync(join(appDir, "files"), { recursive: true });
// 跑之前护栏的规则文件要在（引擎启动时写的那一份）；没有它工具不带护栏，run.mjs 不肯跑。
mkdirSync(join(appDir, "files", "run"), { recursive: true });
writeFileSync(join(appDir, "files", "run", "guard-rules.json"), '{"rw":["/"]}');
mkdirSync(nativeDir, { recursive: true });

// 一个本地 http 服务器：提供假安装包（测装的过程，不联网）。
// 每个路径针对一条规矩：正常、更新版、太大、卡住、中途断开、一直有数据但总超时。
const demoBody = Buffer.from("#!/bin/sh\necho demo-ok\n" + "#".repeat(2048) + "\n");
const demoZip = zipOf("demo-1.0/demo", demoBody);
const demoV2Body = Buffer.from("#!/bin/sh\necho demo-v2\n" + "#".repeat(2048) + "\n");
const demoV2Zip = zipOf("demo-2.0/demo", demoV2Body);
const server = createServer((req, res) => {
  if (req.url === "/demo.zip") {
    res.writeHead(200, { "content-type": "application/zip" });
    res.end(demoZip);
    return;
  }
  if (req.url === "/demo-v2.zip") {
    res.writeHead(200, { "content-type": "application/zip" });
    res.end(demoV2Zip);
    return;
  }
  if (req.url === "/huge.zip") {
    // 不报 content-length（分块发），逼出「边下边计字节」那一段检查。
    res.writeHead(200, { "content-type": "application/zip" });
    res.write(demoZip);
    res.end(Buffer.alloc(4096, 1));
    return;
  }
  if (req.url === "/stall.zip") {
    res.writeHead(200, { "content-type": "application/zip" });
    res.write(demoZip.subarray(0, 128));
    // 客户端会在「没有新数据」超时里中止；这里晚点收尾，别让测试进程挂在连接上。
    setTimeout(() => {
      try {
        res.end();
      } catch {
        // 已经断了
      }
    }, 1500);
    return;
  }
  if (req.url === "/broken.zip") {
    res.writeHead(200, { "content-type": "application/zip" });
    res.write(demoZip.subarray(0, 128));
    setTimeout(() => res.destroy(), 30);
    return;
  }
  if (req.url === "/drip.zip") {
    res.writeHead(200, { "content-type": "application/zip" });
    res.write(demoZip.subarray(0, 8));
    const timer = setInterval(() => {
      try {
        res.write(Buffer.from([1]));
      } catch {
        clearInterval(timer);
      }
    }, 40);
    res.on("close", () => clearInterval(timer));
    res.on("error", () => clearInterval(timer));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseDemo = {
  name: "demo",
  kind: "glibc",
  version: "1.0",
  description: "测试用的假工具",
  url: `http://127.0.0.1:${port}/demo.zip`,
  sha256: sha(demoZip),
  bytes: demoZip.length,
  entry: "demo-1.0/demo",
  executable: "bin/demo",
};
CATALOG.push(baseDemo);
// 互斥测试用的第二个工具（同一个包，装到另一个入口）。
CATALOG.push({ ...baseDemo, name: "demo2", executable: "bin/demo2" });
// 已经装好、但清单说它不是 glibc：跑的时候必须拒绝。
CATALOG.push({ ...baseDemo, name: "demoandroid", kind: "android", executable: "bin/demoandroid" });
// 下载测试用的条目：都拿 demo 包当参照，但各自的下载路径不一样。
CATALOG.push({ ...baseDemo, name: "huge", url: `http://127.0.0.1:${port}/huge.zip`, executable: "bin/huge" });
CATALOG.push({ ...baseDemo, name: "stall", url: `http://127.0.0.1:${port}/stall.zip`, executable: "bin/stall" });
CATALOG.push({ ...baseDemo, name: "broken", url: `http://127.0.0.1:${port}/broken.zip`, executable: "bin/broken" });
CATALOG.push({ ...baseDemo, name: "drip", url: `http://127.0.0.1:${port}/drip.zip`, executable: "bin/drip" });
// 校验值对不上的条目。
CATALOG.push({ ...baseDemo, name: "bad", sha256: "0".repeat(64), executable: "bin/bad" });

/** 失败之后：不该留下临时目录、半截包、工具目录、注册表条目。 */
function assertNoLeftovers(name) {
  const staging = readdirSync(cliRoot).filter((entry) => entry.startsWith(".staging-") || entry.startsWith(".old-"));
  assert.deepEqual(staging, [], `不该留下临时目录：${staging.join("、")}`);
  assert.equal(existsSync(toolDir(appDir, name)), false, `${name} 的目录不该留下`);
  assert.equal(readRegistry(appDir)[name], undefined, `${name} 不该进注册表`);
  const archives = existsSync(join(cacheDir, "cli")) ? readdirSync(join(cacheDir, "cli")) : [];
  assert.equal(archives.some((file) => file.startsWith(`${name}-`)), false, `${name} 的半截包不该留下`);
}

try {
  await test("清单：条目完整，名字唯一，sha256 是 64 位十六进制，大小是正数；listNames 从清单派生", () => {
    const names = new Set();
    for (const entry of CATALOG) {
      assert.ok(entry.name && !names.has(entry.name), `名字重复或为空：${entry.name}`);
      names.add(entry.name);
      assert.ok(entry.version, `${entry.name} 没有版本`);
      assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${entry.name} 的 sha256 不对`);
      assert.ok(entry.bytes > 0, `${entry.name} 的大小不对`);
      if (!entry.url.startsWith("http://127.0.0.1:")) assert.ok(entry.url.startsWith("https://"), `${entry.name} 的地址必须是 https`);
      assert.ok(entry.entry && entry.executable, `${entry.name} 缺入口`);
    }
    assert.ok(CATALOG.some((entry) => entry.name === "libtv"), "清单里应当有 libtv");
    assert.deepEqual(listNames(), CATALOG.map((entry) => entry.name), "listNames 应当从 CATALOG 派生");
  });

  await test("装：下载、核对、解包、写注册表；重复装返回 already", async () => {
    const result = await installTool("demo", { appDir, cacheDir });
    assert.equal(result.ok, true);
    assert.equal(result.version, "1.0");
    assert.ok(existsSync(join(toolDir(appDir, "demo"), "bin", "demo")), "程序没落地");
    assert.equal(readFileSync(join(toolDir(appDir, "demo"), "bin", "demo"), "utf8"), demoBody.toString());
    assert.equal(readRegistry(appDir).demo.version, "1.0");
    assert.ok(existsSync(homeDir(appDir, "demo")), "装完应当有家目录");
    const again = await installTool("demo", { appDir, cacheDir });
    assert.equal(again.already, true);
  });

  await test("装：清单里没有的名字拒绝，并说清只能装清单里的", async () => {
    await assert.rejects(() => installTool("nope", { appDir, cacheDir }), /清单里没有/);
    await assert.rejects(() => installTool("https://evil.example/x.zip", { appDir, cacheDir }), /清单里没有/);
  });

  await test("装：校验值对不上就整份回滚，不留半个工具", async () => {
    await assert.rejects(() => installTool("bad", { appDir, cacheDir }), /校验值|大小/);
    assertNoLeftovers("bad");
  });

  await test("装：同一时刻只装一个，并发第二次立刻回「正在装」", async () => {
    const first = installTool("demo2", { appDir, cacheDir }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    const startedAt = Date.now();
    await assert.rejects(() => installTool("demo", { appDir, cacheDir }), /正在装/);
    assert.ok(Date.now() - startedAt < 500, "第二次调用应当立刻返回，不能等第一次装完");
    const outcome = await first;
    assert.equal(outcome.error, undefined, `第一次装不该失败：${outcome.error?.message}`);
    assert.equal(outcome.value.ok, true);
    assert.ok(existsSync(join(toolDir(appDir, "demo2"), "bin", "demo2")), "第二次并发调用不该把第一次搅黄");
    removeTool("demo2", { appDir });
  });

  await test("装：下载超过清单里记的大小就中止，不留半截包和半个工具", async () => {
    await assert.rejects(() => installTool("huge", { appDir, cacheDir }), /比清单里记的大/);
    assertNoLeftovers("huge");
  });

  await test("装：下载中途断开抛中文原因，不留半截包和半个工具", async () => {
    await assert.rejects(() => installTool("broken", { appDir, cacheDir }), /下载失败|下载中断|大小不对/);
    assertNoLeftovers("broken");
  });

  await test("装：30 秒没有新数据（测试里调小）就中止并清理", async () => {
    await assert.rejects(
      () => installTool("stall", { appDir, cacheDir, idleTimeoutMs: 200 }),
      /卡住|超时/,
    );
    assertNoLeftovers("stall");
  });

  await test("装：总超时（测试里调小）就中止并清理", async () => {
    await assert.rejects(
      () => installTool("drip", { appDir, cacheDir, downloadTimeoutMs: 250, idleTimeoutMs: 1_000 }),
      /下载超时/,
    );
    assertNoLeftovers("drip");
  });

  await test("装：装之前清掉上次留下的 .staging-* / .old-*", async () => {
    mkdirSync(join(cliRoot, ".staging-demo-999999", "bin"), { recursive: true });
    writeFileSync(join(cliRoot, ".staging-demo-999999", "bin", "half"), "x");
    mkdirSync(join(cliRoot, ".old-demo", "bin"), { recursive: true });
    writeFileSync(join(cliRoot, ".old-demo", "bin", "old"), "x");
    const result = await installTool("demo", { appDir, cacheDir });
    assert.equal(result.already, true);
    assert.equal(existsSync(join(cliRoot, ".staging-demo-999999")), false, "残留的 staging 没清掉");
    assert.equal(existsSync(join(cliRoot, ".old-demo")), false, "残留的 old 没清掉");
  });

  await test("已装的列表：只列目录和入口都在的；占用算得出来", () => {
    const list = installedTools(appDir);
    const demoOne = list.find((tool) => tool.name === "demo");
    assert.ok(demoOne, "demo 应当在已装列表里");
    assert.ok(demoOne.bytes >= demoBody.length, "占用算错了");
  });

  await test("跑：没装的工具返回 127 并让去装，不崩", async () => {
    const result = await runTool("nope", [], { appDir, engineDir, nativeDir, env: process.env });
    assert.equal(result.code, 127);
    assert.match(result.stderr, /没有装|cli_install/);
  });

  await test("跑：kind 不是 glibc 的条目不跑，说清这一版只支持官方 Linux 版", async () => {
    await installTool("demoandroid", { appDir, cacheDir });
    const result = await runTool("demoandroid", ["--version"], { appDir, engineDir, nativeDir, env: process.env });
    assert.equal(result.code, 127);
    assert.match(result.stderr, /只支持官方 Linux 版/);
    removeTool("demoandroid", { appDir });
  });

  await test("跑：环境变量只给白名单，不带引擎的其它变量（NODE_OPTIONS 等）", () => {
    const env = toolEnvironment({
      appDir,
      engineDir,
      nativeDir,
      name: "demo",
      base: {
        PATH: "/evil/bin",
        HOME: "/evil/home",
        NODE_OPTIONS: "--require /evil.js",
        ZCODE_STATUS_FILE: "/evil/status.json",
        LD_PRELOAD: "/evil/preload.so",
        ZCODE_CLI_PRELOAD: "/evil/guard.so",
        ZCODE_CLI_LAUNCHER: "/evil/launcher.so",
        HTTP_PROXY: "http://proxy:1",
        LANG: "C.UTF-8",
        TMPDIR: "/tmp/x",
        ZC_DNS: "1.1.1.1",
        ZCODE_GUARD_RULES: "/rules.json",
        ZCODE_P26_APP_DIR: appDir,
        ZCODE_ENGINE_DIR: engineDir,
        ZCODE_NATIVE_DIR: nativeDir,
      },
    });
    assert.deepEqual(
      Object.keys(env).sort(),
      [
        "HOME",
        "HTTP_PROXY",
        "LANG",
        "PATH",
        "TMPDIR",
        "ZC_DNS",
        "ZCODE_CLI_GLIBC",
        "ZCODE_CLI_HOME",
        "ZCODE_CLI_TOOLS",
        "ZCODE_ENGINE_DIR",
        "ZCODE_GUARD_RULES",
        "ZCODE_NATIVE_DIR",
        "ZCODE_P26_APP_DIR",
      ].sort(),
      "环境变量白名单不对（多给了或者少给了）",
    );
    assert.equal(env.PATH, "/system/bin:/system/xbin");
    assert.equal(env.HOME, homeDir(appDir, "demo"));
    assert.equal(env.ZCODE_CLI_GLIBC, join(engineDir, "glibc"));
    assert.equal(env.ZCODE_CLI_TOOLS, join(appDir, "files", "cli"));
    assert.equal(env.ZCODE_CLI_HOME, homeDir(appDir, "demo"));
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.ZCODE_STATUS_FILE, undefined);
    // 规则文件的位置按固定地方找，不从环境里继承（引擎自己的环境里没有这个变量）。
    assert.equal(env.ZCODE_GUARD_RULES, join(appDir, "files", "run", "guard-rules.json"));
    const text = JSON.stringify(env);
    assert.equal(text.includes("/evil"), false, "引擎的环境变量透给工具了");
    assert.equal(text.includes("/rules.json"), false, "规则文件的位置跟着环境走了");
    assert.equal("ZCODE_CLI_PRELOAD" in env, false);
    assert.equal("ZCODE_CLI_LAUNCHER" in env, false);
  });

  await test("启动器给工具的环境是白名单：电脑上把 ldlaunch.c 编一份，一条条问它哪一项留、哪一项不带", () => {
    const logic = launcherLogic();
    // 留给工具的：程序找命令、找家、定语言时区要用的；系统程序要用的；代理；垫片发 DNS 用的；启动器和 shell 函数认路用的。
    for (const entry of [
      "PATH=/system/bin", "HOME=/h", "TMPDIR=/t", "PWD=/w", "SHELL=/bin/sh", "USER=u", "LOGNAME=u", "TERM=xterm",
      "LANG=zh_CN.UTF-8", "LC_ALL=C", "LC_NUMERIC=1", "TZ=Asia/Shanghai", "ANDROID_ROOT=/system", "ANDROID_DATA=/data",
      "HTTP_PROXY=http://p:1", "HTTPS_PROXY=http://p:1", "NO_PROXY=localhost", "ALL_PROXY=socks://p:1",
      "http_proxy=http://p:1", "https_proxy=http://p:1", "no_proxy=localhost", "all_proxy=socks://p:1",
      "ZC_DNS=223.5.5.5",
      "ZCODE_P26_APP_DIR=/a", "ZCODE_ENGINE_DIR=/e", "ZCODE_NATIVE_DIR=/n",
      "ZCODE_CLI_GLIBC=/g", "ZCODE_CLI_TOOLS=/c", "ZCODE_CLI_HOME=/h", "ZCODE_GUARD_RULES=/r",
    ]) {
      assert.equal(logic.keeps(entry), true, `${entry} 该留给工具，启动器的白名单里没有它`);
    }
    // 不带的：能改变加载行为的、能改变程序行为的、护栏「只记录不拦」的开关；还有只是前缀碰巧像的、连 = 都没有的。
    // NODE_EXTRA_CA_CERTS 也不带（2026-12-13 真机实测后改）：引擎把它指向 App 的 files/certs/android-ca.pem，那是护栏的秘密目录，
    // 工具的进程读不到，Node 每次启动都打一行「Warning: Ignoring extra certs from …, load failed」。
    for (const entry of [
      "LD_PRELOAD=/evil.so", "LD_LIBRARY_PATH=/evil", "LD_AUDIT=/evil.so", "GLIBC_TUNABLES=glibc.malloc.check=1",
      "GCONV_PATH=/evil", "LOCPATH=/evil", "NLSPATH=/evil/%N", "NODE_OPTIONS=--require /evil.js", "PYTHONPATH=/evil",
      "NODE_EXTRA_CA_CERTS=/c/ca.pem",
      "ZCODE_GUARD_MODE=observe", "ZC_OPEN_REDIRECT=/a|/b", "IFS=x", "NOTHING",
      "PATHLIKE=/x", "HOMEDIR=/x", "TERMINAL=x", "ZC_DNSX=1", "LC_=x", "ZCODE_=x",
    ]) {
      assert.equal(logic.keeps(entry), false, `${entry} 不该带给工具，启动器的白名单里有它`);
    }
    // 工具名：不空、不带斜杠、不是 . 或 ..
    for (const name of ["libtv", "a", "a.b", "a-b_c"]) assert.equal(logic.nameOk(name), true, `工具名 ${name} 该认`);
    for (const name of ["", ".", "..", "a/b", "../x", "/x"]) assert.equal(logic.nameOk(name), false, `工具名 ${name} 不该认`);
    // 拆路径：上一级目录 + 最后一段。末尾多余的斜杠不算；切不开的报 ERR。
    assert.equal(logic.split("/data/data/pkg/files/cli-home/libtv"), "/data/data/pkg/files/cli-home|libtv");
    assert.equal(logic.split("/data/user/0/pkg/files/cli-home/libtv/"), "/data/user/0/pkg/files/cli-home|libtv");
    assert.equal(logic.split("/data/data/pkg/files/cli-home/libtv/../libtv"), "/data/data/pkg/files/cli-home/libtv/..|libtv");
    assert.equal(logic.split("/x"), "/|x");
    for (const path of ["x", "/", ""]) assert.equal(logic.split(path), "ERR", `${JSON.stringify(path)} 该切不开`);
  });

  await test("cli_run 给工具的变量都在启动器的白名单里（两条路一个规矩，不然启动器会把它们丢掉）", () => {
    const logic = launcherLogic();
    const env = toolEnvironment({
      appDir,
      engineDir,
      nativeDir,
      name: "demo",
      base: { ...process.env, LANG: "C.UTF-8", TZ: "Asia/Shanghai", TMPDIR: "/tmp/x", ZC_DNS: "1.1.1.1", HTTPS_PROXY: "http://p:1", no_proxy: "localhost" },
    });
    assert.ok(Object.keys(env).length >= 12, "这一条要测的那几个变量没给全，测不到");
    for (const [key, value] of Object.entries(env)) {
      assert.equal(logic.keeps(`${key}=${value}`), true, `cli_run 给了 ${key}，可启动器的白名单不留它`);
    }
  });

  await test("跑：护栏的规则文件还没写出来就不跑（没有它工具不带护栏）", async () => {
    await installTool("demo", { appDir, cacheDir });
    const rules = join(appDir, "files", "run", "guard-rules.json");
    rmSync(rules);
    try {
      const result = await runTool("demo", [], { appDir, engineDir, nativeDir, env: process.env, timeoutMs: 5_000 });
      assert.equal(result.code, 127);
      assert.match(result.stderr, /规则文件还没写出来/);
      assert.equal(result.timedOut, false);
    } finally {
      writeFileSync(rules, '{"rw":["/"]}');
    }
  });

  await test("shell 函数：不再设置 ZCODE_CLI_PRELOAD / ZCODE_CLI_LAUNCHER", () => {
    const source = readFileSync(new URL("../engine/cli-tools.mjs", import.meta.url), "utf8");
    assert.equal(source.includes("ZCODE_CLI_PRELOAD"), false, "shell 函数里还在设 ZCODE_CLI_PRELOAD");
    assert.equal(source.includes("ZCODE_CLI_LAUNCHER"), false, "shell 函数里还在设 ZCODE_CLI_LAUNCHER");
  });

  await test("shell 函数：自己设 ZCODE_GUARD_RULES，启动器拿得到（模型的 shell 环境里没有这一项也行）", () => {
    const home = join(root, "shell-home"), native = join(root, "shell-native");
    const name = "shelltool";   // 没装过的名字也行：shell 函数只看程序在不在、能不能执行
    mkdirSync(join(toolDir(appDir, name), "bin"), { recursive: true });
    mkdirSync(native, { recursive: true });
    // 假的程序、假的启动器：启动器把它拿到的几个变量原样打出来。
    writeFileSync(join(toolDir(appDir, name), "bin", name), "#!/bin/sh\n");
    writeFileSync(join(native, "libzccli.so"), [
      "#!/bin/sh",
      'echo "ZCODE_GUARD_RULES=$ZCODE_GUARD_RULES"',
      'echo "ZCODE_CLI_HOME=$ZCODE_CLI_HOME"',
      'echo "ZCODE_CLI_TOOLS=$ZCODE_CLI_TOOLS"',
      'echo "ZCODE_CLI_GLIBC=$ZCODE_CLI_GLIBC"',
      'echo "program=$1"',
      "",
    ].join("\n"));
    chmodSync(join(toolDir(appDir, name), "bin", name), 0o755);
    chmodSync(join(native, "libzccli.so"), 0o755);
    installShellFunctions(home);
    // 环境里故意不给 ZCODE_GUARD_RULES：原生护栏关着、或者「整个存储」那一档时，模型的 shell 就是这样。
    // engineDir 这个值结尾带着斜杠（上面按网址取的），真机上没有，拼出来会多一个；去掉再给。
    const ran = spawnSync("/bin/sh", ["-c", `. ${JSON.stringify(join(home, ".zcode", "cli-tools.sh"))}; zc_cli ${name} --version`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir.replace(/\/+$/, ""), ZCODE_NATIVE_DIR: native },
    });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stdout, [
      `ZCODE_GUARD_RULES=${join(appDir, "files", "run", "guard-rules.json")}`,
      `ZCODE_CLI_HOME=${homeDir(appDir, name)}`,
      `ZCODE_CLI_TOOLS=${join(appDir, "files", "cli")}`,
      `ZCODE_CLI_GLIBC=${join(engineDir, "glibc")}`,
      `program=${join(toolDir(appDir, name), "bin", name)}`,
      "",
    ].join("\n"));
  });

  await test("shell 函数：参数原样交给工具，工具名不会被多传一遍（2026-12-13 真机实测：libtv status 变成了 libtv libtv status）", () => {
    const home = join(root, "shell-args-home"), native = join(root, "shell-args-native");
    const name = "libtv";
    mkdirSync(join(toolDir(appDir, name), "bin"), { recursive: true });
    mkdirSync(native, { recursive: true });
    writeFileSync(join(toolDir(appDir, name), "bin", name), "#!/bin/sh\n");
    // 假的启动器：第一个参数是程序本身，其余的是工具该收到的参数——原样打出来。
    writeFileSync(join(native, "libzccli.so"), ["#!/bin/sh", "shift", 'echo "argc=$#"', 'for a in "$@"; do echo "arg=$a"; done', ""].join("\n"));
    chmodSync(join(toolDir(appDir, name), "bin", name), 0o755);
    chmodSync(join(native, "libzccli.so"), 0o755);
    installShellFunctions(home);
    const cases = [
      ["libtv --version", ["--version"]],
      ["libtv status", ["status"]],
      ["libtv download -n node-1 -o .", ["download", "-n", "node-1", "-o", "."]],
      ["zc_cli libtv status --json", ["status", "--json"]],
      ["libtv", []],
    ];
    for (const [line, expected] of cases) {
      const ran = spawnSync("/bin/sh", ["-c", `. ${JSON.stringify(join(home, ".zcode", "cli-tools.sh"))}; ${line}`], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir.replace(/\/+$/, ""), ZCODE_NATIVE_DIR: native },
      });
      assert.equal(ran.status, 0, `${line}：${ran.stderr}`);
      const lines = ran.stdout.split("\n");
      assert.equal(lines[0], `argc=${expected.length}`, `${line}：参数的个数不对（工具名被多传了？）\n${ran.stdout}`);
      assert.deepEqual(lines.filter((part) => part.startsWith("arg=")).map((part) => part.slice(4)), expected, `${line}：工具收到的参数不对\n${ran.stdout}`);
    }
  });

  await test("跑：超时时把工具起的子进程一起杀掉（进程组）", async () => {
    const launcher = join(nativeDir, "libzccli.so");
    const pidFile = join(root, "grandchild.pid");
    writeFileSync(
      launcher,
      // PATH 只给了 /system/bin:/system/xbin（白名单的规矩），测试机上的 sleep 要用绝对路径。
      `#!/bin/sh\n/bin/sleep 300 &\necho $! > ${JSON.stringify(pidFile)}\n/bin/sleep 300\n`,
    );
    chmodSync(launcher, 0o755);
    try {
      const result = await runTool("demo", [], { appDir, engineDir, nativeDir, env: process.env, timeoutMs: 1_000 });
      assert.equal(result.timedOut, true);
      assert.match(result.stderr, /超过 1 秒/);
      assert.equal(/进程组.*还在/.test(result.stderr), false, `进程组没杀干净：${result.stderr}`);
      let grandchild = 0;
      for (let index = 0; index < 40 && !grandchild; index += 1) {
        await sleep(25);
        try {
          const text = readFileSync(pidFile, "utf8").trim();
          if (text) grandchild = Number(text);
        } catch {
          // 还没写出来
        }
      }
      assert.ok(grandchild > 0, "假启动器没把子进程的 pid 写出来");
      let alive = true;
      for (let index = 0; index < 40; index += 1) {
        try {
          process.kill(grandchild, 0);
          await sleep(25);
        } catch {
          alive = false;
          break;
        }
      }
      assert.equal(alive, false, "工具起的子进程还活着");
    } finally {
      rmSync(launcher, { force: true });
    }
  });

  await test("设置页：installable 只列没装的；已装的带 homeBytes", () => {
    writeFileSync(join(homeDir(appDir, "demo"), "credentials.json"), '{"token":"x"}');
    const view = settingsView(appDir);
    assert.ok(Array.isArray(view.installed));
    assert.ok(Array.isArray(view.broken));
    assert.ok(Array.isArray(view.installable));
    const demoOne = view.installed.find((tool) => tool.name === "demo");
    assert.ok(demoOne, "demo 应当在已装列表里");
    assert.ok(demoOne.homeBytes > 0, "家目录占用应当算出来");
    assert.equal(view.installable.some((entry) => entry.name === "demo"), false, "已装的还列在「能装的」下面");
    assert.ok(view.installable.some((entry) => entry.name === "libtv"), "没装的 libtv 应当列在「能装的」下面");
    const keys = Object.keys(view);
    // 「可装的」是给用户看的说明，不是安装动作：没有任何 install / add 这类能触发安装的函数。
    assert.equal(keys.some((key) => ["install", "add", "installTool"].includes(key)), false, "设置页不该有安装入口");
  });

  await test("更新：清单版本更新时重新装，程序换成新的，家目录（凭据）不动", async () => {
    const entry = CATALOG.find((item) => item.name === "demo");
    const saved = { ...entry };
    Object.assign(entry, {
      version: "2.0",
      url: `http://127.0.0.1:${port}/demo-v2.zip`,
      sha256: sha(demoV2Zip),
      bytes: demoV2Zip.length,
      entry: "demo-2.0/demo",
    });
    try {
      const result = await installTool("demo", { appDir, cacheDir });
      assert.equal(result.ok, true);
      assert.equal(result.updated, true);
      assert.equal(result.from, "1.0");
      assert.equal(result.to, "2.0");
      assert.equal(readFileSync(join(toolDir(appDir, "demo"), "bin", "demo"), "utf8"), demoV2Body.toString());
      assert.equal(readRegistry(appDir).demo.version, "2.0");
      assert.equal(readFileSync(join(homeDir(appDir, "demo"), "credentials.json"), "utf8"), '{"token":"x"}', "家目录被动了");
      assert.equal(existsSync(join(cliRoot, ".old-demo")), false, "换完应当删掉 .old-demo");
    } finally {
      Object.assign(entry, saved);
    }
  });

  await test("更新：清单版本比已装的旧时不降级，如实说明", async () => {
    const entry = CATALOG.find((item) => item.name === "demo");
    const saved = { ...entry };
    Object.assign(entry, { version: "0.9", url: `http://127.0.0.1:${port}/demo.zip`, sha256: sha(demoZip), bytes: demoZip.length, entry: "demo-1.0/demo" });
    try {
      const result = await installTool("demo", { appDir, cacheDir });
      assert.equal(result.catalogOlder, true);
      assert.equal(result.version, "2.0");
      assert.equal(result.catalogVersion, "0.9");
      assert.equal(readFileSync(join(toolDir(appDir, "demo"), "bin", "demo"), "utf8"), demoV2Body.toString(), "不该被旧版覆盖");
      assert.equal(readRegistry(appDir).demo.version, "2.0");
    } finally {
      Object.assign(entry, saved);
    }
  });

  await test("清除登录凭据：真删家目录，程序留着；没装过的报错", async () => {
    const context = { appDir, engineDir, nativeDir, cacheDir };
    const home = homeDir(appDir, "demo");
    assert.ok(existsSync(home), "清之前家目录应当在");
    const cleared = await respond("t", {
      method: "POST",
      url: "/cli/clear-home",
      authorization: "Bearer t",
      body: JSON.stringify({ name: "demo" }),
    }, context);
    assert.equal(cleared.body.ok, true);
    assert.equal(cleared.body.name, "demo");
    assert.equal(existsSync(home), false, "家目录还在");
    assert.ok(existsSync(join(toolDir(appDir, "demo"), "bin", "demo")), "程序不该被删");
    assert.equal(readRegistry(appDir).demo.version, "2.0", "注册表不该被清");
    const listed = await respond("t", { method: "GET", url: "/cli/list", authorization: "Bearer t" }, context);
    const demoOne = listed.body.installed.find((tool) => tool.name === "demo");
    assert.equal(demoOne.homeBytes, 0, "清完 homeBytes 应当是 0");
    const missing = await respond("t", {
      method: "POST",
      url: "/cli/clear-home",
      authorization: "Bearer t",
      body: JSON.stringify({ name: "nope" }),
    }, context);
    assert.equal(missing.body.ok, false);
    assert.match(missing.body.error, /没有装/);
    // 名字里带 .. 的不能拿来越出工具目录删东西。
    const evil = await respond("t", {
      method: "POST",
      url: "/cli/clear-home",
      authorization: "Bearer t",
      body: JSON.stringify({ name: "../../.." }),
    }, context);
    assert.equal(evil.body.ok, false);
    assert.match(evil.body.error, /工具名不对/);
    assert.ok(existsSync(appDir), "App 目录不该被越界删掉");
  });

  await test("清除登录之后再跑：家目录被建回来（启动器那一头也会建；命令行那条路靠启动器，这里验的是 cli_run）", async () => {
    const home = homeDir(appDir, "demo");
    assert.equal(existsSync(home), false, "上一条清完，家目录不该在");
    // 假的启动器：HOME 被设成这个工具的家，看看它在不在。
    const launcher = join(nativeDir, "libzccli.so");
    writeFileSync(launcher, '#!/bin/sh\n[ -d "$HOME" ] && echo home-there\n');
    chmodSync(launcher, 0o755);
    try {
      const result = await runTool("demo", [], { appDir, engineDir, nativeDir, env: process.env, timeoutMs: 5_000 });
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.stdout, "home-there\n", "启动器跑的时候家目录还不存在");
      assert.equal(existsSync(home), true, "跑之前没把家目录建回来");
    } finally {
      rmSync(launcher, { force: true });
    }
  });

  await test("删：目录、注册表条目、它的家一起删，删完核对真的没了", () => {
    mkdirSync(homeDir(appDir, "demo"), { recursive: true });
    writeFileSync(join(homeDir(appDir, "demo"), "credentials.json"), '{"token":"x"}');
    const result = removeTool("demo", { appDir });
    assert.equal(result.ok, true);
    assert.equal(existsSync(toolDir(appDir, "demo")), false, "目录还在");
    assert.equal(existsSync(homeDir(appDir, "demo")), false, "它的家还在");
    assert.equal(readRegistry(appDir).demo, undefined, "注册表条目还在");
    assert.equal(installedTools(appDir).some((tool) => tool.name === "demo"), false);
  });

  await test("删：没装过的报错，不假装成功", () => {
    assert.throws(() => removeTool("demo", { appDir }), /没有装/);
  });

  await test("模型手里的工具：三个，没有删除", () => {
    assert.deepEqual(CLI_TOOLS.slice().sort(), ["cli_install", "cli_list", "cli_run"]);
    assert.equal(CLI_TOOLS.some((name) => /remove|delete|uninstall/i.test(name)), false);
  });

  await test("接口：令牌不对一律 401", async () => {
    const context = { appDir, engineDir, nativeDir, cacheDir };
    for (const url of ["/cli/list", "/cli/clear-home", "/mcp"]) {
      const outcome = await respond("good-token", { method: url === "/mcp" ? "POST" : "GET", url, authorization: "Bearer bad", body: "" }, context);
      assert.equal(outcome.status, 401, `${url} 应当拒绝错令牌`);
    }
  });

  await test("接口：/cli/list 给出已装和可装；/cli/remove 真删", async () => {
    const context = { appDir, engineDir, nativeDir, cacheDir };
    await installTool("demo", { appDir, cacheDir });
    const listed = await respond("t", { method: "GET", url: "/cli/list", authorization: "Bearer t" }, context);
    assert.equal(listed.status, 200);
    assert.ok(listed.body.installed.some((tool) => tool.name === "demo"));
    assert.ok(listed.body.installable.some((tool) => tool.name === "libtv"));
    assert.equal(listed.body.installable.some((tool) => tool.name === "demo"), false);
    const removed = await respond("t", { method: "POST", url: "/cli/remove", authorization: "Bearer t", body: '{"name":"demo"}' }, context);
    assert.equal(removed.body.ok, true);
    const after = await respond("t", { method: "GET", url: "/cli/list", authorization: "Bearer t" }, context);
    assert.equal(after.body.installed.some((tool) => tool.name === "demo"), false);
    assert.ok(after.body.installable.some((tool) => tool.name === "demo"), "删掉后应当重新出现在「能装的」里");
  });

  await test("/mcp：tools/list 三个工具；tools/call 的 cli_list 能出结果；没有的工具报错", async () => {
    const context = { appDir, engineDir, nativeDir, cacheDir };
    const list = await respond("t", {
      method: "POST",
      url: "/mcp",
      authorization: "Bearer t",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }, context);
    const names = list.body.result.tools.map((tool) => tool.name);
    assert.deepEqual(names.sort(), ["cli_install", "cli_list", "cli_run"]);
    const called = await respond("t", {
      method: "POST",
      url: "/mcp",
      authorization: "Bearer t",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "cli_list", arguments: {} } }),
    }, context);
    assert.match(called.body.result.content[0].text, /available/);
    const unknown = await respond("t", {
      method: "POST",
      url: "/mcp",
      authorization: "Bearer t",
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "cli_remove", arguments: {} } }),
    }, context);
    assert.equal(unknown.body.error.code, -32602, "cli_remove 不该是模型的工具");
  });

  await test("callTool：cli_install 只认清单里的名字", async () => {
    const context = { appDir, engineDir, nativeDir, cacheDir, log: () => {} };
    const result = await callTool("cli_install", { name: "https://evil.example/x.zip" }, context);
    assert.match(result.content[0].text, /清单里没有/);
    assert.equal(result.isError, true);
  });
} finally {
  server.closeAllConnections?.();
  server.close();
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${failures.length === 0 ? `ok：${passed} 组全部通过` : `${failures.length} 组没过（共 ${passed} 组）`}`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
