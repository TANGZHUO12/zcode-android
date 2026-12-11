// 原生包闸门的后一道：pnpm 装完之后，看这次新装上（或换了版本）的包里有没有带二进制的。
// 闸门靠包的清单判断，清单里没写却带了预编译文件（.node、ELF 可执行文件、prebuilds/、binding.gyp）的包从这里漏出去；
// 这里只提示、不删：模型看到提示就知道哪个包在手机上加载不了。
//
// 白名单里的包（native-rules.json 的 allowedNative）是例外：它们的原生文件是逐条核对过的，装完要按 sha256、
// 字节数和 ELF 属性再核一遍；对不上就把那个包删掉并算这次安装失败（launch.mjs 以非 0 退出）。
// 核对函数导出给别的模块复用：加载时（主会话在 android-env.cjs 里包 process.dlopen）也要再调一次。
//
// 改编自 DSH-Android（jackwener/DSH-Android，Apache-2.0）的 plugin-extensions/scan.js，见 DSH-Android-NOTICE.txt。
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readdirSync, readSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";

// 和 pnpmfile.cjs 读同一份规则。用 readFileSync 而不是 import JSON：Node 对 JSON 模块要 import attributes，
// 这里保持和文件里其它读取一样的写法，少一个版本差异。
const rules = JSON.parse(readFileSync(join(import.meta.dirname, "native-rules.json"), "utf8"));
/** 核对过、允许安装的原生包（和 pnpmfile.cjs 的白名单是同一份数据）。 */
export const ALLOWED_NATIVE = rules.allowedNative ?? [];

const TEXT = /\.(c?js|mjs|cjs|ts|mts|cts|json|md|markdown|txt|map|ya?ml|html?|css|svg|d\.ts|lock|LICENSE|license|npmignore|gitignore|editorconfig|png|jpe?g|gif|webp|ico|woff2?|ttf|wasm)$/i;

/** node_modules 里每个包的版本：{ 包名: 版本 }（带作用域的也算）。读不到目录返回空表。 */
export function installedPackages(nodeModules) {
  const out = new Map();
  const add = (name, dir) => {
    try { out.set(name, JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version ?? ""); } catch {}
  };
  let names = [];
  try { names = readdirSync(nodeModules); } catch { return out; }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      let scoped = [];
      try { scoped = readdirSync(join(nodeModules, name)); } catch {}
      for (const entry of scoped) add(`${name}/${entry}`, join(nodeModules, name, entry));
    } else add(name, join(nodeModules, name));
  }
  return out;
}

/** [after] 里有、[before] 里没有（或版本不同）的包名。 */
export function changedPackages(before, after) {
  return [...after].filter(([name, version]) => before.get(name) !== version).map(([name]) => name);
}

function isElf(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const bytes = Buffer.alloc(4);
    return readSync(fd, bytes, 0, 4, 0) === 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

/** 一个包目录里第一件二进制东西的相对路径（目录以 / 结尾）；没有返回 undefined。最多看 limit 个条目。 */
export function findBinary(dir, limit = 20000) {
  let seen = 0;
  const walk = (rel) => {
    let entries = [];
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { return undefined; }
    for (const entry of entries) {
      if (++seen > limit) return undefined;
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        if (entry.name === "prebuilds") return `${name}/`;
        const hit = walk(name);
        if (hit) return hit;
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".node") || entry.name === "binding.gyp") return name;
        if (TEXT.test(entry.name)) continue;
        if (isElf(join(dir, name))) return name;
      }
    }
    return undefined;
  };
  return walk("");
}

/**
 * 扫一次安装新带进来的东西。[changed] 是新装上（或换了版本）的包名。
 * 返回 [{ pkg, file, kind }]：kind 是 native-addon（要从源码编译）或 prebuilt-binary（带了预编译的二进制）。
 */
export function scanInstall(nodeModules, changed) {
  const found = [];
  for (const name of changed) {
    const file = findBinary(join(nodeModules, name));
    if (file !== undefined) found.push({ pkg: name, file, kind: file.endsWith("binding.gyp") ? "native-addon" : "prebuilt-binary" });
  }
  return found;
}

