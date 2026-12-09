#!/usr/bin/env node
// 验证引擎预载脚本（engine/android-env.cjs）里「发给官方接口的平台标识」那一段。
//
//   node tools/test-android-env.cjs
//
// 在开发机上把进程伪装成安卓（process.platform 改成 android），装一个会记录参数的假 fetch，
// 再加载预载脚本，然后对各种形态的 fetch 调用逐个断言：平台标识是安卓的值时被换成了桌面版的，
// 其余请求原样通过。预载脚本本身不要为了测试改动。
const assert = require('node:assert/strict')
Object.defineProperty(process, 'platform', { value: 'android', configurable: true })
process.env.ZCODE_ANDROID_ENV_FORCE = '1'

const seen = []
// 每次返回一个新的 Response：预载脚本会往改写过地址的那一份上写 url 属性，共用一个对象会让断言串味。
let failNext = false
const fakeFetch = (...args) => {
  seen.push(args)
  return failNext ? ((failNext = false), Promise.reject(new TypeError('boom'))) : Promise.resolve({ status: 200 })
}
fakeFetch.preconnect = () => {}
globalThis.fetch = fakeFetch

const out = []
process.stderr.write = chunk => { out.push(String(chunk)); return true }
require(require('node:path').resolve(__dirname, '..', 'engine', 'android-env.cjs'))

const ANDROID = 'android-' + process.arch
// 客户端配置服务发的是发布写法的 arch（arm64 → aarch64、x64 → x86_64，见上游 clientPlatform.ts）。
const ANDROID_CLIENT = 'android-' + ({ arm64: 'aarch64', x64: 'x86_64' }[process.arch] ?? process.arch)
const base = 'https://zcode.z.ai/api/v1/client/configs?app_version=4.0.0'
const last = () => seen[seen.length - 1]
const headersOf = init => init && init.headers
const plain = h => JSON.stringify(h)

