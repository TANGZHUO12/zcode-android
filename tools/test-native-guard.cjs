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
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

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
      ['shared_prefs', 'databases', 'files/adbw', 'files/signing', 'files/certs', 'files/cli-home'])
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
    const { writeGuardRules } = require(path.join(engineDir, 'guard-rules.cjs'))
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
      assert.equal(Boolean(item.userBase), Boolean(entry.userBase), `${entry.name} 的 userBase 和清单不一致`)
    }
    assert.deepEqual(policy.tools.libtv, { memoryMb: 128 })
    assert.deepEqual(policy.tools.python, { memoryMb: 256, deps: 'py-ext', userBase: true })
    assert.deepEqual(policy.tools.ffmpeg, { memoryMb: 512, deps: 'ffmpeg-cache' })
    assert.equal(policy.tools.rust.memoryPercent, 18)
    assert.equal(policy.tools.rust.builds, true)
    // 1.6.9 外置 Dart：没有依赖子目录、会编译，外加清单里钉死的 pub 源——启动器按它设死 PUB_HOSTED_URL（模型改不了）。
    assert.deepEqual(policy.tools.dart, { memoryMb: 512, builds: true, pubHosted: 'https://pub.flutter-io.cn' })
    // 1.7.0 外置 R：只有开关（不编译、没有依赖子目录），外加清单里钉死的六条环境变量——启动器按它设死 R_HOME 这些（模型改不了）。
    // 六条都是只管工具自己的名字（启动器自己拥有的名字不许出现在清单的 env 里，见下面「清单的 env」那一条）。
    assert.deepEqual(Object.keys(policy.tools.r), ['memoryMb', 'env'])
    assert.equal(policy.tools.r.memoryMb, 512)
    assert.deepEqual(policy.tools.r.env, {
      R_HOME: path.join(appDir, 'files', 'cli', 'r', 'usr', 'lib', 'R'),
      R_SHARE_DIR: path.join(appDir, 'files', 'cli', 'r', 'usr', 'share', 'R', 'share'),
      R_LIBS_SITE: path.join(appDir, 'files', 'cli', 'r', 'usr', 'lib', 'R', 'library'),
      R_LIBS_USER: path.join(appDir, 'files', 'cli-home', 'r', 'library'),
      FONTCONFIG_PATH: path.join(appDir, 'files', 'cli', 'r', 'etc', 'fonts'),
      LC_ALL: 'C.UTF-8',
    })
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
      'ZC_OPEN_REDIRECT', 'ZC_DNS', 'ZC_',
      'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_',
      'PYTHONUSERBASE', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONWARNINGS', 'PYTHON',
      'PIP_NO_CACHE_DIR', 'PIP_INDEX_URL', 'PIP_',
      'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SSL_CERT_',
    ]
    // 只管工具自己的：照收（R 的六条就在这一类里）。
    const allowed = { LC_ALL: 'C.UTF-8', LANG: 'zh_CN.UTF-8', R_HOME: '/data/data/pkg/files/cli/r/usr/lib/R', FONTCONFIG_PATH: '/x/etc/fonts', EDITOR: 'internal', R_LIBS_USER: '/h/library' }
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
      ['FONTCONFIG_PATH', 'LC_ALL', 'R_HOME', 'R_LIBS_SITE', 'R_LIBS_USER', 'R_SHARE_DIR'])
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
    for (const name of ['open', 'open64', 'openat', 'openat64', '__open_2', '__openat_2', 'fopen', 'fopen64', 'getaddrinfo']) {
      assert.ok(shim.has(name), `libzcshim.so 没有导出 ${name}`)
    }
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
    // next_symbol("accept4") 不会取错对象：和上面护栏那一条同一个前提——垫片要的那几个名字在 libc.so.6 里恰好一个、不是 IFUNC。
    const libc = elfDynsyms(path.join(engineDir, 'glibc', 'libc.so.6')).filter(entry => entry.shndx !== 0)
    for (const [, name] of source.matchAll(/^DEFINE_REAL\([^,]+,\s*([A-Za-z0-9_]+),/gm)) {
      const found = libc.filter(entry => entry.name === name)
      assert.equal(found.length, 1, `libc.so.6 里有 ${found.length} 个 ${name}（垫片的 next_symbol 要它恰好一个）`)
      assert.notEqual(found[0].info & 0xf, 10, `libc.so.6 的 ${name} 是 IFUNC（next_symbol 不调它的解析函数）`)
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

  console.log(`ok：${passed} 组检查全部通过（规则文件和判定函数一致、CLI 的两个目录是解析后的真实路径、不把护栏装进本进程、起子进程时按开关带上）`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