// ── 白名单原生包的核对（1.6.5）────────────────────────────────────────────────
// 名单里的原生文件是逐条下载、核对过的那一份。这里把「装到的」和「名单里记的」比一遍：
// 字节数、sha256、ELF 属性。任何一项对不上，就说明装到的不是核对过的东西——删掉，别让它留在 node_modules 里。

/** 名单里某个「包名 + 版本」对应的条目；白名单包和它的平台包都认。没有返回 undefined。 */
export function allowedNativeRule(name, version, list = ALLOWED_NATIVE) {
  return list.find(rule =>
    (rule.name === name && rule.version === version)
    || (rule.platformPackage === name && rule.platformVersion === version));
}

/**
 * 一个 .node 文件对应名单里的哪一条（按文件名找；名单里的文件名各不相同）。
 * 加载时核对用：拿到 process.dlopen 的路径，先从这儿找条目，再交给 nativeFileProblem。
 */
export function allowedNativeRuleForFile(file, list = ALLOWED_NATIVE) {
  const name = basename(String(file));
  return list.find(rule => basename(rule.nativeFile) === name);
}

/**
 * 名单要求的 ELF 属性：64 位小端的 AArch64 共享库、每个 LOAD 段对齐 ≥ 0x4000（16 KB 页）、
 * NEEDED 只有 libc.so / libm.so / libdl.so（安卓系统库）。
 * 是就返回 null，不是返回一句中文说明。
 */
export function elfProblem(bytes) {
  if (bytes.length < 64 || bytes.subarray(0, 4).toString("latin1") !== "\u007fELF") return "不是 ELF 文件";
  if (bytes[4] !== 2 || bytes[5] !== 1) return "不是 64 位小端的 ELF";
  const type = bytes.readUInt16LE(16);
  if (type !== 3) return `ELF 类型是 ${type}（要 3，共享库）`;
  const machine = bytes.readUInt16LE(18);
  if (machine !== 183) return `机器类型是 ${machine}（要 183，AArch64）`;
  const phOff = Number(bytes.readBigUInt64LE(32));
  const phEnt = bytes.readUInt16LE(54);
  const phNum = bytes.readUInt16LE(56);
  let dynamic;
  const loads = [];
  for (let index = 0; index < phNum; index += 1) {
    const at = phOff + index * phEnt;
    if (at + 56 > bytes.length) return "程序头表不完整";
    const kind = bytes.readUInt32LE(at);
    if (kind === 1) {
      const align = Number(bytes.readBigUInt64LE(at + 48));
      if (align < 0x4000) return `LOAD 段对齐是 0x${align.toString(16)}（要 ≥ 0x4000，16 KB 页）`;
      loads.push({
        offset: Number(bytes.readBigUInt64LE(at + 8)),
        vaddr: Number(bytes.readBigUInt64LE(at + 16)),
        memsz: Number(bytes.readBigUInt64LE(at + 40)),
      });
    } else if (kind === 2) {
      dynamic = { offset: Number(bytes.readBigUInt64LE(at + 8)), size: Number(bytes.readBigUInt64LE(at + 32)) };
    }
  }
  if (dynamic === undefined) return "没有动态段（不是动态库）";
  if (dynamic.offset + dynamic.size > bytes.length) return "动态段不完整";
  // 依赖的库名存在字符串表里：DT_STRTAB 给的是虚拟地址，要按 LOAD 段换成文件偏移。
  const toOffset = (vaddr) => {
    const segment = loads.find((one) => vaddr >= one.vaddr && vaddr < one.vaddr + one.memsz);
    return segment === undefined ? -1 : vaddr - segment.vaddr + segment.offset;
  };
  let strtab = -1;
  const needed = [];
  for (let at = dynamic.offset; at < dynamic.offset + dynamic.size; at += 16) {
    if (at + 16 > bytes.length) break;
    const tag = Number(bytes.readBigUInt64LE(at));
    const value = Number(bytes.readBigUInt64LE(at + 8));
    if (tag === 0) break;
    if (tag === 1) needed.push(value);
    else if (tag === 5) strtab = toOffset(value);
  }
  if (needed.length === 0) return null;
  if (strtab < 0 || strtab >= bytes.length) return "找不到依赖库的字符串表";
  const allowed = new Set(["libc.so", "libm.so", "libdl.so"]);
  const names = needed.map((value) => {
    const start = strtab + value;
    if (start < 0 || start >= bytes.length) return "?";
    const end = bytes.indexOf(0, start);
    return bytes.subarray(start, end < 0 ? bytes.length : end).toString();
  });
  const extra = names.filter((name) => !allowed.has(name));
  if (extra.length > 0) return `依赖了名单外的库：${extra.join("、")}（只许 libc.so / libm.so / libdl.so）`;
  return null;
}

