#!/usr/bin/env node
// 检查打进包里的命令行工具：在不在、能不能裸链接（RUNPATH 是不是 $ORIGIN）、
// 16KB 页的手机上能不能装（加载段对齐）、安装时会不会建链接。
//   1.5.4 加的：patch、make、tree、zip、xz、jq
//   1.5.8 加的：bash（换成 Termux 的动态版）、tcc（C 编译器）、cc / gcc 垫片、ar / ranlib、启动器 zc-run
//   1.5.9 加的：Go 工具链（tools/fetch-go-toolchain.py）——PATH 上的 go、gofmt，和摆在 GOROOT 里的 compile / link / asm / vet
//   1.6.1 加的：7zz（7-Zip，压缩解压 7z / zip，也能解 rar / zstd 等）
//   1.6.2 加的：git（tools/build-git.py 从源码编的最小版，只依赖系统自带的库）
//   1.6.6 加的：CLI 环境的四个件——glibc 的加载器 libld231.so（tools/fetch-glibc.py）、CLI 的启动器 libzccli.so、
//                 glibc 版的护栏 libzcguard31.so 和垫片 libzcshim.so（tools/build-native.sh）
//   1.7.x 加的：多套更新的 glibc 的加载器 libld<编号>.so（tools/fetch-glibc-sets.py），检查项和 libld231.so 一样
// 另外查几件只对这些工具成立的事：make 的默认 shell 已经改成系统的（写死的 Termux 路径在这台手机上不存在）、
// bash 是动态链接的（静态版它自己做的重定向护栏接不到）、护栏和启动器把门口的包装导出了（编出来的程序要绑到它们上）、
// 7zz 的 libc++ 依赖名已经改成 libzcxx.so（和 App 自带的那份重名但 ABI 不同）。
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
// 多套 glibc 的编号表（和 tools/native/cli-policy.h 同一组）：每个加载器都要在包里、对齐、无 RUNPATH。
const { GLIBC_SET_IDS } = require(path.join(root, 'engine', 'guard-rules.cjs'))
const glibcLoaders = GLIBC_SET_IDS.map((id) => `libld${id}.so`)
const installer = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'engine', 'EngineInstaller.kt'), 'utf8')
// GCC（1.6.0）：链接表在 GccToolchain.kt，由 EngineInstaller 调用（老包没有 libzcgcc.so 时它直接返回）。
const gccToolchain = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'engine', 'GccToolchain.kt'), 'utf8')

/** 一个 ELF64 的 (动态段里的 RUNPATH/RPATH, 加载段对齐, DT_NEEDED)。 */
function elfInfo(data) {
  assert.equal(data.readUInt8(4), 2, '不是 64 位 ELF')
  const phoff = Number(data.readBigUInt64LE(0x20))
  const phentsize = data.readUInt16LE(0x36)
  const phnum = data.readUInt16LE(0x38) // e_phnum（0x3A 是 e_shentsize，值恰好是 64；2026-12-08 之前读的是那里，等于每次都多读几十个不存在的程序头）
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
  const needed = []
  if (dynamic) {
    const strtab = sections[dynamic.link]
    for (let off = dynamic.offset; off < dynamic.offset + dynamic.size; off += 16) {
      const tag = data.readBigInt64LE(off)
      if (tag === 0n) break
      if (tag === 1n || tag === 15n || tag === 29n) {
        const value = Number(data.readBigUInt64LE(off + 8))
        const start = strtab.offset + value
        const end = data.indexOf(0, start)
        const text = data.subarray(start, end).toString()
        if (tag === 1n) needed.push(text)
        else runpaths.push(text)
      }
    }
  }
  return { aligns, runpaths, needed }
}

