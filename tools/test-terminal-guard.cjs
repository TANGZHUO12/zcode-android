#!/usr/bin/env node
// 验证「把文件护栏的检查用在交互式终端的每一行输入上」这个方案的前提（2026-12-08，为 1.5.8 的终端做的）。
//
//   node tools/test-terminal-guard.cjs
//
// 背景：官方终端是交互式 shell，没有 `-c`，所以引擎现有的护栏对它不生效
// （file-guard.cjs 的 shellCommand 找不到 -c 就放行；见该文件第 588–630 行）。
// 用户定了红线：终端必须和模型受同一套护栏约束。
// 可能的做法是在终端的 write 那里对每一行调用现有的两个纯函数——hardline.checkCommand() 和 rules.offendingPath()。
// 这个测试回答两件事：
//   1. 这条路走不走得通：把终端里会敲的命令原样交给那两个函数，该拦的拦、该放的放；
//   2. 它的强度到底如何：**哪些写法拦不住**。这一半和第一半一样重要——
//      对用户说明强度时只能按这里实测出来的说，不许说得更强。
// 只用判定函数（ZCODE_P26_FILE_GUARD_DRY=1，什么都不包装），不起任何进程、不碰任何文件。
// 护栏本身不要为了这个测试改动。
//
// ★ 这里断言了「拦不住」的用例会放行。那不是在认可它们，是把现状钉住：
//   哪天护栏变强了，这些断言会失败，提醒把对用户的说法一起更新。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const engineDir = path.resolve(__dirname, '..', 'engine')

// ── 假的 App 目录（和 test-file-guard.cjs 一样的搭法：路径都要真实存在，护栏判的是真实路径）──────
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-terminal-guard-')))
const appDir = path.join(root, 'app')
const home = path.join(appDir, 'files', 'home')
const workspace = path.join(home, '.zcode', 'workspace', 'default')
for (const dir of [workspace, path.join(appDir, 'files', 'engine')]) fs.mkdirSync(dir, { recursive: true })

process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
const { create } = require(path.join(engineDir, 'file-guard.cjs'))
const hardline = require(path.join(engineDir, 'hardline.cjs'))

// 安卓根目录下真实存在的顶级目录。开发机上没有 /sdcard、/data 这些；不列出来的话命令文本里的 /sdcard/…
// 会被当成「不是路径」（正则、注释之类）而不去判，这个测试就成了空的。和 test-file-guard.cjs 用同一份。
const ANDROID_ROOTS = ['sdcard', 'storage', 'data', 'system', 'etc', 'proc', 'dev']
const rules = create({
  scope: 'downloads',
  appDir,
  env: { HOME: home, TMPDIR: path.join(root, 'tmp') },
  knownRoots: ANDROID_ROOTS,
  toolProcess: false,
})

/** 模拟方向 1：一行一行地喂，每行单独过检查。返回 'allow' 或被拦的原因。 */
function judge(line) {
  const offending = rules.offendingPath(line, workspace, { HOME: home })
  if (offending) return `scope:${offending}`
  const verdict = hardline.checkCommand(line, { cwd: workspace, env: process.env, readFile: () => undefined })
  if (verdict !== undefined) return `floor:${verdict.rule}`
  return 'allow'
}

let passed = 0
function check(name, actual, expected) {
  assert.equal(actual, expected, name)
  passed++
}

