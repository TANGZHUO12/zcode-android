#!/usr/bin/env node
// 验证外置 PHP 的包清单（engine/cli/php-packages.mjs）和附件目录（engine/cli/php-support/），
// 两个都由 tools/build-php-packages.py 生成。
//
//   node tools/test-php-packages.mjs
//
// 全部在开发机上跑，不需要手机、不需要网络、不需要下载缓存，几秒钟跑完：钉住的是生成器产物的形状和它自己的前后一致
// （头部写的数字 = 清单里的数字 = 导出的常量；附件里的扩展列表和清单里取的 .so 对得上；证书包和 engine/cli-certs 的一字不差），
// 不是把整份文件钉死。「产物和生成器算出来的一字不差」由生成器自己的 --check 管（它要缓存里的 .deb 和索引）。
//
// 当前产物是 Debian 13（trixie）+ PHP 8.4 + glibc 2.41（engine/glibc241）那一档。PHP 前缀（php8.4）、扩展目录（lib/php/20240924）
// 都是从产物里读出来的（入口 bin/php 的 exact 路径 + pick 里的 lib/php/<abi>/...），不写死版本号 / ABI；换一档只要产物形状不变也能测。
//
// 每条都对着生成器的规矩和真实出过的事写：
//   · 来源至少三个 https：主池四家（deb.debian.org、aliyun、huaweicloud、tuna）、安全池五家（多一个 security.debian.org），按包所在池拼 Filename；
//   · 校验值的形状（64 位十六进制、正整数）——解包器下载时按 bytes / sha256 逐包核；
//   · pick 规则的形状和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 是真文件、不以 / 开头、不含 ..，
//     同一个包里 exact 不重复，落盘路径只在 bin/ lib/ LICENSES/ 下面、互不冲突；
//   · 入口 bin/php 在；必选扩展齐；可选的 bcmath / bz2 / intl / gd 都在；ffi / shmop / sysv* / filter 不在；
//   · 固定路径数据 tzdata：subtree 取 usr/share/zoneinfo 下的普通文件（zone.tab、Asia/Shanghai、America/New_York、Etc/UTC 等），
//     exclude 掉 posix/**、right/**、tzdata.zi、leap-seconds.list、iso3166.tab、zone1970.tab、localtime、posixrules 等；
//     tzdata 里的软链别名（UTC、GMT、Etc/UCT、Asia/Chongqing 等）不落盘，由附件复制目标文件内容（见附件测试）；
//   · 许可全文有去处：每个被取的包的 copyright 在 LICENSES/ 下（php8.x-* 共用 php8.x-common 的那一份；libgomp1 用 gcc-14-base 的；
//     libncursesw6 用 libtinfo6 的）；
//   · glibc 2.41（engine/glibc241/）提供的包和库不在清单里（libc6、zlib1g、libz.so.1 这些）；
//   · 附件三样：模板（占位符只有 {tool} / {home}、扩展指令和 pick 的 .so 一一对应、extension_dir 和 pick 的 ABI 目录一致、
//     不设 date.timezone / memory_limit、opcache 三个开关和证书路径都在）、证书包（和 engine/cli-certs/cacert.pem 同字节）、
//     SOURCES.txt（每个包和证书的来源）；
//   · 头部写的下载 / 装好字节数、文件数、整组指纹，和清单里算出来的一致（±0）。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "php-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.PHP_PACKAGES;

