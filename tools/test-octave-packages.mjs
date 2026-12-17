#!/usr/bin/env node
// 验证外置 Octave 的包清单（engine/cli/octave-packages.mjs）和附件目录（engine/cli/octave-support/），
// 两个都由 tools/build-octave-packages.py 生成。
//
//   node tools/test-octave-packages.mjs
//
// 全部在开发机上跑，不需要手机、不需要网络、不需要下载缓存，几秒钟跑完：钉住的是生成器产物的形状和它自己的前后一致
// （头部写的数字 = 清单里的数字 = 导出的常量；附件里的 PKG_ADD 和清单里取的 .oct 对得上），不是把整份文件钉死——
// BLAS 换一套之后这条照样该过；「产物和生成器算出来的一字不差」由生成器自己的 --check 管（它要缓存里的 .deb）。
//
// 每条都对着真出过的事或者用户定下的规矩写：
//   · 来源恰好四个、顺序钉死：华为云、清华 TUNA、南大三个国内镜像在前，archive.debian.org 兜底在后（A145 / 调研文档
//     第六节：不用用户的 COS 桶，不放官方源当主源；Debian 11 的 LTS 已结束，镜像哪天下架 bullseye 得有兜底）；不许放松成「≥ 3」；
//   · 校验值的形状（64 位十六进制、正整数）——解包器下载时按 bytes / sha256 逐包核，写错一位就装不上；
//   · pick 规则的形状和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 不以 / 开头、不含 ..，同一个包里 exact 不重复
//     （重复的第二条永远匹配不上，会报「缺文件」），落盘路径只在 bin/ lib/ share/ LICENSES/ 下面、互不冲突；
//   · 入口、Octave 自己的两个库、.oct 模块在；数值计算常用的三条模块闭包（glpk / qhull / sundials）在；
//     没有 gnuplot、Mesa 显卡驱动、LLVM、z3、FLTK、音频的包（libglu1-mesa 是 liboctinterp 的硬依赖，不算）；
//   · 许可全文有去处：每个被取的包的 copyright（自己不带的两个由 gcc-10-base 顶），加 GPL-3 全文（base-files）；
//   · 附件（2026-12-17 平板实测的两种启动噪音、中文文件名变成 ?）：原装的 PKG_ADD 不在 pick 里（它 autoload 了没带的音频模块、
//     启动时去探 gnuplot，而且和附件撞名会让 copySupport 报错）；附件里裁过的那份每个 autoload 的目标都在取了的 .oct 里、
//     没有 __have_gnuplot__ () 那一行；locale 是 12 个文件，和 jdk-support 里的同名文件 sha256 相同（同一份 C.UTF-8 数据）；
//   · 头部写的下载 / 装好字节数、文件数、整组指纹，和清单里算出来的一致（±0）。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "octave-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.OCTAVE_PACKAGES;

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

