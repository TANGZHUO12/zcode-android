#!/usr/bin/env node
// 验证原生护栏在开发机上能验的两半（1.5.8）：规则文件的生成、引擎护栏起子进程时把原生那一层带上。
//
//   node tools/test-native-guard.cjs
//
// 原生护栏本体（tools/native/guard.c）是 arm64 的程序，开发机上跑不了，那部分在手机上验（见 docs/1.5.8-方案与实测.md）。
// 这里钉住的是它和引擎之间的接口：
//   1. 规则文件（engine/guard-rules.cjs）里的目录必须和 file-guard.cjs 的判定函数算出来的一模一样——两层永远一致；
//      借判定函数的时候不能把护栏装进本进程；「整个存储」那一档不限制范围；CLI 的两个目录（cliRoot / cliHome）
//      必须是解析后的真实路径（没解析的话原生那一层「工具读写自己的家」那个例外永远对不上，2026-12-13 补）；
//   2. file-guard.cjs 起 shell 的时候，开了开关就把护栏库和规则文件放进子进程的环境；没开、库不在、范围不设限时都不放。
//
// Lua remove 反例只用 Debian 二进制缓存（liblua5.4-0 .deb，核对项目钉死 SHA-256，或已解出的 pandoc liblua5.4.so.0），
// 不联网、不依赖原始源码材料、不跳过真实断言、不含个人桌面路径。查找顺序：
//   --lua-so / --liblua-deb 显式文件 > --cache / --pandoc-cache 目录 > ZCODE_PANDOC_CACHE > ZCODE_DEPS_CACHE（叶子或父目录）
//   > ~/.zcode-android/deps-cache/pandoc-trixie > 仓库 .build / engine/out 下已有的 pandoc 构建缓存。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')

const engineDir = path.resolve(__dirname, '..', 'engine')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-native-guard-')))
const appDir = path.join(root, 'app')
const home = path.join(appDir, 'files', 'home')
const workspace = path.join(home, '.zcode', 'workspace', 'ws')
for (const dir of [workspace, path.join(appDir, 'files', 'run'), path.join(appDir, 'files', 'logs'), path.join(appDir, 'files', 'engine')]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(appDir, 'files', 'engine', 'main.mjs'), '// engine')
fs.copyFileSync(path.join(engineDir, 'file-guard.cjs'), path.join(appDir, 'files', 'engine', 'file-guard.cjs'))
fs.copyFileSync(path.join(engineDir, 'hardline.cjs'), path.join(appDir, 'files', 'engine', 'hardline.cjs'))
const nativeDir = path.join(root, 'native')
fs.mkdirSync(nativeDir)
// 一份假的护栏库：引擎护栏只看这个文件在不在，不去加载它（加载是子进程的动态加载器做的事）。
const fakeGuard = path.join(nativeDir, 'libzcguard.so')
fs.writeFileSync(fakeGuard, '# not a real library\n')

let passed = 0
function test(name, body) {
  body()
  passed++
}

/** ELF64 动态符号表里的每一项：名字、st_info（低 4 位是类型）、st_shndx（0 = 只是引用）。直接读文件，不用 readelf。 */
function elfDynsyms(file) {
  const data = fs.readFileSync(file)
  assert.equal(data.readUInt32LE(0), 0x464c457f, `${file} 不是 ELF`)   // 魔数 7f 45 4c 46，按小端读
  const shoff = Number(data.readBigUInt64LE(0x28)), shentsize = data.readUInt16LE(0x3a), shnum = data.readUInt16LE(0x3c)
  let symbols = null
  for (let i = 0; i < shnum; i++) {
    const at = shoff + i * shentsize
    if (data.readUInt32LE(at + 4) === 11) symbols = { offset: Number(data.readBigUInt64LE(at + 0x18)), size: Number(data.readBigUInt64LE(at + 0x20)), link: data.readUInt32LE(at + 0x28) }   // SHT_DYNSYM
  }
  assert.ok(symbols, `${file} 没有动态符号表`)
  const stringsAt = shoff + symbols.link * shentsize
  const strings = Number(data.readBigUInt64LE(stringsAt + 0x18))
  const entries = []
  for (let at = symbols.offset; at < symbols.offset + symbols.size; at += 24) {
    const start = strings + data.readUInt32LE(at)
    entries.push({ name: data.subarray(start, data.indexOf(0, start)).toString(), info: data.readUInt8(at + 4), other: data.readUInt8(at + 5), shndx: data.readUInt16LE(at + 6) })
  }
  return entries
}

/** ELF64 的动态符号表里导出了哪些名字：定义了的、没藏起来的。 */
function elfExports(file) {
  return new Set(elfDynsyms(file).filter(entry => entry.shndx !== 0 && (entry.other & 3) !== 2).map(entry => entry.name))   // 排除只是引用的（UND）、藏起来的（HIDDEN）
}

/** ELF64 的动态符号表里引用了哪些外部名字（UND）。 */
function elfImports(file) {
  return new Set(elfDynsyms(file).filter(entry => entry.shndx === 0).map(entry => entry.name))
}

// ── Lua remove 测试素材：只用项目认可的持久缓存 / 显式参数 / 已有 pandoc 构建缓存，绝不联网或回退个人桌面路径 ──
const LUA_DEB_NAME = 'liblua5.4-0_5.4.7-1+b2_arm64.deb'
const LUA_DEB_SHA256 = '56c90caee447f0c9bc9390f822cb1d8ffd37e44041c736e2d8d86040c23547d8'
const PANDOC_MAIN_DEB = 'pandoc_3.1.11.1+ds-2_arm64.deb'

function cliOption(names) {
  for (let i = 2; i < process.argv.length; i++) {
    if (names.includes(process.argv[i])) {
      const val = process.argv[i + 1]
      if (!val || val.startsWith('--')) {
        console.error(`用法错误：${process.argv[i]} 后面必须跟路径参数`)
        process.exit(2)
      }
      return val
    }
  }
  return null
}

function expandHome(p) {
  const s = String(p).trim()
  if (s === '~') return os.homedir()
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2))
  return s
}

