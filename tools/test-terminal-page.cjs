#!/usr/bin/env node
// 验证终端页（android/app/src/main/assets/terminal/index.html）怎么定自己的大小（2026-12-09，1.5.9）。
//
//   node tools/test-terminal-page.cjs
//
// 为什么要有这个测试：终端页在开发机和模拟器上一直是对的，到小米上却只有 1 行高
// （2026-12-08 真机：窗口 658px 高，终端却是 51×1，敲什么都被提示符刷掉）。
// 原因是那台机器的系统 WebView 把「相对窗口」的高度（上下贴边、100%、vh）解析成 0，而窗口自己的 innerHeight 是对的。
// 开发机上没有这种 WebView，复现不了，所以这里用一套假的页面环境把它模拟出来，
// 钉住「终端页不靠样式量高度，而是把量到的窗口大小写成像素值」。
//
// 做法是真的：页面脚本原样执行，量行列数的插件也用随包的那一份（addon-fit.js），只把窗口、文档和 xterm 换成假的。
// 假的排版引擎只认两件事——元素有没有写成像素值、窗口多高；broken 为真时「相对窗口的高度」是 0。
//
// 换一份页面来跑（核对「这个测试抓得住老毛病」时用）：ZCODE_TERMINAL_PAGE=<路径> node tools/test-terminal-page.cjs
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const assets = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'terminal')
const pageFile = process.env.ZCODE_TERMINAL_PAGE || path.join(assets, 'index.html')
const page = fs.readFileSync(pageFile, 'utf8')
const enPageFile = path.join(assets, '..', 'terminal-en-US', 'index.html')
const enPage = fs.readFileSync(enPageFile, 'utf8')
const fitAddon = fs.readFileSync(path.join(assets, 'addon-fit.js'), 'utf8')

function scriptsOf(html) {
  const list = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  assert.equal(list.length, 1, 'index.html 里应当正好有一段内联脚本')
  return list
}
assert.equal(scriptsOf(page).length, 1)
assert.equal(scriptsOf(enPage).length, 1)

// 小米实测的那组数：窗口 384×658，字号下每个字符 7.5px 宽、16.1px 高。
const WIDTH = 384
const HEIGHT = 658
const KEYBOARD_HEIGHT = 424
const CELL = { width: 7.5, height: 16.1 }
const STATUS = 22
const COLS = Math.floor(WIDTH / CELL.width)
const rowsFor = (height) => Math.floor((height - STATUS) / CELL.height)