// 来源恰好四个，顺序就是清单里的顺序：三个国内镜像在前，归档站兜底在后。
const MIRRORS = ["https://mirrors.huaweicloud.com/debian/", "https://mirrors.tuna.tsinghua.edu.cn/debian/", "https://mirror.nju.edu.cn/debian/"];
const ARCHIVE = "https://archive.debian.org/debian/";
const SOURCES = [...MIRRORS, ARCHIVE];
const PREFIXES = ["bin/", "lib/", "share/", "LICENSES/"];
const OCT_DIR = "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu";
const OCT_PKG_ADD_IN_DEB = `usr/${OCT_DIR}/PKG_ADD`;   // 原装的那份（octave 包里）：不该出现在 pick 里
// Octave 自己的三个模块（依赖在 Depends 闭包里）和数值计算常用的三条模块闭包（Debian 的 Recommends，2026-12-17 用户定的默认带）。
const BASE_MODULES = ["__init_gnuplot__.oct", "fftw.oct", "gzip.oct"];
const EXTRA = [
  { name: "glpk", packages: ["libglpk40", "libltdl7"], modules: ["__glpk__.oct"], libs: ["libglpk.so.40", "libltdl.so.7"] },
  { name: "qhull", packages: ["libqhull8.0"], modules: ["__delaunayn__.oct", "__voronoi__.oct", "convhulln.oct"], libs: ["libqhull.so.8.0"] },
  { name: "sundials", packages: ["libsundials-ida4", "libsundials-sunlinsol2", "libsundials-sunmatrix2", "libklu1", "libbtf1"],
    modules: ["__ode15__.oct"], libs: ["libsundials_ida.so.4", "libsundials_sunlinsolklu.so.2", "libsundials_sunmatrixsparse.so.2", "libklu.so.1", "libbtf.so.1"] },
];
// 附件目录 engine/cli/octave-support/：装的时候由安装器的 copySupport 原样叠进工具目录。
const SUPPORT = join(root, "engine", "cli", "octave-support");
const SUPPORT_PKG_ADD = join(SUPPORT, OCT_DIR, "PKG_ADD");
const SUPPORT_LOCALE = join(SUPPORT, "locale", "C.UTF-8");
const JDK_LOCALE = join(root, "engine", "cli", "jdk-support", "locale", "C.UTF-8");
const LOCALE_FILES = 12;
const SOURCES_TEXT = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
// 原装 PKG_ADD 里这两样是启动噪音（平板实测）：启动时去探 gnuplot 的那一行、autoload 到没带的音频模块。
const GNUPLOT_PROBE = /__have_gnuplot__\s*\(\s*\)/;
const AUTOLOAD = /^autoload \("([^"]+)", "([^"]+)"\);$/;
// 故意不带的：界面工具包和音频（手机上不画图，audioread 用不上）。按 .deb 的文件名认。
// libglu1-mesa 不在其中：它是 Mesa 源码包里的 GLU 库，liboctinterp 的 NEEDED 里写死了它。
const BANNED = [/^libgl1-mesa-dri_/, /^libglx-mesa0_/, /^libglapi-mesa_/, /^libllvm/, /^libz3-/, /^gnuplot/,
  /^libfltk/, /__init_fltk__\.oct$/, /__fltk_uigetfile__\.oct$/, /^libportaudio/, /audiodevinfo\.oct$/, /^libsndfile/, /audioread\.oct$/, /^libasound/, /^libjack/];
// App 自带 glibc（engine/glibc）里已有它们的库，不该再取。
const REDUNDANT = ["libc6", "libgcc-s1", "libstdc++6", "zlib1g", "libbz2-1.0", "liblzma5", "libexpat1", "libzstd1"];
// 自己不带 copyright 的两个运行库（Debian 把它们的 doc 目录链到 gcc-10-base）：由 gcc-10-base 的那一份顶。
const LICENSE_FROM = { libgfortran5: "gcc-10-base", libgomp1: "gcc-10-base" };
// 只取许可全文、不带任何程序文件的包，不用它自己的 copyright（和 curl 那条一样）。
const LICENSE_ONLY = ["base-files"];
const SHA256 = /^[0-9a-f]{64}$/;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;
const baseName = (path) => path.split("/").pop();
const packageName = (pkg) => baseName(pkg.file).split("_")[0];
const exactRules = () => PACKAGES.flatMap((pkg) => pkg.pick.filter((rule) => rule.exact !== undefined).map((rule) => ({ pkg, rule })));
const destsOf = (name) => exactRules().filter((item) => packageName(item.pkg) === name).map((item) => item.rule.dest);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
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
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length > 0, "OCTAVE_PACKAGES 不是非空数组");
  for (const name of ["OCTAVE_PACKAGES_SHA256", "OCTAVE_DOWNLOAD_BYTES", "OCTAVE_INSTALLED_BYTES", "OCTAVE_INSTALLED_FILES"]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.match(text, /^\/\/ 由 tools\/build-octave-packages\.py 生成（\d{4}-\d{2}-\d{2}），不要手改/m);
  // 生成参数这一行生成器 --check 靠它认：只许是默认、换一套 BLAS、带 GraphicsMagick 配置这几种写法（下面几条检查对两种 BLAS 都成立）；
  // 「不带三条模块闭包」的产物不在这里认——那份清单下面「三条模块闭包在」那条就过不了，要带它进仓库得连这条测试一起改。
  assert.match(text, /^\/\/   生成：python3 -I tools\/build-octave-packages\.py( --blas (reference|openblas))?( --with-gm-config)?$/m);
});

