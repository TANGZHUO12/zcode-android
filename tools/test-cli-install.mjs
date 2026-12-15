// 1.6.7 外置 CLI 工具：清单、注册表归一化、停用标记、多源下载、流式 tar 解包、安装器、异步任务、卸载。
//
//   node tools/test-cli-install.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { downloadWithMirrors } from "../engine/cli/download.mjs";
import { clearFinishedJob, getInstallJob, startInstallJob, waitForInstallJob } from "../engine/cli/install-job.mjs";
import { cleanStale, installTool, removeTool } from "../engine/cli/install.mjs";
import {
  CATALOG,
  catalogEntry,
  disabledFile,
  homeDir,
  installedTools,
  isDisabled,
  normalizeRecord,
  readRegistry,
  registryFile,
  setDisabled,
  toolDir,
  writeRegistry,
} from "../engine/cli/state.mjs";
import { extractDebPick, extractTarGzTree, extractTarXzPick } from "../engine/cli/tar.mjs";

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** 造最小 zip（单条目 store）。 */
function makeZip(name, content) {
  const fileName = Buffer.from(name, "utf8");
  const body = Buffer.from(content);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(body.length, 22);
  header.writeUInt16LE(fileName.length, 26);
  const local = Buffer.concat([header, fileName, body]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  const directory = Buffer.concat([central, fileName]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

/** 造标准 ustar tar 字节流，支持普通文件、目录、软链、硬链、设备节点。 */
function makeTar(entries) {
  const chunks = [];
  for (const item of entries) {
    const body = item.content ? Buffer.from(item.content) : Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(item.name, 0, 100, "utf8");
    header.write((item.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156); // checksum placeholder
    header.write(item.typeflag ?? "0", 156, 1, "ascii");
    if (item.linkname) header.write(item.linkname, 157, 100, "utf8");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    chunks.push(header);
    if (body.length > 0) {
      chunks.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks EOF
  return Buffer.concat(chunks);
}

function makeTarXz(entries) {
  const tar = makeTar(entries);
  let res = spawnSync("xz", ["-c"], { input: tar });
  if (res.error && res.error.code === "ENOENT") {
    res = spawnSync("python3", ["-I", "-c", "import lzma, sys; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read()))"], {
      input: tar,
    });
  }
  if (res.error || res.status !== 0) {
    throw new Error(`测试需要本机 xz 或 python3(lzma) 命令：${res.error?.message || res.stderr?.toString()}`);
  }
  return res.stdout;
}

/** 造一个最小的 .deb（ar 归档：debian-binary + control.tar.gz + data.tar.gz）。entries 和 makeTar 的一样。 */
function makeDeb(entries) {
  const member = (name, data) => {
    const header = Buffer.alloc(60);
    header.write(name.padEnd(16, " "), 0, 16, "ascii");
    header.write("0".padEnd(12, " "), 16, 12, "ascii");
    header.write("0".padEnd(6, " "), 28, 6, "ascii");
    header.write("0".padEnd(6, " "), 34, 6, "ascii");
    header.write("100644".padEnd(8, " "), 40, 8, "ascii");
    header.write(String(data.length).padEnd(10, " "), 48, 10, "ascii");
    header.write("`\n", 58, 2, "ascii");
    return Buffer.concat([header, data, ...(data.length % 2 ? [Buffer.from("\n")] : [])]);
  };
  const control = gzipSync(makeTar([{ name: "./control", typeflag: "0", mode: 0o644, content: "Package: test\nVersion: 1\n" }]));
  const data = gzipSync(makeTar(entries));
  return Buffer.concat([
    Buffer.from("!<arch>\n"),
    member("debian-binary", Buffer.from("2.0\n")),
    member("control.tar.gz", control),
    member("data.tar.gz", data),
  ]);
}

const root = mkdtempSync(join(tmpdir(), "zc-cli-167-"));
const appDir = join(root, "app");
const cacheDir = join(root, "cache");
mkdirSync(join(appDir, "files", "cli"), { recursive: true });

// 造测试样本包
const zipBin = Buffer.from("#!/bin/sh\necho zip-v1\n" + "a".repeat(256));
const zipPkg = makeZip("tool-1.0/tool", zipBin);

const zipBinV2 = Buffer.from("#!/bin/sh\necho zip-v2\n" + "b".repeat(256));
const zipPkgV2 = makeZip("tool-2.0/tool", zipBinV2);

const pyTarGz = gzipSync(
  makeTar([
    { name: "python/bin/", typeflag: "5", mode: 0o755 },
    { name: "python/bin/python3.13", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho py313\n" },
    { name: "python/bin/python3", typeflag: "2", linkname: "python3.13" },
    { name: "python/lib/hello.py", typeflag: "0", mode: 0o644, content: "print('hi')\n" },
  ]),
);

// 带附件的工具（1.6.8 的 Rust）：官方包里只有三个组件，入口 bin/cargo-shim 在引擎包自带的附件里。
const rustTarXz = makeTarXz([
  { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
  { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
  { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
]);
// 撞名用：官方包里也有一个 bin/cargo-shim。
const rustClashTarXz = makeTarXz([
  { name: "rust-1.100.1/rustc/bin/cargo-shim", typeflag: "0", mode: 0o755, content: "FAKE" },
  { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
  { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
]);
const ffTarXz = makeTarXz([
  { name: "ffmpeg-9.1/bin/ffmpeg", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho ff91\n" },
  { name: "ffmpeg-9.1/bin/ffprobe", typeflag: "0", mode: 0o755, content: "SHOULD_NOT_EXTRACT" },
  { name: "ffmpeg-9.1/bin/ffplay", typeflag: "0", mode: 0o755, content: "SHOULD_NOT_EXTRACT_2" },
  { name: "ffmpeg-9.1/LICENSE.txt", typeflag: "0", mode: 0o644, content: "GPL-3.0-or-later\n" },
]);

// 多包（deb-pick，curl 那种「设备上直接下 Debian 官方 .deb」）：两个包里各取几个文件。
const debCurl = makeDeb([
  { name: "./usr/bin/curl", typeflag: "0", mode: 0o755, content: "#!/bin/sh\necho curl-bundle\n" },
  { name: "./usr/share/doc/curl/copyright", typeflag: "0", mode: 0o644, content: "curl copyright\n" },
  { name: "./usr/share/man/man1/curl.1.gz", typeflag: "0", mode: 0o644, content: "MAN" },
]);
const debLibcurl = makeDeb([
  { name: "./usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", typeflag: "0", mode: 0o755, content: "libcurl-real" },
  { name: "./usr/lib/aarch64-linux-gnu/libcurl.so.4", typeflag: "2", linkname: "libcurl.so.4.7.0" },
  { name: "./usr/share/doc/libcurl4/copyright", typeflag: "0", mode: 0o644, content: "libcurl copyright\n" },
]);

const badMirrorPkg = Buffer.from("corrupted-bytes-from-evil-mirror");

// 起本机 HTTP 服务器
const server = createServer((req, res) => {
  if (req.url === "/fail") {
    res.writeHead(502);
    res.end("bad gateway");
    return;
  }
  if (req.url === "/zip-v1.zip") {
    res.writeHead(200, { "content-length": String(zipPkg.length) });
    res.end(zipPkg);
    return;
  }
  if (req.url === "/zip-v2.zip") {
    res.writeHead(200, { "content-length": String(zipPkgV2.length) });
    res.end(zipPkgV2);
    return;
  }
  if (req.url === "/py.tar.gz") {
    res.writeHead(200, { "content-length": String(pyTarGz.length) });
    res.end(pyTarGz);
    return;
  }
  if (req.url === "/ff.tar.xz") {
    res.writeHead(200, { "content-length": String(ffTarXz.length) });
    res.end(ffTarXz);
    return;
  }
  if (req.url === "/rust.tar.xz") {
    res.writeHead(200, { "content-length": String(rustTarXz.length) });
    res.end(rustTarXz);
    return;
  }
  if (req.url === "/rust-clash.tar.xz") {
    res.writeHead(200, { "content-length": String(rustClashTarXz.length) });
    res.end(rustClashTarXz);
    return;
  }
  if (req.url === "/deb-curl.deb") {
    res.writeHead(200, { "content-length": String(debCurl.length) });
    res.end(debCurl);
    return;
  }
  if (req.url === "/deb-libcurl.deb") {
    res.writeHead(200, { "content-length": String(debLibcurl.length) });
    res.end(debLibcurl);
    return;
  }
  if (req.url === "/bad-mirror.zip") {
    res.writeHead(200, { "content-length": String(badMirrorPkg.length) });
    res.end(badMirrorPkg);
    return;
  }
  if (req.url === "/stall") {
    res.writeHead(200);
    res.write(Buffer.from("partial"));
    setTimeout(() => {
      try {
        res.end();
      } catch {}
    }, 2000);
    return;
  }
  if (req.url === "/drip") {
    res.writeHead(200);
    const timer = setInterval(() => {
      try {
        res.write(Buffer.from("x"));
      } catch {
        clearInterval(timer);
      }
    }, 30);
    req.on("close", () => clearInterval(timer));
    return;
  }
  if (req.url === "/slow-zip-v1.zip") {
    res.writeHead(200, { "content-length": String(zipPkg.length) });
    setTimeout(() => {
      try {
        res.end(zipPkg);
      } catch {}
    }, 180);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

try {
  // 1. 清单与归一化
  await test("清单：包含 libtv / python / ffmpeg / curl 四个工具，字段完整", () => {
    const names = CATALOG.map((e) => e.name);
    assert.deepEqual(names, ["libtv", "python", "ffmpeg", "curl", "rust"]);
    for (const name of names) {
      const e = catalogEntry(name);
      assert.ok(e.displayName && e.version && e.sha256 && e.bytes > 0);
      if (e.packages) {
        assert.equal(e.archive, "deb-pick");
        assert.ok(e.packages.length > 0);
        for (const pkg of e.packages) {
          assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 2, `${pkg.file} 的来源太少`);
          assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 缺字节数或校验值`);
          assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
        }
      } else {
        assert.ok(Array.isArray(e.urls) && e.urls.length >= 1);
        assert.ok(Array.isArray(e.mirrors));
        assert.equal(e.urls[0], e.url);
      }
    }
    assert.equal(catalogEntry("libtv").modes, null);
    assert.equal(catalogEntry("libtv").depsSubdir, undefined);
    assert.equal(catalogEntry("libtv").userBase, undefined);
    assert.deepEqual(catalogEntry("python").modes, ["necessary", "heavy"]);
    assert.equal(catalogEntry("python").defaultMode, "necessary");
    assert.equal(catalogEntry("python").userBase, true);
    assert.equal(catalogEntry("ffmpeg").displayVersion, "9.1");
    assert.equal(catalogEntry("ffmpeg").userBase, undefined);
    assert.equal(catalogEntry("curl").modes, null);
    assert.equal(catalogEntry("curl").archive, "deb-pick");
  });

  await test("注册表归一化：1.6.6 老用户 libtv 缺字段默认开着、无档位、随行技能 cli-libtv，且不重写注册表", () => {
    const legacyDir = join(root, "legacy-app");
    const legacyReg = {
      libtv: {
        name: "libtv",
        version: "1.2.0",
        kind: "glibc",
        installedAt: "2026-12-13T00:00:00.000Z",
        executable: "bin/libtv",
        sha256: catalogEntry("libtv").sha256,
      },
    };
    writeRegistry(legacyDir, legacyReg);
    const rawBefore = readFileSync(registryFile(legacyDir), "utf8");
    const binPath = join(toolDir(legacyDir, "libtv"), "bin", "libtv");
    mkdirSync(join(toolDir(legacyDir, "libtv"), "bin"), { recursive: true });
    writeFileSync(binPath, "bin");

    const list = installedTools(legacyDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].enabled, true);
    assert.equal(list[0].mode, null);
    assert.equal(list[0].skill, "cli-libtv");
    assert.equal(list[0].broken, false);
    // 不重写注册表
    assert.equal(readFileSync(registryFile(legacyDir), "utf8"), rawBefore);
  });

  await test("注册表归一化：enabled 仅严格 false 才关；mode 非法或缺失回落 defaultMode", () => {
    const py = catalogEntry("python");
    assert.equal(normalizeRecord(py, {}).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: undefined }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: null }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: 0 }).enabled, true);
    assert.equal(normalizeRecord(py, { enabled: false }).enabled, false);
    assert.equal(normalizeRecord(py, {}).mode, "necessary");
    assert.equal(normalizeRecord(py, { mode: "invalid" }).mode, "necessary");
    assert.equal(normalizeRecord(py, { mode: "heavy" }).mode, "heavy");
    assert.equal(normalizeRecord(catalogEntry("libtv"), { mode: "heavy" }).mode, null);
  });

  await test(".disabled 停用标记读写（0 字节文件）", () => {
    assert.equal(isDisabled(appDir, "python"), false);
    setDisabled(appDir, "python", true);
    assert.equal(isDisabled(appDir, "python"), true);
    assert.equal(statSync(disabledFile(appDir, "python")).size, 0);
    setDisabled(appDir, "python", false);
    assert.equal(isDisabled(appDir, "python"), false);
    assert.equal(existsSync(disabledFile(appDir, "python")), false);
  });

  // 2. 多源下载
  await test("下载：主源失败自动换镜像并校验通过，返回实际使用的地址", async () => {
    const dest = join(root, "dl-ok.zip");
    const res = await downloadWithMirrors({
      urls: [`${base}/fail`, `${base}/zip-v1.zip`],
      dest,
      expectedBytes: zipPkg.length,
      expectedSha256: sha(zipPkg),
    });
    assert.equal(res.url, `${base}/zip-v1.zip`);
    assert.equal(res.bytes, zipPkg.length);
    assert.ok(existsSync(dest));
    rmSync(dest, { force: true });
  });

  await test("下载：镜像字节/校验不对被拒并立刻删包", async () => {
    const dest = join(root, "dl-bad.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/bad-mirror.zip`],
          dest,
          expectedBytes: zipPkg.length,
          expectedSha256: sha(zipPkg),
        }),
      /大小不对|校验值/,
    );
    assert.equal(existsSync(dest), false, "校验失败的包必须立刻删掉");
  });

  await test("下载：卡死超时中止并删包", async () => {
    const dest = join(root, "dl-stall.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/stall`],
          dest,
          expectedBytes: zipPkg.length,
          expectedSha256: sha(zipPkg),
          idleTimeoutMs: 150,
          totalTimeoutMs: 2000,
        }),
      /卡住|超时/,
    );
    assert.equal(existsSync(dest), false);
  });

  await test("下载：总超时中止并删包", async () => {
    const dest = join(root, "dl-drip.zip");
    await assert.rejects(
      () =>
        downloadWithMirrors({
          urls: [`${base}/drip`],
          dest,
          expectedBytes: 1024 * 1024,
          expectedSha256: "0".repeat(64),
          idleTimeoutMs: 1000,
          totalTimeoutMs: 180,
        }),
      /下载超时/,
    );
    assert.equal(existsSync(dest), false);
  });

  // 3. 流式 tar 解包与安全检查
  await test("解包：tar-gz-tree 整棵树解包、保留相对软链和可执行位", async () => {
    const arc = join(root, "py.tar.gz");
    const out = join(root, "out-py");
    writeFileSync(arc, pyTarGz);
    await extractTarGzTree(arc, out, { stripPrefix: "python/" });
    assert.equal(readFileSync(join(out, "bin", "python3.13"), "utf8"), "#!/bin/sh\necho py313\n");
    assert.equal(statSync(join(out, "bin", "python3.13")).mode & 0o111, 0o111);
    assert.equal(lstatSync(join(out, "bin", "python3")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(out, "bin", "python3")), "python3.13");
    assert.equal(readFileSync(join(out, "lib", "hello.py"), "utf8"), "print('hi')\n");
  });

  await test("解包：tar-xz-pick 只把指定的两个文件落盘，其余流过丢弃", async () => {
    const arc = join(root, "ff.tar.xz");
    const out = join(root, "out-ff");
    writeFileSync(arc, ffTarXz);
    await extractTarXzPick(arc, out, [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ]);
    assert.equal(readFileSync(join(out, "bin", "ffmpeg"), "utf8"), "#!/bin/sh\necho ff91\n");
    assert.equal(readFileSync(join(out, "LICENSE.txt"), "utf8"), "GPL-3.0-or-later\n");
    assert.equal(existsSync(join(out, "bin", "ffprobe")), false, "ffprobe 不应落盘");
    assert.equal(existsSync(join(out, "bin", "ffplay")), false, "ffplay 不应落盘");
  });

  await test("解包：tar-xz-pick 的 subtree 规则取整棵子树（Rust 的三个组件），其余流过丢弃；子树里有软链就拒绝", async () => {
    // 夹具里的路径都不到 100 个字符（这个测试的 makeTar 不写 GNU 长名）；真正的官方包（长名、6 万多个条目）用引擎的
    // 解包器在开发机上单独跑过：三个组件 5 秒取完，装好 506 MB，布局是 bin/rustc、bin/cargo、lib/rustlib/<目标>/lib。
    const rust = catalogEntry("rust");
    const arc = join(root, "rust.tar.xz");
    const out = join(root, "out-rust");
    writeFileSync(arc, makeTarXz([
      { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
      { name: "rust-1.100.1/rustc/lib/librustc_driver.so", typeflag: "0", mode: 0o644, content: "driver" },
      { name: "rust-1.100.1/rustc/lib/rustlib/t/bin/rust-lld", typeflag: "0", mode: 0o755, content: "lld" },
      { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/lib/rustlib/t/lib/std.rlib", typeflag: "0", mode: 0o644, content: "std" },
      { name: "rust-1.100.1/rust-std-aarch64-unknown-linux-gnu/share/doc/x", typeflag: "0", mode: 0o644, content: "NOT_WANTED" },
      { name: "rust-1.100.1/cargo/bin/cargo", typeflag: "0", mode: 0o755, content: "cargo" },
      { name: "rust-1.100.1/rust-docs/html/index.html", typeflag: "0", mode: 0o644, content: "NOT_WANTED_2" },
    ]));
    await extractTarXzPick(arc, out, rust.pick);
    assert.equal(readFileSync(join(out, "bin", "rustc"), "utf8"), "rustc");
    assert.equal(readFileSync(join(out, "lib", "librustc_driver.so"), "utf8"), "driver");
    assert.equal(readFileSync(join(out, "lib", "rustlib", "t", "bin", "rust-lld"), "utf8"), "lld");
    assert.equal(readFileSync(join(out, "lib", "rustlib", "t", "lib", "std.rlib"), "utf8"), "std");
    assert.equal(readFileSync(join(out, "bin", "cargo"), "utf8"), "cargo");
    assert.equal(statSync(join(out, "bin", "rustc")).mode & 0o111, 0o111, "可执行的照旧可执行");
    assert.equal(statSync(join(out, "lib", "librustc_driver.so")).mode & 0o111, 0, "普通文件不该带可执行位");
    assert.equal(existsSync(join(out, "share")), false, "rust-std 的 share/ 不该落盘");
    assert.equal(existsSync(join(out, "html")), false, "rust-docs 不该落盘");
    // 子树里有软链：一律拒绝（官方 Rust 包里没有，不给以后留口子）。
    const bad = join(root, "rust-link.tar.xz");
    writeFileSync(bad, makeTarXz([
      { name: "rust-1.100.1/rustc/bin/rustc", typeflag: "0", mode: 0o755, content: "rustc" },
      { name: "rust-1.100.1/rustc/lib/link", typeflag: "2", linkname: "librustc_driver.so" },
    ]));
    await assert.rejects(extractTarXzPick(bad, join(root, "out-rust-link"), rust.pick), /软链/);
    // 清单里的子树一个都没有：报「缺少」。
    const empty = join(root, "rust-empty.tar.xz");
    writeFileSync(empty, makeTarXz([{ name: "rust-1.100.1/rust-docs/html/index.html", typeflag: "0", mode: 0o644, content: "x" }]));
    await assert.rejects(extractTarXzPick(empty, join(root, "out-rust-empty"), rust.pick), /缺少必需的文件/);
  });

  await test("解包安全：绝对路径 / .. / 逃逸软链 / 设备节点一律拒绝", async () => {
    const cases = [
      { label: "绝对路径", entries: [{ name: "/etc/passwd", typeflag: "0", content: "x" }], re: /绝对路径/ },
      { label: ".. 越权", entries: [{ name: "a/../../evil", typeflag: "0", content: "x" }], re: /越权路径/ },
      { label: "逃逸软链", entries: [{ name: "bin/link", typeflag: "2", linkname: "../../outside" }], re: /逃出了目标目录/ },
      { label: "绝对软链", entries: [{ name: "bin/link", typeflag: "2", linkname: "/etc/hosts" }], re: /绝对路径/ },
      { label: "设备节点", entries: [{ name: "dev/null", typeflag: "3" }], re: /设备节点/ },
    ];
    for (const c of cases) {
      const arc = join(root, `evil-${c.label}.tar.gz`);
      const out = join(root, `out-evil-${c.label}`);
      writeFileSync(arc, gzipSync(makeTar(c.entries)));
      await assert.rejects(() => extractTarGzTree(arc, out), c.re, `${c.label} 应当被拒绝`);
    }
  });

  await test("解包：deb-pick 从 .deb 里只取 pick 指定的文件（保留可执行位）、别的不落盘；缺文件、软链顶替、不是 .deb 都拒绝", async () => {
    const deb = join(root, "unit.deb");
    const out = join(root, "out-deb");
    writeFileSync(deb, debCurl);
    await extractDebPick(deb, out, [
      { exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 },
      { exact: "usr/share/doc/curl/copyright", dest: "LICENSES/curl_copyright", mode: 0o644 },
    ]);
    assert.equal(readFileSync(join(out, "bin", "curl"), "utf8"), "#!/bin/sh\necho curl-bundle\n");
    assert.equal(statSync(join(out, "bin", "curl")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(out, "LICENSES", "curl_copyright"), "utf8"), "curl copyright\n");
    assert.equal(existsSync(join(out, "usr")), false, "没选的文件/目录不该落盘");
    // 少一个要取的：拒绝
    await assert.rejects(
      () => extractDebPick(deb, join(root, "out-deb-missing"), [{ exact: "usr/bin/nope", dest: "bin/nope" }]),
      /缺少必需的文件/,
    );
    // 软链顶替：只校验、不创建，最后按「缺少必需的文件」拒
    const symDeb = makeDeb([{ name: "./usr/bin/curl", typeflag: "2", linkname: "curl.real" }]);
    writeFileSync(join(root, "sym.deb"), symDeb);
    await assert.rejects(
      () => extractDebPick(join(root, "sym.deb"), join(root, "out-deb-sym"), [{ exact: "usr/bin/curl", dest: "bin/curl" }]),
      /缺少必需的文件/,
    );
    // 不是 .deb
    writeFileSync(join(root, "not.deb"), "not an archive");
    await assert.rejects(
      () => extractDebPick(join(root, "not.deb"), join(root, "out-deb-bad"), [{ exact: "usr/bin/curl", dest: "bin/curl" }]),
      /不是 \.deb/,
    );
  });

  // 4. 安装器全流程（注入测试条目到 CATALOG）
  const tZip = {
    name: "tzip",
    displayName: "测试Zip",
    kind: "glibc",
    version: "1.0.0",
    urls: [`${base}/fail`, `${base}/zip-v1.zip`],
    url: `${base}/zip-v1.zip`,
    sha256: sha(zipPkg),
    bytes: zipPkg.length,
    downloadBytes: zipPkg.length,
    installedBytes: 1024,
    archive: "zip-single",
    entry: "tool-1.0/tool",
    executable: "bin/tzip",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tzip",
  };
  const tPy = {
    name: "tpy",
    displayName: "测试Py",
    kind: "glibc",
    version: "3.13.18",
    urls: [`${base}/py.tar.gz`],
    url: `${base}/py.tar.gz`,
    sha256: sha(pyTarGz),
    bytes: pyTarGz.length,
    downloadBytes: pyTarGz.length,
    installedBytes: 1024,
    archive: "tar-gz-tree",
    entry: "python/",
    stripPrefix: "python/",
    executable: "bin/python3.13",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tpy",
  };
  const tFf = {
    name: "tff",
    displayName: "测试Ff",
    kind: "glibc",
    version: "9.1",
    urls: [`${base}/ff.tar.xz`],
    url: `${base}/ff.tar.xz`,
    sha256: sha(ffTarXz),
    bytes: ffTarXz.length,
    downloadBytes: ffTarXz.length,
    installedBytes: 1024,
    archive: "tar-xz-pick",
    entry: "bin/ffmpeg",
    pick: [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ],
    executable: "bin/ffmpeg",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    skill: "cli-tff",
  };
  const rustEntry = (name, archive, url) => ({
    name,
    displayName: "测试Rust",
    kind: "glibc",
    version: "1.100.1",
    urls: [url],
    url,
    sha256: sha(archive),
    bytes: archive.length,
    downloadBytes: archive.length,
    installedBytes: 1024,
    archive: "tar-xz-pick",
    pick: [
      { subtree: "rustc", dest: "" },
      { subtree: "rust-std-aarch64-unknown-linux-gnu/lib", dest: "lib" },
      { subtree: "cargo", dest: "" },
    ],
    executable: "bin/cargo-shim",
    programs: { rustc: "bin/rustc-shim", cargo: "bin/cargo-shim" },
    support: "rust-support",
    modes: null,
    defaultMode: null,
    skill: "cli-trust",
  });
  const tRust = rustEntry("trust", rustTarXz, `${base}/rust.tar.xz`);
  const tRustClash = rustEntry("tclash", rustClashTarXz, `${base}/rust-clash.tar.xz`);
  const tCurl = {
    name: "tcurl",
    displayName: "测试Curl",
    kind: "glibc",
    version: "7.74.0",
    archive: "deb-pick",
    packages: [
      {
        file: "pool/updates/main/c/curl/curl_7.74.0-1.3+deb11u16_arm64.deb",
        urls: [`${base}/deb-curl.deb`],
        bytes: debCurl.length,
        sha256: sha(debCurl),
        pick: [
          { exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 },
          { exact: "usr/share/doc/curl/copyright", dest: "LICENSES/curl_copyright", mode: 0o644 },
        ],
      },
      {
        file: "pool/main/l/libcurl/libcurl.deb",
        urls: [`${base}/fail`, `${base}/deb-libcurl.deb`],
        bytes: debLibcurl.length,
        sha256: sha(debLibcurl),
        pick: [
          { exact: "usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", dest: "lib/libcurl.so.4", mode: 0o755 },
          { exact: "usr/share/doc/libcurl4/copyright", dest: "LICENSES/libcurl4_copyright", mode: 0o644 },
        ],
      },
    ],
    sha256: "b".repeat(64),
    bytes: debCurl.length + debLibcurl.length,
    downloadBytes: debCurl.length + debLibcurl.length,
    installedBytes: 1024,
    executable: "bin/curl",
    modes: null,
    defaultMode: null,
    skill: "cli-tcurl",
  };
  CATALOG.push(tZip, tPy, tFf, tRust, tRustClash, tCurl);

  await test("安装：空间预检不足时用中文拒绝", async () => {
    await assert.rejects(
      () =>
        installTool("tzip", {
          appDir,
          cacheDir,
          statfsImpl: () => ({ bavail: 10, bsize: 4096 }), // 40 KB
        }),
      /存储空间不够/,
    );
  });

  await test("安装：带附件的工具——附件叠进工具目录（入口就在附件里），包装程序可执行、链接环境在；和官方包撞名就拒绝", async () => {
    const res = await installTool("trust", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = join(appDir, "files", "cli", "trust");
    for (const name of ["bin/cargo-shim", "bin/rustc-shim", "bin/lld-wrapper", "sysroot/lib/Scrt1.o", "sysroot/lib/libc.so"]) {
      assert.ok(existsSync(join(dir, name)), `缺 ${name}`);
    }
    for (const name of ["bin/cargo-shim", "bin/rustc-shim", "bin/lld-wrapper", "bin/rustc", "bin/cargo"]) {
      assert.equal(statSync(join(dir, name)).mode & 0o111, 0o111, `${name} 该可执行`);
    }
    assert.equal(readFileSync(join(dir, "lib", "rustlib", "t", "lib", "std.rlib"), "utf8"), "std");
    // 撞名：官方包里也放了 bin/cargo-shim → 拒绝，工具目录不留半截。
    await assert.rejects(() => installTool("tclash", { appDir, cacheDir }), /撞名/);
    assert.equal(existsSync(join(appDir, "files", "cli", "tclash")), false, "失败的安装不该留下工具目录");
    assert.deepEqual(
      readdirSync(join(appDir, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
      [],
      "失败的安装不该留下 staging",
    );
  });

  await test("安装：三种格式各自成功，装完不留下载包和 staging，且幂等", async () => {
    for (const name of ["tzip", "tpy", "tff"]) {
      const res = await installTool(name, { appDir, cacheDir });
      assert.equal(res.ok, true);
      const again = await installTool(name, { appDir, cacheDir });
      assert.equal(again.already, true);
    }
    const leftovers = readdirSync(join(appDir, "files", "cli")).filter(
      (n) => n.startsWith(".staging-") || n.startsWith(".old-"),
    );
    assert.deepEqual(leftovers, [], "装完不应留下 staging 或 old");
    const cached = existsSync(join(cacheDir, "cli")) ? readdirSync(join(cacheDir, "cli")) : [];
    assert.deepEqual(cached, [], "装完不应留下下载包");
  });

  await test("安装：deb-pick 多包（curl 那种）——逐包多源下载校验、只取 pick 的文件、装完不留下载包；有一个包校验不对就整体失败、不留半截", async () => {
    const res = await installTool("tcurl", { appDir, cacheDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    const dir = join(toolDir(appDir, "tcurl"));
    assert.equal(readFileSync(join(dir, "bin", "curl"), "utf8"), "#!/bin/sh\necho curl-bundle\n");
    assert.equal(statSync(join(dir, "bin", "curl")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(dir, "lib", "libcurl.so.4"), "utf8"), "libcurl-real");
    assert.equal(statSync(join(dir, "lib", "libcurl.so.4")).mode & 0o111, 0o111);
    assert.equal(readFileSync(join(dir, "LICENSES", "libcurl4_copyright"), "utf8"), "libcurl copyright\n");
    assert.equal(existsSync(join(dir, "usr")), false, "没选的文件/目录不该落盘");
    assert.equal(readRegistry(appDir).tcurl.version, "7.74.0");
    const again = await installTool("tcurl", { appDir, cacheDir });
    assert.equal(again.already, true);
    assert.deepEqual(readdirSync(join(cacheDir, "cli")), [], "装完不该留下载包");
    // 第二个包的 sha256 写错（只留一个来源，别让它换到能下成功的那个）：整个安装失败，不留工具目录、不留 staging、不留下载包
    const goodSha = tCurl.packages[1].sha256;
    const goodUrls = tCurl.packages[1].urls;
    tCurl.packages[1].sha256 = "0".repeat(64);
    tCurl.packages[1].urls = [`${base}/deb-libcurl.deb`];
    const badApp = join(root, "app-bad-deb");
    const badCache = join(root, "cache-bad-deb");
    try {
      await assert.rejects(() => installTool("tcurl", { appDir: badApp, cacheDir: badCache }), /校验值/);
      assert.equal(existsSync(join(badApp, "files", "cli", "tcurl")), false);
      assert.deepEqual(
        readdirSync(join(badApp, "files", "cli")).filter((n) => n.startsWith(".staging-") || n.startsWith(".old-")),
        [],
      );
      assert.deepEqual(readdirSync(join(badCache, "cli")), [], "失败也不该留下载包");
    } finally {
      tCurl.packages[1].sha256 = goodSha;
      tCurl.packages[1].urls = goodUrls;
    }
  });

  await test("安装：升级保留家目录和用户的 enabled / mode；清单变旧不降级；升级失败回滚旧版本完好", async () => {
    // 模拟用户关闭了开关、切换了档位、并在家目录写入凭据
    const reg = readRegistry(appDir);
    reg.tzip.enabled = false;
    reg.tzip.mode = "heavy";
    writeRegistry(appDir, reg);
    writeFileSync(join(homeDir(appDir, "tzip"), "token.txt"), "secret-token");

    // 1. 升级到 2.0.0（先测失败回滚：给错误 sha256）
    tZip.version = "2.0.0";
    tZip.urls = [`${base}/zip-v2.zip`];
    tZip.bytes = zipPkgV2.length;
    tZip.sha256 = "0".repeat(64);
    await assert.rejects(() => installTool("tzip", { appDir, cacheDir }), /校验值/);
    // 旧版本 1.0.0 完好
    assert.equal(readRegistry(appDir).tzip.version, "1.0.0");
    assert.equal(readFileSync(join(toolDir(appDir, "tzip"), "bin", "tzip"), "utf8"), zipBin.toString());

    // 2. 正常升级到 2.0.0
    tZip.sha256 = sha(zipPkgV2);
    tZip.entry = "tool-2.0/tool";
    const up = await installTool("tzip", { appDir, cacheDir });
    assert.equal(up.updated, true);
    assert.equal(up.from, "1.0.0");
    assert.equal(up.to, "2.0.0");
    assert.equal(readFileSync(join(homeDir(appDir, "tzip"), "token.txt"), "utf8"), "secret-token");
    assert.equal(readRegistry(appDir).tzip.enabled, false, "升级应保留用户的 enabled");
    assert.equal(readRegistry(appDir).tzip.mode, "heavy", "升级应保留用户的 mode");

    // 3. 清单版本变旧不降级
    tZip.version = "1.0.0";
    const older = await installTool("tzip", { appDir, cacheDir });
    assert.equal(older.catalogOlder, true);
    assert.equal(readRegistry(appDir).tzip.version, "2.0.0");
  });

  await test("中断自愈：cleanStale 清掉 .staging-* / .old-* / 残留下载包，但不碰非我们放的文件", () => {
    const cliRoot = join(appDir, "files", "cli");
    const cliCache = join(cacheDir, "cli");
    mkdirSync(join(cliRoot, ".staging-tzip-123"), { recursive: true });
    mkdirSync(join(cliRoot, ".old-tzip"), { recursive: true });
    mkdirSync(cliCache, { recursive: true });
    writeFileSync(join(cliCache, "tzip-1.0.0.zip.part"), "half");
    writeFileSync(join(cliCache, "curl-7.74.0-3.deb.part"), "half");
    writeFileSync(join(cliCache, "user-note.txt"), "keep-me");
    mkdirSync(join(appDir, "cache", "tmp", "zc-deb-stale"), { recursive: true });
    writeFileSync(join(appDir, "cache", "tmp", "zc-deb-stale", "data.tar"), "x");

    cleanStale(appDir, cacheDir);
    assert.equal(existsSync(join(appDir, "cache", "tmp", "zc-deb-stale")), false, "残留的 zc-deb-* 临时目录该清掉");
    assert.equal(existsSync(join(appDir, "cache", "tmp")), true, "cache/tmp 目录本身不该删");
    assert.equal(existsSync(join(cliRoot, ".staging-tzip-123")), false);
    assert.equal(existsSync(join(cliRoot, ".old-tzip")), false);
    assert.equal(existsSync(join(cliCache, "tzip-1.0.0.zip.part")), false);
    assert.equal(existsSync(join(cliCache, "curl-7.74.0-3.deb.part")), false);
    assert.equal(existsSync(join(cliCache, "user-note.txt")), true, "不是我们放的文件不该被删");
  });

  await test("install-job：单例异步安装，并发第二个立刻收到人话拒绝", async () => {
    const tSlow = {
      ...tZip,
      name: "tslow",
      version: "1.0.0",
      urls: [`${base}/slow-zip-v1.zip`],
      url: `${base}/slow-zip-v1.zip`,
      sha256: sha(zipPkg),
      bytes: zipPkg.length,
      entry: "tool-1.0/tool",
      executable: "bin/tslow",
    };
    CATALOG.push(tSlow);

    clearFinishedJob();
    assert.equal(getInstallJob(), null);
    const first = startInstallJob("tslow", { appDir, cacheDir });
    assert.equal(first.ok, true);
    const second = startInstallJob("tpy", { appDir, cacheDir });
    assert.equal(second.ok, false);
    // 提示里用展示名（和设置页里看到的一样），不是清单里的内部名。
    assert.equal(second.error, `正在装「${tSlow.displayName}」，等它装完再试。同一时刻只能装一个。`);

    const doneJob = await waitForInstallJob();
    assert.equal(doneJob.phase, "done");
    assert.equal(doneJob.error, null);
    removeTool("tslow", { appDir });
  });

  await test("卸载：只删自己的程序目录、家目录、.disabled 和注册表条目，其它工具不受影响", () => {
    setDisabled(appDir, "tzip", true);
    removeTool("tzip", { appDir });
    assert.equal(existsSync(toolDir(appDir, "tzip")), false);
    assert.equal(existsSync(homeDir(appDir, "tzip")), false);
    assert.equal(isDisabled(appDir, "tzip"), false);
    assert.equal(readRegistry(appDir).tzip, undefined);
    // 其它工具完好
    assert.ok(readRegistry(appDir).tpy);
    assert.ok(existsSync(toolDir(appDir, "tpy")));
    assert.ok(readRegistry(appDir).tff);
  });

  await test("解包：路径经过压缩包自己建的软链就拒绝（「a -> .」加「a/b -> ..」按字面都在根目录里，实际已经出去）", async () => {
    const dest = join(root, "chain-dest");
    const evil = join(root, "chain.tar.gz");
    writeFileSync(evil, gzipSync(makeTar([
      { name: "a", typeflag: "2", linkname: "." },
      { name: "a/b", typeflag: "2", linkname: ".." },
      { name: "a/b/escaped.txt", typeflag: "0", mode: 0o644, content: "should never be written" },
    ])));
    await assert.rejects(() => extractTarGzTree(evil, dest), /经过了它自己建的软链/);
    assert.equal(existsSync(join(root, "escaped.txt")), false, "不该在目标目录外面写出文件");
    assert.equal(existsSync(join(dest, "a", "b", "escaped.txt")), false);
    // 对照：软链建在真目录里、目标在根目录之内，照常解。
    const fine = join(root, "chain-ok");
    const good = join(root, "chain-ok.tar.gz");
    writeFileSync(good, gzipSync(makeTar([
      { name: "real/", typeflag: "5", mode: 0o755 },
      { name: "real/link", typeflag: "2", linkname: "../real" },
      { name: "real/file.txt", typeflag: "0", mode: 0o644, content: "ok" },
    ])));
    await extractTarGzTree(good, fine);
    assert.equal(readFileSync(join(fine, "real", "file.txt"), "utf8"), "ok");
    assert.equal(readlinkSync(join(fine, "real", "link")), "../real");
  });

  await test("中断自愈：换版本换到一半留下 .old- 时，注册表还是旧版本就把原来的版本放回去；已经是新版本就只删 .old-", () => {
    const name = "tpy";
    const dir = toolDir(appDir, name);
    const oldDir = join(appDir, "files", "cli", `.old-${name}`);
    const saved = readRegistry(appDir)[name];
    const entry = catalogEntry(name);
    const executable = saved.executable;
    try {
      // ① 新的目录已经放到位、旧的改名叫 .old-，但注册表还没写进程就被杀了：换回旧的。
      rmSync(oldDir, { recursive: true, force: true });
      renameSync(dir, oldDir);
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, executable), "new-unverified");
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: { ...saved, version: "0.9.0", sha256: "0".repeat(64) } });
      cleanStale(appDir, cacheDir, () => {});
      assert.equal(existsSync(oldDir), false);
      assert.equal(existsSync(join(dir, executable)), true, "原来的版本该换回来");
      assert.equal(readFileSync(join(dir, executable), "utf8").includes("new-unverified"), false);

      // ② 注册表已经是新版本（新的目录到位、注册表也写进去了）：只删 .old-，新的留着。
      rmSync(oldDir, { recursive: true, force: true });
      renameSync(dir, oldDir);
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, executable), "new-verified");
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: { ...saved, sha256: entry.sha256 } });
      cleanStale(appDir, cacheDir, () => {});
      assert.equal(existsSync(oldDir), false);
      assert.equal(readFileSync(join(dir, executable), "utf8"), "new-verified");
    } finally {
      writeRegistry(appDir, { ...readRegistry(appDir), [name]: saved });
    }
  });
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} / ${passed} 项`);
  process.exit(1);
}
console.log(`\n全部通过：${passed} 项`);
