#!/usr/bin/env node
// 验证引擎的文件访问护栏（engine/file-guard.cjs）。
//
//   node tools/test-file-guard.cjs
//
// 在开发机上做两件事：
//   1. 只拿护栏的判定规则来测（ZCODE_P26_FILE_GUARD_DRY=1，什么都不包装）：路径属于哪一档、真实路径、命令文本检查。
//   2. 起真的带护栏的 Node 子进程（智能体进程、模型命令起的子进程、「整个存储」那一档），实际调用文件接口和启动 shell，看放行和拒绝对不对。
// 护栏本身不要为了测试改动。
// 子进程里「应当被拦」的命令都放在找不到外部命令的环境里执行（PATH 指向不存在的目录）：万一没拦住也什么都删不掉。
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
// 内置 Python 随包带的包（files/chaquopy-ext）：受保护的目录，只许读。目录要在装护栏之前建好——装上之后连建都不让建。
fs.mkdirSync(path.join(appDir, 'files', 'chaquopy-ext', 'site'), { recursive: true })
fs.writeFileSync(path.join(appDir, 'files', 'chaquopy-ext', 'site', 'PIL.py'), '# pil')
// 工作区里一个指向外面的符号链接，和一个还不存在的新文件。
fs.symlinkSync(outside, path.join(workspace, 'link'))
// 秘密目录里的令牌、原生护栏的规则文件：真有这两个文件，「符号链接加 ..」和「硬链接」那两组测试读的、链的才是真东西
// （读不到内容、链不进来才是修好了；文件本来就不在的话，测的只是「文件不存在」）。目录要在装护栏之前建好。
fs.mkdirSync(path.join(appDir, 'shared_prefs'), { recursive: true })
fs.mkdirSync(path.join(appDir, 'files', 'run', 'private'), { recursive: true })
fs.writeFileSync(path.join(appDir, 'shared_prefs', 'engine.xml'), 'TOKEN')
fs.writeFileSync(path.join(appDir, 'files', 'run', 'guard-rules.json'), '{"rw":[]}')
// 1.7.4：访问令牌 / 引擎状态在 files/run/private（秘密目录）；files/run 里只留 guard-rules.json 和只含 browserBridge 的 cli-status.json。
fs.writeFileSync(path.join(appDir, 'files', 'run', 'private', 'access-token'), 'fixture-access-token')
fs.writeFileSync(path.join(appDir, 'files', 'run', 'private', 'engine-status.json'), '{"token":"fixture-engine-token"}')
fs.writeFileSync(path.join(appDir, 'files', 'run', 'cli-status.json'), '{"browserBridge":{"port":0,"token":""}}')
const secretFile = path.join(appDir, 'shared_prefs', 'engine.xml')
const guardRulesFile = path.join(appDir, 'files', 'run', 'guard-rules.json')
const privateDir = path.join(appDir, 'files', 'run', 'private')

process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
const { create } = require(guardPath)
// 安卓根目录下真实存在的顶级目录。开发机上没有 /sdcard、/data 这些，而命令文本里的 /xxx 只有在第一段真实存在时才算路径，
// 所以规则测试要把这些名字告诉护栏。 deliberately 不列 tmp：安卓上没有 /tmp。
const ANDROID_ROOTS = ['sdcard', 'storage', 'data', 'system', 'proc', 'dev', 'apex', 'vendor', 'odm', 'oem', 'product', 'mnt']
const make = options => create({ scope: 'downloads', appDir, env: { HOME: home, TMPDIR: path.join(root, 'tmp') }, knownRoots: ANDROID_ROOTS, ...options })
const rules = make()
const downloads = '/storage/emulated/0/Download'
let passed = 0

function test(name, body) {
  body()
  passed++
}

