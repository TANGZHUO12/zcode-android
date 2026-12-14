#!/usr/bin/env node
// pnpm 的薄封装。模型在命令里写 `pnpm add lodash`，shell 函数（npm-tools.mjs 写进 ~/.bashrc 的那一段）把命令交给这里：
//
//   node <引擎目录>/npm/launch.mjs <子命令…>
//
// 这里不重新实现包管理，只做 pnpm 自己不知道的几件事，然后把命令原样交给它（vendor/pnpm，11.28.9）：
//   1. 工作区的准备：把几条必须的设置并进工作区的 pnpm-workspace.yaml——扁平布局（装完的包能直接 require）、
//      拷贝安装、关掉安装脚本、商店放在 ~/.zcode/pnpm、原生包闸门。pnpm 11 只认这个文件里的这些键：
//      写进 .npmrc 是不生效的（2026-12-06 实测），所以每次安装前都检查一遍。
//   2. 环境变量：商店、缓存、配置都在 ~/.zcode/pnpm 下（文件护栏允许的范围）；没配下载源时默认用国内镜像。
//   3. 出错时在 pnpm 自己的报错后面补一句人话：原生包被闸门拒掉、下载源连不上、这个目录还没有 package.json。
//   4. 装完扫一遍新装上的包：清单里没写、却带了原生二进制的（闸门漏网的），提示手机上加载不了。
//      白名单里的包另核一遍摘要（scan.mjs 的 verifyAllowedNative）：对不上就删掉那个包，这次安装算失败。
//
// 这个进程和它起的 pnpm 都跑在智能体的进程树里，带着文件护栏（engine/file-guard.cjs）：只能读写工作区和 Download。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import gate from "./pnpmfile.cjs";
import { allowedNativeRule, changedPackages, installedPackages, scanInstall, verifyAllowedNative } from "./scan.mjs";

// 原生包闸门在拒绝时用的两句原因，补说明时要用同一份文字。
const { CODE_TEXT } = gate;

const engineDir = process.env.ZCODE_ENGINE_DIR || resolve(import.meta.dirname, "..");
const HOME = process.env.HOME || ".";
/** pnpm 的商店、缓存、配置都放这里（在 App 自己的目录下，护栏允许读写）。 */
export const PNPM_HOME = join(HOME, ".zcode", "pnpm");
export const CLI = join(engineDir, "vendor", "pnpm", "bin", "pnpm.mjs");
export const GATE = join(engineDir, "npm", "pnpmfile.cjs");
/** 没自己配下载源时用国内镜像。 */
export const DEFAULT_REGISTRY = "https://registry.npmmirror.com/";
const OFFICIAL_REGISTRY = "https://registry.npmjs.org/";

/** 会改动 node_modules 的子命令：之前记一份装了什么，装完好扫描。 */
const INSTALL_COMMANDS = new Set(["add", "install", "i", "update", "up", "upgrade", "import", "remove", "rm", "uninstall", "dedupe", "prune", "link"]);
/** 带一个值的全局选项，判断子命令时要把它的值跳过。 */
const VALUE_OPTIONS = new Set(["-C", "--dir", "--filter", "-F", "--reporter", "--stream", "--loglevel", "--config", "--pending", "--depth", "--use-node-version", "--charset"]);

/** pnpm 的全局选项之后第一个不是选项的词就是子命令；没有就是空串。 */
export function commandOf(argv) {
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index];
    if (word === "--") break;
    if (VALUE_OPTIONS.has(word)) {
      index += 1;
      continue;
    }
    if (word.startsWith("-")) continue;
    return word;
  }
  return "";
}

