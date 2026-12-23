// GCC 16.2.0 的启动准备（1.6.0）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 zc_gcc_files / zc_gcc_root / gcc / g++ / zc-run 写进 ~/.zcode/gcc-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 为什么是 shell 函数而不是 PATH 里的命令：编译要带 5 个路径参数，而路径里有版本号（files/gcc/<sha 前 16 位>）。
// 函数在这里现算，用户（模型）直接写 `gcc -O2 hello.c`、`g++ -std=c++17 main.cpp` 就行。和 pnpm（npm-tools.mjs）、
// Go（go-tools.mjs）是同一个理由：上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数。
// 数据根统一优先读 files/gcc/current（和 CMake 的 zc-gcc/zc-g++ 包装器一致）；旧安装没有 current 时才
// 回退到 files/run/gcc-home / 最新版本目录。
//
// 那 5 个路径参数是探针在真机上验过的（gcc-probe/REPORT.md §7.2；§3.3 是只给两个 -B / --sysroot 时头文件全丢的现场）：
//   -B<files>/bin/                                 cc1、cc1plus、collect2、as、ld 都在这里（指向安装库目录的符号链接）
//   -B<root>/lib/gcc/aarch64-linux-android/16/      crt*.o、libgcc.a，以及这一层里的 include（stddef.h）
//   --sysroot=<root>/sysroot                       bionic 头、libc/libm/libdl、libestdc++/libegcc
//   -isystem <root>/aarch64-linux-android/include/c++/16                         libstdc++ 头
//   -isystem <root>/aarch64-linux-android/include/c++/16/aarch64-linux-android   bits/c++config.h 那一层
// GCC 驱动用 realpath(argv[0]) 推前缀，推到安装库目录（不是 files/），所以这 5 个参数不能省。
//
// 默认目标 API：随包 GCC 驱动的 extra-options 钩子在没有 -mandroid-version-min= 时会读 ro.build.version.sdk
// （API34 设备默认按 34 编），与 App minSdk 29 不符。因此 shell gcc/g++、ZCODE_GCC_FLAGS 和 CMake 的
// zc-gcc/zc-g++（libzcwrap.so）统一默认补 -mandroid-version-min=29。用户显式传 -mandroid-version-min=N
// （含 @响应文件及其嵌套 @）时函数/wrapper 不再补 29，把显式值原样交给驱动校验（10–99 两位数字，否则驱动报
// invalid platform version），并保证展开后只有一个值（避免 spec 里的 %{mandroid-version-min=*: -D...=%*} 重复展开）。
// shell 函数的 @rsp 扫描由 installShellFunctions 同步写到 ~/.zcode/gcc-rsp-scan.cjs：递归深度、libiberty 引号/反斜杠
// 切词与共享 64MiB 读取预算与 zcode-gcc-wrapper.c 对齐；嵌套 @ 无法展开（循环、缺失/不可读、超预算、超递归深度）
// 或解析器/node 不可用时失败关闭（不补 29），绝不与用户藏在未展开 rsp 里的显式值叠出两个版本值。
// 显式更高 API 是用户 opt-in：产物最低运行 API 随之提高；默认 API29 产物在 API29–34+ 都能运行，旧产物不变。
//
// Makefile 里用 CC=gcc 的话，函数传不进 make 起的 /system/bin/sh。所以这里还把同样 5 个路径参数加默认 API 参数导出成
// ZCODE_GCC_FLAGS，Makefile 里写 `CFLAGS += $(ZCODE_GCC_FLAGS)`、`LDFLAGS += $(ZCODE_GCC_FLAGS)`（技能里有例子）。
//
// zc-run 覆盖：C++ 产物动态链接 libestdc++.so / libegcc.so 时，把安装库目录加进 LD_LIBRARY_PATH 再交给启动器。
// 推荐写 -static-libstdc++（不需要它们）；这里是给「坚持动态链接」的产物留一条路（真机上还没验，技能里写明了）。
import * as nodeFs from "node:fs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";
import { builtinGccFlagsForFiles } from "./cli/builtin-tools.mjs";

const BASHRC_MARKER = "# zcode-android-gcc-tools";
export const RSP_SCANNER_FILENAME = "gcc-rsp-scan.cjs";

