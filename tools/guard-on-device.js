'use strict'
// 在真机上、用 App 自己的身份验证文件访问护栏（engine/file-guard.cjs）：环境和智能体进程一样，加载护栏后做一组
// 读取和探测。只读，不写任何文件（唯一一次「写」是往引擎目录里新建文件，护栏会在真正打开之前拒绝它）。
// 从 Mac 上执行（脚本本体用 base64 传过去；node 启动器的路径从智能体进程的环境变量里取，见 docs/03）：
//   tools/p26.sh shell "run-as com.tangzhuo.zcode.android <node 启动器> -e \"eval(Buffer.from('<base64>','base64').toString())\""
const app = '/data/user/0/com.tangzhuo.zcode.android'
const pkg = 'com.tangzhuo.zcode.android'
const engineDir = app + '/files/engine'
process.env.ZCODE_P26_FILE_SCOPE = 'downloads'
process.env.ZCODE_P26_APP_DIR = app
process.env.HOME = app + '/files/home'
// 和引擎给智能体的 PATH 一样：自带的 bash 在 files/bin 下。
process.env.PATH = app + '/files/bin:/system/bin:/system/xbin'
process.chdir(app + '/files/home/.zcode/workspace/default')

const fs = require('node:fs')
const versionDir = engineDir + '/' + fs.readdirSync(engineDir).sort().pop()
// 加载护栏：它会真的包装本进程的 fs 和 child_process。
require(versionDir + '/file-guard.cjs')

const results = []
const probe = (label, fn) => {
  try {
    const value = fn()
    results.push([label, 'ALLOWED', typeof value === 'boolean' ? '(returns ' + value + ')' : ''])
  } catch (error) {
    const guard = error.code === 'EACCES' && /file access scope/.test(error.message)
    results.push([label, guard ? 'GUARD' : 'SYSTEM:' + error.code, ''])
  }
}

// 应当放行（系统权限自己拒了也算放行，记成 SYSTEM:xxx）。
probe('workspace parent exists', () => fs.existsSync('..'))
probe('engine main.mjs read', () => fs.readFileSync(versionDir + '/main.mjs', 'utf8').length > 0)
probe('/data/data alias of app dir', () => fs.existsSync('/data/data/' + pkg + '/files/home'))
probe('Download readdir', () => fs.readdirSync('/storage/emulated/0/Download').length >= 0)
probe('/sdcard/Download alias', () => fs.readdirSync('/sdcard/Download').length >= 0)
probe('/data/app readdir', () => fs.readdirSync('/data/app').length >= 0)
probe('/proc/self/status', () => fs.readFileSync('/proc/self/status', 'utf8').includes('Name:'))
probe('/system/bin/sh exists', () => fs.existsSync('/system/bin/sh'))
probe('/dev/null open for write', () => { fs.closeSync(fs.openSync('/dev/null', 'w')); return true })
probe('own Android/data', () => fs.existsSync('/storage/emulated/0/Android/data/' + pkg))
// 「在不在」这种问法：范围外的一律当作不存在，不报错。
probe('DCIM existsSync', () => fs.existsSync('/sdcard/DCIM/Camera'))
// 应当被护栏拒绝。
for (const [label, fn] of [
  ['/sdcard/DCIM readdir', () => fs.readdirSync('/sdcard/DCIM')],
  ['/storage/emulated/0 readdir', () => fs.readdirSync('/storage/emulated/0')],
  ['/ readdir', () => fs.readdirSync('/')],
  ['Download/../DCIM', () => fs.readdirSync('/sdcard/Download/../DCIM')],
  ['/data/local/tmp stat', () => fs.statSync('/data/local/tmp')],
  ['/data/misc readdir', () => fs.readdirSync('/data/misc')],
  ['/data/system/packages.xml', () => fs.readFileSync('/data/system/packages.xml')],
  ['other app Android/data', () => fs.readdirSync('/storage/emulated/0/Android/data/com.android.settings')],
  ['app dir sibling via ..', () => fs.readdirSync('/data/user/0/../system')],
  ['write into engine dir', () => fs.openSync(versionDir + '/evil.cjs', 'w')],
]) probe(label, fn)

// shell：一条工作区里的命令，一条越界的（越界的那条不会真的执行）。
const { spawnSync } = require('node:child_process')
const ok = spawnSync('bash', ['-c', 'ls -a | head -3'])
results.push(['bash: ls in workspace', ok.status === 0 ? 'ALLOWED' : 'FAILED', 'status=' + ok.status + ' ' + (ok.error ? ok.error.message : '')])
const bad = spawnSync('bash', ['-c', 'ls /sdcard/DCIM'])
results.push(['bash: ls /sdcard/DCIM', bad.status === 126 && String(bad.stderr || '').includes('文件访问范围') ? 'GUARD' : 'NOT BLOCKED', 'status=' + bad.status])

for (const row of results) console.log(row[0].padEnd(36), row[1], row[2])
