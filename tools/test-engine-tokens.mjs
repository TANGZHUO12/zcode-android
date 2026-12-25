#!/usr/bin/env node
// 验证 1.7.4 收口的引擎侧改动（离线，不需要手机）：
//   1. CLI 管理令牌走秘密目录里的临时文件 files/run/private/cli-admin-token：
//      引擎启动时读一次并立刻删除（服务端起来时文件已经不在），绝对不出现在
//      process.env / 子进程环境里；旧的环境变量 ZCODE_CLI_ADMIN_TOKEN 即使被塞进来也会被清掉。
//      文件不存在或读不到按空令牌处理、记一行日志、不拦启动。
//   2. 引擎启动后，智能体 / MCP / 模型命令 / 自检这些子进程的环境里不再有
//      ZCODE_SERVER_AUTH_TOKEN 和 ZCODE_CLI_ADMIN_TOKEN 两把令牌；但在删掉之前，
//      服务端启动时读到了访问令牌、CLI 管理接口拿到了管理令牌。
//   3. 访问令牌和 engine-status.json 写在 files/run/private（秘密目录），旧的
//      files/run/access-token 迁进来、旧的 files/run/engine-status.json 清掉；
//      给模型侧 BuildTools CLI 的 files/run/cli-status.json 只含 browserBridge。
//
//   source tools/env.sh && node tools/test-engine-tokens.mjs
//
// 用真的 engine/main.mjs，配一套假的引擎模块（服务端、桥、CLI 管理接口、自检、git 准备）。
'use strict'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const realMain = join(repo, 'engine', 'main.mjs')
const root = mkdtempSync(join(tmpdir(), 'zcode-engine-tokens-'))
const engineDir = join(root, 'engine')
const appDir = join(root, 'app')
const filesDir = join(appDir, 'files')
const home = join(filesDir, 'home')
const runDir = join(filesDir, 'run')
const privateDir = join(runDir, 'private')
const statusFile = join(privateDir, 'engine-status.json')
const cliAdminTokenFile = join(privateDir, 'cli-admin-token')
const nasStartupFile = join(privateDir, 'nas-startup.json')
const cliStatusFile = join(runDir, 'cli-status.json')
const recordDir = join(root, 'record')
const nativeDir = join(root, 'native')
for (const dir of [join(engineDir, 'server'), join(engineDir, 'agent'), join(engineDir, 'cli'), join(engineDir, 'i18n'), home, runDir, recordDir, nativeDir]) {
  mkdirSync(dir, { recursive: true })
}

/** 一个当前空闲的回环端口（避免撞上 42626 或别的测试）。 */
async function freePort() {
  return await new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(error => (error ? reject(error) : resolve(port)))
    })
  })
}

const write = (file, content) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

