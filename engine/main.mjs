#!/usr/bin/env node
// zcode-P26 引擎入口。App 在 :engine 进程里用
//   node --require <引擎目录>/android-env.cjs <引擎目录>/main.mjs
// 启动它。它做的事和官方 `zcode --web` 的启动器一样，只是服务端跑在当前进程里：
//
//   1. 选定回环端口和访问令牌。两者都固定：界面按「地址 + 端口」隔离本地存储，
//      每次启动都变的话界面设置会丢。
//   2. 用环境变量配置 ZCode 服务端（server/entry-http.js）：端口、默认工作区、访问令牌，
//      以及拉起智能体子进程用的命令 —— node 启动器 + agent/zcode.cjs app-server --stdio。
//   3. 起内置浏览器的桥（browser-bridge.mjs）：回环端口 + 令牌，连接信息一起写进状态文件。
//   4. 加载服务端。服务端开始监听后写状态文件，App 读到它再去连接。
//
// 环境变量由 App 的 EngineEnv 设置（在 main.mjs 之前已经生效）：
//   ZCODE_ENGINE_DIR   引擎目录（本文件所在目录）
//   ZCODE_STATUS_FILE  就绪后写入的状态文件路径（1.7.4 起是 files/run/private/engine-status.json，秘密目录；
//                      本进程读到之后会把给子进程的 ZCODE_STATUS_FILE 换成只含 browserBridge 的
//                      files/run/cli-status.json，模型命令里的 BuildTools CLI 要读它）
//   ZCODE_NODE_BIN     node 启动器（nativeLibraryDir/libdshnode.so）
//   HOME                工作目录与 ZCode 数据目录（~/.zcode）所在
// 另外读 ZCODE_APP_LANG（界面语言，zh-CN / en-US；没设就是中文）：引擎里回给设置页的文案按它取，见 engine/i18n/index.mjs。

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { startBrowserBridge } from "./browser-bridge.mjs";
import { startPythonBridge } from "./python-bridge.mjs";
import { LANGUAGE_ENV, languageFromEnv, setLanguage } from "./i18n/index.mjs";

const LOG = "[zcode-p26:engine]";
const log = (...args) => console.error(LOG, ...args);

const engineDir = process.env.ZCODE_ENGINE_DIR;
const statusFile = process.env.ZCODE_STATUS_FILE;
const nodeBin = process.env.ZCODE_NODE_BIN;
const home = process.env.HOME;
if (!engineDir || !statusFile || !nodeBin || !home) {
  log("missing environment:", { engineDir, statusFile, nodeBin, home });
  process.exit(2);
}

// 状态文件和访问令牌放在 files/run/private（秘密目录，模型那边读写都不许；见 file-guard.cjs 的 SECRET_ROOTS）。
// 状态路径是 .../files/run/private/engine-status.json，往上一级是 files/run。旧版本把 access-token 和
// engine-status.json 直接放在 files/run（受保护但可读），启动时迁走 / 清掉。
// CLI 设置页的管理令牌由界面进程写在同一秘密目录的 cli-admin-token 里，本进程启动时读一次就删（不走环境变量）。
const statusDir = dirname(statusFile);
const runDir = basename(statusDir) === "private" ? dirname(statusDir) : statusDir;
const cliStatusFile = join(runDir, "cli-status.json");
const legacyTokenFile = join(runDir, "access-token");
const legacyStatusFile = join(runDir, "engine-status.json");
// 模型命令里的 BuildTools CLI（engine/build-tools/cli.mjs，跑在受两层护栏的 Node 进程里）要读 browserBridge 的
// 端口和令牌去调界面装 App（zc install / run），读不了秘密目录。所以给子进程的 ZCODE_STATUS_FILE 指向这份只含
// browserBridge 的小文件（files/run 只拦写、读得到；browserBridge 的令牌本来也写在模型可读的 ~/.zcode/cli/config.json 里）。
// 完整状态（引擎访问令牌 + 各桥令牌）只写在秘密目录，给界面进程读。本进程在顶部已经用常量记下完整路径。
process.env.ZCODE_STATUS_FILE = cliStatusFile;

// 界面语言在启动时定下，后面起的服务（CLI 的管理接口、无线调试的接口）都用这一份：设置页的文案只在引擎启动时读一次语言，
// 所以切了界面语言要重启引擎才换得过来。没设 ZCODE_APP_LANG、或者不认识的值一律中文。
const uiLanguage = setLanguage(languageFromEnv());

const serverEntry = join(engineDir, "server", "entry-http.js");
const agentEntry = join(engineDir, "agent", "zcode.cjs");
const preload = join(engineDir, "android-env.cjs");
for (const file of [serverEntry, agentEntry, preload, nodeBin]) {
  if (!existsSync(file)) {
    log(`missing ${file}`);
    process.exit(2);
  }
}

/** 界面连接服务端用的固定端口；被占用时退回随机端口。 */
const PREFERRED_PORT = Number(process.env.ZCODE_P26_PORT || 42626);
const HOST = "127.0.0.1";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: HOST, port });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

