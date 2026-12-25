#!/usr/bin/env node
// GCC API29 默认目标统一 + 显式 opt-in UBSan trap 的专项离线/主机实测（1.7.7 候选）。
//
//   node tools/test-sanitizer-trap.mjs
//
// 覆盖（不只是字符串断言）：
//   1. 参数与链接计划模型（tools/test-fixtures/gcc-driver-model.py，直接读 libzcgcc.so 的 sanitizer_opts 表
//      与 cc1 / LINK_SPEC / link_command_spec 原文展开）：
//      - 验证模型本身的正例/反例成立（裸驱动在 API34 默认 34；非 trap undefined 会拉出 -lubsan 并模拟链接失败）；
//      - 宿主真实编译 tools/native/zcode-gcc-wrapper.c，经 files/bin/zc-gcc、zc-g++ 符号链接真实 exec，
//        验证默认 API29、显式更高 API、非法值交给驱动报 invalid platform version、@响应文件（含嵌套与引号）、
//        始终只有一个 -mandroid-version-min（spec 的 %* 只展开一次）；
//      - shell gcc / g++ 函数、ZCODE_GCC_FLAGS（真实 make Makefile 展开）、guard-rules 给 builtin make 注入的
//        ZCODE_GCC_FLAGS 与 zc-gcc/zc-g++ 的默认目标 API 全部一致（模拟设备 SDK=29/34/35 都不跟随设备）；
//   2. 完整 zcode-toolchain.cmake + Platform/ZCode.cmake + ZCodeHelpers.cmake + 真实编译的 zcode-project-env
//      与真实 libzcwrap.so，在宿主 CMake 4.5.2 + Ninja 上真实生成/构建：
//      - 默认未 opt-in 目标 flags 与产物命令行完全不变；CMAKE_C_FLAGS 不被 helper 改写；
//      - trap C / C++ / SHARED / STATIC / 响应文件与 CMAKE_C_FLAGS 顺序覆盖：链接计划无 -lubsan/-lasan；
//      - 非 trap 对照目标在模型里真实链接失败（cannot find -lubsan），证明链接计划检查有牙；
//      - 非法参数/不支持模式/不存在目标/INTERFACE/IMPORTED 目标配置期拒绝；开关关闭后重配置清理；
//   3. 宿主真实 clang / clang++ + 真实 CMake 4.5.2 编译、Ninja 构建、ctest 与进程信号实测：
//      - C 与 C++ 的正常样本插桩后输出不变；异常样本真实 SIGTRAP（Node spawnSync signal=SIGTRAP、shell $?=133）；
//      - zcode_add_trap_test 真实 SIGTRAP 断言（含 CROSSCOMPILING_EMULATOR 转发），正常退出 0 / SIGABRT 反例不误过；
//      - CTest 原生 add_test 与 WILL_FAIL TRUE 对 trap 样本都报 SIGTRAP 失败（ctest rc=8）；
//      - CMAKE_C_FLAGS、target 选项与 @rsp 的前后顺序覆盖在真实编译产物上验证（不 trap 就不出 SIGTRAP）；
//      - 同一 build 目录开关 ON -> OFF -> ON 重配置：OFF 后 flags 清干净、二进制不再 trap；
//      - try_run 边界：不被 target opt-in 污染；显式 trap 的 try_run 是 compile=TRUE、run=FAILED_TO_RUN；
//   4. Android 产物静态核验与 NDK API29 交叉编译 ELF 对照：
//      - 仓库内 libzcwrap.so 已按源码重编（指纹三处一致、JNI 清单匹配、ELF 16KB 对齐、API note=29、DT_NEEDED 未变）；
//      - git diff 范围守住：run.c / guard.c / GDB 服务端未改；
//      - NDK aarch64-linux-android29-clang(++) 用同一组钉死参数交叉编译 C/C++ trap ELF：无 ubsan DT_NEEDED、无
//        __ubsan_handle_* 未定义符号、API note=29、16KB LOAD 对齐；非 trap 对照则依赖 ubsan 运行库。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { installShellFunctions as installGccFunctions, gccToolEnv } from "../engine/gcc-tools.mjs";
import { builtinGccFlags } from "../engine/cli/builtin-tools.mjs";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const hostCmake = process.env.ZCODE_TEST_CMAKE || join(root, "engine", ".cache", "host-cmake", "bin", "cmake");
const hostCtest = process.env.ZCODE_TEST_CTEST || join(root, "engine", ".cache", "host-cmake", "bin", "ctest");
const hostNinja = process.env.ZCODE_TEST_NINJA || join(root, "engine", ".cache", "host-cmake", "bin", "ninja");
const modelScript = join(root, "tools", "test-fixtures", "gcc-driver-model.py");
const gccSo = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a", "libzcgcc.so");
const python = "/usr/bin/python3";
const hostClang = "/usr/bin/clang";
const hostClangxx = "/usr/bin/clang++";
const hostMake = "/usr/bin/make";

assert.ok(existsSync(hostCmake) && existsSync(hostCtest) && existsSync(hostNinja), "缺少宿主 CMake 4.5.2 / CTest / Ninja（先构建 host-cmake）");
assert.ok(existsSync(modelScript) && existsSync(gccSo), "缺少驱动模型或 libzcgcc.so");
assert.ok(existsSync(hostClang) && existsSync(hostClangxx) && existsSync(hostMake), "缺少宿主 clang/clang++/make");

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zcode-sanitizer-trap-")));
let passed = 0;
let failed = false;

function test(name, body) {
  const t0 = Date.now();
  try {
    body();
    passed += 1;
    console.log(`  ok  ${name} (${Date.now() - t0}ms)`);
  } catch (error) {
    failed = true;
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    console.error(`现场保留在：${scratch}`);
    process.exit(1);
  }
}

function run(cmd, args, opts = {}) {
  // 默认在临时 scratch 目录里跑，避免假编译器写 -o 产物时落进仓库工作区（显式传 opts.cwd 可覆盖）。
  const r = spawnSync(cmd, args, { cwd: scratch, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 180000, ...opts });
  return { status: r.status, signal: r.signal, stdout: r.stdout || "", stderr: r.stderr || "", out: (r.stdout || "") + (r.stderr || "") };
}

function runChecked(cmd, args, opts = {}) {
  const r = run(cmd, args, opts);
  assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.out}`);
  return r;
}

function writeScript(path, body, mode = 0o755) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, mode);
}

const shQuote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/** 生成指向驱动模型的可执行入口（可选 mode 环境：GCC_MODEL_IS_CXX / GCC_MODEL_IS_AR）。 */
function writeModelLauncher(path, extraEnv = {}) {
  const exports = Object.entries(extraEnv).map(([k, v]) => `export ${k}=${shQuote(v)}`).join("\n");
  writeScript(path, `#!/bin/sh\n${exports ? exports + "\n" : ""}exec ${shQuote(python)} -I ${shQuote(modelScript)} "$@"\n`);
}

