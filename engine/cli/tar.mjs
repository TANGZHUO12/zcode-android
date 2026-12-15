// 流式 tar 读取与安全解包（1.6.7）。
//
// 不依赖系统 tar 的解包行为（手机上是 toybox）：
//   - gzip 走 Node 内置 zlib.createGunzip()；
//   - xz 走系统 `xz -dc` 子进程管道，Node 这边流式解析 512 字节 tar 头。
//
// 安全检查（全部在落盘前拦住）：
//   - 绝对路径、空字节、.. 组件，一律拒绝；
//   - 软链 / 硬链目标逃出根目录（或软链目标为绝对路径），一律拒绝；
//   - 路径经过了压缩包自己建的软链，一律拒绝（「软链 a -> .」加「软链 a/b -> ..」按字面都在根目录里，实际已经出去了）；
//   - 字符设备、块设备、FIFO 设备节点，一律拒绝；
//   - 支持 GNU 长文件名（L）/ 长链接名（K）和 PAX 扩展头（x / g）；
//   - 保留可执行位；
//   - tar-xz-pick 只把指定的目标文件流式落盘，其余条目流过直接丢弃，绝不把整包解到磁盘。
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  symlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep } from "node:path";
import { createGunzip } from "node:zlib";

const BLOCK = 512;

function isZeroBlock(buf) {
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function readString(buf, start, end) {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop += 1;
  return buf.subarray(start, stop).toString("utf8");
}

function readNumber(buf, start, end) {
  // GNU base-256 编码（最高位为 1）
  if ((buf[start] & 0x80) !== 0) {
    let value = BigInt(buf[start] & 0x7f);
    for (let i = start + 1; i < end; i += 1) {
      value = (value << 8n) | BigInt(buf[i]);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("压缩包里有超出范围的文件大小");
    }
    return Number(value);
  }
  const text = readString(buf, start, end).trim();
  if (!text) return 0;
  const parsed = parseInt(text, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error("压缩包头部的数字字段损坏");
  }
  return parsed;
}

function parsePax(buffer) {
  const result = {};
  const text = buffer.toString("utf8");
  let offset = 0;
  while (offset < text.length) {
    const space = text.indexOf(" ", offset);
    if (space < 0) break;
    const len = parseInt(text.slice(offset, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, offset + len);
    const trimmed = record.endsWith("\n") ? record.slice(0, -1) : record;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      result[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
    }
    offset += len;
  }
  return result;
}

/** 校验并规范化归档内路径（禁止绝对路径、空字节、.. 组件）。返回相对路径（不含前导 ./）。 */
export function sanitizeEntryPath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("压缩包里有空路径条目，拒绝解包");
  }
  if (rawPath.includes("\0")) {
    throw new Error("压缩包里有非法空字节路径，拒绝解包");
  }
  const unified = rawPath.replaceAll("\\", "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified)) {
    throw new Error(`压缩包里包含绝对路径（${rawPath}），拒绝解包`);
  }
  const rawParts = unified.split("/");
  const clean = [];
  for (const part of rawParts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new Error(`压缩包里包含越权路径（${rawPath}），拒绝解包`);
    }
    clean.push(part);
  }
  return clean.join("/");
}

/** 确认目标路径严格落在 rootDir 之内（防止软链/硬链逃逸）。 */
function assertInsideRoot(rootDir, candidatePath, label) {
  const root = resolve(rootDir);
  const full = resolve(candidatePath);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(`压缩包里的${label}逃出了目标目录，拒绝解包`);
  }
  return full;
}

/** 校验软链目标：禁止绝对路径，相对路径从软链所在目录解析后不能逃出 rootDir。 */
function validateSymlinkTarget(rootDir, linkRelPath, rawTarget) {
  if (typeof rawTarget !== "string" || rawTarget.length === 0) {
    throw new Error(`压缩包里的软链（${linkRelPath}）目标为空，拒绝解包`);
  }
  if (rawTarget.includes("\0")) {
    throw new Error(`压缩包里的软链（${linkRelPath}）目标含非法字符，拒绝解包`);
  }
  const unified = rawTarget.replaceAll("\\", "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified)) {
    throw new Error(`压缩包里的软链（${linkRelPath} -> ${rawTarget}）指向绝对路径，拒绝解包`);
  }
  const linkDir = dirname(join(rootDir, linkRelPath));
  assertInsideRoot(rootDir, resolve(linkDir, unified), `软链（${linkRelPath} -> ${rawTarget}）`);
}

