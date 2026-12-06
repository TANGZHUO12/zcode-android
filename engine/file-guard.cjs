'use strict'
// 文件访问护栏。App 的「设置 → 权限 → 文件访问范围」是「仅 Download 文件夹」时，由 android-env.cjs 通过
// NODE_OPTIONS 里的 --require 装进每个智能体进程（智能体再起的 Node 子进程会继承）。
//
// 为什么要有它：ZCode 自己对工作区之外的文件没有任何硬限制（文件工具的路径策略明确「不硬拦」，Bash 的「沙箱」只是个
// 没实现的字段）；而这台手机的内核没有 Landlock 也没有用户命名空间，不 root 就没有办法从内核层限制一个进程的文件访问范围。
// 所以能做硬墙的只有「经过 Node 文件接口的访问」——ZCode 的读、写、编辑、搜索工具都走这里。这一层按真实路径
// （解析过 .. 和符号链接的）做白名单，模型绕不过去。
// Bash 命令在子进程里碰文件，这一层拦不住：这里只在启动 shell 之前检查命令文本里出现的路径，越界就拒绝执行。
// 它挡得住「不小心乱动」，挡不住刻意绕过（把路径拆开拼、写进脚本里）。见 docs/02「文件访问范围」。
//
// 这个进程之外的东西（服务端进程、不是 Node 的 MCP 服务器、钩子命令、技能脚本）不受它约束。
//
// 环境变量：
//   ZCODE_P26_FILE_SCOPE       downloads（默认，也是没写时的取值）或 storage。storage 不装护栏。
//   ZCODE_P26_APP_DIR          App 自己的目录（/data/user/0/<包名>）；没写就从 HOME 往上三层推。
//   ZCODE_P26_FILE_GUARD_DRY   设成 1 时只导出判定函数、不包装任何东西（给 tools/test-file-guard.cjs 用）。
//   ZCODE_P26_FILE_GUARD_ROOTS  只给测试用：逗号分隔的顶级目录名，命令文本里以这些名字开头的 /xxx 一律当成真实路径去判
//                               （开发机上没有 /sdcard、/data 这些目录，不列出来的话相应的用例测不到）。

const guardEnv = process.env
const scope = guardEnv.ZCODE_P26_FILE_SCOPE || 'downloads'

// 真正的安装在文件末尾（它要用到下面定义的表）。这里是「整个存储」或者只是要拿判定函数做测试：什么都不包装。
const installLater = scope !== 'storage' && guardEnv.ZCODE_P26_FILE_GUARD_DRY !== '1'
module.exports = installLater ? null : { scope, create: createGuard }

