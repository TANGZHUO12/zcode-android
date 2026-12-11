// adb 的文件同步协议（SYNC）：在一条 "sync:" 通道上一问一答。对照官方 daemon/file_sync_service.cpp。
//
// 用的是最基础的第一版协议（SEND / RECV），安卓 2.x 起的设备都支持，不需要协商。
// 一个必须照做的细节：请求里的权限要带前导 0（`0644`，不是 `644`）——设备用 C 的 strtoul(…, 0)
// 解析，不带前导 0 会被当成十进制，文件的权限就错了（第 11 条坑）。
const CHUNK = 64 * 1024; // SYNC_DATA_MAX，每个数据块最大 64KB

// 每条消息前面 8 个字节：4 个字母的标记 + 4 字节小端长度
const head = (tag, size) => {
  const b = Buffer.alloc(8);
  b.write(tag, 0, 4, "latin1");
  b.writeUInt32LE(size >>> 0, 4);
  return b;
};
// 请求：标记 + 路径长度 + 路径
const request = (tag, path) => {
  const p = Buffer.from(path, "utf8");
  return Buffer.concat([head(tag, p.length), p]);
};
const readHead = async (s) => {
  const h = await s.read(8);
  return { tag: h.toString("latin1", 0, 4), size: h.readUInt32LE(4) };
};

// 一段数据或者一个产出数据块的异步迭代器，统一成异步迭代器。
// 不要用 for await 直接遍历 Buffer：拿到的是一个个字节，不是整块（第 12 条坑）。
async function* chunks(source) {
  if (Buffer.isBuffer(source) || source instanceof Uint8Array) yield Buffer.from(source);
  else yield* source;
}

// 推文件。source 可以是一段数据，或者一个产出数据块的异步迭代器（比如文件的读出流）。
export async function push(conn, source, remotePath, { mode = 0o644, mtime = 0, onProgress } = {}) {
  const s = await conn.stream("sync:");
  try {
    // 路径后面用逗号带上权限。设备用 strtoul(…, 0) 解析，必须带前导 0 才是八进制。
    await s.write(request("SEND", `${remotePath},${mode.toString(8).padStart(4, "0")}`));
    let sent = 0;
    for await (const chunk of chunks(source)) {
      for (let off = 0; off < chunk.length; off += CHUNK) {
        const part = chunk.subarray(off, off + CHUNK);
        await s.write(Buffer.concat([head("DATA", part.length), part]));
        sent += part.length;
        onProgress?.(sent);
      }
    }
    // 结束标记里带文件的修改时间，设备会把它设到文件上
    await s.write(head("DONE", mtime));
    const st = await readHead(s);
    const extra = st.size ? await s.read(st.size) : Buffer.alloc(0);
    if (st.tag === "FAIL") throw new Error(`推送失败：${extra.toString("utf8")}`);
    if (st.tag !== "OKAY") throw new Error(`推送：对方回的是 ${st.tag}，期望 OKAY`);
    return sent;
  } finally {
    s.close();
  }
}

// 拉文件。每读到一块就交给 onChunk；不传 onChunk 就把整个文件拼成一个 Buffer 返回。
export async function pull(conn, remotePath, { onChunk, onProgress } = {}) {
  const s = await conn.stream("sync:");
  try {
    await s.write(request("RECV", remotePath));
    const parts = [];
    let got = 0;
    for (;;) {
      const h = await readHead(s);
      if (h.tag === "DATA") {
        if (!h.size) continue;
        const d = await s.read(h.size);
        got += d.length;
        if (onChunk) await onChunk(d);
        else parts.push(d);
        onProgress?.(got);
      } else if (h.tag === "DONE") {
        break;
      } else {
        const why = h.size ? await s.read(h.size) : Buffer.alloc(0);
        throw new Error(h.tag === "FAIL" ? `拉取失败：${why.toString("utf8")}` : `拉取：对方回的是 ${h.tag}`);
      }
    }
    return onChunk ? got : Buffer.concat(parts);
  } finally {
    s.close();
  }
}
