'use strict'
// 原生包闸门。pnpm 解析依赖时每读到一份包的清单都会经过 readPackage；在这里 throw，它就在下载任何文件之前停下。
// 由 launch.mjs 把这个文件的路径写进工作区 pnpm-workspace.yaml 的 pnpmfile 配置，工作区里不用放任何文件。
//
// 这台手机上没有编 node 原生模块的那套工具链（有 GCC，但缺 Node 头文件和 NDK），安装脚本也从来不跑（ignore-scripts），所以原生模块一般装上也用不了：
//   - 硬依赖里有原生模块、桌面浏览器这类东西 → 直接拒，一句话说清是哪个包、为什么；
//   - 只在可选依赖里出现的（比如别的平台的预编译二进制包）→ 从清单里去掉，上游本来就有退路。
//   - esbuild、rollup、typescript 这三个有别的办法（App 自带 / 换 wasm 版 / 退回纯 JS 的版本），见下面「自带或替换」那一段。
//   - lightningcss、@tailwindcss/oxide、rolldown 这三个的原生部分在手机上能加载，但只放行逐条核对过的那一版，
//     见 native-rules.json 的 allowedNative 和下面的白名单那一段。
//
// pnpm 给 readPackage 的是下载源上的简要信息（依赖、可选依赖、bin、os/cpu、hasInstallScript；没有 scripts 和 gypfile），
// 所以主要靠依赖名判断：常见的原生模块都依赖 node-addon-api、nan、bindings、node-gyp-build、prebuild-install、
// node-pre-gyp 中的一个。清单里没写、却带了 binding.gyp 或预编译二进制的包，由装完之后的扫描（scan.mjs）提示。
//
// 改编自 DSH-Android（jackwener/DSH-Android，Apache-2.0）的 plugin-extensions/pnpmfile.cjs，见同目录的 DSH-Android-NOTICE.txt。
const path = require('node:path')

const rules = require('./native-rules.json')
const BUILD_TOOLS = new Set(rules.buildTools)
const NATIVE = new Set(rules.nativePackages)
const BROWSER = new Set(rules.desktopBrowser)
const PLATFORM_BINARY = new RegExp(rules.platformBinary)
const SCRIPT_MARKER = new RegExp(`(^|[\\s/;&|(])(${rules.scriptMarkers.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})($|[\\s;&|)])`)

const CODE_TEXT = {
  // 1.6.8 改：以前写「手机上没有编译器」——1.6.0 起手机上有 GCC 了，拦着的不是「没有编译器」，而是没有编 node 原生模块的那套工具链。
  'native-addon': '它依赖原生模块（要为电脑编译的二进制程序），手机上没有编这种模块要的工具链，也没有对应的安卓二进制，装不了',
  'needs-desktop-browser': '它要操控电脑上的浏览器，手机上没有',
  'native-version': '这个原生包的版本不在核对过的名单里（名单钉死的是某一个版本，不默认信任以后的版本）'
}

// ── 核对过、允许安装的原生包白名单（1.6.5）────────────────────────────────────
// libnode.so 已经带上全局符号标志（tools/patch-node-global.py），下面这批安卓 arm64 的原生包在手机上能加载。
// 但「能加载」只对逐个核对过的那一份成立：所以名单按「包名 + 精确版本 + 平台包 + 平台包版本 + 原生文件摘要」记，
// 数据在 native-rules.json 的 allowedNative 里。版本对不上一律拒，不默认信任以后的版本。
// 放行只影响这一条依赖链：别的平台包照旧从可选依赖里删掉，没进名单的原生包照旧拒。
const ALLOWED = rules.allowedNative ?? []
const ALLOWED_BY_NAME = new Map(ALLOWED.map(rule => [rule.name, rule]))
const ALLOWED_PLATFORM_BY_NAME = new Map(ALLOWED.map(rule => [rule.platformPackage, rule]))

