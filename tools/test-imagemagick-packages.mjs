#!/usr/bin/env node
// 验证外置 ImageMagick 7.1.1（Debian 13 trixie，带 Ghostscript + 中文字体）的包清单
// （engine/cli/imagemagick-packages.mjs）和附件目录（engine/cli/imagemagick-support/），两个都由
// tools/build-imagemagick-packages.py 生成；也核对清单头部写的映射入口和定稿数字。
//
//   node tools/test-imagemagick-packages.mjs
//
// 全部在开发机上跑，不需要手机、不需要网络、不需要下载缓存（最后的 --check 由生成器自己做，它会读本机的
// deps-cache 和 NDK 的 llvm-readelf；这一步也是“不联网”的离线核对）：钉住的是生成器产物的形状和它自己的前后一致
// （头部写的数字 = 清单里的数字 = 导出的常量；附件里的模板 / locale / SOURCES.txt 和清单对得上），不是把整份文件钉死。
//
// 每条都对着用户定的规矩和调研结论写：
//   · 来源恰好 7 个、顺序钉死：阿里云、华为云、清华 TUNA、南大、腾讯云、官方 deb.debian.org、snapshot.debian.org 兜底；
//     主池用 .../debian/ 前缀、安全池（pool/updates/... 的包）用 .../debian-security/ 前缀；snapshot 地址是
//     https://snapshot.debian.org/file/<40 位 SHA1>/<文件名>，每个包都有；不许有 myqcloud.com / COS 之类的私有桶地址；
//   · 校验值的形状（64 位十六进制、正整数）——解包器下载时按 bytes / sha256 逐包核，写错一位就装不上；
//   · pick 规则的形状和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 是真文件、不以 / 开头、不含 ..，
//     同一个包里 exact 不重复，落盘路径只在 bin/ lib/ share/ etc/ LICENSES/ 下面、互不冲突；
//   · 入口 bin/magick（usr/bin/magick-im7.q16 改名）和 bin/gs 在 pick 里；fontconfig 的 fc-cache / fc-list / fc-match 在；
//     8 个映射入口（convert / identify / mogrify / composite / montage / compare / conjure / stream）说明在头部；
//   · ImageMagick 133 个格式模块 / 1 个滤镜模块 / 7 个 HEIC、AVIF 插件；Ghostscript 的 35 个字体按链接名落成真文件、CMap 在
//     Resource/CMap、DroidSansFallback.ttf 在 Resource/CIDFSubst；包里的 policy.xml / delegates.xml / type.xml / fonts.conf 不取
//     （换成附件里的四份模板）；不取文档 / man / 图标 / 图标主题 / .la / X11 本地化数据；
//   · engine/glibc241 已有的包和库不在清单里；libmvec.so.1 记为“由 glibc241 提供”（不取 lib/libmvec.so.1，也不取 libc6）；
//   · 许可：每个被取到文件的包在 LICENSES/ 下有 copyright（109 个；libgomp1 共用 gcc-14-base 的）；base-files 只取引用到的
//     common-licenses 全文（12 个）；gcc-14-base / base-files 只取 LICENSES/ 下的文件；
//   · 附件 17 个文件：4 份模板 + locale 12 个 + SOURCES.txt，都是 0644 普通文件；locale 和 engine/cli/jdk-support 同字节；
//     模板占位符只有 {tool} / {home}（policy.xml 里另外三处 {…} 是 ImageMagick 的 XML 属性模式值，不是占位符）；
//   · 头部写的下载 / 装好字节数、文件数、包数、整组指纹，和清单里算出来的一致（±0）；装好的 = 包里取的 + 附件的；
//   · 生成器自己的 --check 通过（缓存 .deb / 索引 / 产物 / 附件逐字节一致）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "imagemagick-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.IMAGEMAGICK_PACKAGES;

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

// 来源顺序：主池六家、安全池六家，最后 snapshot 兜底。
const MAIN_BASES = [
  "https://mirrors.aliyun.com/debian/",
  "https://mirrors.huaweicloud.com/debian/",
  "https://mirrors.tuna.tsinghua.edu.cn/debian/",
  "https://mirror.nju.edu.cn/debian/",
  "https://mirrors.cloud.tencent.com/debian/",
  "https://deb.debian.org/debian/",
];
const SECURITY_BASES = [
  "https://mirrors.aliyun.com/debian-security/",
  "https://mirrors.huaweicloud.com/debian-security/",
  "https://mirrors.tuna.tsinghua.edu.cn/debian-security/",
  "https://mirror.nju.edu.cn/debian-security/",
  "https://mirrors.cloud.tencent.com/debian-security/",
  "https://deb.debian.org/debian-security/",
];
const SNAPSHOT_BASE = "https://snapshot.debian.org/file/";
const PREFIXES = ["bin/", "lib/", "share/", "etc/", "LICENSES/"];
const MAPPED_ENTRIES = ["convert", "identify", "mogrify", "composite", "montage", "compare", "conjure", "stream"];
const HEIF_PLUGINS = ["libheif-plugin-libde265", "libheif-plugin-x265", "libheif-plugin-aomdec", "libheif-plugin-aomenc",
  "libheif-plugin-dav1d", "libheif-plugin-jpegdec", "libheif-plugin-jpegenc"];
