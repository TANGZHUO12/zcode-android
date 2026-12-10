#!/usr/bin/env node
// git 的 http / https 远端助手：git-remote-https、git-remote-http 实际跑的都是这一份。
//
// 为什么有它：这台手机上的 git 是我们自己编的最小版（只依赖系统库，见 tools/build-git.py），没有带 curl 和 openssl。
// https 这件事交给 App 自带的 Node（它本来就带着联网能力，模型调接口也靠它）。这里照 git 官方那份
// git-remote-http（remote-curl.c）的做法把同一套协议走一遍：
//
//   列引用       GET  <地址>/info/refs?service=git-upload-pack 或 git-receive-pack
//   新协议（v2） 拉取时 git 自己跑 fetch-pack，我们只做「读一个请求 → POST → 把应答原样写回去」
//   旧协议（v0） 拉取和推送时由我们起 git 自己的 fetch-pack / send-pack（无状态模式），同样是一问一答
//   登录         地址里带着账号令牌就用它；没有就问 git 要（git credential fill，读的是 credential.helper 存的那份）
//
// 和 git 自带的实现一样的地方：pkt-line 的分包、请求头、什么时候问凭据、各个 option 的含义。
// 有意收窄的地方：
//   - 只支持「智能 HTTP」。只提供静态文件的老式服务器连不上，会明说。
//   - 不许关掉证书校验（http.sslVerify、GIT_SSL_NO_VERIFY 在这里不起作用）。
//   - 没有 curl 那一堆旋钮（http.postBuffer、gzip 上传、HTTP/2、http.proxy）；代理跟着环境变量走。
//
// 护栏：这个进程是模型命令的孙进程，继承了 Node 那一层文件护栏（NODE_OPTIONS）和原生护栏（LD_PRELOAD），
// 它自己的文件读写都受管。它不往磁盘写任何东西；令牌只在内存里，不打日志；报错里的地址不带账号和令牌。
//
// 用法（git 自己调，不用手敲）：git-remote-https <远端名> <地址>
// 测试：node tools/test-git-https.cjs（开发机上用宿主机的 git，对着本地的智能 HTTP 服务器走一遍）。

import { appendFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/** pkt-line 一包最多的字节数（含 4 字节长度前缀），和 git 的 LARGE_PACKET_MAX 一致。 */
const MAX_PACKET = 65520;
const EMPTY = Buffer.alloc(0);
const FLUSH_PKT = Buffer.from("0000");
const RESPONSE_END_PKT = Buffer.from("0002");

// git 在读完它要的东西之后可能先关掉管道：这时候我们还在写，会报 EPIPE。那是正常的收尾，不是故障。
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => {
    if (error && (error.code === "EPIPE" || error.code === "ERR_STREAM_DESTROYED")) return;
    throw error;
  });
}

const remoteUrl = process.argv[3];
if (!remoteUrl) {
  process.stderr.write("用法：git-remote-https <远端名> <地址>\n");
  process.exit(2);
}
if (!/^https?:\/\//i.test(remoteUrl)) {
  process.stderr.write(`git-remote-https：只管 http / https 的地址，收到的是「${anonymize(remoteUrl)}」\n`);
  process.exit(2);
}

function warn(text) {
  process.stderr.write(`warning: git-remote-https: ${text}\n`);
}

/**
 * 排查用的跟踪：ZCODE_GIT_HELPER_TRACE=1 时把每一步打到标准错误；给它一个以 / 开头的路径就写进那个文件
 * （git 会把助手的标准错误收走，看的时候用文件方便）。平时一个字都不打，令牌也永远不会出现在这里。
 */
const TRACE = process.env.ZCODE_GIT_HELPER_TRACE || "";
const trace = TRACE.startsWith("/")
  ? (text) => appendFileSync(TRACE, `trace: ${process.pid}: ${text}\n`)
  : TRACE
    ? (text) => process.stderr.write(`trace: git-remote-https: ${text}\n`)
    : () => {};

/** 致命错误：话写给用户看，退出码和 git 自己的远端助手一样是 128。 */
function die(text, code = 128) {
  process.stderr.write(`fatal: ${text}\n`);
  process.exit(code);
}

/** 给人看的地址：去掉账号和令牌（git 的 transport_anonymize_url 做的是同一件事）。 */
function anonymize(url) {
  return String(url).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
}