let passed = 0;
const test = (name, body) => {
  try {
    body();
    passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
};

// 主池四家、安全池五家，顺序就是清单里的顺序。
const MAIN_BASES = [
  "https://deb.debian.org/debian/",
  "https://mirrors.aliyun.com/debian/",
  "https://mirrors.huaweicloud.com/debian/",
  "https://mirrors.tuna.tsinghua.edu.cn/debian/",
];
const SECURITY_BASES = [
  "https://deb.debian.org/debian-security/",
  "https://security.debian.org/debian-security/",
  "https://mirrors.aliyun.com/debian-security/",
  "https://mirrors.huaweicloud.com/debian-security/",
  "https://mirrors.tuna.tsinghua.edu.cn/debian-security/",
];
const PREFIXES = ["bin/", "lib/", "LICENSES/", "usr/share/zoneinfo/"];
// 必选扩展：common 12 个 + 各扩展包 13 个（opcache 是 Zend 扩展，也在 pick 里）。
// filter 不在里面：Debian 包里没有 filter.so（filter 编在 CLI 二进制里）。
const REQUIRED_EXTENSIONS = [
  "calendar", "ctype", "exif", "fileinfo", "ftp", "gettext", "iconv", "pdo", "phar", "posix", "sockets", "tokenizer",
  "opcache", "readline", "mbstring", "dom", "simplexml", "xml", "xmlreader", "xmlwriter", "xsl", "curl",
  "sqlite3", "pdo_sqlite", "zip",
];
const OPTIONAL_EXTENSIONS = ["bcmath", "bz2", "intl", "gd"];
const BANNED_EXTENSIONS = ["filter", "ffi", "shmop", "sysvmsg", "sysvsem", "sysvshm"];
// glibc 2.41（engine/glibc241/）里已有的包，不该再下；它们的库名也不该出现在 lib/ 的落盘路径里。
const RUNTIME_PACKAGES = ["libc6", "libgcc-s1", "libstdc++6", "libatomic1", "zlib1g", "libexpat1", "libzstd1", "liblzma5", "libbz2-1.0"];
const RUNTIME_LIBS = [
  "libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2", "libutil.so.1",
  "libnss_files.so.2", "libnss_dns.so.2", "libanl.so.1", "libnsl.so.1", "ld-linux-aarch64.so.1",
  "libgcc_s.so.1", "libstdc++.so.6", "libatomic.so.1", "libz.so.1", "libexpat.so.1", "libzstd.so.1",
  "liblzma.so.5", "libbz2.so.1.0",
];
const SUPPORT = join(root, "engine", "cli", "php-support");
const SUPPORT_TEMPLATE = join(SUPPORT, "etc", "php", "conf.d", "zz-zcode.ini.tmpl");
const SUPPORT_CERT = join(SUPPORT, "etc", "ssl", "cacert.pem");
const ENGINE_CERT = join(root, "engine", "cli-certs", "cacert.pem");
const SOURCES_TEXT = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
const TEMPLATE_TEXT = readFileSync(SUPPORT_TEMPLATE, "utf8");
const SHA256 = /^[0-9a-f]{64}$/;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;
const baseName = (path) => path.split("/").pop();
const packageName = (pkg) => baseName(pkg.file).split("_")[0];
const exactRules = () => PACKAGES.flatMap((pkg) => pkg.pick.filter((rule) => rule.exact !== undefined).map((rule) => ({ pkg, rule })));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 和 engine/cli/tar.mjs 的 globToRegExp 同一个算法：* 不跨目录、** 跨目录、? 一个字符，整段匹配。
const globToRegExp = (pattern) => {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") {
      const double = pattern[index + 1] === "*";
      while (pattern[index + 1] === "*") index += 1;
      if (double && pattern[index + 1] === "/") {
        source += "(?:.*/)?";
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
};
const destAllowed = (dest) => dest === "usr/share/zoneinfo" || PREFIXES.some((prefix) => dest.startsWith(prefix));

// 从产物里读 PHP 前缀和扩展目录，不写死版本号 / ABI。
const entryHits = exactRules().filter(({ rule }) => rule.dest === "bin/php");
assert.equal(entryHits.length, 1, "bin/php 应当恰好一条规则");
const ENTRY_EXACT = entryHits[0].rule.exact;
const PHP_COMMAND = baseName(ENTRY_EXACT);              // php8.4 / php8.2
const PHP_PREFIX = PHP_COMMAND;                         // 包名前缀：php8.4-*
const PHP_SERIES = PHP_COMMAND.replace(/^php/, "");     // 8.4 / 8.2
const extDestDirs = new Set();
for (const { rule } of exactRules()) {
  const match = /^lib\/php\/([^/]+)\/[^/]+\.so$/.exec(rule.dest);
  if (match) extDestDirs.add(match[1]);
}
assert.equal(extDestDirs.size, 1, `pick 里的扩展目录应当只有一个：${[...extDestDirs].join(" / ")}`);
const PHP_ABI = [...extDestDirs][0];
const PHP_EXT_DIR = `lib/php/${PHP_ABI}`;
const PHP_EXT_DIR_IN_DEB = `usr/lib/php/${PHP_ABI}`;
const EXTENSION_PACKAGES = ["common", "opcache", "readline", "mbstring", "xml", "curl", "sqlite3", "zip", "bcmath", "bz2", "intl", "gd"]
  .map((name) => `${PHP_PREFIX}-${name}`);
const BANNED_PACKAGES = [
  new RegExp(`^${escapeRegExp(PHP_PREFIX)}-fpm_`),
  new RegExp(`^${escapeRegExp(PHP_PREFIX)}-apache`),
  new RegExp(`^${escapeRegExp(PHP_PREFIX)}-phpdbg`),
  /^php-pear/,
  /-dev_/,
];
// php8.x-* 包里的 usr/share/doc 是指向 php8.x-common 的软链；trixie 的 libgomp1 / libncursesw6 也链到别的包。
const LICENSE_FROM = (name) => {
  if (name.startsWith(`${PHP_PREFIX}-`)) return `${PHP_PREFIX}-common`;
  if (name === "libgomp1") return "gcc-14-base";
  if (name === "libncursesw6") return "libtinfo6";
  return name;
};
/** 目录下的全部普通文件（递归）：[{ rel, full }]；遇到软链直接断言失败（copySupport 见到软链就报错）。 */
const walkFiles = (dir) => {
  const out = [];
  const walk = (current) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, item.name);
      if (item.isSymbolicLink()) assert.fail(`软链：${full}（附件里不许有，copySupport 见到就报错）`);
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) out.push({ rel: relative(dir, full).split("\\").join("/"), full });
      else assert.fail(`不是普通文件：${full}`);
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
};

