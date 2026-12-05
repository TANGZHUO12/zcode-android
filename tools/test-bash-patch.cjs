#!/usr/bin/env node
// 验证自带 bash 的补丁（tools/patch-bash.py）。
//
//   node tools/test-bash-patch.cjs
//
// 在开发机上核对三件事：原版没被动过；打进 APK 的 libbash.so 是补丁版；两者除了那 4 个字节之外逐字节相同。
// 「裸命令不再让 bash 被杀」本身只能在手机的 App 进程里验证（见 docs/02「三条铁律」里的自查办法）。
'use strict'
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const pristine = fs.readFileSync(path.join(root, 'prebuilts', 'bash', 'bash-linux-aarch64'))
const shipped = fs.readFileSync(path.join(root, 'android', 'prebuilts', 'jniLibs', 'arm64-v8a', 'libbash.so'))
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex')
// musl faccessat() 开头那条 cbnz 在文件里的位置（虚拟地址 0x4bb080，文本段从 0x400000 起对应文件偏移 0）。
const AT = 0xbb080

assert.equal(sha256(pristine), '8877ad33344af461ed801066322fd9a7808cd73e4e81087da228e32e8fad54ca',
  '原版 bash 的指纹变了：有人换过 prebuilts/bash。先按 docs/02「三条铁律」的办法重新反汇编、确认补丁位置，再改 tools/patch-bash.py')
assert.equal(sha256(shipped), '4583fc2c1366c3677a372c952ceecf5d4d2cb03b6038f760a970b1bf67fb37de',
  '打进 APK 的 libbash.so 不是补丁版（裸命令会让 bash 被杀）：跑一次 python3 tools/patch-bash.py')
assert.equal(shipped.length, pristine.length, '补丁版和原版的大小不一样')
assert.deepEqual([...pristine.subarray(AT, AT + 4)], [0xa3, 0x01, 0x00, 0x35], '原版里那条 cbnz 的位置或内容变了')
assert.deepEqual([...shipped.subarray(AT, AT + 4)], [0x63, 0x03, 0x00, 0x35], '补丁后的那条 cbnz 不对')
assert.ok(pristine.subarray(0, AT).equals(shipped.subarray(0, AT)), '这 4 个字节之前有别的改动')
assert.ok(pristine.subarray(AT + 4).equals(shipped.subarray(AT + 4)), '这 4 个字节之后有别的改动')

const check = spawnSync('python3', ['-I', path.join(__dirname, 'patch-bash.py'), '--check'], { encoding: 'utf8' })
assert.equal(check.status, 0, check.stdout + check.stderr)
assert.match(check.stdout, /是补丁版/)

console.log('ok：自带 bash 的补丁核对通过（和原版只差 0xbb080 处的 4 个字节）')
