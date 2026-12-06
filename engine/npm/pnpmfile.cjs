'use strict'
// 原生包闸门。pnpm 解析依赖时每读到一份包的清单都会经过 readPackage；在这里 throw，它就在下载任何文件之前停下。
// 由 launch.mjs 把这个文件的路径写进工作区 pnpm-workspace.yaml 的 pnpmfile 配置，工作区里不用放任何文件。
//
// 这台手机上没有编译器，安装脚本也从来不跑（ignore-scripts），所以原生模块装上也用不了：
//   - 硬依赖里有原生模块、桌面浏览器这类东西 → 直接拒，一句话说清是哪个包、为什么；
//   - 只在可选依赖里出现的（比如别的平台的预编译二进制包）→ 从清单里去掉，上游本来就有退路。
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
  'native-addon': '它依赖原生模块（要为电脑编译的二进制程序），手机上没有编译器和对应的二进制，装不了',
  'needs-desktop-browser': '它要操控电脑上的浏览器，手机上没有'
}

let rootName
try { rootName = JSON.parse(require('node:fs').readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).name } catch {}
const isRoot = pkg => pkg.name === undefined || pkg.name === rootName

/** 这个包自己是不是原生/桌面专用的包：是的话给出原因，不是返回 undefined。 */
function ownReason(pkg) {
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
  if (BUILD_TOOLS.has(dep) || NATIVE.has(dep)) return { code: 'native-addon', detail: `depends on ${dep}` }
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
  if (isRoot(pkg)) {
    for (const dep of Object.keys(pkg.dependencies ?? {})) required.add(dep)
    return pkg
  }
  const native = ownReason(pkg) ?? Object.keys(pkg.dependencies ?? {}).map(dependencyReason).find(Boolean)
  if (native !== undefined && optionalOnly.has(pkg.name) && !required.has(pkg.name)) return skipOptional(pkg)
  const own = ownReason(pkg)
  if (own !== undefined) refuse(pkg, own)
  for (const field of ['optionalDependencies']) {
    const deps = pkg[field]
    if (!deps) continue
    for (const dep of Object.keys(deps)) {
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

module.exports = { hooks: { readPackage }, readPackage, ownReason, dependencyReason, CODE_TEXT }
