#!/usr/bin/env node
// 把 esbuild 的安卓版程序打进安装包：android/prebuilts/jniLibs/arm64-v8a/libesbuild.so
//
//   node tools/fetch-esbuild.mjs            下载、核对校验值、写进 jniLibs，并在 SHA256SUMS.txt 里登记
//   node tools/fetch-esbuild.mjs --check    只核对：文件在、sha256 对、是预期的程序、校验清单里有它
//
// 为什么要自带（2026-12-07）：esbuild 是独立的程序（Go 写的），不是 JS。App 不能运行自己数据目录里的程序
// （App 数据目录里不许有可执行文件），所以 pnpm 装下来的 esbuild 包里那个二进制在手机上跑不了；以 lib*.so 的名字打进安装包的
// 原生库目录，就和自带的 bash 一样能运行。EngineEnv.kt 用环境变量 ESBUILD_BINARY_PATH 指着它：
// esbuild 的 JS 包启动时先看这个变量，有就直接用，不再去找各平台的包。Vite、vitest 都要 esbuild。
//
// 版本必须和装进来的 esbuild 的 JS 层对得上：esbuild 的 JS 包启动时会运行外部程序的 --version，和自己不一致就报错。
// 所以 engine/npm/pnpmfile.cjs 把所有 esbuild 的依赖都钉在 ESBUILD_VERSION（tools/test-npm-tools.mjs 核对这两处一致）。
// 升级 esbuild：改下面的版本、INTEGRITY（镜像元数据里的 dist.integrity）、BINARY_SHA256（解出来的 bin/esbuild 自己算），
// 跑一遍 tools/test-npm-tools.mjs，再在真机上验一遍。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
/** 自带的 esbuild 程序的版本。和 engine/npm/pnpmfile.cjs 的 BUILTIN_ESBUILD 必须一致。 */
export const ESBUILD_VERSION = "0.28.2";
const PACKAGE = "@esbuild/android-arm64";
// 安装包（tarball）的 sha512，取自镜像的元数据（dist.integrity），和官方源是同一个包。
const INTEGRITY = "sha512-5YfKeeI8qWfBZIX+u2xZC3Zlb3Os/gLS2sbEKM+I4ZOcsWmHS2WLysCcQZDAFRslDUU5Oiq44gf6PYN1vGwG5A==";
// 解出来的 bin/esbuild 的 sha256（2026-12-07 取的；Q25 真机上验过能运行）。
export const BINARY_SHA256 = "84efbbd2cbf21bbfec2aaf304bee79cb2a4a05fe2ea7b861a87f7b8f213ac27d";
const TARBALLS = [
  `https://registry.npmmirror.com/@esbuild/android-arm64/-/android-arm64-${ESBUILD_VERSION}.tgz`,
  `https://registry.npmjs.org/@esbuild/android-arm64/-/android-arm64-${ESBUILD_VERSION}.tgz`,
];
export const JNIBS = join(projectRoot, "android", "prebuilts", "jniLibs", "arm64-v8a");
export const BINARY = join(JNIBS, "libesbuild.so");
const SUMS = join(JNIBS, "..", "SHA256SUMS.txt");

const log = (message) => console.log(`[fetch-esbuild] ${message}`);

/**
 * 这份字节是不是「能在这台手机上运行的 esbuild」：ELF 64 位、小端、AArch64、可执行文件、解释器是安卓的 linker64、
 * 不依赖任何库（Go 静态链接——依赖了别的库，手机上不一定有）。是就返回 null，不是就返回一句说明。
 */
export function elfProblem(bytes) {
  const u16 = (offset) => bytes.readUInt16LE(offset);
  const u32 = (offset) => bytes.readUInt32LE(offset);
  const u64 = (offset) => Number(bytes.readBigUInt64LE(offset));
  if (bytes.length < 64 || bytes.subarray(0, 4).toString("latin1") !== "\u007fELF") return "不是 ELF 文件";
  if (bytes[4] !== 2 || bytes[5] !== 1) return "不是 64 位小端的 ELF";
  const type = u16(16);
  if (type !== 2 && type !== 3) return `ELF 类型是 ${type}（要 2 可执行或 3 位置无关可执行）`;
  if (u16(18) !== 183) return `机器类型是 ${u16(18)}（要 183，AArch64）`;
  const phOff = u64(32);
  const phEnt = u16(54);
  const phNum = u16(56);
  let dynamic = null;
  let interpreter = "";
  const loads = [];
  for (let index = 0; index < phNum; index += 1) {
    const at = phOff + index * phEnt;
    const kind = u32(at);
    if (kind === 2) dynamic = { offset: u64(at + 8), size: u64(at + 32) };
    else if (kind === 1) loads.push({ offset: u64(at + 8), vaddr: u64(at + 16), memsz: u64(at + 40) });
    else if (kind === 3) interpreter = bytes.subarray(u64(at + 8), u64(at + 8) + u64(at + 32)).toString().replace(/\0$/, "");
  }
  if (interpreter !== "/system/bin/linker64") return `解释器是 ${JSON.stringify(interpreter)}（要 /system/bin/linker64）`;
  if (!dynamic) return null;
  // 动态段里的 DT_NEEDED（1）：它依赖的库。字符串表（DT_STRTAB，5）里存的是虚拟地址，要按 LOAD 段换成文件偏移。
  const toOffset = (vaddr) => {
    const segment = loads.find((one) => vaddr >= one.vaddr && vaddr < one.vaddr + one.memsz);
    return segment ? vaddr - segment.vaddr + segment.offset : -1;
  };
  let strtab = 0;
  const needed = [];
  for (let at = dynamic.offset; at < dynamic.offset + dynamic.size; at += 16) {
    const tag = u64(at);
    const value = u64(at + 8);
    if (tag === 1) needed.push(value);
    else if (tag === 5) strtab = value;
    else if (tag === 0) break;
  }
  if (needed.length > 0) {
    const names = needed.map((value) => {
      const start = toOffset(strtab) + value;
      return bytes.subarray(start, bytes.indexOf(0, start)).toString();
    });
    return `依赖了别的库：${names.join("、")}（要一个都不依赖）`;
  }
  return null;
}

