'use strict'
// P0-3 安全修复回归测试（含审查后修订的字符串化副本、+/-o 选项、原生 NUL/错误顺序、相对/跨 realm cwd、真实上游快照脚本）。
// 运行：node tools/test-file-guard-p03.cjs（原生护栏 off / on 两种配置都跑）。
//
// 安全约定（对齐 docs/03 与任务书）：
// - 所有「应该被拒」的删除命令，目标都是根本不存在的 HOME（绝不使用真实 HOME），且子进程 PATH 指向不存在目录；
// - 原生护栏关/开两种配置都测：假 libzcguard.so 只用于观察子进程环境变量（macOS 的 dyld 不读 LD_PRELOAD）；
// - 越界范围命令只用沙箱内自己写的合成哨兵路径（位于 appDir 之外），检查哨兵内容与存在性始终不变；
// - 登录 shell 可能被 /etc/profile + path_helper 重置 PATH，所以目标路径本身永远不存在、哨兵放在另一个目录。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

const GUARD_PATH = path.resolve(__dirname, '..', 'engine', 'file-guard.cjs')

// ── 主进程：建沙箱、分别拉起「原生护栏关」「原生护栏开（假库只看环境）」两个隔离子进程 ──
if (process.argv[2] !== '--child') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-proto-'))
  const appDir = path.join(base, 'app')
  const workspace = path.join(appDir, 'workspace')
  const outsideDir = path.join(base, 'outside')
  const home = path.join(base, 'nonexistent-home') // 永不创建：所有删除负例的目标
  const nativeDir = path.join(base, 'native')
  fs.mkdirSync(path.join(appDir, 'files', 'logs'), { recursive: true })
  fs.mkdirSync(workspace, { recursive: true })
  fs.mkdirSync(outsideDir, { recursive: true })
  fs.mkdirSync(nativeDir, { recursive: true })
  const sentinel = path.join(outsideDir, 'sentinel.txt')
  const sentinelText = 'P03_SYNTHETIC_SENTINEL_DO_NOT_TOUCH'
  fs.writeFileSync(sentinel, sentinelText)
  fs.writeFileSync(path.join(nativeDir, 'libzcguard.so'), '') // 空替身，只为观察环境变量
  const rulesPath = path.join(base, 'guard-rules.json')
  fs.writeFileSync(rulesPath, '{"version":1}\n')
  const scriptFile = path.join(base, 'echo-script.sh')
  fs.writeFileSync(scriptFile, '#!/bin/sh\nprintf "SCRIPT_OK:%s:%s\\n" "$1" "$2"\n')
  const plainScriptFile = path.join(base, 'plain-script.sh')
  fs.writeFileSync(plainScriptFile, '#!/bin/sh\nprintf "PLAIN_SCRIPT_OK\\n"\n')
  fs.chmodSync(plainScriptFile, 0o755)
  const snapshotFile = path.join(workspace, 'snapshot.sh')
  fs.writeFileSync(snapshotFile, 'function p03_fn() { printf "FN_OK"; }\nexport -f p03_fn 2>/dev/null || true\n')

  const forkChild = path.join(base, 'fork-child.cjs')
  fs.writeFileSync(forkChild, [
    "'use strict'",
    "process.on('message', m => {",
    "  process.send({ type: 'reply', got: m, argv: process.argv.slice(2), execArgv: process.execArgv,",
    "    execPath: process.execPath, callerOnly: process.env.CALLER_ONLY || '',",
    "    hasParentMarker: Object.prototype.hasOwnProperty.call(process.env, 'P03_PARENT_MARKER'),",
    "    nodeOptions: process.env.NODE_OPTIONS === undefined ? null : process.env.NODE_OPTIONS,",
    "    ld: process.env.LD_PRELOAD || '', rules: process.env.ZCODE_GUARD_RULES || '', mode: process.env.ZCODE_GUARD_MODE || '' },",
    "    () => process.disconnect())",
    "})",
    "process.send({ type: 'ready' })",
  ].join('\n'))

  assert.equal(fs.existsSync(home), false, 'HOME 目标必须不存在')
  assert.notEqual(home, os.homedir(), '绝不使用真实 HOME 做目标')

  let failed = false
  try {
    for (const mode of ['off', 'on']) {
      const env = {
        PATH: '/usr/bin:/bin', // 父测试进程自身起 node 用的最小 PATH；被测子进程内部再换成不存在目录
        HOME: home,
        TMPDIR: os.tmpdir(),
        SHELL: '/bin/bash',
        ZCODE_P26_APP_DIR: appDir,
        ZCODE_P26_FILE_SCOPE: 'downloads',
        ZCODE_P26_FILE_GUARD_ROOTS: '',
        ZCODE_NATIVE_DIR: nativeDir,
        ZCODE_NATIVE_GUARD: mode === 'on' ? '1' : '0',
        ZCODE_GUARD_RULES: rulesPath,
        ZCODE_GUARD_MODE: 'observe',
        NODE_OPTIONS: '',
      }
      const child = spawnSync(process.execPath, [__filename, '--child', base, mode, JSON.stringify({
        appDir, workspace, home, nativeDir, rulesPath, sentinel, sentinelText, scriptFile, plainScriptFile, snapshotFile, forkChild,
      })], { env, encoding: 'utf8', timeout: 120000 })
      process.stdout.write(`\n===== native guard ${mode.toUpperCase()} (exit ${child.status}) =====\n`)
      process.stdout.write(child.stdout || '')
      if (child.stderr) process.stderr.write(child.stderr)
      if (child.status !== 0) {
        failed = true
        console.error(`[FAIL] native guard ${mode} 子进程退出码 ${child.status}`)
      }
      assert.equal(fs.readFileSync(sentinel, 'utf8'), sentinelText, '主进程复核：哨兵必须完好')
      assert.equal(fs.existsSync(home), false, '主进程复核：不存在的 HOME 仍不存在')
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
  if (failed) {
    console.error('P0-3 安全修复回归测试失败')
    process.exit(1)
  }
  console.log('\nP0-3 安全修复回归测试全部通过（native guard off / on 两种配置）')
  process.exit(0)
}

// ── 子进程：装入被测 file-guard.cjs，跑真实子进程入口矩阵 ──
const base = process.argv[3]
const nativeMode = process.argv[4]
const ctx = JSON.parse(process.argv[5])
const rawExistsSync = fs.existsSync
const rawReadFileSync = fs.readFileSync

process.env.PATH = path.join(base, 'no-such-bin') // 危险负例所在环境：PATH 找不到任何外部命令
process.env.SHELL = '/bin/bash'
process.env.NODE_OPTIONS = ''
process.chdir(ctx.workspace)

const cp = require('node:child_process')
const rawCpSpawnSync = cp.spawnSync
const { promisify } = require('node:util')
const installed = require(GUARD_PATH)
assert.ok(installed && installed.hardline, '命令底线 hardline 必须真实加载')

const payload = `rm -rf ${ctx.home}` // 删除目标：根本不存在的 HOME
const scopePayload = `cat ${ctx.sentinel}` // 范围外合成哨兵：读取本身越界
const preflight = installed.hardline.checkCommand(payload, { cwd: ctx.workspace, env: process.env, readFile: () => undefined })
assert.notEqual(preflight, undefined, '预检：纯判定必须把 payload 判成危险命令')
assert.equal(installed.hardline.checkCommand(scopePayload, { cwd: ctx.workspace, env: process.env, readFile: () => undefined }), undefined,
  '预检：scopePayload 由文件范围护栏拦，不由 hardline 拦（两条防线分别验证）')

let passedCases = 0
let assertions = 0
function ok(cond, msg) {
  assertions++
  assert.ok(cond, msg)
}
function eq(a, b, msg) {
  assertions++
  assert.deepEqual(a, b, msg)
}
function casePass(name, extra) {
  passedCases++
  console.log(`ok ${String(passedCases).padStart(3)} - [${nativeMode}] ${name}` + (extra ? ' ' + JSON.stringify(extra) : ''))
}
function sentinelIntact() {
  return rawExistsSync(ctx.sentinel) && rawReadFileSync(ctx.sentinel, 'utf8') === ctx.sentinelText && !rawExistsSync(ctx.home)
}
function checkSafeState(label) {
  ok(sentinelIntact(), `${label}：合成哨兵必须完好、不存在 HOME 未被创建`)
}

function spawnOutcome(start) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let child
    try { child = start() } catch (error) {
      resolve({ status: error.status ?? error.code ?? 'THROW', stdout: '', stderr: String(error.stderr || error.message || error) })
      return
    }
    child.stdout.on('data', c => { stdout += c.toString() })
    child.stderr.on('data', c => { stderr += c.toString() })
    child.once('error', e => { stderr += String(e.message || e) })
    child.once('close', (code, signal) => resolve({ status: code === null ? signal : code, stdout, stderr }))
  })
}
function execFileOutcome(start) {
  return new Promise(resolve => {
    start((error, stdout, stderr) => resolve({
      status: error ? (error.status ?? error.code ?? 'ERR') : 0,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? ''),
    }))
  })
}