test("导出齐全：数组、四个常量，头部写明是生成的、不要手改，带生成日期和生成参数", () => {
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length > 0, "PHP_PACKAGES 不是非空数组");
  for (const name of ["PHP_PACKAGES_SHA256", "PHP_DOWNLOAD_BYTES", "PHP_INSTALLED_BYTES", "PHP_INSTALLED_FILES"]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.match(text, /^\/\/ 由 tools\/build-php-packages\.py 生成（\d{4}-\d{2}-\d{2}），不要手改/m);
  assert.match(text, /^\/\/   生成：python3 -I tools\/build-php-packages\.py( --without-(bcmath|bz2|intl|gd))*$/m);
  assert.match(text, new RegExp(`^// 外置 PHP ${escapeRegExp(PHP_SERIES)}（Debian \\d+ \\w+ 官方包）的包清单：`, "m"), "头部第一行和入口的 PHP 版本对不上");
});

test("每个包的形状：file 在归档池里、urls 至少三个 https 且和所在池对得上、bytes 正整数、sha256 64 位十六进制、pick 非空", () => {
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg), ["file", "urls", "bytes", "sha256", "pick"], `${pkg.file} 的键`);
    assert.match(pkg.file, /^pool\/(?:main\/|updates\/main\/)[a-z0-9]/, `${pkg.file} 不在 pool/main 或 pool/updates/main 下`);
    assert.ok(pkg.file.endsWith("_arm64.deb") || pkg.file.endsWith("_all.deb"), `${pkg.file} 不是 arm64 / all 的 .deb`);
    const bases = pkg.file.startsWith("pool/updates/") ? SECURITY_BASES : MAIN_BASES;
    assert.ok(pkg.urls.length >= 3, `${pkg.file} 的来源少于三个`);
    assert.equal(new Set(pkg.urls).size, pkg.urls.length, `${pkg.file} 的来源有重复`);
    // 最后一个是 Debian 官方的历史归档兜底（1.7.2 加）：按文件的 SHA1 存，常规镜像上的旧版本被安全更新顶掉之后还下得到。
    // 开发机上有下载缓存时顺带核一下那个 SHA1 就是缓存里那个包的（没有缓存只核形状）。
    const debName = baseName(pkg.file);
    const snapshot = pkg.urls[pkg.urls.length - 1];
    const cached = join(process.env.ZCODE_DEPS_CACHE || join(homedir(), ".zcode-android", "deps-cache", "php-trixie"), debName);
    const digest = existsSync(cached) ? createHash("sha1").update(readFileSync(cached)).digest("hex") : null;
    const expected = digest ? `https://snapshot.debian.org/file/${digest}/${debName}` : null;
    if (expected) assert.equal(snapshot, expected, `${pkg.file} 的兜底地址里的 SHA1 不是缓存里那个包的`);
    assert.match(snapshot, new RegExp(`^https://snapshot\\.debian\\.org/file/[0-9a-f]{40}/${escapeRegExp(debName)}$`), `${pkg.file} 的最后一个来源应该是 snapshot.debian.org 的兜底地址`);
    for (const url of pkg.urls.slice(0, -1)) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      assert.ok(bases.some((base) => base + pkg.file === url), `${url} 不是 ${pkg.file} 对应池里的来源`);
      assert.ok(!/myqcloud\.com|\/cos[-.]/i.test(url), `${url} 像私有桶`);
    }
    assert.ok(!/myqcloud\.com|\/cos[-.]/i.test(snapshot), `${snapshot} 像私有桶`);
    assert.ok(isPositiveInteger(pkg.bytes), `${pkg.file} 的 bytes`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256`);
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没有 pick`);
  }
  assert.equal(new Set(PACKAGES.map((pkg) => pkg.file)).size, PACKAGES.length, "有重复的包");
});