function runGit(args) {
  return spawnSync("git", args, { encoding: "utf8" });
}

function gitVersion() {
  const match = /^git version (\S+)/.exec((runGit(["--version"]).stdout || "").trim());
  return match ? match[1] : "2";
}

/** 用户在配置里设的协议版本（protocol.version）：没设是 2。和 git 的 get_protocol_version_config 一个意思。 */
function configuredProtocolVersion() {
  const value = (runGit(["config", "--get", "protocol.version"]).stdout || "").trim();
  return value === "0" || value === "1" ? Number(value) : 2;
}

/** 一行 pkt-line（带长度前缀）。 */
function pktLine(text) {
  const payload = Buffer.from(text, "utf8");
  if (payload.length > MAX_PACKET - 4) throw new Error(`pkt-line 太长：${payload.length}`);
  return Buffer.concat([Buffer.from((payload.length + 4).toString(16).padStart(4, "0")), payload]);
}

/**
 * 把一段字节按 pkt-line 拆开（只读）。产出 { flush: true, pos } 或 { flush: false, pos, text }（pos 是这一包从哪开始）；
 * delim（0001）和 response-end（0002）跳过——它们只出现在协议 v2 的应答里，这里用不着。
 */
function* readPackets(buffer) {
  let pos = 0;
  while (pos + 4 <= buffer.length) {
    const hex = buffer.toString("ascii", pos, pos + 4);
    if (!/^[0-9a-f]{4}$/.test(hex)) throw new Error(`服务器回的包长度不对：'${hex}'`);
    const length = parseInt(hex, 16);
    pos += 4;
    if (length === 0) {
      yield { flush: true, pos };
    } else if (length > 4) {
      // 每一包的末尾都带一个换行（和 git 的 PACKET_READ_CHOMP_NEWLINE 一样去掉它，比起来才对得上）。
      const text = buffer.subarray(pos, pos + length - 4).toString("utf8");
      yield { flush: false, pos, text: text.endsWith("\n") ? text.slice(0, -1) : text };
      pos += length - 4;
    }
  }
}

/**
 * 一个字节来源，既能按行读（git 发来的命令），也能按原始字节读（协议数据）。两种读法共用同一个位置，
 * 所以从「按行读」切到「按字节读」不会丢掉行后面已经到了的数据。
 */
class ByteSource {
  constructor(stream) {
    // destroyOnReturn: false —— 提前停下一次遍历不能把流关掉，后面还要接着读。
    this.iterator = stream.iterator({ destroyOnReturn: false });
    this.pending = EMPTY;
  }

  async next() {
    if (this.pending.length) {
      const value = this.pending;
      this.pending = EMPTY;
      return { value, done: false };
    }
    return this.iterator.next();
  }

  /** 读一行（不带换行符）。流结束了返回 null。 */
  async readLine() {
    let line = EMPTY;
    for (;;) {
      if (this.pending.length) {
        const nl = this.pending.indexOf(10);
        if (nl >= 0) {
          const head = this.pending.subarray(0, nl);
          this.pending = this.pending.subarray(nl + 1);
          return Buffer.concat([line, head]).toString("utf8");
        }
        line = Buffer.concat([line, this.pending]);
        this.pending = EMPTY;
      }
      const { value, done } = await this.iterator.next();
      if (done) return line.length ? line.toString("utf8") : null;
      this.pending = value;
    }
  }
}

const HEX = /^[0-9a-f]$/;

/**
 * 读出一个完整的请求，到 flush-pkt 为止。
 *
 * 协议里的每个请求都是以 flush 结尾的一串 pkt-line：拉取的「要哪些」「有哪些」，推送的「更新哪些 + 包数据」都是。
 * 但是「谁在写这个请求」决定了外面有没有多包一层：
 *   - 新协议（v2）的拉取：git 自己跑 fetch-pack，它写出来的是正常的 pkt-line。原样透传（stripOuter = false）。
 *   - 旧协议（v0）的拉取和所有的推送：是我们起的 fetch-pack / send-pack（无状态模式），它们用 send_sideband(…, -1, …)
 *     把整个请求再切成了最多 65515 字节一块、每块前面加一个长度前缀——这一层的边界是随便切的，不是协议的一部分。
 *     发出去之前要把这一层的外层长度前缀去掉，只留里面的字节（stripOuter = true）；和 remote-curl 在这两种模式下
 *     write_line_lengths = 0 是同一个意思。外层唯一有意义的包是最后那个 flush：请求到此为止。
 */
