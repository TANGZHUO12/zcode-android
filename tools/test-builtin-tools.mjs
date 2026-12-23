#!/usr/bin/env node
// 外置工具调内置命令（zc-tool builtin，1.7.4）的规则表：engine/cli/builtin-tools.mjs 和 guard-rules.cjs 的接线。
//
//   node tools/test-builtin-tools.mjs
//
// 守住这些事：
//   1. 表里只有第一批十个命令，每个命令的固定 env 和契约一字不差（值按占位符写）；
//   2. 危险变量名判定函数覆盖用户定的全部名字，表里一个危险名也没有；
//   3. 占位符按解析后的真实路径展开进 cliPolicy.builtin.<命令>.env，和 tools / cc 平级；
//   4. make 的 ZCODE_GCC_FLAGS 和 engine/gcc-tools.mjs 同式（5 个路径参数 + 默认 API29），算不出来就不写（不写空值）；
//   5. 单独拷走 guard-rules.cjs（旁边没有 cli/builtin-tools.mjs）不崩，cliPolicy.builtin 写成空对象；
//   6. 写错的表（危险名 / 白名单外命令 / 不认识的占位符 / 控制字符 / 超容量）抛 CatalogError；
//   7. 这十个命令在 EngineInstaller.kt 的链接表里真实存在。
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_COMMANDS, BUILTIN_ENV, builtinGccFlags, expandBuiltinEnv, isForbiddenBuiltinEnvName } from "../engine/cli/builtin-tools.mjs";

