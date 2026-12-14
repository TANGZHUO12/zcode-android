#!/usr/bin/env node
// 无线调试的端到端测试：一边是我们真正的工具层（engine/adbwifi/server.mjs → tools.mjs → lib/），
// 另一边是一个用 Node 写的「假安卓设备」。两边都只监听 127.0.0.1 的随机端口，不联网、不碰真机。
//
//   node tools/test-adbw-fake-adbd.mjs
//
// 假设备做的事（对照 AOSP 的 adbd，只实现测试要用的部分）：
//   - 配对端口：TLS 1.3，双方出示证书；当 SPAKE2 的 bob；校验配对码；记下客户端证书的公钥指纹；
//     回设备 GUID；配对成功后关闭配对窗口（配对端口消失）。
//   - 调试端口：先明文 CNXN → STLS → 等客户端的 STLS → TLS 1.3 → 再 CNXN；
//     握手时检查客户端证书的公钥指纹是不是配对时记下的那把（不是就 reset，和真机一样）。
//   - 在 TLS 里响应 shell: / exec: / sync: 的 OPEN / OKAY / WRTE / CLSE；
//     sync 只实现 SEND（推文件）和 RECV（拉文件）。
//   - shell: 输出用 \r\n（有终端），exec: 输出用 \n；退出码标记按工具层追加的格式返回。
//
// 假设备这个类（FakeDevice）也给 tools/adbw-fake-device.mjs 用：在开发机上单独起一个，给设备上验配对和连接。
//
// 跑一遍要验证：没配对时六个工具都不干活 → 设置页里配对（地址、配对码）并自动连上 → 配对码不对只试一次 →
// 连接复用 → 执行命令（含退出码、中文）→ 推文件 → 拉文件 → 装 APK → 命令底线不把灾难命令发出去 →
// 对方重开无线调试（端口变了）自己重新找 → 忘掉之后停用、重新配对换钥匙 → 记录存不下时不把配对说成失败。
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import tls from "node:tls";
import { newIdentity } from "../engine/adbwifi/lib/identity.mjs";
import * as spake2 from "../engine/adbwifi/lib/spake2.mjs";
import {
  A_CNXN, A_STLS, A_OPEN, A_OKAY, A_WRTE, A_CLSE,
  A_VERSION, A_STLS_VERSION, message,
} from "../engine/adbwifi/lib/adbw.mjs";
import { createAdbwServer, TOOL_NAMES } from "../engine/adbwifi/server.mjs";
import { borrowPathRules } from "../engine/path-judge.mjs";

const TLS13 = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" };
const EXIT_MARKER = "__ZCODE_ADBW_EXIT__";
const CHUNK = 64 * 1024;

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
/** ADBW_TEST_DEBUG=1 时把假设备收到的服务名和 sync 消息打出来（排查测试用，平时不输出）。 */
const debug = process.env.ADBW_TEST_DEBUG === "1" ? (...args) => console.error("[fake]", ...args) : () => {};

function listen(server, port = 0) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", onError);
      resolveListen(server.address().port);
    });
  });
}

/**
 * 调试端口要落在工具会扫的那一段里（真机上是 30000–49999）。测试里只扫下面这 41 个端口：
 * 扫两万个在电脑上太慢，而这里要验的只是「上次的端口连不上时，自己重新找得到」。
 */
const SCAN_FROM = 30000;
const SCAN_TO = 30040;
const FAST_SCAN = { from: SCAN_FROM, to: SCAN_TO, concurrency: 16, probeTimeoutMs: 200 };

