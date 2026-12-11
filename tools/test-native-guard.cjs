#!/usr/bin/env node
// 验证原生护栏在开发机上能验的两半（1.5.8）：规则文件的生成、引擎护栏起子进程时把原生那一层带上。
//
//   node tools/test-native-guard.cjs
//
// 原生护栏本体（tools/native/guard.c）是 arm64 的程序，开发机上跑不了，那部分在手机上验（见 docs/1.5.8-方案与实测.md）。
// 这里钉住的是它和引擎之间的接口：
//   1. 规则文件（engine/guard-rules.cjs）里的目录必须和 file-guard.cjs 的判定函数算出来的一模一样——两层永远一致；
//      借判定函数的时候不能把护栏装进本进程；「整个存储」那一档不限制范围；
//   2. file-guard.cjs 起 shell 的时候，开了开关就把护栏库和规则文件放进子进程的环境；没开、库不在、范围不设限时都不放。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const engineDir = path.resolve(__dirname, '..', 'engine')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-native-guard-')))
const appDir = path.join(root, 'app')
const home = path.join(appDir, 'files', 'home')
const workspace = path.join(home, '.zcode', 'workspace', 'ws')
for (const dir of [workspace, path.join(appDir, 'files', 'run'), path.join(appDir, 'files', 'logs'), path.join(appDir, 'files', 'engine')]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(appDir, 'files', 'engine', 'main.mjs'), '// engine')
fs.copyFileSync(path.join(engineDir, 'file-guard.cjs'), path.join(appDir, 'files', 'engine', 'file-guard.cjs'))
fs.copyFileSync(path.join(engineDir, 'hardline.cjs'), path.join(appDir, 'files', 'engine', 'hardline.cjs'))
const nativeDir = path.join(root, 'native')
fs.mkdirSync(nativeDir)
// 一份假的护栏库：引擎护栏只看这个文件在不在，不去加载它（加载是子进程的动态加载器做的事）。
const fakeGuard = path.join(nativeDir, 'libzcguard.so')
fs.writeFileSync(fakeGuard, '# not a real library\n')

let passed = 0
function test(name, body) {
  body()
  passed++
}

// 电脑上的 node 在这个进程里本来就不受 AT_SECURE 的影响，file-guard.cjs 会照常把护栏装进 require 它的进程。
// 借判定函数的那一步只认 ZCODE_P26_FILE_GUARD_DRY，和这个无关。

