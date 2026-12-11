// 无线调试的核心：TLS 连接、配对、adb 协议、文件同步的底层。全部对照安卓官方 adb 的源码实现
// （来源见经验总结附录 B），协议细节一个字节都不要改。
//
// 这一份从经验总结附录 A4 移进来时只做了两件事：
//   1. 超时改成参数（库不读环境变量、不假设调用方的超时）；
//   2. 把消息常量、message()、readMessage() 导出，离线测试里的「假设备」要用同一套编码。
//
// 四条踩过的规矩（经验总结 4.1）：
//   1. 调试端口先发明文的 CNXN，不能一上来就发 TLS；
//   2. 等设备发来 STLS，再回一条 STLS（设备收到这条才开始握手）；
//   3. 握手完成后不要再发 CNXN，设备会自己重新打招呼；
//   4. 握手和等回应都要有超时。
import tls from "node:tls";
import net from "node:net";
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import * as spake2 from "./spake2.mjs";

const PEER_INFO_SIZE = 8192;
const MAX_PAYLOAD = PEER_INFO_SIZE * 2;
const TLS13 = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" };

const tlsError = (e) => `TLS 握手失败：${e.code || String(e.message).split("\n")[0]}`;

// 等一个事件，但到点就放弃。用显式定时器而不是 socket.setTimeout：握手阶段 setTimeout 只发 'timeout'，
// events.once 不会因为超时结束，出错时会一直挂着（第 10 条坑）。
function waitEvent(emitter, event, timeoutMs, message, cleanup) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (ok, value) => {
      clearTimeout(timer);
      emitter.removeListener(event, onEvent);
      emitter.removeListener("error", onError);
      if (ok) resolve(value);
      else reject(value);
    };
    const onEvent = (...args) => finish(true, args);
    const onError = (error) => finish(false, error);
    timer = setTimeout(() => {
      cleanup?.();
      finish(false, new Error(message));
    }, timeoutMs);
    emitter.once(event, onEvent);
    emitter.once("error", onError);
  });
}

// TLS socket 上的 drain 在个别 Node 版本里不可靠（对端一慢就再也不发）。写缓冲靠 write 的回调等：
// 回调触发时这一块已经交给内核，顺序和背压都对。
function writeAll(sock, buffer) {
  return new Promise((resolve, reject) => {
    sock.write(buffer, (error) => (error ? reject(error) : resolve()));
  });
}

// 配对端口：一连上就是 TLS 1.3，双方都出示证书，互不校验（认证靠后面的配对码）。
export async function tlsConnect(host, port, cert, key, timeoutMs = 15000) {
  const sock = tls.connect({ host, port, cert, key, rejectUnauthorized: false, ...TLS13 });
  sock.setNoDelay(true);
  const connected = waitEvent(sock, "secureConnect", timeoutMs, `连不上 ${host}:${port}：${timeoutMs} 毫秒内没有完成 TLS 握手`, () => sock.destroy());
  try {
    await connected;
  } catch (e) {
    sock.destroy();
    throw new Error(e.code ? tlsError(e) : e.message);
  }
  sock.setTimeout(timeoutMs);
  return sock;
}

// 把流式数据变成「正好读 n 个字节」
function reader(sock) {
  let buf = Buffer.alloc(0);
  const pending = [];
  const flush = () => {
    while (pending.length && buf.length >= pending[0].n) {
      const w = pending.shift();
      const out = buf.subarray(0, w.n);
      buf = buf.subarray(w.n);
      w.resolve(out);
    }
  };
  const onData = (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    flush();
  };
  const fail = (why) => {
    while (pending.length) pending.shift().reject(new Error(why));
  };
  const onError = (e) => fail(`连接出错：${e.code || e.message}`);
  const onClose = () => fail("连接被对方关闭");
  const onTimeout = () => {
    sock.destroy();
    fail("等待对方回应超时");
  };
  sock.on("data", onData);
  sock.on("error", onError);
  sock.on("close", onClose);
  sock.on("timeout", onTimeout);
  return {
    read: (n) => new Promise((resolve, reject) => {
      pending.push({ n, resolve, reject });
      flush();
    }),
    // 交给 TLS 接管这条连接前，先把自己的监听摘掉，并返回已经多读的字节数
    detach() {
      sock.removeListener("data", onData);
      sock.removeListener("error", onError);
      sock.removeListener("close", onClose);
      sock.removeListener("timeout", onTimeout);
      return buf.length;
    },
  };
}

// ---------- 配对 ----------
function packetHeader(type, length) {
  const b = Buffer.alloc(6);
  b[0] = 1; // 版本
  b[1] = type; // 0 = SPAKE2 消息，1 = 对方信息
  b.writeUInt32BE(length, 2);
  return b;
}

