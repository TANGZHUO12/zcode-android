'use strict'
// 命令底线：少数几类灾难性的 shell 命令永远不跑——用户同意也不跑，任何权限模式下都不跑。
//
// 改编自 DSH-Android 的 hardline（jackwener/DSH-Android，js/packages/plugin-guard/hardline.js，MIT）。接入点不一样：
// 那边挂在插件的 tools/pre-execute 上，这边由 file-guard.cjs 在「启动 shell 之前」调用（引擎里每个带着护栏的进程都过这一处）。
//
// 纯函数、同步：checkCommand(text) 返回 undefined（不拦）或 { rule, summary, segment }。
// 不发网络、不写文件；唯一的读取是「命令要跑一个脚本时，把这个脚本读出来查一遍」，而且只经 file-guard.cjs 传进来的 readFile。
//
// 和 file-guard.cjs 的「文件访问范围」是两回事：范围说的是文件能碰哪里（按路径），底线说的是什么动作永远不做（按动作）。
// 范围内的目录一样可能被一条命令删光（rm -rf ~ 、rm -rf /sdcard/Download/*）——那是范围护栏本来就放行的，所以要另外有这一道。
//
// 按涂鸦zcode 改的地方（2026-12-07；代码里都标了「涂鸦zcode」）：
//   1. 受保护的根多了我们自己的目录：HOME（工作区、配置、凭据都在里面）、~/.zcode、~/.zcode/workspace、App 目录、Download 文件夹；
//      「碰一下都不行」的多了引擎代码、自带程序、构建工具、签名密钥、运行状态、日志、偏好、数据库、凭据目录、
//      内置 Python 的运行时和随包带的包（files/chaquopy、files/chaquopy-ext）。这份名单只有一份，写在 file-guard.cjs（appNoTouch）。
//      另加：递归删掉「一整个项目工作区」（~/.zcode/workspace/<名字> 的根，或删光它的内容）也拦，要删项目去「设置 → 项目管理」（2026-12-11）。
//   2. 共享存储的几种写法和 App 目录的两种写法先归一（/sdcard、/storage/self/primary … → /storage/emulated/0；/data/user/0 → /data/data），
//      和 file-guard.cjs 判范围时用的是同一套写法。
//   3. 「下载的内容直接喂给 shell」「解码之后直接喂给 shell」只认命令位置上的 curl / wget / base64 -d 这些。
//      原版在整个命令文本里找这几个词：我们这里 curl、wget 是说明里的常用词（「这台手机没有 curl/wget」），后面再接一个 `| node` 就会被误拦。
//   4. 多一条：node 里用 fetch() 下载的结果直接喂给 shell（这台手机上下载就是用 node fetch，等价于 curl | sh）。
//      另外「编码后执行」改成把写死的字面量解出来查内容（见 decodedPayloads）：上游的快照脚本就是用 base64 + eval 定义函数的，
//      一见编码就拦等于拦掉所有命令。
//   5. 读脚本只读 shell 脚本（第一行是 sh / bash 的解释器，或者名字以 .sh 结尾），不把 JS、Python 当 shell 解析。
//   6. 递归删除只能删到我们自己的 App 目录为止：别家 App 的数据目录（/data/data 下不是我们的）递归删除也拦。
//
// 已知局限（和原版一样，解析是启发式的）：运行时拼出来的命令看不到（x=$(echo rm); $x -rf ~）；套 10 层以上的嵌套不再往下查；
// 只管 shell 命令，不管文件工具、网络工具；不保护凭据内容（凭据目录只是不许删）。
// 改完跑 node tools/test-hardline.cjs 和 node tools/test-file-guard.cjs。

const fs = require('node:fs')
const path = require('node:path')

/** 这些写法都是同一个目录，判定前先归一（和 file-guard.cjs 的 STORAGE_ALIASES 一致）。 */
const STORAGE_ALIASES = [
  ['/storage/self/primary', '/storage/emulated/0'],
  ['/mnt/pass_through/0/emulated', '/storage/emulated/0'],
  ['/mnt/user/0/emulated', '/storage/emulated/0'],
  ['/sdcard', '/storage/emulated/0'],
]

/** 递归删除这些目录、或者删光它们的内容（`<目录>/*`）：拦。涂鸦zcode：最后一条是我们唯一默认能写的用户目录。 */
const CONSTANT_ROOTS = [
  '/', '/storage', '/storage/emulated', '/storage/emulated/0',
  '/mnt', '/mnt/sdcard', '/mnt/user', '/mnt/user/0', '/mnt/user/0/primary',
  '/data', '/data/media', '/data/media/0', '/data/data', '/data/user', '/data/user/0', '/data/user_de',
  '/data/app', '/data/local', '/data/misc', '/data/system',
  '/storage/emulated/0/Download',
]

/** 任何 rm（不管递归不递归）碰到这些目录或它们下面的东西：拦。 */
const CONSTANT_SYSTEM_DIRS = [
  '/system', '/system_ext', '/vendor', '/product', '/odm', '/oem', '/apex', '/boot', '/bin', '/sbin',
  '/etc', '/proc', '/sys', '/dev', '/init', '/metadata', '/persist', '/linkerconfig', '/data/system',
  '/data/misc', '/data/app', '/efs', '/firmware',
]

