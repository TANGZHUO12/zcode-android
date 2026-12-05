// 打 APK（zip）包：以 aapt2 link 出来的包为底，追加或覆盖文件，并按需要对齐条目。
// 纯 Node，不依赖 zip / zipalign —— 手机上没有 zipalign，模型也不能执行下载来的程序。
//
// 当库用：import { pack, readZip } from "./apkzip.mjs"
//   pack({ out, base?, drop?, add?, addDir? })   → { entries, bytes }
// 当命令用：node apkzip.mjs spec.json（字段同上）
//
// 对齐规则（照 zipalign）：不压缩的条目默认 4 字节对齐；resources.arsc 必须不压缩、4 字节对齐
// （安卓 11 起装包时会查）；不压缩的 .so 按 16 KB 对齐（新设备的页大小）。做法是用本地文件头里的
// 扩展字段填 0，把数据起点推到对齐位置。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(buffer) {
  let c = 0xffffffff;
  for (const b of buffer) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 读一个 zip 的条目：名字、压缩方式、校验和、原始数据（保持原来的压缩，不解压）。不支持 zip64，APK 用不到。 */
export function readZip(file) {
  const buf = readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`不是 zip（找不到结尾记录）：${file}`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 的中央目录坏了");
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip 的本地文件头坏了：${name}`);
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    entries.push({ name, method, crc, size, data: buf.subarray(dataAt, dataAt + compSize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const matches = (name, pattern) =>
  new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(name);

/** 一条条目最终怎么存：resources.arsc 一定不压缩；不压缩的条目按类型对齐。 */
function plan(entry) {
  const e = { ...entry };
  if (e.name === "resources.arsc") e.method = 0;
  e.align = e.align ?? (e.method === 0 ? (e.name.endsWith(".so") ? 16384 : 4) : 0);
  return e;
}

function writeZip(out, list) {
  const local = [], central = [];
  let offset = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of list) {
    const nameBuf = Buffer.from(e.name, "utf8");
    // 扩展字段本身有 4 个字节的头，不够 4 个字节就多让一格。
    let pad = 0;
    if (e.align) {
      pad = (e.align - ((offset + 30 + nameBuf.length) % e.align)) % e.align;
      if (pad > 0 && pad < 4) pad += e.align;
    }
    const extra = Buffer.alloc(pad);
    if (pad >= 4) { extra.writeUInt16LE(0xffff, 0); extra.writeUInt16LE(pad - 4, 2); }
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(e.method, 8);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(e.crc, 14);
    header.writeUInt32LE(e.data.length, 18);
    header.writeUInt32LE(e.size, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(pad, 28);
    local.push(header, nameBuf, extra, e.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(0x031e, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += header.length + nameBuf.length + pad + e.data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(list.length, 8);
  eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.concat([...local, cd, eocd]));
  return offset + cd.length + eocd.length;
}

/** 列出目录下的全部文件（相对路径），可以按后缀过滤。 */
export function walk(dir, base = "", filter = () => true) {
  const out = [];
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of names) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(join(dir, entry.name), rel, filter));
    else if (entry.isFile() && filter(rel)) out.push({ name: rel, from: join(dir, entry.name) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 打包。
 *   out     输出文件
 *   base    底包（aapt2 link 的产物），它的条目原样搬过来；会被 add / addDir 里同名的覆盖
 *   drop    从底包里丢掉的条目（支持 * 通配），比如 ["META-INF/*"]
 *   add     [{ name, from, compress?, align? }] 追加或覆盖的条目
 *   addDir  [{ from, prefix?, include? }] 把目录下的文件按相对路径装进去
 */
export function pack({ out, base, drop = [], add = [], addDir = [] }) {
  const adds = [...add];
  for (const d of addDir) {
    const prefix = d.prefix ? d.prefix.replace(/^\//, "").replace(/\/$/, "") + "/" : "";
    adds.push(...walk(d.from, "", d.include ?? (() => true)).map((f) => ({ ...f, name: prefix + f.name })));
  }
  // 同名时以先出现的为准；底包里同名的条目在原来的位置被换掉（清单、resources.arsc 还排在前面）。
  const byName = new Map();
  for (const a of adds) if (!byName.has(a.name)) byName.set(a.name, a);
  const makeEntry = (a) => {
    const raw = readFileSync(a.from);
    const compress = a.compress ?? a.name !== "resources.arsc";
    return plan({ name: a.name, method: compress ? 8 : 0, crc: crc32(raw), size: raw.length, data: compress ? deflateRawSync(raw, { level: 6 }) : raw, align: a.align });
  };
  const list = [];
  if (base) {
    for (const entry of readZip(base)) {
      if (drop.some((p) => matches(entry.name, p))) continue;
      const override = byName.get(entry.name);
      if (override) {
        byName.delete(entry.name);
        list.push(makeEntry(override));
      } else {
        list.push(plan(entry));
      }
    }
  }
  for (const a of byName.values()) list.push(makeEntry(a));
  const bytes = writeZip(out, list);
  return { entries: list.map((e) => e.name), bytes };
}

// 当命令用：node apkzip.mjs spec.json（字段同 pack）。被别的模块 import 时不执行这一段。
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const { entries, bytes } = pack(spec);
  console.log(`apkzip: ${spec.out}，${entries.length} 个条目，${bytes} 字节`);
}
