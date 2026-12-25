#!/usr/bin/env node
// 验证 protoc 集成里能在开发机上验的部分（1.7.x）：模型命令里的 protoc 函数、安装器的接线、
// 以及打好的产物和记录对得上。
//
//   node tools/test-protoc-tools.mjs
//
// protoc 本身是 arm64 的安卓程序，开发机上跑不了。这里钉住的是我们自己写的那几行：
//   1. protoc-tools.mjs：函数文件和 ~/.bashrc 那一段写对、第二次不改；没带 protoc 的包也写函数（执行时明说没带）；
//      protoc 最后追加的是 `-I. -I<标准库目录>`（用假的 protoc 记录参数；优先 ZCODE_PROTOC_INCLUDE，没有就从
//      files/protoc/*/ 找最新的）；标准库找不到时返回 1；
//   2. 打包和接线：引擎包里有 protoc-tools.mjs、main.mjs 会调到；EngineInstaller.kt 的链接表有四项、
//      ProtocInclude.kt 被 EngineInstaller.install 调用；受保护名单里有 files/protoc；
//   3. 安装库目录里六个文件都在，engine/out/protoc-include.zip 正好 20 个 .proto 且校验值和 sha256 文件对得上。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installShellFunctions, prepareProtocTools } from "../engine/protoc-tools.mjs";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const jni = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a");
const outDir = join(engineDir, "out");
const scratch = mkdtempSync(join(tmpdir(), "zcode-protoc-tools-"));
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

/** 一个假的 App 目录：files/bin 里放假的 protoc，files/protoc/<版本>/google/protobuf 放标准库目录。 */
function fakeApp({ withProtoc = true, withInclude = true, secondInclude = false } = {}) {
  const app = join(scratch, `app-${passed}-${Math.random().toString(16).slice(2)}`);
  const files = join(app, "files");
  const bin = join(files, "bin");
  const version = "0123456789abcdef";
  const include = join(files, "protoc", version);
  const native = join(app, "lib");
  for (const dir of [bin, join(files, "home"), native]) mkdirSync(dir, { recursive: true });
  if (withInclude) mkdirSync(join(include, "google", "protobuf"), { recursive: true });
  if (secondInclude) {
    const old = join(files, "protoc", "fedcba9876543210");
    mkdirSync(join(old, "google", "protobuf"), { recursive: true });
    const oldTime = new Date("2026-01-01T00:00:00Z");
    const newTime = new Date("2026-06-01T00:00:00Z");
    utimesSync(old, oldTime, oldTime);
    utimesSync(include, newTime, newTime);
  }
  if (withProtoc) {
    const file = join(bin, "protoc");
    writeFileSync(file, '#!/bin/sh\nprintf "PROG=protoc\\n"\nfor a in "$@"; do printf "ARG=%s\\n" "$a"; done\n');
    chmodSync(file, 0o755);
  }
  const home = join(files, "home");
  installShellFunctions(home);
  return { app, files, bin, include, native, home };
}

