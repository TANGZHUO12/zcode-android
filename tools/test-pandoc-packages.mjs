#!/usr/bin/env node
// 验证外置 Pandoc 的包清单（engine/cli/pandoc-packages.mjs）和附件目录（engine/cli/pandoc-support/），
// 两个都由 tools/build-pandoc-packages.py 生成；顺带核上游许可文本来源目录（sources/）和生成器自己的 --check。
//
//   node tools/test-pandoc-packages.mjs
//
// 在开发机上跑，不需要手机、不需要网络（缓存里没有 .deb 时只核形状，不联网下载）：
//   · 导出齐全、常量自洽：7 个包、下载 27,432,972 字节、从包里取 190 个文件 214,620,934 字节、附件 10 个文件、
//     装好 200 个文件 214,855,854 字节、整组指纹；
//   · 头部说明里写的数字、整组指纹和导出常量、清单里算出来的一致；附件的字节 / 文件数和目录里实际的文件一致；
//   · 每个包的来源是 https，主机只许 Debian 官方 / 公开镜像 / snapshot；每个包 7 个来源：官方 deb.debian.org +
//     阿里云 / 华为云 / 清华 / 南大 四个国内镜像全在 + 腾讯云 + snapshot；版本、字节、sha256 和钉死的值一致；
//   · pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 是真文件路径、subtree 只用在数据目录、dest 干净、
//     不重复、只在 bin/ lib/ LICENSES/ usr/share/pandoc/data/ 下；bin/pandoc 在、5 个依赖库按 NEEDED 名落到 lib/、
//     7 份 copyright 在；引擎 glibc241 已有的库名（libc、libm、libz 这些）一个都不在；包里取的落盘路径不和附件撞名；
//   · 附件目录恰好是生成器产的那 10 个文件（没有多的、没有软链、都是 0644）：SOURCES.txt、LICENSES 7 个、
//     补了 w:eastAsia 的 styles.xml、zcode.latex；两个数据文件的 sha256 和钉死的一致（= 从包里默认文件现算的结果）；
//   · SOURCES.txt 写清每个包的来源、版本、字节数、sha256、取件规则、许可、许可全文的来源、对应源码；
//   · sources/ 里的上游 COPYRIGHT / COPYING.md 和 base-files 的 sha256 和钉死的一致；
//   · 本机缓存（环境变量 ZCODE_PANDOC_CACHE）里有 .deb 时逐个核字节数和 sha256；
//   · 生成器 --self-test 退出码 0（内存里拼假 .deb，核安全解析的拒绝路径）；
//   · 生成器 --check 退出码 0（不联网、不写：产物和现在重新算出来的一字不差），跑前跑后产物一个字节没变；
//   · 把产物拷到临时目录改一个字节 / 多放一个文件 / 少一个文件，--check 都报出来，而且不会把它改回去。
// 用法与缓存策略（统一，不一半硬失败一半 skip）：
//   node tools/test-pandoc-packages.mjs [--cache <7个deb所在目录>] [--require-cache]
//   · 缓存目录优先级：显式 --cache 参数 > 环境变量 ZCODE_PANDOC_CACHE > ZCODE_DEPS_CACHE（父目录或 pandoc-trixie 叶子目录都认）> 默认 ~/.zcode-android/deps-cache/pandoc-trixie。
//   · 所有依赖 .deb 缓存的用例共用同一个 hasPandocCache 判定：缓存 7 个 deb 齐就全部实跑（0 跳过）；不齐就整组统一跳过并打印缺哪些包，
//     绝不会出现「缓存用例跳过、--check 因缺缓存硬失败」。
//   · --require-cache（release / CI 口径）：缓存目录必须有真实 7 个 .deb，缺任何一个立即在跑测试前失败退出，任何用例都不允许跳过。
//   · 无论本机有没有缓存，都有一组不跳过的测试验证：release 的生成器 --check 在缓存目录缺包时必定退出非 0（不联网、不跳过、不写缓存）。
// 环境变量（都可省）：ZCODE_PANDOC_CACHE（.deb 缓存目录）、ZCODE_PANDOC_GLIBC（engine/glibc241 目录）、
//   ZCODE_PANDOC_PYTHON（默认 python3）、ZCODE_PANDOC_VERIFY_SOURCES=1（再跑一次联网的 --verify-sources）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "pandoc-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.PANDOC_PACKAGES;
const SUPPORT = join(root, "engine", "cli", "pandoc-support");
const SOURCES = join(root, "sources");
const GENERATOR = join(root, "tools", "build-pandoc-packages.py");
const MANIFEST_JSON = join(root, "tools", "pandoc-corresponding-sources.json");
const SOURCE_MANIFEST_SHA256 = "af06bd3f3860d9b46942eeaa65b64d49bff3dc0fa6e3170cbe747fd289c4416f";
const BUILDINFO_SHA256 = "96d5dfb3dc63287cae76f96f1d627e1000692513cf5973aeff2c054071ca45ca";
const GLIBC = process.env.ZCODE_PANDOC_GLIBC || join(root, "engine", "glibc241");
const PYTHON = process.env.ZCODE_PANDOC_PYTHON || "python3";
const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;
const OFFICIAL_HOSTS = new Set([
  "deb.debian.org",
  "mirrors.aliyun.com",
  "mirrors.huaweicloud.com",
  "mirrors.tuna.tsinghua.edu.cn",
  "mirror.nju.edu.cn",
  "mirrors.tencent.com",
  "snapshot.debian.org",
]);
const REQUIRED_MIRRORS = ["mirrors.aliyun.com", "mirrors.huaweicloud.com", "mirrors.tuna.tsinghua.edu.cn", "mirror.nju.edu.cn"];
// 引擎 engine/glibc241 提供的库（manifest.json 的键）：这些不该再从包里取。
const ENGINE_GLIBC241_LIBS = [
  "libc.so.6", "libm.so.6", "libz.so.1", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2", "libutil.so.1",
  "libanl.so.1", "libnsl.so.1", "libzstd.so.1", "libbz2.so.1.0", "libgcc_s.so.1", "liblzma.so.5", "libstdc++.so.6",
  "libexpat.so.1", "libmvec.so.1", "libnss_files.so.2", "libnss_dns.so.2",
];
// 钉死的值（和生成器各写一份，互相对）：顺序和清单一致。
const PINNED = [
  ["pandoc", "3.1.11.1+ds-2", "pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb", 26212992,
    "07c935c85ded7751a75b56c67d4471741e3a9f77f81d93b16b6806284b36963d", "90dbc5e299375aa4a6a8aad5a3e87c788d034a2d"],
  ["pandoc-data", "3.1.11.1-3", "pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb", 458988,
    "68cd7e251886eb84a3865a0ac5fbe202fd464b66ce66d4c203e29657e669af84", "cfda157043304c867aa64eb8b8753aaac415a755"],
  ["libffi8", "3.4.8-2", "pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb", 21260,
    "d84a783b818f2386627604e64b793eb4ac5bb9ea1ba321a194a1c9c82fe09a01", "4c9a0dae1e87367e6794583e71d9bac024e71ac7"],
  ["libgmp10", "2:6.3.0+dfsg-3", "pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb", 535088,
    "a27bbc27f119161ea9702c8dd66f54131cdf0d2ca73000f50ea91ef2fdfef0fb", "a83ac683df04ef61869b581222c88731009d2028"],
  ["liblua5.4-0", "5.4.7-1+b2", "pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb", 133868,
    "56c90caee447f0c9bc9390f822cb1d8ffd37e44041c736e2d8d86040c23547d8", "809e0aee7cd0e82771c1f766415af728feb3f2c0"],
  ["libnuma1", "2.0.19-1", "pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb", 21612,
    "23bd0d4ecdc8cb44438791c10aab969bc9eb11a4b635aae573376c4e23994ff5", "7dbd3f22d035491b4512c40a2e8f04ffa51b405a"],
  ["libyaml-0-2", "0.2.5-2", "pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb", 49164,
    "c81500b4c93e29ac28cdded7ec5bf9950c75f8c76c386669ccb6fb854c4daf72", "e9938f6d799596cd5b79fc0a93377008a9832b3f"],
];
const DATA_PREFIX = "usr/share/pandoc/data";
const STYLES = `${DATA_PREFIX}/docx/word/styles.xml`;
const TEMPLATE = `${DATA_PREFIX}/templates/zcode.latex`;
const EXPECTED_SUPPORT = [
  "LICENSES/GPL-2", "LICENSES/GPL-3", "LICENSES/LGPL-2.1", "LICENSES/LGPL-3", "LICENSES/MPL-1.1",
  "LICENSES/pandoc-upstream_COPYING.md", "LICENSES/pandoc-upstream_COPYRIGHT", "SOURCES.txt", STYLES, TEMPLATE,
].sort();
const PINNED_LICENSES = {
  "LICENSES/GPL-2": "edaef632cbb643e4e7a221717a6c441a4c1a7c918e6e4d56debc3d8739b233f6",
  "LICENSES/GPL-3": "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986",
  "LICENSES/LGPL-2.1": "20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95",
  "LICENSES/LGPL-3": "e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118",
  "LICENSES/MPL-1.1": "f849fc26a7a99981611a3a370e83078deb617d12a45776d6c4cada4d338be469",
  "LICENSES/pandoc-upstream_COPYRIGHT": "d08e01a4da8ec37b4645a1708483d8845731b5760b411d12736c648de8ccdc21",
  "LICENSES/pandoc-upstream_COPYING.md": "e7ea3adeab955103a837b692ca0017cb3abbed0d3dccbfa499d6b2b825d698c3",
  // 两个数据文件 = 生成器从 pandoc-data 包里的默认 styles.xml / default.latex 现算的结果。
  [STYLES]: "91603c4b941bd79c42064959fa818d8062a4cf8dbd64192c72b2445e39eb877a",
  [TEMPLATE]: "c9508d1dc2381f38ee7e264d3fe9192bc4c8de52a9d347d8b65d4d90c33c5f5f",
};
const PINNED_SOURCES = {
  "pandoc-3.1.11.1/COPYRIGHT": "d08e01a4da8ec37b4645a1708483d8845731b5760b411d12736c648de8ccdc21",
  "pandoc-3.1.11.1/COPYING.md": "e7ea3adeab955103a837b692ca0017cb3abbed0d3dccbfa499d6b2b825d698c3",
  "debian/base-files_13.8+deb13u8_arm64.deb": "893616b7ce203a05a0528652f7d754cc5e3de7e8eff3b396f95383a5b8b1c668",
  "buildinfo/pandoc_3.1.11.1+ds-2_arm64.buildinfo": BUILDINFO_SHA256,
};

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