async function* requestChunks(source, state, stripOuter) {
  let header = EMPTY;
  let remaining = 0;
  for (;;) {
    const { value, done } = await source.next();
    if (done) return;
    let data = value;
    while (data.length) {
      if (remaining) {
        const take = Math.min(remaining, data.length);
        yield data.subarray(0, take);
        data = data.subarray(take);
        remaining -= take;
        continue;
      }
      if (!header.length && !HEX.test(data.toString("ascii", 0, 1))) {
        // 接下去不是请求的开头：是 git 收尾时写的几行普通文字（比如 lock 文件的名字、每个引用的推送结果）。
        // 原样全部读出来，交给调用的人。
        state.trailing = true;
        yield data;
        for (;;) {
          const more = await source.next();
          if (more.done) return;
          yield more.value;
        }
      }
      const take = Math.min(4 - header.length, data.length);
      header = Buffer.concat([header, data.subarray(0, take)]);
      data = data.subarray(take);
      if (header.length < 4) break;
      const hex = header.toString("ascii");
      if (!/^[0-9a-f]{4}$/.test(hex)) throw new Error(`请求里出现了认不出的包长度：'${hex}'`);
      const length = parseInt(hex, 16);
      const isFlush = length === 0;
      // flush 之前还有别的包，这才是一个真的请求。
      if (!isFlush) state.onlyFlush = false;
      if (!stripOuter) yield header;
      header = EMPTY;
      if (isFlush) {
        // 这个 flush 之后同一块里还有字节（多半是 git 收尾时写的普通文字，和 flush 一起到的）：退回去，留给下一次读。
        if (data.length) source.pending = Buffer.concat([data, source.pending]);
        return;
      }
      // 0001（delim）、0002（应答结束）没有正文。
      if (length > 2) {
        if (length > MAX_PACKET) throw new Error(`包太长：${length}`);
        remaining = length - 4;
      }
    }
  }
}

/**
 * 读下一个请求，包成一个流（请求体直接从这里拿，多大的包都不用整个攒在内存里）。
 * 返回 { stream }；接下去是收尾的普通文字时返回 { trailing }（已经读到结尾）；没有更多了返回 null。
 */
async function nextRequest(source, stripOuter) {
  const state = { trailing: false, onlyFlush: true };
  const chunks = requestChunks(source, state, stripOuter);
  const first = await chunks.next();
  if (first.done) return null;
  if (state.trailing) {
    const parts = [first.value];
    for (;;) {
      const more = await chunks.next();
      if (more.done) break;
      parts.push(more.value);
    }
    return { trailing: Buffer.concat(parts) };
  }
  if (state.onlyFlush) {
    // 只有一个 flush、前面什么都没有：这是 git 的 fetch-pack / send-pack 说「我说完了」
    // （和 remote-curl 的循环里读到 flush 就停是一个意思），不是一个新的请求，不用发出去。
    first.value.destroy();
    return null;
  }
  return {
    stream: Readable.from(
      (async function* () {
        yield first.value;
        yield* chunks;
      })(),
    ),
  };
}

/** 问 git 要凭据：它去问用户配的 credential.helper（我们的默认配置是 store，读 ~/.git-credentials）。 */
function credentialFill(url, username) {
  const lines = [`protocol=${url.protocol.slice(0, -1)}`, `host=${url.host}`];
  const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (path) lines.push(`path=${path}`);
  if (username) lines.push(`username=${decodeURIComponent(username)}`);
  return new Promise((resolve) => {
    // GIT_TERMINAL_PROMPT=0：没有存的凭据时别去等人在终端里输入（这里没有终端）。
    const child = spawn("git", ["credential", "fill"], {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => {
      out += text;
    });
    child.stdin.on("error", () => {});
    child.once("error", () => resolve(null));
    child.once("close", () => {
      const found = {};
      for (const line of out.split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) found[line.slice(0, at)] = line.slice(at + 1);
      }
      resolve(found.password ? { username: found.username || "", password: found.password } : null);
    });
    child.stdin.end(`${lines.join("\n")}\n\n`);
  });
}