/** 这个包名在白名单里要求的版本（白名单包用 version，平台包用 platformVersion）；不在名单里返回 undefined。 */
function allowedVersion(name) {
  const own = ALLOWED_BY_NAME.get(name)
  if (own !== undefined) return own.version
  const platform = ALLOWED_PLATFORM_BY_NAME.get(name)
  if (platform !== undefined) return platform.platformVersion
  return undefined
}

// ── 涂鸦zcode 自带或替换掉的几个包（2026-12-07）──────────────────────────────
// 下面这些包的 JS 部分是纯 JS，装得上；它们的「原生部分」在这台手机上由别的东西顶替。做法是改写依赖的版本写法，依赖名不动。
//
// esbuild：它的安卓版是独立的程序（Go 写的，11 MB），App 不能运行数据目录里的程序，所以由 App 自带——
//   以 libesbuild.so 打进安装包（和自带的 bash 一个办法），环境变量 ESBUILD_BINARY_PATH 指着它（EngineEnv.kt 设）。
//   esbuild 启动时会核对外部程序的版本和自己的版本一致，所以这里把版本钉在自带的那一版，不管谁来依赖它。
//   （Q25 真机实测：转译、打包、经 JS 接口、Vite 的依赖预构建都正常。）
// rollup：原生部分是 .node 动态库。系统其实允许加载 App 数据目录里的动态库，但 1.6.4 之前这个 App 的启动器加载
//   Node 引擎的方式没有把接口开放给外部模块（Q25 真机：cannot locate symbol "napi_get_undefined"），所以当时凡是 .node
//   的包都加载不了；1.6.4 给 libnode.so 加了全局符号标志之后，核对过的那几个能加载（见上面的白名单）。
//   这里仍然换成同一批人发布的 wasm 版 @rollup/wasm-node：接口一样、纯 wasm、不需要原生部分，慢一些但手机上够用。
//   Vite 7 的开发服务器和生产构建都要它（Q25 真机：vite build 也过）。
// typescript：从 7.0 起本体是原生程序（依赖按平台拆的包，没有安卓版，装上之后 tsc 起不来）。6.x 是纯 JS 的最后一版，
//   类型检查和转译都在。依赖写法够得到 7 的，改成 6.0.3；指向 5、6 的不动。
//   （lightningcss、@swc/core 这类 .node 的包原来照旧拒；1.6.5 起 lightningcss、@tailwindcss/oxide、rolldown
//   这三个有核对过的安卓 arm64 版本，见 native-rules.json 的 allowedNative，依赖写法也钉到那一版。）
const BUILTIN_ESBUILD = '0.28.2'
const ROLLUP_WASM = 'npm:@rollup/wasm-node@4.70.0'
const TYPESCRIPT_JS = '6.0.3'
const localSpec = spec => /^(npm|file|link|workspace|portal|catalog):/.test(String(spec))

/**
 * typescript 的依赖写法够不够得到 7 及以上（原生程序的版本）。
 * 算的：没写版本、*、任何 tag（latest、next、beta……）、`^7`、`7.0.2`、`>=5`、`>6`、`<8`、`5 - 7`、`6 || 7`。
 * 不算的：`^6.1`、`~5`、`6.0.3`、`>=5 <7`、`5 - 6`。地址、git 这类写法看不出版本，也不动。
 * （`>=5` 这种「只封底下、不封顶上」的要算：现在 latest 是 7.x，它解析出来的就是 7。）
 */