/** 校验硬链目标：按根目录解析，不能是绝对路径、不能含 .. 逃出 rootDir。 */
function validateHardlinkTarget(rootDir, linkRelPath, rawTarget, stripPrefix) {
  let clean = sanitizeEntryPath(rawTarget);
  if (stripPrefix) {
    const prefix = stripPrefix.endsWith("/") ? stripPrefix : `${stripPrefix}/`;
    if (clean.startsWith(prefix)) clean = clean.slice(prefix.length);
  }
  if (!clean) {
    throw new Error(`压缩包里的硬链（${linkRelPath}）目标无效，拒绝解包`);
  }
  return assertInsideRoot(rootDir, join(rootDir, clean), `硬链（${linkRelPath} -> ${rawTarget}）`);
}

/**
 * 面向 async iterator 的定长字节读取器：从可读流中按精确字节数读取，不把整个归档载入内存。
 */
class StreamReader {
  constructor(readable) {
    this.iter = readable[Symbol.asyncIterator]();
    this.chunks = [];
    this.buffered = 0;
    this.eof = false;
  }

  async fill(needed) {
    while (this.buffered < needed && !this.eof) {
      const { done, value } = await this.iter.next();
      if (done) {
        this.eof = true;
        break;
      }
      if (value && value.length > 0) {
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        this.chunks.push(buf);
        this.buffered += buf.length;
      }
    }
  }

  /** 读取精确 length 字节；流结束且无剩余字节返回 null；中途截断抛错。 */
  async readExact(length) {
    if (length === 0) return Buffer.alloc(0);
    await this.fill(length);
    if (this.buffered === 0) return null;
    if (this.buffered < length) {
      throw new Error("压缩包不完整（数据提前结束了）");
    }
    return this.take(length);
  }

  take(length) {
    if (this.chunks.length > 0 && this.chunks[0].length >= length) {
      const first = this.chunks[0];
      if (first.length === length) {
        this.chunks.shift();
        this.buffered -= length;
        return first;
      }
      const out = first.subarray(0, length);
      this.chunks[0] = first.subarray(length);
      this.buffered -= length;
      return out;
    }
    const out = Buffer.allocUnsafe(length);
    let copied = 0;
    while (copied < length) {
      const first = this.chunks[0];
      const need = length - copied;
      if (first.length <= need) {
        first.copy(out, copied);
        copied += first.length;
        this.chunks.shift();
      } else {
        first.copy(out, copied, 0, need);
        this.chunks[0] = first.subarray(need);
        copied += need;
      }
    }
    this.buffered -= length;
    return out;
  }

  /** 将接下来的 length 字节流式传给 onChunk(buf)，不攒在内存里。 */
  async pipeBytes(length, onChunk) {
    let remaining = length;
    while (remaining > 0) {
      if (this.buffered === 0) {
        await this.fill(1);
        if (this.buffered === 0) {
          throw new Error("压缩包不完整（文件内容提前结束了）");
        }
      }
      const first = this.chunks[0];
      const takeLen = Math.min(remaining, first.length);
      let slice;
      if (takeLen === first.length) {
        slice = this.chunks.shift();
      } else {
        slice = first.subarray(0, takeLen);
        this.chunks[0] = first.subarray(takeLen);
      }
      this.buffered -= takeLen;
      remaining -= takeLen;
      if (onChunk) await onChunk(slice);
    }
  }

  async skip(length) {
    await this.pipeBytes(length, null);
  }

  /** 把流里剩下的读掉、直到结束（不保留）。 */
  async drain() {
    while (!this.eof) {
      const { done } = await this.iter.next();
      if (done) {
        this.eof = true;
        break;
      }
    }
    this.chunks = [];
    this.buffered = 0;
  }
}

function writeChunk(stream, chunk) {
  if (stream.write(chunk)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

function closeWriteStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end((error) => (error ? reject(error) : resolve()));
  });
}

/**
 * 流式遍历 tar 可读流，调用 handler(entry, readData, skipData)。
 */
