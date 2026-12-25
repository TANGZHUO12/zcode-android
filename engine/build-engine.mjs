#!/usr/bin/env node
// 组装 zcode-P26 的引擎包（engine.zip）。
//
//   node engine/build-engine.mjs            构建 ZCode 并打包
//   node engine/build-engine.mjs --skip-build 只打包，复用已有的构建产物
//
// 产物在 engine/out/：engine.zip、engine.sha256、engine-version.txt。安卓工程把它们当作 assets 打进 APK，
// App 启动时解压到 files/engine/<版本>/。
//
// 引擎包的内容（都来自 upstream/ZCode 的构建产物，外加本目录的两个脚本）：
//   server/         ZCode 服务端（packages/server 的 tsup 产物），提供界面要用的全部后端服务
//   node_modules/   服务端运行需要的外部依赖（与官方命令行发行包同一份清单）
//   agent/          ZCode 智能体（zcode.cjs，桌面版同款的压缩构建）及其内置服务商配置
//   main.mjs        引擎入口：配置并启动服务端
//   android-env.cjs 预载脚本：修正安卓进程里被 Node 忽略的环境变量；把下面的护栏装进智能体进程
//   file-guard.cjs  文件访问护栏：装在每个智能体进程里，「仅 Download 文件夹」那一档生效；启动 shell 之前先过一遍命令底线
//   hardline.cjs     命令底线：少数几类灾难性的命令永远不跑（两种范围档位下都装）
//   browser-bridge.mjs  内置浏览器的桥：回环 socket + 把工具登记进 ZCode 配置（最简可用的一档）
//   browser-mcp.mjs    内置浏览器的工具服务：一个 stdio 的 MCP 服务器，十七个工具
//   diag.mjs           沙箱自检（只在诊断包里跑：秘密目录 files/run/private/diag.flag 存在时）
//   build-tools.mjs    「在这台手机上编安卓 App」的启动准备：shell 函数、签名密钥
//   build-tools/       同上的命令行（cli.mjs、apkzip.mjs、signing-key.mjs、scaffold.mjs）
//   builtin-skills.mjs             内置技能的安装：把 skills/ 下的每一份装到用户的技能目录
//   documents/                     文档读取（MCP 服务 read_document）：docx/xlsx/pptx/pdf/rtf/odt/epub + GBK 文本
//   git-core/ + git-tools.mjs     真 git（1.6.2）：git 自带的脚本和模板、我们写的 https 远端助手、启动时的准备和升级迁移
//                                  （到 1.6.1 用的那套 isomorphic-git 九个 git_* 工具已经退役）
//   npm/ + npm-tools.mjs           pnpm 的薄封装、原生包闸门，和模型命令里的 pnpm 函数
//   sql-cli.mjs + sql-tools.mjs   sqlite3 命令（1.6.4）：模型命令里的 sqlite3 函数，和用 Node 内置 SQLite 的那个小命令行
//   python-bridge.mjs             内置 Python 的桥：MCP 工具 python_run ↔ :python 进程（Python 本身在 APK 里）
//   python-mcp.mjs                python_run 的 MCP 工具服务
//   media-paths.mjs               媒体工具的路径参数表：桥（media-bridge.mjs）和工具服务（media-mcp.mjs）共用，两头都 import 它，少了引擎起不来
//   vendor/                        第三方的单文件：pnpm 本体（vendor/pnpm）、写文档和算公式的库（vendor/office）
//   cmake-tools.mjs                CMake / CTest / Ninja 的 shell 函数（1.7.6；资源和工具链在 assets/cmake-runtime.zip）
//   bashrc.mjs                     ~/.bashrc 里由引擎维护的那几段（build-tools 和 npm-tools 共用）
//   allowlist.mjs                  免确认清单：引擎自带的 MCP 工具里哪些不用每次点「允许」（浏览器、文档两个登记模块和 git-tools.mjs 共用）
//   zcode-config.mjs               ZCode 配置的读写：读不懂时绝不覆盖（浏览器、Python、文档、无线调试四个登记模块共用）
//   cli/                           外置 CLI 工具：管理接口（http.mjs）、共用逻辑、stdio 的工具服务（agent-server.mjs）、随行技能（cli/skills/）
//                                  cli/r-include/ 是 R 4.5.1 的头文件（tools/build-glibc-include.py 生成）
//   vault/                         密码箱（1.7.4）：引擎里的网关（只连界面进程的抽象套接字 zcode_vault）、登记和 stdio 工具服务（只有存 / 列 / 删，没有读密码的入口）
//   cli-tools.mjs                  模型命令里的 libtv / python / ffmpeg / zc_cli shell 函数
//   cli-certs/cacert.pem           外置工具做 HTTPS 证书校验用的公共 CA 根证书包（tools/fetch-ca-bundle.mjs）
//   glibc/ + glibc<编号>/           glibc 2.31 和多套更新的运行库（官方 Linux 版的命令行工具按清单的 glibc 字段选一套，
//                                  tools/fetch-glibc.py + tools/fetch-glibc-sets.py）
//   glibc-include/                 外置工具 cc 编纯 C 库用的 glibc 2.31 / 2.41 两套头（tar.xz，设备上解压）和 R 头清单
//                                  （tools/build-glibc-include.py 生成，出包前 --check）
//   skills/<名字>/SKILL.md         内置技能的正文，十五份（见 builtin-skills.mjs）
//
// 另外还产出两份 assets：一份工具包 build-tools.zip（+ build-tools.sha256），App 启动时解压到
// files/build-tools/<版本>/：d8、apksigner（已转成 dex 的 jar）、android.jar。ECJ 从 1.6.0 起不再带（编 Java 用项目 JDK，A75）。
// 内容在 android/prebuilts/build-tools/ 里，由 tools/fetch-build-tools.py 生成。aapt2 不在其中——它是要执行的程序，
// 以 libaapt2.so 的名字和它的共享库一起放在 android/prebuilts/jniLibs/。
// 另一份是 Go 的标准库源码 go.zip（+ go.sha256），解压到 files/go/<版本>/；由 tools/fetch-go-toolchain.py 生成，
// 要执行的六个程序（go、gofmt、compile、link、asm、vet）同样以 lib*.so 的名字在 android/prebuilts/jniLibs/ 里。
//
// 不含网页界面（界面是原生的）和终端界面运行库（只支持桌面系统）。
//
// upstream/ 不进仓库；我们对上游源码的少量改动放在 engine/patches/ 里，构建前自动打上（幂等：已打过就跳过）。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { chmod, cp as fsCp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import assert from "node:assert";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyPnpmVendor } from "../tools/fetch-pnpm.mjs";
import { verifyEsbuildBinary } from "../tools/fetch-esbuild.mjs";
import { verifyCaBundle } from "../tools/fetch-ca-bundle.mjs";

