// CMake 4.5 / CTest / Ninja 的启动准备（1.7.6）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 zc_cmake_files / zc_cmake_jobs / zc_cmake_explicit_jobs 和 cmake / ctest / ninja 写进
// ~/.zcode/cmake-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 为什么是 shell 函数：cmake/ninja/ctest 是真实程序（files/bin 下的稳定链接，见 EngineInstaller），但模型命令需要
// 默认体验（生成器、受保护工具链、稳定 ninja、并行预算）。函数在模型 shell 里补齐这些参数；
// 子进程（CMake 自己、Ninja 起的编译器/自定义命令）只认文件和环境变量，所以工具链文件和 CMake 缓存里也固定写稳定路径。
//
// 约定：
//  - 工具本体是受保护的 App 资产：files/bin/{cmake,ctest,ninja}、files/share/cmake-4.5、files/share/zcode-cmake。
//  - 编译器是稳定入口 files/bin/zc-gcc / zc-g++（libzcwrap.so）；CMake 只缓存稳定路径，覆盖升级后旧构建目录仍可用。
//  - 并行只读 files/bin/zcode-build-env（45% 后台 PSS 预算，直接输出 0/1/2），不读 ZCODE_BUILD_JOBS 等模型可改的环境变量；
//    输出 0（连 1 路都不够）安全失败（exit 2）；读不到 /proc 或 helper 失败按保守 1 路。
//    用户显式 -j 优先，但非法或超过预算直接拒绝（exit 2）；files/bin/ninja 入口是原生 wrapper，行为一致。
//  - 项目依赖（FetchContent / CPM）由受保护的 zcode-toolchain.cmake 调用 files/bin/zcode-project-env 准备/校验，
//    固定在 <files>/home/.zcode/projects/<sha256(ZCODE_PROJECT_DIR 或真实 PWD) 前 16 位>/cmake/{fetchcontent,cpm}，
//    并写 project 标记；两个项目隔离，在「设置 → 项目管理」里一起清理。shell 函数保留上游传入的 ZCODE_PROJECT_DIR，
//    不自己算第二套缓存路径。
//  - --version / --help / -E / -P / --install 等不注入工具链/并行；只有配置调用才补生成器、工具链、稳定 ninja。
//  - 脚本里没有 shell 函数：用本文件导出的稳定 ZCODE_* 变量（ZCODE_CMAKE / ZCODE_CTEST / ZCODE_NINJA /
//    ZCODE_CMAKE_TOOLCHAIN / ZCODE_CMAKE_MAKE_PROGRAM / ZCODE_ZC_GCC / ZCODE_ZC_GXX / ZCODE_BUILD_ENV /
//    ZCODE_PROJECT_ENV / ZCODE_CMAKE_SHARE），或显式传
//    -DCMAKE_TOOLCHAIN_FILE="$ZCODE_CMAKE_TOOLCHAIN" -DCMAKE_MAKE_PROGRAM="$ZCODE_CMAKE_MAKE_PROGRAM"。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-cmake-tools";