async function readTarStream(readable, handler) {
  const reader = new StreamReader(readable);
  let zeroCount = 0;
  let globalPax = {};
  let nextPax = null;
  let nextLongName = null;
  let nextLongLink = null;

  for (;;) {
    const header = await reader.readExact(BLOCK);
    if (!header) break;
    if (isZeroBlock(header)) {
      zeroCount += 1;
      if (zeroCount >= 2) {
        // 两个零块之后还有填充零（GNU tar 补到 10KB 边界），得把流读完：不读完的话，上游 xz 子进程的 stdout
        // 一直停在暂停状态、收不到 end，child 的 close 事件永远不来，await exitPromise 就卡死（1.6.8 平板实测：
        // 解包 curl 的 deb 时偶发卡在「解压」，同一个包重跑又好了——取决于最后那截填充零有没有被顺带读掉）。
        await reader.drain();
        break;
      }
      continue;
    }
    zeroCount = 0;

    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 500);
    const mode = readNumber(header, 100, 108);
    let size = readNumber(header, 124, 136);
    const typeByte = header[156];
    const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    let linkname = readString(header, 157, 257);
    let name = prefix ? `${prefix}/${rawName}` : rawName;

    const pad = (BLOCK - (size % BLOCK)) % BLOCK;

    // GNU 长文件名 / 长链接名
    if (typeflag === "L" || typeflag === "K") {
      const data = await reader.readExact(size);
      if (pad) await reader.skip(pad);
      const value = data.toString("utf8").replace(/\0+$/, "");
      if (typeflag === "L") nextLongName = value;
      else nextLongLink = value;
      continue;
    }

    // PAX 扩展头
    if (typeflag === "x" || typeflag === "g") {
      const data = await reader.readExact(size);
      if (pad) await reader.skip(pad);
      const parsed = parsePax(data);
      if (typeflag === "g") globalPax = { ...globalPax, ...parsed };
      else nextPax = { ...(nextPax || {}), ...parsed };
      continue;
    }

    const pax = nextPax ? { ...globalPax, ...nextPax } : globalPax;
    if (pax.path) name = pax.path;
    if (pax.linkpath) linkname = pax.linkpath;
    if (pax.size !== undefined) {
      const paxSize = Number(pax.size);
      if (!Number.isFinite(paxSize) || paxSize < 0) {
        throw new Error("压缩包 PAX 头部的大小字段无效");
      }
      size = paxSize;
    }
    if (nextLongName !== null) name = nextLongName;
    if (nextLongLink !== null) linkname = nextLongLink;
    nextPax = null;
    nextLongName = null;
    nextLongLink = null;

    let consumed = false;
    const readData = async (onChunk) => {
      consumed = true;
      await reader.pipeBytes(size, onChunk);
      const actualPad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (actualPad) await reader.skip(actualPad);
    };
    const skipData = async () => {
      if (consumed) return;
      consumed = true;
      if (size > 0) await reader.skip(size);
      const actualPad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (actualPad) await reader.skip(actualPad);
    };

    await handler({ name, mode, size, typeflag, linkname }, readData, skipData);
    if (!consumed) await skipData();
  }
}

