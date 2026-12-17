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
//   - zip-tree（文件末尾那一节，1.6.9）：一个 zip、里面是整棵目录树的包（官方 Dart SDK）。先把中央目录读出来，所有条目名和
//     声明的总字节数核完才开始落盘；每个文件解完再核对字节数和 CRC32。
//
// 抛出来的错都回给设置页（安装失败的原因），用 t() 取（engine/i18n）：设置页经 cli/http.mjs 进来时按界面语言。
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  symlinkSync,
  writeSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep } from "node:path";
import { finished } from "node:stream/promises";
import { crc32, createGunzip, createInflateRaw } from "node:zlib";
import { t } from "../i18n/index.mjs";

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
      throw new Error(t("tar.sizeOutOfRange"));
    }
    return Number(value);
  }
  const text = readString(buf, start, end).trim();
  if (!text) return 0;
  const parsed = parseInt(text, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(t("tar.badNumberField"));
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
    throw new Error(t("tar.emptyEntryPath"));
  }
  if (rawPath.includes("\0")) {
    throw new Error(t("tar.nulInPath"));
  }
  const unified = rawPath.replaceAll("\\", "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified)) {
    throw new Error(t("tar.absolutePath", { path: rawPath }));
  }
  const rawParts = unified.split("/");
  const clean = [];
  for (const part of rawParts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new Error(t("tar.escapingPath", { path: rawPath }));
    }
    clean.push(part);
  }
  return clean.join("/");
}

/** 确认目标路径严格落在 rootDir 之内（防止软链/硬链逃逸）。[label] 是谁逃出去了（tar.label* 那几条）。 */
function assertInsideRoot(rootDir, candidatePath, label) {
  const root = resolve(rootDir);
  const full = resolve(candidatePath);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(t("tar.escape", { label }));
  }
  return full;
}

/** 校验软链目标：禁止绝对路径，相对路径从软链所在目录解析后不能逃出 rootDir。 */
function validateSymlinkTarget(rootDir, linkRelPath, rawTarget) {
  if (typeof rawTarget !== "string" || rawTarget.length === 0) {
    throw new Error(t("tar.symlinkTargetEmpty", { link: linkRelPath }));
  }
  if (rawTarget.includes("\0")) {
    throw new Error(t("tar.symlinkTargetInvalid", { link: linkRelPath }));
  }
  const unified = rawTarget.replaceAll("\\", "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified)) {
    throw new Error(t("tar.symlinkTargetAbsolute", { link: `${linkRelPath} -> ${rawTarget}` }));
  }
  const linkDir = dirname(join(rootDir, linkRelPath));
  assertInsideRoot(rootDir, resolve(linkDir, unified), t("tar.labelSymlink", { link: `${linkRelPath} -> ${rawTarget}` }));
}