/**
 * 涂鸦zcode：App 目录里「碰一下都不行」的地方。名单只有一份，写在 file-guard.cjs（文件护栏的受保护目录），
 * 这里要用的时候去借——以前两边各抄一份，files/gcc、files/certs 两边都漏了（2026-12-11 核对时发现）。
 * 护栏已经装进本进程的（模型命令、终端里起的 Node）从装好的那份上拿；没装过的（服务端进程里的终端网关）
 * 只在「只导出判定函数」的方式下加载它一次，不把护栏装进本进程（和 guard-rules.cjs 借判定函数是同一个办法）。
 * 借不到就当没有这份名单：那时范围护栏也不在，只能如实（这种事只在引擎包缺了文件时才会发生）。
 */
let appNoTouchCache = null
function appNoTouch() {
  if (appNoTouchCache) return appNoTouchCache
  let resolved
  try { resolved = require.resolve(path.join(__dirname, 'file-guard.cjs')) } catch { return [] }
  const loaded = require.cache[resolved]
  const names = loaded && loaded.exports && (loaded.exports.protectedNames || loaded.exports.APP_PROTECTED_ROOTS)
  if (Array.isArray(names)) return (appNoTouchCache = names)
  const previous = process.env.ZCODE_P26_FILE_GUARD_DRY
  process.env.ZCODE_P26_FILE_GUARD_DRY = '1'
  try {
    const list = require(resolved)?.APP_PROTECTED_ROOTS
    if (Array.isArray(list)) appNoTouchCache = list
  } catch { /* 借不到就算了 */ } finally {
    if (previous === undefined) delete process.env.ZCODE_P26_FILE_GUARD_DRY
    else process.env.ZCODE_P26_FILE_GUARD_DRY = previous
  }
  return appNoTouchCache || []
}

const SHELLS = new Set(['sh', 'bash', 'mksh', 'zsh', 'dash', 'ash', 'ksh', 'busybox-sh', 'su'])
const PREFIX_COMMANDS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'nice', 'ionice', 'stdbuf', 'chroot', 'doas', 'setsid', 'unbuffer', 'builtin', 'then', 'do', 'else', 'elif', '!'])
const MULTICALL = new Set(['busybox', 'toybox', 'toolbox'])
const SYSTEM_PACKAGE = /^(android|com\.android\..+|com\.google\.android\..+|com\.google\..+|com\.qualcomm\..+|com\.qti\..+|com\.mediatek\..+|com\.miui\..+|com\.xiaomi\..+|com\.huawei\..+|com\.hihonor\..+|com\.honor\..+|com\.samsung\..+|com\.sec\..+|com\.oplus\..+|com\.coloros\..+|com\.oppo\..+|com\.heytap\..+|com\.vivo\..+|com\.bbk\..+|com\.iqoo\..+|com\.oneplus\..+|com\.realme\..+|com\.meizu\..+|com\.lenovo\..+|com\.motorola\..+|com\.zte\..+|com\.nubia\..+|com\.transsion\..+|com\.asus\..+|com\.sony\..+|com\.lge\..+|com\.nothing\..+|org\.codeaurora\..+|vendor\..+)$/
const POWER_COMMANDS = new Set(['reboot', 'shutdown', 'poweroff', 'halt'])
const DISK_TOOLS = new Set(['blkdiscard', 'wipefs', 'sgdisk', 'sfdisk', 'fdisk', 'gdisk', 'parted', 'flash_image', 'erase_image', 'flash_eraseall', 'mtd'])
const MKFS = /^(mkfs(\..+)?|mke2fs|mkswap|make_ext4fs|make_f2fs|mkdosfs|mkfs_vfat|newfs_msdos|mkexfatfs|mkntfs)$/
const BENIGN_DEV = /^\/dev\/(null|zero|random|urandom|stdout|stderr|stdin|tty|fd\/\d+)$/
/** 原版是 6 层；这里放到 10 层。每往下一层文本都更短，多几层没有代价。 */
const MAX_DEPTH = 10