/**
 * 和设备的配对窗口配对一次。配对码只能用一次，失败就是失败——这里不做任何重试（第 9.4 节）。
 * @param {string} code 6 位配对码
 * @param {{ name: string, adbPublicKey: string, certPem: string, privateKeyPem: string }} id 本机身份
 */
export async function pair(host, port, code, id, { timeoutMs = 20000 } = {}) {
  const sock = await tlsConnect(host, port, id.certPem, id.privateKeyPem, timeoutMs);
  const r = reader(sock);
  const readHeader = async (type, what) => {
    const h = await r.read(6);
    if (h[0] !== 1) throw new Error(`配对：对方包头版本 ${h[0]}，我只认 1`);
    if (h[1] !== type) throw new Error(`配对：等的是${what}，对方给的是类型 ${h[1]}`);
    const len = h.readUInt32BE(2);
    if (!len || len > MAX_PAYLOAD) throw new Error("配对：对方给的长度不对");
    return len;
  };
  try {
    // 密码 = 配对码 + 这次 TLS 握手导出的 64 字节，防止连接被人中途接走
    if (typeof sock.exportKeyingMaterial !== "function") throw new Error("这个 Node 版本没有 exportKeyingMaterial");
    const password = Buffer.concat([Buffer.from(code, "utf8"), sock.exportKeyingMaterial(64, "adb-label\0")]);
    const st = spake2.start(password, true);
    sock.write(Buffer.concat([packetHeader(0, st.msg.length), st.msg]));

    const theirMsg = await r.read(await readHeader(0, "SPAKE2 消息"));
    if (theirMsg.length !== 32) throw new Error(`配对：对方 SPAKE2 消息长度 ${theirMsg.length}，应该是 32`);
    // 密码不对的话，两边算出来的密钥就不一样，后面解密会失败
    const keyMaterial = spake2.finish(st, theirMsg);
    const aesKey = Buffer.from(hkdfSync("sha256", keyMaterial, Buffer.alloc(0), Buffer.from("adb pairing_auth aes-128-gcm key"), 16));

    // 我方信息：类型 0 = adb 格式公钥（公钥不是秘密，可以发给设备）
    const mine = Buffer.alloc(PEER_INFO_SIZE);
    mine[0] = 0;
    Buffer.from(id.adbPublicKey, "utf8").copy(mine, 1);
    const enc = createCipheriv("aes-128-gcm", aesKey, Buffer.alloc(12));
    const sealed = Buffer.concat([enc.update(mine), enc.final(), enc.getAuthTag()]);
    sock.write(Buffer.concat([packetHeader(1, sealed.length), sealed]));

    const theirs = await r.read(await readHeader(1, "对方信息"));
    let info;
    try {
      const dec = createDecipheriv("aes-128-gcm", aesKey, Buffer.alloc(12));
      dec.setAuthTag(theirs.subarray(theirs.length - 16));
      info = Buffer.concat([dec.update(theirs.subarray(0, theirs.length - 16)), dec.final()]);
    } catch {
      // 校验标签对不上：两边的密钥不同，也就是配对码不同（或者对方中途换了窗口）
      throw new Error("配对码不对，或者对方的配对窗口已经关了");
    }
    if (info.length !== PEER_INFO_SIZE) throw new Error(`配对：对方信息长度 ${info.length}，应该是 ${PEER_INFO_SIZE}`);
    sock.end();
    const data = info.subarray(1);
    const end = data.indexOf(0);
    return {
      type: info[0], // 1 = 设备 GUID
      guid: (end === -1 ? data : data.subarray(0, end)).toString("utf8"),
    };
  } finally {
    sock.destroy();
  }
}

// ---------- adb 协议 ----------
export const A_CNXN = 0x4e584e43, A_AUTH = 0x48545541, A_STLS = 0x534c5453, A_OPEN = 0x4e45504f, A_OKAY = 0x59414b4f, A_CLSE = 0x45534c43, A_WRTE = 0x45545257;
export const A_VERSION = 0x01000001, A_STLS_VERSION = 0x01000000;
const MAX_ADB_PAYLOAD = 1024 * 1024;
export const HOST_FEATURES = ["cmd", "stat_v2", "ls_v2", "fixed_push_mkdir", "apex", "abb", "fixed_push_symlink_timestamp",
  "abb_exec", "remount_shell", "track_app", "sendrecv_v2", "sendrecv_v2_brotli", "sendrecv_v2_lz4",
  "sendrecv_v2_zstd", "sendrecv_v2_dry_run_send", "openscreen_mdns", "push_sync", "delayed_ack"];

export function message(command, arg0, arg1, data = Buffer.alloc(0)) {
  const h = Buffer.alloc(24);
  h.writeUInt32LE(command, 0);
  h.writeUInt32LE(arg0 >>> 0, 4);
  h.writeUInt32LE(arg1 >>> 0, 8);
  h.writeUInt32LE(data.length, 12);
  h.writeUInt32LE(0, 16); // 新协议不校验
  h.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([h, data]);
}