test("每个包的形状：file 在归档池里、urls 恰好四个（三个国内镜像 + 归档站，顺序钉死）、bytes 正整数、sha256 64 位十六进制、pick 非空", () => {
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg), ["file", "urls", "bytes", "sha256", "pick"], `${pkg.file} 的键`);
    assert.match(pkg.file, /^pool\/main\/[a-z0-9]/, `${pkg.file} 不在 pool/main 下`);
    assert.ok(pkg.file.endsWith("_arm64.deb") || pkg.file.endsWith("_all.deb"), `${pkg.file} 不是 arm64 / all 的 .deb`);
    assert.equal(pkg.urls.length, 4, `${pkg.file} 的来源不是四个`);
    assert.deepEqual(pkg.urls, SOURCES.map((base) => base + pkg.file), `${pkg.file} 的来源`);
    assert.deepEqual(pkg.urls.slice(0, 3), MIRRORS.map((base) => base + pkg.file), `${pkg.file} 的前三个来源不是那三个国内镜像`);
    assert.equal(pkg.urls[3], ARCHIVE + pkg.file, `${pkg.file} 的第四个来源不是归档站`);
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      assert.ok(!/myqcloud\.com|\/cos[-.]/i.test(url), `${url} 像私有桶`);
    }
    assert.ok(isPositiveInteger(pkg.bytes), `${pkg.file} 的 bytes`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256`);
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没有 pick`);
  }
  assert.equal(new Set(PACKAGES.map((pkg) => pkg.file)).size, PACKAGES.length, "有重复的包");
});

test("pick 规则的形状：exact / subtree 二选一，不以 / 开头、不含 ..，落盘路径在 bin/ lib/ share/ LICENSES/ 下", () => {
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
  const subtrees = new Map();
  for (const pkg of PACKAGES) {
    for (const rule of pkg.pick) {
      if (rule.exact !== undefined) {
        assert.ok(!exact.has(rule.dest), `${rule.dest} 被写了两遍（${exact.get(rule.dest)} 和 ${baseName(pkg.file)}）——后写的盖前面的`);
        exact.set(rule.dest, baseName(pkg.file));
      } else {
        // 同一个 dest 下可以有几条子树规则（两处的配置合到一个目录）；它们会不会取到同名文件，没有 .deb 在这里查不了，归生成器 --check。
        subtrees.set(`${rule.dest}/`, baseName(pkg.file));
      }
    }
  }
  for (const [dest, owner] of exact) {
    for (const [prefix, prefixOwner] of subtrees) {
      assert.ok(!dest.startsWith(prefix), `${dest}（${owner}）落在子树 ${prefix}（${prefixOwner}）里——会互相盖`);
    }
  }
});

test("许可全文都有去处：每个被取的包的 copyright 在 LICENSES/ 下（自己不带的由 gcc-10-base 顶）；GPL-3 全文取自 base-files，base-files 只取这一个文件", () => {
  const licenseDests = new Set();
  for (const { pkg, rule } of exactRules()) {
    if (rule.exact !== undefined && /(^|\/)copyright$/.test(rule.exact)) {
      assert.ok(rule.dest.startsWith("LICENSES/") && rule.exact.startsWith("usr/share/doc/"), `${baseName(pkg.file)} 的 ${rule.exact}`);
      licenseDests.add(rule.dest);
    }
  }
  for (const pkg of PACKAGES) {
    const name = packageName(pkg);
    if (LICENSE_ONLY.includes(name)) continue;
    const source = LICENSE_FROM[name] ?? name;
    assert.ok(licenseDests.has(`LICENSES/${source}_copyright`), `${name} 的 copyright 没有取到 LICENSES/ 下`);
  }
  assert.deepEqual(destsOf("base-files"), ["LICENSES/GPL-3"], "base-files 只该取 GPL-3 全文");
  const gpl = exactRules().find((item) => packageName(item.pkg) === "base-files");
  assert.deepEqual(gpl.rule, { exact: "usr/share/common-licenses/GPL-3", dest: "LICENSES/GPL-3", mode: 0o644 });
});

