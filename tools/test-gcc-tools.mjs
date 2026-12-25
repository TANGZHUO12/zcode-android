#!/usr/bin/env node
// 验证 GCC 集成里能在开发机上验的部分（1.6.0）：模型命令里的 gcc / g++ / zc-run 函数，安装器的接线，
// 以及打好的产物和记录对得上（tools/pack-gcc-toolchain.py --check）。
//
//   node tools/test-gcc-tools.mjs
//
// GCC 本身是 arm64 的安卓程序，开发机上跑不了。这里钉住的是我们自己写的那几行：
//   1. gcc-tools.mjs：函数文件和 ~/.bashrc 那一段写对、第二次不改；没带 GCC 的包也写函数（执行时明说没装）；
//      gcc / g++ 带的是探针 §7.2 那 5 个参数（用假的 gcc / g++ 记录参数，路径从 files/run/gcc-home 读）；
//      ZCODE_GCC_FLAGS 导出同样 5 个参数（Makefile 用）；zc-run 把安装库目录加进 LD_LIBRARY_PATH；
//   2. 打包和接线：引擎包里有 gcc-tools.mjs、main.mjs 会调到；GccToolchain.kt 被 EngineInstaller 调用、
//      12 个程序的链接表齐全；安装库目录和数据包的产物和 gcc-version.txt / SOURCES.txt 对得上；
//   3. tools/pack-gcc-toolchain.py --check：ELF 对齐、无 Termux 路径、数据包无链接、crt 未 strip。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { checkGccVersionMinArgs, installShellFunctions, prepareGccTools, RSP_SCANNER_FILENAME } from "../engine/gcc-tools.mjs";
import { builtinGccFlags } from "../engine/cli/builtin-tools.mjs";