/** 核对一份原生文件：字节数、sha256、ELF 属性。没问题返回 null，有问题返回一句中文说明。 */
export function nativeFileProblem(file, rule) {
  // 先看大小（只读 stat，不读整个文件）：加载时核对要快，大小不对就不用算哈希了。
  let size;
  try { size = statSync(file).size; } catch { return "文件不在（没有装上？）"; }
  if (size !== rule.bytes) return `大小是 ${size} 字节，名单里是 ${rule.bytes} 字节`;
  let bytes;
  try { bytes = readFileSync(file); } catch { return "文件不在（没有装上？）"; }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== rule.sha256) return `sha256 是 ${digest}，名单里是 ${rule.sha256}`;
  return elfProblem(bytes);
}

/**
 * 加载时用的一步到位版本：这个 .node 是不是名单里、摘要对得上的那一份。
 * 是返回 null；不是返回一句中文说明（不在名单里 / 文件不在 / 摘要不对 / ELF 不对）。
 * 主会话在 android-env.cjs 里包 process.dlopen 时直接调这个；引擎目录里的原生库由那一层另外放行。
 */
export function allowedNativeFileProblem(file, list = ALLOWED_NATIVE) {
  const rule = allowedNativeRuleForFile(file, list);
  if (rule === undefined) return "不在名单里";
  return nativeFileProblem(file, rule);
}

/** 那个包目录里装的版本；目录不在或清单读不出来返回 undefined。 */
function installedVersion(dir) {
  try { return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version; } catch { return undefined; }
}

/**
 * 装完之后核对名单里的包：包装包的版本、平台包的版本、原生文件的字节数 / sha256 / ELF 属性。
 * 对不上的包当场删掉（removed: true）；返回要报告的问题 [{ pkg, file?, reason, removed }]，
 * reason 是一整句中文（launch.mjs 直接打印）。
 *
 * 平台包没装上：在手机上算问题（原生文件不在，包就是个空壳）；在电脑上跑测试不算——
 * 这些平台包的清单里写着 os: ["android"]，pnpm 在别的系统上本来就会跳过它们。
 */
export function verifyAllowedNative(nodeModules, list = ALLOWED_NATIVE) {
  const problems = [];
  for (const rule of list) {
    const wrapperDir = join(nodeModules, rule.name);
    const platformDir = join(nodeModules, rule.platformPackage);
    const wrapper = installedVersion(wrapperDir);
    const platform = installedVersion(platformDir);
    if (wrapper === undefined && platform === undefined) continue;
    if (wrapper !== undefined && wrapper !== rule.version) {
      rmSync(wrapperDir, { recursive: true, force: true });
      problems.push({ pkg: `${rule.name}@${wrapper}`, reason: `「${rule.name}@${wrapper}」的版本不在名单里（名单里是 ${rule.version}）`, removed: true });
      continue;
    }
    if (platform === undefined) {
      if (process.platform === "android" && wrapper !== undefined) {
        problems.push({ pkg: rule.name, reason: `「${rule.name}」的平台包 ${rule.platformPackage}@${rule.platformVersion} 没装上（原生文件不在）`, removed: false });
      }
      continue;
    }
    if (platform !== rule.platformVersion) {
      rmSync(platformDir, { recursive: true, force: true });
      problems.push({ pkg: `${rule.platformPackage}@${platform}`, reason: `「${rule.platformPackage}@${platform}」的版本不在名单里（名单里是 ${rule.platformVersion}）`, removed: true });
      continue;
    }
    const file = join(platformDir, rule.nativeFile);
    const reason = nativeFileProblem(file, rule);
    if (reason !== null) {
      rmSync(platformDir, { recursive: true, force: true });
      problems.push({ pkg: `${rule.platformPackage}@${platform}`, file: rule.nativeFile, reason: `「${rule.platformPackage}@${platform}」里的 ${rule.nativeFile} 这个文件和名单对不上：${reason}`, removed: true });
    }
  }
  return problems;
}