export async function readMessage(r, what) {
  const h = await r.read(24);
  const command = h.readUInt32LE(0), magic = h.readUInt32LE(20);
  if (magic !== ((command ^ 0xffffffff) >>> 0)) throw new Error(`${what}：收到的包校验不对，不是 adb 协议`);
  const len = h.readUInt32LE(12);
  if (len > MAX_ADB_PAYLOAD) throw new Error(`${what}：包长度 ${len} 太大`);
  const data = len ? await r.read(len) : Buffer.alloc(0);
  return { command, arg0: h.readUInt32LE(4), arg1: h.readUInt32LE(8), data };
}

// 一条已打开的服务通道（shell:…、exec:…、sync:…），可以双向读写
export class Stream {
  constructor(conn, local) {
    this.conn = conn;
    this.local = local;
    this.remote = 0;
    this.buf = Buffer.alloc(0);
    this.pending = [];
    this.closed = false;
    this.closeWaiters = [];
    this.ackPending = false;
  }
  // 发一段数据。等这一块交给内核再返回，避免大文件全堆在内存里
  async write(data) {
    if (this.closed) throw new Error("通道已经关闭");
    try {
      await writeAll(this.conn.sock, message(A_WRTE, this.local, this.remote, data));
    } catch (error) {
      throw new Error(`写不出去：${error.code || error.message}`);
    }
    if (this.conn.sock.destroyed) throw new Error("连接已断开");
  }
  // 正好读 n 个字节
  read(n) {
    return new Promise((resolve, reject) => {
      this.pending.push({ n, resolve, reject });
      this.pump();
    });
  }
  // 等对方关闭（命令执行完、文件传完）
  waitClosed() {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => this.closeWaiters.push(resolve));
  }
  close() {
    if (this.closed) return;
    this.conn.send(A_CLSE, this.local, this.remote);
    this.conn.streams.delete(this.local);
    this._closed();
  }
  _push(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    this.pump();
  }
  pump() {
    while (this.pending.length && this.buf.length >= this.pending[0].n) {
      const w = this.pending.shift();
      const out = this.buf.subarray(0, w.n);
      this.buf = this.buf.subarray(w.n);
      w.resolve(out);
    }
    // 积压的数据被读掉了，就告诉对方可以继续发
    if (this.ackPending && this.buf.length < 1024 * 1024) {
      this.ackPending = false;
      this.conn.send(A_OKAY, this.local, this.remote);
    }
  }
  _closed() {
    this.closed = true;
    const why = `通道被对方关闭${this.conn.error ? "：" + this.conn.error.message : ""}`;
    while (this.pending.length) this.pending.shift().reject(new Error(why));
    this.closeWaiters.forEach((f) => f());
    this.closeWaiters = [];
  }
}

export class AdbConnection {
  /**
   * 连上调试端口。端口上先是明文 adb 协议：打招呼 → 设备要求上 TLS（STLS）→ 握手 → 等设备在 TLS 里重新打招呼。
   * @param {{ certPem: string, privateKeyPem: string }} id 本机身份
   * @param {{ timeoutMs?: number }} [options] 每一步（TCP、TLS 握手、等对方第一包）的上限
   */
  static async open(host, port, id, { timeoutMs = 15000 } = {}) {
    const raw = net.connect({ host, port });
    try {
      await waitEvent(raw, "connect", timeoutMs, `连不上 ${host}:${port}：${timeoutMs} 毫秒内没有连上`, () => raw.destroy());
    } catch (e) {
      raw.destroy();
      throw new Error(e.code ? `连不上 ${host}:${port}：${e.code}` : e.message);
    }
    raw.setNoDelay(true);
    // 明文阶段等第一包（CNXN/STLS）也要有上限：设备收下 TCP 却什么都不回时不能一直挂着（第 10 条坑）。
    raw.setTimeout(timeoutMs);
    let sock = raw, r = reader(raw), first;
    try {
      raw.write(message(A_CNXN, A_VERSION, 256 * 1024, Buffer.from(`host::features=${HOST_FEATURES.join(",")}\0`)));
      first = await readMessage(r, "连接");
      if (first.command === A_STLS) {
        if (r.detach()) throw new Error("连接：设备在 STLS 后面还跟了别的内容");
        // 设备要等收到我们回的 STLS 才开始握手，所以这一句必须在发 TLS 数据之前
        raw.write(message(A_STLS, A_STLS_VERSION, 0));
        raw.setTimeout(0);
        sock = tls.connect({ socket: raw, cert: id.certPem, key: id.privateKeyPem, rejectUnauthorized: false, ...TLS13 });
        sock.setNoDelay(true);
        await waitEvent(sock, "secureConnect", timeoutMs, `TLS 握手在 ${timeoutMs} 毫秒内没有完成`, () => sock.destroy());
        // 握手完成后**不要再发 CNXN**：设备（adbd）会自己在加密通道里重新打招呼，客户端只等着收。
        // 多发一次，设备会把它当成一条新连接、回一条新的 STLS，后面的命令就没人理了。
        // （《安卓无线调试-自实现配对与连接-经验总结》4.1 规矩 3、坑 #9，真机上踩过。2026-12-11 我们一度改成
        // 「握手后再发一次」，那是错的，已按文档改回。）
        sock.setTimeout(timeoutMs);
        r = reader(sock);
        first = await readMessage(r, "连接");
      }
      if (first.command !== A_CNXN) {
        throw new Error(`连接：对方回的不是 CNXN（命令码 0x${first.command.toString(16)}），这把钥匙多半没配对过`);
      }
      sock.setTimeout(0);
      const conn = new AdbConnection(sock, r);
      conn.banner = first.data.toString("utf8").replace(/\0+$/, "");
      conn.loop = conn.run().catch((e) => conn.abort(e));
      return conn;
    } catch (e) {
      sock.destroy();
      throw new Error(e.code ? tlsError(e) : e.message);
    }
  }

