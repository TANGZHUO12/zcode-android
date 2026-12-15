#!/usr/bin/env node
// glibc 版的护栏和垫片在设备上的验证（1.6.8）。设备上跑的是 arm64 的 glibc 程序，开发机上跑不了，所以这一份必须连设备。
//
//   ANDROID_SERIAL=<设备的序列号> node tools/test-glibc-guard-on-device.cjs
//
// 1.6.8 把 glibc 版护栏和垫片「拿真正的函数」的办法从 dlsym 换成了自己查符号表（tools/native/next-symbol.h）。
// 这一份钉住两件事，都是 1.6.8 之前会出事的：
//   1. 不许卡死：一个「初始化时不可重入」的分配器（第一次调用时拿着锁，初始化途中去 open / read / fstat / close——
//      官方 rustc 链接的 jemalloc 就是这样）经加载器带着护栏和垫片跑，必须正常跑完。旧的护栏（1.6.7 发布包里的那份）
//      在这条上会自锁卡死：dlsym 内部要 calloc，重入还没初始化完的分配器。
//   2. 不许依赖 libdl：不链 libdl 的程序（Rust 编出来的就是）带着护栏和垫片跑，必须正常跑完；旧护栏或旧垫片会报
//      「undefined symbol: dlsym」。
// 两个探针：链了 libdl 的那个查第 1 条，不链 libdl 的那个查第 2 条。旧库从 dist/tuya-zcode-v1.6.7.apk 里取
// （lib/arm64-v8a/libzcguard31.so、libzcshim.so），取不到就只验新库，输出里会说没做对照。
//
// 做的事：用 NDK 的 clang + Debian 11 的 glibc 头文件和 crt 对象编两个小探针，连同 android/prebuilts 里的
// libzcguard31.so / libzcshim.so / libld231.so、engine/glibc 的运行库、一份真的规则文件（engine/guard-rules.cjs 生成）
// 一起推到设备的 /data/local/tmp 下自己的目录里，经加载器跑（和启动器同一个做法：LD_PRELOAD 护栏 + 垫片、
// --library-path 指到 glibc 目录），测完把设备上的目录删掉。只碰自己建的那个目录，不碰 App；真机和模拟器都能跑。
//
// 要 NDK、glibc 的头文件（python3 -I tools/fetch-glibc.py --dev）和一份链接环境（crt 对象、libgcc、一行的 libc.so
// 链接脚本）：仓库里随 Rust 工具带的那份在 engine/cli/rust-support/sysroot/lib；没有就用 ZCODE_GLIBC_SYSROOT 指。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const serial = process.env.ANDROID_SERIAL
if (!serial) {
  console.error('要先指定设备：ANDROID_SERIAL=<序列号> node tools/test-glibc-guard-on-device.cjs')
  process.exit(2)
}
const root = path.resolve(__dirname, '..')
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk')
const ndk = process.env.ZCODE_NDK || path.join(sdk, 'ndk/27.2.12479018')
const bin = path.join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin')
const clang = path.join(bin, 'clang')
const readelf = path.join(bin, 'llvm-readelf')
const adbPath = process.env.ZCODE_ADB || path.join(sdk, 'platform-tools/adb')
const glibcInc = process.env.ZCODE_GLIBC_INCLUDE || path.join(os.homedir(), '.zcode-android/deps-cache/debian11-glibc/include')
const sysroot = process.env.ZCODE_GLIBC_SYSROOT || path.join(root, 'engine/cli/rust-support/sysroot/lib')
const prebuilts = path.join(root, 'android/prebuilts/jniLibs/arm64-v8a')
const glibcDir = path.join(root, 'engine/glibc')
const oldApk = process.env.ZCODE_GUARD31_OLD_APK || path.join(root, 'dist/tuya-zcode-v1.6.7.apk')
const required = [
  clang, readelf, adbPath,
  path.join(glibcInc, 'stdio.h'),
  path.join(sysroot, 'Scrt1.o'), path.join(sysroot, 'crti.o'), path.join(sysroot, 'crtn.o'),
  path.join(sysroot, 'crtbeginS.o'), path.join(sysroot, 'crtendS.o'), path.join(sysroot, 'libc_nonshared.a'), path.join(sysroot, 'libc.so'),
  path.join(prebuilts, 'libzcguard31.so'), path.join(prebuilts, 'libzcshim.so'), path.join(prebuilts, 'libld231.so'),
  path.join(glibcDir, 'libc.so.6'), path.join(glibcDir, 'ld-2.31.so'),
]
const missing = required.filter(file => !fs.existsSync(file))
if (missing.length) {
  console.error(`缺少：\n${missing.map(file => `  ${file}`).join('\n')}\n（链接环境可以先用 ZCODE_GLIBC_SYSROOT 指一份；头文件用 python3 -I tools/fetch-glibc.py --dev 取）`)
  process.exit(2)
}