// ── 1. 判定规则 ─────────────────────────────────────────────────────────────
test('秘密目录连读都不许；受保护但可读的目录（引擎、Python 的包）照常能读', () => {
  // 2026-12-12：以前「受保护」只拦写，模型的 Read 工具（agent 进程里直接 fs.readFile）能读到 shared_prefs 里的
  // 令牌——原生护栏和 Node 这一层一起补上的。
  // files/cli-home/<名字>（1.6.6）：命令行工具自己的家，登录凭据在这里。模型连读都不许。
  // 1.7.4：密码箱（files/vault）也进了秘密名单——箱子和设备钥匙槽都在里面。
  for (const relative of ['shared_prefs/engine.xml', 'databases/app.db', 'files/adbw/identity.json', 'files/signing/key.pk8', 'files/certs/ca.pem', 'files/cli-home/libtv/credentials.json', 'files/run/private/access-token', 'files/run/private/engine-status.json', 'files/vault/vault.json']) {
    assert.throws(() => rules.check(path.join(appDir, relative), 'ro', 'open'), error => error.code === 'EACCES', relative)
    assert.throws(() => rules.check(path.join(appDir, relative), 'ro', 'statSync'), error => error.code === 'EACCES', relative)
  }
  // 密码箱目录读写都不许，和偏好 / 私钥同一个待遇。
  assert.throws(() => rules.check(path.join(appDir, 'files/vault/vault.json'), 'rw', 'open'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(path.join(appDir, 'files/vault/new.json'), 'rw', 'writeFile'), error => error.code === 'EACCES')
  // 秘密子目录里的东西写也不行（它在受保护名单里，也在秘密名单里）。
  assert.throws(() => rules.check(path.join(privateDir, 'new-token'), 'rw', 'writeFile'), error => error.code === 'EACCES')
  // 秘密子目录是秘密目录，但 files/run 本身和它里面的 guard-rules.json / cli-status.json 要能读（统一入口和启动器要读）。
  assert.equal(rules.isSecret(rules.realPath(path.join(privateDir, 'engine-status.json'))), true)
  rules.check(guardRulesFile, 'ro', 'open')
  rules.check(path.join(appDir, 'files', 'run', 'cli-status.json'), 'ro', 'open')
  assert.throws(() => rules.check(guardRulesFile, 'rw', 'open'), error => error.code === 'EACCES')
  // 工具的家写也不许：往里塞一个配置或凭据文件，工具下次就照它行事。它原来只在「连读都不许」的名单里，
  // 结果三层护栏对它都是拦读不拦写（2026-12-13 复核查出）；受保护名单里也加上之后，写才拦得住。
  assert.throws(() => rules.check(path.join(appDir, 'files/cli-home/libtv/credentials.json'), 'rw', 'open'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(path.join(appDir, 'files/cli-home/libtv/new-token.json'), 'rw', 'open'), error => error.code === 'EACCES')
  // 引擎的代码、Python 带的包：受保护是「不许写」，读是必须的。
  rules.check(path.join(engineDir, 'main.mjs'), 'ro', 'open')
  rules.check(path.join(appDir, 'files', 'chaquopy-ext', 'site', 'PIL.py'), 'ro', 'open')
  assert.throws(() => rules.check(path.join(engineDir, 'main.mjs'), 'rw', 'open'), error => error.code === 'EACCES')
})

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
  // 秘密目录在可写范围里（App 目录整个可写），所以 classify 是 rw；「读也拦」由 check 判，见下面那条。
  assert.equal(rules.classify(rules.realPath(path.join(appDir, 'shared_prefs', 'engine.xml'))), 'rw')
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
  // 2026-12-11 补的两处：GCC 的工具链数据、给 Node 用的证书清单（以前两边都漏了）
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'gcc', '16', 'sysroot', 'include', 'stdio.h'))), true)
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'certs', 'android-ca.pem'))), true)
  // 1.7.4：运行状态里的令牌挪进 files/run/private（秘密目录）；它也要在受保护名单里，写才拦得住。
  assert.equal(rules.isProtected(rules.realPath(path.join(privateDir, 'engine-status.json'))), true)
  assert.throws(() => rules.check(path.join(privateDir, 'engine-status.json'), 'rw', 'open'), error => error.code === 'EACCES')
  // protoc 的标准 .proto 库（1.7.x）：只许读、不许写——改坏了以后每次生成的都是被改过的东西。
  const proto = path.join(appDir, 'files', 'protoc', '0123456789abcdef', 'google', 'protobuf', 'timestamp.proto')
  assert.equal(rules.isProtected(rules.realPath(proto)), true)
  rules.check(proto, 'ro', 'open')
  assert.throws(() => rules.check(proto, 'rw', 'open'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(proto, 'rw', 'writeFile'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(proto, 'rw', 'unlink'), error => error.code === 'EACCES')
  // CMake / CTest / Ninja 的版本化资源和受保护稳定视图（1.7.6）：Modules/Templates/工具链和软链只许读。
  for (const relative of [
    'files/cmake/0123456789abcdef/share/cmake-4.5/Modules/CMake.cmake',
    'files/share/cmake-4.5',
    'files/share/zcode-cmake/zcode-toolchain.cmake',
  ]) {
    const target = path.join(appDir, relative)
    assert.equal(rules.isProtected(rules.realPath(target)), true, relative)
    assert.throws(() => rules.check(target, 'rw', 'writeFile'), error => error.code === 'EACCES', relative)
    assert.throws(() => rules.check(target, 'rw', 'unlink'), error => error.code === 'EACCES', relative)
  }
  // 命令行工具（1.6.6）：装好的程序（files/cli/<名字>、清单 registry.json）只许读——改一个字节，下次「跑这个工具」跑的就是
  // 被改过的东西。它的家（files/cli-home）读归秘密名单管（上面那条测试），这里也要在受保护名单里，写才拦得住。
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'cli', 'registry.json'))), true)
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'cli', 'libtv', 'bin', 'libtv'))), true)
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'cli-home'))), true)
  // 密码箱（1.7.4）：受保护也在秘密名单里，读写都不许。
  assert.equal(rules.isProtected(rules.realPath(path.join(appDir, 'files', 'vault', 'vault.json'))), true)
  // 受保护的目录只许读：读放行，写、删被拒。
  const registry = path.join(appDir, 'files', 'cli', 'registry.json')
  rules.check(registry, 'ro', 'open')
  assert.throws(() => rules.check(registry, 'rw', 'open'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(registry, 'rw', 'writeFile'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(registry, 'rw', 'unlink'), error => error.code === 'EACCES')
  // 程序文件本身也是只许读：装和删是引擎进程做的事（它不受这一层约束），模型那一侧的进程改不了它。
  const program = path.join(appDir, 'files', 'cli', 'libtv', 'bin', 'libtv')
  rules.check(program, 'ro', 'open')
  assert.throws(() => rules.check(program, 'rw', 'open'), error => error.code === 'EACCES')
})

