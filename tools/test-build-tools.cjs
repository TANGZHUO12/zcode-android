#!/usr/bin/env node
// 验证「在手机上编安卓 App」的工具里，在电脑上能测的部分（engine/build-tools/*.mjs、engine/build-tools.mjs）：
// 打包对齐、自签名密钥、工程模板、javac → ECJ 的参数翻译、zc build 的流程（含 jniLibs 里的 .so）、写进 ~/.bashrc 的 shell 函数。
// 真正干活的程序（aapt2、系统自带的 Java 运行时）只能在手机上跑，这里用假的顶替，只核对「拿什么参数调了谁」。
//
//   node tools/test-build-tools.cjs
//
// 电脑上要有 bash 和 openssl（验证生成的密钥和证书）。
'use strict'
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const engineDir = path.resolve(__dirname, '..', 'engine')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-p26-build-')))
let passed = 0

async function test(name, body) {
  try {
    await body()
    passed++
  } catch (error) {
    console.error(`失败：${name}`)
    throw error
  }
}

const mkdir = (...p) => fs.mkdirSync(path.join(...p), { recursive: true })
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const read = (file) => fs.readFileSync(file, 'utf8')
const exists = (file) => fs.existsSync(file)

/** 一个环境变量的替身：各项都在临时目录里，和手机上的布局一样。 */
function fakeEnv(dir) {
  const tools = path.join(dir, 'build-tools', 'abc123')
  mkdir(tools, 'jars')
  for (const jar of ['android.jar', 'd8.jar', 'apksigner.jar']) write(path.join(tools, 'jars', jar), 'jar')
  return {
    ZCODE_BUILD_TOOLS_DIR: tools,
    ZCODE_NATIVE_DIR: path.join(dir, 'native'),
    ZCODE_ART_CACHE_DIR: path.join(dir, 'cache', 'art'),
    ZCODE_SIGNING_DIR: path.join(dir, 'signing'),
    ZCODE_INSTALL_STATUS_FILE: path.join(dir, 'run', 'install-status.json'),
  }
}

/** 假的 aapt2 和假的系统运行时：记下调用，并造出下一步要用的文件。 */
function fakeRunners(hooks = {}) {
  const calls = []
  const runners = {
    aapt2(t, args) {
      calls.push(['aapt2', ...args])
      if (args[0] === 'compile') write(args[2], 'zip')
      return hooks.aapt2 ? (hooks.aapt2(args) ?? 0) : 0
    },
    aapt2Link(t, link, args) {
      calls.push(['aapt2Link', link, ...args])
      return hooks.aapt2Link ? (hooks.aapt2Link(link, args) ?? 0) : 0
    },
    budget(t) {
      calls.push(['budget'])
      return hooks.budget ? hooks.budget() : { heap: 1536, budget: 3450, used: 600 }
    },
    art(t, jar, mainClass, args) {
      calls.push(['art', jar, mainClass, ...args])
      if (hooks.art) return hooks.art(jar, args) ?? 0
      if (jar === 'd8.jar' && args.includes('--output')) write(path.join(args[args.indexOf('--output') + 1], 'classes.dex'), 'dex')
      if (jar === 'apksigner.jar' && args.includes('--out')) fs.copyFileSync(args[args.indexOf('--out') + 2], args[args.indexOf('--out') + 1]) // sign --out <产物> <输入>
      return 0
    },
    jdk(t, tool, args) {
      calls.push(['jdk', tool, ...args])
      if (hooks.jdk) return hooks.jdk(tool, args) ?? 0
      if (tool === 'javac') {
        // 真 javac：参数文件里列的每个源文件编成一个（假的）class（问版本时没有源码清单）。
        const list = args.find((a) => a.startsWith('@'))
        const outDir = args[args.indexOf('-d') + 1]
        for (const source of (list ? read(list.slice(1)).split('\n').filter(Boolean) : [])) {
          write(path.join(outDir, path.basename(source).replace(/\.java$/, '.class')), 'class')
        }
      }
      return 0
    },
  }
  return { calls, runners }
}