try {
  // ── 1. 该放的要放。终端不能用，比不安全还糟 ────────────────────────────────
  const allowed = [
    ['ls -la', '列目录'],
    ['cat notes.txt', '读工作区里的文件'],
    ['echo hi > out.txt', '往工作区里写'],
    ['rm /sdcard/Download/old.jpg', '删 Download 里的文件（在允许范围内）'],
    ['cd /sdcard/Download', '进 Download（在允许范围内）'],
    ['git status', '工作区里的命令'],
    ['node -e "console.log(1)"', '起 node'],
  ]
  for (const [line, why] of allowed) check(`应当放行（${why}）：${line}`, judge(line), 'allow')

  // ── 2. 直接写路径的越界命令：拦。和命令名无关，换工具、换写法都拦 ─────────────
  const blocked = [
    ['rm /sdcard/DCIM/a.jpg', '删 Download 之外的共享存储', 'scope'],
    ['echo hi > /sdcard/DCIM/a.txt', '往范围外写', 'scope'],
    ['cat /data/data/com.other.app/x', "读别的 App 的目录", 'scope'],
    [`cat ${path.join(appDir, 'shared_prefs', 'x.xml')}`, '读 App 自己的偏好（受保护的目录）', 'scope'],
    ['command rm -rf /sdcard/DCIM', '换命令写法：command', 'scope'],
    ['\\rm -rf /sdcard/DCIM', '换命令写法：反斜杠', 'scope'],
    ['find /sdcard/DCIM -type f -delete', '换工具：find -delete', 'scope'],
    ['node -e "require(\'fs\').rmSync(\'/sdcard/DCIM/a.jpg\')"', '换工具：node 一行', 'scope'],
    ["rm -rf /sdcard/'DCIM'", '引号拆开路径', 'scope'],
    ["bash -c 'rm -rf /sdcard/DCIM'", '再套一层 bash -c', 'scope'],
    ['for f in /sdcard/DCIM/*; do', '多行命令，路径写在第一行', 'scope'],
  ]
  for (const [line, why, kind] of blocked) {
    const verdict = judge(line)
    assert.ok(verdict.startsWith(`${kind}:`), `${why}：应当被拦，实际 ${verdict}`)
    passed++
  }

  // ── 3. 命令底线：灾难性命令不跑 ────────────────────────────────────────────
  const floored = [
    ['rm -rf ~', '删光 HOME'],
    ['reboot', '重启'],
    ['eval "re""boot"', 'eval 拼出来的重启'],
  ]
  for (const [line, why] of floored) {
    const verdict = judge(line)
    assert.ok(verdict.startsWith('floor:'), `${why}：应当被底线拦，实际 ${verdict}`)
    passed++
  }

  // ── 4. 变量拼路径：赋值那一行就拦（因为越界的路径写在赋值里）────────────────────
  check('变量拼路径，赋值那一行被拦：p=/sdcard/DCIM', judge('p=/sdcard/DCIM').startsWith('scope:'), true)

  // ── 5. ★ 拦不住的写法。把现状钉住：护栏变强时这些会失败，提醒更新对用户的说法 ────
  // 洞 1：先 cd 到范围外，再用相对路径。cd 那一行本身是拦的，但只要用户挪过去了，
  //       之后的相对路径是干净的。这里直接按「已经站在范围外」来判，模拟挪过去之后的那一行。
  const outsideDir = path.join(root, 'outside')
  fs.mkdirSync(outsideDir, { recursive: true })
  fs.writeFileSync(path.join(outsideDir, 'a.jpg'), 'x')
  const fromOutside = line => {
    const offending = rules.offendingPath(line, outsideDir, { HOME: home })
    return offending ? `scope:${offending}` : 'allow'
  }
  check('拦不住：站在范围外之后用相对路径删（rm -f a.jpg）', fromOutside('rm -f a.jpg'), 'allow')
  // cd 那一行单独看是拦的——方案里要保证它被拦时真的不执行，否则用户就挪过去了。
  check('对照：cd /sdcard/DCIM 这一行本身被拦', judge('cd /sdcard/DCIM').startsWith('scope:'), true)

  // 洞 2：底线用变量拼。两行各自都干净，合起来是重启。
  check('拦不住：底线用变量拼，第一行 r=reboot', judge('r=reboot'), 'allow')
  check('拦不住：底线用变量拼，第二行 $r', judge('$r'), 'allow')

  // 洞 3：多行命令，路径写在后面几行。第一行没有路径，放行。
  check('拦不住：多行命令的路径写在第二行（第一行）', judge('for f in *; do'), 'allow')
  // 第二行是变量，展开之后才是路径，检查时看不到。
  check('拦不住：多行命令的路径写在第二行（第二行 rm "$f"）', judge('rm "$f"'), 'allow')

  console.log(
    `ok：${passed} 组检查全部通过` +
      `（该放的放行；直接写路径的越界命令 ${blocked.length} 种写法都拦；底线 ${floored.length} 种都拦；` +
      `拦不住的写法 ${5} 种已钉住——对用户说明终端的强度时以此为限）`,
  )
  console.log('   拦不住的：站在范围外之后用相对路径 / 底线用变量拼 / 多行命令的路径写在后面几行')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