/** 用 gzip 或 xz 打开 tar 流并执行回调，保证子进程和流在结束或出错时干净收尾。 */
async function withCompressedTarStream(archivePath, compression, fn) {
  if (compression === "gzip") {
    const fileStream = createReadStream(archivePath);
    const gunzip = createGunzip();
    fileStream.on("error", (err) => gunzip.destroy(err));
    fileStream.pipe(gunzip);
    try {
      return await fn(gunzip);
    } finally {
      fileStream.destroy();
      gunzip.destroy();
    }
  }
  if (compression === "xz") {
    const spawnXz = (cmd, args) => {
      const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 2048) stderr += chunk.toString("utf8");
      });
      const exitPromise = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      return { child, exitPromise, getStderr: () => stderr };
    };

    const runWithChild = async (cmd, args) => {
      const { child, exitPromise, getStderr } = spawnXz(cmd, args);
      // 先捕获 spawn 本身的 ENOENT 等错误
      const spawnOk = await new Promise((resolve) => {
        child.once("spawn", () => resolve({ ok: true }));
        child.once("error", (error) => resolve({ ok: false, error }));
      });
      if (!spawnOk.ok) {
        await exitPromise.catch(() => {});
        throw spawnOk.error;
      }
      let fnError = null;
      let result;
      try {
        result = await fn(child.stdout);
      } catch (error) {
        fnError = error;
        try {
          child.kill("SIGKILL");
        } catch {
          // 已退出
        }
      }
      // fn 可能没把 stdout 读到 EOF 就返回了（tar 只需要前两段零块）。把剩下的排空，流才会收尾、子进程才会
      // 发 close 事件；不然 await exitPromise 会永远等下去（见 readTarStream 零块那里的说明）。
      child.stdout.resume();
      const { code, signal } = await exitPromise;
      if (fnError) throw fnError;
      if (code !== 0) {
        const errText = getStderr().trim();
        const detail = errText ? `（${errText}）` : signal ? `（信号 ${signal}）` : `（退出码 ${code}）`;
        throw new Error(`xz 解压失败${detail}`);
      }
      return result;
    };

    try {
      return await runWithChild("xz", ["-dc", archivePath]);
    } catch (error) {
      if (error && error.code === "ENOENT") {
        // 开发机未装 xz 时回落到 python3 内置 lzma 流式解压
        try {
          return await runWithChild("python3", [
            "-I",
            "-c",
            "import lzma, shutil, sys\nwith lzma.open(sys.argv[1], 'rb') as f: shutil.copyfileobj(f, sys.stdout.buffer, 65536)\n",
            archivePath,
          ]);
        } catch (pyError) {
          if (pyError && pyError.code === "ENOENT") {
            throw new Error("系统缺少 xz 解压工具，无法解压 .tar.xz 安装包");
          }
          throw pyError;
        }
      }
      throw error;
    }
  }
  if (compression === "none") {
    const fileStream = createReadStream(archivePath);
    try {
      return await fn(fileStream);
    } finally {
      fileStream.destroy();
    }
  }
  throw new Error(`不支持的压缩格式：${compression}`);
}

/**
 * 流式解包 tar.gz 整棵目录树到 destDir（保留相对软链与可执行位）。
 */
export async function extractTarGzTree(
  archivePath,
  destDir,
  { stripPrefix = "", maxEntries = 30_000, maxTotalBytes = 512 * 1024 * 1024, compression = "gzip" } = {},
) {
  mkdirSync(destDir, { recursive: true });
  const prefix = stripPrefix ? (stripPrefix.endsWith("/") ? stripPrefix : `${stripPrefix}/`) : "";
  let entryCount = 0;
  let totalBytes = 0;
  // 这个压缩包自己建了哪些软链。路径的某一级祖先如果是其中之一，后面的写入就会顺着软链走到别处：
  // 「软链 a -> .」再「软链 a/b -> ..」，按字面看 b 的目标还在根目录里，实际解析出去已经是根目录的上一级。
  // 所以：软链只能建在全是真目录的路径上；经过软链的路径一律拒绝。
  const symlinks = new Set();
  const assertNoSymlinkAncestor = (rel) => {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join("/");
      if (symlinks.has(ancestor)) {
        throw new Error(`压缩包里的路径（${rel}）经过了它自己建的软链（${ancestor}），拒绝解包`);
      }
    }
  };
  /** 同一路径上原来是个软链：先把它拆掉再写，别顺着它写。 */
  const dropSymlinkAt = (rel, targetPath) => {
    if (symlinks.delete(rel)) rmSync(targetPath, { force: true });
  };

  await withCompressedTarStream(archivePath, compression, async (stream) => {
    await readTarStream(stream, async (entry, readData, skipData) => {
      // 拒绝设备节点和 FIFO
      if (entry.typeflag === "3" || entry.typeflag === "4" || entry.typeflag === "6") {
        throw new Error(`压缩包里包含设备节点（${entry.name}），拒绝解包`);
      }

      let rel = sanitizeEntryPath(entry.name);
      if (prefix) {
        if (rel === prefix.slice(0, -1)) {
          await skipData();
          return;
        }
        if (rel.startsWith(prefix)) {
          rel = rel.slice(prefix.length);
        } else {
          // 前缀不匹配的顶层文件（若存在）跳过
          await skipData();
          return;
        }
      }
      if (!rel) {
        await skipData();
        return;
      }

      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error(`压缩包里的文件太多（超过 ${maxEntries} 个），拒绝解包`);
      }

      assertNoSymlinkAncestor(rel);
      const targetPath = assertInsideRoot(destDir, join(destDir, rel), `文件（${entry.name}）`);

      if (entry.typeflag === "5") {
        dropSymlinkAt(rel, targetPath);
        mkdirSync(targetPath, { recursive: true });
        await skipData();
        return;
      }

      if (entry.typeflag === "2") {
        // 符号链接
        validateSymlinkTarget(destDir, rel, entry.linkname);
        mkdirSync(dirname(targetPath), { recursive: true });
        rmSync(targetPath, { force: true });
        symlinkSync(entry.linkname, targetPath);
        symlinks.add(rel);
        await skipData();
        return;
      }

      if (entry.typeflag === "1") {
        // 硬链接
        const linkTarget = validateHardlinkTarget(destDir, rel, entry.linkname, stripPrefix);
        mkdirSync(dirname(targetPath), { recursive: true });
        rmSync(targetPath, { force: true });
        linkSync(linkTarget, targetPath);
        symlinks.delete(rel);
        await skipData();
        return;
      }

      if (entry.typeflag === "0") {
        totalBytes += entry.size;
        if (totalBytes > maxTotalBytes) {
          throw new Error(`压缩包解压后超过上限（${Math.round(maxTotalBytes / 1024 / 1024)} MB），拒绝解包`);
        }
        mkdirSync(dirname(targetPath), { recursive: true });
        dropSymlinkAt(rel, targetPath);
        const out = createWriteStream(targetPath);
        try {
          await readData((chunk) => writeChunk(out, chunk));
          await closeWriteStream(out);
        } catch (error) {
          out.destroy();
          rmSync(targetPath, { force: true });
          throw error;
        }
        const fileMode = (entry.mode & 0o111) !== 0 ? 0o755 : 0o644;
        chmodSync(targetPath, fileMode);
        return;
      }

      // 其它非常规类型跳过
      await skipData();
    });
  });

  return { entryCount, totalBytes };
}

