// 跑一个已装的 CLI 工具。1.6.6。
//
// 这一版只支持官方 Linux 版（glibc）的工具：清单条目的 kind 不是 "glibc" 的一律不跑。安卓版工具要直接用系统的
// linker64 跑，那条路不带任何护栏（第七节 A6），所以分支删掉了——宁可明说「这一版只支持官方 Linux 版」。
//
// 怎么跑：交给安装库目录里的 libzccli.so（启动器）。它按自己的位置推加载器、glibc 版护栏和垫片，设好
// LD_LIBRARY_PATH / LD_PRELOAD / HOME 再 exec glibc 2.31 的加载器。加载器、护栏库、垫片**不再从环境里给**：
// 环境变量模型能改，启动器给了也不认（第七节 A1b）。
//
// 环境变量只给下面白名单里的这些：引擎的全部环境变量不能透给第三方工具（里面有 API 密钥之类的）。
// PATH 只留系统目录；HOME 是这个工具自己的家（files/cli-home/<名字>，模型读不到）；代理和 DNS 从引擎继承。
// ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR / ZCODE_NATIVE_DIR 是启动器和 shell 函数认路用的。
//
// 参数里的相对路径是按模型当前的工作目录（不是工作区），技能里让模型在 cli_run 下给绝对路径。
//
// 超时：工具和它起的子进程一起杀。spawn 时 detached: true 让它自己一个进程组，超时用 process.kill(-pid, SIGKILL)
// 把整组带走；它退出后再确认一次进程组真的没了（process.kill(-pid, 0) 抛错才算没了），等不到就如实写进返回。
//
// 输出限长：stdout / stderr 各留 200 KB（模型看的是文字，再多也没有意义），超出部分标出来。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CATALOG, catalogEntry, homeDir, readRegistry, toolDir } from "./state.mjs";

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
const OUTPUT_LIMIT = 200 * 1024;
/** 超时杀掉进程组之后，等它真的没了的时限。 */
const GROUP_GONE_MS = 1_000;

/**
 * 从引擎环境里继承的变量：只有这些（值是引擎启动时拿到的那个）。
 * 路径类的三项在没给的时候回落到本进程拿到的目录，免得 shell 函数找不到路。
 */
const INHERITED_ENV = [
  "TMPDIR",
  "LANG",
  "TZ",
  "TERM",
  "SHELL",
  "USER",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "ZC_DNS",
  "ZCODE_P26_APP_DIR",
  "ZCODE_ENGINE_DIR",
  "ZCODE_NATIVE_DIR",
];

/** 护栏的规则文件：引擎启动时写好的那一份（engine/guard-rules.cjs 写的）。 */
export function guardRulesFile(appDir) {
  return join(appDir, "files", "run", "guard-rules.json");
}

/**
 * 跑一次的工具环境（给 libzccli 用）。只给白名单，不透引擎的全部变量。
 * 规则文件的位置按固定地方找，不从环境里继承：它在哪儿是定死的（引擎启动时写的那一份），跟着环境走没有好处，
 * 还要防着被指到别处。文件不在就不跑（见下面 runTool）。
 */