/** 在 bash 里跑一段脚本：先 source protoc-tools.sh。 */
function inBash(script, env, home) {
  const file = join(scratch, `case-${passed}-${Math.random().toString(16).slice(2)}.sh`);
  writeFileSync(file, ["set -e", '. "$HOME/.zcode/protoc-tools.sh"', script].join("\n"));
  const result = spawnSync("bash", [file], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function argsOf(result) {
  return result.out.split("\n").filter((line) => line.startsWith("ARG=")).map((line) => line.slice(4));
}

function python(script, ...args) {
  const result = spawnSync("python3", ["-I", "-c", script, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

try {
  // ── 1. 函数文件 ────────────────────────────────────────────────────────────
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });

  test("没带 protoc 的包也写函数（执行时明说没带），第二次不改", () => {
    const first = prepareProtocTools({ home, env: {}, log: () => {} });
    assert.equal(first.shipped, false);
    assert.ok(first.functions, "函数文件要照写：安装包里没带 protoc 时，执行 protoc 要给出提示");
    assert.equal(first.functions.bashrcChanged, true);
    const functions = readFileSync(first.functions.functions, "utf8");
    assert.match(functions, /^zc_protoc_files\(\) \{/m);
    assert.match(functions, /^zc_protoc_home\(\) \{/m);
    assert.match(functions, /^protoc\(\) \{/m);
    // 名字不能以下划线开头：上游导出快照时会滤掉那种名字。
    assert.doesNotMatch(functions, /\n_[a-z_]+\(\)/);
    const bashrc = readFileSync(first.functions.bashrc, "utf8");
    assert.match(bashrc, /# zcode-android-protoc-tools/);
    assert.match(bashrc, /if \[ -f "\$HOME\/\.zcode\/protoc-tools\.sh" \]; then \. "\$HOME\/\.zcode\/protoc-tools\.sh"; fi/);
    const second = prepareProtocTools({ home, env: {}, log: () => {} });
    assert.equal(second.functions.bashrcChanged, false);
    assert.equal(readFileSync(second.functions.functions, "utf8"), functions);
  });

  test("protoc 最后带 -I. -I<标准库>，用户参数原样接在前面；ZCODE_PROTOC_INCLUDE 优先，没有就从 files/protoc/*/ 找最新", () => {
    const { app, include, home: appHome } = fakeApp({ secondInclude: true });
    const result = inBash("protoc --python_out=out a.proto", { ZCODE_P26_APP_DIR: app }, appHome);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out.split("\n")[0], "PROG=protoc");
    assert.deepEqual(argsOf(result), ["--python_out=out", "a.proto", "-I.", `-I${include}`]);

    const custom = join(scratch, "custom-include");
    mkdirSync(join(custom, "google", "protobuf"), { recursive: true });
    const preferred = inBash("protoc --version", { ZCODE_P26_APP_DIR: app, ZCODE_PROTOC_INCLUDE: custom }, appHome);
    assert.equal(preferred.code, 0, preferred.err);
    assert.deepEqual(argsOf(preferred), ["--version", "-I.", `-I${custom}`]);

    // 没有 ZCODE_P26_APP_DIR 时用 $HOME/.. 找 files（用户自己起的 shell 也是这样）。
    const fallback = inBash("protoc --version", {}, appHome);
    assert.equal(fallback.code, 0, fallback.err);
    assert.deepEqual(argsOf(fallback), ["--version", "-I.", `-I${include}`]);
  });

  test("标准库找不到返回 1；没有 protoc 链接时说没带、返回 127", () => {
    const noInclude = fakeApp({ withInclude: false });
    const missing = inBash("protoc --version", { ZCODE_P26_APP_DIR: noInclude.app }, noInclude.home);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /没有找到标准 \.proto 库/);
    const noProtoc = fakeApp({ withProtoc: false });
    const absent = inBash("protoc --version", { ZCODE_P26_APP_DIR: noProtoc.app }, noProtoc.home);
    assert.equal(absent.code, 127);
    assert.match(absent.err, /这个安装包里没带/);
  });

  // ── 2. 打包和接线 ──────────────────────────────────────────────────────────
  test("引擎包里有 protoc-tools.mjs，main.mjs 会调到 prepareProtocTools，build-engine.mjs 会带上", () => {
    assert.ok(existsSync(join(engineDir, "protoc-tools.mjs")), "protoc-tools.mjs 不在 engine/ 里");
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /await import\("\.\/protoc-tools\.mjs"\)/);
    assert.match(main, /prepareProtocTools\(\{ home, log \}\)/);
    assert.ok(main.indexOf('import("./protoc-tools.mjs")') < main.indexOf('log(`starting ZCode server'), "protoc-tools 要在服务端启动之前准备");
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    assert.ok(build.includes('cp(join(engineDir, "protoc-tools.mjs")'), "build-engine.mjs 没有把 protoc-tools.mjs 打进引擎包");
    const engineZip = join(outDir, "engine.zip");
    assert.ok(existsSync(engineZip), "engine/out/engine.zip 不存在（先跑 node engine/build-engine.mjs --skip-build）");
    const hasEntry = python(
      "import sys, zipfile; print('yes' if 'protoc-tools.mjs' in zipfile.ZipFile(sys.argv[1]).namelist() else 'no')",
      engineZip,
    ).trim();
    assert.equal(hasEntry, "yes", "engine/out/engine.zip 里没有 protoc-tools.mjs");
  });

  test("EngineInstaller.kt 的链接表有 protoc 和三个 upb 插件；ProtocInclude.kt 被 EngineInstaller.install 调用", () => {
    const ktDir = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine");
    const installer = readFileSync(join(ktDir, "EngineInstaller.kt"), "utf8");
    const links = {
      protoc: "libprotocbin.so",
      "protoc-gen-upb": "libprotocgenupb.so",
      "protoc-gen-upb_minitable": "libprotocgenupbminitable.so",
      "protoc-gen-upbdefs": "libprotocgenupbdefs.so",
    };
    for (const [name, lib] of Object.entries(links)) {
      assert.match(installer, new RegExp(`"${escape(name)}" to "${escape(lib)}"`), `EngineInstaller.kt 里没有 ${name} → ${lib} 的链接`);
    }
    assert.match(installer, /ProtocInclude\.install\(context\)/);
    const gccAt = installer.indexOf("GccToolchain.install(context, cancelCheck)");
    const protocAt = installer.indexOf("ProtocInclude.install(context)");
    assert.ok(gccAt >= 0 && protocAt > gccAt, "protoc 标准库要在 GCC 之后装，且两个调用都必须真实存在");
    const include = readFileSync(join(ktDir, "ProtocInclude.kt"), "utf8");
    assert.match(include, /fun versionDir\(sha256Text: String\): String = sha256Text\.trim\(\)\.take\(16\)/);
    assert.match(include, /installAssetZip\(context, "protoc-include", File\(context\.filesDir, "protoc"\), "protoc include"\)/);
    assert.match(include, /if \(!shipped\(context\)\) return null/);
  });

  test("file-guard.cjs 的受保护名单里有 files/protoc", () => {
    process.env.ZCODE_P26_FILE_GUARD_DRY = "1";
    const require = createRequire(import.meta.url);
    const { APP_PROTECTED_ROOTS } = require(join(engineDir, "file-guard.cjs"));
    assert.ok(APP_PROTECTED_ROOTS.includes("files/protoc"), "APP_PROTECTED_ROOTS 里没有 files/protoc");
  });

  // ── 3. 产物 ────────────────────────────────────────────────────────────────
  test("安装库目录里六个 protoc 相关文件都在", () => {
    for (const lib of [
      "libprotocbin.so", "libprotoc.so", "libabsl_log_initialize.so",
      "libprotocgenupb.so", "libprotocgenupbminitable.so", "libprotocgenupbdefs.so",
    ]) {
      assert.ok(existsSync(join(jni, lib)), `${lib} 不在 jniLibs 里（先跑 tools/fetch-build-tools.py）`);
    }
    assert.ok(!existsSync(join(jni, "libz.so")), "jniLibs 里不该有 libz.so（会顶替系统的 zlib）");
  });

  test("engine/out/protoc-include.zip 正好 20 个 .proto（google/protobuf/…），sha256 和记录对得上", () => {
    const zip = join(outDir, "protoc-include.zip");
    assert.ok(existsSync(zip), "engine/out/protoc-include.zip 不存在（先跑 tools/fetch-build-tools.py）");
    const recorded = readFileSync(join(outDir, "protoc-include.sha256"), "utf8").trim();
    const actual = createHash("sha256").update(readFileSync(zip)).digest("hex");
    assert.equal(actual, recorded, "protoc-include.zip 和 protoc-include.sha256 对不上");
    const names = JSON.parse(python(
      "import json, sys, zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))",
      zip,
    ));
    assert.equal(names.length, 20, `标准 .proto 应当正好 20 个，实际 ${names.length}`);
    for (const name of names) {
      assert.ok(name.startsWith("google/protobuf/") && name.endsWith(".proto"), `zip 里的路径不对：${name}`);
    }
    assert.ok(names.includes("google/protobuf/compiler/plugin.proto"));
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