/** 校验硬链目标：按根目录解析，不能是绝对路径、不能含 .. 逃出 rootDir。 */
function validateHardlinkTarget(rootDir, linkRelPath, rawTarget, stripPrefix) {
  let clean = sanitizeEntryPath(rawTarget);
  if (stripPrefix) {
    const prefix = stripPrefix.endsWith("/") ? stripPrefix : `${stripPrefix}/`;
    if (clean.startsWith(prefix)) clean = clean.slice(prefix.length);
  }
  if (!clean) {
    throw new Error(t("tar.hardLinkTargetInvalid", { link: linkRelPath }));
  }
  return assertInsideRoot(rootDir, join(rootDir, clean), t("tar.labelHardLink", { link: `${linkRelPath} -> ${rawTarget}` }));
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
      throw new Error(t("tar.truncatedData"));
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
          throw new Error(t("tar.truncatedContent"));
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
        throw new Error(t("tar.badPaxSize"));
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
        const detail = errText
          ? t("tar.detailText", { text: errText })
          : signal
            ? t("tar.detailSignal", { signal })
            : t("tar.detailExitCode", { code });
        throw new Error(t("tar.xzFailed", { detail }));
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
            throw new Error(t("tar.xzMissing"));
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
  throw new Error(t("tar.compressionUnsupported", { compression }));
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
        throw new Error(t("tar.viaOwnSymlink", { path: rel, ancestor }));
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
        throw new Error(t("tar.deviceNode", { name: entry.name }));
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
        throw new Error(t("tar.tooManyEntries", { max: maxEntries }));
      }

      assertNoSymlinkAncestor(rel);
      const targetPath = assertInsideRoot(destDir, join(destDir, rel), t("tar.labelFile", { name: entry.name }));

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
          throw new Error(t("tar.tooLargeExtracted", { mb: Math.round(maxTotalBytes / 1024 / 1024) }));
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
    throw new Error(t("tar.noPicks"));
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
        throw new Error(t("tar.deviceNode", { name: entry.name }));
      }
      const rel = sanitizeEntryPath(entry.name);
      const normalized = posix.normalize(rel);
      // 压缩包顶层目录之后的部分：子树规则按它比（官方安装包都是「一个顶层目录 + 里面的组件」）。
      const inner = normalized.includes("/") ? normalized.slice(normalized.indexOf("/") + 1) : "";
      if (entry.typeflag === "2" || entry.typeflag === "1") {
        if (picks.some((rule) => rule.subtree && insideSubtree(rule, inner))) {
          const kind = entry.typeflag === "2" ? t("tar.symlink") : t("tar.hardLink");
          throw new Error(t("tar.linkInSubtree", { kind, name: entry.name }));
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
        throw new Error(t("tar.fileTooLarge", { path: destination }));
      }

      const targetPath = assertInsideRoot(destDir, join(destDir, destination), t("tar.labelTargetFile", { path: destination }));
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
    throw new Error(t("tar.filesMissing", { missing: missing.join(t("cli.listSeparator")) }));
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
      throw new Error(t("deb.notDeb", { path: debPath }));
    }
    let offset = 8;
    const header = Buffer.alloc(60);
    for (;;) {
      const got = readAt(fd, header, 60, offset);
      if (got === 0) break;
      if (got !== 60 || header.subarray(58, 60).toString("ascii") !== "`\n") {
        throw new Error(t("deb.badArHeader", { path: debPath }));
      }
      const name = header.subarray(0, 16).toString("ascii").trim().replace(/\/+$/, "");
      const sizeText = header.subarray(48, 58).toString("ascii").trim();
      const size = Number.parseInt(sizeText, 10);
      if (!Number.isFinite(size) || size < 0) throw new Error(t("deb.badMemberSize", { path: debPath }));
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
            if (n === 0) throw new Error(t("deb.memberTruncated", { path: debPath, member: name }));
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
    throw new Error(t("deb.noDataTar", { path: debPath }));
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
export async function extractDebPick(
  debPath,
  destDir,
  picks,
  { maxFileBytes = 256 * 1024 * 1024, maxTotalBytes = 1024 * 1024 * 1024 } = {},
) {
  if (!Array.isArray(picks) || picks.length === 0) {
    throw new Error(t("deb.noPicks"));
  }
  mkdirSync(destDir, { recursive: true });
  const tempDir = mkdtempSync(join(tmpdir(), "zc-deb-"));
  try {
    const dataTar = join(tempDir, "data.tar");
    const member = extractDebDataMember(debPath, dataTar);
    const compression = member.endsWith(".xz") ? "xz" : member.endsWith(".gz") ? "gzip" : null;
    if (!compression) {
      throw new Error(t("deb.compressionUnsupported", { member }));
    }
    // 两种规则：
    //   { exact: "包内路径", dest: "目标相对路径", mode? }   取一个文件（1.6.8 的 curl 就是这个）
    //   { subtree: "包内前缀", dest?: "目标前缀", exclude?: [glob…] }  取一整棵子树（1.7.0 给外置 R 这类「上千个文件」的包用）
    // 软链、硬链一律不落盘：需要的库用 exact + dest 改名成 soname（加载器按名字找文件，不要求是软链）。
    // 没被选中的链接直接跳过、不再校验——以前是「包里任何一条绝对软链都让整包失败」，R 的包里就有 6 条指向 /etc/R 的。
    // 放松的只有链接目标这一处：条目路径本身的检查（绝对路径、..）对包里每一条都照旧；设备节点也照旧——包里任何一条都让整包失败（上面第一项）。
    const extracted = new Set();
    const subtreeFiles = new Map();
    let totalBytes = 0;
    let skippedLinks = 0;
    const findExact = (normalized) =>
      picks.findIndex((rule, at) => typeof rule.exact === "string" && !extracted.has(at) && rule.exact === normalized);
    const findSubtree = (normalized) =>
      picks.findIndex(
        (rule) =>
          typeof rule.subtree === "string" &&
          rule.subtree !== "" &&
          (normalized === rule.subtree || normalized.startsWith(`${rule.subtree}/`)),
      );
    await withCompressedTarStream(dataTar, compression, async (stream) => {
      await readTarStream(stream, async (entry, readData, skipData) => {
        // 设备节点：包里出现任何一条（不管取不取）都让整包失败，和 1.6.9 一样——护栏只紧不松。
        if (entry.typeflag === "3" || entry.typeflag === "4" || entry.typeflag === "6") {
          throw new Error(t("tar.deviceNode", { name: entry.name }));
        }
        const rel = sanitizeEntryPath(entry.name);
        const normalized = posix.normalize(rel);
        const exactIndex = findExact(normalized);
        const subtreeIndex = exactIndex < 0 ? findSubtree(normalized) : -1;
        const picked = exactIndex >= 0 || subtreeIndex >= 0;
        if (entry.typeflag === "2" || entry.typeflag === "1") {
          // 链接不落盘。被 exact 选中的那条如果是链接，extracted 里就没有它，结束时会按「缺文件」报错。
          skippedLinks += 1;
          await skipData();
          return;
        }
        if (entry.typeflag !== "0") {
          await skipData();
          return;
        }
        if (!picked) {
          await skipData();
          return;
        }
        let dest;
        let mode;
        if (exactIndex >= 0) {
          dest = picks[exactIndex].dest;
          mode = picks[exactIndex].mode;
        } else {
          const rule = picks[subtreeIndex];
          const inner = normalized.slice(rule.subtree.length).replace(/^\/+/, "");
          if (!inner) {
            await skipData();
            return;
          }
          const exclude = Array.isArray(rule.exclude) ? rule.exclude : [];
          if (exclude.some((pattern) => typeof pattern === "string" && pattern !== "" && globToRegExp(pattern).test(inner))) {
            await skipData();
            return;
          }
          dest = posix.join(rule.dest ?? rule.subtree, inner);
        }
        if (entry.size > maxFileBytes) {
          throw new Error(t("tar.fileTooLarge", { path: dest }));
        }
        totalBytes += entry.size;
        if (totalBytes > maxTotalBytes) {
          throw new Error(t("tar.tooLargeExtracted", { mb: Math.round(maxTotalBytes / 1024 / 1024) }));
        }
        const targetPath = assertInsideRoot(destDir, join(destDir, dest), t("tar.labelTargetFile", { path: dest }));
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
        chmodSync(targetPath, mode ?? ((entry.mode & 0o111) !== 0 ? 0o755 : 0o644));
        if (exactIndex >= 0) {
          extracted.add(exactIndex);
        } else {
          subtreeFiles.set(subtreeIndex, (subtreeFiles.get(subtreeIndex) ?? 0) + 1);
        }
      });
    });
    const missing = picks
      .filter((rule, at) => typeof rule.exact === "string" && !extracted.has(at))
      .map((rule) => rule.dest);
    if (missing.length > 0) {
      throw new Error(t("deb.filesMissing", { missing: missing.join(t("cli.listSeparator")) }));
    }
    const emptySubtrees = picks
      .filter((rule, at) => typeof rule.subtree === "string" && !(subtreeFiles.get(at) > 0))
      .map((rule) => rule.subtree);
    if (emptySubtrees.length > 0) {
      throw new Error(t("deb.filesMissing", { missing: emptySubtrees.join(t("cli.listSeparator")) }));
    }
    return {
      extracted: picks.filter((rule) => typeof rule.exact === "string").map((rule) => rule.dest),
      subtreeFiles: [...subtreeFiles.values()].reduce((sum, count) => sum + count, 0),
      skippedLinks,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/* ── zip 整棵树（zip-tree，1.6.9） ────────────────────────────────────────────
 * 给「官方包是一个 zip、里面是整棵目录树」的工具用（Dart SDK：dartsdk-linux-arm64-release.zip，顶层 dart-sdk/）。
 * 规矩和上面的 tar-gz-tree 一套：stripPrefix 去掉顶层目录，保留相对软链和可执行位；绝对路径 / .. / 逃逸软链 /
 * 经过压缩包自己建的软链一律拒绝。zip 的格式决定了做法上有四处不同：
 *   - zip 的目录在文件尾、条目数据是按位置随机读的：先把整张中央目录读出来（只读目录，不读数据），所有条目名核一遍、
 *     声明的总字节数对过上限，再开始落盘。谎报大小的包在这儿就拦下，一个字节都不写（tar 是边读边解，拦得没这么早）。
 *   - 被 exclude 命中的条目连压缩数据都不读，只记数。
 *   - 每个文件解完核对字节数和 CRC32，对不上就拒绝：下载时校过整包的 sha256，这里再对一次是防解析出错装坏文件。
 *     边解边数字节，超过声明的大小立刻停——这是防 zip 炸弹唯一的一道闸（zlib 的 maxOutputLength 对流不生效，见 pipeZipEntry）。
 *   - 目录条目不单独建（文件落盘时把祖先目录建出来），空目录不会被建出来；返回值里的 dirCount 是实际建出来的目录数。
 * 内存：中央目录按 256 KB 的窗口读；条目数据按位置另开读流、一段段边解边写（deflate 走 zlib.createInflateRaw()，
 *   stored 原样拷），不把整个条目读进内存。zlib.crc32() 要 Node 22.2+（引擎是 24）。
 * ZIP64：结尾记录和中央目录条目里写成 0xffff / 0xffffffff 的字段，去 ZIP64 结尾记录 / 扩展字段里取 64 位的真值。
 */

const ZIP_EOCD = 0x06054b50; // 结尾记录
const ZIP_EOCD64 = 0x06064b50; // ZIP64 结尾记录
const ZIP_LOCATOR64 = 0x07064b50; // ZIP64 结尾记录的定位记录
const ZIP_CENTRAL = 0x02014b50; // 中央目录里的条目
const ZIP_LOCAL = 0x04034b50; // 本地文件头
const ZIP64_MAX16 = 0xffff; // 这两个值在 16 / 32 位的字段里是「真值在 ZIP64 里」的记号
const ZIP64_MAX32 = 0xffffffff;
const ZIP_LOCATOR_SIG = Buffer.from([0x50, 0x4b, 0x06, 0x07]);
const ZIP_WINDOW_BYTES = 256 * 1024;
const ZIP_SYMLINK_MAX_BYTES = 4096;
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** 读 little-endian 的 8 字节无符号整数。超过 2^53-1（JS 的数存不下）就抛错。 */
function readUint64(buffer, at) {
  const value = buffer.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(t("tar.sizeOutOfRange"));
  return Number(value);
}

/** 从打开的 zip 里按位置读满 [length] 字节（不动 fd 的当前偏移，前后几次读互不干扰）。只用来读目录和文件头。 */
async function pread(handle, length, position) {
  const buffer = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buffer, got, length - got, position + got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  if (got !== length) throw new Error(t("tar.truncatedData"));
  return buffer;
}

/**
 * 读结尾记录。zip 的目录在文件尾：结尾记录（22 字节，后面可以跟最长 64 KB 的注释）里有条目数和中央目录的位置；
 * 条目数到了 0xffff、或者目录的大小 / 位置到了 0xffffffff，真值在 ZIP64 结尾记录里，它的定位记录（20 字节）紧挨在结尾记录前面。
 * 返回 { count, directoryOffset, directorySize, zip64 }。
 */
async function readZipEnd(handle, fileSize) {
  if (fileSize < 22) throw new Error(t("tar.zipNotZip"));
  const tailSize = Math.min(fileSize, 22 + 0xffff + 20);
  const tail = await pread(handle, tailSize, fileSize - tailSize);
  const stop = Math.max(0, tail.length - 22 - 0xffff);
  let endAt = -1;
  let looseAt = -1;
  for (let at = tail.length - 22; at >= stop; at -= 1) {
    if (tail.readUInt32LE(at) !== ZIP_EOCD) continue;
    // 注释长度和文件尾严丝合缝的才是真的：注释里恰好嵌着这串字节的不算
    if (at + 22 + tail.readUInt16LE(at + 20) === tail.length) {
      endAt = at;
      break;
    }
    // 文件尾后面还跟着别的东西（自解压包的尾巴之类）：记下最靠后的那个，找不到严丝合缝的再用它
    if (looseAt < 0) looseAt = at;
  }
  if (endAt < 0) endAt = looseAt;
  if (endAt < 0) throw new Error(t("tar.zipNotZip"));

  let count = tail.readUInt16LE(endAt + 10);
  let directorySize = tail.readUInt32LE(endAt + 12);
  let directoryOffset = tail.readUInt32LE(endAt + 16);
  let zip64 = false;
  if (count === ZIP64_MAX16 || directorySize === ZIP64_MAX32 || directoryOffset === ZIP64_MAX32) {
    zip64 = true;
    // 定位记录按规矩就在结尾记录前面 20 字节；个别工具放得不是这么规矩，再在结尾记录之前找一遍
    const locatorAt =
      endAt >= 20 && tail.readUInt32LE(endAt - 20) === ZIP_LOCATOR64
        ? endAt - 20
        : tail.subarray(0, endAt).lastIndexOf(ZIP_LOCATOR_SIG);
    if (locatorAt < 0 || locatorAt + 20 > endAt) throw new Error(t("tar.zipBadZip64"));
    const locator = tail.subarray(locatorAt, locatorAt + 20);
    // 定位记录：ZIP64 结尾记录在哪张盘（4）、它的偏移（8）、一共几张盘（4）
    if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) > 1) throw new Error(t("tar.zipMultiDisk"));
    const recordAt = readUint64(locator, 8);
    if (recordAt + 56 > fileSize) throw new Error(t("tar.zipBadZip64"));
    const record = await pread(handle, 56, recordAt);
    if (record.readUInt32LE(0) !== ZIP_EOCD64) throw new Error(t("tar.zipBadZip64"));
    // ZIP64 结尾记录：这张盘（16）、中央目录所在的盘（20）、本盘条目数（24）、总条目数（32）、目录大小（40）、目录位置（48）
    if (record.readUInt32LE(16) !== 0 || record.readUInt32LE(20) !== 0) throw new Error(t("tar.zipMultiDisk"));
    if (readUint64(record, 24) !== readUint64(record, 32)) throw new Error(t("tar.zipMultiDisk"));
    count = readUint64(record, 32);
    directorySize = readUint64(record, 40);
    directoryOffset = readUint64(record, 48);
  } else if (
    tail.readUInt16LE(endAt + 4) !== 0 ||
    tail.readUInt16LE(endAt + 6) !== 0 ||
    tail.readUInt16LE(endAt + 8) !== count
  ) {
    // 结尾记录：这张盘（4）、中央目录所在的盘（6）、本盘条目数（8）、总条目数（10）
    throw new Error(t("tar.zipMultiDisk"));
  }
  if (directoryOffset + directorySize > fileSize - tailSize + endAt) throw new Error(t("tar.truncatedData"));
  return { count, directoryOffset, directorySize, zip64 };
}

/** 条目名按 UTF-8 严格解（解不了就拒绝：不悄悄写出乱码名字，也不让两个不同的名字落到同一个文件上）。 */
function decodeZipName(bytes) {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    throw new Error(t("tar.zipBadName", { bytes: bytes.subarray(0, 32).toString("hex") }));
  }
}

/**
 * 中央目录条目的 ZIP64 扩展字段（0x0001）：条目里写成 0xffffffff 的大小 / 偏移，真值按「解压后大小、压缩后大小、本地头偏移」
 * 的顺序跟在后面，各 8 字节。扩展字段本身是一串「编号（2）+ 长度（2）+ 内容」。
 */
function applyZip64Extra(extra, record) {
  // 条目里没写记号值就不用看
  if (record.size !== ZIP64_MAX32 && record.compressedSize !== ZIP64_MAX32 && record.localOffset !== ZIP64_MAX32) return;
  let at = 0;
  while (at + 4 <= extra.length) {
    const end = at + 4 + extra.readUInt16LE(at + 2);
    if (end > extra.length) break;
    if (extra.readUInt16LE(at) === 0x0001) {
      let field = at + 4;
      const take = () => {
        if (field + 8 > end) throw new Error(t("tar.zipBadZip64"));
        const value = readUint64(extra, field);
        field += 8;
        return value;
      };
      if (record.size === ZIP64_MAX32) record.size = take();
      if (record.compressedSize === ZIP64_MAX32) record.compressedSize = take();
      if (record.localOffset === ZIP64_MAX32) record.localOffset = take();
      return;
    }
    at = end;
  }
  throw new Error(t("tar.zipBadZip64")); // 用了记号值却没带 ZIP64 扩展字段
}

/**
 * 按窗口读中央目录：内存里一次最多放 256 KB，逐条解析；返回的是解析好的小对象，条目再多也不把整张目录读进来。
 * 所有数字以中央目录为准（用数据描述符的包，本地头里的大小是 0）。
 */
async function readZipDirectory(handle, end, maxEntries) {
  if (end.count > maxEntries) throw new Error(t("tar.tooManyEntries", { max: maxEntries }));
  const directoryEnd = end.directoryOffset + end.directorySize;
  let buffer = Buffer.alloc(0);
  let bufferStart = end.directoryOffset;
  let position = end.directoryOffset;

  /** 保证 [position] 起至少有 [need] 字节在窗口里（到目录末尾为止）；返回实际有的字节数。 */
  const ensure = async (need) => {
    const have = buffer.length - (position - bufferStart);
    if (have >= need) return have;
    const keep = buffer.subarray(position - bufferStart);
    const fetch = Math.min(Math.max(ZIP_WINDOW_BYTES, need - have), directoryEnd - (position + have));
    buffer = fetch > 0 ? Buffer.concat([keep, await pread(handle, fetch, position + have)]) : keep;
    bufferStart = position;
    return buffer.length;
  };
  /** 读接下来的 [length] 字节并前进。 */
  const take = async (length) => {
    if ((await ensure(length)) < length) throw new Error(t("tar.zipBadDirectory"));
    const at = position - bufferStart;
    position += length;
    return buffer.subarray(at, at + length);
  };

  const records = [];
  for (let index = 0; index < end.count; index += 1) {
    const header = await take(46);
    if (header.readUInt32LE(0) !== ZIP_CENTRAL) throw new Error(t("tar.zipBadDirectory"));
    const nameLength = header.readUInt16LE(28);
    const extraLength = header.readUInt16LE(30);
    const commentLength = header.readUInt16LE(32);
    const rest = await take(nameLength + extraLength + commentLength);
    const record = {
      name: decodeZipName(rest.subarray(0, nameLength)),
      flags: header.readUInt16LE(8), // 标志位：bit0 加密、bit3 带数据描述符、bit6 强加密、bit11 名字是 UTF-8、bit13 头部被遮住
      method: header.readUInt16LE(10), // 0 = stored，8 = deflate
      crc: header.readUInt32LE(16),
      compressedSize: header.readUInt32LE(20),
      size: header.readUInt32LE(24),
      diskStart: header.readUInt16LE(34),
      external: header.readUInt32LE(38), // 高 16 位是 Unix 的 st_mode（在 Unix 上打的包才有意义），低 8 位是 DOS 属性
      localOffset: header.readUInt32LE(42),
    };
    applyZip64Extra(rest.subarray(nameLength, nameLength + extraLength), record);
    records.push(record);
  }
  return records;
}

/** 条目数据在文件里的起点：从本地文件头算（中央目录里只有本地头偏移）。顺带核一下压缩方式两边一致、数据没伸进中央目录。 */
async function zipDataStart(handle, record, directoryOffset) {
  const broken = () => new Error(t("tar.zipBadLocalHeader", { name: record.name }));
  if (record.localOffset + 30 > directoryOffset) throw broken();
  const header = await pread(handle, 30, record.localOffset);
  if (header.readUInt32LE(0) !== ZIP_LOCAL) throw broken();
  if (header.readUInt16LE(8) !== record.method) throw broken();
  const start = record.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + record.compressedSize > directoryOffset) throw new Error(t("tar.truncatedData"));
  return start;
}