// 与 tools/build-pandoc-packages.py 的 default_cache() 同一回退链：
// ZCODE_PANDOC_CACHE（直接是叶子目录）> ZCODE_DEPS_CACHE（目录名 pandoc-trixie 或含 pandoc 主包 deb 时直接当叶子，否则拼 pandoc-trixie）> 默认 ~/.zcode-android。
const cliCacheIndex = process.argv.indexOf("--cache");
if (cliCacheIndex >= 0 && (!process.argv[cliCacheIndex + 1] || process.argv[cliCacheIndex + 1].startsWith("--"))) {
  console.error("用法错误：--cache 后面必须跟 7 个 .deb 所在的目录");
  process.exit(2);
}
const resolveCache = () => {
  if (cliCacheIndex >= 0) return resolve(process.argv[cliCacheIndex + 1]);
  const pc = (process.env.ZCODE_PANDOC_CACHE || "").trim();
  if (pc) return pc;
  const dc = (process.env.ZCODE_DEPS_CACHE || "").trim();
  if (dc) {
    if (baseName(dc.replace(/\/+$/, "")) === "pandoc-trixie" || existsSync(join(dc, "pandoc_3.1.11.1+ds-2_arm64.deb"))) return dc;
    return join(dc, "pandoc-trixie");
  }
  return join(homedir(), ".zcode-android", "deps-cache", "pandoc-trixie");
};
const CACHE = resolveCache();
const CACHE_REQUIRE = process.argv.includes("--require-cache");
const missingCacheDebs = PINNED.map(([, , file]) => baseName(file)).filter((name) => !existsSync(join(CACHE, name)));
// 全文件唯一缓存判定：所有缓存依赖用例都用它，杜绝一半 skip 一半 --check 硬失败。
const hasPandocCache = missingCacheDebs.length === 0;
if (CACHE_REQUIRE && !hasPandocCache) {
  console.error(`--require-cache（release 必须真实缓存）：缓存目录 ${CACHE} 缺 ${missingCacheDebs.length} 个 .deb：${missingCacheDebs.join("、")}。请先用 --cache 指向持久缓存目录，不跳过任何用例。`);
  process.exit(1);
}
const clean = (path) => typeof path === "string" && path.length > 0 && !path.startsWith("/") && !path.includes("\\") &&
  !path.includes("\0") && !path.split("/").includes("..") && !path.split("/").includes(".") && !path.endsWith("/");