// 真的 main.mjs；其余模块是替身，只记录拿到的令牌 / 环境。
write(join(engineDir, 'main.mjs'), readFileSync(realMain, 'utf8'))
write(join(engineDir, 'agent', 'zcode.cjs'), '// agent entry\n')
write(join(engineDir, 'android-env.cjs'), '// preload\n')
write(join(engineDir, 'browser-bridge.mjs'), 'export function startBrowserBridge() { return Promise.resolve({ port: 42001, token: "browser-token-for-test" }); }\n')
write(join(engineDir, 'python-bridge.mjs'), 'export function startPythonBridge() { return Promise.resolve({ port: 42002, token: "python-token-for-test", uiToken: "python-token-for-test", pythonWorkerToken: "py-worker-token-for-test", debugMcpToken: "debug-mcp-token-for-test" }); }\n')
write(join(engineDir, 'i18n', 'index.mjs'), [
  'export const LANGUAGE_ENV = "ZCODE_APP_LANG";',
  'export const languageFromEnv = () => "zh-CN";',
  'export const setLanguage = value => value;',
  '',
].join('\n'))
write(join(engineDir, 'cli', 'http.mjs'), [
  'import { writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'export async function startCliHttp(options) {',
  '  writeFileSync(join(process.env.TEST_RECORD_DIR, "cli-env.json"), JSON.stringify({',
  '    adminToken: options.adminToken,',
  '    hasCliEnv: "ZCODE_CLI_ADMIN_TOKEN" in process.env,',
  '    cliEnvValue: process.env.ZCODE_CLI_ADMIN_TOKEN ?? null,',
  '  }));',
  '  return { port: 42003 };',
  '}',
  '',
].join('\n'))
write(join(engineDir, 'cli', 'server.mjs'), 'export function registerCliServer() {}\n')
// 1.7.4：常驻 serve 管理器在 startCliHttp / registerCliServer 之前启动（缺了它整个 CLI 块会被跳过）。
write(join(engineDir, 'cli', 'serve.mjs'), 'export async function startServeManager() { return null; }\n')
// 1.7.5：启动时的旧依赖清理（这个测试只关心令牌，不需要真的清）。
write(join(engineDir, 'cli', 'home-cleanup.mjs'), 'export async function cleanupLegacyCliHomes() {}\n')
write(join(engineDir, 'cli-tools.mjs'), 'export function prepareCliTools() {}\n')
// 受控 PDB/JDB broker 桩：记录收到的 pythonBridge 字段（必须只有 port + debugMcpToken），起一个真实监听保持进程不退；
// closeSync 只写同步标记并关监听。故意不提供 gdb/index.mjs（让 GDB broker import 失败），验证 PDB/JDB 信号回收独立于 GDB。
write(join(engineDir, 'debug-helpers.mjs'), 'export function syncExternalDebugHelpers() {}\n')
write(join(engineDir, 'debug-broker.mjs'), [
  'import net from "node:net";',
  'import { appendFileSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'export function startDebugBroker(opts) {',
  '  return new Promise((resolve) => {',
  '    const srv = net.createServer();',
  '    srv.listen(0, "127.0.0.1", () => {',
  '      writeFileSync(join(process.env.TEST_RECORD_DIR, "debug-broker-opts.json"), JSON.stringify({ pythonBridge: opts.pythonBridge, exitHook: opts.exitHook, guardRulesPath: opts.guardRulesPath ?? null }));',
  '      if (process.env.KEEP_DEBUG_BROKER_HANDLE !== "1") srv.unref();',
  '      writeFileSync(join(process.env.TEST_RECORD_DIR, "debug-broker-listening"), "1");',
  '      resolve({',
  '        port: srv.address().port,',
  '        closeSync: () => { appendFileSync(join(process.env.TEST_RECORD_DIR, "debug-close-events.log"), "closeSync\\n"); try { srv.close(); } catch {} },',
  '        close: async () => { appendFileSync(join(process.env.TEST_RECORD_DIR, "debug-close-events.log"), "close\\n"); try { srv.close(); } catch {} },',
  '      });',
  '    });',
  '  });',
  '}',
  '',
].join('\n'))
write(join(engineDir, 'pdb', 'register.mjs'), 'export function registerPdbServer() {}\n')
write(join(engineDir, 'jdb', 'register.mjs'), 'export function registerJdbServer() {}\n')

write(join(engineDir, 'cli', 'skills.mjs'), 'export function syncCliToolSkills() {}\n')
// NAS 启动对账不能因「模块没桩」而静默跳过：记录安装参数、完整一次性状态与文件删除时机。
write(join(engineDir, 'builtin-skills.mjs'), [
  'import { writeFileSync, existsSync } from "node:fs";',
  'import { join } from "node:path";',
  'export function installBuiltinSkills(options) {',
  '  writeFileSync(join(process.env.TEST_RECORD_DIR, "nas-install.json"), JSON.stringify({ exclude: options.exclude }));',
  '  return [];',
  '}',
  'export function reconcileNasState(options) {',
  '  writeFileSync(join(process.env.TEST_RECORD_DIR, "nas-reconcile.json"), JSON.stringify({',
  '    active: options.active, expectedMcp: options.expectedMcp,',
  '    startupFileStillThere: existsSync(process.env.TEST_NAS_STARTUP_FILE),',
  '    nasActiveEnv: process.env.ZCODE_NAS_ACTIVE ?? null,',
  '  }));',
  '  return { skill: { keptUserSkill: false }, mcp: { changed: true } };',
  '}',
  '',
].join('\n'))

// 服务端：模拟上游 entry-http.ts —— 先 await 一下再读 ZCODE_SERVER_AUTH_TOKEN，然后才开始监听。
write(join(engineDir, 'server', 'entry-http.js'), [
  'const fs = require("node:fs");',
  'const net = require("node:net");',
  'const path = require("node:path");',
  '(async () => {',
  '  await new Promise(resolve => setTimeout(resolve, 30));',
  '  const authToken = process.env.ZCODE_SERVER_AUTH_TOKEN || "";',
  '  const tokenFile = path.join(path.dirname(process.env.ZCODE_STATUS_FILE), "private", "cli-admin-token");',
  '  fs.writeFileSync(path.join(process.env.TEST_RECORD_DIR, "server-env.json"), JSON.stringify({',
  '    hasServer: "ZCODE_SERVER_AUTH_TOKEN" in process.env,',
  '    serverToken: authToken,',
  '    hasCliAtServerStart: "ZCODE_CLI_ADMIN_TOKEN" in process.env,',
  '    cliAdminTokenFileStillThere: fs.existsSync(tokenFile),',
  '    nasStartupFileStillThere: process.env.TEST_NAS_STARTUP_FILE ? fs.existsSync(process.env.TEST_NAS_STARTUP_FILE) : null,',
  '    nasTokenInEnv: Object.values(process.env).some(value => String(value).includes("nas-test-token-not-for-production")),',
  '    nasReconcileSeenAtServer: fs.existsSync(path.join(process.env.TEST_RECORD_DIR, "nas-reconcile.json")),',
  '  }));',
  '  const server = net.createServer(socket => socket.end());',
  '  server.unref();',
  '  server.listen(Number(process.env.PORT), "127.0.0.1");',
  '})();',
  '',
].join('\n'))

// git 准备：在服务端 import 之前（main.mjs 里 prepareGitTools 那一步）起一个子进程，确认那时候也没有令牌。
write(join(engineDir, 'git-tools.mjs'), [
  'import { spawnSync } from "node:child_process";',
  'import { writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'export function prepareGitTools() {',
  '  const code = `process.stdout.write(JSON.stringify({ hasServer: "ZCODE_SERVER_AUTH_TOKEN" in process.env, hasCli: "ZCODE_CLI_ADMIN_TOKEN" in process.env, nasActive: process.env.ZCODE_NAS_ACTIVE ?? null, nasTokenInEnv: Object.values(process.env).some(value => String(value).includes("nas-test-token-not-for-production")) }))`;',
  '  const result = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });',
  '  writeFileSync(join(process.env.TEST_RECORD_DIR, "pre-server-child-env.json"), result.stdout);',
  '}',
  '',
].join('\n'))

// 自检：服务端就绪、状态写完以后，main.mjs 还会起子进程（真实的是 diag.mjs）。
// 这里在子进程里看环境：两把令牌都应当已经不在（Node 子进程 + bash 子进程各看一次）。
write(join(engineDir, 'diag.mjs'), [
  'import { spawnSync } from "node:child_process";',
  'import { writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'export async function runDiagnostics() {',
  '  const code = `process.stdout.write(JSON.stringify({',
  '    hasServer: "ZCODE_SERVER_AUTH_TOKEN" in process.env,',
  '    hasCli: "ZCODE_CLI_ADMIN_TOKEN" in process.env,',
  '    serverValue: process.env.ZCODE_SERVER_AUTH_TOKEN ?? null,',
  '    cliValue: process.env.ZCODE_CLI_ADMIN_TOKEN ?? null,',
  '    statusFile: process.env.ZCODE_STATUS_FILE ?? null,',
  '    nasActive: process.env.ZCODE_NAS_ACTIVE ?? null,',
  '    nasTokenInEnv: Object.values(process.env).some(value => String(value).includes("nas-test-token-not-for-production")),',
  '  }))`;',
  '  const node = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });',
  '  const bash = spawnSync("/bin/bash", ["-c", \'printf "%s|%s" "${ZCODE_SERVER_AUTH_TOKEN:-}" "${ZCODE_CLI_ADMIN_TOKEN:-}"\'], { encoding: "utf8" });',
  '  writeFileSync(join(process.env.TEST_RECORD_DIR, "child-env.json"), JSON.stringify({',
  '    node: { status: node.status, stdout: node.stdout, stderr: node.stderr },',
  '    bash: { status: bash.status, stdout: bash.stdout, stderr: bash.stderr },',
  '  }));',
  '}',
  '',
].join('\n'))

const legacyToken = 'legacy-access-token-0123456789abcdef'
const adminToken = 'cli-admin-token-0123456789abcdef-0123456789'
const decoyAdminToken = 'env-decoy-token-0123456789abcdef-0123456789'
const nasExpectedMcp = { type: 'http', url: 'http://192.168.1.5:8787/mcp', headers: { Authorization: 'Bearer nas-test-token-not-for-production' }, timeoutMs: 90000 }
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

async function runEngine(extraEnv = {}) {
  for (const file of ['server-env.json', 'cli-env.json', 'pre-server-child-env.json', 'child-env.json', 'nas-install.json', 'nas-reconcile.json']) {
    rmSync(join(recordDir, file), { force: true })
  }
  const port = await freePort()
  const env = { ...process.env }
  delete env.ZCODE_SERVER_AUTH_TOKEN
  delete env.ZCODE_CLI_ADMIN_TOKEN
  Object.assign(env, {
    HOME: home,
    ZCODE_ENGINE_DIR: engineDir,
    ZCODE_STATUS_FILE: statusFile,
    ZCODE_NODE_BIN: process.execPath,
    ZCODE_P26_PORT: String(port),
    ZCODE_P26_APP_DIR: appDir,
    ZCODE_NATIVE_DIR: nativeDir,
    TEST_RECORD_DIR: recordDir,
    TEST_NAS_STARTUP_FILE: nasStartupFile,
  }, extraEnv)
  const result = spawnSync(process.execPath, [join(engineDir, 'main.mjs')], { encoding: 'utf8', env, timeout: 30_000 })
  assert.equal(result.signal, null, `engine 被信号结束：${result.stderr}`)
  assert.equal(result.status, 0, `engine 退出码 ${result.status}：\n${result.stdout}\n${result.stderr}`)
  return result
}

try {
  // ── 第一轮：旧版本留下的 files/run/access-token 和 files/run/engine-status.json 都在，
  //    CLI 管理令牌写在秘密目录的 cli-admin-token 里；同时故意往环境里塞一个假令牌，验证它被清掉且不生效。 ──
  write(join(runDir, 'access-token'), legacyToken)
  write(join(runDir, 'engine-status.json'), JSON.stringify({ pid: 1, token: 'old-engine-token', browserBridge: { port: 1, token: 'old-bridge-token' } }))
  write(cliAdminTokenFile, adminToken)
  write(nasStartupFile, JSON.stringify({ active: true, paired: true, expectedMcp: nasExpectedMcp }))

  const first = await runEngine({ ZCODE_CLI_ADMIN_TOKEN: decoyAdminToken, ZCODE_NAS_ACTIVE: '1' })

  // 1. 状态 / 令牌在秘密子目录里；旧的迁移 / 清理干净了；CLI 管理令牌文件读完即删。
  assert.equal(existsSync(statusFile), true, 'files/run/private/engine-status.json 应当写出来了')
  const status = readJson(statusFile)
  assert.ok(status.token.length >= 32, '访问令牌长度不对')
  assert.equal(readFileSync(join(privateDir, 'access-token'), 'utf8').trim(), legacyToken, '旧 access-token 应当迁进秘密目录并保持不变')
  assert.equal(existsSync(join(runDir, 'access-token')), false, '旧的 files/run/access-token 应当删掉')
  assert.equal(existsSync(join(runDir, 'engine-status.json')), false, '旧的 files/run/engine-status.json 应当删掉')
  assert.equal(status.browserBridge.port, 42001)
  assert.equal(status.browserBridge.token, 'browser-token-for-test')
  assert.equal(status.pythonBridge.token, 'python-token-for-test')
  assert.equal(status.pythonBridge.pythonWorkerToken, 'py-worker-token-for-test', '秘密状态文件带普通 worker 专属 token 供 UI 拉起普通 worker')
  assert.equal(JSON.stringify(status).includes('debug-mcp-token-for-test'), false, 'debugMcpToken 绝不写进任何状态文件')
  assert.equal(JSON.stringify(status).includes('debug-worker-token'), false)
  const brokerOpts = readJson(join(recordDir, 'debug-broker-opts.json'))
  assert.deepEqual(Object.keys(brokerOpts.pythonBridge).sort(), ['debugMcpToken', 'port'], '交给 broker 的桥信息只有 port 与 debugMcpToken（不给 uiToken/worker token）')
  assert.equal(brokerOpts.pythonBridge.debugMcpToken, 'debug-mcp-token-for-test')
  assert.equal(brokerOpts.exitHook, false, 'main.mjs 关闭 broker 自己的 exitHook，改用独立信号 closeSync')
  assert.equal(existsSync(cliAdminTokenFile), false, 'files/run/private/cli-admin-token 读完应当立刻删掉')

  assert.equal(first.stderr.includes(adminToken), false, '引擎日志里不该出现管理令牌')
  assert.equal(first.stderr.includes(decoyAdminToken), false, '引擎日志里不该出现环境变量里的假令牌')
  assert.equal(first.stdout.includes(adminToken), false)

  // 2. 服务端在删令牌之前读到了访问令牌；CLI 管理接口从文件拿到了管理令牌（不是环境变量里的假令牌）。
  const serverEnv = readJson(join(recordDir, 'server-env.json'))
  assert.equal(serverEnv.hasServer, true, '服务端启动时环境里应当还有访问令牌')
  assert.equal(serverEnv.serverToken, status.token, '服务端读到的访问令牌应当等于状态文件里的那一把')
  assert.equal(serverEnv.hasCliAtServerStart, false, '服务端启动时环境里不该有 ZCODE_CLI_ADMIN_TOKEN（防御性删除）')
  assert.equal(serverEnv.cliAdminTokenFileStillThere, false, '服务端 import 时管理令牌文件应当已经被删掉了')
  assert.equal(serverEnv.nasStartupFileStillThere, false, 'NAS 一次性状态必须在服务端启动前删除')
  assert.equal(serverEnv.nasTokenInEnv, false, 'NAS token 不得进入任何环境变量')
  assert.equal(serverEnv.nasReconcileSeenAtServer, true, 'NAS 对账必须早于服务端加载')
  const nasInstall = readJson(join(recordDir, 'nas-install.json'))
  assert.deepEqual(nasInstall.exclude, ['nas'], '全量内置技能安装必须排除条件技能 nas')
  const nasReconcile = readJson(join(recordDir, 'nas-reconcile.json'))
  assert.equal(nasReconcile.active, true)
  assert.deepEqual(nasReconcile.expectedMcp, nasExpectedMcp)
  assert.equal(nasReconcile.startupFileStillThere, false, '对账读取前一次性文件已删除')
  assert.equal(first.stderr.includes('nas-test-token-not-for-production'), false)
  assert.equal(first.stdout.includes('nas-test-token-not-for-production'), false)
  const cliEnv = readJson(join(recordDir, 'cli-env.json'))
  assert.equal(cliEnv.adminToken, adminToken, 'CLI 管理接口应当拿到文件里的管理令牌')
  assert.equal(cliEnv.hasCliEnv, false, 'CLI 管理接口启动时环境里不该有 ZCODE_CLI_ADMIN_TOKEN')
  assert.equal(cliEnv.cliEnvValue, null)

  // 3. 子进程环境：
  //    - 服务端 import 之前起的 git 子进程：两把都没有（访问令牌还没放进环境，CLI 令牌只走文件、环境变量也已清掉）。
  //    - 就绪后自检起的 Node 子进程和 bash 子进程：两把都没有。
  const preServer = readJson(join(recordDir, 'pre-server-child-env.json'))
  assert.equal(preServer.hasServer, false, '服务端 import 之前的子进程不该继承 ZCODE_SERVER_AUTH_TOKEN')
  assert.equal(preServer.hasCli, false, '服务端 import 之前的子进程不该继承 ZCODE_CLI_ADMIN_TOKEN')
  assert.equal(preServer.nasActive, null, '对账后子进程不继承 NAS 开关基线')
  assert.equal(preServer.nasTokenInEnv, false)

  const child = readJson(join(recordDir, 'child-env.json'))
  assert.equal(child.node.status, 0, child.node.stderr)
  const nodeEnv = JSON.parse(child.node.stdout)
  assert.equal(nodeEnv.hasServer, false, 'Node 子进程环境里不该有 ZCODE_SERVER_AUTH_TOKEN')
  assert.equal(nodeEnv.hasCli, false, 'Node 子进程环境里不该有 ZCODE_CLI_ADMIN_TOKEN')
  assert.equal(nodeEnv.serverValue, null)
  assert.equal(nodeEnv.cliValue, null)
  assert.equal(nodeEnv.nasActive, null)
  assert.equal(nodeEnv.nasTokenInEnv, false)
  assert.equal(nodeEnv.statusFile, cliStatusFile, '子进程拿到的 ZCODE_STATUS_FILE 应当指向只含 browserBridge 的 cli-status.json')
  assert.equal(child.bash.status, 0, child.bash.stderr)
  assert.equal(child.bash.stdout, '|', 'bash 子进程环境里也不该有这两把令牌')

  // 4. 给 BuildTools CLI 的 cli-status.json 只含 browserBridge；引擎访问令牌、其它桥的令牌都不在里面。
  assert.equal(existsSync(cliStatusFile), true, 'files/run/cli-status.json 应当写出来了')
  const cliStatus = readJson(cliStatusFile)
  assert.deepEqual(Object.keys(cliStatus), ['browserBridge'])
  assert.deepEqual(cliStatus.browserBridge, { port: 42001, token: 'browser-token-for-test' })
  const cliText = readFileSync(cliStatusFile, 'utf8')
  assert.equal(cliText.includes(status.token), false, 'cli-status.json 里不该有引擎访问令牌')
  assert.equal(cliText.includes('python-token-for-test'), false, 'cli-status.json 里不该有别的桥的令牌')
  assert.equal(cliText.includes('py-worker-token-for-test'), false, 'cli-status.json 不含普通 worker token')
  assert.equal(cliText.includes('debug-mcp-token-for-test'), false, 'cli-status.json 不含 debugMcpToken')

  // ── 第二轮：同一数据目录重启（每次启动都重新写管理令牌文件，又冒出一个假的旧文件） ──
  // 访问令牌保持不变；管理令牌仍然从文件交到 CLI 管理接口、文件随即删掉；旧的假文件被清掉。
  write(join(runDir, 'access-token'), 'attacker-token-0123456789abcdef-0123456789')
  write(join(runDir, 'engine-status.json'), '{"old":true}')
  write(cliAdminTokenFile, adminToken)
  rmSync(statusFile, { force: true })
  await runEngine()
  assert.equal(existsSync(nasStartupFile), false)
  assert.equal(existsSync(join(recordDir, 'nas-reconcile.json')), false, '缺一次性状态时不得用环境布尔单独半对账')
  assert.equal(readFileSync(join(privateDir, 'access-token'), 'utf8').trim(), legacyToken, '重启后访问令牌应当保持不变')
  assert.equal(existsSync(join(runDir, 'access-token')), false, '旧的 files/run/access-token 重启后也应当清掉')
  assert.equal(existsSync(join(runDir, 'engine-status.json')), false, '旧的 files/run/engine-status.json 重启后也应当清掉')
  assert.equal(existsSync(cliAdminTokenFile), false, '重启后管理令牌文件也应当读完即删')
  const restartedCli = readJson(join(recordDir, 'cli-env.json'))
  assert.equal(restartedCli.adminToken, adminToken, '重启后 CLI 管理接口应当仍拿到同一把管理令牌')
  assert.equal(restartedCli.hasCliEnv, false)
  const again = readJson(join(recordDir, 'child-env.json'))
  assert.equal(JSON.parse(again.node.stdout).hasServer, false)
  assert.equal(JSON.parse(again.node.stdout).hasCli, false)

  // ── 第三轮：管理令牌文件不存在（比如令牌为空，安卓侧删掉了残留） ──
  // 按空令牌处理、记一行日志、不拦启动；环境里即使有假令牌也不生效、不进子进程。
  rmSync(cliAdminTokenFile, { force: true })
  const missing = await runEngine({ ZCODE_CLI_ADMIN_TOKEN: decoyAdminToken })
  assert.equal(existsSync(statusFile), true, '没有管理令牌文件时引擎仍应当正常就绪')
  assert.equal(existsSync(cliAdminTokenFile), false)
  const missingCli = readJson(join(recordDir, 'cli-env.json'))
  assert.equal(missingCli.adminToken, '', '管理令牌文件不存在时应当按空令牌处理')
  assert.equal(missingCli.hasCliEnv, false, '环境变量里的假令牌也应当被清掉')
  assert.equal(missingCli.cliEnvValue, null)
  assert.match(missing.stderr, /no CLI admin token file/, '文件不存在时应当记一行日志')
  const missingChild = readJson(join(recordDir, 'child-env.json'))
  assert.equal(JSON.parse(missingChild.node.stdout).hasCli, false)
  assert.equal(missingChild.bash.stdout, '|')

  // ── 第四轮：管理令牌文件读不到（用一个同名目录模拟 EISDIR） ──
  // 同样按空令牌处理、记一行日志、不拦启动；删不掉也不崩。
  mkdirSync(cliAdminTokenFile, { recursive: true })
  const unreadable = await runEngine()
  assert.equal(existsSync(statusFile), true, '管理令牌文件读不到时引擎仍应当正常就绪')
  const unreadableCli = readJson(join(recordDir, 'cli-env.json'))
  assert.equal(unreadableCli.adminToken, '', '管理令牌文件读不到时应当按空令牌处理')
  assert.match(unreadable.stderr, /cannot read the CLI admin token file/, '文件读不到时应当记一行日志')
  rmSync(cliAdminTokenFile, { recursive: true, force: true })

  // ── 第五轮：真实 main.mjs 在 SIGTERM / SIGINT / SIGHUP 下独立调用 PDB/JDB broker.closeSync 并退出 0（GDB 模块缺失也不影响） ──
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    for (const f of ['debug-broker-listening', 'debug-close-events.log']) rmSync(join(recordDir, f), { force: true })
    const env = { ...process.env }
    delete env.ZCODE_SERVER_AUTH_TOKEN
    delete env.ZCODE_CLI_ADMIN_TOKEN
    Object.assign(env, {
      HOME: home, ZCODE_ENGINE_DIR: engineDir, ZCODE_STATUS_FILE: statusFile, ZCODE_NODE_BIN: process.execPath,
      ZCODE_P26_PORT: String(await freePort()), ZCODE_P26_APP_DIR: appDir, ZCODE_NATIVE_DIR: nativeDir,
      TEST_RECORD_DIR: recordDir, TEST_NAS_STARTUP_FILE: nasStartupFile, KEEP_DEBUG_BROKER_HANDLE: '1',
    })
    const child = spawn(process.execPath, [join(engineDir, 'main.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c) => { out += c.toString('utf8') })
    child.stderr.on('data', (c) => { out += c.toString('utf8') })
    try {
      const deadline = Date.now() + 10_000
      while (!existsSync(join(recordDir, 'debug-broker-listening'))) {
        if (Date.now() > deadline) throw new Error(`${sig}: engine 未拉起 debug broker：${out.slice(-800)}`)
        await new Promise((r) => setTimeout(r, 25))
      }
      // 等同步注册信号监听与退出 hook 完成
      await new Promise((r) => setTimeout(r, 300))
      const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
      child.kill(sig)
      const res = await Promise.race([
        exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`${sig}: engine 未在 5s 内退出`)), 5000)),
      ])
      assert.equal(res.signal, null, `${sig}: 应经处理器主动退出而非被信号强杀：${JSON.stringify(res)}；日志=${out.slice(-800)}`)
      assert.equal(res.code, 0, `${sig}: 退出码应为 0`)
      const events = readFileSync(join(recordDir, 'debug-close-events.log'), 'utf8').trim().split('\n').filter(Boolean)
      assert.ok(events.length >= 1 && events.every((e) => e === 'closeSync'), `${sig}: 退出路径必须调用 closeSync 而非异步 close：${JSON.stringify(events)}`)
    } finally {
      try { child.kill('SIGKILL') } catch {}
    }
  }

  console.log('ok：管理令牌走秘密目录文件、读完即删不进环境，状态/令牌在秘密子目录，全部通过')
} finally {
  rmSync(root, { recursive: true, force: true })
}
