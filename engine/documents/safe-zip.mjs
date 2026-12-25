// 严格 ZIP 预检与「未改条目本地记录原字节照搬」的安全重写（纯 Node）。
// 不改动 zip.mjs 的旧行为；document_review / document_diff / document_edit 的 ZIP 包只走这里。
//
// 明确策略：ZIP64（EOCD64、0x0001 extra、0xffff/0xffffffff 哨兵、versionNeeded>=45）、加密（ZipCrypto/AES/强加密/中央目录加密）、
// 分卷、非 store/deflate 方法、重复名（含大小写折叠与路径规范化后重名）、路径逃逸名、归档内符号链接/特殊文件、SFX 前缀、
// EOCD 后尾随数据、假 EOCD（只接受 comment 长度恰好到文件末尾且唯一的 EOCD）全部拒绝；CRC/解压长度与数据描述符逐个核对。

import { readFileSync, statSync } from "node:fs";
import { crc32 as zlibCrc32, deflateRawSync, inflateRawSync } from "node:zlib";

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const UTF8_FLAG = 0x0800;
const DESCRIPTOR_FLAG = 0x0008;
// 允许：deflate 压缩级别提示（0x2/0x4）、数据描述符（0x8）、UTF-8 文件名（0x800）。其余标志（加密/分卷/补丁等）拒绝。
const ALLOWED_FLAGS = 0x080e;

export const DEFAULT_SAFE_ZIP_LIMITS = Object.freeze({
  maxArchiveBytes: 128 * 1024 * 1024,
  maxEntries: 4096,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxRatio: 200,
  ratioFloorBytes: 1024 * 1024,
});

export const SAFE_ZIP_POLICY = Object.freeze({
  zip64: "reject",
  encryption: "reject",
  multiDisk: "reject",
  methods: "store(0) and deflate(8) only; CRC32 and uncompressed size verified for every entry",
  duplicateNames: "reject exact, separator-normalized and case-folded duplicates",
  entryNames: "reject absolute paths, backslashes, . / .. segments, drive prefixes, control characters and symlink/special entries",
  eocd: "single EOCD whose comment ends exactly at EOF; central directory ends exactly at EOCD; no SFX prefix or non-zero gaps",
  rewrite: "undeclared entries copy original local record bytes (header+name+extra+compressed data+descriptor) verbatim",
});

export class SafeZipError extends Error {
  constructor(message, code = "safe_zip_error") {
    super(message);
    this.name = "SafeZipError";
    this.code = code;
  }
}

const refuse = (message, code) => {
  throw new SafeZipError(message, code);
};

function limitsWith(overrides = {}) {
  const out = { ...DEFAULT_SAFE_ZIP_LIMITS };
  for (const key of Object.keys(DEFAULT_SAFE_ZIP_LIMITS)) {
    if (overrides && overrides[key] !== undefined) {
      const value = Number(overrides[key]);
      if (!Number.isFinite(value) || value <= 0) refuse(`非法 ZIP 预算 ${key}`, "bad_limit");
      out[key] = value;
    }
  }
  return out;
}

function crcOf(bytes) {
  return Number(zlibCrc32(bytes)) >>> 0;
}

/** ZIP 条目名是否安全（不含逃逸、反斜杠、控制字符、盘符或空段）。 */
export function isSafeEntryName(name) {
  if (typeof name !== "string" || name.length === 0 || name.length > 1024) return false;
  if (name.includes("\\") || /[\0-\x1f\x7f]/.test(name)) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const body = name.endsWith("/") ? name.slice(0, -1) : name;
  if (!body) return false;
  const segments = body.split("/");
  for (const seg of segments) if (seg === "" || seg === "." || seg === "..") return false;
  return true;
}

export function assertSafeEntryName(name) {
  if (!isSafeEntryName(name)) refuse(`ZIP 条目名不安全或不规范：${JSON.stringify(name)}`, "unsafe_entry_name");
  return name;
}

