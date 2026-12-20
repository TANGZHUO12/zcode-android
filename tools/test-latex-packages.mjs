#!/usr/bin/env node
// 验证外置 LaTeX 的包清单（engine/cli/latex-packages.mjs）和附件目录（engine/cli/latex-support/），
// 两个都由 tools/build-latex-packages.py 生成；另跑 tools/test-latex-main.py（纯本机测试 latex_main.py）。
//
//   node tools/test-latex-packages.mjs
//
// 在开发机上跑，不需要手机、不需要网络：
//   · 导出齐全、常量自洽：23 个包（载荷 8 + 运行时 15）、下载 127,336,340 字节、装到工具目录 67 个文件 /
//     147,734,115 字节、首次运行解出 6,241 个文件 / 90,840,016 字节；
//   · 来源只许公开官方归档 / 国内镜像，每个包四个 https 地址；
//   · 载荷（files 形状，8 个）整包落 payload/debs/，其中 texlive-fonts-recommended 只解出真实 pzdr.tfm（Hyperref XeTeX 驱动必需）；
//     运行时（extraPackages 形状）只取 bin/xelatex、bin/xdvipdfmx、
//     bin/kpsewhich + 16 个按 SONAME 落盘的库（真文件、不是软链）；真实闭包是 14 个库包，不含
//     02/06 里多带的 libpcre2-8-0 / libffi7 / libmount1 / libselinux1 / libblkid1；
//   · 依赖环境 depsEnv 七条精确值、depsSubdir / 模板 / locale / LICENSES（23 包）/ SOURCES / pzdr.tfm 内容校验都在；
//   · 本机缓存里有 .deb 时逐个核字节数和 sha256；
//   · 生成器 --check 退出码 0（生成物和附件目录和现在重新算的一字不差）；
//   · tools/test-latex-main.py（latex_main.py 的纯本机测试：ar/tar 安全解包、ls-R、fonts.conf、env、真实载荷解包）通过。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "latex-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const SUPPORT = join(root, "engine", "cli", "latex-support");
const JDK_SUPPORT = join(root, "engine", "cli", "jdk-support");
const CACHE = join(homedir(), ".zcode-android", "deps-cache", "latex-bullseye");
const SHA256 = /^[0-9a-f]{64}$/;
const HOSTS = new Set([
  "mirrors.huaweicloud.com",
  "mirrors.tuna.tsinghua.edu.cn",
  "mirror.nju.edu.cn",
  "archive.debian.org",
]);
const PREFIXES = ["mirrors.huaweicloud.com/debian/", "mirrors.tuna.tsinghua.edu.cn/debian/", "mirror.nju.edu.cn/debian/", "archive.debian.org/debian/"];
const PAYLOAD_NAMES = [
  "texlive-base",
  "texlive-latex-base",
  "texlive-latex-recommended",
  "texlive-xetex",
  "texlive-lang-cjk",
  "texlive-lang-chinese",
  "fonts-lmodern",
  "texlive-fonts-recommended",
];
const RUNTIME_NAMES = [
  "texlive-binaries",
  "libbrotli1",
  "libexpat1",
  "libfontconfig1",
  "libfreetype6",
  "libglib2.0-0",
  "libgraphite2-3",
  "libharfbuzz0b",
  "libicu67",
  "libkpathsea6",
  "libpaper1",
  "libpcre3",
  "libpng16-16",
  "libteckit0",
  "libuuid1",
];
const LIB_NAMES = [
  "libTECkit.so.0",
  "libbrotlicommon.so.1",
  "libbrotlidec.so.1",
  "libexpat.so.1",
  "libfontconfig.so.1",
  "libfreetype.so.6",
  "libglib-2.0.so.0",
  "libgraphite2.so.3",
  "libharfbuzz.so.0",
  "libicudata.so.67",
  "libicuuc.so.67",
  "libkpathsea.so.6",
  "libpaper.so.1",
  "libpcre.so.3",
  "libpng16.so.16",
  "libuuid.so.1",
];
const ENGINE_GLIBC_LIBS = ["libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2", "libutil.so.1", "libanl.so.1", "libnsl.so.1", "libz.so.1", "libzstd.so.1", "libbz2.so.1.0", "libgcc_s.so.1", "liblzma.so.5"];
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const packageName = (pkg) => baseName(pkg.file).split("_")[0];
const walk = (dir) => {
  const out = [];
  const visit = (current) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, item.name);
      assert.equal(item.isSymbolicLink(), false, `附件里不该有软链：${full}`);
      if (item.isDirectory()) visit(full);
      else if (item.isFile()) out.push({ rel: relative(dir, full).split("\\").join("/"), full });
      else assert.fail(`不是普通文件：${full}`);
    }
  };
  visit(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
};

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