/**
 * 把一个流写进另一个流。不自己等 drain：对方（git 的 fetch-pack / send-pack）把该读的读完就退出了，
 * 这时它不会再发 drain，干等会永远等下去。pipeline 在「写完」和「对方关了」两种情况下都会结束。
 * end: false —— 写完这一个应答不关对方的 stdin，后面还有一问一答。
 */
async function pipe(from, to) {
  try {
    await pipeline(from, to, { end: false });
  } catch (error) {
    if (error && (error.code === "ERR_STREAM_PREMATURE_CLOSE" || error.code === "EPIPE")) return;
    throw error;
  }
}

function statusText(status) {
  if (status === 401) return "服务器要登录，而这里没有可用的账号或令牌。先存一份凭据（git credential approve），或者在地址里带上令牌";
  if (status === 403) return "服务器拒绝了：没有权限，或者令牌的权限不够（推送要带写权限的令牌）";
  if (status === 404) return "找不到仓库：地址不对，或者这是一个私有仓库、当前账号看不到";
  if (status === 429) return "服务器说请求太频繁，等一会儿再试";
  return `HTTP ${status}`;
}

/** 网络这一步出了错、已经把原因写给用户了。往上抛只为让调用的人停下，不用再报一遍。 */
class RpcFailed extends Error {}

/** git 发来的 option（remote-curl 的 set_option 认的那些）。不认识的回 unsupported。 */
const options = {
  verbosity: 1,
  progress: false,
  depth: 0,
  deepenSince: "",
  deepenNot: [],
  deepenRelative: false,
  followtags: false,
  dryRun: false,
  checkConnectivity: false,
  cloning: false,
  updateShallow: false,
  pushCert: "never",
  atomic: false,
  pushOptions: [],
  cas: [],
  forceIfIncludes: false,
  thin: false,
  fromPromisor: false,
  refetch: false,
  filter: "",
};

function boolean(value) {
  return value === "true" ? true : value === "false" ? false : null;
}