async function pickPort() {
  const probe = createServer();
  const free = await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
  return free;
}

/** 删一个旧版本留下的运行时文件；不存在不算错。 */
function removeLegacyFile(file) {
  try {
    unlinkSync(file);
    return true;
  } catch (error) {
    if (error.code !== "ENOENT") log(`cannot remove ${file}:`, error.message);
    return false;
  }
}

/** 旧版本的 files/run/engine-status.json（里面有旧令牌 / 桥令牌）和它的半成品：启动时删掉，不留给模型读。 */
function cleanupLegacyStatus() {
  for (const file of [legacyStatusFile, `${legacyStatusFile}.tmp`]) {
    if (file === statusFile) continue;
    if (removeLegacyFile(file)) log(`removed the old status file at ${file}`);
  }
}

/**
 * CLI 设置页的管理令牌（1.6.7）：界面进程启动引擎之前写在秘密目录里（.../files/run/private/cli-admin-token，0600），
 * 不经过环境变量——环境变量会一直留在 /proc/<引擎进程>/environ 里（unsetenv 抹不掉），模型可能读到。
 * 读一次就把文件删掉，减少令牌在磁盘上的停留时间；文件不存在 / 读不到按空令牌处理（管理接口不可用），
 * 记一行日志，不拦引擎启动。
 */
function readCliAdminToken() {
  const file = join(statusDir, "cli-admin-token");
  let token = "";
  try {
    token = readFileSync(file, "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") {
      log(`no CLI admin token file at ${file}: the /cli management API will be unavailable`);
    } else {
      log(`cannot read the CLI admin token file at ${file} (${error.code || error.message}): the /cli management API will be unavailable`);
    }
  }
  // 读完立刻删掉（读失败也删，清残留）；删不掉只记日志，不拦启动。
  removeLegacyFile(file);
  return token;
}

/** NAS 的一次性启动状态：含期望 MCP 配置（含钥匙），读取后立刻删除；日志绝不带文件正文。 */
function readNasStartupState() {
  const file = join(statusDir, "nas-startup.json");
  let state = null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.active === "boolean" && typeof parsed.paired === "boolean") {
      const expectedMcp = parsed.expectedMcp && typeof parsed.expectedMcp === "object" && !Array.isArray(parsed.expectedMcp) ? parsed.expectedMcp : null;
      if ((!parsed.paired || expectedMcp) && (parsed.paired || !parsed.active)) {
        state = { active: parsed.active, paired: parsed.paired, expectedMcp };
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") log(`cannot read the NAS startup state (${error.code || "invalid JSON"}); using the non-secret switch baseline`);
  }
  removeLegacyFile(file);
  return state;
}

/** 访问令牌：同一个数据目录下保持不变，存在 App 私有目录的秘密子目录里（其它 App 和模型都读不到）。 */
function readOrCreateToken() {
  mkdirSync(statusDir, { recursive: true });
  const file = join(statusDir, "access-token");
  const dropLegacy = () => { if (legacyTokenFile !== file) removeLegacyFile(legacyTokenFile); };
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) { dropLegacy(); return existing; }
  } catch (error) {
    if (error.code !== "ENOENT") log("cannot read the access token:", error.message);
  }
  // 旧版本放在 files/run/access-token（模型能读）：先迁过来保留同一把令牌，再删掉旧文件。
  try {
    const legacy = readFileSync(legacyTokenFile, "utf8").trim();
    if (legacy.length >= 32) {
      writeFileSync(file, legacy, { mode: 0o600 });
      dropLegacy();
      log("migrated the access token from files/run/access-token into files/run/private");
      return legacy;
    }
  } catch (error) {
    if (error.code !== "ENOENT") log("cannot read the old access token:", error.message);
  }
  dropLegacy();
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

