'use strict'
// 文件访问护栏。App 的「设置 → 权限 → 文件访问范围」是「仅 Download 文件夹」时，由 android-env.cjs 通过
// NODE_OPTIONS 里的 --require 装进每个智能体进程（智能体再起的 Node 子进程会继承）。
//
// 为什么要有它：ZCode 自己对工作区之外的文件没有任何硬限制（文件工具的路径策略明确「不硬拦」，Bash 的「沙箱」只是个
// 没实现的字段）；而这台手机的内核没有 Landlock 也没有用户命名空间，不 root 就没有办法从内核层限制一个进程的文件访问范围。
// 所以能做硬墙的只有「经过 Node 文件接口的访问」——ZCode 的读、写、编辑、搜索工具都走这里。这一层按真实路径
// （解析过 .. 和符号链接的）做白名单，模型绕不过去。解析按内核的规矩：先跟到符号链接指向的地方、再退 `..`，
// 不按字面折叠（2026-12-13 改，见 createGuard 里的 realPath）。
// Bash 命令在子进程里碰文件，这一层拦不住：这里只在启动 shell 之前检查命令文本里出现的路径，越界就拒绝执行。
// 它挡得住「不小心乱动」，挡不住刻意绕过（把路径拆开拼、写进脚本里）。见 docs/02「文件访问范围」。
//
// 这个进程之外的东西（服务端进程、不是 Node 的 MCP 服务器、钩子命令、技能脚本）不受它约束。
//
// 这个预载会进两类进程（2026-12-07 加的区分，见 check() 里「问在不在」那段）：
//   引擎自己起的进程——智能体本身（上游的 Read / Write / Edit / Glob / Grep 在这里跑），还有文档、git、浏览器、Python
//     四个 MCP 服务器和 pnpm、构建工具的入口（脚本都在引擎目录里）。这一类按「智能体进程」对待；
//   模型用命令起出来的子进程——vite、vitest、tsc、eslint 这类工具（经 NODE_OPTIONS 继承进来），入口在工作区里。
// 两类进程的护栏规则完全一样，只有一处回答方式不同，而且只在子进程里：范围外的文件「问在不在」一律回答「不存在」。
//
// 启动 shell 之前还多一道「命令底线」（hardline.cjs，2026-12-07 加）：少数几类灾难性的命令（递归删整个存储、删光工作区、
// 格式化、重启、恢复出厂……）不执行，用户同意也不执行。它和文件访问范围是两回事：范围说的是「文件能碰哪里」，
// 底线说的是「什么命令永远不跑」。两种范围档位下都装。
// 起子进程的每个入口（spawn、exec、execFile 和它们的同步版）都过这同一套检查，fork 补原生护栏的环境（2026-12-11）。
//
// 环境变量：
//   ZCODE_P26_FILE_SCOPE       downloads（默认，也是没写时的取值）或 storage。storage 不装范围护栏（命令底线照装）。
//   ZCODE_P26_APP_DIR          App 自己的目录（/data/user/0/<包名>）；没写就从 HOME 往上三层推。
//   ZCODE_ENGINE_DIR          引擎目录：入口脚本在它里面的进程按智能体进程对待（见下面 insideEngine）。
//   ZCODE_P26_FILE_GUARD_DRY   设成 1 时只导出判定函数、不包装任何东西（给 tools/test-file-guard.cjs 用）。
//   ZCODE_P26_FILE_GUARD_ROOTS  只给测试用：逗号分隔的顶级目录名，命令文本里以这些名字开头的 /xxx 一律当成真实路径去判
//                               （开发机上没有 /sdcard、/data 这些目录，不列出来的话相应的用例测不到）。
//   ZCODE_P26_GUARD_HOST       只给测试用：强制指定这是哪类进程（agent 或 tool）。平时按启动参数自己认。

const guardEnv = process.env
const scope = guardEnv.ZCODE_P26_FILE_SCOPE || 'downloads'

/**
 * 入口脚本在不在引擎目录里。两种写法都认：App 目录有 /data/user/0/<包名> 和 /data/data/<包名> 两种，
 * 前者是后者的链接，传进来的和解析出来的可能不是同一种。
 */
function insideEngine(entry) {
  const engine = guardEnv.ZCODE_ENGINE_DIR
  if (!engine || typeof entry !== 'string' || entry === '') return false
  const real = file => { try { return require('node:fs').realpathSync(file) } catch { return null } }
  const roots = new Set([engine.replace(/\/+$/, ''), real(engine)])
  const candidates = new Set([entry.replace(/\/+$/, ''), real(entry)])
  for (const candidate of candidates) {
    if (!candidate) continue
    for (const root of roots) if (root && (candidate === root || candidate.startsWith(root + '/'))) return true
  }
  return false
}

/**
 * 这个进程是引擎自己起的（agent），还是模型用命令起出来的子进程（tool）。
 * 只影响范围外的文件「问在不在」怎么回答（见 check()），护栏的规则两类进程完全一样。
 */
const host = (() => {
  const forced = guardEnv.ZCODE_P26_GUARD_HOST
  if (forced === 'agent' || forced === 'tool') return forced
  // 认不出来的一律当子进程：那样只是范围外的「问在不在」换了个回答，护栏本身不松。
  try {
    // 智能体是 `node --require … <引擎目录>/agent/zcode.cjs app-server --stdio` 起来的（engine/main.mjs）。
    if (/(?:^|[\\/])zcode\.cjs$/.test(process.argv[1] || '') && process.argv.includes('app-server')) return 'agent'
    // 引擎自己起的其它 Node 进程也算智能体这一边：文档、git、浏览器、Python 四个 MCP 服务器，pnpm 和构建工具的入口，
    // 脚本都在引擎目录里。它们是给模型用的工具，不是「模型用命令起的子进程」，范围外的文件照旧拒绝并说明原因。
    // （2026-12-07 查明：把它们当成子进程，read_document 读范围外的文件会报「文件不存在」，把真正的原因藏起来了。）
    return insideEngine(process.argv[1]) ? 'agent' : 'tool'
  } catch {
    return 'tool'
  }
})()

/**
 * App 目录里只许读的部分（相对 App 目录的路径）。**名单只有这一份**：命令底线（hardline.cjs）要用的时候到这里来借。
 * 以前两边各抄一份，files/gcc、files/certs 两边都漏了（2026-12-11 核对时发现）：模型能改 GCC 的头文件
 * （以后每次编译都带上它塞进去的东西），也能往给 Node 用的证书清单里加一张证书（之后所有 https 连接都可能被中间人解密）。
 * Python 那一侧的规则写在 Kotlin 里（PythonHost.kt），引用不了这里，由 tools/test-file-guard.cjs 钉着两边一致。
 * 加新目录的时候：这里加一行，到 PythonHost.kt 的规则里加一条，再往 test-file-guard.cjs 的用例里加断言。
 */
