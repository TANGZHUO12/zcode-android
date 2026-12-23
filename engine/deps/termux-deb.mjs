// 把 Termux 官方仓库的 openjdk-17 `.deb` 在手机里（或开发机上）转换成 App 能用的项目级 JDK。
//
// 为什么要有这一步：Termux 的包是给 `/data/data/com.termux/files/usr` 这个固定前缀编的，ELF 的
// RUNPATH 里写死了 4 段绝对路径，`lib/security/cacerts` 是指向这个前缀的绝对符号链接，
// 而且它依赖的 `libandroid-spawn.so` 只按 4KB 对齐（16KB 页的手机加载不了）。
// 这些都不能靠「下载后直接解压」解决，所以按固定步骤转换一遍。逻辑和电脑上的
// tools/build-jdk-package.py 一一对应（那是同一套转换的参考实现）：
//
//   1) 解 .deb：自己按字节切 ar 归档，拿出 data.tar.xz；xz/tar 用的是 App PATH 里的命令行工具
//   2) 按白名单挑出最小可用集（bin/conf/lib/legal，去掉 jmods/demo/include/man/etc）
//   3) 原地改 ELF 的 RUNPATH：只能改短、补 \0，文件大小和段布局不变
//   4) 把 cacerts 从绝对符号链接换成 ca-certificates-java 里的真实文件
//   5) 把 libandroid-spawn.so 换成随安装包带的 16KB 对齐的重新编译版
//
// 下载来的包是不可信数据：这里只解包和静态读字节，不执行里面任何程序。
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, sep } from "node:path";

// ── 固定清单（和 tools/build-jdk-package.py 的规则一致）────────────────────────

/** .deb 里 JDK 的根目录（Termux 前缀 + 包布局）。 */
export const TERMUX_JDK_ROOT = "data/data/com.termux/files/usr/lib/jvm/java-17-openjdk";

/** 只保留跑 java/javac/jar/keytool（以及 Kotlin/Gradle 这种纯 JVM 工具）要用的东西。 */
export const KEEP = {
  bin: ["java", "javac", "jar", "keytool"],
  confFiles: [
    "conf/logging.properties",
    "conf/net.properties",
    "conf/management/jmxremote.access",
    "conf/management/jmxremote.password.template",
    "conf/management/management.properties",
    "conf/security/java.security",
    "conf/security/java.policy",
    "conf/sdp/sdp.conf.template",
  ],
  confTrees: ["conf/security/policy"],
  // libinstrument 是 -javaagent 用的 instrument 代理：Gradle 的每个构建 JVM 都要它（gradle-instrumentation-agent.jar），
  // 1.6.4 以前漏了它，Gradle 一起步就报 "Could not find agent library instrument"（2026-12-11 查清）。
  libSo: [
    "libattach",
    "libawt",
    "libawt_headless",
    "libdt_socket",
    "libextnet",
    "libinstrument",
    "libj2gss",
    "libj2pkcs11",
    "libjaas",
    "libjdwp",
    "libjava",
    "libjimage",
    "libjli",
    "libmanagement",
    "libmanagement_agent",
    "libmanagement_ext",
    "libmlib_image",
    "libnet",
    "libnio",
    "libprefs",
    "librmi",
    "libsctp",
    "libsyslookup",
    "libverify",
    "libzip",
  ],
  libFiles: [
    "lib/classlist",
    "lib/ct.sym",
    "lib/jrt-fs.jar",
    "lib/jspawnhelper",
    "lib/jvm.cfg",
    "lib/modules",
    "lib/server/libjvm.so",
    "lib/tzdb.dat",
  ],
  libTrees: ["lib/jfr"],
  libSecurity: ["lib/security/blocked.certs", "lib/security/default.policy", "lib/security/public_suffix_list.dat"],
  legal: "legal",
  release: "release",
};

/** 三个 Termux 库的 RUNPATH 只需要 $ORIGIN；JDK 自己的库要能同时找到 lib/ 和 lib/server/。 */
export const RUNPATH = {
  libjvm: "$ORIGIN:$ORIGIN/..",
  jdkLib: "$ORIGIN:$ORIGIN/server",
  termuxLib: "$ORIGIN",
  jspawnhelper: "$ORIGIN",
  bin: "$ORIGIN:$ORIGIN/../lib",
};