/**
 * 流式从 tar.xz 中只提取指定的若干文件（或整棵子树）到 destDir，其余条目流过即丢弃（绝不落盘）。
 * @param {string} archivePath
 * @param {string} destDir
 * @param {Array<{ suffix?: string, exact?: string, subtree?: string, dest: string, mode?: number }>} picks
 *   subtree（1.6.8，官方 Rust 合并安装包用）：取「压缩包顶层目录下面」名字是它的那一整棵子树，原样落到 dest 下面
 *   （dest 为空串就是工具目录根）。子树里只收普通文件：软链、硬链一律拒绝——官方 Rust 包里没有，不给以后留口子。
 */
export async function extractTarXzPick(
  archivePath,
  destDir,
  picks,
  { maxFileBytes = 256 * 1024 * 1024, compression = "xz" } = {},
) {
  if (!Array.isArray(picks) || picks.length === 0) {
    throw new Error("未指定要从压缩包中提取的文件");
  }
  mkdirSync(destDir, { recursive: true });
  const extracted = new Set();   // 已经命中过的规则下标
  const subtreeBase = (rule) => rule.subtree.replace(/^\/+|\/+$/g, "");
  const insideSubtree = (rule, inner) => {
    const base = subtreeBase(rule);
    return inner === base || inner.startsWith(`${base}/`);
  };

  await withCompressedTarStream(archivePath, compression, async (stream) => {
    await readTarStream(stream, async (entry, readData, skipData) => {
      // 安全检查对归档内所有条目都执行
      if (entry.typeflag === "3" || entry.typeflag === "4" || entry.typeflag === "6") {
        throw new Error(`压缩包里包含设备节点（${entry.name}），拒绝解包`);
      }
      const rel = sanitizeEntryPath(entry.name);
      const normalized = posix.normalize(rel);
      // 压缩包顶层目录之后的部分：子树规则按它比（官方安装包都是「一个顶层目录 + 里面的组件」）。
      const inner = normalized.includes("/") ? normalized.slice(normalized.indexOf("/") + 1) : "";
      if (entry.typeflag === "2" || entry.typeflag === "1") {
        if (picks.some((rule) => rule.subtree && insideSubtree(rule, inner))) {
          throw new Error(`要取的那棵子树里有${entry.typeflag === "2" ? "软链" : "硬链"}（${entry.name}），拒绝解包`);
        }
      }
      if (entry.typeflag === "2") {
        validateSymlinkTarget(destDir, rel, entry.linkname);
        await skipData();
        return;
      }
      if (entry.typeflag === "1") {
        validateHardlinkTarget(destDir, rel, entry.linkname, "");
        await skipData();
        return;
      }
      if (entry.typeflag !== "0") {
        await skipData();
        return;
      }

      const index = picks.findIndex((rule, at) => {
        // 子树规则要把整棵树都取出来，所以命中过也照样匹配；单文件规则（exact / suffix）一条只对一个文件。
        if (rule.subtree) return insideSubtree(rule, inner);
        if (extracted.has(at)) return false;
        if (rule.exact) return normalized === rule.exact;
        if (rule.suffix) {
          const cleanSuffix = rule.suffix.replace(/^\/+/, "");
          return normalized === cleanSuffix || normalized.endsWith(`/${cleanSuffix}`);
        }
        return false;
      });

      if (index < 0) {
        // 未命中的文件直接流过丢弃，不写磁盘
        await skipData();
        return;
      }
      const matched = picks[index];
      // 目标路径：单文件规则是 dest；子树规则是 dest 后面接上它在子树里的相对路径。
      const destination = matched.subtree
        ? posix.join(matched.dest ?? "", inner.slice(subtreeBase(matched).length).replace(/^\/+/, ""))
        : matched.dest;
      if (!destination) {
        await skipData();   // 子树根本身（那条目录项）不是文件
        return;
      }

      if (entry.size > maxFileBytes) {
        throw new Error(`文件「${destination}」解压后超过上限，拒绝解包`);
      }

      const targetPath = assertInsideRoot(destDir, join(destDir, destination), `目标文件（${destination}）`);
      mkdirSync(dirname(targetPath), { recursive: true });
      const out = createWriteStream(targetPath);
      try {
        await readData((chunk) => writeChunk(out, chunk));
        await closeWriteStream(out);
      } catch (error) {
        out.destroy();
        rmSync(targetPath, { force: true });
        throw error;
      }
      const fileMode = matched.mode ?? ((entry.mode & 0o111) !== 0 ? 0o755 : 0o644);
      chmodSync(targetPath, fileMode);
      extracted.add(index);
    });
  });

  const missing = picks.filter((rule, at) => !extracted.has(at)).map((rule) => rule.subtree ?? rule.dest);
  if (missing.length > 0) {
    throw new Error(`压缩包里缺少必需的文件：${missing.join("、")}`);
  }
  return { extracted: picks.map((rule) => rule.subtree ?? rule.dest) };
}