async function main() {
  const { pack, readZip, crc32, walk } = await import(pathToFileURL(path.join(engineDir, 'build-tools', 'apkzip.mjs')).href)
  const keys = await import(pathToFileURL(path.join(engineDir, 'build-tools', 'signing-key.mjs')).href)
  const { scaffold, isValidPackageId } = await import(pathToFileURL(path.join(engineDir, 'build-tools', 'scaffold.mjs')).href)
  const { scaffoldGradle } = await import(pathToFileURL(path.join(engineDir, 'build-tools', 'gradle-scaffold.mjs')).href)
  const cli = await import(pathToFileURL(path.join(engineDir, 'build-tools', 'cli.mjs')).href)
  const shell = await import(pathToFileURL(path.join(engineDir, 'build-tools.mjs')).href)

  /** 一个能走到「打包」这一步的工程：aapt2 link 把底包复制出来，javac / d8 造假产物；真正干活的是 fakeRunners。 */
  function demoProject(tag) {
    const dir = path.join(root, 'proj', tag)
    scaffold(dir, { name: 'Demo' })
    const env = fakeEnv(path.join(root, `env-${tag}`))
    const base = path.join(root, `base-${tag}.apk`)
    write(path.join(root, `m-${tag}.xml`), 'm')
    pack({ out: base, add: [{ name: 'AndroidManifest.xml', from: path.join(root, `m-${tag}.xml`) }, { name: 'resources.arsc', from: path.join(root, `m-${tag}.xml`) }] })
    const { runners } = fakeRunners({
      aapt2: (args) => {
        if (args[0] !== 'link') return 0
        fs.copyFileSync(base, args[2])
        write(path.join(args[args.indexOf('--java') + 1], 'com', 'example', 'R.java'), 'class R {}')
        return 0
      },
    })
    return { dir, t: cli.locate(env), runners, output: path.join(dir, 'build', 'Demo.apk') }
  }

  await test('apkzip：打包、覆盖、对齐、校验和', () => {
    const dir = path.join(root, 'zip')
    const base = path.join(dir, 'base.apk')
    const arsc = path.join(dir, 'arsc.bin')
    write(arsc, Buffer.alloc(37, 7))
    const manifest = path.join(dir, 'AndroidManifest.xml')
    write(manifest, 'manifest')
    mkdir(root, 'assets')
    // 底包：aapt2 那样的——resources.arsc 不压缩。
    pack({ out: base, add: [{ name: 'resources.arsc', from: arsc }, { name: 'AndroidManifest.xml', from: manifest }, { name: 'META-INF/CERT.SF', from: manifest }] })
    const dex = path.join(dir, 'classes.dex')
    write(dex, Buffer.alloc(5000, 3))
    write(path.join(root, 'assets', 'a.txt'), 'hello')
    write(path.join(root, 'assets', 'skip.png'), 'no')
    const out = path.join(dir, 'app.apk')
    const { entries, bytes } = pack({
      out, base, drop: ['META-INF/*'],
      add: [{ name: 'classes.dex', from: dex }, { name: 'AndroidManifest.xml', from: dex }],  // 清单被覆盖
      addDir: [{ from: path.join(root, 'assets'), prefix: '/assets/', include: (n) => n.endsWith('.txt') }],
    })
    assert.deepEqual(entries, ['resources.arsc', 'AndroidManifest.xml', 'classes.dex', 'assets/a.txt'])
    assert.equal(bytes, fs.statSync(out).size)
    const entriesRead = readZip(out)
    assert.deepEqual(entriesRead.map((e) => e.name), ['resources.arsc', 'AndroidManifest.xml', 'classes.dex', 'assets/a.txt'])
    assert.equal(entriesRead[0].method, 0, 'resources.arsc 必须不压缩')
    assert.equal(entriesRead[2].method, 8, 'classes.dex 默认压缩')
    // 数据起点对齐：在文件里找本地文件头，算数据偏移。
    const buf = fs.readFileSync(out)
    for (const e of entriesRead) {
      const at = buf.indexOf(Buffer.from(e.name))
      const local = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), at)
      const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      if (e.method === 0) assert.equal(dataAt % 4, 0, `${e.name} 没有对齐`)
      assert.ok(dataAt + e.data.length <= buf.length)
    }
    assert.equal(crc32(Buffer.from('hello')), 0x3610a686)
    // python 的 zipfile 也认这个包，内容读得出来。
    const script = 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),len(z.namelist()),z.read("assets/a.txt").decode())'
    const result = spawnSync('python3', ['-I', '-c', script, out], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'None 4 hello')
  })

  await test('apkzip：walk 按相对路径列出、过滤、排序', () => {
    const dir = path.join(root, 'walk')
    write(path.join(dir, 'b', 'y.java'), '')
    write(path.join(dir, 'a', 'x.java'), '')
    write(path.join(dir, 'a', 'x.txt'), '')
    assert.deepEqual(walk(dir, '', (n) => n.endsWith('.java')).map((f) => f.name), ['a/x.java', 'b/y.java'])
    assert.deepEqual(walk(path.join(root, 'no-such-dir')), [])
  })

  await test('signing-key：生成的密钥和证书 openssl 认、公私钥配对、第二次不重建', () => {
    const dir = path.join(root, 'signing')
    const key = keys.ensureSigningKey(dir)
    assert.equal(key.created, true)
    const certText = spawnSync('openssl', ['x509', '-inform', 'DER', '-in', key.cert, '-noout', '-subject', '-enddate', '-text'], { encoding: 'utf8' })
    assert.equal(certText.status, 0, certText.stderr)
    assert.match(certText.stdout, /CN ?= ?ZCode on-device build/)
    assert.match(certText.stdout, /Public-Key: \(2048 bit\)/)
    // 自签名能验过、私钥能读出来并且和证书里的公钥是一对。
    const pem = path.join(dir, 'cert.pem')
    spawnSync('openssl', ['x509', '-inform', 'DER', '-in', key.cert, '-out', pem])
    const verify = spawnSync('openssl', ['verify', '-CAfile', pem, pem], { encoding: 'utf8' })
    assert.match(verify.stdout, /OK/)
    const fromCert = spawnSync('openssl', ['x509', '-in', pem, '-noout', '-pubkey'], { encoding: 'utf8' }).stdout
    const fromKey = spawnSync('openssl', ['pkey', '-inform', 'DER', '-in', key.key, '-pubout'], { encoding: 'utf8' }).stdout
    assert.equal(fromCert, fromKey)
    assert.equal(keys.ensureSigningKey(dir).created, false)
    // 文件只读、指纹是冒号分隔的十六进制。
    assert.equal(fs.statSync(key.key).mode & 0o222, 0)
    assert.match(keys.certificateFingerprint(fs.readFileSync(key.cert)), /^([0-9a-f]{2}:){31}[0-9a-f]{2}$/)
  })

  await test('scaffold：生成最小工程，包名校验，不覆盖已有工程', () => {
    const dir = path.join(root, 'proj', 'hello-app')
    const made = scaffold(dir, {})
    assert.equal(made.config.id, 'com.example.helloapp')
    for (const file of made.files) assert.ok(exists(path.join(dir, file)), file)
    const activity = read(path.join(dir, 'src', 'com', 'example', 'helloapp', 'MainActivity.java'))
    assert.match(activity, /^package com\.example\.helloapp;/)
    assert.match(activity, /R\.layout\.activity_main/)
    assert.match(read(path.join(dir, 'AndroidManifest.xml')), /package="com\.example\.helloapp"/)
    assert.match(read(path.join(dir, 'zc.json')), /"targetSdk": 34/)
    assert.throws(() => scaffold(dir, {}), /已经有 AndroidManifest\.xml/)
    assert.deepEqual(scaffold(dir, { force: true }).config.id, 'com.example.helloapp')
    assert.throws(() => scaffold(path.join(root, 'proj', 'x'), { id: 'class' }), /包名不合法/)
    assert.throws(() => scaffold(path.join(root, 'proj', 'x'), { id: 'one' }), /包名不合法/)
    assert.equal(isValidPackageId('com.example.a1_b'), true)
    assert.equal(isValidPackageId('com.2abc'), false)
    assert.equal(isValidPackageId('com.example.int'), false)
  })

  await test('javac：参数补上安卓工程要的默认值（JDK，1.6.0 起不再用 ECJ）', () => {
    const t = { jars: path.join(root, 'jars') }
    assert.deepEqual(cli.javacArgs(['-version'], t), ['-version'], '问版本原样透传')
    const mapped = cli.javacArgs(['-d', 'classes', '-cp', 'libs/a.jar', '-encoding', 'GBK', 'A.java', 'B.java'], t)
    assert.deepEqual(mapped.slice(-2), ['A.java', 'B.java'], '源文件在最后，顺序不变')
    for (const needed of ['--release', '8', '-proc:none', '-encoding', '-d', 'classes']) assert.ok(mapped.includes(needed), `缺 ${needed}`)
    assert.equal(mapped[mapped.indexOf('--release') + 1], '8', '没指定语言级别时按 Java 8 编（d8 对更高版本的支持看 minSdk）')
    assert.equal(mapped[mapped.indexOf('-encoding') + 1], 'GBK', '用户给了编码就用用户的')
    const cp = mapped[mapped.indexOf('-cp') + 1].split(':')
    assert.equal(cp[0], path.join(root, 'jars', 'android.jar'), 'android.jar 永远在类路径里，而且排在最前面')
    assert.ok(cp.includes('libs/a.jar'), '用户自己的类路径接在后面')
    // 用户自己给了语言级别：不再补 --release 8。
    const release = cli.javacArgs(['--release', '11', 'A.java'], t)
    assert.equal(release.filter((a) => a === '--release').length, 1)
    assert.equal(release[release.indexOf('--release') + 1], '11')
    assert.ok(!cli.javacArgs(['-source', '17', 'A.java'], t).includes('--release'))
  })

  await test('d8、apksigner：补默认值，不动用户给的', () => {
    const env = fakeEnv(path.join(root, 'env1'))
    const t = cli.locate(env)
    const stderr = process.stderr.write
    process.stderr.write = () => true // apksignerArgs 会往标准错误里写一句「用这台手机的密钥」
    try {
    assert.deepEqual(cli.d8Args(['--output', 'dex', 'classes.jar'], t), ['--output', 'dex', 'classes.jar', '--lib', path.join(t.jars, 'android.jar')])
    assert.deepEqual(cli.d8Args(['--lib', 'x.jar', '--output', 'dex', 'classes.jar'], t), ['--lib', 'x.jar', '--output', 'dex', 'classes.jar'])
    assert.deepEqual(cli.apksignerArgs(['verify', 'a.apk'], t), ['verify', 'a.apk'])
    const explicit = cli.apksignerArgs(['sign', '--ks', 'k.jks', '--out', 'o.apk', 'i.apk'], t)
    assert.ok(!explicit.some((a) => a === '--key'), '用户给了密钥库就不该再塞默认密钥')
    const sign = cli.apksignerArgs(['sign', '--out', path.join(root, 'o.apk'), 'i.apk'], t)
    assert.equal(sign[0], 'sign')
    assert.ok(sign.indexOf(path.join(t.signingDir, keys.CERT_FILE)) < sign.indexOf('i.apk'), '补进去的选项必须在输入文件前面（之后的参数会被当成又一个输入文件）')
    assert.ok(sign.includes(path.join(t.signingDir, keys.KEY_FILE)) && sign.includes(path.join(t.signingDir, keys.CERT_FILE)), '默认用这台手机的密钥')
    assert.equal(sign[sign.indexOf('--min-sdk-version') + 1], '24')
    assert.ok(exists(path.join(t.signingDir, keys.KEY_FILE)), '第一次用时生成了密钥')
    } finally {
      process.stderr.write = stderr
    }
  })

  await test('命令分发：没有环境变量、不认识的命令、javac 交给项目 JDK 的启动器', async () => {
    await assert.rejects(cli.run(['javac', '-version'], { env: {}, runners: fakeRunners().runners }), (error) => error.code === 127)
    await assert.rejects(cli.run(['nope'], { env: fakeEnv(path.join(root, 'env2')), runners: fakeRunners().runners }), (error) => error.code === 2)
    const { calls, runners } = fakeRunners()
    const env = fakeEnv(path.join(root, 'env3'))
    assert.equal(await cli.run(['javac', '-version'], { env, runners }), 0)
    assert.deepEqual(calls[0], ['jdk', 'javac', '-version'])
    assert.equal(await cli.run(['aapt2', 'version'], { env, runners }), 0)
    assert.deepEqual(calls[1], ['aapt2', 'version'])
    const stderr = process.stderr.write
    process.stderr.write = () => true
    try {
      assert.equal(await cli.run(['zc', '--help'], { env, runners }), 0)
    } finally {
      process.stderr.write = stderr
    }
  })

  await test('zc build：五步的顺序和参数；哪一步失败就停在哪一步', async () => {
    const dir = path.join(root, 'proj', 'demo')
    scaffold(dir, { name: 'Demo' })
    write(path.join(dir, 'assets', 'note.txt'), 'note')
    write(path.join(dir, 'libs', 'lib.jar'), 'jar')
    mkdir(dir, 'native')
    const env = fakeEnv(path.join(root, 'env4'))
    // aapt2 link 的假产物：底包和一个生成的 R.java
    const base = path.join(root, 'fake-base.apk')
    write(path.join(root, 'm.xml'), 'm')
    pack({ out: base, add: [{ name: 'AndroidManifest.xml', from: path.join(root, 'm.xml') }, { name: 'resources.arsc', from: path.join(root, 'm.xml') }] })
    const { calls, runners } = fakeRunners({
      aapt2: (args) => {
        if (args[0] !== 'link') return 0
        fs.copyFileSync(base, args[2])
        write(path.join(args[args.indexOf('--java') + 1], 'com', 'example', 'R.java'), 'class R {}')
        return 0
      },
    })
    const t = cli.locate(env)
    const stderr = process.stderr.write
    process.stderr.write = () => true
    const output = cli.build(dir, t, runners, { quiet: true })
    process.stderr.write = stderr
    assert.equal(output, path.join(dir, 'build', 'Demo.apk'))
    assert.ok(exists(output), '编出了 APK')
    const link = calls.find((c) => c[0] === 'aapt2' && c[1] === 'link')
    for (const flag of ['--min-sdk-version', '--target-sdk-version', '--version-code', '--version-name']) assert.ok(link.includes(flag), flag)
    assert.equal(link[link.indexOf('--target-sdk-version') + 1], '34')
    const javac = calls.find((c) => c[0] === 'jdk' && c[1] === 'javac')
    const sources = read(javac[javac.findIndex((a) => a.startsWith('@'))].slice(1)).split('\n').filter(Boolean)
    assert.ok(sources.some((s) => s.endsWith('MainActivity.java')) && sources.some((s) => s.endsWith('R.java')), '源码包括 src/ 和生成的 R.java')
    const cpIndex = javac.lastIndexOf('-cp')
    assert.ok(javac[cpIndex + 1].split(':').includes(path.join(dir, 'libs', 'lib.jar')), 'libs/ 里的 jar 进了编译的类路径')
    assert.ok(javac[cpIndex + 1].split(':').includes(path.join(t.jars, 'android.jar')), 'android.jar 也在类路径里')
    const d8 = calls.find((c) => c[1] === 'd8.jar')
    assert.ok(d8.includes(path.join(dir, 'build', 'classes.jar')) && d8.includes(path.join(dir, 'libs', 'lib.jar')), 'libs/ 也一起转成 dex')
    const sign = calls.find((c) => c[1] === 'apksigner.jar')
    assert.equal(sign[sign.indexOf('--out') + 1], output)
    const names = readZip(output).map((e) => e.name)
    assert.deepEqual(names, ['AndroidManifest.xml', 'resources.arsc', 'classes.dex', 'assets/note.txt', 'assets/说明.txt'])
    // javac 失败：停下，不出 APK。
    const failing = fakeRunners({ jdk: (tool) => (tool === 'javac' ? 1 : 0) })
    fs.rmSync(path.join(dir, 'build'), { recursive: true, force: true })
    assert.throws(() => cli.build(dir, t, failing.runners, { quiet: true }), /编译 Java 失败/)
    assert.ok(!failing.calls.some((c) => c[1] === 'd8.jar'), '编译失败后不该继续转 dex')
    assert.ok(!exists(path.join(dir, 'build', 'Demo.apk')))
  })

  await test('zc build：jniLibs 里的 .so 进 APK 的 lib/<架构>/，不压缩、16 KB 对齐、内容逐字节一致', () => {
    const { dir, t, runners, output } = demoProject('native-libs')
    // 内容里零和各种值都有：错位、截断、被当成文本处理都看得出来。
    const content = Buffer.alloc(4099)
    for (let i = 0; i < content.length; i++) content[i] = (i * 31 + (i >> 3)) % 256
    write(path.join(dir, 'jniLibs', 'arm64-v8a', 'libhello.so'), content)
    const apk = cli.build(dir, t, runners, { quiet: true })
    assert.equal(apk, output)
    const entries = readZip(apk)
    const lib = entries.find((e) => e.name === 'lib/arm64-v8a/libhello.so')
    assert.ok(lib, `APK 里要有 lib/arm64-v8a/libhello.so，实际条目：${entries.map((e) => e.name).join(' ')}`)
    assert.equal(lib.method, 0, '.so 不压缩（安卓直接从 APK 里映射，不用解压）')
    assert.deepEqual(lib.data, content, '.so 原样进 APK，一个字节都不差')
    // 数据起点按 16 KB 对齐：在文件里找本地文件头，算数据偏移。
    const buf = fs.readFileSync(apk)
    const at = buf.indexOf(Buffer.from('lib/arm64-v8a/libhello.so'))
    const local = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), at)
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    assert.equal(dataAt % 16384, 0, `lib/arm64-v8a/libhello.so 的数据起点 ${dataAt} 没有按 16 KB 对齐`)
    // 不压缩 + 对齐，安卓本来就认，清单里不用加 extractNativeLibs：用户自己的清单一个字没动。
    assert.ok(!/extractNativeLibs/.test(read(path.join(dir, 'AndroidManifest.xml'))), '不该改用户的清单')
  })

  await test('zc build：没有 jniLibs 时 APK 里没有 lib/ 条目（行为不变），模板也不建空目录', () => {
    const { dir, t, runners } = demoProject('plain-app')
    assert.ok(!exists(path.join(dir, 'jniLibs')), 'zc init 不建空的 jniLibs/')
    const names = readZip(cli.build(dir, t, runners, { quiet: true })).map((e) => e.name)
    assert.ok(!names.some((n) => n.startsWith('lib/')), `不该有 lib/ 条目：${names.join(' ')}`)
    assert.deepEqual(names, ['AndroidManifest.xml', 'resources.arsc', 'classes.dex', 'assets/说明.txt'])
  })

  await test('zc build：jniLibs 里的 .so 名字不对、放错地方，中文报错并点名文件', () => {
    const bad = demoProject('bad-lib-name')
    write(path.join(bad.dir, 'jniLibs', 'arm64-v8a', 'hello.so'), 'so')
    assert.throws(() => cli.build(bad.dir, bad.t, bad.runners, { quiet: true }), (error) => {
      assert.match(error.message, /jniLibs\/arm64-v8a\/hello\.so 名字不对/, '报错里要有文件的相对路径')
      assert.match(error.message, /应该叫 libhello\.so/, '要给出应叫的名字')
      return true
    })
    assert.ok(!exists(bad.output), '名字不对就不该出 APK')
    const misplaced = demoProject('bad-lib-dir')
    write(path.join(misplaced.dir, 'jniLibs', 'hello.so'), 'so')
    assert.throws(
      () => cli.build(misplaced.dir, misplaced.t, misplaced.runners, { quiet: true }),
      /jniLibs\/hello\.so 放错地方了[\s\S]*jniLibs\/arm64-v8a\/hello\.so/,
    )
  })

  await test('zc：命令行入口', () => {
    const env = { ...fakeEnv(path.join(root, 'env5')), ZCODE_BUILD_TOOLS_DIR: path.join(root, 'nope') }
    const cliFile = path.join(engineDir, 'build-tools', 'cli.mjs')
    const run = (args, env2) => spawnSync(process.execPath, [cliFile, ...args], { encoding: 'utf8', env: { ...process.env, ...(env2 ?? env) } })
    assert.equal(run(['zc', '--help']).status, 0)
    const missing = run(['javac', '-version'], {})
    assert.equal(missing.status, 127)
    assert.match(missing.stderr, /ZCODE_BUILD_TOOLS_DIR/)
    const unknown = run(['nope'])
    assert.equal(unknown.status, 2)
  })

  await test('引擎启动的准备：函数文件、.bashrc、密钥；按上游的规则导出后函数还能用', () => {
    const home = path.join(root, 'home')
    mkdir(home)
    const first = shell.prepareBuildTools({ home, signingDir: path.join(root, 'home-signing') })
    assert.equal(first.functions.bashrcChanged, true)
    assert.equal(first.key.created, true)
    // 技能由引擎启动时统一安装（builtin-skills.mjs，测在 test-builtin-skills.cjs），这里不再重复。头部注释里说明了这件事。
    // 用户自己写在 .bashrc 里的东西要保留；第二次不再改动。
    write(path.join(home, '.bashrc'), `export MY_OWN_VAR=1\n\n${read(path.join(home, '.bashrc'))}`)
    const second = shell.prepareBuildTools({ home, signingDir: path.join(root, 'home-signing') })
    assert.equal(second.functions.bashrcChanged, false)
    assert.match(read(path.join(home, '.bashrc')), /MY_OWN_VAR=1/)
    assert.equal(read(path.join(home, '.bashrc')).match(/zcode-android-build-tools/g).length, 1, '只有一段')
    assert.equal(second.key.created, false)
    // 照上游生成快照的办法：登录 shell 里读 .bashrc，declare -F 列出、滤掉 _ 开头的、导出；再在一个新 shell 里 source 回来。
    const fakeCli = path.join(root, 'fake-cli.mjs')
    write(fakeCli, 'console.log(JSON.stringify(process.argv.slice(2)))')
    const snapshot = path.join(root, 'snapshot.sh')
    write(snapshot, '# Snapshot file\n')
    const exportScript = `
      source "$HOME/.bashrc"
      declare -F | cut -d' ' -f3 | grep -vE '^_[^_]' | while read -r func; do
        encoded=$(declare -f "$func" | base64)
        echo "eval \\"\\$(echo '$encoded' | base64 -d)\\" > /dev/null 2>&1" >> "$SNAPSHOT"
      done`
    const bash = (script, extraEnv = {}) => spawnSync('bash', ['--norc', '--noprofile', '-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, SNAPSHOT: snapshot, ZCODE_BUILD_TOOLS_CLI: fakeCli, ...extraEnv } })
    assert.equal(bash(exportScript).status, 0)
    const names = bash(`source "$SNAPSHOT"; declare -F | cut -d' ' -f3 | sort | tr '\\n' ' '`).stdout.trim()
    // javac 不在这份函数文件里：它来自 java-tools.sh（项目 JDK），测在 test-project-deps.mjs。
    assert.equal(names, 'aapt2 apksigner d8 zc zcode_build_cli')
    // 带选项的参数原样送到 cli.mjs（这正是不能把它们做成 PATH 里的程序的原因）。
    const forwarded = bash(`source "$SNAPSHOT"; zc build demo --id com.x`)
    assert.equal(forwarded.status, 0)
    assert.deepEqual(forwarded.stdout.trim().split('\n').map((l) => JSON.parse(l)), [['zc', 'build', 'demo', '--id', 'com.x']])
    // 不在工具环境里（变量没设）：说清楚，返回 127。
    const outsideErr = spawnSync('bash', ['--norc', '--noprofile', '-c', `source "${snapshot}"; zc --help`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } })
    assert.equal(outsideErr.status, 127)
    assert.match(outsideErr.stderr, /ZCODE_BUILD_TOOLS_CLI/)
  })

  await test('zc init --gradle：Kotlin + Compose 工程模板（版本钉死、compileSdk 35、不生成 wrapper）', () => {
    const dir = path.join(root, 'proj', 'gradle-app')
    const made = scaffoldGradle(dir, { name: '演示', id: 'com.example.demo' })
    assert.equal(made.config.build, 'gradle')
    assert.equal(made.config.targetSdk, 35)
    for (const file of made.files) assert.ok(exists(path.join(dir, file)), file)
    // 模板里不生成 Gradle wrapper（手机上用 gradle 命令，gradlew 的脚本执行不了）。
    assert.ok(!exists(path.join(dir, 'gradlew')) && !exists(path.join(dir, 'gradle', 'wrapper')))
    const rootBuild = read(path.join(dir, 'build.gradle.kts'))
    for (const pinned of ['com.android.application") version "8.7.3"', 'org.jetbrains.kotlin.android") version "2.0.21"', 'org.jetbrains.kotlin.plugin.compose") version "2.0.21"']) {
      assert.ok(rootBuild.includes(pinned), `根 build.gradle.kts 里缺 ${pinned}`)
    }
    const appBuild = read(path.join(dir, 'app', 'build.gradle.kts'))
    for (const pinned of ['namespace = "com.example.demo"', 'compileSdk = 35', 'targetSdk = 35', 'minSdk = 24', 'compose = true', 'compose-bom:2024.12.01', 'activity-compose:1.9.3', 'jvmTarget = "11"']) {
      assert.ok(appBuild.includes(pinned), `app/build.gradle.kts 里缺 ${pinned}`)
    }
    // gradle.properties 里不能写 org.gradle.jvmargs：堆多大要看设备，由 gradle 命令按内存预算在命令行上给
    // （engine/java-tools.mjs）；写在模板里不生效，只会误导人。
    assert.ok(!read(path.join(dir, 'gradle.properties')).includes('org.gradle.jvmargs'))
    assert.match(read(path.join(dir, 'settings.gradle.kts')), /include\(":app"\)/)
    assert.match(read(path.join(dir, 'app', 'src', 'main', 'AndroidManifest.xml')), /android:name="\.MainActivity"/)
    const activity = read(path.join(dir, 'app', 'src', 'main', 'java', 'com', 'example', 'demo', 'MainActivity.kt'))
    assert.match(activity, /^package com\.example\.demo/)
    assert.match(activity, /setContent \{/)
    assert.match(read(path.join(dir, 'zc.json')), /"build": "gradle"/)
    // 已经有工程时不覆盖。
    assert.throws(() => scaffoldGradle(dir, {}), /里已经有工程了/)
    assert.equal(scaffoldGradle(dir, { force: true }).config.id, 'com.example.gradleapp', 'force 时按目录名算包名')
  })

  await test('zc init --gradle / zc build：Gradle 工程不能用 zc build，消息里告诉用 gradle', async () => {
    const dir = path.join(root, 'proj', 'gradle-cli')
    const env = fakeEnv(path.join(root, 'env-gradle-cli'))
    const stderr = process.stderr.write
    process.stderr.write = () => true
    try {
      assert.equal(await cli.run(['zc', 'init', dir, '--gradle', '--id', 'com.example.cli'], { env, runners: fakeRunners().runners }), 0)
      assert.ok(exists(path.join(dir, 'app', 'build.gradle.kts')))
      await assert.rejects(cli.run(['zc', 'build', dir], { env, runners: fakeRunners().runners }), (error) => {
        assert.match(error.message, /Gradle 工程/)
        assert.match(error.message, /gradle assembleDebug/)
        return true
      })
    } finally {
      process.stderr.write = stderr
    }
  })

  await test('zc doctor：JDK 里的三个链接、SDK 骨架、骨架里的 aapt2、改道镜像、内存预算都查到了', async () => {
    const projectDir = path.join(root, 'proj', 'doctor')
    scaffold(projectDir, { name: 'Doctor' })
    const env = fakeEnv(path.join(root, 'env-doctor'))
    // 假的 JDK：release + bin/ 里三个指向安装库目录启动器的链接（和真机上 java-tools.sh 刷出来的形状一样）。
    const jdk = path.join(root, 'doctor-jdk')
    mkdir(jdk, 'bin')
    write(path.join(jdk, 'release'), 'JAVA_VERSION="17.0.21.1"\n')
    mkdir(path.join(env.ZCODE_NATIVE_DIR))
    write(path.join(env.ZCODE_NATIVE_DIR, 'libzcjava.so'), 'launcher')
    write(path.join(env.ZCODE_NATIVE_DIR, 'libaapt2.so'), 'aapt2')
    for (const tool of ['javac', 'jmod', 'jlink']) fs.symlinkSync(path.join(env.ZCODE_NATIVE_DIR, 'libzcjava.so'), path.join(jdk, 'bin', tool))
    // 真的按模板拼一份 SDK 骨架（开发机上有 android/prebuilts，和 App 里同一个函数）。
    const sdk = path.join(root, 'doctor-sdk')
    // 骨架要的两个真文件也在安装包的构建工具目录里（App 里就是 files/build-tools/<版本>/ 下这两个）。
    for (const name of ['core-lambda-stubs.jar', 'core-for-system-modules.jar']) {
      fs.copyFileSync(path.join(engineDir, '..', 'android', 'prebuilts', 'build-tools', name), path.join(env.ZCODE_BUILD_TOOLS_DIR, name))
    }
    const projectDeps = await import(pathToFileURL(path.join(engineDir, 'project-deps.mjs')).href)
    projectDeps.buildSdkSkeleton({ dep: projectDeps.depById('android-sdk'), stageDir: sdk, env, log: () => {} })
    const home = path.join(root, 'doctor-home')
    const env2 = { ...env, ZCODE_JDK_HOME: jdk, ZCODE_ANDROID_SDK_HOME: sdk, ZCODE_ENGINE_DIR: engineDir, ZCODE_PROJECT_DIR: projectDir, HOME: home }
    const { calls, runners } = fakeRunners()
    const out = []
    const stderr = process.stderr.write
    process.stderr.write = (chunk) => { out.push(String(chunk)); return true }
    let status
    try {
      status = await cli.run(['zc', 'doctor'], { env: env2, runners })
    } finally {
      process.stderr.write = stderr
    }
    const text = out.join('')
    assert.equal(status, 0, text)
    for (const name of ['aapt2', 'javac（JDK）', 'd8', 'apksigner', 'JDK 里的 javac / jmod / jlink', '安卓 SDK 骨架', 'aapt2（骨架里的链接）', 'Gradle 改道镜像', '内存预算']) {
      assert.ok(text.includes(`✓ ${name}`), `doctor 里少了「${name}」这一项：\n${text}`)
    }
    // 骨架里的 aapt2 是用那个链接跑的（不是安装库里的 libaapt2.so），内存预算问的是启动器。
    assert.ok(calls.some((c) => c[0] === 'aapt2Link' && c[1] === path.join(sdk, 'aapt2')), '要跑骨架里那个叫 aapt2 的链接')
    assert.ok(calls.some((c) => c[0] === 'budget'), '内存预算要让启动器算')
    assert.match(text, /给 Gradle 的堆会定成 1536 MB/, text)
    // 骨架里的东西缺了：doctor 报出来（链接断了会由 ensureSdk 重指，文件缺了要重拼）。
    fs.rmSync(path.join(sdk, 'platforms', 'android-35', 'build.prop'))
    const broken = []
    process.stderr.write = (chunk) => { broken.push(String(chunk)); return true }
    try {
      status = await cli.run(['zc', 'doctor'], { env: env2, runners: fakeRunners().runners })
    } finally {
      process.stderr.write = stderr
    }
    assert.equal(status, 1)
    assert.match(broken.join(''), /✗ 安卓 SDK 骨架/)
    // 链接断着的时候 ensureSdk 也会重拼（ZCODE_ANDROID_SDK_HOME 只是给测试用的近路，这里换个空的看看会去问安装器）。
    const noSdk = { ...env2, ZCODE_ANDROID_SDK_HOME: '', ZCODE_ENGINE_DIR: path.join(root, 'no-engine') }
    const failed = []
    process.stderr.write = (chunk) => { failed.push(String(chunk)); return true }
    try {
      status = await cli.run(['zc', 'doctor'], { env: noSdk, runners: fakeRunners().runners })
    } finally {
      process.stderr.write = stderr
    }
    assert.equal(status, 1)
    assert.match(failed.join(''), /引擎没有装好|找不到/, '没有引擎目录时要说明装不了')
  })

  console.log(`ok：${passed} 组检查全部通过`)
}

main()
  .catch((error) => {
    console.error(error && error.stack ? error.stack : error)
    process.exitCode = 1
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }))