function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', ...options })
  if (result.error) throw new Error(`${args.join(' ')} 没能运行：${result.message}`)
  if (result.status !== 0) throw new Error(`${args.join(' ')} 退出码 ${result.status}\n${result.stdout}${result.stderr}`)
  return result.stdout
}
const adb = (...args) => run([adbPath, '-s', serial, ...args])
const deviceDir = `/data/local/tmp/zcglibc-test-${process.pid}`
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-glibc-guard-'))

// ── 探针 ────────────────────────────────────────────────────────────────────
// 分配器只有一块静态的 bump 区：第一次被调用时拿一把自旋锁，初始化途中去调被护栏钩住的函数（和 jemalloc 读
// /etc/malloc.conf 一样），初始化完了才放开。初始化途中如果又有人来分配（dlsym 内部的 calloc 就是这样进来的），
// 同一把锁上自锁，永远转下去——进程卡死、没有任何输出。main 里再正常读一个工作区里的文件，确认钩子之后照常工作。
const probeSource = `#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static volatile int init_lock;
static volatile int initialized;
static unsigned char arena[1 << 20];
static size_t arena_used;

static void *bump(size_t size) {
    size_t total = (size + 31) & ~(size_t)15;   /* 16 字节头（记大小）+ 对齐：可用 = total - 16，得 >= size。
                                               * 原来写的是 (size + 23)：size 模 16 落在 1–8 时会少给几字节，护栏读规则文件写过头，
                                               * 踩坏下一个块的头，规则文本最后一个 } 被改掉、收窄失败——文件大小随设备路径变，所以是偶发的。 */
    if (total < size || arena_used + total > sizeof arena) return NULL;
    unsigned char *block = arena + arena_used;
    arena_used += total;
    *(size_t *)(void *)block = size;
    return block + 16;
}

static void init_once(void) {
    while (__atomic_test_and_set(&init_lock, __ATOMIC_ACQUIRE)) { }
    if (!initialized) {
        int fd = open("/etc/malloc.conf", O_RDONLY);
        if (fd >= 0) {
            char buffer[64];
            struct stat info;
            ssize_t got = read(fd, buffer, sizeof buffer);
            int st = fstat(fd, &info);
            (void)got; (void)st;
            close(fd);
        }
        initialized = 1;
    }
    __atomic_clear(&init_lock, __ATOMIC_RELEASE);
}

void *malloc(size_t size) {
    if (!initialized) init_once();
    return bump(size);
}
void *calloc(size_t count, size_t size) {
    void *p = malloc(count * size);
    if (p) memset(p, 0, count * size);
    return p;
}
void *realloc(void *p, size_t size) {
    void *q = malloc(size);
    /* 不是我们分配的指针（libc 内部自己要的）不读它的头，免得读到别人的内存。 */
    if (p && q && (unsigned char *)p >= arena + 16 && (unsigned char *)p < arena + sizeof arena) {
        size_t old = *(size_t *)(void *)((unsigned char *)p - 16);
        memcpy(q, p, old < size ? old : size);
    }
    return q;
}
void free(void *p) { (void)p; }

int main(void) {
    const char *target = getenv("PROBE_FILE");
    int fd = target ? open(target, O_RDONLY) : -1;
    char buffer[64];
    ssize_t got = fd >= 0 ? read(fd, buffer, sizeof buffer - 1) : -1;
    if (fd >= 0) close(fd);
    if (got > 0) buffer[got] = 0; else buffer[0] = 0;
    printf("probe ok file=%s bytes=%zd\\n", target ? target : "-", got);
    fflush(stdout);
    return 0;
}
`