/* ── .deb（ar 归档）里取文件（1.6.8，curl 那种多包安装用） ───────────────────── */

/** 从 fd 的 [position] 处读满 [length] 字节到 [buffer]；返回读到的字节数（短了就是到了末尾）。 */
function readAt(fd, buffer, length, position) {
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buffer, got, length - got, position + got);
    if (n === 0) break;
    got += n;
  }
  return got;
}

/**
 * 把 .deb（ar 归档）里的 data.tar.* 成员原样拷到 [target]，返回成员名（data.tar.xz / data.tar.gz / data.tar.zst）。
 * ar 头的格式：60 字节一个头，前 16 字节名字、48..58 是十进制的字节数，末尾 "`\n"；奇数长度后补一个字节。
 * Debian 的二进制包成员名都很短（debian-binary / control.tar.* / data.tar.*），用不着 GNU 长文件名表。
 */
function extractDebDataMember(debPath, target) {
  const fd = openSync(debPath, "r");
  try {
    const magic = Buffer.alloc(8);
    if (readAt(fd, magic, 8, 0) !== 8 || magic.toString("ascii") !== "!<arch>\n") {
      throw new Error(`${debPath} 不是 .deb（开头不是 ar 归档）`);
    }
    let offset = 8;
    const header = Buffer.alloc(60);
    for (;;) {
      const got = readAt(fd, header, 60, offset);
      if (got === 0) break;
      if (got !== 60 || header.subarray(58, 60).toString("ascii") !== "`\n") {
        throw new Error(`${debPath} 的 ar 头坏了`);
      }
      const name = header.subarray(0, 16).toString("ascii").trim().replace(/\/+$/, "");
      const sizeText = header.subarray(48, 58).toString("ascii").trim();
      const size = Number.parseInt(sizeText, 10);
      if (!Number.isFinite(size) || size < 0) throw new Error(`${debPath} 的 ar 成员大小读不出来`);
      const bodyAt = offset + 60;
      if (name.startsWith("data.tar.")) {
        const out = openSync(target, "w");
        try {
          const chunk = Buffer.alloc(Math.min(1 << 20, Math.max(size, 1)));
          let remaining = size;
          let at = bodyAt;
          while (remaining > 0) {
            const want = Math.min(chunk.length, remaining);
            const n = readAt(fd, chunk, want, at);
            if (n === 0) throw new Error(`${debPath} 里的 ${name} 被截断了`);
            writeSync(out, chunk, 0, n);
            remaining -= n;
            at += n;
          }
        } finally {
          closeSync(out);
        }
        return name;
      }
      offset = bodyAt + size + (size & 1);
    }
    throw new Error(`${debPath} 里没有 data.tar.* 成员`);
  } finally {
    closeSync(fd);
  }
}