// 递归复制时统一排除 Python 字节码缓存：开发机测试产生的 __pycache__/*.pyc 不属于引擎源码或运行资产。
// 防呆检查仍保留在暂存区与 zip 两层；这里从复制入口避免缓存先入包再被拦截。
const cp = (source, destination, options = {}) => fsCp(source, destination, {
  ...options,
  ...(options.recursive ? {
    filter: (path) => (!options.filter || options.filter(path)) &&
      !/(^|\/)__pycache__(\/|$)/.test(path) && !/\.py[co]$/.test(path),
  } : {}),
});

const engineDir = resolve(import.meta.dirname);
// 已知的 glibc 套编号表只有 guard-rules.cjs 里那一份（和 tools/native/cli-policy.h 同一组，测试钉着一样）：
// 出包时按它把每一套 engine/glibc<编号> 都拷进去；删掉表里一项就不用再拷它。
const { GLIBC_SET_IDS } = createRequire(import.meta.url)("./guard-rules.cjs");
const projectRoot = resolve(engineDir, "..");
const upstream = join(projectRoot, "upstream", "ZCode");
const outDir = join(engineDir, "out");
// 暂存目录不能放在 out/ 里：out/ 整个目录会作为安卓 assets 打进 APK。
const stageDir = join(engineDir, ".build", "stage");
const logsDir = join(engineDir, "logs");

const skipBuild = process.argv.includes("--skip-build");

function log(message) {
  console.log(`[zcode-p26:engine] ${message}`);
}