/**
 * 把一个条目的数据流式过一遍：deflate 走 zlib 的 inflateRaw（每段最多 128 KB），stored 原样拷。每一段交给 [onChunk]，不攒在内存里。
 * 解出来的字节数一超过中央目录声明的大小就中止（谎报大小的包，也就是 zip 炸弹）；返回解出来的字节数。
 */
async function pipeZipEntry(zipPath, record, dataStart, onChunk) {
  if (record.compressedSize === 0) return 0;
  // 每个条目自己开一个读流（只读它在文件里的那一段）：流收尾时一定会关掉手里的 fd，不能和读目录用的那个 fd 共用
  const source = createReadStream(zipPath, {
    start: dataStart,
    end: dataStart + record.compressedSize - 1,
    highWaterMark: ZIP_WINDOW_BYTES,
  });
  const inflater = record.method === 8 ? createInflateRaw({ chunkSize: 128 * 1024 }) : null;
  // 流自己出的错在 for await 里接；循环退出了才来的错得有个去处，不然没人接会把进程带崩
  source.on("error", () => {});
  if (inflater) {
    inflater.on("error", () => {});
    // 读流出的错要转给解压流，for await 只盯着解压流
    source.on("error", (error) => inflater.destroy(error));
    source.pipe(inflater);
  }
  let written = 0;
  try {
    for await (const chunk of inflater ?? source) {
      // 按段数着，一超过中央目录声明的大小就停（谎报大小的包，也就是 zip 炸弹），多出来的最多一段（128 KB）。
      // 别指望 zlib 的 maxOutputLength：它只管同步接口，对流不生效（2026-12-16 在 Node 24.14 上实测：给 1000，流照样吐出 1 MB）。
      written += chunk.length;
      if (written > record.size) throw new Error(t("tar.zipCrcMismatch", { name: record.name }));
      await onChunk(chunk);
    }
  } catch (error) {
    // zlib 自己的错换成回给设置页的话：数据坏了 / 压缩流提前结束是解压失败
    if (inflater && error && (error.code === "Z_DATA_ERROR" || error.code === "Z_BUF_ERROR")) {
      throw new Error(t("tar.zipInflateFailed", { name: record.name, detail: error.message }));
    }
    throw error;
  } finally {
    source.destroy();
    if (inflater) inflater.destroy();
  }
  return written;
}

