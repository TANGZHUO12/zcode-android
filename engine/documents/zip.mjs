// 最小 zip 读取器：只做读，够文档解析用。不引第三方库——引擎包里不用多一份依赖，开发机上也能直接跑。
//
// 为什么自己写：docx/xlsx/pptx/odt/epub 都是 zip；我们只需要「按名字取一个条目、解压出字节」。
// 引擎里虽然有 yauzl，但那是服务端的 node_modules，文档服务在开发机上跑测试时解析不到，所以自带一份更省心。
//
// 支持：store(0) / deflate(8)、ZIP64（大文件或条目多时）、数据描述符（以中央目录为准，不受影响）。
// 不支持：加密（明确报错）、分卷、deflate64、bzip2。
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { GBK_LEAD_MAX, GBK_LEAD_MIN, GBK_TRAIL_MAX, GBK_TRAIL_MIN, gbkTable } from "./gbk-table.mjs";

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export class ZipError extends Error {
  constructor(message, code = "zip_error") {
    super(message);
    this.code = code;
  }
}

/**
 * 打开一个 zip 文件。返回 { names, has, size, read, close }。
 * [limits]：{ maxEntries, maxEntryBytes, maxTotalBytes }，超出就抛错（防 zip 炸弹）。
 */
export function openZip(file, limits) {
  const buffer = readFileSync(file);
  const directory = readDirectory(buffer);
  const entries = directory.entries;
  if (entries.size > limits.maxEntries) {
    throw new ZipError(`压缩包里的文件太多（${entries.size} 个，上限 ${limits.maxEntries}）`, "too_many_entries");
  }
  let total = 0;
  const state = { closed: false };

  return {
    names: [...entries.keys()],
    /** 文件总字节数（压缩前）。 */
    get size() {
      return buffer.length;
    },
    has: (name) => entries.has(normalize(name)),
    /** 条目解压后的字节数；没有返回 undefined。 */
    entrySize: (name) => entries.get(normalize(name))?.size,
    /**
     * 读一个条目。没有这个条目返回 null；加密、超限、方法不支持都抛 ZipError。
     * 同一个条目连续读两次也只会解压两次——量不大，够用。
     */
    read(name) {
      if (state.closed) throw new ZipError("压缩包已经关了", "closed");
      const key = normalize(name);
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.encrypted) throw new ZipError(`「${key}」在压缩包里是加密的`, "encrypted");
      if (entry.size > limits.maxEntryBytes) {
        throw new ZipError(`「${key}」解压后有 ${mb(entry.size)}，超过单个文件上限 ${mb(limits.maxEntryBytes)}`, "entry_too_large");
      }
      if (total + entry.size > limits.maxTotalBytes) {
        throw new ZipError(`解压总量超过上限 ${mb(limits.maxTotalBytes)}`, "total_too_large");
      }
      const start = localDataStart(buffer, entry);
      const raw = buffer.subarray(start, start + entry.compressedSize);
      let data;
      if (entry.method === 0) {
        data = raw;
      } else if (entry.method === 8) {
        try {
          data = inflateRawSync(raw, { maxOutputLength: Math.max(1, limits.maxEntryBytes) });
        } catch (error) {
          throw new ZipError(`「${key}」解压失败（${error.message}）`, "inflate_failed");
        }
      } else {
        throw new ZipError(`「${key}」用的压缩方式（${entry.method}）不支持`, "unsupported_method");
      }
      total += data.length;
      return data;
    },
    /** 按文本读（UTF-8）；XML、HTML、RTF 都是文本。 */
    readText(name) {
      const data = this.read(name);
      return data === null ? null : data.toString("utf8");
    },
    close() {
      state.closed = true;
    },
  };
}

/** 只读中央目录（不解压），给 test 用。 */
export function listZip(file) {
  return [...readDirectory(readFileSync(file)).entries.keys()];
}

function normalize(name) {
  return String(name).replace(/^\/+/, "").replaceAll("\\", "/");
}