const APP_PROTECTED_ROOTS = Object.freeze([
  // 引擎自己的代码和预载脚本：改了它们下次启动就没有护栏了
  'files/engine',
  // 自带程序的链接（bash、node、rg、git…）：改了链接就能换成别的程序
  'files/bin',
  // 服务端写的运行状态：原生护栏的规则文件、引擎状态、安装状态
  'files/run',
  // 运行状态里的令牌（访问令牌、engine-status.json）：1.7.4 起从 files/run 挪进这个子目录。
  // files/run 本身要保持可读（统一入口、启动器、构建工具要读 guard-rules.json），所以令牌单独放这一处，
  // 同时进「受保护」和「秘密」两个名单：读写都不许。只有引擎进程（不受护栏）和界面进程（护栏之外）碰它；
  // 模型命令里的 BuildTools CLI 要看的 browserBridge 信息另有一份只含桥信息的小文件（files/run/cli-status.json）。
  'files/run/private',
  // 拦截记录：模型不能把自己的拦截记录抹掉
  'files/logs',
  // 在手机上编安卓 App 的工具包：改了 jar 就能冒充工具
  'files/build-tools',
  // Go 的标准库源码和工具链接（1.5.9）：模型往里写一个源文件，下次编出来的程序就是它改过的
  'files/go',
  // GCC 的头文件、启动文件、运行库（1.6.0）：同一个理由。要执行的编译程序在安装库目录里，本来就写不了
  'files/gcc',
  // CMake / CTest / Ninja 的版本化资源（1.7.6）：Modules/Templates/工具链文件都是可执行脚本或受信配置，改坏了
  // 以后每次配置/构建都是模型塞进去的东西。只许读不许写。
  'files/cmake',
  // 受保护的稳定视图（1.7.6）：files/share/cmake-4.5、files/share/zcode-cmake 的软链指向当前版本实际目录；
  // 模型改了软链就能把 CMake 指到自己的模块，或改工具链文件绕过受保护路径。
  'files/share',
  // protoc 的标准 .proto 库（1.7.x）：模型编 .proto 时要读它，但改坏了以后每次生成的都是它塞进去的东西。
  // 标准 .proto 目录，只许读不许写（防模型改坏）。
  'files/protoc',
  // 内置 Poppler 运行资源（poppler-data CMap/映射表、fonts.conf、许可）和 current 稳定软链：只由安装器写。
  // 改 CMap/字体配置就能篡改以后所有 PDF 文本抽取/渲染结果；它只读但**不是秘密**（不进 SECRET_ROOTS），
  // file-guard / 原生护栏层允许读、拒绝写；PythonHost 与其余非 Python-import 的 App 受保护目录一致记为 deny
  // （Poppler 不在 Python 进程里跑，也不给 PythonHost 注入任何 Poppler/fontconfig 环境变量）。
  // App 专用 fontconfig 缓存不在这里：它在 cache/poppler-fontconfig（由子进程 fontconfig 自己写）。
  'files/poppler',
  // GDB 的运行数据（1.7.5）：只由引擎安装、只读给受控 GDB 子进程；模型改坏了就能影响调试用到的符号与配置
  'files/gdb',
  // 签名密钥：apksigner 自己读它签名不受影响
  'files/signing',
  // 给 Node 用的证书信任清单（引擎启动时从系统证书库导出的）：加一张证书，之后所有 https 连接都可能被中间人解密
  'files/certs',
  // 内置 Python 的运行时和随包带的包（Pillow 这些）：往里写一个 .py / .so，Python 下次 import 的就是它（2026-12-07 补）。
  // 两个目录只由 PythonHost 解包时写，不经过这里
  'files/chaquopy',
  'files/chaquopy-ext',
  // 对外无线调试的本机钥匙和配对记录（1.6.5）：钥匙等于那台设备的调试权限，模型不能复制走、不能换掉
  'files/adbw',
  // 命令行工具（1.6.6）：装和删由引擎做（1.6.7 起只在「设置 → CLI」里由用户做，模型没有 cli_install），但装好的程序不能让模型改写——改一个字节，
  // 下次「跑这个工具」跑的就是它塞进去的东西。它的家（登录凭据、缓存）在 files/cli-home：模型连读都不许（见 SECRET_ROOTS），
  // 写也不许——往里塞一个配置或凭据文件，工具下次就按它塞的东西行事。只有那个工具自己的进程读写得了（guard.c）。
  // 2026-12-13 补：家原来只在 SECRET_ROOTS 里，结果三层护栏对它都是「拦读不拦写」；秘密目录要两个名单里都有。
  'files/cli',
  'files/cli-home',
  // 密码箱（1.7.4）：箱子和设备钥匙槽都在这里，只由界面进程读写；模型读写都不许（也在 SECRET_ROOTS 里）。
  'files/vault',
  // 界面进程的偏好和数据库
  'shared_prefs',
  'databases',
  // App 自己的库目录
  'lib',
])

/**
 * 受保护目录里「连读都不许」的那几处（相对 App 目录）：界面偏好（API Key、令牌）、数据库、对外无线调试的私钥、
 * 签名密钥、证书信任清单、命令行工具的家（登录凭据）。**名单也只有这一份**：原生护栏的规则（guard-rules.cjs 写 guard-rules.json）从这里取。
 * 这里的每一处都必须也在上面 APP_PROTECTED_ROOTS 里：受保护管「不许写」，这里管「不许读」，两个都有才是读写都不许
 * （tools/test-native-guard.cjs 钉着这一点）。
 *
 * 为什么单独列：受保护目录里别的几处（引擎、自带的程序、Python 的运行时和包）**要能读**——Node 和 Python 自己要从
 * 那儿加载代码和库。只有这几处是「读了就泄露」的，所以读也要拒。
 * 2026-12-12 之前「受保护」只拦写：用变量拼路径的 `cat` 实测读到了 shared_prefs 里的假密钥；模型的 Read 工具
 * （agent 进程里直接 fs.readFile）同样能读——原生护栏和 Node 这一层都是这次一起补上的。
 */
const SECRET_ROOTS = Object.freeze(['shared_prefs', 'databases', 'files/adbw', 'files/signing', 'files/certs', 'files/cli-home', 'files/run/private', 'files/vault'])

/**
 * 一条路径参数 → 绝对路径，**不折叠 `.` 和 `..`**（2026-12-13 改，以前用 path.resolve，它按字面把 `..` 退一级）：
 * 绝对路径照用，相对路径用字符串接在 [base] 后面；只收掉多余的斜杠和末尾的斜杠（内核把连续的斜杠当一个，末尾的斜杠不改变
 * 目标是哪个文件）。怎么解析 `..` 交给 createGuard 里的 realPath（libc 的 realpath，和内核一个规矩）。
 */
function plainPath(value, base) {
  const joined = value.startsWith('/') ? value : `${base}/${value}`
  return joined.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/'
}

// 真正的安装在文件末尾（它要用到下面定义的表）。这里只是要拿判定函数做测试（DRY）：什么都不包装。
const installLater = guardEnv.ZCODE_P26_FILE_GUARD_DRY !== '1'
module.exports = installLater ? null : { scope, create: createGuard, APP_PROTECTED_ROOTS, SECRET_ROOTS }