function buildProbe(name, extraLink) {
  const source = path.join(work, `${name}.c`)
  const output = path.join(work, name)
  fs.writeFileSync(source, probeSource)
  run([clang, '--target=aarch64-linux-gnu', '-fuse-ld=lld', '-O1', '-Wall',
    '-isystem', glibcInc, '-isystem', path.join(glibcInc, 'aarch64-linux-gnu'),
    '-nostdlib', '-nostartfiles',
    path.join(sysroot, 'Scrt1.o'), path.join(sysroot, 'crti.o'), path.join(sysroot, 'crtbeginS.o'),
    source,
    path.join(sysroot, 'crtendS.o'), path.join(sysroot, 'crtn.o'),
    '-L', sysroot, '-lc', '-lgcc_s', '-lm', '-lpthread', ...extraLink, '-Wl,--export-dynamic', '-o', output])
  return output
}
const needed = file => run([readelf, '-d', file]).split('\n').filter(line => line.includes('(NEEDED)')).map(line => line.match(/\[(.+)\]/)[1]).sort()

function extractFromApk(entry, output) {
  const result = spawnSync('unzip', ['-p', oldApk, entry], { maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0 || !result.stdout || result.stdout.length === 0) return ''
  fs.writeFileSync(output, result.stdout)
  return output
}

let passed = 0
function test(name, body) {
  body()
  passed++
}

let localApp = ''
try {
  // ── 1. 编探针 ────────────────────────────────────────────────────────────
  const probeDl = buildProbe('probe-dl', ['-Wl,--no-as-needed', '-ldl'])
  const probeNoDl = buildProbe('probe-nodl', [])
  test('两个探针按预期链 / 不链 libdl', () => {
    assert.ok(needed(probeDl).includes('libdl.so.2'), `链了 libdl 的探针没有 libdl.so.2：${needed(probeDl).join(' ')}`)
    assert.ok(!needed(probeNoDl).includes('libdl.so.2'), `不链 libdl 的探针却带了 libdl.so.2：${needed(probeNoDl).join(' ')}`)
    for (const [name, file] of [['probe-dl', probeDl], ['probe-nodl', probeNoDl]]) {
      assert.ok(needed(file).includes('libc.so.6'), `${name} 没有链 libc.so.6：${needed(file).join(' ')}`)
      assert.match(run([readelf, '-h', file]), /AArch64/)
      assert.match(run([readelf, '-l', file]), /ld-linux-aarch64\.so\.1/, `${name} 没有 PT_INTERP（护栏认不出它是 glibc 程序）`)
    }
  })

  // ── 2. 规则文件：和引擎用的是同一个生成函数，路径换成设备上的 ────────────────
  localApp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-glibc-app-')))
  for (const dir of ['files/home/.zcode/workspace/ws-probe', 'files/home/.zcode/projects', 'files/run', 'files/logs', 'files/cli', 'files/cli-home', 'files/engine/glibc', 'files/engine/cli-certs', 'cache/tmp']) {
    fs.mkdirSync(path.join(localApp, dir), { recursive: true })
  }
  const rulesFile = require(path.join(root, 'engine/guard-rules.cjs')).writeGuardRules({
    env: { ZCODE_P26_APP_DIR: localApp, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: path.join(localApp, 'files/home'), TMPDIR: path.join(localApp, 'cache/tmp') },
    engineDir: path.join(root, 'engine'),
  })
  assert.ok(rulesFile, '规则文件没有生成')
  const deviceApp = `${deviceDir}/app`
  const deviceEngine = `${deviceApp}/files/engine`
  const deviceRules = path.join(work, 'guard-rules.json')
  fs.writeFileSync(deviceRules, fs.readFileSync(rulesFile, 'utf8')
    .split(JSON.stringify(localApp).slice(1, -1)).join(deviceApp)
    .split(path.join(root, 'engine')).join(deviceEngine))
  assert.ok(JSON.parse(fs.readFileSync(deviceRules, 'utf8')).cliPolicy.tools.python, '规则文件里的 cliPolicy 没有 python 这一条（收窄方案会失败）')

  // ── 3. 推到设备上 ─────────────────────────────────────────────────────────
  const workspace = `${deviceApp}/files/home/.zcode/workspace/ws-probe`
  const glibc = `${deviceEngine}/glibc`
  const loader = `${deviceDir}/libld231.so`
  const newGuard = `${deviceDir}/libzcguard31.so`
  const newShim = `${deviceDir}/libzcshim.so`
  adb('shell', `mkdir -p ${workspace} ${deviceApp}/files/home/.zcode/projects ${deviceApp}/files/logs ${deviceApp}/files/run ${deviceApp}/files/cli ${deviceApp}/files/cli-home ${deviceEngine}/cli-certs ${deviceDir}/old`)
  adb('shell', `echo probe-file > ${workspace}/ok.txt`)
  adb('push', probeDl, probeNoDl, path.join(prebuilts, 'libzcguard31.so'), path.join(prebuilts, 'libzcshim.so'), path.join(prebuilts, 'libld231.so'), deviceRules, `${deviceDir}/`).trim().split('\n').pop()
  adb('push', glibcDir, `${deviceEngine}/`).trim().split('\n').pop()
  let oldGuard = '', oldShim = ''
  if (fs.existsSync(oldApk)) {
    // 旧库保持原来的文件名放进自己的目录：护栏按名字找同目录下的垫片，改了名它就找不到了。
    const oldLocal = path.join(work, 'old')
    fs.mkdirSync(oldLocal)
    const guard = extractFromApk('lib/arm64-v8a/libzcguard31.so', path.join(oldLocal, 'libzcguard31.so'))
    const shim = extractFromApk('lib/arm64-v8a/libzcshim.so', path.join(oldLocal, 'libzcshim.so'))
    if (guard && shim) {
      oldGuard = `${deviceDir}/old/libzcguard31.so`
      oldShim = `${deviceDir}/old/libzcshim.so`
      adb('push', oldLocal, `${deviceDir}/`).trim().split('\n').pop()
      const listed = adb('shell', `ls -l ${deviceDir}/old/`)
      assert.match(listed, /libzcguard31\.so/, `旧护栏没有推到设备上：\n${listed}`)
      assert.match(listed, /libzcshim\.so/, `旧垫片没有推到设备上：\n${listed}`)
    }
  }
  adb('shell', `chmod 755 ${deviceDir}/probe-dl ${deviceDir}/probe-nodl ${loader} ${newGuard} ${newShim}${oldGuard ? ` ${oldGuard} ${oldShim}` : ''}; chmod 644 ${deviceDir}/guard-rules.json`)

  // ── 4. 跑 ────────────────────────────────────────────────────────────────
  // 经加载器跑，环境和启动器给的同一套：LD_PRELOAD 护栏 + 垫片、--library-path 指到 glibc 目录；
  // ZCODE_CLI_TOOL / ZCODE_PROJECT_DIR 是护栏收窄权限要用的（glibc 版加载规则后一律按 cliPolicy 收窄）。
  const attempt = (probe, guard, shim, seconds = 20) => {
    const preload = guard ? `LD_PRELOAD=${guard}:${shim} ZCODE_GUARD_RULES=${deviceDir}/guard-rules.json ZCODE_CLI_TOOL=python ZCODE_PROJECT_DIR=${workspace}` : ''
    // 环境变量要交给加载器那个进程（它才是被 exec 的程序，LD_PRELOAD 由它处理）；不能写在 timeout 前面——那样是让
    // bionic 的 timeout 自己去预加载 glibc 的库，当场就报 CANNOT LINK EXECUTABLE。
    const command = `cd ${deviceDir} && timeout ${seconds} env LD_LIBRARY_PATH=${glibc} ${preload} PROBE_FILE=${workspace}/ok.txt ${loader} --library-path ${glibc} ${deviceDir}/${path.basename(probe)} 2>&1; echo "exit=$?"`
    const result = spawnSync(adbPath, ['-s', serial, 'shell', command], { encoding: 'utf8', timeout: (seconds + 40) * 1000 })
    if (result.error) throw new Error(`设备上的命令没跑起来：${result.message}`)
    const output = (result.stdout || '').replace(/\r/g, '')
    const match = output.match(/exit=(\d+)\s*$/)
    return { output, code: match ? Number(match[1]) : -1, ok: /probe ok file=\S+ bytes=[1-9]/.test(output) && !!match && Number(match[1]) === 0 }
  }
  const cases = [
    { name: '探针自己（不带护栏）', probe: probeDl, expect: 'ok', always: true },
    { name: '探针自己（不带护栏，不链 libdl）', probe: probeNoDl, expect: 'ok', always: true },
    { name: '链了 libdl 的探针 + 新护栏 + 新垫片', probe: probeDl, guard: newGuard, shim: newShim, expect: 'ok', always: true },
    { name: '不链 libdl 的探针 + 新护栏 + 新垫片', probe: probeNoDl, guard: newGuard, shim: newShim, expect: 'ok', always: true },
    { name: '链了 libdl 的探针 + 旧护栏 + 新垫片（dlsym 里的 calloc 重入分配器 → 自锁卡死）', probe: probeDl, guard: oldGuard, shim: newShim, expect: 'hang' },
    { name: '不链 libdl 的探针 + 新护栏 + 旧垫片（垫片还在用 dlsym）', probe: probeNoDl, guard: newGuard, shim: oldShim, expect: 'fail' },
    { name: '不链 libdl 的探针 + 旧护栏 + 新垫片（护栏还在用 dlsym）', probe: probeNoDl, guard: oldGuard, shim: newShim, expect: 'fail' },
  ]
  const rows = [], problems = []
  let checked = 0
  for (const item of cases) {
    if (!item.always && !oldGuard) { rows.push(`  对照不了  ${item.name}：没取到 1.6.7 的旧库（${oldApk}）`); continue }
    const { output, code, ok } = attempt(item.probe, item.guard, item.shim)
    const verdict = item.expect === 'ok' ? ok : item.expect === 'hang' ? code === 124 : code !== 0 && !ok
    const shown = `exit=${code}${code === 124 ? '（超时被杀）' : ''}`
    rows.push(`  ${verdict ? '符合预期' : '有问题'}  ${item.name}  ${shown}`)
    if (!verdict) problems.push(`── ${item.name}（预期 ${item.expect}）\n${output}`)
    checked++
  }
  console.log(rows.join('\n'))
  assert.deepEqual(problems, [], `有不符合预期的：\n${problems.join('\n')}`)

  // ── 5. 收窄那一层真的跑了 ────────────────────────────────────────────────
  test('glibc 版护栏加载规则后按 cliPolicy 收窄了（构造函数里那一段 realloc / strdup 也走过了探针的分配器）', () => {
    const log = adb('shell', `cat ${deviceApp}/files/logs/zcguard.log 2>/dev/null`)
    assert.match(log, /外置工具 python：权限已收窄（工作区 .*ws-probe/, `护栏日志里没有收窄的记录：\n${log.slice(-600)}`)
  })

  console.log(`${oldGuard ? '旧库对照做了（取自 dist/tuya-zcode-v1.6.7.apk）' : '没取到 1.6.7 的旧库，这一轮只验了新库、没有对照'}`)
  console.log(`ok：${checked} 个组合 + ${passed} 组检查全部通过（设备 ${adb('shell', 'getprop ro.product.model').trim()}）`)
} finally {
  // 设备上只建过一个自己的目录；删不掉也要说一声，不留探针在别人的手机上。
  try {
    adb('shell', `rm -rf ${deviceDir}; ls ${deviceDir} 2>/dev/null | wc -l`).trim() === '0' || console.error(`设备上的 ${deviceDir} 没有删干净，请手动看一眼`)
  } catch (error) {
    console.error(`清理 ${deviceDir} 失败：${error.message}`)
  }
  fs.rmSync(work, { recursive: true, force: true })
  if (localApp) fs.rmSync(localApp, { recursive: true, force: true })
}