function mb(bytes) {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** 找 EOCD（结尾记录）。zip 末尾可能带注释，所以从后往前扫最多 64 KB。 */
function findEnd(buffer) {
  const stop = Math.max(0, buffer.length - 22 - 0xffff);
  for (let at = buffer.length - 22; at >= stop; at--) {
    if (buffer.readUInt32LE(at) === EOCD) return at;
  }
  throw new ZipError("不是 zip 文件（找不到结尾记录），可能已损坏", "not_zip");
}

function readDirectory(buffer) {
  const eocd = findEnd(buffer);
  let count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  let size = buffer.readUInt32LE(eocd + 12);

  // ZIP64：条目数或偏移到了 0xffff / 0xffffffff 时，真正的值在 ZIP64 结尾记录里。
  if (count === 0xffff || offset === 0xffffffff || size === 0xffffffff) {
    const locator = findSignatureBackwards(buffer, EOCD64_LOCATOR, eocd);
    if (locator < 0) throw new ZipError("ZIP64 压缩包缺少结尾定位记录", "bad_zip64");
    const record = Number(buffer.readBigUInt64LE(locator + 8));
    if (buffer.readUInt32LE(record) !== EOCD64) throw new ZipError("ZIP64 结尾记录损坏", "bad_zip64");
    count = Number(buffer.readBigUInt64LE(record + 32));
    size = Number(buffer.readBigUInt64LE(record + 40));
    offset = Number(buffer.readBigUInt64LE(record + 48));
  }
  if (offset + size > buffer.length) throw new ZipError("zip 的中央目录越界，文件可能被截断", "truncated");

  const entries = new Map();
  let at = offset;
  for (let index = 0; index < count; index++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL) {
      throw new ZipError("zip 的中央目录损坏", "bad_directory");
    }
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    let compressedSize = buffer.readUInt32LE(at + 20);
    let sizeUnpacked = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    let localOffset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);

    // ZIP64 扩展字段（0x0001）按顺序补上被写成 0xffffffff 的字段。
    if (sizeUnpacked === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const extraStart = at + 46 + nameLength;
      let cursor = extraStart;
      while (cursor + 4 <= extraStart + extraLength) {
        const id = buffer.readUInt16LE(cursor);
        const length = buffer.readUInt16LE(cursor + 2);
        if (id === 0x0001) {
          let field = cursor + 4;
          const take = () => {
            const value = Number(buffer.readBigUInt64LE(field));
            field += 8;
            return value;
          };
          if (sizeUnpacked === 0xffffffff) sizeUnpacked = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (localOffset === 0xffffffff) localOffset = take();
          break;
        }
        cursor += 4 + length;
      }
    }

    if (!name.endsWith("/")) {
      entries.set(normalize(name), {
        name,
        method,
        compressedSize,
        size: sizeUnpacked,
        localOffset,
        encrypted: (flags & 0x1) === 0x1,
      });
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return { entries };
}

/** 从本地文件头算数据起点（中央目录里没有「数据起点」，只有本地头偏移）。 */
function localDataStart(buffer, entry) {
  const at = entry.localOffset;
  if (at + 30 > buffer.length || buffer.readUInt32LE(at) !== LOCAL) {
    throw new ZipError(`「${entry.name}」的本地文件头损坏`, "bad_local_header");
  }
  const nameLength = buffer.readUInt16LE(at + 26);
  const extraLength = buffer.readUInt16LE(at + 28);
  return at + 30 + nameLength + extraLength;
}

function findSignatureBackwards(buffer, signature, from) {
  for (let at = from; at >= 0; at--) if (buffer.readUInt32LE(at) === signature) return at;
  return -1;
}

/** 编码判定：BOM → UTF-16/UTF-8；否则先按 UTF-8 严格解，失败就按 GB18030（中文 txt/csv 常见）。 */
export function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: buffer.subarray(3).toString("utf8"), encoding: "utf-8", bom: true };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(buffer.subarray(2)), encoding: "utf-16le", bom: true };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(buffer.subarray(2)), encoding: "utf-16be", bom: true };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text, encoding: "utf-8", bom: false };
  } catch {
    return { text: decodeGb18030(buffer), encoding: "gb18030", bom: false };
  }
}

/**
 * GB18030 解码。优先用 Node 自带的 TextDecoder；安卓上的 Node 是 small ICU，
 * 直接报「不支持」，这时用随包的 GBK 双字节表（tools/gen-gbk-table.mjs 生成）。
 * 四字节的生僻字不在表里，会变成「�」——中文 txt/csv 里极少见。
 */
export function decodeGb18030(buffer) {
  try {
    return new TextDecoder("gb18030").decode(buffer);
  } catch {
    return decodeGbkTable(buffer);
  }
}

/** 只靠随包的表解码（不依赖 ICU）。单测里直接用它，保证安卓上那条路也被覆盖。 */
export function decodeGbkTable(buffer) {
  const table = gbkTable();
  const stride = GBK_TRAIL_MAX - GBK_TRAIL_MIN + 1;
  let out = "";
  for (let at = 0; at < buffer.length; ) {
    const lead = buffer[at];
    if (lead < 0x80) {
      out += String.fromCharCode(lead);
      at += 1;
      continue;
    }
    if (lead >= GBK_LEAD_MIN && lead <= GBK_LEAD_MAX && at + 1 < buffer.length) {
      const trail = buffer[at + 1];
      if (trail >= GBK_TRAIL_MIN && trail <= GBK_TRAIL_MAX) {
        const code = table[(lead - GBK_LEAD_MIN) * stride + (trail - GBK_TRAIL_MIN)];
        if (code !== 0) {
          out += String.fromCharCode(code);
          at += 2;
          continue;
        }
      }
      // 四字节 GB18030：0x81-0xFE 0x30-0x39 0x81-0xFE 0x30-0x39
      if (at + 3 < buffer.length && buffer[at + 1] >= 0x30 && buffer[at + 1] <= 0x39 && buffer[at + 2] >= 0x81 && buffer[at + 2] <= 0xfe && buffer[at + 3] >= 0x30 && buffer[at + 3] <= 0x39) {
        out += "\ufffd";
        at += 4;
        continue;
      }
    }
    out += "\ufffd";
    at += 1;
  }
  return out;
}