function readModelLog(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// 从模型脚本 import compute_plan（走 python3 -I 子进程一次批量算，避免反复加载 ELF 重定位）。
function computePlans(cases, deviceSdk = "34") {
  const py = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("gm", sys.argv[1])
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
cases = json.loads(sys.argv[2])
out = [m.compute_plan(a, device_sdk=sys.argv[3]) for a in cases]
print(json.dumps(out))
`;
  const r = runChecked(python, ["-I", "-c", py, modelScript, JSON.stringify(cases), String(deviceSdk)]);
  return JSON.parse(r.stdout);
}

/** 解析 64 位小端 ELF 的关键静态属性：DT_NEEDED、LOAD 对齐、.note.android.ident API、UND 动态符号。 */
function inspectElf(file) {
  const data = readFileSync(file);
  assert.equal(data.subarray(0, 4).toString("latin1"), "\x7fELF", `${file} 不是 ELF`);
  assert.equal(data.readUInt8(4), 2, `${file} 不是 ELF64`);
  const phoff = Number(data.readBigUInt64LE(32));
  const phentsize = data.readUInt16LE(54);
  const phnum = data.readUInt16LE(56);
  const loads = [];
  const segs = [];
  let dyn = null;
  let noteApi = null;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    const type = data.readUInt32LE(off);
    const p_offset = Number(data.readBigUInt64LE(off + 8));
    const p_vaddr = Number(data.readBigUInt64LE(off + 16));
    const p_filesz = Number(data.readBigUInt64LE(off + 32));
    if (type === 1) {
      loads.push({ align: Number(data.readBigUInt64LE(off + 48)), off: p_offset });
      segs.push({ p_offset, p_vaddr, p_filesz });
    } else if (type === 2) {
      dyn = { offset: p_offset, size: p_filesz };
    } else if (type === 4) {
      // PT_NOTE：NT_ANDROID_TYPE_IDENT 的 note type 是 1，owner 为 "Android"，desc 头 4 字节是最小 API。
      let p = p_offset;
      const end = p_offset + p_filesz;
      while (p + 12 <= end) {
        const namesz = data.readUInt32LE(p);
        const descsz = data.readUInt32LE(p + 4);
        const ntype = data.readUInt32LE(p + 8);
        p += 12;
        const name = data.subarray(p, p + Math.max(0, namesz - 1)).toString("utf8");
        p += Math.ceil(namesz / 4) * 4;
        if (ntype === 1 && name === "Android" && descsz >= 4) {
          noteApi = data.readUInt32LE(p);
        }
        p += Math.ceil(descsz / 4) * 4;
      }
    }
  }
  return finish(noteApi);

  function finish(noteApi) {
    let strtabOff = null;
    const needed = [];
    const dynVals = [];
    if (dyn) {
      for (let off = dyn.offset; off < dyn.offset + dyn.size; off += 16) {
        const tag = Number(data.readBigInt64LE(off));
        if (tag === 0) break;
        const val = Number(data.readBigUInt64LE(off + 8));
        dynVals.push([tag, val]);
        if (tag === 5) strtabOff = val;
      }
      if (strtabOff !== null) {
        const seg = segs.find((s) => s.p_vaddr <= strtabOff && strtabOff < s.p_vaddr + s.p_filesz);
        assert.ok(seg, "DT_STRTAB 不在 PT_LOAD 内");
        const fileStr = seg.p_offset + (strtabOff - seg.p_vaddr);
        for (const [tag, val] of dynVals) {
          if (tag !== 1) continue;
          const start = fileStr + val;
          needed.push(data.subarray(start, data.indexOf(0, start)).toString());
        }
      }
    }
    // 动态未定义符号：经 .dynsym / .dynstr 节表读取
    const shoff = Number(data.readBigUInt64LE(40));
    const shentsize = data.readUInt16LE(58);
    const shnum = data.readUInt16LE(60);
    let dynsymOff = 0, dynsymSize = 0, dynstrOff = 0;
    for (let i = 0; i < shnum; i++) {
      const s = shoff + i * shentsize;
      const type = data.readUInt32LE(s + 4);
      if (type === 11) { // SHT_DYNSYM
        dynsymOff = Number(data.readBigUInt64LE(s + 24));
        dynsymSize = Number(data.readBigUInt64LE(s + 32));
        const link = data.readUInt32LE(s + 40);
        const ls = shoff + link * shentsize;
        dynstrOff = Number(data.readBigUInt64LE(ls + 24));
      }
    }
    const undefSyms = [];
    for (let off = dynsymOff; off < dynsymOff + dynsymSize && dynsymSize > 0; off += 24) {
      const nameOff = data.readUInt32LE(off);
      const shndx = data.readUInt16LE(off + 6);
      if (shndx !== 0 || nameOff === 0) continue;
      const start = dynstrOff + nameOff;
      undefSyms.push(data.subarray(start, data.indexOf(0, start)).toString());
    }
    return { needed, loads, noteApi, undefSyms };
  }
}

// ── 夹具：带 5 个路径目录视图和真实宿主 libzcwrap.so 的 files 树 ─────────────────

const PINNED = ["-fno-sanitize=all", "-fno-sanitize-trap=all", "-fsanitize=undefined", "-fsanitize-trap=undefined"];

function makeGccDataTree(files) {
  const version = "0123456789abcdef";
  const rootDir = join(files, "gcc", version);
  for (const d of [
    join(rootDir, "lib/gcc/aarch64-linux-android/16"),
    join(rootDir, "sysroot"),
    join(rootDir, "aarch64-linux-android/include/c++/16/aarch64-linux-android"),
  ]) mkdirSync(d, { recursive: true });
  symlinkSync(version, join(files, "gcc", "current"));
  return rootDir;
}

// 预编译宿主 libzcwrap.so（带 -Werror 保证包装器 C 代码零警告）
const hostNativeDir = join(scratch, "native-wrap");
mkdirSync(hostNativeDir, { recursive: true });
const hostWrap = join(hostNativeDir, "libzcwrap.so");
test("宿主以 -Wall -Wextra -Werror 编译真实 zcode-gcc-wrapper.c", () => {
  const r = run("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", join(root, "tools/native/zcode-gcc-wrapper.c"), "-o", hostWrap]);
  assert.equal(r.status, 0, r.out);
});

const sharedApp = join(scratch, "wrap-app");
const sharedFiles = join(sharedApp, "files");
const sharedBin = join(sharedFiles, "bin");
for (const d of [sharedBin, join(sharedFiles, "home"), join(sharedFiles, "run")]) mkdirSync(d, { recursive: true });
makeGccDataTree(sharedFiles);
symlinkSync(hostWrap, join(sharedBin, "zc-gcc"));
symlinkSync(hostWrap, join(sharedBin, "zc-g++"));
writeModelLauncher(join(hostNativeDir, "libzcgcc.so"));
writeModelLauncher(join(hostNativeDir, "libzcgpp.so"), { GCC_MODEL_IS_CXX: "1" });
const shellGccFiles = join(scratch, "shell-app/files");
for (const d of [join(shellGccFiles, "bin"), join(shellGccFiles, "home"), join(shellGccFiles, "run")]) mkdirSync(d, { recursive: true });
makeGccDataTree(shellGccFiles);
writeModelLauncher(join(shellGccFiles, "bin", "gcc"));
writeModelLauncher(join(shellGccFiles, "bin", "g++"), { GCC_MODEL_IS_CXX: "1" });
// 与真机 linkTools 一致在 files/bin 放 node 入口，让 shell gcc/g++ 的嵌套 @rsp 扫描在宿主测试里走真实解析而非无 node 的保守分支。
if (!existsSync(join(shellGccFiles, "bin", "node"))) symlinkSync(process.execPath, join(shellGccFiles, "bin", "node"));
installGccFunctions(join(shellGccFiles, "home"));
const shellHome = join(shellGccFiles, "home");

function runWrap(prog, args, env = {}) {
  const log = join(scratch, `wrap-log-${passed}-${Math.random().toString(16).slice(2)}.jsonl`);
  const r = run(join(sharedBin, prog), args, {
    env: {
      PATH: `${sharedBin}:/usr/bin:/bin`,
      HOME: shellHome,
      ZCODE_P26_APP_DIR: sharedApp,
      GCC_MODEL_DEVICE_SDK: "34",
      GCC_MODEL_LOG: log,
      ...env,
    },
  });
  return { ...r, logs: readModelLog(log) };
}

function runShell(script, extraEnv = {}) {
  const log = join(scratch, `shell-log-${passed}-${Math.random().toString(16).slice(2)}.jsonl`);
  const r = run("bash", ["-c", '. "$HOME/.zcode/gcc-tools.sh"\n' + script], {
    cwd: scratch,
    env: {
      PATH: `${shellGccFiles}/bin:/usr/bin:/bin`,
      HOME: shellHome,
      ZCODE_P26_APP_DIR: dirname(shellGccFiles),
      GCC_MODEL_DEVICE_SDK: "34",
      GCC_MODEL_LOG: log,
      ...extraEnv,
    },
  });
  return { ...r, logs: readModelLog(log) };
}

// ── 1. 驱动模型自检 + 四入口 API29 与链接计划 ─────────────────────────────────

test("驱动模型核对真实 libzcgcc.so：裸驱动跟随 ro.build.version.sdk，非 trap 拉 -lubsan，trap 不拉", () => {
  const [rawDefault, trap, nonTrap, extraNonTrap, invalidMin, vptrTrap] = computePlans([
    [],
    ["-mandroid-version-min=29", "-fsanitize=undefined", "-fsanitize-trap=undefined", "-shared", "a.c", "-o", "a.so"],
    ["-mandroid-version-min=29", "-fsanitize=undefined", "-shared", "a.c", "-o", "a.so"],
    ["-mandroid-version-min=29", "-fsanitize=undefined,float-divide-by-zero", "-fsanitize-trap=undefined", "-shared", "a.c", "-o", "a.so"],
    ["-mandroid-version-min=7"],
    ["-fsanitize-trap=vptr"],
  ], "34");
  assert.equal(rawDefault.apiMin, "34", "模型确认：裸驱动在 API34 上默认就是 34（根因复现）");
  assert.equal(rawDefault.androidApiMacro, "34");
  assert.equal(trap.ok, true, JSON.stringify(trap));
  assert.equal(trap.minSdkMacroDefCount, 1);
  assert.deepEqual(trap.linkLibraries, []);
  assert.ok(trap.linkerApiTokens.includes("separate-code") && trap.linkerApiTokens.includes("--rosegment"));
  assert.ok(!trap.linkerApiTokens.includes("--no-rosegment"));
  assert.equal(nonTrap.ok, false);
  assert.ok(nonTrap.linkLibraries.includes("-lubsan"));
  assert.match(nonTrap.error, /cannot find -lubsan/);
  assert.equal(extraNonTrap.ok, false, "float-divide-by-zero 未被 trap 时必须拉 -lubsan（Q25 T4 复现）");
  assert.match(invalidMin.error, /invalid platform version/);
  assert.match(vptrTrap.error, /-fsanitize-trap=vptr/);
});

test("真实 zc-gcc / zc-g++（libzcwrap.so）：默认 API29 且不随设备 API 变化；宏定义在展开 spec 后只出现一次", () => {
  for (const sdk of ["29", "33", "34", "35"]) {
    for (const [prog, src] of [["zc-gcc", "a.c"], ["zc-g++", "a.cpp"]]) {
      const r = runWrap(prog, ["-O2", "-shared", src, "-o", `out-${sdk}-${prog}.so`], { GCC_MODEL_DEVICE_SDK: sdk });
      assert.equal(r.status, 0, `${prog} sdk=${sdk}: ${r.out}`);
      assert.equal(r.logs.length, 1);
      const p = r.logs[0].plan;
      assert.equal(p.apiMin, "29", `设备 SDK=${sdk} 时 ${prog} 默认仍应 29`);
      assert.equal(p.androidApiMacro, "29");
      assert.equal(p.apiMinOptionCount, 1, "驱动展开后只能有一个 -mandroid-version-min=");
      assert.equal(p.minSdkMacroDefCount, 1, "cc1 spec 的 %* 只应展开一次（无宏重定义）");
      assert.deepEqual(p.linkLibraries, []);
      // plan.rawArgv 是假驱动 sys.argv[1:]（不含 argv[0]）：前 7 项是 5 个路径参数，第 8 项（index 7）是默认 API 参数。
      const argv = p.rawArgv;
      const rf = realpathSync(sharedFiles);
      assert.deepEqual(argv.slice(0, 7), [
        `-B${rf}/bin/`,
        `-B${rf}/gcc/current/lib/gcc/aarch64-linux-android/16/`,
        `--sysroot=${rf}/gcc/current/sysroot`,
        "-isystem", `${rf}/gcc/current/aarch64-linux-android/include/c++/16`,
        "-isystem", `${rf}/gcc/current/aarch64-linux-android/include/c++/16/aarch64-linux-android`,
      ], `包装器的 5 个路径参数不对：${JSON.stringify(argv.slice(0, 8))}`);
      assert.equal(argv[7], "-mandroid-version-min=29", `包装器默认 API 参数位置不对：${JSON.stringify(argv.slice(0, 11))}`);
      assert.ok(argv.some((a) => a.includes("/files/gcc/current")), "路径必须走稳定 files/gcc/current 视图");
      assert.ok(!argv.some((a) => /files\/gcc\/0123456789abcdef/.test(a)), "argv 不能固化 files/gcc/<旧指纹>");
    }
  }
});

test("显式更高 API 保守策略：用户显式 -mandroid-version-min=N 原样透传并抑制包装器默认；非法值驱动拒绝", () => {
  const hi = runWrap("zc-gcc", ["-mandroid-version-min=34", "-shared", "a.c", "-o", "hi.so"]);
  assert.equal(hi.status, 0, hi.out);
  const p = hi.logs[0].plan;
  assert.equal(p.apiMin, "34");
  assert.equal(p.androidApiMacro, "34");
  assert.equal(p.apiMinOptionCount, 1);
  assert.equal(p.minSdkMacroDefCount, 1);
  assert.ok(p.linkerApiTokens.includes("--rosegment"), "API34 链接行也启用 rosegment（用户显式 opt-in）");

  const def = runWrap("zc-g++", ["-mandroid-version-min=29", "-c", "a.cpp", "-o", "d.o"]);
  assert.equal(def.status, 0, def.out);
  assert.equal(def.logs[0].plan.apiMin, "29");
  assert.equal(def.logs[0].plan.minSdkMacroDefCount, 1);

  for (const bad of ["9", "100", "abc", ""]) {
    const r = runWrap("zc-gcc", [`-mandroid-version-min=${bad}`, "-c", "a.c", "-o", "bad.o"]);
    assert.notEqual(r.status, 0, `非法 ${bad} 必须失败`);
    assert.match(r.out, /invalid platform version/);
    const plans = r.logs.map((x) => x.plan).filter((x) => x.rawArgv.includes(`-mandroid-version-min=${bad}`));
    if (plans.length) assert.equal(plans[0].apiMin ?? null, null, "非法值不能被改成 29 或 34");
  }
});

test("@响应文件：包装器能识别引号/空格路径/嵌套 @ 里的显式 API；无显式值时补 29 且链接计划不拉 libubsan", () => {
  const dir = join(scratch, "rsp dir");
  mkdirSync(dir, { recursive: true });
  const inner = join(dir, "inner flags.rsp");
  writeFileSync(inner, '"-mandroid-version-min=36"\n');
  const outer = join(dir, "outer flags.rsp");
  writeFileSync(outer, `@"${inner}" -O2\n`);

  const nested = runWrap("zc-gcc", [`@${outer}`, "-shared", "a.c", "-o", "nested.so"]);
  assert.equal(nested.status, 0, nested.out);
  assert.equal(nested.logs[0].plan.apiMin, "36");
  assert.equal(nested.logs[0].plan.apiMinOptionCount, 1, "外层/嵌套响应文件已给值时包装器不能再补 29");
  assert.equal(nested.logs[0].plan.minSdkMacroDefCount, 1);

  const plainRsp = join(dir, "trap-only.rsp");
  writeFileSync(plainRsp, "-O2 -fsanitize=undefined -fsanitize-trap=undefined\n");
  const viaRspTrap = runWrap("zc-g++", [`@${plainRsp}`, "-shared", "a.cpp", "-o", "trsp.so"]);
  assert.equal(viaRspTrap.status, 0, viaRspTrap.out);
  assert.equal(viaRspTrap.logs[0].plan.apiMin, "29");
  assert.equal(viaRspTrap.logs[0].plan.apiMinOptionCount, 1);
  assert.deepEqual(viaRspTrap.logs[0].plan.linkLibraries, []);

  const nonTrapRsp = join(dir, "nontrap.rsp");
  writeFileSync(nonTrapRsp, "-fsanitize=undefined\n");
  const viaRspNonTrap = runWrap("zc-gcc", [`@${nonTrapRsp}`, "-shared", "a.c", "-o", "bad.so"]);
  assert.equal(viaRspNonTrap.status, 1, "响应文件里的非 trap UBSan 仍应拉出 -lubsan 并链接失败");
  assert.match(viaRspNonTrap.logs[0].plan.error, /cannot find -lubsan/);
});

test("shell gcc / g++ 与上游快照链路默认 API29；直接 trap 参数可链接，非 trap UBSan 链接失败", () => {
  const r = runShell('gcc -shared -O2 -fsanitize=undefined -fsanitize-trap=undefined t.c -o t.so -lgcc -lc\ng++ -shared -std=c++17 t.cpp -o plain.so', { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.logs.length, 2);
  for (const entry of r.logs) {
    assert.equal(entry.plan.apiMin, "29");
    assert.equal(entry.plan.androidApiMacro, "29");
    assert.equal(entry.plan.apiMinOptionCount, 1);
    assert.deepEqual(entry.plan.linkLibraries, []);
  }

  const bad = runShell("gcc -shared -fsanitize=undefined bad.c -o bad.so", { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(bad.status, 1, "shell 里裸开 -fsanitize=undefined（不 trap）在真实工具链上会缺 -lubsan");
  assert.match(bad.out, /cannot find -lubsan/);

  // -### 计划模式：只打印计划，不因缺 libubsan 失败，但计划里清楚暴露 -lubsan。
  const dash = runShell("gcc -### -fsanitize=undefined x.c -o x.so", { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(dash.status, 0, dash.out);
  assert.ok(dash.logs[0].plan.linkLibraries.includes("-lubsan"));
  assert.equal(dash.logs[0].plan.apiMin, "29");

  // shell 函数的 @rsp 显式 API 检测：带引号的显式值不触发函数再补 29，驱动展开后只有一个值。
  const shRsp = join(scratch, "shell api.rsp");
  writeFileSync(shRsp, '"-mandroid-version-min=33"\n');
  const shRspRun = runShell(`gcc @${shQuote(shRsp)} -c sa.c -o sa.o`, { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(shRspRun.status, 0, shRspRun.out);
  assert.equal(shRspRun.logs[0].plan.apiMin, "33");
  assert.equal(shRspRun.logs[0].plan.apiMinOptionCount, 1);
  assert.equal(shRspRun.logs[0].plan.minSdkMacroDefCount, 1);

  // shell 函数嵌套 @rsp（outer -> inner 带显式更高 API）与 zc-gcc 包装器一致：不补 29，展开后只有一个 36。
  const shInner = join(scratch, "shell nested inner.rsp");
  writeFileSync(shInner, '"-mandroid-version-min=36"\n');
  const shOuter = join(scratch, "shell nested outer.rsp");
  writeFileSync(shOuter, `@"${shInner}"\n`);
  const shNestedRun = runShell(`g++ @${shQuote(shOuter)} -c sn.cpp -o sn.o`, { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(shNestedRun.status, 0, shNestedRun.out);
  assert.equal(shNestedRun.logs[0].plan.apiMin, "36");
  assert.equal(shNestedRun.logs[0].plan.apiMinOptionCount, 1);
  assert.equal(shNestedRun.logs[0].plan.minSdkMacroDefCount, 1);

  // 无显式 API 的嵌套 @rsp 仍照常补默认 29。
  const shPlainInner = join(scratch, "shell plain inner.rsp");
  writeFileSync(shPlainInner, "-O2\n");
  const shPlainOuter = join(scratch, "shell plain outer.rsp");
  writeFileSync(shPlainOuter, `@"${shPlainInner}"\n`);
  const shPlainRun = runShell(`gcc @${shQuote(shPlainOuter)} -c sp.c -o sp.o`, { GCC_MODEL_DEVICE_SDK: "34" });
  assert.equal(shPlainRun.status, 0, shPlainRun.out);
  assert.equal(shPlainRun.logs[0].plan.apiMin, "29");
  assert.equal(shPlainRun.logs[0].plan.apiMinOptionCount, 1);

  // 模拟上游快照（只保留非下划线函数）后仍能正确补 29。
  const snap = join(scratch, "snapshot-gcc.sh");
  const mk = run("bash", ["-c", `source "$HOME/.zcode/gcc-tools.sh"; declare -F | cut -d' ' -f3 | grep -vE '^_[^_]' | while read f; do declare -f "$f"; done > ${shQuote(snap)}`], {
    env: { HOME: shellHome, PATH: "/usr/bin:/bin" },
  });
  assert.equal(mk.status, 0, mk.out);
  const viaSnap = run(`bash`, ["-c", `source ${shQuote(snap)}\ngcc -c s.c -o s.o`], {
    env: { HOME: shellHome, ZCODE_P26_APP_DIR: dirname(shellGccFiles), GCC_MODEL_DEVICE_SDK: "34", PATH: `${shellGccFiles}/bin:/usr/bin:/bin`, GCC_MODEL_OUT: join(scratch, "snap-plan.json") },
  });
  assert.equal(viaSnap.status, 0, viaSnap.out);
  const snapPlan = JSON.parse(readFileSync(join(scratch, "snap-plan.json"), "utf8"));
  assert.equal(snapPlan.apiMin, "29");
  assert.equal(snapPlan.apiMinOptionCount, 1);
});

test("真实 Makefile 的 ZCODE_GCC_FLAGS（shell 同源与 builtin make 注入）默认 API29；显式更高 API 用 filter-out 干净替换", () => {
  const appDir = dirname(shellGccFiles);
  const shellFlags = gccToolEnv({ home: shellHome, env: { ZCODE_P26_APP_DIR: appDir } }).ZCODE_GCC_FLAGS;
  const builtinFlags = builtinGccFlags(appDir);
  assert.equal(shellFlags, builtinFlags, "shell gcc-tools.sh 与 builtin make 的 ZCODE_GCC_FLAGS 必须同源一致");
  assert.ok(shellFlags.includes("-mandroid-version-min=29"));

  const mkDir = join(scratch, "make-proj");
  mkdirSync(mkDir, { recursive: true });
  writeFileSync(join(mkDir, "m.c"), "int main(void) { return 0; }\n");
  writeFileSync(join(mkDir, "Makefile"), [
    "CC := gcc",
    "CFLAGS := -O2 $(ZCODE_GCC_FLAGS)",
    "LDFLAGS := $(ZCODE_GCC_FLAGS)",
    "app.so: m.o",
    "\t$(CC) -shared -nostartfiles -Wl,-e,main m.o -o app.so $(LDFLAGS)",
    "m.o: m.c",
    "\t$(CC) -c m.c -o m.o $(CFLAGS)",
    "override CFLAGS := $(filter-out -mandroid-version-min=%,$(CFLAGS)) -mandroid-version-min=34",
    "override LDFLAGS := $(filter-out -mandroid-version-min=%,$(LDFLAGS)) -mandroid-version-min=34",
    "hi.so: hi.o",
    "\t$(CC) -shared -nostartfiles -Wl,-e,main hi.o -o hi.so $(LDFLAGS)",
    "hi.o: m.c",
    "\t$(CC) -c m.c -o hi.o $(CFLAGS)",
    "",
  ].join("\n"));

  for (const flags of [shellFlags, builtinFlags]) {
    const log = join(scratch, `make-${Math.random().toString(16).slice(2)}.jsonl`);
    const env = { ...process.env, PATH: `${shellGccFiles}/bin:/usr/bin:/bin`, HOME: shellHome, ZCODE_GCC_FLAGS: flags, GCC_MODEL_LOG: log, GCC_MODEL_DEVICE_SDK: "34" };
    // 默认 Makefile（去掉 override 两行再跑）测 ZCODE_GCC_FLAGS 默认 API29。
    const plainMk = join(mkDir, "Makefile.default");
    writeFileSync(plainMk, readFileSync(join(mkDir, "Makefile"), "utf8").split("\n").filter((l) => !l.startsWith("override ")).join("\n"));
    const r1 = run(hostMake, ["-B", "-f", plainMk, "app.so"], { cwd: mkDir, env });
    assert.equal(r1.status, 0, r1.out);
    const logs1 = readModelLog(log);
    assert.ok(logs1.length >= 2, `make 应产生编译和链接两次编译器调用：${JSON.stringify(logs1)}`);
    for (const entry of logs1) {
      assert.equal(entry.plan.apiMin, "29", "Makefile 经 ZCODE_GCC_FLAGS 编译和链接都要目标 API29");
      assert.equal(entry.plan.apiMinOptionCount, 1);
      assert.deepEqual(entry.plan.linkLibraries, []);
    }

    writeFileSync(log, "");
    const r2 = run(hostMake, ["-B", "-f", "Makefile", "hi.so"], { cwd: mkDir, env });
    assert.equal(r2.status, 0, r2.out);
    const logs2 = readModelLog(log);
    assert.ok(logs2.length >= 2);
    for (const entry of logs2) {
      assert.equal(entry.plan.apiMin, "34", "filter-out 替换后显式 API34 生效");
      assert.equal(entry.plan.apiMinOptionCount, 1, "filter-out 后不会残留两个 -mandroid-version-min");
      assert.equal(entry.plan.minSdkMacroDefCount, 1);
    }
  }
});

// ── 2. 完整 ZCode CMake 工具链生成 / Ninja 构建 / 链接计划与配置期边界 ──────────

test("完整 zcode-toolchain.cmake + Platform + 真实 libzcwrap + 真实 project-env：opt-in 链接计划与默认不变", () => {
  const files = join(scratch, "ztc-app", "files");
  const bin = join(files, "bin");
  const tcDir = join(files, "share", "zcode-cmake");
  const nativeDir = join(scratch, "ztc-native");
  const project = join(files, "home/.zcode/workspace/ub-proj");
  for (const d of [bin, tcDir, nativeDir, project, join(files, "run"), join(files, "home")]) mkdirSync(d, { recursive: true });
  cpSync(join(root, "android/prebuilts/cmake/share/zcode-cmake"), tcDir, { recursive: true });
  makeGccDataTree(files);

  // 用真实宿主 libzcwrap.so 作为 files/bin/zc-gcc、zc-g++；它的 native 目录指向另一份宿主编译的 libzcwrap 与模型驱动。
  for (const name of ["libzcwrap.so"]) cpSync(hostWrap, join(nativeDir, name));
  writeModelLauncher(join(nativeDir, "libzcgcc.so"));
  writeModelLauncher(join(nativeDir, "libzcgpp.so"), { GCC_MODEL_IS_CXX: "1" });
  symlinkSync(join(nativeDir, "libzcwrap.so"), join(bin, "zc-gcc"));
  symlinkSync(join(nativeDir, "libzcwrap.so"), join(bin, "zc-g++"));
  for (const name of ["gcc-ar", "gcc-ranlib"]) writeModelLauncher(join(bin, name), { GCC_MODEL_IS_AR: "1" });
  for (const name of ["nm", "objcopy", "strip", "ld"]) writeModelLauncher(join(bin, name));
  writeScript(join(bin, "zcode-build-env"), "#!/bin/sh\nprintf '2\\n'\n");
  writeScript(join(bin, "zc-run"), "#!/bin/sh\nprintf 'zc-run %s\\n' \"$*\" >> \"${ZCODE_RUN_LOG:-/dev/null}\"\nexit 0\n");
  // 真实编译 zcode-project-env.c 与 tools/build-native.sh 中 zcprojenv 的编译口径一致。
  runChecked("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-fPIE", "-pie", join(root, "tools/native/zcode-project-env.c"), "-o", join(bin, "zcode-project-env")]);

  // 开关用于测试「开关后重配置清理」；CMAKE_C_FLAGS 由命令行显式注入以验证 helper 不改 CACHE。
  writeFileSync(join(project, "before.rsp"), "-fsanitize=undefined,float-divide-by-zero\n");
  writeFileSync(join(project, "link_before.rsp"), "-fsanitize=address\n");
  writeFileSync(join(project, "c_ub.c"), "int main(void) { return 0; }\n");
  writeFileSync(join(project, "plain.c"), "int main(void) { return 1; }\n");
  writeFileSync(join(project, "cxx_ub.cpp"), "int main() { return 0; }\n");
  writeFileSync(join(project, "lib.cpp"), "extern \"C\" int f() { return 1; }\n");
  writeFileSync(join(project, "stat.c"), "int g(void) { return 2; }\n");
  writeFileSync(join(project, "CMakeLists.txt"), [
    "cmake_minimum_required(VERSION 3.25)",
    "project(UbTrapGen LANGUAGES C CXX)",
    "enable_testing()",
    "option(ENABLE_UB_TRAP \"enable trap on trap_c\" ON)",
    // clean_old：完全不设 sanitizer 的旧目标（验证默认 flags 和命令行完全不变）
    "add_executable(clean_old clean.c)",
    // plain_c：自己在 target 级加了非 trap -fsanitize=undefined 但未启用 trap（链接反例，必须拉 -lubsan 失败）
    "add_executable(plain_c plain.c)",
    "target_compile_options(plain_c PRIVATE -fsanitize=undefined)",
    "target_link_options(plain_c PRIVATE -fsanitize=undefined)",
    "add_executable(trap_c c_ub.c)",
    "target_compile_options(trap_c PRIVATE -fsanitize=undefined)",
    "target_link_options(trap_c PRIVATE -fsanitize=undefined)",
    "if(ENABLE_UB_TRAP)",
    "  zcode_enable_sanitizer(trap_c undefined-trap)",
    "  zcode_enable_sanitizer(trap_c undefined-trap)", // 幂等测试
    "endif()",
    "add_executable(trap_cxx cxx_ub.cpp)",
    "target_compile_options(trap_cxx PRIVATE \"@${CMAKE_SOURCE_DIR}/before.rsp\")",
    "target_link_options(trap_cxx PRIVATE \"@${CMAKE_SOURCE_DIR}/link_before.rsp\")",
    "zcode_enable_sanitizer(trap_cxx undefined-trap)",
    "add_executable(rsp_c c_ub.c)",
    "target_compile_options(rsp_c PRIVATE -DUSER_FLAG=1)",
    "zcode_enable_sanitizer(rsp_c undefined-trap)",
    "add_library(shared_trap SHARED lib.cpp)",
    "zcode_enable_sanitizer(shared_trap undefined-trap)",
    "add_library(static_trap STATIC stat.c)",
    "zcode_enable_sanitizer(static_trap undefined-trap)",
    "get_target_property(_m trap_c ZCODE_SANITIZER_MODE)",
    "get_target_property(_f trap_c ZCODE_SANITIZER_FLAGS)",
    "get_target_property(_pm clean_old ZCODE_SANITIZER_MODE)",
    "message(STATUS \"PROP trap_c mode=${_m} flags=${_f} plain=${_pm}\")",
    "message(STATUS \"CACHE_FLAG=[${CMAKE_C_FLAGS}]\")",
    "",
  ].join("\n"));
  writeFileSync(join(project, "clean.c"), "int main(void) { return 0; }\n");

  const configure = (buildName, extra = [], switchOn = "ON") => {
    const b = join(scratch, buildName);
    const log = join(b + ".model-log.jsonl");
    rmSync(b, { recursive: true, force: true });
    rmSync(log, { force: true });
    const env = {
      ...process.env,
      ZCODE_P26_APP_DIR: join(scratch, "ztc-app"),
      ZCODE_PROJECT_DIR: project,
      ZCODE_RUN_LOG: join(b, "zc-run.log"),
      GCC_MODEL_LOG: log,
      GCC_MODEL_DEVICE_SDK: "34",
    };
    delete env.FETCHCONTENT_BASE_DIR;
    delete env.CPM_SOURCE_CACHE;
    const r = run(hostCmake, [
      "-S", project, "-B", b, "-G", "Ninja",
      `-DCMAKE_MAKE_PROGRAM=${hostNinja}`,
      `-DCMAKE_TOOLCHAIN_FILE=${join(tcDir, "zcode-toolchain.cmake")}`,
      `-DENABLE_UB_TRAP=${switchOn}`,
      ...extra,
    ], { env });
    return { ...r, build: b, log, env };
  };

  const ambFlags = "-DENV_CFLAG=1";
  const c = configure("ztc-ambient", [`-DCMAKE_C_FLAGS=${ambFlags}`], "ON");
  assert.equal(c.status, 0, c.out);
  assert.ok(c.out.includes("PROP trap_c mode=undefined-trap") && c.out.includes("plain=_pm-NOTFOUND"), c.out);
  assert.ok(c.out.includes(`CACHE_FLAG=[${ambFlags}]`), "helper 不得改写用户 CMAKE_C_FLAGS 缓存");

  // trap 目标（含 helper 前已有非 trap target flags / @rsp 的 trap_c 与 trap_cxx）构建成功，
  // 证明链接计划里不含 -lubsan/-lasan；同样带非 trap target flags 但未 opt-in 的 plain_c 链接失败。
  const bok = run(hostNinja, ["-C", c.build, "clean_old", "trap_c", "trap_cxx", "rsp_c", "shared_trap", "static_trap", "-v"], { env: c.env });
  assert.equal(bok.status, 0, `trap 目标应能链接成功：\n${bok.out}`);
  const bbad = run(hostNinja, ["-C", c.build, "plain_c", "-v"], { env: c.env });
  assert.notEqual(bbad.status, 0, `未 opt-in 却带 -fsanitize=undefined 的目标应链接失败（反例证明检查有牙）：\n${bbad.out}`);
  assert.match(bbad.out, /cannot find -lubsan/);

  // 从模型日志核对每次链接调用的计划与实际 argv 顺序（不是字符串假设）。
  const logs = readModelLog(c.log);
  const failedLinks = logs.filter((e) => e.plan && e.plan.linkLibraries && e.plan.linkLibraries.includes("-lubsan"));
  assert.ok(failedLinks.length >= 1, "plain_c 链接失败应来自真实链接计划含 -lubsan");
  const trapLink = logs.filter((e) => e.plan && e.plan.links && e.plan.ok && e.argv.includes("-fsanitize-trap=undefined") && !e.argv.includes("-c"));
  assert.ok(trapLink.length >= 3, `应有 trap 可执行链接记录：${logs.length}`);
  for (const entry of trapLink) {
    assert.deepEqual(entry.plan.linkLibraries, [], `trap 链接计划含运行库：${JSON.stringify(entry.plan.linkLibraries)}`);
    assert.equal(entry.plan.apiMin, "29", "CMake zc-gcc 链接也默认 API29（不跟随设备 34）");
    assert.equal(entry.plan.apiMinOptionCount, 1, "CMake link argv 不应有重复 -mandroid-version-min");
  }
  // Ninja 真实 link 命令：最后一个 -fsanitize-trap=undefined 必须在早先的非 trap -fsanitize=undefined 之后。
  const ninjaCmds = runChecked(hostNinja, ["-C", c.build, "-t", "commands", "trap_c"]).stdout.trim().split("\n");
  const linkCmd = ninjaCmds[ninjaCmds.length - 1];
  assert.ok(linkCmd.includes("-fsanitize=undefined"), `link 命令应含早先 target flag 便于验证覆盖顺序：${linkCmd}`);
  assert.ok(linkCmd.lastIndexOf("-fsanitize-trap=undefined") > linkCmd.indexOf("-fsanitize=undefined"), "helper flags 必须排在先前非 trap flags 之后");

  // trap_c 重复启用两次但选项只出现一次（幂等，不堆积 flags）。
  const trapCompileLine = runChecked(hostNinja, ["-C", c.build, "-t", "commands", "trap_c"]).stdout.split("\n")[0];
  const countSub = (s, sub) => s.split(sub).length - 1;
  assert.equal(countSub(trapCompileLine, "-fsanitize-trap=undefined"), 1, `重复调用 helper 不应重复追加 flags：${trapCompileLine}`);

  // 默认无 CMAKE_C_FLAGS 时：旧目标 clean_old 的编译/链接命令完全没有任何 sanitizer 参数。
  const c0 = configure("ztc-default", [], "ON");
  assert.equal(c0.status, 0, c0.out);
  const cleanBuild = run(hostNinja, ["-C", c0.build, "clean_old"], { env: c0.env });
  assert.equal(cleanBuild.status, 0, cleanBuild.out);
  const cleanCmds = runChecked(hostNinja, ["-C", c0.build, "-t", "commands", "clean_old"]).stdout;
  assert.equal(/-f(?:no-)?sanitize/.test(cleanCmds), false, `默认旧目标 flags 不能出现 sanitizer：${cleanCmds}`);

  // 开关 ON -> OFF 同一 build 目录重配置：trap_c 的编译和链接规则清掉全部 sanitizer flags（CMAKE_C_FLAGS 不动）。
  const off = run(hostCmake, ["-S", project, "-B", c.build, `-DENABLE_UB_TRAP=OFF`], { env: c.env });
  assert.equal(off.status, 0, off.out);
  const buildNinjaOff = readFileSync(join(c.build, "build.ninja"), "utf8");
  const trapBlocks = (buildNinjaOff.match(/build [^\n]*trap_c\.so[^\n]*(?:\n  [^\n]*)*|build CMakeFiles\/trap_c\.dir\/[^\n]*(?:\n  [^\n]*)*/g) || []).join("\n");
  assert.equal(/-fno-sanitize|-fsanitize-trap/.test(trapBlocks), false, `开关 OFF 重配置后 trap_c 规则仍残留 helper flags：${trapBlocks}`);
  assert.ok(trapBlocks.includes("FLAGS = -DENV_CFLAG=1 -fsanitize=undefined"), "用户在 CMakeLists 里自己写的 flag 不应被误删（只清理 helper 自己的）");
  assert.match(readFileSync(join(c.build, "CMakeCache.txt"), "utf8"), new RegExp(`CMAKE_C_FLAGS:STRING=${escapeRegExp(ambFlags)}`), "CMAKE_C_FLAGS 缓存应保持用户原值");

  // 边界事实：把非 trap -fsanitize=undefined 直接放进全局 CMAKE_C_FLAGS 会连工具链自身的 try_compile 链接检查都卡住
  // （try_compile 也使用 CMAKE_C_FLAGS，会拉 -lubsan）——这正是接口坚持 target 级 PRIVATE 而不写全局 flags 的原因。
  const globalBad = configure("ztc-global-nontrap", ["-DCMAKE_C_FLAGS=-fsanitize=undefined"], "ON");
  assert.notEqual(globalBad.status, 0, "全局非 trap CMAKE_C_FLAGS 应使工具链 try_compile 链接失败");
  assert.match(globalBad.out, /cannot find -lubsan/);

  // 非法接口用例：配置期真实失败并给出中文明确原因。
  const badCases = [
    ["zcode_enable_sanitizer(does_not_exist undefined-trap)", /目标不存在/],
    ["add_executable(x plain.c)\nzcode_enable_sanitizer(x address)", /仅支持undefined-trap/],
    ["add_executable(x plain.c)\nzcode_enable_sanitizer(x undefined)", /仅支持undefined-trap/],
    ["add_executable(x plain.c)\nzcode_enable_sanitizer(x vptr-trap)", /仅支持undefined-trap/],
    ["add_executable(x plain.c)\nzcode_enable_sanitizer(x undefined-trap extra)", /用法为/],
    ["add_library(iface INTERFACE)\nzcode_enable_sanitizer(iface undefined-trap)", /没有自己的编译步骤/],
    ["add_library(imp SHARED IMPORTED)\nzcode_enable_sanitizer(imp undefined-trap)", /IMPORTED/],
  ];
  for (let i = 0; i < badCases.length; i++) {
    const [body, re] = badCases[i];
    const pdir = join(scratch, `bad-iface-${i}`);
    mkdirSync(pdir, { recursive: true });
    writeFileSync(join(pdir, "plain.c"), "int main(void){return 0;}\n");
    writeFileSync(join(pdir, "CMakeLists.txt"), `cmake_minimum_required(VERSION 3.25)\nproject(Bad LANGUAGES C)\n${body}\n`);
    const r = run(hostCmake, [
      "-S", pdir, "-B", join(pdir, "b"), "-G", "Ninja",
      `-DCMAKE_MAKE_PROGRAM=${hostNinja}`,
      `-DCMAKE_TOOLCHAIN_FILE=${join(tcDir, "zcode-toolchain.cmake")}`,
    ], { env: c.env });
    assert.notEqual(r.status, 0, `第 ${i} 个非法用法必须配置失败：${body}`);
    assert.match(r.out.replace(/\s+/g, ""), re, `第 ${i} 个非法用例报错不符：${r.out}`);
  }
});

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── 3. 真实宿主 clang/clang++：编译、链接、运行 SIGTRAP、CTest、顺序覆盖、开关清理、try_run ──

test("真实宿主 C/C++：SIGTRAP、CTest 真实信号断言与 WILL_FAIL 反例、try_run 与顺序覆盖、开关重配置清理", () => {
  const dir = join(scratch, "host-rt");
  mkdirSync(dir, { recursive: true });
  const ubC = [
    "#include <limits.h>",
    "#include <stdio.h>",
    "#include <string.h>",
    "int main(int argc, char **argv) {",
    '    puts("BEFORE"); fflush(stdout);',
    "    if (argc > 1 && strcmp(argv[1], \"skip\") == 0) { printf(\"SKIP_OK\\n\"); return 0; }",
    "    volatile int a = INT_MAX; volatile int b = 1;",
    "    int r = a + b;",
    '    printf("CONTINUED %d\\n", r);',
    "    return 0;",
    "}",
  ].join("\n");
  const ubCxx = [
    "#include <climits>",
    "#include <cstdio>",
    "#include <cstring>",
    "#include <string>",
    "int main(int argc, char **argv) {",
    '    std::string tag = "CXX_OK";',
    '    printf("%s argc=%d\\n", tag.c_str(), argc); fflush(stdout);',
    '    if (argc > 1 && std::strcmp(argv[1], "ok") == 0) return 0;',
    "    volatile int a = INT_MAX; volatile int b = 1;",
    "    int r = a + b;",
    '    std::printf("CONTINUED %d\\n", r);',
    "    return 0;",
    "}",
  ].join("\n");
  const plainOk = "#include <stdio.h>\nint main(void) { puts(\"PLAIN_OK\"); return 0; }\n";
  const abortSrc = "#include <cstdlib>\nint main(void) { std::abort(); return 0; }\n";
  writeFileSync(join(dir, "ub.c"), ubC);
  writeFileSync(join(dir, "ub.cpp"), ubCxx);
  writeFileSync(join(dir, "ok.c"), plainOk);
  writeFileSync(join(dir, "abrt.c"), abortSrc.replace("#include <cstdlib>", "#include <stdlib.h>").replace("std::abort()", "abort()"));
  writeFileSync(join(dir, "try_plain.c"), "#include <stdio.h>\nint main(void){ puts(\"TRY_OK\"); return 0; }\n");
  // 顺序覆盖响应文件（放在 helper 前 / 后）
  writeFileSync(join(dir, "before_no_san.rsp"), "-fno-sanitize=all\n");
  writeFileSync(join(dir, "before_nontrap.rsp"), "-fsanitize=undefined,float-divide-by-zero\n");

  writeFileSync(join(dir, "CMakeLists.txt"), [
    "cmake_minimum_required(VERSION 3.25)",
    "project(HostTrapRt LANGUAGES C CXX)",
    "enable_testing()",
    `include(${JSON.stringify(join(root, "android/prebuilts/cmake/share/zcode-cmake/ZCodeHelpers.cmake"))})`,
    "option(ENABLE_UB_TRAP \"trap switch\" ON)",
    "set(ORDER_MODE \"pinned\" CACHE STRING \"override order mode\")",
    "set(CMAKE_CROSSCOMPILING_EMULATOR \"${CMAKE_SOURCE_DIR}/fake-zc-run\")",
    "",
    "# 旧目标：默认完全不带 sanitizer",
    "add_executable(plain_ub ub.c)",
    "# 正常对照（不 trap）",
    "add_executable(ok_c ok.c)",
    "add_test(NAME ok_c_test COMMAND ok_c)",
    "set_tests_properties(ok_c_test PROPERTIES PASS_REGULAR_EXPRESSION \"PLAIN_OK\")",
    "",
    "# C trap 目标（可开关，测试重配置清理）",
    "add_executable(trap_c ub.c)",
    "if(ENABLE_UB_TRAP)",
    "  zcode_enable_sanitizer(trap_c undefined-trap)",
    "endif()",
    "if(ORDER_MODE STREQUAL \"rsp-before-off\")",
    "  # 这段在主 helper 之前的顺序用另一目标测，见下",
    "endif()",
    "if(ORDER_MODE STREQUAL \"after-off\")",
    "  target_compile_options(trap_c PRIVATE -fno-sanitize=all)",
    "  target_link_options(trap_c PRIVATE -fno-sanitize=all)",
    "endif()",
    "if(ORDER_MODE STREQUAL \"rsp-after-off\")",
    "  target_compile_options(trap_c PRIVATE \"@${CMAKE_SOURCE_DIR}/before_no_san.rsp\")",
    "  target_link_options(trap_c PRIVATE \"@${CMAKE_SOURCE_DIR}/before_no_san.rsp\")",
    "endif()",
    "zcode_add_trap_test(assert_trap_c trap_c)",
    "add_test(NAME raw_trap_direct COMMAND trap_c)",
    "add_test(NAME raw_trap_willfail COMMAND trap_c)",
    "set_tests_properties(raw_trap_willfail PROPERTIES WILL_FAIL TRUE)",
    "",
    "# C++ trap 目标：正常模式 ok 输出不变，overflow 模式 trap",
    "add_executable(trap_cxx ub.cpp)",
    "zcode_enable_sanitizer(trap_cxx undefined-trap)",
    "add_test(NAME cxx_normal COMMAND trap_cxx ok)",
    "set_tests_properties(cxx_normal PROPERTIES PASS_REGULAR_EXPRESSION \"CXX_OK argc=2\")",
    "zcode_add_trap_test(assert_trap_cxx trap_cxx overflow \"arg with space\")",
    "",
    "# 通过 zcode_add_program 显式 emulator 的目标也走 zcode_add_trap_test",
    "add_executable(trap_prog ub.c)",
    "zcode_enable_sanitizer(trap_prog undefined-trap)",
    "zcode_add_trap_test(assert_trap_prog trap_prog)",
    "",
    "# 反例：zcode_add_trap_test 对正常退出和 SIGABRT 必须判失败",
    "zcode_add_trap_test(bad_should_not_pass_ok ok_c)",
    "add_executable(abrt_c abrt.c)",
    "zcode_add_trap_test(bad_should_not_pass_abrt abrt_c)",
    "",
    "# try_run 边界（目标级 opt-in 不能污染全局 try_run）",
    "try_run(TR_NORMAL_RUN TR_NORMAL_CC ${CMAKE_SOURCE_DIR} ${CMAKE_SOURCE_DIR}/try_plain.c RUN_OUTPUT_VARIABLE TR_NORMAL_OUT)",
    "message(STATUS \"TRY_NORMAL compile=${TR_NORMAL_CC} run=${TR_NORMAL_RUN} out=[${TR_NORMAL_OUT}]\")",
    `set(TRAP_TRY_FLAGS "-fno-sanitize=all;-fno-sanitize-trap=all;-fsanitize=undefined;-fsanitize-trap=undefined")`,
    "try_run(TR_TRAP_RUN TR_TRAP_CC ${CMAKE_SOURCE_DIR} ${CMAKE_SOURCE_DIR}/ub.c COMPILE_DEFINITIONS ${TRAP_TRY_FLAGS} RUN_OUTPUT_VARIABLE TR_TRAP_OUT)",
    "message(STATUS \"TRY_TRAP compile=${TR_TRAP_CC} run=${TR_TRAP_RUN} out=[${TR_TRAP_OUT}]\")",
    "",
  ].join("\n"));

  // 模拟 zc-run 的透明执行包装（验证 zcode_add_trap_test 走 CROSSCOMPILING_EMULATOR 时信号如实透传）
  writeScript(join(dir, "fake-zc-run"), '#!/bin/sh\nexec "$@"\n');

  const build = join(dir, "build");
  const configure = (extra = []) => {
    const r = run(hostCmake, [
      "-S", dir, "-B", build, "-G", "Ninja",
      `-DCMAKE_MAKE_PROGRAM=${hostNinja}`,
      `-DCMAKE_C_COMPILER=${hostClang}`,
      `-DCMAKE_CXX_COMPILER=${hostClangxx}`,
      "-DCMAKE_BUILD_TYPE=Debug", // -g，O0（CMake Debug 默认 -g）
      ...extra,
    ]);
    assert.equal(r.status, 0, r.out);
    return r;
  };
  const buildTargets = (...targets) => {
    const r = run(hostCmake, ["--build", build, "--parallel", "2", "--target", ...targets]);
    assert.equal(r.status, 0, r.out);
  };

  const c1 = configure(["-DENABLE_UB_TRAP=ON", "-DORDER_MODE=pinned"]);
  assert.match(c1.out, /TRY_NORMAL compile=TRUE run=0 out=\[TRY_OK/);
  assert.match(c1.out, /TRY_TRAP compile=TRUE run=FAILED_TO_RUN out=\[BEFORE/);
  assert.ok(c1.out.includes("SIGTRAP"), `try_run 的输出变量应如实带 SIGTRAP：${c1.out}`);

  buildTargets("plain_ub", "ok_c", "trap_c", "trap_cxx", "trap_prog", "abrt_c");
  // plain_ub 默认目标不带任何 sanitizer 参数（真实命令行检查）。
  const plainCmds = runChecked(hostNinja, ["-C", build, "-t", "commands", "plain_ub"]).stdout;
  assert.equal(/-f(?:no-)?sanitize/.test(plainCmds), false, `未 opt-in 的旧目标不能带 sanitizer flags：${plainCmds}`);
  assert.equal(/-f(?:no-)?sanitize/.test(readFileSync(join(build, "CMakeCache.txt"), "utf8").split("\n").filter((l) => l.startsWith("CMAKE_C_FLAGS:")).join("\n")), false);

  // C 与 C++ 的 trap 和正常样本真实行为（直接 spawnSync 看真实 signal / status，不只看 CTest 文本）。
  const cTrap = run(join(build, "trap_c"));
  assert.equal(cTrap.signal, "SIGTRAP", `trap_c 应以 SIGTRAP 被杀：status=${cTrap.status} out=${cTrap.out}`);
  assert.equal(cTrap.status, null);
  assert.match(cTrap.stdout, /BEFORE/);
  assert.ok(!cTrap.stdout.includes("CONTINUED") && !cTrap.out.includes("runtime error"), `trap 产物不应继续执行也不应有报告文本：${cTrap.out}`);
  const cSkip = run(join(build, "trap_c"), ["skip"]);
  assert.equal(cSkip.status, 0, "插桩后的正常路径输出/退出码不变");
  assert.match(cSkip.stdout, /SKIP_OK/);
  const shellRc = run("bash", ["-c", `"${join(build, "trap_c")}" >/dev/null 2>&1; echo rc=$?`]);
  assert.ok(shellRc.stdout.includes("rc=133"), `shell 里 SIGTRAP 退出码应为 133：${shellRc.stdout}`);

  const plainRun = run(join(build, "plain_ub"));
  assert.equal(plainRun.status, 0, "未插桩的同源溢出样本默认继续执行，不 trap（默认行为完全不变）");
  assert.match(plainRun.stdout, /CONTINUED/);

  const cxxTrap = run(join(build, "trap_cxx"), ["overflow", "arg with space"]);
  assert.equal(cxxTrap.signal, "SIGTRAP", `C++ trap 样本应 SIGTRAP：${cxxTrap.out}`);
  const cxxOk = run(join(build, "trap_cxx"), ["ok"]);
  assert.equal(cxxOk.status, 0, cxxOk.out);
  assert.match(cxxOk.stdout, /CXX_OK argc=2/);

  // zcode_add_trap_test 通过（含 C 走默认 emulator、显式 emulator 的 trap_prog、带空格参数 C++）：
  const goodTests = runChecked(hostCtest, ["--test-dir", build, "-R", "^(assert_trap_c|assert_trap_cxx|assert_trap_prog|ok_c_test|cxx_normal)$", "--output-on-failure"]);
  assert.match(goodTests.stdout, /100% tests passed out of 5/, goodTests.stdout);

  // CTest 原生 add_test 与 WILL_FAIL TRUE 对 trap 都是 SIGTRAP 失败（ctest rc=8）。
  const raw = run(hostCtest, ["--test-dir", build, "-R", "^raw_trap_"]);
  assert.equal(raw.status, 8, `raw CTest 应失败（rc=8）：${raw.out}`);
  assert.equal((raw.stdout.match(/SIGTRAP\*\*\*Exception:/g) || []).length, 2, `两个 raw 测试都应 SIGTRAP：${raw.stdout}`);
  assert.match(raw.stdout, /raw_trap_direct \(SIGTRAP\)/);
  assert.match(raw.stdout, /raw_trap_willfail \(SIGTRAP\)/);

  // zcode_add_trap_test 对 exit 0 和 SIGABRT 必须失败，不能假阳性。
  const bad = run(hostCtest, ["--test-dir", build, "-R", "^bad_should_not_pass_"]);
  assert.equal(bad.status, 8);
  assert.match(bad.stdout, /bad_should_not_pass_ok \(Failed\)/);
  assert.match(bad.stdout, /bad_should_not_pass_abrt \(Failed\)/);

  // 用一个专用简洁 CMakeLists 精确控制 target_compile_options / @rsp / CMAKE_C_FLAGS 与 zcode_enable_sanitizer 的先后：
  const ordDir = join(scratch, "order-precise");
  mkdirSync(ordDir, { recursive: true });
  writeFileSync(join(ordDir, "ub.c"), ubC);
  writeFileSync(join(ordDir, "off.rsp"), "-fno-sanitize=all\n");
  writeFileSync(join(ordDir, "off_trap_only.rsp"), "-fno-sanitize-trap=undefined\n");
  writeFileSync(join(ordDir, "on_nontrap.rsp"), "-fsanitize=undefined,float-divide-by-zero\n");
  writeFileSync(join(ordDir, "CMakeLists.txt"), [
    "cmake_minimum_required(VERSION 3.25)",
    "project(OrderProbe C)",
    `include(${JSON.stringify(join(root, "android/prebuilts/cmake/share/zcode-cmake/ZCodeHelpers.cmake"))})`,
    "add_executable(before_rsp ub.c)",
    "target_compile_options(before_rsp PRIVATE \"@${CMAKE_SOURCE_DIR}/off.rsp\")",
    "target_link_options(before_rsp PRIVATE \"@${CMAKE_SOURCE_DIR}/off.rsp\")",
    "zcode_enable_sanitizer(before_rsp undefined-trap)",
    "add_executable(after_rsp ub.c)",
    "zcode_enable_sanitizer(after_rsp undefined-trap)",
    "target_compile_options(after_rsp PRIVATE \"@${CMAKE_SOURCE_DIR}/off.rsp\")",
    "target_link_options(after_rsp PRIVATE \"@${CMAKE_SOURCE_DIR}/off.rsp\")",
    "add_executable(after_trap_off ub.c)",
    "zcode_enable_sanitizer(after_trap_off undefined-trap)",
    "target_compile_options(after_trap_off PRIVATE \"@${CMAKE_SOURCE_DIR}/off_trap_only.rsp\")",
    "target_link_options(after_trap_off PRIVATE \"@${CMAKE_SOURCE_DIR}/off_trap_only.rsp\")",
    "add_executable(after_nontrap ub.c)",
    "zcode_enable_sanitizer(after_nontrap undefined-trap)",
    "target_compile_options(after_nontrap PRIVATE \"@${CMAKE_SOURCE_DIR}/on_nontrap.rsp\")",
    "target_link_options(after_nontrap PRIVATE \"@${CMAKE_SOURCE_DIR}/on_nontrap.rsp\")",
    "",
  ].join("\n"));
  const ordB = join(ordDir, "b");
  runChecked(hostCmake, [
    "-S", ordDir, "-B", ordB, "-G", "Ninja", `-DCMAKE_MAKE_PROGRAM=${hostNinja}`,
    `-DCMAKE_C_COMPILER=${hostClang}`,
    "-DCMAKE_C_FLAGS=-fsanitize=undefined,float-divide-by-zero", // 环境级非 trap：比所有 target 选项早，应被 helper 覆盖
  ]);
  runChecked(hostCmake, ["--build", ordB]);
  const beforeRspRun = run(join(ordB, "before_rsp"));
  assert.equal(beforeRspRun.signal, "SIGTRAP", `helper 之前的 @rsp/-CMAKE_C_FLAGS 不应破坏 trap：${beforeRspRun.out}`);
  assert.ok(!beforeRspRun.out.includes("runtime error"), "ambient 非 trap 已被清空，不应打印 runtime error");
  const afterRspRun = run(join(ordB, "after_rsp"));
  assert.equal(afterRspRun.signal, null, "用户后加的 @rsp(-fno-sanitize=all) 显式覆盖后不应再 trap");
  assert.equal(afterRspRun.status, 0, afterRspRun.out);
  assert.match(afterRspRun.stdout, /CONTINUED/);
  const afterTrapOffRun = run(join(ordB, "after_trap_off"));
  assert.equal(afterTrapOffRun.signal, null, "后加 -fno-sanitize-trap=undefined 清掉 trap 位后不应再 SIGTRAP");
  assert.match(afterTrapOffRun.out, /runtime error/);
  assert.match(afterTrapOffRun.stdout, /CONTINUED/);
  // 独立掩码验证：后加 -fsanitize=undefined,float-divide-by-zero 只增 flag_sanitize 位、不清 trap 位 -> undefined 仍 trap。
  const afterNonTrapRun = run(join(ordB, "after_nontrap"));
  assert.equal(afterNonTrapRun.signal, "SIGTRAP", "独立掩码下后加 -fsanitize= 不清除 trap 位，undefined 仍应 trap");
  assert.ok(!afterNonTrapRun.out.includes("runtime error"));

  // 回到主目录：测重配置 ON -> OFF -> ON（同一 build 目录）与 flags 清理，再验证 ON 环境非 trap 时仍能 trap。
  configure(["-DCMAKE_C_FLAGS=-fsanitize=undefined,float-divide-by-zero", "-DORDER_MODE=pinned", "-DENABLE_UB_TRAP=ON"]);
  buildTargets("trap_c");
  assert.equal(run(join(build, "trap_c")).signal, "SIGTRAP", "CMAKE_C_FLAGS 非 trap 环境下 trap_c 仍应 SIGTRAP");

  configure(["-DENABLE_UB_TRAP=OFF", "-DCMAKE_C_FLAGS=", "-DORDER_MODE=pinned"]);
  buildTargets("trap_c");
  const offNinja = readFileSync(join(build, "build.ninja"), "utf8");
  const trapBlockOff = offNinja.split(/\n\s*\n/)
    .filter((p) => /(^|\n)build (CMakeFiles\/trap_c\.dir\/[^\s]*|trap_c:)\s/.test(p)).join("\n");
  assert.ok(trapBlockOff.length > 0 && !trapBlockOff.includes("trap_cxx"), "段落过滤必须只选中 trap_c");
  assert.equal(/-f(no-)?sanitize/.test(trapBlockOff), false, `OFF 重配置后 trap_c build 规则残留 flags：${trapBlockOff}`);
  const offRun = run(join(build, "trap_c"));
  assert.equal(offRun.status, 0, `OFF 重配置后不应再 trap：${offRun.out}`);
  assert.match(offRun.stdout, /CONTINUED/);

  configure(["-DENABLE_UB_TRAP=ON", "-DCMAKE_C_FLAGS=", "-DORDER_MODE=pinned"]);
  buildTargets("trap_c");
  assert.equal(run(join(build, "trap_c")).signal, "SIGTRAP", "OFF 后再 ON 必须重新生效 SIGTRAP");
});

// ── 4. 仓库内已重编原生 wrapper / JNI 清单 / 改动边界 + NDK 交叉编译 ELF 对照 ─────

test("仓库内 libzcwrap.so 与源码指纹、JNI 清单一致；ELF API29/16KB/依赖不变；护栏与 GDB 未改", () => {
  const jniDir = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a");
  const lib = join(jniDir, "libzcwrap.so");
  const src = readFileSync(join(root, "tools/native/zcode-gcc-wrapper.c"));
  const fp = createHash("sha256").update(src).digest("hex").slice(0, 16);
  assert.equal(readFileSync(join(root, "tools/native/zcwrap.fp"), "utf8").trim(), fp, "zcwrap.fp 应等于源码指纹");
  assert.ok(readFileSync(lib).toString("latin1").includes(`zc-native-fp: ${fp}`), "libzcwrap.so 内嵌指纹应与源码一致");
  const manifest = readFileSync(join(root, "android/prebuilts/jniLibs/SHA256SUMS.txt"), "utf8");
  const sha = createHash("sha256").update(readFileSync(lib)).digest("hex");
  assert.ok(manifest.includes(`${sha}  libzcwrap.so\n`), "JNI SHA256SUMS.txt 未记录新 libzcwrap.so 的 sha256");

  const info = inspectElf(lib);
  assert.equal(info.noteApi, 29, "libzcwrap.so ELF note API 应为 29");
  assert.deepEqual(info.needed.slice().sort(), ["libc.so", "libdl.so"].sort(), "libzcwrap.so DT_NEEDED 不应变化");
  assert.ok(info.loads.every((l) => l.align === 0x4000), "libzcwrap.so LOAD 必须 16KB 对齐");

  // git 变更边界：本功能不得改 run.c / GDB 会话服务、broker 与沙箱。
  // guard.c 允许且只允许本轮经审查的 remove() 写护栏补齐；其它 runner/运行时变化仍按白名单拒绝。
  // README、版本文件、品牌和其它经审查的功能不属于 sanitizer 的判定范围，不能用全仓唯一 diff 误伤整合。
  const diff = runChecked("git", ["-C", root, "diff", "--name-only", "HEAD"]).stdout.split("\n").filter(Boolean);
  for (const forbidden of [
    "tools/native/run.c", "tools/native/zcode-project-env.c", "tools/native/gdb-sandbox.c",
    "engine/gdb/server.mjs", "engine/gdb/protocol.mjs", "engine/gdb/session.mjs", "engine/gdb/sandbox.mjs",
    "engine/gdb/target.mjs", "engine/gdb/broker.mjs",
  ]) {
    assert.ok(!diff.includes(forbidden), `禁改文件被改动了：${forbidden}`);
  }
  const allowedSoChanges = new Set([
    "android/prebuilts/jniLibs/arm64-v8a/libzcwrap.so",
    "android/prebuilts/jniLibs/arm64-v8a/libpoppler.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcpdftotext.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcpdftoppm.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcpdfinfo.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcpopplerwrap.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcguard.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcguard31.so",
    "android/prebuilts/jniLibs/arm64-v8a/libzcrun.so",
  ]);
  const changedSo = diff.filter((f) => f.startsWith("android/prebuilts/jniLibs/arm64-v8a/"));
  if (!changedSo.includes("android/prebuilts/jniLibs/arm64-v8a/libzcwrap.so")) {
    // 1.7.7 基线已包含正确的 API29 wrapper 时，不强造一次无意义重编；但必须证明当前文件与该基线逐字节一致。
    runChecked("git", ["-C", root, "diff", "--quiet", "HEAD", "--", "android/prebuilts/jniLibs/arm64-v8a/libzcwrap.so"]);
  }
  for (const changed of changedSo) assert.ok(allowedSoChanges.has(changed), `sanitizer / Poppler 白名单外的原生载荷变化：${changed}`);
});

test("NDK API29 C/C++ 交叉编译同一组钉死 trap 参数：ELF 无 ubsan 依赖/未定义符号、API29、16KB；非 trap 对照有依赖", () => {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.HOME || "", "Library/Android/sdk");
  const ndk = process.env.ZCODE_NDK || join(sdk, "ndk", "27.2.12479018");
  const bin = join(ndk, "toolchains", "llvm", "prebuilt", "darwin-x86_64", "bin");
  const clang = join(bin, "aarch64-linux-android29-clang");
  const clangxx = join(bin, "aarch64-linux-android29-clang++");
  assert.ok(existsSync(clang) && existsSync(clangxx), "需要 NDK 27.2.12479018 做交叉编译静态核验");
  const readelf = join(bin, "llvm-readelf");
  const dir = join(scratch, "ndk-elf");
  mkdirSync(dir, { recursive: true });
  const cSrc = join(dir, "t.c");
  const cppSrc = join(dir, "t.cpp");
  const apiGuard = "#include <android/api-level.h>\n#if __ANDROID_API__ != 29\n#error __ANDROID_API__ must be 29\n#endif\n";
  writeFileSync(cSrc, apiGuard + "int main(void){ volatile int a=2147483647,b=1; return a+b; }\n");
  writeFileSync(cppSrc, apiGuard + "#include <vector>\n#include <cstdint>\nextern \"C\" int main(void){ volatile int a=2147483647,b=1; std::vector<int> v(4,1); return a+b+v[0]; }\n");

  for (const [name, compiler, src, extra] of [
    ["c-trap.so", clang, cSrc, ["-static-libgcc"]],
    ["cxx-trap.so", clangxx, cppSrc, ["-static-libstdc++", "-static-libgcc", "-Wl,--defsym,__dso_handle=0", "-pthread"]],
  ]) {
    const out = join(dir, name);
    runChecked(compiler, [
      ...PINNED, "-g", "-O2", "-fPIC", "-shared", "-nostartfiles", "-Wl,-e,main",
      "-Wl,-z,max-page-size=16384", ...extra, src, "-o", out, "-ldl", "-lc",
    ]);
    const info = inspectElf(out);
    // ZCode 链接规则用 -nostartfiles（不带 crtbegin 的 .note.android.ident）；有 note 时必须为 29，且上方已编译期断言 __ANDROID_API__==29。
    assert.ok(info.noteApi === null || info.noteApi === 29, `${name} 的 ELF note API 若存在应为 29：${info.noteApi}`);
    assert.ok(info.loads.every((l) => l.align === 0x4000), `${name} 必须 16KB 对齐：${JSON.stringify(info.loads)}`);
    assert.ok(!info.needed.some((n) => /ubsan|asan|tsan|hwasan/i.test(n)), `${name} DT_NEEDED 不能有 sanitizer 运行库：${info.needed.join(",")}`);
    assert.ok(info.undefSyms.every((s) => !s.startsWith("__ubsan_") && !s.startsWith("__asan_")), `${name} 不应有未定义 sanitizer 入口：${info.undefSyms.filter((s) => s.includes("san"))}`);
  }

  // C++ 非 trap 对照（NDK 默认能链上运行库）应带 ubsan 运行库依赖，说明上面的 trap 检查不是空过。
  const nonTrapOut = join(dir, "cxx-nontrap.so");
  runChecked(clangxx, ["-fsanitize=undefined", "-fPIC", "-shared", "-nostartfiles", "-Wl,-e,main", "-static-libstdc++", "-Wl,--defsym,__dso_handle=0", cppSrc, "-o", nonTrapOut]);
  const nonTrapInfo = inspectElf(nonTrapOut);
  assert.ok(nonTrapInfo.needed.some((n) => n.includes("ubsan")), `非 trap 对照应依赖 ubsan 运行库：${nonTrapInfo.needed.join(",")}`);
  assert.ok(nonTrapInfo.undefSyms.some((s) => s.startsWith("__ubsan_handle_")), "非 trap 对照应有 __ubsan_handle_ 未定义符号");
});

process.on("exit", () => {
  if (!failed) rmSync(scratch, { recursive: true, force: true });
});
console.log(`ok：${passed} 组 API29 / UBSan trap / CTest SIGTRAP / ELF 检查全部通过`);