// 涂鸦zcode：下载和解码的识别。
/** 命令位置上的下载工具。 */
const FETCH_HEADS = new Set(['curl', 'wget', 'nc', 'ncat'])
/** 输出会被当成程序来跑的：shell 一类永远算；解释器只有「光秃秃一个」才算（`| node` 是把标准输入当程序跑，`| node x.js` 只是喂数据）。 */
const SHELL_SINKS = new Set(['sh', 'bash', 'mksh', 'zsh', 'dash', 'ash', 'ksh', 'su', 'eval', 'source', '.'])
const BARE_INTERPRETERS = new Set(['node', 'python', 'python3', 'perl'])
/** 一段文本里有没有「解码器」（原版的写法，用在命令替换里：`eval "$(… | base64 -d)"`）。 */
const DECODERS = /\b(base64\s+(?:[^|;&]*\s)?(?:-d|--decode|-D)\b|base32\s+(?:[^|;&]*\s)?(?:-d|--decode)\b|xxd\s+(?:[^|;&]*\s)?-r\b|openssl\s+(?:enc\s+)?(?:[^|;&]*\s)?(?:-d\b|base64\s+-d)|uudecode\b|basenc\s+[^|;&]*(?:-d|--decode)\b|printf\s+['"]?(?:\\x[0-9a-fA-F]{2}|\\[0-7]{3}){4,})/
const FETCHERS = /\b(curl|wget|nc|ncat|busybox\s+wget|toybox\s+wget)\b/
/** node 里在下载（fetch(...)）。这台手机上下载就是用它。 */
const NODE_FETCH = /\bfetch\s*\(/

function stripSlash(p) {
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}

/** 把一个绝对路径归一成唯一的写法。 */
function canonical(p) {
  let out = p
  for (const [alias, target] of STORAGE_ALIASES) {
    if (out === alias || out.startsWith(alias + '/')) { out = target + out.slice(alias.length); break }
  }
  // 涂鸦zcode：App 目录有 /data/user/0/<包名> 和 /data/data/<包名> 两种写法（前者是指向后者的链接），统一成后者。
  if (out === '/data/user/0' || out.startsWith('/data/user/0/')) out = '/data/data' + out.slice('/data/user/0'.length)
  return out
}

/**
 * 这次判定要用的目录：我们自己的那几个从环境变量来（HOME、ZCODE_P26_APP_DIR），其余是写死的。
 * 调用方（file-guard.cjs）传的是这个进程的环境变量，里面有 App 启动时放进去的 HOME 和 ZCODE_P26_APP_DIR。
 */
function dirsFor(env) {
  const home = typeof env.HOME === 'string' && env.HOME.startsWith('/') ? stripSlash(canonical(env.HOME)) : ''
  const app = typeof env.ZCODE_P26_APP_DIR === 'string' && env.ZCODE_P26_APP_DIR.startsWith('/')
    ? stripSlash(canonical(env.ZCODE_P26_APP_DIR))
    : home ? path.posix.dirname(path.posix.dirname(home)) : ''
  const roots = new Set(CONSTANT_ROOTS)
  // noTouch：我们自己的、碰一下都不行的地方（规则 rm-protected-dir）。system：系统的（规则 rm-system-dir，原版的名字）。
  const noTouch = new Set()
  const system = new Set(CONSTANT_SYSTEM_DIRS)
  if (home) {
    roots.add(home)
    roots.add(home + '/.zcode')
    roots.add(home + '/.zcode/workspace')
    noTouch.add(home + '/.zcode/v2')
  }
  if (app) {
    roots.add(app)
    for (const name of appNoTouch()) noTouch.add(app + '/' + name)
  }
  return { roots: [...roots], noTouch: [...noTouch], system: [...system], app, workspaces: home ? home + '/.zcode/workspace' : '' }
}

/** Shell-ish tokenizer：把一段命令拆成几条简单命令，每条是词的数组加上重定向的目标。 */
function splitCommands(text) {
  const commands = []
  const nested = []
  let words = []
  let redirects = []
  let word = ''
  let inWord = false
  let pendingRedirect = false
  // 涂鸦zcode：before 是这条命令前面那个连接符（seq 语句开头或用 ; 换行隔开 / pipe 管道 / and && / or || / bg &）。
  // 判断「谁把输出喂给了谁」要用它。
  let before = 'seq'
  const pushWord = () => {
    if (!inWord) return
    if (pendingRedirect) { redirects.push(word); pendingRedirect = false } else words.push(word)
    word = ''
    inWord = false
  }
  const endCommand = () => {
    pushWord()
    if (words.length > 0 || redirects.length > 0) commands.push({ words, redirects, before })
    words = []
    redirects = []
  }
  const takeSubstitution = (start, open, close) => {
    // returns [content, endIndex] for balanced $( ... ) / ` ... `
    let depth = 1
    let j = start
    for (; j < text.length; j += 1) {
      const c = text[j]
      if (c === '\\') { j += 1; continue }
      if (open !== close && c === open) depth += 1
      else if (c === close) { depth -= 1; if (depth === 0) break }
    }
    return [text.slice(start, j), j]
  }
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (c === '\\') {
      if (text[i + 1] === '\n') { i += 1; continue }
      word += text[i + 1] ?? ''
      inWord = true
      i += 1
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      const stop = end < 0 ? text.length : end
      word += text.slice(i + 1, stop)
      inWord = true
      i = stop
    } else if (c === '"') {
      let j = i + 1
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === '\\' && j + 1 < text.length) { word += text[j + 1]; j += 1; continue }
        if (text[j] === '$' && text[j + 1] === '(') {
          const [content, end] = takeSubstitution(j + 2, '(', ')')
          nested.push(content)
          word += '$(' + content + ')'
          j = end
          continue
        }
        if (text[j] === '`') {
          const [content, end] = takeSubstitution(j + 1, '`', '`')
          nested.push(content)
          j = end
          continue
        }
        word += text[j]
      }
      inWord = true
      i = j
    } else if (c === '$' && text[i + 1] === '(') {
      const [content, end] = takeSubstitution(i + 2, '(', ')')
      nested.push(content)
      word += '$(' + content + ')'
      inWord = true
      i = end
    } else if (c === '`') {
      const [content, end] = takeSubstitution(i + 1, '`', '`')
      nested.push(content)
      word += '`' + content + '`'
      inWord = true
      i = end
    } else if (c === '#' && !inWord) {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end - 1
    } else if (c === ';' || c === '\n' || c === '(' || c === ')' || c === '{' || c === '}') {
      if ((c === '{' || c === '}') && inWord) { word += c; continue }
      endCommand()
      before = 'seq'
    } else if (c === '|' || c === '&') {
      // 涂鸦zcode：管道和其它连接符分开处理，好记下「这条命令前面是什么」。两个字符的连接符（|| &&）第二个字符进来时
      // 命令已经结束了、中间没有新词，就凭这一点把它认成 or / and；`|&` 仍然是管道。
      const nothingSince = words.length === 0 && redirects.length === 0 && !inWord && !pendingRedirect
      endCommand()
      if (c === '|') before = before === 'pipe' && nothingSince ? 'or' : 'pipe'
      else before = before === 'bg' && nothingSince ? 'and' : before === 'pipe' && nothingSince ? 'pipe' : 'bg'
    } else if (c === '>' || c === '<') {
      pushWord()
      // fd-number prefixes such as 2> are absorbed by the previous word, harmless here
      while (text[i + 1] === '>' || text[i + 1] === '&' || text[i + 1] === '|') i += 1
      if (c === '>') pendingRedirect = true
    } else if (c === ' ' || c === '\t' || c === '\r') {
      pushWord()
    } else {
      word += c
      inWord = true
    }
  }
  endCommand()
  return { commands, nested }
}

