// 最小 zip 读取器：以读为主，够文档解析用。不引第三方库——引擎包里不用多一份依赖，开发机上也能直接跑。
//
// 为什么自己写：docx/xlsx/pptx/odt/epub 都是 zip；我们只需要「按名字取一个条目、解压出字节」。
// 引擎里虽然有 yauzl，但那是服务端的 node_modules，文档服务在开发机上跑测试时解析不到，所以自带一份更省心。
//
// 支持：store(0) / deflate(8)、ZIP64（大文件或条目多时）、数据描述符（以中央目录为准，不受影响）。
// 不支持：加密（明确报错）、分卷、deflate64、bzip2。
//
// 1.6.8 多了一个 rewriteZip()：只换掉指定的几个条目，别的条目整段照搬原文件的字节。给 xlsx_calc_write 把算出来的
// 公式结果写回缓存值用（图表、样式、批注这些我们不认识的部件一个字节都不变）。读和改写用的是同一份中央目录。
import { readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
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
 * 打开一个 zip 文件。返回 { names, has, size, entrySize, read, readText, close, source, directory }。
 * [limits]：{ maxEntries, maxEntryBytes, maxTotalBytes }，超出就抛错（防 zip 炸弹）。
 * source 是原文件的字节，directory 是整张中央目录：改写（rewriteZip）要用的，只读的调用方不用管这两样。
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
    source: buffer,
    directory,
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

/**
 * 读中央目录。entries 是「名字 → 条目」（目录项不算），按名字取内容用它；
 * records 是中央目录里的每一项（含目录项，按目录里的顺序），每项还留着改写要用的字段（标志位、时间、crc、属性、注释、
 * 本地头偏移、它这项在原文件里的位置）——rewriteZip 靠这些做到「没改的条目一个字节不变」。
 */
function readDirectory(buffer) {
  const eocd = findEnd(buffer);
  let count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  let size = buffer.readUInt32LE(eocd + 12);
  const commentLength = buffer.readUInt16LE(eocd + 20);
  const summary = {
    // 结尾记录里的分卷号和标志位：不是 0 号盘、或者中央目录加密了的，不改写。
    disk: buffer.readUInt16LE(eocd + 4),
    centralDisk: buffer.readUInt16LE(eocd + 6),
    flags: buffer.readUInt16LE(eocd + 8),
    eocdAt: eocd,
    comment: buffer.subarray(eocd + 22, eocd + 22 + commentLength),
    zip64: false,
  };

  // ZIP64：条目数或偏移到了 0xffff / 0xffffffff 时，真正的值在 ZIP64 结尾记录里。
  if (count === 0xffff || offset === 0xffffffff || size === 0xffffffff) {
    const locator = findSignatureBackwards(buffer, EOCD64_LOCATOR, eocd);
    if (locator < 0) throw new ZipError("ZIP64 压缩包缺少结尾定位记录", "bad_zip64");
    const record = Number(buffer.readBigUInt64LE(locator + 8));
    if (buffer.readUInt32LE(record) !== EOCD64) throw new ZipError("ZIP64 结尾记录损坏", "bad_zip64");
    count = Number(buffer.readBigUInt64LE(record + 32));
    size = Number(buffer.readBigUInt64LE(record + 40));
    offset = Number(buffer.readBigUInt64LE(record + 48));
    summary.zip64 = true;
  }
  if (offset + size > buffer.length) throw new ZipError("zip 的中央目录越界，文件可能被截断", "truncated");
  summary.directoryOffset = offset;
  summary.directorySize = size;

  const entries = new Map();
  const records = [];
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
    const record = {
      name,
      flags,
      method,
      modTime: buffer.readUInt16LE(at + 12),
      modDate: buffer.readUInt16LE(at + 14),
      crc: buffer.readUInt32LE(at + 16),
      compressedSize,
      size: sizeUnpacked,
      internal: buffer.readUInt16LE(at + 36),
      external: buffer.readUInt32LE(at + 38),
      localOffset,
      diskStart: buffer.readUInt16LE(at + 34),
      comment: buffer.toString("utf8", at + 46 + nameLength + extraLength, at + 46 + nameLength + extraLength + commentLength),
      // 这一项中央目录记录在原文件里的范围 [centralStart, centralEnd)。
      centralStart: at,
      centralEnd: at + 46 + nameLength + extraLength + commentLength,
      encrypted: (flags & 0x1) === 0x1,
      zip64: false,
    };

    // ZIP64 扩展字段（0x0001）按顺序补上被写成 0xffffffff 的字段。
    if (sizeUnpacked === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      record.zip64 = true;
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
      record.compressedSize = compressedSize;
      record.size = sizeUnpacked;
      record.localOffset = localOffset;
    }

    at = record.centralEnd;
    records.push(record);
    if (name.endsWith("/")) continue;
    entries.set(normalize(name), record);
  }
  return { entries, records, ...summary };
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

/**
 * 改写 zip：只换掉 replacements 里的条目（Map<条目名, 新内容的 Buffer>），写出一个新的 zip 文件，返回写出的字节数。
 *   - 没改的条目：从它的本地文件头到下一个条目之前整段照搬原文件的字节（数据描述符、extra 都跟着走）；
 *     中央目录里那一项也照搬，只改「本地头偏移」（它前面的条目变长变短之后它会挪）。
 *   - 改过的条目：重新 deflate，写一个新的本地文件头（不用数据描述符），目录项里改标志位、压缩方式、crc、大小。
 *   - 中央目录和结尾记录重写；压缩包自己的注释原样留着。
 * zip 是 openZip() 打开的那个（它手里有原文件的字节和整张目录）。
 * 不改写的几种，遇到就明确拒绝：ZIP64（4 GB 以上或条目过万）、分卷、中央目录加密、要改的条目是加密的——xlsx 用不着这些格式。
 */
export function rewriteZip(zip, replacements, outFile) {
  const source = zip.source;
  const directory = zip.directory;
  const refuse = (why) => new ZipError(`${why}，这里不改写这个压缩包`, "rewrite_unsupported");
  if (directory.zip64 || directory.records.some((record) => record.zip64)) throw refuse("这个压缩包用了 ZIP64 格式");
  if (directory.disk !== 0 || directory.centralDisk !== 0) throw refuse("这个压缩包是分卷的");
  if ((directory.flags & 0x2000) !== 0) throw refuse("这个压缩包的中央目录是加密的");
  if (directory.records.length > 0xffff) throw refuse("这个压缩包的条目超过 65535 个");
  for (const name of replacements.keys()) {
    if (!directory.entries.has(normalize(name))) throw new ZipError(`要改写的条目「${name}」不在压缩包里`, "missing_entry");
    if (directory.entries.get(normalize(name)).encrypted) throw new ZipError(`要改写的条目「${name}」是加密的`, "encrypted");
  }

  const sorted = [...directory.records].sort((left, right) => left.localOffset - right.localOffset);
  for (let index = 0; index < sorted.length; index++) {
    const record = sorted[index];
    if (record.localOffset >= directory.directoryOffset || (index > 0 && record.localOffset <= sorted[index - 1].localOffset)) {
      throw new ZipError("zip 里条目的位置和中央目录对不上，文件可能已损坏", "bad_directory");
    }
  }

  const chunks = [];
  const placed = [];
  let position = 0;
  // 第一个条目的本地头之前要是还有字节（自解压包的前缀之类），原样留着，后面的偏移才对得上。
  if (sorted.length > 0 && sorted[0].localOffset > 0) {
    chunks.push(source.subarray(0, sorted[0].localOffset));
    position = sorted[0].localOffset;
  }
  for (let index = 0; index < sorted.length; index++) {
    const record = sorted[index];
    // 最后一个条目一直取到中央目录开头：它后面要是有数据描述符，也在这段里。
    const end = index + 1 < sorted.length ? sorted[index + 1].localOffset : directory.directoryOffset;
    const replacement = replacements.get(normalize(record.name));
    let method = record.method;
    let compressedSize = record.compressedSize;
    let size = record.size;
    let crc = record.crc;
    let flags = record.flags;
    let bytes;
    if (replacement !== undefined) {
      const packed = deflateRawSync(replacement, { level: 6 });
      method = 8;
      compressedSize = packed.length;
      size = replacement.length;
      crc = crc32(replacement);
      flags = (record.flags & ~0x0008) | 0x0800; // 不用数据描述符；名字按 UTF-8
      bytes = Buffer.concat([localHeader(record.name, flags, method, record.modTime, record.modDate, crc, compressedSize, size), packed]);
    } else {
      bytes = source.subarray(record.localOffset, end);
    }
    chunks.push(bytes);
    placed.push({ record, localOffset: position, method, compressedSize, size, crc, flags, replaced: replacement !== undefined });
    position += bytes.length;
  }

  const centralStart = position;
  for (const item of placed) {
    const { record } = item;
    const header = Buffer.from(source.subarray(record.centralStart, record.centralStart + 46));
    header.writeUInt16LE(item.flags, 8);
    header.writeUInt16LE(item.method, 10);
    header.writeUInt32LE(item.crc, 16);
    header.writeUInt32LE(item.compressedSize, 20);
    header.writeUInt32LE(item.size, 24);
    if (item.replaced) header.writeUInt16LE(Math.max(record.needed, 20), 6); // 改成 deflate 了，解压至少要 2.0
    header.writeUInt32LE(item.localOffset, 42);
    // 名字、extra、注释沿用原来的字节（名字长度没变，不用改）。
    const tail = source.subarray(record.centralStart + 46, record.centralEnd);
    chunks.push(header, tail);
    position += header.length + tail.length;
  }
  // 结尾记录里的「中央目录大小」必须写对：Python 的 zipfile 靠它决定读几项（unzip 不看这个数，查不出来）。
  const centralSize = position - centralStart;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(placed.length, 8);
  eocd.writeUInt16LE(placed.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  eocd.writeUInt16LE(directory.comment.length, 20);
  chunks.push(eocd, directory.comment);

  const out = Buffer.concat(chunks);
  writeFileSync(outFile, out);
  return out.length;
}

function localHeader(name, flags, method, modTime, modDate, crc, compressedSize, size) {
  const raw = Buffer.from(name, "utf8");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(modTime, 10);
  header.writeUInt16LE(modDate, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(size, 22);
  header.writeUInt16LE(raw.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, raw]);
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
