#!/usr/bin/env node
// 验证 GDB 18.1 构建/打包产物（开发机可验部分；设备上的运行另验）。
//
//   node tools/test-gdb-package.mjs
//
// 钉住：版本/来源/补丁/静态依赖/无 Python/Guile/调试信息被去掉；GDB 不是放进 files/bin 的
// 命令行工具；数据包无链接、含 syscalls 与 libthread_db；许可文件在；沙箱库的 ELF/导出与
// 源码指纹对得上；jni-manifest 全绿；guard.c 的 ptrace 底线没有被碰。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const jni = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a");
const assets = join(root, "android", "app", "src", "main", "assets", "gdb");
const nativeSrc = join(root, "tools", "native");
const manifestPath = join(assets, "gdb-manifest.json");
let passed = 0;
const test = (name, body) => {
  body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("build-gdb.py --check 通过", () => {
  const run = spawnSync("python3", ["-I", join(root, "tools", "build-gdb.py"), "--check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ok：GDB 18\.1/);
});

test("manifest：18.1、固定来源 sha256、关闭 Python/Guile/debuginfod、保留 MI", () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.gdbVersion, "18.1");
  assert.equal(manifest.sourceSha256.gdb, "cd9fc3fe2b47743840e42c1592d3d87f8302eb18639c0b8b4ba0898002e2348f");
  assert.deepEqual(manifest.autoLoad, { safePath: "/nonexistent", dir: "/nonexistent" });
  assert.equal(manifest.features.python, false);
  assert.equal(manifest.features.guile, false);
  assert.equal(manifest.features.debuginfod, false);
  assert.equal(manifest.features.mi, true);
  assert.equal(manifest.features.static_libcxx, true);
  assert.deepEqual(manifest.patches, {
    "0001-gdbsupport-eintr-open.patch": sha(join(root, "tools", "gdb", "patches", "0001-gdbsupport-eintr-open.patch")),
    "0002-android-thread-db-diagnostics.patch": sha(join(root, "tools", "gdb", "patches", "0002-android-thread-db-diagnostics.patch")),
  });
  assert.match(manifest.artifacts["jniLibs/arm64-v8a/libzcgdb.so"].sha256, /^[0-9a-f]{64}$/);
});

test("libzcgdb.so：只有系统库依赖、16KB、解释器、无 Python/Guile 库", () => {
  const binary = join(jni, "libzcgdb.so");
  assert.ok(existsSync(binary));
  const data = readFileSync(binary);
  assert.equal(data.readUInt16LE(18), 183, "必须 AArch64");
  assert.equal(data.readUInt16LE(16), 3, "必须是 PIE/共享库");
  const text = data.toString("latin1");
  for (const missing of ["libpython", "libguile", "libdebuginfod", "libc++_shared"]) {
    assert.equal(text.includes(missing), false, `二进制里不应再依赖/出现 ${missing}`);
  }
  assert.ok(text.includes("Python scripting is not supported"), "应明确没有 Python 支持");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.deepEqual(manifest.gdbElf.needed, ["libc.so", "libdl.so", "libm.so", "libz.so"]);
  assert.equal(manifest.gdbElf.interp, "/system/bin/linker64");
  assert.ok(manifest.gdbElf.aligns.every((align) => align >= 0x4000));
});

test("GDB 数据包：无链接、syscalls 与 libthread_db 在、版本首行对得上", () => {
  const tarPath = join(assets, "gdb-runtime.tar.xz");
  const version = readFileSync(join(assets, "gdb-version.txt"), "utf8").split("\n")[0].trim();
  assert.equal(version, sha(tarPath));
  assert.equal(version.length, 64);
  const listing = spawnSync("tar", ["-tvJf", tarPath], { encoding: "utf8" });
  assert.equal(listing.status, 0, listing.stdout + listing.stderr);
  assert.ok(listing.stdout.includes("share/gdb/syscalls/aarch64-linux.xml"));
  assert.ok(listing.stdout.includes("lib/libthread_db.so.1"));
  assert.equal(/^[lh]/m.test(listing.stdout), false, "数据包不能有符号链接/硬链接");
  assert.ok(statSync(tarPath).size < 200_000, "精简数据包不应再带 Python/Guile 数据");
});

test("来源与许可齐全，GPL 义务有明确记录", () => {
  const sources = readFileSync(join(assets, "SOURCES.txt"), "utf8");
  assert.ok(sources.includes("GDB 18.1"));
  assert.ok(sources.includes("cd9fc3fe2b47743840e42c1592d3d87f8302eb18639c0b8b4ba0898002e2348f"));
  assert.ok(sources.includes("0001-gdbsupport-eintr-open.patch"));
  assert.ok(sources.includes("不要手改"));
  for (const name of ["GDB-GPL-3.0.txt", "GMP-COPYING.LESSERv3.txt", "MPFR-COPYING.LESSER.txt", "NDK-NOTICE.txt"]) {
    assert.ok(existsSync(join(assets, "LICENSES", name)), `缺少许可文件 ${name}`);
    assert.ok(statSync(join(assets, "LICENSES", name)).size > 100);
  }
  const readme = readFileSync(join(assets, "LICENSES", "README.txt"), "utf8");
  assert.match(readme, /GPL-3\.0/);
  assert.match(readme, /LGPL/);
});

test("安装器：不建 files/bin/gdb 链接，不造 shell 函数，只写 files/run/gdb-home", () => {
  const kt = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "GdbToolchain.kt"), "utf8");
  assert.match(kt, /object GdbToolchain/);
  assert.match(kt, /run\/gdb-home/);
  assert.match(kt, /xz -dc \| tar -xf - -C/);
  assert.match(kt, /libthread_db\.so\.1/);
  const code = kt.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.equal(code.includes("Os.symlink"), false, "GdbToolchain 不应建 files/bin/gdb 或其它链接");
  assert.equal(code.includes("files/bin/gdb"), false, "不能把 GDB 暴露成 files/bin/gdb");
});

