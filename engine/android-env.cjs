'use strict'
// 由 App 预载：`node --require <引擎目录>/android-env.cjs <引擎目录>/main.mjs`，
// 以及每个由 node 启动器拉起的子进程（通过 NODE_OPTIONS 里的 --require）。
//
// 安卓 App 进程由 zygote 派生，带 AT_SECURE=1。Node 因此把进程当作特权进程，凡是经过原生
// SafeGetenv() 的环境变量读取都被拒绝（process.env 里仍然看得到）。后果是：
//   - os.tmpdir()（TMPDIR）        -> '/tmp'，安卓上不存在
//   - NODE_COMPILE_CACHE           -> 没有 V8 代码缓存
//   - NODE_EXTRA_CA_CERTS          -> App 导出的系统 CA 证书不被使用
//   - NODE_OPTIONS                 -> 引擎进程里被忽略，所以 App 把这些开关同时放进了 argv
// 这个脚本在 ZCode 加载之前把前三项从 process.env 恢复。做法来自 DSH-Android 的 android-env.cjs。
// 在 Node 本来就尊重环境变量的进程里（子进程、开发机）不产生任何改动。
//
// 时区：安卓没有 TZ / /etc/localtime 供 Node 的 ICU 读取，进程会跑在 UTC（提示词里的时间、
// 跨天计算都会错）。App 把设备时区放在 TZ 里；如果 ICU 解析出来的时区与之不符，重新赋值让 ICU 重置。
//
// 平台标识：ZCode 把 `process.platform-process.arch` 报给官方接口，官方只认桌面版的取值。
// 这里把出站请求里的这个标识换成 Mac 桌面版的（见下面第 6 步）。

const os = require('node:os')
const fs = require('node:fs')
const { isMainThread } = require('node:worker_threads')
const env = process.env
// Worker 会再跑一遍这个预载（它们也需要 tmpdir 修正）；只在主线程打日志。
const note = message => { if (isMainThread) process.stderr.write(`android-env: ${message}\n`) }

// Node 已经尊重环境变量时什么都不做（除非测试里强制打开）。
const wantTmp = env.TMPDIR || ''
const gated = env.ZCODE_ANDROID_ENV_FORCE === '1' ||
  (wantTmp !== '' && os.tmpdir() !== wantTmp.replace(/(.)\/$/, '$1'))

// 1. 进程身份：这个进程里的 Node 是嵌在 App 进程里的，process.execPath 指向 App 自己的可执行文件，
//    不能用来启动 Node 子进程。指向 node 启动器（nativeLibraryDir/libdshnode.so）。
const nodeBin = env.ZCODE_NODE_BIN || ''
if (nodeBin !== '' && process.execPath !== nodeBin) {
  try {
    Object.defineProperty(process, 'execPath', { value: nodeBin, writable: true, configurable: true, enumerable: true })
  } catch (error) {
    note(`cannot override process.execPath: ${error && error.message}`)
  }
}

// 2. 时区
const wantZone = env.TZ || ''
if (wantZone !== '') {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: wantZone }) // 未知时区会抛错
    if (Intl.DateTimeFormat().resolvedOptions().timeZone !== wantZone) {
      env.TZ = wantZone
      note(`time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone} (from TZ)`)
    }
  } catch {
    note(`TZ=${JSON.stringify(wantZone)} is not a known time zone; using ${Intl.DateTimeFormat().resolvedOptions().timeZone}`)
  }
}

if (!gated) {
  // 环境变量不用恢复（Node 本来就认），但原生模块的加载核对和它无关，照样要装。
  installNativeModuleGuard()
  return
}

const restored = []

// 3. TMPDIR
if (wantTmp) {
  const dir = wantTmp.length > 1 && wantTmp.endsWith('/') ? wantTmp.slice(0, -1) : wantTmp
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (error) {
    note(`cannot create TMPDIR ${dir}: ${error && error.message}`)
  }
  os.tmpdir = function tmpdir() { return dir }
  // `import { tmpdir } from 'node:os'` 这类绑定跟随被改写的 CommonJS 导出。
  require('node:module').syncBuiltinESMExports()
  restored.push('TMPDIR')
}

// 4. V8 代码缓存
if (env.NODE_COMPILE_CACHE) {
  try {
    const r = require('node:module').enableCompileCache(env.NODE_COMPILE_CACHE)
    if (r && r.status !== undefined) restored.push('NODE_COMPILE_CACHE')
  } catch (error) {
    note(`compile cache unavailable: ${error && error.message}`)
  }
}

// 5. 系统证书库导出的 CA 证书
if (env.NODE_EXTRA_CA_CERTS) {
  try {
    const tls = require('node:tls')
    const pem = fs.readFileSync(env.NODE_EXTRA_CA_CERTS, 'utf8')
    const extra = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
    if (extra.length > 0) {
      tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...extra])])
      restored.push(`NODE_EXTRA_CA_CERTS(${extra.length})`)
    }
  } catch (error) {
    note(`extra CA certificates not loaded: ${error && error.message}`)
  }
}