/** 工作区的根：往上找第一个有 pnpm-workspace.yaml 的目录（那就是工作区的配置所在），没有就找第一个有 package.json 的，再没有就是当前目录。 */
export function projectRoot(cwd) {
  for (const name of ["pnpm-workspace.yaml", "package.json"]) {
    let current = cwd;
    for (;;) {
      if (existsSync(join(current, name))) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return cwd;
}

/** 必须有的几条设置：键 → 写进 yaml 的值。 */
export function workspaceKeys({ storeDir = join(PNPM_HOME, "store"), gate = GATE } = {}) {
  return {
    // 扁平布局：和 npm 一样，装完的包直接在 node_modules 下，require 得到。
    nodeLinker: "hoisted",
    autoInstallPeers: "true",
    // 拷贝安装：安卓的共享存储上硬链接不一定可用，复制最稳。
    packageImportMethod: "copy",
    storeDir: JSON.stringify(storeDir),
    // 安装脚本永远不跑：手机上没有编这种模块要的工具链，也没有对应的安卓二进制，装不了；跑脚本只会失败或者去下电脑用的二进制。
    ignoreScripts: "true",
    // 原生包闸门（pnpmfile.cjs）。
    pnpmfile: JSON.stringify(gate),
    // 不要「有新版本」的提示：在这台手机上升级 pnpm 只能靠升级 App。
    // 环境变量 npm_config_update_notifier 在 pnpm 11 上不起作用（2026-12-06 实测），只有这个配置项管用。
    updateNotifier: "false",
    // 下载源挂了要在几秒内放弃，而不是等 pnpm 默认的几分钟退避。
    fetchRetries: "1",
    fetchRetryMintimeout: "2000",
    fetchRetryMaxtimeout: "5000",
    fetchTimeout: "30000",
  };
}

/** 把 [keys] 并进一份 pnpm-workspace.yaml 的文字：已有的键改值，没有的加在末尾，别的行原样保留。 */
export function withWorkspaceKeys(text, keys) {
  const lines = (text ?? "").split("\n");
  for (const [key, value] of Object.entries(keys)) {
    const prefix = `${key}:`;
    const index = lines.findIndex((line) => line.startsWith(prefix));
    const line = `${key}: ${value}`;
    if (index >= 0) lines[index] = line;
    else {
      while (lines.length > 0 && lines.at(-1) === "") lines.pop();
      lines.push(line, "");
    }
  }
  return lines.join("\n");
}

/** 用户有没有自己配过下载源（项目的 .npmrc / pnpm-workspace.yaml，或全局的 .npmrc / pnpm 配置）。 */
export function registryConfigured(root, home = HOME) {
  const files = [join(root, ".npmrc"), join(root, "pnpm-workspace.yaml"), join(home, ".npmrc"), join(home, ".zcode", "pnpm", "config", "pnpm", "rc")];
  for (const file of files) {
    let text = "";
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    if (/^\s*registry\s*[=:]/m.test(text)) return true;
  }
  return false;
}

/** 给这一次调用准备好的环境变量。 */
export function environment(root) {
  const env = { ...process.env };
  for (const name of ["cache", "data", "state", "config", "home"]) mkdirSync(join(PNPM_HOME, name), { recursive: true });
  env.XDG_CACHE_HOME = join(PNPM_HOME, "cache");
  env.XDG_DATA_HOME = join(PNPM_HOME, "data");
  env.XDG_STATE_HOME = join(PNPM_HOME, "state");
  env.XDG_CONFIG_HOME = join(PNPM_HOME, "config");
  env.PNPM_HOME = join(PNPM_HOME, "home");
  return env;
}

/**
 * 往标准错误上写一行，等它真的写出去才返回。
 * 这个进程最后是 process.exit 结束的：不等写完就退出，接在管道上的输出（模型看到的命令输出）可能被截掉。
 */
export function say(text, stream = process.stderr) {
  return new Promise((done) => stream.write(`${text}\n`, () => done()));
}

/**
 * 跑 pnpm：输出照常往外写（模型和用户实时看得到），同时把最后一段留下来，出错时好补说明。
 * 等子进程结束、而且我们转出去的每一块都写完了才返回。
 */
function run(args, cwd, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, ["--max-old-space-size=1024", CLI, ...args], { cwd, env, stdio: ["inherit", "pipe", "pipe"] });
    let tail = "";
    let pending = 0;
    let closed = false;
    let code = 0;
    let finished = false;
    const settle = () => {
      if (finished || !closed || pending > 0) return;
      finished = true;
      done({ code, tail });
    };
    const tee = (chunk, target) => {
      tail = (tail + chunk.toString("utf8")).slice(-64 * 1024);
      pending += 1;
      target.write(chunk, () => {
        pending -= 1;
        settle();
      });
    };
    child.stdout.on("data", (chunk) => tee(chunk, process.stdout));
    child.stderr.on("data", (chunk) => tee(chunk, process.stderr));
    child.on("error", (error) => {
      tail += `\npnpm 没能启动：${error.message}\n`;
      code = 1;
      closed = true;
      settle();
    });
    child.on("close", (exitCode, signal) => {
      code = exitCode ?? (signal ? 1 : 0);
      closed = true;
      settle();
    });
  });
}

