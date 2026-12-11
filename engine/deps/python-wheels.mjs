// 「py-data」这一组固定 wheel 的安装：逐个解到 <stage>/site-packages，同一个文件被两个 wheel 覆盖就报错。
//
// 为什么不用 pip：手机上没有 pip、也不做依赖解析（用户定的：和 JDK 一个思路，固定清单 + 外源下载 + 逐文件校验）。
// 这一组文件是 engine/deps/python-wheels.json 里钉死的，下载时每个 wheel 都已经按 sha256 + 大小核对过；
// 这里只负责解包和摆放，顺便守住两条容易出事的规矩：
//   1) 同一个文件被两个 wheel 覆盖 → 直接报错，不猜哪个该赢；
//   2) 解出来的 .so 一律 chmod 444——安卓 14 起 dlopen 可写的文件会被拒（PythonHost.extract 解随包文件时也这么做）。
//
// 解压、读 zip 目录、规范化条目路径这几个函数由 project-deps.mjs 传进来（它已经有一整套），
// 这样这里不用 import 它，避免两个文件互相 import。
import { chmodSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ANDROID_PLATFORM = "android_21_arm64_v8a";
/**
 * 内置 Python 是 3.13（1.6.5 起；3.12 时是 cp312）：带原生代码的安卓 wheel 的 ABI 标签必须和它一致，
 * 否则解出来的 .so 名字对不上、import 不进来。换 Python 版本时改这一处（tools/fetch-python-wheels.py 里也有一份）。
 */
const PYTHON_TAG = "cp313";

/**
 * wheel 文件名里的标签对不对得上这台手机。
 * 原生 wheel 是 cp313-cp313-android_24_arm64_v8a（3.12 时是 cp312/android_21），Chaquopy 的纯数据 wheel 是 py3-none-android_*_arm64_v8a，
 * PyPI 上的纯 Python 包是 py3-none-any（也有同时支持 2 和 3 的 py2.py3-none-any，比如 asn1crypto）。
 * 别的平台（linux、manylinux、macosx、win、armv7l…）装上也 import 不了，一律拒绝。
 */
export function validateWheel(wheel) {
  const file = wheel && wheel.file;
  if (typeof file !== "string" || !file.endsWith(".whl")) throw new Error(`wheel 的文件名要以 .whl 结尾：${file}`);
  if (file.includes("/") || file.includes("\\") || file.includes("..")) throw new Error(`wheel 的文件名不合法：${file}`);
  const parts = file.slice(0, -4).split("-");
  if (parts.length < 5) throw new Error(`wheel 的文件名少了标签（要 name-version-python-abi-platform）：${file}`);
  const [python, abi, platform] = parts.slice(-3);
  // 安卓 arm64 的包，API 级别可能不同（android_21、android_24…）：只要平台是 Android arm64 就行。
  const native = /^android_\d+_arm64_v8a$/.test(platform);
  if (!native && platform !== "any") {
    throw new Error(`这个 wheel 不是给这台手机的：${file}（平台标签是 ${platform}，只认 ${ANDROID_PLATFORM} 或 any）`);
  }
  // 纯 Python 的只认这两种：py3（只支持 3）和 py2.py3（2、3 都支持），abi 都是 none。别的（只支持 2 的、带具体解释器标签的）不放进来。
  if (platform === "any" && !(abi === "none" && (python === "py3" || python === "py2.py3"))) {
    throw new Error(`纯 Python 的 wheel 必须是 py3-none-any 或 py2.py3-none-any：${file}`);
  }
  if (native && !((python === PYTHON_TAG && abi === PYTHON_TAG) || (python === "py3" && abi === "none"))) {
    throw new Error(`安卓 wheel 必须标 ${PYTHON_TAG}-${PYTHON_TAG} 或 py3-none：${file}`);
  }
  return wheel;
}

/** wheel 里 {distribution}-{version}.data/scripts/… 这些是给系统装命令用的：手机上不建可执行文件，直接跳过。 */
function isScriptEntry(relative) {
  return /\.data\/scripts\//.test(relative);
}

/**
 * 把一组 wheel 解到 [stageDir]/[sitePackages]。调用前 [files] 里每个 wheel 都已经校验过。
 *
 * [files]     Map：wheel 文件名 → 本地文件路径（下载好的，或者用户 --source 给的）
 * [origins]   Map：wheel 文件名 → 来源（写进登记文件，给人看这个文件是从哪来的）
 * [extract]   (buffer, destDir, options) => { files, bytes }，就是 project-deps 的 extractZip
 * [readEntries] (buffer) => 中央目录条目，就是 project-deps 的 readZipEntries
 * [entryPath] (name, strip) => 相对路径 | null，就是 project-deps 的 entryPath
 *
 * 返回 { files, bytes, installed: [{ file, sha256, bytes, from }] }。出错抛错，调用方负责清掉半成品。
 */
export function installWheels({ wheels, files, origins = new Map(), stageDir, sitePackages = "site-packages", extract, readEntries, entryPath, log = () => {} }) {
  const site = join(stageDir, sitePackages);
  mkdirSync(site, { recursive: true });
  const owner = new Map(); // 解出来的相对路径 → 是哪个 wheel 写的
  let totalFiles = 0;
  let totalBytes = 0;
  const installed = [];
  for (const wheel of wheels) {
    validateWheel(wheel);
    const path = files.get(wheel.file);
    if (!path) throw new Error(`没有 ${wheel.file} 的本地文件，装不了（这是 App 的问题）`);
    const buffer = readFileSync(path);
    const writes = [];
    for (const entry of readEntries(buffer)) {
      const relative = entryPath(entry.name, 0);
      if (relative === null || isScriptEntry(relative)) continue;
      const previous = owner.get(relative);
      if (previous) throw new Error(`两个 wheel 都要写同一个文件：${relative}（${previous} 和 ${wheel.file}）`);
      owner.set(relative, wheel.file);
      writes.push(relative);
    }
    const stats = extract(buffer, site, { strip: 0, log, skip: isScriptEntry });
    // 安卓 14 起 dlopen 可写的文件会被拒，.so 解出来立刻改成只读（目录可写不受影响）。
    for (const relative of writes) {
      if (!relative.endsWith(".so")) continue;
      const target = join(site, relative);
      if (!lstatSync(target).isFile()) continue;
      chmodSync(target, 0o444);
    }
    totalFiles += stats.files;
    totalBytes += stats.bytes;
    installed.push({ file: wheel.file, sha256: wheel.sha256, bytes: wheel.bytes, from: origins.get(wheel.file) || null });
    log(`已解 ${wheel.file}（${stats.files} 个文件）`);
  }
  return { files: totalFiles, bytes: totalBytes, installed };
}