// 6. 发给 ZCode 官方接口的平台标识
// ZCode 用 `${process.platform}-${process.arch}` 当平台标识（查询参数 platform、请求头 X-Platform），
// 官方接口只认桌面版的取值：安卓的 `android-arm64` 会被当成参数错误（HTTP 400），内置的服务商配置、
// 插件商店的排序、各项灰度配置就都拿不到了。这个 App 在 ZCode 眼里是一台桌面（握手时也自称 desktop），
// 所以出站请求里的平台标识报成 Mac 桌面版。只动值是安卓平台的这一个参数和同名请求头，别的请求原样通过。
//
// 还有第二个安卓取值：客户端配置服务用 `resolveClientConfigPlatform()` 把 arch 换成发布用的写法
// （arm64 → aarch64、x64 → x86_64，见上游 packages/services/src/runtime-tools/clientPlatform.ts），
// 发出去的是 `android-aarch64`。它同样会被官方接口拒掉，所以一并改写；仍然只认这两个安卓取值，
// 别的平台、别的 arch 原样通过。
const ANDROID_PLATFORM = `${process.platform}-${process.arch}`
const DESKTOP_PLATFORM = 'darwin-arm64'
const ANDROID_RELEASE_ARCH = { arm64: 'aarch64', x64: 'x86_64' }[process.arch] ?? process.arch
const ANDROID_PLATFORMS = new Set([ANDROID_PLATFORM, `${process.platform}-${ANDROID_RELEASE_ARCH}`])
const isAndroidPlatform = value => typeof value === 'string' && ANDROID_PLATFORMS.has(value)

/** 请求头里的 X-Platform 是安卓的值时改掉。能改的（Headers）原地改；不能的原样返回，由调用方决定怎么办。 */
function rewritePlatformHeader(headers) {
  if (!headers || typeof headers !== 'object') return headers
  if (typeof headers.get === 'function' && typeof headers.set === 'function') {
    if (isAndroidPlatform(headers.get('x-platform'))) headers.set('x-platform', DESKTOP_PLATFORM)
    return headers
  }
  if (Array.isArray(headers)) return headers.map(([name, value]) => [name, isAndroidPlatform(value) ? DESKTOP_PLATFORM : value])
  const copy = {}
  for (const name of Object.keys(headers)) copy[name] = name.toLowerCase() === 'x-platform' && isAndroidPlatform(headers[name]) ? DESKTOP_PLATFORM : headers[name]
  return copy
}

/**
 * 给 fetch 的参数里，平台标识是安卓的值时换成桌面版的；没用到平台标识的请求原样返回。
 * 返回 [input, init, 改写前的地址]：只有地址里的 platform 被改写时第三项才是改写前的地址，否则是 null。
 */
function withDesktopPlatform(input, init) {
  const href = typeof input === 'string' ? input : input && typeof input.href === 'string' ? input.href : null
  if (href === null) return [input, init, null]
  let url
  try {
    url = new URL(href)
  } catch {
    return [input, init, null]
  }
  const headers = init && init.headers
  const rewritten = rewritePlatformHeader(headers)
  const nextInit = rewritten === headers ? init : { ...(init || {}), headers: rewritten }
  if (!isAndroidPlatform(url.searchParams.get('platform'))) {
    // 只改了请求头：地址一个字都不动，不重新序列化（免得把调用方手里的地址写法改掉）。
    return [input, nextInit, null]
  }
  url.searchParams.set('platform', DESKTOP_PLATFORM)
  return [url.toString(), nextInit, href]
}

/** 把改写前的地址报回给调用方（Response 的 url 本来是实际请求的地址）。 */
function reportOriginalUrl(request, href) {
  return request.then(response => {
    try {
      Object.defineProperty(response, 'url', { value: href, enumerable: true, configurable: true })
    } catch {
      // 改不了就让调用方看到实际请求的地址。
    }
    return response
  })
}

const realFetch = globalThis.fetch
if (ANDROID_PLATFORM.startsWith('android-') && typeof realFetch === 'function') {
  globalThis.fetch = new Proxy(realFetch, {
    apply(target, thisArg, args) {
      const [input, init, originalHref] = withDesktopPlatform(args[0], args[1])
      const request = Reflect.apply(target, thisArg, [input, init])
      // ZCode 的客户端配置服务拿到响应后会比较「实际响应的地址」和自己手里的请求地址，不一样就当作
      // 「设置里的接口地址在请求途中变了」而报错（clientConfigService 的 "request context changed"）。
      // 这里只改了 platform 的值，主机和路径都没变，所以把 url 报回改写前的地址，让它照常收下这份响应。
      return originalHref === null ? request : reportOriginalUrl(request, originalHref)
    },
  })
  if (isMainThread) note(`platform in outgoing requests to ZCode is reported as ${DESKTOP_PLATFORM}`)
}