test("pick 规则的形状：exact / subtree 二选一，不以 / 开头、不含 ..，落盘路径在 bin/ lib/ LICENSES/ 下", () => {
  for (const pkg of PACKAGES) {
    for (const rule of pkg.pick) {
      const where = `${baseName(pkg.file)} ${JSON.stringify(rule)}`;
      assert.ok(rule.exact !== undefined || rule.subtree !== undefined, `${where} 既没有 exact 也没有 subtree`);
      assert.ok(rule.exact === undefined || rule.subtree === undefined, `${where} exact 和 subtree 都有`);
      for (const path of [rule.exact, rule.subtree]) {
        if (path === undefined) continue;
        assert.equal(typeof path, "string", `${where} 路径不是字符串`);
        assert.ok(path.length > 0, `${where} 路径是空的`);
        assert.ok(!path.startsWith("/"), `${where} 以 / 开头`);
        assert.ok(!path.includes("\\") && !path.includes("\0"), `${where} 带反斜杠或空字节`);
        assert.ok(!path.split("/").includes(".."), `${where} 带 ..`);
      }
      assert.equal(typeof rule.dest, "string", `${where} 的 dest`);
      assert.ok(destAllowed(rule.dest), `${where} 的 dest 不在 ${PREFIXES.join(" ")} 下`);
      assert.ok(!rule.dest.startsWith("/") && !rule.dest.split("/").includes("..") && !rule.dest.endsWith("/"), `${where} 的 dest 写得不对`);
      if (rule.subtree !== undefined) {
        assert.ok(!rule.mode, `${where} 子树规则不该带 mode`);
        if (rule.exclude !== undefined) {
          assert.ok(Array.isArray(rule.exclude) && rule.exclude.every((pattern) => typeof pattern === "string" && pattern !== ""), `${where} 的 exclude`);
        }
      }
      if (rule.exact !== undefined) {
        assert.ok(rule.mode === 0o755 || rule.mode === 0o644, `${where} 的 mode 应当是 0o755 或 0o644`);
      }
    }
  }
});

test("同一个包里 exact 不重复（重复的第二条永远匹配不上，解包器会报缺文件）", () => {
  for (const pkg of PACKAGES) {
    const seen = new Set();
    for (const rule of pkg.pick) {
      if (rule.exact === undefined) continue;
      assert.ok(!seen.has(rule.exact), `${baseName(pkg.file)} 里 ${rule.exact} 出现了两次`);
      seen.add(rule.exact);
    }
  }
});

test("落盘路径互不冲突：没有两个规则写同一个文件，也没有哪个文件落进别人的子树里（后写的盖前面的）", () => {
  const exact = new Map();
  const subtrees = [];
  for (const pkg of PACKAGES) {
    for (const rule of pkg.pick) {
      if (rule.exact !== undefined) {
        assert.ok(!exact.has(rule.dest), `${rule.dest} 被写了两遍（${exact.get(rule.dest)} 和 ${baseName(pkg.file)}）——后写的盖前面的`);
        exact.set(rule.dest, baseName(pkg.file));
      } else {
        subtrees.push({
          prefix: `${rule.dest}/`,
          owner: baseName(pkg.file),
          excludes: (rule.exclude ?? []).map(globToRegExp),
        });
      }
    }
  }
  for (const [dest, owner] of exact) {
    for (const subtree of subtrees) {
      if (!dest.startsWith(subtree.prefix)) continue;
      const inner = dest.slice(subtree.prefix.length);
      if (subtree.excludes.some((pattern) => pattern.test(inner))) continue; // 被 exclude 的路径不进子树，不冲突
      assert.fail(`${dest}（${owner}）落在子树 ${subtree.prefix}（${subtree.owner}）里——会互相盖（除非被 exclude 掉）`);
    }
  }
});

test(`入口 bin/php 在：来自 ${PHP_PREFIX}-cli 的 usr/bin/${PHP_PREFIX}，0755`, () => {
  const hits = exactRules().filter(({ pkg, rule }) => packageName(pkg) === `${PHP_PREFIX}-cli` && rule.dest === "bin/php");
  assert.equal(hits.length, 1, "bin/php 应当恰好一条规则");
  assert.deepEqual(hits[0].rule, { exact: `usr/bin/${PHP_PREFIX}`, dest: "bin/php", mode: 0o755 });
});

test(`扩展齐：必选 25 个 .so 在 ${PHP_EXT_DIR}/（0755），可选的 bcmath / bz2 / intl / gd 也在；ffi / shmop / sysv* / filter 不在`, () => {
  const extRules = exactRules().filter(({ rule }) => rule.dest.startsWith(`${PHP_EXT_DIR}/`));
  const map = new Map(extRules.map(({ rule }) => [baseName(rule.dest), rule]));
  for (const name of REQUIRED_EXTENSIONS) assert.ok(map.has(`${name}.so`), `缺扩展 ${name}.so`);
  for (const name of OPTIONAL_EXTENSIONS) assert.ok(map.has(`${name}.so`), `缺可选扩展 ${name}.so`);
  const expected = new Set([...REQUIRED_EXTENSIONS, ...OPTIONAL_EXTENSIONS].map((name) => `${name}.so`));
  assert.deepEqual([...map.keys()].sort(), [...expected].sort(), `${PHP_EXT_DIR} 下的 .so 和预期的扩展不是一一对应`);
  for (const { pkg, rule } of extRules) {
    assert.equal(rule.exact, `${PHP_EXT_DIR_IN_DEB}/${baseName(rule.dest)}`, `${rule.dest} 的来源路径`);
    assert.equal(rule.mode, 0o755, `${rule.dest} 的 mode`);
    assert.ok(rule.exact.startsWith(`${PHP_EXT_DIR_IN_DEB}/`), `${rule.dest} 不是从扩展目录取的`);
    assert.ok(EXTENSION_PACKAGES.includes(packageName(pkg)), `${rule.dest} 来自不该提供扩展的包 ${baseName(pkg.file)}`);
  }
  for (const banned of BANNED_EXTENSIONS) {
    assert.ok(!map.has(`${banned}.so`), `不该带的扩展在 pick 里：${banned}.so`);
  }
  assert.ok(map.has("gd.so"), "gd 应当在 pick 里");
});

