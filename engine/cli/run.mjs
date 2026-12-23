// 跑一个已装的 CLI 工具。1.6.7。
//
// 这一版只支持官方 Linux 版（glibc）的工具：清单条目的 kind 不是 "glibc" 的一律不跑。
//
// 借运行时工具的工具（清单条目的 runtime，1.7.4；SQLLine 借外置 JDK 的 bin/java）：程序 = <运行时工具的目录>/<launch.program>，
// 用 program 选入口时是 <运行时工具的目录>/<programs[key].program>。自己目录里的标记文件（安装记录的 executable）不在 → 127；
// 运行时工具没装（注册表没有或入口不在）或被停用 → 126。参数顺序：JVM 通用参数 → launch.jvm → -cp <自己的类路径> → 主类
// → 默认参数（用户没给的）→ 用户参数（定义在 runtime-launch.mjs，shell 函数共用）。
// 统一入口按「相对工具目录的 --program」交给启动器；借运行时的工具把运行时目录里的相对路径（bin/java）交给入口，
// 由入口按规则文件的 runtime 解析（见 tools/native/zctool.c）。
//
// 怎么跑：交给安装库目录里的统一入口 libzctool.so：
//   libzctool.so run --program <相对入口> <工具名> [JVM 补参 / 前置参数 / 用户参数…]
// 入口自己凑齐启动器（libzccli.so）要的环境（glibc 目录、工具目录、这个工具的家、规则文件），再 execv 启动器。
// 启动器按自己的位置推加载器、glibc 版护栏和垫片，设好 LD_LIBRARY_PATH / LD_PRELOAD / HOME 再 exec 对应版本的
// glibc 加载器（默认 2.31；PHP / ImageMagick / C# 用 2.41）；它还会核停用标记、过 45% 内存预算、
// 把 ZCODE_PROJECT_DIR 核成合法的工作区、设好 CA 证书和项目依赖目录。加载器、护栏库、垫片**不从环境里给**：
// 环境变量模型能改，启动器给了也不认。
//
// 环境变量只给入口会从调用方继承的那几样白名单（引擎或智能体的全部环境变量不能透给第三方工具，里面有 API 密钥之类的）：
// 语言 / 时区 / 终端 / 代理 / DNS / 系统目录、ZCODE_PROJECT_DIR 和 JVM 的 LC_ALL。PATH / HOME / TMPDIR /
// ZCODE_CLI_* / ZCODE_GUARD_RULES / ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR / ZCODE_NATIVE_DIR 都由入口自己重算。
// ZCODE_PROJECT_DIR 是当前工作区（原样传；启动器会再核一遍，不合法就拒绝）。
//
// 工作目录：工具的 cwd 就是当前工作区（不是引擎或智能体进程的目录）；相对路径按它解析。
//
// 超时：工具和它起的子进程一起杀。spawn 时 detached: true 让它自己一个进程组，超时用 process.kill(-pid, SIGKILL)
// 把整组带走；它退出后再确认一次进程组真的没了，等不到就如实写进返回。
//
// 内存看门狗：清单里给了 rssLimitKb / rssLimitPercent 的工具（外置 Python 1 GB、ffmpeg 1.5 GB、Rust / JDK / Pandoc 3 GB、Dart / R / Octave / LaTeX 1.5 GB、PHP / SQLLine 1 GB，
// 以及 ImageMagick / C# 的估计值），每秒把进程组的 VmRSS 加起来看一次，超了就杀整组并说清楚。
// rssLimitPercent 按设备总内存百分比算且优先于 rssLimitKb；/proc/meminfo 读不到时回退 rssLimitKb，两者都没有则禁用看门狗。
// 命令行直跑（shell 函数那条路）没有这个看门狗，只有启动器里的 45% 预算检查。
//
// 退出码：工具自己的退出码原样返回；超时 124；内存超限 125；被信号杀死 128+信号号（并写明是哪个信号——
// 1.6.6 把「被信号杀死」静默折成 126，和「工具已停用」混在一起，这次分开）。
//
// 输出限长：stdout / stderr 各留 200 KB（模型看的是文字，再多也没有意义），超出部分标出来。
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { jdkLaunchArgs, JDK_LOCALE, JDK_TMP_SUBDIR } from "./jdk-launch.mjs";
import { runtimeLaunchArgs } from "./runtime-launch.mjs";
import { catalogEntry, homeDir, isDisabled, normalizeRecord, programEntry, readRegistry, toolDir } from "./state.mjs";
import { workspaceOrDefault } from "./workspace.mjs";

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
export const EXIT_TIMEOUT = 124;
export const EXIT_OVER_MEMORY = 125;
const OUTPUT_LIMIT = 200 * 1024;
/** 超时杀掉进程组之后，等它真的没了的时限。 */
const GROUP_GONE_MS = 1_000;
const WATCHDOG_INTERVAL_MS = 1_000;