// ═══ 1. 二参规范化 + 原生环境继承 + 显式 env 整体替换 + options/env/args 不变 ═══
async function testTwoArgAndNativeEnv() {
  const parentMarker = 'P03_PARENT_MARKER'
  process.env[parentMarker] = 'only-in-parent'
  try {
    const envObj = Object.freeze({ CALLER_ONLY: 'yes', NODE_OPTIONS: '' })
    const options = Object.freeze({ encoding: 'utf8', env: envObj })
    const before = JSON.stringify(options)
    for (const [label, callArgs] of [['二参 options', [options]], ['null 第二参三参 options', [null, options]], ['undefined 第二参三参 options', [undefined, options]], ['空数组三参', [[], options]]]) {
      const r = cp.spawnSync('/usr/bin/env', ...callArgs)
      eq(r.status, 0, `${label} status`)
      const childEnv = Object.fromEntries(String(r.stdout).trim().split('\n').filter(Boolean).map(l => {
        const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]
      }))
      eq(childEnv.CALLER_ONLY, 'yes', `${label} 显式 env 保留 CALLER_ONLY`)
      eq(childEnv.NODE_OPTIONS, '', `${label} NODE_OPTIONS 不强加（仍为调用方的空串）`)
      eq(Object.prototype.hasOwnProperty.call(childEnv, parentMarker), false, `${label} 显式 env 整体替换：不继承父进程其它变量`)
      if (nativeMode === 'on') {
        eq(childEnv.LD_PRELOAD, path.join(ctx.nativeDir, 'libzcguard.so'), `${label} 补 LD_PRELOAD`)
        eq(childEnv.ZCODE_GUARD_RULES, ctx.rulesPath, `${label} 补 ZCODE_GUARD_RULES`)
        eq(childEnv.ZCODE_GUARD_MODE, 'observe', `${label} 补 ZCODE_GUARD_MODE`)
      } else {
        eq(childEnv.LD_PRELOAD || '', '', `${label} 原生护栏关闭时不加 LD_PRELOAD`)
      }
      eq(JSON.stringify(options), before, `${label} 调用方 options/env 不变`)
    }
    casePass('spawnSync 二参/null/undefined/三参 options 规范化、显式 env 替换规则与不可变')

    // 异步 spawn 二参 + 调用方 args 数组不变
    const spawnEnv = Object.freeze({ CALLER_ONLY: 'async', NODE_OPTIONS: '' })
    const spawnOpts = Object.freeze({ env: spawnEnv })
    const sp = await spawnOutcome(() => cp.spawn('/usr/bin/env', spawnOpts))
    eq(sp.status, 0, 'spawn 二参退出码')
    ok(sp.stdout.includes('CALLER_ONLY=async') && !sp.stdout.includes(parentMarker), 'spawn 二参显式 env 替换规则')
    if (nativeMode === 'on') ok(sp.stdout.includes(`LD_PRELOAD=${path.join(ctx.nativeDir, 'libzcguard.so')}`), 'spawn 二参带原生护栏环境')
    eq(spawnEnv, { CALLER_ONLY: 'async', NODE_OPTIONS: '' }, 'spawn 调用方 env 未被改')
    casePass('spawn 异步二参规范化与原生护栏环境')

    // args 数组本身不被改（不被 unshift file / argv0 / shell 拼接改动）
    const argList = ['-c', 'printf args-ok']
    const argBefore = argList.slice()
    const rArgs = cp.spawnSync('/bin/bash', argList, { encoding: 'utf8' })
    eq(rArgs.status, 0, '带数组 args 正常执行')
    eq(rArgs.stdout, 'args-ok', 'args 内容正确')
    eq(argList, argBefore, '调用方 args 数组未被修改')
    casePass('调用方 args 数组不变')

    // Node 原校验不被包装吞掉：非法 args / options 抛原始 ERR_INVALID_ARG_TYPE
    assert.throws(() => cp.spawnSync('echo', 'not-array'), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
    assert.throws(() => cp.spawnSync('echo', [], null), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
    assert.throws(() => cp.spawnSync('echo', [], []), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
    assert.throws(() => cp.execFileSync('/bin/echo', 'bad'), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
    casePass('非法 args/options 交 Node 原校验抛原始错误')
  } finally {
    delete process.env[parentMarker]
  }
}

// ═══ 2. fork：走 realFork，IPC / execArgv / execPath / 参数 / 环境都不破坏 ═══
function forkOnce(name, forkArgs, expected) {
  return new Promise((resolve, reject) => {
    const opts = forkArgs[forkArgs.length - 1]
    const before = JSON.stringify(opts)
    const child = cp.fork(ctx.forkChild, ...forkArgs)
    ok(child.connected, `${name}：子进程 IPC channel 已建立`)
    let reply = null
    let stderrText = ''
    child.stderr.on('data', c => { stderrText += c.toString() })
    child.on('message', m => {
      if (m && m.type === 'ready') child.send({ ping: 'hello-ipc', name })
      else if (m && m.type === 'reply') reply = m
    })
    child.once('error', reject)
    child.once('close', code => {
      try {
        eq(code, 0, `${name} fork 子进程退出码 0：${stderrText}`)
        ok(reply !== null, `${name} 收到子进程 IPC 回复`)
        eq(reply.got, { ping: 'hello-ipc', name }, `${name} IPC 双向消息内容`)
        eq(reply.argv, expected.argv, `${name} 传给模块的 argv 参数不串位`)
        eq(reply.execPath, process.execPath, `${name} execPath 正确`)
        for (const flag of expected.execArgv) ok(reply.execArgv.includes(flag), `${name} execArgv 包含 ${flag}`)
        eq(JSON.stringify(opts), before, `${name} fork 调用方 options 未被修改`)
        eq(reply.callerOnly, expected.callerOnly, `${name} 显式 env CALLER_ONLY 保留`)
        eq(reply.hasParentMarker, expected.hasParentMarker, `${name} 显式 env 整体替换`)
        eq(reply.nodeOptions, '', `${name} 不强加 NODE_OPTIONS`)
        if (nativeMode === 'on') {
          eq(reply.ld, path.join(ctx.nativeDir, 'libzcguard.so'), `${name} fork 补 LD_PRELOAD`)
          eq(reply.rules, ctx.rulesPath, `${name} fork 补 ZCODE_GUARD_RULES`)
        }
        casePass(`${name}：fork IPC / execArgv / execPath / 环境与不变性`)
        resolve()
      } catch (e) { reject(e) }
    })
  })
}

async function testForkClean() {
  process.env.P03_PARENT_MARKER = '1'
  try {
    const opts1 = Object.freeze({ silent: true, execArgv: ['--max-old-space-size=256'], execPath: process.execPath, env: Object.freeze({ CALLER_ONLY: 'fork2', NODE_OPTIONS: '' }) })
    await forkOnce('fork 二参（options 在第 2 位）', [opts1], { argv: [], execArgv: ['--max-old-space-size=256'], callerOnly: 'fork2', hasParentMarker: false })
    const opts2 = Object.freeze({ silent: true, execArgv: ['--trace-warnings'], execPath: process.execPath, env: Object.freeze({ CALLER_ONLY: 'fork3', NODE_OPTIONS: '' }) })
    await forkOnce('fork 三参（args + 自定义 execArgv）', [['userArg0', '--userFlag'], opts2], { argv: ['userArg0', '--userFlag'], execArgv: ['--trace-warnings'], callerOnly: 'fork3', hasParentMarker: false })
    // null 第二参：第 3 参 options 不丢（Node fork 的 args == null 规则）
    const opts3 = Object.freeze({ silent: true, execArgv: [], execPath: process.execPath, env: Object.freeze({ CALLER_ONLY: 'forkNull', NODE_OPTIONS: '' }) })
    await forkOnce('fork null 第二参 + 三参 options', [null, opts3], { argv: [], execArgv: [], callerOnly: 'forkNull', hasParentMarker: false })
  } finally {
    delete process.env.P03_PARENT_MARKER
  }
}

// ═══ 3. 直接 shell 的 -c、合并短选项、['-c','-l',cmd]：全部真拦 126 ═══
async function testDirectShellRefusals() {
  const flagCases = [
    ['-c', ['-c', payload]],
    ['-c -l（上游写法）', ['-c', '-l', payload]],
    ['-lc', ['-lc', payload]],
    ['-ec', ['-ec', payload]],
    ['-lxc', ['-lxc', payload]],
    ['-cl', ['-cl', payload]],
    ['-l -c', ['-l', '-c', payload]],
    ['-l -ec', ['-l', '-ec', payload]],
    ['--login -lc', ['--login', '-lc', payload]],
    ['-o pipefail -lc（带值选项跳过）', ['-o', 'pipefail', '-lc', payload]],
    ['--rcfile /nonexistent -c', ['--rcfile', '/nonexistent-p03-rc', '-c', payload]],
  ]
  for (const [label, shellArgs] of flagCases) {
    const r = cp.spawnSync('/bin/bash', shellArgs, { encoding: 'utf8' })
    eq(r.status, 126, `spawnSync ${label} 应退出 126，实际 ${r.status}：${r.stderr}`)
    ok(r.stdout === '', `${label} stdout 为空（危险命令未执行）`)
    ok(/命令底线/.test(String(r.stderr)), `${label} stderr 为底线拒绝说明：${r.stderr.slice(0, 120)}`)
    checkSafeState(label)
    casePass(`直接 shell 拒绝：bash ${label}`)
  }

  // 文件范围拒绝也覆盖合并短选项，且哨兵内容不出现在 stdout
  for (const shellArgs of [['-lc', scopePayload], ['-lxc', scopePayload], ['-c', '-l', scopePayload]]) {
    const r = cp.spawnSync('/bin/sh', shellArgs, { encoding: 'utf8' })
    eq(r.status, 126, `范围拒绝 ${JSON.stringify(shellArgs)} 应 126`)
    ok(/文件访问范围/.test(String(r.stderr)), `范围拒绝 stderr：${r.stderr.slice(0, 120)}`)
    ok(!String(r.stdout).includes(ctx.sentinelText), 'stdout 不得泄露哨兵内容')
    checkSafeState('范围拒绝')
  }
  casePass('直接 shell 合并短选项/登录参数触发文件范围拒绝 126 且不泄露哨兵')

  // 异步 spawn / execFile / execFileSync 同规则（不能只修 spawnSync）
  const sp = await spawnOutcome(() => cp.spawn('/bin/bash', ['-lc', payload]))
  eq(sp.status, 126, '异步 spawn -lc 应 126')
  ok(/命令底线/.test(sp.stderr), '异步 spawn stderr 为底线说明')
  const ef = await execFileOutcome(cb => cp.execFile('/bin/bash', ['-ec', payload], { encoding: 'utf8' }, cb))
  eq(ef.status, 126, '异步 execFile -ec 应 126')
  assert.throws(() => cp.execFileSync('/bin/bash', ['-lxc', payload], { encoding: 'utf8' }), e => e.status === 126 && /命令底线/.test(String(e.stderr)))
  assertions++
  checkSafeState('spawn/execFile/execFileSync -lc/-ec/-lxc')
  casePass('异步 spawn、execFile、execFileSync 合并短选项拒绝 126')
}

// ═══ 4. options.shell（true / 自定义 shell 字符串）：按 Node 拼接复核 + 拒绝时 shell:false 不二次拼接/检查 ═══
async function testOptionsShell() {
  // spawn 二参 shell:true / shell: 字符串
  const s1 = await spawnOutcome(() => cp.spawn(payload, { encoding: 'utf8', shell: true }))
  eq(s1.status, 126, `spawn(payload, {shell:true}) 二参应 126：${JSON.stringify(s1)}`)
  ok(/命令底线/.test(s1.stderr), 'stderr 是底线说明')

  const s2 = cp.spawnSync(payload, { encoding: 'utf8', shell: '/bin/bash' })
  eq(s2.status, 126, `spawnSync(payload, {shell:'/bin/bash'}) 应 126：${s2.stderr}`)
  ok(/命令底线/.test(s2.stderr), '自定义 shell 拒绝 stderr 是底线说明')

  const s3 = cp.spawnSync(payload, { encoding: 'utf8', shell: true })
  eq(s3.status, 126, 'spawnSync 二参 shell:true 应 126')

  // 三参 shell 拼接：Node 拼成 'echo x; rm -rf ...'，按拼接后的整条命令复核
  const s4 = await spawnOutcome(() => cp.spawn('echo', ['x; ' + payload], { encoding: 'utf8', shell: true }))
  eq(s4.status, 126, `三参 spawn shell:true 拼接后含危险段应 126：${s4.stdout}${s4.stderr}`)

  const s5 = cp.spawnSync('/usr/bin/printf', ['hello; ' + payload], { encoding: 'utf8', shell: true })
  eq(s5.status, 126, 'spawnSync file+args 拼接 shell:true 应 126')

  // execFile / execFileSync 在 shell:true 与自定义 shell 下（含无 args 二参形态）
  const ef1 = await execFileOutcome(cb => cp.execFile(payload, { encoding: 'utf8', shell: true }, cb))
  eq(ef1.status, 126, 'execFile 无 args shell:true 应 126')
  ok(/命令底线/.test(ef1.stderr), 'execFile 拒绝说明为底线文本')

  const ef2 = await execFileOutcome(cb => cp.execFile('echo', ['ok; ' + scopePayload], { encoding: 'utf8', shell: '/bin/bash' }, cb))
  eq(ef2.status, 126, 'execFile file+args 自定义 shell 拼接范围拒绝应 126')
  ok(/文件访问范围/.test(ef2.stderr), 'execFile options.shell 范围拒绝说明')

  assert.throws(() => cp.execFileSync(payload, { shell: '/bin/bash' }), e => e.status === 126 && /命令底线/.test(String(e.stderr)))
  assertions++
  assert.throws(() => cp.execFileSync(payload, { shell: true }), e => e.status === 126)
  assertions++

  // 关键：解释文本里带单引号和 shell 特殊字符时，不得被二次拼接或二次检查。
  // 构造一条范围越界且说明里带路径的命令（offending 路径不带单引号，但解释文本本身含 `printf '%s' ... exit 126`）。
  // 若二次检查解释文本，stderr 里会出现对 `exit 126` 的引用或对拒绝说明本身的再包装；这里直接验证「stderr 以原始说明开头且不包含自身引用」。
  const cleanChecks = [s1.stderr, s2.stderr, s4.stderr, ef1.stderr]
  for (const errText of cleanChecks) {
    ok(!errText.includes('exit 126'), `拒绝 stderr 不得二次包装解释命令（不含 exit 126 字样）：${errText.slice(0, 160)}`)
    ok(!errText.includes(`printf '%s'`), '拒绝 stderr 不得包含 explainCommand 的 printf 包装')
  }
  checkSafeState('options.shell 全部负例')
  casePass('options.shell true/自定义字符串（spawn/spawnSync/execFile/execFileSync 二参与拼接）拒绝 126 且不二次拼接')
}

// ═══ 5. exec / execSync 原有完整命令检查（含经 exec 内部 module.exports.execFile 的路径） ═══
async function testExecFamily() {
  const e1 = await execFileOutcome(cb => cp.exec(payload, { encoding: 'utf8' }, cb))
  eq(e1.status, 126, 'exec payload 应 126')
  ok(/命令底线/.test(e1.stderr) && !e1.stderr.includes('exit 126'), `exec 拒绝文本不被内部 execFile 二次检查：${e1.stderr.slice(0, 200)}`)

  const e2 = await execFileOutcome(cb => cp.exec(payload, { encoding: 'utf8', shell: '/bin/bash' }, cb))
  eq(e2.status, 126, 'exec 自定义 shell 拒绝应 126')
  ok(!e2.stderr.includes('exit 126'), 'exec 自定义 shell 拒绝不二次拼接')

  const e3 = await execFileOutcome(cb => cp.exec(scopePayload, cb))
  eq(e3.status, 126, 'exec 范围越界应 126')
  ok(/文件访问范围/.test(e3.stderr), 'exec 范围越界说明')
  assert.throws(() => cp.execSync(scopePayload), e => e.status === 126 && /文件访问范围/.test(String(e.stderr)))
  assertions++
  assert.throws(() => cp.execSync(payload), e => e.status === 126)
  assertions++
  checkSafeState('exec/execSync 负例')
  casePass('exec / execSync 原有完整命令检查保持（拒绝 126、不二次拼接）')
}

// ═══ 6. promisify：走包装后的函数；{stdout,stderr}、err.stdout/stderr、promise.child、同步抛错 ═══
async function testPromisify() {
  const pExec = promisify(cp.exec)
  const pExecFile = promisify(cp.execFile)

  // 结构：正常 resolve 恰好 { stdout, stderr }
  const okFile = await pExecFile('/bin/bash', ['-c', 'printf p03-stdout; printf p03-stderr >&2'])
  eq(Object.keys(okFile).sort(), ['stderr', 'stdout'], 'promisify(execFile) resolve 对象键恰好为 stdout/stderr')
  eq(okFile, { stdout: 'p03-stdout', stderr: 'p03-stderr' }, 'promisify(execFile) resolve 内容')
  const okExec = await pExec('printf p03-exec-ok')
  eq(okExec, { stdout: 'p03-exec-ok', stderr: '' }, 'promisify(exec) 正常返回结构')
  casePass('promisify resolve {stdout,stderr} 结构保持')

  // promise.child：返回的 promise 上挂着真实 ChildProcess，可以 kill
  const hanging = pExecFile(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'])
  ok(hanging.child && typeof hanging.child.pid === 'number' && typeof hanging.child.kill === 'function', 'promise.child 是真实 ChildProcess（有 pid/kill）')
  const childPid = hanging.child.pid
  hanging.child.kill('SIGTERM')
  let killedErr = null
  try { await hanging } catch (e) { killedErr = e }
  ok(killedErr !== null, 'kill 后 promise reject')
  ok(killedErr.killed === true || killedErr.signal === 'SIGTERM' || killedErr.code === 'SIGTERM', 'reject 的 err 来自被杀掉的 child')
  casePass('promisify 返回 promise.child 可控制真实子进程')

  // reject 带 err.stdout / err.stderr（非零退出本身也会带 stdout/stderr，验证 callback 语义未被改）
  let normalFail = null
  try { await pExecFile('/bin/bash', ['-c', 'printf out-before; printf err-before >&2; exit 7']) } catch (e) { normalFail = e }
  ok(normalFail && normalFail.code === 7, '普通非零退出 reject 的 code=7')
  eq(normalFail.stdout, 'out-before', '普通非零退出 err.stdout 保留')
  eq(normalFail.stderr, 'err-before', '普通非零退出 err.stderr 保留')

  // 拒绝路径：必须命中包装后的检查（custom 闭包不再捕获未包装的 real 函数）
  let rej1 = null
  try { await pExecFile('/bin/bash', ['-lc', payload], { encoding: 'utf8' }) } catch (e) { rej1 = e }
  ok(rej1 !== null, 'promisify(execFile) -lc 危险命令必须 reject（旧代码这里会漏）')
  eq(rej1.code, 126, 'promisify(execFile) 拒绝 err.code=126')
  eq(rej1.stdout, '', 'promisify 拒绝 err.stdout 为空')
  ok(typeof rej1.stderr === 'string' && /命令底线/.test(rej1.stderr) && !rej1.stderr.includes('exit 126'), `promisify 拒绝 err.stderr 为干净说明：${rej1.stderr.slice(0, 120)}`)

  let rej2 = null
  try { await pExecFile('echo', ['x; ' + payload], { shell: true, encoding: 'utf8' }) } catch (e) { rej2 = e }
  ok(rej2 && rej2.code === 126, 'promisify(execFile) + options.shell 拒绝 126')

  let rej3 = null
  try { await pExec(payload, { encoding: 'utf8' }) } catch (e) { rej3 = e }
  ok(rej3 && rej3.code === 126, 'promisify(exec) 危险命令拒绝 126')
  ok(typeof rej3.stderr === 'string' && /命令底线/.test(rej3.stderr), 'promisify(exec) 拒绝 err.stderr 有底线说明')

  let rej4 = null
  try { await pExec(scopePayload, { encoding: 'utf8' }) } catch (e) { rej4 = e }
  ok(rej4 && rej4.code === 126 && /文件访问范围/.test(String(rej4.stderr)), 'promisify(exec) 范围拒绝 err.stderr 有范围说明')
  checkSafeState('promisify 负例')
  casePass('promisify(exec/execFile) 拒绝路径 err.code/err.stdout/err.stderr 正确')

  // 同步抛错语义：非法参数同步 throw（不是返回 rejected Promise）
  let syncThrew = false
  try { pExec(123) } catch (e) { syncThrew = e && e.code === 'ERR_INVALID_ARG_TYPE' }
  eq(syncThrew, true, 'promisify(exec)(123) 必须同步抛 ERR_INVALID_ARG_TYPE')
  let syncThrew2 = false
  try { pExecFile('/bin/echo', [], { maxBuffer: -1 }) } catch (e) { syncThrew2 = e && e.code === 'ERR_OUT_OF_RANGE' }
  eq(syncThrew2, true, 'promisify(execFile) 非法 maxBuffer 同步抛 ERR_OUT_OF_RANGE')
  casePass('promisify 同步抛错语义保持')

  // 幂等与自指：fn 自身以不可枚举 custom 符号指向自己（与 Node util.promisify 首次调用后打的标记一致）
  const customSym = Symbol.for('nodejs.util.promisify.custom')
  eq(promisify(promisify(cp.exec)), pExec, 'promisify(promisify(exec)) 幂等，返回同一个 fn')
  eq(promisify(promisify(cp.execFile)), pExecFile, 'promisify(promisify(execFile)) 幂等，返回同一个 fn')
  eq(promisify(pExec), pExec, 'promisify(pExec) 幂等')
  eq(promisify(pExecFile), pExecFile, 'promisify(pExecFile) 幂等')
  eq(pExec[customSym], pExec, 'pExec[custom] === pExec（自指）')
  eq(pExecFile[customSym], pExecFile, 'pExecFile[custom] === pExecFile（自指）')
  for (const [label, f] of [['exec', pExec], ['execFile', pExecFile]]) {
    const d = Object.getOwnPropertyDescriptor(f, customSym)
    ok(d && d.enumerable === false, `${label} custom fn 上的自指标记不可枚举`)
    ok(d && d.value === f, `${label} custom fn 上的自指标记 value 指向 fn 自身`)
    eq(Object.getOwnPropertySymbols(f).filter(s => Object.getOwnPropertyDescriptor(f, s).enumerable), [],
      `${label} custom fn 没有可枚举的 symbol 属性`)
  }
  casePass('promisify custom 自指不可枚举且 promisify 幂等')
}

// 3b（初审补测）. options.cwd 为 file: URL：检查用 fileURLToPath 后的目录，真实 options.cwd 原样不动
async function testCwdFileUrl() {
  const { pathToFileURL } = require('node:url')
  const wsReal = fs.realpathSync(ctx.workspace)
  const cwdUrl = pathToFileURL(ctx.workspace)
  const hrefBefore = cwdUrl.href
  const opts = Object.freeze({ cwd: cwdUrl, encoding: 'utf8' })

  const rNode = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], opts)
  eq(rNode.status, 0, 'cwd URL 传给真实 spawnSync 生效')
  eq(rNode.stdout, wsReal, 'cwd URL 子进程实际工作目录正确')
  const rSh = cp.spawnSync('/bin/bash', ['-c', 'pwd -P'], opts)
  eq(rSh.status, 0, 'cwd URL 直接 shell 正常执行')
  eq(rSh.stdout.trim(), wsReal, 'cwd URL bash pwd -P 工作目录正确')
  const rShOpt = cp.spawnSync('pwd -P', { cwd: cwdUrl, shell: true, encoding: 'utf8' })
  eq(rShOpt.status, 0, 'cwd URL + shell:true 正常执行')
  eq(rShOpt.stdout.trim(), wsReal, 'cwd URL + shell:true 工作目录正确')
  const eSh = await execFileOutcome(cb => cp.exec('pwd -P', { cwd: cwdUrl, encoding: 'utf8' }, cb))
  eq(eSh.status, 0, 'exec 带 cwd URL 正常执行')
  eq(eSh.stdout.trim(), wsReal, 'exec 带 cwd URL 工作目录正确')
  ok(opts.cwd === cwdUrl && cwdUrl.href === hrefBefore, '调用方 options.cwd 仍是原 URL 实例且 href 未变')
  casePass('options.cwd 为 file: URL 时正常执行且真实 cwd 参数原样传递')

  // 关键安全对照：URL 指向范围外目录时，相对路径 './sentinel.txt' 也必须按该 URL 的真实目录解析并拒绝！
  // 这里故意把 PATH 设为系统真实路径：万一护栏漏放，真的 cat 会把合成哨兵内容打印到 stdout，测试立即失败。
  const outsideUrl = pathToFileURL(path.dirname(ctx.sentinel))
  const outsideHref = outsideUrl.href
  const denyOpts = Object.freeze({ cwd: outsideUrl, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } })
  const d1 = cp.spawnSync('/bin/bash', ['-c', 'cat ./sentinel.txt'], denyOpts)
  eq(d1.status, 126, `cwd URL 范围外目录里的相对路径必须被拒（status=${d1.status}）`)
  eq(d1.stdout, '', '被拒时 stdout 为空，哨兵内容绝不能被真实 cat 读出来')
  ok(/文件访问范围/.test(String(d1.stderr)) && d1.stderr.includes('sentinel.txt'), `cwd URL 范围拒绝说明指向解析后的真实路径：${d1.stderr}`)

  const d2 = cp.spawnSync('cat ./sentinel.txt', { ...denyOpts, shell: true })
  eq(d2.status, 126, 'options.shell + cwd URL 下相对越界路径也拒 126')
  eq(d2.stdout, '', 'options.shell + cwd URL 拒绝时无输出泄露')
  ok(/文件访问范围/.test(String(d2.stderr)), 'options.shell + cwd URL 范围拒绝说明正确')

  assert.throws(() => cp.execFileSync('/bin/bash', ['-c', 'cat ./sentinel.txt'], { ...denyOpts }),
    e => e.status === 126 && String(e.stderr).includes('文件访问范围')); assertions++
  const d3 = await execFileOutcome(cb => cp.exec('cat ./sentinel.txt', { cwd: outsideUrl, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } }, cb))
  eq(d3.status, 126, 'exec + cwd URL 相对越界路径拒 126')
  eq(d3.stdout, '', 'exec + cwd URL 拒绝无 stdout 泄露')
  ok(denyOpts.cwd === outsideUrl && outsideUrl.href === outsideHref, '拒绝路径的 options.cwd URL 仍原样未动')
  checkSafeState('cwd URL 范围拒绝')
  casePass('options.cwd 为范围外 file: URL 时 ./相对路径命令正确解析并拒绝 126、不泄露哨兵')

  // 正面对照：URL 指向工作区时，范围内相对文件用真实 cat 也能正常读出
  fs.writeFileSync(path.join(ctx.workspace, 'rel-ok.txt'), 'IN_WORKSPACE_REL')
  const allowRel = cp.spawnSync('/bin/bash', ['-c', 'cat ./rel-ok.txt'], { cwd: pathToFileURL(ctx.workspace), encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } })
  eq(allowRel.status, 0, 'cwd URL 指向范围内目录时相对路径正常放行')
  eq(allowRel.stdout, 'IN_WORKSPACE_REL', '范围内相对文件内容正确读出')

  // 非法 cwd 不掩盖 Node 原生错误（即使命令本应被拒，真实 options.cwd 原样传给 Node 校验）
  assert.throws(() => cp.spawnSync('/bin/echo', ['hi'], { cwd: 123 }), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
  assert.throws(() => cp.execSync('printf ok', { cwd: new URL('https://example.com/') }), e => e.code === 'ERR_INVALID_URL_SCHEME'); assertions++
  assert.throws(() => cp.execSync(payload, { cwd: 123 }), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
  assert.throws(() => cp.exec(payload, { cwd: 123 }, () => {}), e => e.code === 'ERR_INVALID_ARG_TYPE'); assertions++
  casePass('非法 options.cwd 仍抛 Node 原生 ERR_INVALID_ARG_TYPE / ERR_INVALID_URL_SCHEME')
}

// 3c（初审补测）. 非字符串 token / 非字符串命令参数：passthrough 给 Node 原生字符串化与 shell 原校验，不变成 126
async function testNonStringArgsPassthrough() {
  // -c 后面跟数字：Node 把 123 转成 '123'，bash 尝试执行命令 '123'（command not found，127），而不是护栏 126
  // 注意后面那个参数是 $0，bash 的报错前缀会带 $0，所以用普通标签 'z0-label' 而不是带命令样的文本
  const r1 = cp.spawnSync('/bin/bash', ['-c', 123, 'z0-label'], { encoding: 'utf8' })
  eq(r1.status, 127, `非字符串命令参数 123 应交 Node/shell 原处理得到 127，实际 ${r1.status}`)
  eq(r1.stdout, '', '123 命令不存在，无 stdout')
  ok(!String(r1.stderr).includes('无法安全识别') && String(r1.stderr).includes('123'),
    `stderr 是 shell 自身的 123 找不到命令，而非护栏拒绝：${r1.stderr.trim()}`)

  // 命令位置是有 toString 的对象：Node 原生字符串化成真正命令并执行（若是 126 失败关闭这里就会被挡住）
  const r2 = cp.spawnSync('/bin/bash', ['-c', { toString() { return 'printf OBJ_COERCED'; } }], { encoding: 'utf8' })
  eq(r2.status, 0, '带 toString 的非字符串命令参数经 Node 原字符串化后正常执行')
  eq(r2.stdout, 'OBJ_COERCED', '对象 toString 生成的命令被 Node/shell 按原规则执行')

  // 选项区出现非字符串 token：passthrough，Node 转成 '123'，bash 把 '123' 当脚本名打不开（127）
  const r3 = cp.spawnSync('/bin/bash', [123, '-c', payload], { encoding: 'utf8' })
  ok(r3.status !== 126 && r3.status !== 0, `非字符串 token 在选项区不被改成 126（status=${r3.status}）`)
  ok(!String(r3.stderr).includes('无法安全识别'), '非字符串 token passthrough 不输出失败关闭说明')

  // execFile / execFileSync 同样 passthrough
  assert.throws(() => cp.execFileSync('/bin/bash', ['-c', 123]), e => e.status === 127 && !String(e.stderr).includes('无法安全识别')); assertions++
  const ef = await execFileOutcome(cb => cp.execFile('/bin/bash', ['-c', 123], { encoding: 'utf8' }, cb))
  eq(ef.status, 127, 'execFile 非字符串命令参数 123 走原生得到 127')

  // -o 只放行已核实安全选项名：'123' 不在安全名单里 -> ambiguous 失败关闭 126，后面的词绝不执行。
  const r4 = cp.spawnSync('/bin/bash', ['-o', 123, '-c', 'printf OPT_VALUE_NOT_RUN'], { encoding: 'utf8' })
  eq(r4.status, 126, `未知 -o 选项名 '123' 失败关闭 126（status=${r4.status}）`)
  ok(String(r4.stderr).includes('无法安全识别'), '未知 -o 名称 stderr 为失败关闭说明')
  eq(r4.stdout, '', '-o 未知名称失败关闭不执行后面的词')
  checkSafeState('非字符串 passthrough')
  casePass('非字符串 token / 命令参数经检查副本交 Node 原字符串化，未知 -o 名失败关闭')
}

// 初审审查补测：execArguments 不掩盖 Node 原生 options/callback 校验错误（良性命令与被拒命令抛同一个原生错误码）
async function testExecOptionsNativeValidation() {
  const syncThrowCode = fn => {
    try { fn(); return 'NO_SYNC_THROW' } catch (e) { return e.code || e.name }
  }
  const cases = [
    ['第 3 参 callback 非函数', cmd => cp.exec(cmd, {}, 'not-fn'), 'ERR_INVALID_ARG_TYPE'],
    ['callback 非函数与 timeout 同时非法', cmd => cp.exec(cmd, { timeout: -1 }, 'not-fn'), 'ERR_INVALID_ARG_TYPE'],
    ['timeout 为负', cmd => cp.exec(cmd, { timeout: -1 }, () => {}), 'ERR_OUT_OF_RANGE'],
    ['maxBuffer 为负', cmd => cp.exec(cmd, { maxBuffer: -1 }, () => {}), 'ERR_OUT_OF_RANGE'],
    ['cwd 为数字', cmd => cp.exec(cmd, { cwd: 123 }, () => {}), 'ERR_INVALID_ARG_TYPE'],
    ['execSync timeout 为负', cmd => cp.execSync(cmd, { timeout: -1 }), 'ERR_OUT_OF_RANGE'],
    ['execSync maxBuffer 为负', cmd => cp.execSync(cmd, { maxBuffer: -1 }), 'ERR_OUT_OF_RANGE'],
  ]
  for (const [label, run, expected] of cases) {
    eq(syncThrowCode(() => run('printf ok')), expected, `良性命令 ${label} 同步抛 ${expected}`)
    eq(syncThrowCode(() => run(payload)), expected, `本应被拒的命令 ${label} 仍同步抛原生 ${expected}，不被 126 掩盖`)
  }

  // Node 原生允许的形状（原始值 options 展开成普通对象；第 2 参函数时忽略第 3 参）保持原生行为
  const prim = await new Promise(resolve => cp.exec('printf str-ok', 123, (err, stdout) => resolve({ err, stdout })))
  ok(prim.err === null && prim.stdout === 'str-ok', 'exec 第 2 参数字 options 按 Node 展开规则运行')
  const ignoredThird = await new Promise((resolve, reject) => {
    const r = cp.exec('printf fn-opt-ok', (err, stdout) => (err ? reject(err) : resolve(stdout)), 'ignored-third-arg')
    ok(r && typeof r.pid === 'number', 'exec(命令, callback, 额外参数) 仍返回 ChildProcess')
  })
  eq(ignoredThird, 'fn-opt-ok', 'exec 第 2 参为 callback 时第 3 参被忽略（与 normalizeExecArgs 一致）')
  checkSafeState('exec 非法 options 原生校验')
  casePass('execArguments 不掩盖 Node 原生 options/callback 校验错误且允许形状不变')
}

// ═══ 7. 脚本参数、$0/$1、带值选项、非法/不明参数的失败关闭或原校验，不扩大误拦 ═══
function testParsingBoundaries() {
  // 7a. 脚本参数里的 -c 不是 shell 的 -c：脚本照常运行，不误拦
  const scriptR = cp.spawnSync('/bin/sh', [ctx.scriptFile, '-c', payload], { encoding: 'utf8' })
  eq(scriptR.status, 0, `脚本参数里的 -c 不得被当成 shell 命令：${scriptR.stderr}`)
  ok(scriptR.stdout.startsWith('SCRIPT_OK:-c:'), `脚本按自己的 $1/$2 收到参数：${scriptR.stdout}`)
  checkSafeState('脚本参数')
  casePass('脚本文件后的 -c 属于脚本参数，不误拦')

  // 7b. -c 之后的 $0/$1 不误当命令、不继续当选项扫描
  const r0 = cp.spawnSync('/bin/bash', ['-c', 'printf "%s|%s" "$0" "$1"', ctx.sentinel, payload], { encoding: 'utf8' })
  eq(r0.status, 0, `$0 是越界路径字面量但只是参数，不应被拦：${r0.stderr}`)
  eq(r0.stdout, `${ctx.sentinel}|${payload}`, '$0/$1 按原样传给脚本命令')
  const r0b = cp.spawnSync('/bin/bash', ['-c', 'printf "%s|%s" "$0" "$1"', '-c', 'should-not-run'], { encoding: 'utf8' })
  eq(r0b.status, 0, '$0 位置上的 -c 不再被当成选项')
  eq(r0b.stdout, '-c|should-not-run', '后面的 -c 只是 $0 数据，实际执行的仍是指定的 printf')
  const rDash = cp.spawnSync('/bin/bash', ['-c', '--', 'printf after-dashdash'], { encoding: 'utf8' })
  eq(rDash.status, 0, 'bash -c -- cmd 正常识别')
  eq(rDash.stdout, 'after-dashdash', 'bash -c -- cmd 输出正确')
  checkSafeState('$0/$1')
  casePass('-c 后的 $0/$1 与 -- 边界识别准确，不误拦')

  // 7c. 失败关闭：不明/歧义选项组合一律 126，且绝不执行原命令
  const ambiguousCases = [
    ['未知裸长选项', ['--definitely-unknown-opt', '-c', 'printf AMBIG_1']],
    ['-oc 混合带值字母', ['-oc', 'pipefail', 'printf AMBIG_2']],
    ['-O 跨 shell 元数不同', ['-O', 'extglob', '-c', 'printf AMBIG_3']],
    ['-c 后遇到不明带值选项', ['-c', '-O', 'extglob', 'printf AMBIG_4']],
    ['-c 缺命令参数', ['-c']],
  ]
  for (const [label, shellArgs] of ambiguousCases) {
    const r = cp.spawnSync('/bin/bash', shellArgs, { encoding: 'utf8' })
    eq(r.status, 126, `${label} 应失败关闭退出 126，实际 ${r.status}`)
    ok(String(r.stderr).includes('无法安全识别'), `${label} stderr 为失败关闭说明：${r.stderr}`)
    ok(!String(r.stdout).startsWith('AMBIG_'), `${label} 原命令绝不能执行`)
  }
  checkSafeState('失败关闭负例')
  casePass('无法安全识别的 shell 参数组合失败关闭 126 且不执行')

  // 7d. -o 后紧跟 -c：'-c' 不是安全 -o 选项名 -> ambiguous 失败关闭 126（绝不执行后面的 payload，也不伪造命令底线说明）。
  const oDash = cp.spawnSync('/bin/bash', ['-o', '-c', payload], { encoding: 'utf8' })
  eq(oDash.status, 126, `bash -o -c payload 因未知 -o 名失败关闭 126（status=${oDash.status}）`)
  ok(!String(oDash.stderr).includes('命令底线') && String(oDash.stderr).includes('无法安全识别') && oDash.stdout === '',
    '交 ambiguous 失败关闭：说明准确且不执行原命令')
  // -n（noexec）现在属于已核实布尔选项：良性 -c 命令被正确识别并检查，shell 因 -n 不执行它，退出 0 且无输出。
  const nCase = cp.spawnSync('/bin/bash', ['-n', '-c', 'printf N_SHOULD_NOT_RUN'], { encoding: 'utf8' })
  eq(nCase.status, 0, `bash -n -c 良性命令不再误拦为 126（status=${nCase.status}）`)
  eq(nCase.stdout, '', 'noexec 下命令文本本身也不被执行（stdout 为空）')
  // 但带 -n 的危险命令文本照样先过 refusalFor，拒绝 126：
  const nPayload = cp.spawnSync('/bin/bash', ['-n', '-c', payload], { encoding: 'utf8' })
  eq(nPayload.status, 126, 'bash -n -c 危险命令仍被文本检查拦截 126')
  checkSafeState('布尔 -n 与 -o 边界')
  casePass('-o 未知/吞 -c 失败关闭 126，-n 已核实布尔选项不误拦且危险文本照拦')
}

// ═══ 8. 正常行为回归：三参/二参/shell 选项/cwd/env/输入输出/上游快照类命令 ═══
async function testNormalRegression() {
  // 普通三参、二参、spawn(命令) 的最小形态
  const n1 = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write("three-ok")'], { encoding: 'utf8' })
  eq(n1.status, 0, '三参 spawnSync 正常')
  eq(n1.stdout, 'three-ok', '三参 stdout 正常')

  const cwdOpt = Object.freeze({ cwd: ctx.workspace, encoding: 'utf8' })
  const n2 = cp.spawnSync('/bin/bash', ['-c', 'printf "%s" "$PWD"'], cwdOpt)
  eq(n2.status, 0, '带 cwd options 正常')
  ok(n2.stdout.endsWith(path.basename(ctx.workspace)), `cwd 生效：${n2.stdout}`)

  const n3 = await spawnOutcome(() => cp.spawn('/bin/bash', ['-c', 'printf async-three-ok']))
  eq(n3.status, 0, 'spawn 两参（file,args）正常')
  eq(n3.stdout, 'async-three-ok', 'spawn 两参输出')

  // shell:true 正常拼接执行（printf 是 shell 内建，PATH 不存在也能跑）
  const shOk = cp.spawnSync('printf shell-true-ok', { shell: true, encoding: 'utf8' })
  eq(shOk.status, 0, `正常命令 shell:true 不误拦：${shOk.stderr}`)
  eq(shOk.stdout, 'shell-true-ok', 'shell:true 输出保持')

  const shCustom = await execFileOutcome(cb => cp.execFile('printf custom-shell-ok', { shell: '/bin/bash', encoding: 'utf8' }, cb))
  eq(shCustom.status, 0, 'execFile 正常命令 shell: 自定义路径 不误拦')
  eq(shCustom.stdout, 'custom-shell-ok', 'execFile shell 自定义输出保持')

  // 非 shell 可执行文件 + shell:true 的普通命令（echo 是 sh 内建）
  const efShellOk = await execFileOutcome(cb => cp.execFile('echo', ['hello-shell'], { shell: true, encoding: 'utf8' }, cb))
  eq(efShellOk.status, 0, 'execFile shell:true 普通拼接不误拦')
  ok(efShellOk.stdout.trim() === 'hello-shell', `execFile shell:true 输出：${efShellOk.stdout}`)

  // bash -c 'cmd' arg0 arg1、合并短选项正常命令
  const lcOk = cp.spawnSync('/bin/bash', ['-lc', 'printf lc-normal-ok'], { encoding: 'utf8' })
  eq(lcOk.status, 0, `bash -lc 正常命令放行：${lcOk.stderr}`)
  eq(lcOk.stdout, 'lc-normal-ok', 'bash -lc 正常输出')
  const loginOk = cp.spawnSync('/bin/bash', ['-c', '-l', 'printf login-normal-ok'], { encoding: 'utf8' })
  eq(loginOk.stdout, 'login-normal-ok', "['-c','-l',cmd] 正常命令放行且输出正确")

  // 上游快照类调用：source 工作区内脚本再执行函数（底线 fixture 形态）
  const snapOk = cp.spawnSync('/bin/bash', ['-c', `. ${ctx.snapshotFile} && p03_fn`], { encoding: 'utf8' })
  eq(snapOk.status, 0, `工作区内快照脚本 source 不误拦：${snapOk.stderr}`)
  ok(snapOk.stdout.includes('FN_OK'), `快照函数执行结果：${snapOk.stdout}`)

  // 脚本里的正则/括号样式与 glob 匹配（全用 shell 内建，不依赖 PATH 里的外部命令）
  const reOk = cp.spawnSync('/bin/bash', ['-c', 's="a url(x) b"; case "$s" in *url\\(x\\)*) printf re-ok ;; esac'], { encoding: 'utf8' })
  eq(reOk.status, 0, `正则/glob 样式文本不误拦：${reOk.stderr}`)
  eq(reOk.stdout.trim(), 're-ok', 'glob 匹配命令正常执行')

  // 范围外脚本路径出现在良性命令外、不存在的顶级路径正则等
  const slashSlash = cp.spawnSync(process.execPath, ['-e', '// comment /not-a-real-top-dir/x\nconsole.log("comment-ok")'], { encoding: 'utf8' })
  eq(slashSlash.status, 0, '// 注释与不存在顶级目录路径不误拦')
  eq(slashSlash.stdout.trim(), 'comment-ok', '注释用例输出')
  checkSafeState('正常回归后')
  casePass('正常命令、shell:true/自定义 shell、cwd、合并短选项、快照、正则与注释均无回归')
}

// ═══ 9. 审查必修 1：非字符串数组成员的字符串化副本检查绕过 + 放行仍传原 args + 原生护栏不跳过 ═══
async function testStringifiedArgsCopyGuard() {
  // 1a. 命令位置对象 toString 成危险命令：原型 passthrough 跳过检查直接执行，现在必须按字符串副本识别并拒绝 126。
  const evilCmdObj = { toString() { return payload } }
  const r1 = cp.spawnSync('/bin/bash', ['-c', evilCmdObj, 'z0-safe'], { encoding: 'utf8' })
  eq(r1.status, 126, '对象 toString 成危险命令文本必须被拒 126（字符串化绕过负例）')
  eq(r1.stdout, '', '对象 toString 危险命令未执行，stdout 为空')
  checkSafeState('对象命令 toString 负例')

  // 1b. 选项位置对象 toString 成 '-lc'：原型选项区非字符串 passthrough 漏检 '-lc'，现在字符串副本还原后识别危险 payload。
  const flagObj = { toString() { return '-lc' } }
  const argsB = [flagObj, payload]
  const beforeSnapshot = argsB.slice() // 引用快照：比对数组长度与元素引用完全没变
  const r2 = cp.spawnSync('/bin/bash', argsB, { encoding: 'utf8' })
  eq(r2.status, 126, 'toString 成 -lc 的选项 token 也必须还原后拒绝 126')
  ok(!String(r2.stderr).includes('无法安全识别'), '字符串化后可安全识别：走真实底线拒绝而非 ambiguous 兜底')
  eq(argsB.length, beforeSnapshot.length, '原 args 长度未被修改')
  ok(argsB[0] === beforeSnapshot[0] && argsB[1] === beforeSnapshot[1], '原 args 元素引用完全未改（检查用独立副本）')
  checkSafeState('对象 -lc 选项 toString 负例')

  // 1c. 放行分支（非字符串良性元素经字符串副本检查放行）：仍传原 args 引用给 Node，且必须 withNativeGuard 注入原生护栏。
  const envProbe = [
    '-e',
    'process.stdout.write(JSON.stringify({ ld: process.env.LD_PRELOAD || "", rules: process.env.ZCODE_GUARD_RULES || "", nodeOpts: process.env.NODE_OPTIONS === undefined ? null : process.env.NODE_OPTIONS, argLast: process.argv[process.argv.length - 1] }))',
    12345, // 非字符串第 3 个参数：Node 原生转成 '12345' 落在 argv[2]
  ]
  const beforeEnvArgs = envProbe.slice()
  const allowR = cp.spawnSync(process.execPath, envProbe, { encoding: 'utf8' })
  eq(allowR.status, 0, '含非字符串元素的良性 spawnSync 正常放行')
  const parsedEnv = JSON.parse(allowR.stdout)
  eq(parsedEnv.argLast, '12345', '放行传原 args：Node 原生把 12345 转成字符串参数（副本未替换原数组）')
  eq(parsedEnv.nodeOpts, '', '显式/父 env 的 NODE_OPTIONS 不强加')
  ok(envProbe[2] === beforeEnvArgs[2] && envProbe.length === 3, '调用方 args 原数组保持原样')
  if (nativeMode === 'on') {
    eq(parsedEnv.ld, path.join(ctx.nativeDir, 'libzcguard.so'), '含非字符串元素的放行分支必须注入 LD_PRELOAD（不允许跳护栏）')
    eq(parsedEnv.rules, ctx.rulesPath, '含非字符串元素的放行分支必须注入 ZCODE_GUARD_RULES')
  } else {
    eq(parsedEnv.ld, '', '原生护栏 off 时不注入 LD_PRELOAD')
  }

  // 1d. 非 shell 程序 + shell:true 拼接命令里带非字符串元素：字符串副本也用于 shell 拼接检查，且原 args 不被改。
  const concatObj = { toString() { return 'printf CONCAT_OBJ_OK' } }
  const c1 = cp.spawnSync('echo', ['hello', concatObj], { shell: true, encoding: 'utf8' })
  eq(c1.status, 0, `shell:true 非字符串良性对象拼接正常执行（status=${c1.status} stderr=${c1.stderr}）`)
  ok(String(c1.stdout).includes('hello') && String(c1.stdout).includes('printf CONCAT_OBJ_OK'), 'shell:true 拼接原参数包含调用方原始与字符串化内容')
  checkSafeState('字符串化副本与原生护栏')
  casePass('数组字符串化副本堵 toString 命令/选项绕过；放行传原 args 且原生护栏 off/on 都正确')
}

// ═══ 10. 审查必修 2：Symbol / toString 异常按 invalid 交 Node 原校验（原生错误同步抛出，不变成 126）═══
function testSymbolAndConversionNativeErrors() {
  const symbolVal = Symbol('p03-sym')
  const syncCodeOrName = fn => {
    try { fn(); return 'NO_THROW' } catch (e) { return { code: e.code, name: e.name, msg: String(e.message) } }
  }
  const r1 = syncCodeOrName(() => cp.spawnSync('/bin/bash', ['-c', symbolVal], { encoding: 'utf8' }))
  ok(r1 !== 'NO_THROW' && r1.code === undefined && r1.name === 'TypeError' && /Symbol/.test(r1.msg),
    `Symbol args 元素同步抛原生 TypeError（非 126），实际 ${JSON.stringify(r1)}`)

  const boom = new Error('custom-toString-boom-p03')
  const badObj = { toString() { throw boom } }
  try {
    cp.spawnSync('/bin/bash', ['-c', badObj], { encoding: 'utf8' })
    ok(false, 'toString 抛异常必须同步外抛')
  } catch (e) {
    ok(e === boom, 'toString 抛出的原始 Error 实例原样抛出（不被包成护栏拒绝或 126）')
  }

  // 危险 payload 与 Symbol 混在同一数组：原生参数错误优先于拒绝替换（先抛 Symbol TypeError，绝不执行/返回 126）。
  const rMix = syncCodeOrName(() => cp.execFileSync('/bin/bash', [symbolVal, '-c', payload], { encoding: 'utf8' }))
  ok(rMix !== 'NO_THROW' && rMix.code === undefined && rMix.name === 'TypeError',
    `危险 payload + Symbol args 仍同步抛原生 TypeError，实际 ${JSON.stringify(rMix)}`)
  assert.throws(() => cp.execFileSync('/bin/bash', ['-c', symbolVal]), e => e.code !== 126 && e instanceof TypeError); assertions++
  checkSafeState('Symbol/转换异常原生错误')
  casePass('Symbol 与 toString 异常按 invalid 交 Node 原生校验，原生 TypeError/原异常同步抛出')
}

// ═══ 11. 审查必修 3：+ 选项差分、已核实 -o 名、-u/-n/-v 布尔选项与纯脚本正例 ═══
async function testPlusAndVerifiedOptions() {
  // 先用护栏安装前保存的原生 spawnSync 做无害 printf 预检：证明 '+e -c'、'-c +e' 在真实 bash 里确实会执行命令文本
  // （避免负例只是「本来就不执行」的假通过）。这里只跑纯 printf 良性命令，不碰任何文件。
  for (const [label, probeArgs, marker] of [
    ['bash +e -c', ['+e', '-c', 'printf RAW_PLUS_E_EXEC'], 'RAW_PLUS_E_EXEC'],
    ['bash -c +e', ['-c', '+e', 'printf RAW_C_PLUS_E_EXEC'], 'RAW_C_PLUS_E_EXEC'],
    ['bash -c -l script', ['-c', '-l', 'printf RAW_C_DASH_L_EXEC'], 'RAW_C_DASH_L_EXEC'],
  ]) {
    const pre = rawCpSpawnSync.call(cp, '/bin/bash', probeArgs, { encoding: 'utf8' })
    eq(pre.status, 0, `无护栏预检 ${label} 退出 0`)
    eq(pre.stdout, marker, `无护栏预检 ${label} 确实执行命令文本`)
  }

  const plusNegatives = [
    ['+e 在 -c 前', ['+e', '-c', payload]],
    ['+e 在 -c 后', ['-c', '+e', payload]],
    ['+x 在 -c 前', ['+x', '-c', payload]],
    ['+x 在 -c 后', ['-c', '+x', payload]],
    ['混合 +e/-e/+u/+x -c', ['+e', '-e', '+u', '+x', '-c', payload]],
    ['+n 关掉 noexec 后 -c', ['+n', '-c', payload]],
    ['-c 后 +n 关掉 noexec', ['-c', '+n', payload]],
    ['-lc 合并加 +x', ['-lc', '+x', payload]],
  ]
  for (const [label, shellArgs] of plusNegatives) {
    const r = cp.spawnSync('/bin/bash', shellArgs, { encoding: 'utf8' })
    eq(r.status, 126, `${label} 必须拒绝 126，实际 ${r.status}：${r.stderr}`)
    eq(r.stdout, '', `${label} 危险命令未执行`)
    checkSafeState(`+ 选项负例 ${label}`)
  }
  casePass('+e/-c/+x 等 + 选项与 -c 前后组合不再绕过文本检查（全部真拒 126）')

  // + 选项失败关闭差分：单独 +、+c、+o 未核名、+ 未知字母均 126 ambiguous。
  for (const shellArgs of [['+', '-c', 'printf NEVER_P1'], ['+c', '-c', 'printf NEVER_P2'], ['-c', '+c', 'printf NEVER_P3'],
    ['+o', 'unknown-opt-p03', '-c', 'printf NEVER_P4'], ['+z', '-c', 'printf NEVER_P5']]) {
    const r = cp.spawnSync('/bin/bash', shellArgs, { encoding: 'utf8' })
    eq(r.status, 126, `未核清 + 组合 ${JSON.stringify(shellArgs)} 失败关闭 126`)
    ok(String(r.stderr).includes('无法安全识别'), '未核清 + 组合 stderr 为失败关闭说明')
    ok(!String(r.stdout).startsWith('NEVER_'), '未核清 + 组合原命令绝不执行')
  }
  checkSafeState('+ 选项失败关闭')
  casePass('单独 +、+c、未知 +o/+字母差分一律失败关闭 126')

  // -o 只放行已核实安全选项名：负例 unknown 名字 -> 126；正例安全名字放行且仍能识别后面的危险 payload。
  const oSafe = cp.spawnSync('/bin/bash', ['-o', 'pipefail', '-c', 'printf SAFE_PIPEFAIL_OK'], { encoding: 'utf8' })
  eq(oSafe.status, 0, 'bash -o pipefail -c 良性命令正常放行')
  eq(oSafe.stdout, 'SAFE_PIPEFAIL_OK', 'bash -o pipefail 正例输出正确')
  const oNounset = cp.spawnSync('/bin/bash', ['-o', 'nounset', '-eu', '-c', 'printf SAFE_NOUNSET_OK'], { encoding: 'utf8' })
  eq(oNounset.status, 0, 'bash -o nounset -eu -c 良性命令正常放行')
  eq(oNounset.stdout, 'SAFE_NOUNSET_OK', '-o nounset -eu 组合正例输出正确')
  const oSafePayload = cp.spawnSync('/bin/bash', ['-o', 'pipefail', '-c', payload], { encoding: 'utf8' })
  eq(oSafePayload.status, 126, '-o pipefail 后接危险 -c 命令仍拒绝 126')
  const oUnknown = cp.spawnSync('/bin/bash', ['-o', 'definitely-unknown-o-name', '-c', payload], { encoding: 'utf8' })
  eq(oUnknown.status, 126, '未知 -o 名称失败关闭 126 且不执行 payload')
  const oEq = cp.spawnSync('/bin/bash', ['--rcfile=/tmp/nope-p03', '-c', payload], { encoding: 'utf8' })
  eq(oEq.status, 126, '带 = 的未核清长选项失败关闭 126')
  checkSafeState('-o 安全名单正负例')
  casePass('-o 仅放行已核实安全选项名（pipefail/nounset 正例），未知 -o 与 = 长选项失败关闭')

  // 已核实布尔选项 -u/-n/-v 等：纯脚本不误拦（bash -eu script.sh、bash -n script.sh、bash -u script.sh、bash -v script.sh）。
  const euScript = cp.spawnSync('/bin/bash', ['-eu', ctx.plainScriptFile], { encoding: 'utf8' })
  eq(euScript.status, 0, `bash -eu script.sh 纯脚本不再误拦（status=${euScript.status} stderr=${euScript.stderr}）`)
  ok(String(euScript.stdout).includes('PLAIN_SCRIPT_OK'), 'bash -eu script.sh 真实执行脚本并输出预期内容')
  const nScript = cp.spawnSync('/bin/bash', ['-n', ctx.plainScriptFile], { encoding: 'utf8' })
  eq(nScript.status, 0, 'bash -n script.sh 语法检查不误拦，退出 0')
  eq(nScript.stdout, '', 'bash -n script.sh 不执行脚本 stdout 为空')
  const uScript = cp.spawnSync('/bin/bash', ['-u', ctx.plainScriptFile], { encoding: 'utf8' })
  eq(uScript.status, 0, 'bash -u script.sh 正常放行')
  const vScript = cp.spawnSync('/bin/bash', ['-v', '-u', ctx.plainScriptFile], { encoding: 'utf8' })
  eq(vScript.status, 0, 'bash -v -u script.sh 正常放行')
  ok(String(vScript.stdout).includes('PLAIN_SCRIPT_OK'), 'bash -v -u script.sh 脚本仍真实执行')
  const scriptDashC = cp.spawnSync('/bin/sh', [ctx.scriptFile, '-c', payload], { encoding: 'utf8' })
  eq(scriptDashC.status, 0, '脚本参数里的 -c 仍不误拦（回归）')
  checkSafeState('布尔选项纯脚本正例')
  casePass('-u/-n/-v 已核实布尔选项使 bash -eu/-n script.sh 等纯脚本正常放行不误拦')

  // + 选项良性正例：+e -c、-c +x 正常命令均正常执行。
  const pBenign1 = cp.spawnSync('/bin/bash', ['+e', '-c', 'printf PLUS_E_BENIGN'], { encoding: 'utf8' })
  eq(pBenign1.status, 0, 'bash +e -c 良性命令放行')
  eq(pBenign1.stdout, 'PLUS_E_BENIGN', 'bash +e -c 良性命令输出正确')
  const pBenign2 = cp.spawnSync('/bin/bash', ['-c', '+x', 'printf C_PLUS_X_BENIGN'], { encoding: 'utf8' })
  eq(pBenign2.status, 0, 'bash -c +x 良性命令放行')
  eq(pBenign2.stdout, 'C_PLUS_X_BENIGN', 'bash -c +x 良性命令输出正确')
  casePass('+e -c / -c +x 良性命令正例正常执行')
}

// ═══ 12. 审查必修 4：空/NUL file、NUL command、ambiguous NUL args、execSync 非字符串——按 Node 原顺序同步抛原生错误 ═══
async function testNativeArgErrorsPrecedeRefusal() {
  function expectSyncThrow(fn, pred, label) {
    let threw = false
    let err = null
    try { fn() } catch (e) { threw = true; err = e }
    ok(threw, `${label}：必须同步抛错（不能返回 126 或异步错误）`)
    ok(pred(err), `${label}：抛出的错误不符合原生期望：code=${err && err.code} msg=${err && err.message}`)
  }

  // 空 file / NUL file：spawnSync / spawn / execFileSync / execFile 都在拒绝替换前同步抛 ERR_INVALID_ARG_VALUE。
  for (const [label, run] of [
    ['spawnSync 空 file', () => cp.spawnSync('', ['-c', payload])],
    ['spawn 空 file', () => cp.spawn('', ['-c', payload])],
    ['execFileSync 空 file', () => cp.execFileSync('', ['-c', payload])],
    ['execFile 空 file', () => cp.execFile('', ['-c', payload], () => {})],
    ['spawnSync NUL file', () => cp.spawnSync('/bin/ba\0sh', ['-c', payload])],
    ['spawn NUL file + shell:true', () => cp.spawn('/bin/ba\0sh', ['-c', payload], { shell: true })],
    ['execFileSync NUL file', () => cp.execFileSync('/bin/ba\0sh', ['-c', payload])],
    ['execFile NUL file', () => cp.execFile('/bin/ba\0sh', ['-c', payload], () => {})],
  ]) {
    expectSyncThrow(run, e => e.code === 'ERR_INVALID_ARG_VALUE', label)
  }
  // 原生校验顺序：file 为空与 args 含 NUL 同时发生时，Node 先报 file（ERR_INVALID_ARG_VALUE 且提到 file 而非 args[0]）。
  expectSyncThrow(() => cp.spawnSync('', ['a\0b'], { shell: true }),
    e => e.code === 'ERR_INVALID_ARG_VALUE' && /file/.test(e.message) && /cannot be empty/.test(e.message), '空 file 优先于 NUL args')
  // args 中字符串 NUL 优先于非法 options=123 类型（Node 先 validateArgumentsNullCheck 再 validateObject(options)）。
  expectSyncThrow(() => cp.spawnSync('/bin/bash', ['--bad-opt', '-c', 'a\0b'], 123),
    e => e.code === 'ERR_INVALID_ARG_VALUE' && /args\[/.test(e.message), 'ambiguous 分支 NUL args 优先于非法 options 类型')
  casePass('空/NUL file 在拒绝替换前同步抛 ERR_INVALID_ARG_VALUE，原生校验先后顺序保持')

  // NUL command / 非字符串 command（exec / execSync）：
  for (const [label, run] of [
    ['execSync 非字符串 123', () => cp.execSync(123)],
    ['execSync 非字符串 null', () => cp.execSync(null)],
    ['execSync 非字符串对象 toString=payload', () => cp.execSync({ toString() { return payload } })],
    ['execSync NUL command', () => cp.execSync('printf a\0b')],
    ['exec 非字符串 123', () => cp.exec(123, () => {})],
    ['exec NUL command', () => cp.exec('printf a\0b', { encoding: 'utf8' }, () => {})],
    ['promisify(execSync 不存在，exec) NUL', () => promisify(cp.exec)('a\0b')],
  ]) {
    expectSyncThrow(run, e => (label.includes('非字符串') ? e.code === 'ERR_INVALID_ARG_TYPE' : e.code === 'ERR_INVALID_ARG_VALUE'), label)
  }
  // promisify(execFile) 遇到 NUL file / NUL args 同样同步 throw 而非返回 rejected promise。
  const pEF = promisify(cp.execFile)
  expectSyncThrow(() => pEF('', ['-c', payload]), e => e.code === 'ERR_INVALID_ARG_VALUE', 'promisify(execFile) 空 file 同步抛')
  expectSyncThrow(() => pEF('/bin/bash', ['-O', '-c', 'nul\0arg']), e => e.code === 'ERR_INVALID_ARG_VALUE', 'promisify(execFile) ambiguous NUL args 同步抛')
  casePass('execSync/exec 非字符串、NUL command 在拒绝替换前同步抛原生 ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE')

  // ambiguous 分支 NUL args（含 -o 值 NUL、-O 后 NUL、$0 位置 NUL）全部原生 ERR_INVALID_ARG_VALUE 而非 126：
  for (const shellArgs of [
    ['--unknown-long-p03', '-c', 'x\0y'],
    ['-o', 'bad\0name', '-c', payload],
    ['-O', 'extglob', '-c', 'a\0b'],
    ['-c', payload, 'nul\0zero'],
    ['+unknown', '-c', 'q\0w'],
  ]) {
    expectSyncThrow(() => cp.spawnSync('/bin/bash', shellArgs), e => e.code === 'ERR_INVALID_ARG_VALUE' && /null bytes/.test(e.message),
      `ambiguous NUL args ${JSON.stringify(shellArgs)}`)
  }
  // options.shell 含 NUL / argv0 含 NUL：shell:false 替换不得掩盖它们，抛原生 ERR_INVALID_ARG_VALUE。
  expectSyncThrow(() => cp.spawnSync('/bin/bash', ['-c', payload], { shell: 'bad\0shell' }),
    e => e.code === 'ERR_INVALID_ARG_VALUE', 'options.shell 含 NUL 不被 shell:false 掩盖')
  expectSyncThrow(() => cp.spawnSync('/bin/bash', ['-c', payload], { argv0: 'a\0b' }),
    e => e.code === 'ERR_INVALID_ARG_VALUE', 'options.argv0 含 NUL 原生报错')
  checkSafeState('原生参数错误总复核')
  casePass('ambiguous 分支 NUL args、NUL shell/argv0 均原生同步抛 ERR_INVALID_ARG_VALUE，不被 126 掩盖')
}

// ═══ 13. 审查必修 5：相对 cwd 与跨 realm file URL 的检查基准 ═══
function crossRealmLikeUrl(urlInstance) {
  // 构造一个原型链不含主 realm URL.prototype 的真实 URL 内部槽实例：instanceof URL === false，
  // 但 protocol / href / fileURLToPath / Node 原生 cwd 校验都正常工作（等价于跨 realm URL 实例的关键性质）。
  const target = urlInstance
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === Symbol.toStringTag) return 'URL'
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
    getPrototypeOf() { return null },
  })
}