/** 随机试，撞上占用就换一个。 */
async function listenInRange(server, from = SCAN_FROM, to = SCAN_TO, attempts = 80) {
  for (let i = 0; i < attempts; i++) {
    const port = from + Math.floor(Math.random() * (to - from + 1));
    try {
      return await listen(server, port);
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error(`${from}–${to} 里找不到空闲端口`);
}

/** 把 socket 的字节流变成「正好读 n 个字节」，和 lib/adbw.mjs 里的 reader 同一个思路。 */
function byteReader(socket) {
  let buffer = Buffer.alloc(0);
  const pending = [];
  const flush = () => {
    while (pending.length && buffer.length >= pending[0].n) {
      const waiter = pending.shift();
      const out = buffer.subarray(0, waiter.n);
      buffer = buffer.subarray(waiter.n);
      waiter.resolve(out);
    }
  };
  const fail = (error) => {
    while (pending.length) pending.shift().reject(error);
  };
  const onData = (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    flush();
  };
  const onError = (error) => fail(error);
  const onClose = () => fail(new Error("连接被关闭"));
  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);
  return {
    read: (n) => new Promise((resolveRead, rejectRead) => {
      pending.push({ n, resolve: resolveRead, reject: rejectRead });
      flush();
    }),
    detach() {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      return buffer.length;
    },
  };
}

async function readAdbMessage(r, what) {
  const header = await r.read(24);
  const command = header.readUInt32LE(0);
  const magic = header.readUInt32LE(20);
  if (magic !== ((command ^ 0xffffffff) >>> 0)) throw new Error(`${what}：校验不对`);
  const length = header.readUInt32LE(12);
  if (length > 1024 * 1024) throw new Error(`${what}：包太大`);
  const data = length ? await r.read(length) : Buffer.alloc(0);
  return { command, arg0: header.readUInt32LE(4), arg1: header.readUInt32LE(8), data };
}

/**
 * 明文阶段在「暂停模式」下正好读 n 个字节：不能像 byteReader 那样把 socket 里的数据全吸走——
 * 客户端回完 STLS 会立刻发 TLS ClientHello，这些字节必须留给后面的 TLSSocket。
 */
async function readExactPaused(socket, n) {
  const chunks = [];
  let total = 0;
  while (total < n) {
    const chunk = socket.read(n - total);
    if (chunk) {
      chunks.push(chunk);
      total += chunk.length;
      continue;
    }
    await new Promise((resolveReadable) => {
      const onReadable = () => {
        socket.removeListener("readable", onReadable);
        resolveReadable();
      };
      socket.once("readable", onReadable);
      // 数据可能刚好在 read() 返回 null 和挂监听之间到达
      if (socket.readableLength > 0) {
        socket.removeListener("readable", onReadable);
        resolveReadable();
      }
    });
  }
  return Buffer.concat(chunks);
}

async function readAdbMessagePaused(socket, what) {
  const header = await readExactPaused(socket, 24);
  const command = header.readUInt32LE(0);
  const magic = header.readUInt32LE(20);
  if (magic !== ((command ^ 0xffffffff) >>> 0)) throw new Error(`${what}：校验不对`);
  const length = header.readUInt32LE(12);
  if (length > 1024 * 1024) throw new Error(`${what}：包太大`);
  const data = length ? await readExactPaused(socket, length) : Buffer.alloc(0);
  return { command, arg0: header.readUInt32LE(4), arg1: header.readUInt32LE(8), data };
}

const syncHead = (tag, size) => {
  const b = Buffer.alloc(8);
  b.write(tag, 0, 4, "latin1");
  b.writeUInt32LE(size >>> 0, 4);
  return b;
};

const packet = (type, data) => {
  const head = Buffer.alloc(6);
  head[0] = 1;
  head[1] = type;
  head.writeUInt32BE(data.length, 2);
  return Buffer.concat([head, data]);
};

export class FakeDevice {
  constructor({ code = "123456", guid = "FAKE-GUID-0001", model = "FakePhone" } = {}) {
    this.code = code;
    this.guid = guid;
    this.model = model;
    this.identity = newIdentity("fake-adbd");
    this.files = new Map();
    this.pairingConnections = 0;
    this.debugConnections = 0;
    this.opens = [];
    this.pairedKeyId = "";
    this.installed = "";
    this.failInstall = false;
    this.pairServer = null;
    this.debugServer = null;
    this.channels = new Map();
    this.sockets = new Set();
    this.pairingClosed = false;
  }

  async listenPairing() {
    // 每打开一次配对窗口都是一个新窗口：上一次关窗口留下的标记要清掉，不然这次关不掉（收尾时端口还占着）。
    this.pairingClosed = false;
    this.pairServer = tls.createServer(
      {
        cert: this.identity.certPem,
        key: this.identity.privateKeyPem,
        requestCert: true,
        rejectUnauthorized: false,
        ...TLS13,
      },
      (socket) => {
        this.pairingConnections += 1;
        this.track(socket);
        socket.on("error", () => {});
        this.onPairing(socket).catch(() => socket.destroy()).finally(() => this.closePairing());
      },
    );
    this.pairServer.on("tlsClientError", () => {});
    return listen(this.pairServer, 0);
  }

  async listenDebug() {
    this.debugServer = net.createServer((socket) => {
      this.debugConnections += 1;
      this.track(socket);
      socket.on("error", () => {});
      this.onDebug(socket).catch((error) => {
        // 扫描时会被连上再断开，这类「连接被关闭」是正常的；只有打开 ADBW_TEST_DEBUG 才打出来
        debug(`调试端口断开：${error && error.message ? error.message : error}`);
        socket.destroy();
      });
    });
    return listenInRange(this.debugServer);
  }

  track(socket) {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
  }

  closePairing() {
    if (this.pairingClosed || !this.pairServer) return;
    this.pairingClosed = true;
    try {
      this.pairServer.close();
    } catch {
      // 已经关了
    }
  }

  /** 配对窗口：TLS 1.3 里当 bob，用 6 位配对码 + 握手导出材料算 SPAKE2 密码。 */
  async onPairing(socket) {
    const r = byteReader(socket);
    const password = Buffer.concat([Buffer.from(this.code, "utf8"), socket.exportKeyingMaterial(64, "adb-label\0")]);
    const state = spake2.start(password, false);

    const first = await r.read(6);
    assert.equal(first[0], 1);
    assert.equal(first[1], 0, "客户端应该先发 SPAKE2 消息");
    const theirMsg = await r.read(first.readUInt32BE(2));
    assert.equal(theirMsg.length, 32);
    socket.write(packet(0, state.msg));

    const keyMaterial = spake2.finish(state, theirMsg);
    const aesKey = Buffer.from(hkdfSync("sha256", keyMaterial, Buffer.alloc(0), Buffer.from("adb pairing_auth aes-128-gcm key"), 16));

    const second = await r.read(6);
    assert.equal(second[1], 1, "客户端第二步应该发自己的信息");
    const sealed = await r.read(second.readUInt32BE(2));
    const dec = createDecipheriv("aes-128-gcm", aesKey, Buffer.alloc(12));
    dec.setAuthTag(sealed.subarray(sealed.length - 16));
    const info = Buffer.concat([dec.update(sealed.subarray(0, sealed.length - 16)), dec.final()]);
    assert.equal(info.length, 8192);
    assert.equal(info[0], 0, "客户端发的是 adb 格式公钥");
    const publicKey = info.subarray(1).toString("utf8").replace(/\0.*$/s, "");
    assert.match(publicKey, /^[A-Za-z0-9+/=]{600,} /);

    // 设备记下这把钥匙：TLS 客户端证书公钥的指纹（和设备「已配对的钥匙」名单里的写法一致）
    const peer = socket.getPeerCertificate();
    this.pairedKeyId = String((peer && peer.fingerprint256) || "").replace(/:/g, "").toUpperCase();
    assert.match(this.pairedKeyId, /^[0-9A-F]{64}$/);

    const mine = Buffer.alloc(8192);
    mine[0] = 1; // 设备 GUID
    Buffer.from(`${this.guid}\0`, "utf8").copy(mine, 1);
    const enc = createCipheriv("aes-128-gcm", aesKey, Buffer.alloc(12));
    socket.write(packet(1, Buffer.concat([enc.update(mine), enc.final(), enc.getAuthTag()])));
    socket.end();
  }

  /** 调试端口：明文 CNXN → STLS → TLS → 加密的 CNXN，然后进消息循环。 */
  async onDebug(raw) {
    raw.setNoDelay(true);
    raw.pause();
    const hello = await readAdbMessagePaused(raw, "明文连接");
    assert.equal(hello.command, A_CNXN, "客户端应该先发明文 CNXN");
    raw.write(message(A_STLS, A_STLS_VERSION, 0));
    const stls = await readAdbMessagePaused(raw, "明文连接");
    assert.equal(stls.command, A_STLS, "客户端应该回一条 STLS");
    // 不检查、也不丢弃 raw 里多读的字节：客户端紧接着发的 TLS ClientHello 还在里面，交给 TLSSocket。

    const secureContext = tls.createSecureContext({ cert: this.identity.certPem, key: this.identity.privateKeyPem });
    const secure = new tls.TLSSocket(raw, {
      isServer: true,
      secureContext,
      requestCert: true,
      rejectUnauthorized: false,
      ...TLS13,
    });
    this.track(secure);
    secure.on("error", () => {});
    await new Promise((resolveSecure, rejectSecure) => {
      const done = () => resolveSecure();
      secure.once("secure", done);
      secure.once("secureConnect", done);
      secure.once("error", rejectSecure);
    });
    const peer = secure.getPeerCertificate();
    const peerId = String((peer && peer.fingerprint256) || "").replace(/:/g, "").toUpperCase();
    // 和真机一样：没配对过的钥匙直接断开，一个字节都不回
    if (!this.pairedKeyId || peerId !== this.pairedKeyId) {
      secure.destroy();
      return;
    }
    // 和真机（adbd）一样：TLS 握手成功后**由设备主动在加密通道里重新发 CNXN**，客户端只等着收
    // （《经验总结》4.1 规矩 3、坑 #9：客户端握手后再发一次，设备会把它当成新连接）。
    const r = byteReader(secure);
    secure.write(message(A_CNXN, A_VERSION, 256 * 1024, Buffer.from(`device::ro.product.name=fake;ro.product.model=${this.model};features=cmd,stat_v2,ls_v2\0`)))

    for (;;) {
      const pkt = await readAdbMessage(r, "通信");
      await this.onPacket(secure, pkt);
    }
  }

  async onPacket(socket, pkt) {
    if (pkt.command === A_OPEN) {
      const service = pkt.data.toString("utf8").replace(/\0$/, "");
      this.opens.push(service);
      debug("OPEN", service.slice(0, 80));
      const channel = { id: pkt.arg0, service, buffer: Buffer.alloc(0), sending: null, closedByServer: false };
      this.channels.set(channel.id, channel);
      socket.write(message(A_OKAY, channel.id, channel.id));
      if (service.startsWith("shell:") || service.startsWith("exec:")) {
        setImmediate(() => this.respondCommand(socket, channel));
      } else if (service === "sync:") {
        // 等 WRTE 里的 SEND / RECV
      } else {
        socket.write(message(A_CLSE, channel.id, channel.id));
      }
      return;
    }
    const channel = this.channels.get(pkt.arg1);
    if (pkt.command === A_WRTE) {
      // 收到数据要回 OKAY（流控），然后处理负载
      socket.write(message(A_OKAY, pkt.arg1, pkt.arg1));
      if (!channel) return;
      if (channel.service === "sync:") {
        channel.buffer = Buffer.concat([channel.buffer, pkt.data]);
        this.processSync(socket, channel);
      }
      return;
    }
    if (pkt.command === A_CLSE) {
      if (channel) this.channels.delete(pkt.arg1);
      if (!channel || !channel.closedByServer) socket.write(message(A_CLSE, pkt.arg1, pkt.arg1));
    }
  }

  respondCommand(socket, channel) {
    const mode = channel.service.startsWith("shell:") ? "shell" : "exec";
    const command = channel.service.slice(mode.length + 1);
    const { out, code } = this.run(command, mode);
    const payload = Buffer.from(out, "utf8");
    if (payload.length) socket.write(message(A_WRTE, channel.id, channel.id, payload));
    socket.write(message(A_CLSE, channel.id, channel.id));
    channel.closedByServer = true;
  }

  /** 极简的「设备上的 shell」：只认测试用到的几条命令。 */
  run(command, mode) {
    const nl = mode === "shell" ? "\r\n" : "\n";
    let out = "";
    let code = 0;
    for (const rawLine of command.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      // 工具层追加的两行
      if (line.startsWith(`echo ${EXIT_MARKER}$`)) {
        out += `${EXIT_MARKER}${code}${nl}`;
        continue;
      }
      if (/^__zcode_adbw_rc=\$\?$/.test(line)) continue;
      if (line.startsWith("echo ")) {
        out += `${line.slice(5)}${nl}`;
        continue;
      }
      if (line === "id -u") {
        out += `2000${nl}`;
        continue;
      }
      if (line === "getprop ro.product.model") {
        out += `${this.model}${nl}`;
        continue;
      }
      if (line === "pwd") {
        out += `/${nl}`;
        continue;
      }
      if (line === "true") {
        code = 0;
        continue;
      }
      if (line === "false") {
        code = 1;
        continue;
      }
      if (line.startsWith("pm install -r ")) {
        const path = line.slice("pm install -r ".length).replace(/'/g, "").trim();
        if (this.failInstall) {
          out += `Failure [INSTALL_FAILED_TEST]${nl}`;
          code = 1;
        } else {
          out += `Success${nl}`;
          this.installed = path;
        }
        continue;
      }
      if (line.startsWith("rm -f ")) {
        const path = line.slice("rm -f ".length).replace(/'/g, "").trim();
        this.files.delete(path);
        continue;
      }
      if (line.startsWith("cat ")) {
        const path = line.slice(4).replace(/'/g, "").trim();
        const file = this.files.get(path);
        if (file) out += file.data.toString("utf8");
        continue;
      }
      // 其它命令当作成功、没有输出
    }
    return { out, code };
  }

  processSync(socket, channel) {
    for (;;) {
      if (channel.buffer.length < 8) return;
      const tag = channel.buffer.toString("latin1", 0, 4);
      const size = channel.buffer.readUInt32LE(4);
      // 推文件的 DONE 里，长度字段是文件的修改时间，后面没有负载（file_sync_service.cpp）。
      if (tag === "DONE") {
        channel.buffer = channel.buffer.subarray(8);
        debug("SYNC DONE", size);
        if (channel.sending) {
          this.files.set(channel.sending.path, {
            data: Buffer.concat(channel.sending.chunks),
            mode: channel.sending.mode,
          });
          channel.sending = null;
          socket.write(message(A_WRTE, channel.id, channel.id, syncHead("OKAY", 0)));
        }
        continue;
      }
      if (channel.buffer.length < 8 + size) return;
      const payload = channel.buffer.subarray(8, 8 + size);
      channel.buffer = channel.buffer.subarray(8 + size);
      debug("SYNC", tag, size);
      if (tag === "SEND") {
        const spec = payload.toString("utf8");
        const at = spec.lastIndexOf(",");
        channel.sending = { path: spec.slice(0, at), mode: spec.slice(at + 1), chunks: [] };
      } else if (tag === "DATA") {
        if (channel.sending) channel.sending.chunks.push(Buffer.from(payload));
      } else if (tag === "RECV") {
        const path = payload.toString("utf8");
        const file = this.files.get(path);
        if (!file) {
          const why = Buffer.from(`No such file or directory: ${path}`, "utf8");
          socket.write(message(A_WRTE, channel.id, channel.id, Buffer.concat([syncHead("FAIL", why.length), why])));
        } else {
          for (let offset = 0; offset < file.data.length; offset += CHUNK) {
            const part = file.data.subarray(offset, offset + CHUNK);
            socket.write(message(A_WRTE, channel.id, channel.id, Buffer.concat([syncHead("DATA", part.length), part])));
          }
          socket.write(message(A_WRTE, channel.id, channel.id, syncHead("DONE", 0)));
        }
      }
    }
  }

  close() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.closePairing();
    try {
      this.debugServer?.close();
    } catch {
      // 已经关了
    }
  }
}

// ── 跑 ──────────────────────────────────────────────────────────────────────
async function runEndToEnd() {
const root = mkdtempSync(join(tmpdir(), "zcode-adbw-e2e-"));
const home = join(root, "home");
// 1.6.8 起 push / pull / install 的本机路径要过范围判定（和媒体桥同一个判定）：测试文件放在一个「工作区」里。
const appDir = join(root, "app");
const workspace = join(appDir, "files/home/.zcode/workspace/ws-1");
mkdirSync(workspace, { recursive: true });
const pathRules = borrowPathRules({
  engineDir: resolve(import.meta.dirname, "..", "engine"),
  env: { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: join(appDir, "files/home"), TMPDIR: join(appDir, "cache/tmp") },
});
if (!pathRules.rules) throw new Error(`本机路径的判定函数没借出来：${pathRules.error}`);
let passed = 0;
const check = (name, ok, extra = "") => {
  if (ok) {
    passed += 1;
    return;
  }
  console.error(`失败  ${name}${extra ? `  ${extra}` : ""}`);
  process.exit(1);
};
const say = (label, outcome) => {
  if (outcome.isError) {
    console.error(`失败  ${label}：${outcome.text}`);
    process.exit(1);
  }
};
/** 设置页的「配对」：失败时拿到的是错误文字，成功时拿到 { device, warning }。 */
const pairAttempt = async (input) => server.pair(input).then(
  (result) => ({ ok: true, ...result }),
  (error) => ({ ok: false, error: error.message }),
);

const device = new FakeDevice({ code: "123456", guid: "FAKE-GUID-0001", model: "FakePhone 1" });
const other = new FakeDevice({ code: "654321", guid: "FAKE-GUID-0002", model: "FakePhone 2" });
const permissions = [];
let server;

try {
  const pairPort = await device.listenPairing();
  let debugPort = await device.listenDebug();
  check("假设备起在 127.0.0.1 的回环端口上", pairPort > 0 && debugPort >= 30000 && debugPort <= 49999, `配对 ${pairPort}，调试 ${debugPort}`);
  const otherPairPort = await other.listenPairing();

  server = createAdbwServer({
    home,
    log: () => {},
    scanOptions: FAST_SCAN,
    pathRules,
    checkPermission: async (request) => {
      permissions.push(request);
      return true;
    },
  });

  // 1) 没配对设备：六个工具都不干活，只告诉用户去设置里配；设备一下都没碰。
  for (const name of TOOL_NAMES) {
    const outcome = await server.callTool(name, { command: "echo hi", localPath: "x", remotePath: "y", apkPath: "z" });
    check(`没配对时 ${name} 被拒绝`, outcome.isError === true && /还没有配对设备/.test(outcome.text), outcome.text.slice(0, 80));
  }
  check("没配对时许可回调一次都没被问", permissions.length === 0);
  check("没配对时没有碰过设备", device.pairingConnections === 0 && device.debugConnections === 0);
  let status = await server.status();
  check("状态：没配对", status.configured === false && status.device === null);

  // 2) 设置页里配对（地址和端口、配对码）→ 自动找到调试端口并连上
  const paired = await pairAttempt({ host: "127.0.0.1", port: pairPort, code: "123456" });
  check("配对成功", paired.ok === true, JSON.stringify(paired));
  check("配对后连上并认出型号", paired.device && paired.device.model === "FakePhone 1" && paired.device.connected === true, JSON.stringify(paired.device));
  check("配对后记下了调试端口", paired.device && paired.device.port === debugPort);
  check("配对没有提醒", paired.warning === "", paired.warning);
  check("配对只连了一次", device.pairingConnections === 1);
  check("配对后设备端记下了这把钥匙", /^[0-9A-F]{64}$/.test(device.pairedKeyId));
  status = await server.status();
  check("状态：已配对、连着、钥匙正常", status.configured && status.connected && status.identityOk, JSON.stringify(status));

  // 3) 配对码不对：只试一次、不猜码；原来配的那台不受影响。
  const wrong = await pairAttempt({ host: "127.0.0.1", port: otherPairPort, code: "111111" });
  check("配对码不对时如实失败", wrong.ok === false && /配对码不对|重新打开/.test(wrong.error), String(wrong.error).slice(0, 120));
  check("配对码不对时只连一次（不重试）", other.pairingConnections === 1);
  check("报错里没有回显配对码", !String(wrong.error).includes("111111"));
  status = await server.status();
  check("配对失败不动原来那台", status.configured && status.device.model === "FakePhone 1", JSON.stringify(status.device));

  // 4) 显式连接：已经连着就复用，不新开一条
  const afterPair = device.debugConnections;
  const connected = await server.callTool("adbw_connect", {});
  say("连接", connected);
  check("连接成功并认出型号", connected.text.includes("FakePhone 1"));
  check("已经连着时连接不新开一条", device.debugConnections === afterPair, `连接数 ${device.debugConnections}`);
  const afterConnect = device.debugConnections;

  // 5) 执行命令：不用指定设备（只连一台）
  const shelled = await server.callTool("adbw_shell", { command: "echo 你好" });
  say("shell 模式执行命令", shelled);
  check("shell 输出中文正确、换行还原", shelled.text.includes("你好"));
  check("shell 退出码 0", shelled.text.includes("退出码 0"));

  const failed = await server.callTool("adbw_shell", { command: "false" });
  check("失败命令的退出码是 1", failed.text.includes("退出码 1"), failed.text);

  const model = await server.callTool("adbw_shell", { command: "getprop ro.product.model", mode: "exec" });
  say("exec 模式执行命令", model);
  check("exec 模式输出正确", model.text.includes("FakePhone 1"));
  check("命令复用同一条连接（没有每条重连）", device.debugConnections === afterConnect, `连接数 ${device.debugConnections}`);

  // 6) 命令底线：灾难命令一个字节都不发给设备
  const opensBefore = device.opens.length;
  const refused = await server.callTool("adbw_shell", { command: "rm -rf /" });
  check("灾难命令被命令底线拒绝", refused.isError === true && refused.text.startsWith("[命令底线]"), refused.text.slice(0, 80));
  check("灾难命令没有发给假设备", device.opens.length === opensBefore);

  // 7) 推文件、拉文件
  const payload = Buffer.alloc(150000);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;
  const localPath = join(workspace, "payload.bin");
  writeFileSync(localPath, payload);
  const pushed = await server.callTool("adbw_push", { localPath, remotePath: "payload.bin" });
  say("推文件", pushed);
  check("推送字节数对", pushed.text.includes(String(payload.length)));
  const remoteFile = device.files.get("/data/local/tmp/payload.bin");
  check("假设备收到完整内容", remoteFile && remoteFile.data.equals(payload));
  check("推送权限是 0644（带前导 0）", remoteFile && remoteFile.mode === "0644", remoteFile && remoteFile.mode);

  const pulledPath = join(workspace, "pulled.bin");
  const pulled = await server.callTool("adbw_pull", { remotePath: "/data/local/tmp/payload.bin", localPath: pulledPath });
  say("拉文件", pulled);
  check("拉回的内容逐字节一致", readFileSync(pulledPath).equals(payload));
  check("拉取字节数对", pulled.text.includes(String(payload.length)));

  const missingPath = join(workspace, "missing.bin");
  const missingPull = await server.callTool("adbw_pull", { remotePath: "no-such-file.bin", localPath: missingPath });
  check("拉不存在的文件如实报错", missingPull.isError === true && /拉取失败/.test(missingPull.text), missingPull.text);
  check("拉取失败不留本地文件（临时文件也清掉）", !existsSync(missingPath));

  // 8) 装 APK
  const apkPath = join(workspace, "fake-app.apk");
  writeFileSync(apkPath, Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(4096, 7)]));
  const installed = await server.callTool("adbw_install", { apkPath });
  check("安装调用成功", installed.isError === false, installed.text);
  check("pm install 的输出回来了", installed.text.includes("Success"));
  check("临时 APK 装在 /data/local/tmp", device.installed.startsWith("/data/local/tmp/zcode-install-"));
  check("装完删掉了临时文件", !device.files.has(device.installed));

  // 安装失败也要如实回报，并且把临时文件清掉
  device.failInstall = true;
  try {
    const failedInstall = await server.callTool("adbw_install", { apkPath });
    check("安装失败如实报错", failedInstall.isError === true && /安装失败|Failure/.test(failedInstall.text), failedInstall.text);
    const installOpen = [...device.opens].reverse().find((service) => service.startsWith("exec:pm install -r"));
    const tempPath = /'([^']+)'/.exec(installOpen || "")?.[1] || "";
    check("安装失败也删掉了临时文件", !!tempPath && device.opens.some((service) => service.startsWith("exec:rm -f") && service.includes(tempPath)));
  } finally {
    device.failInstall = false;
  }

  // 9) 设备列表
  const listed = await server.callTool("adbw_devices", {});
  say("设备列表", listed);
  check("列表里有型号和端口", listed.text.includes("FakePhone 1") && listed.text.includes(`:${debugPort}`));
  check("列表里有上次连上的时间", !listed.text.includes("还没连过"));

  // 10) 许可回调：每一次碰设备都被调用；设置页的配对不经过它（那是用户亲手做的）
  const actions = permissions.map((item) => item.action);
  for (const action of ["connect", "shell", "push", "pull", "install"]) {
    check(`许可回调收到 ${action}`, actions.includes(action), actions.join(","));
  }
  check("许可回调里没有配对", !actions.includes("pair"), actions.join(","));

  // 11) 对方重开了「无线调试」（调试端口变了）：下一条命令自己重新找端口，照常执行
  const oldIdentity = JSON.parse(readFileSync(join(home, "identity.json"), "utf8")).privateKeyPem;
  device.close();
  await delay(400);
  debugPort = await device.listenDebug();
  // 11b) 设置页里的「只连接」：配对码留空、地址填「无线调试」主页上的调试端口（用户 2026-12-11 晚在真机上要用的路径）。
  const relink = await pairAttempt({ host: "127.0.0.1", port: debugPort, code: "" });
  check(
    "配对码留空 + 调试端口：直接连上（不用重新配对）",
    relink.ok === true && relink.device && relink.device.connected === true && relink.device.port === debugPort,
    JSON.stringify(relink).slice(0, 200),
  );
  check("只连接不换本机钥匙", JSON.parse(readFileSync(join(home, "identity.json"), "utf8")).privateKeyPem === oldIdentity);
  const reopened = await server.callTool("adbw_shell", { command: "getprop ro.product.model", mode: "exec" });
  say("端口变了之后执行命令", reopened);
  check("端口变了也能执行", reopened.text.includes("FakePhone 1"));
  status = await server.status();
  check("记录换成了新的调试端口", status.device.port === debugPort, `${status.device.port} / ${debugPort}`);
  check("重开无线调试不换本机钥匙", JSON.parse(readFileSync(join(home, "identity.json"), "utf8")).privateKeyPem === oldIdentity);

  // 12) 忘掉：工具全部停用；本机钥匙**不换**（换钥匙会让对方设备记的那份作废，重新配对时对不上）
  server.forget();
  status = await server.status();
  check("忘掉之后状态是没配对", status.configured === false && status.device === null);
  const afterForget = await server.callTool("adbw_shell", { command: "id" });
  check("忘掉之后工具不干活", afterForget.isError === true && /还没有配对设备/.test(afterForget.text));
  check("忘掉不换本机钥匙", JSON.parse(readFileSync(join(home, "identity.json"), "utf8")).privateKeyPem === oldIdentity);
  const pairPortAgain = await device.listenPairing();
  const again = await pairAttempt({ host: "127.0.0.1", port: pairPortAgain, code: "123456" });
  check("忘掉之后能重新配对并连上", again.ok === true && again.device && again.device.connected === true, JSON.stringify(again));
  check("重新配对用的还是同一把钥匙", JSON.parse(readFileSync(join(home, "identity.json"), "utf8")).privateKeyPem === oldIdentity);

  // 13) 「协议成功」和「状态保存」分开（经验总结第 6 节第 10 条）：
  //     配对握手成功、但本机记录写不进去时，不能把配对回报成失败。
  const failHome = join(root, "home-statefail");
  mkdirSync(join(failHome, "devices.json"), { recursive: true }); // 让 devices.json 写成目录，必然失败
  const failServer = createAdbwServer({ home: failHome, log: () => {} });
  const third = new FakeDevice({ code: "111222", guid: "FAKE-GUID-0003", model: "FakePhone 3" });
  try {
    const thirdPort = await third.listenPairing();
    const savedBadly = await failServer.pair({ host: "127.0.0.1", port: thirdPort, code: "111222" });
    check("记录保存失败不把配对说成失败", savedBadly.device && savedBadly.device.host === "127.0.0.1", JSON.stringify(savedBadly).slice(0, 160));
    check("记录保存失败会明确提醒", /记录没存下来/.test(savedBadly.warning), savedBadly.warning.slice(0, 200));
  } finally {
    failServer.close();
    third.close();
  }

  console.log(`全部通过（${passed} 组）`);
} catch (error) {
  console.error(`失败：${error && error.stack ? error.stack : error}`);
  process.exitCode = 1;
} finally {
  server?.close();
  device.close();
  other.close();
  await delay(50);
  rmSync(root, { recursive: true, force: true });
}
}

// 直接运行时才跑测试（被 tools/adbw-fake-device.mjs import 时只拿 FakeDevice 这个类，什么都不做）。
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await runEndToEnd();