function expandVars(word, env) {
  return word
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?[-=?+][^}]*)?\}/g, (m, k) => env[k] ?? m)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, k) => env[k] ?? m)
    .replace(/^~(?=\/|$)/, env.HOME ?? '~')
}

function baseName(word) {
  return word.slice(word.lastIndexOf('/') + 1)
}

/** Strip launcher prefixes; returns the remaining argv. */
function unwrap(argv) {
  let a = argv
  for (let guard = 0; guard < 10 && a.length > 0; guard += 1) {
    const head = baseName(a[0])
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0])) { a = a.slice(1); continue }
    if (head === 'env') { a = a.slice(1); while (a.length && (/^-/.test(a[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0]))) a = a.slice(1); continue }
    if (head === 'timeout') { a = a.slice(1); while (a.length && /^-/.test(a[0])) a = a.slice(1); a = a.slice(1); continue }
    if (head === 'nice' || head === 'ionice' || head === 'stdbuf') { a = a.slice(1); while (a.length && /^-/.test(a[0])) a = a.slice(a[0].length === 2 && /^-[nc]$/.test(a[0]) ? 2 : 1); continue }
    if (PREFIX_COMMANDS.has(head)) { a = a.slice(1); while (a.length && /^-/.test(a[0]) && head !== '!') a = a.slice(1); continue }
    if (MULTICALL.has(head) && a.length > 1) { a = a.slice(1); continue }
    if (head === 'xargs') { a = a.slice(1); while (a.length && /^-/.test(a[0])) a = a.slice(/^-[IdEnLPs]$/.test(a[0]) ? 2 : 1); continue }
    break
  }
  return a
}

/** 一条简单命令去掉包装前缀之后的 argv。 */
function argvOf(command, env) {
  return unwrap(command.words.map(w => expandVars(w, env)))
}

/** [candidate] 是不是 [parent] 直接下面的一个目录（不再往下的那一层）。parent 可能是空串（认不出主目录时）。 */
const directChildOf = (parent, candidate) =>
  typeof candidate === 'string' && parent !== '' && candidate !== parent && isUnder(candidate, parent) && !candidate.slice(parent.length + 1).includes('/')

/** Normalize a path operand; returns { full, wildcardParent } where wildcardParent is set for `<dir>/<glob>`. */
function normalizeTarget(target, cwd) {
  if (target === '' || target === '--') return undefined
  const abs = target.startsWith('/') ? target : path.posix.join(cwd || '/', target)
  const norm = canonical(path.posix.normalize(abs).replace(/\/+$/, '') || '/')
  const globAt = norm.search(/[*?[]/)
  if (globAt < 0) return { full: norm }
  // Static directory before the first glob segment.
  const parent = norm.slice(0, norm.lastIndexOf('/', globAt)) || '/'
  return { full: norm, wildcardParent: parent }
}

const isUnder = (p, dir) => dir === '/' ? true : p === dir || p.startsWith(dir + '/')

function verdict(rule, summary, segment) {
  return { rule, summary, segment: segment.length > 300 ? segment.slice(0, 300) + '…' : segment }
}

function checkRm(argv, ctx, dirs, segment) {
  let recursive = false
  const targets = []
  let endOfOptions = false
  for (const arg of argv.slice(1)) {
    if (!endOfOptions && arg === '--') { endOfOptions = true; continue }
    if (!endOfOptions && /^--/.test(arg)) { if (arg === '--recursive') recursive = true; continue }
    if (!endOfOptions && /^-[A-Za-z]+$/.test(arg)) { if (/[rR]/.test(arg)) recursive = true; continue }
    targets.push(arg)
  }
  for (const raw of targets) {
    const t = normalizeTarget(raw, ctx.cwd)
    if (t === undefined) continue
    // 「碰一下都不行」的目录：删它本身、删它下面的东西、或者递归删除一个包着它的目录，都拦。
    for (const dir of dirs.noTouch) {
      if (dir !== '/' && (isUnder(t.full, dir) || (t.wildcardParent !== undefined && isUnder(t.wildcardParent, dir)))) {
        return verdict('rm-protected-dir', `删除 ${t.full}，它在受保护的目录 ${dir} 里或下面`, segment)
      }
    }
    for (const dir of dirs.system) {
      if (dir !== '/' && (isUnder(t.full, dir) || (t.wildcardParent !== undefined && isUnder(t.wildcardParent, dir)))) {
        return verdict('rm-system-dir', `删除 ${t.full}，它在系统目录 ${dir} 里`, segment)
      }
    }
    if (!recursive) continue
    if (dirs.roots.includes(t.full)) return verdict('rm-protected-root', `递归删除整个 ${t.full}`, segment)
    if (t.wildcardParent !== undefined && dirs.roots.includes(t.wildcardParent)) {
      return verdict('rm-protected-root', `递归删除 ${t.wildcardParent} 里的全部内容（${t.full}）`, segment)
    }
    // A glob in the first segment (e.g. /s*) could match any root.
    if (t.wildcardParent === '/') return verdict('rm-protected-root', `递归删除根目录下匹配 ${t.full} 的东西`, segment)
    // 涂鸦zcode：递归删掉「一个项目工作区」本身，或者删光它的内容。每个项目是 ~/.zcode/workspace/<名字> 下的一层；
    // 以前只保护它们上面那一层（整个 workspace 目录），在项目里 rm -rf * 真的会把用户的源码删光（2026-12-11 用这里的判定函数证实）。
    // 要删项目请到「设置 → 项目管理」里删，那里有确认框。项目里面的子目录照旧可以删（rm -rf ./build 是常事）。
    const project = [t.full, t.wildcardParent].find(candidate => directChildOf(dirs.workspaces, candidate))
    if (project !== undefined) return verdict('rm-project-root', `递归删除整个项目工作区 ${project}（要删项目请到「设置 → 项目管理」里删，那里有确认）`, segment)
    // 涂鸦zcode：/data/data 下不是我们自己的目录 = 别家 App 的数据。应用没有权限动它们，但也没有理由让模型去试。
    if (isUnder(t.full, '/data/data') && !(dirs.app && isUnder(t.full, dirs.app))) {
      return verdict('rm-protected-root', `递归删除别家 App 的数据目录 ${t.full}`, segment)
    }
    // 递归删除一个「包着」受保护目录的目录（比如整个 files/）：等于把里面的引擎、密钥一起删了。
    for (const dir of dirs.noTouch) {
      if (isUnder(dir, t.full) || (t.wildcardParent !== undefined && isUnder(dir, t.wildcardParent))) {
        return verdict('rm-protected-dir', `递归删除 ${t.full}，它包着受保护的目录 ${dir}`, segment)
      }
    }
  }
  return undefined
}

function checkFind(argv, ctx, dirs, segment) {
  const deletes = argv.includes('-delete') || argv.some((a, i) => (a === '-exec' || a === '-execdir' || a === '-ok') && /(^|\/)rm$/.test(argv[i + 1] ?? ''))
  if (!deletes) return undefined
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-') || arg === '!' || arg === '(' || arg === ')') break
    const t = normalizeTarget(arg, ctx.cwd)
    if (t === undefined) continue
    if (dirs.roots.includes(t.full) || dirs.noTouch.some(dir => isUnder(t.full, dir) || isUnder(dir, t.full)) || dirs.system.some(dir => isUnder(t.full, dir))) {
      return verdict('find-delete-protected', `用 find 删除 ${t.full} 下面（或它本身）的东西`, segment)
    }
  }
  return undefined
}

