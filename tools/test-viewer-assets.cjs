#!/usr/bin/env node
// 检查内置文档查看页（android/app/src/main/assets/viewer/）能不能离线用：
//   1. 目录里的文件齐全，体积没有失控（8MB 以内）
//   2. index.html 引用的本地文件都存在，没有 <script src="http…"> 这类外部加载
//   3. 手写页面里没有任何外部地址；第三方包里只检查「真的会去加载」的位置（XML 命名空间字符串不算）
//   4. window.__zcodeViewerReady / __zcodeViewerPages / __zcodeViewerError 都有设置，失败路径也有兜底
//   5. pdf.js 的 worker、cmaps、standard_fonts、wasm 路径都指向存在的文件，参数名没写错
//   6. 来源和许可证文件把每个第三方件的版本、许可证、sha256 都写上了
//   7. node tools/fetch-viewer-assets.mjs --check 能过（重新生成后逐字节一致）
//
//   node tools/test-viewer-assets.cjs
//
// 只需要开发机上的 Node 24（先 source tools/env.sh），不碰手机、不跑 Gradle。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const viewer = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'viewer')
const authored = ['index.html', 'viewer.css', 'viewer.js', 'pdf-view.js', 'docx-view.js', 'xlsx-view.js', 'pptx-view.js']
const read = (name) => fs.readFileSync(path.join(viewer, name), 'utf8')

/** 递归列出目录里的文件（相对 base，用 / 分隔）。 */
function walk(base, dir = base) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(base, full))
    else out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out.sort()
}

/** 把 HTML 里的 src/href 和 CSS/JS 里的本地引用找出来，相对 viewer 目录解析。 */
function localReferences() {
  const refs = new Set()
  const html = read('index.html')
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) refs.add(match[1])
  for (const name of authored.filter((file) => file.endsWith('.js'))) {
    const source = read(name)
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.\/[^"']+)["']/g)) refs.add(match[1])
  }
  return [...refs]
}

/** 一个引用是不是外部地址（协议开头或 // 开头）。 */
function isExternal(reference) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference)
}

/**
 * 在「会真正发起请求」的位置找外部地址。
 * - HTML：src/href 属性、内联 style 的 url()
 * - CSS：@import、url()
 * - JS：fetch / import / Worker / importScripts / XMLHttpRequest.open 后面的字符串
 * 第三方库里的 http://schemas.openxmlformats.org 这种只是字符串常量，不在这里报错。
 */
