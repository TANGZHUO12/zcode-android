#!/usr/bin/env node
// 原生护栏本体在设备上的验证（1.6.4）：编译器开着检查时，「只带两个参数的 open / openat」会被换成加固版本，
// 而 libc 里的加固版本不经过护栏拦着的 open / openat。2026-12-10 实测过：只拦 open / openat / fopen 时，
// 经加固调用打开文件护栏毫无察觉（随包的 git 和 patch 都引用了它们）。这个测试钉住「现在拦得住」。
//
//   ANDROID_SERIAL=<设备的序列号> node tools/test-native-guard-on-device.cjs
//
// 做的事：用 NDK 开着检查编一个小探针，和 android/prebuilts 里的 libzcguard.so、一份真的规则文件
// （engine/guard-rules.cjs 生成，规则和引擎护栏用的是同一个判定函数）一起推到设备的 /data/local/tmp 下自己的目录里，
// 在 shell 身份下跑三种情况——不带护栏（基线）、带护栏只记录、带护栏真拦——逐项对照，测完把设备上的目录删掉。
// 只碰自己建的那个目录，不碰 App 和别的东西；所以真机和模拟器都能跑。改了 tools/native/guard.c 之后跑一遍。
//
// 要 NDK（和 tools/build-native.sh 同一个位置）。设备地址不写在这个文件里：每次用 ANDROID_SERIAL 给。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const serial = process.env.ANDROID_SERIAL
if (!serial) {
  console.error('要先指定设备：ANDROID_SERIAL=<序列号> node tools/test-native-guard-on-device.cjs')
  process.exit(2)
}
const root = path.resolve(__dirname, '..')
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk')
const ndk = process.env.ZCODE_NDK || path.join(sdk, 'ndk/27.2.12479018')
const compiler = path.join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang')
const readelf = path.join(path.dirname(compiler), 'llvm-readelf')
// adb 按 SDK 的位置找（这个脚本可能在没把 platform-tools 放进 PATH 的环境里跑）；也可以用 ZCODE_ADB 指定。
const adbPath = process.env.ZCODE_ADB || path.join(sdk, 'platform-tools/adb')
// ZCODE_GUARD_LIB 可以换成别的护栏库，用来对照（比如拿上一版的库跑一遍，确认这个测试会发现没补的缺口）。
const guardLib = process.env.ZCODE_GUARD_LIB || path.join(root, 'android/prebuilts/jniLibs/arm64-v8a/libzcguard.so')
for (const file of [compiler, readelf, guardLib, adbPath]) assert.ok(fs.existsSync(file), `找不到 ${file}`)

function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', ...options })
  if (result.error) throw new Error(`${args.join(' ')} 没能运行：${result.message}`)
  if (result.status !== 0) throw new Error(`${args.join(' ')} 退出码 ${result.status}\n${result.stdout}${result.stderr}`)
  return result.stdout
}
const adb = (...args) => run([adbPath, '-s', serial, ...args])
const deviceDir = `/data/local/tmp/zcguard-test-${process.pid}`