const TERMUX_LIBS = new Set(["libz.so.1", "libandroid-shmem.so", "libandroid-spawn.so"]);
/** 必须从这个包的真实文件换掉（源包里它是指向 Termux 前缀的绝对符号链接）。 */
export const CACERTS = { target: "lib/security/cacerts", magic: 0xfeedfeed, minBytes: 100_000 };

/**
 * 1.6.5 起 JDK 多带的这一件：Gradle 的构建 JVM 起步就要加载 instrument 代理。
 *
 * 1.6.4 装过的 JDK 里没有它，而重装 JDK 要再下 92MB。所以 repairFiles 里记着它的包内路径、大小和两个 sha256：
 * 缺了就只从同一个 .deb 里解出这一个文件、按转换流程改完 RUNPATH 补进现有 JDK（见 project-deps.mjs 的
 * repairDependencyFiles）。两个哈希的分工：
 *   memberSha256  包里的原文件（解出来先核这个，确认拿到的是同一份）
 *   sha256        改完 RUNPATH 之后（JDK 里应该是这个；大小不变，原地改写）
 */
export const INSTRUMENT = {
  target: "lib/libinstrument.so",
  member: "lib/libinstrument.so",
  bytes: 43808,
  memberSha256: "5111c60f4731afc31bfd0ea6e9106d8bf67dcc05764de60ae27b0f6b0dc6d649",
  sha256: "cbc2afb457349b4a81aff7424625ef6cfce30a1849bd1705a9e24d2df76d98ec",
  runpath: RUNPATH.jdkLib,
};

/** 受控 JDB 目标 JVM 用的 JDWP 代理：libdt_socket 与 JDI 原本就在包内，只补回 libjdwp.so。 */
export const JDWP = {
  target: "lib/libjdwp.so",
  member: "lib/libjdwp.so",
  bytes: 254352,
  memberSha256: "176b2a2f43238d2854a2925a60d21a57301a4cb933116ec3a52fc2fbd25907e4",
  sha256: "fdfdfdb86f8eec6b5596e26875cf3ad856675583d585f4811b867b21cf70b6b5",
  runpath: RUNPATH.jdkLib,
};

// ── ELF：只读文件头和程序头，找到 dynamic 段里的 RUNPATH/RPATH ─────────────────

const PT_LOAD = 1;
const PT_DYNAMIC = 2;
const DT_NULL = 0;
const DT_STRTAB = 5;
const DT_STRSZ = 10;
const DT_RPATH = 15;
const DT_RUNPATH = 29;
const EM_AARCH64 = 183;

function elfHeader(data) {
  if (!Buffer.isBuffer(data) || data.length < 64) throw new Error("不是 ELF（文件太小）");
  if (data[0] !== 0x7f || data[1] !== 0x45 || data[2] !== 0x4c || data[3] !== 0x46) throw new Error("不是 ELF（魔数不对）");
  if (data[4] !== 2 || data[5] !== 1) throw new Error("不是 ELF64 小端（这个转换只处理 aarch64 的安卓库）");
  const phoff = Number(data.readBigUInt64LE(0x20));
  const phentsize = data.readUInt16LE(0x36);
  const phnum = data.readUInt16LE(0x38);
  if (phentsize < 56 || phnum === 0 || phoff + phentsize * phnum > data.length) throw new Error("ELF 的程序头表坏了");
  const segments = [];
  for (let index = 0; index < phnum; index += 1) {
    const at = phoff + index * phentsize;
    segments.push({
      type: data.readUInt32LE(at),
      offset: Number(data.readBigUInt64LE(at + 8)),
      vaddr: Number(data.readBigUInt64LE(at + 16)),
      filesz: Number(data.readBigUInt64LE(at + 32)),
      memsz: Number(data.readBigUInt64LE(at + 40)),
      align: Number(data.readBigUInt64LE(at + 48)),
    });
  }
  return { segments, machine: data.readUInt16LE(0x12) };
}

/** 虚拟地址 → 文件偏移（用 PT_LOAD 的映射关系算）。 */
function vaddrToOffset(segments, vaddr) {
  for (const segment of segments) {
    if (segment.type !== PT_LOAD) continue;
    if (vaddr >= segment.vaddr && vaddr < segment.vaddr + segment.filesz) return segment.offset + (vaddr - segment.vaddr);
  }
  throw new Error(`ELF 里的地址 0x${vaddr.toString(16)} 不在任何可加载段里`);
}