/** git 的 C 风格引号（值里可能有转义）：能按 JSON 解就解，解不了原样给。 */
function unquote(value) {
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

class Remote {
  constructor(url, userAgent) {
    // 地址里带的账号令牌要拿出来单独放进 Authorization 头：Node 的 fetch 不允许 URL 里带凭据
    // （会报「Request cannot be constructed from a URL that includes credentials」），而且带着凭据的地址也容易进日志。
    const parsed = new URL(url);
    this.username = decodeURIComponent(parsed.username);
    this.password = decodeURIComponent(parsed.password);
    parsed.username = "";
    parsed.password = "";
    this.base = parsed.toString().replace(/\/+$/, "");
    this.url = parsed;
    this.userAgent = userAgent;
    this.auth = null;
    this.discovery = null;
    this.objectFormatRequested = false;
  }

  headers(extra = {}) {
    const headers = { "User-Agent": this.userAgent, Accept: "*/*", ...extra };
    if (this.auth) headers.Authorization = this.auth;
    return headers;
  }

  /** 地址里带着账号令牌就用它；没有就问 git。拿到了返回 true。 */
  async ensureAuth() {
    if (this.auth) return true;
    const filled = this.password
      ? { username: this.username, password: this.password }
      : await credentialFill(this.url, this.username);
    if (!filled) return false;
    this.auth = `Basic ${Buffer.from(`${filled.username}:${filled.password}`, "utf8").toString("base64")}`;
    return true;
  }

  async request(url, init) {
    try {
      return await fetch(url, init);
    } catch (error) {
      const reason = (error && error.cause && error.cause.code) || (error && error.message) || String(error);
      die(`连不上 '${anonymize(url)}'：${reason}`);
    }
  }

  /** 服务器附带的文字说明（比如 GitHub 的「仓库不存在」「没权限」）转给用户看，最多几行。 */
  static async showRemoteMessage(response) {
    const type = response.headers.get("content-type") || "";
    if (!type.startsWith("text/plain")) return;
    const text = (await response.text().catch(() => "")).trim();
    if (!text) return;
    for (const line of text.split("\n").slice(0, 10)) process.stderr.write(`remote: ${line}\n`);
  }

  /**
   * 列引用。返回 { service, version, body, refs, objectFormat }：version 是服务器实际说的版本（0 或 2）。
   * v0 时 refs 是解析好的引用；v2 时 body 是整份能力清单（原样，等一下要交给 git）。
   */
  async discover(service) {
    if (this.discovery && this.discovery.service === service) return this.discovery;
    // 一律走旧协议（v0）：理由见 capabilities 那一段（手机上换成 v0 之后整条链路才稳）。configuredProtocolVersion 留着给
    // 以后要开新协议时用，这里不读它。
    const want = 0;
    const url = `${this.base}/info/refs?service=${service}`;
    const protocol = want ? { "Git-Protocol": `version=${want}` } : {};
    let response = await this.request(url, { headers: this.headers(protocol) });
    if (response.status === 401 && (await this.ensureAuth())) {
      response = await this.request(url, { headers: this.headers(protocol) });
    }
    if (response.status !== 200) {
      await Remote.showRemoteMessage(response);
      die(`访问 '${anonymize(this.base)}' 失败：${statusText(response.status)}`);
    }
    // 服务器把我们带到了别的地址（仓库改名、换主机）：后面的请求都跟着走。
    const at = response.url.indexOf("/info/refs");
    if (at > 0) this.base = response.url.slice(0, at).replace(/\/+$/, "");
    const type = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (type !== `application/x-${service}-advertisement`) {
      die(`'${anonymize(this.base)}' 不是智能 HTTP 的仓库（服务器回的是「${type || "没有内容类型"}」）。只提供静态文件的老式服务器这里连不上`);
    }
    const body = Buffer.from(await response.arrayBuffer());
    const packets = [...readPackets(body)];
    const first = packets[0];
    if (!first || first.flush) die("服务器的应答不对：第一包应该是服务名");
    if (first.text.startsWith("ERR ")) die(`服务器报错：${first.text.slice(4)}`);
    if (first.text === "version 2") {
      this.discovery = { service, version: 2, body, refs: [], objectFormat: "sha1" };
      return this.discovery;
    }
    if (first.text !== `# service=${service}`) die(`服务器的应答不对：第一包是「${first.text.slice(0, 60)}」`);
    let start = 1;
    while (start < packets.length && !packets[start].flush) start++;
    // 服务名之后、到结尾的引用清单原样留着：等一下起 fetch-pack / send-pack 时要先把它交给它们。
    const advertisement = body.subarray(packets[start].pos);
    const refs = [];
    let capabilities = "";
    for (const packet of packets.slice(start + 1)) {
      if (packet.flush) break;
      if (packet.text.startsWith("ERR ")) die(`服务器报错：${packet.text.slice(4)}`);
      // 一行的样子：<对象号> <引用名>[\0<能力清单>]；「shallow <对象号>」「unavailable …」不用转给 git。
      const match = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) ([^\0\n]+)(?:\0([^\n]*))?/.exec(packet.text);
      if (!match) continue;
      const [, oid, name, caps] = match;
      if (name.endsWith("^{}")) continue; // 带注释标签指向的那个提交，git 自己会解析
      if (!capabilities) capabilities = caps || "";
      refs.push({ oid, name, symref: null });
    }
    const head = refs.find((ref) => ref.name === "HEAD");
    const symref = capabilities.split(" ").find((item) => item.startsWith("symref=HEAD:"));
    if (head && symref) head.symref = symref.slice("symref=HEAD:".length);
    const format = capabilities.split(" ").find((item) => item.startsWith("object-format="));
    this.discovery = { service, version: 0, body: advertisement, refs, objectFormat: format ? format.slice(14) : "sha1" };
    return this.discovery;
  }

  /** `list`：把引用按远端助手协议打给 git。 */
  async list(forPush) {
    const discovery = await this.discover(forPush ? "git-receive-pack" : "git-upload-pack");
    if (discovery.version === 2) {
      // 新协议下拿到的是能力清单而不是引用：git 这时走的是 stateless-connect，不会来要这个。真来了就给空的。
      process.stdout.write("\n");
      return;
    }
    let out = this.objectFormatRequested ? `:object-format ${discovery.objectFormat}\n` : "";
    for (const ref of discovery.refs) out += ref.symref ? `@${ref.symref} ${ref.name}\n` : `${ref.oid} ${ref.name}\n`;
    process.stdout.write(`${out}\n`);
  }

  /**
   * 一问一答的主体：从 source 读一个请求 → POST → 应答原样写进 sink。直到 source 没有更多请求。
   * 一次 HTTP 应答就是一个完整的回答，所以写完应答就回去读下一个请求，不用自己找应答的结尾。
   * 返回收尾的普通文字（没有就是 null）。网络出错时抛 RpcFailed。
   */
  async rpc(service, version, source, sink, stripOuter, responseEnd = false) {
    const headers = this.headers({
      "Content-Type": `application/x-${service}-request`,
      Accept: `application/x-${service}-result`,
      ...(version ? { "Git-Protocol": `version=${version}` } : {}),
    });
    for (;;) {
      const next = await nextRequest(source, stripOuter);
      trace(`rpc ${service}：${next ? (next.trailing ? "收到收尾的文字" : "收到一个请求") : "没有更多请求了"}`);
      if (!next) return null;
      if (next.trailing) return next.trailing;
      const response = await this.request(`${this.base}/${service}`, {
        method: "POST",
        headers,
        body: next.stream,
        duplex: "half",
      });
      const ok = response.status === 200 && (response.headers.get("content-type") || "").startsWith(`application/x-${service}-result`);
      if (!ok) {
        await Remote.showRemoteMessage(response);
        process.stderr.write(`error: RPC failed; ${statusText(response.status)}\n`);
        next.stream.destroy();
        throw new RpcFailed();
      }
      trace(`rpc ${service}：应答 HTTP ${response.status}，开始转过去`);
      await pipe(Readable.fromWeb(response.body), sink);
      trace(`rpc ${service}：应答转完了`);
      // 新协议的「一问一答」：每份应答后面要写一个「本次应答结束」（0002），对面才知道可以发下一个请求
      // （git 自带的 remote-curl 在 stateless_connect 模式下调 packet_response_end 做的是同一件事）。
      if (responseEnd) sink.write(RESPONSE_END_PKT);
    }
  }

  /** 新协议（v2）的拉取：git 自己跑 fetch-pack，我们当一根管子。服务器不是 v2 就让 git 退回旧办法。 */
  async statelessConnect(service, input) {
    const discovery = await this.discover(service === "git-upload-archive" ? "git-upload-pack" : service);
    if (discovery.version !== 2) return false;
    process.stdout.write("\n");
    // 把刚才拿到的能力清单原样交给 git（它从这里知道服务器会什么）。
    process.stdout.write(discovery.body);
    const trailing = await this.rpc(service, discovery.version, input, process.stdout, false, true);
    if (trailing && trailing.length) process.stdout.write(trailing);
    return true;
  }

  /**
   * 旧办法（v0）：起 git 自己的 fetch-pack / send-pack（无状态模式），它和服务器说话，我们替它跑网络。
   * 它先要从我们这里拿到两样东西：要处理的清单（preamble），和服务器上现有的引用（advertisement）——
   * 这两个程序自己不去列引用，是 remote-curl 列好了转给它们的。
   * 它剩下的输出（推送每个引用的结果、拉取结束时的 lock 文件名）原样交给 git。
   */
  async withDriver(service, version, args, preamble, advertisement) {
    const child = spawn("git", args, { stdio: ["pipe", "pipe", "inherit"] });
    // 「它退出了」这件事在起进程的这一刻就登记好：等到后面才去登记的话，它可能早就退了，那就永远等不到。
    const closed = once(child, "close");
    child.stdin.on("error", () => {});
    child.once("error", (error) => die(`起不了 git ${args[0]}：${error.message}`));
    child.stdin.write(preamble);
    child.stdin.write(advertisement);
    const source = new ByteSource(child.stdout);
    let failed = false;
    let trailing = EMPTY;
    try {
      const rest = await this.rpc(service, version, source, child.stdin, true);
      if (rest) trailing = rest;
    } catch (error) {
      if (!(error instanceof RpcFailed)) throw error;
      failed = true;
    }
    // 没有应答可等了就让它收工；它剩下的输出照旧交给 git。
    if (failed) child.stdin.end();
    const parts = [trailing];
    for (;;) {
      const { value, done } = await source.next();
      if (done) break;
      if (value.length) parts.push(value);
    }
    trace(`${args[0]} 的输出读完了（收尾 ${trailing.length} 字节，其余 ${parts.length - 1} 块），等它退出`);
    const [code] = await closed;
    trace(`${args[0]} 退出了，退出码 ${code}`);
    if (trailing.length || parts.length > 1) {
      trace(`${args[0]} 的收尾输出 ${Buffer.concat(parts).length} 字节：${Buffer.concat(parts).toString().slice(0, 200).replace(/\n/g, " | ")}`);
      process.stdout.write(Buffer.concat(parts));
    }
    return !failed && code === 0;
  }

  /** 旧协议下的拉取（参数照 remote-curl 的 fetch_git）。 */
  async fetchRefs(refs) {
    const discovery = await this.discover("git-upload-pack");
    const args = ["fetch-pack", "--stateless-rpc", "--stdin", "--lock-pack"];
    if (options.followtags) args.push("--include-tag");
    if (options.thin) args.push("--thin");
    if (options.verbosity >= 3) args.push("-v", "-v");
    if (options.checkConnectivity) args.push("--check-self-contained-and-connected");
    if (options.cloning) args.push("--cloning");
    if (options.updateShallow) args.push("--update-shallow");
    if (!options.progress) args.push("--no-progress");
    if (options.depth) args.push(`--depth=${options.depth}`);
    if (options.deepenSince) args.push(`--shallow-since=${options.deepenSince}`);
    for (const item of options.deepenNot) args.push(`--shallow-exclude=${item}`);
    if (options.deepenRelative && options.depth) args.push("--deepen-relative");
    if (options.fromPromisor) args.push("--from-promisor");
    if (options.refetch) args.push("--refetch");
    if (options.filter) args.push(`--filter=${options.filter}`);
    args.push(this.base);
    const preamble = Buffer.concat([...refs.map((ref) => pktLine(`${ref.oid} ${ref.name}\n`)), FLUSH_PKT]);
    return this.withDriver("git-upload-pack", discovery.version, args, preamble, discovery.body);
  }

  /** 推送（参数照 remote-curl 的 push_git）。 */
  async pushRefs(specs) {
    const discovery = await this.discover("git-receive-pack");
    const args = ["send-pack", "--stateless-rpc", "--helper-status"];
    if (options.thin) args.push("--thin");
    if (options.dryRun) args.push("--dry-run");
    if (options.pushCert === "always") args.push("--signed=yes");
    else if (options.pushCert === "if-asked") args.push("--signed=if-asked");
    if (options.atomic) args.push("--atomic");
    if (options.verbosity === 0) args.push("--quiet");
    else if (options.verbosity > 1) args.push("--verbose");
    for (const item of options.pushOptions) args.push(`--push-option=${item}`);
    args.push(options.progress ? "--progress" : "--no-progress");
    args.push(...options.cas);
    args.push(this.base);
    if (options.forceIfIncludes) args.push("--force-if-includes");
    args.push("--stdin");
    trace(`push：${specs.length} 个引用：${specs.join(" / ")}；${options.atomic ? "原子推送" : "普通推送"}`);
    const preamble = Buffer.concat([...specs.map((spec) => pktLine(`${spec}\n`)), FLUSH_PKT]);
    return this.withDriver("git-receive-pack", discovery.version, args, preamble, discovery.body);
  }
}