  constructor(sock, r) {
    this.sock = sock;
    this.r = r;
    this.streams = new Map();
    this.nextId = 1;
    this.error = null;
  }

  // 返回 false 表示网络缓冲满了，调用方应该等 drain
  send(command, arg0, arg1, data) {
    this.trace?.("发出", { command, arg0, arg1, data });
    return this.sock.write(message(command, arg0, arg1, data));
  }

  async run() {
    for (;;) {
      const pkt = await readMessage(this.r, "通信");
      this.trace?.("收到", pkt);
      const s = this.streams.get(pkt.arg1);
      if (pkt.command === A_OKAY && s) {
        s.remote = pkt.arg0;
        s.ready?.();
      } else if (pkt.command === A_WRTE && s) {
        s._push(pkt.data);
        // 每收到一包都要回 OKAY 对方才会接着发；数据积压太多时先不回，等读掉一些再说
        if (s.buf.length >= 1024 * 1024) s.ackPending = true;
        else this.send(A_OKAY, s.local, s.remote);
      } else if (pkt.command === A_CLSE && s) {
        this.send(A_CLSE, s.local, pkt.arg0);
        this.streams.delete(s.local);
        s.readyReject?.(new Error("对方拒绝了这条通道（服务名不对或没权限）"));
        s._closed();
      } else if (pkt.command === A_AUTH) {
        const why = "对方要求旧的授权流程，说明没把我们当已配对设备";
        for (const st of this.streams.values()) st.readyReject?.(new Error(why));
      }
    }
  }

  abort(e) {
    this.error = e;
    for (const s of this.streams.values()) {
      s.readyReject?.(e);
      s._closed();
    }
    this.streams.clear();
  }

  // 打开一条服务通道，等对方回 OKAY。
  // 只许 shell: / exec: / sync: ——其它服务（abb:、remount:、tcpip: 之类）从这一层就发不出去。
  stream(name) {
    const service = String(name ?? "");
    if (!["shell:", "exec:", "sync:"].some((prefix) => service.startsWith(prefix))) {
      return Promise.reject(new Error(`这个服务名不允许打开：${service.split(":")[0] || service}。只允许 shell: / exec: / sync:。`));
    }
    const local = this.nextId++;
    const s = new Stream(this, local);
    this.streams.set(local, s);
    return new Promise((resolve, reject) => {
      s.ready = () => resolve(s);
      s.readyReject = reject;
      this.send(A_OPEN, local, 0, Buffer.from(service.endsWith("\0") ? service : service + "\0"));
    });
  }

  // 打开一个服务，读到对方关闭为止，返回全部输出。maxBytes 用来挡住不受控的超大输出（超出的部分丢掉）。
  async service(name, { maxBytes = 0 } = {}) {
    const s = await this.stream(name);
    const collect = [];
    let total = 0;
    const take = (d) => {
      if (maxBytes && total >= maxBytes) return;
      const part = maxBytes && total + d.length > maxBytes ? d.subarray(0, maxBytes - total) : d;
      collect.push(part);
      total += part.length;
    };
    // OKAY 和第一包 WRTE 挨得很近时，数据可能已经在流自己的缓冲里了
    if (s.buf.length) {
      const existing = s.buf;
      s.buf = Buffer.alloc(0);
      take(existing);
    }
    s._push = take;
    await s.waitClosed();
    return Buffer.concat(collect);
  }

  close() {
    this.sock.destroy();
  }
}