/**
 * 与 tools/native/zcode-gcc-wrapper.c 的 rsp_has_version_min / has_explicit_version_min 对齐的 @rsp 扫描：
 *  - 顶层 argv 的 @file 从 depth=0 起扫；depth < 4 时的嵌套 @file 递归到 depth+1（最深打开 depth=4 的文件）；
 *  - 按 libiberty buildargv 切词（isspace 空白、单/双引号、引号外及双引号内反斜杠转义下一字节；单引号内反斜杠不转义；
 *    token 缓冲同 C 的 4096 字节数组上限，只留前 4095 字节；比较到首个 NUL 为止，与 C 字符串一致）；
 *  - 所有 argv @rsp 共享 64MiB 读取预算；相对路径按当前工作目录打开（同 libiberty expandargv）。
 * 返回 status：
 *  - "found"：已确认显式 -mandroid-version-min=（不补默认 29）；
 *  - "absent"：所有可达内容都在深度与预算内读完且无循环/缺失，确认没有显式值（补默认 29）；
 *  - "unknown"：遇到循环（按当前递归栈的 dev:ino 判环，不误伤菱形重复包含）、缺失/非普通/不可读文件、
 *    预算在 EOF 前耗尽、或 depth=4 处还有未展开的嵌套 @ —— 失败关闭，一律不补 29，避免与驱动随后展开的显式值并存。
 * 注意：函数体保持完全自包含（不引用外层闭包变量），installShellFunctions 用 toString() 原样生成 ~/.zcode/gcc-rsp-scan.cjs，
 * 保证 ESM 直接调用与 shell 子进程调用跑的是同一份逻辑。
 */
function scanGccVersionMin(argv, fsImpl, budgetBytes) {
  const PREFIX = "-mandroid-version-min=";
  const MAX_DEPTH = 4;
  const MAX_TOKEN = 4095;
  let budget = typeof budgetBytes === "number" && Number.isFinite(budgetBytes) && budgetBytes >= 0
    ? Math.floor(budgetBytes)
    : 64 * 1024 * 1024;
  const activeInodes = new Set();

  function flushToken(state) {
    const wasInToken = state.inToken;
    let t = state.tok;
    state.inToken = false;
    state.tok = "";
    if (!wasInToken) return null;
    const nul = t.indexOf("\0");
    if (nul !== -1) t = t.slice(0, nul);
    if (t.length === 0) return null;
    if (t.startsWith(PREFIX)) return { status: "found", reason: "explicit" };
    if (t.length > 1 && t.charCodeAt(0) === 64) {
      const atDepth = state.depth;
      if (atDepth < MAX_DEPTH) {
        const sub = scanFile(t.slice(1), atDepth + 1);
        return sub.status === "absent" ? null : sub;
      }
      return { status: "unknown", reason: "depth" };
    }
    return null;
  }

  function scanFile(path, depth) {
    if (!path || path.indexOf("\0") !== -1) return { status: "unknown", reason: "missing" };
    let st;
    try {
      st = fsImpl.statSync(path);
    } catch {
      return { status: "unknown", reason: "missing" };
    }
    if (!st.isFile()) return { status: "unknown", reason: "not-regular-file" };
    const inodeKey = String(st.dev) + ":" + String(st.ino);
    if (activeInodes.has(inodeKey)) return { status: "unknown", reason: "cycle" };
    if (budget <= 0) return { status: "unknown", reason: "budget" };

    activeInodes.add(inodeKey);
    let fd = null;
    try {
      fd = fsImpl.openSync(path, "r");
      const chunk = Buffer.alloc(Math.min(65536, Math.max(1, budget)));
      const state = { inToken: false, tok: "", quote: 0, depth };
      let escape = false;
      let hitEof = false;
      while (budget > 0) {
        const want = Math.min(chunk.length, budget);
        let n = 0;
        try {
          n = fsImpl.readSync(fd, chunk, 0, want, null);
        } catch {
          return { status: "unknown", reason: "read" };
        }
        if (n <= 0) {
          hitEof = true;
          break;
        }
        budget -= n;
        for (let i = 0; i < n; i++) {
          const c = chunk[i];
          if (escape) {
            escape = false;
            if (state.tok.length < MAX_TOKEN) state.tok += String.fromCharCode(c);
            continue;
          }
          if (state.quote === 0) {
            if (c === 32 || (c >= 9 && c <= 13)) {
              if (state.inToken) {
                const r = flushToken(state);
                if (r) return r;
              }
            } else if (c === 39 || c === 34) {
              state.inToken = true;
              state.quote = c;
            } else if (c === 92) {
              state.inToken = true;
              escape = true;
            } else {
              state.inToken = true;
              if (state.tok.length < MAX_TOKEN) state.tok += String.fromCharCode(c);
            }
          } else if (state.quote === 34) {
            if (c === 34) state.quote = 0;
            else if (c === 92) escape = true;
            else if (state.tok.length < MAX_TOKEN) state.tok += String.fromCharCode(c);
          } else {
            if (c === 39) state.quote = 0;
            else if (state.tok.length < MAX_TOKEN) state.tok += String.fromCharCode(c);
          }
        }
      }
      if (!hitEof) return { status: "unknown", reason: "budget" };
      if (state.inToken) {
        const r = flushToken(state);
        if (r) return r;
      }
      return { status: "absent", reason: null };
    } catch {
      return { status: "unknown", reason: "read" };
    } finally {
      if (fd !== null) {
        try { fsImpl.closeSync(fd); } catch { /* ignore close errors */ }
      }
      activeInodes.delete(inodeKey);
    }
  }

  let firstUnknown = null;
  for (let a = 0; a < argv.length; a++) {
    const arg = argv[a];
    if (typeof arg !== "string" || arg.length === 0) continue;
    if (arg.startsWith(PREFIX)) return { status: "found", reason: "explicit-argv" };
    if (arg.length > 1 && arg.charCodeAt(0) === 64) {
      const r = scanFile(arg.slice(1), 0);
      if (r.status === "found") return r;
      if (r.status === "unknown" && firstUnknown === null) firstUnknown = r;
    }
  }
  return firstUnknown || { status: "absent", reason: null };
}

