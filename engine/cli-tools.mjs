// CLI 工具的 shell 函数（1.6.6）。引擎启动时由 main.mjs 调用：写 ~/.zcode/cli-tools.sh，
// 再在 ~/.bashrc 里放一段带标记的引用（和 pnpm、zc、sqlite3 那几个函数同一个做法）。
//
// 为什么是函数：安卓不让执行 App 数据目录里的程序，glibc 程序还要经安装库目录里的统一入口（libzctool.so）→ 启动器（libzccli.so）+ 对应版本的 glibc 加载器（默认 2.31；PHP / ImageMagick / C# 用 2.41）。
// 函数把入口、工具名和相对入口路径交给统一入口，环境由入口自己凑齐。写进脚本文件时函数就不在了，脚本里要用完整路径（技能里写明）。
//
// 给每个清单里的工具生成一个同名函数（libtv、python、ffmpeg……）；清单里给了多个入口的工具（Rust 的 rustc / cargo、
// 外置 JDK 的 jdk-javac 等）一个入口一个函数。没装的工具函数也在：调用时提示「没装」，并说清装的办法；被停用的
// 提示去「设置 → CLI」打开开关。清单里给了 systemFallback 的工具（curl）：没装或被停用时回落到系统自带的那个。
// 借运行时工具的工具（SQLLine 清单里的 runtime: jdk；OCR / LaTeX 清单里的 runtime: python）程序指向运行时工具的入口（相对路径交给统一入口），「装没装」看自己目录里的标记文件；
// 参数顺序和 cli_run 共用 runtime-launch.mjs 的定义：Java 模式是 JVM 通用参数 → launch.jvm → -cp <类路径> → 主类 → 默认参数 → 用户参数，
// Python 模式（launch.mode: "python"）只补 launch.args 展开 → 入口脚本绝对路径 → 默认参数 → 用户参数（不加 JDK 参数、不拼 -cp）。
// 模型也能用 `zc_cli 名字 参数…`（只认主入口）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";
import { CATALOG, programEntry } from "./cli/state.mjs";
import { JDK_TMP_SUBDIR, jdkLaunchArgs } from "./cli/jdk-launch.mjs";
import { isPythonLaunch, runtimeLaunchPrefix } from "./cli/runtime-launch.mjs";

const MARKER = "# zcode-android-cli-tools";

/**
 * 生成 shell 函数体里要补的 JVM 参数（一串 shell 词，空格相连）。用占位家路径调 jdkLaunchArgs，拿到和 cli_run
 * 同一份清单，再把占位换成函数运行时展开的写法（工具家里的 tmp）；带 $ 的那一项用双引号包住让它在运行时展开，
 * 其余是引擎写死的字面量。[heapGiven] 为 true 时模拟「用户带了堆参数」，得到不补 -Xmx 的那一套。
 */
function shellJvmArgs(heapGiven) {
  const placeholderHome = "__ZC_CLI_JDK_HOME__";
  const tmpdirArg = `-Djava.io.tmpdir=${join(placeholderHome, JDK_TMP_SUBDIR)}`;
  const runtimeTmpdir = `"-Djava.io.tmpdir=${"$"}{ZCODE_P26_APP_DIR}/files/cli-home/${"$"}name/${JDK_TMP_SUBDIR}"`;
  return jdkLaunchArgs(placeholderHome, heapGiven ? ["-Xmx1m"] : [])
    .map((arg) => (arg === tmpdirArg ? runtimeTmpdir : arg))
    .join(" ");
}

/** shell 单引号里的字面量（名字、默认参数值里有单引号也能安全放进去）。 */
function shellSingleQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * 借运行时工具的工具：生成 prepend 里那串启动前置参数。
 *   - Java 模式（SQLLine）：launch.jvm → -cp 类路径 → 主类；
 *   - Python 模式（launch.mode: "python"）：launch.args 展开 → <工具目录>/main 的入口脚本绝对路径（不加 JDK 参数、不拼 -cp）。
 * {tool} / {home} 换成运行时才展开的 ${ZCODE_P26_APP_DIR}/files/cli/<名字> 和 files/cli-home/<名字> 写法，
 * 和 JVM 的 tmpdir 参数同一个办法；生成出来的这一串放在双引号赋值里，所以其他 $ " ` \ 先转义。
 */