test("入口和 Octave 自己的文件在：bin/octave-cli 可执行、liboctave / liboctinterp 平铺在 lib/、.oct 在 Octave 的模块目录", () => {
  const byDest = new Map(exactRules().map((item) => [item.rule.dest, item.rule]));
  assert.deepEqual(byDest.get("bin/octave-cli"), { exact: "usr/bin/octave-cli", dest: "bin/octave-cli", mode: 0o755 });
  const octave = [...byDest.keys()].filter((dest) => /^lib\/liboctave[^/]*\.so/.test(dest));
  const interp = [...byDest.keys()].filter((dest) => /^lib\/liboctinterp[^/]*\.so/.test(dest));
  assert.deepEqual(octave, ["lib/liboctave.so.8"], "liboctave");
  assert.deepEqual(interp, ["lib/liboctinterp.so.8"], "liboctinterp");
  const octs = [...byDest.keys()].filter((dest) => dest.endsWith(".oct"));
  assert.ok(octs.length > 0 && octs.every((dest) => dest.startsWith(`${OCT_DIR}/`)), `.oct：${octs.join("、")}`);
  for (const name of BASE_MODULES) assert.ok(byDest.has(`${OCT_DIR}/${name}`), `模块目录里没有 ${name}`);
  // 脚本和 etc 配置是子树规则，落在 OCTAVE_HOME 下面的 share/octave/<版本>/。
  const subtrees = PACKAGES.flatMap((pkg) => pkg.pick.filter((rule) => rule.subtree !== undefined).map((rule) => rule.dest));
  assert.ok(subtrees.includes("share/octave/6.2.0/m"), "没有 share/octave/6.2.0/m");
  assert.ok(subtrees.includes("share/octave/6.2.0/etc"), "没有 share/octave/6.2.0/etc");
});

test("数值计算常用的三条模块闭包在（glpk / qhull / sundials）：包在、库平铺在 lib/、.oct 在模块目录里", () => {
  const byDest = new Set(exactRules().map((item) => item.rule.dest));
  const present = new Set(PACKAGES.map(packageName));
  for (const group of EXTRA) {
    for (const name of group.packages) assert.ok(present.has(name), `${group.name} 的包 ${name} 不在清单里`);
    for (const soname of group.libs) assert.ok(byDest.has(`lib/${soname}`), `lib/ 下没有 ${soname}（${group.name}）`);
    for (const name of group.modules) assert.ok(byDest.has(`${OCT_DIR}/${name}`), `模块目录里没有 ${name}（${group.name}）`);
  }
  // 清单里就这 12 个 .oct 里取出来的：Octave 自己的 3 个 + 三条闭包的 5 个，别多也别少。
  const octs = exactRules().map((item) => item.rule.dest).filter((dest) => dest.endsWith(".oct")).map((dest) => baseName(dest)).sort();
  assert.deepEqual(octs, [...BASE_MODULES, ...EXTRA.flatMap((group) => group.modules)].sort(), "取的 .oct 模块");
});