/** 返回 true 是认了，false 是不认识，字符串是值不对。 */
function setOption(name, value) {
  const bool = boolean(value);
  switch (name) {
    case "verbosity":
      if (!/^-?\d+$/.test(value)) return "invalid";
      options.verbosity = Number(value);
      return true;
    case "progress":
    case "deepen-relative":
    case "followtags":
    case "dry-run":
    case "check-connectivity":
    case "cloning":
    case "update-shallow":
    case "atomic":
    case "force-if-includes":
    case "from-promisor":
    case "refetch":
      if (bool === null) return "invalid";
      options[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = bool;
      return true;
    case "depth":
      if (!/^\d+$/.test(value)) return "invalid";
      options.depth = Number(value);
      return true;
    case "deepen-since":
      options.deepenSince = value;
      return true;
    case "deepen-not":
      options.deepenNot.push(value);
      return true;
    case "cas":
      options.cas.push(`--force-with-lease=${unquote(value)}`);
      return true;
    case "pushcert":
      if (value === "true") options.pushCert = "always";
      else if (value === "if-asked") options.pushCert = "if-asked";
      else if (value === "false") options.pushCert = "never";
      else return "invalid";
      return true;
    case "push-option":
      options.pushOptions.push(unquote(value));
      return true;
    case "filter":
      options.filter = value;
      return true;
    case "object-format":
      if (value !== "true") return "invalid";
      remote.objectFormatRequested = true;
      return true;
    case "servpath":
    case "family":
      // 认下但用不上：servpath 是「换一个服务端程序」的意思，HTTP 做不到；family 是 IPv4 / IPv6 的偏好。
      warn(name === "servpath" ? "setting remote service path not supported by protocol" : "address family preference is not supported, ignored");
      return true;
    case "thin":
      if (bool === null) return "invalid";
      options.thin = bool;
      return true;
    default:
      return false;
  }
}

const remote = new Remote(remoteUrl, `git/${gitVersion()}`);

/** 读 git 发来的一批行（每行都是「<命令> <参数>」），到空行为止。第一行就是触发命令的那一行。 */
async function readBatch(input, first) {
  const items = [first];
  for (;;) {
    const line = await input.readLine();
    if (line === null || line === "") break;
    items.push(line);
  }
  return items;
}

async function main() {
  const input = new ByteSource(process.stdin);
  for (;;) {
    const line = await input.readLine();
    trace(`收到命令：${line === null ? "（流结束）" : JSON.stringify(line.length > 80 ? line.slice(0, 80) + "…" : line)}`);
    if (line === null) return 0;
    if (line === "") break;
    const space = line.indexOf(" ");
    const command = space < 0 ? line : line.slice(0, space);
    const arg = space < 0 ? "" : line.slice(space + 1);
    if (command === "capabilities") {
      // 不报 stateless-connect：新协议（v2）在真机上出过一次「握手完就无声退出」，而旧协议这条路在手机上验得最透
      // （推送本来就只有旧协议）。少一条路，少一类跑不起来的方式。
      process.stdout.write("fetch\noption\npush\ncheck-connectivity\nobject-format\n\n");
    } else if (command === "option") {
      const at = arg.indexOf(" ");
      const name = at < 0 ? arg : arg.slice(0, at);
      const value = at < 0 ? "true" : arg.slice(at + 1);
      const result = setOption(name, value);
      process.stdout.write(result === true ? "ok\n" : result === false ? "unsupported\n" : "error invalid value\n");
    } else if (command === "list") {
      await remote.list(arg.includes("for-push"));
    } else if (command === "stateless-connect") {
      // 退回旧办法时 git 会换个命令再来（和 remote-curl 一样：回 fallback 然后收工）。
      await remote.statelessConnect(arg, input);
      return 0;
    } else if (command === "fetch") {
      const specs = (await readBatch(input, `fetch ${arg}`)).map((item) => {
        const match = /^fetch ([0-9a-f]+) ?(.*)$/.exec(item);
        if (!match) die(`协议不对：应该是「fetch <对象号> <引用名>」，收到的是「${item}」`);
        return { oid: match[1], name: match[2] };
      });
      if (!(await remote.fetchRefs(specs))) return 128;
      process.stdout.write("\n");
    } else if (command === "push") {
      // 和 fetch 一样：后面每一行都带着 push 这个词（remote-curl 的 parse_push 也是每行都去掉它）。
      const specs = (await readBatch(input, `push ${arg}`)).map((item) => {
        const match = /^push (.+)$/.exec(item);
        if (!match) die(`协议不对：应该是「push <引用>」，收到的是「${item}」`);
        return match[1];
      });
      const ok = await remote.pushRefs(specs);
      trace(`push 结束，${ok ? "成功" : "失败"}`);
      process.stdout.write("\n");
      if (!ok) return 128;
    } else if (command === "get") {
      die("这个远端助手只支持智能 HTTP 的仓库，不提供下载单个文件（老式服务器才用到）");
    } else {
      die(`这个远端助手不认识命令「${command}」`);
    }
  }
  return 0;
}

/**
 * 退出。先把标准输出的缓冲冲干净：直接 process.exit 会把还没写出去的那一截（包的尾巴、应答结束的标记）丢掉，
 * 对面看到的就是「读到一半断了」（真机上和开发机上都可能，包越大越容易）。
 */
function finish(code) {
  // 空写一次，回调在它之前写的东西都交给系统之后才触发。
  process.stdout.write("", () => {
    process.exitCode = code;
  });
  // 输入端没有用了：断开它，别让事件循环为了等它一直挂着。
  process.stdin.destroy();
  setTimeout(() => process.exit(code), 2000).unref();
}

main()
  .then((code) => finish(code))
  .catch((error) => {
    process.stderr.write(`fatal: git-remote-https：${error && error.message ? error.message : error}\n`);
    finish(128);
  });
