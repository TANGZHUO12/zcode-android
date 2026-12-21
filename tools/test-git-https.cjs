#!/usr/bin/env node
// 验证 git 的 https 远端助手（engine/git-remote-https.mjs）。
//
//   node tools/test-git-https.cjs
//
// 开发机上没有安卓的 git，所以用宿主机的 git 当客户端，让它通过 GIT_EXEC_PATH 先找到我们的助手（轮不到它自带的那份）；
// 服务器是本机起的一个「智能 HTTP」服务器（Node 的 http，后面接宿主机的 git http-backend 当 CGI）。
// 安卓的 git + 安卓的 Node + 真的 GitHub 那一遍在装机之后做，见 docs/1.6.2-方案与进度.md。
//
// 守住这些事：
//   1. 新协议（v2，默认）和旧协议（v0）两条路都能克隆、拉取、推送；浅克隆、带注释的标签、分支删除也都对。
//   2. 推送被服务器拒绝时要如实报错、退出码不是 0，服务器上的东西不能变。
//   3. 登录：地址里带令牌、或者用 credential.helper 存的凭据，两种都能过；报错的话里不能出现令牌。
//   4. 仓库搬家（301）要跟过去；找不到仓库、老式静态服务器、连不上，各自要有一句说得清的话。
//   5. 几 MB 的推送照常发上去，服务器上的东西和原来的一样。
//   6. 带着项目真的文件护栏（NODE_OPTIONS --require file-guard.cjs）整条链路照常能走：这个助手不需要任何范围外的访问。
'use strict'
const assert = require('node:assert/strict')
const { spawnSync, spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const helper = path.join(root, "engine", "git-core", "git-remote-https.mjs")
const guard = path.join(root, 'engine', 'file-guard.cjs')
const gitExecPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim()
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-git-https-')))
let passed = 0
const ok = (name) => { passed++; console.log(`ok ${name}`) }

/**
 * 起一个智能 HTTP 服务器（实现在 tools/test-fixtures/smart-http-server.cjs）。
 * 服务器跑在另一个进程里：这个测试用同步的方式跑 git，同一个进程里的服务器会被挡住没法应答。
 */
const servers = new Set()

function startServer(options) {
  const child = spawn(process.execPath, [path.join(__dirname, 'test-fixtures', 'smart-http-server.cjs'), JSON.stringify(options)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('测试服务器 10 秒内没有起来'))
    }, 10_000)
    child.stdout.once('data', (chunk) => {
      clearTimeout(timer)
      const port = Number(chunk.toString().trim())
      if (!port) {
        child.kill()
        reject(new Error(`测试服务器回的端口不对：${chunk}`))
        return
      }
      servers.add(child)
      const close = () => {
        servers.delete(child)
        child.kill()
      }
      resolve({ port, close })
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`测试服务器退出了（${code}）`))
    })
  })
}

/** 一套运行环境：助手放哪（shimDir 里那两个脚本）、主目录是哪、仓库工作区在哪。 */
function makeEnv({ helperFile = helper, home, extra = {} } = {}) {
  const shimDir = fs.mkdtempSync(path.join(tmp, 'shim-'))
  for (const name of ['git-remote-https', 'git-remote-http']) {
    fs.writeFileSync(path.join(shimDir, name), `#!/bin/sh\nexec "${process.execPath}" ${JSON.stringify(helperFile)} "$@"\n`, { mode: 0o755 })
  }
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = 测试\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[credential]\n\thelper = store\n')
  const base = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_EXEC_PATH: `${shimDir}${path.delimiter}${gitExecPath}`,
    ...extra,
  }
  return { base, v0: { GIT_CONFIG_PARAMETERS: "'protocol.version=0'" } }
}

function git(env, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd,
    env: { ...env.base, ...(options.v0 ? env.v0 : {}), ...(options.env || {}) },
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  })
  const out = { code: result.status, out: result.stdout.toString(), err: result.stderr.toString() }
  if (!options.mayFail) assert.equal(out.code, 0, `git ${args.join(' ')} 失败（${out.code}）：\n${out.out.slice(0, 800)}\n${out.err.slice(0, 1200)}`)
  return out
}