test("沙箱库：ELF/导出/源码指纹，且没有改 guard.c 的 ptrace 底线", () => {
  const sandbox = join(jni, "libzcgdbfs.so");
  assert.ok(existsSync(sandbox));
  const data = readFileSync(sandbox);
  assert.equal(data.readUInt16LE(18), 183);
  assert.equal(data.readUInt16LE(16), 3);
  const strings = spawnSync("strings", ["-a", sandbox], { encoding: "utf8" });
  assert.match(strings.stdout, /zc-native-fp: [0-9a-f]{16}/);
  const fp = createHash("sha256")
    .update(readFileSync(join(nativeSrc, "gdb-sandbox.c")))
    .update(readFileSync(join(nativeSrc, "gdb-sandbox-policy.h")))
    .digest("hex").slice(0, 16);
  assert.equal(readFileSync(join(nativeSrc, "zcgdbfs.fp"), "utf8").trim(), fp);
  assert.ok(strings.stdout.includes(`zc-native-fp: ${fp}`), "沙箱二进制和源码指纹对不上");
  const guard = readFileSync(join(nativeSrc, "guard.c"), "utf8");
  assert.match(guard, /DENY_SYSCALL\(__NR_ptrace\) DENY_SYSCALL\(__NR_process_vm_readv\) DENY_SYSCALL\(__NR_process_vm_writev\)/);
  const native = readFileSync(join(root, "tools", "build-native.sh"), "utf8");
  assert.match(native, /zcgdbfs\) SOURCES=\("\$src\/gdb-sandbox\.c" "\$src\/gdb-sandbox-policy\.h"\)/);
  assert.match(native, /libzcgdbfs\.so/);
});

test("jni-manifest.py --check 全绿，清单包含两个新库", () => {
  const run = spawnSync("python3", ["-I", join(root, "tools", "jni-manifest.py"), "--check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const sums = readFileSync(join(root, "android", "prebuilts", "jniLibs", "SHA256SUMS.txt"), "utf8");
  assert.match(sums, new RegExp(`^[0-9a-f]{64}  libzcgdb\\.so$`, "m"));
  assert.match(sums, new RegExp(`^[0-9a-f]{64}  libzcgdbfs\\.so$`, "m"));
});

console.log(`ok：${passed} 组 GDB 打包检查全部通过`);