function run(command, args, options = {}) {
  log(`${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd: upstream, stdio: "inherit", ...options });
  if (result.error) throw new Error(`${command} failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
}

/**
 * 打上 engine/patches/*.patch（对上上游源码的少量改动：工具清单稳定化等）。
 * 幂等：已经打过的补丁用 `git apply --reverse --check` 认出来、跳过；两边都对不上就报错，不带着半套改动去构建。
 */
async function applyUpstreamPatches() {
  const dir = join(engineDir, "patches");
  if (!(await exists(dir))) return;
  const patches = (await readdir(dir)).filter((name) => name.endsWith(".patch")).sort();
  for (const name of patches) {
    const file = join(dir, name);
    const check = spawnSync("git", ["apply", "--check", file], { cwd: upstream, encoding: "utf8" });
    if (check.status === 0) {
      const applied = spawnSync("git", ["apply", file], { cwd: upstream, stdio: "inherit" });
      if (applied.status !== 0) throw new Error(`补丁 ${name} 打不上`);
      log(`applied upstream patch ${name}`);
      continue;
    }
    const reverse = spawnSync("git", ["apply", "--reverse", "--check", file], { cwd: upstream, encoding: "utf8" });
    if (reverse.status === 0) {
      log(`upstream patch ${name} already applied`);
      continue;
    }
    throw new Error(`补丁 ${name} 既打不上、也不像是已经打过——上游代码可能变了，先看 ${file}\n${check.stderr || ""}`);
  }
}

async function buildZCode() {
  if (skipBuild) {
    log("skipping the ZCode build; reusing existing outputs");
    return;
  }
  // 智能体：先把它依赖的各个包编译出来，再用桌面版模式打一个压缩的单文件（保留函数名）。
  run("pnpm", ["--filter", "@zcode/cli...", "build"]);
  run("pnpm", ["--filter", "@zcode/cli", "build:desktop-agent"]);
  // 服务端。包里的 build 脚本还会额外构建远程部署用的单文件，这里不需要。
  await rm(join(upstream, "packages", "server", "dist"), { force: true, recursive: true });
  run("pnpm", ["--filter", "@zcode/server", "exec", "tsup"]);
}

async function exists(path) {
  return await stat(path).then(() => true, () => false);
}

async function assertFile(file, label) {
  if (!(await exists(file))) throw new Error(`缺少 ${label}：${file}`);
}

/** 确定性的 zip：固定时间戳与顺序，同样的内容每次得到同样的包。带 __pycache__ / .pyc / .pyo 的一律拒绝打包。 */
function zipDirectory(source, out) {
  const script = `
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
bad = []
for root, dirs, files in os.walk(stage):
    for d in dirs:
        if d == "__pycache__":
            bad.append(os.path.relpath(os.path.join(root, d), stage))
    for name in files:
        if name.endswith((".pyc", ".pyo")):
            bad.append(os.path.relpath(os.path.join(root, name), stage))
if bad:
    raise SystemExit("拒绝打包：目录里混进了 __pycache__ / .pyc / .pyo：" + ", ".join(sorted(bad)[:20]))
names = []
for root, dirs, files in os.walk(stage):
    dirs.sort()
    for name in sorted(files):
        path = os.path.join(root, name)
        names.append((path, os.path.relpath(path, stage)))
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for path, rel in names:
        mode = 0o755 if os.access(path, os.X_OK) else 0o644
        info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
        info.external_attr = (mode & 0xFFFF) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        with open(path, "rb") as f:
            z.writestr(info, f.read())
`;
  const result = spawnSync("python3", ["-I", "-c", script, source, out], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`zip failed: ${source}`);
  return out;
}

// 外置 Pandoc 的 usr/bin/pandoc 二进制里钉死的 GHC 单元标识（213,067,440 字节）：用它在 ≥50 MiB 的大文件里扫一遍，
// 防止有人把外置下载的 pandoc 二进制改个名塞进引擎包。Pandoc 只能由用户在「设置 → CLI」按需下载安装，不进 APK。
const PANDOC_BINARY_UNIT_MARKER = Buffer.from("pandoc-3.1.11.1-74KDmySQTlhLhFyCT0PheZ", "utf8");
const MAX_SUPPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SUPPORT_TOTAL_BYTES = 8 * 1024 * 1024;

/** engine.zip 暂存目录的内容防呆（在 zipDirectory 之前跑）：防 __pycache__/pyc、.deb、pandoc 二进制混入，防 pandoc-support 变成二进制载荷目录。 */
async function assertEngineStageClean(stageDir) {
  const problems = [];
  let supportBytes = 0;
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(stageDir, full).split("\\").join("/");
      if (entry.isDirectory()) {
        if (entry.name === "__pycache__") problems.push(`暂存目录里有 __pycache__：${rel}`);
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".pyc") || entry.name.endsWith(".pyo")) problems.push(`暂存目录里有 Python 字节码缓存：${rel}`);
      if (entry.name.endsWith(".deb")) problems.push(`引擎包不该带 .deb 安装包（外置工具在设备上下载）：${rel}`);
      if (rel.startsWith("sources/")) problems.push(`引擎包不该带仓库根 sources/ 目录内容：${rel}`);
      if (rel.endsWith("/bin/pandoc") || entry.name.toLowerCase() === "pandoc") {
        problems.push(`引擎包里发现了 pandoc 可执行文件（213MB 外置二进制不得随包分发）：${rel}`);
      }
      if (rel.startsWith("cli/pandoc-support/")) {
        const data = await readFile(full);
        supportBytes += data.length;
        if (data.length > MAX_SUPPORT_FILE_BYTES) problems.push(`pandoc-support 附件单个文件超 2 MiB（疑似混入二进制）：${rel}（${data.length} 字节）`);
        if (data.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) problems.push(`pandoc-support 附件里出现 ELF 二进制：${rel}`);
        if (entry.name.endsWith(".so") || entry.name.includes(".so.")) problems.push(`pandoc-support 附件里出现共享库文件：${rel}`);
      }
      if ((await stat(full)).size >= 50 * 1024 * 1024) {
        const data = await readFile(full);
        if (data.includes(PANDOC_BINARY_UNIT_MARKER)) problems.push(`大文件内含 Pandoc 二进制单元标识，禁止打入引擎包：${rel}`);
      }
    }
  };
  await walk(stageDir);
  if (supportBytes > MAX_SUPPORT_TOTAL_BYTES) problems.push(`pandoc-support 附件总体积超 8 MiB（${supportBytes} 字节），疑似混入外置二进制载荷`);
  if (problems.length > 0) throw new Error(`引擎包内容防呆检查不通过，拒绝打包：\n  ${problems.join("\n  ")}`);
}

/** 「在手机上编安卓 App」的工具包：android/prebuilts/build-tools/ → engine/out/build-tools.zip + .sha256。 */
async function packBuildTools() {
  const source = join(projectRoot, "android", "prebuilts", "build-tools");
  await assertFile(join(source, "jars", "d8.jar"), "在手机上编安卓 App 的工具包（先跑 tools/fetch-build-tools.py）");
  const manifest = join(source, "MANIFEST.sha256");
  await assertFile(manifest, "工具包的校验清单（先跑 tools/fetch-build-tools.py）");
  // 先核对清单：工具包里的 jar 是会被系统直接加载的，不能有一份和记录对不上的。
  for (const line of (await readFile(manifest, "utf8")).split("\n").filter(Boolean)) {
    const [expected, ...rest] = line.split(/\s+/);
    const rel = rest.join(" ");
    const actual = createHash("sha256").update(await readFile(join(source, rel))).digest("hex");
    assert.equal(actual, expected, `工具包里的 ${rel} 和 MANIFEST.sha256 对不上`);
  }
  const out = zipDirectory(source, join(outDir, "build-tools.zip"));
  const sha256 = createHash("sha256").update(await readFile(out)).digest("hex");
  await writeFile(join(outDir, "build-tools.sha256"), `${sha256}\n`);
  log(`build-tools.zip: ${((await stat(out)).size / 1e6).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}`);
}

/**
 * Go 工具链的标准库源码（1.5.9）：android/prebuilts/go/go-src.zip → engine/out/go.zip + .sha256，同样作为 assets 打进 APK，
 * App 首次启动时解到 files/go/<版本>/（GoToolchain.kt）。要执行的六个程序不在这里，它们以 lib*.so 的名字在安装库目录里。
 * 源码包由 tools/fetch-go-toolchain.py 生成（固定时间戳的确定性 zip，所以版本目录不会因为重新打包而变）；
 * 这里只核对它和 SOURCES.txt 里记的校验值一致——go 命令会直接读这些源码去编，不能有一份和记录对不上的。
 */