/** 读出 ELF 的 RUNPATH / RPATH（可能多个；没有就返回空数组）。只读，不改字节。 */
export function readRunpath(data) {
  const { segments } = elfHeader(data);
  const dynamic = segments.find((segment) => segment.type === PT_DYNAMIC);
  if (!dynamic) return [];
  const values = new Map();
  const entries = [];
  for (let at = dynamic.offset; at + 16 <= dynamic.offset + dynamic.filesz; at += 16) {
    const tag = Number(data.readBigInt64LE(at));
    const value = Number(data.readBigUInt64LE(at + 8));
    if (tag === DT_NULL) break;
    if (tag === DT_STRTAB) values.set("strtab", value);
    else if (tag === DT_STRSZ) values.set("strsz", value);
    else if (tag === DT_RUNPATH || tag === DT_RPATH) entries.push(value);
  }
  if (entries.length === 0) return [];
  if (!values.has("strtab")) throw new Error("ELF 有 RUNPATH，但找不到字符串表");
  const strtab = vaddrToOffset(segments, values.get("strtab"));
  const strsz = values.get("strsz") ?? 0;
  return entries.map((offset) => {
    if (offset >= strsz) throw new Error("ELF 的 RUNPATH 指向字符串表外面");
    let end = data.indexOf(0, strtab + offset);
    if (end < 0 || (strsz > 0 && end > strtab + strsz)) end = strtab + strsz;
    return data.subarray(strtab + offset, end).toString("utf8");
  });
}

/** LOAD 段的对齐值（16KB 页要求每个都 >= 0x4000）。 */
export function readLoadAligns(data) {
  const { segments } = elfHeader(data);
  return segments.filter((segment) => segment.type === PT_LOAD).map((segment) => segment.align);
}

export function elfMachine(data) {
  return elfHeader(data).machine;
}

/**
 * 原地改写 ELF 的 DT_RUNPATH / DT_RPATH：新串写进原字符串表位置，剩余补 \0。
 * 只允许改成不更长的串（更长的会覆盖到后面的字符串）；文件大小、段布局都不变。
 * 返回 { data（新 Buffer）, changes: [{ old, new }] }；没改时 data 是原 Buffer。
 */
export function patchRunpath(data, newValue) {
  const { segments } = elfHeader(data);
  const dynamic = segments.find((segment) => segment.type === PT_DYNAMIC);
  if (!dynamic) return { data, changes: [] };
  const values = new Map();
  const entries = [];
  for (let at = dynamic.offset; at + 16 <= dynamic.offset + dynamic.filesz; at += 16) {
    const tag = Number(data.readBigInt64LE(at));
    const value = Number(data.readBigUInt64LE(at + 8));
    if (tag === DT_NULL) break;
    if (tag === DT_STRTAB) values.set("strtab", value);
    else if (tag === DT_STRSZ) values.set("strsz", value);
    else if (tag === DT_RUNPATH || tag === DT_RPATH) entries.push(value);
  }
  if (entries.length === 0) return { data, changes: [] };
  if (!values.has("strtab")) throw new Error("ELF 有 RUNPATH，但找不到字符串表");
  const strtab = vaddrToOffset(segments, values.get("strtab"));
  const strsz = values.get("strsz") ?? 0;
  const encoded = Buffer.from(newValue, "utf8");
  const changed = [];
  let output = data;
  for (const offset of entries) {
    if (offset >= strsz) throw new Error("ELF 的 RUNPATH 指向字符串表外面");
    let end = data.indexOf(0, strtab + offset);
    if (end < 0 || (strsz > 0 && end > strtab + strsz)) throw new Error("ELF 的 RUNPATH 没有结尾的 \\0");
    const old = data.subarray(strtab + offset, end);
    if (old.equals(encoded)) continue;
    if (encoded.length > old.length) {
      throw new Error(`RUNPATH 放不下：原来是 ${JSON.stringify(old.toString("utf8"))}（${old.length} 字节），新的是 ${JSON.stringify(newValue)}（${encoded.length} 字节）；只能改短`);
    }
    if (output === data) output = Buffer.from(data);
    const start = strtab + offset;
    encoded.copy(output, start);
    output.fill(0, start + encoded.length, start + old.length);
    changed.push({ old: old.toString("utf8"), new: newValue });
  }
  return { data: output, changes: changed };
}

// ── ar / tar / xz：解 .deb，不执行里面的东西 ──────────────────────────────────

const AR_MAGIC = Buffer.from("!<arch>\n");
const AR_HEADER = 60;
const MAX_LONG_NAMES = 1024 * 1024;