try {
  // ── 1. 规则文件 ────────────────────────────────────────────────────────
  test('规则文件里的目录和判定函数算出来的一致，另外带上 /dev', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const file = writeGuardRules({ env, log: () => {} })
    assert.equal(file, path.join(appDir, 'files', 'run', 'guard-rules.json'))
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    // 用同一个判定函数再算一遍（只拿规则，什么都不包装），两边必须一模一样。
    process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
    const { create } = require(path.join(engineDir, 'file-guard.cjs'))
    const rules = create({ scope: 'downloads', appDir, env })
    assert.deepEqual(written.rw, [...rules.rwRoots, '/dev'])
    assert.deepEqual(written.ro, rules.roRoots)
    assert.deepEqual(written.protected, rules.protectedRoots)
    // 秘密目录：受保护里头的这几处连读都拦（偏好、数据库、无线调试私钥、签名、证书）。
    assert.deepEqual(written.secret.map(item => item.slice(appDir.length + 1)),
      ['shared_prefs', 'databases', 'files/adbw', 'files/signing', 'files/certs'])
    for (const item of written.secret) assert.ok(written.protected.includes(item), `${item} 应当在受保护名单里`)
    assert.equal(written.scope, 'downloads')
    assert.equal(written.log, path.join(appDir, 'files', 'logs', 'zcguard.log'))
    // 工作区在可写的范围里；引擎目录在受保护的名单里（只许读）。
    assert.ok(written.rw.some(dir => workspace.startsWith(dir + '/')))
    assert.ok(written.protected.includes(path.join(appDir, 'files', 'engine')))
    // 权限：这个文件是护栏的规则，只许本人读。
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    // 写的时候不留下临时文件。
    assert.deepEqual(fs.readdirSync(path.join(appDir, 'files', 'run')), ['guard-rules.json'])
  })

  test('借判定函数不会把护栏装进本进程', () => {
    // 上面那一步如果走错了路（把 file-guard.cjs 当普通模块加载了），这个进程的 fs 和 child_process 就已经被包装过。
    assert.equal(globalThis[Symbol.for('zcode.p26.fileGuard')], undefined, 'writeGuardRules 不该把护栏装进调用它的进程')
    assert.equal(String(require('node:child_process').spawn).includes('native'), false)
  })

  test('「整个存储」那一档不限制范围', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const file = writeGuardRules({ env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'storage', HOME: home }, log: () => {} })
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(written.rw, ['/'])
    assert.equal(written.scope, 'storage')
  })

  test('算不出来的时候如实返回 null、不写文件', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const notes = []
    assert.equal(writeGuardRules({ env: { HOME: home }, log: line => notes.push(line) }), null)
    assert.match(notes[0], /no app dir/)
    assert.equal(writeGuardRules({ env: { ZCODE_P26_APP_DIR: appDir }, engineDir: path.join(root, 'no-such-engine'), log: line => notes.push(line) }), null)
    assert.ok(notes.some(line => /did not provide/.test(line)))
  })

  // ── 2. 引擎护栏起子进程 ─────────────────────────────────────────────────
  const child = `
    const childProcess = require('node:child_process')
    const spawned = childProcess.spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, rules: process.env.ZCODE_GUARD_RULES || null }))'], { encoding: 'utf8' })
    process.stdout.write(spawned.stdout)
  `
  const envWith = extra => ({ PATH: process.env.PATH, HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine'), ZCODE_NATIVE_DIR: nativeDir, ZCODE_GUARD_RULES: '/x/run/guard-rules.json', ...extra })
  const run = env => spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), '-e', child], { encoding: 'utf8', env })

  test('开关开着：子进程的环境里有护栏库和规则文件', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: fakeGuard, rules: '/x/run/guard-rules.json' })
  })

  test('开关没开：不放', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '0' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
  })

  test('护栏库不在：不放，并且日志里说明', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1', ZCODE_NATIVE_DIR: path.join(root, 'empty') }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
    assert.match(result.stderr, /native guard is on, but .* does not exist/)
  })

  test('「整个存储」那一档：引擎护栏本来就不限制范围，不放', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1', ZCODE_P26_FILE_SCOPE: 'storage' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
  })

  test('调用方自己给了环境：在它的基础上加，不动它给的那个对象', () => {
    // 起一个子进程，让它用自己给的环境再起一个，然后打印出来。
    const nested = `
      const childProcess = require('node:child_process')
      const mine = { PATH: process.env.PATH, MY_OWN: 'kept' }
      const spawned = childProcess.spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, own: process.env.MY_OWN || null }))'], { encoding: 'utf8', env: mine })
      process.stdout.write(spawned.stdout + JSON.stringify({ untouched: Object.keys(mine) }))
    `
    const result = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), '-e', nested], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '1' }) })
    assert.equal(result.status, 0, result.stderr)
    const [line, tail] = result.stdout.split('\n')
    assert.deepEqual(JSON.parse(line), { preload: fakeGuard, own: 'kept' })
    assert.deepEqual(JSON.parse(tail), { untouched: ['PATH', 'MY_OWN'] })
  })

  test('exec、execFile（和同步版）、fork 起的子进程也带上护栏库和规则文件', () => {
    // 这几个入口在 Node 内部不走导出的 child_process.spawn，以前拿不到（2026-12-11 用探针证实）。
    // 每个入口起一个子进程，让它把自己的环境打印出来；fork 要一个真正的脚本文件，写在护栏允许的主目录里。
    const viaExecFamily = `
      const childProcess = require('node:child_process')
      const fs = require('node:fs'), path = require('node:path')
      const assert = require('node:assert/strict')
      const probe = path.join(process.env.HOME, 'zc-exec-probe-' + process.pid + '.cjs')   // 写在主目录里：这个用例的临时目录在允许范围之外
      fs.writeFileSync(probe, 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, rules: process.env.ZCODE_GUARD_RULES || null }))')
      // exec / execSync 的命令文本里不能出现 node 的路径（开发机上它在允许范围之外，命令文本检查会拒）：
      // 用一个主目录里的小脚本转一下，node 的路径通过环境变量给它。
      const launcher = path.join(process.env.HOME, 'zc-exec-probe.sh')
      fs.writeFileSync(launcher, '#!/bin/sh\\nexec "$ZC_NODE" "$ZC_PROBE"\\n', { mode: 0o755 })
      const withNode = { env: { ...process.env, ZC_NODE: process.execPath, ZC_PROBE: probe } }
      const expected = JSON.stringify({ preload: ${JSON.stringify(fakeGuard)}, rules: '/x/run/guard-rules.json' }) + '\\n'
      const callback = fn => new Promise((resolve, reject) => fn((error, stdout) => error ? reject(error) : resolve(stdout)))
      ;(async () => {
        assert.equal(await callback(done => childProcess.execFile(process.execPath, [probe], done)), expected)
        assert.equal(await callback(done => childProcess.execFile(process.execPath, [probe], { cwd: process.env.HOME }, done)), expected)   // 带上调用方自己的选项
        assert.equal(await callback(done => childProcess.exec(launcher, withNode, done)), expected)
        assert.equal(String(childProcess.execFileSync(process.execPath, [probe])), expected)
        assert.equal(String(childProcess.execSync(launcher, withNode)), expected)
        const forked = await new Promise((resolve, reject) => {
          const child = childProcess.fork(probe, [], { silent: true })   // fork 默认让子进程继承输出，想读到要显式要管道
          let text = ''
          child.stdout.on('data', chunk => { text += chunk })
          child.on('error', reject)
          child.on('close', () => resolve(text))
        })
        assert.equal(forked, expected)
        fs.rmSync(probe, { force: true })
        fs.rmSync(launcher, { force: true })
        console.log('exec family ok')
      })().catch(error => { console.error(error); process.exit(1) })
    `
    // 父进程要从脚本文件启动，不能用 -e：fork 会把启动参数（-e 和整段脚本）原样带给子进程。
    const parent = path.join(home, 'exec-family.cjs')
    fs.writeFileSync(parent, viaExecFamily)
    const result = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), parent], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '1' }) })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /exec family ok/)
    // 开关关着：这几个入口也不放（和 spawn 一样）。
    fs.writeFileSync(parent, viaExecFamily.replace(JSON.stringify(fakeGuard), 'null'))   // 模板已经展开过了，替换展开后的那个路径
    const off = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), parent], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '0' }) })
    assert.equal(off.status, 0, off.stderr)
    assert.match(off.stdout, /exec family ok/)
  })

  test('原生库目录的校验清单和目录里的文件对得上（tools/jni-manifest.py --check）', () => {
    // 这份清单以前没人核对：1.6.4 发出去的那份就有 3 行对不上、1 个没登记（2026-12-11 查明）。
    // 现在只有一个地方写它，出包前和这里各核对一遍。
    const check = spawnSync('python3', ['-I', path.resolve(__dirname, 'jni-manifest.py'), '--check'], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr || check.stdout)
    assert.match(check.stdout, /都在清单里，sha256 全部一致/)
  })

  test('编出来的四个原生程序和源码对得上', () => {
    const check = spawnSync('bash', [path.resolve(__dirname, 'build-native.sh'), '--check'], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr || check.stdout)
    assert.match(check.stdout, /都和源码对得上/)
  })

  console.log(`ok：${passed} 组检查全部通过（规则文件和判定函数一致、不把护栏装进本进程、起子进程时按开关带上）`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