function walkExtra(buffer, start, length, where) {
  const end = start + length;
  if (length < 0 || end > buffer.length) refuse(`${where} extra 字段越界`, "bad_extra");
  let at = start;
  while (at < end) {
    if (at + 4 > end) refuse(`${where} extra 字段尾部残缺`, "bad_extra");
    const id = buffer.readUInt16LE(at);
    const size = buffer.readUInt16LE(at + 2);
    if (at + 4 + size > end) refuse(`${where} extra 字段长度越界`, "bad_extra");
    if (id === 0x0001) refuse(`${where} 含 ZIP64 extra 字段，拒绝处理 ZIP64`, "zip64_unsupported");
    if (id === 0x9901 || id === 0x0017) refuse(`${where} 含加密相关 extra 字段，拒绝加密包`, "encrypted");
    at += 4 + size;
  }
  if (at !== end) refuse(`${where} extra 字段未对齐`, "bad_extra");
}

function decodeEntryName(raw, utf8, where) {
  if (raw.length === 0 || raw.includes(0)) refuse(`${where} 文件名为空或含 NUL`, "bad_entry_name");
  if (utf8) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      refuse(`${where} 文件名不是合法 UTF-8`, "bad_entry_name_encoding");
    }
  }
  for (const byte of raw) if (byte >= 0x80) refuse(`${where} 非 UTF-8 高位文件名不支持（防编码歧义）`, "bad_entry_name_encoding");
  return raw.toString("latin1");
}

function findUniqueEocd(buffer) {
  const minAt = Math.max(0, buffer.length - 22 - 0xffff);
  const candidates = [];
  for (let at = buffer.length - 22; at >= minAt; at--) {
    if (buffer.readUInt32LE(at) !== EOCD) continue;
    const commentLength = buffer.readUInt16LE(at + 20);
    if (at + 22 + commentLength !== buffer.length) continue;
    candidates.push(at);
  }
  if (candidates.length === 0) refuse("找不到与文件末尾精确吻合的 EOCD（可能有尾随字节、截断或假 EOCD）", "bad_eocd");
  if (candidates.length !== 1) refuse("文件末尾范围内出现多个看似有效的 EOCD（假 EOCD 注入），拒绝处理", "ambiguous_eocd");
  return candidates[0];
}

function toBuffer(input, limits) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === "string") {
    const st = statSync(input);
    if (!st.isFile()) refuse(`不是普通文件：${input}`, "not_regular_file");
    if (st.size > limits.maxArchiveBytes) refuse(`ZIP 文件超过大小上限（${st.size} 字节）`, "archive_too_large");
    return readFileSync(input);
  }
  refuse("ZIP 输入必须是 Buffer 或文件路径", "bad_input");
  return null;
}

function buildLocalRecord(nameBytes, flags, method, modTime, modDate, crc, compressedSize, size, payload) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL, 0);
  header.writeUInt16LE(20, 4); // 2.0（deflate）
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(modTime, 10);
  header.writeUInt16LE(modDate, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(size, 22);
  header.writeUInt16LE(nameBytes.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, nameBytes, payload]);
}

function buildCentralRecord(record) {
  const nameBytes = record.nameBytes;
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL, 0);
  header.writeUInt16LE(20, 4); // version made by: DOS 2.0
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(record.flags, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt16LE(record.modTime, 12);
  header.writeUInt16LE(record.modDate, 14);
  header.writeUInt32LE(record.crc, 16);
  header.writeUInt32LE(record.compressedSize, 20);
  header.writeUInt32LE(record.size, 24);
  header.writeUInt16LE(nameBytes.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(record.external || 0, 38);
  header.writeUInt32LE(record.localOffset >>> 0, 42);
  return Buffer.concat([header, nameBytes]);
}

class SafeZipArchive {
  constructor(buffer, records, sorted, summary, limits) {
    this.source = buffer;
    this.buffer = buffer;
    this.records = records; // 中央目录顺序，含目录项
    this.sorted = sorted; // 物理 localOffset 顺序
    this.summary = summary;
    this.directory = summary; // 兼容旧代码的字段名
    this.limits = limits;
    this.policy = SAFE_ZIP_POLICY;
    this.zip64 = false;
    this.encrypted = false;
    this.multiDisk = false;
    this.entries = new Map(); // 非目录文件：name -> record
    this.allByName = new Map();
    for (const record of records) {
      this.allByName.set(record.name, record);
      if (!record.isDirectory) this.entries.set(record.name, record);
    }
    this.names = [...this.entries.keys()];
  }

  has(name) {
    return this.allByName.has(name);
  }

  hasFile(name) {
    return this.entries.has(name);
  }

  get(name) {
    return this.allByName.get(name) ?? null;
  }

  entrySize(name) {
    return this.allByName.get(name)?.size;
  }

  /** 预检时已解压并通过 CRC/长度核验的字节副本。 */
  read(name) {
    const record = this.allByName.get(name);
    if (!record) return null;
    return Buffer.from(record.data);
  }

  readText(name) {
    const record = this.allByName.get(name);
    if (!record) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(record.data);
    } catch {
      refuse(`条目「${name}」不是合法 UTF-8 文本`, "bad_xml_encoding");
    }
  }

  close() {}

  /**
   * 纯内存重写出新 Buffer。changes 可以是 Map/普通对象（值 Buffer/string/null，null 表示删除，未知名表示新增），
   * 也可以是 { replacements, additions, deletions }。未声明变更的条目本地记录逐字节照搬。
   */
  rewrite(changes, options = {}) {
    return rewriteSafeZip(this, changes, options);
  }
}