/** 判定规则（纯函数，不碰全局）：允许的范围、真实路径、命令文本检查。 */
function createGuard(options) {
  const path = require('node:path')
  const { fileURLToPath } = require('node:url')
  const fs = require('node:fs')
  const config = { scope: 'downloads', appDir: '', env: process.env, ...options }
  const env = config.env
  const currentScope = config.scope

  // 原始实现从全局标记里拿：装第二次（Worker 线程）时 fs 上已经是包装过的版本，拿它解析真实路径会被自己拦住。
  const marker = globalThis[Symbol.for('zcode.p26.fileGuard.real')]
  const real = marker || {
    realpathSync: fs.realpathSync,
    realpathSyncNative: fs.realpathSync.native ? fs.realpathSync.native.bind(fs) : fs.realpathSync,
    lstatSync: fs.lstatSync,
  }
  if (!marker) Object.defineProperty(globalThis, Symbol.for('zcode.p26.fileGuard.real'), { value: real, configurable: true })

  // ── 允许的范围 ────────────────────────────────────────────────────────────
  // 各个根都先解析掉符号链接：系统和调用方给的写法可能不同（/data/user/0/<包名> 和 /data/data/<包名> 是同一处），
  // 而判定时拿的是解析过的真实路径。还不存在的根按原样比。
  const canonical = candidate => {
    try { return String(real.realpathSync(candidate)) } catch { return candidate }
  }
  // App 自己的目录：工作区、ZCode 的配置和数据、缓存都在这里，可读写。
  const appDir = canonical(config.appDir || path.resolve(env.HOME || '/nonexistent', '..', '..', '..'))
  const packageName = path.basename(appDir)
  const downloads = canonical('/storage/emulated/0/Download')
  // 读写都放行的根。
  const rwRoots = [appDir, ...[`/storage/emulated/0/Android/data/${packageName}`, `/storage/emulated/0/Android/obb/${packageName}`].map(canonical)]
  // 只读放行的根：系统的东西。bash、rg、node 的可执行文件在 /data/app 下，没有它们什么都跑不了。
  const roRoots = ['/system', '/vendor', '/product', '/odm', '/oem', '/apex', '/data/app', '/proc'].map(canonical)
  if (currentScope === 'downloads') rwRoots.push(downloads)
  if (currentScope === 'storage') rwRoots.push(canonical('/storage/emulated/0'))
  // App 目录里只许读的部分：引擎自己的代码和预载脚本（改了它们下次启动就没有护栏了）、自带的 bash 和 rg、
  // 服务端写的运行状态、界面进程的偏好和数据库；在手机上编安卓 App 的工具包（改了 jar 就能冒充工具）和签名密钥
  // （私钥不能让模型复制走；apksigner 自己读它签名不受影响）。
  const protectedRoots = [path.join(appDir, 'files', 'engine'), path.join(appDir, 'files', 'bin'), path.join(appDir, 'files', 'run'),
    path.join(appDir, 'shared_prefs'), path.join(appDir, 'databases'), path.join(appDir, 'lib'), path.join(appDir, 'files', 'logs'),
    path.join(appDir, 'files', 'build-tools'), path.join(appDir, 'files', 'signing')]

  /** 这条真实路径是不是一个存在的目录。 */
  function isDirectory(candidate) {
    try {
      return real.lstatSync(candidate).isDirectory()
    } catch {
      return false
    }
  }

  function under(candidate, root) {
    return candidate === root || candidate.startsWith(root + '/')
  }

  /** 只读的探测：问「在不在、是什么」，不看里面有什么。[syscall] 是 `open` 时只在只读打开的情况下才会走到这里。
   *
   *  readlink 也在里面（2026-12-06）：Node 用自己的 JS 实现解析真实路径时，会从根目录往下逐级查看上级目录里的符号链接
   *  指向哪里；安卓上 App 目录的上级 /data/user/0 本身就是指向 /data/data 的链接。pnpm 一装包就走到这一步，
   *  readlink 被当成越界拦掉，整个安装直接失败。链接的目标只是一个路径名，和 stat 看到的是同一类元信息。 */
  const PROBES = new Set(['stat', 'lstat', 'existsSync', 'realpath', 'realpathSync', 'realpathSync.native', 'access', 'open', 'readlink', 'readlinkSync'])

  /**
   * 一个真实路径属于哪一档：rw（读写都行）/ ro（只许读）/ none（不许碰）。
   *
   * 目录的只读探测放行，不管在不在范围内：ZCode 解析路径时会从当前目录一路往上逐级查看父目录——安装插件时
   * 会一直 `stat` 到 `/data/user`（2026-12-04 用户实测踩到；只放行 App 目录的几个祖先不够）。目录的元信息只有
   * 「它在、什么时候改的」，列不出里面的东西（列目录不在这几个调用里）。文件的探测仍按范围拦：免得拿它去探知
   * 范围外有没有某个文件。命令文本检查不传 [syscall]，所以那里目录一律按范围算。
   */
  function classify(candidate, syscall) {
    if (syscall !== undefined && PROBES.has(syscall) && isDirectory(candidate)) return 'ro'
    if (candidate === '/dev' || under(candidate, '/dev')) return 'rw'
    if (rwRoots.some(root => under(candidate, root))) return 'rw'
    if (roRoots.some(root => under(candidate, root))) return 'ro'
    return 'none'
  }

  /** App 目录里受保护的那几处（引擎、自带的程序、运行状态、偏好和数据库）。 */
  function isProtected(candidate) {
    return protectedRoots.some(root => under(candidate, root))
  }

  /** 路径参数（字符串、Buffer、URL）→ 绝对规范路径；数字是文件描述符，返回 null 表示不用检查。 */
  function toPath(value, base) {
    if (typeof value === 'string') return path.resolve(base, value)
    if (Buffer.isBuffer(value)) return path.resolve(base, value.toString())
    if (value instanceof URL) {
      try { return path.resolve(fileURLToPath(value)) } catch { return null }
    }
    return null
  }

  /**
   * 真实路径：从完整路径往上找到第一个存在的祖先，把它解析掉符号链接，再接上余下的部分。
   * 目标还不存在（要新建的文件）时也能算对；工作区里一个指向别处的符号链接骗不过去。
   */
  // 共享存储有好几种写法（/sdcard、/storage/self/primary、/mnt/user/0/emulated …），指的都是 /storage/emulated/0。
  // 先归成一种，判定不依赖文件系统里有没有这些符号链接。
  const STORAGE_ALIASES = ['/storage/self/primary', '/mnt/pass_through/0/emulated', '/mnt/user/0/emulated', '/sdcard']
  function normalizeStorage(candidate) {
    for (const alias of STORAGE_ALIASES) {
      if (candidate === alias) return '/storage/emulated/0'
      if (candidate.startsWith(alias + '/')) return '/storage/emulated/0' + candidate.slice(alias.length)
    }
    return candidate
  }

  function realPath(candidate) {
    let current = normalizeStorage(candidate)
    const tail = []
    for (;;) {
      let resolved
      try {
        resolved = real.realpathSync(current)
      } catch (error) {
        const code = error && error.code
        if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES' && code !== 'EPERM' && code !== 'ELOOP') throw error
      }
      if (resolved !== undefined) return tail.length === 0 ? String(resolved) : path.resolve(String(resolved), ...tail)
      const parent = path.dirname(current)
      if (parent === current) return candidate
      tail.unshift(path.basename(current))
      current = parent
    }
  }

  /**
   * 命令文本里写着的 /xxx，第一段是不是这台机器上真实存在的顶级目录（文件也行）。
   *
   * 只用来判断命令文本里的「绝对路径」到底是不是路径。脚本里的正则（/url\(...\)/）、除法、注释，长得和绝对路径一模一样，
   * 但它们的第一段在根目录下并不存在；而真要碰范围外的位置，路径的第一段一定真实存在——安卓的根目录是只读的，
   * 模型造不出新的顶级目录。所以第一段不存在的写法不当成路径，不会漏掉真正的越界。
   * （2026-12-05 用户在 P26 上做 PDF 时撞到：一段下载字体的 node -e 脚本里有正则 /url\(/，被当成要碰 /url，连拒了十几次；
   * 还有习惯性的 `cd /tmp 2>/dev/null || cd ~`——安卓上没有 /tmp，命令自己会退回。）
   *
   * [knownRoots] 是测试用的：开发机上没有安卓那些顶级目录，把列出的名字当成存在。真实的判定以文件系统为准。
   */
  const knownRoots = new Set(config.knownRoots || [])
  const rootEntries = new Map()
  function underRealRoot(candidate) {
    const name = candidate.slice(1).split('/')[0]
    if (name === '') return true // 光一个 "/"：照旧当成路径去判
    if (rootEntries.has(name)) return rootEntries.get(name)
    let exists = knownRoots.has(name)
    if (!exists) {
      try { real.lstatSync('/' + name); exists = true } catch { exists = false }
    }
    rootEntries.set(name, exists)
    return exists
  }

  const scopeText = currentScope === 'downloads' ? 'the workspace and the Download folder' : 'everywhere'

  /** 每拦一次调一下（安装时接的是往 App 目录里写记录）；只做判定时不传。 */
  const onDenied = config.onDenied || null

  /** 留下拦截记录：智能体进程的标准错误没人收，不留记录就看不出它拦了什么、有没有误伤。带上调用方那几层调用栈。 */
  function note(kind, detail) {
    if (!onDenied) return
    try {
      const frames = (new Error().stack || '').split('\n').map(part => part.trim())
        .filter(part => part && !part.includes('file-guard.cjs')).slice(0, 6).join('\n    ')
      onDenied(`${kind} ${detail}\n    ${frames}`)
    } catch { /* 记录写不了也不能影响拦截本身 */ }
  }

  function denied(candidate, syscall) {
    const error = new Error(`EACCES: denied by the file access scope, ${syscall} '${candidate}' (allowed: ${scopeText}; change it in Settings > Permissions > File access scope)`)
    error.code = 'EACCES'
    error.errno = -13
    error.syscall = syscall
    error.path = candidate
    note('fs', `${syscall} '${candidate}'`)
    return error
  }

  /**
   * 检查一个路径参数。[needed] 是 rw 或 ro；不允许就抛错（EACCES）。[base] 是解析相对路径的起点。
   * App 目录里受保护的那几处（引擎代码、自带的程序、运行状态、偏好和数据库）只许读：改了引擎代码，下次启动就没有护栏了。
   * 返回值没有意义，调用方接着用原来的参数调原始实现。
   */
  function check(value, needed, syscall, base) {
    const candidate = toPath(value, base)
    if (candidate === null) return
    const real = realPath(candidate)
    const grade = classify(real, syscall)
    if (grade === 'none' || (needed === 'rw' && (grade === 'ro' || isProtected(real)))) throw denied(candidate, syscall)
  }

  // ── 命令文本 ──────────────────────────────────────────────────────────────
  // 只认路径的几种写法：绝对路径、~ 开头、./ ../ 开头、重定向的目标。别的词不当路径（免得把提交说明之类当成文件）。
  // 另外把整段文本里出现的绝对路径字面量全部扫一遍，命令替换、find -exec、解释器的 -c / -e 代码也算在内。

  function expandHome(text, home) {
    if (text === '~') return home
    if (text.startsWith('~/')) return path.join(home, text.slice(2))
    return text
  }

  const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
  const REDIRECT = /^(\d*)(>>|&?>|<&)(.*)$/
  // 前一个字符不能是名字的一部分：./x、../x、~/x、${X}/x 里的斜杠不是绝对路径的开头；https:// 里的两个斜杠互相挡住。
  const ABSOLUTE = /(?<![\w.\\/$&~}])((?:\/[\w.\-+@]+)+\/?)/g


  /**
   * 检查一段命令文本。返回第一个越界的路径；都合规返回 null。
   * [cwd] 是相对路径的起点；[variables] 是已知的 shell 变量（HOME、TMPDIR 和命令里赋过值的）。
   */
  function offendingPath(command, cwd, variables) {
    const home = (variables && variables.HOME) || env.HOME || ''
    const known = { HOME: home, TMPDIR: env.TMPDIR || '', ...(variables || {}) }
    let current = cwd
    const expand = text => expandHome(text, home)
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name) => (name in known ? known[name] : all))
      .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (all, name) => (name in known ? known[name] : all))
    // 返回越界的那个规范路径；合规返回 null。[kind] 是 scope（范围外就不行）或 protected（受保护的目录连提都不许提）。
    const judge = (text, kind) => {
      const expanded = expand(text)
      let candidate = null
      if (expanded.startsWith('/') || expanded.startsWith('~/') || expanded === '~') candidate = path.resolve(expanded)
      else if (expanded.startsWith('./') || expanded.startsWith('../') || expanded === '.' || expanded === '..') candidate = path.resolve(current, expanded)
      if (candidate === null) return null
      // 以 / 开头的写法：第一段不是这台机器上真实存在的顶级目录，就不是路径（正则、除法、注释……），见 underRealRoot。
      if (expanded.startsWith('/') && !underRealRoot(candidate)) return null
      if (kind === 'protected') return isProtected(realPath(candidate)) ? candidate : null
      return classify(realPath(candidate)) === 'none' ? candidate : null
    }
    const firstBad = (...texts) => {
      for (const text of texts) {
        if (typeof text !== 'string') continue
        const bad = judge(text, 'scope')
        if (bad) return bad
        const protectedOne = judge(text, 'protected')
        if (protectedOne) return protectedOne
      }
      return null
    }

    // 整体扫描：文本里出现的每一个绝对路径字面量都得在范围内。引号里的也算（分不清是在用还是在说，宁可拒绝）；
    // here-document 的正文除外（那是要写进文件的内容，不是命令）。
    const scanned = command.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, '')
    for (const match of scanned.matchAll(ABSOLUTE)) {
      const bad = firstBad(match[1])
      if (bad) return bad
    }

    // 按命令逐条看：相对路径的写法、重定向的目标、变量赋值、cd。
    for (const line of scanned.replace(/\\\n/g, ' ').split(/\n|;|&&|\|\||\||\(|\)|\{|\}/)) {
      const words = line.match(/(?:[^\s"'\\]|\\.|"(?:\\.|[^"\\])*"|'[^']*')+/g) || []
      let expectTarget = false
      for (const raw of words) {
        const word = raw.replace(/^['"]|['"]$/g, '')
        const redirect = REDIRECT.exec(word)
        if (expectTarget) {
          // 上一个词是单独的重定向符：这个词就是目标，不管长什么样都当路径看。
          expectTarget = false
          if (/^(<<|<<<)$/.test(word)) continue
          const bad = firstBad(word)
          if (bad) return bad
          continue
        }
        if (redirect && redirect[2] !== '<') {
          // 和目标连在一起写的重定向（>out.txt、2>/dev/null）：把目标那部分当路径看。
          if (redirect[3] !== '' && redirect[2] !== '<<') {
            const bad = firstBad(redirect[3])
            if (bad) return bad
          }
          continue
        }
        if (/^(>>|>|<&|&>)$/.test(word)) { expectTarget = true; continue }
        if (/^(<<-?|<<<)$/.test(word)) { expectTarget = true; continue }
        const assignment = ASSIGN.exec(word)
        if (assignment) {
          const bad = firstBad(assignment[2])
          if (bad) return bad
          known[assignment[1]] = expand(assignment[2])
          continue
        }
        const bad = firstBad(word)
        if (bad) return bad
      }
      // cd / pushd：后面那个词是目录，之后的相对路径都从它算起（子 shell 里的 cd 也会影响后面：从严）。
      const cd = /(?:^|[\s;&|])(?:cd|pushd)\s+(?:-[a-zA-Z]+\s+)*([^\s;&|)]+)/.exec(line)
      if (cd) {
        const target = expand(cd[1])
        if (target !== '-') current = path.isAbsolute(target) ? path.resolve(target) : path.resolve(current, target)
      }
    }
    return null
  }

  return { scope: currentScope, appDir, downloads, rwRoots, roRoots, protectedRoots, classify, isProtected, realPath, check, denied, note, offendingPath }
}

// ── 安装：包装 fs 和 child_process ─────────────────────────────────────────

/** open 的打开方式要不要写。 */
function flagsWrite(flags, constants) {
  if (typeof flags === 'number') return (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)) !== 0
  return /[wa+]/.test(typeof flags === 'string' ? flags : 'r')
}

// 路径参数的位置，以及每个位置需要的权限：ro（只读就够）/ rw（要写）/ flags（open：看打开方式）。
// 表里的名字是回调版的名字；同名的同步版（名字后面加 Sync）和 fs.promises 上的同名函数按同一张表包装。
// existsSync 特殊：范围外的路径当作不存在，不报错。
const READ = 'ro'
const WRITE = 'rw'
const TABLE = {
  access: [[0, READ]], existsSync: [[0, 'probe']], stat: [[0, READ]], lstat: [[0, READ]], readlink: [[0, READ]], realpath: [[0, READ]],
  readdir: [[0, READ]], opendir: [[0, READ]], readFile: [[0, READ]], createReadStream: [[0, READ]], statfs: [[0, READ]],
  watch: [[0, READ]], watchFile: [[0, READ]], open: [[0, 'flags']],
  writeFile: [[0, WRITE]], appendFile: [[0, WRITE]], createWriteStream: [[0, WRITE]], mkdir: [[0, WRITE]], mkdtemp: [[0, WRITE]],
  rename: [[0, WRITE], [1, WRITE]], copyFile: [[0, READ], [1, WRITE]], cp: [[0, READ], [1, WRITE]],
  link: [[0, READ], [1, WRITE]], symlink: [[1, WRITE]],
  rm: [[0, WRITE]], rmdir: [[0, WRITE]], unlink: [[0, WRITE]], truncate: [[0, WRITE]], chmod: [[0, WRITE]], lchmod: [[0, WRITE]],
  chown: [[0, WRITE]], lchown: [[0, WRITE]], utimes: [[0, READ], [1, WRITE]], lutimes: [[0, READ], [1, WRITE]],
}

function install() {
  const fs = require('node:fs')
  // 日志同步写：这个进程里同步起子进程的时候，异步的写出会被吞掉。
  const log = text => { try { fs.writeSync(2, text) } catch { /* 写不了就算了 */ } }
  const path = require('node:path')
  const childProcess = require('node:child_process')
  const { syncBuiltinESMExports } = require('node:module')
  // 拒绝记录：files/logs/file-guard.log，每拦一次追加一行（超过 1 MB 从头写）。这里存下的是还没包装过的实现。
  const appDir = guardEnv.ZCODE_P26_APP_DIR || ''
  const guardLog = appDir ? path.join(appDir, 'files', 'logs', 'file-guard.log') : null
  // 写记录只用最底层的 openSync / writeSync / closeSync（这里存下的都是包装之前的），自己拼追加写。
  // 不能用 appendFileSync / writeFileSync：它们内部会去调 fs.openSync——那是包装过的，而记录文件在受保护的 files/logs 里，
  // 于是护栏把自己拦掉、错误被吞掉：2026-12-05 在 P26 上查明，拦了几十次，记录文件却根本不存在。
  const rawOpenSync = fs.openSync
  const rawWriteSync = fs.writeSync
  const rawCloseSync = fs.closeSync
  const rawMkdirSync = fs.mkdirSync
  const appendLog = (file, text) => {
    const fd = rawOpenSync(file, 'a', 0o600)
    try { rawWriteSync(fd, text) } finally { rawCloseSync(fd) }
  }
  const sizeOfLog = fs.statSync
  const resetLog = file => { rawCloseSync(rawOpenSync(file, 'w', 0o600)) }
  if (guardLog) { try { rawMkdirSync(path.dirname(guardLog), { recursive: true }) } catch { /* 已经有啦 */ } }
  const rules = createGuard({
    scope,
    appDir,
    // 只给测试用：开发机上没有安卓那些顶级目录，列出要当成「真实存在」的名字（ZCODE_P26_FILE_GUARD_ROOTS，逗号分隔）。
    knownRoots: String(guardEnv.ZCODE_P26_FILE_GUARD_ROOTS || '').split(',').map(name => name.trim()).filter(Boolean),
    onDenied: guardLog
      ? entry => {
          try {
            try {
              if (sizeOfLog(guardLog).size > 1024 * 1024) resetLog(guardLog, '')
            } catch { /* 记录文件还没有：不用截 */ }
            appendLog(guardLog, `${new Date().toISOString()} pid ${process.pid} ${entry}\n`)
          } catch { /* 目录还没建之类：写不了就算了 */ }
        }
      : null,
  })
  const constants = fs.constants

  // 已经装过（Worker 线程会再跑一遍预载）：fs 模块是整个进程共享的，不用再包。
  if (globalThis[Symbol.for('zcode.p26.fileGuard')]) return globalThis[Symbol.for('zcode.p26.fileGuard')].rules

  // 同一个进程里只装一次。
  const cwd = () => process.cwd()
  const neededFor = (needed, args) => (needed === 'flags' ? (flagsWrite(args[1], constants) ? WRITE : READ) : needed)

  function wrapSync(original, name, positions) {
    return function (...args) {
      const syscall = name.replace(/Sync$/, '')
      for (const [index, needed] of positions) {
        if (index >= args.length) continue
        if (needed === 'probe') {
          const candidate = toPathOrNull(args[index])
          if (candidate !== null && rules.classify(rules.realPath(candidate), 'existsSync') === 'none') return false
          continue
        }
        rules.check(args[index], neededFor(needed, args), syscall, cwd())
      }
      return original.apply(this, args)
    }
  }

  function wrapAsync(original, name, positions) {
    return async function (...args) {
      for (const [index, needed] of positions) {
        if (index >= args.length) continue
        rules.check(args[index], neededFor(needed, args), name, cwd())
      }
      return original.apply(this, args)
    }
  }

  function toPathOrNull(value) {
    if (typeof value === 'string' || Buffer.isBuffer(value)) return path.resolve(cwd(), String(value))
    return null
  }

  // realpath 的 .native 变体：包装之前先把原函数留下来，包完再挂到新函数上。
  const nativeRealpathSync = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native.bind(fs) : null
  const nativeRealpath = typeof fs.realpath.native === 'function' ? fs.realpath.native.bind(fs) : null
  // 回调版、同步版、Promise 版各包一遍。同步版必须单独包：Node 的 readFileSync / writeFileSync 内部会经过 openSync，
  // 但 statSync、mkdirSync、unlinkSync、renameSync 这些是自己直接调底层的，漏了就是漏了。
  for (const name of Object.keys(TABLE)) {
    const positions = TABLE[name]
    if (typeof fs[name] === 'function') fs[name] = wrapSync(fs[name], name, positions)
    if (typeof fs[name + 'Sync'] === 'function') fs[name + 'Sync'] = wrapSync(fs[name + 'Sync'], name + 'Sync', positions)
    if (typeof fs.promises[name] === 'function') fs.promises[name] = wrapAsync(fs.promises[name], name, positions)
  }
  if (nativeRealpathSync) fs.realpathSync.native = wrapSync(nativeRealpathSync, 'realpathSync', TABLE.realpath)
  if (nativeRealpath) fs.realpath.native = wrapSync(nativeRealpath, 'realpath', TABLE.realpath)
  // fs.promises.open 拿到的句柄**不用再包**。句柄上的方法（readFile、writeFile、appendFile、stat…）一个都不接收路径，
  // 路径在 open 的时候已经按表检查过了。
  // 这里原来给每个方法都检查「第一个参数」：writeFile / appendFile 的第一个参数是要写的内容，于是内容被当成了路径——
  // 只要文件以 / 开头（JS 文件第一行的 // 注释、CSS 的 /* 注释），就被当成越界的绝对路径拒掉。
  // 2026-12-05 用户在 P26 上做 PDF 时撞到：9 次 Write 失败，报错里的「路径」是文件正文。
  syncBuiltinESMExports()

  // ── Bash 命令：启动 shell 之前检查命令文本 ────────────────────────────────
  const SHELL_NAMES = new Set(['bash', 'sh', 'ash', 'dash', 'zsh', 'ksh', 'mksh'])
  const realSpawn = childProcess.spawn
  const realSpawnSync = childProcess.spawnSync

  function isShell(file) {
    return typeof file === 'string' && (SHELL_NAMES.has(path.basename(file)) || file === guardEnv.SHELL)
  }

  /** 从 shell 的参数里找 -c 后面的命令文本（-c 之后第一个不以 - 开头的参数）。 */
  function shellCommand(args) {
    const index = args.indexOf('-c')
    if (index === -1) return null
    for (let i = index + 1; i < args.length; i++) {
      if (args[i].startsWith('-')) continue
      return args[i]
    }
    return null
  }

  function refusal(offending) {
    return '[文件访问范围] 这条命令没有执行：它要碰允许范围之外的位置 ' + offending +
      '。当前允许的范围是' + (scope === 'downloads' ? '工作区和 Download 文件夹' : '整个存储') +
      '。要访问别的地方，请到「设置 → 权限 → 文件访问范围」里调整。\n'
  }

  function quote(text) {
    return "'" + text.replace(/'/g, "'\\''") + "'"
  }

  // 命令文本越界就不执行它，换成一个只往标准错误里写原因、退出码 126 的命令
  // （stdio、cwd、env、输出编码都用调用方原来给的）。
  const refusalArgs = offending => ['-c', `printf '%s' ${quote(refusal(offending))} >&2; exit 126`]
  childProcess.spawn = function (file, args, options) {
    if (isShell(file) && Array.isArray(args)) {
      const command = shellCommand(args)
      if (command !== null) {
        const bad = rules.offendingPath(command, (options && options.cwd) || cwd())
        if (bad) {
          log(`file-guard: refused a shell command touching ${bad}\n`)
          rules.note('shell', `command touching ${bad}: ${command.replace(/\s+/g, ' ').slice(0, 300)}`)
          return realSpawn.call(childProcess, file, refusalArgs(bad), options)
        }
      }
    }
    return realSpawn.call(childProcess, file, args, options)
  }
  childProcess.spawnSync = function (file, args, options) {
    if (isShell(file) && Array.isArray(args)) {
      const command = shellCommand(args)
      if (command !== null) {
        const bad = rules.offendingPath(command, (options && options.cwd) || cwd())
        if (bad) {
          log(`file-guard: refused a shell command touching ${bad}\n`)
          rules.note('shell', `command touching ${bad}: ${command.replace(/\s+/g, ' ').slice(0, 300)}`)
          return realSpawnSync.call(childProcess, file, refusalArgs(bad), options)
        }
      }
    }
    return realSpawnSync.call(childProcess, file, args, options)
  }
  syncBuiltinESMExports()

  const installed = { ...rules, isShell, shellCommand }
  Object.defineProperty(globalThis, Symbol.for('zcode.p26.fileGuard'), { value: { rules: installed }, configurable: true })
  log(`file-guard: installed (scope ${scope}, app dir ${rules.appDir})\n`)
  return installed
}

if (installLater) module.exports = install()
