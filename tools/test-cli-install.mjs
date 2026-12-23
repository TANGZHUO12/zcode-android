// 1.6.7 外置 CLI 工具：清单、注册表归一化、停用标记、多源下载、流式 tar 解包、安装器、异步任务、卸载。
// 1.6.9 加 zip-tree（官方 Dart SDK 的包：一个 zip、里面是整棵目录树）：解包、安全检查、ZIP64、安装全流程的用例在「zip-tree」那几段。
// deb-pick 取整棵子树（subtree / exclude，给 R 这类一个包里上千个文件的包用）：解包的用例在「deb-pick 的 subtree」那一段，安装全流程在
// 「安装：deb-pick 的 subtree / exclude」。
// 1.7.x 给 C# / .NET SDK 加的四个通用能力：2.2 整树解包上限、2.3 主包之外附加 .deb、2.4 往工具的家预置文件、2.6 单个工具的下载总时限，
// 清单校验和安装全流程的用例在最后一段。
//
//   node tools/test-cli-install.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { DEFAULT_TOTAL_TIMEOUT_MS, downloadWithMirrors, noteThroughput, rankUrls } from "../engine/cli/download.mjs";
import { clearFinishedJob, getInstallJob, startInstallJob, waitForInstallJob } from "../engine/cli/install-job.mjs";
import {
  cleanStale,
  DEPS_ENV_ALLOWED,
  DEPS_ENV_FILE_VARS,
  installTool,
  READ_APP_DIRS_ALLOWED,
  READ_DEPS_ALLOWED,
  removeTool,
  resolveDownloadTimeoutMs,
  validateCatalogEntryFields,
} from "../engine/cli/install.mjs";
import {
  CATALOG,
  catalogEntry,
  directorySize,
  disabledFile,
  homeDir,
  installedTools,
  isDisabled,
  normalizeRecord,
  readRegistry,
  registryFile,
  setDisabled,
  toolDir,
  writeRegistry,
} from "../engine/cli/state.mjs";
import { extractDebPick, extractTarGzTree, extractTarXzPick, extractZipTree } from "../engine/cli/tar.mjs";
import { settingsSetEnabled, settingsSetMode, settingsView } from "../engine/cli/server.mjs";
import { PANDOC_CONTENT_SHA256, PANDOC_PACKAGES_SHA256, PANDOC_UNPACK_PEAK_BYTES } from "../engine/cli/pandoc-packages.mjs";