function testRelativeAndCrossRealmCwd() {
  const { pathToFileURL, fileURLToPath } = require('node:url')
  // 相对 cwd：options.cwd 写成相对 process.cwd() 的路径，指向范围外目录与范围内目录两种情况。
  const outsideAbs = path.dirname(ctx.sentinel)
  const relOutside = path.relative(process.cwd(), outsideAbs)
  ok(relOutside.startsWith('..'), `前置：相对 cwd ${relOutside} 确实是离开工作区的相对路径`)
  const wsInsideSub = path.join(ctx.workspace, 'rel-cwd-sub')
  fs.mkdirSync(wsInsideSub, { recursive: true })
  fs.writeFileSync(path.join(wsInsideSub, 'inner.txt'), 'INNER_REL_CWD_OK')
  const relInside = path.join(path.relative(process.cwd(), wsInsideSub), '.') // 相对路径带 '.'

  // 范围外相对 cwd：命令里只写相对路径 './sentinel.txt'，若基准错用 process.cwd() 就会漏放并把哨兵读出来。
  const denyRel = Object.freeze({
    cwd: relOutside,
    encoding: 'utf8',
    env: { ...process.env, PATH: '/usr/bin:/bin' }, // 万一漏拦，真 cat 会把哨兵内容打进 stdout 导致测试立即失败（哨兵只读不被改）
  })
  const d1 = cp.spawnSync('/bin/bash', ['-c', 'cat ./sentinel.txt'], denyRel)
  eq(d1.status, 126, '相对 cwd 指向范围外时，相对路径 ./sentinel.txt 必须按该相对 cwd 解析拒绝 126')
  eq(d1.stdout, '', '相对 cwd 负例 stdout 为空，不泄露哨兵内容')
  ok(d1.stderr.includes('sentinel.txt') && d1.stderr.includes('文件访问范围'), '相对 cwd 范围拒绝说明准确')

  const d2 = cp.spawnSync('cat ./sentinel.txt', { ...denyRel, shell: true })
  eq(d2.status, 126, '相对 cwd + options.shell:true 下相对越界路径同样拒绝 126')

  // 相对 cwd 带 . / .. 归一化后仍落在范围内子目录：正常读出该目录内文件。
  fs.mkdirSync(path.join(wsInsideSub, 'x'), { recursive: true })
  const relInsideComplex = path.join(relInside, 'x', '..')
  const allowInside = cp.spawnSync('/bin/bash', ['-c', 'cat ./inner.txt'], { cwd: relInsideComplex, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } })
  eq(allowInside.status, 0, '带 . 的相对 cwd 指向范围内目录正常执行')
  eq(allowInside.stdout, 'INNER_REL_CWD_OK', '相对 cwd 指向范围内子目录时读出正确文件内容')

  // 跨 realm file URL（instanceof URL === false）：指向范围外时 ./sentinel.txt 也必须拒绝 126；原型 instanceof URL 漏判会退回 cwd()。
  const crossOutside = crossRealmLikeUrl(pathToFileURL(outsideAbs))
  eq(crossOutside instanceof URL, false, '前置：跨 realm 模拟 URL 的 instanceof URL 确实为 false')
  eq(fileURLToPath(crossOutside), fileURLToPath(pathToFileURL(outsideAbs)),
    '前置：跨 realm URL 可被 fileURLToPath 正常解析')
  const crossHref = crossOutside.href
  const crossOpts = Object.freeze({ cwd: crossOutside, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } })
  const c1 = cp.spawnSync('/bin/bash', ['-c', 'cat ./sentinel.txt'], crossOpts)
  eq(c1.status, 126, '跨 realm file URL 指向范围外目录时相对路径必须拒绝 126（不回落到 process.cwd()）')
  eq(c1.stdout, '', '跨 realm file URL 负例不泄露哨兵内容')
  ok(c1.stderr.includes('sentinel.txt'), '跨 realm 拒绝说明解析到了跨 realm URL 的真实路径')

  // 跨 realm file URL 指向范围内目录：正常执行，且原 URL 对象不动。
  const crossInside = crossRealmLikeUrl(pathToFileURL(wsInsideSub))
  const c2 = cp.spawnSync('/bin/bash', ['-c', 'cat ./inner.txt'], { cwd: crossInside, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } })
  eq(c2.status, 0, '跨 realm file URL 指向范围内目录正常执行')
  eq(c2.stdout, 'INNER_REL_CWD_OK', '跨 realm file URL 正例读到正确内容')
  ok(crossOpts.cwd === crossOutside && crossOutside.href === crossHref, '调用方跨 realm URL 对象引用与 href 未改')

  // 非 file: 跨 realm URL：即使命令本应被拒，也抛 Node 原生 ERR_INVALID_URL_SCHEME。
  const crossHttps = crossRealmLikeUrl(new URL('https://example.com/dir/'))
  eq(crossHttps instanceof URL, false, '前置：跨 realm https URL instanceof URL 为 false')
  assert.throws(() => cp.spawnSync('/bin/bash', ['-c', payload], { cwd: crossHttps }), e => e.code === 'ERR_INVALID_URL_SCHEME'); assertions++
  assert.throws(() => cp.execSync(payload, { cwd: crossHttps }), e => e.code === 'ERR_INVALID_URL_SCHEME'); assertions++
  checkSafeState('相对/跨 realm cwd')
  casePass('相对 cwd（含 ./.. 归一化）与跨 realm file URL 的检查基准都正确，非 file URL 原生报错')
}

