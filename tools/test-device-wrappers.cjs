#!/usr/bin/env node
// 验证 tools/device.sh 和六个包装脚本把命令发给哪台设备（用假的 adb 记录参数，不碰任何真机）。
//
//   node tools/test-device-wrappers.cjs
//
// 背景：2026-12-05 包装脚本设了 ZCODE_DEVICE 却没 export，device.sh 收不到、退回 auto 挑了唯一连着的真机，
// 一整轮「模拟器实验」做到了 Q25 真机上（装了可调试的实验包、往 App 私有目录里推了测试文件）。
// 所以这里守住两件事：每个包装脚本发到它名字对应的那一台；指定的是模拟器而对方不是模拟器时必须拒绝执行。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

// 假序列号：测试只用它验证「命令发给了哪一台」，跟任何真机无关。
const P26 = 'p26-fake-serial'
const Q25 = 'q25-fake-serial'
const XIAOMI = 'xiaomi-fake-serial'
const K100 = 'k100-fake-serial'

const tools = __dirname
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-p26-device-')))
const log = path.join(root, 'args.txt')
// 假的 adb：记下收到的参数；被问「是不是模拟器」时按 FAKE_ADB_QEMU 回答；devices 报告没有任何真机。
const adbDir = path.join(root, 'platform-tools')
fs.mkdirSync(adbDir)
fs.writeFileSync(path.join(adbDir, 'adb'), [
  '#!/bin/sh',
  'echo "$@" >> "$FAKE_ADB_LOG"',
  // 被问「是不是模拟器」时照真 adb 的样子把标准输入读到头再回答（真 adb shell 就是这样，坑就在这儿）。
  '[ "$1" = "-s" ] && [ "$3" = "shell" ] && [ "$4" = "getprop" ] && [ "$5" = "ro.kernel.qemu" ] && { cat >/dev/null; echo "${FAKE_ADB_QEMU:-0}"; }',
  // 被要求 `shell cat` 时把标准输入原样吐出来：用来验证输入有没有被半路读走。
  '[ "$1" = "-s" ] && [ "$3" = "shell" ] && [ "$4" = "cat" ] && exec cat',
  'exit 0',
].join('\n'))
fs.chmodSync(path.join(adbDir, 'adb'), 0o755)

/** 跑一个脚本。默认不带 ZCODE_DEVICE（模拟「调用方没有导出这个变量」），序列号用上面那三个假的。 */
function run(args, { qemu = '1', device, serials = true } = {}) {
  fs.writeFileSync(log, '')
  const result = spawnSync('bash', args, {
    cwd: tools,
    env: {
      PATH: process.env.PATH,
      ANDROID_HOME: root,
      FAKE_ADB_LOG: log,
      FAKE_ADB_QEMU: qemu,
      ...(device ? { ZCODE_DEVICE: device } : {}),
      ...(serials ? { ZCODE_SERIAL_P26: P26, ZCODE_SERIAL_Q25: Q25, ZCODE_SERIAL_XIAOMI: XIAOMI, ZCODE_SERIAL_K100: K100 } : {}),
    },
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  const sent = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
  return { ...result, sent, last: sent.at(-1) ?? '' }
}

try {
  let passed = 0

  // 1. 每个包装脚本发到它名字对应的那一台。模拟器那两个会先问一句「是不是模拟器」，所以看最后一条。
  for (const [script, target] of [['p26.sh', P26], ['q25.sh', Q25], ['xiaomi.sh', XIAOMI], ['k100.sh', K100], ['emu-p26.sh', 'emulator-5556'], ['emu-q25.sh', 'emulator-5558'], ['emu-portrait.sh', 'emulator-5560']]) {
    const result = run([path.join(tools, script), 'shell', 'echo', 'hi'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.last, `-s ${target} shell echo hi`, `${script} 没有发到它名字对应的那台设备`)
    passed++
  }

  // 2. 直接用 device.sh、显式指定模拟器：同样先确认再执行。
  const direct = run([path.join(tools, 'device.sh'), 'shell', 'echo', 'hi'], { device: 'emu-q25' })
  assert.equal(direct.status, 0, direct.stderr)
  assert.equal(direct.last, '-s emulator-5558 shell echo hi')
  passed++
  const directPortrait = run([path.join(tools, 'device.sh'), 'shell', 'echo', 'hi'], { device: 'emu-portrait' })
  assert.equal(directPortrait.status, 0, directPortrait.stderr)
  assert.equal(directPortrait.last, '-s emulator-5560 shell echo hi')
  passed++

  // 3. 指定模拟器、对方却不是模拟器（或者根本没连上）：必须拒绝，命令一个字都不能发出去。
  for (const [script, target] of [['emu-p26.sh', 'emulator-5556'], ['emu-q25.sh', 'emulator-5558'], ['emu-portrait.sh', 'emulator-5560']]) {
    for (const qemu of ['0', '']) {
      const result = run([path.join(tools, script), 'install', '-r', 'x.apk'], { qemu })
      assert.equal(result.status, 2, `${script}：对方不是模拟器时应当退出码 2，实际 ${result.status}`)
      assert.match(result.stderr, /不是模拟器/)
      assert.deepEqual(result.sent, [`-s ${target} shell getprop ro.kernel.qemu`], `${script}：除了确认身份，不该再发任何命令`)
      passed++
    }
  }
  // 4. 标准输入要留给真正的命令。对模拟器确认身份的那一句 adb shell 会把标准输入整个读走，不挡住的话
  // 「… tee 文件 < 某个配置」写进去的是 0 字节（2026-12-07 往竖屏模拟器的 App 里灌模拟模型的配置时踩到）。
  // 三台模拟器的包装脚本都查。
  for (const script of ['emu-p26.sh', 'emu-q25.sh', 'emu-portrait.sh']) {
    fs.writeFileSync(log, '')
    const piped = spawnSync('bash', [path.join(tools, script), 'shell', 'cat'], {
      cwd: tools,
      input: 'piped through stdin\n',
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ANDROID_HOME: root, FAKE_ADB_LOG: log, FAKE_ADB_QEMU: '1' },
    })
    assert.equal(piped.status, 0, piped.stderr)
    assert.equal(piped.stdout, 'piped through stdin\n', `${script}：经过包装脚本之后标准输入被读走了`)
    passed++
  }
  // 5. 真机通道没设序列号：必须拒绝执行，一条 adb 命令都不许发出去（不能猜、也不能落到唯一连着的那台）。
  for (const script of ['p26.sh', 'q25.sh', 'xiaomi.sh', 'k100.sh']) {
    const result = run([path.join(tools, script), 'shell', 'echo', 'hi'], { serials: false })
    assert.equal(result.status, 2, `${script}：没设序列号时应当退出码 2，实际 ${result.status}`)
    assert.match(result.stderr, /没有设置序列号/, `${script}：报错里应当说明缺哪个环境变量`)
    assert.deepEqual(result.sent, [], `${script}：没设序列号时不该给 adb 发任何命令`)
    passed++
  }
  console.log(`ok：${passed} 组检查全部通过（包装脚本各发各的，模拟器通道遇到非模拟器会拒绝，真机通道没设序列号会拒绝，标准输入不会被半路读走）`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