/** 严格预检整个 ZIP，返回 SafeZipArchive。所有条目在返回前都已解压、核 CRC 与长度。 */
export function openSafeZip(input, limitOverrides = {}) {
  const limits = limitsWith(limitOverrides);
  const buffer = toBuffer(input, limits);
  if (buffer.length > limits.maxArchiveBytes) refuse(`ZIP 文件超过大小上限（${buffer.length} 字节）`, "archive_too_large");
  if (buffer.length < 22) refuse("文件太小，不是有效 ZIP", "not_zip");

  const eocd = findUniqueEocd(buffer);
  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const diskCount = buffer.readUInt16LE(eocd + 8);
  const count = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    refuse("ZIP64 条目数/偏移哨兵，拒绝处理 ZIP64", "zip64_unsupported");
  }
  if (disk !== 0 || centralDisk !== 0 || diskCount !== count) refuse("分卷（多磁盘）ZIP 不受支持，拒绝处理", "multi_disk");
  // 紧随 EOCD 的 ZIP64 locator 或 EOCD64 签名。
  if (eocd >= 20 && buffer.readUInt32LE(eocd - 20) === EOCD64_LOCATOR) refuse("检测到 ZIP64 locator，拒绝处理 ZIP64", "zip64_unsupported");
  if (eocd >= 56 && buffer.readUInt32LE(eocd - 56) === EOCD64) refuse("检测到 ZIP64 EOCD，拒绝处理 ZIP64", "zip64_unsupported");
  if (count > limits.maxEntries || count > 0xffff) refuse(`ZIP 条目太多（${count}，上限 ${limits.maxEntries}）`, "too_many_entries");
  if (centralOffset < 0 || centralSize < 0 || centralOffset + centralSize !== eocd) {
    refuse("中央目录边界与 EOCD 不精确吻合（可能有隐藏数据、数字签名尾部或假偏移）", "bad_directory_bounds");
  }

  const records = [];
  const byExact = new Map();
  const byFolded = new Map();
  let at = centralOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < count; index++) {
    if (at + 46 > eocd || buffer.readUInt32LE(at) !== CENTRAL) refuse("中央目录记录损坏或数量与 EOCD 不符", "bad_directory");
    const versionNeeded = buffer.readUInt16LE(at + 6);
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const modTime = buffer.readUInt16LE(at + 12);
    const modDate = buffer.readUInt16LE(at + 14);
    const crc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const diskStart = buffer.readUInt16LE(at + 34);
    const internal = buffer.readUInt16LE(at + 36);
    const external = buffer.readUInt32LE(at + 38);
    const localOffset = buffer.readUInt32LE(at + 42);
    const centralStart = at;
    const centralEnd = at + 46 + nameLength + extraLength + commentLength;

    if (centralEnd > eocd) refuse("中央目录记录长度越界", "bad_directory");
    if (versionNeeded >= 45 || compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      refuse("条目使用 ZIP64 或 versionNeeded>=45，拒绝处理", "zip64_unsupported");
    }
    if (diskStart !== 0) refuse("条目位于非 0 分卷，拒绝处理", "multi_disk");
    if ((flags & 0x1) || (flags & 0x40) || (flags & 0x2000)) refuse("检测到加密条目或强加密标志，拒绝处理", "encrypted");
    if ((flags & ~ALLOWED_FLAGS) !== 0) refuse(`条目带不支持或不安全的标志位 0x${flags.toString(16)}`, "unsupported_flags");
    if (method !== 0 && method !== 8) refuse(`条目使用不支持的压缩方法 ${method}（只支持 0/8）`, "unsupported_method");

    const nameBytes = Buffer.from(buffer.subarray(at + 46, at + 46 + nameLength));
    const name = decodeEntryName(nameBytes, (flags & UTF8_FLAG) !== 0, `中央目录第 ${index + 1} 项`);
    assertSafeEntryName(name);
    const folded = name.toLowerCase();
    if (byExact.has(name) || byFolded.has(folded)) refuse(`ZIP 含重复条目名（或仅大小写不同）：「${name}」`, "duplicate_entry");
    walkExtra(buffer, at + 46 + nameLength, extraLength, `中央目录「${name}」`);

    const unixType = (external >>> 16) & 0o170000;
    if (unixType === 0o120000) refuse(`ZIP 条目「${name}」是符号链接，拒绝处理`, "symlink_entry");
    if (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
      refuse(`ZIP 条目「${name}」不是普通文件或目录（类型 ${unixType.toString(8)}）`, "special_entry");
    }
    const isDirectory = name.endsWith("/");
    if (size > limits.maxEntryBytes) refuse(`条目「${name}」解压后 ${size} 字节，超过单条目预算 ${limits.maxEntryBytes}`, "entry_too_large");
    totalUncompressed += size;
    if (totalUncompressed > limits.maxTotalBytes) refuse(`ZIP 解压总预算超限（>${limits.maxTotalBytes} 字节，疑似 ZIP 炸弹）`, "total_too_large");
    if (size > limits.ratioFloorBytes && (compressedSize === 0 || size / compressedSize > limits.maxRatio)) {
      refuse(`条目「${name}」压缩比异常（${size}/${compressedSize}，疑似 ZIP 炸弹）`, "zip_bomb_ratio");
    }

    // 本地头核验
    if (localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== LOCAL) {
      refuse(`条目「${name}」本地文件头签名或位置损坏`, "bad_local_header");
    }
    const lFlags = buffer.readUInt16LE(localOffset + 6);
    const lMethod = buffer.readUInt16LE(localOffset + 8);
    const lCrc = buffer.readUInt32LE(localOffset + 14);
    const lCsize = buffer.readUInt32LE(localOffset + 18);
    const lUsize = buffer.readUInt32LE(localOffset + 22);
    const lNameLength = buffer.readUInt16LE(localOffset + 26);
    const lExtraLength = buffer.readUInt16LE(localOffset + 28);
    if ((lFlags & 0x1) || (lFlags & 0x40)) refuse(`条目「${name}」本地头是加密状态`, "encrypted");
    if (lFlags !== flags || lMethod !== method) refuse(`条目「${name}」本地头与中央目录的标志/压缩方法不一致`, "local_central_mismatch");
    const lNameStart = localOffset + 30;
    const dataStart = lNameStart + lNameLength + lExtraLength;
    if (dataStart > centralOffset) refuse(`条目「${name}」本地头越过中央目录`, "bad_local_header");
    if (!nameBytes.equals(buffer.subarray(lNameStart, lNameStart + lNameLength))) {
      refuse(`条目「${name}」本地文件名与中央目录文件名不一致（混淆攻击）`, "local_name_mismatch");
    }
    walkExtra(buffer, lNameStart + lNameLength, lExtraLength, `本地头「${name}」`);

    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) refuse(`条目「${name}」压缩数据越界到中央目录之后`, "data_out_of_bounds");

    let recordEnd = dataEnd;
    if ((flags & DESCRIPTOR_FLAG) !== 0) {
      if (lCrc !== 0 && lCrc !== crc) refuse(`条目「${name}」本地头 CRC 与中央目录冲突`, "descriptor_mismatch");
      if (lCsize !== 0 && lCsize !== compressedSize) refuse(`条目「${name}」本地头压缩大小冲突`, "descriptor_mismatch");
      if (lUsize !== 0 && lUsize !== size) refuse(`条目「${name}」本地头解压大小冲突`, "descriptor_mismatch");
      if (dataEnd + 16 <= centralOffset && buffer.readUInt32LE(dataEnd) === DESCRIPTOR) {
        if (buffer.readUInt32LE(dataEnd + 4) === crc && buffer.readUInt32LE(dataEnd + 8) === compressedSize && buffer.readUInt32LE(dataEnd + 12) === size) {
          recordEnd = dataEnd + 16;
        }
      }
      if (recordEnd === dataEnd) {
        if (dataEnd + 12 > centralOffset) refuse(`条目「${name}」数据描述符越界`, "bad_descriptor");
        if (buffer.readUInt32LE(dataEnd) !== crc || buffer.readUInt32LE(dataEnd + 4) !== compressedSize || buffer.readUInt32LE(dataEnd + 8) !== size) {
          refuse(`条目「${name}」数据描述符 CRC/大小与中央目录不符`, "descriptor_mismatch");
        }
        recordEnd = dataEnd + 12;
      }
    } else {
      if (lCrc !== crc || lCsize !== compressedSize || lUsize !== size) {
        refuse(`条目「${name}」本地头 CRC/大小与中央目录不一致`, "local_central_mismatch");
      }
    }

    const record = {
      name,
      nameBytes,
      index,
      versionNeeded,
      flags,
      method,
      modTime,
      modDate,
      crc,
      compressedSize,
      size,
      diskStart,
      internal,
      external,
      localOffset,
      dataStart,
      dataEnd,
      recordEnd,
      centralStart,
      centralEnd,
      isDirectory,
      encrypted: false,
      zip64: false,
    };
    records.push(record);
    byExact.set(name, record);
    byFolded.set(folded, record);
    at = centralEnd;
  }

  if (at !== eocd) refuse("中央目录末尾与 EOCD 之间存在未声明数据", "bad_directory_bounds");

  const sorted = [...records].sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const expectedStart = i === 0 ? 0 : sorted[i - 1].recordEnd;
    if (i === 0 && r.localOffset !== 0) refuse("ZIP 在第一个本地记录前有前缀数据（非纯 ZIP/SFX），拒绝处理", "sfx_prefix");
    if (r.localOffset < expectedStart) refuse(`条目「${r.name}」本地记录互相重叠或顺序错乱`, "overlapping_entries");
    for (let p = expectedStart; p < r.localOffset; p++) {
      if (buffer[p] !== 0) refuse(`条目「${r.name}」之间含非零隐藏填充数据`, "hidden_gap_data");
    }
    r.localRecord = buffer.subarray(r.localOffset, r.recordEnd);
    const nextOffset = i + 1 < sorted.length ? sorted[i + 1].localOffset : centralOffset;
    r.gapAfter = buffer.subarray(r.recordEnd, nextOffset);
  }

  // 全部条目先解压并核 CRC 与真实长度（带 maxOutputLength 防超额膨胀）。
  for (const r of records) {
    const compressed = buffer.subarray(r.dataStart, r.dataEnd);
    let data;
    if (r.method === 0) {
      if (compressed.length !== r.size) refuse(`存储条目「${r.name}」大小不符`, "size_mismatch");
      data = Buffer.from(compressed);
    } else {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: Math.max(1, limits.maxEntryBytes) });
      } catch (error) {
        refuse(`条目「${r.name}」解压失败（可能损坏或超预算）：${error && error.message ? error.message : error}`, "inflate_failed");
      }
    }
    if (data.length !== r.size) refuse(`条目「${r.name}」真实解压长度 ${data.length} 与目录 ${r.size} 不一致`, "size_mismatch");
    const actualCrc = crcOf(data);
    if (actualCrc !== r.crc) refuse(`条目「${r.name}」CRC32 校验失败（目录 ${r.crc.toString(16)} != 实际 ${actualCrc.toString(16)}）`, "crc_mismatch");
    r.data = data;
  }

  const comment = Buffer.from(buffer.subarray(eocd + 22, eocd + 22 + buffer.readUInt16LE(eocd + 20)));
  return new SafeZipArchive(buffer, records, sorted, {
    disk: 0,
    centralDisk: 0,
    eocdAt: eocd,
    directoryOffset: centralOffset,
    directorySize: centralSize,
    count,
    comment,
    zip64: false,
  }, limits);
}

