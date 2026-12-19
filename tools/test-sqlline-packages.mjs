#!/usr/bin/env node
// 验证外置 SQLLine 的包清单（engine/cli/sqlline-packages.mjs）和附件目录（engine/cli/sqlline-support/），
// 两个都由 tools/build-sqlline-packages.py 生成。
//
//   node tools/test-sqlline-packages.mjs
//
// 在开发机上跑，不需要手机、不需要网络（缓存里没有文件时只核形状，不联网下载）：
//   · 导出齐全、常量自洽：下载字节 = 四个 jar 之和；装好字节 = jar + 原生库 + 附件目录里的文件大小之和；
//     文件数 = 4 个 jar + 1 个原生库 + 附件文件数；
//   · 每个来源是 https、主机只许四个公开的 Maven 仓库（阿里云、华为云、腾讯云、Maven Central）；
//   · 校验值和字节数的形状；dest / entry 干净；类路径逐个列出 jar（冒号分隔）；
//   · 本机缓存（~/.zcode-android/deps-cache/sqlline-maven/）里有文件时逐个核 sha256 和字节数；
//     sqlite-jdbc 的 jar 在缓存里时再从里面取出原生库条目，核字节数和 sha256；
//   · 生成器自己的 --check 退出码 0（生成物和现在重新算的一字不差）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { openZip } from "../engine/documents/zip.mjs";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "sqlline-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.SQLLINE_PACKAGES;
const EXTRACT = module.SQLLINE_NATIVE_EXTRACT;
const SUPPORT = join(root, "engine", "cli", "sqlline-support");
const CACHE = join(homedir(), ".zcode-android", "deps-cache", "sqlline-maven");
const SHA256 = /^[0-9a-f]{64}$/;
const HOSTS = new Set(["maven.aliyun.com", "repo.huaweicloud.com", "mirrors.cloud.tencent.com", "repo1.maven.org"]);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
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