/** 写进 ~/.zcode/cmake-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 CMake / CTest / Ninja 构建 C / C++ 项目。不要手改。",
  "#",
  "# cmake：配置时默认 -G Ninja、受保护工具链（files/share/zcode-cmake/zcode-toolchain.cmake）、稳定 ninja",
  "#   （files/bin/ninja）；项目依赖缓存由工具链调 files/bin/zcode-project-env 校验/准备。",
  "#   用户显式参数优先；工具链/稳定 ninja 不允许换成别的。--version / -E / -P / --install 等原样透传。",
  "# cmake --build / ninja / ctest：并行数来自 files/bin/zcode-build-env（45% 后台 PSS 预算，输出 0/1/2）；",
  "#   0 = 连 1 路预算都不够，直接安全失败（exit 2）；读不到 /proc 或 helper 失败按保守 1 路。",
  "#   显式 -j/--parallel 优先，超过预算/非法值拒绝（exit 2）；环境变量不能抬高上限。",
  "# 脚本里没有这些函数：用导出的稳定变量 ZCODE_CMAKE / ZCODE_CTEST / ZCODE_NINJA / ZCODE_CMAKE_TOOLCHAIN /",
  "#   ZCODE_CMAKE_MAKE_PROGRAM / ZCODE_ZC_GCC / ZCODE_ZC_GXX / ZCODE_BUILD_ENV / ZCODE_PROJECT_ENV / ZCODE_CMAKE_SHARE。",
  "zc_cmake_files() {",
  '  if [ -n "$ZCODE_P26_APP_DIR" ]; then printf "%s\\n" "$ZCODE_P26_APP_DIR/files"; else printf "%s\\n" "${HOME%/*}"; fi',
  "}",
  "zc_cmake_jobs() {",
  "  # 并行预算：只看 files/bin/zcode-build-env（45% PSS 预算，直接输出 0/1/2）；0 = 安全失败，读不到按 1 路。",
  "  # 不读 ZCODE_BUILD_JOBS / CMAKE_BUILD_PARALLEL_LEVEL 等环境变量；缺失/失败/输出异常一律保守 1。",
  '  local files helper out rc=0 jobs=""',
  '  files="$(zc_cmake_files)"',
  '  local PREFIX="$files/share/zcode-cmake/android-prefix"',
  "  export PREFIX",
  '  helper="$files/bin/zcode-build-env"',
  '  if [ ! -x "$helper" ]; then',
  '    echo "cmake：找不到并行预算入口 files/bin/zcode-build-env，按保守 1 路并行" >&2',
  '    printf "1\\n"',
  "    return 0",
  "  fi",
  '  out="$("$helper" 2>/dev/null)" || rc=$?',
  '  if [ "$rc" -ne 0 ]; then',
  '    echo "cmake：zcode-build-env 失败（退出码 $rc），按保守 1 路并行" >&2',
  '    printf "1\\n"',
  "    return 0",
  "  fi",
  '  jobs="$(printf \'%s\' "$out" | tr -d \' \\t\\r\\n\')"',
  '  case "$jobs" in',
  '    1|2) printf \'%s\\n\' "$jobs" ;;',
  '    0) echo "zcode-build-env：内存预算连 1 路都不够，拒绝开始构建" >&2; return 2 ;;',
  '    *) echo "cmake：zcode-build-env 输出无法识别，按保守 1 路并行" >&2; printf "1\\n" ;;',
  "  esac",
  "}",
  "zc_cmake_explicit_jobs() {",
  "  # 从参数里找出所有显式并行值（-j N / -jN / --jobs N / --jobs=N / --parallel N / --parallel=N）。",
  "  # 每个值单独一行输出；缺值、非数字、<1 都拒绝（exit 2），避免无界并行。",
  "  # 组合短选项簇里夹带 j（如 -nj0 / -vj2）也拒绝，避免 getopt 把它拆成 -j 0/2 绕过预算。",
  "  local n",
  '  while [ "$#" -gt 0 ]; do',
  '    case "$1" in',
  '      -j|--jobs|--parallel)',
  '        if [ "$#" -lt 2 ]; then echo "cmake：$1 缺少数值参数（拒绝无界并行）" >&2; return 2; fi',
  '        n="$2"; shift 2 ;;',
  '      -j=*)',
  '        echo "cmake：-j= 写法不受 Ninja 支持，请写 -j 2 或 -j2" >&2; return 2 ;;',
  '      --jobs=*|--parallel=*)',
  '        n="${1#*=}"; shift ;;',
  '      -j*)',
  '        n="${1#-j}"; shift ;;',
  '      -[^-]*)',
  "        # 组合短选项簇：按 getopt 规则扫描，带参数的短选项会吃掉剩余字符；只检查夹带的 j。",
  '        local cluster="${1#-}" idx=0 ch',
  '        while [ "$idx" -lt "${#cluster}" ]; do',
  '          ch="${cluster:$idx:1}"',
  '          case "$ch" in',
  '            j) echo "cmake：组合短选项簇 $1 里含 j，请拆成独立的 -j N（例如 -n -j 1）" >&2; return 2 ;;',
  '            d|f|k|l|t|w|C|D|S|B|G|T|A|U|P|E) break ;;',
  "          esac",
  '          idx=$((idx + 1))',
  "        done",
  '        shift; continue ;;',
  '      *)',
  '        shift; continue ;;',
  "    esac",
  '    # 预算只有 1/2：不要用 Bash 整数比较承载无界数字，避免溢出后 fail-open。',
  '    case "$n" in',
  '      1|2) printf \'%s\\n\' "$n" ;;',
  '      ""|*[!0-9]*) echo "cmake：并行参数必须是正整数：$n" >&2; return 2 ;;',
  '      *) echo "cmake：并行参数只允许 1 或 2：$n" >&2; return 2 ;;',
  "    esac",
  "  done",
  "}",
  "cmake() {",
  '  local files bin mode arg i n has_g=0 g_value="" has_tc=0 has_mp=0',
  '  local toolchain ninja_bin explicit allowed jobs value var val',
  '  local -a args=("$@")',
  '  files="$(zc_cmake_files)"',
  '  # CMake 的 Android 宿主检测需要 PREFIX/include/android/api-level.h；只在本调用链提供受保护的 API 29 资源。',
  '  local PREFIX="$files/share/zcode-cmake/android-prefix"',
  "  export PREFIX",
  '  bin="$files/bin/cmake"',
  '  if [ ! -x "$bin" ]; then echo "cmake：这个安装包里没带（files/bin/cmake 不存在）" >&2; return 127; fi',
  '  if [ "$#" -eq 0 ]; then command "$bin"; return $?; fi',
  '  mode="$1"',
  '  case "$mode" in',
  '    --version|-version|--help|-h|--help-*|--system-information|--find-package|-E|-P|--install|--open|--package|--workflow)',
  '      command "$bin" "$@"',
  "      return $?",
  "      ;;",
  "  esac",
  '  toolchain="$files/share/zcode-cmake/zcode-toolchain.cmake"',
  '  ninja_bin="$files/bin/ninja"',
  "  # --build：只处理并行预算；不注入工具链。",
  '  if [ "$mode" = "--build" ]; then',
  '    explicit="$(zc_cmake_explicit_jobs "$@")" || return $?',
  '    allowed="$(zc_cmake_jobs)" || return $?',
  '    jobs="$allowed"',
  '    if [ -n "$explicit" ]; then',
  '      while IFS= read -r value; do',
  '        if [ "$value" -gt "$allowed" ]; then',
  '          echo "cmake：拒绝开始构建：显式并行 $value 超过当前预算 $allowed（zcode-build-env 给出，最多 2）" >&2',
  "          return 2",
  "        fi",
  '        jobs="$value"',
  "      done <<EOF",
  "$explicit",
  "EOF",
  '      ZCODE_BUILD_JOBS="$jobs" CMAKE_BUILD_PARALLEL_LEVEL="$jobs" command "$bin" "$@"',
  "      return $?",
  "    fi",
  '    local -a cmd=("$bin" "$mode")',
  '    local placed=0',
  '    i=1',
  '    n=${#args[@]}',
  '    while [ "$i" -lt "$n" ]; do',
  '      arg="${args[$i]}"',
  '      if [ "$arg" = "--" ] && [ "$placed" -eq 0 ]; then',
  '        cmd+=(-j "$jobs")',
  "        placed=1",
  "      fi",
  '      cmd+=("$arg")',
  '      i=$((i + 1))',
  "    done",
  '    if [ "$placed" -eq 0 ]; then cmd+=(-j "$jobs"); fi',
  '    ZCODE_BUILD_JOBS="$jobs" CMAKE_BUILD_PARALLEL_LEVEL="$jobs" command "${cmd[@]}"',
  "    return $?",
  "  fi",
  "  # 其余非 --build 的调用按配置处理：先检查用户显式参数。",
  '  i=0',
  '  n=${#args[@]}',
  "  while [ \"$i\" -lt \"$n\" ]; do",
  '    arg="${args[$i]}"',
  '    case "$arg" in',
  '      -G)',
  '        if [ $((i + 1)) -lt "$n" ]; then g_value="${args[$((i + 1))]}"; has_g=1; i=$((i + 2)); continue; fi',
  '        echo "cmake：-G 缺少数值（生成器）" >&2; return 2 ;;',
  '      -G*) g_value="${arg#-G}"; has_g=1 ;;',
  '      --toolchain)',
  '        if [ $((i + 1)) -ge "$n" ]; then echo "cmake：--toolchain 缺少数值" >&2; return 2; fi',
  '        value="${args[$((i + 1))]}"',
  '        if [ "$value" != "$toolchain" ]; then echo "cmake：只允许受保护的 ZCode 工具链：$toolchain" >&2; return 2; fi',
  '        has_tc=1; i=$((i + 2)); continue ;;',
  '      --toolchain=*)',
  '        value="${arg#--toolchain=}"',
  '        if [ "$value" != "$toolchain" ]; then echo "cmake：只允许受保护的 ZCode 工具链：$toolchain" >&2; return 2; fi',
  '        has_tc=1 ;;',
  '      -D)',
  '        if [ $((i + 1)) -ge "$n" ]; then echo "cmake：-D 缺少数值" >&2; return 2; fi',
  '        value="${args[$((i + 1))]}"',
  '        var="${value%%[=:]*}"',
  '        if [ "${value#*=}" = "$value" ]; then val=""; else val="${value#*=}"; fi',
  '        case "$var" in',
  '          CMAKE_TOOLCHAIN_FILE)',
  '            if [ "$val" != "$toolchain" ]; then echo "cmake：只允许受保护的 ZCode 工具链：$toolchain" >&2; return 2; fi',
  '            has_tc=1 ;;',
  '          CMAKE_MAKE_PROGRAM)',
  '            if [ "$val" != "$ninja_bin" ]; then echo "cmake：只允许稳定的 Ninja 入口：$ninja_bin" >&2; return 2; fi',
  '            has_mp=1 ;;',
  "        esac",
  '        i=$((i + 2)); continue ;;',
  '      -D*)',
  '        value="${arg#-D}"',
  '        var="${value%%[=:]*}"',
  '        if [ "${value#*=}" = "$value" ]; then val=""; else val="${value#*=}"; fi',
  '        case "$var" in',
  '          CMAKE_TOOLCHAIN_FILE)',
  '            if [ "$val" != "$toolchain" ]; then echo "cmake：只允许受保护的 ZCode 工具链：$toolchain" >&2; return 2; fi',
  '            has_tc=1 ;;',
  '          CMAKE_MAKE_PROGRAM)',
  '            if [ "$val" != "$ninja_bin" ]; then echo "cmake：只允许稳定的 Ninja 入口：$ninja_bin" >&2; return 2; fi',
  '            has_mp=1 ;;',
  "        esac",
  "        ;;",
  "    esac",
  '    i=$((i + 1))',
  "  done",
  '  if [ "$has_g" -eq 1 ] && [ "$g_value" != "Ninja" ]; then',
  '    echo "cmake：首版只支持 Ninja 生成器（收到 -G $g_value）" >&2',
  "    return 2",
  "  fi",
  '  if [ ! -r "$toolchain" ]; then echo "cmake：缺少受保护的工具链文件：$toolchain" >&2; return 127; fi',
  '  if [ ! -x "$ninja_bin" ]; then echo "cmake：这个安装包里没带 Ninja（files/bin/ninja 不存在）" >&2; return 127; fi',
  '  local -a injected=()',
  '  if [ "$has_g" -eq 0 ]; then injected+=(-G Ninja); fi',
  '  if [ "$has_tc" -eq 0 ]; then injected+=("-DCMAKE_TOOLCHAIN_FILE=$toolchain"); fi',
  '  if [ "$has_mp" -eq 0 ]; then injected+=("-DCMAKE_MAKE_PROGRAM=$ninja_bin"); fi',
  '  command "$bin" "${injected[@]}" "$@"',
  "}",
  "ctest() {",
  '  local files bin explicit allowed jobs n value',
  '  files="$(zc_cmake_files)"',
  '  local PREFIX="$files/share/zcode-cmake/android-prefix"',
  "  export PREFIX",
  '  bin="$files/bin/ctest"',
  '  if [ ! -x "$bin" ]; then echo "ctest：这个安装包里没带（files/bin/ctest 不存在）" >&2; return 127; fi',
  '  if [ "$#" -gt 0 ]; then',
  '    case "$1" in',
  '      --version|-version|/V|--help|-h) command "$bin" "$@"; return $? ;;',
  "    esac",
  "  fi",
  '  explicit="$(zc_cmake_explicit_jobs "$@")" || return $?',
  '  allowed="$(zc_cmake_jobs)" || return $?',
  '  jobs="$allowed"',
  '  if [ -n "$explicit" ]; then',
  '    while IFS= read -r value; do',
  '      if [ "$value" -gt "$allowed" ]; then',
  '        echo "ctest：拒绝开始测试：显式并行 $value 超过当前预算 $allowed（zcode-build-env 给出，最多 2）" >&2',
  "        return 2",
  "      fi",
  '      jobs="$value"',
  "    done <<EOF",
  "$explicit",
  "EOF",
  '    ZCODE_BUILD_JOBS="$jobs" CMAKE_BUILD_PARALLEL_LEVEL="$jobs" CTEST_PARALLEL_LEVEL="$jobs" command "$bin" "$@"',
  "    return $?",
  "  fi",
  '  ZCODE_BUILD_JOBS="$allowed" CMAKE_BUILD_PARALLEL_LEVEL="$allowed" CTEST_PARALLEL_LEVEL="$allowed" command "$bin" -j "$allowed" "$@"',
  "}",
  "ninja() {",
  '  local files bin explicit allowed jobs n value',
  '  files="$(zc_cmake_files)"',
  '  local PREFIX="$files/share/zcode-cmake/android-prefix"',
  "  export PREFIX",
  '  bin="$files/bin/ninja"',
  '  if [ ! -x "$bin" ]; then echo "ninja：这个安装包里没带（files/bin/ninja 不存在）" >&2; return 127; fi',
  '  if [ "$#" -gt 0 ]; then',
  '    case "$1" in',
  '      --version|--help|-h) command "$bin" "$@"; return $? ;;',
  "    esac",
  "  fi",
  '  explicit="$(zc_cmake_explicit_jobs "$@")" || return $?',
  '  allowed="$(zc_cmake_jobs)" || return $?',
  '  jobs="$allowed"',
  '  if [ -n "$explicit" ]; then',
  '    while IFS= read -r value; do',
  '      if [ "$value" -gt "$allowed" ]; then',
  '        echo "ninja：拒绝开始构建：显式并行 $value 超过当前预算 $allowed（zcode-build-env 给出，最多 2）" >&2',
  "        return 2",
  "      fi",
  '      jobs="$value"',
  "    done <<EOF",
  "$explicit",
  "EOF",
  '    ZCODE_BUILD_JOBS="$jobs" CMAKE_BUILD_PARALLEL_LEVEL="$jobs" command "$bin" "$@"',
  "    return $?",
  "  fi",
  '  ZCODE_BUILD_JOBS="$allowed" CMAKE_BUILD_PARALLEL_LEVEL="$allowed" command "$bin" -j "$allowed" "$@"',
  "}",
  "# 独立脚本入口用的稳定变量（函数只在模型 shell 里有）。",
  'ZCODE_CMAKE="$(zc_cmake_files)/bin/cmake"',
  'ZCODE_CTEST="$(zc_cmake_files)/bin/ctest"',
  'ZCODE_NINJA="$(zc_cmake_files)/bin/ninja"',
  'ZCODE_CMAKE_TOOLCHAIN="$(zc_cmake_files)/share/zcode-cmake/zcode-toolchain.cmake"',
  'ZCODE_CMAKE_MAKE_PROGRAM="$(zc_cmake_files)/bin/ninja"',
  'ZCODE_ZC_GCC="$(zc_cmake_files)/bin/zc-gcc"',
  'ZCODE_ZC_GXX="$(zc_cmake_files)/bin/zc-g++"',
  'ZCODE_BUILD_ENV="$(zc_cmake_files)/bin/zcode-build-env"',
  'ZCODE_PROJECT_ENV="$(zc_cmake_files)/bin/zcode-project-env"',
  'ZCODE_CMAKE_SHARE="$(zc_cmake_files)/share/cmake-4.5"',
  'ZCODE_CMAKE_PREFIX="$(zc_cmake_files)/share/zcode-cmake/android-prefix"',
  "# CMakeDetermineSystem 在加载工具链之前用 $ENV{PREFIX}/include/android/api-level.h 判断 Android 宿主 API；",
  "# 顶层同时导出对应的 PREFIX，独立脚本（不经过 cmake() 函数）也能完成首次配置。",
  'PREFIX="$ZCODE_CMAKE_PREFIX"',
  "export ZCODE_CMAKE ZCODE_CTEST ZCODE_NINJA ZCODE_CMAKE_TOOLCHAIN ZCODE_CMAKE_MAKE_PROGRAM ZCODE_ZC_GCC ZCODE_ZC_GXX ZCODE_BUILD_ENV ZCODE_PROJECT_ENV ZCODE_CMAKE_SHARE ZCODE_CMAKE_PREFIX PREFIX",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "cmake-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 cmake / ctest / ninja；删掉这一段就没有这些函数）",
    ['if [ -f "$HOME/.zcode/cmake-tools.sh" ]; then . "$HOME/.zcode/cmake-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/** 与 zc_cmake_files 同式：ZCODE_P26_APP_DIR 在时取 <app>/files，否则取 HOME 的父目录。 */