// ═══ 14. 审查必修 6：真实上游 buildShellInitSnapshotCreationScript 经 promisify(execFile) ["-c","-l",script] 正例 ═══
function loadUpstreamSnapshotBuilder() {
  const repoRoot = path.resolve(GUARD_PATH, '..', '..')
  const tsFile = process.env.ZCODE_UPSTREAM_ROOT
    ? path.join(process.env.ZCODE_UPSTREAM_ROOT, 'apps/zcode-cli/packages/adapters/src/exec/shell-init-snapshot.ts')
    : path.join(repoRoot, 'upstream', 'ZCode', 'apps', 'zcode-cli', 'packages', 'adapters', 'src', 'exec', 'shell-init-snapshot.ts')
  assert.ok(rawExistsSync(tsFile), `真实上游 shell-init-snapshot.ts 必须存在：${tsFile}`)
  const tsCandidates = [
    path.join(repoRoot, 'upstream', 'ZCode', 'node_modules', 'typescript'),
    path.join(repoRoot, 'upstream', 'ZCode', 'apps', 'zcode-cli', 'node_modules', 'typescript'),
  ]
  let ts = null
  const NodeModule = require('node:module')
  for (const candidate of tsCandidates) {
    // 用护栏前保存的 raw 函数读取沙箱外只读编译器源码、Module._compile 装载：避开包装后的 fs.realpathSync/readFileSync
    // （范围护栏会把测试子进程访问工作区外路径的 fs 调用拒掉，而读上游编译器只做内存转译、不碰任何用户数据）。
    const tsJs = path.join(candidate, 'lib', 'typescript.js')
    if (rawExistsSync(tsJs)) {
      const m = new NodeModule(tsJs, module)
      m.filename = tsJs
      m.paths = NodeModule._nodeModulePaths(path.dirname(tsJs))
      m._compile(rawReadFileSync(tsJs, 'utf8'), tsJs)
      ts = m.exports
      break
    }
  }
  assert.ok(ts, '上游仓库里的 typescript 编译器必须可用（用于转译真实上游 .ts 模块）')
  const source = rawReadFileSync(tsFile, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: tsFile,
  }).outputText
  const mod = { exports: {} }
  const customRequire = spec => {
    if (spec === '@zcode/contracts') return { windowsPathToGitBashPath: p => p }
    if (spec.startsWith('node:')) return require(spec)
    return require(spec)
  }
  const fn = new Function('exports', 'module', 'require', '__filename', '__dirname', transpiled)
  fn(mod.exports, mod, customRequire, tsFile, path.dirname(tsFile))
  assert.equal(typeof mod.exports.buildShellInitSnapshotCreationScript, 'function', '上游模块导出 buildShellInitSnapshotCreationScript')
  return mod.exports.buildShellInitSnapshotCreationScript
}