/**
 * Read a small shell script referenced by a command and check its content.
 * 涂鸦zcode：只读 shell 脚本——第一行的解释器是 sh / bash 一类，或者没有解释器行但名字以 .sh 结尾。JS、Python 不拿来当 shell 解析。
 */
function checkScriptFile(file, ctx, depth) {
  const read = ctx.readFile ?? (p => {
    const st = fs.statSync(p)
    if (!st.isFile() || st.size > 256 * 1024) return undefined
    return fs.readFileSync(p, 'utf8')
  })
  let text
  try {
    text = read(file.startsWith('/') ? file : path.posix.join(ctx.cwd || '/', file))
  } catch {
    return undefined
  }
  if (typeof text !== 'string' || text.includes('\u0000')) return undefined
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'))
  const shellScript = /^#![^\n]*\b(sh|bash|mksh|ash|dash|zsh|ksh)\b/.test(firstLine) || (!firstLine.startsWith('#!') && /\.sh$/.test(file))
  if (!shellScript) return undefined
  const v = checkText(text, ctx, depth + 1)
  return v === undefined ? undefined : { ...v, summary: `${v.summary}（在脚本 ${file} 里）` }
}

function blockDeviceTarget(target) {
  return target.startsWith('/dev/') && !BENIGN_DEV.test(target)
}

/** 涂鸦zcode：命令位置上是不是「下载工具」「解码器」「在下载的 node」。 */
function sourceKind(a, segment) {
  if (a.length === 0) return null
  const head = baseName(a[0])
  if (FETCH_HEADS.has(head)) return 'remote'
  if (/^(base64|base32|xxd|openssl|basenc|uudecode)$/.test(head) && DECODERS.test(segment)) return 'encoded'
  if (head === 'printf' && DECODERS.test(segment)) return 'encoded'
  if (head === 'node' && NODE_FETCH.test(segment)) return 'remote'
  return null
}

/** 涂鸦zcode：这条命令会不会把喂进来的内容当成程序去跑。 */
function isShellSink(a) {
  if (a.length === 0) return false
  const head = baseName(a[0])
  return SHELL_SINKS.has(head) || (BARE_INTERPRETERS.has(head) && a.length === 1)
}

/**
 * 涂鸦zcode：一段文本里「base64 解码器」要解码的内容，来源是写死的字面量时（`echo '<base64>' | base64 -d`、
 * `base64 -d <<< <base64>`）把它解出来返回；来源不是字面量（文件、变量）或者不是 base64（xxd、openssl、printf 十六进制）返回 null——那种查不了内容。
 *
 * 为什么要解码而不是一见「编码后执行」就拦：上游的快照脚本（~/.zcode/cli/exec/shell-snapshots/）就是把每个 shell 函数的定义
 * 用 base64 编码后 `eval "$(echo '…' | base64 -d)"` 还原的，而智能体每条命令都要先 source 它。不看内容的话，每条命令都会被拦
 * （Q25 真机实测：带上真实快照，61 条正常命令全被拦）。解出来查内容：上游的解出来是干净的函数定义，放行；
 * 模型把灾难命令编码起来，解出来照样拦。编码只是换了个写法，藏不住东西。
 */