/** ESM 侧直接测试入口：与写入 ~/.zcode/gcc-rsp-scan.cjs 的函数完全同源。 */
export function checkGccVersionMinArgs(argv, { fsImpl = nodeFs, budgetBytes } = {}) {
  return scanGccVersionMin(argv, fsImpl, budgetBytes);
}

function buildRspScannerSource() {
  return [
    '"use strict";',
    'const fs = require("node:fs");',
    `const scanGccVersionMin = ${scanGccVersionMin.toString()};`,
    "module.exports = { scanGccVersionMin };",
    "if (require.main === module) {",
    "  const argv = process.argv.slice(2);",
    '  const args = argv[0] === "--" ? argv.slice(1) : argv;',
    "  const result = scanGccVersionMin(args, fs);",
    '  process.exit(result.status === "absent" ? 20 : result.status === "found" ? 10 : 30);',
    "}",
    "",
  ].join("\n");
}
const RSP_SCANNER_SOURCE = buildRspScannerSource();

/** 写进 ~/.zcode/gcc-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 GCC 16 编 C / C++。不要手改。",
  "#",
  "# gcc / g++：GNU GCC 16.2.0（C17、C++17）。编译器和它的数据不在一个地方（程序在安装库目录，",
  "#   头文件/crt/libgcc/sysroot 在 files/gcc/<版本>/），每个命令都必须带下面这 5 个路径参数，别删。",
  "#   默认目标 API 29（-mandroid-version-min=29，与 App minSdk 29 一致）；用户显式 -mandroid-version-min=N 时不重复加，",
  "#   更高 API 由用户自己承担最低运行 API 要求。Makefile 里用 CC=gcc：函数传不进 make 的 shell，用 $(ZCODE_GCC_FLAGS)。",
  "# zc-run：跑 C++ 产物时把安装库目录加进 LD_LIBRARY_PATH（libestdc++.so、libegcc.so 在那里），再交给启动器。",
  "zc_gcc_files() {",
  '  if [ -n "$ZCODE_P26_APP_DIR" ]; then printf "%s\\n" "$ZCODE_P26_APP_DIR/files"; else printf "%s\\n" "${HOME%/*}"; fi',
  "}",
  "zc_gcc_root() {",
  '  local files root',
  '  files="$(zc_gcc_files)"',
  '  root="$files/gcc/current"',
  '  if [ -d "$root/lib/gcc/aarch64-linux-android/16" ]; then',
  '    printf "%s\\n" "$root"',
  "    return 0",
  "  fi",
  '  if [ -e "$root" ] || [ -L "$root" ]; then',
  '    echo "gcc：files/gcc/current 稳定视图无效（软链目标缺少 lib/gcc/aarch64-linux-android/16），不回落旧 marker" >&2',
  "    return 1",
  "  fi",
  '  if [ -n "$ZCODE_GCC_HOME" ] && [ -d "$ZCODE_GCC_HOME/lib/gcc/aarch64-linux-android/16" ]; then',
  '    printf "%s\\n" "$ZCODE_GCC_HOME"',
  "    return 0",
  "  fi",
  '  if [ -n "$ZCODE_GCC_ROOT" ] && [ -d "$ZCODE_GCC_ROOT/lib/gcc/aarch64-linux-android/16" ]; then',
  '    printf "%s\\n" "$ZCODE_GCC_ROOT"',
  "    return 0",
  "  fi",
  '  root="$(cat "$files/run/gcc-home" 2>/dev/null)" || root=""',
  '  if [ -z "$root" ]; then',
  '    root="$(ls -dt "$files/gcc"/*/ 2>/dev/null | head -n 1)" || root=""',
  '    root="${root%/}"',
  "  fi",
  '  if [ -z "$root" ] || [ ! -d "$root/lib/gcc/aarch64-linux-android/16" ]; then',
  '    echo "gcc：没有找到 GCC 工具链（这个安装包里没带，或者数据还没解出来；见 c-go-projects 技能）" >&2',
  "    return 1",
  "  fi",
  '  printf "%s\\n" "$root"',
  "}",
  "zc_gcc_has_version_min() {",
  "  # 用户是否在 argv 或嵌套 @响应文件里显式给了 -mandroid-version-min=；有则函数不再补默认 29。",
  "  # 无 @rsp 走纯 shell 快路径（不依赖 node）；有 @rsp 交给同源 gcc-rsp-scan.cjs（递归深度/引号/反斜杠/64MiB 预算同 C wrapper）。",
  "  # 循环、缺失/不可读文件、超预算、超深度未展开 @、node 或解析脚本不可用一律失败关闭返回 0（不补 29），保证展开后至多一个值。",
  "  local arg files script rc=0 has_rsp=0",
  '  for arg in "$@"; do',
  '    case "$arg" in',
  "      -mandroid-version-min=*) return 0 ;;",
  "      @?*) has_rsp=1 ;;",
  "    esac",
  "  done",
  '  [ "$has_rsp" -eq 1 ] || return 1',
  '  script="$HOME/.zcode/gcc-rsp-scan.cjs"',
  '  if [ ! -f "$script" ] || [ ! -r "$script" ]; then return 0; fi',
  '  files="$(zc_gcc_files)"',
  '  if [ -x "$files/bin/node" ]; then',
  '    "$files/bin/node" "$script" -- "$@" >/dev/null 2>&1 || rc=$?',
  '  elif command -v node >/dev/null 2>&1; then',
  '    command node "$script" -- "$@" >/dev/null 2>&1 || rc=$?',
  "  else",
  "    return 0",
  "  fi",
  '  case "$rc" in',
  "    20) return 1 ;;",
  "    *) return 0 ;;",
  "  esac",
  "}",
  "gcc() {",
  '  local files root',
  '  local -a api_args=()',
  '  files="$(zc_gcc_files)"',
  '  if [ ! -x "$files/bin/gcc" ]; then',
  '    echo "gcc：这个安装包里没带 GCC（files/bin/gcc 不存在）" >&2',
  "    return 127",
  "  fi",
  '  root="$(zc_gcc_root)" || return 1',
  '  if ! zc_gcc_has_version_min "$@"; then api_args=(-mandroid-version-min=29); fi',
  "  # 用户参数原样接在默认参数之后。",
  '  command "$files/bin/gcc" \\',
  '    -B"$files/bin/" \\',
  '    -B"$root/lib/gcc/aarch64-linux-android/16/" \\',
  '    --sysroot="$root/sysroot" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16/aarch64-linux-android" \\',
  '    "${api_args[@]}" \\',
  '    "$@"',
  "}",
  "g++() {",
  '  local files root',
  '  local -a api_args=()',
  '  files="$(zc_gcc_files)"',
  '  if [ ! -x "$files/bin/g++" ]; then',
  '    echo "g++：这个安装包里没带 GCC（files/bin/g++ 不存在）" >&2',
  "    return 127",
  "  fi",
  '  root="$(zc_gcc_root)" || return 1',
  '  if ! zc_gcc_has_version_min "$@"; then api_args=(-mandroid-version-min=29); fi',
  '  command "$files/bin/g++" \\',
  '    -B"$files/bin/" \\',
  '    -B"$root/lib/gcc/aarch64-linux-android/16/" \\',
  '    --sysroot="$root/sysroot" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16/aarch64-linux-android" \\',
  '    "${api_args[@]}" \\',
  '    "$@"',
  "}",
  "zc-run() {",
  "  # 用法和原来一样：zc-run <编出来的程序> [参数…]",
  '  if [ -n "$ZCODE_NATIVE_DIR" ] && [ -d "$ZCODE_NATIVE_DIR" ]; then',
  '    LD_LIBRARY_PATH="$ZCODE_NATIVE_DIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" command zc-run "$@"',
  "  else",
  '    command zc-run "$@"',
  "  fi",
  "}",
  "# 给 Makefile 用：同样的 5 个路径参数 + 默认 -mandroid-version-min=29。CFLAGS += $(ZCODE_GCC_FLAGS)；LDFLAGS += $(ZCODE_GCC_FLAGS)。",
  "# 若 Makefile 还要显式指定 -mandroid-version-min=N，请放在 $(ZCODE_GCC_FLAGS) 之后，避免两个值并存。",
  "ZCODE_GCC_FLAGS=''",
  'if zc_gcc_root >/dev/null 2>&1; then',
  '  ZCODE_GCC_FLAGS="-B$(zc_gcc_files)/bin/ -B$(zc_gcc_root)/lib/gcc/aarch64-linux-android/16/ --sysroot=$(zc_gcc_root)/sysroot -isystem $(zc_gcc_root)/aarch64-linux-android/include/c++/16 -isystem $(zc_gcc_root)/aarch64-linux-android/include/c++/16/aarch64-linux-android -mandroid-version-min=29"',
  "fi",
  "export ZCODE_GCC_FLAGS",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "gcc-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const rspScanner = join(dir, RSP_SCANNER_FILENAME);
  if (!existsSync(rspScanner) || readFileSync(rspScanner, "utf8") !== RSP_SCANNER_SOURCE) writeFileSync(rspScanner, RSP_SCANNER_SOURCE);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 GCC 编 C / C++、跑 C++ 产物；删掉这一段就没有 gcc / g++ / zc-run）",
    ['if [ -f "$HOME/.zcode/gcc-tools.sh" ]; then . "$HOME/.zcode/gcc-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, rspScanner, bashrc, bashrcChanged: next !== existing };
}