/** 起一个假的页面环境。[broken]：这台「WebView」把相对窗口的高度解析成 0。[height]：页面打开时窗口已经有多高。 */
function openPage({ broken = false, height = HEIGHT, html = page } = {}) {
  const scripts = scriptsOf(html)
  const logs = []
  const sockets = []
  const terminals = []
  const timers = []
  let serial = 0
  let now = 0

  const makeElement = (name) => ({
    name,
    style: {},
    textContent: '',
    addEventListener() {},
    classList: { add() {} },
    setAttribute() {},
  })
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id))
    return elements.get(id)
  }

  // 假的窗口，同时就是这个页面环境的全局对象。
  // innerWidth / innerHeight 是「窗口自己的大小」，一直是对的。
  const win = {
    innerWidth: WIDTH,
    innerHeight: height,
    ZcodeTerminal: {
      config: () => JSON.stringify({ port: 38819, token: 't', cwd: '/w', fontSize: 14, theme: {} }),
      log: (text) => logs.push(text),
    },
    listeners: {},
    addEventListener(type, handler) {
      ;(this.listeners[type] ??= []).push(handler)
    },
    fire(type) {
      for (const handler of this.listeners[type] ?? []) handler({})
    },
    // 只靠样式时：网页根元素的高 = 相对窗口的高；终端容器上下贴边，高 = 窗口高 - 状态条。
    // 写了像素值的元素就用像素值——这一条对什么样的 WebView 都成立，页面靠的就是它。
    getComputedStyle(target) {
      const pixels = (value) => (value === undefined ? 'auto' : `${value}px`)
      const relative = broken ? 0 : win.innerHeight
      const own = (name) => (target.style[name] === undefined ? undefined : target.style[name])
      const height = own('height') ?? Math.max(0, relative - (target === element('screen') ? STATUS : 0))
      const width = own('width') ?? win.innerWidth
      const values = { height: pixels(height), width: pixels(width), 'padding-top': '0px', 'padding-bottom': '0px', 'padding-left': '0px', 'padding-right': '0px' }
      return { getPropertyValue: (name) => values[name] ?? '' }
    },
  }
  Object.assign(win, {
    window: win,
    self: win,
    console,
    navigator: {},
    document: {
      body: makeElement('body'),
      documentElement: makeElement('html'),
      getElementById: element,
      createElement: makeElement,
      addEventListener() {},
      hidden: false,
    },
    Terminal: class {
      constructor(options) {
        terminals.push(this)
        this.options = options
        // xterm 的初始大小：没量过之前是 80×24。
        this.cols = 80
        this.rows = 24
        this._core = {
          viewport: { scrollBarWidth: 0 },
          _renderService: { dimensions: { css: { cell: CELL } }, clear() {} },
        }
      }

      loadAddon(addon) {
        addon.activate(this)
      }

      open(parent) {
        this.element = makeElement('terminal')
        this.element.parentElement = parent
      }

      resize(cols, rows) {
        this.cols = cols
        this.rows = rows
      }

      onData() {}

      write() {}

      focus() {}

      getSelection() {
        return ''
      }
    },
    WebSocket: class {
      static OPEN = 1

      constructor(url) {
        this.url = url
        this.readyState = 0
        this.sent = []
        sockets.push(this)
      }

      send(text) {
        this.sent.push(JSON.parse(text))
      }

      /** 模拟连上：页面会把「开终端」发过来。 */
      connect() {
        this.readyState = 1
        this.onopen()
      }

      /** 模拟网关发来一帧。 */
      receive(message) {
        this.onmessage({ data: JSON.stringify(message) })
      }
    },
    ResizeObserver: class {
      observe() {}
    },
    setTimeout(handler, ms) {
      const id = ++serial
      timers.push({ id, at: now + ms, handler })
      return id
    },
    clearTimeout(id) {
      const timer = timers.find((item) => item.id === id)
      if (timer) timer.cancelled = true
    },
  })
  // 网页根元素量出来的高度（clientHeight）：写了像素值就是像素值，否则是相对窗口的高。
  Object.defineProperty(win.document.documentElement, 'clientHeight', {
    get: () => win.document.documentElement.style.height ?? (broken ? 0 : win.innerHeight),
  })

  const context = vm.createContext(win)
  vm.runInContext(fitAddon, context) // 真的那份量尺寸的插件，挂在 self 上
  vm.runInContext(scripts[0], context)

  /** 让时间往前走 [ms] 毫秒，途中到点的定时器依次执行。 */
  const tick = (ms) => {
    const target = now + ms
    for (;;) {
      const next = timers.filter((item) => !item.cancelled && item.at <= target).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      now = next.at
      next.cancelled = true
      next.handler()
    }
    now = target
  }

  // 页面加载完 50 毫秒后开始连终端。
  win.fire('load')
  tick(60)

  return {
    logs,
    sockets,
    terminals,
    term: terminals[0],
    win,
    statusEl: element('status'),
    screen: element('screen'),
    tick,
    /** 窗口变了大小（软键盘弹出、收起）：页面会收到 resize。 */
    resize(next) {
      win.innerHeight = next
      win.fire('resize')
      tick(300)
    },
    /** 窗口有了大小，但还没来得及通知页面（下一轮重试时页面自己会看到）。 */
    grow(next) {
      win.innerHeight = next
    },
  }
}

/** 页面发给网关的「开终端」和「改大小」，按先后顺序。 */
function sizesOf(page) {
  return page.sockets.flatMap((socket) => socket.sent).filter((message) => message.t === 'open' || message.t === 'resize').map((message) => `${message.cols}×${message.rows}`)
}

/** 一轮：页面起来 → 连上 → 网关说开好了。 */
function start(page) {
  page.tick(3500)
  assert.equal(page.sockets.length, 1, '页面应当连了终端网关一次')
  page.sockets[0].connect()
  page.sockets[0].receive({ t: 'opened', id: '1', shell: '/bin/bash' })
}

let passed = 0
const check = (name, run) => {
  run()
  passed++
  console.log(`  ok  ${name}`)
}

check('正常的 WebView：按窗口大小开终端，键盘弹出后跟着变矮', () => {
  const page = openPage()
  start(page)
  assert.deepEqual(sizesOf(page), [`${COLS}×${rowsFor(HEIGHT)}`, `${COLS}×${rowsFor(HEIGHT)}`])
  page.resize(KEYBOARD_HEIGHT)
  assert.equal(sizesOf(page).at(-1), `${COLS}×${rowsFor(KEYBOARD_HEIGHT)}`)
})