test("导出齐全、头部说明是生成的，版本号对得上", () => {
  assert.ok(Array.isArray(PACKAGES) && PACKAGES.length === 4, "SQLLINE_PACKAGES 应当是四个包");
  for (const name of [
    "SQLLINE_VERSION",
    "SQLITE_JDBC_VERSION",
    "MYSQL_CONNECTOR_J_VERSION",
    "POSTGRESQL_JDBC_VERSION",
    "SQLLINE_PACKAGES",
    "SQLLINE_NATIVE_EXTRACT",
    "SQLLINE_CLASSPATH",
    "SQLLINE_DOWNLOAD_BYTES",
    "SQLLINE_INSTALLED_BYTES",
    "SQLLINE_INSTALLED_FILES",
  ]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.equal(module.SQLLINE_VERSION, "1.12.0");
  assert.equal(module.SQLITE_JDBC_VERSION, "3.55.0.0");
  assert.equal(module.MYSQL_CONNECTOR_J_VERSION, "8.4.0");
  assert.equal(module.POSTGRESQL_JDBC_VERSION, "42.7.15");
  assert.match(text, /^\/\/ 外置 SQLLine 的包清单（engine\/cli\/sqlline-packages\.mjs）。1\.7\.4。/m);
  assert.match(text, /^\/\/ 由 tools\/build-sqlline-packages\.py 生成，不要手改/m);
  assert.match(text, /^\/\/   python3 -I tools\/build-sqlline-packages\.py --check /m);
});

test("四个包的形状：file / urls / sha256 / bytes / dest；来源都是 https，主机只许那四个", () => {
  assert.deepEqual(PACKAGES.map((pkg) => pkg.dest), [
    "lib/sqlline-1.12.0-jar-with-dependencies.jar",
    "lib/sqlite-jdbc-3.55.0.0.jar",
    "lib/mysql-connector-j-8.4.0.jar",
    "lib/postgresql-42.7.15.jar",
  ]);
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "dest", "file", "sha256", "urls"]);
    assert.ok(pkg.file.endsWith(".jar"), `${pkg.file} 不是 jar`);
    assert.ok(!pkg.dest.startsWith("/") && !pkg.dest.split("/").includes("..") && !pkg.dest.includes("\0"), `${pkg.dest} 不干净`);
    assert.ok(Number.isInteger(pkg.bytes) && pkg.bytes > 0, `${pkg.file} 的 bytes`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256`);
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === 4, `${pkg.file} 要有四个来源`);
    assert.equal(new Set(pkg.urls).size, 4, `${pkg.file} 的来源有重复`);
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      assert.ok(HOSTS.has(new URL(url).host), `${url} 的主机不在四个公开仓库里`);
      assert.ok(url.endsWith(`/${pkg.file}`), `${url} 的路径和 ${pkg.file} 对不上`);
    }
  }
  assert.equal(PACKAGES[0].bytes, 3127944);
  assert.equal(PACKAGES[1].bytes, 12391510);
  assert.equal(PACKAGES[2].bytes, 2533399);
  assert.equal(PACKAGES[3].bytes, 1223422);
  assert.equal(PACKAGES[2].sha256, "d77962877d010777cff997015da90ee689f0f4bb76848340e1488f2b83332af5");
  assert.equal(PACKAGES[3].sha256, "9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881");
});

test("原生库条目的形状：jar 是包里的一个 dest、entry / dest 干净、字节数和 sha256 钉着", () => {
  assert.deepEqual(Object.keys(EXTRACT).sort(), ["bytes", "dest", "entry", "jar", "sha256"]);
  assert.ok(PACKAGES.some((pkg) => pkg.dest === EXTRACT.jar), "extract.jar 不是 packages 里某一项的 dest");
  assert.equal(EXTRACT.jar, "lib/sqlite-jdbc-3.55.0.0.jar");
  assert.equal(EXTRACT.entry, "org/sqlite/native/Linux/aarch64/libsqlitejdbc.so");
  assert.equal(EXTRACT.dest, "lib/native/libsqlitejdbc.so");
  for (const [label, path] of [["entry", EXTRACT.entry], ["dest", EXTRACT.dest]]) {
    assert.ok(typeof path === "string" && path.length > 0 && !path.startsWith("/") && !path.split("/").includes("..") && !path.includes("\0"), `${label} 不干净`);
  }
  assert.equal(EXTRACT.bytes, 1150224);
  assert.equal(EXTRACT.sha256, "6b0c1e400353e0c917e2014523b1f1976fcd88cd2b75da91b353710f2588378d");
  assert.match(EXTRACT.sha256, SHA256);
});

test("类路径逐个列出四个 jar（冒号分隔，不用 *）", () => {
  assert.equal(module.SQLLINE_CLASSPATH, PACKAGES.map((pkg) => pkg.dest).join(":"));
  assert.equal(module.SQLLINE_CLASSPATH.includes("*"), false);
});

test("头部的下载字节 / 装好字节 / 文件数 = 清单 + 附件算出来的（±0）", () => {
  const support = walkFiles(SUPPORT);
  const supportBytes = support.reduce((sum, item) => sum + lstatSync(item.full).size, 0);
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(module.SQLLINE_DOWNLOAD_BYTES, download);
  assert.equal(module.SQLLINE_DOWNLOAD_BYTES, 19276275);
  const installed = download + EXTRACT.bytes + supportBytes;
  assert.equal(module.SQLLINE_INSTALLED_BYTES, installed);
  assert.equal(module.SQLLINE_INSTALLED_BYTES, 20569863);
  assert.equal(module.SQLLINE_INSTALLED_FILES, PACKAGES.length + 1 + support.length);
  assert.equal(module.SQLLINE_INSTALLED_FILES, 21);
  assert.equal(support.length, 16, "附件目录应当有 16 个文件（SOURCES.txt + 15 份许可）");
  for (const rel of [
    "SOURCES.txt",
    "LICENSES/sqlline-LICENSE",
    "LICENSES/sqlite-jdbc-LICENSE",
    "LICENSES/jna-LICENSE",
    "LICENSES/mysql-connector-j-LICENSE",
    "LICENSES/postgresql-LICENSE",
    "LICENSES/postgresql-LICENSE-ongres-scram-client-3.2",
    "LICENSES/postgresql-LICENSE-ongres-scram-common-3.2",
    "LICENSES/postgresql-LICENSE-ongres-saslprep-2.2",
    "LICENSES/postgresql-LICENSE-ongres-stringprep-2.2",
  ]) {
    assert.ok(support.some((item) => item.rel === rel), `附件里没有 ${rel}`);
  }
  for (const item of support) {
    assert.equal(lstatSync(item.full).mode & 0o777, 0o644, `${item.rel} 应当是 0644`);
  }
  const sources = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
  assert.ok(sources.includes("SQLLine 1.12.0"), "SOURCES.txt 里没有 SQLLine 版本");
  assert.ok(sources.includes("sqlite-jdbc 3.55.0.0"), "SOURCES.txt 里没有 sqlite-jdbc 版本");
  assert.ok(sources.includes("mysql-connector-j 8.4.0"), "SOURCES.txt 里没有 mysql-connector-j 版本");
  assert.ok(sources.includes("postgresql 42.7.15"), "SOURCES.txt 里没有 postgresql 版本");
  assert.ok(sources.includes("lib/native/libsqlitejdbc.so"), "SOURCES.txt 里没有原生库");
});

test("本机缓存里有文件时逐个核 sha256 和字节数；sqlite-jdbc 的 jar 里原生库条目也对得上", () => {
  let checked = 0;
  for (const pkg of PACKAGES) {
    const cached = join(CACHE, pkg.file);
    if (!existsSync(cached)) continue;
    const data = readFileSync(cached);
    assert.equal(data.length, pkg.bytes, `${pkg.file} 的字节数和清单对不上`);
    assert.equal(sha256(data), pkg.sha256, `${pkg.file} 的 sha256 和清单对不上`);
    checked += 1;
  }
  const driver = join(CACHE, PACKAGES[1].file);
  if (existsSync(driver)) {
    const zip = openZip(driver, { maxEntries: 10_000, maxEntryBytes: 64 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 });
    try {
      assert.equal(zip.has(EXTRACT.entry), true, `sqlite-jdbc 的 jar 里没有 ${EXTRACT.entry}`);
      const data = zip.read(EXTRACT.entry);
      assert.ok(data, "读不出原生库条目");
      assert.equal(data.length, EXTRACT.bytes, "原生库条目的字节数和清单对不上");
      assert.equal(sha256(data), EXTRACT.sha256, "原生库条目的 sha256 和清单对不上");
    } finally {
      zip.close();
    }
  }
  if (checked === 0) console.log("  （本机缓存里没有 SQLLine 的 jar，跳过缓存核对）");
});

test("生成器 --check 退出码 0（生成物和附件目录和生成器现在算出来的一字不差）", () => {
  const result = spawnSync("python3", ["-I", "tools/build-sqlline-packages.py", "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `build-sqlline-packages.py --check 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^ok：/, "生成器 --check 没有输出 ok");
});

console.log(`ok：外置 SQLLine 的包清单和附件（${PACKAGES.length} 个 jar、${passed} 组检查）全部通过`);