if (isMainThread) note(`Node ignores the environment (AT_SECURE); restored ${restored.join(', ') || 'nothing'}`)

// 7. 文件访问护栏 + 命令底线（file-guard.cjs）：装进每个智能体进程（模型命令起的 Node 子进程会继承）。
// 「设置 → 权限 → 文件访问范围」不是「整个存储」时，它按真实路径做白名单：ZCode 自己对工作区之外的文件没有硬限制，
// 这台手机的内核也没有可用的隔离手段，能做硬墙的只有智能体进程里的 Node 文件接口。
// 2026-12-07 起两种范围档位下都装：「整个存储」那一档没有范围护栏，但命令底线（少数几类灾难性的命令永远不跑）照样装，
// 由 file-guard.cjs 自己按档位决定装哪一半。
// 服务端进程（这个进程）不受限制。Node 在这个进程里忽略 NODE_OPTIONS（见上），所以改它只影响之后起的子进程，正好是我们要的；子进程尊重它。
{
  const fileScope = env.ZCODE_P26_FILE_SCOPE || 'downloads'
  const guard = require('node:path').join(env.ZCODE_ENGINE_DIR || __dirname, 'file-guard.cjs')
  if (fs.existsSync(guard)) {
    env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --require=${JSON.stringify(guard)}`.trim()
    note(`file access guard will be installed in every agent process (scope ${fileScope}; the command floor is always on)`)
  } else {
    note('file-guard.cjs is missing: agent processes are NOT restricted to the workspace, and the command floor is OFF')
  }
}

// 8. 原生模块（.node）的加载核对（1.6.5）。定义在文件末尾的 installNativeModuleGuard()，两条路径都会调用它。
// 1.6.4 给 libnode.so 加上了全局符号标志，npm 里带原生代码的包在底层就能加载了；从这一版起，npm 的闸门按
// 「包名 + 精确版本 + 原生文件的 sha256」放行了一小批（lightningcss、@tailwindcss/oxide、rolldown，见
// engine/npm/native-rules.json）。装完核对过一次还不够：node_modules 是可写的，装完之后有人换掉那个 .node，
// 装完的那次核对就管不到了。所以在这里把 process.dlopen 包一层，加载的那一刻再核一次。
//
// 放行两种：引擎目录里的原生库（随安装包发、只读，node-pty 的 pty.node 就在那儿），和名单里摘要对得上的那一份。
// 别的原生模块一律拒绝并说清原因——包括模型自己编译出来的 .node，它不是随包发的，也不是名单里核对过的那一份。
// 这一层在三个地方都生效：服务端进程（argv 里就带了这个预载）、智能体进程、模型命令起的 Node 子进程（NODE_OPTIONS 继承）。
function installNativeModuleGuard() {
    const path = require('node:path')
    const engine = path.resolve(env.ZCODE_ENGINE_DIR || __dirname)
    const symbol = Symbol.for('zcode.p26.dlopenGuard')
    // Worker 线程会再跑一遍这个预载：已经装过就不重复包（process 对象是同一个）。
    if (!globalThis[symbol]) {
      let check = null
      try {
        const scan = require(path.join(engine, 'npm', 'scan.mjs'))
        if (typeof scan.allowedNativeFileProblem === 'function') check = scan.allowedNativeFileProblem
      } catch (error) {
        note(`native module check unavailable: ${error && error.message}`)
      }
      if (check) {
        const real = process.dlopen
        const inside = (root, file) => {
          const real2 = value => { try { return fs.realpathSync(value) } catch { return value } }
          const target = real2(file)
          for (const base of new Set([root, real2(root)])) {
            if (target === base || target.startsWith(base + '/')) return true
          }
          return false
        }
        // 同一个文件反复 require（node_modules 里同一个包里被多个模块引用）只算一次哈希：按「路径 + 大小 + 修改时间」记。
        const seen = new Map()
        const problemFor = file => {
          if (inside(engine, file)) return null
          let info
          try { info = fs.statSync(file) } catch { return '文件不在（没有装上？）' }
          const key = `${file}\0${info.size}\0${info.mtimeMs}`
          if (seen.has(key)) return seen.get(key)
          const problem = check(file)
          seen.set(key, problem)
          return problem
        }
        process.dlopen = function dlopenWithCheck(module, filename, flags) {
          const file = String(filename)
          const problem = problemFor(file)
          if (problem !== null) {
            note(`refused to load a native module: ${file} (${problem})`)
            throw new Error(`[文件访问范围] 这个原生模块不能加载：${file}（${problem}）`)
          }
          return real.call(this, module, filename, flags)
        }
        globalThis[symbol] = true
        if (isMainThread) note('native modules (.node) are checked against the allowlist when loaded')
      }
    }
}
installNativeModuleGuard()