const walkFiles = (dir) => {
  const out = [];
  if (!existsSync(dir)) return out;
  const walk = (current) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, item.name);
      assert.equal(item.isSymbolicLink(), false, `不该有软链：${full}`);
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) out.push({ rel: relative(dir, full).split("\\").join("/"), full });
      else assert.fail(`不是普通文件：${full}`);
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
};
const snapshot = (paths) => new Map(paths.map((path) => {
  const stats = lstatSync(path);
  assert.equal(stats.isSymbolicLink(), false, `不该有软链：${path}`);
  return [path, `${stats.mtimeNs}/${sha256(readFileSync(path))}`];
}));
const runGenerator = (args, cwd) => spawnSync(PYTHON, ["-I", GENERATOR, ...args], {
  cwd: cwd || tmpdir(),
  env: { ...process.env, ZCODE_PANDOC_CACHE: CACHE },
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
// --cache 总是显式传给子进程，保证 JS 这边检查的缓存目录和 Python 生成器读的缓存目录是同一个。
const locateArgs = ["--cache", CACHE];
if (GLIBC) locateArgs.push("--glibc", GLIBC);

let passed = 0;
let skipped = 0;
const test = (name, body, { allowSkip = false } = {}) => {
  try {
    const result = body();
    if (allowSkip && result === false) {
      if (CACHE_REQUIRE) throw new Error(`--require-cache 模式下不允许跳过用例：${name}`);
      skipped += 1;
    }
    else passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
};

test("导出齐全、头部说明是生成的，版本号和数字钉死", () => {
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length === 7, "PANDOC_PACKAGES 应当是 7 个包");
  for (const name of [
    "PANDOC_VERSION", "PANDOC_DEBIAN_VERSION", "PANDOC_DATA_VERSION", "PANDOC_PACKAGES_SHA256", "PANDOC_CONTENT_SHA256", "PANDOC_SUPPORT_SHA256", "PANDOC_SOURCE_MANIFEST_SHA256", "PANDOC_DOWNLOAD_BYTES",
    "PANDOC_PICK_BYTES", "PANDOC_PICK_FILES", "PANDOC_SUPPORT_BYTES", "PANDOC_SUPPORT_FILES", "PANDOC_INSTALLED_BYTES",
    "PANDOC_INSTALLED_FILES", "PANDOC_REDIRECT", "PANDOC_DEFAULT_DATA_DIR", "PANDOC_DATA_DIR", "PANDOC_DATA_TAR_PEAK_BYTES", "PANDOC_UNPACK_PEAK_BYTES", "PANDOC_PACKAGES",
  ]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.equal(module.PANDOC_VERSION, "3.1.11.1");
  assert.equal(module.PANDOC_DEBIAN_VERSION, "3.1.11.1+ds-2");
  assert.equal(module.PANDOC_DATA_VERSION, "3.1.11.1-3");
  assert.equal(module.PANDOC_PACKAGES_SHA256, "037b440a53f12067cfc3c000067389170f7bdabe19d3697564a8344994b94be8");
  assert.equal(module.PANDOC_DOWNLOAD_BYTES, 27432972);
  assert.equal(module.PANDOC_PICK_BYTES, 214620934);
  assert.equal(module.PANDOC_PICK_FILES, 190);
  assert.equal(module.PANDOC_SUPPORT_BYTES, 615613);
  assert.equal(module.PANDOC_SUPPORT_FILES, 10);
  assert.equal(module.PANDOC_INSTALLED_BYTES, 215236547);
  assert.equal(module.PANDOC_SOURCE_MANIFEST_SHA256, SOURCE_MANIFEST_SHA256);
  assert.equal(module.PANDOC_CONTENT_SHA256, "5305248f62e8cfb5a3cc384986fdc681f3f821ea96798e551cedf13c05f546d1");
  assert.equal(module.PANDOC_SUPPORT_SHA256, "88c2a345d39041dc5567b1aadb5c6cf2ec7a241f40e0195cf1d7181d8fb7dc96");
  assert.equal(module.PANDOC_DATA_TAR_PEAK_BYTES, 213176320);
  assert.equal(module.PANDOC_UNPACK_PEAK_BYTES, 453678293);
  assert.equal(module.PANDOC_DEFAULT_DATA_DIR, "{tool}/usr/share/pandoc/data");
  assert.equal(module.PANDOC_DATA_DIR, module.PANDOC_DEFAULT_DATA_DIR);
  assert.equal(module.PANDOC_INSTALLED_FILES, 200);
  assert.ok(Object.isFrozen(module.PANDOC_REDIRECT));
  assert.deepEqual(module.PANDOC_REDIRECT, { "/usr/share/pandoc": "{tool}/usr/share/pandoc" });
  assert.match(text, /^\/\/ 外置 Pandoc（Debian 13 trixie 官方包，动态 glibc arm64）的包清单/m);
  assert.match(text, /^\/\/ 由 tools\/build-pandoc-packages\.py 生成，不要手改/m);
  assert.match(text, /^\/\/   python3 -I tools\/build-pandoc-packages\.py --check /m);
});

test("7 个包的形状和钉死的版本 / 字节 / sha256；来源 7 个：官方 + 四个国内镜像 + 腾讯云 + snapshot，都是 https 官方主机", () => {
  assert.equal(PACKAGES.length, PINNED.length);
  const seenFiles = new Set();
  const snapshotSha1 = new Set();
  PACKAGES.forEach((pkg, index) => {
    const [name, version, pinnedFile, pinnedBytes, pinnedSha256, pinnedSha1] = PINNED[index];
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "file", "pick", "sha256", "urls"], `${name} 的字段`);
    assert.equal(pkg.file, pinnedFile, `${name} 的归档路径`);
    assert.ok(pkg.file.endsWith(".deb") && pkg.file.startsWith("pool/main/") && clean(pkg.file), `${pkg.file} 不干净`);
    assert.equal(baseName(pkg.file).split("_")[0], name, `${pkg.file} 的包名对不上`);
    assert.ok(baseName(pkg.file).includes(`_${version.replace(/^\d+:/, "")}_`), `${pkg.file} 的版本对不上 ${version}（epoch 不出现在文件名里）`);
    assert.equal(seenFiles.has(pkg.file), false, `${pkg.file} 重复`);
    seenFiles.add(pkg.file);
    assert.equal(pkg.bytes, pinnedBytes, `${name} 的 bytes`);
    assert.ok(Number.isSafeInteger(pkg.bytes) && pkg.bytes > 0, `${name} 的 bytes`);
    assert.equal(pkg.sha256, pinnedSha256, `${name} 的 sha256`);
    assert.match(pkg.sha256, SHA256, `${name} 的 sha256`);
    assert.match(pinnedSha1, SHA1, `${name} 的 sha1`);
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === 7, `${name} 应当有 7 个来源`);
    assert.equal(new Set(pkg.urls).size, 7, `${name} 的来源有重复`);
    const hosts = new Set();
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      const parsed = new URL(url);
      assert.ok(OFFICIAL_HOSTS.has(parsed.host), `${url} 的主机不在公开来源里`);
      assert.ok(!/myqcloud\.com|cos\.|oss|github\.io/i.test(url), `${url} 不该是私有桶`);
      hosts.add(parsed.host);
      if (parsed.host === "snapshot.debian.org") {
        const match = /^\/file\/([0-9a-f]{40})\/([^/]+)$/.exec(parsed.pathname);
        assert.ok(match && match[2] === baseName(pkg.file), `snapshot 地址形状不对：${url}`);
        assert.equal(match[1], pinnedSha1, `${name} 的 snapshot 地址不是按钉死的 sha1 拼的`);
        snapshotSha1.add(match[1]);
      } else {
        assert.ok(url.endsWith("/" + pkg.file), `${url} 的路径和 ${pkg.file} 对不上`);
      }
    }
    // 用户要求：官方 + 至少两个国内镜像；生成器四个国内镜像全保留，再加腾讯云。
    assert.ok(hosts.has("deb.debian.org"), `${name} 缺官方来源 deb.debian.org`);
    for (const mirror of REQUIRED_MIRRORS) assert.ok(hosts.has(mirror), `${name} 缺镜像 ${mirror}`);
    assert.ok(hosts.has("mirrors.tencent.com"), `${name} 缺腾讯云`);
    assert.ok(hosts.has("snapshot.debian.org"), `${name} 缺 snapshot 兜底`);
    assert.equal(pkg.urls[0].startsWith("https://deb.debian.org/debian/"), true, `${name} 的第一个来源应当是官方`);
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${name} 没写 pick`);
  });
  assert.equal(snapshotSha1.size, 7, "每个包都要有自己的 snapshot sha1 地址");
});

test("pick 和 extractDebPick 同口径：exact / subtree / dest 干净、不重复、只在允许的前缀下；程序、库、copyright、数据目录都在", () => {
  const dests = new Set();
  const modes = new Map();
  const libSources = new Map();
  let subtreeRules = 0;
  for (const pkg of PACKAGES) {
    const exacts = new Set();
    for (const rule of pkg.pick) {
      const keys = Object.keys(rule).sort();
      const hasExact = keys.includes("exact");
      const hasSubtree = keys.includes("subtree");
      assert.ok(hasExact !== hasSubtree, `${pkg.file}：规则必须且只能写 exact 或 subtree 其中一种：${JSON.stringify(rule)}`);
      if (hasExact) {
        assert.deepEqual(keys, ["dest", "exact", "mode"], `${pkg.file}：exact 规则的字段`);
        assert.ok(clean(rule.exact) && !rule.exact.endsWith(".deb"), `${rule.exact} 不干净`);
        assert.ok(clean(rule.dest), `${rule.dest} 不干净`);
        assert.equal(exacts.has(rule.exact), false, `${pkg.file} 里 exact 重复：${rule.exact}`);
        exacts.add(rule.exact);
        assert.ok(rule.mode === 0o755 || rule.mode === 0o644, `${rule.dest} 的 mode 不对`);
        modes.set(rule.dest, rule.mode);
      } else {
        subtreeRules += 1;
        assert.ok(keys.includes("exclude"), `${pkg.file}：数据子树要带 exclude（顶替的 styles.xml 不能从包里取）`);
        for (const key of keys) assert.ok(["subtree", "exclude", "dest"].includes(key), `${pkg.file}：subtree 规则多写了 ${key}`);
        assert.ok(clean(rule.subtree), `${rule.subtree} 不干净`);
        if (rule.dest !== undefined) assert.ok(clean(rule.dest), `${rule.dest} 不干净`);
        assert.ok(Array.isArray(rule.exclude) && rule.exclude.length > 0, `${rule.subtree} 的 exclude`);
        for (const pattern of rule.exclude) assert.ok(typeof pattern === "string" && pattern.length > 0 && clean(pattern), `exclude 不干净：${pattern}`);
      }
      const dest = rule.dest ?? rule.subtree;
      assert.equal(dests.has(dest), false, `dest 冲突：${dest}`);
      dests.add(dest);
      // 子树规则的根目录本身可以是 usr/share/pandoc/data（它下面的文件都落在 usr/share/pandoc/data/ 下）。
      assert.ok(["bin/", "lib/", "LICENSES/"].some((prefix) => dest.startsWith(prefix)) || dest === DATA_PREFIX || dest.startsWith(`${DATA_PREFIX}/`),
        `落盘路径不在允许的前缀下：${dest}`);
    }
    assert.equal(modes.get(`LICENSES/${baseName(pkg.file).split("_")[0]}_copyright`), 0o644, `${pkg.file} 没取自己的 copyright`);
    for (const rule of pkg.pick) if (rule.exact && rule.exact.includes("/lib/aarch64-linux-gnu/")) libSources.set(rule.dest, rule.exact);
  }
  assert.equal(subtreeRules, 1, "只该有一条 subtree 规则（pandoc-data 的数据目录）");
  const dataRule = PACKAGES.find((pkg) => baseName(pkg.file).startsWith("pandoc-data_")).pick.find((rule) => rule.subtree);
  assert.deepEqual(dataRule, { subtree: DATA_PREFIX, exclude: ["docx/word/styles.xml"] });
  assert.equal(dests.has(STYLES), false, `${STYLES} 不能从包里取（附件给的是补了东亚字体的那一份，copySupport 遇到同名会报错）`);
  assert.equal(dests.has(TEMPLATE), false, `${TEMPLATE} 不在包里，是附件`);
  assert.equal(modes.get("bin/pandoc"), 0o755, "缺可执行文件 bin/pandoc");
  const libs = [...libSources.keys()];
  assert.deepEqual(libs.sort(), ["lib/libffi.so.8", "lib/libgmp.so.10", "lib/liblua5.4.so.0", "lib/libnuma.so.1", "lib/libyaml-0.so.2"]);
  for (const lib of libs) {
    const soname = baseName(lib);
    assert.equal(ENGINE_GLIBC241_LIBS.includes(soname), false, `${soname} 应当由 engine/glibc241 提供，不该再取`);
    assert.equal(modes.get(lib), 0o755, `${lib} 的 mode 不对`);
    assert.equal(baseName(libSources.get(lib)).startsWith(soname), true, `${lib} 该取包里的真文件（soname 软链指向的那一个）`);
    assert.notEqual(baseName(libSources.get(lib)), soname, `${lib} 取的应当是真文件而不是软链`);
  }
  assert.equal(libs.includes("lib/liblua5.4-c++.so.0"), false, "pandoc 不 NEEDED liblua5.4-c++，不该取");
});

test("头部写的数字 = 清单里算出来的 = 导出的常量（下载字节、整组指纹）；装好 = 取件 + 附件 = 附件目录里的实际文件", () => {
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = ([0-9a-z]+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(download, 27432972);
  assert.equal(module.PANDOC_DOWNLOAD_BYTES, download);
  assert.equal(header("PANDOC_DOWNLOAD_BYTES"), String(download));
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(module.PANDOC_PACKAGES_SHA256, fingerprint);
  assert.equal(header("PANDOC_PACKAGES_SHA256"), fingerprint);
  assert.match(text, /^\/\/   PANDOC_PICK_BYTES = 214620934 /m);
  assert.match(text, /^\/\/   PANDOC_PICK_FILES = 190 /m);
  assert.match(text, /^\/\/   PANDOC_INSTALLED_BYTES = 215236547 /m);
  assert.match(text, /^\/\/   PANDOC_CONTENT_SHA256 = 5305248f62e8cfb5a3cc384986fdc681f3f821ea96798e551cedf13c05f546d1$/m);
  assert.match(text, /^\/\/   PANDOC_INSTALLED_FILES = 200 /m);
  const support = walkFiles(SUPPORT);
  const supportBytes = support.reduce((sum, item) => sum + statSync(item.full).size, 0);
  assert.equal(support.length, module.PANDOC_SUPPORT_FILES);
  assert.equal(supportBytes, module.PANDOC_SUPPORT_BYTES);
  assert.equal(module.PANDOC_INSTALLED_BYTES, module.PANDOC_PICK_BYTES + module.PANDOC_SUPPORT_BYTES);
  assert.equal(module.PANDOC_INSTALLED_FILES, module.PANDOC_PICK_FILES + module.PANDOC_SUPPORT_FILES);
  // 取件 = bin/pandoc + 7 份 copyright + 5 个库 + 数据目录 177 个（178 个减去被附件顶替的 styles.xml）。
  assert.equal(1 + 7 + 5 + 177, module.PANDOC_PICK_FILES);
});

test("附件目录恰好是生成器产的那 10 个文件：没有多的、没有软链、都是 0644；许可全文和两个数据文件的 sha256 钉死", () => {
  const support = walkFiles(SUPPORT);
  assert.deepEqual(support.map((item) => item.rel), EXPECTED_SUPPORT);
  for (const item of support) {
    assert.equal(lstatSync(item.full).mode & 0o777, 0o644, `${item.rel} 的权限`);
    const content = readFileSync(item.full);
    if (item.rel !== "SOURCES.txt") assert.equal(sha256(content), PINNED_LICENSES[item.rel], `${item.rel} 的 sha256`);
    assert.equal(content.includes(0), false, `${item.rel} 不该有 NUL`);
  }
  for (const name of PINNED) {
    assert.equal(EXPECTED_SUPPORT.includes(`LICENSES/${name[0]}_copyright`), false, `${name[0]} 的 copyright 该从包里取，附件里不该有（会撞名）`);
  }
  const gpl3 = readFileSync(join(SUPPORT, "LICENSES", "GPL-3"), "utf8");
  assert.match(gpl3, /^\s*GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/m);
  assert.match(gpl3, /END OF TERMS AND CONDITIONS/);
  const copying = readFileSync(join(SUPPORT, "LICENSES", "pandoc-upstream_COPYING.md"), "utf8");
  assert.match(copying, /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/);
  const copyright = readFileSync(join(SUPPORT, "LICENSES", "pandoc-upstream_COPYRIGHT"), "utf8");
  assert.match(copyright, /Copyright \(C\) 2006-2023 John MacFarlane/);
  assert.match(copyright, /GPL/, "上游 COPYRIGHT 没提 GPL");
});

test("styles.xml：13 处 <w:rFonts> 都写了 w:eastAsia=\"宋体\"，w:lang 的语言代码没被当成字体改掉", () => {
  const styles = readFileSync(join(SUPPORT, STYLES), "utf8");
  const fonts = [...styles.matchAll(/<w:rFonts\b([^>]*)\/?>/g)].map((match) => match[1]);
  assert.equal(fonts.length, 13, `rFonts 的数量应当是 13，现在是 ${fonts.length}`);
  for (const attrs of fonts) {
    assert.match(attrs, /\bw:eastAsia="宋体"/, `<w:rFonts${attrs}> 没写东亚字体`);
  }
  assert.equal((styles.match(/w:eastAsia="宋体"/g) || []).length, 13, "补上的 w:eastAsia=\"宋体\" 应当恰好 13 处");
  assert.match(styles, /<w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA" \/>/, "w:lang 的语言代码不该被动");
  assert.match(styles, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.equal(styles.endsWith("</w:styles>\n"), true);
});

test("zcode.latex：没有 lmodern，CJK 主 / 黑 / 等宽三套都补了 Fandol 粗斜体，$if / $for 配平", () => {
  const template = readFileSync(join(SUPPORT, TEMPLATE), "utf8");
  assert.doesNotMatch(template, /\\usepackage(?:\[[^\]]*\])?\{lmodern\}/);
  assert.match(template, /\$-- ZCode XeLaTeX: unicode-math\/fontspec already supplies font support/);
  const tail = "$if(CJKoptions)$,$endif$$for(CJKoptions)$$CJKoptions$$sep$,$endfor$";
  const song = "BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolSong-Bold.otf";
  const hei = "BoldFont=FandolHei-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolHei-Bold.otf";
  const fang = "AutoFakeBold=true,AutoFakeSlant=true";
  for (const line of [
    `\\setCJKmainfont[${song}${tail}]{$CJKmainfont$}`,
    `\\setCJKmainfont[${song}${tail}]{FandolSong-Regular.otf}`,
    `\\setCJKsansfont[${hei}${tail}]{$CJKsansfont$}`,
    `\\setCJKsansfont[${hei}${tail}]{FandolHei-Regular.otf}`,
    `\\setCJKmonofont[${fang}${tail}]{$CJKmonofont$}`,
    `\\setCJKmonofont[${fang}${tail}]{FandolFang-Regular.otf}`,
  ]) {
    assert.equal(template.split(line).length - 1, 1, `zcode.latex 里应当恰好出现一次：${line}`);
  }
  // CJKmainfont 默认值：不给 CJKmainfont 时走 $else$ 默认 FandolSong 分支；xeCJK 的 space 选项无条件传（不再被 $if(CJKmainfont)$ 包住）。
  assert.match(template, /\$if\(CJKmainfont\)\$\n\s+\\setCJKmainfont\[[^\]]*\]\{\$CJKmainfont\$\}\n\s+\$else\$\n\s+\\setCJKmainfont\[[^\]]*\]\{FandolSong-Regular\.otf\}\n\s+\$endif\$/);
  assert.ok(template.includes("\\PassOptionsToPackage{space}{xeCJK}"), "模板要传 xeCJK space 选项");
  assert.ok(!template.includes("$if(CJKmainfont)$\n\\PassOptionsToPackage{space}{xeCJK}"), "xeCJK space 选项不该再被 $if(CJKmainfont)$ 包住");
  assert.equal(template.split("\\usepackage{xeCJK}").length - 1, 1, "xeCJK 在 XeLaTeX 分支恰好加载一次");
  for (const [opening, closing] of [["$if(", "$endif$"], ["$for(", "$endfor$"]]) {
    const opens = template.split(opening).length - 1;
    const closes = template.split(closing).length - 1;
    assert.equal(opens, closes, `${opening} 和 ${closing} 不配平`);
  }
  assert.match(template, /\\begin\{document\}/);
  assert.match(template, /\\end\{document\}\n$/);
});

test("安装内容指纹 PANDOC_CONTENT_SHA256 = sha256(包组指纹 + 换行 + 附件指纹 + 换行)，任一 support 附件改动都会改变它；PANDOC_DATA_DIR 文案不误称环境变量", () => {
  const support = walkFiles(SUPPORT);
  const expectedSupportSha = sha256(support.map((item) => `${item.rel} ${sha256(readFileSync(item.full))}\n`).sort().join(""));
  assert.equal(expectedSupportSha, module.PANDOC_SUPPORT_SHA256, "PANDOC_SUPPORT_SHA256 必须等于按目录实算的附件指纹");
  const expectedContentSha = sha256(`${module.PANDOC_PACKAGES_SHA256}\n${module.PANDOC_SUPPORT_SHA256}\n`);
  assert.equal(expectedContentSha, module.PANDOC_CONTENT_SHA256);
  assert.notEqual(module.PANDOC_CONTENT_SHA256, module.PANDOC_PACKAGES_SHA256, "内容指纹不再等于只算 deb 的组指纹（support 已纳入）");
  // 任意一个 support 文件改一字节 -> supportSha 与 contentSha 都变（模拟 support 变更但包不变，安装指纹必须跟着变）。
  const sample = support[0];
  const mutatedLines = support.map((item) => {
    const digest = item === sample ? "0".repeat(64) : sha256(readFileSync(item.full));
    return `${item.rel} ${digest}\n`;
  }).sort().join("");
  const mutatedSupportSha = sha256(mutatedLines);
  const mutatedContentSha = sha256(`${module.PANDOC_PACKAGES_SHA256}\n${mutatedSupportSha}\n`);
  assert.notEqual(mutatedSupportSha, module.PANDOC_SUPPORT_SHA256);
  assert.notEqual(mutatedContentSha, module.PANDOC_CONTENT_SHA256);
  // 说明文字明确：PANDOC_DATA_DIR / PANDOC_DEFAULT_DATA_DIR 是默认数据目录路径常量，不是环境变量也不是 --data-dir 值。
  assert.ok(text.includes("PANDOC_DEFAULT_DATA_DIR") && text.includes("不是环境变量名"));
  assert.ok(!text.includes("是用户数据目录路径"), "头注释不能再把 PANDOC_DATA_DIR 说成用户数据目录路径（易误认为环境变量或 --data-dir）");
});

test("SOURCES.txt：写清每个包的来源、版本、字节数、sha256、取件规则、许可、许可全文来源、对应源码；没有本机路径", () => {
  const sources = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
  assert.match(sources, /^外置 Pandoc 的来源说明（engine\/cli\/pandoc-support\/SOURCES\.txt）——由 tools\/build-pandoc-packages\.py 生成/m);
  for (const pkg of PACKAGES) {
    assert.ok(sources.includes(`${pkg.file} | ${pkg.bytes} | ${pkg.sha256}`), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的归档路径 / 字节 / sha256`);
    for (const url of pkg.urls) assert.ok(sources.includes(url), `SOURCES.txt 里没有来源 ${url}`);
    for (const rule of pkg.pick) {
      if (rule.exact) assert.ok(sources.includes(`${rule.dest} <- ${rule.exact}`), `SOURCES.txt 里没有取件规则 ${rule.exact}`);
      else assert.ok(sources.includes(`${rule.subtree}/** <- ${rule.subtree}（排除：${rule.exclude.join("、")}）`), "SOURCES.txt 里没有数据子树的规则");
    }
  }
  for (const [name] of PINNED) assert.ok(sources.includes(`LICENSES/${name}_copyright`), `SOURCES.txt 里没有 ${name} 的 copyright`);
  assert.ok(sources.includes("https://deb.debian.org/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb"), "没写许可全文的来源 base-files");
  assert.ok(sources.includes("893616b7ce203a05a0528652f7d754cc5e3de7e8eff3b396f95383a5b8b1c668"), "没写 base-files 的 sha256");
  for (const [relative, digest] of Object.entries(PINNED_SOURCES)) {
    assert.ok(sources.includes(digest), `SOURCES.txt 里没有 ${relative} 的 sha256`);
  }
  assert.ok(sources.includes("https://raw.githubusercontent.com/jgm/pandoc/3.1.11.1/COPYING.md"), "没写上游 COPYING.md 的来源");
  assert.ok(sources.includes("https://api.github.com/repos/jgm/pandoc/contents/COPYRIGHT?ref=3.1.11.1"), "没写上游 COPYRIGHT 的备用来源");
  // 对应源码：7 个交付 deb 的直接源码文件名都在，且不在任何一处声称两个顶层源码包就是完整对应源码。
  for (const dsc of ["pandoc_3.1.11.1+ds-2.dsc", "haskell-pandoc_3.1.11.1-3.dsc", "libffi_3.4.8-2.dsc", "gmp_6.3.0+dfsg-3.dsc", "lua5.4_5.4.7-1.dsc",
    "numactl_2.0.19-1.dsc", "libyaml_0.2.5-2.dsc"]) {
    assert.ok(sources.includes(dsc), `SOURCES.txt 里没有对应源码 ${dsc}`);
  }
  for (const needle of ["宋体", "zcode.latex", "lmodern", "FandolSong-Regular.otf", "FandolSong-Bold.otf", "GLIBC_2.38", "GLIBC_2.41", "/usr/share/pandoc",
    "--data-dir", "PANDOC_REDIRECT", "GPL-3", "LGPL-2.1", "对应源码", "engine/glibc241",
    // 审查要求：明确两个顶层源码包不完整、不作法律完成判断、写明 README 入口归主线、区分前期真机记录与本工作副本未测项。
    "为什么两个顶层源码包不够", "不是法律意见", "不声明「GPL / LGPL 合规已完成」", "README 属于主线 README 工作",
    "本工作副本未做", "在离线核对里核了生成规则与模板语法配平", "离线核对不运行 xelatex",
    // P2：PANDOC_DATA_DIR 非环境变量说明、安装内容指纹、离线 check 与联网 verify 分离、glibcSourcesChecked。
    "不是环境变量名或环境变量值", "PANDOC_CONTENT_SHA256", "PANDOC_UNPACK_PEAK_BYTES", "453678293",
    "1. 离线核对（--check", "2. 联网来源核对（--verify-sources", "离线核对只说明本地字节、闭包与清单自洽，不证明任何下载 URL 当前在线可达",
    "glibcSourcesChecked", "1147/1149", "raw.githubusercontent.com", "api.github.com"]) {
    assert.ok(sources.includes(needle), `SOURCES.txt 里没有「${needle}」`);
  }
  assert.doesNotMatch(sources, /\/Users\/|\/home\/[a-z]/, "SOURCES.txt 不该带本机路径");
  assert.doesNotMatch(sources, /engine\/engine\//);
  assert.equal(sources.endsWith("\n"), true);
});