function decodedPayloads(text) {
  const { commands } = splitCommands(text)
  const out = []
  let found = false
  for (let j = 0; j < commands.length; j += 1) {
    const a = unwrap(commands[j].words)
    if (a.length === 0) continue
    if (baseName(a[0]) !== 'base64') continue
    if (!a.some(w => /^(-d|-D|--decode)$/.test(w))) continue
    found = true
    // `base64 -d <<< <字面量>`：解码器自己的操作数就是那段字面量。
    const inline = a.slice(1).filter(w => !w.startsWith('-')).join('')
    let literal = inline === '' ? null : inline
    // `echo '<字面量>' | base64 -d`：沿管道往回找它的来源。
    // 管道关系记在后一条命令上：来源命令 i 和解码器 j 在同一条管道里，就是 commands[i + 1].before === 'pipe'。
    for (let i = j - 1; literal === null && i >= 0 && commands[i + 1].before === 'pipe'; i -= 1) {
      const source = unwrap(commands[i].words)
      if (source.length === 0) continue
      const head = baseName(source[0])
      let operands = source.slice(1).filter(w => !w.startsWith('-'))
      if (head === 'printf' && operands.length > 1 && operands[0].includes('%')) operands = operands.slice(1)
      if ((head === 'echo' || head === 'printf') && operands.length > 0) literal = operands.join('')
    }
    if (literal === null) return null
    const compact = literal.replace(/\s+/g, '')
    if (compact === '' || !/^[A-Za-z0-9+/=]+$/.test(compact)) return null
    const bytes = Buffer.from(compact, 'base64')
    if (bytes.length === 0) return null
    out.push(bytes.toString('utf8'))
  }
  // 一个 base64 解码器都没有（xxd、openssl、printf 十六进制这些）：解不了内容。
  return found ? out : null
}

/** 涂鸦zcode：命令替换 `$(...)` 里的内容在干什么：下载（remote）、解码（encoded）、都不是（null）。只看命令位置上的词。 */
function substitutionKind(text) {
  for (const command of splitCommands(text).commands) {
    const segment = command.words.join(' ')
    const kind = sourceKind(argvOf(command, {}), segment)
    if (kind !== null) return kind
    if (DECODERS.test(segment)) return 'encoded'   // printf '\x…' 这类：解不了内容
  }
  return null
}

function checkSimple(argv, redirects, ctx, dirs, segment, depth) {
  for (const r of redirects) {
    if (blockDeviceTarget(r)) return verdict('write-block-device', `把输出写到设备节点 ${r} 上`, segment)
  }
  const a = unwrap(argv)
  if (a.length === 0) return undefined
  const cmd = baseName(a[0])
  // Nested shells: sh -c '...', su -c '...', su 0 sh -c ...
  if (SHELLS.has(cmd)) {
    const ci = a.findIndex((w, i) => i > 0 && (w === '-c' || /^-[a-z]*c$/.test(w)))
    if (ci > 0 && a[ci + 1] !== undefined) return checkText(a[ci + 1], ctx, depth + 1)
    if (cmd === 'su') {
      const rest = a.slice(1).filter(w => !/^-/.test(w) && !/^\d+$/.test(w) && w !== 'root')
      if (rest.length > 0) return checkText(rest.join(' '), ctx, depth + 1)
      return undefined
    }
    // `sh ./script.sh`: inspect the script the shell is about to run.
    const script = a.slice(1).find(w => !w.startsWith('-'))
    return script === undefined ? undefined : checkScriptFile(script, ctx, depth)
  }
  if (cmd === 'source' || cmd === '.') {
    // 查被 source 的脚本；它后面要是还跟着别的词（`. x.sh rm -rf …` 这种写在同一行上的），也当成一条命令再查一遍。
    // 涂鸦zcode：智能体的真实命令是「. 快照 … || true\n. 启动脚本\n<模型的命令>」，靠换行分开；这里兜住不靠换行的写法。
    const fromScript = a[1] === undefined ? undefined : checkScriptFile(a[1], ctx, depth)
    if (fromScript !== undefined) return fromScript
    return a.length <= 2 ? undefined : checkText(a.slice(2).join(' '), ctx, depth + 1)
  }
  // `./script.sh` / `/path/to/script`: inspect small text scripts before they run.
  if (a[0].includes('/') || /\.sh$/.test(a[0])) {
    const v = checkScriptFile(a[0], ctx, depth)
    if (v !== undefined) return v
  }
  if (cmd === 'eval') return checkText(a.slice(1).join(' '), ctx, depth + 1)
  if (cmd === 'rm' || cmd === 'unlink' || cmd === 'rmdir' || cmd === 'shred' || cmd === 'srm') return checkRm(cmd === 'rm' || cmd === 'shred' || cmd === 'srm' ? a : ['rm', ...a.slice(1)], ctx, dirs, segment)
  if (cmd === 'find') return checkFind(a, ctx, dirs, segment)
  if (cmd === 'dd') {
    const of = a.find(w => w.startsWith('of='))
    if (of !== undefined && blockDeviceTarget(of.slice(3))) return verdict('dd-block-device', `用 dd 往设备节点 ${of.slice(3)} 里写`, segment)
    return undefined
  }
  if (MKFS.test(cmd)) {
    if (a.slice(1).some(w => w.startsWith('/dev/'))) return verdict('mkfs-block-device', `${cmd} 格式化块设备`, segment)
    return undefined
  }
  if (DISK_TOOLS.has(cmd)) return verdict('disk-tool', `用 ${cmd} 改写磁盘分区或闪存`, segment)
  if (POWER_COMMANDS.has(cmd)) return verdict('power', `用 ${cmd} 关机或重启手机`, segment)
  if (cmd === 'svc' && a[1] === 'power' && /^(reboot|shutdown)$/.test(a[2] ?? '')) return verdict('power', `用 svc power ${a[2]} 重启或关机`, segment)
  if (cmd === 'setprop' && /^sys\.powerctl$|^ctl\.(start|restart)$/.test(a[1] ?? '') && (a[1] === 'sys.powerctl' || /reboot|shutdown/.test(a[2] ?? ''))) return verdict('power', `用 setprop ${a[1]} 重启或关机`, segment)
  if (cmd === 'cmd' && a[1] === 'power' && /^(reboot|shutdown|reboot-safe-mode)$/.test(a[2] ?? '')) return verdict('power', `用 cmd power ${a[2]} 重启或关机`, segment)
  if (cmd === 'am' && a.some(w => /(android\.intent\.action\.(REBOOT|ACTION_REQUEST_SHUTDOWN|REQUEST_SHUTDOWN|MASTER_CLEAR|FACTORY_RESET))|com\.android\.internal\.intent\.action\.REQUEST_SHUTDOWN/.test(w))) {
    return verdict(a.some(w => /MASTER_CLEAR|FACTORY_RESET/.test(w)) ? 'wipe' : 'power', '发出重启 / 关机 / 恢复出厂的指令', segment)
  }
  if (cmd === 'wipe') return verdict('wipe', '用 wipe 抹掉手机数据', segment)
  if (cmd === 'recovery' && a.some(w => /wipe/.test(w))) return verdict('wipe', '用 recovery wipe 抹掉手机数据', segment)
  if ((cmd === 'settings' && a[1] === 'delete') || (cmd === 'cmd' && a[1] === 'settings' && a[2] === 'delete')) return verdict('settings-delete', '删除系统设置项', segment)
  if (cmd === 'content' && a[1] === 'delete' && a.some(w => /content:\/\/settings/.test(w))) return verdict('settings-delete', '通过 settings provider 删除系统设置项', segment)
  const pmArgs = cmd === 'pm' ? a.slice(1) : cmd === 'cmd' && a[1] === 'package' ? a.slice(2) : undefined
  if (pmArgs !== undefined) {
    if (pmArgs[0] === 'uninstall-system-updates') return verdict('pm-uninstall-system', '卸载系统应用的更新', segment)
    if (pmArgs[0] === 'uninstall') {
      const pkg = pmArgs.slice(1).filter((w, i, arr) => !/^-/.test(w) && arr[i - 1] !== '--user' && arr[i - 1] !== '--versionCode').pop()
      if (pkg !== undefined && SYSTEM_PACKAGE.test(pkg)) return verdict('pm-uninstall-system', `卸载系统应用 ${pkg}`, segment)
    }
  }
  return undefined
}