const nativeAlternatives = [
  "SQLite 数据库用 node:sqlite（Node 24 自带）或 sql.js",
  "处理图片用 jimp（纯 JS），或者用 python_run 的 Pillow",
  "读写 zip 用 fflate 或 yauzl / yazl",
  "压缩、加密、哈希用 Node 自带的 zlib 和 crypto",
];

/** 在 pnpm 的报错后面补一句人话：返回要打印的说明行。 */
export function explain({ code, tail }, command) {
  const lines = [];
  const note = (text) => lines.push(`涂鸦zcode 说明：${text}`);
  const gate = /ZCODE_NATIVE (\S+?)@(\S+) (native-addon|needs-desktop-browser|native-version) ?([^\n]*)/.exec(tail);
  if (gate) {
    if (gate[3] === "native-version") {
      // 版本不在名单里：把名单里的那一版说出来。这是「宁可拒绝」：没核对过的版本不默认信任。
      const allowed = /\(([^)]+)\)/.exec(gate[4])?.[1];
      note(`「${gate[1]}@${gate[2]}」装不了：${CODE_TEXT[gate[3]]}。${allowed ? `名单里是 ${allowed}。` : ""}没有下载任何文件，别换版本重试，要装就装名单里的那一版。`);
    } else {
      note(`「${gate[1]}@${gate[2]}」装不了：${CODE_TEXT[gate[3]]}。没有下载任何文件，别换版本重试。`);
      note(`可以换成纯 JS 的实现——${nativeAlternatives.join("；")}。`);
    }
  }
  if (code !== 0 && !gate) {
    if (/pnpm 没能启动/.test(tail)) {
      note(`封装起了 pnpm，但它没有运行起来。看上面最后一行。`);
    } else if (/ERR_PNPM_(NO_PKG_MANIFEST|NO_IMPORTER_MANIFEST)\b/.test(tail)) {
      note("这个目录还没有 package.json。先 `pnpm init` 建一个，再 `pnpm add <包名>`。");
    } else if (/ERR_PNPM_404\b|ERR_PNPM_FETCH_404\b|404 Not Found/.test(tail)) {
      note(`下载源上没有这个包或这个版本。检查一下名字；刚发布的版本镜像可能还没同步，可以在命令后面加 --registry ${OFFICIAL_REGISTRY} 再试。`);
    } else if (/ERR_PNPM_UNEXPECTED_STORE|ERR_PNPM_SUDDEN_RENAME|ABORTED_REMOVE_MODULES_DIR|Created by an earlier version|removed due to mismatching/i.test(tail)) {
      note("这个项目的 node_modules 不是这台手机上的 pnpm 装的，pnpm 要先把它清掉。要在这里装包，先把 node_modules 删掉，再 pnpm install。");
    } else if (/ERR_PNPM_FETCH|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_TARBALL_INTEGRITY|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|ERR_PNPM_(REQUEST|RESPONSE)_/i.test(tail)) {
      note(`连不上下载源，或者下到的文件校验没过。检查网络；或者换个源再试：命令后面加 --registry ${OFFICIAL_REGISTRY}。`);
    } else if (/\bELIFECYCLE\b/.test(tail)) {
      note("是项目自己的脚本运行时出错了（pnpm 只是转发了它的退出码），看上面的输出。这台手机上脚本里只能用 node 和系统自带的命令。");
    }
  }
  return lines;
}