test("对应源码机器清单：181 个源码包与 .buildinfo / libghcBuildDeps / sources 自洽，每个文件哈希与每个 URL 都在 SOURCES.txt 里，--verify-sources 资产清单覆盖 100% URL", () => {
  assert.equal(sha256(readFileSync(MANIFEST_JSON)), SOURCE_MANIFEST_SHA256, "pandoc-corresponding-sources.json 的 sha256 变了");
  const manifest = JSON.parse(readFileSync(MANIFEST_JSON, "utf8"));
  const sources = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
  assert.equal(manifest.sources.length, 181);
  assert.equal(Object.keys(manifest.libghcBuildDeps).length, 171);
  assert.equal(manifest.provenance.buildinfoSha256, BUILDINFO_SHA256);

  const libghcInSources = {};
  const seenSources = new Set();
  const allSourceUrls = new Set();
  let fileCount = 0;
  for (const s of manifest.sources) {
    const key = `${s.source} ${s.version}`;
    assert.equal(seenSources.has(key), false, `${key} 重复`);
    seenSources.add(key);
    assert.ok(sources.includes(`源码包 ${s.source}  版本 ${s.version}`), `SOURCES.txt 缺 ${key}`);
    assert.ok(sources.includes(s.copyrightUrl), `SOURCES.txt 缺许可入口 ${s.copyrightUrl}`);
    assert.ok(sources.includes(s.browseUrl), `SOURCES.txt 缺浏览入口 ${s.browseUrl}`);
    for (const bp of s.binaryPackages) {
      if (bp.name.startsWith("libghc-") && bp.name.endsWith("-dev")) libghcInSources[bp.name] = bp.version;
    }
    for (const f of s.files) {
      fileCount += 1;
      for (const needle of [f.name, String(f.bytes), f.sha256, f.sha1]) {
        assert.ok(sources.includes(needle), `SOURCES.txt 缺 ${key} 的 ${needle}`);
      }
      assert.ok(f.urls.length >= 2);
      for (const url of f.urls) {
        assert.ok(url.startsWith("https://snapshot.debian.org/"), `${url} 不是 snapshot 下载地址`);
        assert.ok(sources.includes(url), `SOURCES.txt 缺下载地址 ${url}`);
        allSourceUrls.add(url);
      }
    }
  }
  assert.deepEqual(libghcInSources, manifest.libghcBuildDeps, "sources 里的 libghc-dev 与 libghcBuildDeps 不一致");
  assert.equal(fileCount, 544);
  // 1088 个按文件计的 URL 项里有 2 个完全相同的地址（haskell-pandoc 3.1.11.1-2 与 3.1.11.1-3 共用同一份 .orig.tar.gz，sha1/sha256 一致），去重后 1086 个。
  assert.equal(allSourceUrls.size, 1086);

  // 关键静态源码包一个都不能少：链入的 libghc-pandoc-dev 是 3.1.11.1-2，数据包 pandoc-data 源码是 3.1.11.1-3，两个版本都在清单里。
  for (const [src, ver] of [
    ["pandoc", "3.1.11.1+ds-2"], ["haskell-pandoc", "3.1.11.1-2"], ["haskell-pandoc", "3.1.11.1-3"],
    ["ghc", "9.6.6-2"], ["libffi", "3.4.8-2"], ["gmp", "2:6.3.0+dfsg-3"], ["lua5.4", "5.4.7-1"],
    ["numactl", "2.0.19-1"], ["libyaml", "0.2.5-2"], ["glibc", "2.41-12+deb13u5"], ["zlib", "1:1.3.dfsg+really1.3.1-1+deb13u1"],
  ]) {
    assert.ok(seenSources.has(`${src} ${ver}`), `对应源码清单缺 ${src} ${ver}`);
  }

  // 离线调用生成器的 build_verify_assets：证明 --verify-sources 实际探测的 URL 集合 = 全部对应源码 URL ∪ 包/许可/.buildinfo URL，一条不漏。
  const pyProbe = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('bpg', sys.argv[1])",
    "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "manifest, assets = m.build_verify_assets(m.Path(sys.argv[2]), m.Path(sys.argv[3]), m.Path(sys.argv[4]))",
    "urls = sorted({u for a in assets for u in a['urls']})",
    "src_urls = sorted({u for s in manifest['sources'] for f in s['files'] for u in f['urls']})",
    "entry_count = sum(len(a['urls']) for a in assets)",
    "src_entry_count = sum(len(f['urls']) for s in manifest['sources'] for f in s['files'])",
    "print(json.dumps({'assetCount': len(assets), 'urls': urls, 'entryCount': entry_count, 'srcEntryCount': src_entry_count, 'srcUrlCount': len(src_urls), 'allSrcInVerify': set(src_urls) <= set(urls)}))",
  ].join("\n");
  const probe = spawnSync(PYTHON, ["-I", "-c", pyProbe, GENERATOR, root, CACHE, join(root, "sources")], { encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout.trim());
  assert.equal(info.srcEntryCount, 1088);
  assert.equal(info.srcUrlCount, 1086);
  assert.equal(info.allSrcInVerify, true, "--verify-sources 漏掉了对应源码清单里的 URL");
  assert.equal(info.entryCount, 1149, `--verify-sources 探测任务应有 1149 条（49 个 deb + 7 个 base-files + 4 个上游许可 + 1 个 buildinfo + 1088 个源码 URL 项），现在 ${info.entryCount}`);
  assert.equal(info.urls.length, 1147, `去重后应有 1147 个不同 URL（共用 orig.tar.gz 的两处各重复 1 个地址），现在 ${info.urls.length}`);
  assert.equal(info.assetCount, 555);
});