function writeStatus(status) {
  mkdirSync(statusDir, { recursive: true });
  const tmp = `${statusFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(status, null, 2));
  renameSync(tmp, statusFile);
}

/** 给模型侧 BuildTools CLI 看的那份（只含 browserBridge；完整状态留在秘密目录）。 */
function writeCliStatus(status) {
  mkdirSync(runDir, { recursive: true });
  const tmp = `${cliStatusFile}.tmp`;
  writeFileSync(tmp, JSON.stringify({ browserBridge: status.browserBridge }, null, 2), { mode: 0o600 });
  renameSync(tmp, cliStatusFile);
}

/**
 * 凭据加密密钥。ZCode 把 API Key、登录令牌等加密后存在 ~/.zcode/v2/credentials.json，密钥优先用操作系统的
 * 钥匙串；安卓没有它对应的模块（加载即失败），这时 ZCode 要求同目录下有一个仅本人可读（0600）、32 字节以上的
 * `credential-secret` 文件。首次启动时在这里创建；之后必须保持不变，否则已加密的数据解不开。
 */
function ensureCredentialSecret() {
  const dir = join(home, ".zcode", "v2");
  const file = join(dir, "credential-secret");
  try {
    if (statSync(file).size >= 32) return;
  } catch (error) {
    if (error.code !== "ENOENT") log("cannot read the credential secret:", error.message);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  log("created the credential secret");
}

async function main() {
  process.chdir(home);
  // CLI 管理令牌只从秘密目录里的文件读一次，读完立刻删除。环境变量那条路是旧版本用的：
  // 这里仍然删一次是防御——万一别处把令牌塞进环境，后面起的子进程也继承不到。
  const cliAdminToken = readCliAdminToken();
  const nasStartup = readNasStartupState();
  delete process.env.ZCODE_CLI_ADMIN_TOKEN;
  cleanupLegacyStatus();
  ensureCredentialSecret();
  let port = PREFERRED_PORT;
  if (await canConnect(port)) {
    log(`port ${port} is already in use; picking another one`);
    port = await pickPort();
  }
  const token = readOrCreateToken();
  const preloadArg = ["--require", preload];
  // 给 CLI 的 glibc 程序：安卓没有 /etc/resolv.conf，垫片要自己发 UDP DNS 查询（tools/native/glibc-shim.c）。
  // 用 Node 看到的系统 DNS，但过滤掉不可用的地址（安卓没有 /etc/resolv.conf 时 Node 会返回 127.0.0.1，
  // 还有 ::1、链路本地、0.0.0.0、空值等）；一个都不剩就不设，让垫片用它自己的缺省值（223.5.5.5）。
  try {
    const { getServers } = await import("node:dns");
    const isUsableIpv4Dns = (raw) => {
      if (typeof raw !== "string") return false;
      const text = raw.trim();
      const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/.exec(text);
      if (!match) return false;
      const octets = match.slice(1, 5).map(Number);
      if (octets.some((n) => n < 0 || n > 255)) return false;
      if (match[5] !== undefined) {
        const dnsPort = Number(match[5]);
        if (dnsPort < 1 || dnsPort > 65535) return false;
      }
      const [a, b] = octets;
      if (a === 0 || a === 127) return false;           // 0.0.0.0/8（未指定）、127.0.0.0/8（环回）
      if (a === 169 && b === 254) return false;         // 169.254.0.0/16（IPv4 链路本地）
      if (a >= 224) return false;                       // 多播与保留/广播段
      return true;
    };
    const servers = getServers().map((s) => (typeof s === "string" ? s.trim() : "")).filter(isUsableIpv4Dns);
    if (servers.length > 0) process.env.ZC_DNS = servers.join(",");
    else delete process.env.ZC_DNS;
  } catch {
    // 取不到就不设
  }

  // 与官方启动器（scripts/zcode-distribution/runner.mjs）给服务端的环境变量一致，
  // 只是不设网页静态目录（界面是原生的），并把智能体子进程的命令换成 node 启动器。
  Object.assign(process.env, {
    PORT: String(port),
    ZCODE_SERVER_HOST: HOST,
    ZCODE_SERVER_WORKSPACE: home,
    ZCODE_AGENT_SERVER_COMMAND: nodeBin,
    ZCODE_AGENT_SERVER_ARGS_JSON: JSON.stringify([...preloadArg, agentEntry, "app-server", "--stdio"]),
  });

  // 内置浏览器的桥要在加载服务端之前起来：它先把工具登记进 ZCode 的配置，智能体启动时才看得到。
  // 开关（「设置 → 浏览器控制」）在引擎启动时由环境变量给出，所以换开关要重启引擎。
  const browserBridge = await startBrowserBridge({
    home,
    nodeBin,
    engineDir,
    enabled: process.env.ZCODE_P26_BROWSER_ENABLED === "1",
    log,
  });

  // 内置 Python 的桥：和浏览器那条一样，先起来、先把 python_run 登记进 ZCode 的配置。
  // 真正的 Python 进程由界面进程绑着（:python），它连上这条桥来收命令。起不来就跳过（不影响 ZCode 本身启动）。
  let pythonBridge = { port: 0, token: "" };
  try {
    pythonBridge = await startPythonBridge({ home, nodeBin, engineDir, log });
  } catch (error) {
    log("python bridge failed:", error && error.stack ? error.stack : error);
  }

  // 对外无线调试（1.6.5）：工具在**引擎进程**里跑（钥匙不离开这个进程），模型经一条回环上的 MCP 接口调用
  // （engine/adbwifi/http.mjs）。接口和登记一直在：配没配对设备每次调用时才看（没配对就告诉用户去设置里配），
  // 所以在设置里配完马上能用、不用重启引擎。私钥用系统密钥库加密后存（adbwifi/keyvault.mjs，通道由 EngineService 给）。
  // 要在服务端启动之前登记——服务端一起来就读 MCP 配置。起不来就跳过（不影响 ZCode 本身启动），那时不登记。
  let adbwService = { port: 0, token: "" };
  try {
    if (process.env.ZCODE_ADBW_HOME) {
      const { createAdbwServer } = await import("./adbwifi/server.mjs");
      const { keyVaultFromEnv } = await import("./adbwifi/keyvault.mjs");
      const { startAdbwHttp } = await import("./adbwifi/http.mjs");
      const { registerAdbwServer } = await import("./adbwifi/register.mjs");
      // 本机路径的范围判定（1.6.8）：push / pull / install 的本机路径要过它——这三个工具跑在引擎进程里，不受两层护栏约束。
      // 拿不到判定函数就照实记一行：那三个工具会一律拒绝（判不了就不放）。
      const { borrowPathRules } = await import("./path-judge.mjs");
      const pathRules = borrowPathRules({ engineDir, env: process.env });
      if (!pathRules.rules) log(`adbw: the local path check is unavailable (${pathRules.error}): push / pull / install are refused`);
      const token = randomBytes(32).toString("hex");
      const service = await startAdbwHttp({
        server: createAdbwServer({ home: process.env.ZCODE_ADBW_HOME, vault: keyVaultFromEnv(), log, pathRules }),
        token,
        log,
      });
      registerAdbwServer({ home, url: service.url, token, log });
      adbwService = { port: service.port, token };
    }
  } catch (error) {
    log("adbw service failed:", error && error.stack ? error.stack : error);
  }

  // 密码箱（1.7.4）：网关在引擎进程里，只听 127.0.0.1 的回环 HTTP（随机端口 + 256 位令牌），只有存 / 列 / 删
  // 三个端点（没有读密码的端点）；每个请求都连界面进程的抽象套接字 zcode_vault（vault/gateway.mjs）。
  // 模型那一侧是 stdio 的 MCP（vault/agent-server.mjs，三个工具 vault_save / vault_list / vault_delete）。
  // 要在服务端启动之前登记——服务端一起来就读 MCP 配置。起不来就跳过，不影响 ZCode 本身启动。
  try {
    const { startVaultGateway } = await import("./vault/gateway.mjs");
    const { registerVaultServer } = await import("./vault/register.mjs");
    const service = await startVaultGateway({ log });
    registerVaultServer({ home, nodeBin, engineDir, port: service.port, token: service.token, log });
  } catch (error) {
    log("vault service failed:", error && error.stack ? error.stack : error);
  }

  // 媒体的桥（1.6.6）：真正的活在 :media 进程里（安卓的媒体 API），这里只转发。模型要用而它不在时，
  // 桥经界面连接发 start，界面再把 :media 绑起来（和 Python 那条一样：平时不跑，用到时才拉）。
  // 把引擎自己的环境传给它：每条命令在桥里过文件护栏，范围（ZCODE_P26_FILE_SCOPE）和 App 目录从环境里拿（见 media-bridge.mjs 的文件头）。
  let mediaBridge = { port: 0, token: "" };
  try {
    const { startMediaBridge } = await import("./media-bridge.mjs");
    mediaBridge = await startMediaBridge({ home, nodeBin, engineDir, env: process.env, log });
  } catch (error) {
    log("media bridge failed:", error && error.stack ? error.stack : error);
  }

  // CLI（1.6.7）：工具装在 App 私有目录里。模型那一侧是一个 stdio 的 MCP（engine/cli/agent-server.mjs，跑在智能体进程里，
  // cli_list / cli_run 和 1.7.4 的常驻服务三个工具 cli_serve / cli_stop / cli_services）；设置页的安装、删除、开关、换档走引擎
  // 里的管理接口（/cli/*，独立令牌，启动时从秘密目录的文件读一次、读完即删，只在引擎进程内存里）。随行技能在这里对账
  // （已装且开着才出现）。都要在服务端启动之前做完——服务端一起来就读 MCP 配置和技能目录。
  let cliService = { port: 0 };
  try {
    if (process.env.ZCODE_P26_APP_DIR && process.env.ZCODE_NATIVE_DIR) {
      const { startCliHttp } = await import("./cli/http.mjs");
      const { registerCliServer } = await import("./cli/server.mjs");
      const { prepareCliTools } = await import("./cli-tools.mjs");
      const { syncCliToolSkills } = await import("./cli/skills.mjs");
      const { startServeManager } = await import("./cli/serve.mjs");
      const appDir = process.env.ZCODE_P26_APP_DIR;
      const nativeDir = process.env.ZCODE_NATIVE_DIR;
      const service = await startCliHttp({
        appDir,
        engineDir,
        nativeDir,
        cacheDir: join(home, "cache"),
        adminToken: cliAdminToken,
        log,
      });
      cliService = { port: service.port };
      // 常驻 serve 的管理器（1.7.4）：要在 registerCliServer 之前启动——登记 MCP 时把它的回环端口和令牌写进
      // MCP 服务器配置的 env；启动时顺带把旧登记里的孤儿进程按 bootId / 启动时间 / pgrp / cmdline 核验、领养或清条目。
      // 起不来不影响 ZCode 本身启动（模型调 cli_serve / cli_stop / cli_services 会得到「管理器没有就绪」）。
      let serveService = null;
      try {
        serveService = await startServeManager({ appDir, engineDir, nativeDir, log });
      } catch (error) {
        log("cli serve manager failed:", error && error.stack ? error.stack : error);
      }
      // 1.7.5：一次性清掉工具家里的旧依赖。启动时只改名，删除由模块异步分批做；不拦引擎启动。
      try {
        const { cleanupLegacyCliHomes } = await import("./cli/home-cleanup.mjs");
        await cleanupLegacyCliHomes({
          appDir,
          log,
          isToolActive: (tool) => {
            try {
              return Boolean(
                serveService?.manager
                  ?.services?.()
                  .some((item) => item.tool === tool && item.state !== "stopped"),
              );
            } catch {
              return false;
            }
          },
        });
      } catch (error) {
        log("cli home cleanup failed:", error && error.stack ? error.stack : error);
      }
      registerCliServer({ home, nodeBin, engineDir, serve: serveService, log });
      try {
        prepareCliTools({ home, log });
      } catch (error) {
        log("cli shell functions failed:", error && error.message);
      }
      try {
        syncCliToolSkills({ appDir, engineDir, home, log });
      } catch (error) {
        log("cli tool skills reconcile failed:", error && error.stack ? error.stack : error);
      }
    }
  } catch (error) {
    log("cli service failed:", error && error.stack ? error.stack : error);
  }
  // CLI 管理令牌只在上面 startCliHttp 时用过一次，之后只留在服务的内存里（文件在启动时已经删了）：
  // 再从环境里删一次是防御（旧版本经环境变量传、或别处塞进来），后面起的子进程（git、技能、自检、智能体……）
  // 就继承不到它。服务端起来后还会再清一遍两把令牌。
  delete process.env.ZCODE_CLI_ADMIN_TOKEN;

  // 内置技能：NAS 是条件技能，不随全量安装无条件出现；其余十四份照常，退役清理不跳过。
  // 要在服务端启动之前做——智能体一开始会话就读技能目录。
  try {
    const { installBuiltinSkills } = await import("./builtin-skills.mjs");
    const installed = installBuiltinSkills({ home, engineDir, exclude: ["nas"], log: () => {} });
    log(`builtin skills: ${installed.map(skill => `${skill.name}${skill.changed ? " (installed)" : ""}`).join(", ")}`);
  } catch (error) {
    log("builtin skills failed:", error && error.stack ? error.stack : error);
  }
  // NAS 的 MCP 与技能一起按 App 当前配对对账。旧手动配置只在精确匹配当前配对时才属于 App，否则原样保留。
  try {
    const { reconcileNasState } = await import("./builtin-skills.mjs");
    if (!nasStartup) {
      // 不用半个交接文件配一个环境布尔猜状态；连接就绪后 App 会用完整偏好再做幂等对账。
      log("NAS reconcile skipped: no valid one-shot startup state");
    } else {
      if (process.env.ZCODE_NAS_ACTIVE !== undefined && (process.env.ZCODE_NAS_ACTIVE === "1") !== nasStartup.active) {
        log("NAS startup switch baseline differs; using the complete one-shot state");
      }
      const outcome = reconcileNasState({
        home,
        engineDir,
        active: nasStartup.active,
        expectedMcp: nasStartup.expectedMcp,
        log: () => {},
      });
      log(`NAS reconcile: active=${outcome.skill.keptUserSkill ? "user skill kept" : "App skill synced"}, MCP changed=${outcome.mcp.changed}`);
    }
  } catch (error) {
    log("NAS reconcile failed:", error && error.message ? error.message : error);
  }
  delete process.env.ZCODE_NAS_ACTIVE;
  // 原生护栏的规则文件（tools/native/guard.c 读它，见 guard-rules.cjs）：要在服务端启动之前写好——
  // 智能体一起来就可能跑命令。写不了不影响启动：原生那一层就只做命令底线和系统调用底线（日志里会说明）。
  try {
    const guardModule = await import("./guard-rules.cjs");
    const rulesFile = (guardModule.writeGuardRules || guardModule.default.writeGuardRules)({ engineDir, log });
    if (rulesFile) process.env.ZCODE_GUARD_RULES = rulesFile;
  } catch (error) {
    log("native guard rules failed:", error && error.message);
  }
  // 受控 GDB（1.7.5）：先起引擎进程里的 GDB broker（回环 HTTP + 随机令牌，在 guard 规则写好之后），
  // 再登记每个会话的 stdio MCP 代理。模型只向代理发指令；真正的 createGdbServer / GdbSession、写 files/run
  // 和 spawn GDB 都在本进程（:engine）里，不经模型侧文件护栏 / 原生护栏。代理把 pid+启动时间交给 broker，
  // broker 从 /proc/<pid>/cmdline 与 /proc/<pid>/cwd 核对身份并计算可信工作区，不信任请求里的路径。
  // GDB 和目标的环境由模块从零构造，缺专用沙箱规则或目标护栏规则时失败关闭；起不来不影响 ZCode 本身启动。
  let gdbBroker = null;
  try {
    const { startGdbBroker, registerGdbServer } = await import("./gdb/index.mjs");
    gdbBroker = await startGdbBroker({
      appDir: process.env.ZCODE_P26_APP_DIR,
      nativeDir: process.env.ZCODE_NATIVE_DIR,
      dataDirectory: process.env.ZCODE_GDB_DATA_DIR,
      guardRulesPath: process.env.ZCODE_GUARD_RULES,
      engineDir,
      nodeBin,
      env: process.env,
      log,
    });
    process.once("exit", () => {
      try {
        if (gdbBroker) gdbBroker.closeSync();
      } catch {
        // 退出路径
      }
    });
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
      process.once(signal, () => {
        try {
          if (gdbBroker) gdbBroker.closeSync();
        } catch {
          // 退出路径
        }
        process.exit(0);
      });
    }
    registerGdbServer({ home, nodeBin, engineDir, broker: gdbBroker, log });
  } catch (error) {
    log("gdb broker/registration failed:", error && error.stack ? error.stack : error);
    try {
      if (gdbBroker) gdbBroker.closeSync();
    } catch {
      // 启动失败路径
    }
    try {
      // 起不来就把旧登记整条清掉，不留一个指向失效服务的假工具。
      const { registerGdbServer } = await import("./gdb/index.mjs");
      registerGdbServer({ home, nodeBin, engineDir, log });
    } catch {
      // 清理旧登记尽力而为
    }
  }
  // 受控 PDB / JDB：与 GDB 同构的「每会话 stdio 代理 + :engine 回环 broker」。
  // 真正的会话、JDI helper、外置调试进程与 Python 桥调试客户端都在本进程（:engine）里；
  // 代理只按 /proc 校验身份与 cwd 后转发工具调用。broker 的 exitHook 在进程退出时同步 closeSync 回收全部子进程组。
  let debugBroker = null;
  try {
    const { syncExternalDebugHelpers } = await import("./debug-helpers.mjs");
    syncExternalDebugHelpers({ appDir: process.env.ZCODE_P26_APP_DIR, engineDir, log });
    const { startDebugBroker } = await import("./debug-broker.mjs");
    debugBroker = await startDebugBroker({
      appDir: process.env.ZCODE_P26_APP_DIR,
      nativeDir: process.env.ZCODE_NATIVE_DIR,
      engineDir,
      nodeBin,
      // 引擎内 broker 只需要 debug-mcp 角色的令牌；uiToken / worker token 均不交给 broker。
      pythonBridge: { port: pythonBridge.port, debugMcpToken: pythonBridge.debugMcpToken || "" },
      guardRulesPath: process.env.ZCODE_GUARD_RULES || undefined,
      env: process.env,
      log,
      exitHook: false,
    });
    // PDB/JDB broker 自己的独立退出与信号 closeSync（不依赖 GDB 是否起成功，也不依赖 exit 事件顺序）。
    const closeDebugOnExit = () => {
      try { debugBroker?.closeSync(); } catch { /* 退出路径尽力 */ }
    };
    process.once("exit", closeDebugOnExit);
    for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
      process.once(sig, () => {
        closeDebugOnExit();
        process.exit(0);
      });
    }
    const { registerPdbServer } = await import("./pdb/register.mjs");
    const { registerJdbServer } = await import("./jdb/register.mjs");
    registerPdbServer({ home, nodeBin, engineDir, broker: debugBroker, log });
    registerJdbServer({ home, nodeBin, engineDir, broker: debugBroker, log });
  } catch (error) {
    log("pdb/jdb broker or registration failed:", error && error.stack ? error.stack : error);
    try {
      if (debugBroker) debugBroker.closeSync();
    } catch {
      // 启动失败清理尽力而为
    }
    try {
      const { registerPdbServer } = await import("./pdb/register.mjs");
      const { registerJdbServer } = await import("./jdb/register.mjs");
      // 不带 broker 调用会把旧的假登记从配置里整条删掉（同时清免确认清单）。
      registerPdbServer({ home, nodeBin, engineDir, log });
      registerJdbServer({ home, nodeBin, engineDir, log });
    } catch {
      // 清理旧登记尽力而为
    }
  }
  // 受控 JS 调试器（1.7.8）：每会话 stdio MCP 进程自含控制器，不设独立 HTTP broker、
  // 不新增 TCP LISTEN，也不把 broker token 写进配置；失败时清掉旧登记并保留 disallowTools。
  try {
    const { registerJsServer } = await import("./js/register.mjs");
    registerJsServer({ home, nodeBin, engineDir, nativeDir: process.env.ZCODE_NATIVE_DIR, log });
  } catch (error) {
    log("js debugger registration failed:", error && error.stack ? error.stack : error);
    try {
      const { registerJsServer } = await import("./js/register.mjs");
      registerJsServer({ home, log });
    } catch {
      // 清理旧登记尽力而为
    }
  }
  // 终端网关（1.5.8）：界面里的终端页连它。开关、护栏、每一行输入的检查都在那个模块里（engine/terminal-gateway.mjs）。
  // 起不来不影响 ZCode 本身启动：终端页那边会显示「终端服务没起来」。
  let terminalGateway = { port: 0, token: "" };
  try {
    const { startTerminalGateway } = await import("./terminal-gateway.mjs");
    const { WebSocketServer } = await import("ws");
    terminalGateway = await startTerminalGateway({ engineDir, log, WebSocketServer });
  } catch (error) {
    log("terminal gateway failed:", error && error.stack ? error.stack : error);
  }

  // 在这台手机上编安卓 App 的准备：shell 函数、给模型的技能、签名密钥（见 build-tools.mjs）。
  // 要在服务端启动之前做——智能体第一次执行命令时就要能拿到这些函数，而生成密钥只能在还没有文件护栏的这个进程里做。
  try {
    const { prepareBuildTools } = await import("./build-tools.mjs");
    prepareBuildTools({ home, signingDir: process.env.ZCODE_SIGNING_DIR, log });
  } catch (error) {
    log("build tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // npm 包管理（pnpm）：模型命令里的 shell 函数（见 npm-tools.mjs）。同样要在服务端启动之前做——
  // 智能体第一次执行命令时生成的那份快照里就得有这个函数。
  try {
    const { prepareNpmTools } = await import("./npm-tools.mjs");
    prepareNpmTools({ home, log });
  } catch (error) {
    log("npm tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // sqlite3 命令（1.6.4）：模型命令里的 sqlite3 函数，最后落到引擎里的 sql-cli.mjs（用的是 Node 内置的 SQLite）。
  // 同样要在服务端启动之前做——智能体第一次执行命令时生成的那份快照里就得有这个函数。
  try {
    const { prepareSqlTools } = await import("./sql-tools.mjs");
    prepareSqlTools({ home, log });
  } catch (error) {
    log("sql tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // 「当前项目的缓存放哪」（project-tools.mjs 的 zc_project_cache，1.5.9）：go、cargo 这些按项目分缓存的函数都靠它。
  // 要在服务端启动之前做——模型的命令快照里就得有这个函数。它不属于哪个工具，所以没带 Go 的包也照装。
  try {
    const { prepareProjectTools } = await import("./project-tools.mjs");
    prepareProjectTools({ home, log });
  } catch (error) {
    log("project tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // Go（1.5.9）：模型命令里的 go / go-run / go-test 函数（见 go-tools.mjs）。同样要在服务端启动之前做。
  // 安装包里没带 Go 时（环境里没有 GOROOT）什么都不写。
  try {
    const { prepareGoTools } = await import("./go-tools.mjs");
    prepareGoTools({ home, log });
  } catch (error) {
    log("go tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // GCC（1.6.0）：模型命令里的 gcc / g++ / zc-run 函数（见 gcc-tools.mjs）。同样要在服务端启动之前做。
  // 函数照写；安装包里没带 GCC 时，执行 gcc / g++ 会明说没带（不要悄悄退回 TinyCC）。
  try {
    const { prepareGccTools } = await import("./gcc-tools.mjs");
    const prepared = prepareGccTools({ home, log });
    if (prepared?.env) Object.assign(process.env, prepared.env);
  } catch (error) {
    log("gcc tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // CMake / CTest / Ninja（1.7.6）：模型命令里的 cmake / ctest / ninja 函数（见 cmake-tools.mjs）。
  // 同样要在服务端启动之前做——必须在 GCC 之后（函数和工具链依赖 files/bin/zc-gcc / zc-g++、files/gcc/current）。
  try {
    const { prepareCmakeTools } = await import("./cmake-tools.mjs");
    const prepared = prepareCmakeTools({ home, log });
    if (prepared?.env) Object.assign(process.env, prepared.env);
  } catch (error) {
    log("cmake tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // protoc（1.7.x）：模型命令里的 protoc 函数（见 protoc-tools.mjs）。同样要在服务端启动之前做。
  // 函数照写；安装包里没带 protoc 时，执行 protoc 会明说没带。
  try {
    const { prepareProtocTools } = await import("./protoc-tools.mjs");
    prepareProtocTools({ home, log });
  } catch (error) {
    log("protoc tools preparation failed:", error && error.stack ? error.stack : error);
  }
  // Java / Kotlin / Gradle（1.6.0）：模型命令里的 java / javac / kotlinc / gradle 函数，和「项目级依赖」的下载安装
  // （见 java-tools.mjs、project-deps.mjs）。同样要在服务端启动之前做。
  try {
    const { prepareJavaTools } = await import("./java-tools.mjs");
    prepareJavaTools({ home, log });
  } catch (error) {
    log("java tools preparation failed:", error && error.stack ? error.stack : error);
  }

  // 文档（docx/xlsx/pptx/pdf/rtf/odt/epub，以及 GBK 文本）：登记成一个 MCP 服务——读取（read_document）和写完之后的自检。
  // 要在服务端启动之前登记，智能体起来时才看得到。
  try {
    const { registerDocumentsServer } = await import("./documents/register.mjs");
    registerDocumentsServer({ home, nodeBin, engineDir, log });
  } catch (error) {
    log("documents registration failed:", error && error.stack ? error.stack : error);
  }
  // git（1.6.2 起是真的 git 命令，不再是 MCP 工具）：补脚本的执行位、清掉旧版本登记的 zcode_git MCP 服务、
  // 把旧工具存的令牌迁过来、补默认配置和默认提交者身份。要在服务端启动之前做——服务端一起来就会读 MCP 配置、智能体一起来就可能跑 git。
  try {
    const { prepareGitTools } = await import("./git-tools.mjs");
    prepareGitTools({ home, engineDir, log });
  } catch (error) {
    log("git tools preparation failed:", error && error.stack ? error.stack : error);
  }

  // 访问令牌只在服务端启动时读一次（上游 upstream/ZCode/packages/server/src/entry-http.ts:20）。
  // 尽量晚才放进环境：这之前起的子进程（git 等）不会继承它；服务端开始监听之后马上删掉（见下）。
  process.env.ZCODE_SERVER_AUTH_TOKEN = token;
  log(`starting ZCode server (engine ${process.env.ZCODE_P26_ENGINE_VERSION || "dev"}, pid ${process.pid}, ui language ${uiLanguage} from ${LANGUAGE_ENV})`);
  await import(pathToFileURL(serverEntry).href);

  // 服务端开始监听后才告诉 App。最多等 60 秒；服务端启动失败时会设置退出码但不主动退出，这里替它结束进程。
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (await canConnect(port)) break;
    if (process.exitCode) {
      log(`the server failed to start (exit code ${process.exitCode})`);
      process.exit(process.exitCode);
    }
    if (Date.now() > deadline) {
      log("the server did not start listening within 60 s");
      process.exit(1);
    }
    await sleep(150);
  }

  // 服务端已经开始监听：entry-http 在启动时已经把 ZCODE_SERVER_AUTH_TOKEN 读进内存（它只在启动时读一次），
  // CLI 管理令牌也已经在启动时从秘密目录的文件读过并删掉、留在内存。这里再从本进程环境里删掉两把令牌——
  // 之后起的子进程（智能体、MCP、模型命令、诊断自检）的环境从 process.env 派生，因此都拿不到它们。
  delete process.env.ZCODE_SERVER_AUTH_TOKEN;
  delete process.env.ZCODE_CLI_ADMIN_TOKEN;

  const status = {
    pid: process.pid,
    host: HOST,
    port,
    token,
    url: `http://${HOST}:${port}`,
    wsUrl: `ws://${HOST}:${port}/ws/host`,
    startedAt: new Date().toISOString(),
    version: (process.env.ZCODE_P26_ZCODE_VERSION || process.env.ZCODE_P26_ENGINE_VERSION || "dev").replace(/^zcode\s+/, ""),
    // 内置浏览器的桥（说明见 browser-bridge.mjs）：界面进程拿它去连。
    browserBridge: { port: browserBridge.port, token: browserBridge.token },
    // 内置 Python 的桥（说明见 python-bridge.mjs）：界面进程拿它去绑 :python 服务。
    // token = uiToken（UI 桥客户端连 role=ui 用）；pythonWorkerToken 供界面进程拉普通 worker 用。
    // 完整状态只写秘密目录 engine-status.json（模型与 worker 护栏不可读），公开 cli-status.json 只带 browserBridge。
    pythonBridge: { port: pythonBridge.port, token: pythonBridge.token, pythonWorkerToken: pythonBridge.pythonWorkerToken || "" },
    // 无线调试在引擎里的接口（说明见 adbwifi/http.mjs）：设置页拿它去配对、忘记、看状态（/adbw/*）。
    adbw: { port: adbwService.port, token: adbwService.token },
    // 终端网关（说明见 terminal-gateway.mjs）：终端页拿它去连。
    terminalGateway: { port: terminalGateway.port, token: terminalGateway.token },
    // CLI（说明见 cli/http.mjs）：设置页拿它去装、删、开关、换档（1.6.7 起全在设置页；模型只有 cli_list / cli_run）。
    // 管理接口的端口（设置页用）。令牌不在这里：界面进程把它写在秘密目录的临时文件里，引擎启动时读一次即删，只在内存里。
    cli: { port: cliService.port },
    mediaBridge: { port: mediaBridge.port, token: mediaBridge.token },
  };
  // 完整状态写在秘密目录（files/run/private/engine-status.json）；另写一份只含 browserBridge 的给模型侧 BuildTools CLI。
  writeStatus(status);
  writeCliStatus(status);
  log(`ready: http://${HOST}:${port}`);
  // 诊断包的自检（files/diag.flag 存在时）：在 App 自己的进程里试一遍自带命令，结果写 files/logs/diag.log。
  try {
    const { runDiagnostics } = await import("./diag.mjs");
    await runDiagnostics({ engineDir, nodeBin });
  } catch (error) {
    log("diagnostics failed:", error && error.stack ? error.stack : error);
  }
}

main().catch((error) => {
  log("startup failed:", error && error.stack ? error.stack : error);
  process.exit(1);
});