test("BLAS / LAPACK：参考版（libblas3 + liblapack3）和 OpenBLAS 只能有其中一套，都落在 lib/ 下", () => {
  const names = PACKAGES.map(packageName);
  const reference = ["libblas3", "liblapack3"].every((name) => names.includes(name));
  const openblas = names.includes("libopenblas0-pthread");
  assert.ok(reference !== openblas, `参考版 ${reference}、OpenBLAS ${openblas}：应当恰好一套`);
  const dests = new Set(exactRules().map((item) => item.rule.dest));
  for (const soname of ["libblas.so.3", "liblapack.so.3"]) assert.ok(dests.has(`lib/${soname}`), `lib/ 下没有 ${soname}`);
});

test("不含 gnuplot、Mesa 显卡驱动、LLVM、z3、FLTK、音频的包，也不含 App 自带 glibc 已有的那些包", () => {
  for (const pkg of PACKAGES) {
    const name = baseName(pkg.file);
    assert.ok(!BANNED.some((pattern) => pattern.test(name)), `不该有的包：${name}`);
    assert.ok(!REDUNDANT.includes(packageName(pkg)), `App 的 glibc（engine/glibc）里已有它的库，不该再取：${name}`);
  }
  // Octave 自己带名字带 gnuplot / fltk 的脚本（画图后端、文件对话框的 .m），那是 Octave 的一部分；这里只拦程序和模块。
  for (const { rule } of exactRules()) assert.ok(!BANNED.some((pattern) => pattern.test(rule.dest)), `不该有的文件：${rule.dest}`);
});

test("原装的 PKG_ADD 不在 pick 里（工具目录里那一份只能来自附件：两边都取的话 copySupport 遇到同名文件会报错）", () => {
  for (const { pkg, rule } of exactRules()) {
    assert.ok(rule.exact !== OCT_PKG_ADD_IN_DEB, `${baseName(pkg.file)} 的 pick 里还有原装的 PKG_ADD`);
    assert.ok(!rule.dest.endsWith("/PKG_ADD"), `pick 里还有落盘到 ${rule.dest} 的规则`);
  }
  for (const pkg of PACKAGES) {
    for (const rule of pkg.pick) {
      if (rule.subtree !== undefined) assert.ok(!rule.subtree.startsWith("usr/lib/aarch64-linux-gnu/octave/"), `${baseName(pkg.file)} 用子树规则取模块目录，会把原装的 PKG_ADD 一起取进来`);
    }
  }
});

