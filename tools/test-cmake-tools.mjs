#!/usr/bin/env node
// CMake / CTest / Ninja 接线专项离线测试（1.7.6）。
//   node tools/test-cmake-tools.mjs
//
// 覆盖：
//   1. cmake-tools.mjs：函数文件和 ~/.bashrc 标记块；cmake 配置默认参数与用户参数顺序；
//      --version / -E / -P / --install 不误加工具链；缺工具如实失败（不回落宿主）；
//      cmake --build / ninja / ctest 读 files/bin/zcode-build-env（1/2，失败保守 1），
//      用户显式 -j 优先但超预算 exit 2，环境变量不能抬高；独立脚本导出的稳定 ZCODE_* 变量。
//   1b. 项目依赖（采用 POC 原生 zcode-project-env）：从本仓库源码临时编译宿主助手，验证 hash / project 标记 /
//      两个项目隔离 / 桶内显式覆盖 / 桶外强制默认 / 真实 PWD / 软链与异常路径拒绝；工具链与 cmake-tools 保留
//      ZCODE_PROJECT_DIR，不自己算第二套缓存。
//   2. 工具链/Platform/Helpers 资产源、Kotlin 安装器/链接表/保护名单、main/build-engine 接线。
//   3. 资产打包脚本 tools/pack-cmake-runtime.py（临时夹具）：确定性 zip、--check、缺文件/篡改失败。
//   4. 本工程固定构建的宿主 CMake 4.5.2：files/bin/cmake + files/share/cmake-4.5 稳定视图下
//      CMAKE_COMMAND / CMAKE_CTEST_COMMAND / CMAKE_ROOT 与 ctest 自调用路径。
//
// 原生 Android 程序/正式资产由主会话后续复制；本测试不假设它们一定存在，也不伪造它们已存在。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { installShellFunctions, prepareCmakeTools } from "../engine/cmake-tools.mjs";
import { installShellFunctions as installProjectShellFunctions, normalizeProjectRoot } from "../engine/project-tools.mjs";
import { depsRoot } from "../engine/project-deps.mjs";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const assetsSource = join(root, "android", "prebuilts", "cmake");
const scratch = mkdtempSync(join(tmpdir(), "zcode-cmake-tools-"));
let passed = 0;
const test = (name, body) => {
  try {
    body();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(1);
  }
};
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hash16 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** 读 ELF64 小端的 DT_NEEDED（用于断言产物不依赖 libegcc/libestdc++）。 */
const elfNeeded = (data) => {
  assert.equal(data.readUInt8(4), 2, "不是 64 位 ELF");
  const phoff = Number(data.readBigUInt64LE(0x20));
  const phentsize = data.readUInt16LE(0x36);
  const phnum = data.readUInt16LE(0x38);
  let dynamic = null;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    if (data.readUInt32LE(off) === 2) {
      dynamic = { offset: Number(data.readBigUInt64LE(off + 8)), size: Number(data.readBigUInt64LE(off + 32)) };
    }
  }
  assert.ok(dynamic, "ELF 缺少 PT_DYNAMIC");
  let strtab = null;
  const needed = [];
  const entries = [];
  for (let off = dynamic.offset; off < dynamic.offset + dynamic.size; off += 16) {
    const tag = data.readBigInt64LE(off);
    if (tag === 0n) break;
    entries.push([tag, Number(data.readBigUInt64LE(off + 8))]);
  }
  for (const [tag, value] of entries) if (tag === 5n) strtab = value;
  assert.ok(strtab !== null, "ELF 缺少 DT_STRTAB");
  let strtabOffset = null;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    if (data.readUInt32LE(off) !== 1) continue;
    const p_offset = Number(data.readBigUInt64LE(off + 8));
    const p_vaddr = Number(data.readBigUInt64LE(off + 16));
    const p_filesz = Number(data.readBigUInt64LE(off + 32));
    if (p_vaddr <= strtab && strtab < p_vaddr + p_filesz) strtabOffset = p_offset + (strtab - p_vaddr);
  }
  assert.ok(strtabOffset !== null, "ELF DT_STRTAB 无法映射");
  for (const [tag, value] of entries) {
    if (tag !== 1n) continue;
    const start = strtabOffset + value;
    const end = data.indexOf(0, start);
    needed.push(data.subarray(start, end).toString());
  }
  return needed;
};

process.env.ZCODE_P26_FILE_GUARD_DRY = "1";
const require = createRequire(import.meta.url);

const RECORDER = (prog) => `#!/bin/sh
printf "PROG=${prog}\\n"
for a in "$@"; do printf "ARG=%s\\n" "$a"; done
printf "ENV_JOBS=%s\\n" "\${ZCODE_BUILD_JOBS-}"
printf "ENV_CMAKE_JOBS=%s\\n" "\${CMAKE_BUILD_PARALLEL_LEVEL-}"
printf "ENV_CTEST_JOBS=%s\\n" "\${CTEST_PARALLEL_LEVEL-}"
printf "ENV_CPM=%s\\n" "\${CPM_SOURCE_CACHE-}"
printf "ENV_PROJECT=%s\\n" "\${ZCODE_PROJECT_DIR-}"
printf "ENV_PREFIX=%s\\n" "\${PREFIX-}"
printf "ENV_FETCH=%s\\n" "\${FETCHCONTENT_BASE_DIR-}"
`;

function fakeApp({ budget = "1", budgetMode = "jobs", withCmds = true, withToolchain = true, withNinja = true, withBuildEnv = true } = {}) {
  const app = join(scratch, `app-${passed}-${Math.random().toString(16).slice(2)}`);
  const files = join(app, "files");
  const bin = join(files, "bin");
  const home = join(files, "home");
  const share = join(files, "share");
  const toolchainDir = join(share, "zcode-cmake");
  const gcc = join(files, "gcc");
  const version = "0123456789abcdef";
  const gccRoot = join(gcc, version);
  for (const dir of [bin, home, join(files, "run"), toolchainDir, join(toolchainDir, "Platform"), join(gccRoot, "lib/gcc/aarch64-linux-android/16"), join(gccRoot, "sysroot")]) {
    mkdirSync(dir, { recursive: true });
  }
  symlinkSync(version, join(gcc, "current"));
  if (withToolchain) {
    for (const relative of ["zcode-toolchain.cmake", "Platform/ZCode.cmake", "ZCodeHelpers.cmake"]) {
      writeFileSync(join(toolchainDir, relative), `# fake ${relative}\n`);
    }
  }
  if (withCmds) {
    for (const name of ["cmake", "ctest", "ninja"]) {
      if (name === "ninja" && !withNinja) continue;
      const file = join(bin, name);
      writeFileSync(file, RECORDER(name));
      chmodSync(file, 0o755);
    }
    if (!withNinja) rmSync(join(bin, "ninja"), { force: true });
  } else {
    rmSync(bin, { recursive: true, force: true });
    mkdirSync(bin, { recursive: true });
  }
  if (withBuildEnv && budgetMode !== "missing") {
    const helper = join(bin, "zcode-build-env");
    if (budgetMode === "jobs") {
      writeFileSync(helper, `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\nprintf '${budget}\\n'\n`);
    } else if (budgetMode === "fail") {
      writeFileSync(helper, `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\necho 'budget boom' >&2\nexit 7\n`);
    } else if (budgetMode === "zero") {
      writeFileSync(helper, `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\nprintf '0\\n'\n`);
    } else {
      writeFileSync(helper, `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\nprintf 'export ZCODE_BUILD_JOBS=3\\n'\n`);
    }
    chmodSync(helper, 0o755);
  }
  installShellFunctions(home);
  return { app, files, bin, home, share, toolchainDir, gcc, version, gccRoot };
}

function inBash(script, env, home, cwd) {
  const file = join(scratch, `case-${passed}-${Math.random().toString(16).slice(2)}.sh`);
  writeFileSync(file, ["set -e", '. "$HOME/.zcode/cmake-tools.sh"', script].join("\n"));
  const result = spawnSync("bash", [file], {
    encoding: "utf8",
    cwd: cwd || scratch,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, ...env },
  });
  return { code: result.status, out: result.stdout || "", err: result.stderr || "" };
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

function expectedCmakeEnv(app) {
  const prefix = join(app.share, "zcode-cmake", "android-prefix");
  return {
    ZCODE_CMAKE: join(app.bin, "cmake"),
    ZCODE_CTEST: join(app.bin, "ctest"),
    ZCODE_NINJA: join(app.bin, "ninja"),
    ZCODE_CMAKE_TOOLCHAIN: join(app.toolchainDir, "zcode-toolchain.cmake"),
    ZCODE_CMAKE_MAKE_PROGRAM: join(app.bin, "ninja"),
    ZCODE_ZC_GCC: join(app.bin, "zc-gcc"),
    ZCODE_ZC_GXX: join(app.bin, "zc-g++"),
    ZCODE_BUILD_ENV: join(app.bin, "zcode-build-env"),
    ZCODE_PROJECT_ENV: join(app.bin, "zcode-project-env"),
    ZCODE_CMAKE_SHARE: join(app.share, "cmake-4.5"),
    ZCODE_CMAKE_PREFIX: prefix,
    PREFIX: prefix,
  };
}

const argsOf = (result) => result.out.split("\n").filter((line) => line.startsWith("ARG=")).map((line) => line.slice(4));
const envOf = (result, key) => result.out.split("\n").find((line) => line.startsWith(`ENV_${key}=`))?.slice(`ENV_${key}=`.length);
const expectNoRun = (result, message) => {
  assert.notEqual(result.code, 0, message);
  assert.equal(result.out.includes("PROG="), false, `${message}：不应调用假工具\n${result.out}`);
};