/** 从 .deb（ar 归档）里切出一个成员写到 [target]。自己按字节切，不依赖系统的 ar。 */
export function extractArMember(debPath, wanted, target) {
  const fd = openSync(debPath, "r");
  try {
    const magic = Buffer.alloc(AR_MAGIC.length);
    if (readExact(fd, magic) !== magic.length || !magic.equals(AR_MAGIC)) throw new Error(`${debPath} 不是 ar 归档（.deb 的开头不对）`);
    let longNames = Buffer.alloc(0);
    let offset = AR_MAGIC.length;
    for (;;) {
      const header = Buffer.alloc(AR_HEADER);
      const got = readExact(fd, header);
      if (got === 0) break;
      if (got !== AR_HEADER || header.subarray(58, 60).toString("ascii") !== "`\n") throw new Error(`${debPath} 的 ar 头坏了（偏移 ${offset}）`);
      const rawName = header.subarray(0, 16).toString("ascii").trim();
      const sizeText = header.subarray(48, 58).toString("ascii").trim();
      const size = Number.parseInt(sizeText, 10);
      if (!Number.isFinite(size) || size < 0) throw new Error(`${debPath} 的 ar 成员大小读不出来：${JSON.stringify(sizeText)}`);
      offset += AR_HEADER;
      if (rawName === "//") {
        if (size > MAX_LONG_NAMES) throw new Error(`${debPath} 的长文件名表太大（${size} 字节）`);
        longNames = Buffer.alloc(size);
        if (readExact(fd, longNames) !== size) throw new Error(`${debPath} 的长文件名表被截断了`);
        offset += size + (size & 1);
        continue;
      }
      let name = rawName.replace(/\/+$/, "");
      if (/^\/\d+$/.test(rawName)) {
        const start = Number(rawName.slice(1));
        let end = longNames.indexOf(Buffer.from("/\n"), start);
        if (end < 0) end = longNames.indexOf(0x0a, start);
        if (end < 0) end = longNames.length;
        name = longNames.subarray(start, end).toString("ascii");
      }
      if (name === wanted) {
        mkdirSync(dirname(target), { recursive: true });
        const out = openSync(target, "w");
        try {
          let remaining = size;
          const chunk = Buffer.alloc(Math.min(1 << 20, Math.max(size, 1)));
          while (remaining > 0) {
            const want = Math.min(chunk.length, remaining);
            const read = readExact(fd, chunk, want);
            if (read === 0) throw new Error(`${debPath} 里的 ${wanted} 被截断了`);
            writeSync(out, chunk, 0, read);
            remaining -= read;
          }
        } finally {
          closeSync(out);
        }
        return target;
      }
      offset += size + (size & 1);
      skip(fd, size + (size & 1));
    }
    throw new Error(`${debPath} 里没有 ${wanted}`);
  } finally {
    closeSync(fd);
  }
}

function readExact(fd, buffer, length = buffer.length) {
  let done = 0;
  while (done < length) {
    const read = readSync(fd, buffer, done, length - done, null);
    if (read === 0) break;
    done += read;
  }
  return done;
}

function skip(fd, bytes) {
  if (bytes <= 0) return;
  // 没有 lseek 绑定；用一个固定大小的缓冲读掉，成员都不大（最大的 data.tar.xz 在 wanted 分支里已经被带走）。
  const scratch = Buffer.alloc(Math.min(bytes, 1 << 20));
  let remaining = bytes;
  while (remaining > 0) {
    const want = Math.min(scratch.length, remaining);
    const read = readExact(fd, scratch, want);
    if (read === 0) throw new Error("ar 归档被截断了");
    remaining -= read;
  }
}

function runTool(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) {
    if (result.error.code === "ENOENT") throw new Error(`找不到命令 ${command}（App 的 PATH 里应该有它；手机上是 files/bin/${command} 或系统 toybox）`);
    throw new Error(`运行 ${command} 失败：${result.error.message}`);
  }
  if (result.status !== 0) {
    const tail = `${result.stderr || result.stdout || ""}`.trim().split("\n").slice(-6).join("\n");
    throw new Error(`${command} 退出码 ${result.status}${tail ? `：\n${tail}` : ""}`);
  }
  return result.stdout || "";
}