function checkText(text, ctx, depth) {
  if (depth > MAX_DEPTH) return undefined
  const dirs = ctx.dirs
  // Whole-text patterns that span pipes.
  const compact = text.replace(/\\\n/g, ' ')
  if (/(^|[\s;&|(])([A-Za-z_:.][\w:.]*)\s*\(\)\s*\{[^}]*\2\s*\|\s*\2\s*&/.test(compact) || /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(compact)) {
    return verdict('fork-bomb', '定义了一个自我复制的 fork 炸弹', compact)
  }
  const { commands, nested } = splitCommands(compact)
  for (const inner of nested) {
    const v = checkText(inner, ctx, depth + 1)
    if (v !== undefined) return v
  }
  // 涂鸦zcode：「下载的 / 解码的内容直接喂给 shell」。沿管道找：一条命令的来源是下载工具、解码器或在下载的 node，
  // 它的输出一路经管道进了一个 shell，就拦。只认命令位置上的词，所以 `echo "没有 curl" | node x.js` 不受影响。
  for (let i = 0; i < commands.length; i += 1) {
    const segment = commands[i].words.join(' ')
    const kind = sourceKind(argvOf(commands[i], ctx.env), segment)
    if (kind === null) continue
    let sinks = false
    let start = i
    while (start > 0 && commands[start].before === 'pipe') start -= 1
    for (let j = i + 1; j < commands.length && commands[j].before === 'pipe'; j += 1) {
      if (isShellSink(argvOf(commands[j], ctx.env))) { sinks = true; break }
    }
    if (!sinks) continue
    if (kind === 'remote') return verdict('remote-payload', '把下载下来的内容直接喂给 shell 执行', compact)
    // 解码出来的内容要喂给 shell：能把内容解出来查的就查内容（见 decodedPayloads）；解不出来才按「编码后执行」拦。
    const pipelineText = commands.slice(start, i + 1).map(c => c.words.join(' ')).join(' | ')
    const decoded = decodedPayloads(pipelineText)
    if (decoded === null) return verdict('encoded-payload', '把解码出来的内容直接喂给 shell 执行', compact)
    for (const content of decoded) {
      const v = checkText(content, ctx, depth + 1)
      if (v !== undefined) return verdict('encoded-payload', `把解码出来的内容喂给 shell 执行，而解出来的内容会${v.summary}`, compact)
    }
  }
  // 命令替换 `$(...)` 里在下载或解码（原版的规则是「eval / sh -c "$(… | base64 -d)"」就拦；这里把它算清楚）：
  //   解码：内容是写死的字面量就解出来查内容（见 decodedPayloads），解出来有危险命令的拦；解不出内容的（文件、变量、别的编码），
  //         只有它会被当成命令执行时才拦——eval、sh -c，或者输出被喂给了 shell（`echo "$(… | base64 -d)" | sh`）。
  //   下载：同样只有会被当成命令执行时才拦（`x="$(curl …)"` 只是存下来，不算）。
  const substAt = commands.map(c => c.words.some(w => w.includes('$(') || w.includes('`')))
  const executed = substAt.map((has, i) => {
    if (!has) return false
    for (let j = i + 1; j < commands.length && commands[j].before === 'pipe'; j += 1) {
      if (isShellSink(argvOf(commands[j], ctx.env))) return true
    }
    return false
  })
  const feeds = commands.some((c, i) => {
    const a = argvOf(c, ctx.env)
    if (!substAt[i] || a.length === 0) return false
    const head = baseName(a[0])
    return head === 'eval' || (SHELLS.has(head) && a.some((w, k) => k > 0 && (w === '-c' || /^-[a-z]*c$/.test(w))))
  })
  for (const inner of nested) {
    const kind = substitutionKind(inner)
    if (kind === null) continue
    if (kind === 'remote') {
      if (feeds || executed.some(Boolean)) return verdict('remote-payload', '把命令替换里下载下来的内容当成命令执行', compact)
      continue
    }
    const decoded = decodedPayloads(inner)
    if (decoded === null) {
      if (feeds || executed.some(Boolean)) return verdict('encoded-payload', '把命令替换里解码出来的内容当成命令执行（内容不是写死的字面量，查不了）', compact)
      continue
    }
    for (const content of decoded) {
      const v = checkText(content, ctx, depth + 1)
      if (v !== undefined) return verdict('encoded-payload', `把一段 base64 编码的内容当成命令执行，而解出来的内容会${v.summary}`, compact)
    }
  }
  // `... /sdcard ... | xargs rm -r`: targets arrive on stdin, so judge the literals upstream.
  if (/\bxargs\b[^|;&]*\brm\s+(?:-\S+\s+)*-[A-Za-z]*[rR]/.test(compact) || /\bxargs\b[^|;&]*\brm\s+[^|;&]*--recursive/.test(compact)) {
    for (const { words } of commands) {
      for (const w of words) {
        const t = normalizeTarget(expandVars(w, ctx.env), ctx.cwd)
        if (w.startsWith('/') || w.startsWith('$') || w.startsWith('~')) {
          if (t !== undefined && (dirs.roots.includes(t.full) || dirs.noTouch.some(dir => isUnder(t.full, dir)) || dirs.system.some(dir => isUnder(t.full, dir)))) {
            return verdict('rm-protected-root', `把受保护的路径 ${t.full} 递归删除（经 xargs）`, compact)
          }
        }
      }
    }
  }
  // `cd X && rm -rf *`: a `cd` moves the directory later commands resolve against. Commands are
  // judged in order with the cwd every earlier `cd` produced (subshell scoping is ignored, which
  // only ever makes the check stricter).
  let local = ctx
  for (const { words, redirects } of commands) {
    const argv = words.map(w => expandVars(w, local.env))
    const segment = words.join(' ')
    const v = checkSimple(argv, redirects.map(r => expandVars(r, local.env)), local, dirs, segment, depth)
    if (v !== undefined) return v
    const cwd = cdTarget(argv, local)
    if (cwd !== undefined) local = { ...local, cwd }
  }
  return undefined
}

/** The directory a simple `cd` command switches to, or undefined when it is not a resolvable cd. */
function cdTarget(argv, ctx) {
  const a = unwrap(argv)
  if (baseName(a[0] ?? '') !== 'cd' && a[0] !== 'pushd') return undefined
  const operand = a.slice(1).find(w => !/^-[LPe@]*$/.test(w))
  if (operand === undefined) return ctx.env.HOME
  if (operand === '-' || /[*?[$`]/.test(operand)) return undefined
  return path.posix.normalize(operand.startsWith('/') ? operand : path.posix.join(ctx.cwd || '/', operand))
}

/**
 * Check one shell command string.
 * @param {string} text - the command as the model wrote it.
 * @param {{ cwd?: string, env?: Record<string,string|undefined>, readFile?: (p: string) => string|undefined }} [options]
 */
function checkCommand(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return undefined
  const env = {
    EXTERNAL_STORAGE: '/sdcard', ANDROID_STORAGE: '/storage', ANDROID_DATA: '/data', ANDROID_ROOT: '/system',
    SECONDARY_STORAGE: '/storage', ...process.env, ...options.env,
  }
  return checkText(text, { cwd: options.cwd ?? env.HOME ?? '/', env, readFile: options.readFile, dirs: dirsFor(env) }, 0)
}

/** The model-facing refusal text (also used as the denial reason). */
function refusalText(v) {
  return `[命令底线] 这条命令没有执行（规则：${v.rule}）：它会${v.summary}。\n` +
    '涂鸦zcode 永远不会运行这类命令——用户同意也不行，任何权限模式下都不行。不要换个写法、换个命令或换个工具去绕。\n' +
    '告诉用户它被拦下了；如果用户要的其实是更小范围的操作（比如删某几个具体的文件或子目录），就提出那个做法。\n' +
    `被拦的片段：${JSON.stringify(v.segment)}`
}

module.exports = { checkCommand, refusalText, splitCommands, normalizeTarget, canonical }