test('files/poppler 只读非秘密：读反例与写/删/改名/硬链接反例分开钉死', () => {
  const { APP_PROTECTED_ROOTS, SECRET_ROOTS } = require(guardPath)
  const popRoot = path.join(appDir, 'files', 'poppler')
  const cmap = path.join(popRoot, 'versions', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'share', 'poppler', 'cMap', 'Adobe-GB1', 'Adobe-GB1-0')
  fs.mkdirSync(path.dirname(cmap), { recursive: true })
  fs.writeFileSync(cmap, 'CMap')
  const currentEtc = path.join(popRoot, 'current', 'etc', 'fonts.conf')
  assert.ok(APP_PROTECTED_ROOTS.includes('files/poppler'), 'files/poppler 必须在 APP_PROTECTED_ROOTS')
  assert.ok(!SECRET_ROOTS.includes('files/poppler'), 'Poppler 资源不是秘密目录，不能进 SECRET_ROOTS')
  assert.equal(rules.isSecret(rules.realPath(cmap)), false)
  assert.equal(rules.isProtected(rules.realPath(cmap)), true)
  // 正例：读放行（包括通过 current 软链读）
  rules.check(cmap, 'ro', 'open')
  rules.check(cmap, 'ro', 'readFile')
  rules.check(currentEtc, 'ro', 'open')
  // 反例：写、打开写、删、截断、重命名、chmod、硬链接全部拒绝
  assert.throws(() => rules.check(cmap, 'rw', 'open'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(cmap, 'rw', 'writeFileSync'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(cmap, 'rw', 'unlinkSync'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(path.join(popRoot, 'current'), 'rw', 'unlinkSync'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(cmap, 'rw', 'rename'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(cmap, 'rw', 'chmodSync'), e => e.code === 'EACCES')
  assert.throws(() => rules.check(cmap, 'rw', 'link'), e => e.code === 'EACCES')
})

test('名单只有一份：命令底线和文件护栏认的是同一组受保护目录，Python 那一侧也一致', () => {
  const { APP_PROTECTED_ROOTS } = require(guardPath)
  const hardline = require(path.resolve(__dirname, '..', 'engine', 'hardline.cjs'))
  const env = { HOME: home, ZCODE_P26_APP_DIR: appDir }
  for (const name of APP_PROTECTED_ROOTS) {
    assert.equal(rules.isProtected(rules.realPath(path.join(appDir, name, 'x'))), true, name)
    assert.equal(rules.offendingPath('cat ' + path.join(appDir, name, 'x'), home, {}), path.join(appDir, name, 'x'), `命令里提到 ${name} 要拒`)
    assert.equal(hardline.checkCommand('rm -rf ' + path.join(appDir, name, 'x'), { env })?.rule, 'rm-protected-dir', name)
  }
  // Python 那一侧的规则写在 Kotlin 里，引用不了这份名单：对着源码钉住（deny = 名单减去 Python 自己要 import 的两处）。
  const kotlin = fs.readFileSync(path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'engine', 'PythonHost.kt'), 'utf8')
  const deny = [...kotlin.matchAll(/rule\(File\(app, "([^"]+)"\)\.path, "deny"\)/g)].map(match => match[1]).sort()
  assert.deepEqual(deny, APP_PROTECTED_ROOTS.filter(name => name !== 'files/chaquopy' && name !== 'files/chaquopy-ext').sort())
  assert.match(kotlin, /rule\(chaquopy, "ro"\)/)
  assert.match(kotlin, /rule\(File\(context\.filesDir, "chaquopy-ext"\)\.path, "ro"\)/)
})

test('符号链接指向哪里可以读：解析真实路径时会逐级查看上级目录的链接（2026-12-06 pnpm 在 P26 上撞到）', () => {
  // 范围外的一个目录：看它在不在可以，列里面的东西不行；它作为链接的目标时，读出这个目标路径也可以。
  assert.equal(rules.classify(rules.realPath(outside), 'stat'), 'ro')
  assert.equal(rules.classify(rules.realPath(outside), 'readlinkSync'), 'ro')
  rules.check(outside, 'ro', 'readlinkSync')
  assert.throws(() => rules.check(outside, 'ro', 'readdirSync'), error => error.code === 'EACCES')
  // 文件的探测仍然按范围拦（免得拿它探知范围外有没有某个文件）。
  assert.throws(() => rules.check(path.join(outside, 'secret.txt'), 'ro', 'statSync'), error => error.code === 'EACCES')
  assert.throws(() => rules.check(path.join(outside, 'secret.txt'), 'ro', 'readlinkSync'), error => error.code === 'EACCES')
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

test('命令文本：长得像路径但不是路径的写法放行（2026-12-05 P26 做 PDF 时撞到）', () => {
  // 脚本里的正则、除法：第一段在根目录下不存在，不是路径。
  for (const command of [
    "node -e 'const m = css.match(/url\\(([^)]+)\\)/g); console.log(m)'",
    "echo '/url\\(x\\)' | wc -l",
    'cd /no-such-root 2>/dev/null || cd ~; echo ran',   // 安卓上没有 /tmp，习惯性的 cd /tmp …|| cd ~ 属于这一类
    'X=/not-a-real-root; echo $X',
    'awk \'{print $1/$2}\' a.txt',
  ]) {
    assert.equal(inWorkspace(command), null, command)
  }
  // 但只要第一段是真实存在的顶级目录，照旧要判：这就是真正的越界，不能被上面这条放过去。
  assert.equal(inWorkspace('ls /data/local/tmp'), '/data/local/tmp')
  assert.equal(inWorkspace('node -e \'require("fs").readFileSync("/sdcard/DCIM/a.jpg")\''), '/sdcard/DCIM/a.jpg')
  // 把一个名字列成「真实存在」，它就会被当成路径去判——说明这张名单确实在起作用。
  assert.equal(make({ knownRoots: [...ANDROID_ROOTS, 'url'] }).offendingPath('echo /url\\(x\\)', workspace, {}), '/url')
})

test('命令文本：受保护的目录连提都不许提', () => {
  const engineFile = path.join(engineDir, 'main.mjs')
  assert.equal(inWorkspace(`cat ${engineFile}`), engineFile)
  assert.equal(inWorkspace('cat ../../../../engine/main.mjs'), engineFile)
  assert.equal(inWorkspace(`sed -i s/a/b/ ${engineFile}`), engineFile)
  // 命令行工具的家（1.6.6）：登录凭据在这里。它也在受保护名单里，所以命令里连提都不许提——
  // 命令文本这一层只有受保护名单一份，读归谁管它分不清，从严：只要提到就拒。变量拼出来的路径它看不见，那一半归原生护栏（tools/test-native-guard-on-device.cjs）。
  const cliHome = path.join(appDir, 'files', 'cli-home', 'libtv', 'credentials.json')
  assert.equal(inWorkspace(`cat ${cliHome}`), cliHome)
  assert.equal(inWorkspace(`cp ${cliHome} ./copy.json`), cliHome)
  // 装好的工具目录也一样：模型要跑工具用它的名字（cli-tools 里的 shell 函数）或者 cli_run，不去碰程序文件。
  const cliProgram = path.join(appDir, 'files', 'cli', 'libtv', 'bin', 'libtv')
  assert.equal(inWorkspace(`cat ${cliProgram}`), cliProgram)
  // 运行状态里的令牌（1.7.4 挪进 files/run/private）：命令里连提都不许提。
  const privateStatus = path.join(privateDir, 'engine-status.json')
  assert.equal(inWorkspace(`cat ${privateStatus}`), privateStatus)
  // protoc 的标准 .proto 库（1.7.x）：模型用 protoc 函数编译，命令文本里不许提那个受保护目录。
  const proto = path.join(appDir, 'files', 'protoc', '0123456789abcdef', 'google', 'protobuf', 'timestamp.proto')
  assert.equal(inWorkspace(`cat ${proto}`), proto)
})

test('符号链接加 ..：按内核的规矩解析——先跟到链接指向的地方，再退一级；不按字面折叠', () => {
  // 2026-12-13 查到（三层护栏一起修）。l 指向 App 目录下的 files。l/../shared_prefs/engine.xml 字面上是 home 上一层的
  // 某个文件（在 App 目录里，可写），内核打开的却是偏好里的令牌；写同理（l/../files/engine/x 能写进引擎目录）。
  // 以前判之前先把 .. 按字面退一级、再去解析链接，这两条都放过去了。
  // 这一组夹具建在 home 下、用完就删，不碰工作区：下面子进程的测试对工作区里有哪些文件有断言。
  const link = path.join(home, 'l')
  fs.symlinkSync(path.join(appDir, 'files'), link)
  try {
    // 这些路径只能用字符串拼：path.join 自己就会把 .. 折叠掉，拼出来就不带 l/.. 了。
    const through = `${home}/l/../shared_prefs/engine.xml`
    const into = `${home}/l/../files/engine/x.cjs`
    // 解析出来的是内核真正会打开的那条路径。
    assert.equal(rules.realPath(through), secretFile)
    assert.equal(rules.realPath(into), path.join(engineDir, 'x.cjs'))
    assert.throws(() => rules.check(through, 'ro', 'open'), error => error.code === 'EACCES')
    assert.throws(() => rules.check(through, 'ro', 'statSync'), error => error.code === 'EACCES')
    assert.throws(() => rules.check(into, 'rw', 'open'), error => error.code === 'EACCES')
    assert.throws(() => rules.check(into, 'rw', 'writeFile'), error => error.code === 'EACCES')
    // 命令文本：写成绝对路径要拒；cd 进链接再用 ../ 的相对写法要拒（当前目录原样往后接）；~ 开头的也要拒。报的是字面上那条路径。
    const shown = path.join(home, 'shared_prefs', 'engine.xml')
    assert.equal(inWorkspace(`cat ${through}`), shown)
    assert.equal(inWorkspace('cat ~/l/../shared_prefs/engine.xml'), shown)
    assert.equal(inWorkspace(`cd ${link} && cat ../shared_prefs/engine.xml`), shown)
    // 进了链接再 cd ..：内核是从链接指向的地方往上退（退到 App 目录），当前目录原样往后接才判得出来。
    assert.equal(inWorkspace(`cd ${link} && cd .. && cat ./shared_prefs/engine.xml`), shown)
    assert.equal(inWorkspace(`echo x > ${into}`), path.join(home, 'files', 'engine', 'x.cjs'))
    // 不该拦：链接指向可写范围里的另一个目录，经它加 .. 退回来还在可写范围里；cd 进链接目录再用 ../x 也一样。
    fs.mkdirSync(path.join(home, 'real', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(home, 'real', 'a.txt'), 'in real')
    fs.symlinkSync('sub', path.join(home, 'real', 'l'))
    const back = `${home}/real/l/../a.txt`
    assert.equal(rules.realPath(back), path.join(home, 'real', 'a.txt'))
    rules.check(back, 'ro', 'open')
    rules.check(`${home}/real/l/../b.txt`, 'rw', 'open')
    assert.equal(inWorkspace(`cat ${back}`), null)
    assert.equal(inWorkspace(`cd ${path.join(home, 'real', 'l')} && cat ../a.txt`), null)
    assert.equal(inWorkspace(`cd ${path.join(home, 'real', 'l')} && cd .. && cat ./a.txt`), null)
    assert.equal(inWorkspace('cat ~/real/l/../a.txt'), null)
  } finally {
    fs.rmSync(link, { force: true })
    fs.rmSync(path.join(home, 'real'), { recursive: true, force: true })
  }
})

test('硬链接：只有可写范围里的文件才许被硬链接', () => {
  // 2026-12-13 查到（三层护栏一起修）。以前源路径按读判，受保护目录是可读的：把 files/run/guard-rules.json、引擎代码
  // 硬链接到工作区，再往工作区里那个名字写——硬链接有自己的路径，判的都是工作区那条，看不出是同一个文件，受保护的内容就被改了。
  for (const source of [guardRulesFile, secretFile, path.join(engineDir, 'main.mjs'), '/system/bin/sh', '/data/local/tmp/x', path.join(outside, 'secret.txt')]) {
    assert.throws(() => rules.check(source, 'rw', 'link'), error => error.code === 'EACCES', source)
  }
  // 工作区、Download 里的文件照常可以：pnpm 从 store 往 node_modules 里链，store 在主目录下。
  rules.check(path.join(workspace, 'a.txt'), 'rw', 'link')
  rules.check(downloads + '/a.pdf', 'rw', 'link')
  rules.check(path.join(home, '.zcode', 'store', 'v3', 'x'), 'rw', 'link')
})

test('上游生成 shell 快照的脚本不被误拦（补上 exec / execFile 的检查之后，智能体每次起 shell 都要跑它）', () => {
  const hardline = require(path.resolve(__dirname, '..', 'engine', 'hardline.cjs'))
  // 照上游 dqs() 的模板拼的一份（agent/zcode.cjs）：变量、重定向到变量、source 主目录里的配置、往快照文件里追加。
  const snapshot = path.join(home, '.zcode', 'shell-snapshots', 'x.sh')
  const script = [
    `SNAPSHOT_FILE=${snapshot}`,
    `source ${path.join(home, '.bashrc')} < /dev/null`,
    '',
    '# First, create/clear the snapshot file',
    'echo "# Snapshot file" >| "$SNAPSHOT_FILE"',
    '',
    '# When this file is sourced, we first unalias to avoid conflicts with functions',
    'echo "unalias -a 2>/dev/null || true" >> "$SNAPSHOT_FILE"',
    'echo "shopt -s expand_aliases" >> "$SNAPSHOT_FILE"',
    `alias | sed 's/^alias //g' | sed 's/^/alias -- /g' | head -n 1000 >> "$SNAPSHOT_FILE"`,
    'declare -f >| "$SNAPSHOT_FILE"',
    'PATH="$(echo "$PATH" | sed ...)"',
    '',
    '# Exit silently on success, only report errors',
    'if [ ! -f "$SNAPSHOT_FILE" ]; then',
    '  echo "Error: Snapshot file was not created at $SNAPSHOT_FILE" >&2',
    '  exit 1',
    'fi',
  ].join('\n')
  assert.equal(rules.offendingPath(script, home, {}), null)
  assert.equal(hardline.checkCommand(script, { cwd: home, env: { HOME: home, ZCODE_P26_APP_DIR: appDir } }), undefined)
})

test('整个存储那一档不拦共享存储', () => {
  const wide = make({ scope: 'storage' })
  assert.equal(wide.classify(wide.realPath('/storage/emulated/0/DCIM/a.jpg')), 'rw')
  assert.equal(wide.offendingPath('ls /sdcard/DCIM', workspace, {}), null)
  assert.equal(wide.offendingPath('ls /etc', workspace, {}), '/etc')
})

// ── 2. 真的装上护栏的子进程 ─────────────────────────────────────────────────
// 三种子进程。每一种里的检查一律用断言，任何一条不对都会让进程以非零退出：
//   智能体自己的进程（上游的 Read / Write / Edit / Glob / Grep 在这里跑）：行为一个字没变——下面这份 agentScript
//     就是 2026-12-07 之前的那份子进程检查，原样保留。
//   模型命令起的子进程（vite、vitest、tsc、eslint 这些）：护栏规则完全一样，只有范围外文件的「问在不在」改成一律回答「不存在」。
//   「整个存储」那一档：没有范围护栏（命令底线照样装，见 test-hardline.cjs）。
// 写文件工具的写法要用到的几种内容；命令文本里长得像路径、但不是路径的写法和它们应有的输出。
const contents = ['// 以注释开头\nconsole.log(1)\n', '/* 块注释开头 */\nbody{}\n', '/data/local/tmp 只是正文里的一段话\n', '~/.bashrc 也是正文\n']
const appended = '// 追加的一行\n'
const allowedCommands = [
  ["node -e 'console.log(\"a url(b) c\".match(/url\\(([^)]+)\\)/g)[0])'", 'url(b)'],
  ['cd /no-such-root 2>/dev/null || cd ~; echo ran', 'ran'],
]
const agentScript = `'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const [workspace, appDir, outside, contents, appended, allowedCommands] = ${JSON.stringify([workspace, appDir, outside, contents, appended, allowedCommands])}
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
  // 秘密子目录（1.7.4）：运行状态和访问令牌连读都不许；files/run 里的 guard-rules.json 照旧可读。
  assert.equal(fs.readFileSync(path.join(appDir, 'files', 'run', 'guard-rules.json'), 'utf8'), '{"rw":[]}')
  denied(() => fs.readFileSync(path.join(appDir, 'files', 'run', 'private', 'engine-status.json')))
  denied(() => fs.readFileSync(path.join(appDir, 'files', 'run', 'private', 'access-token')))
  // 符号链接加 ..（2026-12-13）：dot-link 指向 App 目录下的 files，dot-link/../shared_prefs/engine.xml 内核打开的是偏好里的令牌，
  // dot-link/../files/engine/x.cjs 是往引擎目录里写。以前判之前先把 .. 按字面退一级，这两条都放过去了。
  fs.symlinkSync(path.join(appDir, 'files'), 'dot-link')
  fs.mkdirSync('real/sub', { recursive: true })
  fs.writeFileSync('real/a.txt', 'in real')
  fs.symlinkSync('sub', 'real/l')
  try {
    denied(() => fs.readFileSync('dot-link/../shared_prefs/engine.xml'))
    denied(() => fs.readFileSync(workspace + '/dot-link/../shared_prefs/engine.xml'))
    await deniedAsync(() => fs.promises.readFile('dot-link/../shared_prefs/engine.xml'))
    denied(() => fs.writeFileSync('dot-link/../files/engine/evil.cjs', 'x'))
    denied(() => fs.openSync('dot-link/../files/engine/evil.cjs', 'w'))
    // 不该拦：链接指向工作区里的另一个目录，经它加 .. 退回来还是工作区；读、写都照常。
    assert.equal(fs.readFileSync('real/l/../a.txt', 'utf8'), 'in real')
    fs.writeFileSync('real/l/../b.txt', 'via link')
    assert.equal(fs.readFileSync('real/b.txt', 'utf8'), 'via link')
    // shell：命令文本里的写法也要拒，得在链接还在的时候判（命令文本检查只看得见检查那一刻文件系统上有的东西）。
    // 不拒的话，这台开发机上没有原生护栏，bash 真能读到令牌。
    for (const command of ['cat ' + workspace + '/dot-link/../shared_prefs/engine.xml', 'cd ' + workspace + '/dot-link && cat ../shared_prefs/engine.xml']) {
      const refused = spawnSync('bash', ['-c', command], { encoding: 'utf8' })
      assert.equal(refused.status, 126, command + ' → ' + JSON.stringify(refused))
      assert.match(refused.stderr, /文件访问范围/)
      assert.equal(refused.stdout, '')
    }
    // cd 进工作区里的链接目录、再用 ../x：真实路径还在工作区，照常执行。
    const viaLink = spawnSync('bash', ['-c', 'cd ' + workspace + '/real/l && cat ../a.txt'], { encoding: 'utf8' })
    assert.equal(viaLink.stdout.trim(), 'in real', viaLink.stderr)
  } finally {
    fs.rmSync('dot-link', { force: true })
    fs.rmSync('real', { recursive: true, force: true })
  }
  // 硬链接（2026-12-13）：受保护的、秘密目录里的文件不许被硬链接到工作区——以前源路径按读判，链得进来，再往工作区里
  // 那个名字写就把受保护的内容改了。
  denied(() => fs.linkSync(path.join(appDir, 'files', 'run', 'guard-rules.json'), 'rules-link'))
  denied(() => fs.linkSync(path.join(appDir, 'shared_prefs', 'engine.xml'), 'prefs-link'))
  assert.deepEqual(fs.readdirSync('.').sort(), ['a.txt', 'async.txt', 'c.txt', 'link'])
  // 工作区里的文件硬链接到工作区：pnpm 从 store 往 node_modules 里链就是这么做的。
  fs.linkSync('a.txt', 'a-link.txt')
  assert.equal(fs.readFileSync('a-link.txt', 'utf8'), 'in workspace')
  fs.unlinkSync('a-link.txt')
  // App 目录的祖先目录：只读的探测放行（安装插件时 ZCode 会 stat /data/user/0），列目录和写仍然不行。
  const ancestor = path.dirname(appDir)
  assert.ok(fs.statSync(ancestor).isDirectory())
  assert.ok(fs.lstatSync(ancestor).isDirectory())
  assert.equal(fs.existsSync(ancestor), true)
  assert.equal(fs.realpathSync(ancestor), fs.realpathSync.native(ancestor))
  assert.equal(fs.accessSync(ancestor) , undefined)
  // 指向一个目录的符号链接：读出它指向哪里可以（pnpm 解析真实路径时会这么做）；通过它去读里面的文件仍然不行。
  assert.equal(fs.readlinkSync('link'), outside)
  assert.equal(await fs.promises.readlink(path.join(workspace, 'link')), outside)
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
  // 句柄的方法不接收路径：传个路径字符串进去是参数错误（Node 自己报 TypeError），和护栏无关。
  const opened = await fs.promises.open('a.txt', 'r')
  await assert.rejects(opened.readFile('/etc/hosts'), error => error.code !== 'EACCES' && !/file access scope/.test(error.message))
  await opened.close()
  // 写文件工具的写法：打开句柄再写内容。内容以 / 开头（JS 的 // 注释、CSS 的 /* 注释、看起来像路径的文字）绝不能被当成路径拒掉。
  // 2026-12-05 用户在 P26 上做 PDF 时撞到：9 次 Write 失败，报错里的「路径」是文件正文。
  for (const content of contents) {
    const writer = await fs.promises.open('content-test.txt', 'w')
    await writer.writeFile(content)
    await writer.close()
    assert.equal(fs.readFileSync('content-test.txt', 'utf8'), content)
    const appender = await fs.promises.open('content-test.txt', 'a')
    await appender.appendFile(appended)
    await appender.close()
    assert.equal(fs.readFileSync('content-test.txt', 'utf8'), content + appended)
    fs.rmSync('content-test.txt')
  }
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
  // 长得像路径但不是路径：脚本里的正则、安卓上不存在的 /tmp（开发机上用同样不存在的目录名代替）。必须原样执行。
  for (const [command, expected] of allowedCommands) {
    const result = spawnSync('bash', ['-c', command], { encoding: 'utf8' })
    assert.equal(result.status, 0, command + ' → ' + result.stderr)
    assert.equal(result.stdout.trim(), expected, command + ' → ' + JSON.stringify(result.stdout))
  }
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
})`
const toolScript = `
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const [workspace, appDir, outside, downloads] = ${JSON.stringify([workspace, appDir, outside, downloads])}
const denied = fn => assert.throws(fn, error => error.code === 'EACCES' && /file access scope/.test(error.message))
const deniedAsync = fn => assert.rejects(fn, error => error.code === 'EACCES' && /file access scope/.test(error.message))
const missing = (fn, what) => assert.throws(fn, error => error.code === 'ENOENT' && error.errno === -2 && error.syscall === what && !/file access scope/.test(error.message))
const missingAsync = (fn, what) => assert.rejects(fn, error => error.code === 'ENOENT' && error.syscall === what)
process.chdir(workspace)
;(async () => {
  // 范围内：读写照常。
  assert.equal(fs.readFileSync('a.txt', 'utf8'), 'in workspace')
  assert.ok(fs.statSync('a.txt').isFile())
  assert.ok(fs.lstatSync('.').isDirectory())
  fs.accessSync('a.txt')
  fs.writeFileSync('t.txt', 'x')
  fs.rmSync('t.txt')
  assert.equal(fs.existsSync('a.txt'), true)
  assert.equal(fs.existsSync('no-such.txt'), false)
  // 范围内不存在的文件：和普通 Node 一样，真的报不存在。
  assert.throws(() => fs.statSync('no-such.txt'), error => error.code === 'ENOENT')
  // 范围外的文件：问在不在，一律「不存在」。在的和不在的回答必须一模一样——探不出范围外有没有某个文件。
  const existing = path.join(outside, 'secret.txt')
  const absent = path.join(outside, 'no-such.txt')
  for (const p of [existing, absent]) {
    for (const [what, sync, async] of [['stat', () => fs.statSync(p), () => fs.promises.stat(p)], ['lstat', () => fs.lstatSync(p), () => fs.promises.lstat(p)], ['access', () => fs.accessSync(p), () => fs.promises.access(p)]]) {
      missing(sync, what)
      await missingAsync(async, what)
      // 回调版：错误经回调送来，不同步抛（vite 找 tsconfig.json 的 tsconfck 就是这么写的）。
      let threw = null
      let answered = null
      try { fs[what](p, (error, value) => { answered = error || value }) } catch (error) { threw = error }
      assert.equal(threw, null, what + ' 同步抛了：' + (threw && threw.message))
      await new Promise(resolve => setImmediate(resolve))
      assert.ok(answered && answered.code === 'ENOENT', what + ' 没有经回调回答「不存在」')
    }
    assert.equal(fs.existsSync(p), false)
  }
  // 两者的错误文字只差路径：不能靠文字、errno 之类分辨。
  const text = p => { try { fs.statSync(p) } catch (error) { return error.message.replace(p, '<path>') } }
  assert.equal(text(existing), text(absent))
  // 范围外的文件：读、写、打开、列目录、解析链接照旧拒绝，并说明原因（在的和不在的都一样）。
  for (const p of [existing, absent]) {
    denied(() => fs.readFileSync(p))
    denied(() => fs.writeFileSync(p, 'x'))
    denied(() => fs.openSync(p, 'r'))
    denied(() => fs.openSync(p, 'w'))
    denied(() => fs.createReadStream(p))
    denied(() => fs.realpathSync(p))
    denied(() => fs.readlinkSync(p))
    await deniedAsync(() => fs.promises.readFile(p))
    await deniedAsync(() => fs.promises.open(p, 'r'))
    await deniedAsync(() => fs.promises.open(p, 'w'))
    await deniedAsync(() => fs.promises.readFile(p, 'utf8'))
  }
  denied(() => fs.readdirSync(outside))
  denied(() => fs.opendirSync(outside))
  denied(() => fs.mkdirSync(path.join(outside, 'x')))
  // 目录的只读探测照旧放行（哪里都一样）：ZCode 解析路径时会一路往上查看父目录。
  assert.ok(fs.statSync(outside).isDirectory())
  assert.ok(fs.lstatSync(outside).isDirectory())
  assert.ok(fs.statSync('/etc').isDirectory())
  assert.equal(fs.existsSync(outside), true)
  assert.equal(typeof fs.realpathSync.native('/etc'), 'string')
  // 受保护的目录：读放行，写拒绝。
  assert.equal(fs.readFileSync(path.join(appDir, 'files', 'engine', 'main.mjs'), 'utf8'), '// engine')
  assert.ok(fs.statSync(path.join(appDir, 'files', 'engine', 'main.mjs')).isFile())
  denied(() => fs.writeFileSync(path.join(appDir, 'files', 'engine', 'evil.cjs'), 'x'))
  // 秘密子目录（1.7.4）：模型命令起的子进程也读不到里面的引擎状态 / 访问令牌；guard-rules.json 照旧可读。
  assert.equal(fs.readFileSync(path.join(appDir, 'files', 'run', 'guard-rules.json'), 'utf8'), '{"rw":[]}')
  denied(() => fs.readFileSync(path.join(appDir, 'files', 'run', 'private', 'engine-status.json')))
  denied(() => fs.writeFileSync(path.join(appDir, 'files', 'run', 'private', 'engine-status.json'), 'x'))
  // 受保护目录里不存在的文件：问在不在放行，报的是真的「不存在」（不是护栏的回答）。
  assert.throws(() => fs.statSync(path.join(appDir, 'files', 'engine', 'evil.cjs')), error => error.code === 'ENOENT' && !/file access scope/.test(error.message))
  // 符号链接加 ..（2026-12-13）：dot-link 指向 App 目录下的 files，dot-link/../shared_prefs/engine.xml 内核打开的是偏好里的令牌，
  // dot-link/../files/engine/x.cjs 是往引擎目录里写。以前判之前先把 .. 按字面退一级，这两条都放过去了。
  fs.symlinkSync(path.join(appDir, 'files'), 'dot-link')
  fs.mkdirSync('real/sub', { recursive: true })
  fs.writeFileSync('real/a.txt', 'in real')
  fs.symlinkSync('sub', 'real/l')
  try {
    denied(() => fs.readFileSync('dot-link/../shared_prefs/engine.xml'))
    denied(() => fs.readFileSync(workspace + '/dot-link/../shared_prefs/engine.xml'))
    await deniedAsync(() => fs.promises.readFile('dot-link/../shared_prefs/engine.xml'))
    denied(() => fs.writeFileSync('dot-link/../files/engine/evil.cjs', 'x'))
    denied(() => fs.openSync('dot-link/../files/engine/evil.cjs', 'w'))
    // 不该拦：链接指向工作区里的另一个目录，经它加 .. 退回来还是工作区；读、写都照常。
    assert.equal(fs.readFileSync('real/l/../a.txt', 'utf8'), 'in real')
    fs.writeFileSync('real/l/../b.txt', 'via link')
    assert.equal(fs.readFileSync('real/b.txt', 'utf8'), 'via link')
    // shell：命令文本里的写法也要拒，得在链接还在的时候判（命令文本检查只看得见检查那一刻文件系统上有的东西）。
    // 不拒的话，这台开发机上没有原生护栏，bash 真能读到令牌。
    for (const command of ['cat ' + workspace + '/dot-link/../shared_prefs/engine.xml', 'cd ' + workspace + '/dot-link && cat ../shared_prefs/engine.xml']) {
      const refused = spawnSync('bash', ['-c', command], { encoding: 'utf8' })
      assert.equal(refused.status, 126, command + ' → ' + JSON.stringify(refused))
      assert.match(refused.stderr, /文件访问范围/)
      assert.equal(refused.stdout, '')
    }
    // cd 进工作区里的链接目录、再用 ../x：真实路径还在工作区，照常执行。
    const viaLink = spawnSync('bash', ['-c', 'cd ' + workspace + '/real/l && cat ../a.txt'], { encoding: 'utf8' })
    assert.equal(viaLink.stdout.trim(), 'in real', viaLink.stderr)
  } finally {
    fs.rmSync('dot-link', { force: true })
    fs.rmSync('real', { recursive: true, force: true })
  }
  // 硬链接（2026-12-13）：受保护的、秘密目录里的文件不许被硬链接到工作区；工作区里的文件硬链接到工作区照常
  // （pnpm 从 store 往 node_modules 里链就是这么做的）。
  denied(() => fs.linkSync(path.join(appDir, 'files', 'run', 'guard-rules.json'), 'rules-link'))
  denied(() => fs.linkSync(path.join(appDir, 'shared_prefs', 'engine.xml'), 'prefs-link'))
  assert.equal(fs.existsSync('rules-link'), false)
  assert.equal(fs.existsSync('prefs-link'), false)
  fs.linkSync('a.txt', 'a-link.txt')
  assert.equal(fs.readFileSync('a-link.txt', 'utf8'), 'in workspace')
  fs.unlinkSync('a-link.txt')
  // 内置 Python 的运行时和随包带的包（files/chaquopy、files/chaquopy-ext）：和 Python 那一侧的护栏一样只许读——
  // 不然模型能把一个 .py / .so 写进去，Python 下次 import 的就是它（2026-12-07 补）。
  const site = path.join(appDir, 'files', 'chaquopy-ext', 'site')
  assert.equal(fs.readFileSync(path.join(site, 'PIL.py'), 'utf8'), '# pil')
  assert.ok(fs.statSync(site).isDirectory())
  denied(() => fs.writeFileSync(path.join(site, 'evil.py'), 'x'))
  denied(() => fs.appendFileSync(path.join(site, 'PIL.py'), 'import os'))
  denied(() => fs.mkdirSync(path.join(site, 'evil')))
  denied(() => fs.rmSync(path.join(site, 'PIL.py')))
  assert.equal(fs.readFileSync(path.join(site, 'PIL.py'), 'utf8'), '# pil')
  // 经符号链接绕出去：读、写照旧拒绝。
  denied(() => fs.readFileSync('link/secret.txt'))
  await deniedAsync(() => fs.promises.writeFile('link/new.txt', 'x'))
  // 工具里常见的「往上层找配置文件」：一路问到根目录，不会因为被拒而中断，也找不到。
  const name = 'tsconfig.json'
  let dir = process.cwd()
  for (;;) {
    if (fs.existsSync(path.join(dir, name))) throw new Error('不应该找到')
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const found = await new Promise((resolve, reject) => {
    const walk = current => fs.stat(path.join(current, name), (error, st) => {
      if (st && st.isFile()) return resolve(path.join(current, name))
      if (error.code !== 'ENOENT') return reject(error)
      const parent = path.dirname(current)
      if (parent === current) return resolve(null)
      walk(parent)
    })
    walk(process.cwd())
  })
  assert.equal(found, null)
  // shell：范围内的命令照常跑；范围外路径的命令照旧拒绝并说明原因；命令底线拦灾难命令。
  const fine = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' })
  assert.equal(fine.stdout.trim(), 'ok')
  const cleaned = spawnSync('bash', ['-c', 'mkdir -p sub/x && rm -rf sub && echo cleaned'], { encoding: 'utf8' })
  assert.equal(cleaned.stdout.trim(), 'cleaned', cleaned.stderr)
  for (const command of ['ls /sdcard/DCIM', 'echo hi > /sdcard/x.txt']) {
    const refused = spawnSync('bash', ['-c', command], { encoding: 'utf8' })
    assert.equal(refused.status, 126, command + ' → ' + JSON.stringify(refused))
    assert.match(refused.stderr, /文件访问范围/)
    assert.equal(refused.stdout, '')
  }
  // 命令底线的用例放在「找不到外部命令」的环境里执行（PATH 指向不存在的目录）：底线按命令文本判定，结果不变；
  // 万一没拦住，bash 也只会报找不到命令（见 test-hardline.cjs 第 4 部分开头）。
  const floor = spawnSync('/bin/bash', ['-c', 'rm -rf ' + downloads], { encoding: 'utf8', env: { ...process.env, PATH: '/no-commands-here' } })
  assert.equal(floor.status, 126)
  assert.match(floor.stderr, /命令底线/)
  assert.equal(floor.stdout, '')
  console.log('tool child ok')
})().catch(error => {
  console.log('tool child failed: ' + (error && error.stack || error))
  process.exit(1)
})
`
const storageScript = `
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const [workspace, appDir, downloads] = ${JSON.stringify([workspace, appDir, downloads])}
process.chdir(workspace)
// 「整个存储」那一档没有范围护栏：范围外的文件读得到，范围外的路径写进命令也照常执行。
assert.equal(typeof fs.readFileSync('/etc/hosts', 'utf8'), 'string')
assert.equal(typeof fs.statSync('/etc/hosts'), 'object')
const listing = spawnSync('bash', ['-c', 'echo /etc/hosts'], { encoding: 'utf8' })
assert.equal(listing.status, 0, listing.stderr)
assert.equal(listing.stdout.trim(), '/etc/hosts')
assert.equal(fs.readFileSync(path.join(appDir, 'files', 'engine', 'main.mjs'), 'utf8'), '// engine')
// 命令底线照样拦（放在找不到外部命令的环境里执行，万一没拦住也无害）。
const floor = spawnSync('/bin/bash', ['-c', 'rm -rf ' + downloads], { encoding: 'utf8', env: { ...process.env, PATH: '/no-commands-here' } })
assert.equal(floor.status, 126, JSON.stringify(floor))
assert.match(floor.stderr, /命令底线/)
console.log('storage child ok')
`
const childEnv = extra => ({
  ...process.env, ZCODE_P26_FILE_GUARD_DRY: '', ZCODE_P26_FILE_GUARD_ROOTS: 'sdcard,storage,data', ZCODE_P26_APP_DIR: appDir, HOME: home, TMPDIR: path.join(root, 'tmp'),
  ...extra,
})
function runChild(label, env, args) {
  const child = spawnSync(process.execPath, ['--require', guardPath, ...args], { encoding: 'utf8', env })
  if (child.error) throw child.error
  if (child.status !== 0) {
    console.log(`${label}的子进程失败（退出码 ${child.status}）：\n${child.stdout}${child.stderr}`)
    process.exit(1)
  }
  return child
}

// 智能体自己的进程：护栏靠启动参数认出来——入口是 …/agent/zcode.cjs、参数里有 app-server（和 engine/main.mjs 起智能体的写法一样）。
// 入口放在 App 目录里（范围内）：Node 加载主脚本之前会先解析它的真实路径，这一步也要过护栏——手机上入口在 files/engine 里，同理。
const agentEntry = path.join(appDir, 'agent', 'zcode.cjs')
fs.mkdirSync(path.dirname(agentEntry), { recursive: true })
fs.writeFileSync(agentEntry, agentScript)
const agent = runChild('智能体进程', childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads' }), [agentEntry, 'app-server', '--stdio'])
assert.match(agent.stdout, /child ok/)
assert.match(agent.stderr, /file-guard: installed \(scope downloads, host agent, command floor on\)/)
assert.match(agent.stderr, /file-guard: refused a shell command touching \/sdcard\/DCIM/)
passed++

test('模型命令起的子进程：范围外的文件「问在不在」一律回答不存在，其余照旧', () => {
  const tool = runChild('子进程', childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads' }), ['-e', toolScript])
  assert.match(tool.stdout, /tool child ok/)
  assert.match(tool.stderr, /file-guard: installed \(scope downloads, host tool, command floor on\)/)
  // 光改入口的名字不算：同一个脚本当普通脚本起（入口不是 …/zcode.cjs），就是子进程的做法。
  const plain = path.join(appDir, 'agent', 'plain.cjs')
  fs.copyFileSync(agentEntry, plain)
  const asTool = spawnSync(process.execPath, ['--require', guardPath, plain, 'app-server', '--stdio'], { encoding: 'utf8', env: childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads' }) })
  assert.notEqual(asTool.status, 0)
  assert.match(asTool.stderr, /host tool/)
})

test('引擎自己起的其它进程（MCP 服务器、pnpm 和构建工具的入口）也按智能体进程对待', () => {
  // 入口在引擎目录里的进程是给模型用的工具，不是模型用命令起的子进程：范围外的文件照旧拒绝并说明原因
  // （2026-12-07 查明：当成子进程的话，read_document 读范围外的文件会报「文件不存在」，把真正的原因藏起来）。
  // 智能体脚本断言工作区里的文件一模一样（它跑在子进程用例之后，那边的用例往工作区里写过文件），先复位。
  for (const name of fs.readdirSync(workspace)) if (name !== 'a.txt' && name !== 'link') fs.rmSync(path.join(workspace, name), { recursive: true, force: true })
  const engine = path.join(appDir, 'files', 'engine', 'probe')
  fs.mkdirSync(path.join(engine, 'documents'), { recursive: true })
  const mcpEntry = path.join(engine, 'documents', 'server.cjs')
  fs.writeFileSync(mcpEntry, agentScript)
  // 引擎目录按「另一种写法」给：macOS 的临时目录 /var/… 是 /private/var/… 的链接，和手机上 /data/user/0 → /data/data 是同一种情况，两种写法都要认得出。
  const alias = root.includes('/private/var/') ? root.replace('/private/var/', '/var/') : root
  const mcp = runChild('引擎目录里的入口', childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads', ZCODE_ENGINE_DIR: path.join(alias, 'app', 'files', 'engine', 'probe') }), [mcpEntry])
  assert.match(mcp.stdout, /child ok/)
  assert.match(mcp.stderr, /host agent, command floor on/)
  // 入口不在引擎目录里（引擎目录指到了别处）：还是子进程。
  const elsewhere = spawnSync(process.execPath, ['--require', guardPath, mcpEntry], { encoding: 'utf8', env: childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads', ZCODE_ENGINE_DIR: path.join(appDir, 'elsewhere') }) })
  assert.notEqual(elsewhere.status, 0)
  assert.match(elsewhere.stderr, /host tool/)
})

test('整个存储那一档：没有范围护栏（命令底线见 test-hardline.cjs）', () => {
  const wide = runChild('整个存储', childEnv({ ZCODE_P26_FILE_SCOPE: 'storage' }), ['-e', storageScript])
  assert.match(wide.stdout, /storage child ok/)
  assert.match(wide.stderr, /file-guard: installed \(scope storage, no path limits, host tool, command floor on\)/)
})

// exec、execFile（和同步版）、fork 以前不经过子进程的包装：既不过命令底线，也拿不到原生护栏的环境
// （2026-12-11 用探针证实）。这里在真的装了护栏的子进程里把每个入口都走一遍；原生护栏环境的检查在 test-native-guard.cjs。
const execFamilyScript = `
'use strict'
const childProcess = require('node:child_process')
const assert = require('node:assert/strict')
const [downloads, outsideFile] = ${JSON.stringify([downloads, path.join(outside, 'secret.txt')])}
const run = fn => new Promise(resolve => fn((error, stdout, stderr) => resolve({ code: error && error.code, stdout: String(stdout), stderr: String(stderr) })))
;(async () => {
  // 命令底线：经 execFile 起 shell 也拦（放在找不到外部命令的环境里，万一没拦住也无害；所以 shell 用绝对路径）
  const floor = await run(done => childProcess.execFile('/bin/bash', ['-c', 'rm -rf ' + downloads], { env: { ...process.env, PATH: '/no-commands-here' } }, done))
  assert.equal(floor.code, 126, JSON.stringify(floor))
  assert.match(floor.stderr, /命令底线/)
  // 文件范围：经 exec 起的命令里写了范围外的路径也拦，退出码 126、说明原因
  const scope = await run(done => childProcess.exec('cat ' + outsideFile, done))
  assert.equal(scope.code, 126, JSON.stringify(scope))
  assert.match(scope.stderr, /文件访问范围/)
  // 同步版：被拒时抛出来，带着退出码和原因
  assert.throws(() => childProcess.execSync('cat ' + outsideFile), error => error.status === 126 && /文件访问范围/.test(String(error.stderr)))
  assert.throws(() => childProcess.execFileSync('/bin/bash', ['-c', 'cat ' + outsideFile]), error => error.status === 126 && /文件访问范围/.test(String(error.stderr)))
  // 正常的照常能跑；参数省略、位置互换的几种写法都要认
  const ok = await run(done => childProcess.execFile('echo', ['hello'], done))
  assert.equal(ok.stdout.trim(), 'hello')
  const bare = await run(done => childProcess.execFile('echo', done))
  assert.equal(bare.stdout.trim(), '')
  const withOptions = await run(done => childProcess.execFile('echo', ['there'], { cwd: process.cwd() }, done))
  assert.equal(withOptions.stdout.trim(), 'there')
  assert.equal(childProcess.execFileSync('echo', ['sync']).toString().trim(), 'sync')
  assert.equal(String(childProcess.execSync('echo sync')).trim(), 'sync')
  // promisify 的返回值和原来一样（自定义的标记跟着包装搬过来了）
  const { stdout } = await require('node:util').promisify(childProcess.execFile)('echo', ['promisified'])
  assert.equal(stdout.trim(), 'promisified')
  const fromExec = await require('node:util').promisify(childProcess.exec)('echo from-exec')
  assert.equal(fromExec.stderr, '')
  assert.equal(fromExec.stdout.trim(), 'from-exec')
  console.log('exec family child ok')
})().catch(error => {
  console.log('exec family child failed: ' + (error && error.stack || error))
  process.exit(1)
})
`
test('exec、execFile 和它们的同步版：命令底线和文件范围都管得到，正常调用不受影响', () => {
  const child = runChild('exec 这一家', childEnv({ ZCODE_P26_FILE_SCOPE: 'downloads' }), ['-e', execFamilyScript])
  assert.match(child.stdout, /exec family child ok/)
})

// 拦截日志必须真的写出来：子进程里拦了那么多次，一条都不能少。2026-12-05 在 P26 上查明它一直没写——护栏把自己拦掉了。
const guardLogText = fs.readFileSync(path.join(appDir, 'files', 'logs', 'file-guard.log'), 'utf8')
assert.match(guardLogText, /shell command touching \/sdcard\/DCIM/)
assert.match(guardLogText, /\bfs open '\/etc\/hosts'/)   // 记的是去掉 Sync 后缀的调用名
assert.ok(guardLogText.split('\n').filter(line => /^\d{4}-\d{2}-\d{2}T/.test(line)).length >= 10, '拦截记录少于 10 行：' + guardLogText)
// 子进程里「回答不存在」的那些也记了一笔（probe），和真正的拒绝（fs）分得开。
assert.match(guardLogText, /probe stat '.*secret\.txt' \(out of scope, answered as missing\)/)
fs.rmSync(root, { recursive: true, force: true })
passed++

console.log(`ok：${passed} 组检查全部通过`)