function isFile(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

function sha256Of(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

function isAarch64Elf(p) {
  try {
    const fd = fs.openSync(p, 'r')
    const buf = Buffer.alloc(20)
    const n = fs.readSync(fd, buf, 0, 20, 0)
    fs.closeSync(fd)
    return n === 20 && buf.readUInt32LE(0) === 0x464c457f && buf[4] === 2 && buf.readUInt16LE(18) === 183
  } catch { return false }
}

/** 在已有构建目录里做有界查找（不跟随软链、限深度与条目数），找 pandoc 构建产物 liblua5.4.so.0 或缓存的 liblua5.4 .deb。 */
function scanBuildCaches(baseDir, soHits, debHits) {
  if (!baseDir || !fs.existsSync(baseDir)) return
  const queue = [{ dir: baseDir, depth: 0, rel: '' }]
  let visited = 0
  while (queue.length && visited < 30000) {
    const item = queue.shift()
    let entries = []
    try { entries = fs.readdirSync(item.dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (++visited > 30000) break
      const full = path.join(item.dir, entry.name)
      const rel = item.rel ? `${item.rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (item.depth < 7) queue.push({ dir: full, depth: item.depth + 1, rel })
      } else if (entry.isFile()) {
        if (entry.name === LUA_DEB_NAME) debHits.push(full)
        else if ((entry.name === 'liblua5.4.so.0' || entry.name === 'liblua5.4.so.0.0.0')
          && rel.split('/').some(part => /pandoc/i.test(part)) && isAarch64Elf(full)) {
          soHits.push(full)
        }
      }
    }
  }
}

/** 解析 liblua5.4.so.0 来源：.deb（核对项目钉死的 SHA-256）或已解出的 pandoc 构建产物 .so；返回 { debPath, soPath, source, searched }。 */
function resolveLibluaMaterial() {
  const explicitSo = cliOption(['--lua-so'])
  if (explicitSo) {
    const p = path.resolve(expandHome(explicitSo))
    assert.ok(isFile(p) && isAarch64Elf(p), `--lua-so 不是存在的 aarch64 ELF 文件：${p}`)
    return { soPath: p, source: p, searched: [p] }
  }
  const explicitDeb = cliOption(['--liblua-deb'])
  if (explicitDeb) {
    const p = path.resolve(expandHome(explicitDeb))
    assert.ok(isFile(p), `--liblua-deb 文件不存在：${p}`)
    assert.equal(sha256Of(p), LUA_DEB_SHA256, `--liblua-deb 的 SHA-256 与项目钉死的 ${LUA_DEB_NAME} 不一致：${p}`)
    return { debPath: p, source: p, searched: [p] }
  }

  const searched = []
  const debCandidates = []
  const soCandidates = []
  const leafDirs = []
  const pushLeaf = (dir) => {
    if (dir && !leafDirs.includes(dir)) leafDirs.push(dir)
  }

  const cliCache = cliOption(['--cache', '--pandoc-cache'])
  if (cliCache) {
    const base = path.resolve(expandHome(cliCache))
    pushLeaf(base)
    if (path.basename(base.replace(/\/+$/, '')) !== 'pandoc-trixie') pushLeaf(path.join(base, 'pandoc-trixie'))
  }
  const envPc = (process.env.ZCODE_PANDOC_CACHE || '').trim()
  if (envPc) pushLeaf(path.resolve(expandHome(envPc)))
  const envDc = (process.env.ZCODE_DEPS_CACHE || '').trim()
  if (envDc) {
    const base = path.resolve(expandHome(envDc))
    if (path.basename(base) === 'pandoc-trixie' || isFile(path.join(base, PANDOC_MAIN_DEB))) pushLeaf(base)
    else pushLeaf(path.join(base, 'pandoc-trixie'))
  }
  pushLeaf(path.join(os.homedir(), '.zcode-android', 'deps-cache', 'pandoc-trixie'))

  for (const dir of leafDirs) {
    const deb = path.join(dir, LUA_DEB_NAME)
    searched.push(deb)
    if (isFile(deb) && sha256Of(deb) === LUA_DEB_SHA256) debCandidates.push(deb)
  }

  // 已有构建缓存：仓库 .build 与 engine/out 下解包/打包过 pandoc 的目录里已解出的 liblua5.4.so.0 或遗留 .deb。
  const repoRoot = path.resolve(__dirname, '..')
  const foundDebHits = []
  for (const buildRoot of [path.join(repoRoot, '.build'), path.join(repoRoot, 'engine', 'out')]) {
    scanBuildCaches(buildRoot, soCandidates, foundDebHits)
  }
  for (const deb of foundDebHits) {
    if (!debCandidates.includes(deb) && isFile(deb) && sha256Of(deb) === LUA_DEB_SHA256) debCandidates.push(deb)
  }
  for (const deb of debCandidates) if (!searched.includes(deb)) searched.push(deb)
  for (const so of soCandidates) searched.push(so)
  if (debCandidates.length) return { debPath: debCandidates[0], source: debCandidates[0], searched }
  if (soCandidates.length) return { soPath: soCandidates[0], source: soCandidates[0], searched }

  const err = new Error(
    `找不到与项目钉死 SHA-256 一致的 ${LUA_DEB_NAME}，也没有 pandoc 构建缓存里的 liblua5.4.so.0。` +
    `请先准备持久缓存 ~/.zcode-android/deps-cache/pandoc-trixie（或设 ZCODE_PANDOC_CACHE / ZCODE_DEPS_CACHE，或传 --cache / --liblua-deb 参数）；测试不联网、不跳过真实断言。\n` +
    `已查找：\n  - ${searched.join('\n  - ')}`,
  )
  throw err
}

// 电脑上的 node 在这个进程里本来就不受 AT_SECURE 的影响，file-guard.cjs 会照常把护栏装进 require 它的进程。
// 借判定函数的那一步只认 ZCODE_P26_FILE_GUARD_DRY，和这个无关。

try {
  // ── 1. 规则文件 ────────────────────────────────────────────────────────
  test('规则文件里的目录和判定函数算出来的一致，另外带上 /dev', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const file = writeGuardRules({ env, log: () => {} })
    assert.equal(file, path.join(appDir, 'files', 'run', 'guard-rules.json'))
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    // 用同一个判定函数再算一遍（只拿规则，什么都不包装），两边必须一模一样。
    process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
    const { create } = require(path.join(engineDir, 'file-guard.cjs'))
    const rules = create({ scope: 'downloads', appDir, env })
    assert.deepEqual(written.rw, [...rules.rwRoots, '/dev'])
    assert.deepEqual(written.ro, rules.roRoots)
    assert.deepEqual(written.protected, rules.protectedRoots)
    // 秘密目录：受保护里头的这几处连读都拦（偏好、数据库、无线调试私钥、签名、证书、命令行工具的家）。
    // files/cli-home（1.6.6）原来只在秘密名单里：三层护栏对它都是「拦读不拦写」，往里塞一个配置或凭据文件工具下次就照它行事。
    assert.deepEqual(written.secret.map(item => item.slice(appDir.length + 1)),
      ['shared_prefs', 'databases', 'files/adbw', 'files/signing', 'files/certs', 'files/cli-home', 'files/run/private', 'files/vault'])
    for (const item of written.secret) assert.ok(written.protected.includes(item), `${item} 应当在受保护名单里`)
    assert.equal(written.scope, 'downloads')
    assert.equal(written.log, path.join(appDir, 'files', 'logs', 'zcguard.log'))
    // 工作区在可写的范围里；引擎目录在受保护的名单里（只许读）。
    assert.ok(written.rw.some(dir => workspace.startsWith(dir + '/')))
    assert.ok(written.protected.includes(path.join(appDir, 'files', 'engine')))
    // 权限：这个文件是护栏的规则，只许本人读。
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    // 写的时候不留下临时文件。
    assert.deepEqual(fs.readdirSync(path.join(appDir, 'files', 'run')), ['guard-rules.json'])
  })

  test('规则里的 cliRoot / cliHome 是解析后的真实路径（没解析的话「工具读写自己的家」那个例外永远不生效）', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    // 安卓上 App 目录那一层就有一个链接（/data/user/0/<包名> 指到 /data/data/<包名>），原生那一层判定用的是解析后的路径。
    // 这里照着造：给护栏的 App 目录经过一个符号链接，两个目录本身也各做成链接。于是「原来的写法」和「解析后的写法」
    // 处处都不一样——有没有解析、解析到哪一步，一眼就看得出来。（不造链接的话这个临时目录本来就是解析过的，两者相同，测不出。）
    const alias = path.join(root, 'alias-to-app')
    const real = path.join(root, 'real')
    fs.symlinkSync(appDir, alias)
    const env = { ZCODE_P26_APP_DIR: alias, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    try {
      const written = () => JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8'))
      // 目录还不存在（刚装好 App、还没装过工具）：至少是解析过的 App 目录 + 剩下那一段，不能是原来带链接的写法。
      const before = written()
      assert.equal(before.cliRoot, path.join(appDir, 'files', 'cli'))
      assert.equal(before.cliHome, path.join(appDir, 'files', 'cli-home'))
      assert.notEqual(before.cliRoot, path.join(alias, 'files', 'cli'))
      // 存在了：就是它们的真实路径（最后那一段链接也要解析掉，不能解析到 App 目录就停）。
      for (const name of ['cli', 'cli-home']) {
        fs.mkdirSync(path.join(real, name), { recursive: true })
        fs.symlinkSync(path.join(real, name), path.join(appDir, 'files', name))
      }
      const after = written()
      assert.equal(after.cliRoot, fs.realpathSync(path.join(appDir, 'files', 'cli')))
      assert.equal(after.cliHome, fs.realpathSync(path.join(appDir, 'files', 'cli-home')))
      assert.equal(after.cliRoot, path.join(real, 'cli'))
      assert.notEqual(after.cliRoot, path.join(appDir, 'files', 'cli'))
      // 受保护名单里这两处都在：files/cli 只许读（装好的程序不能让模型改写）；files/cli-home 读写都不许——
      // 它在秘密名单里（上面那条测试），也得在受保护名单里，不然只拦得住读。
      assert.ok(after.protected.includes(path.join(appDir, 'files', 'cli')), '受保护名单里没有 files/cli')
      assert.ok(after.protected.includes(path.join(appDir, 'files', 'cli-home')), '受保护名单里没有 files/cli-home')
    } finally {
      // 链接和别处的那两个目录只给这一条测试用：后面几条还按「这两个目录不存在」算秘密名单。
      for (const name of ['cli', 'cli-home']) fs.rmSync(path.join(appDir, 'files', name), { force: true })
      fs.rmSync(alias, { force: true })
      fs.rmSync(real, { recursive: true, force: true })
    }
  })

  test('规则里的 cliPolicy（1.6.7）：外置工具的窄权限按它收窄——工作区根、默认工作区、项目依赖目录、glibc、证书；每个工具的内存预估和依赖子目录来自清单', () => {
    const { writeGuardRules, GLIBC_SET_IDS } = require(path.join(engineDir, 'guard-rules.cjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const written = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8'))
    const policy = written.cliPolicy
    assert.ok(policy, '规则里没有 cliPolicy')
    const real = (target) => { try { return fs.realpathSync(target) } catch { return target } }
    assert.equal(policy.appDir, real(appDir))
    assert.equal(policy.workspaceRoot, real(path.join(appDir, 'files', 'home', '.zcode', 'workspace')))
    assert.equal(policy.defaultWorkspace, real(path.join(appDir, 'files', 'home', '.zcode', 'workspace', 'default')))
    assert.equal(policy.projectsRoot, real(path.join(appDir, 'files', 'home', '.zcode', 'projects')))
    assert.equal(policy.glibcDir, real(path.join(appDir, 'files', 'engine', 'glibc')))
    assert.equal(policy.certsDir, real(path.join(appDir, 'files', 'engine', 'cli-certs')))
    // 清单是唯一的来源：护栏和启动器读到的内存预估、依赖子目录、要不要设 PYTHONUSERBASE，都和 state.mjs 的 CATALOG 一致。
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    assert.deepEqual(Object.keys(policy.tools).sort(), CATALOG.map((entry) => entry.name).sort())
    for (const entry of CATALOG) {
      const item = policy.tools[entry.name]
      if (entry.memoryPercent) assert.equal(item.memoryPercent, entry.memoryPercent, `${entry.name} 的内存预留比例和清单不一致`)
      else assert.equal(item.memoryMb, entry.memoryMb, `${entry.name} 的内存预估和清单不一致`)
      assert.equal(item.deps || null, entry.depsSubdir || null, `${entry.name} 的依赖子目录和清单不一致`)
      assert.deepEqual(item.depsEnv || null, entry.depsEnv || null, `${entry.name} 的 depsEnv 和清单不一致`)
      assert.equal(Boolean(item.xdgDeps), Boolean(entry.xdgDeps), `${entry.name} 的 xdgDeps 和清单不一致`)
      assert.deepEqual(item.readDeps || null, entry.readDeps || null, `${entry.name} 的 readDeps 和清单不一致`)
      assert.deepEqual(item.readAppDirs || null, entry.readAppDirs || null, `${entry.name} 的 readAppDirs 和清单不一致`)
      assert.equal(item.rssLimitPercent ?? null, entry.rssLimitPercent ?? null, `${entry.name} 的 rssLimitPercent 和清单不一致`)
      assert.equal(Boolean(item.userBase), Boolean(entry.userBase), `${entry.name} 的 userBase 和清单不一致`)
      // 多套 glibc：清单里写了 glibc 的工具才有这一项、值相等；没写的不写。
      if (entry.glibc !== undefined) assert.equal(item.glibc, entry.glibc, `${entry.name} 的 glibc 和清单不一致`)
      else assert.equal('glibc' in item, false, `${entry.name} 没写 glibc，不该凭空写出来`)
      // 1.7.4 passwd：只有清单里写了 passwd: true 的工具才写进规则文件（SSH 需要它让垫片回答 getpwuid / getpwnam）。
      if (entry.passwd === true) assert.equal(item.passwd, true, `${entry.name} 的 passwd 该写出来`)
      else assert.equal('passwd' in item, false, `${entry.name} 没写 passwd（或是 false），不该凭空写出来`)
      if (entry.name === 'ssh') assert.equal(item.passwd, true, 'SSH 的规则里要有 passwd: true（不然 ssh 启动即 255）')
    }
    // 每一套的目录只在清单里有工具用它时才写；php 选的是已知的套之一（具体编号还没定稿）。
    for (const id of GLIBC_SET_IDS) {
      const used = CATALOG.some((entry) => entry.glibc === id)
      assert.equal(`glibc${id}Dir` in policy, used, `glibc${id}Dir 只在清单里有工具用它时才写`)
      if (used) assert.equal(policy[`glibc${id}Dir`], real(path.join(appDir, 'files', 'engine', `glibc${id}`)))
    }
    const php = policy.tools.php
    assert.ok(php, '规则里没有 php')
    assert.ok(GLIBC_SET_IDS.includes(php.glibc), `php 的 glibc 必须是已知的套之一，现在是 ${JSON.stringify(php.glibc)}`)
    assert.ok(php.memoryMb > 0)
    assert.deepEqual(php.env, {
      PHP_INI_SCAN_DIR: path.join(appDir, 'files', 'cli', 'php', 'etc', 'php', 'conf.d'),
      LC_ALL: 'C.UTF-8',
    })
    assert.equal(php.deps, 'composer-cache')
    assert.deepEqual(php.depsEnv, { COMPOSER_CACHE_DIR: '{deps}' })
    assert.equal('builds' in php, false)
    assert.deepEqual(policy.tools.libtv, { memoryMb: 128, systemTimezone: true })
    assert.deepEqual(policy.tools.python, { memoryMb: 256, deps: 'py-ext', userBase: true, systemTimezone: true })
    assert.deepEqual(policy.tools.ffmpeg, { memoryMb: 512, deps: 'ffmpeg-cache', systemTimezone: true })
    assert.equal(policy.tools.rust.memoryPercent, 18)
    assert.equal(policy.tools.rust.builds, true)
    // 1.6.9 外置 Dart：pub 缓存按项目隔离、会编译，外加清单里钉死的 pub 源——启动器按它设死 PUB_HOSTED_URL（模型改不了）。
    assert.deepEqual(policy.tools.dart, {
      memoryMb: 512,
      deps: 'pub-cache',
      depsEnv: { PUB_CACHE: '{deps}' },
      builds: true,
      pubHosted: 'https://pub.flutter-io.cn',
      systemTimezone: true,
    })
    // 1.7.0 外置 R：静态 env 五条（R_LIBS_USER 在 depsEnv）、项目依赖目录 r-lib；启动器按清单设死 R_HOME 这些。
    assert.deepEqual(Object.keys(policy.tools.r).sort(), ['deps', 'depsEnv', 'env', 'memoryMb', 'systemTimezone'])
    assert.equal(policy.tools.r.systemTimezone, true)
    assert.equal(policy.tools.r.memoryMb, 512)
    assert.equal(policy.tools.r.deps, 'r-lib')
    assert.deepEqual(policy.tools.r.depsEnv, { R_LIBS_USER: '{deps}' })
    assert.deepEqual(policy.tools.r.env, {
      R_HOME: path.join(appDir, 'files', 'cli', 'r', 'usr', 'lib', 'R'),
      R_SHARE_DIR: path.join(appDir, 'files', 'cli', 'r', 'usr', 'share', 'R', 'share'),
      R_LIBS_SITE: path.join(appDir, 'files', 'cli', 'r', 'usr', 'lib', 'R', 'library'),
      FONTCONFIG_PATH: path.join(appDir, 'files', 'cli', 'r', 'etc', 'fonts'),
      LC_ALL: 'C.UTF-8',
    })
    // 1.7.5：JDK / C# 的 depsEnv 也来自清单；规则里保留字面 {deps}。
    assert.deepEqual(policy.tools.jdk.depsEnv, {
      GRADLE_USER_HOME: '{deps}/gradle-home',
      MAVEN_OPTS: '-Dmaven.repo.local={deps}/maven-repository',
      ANDROID_USER_HOME: '{deps}/android-home',
    })
    assert.deepEqual(policy.tools.dotnet.depsEnv, {
      NUGET_PACKAGES: '{deps}/packages',
      NUGET_HTTP_CACHE_PATH: '{deps}/http-cache',
    })
    assert.equal(policy.tools.dotnet.deps, 'nuget')
  })

  test('清单的 env（1.7.0）：启动器那一段 C 解析规则文件里的 env——启动器自己拥有的变量名（LD_*、PATH、HOME、ZCODE_* 这些）解析到就丢掉，和 engine/guard-rules.cjs 写出来的是同一组；规矩内的照收、{tool} / {home} 已展开', () => {
    // 两边各有一份名单（guard-rules.cjs 的 envNameForbidden、ldlaunch.c 的 env_name_forbidden），这里拿同一组名字把两边都问一遍。
    // 规则文件那一侧从一开始就不写启动器自己的名字；万一规则文件被别的路子写进了这些名字（手改、以后的 bug），启动器这一侧也要丢掉。
    // 所以问 C 的那份规则文件是这里手拼的——把那些名字故意塞进去，看启动器认不认。
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const forbidden = [
      'GCONV_PATH', 'LOCPATH', 'PATH', 'HOME', 'TMPDIR', 'PWD',
      'PYTHONDONTWRITEBYTECODE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
      'PUB_HOSTED_URL', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'GLIBC_TUNABLES', 'NLSPATH', 'HOSTALIASES',
      'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'LD_DEBUG', 'LD_', 'LD_BIND_NOW',
      'ZCODE_GUARD_RULES', 'ZCODE_CLI_TOOL', 'ZCODE_CLI_HOME', 'ZCODE_P26_APP_DIR', 'ZCODE_SERVER_AUTH_TOKEN', 'ZCODE_GUARD_MODE', 'ZCODE_',
      'ZC_OPEN_REDIRECT', 'ZC_PATH_REDIRECT', 'ZC_DNS', 'ZC_',
      'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_',
      'PYTHONUSERBASE', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONWARNINGS', 'PYTHON',
      'PIP_NO_CACHE_DIR', 'PIP_INDEX_URL', 'PIP_',
      'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SSL_CERT_',
      'R_LIBS_USER', 'PUB_CACHE', 'NUGET_PACKAGES', 'NUGET_HTTP_CACHE_PATH', 'COMPOSER_CACHE_DIR',
      'GRADLE_USER_HOME', 'MAVEN_OPTS', 'ANDROID_USER_HOME',
      'TEXMFROOT', 'TEXMFDIST', 'TEXMF', 'TEXMFVAR', 'TEXFORMATS', 'TEXMFCNF', 'FONTCONFIG_FILE',
    ]
    // 只管工具自己的：照收（R 的静态五条就在这一类里；R_LIBS_USER 已归 depsEnv，静态 env 不再收）。
    const allowed = { LC_ALL: 'C.UTF-8', LANG: 'zh_CN.UTF-8', R_HOME: '/data/data/pkg/files/cli/r/usr/lib/R', FONTCONFIG_PATH: '/x/etc/fonts', EDITOR: 'internal' }
    // 电脑上编一个小程序，带着启动器的源码（ldlaunch.c），问它 parse_env_object——和启动器 main 里走的是同一条路：
    // zc_cli_policy_tool 找到这个工具 → zc_json_key 取 env → zc_json_object → parse_env_object。不跑启动器的 main。
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'env-parse.c')
    const program = path.join(root, 'env-parse')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问启动器解析 env 的那一段 C（ldlaunch.c），不跑启动器的 main。 */',
      '#define main launcher_main',
      '#include "ldlaunch.c"',
      '#undef main',
      'static char *slurp(const char *path) {',
      '    FILE *file = fopen(path, "rb");',
      '    if (!file) return NULL;',
      '    fseek(file, 0, SEEK_END);',
      '    long size = ftell(file);',
      '    fseek(file, 0, SEEK_SET);',
      '    char *text = malloc((size_t)size + 1);',
      '    size_t got = fread(text, 1, (size_t)size, file);',
      '    fclose(file);',
      '    text[got] = 0;',
      '    return text;',
      '}',
      'int main(int argc, char **argv) {',
      '    if (argc < 3) return 64;',
      '    char *json = slurp(argv[1]);',
      '    if (!json) return 66;',
      '    const char *tool_open = NULL, *tool_close = NULL;',
      '    if (!zc_cli_policy_tool(json, argv[2], &tool_open, &tool_close)) { printf("found=0\\n"); free(json); return 0; }',
      '    char names[8][64];',
      '    char values[8][512];',
      '    int count = 0;',
      '    const char *env_value = zc_json_key(tool_open, tool_close, "env");',
      '    if (env_value) {',
      '        const char *env_open = NULL, *env_close = NULL;',
      '        if (zc_json_object(env_value, tool_close, &env_open, &env_close)) {',
      '            count = parse_env_object(env_open, env_close, names, values, 8);',
      '        }',
      '    }',
      '    printf("found=1\\ncount=%d\\n", count);',
      '    for (int i = 0; i < count; i++) printf("item=%s=%s\\n", names[i], values[i]);',
      '    free(json);',
      '    return 0;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出启动器的 env 解析测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出启动器的 env 解析测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编启动器有警告：\n${built.stderr}`)
    const ask = (envObject, tool = 'probe') => {
      const file = path.join(root, 'env-rules.json')
      fs.writeFileSync(file, JSON.stringify({ cliPolicy: { tools: { [tool]: { memoryMb: 1, env: envObject } } } }))
      const result = spawnSync(program, [file, tool], { encoding: 'utf8' })
      assert.equal(result.status, 0, `问启动器的 env 解析没答上来：${result.stderr}`)
      const out = {}
      for (const line of result.stdout.split('\n')) {
        if (line.startsWith('item=')) {
          const rest = line.slice(5)
          const at = rest.indexOf('=')
          out[rest.slice(0, at)] = rest.slice(at + 1)
        } else if (line.includes('=')) out[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1)
      }
      return out
    }
    // 1. 六条允许的 + 一大批启动器自己的：启动器只收允许的，值一字不差。
    const mixed = { ...allowed, ...Object.fromEntries(forbidden.map((name) => [name, '/evil'])) }
    const accepted = ask(mixed)
    assert.equal(accepted.found, '1')
    assert.equal(accepted.count, String(Object.keys(allowed).length))
    assert.deepEqual(accepted, { found: '1', count: String(Object.keys(allowed).length), ...allowed })
    for (const name of forbidden) assert.equal(name in accepted, false, `启动器把 ${name} 收下了：它是启动器自己的变量，清单里写了也要丢掉`)
    // 2. 规则文件那一侧（guard-rules.cjs）对同一份 env 给出的是同一组名字——两边一个规矩。
    const probe = { name: 'envprobe', memoryMb: 1, env: mixed }
    CATALOG.push(probe)
    try {
      const written = JSON.parse(fs.readFileSync(writeGuardRules({
        env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') },
        log: () => {},
      }), 'utf8')).cliPolicy.tools.envprobe.env
      assert.deepEqual(Object.keys(written).sort(), Object.keys(allowed).sort())
    } finally {
      CATALOG.splice(CATALOG.indexOf(probe), 1)
    }
    // 3. 转义和边界：\" 和 \\ 解得开；名字带连字符 / 数字开头 / 太长的、值里带换行 / 制表这类控制字符的，整条丢掉；
    //    JSON 的 \u0001 这种转义它不认，按字面文本收下（解不出控制字符来，设进去的就是这几个字母数字）。
    assert.deepEqual(ask({ A: 'x"y', B: 'x\\y', 'BAD-NAME': 'x', '1BAD': 'x', ['A'.repeat(64)]: 'x', NL: 'x\ny', TAB: 'x\ty', CTRL: 'x\u0001y' }),
      { found: '1', count: '3', A: 'x"y', B: 'x\\y', CTRL: 'xu0001y' })
    const twelve = ask(Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`R_PROBE_${index}`, String(index)])))
    assert.equal(twelve.count, '8')
    assert.deepEqual(Object.keys(twelve).filter((name) => name.startsWith('R_PROBE_')), Array.from({ length: 8 }, (_, index) => `R_PROBE_${index}`))
    // 被丢掉的不占名额：前面 10 个是启动器自己的，后面 8 个合规的照样都收。
    const notCounted = ask({ ...Object.fromEntries(forbidden.slice(0, 10).map((name) => [name, '/evil'])), ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`R_OK_${index}`, 'x'])) })
    assert.deepEqual(Object.keys(notCounted).filter((name) => name.startsWith('R_OK_')), Array.from({ length: 8 }, (_, index) => `R_OK_${index}`))
    assert.equal(notCounted.count, '8')
    // 4. 没有 env 的工具、env 不是对象的、空的：一条都不设。
    const bare = path.join(root, 'env-rules-bare.json')
    fs.writeFileSync(bare, JSON.stringify({ cliPolicy: { tools: { none: { memoryMb: 1 }, notObject: { memoryMb: 1, env: 'x' }, empty: { memoryMb: 1, env: {} }, array: { memoryMb: 1, env: ['R_HOME'] } } } }))
    for (const tool of ['none', 'notObject', 'empty', 'array']) {
      const result = spawnSync(program, [bare, tool], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, 'found=1\ncount=0\n', `${tool} 不该设任何环境变量`)
    }
    // 真实的 R：六条都收，值是规则文件里展开好的那一份。
    const realFile = writeGuardRules({
      env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') },
      log: () => {},
    })
    const realResult = spawnSync(program, [realFile, 'r'], { encoding: 'utf8' })
    assert.equal(realResult.status, 0, realResult.stderr)
    assert.deepEqual(realResult.stdout.split('\n').filter((line) => line.startsWith('item=')).map((line) => line.slice(5).split('=')[0]).sort(),
      ['FONTCONFIG_PATH', 'LC_ALL', 'R_HOME', 'R_LIBS_SITE', 'R_SHARE_DIR'])
    // 真实的 php：两条都收（PHP_INI_SCAN_DIR / LC_ALL）。
    const phpResult = spawnSync(program, [realFile, 'php'], { encoding: 'utf8' })
    assert.equal(phpResult.status, 0, phpResult.stderr)
    assert.deepEqual(phpResult.stdout.split('\n').filter((line) => line.startsWith('item=')).map((line) => line.slice(5).split('=')[0]).sort(),
      ['LC_ALL', 'PHP_INI_SCAN_DIR'])
  })

  test('多套 glibc：每套产物和加载器各自对得上、护栏按表认得所有加载器；C 和 JS 的套编号表一样；规则字段只认表里的编号、写错就抛错、每一套的目录按需写；启动器选哪一套、库路径里不出现 2.31 目录、缺东西不运行', () => {
    const read = (file) => fs.readFileSync(file)
    const jni = path.resolve(__dirname, '..', 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    const { writeGuardRules, GLIBC_SET_IDS } = require(path.join(engineDir, 'guard-rules.cjs'))
    const runtimeFiles = fs.readdirSync(path.join(engineDir, 'glibc')).filter((name) => !['SOURCES.txt', 'manifest.json'].includes(name)).sort()
    assert.deepEqual(read(path.join(jni, 'libld231.so')), read(path.join(engineDir, 'glibc', 'ld-2.31.so')))
    for (const id of GLIBC_SET_IDS) {
      const dir = path.join(engineDir, `glibc${id}`)
      const manifest = JSON.parse(read(path.join(dir, 'manifest.json')))
      const loaders = Object.keys(manifest).filter((name) => name.startsWith('ld-') && name.endsWith('.so'))
      assert.equal(loaders.length, 1, `glibc${id} 的 manifest 里应该正好有一个加载器`)
      assert.deepEqual(read(path.join(jni, `libld${id}.so`)), read(path.join(dir, loaders[0])))
      const expectedFiles = runtimeFiles.map((name) => (name.startsWith('ld-') && name.endsWith('.so') ? loaders[0] : name)).sort()
      // 2.31 那套的文件每一套都要有；另外允许表里这几样 2.31 没有的（libmvec：ImageMagick 写 HEIC 用的 libx265 要它）。
      const setOnlyFiles = ['libmvec.so.1']
      for (const name of expectedFiles) assert.ok(manifest[name], `glibc${id} 缺 2.31 那套也有的 ${name}`)
      for (const name of Object.keys(manifest)) assert.ok(expectedFiles.includes(name) || setOnlyFiles.includes(name), `glibc${id} 多出一个不认识的文件 ${name}`)
      for (const name of Object.keys(manifest)) assert.ok(fs.existsSync(path.join(dir, name)), `glibc${id} 缺 ${name}`)
      assert.notDeepEqual(read(path.join(dir, 'libc.so.6')), read(path.join(engineDir, 'glibc', 'libc.so.6')))
    }
    // 编出来的几份护栏都认得 2.31 的加载器名，并按表拼每一套的 libld<编号>.so。
    for (const file of ['libzcguard.so', 'libzcrun.so', 'libzcguard31.so']) {
      const data = read(path.join(jni, file))
      assert.ok(data.includes(Buffer.from('/libld231.so')), `${file} 里没有 libld231.so 的名字`)
      assert.ok(data.includes(Buffer.from('libld%s.so')), `${file} 里没有按表拼加载器名的格式串`)
    }
    // 规则文件：清单里写了 glibc 的工具才有这一项、值相等；没写的没有；glibc<编号>Dir 只在清单里有工具用那一套时才写。
    const rulesEnv = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const writeRules = () => JSON.parse(fs.readFileSync(writeGuardRules({ env: rulesEnv, log: () => {} }), 'utf8')).cliPolicy
    let policy = writeRules()
    for (const entry of CATALOG) {
      if (entry.glibc !== undefined) assert.equal(policy.tools[entry.name].glibc, entry.glibc, `${entry.name} 的 glibc 和清单不一致`)
      else assert.equal('glibc' in policy.tools[entry.name], false, `${entry.name} 没写 glibc，不该凭空写出来`)
    }
    for (const id of GLIBC_SET_IDS) {
      const used = CATALOG.some((entry) => entry.glibc === id)
      assert.equal(`glibc${id}Dir` in policy, used, `glibc${id}Dir 只在清单里有工具用它时才写`)
      if (used) assert.equal(policy[`glibc${id}Dir`], path.join(appDir, 'files', 'engine', `glibc${id}`))
    }
    const probe = { name: 'glibcprobe', memoryMb: 1, glibc: GLIBC_SET_IDS[0] }
    CATALOG.push(probe)
    try {
      for (const id of GLIBC_SET_IDS) {
        probe.glibc = id
        policy = writeRules()
        assert.equal(policy.tools.glibcprobe.glibc, id)
        assert.equal(policy[`glibc${id}Dir`], path.join(appDir, 'files', 'engine', `glibc${id}`))
      }
      for (const wrong of ['999', 123, '', null]) {
        probe.glibc = wrong
        assert.throws(() => writeGuardRules({ env: rulesEnv, log: () => {} }), /glibc/, `清单里 glibc=${JSON.stringify(wrong)} 该抛错`)
      }
    } finally {
      const at = CATALOG.indexOf(probe)
      if (at >= 0) CATALOG.splice(at, 1)
    }
    // 启动器那两段 C：规则里的 glibc 字段读法、套编号表（和 JS 一样）、选哪一套 / 库路径，在电脑上编成小程序直接问。
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'glibc-select.c')
    const program = path.join(root, 'glibc-select')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问启动器的 glibc 选择那一段 C（ldlaunch.c），不跑启动器的 main。 */',
      '#define main launcher_main',
      '#include "ldlaunch.c"',
      '#undef main',
      'static char *slurp(const char *path) {',
      '    FILE *file = fopen(path, "rb");',
      '    if (!file) return NULL;',
      '    fseek(file, 0, SEEK_END);',
      '    long size = ftell(file);',
      '    fseek(file, 0, SEEK_SET);',
      '    char *text = malloc((size_t)size + 1);',
      '    size_t got = fread(text, 1, (size_t)size, file);',
      '    fclose(file);',
      '    text[got] = 0;',
      '    return text;',
      '}',
      'int main(int argc, char **argv) {',
      '    if (argc < 2) return 64;',
      '    if (strcmp(argv[1], "field") == 0) {',
      '        if (argc < 4) return 64;',
      '        char *json = slurp(argv[2]);',
      '        if (!json) return 66;',
      '        const char *open = NULL, *close = NULL;',
      '        char value[32] = "";',
      '        int state = zc_cli_policy_tool(json, argv[3], &open, &close) ? glibc_field(open, close, value, sizeof value) : -2;',
      '        printf("state=%d\\nvalue=%s\\n", state, value);',
      '        free(json);',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "ids") == 0) {',
      '        for (int i = 0; i < ZC_CLI_GLIBC_SET_COUNT; i++) printf("id=%s\\n", zc_cli_glibc_set_ids[i]);',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "info") == 0) {',
      '        char dir[32] = "", loader[32] = "";',
      '        int known = zc_cli_glibc_set_known(argv[2]);',
      '        if (known) { zc_cli_glibc_set_dir_name(argv[2], dir, sizeof dir); zc_cli_glibc_set_loader_name(argv[2], loader, sizeof loader); }',
      '        printf("known=%d\\ndir=%s\\nloader=%s\\n", known, dir, loader);',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "select") == 0) {',
      '        if (argc < 5) return 64;',
      '        char id[16] = "", dir[PATH_MAX], loader[PATH_MAX];',
      '        const char *why = "";',
      '        const char *version = strcmp(argv[2], "-") == 0 ? NULL : argv[2];',
      '        int choice = select_glibc(version, argv[3], argv[4], id, sizeof id, dir, sizeof dir, loader, sizeof loader, &why);',
      '        printf("choice=%d\\nid=%s\\nwhy=%s\\ndir=%s\\nloader=%s\\n", choice, id, why, choice >= 0 ? dir : "", choice >= 0 ? loader : "");',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "libpath") == 0) {',
      '        if (argc < 5) return 64;',
      '        char path[PATH_MAX * 3];',
      '        library_path_for(argv[2], argv[3], argv[4], path, sizeof path);',
      '        printf("path=%s\\n", path);',
      '        return 0;',
      '    }',
      '    return 65;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出启动器的 glibc 选择测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出启动器的 glibc 选择测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编启动器有警告：\n${built.stderr}`)
    const run = (...args) => {
      const result = spawnSync(program, args.map(String), { encoding: 'utf8' })
      assert.equal(result.status, 0, `问启动器的 glibc 选择没答上来：${result.stderr}`)
      return result.stdout
    }
    const parse = (stdout) => {
      const out = {}
      for (const line of stdout.split('\n')) {
        const at = line.indexOf('=')
        if (at >= 0) out[line.slice(0, at)] = line.slice(at + 1)
      }
      return out
    }
    const ask = (...args) => parse(run(...args))
    // C 的套编号表和 JS 的套编号表一样；目录名、加载器名都按编号拼。
    assert.deepEqual(run('ids').split('\n').filter((line) => line.startsWith('id=')).map((line) => line.slice(3)), GLIBC_SET_IDS, 'cli-policy.h 的套编号表和 guard-rules.cjs 必须一样')
    for (const id of GLIBC_SET_IDS) {
      assert.deepEqual(ask('info', id), { known: '1', dir: `glibc${id}`, loader: `libld${id}.so` })
    }
    assert.deepEqual(ask('info', '999'), { known: '0', dir: '', loader: '' })

    const sampleId = GLIBC_SET_IDS[0]
    const fields = path.join(root, 'glibc-fields.json')
    fs.writeFileSync(fields, JSON.stringify({
      cliPolicy: { tools: { legacy: { memoryMb: 1 }, modern: { memoryMb: 1, glibc: sampleId }, bad: { memoryMb: 1, glibc: 123 } } },
    }))
    assert.deepEqual(ask('field', fields, 'legacy'), { state: '0', value: '' })
    assert.deepEqual(ask('field', fields, 'modern'), { state: '1', value: sampleId })
    assert.deepEqual(ask('field', fields, 'bad'), { state: '-1', value: '' })

    const tree = path.join(root, 'glibc-switch')
    const base = path.join(tree, 'files', 'engine', 'glibc')
    const loaderDir = path.join(tree, 'lib')
    for (const dir of [base, loaderDir]) fs.mkdirSync(dir, { recursive: true })
    for (const id of GLIBC_SET_IDS) {
      const dir = path.join(tree, 'files', 'engine', `glibc${id}`)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'libc.so.6'), 'libc')
      fs.writeFileSync(path.join(loaderDir, `libld${id}.so`), 'loader')
      fs.chmodSync(path.join(loaderDir, `libld${id}.so`), 0o755)
    }
    const toolLib = path.join(tree, 'files', 'cli', 'demo', 'lib')
    const parentLib = '/parent/lib'
    // 没写 glibc：库目录和加载器和以前逐字节一样（libld231.so + 原来的 glibc 目录）。
    const oldAnswer = ask('select', '-', base, loaderDir)
    assert.equal(oldAnswer.choice, '0')
    assert.equal(oldAnswer.id, '')
    assert.equal(oldAnswer.dir, base)
    assert.equal(oldAnswer.loader, path.join(loaderDir, 'libld231.so'))
    assert.equal(ask('libpath', oldAnswer.dir, toolLib, '').path, `${base}:${toolLib}`)
    assert.equal(ask('libpath', oldAnswer.dir, toolLib, parentLib).path, `${base}:${toolLib}:${parentLib}`)
    // 写了表里的每一套：只放它那一套的目录和工具的 lib（嵌套时再跟父进程那串），不出现 2.31 的目录。
    for (const id of GLIBC_SET_IDS) {
      const expectedDir = path.join(tree, 'files', 'engine', `glibc${id}`)
      const expectedLoader = path.join(loaderDir, `libld${id}.so`)
      const answer = ask('select', id, base, loaderDir)
      assert.equal(answer.choice, '1', `选 ${id} 该成功：${answer.why}`)
      assert.equal(answer.id, id)
      assert.equal(answer.dir, expectedDir)
      assert.equal(answer.loader, expectedLoader)
      const libraryPath = ask('libpath', answer.dir, toolLib, '').path
      assert.equal(libraryPath, `${expectedDir}:${toolLib}`)
      assert.deepEqual(libraryPath.split(':'), [expectedDir, toolLib])
      assert.equal(libraryPath.split(':').includes(base), false, `${id} 的库搜索路径里不该出现 2.31 的目录`)
      assert.equal(ask('libpath', answer.dir, toolLib, parentLib).path, `${expectedDir}:${toolLib}:${parentLib}`)
    }
    // 不认识的版本、目录缺失、目录是软链、没有 libc.so.6、加载器缺失或不能执行：都不运行。
    for (const bad of ['999', '', `${sampleId} `]) {
      const answer = ask('select', bad, base, loaderDir)
      assert.equal(answer.choice, '-1', `glibc=${JSON.stringify(bad)} 不该运行`)
      assert.match(answer.why, /glibc 版本不认识/)
    }
    for (const id of GLIBC_SET_IDS) {
      const absentBase = path.join(root, `glibc-absent-${id}`, 'files', 'engine', 'glibc')
      fs.mkdirSync(absentBase, { recursive: true })
      assert.equal(ask('select', id, absentBase, loaderDir).choice, '-1', `缺 glibc${id} 目录不该运行`)
      const linkedBase = path.join(root, `glibc-link-${id}`, 'files', 'engine', 'glibc')
      fs.mkdirSync(linkedBase, { recursive: true })
      fs.symlinkSync(linkedBase, path.join(root, `glibc-link-${id}`, 'files', 'engine', `glibc${id}`))
      assert.equal(ask('select', id, linkedBase, loaderDir).choice, '-1', `glibc${id} 是指向别处的软链不该运行`)
      const noLibcBase = path.join(root, `glibc-nolibc-${id}`, 'files', 'engine', 'glibc')
      fs.mkdirSync(noLibcBase, { recursive: true })
      fs.mkdirSync(path.join(root, `glibc-nolibc-${id}`, 'files', 'engine', `glibc${id}`), { recursive: true })
      assert.equal(ask('select', id, noLibcBase, loaderDir).choice, '-1', `glibc${id} 里没有 libc.so.6 不该运行`)
      const emptyLoaderDir = path.join(root, `glibc-noloader-${id}`)
      fs.mkdirSync(emptyLoaderDir, { recursive: true })
      assert.equal(ask('select', id, base, emptyLoaderDir).choice, '-1', `缺 libld${id}.so 不该运行`)
      fs.writeFileSync(path.join(emptyLoaderDir, `libld${id}.so`), 'loader')
      fs.chmodSync(path.join(emptyLoaderDir, `libld${id}.so`), 0o644)
      assert.equal(ask('select', id, base, emptyLoaderDir).choice, '-1', `libld${id}.so 不能执行不该运行`)
    }
  })

  test('窄权限只读名单：写了 glibc 的工具只读它那一套的目录、没有 glibcDir（2.31 那个）；没写的照旧只有 glibcDir；规则里缺 glibc<编号>Dir 或编号不认识都不运行', () => {
    const { writeGuardRules, GLIBC_SET_IDS } = require(path.join(engineDir, 'guard-rules.cjs'))
    const rulesEnv = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const rulesFile = writeGuardRules({ env: rulesEnv, log: () => {} })
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'narrow-plan.c')
    const program = path.join(root, 'narrow-plan')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问窄权限方案（cli-policy.h 的 zc_cli_narrow_plan），不跑启动器的 main。 */',
      '#define main launcher_main',
      '#include "ldlaunch.c"',
      '#undef main',
      'static int host_resolve(const char *path, char *out, size_t capacity) {',
      '    char *resolved = realpath(path, out);',
      '    return resolved != NULL && strlen(resolved) < capacity;',
      '}',
      'static char *slurp(const char *path) {',
      '    FILE *file = fopen(path, "rb");',
      '    if (!file) return NULL;',
      '    fseek(file, 0, SEEK_END);',
      '    long size = ftell(file);',
      '    fseek(file, 0, SEEK_SET);',
      '    char *text = malloc((size_t)size + 1);',
      '    size_t got = fread(text, 1, (size_t)size, file);',
      '    fclose(file);',
      '    text[got] = 0;',
      '    return text;',
      '}',
      'int main(int argc, char **argv) {',
      '    if (argc < 6) return 64;',
      '    char *json = slurp(argv[1]);',
      '    if (!json) return 66;',
      '    static zc_cli_plan plan;',
      '    const char *why = "";',
      '    char *base_ro[] = { "/system", "/proc" };',
      '    int ok = zc_cli_narrow_plan(json, argv[2], argv[3][0] ? argv[3] : NULL, argv[4], argv[5], base_ro, 2, host_resolve, &plan, &why);',
      '    printf("ok=%d\\nwhy=%s\\n", ok, why);',
      '    if (ok) {',
      '        for (int i = 0; i < plan.nrw; i++) printf("rw=%s\\n", plan.rw[i]);',
      '        for (int i = 0; i < plan.nro; i++) printf("ro=%s\\n", plan.ro[i]);',
      '    }',
      '    free(json);',
      '    return 0;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出窄权限只读名单测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出窄权限只读名单测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编窄权限只读名单测试有警告：\n${built.stderr}`)
    const ask = (file, tool) => {
      const result = spawnSync(program, [file, tool, workspace, path.join(appDir, 'files', 'cli'), path.join(appDir, 'files', 'cli-home')], { encoding: 'utf8' })
      assert.equal(result.status, 0, `问窄权限方案没答上来：${result.stderr}`)
      const ro = []
      const rw = []
      let ok
      let why
      for (const line of result.stdout.split('\n')) {
        if (line.startsWith('ro=')) ro.push(line.slice(3))
        else if (line.startsWith('rw=')) rw.push(line.slice(3))
        else if (line.startsWith('ok=')) ok = line.slice(3)
        else if (line.startsWith('why=')) why = line.slice(4)
      }
      return { ok, why, ro, rw }
    }
    const glibcDir = path.join(appDir, 'files', 'engine', 'glibc')
    const setDirs = {}
    for (const id of GLIBC_SET_IDS) {
      setDirs[id] = path.join(appDir, 'files', 'engine', `glibc${id}`)
      fs.mkdirSync(setDirs[id], { recursive: true })
    }
    const baseRules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    const phpId = baseRules.cliPolicy.tools.php.glibc
    assert.ok(GLIBC_SET_IDS.includes(phpId), `php 的 glibc 必须是已知的套之一，现在是 ${JSON.stringify(phpId)}`)
    const php = ask(rulesFile, 'php')
    assert.equal(php.ok, '1', php.why)
    assert.ok(php.ro.includes(setDirs[phpId]), `php 的只读名单里该有 glibc${phpId}：${php.ro.join(', ')}`)
    assert.equal(php.ro.includes(glibcDir), false, 'php 的只读名单里不该有 2.31 那个 glibcDir')
    for (const id of GLIBC_SET_IDS) if (id !== phpId) assert.equal(php.ro.includes(setDirs[id]), false, `php 的只读名单里不该有 glibc${id}`)
    const libtv = ask(rulesFile, 'libtv')
    assert.equal(libtv.ok, '1', libtv.why)
    assert.ok(libtv.ro.includes(glibcDir), `libtv 的只读名单里该有 glibcDir：${libtv.ro.join(', ')}`)
    for (const id of GLIBC_SET_IDS) assert.equal(libtv.ro.includes(setDirs[id]), false, `libtv 的只读名单里不该有 glibc${id}`)
    // 写了 redirect 的工具：规则里 redirect 的每个键（系统路径前缀）进只读名单、不进可写名单；
    // 没写 redirect 的工具一个都没有（libtv 的只读/可写名单里不该出现这些前缀）。
    const redirectPrefixes = new Set()
    for (const [name, item] of Object.entries(baseRules.cliPolicy.tools)) {
      if (!item.redirect) continue
      const keys = Object.keys(item.redirect)
      for (const prefix of keys) redirectPrefixes.add(prefix)
      const plan = ask(rulesFile, name)
      assert.equal(plan.ok, '1', `${name}：${plan.why}`)
      for (const prefix of keys) {
        assert.ok(plan.ro.includes(prefix), `${name} 的只读名单里该有 redirect 前缀 ${prefix}：${plan.ro.join(', ')}`)
        assert.equal(plan.rw.includes(prefix), false, `${name} 的可写名单里不该有 redirect 前缀 ${prefix}`)
      }
    }
    for (const prefix of redirectPrefixes) {
      assert.equal(libtv.ro.includes(prefix), false, `libtv 没写 redirect，只读名单里不该有 ${prefix}`)
      assert.equal(libtv.rw.includes(prefix), false, `libtv 没写 redirect，可写名单里不该有 ${prefix}`)
    }
    // 造一个带 redirect 的工具：前缀排在现有的只读项后面；写仍然不在可写名单里；坏前缀不运行。
    const redirectProbe = JSON.parse(JSON.stringify(baseRules))
    redirectProbe.cliPolicy.tools.redirectprobe = { memoryMb: 1, redirect: { '/usr/share/zoneinfo': '/x/zoneinfo', '/opt/zone': '/x/zone' } }
    const redirectProbeFile = path.join(root, 'narrow-plan-redirect.json')
    fs.writeFileSync(redirectProbeFile, JSON.stringify(redirectProbe))
    const redirectPlan = ask(redirectProbeFile, 'redirectprobe')
    assert.equal(redirectPlan.ok, '1', redirectPlan.why)
    assert.deepEqual(redirectPlan.ro.slice(-2), ['/usr/share/zoneinfo', '/opt/zone'], `redirect 前缀该排在只读名单最后：${redirectPlan.ro.join(', ')}`)
    assert.equal(redirectPlan.rw.includes('/usr/share/zoneinfo'), false, 'redirect 前缀只进只读名单，不进可写名单')
    assert.equal(redirectPlan.rw.includes('/opt/zone'), false, 'redirect 前缀只进只读名单，不进可写名单')
    redirectProbe.cliPolicy.tools.badredirect = { memoryMb: 1, redirect: { '/opt/': '/x/zone' } }
    const badRedirectFile = path.join(root, 'narrow-plan-bad-redirect.json')
    fs.writeFileSync(badRedirectFile, JSON.stringify(redirectProbe))
    const badRedirect = ask(badRedirectFile, 'badredirect')
    assert.equal(badRedirect.ok, '0')
    assert.match(badRedirect.why, /redirect/)
    for (const id of GLIBC_SET_IDS) {
      // 造一份规则：这个工具选这一套、规则里有 glibc<编号>Dir（清单里暂时没有工具用它时也照样能测窄权限这一段）。
      const raw = JSON.parse(JSON.stringify(baseRules))
      raw.cliPolicy[`glibc${id}Dir`] = setDirs[id]
      raw.cliPolicy.tools[`set-${id}`] = { memoryMb: 1, glibc: id }
      const goodFile = path.join(root, `narrow-plan-${id}.json`)
      fs.writeFileSync(goodFile, JSON.stringify(raw))
      const plan = ask(goodFile, `set-${id}`)
      assert.equal(plan.ok, '1', `${id}：${plan.why}`)
      assert.ok(plan.ro.includes(setDirs[id]), `${id} 的只读名单里该有 glibc${id}：${plan.ro.join(', ')}`)
      assert.equal(plan.ro.includes(glibcDir), false, `${id} 的只读名单里不该有 2.31 那个 glibcDir`)
      for (const other of GLIBC_SET_IDS) if (other !== id) assert.equal(plan.ro.includes(setDirs[other]), false, `${id} 的只读名单里不该有 glibc${other}`)
      // 规则里少了这一套的 glibc<编号>Dir：不运行（宁可不起，不能用错）。
      delete raw.cliPolicy[`glibc${id}Dir`]
      const broken = path.join(root, `narrow-plan-no-${id}.json`)
      fs.writeFileSync(broken, JSON.stringify(raw))
      const bad = ask(broken, `set-${id}`)
      assert.equal(bad.ok, '0')
      assert.match(bad.why, /glibc/)
    }
    // 不认识的 glibc 编号：不运行。
    const unknown = JSON.parse(JSON.stringify(baseRules))
    unknown.cliPolicy.tools.ghost = { memoryMb: 1, glibc: '999' }
    const unknownFile = path.join(root, 'narrow-plan-unknown.json')
    fs.writeFileSync(unknownFile, JSON.stringify(unknown))
    const ghost = ask(unknownFile, 'ghost')
    assert.equal(ghost.ok, '0')
    assert.match(ghost.why, /glibc/)

    // 借运行时（1.7.4）：清单里写了 runtime 的工具（SQLLine 借外置 JDK 的 java），运行时工具的目录进只读名单、不进可写名单；
    // 没写 runtime 的工具一个都不多。清单里暂时没有工具用 runtime 时也照样能测这一段（下面造一个）。
    const cliRoot = path.join(appDir, 'files', 'cli')
    const jdkDir = path.join(cliRoot, 'jdk')
    const borrowed = Object.entries(baseRules.cliPolicy.tools).filter(([, item]) => item.runtime !== undefined)
    assert.deepEqual(borrowed.map(([name]) => name), ['sqlline', 'ocr', 'latex'], `清单里借运行时的应是 sqlline / ocr / latex：${borrowed.map(([name]) => name).join('、')}`)
    assert.equal(borrowed[0][1].runtime, 'jdk')
    const sqlline = ask(rulesFile, 'sqlline')
    assert.equal(sqlline.ok, '1', sqlline.why)
    assert.ok(sqlline.ro.includes(jdkDir), `sqlline 的只读名单里该有运行时工具 jdk 的目录：${sqlline.ro.join(', ')}`)
    assert.ok(sqlline.ro.includes(path.join(cliRoot, 'sqlline')), `sqlline 的只读名单里该有它自己的目录：${sqlline.ro.join(', ')}`)
    assert.equal(sqlline.rw.includes(jdkDir), false, '运行时工具的目录只读，不进可写名单')
    assert.equal(sqlline.rw.includes(path.join(cliRoot, 'sqlline')), false, '自己的目录也只读，不进可写名单')
    // 1.7.5：OCR / LaTeX 借外置 Python；运行时目录和自己的目录都只读，不进可写名单。
    for (const name of ['ocr', 'latex']) {
      const item = baseRules.cliPolicy.tools[name]
      assert.equal(item.runtime, 'python', `${name} 该借 python`)
      const plan = ask(rulesFile, name)
      assert.equal(plan.ok, '1', plan.why)
      assert.ok(plan.ro.includes(path.join(cliRoot, 'python')), `${name} 的只读名单里该有 python`)
      assert.ok(plan.ro.includes(path.join(cliRoot, name)), `${name} 的只读名单里该有自己`)
      assert.equal(plan.rw.includes(path.join(cliRoot, 'python')), false, `${name} 不能把 python 目录写进去`)
    }
    for (const [name, plan] of [['libtv', libtv], ['php', php]]) {
      assert.equal(plan.ro.includes(jdkDir), false, `${name} 没写 runtime，只读名单里不该有 jdk 的目录`)
      assert.equal(plan.ro.includes(path.join(cliRoot, 'sqlline')), false, `${name} 没写 runtime，只读名单里不该有 sqlline 的目录`)
    }
    // 坏的 runtime：就是它自己、带斜杠、..、空串——都不运行（宁可不起）。
    for (const [label, value] of [['self', 'rtprobe'], ['slash', 'a/b'], ['dotdot', '..'], ['dot', '.'], ['empty', '']]) {
      const raw = JSON.parse(JSON.stringify(baseRules))
      raw.cliPolicy.tools.rtprobe = { memoryMb: 1, runtime: value }
      const file = path.join(root, `narrow-plan-runtime-${label}.json`)
      fs.writeFileSync(file, JSON.stringify(raw))
      const bad = ask(file, 'rtprobe')
      assert.equal(bad.ok, '0', `runtime=${JSON.stringify(value)} 不该运行`)
      assert.match(bad.why, /runtime/)
    }
    // 造一个好的：只读名单里有运行时工具的目录和它自己的目录，都不在可写名单里。
    {
      const raw = JSON.parse(JSON.stringify(baseRules))
      raw.cliPolicy.tools.rtprobe = { memoryMb: 1, runtime: 'jdk' }
      const file = path.join(root, 'narrow-plan-runtime-good.json')
      fs.writeFileSync(file, JSON.stringify(raw))
      const plan = ask(file, 'rtprobe')
      assert.equal(plan.ok, '1', plan.why)
      assert.ok(plan.ro.includes(jdkDir) && plan.ro.includes(path.join(cliRoot, 'rtprobe')), plan.ro.join(', '))
      assert.equal(plan.rw.includes(jdkDir), false)
    }
  })

  test('规则文件里的 runtime（1.7.4）：写了才有；只能是清单里另一个 glibc 工具、glibc 同一套，写错抛错；护栏的规则不变（rw/ro/protected/secret 不因 runtime 变）', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const read = () => JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8'))
    const baseline = read()
    assert.equal(baseline.cliPolicy.tools.sqlline.runtime, 'jdk')
    const probe = { name: 'runtimeprobe', memoryMb: 1, runtime: 'jdk' }
    CATALOG.push(probe)
    try {
      const after = read()
      assert.equal(after.cliPolicy.tools.runtimeprobe.runtime, 'jdk')
      for (const entry of CATALOG) {
        if (entry.runtime === undefined) {
          assert.equal('runtime' in after.cliPolicy.tools[entry.name], false, `${entry.name} 没写 runtime，不该凭空写出来`)
        } else {
          assert.equal(after.cliPolicy.tools[entry.name].runtime, entry.runtime, `${entry.name} 的 runtime 该原样写进规则`)
        }
      }
      // runtime 只是启动器和窄权限方案读的一项：护栏的规则（哪些目录可写/只读/受保护/秘密）一个都不变。
      assert.deepEqual(after.rw, baseline.rw)
      assert.deepEqual(after.ro, baseline.ro)
      assert.deepEqual(after.protected, baseline.protected)
      assert.deepEqual(after.secret, baseline.secret)
      const badValues = [
        'runtimeprobe',            // 就是它自己
        'no-such-tool',            // 不在清单里
        'php',                     // 在清单里，但用的是另一套 glibc（php 是 2.41，启动器却按这个工具自己的条目选 2.31）
        'a/b', '', '..', 'a b', 123, null, true, ['jdk'],
      ]
      for (const bad of badValues) {
        probe.runtime = bad
        assert.throws(() => writeGuardRules({ env, log: () => {} }), /runtime|glibc/, `清单里 runtime=${JSON.stringify(bad)} 该抛错`)
      }
      // 和运行时工具用同一套 glibc 的才过（借 php 的程序就得自己也用 2.41）。
      probe.runtime = 'php'
      probe.glibc = '241'
      assert.equal(read().cliPolicy.tools.runtimeprobe.runtime, 'php')
    } finally {
      const at = CATALOG.indexOf(probe)
      if (at >= 0) CATALOG.splice(at, 1)
    }
  })

  test('规则文件里的 redirect（1.7.x）：写了才有、{tool}/{home} 已展开、写错抛错；护栏的规则和判定不变（不认 ZC_PATH_REDIRECT，rw/ro/protected/secret 不因 redirect 变）', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const read = () => JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8'))
    const baseline = read()
    const probe = { name: 'redirectprobe', memoryMb: 1, redirect: { '/usr/share/zoneinfo': '{tool}/usr/share/zoneinfo', '/home-data': '{home}/data' } }
    CATALOG.push(probe)
    try {
      const after = read()
      const real = (target) => { try { return fs.realpathSync(target) } catch { return target } }
      assert.deepEqual(after.cliPolicy.tools.redirectprobe.redirect, {
        '/usr/share/zoneinfo': path.join(real(path.join(appDir, 'files', 'cli', 'redirectprobe')), 'usr/share/zoneinfo'),
        '/home-data': path.join(real(path.join(appDir, 'files', 'cli-home', 'redirectprobe')), 'data'),
      })
      for (const entry of CATALOG) {
        if (entry.redirect === undefined) {
          assert.equal('redirect' in after.cliPolicy.tools[entry.name], false, `${entry.name} 没写 redirect，不该凭空写出来`)
          continue
        }
        const toolDir = real(path.join(appDir, 'files', 'cli', entry.name))
        const toolHome = real(path.join(appDir, 'files', 'cli-home', entry.name))
        const expected = {}
        for (const [key, value] of Object.entries(entry.redirect)) expected[key] = value.replaceAll('{tool}', toolDir).replaceAll('{home}', toolHome)
        assert.deepEqual(after.cliPolicy.tools[entry.name].redirect, expected, `${entry.name} 的 redirect 展开后和清单不一致`)
      }
      // redirect 只是启动器给垫片的环境：护栏的规则（哪些目录可写/只读/受保护/秘密）一个都不变。
      assert.deepEqual(after.rw, baseline.rw)
      assert.deepEqual(after.ro, baseline.ro)
      assert.deepEqual(after.protected, baseline.protected)
      assert.deepEqual(after.secret, baseline.secret)
      const badValues = [
        'not-an-object', [], null,
        { '/a': '{tool}/a', '/b': '{tool}/b', '/c': '{tool}/c', '/d': '{tool}/d', '/e': '{tool}/e' },
        { 'usr/share/zoneinfo': '{tool}/usr/share/zoneinfo' },
        { '/usr/share/zoneinfo/': '{tool}/usr/share/zoneinfo' },
        { '/usr/share/zoneinfo': '/etc/passwd' },
        { '/usr/share/zoneinfo': '{tool}/../outside' },
        { '/usr/share/zoneinfo': '{tool}/x;y' },
        { '/usr/share/zoneinfo': '' },
      ]
      for (const bad of badValues) {
        probe.redirect = bad
        assert.throws(() => writeGuardRules({ env, log: () => {} }), /redirect/, `清单里 redirect=${JSON.stringify(bad)} 该抛错`)
      }
    } finally {
      const at = CATALOG.indexOf(probe)
      if (at >= 0) CATALOG.splice(at, 1)
    }
    // 护栏本身不认 ZC_PATH_REDIRECT：路径重定向只由启动器设环境、垫片做映射。
    const guardSource = fs.readFileSync(path.resolve(__dirname, 'native', 'guard.c'), 'utf8')
    assert.equal(guardSource.includes('ZC_PATH_REDIRECT'), false, '护栏不该认 ZC_PATH_REDIRECT：它按原始路径判，重定向只影响垫片')
  })

  test('cc 规则（1.7.4）：cliPolicy.cc 和 tools 平级——glibcIncludes 两套头目录、targets 按清单展开 {tool}/{engine} 且不越界、octave/php 带 unavailable；不写 tools 键；头目录不存在不抛错；写错清单抛错', () => {
    const { writeGuardRules, GLIBC_SET_IDS } = require(path.join(engineDir, 'guard-rules.cjs'))
    const { CATALOG } = require(path.join(engineDir, 'cli', 'state.mjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const real = (target) => { try { return fs.realpathSync(target) } catch { return target } }
    // 头目录和工具目录都还没建（设备端解压还没实现）：规则照样写得出来，不抛错，路径按解析后的 App 目录往下拼。
    const written = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8'))
    const policy = written.cliPolicy
    const cc = policy.cc
    assert.ok(cc, '规则里没有 cliPolicy.cc')
    assert.deepEqual(Object.keys(cc).sort(), ['glibcIncludes', 'targets'])
    assert.equal('tools' in cc, false, 'cliPolicy.cc 里不许有 tools 键（原生 zc_json_key 会找错对象）')
    // cliPolicy 里只能有一个 "tools" 键：原生 zc_json_key 在 cliPolicy 范围里找第一个 "tools"，多一个就会取错对象。
    assert.equal(JSON.stringify(policy).split('"tools"').length - 1, 1, 'cliPolicy 里只能有一个 "tools" 键')
    const appReal = real(appDir)
    const engineReal = real(path.join(appDir, 'files', 'engine'))
    const includeReal = path.join(engineReal, 'glibc-include')
    const rInclude = path.join(engineReal, 'cli', 'r-include')
    const headerSets = ['231', ...GLIBC_SET_IDS].sort()
    assert.deepEqual(Object.keys(cc.glibcIncludes).sort(), headerSets, 'glibcIncludes 要带上 2.31 和表里每一套')
    for (const id of headerSets) {
      const root = path.join(includeReal, id)
      assert.deepEqual(cc.glibcIncludes[id], { root, multiarch: path.join(root, 'aarch64-linux-gnu') }, `glibcIncludes.${id} 不对`)
    }
    // 当前 12 个工具都声明了 cc；targets 的键和清单一致。
    for (const entry of CATALOG) assert.ok(entry.cc && typeof entry.cc === 'object', `${entry.name} 的清单条目缺 cc`)
    assert.deepEqual(Object.keys(cc.targets).sort(), CATALOG.map((entry) => entry.name).sort())
    const expectedHeaders = (entry) => entry.cc.headers.map((template) => template
      .replaceAll('{tool}', real(path.join(appReal, 'files', 'cli', entry.name)))
      .replaceAll('{engine}', engineReal))
    for (const entry of CATALOG) {
      const target = cc.targets[entry.name]
      assert.equal(target.glibc, entry.glibc ?? '231', `${entry.name} 的 glibc 和清单不一致`)
      assert.deepEqual(target.headers, expectedHeaders(entry), `${entry.name} 的 headers 展开后和清单不一致`)
      if (entry.cc.unavailable) assert.equal(target.unavailable, entry.cc.unavailable, `${entry.name} 的 unavailable 和清单不一致`)
      else assert.equal('unavailable' in target, false, `${entry.name} 没写 unavailable，不该凭空写出来`)
      // 展开后的每个头目录都落在允许的根下面：这个工具自己的目录、engine/glibc-include、engine/cli/r-include。
      const roots = [path.join(appReal, 'files', 'cli', entry.name), includeReal, rInclude]
      for (const header of target.headers) {
        assert.ok(header.startsWith('/'), `${entry.name} 的头目录不是绝对路径：${header}`)
        assert.ok(roots.some((root) => header === root || header.startsWith(`${root}/`)), `${entry.name} 的头目录越界了：${header}`)
      }
      assert.equal(/\{(tool|engine)\}/.test(JSON.stringify(target.headers)), false, `${entry.name} 的 headers 还有没展开的占位符`)
    }
    // 具体几只：jdk 自带 jni.h / linux/jni_md.h；R 指向引擎目录的 cli/r-include；python / dart 指向工具自己的 include；
    // 不带开发头的六只 headers 为空；octave / php 带中文 unavailable。
    assert.deepEqual(cc.targets.jdk.headers, [
      path.join(appReal, 'files', 'cli', 'jdk', 'include'),
      path.join(appReal, 'files', 'cli', 'jdk', 'include', 'linux'),
    ])
    assert.deepEqual(cc.targets.r.headers, [rInclude])
    assert.deepEqual(cc.targets.python.headers, [path.join(appReal, 'files', 'cli', 'python', 'include', 'python3.13')])
    assert.deepEqual(cc.targets.dart.headers, [path.join(appReal, 'files', 'cli', 'dart', 'include')])
    for (const name of ['libtv', 'ffmpeg', 'curl', 'rust', 'imagemagick', 'dotnet']) {
      assert.deepEqual(cc.targets[name], { glibc: name === 'imagemagick' || name === 'dotnet' ? '241' : '231', headers: [] }, `${name} 不带开发头，headers 该为空`)
    }
    assert.equal(cc.targets.octave.glibc, '231')
    assert.match(cc.targets.octave.unavailable, /Octave/)
    assert.match(cc.targets.octave.unavailable, /mkoctfile/)
    assert.deepEqual(cc.targets.octave.headers, [])
    assert.equal(cc.targets.php.glibc, '241')
    assert.match(cc.targets.php.unavailable, /PHP/)
    assert.match(cc.targets.php.unavailable, /phpize/)
    assert.deepEqual(cc.targets.php.headers, [])

    // 头目录存在之后（有软链也照 realpath 解析）：{engine} 和 glibcIncludes 都解析到真实路径，规则照常写。
    const ccRoot = path.join(root, 'cc-rules-tree')
    const ccApp = path.join(ccRoot, 'app')
    const ccReal = path.join(ccRoot, 'real-engine')
    const ccTool = path.join(ccRoot, 'real-jdk')
    for (const dir of [
      path.join(ccApp, 'files', 'run'), path.join(ccApp, 'files', 'logs'), path.join(ccApp, 'files', 'engine'),
      path.join(ccApp, 'files', 'home', '.zcode', 'workspace'),
      path.join(ccReal, 'glibc-include', '231', 'aarch64-linux-gnu'), path.join(ccReal, 'glibc-include', '241'),
      path.join(ccReal, 'cli', 'r-include'), path.join(ccTool, 'include', 'linux'),
    ]) fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(path.join(engineDir, 'file-guard.cjs'), path.join(ccApp, 'files', 'engine', 'file-guard.cjs'))
    fs.copyFileSync(path.join(engineDir, 'hardline.cjs'), path.join(ccApp, 'files', 'engine', 'hardline.cjs'))
    fs.symlinkSync(path.join(ccReal, 'glibc-include'), path.join(ccApp, 'files', 'engine', 'glibc-include'))
    fs.symlinkSync(path.join(ccReal, 'cli'), path.join(ccApp, 'files', 'engine', 'cli'))
    fs.mkdirSync(path.join(ccApp, 'files', 'cli'), { recursive: true })
    fs.symlinkSync(ccTool, path.join(ccApp, 'files', 'cli', 'jdk'))
    const linked = JSON.parse(fs.readFileSync(writeGuardRules({
      env: { ZCODE_P26_APP_DIR: ccApp, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: path.join(ccApp, 'files', 'home'), TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(ccApp, 'files', 'engine') },
      log: () => {},
    }), 'utf8')).cliPolicy.cc
    assert.equal(linked.glibcIncludes['231'].root, path.join(ccReal, 'glibc-include', '231'))
    assert.equal(linked.glibcIncludes['231'].multiarch, path.join(ccReal, 'glibc-include', '231', 'aarch64-linux-gnu'))
    assert.equal(linked.glibcIncludes['241'].root, path.join(ccReal, 'glibc-include', '241'))
    assert.deepEqual(linked.targets.r.headers, [path.join(ccReal, 'cli', 'r-include')])
    assert.deepEqual(linked.targets.jdk.headers, [path.join(ccTool, 'include'), path.join(ccTool, 'include', 'linux')])

    // 清单探测器：合法值写进 targets，没写 cc 的不进；写错在电脑上就抛 CatalogError（不能当成规则算不出来吞成 null）。
    const probe = { name: 'ccprobe', memoryMb: 1 }
    CATALOG.push(probe)
    try {
      probe.cc = { headers: ['{tool}/include', '{engine}/cli/r-include', '{engine}/glibc-include/231'] }
      let after = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8')).cliPolicy
      assert.deepEqual(after.cc.targets.ccprobe, { glibc: '231', headers: [
        path.join(appReal, 'files', 'cli', 'ccprobe', 'include'),
        rInclude,
        path.join(includeReal, '231'),
      ] })
      probe.glibc = GLIBC_SET_IDS[0]
      after = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8')).cliPolicy
      assert.equal(after.cc.targets.ccprobe.glibc, GLIBC_SET_IDS[0])
      delete probe.glibc
      probe.cc = { headers: [], unavailable: '没有开发包' }
      after = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8')).cliPolicy
      assert.deepEqual(after.cc.targets.ccprobe, { glibc: '231', headers: [], unavailable: '没有开发包' })
      delete probe.cc
      after = JSON.parse(fs.readFileSync(writeGuardRules({ env, log: () => {} }), 'utf8')).cliPolicy
      assert.equal('ccprobe' in after.cc.targets, false, '没写 cc 的工具不该进 targets')
      const badValues = [
        null, 'x', [], 123,
        { headers: 'x' },
        { headers: [123] },
        { headers: [''] },
        { headers: ['/etc/include'] },
        { headers: [path.join(includeReal, '231')] },
        { headers: ['{tool}/../outside'] },
        { headers: ['{tool}/include/../../outside'] },
        { headers: ['{engine}/../outside'] },
        { headers: ['{engine}/glibc'] },
        { headers: ['{engine}/glibc-include/../cli'] },
        { headers: ['{home}/include'] },
        { headers: ['{tool}/include/{home}'] },
        { headers: ['include'] },
        { headers: ['{tool}{tool}'] },
        { headers: ['{tool}/include\n'] },
        { headers: [], unavailable: '' },
        { headers: [], unavailable: 42 },
        { headers: [], unavailable: 'a'.repeat(1024) },
        { headers: [], unavailable: 'a\u0000b' },
        { headers: [], unavailable: '带{花括号}' },
        { headers: [], extra: true },
      ]
      for (const bad of badValues) {
        probe.cc = bad
        assert.throws(() => writeGuardRules({ env, log: () => {} }), /cc/, `清单里 cc=${JSON.stringify(bad)} 该抛错`)
      }
    } finally {
      const at = CATALOG.indexOf(probe)
      if (at >= 0) CATALOG.splice(at, 1)
    }
  })

  test('cc 规则（1.7.4）：原生 cli-policy.h 的 zc_cli_policy_tool 在 cliPolicy.cc 存在（哪怕排在 tools 前面）时仍取到正确的 tools 对象；cc 不改窄权限结果', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }
    const rulesFile = writeGuardRules({ env, log: () => {} })
    const original = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    const policy = original.cliPolicy
    assert.ok(policy.cc && policy.tools, '规则里缺 cliPolicy.cc 或 cliPolicy.tools')
    assert.equal('tools' in policy.cc, false, 'cliPolicy.cc 里不许有 tools 键')
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'cc-policy-probe.c')
    const program = path.join(root, 'cc-policy-probe')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问原生规则解析（tools/native/cli-policy.h）：带 cliPolicy.cc 时 zc_cli_policy_tool 取到的还是 tools 对象，窄权限结果不变。 */',
      '#include "cli-policy.h"',
      'static int host_resolve(const char *path, char *out, size_t capacity) {',
      '    char *resolved = realpath(path, out);',
      '    return resolved != NULL && strlen(resolved) < capacity;',
      '}',
      'static char *slurp(const char *path) {',
      '    FILE *file = fopen(path, "rb");',
      '    if (!file) return NULL;',
      '    fseek(file, 0, SEEK_END);',
      '    long size = ftell(file);',
      '    fseek(file, 0, SEEK_SET);',
      '    char *text = malloc((size_t)size + 1);',
      '    size_t got = fread(text, 1, (size_t)size, file);',
      '    fclose(file);',
      '    text[got] = 0;',
      '    return text;',
      '}',
      'int main(int argc, char **argv) {',
      '    if (argc < 4) return 64;',
      '    char *json = slurp(argv[2]);',
      '    if (!json) return 66;',
      '    if (strcmp(argv[1], "tool") == 0) {',
      '        const char *open = NULL, *close = NULL;',
      '        int found = zc_cli_policy_tool(json, argv[3], &open, &close);',
      '        printf("found=%d\\n", found);',
      '        if (found) {',
      '            long memory = -1;',
      '            const char *value = zc_json_key(open, close, "memoryMb");',
      '            if (value) zc_json_long(value, close, &memory);',
      '            char glibc[16] = "";',
      '            const char *glibc_value = zc_json_key(open, close, "glibc");',
      '            if (glibc_value) zc_json_string(glibc_value, close, glibc, sizeof glibc);',
      '            printf("memoryMb=%ld\\nglibc=%s\\n", memory, glibc);',
      '        }',
      '        free(json);',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "plan") == 0) {',
      '        if (argc < 7) return 64;',
      '        static zc_cli_plan plan;',
      '        const char *why = "";',
      '        char *base_ro[] = { "/system", "/proc" };',
      '        int ok = zc_cli_narrow_plan(json, argv[3], argv[4][0] ? argv[4] : NULL, argv[5], argv[6], base_ro, 2, host_resolve, &plan, &why);',
      '        printf("ok=%d\\nwhy=%s\\n", ok, why);',
      '        if (ok) {',
      '            for (int i = 0; i < plan.nrw; i++) printf("rw=%s\\n", plan.rw[i]);',
      '            for (int i = 0; i < plan.nro; i++) printf("ro=%s\\n", plan.ro[i]);',
      '        }',
      '        free(json);',
      '        return 0;',
      '    }',
      '    return 65;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出 cc 规则解析测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出 cc 规则解析测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编 cc 规则解析测试有警告：\n${built.stderr}`)
    const parse = (stdout) => {
      const out = {}
      for (const line of stdout.split('\n')) {
        const at = line.indexOf('=')
        if (at >= 0) out[line.slice(0, at)] = line.slice(at + 1)
      }
      return out
    }
    const askTool = (file, name) => {
      const result = spawnSync(program, ['tool', file, name], { encoding: 'utf8' })
      assert.equal(result.status, 0, `问原生规则解析没答上来：${result.stderr}`)
      return parse(result.stdout)
    }
    const askPlan = (file, name) => {
      const result = spawnSync(program, ['plan', file, name, workspace, path.join(appDir, 'files', 'cli'), path.join(appDir, 'files', 'cli-home')], { encoding: 'utf8' })
      assert.equal(result.status, 0, `问窄权限方案没答上来：${result.stderr}`)
      return result.stdout
    }
    // 规则文件里有 cliPolicy.cc：zc_cli_policy_tool 取到的还是 tools 里那一份（内存预估、glibc 都对）。
    assert.deepEqual(askTool(rulesFile, 'php'), { found: '1', memoryMb: '256', glibc: '241' })
    assert.deepEqual(askTool(rulesFile, 'libtv'), { found: '1', memoryMb: '128', glibc: '' })
    assert.deepEqual(askTool(rulesFile, 'r'), { found: '1', memoryMb: '512', glibc: '' })
    assert.deepEqual(askTool(rulesFile, 'jdk'), { found: '1', memoryMb: '1024', glibc: '' })

    // 把 cc 故意挪到 tools 前面（以后改字段顺序也会这样）：zc_json_key 找第一个 "tools" 时还是外层那个。
    const reordered = { cliPolicy: {
      ...Object.fromEntries(Object.entries(policy).filter(([key]) => key !== 'tools' && key !== 'cc')),
      cc: policy.cc,
      tools: policy.tools,
    } }
    const reorderedFile = path.join(root, 'cc-policy-cc-first.json')
    fs.writeFileSync(reorderedFile, JSON.stringify(reordered))
    assert.deepEqual(askTool(reorderedFile, 'php'), { found: '1', memoryMb: '256', glibc: '241' })
    assert.deepEqual(askTool(reorderedFile, 'libtv'), { found: '1', memoryMb: '128', glibc: '' })

    // cc.targets 里有 php、tools 里没有：必须取不到（要是新对象也叫 tools，这里就会把 cc 里的 php 当窄权限对象取出来）。
    const targetsOnly = { cliPolicy: { cc: policy.cc, tools: { probe: { memoryMb: 77 } } } }
    const targetsOnlyFile = path.join(root, 'cc-policy-targets-only.json')
    fs.writeFileSync(targetsOnlyFile, JSON.stringify(targetsOnly))
    assert.deepEqual(askTool(targetsOnlyFile, 'php'), { found: '0' })
    assert.deepEqual(askTool(targetsOnlyFile, 'probe'), { found: '1', memoryMb: '77', glibc: '' })

    // 窄权限结果不变：同一份规则去掉 cc 再问一遍，每个工具的输出一字不差；cc 排在 tools 前面的那份也一样。
    const withoutCc = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    delete withoutCc.cliPolicy.cc
    const withoutFile = path.join(root, 'cc-policy-without.json')
    fs.writeFileSync(withoutFile, JSON.stringify(withoutCc))
    for (const name of ['php', 'libtv', 'r', 'jdk', 'octave', 'python']) {
      const withCc = askPlan(rulesFile, name)
      assert.match(withCc, /^ok=1$/m, `${name} 带 cc 的规则里窄权限该成功：${withCc}`)
      assert.equal(withCc, askPlan(withoutFile, name), `${name} 的窄权限结果不该因为 cliPolicy.cc 变`)
      assert.equal(withCc, askPlan(reorderedFile, name), `${name} 的窄权限结果不该因为 cc 排在前面变`)
    }
  })

  test('垫片目录级重定向（path-redirect.h）：按路径段匹配 / 不匹配 / 精确命中 / 坏规则跳过 / 没设变量不改路径', () => {
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'path-redirect.c')
    const program = path.join(root, 'path-redirect')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问垫片的前缀映射（tools/native/path-redirect.h）。 */',
      '#include <stdio.h>',
      '#include <string.h>',
      '#include "path-redirect.h"',
      'int main(int argc, char **argv) {',
      '    if (argc < 3) return 64;',
      '    const char *rules = strcmp(argv[1], "-") == 0 ? NULL : argv[1];',
      '    char out[256];',
      '    int mapped = zc_path_redirect_map(rules, argv[2], out, sizeof out);',
      '    printf("mapped=%d\\nout=%s\\n", mapped, mapped ? out : "");',
      '    return 0;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出垫片路径重定向测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出垫片路径重定向测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编垫片路径重定向测试有警告：\n${built.stderr}`)
    const ask = (rules, target) => {
      const result = spawnSync(program, [rules === null || rules === undefined ? '-' : rules, target], { encoding: 'utf8' })
      assert.equal(result.status, 0, `问垫片路径重定向没答上来：${result.stderr}`)
      const out = {}
      for (const line of result.stdout.split('\n')) {
        const at = line.indexOf('=')
        if (at >= 0) out[line.slice(0, at)] = line.slice(at + 1)
      }
      return out
    }
    const rules = '/usr/share/zoneinfo|/data/data/pkg/files/cli/php/usr/share/zoneinfo'
    // 没设变量 / 空变量：不改路径。
    assert.deepEqual(ask(null, '/usr/share/zoneinfo/UTC'), { mapped: '0', out: '' })
    assert.deepEqual(ask('', '/usr/share/zoneinfo/UTC'), { mapped: '0', out: '' })
    // 命中：前缀后面是 / 或者正好结束；前缀本身留在目标后面补上。
    assert.deepEqual(ask(rules, '/usr/share/zoneinfo/UTC'), { mapped: '1', out: '/data/data/pkg/files/cli/php/usr/share/zoneinfo/UTC' })
    assert.deepEqual(ask(rules, '/usr/share/zoneinfo'), { mapped: '1', out: '/data/data/pkg/files/cli/php/usr/share/zoneinfo' })
    // 不命中：按路径段比，不做子串匹配；相对路径也不改。
    for (const miss of ['/usr/share/zoneinfo2/x', '/usr/share/zoneinfo-UTC', '/usr/share/zone', '/etc/passwd', 'usr/share/zoneinfo/UTC']) {
      assert.deepEqual(ask(rules, miss), { mapped: '0', out: '' }, `${miss} 不该命中`)
    }
    // 多对：合法的前缀命中，不合法的那对跳过（两段非空、都以 / 开头、没有控制字符）。
    const mixed = '/bad|;|/nope|/x;/usr/share/zoneinfo|/target;/bad2|relative'
    assert.deepEqual(ask(mixed, '/usr/share/zoneinfo/UTC'), { mapped: '1', out: '/target/UTC' })
    assert.deepEqual(ask('/usr/share/zoneinfo|/tar\nget', '/usr/share/zoneinfo/UTC'), { mapped: '0', out: '' })
    // 拼出来超过目标缓冲区：不改（返回 0），不会截半截路径。
    const longPath = `/usr/share/zoneinfo/${'x'.repeat(260)}`
    assert.deepEqual(ask(rules, longPath), { mapped: '0', out: '' })
    // 垫片的 redirected() 先做 ZC_OPEN_REDIRECT 的完全相等映射，再做 ZC_PATH_REDIRECT；没设变量时第一段的结果就是全部行为。
    const shimSource = fs.readFileSync(path.resolve(__dirname, 'native', 'glibc-shim.c'), 'utf8')
    assert.match(shimSource, /getenv\("ZC_PATH_REDIRECT"\)/)
    assert.match(shimSource, /if \(redirect_path\(path, out, capacity\)\) return 1;\s*\n\s*return path_redirect\(path, out, capacity\);/)
  })

  test('嵌套启动的判定（1.7.4）：看父进程内核可见的 /proc/<ppid>/exe，不看继承来的 ZCODE_CLI_TOOL', () => {
    const native = path.resolve(__dirname, 'native')
    // 启动器不该再读继承来的 ZCODE_CLI_TOOL 做判定；它自己最后设的那一份要留着（工具子进程和护栏认这一支要用）。
    const launcherSource = fs.readFileSync(path.join(native, 'ldlaunch.c'), 'utf8')
    assert.equal(launcherSource.includes('getenv("ZCODE_CLI_TOOL")'), false, '嵌套判定不该再读继承来的 ZCODE_CLI_TOOL')
    assert.ok(launcherSource.includes('setenv("ZCODE_CLI_TOOL", name, 1)'), '启动器自己设的 ZCODE_CLI_TOOL 要留着')
    const source = path.join(root, 'nested-parent.c')
    const program = path.join(root, 'nested-parent')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。电脑上问启动器判定嵌套启动的那一段 C（ldlaunch.c），不跑启动器的 main。 */',
      '#define main launcher_main',
      '#include "ldlaunch.c"',
      '#undef main',
      'int main(int argc, char **argv) {',
      '    if (argc < 2) return 64;',
      '    if (strcmp(argv[1], "exe") == 0) {',
      '        if (argc < 5) return 64;',
      '        printf("nested=%d\\n", parent_exe_means_nested(argv[2], argv[3], argv[4]));',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[1], "live") == 0) {',
      '        if (argc < 4) return 64;',
      '        printf("nested=%d\\n", parent_is_tool_process(argv[2], argv[3]));',
      '        return 0;',
      '    }',
      '    return 65;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出嵌套启动判定测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出嵌套启动判定测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编嵌套启动判定测试有警告：\n${built.stderr}`)
    const tree = path.join(root, 'nested-tree')
    const libDir = path.join(tree, 'install-lib')
    const toolsDir = path.join(tree, 'files', 'cli')
    const toolBin = path.join(toolsDir, 'rust', 'bin')
    fs.mkdirSync(libDir, { recursive: true })
    fs.mkdirSync(toolBin, { recursive: true })
    fs.writeFileSync(path.join(toolBin, 'cargo'), 'not really cargo\n')
    const alias = path.join(tree, 'alias-to-cli')
    fs.symlinkSync(toolsDir, alias)
    const ask = (exe, extraEnv = {}) => {
      const result = spawnSync(program, ['exe', exe, libDir, toolsDir], { encoding: 'utf8', env: { ...process.env, ...extraEnv } })
      assert.equal(result.status, 0, `问嵌套判定没答上来：${result.stderr}`)
      const at = result.stdout.indexOf('=')
      return result.stdout.slice(at + 1).trim()
    }
    const { GLIBC_SET_IDS } = require(path.join(engineDir, 'guard-rules.cjs'))
    // 本 App 的 glibc 加载器（2.31 和表里每一套）以及启动器自己：算嵌套。
    assert.equal(ask(path.join(libDir, 'libld231.so')), '1', 'libld231.so 父进程该算嵌套')
    for (const id of GLIBC_SET_IDS) assert.equal(ask(path.join(libDir, `libld${id}.so`)), '1', `libld${id}.so 父进程该算嵌套`)
    assert.equal(ask(path.join(libDir, 'libzccli.so')), '1', '启动器自己当父进程该算嵌套')
    assert.equal(ask(`${path.join(libDir, 'libld231.so')} (deleted)`), '1', '被删掉/替换的加载器路径（带 (deleted)）也该算嵌套')
    // files/cli/<工具>/ 下面的程序：算嵌套；经符号链接指到 files/cli 下面的路径也算（解析后比）。
    assert.equal(ask(path.join(toolBin, 'cargo')), '1', 'files/cli/<工具>/ 下的程序当父进程该算嵌套')
    assert.equal(ask(path.join(alias, 'rust', 'bin', 'cargo')), '1', '经符号链接指到 files/cli/<工具>/ 的父进程该算嵌套')
    // 父进程不是工具那一支的（bash / sh / node / 终端 / 别的 App / 同名但不在安装库目录或 files/cli 下面的文件）：都不算。
    const notNested = [
      '/system/bin/bash', '/system/bin/sh', '/system/bin/node', '/system/bin/linker64',
      path.join(libDir, 'libdshnode'), path.join(libDir, 'libld999.so'), path.join(libDir, 'not-a-loader'),
      path.join(tree, 'workspace', 'rustc'),
      path.join(toolsDir, '..', 'cli-home', 'rust', 'tmp', 'x'),
      toolsDir,
      path.join(tree, 'other-app', 'lib', 'arm64', 'libld231.so'),
      path.join(tree, 'other-install', 'lib', 'arm64', 'libzccli.so'),
    ]
    for (const exe of notNested) assert.equal(ask(exe), '0', `${exe} 当父进程不该算嵌套`)
    // 继承来的 ZCODE_CLI_TOOL 再怎么写都不影响判定：bash / sh 里带着它，该不嵌套还是不嵌套；加载器父进程照算。
    assert.equal(ask('/system/bin/bash', { ZCODE_CLI_TOOL: 'rust' }), '0', 'bash 里带 ZCODE_CLI_TOOL=rust 不该被当成嵌套')
    assert.equal(ask('/system/bin/sh', { ZCODE_CLI_TOOL: 'rust' }), '0', 'sh 里带 ZCODE_CLI_TOOL=rust 不该被当成嵌套')
    assert.equal(ask(path.join(libDir, 'libld231.so'), { ZCODE_CLI_TOOL: '' }), '1', '没有 ZCODE_CLI_TOOL 的加载器父进程照样算嵌套')
    // 空路径 / 读不到 /proc（电脑上没有 /proc）：按不嵌套处理（更严）。
    assert.equal(ask(''), '0', '空父进程路径该按不嵌套处理')
    const live = spawnSync(program, ['live', libDir, toolsDir], { encoding: 'utf8' })
    assert.equal(live.status, 0, `问真实父进程判定没答上来：${live.stderr}`)
    assert.equal(live.stdout.trim(), 'nested=0', '电脑上的父进程（node 或读不到 /proc）不该算嵌套')
  })

  test('借判定函数不会把护栏装进本进程', () => {
    // 上面那一步如果走错了路（把 file-guard.cjs 当普通模块加载了），这个进程的 fs 和 child_process 就已经被包装过。
    assert.equal(globalThis[Symbol.for('zcode.p26.fileGuard')], undefined, 'writeGuardRules 不该把护栏装进调用它的进程')
    assert.equal(String(require('node:child_process').spawn).includes('native'), false)
  })

  test('「整个存储」那一档不限制范围', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const file = writeGuardRules({ env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'storage', HOME: home }, log: () => {} })
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(written.rw, ['/'])
    assert.equal(written.scope, 'storage')
  })

  test('算不出来的时候如实返回 null、不写文件', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const notes = []
    assert.equal(writeGuardRules({ env: { HOME: home }, log: line => notes.push(line) }), null)
    assert.match(notes[0], /no app dir/)
    assert.equal(writeGuardRules({ env: { ZCODE_P26_APP_DIR: appDir }, engineDir: path.join(root, 'no-such-engine'), log: line => notes.push(line) }), null)
    assert.ok(notes.some(line => /did not provide/.test(line)))
  })

  test('编出来的护栏和启动器把起进程的入口都导出了，垫片把自己的包装都导出了', () => {
    // 编出来的 C 程序是加载进 zc-run 跑的，它调的 execve、system 这些要能绑到护栏的包装上：包装没导出就等于没有。
    // 2026-12-13 查到两处：execveat、system、popen 以前根本没有包装；垫片编的时候带着 -fvisibility=hidden、函数没标可见性，
    // 结果一个符号都没导出，路径重定向和 DNS 其实是空的。
    const jni = path.resolve(__dirname, '..', 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')   // 这个文件里的 root 是临时目录，仓库根目录要另取
    // 2026-12-17 又补了 execl / execle / execlp：glibc 的 execl 在 libc 内部直接发 __execve、不走钩住的 execve，外置 Octave 的 system() 就是它。
    const entries = ['execve', 'execv', 'execvp', 'execvpe', 'execl', 'execle', 'execlp', 'execveat', 'fexecve', 'posix_spawn', 'posix_spawnp', 'system', 'popen', 'setenv', 'putenv', 'unsetenv']
    for (const file of ['libzcguard.so', 'libzcrun.so', 'libzcguard31.so']) {
      const exported = elfExports(path.join(jni, file))
      for (const name of entries) assert.ok(exported.has(name), `${file} 没有导出 ${name}`)
    }
    const shim = elfExports(path.join(jni, 'libzcshim.so'))
    for (const name of [
      'open', 'open64', 'openat', 'openat64', '__open_2', '__openat_2', 'fopen', 'fopen64', 'getaddrinfo',
      'opendir', 'stat', 'lstat', 'fstatat', 'scandir', 'scandirat', 'access', 'faccessat', 'readlink', 'readlinkat', 'realpath',
      '__readlinkat_chk', '__realpath_chk', 'getpwuid', 'getpwnam',
    ]) {
      assert.ok(shim.has(name), `libzcshim.so 没有导出 ${name}`)
    }
    // 目录 / 属性这一族：都有包装，都是「先 replace_path 映射、再转给真函数」，不自己发系统调用（护栏排前面已经按原始路径判过）。
    const shimSource = fs.readFileSync(path.resolve(__dirname, 'native', 'glibc-shim.c'), 'utf8')
    const sectionStart = shimSource.indexOf('/* ── 2.1')
    const sectionEnd = shimSource.indexOf('/* ── 3. getaddrinfo')
    assert.ok(sectionStart > 0 && sectionEnd > sectionStart, 'glibc-shim.c 里找不到 2.1 节（目录/属性包装）')
    const section = shimSource.slice(sectionStart, sectionEnd)
    const wrapperBlocks = section.split(/\n(?=EXPORT\s)/).filter((block) => block.startsWith('EXPORT'))
    const wrappedNames = wrapperBlocks.map((block) => /^EXPORT\s+.*?\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(block)?.[1]).filter(Boolean)
    for (const name of ['opendir', 'stat', 'lstat', 'fstatat', 'scandir', 'scandirat', 'access', 'faccessat', 'readlink', 'readlinkat', 'realpath']) {
      assert.ok(wrappedNames.includes(name), `glibc-shim.c 里没有 ${name} 的 EXPORT 包装`)
    }
    for (const block of wrapperBlocks) {
      assert.match(block, /replace_path\(/, `垫片这个包装没有走 replace_path 映射：\n${block}`)
      assert.match(block, /REAL\(|real_stat\(|real_lstat\(|real_fstatat\(/, `垫片这个包装没有转给真函数：\n${block}`)
      assert.doesNotMatch(block, /syscall/, `垫片这个包装不许自己发系统调用：\n${block}`)
    }
    // 没设 ZC_PATH_REDIRECT、或者路径不落在前缀下：replace_path 原样返回原路径（和以前完全一样）。
    assert.match(section, /if \(!path \|\| path\[0\] != '\/' \|\| !path_redirect\(path, buffer, capacity\)\) return path;/)
    assert.match(shimSource, /const char \*rules = getenv\("ZC_PATH_REDIRECT"\);\s*\n\s*if \(!rules \|\| !rules\[0\]\) return 0;/)
    // 2.2 节（1.7.2）：问「自己在哪」时如实回答——只有启动器设了 ZC_SELF_EXE 的工具（清单里声明了 selfExe）才走；
    // 没设变量的工具，readlink / readlinkat / realpath / 加固版都原样转给真函数，和以前一字不差。
    const selfStart = shimSource.indexOf('/* ── 2.2')
    assert.ok(selfStart > sectionStart && selfStart < sectionEnd, 'glibc-shim.c 里找不到 2.2 节（/proc/self/exe 如实回答）')
    const answer = shimSource.slice(selfStart, sectionEnd)
    assert.match(answer, /const char \*program = getenv\("ZC_SELF_EXE"\);\s*\n\s*if \(!program \|\| !program\[0\] \|\| !path\) return NULL;/)
    // 只认这三种写法：/proc/self/exe、/proc/thread-self/exe、/proc/<自己的 pid>/exe；别的进程的不答。
    assert.match(answer, /strcmp\(path, "\/proc\/self\/exe"\) == 0 \|\| strcmp\(path, "\/proc\/thread-self\/exe"\) == 0/)
    assert.match(answer, /strcmp\(scan, "\/exe"\) != 0\) return NULL;/)
    assert.match(answer, /== getpid\(\) \? program : NULL;/)
    for (const name of ['readlink', 'readlinkat', 'realpath', '__readlinkat_chk', '__realpath_chk']) {
      const block = wrapperBlocks.find((candidate) => new RegExp(`^EXPORT\\s+.*?\\b${name}\\s*\\(`).test(candidate))
      assert.ok(block, `2.1 / 2.2 节里没有 ${name} 的 EXPORT 包装`)
      assert.match(block, /const char \*self = self_exe_answer\(path\);\s*\n\s*if \(self\)/, `${name} 没有先问「是不是在问自己」`)
      assert.match(block.slice(block.indexOf('self_exe_answer')), /return answer_(link|real)\(self/, `${name} 问到自己时没有按 ZC_SELF_EXE 回答`)
    }
    // 护栏不认 ZC_SELF_EXE：它认进程身份走的是裸系统调用，不受垫片如实回答的影响。
    assert.equal(fs.readFileSync(path.resolve(__dirname, 'native', 'guard.c'), 'utf8').includes('ZC_SELF_EXE'), false, '护栏不该认 ZC_SELF_EXE')
    // 1.7.4：passwd 如实回答（ZC_PASSWD，见 glibc-shim.c 第 5 节）：只认这个变量；没有就转给真函数；护栏不认它。
    assert.match(shimSource, /getenv\("ZC_PASSWD"\)/, 'glibc-shim.c 里没有 ZC_PASSWD 的读取')
    assert.match(shimSource, /EXPORT struct passwd \*getpwuid\(uid_t uid\) \{[\s\S]*?REAL\(getpwuid\)\(uid\)/, 'getpwuid 包装没有转给真函数')
    assert.match(shimSource, /EXPORT struct passwd \*getpwnam\(const char \*name\) \{[\s\S]*?REAL\(getpwnam\)\(name\)/, 'getpwnam 包装没有转给真函数')
    assert.equal(fs.readFileSync(path.resolve(__dirname, 'native', 'guard.c'), 'utf8').includes('ZC_PASSWD'), false, '护栏不该认 ZC_PASSWD')
    // 启动器：规则里的 passwd 字段读法 + 设 ZC_PASSWD 并读回核对。
    const launcherSource = fs.readFileSync(path.resolve(__dirname, 'native', 'ldlaunch.c'), 'utf8')
    assert.match(launcherSource, /static int passwd_field\(const char \*tool_open, const char \*tool_close\)/, 'ldlaunch.c 里没有 passwd_field')
    assert.match(launcherSource, /setenv\("ZC_PASSWD", passwd_expected, 1\)/, 'ldlaunch.c 没有设 ZC_PASSWD')
    assert.match(launcherSource, /getenv\("ZC_PASSWD"\)[\s\S]*?strcmp\(checked, passwd_expected\)/, 'ldlaunch.c 没有读回核对 ZC_PASSWD')
    // glibc 版护栏起安卓程序时要把垫片从预加载串里去掉：它得知道垫片叫什么（和自己同一个目录下的 libzcshim.so）。
    for (const file of ['libzcguard.so', 'libzcguard31.so']) assert.ok(fs.readFileSync(path.join(jni, file)).includes(Buffer.from('/libzcshim.so')), `${file} 里没有垫片的名字`)
  })

  test('glibc 版的护栏和垫片不再依赖 dlsym；被钩的名字在 glibc 里不是 IFUNC、也没有第二个版本', () => {
    // 1.6.8：glibc 版改成自己查符号表（tools/native/next-symbol.h）。原因两个：dlsym 只在 libdl.so.2 里，不链 libdl 的
    // 程序一调被钩住的函数就崩；dlsym 内部还要 calloc，撞上正在初始化的分配器会自锁卡死（官方 rustc 的 jemalloc）。
    // 设备上跑不了 glibc 版（arm64 的 glibc 程序），这里钉住它的前提；卡不卡死由 tools/test-glibc-guard-on-device.cjs 验。
    const jni = path.resolve(__dirname, '..', 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
    for (const file of ['libzcguard31.so', 'libzcshim.so']) {
      const imports = elfImports(path.join(jni, file))
      assert.ok(!imports.has('dlsym'), `${file} 还引用着 dlsym`)
      assert.ok(imports.has('dl_iterate_phdr'), `${file} 没有引用 dl_iterate_phdr（next_symbol 靠它）`)
    }
    // 安卓版不动（bionic 那边链着 libdl，没有这两个问题；换掉等于让最关键的那一层重跑全套）。
    assert.ok(elfImports(path.join(jni, 'libzcguard.so')).has('dlsym'), 'libzcguard.so 不该跟着换')
    // next_symbol 查符号表时不看版本、也不调 IFUNC 的解析函数（dlsym 两样都做）。所以被钩的名字在 libc.so.6 里
    // 必须是唯一的、而且是普通函数——否则「真正的 open」可能取到另一个版本或者一个解析函数。
    const source = fs.readFileSync(path.resolve(__dirname, 'native', 'guard.c'), 'utf8')
    const hooked = [...source.matchAll(/^DEFINE_REAL\([^,]+,\s*([A-Za-z0-9_]+),/gm)].map(match => match[1])
    assert.ok(hooked.length >= 60, `从 guard.c 里只认出了 ${hooked.length} 个被钩的函数`)
    const libc = elfDynsyms(path.join(engineDir, 'glibc', 'libc.so.6')).filter(entry => entry.shndx !== 0)
    for (const name of new Set(hooked)) {
      const found = libc.filter(entry => entry.name === name)
      assert.ok(found.length <= 1, `libc.so.6 里有 ${found.length} 个 ${name}（next_symbol 不看版本，取到哪一个不确定）`)
        for (const entry of found) assert.notEqual(entry.info & 0xf, 10, `libc.so.6 的 ${name} 是 IFUNC（next_symbol 不调它的解析函数）`)
    }
    // P1-1：remove 必须在被钩名单里，且三个含 guard.c 的原生库（libzcguard / libzcguard31 / libzcrun）都实际导出了 remove。
    assert.ok(hooked.includes('remove'), 'guard.c 没钩 remove——Lua os.remove 会绕过窄权限删除范围外文件')
    for (const lib of ['libzcguard.so', 'libzcguard31.so', 'libzcrun.so']) {
      assert.ok(elfExports(path.join(jni, lib)).has('remove'), `${lib} 的动态符号表里没有导出 remove（没重编？）`)
    }
  })

  test('P1-1 Lua os.remove 反例：liblua5.4.so.0 确实 import libc remove，且重编后的 remove 包装按写判 judge、越界删除被拒', () => {
    const jni = path.resolve(__dirname, '..', 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
    // 1) 真实 liblua5.4.so.0 的 dynsym：UND remove@GLIBC_2.17（证明 Lua os.remove 走的就是这个入口，不是 unlink）。
    const material = resolveLibluaMaterial()
    const luaSo = path.join(root, 'liblua5.4.so.0')
    if (material.soPath) {
      fs.copyFileSync(material.soPath, luaSo)
    } else {
      const extract = [
        'import sys, io, tarfile',
        'raw = open(sys.argv[1], "rb").read(); off = 8',
        'while off < len(raw):',
        '    hdr = raw[off:off+60]; off += 60',
        '    name = hdr[:16].decode().strip().rstrip("/"); size = int(hdr[48:58].decode().strip())',
        '    body = raw[off:off+size]; off += size + (size & 1)',
        '    if name.startswith("data.tar"):',
        '        t = tarfile.open(fileobj=io.BytesIO(body), mode="r:*")',
        '        for m in t.getmembers():',
        '            if m.name.endswith("liblua5.4.so.0.0.0"):',
        '                open(sys.argv[2], "wb").write(t.extractfile(m).read()); sys.exit(0)',
        'sys.exit(2)',
      ].join('\n')
      const py = spawnSync('python3', ['-I', '-c', extract, material.debPath, luaSo], { encoding: 'utf8' })
      assert.equal(py.status, 0, `解 liblua5.4.so.0 失败：${py.stderr}`)
    }
    assert.ok(isAarch64Elf(luaSo), `liblua5.4.so.0 必须是 aarch64 ELF64：${material.source}`)
    assert.ok(elfImports(luaSo).has('remove'), 'liblua5.4.so.0 没有 import remove（Lua os.remove 入口变了？）')
    for (const lib of ['libzcguard31.so', 'libzcguard.so', 'libzcrun.so']) {
      assert.ok(elfExports(path.join(jni, lib)).has('remove'), `${lib} 没有导出 remove`)
    }

    // 2) 把 guard.c 里真实的 remove 包装源码原样抽出来，配上一个只放行工作区前缀的 judge stub 编成宿主 C 程序实跑：
    //    工作区内文件/目录删除成功；范围外文件经 lua_os_remove（remove==0 ? 1 : 0 语义）和范围外目录删除均被 EACCES 拒绝且原文件不动。
    const guardSource = fs.readFileSync(path.resolve(__dirname, 'native', 'guard.c'), 'utf8')
    const wrapperMatch = guardSource.match(/^VIS BEGIN\(int, remove, \(const char \*path\)\)\s*\n[\s\S]*?return REAL\(remove\)\(path\);\n\}/m)
    assert.ok(wrapperMatch, '从 guard.c 抽不到 remove 包装函数')
    const wrapperCode = wrapperMatch[0]
    assert.ok(wrapperCode.includes('judge(AT_FDCWD, path, WRITE, 0)'), 'remove 包装必须按 WRITE, 0 调 judge')

    const cSource = [
      '#include <stdio.h>',
      '#include <stdlib.h>',
      '#include <string.h>',
      '#include <errno.h>',
      '#include <fcntl.h>',
      '#include <unistd.h>',
      '#include <sys/stat.h>',
      '#define VIS',
      '#define BEGIN(return_type, name, parameters) return_type name parameters {',
      '#define REAL(name) r_##name',
      '#define DENY(code) do { errno = (code); return -1; } while (0)',
      '#define WRITE 1',
      'static char allowed_root[4096];',
      'static int last_need = -1, last_flags = -1, judge_calls = 0, real_calls = 0;',
      'static int judge(int dirfd, const char *path, int need, int flags) {',
      '    judge_calls++; last_need = need; last_flags = flags;',
      '    size_t n = strlen(allowed_root);',
      '    if (dirfd != AT_FDCWD || strncmp(path, allowed_root, n) != 0 || path[n] != \'/\') return EACCES;',
      '    return 0;',
      '}',
      'static int r_remove(const char *path) {',
      '    real_calls++;',
      '    if (unlink(path) == 0) return 0;',
      '    int saved = errno;',
      '    if (rmdir(path) == 0) return 0;',
      '    errno = saved; return -1;',
      '}',
      wrapperCode,
      '/* Lua 5.4 loslib.c os_remove：luaL_fileresult(L, remove(filename) == 0, filename) */',
      'static int lua_os_remove(const char *filename) { return remove(filename) == 0 ? 1 : 0; }',
      'static void must_write(const char *p) { FILE *f = fopen(p, "w"); if (!f) { perror("fopen"); exit(90); } fputs("precious", f); fclose(f); }',
      'int main(int argc, char **argv) {',
      '    if (argc != 3) return 64;',
      '    if (snprintf(allowed_root, sizeof allowed_root, "%s", argv[1]) >= (int)sizeof allowed_root) return 65;',
      '    char p[4096]; struct stat st;',
      '    snprintf(p, sizeof p, "%s/ws-a.txt", allowed_root); must_write(p);',
      '    judge_calls = real_calls = 0;',
      '    if (remove(p) != 0 || access(p, F_OK) == 0 || judge_calls != 1 || real_calls != 1 || last_need != WRITE || last_flags != 0) { fprintf(stderr, "case1 allowed file remove failed\\n"); return 1; }',
      '    snprintf(p, sizeof p, "%s/empty-dir", allowed_root); if (mkdir(p, 0700) != 0) return 2;',
      '    if (remove(p) != 0 || stat(p, &st) == 0) { fprintf(stderr, "case2 allowed dir remove failed\\n"); return 2; }',
      '    snprintf(p, sizeof p, "%s/secret.txt", argv[2]); must_write(p);',
      '    judge_calls = real_calls = 0; errno = 0;',
      '    if (lua_os_remove(p) != 0 || errno != EACCES || judge_calls != 1 || real_calls != 0 || last_need != WRITE || access(p, F_OK) != 0) { fprintf(stderr, "case3 lua os.remove outside file not blocked: errno=%d real=%d\\n", errno, real_calls); return 3; }',
      '    FILE *check = fopen(p, "r"); char buf[32] = {0}; if (!check || !fgets(buf, sizeof buf, check) || strcmp(buf, "precious") != 0) return 33; fclose(check);',
      '    snprintf(p, sizeof p, "%s", argv[2]);',
      '    real_calls = 0; errno = 0;',
      '    if (remove(p) != -1 || errno != EACCES || real_calls != 0 || stat(p, &st) != 0 || !S_ISDIR(st.st_mode)) { fprintf(stderr, "case4 outside dir remove not blocked\\n"); return 4; }',
      '    snprintf(p, sizeof p, "%s/missing.txt", allowed_root);',
      '    errno = 0;',
      '    if (remove(p) != -1 || errno != ENOENT) { fprintf(stderr, "case5 missing errno wrong: %d\\n", errno); return 5; }',
      '    printf("remove-harness-ok\\n");',
      '    return 0;',
      '}',
    ].join('\n')
    const cFile = path.join(root, 'remove-harness.c')
    const binFile = path.join(root, 'remove-harness')
    fs.writeFileSync(cFile, cSource)
    const cc = spawnSync('cc', ['-O2', '-Wall', '-Wextra', cFile, '-o', binFile], { encoding: 'utf8' })
    assert.equal(cc.status, 0, `remove 包装测试程序编不过：${cc.stderr}`)
    assert.equal(cc.stderr, '', `remove 包装测试程序有编译警告：${cc.stderr}`)

    const ws = path.join(root, 'remove-ws')
    const outside = path.join(root, 'remove-outside')
    fs.mkdirSync(ws, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const run = spawnSync(binFile, [ws, outside], { encoding: 'utf8' })
    assert.equal(run.status, 0, `remove 包装反例未通过：${run.stdout}\n${run.stderr}`)
    assert.match(run.stdout, /remove-harness-ok/)
  })

  test('垫片把被拦的系统调用如实回成 ENOSYS，accept 转给了 accept4（1.6.9）', () => {
    // 1.6.9 在 REDMI K100（Android 17）的 App 进程里查明两件事。调试身份（adb run-as）和 /data/local/tmp 下没有
    // 系统调用白名单，所以以前在那些地方测都是绿的；这里钉住源码和编出来的库，真机上的实际表现由
    // tools/test-glibc-guard-on-device.cjs 验。
    //   1. SIGSYS 处理函数什么都不做直接返回的话，被拦的调用对外返回的是它自己的第一个参数（传 0x55 返回 0x55）——假成功；
    //   2. glibc 2.31 arm64 的 accept() 发的是老系统调用号 202，App 进程的白名单里只有 accept4（242）。
    const jni = path.resolve(__dirname, '..', 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
    const source = fs.readFileSync(path.resolve(__dirname, 'native', 'glibc-shim.c'), 'utf8')
    const body = pattern => {
      const found = source.match(pattern)
      assert.ok(found, `垫片源码里找不到 ${pattern}`)
      return found[1]
    }
    // 处理函数：把上下文里的返回值寄存器（aarch64 的 x0）写成 -ENOSYS；context 为空不动；不调任何别的函数
    // （异步信号不安全，也可能失败）。
    const handler = body(/static void on_sigsys\(int signal, siginfo_t \*info, void \*context\) \{([\s\S]*?)\n\}/)
    assert.match(handler, /uc_mcontext\.regs\[0\]\s*=.*-ENOSYS;/, '处理函数没有通过 uc_mcontext 把返回值写成 -ENOSYS')
    assert.match(handler, /if \(!context\) return;/, '处理函数没有防 context 为空')
    const calls = handler.replace(/\bif\s*\(/g, '').match(/\b[A-Za-z_]\w*\s*\(/g) || []
    assert.deepEqual(calls, [], `处理函数里不许调别的函数：${calls}`)
    // accept 的包装：导出了，里面调真正的 accept4（flags = 0），不是自己发系统调用。
    const wrapper = body(/EXPORT int accept\(int fd, struct sockaddr \*addr, socklen_t \*addrlen\) \{([\s\S]*?)\n\}/)
    assert.match(wrapper, /REAL\(accept4\)\(fd, addr, addrlen, 0\)/, 'accept 的包装没有转给 accept4（flags 应当是 0）')
    assert.doesNotMatch(wrapper, /syscall/, 'accept 的包装不许自己发系统调用（202 在 App 进程里被拦）')
    const shimFile = path.join(jni, 'libzcshim.so')
    assert.ok(elfExports(shimFile).has('accept'), 'libzcshim.so 没有导出 accept')
    assert.ok(fs.readFileSync(shimFile).includes(Buffer.from('accept4')), 'libzcshim.so 里没有 accept4 这个名字（next_symbol 靠它找真正的函数）')
    // next_symbol("accept4") 不会取错对象：和上面护栏那一条同一个前提——垫片要的那几个名字在每一套 libc 里
    // 要么没有、要么恰好一个而且不是 IFUNC（stat / lstat / fstatat 在 2.31 里没有，2.33 起才导出；垫片里有 __xstat 那套退路）。
    const libcDirs = ['glibc', ...require(path.join(engineDir, 'guard-rules.cjs')).GLIBC_SET_IDS.map((id) => `glibc${id}`)]
    const libcSets = libcDirs.map((dir) => elfDynsyms(path.join(engineDir, dir, 'libc.so.6')).filter(entry => entry.shndx !== 0))
    for (const [, name] of source.matchAll(/^DEFINE_REAL\([^,]+,\s*([A-Za-z0-9_]+),/gm)) {
      let seen = 0
      for (const libc of libcSets) {
        const found = libc.filter(entry => entry.name === name)
        assert.ok(found.length <= 1, `libc.so.6 里有 ${found.length} 个 ${name}（垫片的 next_symbol 要它最多一个）`)
        if (found.length) {
          seen++
          assert.notEqual(found[0].info & 0xf, 10, `libc.so.6 的 ${name} 是 IFUNC（next_symbol 不调它的解析函数）`)
        }
      }
      assert.ok(seen >= 1, `三套 libc 里都没有 ${name}（垫片的 DEFINE_REAL 写错了？）`)
    }
  })

  // ── 2. 引擎护栏起子进程 ─────────────────────────────────────────────────
  const child = `
    const childProcess = require('node:child_process')
    const spawned = childProcess.spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, rules: process.env.ZCODE_GUARD_RULES || null }))'], { encoding: 'utf8' })
    process.stdout.write(spawned.stdout)
  `
  const envWith = extra => ({ PATH: process.env.PATH, HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine'), ZCODE_NATIVE_DIR: nativeDir, ZCODE_GUARD_RULES: '/x/run/guard-rules.json', ...extra })
  const run = env => spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), '-e', child], { encoding: 'utf8', env })

  test('开关开着：子进程的环境里有护栏库和规则文件', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: fakeGuard, rules: '/x/run/guard-rules.json' })
  })

  test('开关没开：不放', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '0' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
  })

  test('护栏库不在：不放，并且日志里说明', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1', ZCODE_NATIVE_DIR: path.join(root, 'empty') }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
    assert.match(result.stderr, /native guard is on, but .* does not exist/)
  })

  test('「整个存储」那一档：引擎护栏本来就不限制范围，不放', () => {
    const result = run(envWith({ ZCODE_NATIVE_GUARD: '1', ZCODE_P26_FILE_SCOPE: 'storage' }))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { preload: null, rules: '/x/run/guard-rules.json' })
  })

  test('调用方自己给了环境：在它的基础上加，不动它给的那个对象', () => {
    // 起一个子进程，让它用自己给的环境再起一个，然后打印出来。
    const nested = `
      const childProcess = require('node:child_process')
      const mine = { PATH: process.env.PATH, MY_OWN: 'kept' }
      const spawned = childProcess.spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, own: process.env.MY_OWN || null }))'], { encoding: 'utf8', env: mine })
      process.stdout.write(spawned.stdout + JSON.stringify({ untouched: Object.keys(mine) }))
    `
    const result = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), '-e', nested], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '1' }) })
    assert.equal(result.status, 0, result.stderr)
    const [line, tail] = result.stdout.split('\n')
    assert.deepEqual(JSON.parse(line), { preload: fakeGuard, own: 'kept' })
    assert.deepEqual(JSON.parse(tail), { untouched: ['PATH', 'MY_OWN'] })
  })

  test('exec、execFile（和同步版）、fork 起的子进程也带上护栏库和规则文件', () => {
    // 这几个入口在 Node 内部不走导出的 child_process.spawn，以前拿不到（2026-12-11 用探针证实）。
    // 每个入口起一个子进程，让它把自己的环境打印出来；fork 要一个真正的脚本文件，写在护栏允许的主目录里。
    const viaExecFamily = `
      const childProcess = require('node:child_process')
      const fs = require('node:fs'), path = require('node:path')
      const assert = require('node:assert/strict')
      const probe = path.join(process.env.HOME, 'zc-exec-probe-' + process.pid + '.cjs')   // 写在主目录里：这个用例的临时目录在允许范围之外
      fs.writeFileSync(probe, 'console.log(JSON.stringify({ preload: process.env.LD_PRELOAD || null, rules: process.env.ZCODE_GUARD_RULES || null }))')
      // exec / execSync 的命令文本里不能出现 node 的路径（开发机上它在允许范围之外，命令文本检查会拒）：
      // 用一个主目录里的小脚本转一下，node 的路径通过环境变量给它。
      const launcher = path.join(process.env.HOME, 'zc-exec-probe.sh')
      fs.writeFileSync(launcher, '#!/bin/sh\\nexec "$ZC_NODE" "$ZC_PROBE"\\n', { mode: 0o755 })
      const withNode = { env: { ...process.env, ZC_NODE: process.execPath, ZC_PROBE: probe } }
      const expected = JSON.stringify({ preload: ${JSON.stringify(fakeGuard)}, rules: '/x/run/guard-rules.json' }) + '\\n'
      const callback = fn => new Promise((resolve, reject) => fn((error, stdout) => error ? reject(error) : resolve(stdout)))
      ;(async () => {
        assert.equal(await callback(done => childProcess.execFile(process.execPath, [probe], done)), expected)
        assert.equal(await callback(done => childProcess.execFile(process.execPath, [probe], { cwd: process.env.HOME }, done)), expected)   // 带上调用方自己的选项
        assert.equal(await callback(done => childProcess.exec(launcher, withNode, done)), expected)
        assert.equal(String(childProcess.execFileSync(process.execPath, [probe])), expected)
        assert.equal(String(childProcess.execSync(launcher, withNode)), expected)
        const forked = await new Promise((resolve, reject) => {
          const child = childProcess.fork(probe, [], { silent: true })   // fork 默认让子进程继承输出，想读到要显式要管道
          let text = ''
          child.stdout.on('data', chunk => { text += chunk })
          child.on('error', reject)
          child.on('close', () => resolve(text))
        })
        assert.equal(forked, expected)
        fs.rmSync(probe, { force: true })
        fs.rmSync(launcher, { force: true })
        console.log('exec family ok')
      })().catch(error => { console.error(error); process.exit(1) })
    `
    // 父进程要从脚本文件启动，不能用 -e：fork 会把启动参数（-e 和整段脚本）原样带给子进程。
    const parent = path.join(home, 'exec-family.cjs')
    fs.writeFileSync(parent, viaExecFamily)
    const result = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), parent], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '1' }) })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /exec family ok/)
    // 开关关着：这几个入口也不放（和 spawn 一样）。
    fs.writeFileSync(parent, viaExecFamily.replace(JSON.stringify(fakeGuard), 'null'))   // 模板已经展开过了，替换展开后的那个路径
    const off = spawnSync(process.execPath, ['--require', path.join(engineDir, 'file-guard.cjs'), parent], { encoding: 'utf8', env: envWith({ ZCODE_NATIVE_GUARD: '0' }) })
    assert.equal(off.status, 0, off.stderr)
    assert.match(off.stdout, /exec family ok/)
  })

  test('原生库目录的校验清单和目录里的文件对得上（tools/jni-manifest.py --check）', () => {
    // 这份清单以前没人核对：1.6.4 发出去的那份就有 3 行对不上、1 个没登记（2026-12-11 查明）。
    // 现在只有一个地方写它，出包前和这里各核对一遍。
    const check = spawnSync('python3', ['-I', path.resolve(__dirname, 'jni-manifest.py'), '--check'], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr || check.stdout)
    assert.match(check.stdout, /都在清单里，sha256 全部一致/)
  })

  test('编出来的四个原生程序和源码对得上', () => {
    const check = spawnSync('bash', [path.resolve(__dirname, 'build-native.sh'), '--check'], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr || check.stdout)
    assert.match(check.stdout, /都和源码对得上/)
  })

  test('builtin 规则（1.7.4）：cliPolicy.builtin 和 tools / cc 平级，十个命令各有 { env }、占位符展开且无危险名；原生 C 解析器忽略它（窄权限结果不变）', () => {
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
    const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine'), ZCODE_NATIVE_DIR: nativeDir }
    const rulesFile = writeGuardRules({ env, log: () => {} })
    const written = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    const policy = written.cliPolicy
    const real = (target) => { try { return fs.realpathSync(target) } catch { return target } }
    // 1.7.4 runtimeLaunch（借运行时工具的工具，SQLLine）：和 tools / cc / builtin 平级，不带 tools 键；
    // 下面把全部非 tools 字段（含 runtimeLaunch）挪到 tools 前面的 reordered 用例同时验证原生解析不受影响。
    assert.ok(policy.runtimeLaunch && typeof policy.runtimeLaunch === 'object', '规则里没有 cliPolicy.runtimeLaunch')
    assert.deepEqual(Object.keys(policy.runtimeLaunch), ['sqlline', 'ocr', 'latex'])
    for (const [name, rule] of Object.entries(policy.runtimeLaunch)) {
      assert.deepEqual(Object.keys(rule), ['jvm', 'classpath', 'main', 'defaults', 'locale'], `${name} 的规则形状不对`)
      if (name !== 'sqlline') {
        assert.equal(rule.classpath, '', `${name} 是 Python 模式，不该有类路径`)
        assert.ok(rule.main.endsWith(`/bin/${name}_main.py`), `${name} 的入口脚本不对`)
        assert.equal(rule.jvm.some((arg) => arg.startsWith('-D') || arg.startsWith('-Xmx')), false, `${name} 不该有 JVM 参数`)
      }
    }
    assert.equal('tools' in policy.runtimeLaunch, false, 'cliPolicy.runtimeLaunch 里不许有 tools 键')
    assert.equal(JSON.stringify(policy).split('"tools"').length - 1, 1, 'cliPolicy 里只能有一个 "tools" 键')
    // 形状：和 tools / cc 平级；十个命令，每个条目只有 env；cliPolicy 里只有一个 "tools" 键。
    assert.ok(policy.builtin, '规则里没有 cliPolicy.builtin')
    assert.deepEqual(Object.keys(policy.builtin), ['make', 'git', 'node', 'jq', 'rg', 'tree', 'patch', 'zip', 'xz', '7zz'])
    assert.equal('tools' in policy.builtin, false, 'cliPolicy.builtin 里不许有 tools 键')
    assert.equal(JSON.stringify(policy).split('"tools"').length - 1, 1, 'cliPolicy 里只能有一个 "tools" 键')
    const appReal = real(appDir)
    const engineReal = real(path.join(appDir, 'files', 'engine'))
    const nativeReal = real(nativeDir)
    const binPath = `${appReal}/files/bin:/system/bin:/system/xbin`
    const forbidden = ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'GCONV_PATH', 'LOCPATH', 'NLSPATH', 'HOSTALIASES', 'GLIBC_TUNABLES', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'BASH_ENV', 'ENV', 'PYTHONPATH', 'PIP_INDEX_URL', 'SSL_CERT_FILE', 'ZCODE_GUARD_MODE', 'ZC_DNS']
    for (const [name, entry] of Object.entries(policy.builtin)) {
      assert.deepEqual(Object.keys(entry), ['env'], `${name} 的条目形状该是 { env }`)
      for (const [key, value] of Object.entries(entry.env)) {
        assert.equal(typeof value, 'string');
        assert.ok(value.length > 0, `${name} 的 ${key} 是空值`);
        assert.equal(/[\u0000-\u001f\u007f]/.test(value), false, `${name} 的 ${key} 有控制字符`);
        assert.equal(/[{]/.test(value), false, `${name} 的 ${key} 还有没展开的占位符：${value}`);
        assert.equal(forbidden.includes(key) || key.startsWith('LD_') || key.startsWith('ZC_') || key.startsWith('ZCODE_GUARD_') || key.startsWith('PYTHON') || key.startsWith('PIP_') || key.startsWith('SSL_CERT_'), false, `${name} 里出现了危险变量名 ${key}`);
      }
      assert.equal(entry.env.PATH, binPath, `${name} 的 PATH 不对`);
    }
    assert.deepEqual(policy.builtin.make.env, {
      PATH: binPath,
      HOME: `${appReal}/cache/builtin/make/home`,
      TMPDIR: `${appReal}/cache/builtin/make/tmp`,
    }, '这个 App 没有 GCC 数据：make 不该写 ZCODE_GCC_FLAGS');
    assert.equal(policy.builtin.git.env.HOME, `${appReal}/cache/builtin/git/home`);
    assert.equal(policy.builtin.git.env.TMPDIR, `${appReal}/cache/builtin/git/tmp`);
    assert.equal(policy.builtin.git.env.GIT_EXEC_PATH, `${appReal}/files/bin`);
    assert.equal(policy.builtin.git.env.GIT_TEMPLATE_DIR, `${engineReal}/git-core/templates`);
    assert.equal(policy.builtin.git.env.ZCODE_NODE_BIN, `${nativeReal}/libdshnode.so`);
    assert.equal(policy.builtin.git.env.ZCODE_ENGINE_DIR, engineReal);
    assert.equal(policy.builtin.git.env.GIT_CONFIG_VALUE_0, `${engineReal}/git-core/no-hooks`);
    assert.equal(policy.builtin.git.env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(policy.builtin.git.env.GIT_AUTHOR_NAME, '涂鸦zcode');
    assert.equal(policy.builtin.git.env.GIT_AUTHOR_EMAIL, 'zcode@localhost');
    assert.deepEqual(policy.builtin.node.env, {
      PATH: binPath,
      HOME: `${appReal}/cache/builtin/node/home`,
      TMPDIR: `${appReal}/cache/builtin/node/tmp`,
    });
    for (const name of ['jq', 'rg', 'tree']) assert.deepEqual(policy.builtin[name].env, { PATH: binPath });
    for (const name of ['patch', 'zip', 'xz']) assert.deepEqual(policy.builtin[name].env, { PATH: binPath, TMPDIR: `${appReal}/cache/builtin/${name}/tmp` });
    assert.deepEqual(policy.builtin['7zz'].env, { PATH: binPath, TMPDIR: `${appReal}/cache/builtin/7zz/tmp`, HOME: `${appReal}/cache/builtin/7zz/home` });
    // 原有的 tools 没被改：几个 deepEqual 照旧。
    assert.deepEqual(policy.tools.libtv, { memoryMb: 128, systemTimezone: true });
    assert.deepEqual(policy.tools.python, { memoryMb: 256, deps: 'py-ext', userBase: true, systemTimezone: true });

    // 原生 C 解析器（tools/native/cli-policy.h）忽略 cliPolicy.builtin：zc_cli_policy_tool 取到的还是 tools；
    // 把 builtin 挪到 tools 前面也一样；窄权限方案（zc_cli_narrow_plan）的结果和没有 builtin 时一字不差。
    const native = path.resolve(__dirname, 'native')
    const source = path.join(root, 'builtin-policy-probe.c')
    const program = path.join(root, 'builtin-policy-probe')
    fs.writeFileSync(source, [
      '/* 由 tools/test-native-guard.cjs 生成。带 cliPolicy.builtin 时问原生规则解析（cli-policy.h）：tools / 窄权限都不受影响。 */',
      '#include "cli-policy.h"',
      'static int host_resolve(const char *path, char *out, size_t capacity) {',
      '    char *resolved = realpath(path, out);',
      '    return resolved != NULL && strlen(resolved) < capacity;',
      '}',
      'static char *slurp(const char *path) {',
      '    FILE *file = fopen(path, "rb");',
      '    if (!file) return NULL;',
      '    fseek(file, 0, SEEK_END);',
      '    long size = ftell(file);',
      '    fseek(file, 0, SEEK_SET);',
      '    char *text = malloc((size_t)size + 1);',
      '    size_t got = fread(text, 1, (size_t)size, file);',
      '    fclose(file);',
      '    text[got] = 0;',
      '    return text;',
      '}',
      'int main(int argc, char **argv) {',
      '    if (argc < 4) return 64;',
      '    char *json = slurp(argv[1]);',
      '    if (!json) return 66;',
      '    if (strcmp(argv[2], "tool") == 0) {',
      '        const char *open = NULL, *close = NULL;',
      '        int found = zc_cli_policy_tool(json, argv[3], &open, &close);',
      '        printf("found=%d\\n", found);',
      '        if (found) {',
      '            long memory = -1;',
      '            const char *value = zc_json_key(open, close, "memoryMb");',
      '            if (value) zc_json_long(value, close, &memory);',
      '            printf("memoryMb=%ld\\n", memory);',
      '        }',
      '        free(json);',
      '        return 0;',
      '    }',
      '    if (strcmp(argv[2], "plan") == 0) {',
      '        if (argc < 6) return 64;',
      '        static zc_cli_plan plan;',
      '        const char *why = "";',
      '        char *base_ro[] = { "/system", "/proc" };',
      '        int ok = zc_cli_narrow_plan(json, argv[3], NULL, argv[4], argv[5], base_ro, 2, host_resolve, &plan, &why);',
      '        printf("ok=%d\\n", ok);',
      '        if (ok) {',
      '            for (int i = 0; i < plan.nrw; i++) printf("rw=%s\\n", plan.rw[i]);',
      '            for (int i = 0; i < plan.nro; i++) printf("ro=%s\\n", plan.ro[i]);',
      '        }',
      '        free(json);',
      '        return 0;',
      '    }',
      '    return 65;',
      '}',
      '',
    ].join('\n'))
    const built = spawnSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', `-I${native}`, source, '-o', program], { encoding: 'utf8' })
    if (built.error) throw new Error(`找不到 C 编译器 cc，编不出 builtin 规则解析测试：${built.error.message}`)
    assert.equal(built.status, 0, `编不出 builtin 规则解析测试：\n${built.stderr}`)
    assert.equal(built.stderr, '', `编 builtin 规则解析测试有警告：\n${built.stderr}`)
    const ask = (args) => {
      const result = spawnSync(program, args, { encoding: 'utf8' })
      assert.equal(result.status, 0, `问原生规则解析没答上来：${result.stderr}`)
      const out = {}
      for (const line of result.stdout.split('\n')) {
        const at = line.indexOf('=')
        if (at >= 0) out[line.slice(0, at)] = line.slice(at + 1)
      }
      return out
    }
    assert.deepEqual(ask([rulesFile, 'tool', 'php']), { found: '1', memoryMb: '256' })
    assert.deepEqual(ask([rulesFile, 'tool', 'libtv']), { found: '1', memoryMb: '128' })
    const cliHome = path.join(appDir, 'files', 'cli-home')
    const cliRoot = path.join(appDir, 'files', 'cli')
    for (const name of ['php', 'libtv']) {
      const withBuiltin = ask([rulesFile, 'plan', name, cliRoot, cliHome])
      const without = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
      delete without.cliPolicy.builtin
      const withoutFile = path.join(root, `builtin-policy-without-${name}.json`)
      fs.writeFileSync(withoutFile, JSON.stringify(without))
      assert.equal(withBuiltin.ok, '1', `${name} 的窄权限该成功`)
      assert.deepEqual(withBuiltin, ask([withoutFile, 'plan', name, cliRoot, cliHome]), `${name} 的窄权限结果不该因为 cliPolicy.builtin 变`)
    }
    // builtin 排在 tools 前面：zc_json_key 找第一个 "tools" 时还是外层 tools 那个对象。
    const reordered = { cliPolicy: {} }
    for (const [key, value] of Object.entries(policy)) {
      if (key === 'tools') continue
      reordered.cliPolicy[key] = value
    }
    reordered.cliPolicy.tools = policy.tools
    const reorderedFile = path.join(root, 'builtin-policy-first.json')
    fs.writeFileSync(reorderedFile, JSON.stringify(reordered))
    assert.deepEqual(ask([reorderedFile, 'tool', 'php']), { found: '1', memoryMb: '256' })
    assert.deepEqual(ask([reorderedFile, 'plan', 'php', cliRoot, cliHome]), ask([rulesFile, 'plan', 'php', cliRoot, cliHome]))
  })

  console.log(`ok：${passed} 组检查全部通过（规则文件和判定函数一致、CLI 的两个目录是解析后的真实路径、不把护栏装进本进程、起子进程时按开关带上）`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