// ── 探针 ────────────────────────────────────────────────────────────────────
// 每一项打印「名字 结果」。带 noinline 的包装让编译器不知道缓冲区有多大，这样 readlink 不会被换成加固版本，用来做对照。
// 读链接那两项是直接调用加固版本本身：NDK 的编译器在几种常见写法下并没有把 readlink 换成加固版本（2026-12-10 试过
// 局部数组、指针、几种优化级别都没有），但随包的 git、patch 的二进制里引用了它（下面有检查），所以护栏必须有这个入口。
const probeSource = `#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
extern ssize_t __readlink_chk(const char *, char *, size_t, size_t);
extern ssize_t __readlinkat_chk(int, const char *, char *, size_t, size_t);
static void show(const char *name, int fd, int error) {
    printf("%s %d %s\\n", name, fd, fd < 0 ? strerror(error) : "ok");
    if (fd >= 0) close(fd);
}
static void report_link(const char *name, ssize_t n, int error) {
    printf("%s %zd %s\\n", name, n, n < 0 ? strerror(error) : "ok");
}
static __attribute__((noinline)) ssize_t plain_readlink(const char *p, char *b, size_t n) { return readlink(p, b, n); }
#define OPEN(name, ...) do { errno = 0; int fd = (__VA_ARGS__); int error = errno; show(name, fd, error); } while (0)
#define LINK(name, call) do { errno = 0; ssize_t n = (call); int error = errno; report_link(name, n, error); } while (0)
int main(void) {
    char buffer[256];
    OPEN("plain-open-allowed", open("app/files/home/ok.txt", O_RDONLY, 0));
    OPEN("fortified-open-allowed", open("app/files/home/ok.txt", O_RDONLY));
    OPEN("fortified-openat-allowed", openat(AT_FDCWD, "app/files/home/ok.txt", O_RDONLY));
    OPEN("plain-open-denied", open("outside/secret.txt", O_RDONLY, 0));
    OPEN("fortified-open-denied", open("outside/secret.txt", O_RDONLY));
    OPEN("fortified-openat-denied", openat(AT_FDCWD, "outside/secret.txt", O_RDONLY));
    LINK("fortified-readlink-allowed", __readlink_chk("app/files/home/link", buffer, sizeof buffer, sizeof buffer));
    LINK("fortified-readlink-denied", __readlink_chk("outside/link", buffer, sizeof buffer, sizeof buffer));
    LINK("fortified-readlinkat-denied", __readlinkat_chk(AT_FDCWD, "outside/link", buffer, sizeof buffer, sizeof buffer));
    LINK("plain-readlink-denied", plain_readlink("outside/link", buffer, sizeof buffer));
    return 0;
}
`

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-guard-device-'))
let passed = 0
function test(name, body) {
  body()
  passed++
}
function results(output) {
  const map = new Map()
  for (const line of output.split('\n')) {
    const match = /^([a-z-]+) (-?\d+) (.*)$/.exec(line.trim())
    if (match) map.set(match[1], { value: Number(match[2]), text: match[3] })
  }
  return map
}