/**
 * 从引擎（或智能体）环境里继承的变量：只有这些（值是进程启动时拿到的那个）。
 * 和 tools/native/zctool.c 的 inherit_env 白名单是同一组；入口只认这些，别的给了也不带。
 */
const INHERITED_ENV = [
  "LANG",
  "TZ",
  "TERM",
  "SHELL",
  "USER",
  "LOGNAME",
  "PWD",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "ZC_DNS",
  "ANDROID_ROOT",
  "ANDROID_DATA",
  "ZCODE_PROTOC",
  "ZCODE_PROTOC_INCLUDE",
];

/** 护栏的规则文件：引擎启动时写好的那一份（engine/guard-rules.cjs 写的）。 */
export function guardRulesFile(appDir) {
  return join(appDir, "files", "run", "guard-rules.json");
}

/**
 * 交给统一入口（libzctool.so）的环境：只给入口会从调用方继承的那几样（代理 / DNS / 语言 / 终端 / 系统目录），
 * 加上当前工作区（原样传）和 JVM 的 LC_ALL。
 * PATH / HOME / TMPDIR / ZCODE_CLI_* / ZCODE_GUARD_RULES / ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR / ZCODE_NATIVE_DIR
 * 都由入口按自己的安装位置、App 目录和规则文件重算，这里不再给——给了入口也不认。
 * 规则文件按固定地方找，不从环境里继承：它在哪儿是定死的（引擎启动时写的那一份），跟着环境走没有好处，
 * 还要防着被指到别处。文件不在就不跑（见下面 runTool）。
 */
export function toolEnvironment({ name, base = {}, workspaceRaw }) {
  const env = {};
  for (const key of INHERITED_ENV) {
    if (base[key] !== undefined) env[key] = base[key];
  }
  // JVM 工具（外置 JDK）：App 的 glibc 2.31 没有内置 UTF-8 locale，用白名单放行的 LC_ALL 指到随工具带的 C.UTF-8
  // （locale 数据在工具目录的 locale/，由启动器指过去）。
  if (catalogEntry(name)?.jvm) env.LC_ALL = JDK_LOCALE;
  // 当前工作区（原样传；启动器会核它是不是 <App>/files/home/.zcode/workspace/ 下面正好一层、已经存在的目录）。
  if (workspaceRaw) env.ZCODE_PROJECT_DIR = workspaceRaw;
  return env;
}

