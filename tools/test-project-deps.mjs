#!/usr/bin/env node
// 验证「项目级依赖」（1.6.0 / 1.6.1）：JDK / Kotlin / Gradle / py-data（matplotlib 那一组 wheel）/ py-pdf（pypdf）
// 按项目下载、校验、安装。
//
//   node tools/test-project-deps.mjs
//
// 全部在开发机上跑：本机起一个假的下载服务器，现场造几个 zip 包，不需要手机、不需要外网。
// 钉住的是：
//   1. 清单：每个包的版本、大小、sha256 都填了（`__TBD__` 的占位不许上线）；**只用公开外源**
//      （JDK 是 Termux 官方仓库的 .deb，Kotlin 是 JetBrains 官方，Gradle 是官方 + 腾讯镜像，
//      py-data 是 Chaquopy 官方 + 阿里云 / PyPI，py-pdf 是阿里云 / PyPI）；清单里不许再出现 tuyaos-update（咱们自己的服务器）。
//      wheel 清单从「一个数组」改成「按包名分段的对象」：每段一个 DEPS 条目，id 就是包名 / 目录名。
//   2. zip 解压：store / deflate、目录条目、中文文件名、相对符号链接、strip 顶层目录；CRC 不对、「..」、绝对路径、
//      指向别处的符号链接、不支持的压缩方式都拒绝（这些包是从网上下的，不能信任）。
//   3. JDK 的 Termux .deb 转换：ar/xz/tar 解包、白名单、RUNPATH 原地改写、cacerts 换真实文件、
//      libandroid-spawn 换 16KB 对齐版；有本机缓存时跑完整转换（不联网），没有就明确打印「跳过」。
//   4. 安装：下载 → 校验 → 解到旁边再整体改名；第二次直接给目录、不再下载；校验值不对不装、不留半成品；
//      来源按顺序回退，全不行时说清每个来源为什么、下一步能做什么；慢源/卡住的源自动换下一个；
//      只剩一个慢源但它支持 Range 时改成 16 段并发（某一段一直失败就整组不装并说清第几段）；
//      `--url` 可以指定任意镜像（校验值仍要一致）；本地文件一样要过校验；不同的项目各装各的。
//   4b. py-data：多个 wheel 解到同一个 site-packages，同名文件冲突报错，.so 只读，.data/scripts 不落地；
//      `--source` 可以是目录或单个同名 wheel。py-pdf：一个 wheel 装到 deps/py-pdf；下载失败的提示里用包名（不写死 py-data）。
//      老用户升级（登记文件里已经是同一版 py-data）不重装、不下载。
//   5. 命令行和 shell 函数：java 先确保 JDK 装了再交给启动器；kotlinc / gradle 走 java -cp（gradle 不用常驻守护进程，
//      真正干活的那个 java 的内存参数经 org.gradle.jvmargs 交给 Gradle，堆由启动器按预算定）。
//   6. 打包和接线：引擎包里有这两个文件，main.mjs 会调到。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { DEPS, depDir, depsRoot, ensureDep, entryPath, extractZip, isInstalled, listInstalled, readZipEntries, repoBaseFromUrl } from "../engine/project-deps.mjs";
import { validateWheel } from "../engine/deps/python-wheels.mjs";
import { checkTarEntries, convertTermuxDeb, elfMachine, fileSha256Sync, patchRunpath, readLoadAligns, readRunpath } from "../engine/deps/termux-deb.mjs";
import { prepareJavaTools } from "../engine/java-tools.mjs";
import { prepareProjectTools } from "../engine/project-tools.mjs";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
// 老测试按「清单顺序」断言请求序列；测速会多打两次探路请求，所以默认关掉，测速单独有一组。
process.env.ZCODE_DEP_SPEEDTEST = "0";
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zcode-project-deps-")));
let passed = 0;
const test = async (name, body) => {
  try {
    await body();
    passed += 1;
  } catch (error) {
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
};

// ── 测试用的 zip 写入器 ──────────────────────────────────────────────────────
/** entries：[{ name, data, method（0 或 8）, dir, symlink, crc（想造错的时候给）, methodOverride }] */
function makeZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = entry.symlink !== undefined ? Buffer.from(entry.symlink, "utf8") : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ""), "utf8");
    const method = entry.dir ? 0 : (entry.methodOverride ?? entry.method ?? 8);
    const payload = entry.dir ? Buffer.alloc(0) : method === 8 ? deflateRawSync(raw) : raw;
    const crc = entry.crc ?? crc32(raw);
    const name = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.dir ? 0 : raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, payload);
    const mode = entry.dir ? 0o40755 : entry.symlink !== undefined ? 0o120777 : 0o100644;
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE((3 << 8) | 20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x800, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(payload.length, 20);
    head.writeUInt32LE(entry.dir ? 0 : raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE((mode << 16) >>> 0, 38);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += 30 + name.length + payload.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** 造一个 ar 归档（.deb 的外壳）：成员名 ≤ 15 字符，内容原样（不压缩）。 */
function makeArArchive(members) {
  const parts = [Buffer.from("!<arch>\n")];
  for (const { name, data } of members) {
    const header = Buffer.alloc(60, 0x20);
    header.write(name.padEnd(16, " ").slice(0, 16), 0, "latin1");
    header.write(String(1_700_000_000).padEnd(12, " "), 16, "latin1");
    header.write("0".padEnd(6, " "), 28, "latin1");
    header.write("0".padEnd(6, " "), 34, "latin1");
    header.write("100644".padEnd(8, " "), 40, "latin1");
    header.write(String(data.length).padEnd(10, " "), 48, "latin1");
    header.write("`\n", 58, "latin1");
    parts.push(header, data);
    if (data.length % 2 === 1) parts.push(Buffer.from("\n"));
  }
  return Buffer.concat(parts);
}

const GOOD_FILES = [
  { name: "tool-9.9/", dir: true },
  { name: "tool-9.9/release", data: "JAVA_VERSION=\"17.0.21.1\"\n", method: 0 },
  { name: "tool-9.9/lib/", dir: true },
  { name: "tool-9.9/lib/说明.md", data: "# 中文文件名\n", method: 8 },
  { name: "tool-9.9/lib/data.bin", data: Buffer.alloc(70000, 7), method: 8 },
  { name: "tool-9.9/lib/current", symlink: "data.bin" },
];

/** 造一个最小的 ELF64 小端：一个 PT_LOAD 覆盖全文件、一个 PT_DYNAMIC、字符串表里放 RUNPATH。 */
function makeElfWithRunpath(runpath) {
  const phoff = 64;
  const phentsize = 56;
  const phnum = 2;
  const dynamicOffset = 0x200;
  const strtabOffset = 0x300;
  const total = 0x700;
  const data = Buffer.alloc(total);
  data.write("\x7fELF", 0, "latin1");
  data[4] = 2; // ELFCLASS64
  data[5] = 1; // ELFDATA2LSB
  data[6] = 1; // EV_CURRENT
  data.writeUInt16LE(2, 16); // ET_EXEC
  data.writeUInt16LE(183, 18); // AArch64
  data.writeUInt32LE(1, 20);
  data.writeBigUInt64LE(BigInt(phoff), 0x20);
  data.writeUInt16LE(64, 0x34);
  data.writeUInt16LE(phentsize, 0x36);
  data.writeUInt16LE(phnum, 0x38);
  const load = phoff;
  data.writeUInt32LE(1, load); // PT_LOAD
  data.writeBigUInt64LE(0n, load + 8);
  data.writeBigUInt64LE(0x400000n, load + 16);
  data.writeBigUInt64LE(0n, load + 24);
  data.writeBigUInt64LE(BigInt(total), load + 32);
  data.writeBigUInt64LE(BigInt(total), load + 40);
  data.writeBigUInt64LE(0x1000n, load + 48);
  const dynamic = phoff + phentsize;
  data.writeUInt32LE(2, dynamic); // PT_DYNAMIC
  data.writeBigUInt64LE(BigInt(dynamicOffset), dynamic + 8);
  data.writeBigUInt64LE(0x400000n + BigInt(dynamicOffset), dynamic + 16);
  data.writeBigUInt64LE(0n, dynamic + 24);
  data.writeBigUInt64LE(64n, dynamic + 32);
  data.writeBigUInt64LE(64n, dynamic + 40);
  data.writeBigUInt64LE(8n, dynamic + 48);
  // 字符串表：偏移 0 是空串，1 是 RUNPATH。
  const strings = Buffer.concat([Buffer.from([0]), Buffer.from(runpath, "utf8"), Buffer.from([0])]);
  strings.copy(data, strtabOffset);
  const entries = [
    [5, 0x400000 + strtabOffset], // DT_STRTAB
    [10, strings.length], // DT_STRSZ
    [29, 1], // DT_RUNPATH
    [0, 0],
  ];
  entries.forEach(([tag, value], index) => {
    data.writeBigUInt64LE(BigInt(tag), dynamicOffset + index * 16);
    data.writeBigUInt64LE(BigInt(value), dynamicOffset + index * 16 + 8);
  });
  return data;
}

// ── 假的下载服务器 ──────────────────────────────────────────────────────────
const served = new Map();
const hits = [];
const server = createServer((request, response) => {
  hits.push(request.url);
  const entry = served.get(request.url);
  if (!entry) {
    response.writeHead(404).end("not found");
    return;
  }
  // HEAD：只回头。分段下载先用它问大小、支不支持 Range（不支持时再发 Range: 0-0）。
  if (request.method === "HEAD") {
    const headers = { "content-length": String(entry.body.length) };
    if (entry.ranges) headers["accept-ranges"] = "bytes";
    response.writeHead(entry.status ?? 200, headers).end();
    return;
  }
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || "");
  // 支持 Range 的条目按段回 206（分段并发下载用）；[failRange] 让某一段一直失败。
  if (entry.ranges && range) {
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), entry.body.length - 1);
    if (entry.failRange && entry.failRange(start)) {
      response.writeHead(500).end("range failed");
      return;
    }
    const body = entry.body.subarray(start, end + 1);
    response.writeHead(206, {
      "content-length": String(body.length),
      "content-range": `bytes ${start}-${end}/${entry.body.length}`,
      "accept-ranges": "bytes",
    });
    response.end(body);
    return;
  }
  if (entry.delayMs) {
    setTimeout(() => {
      response.writeHead(200, { "content-length": String(entry.body.length) });
      response.end(entry.body);
    }, entry.delayMs);
    return;
  }
  if (entry.stall) {
    // 模拟「只发很少数据就停住」的慢源：头发出去、给 100 字节，然后一直不结束。
    response.writeHead(200, { "content-length": String(entry.body.length) });
    response.write(entry.body.subarray(0, 100));
    return;
  }
  response.writeHead(entry.status ?? 200, { "content-length": String(entry.body.length) });
  response.end(entry.body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
// 在 finally 里要还原真清单，所以声明放在 try 外面（块里的 const 在 finally 里看不见）。
const realDeps = DEPS.slice();
// 清单文件本身：验证「按包名分段的对象」这件事要从文件读，不能只看展开后的 DEPS（展开正确不代表文件形状对）。
const wheelGroups = JSON.parse(readFileSync(join(engineDir, "deps", "python-wheels.json"), "utf8"));

try {
  // ── 1. 清单 ───────────────────────────────────────────────────────────────
  await test("清单：校验值齐全，只用公开外源（JDK=Termux .deb，Kotlin=JetBrains，Gradle=官方+腾讯，py-data=Chaquopy+PyPI），没有 tuyaos-update", () => {
    for (const dep of DEPS) {
      assert.match(dep.version, /^\d/, `${dep.id}：version`);
      if (dep.kind === "python-wheels") {
        // 它的身份是每个 wheel 的 sha256，没有顶层 sha256 / bytes（ensureDep 按 kind 分开判）。
        assert.ok(Array.isArray(dep.wheels) && dep.wheels.length > 0, `${dep.id}：wheels 不能空`);
        for (const wheel of dep.wheels) {
          assert.match(wheel.sha256, /^[0-9a-f]{64}$/, `${wheel.file}：sha256 还没填`);
          assert.ok(wheel.bytes > 0, `${wheel.file}：bytes 还没填`);
          // 随安装包带的（我们自己从源码重编的 16KB 版）：没有下载来源，文件在引擎包里，单独核它的大小和哈希。
          if (wheel.bundled !== undefined) {
            assert.match(wheel.bundled, /^python-libs\/\S+\.whl$/, `${wheel.file}：bundled 指向 engine/python-libs/`);
            const file = resolve(dirname(fileURLToPath(import.meta.url)), "..", "engine", wheel.bundled);
            assert.ok(existsSync(file), `随包带的 ${wheel.bundled} 不在仓库里`);
            assert.equal(statSync(file).size, wheel.bytes, `${wheel.bundled}：大小和清单对不上`);
            assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), wheel.sha256, `${wheel.bundled}：sha256 和清单对不上`);
            continue;
          }
          assert.ok(wheel.sources.length >= 1, `${wheel.file}：至少一个来源`);
          for (const source of wheel.sources) {
            assert.match(source.url, /^https:\/\//, `${wheel.file}：来源必须是 https（${source.url}）`);
            assert.doesNotMatch(source.url, /tuyaos-update/, `${wheel.file}：不许再用咱们自己的更新服务器（${source.url}）`);
          }
        }
      } else if (dep.kind === "sdk-skeleton") {
        // 骨架不下载：没有顶层 sha256，来源为空；真文件逐个钉了大小和 sha256（下面单独核）。
        assert.equal(dep.sources.length, 0, `${dep.id}：按模板拼的，不该有下载来源`);
        assert.ok(dep.layout && dep.layout.buildTools.length >= 1, `${dep.id}：要有布局`);
      } else {
        assert.match(dep.sha256, /^[0-9a-f]{64}$/, `${dep.id}：sha256 还没填（现在是「${dep.sha256}」）。填法：对官方包算 shasum -a 256`);
        assert.ok(dep.bytes > 0, `${dep.id}：bytes 还没填`);
      }
      if (dep.kind !== "sdk-skeleton") assert.ok(dep.sources.length >= 1, `${dep.id}：至少一个来源`);
      for (const source of dep.sources.filter((one) => one.bundled !== true)) {
        assert.match(source.url, /^https:\/\//, `${dep.id}：来源必须是 https（${source.url}）`);
        assert.doesNotMatch(source.url, /tuyaos-update/, `${dep.id}：不许再用咱们自己的更新服务器（${source.url}）`);
      }
    }
    assert.deepEqual([...new Set(DEPS.map((dep) => dep.id))], ["jdk", "android-sdk", "kotlin", "gradle", "py-data", "py-pdf", "py-db", "py-office"]);

    // wheel 清单是「按包名分段的对象」，不是数组：每段一个 DEPS 条目，id 就是包名（也是 <项目缓存>/deps/<包名> 目录名）。
    assert.ok(!Array.isArray(wheelGroups), "wheel 清单要按包名分段（对象），不再是数组");
    assert.deepEqual(Object.keys(wheelGroups), ["py-data", "py-pdf", "py-db", "py-office"], "清单分段");
    // 纯 Python 的 wheel 只认两种标签：py3（只支持 3）和 py2.py3（2、3 都支持，比如 py-db 里的 asn1crypto）。
    // 别的平台、只支持 2 的、带具体解释器标签的，都拒——装上也 import 不了。
    for (const file of ["x-1.0-py3-none-any.whl", "x-1.0-py2.py3-none-any.whl", "x-1.0-cp313-cp313-android_24_arm64_v8a.whl"]) {
      assert.equal(validateWheel({ file }).file, file, `${file} 应当接受`);
    }
    for (const [file, pattern] of [
      ["x-1.0-py2-none-any.whl", /纯 Python 的 wheel 必须是/],
      ["x-1.0-cp313-none-any.whl", /纯 Python 的 wheel 必须是/],
      ["x-1.0-py3-none-manylinux_2_28_aarch64.whl", /不是给这台手机的/],
      ["x-1.0-cp313-cp313-linux_aarch64.whl", /不是给这台手机的/],
      ["x-1.0.cp313-cp313-android_24_arm64_v8a.whl", /少了标签/],
    ]) {
      assert.throws(() => validateWheel({ file }), pattern, `${file} 应当拒绝`);
    }
    const wheelDeps = DEPS.filter((dep) => dep.kind === "python-wheels");
    assert.deepEqual(wheelDeps.map((dep) => dep.id), Object.keys(wheelGroups), "每个分段正好一个包，包名和分段名一致");
    for (const dep of wheelDeps) {
      const group = wheelGroups[dep.id];
      assert.ok(group, `${dep.id}：清单里要有同名分段`);
      assert.equal(typeof group.label, "string", `${dep.id}：label`);
      assert.ok(group.label.length > 0, `${dep.id}：label 不能空`);
      assert.match(group.version, /^\d/, `${dep.id}：version`);
      assert.equal(dep.version, group.version, `${dep.id}：DEPS 的版本就是清单那一段的`);
      assert.equal(dep.label, group.label, `${dep.id}：DEPS 的名字就是清单那一段的`);
      assert.equal(dep.sitePackages, "site-packages");
      assert.deepEqual(dep.wheels, group.wheels, `${dep.id}：DEPS 里就是清单那一段的 wheel`);
      assert.match(dep.bytesHint, /^约 [\d.]+ MB$/, `${dep.id}：大小提示`);
      // 装到哪由 id 决定：deps/<包名>。Python 侧按同一份包名扫（zcode_runner 的 PROJECT_PACKAGES）。
      assert.ok(depDir(dep.id, { home: "/tmp/不管", env: { ZCODE_PROJECT_DIR: "/项目" }, cwd: "/项目" }).endsWith(`/deps/${dep.id}`), `${dep.id}：目录名`);
    }

    const jdk = DEPS.find((dep) => dep.id === "jdk");
    assert.equal(jdk.kind, "termux-deb", "JDK 是从 Termux 的 .deb 转换出来的");
    assert.equal(jdk.file, "openjdk-17_17.0.21.1_aarch64.deb");
    assert.equal(jdk.sha256, "2a5d2dd9da2bca153877b664a100495262562c4a7bb6c850b00c1d6412b4c6b8");
    assert.equal(jdk.bytes, 96280964);
    assert.ok(jdk.sources.length >= 3, `JDK 至少 3 个 Termux 来源（现在 ${jdk.sources.length} 个）`);
    for (const source of jdk.sources) {
      assert.match(source.url, /termux/, `JDK 的来源必须是 Termux 官方或镜像：${source.url}`);
      assert.ok(source.url.endsWith(jdk.path), `JDK 来源的文件名要和清单里的一致：${source.url}`);
      assert.ok(source.base && source.base.endsWith("/"), `JDK 来源要有仓库根（转换用的依赖包从同一个仓库下）：${source.url}`);
    }
    // 2026-12-09 实测：官方站只有约 30KB/s，国内镜像 1~4MB/s，所以快的排前面、官方放最后兜底。
    assert.match(jdk.sources[0].url, /mirrors\.aliyun\.com/, "实测最快的阿里云排第一个");
    assert.match(jdk.sources[jdk.sources.length - 1].url, /packages\.termux\.dev/, "官方站放最后兜底");
    assert.ok(jdk.sources.some((source) => /packages\.termux\.dev/.test(source.url)), "官方源要留着兜底");
    assert.ok(!jdk.sources.some((source) => /tuyaos-update/.test(source.url)), "不能再用咱们自己的服务器");
    assert.equal(jdk.extra.length, 3, "转换还要 zlib / libandroid-shmem / ca-certificates-java");
    for (const extra of jdk.extra) {
      assert.match(extra.sha256, /^[0-9a-f]{64}$/, `${extra.name}：deb 的 sha256`);
      assert.ok(extra.bytes > 0, `${extra.name}：deb 的大小`);
      assert.match(extra.fileSha256, /^[0-9a-f]{64}$/, `${extra.name}：解出来的文件也要钉 sha256`);
      assert.ok(extra.fileBytes > 0, `${extra.name}：解出来的文件大小`);
      assert.ok(extra.path.startsWith("pool/main/"), `${extra.name}：和 openjdk 在同一个池子里`);
    }

    // 1.6.5：1.6.4 装的 JDK 少了 lib/libinstrument.so（Gradle 起步必用）。这一条钉住「补哪个文件、多大、两个哈希」：
    // 包里的原文件（解出来先核 memberSha256）和改完 RUNPATH 之后的（JDK 里应该是 sha256）。
    assert.equal(jdk.repairFiles.length, 2, "JDK 的补文件清单");
    const instrument = jdk.repairFiles.find((file) => file.target === "lib/libinstrument.so");
    const jdwp = jdk.repairFiles.find((file) => file.target === "lib/libjdwp.so");
    assert.ok(instrument && jdwp, "instrument 与 JDWP 都要在补文件清单里");
    assert.equal(jdwp.bytes, 254352);
    assert.equal(jdwp.member, "lib/libjdwp.so");
    assert.equal(jdwp.memberSha256, "176b2a2f43238d2854a2925a60d21a57301a4cb933116ec3a52fc2fbd25907e4");
    assert.equal(jdwp.sha256, "fdfdfdb86f8eec6b5596e26875cf3ad856675583d585f4811b867b21cf70b6b5");
    assert.equal(jdwp.runpath, "$ORIGIN:$ORIGIN/server");
    assert.equal(instrument.target, "lib/libinstrument.so");
    assert.equal(instrument.member, "lib/libinstrument.so");
    assert.equal(instrument.bytes, 43808);
    assert.equal(instrument.memberSha256, "5111c60f4731afc31bfd0ea6e9106d8bf67dcc05764de60ae27b0f6b0dc6d649");
    assert.equal(instrument.sha256, "cbc2afb457349b4a81aff7424625ef6cfce30a1849bd1705a9e24d2df76d98ec");
    assert.equal(instrument.runpath, "$ORIGIN:$ORIGIN/server", "补进来时按转换流程改 RUNPATH（lib/ 下的库都在 lib/ 和 lib/server/ 里找）");

    // 安卓 SDK 骨架（1.6.5）：按附录 B 的布局拼；两个随包带的真文件逐个钉大小和 sha256。
    const sdk = DEPS.find((dep) => dep.id === "android-sdk");
    assert.equal(sdk.kind, "sdk-skeleton");
    assert.equal(sdk.layout.platform.api, 35);
    assert.equal(sdk.layout.platform.release, "15");
    assert.deepEqual(sdk.layout.buildTools, ["34.0.0", "35.0.0", "36.0.0"], "安卓插件 8.7 / 8.8–8.13 / 9.x 各找一份");
    assert.deepEqual(sdk.layout.placeholders, ["aapt", "aidl", "dexdump", "zipalign", "split-select", "aapt2"], "每个 build-tools 目录里的空占位");
    assert.deepEqual(
      sdk.bundled.map((file) => [file.name, file.where, file.bytes, file.sha256]),
      [
        ["core-lambda-stubs.jar", "build-tools", 17103, "2feb8df434cae3218ed9ffe9bae01ddec101d1dc5e12824c4209f61e283e0d3d"],
        ["core-for-system-modules.jar", "platform", 1450603, "4279b723c69c851cea46a36d75ffd294649ec041176c0b786bafe62d1d1af1a6"],
      ],
    );

    const kotlin = DEPS.find((dep) => dep.id === "kotlin");
    assert.equal(kotlin.sources.length, 1, "Kotlin 只留 JetBrains 官方");
    assert.equal(kotlin.sources[0].url, "https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip");

    const gradle = DEPS.find((dep) => dep.id === "gradle");
    assert.deepEqual(
      gradle.sources.map((source) => source.url).sort(),
      ["https://mirrors.cloud.tencent.com/gradle/gradle-9.9.3-bin.zip", "https://services.gradle.org/distributions/gradle-9.9.3-bin.zip"].sort(),
      "Gradle 只留官方和腾讯镜像",
    );
    assert.doesNotMatch(JSON.stringify(DEPS), /tuyaos-update/, "清单里任何地方都不许出现 tuyaos-update");
    // --url 给主包的完整地址时，靠 /pool/main/ 推出同一个仓库的根，依赖包还从同一个镜像下。
    assert.equal(repoBaseFromUrl("https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb"), "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/");

    // py-data：7 个文件，哈希和大小是下载后算出来的，逐个钉住（改清单就要一起改这里）。
    const pyData = DEPS.find((dep) => dep.id === "py-data");
    assert.equal(pyData.kind, "python-wheels", "py-data 是一组 wheel");
    assert.equal(pyData.sitePackages, "site-packages");
    assert.equal(pyData.wheels.length, 7);
    const pinned = new Map([
      ["matplotlib-3.8.4-0-cp313-cp313-android_24_arm64_v8a.whl", ["fd5818625e4bb374d06dc46c74f4a51f00fa137f657fb3e9c39ad3776787bcb4", 7465513]],
      ["contourpy-1.0.7-0-cp313-cp313-android_24_arm64_v8a.whl", ["71a55c6d586e853b8e330908554d4cd2333aa9897dd726c3ddc8536f02c42b53", 390305]],
      ["kiwisolver-1.4.7-0-cp313-cp313-android_24_arm64_v8a.whl", ["cfe1f8f1b9dc50ebc518bce249571d0b6cd374bad2dd788230f269984aaf4750", 133255]],
      ["chaquopy_libpng-1.6.34-1-py3-none-android_21_arm64_v8a.whl", ["e85448712d56821f5f4aa6909d1a79d2323e6c2038032fe4581dad3739afb551", 175790]],
      ["fonttools-4.69.1-py3-none-any.whl", ["20e9dfac71694d9eeae48bb53c877bdf43b914794d69a769940728a1929cc835", 1301769]],
      ["cycler-0.12.1-py3-none-any.whl", ["85cef7cff222d8644161529808465972e51340599459b8ac3ccbac5a854e0d30", 8321]],
      ["pyparsing-3.3.3-py3-none-any.whl", ["ece8c00a69cf01b45d0b1dedabb469c90d8caf996d4fda40f147627a122849a4", 126420]],
    ]);
    for (const wheel of pyData.wheels) {
      const expected = pinned.get(wheel.file);
      assert.ok(expected, `清单里多了一个没核过的文件：${wheel.file}`);
      assert.equal(wheel.sha256, expected[0], `${wheel.file} 的 sha256 不对`);
      assert.equal(wheel.bytes, expected[1], `${wheel.file} 的大小不对`);
    }
    // App 里已经有的（numpy / pandas / Pillow / dateutil / packaging / freetype）不要重复装。
    for (const forbidden of ["numpy-", "pandas-", "pillow-", "python_dateutil-", "packaging-", "chaquopy_freetype-"]) {
      assert.ok(!pyData.wheels.some((wheel) => wheel.file.toLowerCase().startsWith(forbidden)), `py-data 里不该有 ${forbidden}（App 里已经有）`);
    }
    // 纯 Python 的三个要能从 PyPI（或镜像）下：阿里云优先、PyPI 官方兜底。
    for (const name of ["fonttools", "cycler", "pyparsing"]) {
      const wheel = pyData.wheels.find((item) => item.name === name);
      assert.ok(wheel.sources.some((source) => /mirrors\.aliyun\.com/.test(source.url)), `${name}：阿里云镜像`);
      assert.ok(wheel.sources.some((source) => /files\.pythonhosted\.org/.test(source.url)), `${name}：PyPI 官方兜底`);
    }
    // 版本和 7 个 wheel 没动：老用户装过的登记文件（版本 + 每个 wheel 的 file/sha256）还认得出来，升级不重装。
    assert.equal(pyData.version, "2026.12.10");

    // py-pdf：pypdf 7.3.1，纯 Python 一个 wheel。大小 / sha256 是 2026-12-10 从两个来源各下载一次核对的。
    const pyPdf = DEPS.find((dep) => dep.id === "py-pdf");
    assert.equal(pyPdf.kind, "python-wheels");
    assert.equal(pyPdf.version, "7.3.1");
    assert.equal(pyPdf.wheels.length, 1, "pypdf 是纯 Python 的单 wheel，不用拆成多个");
    const pypdfWheel = pyPdf.wheels[0];
    assert.equal(pypdfWheel.name, "pypdf", "发行名是 pypdf；包名 / 目录名是 py-pdf");
    assert.equal(pypdfWheel.file, "pypdf-7.3.1-py3-none-any.whl");
    assert.equal(pypdfWheel.sha256, "2068a8b29c28e498eb1c1fe531c53ef8f9be323252cb42fb9b3d1d3190ea91c3");
    assert.equal(pypdfWheel.bytes, 437077);
    assert.deepEqual(pypdfWheel.sources.map((source) => source.url), [
      "https://mirrors.aliyun.com/pypi/packages/0c/27/855f823c6d03844599493065fe6128070150f623bd009eb1cb6c5aa9f7b3/pypdf-7.3.1-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/0c/27/855f823c6d03844599493065fe6128070150f623bd009eb1cb6c5aa9f7b3/pypdf-7.3.1-py3-none-any.whl",
    ]);
    // 核对结论要留在清单的 note 里（对着 PyPI 的 JSON 元数据核的）。
    assert.match(wheelGroups["py-pdf"].note, /437,?077/, "note 里要有核对过的字节数");
    assert.match(wheelGroups["py-pdf"].note, /2068a8b29c28e498eb1c1fe531c53ef8f9be323252cb42fb9b3d1d3190ea91c3/, "note 里要有核对过的 sha256");
    assert.match(wheelGroups["py-pdf"].note, /pypi\.org\/pypi\/pypdf\/7\.3\.1\/json/, "note 里要写对着哪份元数据核的");
  });

  // ── 2. zip 解压（纯函数）──────────────────────────────────────────────────
  await test("zip 解压：store / deflate、目录条目、中文文件名、相对符号链接、strip 顶层目录", () => {
    const zip = makeZip(GOOD_FILES);
    const entries = readZipEntries(zip);
    assert.equal(entries.length, GOOD_FILES.length);
    assert.equal(entries[0].name, "tool-9.9/");
    const dir = join(scratch, "zip-ok");
    mkdirSync(dir);
    const result = extractZip(zip, dir, { strip: 1 });
    assert.equal(result.files, 4, "一个符号链接、三个文件");
    assert.equal(existsSync(join(dir, "tool-9.9")), false, "顶层目录应当被 strip 掉");
    assert.equal(readFileSync(join(dir, "release"), "utf8"), "JAVA_VERSION=\"17.0.21.1\"\n");
    assert.equal(readFileSync(join(dir, "lib", "说明.md"), "utf8"), "# 中文文件名\n");
    assert.equal(readFileSync(join(dir, "lib", "data.bin")).length, 70000);
    assert.equal(readFileSync(join(dir, "lib", "current")).length, 70000, "符号链接照建，指向同一目录里的文件");
    // 不 strip 时顶层目录留着。
    const whole = join(scratch, "zip-whole");
    mkdirSync(whole);
    extractZip(zip, whole);
    assert.ok(existsSync(join(whole, "tool-9.9", "release")));
  });

  await test("zip 解压：CRC 不对、「..」、绝对路径、指向别处的符号链接、不支持的压缩方式都拒绝", () => {
    assert.throws(() => extractZip(makeZip([{ name: "a.txt", data: "hello", crc: 1 }]), join(scratch, "zip-bad-crc")), /校验不过/);
    assert.throws(() => extractZip(makeZip([{ name: "../outside.txt", data: "x" }]), join(scratch, "zip-bad-dotdot")), /「\.\.」/);
    assert.throws(() => extractZip(makeZip([{ name: "/etc/passwd", data: "x" }]), join(scratch, "zip-bad-abs")), /绝对路径/);
    assert.throws(() => extractZip(makeZip([{ name: "escape", symlink: "../../elsewhere" }]), join(scratch, "zip-bad-link")), /符号链接指向别处/);
    assert.throws(() => extractZip(makeZip([{ name: "a.bz2", data: "x", methodOverride: 12 }]), join(scratch, "zip-bad-method")), /不支持的压缩方式/);
    assert.throws(() => readZipEntries(Buffer.from("definitely not a zip file at all")), /不是 zip/);
    // strip 掉顶层的文件不产生文件；目录条目返回 null。
    assert.equal(entryPath("top/", 1), null);
    assert.equal(entryPath("readme.txt", 1), null);
    assert.equal(entryPath("top/lib/a.jar", 1), "lib/a.jar");
    assert.equal(entryPath("./a//b", 0), "a/b");
    assert.ok(!existsSync(join(scratch, "outside.txt")) && !existsSync(join(scratch, "elsewhere")), "被拒绝的包不许在解压目录外留下东西");
  });

  await test("tar 条目校验：符号链接的目标里有「..」不算错，条目名里有「..」才拒绝（2026-12-09 真机）", () => {
    // Termux 的 JDK 里就有这一条：share/doc/openjdk-17/copyright -> ../../../LICENSES/GPL-2.0.txt。
    // 只按整行检查会把它当成「..」拒绝，整个转换失败；箭头前面才是条目名，我们只拷白名单，不跟这个链接。
    checkTarEntries("./data/data/com.termux/files/usr/share/doc/openjdk-17/copyright -> ../../../LICENSES/GPL-2.0.txt\n", "测试包");
    checkTarEntries("./data/data/com.termux/files/usr/lib/libz.so.1\n", "测试包");
    assert.throws(() => checkTarEntries("../escape\n", "测试包"), /「\.\.」/);
    assert.throws(() => checkTarEntries("/absolute\n", "测试包"), /绝对路径/);
  });

  // ── 2.5 ELF 的 RUNPATH 改写（纯函数）────────────────────────────────────
  await test("RUNPATH 原地改写：只能改短、补 \\0、文件大小不变；放不下就报错", () => {
    const original = makeElfWithRunpath("/data/data/com.termux/files/usr/lib");
    assert.deepEqual(readRunpath(original), ["/data/data/com.termux/files/usr/lib"]);
    assert.throws(() => patchRunpath(original, "$ORIGIN:$ORIGIN/server:$ORIGIN/extra-long-path"), /放不下|只能改短/);
    const patched = patchRunpath(original, "$ORIGIN:$ORIGIN/..");
    assert.equal(patched.data.length, original.length, "改写后文件大小必须不变");
    assert.deepEqual(readRunpath(patched.data), ["$ORIGIN:$ORIGIN/.."]);
    assert.equal(original.toString("utf8").includes("/data/data/com.termux"), true, "原 Buffer 不改");
    // 再改短：后面补 \0；已经是最短了就不算改动。
    const shorter = patchRunpath(patched.data, "$ORIGIN");
    assert.deepEqual(readRunpath(shorter.data), ["$ORIGIN"]);
    assert.deepEqual(patchRunpath(shorter.data, "$ORIGIN").changes, [], "值一样就不算改动");
    assert.throws(() => patchRunpath(Buffer.from("not an elf"), "$ORIGIN"), /不是 ELF/);
  });

  await test("随包带的 libzcspawn.so：AArch64、LOAD 对齐 16KB、RUNPATH 是 $ORIGIN", () => {
    const spawn = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a", "libzcspawn.so");
    assert.ok(existsSync(spawn), `缺少 ${spawn}（转换 JDK 要用它换掉 Termux 那个 4KB 对齐的库）`);
    const data = readFileSync(spawn);
    assert.equal(elfMachine(data), 183, "必须是 AArch64");
    const aligns = readLoadAligns(data);
    assert.ok(aligns.length > 0, "要有 LOAD 段");
    assert.ok(Math.min(...aligns) >= 0x4000, `LOAD 对齐必须 >= 0x4000（现在 ${Math.min(...aligns).toString(16)}）`);
    assert.deepEqual(readRunpath(data), ["$ORIGIN"]);
    assert.ok(data.includes(Buffer.from("posix_spawn")), "要导出 posix_spawn");
  });

  // ── 3. 安装 ───────────────────────────────────────────────────────────────
  // 清单里的 sha256 要按真算法算：安装时下载器算的是真的，拿假值拼 64 位十六进制必对不上。
  const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");
  const goodZip = makeZip(GOOD_FILES);
  const otherZip = makeZip([{ name: "tool-1.0/", dir: true }, { name: "tool-1.0/version", data: "1.0" }]);
  served.set("/good.zip", { body: goodZip });
  served.set("/other.zip", { body: otherZip });
  served.set("/broken.zip", { body: Buffer.concat([goodZip.subarray(0, goodZip.length - 100), Buffer.from("garbage")]) });
  served.set("/denied.zip", { body: goodZip, status: 403 });
  served.set("/fast.zip", { body: goodZip });
  served.set("/slow.zip", { body: goodZip, delayMs: 1200 });

  /** 换上一份测试用的清单。 */
  const useDeps = (deps) => {
    DEPS.length = 0;
    DEPS.push(...deps);
  };
  const pkg = (id, extra = {}) => ({
    id,
    label: `测试包 ${id}`,
    version: "9.9",
    file: `${id}.zip`,
    sha256: sha(goodZip),
    bytes: goodZip.length,
    strip: 1,
    bytesHint: "很小",
    sources: [{ url: `${base}/missing.zip`, note: "第一个来源" }, { url: `${base}/good.zip`, note: "第二个来源" }],
    ...extra,
  });
  const quiet = () => {};
  /** 一个假的「家目录」：里面只有当前项目。 */
  const fakeHome = (project = "/projects/甲") => {
    const home = realpathSync(mkdtempSync(join(scratch, "home-")));
    return { home, env: { ZCODE_PROJECT_DIR: project, ZCODE_DEP_SPEEDTEST: process.env.ZCODE_DEP_SPEEDTEST }, cwd: scratch, log: quiet };
  };

  await test("没装就是没装：home 给 null、目录里什么都没有", async () => {
    useDeps([pkg("alpha")]);
    const options = fakeHome();
    assert.equal(isInstalled("alpha", options), false);
    assert.equal(listInstalled(options).length, 0);
    assert.equal(await ensureDep({ id: "alpha", onlyIfInstalled: true, ...options }), null);
    assert.ok(!existsSync(depsRoot(options)), "只查不装的时候连目录都不建");
    // 安卓 /data/user/0 与 /data/data 是同一处：哈希目录必须一致（与 shell/CMake/native 一致）。
    assert.equal(
      depsRoot({ home: options.home, env: { ZCODE_PROJECT_DIR: "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-1" } }),
      depsRoot({ home: options.home, env: { ZCODE_PROJECT_DIR: "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-1" } }),
    );
    // ensureDep 是 async 的：没这个包时它给的是一个 rejected promise，不是同步异常。
    await assert.rejects(() => ensureDep({ id: "nope", ...options }), /没有叫「nope」的包/);
  });

  await test("多源先测速：从快的那个下，慢的只被探一次（用户 2026-12-09 要求）", async () => {
    useDeps([pkg("speed", { sources: [{ url: `${base}/slow.zip`, note: "慢源" }, { url: `${base}/fast.zip`, note: "快源" }] })]);
    process.env.ZCODE_DEP_SPEEDTEST = "1";
    const options = fakeHome();
    const logs = [];
    hits.length = 0;
    try {
      const result = await ensureDep({ id: "speed", ...options, log: (line) => logs.push(line) });
      assert.equal(result.installed, true);
      assert.equal(result.from, `${base}/fast.zip`, "应当从测速更快的源下载");
    } finally {
      process.env.ZCODE_DEP_SPEEDTEST = "0";
    }
    assert.ok(logs.some((line) => /测速：.*MB\/s/.test(line)), logs.join("\n"));
    assert.equal(hits.filter((url) => url === "/slow.zip").length, 1, `慢源只该被探一次：${hits.join(", ")}`);
    assert.equal(hits.filter((url) => url === "/fast.zip").length, 2, `快源应当被探一次再整包下一次：${hits.join(", ")}`);
  });

  await test("下载 → 校验 → 解到旁边再整体改名 → 登记；第二次直接给目录、不再下载", async () => {
    useDeps([pkg("alpha")]);
    const options = fakeHome();
    const logs = [];
    hits.length = 0;
    const first = await ensureDep({ id: "alpha", ...options, log: (line) => logs.push(line) });
    assert.equal(first.installed, true);
    assert.equal(first.dir, depDir("alpha", options));
    assert.ok(first.dir.endsWith("/deps/alpha"), first.dir);
    assert.deepEqual(hits, ["/missing.zip", "/good.zip"], "第一个来源 404 之后才换第二个");
    assert.ok(logs.some((line) => /这个来源不行：HTTP 404/.test(line)), logs.join("\n"));
    assert.ok(logs.some((line) => /已装到/.test(line)), logs.join("\n"));
    assert.equal(readFileSync(join(first.dir, "release"), "utf8"), "JAVA_VERSION=\"17.0.21.1\"\n");
    const marker = readMarker(join(first.dir));
    assert.equal(marker.version, "9.9");
    assert.equal(marker.sha256, sha(goodZip));
    assert.equal(marker.from, `${base}/good.zip`);
    assert.equal(marker.files, 4);
    assert.equal(isInstalled("alpha", options), true);
    assert.equal(listInstalled(options).length, 1);
    // 这个缓存属于哪个项目：zc_dep_install 不经过 zc_project_cache，ensureDep 自己补写（不然项目管理里认不出）。
    assert.equal(readFileSync(join(dirname(depsRoot(options)), "project"), "utf8").trim(), "/projects/甲");
    assert.ok(!existsSync(join(depsRoot(options), ".tmp", "alpha-" + process.pid)), "工作目录里的东西用完要清");
    hits.length = 0;
    const second = await ensureDep({ id: "alpha", ...options });
    assert.equal(second.installed, false);
    assert.equal(second.from, "already");
    assert.equal(second.dir, first.dir);
    assert.equal(hits.length, 0, "第二次不该再下载");
  });

  await test("校验值不对就不装，也不留半成品；话说清是哪个来源、差在哪、下一步怎么办", async () => {
    useDeps([pkg("beta", { sha256: "f".repeat(64), sources: [{ url: `${base}/good.zip`, note: "某来源" }] })]);
    const options = fakeHome();
    await assert.rejects(() => ensureDep({ id: "beta", ...options }), (error) => {
      assert.match(error.message, /没装成/);
      assert.match(error.message, /\/good\.zip/);
      assert.match(error.message, /f{64}/);
      assert.match(error.message, new RegExp(sha(goodZip)), "消息里要有拿到的文件的校验值");
      assert.match(error.message, /zc_dep_install beta --source/);
      return true;
    });
    assert.equal(isInstalled("beta", options), false);
    assert.ok(!existsSync(depDir("beta", options)), "没装成就不该有这个目录");
  });

  await test("来源全不行：每个来源的原因都列出来；文件不是 zip 也算不行", async () => {
    useDeps([pkg("gamma", { sources: [{ url: `${base}/denied.zip`, note: "拒绝的" }, { url: `${base}/missing.zip`, note: "没有的" }] })]);
    const options = fakeHome();
    await assert.rejects(() => ensureDep({ id: "gamma", ...options }), (error) => {
      assert.match(error.message, /试了 2 个来源都不行/);
      assert.match(error.message, /denied\.zip：HTTP 403/);
      assert.match(error.message, /missing\.zip：HTTP 404/);
      assert.match(error.message, /版本和校验值必须和上面一样/);
      return true;
    });
    useDeps([pkg("delta", { sha256: sha(Buffer.concat([goodZip.subarray(0, goodZip.length - 100), Buffer.from("garbage")])), bytes: served.get("/broken.zip").body.length, sources: [{ url: `${base}/broken.zip`, note: "坏的" }] })]);
    await assert.rejects(() => ensureDep({ id: "delta", ...options }), /不是 zip|坏了/);
    assert.equal(listInstalled(options).length, 0, "前面失败的几个都不该留下东西");
  });

  await test("--url：指定镜像根地址能装成功；校验值不对就明确报错、不换源", async () => {
    useDeps([pkg("alpha")]);
    served.set("/mirror/alpha.zip", { body: goodZip });
    served.set("/wrong/alpha.zip", { body: otherZip });
    const options = fakeHome("/projects/挑快的");
    const logs = [];
    const result = await ensureDep({ id: "alpha", url: `${base}/mirror/`, ...options, log: (line) => logs.push(line) });
    assert.equal(result.installed, true);
    assert.equal(result.from, `${base}/mirror/alpha.zip`);
    assert.equal(isInstalled("alpha", options), true);
    assert.ok(logs.some((line) => line.includes("/mirror/alpha.zip")), logs.join("\n"));
    // 直接给主包的完整地址也行。
    const full = fakeHome("/projects/挑快的-完整地址");
    const viaFull = await ensureDep({ id: "alpha", url: `${base}/mirror/alpha.zip`, ...full });
    assert.equal(viaFull.installed, true);
    assert.equal(viaFull.from, `${base}/mirror/alpha.zip`);
    // 同一个包、另一个项目，--url 指向内容不对的文件：拒绝，消息里写清 URL 和 sha256。
    const other = fakeHome("/projects/挑快的-坏源");
    await assert.rejects(() => ensureDep({ id: "alpha", url: `${base}/wrong/alpha.zip`, ...other }), (error) => {
      assert.match(error.message, /用 --url 指定的地址没装成/);
      assert.match(error.message, /\/wrong\/alpha\.zip/);
      assert.match(error.message, /校验值对不上/);
      assert.match(error.message, new RegExp(sha(goodZip)));
      assert.match(error.message, new RegExp(sha(otherZip)));
      return true;
    });
    assert.equal(isInstalled("alpha", other), false);
    assert.ok(!existsSync(depDir("alpha", other)), "校验不过不留目录");
  });

  await test("慢源/卡住自动换下一个；15 秒阈值可配置（测试里调到 200ms，不真等）", async () => {
    useDeps([pkg("slowpoke", { sources: [{ url: `${base}/stall.zip`, note: "只发一点就停住的源" }, { url: `${base}/good.zip`, note: "正常的源" }] })]);
    served.set("/stall.zip", { body: goodZip, stall: true });
    const options = fakeHome("/projects/慢源");
    // 只要 100 字节就停住：把「卡住」和「太慢」都压到 200ms 内判定。
    const env = { ...options.env, ZCODE_DEP_STALL_MS: "200", ZCODE_DEP_MIN_BYTES_PER_SEC: "100000000" };
    const logs = [];
    const start = Date.now();
    const result = await ensureDep({ id: "slowpoke", ...options, env, log: (line) => logs.push(line) });
    const elapsed = Date.now() - start;
    assert.equal(result.installed, true, "第一个源卡住之后要换第二个源装成功");
    assert.equal(result.from, `${base}/good.zip`);
    assert.ok(elapsed < 10_000, `不该真等 15 秒（用了 ${elapsed}ms）`);
    assert.ok(logs.some((line) => /卡住|太慢/.test(line)), `日志里要说明这个源太慢/卡住：\n${logs.join("\n")}`);
    // 所有源都卡住：失败报告里要列出「卡住/太慢」的原因。
    const dead = fakeHome("/projects/全慢");
    useDeps([pkg("deadslow", { sources: [{ url: `${base}/stall.zip`, note: "慢的" }] })]);
    await assert.rejects(() => ensureDep({ id: "deadslow", ...dead, env }), (error) => {
      assert.match(error.message, /卡住|太慢/);
      assert.match(error.message, /\/stall\.zip/);
      return true;
    });
  });

  await test("只剩一个慢源但支持 Range：分段并发下完同一个地址，整包校验通过", async () => {
    served.set("/range-slow.zip", { body: goodZip, ranges: true, stall: true });
    useDeps([pkg("ranged", { sources: [{ url: `${base}/range-slow.zip`, note: "慢但支持 Range 的唯一来源" }] })]);
    const options = fakeHome("/projects/分段");
    // 普通连接只要 100 字节就停住（200ms 判卡住），分段请求是正常的。
    const env = { ...options.env, ZCODE_DEP_STALL_MS: "200", ZCODE_DEP_MIN_BYTES_PER_SEC: "100000000", ZCODE_DEP_SEGMENTS: "4" };
    const logs = [];
    hits.length = 0;
    const start = Date.now();
    const result = await ensureDep({ id: "ranged", ...options, env, log: (line) => logs.push(line) });
    assert.equal(result.installed, true, logs.join("\n"));
    assert.equal(result.from, `${base}/range-slow.zip`);
    assert.ok(Date.now() - start < 10_000, `不该真等 15 秒（用了 ${Date.now() - start}ms）`);
    assert.ok(logs.some((line) => /分段并发|段并发下载/.test(line)), `日志里要说明改成了分段：\n${logs.join("\n")}`);
    assert.equal(hits.filter((url) => url === "/range-slow.zip").length, 6, `1 次普通请求失败 + 1 次 HEAD + 4 段 Range：${hits.join(", ")}`);
    assert.equal(readFileSync(join(result.dir, "release"), "utf8"), "JAVA_VERSION=\"17.0.21.1\"\n", "拼起来的文件要能正常解压");
    assert.equal(readMarker(result.dir).sha256, sha(goodZip), "登记的是整包的校验值（分段下完照常校验整个文件）");
  });

  await test("分段里有一段一直失败：整组不装，报错说清是第几段", async () => {
    const chunk = Math.ceil(goodZip.length / 4);
    served.set("/range-broken.zip", { body: goodZip, ranges: true, stall: true, failRange: (start) => start >= chunk && start < chunk * 2 });
    useDeps([pkg("rangebroken", { sources: [{ url: `${base}/range-broken.zip`, note: "第二段一直坏" }] })]);
    const options = fakeHome("/projects/分段坏");
    const env = { ...options.env, ZCODE_DEP_STALL_MS: "200", ZCODE_DEP_MIN_BYTES_PER_SEC: "100000000", ZCODE_DEP_SEGMENTS: "4", ZCODE_DEP_RANGE_RETRIES: "1" };
    await assert.rejects(() => ensureDep({ id: "rangebroken", ...options, env }), (error) => {
      assert.match(error.message, /没装成/);
      assert.match(error.message, /第 2\/4 段/, "要说清是第几段失败");
      assert.match(error.message, /range-broken\.zip/);
      assert.match(error.message, /HTTP 500/);
      return true;
    });
    assert.equal(isInstalled("rangebroken", options), false);
    assert.ok(!existsSync(depDir("rangebroken", options)), "一段没下全就不该留下半成品");
  });

  // ── 3.6 py-data 的 wheel 组（解包规则）──────────────────────────────────────
  const wheelA = makeZip([
    { name: "pkg/", dir: true },
    { name: "pkg/__init__.py", data: "VALUE = 1\n" },
    { name: "pkg/common.py", data: "SHARED = 'a'\n" },
    { name: "pkg/_fast.so", data: Buffer.from("not really an elf") },
    { name: "alpha-1.0.data/scripts/alpha-tool", data: "#!/bin/sh\necho hi\n" },
  ]);
  const wheelB = makeZip([{ name: "pkg/other.py", data: "OTHER = 2\n" }]);
  const wheelC = makeZip([{ name: "pkg/common.py", data: "SHARED = 'c'\n" }]);
  const wheelFile = (name, body) => ({ name: name.split("-")[0], file: name, sha256: sha(body), bytes: body.length, sources: [{ url: `${base}/never-used.whl`, note: "测试来源" }] });
  const wheelDep = (wheels, id = "wheels", extra = {}) => ({
    id,
    label: `测试 wheel 组 ${id}`,
    version: "1.0",
    kind: "python-wheels",
    sitePackages: "site-packages",
    wheels,
    bytesHint: "很小",
    sources: wheels.map((wheel) => wheel.sources[0]),
    ...extra,
  });

  await test("wheel 组：解到 site-packages、.so 只读、.data/scripts 不落地；--source 目录不联网", async () => {
    const a = wheelFile("alpha-1.0-py3-none-any.whl", wheelA);
    const b = wheelFile("beta-1.0-py3-none-any.whl", wheelB);
    useDeps([wheelDep([a, b])]);
    const dir = join(scratch, "wheels-a");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, a.file), wheelA);
    writeFileSync(join(dir, b.file), wheelB);
    const options = fakeHome("/projects/wheel-目录");
    hits.length = 0;
    const result = await ensureDep({ id: "wheels", source: dir, ...options });
    assert.equal(result.installed, true);
    assert.equal(hits.length, 0, "两个 wheel 都在目录里，不该联网");
    const site = join(result.dir, "site-packages");
    assert.equal(readFileSync(join(site, "pkg", "common.py"), "utf8"), "SHARED = 'a'\n");
    assert.equal(readFileSync(join(site, "pkg", "other.py"), "utf8"), "OTHER = 2\n");
    assert.equal(statSync(join(site, "pkg", "_fast.so")).mode & 0o777, 0o444, "解出来的 .so 必须只读（安卓 14 起可写的 dlopen 不了）");
    assert.ok(!existsSync(join(site, "alpha-1.0.data")), ".data/scripts 里的东西不落地");
    const marker = readMarker(result.dir);
    assert.equal(marker.wheels.length, 2);
    assert.ok(marker.wheels.every((item) => item.file.endsWith(".whl") && /^[0-9a-f]{64}$/.test(item.sha256) && item.from), "登记里每个 wheel 要有 file / sha256 / from");
    assert.equal(isInstalled("wheels", options), true);
  });

  await test("wheel 组：单文件只覆盖同名那一个，其余按清单下载；两个 wheel 写同一个文件时报错", async () => {
    const a = wheelFile("alpha-1.0-py3-none-any.whl", wheelA);
    const b = wheelFile("beta-1.0-py3-none-any.whl", wheelB);
    served.set(`/wheels/${b.file}`, { body: wheelB });
    useDeps([wheelDep([a, { ...b, sources: [{ url: `${base}/wheels/${b.file}`, note: "测试来源" }] }])]);
    const local = join(scratch, "wheels-one");
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, a.file), wheelA);
    const options = fakeHome("/projects/wheel-单个");
    hits.length = 0;
    const result = await ensureDep({ id: "wheels", source: join(local, a.file), ...options });
    assert.equal(result.installed, true);
    assert.deepEqual(hits, [`/wheels/${b.file}`], "本地只给了 alpha，beta 仍按清单下载");
    assert.equal(readFileSync(join(result.dir, "site-packages", "pkg", "other.py"), "utf8"), "OTHER = 2\n");
    // 两个 wheel 都写 pkg/common.py：不能猜哪个赢，整组不装。
    const c = wheelFile("gamma-1.0-py3-none-any.whl", wheelC);
    useDeps([wheelDep([a, c])]);
    const clash = join(scratch, "wheels-clash");
    mkdirSync(clash, { recursive: true });
    writeFileSync(join(clash, a.file), wheelA);
    writeFileSync(join(clash, c.file), wheelC);
    const other = fakeHome("/projects/wheel-冲突");
    await assert.rejects(() => ensureDep({ id: "wheels", source: clash, ...other }), (error) => {
      assert.match(error.message, /两个 wheel 都要写同一个文件/);
      assert.match(error.message, /pkg\/common\.py/);
      return true;
    });
    assert.equal(isInstalled("wheels", other), false);
    assert.ok(!existsSync(depDir("wheels", other)), "冲突时不留下半成品");
  });

  await test("py-pdf：假服务器下载 pypdf 的 wheel，解到 deps/py-pdf/site-packages；下载失败的提示用包名", async () => {
    const pypdfWheel = makeZip([
      { name: "pypdf/", dir: true },
      { name: "pypdf/__init__.py", data: "__version__ = '7.3.1'\n" },
    ]);
    const file = "pypdf-7.3.1-py3-none-any.whl";
    served.set(`/pypdf/${file}`, { body: pypdfWheel });
    const wheel = { name: "pypdf", file, sha256: sha(pypdfWheel), bytes: pypdfWheel.length, sources: [{ url: `${base}/pypdf/${file}`, note: "假服务器" }] };
    useDeps([wheelDep([wheel], "py-pdf", { label: "Python 处理 PDF（pypdf）", version: "7.3.1" })]);
    const options = fakeHome("/projects/py-pdf");
    hits.length = 0;
    const result = await ensureDep({ id: "py-pdf", ...options });
    assert.equal(result.installed, true);
    assert.equal(result.dir, depDir("py-pdf", options));
    assert.ok(result.dir.endsWith("/deps/py-pdf"), `要装到 deps/py-pdf：${result.dir}`);
    assert.equal(result.from, "1 个 wheel（逐个校验）");
    assert.deepEqual(hits, [`/pypdf/${file}`], "一个 wheel 只下一次");
    assert.equal(readFileSync(join(result.dir, "site-packages", "pypdf", "__init__.py"), "utf8"), "__version__ = '7.3.1'\n");
    const marker = readMarker(result.dir);
    assert.equal(marker.id, "py-pdf");
    assert.equal(marker.version, "7.3.1");
    assert.equal(marker.wheels.length, 1);
    assert.equal(marker.wheels[0].file, file);
    assert.equal(isInstalled("py-pdf", options), true);
    // 第二次直接给目录。
    hits.length = 0;
    const again = await ensureDep({ id: "py-pdf", ...options });
    assert.equal(again.installed, false);
    assert.equal(again.from, "already");
    assert.equal(hits.length, 0);

    // 校验值对不上时的提示要带这个包的 id（不能还写着 py-data）。
    const broken = { ...wheel, sha256: "f".repeat(64) };
    useDeps([wheelDep([broken], "py-pdf", { label: "Python 处理 PDF（pypdf）", version: "7.3.1" })]);
    const wrong = fakeHome("/projects/py-pdf-坏");
    await assert.rejects(() => ensureDep({ id: "py-pdf", ...wrong }), (error) => {
      assert.match(error.message, /pypdf-7\.3\.1-py3-none-any\.whl/);
      assert.match(error.message, /zc_dep_install py-pdf --source/);
      assert.doesNotMatch(error.message, /zc_dep_install py-data --source/);
      return true;
    });
    assert.equal(isInstalled("py-pdf", wrong), false);
    assert.ok(!existsSync(depDir("py-pdf", wrong)), "没装成不留半成品");
  });

  await test("老用户升级：已经装好的 py-data（版本和 7 个 wheel 都对得上）不重装、不下载", async () => {
    const pyData = realDeps.find((dep) => dep.id === "py-data");
    useDeps([pyData]);
    const options = fakeHome("/projects/老用户");
    // 「升级前就装着」的样子：登记文件里是同一个版本、同样的 7 个 wheel（内容和 sha256 都一样）。
    const dir = depDir("py-data", options);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, ".zcode-dep.json"),
      JSON.stringify({
        id: "py-data",
        version: pyData.version,
        wheels: pyData.wheels.map((wheel) => ({ file: wheel.file, sha256: wheel.sha256, bytes: wheel.bytes, from: "升级前装的" })),
        files: 1234,
        unpackedBytes: 1,
        installedAt: "2026-12-10T00:00:00.000Z",
      }),
    );
    hits.length = 0;
    const again = await ensureDep({ id: "py-data", ...options });
    assert.equal(again.installed, false, "老用户升级后不该重装 py-data");
    assert.equal(again.from, "already");
    assert.equal(again.dir, dir);
    assert.equal(hits.length, 0, "不该为了 py-data 再下载任何 wheel");
    assert.equal(isInstalled("py-data", options), true);
  });

  await test("本地文件：一样要过校验值——对得上的装，对不上的拒绝", async () => {
    // epsilon 钉的是 goodZip；把 otherZip 递进来必须被拒。
    useDeps([pkg("alpha"), pkg("epsilon", { sha256: sha(goodZip), bytes: goodZip.length })]);
    const options = fakeHome();
    const good = join(scratch, "mine-good.zip");
    const wrong = join(scratch, "mine-other.zip");
    writeFileSync(good, goodZip);
    writeFileSync(wrong, otherZip);
    const result = await ensureDep({ id: "alpha", source: good, ...options });
    assert.equal(result.installed, true);
    assert.match(result.from, /本地文件/);
    assert.equal(isInstalled("alpha", options), true);
    await assert.rejects(() => ensureDep({ id: "epsilon", source: wrong, ...options }), /校验值对不上，不装/);
    assert.equal(isInstalled("epsilon", options), false);
    await assert.rejects(() => ensureDep({ id: "epsilon", source: join(scratch, "没有这个文件.zip"), ...options }), /找不到你给的这个文件/);
    // 用对的文件就能装上。
    assert.equal((await ensureDep({ id: "epsilon", source: wrong.replace("mine-other", "mine-good"), ...options })).installed, true);
  });

  await test("版本变了（清单换了校验值）就重装；--force 一定重装；不同的项目各装各的", async () => {
    useDeps([pkg("alpha"), pkg("zeta", { sha256: sha(otherZip), bytes: otherZip.length, sources: [{ url: `${base}/other.zip`, note: "另一个包" }] })]);
    const options = fakeHome();
    await ensureDep({ id: "alpha", ...options });
    // 清单里 alpha 换成了另一个包的内容。
    useDeps([pkg("alpha", { version: "10.0", sha256: sha(otherZip), bytes: otherZip.length, sources: [{ url: `${base}/other.zip`, note: "新版本" }] })]);
    assert.equal(isInstalled("alpha", options), false, "登记的版本和清单对不上，就算没装");
    const upgraded = await ensureDep({ id: "alpha", ...options });
    assert.equal(upgraded.installed, true);
    assert.equal(readMarker(upgraded.dir).version, "10.0");
    assert.equal(readFileSync(join(upgraded.dir, "version"), "utf8"), "1.0", "目录里是新包的内容");
    assert.equal((await ensureDep({ id: "alpha", ...options, force: true })).installed, true, "--force 一定重装");
    // 另一个项目：同一个包、另一个目录。
    useDeps([pkg("alpha", { version: "10.0", sha256: sha(otherZip), bytes: otherZip.length, sources: [{ url: `${base}/other.zip`, note: "x" }] })]);
    const other = fakeHome("/projects/乙");
    await ensureDep({ id: "alpha", ...other });
    assert.notEqual(depDir("alpha", other), depDir("alpha", options));
    assert.equal(listInstalled(other).length, 1);
    assert.equal(listInstalled(options).length, 1);
  });

  await test("校验值还没填进清单的包装不了，并说明这是 App 的问题", async () => {
    useDeps([pkg("pending", { sha256: "__TBD__", bytes: 0 })]);
    const options = fakeHome();
    hits.length = 0;
    await assert.rejects(() => ensureDep({ id: "pending", ...options }), /校验值还没填进清单/);
    assert.equal(hits.length, 0, "不去下载");
    useDeps([pkg("short", { sha256: "abc" })]);
    await assert.rejects(() => ensureDep({ id: "short", ...options }), /校验值还没填进清单/);
  });

  await test("大小对不上也不装（校验值对了、清单里的大小写错了的情况）", async () => {
    useDeps([pkg("alpha", { bytes: goodZip.length + 1, sources: [{ url: `${base}/good.zip`, note: "x" }] })]);
    const options = fakeHome();
    await assert.rejects(() => ensureDep({ id: "alpha", ...options }), /文件大小对得上|文件大小对不上/);
    useDeps([pkg("alpha", { bytes: 0, sources: [{ url: `${base}/good.zip`, note: "x" }] })]);
    assert.equal((await ensureDep({ id: "alpha", ...options })).installed, true, "清单里没写大小（0）就不比大小");
  });

  // ── 3.4 安卓 SDK 骨架（1.6.5）：不下载，按附录 B 的模板拼 ─────────────────────
  await test("安卓 SDK 骨架：链接、build.prop、source.properties、三个 build-tools、两个真文件都核对过", async () => {
    const sdk = realDeps.find((dep) => dep.id === "android-sdk");
    useDeps([sdk]);
    const options = fakeHome("/projects/sdk-骨架");
    const logs = [];
    const first = await ensureDep({ id: "android-sdk", ...options, log: (line) => logs.push(line) });
    assert.equal(first.installed, true);
    assert.equal(first.from, "按模板拼的（随安装包带）");
    const dir = first.dir;
    assert.ok(dir.endsWith("/deps/android-sdk"), dir);
    const prebuilt = join(root, "android", "prebuilts");
    const platform = join(dir, "platforms", "android-35");
    // 两个链接：android.jar 指向安装包里的那份（27MB 不重复占地方）；aapt2 指向安装库目录里的 libaapt2.so，
    // 而且名字必须正好叫 aapt2（安卓插件按这个名字认可执行文件）。
    assert.equal(readlinkSync(join(platform, "android.jar")), join(prebuilt, "build-tools", "jars", "android.jar"));
    assert.equal(readlinkSync(join(dir, "aapt2")), join(prebuilt, "jniLibs", "arm64-v8a", "libaapt2.so"));
    assert.equal(readFileSync(join(platform, "build.prop"), "utf8"), "ro.build.version.sdk=35\nro.build.version.codename=REL\nro.build.version.release=15\n");
    const properties = readFileSync(join(platform, "source.properties"), "utf8");
    assert.match(properties, /Pkg\.Revision=2/);
    assert.match(properties, /AndroidVersion\.ApiLevel=35/);
    // 两个真文件都是真的（随安装包带的那一份，哈希和清单对得上）。
    assert.equal(fileSha256Sync(join(platform, "core-for-system-modules.jar")), "4279b723c69c851cea46a36d75ffd294649ec041176c0b786bafe62d1d1af1a6");
    for (const version of ["34.0.0", "35.0.0", "36.0.0"]) {
      const buildTools = join(dir, "build-tools", version);
      assert.equal(readFileSync(join(buildTools, "source.properties"), "utf8"), `Pkg.UserSrc=false\nPkg.Revision=${version}\n`);
      assert.equal(fileSha256Sync(join(buildTools, "core-lambda-stubs.jar")), "2feb8df434cae3218ed9ffe9bae01ddec101d1dc5e12824c4209f61e283e0d3d");
      for (const name of ["aapt", "aidl", "dexdump", "zipalign", "split-select", "aapt2"]) {
        assert.equal(statSync(join(buildTools, name)).size, 0, `${version}/${name} 应该是空占位`);
      }
    }
    const marker = readMarker(dir);
    assert.equal(marker.kind, "sdk-skeleton");
    assert.equal(marker.layout, "android-35|34.0.0,35.0.0,36.0.0|aapt,aidl,dexdump,zipalign,split-select,aapt2", "布局指纹：改布局就要重拼");
    assert.equal(marker.links.aapt2, join(prebuilt, "jniLibs", "arm64-v8a", "libaapt2.so"));
    assert.ok(marker.unpackedBytes > 1_500_000 && marker.unpackedBytes < 1_600_000, `骨架里真的字节约 1.5MB（现在 ${marker.unpackedBytes}）`);
    // 第二次：直接给目录，不重拼（链接照样核对）。
    const second = await ensureDep({ id: "android-sdk", ...options });
    assert.equal(second.installed, false);
    assert.equal(second.from, "already");
    // 覆盖安装换了安装库目录：aapt2 的链接重指到新的那个，内容不用重拼。
    const otherNative = join(scratch, "sdk-native-2");
    mkdirSync(otherNative, { recursive: true });
    writeFileSync(join(otherNative, "libaapt2.so"), "aapt2");
    const moved = await ensureDep({ id: "android-sdk", ...options, env: { ...options.env, ZCODE_NATIVE_DIR: otherNative } });
    assert.equal(moved.installed, false);
    assert.equal(readlinkSync(join(dir, "aapt2")), join(otherNative, "libaapt2.so"));
    // 链接被弄断了：下次 ensure 重指。
    rmSync(join(dir, "aapt2"));
    await ensureDep({ id: "android-sdk", ...options, env: { ...options.env, ZCODE_NATIVE_DIR: otherNative } });
    assert.equal(readlinkSync(join(dir, "aapt2")), join(otherNative, "libaapt2.so"));
    // --url / --source 对它不适用（它是拼出来的，没有下载来源）。
    await assert.rejects(() => ensureDep({ id: "android-sdk", url: `${base}/x.zip`, ...options }), /从安装包当场拼/);
    await assert.rejects(() => ensureDep({ id: "android-sdk", source: join(scratch, "nope.zip"), ...options }), /从安装包当场拼/);
    // 安装包里带的文件被换过了：核对不过就不拼（校验不能省）。
    const fakeTools = join(scratch, "sdk-bad-tools");
    mkdirSync(join(fakeTools, "jars"), { recursive: true });
    writeFileSync(join(fakeTools, "jars", "android.jar"), "wrong");
    writeFileSync(join(fakeTools, "core-lambda-stubs.jar"), "wrong");
    writeFileSync(join(fakeTools, "core-for-system-modules.jar"), "wrong");
    await assert.rejects(
      () => ensureDep({ id: "android-sdk", ...options, env: { ...options.env, ZCODE_BUILD_TOOLS_DIR: fakeTools }, force: true }),
      /和清单对不上/,
    );
  });

  // ── 3.45 老 JDK 补 libinstrument（1.6.5，不重装、不重复下载整包）────────────────
  await test("老 JDK 补 lib/libinstrument.so：只补这一个文件、别的文件不动，补下来的存进共用缓存", async () => {
    // 造一个假的 .deb：ar 里一个 data.tar.xz，里面只有一个 lib/libinstrument.so（带 Termux RUNPATH 的小 ELF）。
    const raw = makeElfWithRunpath("/data/data/com.termux/files/usr/lib");
    const patched = patchRunpath(raw, "$ORIGIN:$ORIGIN/server").data;
    const member = "data/data/com.termux/files/usr/lib/jvm/java-17-openjdk/lib/libinstrument.so";
    const staging = join(scratch, "fake-deb-files");
    mkdirSync(join(staging, "data", "data", "com.termux", "files", "usr", "lib", "jvm", "java-17-openjdk", "lib"), { recursive: true });
    writeFileSync(join(staging, member), raw);
    const dataTar = join(scratch, "fake-data.tar.xz");
    const tarred = spawnSync("tar", ["-cJf", dataTar, "-C", staging, "data"]);
    assert.equal(tarred.status, 0, `造不出 data.tar.xz（tar 不支持 -J？）：${tarred.stderr}`);
    const deb = makeArArchive([
      { name: "debian-binary", data: Buffer.from("2.0\n") },
      { name: "data.tar.xz", data: readFileSync(dataTar) },
    ]);
    served.set("/fake-jdk.deb", { body: deb });
    const dep = {
      id: "old-jdk",
      label: "老 JDK",
      version: "1",
      kind: "termux-deb",
      file: "fake-jdk.deb",
      sha256: sha(deb),
      bytes: deb.length,
      strip: 0,
      bytesHint: "很小",
      sources: [{ url: `${base}/fake-jdk.deb`, note: "测试服务器" }],
      repairFiles: [
        { target: "lib/libinstrument.so", member: "lib/libinstrument.so", bytes: raw.length, memberSha256: sha(raw), sha256: sha(patched), runpath: "$ORIGIN:$ORIGIN/server", why: "测试用" },
      ],
    };
    useDeps([dep]);
    const options = fakeHome("/projects/老-JDK");
    const dir = depDir("old-jdk", options);
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, ".zcode-dep.json"), JSON.stringify({ id: "old-jdk", version: "1", sha256: sha(deb) }));
    writeFileSync(join(dir, "lib", "libjava.so"), "don't touch me");
    hits.length = 0;
    const result = await ensureDep({ id: "old-jdk", ...options });
    assert.equal(result.installed, false);
    assert.equal(result.from, "repaired");
    assert.equal(hits.filter((url) => url === "/fake-jdk.deb").length, 1, "整包只下一次（只为了解这一个文件）");
    // 补进来的是按转换流程改过 RUNPATH 的那一份（和 JDK 里别的库一致）。
    assert.deepEqual(readFileSync(join(dir, "lib", "libinstrument.so")), patched);
    assert.equal(readFileSync(join(dir, "lib", "libjava.so"), "utf8"), "don't touch me", "JDK 里别的文件一个都不动");
    assert.equal(readMarker(dir).repaired[0].target, "lib/libinstrument.so");
    // 补下来的文件存了一份在共用缓存里：别的老项目直接用，不用再下整包。
    const cached = join(options.home, ".zcode-android", "deps-cache", "jdk-repair", `libinstrument.so-${sha(patched).slice(0, 12)}`);
    assert.deepEqual(readFileSync(cached), patched);
    // 另一个老项目：同一个家目录（共用缓存就在那里），不同的项目缓存。
    const other = { ...options, env: { ...options.env, ZCODE_PROJECT_DIR: "/projects/老-JDK-2" } };
    const otherDir = depDir("old-jdk", other);
    mkdirSync(join(otherDir, "lib"), { recursive: true });
    writeFileSync(join(otherDir, ".zcode-dep.json"), JSON.stringify({ id: "old-jdk", version: "1", sha256: sha(deb) }));
    hits.length = 0;
    const second = await ensureDep({ id: "old-jdk", ...other });
    assert.equal(second.from, "repaired");
    assert.equal(hits.length, 0, "共用缓存命中时不该再下载");
    assert.deepEqual(readFileSync(join(otherDir, "lib", "libinstrument.so")), patched);
    // 已经补过的：直接给目录，不再下载。
    hits.length = 0;
    const again = await ensureDep({ id: "old-jdk", ...options });
    assert.equal(again.installed, false);
    assert.equal(again.from, "already");
    assert.equal(hits.length, 0);
  });

  // ── 3.5 Termux .deb → JDK 的固定转换（有缓存就不联网）───────────────────────
  const cacheDirs = [
    join(homedir(), ".zcode-android", "deps-cache"),
    join(homedir(), ".zcode-android", "jdk-sources", "termux"),
    join(homedir(), ".zcode-android", "jdk-sources", "tuna"),
  ];
  const findCached = (name) => cacheDirs.map((dir) => join(dir, name)).find((path) => existsSync(path)) || null;
  const treeFingerprint = (dir) => {
    const names = [];
    const walk = (at, relative) => {
      for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const next = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(join(at, entry.name), next);
        else names.push(next);
      }
    };
    walk(dir, "");
    const hash = createHash("sha256");
    for (const name of names) {
      hash.update(name);
      hash.update("\0");
      hash.update(readFileSync(join(dir, name)));
      hash.update("\0");
    }
    return { files: names.length, sha256: hash.digest("hex") };
  };

  await test("Termux .deb 完整转换（本机缓存，不联网）：RUNPATH 无 Termux、cacerts 普通文件、spawn 16KB 对齐", async () => {
    const jdkDeb = findCached("openjdk-17_17.0.21.1_aarch64.deb");
    const caDeb = findCached("ca-certificates-java_1:2026.12.03_all.deb");
    const zlibDeb = findCached("zlib_1.4_aarch64.deb");
    const shmemDeb = findCached("libandroid-shmem_0.7_aarch64.deb");
    if (!jdkDeb || !caDeb || !zlibDeb || !shmemDeb) {
      console.log("跳过（没有缓存）：本机没有 openjdk-17 / ca-certificates-java / zlib / libandroid-shmem 的 .deb");
      return;
    }
    const stage = join(scratch, "termux-conv", "stage");
    mkdirSync(stage, { recursive: true });
    const spawnPath = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a", "libzcspawn.so");
    const stats = await convertTermuxDeb({
      debPath: jdkDeb,
      extras: [
        { name: "zlib", debPath: zlibDeb, member: "data/data/com.termux/files/usr/lib/libz.so.1", target: "lib/libz.so.1", sha256: "df5e95e3ea1ffb8f2e0dcebfc43a6c0824b6aebec11752ad8f8764123e24f8a6", bytes: 74056 },
        { name: "libandroid-shmem", debPath: shmemDeb, member: "data/data/com.termux/files/usr/lib/libandroid-shmem.so", target: "lib/libandroid-shmem.so", sha256: "84475798e07c8174dbbfaec70a827fdb02f19ffa69a589380c13e7507fd0e731", bytes: 14432 },
        { name: "ca-certificates-java", debPath: caDeb, member: "data/data/com.termux/files/usr/etc/tls/certs/java/cacerts", target: "lib/security/cacerts", sha256: "37265710555fa610af80b61e0c85db35ecb8dad8edfb685dd8f39ac7bb381b0d", bytes: 130503 },
      ],
      spawnPath,
      stageDir: stage,
      log: quiet,
    });
    assert.ok(stats.files >= 280 && stats.files <= 330, `文件数应当在 300 上下（现在 ${stats.files}）`);
    assert.ok(stats.bytes / 1048576 > 140 && stats.bytes / 1048576 < 175, `总字节应当在 148MB 上下（现在 ${(stats.bytes / 1048576).toFixed(1)}MB）`);
    assert.equal(stats.cacertsBytes, 130503, "cacerts 是 ca-certificates-java 里的真实文件");
    assert.equal(stats.spawnAlign, 0x4000, "libandroid-spawn.so 是 16KB 对齐的重新编译版");
    assert.equal(stats.spawnBytes, 10672);
    assert.ok(stats.runpathChanges.length >= 30, `应当改了几十个 ELF 的 RUNPATH（现在 ${stats.runpathChanges.length}）`);
    const libjvmChange = stats.runpathChanges.find((change) => change.file === "lib/server/libjvm.so");
    assert.ok(libjvmChange, "libjvm.so 的 RUNPATH 要改");
    assert.match(libjvmChange.old, /\/data\/data\/com\.termux/);
    assert.equal(libjvmChange.new, "$ORIGIN:$ORIGIN/..");
    assert.deepEqual(readRunpath(readFileSync(join(stage, "lib/server/libjvm.so"))), ["$ORIGIN:$ORIGIN/.."], "改完的 libjvm.so 里不能再有 Termux 路径");
    assert.deepEqual(readRunpath(readFileSync(join(stage, "lib/libjava.so"))), ["$ORIGIN:$ORIGIN/server"]);
    // 1.6.5：1.6.4 的精简清单漏了 lib/libinstrument.so（Gradle 的构建 JVM 起步就要加载它）。
    assert.equal(statSync(join(stage, "lib/libinstrument.so")).size, 43808, "JDK 里要有 libinstrument（43KB）");
    assert.deepEqual(readRunpath(readFileSync(join(stage, "lib/libinstrument.so"))), ["$ORIGIN:$ORIGIN/server"], "它的 RUNPATH 也要改成 $ORIGIN");
    assert.equal(statSync(join(stage, "lib/libjdwp.so")).size, 254352, "JDK 里要有 libjdwp（254352 字节）");
    assert.deepEqual(readRunpath(readFileSync(join(stage, "lib/libjdwp.so"))), ["$ORIGIN:$ORIGIN/server"], "libjdwp 的 RUNPATH 也要改成 $ORIGIN");
    assert.equal(existsSync(join(stage, "lib/libandroid-spawn.so")), true);
    assert.equal(readFileSync(join(stage, "lib/libandroid-spawn.so")).length, 10672, "Termux 那个 4KB 对齐的库必须被换掉");
    assert.equal(readFileSync(join(stage, "lib/security/cacerts")).readUInt32BE(0), 0xfeedfeed);
    assert.ok(existsSync(join(stage, "release")) && existsSync(join(stage, "lib/modules")));
    assert.equal(existsSync(join(stage, "jmods")), false);
    assert.equal(existsSync(join(stage, "lib/libjsig.so")), false);
    assert.match(readFileSync(join(stage, "release"), "utf8"), /JAVA_VERSION="17\.0\.21\.1"/);
  });

  await test("多个 Termux 源的 .deb 转换结果逐字节一致（固定流程和源无关）", async () => {
    const base = join(homedir(), ".zcode-android", "jdk-sources");
    const sources = existsSync(base)
      ? readdirSync(base, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(base, entry.name))
          .filter((dir) => {
            const deb = join(dir, "openjdk-17_17.0.21.1_aarch64.deb");
            // 只统计下载完整的（大小和清单一致）；半截文件不算一个源。
            return existsSync(deb) && statSync(deb).size === 96280964;
          })
      : [];
    if (sources.length < 2) {
      console.log(`跳过（没有缓存）：只找到 ${sources.length} 个源的 .deb（至少 2 个才比较）`);
      return;
    }
    const spawnPath = join(root, "android", "prebuilts", "jniLibs", "arm64-v8a", "libzcspawn.so");
    const fingerprints = [];
    for (const dir of sources) {
      const stage = join(scratch, "termux-multi", dir.split("/").pop(), "stage");
      mkdirSync(stage, { recursive: true });
      await convertTermuxDeb({
        debPath: join(dir, "openjdk-17_17.0.21.1_aarch64.deb"),
        extras: [
          { name: "zlib", debPath: join(dir, "zlib_1.4_aarch64.deb"), member: "data/data/com.termux/files/usr/lib/libz.so.1", target: "lib/libz.so.1", sha256: "df5e95e3ea1ffb8f2e0dcebfc43a6c0824b6aebec11752ad8f8764123e24f8a6", bytes: 74056 },
          { name: "libandroid-shmem", debPath: join(dir, "libandroid-shmem_0.7_aarch64.deb"), member: "data/data/com.termux/files/usr/lib/libandroid-shmem.so", target: "lib/libandroid-shmem.so", sha256: "84475798e07c8174dbbfaec70a827fdb02f19ffa69a589380c13e7507fd0e731", bytes: 14432 },
          { name: "ca-certificates-java", debPath: join(dir, "ca-certificates-java_1:2026.12.03_all.deb"), member: "data/data/com.termux/files/usr/etc/tls/certs/java/cacerts", target: "lib/security/cacerts", sha256: "37265710555fa610af80b61e0c85db35ecb8dad8edfb685dd8f39ac7bb381b0d", bytes: 130503 },
        ],
        spawnPath,
        stageDir: stage,
        log: quiet,
      });
      fingerprints.push({ name: dir.split("/").pop(), ...treeFingerprint(stage) });
    }
    const first = fingerprints[0];
    for (const item of fingerprints.slice(1)) {
      assert.equal(item.files, first.files, `${item.name} 的文件数和 ${first.name} 不一样`);
      assert.equal(item.sha256, first.sha256, `${item.name} 转换出来的内容和 ${first.name} 不一样（检查是不是这个源给了不同的包）`);
    }
    console.log(`  多源一致：${fingerprints.map((item) => `${item.name}(${item.sha256.slice(0, 12)}…)`).join("、")}`);
  });

  // ── 4. 命令行 ─────────────────────────────────────────────────────────────
  // CLI 是另一个进程：测试进程里改的假清单它看不到。用一个包装脚本在新进程里先换成当前假清单，再调同一个 main。
  const manifestFile = join(scratch, "manifest.json");
  const cliWrapper = join(scratch, "cli-wrapper.mjs");
  writeFileSync(
    cliWrapper,
    [
      `import { DEPS, main } from ${JSON.stringify(join(engineDir, "project-deps.mjs"))};`,
      `import { readFileSync } from "node:fs";`,
      `DEPS.length = 0;`,
      `DEPS.push(...JSON.parse(readFileSync(process.env.ZC_TEST_DEPS, "utf8")));`,
      `process.exit(await main(process.argv.slice(2)));`,
    ].join("\n"),
  );
  // node 的 spawnSync 会卡住测试进程的事件循环，假下载服务器就永远回不了子进程的请求（ensure 那组会死等）。
  // 所以用异步的 spawn，等子进程结束时让出事件循环，服务器照常工作。
  const runCli = (args, env = {}) => {
    writeFileSync(manifestFile, JSON.stringify(DEPS));
    return new Promise((done, fail) => {
      const child = spawn(process.execPath, [cliWrapper, ...args], {
        env: { ...process.env, ...env, ZC_TEST_DEPS: manifestFile },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.on("error", fail);
      child.on("close", (status) => done({ status, stdout, stderr }));
    });
  };

  await test("直接运行 project-deps.mjs（不经过包装脚本）也要能认出自己是入口：手机上的两种路径写法不影响", () => {
    // 2026-12-09 真机：手机上同一个文件是 /data/user/0/… 和 /data/data/… 两种写法，入口判断用字符串比较时
    // 永远不相等，main() 一次也不跑、静默退出 0，结果 `java -version` 拿到的 JDK 目录是空的。
    const env = { ...process.env, HOME: join(scratch, "direct-home"), ZCODE_PROJECT_DIR: "/projects/direct" };
    const result = spawnSync(process.execPath, [join(engineDir, "project-deps.mjs"), "home", "jdk"], { encoding: "utf8", env });
    assert.equal(result.status, 3, `应当认出自己是入口并执行 home（输出：${result.stdout} ${result.stderr}）`);
    assert.match(result.stderr, /还没装到这个项目里/);
  });

  await test("命令行：home 没装时退出码 3、不下载；sources 和 status 给模型看得懂的内容", async () => {
    useDeps([pkg("alpha", { sources: [{ url: `${base}/good.zip`, note: "第二个来源" }] })]);
    const env = { HOME: join(scratch, "no-such-home"), ZCODE_PROJECT_DIR: "/projects/命令行" };
    hits.length = 0;
    const home = await runCli(["home", "alpha"], env);
    assert.equal(home.status, 3);
    assert.equal(home.stdout, "");
    assert.match(home.stderr, /还没装到这个项目里/);
    assert.match(home.stderr, /zc_dep_install alpha/);
    const sources = await runCli(["sources", "alpha"], env);
    assert.equal(sources.status, 0);
    assert.match(sources.stdout, /sha256/);
    assert.match(sources.stdout, /--source <文件路径>/);
    assert.match(sources.stdout, /--url/, "sources 要告诉模型可以用 --url 挑快的镜像");
    const status = await runCli(["status"], env);
    assert.equal(status.status, 0);
    assert.deepEqual(JSON.parse(status.stdout), []);
    assert.equal(hits.length, 0, "home / sources / status 都不该下载");
    const usage = await runCli([], env);
    assert.equal(usage.status, 2);
    assert.equal((await runCli(["home", "nope"], env)).status, 1);
  });

  await test("命令行：sources py-data 列出 7 个 wheel、大小、sha256 和每个的来源", async () => {
    const pyData = realDeps.find((dep) => dep.id === "py-data");
    useDeps([pyData]);
    const env = { HOME: join(scratch, "no-such-home"), ZCODE_PROJECT_DIR: "/projects/py-data-sources" };
    hits.length = 0;
    const sources = await runCli(["sources", "py-data"], env);
    assert.equal(sources.status, 0, sources.stderr);
    for (const wheel of pyData.wheels) {
      assert.ok(sources.stdout.includes(wheel.file), `sources 里要列出 ${wheel.file}`);
      assert.ok(sources.stdout.includes(wheel.sha256), `${wheel.file} 的 sha256`);
      assert.ok(sources.stdout.includes(String(wheel.bytes)), `${wheel.file} 的大小`);
      for (const source of wheel.sources) assert.ok(sources.stdout.includes(source.url), `${wheel.file} 的来源 ${source.url}`);
    }
    assert.match(sources.stdout, /--source <目录>/, "要告诉模型 --source 可以给目录");
    assert.equal(hits.length, 0, "sources 不下载");
  });

  await test("命令行：sources py-pdf 列出 pypdf 的 wheel、大小、sha256 和两个来源", async () => {
    const pyPdf = realDeps.find((dep) => dep.id === "py-pdf");
    useDeps([pyPdf]);
    const env = { HOME: join(scratch, "no-such-home"), ZCODE_PROJECT_DIR: "/projects/py-pdf-sources" };
    hits.length = 0;
    const sources = await runCli(["sources", "py-pdf"], env);
    assert.equal(sources.status, 0, sources.stderr);
    assert.match(sources.stdout, /1 个 wheel/, "要说清这是 1 个 wheel 的固定清单");
    for (const wheel of pyPdf.wheels) {
      assert.ok(sources.stdout.includes(wheel.file), `sources 里要列出 ${wheel.file}`);
      assert.ok(sources.stdout.includes(wheel.sha256), `${wheel.file} 的 sha256`);
      assert.ok(sources.stdout.includes(String(wheel.bytes)), `${wheel.file} 的大小`);
      for (const source of wheel.sources) assert.ok(sources.stdout.includes(source.url), `${wheel.file} 的来源 ${source.url}`);
    }
    assert.match(sources.stdout, /zc_dep_install py-pdf --source <目录>/, "提示里要用包名 py-pdf");
    assert.equal(hits.length, 0, "sources 不下载");
  });

  await test("命令行：ensure 没装就装、装了直接给目录（同一行输出，方便 shell 取）", async () => {
    useDeps([pkg("alpha", { sources: [{ url: `${base}/good.zip`, note: "x" }] })]);
    const home = join(scratch, "cli-home");
    const env = { HOME: home, ZCODE_PROJECT_DIR: "/projects/命令行" };
    const first = await runCli(["ensure", "alpha"], env);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout.trim().split("\n").length, 1, "标准输出只有一行：目录");
    assert.ok(first.stdout.trim().endsWith("/deps/alpha"));
    assert.match(first.stderr, /校验通过/);
    const again = await runCli(["ensure", "alpha"], env);
    assert.equal(again.status, 0);
    assert.equal(again.stdout.trim(), first.stdout.trim());
    assert.equal(again.stderr, "");
    assert.equal((await runCli(["home", "alpha"], env)).stdout.trim(), first.stdout.trim());
    // 命令行也要能 --url 指定镜像（模型用 zc_dep_install jdk --url <地址> 走的就是这条路）。
    const mirror = await runCli(["ensure", "alpha", "--url", `${base}/mirror/`], { HOME: join(scratch, "cli-url-home"), ZCODE_PROJECT_DIR: "/projects/命令行-url" });
    assert.equal(mirror.status, 0, mirror.stderr);
    assert.match(mirror.stderr, /\/mirror\/alpha\.zip/);
  });

  // ── 5. shell 函数 ─────────────────────────────────────────────────────────
  await test("函数文件和 ~/.bashrc 那一段写对；第二次不改；函数名不以 _ 开头", () => {
    const home = join(scratch, "bash-home");
    mkdirSync(home);
    const first = prepareJavaTools({ home, log: quiet }).functions;
    assert.equal(first.bashrcChanged, true);
    const text = readFileSync(first.functions, "utf8");
    const names = [...text.matchAll(/^([A-Za-z_][\w]*)\(\) \{/gm)].map((match) => match[1]);
    for (const needed of ["zc_dep_dir", "zc_dep_ensure", "zc_dep_node", "zc_dep_install", "zc_dep_status", "zc_dep_sources", "zc_java_tool", "java", "javac", "jar", "keytool", "jshell", "kotlinc", "gradle"]) {
      assert.ok(names.includes(needed), `缺函数 ${needed}`);
    }
    assert.ok(names.every((name) => !name.startsWith("_")), `函数名不能以下划线开头（上游导出快照时会滤掉）：${names.join(" ")}`);
    assert.match(readFileSync(first.bashrc, "utf8"), /# zcode-android-java-tools[\s\S]*java-tools\.sh/);
    const second = prepareJavaTools({ home, log: quiet }).functions;
    assert.equal(second.bashrcChanged, false);
  });

  await test("java / javac：先确保这个项目装了 JDK，再把目录交给启动器；JDK 的 bin/ 里刷出 javac / jmod / jlink 三个链接", () => {
    const home = join(scratch, "bash-home");
    // 真实环境里 project-tools.sh 和 java-tools.sh 都由引擎启动时写好；这里补上前者（zc_project_cache 的来源）。
    prepareProjectTools({ home, log: quiet });
    const bin = join(scratch, "fake-bin");
    mkdirSync(bin, { recursive: true });
    // 假的启动器：把它拿到的环境和参数打出来。
    for (const tool of ["java", "javac", "jar", "keytool", "jshell"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\nprintf 'tool=%s home=%s args=%s\\n' \"$(basename \"$0\")\" \"$ZCODE_JDK_HOME\" \"$*\"\n");
      chmodSync(join(bin, tool), 0o755);
    }
    // 两个「安装库目录」：覆盖安装会换一个，链接要跟着换。
    const native1 = join(scratch, "native-1");
    const native2 = join(scratch, "native-2");
    for (const dir of [native1, native2]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "libzcjava.so"), "launcher");
    }
    const cache = join(scratch, "cache");
    const jdkDir = join(cache, "deps", "jdk");
    // 安装器给的「装好了的 JDK」：bin/ 要在（java-tools 每次用之前会刷里面那三个链接）。
    const installerJdk = join(scratch, "installer-jdk");
    mkdirSync(join(installerJdk, "bin"), { recursive: true });
    // 1.6.5 装出来的 JDK：登记文件、bin/、libinstrument（Gradle 要用）。
    mkdirSync(join(jdkDir, "bin"), { recursive: true });
    mkdirSync(join(jdkDir, "lib"), { recursive: true });
    writeFileSync(join(jdkDir, ".zcode-dep.json"), "{}");
    writeFileSync(join(jdkDir, "lib", "libinstrument.so"), "instrument");
    writeFileSync(join(jdkDir, "lib", "libjdwp.so"), "jdwp");
    const run = (line, extra = {}) =>
      spawnSync("bash", ["-c", `. ${join(home, ".zcode", "project-tools.sh")}; . ${join(home, ".zcode", "java-tools.sh")}; zc_project_cache() { printf '%s\\n' '${cache}'; }; ${line}`], {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ZCODE_NATIVE_DIR: native1, ...extra },
      });
    const java = run("java -version");
    assert.equal(java.status, 0, java.stderr);
    assert.equal(java.stdout, `tool=java home=${cache}/deps/jdk args=-version\n`);
    assert.equal(run("javac -encoding UTF-8 Hello.java").stdout, `tool=javac home=${cache}/deps/jdk args=-encoding UTF-8 Hello.java\n`);
    assert.equal(run("keytool -list").stdout, `tool=keytool home=${cache}/deps/jdk args=-list\n`);
    // 1.6.5：JDK 目录 bin/ 里这三个名字是指向安装库目录启动器的链接（安卓插件直接执行它们）。
    for (const tool of ["javac", "jmod", "jlink"]) {
      assert.equal(readlinkSync(join(jdkDir, "bin", tool)), join(native1, "libzcjava.so"), `${tool} 的链接`);
    }
    // 覆盖安装换了安装库目录：下次用之前链接跟着重指。
    run("java -version", { ZCODE_NATIVE_DIR: native2 });
    for (const tool of ["javac", "jmod", "jlink"]) {
      assert.equal(readlinkSync(join(jdkDir, "bin", tool)), join(native2, "libzcjava.so"), `换目录后 ${tool} 的链接要重指`);
    }
    // JDK 目录里没有 bin/（装坏了）：说清楚，不瞎建目录。
    const brokenJdk = join(cache, "deps", "broken-jdk");
    mkdirSync(join(brokenJdk, "lib"), { recursive: true });
    writeFileSync(join(brokenJdk, ".zcode-dep.json"), "{}");
    writeFileSync(join(brokenJdk, "lib", "libinstrument.so"), "instrument");
    writeFileSync(join(brokenJdk, "lib", "libjdwp.so"), "jdwp");
    const broken = run(`mv '${jdkDir}' '${jdkDir}.saved'; mv '${brokenJdk}' '${jdkDir}'; java -version; rc=$?; mv '${jdkDir}' '${brokenJdk}'; mv '${jdkDir}.saved' '${jdkDir}'; exit $rc`);
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /JDK 里没有 bin\//);
    // 1.6.4 装的 JDK 少了 lib/libinstrument.so：zc_dep_ensure 不能走快路，要交给安装器补。
    const instrument = join(jdkDir, "lib", "libinstrument.so");
    const savedInstrument = join(scratch, "instrument.saved");
    renameSync(instrument, savedInstrument);
    const repaired = run(`zc_dep_node() { echo "asked:$*" >&2; printf "%s\\n" "${installerJdk}"; }; java X`);
    assert.equal(repaired.stderr, "asked:ensure jdk\n", "缺 libinstrument 时要问安装器");
    assert.equal(repaired.stdout, `tool=java home=${installerJdk} args=X\n`);
    renameSync(savedInstrument, instrument);
    // 两个补库都在的时候走快路，不问安装器。
    const fast = run("java X");
    assert.equal(fast.stderr, "");
    assert.equal(fast.stdout, `tool=java home=${cache}/deps/jdk args=X\n`);
    // 只缺 JDWP 时同样交给安装器，不能因为 instrument 已存在就走快路。
    const jdwpFile = join(jdkDir, "lib", "libjdwp.so");
    const savedJdwp = join(scratch, "jdwp.saved");
    renameSync(jdwpFile, savedJdwp);
    const repairedJdwp = run(`zc_dep_node() { echo "asked:$*" >&2; printf "%s\\n" "${installerJdk}"; }; java X`);
    assert.equal(repairedJdwp.stderr, "asked:ensure jdk\n", "缺 libjdwp 时要问安装器");
    assert.equal(repairedJdwp.stdout, `tool=java home=${installerJdk} args=X\n`);
    renameSync(savedJdwp, jdwpFile);
    // 没装：zc_dep_ensure 去问安装器（这里换成桩，记下被问了几次）。
    rmSync(join(cache, "deps", "jdk"), { recursive: true, force: true });
    const asked = run(`zc_dep_node() { echo "asked:$*" >&2; printf "%s\\n" "${installerJdk}"; }; java X`);
    assert.equal(asked.stdout, `tool=java home=${installerJdk} args=X\n`);
    assert.equal(asked.stderr, "asked:ensure jdk\n");
    // 安装器失败：不启动 java，退出码原样带回。
    const failed = run('zc_dep_node() { echo "装不上" >&2; return 4; }; java X');
    assert.equal(failed.status, 4);
    assert.equal(failed.stdout, "");
    // PATH 上没有启动器：说清楚。用一个空目录当 PATH（系统自带的 /usr/bin/java 在 mac 上是个会报错的壳，
    // 不排掉的话测不到「没有启动器」这一支）。目录和登记文件在 JS 里先建好，函数里只用 bash 内建命令。
    const emptyBin = join(scratch, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    mkdirSync(join(scratch, "cache", "deps", "jdk", "bin"), { recursive: true });
    writeFileSync(join(scratch, "cache", "deps", "jdk", ".zcode-dep.json"), "{}");
    // PATH 空着的时候 node 自己也找不到 bash，所以这里用绝对路径起 bash。
    const missing = spawnSync("/bin/bash", ["-c", `. ${join(home, ".zcode", "java-tools.sh")}; zc_project_cache() { printf '%s\\n' '${join(scratch, "cache")}'; }; java -version`], {
      encoding: "utf8",
      env: { PATH: emptyBin, HOME: home },
    });
    assert.equal(missing.status, 127);
    assert.match(missing.stderr, /没有 Java 的启动器/);
    // 不在工具环境里：zc_dep_node 自己说明。
    const outside = run('zc_project_cache() { printf "%s\\n" "/nope"; }; unset ZCODE_ENGINE_DIR; zc_dep_ensure jdk');
    assert.equal(outside.status, 127);
    assert.match(outside.stderr, /不在这个 App 的工具环境里/);
  });
  await test("kotlinc / gradle：走 java -cp；Gradle 传 SDK 和 aapt2 位置、放改道脚本；内存参数交给 Gradle，堆由启动器按预算定", () => {
    const home = join(scratch, "bash-home");
    const bin = join(scratch, "fake-bin");
    const cache = join(scratch, "cache");
    const nativeDir = join(scratch, "native-1");
    for (const id of ["jdk", "kotlin", "gradle", "android-sdk"]) {
      mkdirSync(join(cache, "deps", id), { recursive: true });
      writeFileSync(join(cache, "deps", id, ".zcode-dep.json"), "{}");
    }
    mkdirSync(join(cache, "deps", "jdk", "bin"), { recursive: true });
    mkdirSync(join(cache, "deps", "jdk", "lib"), { recursive: true });
    mkdirSync(join(cache, "deps", "gradle", "lib"), { recursive: true });
    writeFileSync(join(cache, "deps", "jdk", "lib", "libinstrument.so"), "instrument");
    writeFileSync(join(cache, "deps", "jdk", "lib", "libjdwp.so"), "jdwp");
    writeFileSync(join(cache, "deps", "gradle", "lib", "gradle-launcher-9.9.3.jar"), "jar");
    writeFileSync(join(cache, "deps", "android-sdk", "aapt2"), "aapt2");
    writeFileSync(bin + "/java", '#!/bin/sh\nprintf "tool=java jdk=%s gradle_home=%s android_home=%s sdk_root=%s xmx=%s args=%s\\n" "$ZCODE_JDK_HOME" "$GRADLE_USER_HOME" "$ANDROID_HOME" "$ANDROID_SDK_ROOT" "$ZCODE_JAVA_XMX" "$*"\n');
    chmodSync(join(bin, "java"), 0o755);
    // gradle 的 SDK 包每次都问安装器（链接要核对）；这里用桩给目录，顺便记下被问了什么。
    const askedFile = join(scratch, "asked-sdk.txt");
    const run = (line, extra = {}) =>
      spawnSync("bash", ["-c", `. ${join(home, ".zcode", "java-tools.sh")}; zc_project_cache() { printf '%s\\n' '${cache}'; }; zc_dep_node() { printf '%s\\n' "$*" >> '${askedFile}'; if [ "$1" = ensure ] && [ "$2" = android-sdk ]; then printf '%s\\n' '${cache}/deps/android-sdk'; return 0; fi; printf '%s\\n' "/from/installer"; }; ${line}`], {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ZCODE_NATIVE_DIR: nativeDir, ZCODE_ENGINE_DIR: engineDir, ...extra },
      });
    const kotlin = run("kotlinc hello.kt -d out");
    assert.equal(kotlin.status, 0, kotlin.stderr);
    assert.equal(kotlin.stdout, `tool=java jdk=${cache}/deps/jdk gradle_home= android_home= sdk_root= xmx= args=-Xmx1024m -cp ${cache}/deps/kotlin/lib/* org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -kotlin-home ${cache}/deps/kotlin hello.kt -d out\n`);
    const gradle = run("gradle build --offline");
    assert.equal(gradle.status, 0, gradle.stderr);
    // 每次都用安装器核对 SDK 骨架的两个链接（覆盖安装后会断）。
    assert.equal(readFileSync(askedFile, "utf8").trim(), "ensure android-sdk");
    const line = gradle.stdout.trim();
    assert.match(line, /gradle_home=.*\/cache\/gradle-home/, line);
    assert.match(line, new RegExp(`android_home=${cache}/deps/android-sdk`), line);
    assert.match(line, new RegExp(`sdk_root=${cache}/deps/android-sdk`), line);
    assert.equal(/xmx=(\S+)/.exec(line)[1], "auto", "堆交给启动器按预算定：ZCODE_JAVA_XMX=auto");
    assert.doesNotMatch(line, /-Xmx/, "gradle 自己不再写死 -Xmx（交给启动器按预算定）");
    for (const needed of [
      // 真正编工程的是 Gradle 另起的那个 java（Gradle 9 即使 --no-daemon 也另起「单次守护进程」），它的参数只能走
      // org.gradle.jvmargs。不告诉它就是 Gradle 的默认值：堆 512MB，从头编 Kotlin + Compose 工程时打包那一步内存不够
      // （2026-12-11 平板实测 OutOfMemoryError）。里面不写堆：那个 java 没带 -Xmx，启动器才会按预算给它定。
      "-Dorg.gradle.jvmargs=-XX:MaxMetaspaceSize=512m",
      `-cp ${cache}/deps/gradle/lib/gradle-launcher-9.9.3.jar`,
      "org.gradle.launcher.GradleMain",
      "--no-daemon",
      "--no-watch-fs",
      "--max-workers=2",
      "-Pkotlin.compiler.execution.strategy=in-process",
      `-Pandroid.aapt2FromMavenOverride=${cache}/deps/android-sdk/aapt2`,
      "-Pandroid.builder.sdkDownload=false",
      "build --offline",
    ]) {
      assert.ok(line.includes(needed), `gradle 的参数里缺 ${needed}：${line}`);
    }
    assert.doesNotMatch(line, /-Dorg\.gradle\.jvmargs=\S*-Xm[xs]/, "org.gradle.jvmargs 里不写堆：写了启动器就照它来，不再按预算定");
    assert.doesNotMatch(line, /java -XX:MaxMetaspaceSize=512m -cp /, "元空间要写给干活的那个 java（-Dorg.gradle.jvmargs），不是只写给启动的这个");
    // 改道脚本：每个项目一份，放在这个项目的 Gradle 缓存里；内容是引擎包里那份（阿里云镜像）。
    const init = join(cache, "gradle-home", "init.d", "zcode-mirrors.gradle");
    assert.ok(existsSync(init), "没有放改道脚本");
    const mirrors = readFileSync(init, "utf8");
    assert.match(mirrors, /^\/\/ zcode-mirrors v1$/m);
    for (const url of ["maven.aliyun.com/repository/google", "maven.aliyun.com/repository/public", "maven.aliyun.com/repository/gradle-plugin"]) {
      assert.ok(mirrors.includes(url), `改道脚本里缺 ${url}`);
    }
    assert.equal(mirrors, readFileSync(join(engineDir, "build-tools", "gradle-mirrors.gradle"), "utf8"), "放的就是引擎包里那份");
    // 用户改过（标记还在）：不覆盖。
    writeFileSync(init, "// zcode-mirrors v1\n// 我自己改的\n");
    const again = run("gradle build");
    assert.equal(again.status, 0, again.stderr);
    assert.match(readFileSync(init, "utf8"), /我自己改的/);
    // 引擎包里没有改道脚本、项目里也还没有：gradle 直接拒绝（不然会卡在谷歌的仓库上）。
    // （项目里已经有一份的话照常用——Gradle 读的是项目里那份，引擎包少了不影响这次构建。）
    rmSync(init, { force: true });
    const noEngine = join(scratch, "no-engine");
    mkdirSync(noEngine, { recursive: true });
    const missing = run("gradle build", { ZCODE_ENGINE_DIR: noEngine });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /改道镜像的脚本/);
  });

  // ── 6. 打包和接线 ─────────────────────────────────────────────────────────
  await test("引擎包里有这两个文件，main.mjs 会调到；安装器给启动器建链接", () => {
    for (const file of ["java-tools.mjs", "project-deps.mjs", "project-tools.mjs"]) assert.ok(existsSync(join(engineDir, file)), `engine/${file} 不在`);
    assert.ok(existsSync(join(engineDir, "deps", "termux-deb.mjs")), "engine/deps/termux-deb.mjs 不在（JDK 的转换）");
    const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    for (const file of ["java-tools.mjs", "project-deps.mjs"]) assert.match(build, new RegExp(`"${file}"\\), join\\(stageDir, "${file}"\\)`), `build-engine.mjs 没有把 ${file} 打进引擎包`);
    assert.match(build, /join\(engineDir, "deps"\), join\(stageDir, "deps"\)/, "build-engine.mjs 没有把 engine/deps 打进引擎包");
    const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
    assert.match(main, /prepareJavaTools\(\{ home, log \}\)/);
    const installer = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "EngineInstaller.kt"), "utf8");
    for (const tool of ["java", "javac", "jar", "keytool", "jshell"]) assert.match(installer, new RegExp(`"${tool}" to "libzcjava\\.so"`), `EngineInstaller 没有给 ${tool} 建链接`);
    prepareProjectTools({ home: join(scratch, "x"), log: quiet });
  });

  console.log(`ok：${passed} 组全部通过`);
} finally {
  // fetch 会留着 keep-alive 连接，只 close() 会一直等它们断掉（测试就卡在这儿了）。
  server.closeAllConnections?.();
  server.close();
  DEPS.length = 0;
  DEPS.push(...realDeps);
  rmSync(scratch, { recursive: true, force: true });
}
function readMarker(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, ".zcode-dep.json"), "utf8"));
  } catch {
    return null;
  }
}
