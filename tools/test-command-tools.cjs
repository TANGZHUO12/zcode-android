#!/usr/bin/env node
// 检查打进包里的命令行工具（1.5.4 加的 patch、make、tree、zip、xz、jq）：在不在、能不能裸链接（RUNPATH 是不是 $ORIGIN）、
// 16KB 页的手机上能不能装（加载段对齐）、安装时会不会建链接。
//
//   node tools/test-command-tools.cjs
//
// 这些是 Termux 的 arm64 程序，电脑上跑不了，所以只能做静态检查：
//  - ELF 的 DT_RUNPATH 必须已经改成 $ORIGIN（打包脚本 tools/fetch-build-tools.py 的 patch_runpath）；
//    没改的话它会在 /data/data/com.termux/files/usr/lib 找库，手机上直接起不来；
//  - 加载段对齐 ≥ 16KB（安卓 15 起有的手机是 16KB 页，对齐不对的 .so 装不上）；
//  - EngineInstaller.kt 里要有对应的符号链接，否则模型在手机上写 `patch` 找不到命令。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const jni = path.join(root, 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
const installer = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'engine', 'EngineInstaller.kt'), 'utf8')

/** 一个 ELF64 的 (动态段里的 RUNPATH/RPATH, 加载段对齐)。 */
function elfInfo(data) {
  assert.equal(data.readUInt8(4), 2, '不是 64 位 ELF')
  const phoff = Number(data.readBigUInt64LE(0x20))
  const phentsize = data.readUInt16LE(0x36)
  const phnum = data.readUInt16LE(0x3A)
  const aligns = []
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize
    if (data.readUInt32LE(off) === 1) aligns.push(Number(data.readBigUInt64LE(off + 0x30)))
  }
  const shoff = Number(data.readBigUInt64LE(0x28))
  const shentsize = data.readUInt16LE(0x3A)
  const shnum = data.readUInt16LE(0x3C)
  const sections = []
  for (let i = 0; i < shnum; i++) {
    const off = shoff + i * shentsize
    sections.push({ type: data.readUInt32LE(off + 4), offset: Number(data.readBigUInt64LE(off + 0x18)), size: Number(data.readBigUInt64LE(off + 0x20)), link: data.readUInt32LE(off + 0x28) })
  }
  const dynamic = sections.find((s) => s.type === 6)
  const runpaths = []
  if (dynamic) {
    const strtab = sections[dynamic.link]
    for (let off = dynamic.offset; off < dynamic.offset + dynamic.size; off += 16) {
      const tag = data.readBigInt64LE(off)
      if (tag === 0n) break
      if (tag === 15n || tag === 29n) {
        const value = Number(data.readBigUInt64LE(off + 8))
        const start = strtab.offset + value
        const end = data.indexOf(0, start)
        runpaths.push(data.subarray(start, end).toString())
      }
    }
  }
  return { aligns, runpaths }
}

try {
  // 程序（要做符号链接的那个）和它依赖的库。
  const programs = { patch: 'libpatch.so', make: 'libmake.so', tree: 'libtreebin.so', zip: 'libzipbin.so', xz: 'libxzbin.so', jq: 'libjqbin.so' }
  const libraries = ['libjq.so', 'libonig.so', 'libbz2.so', 'liblzma.so', 'libandroid-support.so']
  let passed = 0
  for (const [name, file] of [...Object.entries(programs), ...libraries.map((l) => [l, l])]) {
    const full = path.join(jni, file)
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 tools/fetch-build-tools.py）`)
    const data = fs.readFileSync(full)
    const { aligns, runpaths } = elfInfo(data)
    assert.ok(aligns.length > 0, `${file} 没有加载段`)
    assert.ok(Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐是 ${Math.min(...aligns).toString(16)}，16KB 页的手机上装不上`)
    // 程序的 RUNPATH 必须是 $ORIGIN；纯库没有 RUNPATH 也算对（它们是被程序按 $ORIGIN 找到的）。
    if (file === programs[name]) {
      assert.deepEqual(runpaths, ['$ORIGIN'], `${file} 的 RUNPATH 不是 $ORIGIN，裸链接起不来（打包脚本的 patch_runpath 没生效）`)
    }
    passed++
  }
  // 安装时建链接：名字必须和 programs 对上。
  for (const [name, file] of Object.entries(programs)) {
    assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"${file}"`), `EngineInstaller.kt 里没有 ${name} → ${file} 的链接`)
    passed++
  }
  console.log(`ok：${passed} 组检查全部通过（${Object.keys(programs).length} 个命令行工具打进了包，RUNPATH 是 $ORIGIN，对齐 16KB，安装时会建链接）`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