/**
 * 校验 tar 的条目名：只接受相对路径、不许有「..」。下载来的包不能信任。
 *
 * 注意：`tar -t` 对符号链接/硬链接会打印成「名字 -> 目标」。目标里带 `..` 是**正常的**（Termux 的 JDK 里
 * `share/doc/openjdk-17/copyright -> ../../../LICENSES/GPL-2.0.txt` 就是这样），而且我们只拷白名单里的文件，
 * 不会去跟这个链接。所以这里只看箭头前面的**条目名**；链接目标等真正拷文件时由 `inside()` 判断有没有跑出去。
 * （2026-12-09 真机：只按整行检查，把这条正常的链接当成「..」拒绝，整个 JDK 转换失败。）
 */
export function checkTarEntries(listing, where) {
  for (const line of listing.split("\n")) {
    let name = line.trim();
    if (!name) continue;
    const arrow = name.indexOf(" -> ");
    if (arrow >= 0) name = name.slice(0, arrow).trim();
    while (name.startsWith("./")) name = name.slice(2);
    if (!name || name === ".") continue;
    if (name.startsWith("/")) throw new Error(`${where} 里有绝对路径：${line}`);
    if (name.split("/").includes("..")) throw new Error(`${where} 里有「..」：${line}`);
    if (name.includes("\0")) throw new Error(`${where} 里有不合法的文件名`);
  }
}

function xzToFile(archive, target) {
  const out = openSync(target, "w");
  try {
    runTool("xz", ["-dc", archive], { stdio: ["ignore", out, "pipe"] });
  } finally {
    closeSync(out);
  }
}

function tarMode(archive, targetDir) {
  // 先试 tar 自己解 xz（GNU/bsdtar 都支持 -J）；不行就退回两步：xz -dc → tar -xf。
  try {
    const listing = runTool("tar", ["-tJf", archive]);
    return { listing, extract: () => runTool("tar", ["-xJf", archive, "-C", targetDir]) };
  } catch {
    const plain = `${archive}.plain`;
    xzToFile(archive, plain);
    const listing = runTool("tar", ["-tf", plain]);
    return { listing, extract: () => runTool("tar", ["-xf", plain, "-C", targetDir]) };
  }
}

/** 解 .deb 到一个目录。返回解开的根目录。 */
export function unpackDeb(debPath, workDir) {
  mkdirSync(workDir, { recursive: true });
  const dataTarXz = join(workDir, "data.tar.xz");
  extractArMember(debPath, "data.tar.xz", dataTarXz);
  const root = join(workDir, "root");
  mkdirSync(root, { recursive: true });
  const mode = tarMode(dataTarXz, root);
  checkTarEntries(mode.listing, `${debPath} 的 data.tar.xz`);
  mode.extract();
  const entries = readdirSync(root);
  if (entries.length === 0) throw new Error(`${debPath} 解开之后是空的`);
  return root;
}

/**
 * 只从 .deb 里解出**一个**文件（老项目补 lib/libinstrument.so 用的）：解 data.tar.xz → 列出条目 → 只解那一条。
 * 整条 xz 流还是要过一遍（xz 不能随机访问），但只往盘上写这一个文件；调用方负责删掉 [workDir]。
 * [wanted] 是包内路径的后半段（比如 lib/libinstrument.so），条目名带 ./ 前缀也认。
 */