/** 进程组还在吗（在 → true；pid 无效或者整组没了 → false）。 */
function groupAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killGroup(pid) {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // 整组已经没了（或者根本没建起来）：不用再杀
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等进程组真的没了；等到 true，等不到 false。 */
async function waitGroupGone(pid, limitMs) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    if (!groupAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
}

/** 从 /proc/meminfo 读设备总内存（kB）。读不到或格式不对返回 null。 */
export function readTotalMemKb(procRoot = "/proc") {
  try {
    const text = readFileSync(join(procRoot, "meminfo"), "utf8");
    const match = /^MemTotal:\s+(\d+)\s+kB$/m.exec(text);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * 解析工具的内存看门狗上限（kB）。纯计算，run / serve 共用：
 * - 没写 rssLimitPercent：用 rssLimitKb（0 / null 表示不装看门狗）；
 * - 写了 rssLimitPercent：按总内存百分比算，优先于 rssLimitKb；
 * - 读不到总内存：回退 rssLimitKb；连 rssLimitKb 也没有就返回 0（禁用并记日志），绝不拿 0 当上限误杀。
 */
export function resolveRssLimitKb(entry, totalMemKb, { log = () => {}, name = entry?.name ?? "工具" } = {}) {
  const fallback = Number.isSafeInteger(entry?.rssLimitKb) && entry.rssLimitKb > 0 ? entry.rssLimitKb : 0;
  if (entry?.rssLimitPercent === undefined) return fallback;
  const percent = entry.rssLimitPercent;
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    log(`cli watchdog: ${name} 的 rssLimitPercent 不合法（${JSON.stringify(percent)}），改用 rssLimitKb`);
    return fallback;
  }
  if (!Number.isFinite(totalMemKb) || totalMemKb <= 0) {
    if (fallback > 0) {
      log(`cli watchdog: ${name} 读不到 /proc/meminfo，回退 rssLimitKb=${fallback} kB`);
      return fallback;
    }
    log(`cli watchdog: ${name} 的 rssLimitPercent=${percent} 读不到 /proc/meminfo，也没有 rssLimitKb，禁用内存看门狗`);
    return 0;
  }
  return Math.max(1, Math.floor((totalMemKb * percent) / 100));
}

/** 进程组 [leader] 里所有进程的 VmRSS 之和（kB）。读不到 /proc 就当 0（看门狗不误杀）。 */
export function groupRssKb(leader) {
  let names;
  try {
    names = readdirSync("/proc");
  } catch {
    return 0;
  }
  let total = 0;
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let stat;
    try {
      stat = readFileSync(`/proc/${name}/stat`, "utf8");
    } catch {
      continue;
    }
    // 「pid (名字) 状态 ppid pgrp …」：名字里可能有空格和括号，从最后一个右括号往后数。
    const close = stat.lastIndexOf(")");
    if (close < 0) continue;
    const fields = stat.slice(close + 2).split(" ");
    if (Number(fields[2]) !== leader) continue;
    let status;
    try {
      status = readFileSync(`/proc/${name}/status`, "utf8");
    } catch {
      continue;
    }
    const match = /^VmRSS:\s+(\d+) kB$/m.exec(status);
    if (match) total += Number(match[1]);
  }
  return total;
}

/**
 * 跑一次。返回 Promise<{ code, signal, stdout, stderr, timedOut, overLimit, command }>。
 * 不抛错：跑不起来也变成 code=127 / 126 和一段 stderr（模型那边好读）。
 * [workspace] 是 { raw, dir }（当前工作区，见 workspace.mjs）；不给就按环境里的 ZCODE_PROJECT_DIR 认定，再不行用默认工作区。
 */
export function runTool(name, args, { appDir, engineDir, nativeDir, env: base, timeoutMs, workspace, program: wanted, log = () => {} }) {
  const refused = (code, stderr) => Promise.resolve({ code, signal: null, stdout: "", stderr, timedOut: false, overLimit: false, command: name });
  const record = readRegistry(appDir)[name];
  const entry = catalogEntry(name);
  if (!record) {
    return refused(127, `没有装「${name}」。请到「设置 → CLI」里点开它的介绍安装。`);
  }
  // 停用：停用标记（启动器和 shell 函数认这个）或者注册表里 enabled 是 false，任一处说停用就不跑。
  if (isDisabled(appDir, name) || normalizeRecord(entry, record).enabled === false) {
    return refused(126, `「${name}」在「设置 → CLI」里被停用了，现在不能用。请到那里把开关打开。`);
  }
  const dir = toolDir(appDir, name);
  if (!record.executable) {
    return refused(127, `「${name}」的安装记录不完整（没有入口）。请到「设置 → CLI」里删掉再装一次。`);
  }
  // 入口：默认是注册表里记的那个；清单里给了 programs 的工具（Rust 的 rustc / cargo、外置 JDK 的 jdk-javac 等）
  // 可以用 program 选其中一个。programs 的一格是字符串（相对路径）或对象（相对路径 + 前置参数，见 programEntry）：
  // 路径不能是绝对路径、不能带 ..（清单是引擎自己的，但这里再挡一道）。
  let executable = record.executable;
  let prepend = [];
  let selectedProgram = null;
  if (wanted !== undefined && wanted !== null && String(wanted).trim() !== "") {
    const programs = entry?.programs && typeof entry.programs === "object" ? entry.programs : null;
    const key = String(wanted).trim();
    if (!programs || !Object.prototype.hasOwnProperty.call(programs, key)) {
      return refused(127, programs
        ? `「${name}」没有叫「${key}」的入口。可以用的：${Object.keys(programs).join("、")}。`
        : `「${name}」只有一个入口，不能指定 program。`);
    }
    const spec = programEntry(programs[key]);
    if (!spec || !spec.program || spec.program.startsWith("/") || spec.program.split("/").includes("..")) {
      const shown = typeof programs[key] === "string" ? programs[key] : JSON.stringify(programs[key]);
      return refused(127, `「${name}」的入口「${key}」写得不对（${shown}）。请到「设置 → CLI」里删掉再装一次。`);
    }
    executable = spec.program;
    prepend = spec.prepend;
    selectedProgram = spec.program;
  }
  const runtimeName = typeof entry?.runtime === "string" && entry.runtime ? entry.runtime : null;
  let program;
  let entryProgram;
  if (runtimeName) {
    // 自己目录里的标记文件（安装记录的 executable）不在：127。
    const markerPath = join(dir, record.executable);
    if (!existsSync(markerPath)) {
      return refused(127, `「${name}」的程序标记文件不见了（${markerPath}）。请到「设置 → CLI」里删掉再装一次。`);
    }
    // 运行时工具（JDK）：注册表里要有、它的入口文件要在，而且没被停用；否则 126。
    const runtimeEntry = catalogEntry(runtimeName);
    const runtimeRecord = readRegistry(appDir)[runtimeName];
    const runtimeDir = toolDir(appDir, runtimeName);
    const runtimeLabel = runtimeEntry?.displayName || runtimeName;
    const runtimeNormalized = runtimeRecord ? normalizeRecord(runtimeEntry, runtimeRecord) : null;
    const runtimeInstalled = Boolean(runtimeNormalized && runtimeNormalized.executable && existsSync(join(runtimeDir, runtimeNormalized.executable)));
    if (!runtimeInstalled) {
      return refused(126, `「${name}」要先在「设置 → CLI」里装好并打开「${runtimeLabel}」才能运行（现在还找不到「${runtimeLabel}」的程序）。`);
    }
    const runtimeDisabled = isDisabled(appDir, runtimeName) || runtimeNormalized.enabled === false;
    if (runtimeDisabled) {
      return refused(126, `「${name}」要先在「设置 → CLI」里装好并打开「${runtimeLabel}」才能运行（「${runtimeLabel}」现在被停用了）。`);
    }
    const launch = entry?.launch;
    const relative = selectedProgram ?? launch?.program;
    if (!launch || typeof relative !== "string" || !relative || relative.startsWith("/") || relative.split("/").includes("..")) {
      return refused(127, `「${name}」的启动配置不对（缺少 launch 或程序路径）。请到「设置 → CLI」里删掉再装一次。`);
    }
    program = join(runtimeDir, relative);
    entryProgram = relative;
  } else {
    program = join(dir, executable);
    entryProgram = executable;
  }
  if (!existsSync(program)) {
    return refused(127, `「${name}」的程序文件不见了（${program}）。请到「设置 → CLI」里删掉再装一次。`);
  }
  // 这一版只跑官方 Linux 版（glibc）：没有清单条目、或者 kind 不是 glibc 的，不跑。
  const kind = entry?.kind ?? record.kind;
  if (kind !== "glibc") {
    return refused(127, `「${name}」不是官方 Linux 版（glibc）的程序，跑不了。这一版只支持官方 Linux 版的工具。`);
  }
  // 护栏的规则文件还没写出来（引擎刚启动的那一下）：没有规则，工具就不带护栏——不跑，说清楚。
  if (!existsSync(guardRulesFile(appDir))) {
    return refused(127, `护栏的规则文件还没写出来（${guardRulesFile(appDir)}）。没有它工具不带护栏，所以不运行。等引擎启动完再试。`);
  }
  // 这个工具的家目录最好在：设置页「清除登录」会把它删掉，删完再跑不能停在「家目录不对」上。
  // 这里建一道，建不了也不要紧——启动器自己会建（它不受这边的文件护栏约束）。
  try {
    mkdirSync(homeDir(appDir, name), { recursive: true });
  } catch {
    // 交给启动器
  }
  // JVM 工具（外置 JDK）：临时目录指到工具家里的 tmp（/tmp 在窄权限下不可写），目录不在就建——启动器自己也会建
  // 它并设 TMPDIR，这里早建一步，让 -Djava.io.tmpdir 指到的地方一定存在。
  if (entry?.jvm) {
    try {
      mkdirSync(join(homeDir(appDir, name), JDK_TMP_SUBDIR), { recursive: true });
    } catch {
      // 交给启动器
    }
  }
  const limit = Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
  const where = workspace ?? workspaceOrDefault(appDir, (base ?? process.env).ZCODE_PROJECT_DIR);
  const environment = toolEnvironment({ name, base: base ?? process.env, workspaceRaw: where.raw });
  const command = join(nativeDir, "libzctool.so");
  // JVM 工具（外置 JDK）：JVM 必需的参数只能拼进命令行（JDK_JAVA_OPTIONS 会被启动器的环境白名单丢掉）。
  // 顺序是「JVM 补参 → 前置参数 → 用户参数」：-m <模块>/<主类> 之后的全部是传给主类的程序参数，-D、-Xmx 这些
  // JVM 选项必须排在 -m 前面（反过来的话 javac 会把 -Xmx1024m 当成自己的参数，报「无效的标志」）。
  // 借运行时工具的工具（SQLLine）：JVM 通用参数 → launch.jvm → -cp <自己的类路径> → 主类 → 默认参数（用户没给的）→ 用户参数。
  // 参数清单和 shell 函数共用 jdk-launch.mjs / runtime-launch.mjs 这一份定义。
  const fixed = runtimeName
    ? [...runtimeLaunchArgs(entry, { tool: dir, home: homeDir(appDir, name), userArgs: args }), ...prepend]
    : [...(entry?.jvm ? jdkLaunchArgs(homeDir(appDir, name), args, entry.heap) : []), ...prepend];
  const shown = [wanted ? `${name} ${String(wanted).trim()}` : name, ...args].join(" ");
  log(`cli run: ${shown}（glibc，cwd ${where.dir}）`);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let overLimit = false;
    // detached：工具和它起的子进程自己一组，超时能整组杀掉（不然只杀工具自己，子进程留着）。
    const child = spawn(command, ["run", "--program", entryProgram, name, ...fixed, ...args], { env: environment, cwd: where.dir, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
      // 进程组没建起来时（极少见）至少把它自己带上。
      try {
        child.kill("SIGKILL");
      } catch {
        // 已经退出了
      }
    }, limit);
    // 内存看门狗：清单里给了 rssLimitKb / rssLimitPercent 的工具才装；两者规则由 resolveRssLimitKb 统一。
    const rssLimitKb = resolveRssLimitKb(entry, readTotalMemKb(), { log, name });
    const watchdog = rssLimitKb > 0
      ? setInterval(() => {
          if (timedOut || overLimit) return;
          const rss = groupRssKb(child.pid);
          if (rss > rssLimitKb) {
            overLimit = true;
            log(`cli run: ${name} 的内存超过上限（${Math.round(rss / 1024)} MB > ${Math.round(rssLimitKb / 1024)} MB），停掉`);
            killGroup(child.pid);
            try {
              child.kill("SIGKILL");
            } catch {
              // 已经退出了
            }
          }
        }, WATCHDOG_INTERVAL_MS)
      : null;
    const collect = (chunk, append) => {
      const text = chunk.toString("utf8");
      if (append.length + text.length > OUTPUT_LIMIT) {
        if (!truncated) {
          truncated = true;
          return append + text.slice(0, Math.max(0, OUTPUT_LIMIT - append.length)) + "\n…（输出太长，后面截掉了）";
        }
        return append;
      }
      return append + text;
    };
    child.stdout.on("data", (chunk) => { stdout = collect(chunk, stdout); });
    child.stderr.on("data", (chunk) => { stderr = collect(chunk, stderr); });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (watchdog) clearInterval(watchdog);
      resolve({ code: 126, signal: null, stdout, stderr: `${stderr}启动失败：${error.message}\n`, timedOut: false, overLimit: false, command: shown });
    });
    child.on("close", async (code, signal) => {
      clearTimeout(timer);
      if (watchdog) clearInterval(watchdog);
      let note = "";
      let exitCode;
      if (timedOut) {
        exitCode = EXIT_TIMEOUT;
        // 超时后确认一次：进程组真的没了才算杀干净；没等到就如实说，别假装干净。
        if (!(await waitGroupGone(child.pid, GROUP_GONE_MS))) {
          note = `\n（超时后没能确认它起的子进程都结束了：进程组 ${child.pid} 还在）`;
        }
      } else if (overLimit) {
        exitCode = EXIT_OVER_MEMORY;
        note = `\n（内存超过上限 ${Math.round(rssLimitKb / 1024)} MB，已经停止。请分批处理或降低规格。）`;
      } else if (typeof code === "number") {
        exitCode = code;
      } else {
        // 被信号杀死：如实报，不要折成 126（那会和「工具已停用」混在一起）。
        const number = signal ? osConstants.signals[signal] : undefined;
        exitCode = 128 + (typeof number === "number" ? number : 0);
        note = `\n（被信号 ${signal || "未知"} 终止，不是正常退出。）`;
      }
      resolve({
        code: exitCode,
        signal: signal ?? null,
        stdout,
        stderr: timedOut ? `${stderr}\n（超过 ${Math.round(limit / 1000)} 秒，已经结束）${note}` : `${stderr}${note}`,
        timedOut,
        overLimit,
        command: shown,
      });
    });
  });
}