test("sources/ 里的上游 COPYRIGHT / COPYING.md 和 base-files：在、sha256 钉死、没有多余文件", () => {
  const files = walkFiles(SOURCES);
  assert.deepEqual(files.map((item) => item.rel), Object.keys(PINNED_SOURCES).sort());
  for (const item of files) assert.equal(sha256(readFileSync(item.full)), PINNED_SOURCES[item.rel], `${item.rel} 的 sha256`);
});

test("本机缓存里有 .deb 时逐个核字节数和 sha256（7 个包都要核到）", () => {
  if (!hasPandocCache) return false;
  const cached = walkFiles(CACHE);
  let checked = 0;
  for (const [name, , file, bytes, digest] of PINNED) {
    const hit = cached.find((item) => baseName(item.rel) === baseName(file));
    assert.ok(hit, `缓存里没有 ${baseName(file)}`);
    const data = readFileSync(hit.full);
    assert.equal(data.length, bytes, `${name} 的字节数和清单对不上`);
    assert.equal(sha256(data), digest, `${name} 的 sha256 和清单对不上`);
    checked += 1;
  }
  assert.equal(checked, 7, `缓存里只核到了 ${checked} 个包`);
}, { allowSkip: true });

test("生成器 --self-test 退出码 0（内存里拼假 .deb，核安全解析和 pick 模拟的拒绝路径）", () => {
  const result = runGenerator(["--self-test"]);
  assert.equal(result.status, 0, `--self-test 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^ok：自测 \d+ 项通过/m);
});

test("生成器 --check 退出码 0（不联网、不写：产物和现在重新算出来的一字不差），跑前跑后产物一个字节没变", () => {
  if (!hasPandocCache) return false;
  const watched = [file, ...walkFiles(SUPPORT).map((item) => item.full), ...walkFiles(SOURCES).map((item) => item.full)];
  const before = snapshot(watched);
  const result = runGenerator(["--check", ...locateArgs]);
  assert.equal(result.status, 0, `--check 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^ok：/m, "生成器 --check 没有输出 ok");
  assert.deepEqual([...snapshot(watched)], [...before], "--check 改动了产物");
  assert.equal(walkFiles(SOURCES).length, Object.keys(PINNED_SOURCES).length, "--check 往 sources/ 里写了东西");
}, { allowSkip: true });