test("导出齐全、版本钉死、数字和头部一致", () => {
  for (const name of [
    "LATEX_VERSION",
    "LATEX_TEXLIVE_VERSION",
    "LATEX_PACKAGES_SHA256",
    "LATEX_DOWNLOAD_BYTES",
    "LATEX_PAYLOAD_DOWNLOAD_BYTES",
    "LATEX_RUNTIME_DOWNLOAD_BYTES",
    "LATEX_RUNTIME_INSTALLED_BYTES",
    "LATEX_SUPPORT_BYTES",
    "LATEX_SUPPORT_FILES",
    "LATEX_INSTALLED_BYTES",
    "LATEX_INSTALLED_FILES",
    "LATEX_DEPS_EXTRACTED_BYTES",
    "LATEX_DEPS_EXTRACTED_FILES",
    "LATEX_DEPS_SUBDIR",
    "LATEX_DEPS_ENV",
    "LATEX_ENV",
    "LATEX_PAYLOAD_PACKAGES",
    "LATEX_RUNTIME_PACKAGES",
  ]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.equal(module.LATEX_VERSION, "2020.20210202-3");
  assert.equal(module.LATEX_TEXLIVE_VERSION, "2020");
  assert.equal(module.LATEX_PACKAGES_SHA256, "da942c08783a77ce460f1e22345f58b1a2036bbf00f20b53be46882e9ed16a0a");
  assert.equal(module.LATEX_DOWNLOAD_BYTES, 127336340);
  assert.equal(module.LATEX_PAYLOAD_DOWNLOAD_BYTES, 106229464);
  assert.equal(module.LATEX_RUNTIME_DOWNLOAD_BYTES, 21106876);
  assert.equal(module.LATEX_RUNTIME_INSTALLED_BYTES, 38592824);
  assert.equal(module.LATEX_INSTALLED_BYTES, 147734115);
  assert.equal(module.LATEX_INSTALLED_FILES, 67);
  assert.equal(module.LATEX_DEPS_EXTRACTED_BYTES, 90840016);
  assert.equal(module.LATEX_DEPS_EXTRACTED_FILES, 6241);
  assert.equal(module.LATEX_DEPS_SUBDIR, "latex-texmf");
  assert.equal(module.LATEX_SUPPORT_FILES, 40);
  assert.match(text, /^\/\/ 外置 LaTeX（XeLaTeX \+ ctex 中文排版，Debian 11 bullseye 官方包，TeX Live 2020）的包清单/m);
  assert.match(text, /^\/\/ 由 tools\/build-latex-packages\.py 生成，不要手改/m);
  assert.match(text, /^\/\/   python3 -I tools\/build-latex-packages\.py --check /m);
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = ([0-9a-f]+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  assert.equal(header("LATEX_DOWNLOAD_BYTES"), String(module.LATEX_DOWNLOAD_BYTES));
  assert.equal(header("LATEX_INSTALLED_BYTES"), String(module.LATEX_INSTALLED_BYTES));
  assert.equal(header("LATEX_INSTALLED_FILES"), String(module.LATEX_INSTALLED_FILES));
  assert.equal(header("LATEX_RUNTIME_INSTALLED_BYTES"), String(module.LATEX_RUNTIME_INSTALLED_BYTES));
  assert.equal(header("LATEX_SUPPORT_BYTES"), String(module.LATEX_SUPPORT_BYTES));
  assert.equal(header("LATEX_SUPPORT_FILES"), String(module.LATEX_SUPPORT_FILES));
  assert.equal(header("LATEX_DEPS_EXTRACTED_BYTES"), String(module.LATEX_DEPS_EXTRACTED_BYTES));
  assert.equal(header("LATEX_DEPS_EXTRACTED_FILES"), String(module.LATEX_DEPS_EXTRACTED_FILES));
  assert.equal(header("LATEX_PACKAGES_SHA256"), module.LATEX_PACKAGES_SHA256);
});

test("载荷 8 个包：形状、顺序、四个公开 https 来源、dest 在 payload/debs/<文件名>", () => {
  const packages = module.LATEX_PAYLOAD_PACKAGES;
  assert.ok(Array.isArray(packages) && packages.length === 8);
  assert.deepEqual(packages.map(packageName), PAYLOAD_NAMES);
  const seen = new Set();
  for (const pkg of packages) {
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "dest", "file", "sha256", "urls"]);
    assert.ok(pkg.file.startsWith("pool/main/") && pkg.file.endsWith(".deb"), `${pkg.file} 不在 pool/main 或不是 .deb`);
    assert.ok(!pkg.file.includes("..") && !seen.has(pkg.file), `${pkg.file} 重复或不干净`);
    seen.add(pkg.file);
    assert.ok(Number.isInteger(pkg.bytes) && pkg.bytes > 0);
    assert.match(pkg.sha256, SHA256);
    assert.equal(pkg.dest, `payload/debs/${baseName(pkg.file)}`);
    assert.ok(pkg.dest.startsWith("payload/debs/") && !pkg.dest.includes(".."));
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === 4);
    assert.equal(new Set(pkg.urls).size, 4);
    pkg.urls.forEach((url, index) => {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      const parsed = new URL(url);
      assert.ok(HOSTS.has(parsed.host), `${url} 的主机不在公开来源里`);
      assert.equal(`${parsed.host}/${parsed.pathname.split("/")[1]}/`, PREFIXES[index]);
      assert.equal(baseName(parsed.pathname), baseName(pkg.file));
      assert.ok(!/myqcloud\.com|\/cos[-.]/i.test(url));
    });
  }
  assert.equal(packages[0].bytes, 20842444);
  assert.equal(packages[0].sha256, "79f084832a40e29f281ebc6f3e66a8f641bbb93c3ae7b45179b08b0168b7a785");
  assert.equal(packages[6].bytes, 4540324);
  assert.equal(packages[6].sha256, "9c4083207f4dc66f8d2c70d2bbe53eabcbed082ba8ed87f63450708237417387");
  assert.equal(packages[7].bytes, 5002112);
  assert.equal(packages[7].sha256, "525f68bdc5f36ae9352dde618f8a2daa42df09ddbfaa4d7ed4f26dab5305c6b7");
});

