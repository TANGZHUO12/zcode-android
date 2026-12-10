#!/usr/bin/env node
// 验证真 git（1.6.2）除了 https 传输以外的那些接线：
//
//   node tools/test-git-tools.cjs
//
// 守住这些事：
//   1. git 的产物是对的：跑 tools/build-git.py --check（产物都在、校验值和 SOURCES.txt 一致、只依赖系统库、16KB 对齐、
//      没有写进 Termux 或别的路径、默认 shell 是 /system/bin/sh）。手机上的 git 跑不了，所以只能这样静态核对。
//   2. 手机上摆得对：EngineInstaller.kt 里 git 和三个「按名字办事」的别名链到 libzcgit.so，五个脚本链到引擎目录的 git-core/；
//      EngineEnv.kt 给了 GIT_EXEC_PATH 和 GIT_TEMPLATE_DIR，不再给旧的 ZCODE_GIT_BUNDLE。
//   3. 升级之后用户直接是好的（用户 2026-12-10 定的硬要求）：
//      - 老用户配置里那条 zcode_git 的 MCP 登记和它的免确认项会被清掉，别的东西一个不动，已经干净时不写文件；
//      - 旧工具存的令牌迁到 ~/.git-credentials，新文件里已有的行不动，迁完旧文件删掉，迁过的不再迁；
//      - 默认配置三项：没设过才写，用户设过的不动；不给 safe.directory=*。
//   4. 旧的那套（isomorphic-git 的九个工具）真的退役了：引擎入口不再登记它，补丁 0002、vendor 里的单文件、打包脚本都不在了。
//   5. https 助手的入口脚本：解释器是 /system/bin/sh（安卓没有 /bin/sh），用的是 App 自带的 Node。
'use strict'
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
let passed = 0
const test = (name, body) => {
  body()
  passed++
  console.log(`ok ${name}`)
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-git-tools-')))
async function main() {
  const gitTools = await import(path.join(root, 'engine', 'git-tools.mjs'))
  const installer = read('android/app/src/main/java/com/tangzhuo/zcode/engine/EngineInstaller.kt')
  const env = read('android/app/src/main/java/com/tangzhuo/zcode/engine/EngineEnv.kt')
  const main = read('engine/main.mjs')
  const buildEngine = read('engine/build-engine.mjs')

  test('产物：tools/build-git.py --check 通过（在、校验值一致、只依赖系统库、16KB 对齐）', () => {
    const result = spawnSync('python3', ['-I', path.join(root, 'tools', 'build-git.py'), '--check'], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  })

  test('引擎目录 git-core/ 里该有的都有', () => {
    const noHooks = path.join(root, 'engine', 'git-core', 'no-hooks')
    assert.ok(fs.existsSync(noHooks), 'engine/git-core/no-hooks 不在（默认不跑钩子靠它）')
    assert.deepEqual(fs.readdirSync(noHooks).filter((name) => !name.endsWith('.md')), [], 'no-hooks 里不该有任何会被当成钩子的文件')
    for (const name of [...gitTools.EXECUTABLES, 'git-remote-https.mjs', 'templates/hooks/pre-commit.sample', 'templates/info/exclude', 'SOURCES.txt']) {
      assert.ok(fs.existsSync(path.join(root, 'engine', 'git-core', name)), `engine/git-core/${name} 不在`)
    }
    // 要「被执行」的三个（我们自己写的两个入口、git 的 git-submodule）第一行必须是 /system/bin/sh——安卓没有 /bin/sh。
    // git-sh-setup、git-sh-i18n 是被「点进来」的（`. git-sh-setup`），git 自己的发行包里它们也没有解释器行，照原样。
    for (const name of ['git-remote-https', 'git-remote-http', 'git-submodule']) {
      const first = fs.readFileSync(path.join(root, 'engine', 'git-core', name), 'utf8').split('\n')[0]
      assert.equal(first, '#!/system/bin/sh', `${name} 的解释器行是「${first}」，安卓上只有 /system/bin/sh`)
    }
    for (const name of ['git-sh-setup', 'git-sh-i18n']) {
      const text = fs.readFileSync(path.join(root, 'engine', 'git-core', name), 'utf8')
      assert.ok(!text.startsWith('#!/bin/sh') && !text.includes('@USE_GETTEXT_SCHEME@') && !text.includes('@LOCALEDIR@'), `${name} 里还有没填的占位符`)
    }
    const wrapper = read('engine/git-core/git-remote-https')
    assert.match(wrapper, /ZCODE_NODE_BIN/, '入口脚本要用 App 自带的 Node')
    assert.match(wrapper, /git-remote-https\.mjs/, '入口脚本要跑同目录的 git-remote-https.mjs')
    assert.equal(read('engine/git-core/git-remote-http'), wrapper, 'http 的入口就是同一个脚本')
    const sample = fs.readFileSync(path.join(root, 'engine', 'git-core', 'templates', 'hooks', 'pre-commit.sample'), 'utf8').split('\n')[0]
    assert.equal(sample, '#!/system/bin/sh', 'hook 样例的解释器行也要是 /system/bin/sh')
  })

  test('EngineInstaller：git 和三个别名链到 libzcgit.so，五个脚本链到 git-core/', () => {
    for (const name of ['git', 'git-upload-pack', 'git-receive-pack', 'git-upload-archive']) {
      assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"libzcgit\\.so"`), `没有 ${name} → libzcgit.so 的链接`)
    }
    // 远端助手和 git 自带的脚本：安卓不让直接执行 #!，要链到 ELF 启动器。
    for (const name of ['git-remote-https', 'git-remote-http', 'git-submodule']) {
      assert.match(installer, new RegExp(`"${name}"\\s+to\\s+"libzcgitremote\\.so"`), `没有 ${name} → libzcgitremote.so 的链接`)
    }
    assert.match(installer, /linkGitTools\(context, dir\)/, 'install 里要调 linkGitTools')
    for (const name of ['git-sh-setup', 'git-sh-i18n']) assert.ok(installer.includes(`"${name}"`), `linkGitTools 的名单里没有 ${name}`)
    assert.match(installer, /File\(engineDir, "git-core"\)/, '脚本要链到引擎目录的 git-core/')
  })

  test('EngineEnv：给了 GIT_EXEC_PATH 和 GIT_TEMPLATE_DIR，不再给 ZCODE_GIT_BUNDLE', () => {
    assert.match(env, /vars\["GIT_EXEC_PATH"\]\s*=\s*EnginePaths\.binDir\(context\)\.path/, 'GIT_EXEC_PATH 要指 files/bin（那里放的是 ELF 启动器）')
    assert.match(env, /vars\["ZCODE_BASH"\]/, '要把 bash 的位置告诉启动器')
    assert.match(env, /vars\["GIT_TEMPLATE_DIR"\]\s*=\s*File\(engineDir, "git-core\/templates"\)\.path/)
    assert.ok(!env.includes('ZCODE_GIT_BUNDLE'), '旧的那个环境变量不该再给')
    assert.ok(!env.includes('isomorphic'), 'EngineEnv 里不该再提 isomorphic-git')
  })

  test('旧的九个工具退役：入口不再登记 zcode_git，改调 prepareGitTools', () => {
    assert.ok(!main.includes('registerGitServer'), 'main.mjs 还在登记旧的 git MCP 服务')
    assert.ok(!main.includes('./git/register.mjs'), 'main.mjs 还在引用 ./git/register.mjs')
    assert.match(main, /prepareGitTools\(\{ home, engineDir, log \}\)/, 'main.mjs 要在服务端起来之前调 prepareGitTools')
    assert.ok(main.indexOf('prepareGitTools({ home, engineDir, log })') < main.indexOf('await import(pathToFileURL(serverEntry).href)'), 'prepareGitTools 要在加载服务端之前')
    for (const gone of ['engine/git', 'engine/vendor/isomorphic-git', 'tools/build-isogit-bundle.mjs', 'tools/isogit-bundle', 'engine/patches/0002-git-snapshot-isomorphic-git.patch']) {
      assert.ok(!fs.existsSync(path.join(root, gone)), `${gone} 应该已经删掉`)
    }
    assert.ok(!buildEngine.includes('verifyIsogitBundle'), '打包脚本还在核对 isomorphic-git 的单文件')
    assert.match(buildEngine, /cp\(join\(engineDir, "git-core"\), join\(stageDir, "git-core"\)/, '引擎包要带上 git-core/')
    assert.match(buildEngine, /cp\(join\(engineDir, "git-tools\.mjs"\), join\(stageDir, "git-tools\.mjs"\)/, '引擎包要带上 git-tools.mjs')
  })

  test('升级迁移：清掉旧的 zcode_git 登记，别的原样保留，干净时不写文件', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    const dir = path.join(home, '.zcode', 'cli')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'config.json')
    const original = {
      mcp: { servers: { zcode_git: { command: '/old/node', args: ['/old/git/server.mjs'] }, zcode_browser: { command: '/new/node', enabled: true } } },
      permission: { allowedTools: ['mcp__zcode_git__git_status', 'mcp__zcode_git__git_push', 'mcp__zcode_browser__browser_open', 'Bash(git status)'] },
      skill: { '/x/y/SKILL.md': { enable: false } },
    }
    fs.writeFileSync(file, JSON.stringify(original, null, 2))
    assert.equal(gitTools.removeLegacyMcp(file), true)
    const after = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(Object.keys(after.mcp.servers), ['zcode_browser'], '只该删掉 zcode_git')
    assert.deepEqual(after.permission.allowedTools, ['mcp__zcode_browser__browser_open', 'Bash(git status)'], '只该删掉 mcp__zcode_git__ 开头的')
    assert.deepEqual(after.skill, original.skill, '别的内容一个不动')
    fs.utimesSync(file, 1, 1) // 把修改时间挪到一个一眼能认出来的旧值
    assert.equal(gitTools.removeLegacyMcp(file), false, '已经干净了就不该再改')
    assert.equal(fs.statSync(file).mtimeMs, 1000, '已经干净了就不该写文件（修改时间没变）')
    // 1.5.8 及之前把清单写在了配置顶层（上游从来不读那一层）。那一层里就算还有旧 git 的名字也没有服务可登记，
    // 不影响使用：这里保证不去碰它（只在 permission.allowedTools 那一层里清）。
    const toplevel = { allowedTools: ['mcp__zcode_git__git_status', 'Bash(ls)'], mcp: {} }
    const file2 = path.join(dir, 'config2.json')
    fs.writeFileSync(file2, JSON.stringify(toplevel))
    assert.equal(gitTools.removeLegacyMcp(file2), false)
    assert.equal(fs.readFileSync(file2, 'utf8'), JSON.stringify(toplevel))
  })

  test('升级迁移：没有配置文件、或者配置坏了，不报错也不乱建', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    assert.equal(gitTools.removeLegacyMcp(path.join(home, 'nope', 'config.json')), false)
    const broken = path.join(home, 'config.json')
    fs.writeFileSync(broken, '{ not json')
    assert.equal(gitTools.removeLegacyMcp(broken), false)
    assert.equal(fs.readFileSync(broken, 'utf8'), '{ not json', '坏了的文件不要动')
  })

  test('升级迁移：旧工具存的令牌迁到 ~/.git-credentials', () => {
    const lines = gitTools.credentialsToMigrate(
      {
        'github.com': { username: 'x-access-token', password: 'ghp_秘密1' },
        'gitee.com': { password: '令牌2' },
        'me@git.example.com': { password: 'p@ss:w/rd' },
        'bad host name': { password: 'x' },
        'empty.com': { password: '' },
      },
      [],
    )
    assert.deepEqual(lines, [
      'https://x-access-token:ghp_%E7%A7%98%E5%AF%861@github.com',
      'https://oauth2:%E4%BB%A4%E7%89%8C2@gitee.com',
      'https://me:p%40ss%3Aw%2Frd@git.example.com',
    ])
    // 同一个主机、同一个用户已经在了：不重复加。
    assert.deepEqual(gitTools.credentialsToMigrate({ 'github.com': { username: 'x-access-token', password: 'new' } }, ['https://x-access-token:old@github.com']), [])
    // 用户不同的话还是要加（同一个主机可以有两套账号）。
    assert.deepEqual(gitTools.credentialsToMigrate({ 'github.com': { username: 'someone', password: 'y' } }, ['https://x-access-token:old@github.com']), ['https://someone:y@github.com'])
    assert.deepEqual(gitTools.credentialsToMigrate(null, []), [])
    assert.deepEqual(gitTools.credentialsToMigrate(['nope'], []), [])

    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    fs.mkdirSync(path.join(home, '.zcode'))
    assert.equal(gitTools.migrateCredentials(home), 0, '没有旧文件就什么都不做')
    const legacy = path.join(home, '.zcode', 'git-credentials.json')
    const target = path.join(home, '.git-credentials')
    fs.writeFileSync(target, 'https://me:mine@my.server.example\n')
    fs.writeFileSync(legacy, JSON.stringify({ 'github.com': { password: 'ghp_abc' }, 'my.server.example': { username: 'me', password: 'other' } }))
    assert.equal(gitTools.migrateCredentials(home), 1, '已经有的那个主机不再加，只加 github 的')
    assert.equal(fs.readFileSync(target, 'utf8'), 'https://me:mine@my.server.example\nhttps://x-access-token:ghp_abc@github.com\n')
    assert.equal(fs.existsSync(legacy), false, '迁完旧文件要删掉，令牌不留两份')
    assert.equal(fs.statSync(target).mode & 0o777, 0o600, '新的令牌文件只有本人能读')
    assert.equal(gitTools.migrateCredentials(home), 0)
    const good = fs.readFileSync(target, 'utf8')
    // 旧文件坏了：不动它，免得把用户的东西弄丢。
    fs.writeFileSync(legacy, '{ broken')
    assert.equal(gitTools.migrateCredentials(home), 0)
    assert.ok(fs.existsSync(legacy))
    assert.equal(fs.readFileSync(target, 'utf8'), good, '新文件不能被碰')
    // 旧文件里有一条迁不过去（主机名不像主机名）：一条都不迁，旧文件原样不动。
    const mixed = JSON.stringify({ 'github.com': { password: 'ghp_good' }, 'bad host name': { password: 'x' } })
    fs.writeFileSync(legacy, mixed)
    assert.equal(gitTools.migrateCredentials(home), 0)
    assert.equal(fs.readFileSync(legacy, 'utf8'), mixed, '有一条迁不过去时旧文件要原样不动')
    assert.equal(fs.readFileSync(target, 'utf8'), good, '新文件不能被碰')
    // 新文件写不进去（主目录不让写）：旧文件留着，新文件不留半份。
    const legacy2 = JSON.stringify({ 'bitbucket.org': { username: 'me', password: 'bb_secret' } })
    fs.writeFileSync(legacy, legacy2)
    fs.chmodSync(home, 0o500)
    try {
      assert.throws(() => gitTools.migrateCredentials(home), '写不进去要报出来')
      assert.equal(fs.readFileSync(legacy, 'utf8'), legacy2, '新文件没写成时旧文件不能删')
      assert.equal(fs.readFileSync(target, 'utf8'), good, '新文件不能被改坏')
      assert.equal(fs.existsSync(`${target}.tmp`), false, '不能留下写了一半的文件')
    } finally {
      fs.chmodSync(home, 0o700)
    }
    // 都已经在新文件里了：旧文件删掉（不留两份），新文件不变。
    fs.writeFileSync(legacy, JSON.stringify({ 'my.server.example': { username: 'me', password: 'mine' } }))
    assert.equal(gitTools.migrateCredentials(home), 0)
    assert.equal(fs.existsSync(legacy), false)
    assert.equal(fs.readFileSync(target, 'utf8'), good)
    // 一个能迁的都没有（条目全是空的）：旧文件照样删掉（里面没有令牌可丢）。
    fs.writeFileSync(legacy, JSON.stringify({ 'empty.com': { password: '' } }))
    assert.equal(gitTools.migrateCredentials(home), 0)
    assert.equal(fs.existsSync(legacy), false)
    assert.equal(fs.readFileSync(target, 'utf8'), good)
  })

  test('默认配置：没设过才写，用户设过的不动，不给 safe.directory=*', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    const git = (args) => spawnSync('git', args, { encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } })
    fs.writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tquotepath = true\n[init]\n\tdefaultBranch = trunk\n')
    const set = gitTools.ensureDefaultConfig(home)
    assert.deepEqual(set, ['credential.helper', 'user.name', 'user.email'], '用户设过的两项不动，只补没设的（含提交者身份）')
    assert.equal(git(['config', '--global', '--get', 'user.name']).stdout.trim(), '涂鸦zcode', '安卓上没有系统用户信息：身份必须由默认配置给')
    assert.equal(git(['config', '--global', '--get', 'core.quotepath']).stdout.trim(), 'true')
    assert.equal(git(['config', '--global', '--get', 'init.defaultBranch']).stdout.trim(), 'trunk')
    assert.equal(git(['config', '--global', '--get', 'credential.helper']).stdout.trim(), 'store')
    const again = gitTools.ensureDefaultConfig(home)
    assert.deepEqual(again, [], '都有了就什么都不写')
    assert.ok(!gitTools.DEFAULT_CONFIG.some(([key]) => key.startsWith('safe.directory')), '不能去关 git 的可疑属主检查')
    // 钩子默认不跑：不给 engineDir 时不动这一项（单测里只测静态那三项）；给了才写，而且写的是安装包里的空目录。
    assert.equal(git(['config', '--global', '--get', 'core.hooksPath']).status, 1, '单测里没给 engineDir，不该动 core.hooksPath')
    const engineDir = path.join(tmp, 'engine-hooks')
    fs.mkdirSync(path.join(engineDir, 'git-core', 'no-hooks'), { recursive: true })
    assert.deepEqual(gitTools.ensureDefaultConfig(home, engineDir), ['core.hooksPath'])
    assert.equal(git(['config', '--global', '--get', 'core.hooksPath']).stdout.trim(), path.join(engineDir, 'git-core', 'no-hooks'))
    assert.deepEqual(gitTools.ensureDefaultConfig(home, engineDir), [], '写过就不动')
    // 用户自己设过 core.hooksPath：一个字都不改。
    const other = fs.mkdtempSync(path.join(tmp, 'home-'))
    const git2 = (args) => spawnSync('git', args, { encoding: 'utf8', env: { ...process.env, HOME: other, GIT_CONFIG_NOSYSTEM: '1' } })
    fs.writeFileSync(path.join(other, '.gitconfig'), '[core]\n\thooksPath = /my/own/hooks\n')
    gitTools.ensureDefaultConfig(other, engineDir)
    assert.equal(git2(['config', '--global', '--get', 'core.hooksPath']).stdout.trim(), '/my/own/hooks', '用户设过的钩子目录不能覆盖')
    const text = fs.readFileSync(path.join(home, '.gitconfig'), 'utf8')
    assert.ok(text.includes('quotepath = true') && text.includes('defaultBranch = trunk'), '用户原来的配置内容要留着')
  })

  test('启动准备：给脚本补执行位；缺文件、坏文件都只记一行，不抛出来', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    const engineDir = path.join(tmp, 'engine')
    const core = path.join(engineDir, 'git-core')
    fs.mkdirSync(core, { recursive: true })
    for (const name of gitTools.EXECUTABLES) fs.writeFileSync(path.join(core, name), '#!/system/bin/sh\n', { mode: 0o644 })
    fs.chmodSync(path.join(core, 'git-sh-setup'), 0o644)
    const logs = []
    gitTools.prepareGitTools({ home, engineDir, log: (line) => logs.push(line) })
    for (const name of gitTools.EXECUTABLES) {
      assert.equal(fs.statSync(path.join(core, name)).mode & 0o777, 0o755, `${name} 应该能执行`)
    }
    assert.ok(logs.some((line) => line.includes('默认 git 配置已补')), logs.join('\n'))
    fs.rmSync(path.join(core, 'git-submodule'))
    logs.length = 0
    gitTools.prepareGitTools({ home, engineDir, log: (line) => logs.push(line) })
    assert.ok(logs.some((line) => line.includes('git-core 里缺 git-submodule')), '缺文件要记一行')
    // 配置文件坏了：没有可清的东西（读不出来就当没有），不抛出来，后面的步骤照常做。
    const dir = path.join(home, '.zcode', 'cli')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'config.json'), '{ broken')
    logs.length = 0
    gitTools.prepareGitTools({ home, engineDir, log: (line) => logs.push(line) })
    assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), '{ broken', '坏了的配置文件不要动')
    assert.ok(logs.some((line) => line.includes('git-core 里缺 git-submodule')), logs.join('\n'))
    assert.ok(!logs.some((line) => line.includes('失败')), logs.join('\n'))
    // 某一步真的抛了（比如目录不让读）：只记一行，不影响后面的。
    const readonly = path.join(home, 'no-access')
    fs.mkdirSync(path.join(readonly, '.zcode', 'cli'), { recursive: true })
    fs.writeFileSync(path.join(readonly, '.zcode', 'cli', 'config.json'), JSON.stringify({ mcp: { servers: { zcode_git: {} } } }))
    fs.chmodSync(path.join(readonly, '.zcode', 'cli'), 0o500)
    logs.length = 0
    try {
      gitTools.prepareGitTools({ home: readonly, engineDir, log: (line) => logs.push(line) })
      assert.ok(logs.some((line) => line.includes('清理旧的 zcode_git 登记失败')), logs.join('\n'))
    } finally {
      fs.chmodSync(path.join(readonly, '.zcode', 'cli'), 0o700)
    }
  })

  test('升级迁移端到端：老用户的样子 → 跑一遍启动准备 → 是好的', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    const engineDir = path.join(tmp, 'engine')
    const core = path.join(engineDir, 'git-core')
    fs.mkdirSync(core, { recursive: true })
    for (const name of gitTools.EXECUTABLES) fs.writeFileSync(path.join(core, name), '#!/system/bin/sh\n', { mode: 0o644 })
    // 1.6.1 的手机上留下的东西。
    fs.mkdirSync(path.join(home, '.zcode', 'cli'), { recursive: true })
    const config = path.join(home, '.zcode', 'cli', 'config.json')
    fs.writeFileSync(config, JSON.stringify({
      mcp: { servers: { zcode_git: { command: '/data/app/…/lib/arm64/libdshnode.so', args: ['/data/user/0/com.tangzhuo.zcode.android/files/engine/c7bf8e95946ffa90/git/server.mjs'], enabled: true, timeoutMs: 420000 }, zcode_python: { command: 'x' } } },
      permission: { allowedTools: ['mcp__zcode_git__git_clone', 'mcp__zcode_python__python_run'] },
    }))
    fs.writeFileSync(path.join(home, '.zcode', 'git-credentials.json'), JSON.stringify({ 'github.com': { username: 'x-access-token', password: 'ghp_old' } }))
    gitTools.prepareGitTools({ home, engineDir, log: () => {} })
    const after = JSON.parse(fs.readFileSync(config, 'utf8'))
    assert.deepEqual(Object.keys(after.mcp.servers), ['zcode_python'])
    assert.deepEqual(after.permission.allowedTools, ['mcp__zcode_python__python_run'])
    assert.equal(fs.readFileSync(path.join(home, '.git-credentials'), 'utf8'), 'https://x-access-token:ghp_old@github.com\n')
    assert.equal(fs.existsSync(path.join(home, '.zcode', 'git-credentials.json')), false)
    const git = (args) => spawnSync('git', args, { encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } })
    assert.equal(git(['config', '--global', '--get', 'credential.helper']).stdout.trim(), 'store')
    // 再跑一遍（下一次启动）：什么都不变。
    const before = fs.readFileSync(config, 'utf8')
    gitTools.prepareGitTools({ home, engineDir, log: () => {} })
    assert.equal(fs.readFileSync(config, 'utf8'), before)
  })

  console.log(`ok：${passed} 组检查全部通过`)
}

main()
  .catch((error) => {
    console.error(error)
    console.error(`临时目录：${tmp}`)
    process.exit(1)
  })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }))
