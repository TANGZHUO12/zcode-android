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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installShellFunctions, prepareGccTools } from "../engine/gcc-tools.mjs";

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

/** 一个假的 App 目录：files/bin 里放假的 gcc / g++，files/gcc/<版本>/lib/gcc/... 放一个空的数据目录。 */
function fakeApp({ withGcc = true, withData = true } = {}) {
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

function argsOf(result) {
  return result.out.split("\n").filter((line) => line.startsWith("ARG=")).map((line) => line.slice(4));
}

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

  test("gcc / g++ 带的是探针 §7.2 那 5 个参数，用户参数原样接在后面；路径从 files/run/gcc-home 读", () => {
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
        "-O2", "hello.c", "-o", "出",
      ], `${name} 的 5 个参数或用户参数不对`);
    }
    // 没有 ZCODE_P26_APP_DIR 时用 $HOME/.. 找 files（用户自己起的 shell 也是这样）。
    const fallback = inBash("gcc --version", {}, appHome);
    assert.equal(fallback.code, 0, fallback.err);
    assert.equal(argsOf(fallback)[0], `-B${files}/bin/`);
  });

  test("ZCODE_GCC_HOME 指到别处时优先用它；导出给 Makefile 的 ZCODE_GCC_FLAGS 是同样 5 个参数", () => {
    const { app, gccRoot, home: appHome } = fakeApp();
    const other = join(scratch, "other-gcc");
    mkdirSync(join(other, "lib", "gcc", "aarch64-linux-android", "16"), { recursive: true });
    const env = { ZCODE_P26_APP_DIR: app, ZCODE_GCC_HOME: other };
    const result = inBash('gcc -c x.c; printf "FLAGS=%s\\n" "$ZCODE_GCC_FLAGS"', env, appHome);
    assert.equal(result.code, 0, result.err);
    assert.equal(argsOf(result)[1], `-B${other}/lib/gcc/aarch64-linux-android/16/`);
    const flags = result.out.split("\n").find((line) => line.startsWith("FLAGS=")).slice(6);
    assert.match(flags, new RegExp(`^-B${escape(join(app, "files"))}/bin/ -B${escape(other)}/lib/gcc/aarch64-linux-android/16/ --sysroot=${escape(other)}/sysroot -isystem ${escape(other)}/aarch64-linux-android/include/c\\+\\+/16 -isystem `));
    // 5 段路径：2 个 -B、1 个 --sysroot、2 个 -isystem。
    assert.equal((flags.match(/-B/g) || []).length, 2);
    assert.equal((flags.match(/--sysroot=/g) || []).length, 1);
    assert.equal((flags.match(/-isystem /g) || []).length, 2);
    // 换回默认的 root 时是安装器写的那一份。
    assert.equal(argsOf(inBash("gcc --version", { ZCODE_P26_APP_DIR: app }, appHome))[1], `-B${gccRoot}/lib/gcc/aarch64-linux-android/16/`);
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

  // ── 2. 打包和接线 ──────────────────────────────────────────────────────────
  test("引擎包里有 gcc-tools.mjs，main.mjs 在 go-tools 之后、java-tools 之前调到，build-engine.mjs 会带上", () => {
    assert.ok(existsSync(join(engineDir, "gcc-tools.mjs")), "gcc-tools.mjs 不在 engine/ 里");
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /await import\("\.\/gcc-tools\.mjs"\)/);
    assert.match(main, /prepareGccTools\(\{ home, log \}\)/);
    assert.ok(main.indexOf('import("./go-tools.mjs")') < main.indexOf('import("./gcc-tools.mjs")'), "gcc-tools 要在 go-tools 之后准备");
    assert.ok(main.indexOf('import("./gcc-tools.mjs")') < main.indexOf('import("./java-tools.mjs")'), "gcc-tools 要在 java-tools 之前准备");
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    assert.ok(build.includes('cp(join(engineDir, "gcc-tools.mjs")'), "build-engine.mjs 没有把 gcc-tools.mjs 打进引擎包");
  });

  test("GccToolchain 被 EngineInstaller 调用；12 个程序的链接表齐全；解压走 files/bin 的 bash + xz；老包什么都不做", () => {
    const kt = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "GccToolchain.kt"), "utf8");
    const installer = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "EngineInstaller.kt"), "utf8");
    assert.match(installer, /GccToolchain\.install\(context\)/);
    assert.ok(installer.indexOf("GoToolchain.install(context)") < installer.indexOf("GccToolchain.install(context)"), "GCC 要在 Go 之后装");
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
    // 解压：files/bin/bash -c 'xz -dc | tar -xf - -C ...'，xz 来自 files/bin（PATH 里有），tar 是系统的。
    assert.match(kt, /"xz -dc \| tar -xf - -C/);
    assert.match(kt, /environment\(\)\["PATH"\]/);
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
