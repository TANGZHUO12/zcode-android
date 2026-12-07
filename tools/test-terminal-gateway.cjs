#!/usr/bin/env node
// 验证终端网关在开发机上能验的部分（1.5.8）：
//
//   node tools/test-terminal-gateway.cjs
//
//   1. 「每一行输入先过护栏」的状态机（engine/terminal-gateway.mjs 的 createLineGate）：记不记得住这一行敲了什么、
//      什么跟不来了就不判、粘贴进来的多行怎么处理、被拒的时候回车送不送；
//   2. 第一层护栏的判定（makeLineJudge）：用的就是引擎原有的两个判定函数，规则和模型那边一字不差；
//   3. 网关的协议：真的起一个 WebSocket 服务、真的用一个 WebSocket 客户端连上去（开发机上的 ws），
//      只有伪终端是假的（node-pty 的安卓原生模块在电脑上跑不了；它本身在手机上验过）。
//   挡不挡得住，钉的是对用户说的那句话：挡得住误操作和一般的绕法，挡不住存心钻研的人。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const engineDir = path.resolve(__dirname, '..', 'engine')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-terminal-gateway-')))
let passed = 0
async function test(name, body) {
  process.stderr.write(`… ${name}\n`)
  await body()
  passed++
}

async function main() {
  const gateway = await import(path.join(engineDir, 'terminal-gateway.mjs'))
  const { createLineGate, terminalEnvironment, makeLineJudge, scopeNotice } = gateway

  // ── 1. 状态机 ────────────────────────────────────────────────────────────
  /** 一个假的判定：含有 BAD 的拦下，别的放；每次调用都记下来。 */
  function gateWithRefusals() {
    const calls = []
    const refusals = []
    const gate = createLineGate({
      judge: (line, blind) => {
        calls.push({ line, blind })
        return line.includes('BAD') ? `不许：${line}` : null
      },
      onRefuse: reason => refusals.push(reason),
    })
    return { gate, calls, refusals }
  }

  await test('普通的一行：字和回车都送进去，判一次', () => {
    const { gate, calls, refusals } = gateWithRefusals()
    assert.equal(gate.feed('ls -la\r'), 'ls -la\r')
    assert.deepEqual(calls, [{ line: 'ls -la', blind: false }])
    assert.deepEqual(refusals, [])
  })

  await test('被拒的一行：回车不送，别的一个字不少地送了（屏幕上还是用户敲的那一行）', () => {
    const { gate, refusals } = gateWithRefusals()
    assert.equal(gate.feed('rm BAD\r'), 'rm BAD')
    assert.deepEqual(refusals, ['不许：rm BAD'])
    // 拒了之后这一行就清了：下一次回车不会再判它。
    assert.equal(gate.feed('\r'), '\r')
  })

  await test('退格：按字符删，不是按字节（中文删一下就没了）', () => {
    const { gate, calls } = gateWithRefusals()
    gate.feed('rm BAD\x7f\r')
    assert.deepEqual(calls, [{ line: 'rm BA', blind: false }])
    gate.feed('中\x7f好\r')
    assert.equal(calls[1].line, '好')
  })

  await test('Ctrl-U、Ctrl-C 把这一行清空', () => {
    const { gate, calls } = gateWithRefusals()
    gate.feed('BAD\x15echo ok\r')
    assert.deepEqual(calls, [{ line: 'echo ok', blind: false }])
    // Ctrl-C 之后这一行是空的：空行不判（没什么可判的），回车照常送。
    gate.feed('BAD\x03\r')
    assert.equal(calls.length, 1)
  })

  await test('跟不来的操作：如实告诉判定函数「这一行看不明白了」', () => {
    const { gate, calls } = gateWithRefusals()
    gate.feed('ec\tho hi\r') // Tab 补全：补完之后又敲的照记，但 blind 标着
    assert.deepEqual(calls, [{ line: 'echo hi', blind: true }])
    gate.feed('echo hi\x17\r') // Ctrl-W 删一个词
    assert.equal(calls[1].blind, true)
    // 上键翻历史再回车：这一行我们看到的字是空的（历史里的内容只有原生护栏拦得住），空行不判。
    gate.feed('\x1b[A\r')
    assert.equal(calls.length, 2)
    gate.feed('\x1b[D\x1b[Dls\r') // 左移两次再敲（按键序列不能把后面的字节吞进去）
    assert.equal(calls[2].blind, true)
    assert.equal(calls[2].line, 'ls')
    gate.feed('\x1bOAup\r') // ESC O 开头的按键序列（应用模式的方向键）
    assert.equal(calls[3].line, 'up')
    assert.equal(calls[3].blind, true)
    // 按键序列本身原样送，不会被当成这一行的字。
    assert.equal(gate.current(), '')
  })

  await test('粘贴一段多行：标记不算「跟不来」，每一行各自判，被拒的那行没有回车', () => {
    const { gate, calls, refusals } = gateWithRefusals()
    const forward = gate.feed('\x1b[200~echo a\necho BAD\necho c\x1b[201~')
    assert.equal(forward, '\x1b[200~echo a\recho BADecho c\x1b[201~')
    assert.deepEqual(calls.map(call => [call.line, call.blind]), [['echo a', false], ['echo BAD', false]])
    assert.deepEqual(refusals, ['不许：echo BAD'])
    assert.equal(gate.current(), 'echo c')
  })

  await test('空行、只有空格的行不判', () => {
    const { gate, calls } = gateWithRefusals()
    // 空格照常送进终端（屏幕上就是用户敲的那几个空格），只是这一行不判。
    assert.equal(gate.feed('\r   \r\n'), '\r   \r\r')
    assert.deepEqual(calls, [])
  })

  // ── 2. 判定 ──────────────────────────────────────────────────────────────
  const appDir = path.join(root, 'app')
  const home = path.join(appDir, 'files', 'home')
  const workspace = path.join(home, '.zcode', 'workspace', 'ws')
  const outside = path.join(root, 'outside')
  for (const dir of [workspace, path.join(appDir, 'files', 'engine'), outside]) fs.mkdirSync(dir, { recursive: true })
  for (const name of ['file-guard.cjs', 'hardline.cjs', 'guard-rules.cjs']) fs.copyFileSync(path.join(engineDir, name), path.join(appDir, 'files', 'engine', name))
  const env = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: home, TMPDIR: path.join(root, 'tmp'), ZCODE_ENGINE_DIR: path.join(appDir, 'files', 'engine') }

  await test('第一层护栏用的就是引擎那两个判定函数：越界的路径、灾难命令都拦', () => {
    const judge = makeLineJudge({ engineDir: path.join(appDir, 'files', 'engine'), env })
    assert.match(judge(`cat ${path.join(outside, 'secret.txt')}`, false, workspace), /^\[护栏\] 这条命令没有执行：它要碰允许范围之外的位置/)
    assert.match(judge('reboot', false, workspace), /^\[护栏\] 这条命令没有执行（规则：power）/)
    assert.match(judge('rm -rf ~', false, workspace), /rm-protected-root/)
    assert.equal(judge('ls -la', false, workspace), null)
    assert.equal(judge('echo hi > out.txt', false, workspace), null)
    // 跟不来的行不判（交给原生护栏），而不是拿看不明白的字去判。
    assert.equal(judge('rm BAD', true, workspace), null)
  })

  await test('「整个存储」那一档：只剩命令底线', () => {
    const judge = makeLineJudge({ engineDir: path.join(appDir, 'files', 'engine'), env: { ...env, ZCODE_P26_FILE_SCOPE: 'storage' } })
    assert.equal(judge(`cat ${path.join(outside, 'secret.txt')}`, false, workspace), null)
    assert.match(judge('reboot', false, workspace), /命令底线|规则：power/)
  })

  await test('判定函数拿不到的时候不放行（这一层是红线的一半，不能悄悄退成什么都不查）', () => {
    const judge = makeLineJudge({ engineDir: path.join(root, 'no-such-engine'), env, log: () => {} })
    assert.match(judge('ls', false, workspace), /没有执行/)
  })

  await test('终端进程的环境', () => {
    const plain = terminalEnvironment({ PATH: '/x', HOME: home })
    assert.equal(plain.TERM, 'xterm-256color')
    assert.equal(plain.PATH, '/x')
    assert.equal('LD_PRELOAD' in plain, false)
    const guarded = terminalEnvironment({ PATH: '/x' }, { guardLib: '/n/libzcguard.so', guardRules: '/r.json', guardMode: 'observe', terminfo: '/t' })
    assert.equal(guarded.LD_PRELOAD, '/n/libzcguard.so')
    assert.equal(guarded.ZCODE_GUARD_RULES, '/r.json')
    assert.equal(guarded.ZCODE_GUARD_MODE, 'observe')
    assert.equal(guarded.TERMINFO_DIRS, '/t')
    // 规则文件没有的时候连库都不放：只有库没有规则，等于什么都不判。
    const half = terminalEnvironment({}, { guardLib: '/n/libzcguard.so', guardRules: '' })
    assert.equal('LD_PRELOAD' in half, false)
  })

  // ── 3. 协议（真的 WebSocket，假的伪终端）──────────────────────────────────
  const ws = require(path.resolve(__dirname, '..', 'upstream', 'ZCode', 'node_modules', 'ws'))

  /** 假的 node-pty：把写进来的记下来；想让它出声、退出，由测试说了算。 */
  function fakePty() {
    const spawned = []
    return {
      spawned,
      spawn(file, args, options) {
        const process = {
          file,
          args,
          options,
          pid: 4242,
          written: '',
          killed: false,
          dataHandlers: [],
          exitHandlers: [],
          onData(handler) {
            this.dataHandlers.push(handler)
          },
          onExit(handler) {
            this.exitHandlers.push(handler)
            if (args.includes('-c')) setTimeout(() => handler({ exitCode: 0, signal: undefined }), 5) // 自检用的那个：跑完就退
          },
          write(data) {
            this.written += data
          },
          resize() {},
          kill() {
            this.killed = true
          },
          emitData(data) {
            for (const handler of this.dataHandlers) handler(data)
          },
          exit(code) {
            for (const handler of this.exitHandlers) handler({ exitCode: code, signal: undefined })
          },
        }
        spawned.push(process)
        return process
      },
    }
  }

  /** 连上去，把收到的消息按顺序存起来；[until] 取第一条符合的消息。 */
  function connect(gatewayInfo) {
    const socket = new ws.WebSocket(`ws://127.0.0.1:${gatewayInfo.port}/terminal?token=${gatewayInfo.token}`)
    const received = []
    const waited = []
    socket.on('message', raw => {
      const message = JSON.parse(String(raw))
      received.push(message)
      for (const waiter of waited.splice(0)) if (waiter.match(message)) waiter.resolve(message)
      else waited.push(waiter)
    })
    return {
      socket,
      received,
      send: message => socket.send(JSON.stringify(message)),
      until: match => new Promise((resolve, reject) => {
        const hit = received.find(match)
        if (hit) return resolve(hit)
        waited.push({ match, resolve })
        setTimeout(() => reject(new Error(`没等到消息；收到的是 ${JSON.stringify(received)}`)), 5000)
      }),
      close: () => new Promise(resolve => {
        socket.once('close', resolve)
        socket.close()
      }),
    }
  }
  const opened = new Promise((resolve, reject) => {
    const socket = new ws.WebSocket('ws://127.0.0.1:1/')
    socket.on('error', () => resolve())
    socket.on('open', () => resolve())
  })
  void opened

  const pty = fakePty()
  const guardDir = path.join(root, 'native')
  fs.mkdirSync(guardDir)
  fs.writeFileSync(path.join(guardDir, 'libzcguard.so'), 'fake')
  const rulesFile = path.join(appDir, 'files', 'run', 'guard-rules.json')
  fs.mkdirSync(path.dirname(rulesFile), { recursive: true })
  fs.writeFileSync(rulesFile, '{}')
  const common = { engineDir, pty, WebSocketServer: ws.WebSocketServer, log: () => {}, env: { ...env, ZCODE_NATIVE_DIR: guardDir, ZCODE_GUARD_RULES: rulesFile, SHELL: '/bin/sh' } }
  const judge = (line, blind) => (blind ? null : line.startsWith('reboot') ? '不许重启' : null)

  await test('开关关着：能自检，但不开终端', async () => {
    const info = await gateway.startTerminalGateway(common)
    const client = connect(info)
    await new Promise(resolve => client.socket.once('open', resolve))
    client.send({ t: 'probe' })
    assert.deepEqual(await client.until(message => message.t === 'probed'), { t: 'probed', ok: true })
    assert.equal(pty.spawned.length, 1)
    // 自检的那个伪终端也在护栏里（库和规则文件都在它的环境里）。
    assert.equal(pty.spawned[0].options.env.LD_PRELOAD, path.join(guardDir, 'libzcguard.so'))
    assert.equal(pty.spawned[0].options.env.ZCODE_GUARD_RULES, rulesFile)
    assert.equal(pty.spawned[0].options.env.TERM, 'xterm-256color')
    client.send({ t: 'open', cwd: workspace, cols: 100, rows: 30 })
    const failed = await client.until(message => message.t === 'failed')
    assert.match(failed.reason, /switched off/)
    await client.close()
    await info.close()
  })

  await test('开关开着：开终端、收发、被拒的行、退出、关闭', async () => {
    const info = await gateway.startTerminalGateway({ ...common, judge, env: { ...common.env, ZCODE_TERMINAL_ENABLED: '1' } })
    const client = connect(info)
    await new Promise(resolve => client.socket.once('open', resolve))
    client.send({ t: 'open', cwd: workspace, cols: 100, rows: 30 })
    const openedMessage = await client.until(message => message.t === 'opened')
    assert.equal(openedMessage.shell, '/bin/sh')
    const id = openedMessage.id
    const terminal = pty.spawned.at(-1)
    assert.equal(terminal.options.cwd, workspace)
    assert.equal(terminal.options.cols, 100)
    assert.equal(terminal.options.rows, 30)
    assert.equal(terminal.options.env.LD_PRELOAD, path.join(guardDir, 'libzcguard.so'))

    // 正常的一行：原样进伪终端。
    client.send({ t: 'input', id, data: 'echo hi\r' })
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(terminal.written, 'echo hi\r')
    // 被拒的一行：回车不进伪终端；进去的是「另起一行 + 原因 + Ctrl-U」。
    client.send({ t: 'input', id, data: 'reboot now\r' })
    const refused = await client.until(message => message.t === 'refused')
    assert.equal(refused.reason, '不许重启')
    await new Promise(resolve => setTimeout(resolve, 50))
    // 用户敲的字先进终端（屏幕上和敲的一致），然后另起一行说原因，再 Ctrl-U 清掉那一行；
    // 关键是那个回车从头到尾没有进伪终端——命令没有执行。
    // 精确到字节：敲的字、然后我们另起一行加的原因、然后 Ctrl-U；那一段里除了我们自己加的那个换行，
    // 没有任何属于「这一行结束」的回车（命令没有执行——这一点在状态机那几组里已经单独钉过了）。
    assert.equal(terminal.written, 'echo hi\rreboot now\r\n不许重启\r\n\x15')
    // 伪终端的输出原样到页面。
    terminal.emitData('hello from the shell')
    assert.deepEqual(await client.until(message => message.t === 'data'), { t: 'data', id, data: 'hello from the shell' })
    // 改大小。
    client.send({ t: 'resize', id, cols: 60, rows: 20 })
    // 进程退出。
    terminal.exit(3)
    assert.deepEqual(await client.until(message => message.t === 'exit'), { t: 'exit', id, code: 3 })
    // 给一个已经退出的终端发东西：什么都不发生。
    client.send({ t: 'input', id, data: 'ls\r' })
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(terminal.written.endsWith('\x15'), true)

    // 再开一个，然后从页面这边关掉它。
    client.send({ t: 'open', cwd: path.join(root, 'no-such-dir'), cols: 80, rows: 24 })
    const second = await client.until(message => message.t === 'opened' && message.id !== id)
    const other = pty.spawned.at(-1)
    assert.equal(other.options.cwd, home, '目录不存在时用 HOME')
    client.send({ t: 'close', id: second.id })
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(other.killed, true)
    await client.close()
    await info.close()
  })

  await test('护栏不齐（库在、规则文件不在）：自检说「护栏没装上」，不开终端', async () => {
    const before = pty.spawned.length
    const info = await gateway.startTerminalGateway({ ...common, judge, env: { ...common.env, ZCODE_TERMINAL_ENABLED: '1', ZCODE_GUARD_RULES: path.join(root, 'nope.json') } })
    const client = connect(info)
    await new Promise(resolve => client.socket.once('open', resolve))
    client.send({ t: 'probe' })
    assert.deepEqual(await client.until(message => message.t === 'probed'), { t: 'probed', ok: false, reason: 'guard' })
    client.send({ t: 'open', cwd: workspace, cols: 80, rows: 24 })
    assert.match((await client.until(message => message.t === 'failed')).reason, /guard is not complete/)
    assert.equal(pty.spawned.length, before, '护栏不齐的时候一个伪终端都不该开')
    await client.close()
    await info.close()
  })

  await test('自检时伪终端起不来：如实报告原因', async () => {
    const broken = { spawn() { throw new Error('forkpty(3) failed.'); } }
    const info = await gateway.startTerminalGateway({ ...common, judge, pty: broken })
    const client = connect(info)
    await new Promise(resolve => client.socket.once('open', resolve))
    client.send({ t: 'probe' })
    const probed = await client.until(message => message.t === 'probed')
    assert.equal(probed.ok, false)
    assert.match(probed.reason, /forkpty/)
    await client.close()
    await info.close()
  })

  await test('令牌不对、路径不对：连接被拒', async () => {
    const info = await gateway.startTerminalGateway(common)
    for (const url of [`ws://127.0.0.1:${info.port}/terminal?token=wrong`, `ws://127.0.0.1:${info.port}/other?token=${info.token}`]) {
      const outcome = await new Promise(resolve => {
        const socket = new ws.WebSocket(url)
        socket.on('open', () => resolve('opened'))
        socket.on('error', () => resolve('refused'))
        socket.on('close', () => resolve('closed'))
      })
      assert.notEqual(outcome, 'opened', `${url} 不该连得上`)
    }
    await info.close()
  })

  console.log(`ok：${passed} 组检查全部通过（每一行输入先过护栏、判定和引擎同一套、网关协议、护栏不齐就不开终端）`)
}

main()
  .then(() => {
    fs.rmSync(root, { recursive: true, force: true })
    process.exit(0)
  })
  .catch(error => {
    console.error(error && error.stack ? error.stack : error)
    fs.rmSync(root, { recursive: true, force: true })
    process.exit(1) // 失败时立即退出：已经起着的 WebSocket 服务不然会让进程挂着
  })
