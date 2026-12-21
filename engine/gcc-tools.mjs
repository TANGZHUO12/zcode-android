// GCC 16.2.0 的启动准备（1.6.0）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 zc_gcc_files / zc_gcc_root / gcc / g++ / zc-run 写进 ~/.zcode/gcc-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 为什么是 shell 函数而不是 PATH 里的命令：编译要带 5 个路径参数，而路径里有版本号（files/gcc/<sha 前 16 位>）。
// 函数在这里现算，用户（模型）直接写 `gcc -O2 hello.c`、`g++ -std=c++17 main.cpp` 就行。和 pnpm（npm-tools.mjs）、
// Go（go-tools.mjs）是同一个理由：上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数。
// 数据根统一优先读 files/gcc/current（和 CMake 的 zc-gcc/zc-g++ 包装器一致）；旧安装没有 current 时才
// 回退到 files/run/gcc-home / 最新版本目录。
//
// 那 5 个参数是探针在真机上验过的（gcc-probe/REPORT.md §7.2；§3.3 是只给两个 -B / --sysroot 时头文件全丢的现场）：
//   -B<files>/bin/                                 cc1、cc1plus、collect2、as、ld 都在这里（指向安装库目录的符号链接）
//   -B<root>/lib/gcc/aarch64-linux-android/16/    crt*.o、libgcc.a，以及这一层里的 include（stddef.h）
//   --sysroot=<root>/sysroot                       bionic 头、libc/libm/libdl、libestdc++/libegcc
//   -isystem <root>/aarch64-linux-android/include/c++/16                         libstdc++ 头
//   -isystem <root>/aarch64-linux-android/include/c++/16/aarch64-linux-android   bits/c++config.h 那一层
// GCC 驱动用 realpath(argv[0]) 推前缀，推到安装库目录（不是 files/），所以这 5 个参数不能省。
//
// Makefile 里用 CC=gcc 的话，函数传不进 make 起的 /system/bin/sh。所以这里还把同样 5 个参数导出成
// ZCODE_GCC_FLAGS，Makefile 里写 `CFLAGS += $(ZCODE_GCC_FLAGS)`、`LDFLAGS += $(ZCODE_GCC_FLAGS)`（技能里有例子）。
//
// zc-run 覆盖：C++ 产物动态链接 libestdc++.so / libegcc.so 时，把安装库目录加进 LD_LIBRARY_PATH 再交给启动器。
// 推荐写 -static-libstdc++（不需要它们）；这里是给「坚持动态链接」的产物留一条路（真机上还没验，技能里写明了）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";
import { builtinGccFlagsForFiles } from "./cli/builtin-tools.mjs";

const BASHRC_MARKER = "# zcode-android-gcc-tools";

/** 写进 ~/.zcode/gcc-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 GCC 16 编 C / C++。不要手改。",
  "#",
  "# gcc / g++：GNU GCC 16.2.0（C17、C++17）。编译器和它的数据不在一个地方（程序在安装库目录，",
  "#   头文件/crt/libgcc/sysroot 在 files/gcc/<版本>/），每个命令都必须带下面这 5 个参数，别删。",
  "#   Makefile 里用 CC=gcc：函数传不进 make 的 shell，用导出的 $(ZCODE_GCC_FLAGS)（见技能）。",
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
  "gcc() {",
  '  local files root',
  '  files="$(zc_gcc_files)"',
  '  if [ ! -x "$files/bin/gcc" ]; then',
  '    echo "gcc：这个安装包里没带 GCC（files/bin/gcc 不存在）" >&2',
  "    return 127",
  "  fi",
  '  root="$(zc_gcc_root)" || return 1',
  "  # 用户参数原样接在后面。",
  '  command "$files/bin/gcc" \\',
  '    -B"$files/bin/" \\',
  '    -B"$root/lib/gcc/aarch64-linux-android/16/" \\',
  '    --sysroot="$root/sysroot" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16/aarch64-linux-android" \\',
  '    "$@"',
  "}",
  "g++() {",
  '  local files root',
  '  files="$(zc_gcc_files)"',
  '  if [ ! -x "$files/bin/g++" ]; then',
  '    echo "g++：这个安装包里没带 GCC（files/bin/g++ 不存在）" >&2',
  "    return 127",
  "  fi",
  '  root="$(zc_gcc_root)" || return 1',
  '  command "$files/bin/g++" \\',
  '    -B"$files/bin/" \\',
  '    -B"$root/lib/gcc/aarch64-linux-android/16/" \\',
  '    --sysroot="$root/sysroot" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16" \\',
  '    -isystem "$root/aarch64-linux-android/include/c++/16/aarch64-linux-android" \\',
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
  "# 给 Makefile 用：同样的 5 个参数。CFLAGS += $(ZCODE_GCC_FLAGS)；LDFLAGS += $(ZCODE_GCC_FLAGS)。",
  "ZCODE_GCC_FLAGS=''",
  'if zc_gcc_root >/dev/null 2>&1; then',
  '  ZCODE_GCC_FLAGS="-B$(zc_gcc_files)/bin/ -B$(zc_gcc_root)/lib/gcc/aarch64-linux-android/16/ --sysroot=$(zc_gcc_root)/sysroot -isystem $(zc_gcc_root)/aarch64-linux-android/include/c++/16 -isystem $(zc_gcc_root)/aarch64-linux-android/include/c++/16/aarch64-linux-android"',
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
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 GCC 编 C / C++、跑 C++ 产物；删掉这一段就没有 gcc / g++ / zc-run）",
    ['if [ -f "$HOME/.zcode/gcc-tools.sh" ]; then . "$HOME/.zcode/gcc-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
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