function shellLaunchPrepend(entry) {
  const toolMarker = "@ZC_TOOL@";
  const homeMarker = "@ZC_HOME@";
  const args = runtimeLaunchPrefix(entry, { tool: toolMarker, home: homeMarker });
  const toolShell = `${"$"}{ZCODE_P26_APP_DIR}/files/cli/${entry.name}`;
  const homeShell = `${"$"}{ZCODE_P26_APP_DIR}/files/cli-home/${entry.name}`;
  return args
    .map((arg) => String(arg).replace(/[\\"`$]/g, "\\$&").replaceAll(toolMarker, toolShell).replaceAll(homeMarker, homeShell))
    .join(" ");
}

/** 借运行时工具的工具的默认参数：用户参数里没给的才补（--名字=值），先补的在前面（SQLLine 选项先出现的生效）。 */
function shellDefaultsCases() {
  const entries = CATALOG.filter(
    (entry) => entry.runtime && Array.isArray(entry.launch?.defaults) && entry.launch.defaults.length > 0,
  );
  if (!entries.length) return [];
  const lines = [
    "  # 借运行时工具的工具（SQLLine）：默认参数是它自己的选项，写成 --名字=值；用户参数里给过 --名字 或 --名字=… 就不补。",
    "  # 它的选项先出现的生效，所以默认参数补在用户参数前面、只补用户没给的（倒着插才能保持清单里的顺序）。",
    '  case "$name" in',
  ];
  for (const entry of entries) {
    lines.push(`    ${entry.name})`);
    for (const [optName, optValue] of [...entry.launch.defaults].reverse()) {
      lines.push(
        `      __zc_cli_has_opt ${shellSingleQuote(`--${optName}`)} "$@" || set -- ${shellSingleQuote(`--${optName}=${optValue}`)} "$@"`,
      );
    }
    lines.push("      ;;");
  }
  lines.push("  esac");
  return lines;
}

/** 每个清单里的工具：名字、它在 files/cli 下的入口。函数体照这个生成，工具加了删了不用手改。 */
function shellFunctions() {
  const names = CATALOG.map((entry) => entry.name);
  const cases = [];
  const wrappers = [];
  const functionNames = new Set();
  // [key] 是入口的名字（主入口是 executable 的相对路径，程序入口是 programs 的键），case 按它分发——
  // 外置 JDK 的所有入口都是 bin/java 这一个文件，按路径分发就分不清了。函数体末尾统一拼参数：
  // JVM 补参（jvm=1 的工具）→ 前置参数（-m 模块映射 / SQLLine 的 -D -cp 主类 / Python 模式的 args 入口脚本）→ 默认参数 → 用户参数
  // （-m 之后的全部是主类的程序参数，JVM 选项必须排在它前面；Python 模式没有 JVM 补参）。
  const add = (functionName, entry, key, program, prepend) => {
    if (functionNames.has(functionName)) throw new Error(`CLI 的 shell 函数重名了：${functionName}`);
    functionNames.add(functionName);
    // Python 模式不补 JVM 参数（哪怕清单误写了 jvm）；Java / SQLLine 照旧。
    const usesJvm = Boolean(entry.jvm) && !isPythonLaunch(entry);
    // 入口是「工具名:入口名」这一对：模型能直接调这个函数，所以路径必须落在清单给的那几个里。
    if (entry.runtime) {
      const runtimeEntry = CATALOG.find((other) => other.name === entry.runtime);
      const runtimeLabel = runtimeEntry?.displayName || entry.runtime;
      const launchPrepend = shellLaunchPrepend(entry);
      const allPrepend = [launchPrepend, ...prepend].filter(Boolean).join(" ");
      cases.push([
        `    ${entry.name}:${key})`,
        `      marker="$tools/${entry.name}/${entry.executable}"`,
        `      runtime="${entry.runtime}"`,
        `      runtime_label=${shellSingleQuote(runtimeLabel)}`,
        `      program="${program}"`,
        ...(allPrepend ? [`      prepend="${allPrepend}"`] : []),
        ...(usesJvm ? ["      jvm=1"] : []),
        ...(usesJvm && entry.heap ? [`      jvm_heap="${entry.heap}"`] : []),
        "      ;;",
      ].join("\n"));
    } else if (usesJvm || prepend.length > 0) {
      cases.push([
        `    ${entry.name}:${key})`,
        `      program="${program}"`,
        ...(prepend.length ? [`      prepend="${prepend.join(" ")}"`] : []),
        ...(usesJvm ? ["      jvm=1"] : []),
        ...(usesJvm && entry.heap ? [`      jvm_heap="${entry.heap}"`] : []),
        "      ;;",
      ].join("\n"));
    } else {
      cases.push(`    ${entry.name}:${key}) program="${program}"${entry.systemFallback ? `; fallback="${entry.systemFallback}"` : ""} ;;`);
    }
    wrappers.push(`${functionName}() { __zc_cli_program ${entry.name} ${key} "$@"; }`);
  };
  for (const entry of CATALOG) {
    const mainProgram = entry.runtime ? (entry.launch?.program ?? "") : entry.executable;
    if (entry.runtime && !mainProgram) throw new Error(`清单里 ${entry.name} 写了 runtime 但没有 launch.program`);
    add(entry.name, entry, entry.executable, mainProgram, []);
    // 有多个入口的工具（Rust 的 rustc / cargo、外置 JDK 的 jdk-javac 等）：一个入口一个函数。
    // programs 的一格是字符串（相对路径）或对象（相对路径 + 前置参数），programEntry 归一成同一个形状。
    for (const [key, raw] of Object.entries(entry.programs ?? {})) {
      const spec = programEntry(raw);
      if (!spec || !spec.program || spec.program.startsWith("/") || spec.program.split("/").includes("..")) {
        throw new Error(`清单里 ${entry.name} 的入口 ${key} 写得不对：${typeof raw === "string" ? raw : JSON.stringify(raw)}`);
      }
      if (key === entry.name) continue;   // 和工具同名的入口：已经有函数了，用默认入口
      add(key, entry, key, spec.program, spec.prepend);
    }
  }
  return [
    "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上跑已装的命令行工具。",
    "#",
    "# 为什么是函数、不是 PATH 里的命令：这些是官方 Linux 版（glibc）的程序，安卓不能直接执行数据目录里的文件，",
    "# 要经安装库目录里的统一入口 libzctool.so → 启动器 libzccli.so + 对应版本的 glibc 加载器跑（默认 2.31；PHP / ImageMagick / C# 用 2.41），",
    "# 还要带上 glibc 版护栏和垫片。函数把入口、工具名和相对入口路径交给统一入口，环境由入口自己凑齐。",
    "# 写进脚本文件时函数就不在了，脚本里要用完整写法（变量都是 $ 开头的，照着展开）：",
    '#   "$ZCODE_NATIVE_DIR/libzctool.so" run --program <相对工具目录的入口> <名字> 参数…',
    "#   外置 JDK（名字 jdk）写进脚本时还要在最前面带 LC_ALL=C.UTF-8，并把入口平时替你补的 JVM 参数带上（见随行技能 cli-jdk）。",
    "#   外置 SQLLine（名字 sqlline）借外置 JDK 的 bin/java：写进脚本时入口用 \"$ZCODE_NATIVE_DIR/libzctool.so\" run --program bin/java sqlline，",
    "#   前面带上 SQLLine 的 JVM 参数（-Dorg.sqlite.lib.path=<sqlline 目录>/lib/native、-cp <sqlline 目录>/lib/…jar:<…> sqlline.SqlLine 和默认参数），详见随行技能 cli-sqlline。",
    "#",
    "# 装、删、开关、换档都只能在「设置 → CLI」里由用户做；模型手里没有这些。",
    "# 被停用的工具（files/cli/.disabled/<名字> 存在）这里也拦——和启动器、cli_run 三层一样。",
    "",
    "__zc_cli_program() {",
    '  local name="$1"',
    '  local entry="$2"',
    "  shift 2",
    '  local tools="${ZCODE_P26_APP_DIR:-}/files/cli"',
    '  local program=""',
    '  local fallback=""',
    '  local prepend=""',
    '  local jvm=""',
    '  local marker=""',
    '  local runtime=""',
    '  local runtime_label=""',
    '  local jvm_heap=""',
    '  if [ -z "${ZCODE_P26_APP_DIR:-}" ] || [ ! -d "$tools" ]; then',
    '    echo "$name：不在这个 App 的工具环境里（ZCODE_P26_APP_DIR 没有设置，或者引擎没装好）" >&2',
    "    return 127",
    "  fi",
    '  case "$name:$entry" in',
    cases.join("\n"),
    `    *) echo "$name：清单里没有这个工具或入口（能用的是：${names.join("、")}）。" >&2; return 127 ;;`,
    "  esac",
    "  # 借运行时工具的工具（SQLLine）：自己目录里的标记文件在才算装了；运行时工具（JDK）没装或被停用 → 126。",
    '  if [ -n "$marker" ] && [ ! -e "$marker" ]; then',
    '    echo "$name：还没有装。请到「设置 → CLI」里点开它的介绍安装。" >&2',
    "    return 127",
    "  fi",
    '  if [ -n "$runtime" ] && [ -e "$tools/.disabled/$runtime" ]; then',
    '    echo "${name}：要先在「设置 → CLI」里装好并打开「${runtime_label}」才能运行（它现在被停用了）。" >&2',
    "    return 126",
    "  fi",
    '  if [ -n "$runtime" ] && [ ! -x "$tools/$runtime/$program" ]; then',
    '    echo "${name}：要先在「设置 → CLI」里装好并打开「${runtime_label}」才能运行（现在还找不到它的程序）。" >&2',
    "    return 126",
    "  fi",
    '  if [ -z "$runtime" ] && [ ! -x "$tools/$name/$program" ]; then',
    '    if [ -n "$fallback" ] && [ -x "$fallback" ]; then',
    '      echo "$name：外置版还没有装，用的是系统自带的 $fallback（版本旧、功能少）。" >&2',
    '      "$fallback" "$@"',
    "      return $?",
    "    fi",
    '    echo "$name：还没有装。请到「设置 → CLI」里点开它的介绍安装。" >&2',
    "    return 127",
    "  fi",
    '  if [ -e "$tools/.disabled/$name" ]; then',
    '    if [ -n "$fallback" ] && [ -x "$fallback" ]; then',
    '      echo "$name：外置版在「设置 → CLI」里被停用了，用的是系统自带的 $fallback（版本旧、功能少）。" >&2',
    '      "$fallback" "$@"',
    "      return $?",
    "    fi",
    '    echo "$name：在「设置 → CLI」里被停用了，现在不能用。请到那里把开关打开。" >&2',
    "    return 126",
    "  fi",
    '  if [ ! -x "${ZCODE_NATIVE_DIR:-}/libzctool.so" ]; then',
    '    echo "$name：找不到 CLI 的入口（ZCODE_NATIVE_DIR/libzctool.so）。这一版安装包没带？" >&2',
    "    return 127",
    "  fi",
    ...shellDefaultsCases(),
    "  # 带前置参数的入口（外置 JDK 的 -m 模块映射、SQLLine 的 -D / -cp / 主类）：参数是清单里写死的、都不含空格，按空格拆开拼在用户参数前面。",
    '  if [ -n "$prepend" ]; then',
    '    set -- $prepend "$@"',
    "  fi",
    "  # JVM 工具（外置 JDK）：JVM 必需的参数只能拼进命令行——JDK_JAVA_OPTIONS 会被启动器的环境白名单丢掉（真机实测）。",
    "  # 用户参数里带了堆参数（-Xmx / -Xms / -XX:MaxRAM*）就不补 -Xmx，让用户的生效；参数清单和 cli_run 共用一份定义。",
    "  # （set -- 是往前插，所以最后补 JVM 参数：它们要排在前置参数的 -m 前面——-m 之后的全部是主类的程序参数。）",
    '  if [ -n "$jvm" ]; then',
    '    local heap=""',
    "    local arg",
    '    for arg in "$@"; do',
    '      case "$arg" in -Xmx*|-Xms*|-XX:MaxRAM*) heap=1 ;; esac',
    "    done",
    '    if [ -n "$heap" ]; then',
    `      set -- ${shellJvmArgs(true)} "$@"`,
    "    else",
    `      set -- ${shellJvmArgs(true)} "-Xmx\${jvm_heap:-1024m}" "$@"`,
    "    fi",
    "  fi",
    "  # 规则文件、glibc 目录、工具目录、这个工具的家都由统一入口按自己的位置和规则文件重算，不靠环境里碰巧有：",
    "  # 原生护栏关着、或者「整个存储」那一档时，模型的 shell 环境里没有这些，入口也会自己去 App 的 files/run/ 里找规则文件。",
    '  if [ -n "$jvm" ]; then',
    "    # JVM 工具的语言区域固定成 C.UTF-8（和 cli_run 那条路一样）：App 的 glibc 2.31 没有内置 UTF-8 locale，JVM 按它决定",
    "    # 文件名的编码（sun.jnu.encoding），不设的话中文文件名会变成 ????。locale 数据由启动器从工具目录的 locale/ 提供（LOCPATH）。",
    "    # 写成命令前面的赋值：只对这一次调用生效，不改调用者的环境，别的工具也不受影响。",
    '    LC_ALL=C.UTF-8 __zc_cli_exec "$@"',
    "  else",
    '    __zc_cli_exec "$@"',
    "  fi",
    "}",
    "",
    "# 跑起来：统一入口（zc-tool run --program <相对入口> <工具名> 参数…），环境由入口自己凑齐再交给启动器。",
    "# name / program 是调用它的那个函数里的局部变量（bash 的局部变量是动态作用域）。",
    "__zc_cli_exec() {",
    '  "${ZCODE_NATIVE_DIR}/libzctool.so" run --program "$program" "$name" "$@"',
    "}",
    "",
    "# 用户参数里有没有 --名字 或 --名字=…（默认参数只补用户没给的）。",
    "__zc_cli_has_opt() {",
    '  local want="$1"',
    "  shift",
    "  local arg",
    '  for arg in "$@"; do',
    '    [ "$arg" = "$want" ] && return 0',
    '    case "$arg" in',
    '      "$want"=*) return 0 ;;',
    "    esac",
    "  done",
    "  return 1",
    "}",
    "",
    "# zc_cli <名字> [参数…]：跑一个已装的工具（和直接写名字一样）。",
    "zc_cli() {",
    "  if [ $# -lt 1 ]; then",
    '    echo "用法：zc_cli <工具名> [参数…]（已装的工具也能直接写名字，比如 libtv --version）" >&2',
    "    return 2",
    "  fi",
    '  local name="$1"; shift',
    "  case \"$name\" in",
    ...CATALOG.map((entry) => `    ${entry.name}) __zc_cli_program ${entry.name} ${entry.executable} "$@" ;;`),
    `    *) echo "$name：清单里没有这个工具（能用的是：${names.join("、")}）。" >&2; return 127 ;;`,
    "  esac",
    "}",
    "",
    "# 每个清单里的工具一个同名函数（有多入口的工具一个入口一个）。没装或被停用时提示怎么办。",
    wrappers.join("\n"),
    "",
  ].join("\n");
}

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "cli-tools.sh");
  const wanted = shellFunctions();
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== wanted) writeFileSync(functions, wanted);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    MARKER + " （由涂鸦zcode 生成：让模型能直接跑已装的 CLI 工具；删掉这一段就没有这些函数）",
    ['if [ -f "$HOME/.zcode/cli-tools.sh" ]; then . "$HOME/.zcode/cli-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/** 引擎启动时调用一次。失败只记日志：装不了函数不该影响 ZCode 本身启动。 */
export function prepareCliTools({ home, log = () => {} }) {
  try {
    const result = installShellFunctions(home);
    log(`cli tools: shell functions ${result.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
    return result;
  } catch (error) {
    log(`cli tools: cannot write the shell functions: ${error.message}`);
    return null;
  }
}