export const precheckZip = openSafeZip;
export const createSafeZip = openSafeZip;

function normalizeChanges(changes, options) {
  const replacements = new Map();
  const additions = new Map();
  const deletions = new Set();

  const put = (target, key, value) => {
    assertSafeEntryName(String(key));
    const name = String(key);
    if (value === null) {
      deletions.add(name);
      replacements.delete(name);
      additions.delete(name);
      return;
    }
    let buf;
    if (Buffer.isBuffer(value)) buf = Buffer.from(value);
    else if (typeof value === "string") buf = Buffer.from(value, "utf8");
    else if (value instanceof Uint8Array) buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    else refuse(`条目「${name}」的替换内容必须是 Buffer、字符串或 null`, "bad_replacement");
    target.set(name, buf);
    deletions.delete(name);
  };

  const isBag = changes && typeof changes === "object" && !(changes instanceof Map) && !Buffer.isBuffer(changes) &&
    (Object.hasOwn(changes, "replacements") || Object.hasOwn(changes, "additions") || Object.hasOwn(changes, "deletions"));

  if (isBag) {
    for (const [k, v] of entriesOf(changes.replacements)) put(replacements, k, v);
    for (const [k, v] of entriesOf(changes.additions)) put(additions, k, v);
    for (const name of changes.deletions || []) put(replacements, name, null);
  } else {
    for (const [k, v] of entriesOf(changes)) {
      if (v === null) put(replacements, k, null);
      else put(replacements, k, v);
    }
  }
  for (const name of options.deletions || []) {
    deletions.add(name);
    replacements.delete(name);
    additions.delete(name);
  }
  for (const [k, v] of entriesOf(options.additions)) put(additions, k, v);
  return { replacements, additions, deletions };
}