/** 装完之后：这次新带进来的包里有没有带二进制的。返回提示行。 */
export function reportBinaries(root, before) {
  const nodeModules = join(root, "node_modules");
  const after = installedPackages(nodeModules);
  const found = scanInstall(nodeModules, changedPackages(before, after));
  // 白名单里的包（native-rules.json 的 allowedNative）里那个安卓 arm64 的原生文件是核对过、特意留下的，
  // 不能再说「在手机上加载不了」；别的包照旧提示。
  return found
    .filter(({ pkg }) => allowedNativeRule(pkg, after.get(pkg) ?? "") === undefined)
    .map(({ pkg, file, kind }) =>
      `涂鸦zcode 提示：「${pkg}」里带有${kind === "native-addon" ? "要编译的源码" : "预编译的二进制"}（${file}），这是电脑上用的，在手机上加载不了；脚本里 require 它会失败。可以找纯 JS 的替代包。`,
    );
}

export async function main(argv, { cwd = process.cwd() } = {}) {
  if (!existsSync(CLI)) {
    await say(`pnpm 没装好：找不到 ${CLI}`);
    return 127;
  }
  const command = commandOf(argv);
  const installing = INSTALL_COMMANDS.has(command);
  const root = installing ? projectRoot(cwd) : cwd;
  if (installing) {
    const file = join(root, "pnpm-workspace.yaml");
    let text = null;
    try { text = readFileSync(file, "utf8"); } catch {}
    const keys = workspaceKeys();
    // 没自己配过下载源就用国内镜像。要写在这个文件里：pnpm 11 不认环境变量 npm_config_registry
    // （2026-12-06 实测，环境变量写了还是去官方源），只认 pnpm-workspace.yaml 里的 registry。
    if (!registryConfigured(root)) keys.registry = JSON.stringify(DEFAULT_REGISTRY);
    const next = withWorkspaceKeys(text, keys);
    if (next !== text) writeFileSync(file, next);
  }
  const env = environment(root);
  const before = installing ? installedPackages(join(root, "node_modules")) : null;
  const result = await run(argv, cwd, env);
  for (const line of explain(result, command)) await say(line);
  let code = result.code;
  if (installing && code === 0) {
    // 白名单里的原生包装完了要再核一遍（字节数 / sha256 / ELF）。对不上的包已经删掉了，这次安装算失败：
    // 让模型知道「装上了但不能用」，而不是留下一个加载时才出错的空壳。
    const problems = verifyAllowedNative(join(root, "node_modules"));
    for (const { reason, removed } of problems) {
      await say(`涂鸦zcode 说明：${reason}。${removed ? "已经把那个包删掉；" : ""}这次安装算失败，别直接用它。修法：删掉 node_modules 再 pnpm install。`);
    }
    if (problems.length > 0) code = 1;
    else for (const line of reportBinaries(root, before)) await say(line);
  }
  return code;
}

// import.meta.main：这个文件是不是被直接当入口运行的。不能用路径字符串比——安卓上 App 的目录有
// /data/user/0/<包名> 和 /data/data/<包名> 两种写法（前者是指向后者的符号链接），传进来的和解析出来的永远对不上
// （2026-12-06 在 P26 上踩到：函数调起来了，封装却什么都不做就返回 0）。
if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`pnpm 的封装出错：${error && error.stack ? error.stack : error}\n`);
      process.exit(1);
    },
  );
}