function wantsNativeTypeScript(spec) {
  const text = String(spec).trim()
  if (text === '') return true
  if (/[:/]/.test(text)) return false   // 地址、git 这类写法看不出版本
  if (!/\d/.test(text)) return true
  // 几种写法用「||」隔开的，每种单独看，有一种够得到 7 就算。
  return text.split('||').some(part => {
    const range = part.trim()
    // 连字符范围「5 - 6」：两头有一个够到 7 就算。
    const hyphen = /^v?(\d+)(?:\.[\w.*+]+)?\s+-\s+v?(\d+)/.exec(range)
    if (hyphen) return Number(hyphen[1]) >= 7 || Number(hyphen[2]) >= 7
    let open = false      // 有没有「>=X」「>X」这种只封底下、不封顶上的条件
    let capped = false    // 有没有把 7 挡在外面的条件
    let reaches = false   // 有没有直接够到 7 的条件
    for (const [, op, major] of range.matchAll(/(\^|~|>=|<=|>|<|=)?\s*v?(\d+)(?:\.[\w.*+-]+)*/g)) {
      const at = Number(major)
      if (op === '>=' || op === '>') open = true
      else if (op === '<') { if (at <= 7) capped = true; else reaches = true }
      else if (op === '<=') { if (at < 7) capped = true; else reaches = true }
      else if (at >= 7) reaches = true
      else capped = true    // ^6、~5、6.0.3、=5：最多到 6
    }
    return reaches || (open && !capped)
  })
}

/** 把上面三个包的依赖写法改成这台手机上能用的。返回改了哪几处（日志用）。 */
function retarget(pkg) {
  const changed = []
  // dependencies、devDependencies、optionalDependencies 都改。devDependencies 尤其不能漏：用户自己 `pnpm add -D typescript`，
  // 写进的是项目的 devDependencies（装 TypeScript 的常规写法就是 -D）；漏了它，装上的是 7.x，tsc 起不来（2026-12-07 实测）。
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = pkg[field]
    if (!deps || typeof deps !== 'object') continue
    const set = (name, value) => {
      if (deps[name] === value) return
      deps[name] = value
      changed.push(`${name}: ${value}`)
    }
    if ('esbuild' in deps && !localSpec(deps.esbuild)) set('esbuild', BUILTIN_ESBUILD)
    if ('rollup' in deps && !localSpec(deps.rollup)) set('rollup', ROLLUP_WASM)
    if ('typescript' in deps && !localSpec(deps.typescript) && wantsNativeTypeScript(deps.typescript)) set('typescript', TYPESCRIPT_JS)
    // 白名单里的包：依赖写法钉死到核对过的那一版（和 esbuild 一个办法）。不钉的话，`^1.33.0` 以后会解析到
    // 没核对过的 1.34，闸门只能拒安装；钉住之后装到的就是清单里记着摘要的那一份。平台包也钉，理由一样。
    for (const rule of ALLOWED) {
      if (rule.name in deps && !localSpec(deps[rule.name])) set(rule.name, rule.version)
      if (rule.platformPackage in deps && !localSpec(deps[rule.platformPackage])) set(rule.platformPackage, rule.platformVersion)
    }
  }
  return changed
}

let rootName
try { rootName = JSON.parse(require('node:fs').readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).name } catch {}
const isRoot = pkg => pkg.name === undefined || pkg.name === rootName

/** 这个包自己是不是原生/桌面专用的包：是的话给出原因，不是返回 undefined。 */
function ownReason(pkg) {
  // 白名单里的包名：版本对得上就放行（它自己的可选依赖还要照常清），对不上就拒——
  // 只信任清单里逐条核对过的那一版，别指望以后的版本也一样能加载。
  const allowed = allowedVersion(pkg.name)
  if (allowed !== undefined) {
    if (pkg.version === allowed) return undefined
    return { code: 'native-version', detail: `version ${pkg.version} is not in the allowed list (${allowed})` }
  }
  if (NATIVE.has(pkg.name)) return { code: 'native-addon', detail: 'known native module' }
  if (BROWSER.has(pkg.name)) return { code: 'needs-desktop-browser', detail: 'drives a desktop browser' }
  if (pkg.gypfile === true) return { code: 'native-addon', detail: 'gypfile' }
  if (pkg.binary && typeof pkg.binary === 'object' && (pkg.binary.module_name || pkg.binary.module_path)) return { code: 'native-addon', detail: 'node-pre-gyp binary' }
  const scripts = pkg.scripts ?? {}
  for (const hook of ['preinstall', 'install', 'postinstall']) {
    const s = scripts[hook]
    if (typeof s === 'string' && SCRIPT_MARKER.test(s)) return { code: 'native-addon', detail: `${hook} script: ${s.slice(0, 80)}` }
  }
  return undefined
}