let passed = 0;
let skipped = 0;
const failures = [];
function test(name, body, { allowSkip = false } = {}) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then((skippedNow) => {
      if (allowSkip && skippedNow === false) {
        passed -= 1;
        skipped += 1;
        console.log(`  跳过 ${name}`);
      } else {
        console.log(`  ok  ${name}`);
      }
    })
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** 造最小 zip（单条目 store）。 */
function makeZip(name, content) {
  const fileName = Buffer.from(name, "utf8");
  const body = Buffer.from(content);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(body.length, 22);
  header.writeUInt16LE(fileName.length, 26);
  const local = Buffer.concat([header, fileName, body]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  const directory = Buffer.concat([central, fileName]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

const ZIP_MAX16 = 0xffff;
const ZIP_MAX32 = 0xffffffff;
const ZIP_EMPTY = Buffer.alloc(0);

/** ZIP64 扩展字段（0x0001）：后面跟几个 8 字节的值。 */
function zip64Extra(values) {
  const out = Buffer.alloc(4 + values.length * 8);
  out.writeUInt16LE(0x0001, 0);
  out.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => out.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  return out;
}

/**
 * 造测试用的 zip（zip-tree 的用例用）。写到 [path]，返回 { offsets: { 条目名: 数据起点 }, size }。
 * 比上面的 makeZip 多：多条目、目录条目、deflate、Unix 权限位、软链、ZIP64、造坏包用的各种覆盖项、稀疏的大文件。
 * entries 每项：
 *   name          条目名（原样写进去，不规范化——要造绝对路径、..、反斜杠、带空字节的包就靠它）；要写非法 UTF-8 用 nameBytes
 *   content       内容（Buffer / string）；dir 为 true 时忽略
 *   dir           true = 目录条目（名字以 / 结尾，调用方自己保证）
 *   symlink       软链目标：这一条变成 Unix 软链（内容就是目标字符串）
 *   deflate       true = 用 deflate（method 8），否则 stored
 *   mode / fileType / host   Unix 权限位（默认文件 0o644、目录 0o755、软链 0o777）/ 文件类型 / 制作方系统（默认 3 = Unix）
 *   zip64         true = 强制这一条走 ZIP64（大小、偏移写成 0xffffffff，真值放扩展字段里）
 *   sparseBytes   stored 条目的内容是这么长的一段空洞（只挪位置不真写）：造超过 4 GB 的稀疏文件用；crc 另给
 *   ——下面是造坏包用的覆盖项——
 *   flags / declaredSize / declaredCrc / centralMethod / localMethod / diskStart / extra / cutPayload（把压缩数据截短）
 * options：{ zip64: true 结尾记录走 ZIP64（定位记录 + ZIP64 结尾记录，普通结尾记录里写记号值）, noLocator, count（结尾记录里
 *   的条目数，写错用）, comment（zip 注释）, trailing（结尾记录后面再跟的东西） }
 */
function writeZip(path, entries, options = {}) {
  const fd = openSync(path, "w");
  let at = 0;
  const put = (buffer) => {
    writeSync(fd, buffer, 0, buffer.length, at);
    at += buffer.length;
  };
  const central = [];
  const offsets = {};
  try {
    for (const item of entries) {
      const nameBytes = item.nameBytes ?? Buffer.from(item.name, "utf8");
      const content = item.dir ? ZIP_EMPTY : Buffer.from(item.content ?? item.symlink ?? "");
      const sparse = item.sparseBytes ?? 0;
      const method = item.deflate ? 8 : 0;
      let payload = sparse > 0 ? null : method === 8 ? deflateRawSync(content) : content;
      if (item.cutPayload) payload = payload.subarray(0, payload.length - item.cutPayload);
      const size = sparse > 0 ? sparse : content.length;
      const compressedSize = sparse > 0 ? sparse : payload.length;
      const crc = item.declaredCrc ?? (sparse > 0 ? item.crc ?? 0 : crc32(content));
      const wide = size >= ZIP_MAX32 || compressedSize >= ZIP_MAX32; // 单个字段自己就超了 32 位
      const use64 = Boolean(item.zip64) || wide || at >= ZIP_MAX32;
      const flags = item.flags ?? 0;
      const localExtra = wide ? zip64Extra([size, compressedSize]) : ZIP_EMPTY;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(use64 ? 45 : 20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(item.localMethod ?? method, 8);
      local.writeUInt16LE(0, 10);
      local.writeUInt16LE(0x21, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(wide ? ZIP_MAX32 : compressedSize, 18);
      local.writeUInt32LE(wide ? ZIP_MAX32 : size, 22);
      local.writeUInt16LE(nameBytes.length, 26);
      local.writeUInt16LE(localExtra.length, 28);
      const localOffset = at;
      put(local);
      put(nameBytes);
      put(localExtra);
      offsets[item.name] = at;
      if (payload) put(payload);
      else at += sparse;
      central.push({ item, nameBytes, flags, method, size, compressedSize, crc, use64, localOffset });
    }

    const directoryOffset = at;
    for (const c of central) {
      const { item } = c;
      const isDir = Boolean(item.dir);
      const isSymlink = item.symlink !== undefined;
      const mode = item.mode ?? (isDir ? 0o755 : isSymlink ? 0o777 : 0o644);
      const fileType = item.fileType ?? (isDir ? 0o040000 : isSymlink ? 0o120000 : 0o100000);
      const extra = c.use64 ? zip64Extra([c.size, c.compressedSize, c.localOffset]) : (item.extra ?? ZIP_EMPTY);
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0);
      record.writeUInt16LE(((item.host ?? 3) << 8) | (c.use64 ? 45 : 20), 4);
      record.writeUInt16LE(c.use64 ? 45 : 20, 6);
      record.writeUInt16LE(c.flags, 8);
      record.writeUInt16LE(item.centralMethod ?? c.method, 10);
      record.writeUInt16LE(0, 12);
      record.writeUInt16LE(0x21, 14);
      record.writeUInt32LE(c.crc, 16);
      record.writeUInt32LE(c.use64 ? ZIP_MAX32 : c.compressedSize, 20);
      record.writeUInt32LE(item.declaredSize !== undefined ? item.declaredSize : c.use64 ? ZIP_MAX32 : c.size, 24);
      record.writeUInt16LE(c.nameBytes.length, 28);
      record.writeUInt16LE(extra.length, 30);
      record.writeUInt16LE(0, 32);
      record.writeUInt16LE(item.diskStart ?? 0, 34);
      record.writeUInt16LE(0, 36);
      record.writeUInt32LE(((((fileType | mode) & 0xffff) << 16) | (isDir ? 0x10 : 0)) >>> 0, 38);
      record.writeUInt32LE(c.use64 ? ZIP_MAX32 : c.localOffset, 42);
      put(record);
      put(c.nameBytes);
      put(extra);
    }
    const directorySize = at - directoryOffset;

    const count = entries.length;
    const total = options.count ?? count;
    if (options.zip64) {
      const recordAt = at;
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(total), 24);
      record.writeBigUInt64LE(BigInt(total), 32);
      record.writeBigUInt64LE(BigInt(directorySize), 40);
      record.writeBigUInt64LE(BigInt(directoryOffset), 48);
      put(record);
      if (!options.noLocator) {
        const locator = Buffer.alloc(20);
        locator.writeUInt32LE(0x07064b50, 0);
        locator.writeUInt32LE(0, 4);
        locator.writeBigUInt64LE(BigInt(recordAt), 8);
        locator.writeUInt32LE(1, 16);
        put(locator);
      }
    } else if (total > ZIP_MAX16 || directoryOffset + directorySize > ZIP_MAX32) {
      throw new Error("writeZip：这个包已经要 ZIP64 了，options.zip64 得给 true");
    }
    const comment = options.comment ?? ZIP_EMPTY;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(options.disk ?? 0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(options.zip64 ? ZIP_MAX16 : total, 8);
    end.writeUInt16LE(options.zip64 ? ZIP_MAX16 : total, 10);
    end.writeUInt32LE(options.zip64 ? ZIP_MAX32 : directorySize, 12);
    end.writeUInt32LE(options.zip64 ? ZIP_MAX32 : directoryOffset, 16);
    end.writeUInt16LE(comment.length, 20);
    put(end);
    put(comment);
    if (options.trailing) put(options.trailing);
  } finally {
    closeSync(fd);
  }
  return { offsets, size: at };
}

/** 造标准 ustar tar 字节流，支持普通文件、目录、软链、硬链、设备节点。 */
function makeTar(entries) {
  const chunks = [];
  for (const item of entries) {
    const body = item.content ? Buffer.from(item.content) : Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(item.name, 0, 100, "utf8");
    header.write((item.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156); // checksum placeholder
    header.write(item.typeflag ?? "0", 156, 1, "ascii");
    if (item.linkname) header.write(item.linkname, 157, 100, "utf8");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    chunks.push(header);
    if (body.length > 0) {
      chunks.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks EOF
  return Buffer.concat(chunks);
}

/**
 * 造一个「只有 tar 头、没有文件数据」的 tar：头里声明文件大小是 [declaredSize]。
 * 用来探整树解包的总字节上限：解包器核完上限就抛错（或往下读文件内容时发现提前结束），不用真写几百 MB 的数据。
 */
function makeTarDeclaredSize(name, declaredSize) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(declaredSize.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return gzipSync(Buffer.concat([header, Buffer.alloc(1024)]));
}

function makeTarXz(entries) {
  const tar = makeTar(entries);
  let res = spawnSync("xz", ["-c"], { input: tar });
  if (res.error && res.error.code === "ENOENT") {
    res = spawnSync("python3", ["-I", "-c", "import lzma, sys; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read()))"], {
      input: tar,
    });
  }
  if (res.error || res.status !== 0) {
    throw new Error(`测试需要本机 xz 或 python3(lzma) 命令：${res.error?.message || res.stderr?.toString()}`);
  }
  return res.stdout;
}

/**
 * 造一个最小的 .deb（ar 归档：debian-binary + control.tar.gz + data.tar.*）。entries 和 makeTar 的一样。
 * data 成员默认压成 gz；Debian 的包两种压缩都有（curl 那批是 gz），要 xz 的传 { data: "xz" }。
 */
function makeDeb(entries, { data: compression = "gz" } = {}) {
  const member = (name, data) => {
    const header = Buffer.alloc(60);
    header.write(name.padEnd(16, " "), 0, 16, "ascii");
    header.write("0".padEnd(12, " "), 16, 12, "ascii");
    header.write("0".padEnd(6, " "), 28, 6, "ascii");
    header.write("0".padEnd(6, " "), 34, 6, "ascii");
    header.write("100644".padEnd(8, " "), 40, 8, "ascii");
    header.write(String(data.length).padEnd(10, " "), 48, 10, "ascii");
    header.write("`\n", 58, 2, "ascii");
    return Buffer.concat([header, data, ...(data.length % 2 ? [Buffer.from("\n")] : [])]);
  };
  const control = gzipSync(makeTar([{ name: "./control", typeflag: "0", mode: 0o644, content: "Package: test\nVersion: 1\n" }]));
  const data = compression === "xz" ? makeTarXz(entries) : gzipSync(makeTar(entries));
  return Buffer.concat([
    Buffer.from("!<arch>\n"),
    member("debian-binary", Buffer.from("2.0\n")),
    member("control.tar.gz", control),
    member(`data.tar.${compression}`, data),
  ]);
}

const root = mkdtempSync(join(tmpdir(), "zc-cli-167-"));
const appDir = join(root, "app");
const cacheDir = join(root, "cache");
// 外置 PHP 安装用例用本机缓存里的真实 .deb（不联网）：~/.zcode-android/deps-cache/ 下的 php-* 目录（目前有 Debian 12 / 13 两套）。
const PHP_DEB_CACHE_ROOT = join(homedir(), ".zcode-android", "deps-cache");
const phpDebCacheDirs = () => {
  try {
    return readdirSync(PHP_DEB_CACHE_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("php-"))
      .map((entry) => join(PHP_DEB_CACHE_ROOT, entry.name));
  } catch {
    return [];
  }
};
const findPhpDeb = (name) => {
  for (const dir of phpDebCacheDirs()) {
    const file = join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
};
// ImageMagick / C# 的真实安装用例用本机缓存里的真实包（不联网）：~/.zcode-android/deps-cache/<目录名>/<文件名>。
// 目录名和文件名都不许带斜杠和「..」：只读得到这个缓存目录下面一层里的文件。
const findCachedPackage = (dirName, fileName) => {
  // Debian 的版本号里有「~」（3.5.9-1~deb13u1）：目录名和文件名里放行它，别的不变。
  if (!/^[\w.~+-]+$/.test(dirName) || !/^[\w.~+-]+$/.test(fileName)) return null;
  const file = join(PHP_DEB_CACHE_ROOT, dirName, fileName);
  return existsSync(file) ? file : null;
};
// SSH 的真实安装用例用本机缓存里的 18 个 .deb（不联网）：~/.zcode-android/deps-cache/ssh-trixie/<文件名>。
const SSH_CACHE_ROOT = join(PHP_DEB_CACHE_ROOT, "ssh-trixie");
const findSshDeb = (name) => {
  if (typeof name !== "string" || !/^[\w.~+-]+$/.test(name)) return null;
  const file = join(SSH_CACHE_ROOT, name);
  return existsSync(file) ? file : null;
};
// Pandoc（1.7.7）的真实安装用例用本机缓存里的 7 个 .deb（不联网）：~/.zcode-android/deps-cache/pandoc-trixie/<文件名>。
// 回退链与 tools/build-pandoc-packages.py 的 default_cache() 完全一致：ZCODE_PANDOC_CACHE（直接是叶子目录）优先；
// 其次 ZCODE_DEPS_CACHE（目录名 pandoc-trixie 或目录里已有 pandoc 主包 .deb 时直接当缓存目录，否则当 deps-cache 父目录拼 pandoc-trixie）；最后默认路径。
const PANDOC_CACHE_ROOT = (() => {
  // 显式 --cache <目录> 优先于环境变量（与 build-pandoc-packages.py 的 --cache 优先级一致）。
  const cacheArgIdx = process.argv.indexOf("--cache");
  if (cacheArgIdx >= 0 && process.argv[cacheArgIdx + 1] && !process.argv[cacheArgIdx + 1].startsWith("--")) {
    return process.argv[cacheArgIdx + 1];
  }
  const pandocCache = (process.env.ZCODE_PANDOC_CACHE || "").trim();
  if (pandocCache) return pandocCache;
  const depsCache = (process.env.ZCODE_DEPS_CACHE || "").trim();
  if (depsCache) {
    if (basename(depsCache.replace(/\/+$/, "")) === "pandoc-trixie" || existsSync(join(depsCache, "pandoc_3.1.11.1+ds-2_arm64.deb"))) return depsCache;
    return join(depsCache, "pandoc-trixie");
  }
  return join(PHP_DEB_CACHE_ROOT, "pandoc-trixie");
})();
const findPandocDeb = (name) => {
  if (typeof name !== "string" || !/^[\w.~+-]+$/.test(name)) return null;
  const file = join(PANDOC_CACHE_ROOT, name);
  return existsSync(file) ? file : null;
};
// SQLLine 的真实安装用例用本机缓存里的四个 jar（不联网）：~/.zcode-android/deps-cache/sqlline-maven/<pkg.file>。
const SQLLINE_CACHE_ROOT = join(PHP_DEB_CACHE_ROOT, "sqlline-maven");
const findSqllineCache = (relative) => {
  if (typeof relative !== "string" || relative.length === 0 || relative.startsWith("/") || relative.includes("\0")) return null;
  if (relative.split("/").some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) return null;
  const file = join(SQLLINE_CACHE_ROOT, relative);
  return existsSync(file) ? file : null;
};
mkdirSync(join(appDir, "files", "cli"), { recursive: true });

// 造测试样本包
const zipBin = Buffer.from("#!/bin/sh\necho zip-v1\n" + "a".repeat(256));
const zipPkg = makeZip("tool-1.0/tool", zipBin);

const zipBinV2 = Buffer.from("#!/bin/sh\necho zip-v2\n" + "b".repeat(256));
const zipPkgV2 = makeZip("tool-2.0/tool", zipBinV2);

const pyTarGz = gzipSync(
  makeTar([
    { name: "python/bin/", typeflag: "5", mode: 0o755 },
    { name: "python/bin/python3.13", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho py313\n" },
    { name: "python/bin/python3", typeflag: "2", linkname: "python3.13" },
    { name: "python/lib/hello.py", typeflag: "0", mode: 0o644, content: "print('hi')\n" },
  ]),
);

// 带附件的工具（1.6.8 的 Rust）：官方包里只有三个组件，入口 bin/cargo-shim 在引擎包自带的附件里。
const rustTarXz = makeTarXz([
  { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
  { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
  { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
]);
// 撞名用：官方包里也有一个 bin/cargo-shim。
const rustClashTarXz = makeTarXz([
  { name: "rust-1.100.1/rustc/bin/cargo-shim", typeflag: "0", mode: 0o755, content: "FAKE" },
  { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
  { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
]);
const ffTarXz = makeTarXz([
  { name: "ffmpeg-9.1/bin/ffmpeg", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho ff91\n" },
  { name: "ffmpeg-9.1/bin/ffprobe", typeflag: "0", mode: 0o755, content: "SHOULD_NOT_EXTRACT" },
  { name: "ffmpeg-9.1/bin/ffplay", typeflag: "0", mode: 0o755, content: "SHOULD_NOT_EXTRACT_2" },
  { name: "ffmpeg-9.1/LICENSE.txt", typeflag: "0", mode: 0o644, content: "GPL-3.0-or-later\n" },
]);

// 多包（deb-pick，curl 那种「设备上直接下 Debian 官方 .deb」）：两个包里各取几个文件。
const debCurl = makeDeb([
  { name: "./usr/bin/curl", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho curl-bundle\n" },
  { name: "./usr/share/doc/curl/copyright", typeflag: "0", mode: 0o644, content: "curl copyright\n" },
  { name: "./usr/share/man/man1/curl.1.gz", typeflag: "0", mode: 0o644, content: "MAN" },
]);
const debLibcurl = makeDeb([
  { name: "./usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", typeflag: "0", mode: 0o755, content: "libcurl-real" },
  { name: "./usr/lib/aarch64-linux-gnu/libcurl.so.4", typeflag: "2", linkname: "libcurl.so.4.7.0" },
  { name: "./usr/share/doc/libcurl4/copyright", typeflag: "0", mode: 0o644, content: "libcurl copyright\n" },
]);

// 取整棵子树的包（给 R 这类「一个包里上千个文件、只要其中一棵子树」的包用）。模拟 CRAN 的 r-base-core：程序都在 usr/lib/R 下面，
// 其中几处配置是指向 /etc/R 的绝对软链（以前这种链接会让整包失败）；子树外面还有没选的东西。每次调用给一份新的，用例可以往里加条目。
// 路径都不到 100 个字符（makeTar 不写 GNU 长名）。
const rCoreEntries = () => [
  { name: "./usr/lib/R/", typeflag: "5", mode: 0o755 },
  { name: "./usr/lib/R/bin/exec/R", typeflag: "0", mode: 0o755, content: "R-binary" },
  { name: "./usr/lib/R/bin/R", typeflag: "2", linkname: "exec/R" },
  { name: "./usr/lib/R/etc/Renviron", typeflag: "0", mode: 0o644, content: "R_ENVIRON\n" },
  { name: "./usr/lib/R/etc/Rprofile.site", typeflag: "2", linkname: "/etc/R/Rprofile.site" },
  { name: "./usr/lib/R/etc/ldpaths", typeflag: "2", linkname: "/etc/R/ldpaths" },
  { name: "./usr/lib/R/etc/javaconf", typeflag: "2", linkname: "/etc/R/javaconf" },
  { name: "./usr/lib/R/library/base/DESCRIPTION", typeflag: "0", mode: 0o644, content: "Package: base\n" },
  { name: "./usr/lib/R/library/base/R/base.rdx", typeflag: "0", mode: 0o644, content: "rdx" },
  { name: "./usr/lib/R/library/base/R/base.rdb", typeflag: "1", linkname: "./usr/lib/R/library/base/R/base.rdx" },
  { name: "./usr/lib/R/library/stats/DESCRIPTION", typeflag: "0", mode: 0o644, content: "Package: stats\n" },
  { name: "./usr/lib/R/library/stats/libs/stats.so", typeflag: "0", mode: 0o755, content: "so" },
  { name: "./usr/lib/R/share/encodings/CP1252", typeflag: "0", mode: 0o644, content: "cp1252" },
  { name: "./usr/lib/R/share/中文/说明.txt", typeflag: "0", mode: 0o644, content: "说明\n" },
  { name: "./usr/lib/R/doc/html/index.html", typeflag: "0", mode: 0o644, content: "help index" },
  { name: "./usr/lib/R/doc/html/packages/base.html", typeflag: "0", mode: 0o644, content: "help base" },
  { name: "./usr/lib/R/doc/manual/R-intro.pdf", typeflag: "0", mode: 0o644, content: "PDF" },
  { name: "./usr/bin/Rscript", typeflag: "0", mode: 0o755, content: "Rscript" },
  { name: "./usr/bin/R", typeflag: "2", linkname: "/usr/lib/R/bin/R" },
  { name: "./usr/share/doc/r-base-core/copyright", typeflag: "0", mode: 0o644, content: "GPL-3\n" },
  { name: "./etc/R/Rprofile.site", typeflag: "0", mode: 0o644, content: "site profile\n" },
];
/** r-base-core 这种类包的取法：子树 usr/lib/R 整棵落到工具目录根下（doc/ 不要），子树外面的 Rscript 用 exact + dest 取（curl 那种老写法）。 */
const rCorePicks = [
  { exact: "usr/bin/Rscript", dest: "bin/Rscript", mode: 0o755 },
  { subtree: "usr/lib/R", dest: "", exclude: ["doc/**"] },
];
const rCoreDeb = makeDeb(rCoreEntries(), { data: "xz" });
// 一个推荐包（模拟 r-cran-mass）：包的文件在 usr/lib/R/site-library/<包名>/ 下面，取这一个目录。
const rMassDeb = makeDeb([
  { name: "./usr/lib/R/site-library/MASS/DESCRIPTION", typeflag: "0", mode: 0o644, content: "Package: MASS\n" },
  { name: "./usr/lib/R/site-library/MASS/R/MASS.rdb", typeflag: "0", mode: 0o644, content: "rdb" },
  { name: "./usr/lib/R/site-library/MASS/NEWS", typeflag: "0", mode: 0o644, content: "news" },
  { name: "./usr/share/doc/r-cran-mass/copyright", typeflag: "0", mode: 0o644, content: "GPL\n" },
]);

// 模拟官方 JDK 的包（tar-gz-tree + stripPrefix）：顶层目录 jdk-21.0.13.1+2/，legal/ 下是相对软链
// （官方 JDK 包里 205 个软链全在 legal/：同目录的指向自己模块的、跨模块的指向 ../java.base/ 的）。
const jdkTarGz = gzipSync(
  makeTar([
    { name: "jdk-21.0.13.1+2/bin/", typeflag: "5", mode: 0o755 },
    { name: "jdk-21.0.13.1+2/bin/java", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho jdk21\n" },
    { name: "jdk-21.0.13.1+2/release", typeflag: "0", mode: 0o644, content: "JAVA_VERSION=\"21.0.13.1\"\n" },
    { name: "jdk-21.0.13.1+2/legal/", typeflag: "5", mode: 0o755 },
    { name: "jdk-21.0.13.1+2/legal/java.base/", typeflag: "5", mode: 0o755 },
    { name: "jdk-21.0.13.1+2/legal/java.base/ASSEMBLY_EXCEPTION", typeflag: "0", mode: 0o644, content: "assembly exception\n" },
    { name: "jdk-21.0.13.1+2/legal/java.base/ADDITIONAL_LICENSE_INFO", typeflag: "2", linkname: "ASSEMBLY_EXCEPTION" },
    { name: "jdk-21.0.13.1+2/legal/java.rmi/", typeflag: "5", mode: 0o755 },
    { name: "jdk-21.0.13.1+2/legal/java.rmi/ADDITIONAL_LICENSE_INFO", typeflag: "2", linkname: "../java.base/ASSEMBLY_EXCEPTION" },
  ]),
);

const badMirrorPkg = Buffer.from("corrupted-bytes-from-evil-mirror");

// ── zip-tree（1.6.9 外置 Dart SDK 的包：一个 zip、里面是整棵目录树）的样本和用例辅助 ──────────────
// 模拟官方 Dart SDK 的包：顶层 dart-sdk/，全是普通文件（没有目录条目、没有软链），全 deflate，带 Unix 权限位。
const dartRun = "#!/bin/sh\necho dart3137\n";
const dartTreeEntries = [
  { name: "dart-sdk/bin/dart", content: dartRun, deflate: true, mode: 0o755 },
  { name: "dart-sdk/bin/dartvm", content: "vm", deflate: true, mode: 0o755 },
  { name: "dart-sdk/bin/dartaotruntime", content: "aot", deflate: true, mode: 0o755 },
  { name: "dart-sdk/bin/dart.sym", content: "symbols", deflate: true, mode: 0o644 },
  { name: "dart-sdk/bin/utils/gen_snapshot", content: "gen", deflate: true, mode: 0o755 },
  { name: "dart-sdk/bin/snapshots/dartdev.dart.snapshot", content: "snapshot", deflate: true, mode: 0o644 },
  { name: "dart-sdk/lib/core/core.dart", content: "library core;\n", deflate: true, mode: 0o644 },
  { name: "dart-sdk/lib/_internal/中文.dart", content: "// 中文\n", deflate: true, mode: 0o644 },
  { name: "dart-sdk/version", content: "3.13.7\n", deflate: true, mode: 0o644 },
];
/** 造好 zip 落盘，返回字节（给本机 HTTP 服务器当响应体）。 */
const zipBytes = (file, entries, options) => {
  writeZip(file, entries, options);
  return readFileSync(file);
};
const dartZip = zipBytes(join(root, "dart-sdk.zip"), dartTreeEntries);
// 校验值和字节数都对得上、结构却是坏的 zip-tree 包（有条目带 ..）：安装器要拒绝，不留半截。
const dartBadZip = zipBytes(join(root, "dart-sdk-bad.zip"), [
  { name: "dart-sdk/bin/dart", content: dartRun, deflate: true, mode: 0o755 },
  { name: "dart-sdk/lib/../../evil", content: "should never be written", deflate: true, mode: 0o644 },
]);

// ── 2.2 整树解包的总字节上限：声明 512 MiB / 512 MiB + 1 的超小 tar.gz ───────────────────────────────
const LIMIT_512_MIB = 512 * 1024 * 1024;
// 正好 512 MiB：默认上限放行（再往下读内容才发现没数据，报「压缩包不完整」）
const tarDeclared512 = makeTarDeclaredSize("tool/big.bin", LIMIT_512_MIB);
// 512 MiB + 1：差一个字节就撞上限
const tarDeclaredOver512 = makeTarDeclaredSize("tool/big.bin", LIMIT_512_MIB + 1);
// 10001 个目录条目：探条数上限（清单最小 10000 条；默认 30000 条）。全是同一条目录，几万字节、解包很快。
const tarManyDirs = gzipSync(
  makeTar(Array.from({ length: 10_001 }, () => ({ name: "d/", typeflag: "5", mode: 0o755 }))),
);

// ── 2.3 主包之外带一组附加 .deb（模拟 .NET SDK：tar.gz 整树 + 两个 .deb 各取若干文件） ──────────────
const extraMainTarGz = gzipSync(
  makeTar([
    { name: "dotnet/", typeflag: "5", mode: 0o755 },
    { name: "dotnet/dotnet", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho dotnet\n" },
    { name: "dotnet/sdk/version", typeflag: "0", mode: 0o644, content: "10.0.405\n" },
  ]),
);
const extraDebOpenSsl = makeDeb([
  { name: "./usr/lib/aarch64-linux-gnu/libssl.so.3", typeflag: "0", mode: 0o755, content: "ssl-real" },
  { name: "./usr/lib/aarch64-linux-gnu/libcrypto.so.3", typeflag: "0", mode: 0o755, content: "crypto-real" },
  { name: "./usr/share/doc/libssl3t64/copyright", typeflag: "0", mode: 0o644, content: "ssl copyright\n" },
  { name: "./usr/lib/aarch64-linux-gnu/unused.so", typeflag: "0", mode: 0o644, content: "NOT_NEEDED" },
]);
const extraDebIcu = makeDeb(
  [
    { name: "./usr/lib/aarch64-linux-gnu/libicudata.so.76.1", typeflag: "0", mode: 0o755, content: "icu-data" },
    { name: "./usr/share/doc/libicu76/copyright", typeflag: "0", mode: 0o644, content: "icu copyright\n" },
  ],
  { data: "xz" },
);
// 带设备节点的附加包（设备节点在包内任何位置都让整包失败，哪怕没被 pick 选中）。
const extraDebDevice = makeDeb([
  { name: "./usr/lib/aarch64-linux-gnu/libssl.so.3", typeflag: "0", mode: 0o755, content: "ssl-real" },
  { name: "./dev/null", typeflag: "3" },
]);

const text = (path) => readFileSync(path, "utf8");
const mode = (path) => statSync(path).mode & 0o777;
/** 就地改 zip 的几个字节（造坏包）。 */
const mutate = (file, edit) => {
  const bytes = readFileSync(file);
  edit(bytes);
  writeFileSync(file, bytes);
};
// 第三方的两种读法，只用来对账（解包器读出来的要和它们一致，不自己验自己）。本机没有就不对账，不让测试因此失败。
const HAS_UNZIP = spawnSync("unzip", ["-v"]).error === undefined;
const HAS_PYTHON = spawnSync("python3", ["-I", "-c", "import zipfile"]).status === 0;
const unzip = (args) => spawnSync("unzip", args, { maxBuffer: 256 * 1024 * 1024 });
const pythonRead = (zipPath, name) =>
  spawnSync("python3", ["-I", "-c", "import sys, zipfile\nsys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))", zipPath, name], {
    maxBuffer: 256 * 1024 * 1024,
  });

/**
 * zip-tree 的用例一个一个沙盒（root 下的 zt-NN/）：里面只有 case.zip、dest* 和金丝雀 canary/canary.txt。
 * 用例过了再核对金丝雀没被动、沙盒里没多出东西——也就是没写到 dest 外面。
 */
let zipTreeCaseNumber = 0;
async function zipTreeTest(name, body) {
  zipTreeCaseNumber += 1;
  const sandbox = join(root, `zt-${String(zipTreeCaseNumber).padStart(2, "0")}`);
  mkdirSync(join(sandbox, "canary"), { recursive: true });
  writeFileSync(join(sandbox, "canary", "canary.txt"), "untouched");
  const context = { sandbox, zip: join(sandbox, "case.zip"), dest: join(sandbox, "dest") };
  await test(name, async () => {
    await body(context);
    assert.equal(text(join(sandbox, "canary", "canary.txt")), "untouched", "金丝雀文件被动了（写到 dest 外面了？）");
    assert.deepEqual(readdirSync(join(sandbox, "canary")), ["canary.txt"], "金丝雀目录被动了");
    const extra = readdirSync(sandbox).filter((entry) => entry !== "canary" && entry !== "case.zip" && !entry.startsWith("dest"));
    assert.deepEqual(extra, [], "沙盒里多出了不该有的东西（写到 dest 外面了？）");
  });
}

/** 目录里的全部条目（目录也算），排好序的相对路径；软链标成 link:<路径>——deb-pick 落盘的只该有普通文件和目录。 */
function treeOf(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (at, prefix) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.push(`link:${rel}`);
      else if (entry.isDirectory()) {
        out.push(`${rel}/`);
        walk(join(at, entry.name), rel);
      } else out.push(rel);
    }
  };
  walk(dir, "");
  return out.sort();
}

/**
 * deb-pick 取子树的用例一个一个沙盒（root 下的 dp-NN/）：里面只有 case.deb、dest* 和金丝雀 canary/canary.txt。
 * 用例过了再核对金丝雀没被动、沙盒里没多出东西——解包器解 .deb 时会往系统临时目录抽一份 data.tar（收尾时删掉），落盘的只该在 dest 里。
 */
let debPickCaseNumber = 0;
async function debPickTest(name, body) {
  debPickCaseNumber += 1;
  const sandbox = join(root, `dp-${String(debPickCaseNumber).padStart(2, "0")}`);
  mkdirSync(join(sandbox, "canary"), { recursive: true });
  writeFileSync(join(sandbox, "canary", "canary.txt"), "untouched");
  const context = { sandbox, deb: join(sandbox, "case.deb"), dest: join(sandbox, "dest") };
  await test(name, async () => {
    await body(context);
    assert.equal(text(join(sandbox, "canary", "canary.txt")), "untouched", "金丝雀文件被动了");
    assert.deepEqual(readdirSync(join(sandbox, "canary")), ["canary.txt"], "金丝雀目录被动了");
    const extra = readdirSync(sandbox).filter((entry) => entry !== "canary" && entry !== "case.deb" && !entry.startsWith("dest"));
    assert.deepEqual(extra, [], "沙盒里多出了不该有的东西（写到 dest 外面了？）");
  });
}

// 起本机 HTTP 服务器
const server = createServer((req, res) => {
  if (req.url === "/fail") {
    res.writeHead(502);
    res.end("bad gateway");
    return;
  }
  if (req.url === "/zip-v1.zip") {
    res.writeHead(200, { "content-length": String(zipPkg.length) });
    res.end(zipPkg);
    return;
  }
  if (req.url === "/zip-v2.zip") {
    res.writeHead(200, { "content-length": String(zipPkgV2.length) });
    res.end(zipPkgV2);
    return;
  }
  if (req.url === "/py.tar.gz") {
    res.writeHead(200, { "content-length": String(pyTarGz.length) });
    res.end(pyTarGz);
    return;
  }
  if (req.url === "/ff.tar.xz") {
    res.writeHead(200, { "content-length": String(ffTarXz.length) });
    res.end(ffTarXz);
    return;
  }
  if (req.url === "/rust.tar.xz") {
    res.writeHead(200, { "content-length": String(rustTarXz.length) });
    res.end(rustTarXz);
    return;
  }
  if (req.url === "/rust-clash.tar.xz") {
    res.writeHead(200, { "content-length": String(rustClashTarXz.length) });
    res.end(rustClashTarXz);
    return;
  }
  if (req.url === "/deb-curl.deb") {
    res.writeHead(200, { "content-length": String(debCurl.length) });
    res.end(debCurl);
    return;
  }
  if (req.url === "/deb-libcurl.deb") {
    res.writeHead(200, { "content-length": String(debLibcurl.length) });
    res.end(debLibcurl);
    return;
  }
  if (req.url === "/deb-r-core.deb") {
    res.writeHead(200, { "content-length": String(rCoreDeb.length) });
    res.end(rCoreDeb);
    return;
  }
  if (req.url === "/deb-r-mass.deb") {
    res.writeHead(200, { "content-length": String(rMassDeb.length) });
    res.end(rMassDeb);
    return;
  }
  if (req.url.startsWith("/sqlline-cache/")) {
    // SQLLine 的四个真实 jar 从本机缓存读（/sqlline-cache/<pkg.file>；只读，不经网络）；缺文件就 404。
    const file = findSqllineCache(req.url.slice("/sqlline-cache/".length));
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url.startsWith("/deps-cache/")) {
    // ImageMagick / C# 的真实包从本机缓存读（/deps-cache/<目录名>/<文件名>；只读，不经网络）；缺文件就 404。
    const [, , dirName, ...rest] = req.url.split("/");
    const file = findCachedPackage(dirName, rest.join("/"));
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url.startsWith("/pandoc-cache/")) {
    // 外置 Pandoc 的真实 .deb 从本机缓存读（只读，不经网络）；缺文件就 404。
    const file = findPandocDeb(basename(req.url));
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url.startsWith("/ssh-cache/")) {
    // 外置 SSH 的真实 .deb 从本机缓存读（只读，不经网络）；缺文件就 404。
    const file = findSshDeb(basename(req.url));
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url.startsWith("/php-cache/")) {
    // 外置 PHP 的真实 .deb 从本机缓存读（只读，不经网络）；缺文件就 404。
    const file = findPhpDeb(basename(req.url));
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url === "/jdk.tar.gz") {
    res.writeHead(200, { "content-length": String(jdkTarGz.length) });
    res.end(jdkTarGz);
    return;
  }
  if (req.url === "/bad-mirror.zip") {
    res.writeHead(200, { "content-length": String(badMirrorPkg.length) });
    res.end(badMirrorPkg);
    return;
  }
  if (req.url === "/dart.zip" || req.url === "/dart-bad.zip") {
    const body = req.url === "/dart.zip" ? dartZip : dartBadZip;
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url === "/stall") {
    res.writeHead(200);
    res.write(Buffer.from("partial"));
    setTimeout(() => {
      try {
        res.end();
      } catch {}
    }, 2000);
    return;
  }
  if (req.url === "/drip") {
    res.writeHead(200);
    const timer = setInterval(() => {
      try {
        res.write(Buffer.from("x"));
      } catch {
        clearInterval(timer);
      }
    }, 30);
    req.on("close", () => clearInterval(timer));
    return;
  }
  if (req.url === "/slow-zip-v1.zip") {
    res.writeHead(200, { "content-length": String(zipPkg.length) });
    setTimeout(() => {
      try {
        res.end(zipPkg);
      } catch {}
    }, 180);
    return;
  }
  if (req.url === "/tar-512.tar.gz" || req.url === "/tar-512-plus1.tar.gz" || req.url === "/tar-many-dirs.tar.gz") {
    const body =
      req.url === "/tar-512.tar.gz" ? tarDeclared512 : req.url === "/tar-512-plus1.tar.gz" ? tarDeclaredOver512 : tarManyDirs;
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  if (req.url === "/extra-main.tar.gz" || req.url === "/extra-ssl.deb" || req.url === "/extra-icu.deb" || req.url === "/extra-device.deb") {
    const body = {
      "/extra-main.tar.gz": extraMainTarGz,
      "/extra-ssl.deb": extraDebOpenSsl,
      "/extra-icu.deb": extraDebIcu,
      "/extra-device.deb": extraDebDevice,
    }[req.url];
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

try {
  // 1. 清单与归一化
  await test("清单：包含 libtv / python / ffmpeg / curl / rust / jdk / dart / r / octave / php / imagemagick / dotnet / sqlline / ssh / ocr / latex / pandoc 十七个工具，字段完整；Godot 本版撤下", () => {
    const names = CATALOG.map((e) => e.name);
    assert.deepEqual(names, ["libtv", "python", "ffmpeg", "curl", "rust", "jdk", "dart", "r", "octave", "php", "imagemagick", "dotnet", "sqlline", "ssh", "ocr", "latex", "pandoc"]);
    for (const name of names) {
      const e = catalogEntry(name);
      assert.ok(e.displayName && e.version);
      if (e.archive === "files") {
        if (e.sha256 !== undefined) assert.match(e.sha256, /^[0-9a-f]{64}$/, `${e.name} 的整组指纹不对`);
        assert.ok(e.packages.length > 0 && e.downloadBytes > 0 && e.installedBytes > 0);
        for (const pkg of e.packages) {
          assert.ok(pkg.urls.length >= 2 && pkg.urls.every((url) => url.startsWith("https://")), `${pkg.file} 的来源不对`);
          assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 缺字节数或校验值`);
          assert.ok(
            typeof pkg.dest === "string" && pkg.dest.length > 0 && !pkg.dest.startsWith("/") && !pkg.dest.split("/").includes(".."),
            `${pkg.file} 的 dest 不是干净的相对路径`,
          );
          if (name === "sqlline") assert.match(pkg.dest, /^lib\//, `${pkg.file} 的 dest`);
        }
      } else {
        assert.ok(e.sha256 && e.bytes > 0);
        if (e.packages) {
          assert.equal(e.archive, "deb-pick");
          assert.ok(e.packages.length > 0);
          for (const pkg of e.packages) {
            assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 2, `${pkg.file} 的来源太少`);
            assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 缺字节数或校验值`);
            assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
          }
        } else {
          assert.ok(Array.isArray(e.urls) && e.urls.length >= 1);
          assert.ok(Array.isArray(e.mirrors));
          assert.equal(e.urls[0], e.url);
        }
      }
    }
    assert.equal(catalogEntry("libtv").modes, null);
    assert.equal(catalogEntry("libtv").depsSubdir, undefined);
    assert.equal(catalogEntry("libtv").userBase, undefined);
    assert.deepEqual(catalogEntry("python").modes, ["necessary", "heavy"]);
    assert.equal(catalogEntry("python").defaultMode, "necessary");
    assert.equal(catalogEntry("python").userBase, true);
    assert.equal(catalogEntry("ffmpeg").displayVersion, "9.1");
    assert.equal(catalogEntry("ffmpeg").userBase, undefined);
    assert.equal(catalogEntry("curl").modes, null);
    assert.equal(catalogEntry("curl").archive, "deb-pick");
    // jdk（1.6.8 外置 JDK）：tar-gz-tree 解整棵树、stripPrefix 去掉官方包的顶层目录；空间预检按装好的真实字节数算。
    const jdk = catalogEntry("jdk");
    assert.equal(jdk.archive, "tar-gz-tree");
    assert.equal(jdk.stripPrefix, "jdk-21.0.13.1+2/");
    assert.equal(jdk.executable, "bin/java");
    assert.equal(jdk.support, "jdk-support");
    assert.equal(jdk.bytes, 206031041);
    assert.equal(jdk.installedBytes, 362366641);
    assert.deepEqual(jdk.modes, ["necessary", "heavy"]);
    assert.equal(jdk.defaultMode, "necessary");
    assert.equal(jdk.depsSubdir, "jdk-cache");
    // dart（1.6.9 外置 Dart SDK）：zip-tree 解整棵树、stripPrefix 去掉官方包的顶层目录 dart-sdk/；只有开关；不裁剪（没有 exclude）；
    // 空间预检按装好的真实字节数算（整棵树 1047 个文件）。
    const dart = catalogEntry("dart");
    assert.equal(dart.archive, "zip-tree");
    assert.equal(dart.stripPrefix, "dart-sdk/");
    assert.equal(dart.executable, "bin/dart");
    assert.equal(dart.version, "3.13.7");
    assert.equal(dart.urls.length, 3, "官方归档 + CFUG + 南大");
    assert.equal(dart.bytes, 236443245);
    assert.equal(dart.downloadBytes, 236443245);
    assert.equal(dart.installedBytes, 675146306);
    assert.deepEqual(dart.modes, null);
    assert.equal(dart.defaultMode, null);
    assert.equal(dart.memoryMb, 512);
    assert.equal(dart.rssLimitKb, 1_572_864);
    assert.equal(dart.builds, true);
    assert.equal(dart.pubHosted, "https://pub.flutter-io.cn");
    assert.equal(dart.exclude, undefined);
    assert.equal(dart.passthrough, undefined);
    assert.equal(dart.depsSubdir, "pub-cache");
    assert.deepEqual(dart.depsEnv, { PUB_CACHE: "{deps}" });
    // r（1.7.0 外置 R 4.5.1，界面名「R工程」）：deb-pick 多包（CRAN 的 16 个 R 包 + Debian 11 的 71 个运行库 + gcc-10-base + 3 个字体包），
    // 每个包三个公开来源；空间预检按装好的真实字节数算；入口在 usr/lib/R/bin/ 下，附件是 r-support。
    const r = catalogEntry("r");
    assert.equal(r.displayName, "R工程（外置）");
    assert.equal(r.archive, "deb-pick");
    assert.equal(r.packages.length, 91);
    assert.equal(r.bytes, r.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 91 个包的下载字节之和");
    assert.equal(r.bytes, 89226950);
    assert.equal(r.downloadBytes, 89226950);
    // 装好的字节数：真机上装完量的（分支在电脑上量的是 151532918；之后附件加了两处适配、1.7.0 又补了 X11 的三个库和图形模块）。
    assert.equal(r.installedBytes, 152279441);
    assert.equal(r.memoryNote, "建议 8 GB 内存及以上的手机使用。");
    for (const pkg of r.packages) {
      assert.equal(pkg.urls.length, 3, `${pkg.file} 要有三个来源`);
      assert.equal(new Set(pkg.urls).size, 3, `${pkg.file} 的三个来源不该重复`);
    }
    assert.deepEqual(r.packages[0].urls.slice(0, 1), ["https://cloud.r-project.org/bin/linux/debian/bullseye-cran40/r-base-core_4.5.1-1~bullseyecran.0_arm64.deb"]);
    assert.equal(r.executable, "usr/lib/R/bin/exec/R");
    assert.deepEqual(r.programs, { "r-script": { program: "usr/lib/R/bin/exec/R", prepend: ["--slave", "--no-echo", "-f"], label: "Rscript" } });
    assert.equal(r.support, "r-support");
    assert.equal(r.env.R_HOME, "{tool}/usr/lib/R");
    assert.equal(r.env.R_SHARE_DIR, "{tool}/usr/share/R/share");
    assert.equal(r.env.FONTCONFIG_PATH, "{tool}/etc/fonts");
    assert.equal(r.env.LC_ALL, "C.UTF-8");
    assert.equal(Object.keys(r.env).length, 5, "R_LIBS_USER 已移到 depsEnv，静态 env 剩 5 条");
    assert.equal(r.depsSubdir, "r-lib");
    assert.deepEqual(r.depsEnv, { R_LIBS_USER: "{deps}" });
    assert.equal(r.memoryMb, 512);
    assert.equal(r.rssLimitKb, 1_572_864);
    assert.equal(r.builds, false);
    assert.deepEqual(r.modes, null);
    assert.equal(r.defaultMode, null);
    assert.equal(r.license, "GPL-2.0-or-later / GPL-3.0");
    // 每个包都取了文件；运行库都是「真实文件 + dest 改名成 soname」落在 lib/ 下（解包器不落盘软链）。
    for (const pkg of r.packages) assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    const libPicks = r.packages.flatMap((pkg) => pkg.pick.filter((p) => p.exact && p.dest.startsWith("lib/")));
    assert.equal(libPicks.length, 80, "lib/ 下的 80 个文件：79 个 Debian 运行库（其中 libXt / libSM / libICE 三个是 1.7.0 真机验证后补的，图形模块加载要它们）+ libR.so");
    assert.ok(libPicks.every((p) => !p.exact.includes(".so.3 -> ") && p.mode === 0o755));
    assert.ok(libPicks.some((p) => p.exact === "usr/lib/aarch64-linux-gnu/libcairo.so.2.11600.0" && p.dest === "lib/libcairo.so.2"));
    // 入口那一包：libR.so 取到 lib/（exec/R 的 NEEDED 是 libR.so，启动器的库搜索路径里有 <工具>/lib）；窗口、翻译在解包时裁掉。
    const core = r.packages[0].pick;
    assert.ok(core.some((p) => p.exact === "usr/lib/R/lib/libR.so" && p.dest === "lib/libR.so"));
    // 窗口相关的只裁掉 R_de.so 和 tcltk；R_X11.so 留着（1.7.0 真机验证：少了它每次画图 stderr 里都多一条加载失败的警告，
    // 所以把 libXt / libSM / libICE 也补进了清单）——手机上没有显示服务器，x11() 照样开不了窗口。
    const rCorePick = core.find((p) => p.subtree === "usr/lib/R");
    assert.ok(rCorePick && rCorePick.exclude.includes("modules/R_de.so") && rCorePick.exclude.includes("library/tcltk/**"));
    assert.equal(rCorePick.exclude.includes("modules/R_X11.so"), false, "图形模块 R_X11.so 现在是留着的");
    for (const soname of ["libXt.so.6", "libSM.so.6", "libICE.so.6"]) assert.ok(r.packages.some((pkg) => pkg.pick.some((rule) => rule.dest === `lib/${soname}`)), `少了 ${soname}`);
    assert.ok(core.some((p) => p.subtree === "usr/share/R/share"));
    // php（1.7.x 外置 PHP，界面名「PHP（外置）」）：Debian 官方 .deb 走 deb-pick；每个包至少四个公开来源；
    // 入口是包里的可执行文件落到 bin/php；附件 php-support；两条环境变量；只有开关、不编译、没有依赖目录、没有 passthrough；
    // 用第二套 glibc 2.41。底座已定稿：Debian 13 / PHP 8.4.29 / 83 个 .deb / 29 个扩展（下载约 35 MB、装好约 111 MB），这里不写死。
    // 内存预留 256 MB、看门狗 1 GB 已定稿（这里只断言正数）。
    const php = catalogEntry("php");
    assert.equal(php.displayName, "PHP（外置）");
    assert.equal(php.archive, "deb-pick");
    assert.equal(php.bytes, php.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是清单里各包下载字节之和");
    assert.equal(php.downloadBytes, php.bytes);
    for (const pkg of php.packages) {
      assert.ok(pkg.urls.length >= 4, `${pkg.file} 的来源太少`);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://")), `${pkg.file} 的来源要是 https`);
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    }
    assert.equal(php.executable, "bin/php");
    assert.equal(php.support, "php-support");
    assert.equal(php.skill, "cli-php");
    assert.deepEqual(php.modes, null);
    assert.equal(php.defaultMode, null);
    assert.equal(php.builds, false);
    assert.equal("glibc" in php, true, "PHP 用第二套 glibc，清单里要有 glibc 一项（值随底座定）");
    assert.equal(php.passthrough, undefined);
    assert.equal(php.depsSubdir, "composer-cache");
    assert.deepEqual(php.depsEnv, { COMPOSER_CACHE_DIR: "{deps}" });
    assert.deepEqual(Object.keys(php.env).sort(), ["LC_ALL", "PHP_INI_SCAN_DIR"]);
    // 内存预留 256 MB、看门狗 1 GB 已定稿（这里只断言正数）。
    assert.ok(php.memoryMb > 0 && php.rssLimitKb > 0);
    // ssh（1.7.4 外置 SSH）：Debian 13 的 18 个 .deb 走 deb-pick；全部可执行文件都装；passwd: true；glibc 2.41；七个入口；只有开关。
    const ssh = catalogEntry("ssh");
    assert.equal(ssh.displayName, "SSH（外置）");
    assert.equal(ssh.archive, "deb-pick");
    assert.equal(ssh.packages.length, 18);
    assert.equal(ssh.bytes, ssh.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 18 个包的下载字节之和");
    assert.equal(ssh.bytes, 5505680);
    assert.equal(ssh.downloadBytes, 5505680);
    assert.equal(ssh.installedBytes, 15933391);
    for (const pkg of ssh.packages) {
      assert.ok(pkg.urls.length >= 6, `${pkg.file} 的来源太少`);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://")), `${pkg.file} 的来源要是 https`);
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    }
    assert.equal(ssh.executable, "bin/ssh");
    assert.deepEqual(ssh.programs, {
      scp: "bin/scp", sftp: "bin/sftp", "ssh-keygen": "bin/ssh-keygen", "ssh-keyscan": "bin/ssh-keyscan", "ssh-add": "bin/ssh-add", "ssh-agent": "bin/ssh-agent",
    });
    assert.equal(ssh.support, "ssh-support");
    assert.equal(ssh.skill, "cli-ssh");
    assert.deepEqual(ssh.modes, null);
    assert.equal(ssh.defaultMode, null);
    assert.equal(ssh.builds, false);
    assert.equal(ssh.glibc, "241");
    assert.equal(ssh.passwd, true);
    assert.equal(ssh.memoryMb, 64);
    assert.equal(ssh.rssLimitKb, null);
    assert.equal("env" in ssh, false);
    assert.equal("systemTimezone" in ssh, false);
    assert.ok(/^[0-9a-f]{64}$/.test(ssh.sha256));
  });

  await test("注册表归一化：1.6.6 老用户 libtv 缺字段默认开着、无档位、随行技能 cli-libtv，且不重写注册表", () => {
    const legacyDir = join(root, "legacy-app");
    const legacyReg = {
      libtv: {
        name: "libtv",
        version: "1.2.0",
        kind: "glibc",
        installedAt: "2026-12-13T00:00:00.000Z",
        executable: "bin/libtv",
        sha256: catalogEntry("libtv").sha256,
      },
    };
    writeRegistry(legacyDir, legacyReg);
    const rawBefore = readFileSync(registryFile(legacyDir), "utf8");
    const binPath = join(toolDir(legacyDir, "libtv"), "bin", "libtv");
    mkdirSync(join(toolDir(legacyDir, "libtv"), "bin"), { recursive: true });
    writeFileSync(binPath, "bin");

    const list = installedTools(legacyDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].enabled, true);
    assert.equal(list[0].mode, null);
    assert.equal(list[0].skill, "cli-libtv");
    assert.equal(list[0].broken, false);
    // 不重写注册表
    assert.equal(readFileSync(registryFile(legacyDir), "utf8"), rawBefore);
  });

  await test("注册表归一化：enabled 仅严格 false 才关；mode 非法或缺失回落 defaultMode", () => {
    const py = catalogEntry("python");
    assert.equal(normalizeRecord(py, {}).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: undefined }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: null }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: 0 }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: false }).enabled, false);
    assert.equal(normalizeRecord(py, {}).mode, "necessary");
    assert.equal(normalizeRecord(py, { mode: "invalid" }).mode, "necessary");
    assert.equal(normalizeRecord(py, { mode: "heavy" }).mode, "heavy");
    assert.equal(normalizeRecord(catalogEntry("libtv"), { mode: "heavy" }).mode, null);
  });

  await test(".disabled 停用标记读写（0 字节文件）", () => {
    assert.equal(isDisabled(appDir, "python"), false);
    setDisabled(appDir, "python", true);
    assert.equal(isDisabled(appDir, "python"), true);
    assert.equal(statSync(disabledFile(appDir, "python")).size, 0);
    setDisabled(appDir, "python", false);
    assert.equal(isDisabled(appDir, "python"), false);
    assert.equal(existsSync(disabledFile(appDir, "python")), false);
  });

  // 2. 多源下载
  await test("下载：主源失败自动换镜像并校验通过，返回实际使用的地址", async () => {
    const dest = join(root, "dl-ok.zip");
    const res = await downloadWithMirrors({
      urls: [`${base}/fail`, `${base}/zip-v1.zip`],
      dest,
      expectedBytes: zipPkg.length,
      expectedSha256: sha(zipPkg),
    });
    assert.equal(res.url, `${base}/zip-v1.zip`);
    assert.equal(res.bytes, zipPkg.length);
    assert.ok(existsSync(dest));
    rmSync(dest, { force: true });
  });

  await test("下载：镜像字节/校验不对被拒并立刻删包", async () => {
    const dest = join(root, "dl-bad.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/bad-mirror.zip`],
          dest,
          expectedBytes: zipPkg.length,
          expectedSha256: sha(zipPkg),
        }),
      /大小不对|校验值/,
    );
    assert.equal(existsSync(dest), false, "校验失败的包必须立刻删掉");
  });

  await test("下载：卡死超时中止并删包", async () => {
    const dest = join(root, "dl-stall.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/stall`],
          dest,
          expectedBytes: zipPkg.length,
          expectedSha256: sha(zipPkg),
          idleTimeoutMs: 150,
          totalTimeoutMs: 2000,
        }),
      /卡住|超时/,
    );
    assert.equal(existsSync(dest), false);
  });

  await test("下载：总超时中止并删包", async () => {
    const dest = join(root, "dl-drip.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/drip`],
          dest,
          expectedBytes: 1024 * 1024,
          expectedSha256: "0".repeat(64),
          idleTimeoutMs: 1000,
          totalTimeoutMs: 180,
        }),
      /下载超时/,
    );
    assert.equal(existsSync(dest), false);
  });

  await test("下载：同一组源只测一次速（按源只测一次）——第一包测过就记住 host 顺序，后面的包沿用；换一组源要重新测", async () => {
    const calls = [];
    const delays = { "slow.example": 300, "fast.example": 0, "mid.example": 100 };
    const fakeFetch = async (url) => {
      calls.push(url);
      const host = new URL(url).host;
      await new Promise((resolve) => setTimeout(resolve, delays[host] ?? 0));
      let sent = false;
      const chunk = new Uint8Array(128 * 1024);
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: chunk })),
            cancel: async () => {},
          }),
        },
      };
    };
    const cache = new Map();
    const first = await rankUrls(
      ["https://slow.example/a1.zip", "https://fast.example/a1.zip", "https://mid.example/a1.zip"],
      { fetchImpl: fakeFetch, cache },
    );
    assert.deepEqual(first, [
      "https://fast.example/a1.zip",
      "https://mid.example/a1.zip",
      "https://slow.example/a1.zip",
    ]);
    assert.equal(calls.length, 3, "第一组源要真的测速（每个地址一个请求）");
    const second = await rankUrls(
      ["https://slow.example/b2.zip", "https://mid.example/b2.zip", "https://fast.example/b2.zip"],
      { fetchImpl: fakeFetch, cache },
    );
    assert.equal(calls.length, 3, "同一组源的第二个包不该再测速（沿用上一次的顺序）");
    assert.deepEqual(second, [
      "https://fast.example/b2.zip",
      "https://mid.example/b2.zip",
      "https://slow.example/b2.zip",
    ]);
    const other = await rankUrls(["https://other1.example/x.zip", "https://other2.example/x.zip"], {
      fetchImpl: fakeFetch,
      cache,
    });
    assert.equal(calls.length, 5, "另一组源（host 不一样）要自己测一遍");
    assert.equal(other.length, 2);
  });

  await test("测速：探针取 512 KB；装的过程中整包下载很慢的源，后面的包不再先用它（2026-12-18 pad 上同一个工具 22 秒 / 231 秒）", async () => {
    // noteThroughput 的规矩：只看 256 KB 以上的包；慢 = 不到 300 KB/s 且不到测速最快那家的 15%。
    const cache = new Map();
    cache.bestBps = 3 * 1024 * 1024; // 测速最快 3 MB/s
    const lines = [];
    assert.equal(noteThroughput(cache, "tiny.example", 100 * 1024, 10, (l) => lines.push(l)), false, "太小的包不拿来判断");
    assert.equal(noteThroughput(cache, "ok.example", 1024 * 1024, 0.5, (l) => lines.push(l)), false, "2 MB/s 不算慢");
    assert.equal(noteThroughput(cache, "slow.example", 1024 * 1024, 8, (l) => lines.push(l)), true, "128 KB/s、不到最快那家的 15%：慢");
    assert.ok(lines.some((l) => l.includes("slow.example") && l.includes("不再先用它")));
    assert.equal(noteThroughput(cache, "slow.example", 1024 * 1024, 8), true, "已经记过的还是返回「是慢的」，但不重复记");
    assert.deepEqual([...cache.slowHosts], ["slow.example"]);
    // 最快那家只有 1.5 MB/s 时，15% 是 225 KB/s：293 KB/s 虽然不到 300 KB/s，但比最快那家慢得不多，不算慢。
    cache.bestBps = 1.5 * 1024 * 1024;
    assert.equal(noteThroughput(cache, "mid.example", 1024 * 1024, 3.5), false, "293 KB/s 但过了最快那家的 15%：不算慢");
    cache.bestBps = 3 * 1024 * 1024;
    assert.equal(noteThroughput(null, "x.example", 1024 * 1024, 20), false, "没有缓存就什么都不做");
    // rankUrls 把记成慢的源排到最后：测过速的那条路和没测过的那条路都要。
    const slow = new Map();
    slow.slowHosts = new Set(["fast.example"]);
    const fakeFetch = async (url) => {
      const host = new URL(url).host;
      const size = host === "fast.example" ? 512 * 1024 : 64 * 1024;
      let sent = false;
      return { ok: true, body: { getReader: () => ({ read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(size) })), cancel: async () => {} }) } };
    };
    const fresh = await rankUrls(["https://fast.example/a.deb", "https://mid.example/a.deb", "https://slow.example/a.deb"], { fetchImpl: fakeFetch, cache: slow });
    assert.deepEqual(fresh, ["https://mid.example/a.deb", "https://slow.example/a.deb", "https://fast.example/a.deb"], "测速最快的源被记成慢的，也要排到最后");
    assert.ok(slow.bestBps > 0, "记下这一组测出来的最快速度");
    const cached = await rankUrls(["https://fast.example/b.deb", "https://slow.example/b.deb", "https://mid.example/b.deb"], { fetchImpl: async () => { throw new Error("不该再测速"); }, cache: slow });
    assert.deepEqual(cached, ["https://mid.example/b.deb", "https://slow.example/b.deb", "https://fast.example/b.deb"]);
    // 探针大小：请求头里要的是前 512 KB。
    const probeRanges = [];
    await rankUrls(["https://p1.example/x", "https://p2.example/x"], {
      fetchImpl: async (url, init) => {
        probeRanges.push(init.headers.Range);
        let sent = false;
        return { ok: true, body: { getReader: () => ({ read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(64 * 1024) })), cancel: async () => {} }) } };
      },
    });
    assert.deepEqual([...new Set(probeRanges)], ["bytes=0-524287"]);
    // 整条流程：甲源测速快、整包慢（每 64 KB 拖 300 ms），乙源始终不拖。同一个缓存连下两个包：
    // 第一个包被甲的测速骗了、从甲下（下完就把它记成慢的）；第二个包改成先从乙下。
    const packageBytes = 320 * 1024;
    const goodPackage = Buffer.alloc(packageBytes, 0x67);
    const packageSha = createHash("sha256").update(goodPackage).digest("hex");
    const served = [];
    const flowCache = new Map();
    const flowFetch = async (url, init = {}) => {
      const host = new URL(url).host;
      const probe = Boolean(init.headers && init.headers.Range);
      served.push(`${host}:${probe ? "probe" : "full"}`);
      const total = probe ? 512 * 1024 : packageBytes;
      const piece = goodPackage.subarray(0, 64 * 1024);
      const delayMs = host === "a.example" && !probe ? 300 : 0;
      let sent = 0;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: {
          getReader: () => ({
            read: async () => {
              if (sent >= total) return { done: true };
              if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
              sent += piece.length;
              return { done: false, value: new Uint8Array(piece) };
            },
            cancel: async () => {},
          }),
        },
      };
    };
    const download = async (name) => downloadWithMirrors({
      urls: [`https://a.example/${name}`, `https://b.example/${name}`],
      dest: join(root, `rank-${name}`),
      expectedBytes: packageBytes,
      expectedSha256: packageSha,
      fetchImpl: flowFetch,
      speedtestCache: flowCache,
      speedtestTimeoutMs: 4000,
    });
    served.length = 0;
    const firstResult = await download("one.deb");
    assert.equal(firstResult.url, "https://a.example/one.deb", "第一个包：甲的测速快，先从甲下");
    assert.deepEqual([...flowCache.slowHosts], ["a.example"], "甲整包下载慢（约 210 KB/s），被记成慢的");
    served.length = 0;
    const secondResult = await download("two.deb");
    assert.equal(secondResult.url, "https://b.example/two.deb", "第二个包：先从乙下");
    assert.deepEqual(served, ["b.example:full"], "第二个包不再测速、也不再去甲");
    assert.equal(sha(readFileSync(join(root, "rank-two.deb"))), packageSha);
  });

  // 3. 流式 tar 解包与安全检查
  await test("解包：tar-gz-tree 整棵树解包、保留相对软链和可执行位", async () => {
    const arc = join(root, "py.tar.gz");
    const out = join(root, "out-py");
    writeFileSync(arc, pyTarGz);
    await extractTarGzTree(arc, out, { stripPrefix: "python/" });
    assert.equal(readFileSync(join(out, "bin", "python3.13"), "utf8"), "#!/bin/sh\necho py313\n");
    assert.equal(statSync(join(out, "bin", "python3.13")).mode & 0o111, 0o111);
    assert.equal(lstatSync(join(out, "bin", "python3")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(out, "bin", "python3")), "python3.13");
    assert.equal(readFileSync(join(out, "lib", "hello.py"), "utf8"), "print('hi')\n");
  });

  await test("解包：jdk 的 tar-gz-tree + stripPrefix——解出整棵树，legal/ 下的相对软链保留（模拟官方 JDK 包）", async () => {
    const arc = join(root, "jdk.tar.gz");
    const out = join(root, "out-jdk-tree");
    writeFileSync(arc, jdkTarGz);
    await extractTarGzTree(arc, out, { stripPrefix: "jdk-21.0.13.1+2/" });
    assert.equal(readFileSync(join(out, "bin", "java"), "utf8"), "#!/bin/sh\necho jdk21\n");
    assert.equal(statSync(join(out, "bin", "java")).mode & 0o111, 0o111);
    assert.ok(readFileSync(join(out, "release"), "utf8").includes("21.0.13.1"));
    // 软链原样保留：同目录的和跨模块（../java.base/）的都在，且能顺着读到真文件。
    assert.equal(lstatSync(join(out, "legal", "java.base", "ADDITIONAL_LICENSE_INFO")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(out, "legal", "java.base", "ADDITIONAL_LICENSE_INFO")), "ASSEMBLY_EXCEPTION");
    assert.equal(lstatSync(join(out, "legal", "java.rmi", "ADDITIONAL_LICENSE_INFO")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(out, "legal", "java.rmi", "ADDITIONAL_LICENSE_INFO")), "../java.base/ASSEMBLY_EXCEPTION");
    assert.equal(readFileSync(join(out, "legal", "java.base", "ASSEMBLY_EXCEPTION"), "utf8"), "assembly exception\n");
  });

  await test("解包：tar-xz-pick 只把指定的两个文件落盘，其余流过丢弃", async () => {
    const arc = join(root, "ff.tar.xz");
    const out = join(root, "out-ff");
    writeFileSync(arc, ffTarXz);
    await extractTarXzPick(arc, out, [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ]);
    assert.equal(readFileSync(join(out, "bin", "ffmpeg"), "utf8"), "#!/bin/sh\necho ff91\n");
    assert.equal(readFileSync(join(out, "LICENSE.txt"), "utf8"), "GPL-3.0-or-later\n");
    assert.equal(existsSync(join(out, "bin", "ffprobe")), false, "ffprobe 不应落盘");
    assert.equal(existsSync(join(out, "bin", "ffplay")), false, "ffplay 不应落盘");
  });

  await test("解包：tar-xz-pick 的 subtree 规则取整棵子树（Rust 的三个组件），其余流过丢弃；子树里有软链就拒绝", async () => {
    // 夹具里的路径都不到 100 个字符（这个测试的 makeTar 不写 GNU 长名）；真正的官方包（长名、6 万多个条目）用引擎的
    // 解包器在开发机上单独跑过：三个组件 5 秒取完，装好 506 MB，布局是 bin/rustc、bin/cargo、lib/rustlib/<目标>/lib。
    const rust = catalogEntry("rust");
    const arc = join(root, "rust.tar.xz");
    const out = join(root, "out-rust");
    writeFileSync(arc, makeTarXz([
      { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
      { name: "rust-1.100.1/rustc/lib/librustc_driver.so", typeflag: "0", mode: 0o644, content: "driver" },
      { name: "rust-1.100.1/rustc/lib/rustlib/t/bin/rust-lld", typeflag: "0", mode: 0o755, content: "lld" },
      { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
      { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/share/doc/x", typeflag: "0", mode: 0o644, content: "NOT_WANTED" },
      { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
      { name: "rust-1.100.1/rust-docs/html/index.html", typeflag: "0", mode: 0o644, content: "NOT_WANTED_2" },
    ]));
    await extractTarXzPick(arc, out, rust.pick);
    assert.equal(readFileSync(join(out, "bin", "rustc"), "utf8"), "rustc");
    assert.equal(readFileSync(join(out, "lib", "librustc_driver.so"), "utf8"), "driver");
    assert.equal(readFileSync(join(out, "lib", "rustlib", "t", "bin", "rust-lld"), "utf8"), "lld");
    assert.equal(readFileSync(join(out, "lib", "rustlib", "t", "lib", "std.rlib"), "utf8"), "std");
    assert.equal(readFileSync(join(out, "bin", "cargo"), "utf8"), "cargo");
    assert.equal(statSync(join(out, "bin", "rustc")).mode & 0o111, 0o111, "可执行的照旧可执行");
    assert.equal(statSync(join(out, "lib", "librustc_driver.so")).mode & 0o111, 0, "普通文件不该带可执行位");
    assert.equal(existsSync(join(out, "share")), false, "rust-std 的 share/ 不该落盘");
    assert.equal(existsSync(join(out, "html")), false, "rust-docs 不该落盘");
    // 子树里有软链：一律拒绝（官方 Rust 包里没有，不给以后留口子）。
    const bad = join(root, "rust-link.tar.xz");
    writeFileSync(bad, makeTarXz([
      { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
      { name: "rust-1.100.1/rustc/lib/link", typeflag: "2", linkname: "librustc_driver.so" },
    ]));
    await assert.rejects(extractTarXzPick(bad, join(root, "out-rust-link"), rust.pick), /软链/);
    // 清单里的子树一个都没有：报「缺少」。
    const empty = join(root, "rust-empty.tar.xz");
    writeFileSync(empty, makeTarXz([{ name: "rust-1.100.1/rust-docs/html/index.html", typeflag: "0", mode: 0o644, content: "x" }]));
    await assert.rejects(extractTarXzPick(empty, join(root, "out-rust-empty"), rust.pick), /缺少必需的文件/);
  });

  await test("解包安全：绝对路径 / .. / 逃逸软链 / 设备节点一律拒绝", async () => {
    const cases = [
      { label: "绝对路径", entries: [{ name: "/etc/passwd", typeflag: "0", content: "x" }], re: /绝对路径/ },
      { label: ".. 越权", entries: [{ name: "a/../../evil", typeflag: "0", content: "x" }], re: /越权路径/ },
      { label: "逃逸软链", entries: [{ name: "bin/link", typeflag: "2", linkname: "../../outside" }], re: /逃出了目标目录/ },
      { label: "绝对软链", entries: [{ name: "bin/link", typeflag: "2", linkname: "/etc/hosts" }], re: /绝对路径/ },
      { label: "设备节点", entries: [{ name: "dev/null", typeflag: "3" }], re: /设备节点/ },
    ];
    for (const c of cases) {
      const arc = join(root, `evil-${c.label}.tar.gz`);
      const out = join(root, `out-evil-${c.label}`);
      writeFileSync(arc, gzipSync(makeTar(c.entries)));
      await assert.rejects(() => extractTarGzTree(arc, out), c.re, `${c.label} 应当被拒绝`);
    }
  });

  // ── zip-tree（1.6.9）：官方 Dart SDK 的包是一个 zip、里面是整棵目录树。规矩和 tar-gz-tree 一套；每个用例一个带金丝雀的沙盒，
  //    跑完核对没写到 dest 外面（zipTreeTest）。解包器的原型在真包上和系统 unzip 逐文件对过账，这里全用合成的小包。
  await zipTreeTest("zip-tree 解包：整棵树——目录条目、stored / deflate、权限位、空文件、中文文件名；stripPrefix 去掉顶层目录、前缀外的条目跳过；空目录不建", async ({ zip, dest }) => {
    const blob = randomBytes(3 * 1024 * 1024 + 7);
    const run = "#!/bin/sh\necho v1\n";
    const entries = [
      { name: "tool-1.0/", dir: true },
      { name: "tool-1.0/bin/", dir: true },
      { name: "tool-1.0/bin/run", content: run, deflate: true, mode: 0o755 },
      { name: "tool-1.0/bin/tool", content: randomBytes(200 * 1024), mode: 0o755 },
      { name: "tool-1.0/lib/data.bin", content: blob, deflate: true },
      { name: "tool-1.0/lib/empty-deflate", content: "", deflate: true },
      { name: "tool-1.0/lib/empty-stored", content: "" },
      { name: "tool-1.0/lib/中文 目录/名字.txt", content: "你好\n", deflate: true },
      { name: "tool-1.0/emptydir/", dir: true },
      { name: "README.md", content: "outside the prefix" },
      { name: "tool-1.0/README", content: "in" },
    ];
    writeZip(zip, entries);
    const inside = entries.filter((entry) => entry.name.startsWith("tool-1.0/"));
    const bytes = inside.reduce((sum, entry) => sum + (entry.dir ? 0 : Buffer.byteLength(entry.content)), 0);
    // 前缀带不带结尾的斜杠、同一个目录连解两遍，结果都一样（后者盖前者）
    for (const stripPrefix of ["tool-1.0", "tool-1.0/"]) {
      const result = await extractZipTree(zip, dest, { stripPrefix });
      assert.equal(text(join(dest, "bin", "run")), run);
      assert.equal(mode(join(dest, "bin", "run")), 0o755, "可执行的照旧可执行");
      assert.equal(mode(join(dest, "bin", "tool")), 0o755);
      assert.ok(readFileSync(join(dest, "bin", "tool")).equals(entries[3].content));
      assert.ok(readFileSync(join(dest, "lib", "data.bin")).equals(blob));
      assert.equal(mode(join(dest, "lib", "data.bin")), 0o644, "普通文件不该带可执行位");
      assert.equal(statSync(join(dest, "lib", "empty-deflate")).size, 0);
      assert.equal(statSync(join(dest, "lib", "empty-stored")).size, 0);
      assert.equal(text(join(dest, "lib", "中文 目录", "名字.txt")), "你好\n");
      assert.equal(text(join(dest, "README")), "in");
      assert.equal(existsSync(join(dest, "emptydir")), false, "空目录条目不该建出来");
      assert.equal(existsSync(join(dest, "README.md")), false, "前缀外的条目不该落盘");
      assert.deepEqual(result, {
        // 顶层目录条目自己（tool-1.0/）就是被去掉的那层前缀，不计入——和 extractTarGzTree 同口径
        entryCount: inside.length - 1,
        fileCount: 7,
        dirCount: 3,
        symlinkCount: 0,
        totalBytes: bytes,
        excludedCount: 0,
        excludedBytes: 0,
      });
    }
  });

  await zipTreeTest("zip-tree 解包：不写 stripPrefix——整包解到目标目录根上；目标目录不存在就建", async ({ zip, dest }) => {
    writeZip(zip, [{ name: "bin/x", content: "x", mode: 0o755 }]);
    const result = await extractZipTree(zip, dest);
    assert.equal(text(join(dest, "bin", "x")), "x");
    assert.deepEqual(result, { entryCount: 1, fileCount: 1, dirCount: 1, symlinkCount: 0, totalBytes: 1, excludedCount: 0, excludedBytes: 0 });
  });

  await zipTreeTest("zip-tree 解包：exclude——命中的不落盘、记数记字节；* 不跨目录、** 跨目录；权限位不受影响；被排除的软链不建也不校验", async ({ zip, dest, sandbox }) => {
    const filler = (kb) => Buffer.alloc(kb * 1024, 0x5a);
    const entries = [
      { name: "sdk/bin/dart", content: "#!/bin/sh\necho dart\n", mode: 0o755 },
      { name: "sdk/bin/dart_asan", content: filler(100), mode: 0o755, deflate: true },
      { name: "sdk/bin/dart_msan", content: filler(90), mode: 0o755, deflate: true },
      { name: "sdk/bin/dart_tsan", content: filler(80), mode: 0o755, deflate: true },
      { name: "sdk/bin/dart.sym", content: filler(50) },
      { name: "sdk/bin/utils/gen_snapshot.sym", content: filler(40) },
      { name: "sdk/lib/deep/a.sym", content: filler(30) },
      { name: "sdk/lib/keep.txt", content: "keep\n" },
      { name: "sdk/bin/dartxasan", content: filler(1) },
    ];
    writeZip(zip, entries);
    const first = await extractZipTree(zip, dest, { stripPrefix: "sdk/", exclude: ["bin/*_asan", "bin/*_msan", "bin/*_tsan", "bin/*.sym"] });
    assert.equal(first.excludedCount, 4, "只有 bin/ 这一层的 4 个被丢掉");
    assert.equal(first.excludedBytes, (100 + 90 + 80 + 50) * 1024);
    assert.equal(first.fileCount, 5);
    assert.equal(first.entryCount, entries.length);
    assert.equal(existsSync(join(dest, "bin", "dart_asan")), false);
    assert.equal(existsSync(join(dest, "bin", "dart.sym")), false);
    assert.equal(existsSync(join(dest, "bin", "utils", "gen_snapshot.sym")), true, "* 不跨目录：bin/*.sym 管不到 bin/utils/");
    assert.equal(existsSync(join(dest, "lib", "deep", "a.sym")), true);
    assert.equal(existsSync(join(dest, "bin", "dartxasan")), true, "glob 要整个对上：dartxasan 结尾不是 _asan");
    assert.equal(mode(join(dest, "bin", "dart")), 0o755);

    const dest2 = join(sandbox, "dest-2");
    const second = await extractZipTree(zip, dest2, { stripPrefix: "sdk/", exclude: ["**/*.sym", "bin/*_?san"] });
    assert.equal(second.excludedCount, 6, "任意一层的 .sym（3 个）+ bin/ 下的三个 *_asan / _msan / _tsan");
    assert.equal(second.fileCount, 3);
    assert.equal(existsSync(join(dest2, "lib", "deep", "a.sym")), false, "**/*.sym 管得到任意一层");
    assert.equal(existsSync(join(dest2, "lib", "keep.txt")), true);

    // 被排除的软链：不建出来，所以目标逃不逃逸都无所谓（不读它的数据，也就不校验目标）
    writeZip(zip, [
      { name: "sdk/keep", content: "k" },
      { name: "sdk/skip", symlink: "../../../../etc/passwd" },
    ]);
    const dest3 = join(sandbox, "dest-3");
    const third = await extractZipTree(zip, dest3, { stripPrefix: "sdk/", exclude: ["skip"] });
    assert.equal(third.symlinkCount, 0);
    assert.equal(existsSync(join(dest3, "skip")), false);
    assert.equal(text(join(dest3, "keep")), "k");
  });

  await zipTreeTest("zip-tree 解包：软链——相对软链保留（同目录的、../ 跨目录的），照 tar-gz-tree 的规矩；软链后面的文件照常", async ({ zip, dest }) => {
    writeZip(zip, [
      { name: "sdk/bin/java", content: "#!/bin/sh\necho jdk21\n", mode: 0o755, deflate: true },
      { name: "sdk/legal/java.base/", dir: true },
      { name: "sdk/legal/java.base/ASSEMBLY_EXCEPTION", content: "assembly exception\n" },
      { name: "sdk/legal/java.base/ADDITIONAL_LICENSE_INFO", symlink: "ASSEMBLY_EXCEPTION" },
      { name: "sdk/legal/java.rmi/", dir: true },
      { name: "sdk/legal/java.rmi/ADDITIONAL_LICENSE_INFO", symlink: "../java.base/ASSEMBLY_EXCEPTION", deflate: true },
      { name: "sdk/legal/java.rmi/other.txt", content: "x" },
    ]);
    const result = await extractZipTree(zip, dest, { stripPrefix: "sdk/" });
    assert.equal(result.symlinkCount, 2);
    assert.equal(lstatSync(join(dest, "legal", "java.base", "ADDITIONAL_LICENSE_INFO")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(dest, "legal", "java.base", "ADDITIONAL_LICENSE_INFO")), "ASSEMBLY_EXCEPTION");
    assert.equal(readlinkSync(join(dest, "legal", "java.rmi", "ADDITIONAL_LICENSE_INFO")), "../java.base/ASSEMBLY_EXCEPTION");
    assert.equal(text(join(dest, "legal", "java.rmi", "ADDITIONAL_LICENSE_INFO")), "assembly exception\n", "顺着软链读得到真文件");
    assert.equal(text(join(dest, "legal", "java.rmi", "other.txt")), "x");
  });

  await zipTreeTest("zip-tree 安全：绝对路径 / .. / 反斜杠写的 .. / 盘符 / 空字节 → 一律拒绝", async ({ zip, dest }) => {
    const cases = [
      { label: "绝对路径", entry: { name: "/etc/passwd", content: "x" }, re: /绝对路径/ },
      { label: ".. 越权", entry: { name: "sdk/../../evil", content: "x" }, re: /越权路径/ },
      { label: "反斜杠写的 ..", entry: { name: "sdk/..\\..\\evil", content: "x" }, re: /越权路径/ },
      { label: "盘符", entry: { name: "C:\\evil", content: "x" }, re: /绝对路径/ },
      { label: "空字节", entry: { name: "sdk/ev\0il", content: "x" }, re: /空字节/ },
    ];
    for (const item of cases) {
      writeZip(zip, [item.entry]);
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), item.re, `${item.label} 应当被拒绝`);
      assert.equal(existsSync(join(dest, "evil")), false, `${item.label}：目标目录里不该有东西`);
    }
  });

  await zipTreeTest("zip-tree 安全：软链目标逃出根目录 / 绝对路径 / 为空 / 含空字节 / 太长 → 拒绝", async ({ zip, dest }) => {
    const cases = [
      { label: "逃逸软链", linkname: "../../outside", re: /逃出了目标目录/ },
      { label: "绝对软链", linkname: "/etc/hosts", re: /绝对路径/ },
      { label: "空目标", linkname: "", re: /目标为空/ },
      { label: "含空字节", linkname: "a\0b", re: /非法字符/ },
      { label: "目标太长", linkname: "a".repeat(5000), re: /目标太长/ },
    ];
    for (const item of cases) {
      writeZip(zip, [{ name: "sdk/bin/link", symlink: item.linkname }]);
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), item.re, `${item.label} 应当被拒绝`);
      assert.equal(existsSync(join(dest, "bin", "link")), false);
    }
  });

  await zipTreeTest("zip-tree 安全：路径经过压缩包自己建的软链就拒绝（「a -> .」加「a/b -> ..」按字面都在根目录里，实际已经出去）", async ({ zip, dest, sandbox }) => {
    writeZip(zip, [
      { name: "sdk/a", symlink: "." },
      { name: "sdk/a/b", symlink: ".." },
      { name: "sdk/a/b/escaped.txt", content: "should never be written" },
    ]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /经过了它自己建的软链/);
    assert.equal(existsSync(join(sandbox, "escaped.txt")), false, "不该在目标目录外面写出文件");
    assert.equal(existsSync(join(dest, "escaped.txt")), false);
    // 对照：软链建在真目录里、目标在根目录之内，照常解
    const dest2 = join(sandbox, "dest-2");
    writeZip(zip, [
      { name: "sdk/real/", dir: true },
      { name: "sdk/real/link", symlink: "../real" },
      { name: "sdk/real/file.txt", content: "ok" },
    ]);
    await extractZipTree(zip, dest2, { stripPrefix: "sdk/" });
    assert.equal(text(join(dest2, "real", "file.txt")), "ok");
    assert.equal(readlinkSync(join(dest2, "real", "link")), "../real");
  });

  await zipTreeTest("zip-tree 安全：目标目录里原有的软链——挡在祖先上就拒绝；正好压在要写的文件上就先拆掉再写，不顺着它写出去", async ({ zip, dest, sandbox }) => {
    mkdirSync(dest);
    symlinkSync("../canary", join(dest, "bin")); // 祖先上是软链：拒
    writeZip(zip, [{ name: "sdk/bin/canary.txt", content: "pwned" }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /已有的软链/);
    assert.equal(text(join(sandbox, "canary", "canary.txt")), "untouched");

    const dest2 = join(sandbox, "dest-2");
    mkdirSync(dest2);
    symlinkSync("../canary/canary.txt", join(dest2, "leaf")); // 要写的文件位置上是软链：拆掉，写成真文件
    writeZip(zip, [{ name: "sdk/leaf", content: "replaced\n" }]);
    await extractZipTree(zip, dest2, { stripPrefix: "sdk/" });
    assert.equal(lstatSync(join(dest2, "leaf")).isSymbolicLink(), false);
    assert.equal(text(join(dest2, "leaf")), "replaced\n");
    assert.equal(text(join(sandbox, "canary", "canary.txt")), "untouched", "金丝雀不该顺着软链被改写");
  });

  await zipTreeTest("zip-tree 解包：类型冲突——同一条路径既是文件又是目录 → 拒绝", async ({ zip, dest }) => {
    writeZip(zip, [
      { name: "sdk/a", content: "file" },
      { name: "sdk/a/b", content: "x" },
    ]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /该是目录/);
    assert.equal(text(join(dest, "a")), "file");
  });

  await zipTreeTest("zip-tree 安全：设备 / FIFO / 套接字类型的条目 → 拒绝（和 tar 那边拒绝设备节点同一口径）", async ({ zip, dest }) => {
    for (const fileType of [0o020000, 0o060000, 0o010000, 0o140000]) {
      writeZip(zip, [{ name: "sdk/dev/node", content: "", fileType, mode: 0o666 }]);
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /设备节点/, `文件类型 ${fileType.toString(8)}`);
    }
  });

  await zipTreeTest("zip-tree 安全：加密 / 强加密 / 头部被遮住 / 不支持的压缩方式 / 分卷 → 拒绝", async ({ zip, dest }) => {
    const cases = [
      { label: "加密", entry: { name: "sdk/bin/x", content: "x", flags: 0x1 }, re: /加密/ },
      { label: "强加密", entry: { name: "sdk/bin/x", content: "x", flags: 0x40 }, re: /加密/ },
      { label: "头部被遮住", entry: { name: "sdk/bin/x", content: "x", flags: 0x2000 }, re: /加密/ },
      { label: "bzip2", entry: { name: "sdk/bin/x", content: "x", centralMethod: 12, localMethod: 12 }, re: /不支持的压缩方式/ },
      { label: "条目说自己在别的盘上", entry: { name: "sdk/bin/x", content: "x", diskStart: 1 }, re: /分卷/ },
    ];
    for (const item of cases) {
      writeZip(zip, [item.entry]);
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), item.re, `${item.label} 应当被拒绝`);
      assert.equal(existsSync(join(dest, "bin", "x")), false, `${item.label}：不该落盘`);
    }
    writeZip(zip, [{ name: "sdk/bin/x", content: "x" }], { disk: 1 });
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /分卷/);
  });

  await zipTreeTest("zip-tree 安全：文件名不是 UTF-8 → 拒绝（不悄悄写出乱码名字）", async ({ zip, dest }) => {
    writeZip(zip, [{ nameBytes: Buffer.from([0x73, 0x64, 0x6b, 0x2f, 0x62, 0x69, 0x6e, 0x2f, 0x80, 0x81]), content: "x" }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /不是 UTF-8/);
    assert.deepEqual(readdirSync(dest), []);
  });

  await zipTreeTest("zip-tree 解包：不是 Unix 上打的包（没有权限位）→ 全部 0644，不擅自给可执行位", async ({ zip, dest }) => {
    writeZip(zip, [
      { name: "sdk/bin/run.exe", content: "MZ", host: 0, mode: 0 },
      { name: "sdk/lib/a.txt", content: "a", host: 0, mode: 0 },
    ]);
    await extractZipTree(zip, dest, { stripPrefix: "sdk/" });
    assert.equal(mode(join(dest, "bin", "run.exe")), 0o644);
    assert.equal(mode(join(dest, "lib", "a.txt")), 0o644);
  });

  await zipTreeTest("zip-tree 坏包：不是 zip / 被截断 / 中央目录损坏 / 条目数对不上 / 本地文件头坏 → 拒绝，目标目录里不留半截", async ({ zip, dest }) => {
    writeFileSync(zip, "this is not a zip at all");
    await assert.rejects(() => extractZipTree(zip, dest), /不是 zip/);
    writeFileSync(zip, "PK\x05\x06");
    await assert.rejects(() => extractZipTree(zip, dest), /不是 zip/);

    const good = [{ name: "sdk/bin/x", content: "hello", deflate: true, mode: 0o755 }];
    writeZip(zip, good);
    const whole = readFileSync(zip);
    for (const cut of [1, 5, 22, 40]) {
      writeFileSync(zip, whole.subarray(0, whole.length - cut));
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /不是 zip|不完整/, `截掉末尾 ${cut} 字节应当被拒绝`);
    }
    assert.equal(existsSync(join(dest, "bin", "x")), false, "坏包不该留下半个文件");

    // 结尾记录里的目录大小改成比文件还大：不完整
    writeZip(zip, good);
    mutate(zip, (bytes) => bytes.writeUInt32LE(0x7ffffff0, bytes.length - 22 + 12));
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /不完整/);

    // 中央目录开头那个记号改坏
    writeZip(zip, good);
    mutate(zip, (bytes) => bytes.writeUInt32LE(0, bytes.readUInt32LE(bytes.length - 22 + 16)));
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /中央目录损坏/);

    // 结尾记录里说有 3 条、实际只有 1 条
    writeZip(zip, good, { count: 3 });
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /中央目录损坏/);

    // 本地文件头的记号坏了 / 压缩方式和中央目录对不上
    writeZip(zip, good);
    mutate(zip, (bytes) => bytes.writeUInt32LE(0, 0));
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /本地文件头损坏/);
    writeZip(zip, [{ ...good[0], localMethod: 0 }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /本地文件头损坏/);
    assert.equal(existsSync(join(dest, "bin", "x")), false);
  });

  await zipTreeTest("zip-tree 完整性：CRC 对不上 / 解出来的比声明的多或少（zip 炸弹）/ 压缩数据被截短 → 拒绝，坏文件不留", async ({ zip, dest }) => {
    const million = Buffer.alloc(1024 * 1024, 0x41);
    writeZip(zip, [{ name: "sdk/lib/a", content: million, deflate: true, declaredCrc: 0xdeadbeef }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /对不上/);
    assert.equal(existsSync(join(dest, "lib", "a")), false, "校验不过的文件不该留下");

    writeZip(zip, [{ name: "sdk/lib/a", content: million, deflate: true, declaredSize: 1024 }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /对不上/, "谎报大小：实际 1 MB、只声明 1 KB");
    assert.equal(existsSync(join(dest, "lib", "a")), false);
    // 这道闸是边解边数字节（zlib 的 maxOutputLength 对流不生效）：声明得比一段（128 KB）还小，第一段就得停
    for (const declaredSize of [10, 100_000, million.length - 100, million.length + 1, million.length * 2]) {
      writeZip(zip, [{ name: "sdk/lib/a", content: million, deflate: true, declaredSize }]);
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /对不上/, `声明 ${declaredSize} 字节、实际 ${million.length} 字节`);
      assert.equal(existsSync(join(dest, "lib", "a")), false);
    }

    writeZip(zip, [{ name: "sdk/lib/a", content: million, deflate: true, cutPayload: 3 }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /对不上|不完整|解压失败/, "压缩数据被截短");
    assert.equal(existsSync(join(dest, "lib", "a")), false);

    // 第二个文件坏了：第一个已经写好的也一起清掉是调用方的事（staging 整个删），这里只看报错和坏文件本身
    writeZip(zip, [
      { name: "sdk/lib/good", content: "good", deflate: true },
      { name: "sdk/lib/bad", content: "bad", deflate: true, declaredCrc: 1 },
      { name: "sdk/lib/never", content: "never", deflate: true },
    ]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /「sdk\/lib\/bad」/);
    assert.equal(text(join(dest, "lib", "good")), "good");
    assert.equal(existsSync(join(dest, "lib", "bad")), false);
    assert.equal(existsSync(join(dest, "lib", "never")), false, "出错之后的条目不该再写");
  });

  await zipTreeTest("zip-tree 上限：条目太多 / 解压后太大 → 落盘之前就拒绝，目标目录是空的；被 exclude 的不计入总量；默认上限 1 GiB", async ({ zip, dest, sandbox }) => {
    writeZip(zip, [
      { name: "sdk/a", content: "a".repeat(1000) },
      { name: "sdk/b", content: "b".repeat(1000) },
    ]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/", maxEntries: 1 }), /文件太多/);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/", maxTotalBytes: 1500 }), /解压后超过上限/);
    assert.deepEqual(readdirSync(dest), [], "超限的包一个字节都不该写");
    const result = await extractZipTree(zip, dest, { stripPrefix: "sdk/", maxTotalBytes: 1500, exclude: ["b"] });
    assert.equal(result.totalBytes, 1000);
    assert.equal(text(join(dest, "a")), "a".repeat(1000));
    // 默认上限是 1 GiB，不是 tar-gz-tree 的 512 MiB（官方 Dart SDK 的包装好 675,146,306 字节，按 512 MiB 会超）。拿谎报大小的 deflate 条目
    // 探这条线（stored 条目谎报大小是另一回事：声明的大小和压缩后对不上，直接报「中央目录损坏」）——谎报成 600 MB 的过得了落盘前那一道
    // （之后在核对字节数时被拦下），谎报成 1100 MB 的在落盘前就被拦下。
    assert.ok(catalogEntry("dart").installedBytes > 512 * 1024 * 1024 && catalogEntry("dart").installedBytes < 1024 * 1024 * 1024, "dart 装好的大小该在 512 MiB 和 1 GiB 之间");
    const probe = join(sandbox, "dest-2");
    writeZip(zip, [{ name: "sdk/blob", content: "x", deflate: true, declaredSize: 600 * 1024 * 1024 }]);
    await assert.rejects(() => extractZipTree(zip, probe, { stripPrefix: "sdk/" }), /对不上/, "600 MB 没超默认上限：不该报超限，而是后面核对字节数时对不上");
    writeZip(zip, [{ name: "sdk/blob", content: "x", deflate: true, declaredSize: 1100 * 1024 * 1024 }]);
    await assert.rejects(() => extractZipTree(zip, probe, { stripPrefix: "sdk/" }), /解压后超过上限/);
    // stored 条目：声明的大小必须和压缩后的一样。
    writeZip(zip, [{ name: "sdk/blob", content: "x", declaredSize: 600 * 1024 * 1024 }]);
    await assert.rejects(() => extractZipTree(zip, probe, { stripPrefix: "sdk/" }), /中央目录损坏/);
  });

  await zipTreeTest("zip-tree 解包：重复路径——同一个名字出现两次，后者盖前者（和 tar 一样）；先文件后软链、先软链后文件也都按后者算", async ({ zip, dest }) => {
    writeZip(zip, [
      { name: "sdk/x", content: "one" },
      { name: "sdk/x", content: "two" },
      { name: "sdk/y", content: "file" },
      { name: "sdk/y", symlink: "x" },
      { name: "sdk/z", symlink: "x" },
      { name: "sdk/z", content: "file" },
    ]);
    const result = await extractZipTree(zip, dest, { stripPrefix: "sdk/" });
    assert.equal(text(join(dest, "x")), "two");
    assert.equal(lstatSync(join(dest, "y")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(dest, "y")), "x");
    assert.equal(lstatSync(join(dest, "z")).isSymbolicLink(), false);
    assert.equal(text(join(dest, "z")), "file");
    assert.equal(result.fileCount, 4);
    assert.equal(result.symlinkCount, 1);
  });

  await zipTreeTest("zip-tree 解包：结尾记录带注释 / 文件尾后面跟着别的东西 → 照样认得出；注释里嵌着假的结尾记录（长度对不上）→ 认真的那个", async ({ zip, dest, sandbox }) => {
    const entries = [{ name: "sdk/bin/x", content: "hello", deflate: true }];
    writeZip(zip, entries, { comment: Buffer.from("这是个 zip 注释，里面没有记号。".repeat(20)) });
    if (HAS_UNZIP) assert.equal(unzip(["-p", zip, "sdk/bin/x"]).stdout.toString(), "hello", "unzip 也该认得出");
    assert.equal((await extractZipTree(zip, dest, { stripPrefix: "sdk/" })).fileCount, 1);
    assert.equal(text(join(dest, "bin", "x")), "hello");

    writeZip(zip, entries, { trailing: Buffer.from("junk after the end record") });
    if (HAS_UNZIP) assert.equal(unzip(["-p", zip, "sdk/bin/x"]).stdout.toString(), "hello", "unzip 也该认得出");
    const dest2 = join(sandbox, "dest-2");
    assert.equal((await extractZipTree(zip, dest2, { stripPrefix: "sdk/" })).fileCount, 1);
    assert.equal(text(join(dest2, "bin", "x")), "hello");

    // 假的结尾记录：注释长度是 0，后面却还跟着 5 个字节（注释长度和文件尾严丝合缝的才是真的）。unzip 和 Python 在这种包上都读成空的。
    const fake = Buffer.alloc(22, 0);
    fake.writeUInt32LE(0x06054b50, 0);
    writeZip(zip, entries, { comment: Buffer.concat([Buffer.from("这是个 zip 注释。".repeat(20)), fake, Buffer.from([1, 2, 3, 4, 5])]) });
    const dest3 = join(sandbox, "dest-3");
    assert.equal((await extractZipTree(zip, dest3, { stripPrefix: "sdk/" })).fileCount, 1);
    assert.equal(text(join(dest3, "bin", "x")), "hello");
  });

  await zipTreeTest("zip-tree ZIP64：结尾记录和每一条都用 ZIP64（记号值 + 64 位真值），文件很小也走得通；和 unzip / Python 读出来的一致", async ({ zip, dest }) => {
    const blob = randomBytes(300 * 1024);
    const run = "#!/bin/sh\necho z64\n";
    writeZip(
      zip,
      [
        { name: "sdk/bin/run", content: run, deflate: true, mode: 0o755, zip64: true },
        { name: "sdk/lib/", dir: true, zip64: true },
        { name: "sdk/lib/blob.bin", content: blob, zip64: true },
      ],
      { zip64: true },
    );
    assert.ok(readFileSync(zip).includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), "夹具里该有 ZIP64 结尾记录");
    // 对账不是自己验自己：第三方的两种读法，本机有哪种就用哪种。
    if (HAS_UNZIP) {
      assert.match(unzip(["-t", zip]).stdout.toString(), /No errors detected/, "unzip -t 该通过");
      assert.ok(unzip(["-p", zip, "sdk/lib/blob.bin"]).stdout.equals(blob), "unzip 读出来的要一致");
    }
    if (HAS_PYTHON) {
      const py = pythonRead(zip, "sdk/lib/blob.bin");
      assert.equal(py.status, 0, py.stderr.toString());
      assert.ok(py.stdout.equals(blob), "Python zipfile 读出来的要一致");
    }

    const result = await extractZipTree(zip, dest, { stripPrefix: "sdk/" });
    assert.equal(text(join(dest, "bin", "run")), run);
    assert.equal(mode(join(dest, "bin", "run")), 0o755);
    assert.ok(readFileSync(join(dest, "lib", "blob.bin")).equals(blob));
    assert.deepEqual(result, {
      entryCount: 3,
      fileCount: 2,
      dirCount: 2,
      symlinkCount: 0,
      totalBytes: Buffer.byteLength(run) + blob.length,
      excludedCount: 0,
      excludedBytes: 0,
    });
  });

  await zipTreeTest("zip-tree ZIP64：缺定位记录 / ZIP64 结尾记录的记号坏 / 条目用了记号值却没带扩展字段 → 拒绝", async ({ zip, dest }) => {
    writeZip(zip, [{ name: "sdk/a", content: "a", zip64: true }], { zip64: true, noLocator: true });
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /ZIP64/);
    writeZip(zip, [{ name: "sdk/a", content: "a", zip64: true }], { zip64: true });
    const bytes = readFileSync(zip);
    const recordAt = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x06]));
    assert.ok(recordAt > 0);
    bytes.writeUInt32LE(0, recordAt);
    writeFileSync(zip, bytes);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /ZIP64/);
    // 结尾记录没走 ZIP64，条目却写了 0xffffffff：扩展字段里没有 0x0001
    writeZip(zip, [{ name: "sdk/a", content: "a", declaredSize: 0xffffffff }]);
    await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /ZIP64/);
  });

  await zipTreeTest("zip-tree ZIP64：位置真过了 4 GB（稀疏文件）——64 位的大小和偏移都认；被 exclude 的大条目连本地文件头都不读，4 GB 之后的小条目照常解出来，和 unzip / Python 一致", async ({ zip, dest }) => {
    const GIB = 1024 * 1024 * 1024;
    const far = 4 * GIB + 123 * 1024 * 1024; // 空洞：4 GB 多一点
    const blob = randomBytes(64 * 1024);
    const run = "#!/bin/sh\necho far\n";
    const zeros = 8 * 1024 * 1024;
    writeZip(
      zip,
      [
        // junk.bin 的本地文件头故意写成坏的（压缩方式对不上）：解包器只要碰它一下就会报「本地文件头损坏」
        { name: "sdk/junk.bin", sparseBytes: far, localMethod: 9 },
        { name: "sdk/bin/run", content: run, deflate: true, mode: 0o755 },
        { name: "sdk/lib/blob.bin", content: blob, deflate: true },
        { name: "sdk/lib/zeros", content: Buffer.alloc(zeros), deflate: true },
      ],
      { zip64: true },
    );
    const stats = statSync(zip);
    try {
      assert.ok(stats.size > 4 * GIB, `文件该超过 4 GB，实际 ${stats.size}`);
      // 不排除那个大条目：它声明的 4 GB 多按 64 位读出来，落盘之前就被「解压后超过上限」拦下。
      await assert.rejects(() => extractZipTree(zip, dest, { stripPrefix: "sdk/" }), /解压后超过上限/);
      assert.deepEqual(readdirSync(dest), []);
      if (HAS_UNZIP) assert.ok(unzip(["-p", zip, "sdk/lib/blob.bin"]).stdout.equals(blob), "unzip 该能从 4 GB 之后取出条目");
      if (HAS_PYTHON) {
        const py = pythonRead(zip, "sdk/bin/run");
        assert.equal(py.status, 0, py.stderr.toString());
        assert.equal(py.stdout.toString(), run);
      }

      const started = Date.now();
      const result = await extractZipTree(zip, dest, { stripPrefix: "sdk/", exclude: ["junk.bin"] });
      const elapsed = Date.now() - started;
      assert.equal(text(join(dest, "bin", "run")), run);
      assert.equal(mode(join(dest, "bin", "run")), 0o755);
      assert.ok(readFileSync(join(dest, "lib", "blob.bin")).equals(blob));
      assert.equal(statSync(join(dest, "lib", "zeros")).size, zeros);
      assert.equal(result.excludedCount, 1);
      assert.equal(result.excludedBytes, far, "64 位的声明大小");
      assert.equal(result.totalBytes, Buffer.byteLength(run) + blob.length + zeros);
      console.log(`       （包的逻辑大小 ${(stats.size / GIB).toFixed(2)} GiB、磁盘上占 ${Math.round(stats.blocks * 512 / 1024)} KB；解包 ${elapsed} ms）`);
    } finally {
      rmSync(zip, { force: true }); // 4 GB 的文件早点删
    }
  });

  await test("解包：deb-pick 从 .deb 里只取 pick 指定的文件（保留可执行位）、别的不落盘；缺文件、软链顶替、不是 .deb 都拒绝", async () => {
    const deb = join(root, "unit.deb");
    const out = join(root, "out-deb");
    writeFileSync(deb, debCurl);
    await extractDebPick(deb, out, [
      { exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 },
      { exact: "usr/share/doc/curl/copyright", dest: "LICENSES/curl_copyright", mode: 0o644 },
    ]);
    assert.equal(readFileSync(join(out, "bin", "curl"), "utf8"), "#!/bin/sh\necho curl-bundle\n");
    assert.equal(statSync(join(out, "bin", "curl")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(out, "LICENSES", "curl_copyright"), "utf8"), "curl copyright\n");
    assert.equal(existsSync(join(out, "usr")), false, "没选的文件/目录不该落盘");
    // 少一个要取的：拒绝
    await assert.rejects(
      () => extractDebPick(deb, join(root, "out-deb-missing"), [{ exact: "usr/bin/nope", dest: "bin/nope" }]),
      /缺少必需的文件/,
    );
    // 软链顶替：只校验、不创建，最后按「缺少必需的文件」拒
    const symDeb = makeDeb([{ name: "./usr/bin/curl", typeflag: "2", linkname: "curl.real" }]);
    writeFileSync(join(root, "sym.deb"), symDeb);
    await assert.rejects(
      () => extractDebPick(join(root, "sym.deb"), join(root, "out-deb-sym"), [{ exact: "usr/bin/curl", dest: "bin/curl" }]),
      /缺少必需的文件/,
    );
    // 不是 .deb
    writeFileSync(join(root, "not.deb"), "not an archive");
    await assert.rejects(
      () => extractDebPick(join(root, "not.deb"), join(root, "out-deb-bad"), [{ exact: "usr/bin/curl", dest: "bin/curl" }]),
      /不是 \.deb/,
    );
  });

  // ── deb-pick 的 subtree / exclude（engine/cli/tar.mjs 的 extractDebPick；给 R 这类「一个包里上千个文件、只要其中一棵子树」的包用）。
  //    规矩：链接（软链 / 硬链）一律不落盘——没被选中的不再校验、不让整包失败（以前包里任何一条绝对软链都让整包失败），
  //    被 exact 选中的按「缺文件」报；设备节点照旧——包里出现任何一条都让整包失败（和 1.6.9 一样，只有链接目标这一处放松了）；exclude 按「子树里的相对路径」比（* 不跨目录、** 跨）；
  //    单文件 / 总量上限只算落盘的文件。每个用例一个带金丝雀的沙盒（debPickTest）。
  await debPickTest("deb-pick 子树：usr/lib/R 整棵落到工具目录根下、子树外的 Rscript 按 curl 那种老写法 exact 取；exclude 的不落盘、链接不落盘；gz 和 xz 两种包结果一样", async ({ deb, dest }) => {
    const expected = [
      "bin/", "bin/Rscript", "bin/exec/", "bin/exec/R",
      "etc/", "etc/Renviron",
      "library/", "library/base/", "library/base/DESCRIPTION", "library/base/R/", "library/base/R/base.rdx",
      "library/stats/", "library/stats/DESCRIPTION", "library/stats/libs/", "library/stats/libs/stats.so",
      "share/", "share/encodings/", "share/encodings/CP1252", "share/中文/", "share/中文/说明.txt",
    ].sort();
    for (const compression of ["gz", "xz"]) {
      writeFileSync(deb, makeDeb(rCoreEntries(), { data: compression }));
      const out = `${dest}-${compression}`;
      const result = await extractDebPick(deb, out, rCorePicks);
      // extracted 只有 exact 那条（老的返回形状不变）；subtreeFiles 是子树里落盘的文件数；skippedLinks 是整包里跳过的链接数。
      assert.deepEqual(result, { extracted: ["bin/Rscript"], subtreeFiles: 8, skippedLinks: 6 }, compression);
      // 落盘的正好是这些，一个不多一个不少：目录条目和空目录不建（doc/ 整棵被 exclude，就没有 doc 目录）。
      assert.deepEqual(treeOf(out), expected, compression);
      assert.equal(readFileSync(join(out, "bin", "exec", "R"), "utf8"), "R-binary");
      assert.equal(readFileSync(join(out, "etc", "Renviron"), "utf8"), "R_ENVIRON\n");
      assert.equal(readFileSync(join(out, "share", "中文", "说明.txt"), "utf8"), "说明\n");
      // 权限位：可执行位照包里的来；exact 那条用清单里给的 mode。
      for (const file of ["bin/exec/R", "bin/Rscript", "library/stats/libs/stats.so"]) {
        assert.equal(statSync(join(out, file)).mode & 0o111, 0o111, `${file} 该可执行`);
      }
      for (const file of ["etc/Renviron", "library/base/DESCRIPTION", "library/base/R/base.rdx", "share/encodings/CP1252"]) {
        assert.equal(statSync(join(out, file)).mode & 0o111, 0, `${file} 不该带可执行位`);
      }
      // 链接（子树里的相对软链、指向 /etc/R 的绝对软链、硬链）、被 exclude 的、没选的：都不在盘上。
      for (const gone of ["bin/R", "etc/Rprofile.site", "etc/ldpaths", "etc/javaconf", "library/base/R/base.rdb", "doc", "usr", "etc/R"]) {
        assert.equal(existsSync(join(out, gone)), false, `${gone} 不该落盘`);
      }
    }
    assert.deepEqual(treeOf(`${dest}-xz`), treeOf(`${dest}-gz`), "两种压缩解出来要一模一样");
  });

  await debPickTest("deb-pick 子树的目标路径：给了 dest 就换到它下面，不给就是包里的原路径；几棵子树同时取、互不干扰", async ({ deb, dest }) => {
    writeFileSync(deb, makeDeb(rCoreEntries()));
    await extractDebPick(deb, dest, [
      { subtree: "usr/lib/R/library", dest: "R-library" },
      { subtree: "usr/lib/R/etc" },
    ]);
    assert.deepEqual(treeOf(dest), [
      "R-library/", "R-library/base/", "R-library/base/DESCRIPTION", "R-library/base/R/", "R-library/base/R/base.rdx",
      "R-library/stats/", "R-library/stats/DESCRIPTION", "R-library/stats/libs/", "R-library/stats/libs/stats.so",
      "usr/", "usr/lib/", "usr/lib/R/", "usr/lib/R/etc/", "usr/lib/R/etc/Renviron",
    ].sort());
  });

  await debPickTest("deb-pick 子树的 exclude：按子树里的相对路径比——** 跨目录、* 和 ? 不跨目录、「**/」是零层或多层目录、? 只占一个字符；空串和非字符串的模式不当回事", async ({ deb, dest }) => {
    const file = (name) => ({ name: `./usr/lib/R/${name}`, typeflag: "0", mode: 0o644, content: name });
    writeFileSync(deb, makeDeb([
      file("doc/html/index.html"),
      file("doc/html/packages/base.html"),
      file("doc/manual/R-intro.pdf"),
      file("library/base/NEWS.md"),
      file("library/base/R/NEWS.md"),
      file("library/base/INDEX"),
      file("library/stats/INDEX"),
      file("library/a1.txt"),
      file("library/a2.txt"),
      file("library/b10.txt"),
      file("library/c.txt"),
      file("library/sub/a1.txt"),
      file("NEWS"),
      file("keep.bin"),
    ]));
    await extractDebPick(deb, dest, [
      { subtree: "usr/lib/R", dest: "", exclude: ["doc/**", "library/*/NEWS.md", "**/INDEX", "library/??.txt", "", 42] },
    ]);
    // doc/ 整棵不要；library/*/NEWS.md 只管一层下面的（library/base/R/NEWS.md 留着，* 不跨目录）；任何一层的 INDEX 不要；
    // library/??.txt 只管 library/ 紧挨着的那一层里名字正好两个字符的：a1.txt、a2.txt 不要，b10.txt、c.txt、sub/a1.txt 留着；
    // "" 和 42 什么也不排除。
    assert.deepEqual(treeOf(dest), [
      "library/", "library/base/", "library/base/R/", "library/base/R/NEWS.md", "library/b10.txt", "library/c.txt",
      "library/sub/", "library/sub/a1.txt", "NEWS", "keep.bin",
    ].sort());
  });

  await debPickTest("deb-pick：没被选中的链接直接跳过——绝对软链、逃出根目录的软链、目标为空的软链、硬链都不再让整包失败，也不落盘（以前任何一条绝对软链都让整包失败）", async ({ deb, dest }) => {
    const curlFile = { name: "./usr/bin/curl", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho curl-bundle\n" };
    writeFileSync(deb, makeDeb([
      curlFile,
      { name: "./usr/bin/R", typeflag: "2", linkname: "/usr/lib/R/bin/R" },
      { name: "./opt/link", typeflag: "2", linkname: "../../outside" },
      { name: "./usr/bin/empty", typeflag: "2", linkname: "" },
      { name: "./usr/lib/hard", typeflag: "1", linkname: "./usr/bin/curl" },
    ]));
    const picks = [{ exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 }];
    assert.deepEqual(await extractDebPick(deb, dest, picks), { extracted: ["bin/curl"], subtreeFiles: 0, skippedLinks: 4 });
    assert.deepEqual(treeOf(dest), ["bin/", "bin/curl"]);
    // 对照：放松的只是链接目标。条目路径本身的检查对包里每一条都照旧——没被选中的绝对路径、.. 一样让整包失败。
    for (const [label, entry, re] of [
      ["绝对路径", { name: "/etc/passwd", typeflag: "0", content: "x" }, /绝对路径/],
      ["越权路径", { name: "usr/share/../..", typeflag: "0", content: "x" }, /越权路径/],
    ]) {
      writeFileSync(deb, makeDeb([curlFile, entry]));
      await assert.rejects(() => extractDebPick(deb, `${dest}-${label}`, picks), re, label);
    }
  });

  await debPickTest("deb-pick：被 exact 选中的那条在包里是链接——按「缺少必需的文件」报错（报的是 dest），链接本身不落盘", async ({ deb, dest }) => {
    for (const [label, link] of [
      ["绝对软链", { name: "./usr/bin/R", typeflag: "2", linkname: "/usr/lib/R/bin/R" }],
      ["硬链", { name: "./usr/bin/R", typeflag: "1", linkname: "./usr/bin/Rscript" }],
    ]) {
      writeFileSync(deb, makeDeb([
        { name: "./usr/bin/Rscript", typeflag: "0", mode: 0o755, content: "Rscript" },
        link,
      ]));
      const out = `${dest}-${label}`;
      await assert.rejects(
        () =>
          extractDebPick(deb, out, [
            { exact: "usr/bin/Rscript", dest: "bin/Rscript", mode: 0o755 },
            { exact: "usr/bin/R", dest: "bin/R", mode: 0o755 },
          ]),
        /缺少必需的文件：bin\/R$/,
        label,
      );
      assert.equal(existsSync(join(out, "bin", "R")), false, `${label}：链接不该落盘`);
      // 要的文件在包里是链接时，清单写 exact + dest 指到真正的文件上（加载器按文件名找库，不要求它是软链）。
    }
  });

  await debPickTest("deb-pick：子树一个文件都没取到就报错——包里没有这个路径、下面的文件全被 exclude 掉了、下面只有链接和目录；几棵都空就都列出来", async ({ deb, dest }) => {
    // 包里没有这个路径
    writeFileSync(deb, makeDeb(rCoreEntries()));
    await assert.rejects(
      () => extractDebPick(deb, dest, [{ subtree: "usr/lib/R/nope" }]),
      /缺少必需的文件：usr\/lib\/R\/nope$/,
    );
    // 按整段路径比、不是字符串前缀：usr/lib/R/lib 是 usr/lib/R/library/… 的前缀，但那不算取到 usr/lib/R/lib
    await assert.rejects(
      () => extractDebPick(deb, `${dest}-prefix`, [{ subtree: "usr/lib/R/lib" }]),
      /缺少必需的文件：usr\/lib\/R\/lib$/,
    );
    // 有文件，但全被 exclude 掉了（exclude 写得太宽就是这样）：算没取到
    await assert.rejects(
      () => extractDebPick(deb, `${dest}-excluded`, [{ subtree: "usr/lib/R/doc", exclude: ["**"] }]),
      /缺少必需的文件：usr\/lib\/R\/doc$/,
    );
    // 下面只有目录和链接（链接不落盘）
    writeFileSync(deb, makeDeb([
      { name: "./usr/lib/R/bin/", typeflag: "5", mode: 0o755 },
      { name: "./usr/lib/R/bin/R", typeflag: "2", linkname: "exec/R" },
    ]));
    await assert.rejects(
      () => extractDebPick(deb, `${dest}-links`, [{ subtree: "usr/lib/R/bin" }]),
      /缺少必需的文件：usr\/lib\/R\/bin$/,
    );
    // 几棵都空：按清单里的顺序都列出来；exact 那条取到了就不在名单里
    writeFileSync(deb, makeDeb([{ name: "./usr/bin/Rscript", typeflag: "0", mode: 0o755, content: "Rscript" }]));
    await assert.rejects(
      () => extractDebPick(deb, `${dest}-two`, [
        { exact: "usr/bin/Rscript", dest: "bin/Rscript" },
        { subtree: "a" },
        { subtree: "b" },
      ]),
      /缺少必需的文件：a、b$/,
    );
  });

  await debPickTest("deb-pick：设备节点（字符设备 / 块设备 / FIFO）在包里任何位置都让整包失败——落在要取的子树里、被 exact 选中、落在子树外面都一样（和 1.6.9 一致，护栏只紧不松）；报的是那一条", async ({ deb, dest }) => {
    for (const [label, typeflag] of [["字符设备", "3"], ["块设备", "4"], ["FIFO", "6"]]) {
      // 落在要取的子树里
      writeFileSync(deb, makeDeb([...rCoreEntries(), { name: "./usr/lib/R/dev/x", typeflag }]));
      await assert.rejects(
        () => extractDebPick(deb, `${dest}-in-${typeflag}`, rCorePicks),
        /设备节点（.*usr\/lib\/R\/dev\/x），拒绝解包/,
        label,
      );
      // 落在子树外面、根本不取的：照样让整包失败。分支的原型是「不取就不拦」，接进真实仓库时按 1.6.9 的行为收紧了
      // （放松的只有链接目标那一处）；88 个官方 .deb 里一条设备节点都没有，收紧对 R 没有影响。
      writeFileSync(deb, makeDeb([...rCoreEntries(), { name: `./dev/node-${typeflag}`, typeflag }]));
      await assert.rejects(
        () => extractDebPick(deb, `${dest}-out-${typeflag}`, rCorePicks),
        new RegExp(`设备节点（.*dev/node-${typeflag}），拒绝解包`),
        label,
      );
      // 被 exact 选中的
      writeFileSync(deb, makeDeb([{ name: "./dev/null", typeflag }]));
      await assert.rejects(() => extractDebPick(deb, `${dest}-exact-${typeflag}`, [{ exact: "dev/null", dest: "dev/null" }]), /设备节点/, label);
    }
    // 一条设备节点都没有的包照常解；设备节点从来不会落盘。
    writeFileSync(deb, makeDeb(rCoreEntries()));
    assert.deepEqual(await extractDebPick(deb, dest, rCorePicks), { extracted: ["bin/Rscript"], subtreeFiles: 8, skippedLinks: 6 });
    for (const typeflag of ["3", "4", "6"]) {
      for (const suffix of [`in-${typeflag}`, `out-${typeflag}`, `exact-${typeflag}`]) {
        assert.equal(existsSync(join(`${dest}-${suffix}`, "dev")), false, `设备节点不该落盘（${suffix}）`);
      }
    }
    assert.equal(existsSync(join(dest, "dev")), false, "设备节点不该落盘");
  });

  await debPickTest("deb-pick 的上限：单文件超了报那个文件、总量超了报总量（都只算落盘的文件，被 exclude 的和没选的不算）；正好到线放行、多一个字节拒", async ({ deb, dest }) => {
    // 没选中的那个放在最前面：总量要是错把没选中的也算进去，紧接着的第一个落盘文件就会撞线。
    writeFileSync(deb, makeDeb([
      { name: "./b/huge.bin", typeflag: "0", mode: 0o644, content: "z".repeat(1000) },
      { name: "./a/big.bin", typeflag: "0", mode: 0o644, content: "x".repeat(20) },
      { name: "./a/small.txt", typeflag: "0", mode: 0o644, content: "y".repeat(5) },
    ]));
    const picks = [{ subtree: "a", dest: "" }];
    // 单文件：20 字节的文件，上限 20 放行、19 拒；报的是落盘的路径
    await extractDebPick(deb, dest, picks, { maxFileBytes: 20 });
    await assert.rejects(
      () => extractDebPick(deb, `${dest}-file`, picks, { maxFileBytes: 19 }),
      /文件「big\.bin」解压后超过上限/,
    );
    // 总量：20 + 5 = 25，上限 25 放行、24 拒；没选中的 b/huge.bin（1000 字节）不算在内
    await extractDebPick(deb, `${dest}-total-ok`, picks, { maxTotalBytes: 25 });
    await assert.rejects(() => extractDebPick(deb, `${dest}-total`, picks, { maxTotalBytes: 24 }), /解压后超过上限/);
    // 被 exclude 掉的也不算：a 下面只留 5 字节的那个，总量上限 5 照样过（dest 是空串，子树的根 a/ 不带过来）
    await extractDebPick(deb, `${dest}-excluded`, [{ subtree: "a", dest: "", exclude: ["big.bin"] }], { maxTotalBytes: 5 });
    assert.deepEqual(treeOf(`${dest}-excluded`), ["small.txt"]);
  });

  // 4. 安装器全流程（注入测试条目到 CATALOG）
  const tZip = {
    name: "tzip",
    displayName: "测试Zip",
    kind: "glibc",
    version: "1.0.0",
    urls: [`${base}/fail`, `${base}/zip-v1.zip`],
    url: `${base}/zip-v1.zip`,
    sha256: sha(zipPkg),
    bytes: zipPkg.length,
    downloadBytes: zipPkg.length,
    installedBytes: 1024,
    archive: "zip-single",
    entry: "tool-1.0/tool",
    executable: "bin/tzip",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tzip",
  };
  const tPy = {
    name: "tpy",
    displayName: "测试Py",
    kind: "glibc",
    version: "3.13.18",
    urls: [`${base}/py.tar.gz`],
    url: `${base}/py.tar.gz`,
    sha256: sha(pyTarGz),
    bytes: pyTarGz.length,
    downloadBytes: pyTarGz.length,
    installedBytes: 1024,
    archive: "tar-gz-tree",
    entry: "python/",
    stripPrefix: "python/",
    executable: "bin/python3.13",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tpy",
  };
  const tFf = {
    name: "tff",
    displayName: "测试Ff",
    kind: "glibc",
    version: "9.1",
    urls: [`${base}/ff.tar.xz`],
    url: `${base}/ff.tar.xz`,
    sha256: sha(ffTarXz),
    bytes: ffTarXz.length,
    downloadBytes: ffTarXz.length,
    installedBytes: 1024,
    archive: "tar-xz-pick",
    entry: "bin/ffmpeg",
    pick: [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ],
    executable: "bin/ffmpeg",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tff",
  };
  const rustEntry = (name, archive, url) => ({
    name,
    displayName: "测试Rust",
    kind: "glibc",
    version: "1.100.1",
    urls: [url],
    url,
    sha256: sha(archive),
    bytes: archive.length,
    downloadBytes: archive.length,
    installedBytes: 1024,
    archive: "tar-xz-pick",
    pick: [
      { subtree: "rustc", dest: "" },
      { subtree: "rust-std-aarch64-unknown-linux-gnu/lib", dest: "lib" },
      { subtree: "cargo", dest: "" },
    ],
    executable: "bin/cargo-shim",
    programs: { rustc: "bin/rustc-shim", cargo: "bin/cargo-shim" },
    support: "rust-support",
    modes: null,
    defaultMode: null,
    skill: "cli-trust",
  });
  const tRust = rustEntry("trust", rustTarXz, `${base}/rust.tar.xz`);
  const tRustClash = rustEntry("tclash", rustClashTarXz, `${base}/rust-clash.tar.xz`);
  const tCurl = {
    name: "tcurl",
    displayName: "测试Curl",
    kind: "glibc",
    version: "7.74.0",
    archive: "deb-pick",
    packages: [
      {
        file: "pool/updates/main/c/curl/curl_7.74.0-1.3+deb11u16_arm64.deb",
        urls: [`${base}/deb-curl.deb`],
        bytes: debCurl.length,
        sha256: sha(debCurl),
        pick: [
          { exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 },
          { exact: "usr/share/doc/curl/copyright", dest: "LICENSES/curl_copyright", mode: 0o644 },
        ],
      },
      {
        file: "pool/main/l/libcurl/libcurl.deb",
        urls: [`${base}/fail`, `${base}/deb-libcurl.deb`],
        bytes: debLibcurl.length,
        sha256: sha(debLibcurl),
        pick: [
          { exact: "usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", dest: "lib/libcurl.so.4", mode: 0o755 },
          { exact: "usr/share/doc/libcurl4/copyright", dest: "LICENSES/libcurl4_copyright", mode: 0o644 },
        ],
      },
    ],
    sha256: "b".repeat(64),
    bytes: debCurl.length + debLibcurl.length,
    downloadBytes: debCurl.length + debLibcurl.length,
    installedBytes: 1024,
    executable: "bin/curl",
    modes: null,
    defaultMode: null,
    skill: "cli-tcurl",
  };
  // 模拟 R 那种装法的清单条目（deb-pick + subtree / exclude）：一个包取整棵 usr/lib/R（xz 压缩）、一个包取一个推荐包的目录。
  const tRBase = {
    name: "trbase",
    displayName: "测试R",
    kind: "glibc",
    version: "4.5.1",
    archive: "deb-pick",
    packages: [
      {
        file: "pool/main/r/r-base/r-base-core_4.5.1-1_arm64.deb",
        urls: [`${base}/deb-r-core.deb`],
        bytes: rCoreDeb.length,
        sha256: sha(rCoreDeb),
        pick: rCorePicks,
      },
      {
        file: "pool/main/r/r-cran-mass/r-cran-mass_7.3-65-1_all.deb",
        urls: [`${base}/deb-r-mass.deb`],
        bytes: rMassDeb.length,
        sha256: sha(rMassDeb),
        pick: [{ subtree: "usr/lib/R/site-library/MASS", dest: "library/MASS" }],
      },
    ],
    sha256: "c".repeat(64),
    bytes: rCoreDeb.length + rMassDeb.length,
    downloadBytes: rCoreDeb.length + rMassDeb.length,
    installedBytes: 1024,
    executable: "bin/exec/R",
    modes: null,
    defaultMode: null,
    skill: "cli-trbase",
  };
  // 同样的装法，第二个包里却没有要取的那个子树（下到的是 curl 的包）：安装器要整体拒绝，不留半截。
  const tRBaseBad = {
    ...tRBase,
    name: "trbasebad",
    displayName: "测试坏R",
    packages: [
      tRBase.packages[0],
      {
        file: "pool/main/r/r-cran-nnet/r-cran-nnet_7.3-20-1_all.deb",
        urls: [`${base}/deb-curl.deb`],
        bytes: debCurl.length,
        sha256: sha(debCurl),
        pick: [{ subtree: "usr/lib/R/site-library/nnet", dest: "library/nnet" }],
      },
    ],
    skill: "cli-trbasebad",
  };
  // 模拟清单里的 jdk 条目：tar-gz-tree + stripPrefix + support 附件（引擎包里的 jdk-support，locale 数据 + SOURCES.txt）。
  const tJdk = {
    name: "tjdk",
    displayName: "测试Jdk",
    kind: "glibc",
    version: "21.0.13.1",
    urls: [`${base}/jdk.tar.gz`],
    url: `${base}/jdk.tar.gz`,
    sha256: sha(jdkTarGz),
    bytes: jdkTarGz.length,
    downloadBytes: jdkTarGz.length,
    installedBytes: 1024,
    archive: "tar-gz-tree",
    stripPrefix: "jdk-21.0.13.1+2/",
    executable: "bin/java",
    support: "jdk-support",
    programs: { "tjdk-javac": { program: "bin/java", prepend: ["-m", "t/jdk.compiler.Main"], label: "javac" } },
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tjdk",
  };
  // 模拟清单里的 dart 条目（1.6.9）：zip-tree + stripPrefix。官方包是一个 zip、里面是整棵 dart-sdk/ 目录树，没有别的东西。
  const tzt = {
    name: "tzt",
    displayName: "测试Dart",
    kind: "glibc",
    version: "3.13.7",
    urls: [`${base}/fail`, `${base}/dart.zip`],
    url: `${base}/dart.zip`,
    sha256: sha(dartZip),
    bytes: dartZip.length,
    downloadBytes: dartZip.length,
    installedBytes: 1024,
    archive: "zip-tree",
    stripPrefix: "dart-sdk/",
    executable: "bin/dart",
    modes: null,
    defaultMode: null,
    skill: "cli-tzt",
  };
  // 同样是 zip-tree，包却带着 .. 条目（校验值和字节数都对，坏在结构上）：安装器要整体拒绝。
  const tztBad = {
    ...tzt,
    name: "tztbad",
    displayName: "测试坏Dart",
    urls: [`${base}/dart-bad.zip`],
    url: `${base}/dart-bad.zip`,
    sha256: sha(dartBadZip),
    bytes: dartBadZip.length,
    downloadBytes: dartBadZip.length,
    skill: "cli-tztbad",
  };
  CATALOG.push(tZip, tPy, tFf, tRust, tRustClash, tCurl, tJdk, tzt, tztBad, tRBase, tRBaseBad);

  await test("安装：空间预检不足时用中文拒绝", async () => {
    await assert.rejects(
      () =>
        installTool("tzip", {
          appDir,
          cacheDir,
          statfsImpl: () => ({ bavail: 10, bsize: 4096 }), // 40 KB
        }),
      /存储空间不够/,
    );
  });

  await test("安装：jdk 的空间预检按清单算——下载 206031041 + 装好 362366641 + 100 MB 缓冲，差一个字节都不放行", async () => {
    const jdk = catalogEntry("jdk");
    const need = jdk.downloadBytes + jdk.installedBytes + 100 * 1024 * 1024;
    await assert.rejects(
      () =>
        installTool("jdk", {
          appDir,
          cacheDir,
          statfsImpl: () => ({ bavail: Math.ceil(need / 4096) - 1, bsize: 4096 }), // 差一点点
        }),
      /存储空间不够/,
    );
  });

  await test("安装：dart 的空间预检按清单算——下载 236443245 + 装好 675146306 + 100 MB 缓冲，差一个字节都不放行", async () => {
    const dart = catalogEntry("dart");
    const need = dart.downloadBytes + dart.installedBytes + 100 * 1024 * 1024;
    await assert.rejects(
      () =>
        installTool("dart", {
          appDir,
          cacheDir,
          statfsImpl: () => ({ bavail: Math.ceil(need / 4096) - 1, bsize: 4096 }), // 差一点点
        }),
      (error) => {
        assert.match(error.message, /存储空间不够/);
        // 报错里说「至少需要」的就是按清单算出来的那个数（向上取整到 MB），名字是设置页上看到的那个。
        assert.ok(error.message.includes(`安装「Dart（外置）」至少需要 ${Math.ceil(need / (1024 * 1024))} MB`), error.message);
        return true;
      },
    );
    assert.equal(existsSync(toolDir(appDir, "dart")), false, "空间不够时不该动工具目录");
  });

  await test("安装：带附件的工具——附件叠进工具目录（入口就在附件里），包装程序可执行、链接环境在；和官方包撞名就拒绝", async () => {
    const res = await installTool("trust", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = join(appDir, "files", "cli", "trust");
    for (const name of ["bin/cargo-shim", "bin/rustc-shim", "bin/lld-wrapper", "sysroot/lib/Scrt1.o", "sysroot/lib/libc.so"]) {
      assert.ok(existsSync(join(dir, name)), `缺 ${name}`);
    }
    for (const name of ["bin/cargo-shim", "bin/rustc-shim", "bin/lld-wrapper", "bin/rustc", "bin/cargo"]) {
      assert.equal(statSync(join(dir, name)).mode & 0o111, 0o111, `${name} 该可执行`);
    }
    assert.equal(readFileSync(join(dir, "lib", "rustlib", "t", "lib", "std.rlib"), "utf8"), "std");
    // 撞名：官方包里也放了 bin/cargo-shim → 拒绝，工具目录不留半截。
    await assert.rejects(() => installTool("tclash", { appDir, cacheDir }), /撞名/);
    assert.equal(existsSync(join(appDir, "files", "cli", "tclash")), false, "失败的安装不该留下工具目录");
    assert.deepEqual(
      readdirSync(join(appDir, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "失败的安装不该留下 staging",
    );
  });

  await test("安装：三种格式各自成功，装完不留下载包和 staging，且幂等", async () => {
    for (const name of ["tzip", "tpy", "tff"]) {
      const res = await installTool(name, { appDir, cacheDir });
      assert.equal(res.ok, true);
      const again = await installTool(name, { appDir, cacheDir });
      assert.equal(again.already, true);
    }
    const leftovers = readdirSync(join(appDir, "files", "cli")).filter(
      (n) => n.startsWith(".staging-") || n.startsWith(".old-"),
    );
    assert.deepEqual(leftovers, [], "装完不应留下 staging 或 old");
    const cached = existsSync(join(cacheDir, "cli")) ? readdirSync(join(cacheDir, "cli")) : [];
    assert.deepEqual(cached, [], "装完不应留下下载包");
  });

  await test("安装：jdk（tar-gz-tree + stripPrefix + support 附件）——附件叠进工具目录、注册表记录对、卸载干净", async () => {
    const res = await installTool("tjdk", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(appDir, "tjdk");
    assert.equal(readFileSync(join(dir, "bin", "java"), "utf8"), "#!/bin/sh\necho jdk21\n");
    assert.equal(statSync(join(dir, "bin", "java")).mode & 0o111, 0o111);
    assert.ok(readFileSync(join(dir, "release"), "utf8").includes("21.0.13.1"));
    // support 附件（jdk-support：locale 数据 + SOURCES.txt）叠进工具目录；locale 全是普通文件（copySupport 严禁软链）。
    assert.ok(existsSync(join(dir, "SOURCES.txt")), "SOURCES.txt 该在");
    const locale = join(dir, "locale", "C.UTF-8");
    let count = 0;
    const walk = (d) => {
      for (const item of readdirSync(d, { withFileTypes: true })) {
        if (item.isDirectory()) walk(join(d, item.name));
        else {
          count += 1;
          assert.equal(item.isSymbolicLink(), false, "附件里不该有软链");
        }
      }
    };
    walk(locale);
    assert.equal(count, 12, "locale 数据应是 12 个文件");
    assert.ok(statSync(join(locale, "LC_CTYPE")).size > 100000, "LC_CTYPE 的字节该和原件一致");
    assert.ok(existsSync(join(locale, "LC_MESSAGES", "SYS_LC_MESSAGES")));
    // 注册表：版本、入口、默认档位、随行技能都按清单记。
    const record = readRegistry(appDir).tjdk;
    assert.equal(record.version, "21.0.13.1");
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "bin/java");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, "necessary");
    assert.equal(record.skill, "cli-tjdk");
    assert.ok(/^[0-9a-f]{64}$/.test(record.sha256));
    // 幂等；卸载干净（程序目录、家目录、注册表一起没了）。
    const again = await installTool("tjdk", { appDir, cacheDir });
    assert.equal(again.already, true);
    removeTool("tjdk", { appDir });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(appDir, "tjdk")), false);
    assert.equal(readRegistry(appDir).tjdk, undefined);
  });

  await test("安装：zip-tree（模拟官方 Dart SDK 的包；主源 502 换镜像）——整棵树落到工具目录、入口可执行、注册表记录对、不留下载包和 staging、幂等、卸载干净", async () => {
    const res = await installTool("tzt", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.sourceUrl, `${base}/dart.zip`, "主源 502，是从镜像下下来的");
    const dir = toolDir(appDir, "tzt");
    assert.equal(readFileSync(join(dir, "bin", "dart"), "utf8"), dartRun);
    assert.equal(statSync(join(dir, "bin", "dart")).mode & 0o111, 0o111, "入口要带可执行位");
    assert.equal(readFileSync(join(dir, "bin", "snapshots", "dartdev.dart.snapshot"), "utf8"), "snapshot");
    assert.equal(readFileSync(join(dir, "lib", "_internal", "中文.dart"), "utf8"), "// 中文\n");
    assert.equal(readFileSync(join(dir, "version"), "utf8"), "3.13.7\n");
    // 权限位照包里的来（普通文件不带可执行位）；顶层 dart-sdk/ 被 stripPrefix 去掉，整棵树直接落在工具目录根上。
    assert.equal(statSync(join(dir, "bin", "dart.sym")).mode & 0o111, 0);
    assert.equal(existsSync(join(dir, "dart-sdk")), false, "顶层目录该被去掉");
    assert.deepEqual(readdirSync(dir).sort(), ["bin", "lib", "version"]);
    // 注册表：版本、入口、没有档位、随行技能都按清单记。
    const record = readRegistry(appDir).tzt;
    assert.equal(record.version, "3.13.7");
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "bin/dart");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-tzt");
    assert.ok(/^[0-9a-f]{64}$/.test(record.sha256));
    assert.ok(existsSync(homeDir(appDir, "tzt")), "家目录该建");
    // 幂等；不留下载包和 staging。
    const again = await installTool("tzt", { appDir, cacheDir });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(cacheDir, "cli")), [], "装完不该留下载包");
    assert.deepEqual(readdirSync(join(appDir, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")), [], "装完不该留 staging 或 old");
    // 卸载干净（程序目录、家目录、注册表一起没了）。
    removeTool("tzt", { appDir });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(appDir, "tzt")), false);
    assert.equal(readRegistry(appDir).tzt, undefined);
  });

  await test("安装：zip-tree 的包结构坏了（条目带 ..；校验值和字节数都对得上）——整体失败，不留工具目录、staging、下载包，也没写到外面", async () => {
    const badApp = join(root, "app-bad-tree");
    const badCache = join(root, "cache-bad-tree");
    mkdirSync(join(badApp, "files", "cli"), { recursive: true });
    await assert.rejects(() => installTool("tztbad", { appDir: badApp, cacheDir: badCache }), /越权路径/);
    assert.equal(existsSync(join(badApp, "files", "cli", "tztbad")), false, "失败的安装不该留下工具目录");
    // 那条 .. 条目落盘的话会在 files/cli/evil（staging 在 files/cli 下面）：哪儿都不该有。
    for (const escaped of ["evil", "files/evil", "files/cli/evil"]) {
      assert.equal(existsSync(join(badApp, escaped)), false, `不该写出 ${escaped}`);
    }
    assert.deepEqual(
      readdirSync(join(badApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "失败的安装不该留下 staging",
    );
    assert.deepEqual(readdirSync(join(badCache, "cli")), [], "失败也不该留下载包");
    assert.deepEqual(readRegistry(badApp), {}, "失败的安装不该写注册表");
  });

  await test("安装：deb-pick 多包（curl 那种）——逐包多源下载校验、只取 pick 的文件、装完不留下载包；有一个包校验不对就整体失败、不留半截", async () => {
    const res = await installTool("tcurl", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = join(toolDir(appDir, "tcurl"));
    assert.equal(readFileSync(join(dir, "bin", "curl"), "utf8"), "#!/bin/sh\necho curl-bundle\n");
    assert.equal(statSync(join(dir, "bin", "curl")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(dir, "lib", "libcurl.so.4"), "utf8"), "libcurl-real");
    assert.equal(statSync(join(dir, "lib", "libcurl.so.4")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(dir, "LICENSES", "libcurl4_copyright"), "utf8"), "libcurl copyright\n");
    assert.equal(existsSync(join(dir, "usr")), false, "没选的文件/目录不该落盘");
    assert.equal(readRegistry(appDir).tcurl.version, "7.74.0");
    const again = await installTool("tcurl", { appDir, cacheDir });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(cacheDir, "cli")), [], "装完不该留下载包");
    // 第二个包的 sha256 写错（只留一个来源，别让它换到能下成功的那个）：整个安装失败，不留工具目录、不留 staging、不留下载包
    const goodSha = tCurl.packages[1].sha256;
    const goodUrls = tCurl.packages[1].urls;
    tCurl.packages[1].sha256 = "0".repeat(64);
    tCurl.packages[1].urls = [`${base}/deb-libcurl.deb`];
    const badApp = join(root, "app-bad-deb");
    const badCache = join(root, "cache-bad-deb");
    try {
      await assert.rejects(() => installTool("tcurl", { appDir: badApp, cacheDir: badCache }), /校验值/);
      assert.equal(existsSync(join(badApp, "files", "cli", "tcurl")), false);
      assert.deepEqual(
        readdirSync(join(badApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
        [],
      );
      assert.deepEqual(readdirSync(join(badCache, "cli")), [], "失败也不该留下载包");
    } finally {
      tCurl.packages[1].sha256 = goodSha;
      tCurl.packages[1].urls = goodUrls;
    }
  });

  await test("安装：deb-pick 的 subtree / exclude（模拟 R 那种装法：一个包取整棵 usr/lib/R、一个包取一个推荐包的目录）——落盘位置对、入口可执行、注册表记录对、不留下载包和 staging、幂等、卸载干净；有一个包子树取不到就整体失败、不留半截", async () => {
    const treeApp = join(root, "app-deb-tree");
    const treeCache = join(root, "cache-deb-tree");
    mkdirSync(join(treeApp, "files", "cli"), { recursive: true });
    const res = await installTool("trbase", { appDir: treeApp, cacheDir: treeCache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(treeApp, "trbase");
    // 两个包取出来的叠在同一个工具目录里：核心包的 usr/lib/R 在根下（doc/ 被 exclude），推荐包的目录落在 library/MASS。
    assert.deepEqual(treeOf(dir), [
      "bin/", "bin/Rscript", "bin/exec/", "bin/exec/R",
      "etc/", "etc/Renviron",
      "library/", "library/base/", "library/base/DESCRIPTION", "library/base/R/", "library/base/R/base.rdx",
      "library/stats/", "library/stats/DESCRIPTION", "library/stats/libs/", "library/stats/libs/stats.so",
      "library/MASS/", "library/MASS/DESCRIPTION", "library/MASS/NEWS", "library/MASS/R/", "library/MASS/R/MASS.rdb",
      "share/", "share/encodings/", "share/encodings/CP1252", "share/中文/", "share/中文/说明.txt",
    ].sort());
    assert.equal(readFileSync(join(dir, "bin", "exec", "R"), "utf8"), "R-binary");
    assert.equal(statSync(join(dir, "bin", "exec", "R")).mode & 0o111, 0o111, "入口要带可执行位");
    assert.equal(readFileSync(join(dir, "library", "MASS", "R", "MASS.rdb"), "utf8"), "rdb");
    // 注册表：版本、入口、没有档位、随行技能都按清单记。
    const record = readRegistry(treeApp).trbase;
    assert.equal(record.version, "4.5.1");
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "bin/exec/R");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-trbase");
    assert.ok(/^[0-9a-f]{64}$/.test(record.sha256));
    // 幂等；不留下载包和 staging。
    const again = await installTool("trbase", { appDir: treeApp, cacheDir: treeCache });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(treeCache, "cli")), [], "装完不该留下载包");
    assert.deepEqual(
      readdirSync(join(treeApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "装完不该留 staging 或 old",
    );
    // 卸载干净（程序目录、家目录、注册表一起没了）。
    removeTool("trbase", { appDir: treeApp });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(treeApp, "trbase")), false);
    assert.equal(readRegistry(treeApp).trbase, undefined);

    // 第二个包里没有要取的子树：整体失败，不留工具目录、staging、下载包，也不写注册表。
    const badApp = join(root, "app-deb-tree-bad");
    const badCache = join(root, "cache-deb-tree-bad");
    mkdirSync(join(badApp, "files", "cli"), { recursive: true });
    await assert.rejects(
      () => installTool("trbasebad", { appDir: badApp, cacheDir: badCache }),
      /缺少必需的文件：usr\/lib\/R\/site-library\/nnet/,
    );
    assert.equal(existsSync(toolDir(badApp, "trbasebad")), false, "失败的安装不该留下工具目录");
    assert.deepEqual(
      readdirSync(join(badApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "失败的安装不该留下 staging",
    );
    assert.deepEqual(readdirSync(join(badCache, "cli")), [], "失败也不该留下载包");
    assert.deepEqual(readRegistry(badApp), {}, "失败的安装不该写注册表");
  });

  await test("安装：升级保留家目录和用户的 enabled / mode；清单变旧不降级；升级失败回滚旧版本完好", async () => {
    // 模拟用户关闭了开关、切换了档位、并在家目录写入凭据
    const reg = readRegistry(appDir);
    reg.tzip.enabled = false;
    reg.tzip.mode = "heavy";
    writeRegistry(appDir, reg);
    writeFileSync(join(homeDir(appDir, "tzip"), "token.txt"), "secret-token");

    // 1. 升级到 2.0.0（先测失败回滚：给错误 sha256）
    tZip.version = "2.0.0";
    tZip.urls = [`${base}/zip-v2.zip`];
    tZip.bytes = zipPkgV2.length;
    tZip.sha256 = "0".repeat(64);
    await assert.rejects(() => installTool("tzip", { appDir, cacheDir }), /校验值/);
    // 旧版本 1.0.0 完好
    assert.equal(readRegistry(appDir).tzip.version, "1.0.0");
    assert.equal(readFileSync(join(toolDir(appDir, "tzip"), "bin", "tzip"), "utf8"), zipBin.toString());

    // 2. 正常升级到 2.0.0
    tZip.sha256 = sha(zipPkgV2);
    tZip.entry = "tool-2.0/tool";
    const up = await installTool("tzip", { appDir, cacheDir });
    assert.equal(up.updated, true);
    assert.equal(up.from, "1.0.0");
    assert.equal(up.to, "2.0.0");
    assert.equal(readFileSync(join(homeDir(appDir, "tzip"), "token.txt"), "utf8"), "secret-token");
    assert.equal(readRegistry(appDir).tzip.enabled, false, "升级应保留用户的 enabled");
    assert.equal(readRegistry(appDir).tzip.mode, "heavy", "升级应保留用户的 mode");

    // 3. 清单版本变旧不降级
    tZip.version = "1.0.0";
    const older = await installTool("tzip", { appDir, cacheDir });
    assert.equal(older.catalogOlder, true);
    assert.equal(readRegistry(appDir).tzip.version, "2.0.0");
  });

  await test("中断自愈：cleanStale 清掉 .staging-* / .old-* / 残留下载包，但不碰非我们放的文件", () => {
    const cliRoot = join(appDir, "files", "cli");
    const cliCache = join(cacheDir, "cli");
    mkdirSync(join(cliRoot, ".staging-tzip-123"), { recursive: true });
    mkdirSync(join(cliRoot, ".old-tzip"), { recursive: true });
    mkdirSync(cliCache, { recursive: true });
    writeFileSync(join(cliCache, "tzip-1.0.0.zip.part"), "half");
    writeFileSync(join(cliCache, "curl-7.74.0-3.deb.part"), "half");
    writeFileSync(join(cliCache, "sqlline-1.12.0-0.files.part"), "half");
    writeFileSync(join(cliCache, "user-note.txt"), "keep-me");
    mkdirSync(join(appDir, "cache", "tmp", "zc-deb-stale"), { recursive: true });
    writeFileSync(join(appDir, "cache", "tmp", "zc-deb-stale", "data.tar"), "x");

    cleanStale(appDir, cacheDir);
    assert.equal(existsSync(join(appDir, "cache", "tmp", "zc-deb-stale")), false, "残留的 zc-deb-* 临时目录该清掉");
    assert.equal(existsSync(join(appDir, "cache", "tmp")), true, "cache/tmp 目录本身不该删");
    assert.equal(existsSync(join(cliRoot, ".staging-tzip-123")), false);
    assert.equal(existsSync(join(cliRoot, ".old-tzip")), false);
    assert.equal(existsSync(join(cliCache, "tzip-1.0.0.zip.part")), false);
    assert.equal(existsSync(join(cliCache, "curl-7.74.0-3.deb.part")), false);
    assert.equal(existsSync(join(cliCache, "sqlline-1.12.0-0.files.part")), false);
    assert.equal(existsSync(join(cliCache, "user-note.txt")), true, "不是我们放的文件不该被删");
  });

  await test("install-job：单例异步安装，并发第二个立刻收到人话拒绝", async () => {
    const tSlow = {
      ...tZip,
      name: "tslow",
      version: "1.0.0",
      urls: [`${base}/slow-zip-v1.zip`],
      url: `${base}/slow-zip-v1.zip`,
      sha256: sha(zipPkg),
      bytes: zipPkg.length,
      entry: "tool-1.0/tool",
      executable: "bin/tslow",
    };
    CATALOG.push(tSlow);

    clearFinishedJob();
    assert.equal(getInstallJob(), null);
    const first = startInstallJob("tslow", { appDir, cacheDir });
    assert.equal(first.ok, true);
    const second = startInstallJob("tpy", { appDir, cacheDir });
    assert.equal(second.ok, false);
    // 提示里用展示名（和设置页里看到的一样），不是清单里的内部名。
    assert.equal(second.error, `正在装「${tSlow.displayName}」，等它装完再试。同一时刻只能装一个。`);

    const doneJob = await waitForInstallJob();
    assert.equal(doneJob.phase, "done");
    assert.equal(doneJob.error, null);
    removeTool("tslow", { appDir });
  });

  await test("卸载：只删自己的程序目录、家目录、.disabled 和注册表条目，其它工具不受影响", () => {
    setDisabled(appDir, "tzip", true);
    removeTool("tzip", { appDir });
    assert.equal(existsSync(toolDir(appDir, "tzip")), false);
    assert.equal(existsSync(homeDir(appDir, "tzip")), false);
    assert.equal(isDisabled(appDir, "tzip"), false);
    assert.equal(readRegistry(appDir).tzip, undefined);
    // 其它工具完好
    assert.ok(readRegistry(appDir).tpy);
    assert.ok(existsSync(toolDir(appDir, "tpy")));
    assert.ok(readRegistry(appDir).tff);
  });

  await test("解包：路径经过压缩包自己建的软链就拒绝（「a -> .」加「a/b -> ..」按字面都在根目录里，实际已经出去）", async () => {
    const dest = join(root, "chain-dest");
    const evil = join(root, "chain.tar.gz");
    writeFileSync(evil, gzipSync(makeTar([
      { name: "a", typeflag: "2", linkname: "." },
      { name: "a/b", typeflag: "2", linkname: ".." },
      { name: "a/b/escaped.txt", typeflag: "0", mode: 0o644, content: "should never be written" },
    ])));
    await assert.rejects(() => extractTarGzTree(evil, dest), /经过了它自己建的软链/);
    assert.equal(existsSync(join(root, "escaped.txt")), false, "不该在目标目录外面写出文件");
    assert.equal(existsSync(join(dest, "a", "b", "escaped.txt")), false);
    // 对照：软链建在真目录里、目标在根目录之内，照常解。
    const fine = join(root, "chain-ok");
    const good = join(root, "chain-ok.tar.gz");
    writeFileSync(good, gzipSync(makeTar([
      { name: "real/", typeflag: "5", mode: 0o755 },
      { name: "real/link", typeflag: "2", linkname: "../real" },
      { name: "real/file.txt", typeflag: "0", mode: 0o644, content: "ok" },
    ])));
    await extractTarGzTree(good, fine);
    assert.equal(readFileSync(join(fine, "real", "file.txt"), "utf8"), "ok");
    assert.equal(readlinkSync(join(fine, "real", "link")), "../real");
  });

  await test("中断自愈：换版本换到一半留下 .old- 时，注册表还是旧版本就把原来的版本放回去；已经是新版本就只删 .old-", () => {
    const name = "tpy";
    const dir = toolDir(appDir, name);
    const oldDir = join(appDir, "files", "cli", `.old-${name}`);
    const saved = readRegistry(appDir)[name];
    const entry = catalogEntry(name);
    const executable = saved.executable;
    try {
      // ① 新的目录已经放到位、旧的改名叫 .old-，但注册表还没写进程就被杀了：换回旧的。
      rmSync(oldDir, { recursive: true, force: true });
      renameSync(dir, oldDir);
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, executable), "new-unverified");
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: { ...saved, version: "0.9.0", sha256: "0".repeat(64) } });
      cleanStale(appDir, cacheDir, () => {});
      assert.equal(existsSync(oldDir), false);
      assert.equal(existsSync(join(dir, executable)), true, "原来的版本该换回来");
      assert.equal(readFileSync(join(dir, executable), "utf8").includes("new-unverified"), false);

      // ② 注册表已经是新版本（新的目录到位、注册表也写进去了）：只删 .old-，新的留着。
      rmSync(oldDir, { recursive: true, force: true });
      renameSync(dir, oldDir);
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, executable), "new-verified");
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: { ...saved, sha256: entry.sha256 } });
      cleanStale(appDir, cacheDir, () => {});
      assert.equal(existsSync(oldDir), false);
      assert.equal(readFileSync(join(dir, executable), "utf8"), "new-verified");
    } finally {
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: saved });
    }
  });

  // 附件没有 bin/ 目录（外置 R 的入口在 usr/lib/R/bin/ 下）+ 附件带模板（*.tmpl 里的 {tool} / {home} 装的时候展开）：
  // 用引擎包里真实的 r-support（locale 数据 + R 的 etc 配置 + fonts.conf 模板 + SOURCES.txt）走一遍安装全流程。
  const tRTree = {
    name: "trtree",
    displayName: "测试R附件",
    kind: "glibc",
    version: "4.5.1",
    archive: "deb-pick",
    packages: [
      {
        file: "pool/main/r/r-base/r-base-core_4.5.1-1_arm64.deb",
        urls: [`${base}/deb-r-core.deb`],
        bytes: rCoreDeb.length,
        sha256: sha(rCoreDeb),
        // 只取入口那一个文件（整棵子树的取法在上面「deb-pick 的 subtree / exclude」那段验过）；这里看的是附件那一半。
        pick: [{ exact: "usr/lib/R/bin/exec/R", dest: "usr/lib/R/bin/exec/R", mode: 0o755 }],
      },
    ],
    sha256: "e".repeat(64),
    bytes: rCoreDeb.length,
    downloadBytes: rCoreDeb.length,
    installedBytes: 1024,
    executable: "usr/lib/R/bin/exec/R",
    modes: null,
    defaultMode: null,
    skill: "cli-trtree",
    support: "r-support",
  };
  CATALOG.push(tRTree);

  await test("安装：附件没有 bin/ 目录、带模板（真实的 r-support）——不因为缺 bin/ 报错；*.tmpl 展开成正式文件（{tool} / {home} 换成解析后的真实路径），模板本身不落盘", async () => {
    const supportApp = join(root, "app-r-support");
    const supportCache = join(root, "cache-r-support");
    mkdirSync(join(supportApp, "files", "cli"), { recursive: true });
    const res = await installTool("trtree", { appDir: supportApp, cacheDir: supportCache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(supportApp, "trtree");
    const realDir = join(realpathSync(join(supportApp, "files", "cli")), "trtree");
    const realHome = join(realpathSync(supportApp), "files", "cli-home", "trtree");
    // 入口是包里取的，可执行位照清单；没有凭空造出 bin/。
    const entryFile = join(dir, "usr", "lib", "R", "bin", "exec", "R");
    assert.equal(readFileSync(entryFile, "utf8"), "R-binary");
    assert.equal(statSync(entryFile).mode & 0o111, 0o111);
    assert.equal(existsSync(join(dir, "bin")), false, "没有 bin/ 的工具不该凭空造一个 bin/");
    // 模板展开成 etc/fonts/fonts.conf：路径是解析后的真实路径，占位符一个不留，模板本身不在盘上。
    const conf = readFileSync(join(dir, "etc", "fonts", "fonts.conf"), "utf8");
    assert.ok(conf.includes(`<dir>${realDir}/usr/share/fonts</dir>`), conf);
    assert.ok(conf.includes(`<cachedir>${realHome}/.cache/fontconfig</cachedir>`), conf);
    assert.equal(/\{(tool|home)\}/.test(conf), false, "模板占位符没换干净");
    assert.equal(existsSync(join(dir, "etc", "fonts", "fonts.conf.tmpl")), false, "模板本身不该落盘");
    // 普通附件原样拷：locale 12 个文件、R 的 etc 配置、SOURCES.txt。全是普通文件（copySupport 严禁软链）。
    let count = 0;
    const walk = (d) => {
      for (const item of readdirSync(d, { withFileTypes: true })) {
        if (item.isDirectory()) walk(join(d, item.name));
        else {
          count += 1;
          assert.equal(item.isSymbolicLink(), false, "附件里不该有软链");
          assert.equal(statSync(join(d, item.name)).mode & 0o111, 0, "附件里不该有可执行文件");
        }
      }
    };
    walk(join(dir, "locale"));
    assert.equal(count, 12, "locale 数据应是 12 个文件");
    assert.ok(readFileSync(join(dir, "usr", "lib", "R", "etc", "Renviron"), "utf8").includes("TAR=internal"));
    for (const name of ["Renviron.site", "Rprofile.site", "repositories", "Makeconf"]) {
      assert.ok(existsSync(join(dir, "usr", "lib", "R", "etc", name)), `缺 ${name}`);
    }
    assert.ok(existsSync(join(dir, "SOURCES.txt")), "SOURCES.txt 该在");
    // 注册表记录对；幂等；卸载干净。
    assert.equal(readRegistry(supportApp).trtree.executable, "usr/lib/R/bin/exec/R");
    const again = await installTool("trtree", { appDir: supportApp, cacheDir: supportCache });
    assert.equal(again.already, true);
    removeTool("trtree", { appDir: supportApp });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(supportApp, "trtree")), false);
    assert.equal(readRegistry(supportApp).trtree, undefined);
  });

  // 外置 PHP 的真实安装用例：用本机缓存 ~/.zcode-android/deps-cache/php-*/ 里的三个真实 .deb（不联网）：
  // 从清单里按 pick 规则挑（入口 bin/php、扩展 calendar.so、依赖库 libedit.so.2），不写死包名 / 版本 / 扩展目录。
  // pick 规则 / 字节数 / sha256 照真实清单；源改成本机 HTTP 服务器；附件用引擎包里真实的 php-support。
  // 内存预留 / 看门狗已定稿（256 MB / 1 GB）：这个测试条目只用来测安装，memoryMb 填 1。
  const phpCatalog = catalogEntry("php");
  const phpCachedPackage = (predicate, label) => {
    const pkg = phpCatalog.packages.find((item) => item.pick.some(predicate));
    assert.ok(pkg, `真实清单里找不到${label}的包`);
    const name = basename(pkg.file);
    assert.ok(findPhpDeb(name), `本机缓存里缺 ${name}（在 ${phpDebCacheDirs().join("、")} 找不到）`);
    return { ...pkg, urls: [`${base}/php-cache/${name}`] };
  };
  const phpCliPkg = phpCachedPackage((rule) => rule.dest === "bin/php", "入口（bin/php）");
  const phpCommonPkg = phpCachedPackage(
    (rule) => rule.dest && rule.dest.endsWith("/calendar.so"),
    "扩展（calendar.so）",
  );
  const phpLibPkg = phpCachedPackage((rule) => rule.dest === "lib/libedit.so.2", "依赖库（libedit.so.2）");
  const phpPackages = [phpCliPkg, phpCommonPkg, phpLibPkg];
  const extDir = dirname(phpCommonPkg.pick.find((rule) => rule.dest && rule.dest.endsWith("/calendar.so")).dest);
  const tPhp = {
    name: "tphp",
    displayName: "测试PHP",
    kind: "glibc",
    version: phpCatalog.version,
    description: "测试",
    archive: "deb-pick",
    packages: phpPackages,
    sha256: "f".repeat(64),
    bytes: phpPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    downloadBytes: phpPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    installedBytes: 20 * 1024 * 1024,
    executable: phpCatalog.executable,
    support: phpCatalog.support,
    hasAuth: false,
    skill: "cli-tphp",
    modes: null,
    defaultMode: null,
    memoryMb: 1,
    builds: false,
    ...(phpCatalog.glibc ? { glibc: phpCatalog.glibc } : {}),
    env: { ...phpCatalog.env },
  };
  CATALOG.push(tPhp);

  await test("安装：PHP（外置）用真实 .deb（入口 / 扩展 / 依赖库，本机缓存，不联网）——按 pick 取文件、入口 bin/php 落地、库平铺到 lib/、附件叠进去、zz-zcode.ini.tmpl 展开、清单变旧不降级、卸载隔离", async () => {
    const phpApp = join(root, "app-php");
    const phpCache = join(root, "cache-php");
    mkdirSync(join(phpApp, "files", "cli"), { recursive: true });
    // 隔壁放一个别的工具（卸载隔离用）。
    mkdirSync(join(phpApp, "files", "cli", "other-tool", "bin"), { recursive: true });
    writeFileSync(join(phpApp, "files", "cli", "other-tool", "bin", "keep"), "keep");
    const res = await installTool("tphp", { appDir: phpApp, cacheDir: phpCache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(phpApp, "tphp");
    const realDir = join(realpathSync(join(phpApp, "files", "cli")), "tphp");
    const realHome = join(realpathSync(phpApp), "files", "cli-home", "tphp");
    // 入口：入口包里的程序落到 bin/php，带可执行位（真实二进制，不是脚本）。
    const entry = join(dir, phpCatalog.executable);
    assert.ok(existsSync(entry), `缺 ${phpCatalog.executable}`);
    assert.ok(statSync(entry).size > 1_000_000, "bin/php 应该是一份真的 PHP 二进制");
    assert.equal(statSync(entry).mode & 0o111, 0o111, "bin/php 该可执行");
    // 扩展：扩展包里 pick 到的 .so 落到清单写的扩展目录（extDir 从清单读，不写死 20220829）；ffi.so / shmop.so 没在 pick 里，不落盘。
    const extPicks = phpCommonPkg.pick.filter((rule) => rule.dest.startsWith(`${extDir}/`) && rule.dest.endsWith(".so"));
    assert.ok(extPicks.length > 0, "扩展包里应当有要取的 .so");
    for (const rule of extPicks) {
      assert.ok(existsSync(join(dir, rule.dest)), `缺扩展 ${rule.dest}`);
      assert.equal(statSync(join(dir, rule.dest)).mode & 0o111, 0o111, `${rule.dest} 该可执行`);
    }
    assert.equal(existsSync(join(dir, extDir, "ffi.so")), false, "ffi.so 不该被取出来");
    assert.equal(existsSync(join(dir, extDir, "shmop.so")), false, "shmop.so 不该被取出来");
    // 依赖库平铺到 lib/（改名为 soname）；没选的文件不落盘。工具目录下的 usr/ 里只许有时区数据（清单按固定路径读的
    // /usr/share/zoneinfo，垫片重定向用）；包里别的 usr/**（程序、文档、头文件）都不该有。
    const libRule = phpLibPkg.pick.find((rule) => rule.dest.startsWith("lib/"));
    assert.ok(libRule, "依赖库包应当有 lib/ 下的 pick");
    assert.ok(existsSync(join(dir, libRule.dest)), `缺 ${libRule.dest}`);
    assert.equal(statSync(join(dir, libRule.dest)).mode & 0o111, 0o111, "库该可执行");
    // （这个用例只装了三个包，zone.tab 在 tzdata 包里、这里不装；时区数据的落盘由 test-php-packages.mjs 用真实解包器核。）
    const walk = (at, prefix = "") => (existsSync(at) ? readdirSync(at, { withFileTypes: true }).flatMap((item) =>
      item.isDirectory() ? walk(join(at, item.name), `${prefix}${item.name}/`) : [`${prefix}${item.name}`]) : []);
    for (const landed of walk(join(dir, "usr"), "usr/")) {
      assert.ok(landed.startsWith("usr/share/zoneinfo/"), `没选的文件不该落盘：${landed}`);
    }
    const commonLicense = phpCommonPkg.pick.find((rule) => rule.dest.startsWith("LICENSES/"));
    const libLicense = phpLibPkg.pick.find((rule) => rule.dest.startsWith("LICENSES/"));
    assert.ok(commonLicense && existsSync(join(dir, commonLicense.dest)), "缺扩展包的许可文件");
    assert.ok(libLicense && existsSync(join(dir, libLicense.dest)), "缺依赖库包的许可文件");
    // 附件：真实的 php-support 叠进来；模板展开成 zz-zcode.ini（{tool} / {home} 换成解析后的真实路径），模板本身不落盘。
    assert.ok(existsSync(join(dir, "etc", "ssl", "cacert.pem")));
    assert.ok(existsSync(join(dir, "SOURCES.txt")));
    const ini = readFileSync(join(dir, "etc", "php", "conf.d", "zz-zcode.ini"), "utf8");
    assert.ok(ini.includes(`extension_dir="${realDir}/${extDir}"`), ini);
    assert.ok(ini.includes(`sys_temp_dir="${realHome}/tmp"`), ini);
    assert.ok(ini.includes(`openssl.cafile="${realDir}/etc/ssl/cacert.pem"`), ini);
    assert.ok(ini.includes(`curl.cainfo="${realDir}/etc/ssl/cacert.pem"`), ini);
    assert.equal(/\{(tool|home)\}/.test(ini), false, "模板占位符没换干净");
    assert.equal(existsSync(join(dir, "etc", "php", "conf.d", "zz-zcode.ini.tmpl")), false, "模板本身不该落盘");
    // 注册表：版本、入口、没有档位、随行技能都按清单记。
    const record = readRegistry(phpApp).tphp;
    assert.equal(record.version, phpCatalog.version);
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, phpCatalog.executable);
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-tphp");
    assert.ok(/^[0-9a-f]{64}$/.test(record.sha256));
    // 幂等；不留下载包和 staging。
    const again = await installTool("tphp", { appDir: phpApp, cacheDir: phpCache });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(phpCache, "cli")), [], "装完不该留下载包");
    assert.deepEqual(readdirSync(join(phpApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")), [], "装完不该留 staging 或 old");
    // 清单变旧不降级（改完还原）。用一个比任何 PHP 8 都旧的版本号，不写死小版本。
    const savedVersion = tPhp.version;
    try {
      tPhp.version = "0.0.1";
      const older = await installTool("tphp", { appDir: phpApp, cacheDir: phpCache });
      assert.equal(older.catalogOlder, true);
      assert.equal(readRegistry(phpApp).tphp.version, phpCatalog.version);
    } finally {
      tPhp.version = savedVersion;
    }
    // 卸载隔离：只删 tphp 的程序目录、家目录和注册表条目；隔壁的 other-tool 完好。
    removeTool("tphp", { appDir: phpApp });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(phpApp, "tphp")), false);
    assert.equal(readRegistry(phpApp).tphp, undefined);
    assert.equal(readFileSync(join(phpApp, "files", "cli", "other-tool", "bin", "keep"), "utf8"), "keep", "别的工具不该被动");
  });

  // 外置 SSH 的真实安装用例：用本机缓存 ~/.zcode-android/deps-cache/ssh-trixie/ 里的 18 个真实 .deb（不联网）。
  // 全部 18 个包按真实清单装：48 个文件落到工具目录 + 附件 SOURCES.txt；入口和 7 个程序入口、helper、ssh_config、17 个库、许可都在。
  const sshCatalog = catalogEntry("ssh");
  const sshPackages = sshCatalog.packages.map((pkg) => ({ ...pkg, urls: [`${base}/ssh-cache/${basename(pkg.file)}`] }));
  const tSsh = {
    name: "tssh",
    displayName: "测试SSH",
    kind: "glibc",
    version: sshCatalog.version,
    description: "测试",
    archive: "deb-pick",
    packages: sshPackages,
    sha256: "e".repeat(64),
    bytes: sshPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    downloadBytes: sshPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    installedBytes: sshCatalog.installedBytes,
    executable: sshCatalog.executable,
    programs: { ...sshCatalog.programs },
    support: sshCatalog.support,
    passwd: true,
    hasAuth: false,
    skill: "cli-tssh",
    modes: null,
    defaultMode: null,
    memoryMb: 1,
    builds: false,
    glibc: sshCatalog.glibc,
  };
  const sshCacheReady = sshPackages.every((pkg) => findSshDeb(basename(pkg.file)));
  CATALOG.push(tSsh);

  await test("安装：SSH（外置）用全部 18 个真实 .deb（本机缓存，不联网）——按 pick 取 48 个文件、入口和执行位、helper、ssh_config、17 个库、许可、附件、不留下载包、卸载干净", async () => {
    if (!sshCacheReady) {
      console.log("  跳过：本机缓存里没有 SSH 的 18 个 .deb");
      return;
    }
    const sshApp = join(root, "app-ssh");
    const sshCache = join(root, "cache-ssh");
    mkdirSync(join(sshApp, "files", "cli"), { recursive: true });
    mkdirSync(join(sshApp, "files", "cli", "other-tool", "bin"), { recursive: true });
    writeFileSync(join(sshApp, "files", "cli", "other-tool", "bin", "keep"), "keep");
    const res = await installTool("tssh", { appDir: sshApp, cacheDir: sshCache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(sshApp, "tssh");
    const entry = join(dir, "bin", "ssh");
    assert.ok(existsSync(entry), "缺 bin/ssh");
    assert.ok(statSync(entry).size > 1_000_000, "bin/ssh 应该是一份真的 OpenSSH 二进制");
    assert.equal(statSync(entry).mode & 0o111, 0o111, "bin/ssh 该可执行");
    for (const bin of ["scp", "sftp", "ssh-keygen", "ssh-keyscan", "ssh-add", "ssh-agent", "ssh-argv0", "ssh-copy-id"]) {
      assert.ok(existsSync(join(dir, "bin", bin)), `缺 bin/${bin}`);
      assert.equal(statSync(join(dir, "bin", bin)).mode & 0o111, 0o111, `bin/${bin} 该可执行`);
    }
    for (const helper of ["ssh-keysign", "ssh-pkcs11-helper", "ssh-sk-helper"]) {
      assert.ok(existsSync(join(dir, "lib", "openssh", helper)), `缺 helper lib/openssh/${helper}`);
    }
    assert.ok(existsSync(join(dir, "etc", "ssh", "ssh_config")), "缺 etc/ssh/ssh_config");
    assert.ok(existsSync(join(dir, "lib", "libcrypto.so.3")), "缺 lib/libcrypto.so.3");
    assert.ok(existsSync(join(dir, "lib", "libcbor.so.0.10")), "缺 lib/libcbor.so.0.10（按 NEEDED 名落盘）");
    assert.equal(statSync(join(dir, "lib", "libcrypto.so.3")).mode & 0o111, 0o111, "库该可执行");
    // 每个 pick 的 dest 都在，没选的不落盘（包里的 man / doc / usr 树不留）。
    for (const pkg of sshPackages) {
      for (const rule of pkg.pick) assert.ok(existsSync(join(dir, rule.dest)), `缺 ${rule.dest}`);
    }
    assert.equal(existsSync(join(dir, "usr")), false, "没选的 usr/ 树不该落盘");
    assert.ok(existsSync(join(dir, "SOURCES.txt")), "缺附件 SOURCES.txt");
    assert.equal(existsSync(join(dir, "etc", "ssh", "ssh_config.tmpl")), false, "模板本身不该落盘");
    // 落盘文件数：清单的 48 个 + SOURCES.txt = 49（不多不少）。
    const walk = (at, prefix = "") => readdirSync(at, { withFileTypes: true }).flatMap((item) =>
      item.isDirectory() ? walk(join(at, item.name), `${prefix}${item.name}/`) : [`${prefix}${item.name}`]);
    const landed = walk(dir);
    assert.equal(landed.length, 49, `落盘文件数不对：${landed.length}\n${landed.sort().join("\n")}`);
    assert.ok(landed.includes("LICENSES/openssh-client_copyright"));
    assert.equal(landed.filter((rel) => rel.startsWith("LICENSES/")).length, 18, "18 个包的许可都要在");
    // 注册表：版本、入口、passwd、随行技能。
    const record = readRegistry(sshApp).tssh;
    assert.equal(record.version, sshCatalog.version);
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "bin/ssh");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-tssh");
    // 幂等；不留下载包和 staging。
    const again = await installTool("tssh", { appDir: sshApp, cacheDir: sshCache });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(sshCache, "cli")), [], "装完不该留下载包");
    assert.deepEqual(readdirSync(join(sshApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")), [], "装完不该留 staging 或 old");
    // 卸载隔离。
    removeTool("tssh", { appDir: sshApp });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(sshApp, "tssh")), false);
    assert.equal(readRegistry(sshApp).tssh, undefined);
    assert.equal(readFileSync(join(sshApp, "files", "cli", "other-tool", "bin", "keep"), "utf8"), "keep", "别的工具不该被动");
  });

  // 外置 Pandoc（1.7.7）的真实安装用例：用本机缓存 ~/.zcode-android/deps-cache/pandoc-trixie/ 里的 7 个真实 .deb（不联网）。
  // 按真实清单装：取件 190 个文件 + 附件 10 个 = 200 个文件落到工具目录；入口、5 个依赖库、数据目录（模板 / docx 样式）、许可都在。
  const pandocCatalog = catalogEntry("pandoc");
  const pandocPackages = pandocCatalog.packages.map((pkg) => ({ ...pkg, urls: [`${base}/pandoc-cache/${basename(pkg.file)}`] }));
  const tPandoc = {
    name: "tpandoc",
    displayName: "测试Pandoc",
    kind: "glibc",
    version: pandocCatalog.version,
    description: "测试",
    archive: "deb-pick",
    packages: pandocPackages,
    sha256: "f".repeat(64),
    bytes: pandocPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    downloadBytes: pandocPackages.reduce((sum, pkg) => sum + pkg.bytes, 0),
    installedBytes: pandocCatalog.installedBytes,
    executable: pandocCatalog.executable,
    support: pandocCatalog.support,
    hasAuth: false,
    skill: "cli-tpandoc",
    modes: null,
    defaultMode: null,
    memoryMb: 1,
    builds: false,
    glibc: pandocCatalog.glibc,
  };
  const pandocCacheReady = pandocPackages.every((pkg) => findPandocDeb(basename(pkg.file)));
  CATALOG.push(tPandoc);

  await test("安装：Pandoc（外置）用全部 7 个真实 .deb（本机缓存，不联网）——按 pick 取 190 个文件 + 附件 10 个、入口和执行位、5 个依赖库、数据目录里的 zcode 模板和 docx 样式、许可、不留下载包、卸载干净", async () => {
    if (!pandocCacheReady) return false;
    const pandocApp = join(root, "app-pandoc");
    const pandocCache = join(root, "cache-pandoc");
    mkdirSync(join(pandocApp, "files", "cli"), { recursive: true });
    mkdirSync(join(pandocApp, "files", "cli", "other-tool", "bin"), { recursive: true });
    writeFileSync(join(pandocApp, "files", "cli", "other-tool", "bin", "keep"), "keep");
    const res = await installTool("tpandoc", { appDir: pandocApp, cacheDir: pandocCache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(pandocApp, "tpandoc");
    const entry = join(dir, "bin", "pandoc");
    assert.ok(existsSync(entry), "缺 bin/pandoc");
    assert.equal(statSync(entry).size, 213067440, "bin/pandoc 应该是那份真的 Pandoc 二进制（213,067,440 字节）");
    assert.equal(statSync(entry).mode & 0o111, 0o111, "bin/pandoc 该可执行");
    // 5 个依赖库按 NEEDED 名平铺到 lib/（libz / libm / libc 由 glibc241 提供，不取）。
    for (const lib of ["libffi.so.8", "libgmp.so.10", "liblua5.4.so.0", "libnuma.so.1", "libyaml-0.so.2"]) {
      assert.ok(existsSync(join(dir, "lib", lib)), `缺 lib/${lib}`);
      assert.equal(statSync(join(dir, "lib", lib)).mode & 0o111, 0o111, `lib/${lib} 该可执行`);
    }
    assert.equal(existsSync(join(dir, "lib", "libz.so.1")), false, "libz 由 glibc241 提供，不该落盘");
    // 数据目录（Debian 编的 pandoc 写死 /usr/share/pandoc/data，清单的 redirect 指到这里）：默认模板 + 附件的 zcode 模板和改过的 docx 样式。
    const data = join(dir, "usr", "share", "pandoc", "data");
    assert.ok(existsSync(join(data, "templates", "default.latex")), "缺默认 LaTeX 模板");
    assert.ok(existsSync(join(data, "templates", "zcode.latex")), "缺附件 zcode.latex");
    const zcodeTemplate = readFileSync(join(data, "templates", "zcode.latex"), "utf8");
    assert.ok(!/\\usepackage(\[[^\]]*\])?\{lmodern\}/.test(zcodeTemplate), "zcode 模板不该引 lmodern（现有 LaTeX 载荷没有）");
    assert.ok(zcodeTemplate.includes("BoldFont=FandolSong-Bold.otf"), "zcode 模板要配好 Fandol 粗体");
    assert.ok(zcodeTemplate.includes("{FandolSong-Regular.otf}"), "zcode 模板要给 CJKmainfont 配默认 FandolSong-Regular.otf（不传 -V 也能排中文）");
    // 安装目录里的 SOURCES.txt 必须带完整的 181 个对应源码包清单（不是只有两个顶层源码包）。
    const landedSources = readFileSync(join(dir, "SOURCES.txt"), "utf8");
    assert.ok(landedSources.includes("haskell-aeson") && landedSources.includes("不声明「GPL / LGPL 合规已完成」"), "安装后的 SOURCES.txt 要带完整对应源码清单与边界声明");
    assert.ok(existsSync(join(data, "docx", "word", "styles.xml")), "缺附件 docx/word/styles.xml");
    assert.match(readFileSync(join(data, "docx", "word", "styles.xml"), "utf8"), /w:eastAsia="宋体"/, "docx 默认样式要写上中文字体");
    // 每个 pick 的 dest 都在（pandoc-data 是整棵子树 usr/share/pandoc/data，只排除包里那份 docx 样式）。
    for (const pkg of pandocPackages) {
      for (const rule of pkg.pick) {
        if (rule.dest) assert.ok(existsSync(join(dir, rule.dest)), `缺 ${rule.dest}`);
        else assert.ok(rule.subtree && statSync(join(dir, rule.subtree)).isDirectory(), `缺子树 ${rule.subtree}`);
      }
    }
    assert.ok(existsSync(join(dir, "SOURCES.txt")), "缺附件 SOURCES.txt");
    assert.ok(existsSync(join(dir, "LICENSES", "pandoc_copyright")), "缺 LICENSES/pandoc_copyright");
    assert.ok(existsSync(join(dir, "LICENSES", "GPL-2")), "缺 LICENSES/GPL-2");
    // 落盘文件数：清单的 190 个取件 + 10 个附件 = 200（不多不少）。
    const walk = (at, prefix = "") => readdirSync(at, { withFileTypes: true }).flatMap((item) =>
      item.isDirectory() ? walk(join(at, item.name), `${prefix}${item.name}/`) : [`${prefix}${item.name}`]);
    const landed = walk(dir);
    assert.equal(landed.length, 200, `落盘文件数不对：${landed.length}\n${landed.sort().join("\n")}`);
    // 装好的字节数：取件 + 附件，和清单常量一致（PANDOC_INSTALLED_BYTES）。
    const landedBytes = landed.reduce((sum, rel) => sum + lstatSync(join(dir, rel)).size, 0);
    assert.equal(landedBytes, pandocCatalog.installedBytes, "落盘总字节数该等于清单的 installedBytes");
    // 注册表：版本、入口、随行技能、只有开关。
    const record = readRegistry(pandocApp).tpandoc;
    assert.equal(record.version, pandocCatalog.version);
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "bin/pandoc");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-tpandoc");
    // 幂等；不留下载包和 staging。
    const again = await installTool("tpandoc", { appDir: pandocApp, cacheDir: pandocCache });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(pandocCache, "cli")), [], "装完不该留下载包");
    assert.deepEqual(readdirSync(join(pandocApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")), [], "装完不该留 staging 或 old");
    // 卸载隔离。
    removeTool("tpandoc", { appDir: pandocApp });
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(homeDir(pandocApp, "tpandoc")), false);
    assert.equal(readRegistry(pandocApp).tpandoc, undefined);
    assert.equal(readFileSync(join(pandocApp, "files", "cli", "other-tool", "bin", "keep"), "utf8"), "keep", "别的工具不该被动");
  }, { allowSkip: true });

  await test("P2 空间预检：data.tar 峰值算进 unpackPeakBytes，升级旧目录字节额外加进 required，差一点都不放行且在下载前拒绝", async () => {
    const pandoc = catalogEntry("pandoc");
    assert.equal(pandoc.unpackPeakBytes, PANDOC_UNPACK_PEAK_BYTES);
    const peakBeforeOld = Math.max(pandoc.downloadBytes, pandoc.unpackPeakBytes, pandoc.installedBytes);
    assert.ok(peakBeforeOld > pandoc.downloadBytes + pandoc.installedBytes, "含 data.tar 峰值后阈值应高于旧的「下载+装好」朴素公式（防低估）");
    const needFresh = peakBeforeOld + 100 * 1024 * 1024;

    // 1) 新装：needFresh - 1 个 4K 块之差就拒，且一次 fetch 都不发（预检在下载前）。
    const freshApp = join(root, "app-space-fresh");
    const freshCache = join(root, "cache-space-fresh");
    let fetchCalls = 0;
    const failFetch = async () => { fetchCalls += 1; throw new Error("FETCH_SHOULD_NOT_BE_CALLED"); };
    await assert.rejects(
      installTool("pandoc", {
        appDir: freshApp, cacheDir: freshCache, fetchImpl: failFetch, speedtestTimeoutMs: 50,
        statfsImpl: () => ({ bavail: Math.ceil(needFresh / 4096) - 1, bsize: 4096 }),
      }),
      (error) => {
        assert.match(error.message, /存储空间不够/);
        assert.ok(error.message.includes(`至少需要 ${Math.ceil(needFresh / (1024 * 1024))} MB`), error.message);
        return true;
      },
    );
    assert.equal(fetchCalls, 0, "空间预检拒绝必须发生在下载之前（0 次网络请求）");
    assert.equal(existsSync(toolDir(freshApp, "pandoc")), false);

    // 2) 空间刚好达到 needFresh：预检放行、进入下载（fetch 被调到），不因旧公式阈值误判。
    let reachedFetch = 0;
    const sentinelFetch = async () => { reachedFetch += 1; throw new Error("STOP_AFTER_SPACE_CHECK"); };
    await assert.rejects(
      installTool("pandoc", {
        appDir: freshApp, cacheDir: freshCache, fetchImpl: sentinelFetch, speedtestTimeoutMs: 50,
        statfsImpl: () => ({ bavail: Math.ceil(needFresh / 4096), bsize: 4096 }),
      }),
      (error) => { assert.ok(!/存储空间不够/.test(error.message), `空间刚好够不该报存储空间不够：${error.message}`); return true; },
    );
    assert.ok(reachedFetch > 0, "空间达到 needFresh 后必须进入下载阶段");

    // 3) 升级：已装目录里放已知字节大小的文件（directorySize 口径），升级预检把旧目录额外字节加进 required。
    const upApp = join(root, "app-space-upgrade");
    const upCache = join(root, "cache-space-upgrade");
    const upDir = toolDir(upApp, "pandoc");
    mkdirSync(join(upDir, "bin"), { recursive: true });
    writeFileSync(join(upDir, "bin", "pandoc"), Buffer.alloc(6 * 1024 * 1024 + 123, 1));
    writeFileSync(join(upDir, "old-support.dat"), Buffer.alloc(9 * 1024 * 1024 + 77, 2));
    const oldDirBytes = directorySize(upDir);
    assert.equal(oldDirBytes, 6 * 1024 * 1024 + 123 + 9 * 1024 * 1024 + 77, "directorySize 应等于两个测试文件精确字节之和");
    writeRegistry(upApp, {
      pandoc: { name: "pandoc", version: "3.1.11.0", kind: "glibc", executable: "bin/pandoc", sha256: "0".repeat(64), enabled: true },
    });
    const needUpgrade = needFresh + oldDirBytes;
    let upFetchCalls = 0;
    const upFailFetch = async () => { upFetchCalls += 1; throw new Error("FETCH_SHOULD_NOT_BE_CALLED"); };
    await assert.rejects(
      installTool("pandoc", {
        appDir: upApp, cacheDir: upCache, fetchImpl: upFailFetch, speedtestTimeoutMs: 50,
        statfsImpl: () => ({ bavail: Math.ceil(needUpgrade / 4096) - 1, bsize: 4096 }),
      }),
      (error) => {
        assert.match(error.message, /存储空间不够/);
        assert.ok(error.message.includes(`至少需要 ${Math.ceil(needUpgrade / (1024 * 1024))} MB`), `升级 required 要含旧目录字节：${error.message}`);
        return true;
      },
    );
    assert.equal(upFetchCalls, 0, "升级预检拒绝也在下载前，不动旧目录");
    assert.equal(directorySize(upDir), oldDirBytes, "预检失败旧目录一个字节没被动");
    assert.ok(!existsSync(join(upApp, "files", "cli", ".staging-pandoc-" + process.pid)), "预检失败不留 staging 目录");

    // 清单校验：非法 unpackPeakBytes 直接被 validateCatalogEntryFields 拒绝。
    assert.throws(() => validateCatalogEntryFields({ name: "x", unpackPeakBytes: 0 }), /unpackPeakBytes/);
    assert.throws(() => validateCatalogEntryFields({ name: "x", unpackPeakBytes: 1.5 }), /unpackPeakBytes/);
  });

  await test("P1-3：support 内容变化不改版本时不触发附件修复，同版本保持 already", async () => {
    if (!pandocCacheReady) return false;
    const appDir = join(root, "app-p12-content");
    const cacheDir = join(root, "cache-p12-content");
    mkdirSync(join(appDir, "files", "cli"), { recursive: true });
    const engineCliDir = resolve(import.meta.dirname, "../engine/cli");
    const supportDir = join(root, "tpsupport-src");
    const relTemplate = "usr/share/pandoc/data/templates/zcode.latex";
    mkdirSync(join(supportDir, "usr/share/pandoc/data/templates"), { recursive: true });
    const realTemplate = readFileSync(join(engineCliDir, "pandoc-support", relTemplate), "utf8");
    writeFileSync(join(supportDir, relTemplate), `<!-- v1 template -->\n${realTemplate}`);

    const contentShaV1 = "1".repeat(64);
    const contentShaV2 = "2".repeat(64);
    const tEntry = {
      ...tPandoc,
      name: "tpsupport",
      displayName: "测试support幂等",
      version: "1.0.0",
      sha256: contentShaV1,
      support: relative(engineCliDir, supportDir),
      modes: ["necessary", "heavy"],
      defaultMode: "necessary",
      unpackPeakBytes: pandocCatalog.unpackPeakBytes,
      skill: "cli-tpsupport",
    };
    CATALOG.push(tEntry);
    try {
      const r1 = await installTool("tpsupport", { appDir, cacheDir });
      assert.equal(r1.ok, true);
      const targetTemplate = join(toolDir(appDir, "tpsupport"), relTemplate);
      assert.ok(readFileSync(targetTemplate, "utf8").startsWith("<!-- v1 template -->"));

      // 用户关掉开关（会写 .disabled 标记）、切到 heavy 档位：同版本 already 不改动这些用户设置。
      settingsSetEnabled("tpsupport", false, { appDir, engineDir: engineCliDir });
      settingsSetMode("tpsupport", "heavy", { appDir });
      assert.equal(isDisabled(appDir, "tpsupport"), true);
      writeFileSync(join(homeDir(appDir, "tpsupport"), "user-keep.txt"), "工具家用户文件");

      // 1) 同 version 且内容指纹相同：返回 already:true，0 次下载请求。
      let fetchCount = 0;
      const countingFetch = (...args) => { fetchCount += 1; return fetch(...args); };
      const same = await installTool("tpsupport", { appDir, cacheDir, fetchImpl: countingFetch });
      assert.equal(same.already, true);
      assert.equal(fetchCount, 0, "指纹未变幂等返回不该下载");

      // 2) 改 support 内容并重新算内容指纹（version 不变）：所有 CLI 版本/附件钉死，不走附件修复，也不重装。
      writeFileSync(join(supportDir, relTemplate), `<!-- v2 default CJK -->\n${realTemplate}`);
      tEntry.sha256 = contentShaV2;
      const viewBefore = settingsView(appDir).installed.find((t) => t.name === "tpsupport");
      assert.equal(viewBefore.version, "1.0.0");
      assert.equal(viewBefore.updateAvailable, false, "同 version 即使内容指纹不同也不标更新，不提供附件修复");
      fetchCount = 0;
      const unchanged = await installTool("tpsupport", { appDir, cacheDir, fetchImpl: countingFetch });
      assert.equal(unchanged.already, true, "同版本必须保持 already，不触发附件修复重装");
      assert.equal(unchanged.contentUpdated, undefined, "不再返回 contentUpdated 附件修复状态");
      assert.equal(fetchCount, 0, "附件变化不应触发任何下载或覆盖");
      assert.ok(readFileSync(targetTemplate, "utf8").startsWith("<!-- v1 template -->"), "已装模板保持原样，不做附件修复");
      const rec = readRegistry(appDir).tpsupport;
      assert.equal(rec.enabled, false, "幂等返回保留用户 enabled=false");
      assert.equal(rec.mode, "heavy", "幂等返回保留用户 mode=heavy");
      assert.equal(rec.sha256, contentShaV1, "注册表指纹不被改写");
      assert.equal(isDisabled(appDir, "tpsupport"), true, "保留 .disabled 停用标记");
      assert.equal(readFileSync(join(homeDir(appDir, "tpsupport"), "user-keep.txt"), "utf8"), "工具家用户文件");
      assert.equal(settingsView(appDir).installed.find((t) => t.name === "tpsupport").updateAvailable, false);
    } finally {
      const at = CATALOG.indexOf(tEntry);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  }, { allowSkip: true });

  await test("P1-3：旧诊断 Pandoc 同版本不自动修复附件，卸载后重新安装才拿到当前钉死模板", async () => {
    if (!pandocCacheReady) return false;
    const appDir = join(root, "app-pandoc-legacy");
    const cacheDir = join(root, "cache-pandoc-legacy");
    mkdirSync(join(appDir, "files", "cli"), { recursive: true });
    const savedSha = tPandoc.sha256;
    tPandoc.sha256 = PANDOC_CONTENT_SHA256;
    try {
      const r = await installTool("tpandoc", { appDir, cacheDir });
      assert.equal(r.ok, true);
      const templatePath = join(toolDir(appDir, "tpandoc"), "usr/share/pandoc/data/templates/zcode.latex");
      const oldTemplate = readFileSync(templatePath, "utf8").replace(/\{FandolSong-Regular\.otf\}/g, "{REMOVED-OLD}");
      writeFileSync(templatePath, oldTemplate);
      assert.ok(!oldTemplate.includes("{FandolSong-Regular.otf}"), "伪造的旧模板不含默认 CJK 字体行");
      const reg = readRegistry(appDir);
      reg.tpandoc.sha256 = PANDOC_PACKAGES_SHA256;
      writeRegistry(appDir, reg);

      const before = settingsView(appDir).installed.find((t) => t.name === "tpandoc");
      assert.equal(before.updateAvailable, false, "老诊断安装与新版 version 相同：不显示更新，也不自动修复附件");
      assert.equal(before.version, pandocCatalog.version, "老诊断与新版 version 相同，证明不是版本号触发的");
      const versionProbe = readRegistry(appDir);
      const pinnedVersion = versionProbe.tpandoc.version;
      versionProbe.tpandoc.version = "0.0.0-old";
      writeRegistry(appDir, versionProbe);
      assert.equal(settingsView(appDir).installed.find((t) => t.name === "tpandoc").updateAvailable, false,
        "所有 CLI 版本号都钉死：即使安装记录版本不同，也绝不显示更新");
      versionProbe.tpandoc.version = pinnedVersion;
      writeRegistry(appDir, versionProbe);

      const unchanged = await installTool("tpandoc", { appDir, cacheDir });
      assert.equal(unchanged.already, true, "同版本重复安装保持 already，不自动重装或修复附件");
      assert.ok(readFileSync(templatePath, "utf8").includes("{REMOVED-OLD}"), "旧模板保持原样，不被自动修复");
      assert.equal(readRegistry(appDir).tpandoc.sha256, PANDOC_PACKAGES_SHA256);

      // 需要拿当前钉死模板时走普通卸载→重新安装，不存在“更新/修复附件”状态。
      removeTool("tpandoc", { appDir });
      const fresh = await installTool("tpandoc", { appDir, cacheDir });
      assert.equal(fresh.ok, true);
      assert.notEqual(fresh.already, true);
      assert.ok(readFileSync(templatePath, "utf8").includes("{FandolSong-Regular.otf}"), "卸载后重新安装拿到带 CJK 默认值的 zcode.latex");
      assert.equal(readRegistry(appDir).tpandoc.sha256, PANDOC_CONTENT_SHA256);
      assert.equal(settingsView(appDir).installed.find((t) => t.name === "tpandoc").updateAvailable, false);
      const again = await installTool("tpandoc", { appDir, cacheDir });
      assert.equal(again.already, true);
    } finally {
      tPandoc.sha256 = savedSha;
    }
  }, { allowSkip: true });

  // ── 1.7.x 新加的四个通用能力：2.2 上限 / 2.3 附加 .deb / 2.4 家里预置 / 2.6 下载总时限 ────────────────
  const freshAppCache = (label) => {
    const app = join(root, `app-${label}`);
    const cache = join(root, `cache-${label}`);
    mkdirSync(join(app, "files", "cli"), { recursive: true });
    return { app, cache };
  };
  const noStagingOrOld = (app) =>
    assert.deepEqual(
      readdirSync(join(app, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "不该留下 staging / old",
    );
  const noCachedPackages = (cache) => {
    const dir = join(cache, "cli");
    assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], [], "不该留下载包");
  };

  // 2.2：整树解包上限
  const tarLimitEntry = (name, overrides = {}) => ({
    name,
    displayName: "测试上限",
    kind: "glibc",
    version: "1.0.0",
    archive: "tar-gz-tree",
    urls: [`${base}/tar-512-plus1.tar.gz`],
    url: `${base}/tar-512-plus1.tar.gz`,
    sha256: sha(tarDeclaredOver512),
    bytes: tarDeclaredOver512.length,
    downloadBytes: tarDeclaredOver512.length,
    installedBytes: 1024,
    executable: "bin/tool",
    modes: null,
    defaultMode: null,
    skill: `cli-${name}`,
    ...overrides,
  });
  const tLimitDefault = tarLimitEntry("tlimitdefault");
  const tLimitMin = tarLimitEntry("tlimitmin", { maxTotalBytes: LIMIT_512_MIB });
  const tLimitExact = tarLimitEntry("tlimexact", {
    urls: [`${base}/tar-512.tar.gz`],
    url: `${base}/tar-512.tar.gz`,
    sha256: sha(tarDeclared512),
    bytes: tarDeclared512.length,
    downloadBytes: tarDeclared512.length,
  });
  const tLimitExactMin = {
    ...tLimitExact,
    name: "tlimexactmin",
    skill: "cli-tlimexactmin",
    maxTotalBytes: LIMIT_512_MIB,
  };
  const tLimitRaised = tarLimitEntry("tlimitraised", { maxTotalBytes: LIMIT_512_MIB + 1024 });
  const tLimitEntries = tarLimitEntry("tlimitentries", {
    urls: [`${base}/tar-many-dirs.tar.gz`],
    url: `${base}/tar-many-dirs.tar.gz`,
    sha256: sha(tarManyDirs),
    bytes: tarManyDirs.length,
    downloadBytes: tarManyDirs.length,
    maxEntries: 10_000,
  });
  const tLimitEntriesDefault = {
    ...tLimitEntries,
    name: "tlimitentriesdefault",
    skill: "cli-tlimitentriesdefault",
    maxEntries: undefined,
  };

  await test("清单校验（2.2）：maxTotalBytes 只收 512 MiB～2 GiB 的整数、maxEntries 只收 1 万～10 万的整数；非法值被拒，错误类型由调用方定", () => {
    const baseEntry = { name: "tvalid" };
    for (const value of [LIMIT_512_MIB, LIMIT_512_MIB + 1, 2 * 1024 * 1024 * 1024]) {
      assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, maxTotalBytes: value }), String(value));
    }
    for (const value of [LIMIT_512_MIB - 1, 2 * 1024 * 1024 * 1024 + 1, LIMIT_512_MIB + 0.5, "536870912", null, NaN, Infinity]) {
      assert.throws(() => validateCatalogEntryFields({ ...baseEntry, maxTotalBytes: value }), /maxTotalBytes/, String(value));
    }
    for (const value of [10_000, 50_000, 100_000]) {
      assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, maxEntries: value }), String(value));
    }
    for (const value of [9_999, 100_001, 10_000.5, "10000", null]) {
      assert.throws(() => validateCatalogEntryFields({ ...baseEntry, maxEntries: value }), /maxEntries/, String(value));
    }
    class MyCatalogError extends Error {}
    assert.throws(
      () => validateCatalogEntryFields({ name: "bad", maxTotalBytes: 1 }, (message) => new MyCatalogError(message)),
      (error) => error instanceof MyCatalogError && /maxTotalBytes/.test(error.message),
      "调用方可以指定自己的错误类型（state.mjs / guard-rules.cjs 的 CatalogError）",
    );
  });

  await test("安装（2.2）：清单给了 maxTotalBytes 就按清单的上限（512 MiB 差一个字节都拦；给了更高上限就不按 512 拦），没给还是默认 512 MiB；maxEntries 也一样（给了 10000 就按它拦，没给默认 30000）", async () => {
    CATALOG.push(tLimitDefault, tLimitMin, tLimitExact, tLimitExactMin, tLimitRaised, tLimitEntries, tLimitEntriesDefault);
    // 512 MiB + 1：默认和清单最小上限 512 MiB 都在解压上限处拦下
    for (const name of ["tlimitdefault", "tlimitmin"]) {
      const { app, cache } = freshAppCache(`limit-${name}`);
      await assert.rejects(() => installTool(name, { appDir: app, cacheDir: cache }), /解压后超过上限/, name);
      assert.equal(existsSync(toolDir(app, name)), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
    }
    // 正好 512 MiB：默认和显式 512 MiB 都放行上限（夹具没有文件内容，往下读时报「不完整」）
    for (const name of ["tlimexact", "tlimexactmin"]) {
      const { app, cache } = freshAppCache(`limit-exact-${name}`);
      await assert.rejects(() => installTool(name, { appDir: app, cacheDir: cache }), /压缩包不完整/, name);
      assert.equal(existsSync(toolDir(app, name)), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
    }
    // 清单给了 512 MiB + 1024：512 MiB + 1 的包过得了解压上限（证明清单的上限真的传进解包器了），因夹具没内容报「不完整」
    {
      const { app, cache } = freshAppCache("limit-raised");
      await assert.rejects(
        () => installTool("tlimitraised", { appDir: app, cacheDir: cache }),
        (error) => {
          assert.match(error.message, /压缩包不完整/);
          assert.doesNotMatch(error.message, /解压后超过上限/);
          return true;
        },
      );
      assert.equal(existsSync(toolDir(app, "tlimitraised")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
    }
    // maxEntries：清单给 10000 条，10001 条的包按清单拦；没给用默认 30000 条，同样 10001 条的包不按条数拦（落到后面的缺入口）
    {
      const { app, cache } = freshAppCache("limit-entries");
      await assert.rejects(
        () => installTool("tlimitentries", { appDir: app, cacheDir: cache }),
        /文件太多（超过 10000 个）/,
      );
      assert.equal(existsSync(toolDir(app, "tlimitentries")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      const ok = freshAppCache("limit-entries-default");
      await assert.rejects(
        () => installTool("tlimitentriesdefault", { appDir: ok.app, cacheDir: ok.cache }),
        /入口文件不在或为空/,
      );
      assert.equal(existsSync(toolDir(ok.app, "tlimitentriesdefault")), false);
      noStagingOrOld(ok.app);
      noCachedPackages(ok.cache);
    }
  });

  // 2.3：附加 .deb
  const extraPkgOpenSsl = {
    file: "pool/main/o/openssl/libssl3t64_3.5.9-1~deb13u1_arm64.deb",
    urls: [`${base}/extra-ssl.deb`],
    bytes: extraDebOpenSsl.length,
    sha256: sha(extraDebOpenSsl),
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssl.so.3", dest: "lib/libssl.so.3", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libcrypto.so.3", dest: "lib/libcrypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libssl3t64/copyright", dest: "LICENSES/libssl3t64_copyright", mode: 0o644 },
    ],
  };
  const extraPkgIcu = {
    file: "pool/main/i/icu/libicu76_76.1-4_arm64.deb",
    urls: [`${base}/extra-icu.deb`],
    bytes: extraDebIcu.length,
    sha256: sha(extraDebIcu),
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libicudata.so.76.1", dest: "lib/libicudata.so.76", mode: 0o755 },
      { exact: "usr/share/doc/libicu76/copyright", dest: "LICENSES/libicu76_copyright", mode: 0o644 },
    ],
  };
  const extraEntry = (name, { extraPackages = [extraPkgOpenSsl, extraPkgIcu], ...overrides } = {}) => ({
    name,
    displayName: "测试附加包",
    kind: "glibc",
    version: "10.0.405",
    archive: "tar-gz-tree",
    stripPrefix: "dotnet/",
    urls: [`${base}/extra-main.tar.gz`],
    url: `${base}/extra-main.tar.gz`,
    sha256: sha(extraMainTarGz),
    bytes: extraMainTarGz.length,
    downloadBytes: extraMainTarGz.length + extraDebOpenSsl.length + extraDebIcu.length,
    installedBytes: 1024,
    extraPackages,
    executable: "dotnet",
    modes: null,
    defaultMode: null,
    skill: `cli-${name}`,
    ...overrides,
  });
  const tExtra = extraEntry("textra");
  const tExtraBadSha = extraEntry("textrabadsha", {
    extraPackages: [extraPkgOpenSsl, { ...extraPkgIcu, sha256: "0".repeat(64) }],
  });
  const tExtraMissing = extraEntry("textramissing", {
    extraPackages: [
      extraPkgOpenSsl,
      { ...extraPkgIcu, pick: [{ exact: "usr/lib/aarch64-linux-gnu/nope.so", dest: "lib/nope.so" }] },
    ],
  });
  const tExtraDevice = extraEntry("textradevice", {
    extraPackages: [
      {
        ...extraPkgOpenSsl,
        urls: [`${base}/extra-device.deb`],
        bytes: extraDebDevice.length,
        sha256: sha(extraDebDevice),
        pick: [{ exact: "usr/lib/aarch64-linux-gnu/libssl.so.3", dest: "lib/libssl.so.3", mode: 0o755 }],
      },
    ],
    downloadBytes: extraMainTarGz.length + extraDebDevice.length,
  });
  CATALOG.push(tExtra, tExtraBadSha, tExtraMissing, tExtraDevice);

  await test("清单校验（2.3）：extraPackages 必须是数组，每项形状和 deb-pick 的 packages 一致（file / urls / bytes / sha256 / pick，pick 只认 exact 或 subtree 规则）", () => {
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", extraPackages: [extraPkgOpenSsl, extraPkgIcu] }));
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", extraPackages: [] }));
    for (const bad of [null, {}, "x", 1]) {
      assert.throws(() => validateCatalogEntryFields({ name: "x", extraPackages: bad }), /extraPackages/);
    }
    const badItems = [
      null,
      { ...extraPkgOpenSsl, file: "" },
      { ...extraPkgOpenSsl, urls: [] },
      { ...extraPkgOpenSsl, urls: [""] },
      { ...extraPkgOpenSsl, bytes: 0 },
      { ...extraPkgOpenSsl, bytes: 1.5 },
      { ...extraPkgOpenSsl, sha256: "abc" },
      { ...extraPkgOpenSsl, pick: [] },
      { ...extraPkgOpenSsl, pick: [null] },
      { ...extraPkgOpenSsl, pick: [{ exact: "a" }] },
      { ...extraPkgOpenSsl, pick: [{ dest: "a" }] },
      { ...extraPkgOpenSsl, pick: [{ exact: "a", dest: "b", subtree: "c" }] },
      { ...extraPkgOpenSsl, pick: [{ subtree: "a", dest: 5 }] },
      { ...extraPkgOpenSsl, pick: [{ exact: "a", dest: "b", mode: 0o1000 }] },
    ];
    for (const item of badItems) {
      assert.throws(
        () => validateCatalogEntryFields({ name: "x", extraPackages: [item] }),
        /extraPackages/,
        JSON.stringify(item),
      );
    }
  });

  await test("安装（2.3）：主 tar.gz + 附加 .deb 装到同一个工具目录——主包整树、附加包按 pick 改名落地并带权限位，解完删包，注册表对、幂等、卸载把附加包解出来的文件一起带走", async () => {
    const { app, cache } = freshAppCache("extra");
    const res = await installTool("textra", { appDir: app, cacheDir: cache });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.sourceUrl, `${base}/extra-main.tar.gz`);
    const dir = toolDir(app, "textra");
    assert.equal(readFileSync(join(dir, "dotnet"), "utf8"), "#!/bin/sh\necho dotnet\n");
    assert.equal(statSync(join(dir, "dotnet")).mode & 0o111, 0o111, "主包的入口保留可执行位");
    assert.equal(readFileSync(join(dir, "sdk", "version"), "utf8"), "10.0.405\n");
    assert.equal(readFileSync(join(dir, "lib", "libssl.so.3"), "utf8"), "ssl-real");
    assert.equal(statSync(join(dir, "lib", "libssl.so.3")).mode & 0o111, 0o111, "附加包的库保留可执行位");
    assert.equal(readFileSync(join(dir, "lib", "libcrypto.so.3"), "utf8"), "crypto-real");
    assert.equal(readFileSync(join(dir, "lib", "libicudata.so.76"), "utf8"), "icu-data");
    assert.equal(statSync(join(dir, "lib", "libicudata.so.76")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(dir, "LICENSES", "libssl3t64_copyright"), "utf8"), "ssl copyright\n");
    assert.equal(readFileSync(join(dir, "LICENSES", "libicu76_copyright"), "utf8"), "icu copyright\n");
    assert.equal(existsSync(join(dir, "usr")), false, "附加包里没选的文件不该落盘");
    assert.equal(existsSync(join(dir, "lib", "unused.so")), false, "附加包里没选的文件不该落盘");
    noCachedPackages(cache);
    noStagingOrOld(app);
    const record = readRegistry(app).textra;
    assert.equal(record.version, "10.0.405");
    assert.equal(record.kind, "glibc");
    assert.equal(record.executable, "dotnet");
    assert.equal(record.enabled, true);
    assert.equal(record.mode, null);
    assert.equal(record.skill, "cli-textra");
    const again = await installTool("textra", { appDir: app, cacheDir: cache });
    assert.equal(again.already, true);
    removeTool("textra", { appDir: app });
    assert.equal(existsSync(dir), false, "卸载要把附加包解出来的文件一起带走");
    assert.equal(existsSync(homeDir(app, "textra")), false);
    assert.equal(readRegistry(app).textra, undefined);
  });

  await test("安装（2.3）：空间预检把附加包的字节算进下载量（主包 + 两个附加包 + 装好 + 100 MB），差一个字节都拒、正好够就放行", async () => {
    const download = extraMainTarGz.length + extraDebOpenSsl.length + extraDebIcu.length;
    const need = download + 1024 + 100 * 1024 * 1024;
    const { app, cache } = freshAppCache("extra-space");
    await assert.rejects(
      () =>
        installTool("textra", {
          appDir: app,
          cacheDir: cache,
          statfsImpl: () => ({ bavail: Math.ceil(need / 4096) - 1, bsize: 4096 }),
        }),
      (error) => {
        assert.match(error.message, /存储空间不够/);
        assert.ok(error.message.includes(`至少需要 ${Math.ceil(need / (1024 * 1024))} MB`), error.message);
        return true;
      },
    );
    assert.equal(existsSync(toolDir(app, "textra")), false);
    noCachedPackages(cache);
    // 正好够：放行。要是安装器把附加包重复算进去（或漏算），这里都过不了
    const ok = freshAppCache("extra-space-ok");
    const res = await installTool("textra", {
      appDir: ok.app,
      cacheDir: ok.cache,
      statfsImpl: () => ({ bavail: Math.ceil(need / 4096), bsize: 4096 }),
    });
    assert.equal(res.ok, true, JSON.stringify(res));
  });

  await test("安装（2.3）：附加包坏一个（sha256 对不上）整次安装失败——无工具目录、无 staging / 下载包、不写注册表", async () => {
    const { app, cache } = freshAppCache("extra-badsha");
    await assert.rejects(() => installTool("textrabadsha", { appDir: app, cacheDir: cache }), /校验值/);
    assert.equal(existsSync(toolDir(app, "textrabadsha")), false);
    noStagingOrOld(app);
    noCachedPackages(cache);
    assert.deepEqual(readRegistry(app), {});
  });

  await test("安装（2.3）：附加包里 exact 找不到就整次失败（主包已经解进 staging 也整份回滚）", async () => {
    const { app, cache } = freshAppCache("extra-missing");
    await assert.rejects(
      () => installTool("textramissing", { appDir: app, cacheDir: cache }),
      /缺少必需的文件：lib\/nope\.so/,
    );
    assert.equal(existsSync(toolDir(app, "textramissing")), false);
    noStagingOrOld(app);
    noCachedPackages(cache);
    assert.deepEqual(readRegistry(app), {});
  });

  await test("安装（2.3）：附加包里有设备节点整包拒（即使没被 pick 选中）——整次安装失败、无残留", async () => {
    const { app, cache } = freshAppCache("extra-device");
    await assert.rejects(() => installTool("textradevice", { appDir: app, cacheDir: cache }), /设备节点/);
    assert.equal(existsSync(toolDir(app, "textradevice")), false);
    noStagingOrOld(app);
    noCachedPackages(cache);
    assert.deepEqual(readRegistry(app), {});
  });

  await test("安装（2.3）：进度上报把附加包的已下字节累加进去（主包之后继续涨到主包 + 两个附加包，total 是总下载量）", async () => {
    const { app, cache } = freshAppCache("extra-progress");
    const total = extraMainTarGz.length + extraDebOpenSsl.length + extraDebIcu.length;
    const events = [];
    const res = await installTool("textra", {
      appDir: app,
      cacheDir: cache,
      onProgress: (progress) => events.push(progress),
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const downloads = events.filter((event) => event.phase === "download");
    assert.ok(downloads.length >= 4, `下载进度事件太少：${downloads.length}`);
    assert.ok(
      downloads.every((event) => event.total === total),
      `total 该是主包 + 附加包的下载字节：${JSON.stringify(downloads)}`,
    );
    assert.equal(downloads[0].received, 0);
    for (let index = 1; index < downloads.length; index += 1) {
      assert.ok(downloads[index].received >= downloads[index - 1].received, "已下字节只增不减");
    }
    assert.ok(
      downloads.some((event) => event.received > extraMainTarGz.length),
      "附加包的字节要累加进 received",
    );
    assert.equal(downloads[downloads.length - 1].received, total);
    const last = events[events.length - 1];
    assert.equal(last.phase, "done");
    assert.equal(last.received, total);
    assert.equal(last.total, total);
  });

  await test("安装（2.3+files）：LaTeX 形状（files 主包 + extraPackages）阶段顺序——先全部下载，再统一 verify → unpack → swap；总字节正确", async () => {
    const tLatexShape = {
      name: "tlatexshape",
      displayName: "测试 LaTeX 形状",
      kind: "glibc",
      version: "1.0.0",
      archive: "files",
      packages: [
        {
          file: "pool/main/t/texlive-base/texlive-base.deb",
          urls: ["https://test.local/extra-ssl.deb"],
          bytes: extraDebOpenSsl.length,
          sha256: sha(extraDebOpenSsl),
          dest: "payload/debs/texlive-base.deb",
        },
        {
          file: "pool/main/t/texlive-latex-base/texlive-latex-base.deb",
          urls: ["https://test.local/extra-icu.deb"],
          bytes: extraDebIcu.length,
          sha256: sha(extraDebIcu),
          dest: "payload/debs/texlive-latex-base.deb",
        },
      ],
      extraPackages: [
        { ...extraPkgOpenSsl, urls: ["https://test.local/extra-ssl.deb"] },
        { ...extraPkgIcu, urls: ["https://test.local/extra-icu.deb"] },
      ],
      sha256: "c".repeat(64),
      bytes: extraDebOpenSsl.length + extraDebIcu.length,
      downloadBytes: (extraDebOpenSsl.length + extraDebIcu.length) * 2,
      installedBytes: 1024,
      executable: "payload/debs/texlive-base.deb",
      modes: null,
      defaultMode: null,
      skill: "cli-tlatexshape",
      memoryMb: 1,
    };
    CATALOG.push(tLatexShape);
    try {
      const { app, cache } = freshAppCache("latex-stage-order");
      const events = [];
      const latexFetch = (input, init) => {
        const url = new URL(String(input));
        return fetch(`${base}${url.pathname}`, init);
      };
      const res = await installTool("tlatexshape", {
        appDir: app,
        cacheDir: cache,
        fetchImpl: latexFetch,
        onProgress: (event) => events.push(event),
      });
      assert.equal(res.ok, true, JSON.stringify(res));
      const total = (extraDebOpenSsl.length + extraDebIcu.length) * 2;
      const phases = events.map((event) => event.phase);
      const firstVerify = phases.indexOf("verify");
      const firstUnpack = phases.indexOf("unpack");
      const firstSwap = phases.indexOf("swap");
      assert.ok(firstVerify > 0, `缺 verify 阶段：${phases.join(" → ")}`);
      assert.ok(firstUnpack > firstVerify, `unpack 必须在 verify 之后：${phases.join(" → ")}`);
      assert.ok(firstSwap > firstUnpack, `swap 必须在 unpack 之后：${phases.join(" → ")}`);
      assert.equal(phases.filter((phase) => phase === "verify").length, 1, "verify 只报一次（全部下载完之后）");
      assert.equal(phases.filter((phase) => phase === "unpack").length, 1, "unpack 只报一次（主包和附加包一起）");
      assert.ok(
        phases.slice(0, firstVerify).every((phase) => phase === "download"),
        `verify 前只能有 download：${phases.slice(0, firstVerify).join(" → ")}`,
      );
      const downloads = events.filter((event) => event.phase === "download");
      assert.ok(downloads.length >= 5, `下载进度事件太少：${downloads.length}`);
      assert.ok(
        downloads.every((event) => event.total === total),
        `total 该是主包 + 附加包总和 ${total}：${JSON.stringify(downloads)}`,
      );
      assert.equal(downloads[downloads.length - 1].received, total, "全部下完时 received 该等于总字节");
      for (const phase of ["verify", "unpack", "swap", "done"]) {
        const event = events.find((item) => item.phase === phase);
        assert.ok(event, `缺 ${phase}`);
        assert.equal(event.total, total, `${phase}.total 不对`);
        assert.equal(event.received, total, `${phase}.received 不对`);
      }
      assert.equal(events[events.length - 1].phase, "done");
      const dir = toolDir(app, "tlatexshape");
      assert.equal(existsSync(join(dir, "payload/debs/texlive-base.deb")), true);
      assert.equal(existsSync(join(dir, "payload/debs/texlive-latex-base.deb")), true);
      assert.equal(readFileSync(join(dir, "lib/libssl.so.3"), "utf8"), "ssl-real");
      assert.equal(readFileSync(join(dir, "lib/libicudata.so.76"), "utf8"), "icu-data");
      noStagingOrOld(app);
      noCachedPackages(cache);
    } finally {
      const at = CATALOG.indexOf(tLatexShape);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  });

  // 2.4：往工具的家预置文件（用引擎包里真实的 r-support 当 homeSupport：有普通文件、有目录、有 *.tmpl 模板）
  const tHome = {
    name: "thome",
    displayName: "测试家附件",
    kind: "glibc",
    version: "1.0.0",
    urls: [`${base}/zip-v1.zip`],
    url: `${base}/zip-v1.zip`,
    sha256: sha(zipPkg),
    bytes: zipPkg.length,
    downloadBytes: zipPkg.length,
    installedBytes: 1024,
    archive: "zip-single",
    entry: "tool-1.0/tool",
    executable: "bin/tool",
    homeSupport: "r-support",
    modes: null,
    defaultMode: null,
    skill: "cli-thome",
  };
  CATALOG.push(tHome);

  await test("清单校验（2.4）：homeSupport 必须是 engine/cli 下的目录名（不含路径分隔符 / 控制字符，不是 . 或 ..）", () => {
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", homeSupport: "dotnet-home-support" }));
    for (const bad of ["", ".", "..", "a/b", "a\\b", "/abs", "a\0b", "a\nb", 123, null]) {
      assert.throws(() => validateCatalogEntryFields({ name: "x", homeSupport: bad }), /homeSupport/, JSON.stringify(bad));
    }
  });

  await test("安装（2.4）：homeSupport 往工具的家预置文件——只补缺、目录 0700 / 文件 0600、*.tmpl 展开 {tool} / {home}、模板本身不落盘", async () => {
    const { app, cache } = freshAppCache("home");
    const res = await installTool("thome", { appDir: app, cacheDir: cache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const home = homeDir(app, "thome");
    const realTool = join(realpathSync(join(app, "files", "cli")), "thome");
    const realHome = join(realpathSync(app), "files", "cli-home", "thome");
    assert.ok(existsSync(join(home, "SOURCES.txt")), "r-support 里的文件该补进家");
    assert.ok(existsSync(join(home, "locale", "C.UTF-8", "LC_CTYPE")), "子目录里的文件也要补");
    assert.equal(mode(home), 0o700, "家目录该是 0700");
    assert.equal(mode(join(home, "etc", "fonts")), 0o700, "新建的目录该是 0700");
    assert.equal(mode(join(home, "SOURCES.txt")), 0o600, "文件该是 0600");
    const confPath = join(home, "etc", "fonts", "fonts.conf");
    const conf = readFileSync(confPath, "utf8");
    assert.ok(conf.includes(`<dir>${realTool}/usr/share/fonts</dir>`), conf);
    assert.ok(conf.includes(`<cachedir>${realHome}/.cache/fontconfig</cachedir>`), conf);
    assert.equal(/\{(tool|home)\}/.test(conf), false, "模板占位符要换干净");
    assert.equal(mode(confPath), 0o600, "模板展开出来的文件该是 0600");
    assert.equal(existsSync(join(home, "etc", "fonts", "fonts.conf.tmpl")), false, "模板本身不该落盘");
    const walk = (dir) => {
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, item.name);
        assert.equal(item.isSymbolicLink(), false, "预置的文件里不该有软链");
        if (item.isDirectory()) {
          assert.equal(mode(full), 0o700, `${full} 该是 0700`);
          walk(full);
        } else {
          assert.equal(mode(full), 0o600, `${full} 该是 0600`);
        }
      }
    };
    walk(home);
    const again = await installTool("thome", { appDir: app, cacheDir: cache });
    assert.equal(again.already, true);
    noCachedPackages(cache);
  });

  await test("安装（2.4）：家里已有的同名文件绝不覆盖（内容一字不变）；升级、重装、再跑一遍都不覆盖，缺的仍补", async () => {
    const { app, cache } = freshAppCache("home-keep");
    const home = homeDir(app, "thome");
    mkdirSync(join(home, "etc", "fonts"), { recursive: true });
    mkdirSync(join(home, ".config", "NuGet"), { recursive: true });
    writeFileSync(join(home, "etc", "fonts", "fonts.conf"), "用户自己的字体配置");
    writeFileSync(join(home, "SOURCES.txt"), "user-secret");
    writeFileSync(join(home, ".config", "NuGet", "NuGet.Config"), "user-nuget");
    const assertUserFiles = () => {
      assert.equal(readFileSync(join(home, "etc", "fonts", "fonts.conf"), "utf8"), "用户自己的字体配置");
      assert.equal(readFileSync(join(home, "SOURCES.txt"), "utf8"), "user-secret");
      assert.equal(readFileSync(join(home, ".config", "NuGet", "NuGet.Config"), "utf8"), "user-nuget");
    };
    const res = await installTool("thome", { appDir: app, cacheDir: cache });
    assert.equal(res.ok, true, JSON.stringify(res));
    assertUserFiles();
    assert.ok(existsSync(join(home, "locale", "C.UTF-8", "LC_CTYPE")), "家里缺的文件要补");
    const oldVersion = tHome.version;
    try {
      tHome.version = "1.1.0";
      const up = await installTool("thome", { appDir: app, cacheDir: cache });
      assert.equal(up.updated, true, JSON.stringify(up));
      assertUserFiles();
      // 重装：程序目录和注册表记录没了、家还在 → 还是只补缺，不覆盖；被删掉的那个文件补回来
      rmSync(toolDir(app, "thome"), { recursive: true, force: true });
      const registry = readRegistry(app);
      delete registry.thome;
      writeRegistry(app, registry);
      rmSync(join(home, "locale", "C.UTF-8", "LC_CTYPE"));
      const again = await installTool("thome", { appDir: app, cacheDir: cache });
      assert.equal(again.ok, true, JSON.stringify(again));
      assert.equal(again.already, undefined);
      assertUserFiles();
      assert.ok(existsSync(join(home, "locale", "C.UTF-8", "LC_CTYPE")), "重装时缺的文件要补回来");
      // 同版本再跑一遍：幂等，不动家里
      writeFileSync(join(home, "SOURCES.txt"), "user-edited-again");
      const same = await installTool("thome", { appDir: app, cacheDir: cache });
      assert.equal(same.already, true);
      assert.equal(readFileSync(join(home, "SOURCES.txt"), "utf8"), "user-edited-again");
    } finally {
      tHome.version = oldVersion;
    }
  });

  await test("安装（2.4）：homeSupport 写失败不让安装失败（记日志、继续补其它文件）；已有的东西不动", async () => {
    const { app, cache } = freshAppCache("home-fail");
    const home = homeDir(app, "thome");
    mkdirSync(home, { recursive: true });
    // 把 locale 占成一个普通文件：往它下面建目录会失败；别的顶层文件（SOURCES.txt 等）照常补
    writeFileSync(join(home, "locale"), "not-a-directory");
    const logs = [];
    const res = await installTool("thome", { appDir: app, cacheDir: cache, log: (line) => logs.push(line) });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(existsSync(join(toolDir(app, "thome"), "bin", "tool")), "工具本身该装好");
    assert.ok(existsSync(join(home, "SOURCES.txt")), "别的文件照样补");
    assert.equal(readFileSync(join(home, "locale"), "utf8"), "not-a-directory");
    assert.ok(
      logs.some((line) => line.includes("往工具的家预置文件")),
      `失败要进日志：${logs.join("\n")}`,
    );
  });

  // 2.6：单个工具的下载总时限
  const tTimeoutBase = {
    displayName: "测试超时",
    kind: "glibc",
    version: "1.0.0",
    urls: [`${base}/drip`],
    url: `${base}/drip`,
    sha256: sha(zipPkg),
    bytes: zipPkg.length,
    downloadBytes: zipPkg.length,
    installedBytes: 1024,
    archive: "zip-single",
    entry: "tool-1.0/tool",
    modes: null,
    defaultMode: null,
  };
  const tTimeout = { ...tTimeoutBase, name: "ttimeout", executable: "bin/ttimeout", skill: "cli-ttimeout" };
  const tTimeoutOk = {
    ...tTimeoutBase,
    name: "ttimeoutok",
    urls: [`${base}/zip-v1.zip`],
    url: `${base}/zip-v1.zip`,
    executable: "bin/ttimeoutok",
    skill: "cli-ttimeoutok",
  };
  const tTimeoutManifest = {
    ...tTimeoutBase,
    name: "ttimeoutmanifest",
    downloadTimeoutMs: 60_000,
    executable: "bin/ttimeoutmanifest",
    skill: "cli-ttimeoutmanifest",
  };
  CATALOG.push(tTimeout, tTimeoutOk, tTimeoutManifest);

  await test("清单校验（2.6）：downloadTimeoutMs 只收 1 分钟到 60 分钟的整数；没给照旧是默认 10 分钟，给了按清单 / 调用方选项算", () => {
    assert.equal(DEFAULT_TOTAL_TIMEOUT_MS, 600_000);
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", downloadTimeoutMs: 60_000 }));
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", downloadTimeoutMs: 20 * 60_000 }));
    assert.doesNotThrow(() => validateCatalogEntryFields({ name: "x", downloadTimeoutMs: 60 * 60_000 }));
    for (const bad of [59_999, 60 * 60_000 + 1, 60_000.5, "60000", null, NaN]) {
      assert.throws(() => validateCatalogEntryFields({ name: "x", downloadTimeoutMs: bad }), /downloadTimeoutMs/, String(bad));
    }
    assert.equal(resolveDownloadTimeoutMs({}), DEFAULT_TOTAL_TIMEOUT_MS);
    assert.equal(resolveDownloadTimeoutMs({ downloadTimeoutMs: 20 * 60_000 }), 20 * 60_000);
    assert.equal(resolveDownloadTimeoutMs({ downloadTimeoutMs: 20 * 60_000 }, 1234), 1234, "调用方显式给的选项优先");
  });

  await test("安装（2.6）：给的下载总时限短就按短的超时（慢服务器拖过时限就失败、无残留）；没给照旧能装完", async () => {
    const { app, cache } = freshAppCache("timeout-short");
    const started = Date.now();
    await assert.rejects(
      () => installTool("ttimeout", { appDir: app, cacheDir: cache, downloadTimeoutMs: 120 }),
      /下载超时/,
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2000, `该在很短的时间内超时，实际 ${elapsed} ms`);
    assert.equal(existsSync(toolDir(app, "ttimeout")), false);
    noStagingOrOld(app);
    noCachedPackages(cache);
    const ok = freshAppCache("timeout-default");
    const res = await installTool("ttimeoutok", { appDir: ok.app, cacheDir: ok.cache });
    assert.equal(res.ok, true, JSON.stringify(res));
  });

  await test("安装（2.6）：清单里的 downloadTimeoutMs 真用来算这一次安装的总时限（清单值 1 分钟下限：把那个 60 秒定时器压到 60 ms 后按「超过 60 秒」超时，而不是默认的 10 分钟）", async () => {
    const { app, cache } = freshAppCache("timeout-manifest");
    const realSetTimeout = globalThis.setTimeout;
    // 只拦截 59～60 秒的定时器（安装器的总时限定时器），压成 60 ms；服务器 /drip 的 30 ms 定时器不受影响。
    globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 59_000 && ms <= 60_000 ? 60 : ms, ...args);
    try {
      await assert.rejects(
        () => installTool("ttimeoutmanifest", { appDir: app, cacheDir: cache }),
        /下载超时（超过 60 秒）/,
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.equal(existsSync(toolDir(app, "ttimeoutmanifest")), false);
    noStagingOrOld(app);
    noCachedPackages(cache);
  });

  await test("清单预检：用安装器装的时候，这四个字段的非法值在装之前就被拒（不碰工具目录 / 缓存）", async () => {
    const badEntry = { ...tTimeoutOk, name: "tbadfield", skill: "cli-tbadfield" };
    const cases = [
      [{ maxTotalBytes: 123 }, /maxTotalBytes/],
      [{ maxEntries: 5 }, /maxEntries/],
      [{ extraPackages: [{ nope: true }] }, /extraPackages/],
      [{ homeSupport: "../escape" }, /homeSupport/],
      [{ downloadTimeoutMs: 1 }, /downloadTimeoutMs/],
    ];
    for (const [fields, pattern] of cases) {
      Object.assign(badEntry, { maxTotalBytes: undefined, maxEntries: undefined, extraPackages: undefined, homeSupport: undefined, downloadTimeoutMs: undefined }, fields);
      if (!CATALOG.some((entry) => entry.name === badEntry.name)) CATALOG.push(badEntry);
      const { app, cache } = freshAppCache(`badfield-${Object.keys(fields)[0]}`);
      await assert.rejects(() => installTool(badEntry.name, { appDir: app, cacheDir: cache }), pattern);
      assert.equal(existsSync(toolDir(app, badEntry.name)), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
    }
  });

  // ── ImageMagick / C# 的真实安装（1.7.2）：全部真实的包走一遍安装器（本机缓存，不联网）──────────────────────────
  // ImageMagick：111 个 .deb + 附件；C#：微软的 SDK 整树 + 两个附加 .deb + 家里的附件。
  // 这两个工具的预留 / 看门狗已定稿（ImageMagick 512 MB / 1.5 GB，C# 768 MB / 2 GB）：测试条目只用来测安装，memoryMb 填 1。本机缓存里缺包就跳过那一条。
  const isElf = (file) => readFileSync(file).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  const listFiles = (at, prefix = "") => (existsSync(at) ? readdirSync(at, { withFileTypes: true }).flatMap((item) =>
    item.isDirectory() ? listFiles(join(at, item.name), `${prefix}${item.name}/`) : [`${prefix}${item.name}`]) : []);
  const engineRoot = join(import.meta.dirname, "..", "engine");

  const magickCatalog = catalogEntry("imagemagick");
  const magickCacheDir = "imagemagick-trixie";
  const magickCached = magickCatalog.packages.every((pkg) => findCachedPackage(magickCacheDir, basename(pkg.file)));
  const tMagick = {
    ...magickCatalog, name: "tmagick", displayName: "测试ImageMagick", skill: "cli-tmagick", memoryMb: 1,
    packages: magickCatalog.packages.map((pkg) => ({ ...pkg, urls: [`${base}/deps-cache/${magickCacheDir}/${basename(pkg.file)}`] })),
  };
  if (magickCached) CATALOG.push(tMagick);
  await test("安装：ImageMagick（外置）用全部 111 个真实 .deb + 附件（本机缓存，不联网）——入口和 Ghostscript 落地并带可执行位、格式模块和 HEIC / AVIF 插件齐、配置模板展开、文件数和字节数对得上", async () => {
    if (!magickCached) {
      console.log("  跳过：本机缓存里没有 ImageMagick 的全部 .deb");
      return;
    }
    const { app, cache } = freshAppCache("imagemagick-real");
    const res = await installTool("tmagick", { appDir: app, cacheDir: cache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(app, "tmagick");
    const realDir = join(realpathSync(join(app, "files", "cli")), "tmagick");
    assert.ok(isElf(join(dir, magickCatalog.executable)), "bin/magick 该是一份真的可执行文件");
    assert.equal(statSync(join(dir, magickCatalog.executable)).mode & 0o111, 0o111, "bin/magick 该可执行");
    assert.ok(isElf(join(dir, "bin", "gs")), "Ghostscript（bin/gs）该落地");
    assert.equal(statSync(join(dir, "bin", "gs")).mode & 0o111, 0o111, "bin/gs 该可执行");
    const coders = listFiles(join(dir, "lib", "ImageMagick-7.1.1", "modules-Q16", "coders"));
    assert.ok(coders.length >= 130, `格式模块只有 ${coders.length} 个`);
    assert.equal(listFiles(join(dir, "lib", "libheif", "plugins")).length, 7, "HEIC / AVIF 的插件该有 7 个");
    for (const name of ["policy.xml", "delegates.xml", "type.xml"]) {
      const text = readFileSync(join(dir, "etc", "ImageMagick-7", name), "utf8");
      assert.equal(/\{(tool|home)\}/.test(text), false, `${name} 的模板占位符没换干净`);
    }
    assert.ok(readFileSync(join(dir, "etc", "ImageMagick-7", "delegates.xml"), "utf8").includes(`${realDir}/bin/gs`), "delegates.xml 里 Ghostscript 该是绝对路径");
    assert.ok(existsSync(join(dir, "etc", "fonts", "fonts.conf")), "缺 etc/fonts/fonts.conf");
    assert.equal(existsSync(join(dir, "etc", "fonts", "fonts.conf.tmpl")), false, "模板本身不该落盘");
    assert.equal(listFiles(join(dir, "locale", "C.UTF-8")).length, 12, "locale/C.UTF-8 该有 12 个文件");
    assert.equal(listFiles(join(dir, "LICENSES")).length, 121, "LICENSES/ 该有 109 个 copyright + 12 个通用许可全文");
    const files = listFiles(dir);
    assert.equal(files.length, 1110, `装好的文件数该是 1110，实际 ${files.length}`);
    const bytes = files.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
    assert.ok(Math.abs(bytes - magickCatalog.installedBytes) / magickCatalog.installedBytes < 0.01, `装好的字节 ${bytes} 和清单的 ${magickCatalog.installedBytes} 差太多`);
    assert.equal(readRegistry(app).tmagick.version, magickCatalog.version);
    noStagingOrOld(app);
    noCachedPackages(cache);
  });

  const dotnetCatalog = catalogEntry("dotnet");
  const dotnetCacheDir = "dotnet-sdk-10.0.405";
  const sdkName = basename(dotnetCatalog.url);
  const dotnetCached = Boolean(findCachedPackage(dotnetCacheDir, sdkName))
    && dotnetCatalog.extraPackages.every((pkg) => findCachedPackage(dotnetCacheDir, basename(pkg.file)));
  const tDotnet = {
    ...dotnetCatalog, name: "tdotnet", displayName: "测试C#", skill: "cli-tdotnet", memoryMb: 1,
    urls: [`${base}/deps-cache/${dotnetCacheDir}/${sdkName}`],
    extraPackages: dotnetCatalog.extraPackages.map((pkg) => ({ ...pkg, urls: [`${base}/deps-cache/${dotnetCacheDir}/${basename(pkg.file)}`] })),
  };
  if (dotnetCached) CATALOG.push(tDotnet);
  await test("安装：C#（外置）用真实的 .NET SDK 整树 + 两个附加 .deb（本机缓存，不联网）——超过 512 MiB 的整树按清单的上限装下、入口 dotnet 可执行、OpenSSL 和 ICU 落到 lib/、家里补上 NuGet 配置且升级时不覆盖", async () => {
    if (!dotnetCached) {
      console.log("  跳过：本机缓存里没有 .NET SDK 或附加的 .deb");
      return;
    }
    const { app, cache } = freshAppCache("dotnet-real");
    const res = await installTool("tdotnet", { appDir: app, cacheDir: cache });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = toolDir(app, "tdotnet");
    assert.ok(isElf(join(dir, "dotnet")), "dotnet 该是一份真的可执行文件");
    assert.equal(statSync(join(dir, "dotnet")).mode & 0o111, 0o111, "dotnet 该可执行");
    for (const name of ["sdk", "shared", "host", "packs", "LICENSE.txt", "ThirdPartyNotices.txt", "SOURCES.txt"]) {
      assert.ok(existsSync(join(dir, name)), `缺 ${name}`);
    }
    for (const pkg of dotnetCatalog.extraPackages) {
      for (const rule of pkg.pick) {
        assert.ok(existsSync(join(dir, rule.dest)), `缺 ${rule.dest}`);
        if (/\.so\.(3|76)$/.test(rule.dest)) assert.equal(statSync(join(dir, rule.dest)).mode & 0o111, 0o111, `${rule.dest} 该可执行`);
      }
    }
    assert.ok(listFiles(dir).length >= 4900, "SDK 的四千九百多个文件该都在");
    // 家里的附件：NuGet 的源配置补上了，内容和引擎包里的一样；新建的文件 0600。
    // 位置是 pad 上实测定的：这版 NuGet 只读 ~/.nuget/NuGet/NuGet.Config（不读 ~/.config/NuGet/）。
    const homeConfig = join(app, "files", "cli-home", "tdotnet", ".nuget", "NuGet", "NuGet.Config");
    assert.ok(existsSync(homeConfig), "家里该有 .nuget/NuGet/NuGet.Config");
    assert.equal(readFileSync(homeConfig, "utf8"), readFileSync(join(engineRoot, "cli", "dotnet-home-support", ".nuget", "NuGet", "NuGet.Config"), "utf8"));
    assert.equal(statSync(homeConfig).mode & 0o777, 0o600);
    // 升级（清单版本变新）时重装：家里已有的 NuGet.Config 一个字节不动。
    const custom = "<configuration><!-- 用户自己的 --></configuration>";
    writeFileSync(homeConfig, custom);
    const upgraded = { ...tDotnet, version: `${tDotnet.version}.1` };
    CATALOG.splice(CATALOG.indexOf(tDotnet), 1, upgraded);
    try {
      const again = await installTool("tdotnet", { appDir: app, cacheDir: cache });
      assert.equal(again.ok, true, JSON.stringify(again));
      assert.equal(readRegistry(app).tdotnet.version, upgraded.version, "升级后注册表该记新版本");
    } finally {
      CATALOG.splice(CATALOG.indexOf(upgraded), 1, tDotnet);
    }
    assert.equal(readFileSync(homeConfig, "utf8"), custom, "升级不该覆盖家里已有的文件");
    noStagingOrOld(app);
    noCachedPackages(cache);
  });

  // ── SQLLine（1.7.4）：files 格式 + extract + requires + 卸载保护 ─────────────────────────────────────
  // 真实安装用本机缓存 ~/.zcode-android/deps-cache/sqlline-maven/ 里的四个 jar（不联网）：
  // 清单的 https 地址经 fetchImpl 转到本地 HTTP 服务器的 /sqlline-cache/<pkg.file>（只读缓存，缺文件就 404）。
  // 缓存里没有就跳过真实安装那几条；requires / 卸载保护 / 清单校验不依赖缓存。
  const sqllineCatalog = catalogEntry("sqlline");
  const sqllineCached = sqllineCatalog.packages.every((pkg) => findSqllineCache(pkg.file));
  const localFetch = (input, init) => {
    const url = new URL(String(input));
    return fetch(`${base}${url.pathname}${url.search}`, init);
  };
  const sqllineTestEntry = (name, overrides = {}) => ({
    ...sqllineCatalog,
    name,
    displayName: `测试${name}`,
    skill: `cli-${name}`,
    memoryMb: 1,
    packages: sqllineCatalog.packages.map((pkg) => ({
      ...pkg,
      urls: [`https://test.local/sqlline-cache/${pkg.file}`],
    })),
    ...overrides,
  });
  const installFakeJdkRecord = (app, { enabled = true, marker = false } = {}) => {
    const dir = toolDir(app, "jdk");
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "java"), "#!/bin/sh\n", { mode: 0o755 });
    const registry = readRegistry(app);
    registry.jdk = {
      name: "jdk",
      version: "21.0.13.1",
      kind: "glibc",
      installedAt: "2026-12-18T00:00:00Z",
      executable: "bin/java",
      sha256: "1".repeat(64),
      enabled,
      mode: "necessary",
      skill: "cli-jdk",
    };
    writeRegistry(app, registry);
    if (marker) setDisabled(app, "jdk", true);
  };

  await test("清单：1.7.5 保留 OCR / LaTeX 两个新工具，版本、依赖、启动方式和体积都钉住；Godot 已撤下", () => {
    assert.equal(catalogEntry("godot"), undefined);

    const ocr = catalogEntry("ocr");
    assert.equal(ocr.displayName, "OCR（外置）");
    assert.equal(ocr.runtime, "python");
    assert.equal(ocr.requires, "python");
    assert.deepEqual(ocr.launch, { mode: "python", program: "bin/python3.13", args: ["-I"], main: "bin/ocr_main.py", defaults: [] });
    assert.equal(ocr.archive, "files");
    assert.equal(ocr.packages.length, 18);
    assert.equal(ocr.downloadBytes, 96993731);
    assert.equal(ocr.installedBytes, 97807232);
    assert.equal(ocr.depsSubdir, "ocr-site");
    assert.deepEqual(ocr.modes, ["necessary", "heavy"]);
    assert.equal(ocr.skill, "cli-ocr");
    assert.ok(ocr.cc.unavailable);

    const latex = catalogEntry("latex");
    assert.equal(latex.displayName, "LaTeX（外置）");
    assert.equal(latex.runtime, "python");
    assert.equal(latex.requires, "python");
    assert.deepEqual(latex.launch, { mode: "python", program: "bin/python3.13", args: ["-I"], main: "bin/latex_main.py", defaults: [] });
    assert.equal(latex.archive, "files");
    assert.equal(latex.packages.length, 8);
    assert.equal(latex.extraPackages.length, 15);
    assert.equal(latex.downloadBytes, 127336340);
    assert.equal(latex.installedBytes, 147734115);
    assert.equal(latex.depsSubdir, "latex-texmf");
    assert.deepEqual(latex.depsEnv, {
      TEXMFROOT: "{deps}/share/texlive",
      TEXMFDIST: "{deps}/share/texlive/texmf-dist",
      TEXMF: "{deps}/share/texlive/texmf-dist",
      TEXMFVAR: "{deps}/var/texmf",
      TEXFORMATS: "{deps}/var/texmf/web2c",
      TEXMFCNF: "{deps}/share/texlive/texmf-dist/web2c",
      FONTCONFIG_FILE: "{deps}/etc/fonts/fonts.conf",
    });
    assert.deepEqual(latex.env, { LC_ALL: "C.UTF-8" });
    assert.equal(latex.skill, "cli-latex");
    assert.ok(latex.cc.unavailable);
  });

  await test("清单校验（1.7.5）：Python 借运行时的 launch 形状；Java / SQLLine 原校验不变", () => {
    const baseEntry = { name: "x", kind: "glibc" };
    for (const name of ["ocr", "latex"]) {
      assert.doesNotThrow(() => validateCatalogEntryFields(catalogEntry(name)), `${name} 的 Python launch 应放行`);
    }
    const launch = catalogEntry("ocr").launch;
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, launch }));
    assert.doesNotThrow(() => validateCatalogEntryFields({
      ...baseEntry,
      launch: { ...launch, args: ["-I", "{tool}/bin/固定参数"] },
    }));
    const bad = [
      ["mode 不认识", { ...launch, mode: "java" }, /launch\.mode/],
      ["args 不是数组", { ...launch, args: "-I" }, /launch\.args/],
      ["args 有空串", { ...launch, args: [""] }, /launch\.args\[0\]/],
      ["args 有空白", { ...launch, args: ["-I 2"] }, /launch\.args\[0\]/],
      ["args 有控制字符", { ...launch, args: ["-I\0"] }, /launch\.args\[0\]/],
      ["args 有不认识的占位符", { ...launch, args: ["{deps}/x"] }, /launch\.args\[0\]/],
      ["main 是绝对路径", { ...launch, main: "/bin/ocr_main.py" }, /launch\.main/],
      ["main 带 ..", { ...launch, main: "../ocr_main.py" }, /launch\.main/],
      ["main 带空白", { ...launch, main: "bin/ocr main.py" }, /launch\.main/],
      ["Python 模式带 jvm", { ...launch, jvm: ["-Dfoo=1"] }, /launch\.jvm/],
      ["Python 模式带非空 classpath", { ...launch, classpath: "lib/a.jar" }, /launch\.classpath/],
      ["Java 模式带 args", { ...catalogEntry("sqlline").launch, args: ["-I"] }, /launch\.args/],
    ];
    for (const [label, value, pattern] of bad) {
      assert.throws(() => validateCatalogEntryFields({ ...baseEntry, launch: value }), pattern, label);
    }
  });

  await test("清单校验（1.7.4）：requires / runtime / launch / archive files / extract / heap 的坏取值都抛错，sqlline 的取值放行", () => {
    const baseEntry = { name: "x", kind: "glibc" };
    assert.doesNotThrow(() => validateCatalogEntryFields(baseEntry));
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, requires: "jdk" }));
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, runtime: "jdk" }));
    assert.doesNotThrow(() => validateCatalogEntryFields(sqllineCatalog));
    for (const field of ["requires", "runtime"]) {
      for (const bad of ["ghost", "", 123, null]) {
        assert.throws(() => validateCatalogEntryFields({ ...baseEntry, [field]: bad }), new RegExp(field), `${field}=${JSON.stringify(bad)}`);
      }
      assert.throws(() => validateCatalogEntryFields({ name: "jdk", kind: "glibc", [field]: "jdk" }), new RegExp(field), `${field} 不能指向自己`);
    }
    const launch = sqllineCatalog.launch;
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, launch }));
    const badLaunches = [
      ["不是对象", "nope", /launch/],
      ["program 绝对路径", { ...launch, program: "/bin/java" }, /launch\.program/],
      ["program 带 ..", { ...launch, program: "../bin/java" }, /launch\.program/],
      ["program 带空字节", { ...launch, program: "bin/\0java" }, /launch\.program/],
      ["jvm 不是数组", { ...launch, jvm: "-Dfoo=1" }, /launch\.jvm/],
      ["jvm 不是 -D 开头", { ...launch, jvm: ["-Xmx256m"] }, /launch\.jvm\[0\]/],
      ["jvm 带空格", { ...launch, jvm: ["-Dfoo=1 2"] }, /launch\.jvm\[0\]/],
      ["classpath 空", { ...launch, classpath: "" }, /launch\.classpath/],
      ["classpath 有 ..", { ...launch, classpath: "lib/a.jar:../b.jar" }, /launch\.classpath/],
      ["classpath 有 *", { ...launch, classpath: "lib/*.jar" }, /launch\.classpath/],
      ["classpath 有空格", { ...launch, classpath: "lib/a b.jar" }, /launch\.classpath/],
      ["classpath 有绝对路径", { ...launch, classpath: "lib/a.jar:/abs.jar" }, /launch\.classpath/],
      ["classpath 空段", { ...launch, classpath: "lib/a.jar::lib/b.jar" }, /launch\.classpath/],
      ["main 不像类名", { ...launch, main: "SqlLine" }, /launch\.main/],
      ["main 多一个点", { ...launch, main: "a..b" }, /launch\.main/],
      ["defaults 不是数组", { ...launch, defaults: "maxWidth=200" }, /launch\.defaults/],
      ["defaults 一项不是两项", { ...launch, defaults: [["maxWidth"]] }, /launch\.defaults\[0\]/],
      ["defaults 名字带数字", { ...launch, defaults: [["maxWidth1", "200"]] }, /launch\.defaults\[0\]\[0\]/],
      ["defaults 名字带连字符", { ...launch, defaults: [["max-width", "200"]] }, /launch\.defaults\[0\]\[0\]/],
      ["defaults 值不是字符串", { ...launch, defaults: [["maxWidth", 200]] }, /launch\.defaults\[0\]\[1\]/],
      ["defaults 值为空", { ...launch, defaults: [["maxWidth", ""]] }, /launch\.defaults\[0\]\[1\]/],
    ];
    for (const [label, bad, pattern] of badLaunches) {
      assert.throws(() => validateCatalogEntryFields({ ...baseEntry, launch: bad }), pattern, label);
    }
    for (const bad of ["256", "-Xmx256m", "0m", "", "256MB", 256, null]) {
      assert.throws(() => validateCatalogEntryFields({ ...baseEntry, heap: bad }), /heap/, `heap=${JSON.stringify(bad)}`);
    }
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...baseEntry, heap: "256m" }));
    const fileEntry = sqllineTestEntry("tvalidfiles");
    assert.doesNotThrow(() => validateCatalogEntryFields(fileEntry));
    const pkgBadCases = [
      ["packages 不是数组", { ...fileEntry, packages: "x" }, /packages/],
      ["packages 空", { ...fileEntry, packages: [] }, /packages/],
      ["packages 一项不是对象", { ...fileEntry, packages: ["x"] }, /packages\[0\]/],
      ["file 空", { ...fileEntry, packages: [{ ...fileEntry.packages[0], file: "" }] }, /packages\[0\]\.file/],
      ["urls 不是数组", { ...fileEntry, packages: [{ ...fileEntry.packages[0], urls: "https://x/y" }] }, /packages\[0\]\.urls/],
      ["urls 空", { ...fileEntry, packages: [{ ...fileEntry.packages[0], urls: [] }] }, /packages\[0\]\.urls/],
      ["urls 不是 https", { ...fileEntry, packages: [{ ...fileEntry.packages[0], urls: ["http://x/y"] }] }, /packages\[0\]\.urls/],
      ["urls 有一项不是字符串", { ...fileEntry, packages: [{ ...fileEntry.packages[0], urls: ["https://x/y", 1] }] }, /packages\[0\]\.urls/],
      ["bytes 0", { ...fileEntry, packages: [{ ...fileEntry.packages[0], bytes: 0 }] }, /packages\[0\]\.bytes/],
      ["bytes 小数", { ...fileEntry, packages: [{ ...fileEntry.packages[0], bytes: 1.5 }] }, /packages\[0\]\.bytes/],
      ["sha256 不对", { ...fileEntry, packages: [{ ...fileEntry.packages[0], sha256: "xyz" }] }, /packages\[0\]\.sha256/],
      ["dest 绝对路径", { ...fileEntry, packages: [{ ...fileEntry.packages[0], dest: "/lib/a.jar" }] }, /packages\[0\]\.dest/],
      ["dest 带 ..", { ...fileEntry, packages: [{ ...fileEntry.packages[0], dest: "../a.jar" }] }, /packages\[0\]\.dest/],
      ["dest 带空字节", { ...fileEntry, packages: [{ ...fileEntry.packages[0], dest: "lib/a\0.jar" }] }, /packages\[0\]\.dest/],
    ];
    for (const [label, bad, pattern] of pkgBadCases) {
      assert.throws(() => validateCatalogEntryFields(bad), pattern, label);
    }
    const ext = sqllineCatalog.extract[0];
    const extractCases = [
      ["extract 不是数组", { ...fileEntry, extract: "x" }, /extract/],
      ["jar 不在 packages", { ...fileEntry, extract: [{ ...ext, jar: "lib/other.jar" }] }, /extract\[0\]\.jar/],
      ["entry 绝对路径", { ...fileEntry, extract: [{ ...ext, entry: "/org/sqlite/x.so" }] }, /extract\[0\]\.entry/],
      ["entry 带 ..", { ...fileEntry, extract: [{ ...ext, entry: "../x.so" }] }, /extract\[0\]\.entry/],
      ["entry 带空字节", { ...fileEntry, extract: [{ ...ext, entry: "org/\0x.so" }] }, /extract\[0\]\.entry/],
      ["dest 绝对路径", { ...fileEntry, extract: [{ ...ext, dest: "/lib/native/x.so" }] }, /extract\[0\]\.dest/],
      ["dest 带 ..", { ...fileEntry, extract: [{ ...ext, dest: "lib/../x.so" }] }, /extract\[0\]\.dest/],
      ["dest 带空字节", { ...fileEntry, extract: [{ ...ext, dest: "lib/n\0x.so" }] }, /extract\[0\]\.dest/],
      ["bytes 不对", { ...fileEntry, extract: [{ ...ext, bytes: 0 }] }, /extract\[0\]\.bytes/],
      ["sha256 不对", { ...fileEntry, extract: [{ ...ext, sha256: "xyz" }] }, /extract\[0\]\.sha256/],
    ];
    for (const [label, bad, pattern] of extractCases) {
      assert.throws(() => validateCatalogEntryFields(bad), pattern, label);
    }
  });

  await test("清单校验（1.7.5）：depsSubdir / depsEnv（含文件型）/ xdgDeps / readDeps / readAppDirs / rssLimitPercent 的正反例", () => {
    const base = { name: "x", kind: "glibc" };
    assert.ok(DEPS_ENV_ALLOWED.includes("R_LIBS_USER") && DEPS_ENV_ALLOWED.includes("TEXMFROOT"));
    assert.deepEqual(DEPS_ENV_FILE_VARS, ["FONTCONFIG_FILE"]);
    assert.deepEqual(READ_DEPS_ALLOWED, ["deps/jdk", "deps/android-sdk"]);
    assert.deepEqual(READ_APP_DIRS_ALLOWED, ["files/build-tools"]);
    assert.doesNotThrow(() => validateCatalogEntryFields({
      ...base,
      depsSubdir: "x-deps",
      depsEnv: {
        PUB_CACHE: "{deps}",
        MAVEN_OPTS: "-Dmaven.repo.local={deps}/m2/repository",
        TEXMFROOT: "{deps}/tex",
        FONTCONFIG_FILE: "{deps}/etc/fonts/fonts.conf",
      },
      xdgDeps: true,
      readDeps: ["deps/jdk", "deps/android-sdk"],
      readAppDirs: ["files/build-tools"],
      rssLimitPercent: 50,
      rssLimitKb: 1234,
    }));
    assert.throws(
      () => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: { FONTCONFIG_FILE: "{deps}" } }),
      /depsEnv/,
      "FONTCONFIG_FILE 是文件型变量，不能指向 {deps} 本身",
    );
    for (const bad of ["", ".", "..", "a/b", "a\\b", "bad name", "x".repeat(64), 1]) {
      assert.throws(() => validateCatalogEntryFields({ ...base, depsSubdir: bad }), /depsSubdir/, `depsSubdir=${JSON.stringify(bad)}`);
    }
    for (const bad of [null, [], "x", {}, { NOPE: "{deps}" }, { PUB_CACHE: "{deps}", HOME: "{deps}" }]) {
      assert.throws(
        () => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: bad }),
        /depsEnv/,
        `depsEnv=${JSON.stringify(bad)}`,
      );
    }
    assert.throws(() => validateCatalogEntryFields({ ...base, depsEnv: { PUB_CACHE: "{deps}" } }), /depsSubdir/);
    for (const value of [
      "{deps}{deps}", "{deps}/../x", "{deps}/a/../../x", "{tool}/x", "{home}/x", "{deps}/{x}", "{deps}/a b",
      "{deps}/a//b", "{deps}/", "-Dmaven.repo.local={deps}/{x}", "x".repeat(600), "a\u0000b", 1,
    ]) {
      assert.throws(
        () => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: { PUB_CACHE: value } }),
        /depsEnv/,
        `depsEnv 值=${JSON.stringify(value)}`,
      );
    }
    assert.throws(
      () => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: { MAVEN_OPTS: "-Xmx1g" } }),
      /MAVEN_OPTS/,
    );
    assert.throws(
      () => validateCatalogEntryFields({
        ...base,
        depsSubdir: "x-deps",
        env: { R_LIBS_USER: "{home}/library" },
        depsEnv: { R_LIBS_USER: "{deps}" },
      }),
      /env/,
    );
    const eight = Object.fromEntries(DEPS_ENV_ALLOWED.slice(0, 8).map((name) => [name, name === "MAVEN_OPTS" ? "-Dmaven.repo.local={deps}/m" : "{deps}"]));
    assert.doesNotThrow(() => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: eight }));
    const nine = { ...eight, TEXMFROOT: "{deps}/tex" };
    assert.throws(() => validateCatalogEntryFields({ ...base, depsSubdir: "x-deps", depsEnv: nine }), /depsEnv/);
    assert.throws(() => validateCatalogEntryFields({ ...base, xdgDeps: "true", depsSubdir: "x" }), /xdgDeps/);
    assert.throws(() => validateCatalogEntryFields({ ...base, xdgDeps: true }), /depsSubdir/);
    for (const bad of [[], "deps/jdk", ["deps/other"], ["deps/jdk", "deps/jdk"], ["deps/jdk", 1]]) {
      assert.throws(() => validateCatalogEntryFields({ ...base, readDeps: bad }), /readDeps/, `readDeps=${JSON.stringify(bad)}`);
    }
    assert.throws(
      () => validateCatalogEntryFields({ ...base, depsSubdir: "deps", readDeps: ["deps/jdk"] }),
      /readDeps/,
      "depsSubdir=deps 会和只读的 readDeps 重叠",
    );
    for (const bad of [[], "files/build-tools", ["files/other"], ["files/build-tools", "files/build-tools"], ["files/build-tools", 1]]) {
      assert.throws(
        () => validateCatalogEntryFields({ ...base, readAppDirs: bad }),
        /readAppDirs/,
        `readAppDirs=${JSON.stringify(bad)}`,
      );
    }
    for (const bad of [0, 101, 1.5, "50", null, true]) {
      assert.throws(() => validateCatalogEntryFields({ ...base, rssLimitPercent: bad }), /rssLimitPercent/, `rssLimitPercent=${JSON.stringify(bad)}`);
    }
    for (const bad of [0, -1, 1.5, "1", true]) {
      assert.throws(() => validateCatalogEntryFields({ ...base, rssLimitKb: bad }), /rssLimitKb/, `rssLimitKb=${JSON.stringify(bad)}`);
    }
  });

  await test("安装（1.7.4）：requires——JDK 没装 / 被停用都报中文原因且什么都不动；JDK 正常时能装", async () => {
    const tReq = {
      name: "trequires",
      displayName: "测试依赖",
      kind: "glibc",
      version: "1.0.0",
      description: "测试",
      archive: "files",
      packages: [
        {
          file: "zip-v1.zip",
          urls: ["https://test.local/zip-v1.zip"],
          sha256: sha(zipPkg),
          bytes: zipPkg.length,
          dest: "lib/x.jar",
        },
      ],
      downloadBytes: zipPkg.length,
      installedBytes: zipPkg.length,
      executable: "lib/x.jar",
      requires: "jdk",
      hasAuth: false,
      skill: "cli-trequires",
      modes: null,
      defaultMode: null,
      memoryMb: 1,
      builds: false,
    };
    CATALOG.push(tReq);
    try {
      const expectRequiresError = (error) =>
        /装「测试依赖」之前，要先在「设置 → CLI」里装好并打开「JDK（外置）」/.test(error.message);
      // JDK 没装。
      let { app, cache } = freshAppCache("requires-missing");
      await assert.rejects(
        () => installTool("trequires", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        (error) => expectRequiresError(error) && /还没装好/.test(error.message),
      );
      assert.equal(existsSync(toolDir(app, "trequires")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), {});
      // JDK 装了但被停用（.disabled 标记）。
      ({ app, cache } = freshAppCache("requires-disabled-marker"));
      installFakeJdkRecord(app, { marker: true });
      const beforeMarker = readRegistry(app);
      await assert.rejects(
        () => installTool("trequires", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        (error) => expectRequiresError(error) && /停用了/.test(error.message),
      );
      assert.equal(existsSync(toolDir(app, "trequires")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), beforeMarker);
      // JDK 装了但注册表 enabled=false（没有标记文件）。
      ({ app, cache } = freshAppCache("requires-disabled-registry"));
      installFakeJdkRecord(app, { enabled: false });
      const beforeRegistry = readRegistry(app);
      await assert.rejects(
        () => installTool("trequires", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        (error) => expectRequiresError(error) && /停用了/.test(error.message),
      );
      assert.equal(existsSync(toolDir(app, "trequires")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), beforeRegistry);
      // JDK 正常：能装，文件 0644、注册表记录对、不留下载包和 staging。
      ({ app, cache } = freshAppCache("requires-ok"));
      installFakeJdkRecord(app);
      const res = await installTool("trequires", { appDir: app, cacheDir: cache, fetchImpl: localFetch });
      assert.equal(res.ok, true, JSON.stringify(res));
      const installedFile = join(toolDir(app, "trequires"), "lib", "x.jar");
      assert.equal(existsSync(installedFile), true);
      assert.equal(readFileSync(installedFile).equals(zipPkg), true);
      assert.equal(statSync(installedFile).mode & 0o777, 0o644);
      assert.equal(readRegistry(app).trequires.executable, "lib/x.jar");
      noStagingOrOld(app);
      noCachedPackages(cache);
    } finally {
      const at = CATALOG.indexOf(tReq);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  });

  await test("卸载保护（1.7.4）：sqlline 装着时卸 jdk 被拒并说清先卸谁；卸掉 sqlline 后能卸", () => {
    const { app } = freshAppCache("remove-guard");
    installFakeJdkRecord(app);
    const sqDir = toolDir(app, "sqlline");
    mkdirSync(join(sqDir, "lib"), { recursive: true });
    writeFileSync(join(sqDir, sqllineCatalog.executable), "jar");
    const registry = readRegistry(app);
    registry.sqlline = {
      name: "sqlline",
      version: sqllineCatalog.version,
      kind: "glibc",
      installedAt: "2026-12-18T00:00:00Z",
      executable: sqllineCatalog.executable,
      sha256: null,
      enabled: true,
      mode: "necessary",
      skill: "cli-sqlline",
    };
    writeRegistry(app, registry);
    assert.throws(
      () => removeTool("jdk", { appDir: app }),
      (error) => /先.*卸载/.test(error.message) && /SQLLine（外置）/.test(error.message) && /JDK（外置）/.test(error.message),
    );
    assert.equal(existsSync(toolDir(app, "jdk")), true, "拒绝后 jdk 目录要完好");
    assert.equal(existsSync(sqDir), true, "拒绝后 sqlline 目录要完好");
    assert.equal("jdk" in readRegistry(app), true, "拒绝后 jdk 的注册表条目要还在");
    // 停用 jdk 不拦（setDisabled 不是卸载）。
    assert.equal(isDisabled(app, "jdk"), false);
    removeTool("sqlline", { appDir: app });
    const removed = removeTool("jdk", { appDir: app });
    assert.equal(removed.ok, true);
    assert.equal(existsSync(toolDir(app, "jdk")), false);
    assert.equal(readRegistry(app).jdk, undefined);
  });

  await test("安装（1.7.4）：sqlline 的空间预检按清单算——下载 19276275 + 装好 20569863 + 100 MB 缓冲，差一个字节都不放行", async () => {
    const { app, cache } = freshAppCache("sqlline-space");
    installFakeJdkRecord(app);
    const need = sqllineCatalog.downloadBytes + sqllineCatalog.installedBytes + 100 * 1024 * 1024;
    await assert.rejects(
      () =>
        installTool("sqlline", {
          appDir: app,
          cacheDir: cache,
          statfsImpl: () => ({ bavail: Math.ceil(need / 4096) - 1, bsize: 4096 }),
        }),
      (error) => /存储空间不够/.test(error.message) && error.message.includes(`安装「SQLLine（外置）」至少需要 ${Math.ceil(need / (1024 * 1024))} MB`),
    );
    assert.equal(existsSync(toolDir(app, "sqlline")), false, "空间不够时不该动工具目录");
    noStagingOrOld(app);
    noCachedPackages(cache);
  });

  await test("安装（1.7.4）：SQLLine（files 格式 + extract + 附件）用真实 jar（本机缓存，不联网）——四个 jar、原生库、许可、注册表、幂等、不降级、卸载干净", async () => {
    if (!sqllineCached) {
      console.log("  跳过：本机缓存里没有 SQLLine 的四个 jar");
      return;
    }
    const tSqlline = sqllineTestEntry("tsqlline");
    CATALOG.push(tSqlline);
    try {
      const { app, cache } = freshAppCache("sqlline-real");
      installFakeJdkRecord(app);
      const events = [];
      const res = await installTool("tsqlline", {
        appDir: app,
        cacheDir: cache,
        fetchImpl: localFetch,
        onProgress: (event) => events.push(event),
      });
      assert.equal(res.ok, true, JSON.stringify(res));
      const dir = toolDir(app, "tsqlline");
      for (const pkg of sqllineCatalog.packages) {
        const file = join(dir, pkg.dest);
        assert.ok(existsSync(file), `缺 ${pkg.dest}`);
        const bytes = readFileSync(file);
        assert.equal(bytes.length, pkg.bytes, `${pkg.dest} 字节数不对`);
        assert.equal(sha(bytes), pkg.sha256, `${pkg.dest} sha256 不对`);
        assert.equal(statSync(file).mode & 0o777, 0o644, `${pkg.dest} 应当是 0644`);
      }
      const extract = sqllineCatalog.extract[0];
      const nativeFile = join(dir, extract.dest);
      assert.ok(existsSync(nativeFile), `缺 ${extract.dest}`);
      const nativeBytes = readFileSync(nativeFile);
      assert.equal(nativeBytes.length, extract.bytes, "原生库字节数不对");
      assert.equal(sha(nativeBytes), extract.sha256, "原生库 sha256 不对");
      assert.equal(statSync(nativeFile).mode & 0o777, 0o644, "原生库应当是 0644");
      for (const rel of [
        "SOURCES.txt",
        "LICENSES/sqlline-LICENSE",
        "LICENSES/sqlline-NOTICE",
        "LICENSES/jline-LICENSE.txt",
        "LICENSES/jna-LICENSE",
        "LICENSES/jna-AL2.0",
        "LICENSES/jna-LGPL2.1",
        "LICENSES/jansi-LICENSE",
        "LICENSES/sqlite-jdbc-LICENSE",
        "LICENSES/sqlite-jdbc-LICENSE.zentus",
        "LICENSES/mysql-connector-j-LICENSE",
        "LICENSES/postgresql-LICENSE",
        "LICENSES/postgresql-LICENSE-ongres-scram-client-3.2",
        "LICENSES/postgresql-LICENSE-ongres-scram-common-3.2",
        "LICENSES/postgresql-LICENSE-ongres-saslprep-2.2",
        "LICENSES/postgresql-LICENSE-ongres-stringprep-2.2",
      ]) {
        assert.ok(existsSync(join(dir, rel)), `缺附件 ${rel}`);
      }
      const files = listFiles(dir);
      assert.equal(files.length, 21, `装好的文件数该是 21（4 个 jar + 原生库 + 16 个附件），实际 ${files.length}`);
      const totalBytes = files.reduce((sum, rel) => sum + statSync(join(dir, rel)).size, 0);
      assert.equal(totalBytes, sqllineCatalog.installedBytes, "装好的字节数和清单的 installedBytes 对不上");
      assert.equal(totalBytes, sqllineTestEntry("x").installedBytes);
      // 注册表：executable 是标记文件；版本、kind、开关、档位、技能都对。
      const record = readRegistry(app).tsqlline;
      assert.equal(record.version, sqllineCatalog.version);
      assert.equal(record.kind, "glibc");
      assert.equal(record.executable, sqllineCatalog.executable);
      assert.equal(record.enabled, true);
      assert.equal(record.mode, "necessary");
      assert.equal(record.skill, "cli-tsqlline");
      // 进度上报：total 是各文件的下载字节之和（= SQLLINE_DOWNLOAD_BYTES）。
      const totalDownload = sqllineCatalog.packages.reduce((sum, pkg) => sum + pkg.bytes, 0);
      assert.equal(totalDownload, sqllineCatalog.downloadBytes);
      const downloads = events.filter((event) => event.phase === "download");
      assert.ok(downloads.length >= 4, `下载进度事件太少：${downloads.length}`);
      assert.ok(downloads.every((event) => event.total === totalDownload), "下载进度的 total 不对");
      assert.equal(downloads[downloads.length - 1].received, totalDownload);
      const last = events[events.length - 1];
      assert.equal(last.phase, "done");
      assert.equal(last.received, totalDownload);
      assert.equal(last.total, totalDownload);
      // 幂等；不留下载包和 staging。
      const again = await installTool("tsqlline", { appDir: app, cacheDir: cache, fetchImpl: localFetch });
      assert.equal(again.already, true);
      noStagingOrOld(app);
      noCachedPackages(cache);
      // 升级（清单版本变新）：原子换新、注册表记新版本；清单变旧不降级。
      const savedVersion = tSqlline.version;
      try {
        tSqlline.version = "1.12.0.1";
        const upgraded = await installTool("tsqlline", { appDir: app, cacheDir: cache, fetchImpl: localFetch });
        assert.equal(upgraded.updated, true);
        assert.equal(upgraded.from, savedVersion);
        assert.equal(upgraded.to, "1.12.0.1");
        assert.equal(readRegistry(app).tsqlline.version, "1.12.0.1");
        assert.equal(existsSync(join(dir, sqllineCatalog.executable)), true, "升级后标记文件还在");
        noStagingOrOld(app);
        noCachedPackages(cache);
        tSqlline.version = savedVersion;
        const older = await installTool("tsqlline", { appDir: app, cacheDir: cache, fetchImpl: localFetch });
        assert.equal(older.catalogOlder, true);
        assert.equal(readRegistry(app).tsqlline.version, "1.12.0.1");
      } finally {
        tSqlline.version = savedVersion;
      }
      // 卸载保护 + 卸载干净（只删 sqlline 自己的目录、家、注册表条目，jdk 不动）。
      assert.throws(() => removeTool("jdk", { appDir: app }), /先.*卸载/);
      removeTool("tsqlline", { appDir: app });
      assert.equal(existsSync(dir), false);
      assert.equal(existsSync(homeDir(app, "tsqlline")), false);
      assert.equal(readRegistry(app).tsqlline, undefined);
      assert.equal(existsSync(toolDir(app, "jdk")), true, "卸 sqlline 不该动 jdk");
      noStagingOrOld(app);
      noCachedPackages(cache);
    } finally {
      const at = CATALOG.indexOf(tSqlline);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  });

  await test("安装（1.7.4）：files 格式某个文件 sha256 不对时整次失败回滚；extract 的条目不存在 / 校验值不对时失败回滚", async () => {
    if (!sqllineCached) {
      console.log("  跳过：本机缓存里没有 SQLLine 的四个 jar");
      return;
    }
    const tBadSha = sqllineTestEntry("tsqllinebadsha", {
      packages: sqllineCatalog.packages.map((pkg, index) => ({
        ...pkg,
        urls: [`https://test.local/sqlline-cache/${pkg.file}`],
        ...(index === sqllineCatalog.packages.length - 1 ? { sha256: "0".repeat(64) } : {}),
      })),
    });
    const tBadExtract = sqllineTestEntry("tsqllinebadextract", {
      extract: [{ ...sqllineCatalog.extract[0], entry: "org/sqlite/native/Linux/aarch64/not-here.so" }],
    });
    const tBadExtractSha = sqllineTestEntry("tsqllinebadextractsha", {
      extract: [{ ...sqllineCatalog.extract[0], sha256: "0".repeat(64) }],
    });
    CATALOG.push(tBadSha, tBadExtract, tBadExtractSha);
    try {
      let { app, cache } = freshAppCache("sqlline-bad-sha");
      installFakeJdkRecord(app);
      const beforeSha = readRegistry(app);
      await assert.rejects(
        () => installTool("tsqllinebadsha", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        /校验值对不上/,
      );
      assert.equal(existsSync(toolDir(app, "tsqllinebadsha")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), beforeSha);
      ({ app, cache } = freshAppCache("sqlline-bad-extract"));
      installFakeJdkRecord(app);
      const beforeExtract = readRegistry(app);
      await assert.rejects(
        () => installTool("tsqllinebadextract", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        /安装包「lib\/sqlite-jdbc-3.55.0.0.jar」里没有 org\/sqlite\/native\/Linux\/aarch64\/not-here\.so/,
      );
      assert.equal(existsSync(toolDir(app, "tsqllinebadextract")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), beforeExtract);
      ({ app, cache } = freshAppCache("sqlline-bad-extract-sha"));
      installFakeJdkRecord(app);
      const beforeExtractSha = readRegistry(app);
      await assert.rejects(
        () => installTool("tsqllinebadextractsha", { appDir: app, cacheDir: cache, fetchImpl: localFetch }),
        /取出的 org\/sqlite\/native\/Linux\/aarch64\/libsqlitejdbc\.so 校验值对不上/,
      );
      assert.equal(existsSync(toolDir(app, "tsqllinebadextractsha")), false);
      noStagingOrOld(app);
      noCachedPackages(cache);
      assert.deepEqual(readRegistry(app), beforeExtractSha);
    } finally {
      for (const entry of [tBadSha, tBadExtract, tBadExtractSha]) {
        const at = CATALOG.indexOf(entry);
        if (at >= 0) CATALOG.splice(at, 1);
      }
    }
  });
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} / ${passed + skipped} 项`);
  process.exit(1);
}
if (skipped > 0) console.log(`\n通过 ${passed} 项，跳过 ${skipped} 项`);
else console.log(`\n全部通过：${passed} 项`);