/** 与 zc_gcc_files 同式：ZCODE_P26_APP_DIR 在时取 <app>/files，否则取 HOME 的父目录。 */
export function gccFilesRoot({ home, env = process.env } = {}) {
  return env.ZCODE_P26_APP_DIR ? join(env.ZCODE_P26_APP_DIR, "files") : dirname(home);
}

/** 与 gcc-tools.sh 顶层同式的 ZCODE_GCC_FLAGS；复用 builtinGccFlags 的 current / 旧 marker 规则，算不出来就不写。 */
export function gccToolEnv({ home, env = process.env } = {}) {
  const flags = builtinGccFlagsForFiles(gccFilesRoot({ home, env }), env);
  return flags ? { ZCODE_GCC_FLAGS: flags } : {};
}

/**
 * 引擎启动时调用一次。函数照写：安装包里没带 GCC 时，执行 gcc / g++ 会给出「没带 / 没解出来」的提示，
 * 不要让它悄悄退回 TinyCC（gcc 这个名字在 1.5.8 是 TinyCC 的别名）。
 * 失败只记日志：装不了这几个函数不该影响 ZCode 本身启动。返回各步的结果（给验证脚本用）。
 * env 在写文件之前算出，函数文件写失败也照样返回（模型 shell 的变量靠它进 process.env）。
 */
export function prepareGccTools({ home, log = () => {}, env = process.env }) {
  const result = {
    functions: null,
    shipped: Boolean(env.ZCODE_NATIVE_DIR && existsSync(join(env.ZCODE_NATIVE_DIR, "libzcgcc.so"))),
    env: gccToolEnv({ home, env }),
  };
  try {
    result.functions = installShellFunctions(home);
    log(
      `gcc tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc` +
        (result.shipped ? "" : " (this build has no GCC: gcc / g++ will say so)"),
    );
  } catch (error) {
    log(`gcc tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