/** 判定规则（纯函数，不碰全局）：允许的范围、真实路径、命令文本检查。 */
function createGuard(options) {
  const path = require('node:path')
  const { fileURLToPath } = require('node:url')
  const fs = require('node:fs')
  const config = { scope: 'downloads', appDir: '', env: process.env, toolProcess: false, ...options }
  const env = config.env
  const currentScope = config.scope
  // 这是智能体自己的进程，还是模型用命令起的子进程（见文件头的说明）。只影响范围外的文件「问在不在」怎么回答。
  const toolProcess = config.toolProcess === true

  // 原始实现从全局标记里拿：装第二次（Worker 线程）时 fs 上已经是包装过的版本，拿它解析真实路径会被自己拦住。
  // 判定用的解析器是 .native 那一份（libc 的 realpath），不是 Node 自己用 JS 写的 fs.realpathSync：JS 那份开头先
  // path.resolve，把 `..` 按字面折叠了再去跟链接，和内核「先跟到链接指向的地方、再退一级」不是一回事
  // （2026-12-13 实测：工作区里一个指向 App 目录下 files 的链接 l，fs.realpathSync("l/../shared_prefs/engine.xml")
  // 报不存在，libc 的那份给出的是偏好里的那个文件，和内核实际打开的一致）。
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
  // 和下面判路径用的是同一个解析器：根和被检查的路径得按同一种写法比，一边解析成 /data/data、一边退回 /data/user/0 的原样，就永远对不上。
  const canonical = candidate => {
    try { return String(real.realpathSyncNative(candidate)) } catch { return candidate }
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
  // App 目录里只许读的部分：名单在上面（APP_PROTECTED_ROOTS），每一处为什么受保护写在那里。
  const protectedRoots = APP_PROTECTED_ROOTS.map(name => path.join(appDir, name))
  // 连读都不许的那几处（名单在上面 SECRET_ROOTS）：也要解析成真实路径（安卓上 appDir 可能是 /data/user/0 写法）。
  const secretRoots = SECRET_ROOTS.map(name => path.join(appDir, name))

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

  /** 「连读都不许」的那几处（绝对路径）。 */
  function isSecret(candidate) {
    return secretRoots.some(root => under(candidate, root))
  }

  /** 路径参数（字符串、Buffer、URL）→ 绝对路径；数字是文件描述符，返回 null 表示不用检查。 */
  function toPath(value, base) {
    if (typeof value === 'string') return plainPath(value, base)
    if (Buffer.isBuffer(value)) return plainPath(value.toString(), base)
    if (value instanceof URL) {
      try { return plainPath(fileURLToPath(value), base) } catch { return null }
    }
    return null
  }

  /** 一条路径里还带着没解析掉的 `.`、`..`：中间有一级不存在，内核打不开它。 */
  const unresolved = real => /\/\.{1,2}(\/|$)/.test(real)
  const ORDER = { none: 0, ro: 1, rw: 2 }
  /** 两条路径哪条更严就算哪条：先比属于哪一档，一样再看是不是受保护或秘密目录。 */
  function stricter(first, second) {
    const rank = ORDER[classify(first)] - ORDER[classify(second)]
    if (rank !== 0) return rank < 0 ? first : second
    const locked = real => isProtected(real) || isSecret(real)
    return locked(first) && !locked(second) ? first : !locked(first) && locked(second) ? second : first
  }

  /**
   * 真实路径：先让 libc 的 realpath 解析整条（它逐段跟链接，和内核一个规矩，目标存在时给出的就是内核真正会打开的那条路径）；
   * 解析不出来（目标还不存在、中间有一级不在）才从完整路径往上找到第一个存在的祖先，把它解析掉符号链接，
   * 再把截掉的尾部**原样拼回去**（拼接，不折叠）。目标还不存在（要新建的文件）时也能算对；工作区里一个指向别处的符号链接骗不过去。
   *
   * 为什么不按字面折叠 `..`（2026-12-13 改，三层护栏一起改，原生那一层见 guard.c 的 normalize）：内核是逐段走的，
   * 先跟到符号链接指向的地方、再处理后面的 `..`。以前先把 `..` 退一级再去解析，工作区里一个指向 App 目录下 files 的链接 l，
   * `l/../shared_prefs/engine.xml` 字面上是工作区上一层的某个文件（在可写范围里），放行了，内核打开的却是偏好里的令牌；
   * 写同理。拼回来的路径还带着 `..` 的，只可能是中间有一级不存在：内核打开它也是不存在。
   * 截的时候用 path.dirname / path.basename：它们只按最后一个斜杠切开，不折叠。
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
    let current = plainPath(normalizeStorage(candidate), '/')
    const tail = []
    for (;;) {
      let resolved
      try {
        resolved = real.realpathSyncNative(current)
      } catch (error) {
        const code = error && error.code
        if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES' && code !== 'EPERM' && code !== 'ELOOP' && code !== 'ENAMETOOLONG') throw error
      }
      if (resolved !== undefined) {
        const root = String(resolved)
        const joined = tail.length === 0 ? root : root + (root.endsWith('/') ? '' : '/') + tail.join('/')
        // 拼回来还带着 `.`、`..`：中间有一级不存在，内核打不开它。这种路径的字面写法（把 `.`、`..` 按字面理干净）也一起判，
        // 哪条更严算哪条。不这样的话，「可写范围的根/../外面」在根目录本身不存在的机器上字面上看还在那个根里，会被当成范围内
        // 放过去——以前按字面判的时候是拒的，这里不能比以前松。反正内核也打不开它，取严的不会误伤任何打得开的东西
        // （打的开的路径上面已经整条解析掉了，走不到这里）。
        return unresolved(joined) ? stricter(joined, path.resolve(joined)) : joined
      }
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
   *
   * 只问「在不在」的三个调用：stat、lstat、access。模型命令起的子进程里，范围外的文件对它们一律回答「不存在」（2026-12-07）。
   *
   * 为什么需要：vite、vitest、eslint、postcss、babel 这些工具都会从当前目录一路往上层找配置文件（vite 找 tsconfig.json
   * 会一直问到根目录）。范围外的文件问在不在，原来一律拒绝并说明原因，这些工具没料到「查一个不存在的配置文件会被拒」，
   * 当场就崩（Q25 真机实测：vite 起得来，处理第一个文件就退出；vitest 直接退出码 1）。
   *
   * 为什么不泄露任何东西：在不在都是同一个回答，探不出范围外有没有某个文件——和原来「一律拒绝」给的信息一样多。
   * 读、写、列目录、解析链接都照旧拒绝并说明原因，读不到任何内容。
   *
   * 为什么只在子进程里：上游的 Read 工具是「先查在不在，再读」，查不到就直接告诉模型「文件不存在」
   * （core/src/tool/handlers/read.ts 的 createMissingReadFileMessage）。智能体自己的进程里如果也这么回答，
   * 模型读范围外的文件时会被骗说「文件不存在」，护栏拦截的真实原因（去 设置 → 权限 → 文件访问范围 调整）就被藏起来了。
   * 所以智能体进程里一个字不改：照旧拒绝，照旧说明原因。
   */
  const METADATA_PROBES = new Set(['stat', 'lstat', 'access'])

  function check(value, needed, syscall, base) {
    const candidate = toPath(value, base)
    if (candidate === null) return
    const real = realPath(candidate)
    const grade = classify(real, syscall)
    // 读：范围外不行，秘密目录（偏好、数据库、私钥、签名、证书）也不行——它们在 rw 范围里，但读了就泄露。
    if (grade === 'none' || (needed === 'ro' && isSecret(real)) || (needed === 'rw' && (grade === 'ro' || isProtected(real)))) {
      if (toolProcess && grade === 'none' && needed === 'ro' && METADATA_PROBES.has(syscall)) throw missing(candidate, syscall)
      throw denied(candidate, syscall)
    }
  }

  /** 「不存在」。和真正的 ENOENT 一模一样（码、errno、syscall、path），工具按不存在继续往下走。 */
  function missing(candidate, syscall) {
    const error = new Error(`ENOENT: no such file or directory, ${syscall} '${candidate}'`)
    error.code = 'ENOENT'
    error.errno = -2
    error.syscall = syscall
    error.path = candidate
    // 安装那一层凭这个标记认出「这是回答不存在」：回调版的函数要把它经回调送出去，不能同步抛。
    error.answeredMissing = true
    note('probe', `${syscall} '${candidate}' (out of scope, answered as missing)`)
    return error
  }

  // ── 命令文本 ──────────────────────────────────────────────────────────────
  // 只认路径的几种写法：绝对路径、~ 开头、./ ../ 开头、重定向的目标。别的词不当路径（免得把提交说明之类当成文件）。
  // 另外把整段文本里出现的绝对路径字面量全部扫一遍，命令替换、find -exec、解释器的 -c / -e 代码也算在内。

  function expandHome(text, home) {
    // 用字符串接，不用 path.join：path.join 会把后面的 `..` 按字面折叠掉（理由见 realPath）。
    if (text === '~') return home
    if (text.startsWith('~/')) return `${home}/${text.slice(2)}`
    return text
  }

  const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
  const REDIRECT = /^(\d*)(>>|&?>|<&)(.*)$/
  // 前一个字符不能是名字的一部分：./x、../x、~/x、${X}/x 里的斜杠不是绝对路径的开头；https:// 里的两个斜杠互相挡住。
  const ABSOLUTE = /(?<![\w.\\/$&~}])((?:\/[\w.\-+@]+)+\/?)/g


  /**
   * 检查一段命令文本。返回第一个越界的路径；都合规返回 null。
   * [cwd] 是相对路径的起点；[variables] 是已知的 shell 变量（HOME、TMPDIR 和命令里赋过值的）。
   *
   * 判的时候路径**不按字面折叠 `..`**（2026-12-13 改）：交给 realPath 按内核的规矩解析。以前用 path.resolve 先折叠，
   * `cd l && cat ../shared_prefs/engine.xml`（l 是工作区里指向 App 目录下 files 的链接）字面上是工作区上一层的某个文件，放行了。
   * 报给调用方的还是字面上的那条路径（把 `.`、`..` 按字面理干净的那种写法）：那是命令里写的、人看得懂，拒绝的结论不变。
   */
  function offendingPath(command, cwd, variables) {
    const home = (variables && variables.HOME) || env.HOME || ''
    const known = { HOME: home, TMPDIR: env.TMPDIR || '', ...(variables || {}) }
    let current = cwd
    const expand = text => expandHome(text, home)
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name) => (name in known ? known[name] : all))
      .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (all, name) => (name in known ? known[name] : all))
    // 返回越界的那个路径；合规返回 null。[kind] 是 scope（范围外就不行）或 protected（受保护的目录连提都不许提）。
    const judge = (text, kind) => {
      const expanded = expand(text)
      let candidate = null
      if (expanded.startsWith('/') || expanded.startsWith('~/') || expanded === '~') candidate = plainPath(expanded, '/')
      else if (expanded.startsWith('./') || expanded.startsWith('../') || expanded === '.' || expanded === '..') candidate = plainPath(expanded, current)
      if (candidate === null) return null
      // 以 / 开头的写法：第一段不是这台机器上真实存在的顶级目录，就不是路径（正则、除法、注释……），见 underRealRoot。
      if (expanded.startsWith('/') && !underRealRoot(candidate)) return null
      if (kind === 'protected') return isProtected(realPath(candidate)) ? path.resolve(candidate) : null
      return classify(realPath(candidate)) === 'none' ? path.resolve(candidate) : null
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
      // 当前目录原样往后接，不折叠：`cd l` 之后的 `../x` 要从 l 真正指向的地方往上退，交给 realPath 去解析。
      const cd = /(?:^|[\s;&|])(?:cd|pushd)\s+(?:-[a-zA-Z]+\s+)*([^\s;&|)]+)/.exec(line)
      if (cd) {
        const target = expand(cd[1])
        if (target !== '-') current = plainPath(target, current)
      }
    }
    return null
  }

  return { scope: currentScope, appDir, downloads, rwRoots, roRoots, protectedRoots, secretRoots, toolProcess, classify, isProtected, isSecret, realPath, check, denied, note, offendingPath }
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
  // 硬链接的源按写判（2026-12-13 改，以前按读判）：受保护目录是可读的，按读判就放行了——把 files/run/guard-rules.json、
  // 引擎代码硬链接到工作区，再往工作区里那个名字写，判的都是工作区那条路径，看不出是同一个文件，受保护的内容就被改掉了。
  // 所以只有可写范围里的文件才许被硬链接。pnpm 从 store 往 node_modules 里链，store 在主目录下，不受影响。
  link: [[0, WRITE], [1, WRITE]], symlink: [[1, WRITE]],
  rm: [[0, WRITE]], rmdir: [[0, WRITE]], unlink: [[0, WRITE]], truncate: [[0, WRITE]], chmod: [[0, WRITE]], lchmod: [[0, WRITE]],
  chown: [[0, WRITE]], lchown: [[0, WRITE]], utimes: [[0, READ], [1, WRITE]], lutimes: [[0, READ], [1, WRITE]],
}