export function extractDebMember(debPath, wanted, target, workDir) {
  mkdirSync(workDir, { recursive: true });
  const dataTar = join(workDir, "data.tar.xz");
  extractArMember(debPath, "data.tar.xz", dataTar);
  let archive = dataTar;
  let listing;
  try {
    listing = runTool("tar", ["-tJf", archive]);
  } catch {
    const plain = `${archive}.plain`;
    xzToFile(archive, plain);
    archive = plain;
    listing = runTool("tar", ["-tf", archive]);
  }
  checkTarEntries(listing, `${debPath} 的 data.tar.xz`);
  const entry = listing
    .split("\n")
    .map((line) => line.trim().split(" -> ")[0])
    .find((name) => {
      const clean = name.replace(/^\.\//, "");
      return clean === wanted || clean.endsWith(`/${wanted}`);
    });
  if (!entry) throw new Error(`${debPath} 里没有 ${wanted}`);
  const out = join(workDir, "one");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // 条目名原样交给 tar：它可能带 ./ 前缀，去掉就匹配不上了。
  runTool("tar", [archive.endsWith(".plain") ? "-xf" : "-xJf", archive, "-C", out, entry]);
  const extracted = join(out, entry.replace(/^\.\//, ""));
  if (!existsSync(extracted)) throw new Error(`${debPath} 里的 ${wanted} 没解出来（tar 的写法变了？）`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(extracted, target);
  return target;
}

// ── 白名单：只把需要的文件拷进 staging ──────────────────────────────────────

function inside(root, path, where) {
  const realRoot = realpathSync(root);
  const real = realpathSync(path);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error(`${where} 的符号链接跑到源包外面了：${path} → ${real}`);
  return real;
}

function copyOne(root, stage, relative, mode = 0o644) {
  const source = join(root, relative);
  if (!existsSync(source)) throw new Error(`源包里缺少 ${relative}`);
  const real = inside(root, source, relative);
  const target = join(stage, relative);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(real, target);
  chmodSafe(target, mode);
}

function copyTree(root, stage, relative, mode = 0o644) {
  const base = join(root, relative);
  if (!existsSync(base)) throw new Error(`源包里缺少 ${relative}/`);
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() || entry.isSymbolicLink()) {
        const real = inside(root, path, path.slice(root.length + 1));
        const target = join(stage, path.slice(root.length + 1));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(real, target);
        chmodSafe(target, mode);
      }
    }
  };
  walk(base);
}

function chmodSafe(path, mode) {
  try {
    chmodSync(path, mode);
  } catch {
    // 安卓应用数据目录里 chmod 有时不让改；文件内容对就行（本来也不执行 bin/*）。
  }
}

export function fileSha256(path) {
  const hash = createHash("sha256");
  return new Promise((done, fail) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", fail);
    stream.on("end", () => done(hash.digest("hex")));
  });
}

export function fileSha256Sync(path) {
  const hash = createHash("sha256");
  const data = readFileSync(path);
  hash.update(data);
  return hash.digest("hex");
}

function assertExtra(extra, path, log) {
  const size = statSync(path).size;
  if (extra.bytes != null && size !== extra.bytes) throw new Error(`${extra.name || extra.target} 的大小不对：拿到 ${size} 字节，清单里是 ${extra.bytes}`);
  if (extra.sha256) {
    const actual = fileSha256Sync(path);
    if (actual !== extra.sha256) throw new Error(`${extra.name || extra.target} 的 sha256 不对：拿到 ${actual}，清单里是 ${extra.sha256}`);
  }
  if (log) log(`    ${extra.target}：${size} 字节`);
}

/** 按白名单把解开的 JDK 组装成最小集。[extras] 是已经解出来的依赖文件。 */
export function stageJdk(jdkRoot, stage, extras, log = () => {}) {
  const copied = [];
  for (const name of KEEP.bin) copied.push(`bin/${name}`);
  for (const relative of KEEP.confFiles) copied.push(relative);
  for (const name of KEEP.libSo) copied.push(`lib/${name}.so`);
  for (const relative of KEEP.libFiles) copied.push(relative);
  for (const relative of KEEP.libSecurity) copied.push(relative);
  copied.push(KEEP.release);

  for (const relative of copied) {
    const mode = relative.startsWith("bin/") || relative === "lib/jspawnhelper" ? 0o755 : 0o644;
    copyOne(jdkRoot, stage, relative, mode);
  }
  for (const tree of [...KEEP.confTrees, ...KEEP.libTrees, KEEP.legal]) copyTree(jdkRoot, stage, tree);

  // 依赖包里的文件（zlib / libandroid-shmem / cacerts），每个都再核一次 sha256。
  for (const extra of extras) {
    assertExtra(extra, extra.path, log);
    const target = join(stage, extra.target);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(extra.path, target);
  }

  const cacerts = join(stage, CACERTS.target);
  if (!existsSync(cacerts)) throw new Error("cacerts 没有换成真实文件（转换流程漏了一步）");
  const cacertsStat = lstatSync(cacerts);
  if (!cacertsStat.isFile()) throw new Error("cacerts 还是符号链接，不是普通文件");
  if (cacertsStat.size < CACERTS.minBytes) throw new Error(`cacerts 太小：${cacertsStat.size} 字节`);
  if (readFileSync(cacerts).readUInt32BE(0) !== CACERTS.magic) throw new Error("cacerts 不是 Java KeyStore（魔数不对）");

  const legalCount = countFiles(join(stage, KEEP.legal));
  log(`    legal/：${legalCount} 个文件`);
  return { legalCount };
}

function countFiles(dir) {
  let count = 0;
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(at, entry.name));
      else count += 1;
    }
  };
  if (existsSync(dir)) walk(dir);
  return count;
}