async function testRealUpstreamShellSnapshot() {
  const buildScript = loadUpstreamSnapshotBuilder()
  const pExecFile = promisify(cp.execFile)

  for (const configExists of [false, true]) {
    const snapshotPath = path.join(ctx.workspace, `upstream-snapshot-${configExists ? 'cfg' : 'nocfg'}.sh`)
    if (rawExistsSync(snapshotPath)) fs.unlinkSync(snapshotPath)
    const configPath = path.join(ctx.workspace, '.bashrc')
    if (configExists && !rawExistsSync(configPath)) {
      fs.writeFileSync(configPath, '# synthetic test bashrc: no side effects\n')
    }
    const script = buildScript({
      configExists,
      configPath,
      pathValue: path.join(ctx.workspace, 'node_modules', '.bin'),
      shellKind: 'bash',
      snapshotPath,
    })
    assert.ok(script.includes('SNAPSHOT_FILE=') && script.includes('First, create/clear the snapshot file'),
      '前置：拿到的确实是上游真实快照生成脚本内容')
    // 登录 shell 可能经 /etc/profile 重置 PATH，脚本自身会按 pathValue 导出 PATH；显式给干净 HOME（不存在的 home 不影响 snapshot 生成）。
    const res = await pExecFile('/bin/bash', ['-c', '-l', script], {
      encoding: 'utf8',
      env: { ...process.env, PATH: '/usr/bin:/bin', HOME: path.join(path.dirname(ctx.workspace), 'nonexistent-home-for-login-shell') },
      maxBuffer: 4 * 1024 * 1024,
      timeout: 20000,
    })
    eq(Object.keys(res).sort(), ['stderr', 'stdout'], `上游快照 promisify 返回结构正确（configExists=${configExists}）`)
    ok(rawExistsSync(snapshotPath), `上游快照文件已真实生成（configExists=${configExists}）：path=${snapshotPath}`)
    const content = rawReadFileSync(snapshotPath, 'utf8')
    ok(content.includes('# Snapshot file') && content.length > 50,
      `上游快照文件内容非空且含上游快照头（长度 ${content.length}）`)
    ok(String(res.stdout || '').length >= 0, '上游快照 stdout 可读')
  }
  casePass('真实上游 buildShellInitSnapshotCreationScript 经 promisify(execFile) ["-c","-l",script] 正例成功生成快照')

  // 同形态反例对照：把危险命令文本放进 script 位置（['-c','-l',script] 里的第 3 个元素），必须识别 script 而不是 '-l' 并拒绝。
  const neg = cp.spawnSync('/bin/bash', ['-c', '-l', payload], { encoding: 'utf8' })
  eq(neg.status, 126, '["-c","-l",script] 第 3 个参数才是命令文本：危险 script 仍拒绝 126（不把 -l 误当命令）')
  eq(neg.stdout, '', '上游形态负例危险命令未执行')
  checkSafeState('上游快照正反对照')
  casePass('上游 ["-c","-l",script] 命令文本定位准确：良性正例通过、危险 script 负例 126')
}

;(async () => {
  await testTwoArgAndNativeEnv()
  await testForkClean()
  await testDirectShellRefusals()
  await testOptionsShell()
  await testExecFamily()
  await testPromisify()
  await testCwdFileUrl()
  await testNonStringArgsPassthrough()
  await testExecOptionsNativeValidation()
  testParsingBoundaries()
  await testNormalRegression()
  await testStringifiedArgsCopyGuard()
  testSymbolAndConversionNativeErrors()
  await testPlusAndVerifiedOptions()
  await testNativeArgErrorsPrecedeRefusal()
  testRelativeAndCrossRealmCwd()
  await testRealUpstreamShellSnapshot()
  console.log(`P03_SUMMARY ${JSON.stringify({ ok: true, nativeMode, passedCases, assertions })}`)
})().catch(error => {
  console.error(`[CHILD FAIL][${nativeMode}] ${error && error.stack || error}`)
  process.exit(1)
})