// engine/glibc241 提供的包：不该进清单，它们的库名也不该出现在 lib/ 的落盘路径里。
const RUNTIME_PACKAGES = ["libc6", "libgcc-s1", "libstdc++6", "libatomic1", "zlib1g", "libexpat1", "libzstd1", "liblzma5", "libbz2-1.0"];
const RUNTIME_LIBS = ["libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2", "libutil.so.1",
  "libnss_files.so.2", "libnss_dns.so.2", "libanl.so.1", "libnsl.so.1", "ld-linux-aarch64.so.1", "libgcc_s.so.1",
  "libstdc++.so.6", "libatomic.so.1", "libz.so.1", "libexpat.so.1", "libzstd.so.1", "liblzma.so.5", "libbz2.so.1.0", "libmvec.so.1"];
const BANNED_PACKAGES = ["imagemagick", "hicolor-icon-theme", "libssl3t64", "openssl-provider-legacy", "x11-common",
  "xfonts-encodings", "xfonts-utils", "libfontenc1", "libavahi-common-data", "libdjvulibre-text", "libthai-data"];
const LICENSE_FROM = { libgomp1: "gcc-14-base" };
const LICENSE_ONLY = ["base-files", "gcc-14-base"];
const COMMON_LICENSES = ["Apache-2.0", "Artistic", "CC0-1.0", "GFDL-1.2", "GFDL-1.3", "GPL-1", "GPL-2", "GPL-3", "LGPL-2", "LGPL-2.1", "LGPL-3", "MPL-1.1"];
const SUPPORT = join(root, "engine", "cli", "imagemagick-support");
const JDK_LOCALE = join(root, "engine", "cli", "jdk-support", "locale", "C.UTF-8");
const LOCALE_FILES = 12;
const SOURCES_TEXT = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
const POLICY_TMPL_REL = "etc/ImageMagick-7/policy.xml.tmpl";
const DELEGATES_TMPL_REL = "etc/ImageMagick-7/delegates.xml.tmpl";
const TYPE_TMPL_REL = "etc/ImageMagick-7/type.xml.tmpl";
const FONTS_CONF_TMPL_REL = "etc/fonts/fonts.conf.tmpl";
// policy.xml 里不是占位符的三处花括号模式（ImageMagick 的 XML 属性值）；copySupport 只替换 {tool} / {home}。
const POLICY_BRACE_VALUES = [
  "{URL,HTTP,HTTPS,FTP,FTPS,MSL,EPHEMERAL,FD,SHOW,WIN,PRINT,CLIPBOARD,SCREENSHOT,X,VIDEO,DOT,HTML,XTRN}",
  "{PCL,XPS}",
];
const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;
const baseName = (path) => path.split("/").pop();
const packageName = (pkg) => baseName(pkg.file).split("_")[0];
const exactRules = () => PACKAGES.flatMap((pkg) => pkg.pick.filter((rule) => rule.exact !== undefined).map((rule) => ({ pkg, rule })));
const subtreeRules = () => PACKAGES.flatMap((pkg) => pkg.pick.filter((rule) => rule.subtree !== undefined).map((rule) => ({ pkg, rule })));
const destsOf = (name) => exactRules().filter((item) => packageName(item.pkg) === name).map((item) => item.rule.dest);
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

test("导出齐全：数组、四个常量，头部写明是生成的、不要手改，带生成日期和生成命令", () => {
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length > 0, "IMAGEMAGICK_PACKAGES 不是非空数组");
  for (const name of ["IMAGEMAGICK_PACKAGES_SHA256", "IMAGEMAGICK_DOWNLOAD_BYTES", "IMAGEMAGICK_INSTALLED_BYTES", "IMAGEMAGICK_INSTALLED_FILES"]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.match(text, /^\/\/ 由 tools\/build-imagemagick-packages\.py 生成（\d{4}-\d{2}-\d{2}），不要手改/m);
  assert.match(text, /^\/\/   生成：python3 -I tools\/build-imagemagick-packages\.py$/m);
  assert.match(text, /^\/\/   核对：python3 -I tools\/build-imagemagick-packages\.py --check$/m);
  assert.match(text, /^\/\/ 外置 ImageMagick [\d.]+（Debian 13 trixie 官方包）的包清单：.*里的 \d+ 个 \.deb/m);
  assert.match(text, /功能包 109 个/);
  assert.match(text, /gcc-14-base/);
  assert.match(text, /base-files/);
});