// ── 改 RUNPATH / 检查 ────────────────────────────────────────────────────────

function patchFile(stage, relative, value, changes) {
  const path = join(stage, relative);
  const before = readFileSync(path);
  const patched = patchRunpath(before, value);
  for (const change of patched.changes) changes.push({ file: relative, ...change });
  if (patched.data !== before) writeFileSync(path, patched.data);
}

/** 按固定规则改整棵 staging 的 RUNPATH，返回改动列表 [{ file, old, new }]。 */
export function patchAll(stage) {
  const changes = [];
  patchFile(stage, "lib/server/libjvm.so", RUNPATH.libjvm, changes);
  for (const entry of readdirSync(join(stage, "lib"), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.includes(".so")) continue;
    const relative = `lib/${entry.name}`;
    if (!statSync(join(stage, relative)).isFile()) continue;
    patchFile(stage, relative, TERMUX_LIBS.has(entry.name) ? RUNPATH.termuxLib : RUNPATH.jdkLib, changes);
  }
  patchFile(stage, "lib/jspawnhelper", RUNPATH.jspawnhelper, changes);
  for (const entry of readdirSync(join(stage, "bin"), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = `bin/${entry.name}`;
    if (!statSync(join(stage, relative)).isFile()) continue;
    patchFile(stage, relative, RUNPATH.bin, changes);
  }
  return changes;
}

const FORBIDDEN = ["jmods", "demo", "include", "man", "etc"];
const FORBIDDEN_FILES = [
  "lib/libc++_shared.so",
  "lib/jexec",
  "lib/libjsig.so",
  "lib/libjavajpeg.so",
  "lib/liblcms.so",
  "lib/libjsound.so",
  "lib/libj2pcsc.so",
  "conf/sound.properties",
];

/** 转换完的自检：任何一条不过就抛错（错误就是给模型看的）。 */
export function checkConverted(stage) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path.slice(stage.length + 1));
    }
  };
  walk(stage);
  const names = new Set(files);
  for (const required of ["release", "legal/java.base/LICENSE", "lib/security/cacerts", "lib/modules", "lib/server/libjvm.so", "conf/security/java.security", "lib/libandroid-spawn.so", "lib/libinstrument.so", "lib/libjdwp.so"]) {
    if (!names.has(required)) throw new Error(`转换出来的 JDK 缺少 ${required}`);
  }
  for (const name of FORBIDDEN) {
    if (files.some((file) => file === name || file.startsWith(`${name}/`))) throw new Error(`转换出来的 JDK 不应该有 ${name}/`);
  }
  for (const name of FORBIDDEN_FILES) {
    if (names.has(name)) throw new Error(`转换出来的 JDK 不应该有 ${name}`);
  }

  const release = readFileSync(join(stage, "release"), "utf8");
  if (!/JAVA_VERSION="17\.0\.21\.1"/.test(release)) throw new Error("release 里的 JAVA_VERSION 不是 17.0.21.1");
  if (statSync(join(stage, "legal/java.base/LICENSE")).size < 10_000) throw new Error("legal/java.base/LICENSE 不像 GPLv2 全文");

  const cacerts = lstatSync(join(stage, CACERTS.target));
  if (!cacerts.isFile()) throw new Error("cacerts 不是普通文件");

  let elfCount = 0;
  const runpaths = new Map();
  for (const relative of files) {
    const path = join(stage, relative);
    const head = readFileSync(path).subarray(0, 4);
    if (!head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
      if (relative.endsWith(".so") || relative.endsWith(".so.1")) throw new Error(`${relative} 不是 ELF`);
      continue;
    }
    elfCount += 1;
    const data = readFileSync(path);
    if (elfMachine(data) !== EM_AARCH64) throw new Error(`${relative} 不是 AArch64`);
    for (const value of readRunpath(data)) {
      if (value.includes("/com.termux")) throw new Error(`${relative} 的 RUNPATH 里还有 Termux 路径：${value}`);
      for (const part of value.split(":")) {
        if (part && !part.startsWith("$ORIGIN")) throw new Error(`${relative} 的 RUNPATH 里有绝对路径：${part}`);
      }
      runpaths.set(relative, value);
    }
  }

  const spawn = readFileSync(join(stage, "lib/libandroid-spawn.so"));
  const aligns = readLoadAligns(spawn);
  if (aligns.length === 0) throw new Error("libandroid-spawn.so 没有 LOAD 段");
  const align = Math.min(...aligns);
  if (align < 0x4000) throw new Error(`libandroid-spawn.so 的 LOAD 段只有 ${align.toString(16)} 对齐（要求 >= 0x4000）`);

  let bytes = 0;
  for (const relative of files) bytes += statSync(join(stage, relative)).size;
  if (files.length < 280 || files.length > 330) throw new Error(`转换出来 ${files.length} 个文件，不在 280–330 的量级（预期的约 300 个）`);
  if (bytes < 140 * 1024 * 1024 || bytes > 175 * 1024 * 1024) throw new Error(`转换出来 ${(bytes / 1048576).toFixed(1)} MB，不在 140–175 MB 的量级`);
  return { files: files.length, bytes, elfCount, cacertsBytes: cacerts.size, spawnAlign: align, spawnBytes: spawn.length, runpaths };
}

