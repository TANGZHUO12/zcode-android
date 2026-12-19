#!/usr/bin/env node
// 验证外置 SSH 的包清单（engine/cli/ssh-packages.mjs）和附件目录（engine/cli/ssh-support/），
// 两个都由 tools/build-ssh-packages.py 生成。
//
//   node tools/test-ssh-packages.mjs
//
// 在开发机上跑，不需要手机、不需要网络（缓存里没有 .deb 时只核形状，不联网下载）：
//   · 导出齐全、常量自洽：18 个包、下载 5,505,680 字节、从包里取 48 个文件 15,933,391 字节；
//   · 头部说明里写的数字、整组指纹和导出常量、清单里算出来的一致；
//   · 每个包的来源是 https，主机只许 Debian 官方 / 公开镜像 / snapshot；主池 7 个来源、安全池 6 个；
//   · pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 是真文件路径、dest 干净、不重复、
//     落盘只在 bin/ lib/ etc/ LICENSES/ 下面；全部可执行文件（ssh / scp / sftp / ssh-keygen / ssh-keyscan /
//     ssh-add / ssh-agent + ssh-argv0 / ssh-copy-id + 3 个 helper + ssh_config）都在；17 个依赖库按 NEEDED 名落到 lib/；
//     引擎 glibc241 已有的库名（libc、libz 这些）一个都不在；
//   · 附件只有 SOURCES.txt，写清每个包的来源、版本、字节数、sha256 和许可说明；
//   · 本机缓存（~/.zcode-android/deps-cache/ssh-trixie/）里有 .deb 时逐个核字节数和 sha256；
//   · 生成器自己的 --check 退出码 0（生成物和现在重新算的一字不差）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "ssh-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.SSH_PACKAGES;
const SUPPORT = join(root, "engine", "cli", "ssh-support");
const CACHE = join(homedir(), ".zcode-android", "deps-cache", "ssh-trixie");
const SHA256 = /^[0-9a-f]{64}$/;
const OFFICIAL_HOSTS = new Set([
  "deb.debian.org",
  "security.debian.org",
  "mirrors.aliyun.com",
  "mirrors.huaweicloud.com",
  "mirrors.tuna.tsinghua.edu.cn",
  "mirror.nju.edu.cn",
  "mirrors.tencent.com",
  "snapshot.debian.org",
]);
const ENGINE_GLIBC241_LIBS = [
  "libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2", "libutil.so.1",
  "libanl.so.1", "libnsl.so.1", "libz.so.1", "libzstd.so.1", "libbz2.so.1.0", "libgcc_s.so.1", "liblzma.so.5",
];
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const walkFiles = (dir) => {
  const out = [];
  const walk = (current) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, item.name);
      assert.equal(item.isSymbolicLink(), false, `附件里不该有软链：${full}`);
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) out.push({ rel: relative(dir, full).split("\\").join("/"), full });
      else assert.fail(`不是普通文件：${full}`);
    }
  };
  walk(dir);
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

test("导出齐全、头部说明是生成的，版本号钉死", () => {
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length === 18, "SSH_PACKAGES 应当是 18 个包");
  for (const name of [
    "SSH_OPENSSH_VERSION",
    "SSH_VERSION",
    "SSH_PACKAGES_SHA256",
    "SSH_DOWNLOAD_BYTES",
    "SSH_INSTALLED_BYTES",
    "SSH_INSTALLED_FILES",
    "SSH_PACKAGES",
  ]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.equal(module.SSH_OPENSSH_VERSION, "1:10.0p1-7+deb13u4");
  assert.equal(module.SSH_VERSION, "10.0p2");
  assert.equal(module.SSH_PACKAGES_SHA256, "45b395b589343e84b7562a78ee71851affc95515a63b85babb975af21dfb59cb");
  assert.equal(module.SSH_DOWNLOAD_BYTES, 5505680);
  assert.equal(module.SSH_INSTALLED_BYTES, 15933391);
  assert.equal(module.SSH_INSTALLED_FILES, 48);
  assert.match(text, /^\/\/ 外置 SSH（OpenSSH 客户端，Debian 13 trixie 官方包）的包清单/m);
  assert.match(text, /^\/\/ 由 tools\/build-ssh-packages\.py 生成，不要手改/m);
  assert.match(text, /^\/\/   python3 -I tools\/build-ssh-packages\.py --check /m);
});