test("release --check 缺真实缓存 deb 时必定硬失败（退出非 0），不联网补、不跳过、不写缓存（本用例不依赖本机是否有缓存，永不跳过）", () => {
  const emptyCache = mkdtempSync(join(tmpdir(), "pandoc-empty-cache-"));
  try {
    const result = runGenerator(["--check", "--cache", emptyCache]);
    assert.notEqual(result.status, 0, "空缓存目录下 --check 必须失败，绝不能跳过或联网下载");
    assert.match(result.stderr, /缓存里没有/, result.stderr);
    assert.deepEqual(readdirSync(emptyCache), [], "--check 在缺缓存时不许往缓存目录写任何东西");
  } finally {
    rmSync(emptyCache, { recursive: true, force: true });
  }
});

test("--check 只报不改：产物被改一个字节 / 多一个文件 / 少一个文件，都报出来，而且不会动它（最小沙盒，不整拷 engine/tools）", () => {
  if (!hasPandocCache) return false;
  const scratch = mkdtempSync(join(tmpdir(), "pandoc-check-"));
  try {
    // 只拷 --check 真正读的产物、附件、生成器脚本、来源清单 JSON 与 sources/（约 1 MB），不整拷几百 MB 的 engine/ 和 tools/。
    // --glibc 通过 locateArgs 只读指向真实 engine/glibc241，不复制 glibc 库文件。
    mkdirSync(join(scratch, "engine", "cli"), { recursive: true });
    copyFileSync(file, join(scratch, "engine", "cli", "pandoc-packages.mjs"));
    cpSync(SUPPORT, join(scratch, "engine", "cli", "pandoc-support"), { recursive: true });
    mkdirSync(join(scratch, "tools"), { recursive: true });
    copyFileSync(GENERATOR, join(scratch, "tools", "build-pandoc-packages.py"));
    copyFileSync(MANIFEST_JSON, join(scratch, "tools", "pandoc-corresponding-sources.json"));
    cpSync(SOURCES, join(scratch, "sources"), { recursive: true });
    const copiedBytes = walkFiles(scratch).reduce((sum, item) => sum + statSync(item.full).size, 0);
    assert.ok(copiedBytes < 20 * 1024 * 1024, `篡改沙盒体积应远小于几百 MB（<20 MB），实际 ${copiedBytes} 字节`);
    const args = ["--check", "--repo-root", scratch, ...locateArgs];
    const tampered = join(scratch, "engine", "cli", "pandoc-support", "LICENSES", "GPL-3");
    const original = readFileSync(tampered);
    const expectReport = (label, expected) => {
      const result = runGenerator(args);
      assert.notEqual(result.status, 0, `${label}：--check 应当报错`);
      assert.match(result.stderr, expected, `${label}：--check 没报出该报的：\n${result.stderr}`);
    };
    // 先确认原样的副本能过。
    const cleanRun = runGenerator(args);
    assert.equal(cleanRun.status, 0, `原样的副本 --check 应当通过：\n${cleanRun.stdout}\n${cleanRun.stderr}`);
    // 1. 改一个字节。
    writeFileSync(tampered, Buffer.concat([original.subarray(0, 40), Buffer.from([original[40] ^ 0x20]), original.subarray(41)]));
    expectReport("改一个字节", /LICENSES\/GPL-3 和现在重新生成的不一样/);
    assert.notEqual(sha256(readFileSync(tampered)), sha256(original), "--check 把改过的文件改回去了");
    // 2. 多放一个文件。
    const extra = join(scratch, "engine", "cli", "pandoc-support", "LICENSES", "stray.txt");
    writeFileSync(extra, "stray\n");
    expectReport("多一个文件", /LICENSES\/stray\.txt 不该在这里/);
    assert.equal(existsSync(extra), true, "--check 把多出来的文件删了");
    // 3. 少一个文件 + 清单文件被手改。
    rmSync(extra);
    writeFileSync(tampered, original);
    rmSync(join(scratch, "engine", "cli", "pandoc-support", "SOURCES.txt"));
    expectReport("少一个文件", /SOURCES\.txt 不在/);
    assert.equal(existsSync(join(scratch, "engine", "cli", "pandoc-support", "SOURCES.txt")), false, "--check 把缺的文件补上了");

    // 4. 来源清单 JSON 或 .buildinfo 原文被改一个字节，--check 也必须报（不能只看附件产物）。
    rmSync(join(scratch, "engine", "cli", "pandoc-support", "SOURCES.txt"), { force: true });
    cpSync(join(root, "engine", "cli", "pandoc-support", "SOURCES.txt"), join(scratch, "engine", "cli", "pandoc-support", "SOURCES.txt"));
    const manifestCopy = join(scratch, "tools", "pandoc-corresponding-sources.json");
    const manifestOrig = readFileSync(manifestCopy);
    writeFileSync(manifestCopy, Buffer.concat([manifestOrig, Buffer.from(" ")]));
    expectReport("改对应源码清单 JSON", /pandoc-corresponding-sources\.json 的 sha256/);
    writeFileSync(manifestCopy, manifestOrig);
    const binfoCopy = join(scratch, "sources", "buildinfo", "pandoc_3.1.11.1+ds-2_arm64.buildinfo");
    const binfoOrig = readFileSync(binfoCopy);
    writeFileSync(binfoCopy, Buffer.from(binfoOrig.toString("utf8").replace("libghc-pandoc-dev (= 3.1.11.1-2)", "libghc-pandoc-dev (= 3.1.11.1-3)")));
    expectReport("改 .buildinfo 版本字段", /\.buildinfo 的字节 \/ sha256 与钉值不符|sha256/);
    writeFileSync(binfoCopy, binfoOrig);

    // 5. 即使把 .buildinfo 文件和生成器钉值一起骗过，sources/ 里多放来源不明文件也要报。
    writeFileSync(join(scratch, "sources", "stray-source.txt"), "stray\n");
    expectReport("sources/ 多出来源不明文件", /sources\/stray-source\.txt 不该在这里/);
    rmSync(join(scratch, "sources", "stray-source.txt"));
    // 6. 附件内容改动而 CATALOG sha256 未同步时 --check 也抓出来（P1-3 防护：改模板字节即改 pandoc-packages.mjs 现算结果）。
    const templateCopy = join(scratch, "engine", "cli", "pandoc-support", "usr/share/pandoc/data/templates/zcode.latex");
    const templateOrig = readFileSync(templateCopy);
    writeFileSync(templateCopy, Buffer.concat([templateOrig, Buffer.from("% comment changed\n")]));
    expectReport("改附件 zcode.latex 模板字节", /zcode\.latex 和现在重新生成的不一样/);
    writeFileSync(templateCopy, templateOrig);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, { allowSkip: true });

test("缓存里有坏包时 --check 报错，而且不联网、不修、不往缓存里写", () => {
  if (!hasPandocCache) return false;
  const scratch = mkdtempSync(join(tmpdir(), "pandoc-cache-"));
  try {
    // 把 7 个包拷进一个临时缓存，再把 libnuma1 改坏一个字节：--check 必须报「对不上」。
    const cached = walkFiles(CACHE);
    for (const [name, , file] of PINNED) {
      const hit = cached.find((item) => baseName(item.rel) === baseName(file));
      writeFileSync(join(scratch, baseName(file)), readFileSync(hit.full));
    }
    const broken = join(scratch, "libnuma1_2.0.19-1_arm64.deb");
    const data = readFileSync(broken);
    const corrupted = Buffer.concat([data.subarray(0, 100), Buffer.from([data[100] ^ 0x01]), data.subarray(101)]);
    writeFileSync(broken, corrupted);
    const before = snapshot(walkFiles(scratch).map((item) => item.full));
    const result = runGenerator(["--check", "--cache", scratch, "--glibc", GLIBC]);
    assert.notEqual(result.status, 0, "缓存里有坏包时 --check 应当报错");
    assert.match(result.stderr, /不对：缓存里的 libnuma1_2\.0\.19-1_arm64\.deb 和清单对不上/, `--check 该报坏包：\n${result.stderr}`);
    assert.equal(sha256(readFileSync(broken)), sha256(corrupted), "--check 把坏包修了");
    assert.deepEqual([...snapshot(walkFiles(scratch).map((item) => item.full))], [...before], "--check 动了缓存目录");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, { allowSkip: true });

if (process.env.ZCODE_PANDOC_VERIFY_SOURCES === "1") {
  test("生成器 --verify-sources 退出码 0（联网：每个来源 HEAD 核状态和字节数）", () => {
    const result = runGenerator(["--verify-sources", ...locateArgs]);
    assert.equal(result.status, 0, `--verify-sources 失败：\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /^ok：\d+\/\d+ 个地址都核过/m);
  });
}

if (skipped > 0) {
  console.log(`外置 Pandoc 的包清单、附件和来源：通过 ${passed} 组，统一跳过 ${skipped} 组缓存依赖检查（缓存目录 ${CACHE} 缺：${missingCacheDebs.join("、")}；release 请用 --require-cache 强制真实缓存）`);
} else {
  console.log(`ok：外置 Pandoc 的包清单、附件和来源（${PACKAGES.length} 个包、${passed} 组检查）全部通过，跳过 0`);
}