const require = createRequire(import.meta.url);

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const jni = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a");
const assets = join(root, "android", "app", "src", "main", "assets", "gcc");
const scratch = mkdtempSync(join(tmpdir(), "zcode-gcc-tools-"));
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
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 一个假的 App 目录：files/bin 里放假的 gcc / g++（及真机 linkTools 同摆法的 node 入口），files/gcc/<版本>/lib/gcc/... 放一个空的数据目录。 */
function fakeApp({ withGcc = true, withData = true, withNode = true } = {}) {
  const app = join(scratch, `app-${passed}-${Math.random().toString(16).slice(2)}`);
  const files = join(app, "files");
  const bin = join(files, "bin");
  const gccRoot = join(files, "gcc", "0123456789abcdef");
  const native = join(app, "lib");
  for (const dir of [bin, join(files, "home"), join(files, "run"), native]) mkdirSync(dir, { recursive: true });
  if (withData) mkdirSync(join(gccRoot, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
  if (withGcc) {
    for (const name of ["gcc", "g++"]) {
      const file = join(bin, name);
      writeFileSync(file, `#!/bin/sh\nprintf "PROG=${name}\\n"\nfor a in "$@"; do printf "ARG=%s\\n" "$a"; done\n`);
      chmodSync(file, 0o755);
    }
  }
  if (withNode) symlinkSync(process.execPath, join(bin, "node"));
  if (withData) writeFileSync(join(files, "run", "gcc-home"), gccRoot + "\n");
  const home = join(files, "home");
  // 真机上 ~/.zcode/gcc-tools.sh 是引擎启动时写进 files/home 的；这里照做，让脚本 source 得到。
  installShellFunctions(home);
  return { app, files, bin, gccRoot, native, home };
}

/** 在 bash 里跑一段脚本：先 source gcc-tools.sh。PATH 上先放假的 zc-run，后面接系统的。 */
const zcRunStub = join(scratch, "zc-run");
writeFileSync(zcRunStub, '#!/bin/sh\nprintf "zcr=%s\\n" "${LD_LIBRARY_PATH-}"\n');
chmodSync(zcRunStub, 0o755);
const stubBin = join(scratch, "stub-bin");
mkdirSync(stubBin, { recursive: true });
writeFileSync(join(stubBin, "zc-run"), readFileSync(zcRunStub));
chmodSync(join(stubBin, "zc-run"), 0o755);

function inBash(script, env, home) {
  const file = join(scratch, `case-${passed}-${Math.random().toString(16).slice(2)}.sh`);
  writeFileSync(file, ["set -e", '. "$HOME/.zcode/gcc-tools.sh"', script].join("\n"));
  const result = spawnSync("bash", [file], {
    encoding: "utf8",
    env: { PATH: `${stubBin}:${process.env.PATH}`, HOME: home, ...env },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const shellQuoteAlways = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** 照上游 shell-init-snapshot.ts 生成只含函数/选项/别名/PATH 的快照：source ~/.bashrc → declare -F 过滤 → base64 eval。 */
function makeUpstreamSnapshot(home, env, label) {
  const snapshot = join(scratch, `snapshot-${label}-${Math.random().toString(16).slice(2)}.sh`);
  const pathValue = "/usr/bin:/bin:/usr/sbin:/sbin";
  const script = `
SNAPSHOT_FILE=${shellQuoteAlways(snapshot)}
source "$HOME/.bashrc" < /dev/null

echo "# Snapshot file" >| "$SNAPSHOT_FILE"
echo "# Unset all aliases to avoid conflicts with functions" >> "$SNAPSHOT_FILE"
echo "unalias -a 2>/dev/null || true" >> "$SNAPSHOT_FILE"
echo "# Functions" >> "$SNAPSHOT_FILE"
declare -f > /dev/null 2>&1
declare -F | cut -d' ' -f3 | grep -vE '^_[^_]' | while read func; do
  encoded_func=$(declare -f "$func" | base64 )
  echo "eval \\"\\$(echo '$encoded_func' | base64 -d)\\" > /dev/null 2>&1" >> "$SNAPSHOT_FILE"
done
echo "# Shell Options" >> "$SNAPSHOT_FILE"
shopt -p | head -n 1000 >> "$SNAPSHOT_FILE"
set -o | grep "on" | awk '{print "set -o " $1}' | head -n 1000 >> "$SNAPSHOT_FILE"
echo "shopt -s expand_aliases" >> "$SNAPSHOT_FILE"
echo "# Aliases" >> "$SNAPSHOT_FILE"
alias | sed 's/^alias //g' | sed 's/^/alias -- /' | head -n 1000 >> "$SNAPSHOT_FILE"
cat >> "$SNAPSHOT_FILE" << 'PATH_END_ZCODE_SHELL_INIT_SNAPSHOT'
export PATH=${pathValue}
PATH_END_ZCODE_SHELL_INIT_SNAPSHOT
`;
  const created = spawnSync("bash", ["-c", "-l", script], {
    encoding: "utf8",
    env: { PATH: pathValue, HOME: home, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(created.status, 0, `生成上游快照失败：${created.stderr}`);
  return snapshot;
}

/**
 * 从环境干净的全新 Node 进程起 bash：只 source 只含函数的快照，不预先 source 工具文件。
 * stdin 用 ignore，和上游 node-execution-adapter-process.ts 的模型命令一致（避免 bash 因管道 stdin 读本地 rc）。
 */
function modelShellProbe(snapshot, env, script) {
  const childEnv = { ...env, TEST_SNAPSHOT: snapshot, TEST_SCRIPT: script };
  const runner = `
const { spawnSync } = require("node:child_process");
const env = { ...process.env };
const snapshot = env.TEST_SNAPSHOT;
const script = env.TEST_SCRIPT;
delete env.TEST_SNAPSHOT;
delete env.TEST_SCRIPT;
const result = spawnSync("bash", ["-c", ". " + JSON.stringify(snapshot) + " 2>/dev/null || true\\n" + script], {
  encoding: "utf8",
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
process.stdout.write(JSON.stringify({ code: result.status, out: result.stdout || "", err: result.stderr || "" }));
`;
  const result = spawnSync(process.execPath, ["-e", runner], { encoding: "utf8", env: childEnv });
  assert.equal(result.status, 0, `全新 Node 探针失败：${result.stderr}`);
  assert.equal(JSON.parse(result.stdout).code, 0, `模型 shell 命令失败：${JSON.parse(result.stdout).err}`);
  return JSON.parse(result.stdout);
}

function keyValues(result) {
  return Object.fromEntries(
    result.out.split("\n").filter(Boolean).map((line) => {
      const at = line.indexOf("=");
      return at > 0 ? [line.slice(0, at), line.slice(at + 1)] : [line, ""];
    }),
  );
}

function expectedGccFlags(app, root) {
  return `-B${join(app, "files")}/bin/ -B${root}/lib/gcc/aarch64-linux-android/16/ --sysroot=${root}/sysroot`
    + ` -isystem ${root}/aarch64-linux-android/include/c++/16`
    + ` -isystem ${root}/aarch64-linux-android/include/c++/16/aarch64-linux-android`
    + ` -mandroid-version-min=29`;
}

function argsOf(result) {
  return result.out.split("\n").filter((line) => line.startsWith("ARG=")).map((line) => line.slice(4));
}

/** 用仓库自带的 libiberty expandargv + Android extra-options 驱动模型（gcc-driver-model.py）算真实展开后的 API 计划。 */
function driverPlans(argvs, deviceSdk = "34") {
  const modelScript = join(root, "tools", "test-fixtures", "gcc-driver-model.py");
  const py = [
    "import functools, importlib.util, json, sys",
    'spec = importlib.util.spec_from_file_location("gm", sys.argv[1])',
    "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "m.load_binary_facts = functools.lru_cache(maxsize=2)(m.load_binary_facts)",
    "out = []",
    "for a in json.loads(sys.argv[2]):",
    "    try:",
    "        p = m.compute_plan(a, device_sdk=sys.argv[3])",
    '        out.append({"ok": bool(p.get("ok")), "apiMin": p.get("apiMin"), "count": p.get("apiMinOptionCount"), "minSdkDefs": p.get("minSdkMacroDefCount"), "error": p.get("error")})',
    "    except Exception as e:",
    '        out.append({"ok": False, "apiMin": None, "count": None, "minSdkDefs": None, "error": type(e).__name__ + ": " + str(e)})',
    "print(json.dumps(out))",
  ].join("\n");
  const r = spawnSync("python3", ["-I", "-c", py, modelScript, JSON.stringify(argvs), String(deviceSdk)], { encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, `驱动模型执行失败：${r.stderr}`);
  return JSON.parse(r.stdout);
}

const countApi = (args) => args.filter((a) => a.startsWith("-mandroid-version-min=")).length;

try {
  // ── 1. 函数文件 ────────────────────────────────────────────────────────────
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });

  test("没带 GCC 的包也写函数（执行时明说没装），第二次不改", () => {
    const first = prepareGccTools({ home, env: {}, log: () => {} });
    assert.equal(first.shipped, false);
    assert.ok(first.functions, "函数文件要照写：安装包里没带 GCC 时，执行 gcc 要给出提示");
    assert.equal(first.functions.bashrcChanged, true);
    const functions = readFileSync(first.functions.functions, "utf8");
    assert.match(functions, /^gcc\(\) \{/m);
    assert.match(functions, /^g\+\+\(\) \{/m);
    assert.match(functions, /^zc-run\(\) \{/m);
    // 名字不能以下划线开头：上游导出快照时会滤掉那种名字。
    assert.doesNotMatch(functions, /\n_[a-z]+\(\)/);
    const bashrc = readFileSync(first.functions.bashrc, "utf8");
    assert.match(bashrc, /# zcode-android-gcc-tools/);
    assert.match(bashrc, /\. "\$HOME\/\.zcode\/gcc-tools\.sh"/);
    const second = prepareGccTools({ home, env: {}, log: () => {} });
    assert.equal(second.functions.bashrcChanged, false);
    assert.equal(readFileSync(second.functions.functions, "utf8"), functions);
  });

  test("gcc / g++ 带的是探针 §7.2 那 5 个路径参数 + 默认 API29，用户参数原样接在后面；路径从 files/run/gcc-home 读", () => {
    const { app, files, gccRoot, home: appHome } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app };
    for (const [name, program] of [["gcc", "gcc"], ["g++", "g++"]]) {
      const result = inBash(`${name} -O2 hello.c -o 出`, env, appHome);
      assert.equal(result.code, 0, result.err);
      assert.equal(result.out.split("\n")[0], `PROG=${program}`);
      assert.deepEqual(argsOf(result), [
        `-B${files}/bin/`,
        `-B${gccRoot}/lib/gcc/aarch64-linux-android/16/`,
        `--sysroot=${gccRoot}/sysroot`,
        "-isystem", `${gccRoot}/aarch64-linux-android/include/c++/16`,
        "-isystem", `${gccRoot}/aarch64-linux-android/include/c++/16/aarch64-linux-android`,
        "-mandroid-version-min=29",
        "-O2", "hello.c", "-o", "出",
      ], `${name} 的 5 个路径参数、默认 API 参数或用户参数不对`);
    }
    // 没有 ZCODE_P26_APP_DIR 时用 $HOME/.. 找 files（用户自己起的 shell 也是这样）。
    const fallback = inBash("gcc --version", {}, appHome);
    assert.equal(fallback.code, 0, fallback.err);
    assert.equal(argsOf(fallback)[0], `-B${files}/bin/`);
  });

  test("显式 -mandroid-version-min 策略：默认 29 只在未显式给出时加一次；显式更高 API 与 @rsp 原样透传给驱动", () => {
    const { app, home: appHome } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app };
    const countApi = (args) => args.filter((a) => a.startsWith("-mandroid-version-min=")).length;

    for (const prog of ["gcc", "g++"]) {
      const explicitHigh = inBash(`${prog} -mandroid-version-min=34 -c x.cpp`, env, appHome);
      assert.equal(explicitHigh.code, 0, explicitHigh.err);
      assert.deepEqual(argsOf(explicitHigh).filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=34"]);

      const rsp = join(app, `api flags-${prog}.rsp`);
      writeFileSync(rsp, '"-mandroid-version-min=35" -O2\n');
      const viaRsp = inBash(`${prog} @'${rsp}' -c x.c`, env, appHome);
      assert.equal(viaRsp.code, 0, viaRsp.err);
      assert.equal(countApi(argsOf(viaRsp)), 0, "响应文件里已显式给值时函数不再补 29（参数表里只剩 @rsp 本身）");

      const invalid = inBash(`${prog} -mandroid-version-min=9 -c x.c`, env, appHome);
      assert.equal(invalid.code, 0, invalid.err);
      assert.deepEqual(argsOf(invalid).filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=9"],
        "非法显式值不由包装器吞掉或改成 29，交给驱动报 invalid platform version");
    }
  });

  test("嵌套 @rsp 与 libiberty 引号/反斜杠：显式更高 API 只保留用户值，驱动展开后恰好一个值", () => {
    const { app, home: appHome } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app };
    const dir = join(app, "rsp 目录");
    mkdirSync(dir, { recursive: true });

    // 1) outer.rsp -> inner.rsp（路径带空格、外层双引号 @、内层单引号显式 34）
    const inner = join(dir, "inner flags.rsp");
    writeFileSync(inner, "'-mandroid-version-min=34' -O2\n");
    const outer = join(dir, "outer flags.rsp");
    writeFileSync(outer, `@"${inner}" -Wall\n`);

    const runs = [];
    for (const prog of ["gcc", "g++"]) {
      const r = inBash(`${prog} @'${outer}' -c x.c`, env, appHome);
      assert.equal(r.code, 0, r.err);
      const argv = argsOf(r);
      assert.equal(countApi(argv), 0, `${prog} 不得再补 29：${JSON.stringify(argv)}`);
      assert.ok(argv.includes(`@${outer}`));
      runs.push(argv);
    }

    // 2) 反斜杠转义数字 3\5 -> 35；相邻单双引号拼接 "-mandroid-version-min=" '36' -> 36；单引号包裹嵌套 @路径
    const innerEsc = join(dir, "esc.rsp");
    writeFileSync(innerEsc, "-mandroid-version-min=3\\5 -O2\n");
    const outerEsc = join(dir, "outer-esc.rsp");
    writeFileSync(outerEsc, `@${innerEsc.split(" ").join("\\ ")}\n`);
    const rEsc = inBash(`gcc @"${outerEsc}" -c x.c`, env, appHome);
    assert.equal(rEsc.code, 0, rEsc.err);
    assert.equal(countApi(argsOf(rEsc)), 0);

    const innerCat = join(dir, "cat.rsp");
    writeFileSync(innerCat, "\"-mandroid-version-min=\"'36'\n");
    const outerCat = join(dir, "outer-cat.rsp");
    writeFileSync(outerCat, `'@${innerCat}'\n`);
    const rCat = inBash(`g++ '@${outerCat}' -c x.cpp`, env, appHome);
    assert.equal(rCat.code, 0, rCat.err);
    assert.equal(countApi(argsOf(rCat)), 0);

    // 3) 嵌套 @ 本身没有显式值、但同一外层文件后段有显式 37：扫完嵌套后必须继续扫外层剩余 token。
    const innerPlain = join(dir, "inner-plain.rsp");
    writeFileSync(innerPlain, "-O2 -DNAME=1\n");
    const outerTail = join(dir, "outer-tail.rsp");
    writeFileSync(outerTail, `@"${innerPlain}" -mandroid-version-min=37\n`);
    const rTail = inBash(`gcc @'${outerTail}' -c x.c`, env, appHome);
    assert.equal(rTail.code, 0, rTail.err);
    assert.equal(countApi(argsOf(rTail)), 0);
    runs.push(argsOf(rEsc), argsOf(rCat), argsOf(rTail));

    // 4) 无显式值的普通 @rsp：函数照常补一次 29，展开后只有 29。
    const plainRsp = join(dir, "plain.rsp");
    writeFileSync(plainRsp, '-O2 -DSTR="a b" src.c\n');
    const rPlain = inBash(`gcc @'${plainRsp}' -c src.c`, env, appHome);
    assert.equal(rPlain.code, 0, rPlain.err);
    const plainArgs = argsOf(rPlain);
    assert.deepEqual(plainArgs.filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=29"]);
    runs.push(plainArgs);

    const plans = driverPlans(runs, "34");
    assert.deepEqual(plans.slice(0, 2).map((p) => [p.ok, p.apiMin, p.count, p.minSdkDefs]), [
      [true, "34", 1, 1], [true, "34", 1, 1],
    ], `嵌套 34 计划不对：${JSON.stringify(plans)}`);
    assert.equal(plans[2].apiMin, "35", JSON.stringify(plans[2]));
    assert.equal(plans[2].count, 1);
    assert.equal(plans[3].apiMin, "36", JSON.stringify(plans[3]));
    assert.equal(plans[3].count, 1);
    assert.equal(plans[4].apiMin, "37", JSON.stringify(plans[4]));
    assert.equal(plans[4].count, 1);
    assert.equal(plans[5].apiMin, "29");
    assert.equal(plans[5].count, 1);

    // 5) 精度反例：引号内 token 以 -O2 开头而非 -mandroid-version-min= 开头，不能因子串匹配误判为用户显式 API。
    const tricky = join(dir, "tricky.rsp");
    writeFileSync(tricky, '"-O2 -mandroid-version-min=34"\n');
    assert.equal(checkGccVersionMinArgs([`@${tricky}`]).status, "absent");
    const rTricky = inBash(`gcc @'${tricky}' -c x.c`, env, appHome);
    assert.equal(rTricky.code, 0, rTricky.err);
    assert.deepEqual(argsOf(rTricky).filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=29"]);

    // 6) 相对路径嵌套 @ 按当前工作目录解析（与 libiberty expandargv 一致）。
    const sub = join(dir, "cwd");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "inner.rsp"), "-mandroid-version-min=33\n");
    writeFileSync(join(sub, "outer.rsp"), "@inner.rsp -O2\n");
    const rRel = inBash(`cd '${sub}' && gcc @outer.rsp -c x.c`, env, appHome);
    assert.equal(rRel.code, 0, rRel.err);
    assert.equal(countApi(argsOf(rRel)), 0, "CWD 相对嵌套 @inner.rsp 里的显式 33 必须被识别");
  });

  test("rsp 循环、缺失/不可读、超深度与解析器故障 fail-closed；菱形重复包含不误判循环", () => {
    const { app, bin, home: appHome } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app };
    const dir = join(app, "edge");
    mkdirSync(dir, { recursive: true });
    const inner34 = join(dir, "inner34.rsp");
    writeFileSync(inner34, "-mandroid-version-min=34\n");
    const outer34 = join(dir, "outer34.rsp");
    writeFileSync(outer34, `@${inner34}\n`);
    const plainNoApi = join(dir, "plain-no-api.rsp");
    writeFileSync(plainNoApi, "-O2\n");

    // 自环（绝对路径）与互相环（经符号链接别名回指）都在百毫秒级返回且不补 29。
    const selfRsp = join(dir, "self.rsp");
    writeFileSync(selfRsp, `@${selfRsp} -O2\n`);
    const aRsp = join(dir, "a.rsp");
    const bRsp = join(dir, "b.rsp");
    const aliasA = join(dir, "alias-a.rsp");
    writeFileSync(aRsp, `@${bRsp}\n`);
    writeFileSync(bRsp, `@${aliasA}\n`);
    symlinkSync(aRsp, aliasA);

    const t0 = Date.now();
    const selfRes = inBash(`gcc @'${selfRsp}' -c x.c`, env, appHome);
    const cycRes = inBash(`g++ @'${aRsp}' -c x.cpp`, env, appHome);
    assert.ok(Date.now() - t0 < 10000, "循环检测必须立即终止，不得卡住");
    assert.equal(selfRes.code, 0, selfRes.err);
    assert.equal(cycRes.code, 0, cycRes.err);
    assert.equal(countApi(argsOf(selfRes)), 0, "自环必须失败关闭不补 29");
    assert.equal(countApi(argsOf(cycRes)), 0, "符号链接别名互环必须失败关闭不补 29");
    assert.equal(checkGccVersionMinArgs([`@${aRsp}`]).status, "unknown");
    assert.equal(checkGccVersionMinArgs([`@${aRsp}`]).reason, "cycle");

    // 菱形重复包含（outer 引用两次 common，common 无版本参数）不是循环：正常确认 absent 并补 29。
    const common = join(dir, "common.rsp");
    writeFileSync(common, "-O2 -Wall\n");
    const diamond = join(dir, "diamond.rsp");
    writeFileSync(diamond, `@${common} @${common}\n`);
    assert.deepEqual(checkGccVersionMinArgs([`@${diamond}`]), { status: "absent", reason: null });
    const dia = inBash(`gcc @'${diamond}' -c x.c`, env, appHome);
    assert.deepEqual(argsOf(dia).filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=29"]);
    assert.deepEqual(driverPlans([argsOf(dia)], "34").map((p) => [p.ok, p.apiMin, p.count]), [[true, "29", 1]]);

    // 缺失文件（argv 直接 @、嵌套 @、目录冒充 rsp）：全部不补 29；驱动模型遇到缺失 rsp 失败，不会静默按 29 编出产物。
    const missOuter = join(dir, "miss-outer.rsp");
    writeFileSync(missOuter, `-O2 @${join(dir, "no-such-inner.rsp")}\n`);
    const missingDir = join(dir, "not-a-file");
    mkdirSync(missingDir);
    const m1 = inBash(`gcc @${join(dir, "no-such.rsp")} -c x.c`, env, appHome);
    const m2 = inBash(`gcc @'${missOuter}' -c x.c`, env, appHome);
    const m3 = inBash(`gcc @'${missingDir}' -c x.c`, env, appHome);
    for (const m of [m1, m2, m3]) {
      assert.equal(m.code, 0, m.err);
      assert.equal(countApi(argsOf(m)), 0, `不可展开输入不得补 29：${m.out}`);
    }
    const mPlans = driverPlans([argsOf(m1), argsOf(m2), argsOf(m3)], "34");
    for (const p of mPlans) assert.equal(p.ok, false, "缺失 rsp 在驱动端应当直接报错，fail-closed 后不会以默认 29 编成");

    // 递归深度与 C wrapper 同上限（顶层 depth 0，最深文件 depth 4）：
    // depth 4 文件里的显式 34 能直接识别；更深（depth 5 才出现值）处 stop 展开属于未知，失败关闭不补 29，驱动仍只展开用户自己的 34。
    const chain = (count, leafContent) => {
      const paths = [];
      for (let i = 0; i < count; i++) {
        const p = join(dir, `depth-${count}-${i}.rsp`);
        paths.push(p);
      }
      for (let i = 0; i < count - 1; i++) writeFileSync(paths[i], `@${paths[i + 1]}\n`);
      writeFileSync(paths[count - 1], leafContent);
      return paths[0];
    };
    const atDepth4 = chain(5, "-mandroid-version-min=34\n");
    assert.deepEqual(checkGccVersionMinArgs([`@${atDepth4}`]).status, "found");
    const rD4 = inBash(`gcc @'${atDepth4}' -c x.c`, env, appHome);
    assert.equal(countApi(argsOf(rD4)), 0);

    const atDepth5 = chain(6, "-mandroid-version-min=34\n");
    const resD5 = checkGccVersionMinArgs([`@${atDepth5}`]);
    assert.deepEqual(resD5, { status: "unknown", reason: "depth" });
    const rD5 = inBash(`g++ @'${atDepth5}' -c x.cpp`, env, appHome);
    assert.equal(countApi(argsOf(rD5)), 0, "超深度未展开嵌套 @ 必须失败关闭不补 29");
    const dPlans = driverPlans([argsOf(rD4), argsOf(rD5)], "34");
    assert.deepEqual(dPlans.map((p) => [p.ok, p.apiMin, p.count]), [[true, "34", 1], [true, "34", 1]]);

    // 解析器脚本缺失或 node 异常：含 @rsp 失败关闭不补 29；不含 @rsp 的普通编译仍补默认 29。
    const scanner = join(appHome, ".zcode", RSP_SCANNER_FILENAME);
    assert.ok(existsSync(scanner), "installShellFunctions 必须写出同源 rsp 扫描器");
    const mod = require(scanner);
    assert.equal(typeof mod.scanGccVersionMin, "function");
    renameSync(scanner, scanner + ".bak");
    try {
      const noScriptRsp = inBash(`gcc @'${plainNoApi}' -c x.c`, env, appHome);
      const noScriptArgv = inBash("gcc -O2 -c x.c", env, appHome);
      assert.equal(countApi(argsOf(noScriptRsp)), 0, "扫描脚本缺失时 @rsp 必须失败关闭不补 29");
      assert.deepEqual(argsOf(noScriptArgv).filter((a) => a.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=29"], "无 @rsp 普通编译不依赖扫描脚本");
    } finally {
      renameSync(scanner + ".bak", scanner);
    }

    // $files/bin/node 缺失时回退 PATH 里的 node；PATH 也没有 node 时失败关闭。
    const noBinNode = fakeApp({ withNode: false });
    const plainOnly = join(dir, "only-o2.rsp");
    writeFileSync(plainOnly, "-O2\n");
    const nodeDir = dirname(process.execPath);
    const viaPathNode = inBash(`gcc @${outer34} -c x.c`, { ZCODE_P26_APP_DIR: noBinNode.app, PATH: `${nodeDir}:/usr/bin:/bin` }, noBinNode.home);
    assert.equal(viaPathNode.code, 0, viaPathNode.err);
    assert.equal(countApi(argsOf(viaPathNode)), 0, "files/bin 无 node 时应能回退 PATH 中的 node 找到嵌套显式值");
    const noNodeAnywhere = inBash(`gcc @${outer34} -c x.c`, { ZCODE_P26_APP_DIR: noBinNode.app, PATH: "/usr/bin:/bin" }, noBinNode.home);
    assert.equal(noNodeAnywhere.code, 0, noNodeAnywhere.err);
    assert.equal(countApi(argsOf(noNodeAnywhere)), 0, "完全无 node 时含 @rsp 必须失败关闭不补 29");

    // $files/bin/node 存在但执行失败（退出码非 0/20）也按失败关闭处理。
    rmSync(join(bin, "node"));
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "node"), 0o755);
    const brokenNode = inBash(`gcc @'${plainOnly}' -c x.c`, env, appHome);
    assert.equal(brokenNode.code, 0, brokenNode.err);
    assert.equal(countApi(argsOf(brokenNode)), 0, "node 崩溃/非预期退出码时必须失败关闭不补 29");
  });

  test("共享 64MiB 读取预算：默认 64MiB 内值正常识别、超预算 fail-closed 不补 29", () => {
    const { app, home: appHome } = fakeApp();
    const env = { ZCODE_P26_APP_DIR: app };
    const dir = join(app, "budget");
    mkdirSync(dir, { recursive: true });

    // 小预算单元测试：预算跨多个 argv @file 共享，前一文件吃掉预算后后一文件只能扫一部分 -> unknown/budget。
    const f1 = join(dir, "b1.rsp");
    const f2 = join(dir, "b2.rsp");
    writeFileSync(f1, "x".repeat(600) + "\n");
    writeFileSync(f2, " ".repeat(300) + "-mandroid-version-min=34\n");
    assert.deepEqual(checkGccVersionMinArgs([`@${f1}`, `@${f2}`], { budgetBytes: 700 }), { status: "unknown", reason: "budget" });
    assert.equal(checkGccVersionMinArgs([`@${f1}`, `@${f2}`], { budgetBytes: 5000 }).status, "found");
    // 预算正好卡在文件末尾但尚未读到 EOF：保守视为未证明读完（fail-closed）。
    const exact = join(dir, "exact.rsp");
    writeFileSync(exact, "-O2");
    assert.deepEqual(checkGccVersionMinArgs([`@${exact}`], { budgetBytes: 3 }), { status: "unknown", reason: "budget" });
    assert.equal(checkGccVersionMinArgs([`@${exact}`], { budgetBytes: 4 }).status, "absent");

    // 真实默认 64MiB（稀疏文件，不占真实磁盘块；空洞为 NUL 字节，走 latin1 字节级扫描）：
    // 超出 64MiB 之后的显式 34 读不到 -> fail-closed（不补 29），状态 reason=budget。
    const LIMIT = 64 * 1024 * 1024;
    const bigOver = join(dir, "big-over.rsp");
    const fd = openSync(bigOver, "w");
    try {
      writeSync(fd, "-mandroid-version-min=34", LIMIT + 1024, "utf8");
      writeSync(fd, "x", LIMIT + 4095, "utf8");
    } finally {
      closeSync(fd);
    }
    assert.equal(statSync(bigOver).size, LIMIT + 4096);
    const t0 = Date.now();
    assert.deepEqual(checkGccVersionMinArgs([`@${bigOver}`]), { status: "unknown", reason: "budget" });
    const rBig = inBash(`gcc @'${bigOver}' -c x.c`, env, appHome);
    assert.equal(rBig.code, 0, rBig.err);
    assert.equal(countApi(argsOf(rBig)), 0, "超出 64MiB 预算的文件不得补 29");
    assert.ok(Date.now() - t0 < 15000, `64MiB 预算扫描过慢：${Date.now() - t0}ms`);

    // 同一文件预算内在开头就给显式 34 -> 正常命中（即使文件总长超过 64MiB 也短路径立即返回）。
    const bigHit = join(dir, "big-hit.rsp");
    writeFileSync(bigHit, "-mandroid-version-min=34\n");
    const rHit = inBash(`gcc @'${bigHit}' -c x.c`, env, appHome);
    assert.equal(countApi(argsOf(rHit)), 0);
    assert.equal(checkGccVersionMinArgs([`@${bigHit}`]).status, "found");
  });

  test("ZCODE_GCC_FLAGS 与 builtin make 注入参数不回归：默认恰好一个 API29，Makefile 显式 filter-out 后只有用户值", () => {
    const { app, home: appHome } = fakeApp();
    const shellFlags = inBash('printf "FLAGS=%s\\n" "$ZCODE_GCC_FLAGS"', { ZCODE_P26_APP_DIR: app }, appHome).out.trim().slice(6);
    const builtinFlags = builtinGccFlags(app);
    assert.equal(shellFlags, builtinFlags, "shell ZCODE_GCC_FLAGS 与 builtin make 注入参数必须同源一致");
    assert.equal(countApi(shellFlags.split(" ")), 1);
    assert.ok(shellFlags.endsWith(" -mandroid-version-min=29"));

    // 用真实 make（宿主 make）展开 Makefile，确认 builtin make 使用 ZCODE_GCC_FLAGS 时默认只有 API29。
    const mk = [
      "CC := /bin/echo CC",
      "CFLAGS := $(ZCODE_GCC_FLAGS)",
      "all:",
      "\t@$(CC) $(CFLAGS)",
      "",
    ].join("\n");
    const r = spawnSync("/usr/bin/make", ["-s", "-f", "-"], {
      input: mk, encoding: "utf8", cwd: app, env: { ...process.env, ZCODE_GCC_FLAGS: builtinFlags },
    });
    assert.equal(r.status, 0, r.stderr);
    const tokens = r.stdout.trim().split(/\s+/);
    assert.deepEqual(tokens.filter((t) => t.startsWith("-mandroid-version-min=")), ["-mandroid-version-min=29"]);
  });

  test("ZCODE_GCC_HOME 指到别处时优先用它；导出给 Makefile 的 ZCODE_GCC_FLAGS 是同样 5 个路径参数 + 默认 API29", () => {
    const { app, gccRoot, home: appHome } = fakeApp();
    const other = join(scratch, "other-gcc");
    mkdirSync(join(other, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
    const env = { ZCODE_P26_APP_DIR: app, ZCODE_GCC_HOME: other };
    const result = inBash('gcc -c x.c; printf "FLAGS=%s\\n" "$ZCODE_GCC_FLAGS"', env, appHome);
    assert.equal(result.code, 0, result.err);
    assert.equal(argsOf(result)[1], `-B${other}/lib/gcc/aarch64-linux-android/16/`);
    const flags = result.out.split("\n").find((line) => line.startsWith("FLAGS=")).slice(6);
    assert.match(flags, new RegExp(`^-B${escape(join(app, "files"))}/bin/ -B${escape(other)}/lib/gcc/aarch64-linux-android/16/ --sysroot=${escape(other)}/sysroot -isystem ${escape(other)}/aarch64-linux-android/include/c\\+\\+/16 -isystem `));
    assert.ok(flags.endsWith(" -mandroid-version-min=29"), "ZCODE_GCC_FLAGS 末尾应带默认 API29");
    assert.equal((flags.match(/-mandroid-version-min=/g) || []).length, 1);
    // 5 段路径：2 个 -B、1 个 --sysroot、2 个 -isystem。
    assert.equal((flags.match(/-B/g) || []).length, 2);
    assert.equal((flags.match(/--sysroot=/g) || []).length, 1);
    assert.equal((flags.match(/-isystem /g) || []).length, 2);
    // 换回默认的 root 时是安装器写的那一份。
    assert.equal(argsOf(inBash("gcc --version", { ZCODE_P26_APP_DIR: app }, appHome))[1], `-B${gccRoot}/lib/gcc/aarch64-linux-android/16/`);
  });

  test("files/gcc/current 稳定视图优先于旧 run/gcc-home；current 无效时明确失败、不回落旧 marker", () => {
    const { app, files, home: appHome } = fakeApp();
    const newerVersion = "2222222222222222";
    const newerRoot = join(files, "gcc", newerVersion);
    mkdirSync(join(newerRoot, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
    const current = join(files, "gcc", "current");
    symlinkSync(newerVersion, current);
    const result = inBash("gcc -c x.c", { ZCODE_P26_APP_DIR: app }, appHome);
    assert.equal(result.code, 0, result.err);
    const args = argsOf(result);
    assert.equal(args[1], `-B${current}/lib/gcc/aarch64-linux-android/16/`, "current 应优先于 run/gcc-home");
    assert.equal(args[2], `--sysroot=${current}/sysroot`);
    assert.ok(args[3] === "-isystem" && args[4] === `${current}/aarch64-linux-android/include/c++/16`);

    // current 存在但目标没有 lib/gcc/.../16：不回落旧 marker（否则 shell 与 CMake wrapper 分裂）。
    rmSync(current);
    symlinkSync("9999999999999999", current);
    const broken = inBash("gcc -c x.c", { ZCODE_P26_APP_DIR: app }, appHome);
    assert.equal(broken.code, 1);
    assert.match(broken.err, /files\/gcc\/current 稳定视图无效/);
  });

  test("prepareGccTools 返回与 shell 同源的 ZCODE_GCC_FLAGS；current 无效不回落、写失败不丢", () => {
    const { app, files, gccRoot, home: appHome } = fakeApp();
    const expected = expectedGccFlags(app, gccRoot);
    const prepared = prepareGccTools({ home: appHome, env: { ZCODE_P26_APP_DIR: app }, log: () => {} });
    assert.equal(prepared.env.ZCODE_GCC_FLAGS, expected);
    // 没有 ZCODE_P26_APP_DIR 时按 zc_gcc_files 的 fallback 取 HOME 的父目录。
    assert.equal(prepareGccTools({ home: appHome, env: {}, log: () => {} }).env.ZCODE_GCC_FLAGS, expected);

    // ZCODE_GCC_HOME / ZCODE_GCC_ROOT 优先（与 zc_gcc_root 一致）。
    const other = join(scratch, "other-gcc-env");
    mkdirSync(join(other, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
    assert.equal(
      prepareGccTools({ home: appHome, env: { ZCODE_P26_APP_DIR: app, ZCODE_GCC_HOME: other }, log: () => {} }).env.ZCODE_GCC_FLAGS,
      expectedGccFlags(app, other),
    );
    assert.equal(
      prepareGccTools({ home: appHome, env: { ZCODE_P26_APP_DIR: app, ZCODE_GCC_ROOT: other }, log: () => {} }).env.ZCODE_GCC_FLAGS,
      expectedGccFlags(app, other),
    );

    // current 有效时优先于 marker；无效时不回落旧 marker（不写空值）。
    const newerRoot = join(files, "gcc", "2222222222222222");
    mkdirSync(join(newerRoot, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
    const current = join(files, "gcc", "current");
    symlinkSync("2222222222222222", current);
    assert.equal(
      prepareGccTools({ home: appHome, env: { ZCODE_P26_APP_DIR: app }, log: () => {} }).env.ZCODE_GCC_FLAGS,
      expectedGccFlags(app, current),
    );
    rmSync(current);
    symlinkSync("9999999999999999", current);
    const broken = prepareGccTools({ home: appHome, env: { ZCODE_P26_APP_DIR: app }, log: () => {} });
    assert.deepEqual(broken.env, {}, "current 无效时不能回落 marker 生成 ZCODE_GCC_FLAGS");

    // 函数文件写失败只影响 functions，环境变量仍要返回。
    const brokenHome = join(scratch, "gcc-broken-home");
    mkdirSync(brokenHome, { recursive: true });
    writeFileSync(join(brokenHome, ".zcode"), "not a directory\n");
    const logs = [];
    const clean = fakeApp();
    const cleanExpected = expectedGccFlags(clean.app, clean.gccRoot);
    const cleanFailed = prepareGccTools({ home: brokenHome, env: { ZCODE_P26_APP_DIR: clean.app }, log: (line) => logs.push(line) });
    assert.equal(cleanFailed.functions, null);
    assert.equal(cleanFailed.env.ZCODE_GCC_FLAGS, cleanExpected);
    assert.match(logs.join("\n"), /cannot write the shell functions/);
  });

  test("没有数据目录时明说没找到；没有 gcc 链接时说没带", () => {
    const noData = fakeApp({ withData: false });
    const missing = inBash("gcc --version", { ZCODE_P26_APP_DIR: noData.app }, noData.home);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /没有找到 GCC 工具链/);
    const noGcc = fakeApp({ withGcc: false });
    const absent = inBash("gcc --version", { ZCODE_P26_APP_DIR: noGcc.app }, noGcc.home);
    assert.equal(absent.code, 127);
    assert.match(absent.err, /这个安装包里没带 GCC/);
    const noGxx = inBash("g++ --version", { ZCODE_P26_APP_DIR: noGcc.app }, noGcc.home);
    assert.equal(noGxx.code, 127);
    assert.match(noGxx.err, /这个安装包里没带 GCC/);
  });

  test("zc-run 把安装库目录加到 LD_LIBRARY_PATH 前面，别的环境变量不动；没有 native 目录时原样交给启动器", () => {
    const { app, native, home: appHome } = fakeApp();
    const result = inBash('zc-run ./hello.so a b', { ZCODE_P26_APP_DIR: app, ZCODE_NATIVE_DIR: native, LD_LIBRARY_PATH: "/old" }, appHome);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out.trim(), `zcr=${native}:/old`);
    const plain = inBash("zc-run ./hello.so", { ZCODE_P26_APP_DIR: app, ZCODE_NATIVE_DIR: native }, appHome);
    assert.equal(plain.out.trim(), `zcr=${native}`);
    const outside = inBash("zc-run ./hello.so", { ZCODE_P26_APP_DIR: app, ZCODE_NATIVE_DIR: "" }, appHome);
    assert.equal(outside.code, 0, outside.err);
    assert.equal(outside.out.trim(), "zcr=");
  });

  test("上游快照链路：函数在快照里，ZCODE_GCC_FLAGS 来自引擎 env，子 sh/bash 继承", () => {
    const { app, gccRoot, home: appHome } = fakeApp();
    const snapshot = makeUpstreamSnapshot(appHome, { ZCODE_P26_APP_DIR: app }, "gcc");
    const baseEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: appHome, ZCODE_P26_APP_DIR: app };
    const functionKeys = ["gcc", "g++", "zc-run", "zc_gcc_root", "zc_gcc_has_version_min"];
    const probe = [
      ...functionKeys.map((name) => `printf "FN_${name}=%s\\n" "$(type -t ${name})"`),
      'printf "ENV_ZCODE_GCC_FLAGS=%s\\n" "${ZCODE_GCC_FLAGS-}"',
      'printf "CHILD_SH_GCC_FLAGS=%s\\n" "$(sh -c "printenv ZCODE_GCC_FLAGS")"',
      'printf "CHILD_BASH_GCC_FLAGS=%s\\n" "$(bash -c "printenv ZCODE_GCC_FLAGS")"',
    ].join("\n");

    const before = keyValues(modelShellProbe(snapshot, baseEnv, probe));
    for (const name of functionKeys) assert.equal(before[`FN_${name}`], "function", `快照里应有函数 ${name}`);
    assert.equal(before.ENV_ZCODE_GCC_FLAGS ?? "", "", "没有引擎 env 时 ZCODE_GCC_FLAGS 应为空");
    assert.equal(before.CHILD_SH_GCC_FLAGS, "");
    assert.equal(before.CHILD_BASH_GCC_FLAGS, "");

    const prepared = prepareGccTools({ home: appHome, env: baseEnv, log: () => {} });
    const expected = expectedGccFlags(app, gccRoot);
    const after = keyValues(modelShellProbe(snapshot, { ...baseEnv, ...prepared.env }, probe));
    for (const name of functionKeys) assert.equal(after[`FN_${name}`], "function", `合并 env 后函数 ${name} 仍应在`);
    assert.equal(after.ENV_ZCODE_GCC_FLAGS, expected);
    assert.equal(after.CHILD_SH_GCC_FLAGS, expected);
    assert.equal(after.CHILD_BASH_GCC_FLAGS, expected);
    assert.equal(/^ZCODE_GCC_FLAGS=/m.test(readFileSync(snapshot, "utf8")), false, "快照文件本身不应包含 ZCODE_GCC_FLAGS 的赋值");
  });

  // ── 2. 打包和接线 ──────────────────────────────────────────────────────────
  test("引擎包里有 gcc-tools.mjs，main.mjs 在 go-tools 之后、java-tools 之前调到，build-engine.mjs 会带上", () => {
    assert.ok(existsSync(join(engineDir, "gcc-tools.mjs")), "gcc-tools.mjs 不在 engine/ 里");
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /await import\("\.\/gcc-tools\.mjs"\)/);
    assert.match(main, /prepareGccTools\(\{ home, log \}\)/);
    const at = main.indexOf("prepareGccTools({ home, log })");
    const merge = main.indexOf("Object.assign(process.env", at);
    assert.ok(merge > at && merge < main.indexOf("log(`starting ZCode server"), "prepareGccTools 返回的 env 要在服务端启动前合并进 process.env");
    assert.ok(main.indexOf('import("./go-tools.mjs")') < main.indexOf('import("./gcc-tools.mjs")'), "gcc-tools 要在 go-tools 之后准备");
    assert.ok(main.indexOf('import("./gcc-tools.mjs")') < main.indexOf('import("./java-tools.mjs")'), "gcc-tools 要在 java-tools 之前准备");
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    assert.ok(build.includes('cp(join(engineDir, "gcc-tools.mjs")'), "build-engine.mjs 没有把 gcc-tools.mjs 打进引擎包");
  });

  test("GccToolchain 被 EngineInstaller 调用；12 个程序的链接表齐全；解压走 files/bin 的 bash + xz；老包什么都不做", () => {
    const kt = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "GccToolchain.kt"), "utf8");
    const installer = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "EngineInstaller.kt"), "utf8");
    assert.match(installer, /GccToolchain\.install\(context, cancelCheck\)/, "EngineInstaller 必须把取消回调传给 GCC");
    assert.match(kt, /fun install\(context: Context, cancelCheck: \(\) -> Boolean = \{ false \}\): File\?/, "GCC 必须保留默认取消回调，兼容旧 install(context) 调用");
    const goAt = installer.indexOf("GoToolchain.install(context)");
    const gccAt = installer.indexOf("GccToolchain.install(context, cancelCheck)");
    assert.ok(goAt >= 0 && gccAt > goAt, "GCC 要在 Go 之后装，且两个调用都必须真实存在");
    const links = {
      gcc: "libzcgcc.so", "g++": "libzcgpp.so", cc1: "libzccc1.so", cc1plus: "libzccc1plus.so",
      collect2: "libzccollect2.so", as: "libzcas.so", ld: "libzcld.so", nm: "libzcnm.so", strip: "libzcstrip.so",
      objcopy: "libzcobjcopy.so", "gcc-ar": "libzcgccar.so", "gcc-ranlib": "libzcgccranlib.so",
    };
    for (const [name, lib] of Object.entries(links)) {
      assert.match(kt, new RegExp(`"${escape(name)}" to "${escape(lib)}"`), `GccToolchain.kt 里没有 ${name} → ${lib} 的链接`);
    }
    // 老包兼容：安装库里没有 libzcgcc.so 就直接返回。
    assert.match(kt, /if \(!shipped\(context\)\) return null/);
    // 解压：GCC 把可取消执行交给 ExternalExtractRunner；真实 bash/xz 命令、PATH 与回调都必须在生产链上。
    assert.match(kt, /ExternalExtractRunner\.runTarXz\(/);
    assert.match(kt, /shouldAbort = cancelCheck/);
    assert.match(installer, /command = listOf\(File\(binDir, "bash"\)\.path, "-c", "xz -dc \| tar -xf - -C/);
    assert.match(installer, /envPath = "\$\{binDir\.path\}:\/system\/bin:\/system\/xbin"/);
    assert.match(installer, /pb\.environment\(\)\["PATH"\] = envPath/);
    // 数据的位置写给 shell 函数：files/run/gcc-home。
    assert.match(kt, /"run\/gcc-home"/);
    // readlink 单独判断（1.5.9 真机上踩过：和建链接放同一个 runCatching 里，链接一个都建不出来）。
    assert.match(kt, /runCatching \{ Os\.readlink\(link\.path\) == target\.path \}/);
  });

  test("安装库目录里的 12 个程序和 2 个运行库都在；数据包和 gcc-version.txt / SOURCES.txt 对得上", () => {
    const version = readFileSync(join(assets, "gcc-version.txt"), "utf8").split("\n")[0].trim();
    assert.match(version, /^[0-9a-f]{64}$/, "gcc-version.txt 第一行要是 gcc-runtime.tar.xz 的 sha256");
    assert.ok(statSync(join(assets, "gcc-runtime.tar.xz")).size > 1_000_000, "数据包太小，多半没打对");
    const sources = readFileSync(join(assets, "SOURCES.txt"), "utf8");
    assert.ok(sources.includes(`${version}  assets/gcc/gcc-runtime.tar.xz`), "SOURCES.txt 里没记数据包的校验值");
    for (const lib of ["libzcgcc.so", "libzcgpp.so", "libzccc1.so", "libzccc1plus.so", "libzccollect2.so", "libzcas.so", "libzcld.so", "libzcnm.so", "libzcstrip.so", "libzcobjcopy.so", "libzcgccar.so", "libzcgccranlib.so", "libestdc++.so", "libegcc.so"]) {
      assert.ok(existsSync(join(jni, lib)), `${lib} 不在 jniLibs 里（先跑 tools/pack-gcc-toolchain.py）`);
      assert.ok(sources.includes(`jniLibs/arm64-v8a/${lib}`), `SOURCES.txt 里没记 ${lib}`);
    }
    // 不覆盖 1.5.8 的 TinyCC ar / ranlib。
    assert.ok(existsSync(join(jni, "libzcar.so")));
    for (const lib of ["libzcgccar.so", "libzcgccranlib.so"]) assert.notEqual(lib, "libzcar.so");
  });

  test("tools/pack-gcc-toolchain.py --check：ELF、对齐、无 Termux 路径、数据包无链接、crt 未 strip", () => {
    const result = spawnSync("python3", ["-I", join(root, "tools", "pack-gcc-toolchain.py"), "--check"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^ok：12 个程序 \+ 2 个运行库/);
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