// ── 主流程 ───────────────────────────────────────────────────────────────────

/**
 * 把一个 Termux openjdk-17 .deb 转换成 staging 里的 JDK。
 *
 * [extras]：[{ name, debPath, member, target, sha256, bytes }]，分别从各自的 .deb 里取一个文件
 *           （zlib / libandroid-shmem / ca-certificates-java 的 cacerts）。
 * [spawnPath]：16KB 对齐的 libandroid-spawn.so（App 里是 ZCODE_NATIVE_DIR/libzcspawn.so）。
 * 返回统计（文件数、字节、RUNPATH 改动、cacerts 字节、spawn 对齐）。
 */
export async function convertTermuxDeb({ debPath, extras = [], spawnPath, stageDir, log = () => {} }) {
  const work = join(dirname(stageDir), `unpack-${process.pid}-${Date.now()}`);
  try {
    log(`  解 ${debPath.split("/").pop()}…`);
    const root = unpackDeb(debPath, work);
    const jdkRoot = join(root, TERMUX_JDK_ROOT);
    if (!existsSync(join(jdkRoot, "release"))) throw new Error(`解出来的 JDK 不对：找不到 ${TERMUX_JDK_ROOT}/release`);

    const resolved = [];
    for (const extra of extras) {
      log(`  解 ${extra.name || extra.debPath.split("/").pop()}…`);
      const extraRoot = unpackDeb(extra.debPath, join(work, "extras", extra.name || "extra"));
      const path = join(extraRoot, extra.member);
      if (!existsSync(path)) throw new Error(`${extra.name || extra.debPath} 里缺少 ${extra.member}`);
      resolved.push({ ...extra, path });
    }
    if (!spawnPath) throw new Error("没有 libandroid-spawn.so 的来源（ZCODE_NATIVE_DIR 里应该有 libzcspawn.so）");
    if (!existsSync(spawnPath)) throw new Error(`找不到重新编译的 libandroid-spawn.so：${spawnPath}`);
    const spawnData = readFileSync(spawnPath);
    if (elfMachine(spawnData) !== EM_AARCH64) throw new Error(`${spawnPath} 不是 AArch64`);
    const spawnAlign = Math.min(...readLoadAligns(spawnData));
    if (spawnAlign < 0x4000) throw new Error(`${spawnPath} 的 LOAD 段只有 ${spawnAlign.toString(16)} 对齐（要求 >= 0x4000）`);
    // 源包里的那个是 4KB 对齐的，不能悄悄用它：这里必须把随包带的文件放进去。
    const spawnTarget = join(stageDir, "lib/libandroid-spawn.so");
    mkdirSync(dirname(spawnTarget), { recursive: true });
    writeFileSync(spawnTarget, spawnData);
    chmodSafe(spawnTarget, 0o644);

    log("  按最小可用集组装…");
    stageJdk(jdkRoot, stageDir, resolved, log);

    log("  原地改 RUNPATH…");
    const changes = patchAll(stageDir);
    for (const change of changes) log(`    ${change.file}: ${change.old} → ${change.new}`);

    log("  自检…");
    const stats = checkConverted(stageDir);
    if (stats.runpaths.size === 0) throw new Error("转换出来的 JDK 一个 RUNPATH 都没有，不对劲");
    return { ...stats, runpathChanges: changes, work };
  } finally {
    // 中间文件都在 deps/.tmp 下面；这里只清本次的解包目录，staging 由调用方负责原子改名。
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      // 清不掉不影响安装（下次会覆盖；.tmp 里本来就可以有残留）。
    }
  }
}