try {
  const probe = path.join(work, 'probe')
  fs.writeFileSync(path.join(work, 'probe.c'), probeSource)
  run([compiler, '-O2', '-D_FORTIFY_SOURCE=2', '-fPIE', '-pie', path.join(work, 'probe.c'), '-o', probe])

  const undefinedSymbols = (file) => run([readelf, '--dyn-syms', '-W', file]).split('\n').filter((line) => line.includes(' UND ')).map((line) => line.trim().split(/\s+/).pop().split('@')[0])

  test('探针的打开确实被换成了加固版本（不然这个测试什么也没测）', () => {
    const symbols = new Set(undefinedSymbols(probe))
    for (const name of ['__open_2', '__openat_2', '__readlink_chk', '__readlinkat_chk']) assert.ok(symbols.has(name), `探针没有引用 ${name}`)
  })

  test('护栏库导出了这四个加固入口', () => {
    const exported = new Set(run([readelf, '--dyn-syms', '-W', guardLib]).split('\n').filter((line) => /\sGLOBAL\s+DEFAULT\s+\d+\s/.test(line)).map((line) => line.trim().split(/\s+/).pop().split('@')[0]))
    for (const name of ['__open_2', '__openat_2', '__readlink_chk', '__readlinkat_chk', 'open', 'openat', 'fopen', 'readlink', 'readlinkat']) {
      assert.ok(exported.has(name), `libzcguard.so 没有导出 ${name}`)
    }
  })

  test('随包的 git 和 patch 确实带着加固版本的调用（这不是在防一个不存在的问题）', () => {
    const libs = path.join(root, 'android/prebuilts/jniLibs/arm64-v8a')
    const git = new Set(undefinedSymbols(path.join(libs, 'libzcgit.so')))
    const patch = new Set(undefinedSymbols(path.join(libs, 'libpatch.so')))
    assert.ok(git.has('__open_2') && git.has('__readlink_chk'), `libzcgit.so 引用的加固入口变了：${[...git].filter((name) => name.startsWith('__')).join(' ')}`)
    assert.ok(patch.has('__open_2') && patch.has('__openat_2') && patch.has('__readlinkat_chk'), `libpatch.so 引用的加固入口变了：${[...patch].filter((name) => name.startsWith('__')).join(' ')}`)
  })

  // 规则文件：用真的生成器算出来（app 目录先指到电脑上的临时目录），再把目录换成设备上的那个。
  const localApp = path.join(work, 'app')
  const env = { ...process.env, ZCODE_P26_APP_DIR: localApp, HOME: path.join(localApp, 'files/home'), ZCODE_P26_FILE_SCOPE: 'downloads' }
  delete env.ZCODE_P26_FILE_GUARD_DRY
  const rulesFile = require(path.join(root, 'engine/guard-rules.cjs')).writeGuardRules({ env, engineDir: path.join(root, 'engine') })
  assert.ok(rulesFile, '规则文件没有生成')
  const deviceApp = `${deviceDir}/app`
  fs.writeFileSync(path.join(work, 'guard-rules.json'), fs.readFileSync(rulesFile, 'utf8').split(JSON.stringify(localApp).slice(1, -1)).join(deviceApp))

  adb('shell', `mkdir -p ${deviceApp}/files/home ${deviceApp}/files/logs ${deviceDir}/outside`)
  adb('shell', `echo allowed > ${deviceApp}/files/home/ok.txt; echo secret > ${deviceDir}/outside/secret.txt; ln -s ok.txt ${deviceApp}/files/home/link; ln -s secret.txt ${deviceDir}/outside/link`)
  adb('push', probe, guardLib, path.join(work, 'guard-rules.json'), `${deviceDir}/`).trim().split('\n').pop()
  adb('shell', `chmod 755 ${deviceDir}/probe ${deviceDir}/libzcguard.so; chmod 644 ${deviceDir}/guard-rules.json`)

  const execute = (extra) => adb('shell', `cd ${deviceDir} && ${extra} ./probe 2>&1`)
  const preload = `LD_PRELOAD=${deviceDir}/libzcguard.so ZCODE_GUARD_RULES=${deviceDir}/guard-rules.json`

  test('不带护栏：探针每一项都能读到（基线）', () => {
    const base = results(execute(''))
    assert.equal(base.size, 10, '探针应当打印 10 行结果')
    for (const [name, result] of base) assert.ok(result.value >= 0, `${name} 不带护栏也失败了：${result.text}`)
  })

  // 先跑「只记录」再跑「真拦」：两种模式写的是同一份日志，这样只记录那一次的日志里不会有真拦的记录。
  test('只记录：不拦，但范围外的每一次都记进了日志', () => {
    const observed = results(execute(`${preload} ZCODE_GUARD_MODE=observe`))
    for (const [name, result] of observed) assert.ok(result.value >= 0, `只记录模式下 ${name} 不该被拦：${result.text}`)
    const log = adb('shell', `cat ${deviceApp}/files/logs/zcguard.log`)
    // 读文件记成 read；读符号链接带着「当它不存在也行」的标志，记成 probe。
    assert.ok(log.includes(`WOULD-DENY read ${deviceDir}/outside/secret.txt`), `日志里没有「读范围外文件」的记录：\n${log}`)
    assert.ok(log.includes(`WOULD-DENY probe ${deviceDir}/outside/link`), `日志里没有「读范围外链接」的记录：\n${log}`)
    assert.ok(!/(^|\n)DENY /.test(log), '只记录模式下不该有真的拦截')
  })

  test('真拦：加固版本的打开和读链接，范围外的被拒、范围内的照常', () => {
    const guarded = results(execute(`${preload} ZCODE_GUARD_MODE=enforce`))
    for (const name of ['plain-open-allowed', 'fortified-open-allowed', 'fortified-openat-allowed', 'fortified-readlink-allowed']) {
      assert.ok(guarded.get(name) && guarded.get(name).value >= 0, `${name} 被误伤了：${JSON.stringify(guarded.get(name))}`)
    }
    for (const name of ['plain-open-denied', 'fortified-open-denied', 'fortified-openat-denied', 'fortified-readlink-denied', 'fortified-readlinkat-denied', 'plain-readlink-denied']) {
      assert.ok(guarded.get(name) && guarded.get(name).value < 0, `${name} 没有被拦下：${JSON.stringify(guarded.get(name))}`)
    }
    // 范围外的读取一律回答「不存在」（在不在都是同一个回答，探不出范围外有没有某个文件）。
    for (const name of ['plain-open-denied', 'fortified-open-denied', 'fortified-openat-denied']) {
      assert.equal(guarded.get(name).text, 'No such file or directory', name)
    }
  })

  console.log(`ok：${passed} 组检查全部通过（设备 ${adb('shell', 'getprop ro.product.model').trim()}）`)
} finally {
  // 设备上只建过一个自己的目录；删不掉也要说一声，不留探针在别人的手机上。
  try {
    adb('shell', `rm -rf ${deviceDir}; ls ${deviceDir} 2>/dev/null | wc -l`).trim() === '0' || console.error(`设备上的 ${deviceDir} 没有删干净，请手动看一眼`)
  } catch (error) {
    console.error(`清理 ${deviceDir} 失败：${error.message}`)
  }
  fs.rmSync(work, { recursive: true, force: true })
}