test("18 个包的形状：file / urls / bytes / sha256 / pick；来源只许 Debian 官方 + 公开镜像 + snapshot", () => {
  const seenFiles = new Set();
  const snapshotSha1 = new Set();
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "file", "pick", "sha256", "urls"]);
    assert.ok(pkg.file.endsWith(".deb") && !pkg.file.startsWith("/") && !pkg.file.includes(".."), `${pkg.file} 不干净`);
    assert.equal(seenFiles.has(pkg.file), false, `${pkg.file} 重复`);
    seenFiles.add(pkg.file);
    assert.ok(Number.isInteger(pkg.bytes) && pkg.bytes > 0, `${pkg.file} 的 bytes`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256`);
    const security = pkg.file.startsWith("pool/updates/");
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === (security ? 6 : 7), `${pkg.file} 来源数不对`);
    assert.equal(new Set(pkg.urls).size, pkg.urls.length, `${pkg.file} 的来源有重复`);
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      const parsed = new URL(url);
      assert.ok(OFFICIAL_HOSTS.has(parsed.host), `${url} 的主机不在公开来源里`);
      assert.ok(!/myqcloud\.com/i.test(url), `${url} 不该是私有桶`);
      assert.equal(baseName(url), baseName(pkg.file), `${url} 的文件名和 ${pkg.file} 对不上`);
      if (parsed.host === "snapshot.debian.org") {
        const match = /^\/file\/([0-9a-f]{40})\/([^/]+)$/.exec(parsed.pathname);
        assert.ok(match && match[2] === baseName(pkg.file), `snapshot 地址形状不对：${url}`);
        snapshotSha1.add(match[1]);
      }
    }
    assert.ok(pkg.urls.some((url) => url.startsWith("https://deb.debian.org/")), `${pkg.file} 缺官方来源`);
    assert.ok(pkg.urls.some((url) => new URL(url).host === "snapshot.debian.org"), `${pkg.file} 缺 snapshot 兜底`);
    assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写 pick`);
  }
  assert.equal(snapshotSha1.size, 18, "每个包都要有自己的 snapshot sha1 地址");
  assert.equal(baseName(PACKAGES[0].file), "openssh-client_10.0p1-7+deb13u4_arm64.deb");
  assert.equal(PACKAGES[0].bytes, 926832);
  assert.equal(PACKAGES[0].sha256, "e900c13c9a5267714fc2c2c1f369fe4a667c7dd4031266b1480250320f0bfcfb");
  const libs = PACKAGES.slice(1).map((pkg) => baseName(pkg.file).split("_")[0]);
  assert.deepEqual(libs, [
    "libbsd0", "libcap2", "libcbor0.10", "libcom-err2", "libedit2", "libfido2-1", "libgssapi-krb5-2", "libk5crypto3",
    "libkeyutils1", "libkrb5-3", "libkrb5support0", "libmd0", "libpcre2-8-0", "libselinux1", "libssl3t64", "libtinfo6", "libudev1",
  ]);
});

test("pick 和 extractDebPick 同口径：exact / dest 干净、不重复、只在 bin/ lib/ etc/ LICENSES/ 下", () => {
  const dests = new Set();
  const modes = new Map();
  let total = 0;
  for (const pkg of PACKAGES) {
    const exacts = new Set();
    for (const rule of pkg.pick) {
      assert.deepEqual(Object.keys(rule).sort(), ["dest", "exact", "mode"]);
      assert.ok(
        typeof rule.exact === "string" && rule.exact.length > 0 && !rule.exact.startsWith("/") && !rule.exact.split("/").includes("..") && !rule.exact.includes("\0"),
        `${rule.exact} 不干净`,
      );
      assert.ok(
        typeof rule.dest === "string" && rule.dest.length > 0 && !rule.dest.startsWith("/") && !rule.dest.split("/").includes("..") && !rule.dest.includes("\0"),
        `${rule.dest} 不干净`,
      );
      assert.equal(exacts.has(rule.exact), false, `${pkg.file} 里 exact 重复：${rule.exact}`);
      exacts.add(rule.exact);
      assert.equal(dests.has(rule.dest), false, `dest 冲突：${rule.dest}`);
      dests.add(rule.dest);
      assert.ok(["bin/", "lib/", "etc/", "LICENSES/"].some((prefix) => rule.dest.startsWith(prefix)), `落盘路径不在允许的前缀下：${rule.dest}`);
      assert.ok(rule.mode === 0o755 || rule.mode === 0o644, `${rule.dest} 的 mode 不对`);
      modes.set(rule.dest, rule.mode);
      total += 1;
    }
  }
  assert.equal(total, 48, "取的文件数应当是 48");
  for (const bin of ["ssh", "scp", "sftp", "ssh-keygen", "ssh-keyscan", "ssh-add", "ssh-agent", "ssh-argv0", "ssh-copy-id"]) {
    assert.equal(modes.get(`bin/${bin}`), 0o755, `缺可执行文件 bin/${bin}`);
  }
  for (const helper of ["ssh-keysign", "ssh-pkcs11-helper", "ssh-sk-helper"]) {
    assert.equal(modes.get(`lib/openssh/${helper}`), 0o755, `缺 helper lib/openssh/${helper}`);
  }
  assert.equal(modes.get("etc/ssh/ssh_config"), 0o644);
  assert.equal(modes.get("LICENSES/openssh-client_copyright"), 0o644);
  const libs = [...dests].filter((dest) => dest.startsWith("lib/") && !dest.startsWith("lib/openssh/"));
  assert.equal(libs.length, 17, "应当有 17 个依赖库");
  for (const lib of libs) {
    const soname = baseName(lib);
    assert.equal(ENGINE_GLIBC241_LIBS.includes(soname), false, `${soname} 应当由 engine/glibc241 提供，不该再取`);
    assert.ok(modes.get(lib) === 0o755, `${lib} 的 mode 不对`);
  }
  for (const soname of [
    "libbsd.so.0", "libcap.so.2", "libcbor.so.0.10", "libcom_err.so.2", "libedit.so.2", "libfido2.so.1",
    "libgssapi_krb5.so.2", "libk5crypto.so.3", "libkeyutils.so.1", "libkrb5.so.3", "libkrb5support.so.0",
    "libmd.so.0", "libpcre2-8.so.0", "libselinux.so.1", "libcrypto.so.3", "libtinfo.so.6", "libudev.so.1",
  ]) {
    assert.ok(libs.includes(`lib/${soname}`), `缺依赖库 lib/${soname}`);
  }
  assert.equal(libs.includes("lib/libssl.so.3"), false, "ssh 不 NEEDED libssl.so.3，不该取");
  assert.equal(libs.includes("lib/libpsx.so.2"), false, "libpsx 不在 NEEDED 里，不该取");
});