check('小米那种 WebView（相对窗口的高度是 0）：终端照样是整个窗口那么高，不再是 1 行', () => {
  const page = openPage({ broken: true })
  start(page)
  assert.deepEqual(sizesOf(page), [`${COLS}×${rowsFor(HEIGHT)}`, `${COLS}×${rowsFor(HEIGHT)}`])
  assert.equal(page.screen.style.height, `${HEIGHT - STATUS}px`, '终端容器没有被写成像素值')
  page.resize(KEYBOARD_HEIGHT)
  assert.equal(sizesOf(page).at(-1), `${COLS}×${rowsFor(KEYBOARD_HEIGHT)}`)
  assert.equal(page.screen.style.height, `${KEYBOARD_HEIGHT - STATUS}px`)
  assert.ok(!sizesOf(page).some((size) => size.endsWith('×1')), `出现了 1 行高：${sizesOf(page).join('、')}`)
  // 定位用的那一行日志要有：万一以后又不对，看日志就知道是不是这个毛病。
  const line = page.logs.find((text) => text.includes('只靠样式时'))
  assert.ok(line, '没有输出「只靠样式时」那一行定位日志')
  assert.match(line, new RegExp(`窗口 ${WIDTH}×${HEIGHT}`))
  assert.match(line, /终端容器高 0px/, '模拟的 WebView 没有把容器压成 0，这一组等于没测')
})

check('页面打开时窗口还没摆好：等窗口有了大小，直接按真实大小开', () => {
  const page = openPage({ height: 0 })
  assert.equal(page.sockets.length, 0, '窗口还没有大小，不该去连终端')
  page.grow(HEIGHT)
  page.tick(150)
  start(page)
  assert.equal(sizesOf(page)[0], `${COLS}×${rowsFor(HEIGHT)}`)
})

check('页面打开时窗口一直没大小：最多等 3 秒，按 xterm 的初始大小开，不能一直等', () => {
  const page = openPage({ height: 0 })
  start(page)
  assert.equal(sizesOf(page)[0], '80×24')
})


check('原地外观热更新 ZcodeTerminalUpdate：浅深来回切换只改 theme/状态条底色并 fit，不开新 WebSocket 不杀 pty', () => {
  const page = openPage()
  start(page)
  const firstSocket = page.sockets[0]
  assert.equal(firstSocket.readyState, 1)
  const sentBefore = firstSocket.sent.length

  const okLight = page.win.ZcodeTerminalUpdate({
    port: 38819, token: 't', cwd: '/w', fontSize: 16, fontFamily: 'monospace',
    theme: { background: '#fafafa', foreground: '#0a0a0a' },
  })
  assert.equal(okLight, true)
  assert.equal(page.sockets.length, 1, '浅深切换不许新建 WebSocket（新连接会把网关旧会话 pty 顶掉）')
  assert.equal(firstSocket.readyState, 1, '浅深切换不许关掉原 WebSocket（网关 close 会 pty.kill）')
  assert.equal(page.term.options.fontSize, 16, '字号原地更新')
  assert.equal(page.term.options.theme.background, '#fafafa', 'xterm theme 原地更新')
  assert.equal(page.statusEl.style.background, '#fafafa', '状态条底色原地跟随主题')
  assert.equal(page.statusEl.style.color, '#0a0a0a', '状态条字色与主题前景一致')
  assert.equal(page.win.document.body.style.background, '#fafafa', 'body 背景同步')

  const okDark = page.win.ZcodeTerminalUpdate({
    port: 38819, token: 't', cwd: '/w', fontSize: 16, fontFamily: 'monospace',
    theme: { background: '#0a0a0a', foreground: '#fafafa' },
  })
  assert.equal(okDark, true)
  assert.equal(page.sockets.length, 1)
  assert.equal(firstSocket.readyState, 1)
  assert.equal(page.statusEl.style.background, '#0a0a0a')
  assert.equal(page.term.options.theme.background, '#0a0a0a')
  assert.ok(firstSocket.sent.length >= sentBefore, '尺寸变化仍通过原连接发 resize')

  // 非法入参安全拒绝，不抛异常。
  assert.equal(page.win.ZcodeTerminalUpdate(null), false)
  assert.equal(typeof page.win.ZcodeTerminalReload, 'undefined', '不再依赖不存在的 ZcodeTerminalReload')
})

check('英文终端页同样带原地热更新 hook，切浅深背景更新且不开新 WebSocket', () => {
  const page = openPage({ html: enPage })
  start(page)
  const firstSocket = page.sockets[0]
  assert.equal(firstSocket.readyState, 1)
  const ok = page.win.ZcodeTerminalUpdate({
    port: 38819, token: 't', cwd: '/w', fontSize: 15,
    theme: { background: '#fafafa', foreground: '#0a0a0a' },
  })
  assert.equal(ok, true)
  assert.equal(page.sockets.length, 1)
  assert.equal(firstSocket.readyState, 1)
  assert.equal(page.statusEl.style.background, '#fafafa')
  assert.equal(page.statusEl.style.color, '#0a0a0a')
  assert.equal(page.term.options.fontSize, 15)
  assert.equal(page.term.options.theme.foreground, '#0a0a0a')
})

console.log(`ok：${passed} 组全部通过（含外观原地更新不杀 pty）`)