/** 依赖了 [dep] 的包是不是因此成了原生包：是的话给出原因，不是返回 undefined。 */
function dependencyReason(dep) {
  // 白名单里的包：依赖它本身没问题；装到的那一份是什么版本由 ownReason 按清单核对，
  // 对不上会在读那个包的清单时拒掉（不是在这里一刀切）。
  if (BUILD_TOOLS.has(dep)) return { code: 'native-addon', detail: `depends on ${dep}` }
  if (NATIVE.has(dep) && !ALLOWED_BY_NAME.has(dep)) return { code: 'native-addon', detail: `depends on ${dep}` }
  if (BROWSER.has(dep)) return { code: 'needs-desktop-browser', detail: `depends on ${dep}` }
  return undefined
}

/** 拒绝时抛的错。pnpm 会把它连同自己的堆栈一起打印；launch.mjs 认 ZCODE_NATIVE 这个记号，在后面补上中文说明。 */
function refuse(pkg, reason) {
  throw new Error(`ZCODE_NATIVE ${pkg.name}@${pkg.version} ${reason.code} ${reason.detail}`)
}

/** 只在可选依赖里出现的原生包：把它的 os 改成一个不存在的平台，pnpm 就会跳过它。 */
function skipOptional(pkg) {
  pkg.os = ['zcode-android-unsupported']
  pkg.dependencies = {}
  pkg.optionalDependencies = {}
  return pkg
}

/** 某个包只在可选依赖里被要过、且没有别的包硬依赖它的名字集合（解析顺序：父包先于子包）。 */
const optionalOnly = new Set()
const required = new Set()

function readPackage(pkg) {
  retarget(pkg)
  if (isRoot(pkg)) {
    for (const dep of Object.keys(pkg.dependencies ?? {})) required.add(dep)
    return pkg
  }
  const own = ownReason(pkg)
  // 白名单里的包名、版本却不对：直接拒。不能走下面「只在可选依赖里出现就跳过」那条路——
  // 那等于默认信任了没核对过的版本，而这里的规矩是宁可拒绝。
  if (own !== undefined && own.code === 'native-version') refuse(pkg, own)
  const native = own ?? Object.keys(pkg.dependencies ?? {}).map(dependencyReason).find(Boolean)
  if (native !== undefined && optionalOnly.has(pkg.name) && !required.has(pkg.name)) return skipOptional(pkg)
  if (own !== undefined) refuse(pkg, own)
  for (const field of ['optionalDependencies']) {
    const deps = pkg[field]
    if (!deps) continue
    for (const dep of Object.keys(deps)) {
      // 白名单里的平台包要留下（它就是名单里那份安卓 arm64 的原生文件所在的包）；别的平台包照旧删。
      if (ALLOWED_PLATFORM_BY_NAME.has(dep)) continue
      if (dependencyReason(dep) !== undefined || PLATFORM_BINARY.test(dep)) {
        delete deps[dep]
        if (pkg.dependencies) delete pkg.dependencies[dep]
      }
    }
  }
  const deps = pkg.dependencies ?? {}
  for (const dep of Object.keys(deps)) required.add(dep)
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) if (!required.has(dep)) optionalOnly.add(dep)
  for (const dep of Object.keys(deps)) {
    const reason = dependencyReason(dep)
    if (reason !== undefined) refuse(pkg, reason)
  }
  return pkg
}

module.exports = { hooks: { readPackage }, readPackage, ownReason, dependencyReason, retarget, wantsNativeTypeScript, allowedVersion, ALLOWED_NATIVE: ALLOWED, BUILTIN_ESBUILD, ROLLUP_WASM, TYPESCRIPT_JS, CODE_TEXT }
