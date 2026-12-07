#!/usr/bin/env node
// 在开发机上测我们自己写的两个原生小程序：cc / gcc 垫片和 ar（源码在 tools/native/）。
//
//   node tools/test-native-tools.cjs
//
// 这两个是纯 C、只用 libc 的程序，电脑上编得起来（clang）。护栏（guard.c）和启动器依赖安卓的动态加载器，
// 这两个只能在手机上验（见 docs/1.5.8-方案与实测.md）。
//
//   cc：用一个假的 tcc（一个 shell 脚本，把自己收到的参数原样记下来）看垫片翻出来的参数对不对；
//   ar：喂给它手工拼出来的目标文件（ELF，带符号表），检查写出来的归档——tcc 读库只认库开头那张符号索引，
//       而且读的时候会把数字那一栏的最后一个字符当填充清掉，所以数字必须靠左写（2026-12-08 真机上查明）。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const source = path.join(root, 'tools', 'native')
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-native-tools-')))
let passed = 0
function test(name, body) {
  body()
  passed++
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  return result
}

try {
  const compiler = process.env.CC || 'clang'
  const built = run(compiler, ['-O1', '-Wall', '-Werror', '-o', path.join(work, 'cc'), path.join(source, 'cc.c')])
  assert.equal(built.status, 0, `cc.c 在电脑上编不过：${built.stderr}`)
  assert.equal(run(compiler, ['-O1', '-Wall', '-Werror', '-o', path.join(work, 'ar'), path.join(source, 'ar.c')]).status, 0, 'ar.c 在电脑上编不过')
  // ar 按自己被叫的名字办事：ranlib 是同一个程序。
  fs.symlinkSync(path.join(work, 'ar'), path.join(work, 'ranlib'))

  // ── cc / gcc / tcc 垫片 ───────────────────────────────────────────────
  // 假的环境：ZCODE_NATIVE_DIR 里放一个假的 tcc（脚本，把参数逐个记进一个文件），ZCODE_BUILD_TOOLS_DIR 里放两个空目录。
  const nativeDir = path.join(work, 'native')
  const toolsDir = path.join(work, 'tools')
  const capture = path.join(work, 'tcc-args.txt')
  for (const dir of [nativeDir, path.join(toolsDir, 'c', 'tcc'), path.join(toolsDir, 'c', 'sysroot', 'include', 'aarch64-linux-android'), path.join(work, 'bin')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(nativeDir, 'libtccbin.so'), '#!/bin/sh\n: > "$ZC_CAPTURE"\nfor argument in "$0" "$@"; do printf "%s\\0" "$argument" >> "$ZC_CAPTURE"; done\n', { mode: 0o755 })
  for (const name of ['cc', 'gcc', 'tcc']) fs.symlinkSync(path.join(work, 'cc'), path.join(work, 'bin', name))
  const fakeTcc = path.join(nativeDir, 'libtccbin.so')
  const tccDir = path.join(toolsDir, 'c', 'tcc')
  const include = path.join(toolsDir, 'c', 'sysroot', 'include')
  const arch = path.join(include, 'aarch64-linux-android')
  const env = { PATH: process.env.PATH, ZCODE_BUILD_TOOLS_DIR: toolsDir, ZCODE_NATIVE_DIR: nativeDir, ZC_CAPTURE: capture, ZCODE_CC_QUIET: '1' }
  const prefix = [fakeTcc, '-B', tccDir, '-I', include, '-I', arch, '-w']
  const cc = (name, args, extra = {}) => {
    fs.writeFileSync(capture, '')
    const result = run(path.join(work, 'bin', name), args, { env: { ...env, ...extra }, cwd: work })
    const forwarded = fs.readFileSync(capture, 'utf8').split('\0').filter(part => part !== '')
    return { ...result, forwarded }
  }

  test('只编目标文件：gcc 的参数里 tcc 不认的都丢掉，补上它自己的目录和系统头', () => {
    const { status, forwarded } = cc('cc', ['-c', '-o', 'demo.o', 'demo.c', '-O2', '-Wall', '-fPIC', '-MMD', '-MP', '-g'])
    assert.equal(status, 0)
    // -fPIC 留着（tcc 认）；-O、-g、-W、依赖文件的生成丢掉。
    assert.deepEqual(forwarded, [...prefix, '-c', '-o', 'demo.o', '-fPIC', 'demo.c'])
  })

  test('链接：一律产出共享库，对系统的 libc / libm，不找 tcc 的启动文件', () => {
    const { status, forwarded } = cc('cc', ['-o', 'app', 'a.o', 'b.o', '-L.', '-lfoo', '-lm', '-lpthread', '-Wl,-soname,libx.so'])
    assert.equal(status, 0)
    assert.deepEqual(forwarded, [...prefix, '-nostdlib', '-shared', '-o', 'app', 'a.o', 'b.o', '-L.', '-lfoo', '-lc', '-lm'])
  })

  test('宏、头文件目录原样带过去；-shared 和 -fPIC 不影响结果', () => {
    const { forwarded } = cc('gcc', ['-shared', '-fPIC', '-o', 'libx.so', '-I', 'include', '-Isrc', '-DNDEBUG', '-DNAME=value', '-UOLD', 'x.c', '-std=c99'])
    assert.deepEqual(forwarded, [...prefix, '-nostdlib', '-shared', '-o', 'libx.so', '-fPIC', '-I', 'include', '-Isrc', '-DNDEBUG', '-DNAME=value', '-UOLD', 'x.c', '-lc'])
  })

  test('分两半写的 -l 和 -L：库名和目录都带上', () => {
    const { forwarded } = cc('cc', ['-o', 'app', 'x.o', '-L', 'libs', '-l', 'm', '-l', 'foo'])
    assert.deepEqual(forwarded, [...prefix, '-nostdlib', '-shared', '-o', 'app', 'x.o', '-L', 'libs', '-l', 'foo', '-lc', '-lm'])
  })

  test('没说输出叫什么：a.out（gcc 的规矩），并且告诉用户怎么运行', () => {
    const { status, forwarded, stderr } = cc('cc', ['x.o'], { ZCODE_CC_QUIET: '' })
    assert.equal(status, 0)
    assert.deepEqual(forwarded, [...prefix, '-nostdlib', '-shared', '-o', 'a.out', 'x.o', '-lc'])
    assert.match(stderr, /zc-run a\.out/)
  })

  test('只预处理：不加链接的那一套', () => {
    const { forwarded } = cc('cc', ['-E', 'x.c'])
    assert.deepEqual(forwarded, [...prefix, '-E', 'x.c'])
  })

  test('C++ 和汇编文件：说清楚不支持', () => {
    const cplusplus = cc('cc', ['-c', 'x.cpp'])
    assert.equal(cplusplus.status, 1)
    assert.match(cplusplus.stderr, /不支持 C\+\+/)
    assert.deepEqual(cplusplus.forwarded, [])
    const assembly = cc('cc', ['-c', 'x.S'])
    assert.equal(assembly.status, 1)
    assert.match(assembly.stderr, /不支持汇编/)
    const library = cc('cc', ['x.o', '-lstdc++'])
    assert.equal(library.status, 1)
    assert.match(library.stderr, /不支持 C\+\+/)
    // 大写的 .C 是 C++，小写的 .c 是 C。
    assert.equal(cc('cc', ['-c', 'x.C']).status, 1)
    assert.equal(cc('cc', ['-c', 'x.c']).status, 0)
  })

  test('--version 和 -dumpmachine', () => {
    const version = cc('cc', ['--version'])
    assert.equal(version.status, 0)
    assert.match(version.stdout, /TinyCC/)
    assert.deepEqual(cc('cc', ['-dumpmachine']).stdout.trim(), 'aarch64-unknown-linux-android')
  })

  test('直接叫 tcc：原样转过去', () => {
    const { forwarded } = cc('tcc', ['-v', '-c', 'x.c'])
    // 直接叫 tcc 时不压警告（那是给 cc 的用户看的，tcc 的用户自己说了算）。
    assert.deepEqual(forwarded, [fakeTcc, '-B', tccDir, '-I', include, '-I', arch, '-v', '-c', 'x.c'])
  })

  test('不在工具环境里：说清楚，退出码 127', () => {
    const result = run(path.join(work, 'bin', 'cc'), ['-c', 'x.c'], { encoding: 'utf8', env: { PATH: process.env.PATH }, cwd: work })
    assert.equal(result.status, 127)
    assert.match(result.stderr, /工具环境/)
  })

  // ── ar ───────────────────────────────────────────────────────────────
  /** 手工拼一个最小的目标文件（ELF64，一个小端，REL）：一段 .text、一张符号表、一张字符串表；导出的符号是 [names]。 */
  function objectFile(...names) {
    const strings = Buffer.from([0, ...Buffer.from(names.join('\0') + '\0', 'latin1'), 0])
    const symbols = Buffer.alloc(24 * (names.length + 1))
    let nameAt = 1 // 字符串表：\0名字\0名字\0
    names.forEach((name, index) => {
      const at = (index + 1) * 24
      symbols.writeUInt32LE(nameAt, at)
      symbols.writeUInt8(0x12, at + 4) // 全局的函数
      symbols.writeUInt16LE(1, at + 6) // 定义在第 1 节
      nameAt += Buffer.byteLength(name) + 1
    })
    const text = Buffer.from([0, 0, 0, 0])
    const header = Buffer.alloc(64, 0)
    header.write('\x7fELF', 0, 'latin1')
    header[4] = 2; header[5] = 1; header[6] = 1
    header.writeUInt16LE(1, 16) // ET_REL
    header.writeUInt16LE(183, 18) // AArch64
    const tableOffset = 64 + text.length
    const stringsOffset = tableOffset + symbols.length
    const sectionOffset = stringsOffset + strings.length
    header.writeBigUInt64LE(BigInt(sectionOffset), 40)
    header.writeUInt16LE(64, 52)
    header.writeUInt16LE(64, 58)
    header.writeUInt16LE(4, 60)
    const sections = Buffer.alloc(64 * 4)
    const section = (index, type, offset, size, link = 0) => {
      const at = index * 64
      sections.writeUInt32LE(type, at + 4)
      sections.writeBigUInt64LE(BigInt(offset), at + 24)
      sections.writeBigUInt64LE(BigInt(size), at + 32)
      sections.writeUInt32LE(link, at + 40)
    }
    section(1, 1, 64, text.length) // .text
    section(2, 2, tableOffset, symbols.length, 3) // .symtab，字符串表是第 3 节
    section(3, 3, stringsOffset, strings.length) // .strtab
    return Buffer.concat([header, text, symbols, strings, sections])
  }

  /** 照 tcc 读归档的规矩读一遍：魔数、每个头的结尾、数字靠左（最后一格是空格）、「/」索引里的位置指得对。 */
  function readArchive(file) {
    const data = fs.readFileSync(file)
    assert.equal(data.subarray(0, 8).toString('latin1'), '!<arch>\n', '归档要以 !<arch>\\n 开头')
    const members = []
    let index = null
    let longNames = null
    let offset = 8
    while (offset < data.length) {
      const header = data.subarray(offset, offset + 60)
      assert.equal(header.length, 60, '成员头要正好 60 字节')
      assert.equal(header.subarray(58).toString('latin1'), '`\n', '成员头的结尾要是 `\\n')
      const size = Number(header.subarray(48, 58).toString('latin1'))
      const rawName = header.subarray(0, 16).toString('latin1').trimEnd()
      const body = data.subarray(offset + 60, offset + 60 + size)
      if (rawName === '/') index = { symbols: [], offsets: [], body }
      else if (rawName === '//') longNames = body.toString('latin1')
      else {
        const name = rawName.startsWith('/') ? longNames.slice(Number(rawName.slice(1))).split('/\n')[0] : rawName.replace(/\/$/, '')
        members.push({ name, body, headerOffset: offset, header })
      }
      offset += 60 + size + (size % 2)
    }
    assert.equal(offset, data.length, '成员之间要补齐到偶数')
    if (index) {
      const count = index.body.readUInt32BE(0)
      let cursor = 4 + count * 4
      for (let i = 0; i < count; i++) {
        index.offsets.push(index.body.readUInt32BE(4 + i * 4))
        const end = index.body.indexOf(0, cursor)
        index.symbols.push(index.body.subarray(cursor, end).toString('latin1'))
        cursor = end + 1
      }
    }
    return { members, index }
  }

  const archive = path.join(work, 'libmath.a')
  const math = objectFile('root_mean_square')
  fs.writeFileSync(path.join(work, 'math.o'), math)

  test('ar rcs：打出一个 tcc 认的库（带符号索引）', () => {
    const result = run(path.join(work, 'ar'), ['rcs', archive, 'math.o'], { cwd: work })
    assert.equal(result.status, 0, result.stderr)
    const { members, index } = readArchive(archive)
    assert.equal(members.length, 1)
    assert.equal(members[0].name, 'math.o')
    assert.deepEqual([...members[0].body], [...math])
    assert.deepEqual(index.symbols, ['root_mean_square'])
    assert.deepEqual(index.offsets, [members[0].headerOffset])
    // 数字靠左写：最后一格是空格（tcc 读的时候会把它清掉，清掉不能改变数值）。
    for (const [from, to] of [[16, 28], [28, 34], [34, 40], [40, 48], [48, 58]]) {
      const field = members[0].header.subarray(from, to).toString('latin1')
      assert.ok(/^[0-9]+ *$/.test(field), `成员头里的一栏要「数字在前、空格在后」：${JSON.stringify(field)}`)
      assert.equal(field[field.length - 1], ' ', `成员头里的一栏最后一格要是空格：${JSON.stringify(field)}`)
    }
    assert.equal(Number(members[0].header.subarray(48, 57).toString('latin1')), math.length, '把最后一格清掉之后大小仍然要对')
  })

  test('ar t 列出成员；ar x 取出来的和放进去的一模一样', () => {
    assert.equal(run(path.join(work, 'ar'), ['t', archive]).stdout.trim(), 'math.o')
    const out = path.join(work, 'out')
    fs.mkdirSync(out)
    assert.equal(run(path.join(work, 'ar'), ['x', archive], { cwd: out }).status, 0)
    assert.deepEqual([...fs.readFileSync(path.join(out, 'math.o'))], [...math])
  })

  test('长文件名：用长名表，读出来还是原名；符号索引跟着更新', () => {
    const helper = objectFile('helper')
    fs.writeFileSync(path.join(work, 'a_very_long_object_name.o'), helper)
    assert.equal(run(path.join(work, 'ar'), ['rs', archive, 'a_very_long_object_name.o'], { cwd: work }).status, 0)
    const { members, index } = readArchive(archive)
    assert.deepEqual(members.map(member => member.name), ['math.o', 'a_very_long_object_name.o'])
    const symbols = [...index.symbols].sort()
    assert.deepEqual(symbols, ['helper', 'root_mean_square'])
    // 名字没排序之前先找位置：排序会打乱名字和位置的对应。
    assert.equal(index.offsets[index.symbols.indexOf('helper')], members[1].headerOffset)
    assert.equal(index.offsets[index.symbols.indexOf('root_mean_square')], members[0].headerOffset)
    assert.equal(run(path.join(work, 'ar'), ['t', archive]).stdout.split('\n').filter(Boolean).sort().join(','), 'a_very_long_object_name.o,math.o')
  })

  test('ar r 换掉同名成员；ar d 删成员；索引始终对得上', () => {
    const changed = objectFile('root_mean_square', 'extra')
    fs.writeFileSync(path.join(work, 'math.o'), changed)
    assert.equal(run(path.join(work, 'ar'), ['r', archive, 'math.o'], { cwd: work }).status, 0)
    let { members, index } = readArchive(archive)
    assert.equal(members.length, 2)
    assert.deepEqual([...members[0].body], [...changed])
    assert.deepEqual(index.symbols.sort(), ['extra', 'helper', 'root_mean_square'])
    assert.equal(run(path.join(work, 'ar'), ['d', archive, 'a_very_long_object_name.o']).status, 0)
    ;({ members, index } = readArchive(archive))
    assert.deepEqual(members.map(member => member.name), ['math.o'])
    assert.deepEqual(index.symbols.sort(), ['extra', 'root_mean_square'])
  })

  test('ranlib：库不存在就建一个空的', () => {
    const empty = path.join(work, 'empty.a')
    assert.equal(run(path.join(work, 'ranlib'), [empty]).status, 0)
    assert.equal(fs.readFileSync(empty).length, 8)
    assert.equal(fs.readFileSync(empty).toString('latin1'), '!<arch>\n')
  })

  test('成员不是目标文件：照样进库，只是索引里没有它的符号', () => {
    fs.writeFileSync(path.join(work, 'notes.txt'), 'not an object')
    const mixed = path.join(work, 'mixed.a')
    assert.equal(run(path.join(work, 'ar'), ['rcs', mixed, 'notes.txt'], { cwd: work }).status, 0)
    const { members, index } = readArchive(mixed)
    assert.equal(members.length, 1)
    assert.equal(members[0].name, 'notes.txt')
    assert.equal(index, null)
  })

  console.log(`ok：${passed} 组检查全部通过（cc 垫片的参数翻译、ar 写出来的归档 tcc 认得）`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