export function cmakeFilesRoot({ home, env = process.env } = {}) {
  return env.ZCODE_P26_APP_DIR ? join(env.ZCODE_P26_APP_DIR, "files") : dirname(home);
}

/** 与 cmake-tools.sh 顶层 export 同一组稳定变量；引擎启动时合并进 process.env，供模型命令和子进程继承。 */
export function cmakeToolEnv({ home, env = process.env } = {}) {
  const files = cmakeFilesRoot({ home, env });
  const prefix = join(files, "share", "zcode-cmake", "android-prefix");
  return {
    ZCODE_CMAKE: join(files, "bin", "cmake"),
    ZCODE_CTEST: join(files, "bin", "ctest"),
    ZCODE_NINJA: join(files, "bin", "ninja"),
    ZCODE_CMAKE_TOOLCHAIN: join(files, "share", "zcode-cmake", "zcode-toolchain.cmake"),
    ZCODE_CMAKE_MAKE_PROGRAM: join(files, "bin", "ninja"),
    ZCODE_ZC_GCC: join(files, "bin", "zc-gcc"),
    ZCODE_ZC_GXX: join(files, "bin", "zc-g++"),
    ZCODE_BUILD_ENV: join(files, "bin", "zcode-build-env"),
    ZCODE_PROJECT_ENV: join(files, "bin", "zcode-project-env"),
    ZCODE_CMAKE_SHARE: join(files, "share", "cmake-4.5"),
    ZCODE_CMAKE_PREFIX: prefix,
    PREFIX: prefix,
  };
}

/**
 * 引擎启动时调用一次。函数照写：安装包里没带 CMake 时，执行 cmake / ctest / ninja 会明说没带
 * （不回落宿主工具）。失败只记日志：装不了这几个函数不该影响 ZCode 本身启动。返回各步的结果（给验证脚本用）。
 * env 在写文件之前算出，函数文件写失败也照样返回（模型 shell 的变量靠它进 process.env）。
 */
export function prepareCmakeTools({ home, log = () => {}, env = process.env }) {
  const result = {
    functions: null,
    shipped: Boolean(env.ZCODE_NATIVE_DIR && existsSync(join(env.ZCODE_NATIVE_DIR, "libzccmake.so"))),
    env: cmakeToolEnv({ home, env }),
  };
  try {
    result.functions = installShellFunctions(home);
    log(
      `cmake tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc` +
        (result.shipped ? "" : " (this build has no CMake: cmake / ctest / ninja will say so)"),
    );
  } catch (error) {
    log(`cmake tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
