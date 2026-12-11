#!/usr/bin/env node
// 验证「原生模块（.node）的加载核对」（engine/android-env.cjs 第 8 段）。
//
//   node tools/test-node-dlopen-guard.cjs
//
// 背景：1.6.5 起 npm 的闸门按「包名 + 版本 + 原生文件 sha256」放行了一小批原生包。装完核对过一次不够——
// node_modules 是可写的，装完之后换掉那个 .node 就绕过去了。所以加载的那一刻再核一次：引擎目录里的原生库
// （随安装包发、只读）直接放行，名单里的必须摘要对得上，其余一律拒绝。
//
// 这里验四件事：引擎目录里的放行（交给真加载器，报的是它自己的错）、别处的非白名单文件被拒并说清原因、
// 预载脚本缺 scan.mjs 时照常启动（不因为核对装不上就把进程弄死）、Worker 线程重复预载不重复包装。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const engineDir = path.resolve(__dirname, '..', 'engine')
const preload = path.join(engineDir, 'android-env.cjs')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-dlopen-')))
let passed = 0
const test = (name, body) => { body(); passed++ }

// 一个假引擎目录：npm/scan.mjs 转发到真的那份（核对逻辑用真的），别的都在它自己里面。
const fakeEngine = path.join(root, 'engine')
fs.mkdirSync(path.join(fakeEngine, 'npm'), { recursive: true })
fs.writeFileSync(path.join(fakeEngine, 'npm', 'scan.mjs'), `export * from ${JSON.stringify(path.join(engineDir, 'npm', 'scan.mjs'))};\n`)
const insideNative = path.join(fakeEngine, 'pty.node')
fs.writeFileSync(insideNative, 'not a real library\n')
const outsideNative = path.join(root, 'evil.node')
fs.writeFileSync(outsideNative, 'not a real library\n')

const run = (code, extra) => spawnSync(process.execPath, ['--require', preload, '-e', code], {
  encoding: 'utf8',
  env: { ...process.env, ZCODE_ENGINE_DIR: fakeEngine, HOME: path.join(root, 'home'), ...extra },
})

test('引擎目录里的原生库直接放行：报的是真加载器自己的错（说明确实交给它了）', () => {
  const result = run(`try { process.dlopen({ exports: {} }, ${JSON.stringify(insideNative)}, {}) } catch (error) { console.log('ERR ' + error.message.split('\\n')[0]) }`)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^ERR /)
  assert.doesNotMatch(result.stdout, /文件访问范围/, '引擎目录里的原生库不该被我们自己拦')
})

test('名单外的原生模块被拒，说清是哪个文件、为什么', () => {
  const result = run(`try { process.dlopen({ exports: {} }, ${JSON.stringify(outsideNative)}, {}) ; console.log('LOADED') } catch (error) { console.log('ERR ' + error.message) }`)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^ERR \[文件访问范围\] 这个原生模块不能加载/)
  assert.match(result.stdout, /不在名单里/)
  assert.match(result.stderr, /refused to load a native module/)
})

test('同一个文件再加载一次也照样拒（不是只拦第一次）', () => {
  const result = run(`
    const file = ${JSON.stringify(outsideNative)}
    let count = 0
    for (let i = 0; i < 3; i++) { try { process.dlopen({ exports: {} }, file, {}) } catch { count++ } }
    console.log('refused ' + count)
  `)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /refused 3/)
})

test('预载脚本找不到 npm/scan.mjs（老引擎包）时照常启动，只是记一行', () => {
  const bare = path.join(root, 'bare-engine')
  fs.mkdirSync(bare, { recursive: true })
  const result = run(`try { process.dlopen({ exports: {} }, ${JSON.stringify(outsideNative)}, {}) } catch (error) { console.log('ERR') }`, { ZCODE_ENGINE_DIR: bare })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /ERR/)   // 没有核对，交给真加载器（它自己会拒绝这不是 ELF）
  assert.match(result.stderr, /native module check unavailable/)
})

test('Worker 线程重复预载不会把包装套两遍', () => {
  const result = run(`
    const { Worker } = require('node:worker_threads')
    const w = new Worker('process.getBuiltinModule ? 0 : 0', { eval: true })
    w.on('exit', () => console.log('worker ok'))
  `)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /worker ok/)
  // 主线程里只装一次：标记只有一个，里面是真的函数，不是套娃。
  const twice = run(`
    const before = process.dlopen
    require(${JSON.stringify(preload)})
    console.log(process.dlopen === before ? 'same' : 'wrapped-again')
  `)
  assert.equal(twice.status, 0, twice.stderr)
  assert.match(twice.stdout, /same/)
})

fs.rmSync(root, { recursive: true, force: true })
console.log(`ok：${passed} 组检查全部通过（引擎目录放行、名单外拒绝、重复加载照样拒、缺依赖不崩、重复预载不套娃）`)