function install() {
  const fs = require('node:fs')
  // 没被包装过的 existsSync：下面判断「护栏库在不在」要用它。包装过的那个只认允许范围之内的路径，
  // 库文件在 /data/app 下（只读范围里）时碰巧认得，换个位置就说「不在」了——不能靠碰巧。
  const rawExistsSync = fs.existsSync
  // 日志同步写：这个进程里同步起子进程的时候，异步的写出会被吞掉。
  const log = text => { try { fs.writeSync(2, text) } catch { /* 写不了就算了 */ } }
  const path = require('node:path')
  const childProcess = require('node:child_process')
  const { syncBuiltinESMExports } = require('node:module')
  // 拦截记录：files/logs/file-guard.log，每拦一次追加一行（超过 1 MB 从头写）。范围护栏和命令底线共用这一份。
  // 这里存下的是还没包装过的实现。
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
  // 命令底线的拦截记录（范围护栏的记录带着调用栈，由它自己的 note 写，格式一样）。
  const noteFloor = guardLog
    ? entry => {
        try {
          try {
            if (sizeOfLog(guardLog).size > 1024 * 1024) resetLog(guardLog, '')
          } catch { /* 记录文件还没有：不用截 */ }
          appendLog(guardLog, `${new Date().toISOString()} pid ${process.pid} ${entry}\n`)
        } catch { /* 目录还没建之类：写不了就算了 */ }
      }
    : null

  // 已经装过（Worker 线程会再跑一遍预载）：fs 模块是整个进程共享的，不用再包。
  if (globalThis[Symbol.for('zcode.p26.fileGuard')]) return globalThis[Symbol.for('zcode.p26.fileGuard')].rules

  // ── 命令底线：少数几类灾难性的命令永远不跑（两种范围档位下都装）────────────
  // hardline.cjs 缺了、坏了，也不能让智能体起不来：这个预载是 --require 进每个进程的，这里一抛错整个进程就没了。
  // 所以底线这一半拿不到就只记一行、照常往下装范围护栏（宁可少一道底线，不能没有护栏）。
  let floor = null
  try {
    const loaded = require('./hardline.cjs')
    if (typeof loaded.checkCommand !== 'function' || typeof loaded.refusalText !== 'function') throw new Error('checkCommand / refusalText 不在里面')
    floor = loaded
  } catch (error) {
    log(`file-guard: command floor unavailable (${error && error.message}): 这一类灾难命令在这个进程里没有被拦\n`)
    floor = null
  }

  // ── 范围护栏：「整个存储」那一档不限制范围，这一半不装（命令底线照装）──────────
  const scoped = scope !== 'storage'
  const rules = scoped
    ? createGuard({
        scope,
        appDir,
        toolProcess: host === 'tool',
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
    : { scope, appDir, offendingPath: () => null }
  const constants = fs.constants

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
        try {
          rules.check(args[index], neededFor(needed, args), syscall, cwd())
        } catch (error) {
          // 「回答不存在」如果发生在回调版的函数上（fs.stat(路径, 回调)），要经回调送出去，不能同步抛：
          // 调用方就是按「错误从回调里来」写的（vite 找 tsconfig.json 的 tsconfck 便是一例，同步抛会让它直接崩掉）。
          // 范围护栏真正的拒绝不在此列，照旧同步抛——那是原来的行为，一个字不改。
          const callback = args[args.length - 1]
          if (error && error.answeredMissing === true && typeof callback === 'function') {
            process.nextTick(() => callback(error))
            return undefined
          }
          throw error
        }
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
    if (typeof value === 'string' || Buffer.isBuffer(value)) return plainPath(String(value), cwd())
    return null
  }

  if (scoped) {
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
    if (nativeRealpath) fs.realpath.native = wrapAsync(nativeRealpath, 'realpath', TABLE.realpath)
    // fs.promises.open 拿到的句柄**不用再包**。句柄上的方法（readFile、writeFile、appendFile、stat…）一个都不接收路径，
    // 路径在 open 的时候已经按表检查过了。
    // 这里原来给每个方法都检查「第一个参数」：writeFile / appendFile 的第一个参数是要写的内容，于是内容被当成了路径——
    // 只要文件以 / 开头（JS 文件第一行的 // 注释、CSS 的 /* 注释），就被当成越界的绝对路径拒掉。
    // 2026-12-05 用户在 P26 上做 PDF 时撞到：9 次 Write 失败，报错里的「路径」是文件正文。
  }

  // ── Bash 命令：启动 shell 之前，先过命令底线，再检查命令文本里的路径 ──────────
  const SHELL_NAMES = new Set(['bash', 'sh', 'ash', 'dash', 'zsh', 'ksh', 'mksh'])
  const realSpawn = childProcess.spawn
  const realSpawnSync = childProcess.spawnSync

  function isShell(file) {
    return typeof file === 'string' && (SHELL_NAMES.has(path.basename(file)) || file === guardEnv.SHELL)
  }

  // 已在 bash / sh / dash / zsh 上用无害 printf 探针逐个核实「不消费下一个参数、不改变后续操作数位置」的布尔短选项。
  // -n（noexec）也是布尔选项：只解析不执行；解析出命令文本后照样过 refusalFor，安全无害又避免误拦 bash -n script.sh。
  const SHELL_BOOL_SHORT = new Set(['a', 'e', 'f', 'i', 'l', 'm', 'n', 's', 'u', 'v', 'x'])
  // `+` 短选项（关掉对应开关）：同样逐个在四种 shell 上核实不消费下一个参数；不含 c（+c 语义不纳入，未核清的一律失败关闭）。
  const SHELL_PLUS_BOOL_SHORT = new Set(['a', 'e', 'f', 'i', 'l', 'm', 'n', 'u', 'v', 'x'])
  // -o / +o 只放行这些已核实的安全选项名（在 bash/sh/dash/zsh 上核实：只吃紧跟的一个选项名参数，不吞掉后面的 -c 或命令文本；
  // dash 不认 pipefail 时会以退出码 2 直接失败、不执行任何命令）。未知 -o 名称一律 ambiguous 失败关闭。
  const SHELL_SAFE_O_NAMES = new Set([
    'allexport', 'errexit', 'noglob', 'noexec', 'nounset', 'verbose', 'xtrace', 'noclobber', 'pipefail',
  ])
  // 精确匹配时消费「下一个参数」作值的非 -o 选项（--rcfile / --init-file 只吃一个值参数）。
  const SHELL_VALUE_OPTS = new Set(['--rcfile', '--init-file'])
  // 不消费下一个参数的长选项（不支持它的 shell 会自己报错退出，不会执行后面的命令文本）。
  const SHELL_BOOL_LONG = new Set(['--login', '--norc', '--noprofile', '--posix', '--noediting', '--verbose'])

  /**
   * 解析直接起 shell 时的参数（输入是仅供检查的字符串副本）：
   * 关键事实（已在 bash/sh/dash/zsh 实测）：`-c` 本身也是布尔标志，不在选项扫描阶段吞掉下一个参数——
   * bash -c -l script、bash -c +e script 会继续把 -l / +e 当选项解析，第一个剩余非选项操作数才是命令文本，再往后是 $0/$1。
   *  - command：找到 -c 要执行的命令文本（含 -lc/-ec/-lxc/-cl 合并短选项、-c -l script 这种上游快照写法）；后面的 $0、$1 不再扫描。
   *  - none：没有 -c 命令文本（脚本路径及其自身参数、纯登录/交互 shell 等），照常放行。
   *  - passthrough：仅兜底防御非字符串元素（正常入口已先构造字符串副本，不会走到这里）；调用方放行时仍传原 args 并注入原生护栏。
   *  - ambiguous：带 -c 缺命令参数、未知/`=` 长选项、未核实的短/+ 选项或 -o 名称、单独 + 号等：失败关闭（126，不执行）。
   */
  function parseShellArgs(args) {
    if (!Array.isArray(args)) return { kind: 'passthrough' }
    let sawC = false
    let i = 0
    while (i < args.length) {
      const token = args[i]
      if (typeof token !== 'string') return { kind: 'passthrough' }
      // `--` 与单独的 `-` 都是选项终止符：自己跳过，之后全是操作数（不再当选项扫描）。
      if (token === '--' || token === '-') {
        i += 1
        break
      }
      // 单独的 `+`：bash/sh/dash 当空选项跳过继续看 -c，zsh 当脚本文件名——跨 shell 不一致，失败关闭。
      if (token === '+') return { kind: 'ambiguous' }
      if (token.startsWith('--')) {
        if (token.includes('=')) return { kind: 'ambiguous' } // --rcfile=x 等在 bash 直接报 invalid option，不猜
        if (SHELL_VALUE_OPTS.has(token)) {
          if (i + 1 >= args.length) return { kind: 'ambiguous' }
          if (typeof args[i + 1] !== 'string') return { kind: 'passthrough' }
          i += 2
          continue
        }
        if (SHELL_BOOL_LONG.has(token)) { i += 1; continue }
        return { kind: 'ambiguous' }
      }
      if (token.startsWith('-') || token.startsWith('+')) {
        const sign = token[0]
        const rest = token.slice(1)
        if (rest.startsWith('o')) {
          if (rest.length === 1) {
            // 精确 -o / +o：消费下一个参数作选项名，只放行已核实安全选项名。
            if (i + 1 >= args.length) return { kind: 'ambiguous' }
            if (typeof args[i + 1] !== 'string') return { kind: 'passthrough' }
            if (!SHELL_SAFE_O_NAMES.has(args[i + 1])) return { kind: 'ambiguous' }
            i += 2
            continue
          }
          // 连写 -oname / +oname：只允许已核实安全选项名，名称里的字母绝不再按短选项逐个扫。
          if (!SHELL_SAFE_O_NAMES.has(rest.slice(1))) return { kind: 'ambiguous' }
          i += 1
          continue
        }
        const boolSet = sign === '-' ? SHELL_BOOL_SHORT : SHELL_PLUS_BOOL_SHORT
        let hasC = false
        for (let k = 0; k < rest.length; k++) {
          const ch = rest[k]
          if (sign === '-' && ch === 'c') hasC = true
          else if (!boolSet.has(ch)) return { kind: 'ambiguous' }
        }
        if (hasC) sawC = true
        i += 1
        continue
      }
      break
    }
    if (!sawC) return { kind: 'none' }
    if (i < args.length) return { kind: 'command', command: args[i] }
    return { kind: 'ambiguous' }
  }

  /** 从 shell 的参数里找 -c 要执行的命令文本（找不到或无法安全识别时返回 null）。 */
  function shellCommand(args) {
    const parsed = parseShellArgs(args)
    return parsed.kind === 'command' ? parsed.command : null
  }

  function refusal(offending) {
    return '[文件访问范围] 这条命令没有执行：它要碰允许范围之外的位置 ' + offending +
      '。当前允许的范围是' + (scope === 'downloads' ? '工作区和 Download 文件夹' : '整个存储') +
      '。要访问别的地方，请到「设置 → 权限 → 文件访问范围」里调整。\n'
  }

  function quote(text) {
    return "'" + text.replace(/'/g, "'\\''") + "'"
  }

  /** 只往标准错误里写原因、然后以 126 退出的那条命令（交给 shell 的 -c 去）。 */
  const explainCommand = text => `printf '%s' ${quote(text)} >&2; exit 126`
  /** 把一条命令换成上面那条（stdio、cwd、env、输出编码都用调用方原来给的）。 */
  const explainAndExit = text => ['-c', explainCommand(text)]

  /**
   * 读一份脚本给命令底线看（不超过 256 KB 的文本文件）。经范围护栏：范围外或受保护的文件护栏会拒，
   * 读不到就不按脚本内容判——那条命令随后会被范围护栏按命令文本拒掉，不会跑。
   * 「整个存储」那一档没有范围护栏，这里就是直接读。
   */
  const readScript = file => {
    try {
      const info = fs.statSync(file)
      if (!info.isFile() || info.size > 256 * 1024) return undefined
      return fs.readFileSync(file, 'utf8')
    } catch {
      return undefined
    }
  }

  /**
   * 一段命令文本该不该被拒：该就返回要给模型看的那段说明，不该返回 null。先过命令底线，再查文本里的路径。
   * 所有起子进程的入口（spawn、exec、execFile 和它们的同步版）最后都走到这里，规矩只有一套。
   */
  function refusalFor(command, base) {
    if (floor) {
      try {
        const verdict = floor.checkCommand(command, { cwd: base, env: guardEnv, readFile: readScript })
        if (verdict !== undefined) {
          log(`file-guard: command floor blocked ${verdict.rule}\n`)
          if (noteFloor) noteFloor(`hardline ${verdict.rule}: ${String(verdict.segment).replace(/\s+/g, ' ').slice(0, 300)}`)
          return floor.refusalText(verdict)
        }
      } catch (error) {
        // 底线自己出错不能连带把命令放过去或把进程弄坏：记下来，按没有底线处理，范围护栏照查。
        log(`file-guard: command floor error (${error && error.message})\n`)
      }
    }
    const bad = rules.offendingPath(command, base)
    if (bad) {
      log(`file-guard: refused a shell command touching ${bad}\n`)
      if (rules.note) rules.note('shell', `command touching ${bad}: ${command.replace(/\s+/g, ' ').slice(0, 300)}`)
      return refusal(bad)
    }
    return null
  }

  // 无法安全识别 shell 参数时的失败关闭说明（只经 explainCommand 打印并退出 126，原命令不执行）。
  const UNPARSEABLE_SHELL_REFUSAL = '[文件访问范围] 这条命令没有执行：shell 参数包含无法安全识别的选项或参数组合，' +
    '不能确定实际要执行的命令文本。请改用明确的 bash -c "命令" 形式。\n'

  /** options.shell === true 时 Node 用的默认 shell（POSIX：安卓 /system/bin/sh，其余 /bin/sh）。 */
  function defaultShellPath() {
    if (process.platform === 'win32') return process.env.comspec || 'cmd.exe'
    return process.platform === 'android' ? '/system/bin/sh' : '/bin/sh'
  }

  /**
   * 命令检查用的基准目录（只读，不改真实 options.cwd）：
   *  - 相对 cwd 按当前进程 cwd() 解析成绝对基准（与 Node 在 uv_spawn 里相对 chdir 的基准一致）；
   *  - file: URL 用 fileURLToPath 转成本地路径——按 protocol/href 识别，不靠 instanceof URL（跨 realm 的 URL 实例也认）；
   *  - 非法 cwd（NUL 字符串、非 file: 协议、非字符串/Buffer/URL 类型等）返回 ok:false，由调用方原样交回 real* 抛原生错误。
   */
  function checkCwd(options) {
    const { fileURLToPath } = require('node:url')
    const value = options && options.cwd
    if (value == null) return { ok: true, base: cwd() }
    if (typeof value === 'string') {
      if (value.includes('\u0000')) return { ok: false, base: cwd() }
      return { ok: true, base: path.resolve(cwd(), value) }
    }
    if (ArrayBuffer.isView(value)) {
      const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      if (bytes.includes(0)) return { ok: false, base: cwd() }
      return { ok: true, base: path.resolve(cwd(), bytes.toString()) }
    }
    if (typeof value === 'object' && typeof value.protocol === 'string' && typeof value.href === 'string') {
      if (value.protocol !== 'file:') return { ok: false, base: cwd() }
      try {
        const converted = fileURLToPath(value)
        if (converted.includes('\u0000')) return { ok: false, base: cwd() }
        return { ok: true, base: path.resolve(cwd(), converted) }
      } catch {
        return { ok: false, base: cwd() }
      }
    }
    return { ok: false, base: cwd() }
  }

  /** 被拒时该用哪个真实 shell 跑 explainCommand：自定义 shell 用调用方给的那个，否则按 Node 规则取默认 shell或原 shell file。 */
  function targetShellFor(file, options) {
    if (options && options.shell) return typeof options.shell === 'string' ? options.shell : defaultShellPath()
    return file
  }

  /**
   * 被拒时的三参 [真实目标 shell, ['-c', explainCommand(text)], { ...options, shell:false }]。
   * 显式 shell:false 直接交给捕获的 real 函数：既不二次拼接，也不再进本文件的包装器检查解释文本。
   */
  function refusalCall(file, options, text) {
    return [targetShellFor(file, options), explainAndExit(text), { ...(options || {}), shell: false }]
  }

  /** options.shell 为 true / 非空字符串时，Node normalizeSpawnArguments 实际拼出的命令文本。 */
  function shellConcatCommand(file, stringArgs) {
    return stringArgs.length > 0 ? `${file} ${stringArgs.join(' ')}` : file
  }

  /** 该拒就返回 refusalCall 的三参（给 real 函数前仍过 withNativeGuard）；不该拒返回 null；兜底 passthrough 返回 'passthrough'。 */
  function refusalCallFor(file, stringArgs, options) {
    if (!isShell(file)) return null
    const parsed = parseShellArgs(stringArgs)
    if (parsed.kind === 'passthrough') return 'passthrough'
    if (parsed.kind === 'command') {
      const text = refusalFor(parsed.command, checkCwd(options).base)
      return text === null ? null : refusalCall(file, options, text)
    }
    if (parsed.kind === 'ambiguous') return refusalCall(file, options, UNPARSEABLE_SHELL_REFUSAL)
    return null
  }

  function commandRefusalCall(file, stringArgs, options) {
    const shellOpt = options && options.shell
    if (shellOpt === true || (typeof shellOpt === 'string' && shellOpt !== '')) {
      const text = refusalFor(shellConcatCommand(file, stringArgs), checkCwd(options).base)
      return text === null ? null : refusalCall(file, options, text)
    }
    if (!shellOpt) return refusalCallFor(file, stringArgs, options)
    return null
  }

  /**
   * 仅供检查的字符串副本：把数组每个元素按 Node 原生字符串化规则转成 string（不改原数组、不拿副本去 spawn）。
   * Symbol 或 toString 抛异常 → ok:false（按 invalid 原样交回 Node 原生转换/抛原始错误）；
   * 转换结果含 NUL → hasNul:true（原样交回 Node 原生校验，不在 ambiguous 分支先替换成 126）。
   */
  function stringArgsCopy(args) {
    if (!Array.isArray(args)) return { ok: false, hasNul: false, copy: null }
    const copy = new Array(args.length)
    let hasNul = false
    for (let i = 0; i < args.length; i++) {
      let text
      try {
        const value = args[i]
        text = typeof value === 'string' ? value : String(value)
      } catch {
        return { ok: false, hasNul: false, copy: null }
      }
      if (text.includes('\u0000')) hasNul = true
      copy[i] = text
    }
    return { ok: true, hasNul, copy }
  }

  /** Node normalizeSpawnArguments 对 file 的原生检查：string、无 NUL、非空（违反时 Node 同步抛 ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE）。 */
  function nativeFileInvalid(file) {
    return typeof file !== 'string' || file.length === 0 || file.includes('\u0000')
  }

  /** Node normalizeSpawnArguments 对 options.shell 的原生检查（类型为 boolean/string、字符串无 NUL）。 */
  function nativeShellOptInvalid(options) {
    const s = options && options.shell
    if (s == null) return false
    if (typeof s !== 'boolean' && typeof s !== 'string') return true
    if (typeof s === 'string' && s.includes('\u0000')) return true
    return false
  }

  /** Node normalizeSpawnArguments 对 options.argv0 的原生检查。 */
  function nativeArgv0Invalid(options) {
    const v = options && options.argv0
    if (v == null) return false
    return typeof v !== 'string' || v.includes('\u0000')
  }

  /** options 形状检查（与 validateObject 对齐）：spawn 系 options 不能为 null/数组/原始值；fork 允许 null/undefined。 */
  function spawnOptionsShapeInvalid(options, allowNullOptions) {
    if (options === undefined) return false
    if (options === null) return !allowNullOptions
    return typeof options !== 'object' || Array.isArray(options)
  }

  /**
   * spawn / spawnSync / fork 的位置规范化（与 Node 一致；不改调用方的对象与数组）：
   * norm.args 对数组参数保持**原数组引用**（放行时原样传回）；对「第 2 参就是 options 对象」的情况用新空数组 []，
   * 让 options 归到 norm.options（第 3 位），保证 withNativeGuard 把原生护栏环境注进真正生效的那份 options。
   */
  function spawnLikeArguments(args, options, allowNullOptions) {
    let normArgs
    let normOptions
    if (Array.isArray(args)) { normArgs = args; normOptions = options }
    else if (args == null) { normArgs = []; normOptions = options }
    else if (typeof args === 'object') { normArgs = []; normOptions = args }
    else return { invalid: true }
    if (spawnOptionsShapeInvalid(normOptions, allowNullOptions)) return { invalid: true }
    return { args: normArgs, options: normOptions }
  }

  /**
   * 会不会触发 Node 在真正 spawn 之前的同步原生参数校验错误：命中时原位置原对象交回 real*，
   * 让 Node 按自己的顺序抛 ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE / ERR_INVALID_URL_SCHEME 等原始错误，
   * 绝不用拒绝替换（换 file/args、shell:false）把它们掩盖掉，也不在原生校验前先跑 refusalFor 产生拒绝日志。
   */
  function spawnNativePrecheckFails(file, norm, stringCopy, isFork) {
    if (norm.invalid) return true
    if (nativeFileInvalid(file)) return true
    if (!stringCopy.ok || stringCopy.hasNul) return true
    if (spawnOptionsShapeInvalid(norm.options, isFork)) return true
    if (nativeShellOptInvalid(norm.options)) return true
    if (nativeArgv0Invalid(norm.options)) return true
    if (!checkCwd(norm.options).ok) return true
    return false
  }

  /**
   * exec / execSync 的第二、三个参数（与 Node normalizeExecArgs 一致）：
   * 第 2 参是函数时它是 callback（第 3 参被 Node 忽略）、options 变空对象；否则 options 按 { ...a } 展开（原始值展开成 {}），
   * callback 取第 3 参原值（非函数的原值不在此吞掉，原样传给 Node 抛原生 ERR_INVALID_ARG_TYPE）。
   */
  function execArguments(a, b) {
    if (typeof a === 'function') return { options: {}, callback: a }
    return { options: { ...a }, callback: b }
  }

  /**
   * execFile / execFileSync 的参数位置（对齐 Node normalizeExecFileArgs，不改调用方对象、不 slice 原 args）：
   * 返回 args（原数组引用或新 []）、options、callback；形状不合法返回 invalid:true 交 Node 原校验。
   */
  function execFileArguments(a, b, c) {
    let args
    let options
    let callback
    if (Array.isArray(a)) { args = a; options = b; callback = c }
    else if (a != null && typeof a === 'object') { callback = b; options = a; args = [] }
    else if (typeof a === 'function') { callback = a; options = undefined; args = [] }
    else { args = a == null ? [] : a; options = b; callback = c }
    if (typeof options === 'function') { callback = options; options = undefined }
    if (!Array.isArray(args)) return { invalid: true }
    if (options != null && (typeof options !== 'object' || Array.isArray(options))) return { invalid: true }
    if (callback != null && typeof callback !== 'function') return { invalid: true }
    return { args, options, callback }
  }
  // ── 原生护栏（1.5.8，用户：「护栏是红线……可以再加一层护栏」）────────────────
  // 上面那道检查只看命令文本，而且只对 `bash -c` 生效：子进程里真正碰文件它管不到（变量拼出来的路径、cd 出去再用相对路径、
  // bash 自己做的重定向）。原生护栏（tools/native/guard.c，libzcguard.so）补的就是这一块：预加载进整棵进程树，
  // 在 libc 的门口按真实路径判，规则和这里同一个来源（files/run/guard-rules.json）。
  // 由 App 在环境里打开（ZCODE_NATIVE_GUARD=1，「设置 → 权限」里能关）；「整个存储」那一档不限制范围，就不装。
  // 库不在（老安装包、或者没打进包）照常不装，这里记一行。
  const nativeGuardLib = guardEnv.ZCODE_NATIVE_DIR ? path.join(guardEnv.ZCODE_NATIVE_DIR, 'libzcguard.so') : ''
  const nativeGuard = scoped && guardEnv.ZCODE_NATIVE_GUARD === '1' ? nativeGuardLib : ''
  if (guardEnv.ZCODE_NATIVE_GUARD === '1' && (!nativeGuardLib || !rawExistsSync(nativeGuardLib))) {
    log(`file-guard: the native guard is on, but ${nativeGuardLib || 'ZCODE_NATIVE_DIR'} does not exist: child processes are NOT covered by it\n`)
  }
  const nativeGuardRules = guardEnv.ZCODE_GUARD_RULES || ''
  // zcode_js 的目标环境会先把同一 nativeDir 里固定的 Dumpable 加固库放在原生护栏前。
  // 只认可这两个固定路径且顺序完全相等的组合；调用方附带任何其它 preload 时仍按原规则收成 nativeGuard。
  const nativeJsShard = nativeGuard && guardEnv.ZCODE_NATIVE_DIR ? path.join(guardEnv.ZCODE_NATIVE_DIR, 'libzcjshard.so') : ''
  const managedJsPreload = nativeGuard && nativeJsShard && rawExistsSync(nativeJsShard) ? `${nativeJsShard}:${nativeGuard}` : ''

  /** 起子进程时把原生护栏放进它的环境（复制一份环境，不动调用方给的那个对象）。
   *  模式也带上：「只记录一轮」是 App 在引擎环境里打开的（ZCODE_GUARD_MODE=observe，只在诊断包上认），
   *  这里不带下去，模型的第一个命令就是真拦，那一轮就白跑了。
   *  zcode_js 的固定 shard+guard 组合是例外：保留原顺序，并清掉 observe，不能覆盖 shard 或降低目标护栏。 */
  function withNativeGuard(options) {
    if (!nativeGuard || !rawExistsSync(nativeGuard)) return options
    // 非普通对象 options（如非法的 123 / [] / null）原样保留：不能因展开成 {} 而掩盖 Node 的原生 options 校验。
    if (options != null && (typeof options !== 'object' || Array.isArray(options))) return options
    const environment = (options && options.env) || process.env
    const preserveJsPreload = managedJsPreload && environment.LD_PRELOAD === managedJsPreload
    const mode = !preserveJsPreload && guardEnv.ZCODE_GUARD_MODE === 'observe' ? { ZCODE_GUARD_MODE: 'observe' } : {}
    const preservedEnvironment = { ...environment }
    if (preserveJsPreload) delete preservedEnvironment.ZCODE_GUARD_MODE
    return { ...(options || {}), env: { ...preservedEnvironment, LD_PRELOAD: preserveJsPreload ? managedJsPreload : nativeGuard, ZCODE_GUARD_RULES: nativeGuardRules, ...mode } }
  }
  const guardedOptions = options => withNativeGuard(options != null && typeof options === 'object' ? { ...options } : options)
  const invalidShellOption = options => options && options.shell != null && typeof options.shell !== 'boolean' && typeof options.shell !== 'string'

  childProcess.spawn = function (file, args, options) {
    if (typeof file !== 'string') return realSpawn.call(childProcess, file, args, options)
    const norm = spawnLikeArguments(args, options, false)
    const copy = norm.invalid ? { ok: false, hasNul: false, copy: null } : stringArgsCopy(norm.args)
    if (invalidShellOption(norm.options) || spawnNativePrecheckFails(file, norm, copy, false)) {
      // 原位置、原 args、原 options 交 Node 原生校验（同步抛原始错误，绝不带 126 替换，也不改写非法 options）。
      return realSpawn.call(childProcess, file, args, options)
    }
    const refused = commandRefusalCall(file, copy.copy, norm.options)
    // passthrough 兜底分支也带原生护栏：绝不允许跳过文本检查的同时跳过原生护栏；args 仍传原引用。
    if (refused === 'passthrough') return realSpawn.call(childProcess, file, norm.args, guardedOptions(norm.options))
    if (refused !== null) return realSpawn.call(childProcess, refused[0], refused[1], guardedOptions(refused[2]))
    return realSpawn.call(childProcess, file, norm.args, guardedOptions(norm.options))
  }
  childProcess.spawnSync = function (file, args, options) {
    if (typeof file !== 'string') return realSpawnSync.call(childProcess, file, args, options)
    const norm = spawnLikeArguments(args, options, false)
    const copy = norm.invalid ? { ok: false, hasNul: false, copy: null } : stringArgsCopy(norm.args)
    if (invalidShellOption(norm.options) || spawnNativePrecheckFails(file, norm, copy, false)) {
      return realSpawnSync.call(childProcess, file, args, options)
    }
    const refused = commandRefusalCall(file, copy.copy, norm.options)
    if (refused === 'passthrough') return realSpawnSync.call(childProcess, file, norm.args, guardedOptions(norm.options))
    if (refused !== null) return realSpawnSync.call(childProcess, refused[0], refused[1], guardedOptions(refused[2]))
    return realSpawnSync.call(childProcess, file, norm.args, guardedOptions(norm.options))
  }
  // exec、execFile（和它们的同步版）、fork 在 Node 内部直接用自己的 spawn，不经过导出的 childProcess.spawn：
  // 上面两个包装对它们不生效（2026-12-11 用探针在 Node 24 上证实：包装函数一次都没被调用）。
  // 注意 exec 例外：Node 的 realExec 内部会调 module.exports.execFile，所以 exec 的拒绝直接走 realExecFile + shell:false。
  const realExec = childProcess.exec
  const realExecFile = childProcess.execFile
  const realExecSync = childProcess.execSync
  const realExecFileSync = childProcess.execFileSync
  const realFork = childProcess.fork
  childProcess.exec = function (command, a, b) {
    // command 非字符串或含 NUL：在任何 options 展开、refusalFor 与拒绝替换之前原样交 realExec，按原生顺序同步抛错。
    if (typeof command !== 'string' || command.includes('\u0000')) return realExec.call(childProcess, command, a, b)
    const { options, callback } = execArguments(a, b)
    // normalizeExecArgs 只保留字符串 options.shell（其它转 true），仅字符串 shell 含 NUL 会触发原生校验错误。
    if ((typeof options.shell === 'string' && options.shell.includes('\u0000')) || !checkCwd(options).ok) {
      return realExec.call(childProcess, command, a, b)
    }
    const text = refusalFor(command, checkCwd(options).base)
    if (text === null) return realExec.call(childProcess, command, withNativeGuard(options), callback)
    const target = typeof options.shell === 'string' && options.shell !== '' ? options.shell : defaultShellPath()
    return realExecFile.call(childProcess, target, explainAndExit(text), guardedOptions({ ...options, shell: false }), callback)
  }
  childProcess.execSync = function (command, options) {
    // execSync 非字符串 command / NUL command：必须在拒绝替换前按 Node 原顺序同步抛原生 ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE。
    if (typeof command !== 'string' || command.includes('\u0000')) return realExecSync.call(childProcess, command, options)
    if (options && typeof options.shell === 'string' && options.shell.includes('\u0000')) return realExecSync.call(childProcess, command, options)
    const cwdCheck = checkCwd(options)
    if (!cwdCheck.ok) return realExecSync.call(childProcess, command, options)
    const text = refusalFor(command, cwdCheck.base)
    if (text === null) return realExecSync.call(childProcess, command, withNativeGuard(options))
    // 拒绝也以真实 shell + shell:false 执行，避免调用方 options.shell 拼接/二次检查解释文本；timeout/maxBuffer 等原值仍在 options 里由 Node 原校验。
    const target = options && typeof options.shell === 'string' && options.shell !== '' ? options.shell : defaultShellPath()
    return realExecFileSync.call(childProcess, target, explainAndExit(text), guardedOptions({ ...options, shell: false }))
  }
  childProcess.execFile = function (file, a, b, c) {
    if (typeof file !== 'string') return realExecFile.call(childProcess, file, a, b, c)
    const norm = execFileArguments(a, b, c)
    const copy = norm.invalid ? { ok: false, hasNul: false, copy: null } : stringArgsCopy(norm.args)
    if (norm.invalid || invalidShellOption(norm.options) || nativeFileInvalid(file) || copy.hasNul || !copy.ok ||
        nativeShellOptInvalid(norm.options) || nativeArgv0Invalid(norm.options) || !checkCwd(norm.options).ok) {
      return realExecFile.call(childProcess, file, a, b, c)
    }
    const refused = commandRefusalCall(file, copy.copy, norm.options)
    if (refused === 'passthrough') return realExecFile.call(childProcess, file, norm.args, guardedOptions(norm.options), norm.callback)
    if (refused !== null) return realExecFile.call(childProcess, refused[0], refused[1], guardedOptions(refused[2]), norm.callback)
    return realExecFile.call(childProcess, file, norm.args, guardedOptions(norm.options), norm.callback)
  }
  childProcess.execFileSync = function (file, a, b) {
    if (typeof file !== 'string') return realExecFileSync.call(childProcess, file, a, b)
    // Node execFileSync 只取前三个参数，不把第 4 参当 callback。
    const norm = execFileArguments(a, b, undefined)
    const copy = norm.invalid ? { ok: false, hasNul: false, copy: null } : stringArgsCopy(norm.args)
    if (norm.invalid || invalidShellOption(norm.options) || nativeFileInvalid(file) || copy.hasNul || !copy.ok ||
        nativeShellOptInvalid(norm.options) || nativeArgv0Invalid(norm.options) || !checkCwd(norm.options).ok) {
      return realExecFileSync.call(childProcess, file, a, b)
    }
    const refused = commandRefusalCall(file, copy.copy, norm.options)
    if (refused === 'passthrough') return realExecFileSync.call(childProcess, file, norm.args, guardedOptions(norm.options))
    if (refused !== null) return realExecFileSync.call(childProcess, refused[0], refused[1], guardedOptions(refused[2]))
    return realExecFileSync.call(childProcess, file, norm.args, guardedOptions(norm.options))
  }
  // fork 出来的是 Node，走 realFork 保住 IPC、execArgv、execPath、serialization 与 shell:false；只补原生护栏环境，不强加 NODE_OPTIONS。
  childProcess.fork = function (modulePath, args, options) {
    if (typeof modulePath !== 'string' || modulePath.includes('\u0000')) return realFork.call(childProcess, modulePath, args, options)
    const norm = spawnLikeArguments(args, options, true)
    const copy = norm.invalid ? { ok: false, hasNul: false, copy: null } : stringArgsCopy(norm.args)
    if (norm.invalid || !copy.ok || copy.hasNul || spawnOptionsShapeInvalid(norm.options, true)) {
      return realFork.call(childProcess, modulePath, args, options)
    }
    return realFork.call(childProcess, modulePath, norm.args, guardedOptions(norm.options))
  }
  // util.promisify 优先调用函数上的 Symbol.for('nodejs.util.promisify.custom')。不能照搬 realExec/realExecFile 上的
  // custom（那个闭包捕获的是未包装的 real 函数，会同时绕过文本检查与 withNativeGuard），这里照 Node custom 语义
  // 重新生成，闭包捕获「包装后的」函数；同步抛错不转成 reject（不在 async 函数里，也不 try/catch 包住同步调用）。
  const kPromisifyCustom = Symbol.for('nodejs.util.promisify.custom')
  function customPromisifyFor(wrapped, name) {
    const fn = function (...args) {
      let resolve
      let reject
      const promise = new Promise((res, rej) => { resolve = res; reject = rej })
      promise.child = wrapped(...args, (err, stdout, stderr) => {
        if (err !== null) {
          err.stdout = stdout
          err.stderr = stderr
          reject(err)
        } else {
          resolve({ stdout, stderr })
        }
      })
      return promise
    }
    Object.defineProperty(fn, 'name', { value: name, configurable: true })
    // 与 Node promisify 第一次调用后给 fn 打上的自指标记一致：promisify(promisify(exec)) === promisify(exec)。
    Object.defineProperty(fn, kPromisifyCustom, {
      __proto__: null,
      value: fn,
      enumerable: false,
      writable: false,
      configurable: true,
    })
    return fn
  }
  for (const [real, wrapped, name] of [[realExec, childProcess.exec, 'exec'], [realExecFile, childProcess.execFile, 'execFile']]) {
    for (const key of [...Object.getOwnPropertyNames(real), ...Object.getOwnPropertySymbols(real)]) {
      if (key === 'length' || key === 'name' || key === 'prototype' || key === kPromisifyCustom) continue
      const descriptor = Object.getOwnPropertyDescriptor(real, key)
      try { Object.defineProperty(wrapped, key, descriptor) } catch { /* 只读的搬不过去 */ }
    }
    Object.defineProperty(wrapped, kPromisifyCustom, {
      __proto__: null,
      enumerable: false,
      configurable: true,
      writable: true,
      value: customPromisifyFor(wrapped, name),
    })
  }
  syncBuiltinESMExports()

  // create（判定函数）在装好之后也交出来：护栏已经被 NODE_OPTIONS 预载进进程的那些地方（模型命令、终端里起的 Node）
  // 没法「再借一次」，只能从已经装好的这份上拿。它只是个算规则的纯函数，交出来不增加任何权限。
  // （2026-12-09 小米真机踩到：不交出来的话 go-wasi.mjs 借不到判定函数，go-run / go-test 一次都跑不起来。）
  const installed = { ...rules, protectedNames: APP_PROTECTED_ROOTS, isShell, shellCommand, host, hardline: floor, create: createGuard }
  Object.defineProperty(globalThis, Symbol.for('zcode.p26.fileGuard'), { value: { rules: installed }, configurable: true })
  log(`file-guard: installed (scope ${scope}${scoped ? '' : ', no path limits'}, host ${host}, command floor ${floor ? 'on' : 'OFF'})\n`)
  return installed
}

if (installLater) module.exports = install()