/** 极简 glob → 正则：* 不跨目录，** 跨目录，? 是一个字符，其余按字面；整段匹配（头尾都钉住）。 */
function globToRegExp(pattern) {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") {
      const double = pattern[index + 1] === "*";
      while (pattern[index + 1] === "*") index += 1;
      if (double && pattern[index + 1] === "/") {
        source += "(?:.*/)?"; // "**/"：零层或多层目录
        index += 1;
      } else {
        source += double ? ".*" : "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${source}$`);
}

/**
 * 把 zip 里的整棵目录树解到 destDir（zip-tree）。
 * @param {string} zipPath
 * @param {string} destDir
 * @param {{ stripPrefix?: string, exclude?: string[], maxEntries?: number, maxTotalBytes?: number }} options
 *   stripPrefix：去掉归档内路径的这层前缀（"dart-sdk" 或 "dart-sdk/" 都行）；前缀对不上的条目跳过。
 *   exclude：glob，按去掉前缀之后的路径比（"bin/*_asan"；任意一层目录下的 .sym 写成「两个星号」紧跟「斜杠、星号、.sym」）；
 *   命中的条目不落盘、数据也不读。
 *   maxTotalBytes：解压后的总字节数上限（按中央目录声明的算，落盘之前就核）。
 * @returns {Promise<{ entryCount: number, fileCount: number, dirCount: number, symlinkCount: number, totalBytes: number,
 *   excludedCount: number, excludedBytes: number }>}
 *   entryCount 前缀之内的条目数（含被 exclude 的、含目录条目；和 extractTarGzTree 同口径）；totalBytes 是落盘的普通文件字节数之和。
 */
export async function extractZipTree(
  zipPath,
  destDir,
  { stripPrefix = "", exclude = [], maxEntries = 30_000, maxTotalBytes = 1024 * 1024 * 1024 } = {},
) {
  mkdirSync(destDir, { recursive: true });
  const prefix = stripPrefix ? (stripPrefix.endsWith("/") ? stripPrefix : `${stripPrefix}/`) : "";
  const excludeTests = (Array.isArray(exclude) ? exclude : [exclude])
    .filter((pattern) => typeof pattern === "string" && pattern !== "")
    .map(globToRegExp);

  // 和 extractTarGzTree 同一套簿记：这个包自己建了哪些软链；路径的某一级祖先若是其中之一，写入就顺着软链走出去了。
  const symlinks = new Set();
  const assertNoSymlinkAncestor = (rel) => {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join("/");
      if (symlinks.has(ancestor)) {
        throw new Error(t("tar.viaOwnSymlink", { path: rel, ancestor }));
      }
    }
  };
  /** 目标目录里已确认是真目录的路径（"" 是 destDir 自己）。查过的一级不重复查。 */
  const realDirs = new Set([""]);
  /**
   * [rel] 的每一级祖先都得是真目录：上面查的是这个包自己建的软链，这里查磁盘上原有的——目标目录里原来就有软链的话，
   * 顺着它写就出去了（tar 那边不查这个，靠的是每次都解进全新的 staging）。
   */
  const assertRealDirs = (rel) => {
    const parts = rel.split("/");
    let ancestor = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      ancestor = ancestor ? `${ancestor}/${parts[i]}` : parts[i];
      if (realDirs.has(ancestor)) continue;
      const fullPath = join(destDir, ancestor);
      let stats = null;
      try {
        stats = lstatSync(fullPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (stats === null) {
        mkdirSync(fullPath, { recursive: true });
      } else if (stats.isSymbolicLink()) {
        throw new Error(t("tar.zipViaSymlink", { path: rel, ancestor }));
      } else if (!stats.isDirectory()) {
        throw new Error(t("tar.zipNotADirectory", { path: ancestor }));
      }
      realDirs.add(ancestor);
    }
  };
  /** 同一路径上原来是个软链（这个包自己建的，或者目标目录里原来就有的）：先拆掉再写，别顺着它写出去。 */
  const dropSymlinkAt = (rel, targetPath) => {
    if (symlinks.delete(rel)) {
      rmSync(targetPath, { force: true });
      return;
    }
    try {
      if (lstatSync(targetPath).isSymbolicLink()) rmSync(targetPath, { force: true });
    } catch {
      // 不存在：没什么可拆
    }
  };

  /** 把条目流式写到 targetPath，解完核对字节数和 CRC32，再给可执行位。 */
  const writeFile = async (record, dataStart, targetPath, executable) => {
    const out = createWriteStream(targetPath, { mode: 0o644, highWaterMark: ZIP_WINDOW_BYTES });
    out.on("error", () => {});
    let crc = 0;
    let written = 0;
    const discard = () => {
      out.destroy();
      try {
        rmSync(targetPath, { force: true });
      } catch {
        // 删不掉就算了：整个 staging 会被删掉
      }
    };
    try {
      written = await pipeZipEntry(zipPath, record, dataStart, async (chunk) => {
        crc = crc32(chunk, crc);
        await writeChunk(out, chunk);
      });
      out.end();
      await finished(out, { cleanup: true });
    } catch (error) {
      discard();
      throw error;
    }
    if (written !== record.size || crc !== record.crc) {
      discard();
      throw new Error(t("tar.zipCrcMismatch", { name: record.name }));
    }
    chmodSync(targetPath, executable ? 0o755 : 0o644);
  };

  let entryCount = 0;
  let fileCount = 0;
  let totalBytes = 0;
  let excludedCount = 0;
  let excludedBytes = 0;

  const handle = await open(zipPath, "r");
  try {
    const { size: fileSize } = await handle.stat();
    const end = await readZipEnd(handle, fileSize);
    const records = await readZipDirectory(handle, end, maxEntries);

    // 第一遍：只看目录，不读数据、不落盘。所有条目的名字、类型、声明的总字节数都在这儿核完。
    const plan = [];
    let declaredBytes = 0;
    for (const record of records) {
      // 加密（bit0）、强加密（bit6）、头部被遮住（bit13）：都不支持
      if ((record.flags & 0x1) !== 0 || (record.flags & 0x40) !== 0 || (record.flags & 0x2000) !== 0) {
        throw new Error(t("tar.zipEncrypted", { name: record.name }));
      }
      if (record.method !== 0 && record.method !== 8) {
        throw new Error(t("tar.zipUnsupportedMethod", { name: record.name, method: record.method }));
      }
      if (record.diskStart !== 0) throw new Error(t("tar.zipMultiDisk"));
      if (record.method === 0 && record.size !== record.compressedSize) throw new Error(t("tar.zipBadDirectory"));

      let rel = sanitizeEntryPath(record.name);
      if (prefix) {
        if (rel === prefix.slice(0, -1)) continue;
        if (rel.startsWith(prefix)) {
          rel = rel.slice(prefix.length);
        } else {
          continue; // 前缀对不上的条目（顶层目录外面的文件）跳过
        }
      }
      if (!rel) continue;
      entryCount += 1;

      const mode = (record.external >>> 16) & 0xffff;
      const fileType = mode & S_IFMT;
      const isDir =
        record.name.replaceAll("\\", "/").endsWith("/") ||
        (record.size === 0 && (fileType === S_IFDIR || (record.external & 0x10) !== 0));
      // zip 里没有硬链。Unix 文件类型里除了普通文件只认软链；设备、FIFO、套接字一律拒绝（和 tar 那边拒绝设备节点同一口径）
      const isSymlink = !isDir && fileType === S_IFLNK;
      if (!isDir && !isSymlink && fileType !== 0 && fileType !== S_IFREG) {
        throw new Error(t("tar.deviceNode", { name: record.name }));
      }
      const excluded = excludeTests.some((test) => test.test(rel));
      if (!isDir && excluded) {
        excludedCount += 1;
        excludedBytes += record.size;
      } else if (isSymlink) {
        if (record.size > ZIP_SYMLINK_MAX_BYTES) throw new Error(t("tar.zipSymlinkTooLong", { link: rel }));
      } else if (!isDir) {
        declaredBytes += record.size;
      }
      plan.push({ record, rel, isDir, isSymlink, excluded, executable: (mode & 0o111) !== 0 });
    }
    if (declaredBytes > maxTotalBytes) {
      throw new Error(t("tar.tooLargeExtracted", { mb: Math.round(maxTotalBytes / 1024 / 1024) }));
    }

    // 第二遍：按中央目录的顺序落盘（同一个路径出现两次时后者盖前者，和 tar 一样）
    for (const item of plan) {
      const { record, rel } = item;
      if (item.excluded) continue;
      assertNoSymlinkAncestor(rel);
      const targetPath = assertInsideRoot(destDir, join(destDir, rel), t("tar.labelFile", { name: record.name }));
      if (item.isDir) {
        // 目录条目不单独建（文件落盘时把祖先目录建出来）。它要是压在一个软链上面，先把软链拆掉，和 tar 的目录项同一口径
        dropSymlinkAt(rel, targetPath);
        continue;
      }
      assertRealDirs(rel);
      const dataStart = await zipDataStart(handle, record, end.directoryOffset);
      if (item.isSymlink) {
        const chunks = [];
        await pipeZipEntry(zipPath, record, dataStart, (chunk) => chunks.push(chunk));
        let target = "";
        try {
          target = STRICT_UTF8.decode(Buffer.concat(chunks));
        } catch {
          throw new Error(t("tar.symlinkTargetInvalid", { link: rel }));
        }
        validateSymlinkTarget(destDir, rel, target);
        rmSync(targetPath, { force: true });
        symlinkSync(target, targetPath);
        symlinks.add(rel);
        continue;
      }
      dropSymlinkAt(rel, targetPath);
      await writeFile(record, dataStart, targetPath, item.executable);
      totalBytes += record.size;
      fileCount += 1;
    }
  } finally {
    await handle.close();
  }

  return {
    entryCount,
    fileCount,
    dirCount: realDirs.size - 1,
    symlinkCount: symlinks.size,
    totalBytes,
    excludedCount,
    excludedBytes,
  };
}