test("tzdata 固定路径时区数据：zone.tab / Asia/Shanghai / America/New_York / Etc/UTC 在 subtree 里；posix/、right/ 等被排除；不再 remap Etc/UTC", () => {
  const tzdata = PACKAGES.find((pkg) => packageName(pkg) === "tzdata");
  assert.ok(tzdata, "清单里没有 tzdata 包");
  const zoneRule = tzdata.pick.find((rule) => rule.subtree === "usr/share/zoneinfo" && rule.dest === "usr/share/zoneinfo");
  assert.ok(zoneRule, "tzdata 没有 subtree usr/share/zoneinfo -> usr/share/zoneinfo 的规则");
  assert.ok(!zoneRule.mode, "tzdata 子树规则不该带 mode");
  assert.ok(Array.isArray(zoneRule.exclude) && zoneRule.exclude.length > 0, "tzdata 子树规则没有 exclude");
  const excludes = zoneRule.exclude.map(globToRegExp);
  const excluded = (rel) => excludes.some((pattern) => pattern.test(rel));
  // 要取的文件（相对 usr/share/zoneinfo）；UTC 是软链，实际文件由附件复制（下面的附件测试检查）
  for (const rel of ["zone.tab", "Asia/Shanghai", "America/New_York", "Etc/GMT+5", "Etc/UTC", "UTC"]) {
    assert.ok(!excluded(rel), `tzdata 的 ${rel} 被 exclude 误伤了`);
  }
  // 不取的目录 / 文件
  for (const rel of ["posix/UTC", "posix/Asia/Shanghai", "right/UTC", "right/America/New_York",
    "tzdata.zi", "leap-seconds.list", "leapseconds", "iso3166.tab", "zone1970.tab", "zonenow.tab", "localtime", "posixrules"]) {
    assert.ok(excluded(rel), `tzdata 的 ${rel} 应当被 exclude 排除`);
  }
  // Etc/UTC 是真文件，按原路径落盘；不再用 exact 把它改名成 UTC（UTC 由附件复制 Etc/UTC 提供）。
  assert.ok(!tzdata.pick.some((rule) => rule.exact === "usr/share/zoneinfo/Etc/UTC"), "tzdata 不该再把 Etc/UTC 改名成 UTC");
  assert.ok(!tzdata.pick.some((rule) => rule.exact && /^usr\/share\/zoneinfo\/(posix|right)\//.test(rule.exact)),
    "tzdata 的 exact 规则里不该有 posix/ 或 right/");
});

test("tzdata-legacy 老时区名：US/Pacific、US/Eastern、Japan、PRC、GB、Hongkong 等在附件里；包在清单里但只取 copyright", () => {
  const legacy = PACKAGES.find((pkg) => packageName(pkg) === "tzdata-legacy");
  assert.ok(legacy, "清单里没有 tzdata-legacy 包");
  assert.ok(legacy.pick.some((rule) => rule.exact === "usr/share/doc/tzdata-legacy/copyright"), "tzdata-legacy 没有取 copyright");
  assert.ok(!legacy.pick.some((rule) => rule.subtree !== undefined), "tzdata-legacy 没有可落的真 tzfile，不该有 subtree 规则");
  for (const rel of ["US/Pacific", "US/Eastern", "Japan", "PRC", "GB", "Hongkong", "Singapore", "ROC", "ROK",
    "Eire", "W-SU", "Egypt", "Cuba", "Navajo", "Poland", "Portugal"]) {
    assert.ok(existsSync(join(SUPPORT, "usr/share/zoneinfo", rel)), `附件里缺老时区别名 ${rel}`);
  }
  // UK 不在 tzdata-legacy 2026f 里（用的是 GB）；这句话钉住“列出来的是实际存在的”
  assert.ok(!existsSync(join(SUPPORT, "usr/share/zoneinfo", "UK")), "UK 不在 tzdata-legacy 包里，不该出现");
  const line = SOURCES_TEXT.split("\n").find((row) => row.includes("usr/share/zoneinfo/US/Pacific "));
  assert.ok(line && /tzdata 包里的 America\/Los_Angeles 复制/.test(line), "SOURCES.txt 里 US/Pacific 的来源写错了");
  assert.match(line, /tzdata-legacy/);
});

test("不收的东西：fpm / apache / phpdbg / pear / dev 包不在；glibc 2.41 提供的包和库不在清单里", () => {
  for (const pkg of PACKAGES) {
    const file = baseName(pkg.file);
    assert.ok(!BANNED_PACKAGES.some((pattern) => pattern.test(file)), `不该有的包：${file}`);
    assert.ok(!RUNTIME_PACKAGES.includes(packageName(pkg)), `glibc 2.41 已提供它的库，不该再取：${file}`);
  }
  const dests = new Set(exactRules().map(({ rule }) => rule.dest));
  for (const soname of RUNTIME_LIBS) assert.ok(!dests.has(`lib/${soname}`), `lib/ 下不该有 glibc 2.41 提供的 ${soname}`);
});

test(`许可全文都有去处：每个被取的包在 LICENSES/ 下有 copyright；${PHP_PREFIX}-* 共用 ${PHP_PREFIX}-common 的那一份`, () => {
  const licenseDests = new Set();
  for (const { pkg, rule } of exactRules()) {
    if (rule.exact !== undefined && /(^|\/)copyright$/.test(rule.exact)) {
      assert.ok(rule.dest.startsWith("LICENSES/") && rule.exact.startsWith("usr/share/doc/"), `${baseName(pkg.file)} 的 ${rule.exact}`);
      licenseDests.add(rule.dest);
    }
  }
  for (const pkg of PACKAGES) {
    const name = packageName(pkg);
    const source = LICENSE_FROM(name);
    assert.ok(licenseDests.has(`LICENSES/${source}_copyright`), `${name} 的 copyright 没有取到 LICENSES/${source}_copyright`);
  }
  assert.ok(licenseDests.has(`LICENSES/${PHP_PREFIX}-common_copyright`), `没有 LICENSES/${PHP_PREFIX}-common_copyright`);
});

test("附件：模板、证书包、SOURCES.txt 三样在，另有 usr/share/zoneinfo/ 下的 162 个时区别名；都是 0644 普通文件（没有软链）", () => {
  const all = walkFiles(SUPPORT);
  const rels = all.map((item) => item.rel);
  for (const required of ["SOURCES.txt", "etc/php/conf.d/zz-zcode.ini.tmpl", "etc/ssl/cacert.pem"]) {
    assert.ok(rels.includes(required), `附件里没有 ${required}`);
  }
  const aliases = all.filter((item) => item.rel.startsWith("usr/share/zoneinfo/"));
  assert.equal(aliases.length, 162, `附件里的时区别名应当是 162 个，实际 ${aliases.length} 个`);
  for (const item of all) {
    assert.ok(!(lstatSync(item.full).mode & 0o111), `${item.rel} 带可执行位：附件里都该是 0644`);
    assert.equal(lstatSync(item.full).mode & 0o777, 0o644, `${item.rel} 不是 0644`);
  }
  const aliasRels = new Set(aliases.map((item) => item.rel.slice("usr/share/zoneinfo/".length)));
  for (const name of ["UTC", "GMT", "Etc/UCT", "Etc/Universal", "Etc/Zulu", "Asia/Chongqing", "Asia/Harbin",
    "America/Montreal", "Europe/Vatican", "Africa/Timbuktu"]) {
    assert.ok(aliasRels.has(name), `附件里缺时区别名 ${name}`);
  }
  assert.ok(!aliasRels.has("localtime") && !aliasRels.has("posixrules"), "localtime / posixrules 不该作为时区别名补进来");
  assert.ok(!aliasRels.has("Etc/UTC"), "Etc/UTC 是真文件，应由 pick 落盘，不在附件别名里");
  const pickDests = new Set(exactRules().map(({ rule }) => rule.dest));
  for (const item of aliases) {
    assert.ok(!pickDests.has(item.rel), `附件别名 ${item.rel} 和 pick 落盘路径冲突`);
    const digest = sha256(readFileSync(item.full));
    const line = SOURCES_TEXT.split("\n").find((row) => row.includes(item.rel) && row.includes(digest));
    assert.ok(line, `SOURCES.txt 里没有别名 ${item.rel} 的 sha256`);
    assert.match(line, /tzdata 包里的 \S+ 复制/, `SOURCES.txt 里 ${item.rel} 没写来源`);
  }
  assert.equal(sha256(readFileSync(SUPPORT_CERT)), sha256(readFileSync(ENGINE_CERT)), "cacert.pem 和 engine/cli-certs/cacert.pem 不是同一个字节");
  assert.equal(readFileSync(SUPPORT_CERT).length, 189475, "cacert.pem 字节数变了");
  const templateDigest = sha256(readFileSync(SUPPORT_TEMPLATE));
  assert.ok(SOURCES_TEXT.includes(`etc/php/conf.d/zz-zcode.ini.tmpl   ${templateDigest}`), "SOURCES.txt 里模板的 sha256 对不上");
  assert.ok(SOURCES_TEXT.includes(`etc/ssl/cacert.pem   ${sha256(readFileSync(SUPPORT_CERT))}`), "SOURCES.txt 里证书包的 sha256 对不上");
  assert.match(SOURCES_TEXT, /https:\/\/curl\.se\/ca\/cacert\.pem/);
  assert.match(SOURCES_TEXT, /MPL-2\.0/);
  assert.match(SOURCES_TEXT, /PHP-3\.01/);
});

test("模板：占位符只有 {tool} / {home}；extension 指令和 pick 的 .so 一一对应；extension_dir 跟 pick 的 ABI 目录一致；opcache / 临时目录 / 证书路径都在；不设 date.timezone / memory_limit", () => {
  const tokens = [...TEMPLATE_TEXT.matchAll(/\{[^{}]*\}/g)].map((match) => match[0]);
  assert.ok(tokens.length > 0, "模板里没有占位符");
  for (const token of tokens) assert.ok(token === "{tool}" || token === "{home}", `模板里有不认识的占位符：${token}`);
  assert.ok(TEMPLATE_TEXT.includes(`extension_dir="{tool}/${PHP_EXT_DIR}"`), "没有 extension_dir 或和 pick 的 ABI 目录不一致");
  assert.ok(TEMPLATE_TEXT.includes('sys_temp_dir="{home}/tmp"'), "没有 sys_temp_dir");
  assert.ok(TEMPLATE_TEXT.includes('openssl.cafile="{tool}/etc/ssl/cacert.pem"'), "没有 openssl.cafile");
  assert.ok(TEMPLATE_TEXT.includes('curl.cainfo="{tool}/etc/ssl/cacert.pem"'), "没有 curl.cainfo");
  assert.ok(TEMPLATE_TEXT.includes('user_agent="PHP/8.4"'), "没有 user_agent=\"PHP/8.4\" 默认值");
  assert.match(TEMPLATE_TEXT, /http_fopen_wrapper\.c/, "user_agent 注释里没有写源码出处");
  assert.match(TEMPLATE_TEXT, /403/, "user_agent 注释里没有写 403 的原因");
  assert.ok(TEMPLATE_TEXT.includes("zend_extension=opcache.so"), "没有 zend_extension=opcache.so");
  assert.ok(TEMPLATE_TEXT.includes("opcache.enable_cli=0"), "没有 opcache.enable_cli=0");
  assert.ok(TEMPLATE_TEXT.includes("opcache.jit=off"), "没有 opcache.jit=off");
  assert.ok(TEMPLATE_TEXT.includes('opcache.lockfile_path="{home}/tmp"'), "没有 opcache.lockfile_path");
  // 不设 date.timezone / memory_limit（注释里提到不算；只查非注释的配置行）。
  for (const line of TEMPLATE_TEXT.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;
    assert.ok(!/^date\.timezone\s*=/.test(trimmed), `不该设 date.timezone：${trimmed}`);
    assert.ok(!/^memory_limit\s*=/.test(trimmed), `不该设 memory_limit：${trimmed}`);
  }
  assert.match(TEMPLATE_TEXT, /128M/, "注释里没有写 memory_limit 的内置默认 128M");
  assert.match(TEMPLATE_TEXT, /main\/main\.c/, "注释里没有写 128M 的出处 main/main.c");
  assert.match(TEMPLATE_TEXT, /php_cli\.c/, "注释里没有写 sapi/cli/php_cli.c 没改它");
  assert.match(TEMPLATE_TEXT, new RegExp(`php-src php-${escapeRegExp(PHP_SERIES)}\\.\\d+`), "注释里的 php-src 版本和当前 PHP 版本对不上");

  const picked = new Set(exactRules().filter(({ rule }) => rule.dest.startsWith(`${PHP_EXT_DIR}/`)).map(({ rule }) => baseName(rule.dest)));
  const listed = new Set();
  let pdoAt = -1;
  let pdoSqliteAt = -1;
  const lines = TEMPLATE_TEXT.split("\n");
  lines.forEach((line, index) => {
    const normal = /^extension=([a-z0-9_]+)\.so$/.exec(line.trim());
    if (normal) {
      assert.ok(picked.has(`${normal[1]}.so`), `模板里的 extension=${normal[1]}.so 在 pick 里没有`);
      assert.ok(!listed.has(`${normal[1]}.so`), `模板里 extension=${normal[1]}.so 写了两次`);
      listed.add(`${normal[1]}.so`);
      if (normal[1] === "pdo") pdoAt = index;
      if (normal[1] === "pdo_sqlite") pdoSqliteAt = index;
    }
  });
  assert.ok(picked.has("opcache.so") && !listed.has("opcache.so"), "opcache 应当只用 zend_extension=opcache.so 加载");
  listed.add("opcache.so");
  assert.deepEqual([...listed].sort(), [...picked].sort(), "模板里的扩展和 pick 的 .so 不是一一对应");
  assert.ok(pdoAt >= 0 && pdoSqliteAt > pdoAt, "pdo 要在 pdo_sqlite 前面加载");
});

test("SOURCES.txt：每个被取的包的 file / 字节数 / sha256 都在，且和清单一致；证书包的来源在", () => {
  for (const pkg of PACKAGES) {
    assert.ok(SOURCES_TEXT.includes(pkg.file), `SOURCES.txt 里没有 ${pkg.file}`);
    assert.ok(SOURCES_TEXT.includes(String(pkg.bytes)), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的字节数`);
    assert.ok(SOURCES_TEXT.includes(pkg.sha256), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的 sha256`);
    for (const url of pkg.urls) assert.ok(SOURCES_TEXT.includes(url), `SOURCES.txt 里没有来源 ${url}`);
  }
  assert.ok(SOURCES_TEXT.includes("engine/cli-certs/cacert.pem"), "SOURCES.txt 没写证书包来源");
  assert.match(SOURCES_TEXT, /glibc2\d\d/);
  assert.match(SOURCES_TEXT, /filter\.so/);
  assert.ok(SOURCES_TEXT.includes("usr/share/zoneinfo"), "SOURCES.txt 没写固定路径时区数据");
  assert.match(SOURCES_TEXT, /localtime.*不是时区名/);
  assert.match(SOURCES_TEXT, /posixrules.*不是时区名/);
});

test("头部写的数字 = 清单里算出来的 = 导出的常量（下载字节、装好字节、文件数、整组指纹，都 ±0）；装好的 = 包里取的 + 附件的", () => {
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = (\\S+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(header("PHP_DOWNLOAD_BYTES"), String(download), "头部的下载字节");
  assert.equal(module.PHP_DOWNLOAD_BYTES, download, "PHP_DOWNLOAD_BYTES");
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(header("PHP_PACKAGES_SHA256"), fingerprint, "头部的整组指纹");
  assert.equal(module.PHP_PACKAGES_SHA256, fingerprint, "PHP_PACKAGES_SHA256");
  const installed = text.match(/^\/\/   PHP_INSTALLED_BYTES = (\d+)    = 从包里取的 (\d+) \+ 附件的 (\d+)：$/m);
  const files = text.match(/^\/\/   PHP_INSTALLED_FILES = (\d+)    = 从包里取的 (\d+) 个 \+ 附件的 (\d+) 个。$/m);
  assert.ok(installed && files, "头部没有把装好的字节数 / 文件数拆成「包里取的 + 附件的」");
  const [installedBytes, extractedBytes, supportBytes] = installed.slice(1).map(Number);
  const [installedFiles, extractedFiles, supportFiles] = files.slice(1).map(Number);
  assert.equal(installedBytes, extractedBytes + supportBytes, "字节：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedFiles, extractedFiles + supportFiles, "文件：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedBytes, module.PHP_INSTALLED_BYTES, "PHP_INSTALLED_BYTES");
  assert.equal(installedFiles, module.PHP_INSTALLED_FILES, "PHP_INSTALLED_FILES");
  assert.equal(header("PHP_INSTALLED_BYTES"), String(installedBytes), "头部的装好字节");
  assert.equal(header("PHP_INSTALLED_FILES"), String(installedFiles), "头部的装好文件数");
  const support = walkFiles(SUPPORT);
  assert.equal(supportFiles, support.length, "附件的文件数和附件目录对不上");
  assert.equal(supportBytes, support.reduce((sum, item) => sum + lstatSync(item.full).size, 0), "附件的字节数和附件目录对不上");
  const exactCount = exactRules().length;
  assert.ok(extractedFiles >= exactCount, `包里取的 ${extractedFiles} 个比 exact 规则数 ${exactCount} 还少`);
  assert.ok(extractedBytes > download, "包里取的字节数不该比下载的少（.deb 是压缩的）");
  const count = text.match(new RegExp(`^// 外置 PHP ${escapeRegExp(PHP_SERIES)}（Debian \\d+ \\w+ 官方包）的包清单：.*里的 (\\d+) 个 \\.deb`, "m"));
  assert.ok(count, "头部没有写包数");
  assert.equal(Number(count[1]), PACKAGES.length, "头部的包数");
  // 总量不超限：硬上限 1 GiB；可选扩展的裁剪线 150 MB（当前必选 + bcmath/bz2/intl/gd 在 150 MiB 以下）。
  assert.ok(installedBytes <= 1024 * 1024 * 1024, "装好总量超过 1 GiB");
  assert.ok(installedBytes <= 150 * 1024 * 1024, "装好总量超过 150 MB（可选扩展的裁剪线）");
});

console.log(`ok：外置 PHP 的包清单和附件（${PHP_SERIES}，${PACKAGES.length} 个包，${passed} 组检查）全部通过`);