test("包数：111 个（功能包 109 + 许可来源 gcc-14-base / base-files）；没有 glibc241 已提供的包和调研不取的包", () => {
  const names = PACKAGES.map(packageName);
  const functional = PACKAGES.filter((pkg) => pkg.pick.some((rule) => !rule.dest.startsWith("LICENSES/"))).map(packageName);
  const licenseOnly = names.filter((name) => !functional.includes(name));
  assert.equal(PACKAGES.length, 111, `包数应当是 111，实际 ${PACKAGES.length}`);
  assert.equal(functional.length, 109, `功能包应当是 109，实际 ${functional.length}`);
  assert.deepEqual(licenseOnly.sort(), [...LICENSE_ONLY].sort(), `许可来源包：${licenseOnly.join("、")}`);
  for (const name of [...RUNTIME_PACKAGES, ...BANNED_PACKAGES]) {
    assert.ok(!names.includes(name), `不该在清单里：${name}`);
  }
  for (const name of ["imagemagick-7.q16", "imagemagick-7-common", "libmagickcore-7.q16-10", "libmagickcore-7.q16-10-extra",
    "ghostscript", "libgs10", "libgs10-common", "libgs-common", "poppler-data", "fontconfig", "fontconfig-config",
    "fonts-dejavu-core", "fonts-dejavu-mono", "fonts-droid-fallback", "fonts-urw-base35", "fonts-wqy-microhei",
    "fonts-wqy-zenhei", "libx11-data", "libx265-215", ...HEIF_PLUGINS]) {
    assert.ok(names.includes(name), `清单里缺 ${name}`);
  }
  assert.equal(new Set(PACKAGES.map((pkg) => pkg.file)).size, PACKAGES.length, "有重复的包");
});

test("每个包的形状与来源：7 个、顺序钉死（六家公开源 + snapshot）；URL 是公开源，没有 myqcloud / COS 私有桶地址", () => {
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg), ["file", "urls", "bytes", "sha256", "pick"], `${pkg.file} 的键`);
    assert.match(pkg.file, /^pool\/(?:main\/|updates\/main\/)[a-z0-9]/, `${pkg.file} 不在 pool/main 或 pool/updates/main 下`);
    assert.ok(pkg.file.endsWith("_arm64.deb") || pkg.file.endsWith("_all.deb"), `${pkg.file} 不是 arm64 / all 的 .deb`);
    assert.equal(pkg.urls.length, 7, `${pkg.file} 的来源不是 7 个`);
    assert.equal(new Set(pkg.urls).size, 7, `${pkg.file} 的来源有重复`);
    const security = pkg.file.startsWith("pool/updates/");
    const bases = security ? SECURITY_BASES : MAIN_BASES;
    assert.deepEqual(pkg.urls.slice(0, 6), bases.map((base) => base + pkg.file), `${pkg.file} 的前六个来源不对`);
    const match = new RegExp(`^${escapeRegExp(SNAPSHOT_BASE)}([0-9a-f]{40})/(.+)$`).exec(pkg.urls[6]);
    assert.ok(match, `${pkg.file} 的第七个来源不是 snapshot 地址：${pkg.urls[6]}`);
    assert.match(match[1], SHA1, `${pkg.file} 的 SHA1`);
    assert.equal(match[2], baseName(pkg.file), `${pkg.file} 的 snapshot 文件名`);
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      assert.ok(!/myqcloud\.com|\/cos[-.]|\.cos\.|cos[-.]tencentcloud/i.test(url), `${url} 像私有桶 / COS 地址`);
    }
    assert.ok(isPositiveInteger(pkg.bytes), `${pkg.file} 的 bytes`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256`);
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没有 pick`);
  }
});

