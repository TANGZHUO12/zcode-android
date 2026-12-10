// 测试用的智能 HTTP 服务器：把请求转给 git 的 http-backend（CGI）。
// 只给 tools/test-git-https.cjs 用，跑在单独的进程里（测试用同步的方式跑 git，同一个进程里的服务器会被挡住）。
//
// 用法：node tools/test-fixtures/smart-http-server.cjs <配置 JSON>
//   配置：{ projectRoot, auth?, redirect?: { from, to }, dumb? }
//   起来之后往标准输出打一行端口号，然后一直开着（父进程关掉它就结束）。
'use strict'
const http = require('node:http')
const { spawn } = require('node:child_process')

const options = JSON.parse(process.argv[2])
const server = http.createServer((request, response) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    const body = Buffer.concat(chunks)
    const url = new URL(request.url, 'http://127.0.0.1')
    if (options.dumb) {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('this server only serves dumb http\n')
      return
    }
    if (options.redirect && url.pathname.startsWith(options.redirect.from)) {
      response.writeHead(301, { Location: url.pathname.replace(options.redirect.from, options.redirect.to) + url.search })
      response.end()
      return
    }
    if (options.auth && request.headers.authorization !== `Basic ${Buffer.from(options.auth).toString('base64')}`) {
      response.writeHead(401, { 'Content-Type': 'text/plain', 'WWW-Authenticate': 'Basic realm="test"' })
      response.end('Authentication required\n')
      return
    }
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: options.projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method,
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers['content-type'] || '',
        CONTENT_LENGTH: String(body.length),
        REMOTE_USER: 'tester',
        REMOTE_ADDR: '127.0.0.1',
        GIT_PROTOCOL: request.headers['git-protocol'] || '',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    cgi.stdin.on('error', () => {})
    cgi.stdin.end(body)
    const out = []
    cgi.stdout.on('data', (chunk) => out.push(chunk))
    cgi.on('close', (code) => {
      const raw = Buffer.concat(out)
      // CGI 的输出是「响应头 + 空行 + 正文」。头之间是 \r\n 或 \n 都可能，两种都认。
      const crlf = raw.indexOf('\r\n\r\n')
      const lf = raw.indexOf('\n\n')
      let split
      if (crlf >= 0 && (lf < 0 || crlf < lf)) split = crlf + 4
      else if (lf >= 0) split = lf + 2
      else split = 0
      const headers = {}
      for (const line of raw.subarray(0, split).toString().split('\r\n').join('\n').split('\n')) {
        const colon = line.indexOf(':')
        if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
      }
      const status = Number((headers.status || '200').split(' ')[0])
      delete headers.status
      if (code !== 0 && !headers['content-type']) {
        response.writeHead(502, { 'Content-Type': 'text/plain' })
        response.end(`git http-backend failed (${code})\n`)
        return
      }
      response.writeHead(status, headers)
      response.end(split ? raw.subarray(split) : Buffer.alloc(0))
    })
  })
})
server.listen(0, '127.0.0.1', () => console.log(String(server.address().port)))