/** 编译一个小型 C 夹具（Ninja wrapper 行为测试用）；没有宿主编译器返回 null。 */
function compileHostC(source, output, extra = []) {
  for (const cc of [process.env.CC, "cc", "clang"]) {
    if (!cc) continue;
    const result = spawnSync(cc, ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", ...extra, source, "-o", output], { encoding: "utf8" });
    if (result.status === 0 && existsSync(output)) return { compiler: cc, stderr: result.stderr };
  }
  return null;
}

/** 测试用最小假编译器：够 CMake 4.5.2 完成编译器识别/ABI 检测/生成 Ninja 规则；不是产品实现。 */
const MINI_FAKE_COMPILER = String.raw`import os, sys
mode = sys.argv[1]
args = sys.argv[2:]

def write(path, text, exe=False):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    if exe:
        try:
            os.chmod(path, 0o755)
        except OSError:
            pass

def parse(argv):
    out = {"output": None, "mf": None, "mt": None, "sources": [], "objects": [], "libs": [], "is_c": False, "is_E": False, "is_dM": False, "verbose": False, "sysroot": ""}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("-o", "-MF", "-MT", "-isystem", "-I", "-include", "-imacros", "-idirafter", "-iquote", "-x", "-L", "-u", "-T", "-e", "-B", "--sysroot"):
            if i + 1 < len(argv):
                v = argv[i + 1]
                if a == "-o":
                    out["output"] = v
                elif a == "-MF":
                    out["mf"] = v
                elif a == "-MT":
                    out["mt"] = v
                elif a == "--sysroot":
                    out["sysroot"] = v
                i += 2
                continue
        if a.startswith("--sysroot="):
            out["sysroot"] = a.split("=", 1)[1]
        elif a in ("-c", "-S"):
            out["is_c"] = True
        elif a == "-E":
            out["is_E"] = True
        elif a == "-dM":
            out["is_dM"] = True
        elif a == "-v":
            out["verbose"] = True
        elif a.startswith("-o") and len(a) > 2:
            out["output"] = a[2:]
        elif not a.startswith("-") and not a.startswith("@"):
            low = a.lower()
            if low.endswith((".c", ".cc", ".cpp", ".cxx", ".s", ".i")):
                out["sources"].append(a)
            elif low.endswith(".o"):
                out["objects"].append(a)
            elif low.endswith((".a", ".so")):
                out["libs"].append(a)
        i += 1
    return out

def content_for(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            text = f.read()
    except OSError:
        text = ""
    base = os.path.basename(path)
    chunks = []
    if "CompilerId" in base or "CMakeCCompilerId" in text or "info_compiler" in text:
        chunks.append("INFO:compiler[GNU]\nINFO:platform[Linux]\nINFO:arch[]\nINFO:compiler_version[16.2.0]\nINFO:standard_default[17]\nINFO:extensions_default[ON]\n")
    if "ABI" in base or "info_sizeof_dptr" in text or "CMakeCompilerABI" in text:
        chunks.append("INFO:sizeof_dptr[8]\nINFO:byte_order[LITTLE_ENDIAN]\nINFO:abi[ELF]\n")
    chunks.append(text)
    return "\n".join(chunks)

if "--version" in args:
    print(("gcc" if mode == "c" else "g++") + " (GCC) 16.2.0")
    sys.exit(0)
if "-dumpmachine" in args:
    print("aarch64-linux-android")
    sys.exit(0)
if "-dumpversion" in args:
    print("16.2.0")
    sys.exit(0)
if "-print-sysroot" in args:
    print(parse(args)["sysroot"])
    sys.exit(0)
for a in args:
    if a.startswith("-print-file-name=") or a.startswith("-print-prog-name="):
        print(a.split("=", 1)[1])
        sys.exit(0)
    if a == "-print-search-dirs":
        print("install: /nonexistent\nexpand: /nonexistent\nprograms: =/nonexistent\n")
        sys.exit(0)

info = parse(args)
if info["is_E"]:
    if info["is_dM"]:
        lines = ["#define __GNUC__ 16", "#define __GNUC_MINOR__ 2", "#define __GNUC_PATCHLEVEL__ 0", "#define __linux__ 1", "#define __ANDROID__ 1", "#define __aarch64__ 1", "#define __SIZEOF_POINTER__ 8"]
        if mode == "cxx":
            lines.append("#define __cplusplus 201703L")
        text = "\n".join(lines) + "\n"
    else:
        text = "".join(content_for(s) for s in info["sources"])
    if info["output"] and info["output"] != "-":
        write(info["output"], text)
    else:
        sys.stdout.write(text)
    sys.exit(0)

if info["verbose"]:
    sys.stderr.write("Using built-in specs.\nCOLLECT_GCC=/nonexistent/libzcgcc.so\nTarget: aarch64-linux-android\nThread model: posix\ngcc version 16.2.0 (GCC) \n")
    isystem = []
    for i, a in enumerate(args):
        if a == "-isystem" and i + 1 < len(args):
            isystem.append(args[i + 1])
    sys.stderr.write("#include <...> search starts here:\n")
    for pth in isystem:
        sys.stderr.write(" " + pth + "\n")
    if info["sysroot"]:
        sys.stderr.write(" " + info["sysroot"] + "/include\n")
    sys.stderr.write("End of search list.\n")
    if mode == "c":
        sys.stderr.write(" /usr/bin/ld --sysroot=/nonexistent -shared -o a.out -L/nonexistent -Bstatic -lestdc++ -Bdynamic -lm -lgcc -lgcc_eh -latomic_asneeded -lc -ldl -landroid-stb -lgcc -lgcc_eh -lgcc_s_asneeded -lgcc_s_asneeded\n")
    else:
        sys.stderr.write(" /usr/bin/ld --sysroot=/nonexistent -shared -o a.out -L/nonexistent -Bstatic -lestdc++ -Bdynamic -lm -lgcc -lgcc_eh -latomic_asneeded -lc -ldl -landroid-stb -lgcc -lgcc_eh\n")

parts = [content_for(s) for s in info["sources"]]
for pth in info["objects"] + info["libs"]:
    try:
        with open(pth, "r", encoding="utf-8", errors="replace") as f:
            parts.append(f.read())
    except OSError:
        pass
if info["is_c"]:
    if not info["sources"]:
        sys.exit(0)
    output = info["output"] or (os.path.splitext(os.path.basename(info["sources"][0]))[0] + ".o")
    if output == "-":
        sys.stdout.write("\n".join(parts))
    else:
        write(output, "\n".join(parts))
    if info["mf"]:
        write(info["mf"], (info["mt"] or output) + ": " + " ".join(info["sources"]) + "\n")
    sys.exit(0)
output = info["output"] or "a.out"
write(output, "\n".join(parts) + "\n", exe=True)
sys.exit(0)
`;

try {
  // ── 1. cmake-tools.mjs 函数文件 ───────────────────────────────────────────
  const home = join(scratch, "home-empty");
  mkdirSync(home, { recursive: true });

  test("没带 CMake 的包也写函数（执行时明说没带），第二次不改；导出稳定 ZCODE_* 变量", () => {
    const first = prepareCmakeTools({ home, env: {}, log: () => {} });
    assert.equal(first.shipped, false);
    assert.ok(first.functions);
    assert.equal(first.functions.bashrcChanged, true);
    const functions = readFileSync(first.functions.functions, "utf8");
    for (const name of ["cmake", "ctest", "ninja", "zc_cmake_files", "zc_cmake_jobs", "zc_cmake_explicit_jobs"]) {
      assert.match(functions, new RegExp(`^${escape(name)}\\(\\) \\{`, "m"), `缺少函数 ${name}`);
    }
    // 名字不能以下划线开头：上游导出快照时会滤掉那种名字。
    assert.doesNotMatch(functions, /\n_[a-z_]+\(\)/);
    // 项目依赖缓存由工具链调用 zcode-project-env 负责，shell 不再自己算一套。
    assert.doesNotMatch(functions, /zc_cmake_project_cache|cmake-fetch|cmake-cpm/);
    for (const variable of [
      "ZCODE_CMAKE", "ZCODE_CTEST", "ZCODE_NINJA", "ZCODE_CMAKE_TOOLCHAIN", "ZCODE_CMAKE_MAKE_PROGRAM",
      "ZCODE_ZC_GCC", "ZCODE_ZC_GXX", "ZCODE_BUILD_ENV", "ZCODE_PROJECT_ENV", "ZCODE_CMAKE_SHARE", "ZCODE_CMAKE_PREFIX", "PREFIX",
    ]) {
      assert.match(functions, new RegExp(`^${variable}=`, "m"), `缺少导出变量 ${variable}`);
    }
    assert.match(functions, /export ZCODE_CMAKE /);
    assert.match(functions, /export ZCODE_CMAKE [^\n]* ZCODE_CMAKE_PREFIX PREFIX/);
    const bashrc = readFileSync(first.functions.bashrc, "utf8");
    assert.match(bashrc, /# zcode-android-cmake-tools/);
    assert.match(bashrc, /\. "\$HOME\/\.zcode\/cmake-tools\.sh"/);
    const second = prepareCmakeTools({ home, env: {}, log: () => {} });
    assert.equal(second.functions.bashrcChanged, false);
    assert.equal(readFileSync(second.functions.functions, "utf8"), functions);
  });

  test("prepareCmakeTools 返回与 shell 同源的 ZCODE_* / PREFIX；函数文件写失败也不丢", () => {
    const app = fakeApp();
    const expected = expectedCmakeEnv(app);
    const prepared = prepareCmakeTools({ home: app.home, env: { ZCODE_P26_APP_DIR: app.app }, log: () => {} });
    assert.deepEqual(prepared.env, expected);
    // 没有 ZCODE_P26_APP_DIR 时和 zc_cmake_files 一样取 HOME 的父目录（fakeApp 的 HOME 是 <app>/files/home）。
    const fallback = prepareCmakeTools({ home: app.home, env: {}, log: () => {} });
    assert.deepEqual(fallback.env, expected);
    // 函数文件写失败（.zcode 是普通文件）只影响 functions，环境变量仍要返回。
    const brokenHome = join(scratch, "cmake-broken-home");
    mkdirSync(brokenHome, { recursive: true });
    writeFileSync(join(brokenHome, ".zcode"), "not a directory\n");
    const logs = [];
    const broken = prepareCmakeTools({ home: brokenHome, env: { ZCODE_P26_APP_DIR: app.app }, log: (line) => logs.push(line) });
    assert.equal(broken.functions, null);
    assert.deepEqual(broken.env, expected);
    assert.match(logs.join("\n"), /cannot write the shell functions/);
  });

  test("没有 files/bin/cmake 时 cmake / ctest / ninja 明说没带并返回 127，不回落宿主工具", () => {
    const { home: appHome } = fakeApp({ withCmds: false });
    for (const name of ["cmake --version", "ctest --version", "ninja --version"]) {
      const result = inBash(name, { ZCODE_P26_APP_DIR: join(dirname(appHome), "..") }, appHome);
      if (name.startsWith("cmake")) {
        // fakeApp({withCmds:false}) 仍保留 app 目录结构；这里没有 ZCODE_P26_APP_DIR 时用 HOME/.. = files。
        const missing = inBash(name, {}, appHome);
        assert.equal(missing.code, 127, name);
        assert.match(missing.err, /这个安装包里没带/);
      }
    }
    const noCmds = fakeApp({ withCmds: false });
    for (const name of ["cmake --version", "ctest --version", "ninja --version"]) {
      const result = inBash(name, { ZCODE_P26_APP_DIR: dirname(noCmds.files) }, noCmds.home);
      assert.equal(result.code, 127, name);
      assert.match(result.err, /这个安装包里没带/, name);
      assert.equal(result.out.includes("PROG="), false);
    }
  });

  // ── 2. cmake 配置默认参数、用户参数顺序、透传模式 ─────────────────────────
  test("配置默认 Ninja + 受保护工具链 + 稳定 ninja，用户参数原样排在后面；ZCODE_PROJECT_DIR 原样保留", () => {
    const app = fakeApp();
    const project = "/projects/甲";
    const result = inBash("cmake -S src -B build -DCMAKE_BUILD_TYPE=Release", {
      ZCODE_P26_APP_DIR: app.app,
      ZCODE_PROJECT_DIR: project,
    }, app.home);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out.split("\n")[0], "PROG=cmake");
    assert.deepEqual(argsOf(result), [
      "-G", "Ninja",
      `-DCMAKE_TOOLCHAIN_FILE=${join(app.toolchainDir, "zcode-toolchain.cmake")}`,
      `-DCMAKE_MAKE_PROGRAM=${join(app.bin, "ninja")}`,
      "-S", "src", "-B", "build", "-DCMAKE_BUILD_TYPE=Release",
    ]);
    // 项目依赖缓存由受保护工具链里的 zcode-project-env 计算/校验，shell 只保留上游传入的项目根。
    assert.equal(envOf(result, "PROJECT"), project);
    assert.equal(envOf(result, "PREFIX"), join(app.share, "zcode-cmake", "android-prefix"), "CMake 只应使用受保护的 Android API 前缀");
    assert.equal(existsSync(join(app.files, "home/.zcode/projects")), false, "shell 函数不应自己创建第二套项目缓存");
  });

  test("--version / --help / -E / -P / --install 原样透传，不注入工具链，也不需要预算程序", () => {
    const app = fakeApp({ budgetMode: "missing", withToolchain: false, withBuildEnv: false });
    for (const command of [
      "cmake --version",
      "cmake --help",
      "cmake -E echo hi",
      "cmake -P script.cmake",
      "cmake --install build",
    ]) {
      const result = inBash(command, { ZCODE_P26_APP_DIR: app.app }, app.home);
      assert.equal(result.code, 0, `${command}\n${result.err}`);
      const args = argsOf(result);
      assert.equal(args.some((arg) => arg.includes("CMAKE_TOOLCHAIN_FILE")), false, `${command} 不应注入工具链：${args}`);
      assert.equal(args.some((arg) => arg === "-G"), false, `${command} 不应注入 -G：${args}`);
      assert.equal(args.some((arg) => arg === "-j" || arg === "--parallel"), false, `${command} 不应注入并行：${args}`);
    }
    // 直接抄的旧参数会被拒绝（不是悄悄回落）。
    const direct = inBash("cmake -S src -B build", { ZCODE_P26_APP_DIR: app.app }, app.home);
    assert.equal(direct.code, 127);
    assert.match(direct.err, /缺少受保护的工具链文件/);
    assert.equal(direct.out.includes("PROG="), false);
  });

  test("用户显式 -G / 受保护工具链 / 稳定 ninja 优先且不重复；显式缓存参数原样交给工具链校验；非法参数被拒绝", () => {
    const app = fakeApp();
    const toolchain = join(app.toolchainDir, "zcode-toolchain.cmake");
    const ninja = join(app.bin, "ninja");
    const result = inBash(
      `cmake -S src -B build -G Ninja -DCMAKE_TOOLCHAIN_FILE=${JSON.stringify(toolchain)} -DCMAKE_MAKE_PROGRAM=${JSON.stringify(ninja)} -DFETCHCONTENT_BASE_DIR=/custom/fetch -DCPM_SOURCE_CACHE=/custom/cpm -DCMAKE_BUILD_TYPE=Debug`,
      { ZCODE_P26_APP_DIR: app.app, ZCODE_PROJECT_DIR: "/projects/explicit", FETCHCONTENT_BASE_DIR: "/env/fetch", CPM_SOURCE_CACHE: "/env/cpm" },
      app.home,
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(argsOf(result), [
      "-S", "src", "-B", "build", "-G", "Ninja",
      `-DCMAKE_TOOLCHAIN_FILE=${toolchain}`,
      `-DCMAKE_MAKE_PROGRAM=${ninja}`,
      "-DFETCHCONTENT_BASE_DIR=/custom/fetch",
      "-DCPM_SOURCE_CACHE=/custom/cpm",
      "-DCMAKE_BUILD_TYPE=Debug",
    ]);
    // 项目根与模型给的缓存环境变量原样保留，由工具链里的 zcode-project-env 决定保留桶内值还是强制默认。
    assert.equal(envOf(result, "PROJECT"), "/projects/explicit");
    assert.equal(envOf(result, "CPM"), "/env/cpm");
    assert.equal(envOf(result, "FETCH"), "/env/fetch");
    assert.equal(existsSync(join(app.files, "home/.zcode/projects")), false);

    const badGenerator = inBash("cmake -S src -B build -G 'Unix Makefiles'", { ZCODE_P26_APP_DIR: app.app }, app.home);
    assert.equal(badGenerator.code, 2);
    assert.match(badGenerator.err, /只支持 Ninja/);
    expectNoRun(badGenerator, "非法生成器");

    const badToolchain = inBash("cmake -S src -B build -DCMAKE_TOOLCHAIN_FILE=/tmp/evil.cmake", { ZCODE_P26_APP_DIR: app.app }, app.home);
    assert.equal(badToolchain.code, 2);
    assert.match(badToolchain.err, /只允许受保护的 ZCode 工具链/);
    expectNoRun(badToolchain, "非法工具链");

    const badNinja = inBash("cmake -S src -B build -DCMAKE_MAKE_PROGRAM=/usr/bin/ninja", { ZCODE_P26_APP_DIR: app.app }, app.home);
    assert.equal(badNinja.code, 2);
    assert.match(badNinja.err, /只允许稳定的 Ninja 入口/);
    expectNoRun(badNinja, "非法 ninja");

    const viaOption = inBash(`cmake -S src -B build --toolchain ${JSON.stringify(toolchain)}`, { ZCODE_P26_APP_DIR: app.app }, app.home);
    assert.equal(viaOption.code, 0, viaOption.err);
    assert.equal(argsOf(viaOption).filter((arg) => arg.includes("CMAKE_TOOLCHAIN_FILE")).length, 0);

    // CMake 合法的类型化 -D 写法也必须识别，不能把 FILEPATH 当成路径的一部分。
    const typed = inBash(
      `cmake -S src -B build -DCMAKE_TOOLCHAIN_FILE:FILEPATH=${JSON.stringify(toolchain)} -DCMAKE_MAKE_PROGRAM:FILEPATH=${JSON.stringify(ninja)}`,
      { ZCODE_P26_APP_DIR: app.app },
      app.home,
    );
    assert.equal(typed.code, 0, typed.err);
    assert.equal(argsOf(typed).filter((arg) => arg.includes("CMAKE_TOOLCHAIN_FILE")).length, 1);
    assert.equal(argsOf(typed).filter((arg) => arg.includes("CMAKE_MAKE_PROGRAM")).length, 1);
  });

  test("缺工具链 / 缺 ninja 时配置如实失败，不调用宿主机工具", () => {
    const noToolchain = fakeApp({ withToolchain: false });
    const missing = inBash("cmake -S src -B build", { ZCODE_P26_APP_DIR: noToolchain.app }, noToolchain.home);
    assert.equal(missing.code, 127);
    assert.match(missing.err, /缺少受保护的工具链文件/);
    expectNoRun(missing, "缺工具链");

    const noNinja = fakeApp({ withNinja: false });
    const missingNinja = inBash("cmake -S src -B build", { ZCODE_P26_APP_DIR: noNinja.app }, noNinja.home);
    assert.equal(missingNinja.code, 127);
    assert.match(missingNinja.err, /没带 Ninja/);
    expectNoRun(missingNinja, "缺 ninja");
  });

  // ── 3. 并行预算、显式参数、失败保守 1、环境变量不能抬高 ─────────────────
  test("cmake --build / ninja / ctest 默认注入 zcode-build-env 的 1/2 并行，调用不带参数", () => {
    for (const budget of ["1", "2"]) {
      const app = fakeApp({ budget });
      const log = join(scratch, `budget-${budget}.log`);
      const env = { ZCODE_P26_APP_DIR: app.app, FAKE_BUDGET_LOG: log };
      const ninja = inBash("ninja -C build", env, app.home);
      assert.equal(ninja.code, 0, ninja.err);
      assert.equal(ninja.out.split("\n")[0], "PROG=ninja");
      assert.deepEqual(argsOf(ninja), ["-j", budget, "-C", "build"]);
      assert.equal(envOf(ninja, "JOBS"), budget);
      assert.equal(envOf(ninja, "CMAKE_JOBS"), budget);

      const cmake = inBash("cmake --build build --target hello", env, app.home);
      assert.equal(cmake.code, 0, cmake.err);
      assert.equal(cmake.out.split("\n")[0], "PROG=cmake");
      assert.deepEqual(argsOf(cmake), ["--build", "build", "--target", "hello", "-j", budget]);
      assert.equal(envOf(cmake, "JOBS"), budget);

      // 有 `--` 时 -j 必须放在它前面（后面是原生工具参数）。
      const withDash = inBash("cmake --build build -- -v", env, app.home);
      assert.equal(withDash.code, 0, withDash.err);
      assert.deepEqual(argsOf(withDash), ["--build", "build", "-j", budget, "--", "-v"]);

      const ctest = inBash("ctest --test-dir build --output-on-failure", env, app.home);
      assert.equal(ctest.code, 0, ctest.err);
      assert.equal(ctest.out.split("\n")[0], "PROG=ctest");
      assert.deepEqual(argsOf(ctest), ["-j", budget, "--test-dir", "build", "--output-on-failure"]);
      assert.equal(envOf(ctest, "CTEST_JOBS"), budget);

      // 预算程序只被调用、不带参数（不读环境变量、不是旧 --print-shell 接口）。
      assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["ARGS=", "ARGS=", "ARGS=", "ARGS="]);
    }
  });

  test("用户显式 -j/--parallel 在预算内优先且不重复注入；超预算/缺值/非数字 exit 2", () => {
    const app = fakeApp({ budget: "2" });
    const log = join(scratch, "budget-explicit.log");
    const env = { ZCODE_P26_APP_DIR: app.app, FAKE_BUDGET_LOG: log };
    const ninja = inBash("ninja -C build -j 1", env, app.home);
    assert.equal(ninja.code, 0, ninja.err);
    assert.deepEqual(argsOf(ninja), ["-C", "build", "-j", "1"]);
    assert.equal(envOf(ninja, "JOBS"), "1");

    const cmake = inBash("cmake --build build --parallel 1", env, app.home);
    assert.equal(cmake.code, 0, cmake.err);
    assert.deepEqual(argsOf(cmake), ["--build", "build", "--parallel", "1"]);
    assert.equal(envOf(cmake, "JOBS"), "1");

    const ctest = inBash("ctest --test-dir build -j1", env, app.home);
    assert.equal(ctest.code, 0, ctest.err);
    assert.deepEqual(argsOf(ctest), ["--test-dir", "build", "-j1"]);
    assert.equal(envOf(ctest, "JOBS"), "1");

    // 超过预算（预算 2，要求 3）——直接拒绝，不调用工具。
    const overNinja = inBash("ninja -j 3", env, app.home);
    assert.equal(overNinja.code, 2);
    assert.match(overNinja.err, /只允许 1 或 2/);
    expectNoRun(overNinja, "ninja 超预算");
    const overCmake = inBash("cmake --build build -j 3", env, app.home);
    assert.equal(overCmake.code, 2);
    assert.match(overCmake.err, /只允许 1 或 2/);
    expectNoRun(overCmake, "cmake 超预算");
    const overNative = inBash("cmake --build build -- -j 3", env, app.home);
    assert.equal(overNative.code, 2);
    assert.match(overNative.err, /只允许 1 或 2/);
    expectNoRun(overNative, "cmake 原生参数超预算");
    const overCtest = inBash("ctest --parallel 3", env, app.home);
    assert.equal(overCtest.code, 2);
    assert.match(overCtest.err, /只允许 1 或 2/);
    expectNoRun(overCtest, "ctest 超预算");

    for (const command of [
      "ninja -j",
      "ninja -j 0",
      "ninja -j abc",
      "ninja -j=2",
      "ninja -j 999999999999999999999999999999",
      "cmake --build build --parallel",
      "cmake --build build -j 999999999999999999999999999999",
      "ctest --parallel=999999999999999999999999999999",
      "ctest -j --output-on-failure",
    ]) {
      const result = inBash(command, env, app.home);
      assert.equal(result.code, 2, `${command}\n${result.err}`);
      expectNoRun(result, command);
    }

    // 组合短选项簇含 j（getopt 会拆成 -j 0/2）：必须拒绝并提示拆分，不启动工具。
    for (const command of ["ninja -nj0", "ninja -nj2", "ninja -vj2", "cmake --build build -- -nj2", "ctest -Nj2"]) {
      const result = inBash(command, env, app.home);
      assert.equal(result.code, 2, `${command}\n${result.err}`);
      assert.match(result.err, /组合短选项簇.*j.*拆成独立的 -j/);
      expectNoRun(result, command);
    }
    // 不含 j 的组合短选项和带 j 的路径值不受影响。
    const legalCluster = inBash("ninja -vn -C build-j", env, app.home);
    assert.equal(legalCluster.code, 0, legalCluster.err);
    assert.deepEqual(argsOf(legalCluster), ["-j", "2", "-vn", "-C", "build-j"]);

    // 合法值 2 在预算只有 1 时仍要拒绝，覆盖解析通过后的预算比较。
    const limited = fakeApp({ budget: "1" });
    const limitedResult = inBash("ninja -j 2", { ZCODE_P26_APP_DIR: limited.app }, limited.home);
    assert.equal(limitedResult.code, 2);
    assert.match(limitedResult.err, /超过当前预算 1/);
    expectNoRun(limitedResult, "合法并行值超过预算 1");
  });

  test("预算程序缺失/失败/输出异常时保守 1 路，不回落宿主工具；环境变量不能抬高", () => {
    for (const options of [
      { budgetMode: "missing", withBuildEnv: false },
      { budgetMode: "fail" },
      { budgetMode: "" , budgetMode2: "garbage" },
    ]) {
      const budgetMode = options.budgetMode2 || options.budgetMode;
      const app = fakeApp({ budgetMode: budgetMode === "fail" ? "fail" : "garbage", withBuildEnv: options.withBuildEnv !== false });
      if (budgetMode === "missing") rmSync(join(app.bin, "zcode-build-env"), { force: true });
      const env = {
        ZCODE_P26_APP_DIR: app.app,
        FAKE_BUDGET_LOG: join(scratch, `budget-fallback-${passed}.log`),
        ZCODE_BUILD_JOBS: "2",
        CMAKE_BUILD_PARALLEL_LEVEL: "2",
        ZCODE_BUILD_ENV_JOBS: "2",
        ZCODE_MAX_JOBS: "2",
      };
      for (const [command, prog, expected] of [
        ["ninja -C build", "ninja", ["-j", "1", "-C", "build"]],
        ["cmake --build build", "cmake", ["--build", "build", "-j", "1"]],
        ["ctest --test-dir build", "ctest", ["-j", "1", "--test-dir", "build"]],
      ]) {
        const result = inBash(command, env, app.home);
        assert.equal(result.code, 0, `${budgetMode} ${command}\n${result.err}`);
        assert.equal(result.out.split("\n")[0], `PROG=${prog}`);
        assert.deepEqual(argsOf(result), expected, `${budgetMode} ${command}`);
        assert.equal(envOf(result, "JOBS"), "1", `${budgetMode} ${command} 环境变量不能抬高`);
      }
      if (budgetMode === "missing") assert.match(inBash("ninja", env, app.home).err, /找不到并行预算入口/);
      else assert.match(inBash("ninja", env, app.home).err, /zcode-build-env (失败|输出无法识别)/);
    }
  });

  test("预算连 1 路都不够（zcode-build-env 输出 0）时 cmake --build / ninja / ctest 安全失败", () => {
    const app = fakeApp({ budget: "0" });
    const env = {
      ZCODE_P26_APP_DIR: app.app,
      FAKE_BUDGET_LOG: join(scratch, "budget-zero.log"),
      ZCODE_BUILD_JOBS: "2",
      CMAKE_BUILD_PARALLEL_LEVEL: "2",
    };
    for (const [command, prog] of [
      ["ninja -C build", "ninja"],
      ["cmake --build build", "cmake"],
      ["ctest --test-dir build", "ctest"],
    ]) {
      const result = inBash(command, env, app.home);
      assert.equal(result.code, 2, `${command} 预算 0 时应安全失败：\n${result.err}`);
      assert.match(result.err, /内存预算连 1 路都不够/);
      assert.equal(result.out.includes(`PROG=${prog}`), false, `${command} 不应调用工具`);
    }
    // 预算程序确实被调用且不带参数。
    assert.deepEqual(readFileSync(join(scratch, "budget-zero.log"), "utf8").trim().split("\n"), ["ARGS=", "ARGS=", "ARGS="]);
  });

  test("ninja / ctest 的 --version 不索取预算；独立脚本稳定变量指向 files 下的稳定入口", () => {
    const app = fakeApp({ budgetMode: "fail" });
    const env = { ZCODE_P26_APP_DIR: app.app, FAKE_BUDGET_LOG: join(scratch, "version-budget.log") };
    for (const [command, prog] of [["ninja --version", "ninja"], ["ctest --version", "ctest"]]) {
      const result = inBash(command, env, app.home);
      assert.equal(result.code, 0, result.err);
      assert.equal(result.out.split("\n")[0], `PROG=${prog}`);
      assert.deepEqual(argsOf(result), ["--version"]);
    }
    const vars = inBash(
      'printf "CMAKE=%s\\nCTEST=%s\\nNINJA=%s\\nTOOLCHAIN=%s\\nMAKE=%s\\nGCC=%s\\nGXX=%s\\nBUDGET=%s\\nSHARE=%s\\n" "$ZCODE_CMAKE" "$ZCODE_CTEST" "$ZCODE_NINJA" "$ZCODE_CMAKE_TOOLCHAIN" "$ZCODE_CMAKE_MAKE_PROGRAM" "$ZCODE_ZC_GCC" "$ZCODE_ZC_GXX" "$ZCODE_BUILD_ENV" "$ZCODE_CMAKE_SHARE"',
      { ZCODE_P26_APP_DIR: app.app }, app.home,
    );
    assert.equal(vars.code, 0, vars.err);
    assert.equal(vars.out, [
      `CMAKE=${join(app.bin, "cmake")}`,
      `CTEST=${join(app.bin, "ctest")}`,
      `NINJA=${join(app.bin, "ninja")}`,
      `TOOLCHAIN=${join(app.toolchainDir, "zcode-toolchain.cmake")}`,
      `MAKE=${join(app.bin, "ninja")}`,
      `GCC=${join(app.bin, "zc-gcc")}`,
      `GXX=${join(app.bin, "zc-g++")}`,
      `BUDGET=${join(app.bin, "zcode-build-env")}`,
      `SHARE=${join(app.share, "cmake-4.5")}`,
      "",
    ].join("\n"));
    // 独立脚本（不 source .bashrc / 没有 shell 函数）只继承导出的环境变量，也要拿到 CMake Android 宿主检测所用的 PREFIX。
    const child = inBash(
      'bash -c \'printf "PREFIX=%s\\nZCODE_CMAKE_PREFIX=%s\\n" "${PREFIX-}" "${ZCODE_CMAKE_PREFIX-}"\'',
      { ZCODE_P26_APP_DIR: app.app }, app.home,
    );
    assert.equal(child.code, 0, child.err);
    assert.equal(child.out, `PREFIX=${join(app.share, "zcode-cmake", "android-prefix")}\nZCODE_CMAKE_PREFIX=${join(app.share, "zcode-cmake", "android-prefix")}\n`);
  });

  test("上游快照链路：函数在快照里，ZCODE_* / PREFIX 来自引擎 env，子 sh/bash 继承", () => {
    const app = fakeApp({ budgetMode: "fail" });
    const snapshot = makeUpstreamSnapshot(app.home, { ZCODE_P26_APP_DIR: app.app }, "cmake");
    const baseEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: app.home, ZCODE_P26_APP_DIR: app.app };
    const functionKeys = ["cmake", "ctest", "ninja", "zc_cmake_files"];
    const variableKeys = Object.keys(expectedCmakeEnv(app));
    const probe = [
      ...functionKeys.map((name) => `printf "FN_${name}=%s\\n" "$(type -t ${name})"`),
      ...variableKeys.map((name) => `printf "ENV_${name}=%s\\n" "\${${name}-}"`),
      'printf "CHILD_SH_CMAKE=%s\\n" "$(sh -c "printenv ZCODE_CMAKE")"',
      'printf "CHILD_SH_PREFIX=%s\\n" "$(sh -c "printenv PREFIX")"',
      'printf "CHILD_BASH_PREFIX=%s\\n" "$(bash -c "printenv PREFIX")"',
    ].join("\n");

    // 不合并 prepare 的环境：函数由快照带入，顶层变量为空（P1 的复现）。
    const before = keyValues(modelShellProbe(snapshot, baseEnv, probe));
    for (const name of functionKeys) assert.equal(before[`FN_${name}`], "function", `快照里应有函数 ${name}`);
    for (const name of variableKeys) assert.equal(before[`ENV_${name}`] ?? "", "", `没有引擎 env 时 ${name} 应为空`);
    assert.equal(before.CHILD_SH_CMAKE, "");
    assert.equal(before.CHILD_SH_PREFIX, "");

    // 合并 prepareCmakeTools 返回的 env：变量来自引擎 env，快照本身不含变量，子 shell 也继承。
    const prepared = prepareCmakeTools({ home: app.home, env: baseEnv, log: () => {} });
    const expected = expectedCmakeEnv(app);
    const after = keyValues(modelShellProbe(snapshot, { ...baseEnv, ...prepared.env }, probe));
    for (const name of functionKeys) assert.equal(after[`FN_${name}`], "function", `合并 env 后函数 ${name} 仍应在`);
    for (const name of variableKeys) assert.equal(after[`ENV_${name}`], expected[name], `${name} 应从引擎 env 进入模型 shell`);
    assert.equal(after.CHILD_SH_CMAKE, expected.ZCODE_CMAKE);
    assert.equal(after.CHILD_SH_PREFIX, expected.PREFIX);
    assert.equal(after.CHILD_BASH_PREFIX, expected.PREFIX);
    const snapshotText = readFileSync(snapshot, "utf8");
    for (const name of variableKeys) {
      assert.equal(new RegExp(`^${name}=`, "m").test(snapshotText), false, `快照文件本身不应包含 ${name} 的赋值`);
    }
  });

  // ── 4. 项目依赖（采用 POC 原生 zcode-project-env） ───────────────────────
  function compileProjectEnv() {
    const binary = join(scratch, "zcode-project-env-host");
    const source = join(root, "tools", "native", "zcode-project-env.c");
    if (!existsSync(source)) return null;
    for (const compiler of [process.env.CC, "cc", "clang"]) {
      if (!compiler) continue;
      const built = spawnSync(compiler, ["-std=c11", "-O2", source, "-o", binary], { encoding: "utf8" });
      if (built.status === 0 && existsSync(binary)) return binary;
    }
    return null;
  }
  const parseEnvOutput = (text) => Object.fromEntries(
    text.split("\n").filter(Boolean).map((line) => {
      const at = line.indexOf("=");
      return at > 0 ? [line.slice(0, at), line.slice(at + 1)] : [line, ""];
    }),
  );

  test("zcode-project-env：真实 PWD、hash、project 标记、两项目隔离、桶内覆盖、越界拒绝、软链/异常路径拒绝", () => {
    const helper = compileProjectEnv();
    if (!helper) {
      console.log("  skip（没有宿主 C 编译器，无法离线编译 tools/native/zcode-project-env.c）");
      return;
    }
    const base = join(scratch, "project-env");
    const files = join(base, "files");
    const workspaceRoot = join(files, "home/.zcode/workspace");
    const projectA = join(workspaceRoot, "项目 A");
    const projectB = join(workspaceRoot, "项目 B");
    for (const dir of [files, projectA, projectB]) mkdirSync(dir, { recursive: true });
    const run = (args, options = {}) => spawnSync(helper, args, { encoding: "utf8", ...options });
    const prepare = (project, extra = [], options = {}) => {
      const hash = hash16(project);
      const result = run(["--prepare", "--files", files, "--project-root", project, "--hash", hash, ...extra], options);
      return { hash, result };
    };

    // --pwd 用 getcwd 的真实路径：经符号链接进入、PWD 环境变量写假值也不受影响。
    const alias = join(workspaceRoot, "别名");
    symlinkSync(projectA, alias);
    const pwd = run(["--pwd"], { cwd: alias, env: { ...process.env, PWD: "/fake/pwd" } });
    assert.equal(pwd.status, 0, pwd.stderr);
    assert.equal(pwd.stdout.trim(), realpathSync(projectA));

    // 两个项目各自的桶：files/home/.zcode/projects/<hash>/cmake/{fetchcontent,cpm} + project 标记。
    const a = prepare(projectA);
    assert.equal(a.result.status, 0, a.result.stderr);
    const fieldsA = parseEnvOutput(a.result.stdout);
    const bucketA = join(files, "home/.zcode/projects", a.hash);
    const depsA = join(bucketA, "cmake");
    const defaultFcA = join(depsA, "fetchcontent");
    const defaultCpmA = join(depsA, "cpm");
    assert.equal(fieldsA.ZCODE_PROJECT_ROOT, projectA);
    assert.equal(fieldsA.ZCODE_PROJECT_HASH, a.hash);
    assert.equal(fieldsA.ZCODE_PROJECT_DEPS_ROOT, depsA);
    assert.equal(fieldsA.ZCODE_FETCHCONTENT_BASE_DIR, defaultFcA);
    assert.equal(fieldsA.ZCODE_CPM_SOURCE_CACHE, defaultCpmA);
    assert.ok(statSync(defaultFcA).isDirectory() && statSync(defaultCpmA).isDirectory());
    assert.equal(readFileSync(join(bucketA, "project"), "utf8"), `${projectA}\n`);

    const b = prepare(projectB);
    assert.equal(b.result.status, 0, b.result.stderr);
    assert.notEqual(a.hash, b.hash);
    const bucketB = join(files, "home/.zcode/projects", b.hash);
    const depsB = join(bucketB, "cmake");
    assert.equal(parseEnvOutput(b.result.stdout).ZCODE_FETCHCONTENT_BASE_DIR, join(depsB, "fetchcontent"));
    assert.equal(readFileSync(join(bucketB, "project"), "utf8"), `${projectB}\n`);
    assert.ok(statSync(join(depsB, "cpm")).isDirectory());
    // 模拟 ProjectCaches 的识别规则：16 位十六进制桶 + 非软链 project 文件按项目根对回。
    const manager = new Map();
    for (const name of readdirSync(join(files, "home/.zcode/projects"))) {
      const bucket = join(files, "home/.zcode/projects", name);
      if (!/^[0-9a-f]{16}$/.test(name) || lstatSync(bucket).isSymbolicLink()) continue;
      const marker = join(bucket, "project");
      if (existsSync(marker) && !lstatSync(marker).isSymbolicLink()) manager.set(readFileSync(marker, "utf8").trim(), bucket);
    }
    assert.equal(manager.get(projectA), bucketA);
    assert.equal(manager.get(projectB), bucketB);

    // 显式给当前项目桶内其它路径（-D 或 env 传进来一样）：保留并创建。
    const customFc = join(depsA, "custom-fc");
    const customCpm = join(depsA, "custom-cpm");
    const custom = prepare(projectA, ["--fetchcontent", customFc, "--cpm", customCpm]);
    assert.equal(custom.result.status, 0, custom.result.stderr);
    const customFields = parseEnvOutput(custom.result.stdout);
    assert.equal(customFields.ZCODE_FETCHCONTENT_BASE_DIR, customFc);
    assert.equal(customFields.ZCODE_CPM_SOURCE_CACHE, customCpm);
    assert.ok(statSync(customFc).isDirectory() && statSync(customCpm).isDirectory());

    // 桶外、或桶内但不在 cmake 下（以及正好是 cmake 目录）：全部拒绝，不在外面建目录。
    const outsideFc = join(base, "范围外 fc");
    const outsideCpm = join(base, "范围外 cpm");
    const outside = prepare(projectA, ["--fetchcontent", outsideFc, "--cpm", outsideCpm]);
    assert.notEqual(outside.result.status, 0);
    assert.match(outside.result.stderr, /cmake 目录下|拒绝越界/);
    assert.equal(existsSync(outsideFc) || existsSync(outsideCpm), false);
    const bucketDeps = join(bucketA, "deps");
    const outsideCmake = prepare(projectA, ["--fetchcontent", bucketDeps]);
    assert.notEqual(outsideCmake.result.status, 0);
    assert.match(outsideCmake.result.stderr, /cmake 目录下|拒绝越界/);
    assert.equal(existsSync(bucketDeps), false);
    const cmakeItself = prepare(projectA, ["--fetchcontent", depsA]);
    assert.notEqual(cmakeItself.result.status, 0);
    assert.match(cmakeItself.result.stderr, /cmake 目录下|拒绝越界/);

    // 非法/相对路径、软链全部拒绝，不跟随写出去。
    const relative = prepare(projectA, ["--fetchcontent", "relative/fc"]);
    assert.notEqual(relative.result.status, 0);
    assert.match(relative.result.stderr, /拒绝异常路径|不是绝对路径/);
    const badRoot = prepare("/projects/..");
    assert.notEqual(badRoot.result.status, 0);
    const missingRoot = prepare(join(workspaceRoot, "不存在的项目"));
    assert.notEqual(missingRoot.result.status, 0);
    assert.match(missingRoot.result.stderr, /项目根目录不存在/);
    const symlinkRoot = prepare(alias);
    assert.notEqual(symlinkRoot.result.status, 0);
    assert.match(symlinkRoot.result.stderr, /拒绝软链项目根目录/);

    // cmake/fetchcontent 是软链。
    const projectC = join(workspaceRoot, "项目 C");
    mkdirSync(projectC, { recursive: true });
    const hashC = hash16(projectC);
    const bucketC = join(files, "home/.zcode/projects", hashC);
    const outsideC = join(base, "软链目标 fetchcontent");
    mkdirSync(join(bucketC, "cmake"), { recursive: true });
    mkdirSync(outsideC, { recursive: true });
    symlinkSync(outsideC, join(bucketC, "cmake/fetchcontent"));
    const symlinkFetch = prepare(projectC);
    assert.notEqual(symlinkFetch.result.status, 0);
    assert.match(symlinkFetch.result.stderr, /拒绝软链/);
    assert.deepEqual(readdirSync(outsideC), []);

    // project 标记是软链。
    const projectD = join(workspaceRoot, "项目 D");
    mkdirSync(projectD, { recursive: true });
    const hashD = hash16(projectD);
    const bucketD = join(files, "home/.zcode/projects", hashD);
    mkdirSync(bucketD, { recursive: true });
    const markerTarget = join(base, "outside-marker.txt");
    writeFileSync(markerTarget, "outside");
    symlinkSync(markerTarget, join(bucketD, "project"));
    const symlinkMarker = prepare(projectD);
    assert.notEqual(symlinkMarker.result.status, 0);
    assert.match(symlinkMarker.result.stderr, /拒绝软链/);
    assert.equal(readFileSync(markerTarget, "utf8"), "outside");

    // 整个 projects 根或 cmake 目录是软链。
    const projectE = join(workspaceRoot, "项目 E");
    mkdirSync(projectE, { recursive: true });
    const hashE = hash16(projectE);
    const bucketE = join(files, "home/.zcode/projects", hashE);
    const outsideE = join(base, "软链目标 cmake");
    mkdirSync(bucketE, { recursive: true });
    mkdirSync(outsideE, { recursive: true });
    symlinkSync(outsideE, join(bucketE, "cmake"));
    const symlinkCmake = prepare(projectE);
    assert.notEqual(symlinkCmake.result.status, 0);
    assert.match(symlinkCmake.result.stderr, /拒绝软链/);
    assert.deepEqual(readdirSync(outsideE), []);

    // 恶意输入：重复 --files / --files 指到 Download 或其它根 / 项目根不在 App 工作区 / 带分号 / hash 不匹配，全部拒绝且不写入。
    const download = join(base, "Download");
    mkdirSync(download, { recursive: true });
    const dupFiles = run(["--prepare", "--files", files, "--project-root", projectA, "--files", download, "--hash", a.hash]);
    assert.notEqual(dupFiles.status, 0);
    assert.match(dupFiles.stderr, /重复参数 --files/);
    assert.equal(existsSync(join(download, "home")), false);
    const wrongFiles = run(["--prepare", "--files", download, "--project-root", projectA, "--hash", a.hash]);
    assert.notEqual(wrongFiles.status, 0);
    assert.match(wrongFiles.stderr, /--files 必须是项目根对应的 App files 根/);
    assert.equal(existsSync(join(download, "home")), false);
    const notWorkspace = run(["--prepare", "--files", files, "--project-root", base, "--hash", hash16(base)]);
    assert.notEqual(notWorkspace.status, 0);
    assert.match(notWorkspace.stderr, /项目根不是 App 工作区根/);
    assert.equal(existsSync(join(files, "home/.zcode/projects", hash16(base))), false);
    const semiRoot = join(workspaceRoot, "bad;--files");
    mkdirSync(semiRoot, { recursive: true });
    const semiHash = hash16(semiRoot);
    const semiRootRun = run(["--prepare", "--files", files, "--project-root", semiRoot, "--hash", semiHash]);
    assert.notEqual(semiRootRun.status, 0);
    assert.match(semiRootRun.stderr, /异常字符|控制字符|分号/);
    assert.equal(existsSync(join(files, "home/.zcode/projects", semiHash)), false);
    const wrongHash = run(["--prepare", "--files", files, "--project-root", projectB, "--hash", "0000000000000000"]);
    assert.notEqual(wrongHash.status, 0);
    assert.match(wrongHash.stderr, /项目哈希与归一化项目根不匹配/);
    assert.equal(existsSync(join(files, "home/.zcode/projects", "0000000000000000")), false);
  });

  test("项目根路径归一化：/data/user/0 与 /data/data 的 JS/原生 helper/shell 哈希和 project 标记一致", () => {
    const helper = compileProjectEnv();
    const userRoot = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main";
    const dataRoot = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main";
    assert.equal(normalizeProjectRoot(userRoot), dataRoot);
    assert.equal(normalizeProjectRoot(dataRoot), dataRoot);
    assert.equal(normalizeProjectRoot("/data/user/01/x"), "/data/user/01/x");
    if (helper) {
      const normalized = spawnSync(helper, ["--normalize", userRoot], { encoding: "utf8" });
      assert.equal(normalized.status, 0, normalized.stderr);
      assert.equal(normalized.stdout.trim(), dataRoot);
    } else {
      console.log("  skip（没有宿主 C 编译器，跳过 zcode-project-env --normalize）");
    }
    // project-deps.mjs 的 depsRoot 用归一化后的根算哈希，标记同一桶。
    const home = join(scratch, "normalize-home");
    mkdirSync(home, { recursive: true });
    assert.equal(
      depsRoot({ home, env: { ZCODE_PROJECT_DIR: userRoot }, cwd: scratch }),
      depsRoot({ home, env: { ZCODE_PROJECT_DIR: dataRoot }, cwd: scratch }),
    );
    // shell 函数 zc_project_cache 也写归一化后的 project 标记；两种写法得到同一个桶。
    installProjectShellFunctions(home);
    const cacheFor = (root) => {
      const result = spawnSync("bash", ["-c", '. "$HOME/.zcode/project-tools.sh"; zc_project_cache'], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, ZCODE_PROJECT_DIR: root },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const userBucket = cacheFor(userRoot);
    const dataBucket = cacheFor(dataRoot);
    assert.equal(userBucket, dataBucket);
    assert.equal(dataBucket, join(home, ".zcode", "projects", hash16(dataRoot)));
    assert.equal(readFileSync(join(userBucket, "project"), "utf8"), `${dataRoot}\n`);
  });

  // ── 5. 资产源、Kotlin 接线、保护名单、打包脚本 ───────────────────────────
  test("工具链/Platform/Helpers 资产源含稳定路径、并行预算、项目依赖助手，无 POC 测试 fake 工具", () => {
    const read = (relative) => readFileSync(join(assetsSource, relative), "utf8");
    const toolchain = read("share/zcode-cmake/zcode-toolchain.cmake");
    for (const needle of [
      "_zcode_reject_unsafe_path", "含分号", "含控制字符",
      "zcode-toolchain.cmake", "CMAKE_SYSTEM_NAME ZCode", "CMAKE_SYSTEM_PROCESSOR aarch64", "CMAKE_SYSTEM_VERSION 29",
      "CMAKE_C_COMPILER \"${ZCODE_BIN_DIR}/zc-gcc\"", "CMAKE_CXX_COMPILER \"${ZCODE_BIN_DIR}/zc-g++\"",
      "CMAKE_AR \"${ZCODE_BIN_DIR}/gcc-ar\"", "CMAKE_RANLIB \"${ZCODE_BIN_DIR}/gcc-ranlib\"",
      "ZCODE_GCC_STABLE_ROOT \"${ZCODE_FILES_DIR}/gcc/current\"",
      "CMAKE_SYSROOT \"${ZCODE_SYSROOT}\"", "CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER",
      "CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY", "CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY",
      "CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY", "CMAKE_FIND_USE_PACKAGE_REGISTRY OFF",
      "CMAKE_INSTALL_PREFIX \"${CMAKE_BINARY_DIR}/install\"",
      "zcode-build-env", "zcode-project-env", "--pwd", "--prepare", "--files", "--project-root", "--hash",
      "CMAKE_JOB_POOLS", "zcode_compile=", "CMAKE_JOB_POOL_COMPILE", "CMAKE_JOB_POOL_LINK",
      "CMAKE_CROSSCOMPILING_EMULATOR \"${ZCODE_RUNNER}\"",
      "ZCODE_PROJECT_DIR", "FETCHCONTENT_BASE_DIR", "CPM_SOURCE_CACHE",
      "ZCODE_PROJECT_DEPS_ROOT", "ZCODE_PROJECT_HASH", "ZCODE_FETCHCONTENT_BASE_DIR", "ZCODE_CPM_SOURCE_CACHE",
      "set(ENV{FETCHCONTENT_BASE_DIR}", "set(ENV{CPM_SOURCE_CACHE}",
      "string(SHA256", "string(SUBSTRING",
    ]) {
      assert.ok(toolchain.includes(needle), `zcode-toolchain.cmake 缺少「${needle}」`);
    }
    assert.equal(/ENV\{ZCODE_BUILD_JOBS\}/.test(toolchain), false, "toolchain 不应读取模型可改的 ZCODE_BUILD_JOBS");
    assert.equal(toolchain.includes("--print-shell"), false, "预算程序接口是直接输出 0/1/2");
    assert.equal(toolchain.includes("cmake-fetch") || toolchain.includes("cmake-cpm"), false, "项目缓存命名应是 cmake/{fetchcontent,cpm}");
    const platform = read("share/zcode-cmake/Platform/ZCode.cmake");
    for (const needle of [
      "CMAKE_EXECUTABLE_SUFFIX \".so\"", "-shared -fPIC -nostartfiles -Wl,-e,main -static-libgcc <OBJECTS>",
      "-shared -fPIC -nostartfiles -Wl,-e,main -static-libstdc++ -static-libgcc -Wl,--defsym,__dso_handle=0 -pthread",
      "max-page-size=16384", "CMAKE_C_LINK_EXECUTABLE", "CMAKE_CXX_LINK_EXECUTABLE", "-fPIC",
      "set(CMAKE_C_CREATE_SHARED_LIBRARY", "-static-libgcc <SONAME_FLAG><TARGET_SONAME>",
      "set(CMAKE_CXX_CREATE_SHARED_LIBRARY", "-static-libstdc++ -static-libgcc <SONAME_FLAG><TARGET_SONAME>",
    ]) assert.ok(platform.includes(needle), `Platform/ZCode.cmake 缺少「${needle}」`);
    assert.equal(/-fPIE\b/.test(platform.replace(/#.*$/gm, "")), false, "规则里不应出现 -fPIE");
    const helpers = read("share/zcode-cmake/ZCodeHelpers.cmake");
    for (const needle of ["function(zcode_add_program target)", "function(zcode_add_jni_library target)", "jniLibs/arm64-v8a", "function(zcode_enable_sanitizer target mode)", "function(zcode_add_trap_test test_name target)"]) {
      assert.ok(helpers.includes(needle), `ZCodeHelpers.cmake 缺少「${needle}」`);
    }
    // 三个原生助手源码在 tools/native/，且不读模型可改的环境变量。
    const native = (name) => readFileSync(join(root, "tools/native", name), "utf8");
    const projectEnv = native("zcode-project-env.c");
    for (const needle of ["--pwd", "--normalize", "--prepare", "--fetchcontent", "--cpm", "home/.zcode/projects", "fetchcontent", "cpm", "拒绝软链", "project", "normalize_project_root", "cmake 目录下", "拒绝越界", "derive_files_from_root", "zc_sha256_hex16", "重复参数 --files", "项目哈希与归一化项目根不匹配"]) {
      assert.ok(projectEnv.includes(needle), `zcode-project-env.c 缺少「${needle}」`);
    }
    assert.equal(/\bgetenv\s*\(/.test(projectEnv), false, "zcode-project-env.c 不应读取环境变量");
    assert.equal(/\bgetenv\s*\(/.test(native("zcode-build-env.c")), false, "zcode-build-env.c 不应读取环境变量");
    const buildEnv = native("zcode-build-env.c");
    assert.ok(buildEnv.includes("one_allowed") && buildEnv.includes("jobs = (one_allowed == 0) ? 0 : 1"), "zcode-build-env.c 应区分 1 路预算不足（输出 0）与读不到 /proc（保守 1）");
    const wrapper = native("zcode-gcc-wrapper.c");
    assert.ok(wrapper.includes("gcc/current") && wrapper.includes("libzcgcc.so") && wrapper.includes("libzcgpp.so"));
    const ninjaWrapper = native("zcode-ninja-wrapper.c");
    for (const needle of ["libzcninja.so", "zcode-build-env", "--version", "--help", "-t", "-j", "内存预算连 1 路都不够"]) {
      assert.ok(ninjaWrapper.includes(needle), `zcode-ninja-wrapper.c 缺少「${needle}」`);
    }
    assert.equal(/ZCODE_BUILD_JOBS|CMAKE_BUILD_PARALLEL_LEVEL/.test(ninjaWrapper), false, "Ninja wrapper 不应读取可抬高并行的环境变量");
    const cmakePatch = readFileSync(join(root, "tools/cmake/patches/0001-cmake-4.5.2-android.patch"), "utf8");
    assert.equal(/gcc_s_asneeded|CMAKE_C_IMPLICIT_LINK_LIBRARIES_EXCLUDE|CMakeDetermineCompilerABI/.test(cmakePatch), false, "隐式 gcc_s 过滤应在 zcode-toolchain.cmake，不修改上游 CMake 源码");
    // 不要把 POC 的测试 fake 工具带进 App 资产源。
    for (const relative of ["tests/fake_tool.py", "share/zcode-cmake/fake_tool.py"]) assert.equal(existsSync(join(assetsSource, relative)), false);
  });

  test("Kotlin 安装器/链接表/稳定软链/保护名单/EngineEnv 接线", () => {
    const readKt = (name) => readFileSync(join(root, "android/app/src/main/java/com/tangzhuo/zcode/engine", name), "utf8");
    const cmakeKt = readKt("CmakeToolchain.kt");
    for (const needle of [
      'ASSET = "cmake-runtime"', "installAssetZip(context, ASSET", 'HOME_MARKER = "run/cmake-home"',
      "files/share/cmake-4.5", "share/zcode-cmake", "makeFilesReadOnly", "../cmake/$version/$actual",
      "cleanupOldVersions", "deleteOld = false", "share/zcode-cmake/android-prefix/include/android/api-level.h",
    ]) {
      assert.ok(cmakeKt.includes(needle), `CmakeToolchain.kt 缺少「${needle}」`);
    }
    assert.match(cmakeKt, /fun install\(context: Context\): File\?/);
    assert.match(cmakeKt, /if \(!shipped\(context\)\) return null/);

    const gccKt = readKt("GccToolchain.kt");
    for (const needle of ['"gcc/current"', "switchCurrent", "cleanupOldVersions", 'entry.name == "current"', "ToolchainLinks.replace", "activate(", "writeHomeMarker(filesDir", "refusing to write through it"]) {
      assert.ok(gccKt.includes(needle), `GccToolchain.kt 缺少「${needle}」`);
    }

    const installer = readKt("EngineInstaller.kt");
    const gccAt = installer.indexOf("GccToolchain.install(context, cancelCheck)");
    const cmakeAt = installer.indexOf("CmakeToolchain.install(context)");
    assert.ok(gccAt >= 0 && cmakeAt > gccAt, "CMake 要在 GCC 之后装，且两个调用都必须真实存在");
    assert.match(installer, /GccToolchain\.install\(context, cancelCheck\)\s*\n\s*cancelIfRequested\(cancelCheck\)\s*\n\s*\/\/[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*CmakeToolchain\.install\(context\)/, "GCC 后必须保留取消检查，再安装 CMake");
    for (const [name, lib] of [
      ["cmake", "libzccmake.so"], ["ctest", "libzcctest.so"], ["ninja", "libzcninjawrap.so"],
      ["zc-gcc", "libzcwrap.so"], ["zc-g++", "libzcwrap.so"], ["zcode-build-env", "libzcodebuildenv.so"],
      ["zcode-project-env", "libzcprojectenv.so"],
    ]) {
      assert.match(installer, new RegExp(`"${escape(name)}"\\s+to\\s+"${escape(lib)}"`), `EngineInstaller.kt 里没有 ${name} → ${lib}`);
    }
    // 现有链接与其它工具不能动：抽查原来的几个映射。
    for (const [name, lib] of [["node", "libdshnode.so"], ["git", "libzcgit.so"], ["zc-run", "libzcrun.so"], ["gcc", "libzccc.so"], ["make", "libmake.so"]]) {
      assert.match(installer, new RegExp(`"${escape(name)}"\\s+to\\s+"${escape(lib)}"`), `EngineInstaller.kt 原有 ${name} → ${lib} 链接被改了`);
    }
    // 受保护名单与 Python deny 同集合；secret 名单不加东西。
    const { APP_PROTECTED_ROOTS, SECRET_ROOTS } = require("../engine/file-guard.cjs");
    for (const name of ["files/cmake", "files/share"]) {
      assert.ok(APP_PROTECTED_ROOTS.includes(name), `APP_PROTECTED_ROOTS 缺少 ${name}`);
      assert.equal(SECRET_ROOTS.includes(name), false, `${name} 不应进 SECRET_ROOTS`);
    }
    assert.deepEqual([...SECRET_ROOTS].sort(), ["databases", "files/adbw", "files/certs", "files/cli-home", "files/run/private", "files/signing", "files/vault", "shared_prefs"].sort());
    const pythonHost = readKt("PythonHost.kt");
    for (const name of ["files/cmake", "files/share"]) {
      assert.match(pythonHost, new RegExp(`rule\\(File\\(app, "${escape(name)}"\\)\\.path, "deny"\\)`), `PythonHost.kt 缺少 ${name} deny`);
    }
    const envKt = readKt("EngineEnv.kt");
    assert.match(envKt, /ZCODE_P26_APP_DIR/);
    assert.match(envKt, /ZCODE_NATIVE_DIR/);
    for (const forbidden of ["CC", "CXX", "CMAKE_TOOLCHAIN_FILE", "CMAKE_MAKE_PROGRAM", "FETCHCONTENT_BASE_DIR", "CPM_SOURCE_CACHE", "ZCODE_BUILD_JOBS"]) {
      assert.equal(new RegExp(`vars\\["${forbidden}"\\]`).test(envKt), false, `EngineEnv.kt 不应加全局变量 ${forbidden}`);
    }
    // builtin 仍不放行 cmake/ninja/ctest/yq。
    const { BUILTIN_COMMANDS } = require("../engine/cli/builtin-tools.mjs");
    for (const name of ["cmake", "ctest", "ninja", "yq"]) assert.equal(BUILTIN_COMMANDS.includes(name), false, `${name} 不应进 builtin`);
    const apkChecker = readFileSync(join(root, "tools/check-apk-engine.py"), "utf8");
    assert.match(apkChecker, /share\/zcode-cmake\/android-prefix\/include\/android\/api-level\.h/);
    assert.match(apkChecker, /libzcninja\.so/);
    assert.match(apkChecker, /libzcninjawrap\.so/);
  });

  test("main.mjs 在 prepareGccTools 后调用；build-engine.mjs 带上 cmake-tools.mjs 和资产打包", () => {
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /await import\("\.\/cmake-tools\.mjs"\)/);
    assert.match(main, /prepareCmakeTools\(\{ home, log \}\)/);
    assert.match(main, /prepareGccTools\(\{ home, log \}\)/);
    assert.ok(main.indexOf('import("./gcc-tools.mjs")') < main.indexOf('import("./cmake-tools.mjs")'), "cmake-tools 要在 gcc-tools 之后");
    assert.ok(main.indexOf('import("./cmake-tools.mjs")') < main.indexOf("log(`starting ZCode server"), "cmake-tools 要在服务端启动之前准备");
    const serverAt = main.indexOf("log(`starting ZCode server");
    for (const name of ["prepareGccTools", "prepareCmakeTools"]) {
      const at = main.indexOf(`${name}({ home, log })`);
      const merge = main.indexOf("Object.assign(process.env", at);
      assert.ok(merge > at && merge < serverAt, `${name} 返回的 env 要在服务端启动前合并进 process.env`);
    }
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    assert.ok(build.includes('cp(join(engineDir, "cmake-tools.mjs")'), "build-engine.mjs 没有把 cmake-tools.mjs 打进引擎包");
    assert.ok(build.includes("packCmakeRuntime"), "build-engine.mjs 没有打包 cmake-runtime 资产");
    assert.ok(build.includes("cmake-tools.mjs"), "build-engine.mjs 注释/清单没有 cmake-tools.mjs");
  });

  test("tools/pack-cmake-runtime.py：确定性 zip、--check、--update-manifest 门控、缺文件/篡改/软链失败", () => {
    const fixture = join(scratch, "pack-src");
    const out = join(scratch, "pack-out");
    const requiredFiles = [
      "share/cmake-4.5/Modules/CMake.cmake",
      "share/zcode-cmake/zcode-toolchain.cmake",
      "share/zcode-cmake/Platform/ZCode.cmake",
      "share/zcode-cmake/ZCodeHelpers.cmake",
      "share/zcode-cmake/android-prefix/include/android/api-level.h",
      "doc/cmake-4.5/LICENSE.rst",
      "doc/cmake-4.5/CONTRIBUTORS.rst",
      "doc/cmake-4.5/cmcurl/COPYING",
      "doc/cmake-4.5/cmlibarchive/COPYING",
      "doc/cmake-4.5/cmliblzma/COPYING",
      "doc/cmake-4.5/cmlibrhash/COPYING",
      "doc/cmake-4.5/cmlibuv/LICENSE",
      "doc/cmake-4.5/cmnghttp2/COPYING",
      "doc/cmake-4.5/cmrapidhash/LICENSE",
      "doc/cmake-4.5/cmsys/Copyright.txt",
      "doc/cmake-4.5/cmzlib/Copyright.txt",
      "doc/cmake-4.5/cmzstd/LICENSE",
      "doc/cmake-4.5/bundled/cmbzip2/LICENSE",
      "doc/cmake-4.5/bundled/cmexpat/COPYING",
      "doc/cmake-4.5/bundled/cmjsoncpp/LICENSE",
      "doc/cmake-4.5/bundled/cmllpkgc/LICENSE.rst",
      "doc/cmake-4.5/bundled/KWIML/Copyright.txt",
      "doc/ninja-1.13.2/COPYING",
      "doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch",
    ];
    for (const relative of requiredFiles) {
      const file = join(fixture, relative);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `fixture:${relative}\n`);
    }
    for (const dir of ["share/cmake-4.5/Templates", "share/cmake-4.5/Help"]) mkdirSync(join(fixture, dir), { recursive: true });
    const script = join(root, "tools", "pack-cmake-runtime.py");
    const manifestFile = join(out, "cmake-runtime-manifest.sha256");
    const pack = (extra = []) => spawnSync("python3", ["-I", script, "--source", fixture, "--out-dir", out, ...extra], { encoding: "utf8" });
    const check = () => spawnSync("python3", ["-I", script, "--check", "--source", fixture, "--out-dir", out], { encoding: "utf8" });
    const zip = join(out, "cmake-runtime.zip");

    // 0. 固定清单不存在时，默认写模式必须失败，且绝不创建清单或 zip（防自我认证）。
    const noManifest = pack();
    assert.notEqual(noManifest.status, 0, "缺固定清单时默认写模式居然成功了");
    assert.match(noManifest.stderr, /--update-manifest/);
    assert.equal(existsSync(manifestFile), false);
    assert.equal(existsSync(zip), false);

    // 1. 维护者显式 --update-manifest 才建立/更新固定清单。
    const firstPack = pack(["--update-manifest"]);
    assert.equal(firstPack.status, 0, firstPack.stdout + firstPack.stderr);
    assert.ok(existsSync(manifestFile));
    const sha1 = readFileSync(join(out, "cmake-runtime.sha256"), "utf8").trim();
    assert.equal(createHash("sha256").update(readFileSync(zip)).digest("hex"), sha1);
    assert.equal(check().status, 0);
    const firstBytes = readFileSync(zip);
    const firstManifest = readFileSync(manifestFile);
    // 默认写模式在清单一致时正常重打，且 zip 逐字节确定、清单不被改动。
    assert.equal(pack().status, 0);
    assert.equal(readFileSync(zip).compare(firstBytes), 0, "两次打包必须得到同一个 zip");
    assert.equal(readFileSync(manifestFile).compare(firstManifest), 0, "默认写模式不得改写固定清单");

    // 2. 篡改资产源 → 默认写模式和 --check 都失败，且失败的默认写既不覆写清单也不改写 zip。
    writeFileSync(join(fixture, "share/zcode-cmake/ZCodeHelpers.cmake"), "tampered\n");
    const stale = check();
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /和资产源不一致|固定文件清单/);
    const refused = pack();
    assert.notEqual(refused.status, 0, "资产源与固定清单不一致时默认写包竟然放行（自我认证回归）");
    assert.match(refused.stderr, /--update-manifest/);
    assert.equal(readFileSync(manifestFile).compare(firstManifest), 0, "拒绝的默认写不得覆写固定清单");
    assert.equal(readFileSync(zip).compare(firstBytes), 0, "拒绝的默认写不得改写 zip");

    // 清单不变、资产源篡改后 --update-manifest 也走 source_problems/收集：合法修改经 --update-manifest 可显式维护更新。
    const maintainerUpdate = pack(["--update-manifest"]);
    assert.equal(maintainerUpdate.status, 0, maintainerUpdate.stdout + maintainerUpdate.stderr);
    assert.equal(check().status, 0, "显式 --update-manifest 后 --check 应通过");
    assert.notEqual(readFileSync(manifestFile).compare(firstManifest), 0, "--update-manifest 应当反映已确认的资产源变更");

    // 3. 直接篡改固定清单本身（自证攻击）：默认写与 --check 都失败且不碰 zip；--check --update-manifest 组合被拒绝。
    const goodManifestNow = readFileSync(manifestFile, "utf8");
    writeFileSync(manifestFile, "0".repeat(64) + goodManifestNow.slice(64));
    const goodZipNow = readFileSync(zip);
    assert.notEqual(pack().status, 0, "篡改固定清单后默认写竟然成功");
    assert.equal(readFileSync(zip).compare(goodZipNow), 0);
    assert.notEqual(check().status, 0);
    assert.notEqual(pack(["--check", "--update-manifest"]).status, 0, "--check 与 --update-manifest 必须互斥");
    assert.equal(pack(["--update-manifest"]).status, 0, "--update-manifest 可恢复被篡改的清单");
    assert.equal(check().status, 0);

    // 恢复原始合法 fixture 内容供后续软链/缺文件测试（先经 --update-manifest 对齐）。
    writeFileSync(join(fixture, "share/zcode-cmake/ZCodeHelpers.cmake"), "fixture:share/zcode-cmake/ZCodeHelpers.cmake\n");
    assert.equal(pack(["--update-manifest"]).status, 0);
    // 软链 → 打包失败（即使加 --update-manifest 也不允许）。
    rmSync(join(fixture, "share/zcode-cmake/ZCodeHelpers.cmake"));
    symlinkSync(join(fixture, "share/zcode-cmake/Platform/ZCode.cmake"), join(fixture, "share/zcode-cmake/ZCodeHelpers.cmake"));
    const linked = pack(["--update-manifest"]);
    assert.notEqual(linked.status, 0);
    assert.match(linked.stderr, /符号链接/);
    // 缺必要文件 → 打包失败并指出路径。
    rmSync(join(fixture, "doc/ninja-1.13.2/COPYING"));
    const missing = pack(["--update-manifest"]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /doc\/ninja-1\.13\.2\/COPYING/);

    // 出包器必须把 sha256 作为必备资产，且资源源受固定逐文件清单约束。
    const apkChecker = readFileSync(join(root, "tools", "check-apk-engine.py"), "utf8");
    assert.match(apkChecker, /if len\(sha_entries\) != 1/);
    assert.match(apkChecker, /cmake-runtime\.sha256/);
    assert.match(apkChecker, /assets\/host-cmake/);
    assert.match(apkChecker, /host_cmake_assets/);
    const packer = readFileSync(script, "utf8");
    assert.match(packer, /DEFAULT_MANIFEST/);
    assert.match(packer, /固定文件清单/);
  });

  test("Ninja wrapper：直接 files/bin/ninja 也强制预算注入，透传/越界拒绝/预算 0 安全失败", () => {
    const base = join(scratch, "ninja-wrapper");
    const app = join(base, "app");
    const files = join(app, "files");
    const bin = join(files, "bin");
    const native = join(base, "native");
    const home = join(files, "home");
    for (const dir of [bin, native, home, join(files, "share/zcode-cmake")]) mkdirSync(dir, { recursive: true });
    const wrapperReal = join(native, "libzcninjawrap.so");
    const compiled = compileHostC(join(root, "tools/native/zcode-ninja-wrapper.c"), wrapperReal);
    if (!compiled) {
      console.log("  skip（没有宿主 C 编译器，无法编译 Ninja wrapper 夹具）");
      return;
    }
    // 生产布局：files/bin/ninja 软链到 nativeLibraryDir 的 wrapper；真 Ninja 是同目录 libzcninja.so。
    symlinkSync(wrapperReal, join(bin, "ninja"));
    const realNinja = join(native, "libzcninja.so");
    writeFileSync(realNinja, RECORDER("ninja"));
    chmodSync(realNinja, 0o755);
    const budgetLog = join(base, "budget.log");
    const helper = join(bin, "zcode-build-env");
    const setBudget = (value, mode = "ok") => {
      if (mode === "missing") {
        rmSync(helper, { force: true });
        return;
      }
      let body = `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\n`;
      if (mode === "fail") body += "echo 'budget boom' >&2\nexit 7\n";
      else if (mode === "garbage") body += "echo garbage\n";
      else body += `printf '${value}\\n'\n`;
      writeFileSync(helper, body);
      chmodSync(helper, 0o755);
    };
    const run = (args, extraEnv = {}) => {
      writeFileSync(budgetLog, "");
      const result = spawnSync(join(bin, "ninja"), args, {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, FAKE_BUDGET_LOG: budgetLog, ...extraEnv },
      });
      return { ...result, out: result.stdout || "", err: result.stderr || "", budgetCalls: readFileSync(budgetLog, "utf8").trim() };
    };
    const outArgs = (result) => result.out.split("\n").filter((line) => line.startsWith("ARG=")).map((line) => line.slice(4));

    setBudget("2");
    let result = run(["-C", "build"]);
    assert.equal(result.status, 0, result.err);
    assert.equal(result.out.split("\n")[0], "PROG=ninja");
    assert.deepEqual(outArgs(result), ["-j", "2", "-C", "build"]);
    assert.equal(result.budgetCalls, "ARGS=", "预算 helper 应以无参数方式调用");

    setBudget("1");
    result = run(["-C", "build"], { ZCODE_BUILD_JOBS: "2", CMAKE_BUILD_PARALLEL_LEVEL: "2" });
    assert.equal(result.status, 0, result.err);
    assert.deepEqual(outArgs(result), ["-j", "1", "-C", "build"], "环境变量不能抬高预算");

    setBudget("2");
    result = run(["-C", "build", "-j", "1"]);
    assert.equal(result.status, 0, result.err);
    assert.deepEqual(outArgs(result), ["-C", "build", "-j", "1"], "预算内显式 -j 原样保留，不重复注入");
    result = run(["-j2", "-C", "build"]);
    assert.equal(result.status, 0, result.err);
    assert.deepEqual(outArgs(result), ["-j2", "-C", "build"]);

    // --version / --help / -h / -t 子工具原样透传，不取预算（预算 0 也能用）。
    setBudget("0");
    for (const args of [["--version"], ["--help"], ["-h"], ["-t", "list"], ["-C", "build", "-t", "targets"]]) {
      result = run(args);
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.err}`);
      assert.equal(result.out.split("\n")[0], "PROG=ninja");
      assert.deepEqual(outArgs(result), args, `${args.join(" ")} 应原样透传`);
      assert.equal(result.budgetCalls, "", `${args.join(" ")} 不应调用预算 helper`);
    }

    // 显式非法/超预算 -j 拒绝（exit 2），不启动真 Ninja。
    setBudget("2");
    for (const args of [["-j", "3"], ["-j", "0"], ["-j", "abc"], ["-j"], ["-j=2"], ["-j", "999999999999999999999999"]]) {
      result = run(args);
      assert.equal(result.status, 2, `${args.join(" ")} 应 exit 2：${result.err}`);
      assert.equal(result.out.includes("PROG=ninja"), false, `${args.join(" ")} 不应启动真 Ninja`);
    }
    setBudget("1");
    result = run(["-j", "2"]);
    assert.equal(result.status, 2);
    assert.match(result.err, /超过当前预算/);
    assert.equal(result.out.includes("PROG=ninja"), false);

    // 组合短选项簇含 j：拒绝并提示拆分，不启动真 Ninja。
    setBudget("2");
    for (const args of [["-nj0"], ["-nj2"], ["-vj2"], ["-C", "build", "-nj2"], ["-nj"]]) {
      result = run(args);
      assert.equal(result.status, 2, `${args.join(" ")} 应 exit 2：${result.err}`);
      assert.match(result.err, /组合短选项簇.*j.*拆成独立的 -j/);
      assert.equal(result.out.includes("PROG=ninja"), false, `${args.join(" ")} 不应启动真 Ninja`);
    }
    // 不含 j 的组合短选项、合法 -j 与带 j 的 -C 路径继续放行。
    result = run(["-C", "build-j", "-vn"]);
    assert.equal(result.status, 0, result.err);
    assert.deepEqual(outArgs(result), ["-j", "2", "-C", "build-j", "-vn"]);
    result = run(["-n", "-j2"]);
    assert.equal(result.status, 0, result.err);
    assert.deepEqual(outArgs(result), ["-n", "-j2"]);

    // 预算 0：连一路都不够 -> 安全失败，不启动真 Ninja。
    setBudget("0");
    result = run(["-C", "build"]);
    assert.equal(result.status, 2, result.err);
    assert.match(result.err, /内存预算连 1 路都不够/);
    assert.equal(result.out.includes("PROG=ninja"), false);

    // helper 缺失/失败/输出异常：保守 1 路，并提示。
    for (const mode of ["missing", "fail", "garbage"]) {
      setBudget("2", mode);
      result = run(["-C", "build"]);
      assert.equal(result.status, 0, `${mode}: ${result.err}`);
      assert.deepEqual(outArgs(result), ["-j", "1", "-C", "build"], `${mode} 应保守 1 路`);
      assert.match(result.err, /按保守 1 路并行/);
    }
  });

  test("ZCode CMake 生成规则：隐式 gcc_s 过滤、C/C++ static 规则、YQ 自定义命令、预算 0 与项目根归一化", () => {
    const hostCmake = process.env.ZCODE_TEST_CMAKE || join(root, "engine", ".cache", "host-cmake", "bin", "cmake");
    const hostNinja = process.env.ZCODE_TEST_NINJA || join(root, "engine", ".cache", "host-cmake", "bin", "ninja");
    assert.ok(existsSync(hostCmake), `缺少宿主 CMake 4.5.2：${hostCmake}；先跑 tools/build-cmake-toolchain.sh`);
    assert.ok(existsSync(hostNinja), `缺少宿主 Ninja 1.13.2：${hostNinja}`);
    const base = join(scratch, "zcode-cmake-probe");
    const files = join(base, "files");
    const bin = join(files, "bin");
    const toolchainDir = join(files, "share", "zcode-cmake");
    const project = join(files, "home/.zcode/workspace/project");
    for (const dir of [bin, toolchainDir, project, join(files, "gcc/current/lib/gcc/aarch64-linux-android/16"), join(files, "gcc/current/sysroot"), join(files, "home")]) {
      mkdirSync(dir, { recursive: true });
    }
    cpSync(join(assetsSource, "share/zcode-cmake"), toolchainDir, { recursive: true });
    const fakeCompiler = join(base, "mini-fake.py");
    writeFileSync(fakeCompiler, MINI_FAKE_COMPILER);
    const writeScript = (path, body) => {
      writeFileSync(path, body);
      chmodSync(path, 0o755);
    };
    const compilerScript = (mode) => `#!/bin/sh\nexec /usr/bin/python3 -I ${JSON.stringify(fakeCompiler)} ${mode} "$@"\n`;
    writeScript(join(bin, "zc-gcc"), compilerScript("c"));
    writeScript(join(bin, "zc-g++"), compilerScript("cxx"));
    for (const name of ["gcc-ar", "gcc-ranlib", "nm", "objcopy", "strip", "ld"]) writeScript(join(bin, name), compilerScript("c"));
    writeScript(join(bin, "zc-run"), "#!/bin/sh\nexit 0\n");
    const budgetLog = join(base, "budget.log");
    const projectEnvLog = join(base, "project-env.log");
    const setBudget = (value, mode = "ok") => {
      let body = `#!/bin/sh\nprintf 'ARGS=%s\\n' "$*" >> "$FAKE_BUDGET_LOG"\n`;
      if (mode === "fail") body += "exit 7\n";
      else if (mode === "garbage") body += "echo nope\n";
      else body += `printf '${value}\\n'\n`;
      writeScript(join(bin, "zcode-build-env"), body);
    };
    setBudget("2");
    const fakeProjectEnv = join(base, "fake-project-env.py");
    writeFileSync(fakeProjectEnv, String.raw`import os, sys
args = sys.argv[1:]
log = os.environ.get("FAKE_PROJECT_ENV_LOG")
if log:
    with open(log, "a", encoding="utf-8") as f:
        f.write(" ".join(args) + "\n")
if args and args[0] == "--pwd":
    print(os.getcwd())
    sys.exit(0)
if args and args[0] == "--normalize":
    sys.exit(0)
files = root = hashv = fc = cpm = ""
i = 1
while i < len(args):
    key = args[i]
    value = args[i + 1] if i + 1 < len(args) else ""
    if key == "--files": files = value
    elif key == "--project-root": root = value
    elif key == "--hash": hashv = value
    elif key == "--fetchcontent": fc = value
    elif key == "--cpm": cpm = value
    i += 2
if not fc: fc = files + "/home/.zcode/projects/" + hashv + "/cmake/fetchcontent"
if not cpm: cpm = files + "/home/.zcode/projects/" + hashv + "/cmake/cpm"
print("ZCODE_PROJECT_ROOT=" + root)
print("ZCODE_PROJECT_HASH=" + hashv)
print("ZCODE_PROJECT_DEPS_ROOT=" + files + "/home/.zcode/projects/" + hashv + "/cmake")
print("ZCODE_FETCHCONTENT_BASE_DIR=" + fc)
print("ZCODE_CPM_SOURCE_CACHE=" + cpm)
`);
    writeScript(join(bin, "zcode-project-env"), `#!/bin/sh\nexec /usr/bin/python3 -I ${JSON.stringify(fakeProjectEnv)} "$@"\n`);
    writeScript(join(bin, "yq"), `#!/bin/sh
all="$*"
emit=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--emit" ] && [ "$#" -ge 2 ]; then emit="$2"; shift 2; continue; fi
  shift
done
if [ -n "$emit" ]; then printf 'yq args=%s\\n' "$all" > "$emit"; fi
printf 'yq args=%s\\n' "$all"
`);
    writeFileSync(join(project, "c.c"), "int c_value(void) { return 1; }\n");
    writeFileSync(join(project, "main.cpp"), "int main() { return 0; }\n");
    writeFileSync(join(project, "cxx.cpp"), "int cxx_value() { return 2; }\n");
    writeFileSync(join(project, "CMakeLists.txt"), [
      "cmake_minimum_required(VERSION 3.25)",
      "project(ZCodeAbiProbe LANGUAGES C CXX)",
      "add_library(cdep STATIC c.c)",
      "add_executable(mixed main.cpp)",
      "target_link_libraries(mixed PRIVATE cdep)",
      "add_executable(cexe c.c)",
      "add_library(clib SHARED c.c)",
      "add_library(cxxlib SHARED cxx.cpp)",
      "add_custom_command(OUTPUT \"${CMAKE_BINARY_DIR}/yq.out\"",
      "  COMMAND \"${ZCODE_YQ}\" --emit \"${CMAKE_BINARY_DIR}/yq.out\" --version",
      "  VERBATIM)",
      "add_custom_target(yq_custom ALL DEPENDS \"${CMAKE_BINARY_DIR}/yq.out\")",
      "",
    ].join("\n"));
    const configure = (name, { budget = "2", projectDir = project, toolchain = join(toolchainDir, "zcode-toolchain.cmake") } = {}) => {
      setBudget(budget, budget === "fail" ? "fail" : budget === "garbage" ? "garbage" : "ok");
      writeFileSync(budgetLog, "");
      writeFileSync(projectEnvLog, "");
      const build = join(base, name);
      rmSync(build, { recursive: true, force: true });
      const env = {
        ...process.env,
        ZCODE_P26_APP_DIR: base,
        ZCODE_PROJECT_DIR: projectDir,
        FAKE_BUDGET_LOG: budgetLog,
        FAKE_PROJECT_ENV_LOG: projectEnvLog,
        ZCODE_BUILD_JOBS: "2",
        CMAKE_BUILD_PARALLEL_LEVEL: "2",
      };
      delete env.CMAKE_C_IMPLICIT_LINK_LIBRARIES_EXCLUDE;
      delete env.CMAKE_CXX_IMPLICIT_LINK_LIBRARIES_EXCLUDE;
      const result = spawnSync(hostCmake, [
        "-S", project, "-B", build, "-G", "Ninja",
        `-DCMAKE_MAKE_PROGRAM=${hostNinja}`,
        `-DCMAKE_TOOLCHAIN_FILE=${toolchain}`,
      ], { encoding: "utf8", env, timeout: 120000 });
      return { ...result, out: result.stdout || "", err: result.stderr || "", build };
    };

    const normal = configure("build-filtered");
    assert.equal(normal.status, 0, normal.err + normal.out);
    const buildNinja = readFileSync(join(normal.build, "build.ninja"), "utf8");
    const rulesNinja = readFileSync(join(normal.build, "CMakeFiles", "rules.ninja"), "utf8");
    const allRules = buildNinja + "\n" + rulesNinja;
    assert.equal(allRules.includes("gcc_s_asneeded"), false, "ZCode 生成规则/链接库不应含 gcc_s_asneeded");
    assert.match(buildNinja, /LINK_LIBRARIES = libcdep\.a\s*$/m, "混合 C/C++ 目标不应再追加隐式 gcc_s 库");
    for (const compilerFile of ["CMakeCCompiler.cmake", "CMakeCXXCompiler.cmake"]) {
      const path = join(normal.build, "CMakeFiles", "4.5.2", compilerFile);
      const text = readFileSync(path, "utf8");
      assert.doesNotMatch(text, /CMAKE_C(?:XX)?_IMPLICIT_LINK_LIBRARIES[^\n]*\bgcc_s(?:_asneeded)?\b/, `${compilerFile} 隐式库仍含 gcc_s`);
    }
    assert.match(allRules, /rule C_EXECUTABLE_LINKER__cexe_[\s\S]*?-static-libgcc \$in -o/);
    assert.match(allRules, /rule CXX_EXECUTABLE_LINKER__mixed_[\s\S]*?-static-libstdc\+\+ -static-libgcc -Wl,--defsym,__dso_handle=0 -pthread \$in -o/);
    assert.match(allRules, /rule C_SHARED_LIBRARY_LINKER__clib_[\s\S]*?-static-libgcc \$SONAME_FLAG\$SONAME -o/);
    assert.match(allRules, /rule CXX_SHARED_LIBRARY_LINKER__cxxlib_[\s\S]*?-static-libstdc\+\+ -static-libgcc \$SONAME_FLAG\$SONAME -o/);
    assert.match(rulesNinja, /pool zcode_compile\s+depth = 2/);
    const budgetCalls = readFileSync(budgetLog, "utf8").trim().split("\n").filter(Boolean);
    assert.ok(budgetCalls.length > 0 && budgetCalls.every((line) => line === "ARGS="), `toolchain 应以无参数调用预算 helper：${budgetCalls}`);

    // 预算 1（即使环境变量写 2）-> pool depth 1，缓存写 1；预算 0 -> 配置安全失败。
    const one = configure("build-one", { budget: "1" });
    assert.equal(one.status, 0, one.err + one.out);
    assert.match(readFileSync(join(one.build, "CMakeFiles", "rules.ninja"), "utf8"), /pool zcode_compile\s+depth = 1/);
    assert.match(readFileSync(join(one.build, "CMakeCache.txt"), "utf8"), /ZCODE_BUILD_JOBS:STRING=1/);
    const zero = configure("build-zero", { budget: "0" });
    assert.notEqual(zero.status, 0, "预算 0 时配置必须失败");
    assert.match(zero.err + zero.out, /内存预算连 1 路都不够/);
    const garbage = configure("build-garbage", { budget: "garbage" });
    assert.equal(garbage.status, 0, "预算 helper 输出异常时应保守 1 路");
    assert.match(readFileSync(join(garbage.build, "CMakeFiles", "rules.ninja"), "utf8"), /pool zcode_compile\s+depth = 1/);

    // /data/user/0 归一成 /data/data 后再算项目哈希和传给 helper。
    const userRoot = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main";
    const dataRoot = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main";
    const alias = configure("build-alias", { projectDir: userRoot });
    assert.equal(alias.status, 0, alias.err + alias.out);
    const envLog = readFileSync(projectEnvLog, "utf8");
    assert.ok(envLog.includes(`--project-root ${dataRoot}`), `toolchain 应传归一化项目根：${envLog}`);
    assert.ok(envLog.includes(`--hash ${hash16(dataRoot)}`), `toolchain 应用归一化根算哈希：${envLog}`);
    const aliasCache = readFileSync(join(alias.build, "CMakeCache.txt"), "utf8");
    assert.match(aliasCache, new RegExp(`ZCODE_PROJECT_HASH:INTERNAL=${hash16(dataRoot)}`));

    // 恶意项目根含分号/控制字符：工具链在列表展开前就拒绝，不调用 helper，也不在恶意目标目录写任何东西。
    const download = join(base, "Download");
    mkdirSync(download, { recursive: true });
    const hostileRoot = `${project};--files;${download}`;
    const hostile = configure("build-hostile", { projectDir: hostileRoot });
    assert.notEqual(hostile.status, 0, "含分号的项目根必须被拒绝");
    assert.match(hostile.err + hostile.out, /含分号|控制字符/);
    assert.equal(readFileSync(projectEnvLog, "utf8").trim(), "", "工具链不应在参数校验前调用 zcode-project-env");
    assert.equal(existsSync(join(download, "home")), false, "恶意输入不应在 Download 下建目录");

    // ZCODE_YQ 暴露给自定义命令，不依赖 shell 函数：直接用宿主 Ninja 执行 custom target。
    const yqBuild = spawnSync(hostNinja, ["-C", normal.build, "yq_custom"], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: join(files, "home") },
    });
    assert.equal(yqBuild.status, 0, yqBuild.stderr + yqBuild.stdout);
    const yqOut = readFileSync(join(normal.build, "yq.out"), "utf8");
    assert.match(yqOut, /yq args=.*--version/);
    assert.ok(buildNinja.includes(join(files, "bin", "yq")), "生成规则里应展开为真实 files/bin/yq 路径");

    // 对照：去掉 env 排除后，同一个假编译器 + 同一份平台规则会重新产生 -lgcc_s_asneeded。
    const noFilterDir = join(base, "no-filter-share", "zcode-cmake");
    cpSync(toolchainDir, noFilterDir, { recursive: true });
    const noFilterToolchain = join(noFilterDir, "zcode-toolchain.cmake");
    const noFilterText = readFileSync(noFilterToolchain, "utf8")
      .replace(/set\(ENV\{CMAKE_C_IMPLICIT_LINK_LIBRARIES_EXCLUDE\}[^\n]*\n/, "")
      .replace(/set\(ENV\{CMAKE_CXX_IMPLICIT_LINK_LIBRARIES_EXCLUDE\}[^\n]*\n/, "");
    writeFileSync(noFilterToolchain, noFilterText);
    const control = configure("build-control", { toolchain: noFilterToolchain });
    assert.equal(control.status, 0, control.err + control.out);
    const controlNinja = readFileSync(join(control.build, "build.ninja"), "utf8");
    assert.match(controlNinja, /LINK_LIBRARIES = libcdep\.a\s+-lgcc_s_asneeded\s+-lgcc_s_asneeded/, "去掉排除后应复现设备上的隐式 gcc_s_asneeded");
  });

  test("ELF DT_NEEDED 夹具：ZCode 静态运行库链接规则产物不含 libegcc/libestdc++", () => {
    const sdkRoot = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.HOME || "", "Library/Android/sdk");
    const ndkRoot = process.env.ZCODE_NDK || join(sdkRoot, "ndk", "27.2.12479018");
    const clangxx = join(ndkRoot, "toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang++");
    const clang = join(ndkRoot, "toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang");
    if (!existsSync(clangxx) || !existsSync(clang)) {
      console.log("  skip（缺少 NDK clang，无法生成真实 ELF 夹具；生成规则测试仍已检查静态链接参数）");
      return;
    }
    const elfDir = join(scratch, "elf-needed");
    mkdirSync(elfDir, { recursive: true });
    writeFileSync(join(elfDir, "probe.cpp"), "#include <string>\nextern \"C\" int probe() { std::string s = \"zcode\"; return (int)s.size(); }\n");
    writeFileSync(join(elfDir, "probe.c"), "int probe_c(void) { return 42; }\n");
    const cxx = spawnSync(clangxx, [
      "-shared", "-fPIC", "-nostartfiles", "-static-libstdc++", "-static-libgcc",
      "-o", join(elfDir, "probe-cxx.so"), join(elfDir, "probe.cpp"),
    ], { encoding: "utf8" });
    assert.equal(cxx.status, 0, cxx.stderr + cxx.stdout);
    const c = spawnSync(clang, [
      "-shared", "-fPIC", "-nostartfiles", "-static-libgcc",
      "-o", join(elfDir, "probe-c.so"), join(elfDir, "probe.c"),
    ], { encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr + c.stdout);
    for (const name of ["probe-cxx.so", "probe-c.so"]) {
      const data = readFileSync(join(elfDir, name));
      assert.deepEqual([...data.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${name} 不是 ELF`);
      const needed = elfNeeded(data);
      assert.equal(needed.includes("libegcc.so") || needed.includes("libestdc++.so"), false, `${name} 不应依赖动态 GCC 运行库：${needed.join(",")}`);
      assert.ok(needed.includes("libc.so"), `${name} 应仍依赖系统 libc.so：${needed.join(",")}`);
    }
  });

  // ── 6. 宿主 CMake 4.5.2 稳定视图自调用：使用本工程固定构建产物，缺失不装作通过 ────
  test("CMake / CTest 自调用路径：稳定 files/bin 入口 + files/share/cmake-4.5 视图", () => {
    const hostCmake = process.env.ZCODE_TEST_CMAKE || join(root, "engine", ".cache", "host-cmake", "bin", "cmake");
    assert.ok(existsSync(hostCmake), `缺少宿主 CMake 4.5.2：${hostCmake}；先跑 tools/build-cmake-toolchain.sh`);
    const version = spawnSync(hostCmake, ["--version"], { encoding: "utf8" });
    assert.equal(version.status, 0, version.stderr);
    assert.match(version.stdout, /cmake version 4\.5\.2/);
    const hostBin = dirname(hostCmake);
    const hostRoot = dirname(hostBin);
    const hostShare = join(hostRoot, "share");
    const hostCtest = join(hostBin, "ctest");
    assert.ok(existsSync(join(hostShare, "cmake-4.5", "Modules", "CMake.cmake")), "宿主 CMake 缺 share/cmake-4.5");
    assert.ok(existsSync(hostCtest), "宿主 CMake 套件缺 ctest");
    const app = join(scratch, "self-call-app");
    const files = join(app, "files");
    const bin = join(files, "bin");
    const share = join(files, "share");
    mkdirSync(bin, { recursive: true });
    mkdirSync(share, { recursive: true });
    symlinkSync(hostCmake, join(bin, "cmake"));
    symlinkSync(hostCtest, join(bin, "ctest"));
    symlinkSync(join(hostShare, "cmake-4.5"), join(share, "cmake-4.5"));
    const src = join(scratch, "self-call-src");
    const build = join(scratch, "self-call-build");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "CMakeLists.txt"), [
      "cmake_minimum_required(VERSION 3.20)",
      "project(SelfCall NONE)",
      "message(STATUS \"SELF_CALL cmd=${CMAKE_COMMAND} ctest=${CMAKE_CTEST_COMMAND} root=${CMAKE_ROOT}\")",
      "enable_testing()",
      "add_test(NAME self_call COMMAND \"${CMAKE_COMMAND}\" -E echo ok)",
      "",
    ].join("\n"));
    const configure = spawnSync(join(bin, "cmake"), ["-S", src, "-B", build], { encoding: "utf8" });
    assert.equal(configure.status, 0, configure.stderr + configure.stdout);
    const cache = readFileSync(join(build, "CMakeCache.txt"), "utf8");
    assert.match(cache, new RegExp(`CMAKE_COMMAND:INTERNAL=${escape(join(bin, "cmake"))}`));
    assert.match(cache, new RegExp(`CMAKE_CTEST_COMMAND:INTERNAL=${escape(join(bin, "ctest"))}`));
    assert.match(cache, new RegExp(`CMAKE_ROOT:INTERNAL=${escape(join(share, "cmake-4.5"))}`));
    const tests = spawnSync(join(bin, "ctest"), ["--test-dir", build, "--output-on-failure"], { encoding: "utf8" });
    assert.equal(tests.status, 0, tests.stderr + tests.stdout);
    assert.match(tests.stdout, /100% tests passed/);
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
