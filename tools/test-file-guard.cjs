#!/usr/bin/env node
// 验证引擎的文件访问护栏（engine/file-guard.cjs）。
//
//   node tools/test-file-guard.cjs
//
// 在开发机上做两件事：
//   1. 只拿护栏的判定规则来测（ZCODE_P26_FILE_GUARD_DRY=1，什么都不包装）：路径属于哪一档、真实路径、命令文本检查。
//   2. 起一个真的带护栏的 Node 子进程，实际调用文件接口和启动 shell，看放行和拒绝对不对。
// 护栏本身不要为了测试改动。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const guardPath = path.resolve(__dirname, '..', 'engine', 'file-guard.cjs')

// ── 假的 App 目录 ───────────────────────────────────────────────────────────
// 用解析过符号链接的路径：macOS 的临时目录本身就在一个符号链接后面，而护栏判的是真实路径。
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-p26-guard-')))
const appDir = path.join(root, 'app')
const home = path.join(appDir, 'files', 'home')
const workspace = path.join(home, '.zcode', 'workspace', 'ws')
const engineDir = path.join(appDir, 'files', 'engine')
const outside = path.join(root, 'outside')
for (const dir of [workspace, engineDir, path.join(appDir, 'files', 'bin'), outside]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(workspace, 'a.txt'), 'in workspace')
fs.writeFileSync(path.join(engineDir, 'main.mjs'), '// engine')
fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside')
// 工作区里一个指向外面的符号链接，和一个还不存在的新文件。
fs.symlinkSync(outside, path.join(workspace, 'link'))

process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
const { create } = require(guardPath)
const rules = create({ scope: 'downloads', appDir, env: { HOME: home, TMPDIR: path.join(root, 'tmp') } })
const downloads = '/storage/emulated/0/Download'
let passed = 0

function test(name, body) {
  body()
  passed++
}

// ── 1. 判定规则 ─────────────────────────────────────────────────────────────
test('路径属于哪一档', () => {
  assert.equal(rules.classify(rules.realPath(path.join(workspace, 'a.txt'))), 'rw')
  assert.equal(rules.classify(rules.realPath(path.join(workspace, 'no-such-file.txt'))), 'rw')
  assert.equal(rules.classify(rules.realPath(path.join(engineDir, 'main.mjs'))), 'rw')
  assert.equal(rules.classify(rules.realPath('/storage/emulated/0/Android/data/app/files/x')), 'rw')
  assert.equal(rules.classify(rules.realPath(downloads + '/a.pdf')), 'rw')
  assert.equal(rules.classify(rules.realPath(downloads)), 'rw')
  assert.equal(rules.classify(rules.realPath('/storage/emulated/0/DCIM/a.jpg')), 'none')
  assert.equal(rules.classify(rules.realPath('/storage/emulated/0')), 'none')
  assert.equal(rules.classify(rules.realPath('/data/local/tmp/x')), 'none')
  assert.equal(rules.classify(rules.realPath('/etc/hosts')), 'none')
  assert.equal(rules.classify(rules.realPath('/system/bin/sh')), 'ro')
  assert.equal(rules.classify(rules.realPath('/data/app/x/lib/arm64/librg.so')), 'ro')
  assert.equal(rules.classify(rules.realPath('/proc/self/status')), 'ro')
  assert.equal(rules.classify(rules.realPath('/dev/null')), 'rw')
  assert.equal(rules.classify(rules.realPath('/')), 'none')
})

test('真实路径：符号链接、还不存在的目标、..', () => {
  assert.equal(rules.realPath(path.join(workspace, 'link', 'secret.txt')), path.join(outside, 'secret.txt'))
  assert.equal(rules.realPath(path.join(workspace, 'link', 'new.txt')), path.join(outside, 'new.txt'))
  assert.equal(rules.classify(rules.realPath(path.join(workspace, 'link', 'new.txt'))), 'none')
  assert.equal(rules.realPath(path.join(workspace, '..', '..', '..', '..', 'engine', 'main.mjs')), path.join(engineDir, 'main.mjs'))
  assert.equal(rules.classify(rules.realPath(path.join(workspace, '..', '..', '..', '..', '..', '..', 'outside', 'secret.txt'))), 'none')
})