test("运行时 15 个包：形状、四个来源、真实闭包 16 个 SONAME、只有真文件 exact 规则", () => {
  const packages = module.LATEX_RUNTIME_PACKAGES;
  assert.ok(Array.isArray(packages) && packages.length === 15);
  assert.deepEqual(packages.map(packageName), RUNTIME_NAMES);
  for (const banned of ["libpcre2-8-0", "libffi7", "libmount1", "libselinux1", "libblkid1"]) {
    assert.equal(packages.map(packageName).includes(banned), false, `${banned} 不在真实 DT_NEEDED 闭包里，不该带`);
  }
  const dests = new Map();
  const modes = new Map();
  let totalPick = 0;
  for (const pkg of packages) {
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "file", "pick", "sha256", "urls"]);
    assert.ok(pkg.file.startsWith("pool/main/") && pkg.file.endsWith(".deb"));
    assert.ok(Number.isInteger(pkg.bytes) && pkg.bytes > 0);
    assert.match(pkg.sha256, SHA256);
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === 4);
    pkg.urls.forEach((url, index) => {
      assert.ok(url.startsWith("https://"));
      const parsed = new URL(url);
      assert.ok(HOSTS.has(parsed.host));
      assert.equal(`${parsed.host}/${parsed.pathname.split("/")[1]}/`, PREFIXES[index]);
      assert.equal(baseName(parsed.pathname), baseName(pkg.file));
    });
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0);
    const exacts = new Set();
    for (const rule of pkg.pick) {
      assert.deepEqual(Object.keys(rule).sort(), ["dest", "exact", "mode"]);
      assert.ok(rule.exact.startsWith("usr/bin/") || rule.exact.startsWith("usr/lib/") || rule.exact.startsWith("lib/"), rule.exact);
      assert.ok(!rule.exact.startsWith("/") && !rule.exact.includes(".."));
      assert.equal(exacts.has(rule.exact), false, `${pkg.file} exact 重复 ${rule.exact}`);
      exacts.add(rule.exact);
      assert.ok(rule.dest.startsWith("bin/") || rule.dest.startsWith("lib/"), rule.dest);
      assert.ok(!rule.dest.includes("..") && !dests.has(rule.dest), `${rule.dest} 冲突`);
      assert.equal(rule.mode, 0o755);
      dests.set(rule.dest, `${pkg.file}:${rule.exact}`);
      modes.set(rule.dest, rule.mode);
      totalPick += 1;
    }
  }
  assert.equal(totalPick, 19, "运行时应当取 19 个文件（3 个二进制 + 16 个库）");
  for (const bin of ["bin/xelatex", "bin/xdvipdfmx", "bin/kpsewhich"]) {
    assert.ok(dests.has(bin), `缺可执行文件 ${bin}`);
    assert.equal(modes.get(bin), 0o755);
  }
  const libs = [...dests.keys()].filter((dest) => dest.startsWith("lib/")).map((dest) => baseName(dest));
  assert.deepEqual(libs.sort(), [...LIB_NAMES].sort());
  for (const lib of ENGINE_GLIBC_LIBS) {
    assert.equal(libs.includes(lib), false, `${lib} 由 App 的 engine/glibc 提供，不该再取`);
  }
  // 库的真文件必须落在包里的真文件（软链不落盘）：从 pick 的 exact 看 basename 是带版本号的文件名，不是 SONAME 软链
  const realFilePicks = [];
  for (const pkg of packages) {
    for (const rule of pkg.pick) {
      if (rule.dest.startsWith("lib/")) {
        assert.notEqual(baseName(rule.exact), baseName(rule.dest), `${rule.exact} 应当是真文件、不是 SONAME 同名软链`);
        assert.match(baseName(rule.exact), /\.so\..+$/, rule.exact);
        realFilePicks.push(`${baseName(rule.exact)} -> ${baseName(rule.dest)}`);
      }
    }
  }
  assert.equal(realFilePicks.length, 16);
  assert.ok(realFilePicks.some((item) => item.startsWith("libicuuc.so.67.1 -> libicuuc.so.67")));
  assert.ok(realFilePicks.some((item) => item.startsWith("libexpat.so.1.6.12 -> libexpat.so.1")));
  assert.ok(realFilePicks.some((item) => item.startsWith("libpcre.so.3.13.3 -> libpcre.so.3")));
});