try {
  // 程序（要做符号链接的那个）和它依赖的库。
  const programs = {
    patch: 'libpatch.so', make: 'libmake.so', tree: 'libtreebin.so', zip: 'libzipbin.so', xz: 'libxzbin.so', jq: 'libjqbin.so',
    // 1.7.6：内置 yq（tools/build-yq.py 从官方源码按 Android/arm64 重建的受限程序）。
    yq: 'libyq.so',
    '7zz': 'lib7zz.so',
    bash: 'libbash.so', tcc: 'libtccbin.so',
    cc: 'libzccc.so', gcc: 'libzccc.so', ar: 'libzcar.so', ranlib: 'libzcar.so', 'zc-run': 'libzcrun.so',
    // Go 的两个入口（1.5.9）。它们是为安卓编并链接了系统库的 PIE，只依赖系统自带的库，不需要 RUNPATH。
    go: 'libzcgo.so', gofmt: 'libzcgofmt.so',
    // git（1.6.2，tools/build-git.py）：同上，只依赖系统自带的库，不需要 RUNPATH。
    git: 'libzcgit.so',
  }
  // Go 的另外四个工具不放在 PATH 上（Go 有个工具就叫 link，会遮住系统的 link），由 GoToolchain.kt 用符号链接摆进 GOROOT。
  const goTools = { compile: 'libzcgo_compile.so', link: 'libzcgo_link.so', asm: 'libzcgo_asm.so', vet: 'libzcgo_vet.so' }
  // GCC 16.2.0（1.6.0）：12 个程序和 2 个运行库。程序的 RUNPATH 应该没有（只依赖系统库）；
  // libestdc++.so / libegcc.so 是被 zc-run 加载的库，RUNPATH 不做要求。
  const gccPrograms = {
    gcc: 'libzcgcc.so', 'g++': 'libzcgpp.so', cc1: 'libzccc1.so', cc1plus: 'libzccc1plus.so', collect2: 'libzccollect2.so',
    as: 'libzcas.so', ld: 'libzcld.so', nm: 'libzcnm.so', strip: 'libzcstrip.so', objcopy: 'libzcobjcopy.so',
    'gcc-ar': 'libzcgccar.so', 'gcc-ranlib': 'libzcgccranlib.so',
  }
  const gccLibraries = ['libestdc++.so', 'libegcc.so']
  const libraries = ['libjq.so', 'libonig.so', 'libbz2.so', 'liblzma.so', 'libandroid-support.so', 'libreadline.so', 'libncursesw.so', 'libiconv.so', 'libtcc.so', 'libzcguard.so']
  // 我们自己编的这几个只依赖系统自带的库，不需要 RUNPATH（有也只认 $ORIGIN）。
  const noRunpathNeeded = new Set(['libzccc.so', 'libzcar.so', 'libzcrun.so', 'libzcguard.so', 'libzcgo.so', 'libzcgofmt.so', 'libzcgit.so', 'libyq.so', ...Object.values(goTools), ...Object.values(gccPrograms), ...gccLibraries])
  let passed = 0
  for (const [name, file] of [...Object.entries(programs), ...libraries.map((l) => [l, l])]) {
    const full = path.join(jni, file)
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 tools/fetch-build-tools.py）`)
    const data = fs.readFileSync(full)
    const { aligns, runpaths } = elfInfo(data)
    assert.ok(aligns.length > 0, `${file} 没有加载段`)
    assert.ok(Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐是 ${Math.min(...aligns).toString(16)}，16KB 页的手机上装不上`)
    // 程序的 RUNPATH 必须是 $ORIGIN；纯库没有 RUNPATH 也算对（它们是被程序按 $ORIGIN 找到的）。
    if (file === programs[name] || noRunpathNeeded.has(file)) {
      assert.ok(runpaths.every((value) => value === '$ORIGIN') && (runpaths.length > 0 || noRunpathNeeded.has(file)), `${file} 的 RUNPATH 是 ${JSON.stringify(runpaths)}，裸链接起不来（打包脚本的 patch_runpath 没生效）`)
    }
    passed++
  }
  // git（1.6.2）：git 按「自己被叫什么名字」办事，本地克隆、本地推送、取归档要靠这三个名字链到同一个文件。
  for (const name of ['git-upload-pack', 'git-receive-pack', 'git-upload-archive']) {
    assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"libzcgit\\.so"`), `EngineInstaller.kt 里没有 ${name} → libzcgit.so 的链接`)
  }
  passed++
  // git 的远端助手 / 自带脚本的启动器（1.6.2）：安卓不让直接执行 #! 脚本，这三个名字要链到 ELF 启动器。
  const remote = fs.readFileSync(path.join(jni, 'libzcgitremote.so'))
  const remoteElf = elfInfo(remote)
  assert.ok(Math.min(...remoteElf.aligns) >= 0x4000, 'libzcgitremote.so 的对齐不到 16KB')
  for (const name of ['git-remote-https', 'git-remote-http', 'git-submodule']) {
    assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"libzcgitremote\\.so"`), `EngineInstaller.kt 里没有 ${name} → libzcgitremote.so 的链接`)
  }
  passed++
  // Go 的四个工具：在包里、对齐 16KB、是带系统加载器的可执行文件；GoToolchain.kt 里有对应的符号链接。
  const goInstaller = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'engine', 'GoToolchain.kt'), 'utf8')
  for (const [tool, file] of Object.entries(goTools)) {
    const full = path.join(jni, file)
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 tools/fetch-go-toolchain.py）`)
    const data = fs.readFileSync(full)
    const { aligns, runpaths } = elfInfo(data)
    assert.ok(aligns.length > 0 && Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐不到 16KB（16KB 页的手机上装不上）`)
    assert.ok(runpaths.every((value) => value === '$ORIGIN'), `${file} 的 RUNPATH 是 ${JSON.stringify(runpaths)}，裸链接起不来`)
    assert.ok(elfShape(data).types.includes(3), `${file} 没有解释器：不是带系统加载器的可执行文件，在安卓上执行不了`)
    assert.match(goInstaller, new RegExp(`"pkg/tool/android_arm64/${tool}"\\s+to\\s+"${file}"`), `GoToolchain.kt 里没有 ${tool} → ${file} 的链接`)
    passed++
  }
  for (const [name, file] of Object.entries({ go: 'bin/go', gofmt: 'bin/gofmt' })) {
    assert.match(goInstaller, new RegExp(`"${file}"\\s+to\\s+"${programs[name]}"`), `GoToolchain.kt 里没有 ${file} → ${programs[name]} 的链接`)
    passed++
  }
  // go 必须是为安卓编的：给 Linux 编的那一种会调 faccessat2，在手机上一编译就被系统杀掉（见 fetch-go-toolchain.py 的头部）。
  assert.ok(!fs.readFileSync(path.join(jni, 'libzcgo.so')).includes(Buffer.from('faccessat2')), 'libzcgo.so 里有 faccessat2：它不是为安卓编的，go build 会被系统杀掉')
  passed++

  // GCC 16.2.0（1.6.0）：12 个程序在包里、对齐 16KB、是带系统加载器的可执行文件、RUNPATH 为空（只依赖系统库）；
  // 两个运行库也放在安装库目录。链接表在 GccToolchain.kt，EngineInstaller.install 里调用它。
  // 注意：GCC 的 ar / ranlib 叫 gcc-ar / gcc-ranlib，不覆盖 programs 里的 ar / ranlib（那是 TinyCC 工程的 libzcar.so）。
  for (const [name, file] of Object.entries(gccPrograms)) {
    const full = path.join(jni, file)
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 tools/pack-gcc-toolchain.py）`)
    const data = fs.readFileSync(full)
    const { aligns, runpaths } = elfInfo(data)
    assert.ok(aligns.length > 0 && Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐不到 16KB（16KB 页的手机上装不上）`)
    // gcc / g++ 驱动自己带一个 $ORIGIN/../lib（构建时加的，只指向相对的安装库上级，不是 Termux 的绝对路径），
    // 其余程序没有 RUNPATH。只要是相对 $ORIGIN 的就都能裸链接。
    assert.ok(runpaths.every((value) => value === '$ORIGIN' || value.startsWith('$ORIGIN/')), `${file} 的 RUNPATH 是 ${JSON.stringify(runpaths)}，裸链接起不来`)
    assert.ok(elfShape(data).types.includes(3), `${file} 没有解释器：不是带系统加载器的可执行文件，在安卓上执行不了`)
    assert.match(gccToolchain, new RegExp(`"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+to\\s+"${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), `GccToolchain.kt 里没有 ${name} → ${file} 的链接`)
    passed++
  }
  for (const file of gccLibraries) {
    const full = path.join(jni, file)
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 tools/pack-gcc-toolchain.py）`)
    const { aligns } = elfInfo(fs.readFileSync(full))
    assert.ok(aligns.length > 0 && Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐不到 16KB（16KB 页的手机上装不上）`)
    passed++
  }
  assert.match(installer, /GccToolchain\.install\(context, cancelCheck\)/, 'EngineInstaller.kt 没有把取消回调传给 GccToolchain.install')
  assert.match(gccToolchain, /fun install\(context: Context, cancelCheck: \(\) -> Boolean = \{ false \}\): File\?/, 'GccToolchain.install 必须保留默认取消回调，兼容旧 install(context) 调用')
  assert.ok(!Object.values(gccPrograms).includes('libzcar.so'), 'GCC 的程序不能覆盖 TinyCC 的 ar（libzcar.so）')
  passed++

  // 内置 yq（1.7.6）：Go 交叉编译的 Android/arm64 受限程序。必须是 PIE、解释器 /system/bin/linker64、
  // 16KB 对齐、没有 RUNPATH，也不能带 faccessat2（Go 的 Linux 构建会带，App 进程里会被系统 SIGSYS 杀掉）。
  // 链接由 EngineInstaller.linkTools 建；覆盖安装换 nativeLibraryDir 后按原有死链清理 + 重建机制重链。
  const yqFile = path.join(jni, 'libyq.so')
  assert.ok(fs.existsSync(yqFile), 'libyq.so 不在 jniLibs 里（先跑 python3 -I tools/build-yq.py）')
  const yqData = fs.readFileSync(yqFile)
  const yqInfo = elfInfo(yqData)
  assert.ok(yqInfo.aligns.length > 0 && Math.min(...yqInfo.aligns) >= 0x4000, 'libyq.so 的加载段对齐不到 16KB（16KB 页的手机上装不上）')
  assert.deepEqual(yqInfo.runpaths, [], `libyq.so 的 RUNPATH 是 ${JSON.stringify(yqInfo.runpaths)}：它只依赖系统库，不该有 RUNPATH`)
  assert.equal(yqData.readUInt16LE(16), 3, 'libyq.so 的 ELF 类型不是 PIE（应为 ET_DYN=3）')
  assert.equal(yqData.readUInt16LE(18), 183, 'libyq.so 不是 AArch64 程序')
  const yqShape = elfShape(yqData)
  assert.ok(yqShape.types.includes(3), 'libyq.so 没有解释器：不是带系统加载器的可执行文件，在安卓上执行不了')
  assert.equal(yqShape.interpreter, '/system/bin/linker64', `libyq.so 的解释器是 ${JSON.stringify(yqShape.interpreter)}，应为 /system/bin/linker64`)
  assert.ok(!yqData.includes(Buffer.from('faccessat2')), 'libyq.so 里有 faccessat2：它不是为安卓编的，App 里执行会被系统杀掉')
  passed++

  // aapt2（1.6.5）：安卓插件是直接执行 <安装库目录>/libaapt2.so 的，没人替它设 LD_LIBRARY_PATH。
  // 所以它和它依赖的那些库的 RUNPATH 都必须是 $ORIGIN（打包脚本 tools/fetch-build-tools.py 的 patch_runpath 也得管它）。
  const aapt2File = path.join(jni, 'libaapt2.so')
  const aapt2 = elfInfo(fs.readFileSync(aapt2File))
  assert.ok(aapt2.aligns.length > 0 && Math.min(...aapt2.aligns) >= 0x4000, 'libaapt2.so 的加载段对齐不到 16KB（16KB 页的手机上装不上）')
  assert.deepEqual(aapt2.runpaths, ['$ORIGIN'], `libaapt2.so 的 RUNPATH 是 ${JSON.stringify(aapt2.runpaths)}：Gradle 直接调它，要自己能找到依赖库`)
  // 系统自带的（打包脚本 SYSTEM_LIBS 里那几个）：不随安装包带，由系统链接器找。
  const systemLibs = new Set(['libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libz.so', 'libandroid.so'])
  for (const lib of aapt2.needed) {
    if (systemLibs.has(lib)) continue
    const dep = path.join(jni, lib)
    assert.ok(fs.existsSync(dep), `aapt2 依赖 ${lib}，但 jniLibs 里没有它`)
    const info = elfInfo(fs.readFileSync(dep))
    assert.ok(info.aligns.length > 0 && Math.min(...info.aligns) >= 0x4000, `${lib} 的加载段对齐不到 16KB`)
    // 有的库（libzcxx.so）只依赖系统库、本来就没有 RUNPATH；有的话只能是 $ORIGIN，不能是 Termux 的绝对路径。
    assert.ok(info.runpaths.every((value) => value === '$ORIGIN'), `${lib} 的 RUNPATH 是 ${JSON.stringify(info.runpaths)}：aapt2 靠 $ORIGIN 找它`)
  }
  passed++

  // 安装时建链接：名字必须和 programs 对上。
  for (const [name, file] of Object.entries(programs)) {
    assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"${file}"`), `EngineInstaller.kt 里没有 ${name} → ${file} 的链接`)
    passed++
  }
  // make 的默认 shell：写死的 Termux 路径要换成系统的（tools/fetch-build-tools.py 的 rewrite_strings）。
  const makeData = fs.readFileSync(path.join(jni, 'libmake.so'))
  assert.ok(!makeData.includes(Buffer.from('/data/data/com.termux/files/usr/bin/sh')), 'make 里还写着 Termux 的 shell 路径（这台手机上没有，一条配方都跑不了）')
  assert.ok(makeData.includes(Buffer.from('/system/bin/sh\0')), 'make 的默认 shell 没换成 /system/bin/sh')
  passed++

  // 7zz（1.6.1）：Termux 的 7-Zip 独立程序，C++ 写的，依赖的 libc++_shared.so 在打包时已改名成 libzcxx.so
  // （和 App 自带的 libc++_shared.so 重名但 ABI 不同，用错了起不来）。二进制里不能再出现旧名字。
  const sevenZip = fs.readFileSync(path.join(jni, 'lib7zz.so'))
  assert.ok(!sevenZip.includes(Buffer.from('libc++_shared.so')), 'lib7zz.so 还依赖 Termux 的 libc++_shared.so（打包脚本的 patch_needed 没生效）')
  assert.ok(sevenZip.includes(Buffer.from('libzcxx.so')), 'lib7zz.so 的 libc++ 依赖没改成 libzcxx.so')
  passed++

  /** ELF64 的程序头里有没有解释器（有 = 动态链接的可执行文件），以及导出的符号名。 */
  function elfShape(data) {
    const phoff = Number(data.readBigUInt64LE(0x20))
    const phentsize = data.readUInt16LE(0x36)
    const phnum = data.readUInt16LE(0x38) // e_phnum（0x3A 是 e_shentsize，值恰好是 64；2026-12-08 之前读的是那里，等于每次都多读几十个不存在的程序头）
    const types = []
    let interpreter = null
    for (let i = 0; i < phnum; i++) {
      const off = phoff + i * phentsize
      types.push(data.readUInt32LE(off))
      if (data.readUInt32LE(off) === 3) {
        const start = Number(data.readBigUInt64LE(off + 8))
        interpreter = data.subarray(start, data.indexOf(0, start)).toString()
      }
    }
    const shoff = Number(data.readBigUInt64LE(0x28))
    const shentsize = data.readUInt16LE(0x3A)
    const shnum = data.readUInt16LE(0x3C)
    const exported = []
    for (let i = 0; i < shnum; i++) {
      const off = shoff + i * shentsize
      if (data.readUInt32LE(off + 4) !== 11) continue // SHT_DYNSYM
      const strtab = shoff + data.readUInt32LE(off + 40) * shentsize
      const strings = data.subarray(Number(data.readBigUInt64LE(strtab + 0x18)), Number(data.readBigUInt64LE(strtab + 0x18)) + Number(data.readBigUInt64LE(strtab + 0x20)))
      const start = Number(data.readBigUInt64LE(off + 0x18))
      const count = Number(data.readBigUInt64LE(off + 0x20)) / 24
      for (let k = 0; k < count; k++) {
        const at = start + k * 24
        const nameAt = data.readUInt32LE(at)
        if (nameAt && data.readUInt16LE(at + 6) !== 0) exported.push(strings.subarray(nameAt, strings.indexOf(0, nameAt)).toString())
      }
    }
    return { types, interpreter, exported }
  }

  // bash 是动态链接的（静态版它自己做的重定向护栏接不到，而且要靠打一处二进制补丁才能用）。
  const bashShape = elfShape(fs.readFileSync(path.join(jni, 'libbash.so')))
  assert.ok(bashShape.types.includes(3), 'libbash.so 没有解释器：它是静态链接的（1.5.8 起应该是 Termux 的动态版）')
  passed++

  // 护栏和启动器把门口的包装导出了：编出来的程序加载进来时，它的 open / execve 这些要能绑到它们上。
  for (const file of ['libzcguard.so', 'libzcrun.so']) {
    const shape = elfShape(fs.readFileSync(path.join(jni, file)))
    for (const symbol of ['openat', 'fopen', 'execve', 'unlinkat', 'renameat', 'posix_spawn']) {
      assert.ok(shape.exported.includes(symbol), `${file} 没有导出 ${symbol}（编出来的程序绑不到护栏上）`)
    }
    assert.ok(shape.types.includes(3) === (file === 'libzcrun.so'), `${file} ${file === 'libzcrun.so' ? '应该是可执行文件' : '应该是预加载的库'}`)
    passed++
  }

  // CLI 环境（1.6.6）：glibc 的加载器、CLI 的启动器、glibc 版的护栏和垫片，都要在安装库目录里。
  // 加载器必须由内核直接执行（安卓不让执行数据目录里的程序），所以它只能在安装库目录里，名字还得 lib 开头、.so 结尾，
  // 系统才把它当原生库装进去——2026-12-13 上午那一版只把它留在引擎目录里，工具根本起不来（见 tools/fetch-glibc.py 的文件头）。
  // 1.7.x 起有多套更新的 glibc，它们的加载器 libld<编号>.so 在同一个目录里，检查项一样。
  // RUNPATH：这几个要么只依赖系统自带的库（启动器只要 libc、libdl），要么自带符号、一个依赖都没有（glibc 版的两个，
  // 符号由运行时的 glibc 提供），所以不需要 RUNPATH；有的话也只能是 $ORIGIN。
  for (const file of ['libld231.so', ...glibcLoaders, 'libzccli.so', 'libzctool.so', 'libzcguard31.so', 'libzcshim.so']) {
    const full = path.join(jni, file)
    const fetcher = file === 'libld231.so' ? 'python3 -I tools/fetch-glibc.py' : glibcLoaders.includes(file) ? 'python3 -I tools/fetch-glibc-sets.py' : 'tools/build-native.sh'
    assert.ok(fs.existsSync(full), `${file} 不在 jniLibs 里（先跑 ${fetcher}）`)
    const { aligns, runpaths } = elfInfo(fs.readFileSync(full))
    assert.ok(aligns.length > 0 && Math.min(...aligns) >= 0x4000, `${file} 的加载段对齐不到 16KB（16KB 页的手机上装不上）`)
    assert.ok(runpaths.every((value) => value === '$ORIGIN'), `${file} 的 RUNPATH 是 ${JSON.stringify(runpaths)}，裸链接起不来`)
    passed++
  }
  // 统一入口 zc-tool（1.7.4）：安装时也要建 files/bin/zc-tool → libzctool.so 的链接。
  assert.match(installer, /"zc-tool"\s+to\s+"libzctool\.so"/, 'EngineInstaller.kt 里没有 zc-tool → libzctool.so 的链接')
  passed++
  console.log(`ok：${passed} 组检查全部通过（${Object.keys(programs).length} 个命令行工具、${Object.keys(goTools).length} 个 Go 工具、${Object.keys(gccPrograms).length} 个 GCC 程序和 ${gccLibraries.length} 个 C++ 运行库打进了包，RUNPATH 是 $ORIGIN，对齐 16KB，安装时会建链接；make 的默认 shell、bash 是动态版、护栏导出了包装、7zz 依赖的是 libzcxx.so；CLI 的加载器、启动器和统一入口在包里、对齐 16KB、不需要 RUNPATH）`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