test("附件里的 PKG_ADD：每行 autoload 的目标都在取了的 .oct 里、没有启动时调用 __have_gnuplot__ 的行、__have_gnuplot__ 那条 autoload 留着", () => {
  const octs = new Set(exactRules().map((item) => item.rule.dest).filter((dest) => dest.endsWith(".oct")).map((dest) => baseName(dest)));
  const trimmed = readFileSync(SUPPORT_PKG_ADD, "utf8");
  const lines = trimmed.split("\n");
  assert.equal(lines[lines.length - 1], "", "最后一行没有换行");
  lines.pop();
  const autoloads = [];
  for (const line of lines) {
    assert.ok(!GNUPLOT_PROBE.test(line), `还有启动时调用 __have_gnuplot__ 的行：${line}`);
    for (const name of line.match(/[\w+.-]+\.oct\b/g) ?? []) assert.ok(octs.has(name), `引用了没带的模块 ${name}：${line}`);
    const match = AUTOLOAD.exec(line);
    if (match) {
      assert.ok(octs.has(match[2]), `autoload 的目标 ${match[2]} 不在取了的 .oct 里：${line}`);
      assert.ok(!line.startsWith(" "), "autoload 行该和原文件一样顶格写");
      autoloads.push(`${match[1]} -> ${match[2]}`);
    } else {
      assert.ok(!/^\s*autoload\s*\(/.test(line), `autoload 行不是「autoload (\"名\", \"文件\");」这个写法：${line}`);
    }
  }
  assert.ok(autoloads.includes("__have_gnuplot__ -> __init_gnuplot__.oct"), `没有留着 autoload ("__have_gnuplot__", "__init_gnuplot__.oct");：${autoloads.join("，")}`);
  assert.ok(!/audiodevinfo\.oct|audioread\.oct/.test(trimmed), "还留着音频模块的 autoload");
  // 头部把保留了几行、去掉了几行、原文件几行数清楚了，而且和这份文件对得上。
  const kept = Number(text.match(/^\/\/     保留 (\d+) 行，一字没改/m)?.[1]);
  const removed = Number(text.match(/逐行照抄，只去掉 (\d+) 行。/m)?.[1]);
  const original = Number(text.match(/sha256 [0-9a-f]{64}，\n\/\/     \d+ 字节、(\d+) 行/m)?.[1]);
  assert.ok(kept > 0 && removed > 0 && original > 0, `头部没有写清楚：保留 ${kept}、去掉 ${removed}、原件 ${original}`);
  assert.equal(kept, lines.length, "头部写的保留行数和附件里 PKG_ADD 的行数不一样");
  assert.equal(kept + removed, original, "保留 + 去掉 ≠ 原文件的行数");
  // 头部记的原件里没有那一行 gnuplot 探测、又只去掉这一类：去掉的行数得 ≥ 1；音频的 autoload 至少一行。
  assert.match(text, /^\/\/     去掉 1 行（原文件第 \d+ 行）：if \(__have_gnuplot__ \(\)\) register_graphics_toolkit \("gnuplot"\); endif$/m);
});

test("附件的 locale/C.UTF-8 是 12 个文件，和 engine/cli/jdk-support 里的同名文件 sha256 相同（同一份 C.UTF-8 数据，原样拷）", () => {
  const mine = walkFiles(SUPPORT_LOCALE);
  const theirs = walkFiles(JDK_LOCALE);
  assert.equal(mine.length, LOCALE_FILES, `附件里 locale 是 ${mine.length} 个文件`);
  assert.equal(theirs.length, LOCALE_FILES, `jdk-support 里 locale 是 ${theirs.length} 个文件`);
  assert.deepEqual(mine.map((item) => item.rel), theirs.map((item) => item.rel), "文件名对不上");
  for (const item of mine) {
    const digest = sha256(readFileSync(item.full));
    assert.equal(digest, sha256(readFileSync(join(JDK_LOCALE, item.rel))), `${item.rel} 和 jdk-support 里的不是同一份字节`);
    const line = SOURCES_TEXT.split("\n").find((row) => row.includes(`locale/C.UTF-8/${item.rel} `));
    assert.ok(line && line.includes(digest), `SOURCES.txt 里 ${item.rel} 那一行记的 sha256 和文件对不上`);
  }
  assert.ok(lstatSync(SUPPORT_LOCALE).isDirectory() && !lstatSync(SUPPORT_LOCALE).isSymbolicLink(), "locale/C.UTF-8 得是真实目录（启动器见到才把 LOCPATH 指过去）");
});

test("附件目录里只有这三样（裁过的 PKG_ADD、12 个 locale、SOURCES.txt），都是不带可执行位的普通文件；SOURCES.txt 记着 PKG_ADD 的来源", () => {
  const all = walkFiles(SUPPORT);
  assert.deepEqual(all.map((item) => item.rel).filter((rel) => !rel.startsWith("locale/C.UTF-8/")), ["SOURCES.txt", `${OCT_DIR}/PKG_ADD`].sort(), "附件里多了或少了文件");
  assert.equal(all.length, LOCALE_FILES + 2, "附件里的文件数");
  for (const item of all) assert.ok(!(lstatSync(item.full).mode & 0o111), `${item.rel} 带可执行位：附件里都该是 0644`);
  const digest = sha256(readFileSync(SUPPORT_PKG_ADD));
  assert.ok(SOURCES_TEXT.includes(`${OCT_DIR}/PKG_ADD   ${digest}`), "SOURCES.txt 里记的 PKG_ADD sha256 和文件对不上");
  assert.match(SOURCES_TEXT, /原装的那份不从包里取/);
  assert.match(SOURCES_TEXT, /逐字节拷过来的/);
  assert.match(SOURCES_TEXT, /从 engine\/cli\/jdk-support\/locale\/C\.UTF-8\//);
});

test("头部写的数字 = 清单里算出来的 = 导出的常量（下载字节、装好字节、文件数、整组指纹，都 ±0）；装好的 = 包里取的 + 附件的", () => {
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = (\\S+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(header("OCTAVE_DOWNLOAD_BYTES"), String(download), "头部的下载字节");
  assert.equal(module.OCTAVE_DOWNLOAD_BYTES, download, "OCTAVE_DOWNLOAD_BYTES");
  // 整组指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R 的条目同一个算法）。
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(header("OCTAVE_PACKAGES_SHA256"), fingerprint, "头部的整组指纹");
  assert.equal(module.OCTAVE_PACKAGES_SHA256, fingerprint, "OCTAVE_PACKAGES_SHA256");
  // 装好的字节 / 文件数生成器是按包里的文件表和附件算的，这里没有 .deb：核头部和常量是同一个数，再核「包里取的 + 附件的 = 合计」
  // 这三个数在头部写齐了、算得对，附件那一份和附件目录里的文件数、字节数一致。
  const installed = text.match(/^\/\/   OCTAVE_INSTALLED_BYTES = (\d+)    = 从包里取的 (\d+) \+ 附件的 (\d+)：$/m);
  const files = text.match(/^\/\/   OCTAVE_INSTALLED_FILES = (\d+)    = 从包里取的 (\d+) 个 \+ 附件的 (\d+) 个。$/m);
  assert.ok(installed && files, "头部没有把装好的字节数 / 文件数拆成「包里取的 + 附件的」");
  const [installedBytes, extractedBytes, supportBytes] = installed.slice(1).map(Number);
  const [installedFiles, extractedFiles, supportFiles] = files.slice(1).map(Number);
  assert.equal(installedBytes, extractedBytes + supportBytes, "字节：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedFiles, extractedFiles + supportFiles, "文件：包里取的 + 附件的 ≠ 合计");
  assert.equal(installedBytes, module.OCTAVE_INSTALLED_BYTES, "OCTAVE_INSTALLED_BYTES");
  assert.equal(installedFiles, module.OCTAVE_INSTALLED_FILES, "OCTAVE_INSTALLED_FILES");
  assert.equal(header("OCTAVE_INSTALLED_BYTES"), String(installedBytes), "头部的装好字节");
  assert.equal(header("OCTAVE_INSTALLED_FILES"), String(installedFiles), "头部的装好文件数");
  const support = walkFiles(SUPPORT);
  assert.equal(supportFiles, support.length, "附件的文件数和附件目录对不上");
  assert.equal(supportBytes, support.reduce((sum, item) => sum + lstatSync(item.full).size, 0), "附件的字节数和附件目录对不上");
  // 包里取的：每条 exact 规则一个文件，子树规则至少一个——所以包里取的文件数至少是 exact 规则的条数加子树规则的条数；每条都算一个字节以上。
  const exactCount = exactRules().length;
  const subtreeCount = PACKAGES.reduce((sum, pkg) => sum + pkg.pick.filter((rule) => rule.subtree !== undefined).length, 0);
  assert.ok(extractedFiles >= exactCount + subtreeCount, `包里取的 ${extractedFiles} 个比规则数（exact ${exactCount} + 子树 ${subtreeCount}）还少`);
  assert.ok(extractedBytes > download, "包里取的字节数不该比下载的少（.deb 是压缩的）");
  const count = text.match(/^\/\/ 外置 Octave [\d.]+（科学计算模块）的包清单：Debian 11（bullseye）arm64 官方归档 main 里的 (\d+) 个 \.deb/m);
  assert.ok(count, "头部没有写包数");
  assert.equal(Number(count[1]), PACKAGES.length, "头部的包数");
});

console.log(`ok：外置 Octave 的包清单和附件（${PACKAGES.length} 个包，${passed} 组检查）全部通过`);