export function toolEnvironment({ appDir, engineDir, nativeDir, name, base = {} }) {
  const env = {
    PATH: "/system/bin:/system/xbin",
    // 工具自己的家：凭据、缓存都写在这里（护栏对这个工具的进程放行，模型读不到）
    HOME: homeDir(appDir, name),
  };
  for (const key of INHERITED_ENV) {
    if (base[key] !== undefined) env[key] = base[key];
  }
  if (!env.TMPDIR) env.TMPDIR = join(appDir, "cache");
  env.ZCODE_P26_APP_DIR = env.ZCODE_P26_APP_DIR || appDir;
  env.ZCODE_ENGINE_DIR = env.ZCODE_ENGINE_DIR || engineDir;
  env.ZCODE_NATIVE_DIR = env.ZCODE_NATIVE_DIR || nativeDir;
  // 启动器只认这四个：glibc 目录、工具目录、这个工具的家、护栏的规则文件。加载器 / 护栏 / 垫片的路径它自己按位置推。
  env.ZCODE_CLI_GLIBC = join(engineDir, "glibc");
  env.ZCODE_CLI_TOOLS = join(appDir, "files", "cli");
  env.ZCODE_CLI_HOME = homeDir(appDir, name);
  env.ZCODE_GUARD_RULES = guardRulesFile(appDir);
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

/**
 * 跑一次。返回 Promise<{ code, stdout, stderr, timedOut, command }>。
 * 不抛错：跑不起来也变成 code=127 / 126 和一段 stderr（模型那边好读）。
 */
export function runTool(name, args, { appDir, engineDir, nativeDir, env: base, timeoutMs, log = () => {} }) {
  const record = readRegistry(appDir)[name];
  const entry = catalogEntry(name);
  if (!record) {
    return Promise.resolve({
      code: 127,
      stdout: "",
      stderr: `没有装「${name}」。先调 cli_install 装它（能装的是：${CATALOG.map((item) => item.name).join("、")}）。`,
      timedOut: false,
      command: name,
    });
  }
  const dir = toolDir(appDir, name);
  if (!record.executable) {
    return Promise.resolve({ code: 127, stdout: "", stderr: `「${name}」的安装记录不完整（没有入口）。重新调 cli_install 装一次。`, timedOut: false, command: name });
  }
  const program = join(dir, record.executable);
  if (!existsSync(program)) {
    return Promise.resolve({ code: 127, stdout: "", stderr: `「${name}」的程序文件不见了（${program}）。重新调 cli_install 装一次。`, timedOut: false, command: name });
  }
  // 这一版只跑官方 Linux 版（glibc）：没有清单条目、或者 kind 不是 glibc 的，不跑。
  const kind = entry?.kind ?? record.kind;
  if (kind !== "glibc") {
    return Promise.resolve({
      code: 127,
      stdout: "",
      stderr: `「${name}」不是官方 Linux 版（glibc）的程序，跑不了。这一版只支持官方 Linux 版的工具。`,
      timedOut: false,
      command: name,
    });
  }
  // 护栏的规则文件还没写出来（引擎刚启动的那一下）：没有规则，工具就不带护栏——不跑，说清楚。
  if (!existsSync(guardRulesFile(appDir))) {
    return Promise.resolve({
      code: 127,
      stdout: "",
      stderr: `护栏的规则文件还没写出来（${guardRulesFile(appDir)}）。没有它工具不带护栏，所以不运行。等引擎启动完再试。`,
      timedOut: false,
      command: name,
    });
  }
  // 这个工具的家目录要在：设置页「清除登录」会把它删掉，删完再跑不能停在「家目录不对」上。两头都管：
  // 这里（cli_run 这条路）先建一道；启动器自己也会建（命令行那条路不经过这里，靠的是启动器那一头）。
  const home = homeDir(appDir, name);
  try {
    mkdirSync(home, { recursive: true });
  } catch (error) {
    return Promise.resolve({ code: 126, stdout: "", stderr: `建不出「${name}」的家目录（${home}）：${error && error.message ? error.message : error}\n`, timedOut: false, command: name });
  }
  const limit = Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
  const environment = toolEnvironment({ appDir, engineDir, nativeDir, name, base: base ?? process.env });
  const command = join(nativeDir, "libzccli.so");
  const shown = [name, ...args].join(" ");
  log(`cli run: ${shown}（glibc）`);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    // detached：工具和它起的子进程自己一组，超时能整组杀掉（不然只杀工具自己，子进程留着）。
    const child = spawn(command, [program, ...args], { env: environment, stdio: ["ignore", "pipe", "pipe"], detached: true });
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
      resolve({ code: 126, stdout, stderr: `${stderr}启动失败：${error.message}\n`, timedOut: false, command: shown });
    });
    child.on("close", async (code) => {
      clearTimeout(timer);
      let note = "";
      if (timedOut) {
        // 超时后确认一次：进程组真的没了才算杀干净；没等到就如实说，别假装干净。
        if (!(await waitGroupGone(child.pid, GROUP_GONE_MS))) {
          note = `\n（超时后没能确认它起的子进程都结束了：进程组 ${child.pid} 还在）`;
        }
      }
      resolve({
        code: typeof code === "number" ? code : 126,
        stdout,
        stderr: timedOut ? `${stderr}\n（超过 ${Math.round(limit / 1000)} 秒，已经结束）${note}` : stderr,
        timedOut,
        command: shown,
      });
    });
  });
}