/**
 * 从 .deb 里只取 picks 指定的文件（1.6.8，curl 那种「设备上直接下 27 个官方 .deb」的装法）。
 * 做法：把 ar 里的 data.tar.* 抽到系统临时目录 → 用和 tar-xz-pick 同一条流式路径解压（安全检查原样生效）→ 按
 * picks 的 exact（包内路径，不带 ./）落到 destDir，别的流过丢弃。只支持 data.tar.xz / data.tar.gz；zst 不支持就报错。
 * picks: [{ exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 }, ...]
 */
export async function extractDebPick(debPath, destDir, picks, { maxFileBytes = 256 * 1024 * 1024 } = {}) {
  if (!Array.isArray(picks) || picks.length === 0) {
    throw new Error("未指定要从 .deb 中提取的文件");
  }
  mkdirSync(destDir, { recursive: true });
  const tempDir = mkdtempSync(join(tmpdir(), "zc-deb-"));
  try {
    const dataTar = join(tempDir, "data.tar");
    const member = extractDebDataMember(debPath, dataTar);
    const compression = member.endsWith(".xz") ? "xz" : member.endsWith(".gz") ? "gzip" : null;
    if (!compression) {
      throw new Error(`安装包里的 ${member} 是不支持的压缩格式（只支持 data.tar.xz / data.tar.gz）`);
    }
    const extracted = new Set();
    await withCompressedTarStream(dataTar, compression, async (stream) => {
      await readTarStream(stream, async (entry, readData, skipData) => {
        if (entry.typeflag === "3" || entry.typeflag === "4" || entry.typeflag === "6") {
          throw new Error(`压缩包里包含设备节点（${entry.name}），拒绝解包`);
        }
        const rel = sanitizeEntryPath(entry.name);
        if (entry.typeflag === "2") {
          validateSymlinkTarget(destDir, rel, entry.linkname);
          await skipData();
          return;
        }
        if (entry.typeflag === "1") {
          validateHardlinkTarget(destDir, rel, entry.linkname, "");
          await skipData();
          return;
        }
        if (entry.typeflag !== "0") {
          await skipData();
          return;
        }
        const normalized = posix.normalize(rel);
        const index = picks.findIndex((rule, at) => !extracted.has(at) && rule.exact === normalized);
        if (index < 0) {
          await skipData();
          return;
        }
        const matched = picks[index];
        if (entry.size > maxFileBytes) {
          throw new Error(`文件「${matched.dest}」解压后超过上限，拒绝解包`);
        }
        const targetPath = assertInsideRoot(destDir, join(destDir, matched.dest), `目标文件（${matched.dest}）`);
        mkdirSync(dirname(targetPath), { recursive: true });
        const out = createWriteStream(targetPath);
        try {
          await readData((chunk) => writeChunk(out, chunk));
          await closeWriteStream(out);
        } catch (error) {
          out.destroy();
          rmSync(targetPath, { force: true });
          throw error;
        }
        chmodSync(targetPath, matched.mode ?? ((entry.mode & 0o111) !== 0 ? 0o755 : 0o644));
        extracted.add(index);
      });
    });
    const missing = picks.filter((rule, at) => !extracted.has(at)).map((rule) => rule.dest);
    if (missing.length > 0) {
      throw new Error(`安装包里缺少必需的文件：${missing.join("、")}`);
    }
    return { extracted: picks.map((rule) => rule.dest) };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