test("头部写的数字 = 清单里算出来的 = 导出的常量（下载字节、装好字节、文件数、整组指纹）", () => {
  const header = (name) => {
    const match = text.match(new RegExp(`^//   ${name} = ([0-9a-f]+)`, "m"));
    assert.ok(match, `头部没有 ${name}`);
    return match[1];
  };
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(download, 5505680);
  assert.equal(module.SSH_DOWNLOAD_BYTES, download);
  assert.equal(header("SSH_DOWNLOAD_BYTES"), String(download));
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(module.SSH_PACKAGES_SHA256, fingerprint);
  assert.equal(header("SSH_PACKAGES_SHA256"), fingerprint);
  assert.match(text, /^\/\/   SSH_INSTALLED_BYTES = 15933391 /m);
  assert.match(text, /^\/\/   SSH_INSTALLED_FILES = 48 /m);
  assert.equal(module.SSH_INSTALLED_BYTES, 15933391);
  assert.equal(module.SSH_INSTALLED_FILES, 48);
});

test("附件只有 SOURCES.txt，写清每个包的来源、版本、字节数、sha256 和许可说明", () => {
  const support = walkFiles(SUPPORT);
  assert.deepEqual(support.map((item) => item.rel), ["SOURCES.txt"]);
  assert.equal(lstatSync(support[0].full).mode & 0o777, 0o644);
  const sources = readFileSync(support[0].full, "utf8");
  assert.ok(sources.includes("openssh-client 1:10.0p1-7+deb13u4"), "SOURCES.txt 没写 OpenSSH 版本");
  assert.ok(sources.includes("engine/glibc241"), "SOURCES.txt 没写 glibc241");
  assert.ok(sources.includes("BSD"), "SOURCES.txt 没写许可");
  for (const pkg of PACKAGES) {
    assert.ok(sources.includes(pkg.file), `SOURCES.txt 里没有 ${pkg.file}`);
    assert.ok(sources.includes(String(pkg.bytes)), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的字节数`);
    assert.ok(sources.includes(pkg.sha256), `SOURCES.txt 里没有 ${baseName(pkg.file)} 的 sha256`);
    for (const url of pkg.urls) assert.ok(sources.includes(url), `SOURCES.txt 里没有来源 ${url}`);
    for (const rule of pkg.pick) {
      assert.ok(sources.includes(rule.exact), `SOURCES.txt 里没有 ${rule.exact}`);
      assert.ok(sources.includes(rule.dest), `SOURCES.txt 里没有 ${rule.dest}`);
    }
  }
});

test("本机缓存里有 .deb 时逐个核字节数和 sha256", () => {
  let checked = 0;
  for (const pkg of PACKAGES) {
    const cached = join(CACHE, baseName(pkg.file));
    if (!existsSync(cached)) continue;
    const data = readFileSync(cached);
    assert.equal(data.length, pkg.bytes, `${baseName(pkg.file)} 的字节数和清单对不上`);
    assert.equal(sha256(data), pkg.sha256, `${baseName(pkg.file)} 的 sha256 和清单对不上`);
    checked += 1;
  }
  if (checked === 0) console.log("  （本机缓存里没有 SSH 的 .deb，跳过缓存核对）");
  else assert.equal(checked, 18, `缓存里只核到了 ${checked} 个包`);
});

test("生成器 --check 退出码 0（生成物和附件目录和生成器现在算出来的一字不差）", () => {
  const result = spawnSync("python3", ["-I", "tools/build-ssh-packages.py", "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `build-ssh-packages.py --check 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^ok：/, "生成器 --check 没有输出 ok");
});

console.log(`ok：外置 SSH 的包清单和附件（${PACKAGES.length} 个包、${passed} 组检查）全部通过`);
