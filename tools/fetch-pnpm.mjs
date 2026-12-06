#!/usr/bin/env node
// 把 pnpm 收进引擎包（engine/vendor/pnpm/），模型在命令里直接 `pnpm add …`。
//
//   node tools/fetch-pnpm.mjs            下载、核对校验值、裁掉手机上用不到的部分，写进 engine/vendor/pnpm/
//   node tools/fetch-pnpm.mjs --check    只核对：目录里的每个文件都和 MANIFEST.sha256 对得上，也没有多出来的
//
// 版本钉死。升级之前先在自己的 Node 上把 tools/test-npm-tools.mjs 跑一遍。
// 裁掉的是手机上永远用不到的：编译工具（node-gyp）、别的平台的二进制（@reflink）、Windows 工具、
// 命令行补全脚本、更新日志和说明文档。安装脚本在这个 App 里永远不跑（ignore-scripts），所以 node-gyp 用不上；
// 拷贝包用 copy，不用 reflink。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
export const PNPM_DIR = join(projectRoot, "engine", "vendor", "pnpm");
export const PNPM_VERSION = "11.28.9";
// 和 DSH-Android 用的是同一个版本（同一套 node 启动器在安卓上验证过）。sha512 取自官方源，和 npmmirror 的元数据一致。
const INTEGRITY = "sha512-NUIc6icg7KP1rXIrZ+jvGPTTzUdF7S/P6w3CiNTpQ3+tOHDZHuboPyaPD29+D2JyMxexlhe7Re5DMxcu9RFZ+A==";
const TARBALLS = [
  `https://registry.npmmirror.com/pnpm/-/pnpm-${PNPM_VERSION}.tgz`,
  `https://registry.npmjs.org/pnpm/-/pnpm-${PNPM_VERSION}.tgz`,
];
const PRUNE = [
  "dist/node_modules/node-gyp",
  "dist/node_modules/@reflink",
  "dist/vendor",
  "dist/node-gyp-bin",
  "dist/templates",
  "CHANGELOG.md",
  "README.md",
];

const log = (message) => console.log(`[fetch-pnpm] ${message}`);

/** 目录里所有文件的 sha256：{ 相对路径: 摘要 }，按路径排序。 */
async function manifestOf(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) out[relative(dir, path)] = createHash("sha256").update(await readFile(path)).digest("hex");
      else throw new Error(`pnpm 目录里有不是普通文件的东西：${relative(dir, path)}`);
    }
  }
  await walk(dir);
  return out;
}

/** 读进去的清单：{ 相对路径: 摘要 }。 */
function parseManifest(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (match) out[match[2]] = match[1];
  }
  return out;
}

/** 核对目录和清单是否一一对应；对不上返回第一处问题的说明，对得上返回 null。 */
export async function verifyPnpmVendor(dir = PNPM_DIR) {
  let want;
  try {
    want = parseManifest(await readFile(join(dir, "MANIFEST.sha256"), "utf8"));
  } catch {
    return `缺少 ${join(dir, "MANIFEST.sha256")}（先跑 node tools/fetch-pnpm.mjs）`;
  }
  let have;
  try {
    have = await manifestOf(dir);
  } catch (error) {
    return error.message;
  }
  delete have["MANIFEST.sha256"];
  for (const [name, digest] of Object.entries(want)) {
    if (!(name in have)) return `engine/vendor/pnpm 里少了 ${name}（先跑 node tools/fetch-pnpm.mjs）`;
    if (have[name] !== digest) return `engine/vendor/pnpm/${name} 和 MANIFEST.sha256 对不上`;
  }
  for (const name of Object.keys(have)) {
    if (!(name in want)) return `engine/vendor/pnpm 里多了清单上没有的 ${name}`;
  }
  return null;
}

async function download() {
  for (const url of TARBALLS) {
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180_000) });
      if (!response.ok) {
        log(`${url} 返回 ${response.status}`);
        continue;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
      if (integrity !== INTEGRITY) throw new Error(`${url} 的 sha512 是 ${integrity}，和钉死的值不一样`);
      log(`downloaded ${url} (${(bytes.length / 1e6).toFixed(1)} MB)`);
      return bytes;
    } catch (error) {
      log(`${url} 下不下来：${error.message}`);
    }
  }
  throw new Error("pnpm 的安装包没下载到");
}

async function fetchPnpm() {
  const work = await mkdtemp(join(tmpdir(), "zcode-pnpm-"));
  try {
    const tarball = join(work, "pnpm.tgz");
    await writeFile(tarball, await download());
    const extracted = spawnSync("tar", ["-xzf", tarball, "-C", work], { stdio: "inherit" });
    if (extracted.status !== 0) throw new Error("解压 pnpm 的安装包失败");
    const source = join(work, "package");
    const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    if (pkg.version !== PNPM_VERSION) throw new Error(`下载到的 pnpm 是 ${pkg.version}，不是 ${PNPM_VERSION}`);
    for (const name of PRUNE) await rm(join(source, name), { force: true, recursive: true });
    await writeFile(
      join(source, "SOURCES.txt"),
      [
        "pnpm 的来源和处理",
        "",
        `pnpm ${PNPM_VERSION}（MIT）`,
        `下载地址：${TARBALLS[0]}（官方源 ${TARBALLS[1]} 的同一个包）`,
        `sha512：${INTEGRITY}`,
        "由 tools/fetch-pnpm.mjs 生成，不要手改；升级 pnpm 时改那个脚本里的版本和校验值再跑一遍。",
        "",
        "裁掉的部分（手机上用不到）：",
        ...PRUNE.map((name) => `  ${name}`),
        "",
      ].join("\n"),
    );
    await rm(PNPM_DIR, { force: true, recursive: true });
    await mkdir(PNPM_DIR, { recursive: true });
    await cp(source, PNPM_DIR, { recursive: true });
    const manifest = await manifestOf(PNPM_DIR);
    await writeFile(
      join(PNPM_DIR, "MANIFEST.sha256"),
      Object.entries(manifest)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([name, digest]) => `${digest}  ${name}`)
        .join("\n") + "\n",
    );
    let total = 0;
    for (const [name, digest] of Object.entries(manifest)) total += (await stat(join(PNPM_DIR, name))).size;
    log(`engine/vendor/pnpm: ${Object.keys(manifest).length} 个文件，${(total / 1e6).toFixed(1)} MB`);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

if (process.argv[1] === resolve(import.meta.filename)) {
  try {
    if (process.argv.includes("--check")) {
      const problem = await verifyPnpmVendor();
      if (problem) throw new Error(problem);
      log("engine/vendor/pnpm 和 MANIFEST.sha256 对得上");
    } else {
      await fetchPnpm();
    }
  } catch (error) {
    console.error(`[fetch-pnpm] ${error.message}`);
    process.exit(1);
  }
}