function* entriesOf(mapLike) {
  if (!mapLike) return;
  if (mapLike instanceof Map) {
    yield* mapLike.entries();
    return;
  }
  if (typeof mapLike[Symbol.iterator] === "function" && typeof mapLike !== "string" && !Buffer.isBuffer(mapLike)) {
    for (const pair of mapLike) yield pair;
    return;
  }
  for (const key of Object.keys(mapLike)) yield [key, mapLike[key]];
}

/** 返回新 ZIP Buffer（不落盘，由原子写入器负责落盘）。 */
export function rewriteSafeZip(archiveOrBuffer, changes = new Map(), options = {}) {
  const archive = archiveOrBuffer instanceof SafeZipArchive ? archiveOrBuffer : openSafeZip(archiveOrBuffer, options.limits || {});
  const limits = options.limits ? limitsWith({ ...archive.limits, ...options.limits }) : archive.limits;
  const { replacements, additions, deletions } = normalizeChanges(changes, options);
  // 直接传 Map/普通对象时，包里已有的名字是替换，包里还没有的名字是新增。
  for (const [key, value] of [...replacements.entries()]) {
    if (!archive.allByName.has(key)) {
      if (additions.has(key)) refuse(`条目「${key}」被重复声明新增`, "conflicting_change");
      replacements.delete(key);
      additions.set(key, value);
    }
  }
  const source = archive.source;
  const storeNames = new Set(options.storeNames || ["mimetype"]);
  for (const key of [...replacements.keys(), ...additions.keys()]) {
    assertSafeEntryName(key);
    if (deletions.has(key)) refuse(`条目「${key}」同时被声明替换和删除`, "conflicting_change");
  }
  for (const name of deletions) {
    if (!archive.allByName.has(name) && !options.allowMissingDeletes) refuse(`要删除的条目「${name}」不存在`, "missing_entry");
  }

  const chunks = [];
  const centralItems = [];
  let position = 0;
  const seen = new Set();

  const append = (buf) => {
    chunks.push(buf);
    position += buf.length;
  };

  for (const record of archive.sorted) {
    if (deletions.has(record.name)) continue;
    const replacement = replacements.get(record.name);
    if (replacement === undefined) {
      // 未改：本地记录原字节 + 原间隙字节原样拼回。
      append(record.localRecord);
      append(record.gapAfter);
      const header = Buffer.from(source.subarray(record.centralStart, record.centralStart + 46));
      const newOffset = position - record.gapAfter.length - record.localRecord.length;
      header.writeUInt32LE(newOffset, 42);
      centralItems.push({ unchanged: true, header, tail: Buffer.from(source.subarray(record.centralStart + 46, record.centralEnd)), localOffset: newOffset });
      seen.add(record.name);
      continue;
    }
    const nameBytes = record.nameBytes;
    const content = replacement;
    if (content.length > limits.maxEntryBytes) refuse(`新条目「${record.name}」超过单条目预算`, "entry_too_large");
    const store = storeNames.has(record.name) || record.isDirectory;
    const method = store ? 0 : 8;
    const payload = store ? Buffer.from(content) : deflateRawSync(content, { level: 6 });
    const flags = UTF8_FLAG;
    const crc = crcOf(content);
    const localOffset = position;
    const localBuf = buildLocalRecord(nameBytes, flags, method, record.modTime, record.modDate, crc, payload.length, content.length, payload);
    append(localBuf);
    append(record.gapAfter);
    centralItems.push({
      unchanged: false,
      nameBytes,
      record,
      flags,
      method,
      crc,
      compressedSize: payload.length,
      size: content.length,
      localOffset,
    });
    seen.add(record.name);
  }

  for (const [name, content] of additions) {
    if (archive.allByName.has(name) || deletions.has(name) || replacements.has(name)) {
      refuse(`新增条目「${name}」与已有条目或被替换条目重名`, "duplicate_entry");
    }
    assertSafeEntryName(name);
    if (content.length > limits.maxEntryBytes) refuse(`新增条目「${name}」超过单条目预算`, "entry_too_large");
    const nameBytes = Buffer.from(name, "utf8");
    const store = storeNames.has(name);
    const method = store ? 0 : 8;
    const payload = store ? Buffer.from(content) : deflateRawSync(content, { level: 6 });
    const flags = UTF8_FLAG;
    const crc = crcOf(content);
    const localOffset = position;
    const localBuf = buildLocalRecord(nameBytes, flags, method, 0, (44 << 9) | (1 << 5) | 1, crc, payload.length, content.length, payload);
    append(localBuf);
    centralItems.push({ unchanged: false, nameBytes, record: null, flags, method, crc, compressedSize: payload.length, size: content.length, localOffset });
    seen.add(name);
  }

  if (centralItems.length > 0xffff) refuse("重写后条目超过 65535", "too_many_entries");
  const centralStart = position;
  for (const item of centralItems) {
    if (item.unchanged) {
      append(item.header);
      append(item.tail);
    } else if (item.record) {
      // 已存在条目：保留原中央目录的名字/extra/注释/外部属性，只改压缩与偏移相关字段。
      const header = Buffer.from(source.subarray(item.record.centralStart, item.record.centralStart + 46));
      header.writeUInt16LE(Math.max(20, item.record.versionNeeded >= 45 ? 20 : item.record.versionNeeded), 6);
      header.writeUInt16LE(item.flags, 8);
      header.writeUInt16LE(item.method, 10);
      header.writeUInt32LE(item.crc, 16);
      header.writeUInt32LE(item.compressedSize, 20);
      header.writeUInt32LE(item.size, 24);
      header.writeUInt16LE(item.localOffset >= 0xffffffff ? 0 : item.localOffset, 42);
      // extra 中不含 ZIP64（预检已拒），长度不变，原 tail 照搬。
      append(header);
      append(Buffer.from(source.subarray(item.record.centralStart + 46, item.record.centralEnd)));
    } else {
      append(buildCentralRecord(item));
    }
  }
  const centralSize = position - centralStart;
  const eocdBuf = Buffer.alloc(22);
  eocdBuf.writeUInt32LE(EOCD, 0);
  eocdBuf.writeUInt16LE(0, 4);
  eocdBuf.writeUInt16LE(0, 6);
  eocdBuf.writeUInt16LE(centralItems.length, 8);
  eocdBuf.writeUInt16LE(centralItems.length, 10);
  eocdBuf.writeUInt32LE(centralSize, 12);
  eocdBuf.writeUInt32LE(centralStart, 16);
  eocdBuf.writeUInt16LE(archive.summary.comment.length, 20);
  append(eocdBuf);
  append(archive.summary.comment);

  if (position > limits.maxArchiveBytes) refuse("重写后的 ZIP 超过归档大小预算", "archive_too_large");
  const out = Buffer.concat(chunks, position);
  // 自检：新包本身必须通过同一套严格 ZIP 预检，避免把内部结构错误交给发布步骤。
  openSafeZip(out, limits);
  return out;
}

/** 供测试与后写核验读取某个条目的原始本地记录切片（header..descriptor 末尾）。 */
export function localRecordBytes(input, name) {
  const archive = openSafeZip(input);
  const record = archive.get(name);
  if (!record) return null;
  return Buffer.from(archive.source.subarray(record.localOffset, record.recordEnd));
}
