#!/usr/bin/env node
// 验证 Go 工具链在开发机上能验的部分（1.5.9）：模型命令里的 go-run / go-test 两个函数，和把 wasm 程序交给 Node 跑的运行器。
//
//   node tools/test-go-tools.mjs
//
// Go 工具链本身是 arm64 的程序，开发机上跑不了（打进包、对齐这些静态检查在 tools/test-command-tools.cjs）。
// 这里钉住的是我们自己写的那几行：
//   1. project-tools.mjs / go-tools.mjs：函数文件和 ~/.bashrc 那一段写对、第二次不改；没带 Go 的包不装 Go 的函数；
//      当前项目的缓存目录按项目根目录算、一个项目一个目录、里面记着项目路径；go 命令把缓存指到当前项目名下；
//      go-run / go-test 调的是对的命令（编成 wasm、交给运行器、参数和退出码原样传递、临时文件用完就删）；
//   2. go-wasi.mjs：退出码必须是程序给的那个（go test 靠它分辨通过和失败）；只打开当前目录和临时目录这两处；
//      这两处有一处在受保护目录里或允许范围之外就拒绝运行；预开目录的选项名、退出码的取法这两处容易写错的地方；
//   3. 打包和接线：引擎包里有这几个文件，main.mjs 会调到。
// 两个 wasm 样例是手写的最小程序（tools/test-fixtures/），不是 Go 编的：一个打印 hi 再以 7 退出，
// 一个数一数打开了几个目录、拿它当退出码。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareGoTools } from "../engine/go-tools.mjs";
import { prepareProjectTools } from "../engine/project-tools.mjs";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const fixtures = join(root, "tools", "test-fixtures");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zcode-go-tools-")));
let passed = 0;
const test = (name, body) => {
  try {
    body();
    passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
};

/** 造一个假的 App 目录：护栏的判定函数按它算「哪里能读写」。返回几个现成的目录。 */
function fakeApp() {
  const app = realpathSync(mkdtempSync(join(scratch, "app-")));
  const workspace = join(app, "files", "home", ".zcode", "workspace", "ws");
  const tmp = join(app, "cache", "tmp");
  const engine = join(app, "files", "engine");
  for (const dir of [workspace, tmp, engine, join(app, "files", "go")]) mkdirSync(dir, { recursive: true });
  return { app, workspace, tmp, engine };
}

function run(args, options) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8", ...options });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

try {
  // ── 1. 按项目分缓存的 go，和 go-run / go-test ────────────────────────────────
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });

  test("没带 Go 的包（环境里没有 GOROOT）不装 Go 的函数；「当前项目的缓存放哪」那个函数和 Go 无关，照装", () => {
    const bare = join(scratch, "bare-home");
    mkdirSync(bare, { recursive: true });
    const result = prepareGoTools({ home: bare, env: {}, log: () => {} });
    assert.equal(result.functions, null);
    assert.equal(result.shipped, false);
    assert.deepEqual(readdirSync(bare), []);
    const project = prepareProjectTools({ home: bare, env: {}, log: () => {} });
    assert.equal(project.functions.bashrcChanged, true);
    assert.match(readFileSync(project.functions.functions, "utf8"), /^zc_project_cache\(\) \{/m);
    assert.equal(prepareProjectTools({ home: bare, env: {}, log: () => {} }).functions.bashrcChanged, false);
  });

  test("函数文件和 ~/.bashrc 那一段写对；第二次不改", () => {
    // 「当前项目的缓存放哪」那个函数文件也装进这个 home（下面的用例要用）。
    prepareProjectTools({ home, env: {}, log: () => {} });
    const first = prepareGoTools({ home, env: { GOROOT: "/go" }, log: () => {} });
    assert.equal(first.shipped, true);
    assert.equal(first.functions.bashrcChanged, true);
    const functions = readFileSync(first.functions.functions, "utf8");
    assert.match(functions, /^go\(\) \{/m);
    assert.match(functions, /^go-run\(\) \{/m);
    assert.match(functions, /^go-test\(\) \{/m);
    // 两个函数都要编成 wasm（这台手机上只能这么运行）；go-test 把测试程序交给运行器；go-run 用完删临时文件。
    assert.equal((functions.match(/GOOS=wasip1 GOARCH=wasm/g) || []).length, 2);
    assert.match(functions, /go test -exec="\$\{ZCODE_NODE_BIN:-node\} \$ZCODE_ENGINE_DIR\/go-wasi\.mjs" "\$@"/);
    assert.match(functions, /rm -f "\$out"/);
    // 名字不能以下划线开头（上游导出快照时会滤掉）。
    assert.doesNotMatch(functions, /\n_[a-z]+\(\)/);
    const bashrc = readFileSync(first.functions.bashrc, "utf8");
    assert.match(bashrc, /# zcode-android-go-tools/);
    assert.match(bashrc, /\. "\$HOME\/\.zcode\/go-tools\.sh"/);
    const second = prepareGoTools({ home, env: { GOROOT: "/go" }, log: () => {} });
    assert.equal(second.functions.bashrcChanged, false);
  });

  // `node` 的替身：把被怎么调用记进日志，退出码由 STUB_EXIT 定。
  const stubNode = join(scratch, "node-stub.sh");
  writeFileSync(stubNode, '#!/bin/sh\necho "node $*" >> "$CALL_LOG"\nexit "${STUB_EXIT:-0}"\n');
  chmodSync(stubNode, 0o755);
  // PATH 上的 `go` 替身：真函数里是 `command go`，要一个真的可执行文件才拦得到。记下环境变量和参数。
  const stubBin = join(scratch, "bin");
  mkdirSync(stubBin, { recursive: true });
  const stubGo = join(stubBin, "go");
  writeFileSync(stubGo, '#!/bin/sh\necho "real-go $* GOOS=$GOOS GOARCH=$GOARCH GOPATH=$GOPATH GOCACHE=$GOCACHE GOFLAGS=[$GOFLAGS]" >> "$CALL_LOG"\nif [ "$1" = build ] && [ "$2" = -o ]; then printf wasm > "$3"; fi\nexit "${GO_EXIT:-0}"\n');
  chmodSync(stubGo, 0o755);

  /** 在 bash 里跑一段脚本。先用真的 go 函数；[withGoStub] 为真时再在后面盖一个只记日志的 go 替身。 */
  function inBash(script, env, withGoStub = true, cwd) {
    const log = join(scratch, `call-${passed}.log`);
    const full = [
      "set -e",
      '. "$HOME/.zcode/project-tools.sh"',
      '. "$HOME/.zcode/go-tools.sh"',
      `export CALL_LOG=${JSON.stringify(log)}`,
      ...(withGoStub ? ['go() { echo "go $1 GOOS=$GOOS GOARCH=$GOARCH ARGS=${*:2}" >> "$CALL_LOG"; if [ "$1" = build ]; then printf wasm > "$3"; fi; return "${GO_EXIT:-0}"; }'] : []),
      script,
    ].join("\n");
    const file = join(scratch, `case-${passed}.sh`);
    writeFileSync(file, full);
    const result = spawnSync("bash", [file], { encoding: "utf8", cwd, env: { PATH: `${stubBin}:${process.env.PATH}`, ...env } });
    return { code: result.status, out: result.stdout, err: result.stderr, log: existsSync(log) ? readFileSync(log, "utf8") : "" };
  }
  const base = { HOME: home, ZCODE_ENGINE_DIR: engineDir, ZCODE_NODE_BIN: stubNode, TMPDIR: scratch };
  /** 清掉上一步留下的调用记录。 */
  function forgetLogs() {
    for (const name of readdirSync(scratch)) if (name.startsWith("call-")) rmSync(join(scratch, name));
  }

  test("当前项目的缓存目录：按项目根目录算名字，一个项目一个目录，里面记着项目路径；同一个项目每次都一样", () => {
    const projects = join(home, ".zcode", "projects");
    const one = inBash('ZCODE_PROJECT_DIR=/p/甲 zc_project_cache', { ...base });
    const again = inBash('ZCODE_PROJECT_DIR=/p/甲 zc_project_cache', { ...base });
    const two = inBash('ZCODE_PROJECT_DIR=/p/乙 zc_project_cache', { ...base });
    assert.equal(one.code, 0, one.err);
    assert.equal(one.out.trim(), `${projects}/${one.out.trim().split("/").pop()}`);
    assert.match(one.out.trim(), new RegExp(`^${projects}/[0-9a-f]{16}$`));
    assert.equal(one.out, again.out);
    assert.notEqual(one.out, two.out);
    assert.equal(readFileSync(`${one.out.trim()}/project`, "utf8"), "/p/甲\n");
    assert.equal(readFileSync(`${two.out.trim()}/project`, "utf8"), "/p/乙\n");
    // 没有项目根目录（用户自己起的 shell）就用当前目录。
    const none = inBash("zc_project_cache", { ...base }, true, scratch);
    assert.equal(readFileSync(`${none.out.trim()}/project`, "utf8"), `${scratch}\n`);
  });

  test("go 命令把缓存指到当前项目名下，保留原来的 GOFLAGS 再加上「依赖保持可写」，参数原样交给 go", () => {
    // 在临时目录里跑：假的 go 会按 -o 的名字写一个文件出来（这条用例的名字是个中文「出」），不给 cwd 的话它就落在仓库根目录里。
    const result = inBash('ZCODE_PROJECT_DIR=/p/甲 GOFLAGS="-mod=mod" go build -o 出 ./...', { ...base }, false, scratch);
    assert.equal(result.code, 0, result.err);
    const line = result.log.trim();
    assert.match(line, /^real-go build -o 出 \.\/\.\.\. GOOS= GOARCH= GOPATH=(.*\/\.zcode\/projects\/[0-9a-f]{16})\/go GOCACHE=\1\/go\/build GOFLAGS=\[-mod=mod -modcacherw\]$/);
    // 缓存目录就是「当前项目」那一桶。
    const dir = line.split(" GOPATH=")[1].split("/go ")[0];
    assert.equal(readFileSync(join(dir, "project"), "utf8"), "/p/甲\n");
    // 换一个项目，缓存跟着换。
    const other = inBash('ZCODE_PROJECT_DIR=/p/乙 GOFLAGS="-mod=mod" go vet ./...', { ...base }, false);
    // 同一个用例里的两次调用记在同一份日志里，取最后一行。
    assert.notEqual(other.log.trim().split("\n").pop().split(" GOPATH=")[1].split("/go ")[0], dir);
    // 原来没有 GOFLAGS 时不留一个多余的空格。
    const bare = inBash("ZCODE_PROJECT_DIR=/p/甲 go version", { ...base, GOFLAGS: "" }, false);
    assert.match(bare.log.trim(), /GOFLAGS=\[-modcacherw\]$/);
  });

  test("go-run / go-test 走的是按项目分缓存的那个 go", () => {
    // 这一步不盖替身：go-run 里的 `go build` 是真函数，它会去调 PATH 上的替身。
    const result = inBash("ZCODE_PROJECT_DIR=/p/甲 go-run .", { ...base, STUB_EXIT: "0" }, false);
    assert.equal(result.code, 0, result.err);
    assert.match(result.log.trim().split("\n")[0], /^real-go build -o .*\.wasm \. GOOS=wasip1 GOARCH=wasm GOPATH=.*\/\.zcode\/projects\/[0-9a-f]{16}\/go /);
  });
  forgetLogs();

  forgetLogs();
  test("go-run：编成 wasm、交给运行器、参数和退出码原样传、临时文件用完就删", () => {
    const result = inBash('go-run . 参数一 参数二', { ...base, STUB_EXIT: "3" });
    assert.equal(result.code, 3, result.err);
    const lines = result.log.trim().split("\n");
    assert.match(lines[0], /^go build GOOS=wasip1 GOARCH=wasm ARGS=-o .*\/go-run-\d+\.wasm \.$/);
    assert.equal(lines[1], `node ${engineDir}/go-wasi.mjs ${lines[0].split(" ARGS=-o ")[1].split(" ")[0]} 参数一 参数二`);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.endsWith(".wasm")), []);
  });

  test("go-run：编译失败就不运行，退出码是编译的", () => {
    const result = inBash('go-run ./bad', { ...base, GO_EXIT: "1" });
    assert.equal(result.code, 1);
    assert.equal(result.log.includes("node "), false);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.endsWith(".wasm")), []);
  });

  test("go-run：不带包名给出用法；不在工具环境里给出提示", () => {
    const usage = inBash("go-run", { ...base });
    assert.equal(usage.code, 2);
    assert.match(usage.err, /用法：go-run <包>/);
    const outside = inBash('ZCODE_ENGINE_DIR= go-run .', { ...base });
    assert.equal(outside.code, 127);
    assert.match(outside.err, /不在这个 App 的工具环境里/);
  });

  test("go-test：参数原样交给 go test，运行器由 -exec 带上，退出码原样传", () => {
    const result = inBash('go-test -v ./...', { ...base, GO_EXIT: "0" });
    assert.equal(result.code, 0, result.err);
    assert.equal(result.log.trim(), `go test GOOS=wasip1 GOARCH=wasm ARGS=-exec=${stubNode} ${engineDir}/go-wasi.mjs -v ./...`);
  });

  // ── 2. 运行器 ──────────────────────────────────────────────────────────────
  const runner = join(engineDir, "go-wasi.mjs");
  const exit7 = join(fixtures, "wasi-exit7.wasm");
  const count = join(fixtures, "wasi-count.wasm");

  test("退出码必须是程序给的那个，输出原样出来", () => {
    const { app, workspace, tmp } = fakeApp();
    const result = run([runner, exit7, "a", "b"], { cwd: workspace, env: { ZCODE_P26_APP_DIR: app, TMPDIR: tmp } });
    assert.equal(result.out, "hi\n");
    assert.equal(result.code, 7);
  });

  test("只打开当前目录和临时目录；两处是同一个目录时只算一个", () => {
    const { app, workspace, tmp } = fakeApp();
    assert.equal(run([runner, count], { cwd: workspace, env: { ZCODE_P26_APP_DIR: app, TMPDIR: tmp } }).code, 2);
    assert.equal(run([runner, count], { cwd: workspace, env: { ZCODE_P26_APP_DIR: app, TMPDIR: workspace } }).code, 1);
  });

  test("护栏已经装在这个进程里时（模型命令和终端里起的 Node 都是这样：NODE_OPTIONS 预载了护栏），运行器照样借得到判定函数", () => {
    // 2026-12-09 小米真机：go-run 报「护栏的判定函数拿不到」——护栏装进进程之后不交出判定函数，借用落空，go-run 一次都跑不起来。
    // 真机上运行器和护栏都在 App 目录里（护栏放行 App 目录里的文件）；这里照做：把它们拷进假的 App 目录，再从那儿启动。
    // 护栏装着的时候它只放行 App 目录里的文件，所以程序文件也得放进工作区（运行器编出来的临时 wasm 本来就在工作区里）。
    const { app, workspace, tmp, engine } = fakeApp();
    for (const file of ["go-wasi.mjs", "guard-rules.cjs", "file-guard.cjs", "hardline.cjs"]) copyFileSync(join(engineDir, file), join(engine, file));
    const program = join(workspace, "exit7.wasm");
    copyFileSync(exit7, program);
    const env = { ZCODE_P26_APP_DIR: app, TMPDIR: tmp, NODE_OPTIONS: `--require ${join(engine, "file-guard.cjs")}` };
    const guardedRunner = join(engine, "go-wasi.mjs");
    const result = run([guardedRunner, program], { cwd: workspace, env });
    assert.match(result.err, /file-guard: installed/);
    assert.equal(result.code, 7, result.err);
    assert.equal(result.out, "hi\n");
    // 判定函数还是那一套：受保护的目录照样不交给 wasm 程序。
    const refused = run([guardedRunner, program], { cwd: engine, env });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /受保护的目录/);
  });

  test("当前目录或临时目录有一处不该交给 wasm 程序，就拒绝运行，并说清是哪一处、为什么", () => {
    const { app, workspace, tmp, engine } = fakeApp();
    const protectedDir = run([runner, count], { cwd: engine, env: { ZCODE_P26_APP_DIR: app, TMPDIR: tmp } });
    assert.equal(protectedDir.code, 1);
    assert.match(protectedDir.err, /当前目录 .*files\/engine .*受保护的目录/);
    const outsideTmp = run([runner, count], { cwd: workspace, env: { ZCODE_P26_APP_DIR: app, TMPDIR: scratch } });
    assert.equal(outsideTmp.code, 1);
    assert.match(outsideTmp.err, /临时目录 .*允许读写的范围之外/);
    const outsideCwd = run([runner, count], { cwd: scratch, env: { ZCODE_P26_APP_DIR: app, TMPDIR: tmp } });
    assert.equal(outsideCwd.code, 1);
    assert.match(outsideCwd.err, /当前目录 .*允许读写的范围之外/);
    // 「整个存储」那一档护栏不限范围，只挡受保护的目录。
    assert.equal(run([runner, count], { cwd: scratch, env: { ZCODE_P26_APP_DIR: app, TMPDIR: scratch, ZCODE_P26_FILE_SCOPE: "storage" } }).code, 1);
  });

  test("不带程序名给出用法；程序文件不存在如实报错", () => {
    const { app, workspace, tmp } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app, TMPDIR: tmp };
    const usage = run([runner], { cwd: workspace, env });
    assert.equal(usage.code, 2);
    assert.match(usage.err, /用法：node go-wasi\.mjs/);
    const missing = run([runner, join(workspace, "没有这个.wasm")], { cwd: workspace, env });
    assert.equal(missing.code, 1);
    assert.match(missing.err, /没跑起来/);
  });

  // ── 3. 容易写错的两处，和打包接线 ──────────────────────────────────────────
  const runnerSource = readFileSync(runner, "utf8");

  test("预开目录的选项名是 preopens；范围写死在运行器里，不从参数取", () => {
    assert.match(runnerSource, /version: "preview1", preopens,/);
    assert.doesNotMatch(runnerSource, /\bpreopenDirectories:|\bpreopen:/);
    assert.equal(runnerSource.includes("process.argv.slice(2)"), true);
    // 参数里只有「程序 和传给它的参数」，没有能让调用方加目录的地方。
    assert.doesNotMatch(runnerSource, /--preopen|--dir|ZCODE_WASI_/);
  });

  test("退出码取 wasi.start() 的返回值，并且开了 returnOnExit", () => {
    assert.match(runnerSource, /returnOnExit: true/);
    assert.match(runnerSource, /const code = wasi\.start\(instance\)/);
    assert.match(runnerSource, /process\.exit\(typeof code === "number" \? code : 0\)/);
  });

  test("引擎包里有这三个文件，main.mjs 会调到，打包脚本会带上", () => {
    for (const file of ["project-tools.mjs", "go-tools.mjs", "go-wasi.mjs", "allowlist.mjs"]) {
      assert.ok(existsSync(join(engineDir, file)), `${file} 不在 engine/ 里`);
    }
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /await import\("\.\/go-tools\.mjs"\)/);
    assert.match(main, /await import\("\.\/project-tools\.mjs"\)/);
    // 「当前项目的缓存放哪」要先装（go 的函数文件要 source 到它）；顺序上它在 go 之前。
    assert.ok(main.indexOf('import("./project-tools.mjs")') < main.indexOf('import("./go-tools.mjs")'), "project-tools 要在 go-tools 之前准备");
    assert.match(main, /prepareGoTools\(\{ home, log \}\)/);
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    for (const file of ["project-tools.mjs", "go-tools.mjs", "go-wasi.mjs", "allowlist.mjs", "guard-rules.cjs"]) {
      assert.ok(build.includes(`cp(join(engineDir, "${file}")`), `build-engine.mjs 没有把 ${file} 打进引擎包`);
    }
    assert.match(build, /await packGo\(\)/);
    // 运行器借的是护栏的判定函数，它自己不在护栏里写规则。
    assert.match(runnerSource, /borrowRuleFunction/);
    assert.match(runnerSource, /rules\.isProtected\(/);
    // 终端里也要知道「当前是哪个项目」，不然用户在终端里敲 go，缓存落不到项目名下。
    assert.match(readFileSync(join(engineDir, "terminal-gateway.mjs"), "utf8"), /ZCODE_PROJECT_DIR: directory/);
  });

  test("Go 工具链的产物和记录的校验值一致（tools/fetch-go-toolchain.py --check）", () => {
    const result = spawnSync("python3", ["-I", join(root, "tools", "fetch-go-toolchain.py"), "--check"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^ok：Go 工具链的 7 个产物/);
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