async function packGo() {
  const source = join(projectRoot, "android", "prebuilts", "go");
  const zip = join(source, "go-src.zip");
  await assertFile(zip, "Go 工具链的源码包（先跑 tools/fetch-go-toolchain.py）");
  const recorded = (await readFile(join(source, "SOURCES.txt"), "utf8")).split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([sum, rel]) => sum?.length === 64 && rel === "go/go-src.zip")?.[0];
  assert.ok(recorded, "SOURCES.txt 里没有记 go/go-src.zip 的校验值（先跑 tools/fetch-go-toolchain.py）");
  const actual = createHash("sha256").update(await readFile(zip)).digest("hex");
  assert.equal(actual, recorded, "go/go-src.zip 和 SOURCES.txt 里记的校验值对不上");
  await cp(zip, join(outDir, "go.zip"));
  await writeFile(join(outDir, "go.sha256"), `${actual}\n`);
  log(`go.zip: ${((await stat(zip)).size / 1e6).toFixed(1)} MB  sha256 ${actual.slice(0, 16)}`);
}

/**
 * CMake 运行时资产（1.7.6）：android/prebuilts/cmake/ → engine/out/cmake-runtime.zip + .sha256，作为 assets 打进 APK，
 * App 首次启动时解到 files/cmake/<版本>/（CmakeToolchain.kt）。内容：share/cmake-4.5、share/zcode-cmake、
 * doc/cmake-4.5 与许可。打包和校验共用 tools/pack-cmake-runtime.py。
 * 顺序硬约束：默认写模式先核固定清单 android/prebuilts/cmake-manifest.sha256 与当前资产源一致（缺失/不一致直接失败），
 * 绝不覆写清单；随后只读 --check 复核 zip/.sha256/清单/资产源。清单只能由维护者显式跑
 * python3 -I tools/pack-cmake-runtime.py --update-manifest 更新。这里放在 buildZCode 之前 fail-fast。
 */
async function packCmakeRuntime() {
  const script = join(projectRoot, "tools", "pack-cmake-runtime.py");
  await assertFile(script, "CMake 运行时打包脚本");
  for (const extra of [[], ["--check"]]) {
    const result = spawnSync("python3", ["-I", script, ...extra], { cwd: projectRoot, stdio: "inherit" });
    if (result.status !== 0) {
      throw new Error(
        `CMake 运行时资产打包/核对失败（python3 -I tools/pack-cmake-runtime.py ${extra.join(" ")}）；`
        + "若资产源有意变更导致固定清单不一致，维护者需显式跑 python3 -I tools/pack-cmake-runtime.py --update-manifest",
      );
    }
  }
  const zip = join(outDir, "cmake-runtime.zip");
  const shaFile = join(outDir, "cmake-runtime.sha256");
  await assertFile(zip, "CMake 运行时资产包");
  await assertFile(shaFile, "CMake 运行时资产校验值");
  log(`cmake-runtime.zip: ${((await stat(zip)).size / 1e6).toFixed(1)} MB  sha256 ${(await readFile(shaFile, "utf8")).trim().slice(0, 16)}`);
}

/**
 * 内置 Poppler 运行时资产：android/prebuilts/poppler/（由固定源码归档验证后同步）→
 * engine/out/poppler-runtime.zip + .sha256 + .manifest.json（独立 assets，不进 engine.zip）。
 * engine/out 不进 Git，完整构建先在这里确定性重打。默认写模式先核 android/prebuilts/poppler-manifest.json
 * 与当前资产源/固定归档一致，绝不覆写固定清单；随后只读 --check + verify_poppler.py 完整核对。
 * 源码/归档/配置变更导致源指纹与清单不一致时，维护者更新路径是显式运行
 * python3 -I tools/pack-poppler-runtime.py --update-manifest（资产源未同步时先跑 sync-poppler-assets.py）。
 */
async function packPopplerRuntime() {
  const script = join(projectRoot, "tools", "pack-poppler-runtime.py");
  await assertFile(script, "Poppler 运行时打包脚本");
  for (const extra of [[], ["--check"]]) {
    const result = spawnSync("python3", ["-I", script, ...extra], { cwd: projectRoot, stdio: "inherit" });
    if (result.status !== 0) {
      throw new Error(
        `Poppler 运行时资产打包/核对失败（python3 -I tools/pack-poppler-runtime.py ${extra.join(" ")}；`
        + "固定清单不一致时维护者显式跑 --update-manifest，资产源未同步先跑 sync-poppler-assets.py）",
      );
    }
  }
  for (const name of ["poppler-runtime.zip", "poppler-runtime.sha256", "poppler-runtime.manifest.json"]) {
    await assertFile(join(outDir, name), `Poppler 运行时资产 ${name}`);
  }
  log(`poppler-runtime.zip: ${((await stat(join(outDir, "poppler-runtime.zip"))).size / 1e6).toFixed(2)} MB  sha256 ${(await readFile(join(outDir, "poppler-runtime.sha256"), "utf8")).trim().slice(0, 16)}`);
}

async function walkSizes(dir) {
  const sizes = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // 子目录的账要加进来，不能直接覆盖：以前用 Object.assign，同一个顶层目录下几个子目录互相顶掉，算出来的偏小。
      for (const [name, size] of Object.entries(await walkSizes(path))) sizes[name] = (sizes[name] || 0) + size;
    } else if (entry.isFile()) {
      const top = relative(stageDir, path).split("/")[0];
      sizes[top] = (sizes[top] || 0) + (await stat(path)).size;
    }
  }
  return sizes;
}