/** 核对自带的那一份：有问题返回一句说明，没问题返回 null。出包前调用。 */
export async function verifyEsbuildBinary(file = BINARY) {
  const shown = relative(projectRoot, file);
  let bytes;
  try {
    bytes = await readFile(file);
  } catch {
    return `缺少 ${shown}（先跑 node tools/fetch-esbuild.mjs）`;
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== BINARY_SHA256) return `${shown} 的 sha256 是 ${digest}，和钉死的 ${BINARY_SHA256} 不一样`;
  const elf = elfProblem(bytes);
  if (elf) return `${shown} 不是预期的程序：${elf}`;
  if (!((await stat(file)).mode & 0o111)) return `${shown} 没有可执行位`;
  let lines;
  try {
    lines = (await readFile(SUMS, "utf8")).split("\n");
  } catch {
    return `缺少 ${relative(projectRoot, SUMS)}`;
  }
  if (!lines.includes(`${digest}  libesbuild.so`)) return `${relative(projectRoot, SUMS)} 里没有 ${shown} 的那一行，或者对不上`;
  return null;
}

async function download() {
  for (const url of TARBALLS) {
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180_000) });
      if (!response.ok) {
        log(`${url} 返回 ${response.status}`);
        continue;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
      if (integrity !== INTEGRITY) throw new Error(`${url} 的 sha512 是 ${integrity}，和钉死的值不一样`);
      log(`downloaded ${url} (${(bytes.length / 1e6).toFixed(1)} MB)`);
      return bytes;
    } catch (error) {
      log(`${url} 下不下来：${error.message}`);
    }
  }
  throw new Error("esbuild 的安装包没下载到");
}

async function fetchEsbuild() {
  const work = await mkdtemp(join(tmpdir(), "zcode-esbuild-"));
  try {
    const tarball = join(work, "esbuild.tgz");
    await writeFile(tarball, await download());
    const extracted = spawnSync("tar", ["-xzf", tarball, "-C", work], { stdio: "inherit" });
    if (extracted.status !== 0) throw new Error("解压 esbuild 的安装包失败");
    const pkg = JSON.parse(await readFile(join(work, "package", "package.json"), "utf8"));
    if (pkg.name !== PACKAGE || pkg.version !== ESBUILD_VERSION) throw new Error(`下载到的是 ${pkg.name}@${pkg.version}，不是 ${PACKAGE}@${ESBUILD_VERSION}`);
    const bytes = await readFile(join(work, "package", "bin", "esbuild"));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== BINARY_SHA256) throw new Error(`解出来的 bin/esbuild 的 sha256 是 ${digest}，和钉死的 ${BINARY_SHA256} 不一样`);
    const elf = elfProblem(bytes);
    if (elf) throw new Error(`解出来的 bin/esbuild 不是预期的程序：${elf}`);
    await mkdir(JNIBS, { recursive: true });
    await writeFile(BINARY, bytes, { mode: 0o755 });
    await chmod(BINARY, 0o755); // 文件已经在时 writeFile 不改权限
    // 校验清单：每行「sha256  文件名」，按文件名排序——和 tools/fetch-build-tools.py 的 refresh_jni_manifest 同一种写法。
    const lines = (await readFile(SUMS, "utf8").catch(() => ""))
      .split("\n")
      .filter((line) => line.trim() !== "" && !/^[0-9a-f]{64}  libesbuild\.so$/.test(line));
    lines.push(`${digest}  libesbuild.so`);
    lines.sort((left, right) => (left.slice(66) < right.slice(66) ? -1 : left.slice(66) > right.slice(66) ? 1 : 0));
    await writeFile(SUMS, lines.join("\n") + "\n");
    log(`android/prebuilts/jniLibs/arm64-v8a/libesbuild.so：${(bytes.length / 1e6).toFixed(1)} MB，sha256 ${digest.slice(0, 16)}；已登记进 SHA256SUMS.txt`);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--check")) {
      const problem = await verifyEsbuildBinary();
      if (problem) throw new Error(problem);
      log(`libesbuild.so ${ESBUILD_VERSION}：文件在、校验值对、是预期的程序`);
    } else {
      await fetchEsbuild();
      const problem = await verifyEsbuildBinary();
      if (problem) throw new Error(problem);
    }
  } catch (error) {
    console.error(`[fetch-esbuild] ${error.message}`);
    process.exit(1);
  }
}