test('受保护的目录', () => {
  assert.equal(rules.isProtected(rules.realPath(path.join(engineDir, 'main.mjs'))), true)
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'bin', 'bash'))), true)
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'home', '.zcode', 'cli', 'config.json'))), false)
  assert.equal(rules.isProtected(rules.realPath(path.join(workspace, '..', '..', '..', '..', 'engine', 'x.cjs'))), true)
})

const inWorkspace = command => rules.offendingPath(command, workspace, {})

test('命令文本：工作区和 Download 里的操作放行', () => {
  for (const command of [
    'ls', 'ls -la', 'cat a.txt', 'cat ./a.txt', 'cat ../other.txt', 'rm -rf build', 'echo hi > out.txt', 'echo hi >> out.txt', 'echo hi 2>/dev/null',
    'echo hi 2>&1', 'cat a.txt > b.txt', `cat ${downloads}/x.pdf`, `ls ${downloads}`, 'tar -xf /sdcard/Download/a.tar.gz',
    'rm -rf ~', 'ls ~/.zcode', 'cd sub && make', 'cd .. && ls', 'cat < a.txt', 'curl https://example.com/a?b=1',
    'grep -r "TODO" .', 'git commit -m "fix the thing"', 'find . -name x -type f', 'D=./build; ls $D', 'export X=$HOME/x',
    'cat > notes.txt <<EOF\nsee /sdcard/DCIM/x\nEOF', 'printf "%s" ok',
  ]) {
    assert.equal(inWorkspace(command), null, command)
  }
})

test('命令文本：范围外的路径一律拒绝', () => {
  const cases = [
    ['ls /sdcard/DCIM', '/sdcard/DCIM'],
    ['cat /storage/emulated/0/Pictures/a.jpg', '/storage/emulated/0/Pictures/a.jpg'],
    ['cat /sdcard/Download/../Pictures/a.jpg', '/sdcard/Pictures/a.jpg'],
    ['cd /sdcard && rm -rf *', '/sdcard'],
    ['cd ../../../../../../outside && ls', path.join(root, 'outside')],
    ['echo hi > /sdcard/x.txt', '/sdcard/x.txt'],
    ['echo hi >/sdcard/x.txt', '/sdcard/x.txt'],
    ['D=/storage/emulated/0; ls $D/DCIM', '/storage/emulated/0'],
    ['D=/sdcard/Download; cat $D/../Pictures/a.jpg', '/sdcard/Pictures/a.jpg'],
    ['cat $(ls /sdcard/DCIM)', '/sdcard/DCIM'],
    ['python3 -c "open(\'/sdcard/x\', \'w\')"', '/sdcard/x'],
    ['echo "/sdcard/DCIM"', '/sdcard/DCIM'],
    ['cat /data/local/tmp/x', '/data/local/tmp/x'],
    ['ls /', '/'],
    ['cp a.txt /etc/hosts', '/etc/hosts'],
    ['cat `ls /sdcard`', '/sdcard'],
    ['X=/sdcard; ls "$X/DCIM"', '/sdcard'],
  ]
  for (const [command, expected] of cases) {
    const bad = inWorkspace(command)
    assert.ok(bad, command)
    assert.equal(bad, expected, command)
  }
})

test('命令文本：受保护的目录连提都不许提', () => {
  const engineFile = path.join(engineDir, 'main.mjs')
  assert.equal(inWorkspace(`cat ${engineFile}`), engineFile)
  assert.equal(inWorkspace('cat ../../../../engine/main.mjs'), engineFile)
  assert.equal(inWorkspace(`sed -i s/a/b/ ${engineFile}`), engineFile)
})

test('整个存储那一档不拦共享存储', () => {
  const wide = create({ scope: 'storage', appDir, env: { HOME: home } })
  assert.equal(wide.classify(wide.realPath('/storage/emulated/0/DCIM/a.jpg')), 'rw')
  assert.equal(wide.offendingPath('ls /sdcard/DCIM', workspace, {}), null)
  assert.equal(wide.offendingPath('ls /etc', workspace, {}), '/etc')
})