async function main() {
  await applyUpstreamPatches();
  // 自带的 esbuild 程序（打进 APK 的原生库目录，不在这个引擎包里；Vite、vitest 要用）：先核对一遍，
  // 省得构建到最后才发现对不上。tools/build-release.sh --no-engine 时不走这里，那个脚本里另有一步同样的核对。
  const esbuildProblem = await verifyEsbuildBinary();
  if (esbuildProblem) throw new Error(esbuildProblem);
  // 内置 YQ 程序（打进 APK 的原生库目录，不在这个引擎包里；yq 命令的真身 libyq.so）：先跑和
  // tools/build-yq.py --check 同样的前置检查，产物 / 哈希 / ELF 对不上就提前失败（不改上游补丁）。
  const yqCheck = spawnSync("python3", ["-I", join(projectRoot, "tools", "build-yq.py"), "--check"], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (yqCheck.error) throw new Error(`yq 前置检查运行失败：${yqCheck.error.message}`);
  if (yqCheck.status !== 0) {
    const detail = (yqCheck.stderr || yqCheck.stdout || "").trim();
    throw new Error(detail || `python3 -I tools/build-yq.py --check 退出码 ${yqCheck.status}`);
  }
  // 内置 Poppler（受控 bionic pdftotext / pdftoppm / pdfinfo）：engine/out 不进 Git，先从已核验的
  // android/prebuilts/poppler 确定性重打 zip，再核对固定源码/补丁/许可、ELF、接线与 wrapper 指纹。
  // 程序和数据都不放 engine.zip（真身在 jniLibs，资源是独立 asset）。
  await packPopplerRuntime();
  await packCmakeRuntime();
  const popplerCheck = spawnSync("python3", ["-I", join(projectRoot, "tools", "poppler", "verify_poppler.py")], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (popplerCheck.error) throw new Error(`Poppler 前置检查运行失败：${popplerCheck.error.message}`);
  if (popplerCheck.status !== 0) {
    const detail = (popplerCheck.stderr || popplerCheck.stdout || "").trim();
    throw new Error(detail || `python3 -I tools/poppler/verify_poppler.py 退出码 ${popplerCheck.status}`);
  }
  // 外置 CLI 工具用的公共 CA 证书包（engine/cli-certs/cacert.pem，tools/fetch-ca-bundle.mjs 生成）：同样先核对。
  const caProblem = await verifyCaBundle();
  if (caProblem) throw new Error(caProblem);
  await mkdir(outDir, { recursive: true });
  await mkdir(logsDir, { recursive: true });
  await buildZCode();

  const serverDist = join(upstream, "packages", "server", "dist");
  const cliDist = join(upstream, "apps", "zcode-cli", "packages", "cli", "dist");
  await assertFile(join(serverDist, "entry-http.js"), "服务端入口");
  await assertFile(join(cliDist, "zcode.cjs"), "智能体");
  await assertFile(join(cliDist, "provider", "zcode-builtin.json"), "智能体内置服务商配置");

  await rm(stageDir, { force: true, recursive: true });
  await mkdir(join(stageDir, "licenses"), { recursive: true });

  // 服务端。许可声明放在 licenses/ 下，不混在代码目录里。
  await cp(serverDist, join(stageDir, "server"), {
    recursive: true,
    filter: (source) => !source.endsWith("THIRD-PARTY-NOTICES.md"),
  });
  await cp(join(serverDist, "THIRD-PARTY-NOTICES.md"), join(stageDir, "licenses", "ZCode-server-THIRD-PARTY-NOTICES.md"));

  // 智能体。
  await mkdir(join(stageDir, "agent"), { recursive: true });
  await cp(join(cliDist, "zcode.cjs"), join(stageDir, "agent", "zcode.cjs"));
  await chmod(join(stageDir, "agent", "zcode.cjs"), 0o755);
  await cp(join(cliDist, "provider"), join(stageDir, "agent", "provider"), { recursive: true });
  await cp(join(cliDist, "THIRD-PARTY-NOTICES.md"), join(stageDir, "licenses", "ZCode-agent-THIRD-PARTY-NOTICES.md"));

  // 服务端运行需要的外部依赖：直接用官方发行脚本里的函数，清单与官方命令行发行包一致。
  const { copyRuntimeNodeModules } = await import(
    pathToFileURL(join(upstream, "scripts", "zcode-distribution", "assets.mjs")).href
  );
  await copyRuntimeNodeModules(stageDir);
  // 终端（1.5.8）：node-pty 的原生模块我们自己编（tools/build-node-pty.sh），放到它找得到的位置
  // （lib/utils.js 拼的目录名是 prebuilds/<platform>-<arch>，安卓上是 android-arm64）。
  const nodePtyNative = join(projectRoot, "engine", "node-pty", "android-arm64", "pty.node");
  await assertFile(nodePtyNative, "终端用的 pty.node（先跑 tools/build-node-pty.sh）");
  // 官方清单里 node-pty 只带桌面系统的预编译；我们这一份要覆盖进去，别的平台的原生模块不用带（省 10 多 MB）。
  const stagedNodePty = join(stageDir, "node_modules", "node-pty");
  if (await stat(stagedNodePty).then(s => s.isDirectory()).catch(() => false)) {
    await rm(join(stagedNodePty, "prebuilds"), { force: true, recursive: true });
    await mkdir(join(stagedNodePty, "prebuilds", "android-arm64"), { recursive: true });
    await cp(nodePtyNative, join(stagedNodePty, "prebuilds", "android-arm64", "pty.node"));
    // src / deps / third_party 是编译用的源码，运行时用不到。
    for (const extra of ["src", "deps", "third_party", "scripts", "binding.gyp"]) await rm(join(stagedNodePty, extra), { force: true, recursive: true });
  }
  // 官方清单还给智能体带了一份 playwright-core，只用于桌面版 Chrome 自动化，安卓上用不到。
  await rm(join(stageDir, "agent", "node_modules"), { force: true, recursive: true });

  // 本项目的脚本。**加新的引擎脚本/目录时，一定要在这里加一行拷进 stage**——2026-12-13 就踩过：
// main.mjs 打的是新的，但它 import 的 media-bridge.mjs / cli/ 没打进去，引擎启动时静默跳过那几个服务。
  await cp(join(engineDir, "main.mjs"), join(stageDir, "main.mjs"));
  await cp(join(engineDir, "android-env.cjs"), join(stageDir, "android-env.cjs"));
  await cp(join(engineDir, "file-guard.cjs"), join(stageDir, "file-guard.cjs"));
  // 命令底线：file-guard.cjs 在启动 shell 之前调用它（两种范围档位下都装）。少了它护栏照常，只是底线不拦，所以必须一起带上。
  await cp(join(engineDir, "hardline.cjs"), join(stageDir, "hardline.cjs"));
  await cp(join(engineDir, "browser-bridge.mjs"), join(stageDir, "browser-bridge.mjs"));
  await cp(join(engineDir, "browser-mcp.mjs"), join(stageDir, "browser-mcp.mjs"));
  // 内置 Python 的桥和工具服务（Python 本身在 APK 里，由 Chaquopy 加载；引擎这边只有这条通道）。
  await cp(join(engineDir, "python-bridge.mjs"), join(stageDir, "python-bridge.mjs"));
  await cp(join(engineDir, "python-mcp.mjs"), join(stageDir, "python-mcp.mjs"));
  // Python 子进程的入口（1.6.4）：由 App 执行的启动器带着护栏跑它。
  await cp(join(engineDir, "python-worker.py"), join(stageDir, "python-worker.py"));
  await cp(join(engineDir, "python-debug-worker.py"), join(stageDir, "python-debug-worker.py"));
  // 受控 PDB / JDB（1.7.7）：公共运行时/schema/目标/会话/助手/代理公共模块与 :engine broker。
  await cp(join(engineDir, "debug-runtime.mjs"), join(stageDir, "debug-runtime.mjs"));
  await cp(join(engineDir, "debug-mcp.mjs"), join(stageDir, "debug-mcp.mjs"));
  await cp(join(engineDir, "debug-session.mjs"), join(stageDir, "debug-session.mjs"));
  await cp(join(engineDir, "debug-target.mjs"), join(stageDir, "debug-target.mjs"));
  await cp(join(engineDir, "debug-helpers.mjs"), join(stageDir, "debug-helpers.mjs"));
  await cp(join(engineDir, "debug-broker.mjs"), join(stageDir, "debug-broker.mjs"));
  // 媒体（1.6.6）：桥 + 17 个工具（15 个处理工具 + media_status / media_cancel）的 MCP 服务。真正干活的是 App 里的 :media 进程，这里只有通道和工具说明。
  await cp(join(engineDir, "media-bridge.mjs"), join(stageDir, "media-bridge.mjs"));
  await cp(join(engineDir, "media-mcp.mjs"), join(stageDir, "media-mcp.mjs"));
  await cp(join(engineDir, "media-paths.mjs"), join(stageDir, "media-paths.mjs")); // 两头共用的路径参数表：少了它，上面两个文件都 import 不了
  await cp(join(engineDir, "i18n"), join(stageDir, "i18n"), { recursive: true }); // 引擎里回给设置页的文案（中英两套 + t()）：main.mjs、cli/、adbwifi/ 都 import 它，少了引擎起不来
  // CLI（1.6.7）：引擎里的管理接口和共用逻辑（cli/，含 stdio 的 agent-server.mjs、随行技能 cli/skills/）、模型命令里的 shell 函数。
  await cp(join(engineDir, "cli"), join(stageDir, "cli"), { recursive: true });
  await cp(join(engineDir, "cli-tools.mjs"), join(stageDir, "cli-tools.mjs"));
  // 外置工具用的公共 CA 证书包（tools/fetch-ca-bundle.mjs 生成，上面刚核对过）。
  await cp(join(engineDir, "cli-certs"), join(stageDir, "cli-certs"), { recursive: true });
  // glibc 2.31 的运行时和加载器（1.6.6 起）：官方 Linux 版的 CLI 工具靠它跑（tools/fetch-glibc.py 生成，出包前 --check）。
  await cp(join(engineDir, "glibc"), join(stageDir, "glibc"), { recursive: true });
  // 多套更新的 glibc（1.7.x 起）：清单里写了 glibc 字段的工具用对应那一套（tools/fetch-glibc-sets.py 生成，出包前 --check）。
  // 用变量名传路径：tools/test-engine-package.mjs 的拷贝清单只认字符串字面量的 cp（它把带条件/变量的拷贝当成「可能不在包里」），
  // 这里按表逐套拷，删掉表里一项就不再拷它。
  const glibcSetDirs = GLIBC_SET_IDS.map((id) => `glibc${id}`);
  for (const dirName of glibcSetDirs) {
    await cp(join(engineDir, dirName), join(stageDir, dirName), { recursive: true });
  }
  // glibc / R 头文件（1.7.4）：外置工具 cc 编纯 C 库时按工具用的 glibc 选 2.31 / 2.41 的头。两套在 macOS 上放不进普通目录
  // （8 对只差大小写的路径），打成 tar.xz 随引擎带（设备上解压成 glibc-include/<编号>/）；R 的 42 个头在 cli/r-include/
  // 里，随上面的 cli/ 整目录拷走。tools/build-glibc-include.py 生成，出包前 --check。
  for (const needed of ["manifest.json", "SOURCES.txt", "231.tar.xz", "241.tar.xz"]) {
    await assertFile(join(engineDir, "glibc-include", needed), `glibc 头文件（先跑 python3 -I tools/build-glibc-include.py）`);
  }
  await assertFile(join(engineDir, "cli", "r-include", "R.h"), "R 头文件（先跑 python3 -I tools/build-glibc-include.py）");
  await cp(join(engineDir, "glibc-include"), join(stageDir, "glibc-include"), { recursive: true });
  // 共用的时区库（1.7.2）：清单里声明了 systemTimezone 的工具，启动器把 TZDIR / PYTHONTZPATH 指到这里
  // （tools/build-zoneinfo.py 生成，出包前 --check）。
  await cp(join(engineDir, "zoneinfo"), join(stageDir, "zoneinfo"), { recursive: true });
  await cp(join(engineDir, "diag.mjs"), join(stageDir, "diag.mjs"));
  await cp(join(engineDir, "builtin-skills.mjs"), join(stageDir, "builtin-skills.mjs"));
  await cp(join(engineDir, "build-tools.mjs"), join(stageDir, "build-tools.mjs"));
  await cp(join(engineDir, "bashrc.mjs"), join(stageDir, "bashrc.mjs"));
  // 免确认清单的读写：浏览器、文档两个登记模块和清理旧登记的 git-tools.mjs 启动时都要它，少了引擎起不来。
  await cp(join(engineDir, "allowlist.mjs"), join(stageDir, "allowlist.mjs"));
  // ZCode 配置的读写：浏览器、Python、文档、无线调试四个登记模块共用，少了引擎起不来。
  await cp(join(engineDir, "zcode-config.mjs"), join(stageDir, "zcode-config.mjs"));
  // sqlite3 命令（1.6.4）：模型命令里的 sqlite3 函数，和它最后落到的 sql-cli.mjs（用的是 Node 内置的 SQLite，不另带程序）。
  await cp(join(engineDir, "sql-tools.mjs"), join(stageDir, "sql-tools.mjs"));
  await cp(join(engineDir, "sql-cli.mjs"), join(stageDir, "sql-cli.mjs"));
  await cp(join(engineDir, "npm-tools.mjs"), join(stageDir, "npm-tools.mjs"));
  await cp(join(engineDir, "terminal-gateway.mjs"), join(stageDir, "terminal-gateway.mjs"));
  // Go（1.5.9）：模型命令里的 go-run / go-test 函数，和把编出来的 wasm 程序交给 Node（WASI）去跑的运行器。
  // project-tools.mjs：「当前项目的缓存放哪」那个函数，go、cargo 这些按项目分缓存的函数都靠它。
  await cp(join(engineDir, "project-tools.mjs"), join(stageDir, "project-tools.mjs"));
  await cp(join(engineDir, "go-tools.mjs"), join(stageDir, "go-tools.mjs"));
  // GCC（1.6.0）：模型命令里的 gcc / g++ / zc-run 函数（数据包在 android/app/src/main/assets/gcc，不在引擎包里）。
  await cp(join(engineDir, "gcc-tools.mjs"), join(stageDir, "gcc-tools.mjs"));
  // CMake / CTest / Ninja（1.7.6）：模型命令里的 cmake / ctest / ninja 函数（资源在 assets/cmake-runtime.zip，不在引擎包里）。
  await cp(join(engineDir, "cmake-tools.mjs"), join(stageDir, "cmake-tools.mjs"));
  // protoc（1.7.x）：模型命令里的 protoc 函数（标准 .proto 库在 assets/protoc-include.zip，不在引擎包里）。
  await cp(join(engineDir, "protoc-tools.mjs"), join(stageDir, "protoc-tools.mjs"));
  // Java / Kotlin / Gradle（1.6.0）：java / javac / kotlinc / gradle 函数，和「项目级依赖」的下载安装、校验、解压。
  await cp(join(engineDir, "java-tools.mjs"), join(stageDir, "java-tools.mjs"));
  await cp(join(engineDir, "project-deps.mjs"), join(stageDir, "project-deps.mjs"));
  // Termux 的 .deb → JDK 的固定转换（project-deps.mjs 按 kind 分派过来；少了引擎起不来）。
  await cp(join(engineDir, "deps"), join(stageDir, "deps"), { recursive: true });
  await cp(join(engineDir, "go-wasi.mjs"), join(stageDir, "go-wasi.mjs"));
  await cp(join(engineDir, "guard-rules.cjs"), join(stageDir, "guard-rules.cjs"));
  // 本机路径的范围判定（1.6.8）：媒体桥和无线调试共用，规则只有 file-guard.cjs 那一份。
  await cp(join(engineDir, "path-judge.mjs"), join(stageDir, "path-judge.mjs"));
  await cp(join(engineDir, "build-tools"), join(stageDir, "build-tools"), { recursive: true });
  // npm 包管理：pnpm 本体（engine/vendor/pnpm，tools/fetch-pnpm.mjs 生成，先核对清单）、薄封装和原生包闸门（engine/npm）。
  const pnpmProblem = await verifyPnpmVendor();
  if (pnpmProblem) throw new Error(pnpmProblem);
  await cp(join(engineDir, "vendor"), join(stageDir, "vendor"), { recursive: true });
  await cp(join(engineDir, "npm"), join(stageDir, "npm"), { recursive: true });
  // git（1.6.2）：git-core/ 里是 git 自带的脚本和模板（tools/build-git.py 生成）和我们写的 https 远端助手；
  // git-tools.mjs 是启动时的准备和升级迁移（清掉旧版本的 MCP 登记、迁令牌、补默认配置）。少了哪个都不出包。
  for (const needed of ["git-remote-https", "git-remote-http", "git-remote-https.mjs", "git-submodule", "git-sh-setup", "git-sh-i18n", "templates/hooks", "no-hooks", "SOURCES.txt"]) {
    await assertFile(join(engineDir, "git-core", needed), `git 的 ${needed}（先跑 python3 -I tools/build-git.py）`);
  }
  await cp(join(engineDir, "git-core"), join(stageDir, "git-core"), { recursive: true });
  await cp(join(engineDir, "git-tools.mjs"), join(stageDir, "git-tools.mjs"));
  // 文档读取服务：server + 各格式解析 + 随包带的 pdfjs 最小集（vendor/pdfjs，约 4 MB）。
  await cp(join(engineDir, "documents"), join(stageDir, "documents"), { recursive: true });
  // 对外无线调试（1.6.5）：协议库和那组工具。开关关着时引擎不登记它，但文件要在包里（打开开关重启就能用）。
  await cp(join(engineDir, "adbwifi"), join(stageDir, "adbwifi"), { recursive: true });
  // 密码箱（1.7.4）：网关、登记和 stdio 的工具服务。少了它 main.mjs 那个 try 会把密码箱服务静默跳过。
  await cp(join(engineDir, "vault"), join(stageDir, "vault"), { recursive: true });
  // 受控 GDB（1.7.5）：结构化工具服务、MI 白名单、目标 / 沙箱校验；不把 GDB 暴露成 shell 命令。
  await cp(join(engineDir, "gdb"), join(stageDir, "gdb"), { recursive: true });
  await cp(join(engineDir, "pdb"), join(stageDir, "pdb"), { recursive: true });
  await cp(join(engineDir, "jdb"), join(stageDir, "jdb"), { recursive: true });
  // 1.7.8：受控 JS 调试器（会话内 stdio 控制器，无独立 HTTP broker）。
  await cp(join(engineDir, "js"), join(stageDir, "js"), { recursive: true });
  // 自己重编的 Python 原生库（1.6.5）：libxml2 / libxslt 的 16KB 对齐版，随安装包带、装 py-office 时不用下载。
  // 官方那份是 4KB 对齐的，16KB 内存页的手机上加载不了；我们不往自己的服务器上放依赖，所以只能随包。
  await cp(join(engineDir, "python-libs"), join(stageDir, "python-libs"), { recursive: true });
  // 内置技能（十五份，名单见 builtin-skills.mjs）：正文是项目里的正式文件，引擎启动时原样装到用户的技能目录。
  await cp(join(engineDir, "skills"), join(stageDir, "skills"), { recursive: true });

  const rootPackage = JSON.parse(await readFile(join(upstream, "package.json"), "utf8"));
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: upstream, encoding: "utf8" }).stdout.trim();
  const upstreamDirty = spawnSync("git", ["status", "--porcelain"], { cwd: upstream, encoding: "utf8" }).stdout.trim() !== "";
  const builtAt = new Date().toISOString();
  await writeFile(
    join(stageDir, "engine-version.txt"),
    [
      `zcode ${rootPackage.version}`,
      `upstream zai-org/ZCode@${commit}${upstreamDirty ? " (with local changes)" : ""}`,
      `engine built ${builtAt}`,
      "",
    ].join("\n"),
  );

  // 不能有符号链接：引擎包会被解压到 App 的私有目录，符号链接指向的 pnpm 存储在那里不存在。
  const scan = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`引擎包里有符号链接：${relative(stageDir, path)}`);
      if (entry.isDirectory()) await scan(path);
    }
  };
  await scan(stageDir);
  await assertEngineStageClean(stageDir);

  await packBuildTools();
  await packGo();
  const zip = zipDirectory(stageDir, join(outDir, "engine.zip"));
  const sha256 = createHash("sha256").update(await readFile(zip)).digest("hex");
  await writeFile(join(outDir, "engine.sha256"), `${sha256}\n`);
  await writeFile(
    join(outDir, "engine-version.txt"),
    `${sha256.slice(0, 16)}  zcode ${rootPackage.version}  ${commit}  ${builtAt}\n`,
  );
  // 打完立即核 zip 内项目自有文件（根级脚本、skills、cli/ 含 cli/skills、pdb、jdb、gdb、debug-* 等）与 engine/ 源码逐字节一致，
  // 防旧包/漏拷靠旧 sha 混过（--no-engine 与完整 APK 检查走同一道 check-apk-engine.py 门禁）。
  const freshnessCheck = spawnSync("python3", ["-I", join(projectRoot, "tools", "check-apk-engine.py"), "--check-engine-zip", zip], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (freshnessCheck.error || freshnessCheck.status !== 0) {
    throw new Error(`刚打出的 engine.zip 未通过源码逐字节新鲜度检查：\n${freshnessCheck.stderr || freshnessCheck.stdout || (freshnessCheck.error && freshnessCheck.error.message)}`);
  }

  const sizes = await walkSizes(stageDir);
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  log(`engine.zip: ${((await stat(zip)).size / 1e6).toFixed(1)} MB (解压后 ${(total / 1e6).toFixed(1)} MB)`);
  for (const [name, size] of Object.entries(sizes).sort((a, b) => b[1] - a[1])) {
    if (size > 200_000) log(`  ${(size / 1e6).toFixed(1).padStart(7)} MB  ${name}`);
  }
  log(`sha256 ${sha256}`);
}

main().catch((error) => {
  console.error(`[zcode-p26:engine] ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