function externalLoads(name, source) {
  const found = []
  if (name.endsWith('.html')) {
    for (const match of source.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
      if (isExternal(match[1])) found.push(match[1])
    }
    for (const match of source.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
      if (isExternal(match[1])) found.push(match[1])
    }
  } else if (name.endsWith('.css')) {
    for (const match of source.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s]+)/g)) {
      if (isExternal(match[1])) found.push(match[1])
    }
    for (const match of source.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
      if (isExternal(match[1])) found.push(match[1])
    }
  } else {
    const patterns = [
      /\bfetch\s*\(\s*["'`]([^"'`]+)["'`]/g,
      /\bimport\s*\(\s*["'`]([^"'`]+)["'`]/g,
      /\bnew\s+Worker\s*\(\s*["'`]([^"'`]+)["'`]/g,
      /\bimportScripts\s*\(\s*["'`]([^"'`]+)["'`]/g,
      /\.open\s*\(\s*["'`][A-Z]+["'`]\s*,\s*["'`]([^"'`]+)["'`]/g,
    ]
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        if (isExternal(match[1])) found.push(match[1])
      }
    }
  }
  return found
}

try {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 24, `需要 Node 24（当前 ${process.versions.node}，先 source tools/env.sh）`)
  let passed = 0

  // 1. 文件齐全、体积在 8MB 以内。
  const required = [
    ...authored,
    'SOURCES.txt',
    'LICENSES.txt',
    'vendor/docx-preview.js',
    'vendor/xlsx.js',
    'vendor/pptx-renderer.js',
    'pdfjs/build/pdf.min.js',
    'pdfjs/build/pdf.worker.min.js',
    'pdfjs/wasm/openjpeg.wasm',
    'pdfjs/wasm/qcms_bg.wasm',
  ]
  for (const name of required) {
    const file = path.join(viewer, name)
    assert.ok(fs.existsSync(file), `缺少 ${name}（先跑 node tools/fetch-viewer-assets.mjs）`)
    assert.ok(fs.statSync(file).size > 0, `${name} 是空文件`)
  }
  const bcmaps = fs.readdirSync(path.join(viewer, 'pdfjs', 'cmaps')).filter((name) => name.endsWith('.bcmap'))
  const fonts = fs.readdirSync(path.join(viewer, 'pdfjs', 'standard_fonts')).filter((name) => /\.(?:pfb|ttf)$/.test(name))
  assert.ok(bcmaps.length >= 100, `pdfjs/cmaps 只有 ${bcmaps.length} 个 .bcmap，中文 CMap 不全`)
  assert.ok(fonts.length >= 10, `pdfjs/standard_fonts 只有 ${fonts.length} 个字体，pdf.js 的标准字体不全`)
  const allFiles = walk(viewer)
  assert.ok(!allFiles.some((name) => name.endsWith('.mjs')), 'viewer 里还有 .mjs 文件：WebViewAssetLoader 可能猜成 octet-stream，模块加载会失败')
  const totalBytes = allFiles.reduce((sum, name) => sum + fs.statSync(path.join(viewer, name)).size, 0)
  assert.ok(totalBytes <= 8 * 1024 * 1024, `viewer 目录 ${(totalBytes / 1024 / 1024).toFixed(2)} MB，超过 8MB`)
  passed += 1

  // 2. index.html 和页面里的本地引用都真实存在，并且没有外部加载。
  const references = localReferences()
  assert.ok(references.length > 0, 'index.html 里没有找到任何本地引用')
  for (const reference of references) {
    if (isExternal(reference)) continue
    const clean = reference.split(/[?#]/)[0]
    const resolved = path.resolve(viewer, clean)
    assert.ok(resolved.startsWith(viewer + path.sep), `引用跑出了 viewer 目录：${reference}`)
    assert.ok(fs.existsSync(resolved), `index.html / 页面脚本引用的 ${reference} 不存在`)
  }
  passed += 1

  // 3. 手写页面完全没有外部地址；第三方包只检查会加载的位置（命名空间字符串放行）。
  for (const name of authored) {
    const source = read(name)
    const urls = [...source.matchAll(/\bhttps?:\/\/[^\s"'`<>)]+/g)].map((match) => match[0])
    assert.equal(urls.length, 0, `${name} 里出现了外部地址：${urls.join('、')}`)
    const loads = externalLoads(name, source)
    assert.equal(loads.length, 0, `${name} 里会加载外部地址：${loads.join('、')}`)
  }
  const thirdParty = [
    ...walk(path.join(viewer, 'vendor')).map((name) => `vendor/${name}`),
    ...walk(path.join(viewer, 'pdfjs')).map((name) => `pdfjs/${name}`),
  ]
  for (const name of thirdParty) {
    if (!/\.(?:js|mjs)$/.test(name)) continue
    const source = fs.readFileSync(path.join(viewer, name), 'utf8')
    const loads = externalLoads(name, source)
    assert.equal(loads.length, 0, `${name} 里会加载外部地址：${loads.slice(0, 3).join('、')}`)
    assert.ok(!/sourceMappingURL\s*=\s*https?:/i.test(source), `${name} 里写着外部 source map 地址`)
  }
  passed += 1

  // 4. 三个全局变量：成功、失败、页数、超时兜底都要有设置的地方。
  const index = read('index.html')
  const viewerJs = read('viewer.js')
  assert.match(index, /window\.__zcodeViewerReady\s*=\s*false/, 'index.html 没有先把 __zcodeViewerReady 置为 false')
  assert.match(index, /window\.__zcodeViewerPages\s*=\s*0/, 'index.html 没有先把 __zcodeViewerPages 置为 0')
  assert.match(index, /window\.__zcodeViewerError\s*=\s*""/, 'index.html 没有先把 __zcodeViewerError 清空')
  assert.match(viewerJs, /window\.__zcodeViewerReady\s*=\s*true/, 'viewer.js 没有在渲染完成后把 __zcodeViewerReady 置为 true')
  assert.match(viewerJs, /window\.__zcodeViewerPages\s*=/, 'viewer.js 没有设置 __zcodeViewerPages')
  assert.match(index, /window\.__zcodeViewerError\s*=\s*String\(/, 'index.html 的失败出口没有设置 __zcodeViewerError')
  assert.match(index, /加载超时/, 'index.html 没有超时兜底，失败时可能一直转圈')
  assert.match(viewerJs, /catch\s*\(/, 'viewer.js 没有失败处理')
  assert.match(viewerJs, /__zcodeShowError/, 'viewer.js 没有调用统一的失败出口')
  assert.ok(
    !/html\.shot[^{]*\.error[^{]*\{[^}]*display\s*:\s*none/.test(read('viewer.css')),
    '截图模式把错误提示藏起来了（失败时也必须显示中文原因）',
  )
  passed += 1

  // 4b. 高度怎么定（2026-12-09，小米真机上踩到的）：有的系统 WebView 把「相对窗口」的高度解析成 0，而窗口自己的 innerHeight 是对的，
  //     那样滚动区是 0 高、文档什么都看不见（终端页就是这么坏的，见 tools/test-terminal-page.cjs）。
  //     所以滚动区、工具条、各种提示都铺在 body 上（绝对定位），由页面脚本把量到的窗口大小写成像素值；不靠固定定位，也不用 vh。
  const css = read('viewer.css')
  assert.match(index, /document\.body\.style\.height = height \+ "px"/, 'index.html 没有把量到的窗口高度写成像素值')
  assert.match(index, /window\.addEventListener\("resize", fit\)/, 'index.html 在窗口大小变了之后没有重新写高度')
  assert.match(css, /(^|\n)body \{\s*position: relative;/, 'body 要自己成为一个定位基准（否则铺在它上面的东西还是按窗口算）')
  for (const selector of ['.stage', '.toolbar', '.error', '.notice', '.loading']) {
    const rule = css.slice(css.indexOf(`${selector} {`))
    assert.match(rule, new RegExp(`^${selector.replace('.', '\\.')} \\{[\\s\\S]*?position: absolute;`), `${selector} 应当铺在 body 上（绝对定位）`)
  }
  assert.ok(!/\d+vh\b/.test(css), `viewer.css 里还有按视口单位定的大小（${(css.match(/[\w-]+:\s*[^;]*\d+vh[^;]*/g) ?? []).join('、')}）`)
  passed += 1

  // 4c. 截图模式可以画任意一页（1.6.0）：以前四个渲染器都写死第 1 页，模型看不到扫描件后面的页。
  //     每个渲染器都得按 page 参数（夹在 1..总页数之间）来画；Word 靠一个标记加样式只放行那一页。
  const pdfViewSource = read('pdf-view.js')
  assert.match(pdfViewSource, /makeHolder\(target\)/, 'pdf-view.js 的截图分支没有按指定的页建画布')
  assert.doesNotMatch(pdfViewSource, /makeHolder\(1\)/, 'pdf-view.js 的截图分支还写死第 1 页')
  assert.match(read('docx-view.js'), /classList\.add\("zcode-shot-page"\)/, 'docx-view.js 没有给要画的那一页加标记')
  assert.match(css, /section\.docx\.zcode-shot-page\s*\{\s*display:\s*block !important;/, 'viewer.css 没有放行带标记的那一页')
  assert.match(css, /html\.shot \.docx-host \.docx-wrapper > section\.docx \{\s*display:\s*none !important;/, 'viewer.css 没有藏起 Word 的其它页')
  assert.match(read('pptx-view.js'), /if \(wanted > 1\) await show\(wanted\)/, 'pptx-view.js 的截图分支没有翻到指定的幻灯片')
  assert.match(read('xlsx-view.js'), /let current = target;/, 'xlsx-view.js 的截图分支没有画指定的工作表')
  passed += 1

  // 4d. 纸张模式（mode=paper，1.6.1 的 document_pdf 用）：index.html 认这个模式；viewer.js 在 ready 之前
  //     按 data-zcode-content 写内容矩形、按 sx/sy 滚动；四个渲染器都要支持（标出内容元素、Excel 用自然列宽）。
  assert.match(index, /mode === "paper"/, 'index.html 没有识别 mode=paper')
  assert.match(index, /classList\.add\("paper"\)/, 'index.html 没有给纸张模式加类')
  assert.match(index, /window\.__zcodeViewerContent\s*=\s*null/, 'index.html 没有先建好 __zcodeViewerContent')
  assert.match(viewerJs, /window\.__zcodeViewerContent\s*=\s*content/, 'viewer.js 纸张模式没有写内容矩形')
  assert.match(viewerJs, /data-zcode-content/, 'viewer.js 没有按标记算内容矩形')
  assert.match(viewerJs, /stage\.scrollTo\(\{ left:/, 'viewer.js 纸张模式没有按 sx/sy 滚动')
  assert.match(viewerJs, /if \(paper\) applyPaperState\(sx, sy\);/, 'viewer.js 没有在 ready 之前应用纸张状态')
  for (const name of ['pdf-view.js', 'docx-view.js', 'pptx-view.js', 'xlsx-view.js']) {
    assert.match(read(name), /data-zcode-content/, `${name} 纸张模式没有标出内容元素`)
    assert.match(read(name), /shot \|\| paper|\bpaper\b/, `${name} 没有纸张模式`)
  }
  // Excel：paper 用自然列宽（不按 16 字符封顶、不按百分比压进一屏），表头不吸顶。
  assert.match(read('xlsx-view.js'), /shot && !paper \? Math\.min\(characterWidth, 16\)/, 'xlsx-view.js 纸张模式还在压缩列宽')
  assert.match(read('xlsx-view.js'), /table\.style\.width = `\$\{totalWidth\}px`/, 'xlsx-view.js 纸张模式没有按自然宽度定表格宽度')
  assert.match(css, /html\.paper table\.sheet tr:first-child td \{\s*position:\s*static;/, 'viewer.css 纸张模式没有取消吸顶表头')
  assert.match(css, /html\.paper \.sheet-scroll \{\s*width:\s*auto;\s*overflow:\s*visible;/, 'viewer.css 纸张模式的 Excel 没有交给外层滚动')
  passed += 1

  // 5. pdf.js 的 worker、cmaps、字体、wasm 路径都写对了，文件也在。
  const pdfView = read('pdf-view.js')
  assert.match(pdfView, /GlobalWorkerOptions\.workerSrc\s*=/, 'pdf-view.js 没有设置 pdf.js 的 workerSrc')
  assert.match(pdfView, /cMapUrl\s*:/, 'pdf-view.js 没有配置 cMapUrl')
  assert.match(pdfView, /standardFontDataUrl\s*:/, 'pdf-view.js 没有配置 standardFontDataUrl')
  assert.match(pdfView, /wasmUrl\s*:/, 'pdf-view.js 没有配置 wasmUrl')
  const pdfRefs = [
    ['./pdfjs/build/pdf.worker.min.js', 'pdfjs/build/pdf.worker.min.js'],
    ['./pdfjs/cmaps/', 'pdfjs/cmaps'],
    ['./pdfjs/standard_fonts/', 'pdfjs/standard_fonts'],
    ['./pdfjs/wasm/', 'pdfjs/wasm'],
    ['./pdfjs/build/pdf.min.js', 'pdfjs/build/pdf.min.js'],
  ]
  for (const [written, actual] of pdfRefs) {
    assert.ok(pdfView.includes(written), `pdf-view.js 里的路径 ${written} 变了，检查是不是指错了`)
    assert.ok(fs.existsSync(path.join(viewer, actual)), `pdf-view.js 指向的 ${actual} 不存在`)
  }
  passed += 1

  // 6. 来源和许可证：每个第三方件的版本、许可证、sha256 都要有记录。
  const sources = read('SOURCES.txt')
  const licenses = read('LICENSES.txt')
  const sourceFacts = [
    'pdfjs-dist 5.4.296',
    'docx-preview 0.4.0',
    'jszip 3.10.1',
    '@aiden0z/pptx-renderer 1.2.4',
    'echarts 6.1.0',
    'xlsx 0.18.5',
    'Apache-2.0',
    'MIT',
    'sha256',
  ]
  for (const fact of sourceFacts) assert.ok(sources.includes(fact), `SOURCES.txt 里缺少 ${fact}`)
  assert.ok(/[0-9a-f]{64}/.test(sources), 'SOURCES.txt 里没有 sha256 值')
  assert.ok(licenses.includes('Apache License'), 'LICENSES.txt 里没有 Apache 2.0 全文')
  assert.ok(licenses.includes('Permission is hereby granted'), 'LICENSES.txt 里没有 MIT 全文')
  passed += 1

  // 7. 新写的文件里不能出现开发机的绝对路径、密钥、设备序列号。
  for (const file of [
    path.join(root, 'tools', 'fetch-viewer-assets.mjs'),
    path.join(root, 'tools', 'build-office-bundles.mjs'),
    path.join(root, 'tools', 'test-viewer-assets.cjs'),
    path.join(root, 'tools', 'test-office-bundles.cjs'),
    ...authored.map((name) => path.join(viewer, name)),
    path.join(viewer, 'SOURCES.txt'),
  ]) {
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(!/\/(?:Users|home|private|var\/folders)\//.test(text), `${path.basename(file)} 里出现了本机绝对路径`)
    assert.ok(!/ZCODE_SERIAL_[A-Z0-9_]*\s*=\s*["'][^"']+["']/.test(text), `${path.basename(file)} 里写死了设备序列号`)
  }
  passed += 1

  // 8. 重新生成一遍，和仓库里的逐字节比对。
  const check = spawnSync(process.execPath, [path.join(root, 'tools', 'fetch-viewer-assets.mjs'), '--check'], { cwd: root, stdio: 'inherit' })
  assert.equal(check.status, 0, 'tools/fetch-viewer-assets.mjs --check 没有通过')
  passed += 1

  console.log(`ok：${passed} 组检查全部通过（文件齐全、8MB 以内、无外部加载、三个全局变量有设置、pdf.js 路径存在、来源和许可证齐全、--check 逐字节一致）`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