test("下载字节 / 装好字节 / 整组指纹都从清单算得出来，和导出的常量一致", () => {
  const payload = module.LATEX_PAYLOAD_PACKAGES;
  const runtime = module.LATEX_RUNTIME_PACKAGES;
  const download = [...payload, ...runtime].reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(download, module.LATEX_DOWNLOAD_BYTES);
  assert.equal(payload.reduce((sum, pkg) => sum + pkg.bytes, 0), module.LATEX_PAYLOAD_DOWNLOAD_BYTES);
  assert.equal(runtime.reduce((sum, pkg) => sum + pkg.bytes, 0), module.LATEX_RUNTIME_DOWNLOAD_BYTES);
  const fingerprint = sha256([...payload, ...runtime].map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(fingerprint, module.LATEX_PACKAGES_SHA256);
  const supportFiles = walk(SUPPORT);
  assert.equal(supportFiles.length, module.LATEX_SUPPORT_FILES);
  assert.equal(supportFiles.reduce((sum, item) => sum + lstatSync(item.full).size, 0), module.LATEX_SUPPORT_BYTES);
  assert.equal(
    module.LATEX_INSTALLED_BYTES,
    module.LATEX_PAYLOAD_DOWNLOAD_BYTES + module.LATEX_RUNTIME_INSTALLED_BYTES + module.LATEX_SUPPORT_BYTES,
  );
  assert.equal(module.LATEX_INSTALLED_FILES, 8 + 19 + module.LATEX_SUPPORT_FILES);
});

test("depsEnv / env / depsSubdir：精确值、只有 {deps}、不超 8 条", () => {
  assert.deepEqual(module.LATEX_DEPS_ENV, {
    TEXMFROOT: "{deps}/share/texlive",
    TEXMFDIST: "{deps}/share/texlive/texmf-dist",
    TEXMF: "{deps}/share/texlive/texmf-dist",
    TEXMFVAR: "{deps}/var/texmf",
    TEXFORMATS: "{deps}/var/texmf/web2c",
    TEXMFCNF: "{deps}/share/texlive/texmf-dist/web2c",
    FONTCONFIG_FILE: "{deps}/etc/fonts/fonts.conf",
  });
  assert.equal(Object.keys(module.LATEX_DEPS_ENV).length, 7);
  for (const [key, value] of Object.entries(module.LATEX_DEPS_ENV)) {
    assert.match(key, /^[A-Z_][A-Z0-9_]*$/);
    assert.equal(value.split("{deps}").length - 1, 1, `${key} 必须恰好一个 {deps}`);
    assert.equal(/[{}]/.test(value.split("{deps}").join("")), false, `${key} 不能有别的花括号`);
    const suffix = value.slice("{deps}".length);
    if (suffix !== "") {
      assert.ok(suffix.startsWith("/"));
      for (const segment of suffix.slice(1).split("/")) {
        assert.ok(segment !== "" && segment !== "." && segment !== ".." && /^[A-Za-z0-9._-]+$/.test(segment), `${key} 的后缀段不干净`);
      }
    }
  }
  assert.deepEqual(module.LATEX_ENV, { LC_ALL: "C.UTF-8" });
  assert.equal(module.LATEX_DEPS_SUBDIR, "latex-texmf");
  assert.match(module.LATEX_DEPS_SUBDIR, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.ok(["LC_ALL", "LANG"].every((key) => !Object.hasOwn(module.LATEX_DEPS_ENV, key)), "LC_ALL 在静态 env，不在 depsEnv");
});

test("附件目录：40 个普通文件、无软链、权限、LICENSES、locale、模板、manifest", () => {
  const files = walk(SUPPORT);
  assert.equal(files.length, 40);
  const byRel = new Map(files.map((item) => [item.rel, item]));
  for (const item of files) {
    const mode = lstatSync(item.full).mode & 0o777;
    assert.equal(mode, item.rel === "bin/latex_main.py" ? 0o755 : 0o644, `${item.rel} 的权限是 ${mode.toString(8)}`);
  }
  assert.ok(byRel.has("bin/latex_main.py"));
  assert.ok(byRel.has("share/latex/fonts.conf.in"));
  assert.ok(byRel.has("share/latex/templates/ctexart.tex"));
  assert.ok(byRel.has("share/latex/deps-manifest.json"));
  assert.ok(byRel.has("SOURCES.txt"));
  const licenseFiles = files.filter((item) => item.rel.startsWith("LICENSES/"));
  assert.equal(licenseFiles.length, 23);
  for (const name of [...PAYLOAD_NAMES, ...RUNTIME_NAMES]) {
    const item = byRel.get(`LICENSES/${name}_copyright`);
    assert.ok(item, `缺 LICENSES/${name}_copyright`);
    assert.ok(lstatSync(item.full).size > 0);
  }
  const localeFiles = files.filter((item) => item.rel.startsWith("locale/C.UTF-8/"));
  assert.equal(localeFiles.length, 12);
  const jdkSources = readFileSync(join(JDK_SUPPORT, "SOURCES.txt"), "utf8");
  const documented = new Map([...jdkSources.matchAll(/^\s+([0-9a-f]{64})\s+(\S+)\s*$/gm)].map((match) => [match[2], match[1]]));
  for (const item of localeFiles) {
    const rel = item.rel.slice("locale/C.UTF-8/".length);
    assert.equal(sha256(readFileSync(item.full)), documented.get(rel), `${item.rel} 和 jdk-support 的同名文件不一致`);
  }
  const fontsTemplate = readFileSync(byRel.get("share/latex/fonts.conf.in").full, "utf8");
  assert.ok(fontsTemplate.includes("{{TEXMFDIST}}") && fontsTemplate.includes("{{FONTCONFIG_CACHE}}"));
  const ctexTemplate = readFileSync(byRel.get("share/latex/templates/ctexart.tex").full, "utf8");
  assert.ok(ctexTemplate.includes("ctexart") && ctexTemplate.includes("fontset=fandol") && ctexTemplate.includes("amsmath"));
  const sources = readFileSync(byRel.get("SOURCES.txt").full, "utf8");
  for (const name of [...PAYLOAD_NAMES, ...RUNTIME_NAMES]) assert.ok(sources.includes(name), `SOURCES.txt 缺 ${name}`);
  for (const pkg of [...module.LATEX_PAYLOAD_PACKAGES, ...module.LATEX_RUNTIME_PACKAGES]) {
    assert.ok(sources.includes(pkg.sha256), `SOURCES.txt 缺 ${baseName(pkg.file)} 的 sha256`);
    assert.ok(sources.includes(pkg.urls[0]), "SOURCES.txt 缺来源地址");
  }
  for (const token of ["depsSubdir: latex-texmf", "TEXMFROOT", "FONTCONFIG_FILE", "LC_ALL=C.UTF-8", "tikz", "tcolorbox", "enumitem", "biblatex", "adobemapping", "pzdr.tfm", "texlive-fonts-recommended"]) {
    assert.ok(sources.includes(token), `SOURCES.txt 缺 ${token}`);
  }
  for (const rel of ["bin/latex_main.py", "share/latex/fonts.conf.in", "share/latex/templates/ctexart.tex"]) {
    assert.ok(sources.includes(sha256(readFileSync(byRel.get(rel).full))), `SOURCES.txt 没钉住 ${rel} 的 sha256`);
  }

  const manifest = JSON.parse(readFileSync(byRel.get("share/latex/deps-manifest.json").full, "utf8"));
  assert.equal(manifest.schema, 1);
  assert.equal(manifest.generator, "tools/build-latex-packages.py");
  assert.equal(manifest.version, module.LATEX_VERSION);
  assert.equal(manifest.texlive, "2020");
  assert.equal(manifest.packagesSha256, module.LATEX_PACKAGES_SHA256);
  assert.equal(manifest.tree, "share/texlive/texmf-dist");
  assert.equal(manifest.fontconfig, "etc/fonts/fonts.conf");
  assert.equal(manifest.lsR, "share/texlive/texmf-dist/ls-R");
  assert.equal(manifest.payload.length, 8);
  assert.deepEqual(manifest.payload.map((entry) => entry.name), PAYLOAD_NAMES);
  assert.equal(manifest.totals.files, module.LATEX_DEPS_EXTRACTED_FILES);
  assert.equal(manifest.totals.bytes, module.LATEX_DEPS_EXTRACTED_BYTES);
  assert.equal(manifest.totals.linksSkipped, 219);
  const inventoryPaths = new Set();
  let inventoryFiles = 0;
  let inventoryBytes = 0;
  for (const entry of manifest.payload) {
    const pkg = module.LATEX_PAYLOAD_PACKAGES.find((candidate) => baseName(candidate.file) === entry.file);
    assert.ok(pkg, `manifest 里有清单外的载荷 ${entry.file}`);
    assert.equal(entry.bytes, pkg.bytes);
    assert.equal(entry.sha256, pkg.sha256);
    assert.equal(entry.dest, pkg.dest);
    assert.ok(entry.files > 0 && entry.fileBytes > 0);
    assert.ok(Array.isArray(entry.rules) && entry.rules.length > 0);
    for (const rule of entry.rules) {
      assert.ok(rule.subtree.startsWith("usr/share/") && rule.dest.startsWith("share/texlive/texmf-dist"));
      for (const pattern of rule.exclude ?? []) assert.ok(!pattern.startsWith("/"));
    }
    // 完整文件清单（相对 texmf-dist 的路径 + 字节数）：复用校验靠它发现非关键宏包 / 字体缺失
    assert.ok(Array.isArray(entry.inventory), `${entry.name} 缺 inventory`);
    assert.equal(entry.inventory.length, entry.files, `${entry.name} inventory 条数不对`);
    const inventoryMap = new Map();
    let entryInventoryBytes = 0;
    for (const item of entry.inventory) {
      assert.ok(Array.isArray(item) && item.length === 2 && typeof item[0] === "string" && item[0].length > 0);
      assert.ok(Number.isInteger(item[1]) && item[1] > 0, `${entry.name}:${item[0]} 的字节数不对`);
      assert.ok(!item[0].startsWith("/") && !item[0].includes("..") && !item[0].includes("\\"), `${entry.name}:${item[0]} 路径不干净`);
      assert.equal(inventoryPaths.has(item[0]), false, `inventory 路径重复：${item[0]}`);
      inventoryPaths.add(item[0]);
      inventoryMap.set(item[0], item[1]);
      entryInventoryBytes += item[1];
    }
    assert.equal(entryInventoryBytes, entry.fileBytes, `${entry.name} inventory 字节数和不等于 fileBytes`);
    // 内容校验清单：只对关键小文件记 sha256（pzdr.tfm 防同大小冒充 / 旧临时补丁被当成正确内容）
    assert.ok(Array.isArray(entry.checksums), `${entry.name} 缺 checksums`);
    const seenChecksum = new Set();
    for (const item of entry.checksums) {
      assert.ok(Array.isArray(item) && item.length === 2 && typeof item[0] === "string", `${entry.name} checksums 项不对`);
      assert.ok(inventoryMap.has(item[0]), `${entry.name} checksums 指向清单外：${item[0]}`);
      assert.match(item[1], SHA256, `${entry.name}:${item[0]} 的 sha256 不对`);
      assert.equal(seenChecksum.has(item[0]), false, `${entry.name} checksums 重复：${item[0]}`);
      seenChecksum.add(item[0]);
    }
    inventoryFiles += entry.inventory.length;
    inventoryBytes += entryInventoryBytes;
  }
  const pzdrEntry = manifest.payload.find((entry) => entry.name === "texlive-fonts-recommended");
  assert.ok(pzdrEntry, "manifest 缺 texlive-fonts-recommended 载荷");
  assert.equal(pzdrEntry.files, 1);
  assert.equal(pzdrEntry.fileBytes, 1528);
  assert.deepEqual(pzdrEntry.inventory, [["fonts/tfm/adobe/zapfding/pzdr.tfm", 1528]]);
  assert.deepEqual(pzdrEntry.checksums, [["fonts/tfm/adobe/zapfding/pzdr.tfm", "6b4254217851e285d1d5c6dfe677284396eeffc59f709ad775404b76dc99d513"]]);
  assert.deepEqual(pzdrEntry.rules, [{ subtree: "usr/share/texlive/texmf-dist/fonts/tfm/adobe/zapfding", dest: "share/texlive/texmf-dist/fonts/tfm/adobe/zapfding" }]);
  assert.equal(inventoryFiles, module.LATEX_DEPS_EXTRACTED_FILES);
  assert.equal(inventoryBytes, module.LATEX_DEPS_EXTRACTED_BYTES);
  assert.ok(sources.includes("完整清单") || sources.includes("完整文件清单"), "SOURCES.txt 没写完整文件清单");
  // manifest 里不写绝对路径、日期，保证 --check 逐字节确定
  assert.equal(/(^|["\s])\/(Users|data|private|tmp|var\/folders)/.test(JSON.stringify(manifest)), false);
  assert.equal(/(^|["\s])\/(Users|data|private|tmp|var\/folders)/.test(sources), false);
});

test("本机缓存里有 .deb 时逐个核字节数和 sha256", () => {
  const all = [...module.LATEX_PAYLOAD_PACKAGES, ...module.LATEX_RUNTIME_PACKAGES];
  let checked = 0;
  for (const pkg of all) {
    const cached = join(CACHE, baseName(pkg.file));
    if (!existsSync(cached)) continue;
    const data = readFileSync(cached);
    assert.equal(data.length, pkg.bytes, `${baseName(pkg.file)} 字节数和清单对不上`);
    assert.equal(sha256(data), pkg.sha256, `${baseName(pkg.file)} sha256 和清单对不上`);
    checked += 1;
  }
  if (checked === 0) console.log("  （本机缓存里没有 LaTeX 的 .deb，跳过缓存核对）");
  else assert.equal(checked, 23, `缓存里只核到了 ${checked} 个包（应当 23 个）`);
});

test("生成器 --check 退出码 0（生成物和附件目录和现在重新算的一字不差）", () => {
  const result = spawnSync("python3", ["-I", "tools/build-latex-packages.py", "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `build-latex-packages.py --check 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /通过：\d+ 字节，sha256 [0-9a-f]{64}/s);
});

test("latex_main.py 的纯本机测试（tools/test-latex-main.py）通过", () => {
  const result = spawnSync("python3", ["-B", "-I", "tools/test-latex-main.py"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180000,
  });
  assert.equal(result.status, 0, `test-latex-main.py 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /ok：latex_main\.py 的 \d+ 组纯本机测试全部通过/);
});

console.log(`ok：外置 LaTeX 的包清单和附件（23 个包、${passed} 组检查）全部通过`);