async function main() {
  // 1. 查询参数里是安卓平台：改成桌面版的，别的参数和选项保留；返回的 Response 把 url 报回改写前的地址
  //    （ZCode 的客户端配置服务会拿它和自己手里的请求地址逐字比较）。
  const original = `${base}&platform=${ANDROID}`
  let response = await fetch(original, { headers: { Authorization: 'Bearer x' }, timeoutMs: 5 })
  assert.equal(last()[0], `${base}&platform=darwin-arm64`)
  assert.equal(plain(last()[1].headers), '{"Authorization":"Bearer x"}')
  assert.equal(last()[1].timeoutMs, 5)
  assert.equal(response.url, original)
  const urlObject = new URL(`https://bigmodel.cn/api/x?platform=${ANDROID}&a=1`)
  response = await fetch(urlObject)
  assert.equal(last()[0], 'https://bigmodel.cn/api/x?platform=darwin-arm64&a=1')
  assert.equal(response.url, urlObject.href)
  // 1b. 客户端配置服务用的发布写法（android-aarch64）也是安卓平台的值，同样改写。
  const clientOriginal = `https://zcode.z.ai/api/v1/account/provider-config?platform=${ANDROID_CLIENT}`
  response = await fetch(clientOriginal)
  assert.equal(last()[0], 'https://zcode.z.ai/api/v1/account/provider-config?platform=darwin-arm64')
  assert.equal(response.url, clientOriginal)
  // 2. 已经是桌面版的值、或者没有平台参数：原样通过，返回的还是那个 Response。
  fetch(`${base}&platform=darwin-arm64`); assert.equal(last()[0], `${base}&platform=darwin-arm64`)
  fetch(base); assert.equal(last()[0], base)
  fetch('https://example.com/mcp?platform=' + ANDROID + '&x=1'); assert.equal(last()[0], 'https://example.com/mcp?platform=darwin-arm64&x=1')
  response = await fetch(base)
  assert.equal('url' in response, false, '没改写地址就不碰 Response')
  // 3. X-Platform 请求头的三种写法。只改请求头时地址一个字都不动（不重新序列化）。
  fetch(base, { headers: { 'X-Platform': ANDROID, Other: '1' } }); assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"darwin-arm64","Other":"1"}')
  fetch(base, { headers: { 'X-Platform': ANDROID_CLIENT, Other: '1' } }); assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"darwin-arm64","Other":"1"}')
  fetch(base, { headers: [['X-Platform', ANDROID], ['Other', '1']] }); assert.equal(plain(headersOf(last()[1])), '[["X-Platform","darwin-arm64"],["Other","1"]]')
  fetch(base, { headers: [['X-Platform', ANDROID_CLIENT], ['Other', '1']] }); assert.equal(plain(headersOf(last()[1])), '[["X-Platform","darwin-arm64"],["Other","1"]]')
  const webHeaders = new Headers({ 'X-Platform': ANDROID, Other: '1' })
  const originalInit = { method: 'POST', headers: webHeaders }
  fetch(base, originalInit)
  assert.equal(last()[1], originalInit, 'Headers 实例原地改，init 对象不复制')
  assert.equal(webHeaders.get('x-platform'), 'darwin-arm64')
  const clientHeaders = new Headers({ 'X-Platform': ANDROID_CLIENT })
  fetch(base, { headers: clientHeaders })
  assert.equal(clientHeaders.get('x-platform'), 'darwin-arm64')
  fetch('https://example.com/a b?x=~1', { headers: { 'X-Platform': ANDROID } })
  assert.equal(last()[0], 'https://example.com/a b?x=~1', '地址保持调用方的写法')
  fetch(base, { headers: { 'X-Platform': 'linux-x64' } }); assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"linux-x64"}')
  // 3b. 别的安卓取值（不是这台设备的这两个）不动：规则只认本机的平台标识，不是「以 android- 开头就改」。
  fetch(base, { headers: { 'X-Platform': 'android-x86' } }); assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"android-x86"}')
  // 4. 地址和请求头里都有：两处都改，url 仍报回改写前的地址。
  response = await fetch(`https://example.com/a?platform=${ANDROID}`, { headers: { 'X-Platform': ANDROID } })
  assert.equal(last()[0], 'https://example.com/a?platform=darwin-arm64')
  assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"darwin-arm64"}')
  assert.equal(response.url, `https://example.com/a?platform=${ANDROID}`)
  response = await fetch(`https://example.com/a?platform=${ANDROID_CLIENT}`, { headers: { 'X-Platform': ANDROID_CLIENT } })
  assert.equal(last()[0], 'https://example.com/a?platform=darwin-arm64')
  assert.equal(plain(headersOf(last()[1])), '{"X-Platform":"darwin-arm64"}')
  assert.equal(response.url, `https://example.com/a?platform=${ANDROID_CLIENT}`)
  // 5. 不该动的：Request 对象、相对地址、别的平台取值、没有 init。
  const request = new Request(`${base}&platform=${ANDROID}`)
  fetch(request); assert.equal(last()[0], request)
  fetch('/relative?platform=' + ANDROID); assert.equal(last()[0], '/relative?platform=' + ANDROID)
  fetch(`${base}&platform=android-x86`); assert.equal(last()[0], `${base}&platform=android-x86`)
  fetch(`${base}&platform=${ANDROID}`); assert.equal(last()[1], undefined)
  // 6. 包装没有丢掉 fetch 自己的东西；请求失败时拒绝照样传出来（不会被「报回原地址」那一步吞掉）。
  assert.equal(typeof globalThis.fetch.preconnect, 'function')
  assert.ok(out.some(line => line.includes('reported as darwin-arm64')), '要有一行日志')
  failNext = true
  await assert.rejects(fetch(`${base}&platform=${ANDROID}`), /boom/)
  console.log(`ok：${seen.length} 次 fetch 全部符合预期`)
}

// 预载脚本把 stderr 接走了（上面为了收它的日志），失败原因要从 stdout 打出来。
main().catch(error => {
  console.log(String(error && error.stack || error))
  process.exit(1)
})