const commitAll = (env, cwd, message) => {
  git(env, ['add', '-A'], { cwd })
  git(env, ['commit', '-q', '-m', message], { cwd })
}

async function main() {
  const srv = path.join(tmp, 'srv')
  const origin = path.join(srv, 'repo.git')
  fs.mkdirSync(origin, { recursive: true })
  const home = fs.mkdtempSync(path.join(tmp, 'home-'))
  const env = makeEnv({ home })
  git(env, ['init', '-q', '--bare', '-b', 'main', origin])
  git(env, ['config', 'http.receivepack', 'true'], { cwd: origin })
  git(env, ['config', 'receive.advertisePushOptions', 'true'], { cwd: origin })

  // 种子仓库：几个提交、一个别的分支、带注释的标签、一个 1.5 MB 的随机文件。
  const seed = path.join(tmp, 'seed')
  fs.mkdirSync(seed)
  git(env, ['init', '-q', '-b', 'main', seed], { cwd: seed })
  for (let i = 1; i <= 3; i++) {
    fs.writeFileSync(path.join(seed, `文件${i}.txt`), `内容 ${i}\n`.repeat(200))
    commitAll(env, seed, `提交 ${i}`)
  }
  git(env, ['checkout', '-q', '-b', 'feature'], { cwd: seed })
  fs.writeFileSync(path.join(seed, 'feature.txt'), 'feature\n')
  commitAll(env, seed, 'feature 的提交')
  git(env, ['checkout', '-q', 'main'], { cwd: seed })
  fs.writeFileSync(path.join(seed, '大文件.bin'), crypto.randomBytes(1_500_000))
  commitAll(env, seed, '大文件')
  git(env, ['tag', '-a', 'v1', '-m', '带注释的标签'], { cwd: seed })

  const plain = await startServer({ projectRoot: srv })
  const url = `http://127.0.0.1:${plain.port}/repo.git`

  // 1. 直接跟助手说协议。
  {
    const child = spawnSync(process.execPath, [helper, 'origin', url], { input: 'capabilities\n', encoding: 'utf8', env: env.base })
    const caps = child.stdout.split('\n')
    // 不报 stateless-connect（新协议）：手机上它在真机上有过一次无声退出，全部走旧协议。
    for (const wanted of ['fetch', 'option', 'push', 'object-format']) assert.ok(caps.includes(wanted), `能力清单里缺 ${wanted}：${child.stdout}`)
    assert.ok(!caps.includes('stateless-connect'), `不该再报 stateless-connect：${child.stdout}`)
    assert.ok(caps.includes(''), '能力清单要以空行收尾')
    ok('能力清单：fetch / option / push / object-format（不报 stateless-connect，全走旧协议），空行收尾')
  }

  // 2. 首次推送（推送在 git 里走的是旧协议）。
  git(env, ['push', '-q', url, 'main', 'feature', '--tags'], { cwd: seed })
  ok('首次推送：两个分支和标签')

  // 3. 两种协议下克隆、浅克隆。
  const clones = {}
  for (const version of [2, 0]) {
    const dir = path.join(tmp, `clone-v${version}`)
    clones[version] = dir
    git(env, ['clone', '-q', url, dir], { v0: version === 0 })
    assert.equal(fs.readFileSync(path.join(dir, '文件3.txt'), 'utf8'), '内容 3\n'.repeat(200))
    assert.equal(git(env, ['rev-parse', 'v1^{commit}'], { cwd: dir }).out, git(env, ['rev-parse', 'HEAD'], { cwd: dir }).out, '带注释的标签要指到同一个提交')
    assert.ok(git(env, ['branch', '-r'], { cwd: dir }).out.includes('origin/feature'))
    assert.equal(git(env, ['ls-remote', '--symref', url, 'HEAD'], { cwd: dir, v0: version === 0 }).out, 'ref: refs/heads/main\tHEAD\n' + git(env, ['rev-parse', 'main'], { cwd: seed }).out.trim() + '\tHEAD\n', 'ls-remote --symref 要指出 HEAD 跟着 main')
    const shallow = path.join(tmp, `shallow-v${version}`)
    git(env, ['clone', '-q', '--depth', '1', url, shallow], { v0: version === 0 })
    assert.ok(fs.existsSync(path.join(shallow, '.git', 'shallow')), '浅克隆要留下 shallow 文件')
    ok(`v${version}：克隆（别的分支、带注释的标签都对）、ls-remote --symref、浅克隆`)
  }

  // 4. 服务器有了新提交，这边拉下来。
  {
    const other = path.join(tmp, 'other')
    git(env, ['clone', '-q', url, other])
    fs.writeFileSync(path.join(other, '新的.txt'), '新的内容\n')
    commitAll(env, other, '别人推上去的')
    git(env, ['push', '-q', url, 'HEAD:refs/heads/main'], { cwd: other })
    for (const version of [2, 0]) {
      const dir = clones[version]
      git(env, ['fetch', '-q', url, '+main:refs/remotes/origin/main'], { cwd: dir, v0: version === 0 })
      git(env, ['pull', '-q', url, 'main'], { cwd: dir, v0: version === 0 })
      assert.equal(fs.readFileSync(path.join(dir, '新的.txt'), 'utf8'), '新的内容\n')
    }
    ok('拉取：服务器有了新提交，两种协议都拉得下来（fetch 和 pull）')
  }

  // 5. 推送：新分支、删除、被拒绝、强推、原子推送。
  {
    const a = clones[2]
    const b = clones[0]
    git(env, ['checkout', '-q', '-b', 'topic'], { cwd: a })
    fs.writeFileSync(path.join(a, 'topic.txt'), 'topic\n')
    commitAll(env, a, 'topic 的工作')
    git(env, ['push', '-q', url, 'topic', '-o', '测试选项=yes'], { cwd: a })
    assert.ok(git(env, ['ls-remote', '--heads', url], { cwd: a }).out.includes('refs/heads/topic'))
    git(env, ['push', '-q', url, ':topic'], { cwd: a })
    assert.ok(!git(env, ['ls-remote', '--heads', url], { cwd: a }).out.includes('refs/heads/topic'))
    // 回到 main 再继续：上面那段是在 topic 分支上做的。
    git(env, ['checkout', '-q', 'main'], { cwd: a })

    // a 往前走一步并推上去；b 还停在老地方，也往前走一步，推上去应该被拒（不是快进）。
    fs.writeFileSync(path.join(a, 'a.txt'), 'a\n')
    commitAll(env, a, 'a 的新提交')
    git(env, ['push', '-q', url, 'main'], { cwd: a })
    fs.writeFileSync(path.join(b, 'b.txt'), 'b\n')
    commitAll(env, b, 'b 的新提交')
    const rejected = git(env, ['push', url, 'main'], { cwd: b, mayFail: true })
    assert.notEqual(rejected.code, 0, '不是快进的推送应该失败')
    assert.match(rejected.err, /rejected|fetch first|non-fast/)
    assert.equal(git(env, ['ls-remote', url, 'refs/heads/main'], { cwd: b }).out.split(/\s/)[0], git(env, ['rev-parse', 'main'], { cwd: a }).out.trim(), '被拒绝的推送不能改动服务器')
    // --force-with-lease：b 手里的远端状态是旧的，租约不成立，推不上去；拉过之后再推就成。
    const stale = git(env, ['push', 'origin', '--force-with-lease=main', 'main'], { cwd: b, mayFail: true })
    assert.notEqual(stale.code, 0, '租约是旧的强推应该失败')
    // --force-with-lease 只对「有名字的远端」生效（它要跟这个远端的跟踪分支比）：用 clone 时配好的 origin。
    git(env, ['fetch', '-q', 'origin'], { cwd: b })
    git(env, ['push', '-q', 'origin', '--force-with-lease=main', 'main'], { cwd: b })
    assert.equal(git(env, ['ls-remote', url, 'refs/heads/main'], { cwd: b }).out.split(/\s/)[0], git(env, ['rev-parse', 'main'], { cwd: b }).out.trim())

    // 原子推送：两个新分支一起推，要么都在、要么都不在。这里验的是 --atomic 确实传到了服务端（两个都成功），
    // 以及推送结果如实回到 git（退出码 0）。被拒时的原子语义在服务端那一侧，测试服务器不模拟。
    git(env, ['checkout', '-q', '-b', 'atomic-a', 'HEAD~1'], { cwd: b })
    git(env, ['checkout', '-q', '-b', 'atomic-b', 'main~1'], { cwd: b })
    fs.writeFileSync(path.join(b, 'atomic.txt'), 'atomic\n')
    commitAll(env, b, 'atomic 的提交')
    const atomic = git(env, ['push', url, 'atomic-a', 'atomic-b', '--atomic'], { cwd: b, mayFail: true })
    assert.equal(atomic.code, 0, atomic.err)
    const atomicHeads = git(env, ['ls-remote', '--heads', url], { cwd: b }).out
    assert.ok(atomicHeads.includes('refs/heads/atomic-a') && atomicHeads.includes('refs/heads/atomic-b'), '原子推送成功后两个分支都该在：\n' + atomicHeads)
    ok('推送：新分支、推送选项、删分支、不是快进被拒且服务器不变、--force-with-lease、--atomic')
  }

  // 6. 几 MB 的推送：流着发上去，再克隆下来对得上。
  {
    const dir = path.join(tmp, 'big')
    git(env, ['clone', '-q', '--depth', '1', url, dir])
    fs.writeFileSync(path.join(dir, '随机.bin'), crypto.randomBytes(6_000_000))
    commitAll(env, dir, '大文件')
    git(env, ['push', '-q', url, 'HEAD:refs/heads/big'], { cwd: dir })
    const back = path.join(tmp, 'big-back')
    git(env, ['clone', '-q', '--branch', 'big', '--depth', '1', url, back])
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(back, '随机.bin'))).digest('hex'), crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, '随机.bin'))).digest('hex'))
    ok('6 MB 的文件推上去、再克隆下来，逐字节一样')
  }

  // 7. 登录：地址里带令牌、用 credential.helper 存的凭据；报错不带令牌。
  {
    const secret = 'user:sekret-token-123'
    const secure = await startServer({ projectRoot: srv, auth: secret })
    const base = `http://127.0.0.1:${secure.port}/repo.git`
    const nobody = git(env, ['clone', base, path.join(tmp, 'nobody')], { mayFail: true })
    assert.notEqual(nobody.code, 0)
    assert.match(nobody.err, /登录/)
    assert.ok(!`${nobody.out}${nobody.err}`.includes('sekret'), '报错里不能出现令牌')
    const withToken = git(env, ['clone', '-q', `http://${secret}@127.0.0.1:${secure.port}/repo.git`, path.join(tmp, 'with-token')], { mayFail: true })
    assert.equal(withToken.code, 0, withToken.err)
    assert.ok(!`${withToken.out}${withToken.err}`.includes('sekret'), '输出里不能出现令牌')
    const dir = path.join(tmp, 'with-token')
    fs.writeFileSync(path.join(dir, 'auth.txt'), 'auth\n')
    commitAll(env, dir, '带着令牌推送')
    const pushed = git(env, ['push', '-q', 'origin', 'main'], { cwd: dir, mayFail: true })
    assert.equal(pushed.code, 0, pushed.err)
    assert.ok(!`${pushed.out}${pushed.err}`.includes('sekret'), '推送的输出里不能出现令牌')
    fs.writeFileSync(path.join(home, '.git-credentials'), `http://${secret}@127.0.0.1:${secure.port}\n`, { mode: 0o600 })
    const stored = git(env, ['clone', '-q', base, path.join(tmp, 'stored')], { mayFail: true })
    assert.equal(stored.code, 0, stored.err)
    ok('登录：没有凭据时说清楚要登录、地址带令牌能克隆和推送、credential 存的凭据能用，输出里不出现令牌')
    secure.close()
  }

  // 8. 仓库搬家（301）要跟过去。
  {
    const moved = path.join(srv, 'moved.git')
    fs.mkdirSync(moved, { recursive: true })
    git(env, ['init', '-q', '--bare', '-b', 'main', moved])
    git(env, ['config', 'http.receivepack', 'true'], { cwd: moved })
    const redirect = await startServer({ projectRoot: srv, redirect: { from: '/old', to: '/moved' } })
    const dir = path.join(tmp, 'moved')
    git(env, ['clone', '-q', `http://127.0.0.1:${redirect.port}/old.git`, dir])
    fs.writeFileSync(path.join(dir, 'moved.txt'), 'moved\n')
    commitAll(env, dir, '搬家之后推上去')
    git(env, ['push', '-q', 'origin', 'main'], { cwd: dir })
    assert.equal(git(env, ['ls-remote', moved, 'refs/heads/main'], { cwd: dir }).out.split(/\s/)[0], git(env, ['rev-parse', 'HEAD'], { cwd: dir }).out.trim())
    ok('仓库搬家：克隆和推送都跟着 301 走到新地址')
    redirect.close()
  }

  // 9. 找不到仓库、老式静态服务器、连不上：各有一句说得清的话。
  {
    const missing = git(env, ['ls-remote', `http://127.0.0.1:${plain.port}/nope.git`], { mayFail: true })
    assert.notEqual(missing.code, 0)
    assert.match(missing.err, /找不到仓库/)
    const dumb = await startServer({ projectRoot: srv, dumb: true })
    const old = git(env, ['ls-remote', `http://127.0.0.1:${dumb.port}/repo.git`], { mayFail: true })
    assert.notEqual(old.code, 0)
    assert.match(old.err, /不是智能 HTTP/)
    const down = git(env, ['ls-remote', 'http://127.0.0.1:1/repo.git'], { mayFail: true })
    assert.notEqual(down.code, 0)
    assert.match(down.err, /连不上/)
    ok('找不到仓库、老式静态服务器、连不上：三种失败各有一句说得清的话')
    dumb.close()
  }

  // 10. 带着项目真的文件护栏跑一遍。
  {
    const appDir = path.join(tmp, 'app')
    const engineDir = path.join(appDir, 'files', 'engine')
    const guardedHome = path.join(appDir, 'files', 'home')
    const workspace = path.join(guardedHome, 'workspace', 'demo')
    fs.mkdirSync(engineDir, { recursive: true })
    fs.mkdirSync(workspace, { recursive: true })
    const helperCopy = path.join(engineDir, 'git-remote-https.mjs')
    fs.copyFileSync(helper, helperCopy)
    const outside = path.join(tmp, 'outside.txt')
    const guarded = makeEnv({
      helperFile: helperCopy,
      home: guardedHome,
      extra: {
        NODE_OPTIONS: `--require=${JSON.stringify(guard)}`,
        ZCODE_P26_FILE_SCOPE: 'downloads',
        ZCODE_P26_FILE_GUARD_ROOTS: 'sdcard,storage,data',
        ZCODE_P26_APP_DIR: appDir,
        ZCODE_ENGINE_DIR: engineDir,
      },
    })
    // 先证明护栏在这个环境里真的是装上了的。
    const probe = spawnSync(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(outside)}, 'x')`], { encoding: 'utf8', env: guarded.base })
    assert.notEqual(probe.status, 0)
    assert.match(probe.stderr, /文件访问范围|denied by the file access scope/)
    assert.ok(!fs.existsSync(outside))
    const project = `http://127.0.0.1:${plain.port}/repo.git`
    for (const version of [2, 0]) {
      const dir = path.join(workspace, `v${version}`)
      git(guarded, ['clone', '-q', project, dir], { cwd: workspace, v0: version === 0 })
      fs.writeFileSync(path.join(dir, `护栏${version}.txt`), 'guarded\n')
      commitAll(guarded, dir, '护栏下的提交')
      git(guarded, ['push', '-q', 'origin', `HEAD:refs/heads/guarded-v${version}`], { cwd: dir, v0: version === 0 })
    }
    const heads = git(guarded, ['ls-remote', '--heads', project], { cwd: workspace }).out
    assert.ok(heads.includes('refs/heads/guarded-v2') && heads.includes('refs/heads/guarded-v0'), '护栏下推上去的两个分支都要在：\n' + heads)
    ok('带着真的文件护栏：克隆、提交、推送两种协议都照常；护栏确实是装着的（范围外写入被拒）')
  }

  plain.close()
}

function cleanup() {
  for (const child of servers) child.kill()
  servers.clear()
}

main()
  .then(() => {
    cleanup()
    fs.rmSync(tmp, { recursive: true, force: true })
    console.log(`ok：${passed} 组检查全部通过`)
  })
  .catch((error) => {
    cleanup()
    console.error(error)
    console.error(`临时目录：${tmp}`)
    process.exit(1)
  })