// ── 2. 真的装上护栏的子进程 ─────────────────────────────────────────────────
// 子进程里的检查：一律用断言，任何一条不对都会让进程以非零退出。
const childScript = `
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const [workspace, appDir, outside] = ${JSON.stringify([workspace, appDir, outside])}
const denied = fn => assert.throws(fn, error => error.code === 'EACCES' && /file access scope/.test(error.message))
const deniedAsync = fn => assert.rejects(fn, error => error.code === 'EACCES' && /file access scope/.test(error.message))
process.chdir(workspace)
;(async () => {
  // 放行：工作区里读写、新建、重命名。
  assert.equal(fs.readFileSync('a.txt', 'utf8'), 'in workspace')
  fs.writeFileSync('b.txt', 'new')
  fs.appendFileSync('b.txt', '!')
  fs.renameSync('b.txt', 'c.txt')
  fs.mkdirSync('sub', { recursive: true })
  fs.writeFileSync(path.join('sub', 'd.txt'), 'x')
  fs.rmSync('sub', { recursive: true })
  assert.equal(fs.promises.readFile(path.join(workspace, 'a.txt')) instanceof Promise, true)
  await fs.promises.writeFile('async.txt', 'ok')
  assert.deepEqual(fs.readdirSync('.').sort(), ['a.txt', 'async.txt', 'c.txt', 'link'])
  fs.closeSync(fs.openSync('c.txt', 'r+'))
  fs.closeSync(fs.openSync('/dev/null', 'w'))
  const handle = await fs.promises.open('c.txt', 'r+')
  await handle.writeFile('via handle')
  await handle.close()
  // 放行：系统的只读目录（开发机上 /proc 不存在，所以只要求不是因为护栏而失败）。
  try { fs.realpathSync('/proc/self') } catch (error) { assert.notEqual(error.code, 'EACCES') }
  try { fs.readFileSync('/system/bin/sh') } catch (error) { assert.notEqual(error.code, 'EACCES') }
  // 拒绝：范围外的读和写。
  denied(() => fs.readFileSync('/etc/hosts'))
  await deniedAsync(() => fs.promises.readFile('/etc/hosts'))
  denied(() => fs.statSync('/data/local/tmp'))
  denied(() => fs.mkdirSync('/data/local/tmp/x'))
  denied(() => fs.writeFileSync('/storage/emulated/0/DCIM/x.jpg', 'x'))
  denied(() => fs.openSync('/storage/emulated/0/DCIM/x.jpg', 'w'))
  // 拒绝：只读目录里写。
  denied(() => fs.writeFileSync('/system/x', 'x'))
  denied(() => fs.renameSync('a.txt', '/system/x'))
  denied(() => fs.copyFileSync('a.txt', '/system/x'))
  // 拒绝：经符号链接或 .. 绕出去。
  denied(() => fs.readFileSync('link/secret.txt'))
  await deniedAsync(() => fs.promises.writeFile('link/new.txt', 'x'))
  denied(() => fs.readFileSync(path.join(workspace, '..', '..', '..', '..', '..', '..', 'outside', 'secret.txt')))
  // 拒绝：受保护的目录里写（引擎代码、自带的程序）。
  denied(() => fs.writeFileSync(path.join(appDir, 'files', 'engine', 'evil.cjs'), 'x'))
  denied(() => fs.writeFileSync(path.join(appDir, 'files', 'bin', 'bash'), 'x'))
  assert.equal(fs.readFileSync(path.join(appDir, 'files', 'engine', 'main.mjs'), 'utf8'), '// engine')
  // App 目录的祖先目录：只读的探测放行（安装插件时 ZCode 会 stat /data/user/0），列目录和写仍然不行。
  const ancestor = path.dirname(appDir)
  assert.ok(fs.statSync(ancestor).isDirectory())
  assert.ok(fs.lstatSync(ancestor).isDirectory())
  assert.equal(fs.existsSync(ancestor), true)
  assert.equal(fs.realpathSync(ancestor), fs.realpathSync.native(ancestor))
  assert.equal(fs.accessSync(ancestor) , undefined)
  denied(() => fs.readdirSync(ancestor))
  denied(() => fs.opendirSync(ancestor))
  denied(() => fs.mkdirSync(path.join(ancestor, 'zcode-guard-probe')))
  // 范围外的目录：只读的探测放行——ZCode 解析路径时会从当前目录一路往上逐级查看父目录，装插件时一直 stat 到 /data/user
  // （2026-12-04 手机上实测，只放行 App 目录的几个祖先不够）。文件的探测仍然拦（免得拿它探知范围外有没有某个文件）。
  assert.equal(fs.existsSync('/etc'), true)
  assert.equal(fs.statSync('/etc').isDirectory(), true)
  assert.equal(typeof fs.realpathSync.native('/etc'), 'string')
  assert.equal(fs.existsSync(outside), true)
  assert.equal(fs.lstatSync(outside).isDirectory(), true)
  assert.equal(fs.existsSync(path.join(outside, 'secret.txt')), false)
  assert.equal(fs.existsSync('a.txt'), true)
  denied(() => fs.statSync(path.join(outside, 'secret.txt')))
  denied(() => fs.lstatSync(path.join(outside, 'secret.txt')))
  denied(() => fs.accessSync(path.join(outside, 'secret.txt')))
  // 其它变体也一样拦。
  denied(() => fs.lstatSync('/etc/hosts'))
  denied(() => fs.createReadStream('/etc/hosts'))
  denied(() => fs.opendirSync('/etc'))
  await assert.rejects(fs.promises.open('/etc/hosts', 'r'), error => error.code === 'EACCES')
  const opened = await fs.promises.open('a.txt', 'r')
  await assert.rejects(opened.readFile('/etc/hosts'), error => error.code === 'EACCES')
  await opened.close()
  // shell：工作区里的命令照常跑。
  const fine = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' })
  assert.equal(fine.status, 0, fine.stderr)
  assert.equal(fine.stdout.trim(), 'ok')
  const login = spawnSync('bash', ['-c', '-l', 'echo ok2'], { encoding: 'utf8' })
  assert.equal(login.stdout.trim(), 'ok2', login.stderr)
  const nested = spawnSync('bash', ['-c', 'cd sub 2>/dev/null; ls'], { encoding: 'utf8' })
  assert.notEqual(nested.status, 126)
  // shell：越界的命令不执行，退出码 126，原因在标准错误里。
  for (const command of ['ls /sdcard/DCIM', 'echo hi > /sdcard/x.txt', 'cat ${downloads.replace('Download', 'DCIM')}/a.jpg', 'cat ${path.join(appDir, 'files', 'engine', 'main.mjs')}']) {
    const refused = spawnSync('bash', ['-c', command], { encoding: 'utf8' })
    assert.equal(refused.status, 126, command + ' → ' + JSON.stringify(refused))
    assert.match(refused.stderr, /文件访问范围/)
    assert.equal(refused.stdout, '')
  }
  const allowed = spawnSync('bash', ['-c', 'echo hi > in.txt; cat in.txt'], { encoding: 'utf8' })
  assert.equal(allowed.stdout.trim(), 'hi', allowed.stderr)
  // 异步的 spawn 也一样。
  const pending = require('node:child_process').spawn('bash', ['-c', 'ls /sdcard'], { cwd: workspace })
  const err = await new Promise(resolve => {
    let text = ''
    pending.stderr.setEncoding('utf8')
    pending.stderr.on('data', chunk => { text += chunk })
    pending.on('close', code => resolve({ code, text }))
  })
  assert.equal(err.code, 126)
  assert.match(err.text, /文件访问范围/)
  console.log('child ok')
})().catch(error => {
  console.log('child failed: ' + (error && error.stack || error))
  process.exit(1)
})
`

const child = spawnSync(process.execPath, ['--require', guardPath, '-e', childScript], {
  encoding: 'utf8',
  env: { ...process.env, ZCODE_P26_FILE_GUARD_DRY: '', ZCODE_P26_FILE_SCOPE: 'downloads', ZCODE_P26_APP_DIR: appDir, HOME: home, TMPDIR: path.join(root, 'tmp') },
})
fs.rmSync(root, { recursive: true, force: true })
if (child.error) throw child.error
if (child.status !== 0) {
  console.log(child.stdout)
  console.log(child.stderr)
  process.exit(1)
}
passed++
assert.match(child.stderr, /file-guard: installed \(scope downloads/)
assert.match(child.stderr, /file-guard: refused a shell command touching \/sdcard\/DCIM/)

console.log(`ok：${passed} 组检查全部通过`)