test("pick 规则的形状：exact / subtree 二选一，不以 / 开头、不含 ..，落盘路径在允许的前缀下", () => {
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
      assert.ok(PREFIXES.some((prefix) => rule.dest.startsWith(prefix)), `${where} 的 dest 不在 ${PREFIXES.join(" ")} 下`);
      assert.ok(!rule.dest.startsWith("/") && !rule.dest.split("/").includes("..") && !rule.dest.endsWith("/"), `${where} 的 dest 写得不对`);
      if (rule.subtree !== undefined) {
        assert.ok(!rule.mode, `${where} 子树规则不该带 mode（按包里的权限走）`);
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

test("同一个包里 exact 不重复；落盘路径互不冲突（exact 不撞车，也不落进没被 exclude 的子树里）", () => {
  for (const pkg of PACKAGES) {
    const seen = new Set();
    for (const rule of pkg.pick) {
      if (rule.exact === undefined) continue;
      assert.ok(!seen.has(rule.exact), `${baseName(pkg.file)} 里 ${rule.exact} 出现了两次`);
      seen.add(rule.exact);
    }
  }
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
      if (subtree.excludes.some((pattern) => pattern.test(inner))) continue;
      assert.fail(`${dest}（${owner}）落在子树 ${subtree.prefix}（${subtree.owner}）里——会互相盖（除非被 exclude 掉）`);
    }
  }
});

test("入口和大件：bin/magick、bin/gs、fc-*；133 coders / 1 filter / 7 插件 / 94 库；gs 的 35 字体、CMap、DroidSansFallback", () => {
  const byDest = new Map(exactRules().map((item) => [item.rule.dest, item.rule]));
  const byPkgDest = new Map(exactRules().filter((item) => item.rule.dest === "bin/magick" || item.rule.dest === "bin/gs")
    .map((item) => [item.rule.dest, { pkg: packageName(item.pkg), rule: item.rule }]));
  assert.deepEqual(byPkgDest.get("bin/magick"), { pkg: "imagemagick-7.q16", rule: { exact: "usr/bin/magick-im7.q16", dest: "bin/magick", mode: 0o755 } });
  assert.deepEqual(byPkgDest.get("bin/gs"), { pkg: "ghostscript", rule: { exact: "usr/bin/gs", dest: "bin/gs", mode: 0o755 } });
  for (const tool of ["fc-cache", "fc-list", "fc-match"]) {
    assert.deepEqual(byDest.get(`bin/${tool}`), { exact: `usr/bin/${tool}`, dest: `bin/${tool}`, mode: 0o755 });
  }
  const subtrees = subtreeRules();
  const coders = subtrees.filter((item) => item.rule.dest === "lib/ImageMagick-7.1.1/modules-Q16/coders");
  assert.deepEqual(coders.map((item) => packageName(item.pkg)).sort(), ["libmagickcore-7.q16-10", "libmagickcore-7.q16-10-extra"]);
  for (const item of coders) {
    assert.equal(item.rule.subtree, "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/coders");
    // 模块目录里的 .la 必须带上：libltdl 的构建靠它定位模块（2026-12-18 pad 上：排除了 .la，连 PNG 都报 NoDecodeDelegateForThisImageFormat）。
    assert.equal(item.rule.exclude, undefined, "coders 的子树规则不该排除 .la（libltdl 靠它定位模块）");
  }
  const filters = subtrees.filter((item) => item.rule.dest === "lib/ImageMagick-7.1.1/modules-Q16/filters");
  assert.equal(filters.length, 1);
  assert.equal(filters[0].rule.subtree, "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/filters");
  assert.equal(filters[0].rule.exclude, undefined, "filters 的子树规则不该排除 .la（libltdl 靠它定位模块）");
  assert.deepEqual(byDest.get("lib/ImageMagick-7.1.1/config-Q16/configure.xml"),
    { exact: "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/config-Q16/configure.xml", dest: "lib/ImageMagick-7.1.1/config-Q16/configure.xml", mode: 0o644 });
  const heif = exactRules().filter((item) => item.rule.dest.startsWith("lib/libheif/plugins/"));
  assert.equal(heif.length, 7, `HEIC/AVIF 插件应当是 7 个，实际 ${heif.length}`);
  assert.deepEqual(heif.map((item) => packageName(item.pkg)).sort(), [...HEIF_PLUGINS].sort());
  for (const item of heif) {
    assert.ok(item.rule.exact.startsWith("usr/lib/aarch64-linux-gnu/libheif/plugins/"));
    assert.equal(item.rule.exact.split("/").pop(), item.rule.dest.split("/").pop());
    assert.equal(item.rule.mode, 0o755);
  }
  const libs = exactRules().filter((item) => item.rule.dest.startsWith("lib/")
    && !item.rule.dest.startsWith("lib/libheif/plugins/") && !item.rule.dest.startsWith("lib/ImageMagick-7.1.1/"));
  assert.equal(libs.length, 94, `依赖库应当是 94 个，实际 ${libs.length}`);
  for (const item of libs) assert.equal(item.rule.mode, 0o755);
  // Ghostscript 的 35 个字体是按软链名落成真文件（来自 fonts-urw-base35 的 type1/*.t1）。
  const gsFonts = exactRules().filter((item) => item.rule.dest.startsWith("share/ghostscript/10.05.1/Resource/Font/"));
  assert.equal(gsFonts.length, 35, `gs 字体应当是 35 个，实际 ${gsFonts.length}`);
  for (const item of gsFonts) {
    assert.equal(packageName(item.pkg), "fonts-urw-base35");
    assert.ok(item.rule.exact.startsWith("usr/share/fonts/type1/urw-base35/") && item.rule.exact.endsWith(".t1"));
    assert.equal(item.rule.dest, "share/ghostscript/10.05.1/Resource/Font/" + baseName(item.rule.exact).replace(/\.t1$/, ""));
    assert.equal(item.rule.mode, 0o644);
  }
  assert.ok(subtrees.some((item) => packageName(item.pkg) === "poppler-data"
    && item.rule.subtree === "usr/share/poppler/cMap" && item.rule.dest === "share/ghostscript/10.05.1/Resource/CMap"), "没有 poppler cMap -> gs Resource/CMap 的子树规则");
  assert.deepEqual(byDest.get("share/ghostscript/10.05.1/Resource/CIDFSubst/DroidSansFallback.ttf"),
    { exact: "usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", dest: "share/ghostscript/10.05.1/Resource/CIDFSubst/DroidSansFallback.ttf", mode: 0o644 });
  // 不取文档 / man / .la / urw 的其他两份字体拷贝 / 图标主题。
  for (const item of exactRules()) {
    assert.ok(!/\/\.la$/.test(item.rule.exact), `取了 .la：${item.rule.exact}`);
    assert.ok(!item.rule.exact.startsWith("usr/share/doc/") || /\/copyright$/.test(item.rule.exact), `取了文档文件：${item.rule.exact}`);
    assert.ok(!item.rule.exact.includes("/man/"), `取了 man：${item.rule.exact}`);
  }
  for (const item of subtrees) {
    assert.ok(!item.rule.dest.includes("urw-base35") && !item.rule.subtree.includes("urw-base35"), `取了 urw 的多余拷贝：${item.rule.subtree}`);
  }
});

test("包里的 policy.xml / delegates.xml / type.xml / fonts.conf 不在 pick 里（换成附件里的四份模板；否则 copySupport 撞名报错）", () => {
  const dests = new Set(exactRules().map((item) => item.rule.dest));
  for (const dest of ["etc/ImageMagick-7/policy.xml", "etc/ImageMagick-7/delegates.xml", "etc/ImageMagick-7/type.xml", "etc/fonts/fonts.conf"]) {
    assert.ok(!dests.has(dest), `pick 里还有 ${dest}`);
  }
  const etcIm = subtreeRules().find((item) => item.rule.dest === "etc/ImageMagick-7");
  assert.ok(etcIm, "etc/ImageMagick-7 的其他配置应当照常取（subtree 规则）");
  assert.equal(packageName(etcIm.pkg), "imagemagick-7-common");
  assert.deepEqual([...etcIm.rule.exclude].sort(), ["delegates.xml", "policy.xml", "type.xml"]);
  const etcFonts = subtreeRules().find((item) => item.rule.dest === "etc/fonts");
  assert.ok(etcFonts && packageName(etcFonts.pkg) === "fontconfig-config");
  assert.deepEqual(etcFonts.rule.exclude, ["fonts.conf"]);
});

test("libmvec.so.1：记为“由 glibc241 提供”，不取 libc6 / libmvec；glibc241 已有的包和库都不进清单", () => {
  assert.match(text, /libmvec\.so\.1[^\n]*由 glibc241 提供/);
  assert.match(SOURCES_TEXT, /libmvec\.so\.1：由 glibc241 提供/);
  assert.match(text, /libx265\.so\.215/);
  assert.match(text, /GLIBC_2\.39/);
  const dests = new Set(exactRules().map((item) => item.rule.dest));
  for (const soname of RUNTIME_LIBS) assert.ok(!dests.has(`lib/${soname}`), `lib/ 下不该有 glibc241 提供的 ${soname}`);
  for (const name of RUNTIME_PACKAGES) assert.ok(!PACKAGES.some((pkg) => packageName(pkg) === name), `清单里不该有 ${name}`);
  assert.ok(PACKAGES.some((pkg) => packageName(pkg) === "libx265-215"), "libx265-215 应当在清单里（写 HEIC 用）");
});

test("许可：109 个 copyright 有去处（libgomp1 共用 gcc-14-base）；base-files 只取 12 个被引用的 common-licenses 全文", () => {
  const licenseDests = new Set();
  const allLicenseDests = new Set();
  for (const { pkg, rule } of exactRules()) {
    if (rule.dest.startsWith("LICENSES/")) allLicenseDests.add(rule.dest);
    if (/(^|\/)copyright$/.test(rule.exact)) {
      assert.ok(rule.dest.startsWith("LICENSES/") && rule.exact.startsWith("usr/share/doc/"), `${baseName(pkg.file)} 的 ${rule.exact}`);
      licenseDests.add(rule.dest);
    }
  }
  const functional = PACKAGES.filter((pkg) => pkg.pick.some((rule) => !rule.dest.startsWith("LICENSES/")));
  for (const pkg of functional) {
    const name = packageName(pkg);
    const source = LICENSE_FROM[name] ?? name;
    assert.ok(licenseDests.has(`LICENSES/${source}_copyright`), `${name} 的 copyright 没有取到 LICENSES/${source}_copyright`);
  }
  assert.equal(licenseDests.size, 109, `copyright 文件应当是 109 个，实际 ${licenseDests.size}`);
  for (const name of COMMON_LICENSES) {
    assert.ok(allLicenseDests.has(`LICENSES/${name}`), `没有 common-licenses 全文 LICENSES/${name}`);
  }
  assert.equal(destsOf("base-files").length, COMMON_LICENSES.length, "base-files 只该取 common-licenses 全文");
  for (const dest of destsOf("base-files")) {
    assert.ok(dest.startsWith("LICENSES/") && COMMON_LICENSES.includes(dest.slice("LICENSES/".length)), `base-files 取了不该取的 ${dest}`);
  }
  assert.deepEqual(destsOf("gcc-14-base"), ["LICENSES/gcc-14-base_copyright"], "gcc-14-base 只该取 copyright");
  assert.ok(!licenseDests.has("LICENSES/base-files_copyright"), "base-files 不用取自己的 copyright");
});

test("附件文件齐全：4 份模板 + locale 12 个 + SOURCES.txt，共 17 个 0644 普通文件；locale 和 jdk-support 同字节", () => {
  const all = walkFiles(SUPPORT);
  const rels = all.map((item) => item.rel);
  assert.equal(all.length, 17, `附件应当是 17 个文件，实际 ${all.length}`);
  for (const required of ["SOURCES.txt", POLICY_TMPL_REL, DELEGATES_TMPL_REL, TYPE_TMPL_REL, FONTS_CONF_TMPL_REL]) {
    assert.ok(rels.includes(required), `附件里缺 ${required}`);
  }
  for (const item of all) {
    assert.ok(!(lstatSync(item.full).mode & 0o111), `${item.rel} 带可执行位：附件里都该是 0644`);
    assert.equal(lstatSync(item.full).mode & 0o777, 0o644, `${item.rel} 不是 0644`);
  }
  const mine = all.filter((item) => item.rel.startsWith("locale/C.UTF-8/"));
  const theirs = walkFiles(JDK_LOCALE);
  assert.equal(mine.length, LOCALE_FILES, `附件里的 locale 是 ${mine.length} 个文件`);
  assert.equal(theirs.length, LOCALE_FILES, `jdk-support 里的 locale 是 ${theirs.length} 个文件`);
  assert.deepEqual(mine.map((item) => item.rel), theirs.map((item) => `locale/C.UTF-8/${item.rel}`), "locale 文件名对不上");
  for (const item of mine) {
    const digest = sha256(readFileSync(item.full));
    assert.equal(digest, sha256(readFileSync(join(JDK_LOCALE, item.rel.slice("locale/C.UTF-8/".length)))), `${item.rel} 和 jdk-support 里的不是同一份字节`);
    const line = SOURCES_TEXT.split("\n").find((row) => row.includes(`${item.rel}`));
    assert.ok(line && line.includes(digest), `SOURCES.txt 里 ${item.rel} 那一行记的 sha256 和文件对不上`);
  }
  assert.ok(lstatSync(join(SUPPORT, "locale", "C.UTF-8")).isDirectory() && !lstatSync(join(SUPPORT, "locale", "C.UTF-8")).isSymbolicLink(), "locale/C.UTF-8 得是真实目录");
});

test("模板占位符：只有 {tool} / {home}（policy.xml 里三处花括号是 ImageMagick 的模式值，不是占位符）；没有落单花括号", () => {
  for (const rel of [POLICY_TMPL_REL, DELEGATES_TMPL_REL, TYPE_TMPL_REL, FONTS_CONF_TMPL_REL]) {
    const content = readFileSync(join(SUPPORT, rel), "utf8");
    const tokens = [...content.matchAll(/\{[^{}]*\}/g)].map((match) => match[0]);
    const allowed = new Set(["{tool}", "{home}", ...(rel === POLICY_TMPL_REL ? POLICY_BRACE_VALUES : [])]);
    for (const token of tokens) assert.ok(allowed.has(token), `${rel} 里有不认识的占位符：${token}`);
    if (rel !== POLICY_TMPL_REL) {
      const found = new Set(tokens);
      for (const token of found) assert.ok(token === "{tool}" || token === "{home}", `${rel} 里有不认识的占位符：${token}`);
    }
    let stripped = content;
    for (const token of allowed) stripped = stripped.split(token).join("");
    assert.ok(!stripped.includes("{") && !stripped.includes("}"), `${rel} 里有落单的花括号`);
  }
});

test("policy.xml：先全禁代理、再只放行 gs 的绝对路径（ImageMagick 拿策略的模式去匹配代理命令的第一个词）；关网络 / 管道 / MSL / 脚本类；资源上限是手机档、线程 4、temporary-path={home}/tmp", () => {
  const policy = readFileSync(join(SUPPORT, POLICY_TMPL_REL), "utf8");
  assert.ok(policy.includes('<policy domain="delegate" rights="none" pattern="*"/>'), "没有先全禁代理");
  // 2026-12-18 在 pad 上查出来的：匹配的是代理命令的第一个词（要执行的程序路径），按 decode/encode 标签写放行不了（读 PDF 报 NotAuthorized）。
  assert.ok(policy.includes('<policy domain="delegate" rights="all" pattern="{tool}/bin/gs"/>'), "放行 gs 的那一行要精确写它的绝对路径");
  const allowLines = policy.split("\n").filter((line) => line.includes('domain="delegate"') && line.includes('rights="all"'));
  assert.equal(allowLines.length, 1, "只放行 gs 这一个程序");
  // 全禁在前、放行在后（同一个域里后一条盖前一条）。
  assert.ok(policy.indexOf('domain="delegate" rights="none"') < policy.indexOf('domain="delegate" rights="all"'), "全禁要写在放行前面");
  assert.ok(policy.includes('<policy domain="pipe" rights="none" pattern="*"/>'), "没有关管道");
  const coderBan = policy.split("\n").find((line) => line.includes('domain="coder"') && line.includes('rights="none"'));
  assert.ok(coderBan, "没有禁止 coder 的那一行");
  for (const name of ["URL", "HTTP", "HTTPS", "FTP", "FTPS", "MSL", "X", "VIDEO", "DOT", "HTML"]) {
    assert.ok(coderBan.includes(name), `coder 禁用名单里缺 ${name}`);
  }
  assert.ok(policy.includes('<policy domain="path" rights="none" pattern="@*"/>'), "没有禁 @文件");
  for (const [name, value] of [["memory", "256MiB"], ["map", "512MiB"], ["disk", "1GiB"], ["width", "64KP"], ["height", "64KP"],
    ["thread", "4"], ["time", "540"], ["temporary-path", "{home}/tmp"]]) {
    assert.ok(policy.includes(`<policy domain="resource" name="${name}" value="${value}"/>`), `资源策略 ${name}=${value} 不在`);
  }
  assert.ok(policy.includes("<policymap>") && policy.includes("</policymap>"));
});

test("delegates.xml：只剩 gs 的 10 条，每条命令都是 {tool}/bin/gs 绝对路径；type.xml / fonts.conf 的路径指向工具目录", () => {
  const delegates = readFileSync(join(SUPPORT, DELEGATES_TMPL_REL), "utf8");
  const entries = [...delegates.matchAll(/<delegate\s+decode="([^"]+)"[^>]*command="([^"]*)"/g)];
  assert.equal(entries.length, 10, `delegates 应当是 10 条，实际 ${entries.length}`);
  const decoded = new Set(entries.map((match) => match[1]));
  for (const name of ["eps", "pdf", "ps:alpha", "ps:cmyk", "ps:color", "ps:mono"]) {
    assert.ok([...decoded].some((item) => item === name || item.startsWith(`${name}"`)), `delegates 里缺 ${name}`);
  }
  for (const match of entries) {
    assert.ok(match[2].includes("&apos;{tool}/bin/gs&apos;"), `delegate ${match[1]} 的命令不是 {tool}/bin/gs：${match[2].slice(0, 80)}`);
    assert.ok(!/curl|ffmpeg|rsvg|libreoffice|display|lpr|xdg-open/.test(match[2]), `delegate ${match[1]} 里有别的外部程序`);
  }
  assert.match(delegates, /<delegatemap>/);
  assert.match(delegates, /<\/delegatemap>/);
  const typeXml = readFileSync(join(SUPPORT, TYPE_TMPL_REL), "utf8");
  const glyphs = [...typeXml.matchAll(/glyphs="\{tool\}\/([^"]+)"/g)].map((match) => match[1]);
  const exactDests = new Set(exactRules().map((item) => item.rule.dest));
  const subtreeDests = subtreeRules().map((item) => item.rule.dest);
  const known = (dest) => exactDests.has(dest) || subtreeDests.some((root) => dest === root || dest.startsWith(`${root}/`));
  assert.ok(glyphs.length >= 45, `type.xml 里的字体太少：${glyphs.length}`);
  for (const dest of glyphs) assert.ok(known(dest), `type.xml 指向的 ${dest} 不在 pick 落盘的字体里`);
  for (const dest of ["share/fonts/truetype/dejavu/DejaVuSans.ttf", "share/fonts/truetype/wqy/wqy-microhei.ttc",
    "share/fonts/truetype/wqy/wqy-zenhei.ttc", "share/ghostscript/10.05.1/Resource/Font/NimbusSans-Regular"]) {
    assert.ok(glyphs.includes(dest), `type.xml 里缺字体 ${dest}`);
  }
  const fontsConf = readFileSync(join(SUPPORT, FONTS_CONF_TMPL_REL), "utf8");
  assert.ok(fontsConf.includes("<dir>{tool}/share/fonts</dir>"), "fonts.conf 的 <dir> 不对");
  assert.ok(fontsConf.includes("<cachedir>{home}/.cache/fontconfig</cachedir>"), "fonts.conf 的 <cachedir> 不对");
  assert.ok(fontsConf.includes("WenQuanYi Micro Hei") && fontsConf.includes("WenQuanYi Zen Hei") && fontsConf.includes("DejaVu Sans"));
});

test("SOURCES.txt：每个包的 file / 字节数 / sha256 / 全部来源都在；模板和 locale 的 sha256 在；libmvec / 来源实测说明在", () => {
  for (const pkg of PACKAGES) {
    assert.ok(SOURCES_TEXT.includes(pkg.file), `SOURCES.txt 里没有 ${pkg.file}`);
    assert.ok(SOURCES_TEXT.includes(String(pkg.bytes)), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的字节数`);
    assert.ok(SOURCES_TEXT.includes(pkg.sha256), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的 sha256`);
    for (const url of pkg.urls) assert.ok(SOURCES_TEXT.includes(url), `SOURCES.txt 里没有来源 ${url}`);
  }
  for (const rel of [POLICY_TMPL_REL, DELEGATES_TMPL_REL, TYPE_TMPL_REL, FONTS_CONF_TMPL_REL]) {
    const digest = sha256(readFileSync(join(SUPPORT, rel)));
    assert.ok(SOURCES_TEXT.includes(rel) && SOURCES_TEXT.includes(digest), `SOURCES.txt 里 ${rel} 的 sha256 对不上`);
  }
  assert.match(SOURCES_TEXT, /libmvec\.so\.1：由 glibc241 提供/);
  assert.match(SOURCES_TEXT, /调研实测/);
  assert.match(SOURCES_TEXT, /华为云：125\/127/);
  assert.match(SOURCES_TEXT, /gcc-14-base/);
  assert.match(SOURCES_TEXT, /base-files/);
  assert.match(SOURCES_TEXT, /Resource\/Font/);
  assert.match(SOURCES_TEXT, /Resource\/CMap/);
  assert.match(SOURCES_TEXT, /LICENSES\/Apache-2\.0/);
});

test("清单产物本身：头部写了 8 个映射入口；定稿数字（下载 53,730,088、装好 153,526,362、111 个包、1110 个文件）和导出常量、头部一致", () => {
  assert.match(text, /把这 8 个做成映射入口/);
  for (const name of MAPPED_ENTRIES) assert.ok(text.includes(name), `清单头部没提映射入口 ${name}`);
  for (const constant of ["IMAGEMAGICK_PACKAGES", "IMAGEMAGICK_PACKAGES_SHA256", "IMAGEMAGICK_DOWNLOAD_BYTES", "IMAGEMAGICK_INSTALLED_BYTES", "IMAGEMAGICK_INSTALLED_FILES"]) {
    assert.ok(text.includes(`export const ${constant}`), `清单里没有导出常量 ${constant}`);
  }
  // 定稿值：下载 53,730,088 字节、装好 153,526,362 字节、111 个包、1110 个文件。
  assert.equal(module.IMAGEMAGICK_DOWNLOAD_BYTES, 53730088);
  assert.equal(module.IMAGEMAGICK_INSTALLED_BYTES, 153526362);
  assert.equal(module.IMAGEMAGICK_INSTALLED_FILES, 1110);
  assert.equal(PACKAGES.length, 111);
  assert.ok(text.includes("IMAGEMAGICK_DOWNLOAD_BYTES = 53730088"), "头部下载字节不是 53,730,088");
  assert.ok(text.includes("IMAGEMAGICK_INSTALLED_BYTES = 153526362"), "头部装好字节不是 153,526,362");
  assert.ok(text.includes("IMAGEMAGICK_INSTALLED_FILES = 1110"), "头部文件数不是 1110");
  assert.ok(text.includes("111 个 .deb"), "头部没写 111 个包");
});

test("头部写的数字 = 清单里算出来的 = 导出的常量（下载字节、装好字节、文件数、整组指纹、包数，都 ±0）；装好的 = 包里取的 + 附件的", () => {
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = (\\S+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(header("IMAGEMAGICK_DOWNLOAD_BYTES"), String(download), "头部的下载字节");
  assert.equal(module.IMAGEMAGICK_DOWNLOAD_BYTES, download, "IMAGEMAGICK_DOWNLOAD_BYTES");
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(header("IMAGEMAGICK_PACKAGES_SHA256"), fingerprint, "头部的整组指纹");
  assert.equal(module.IMAGEMAGICK_PACKAGES_SHA256, fingerprint, "IMAGEMAGICK_PACKAGES_SHA256");
  const installed = text.match(/^\/\/   IMAGEMAGICK_INSTALLED_BYTES = (\d+)    = 从包里取的 (\d+) \+ 附件的 (\d+)：$/m);
  const files = text.match(/^\/\/   IMAGEMAGICK_INSTALLED_FILES = (\d+)    = 从包里取的 (\d+) 个 \+ 附件的 (\d+) 个。$/m);
  assert.ok(installed && files, "头部没有把装好的字节数 / 文件数拆成「包里取的 + 附件的」");
  const [installedBytes, extractedBytes, supportBytes] = installed.slice(1).map(Number);
  const [installedFiles, extractedFiles, supportFiles] = files.slice(1).map(Number);
  assert.equal(installedBytes, extractedBytes + supportBytes, "字节：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedFiles, extractedFiles + supportFiles, "文件：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedBytes, module.IMAGEMAGICK_INSTALLED_BYTES, "IMAGEMAGICK_INSTALLED_BYTES");
  assert.equal(installedFiles, module.IMAGEMAGICK_INSTALLED_FILES, "IMAGEMAGICK_INSTALLED_FILES");
  assert.equal(header("IMAGEMAGICK_INSTALLED_BYTES"), String(installedBytes), "头部的装好字节");
  assert.equal(header("IMAGEMAGICK_INSTALLED_FILES"), String(installedFiles), "头部的装好文件数");
  const support = walkFiles(SUPPORT);
  assert.equal(supportFiles, support.length, "附件的文件数和附件目录对不上");
  assert.equal(supportBytes, support.reduce((sum, item) => sum + lstatSync(item.full).size, 0), "附件的字节数和附件目录对不上");
  const exactCount = exactRules().length;
  assert.ok(extractedFiles >= exactCount, `包里取的 ${extractedFiles} 个比 exact 规则数 ${exactCount} 还少`);
  assert.ok(extractedBytes > download, "包里取的字节数不该比下载的少（.deb 是压缩的）");
  const count = text.match(/^\/\/ 外置 ImageMagick [\d.]+（Debian 13 trixie 官方包）的包清单：.*里的 (\d+) 个 \.deb/m);
  assert.ok(count, "头部没有写包数");
  assert.equal(Number(count[1]), PACKAGES.length, "头部的包数");
});

test("生成器的 --check 通过（离线：缓存 .deb / 索引 / 产物 / 附件逐字节一致）", () => {
  const python = process.env.PYTHON || "python3";
  const result = spawnSync(python, ["-I", join(root, "tools", "build-imagemagick-packages.py"), "--check"], {
    cwd: root, encoding: "utf8", timeout: 180000, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) assert.fail(`跑 ${python} --check 失败：${result.error.message}`);
  assert.equal(result.status, 0, `--check 退出码 ${result.status}：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /通过：/);
});

console.log(`ok：外置 ImageMagick 的包清单和附件（${PACKAGES.length} 个包，${passed} 组检查）全部通过`);