const require = createRequire(import.meta.url);
const { writeGuardRules } = require("../engine/guard-rules.cjs");

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  try {
    body();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error && error.message ? error.message : error}`);
    console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
  }
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "zcode-builtin-tools-")));
const engineDir = fileURLToPath(new URL("../engine", import.meta.url));
const real = (target) => {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
};

const BIN_PATH = "{app}/files/bin:/system/bin:/system/xbin";
const EXPECTED = {
  make: {
    PATH: BIN_PATH,
    HOME: "{cache}/builtin/make/home",
    TMPDIR: "{cache}/builtin/make/tmp",
  },
  git: {
    PATH: BIN_PATH,
    HOME: "{cache}/builtin/git/home",
    TMPDIR: "{cache}/builtin/git/tmp",
    GIT_EXEC_PATH: "{app}/files/bin",
    GIT_TEMPLATE_DIR: "{engine}/git-core/templates",
    ZCODE_BASH: "{app}/files/bin/bash",
    ZCODE_NODE_BIN: "{native}/libdshnode.so",
    ZCODE_ENGINE_DIR: "{engine}",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "{engine}/git-core/no-hooks",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "涂鸦zcode",
    GIT_AUTHOR_EMAIL: "zcode@localhost",
    GIT_COMMITTER_NAME: "涂鸦zcode",
    GIT_COMMITTER_EMAIL: "zcode@localhost",
  },
  node: {
    PATH: BIN_PATH,
    HOME: "{cache}/builtin/node/home",
    TMPDIR: "{cache}/builtin/node/tmp",
  },
  jq: { PATH: BIN_PATH },
  rg: { PATH: BIN_PATH },
  tree: { PATH: BIN_PATH },
  patch: { PATH: BIN_PATH, TMPDIR: "{cache}/builtin/patch/tmp" },
  zip: { PATH: BIN_PATH, TMPDIR: "{cache}/builtin/zip/tmp" },
  xz: { PATH: BIN_PATH, TMPDIR: "{cache}/builtin/xz/tmp" },
  "7zz": {
    PATH: BIN_PATH,
    TMPDIR: "{cache}/builtin/7zz/tmp",
    HOME: "{cache}/builtin/7zz/home",
  },
};

try {
  test("表：只有第一批十个命令，顺序和白名单一致；每个命令的固定 env 和契约一字不差", () => {
    assert.deepEqual(BUILTIN_COMMANDS, ["make", "git", "node", "jq", "rg", "tree", "patch", "zip", "xz", "7zz"]);
    assert.deepEqual(Object.keys(BUILTIN_ENV), BUILTIN_COMMANDS);
    assert.deepEqual(BUILTIN_ENV, EXPECTED);
    for (const name of ["node"]) {
      assert.equal("NODE_OPTIONS" in BUILTIN_ENV[name], false, "node 不能带 NODE_OPTIONS");
      assert.equal("NODE_PATH" in BUILTIN_ENV[name], false, "node 不能带 NODE_PATH");
      assert.equal("NODE_EXTRA_CA_CERTS" in BUILTIN_ENV[name], false, "node 不能带 NODE_EXTRA_CA_CERTS");
    }
    // make / git / node / 7zz 的 HOME / TMPDIR 只能是 <app>/cache/builtin/<命令>/…，绝不指 files/home / files/cli-home。
    for (const [name, env] of Object.entries(BUILTIN_ENV)) {
      for (const key of ["HOME", "TMPDIR"]) {
        if (!env[key]) continue;
        assert.ok(env[key].startsWith(`{cache}/builtin/${name}/`), `${name} 的 ${key} 不在 {cache}/builtin/${name}/ 下面：${env[key]}`);
        assert.equal(/files\/(home|cli-home)/.test(env[key]), false, `${name} 的 ${key} 不能指到 files/home / files/cli-home`);
      }
      for (const [key, value] of Object.entries(env)) {
        assert.match(key, /^[A-Za-z_][A-Za-z0-9_]*$/, `${name} 的变量名 ${key} 不合法`);
        assert.equal(typeof value, "string");
        assert.ok(value.length > 0, `${name} 的 ${key} 不能是空值`);
        assert.equal(/[\u0000-\u001f\u007f]/.test(value), false, `${name} 的 ${key} 有控制字符`);
        assert.equal(/[{}]/.test(value.replaceAll(/{(app|engine|native|cache)}/g, "")), false, `${name} 的 ${key} 有不认识的占位符：${value}`);
        assert.equal(isForbiddenBuiltinEnvName(key), false, `${name} 的表里出现了危险变量名 ${key}`);
      }
    }
  });

  test("yq 不在 builtin 白名单：仍是原有十个命令，外置协作只走工作区模型转递", () => {
    assert.equal(BUILTIN_COMMANDS.includes("yq"), false, "yq 不能加入 BUILTIN_COMMANDS");
    assert.equal("yq" in BUILTIN_ENV, false, "yq 不能出现在 BUILTIN_ENV");
    assert.equal(BUILTIN_COMMANDS.length, 10, "builtin 白名单必须保持原有十个命令");
  });

  test("危险变量名：用户定的名单全部命中；表里合法的配置名字（PATH / HOME / ZCODE_ENGINE_DIR / ZCODE_GCC_FLAGS 等）不命中", () => {
    const forbidden = [
      "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "LD_DEBUG", "LD_", "LD_BIND_NOW",
      "GCONV_PATH", "LOCPATH", "NLSPATH", "HOSTALIASES", "GLIBC_TUNABLES",
      "ZC_DNS", "ZC_OPEN_REDIRECT", "ZC_PATH_REDIRECT", "ZC_", "ZCODE_GUARD_RULES", "ZCODE_GUARD_MODE", "ZCODE_GUARD_",
      "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS",
      "BASH_ENV", "ENV",
      "PYTHONPATH", "PYTHONHOME", "PYTHONUSERBASE", "PYTHON", "PYTHONSAFE",
      "PIP_INDEX_URL", "PIP_NO_CACHE_DIR", "PIP_",
      "SSL_CERT_FILE", "SSL_CERT_DIR", "SSL_CERT_",
    ];
    for (const name of forbidden) assert.equal(isForbiddenBuiltinEnvName(name), true, `${name} 该是危险变量名`);
    assert.equal(isForbiddenBuiltinEnvName(""), true, "空名字也不算合法");
    const allowed = [
      "PATH", "HOME", "TMPDIR", "GIT_EXEC_PATH", "GIT_TEMPLATE_DIR", "ZCODE_BASH", "ZCODE_NODE_BIN", "ZCODE_ENGINE_DIR",
      "ZCODE_GCC_FLAGS", "GIT_AUTHOR_NAME", "GIT_CONFIG_VALUE_0", "LC_ALL", "LANG", "ENV_PROBE",
    ];
    for (const name of allowed) assert.equal(isForbiddenBuiltinEnvName(name), false, `${name} 不该被当成危险变量名`);
  });

  test("占位符展开：{app}/{engine}/{native}/{cache} 展开成真实路径；guard-rules 写进 cliPolicy.builtin.<命令>.env，和 tools / cc 平级", () => {
    const appDir = join(root, "expand-app");
    const nativeDir = join(root, "expand-native");
    mkdirSync(join(appDir, "files", "run"), { recursive: true });
    mkdirSync(nativeDir, { recursive: true });
    const appReal = real(appDir);
    const engineReal = real(engineDir);
    const nativeReal = real(nativeDir);
    const cacheReal = join(appReal, "cache");
    const roots = { appDir: appReal, engineDir: engineReal, nativeDir: nativeReal, cacheDir: cacheReal };
    assert.equal(expandBuiltinEnv(BUILTIN_ENV.git.ZCODE_NODE_BIN, roots), `${nativeReal}/libdshnode.so`);
    assert.equal(expandBuiltinEnv(BUILTIN_ENV.make.HOME, roots), `${cacheReal}/builtin/make/home`);
    assert.equal(expandBuiltinEnv(BUILTIN_ENV.jq.PATH, roots), `${appReal}/files/bin:/system/bin:/system/xbin`);
    assert.equal(expandBuiltinEnv(BUILTIN_ENV.git.GIT_TEMPLATE_DIR, roots), `${engineReal}/git-core/templates`);
    const file = writeGuardRules({
      env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files", "home"), TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir },
      log: () => {},
    });
    const written = JSON.parse(readFileSync(file, "utf8"));
    const policy = written.cliPolicy;
    assert.ok(policy.builtin, "规则里没有 cliPolicy.builtin");
    assert.equal("tools" in policy.builtin, false, "cliPolicy.builtin 里不许有 tools 键");
    assert.deepEqual(Object.keys(policy.builtin), BUILTIN_COMMANDS);
    for (const name of BUILTIN_COMMANDS) {
      assert.deepEqual(Object.keys(policy.builtin[name]), ["env"], `${name} 的条目形状该是 { env }`);
      const expected = {};
      for (const [key, value] of Object.entries(EXPECTED[name])) {
        expected[key] = value
          .replaceAll("{app}", appReal)
          .replaceAll("{engine}", engineReal)
          .replaceAll("{native}", nativeReal)
          .replaceAll("{cache}", cacheReal);
      }
      // 这个 App 里没有 GCC 数据：make 不写 ZCODE_GCC_FLAGS（不写空值）。
      assert.deepEqual(policy.builtin[name].env, expected, `${name} 展开后的 env 不对`);
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(isForbiddenBuiltinEnvName(key), false, `${name} 里出现了危险变量名 ${key}`);
        assert.equal(/[{}]/.test(value), false, `${name} 的 ${key} 还有没展开的占位符：${value}`);
      }
    }
    assert.equal("ZCODE_GCC_FLAGS" in policy.builtin.make.env, false, "没有 GCC 数据时不能写空的 ZCODE_GCC_FLAGS");
  });

  test("make 的 ZCODE_GCC_FLAGS：从 files/run/gcc-home 或 files/gcc/*/ 现算（和 gcc-tools.mjs:103 同式），算不出来不写；guard-rules 写进 make 的 env", () => {
    const appDir = join(root, "gcc-app");
    const files = join(appDir, "files");
    const rootOld = join(files, "gcc", "16.2.0");
    const lib16Old = join(rootOld, "lib", "gcc", "aarch64-linux-android", "16");
    mkdirSync(join(files, "run"), { recursive: true });
    mkdirSync(lib16Old, { recursive: true });
    const appReal = real(appDir);
    const filesReal = join(appReal, "files");
    // 没有 gcc-home：扫 files/gcc/*/ 取唯一的目录。
    assert.equal(builtinGccFlags(appReal), `-B${filesReal}/bin/ -B${lib16Old}/ --sysroot=${rootOld}/sysroot`
      + ` -isystem ${rootOld}/aarch64-linux-android/include/c++/16`
      + ` -isystem ${rootOld}/aarch64-linux-android/include/c++/16/aarch64-linux-android`
      + ` -mandroid-version-min=29`);
    // 新建一个 mtime 更新的版本目录：没有 gcc-home 时选它；写了 gcc-home 就以 gcc-home 为准。
    const rootNew = join(files, "gcc", "16.9.0");
    const lib16New = join(rootNew, "lib", "gcc", "aarch64-linux-android", "16");
    mkdirSync(lib16New, { recursive: true });
    const old = new Date(2026, 0, 1);
    const recent = new Date(2026, 5, 1);
    utimesSync(rootOld, old, old);
    utimesSync(rootNew, recent, recent);
    assert.ok(builtinGccFlags(appReal).includes(`-B${lib16New}/`), "没有 gcc-home 时该用 mtime 最新的 files/gcc/*/");
    const marker = join(files, "run", "gcc-home");
    writeFileSync(marker, `${rootOld}\n`);
    assert.ok(builtinGccFlags(appReal).includes(`-B${lib16Old}/`), "gcc-home 记的该优先");
    // gcc-home 有内容但指到没有 lib/gcc/.../16 的地方：算不出来（不回落、不写空值）。
    writeFileSync(marker, `${join(files, "gcc", "missing")}\n`);
    assert.equal(builtinGccFlags(appReal), null);
    rmSync(marker);
    // 最新目录缺 lib 时也只是算不出来（不会悄悄换另一个旧目录）。
    rmSync(lib16New, { recursive: true, force: true });
    assert.equal(builtinGccFlags(appReal), null);
    mkdirSync(lib16New, { recursive: true });
    // files/gcc/current 稳定视图优先于 marker / mtime 最新目录；current 无效时不回落旧 marker。
    writeFileSync(marker, `${rootOld}\n`);
    const current = join(files, "gcc", "current");
    symlinkSync("16.9.0", current);
    assert.ok(builtinGccFlags(appReal).includes(`-B${current}/lib/gcc/aarch64-linux-android/16/`), "files/gcc/current 应优先");
    rmSync(current);
    symlinkSync("missing-version", current);
    assert.equal(builtinGccFlags(appReal), null, "current 无效时不应回落 marker");
    rmSync(current);
    writeFileSync(marker, `${rootOld}\n`);
    // guard-rules：有 GCC 数据时 make 的 env 多一条 ZCODE_GCC_FLAGS，值就是这 5 个参数。
    writeFileSync(marker, `${rootOld}\n`);
    const file = writeGuardRules({
      env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files", "home"), TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: join(root, "expand-native") },
      log: () => {},
    });
    const makeEnv = JSON.parse(readFileSync(file, "utf8")).cliPolicy.builtin.make.env;
    assert.equal(makeEnv.ZCODE_GCC_FLAGS, builtinGccFlags(appReal));
    assert.ok(makeEnv.ZCODE_GCC_FLAGS.startsWith(`-B${filesReal}/bin/`));
    assert.equal(makeEnv.ZCODE_GCC_FLAGS.includes(`-B${lib16Old}/`), true);
    assert.ok(Buffer.byteLength(makeEnv.ZCODE_GCC_FLAGS, "utf8") <= 1024);
    // 把数据目录拿掉：这一项不写（不是空串）。
    rmSync(marker, { force: true });
    rmSync(join(files, "gcc"), { recursive: true, force: true });
    const absent = JSON.parse(readFileSync(writeGuardRules({
      env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files", "home"), TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: join(root, "expand-native") },
      log: () => {},
    }), "utf8")).cliPolicy.builtin.make.env;
    assert.equal("ZCODE_GCC_FLAGS" in absent, false, "算不出来就该不写这一项");
  });

  test("懒加载：把 guard-rules.cjs 单独拷到没有 cli/builtin-tools.mjs 的地方也不崩，cliPolicy.builtin 写成空对象（原生入口失败关闭 126）", () => {
    const copyEngine = join(root, "engine-copy");
    mkdirSync(join(copyEngine, "cli"), { recursive: true });
    for (const file of ["guard-rules.cjs", "file-guard.cjs", "hardline.cjs"]) copyFileSync(join(engineDir, file), join(copyEngine, file));
    // state.mjs 是 guard-rules 直接 require 的；它只 import 这五个包清单（不要 builtin-tools.mjs）。
    // state.mjs 启动时静态 import 的包清单都要拷；1.7.5 新增 OCR / LaTeX 清单，1.7.7 新增 Pandoc 清单，缺一个就会加载失败。
    for (const file of ["state.mjs", "octave-packages.mjs", "php-packages.mjs", "imagemagick-packages.mjs", "sqlline-packages.mjs", "ssh-packages.mjs", "ocr-packages.mjs", "latex-packages.mjs", "pandoc-packages.mjs"]) {
      copyFileSync(join(engineDir, "cli", file), join(copyEngine, "cli", file));
    }
    assert.equal(existsSync(join(copyEngine, "cli", "builtin-tools.mjs")), false);
    // 必须用拷过去的那份 guard-rules.cjs（顶上的 require 指向仓库里的那份，旁边有 cli/builtin-tools.mjs）。
    const { writeGuardRules: copyWriteGuardRules } = require(join(copyEngine, "guard-rules.cjs"));
    const appDir = join(root, "copy-app");
    mkdirSync(join(appDir, "files", "run"), { recursive: true });
    const file = copyWriteGuardRules({
      env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files", "home"), TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: copyEngine, ZCODE_NATIVE_DIR: join(root, "expand-native") },
      log: () => {},
    });
    assert.ok(file, "拷走时规则文件也该写得出来");
    const policy = JSON.parse(readFileSync(file, "utf8")).cliPolicy;
    assert.deepEqual(policy.builtin, {}, "缺 builtin-tools.mjs 时 cliPolicy.builtin 该是空对象");
    assert.ok(policy.tools && policy.cc, "别的规则照写");
  });

  test("写错的表直接抛 CatalogError（不是当成规则算不出来吞掉）：危险名 / 白名单外命令 / 不认识的占位符 / 控制字符 / 超容量", () => {
    const appDir = join(root, "bad-app");
    mkdirSync(join(appDir, "files", "run"), { recursive: true });
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files", "home"), TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: join(root, "expand-native") };
    const originalMake = { ...BUILTIN_ENV.make };
    const reset = () => {
      if (!BUILTIN_ENV.make) BUILTIN_ENV.make = {};
      for (const key of Object.keys(BUILTIN_ENV.make)) delete BUILTIN_ENV.make[key];
      Object.assign(BUILTIN_ENV.make, originalMake);
    };
    try {
      BUILTIN_ENV.make.LD_PRELOAD = "/evil.so";
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "危险变量名该抛错");
      reset();
      BUILTIN_ENV.make.BAD = "{tool}/x";
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "不认识的占位符该抛错");
      reset();
      BUILTIN_ENV.make.CTRL = "a\nb";
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "控制字符该抛错");
      reset();
      BUILTIN_ENV.make.EMPTY = "";
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "空值该抛错");
      reset();
      BUILTIN_ENV.make.BIG = "x".repeat(1025);
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "展开后超过 1024 字节该抛错");
      reset();
      for (let index = 0; index < 30; index++) BUILTIN_ENV.make[`EXTRA_${index}`] = "x";
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "超过 32 条该抛错");
      reset();
      BUILTIN_ENV.shell = { PATH: "{app}/files/bin" };
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "白名单外的命令该抛错");
      delete BUILTIN_ENV.shell;
      // 从表里拿掉一个命令也拒。
      const savedMake = BUILTIN_ENV.make;
      delete BUILTIN_ENV.make;
      assert.throws(() => writeGuardRules({ env, log: () => {} }), /builtin/, "表缺命令该抛错");
      BUILTIN_ENV.make = savedMake;
    } finally {
      reset();
      delete BUILTIN_ENV.shell;
    }
    // 恢复后照常能写。
    assert.ok(writeGuardRules({ env, log: () => {} }));
  });

  test("这十个命令名在 EngineInstaller.kt 的链接表里真实存在（files/bin/<命令> → 对应原生库）", () => {
    const installer = readFileSync(fileURLToPath(new URL("../android/app/src/main/java/com/tangzhuo/zcode/engine/EngineInstaller.kt", import.meta.url)), "utf8");
    const libs = {
      make: "libmake.so",
      git: "libzcgit.so",
      node: "libdshnode.so",
      jq: "libjqbin.so",
      rg: "librg.so",
      tree: "libtreebin.so",
      patch: "libpatch.so",
      zip: "libzipbin.so",
      xz: "libxzbin.so",
      "7zz": "lib7zz.so",
    };
    for (const name of BUILTIN_COMMANDS) {
      assert.ok(libs[name], `测试里缺 ${name} 对应的原生库名`);
      assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"${libs[name]}"`), `EngineInstaller.kt 里没有 ${name} → ${libs[name]} 的链接`);
    }
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} 组没过：\n${failures.map((line) => `  - ${line}`).join("\n")}` : `\nok：${passed} 组全部通过`);
process.exit(failures.length ? 1 : 0);
