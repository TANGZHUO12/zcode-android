#!/usr/bin/env node
// 把 isomorphic-git 打成一个单文件：engine/vendor/isomorphic-git/isomorphic-git.bundle.mjs
//
//   node tools/build-isogit-bundle.mjs            装依赖、打包、核对、写来源和许可声明
//   node tools/build-isogit-bundle.mjs --check    重新打一遍，和仓库里那一份逐字节比对
//
// 为什么打成单文件：isomorphic-git 直接装进 node_modules 是 46 个包、8 MB；打成一个 569 KB 的 ESM 文件随引擎包走，
// 手机上不用再留一份 node_modules。它是纯 JS，没有原生部分，所以能在 App 自己的进程里直接用。
// 入口（tools/isogit-bundle/entry.mjs）导出两样：git（全部函数）和 http（Node 上用的 HTTP 客户端）。
//
// 可复现：isomorphic-git、它的全部依赖、esbuild 的版本都钉在 tools/isogit-bundle/package-lock.json 里，
// 同样的输入每次打出逐字节相同的文件（sha256 记在下面的 BUNDLE_SHA256）。升级 isomorphic-git 就改那边的 package.json、
// 重新生成锁文件、跑一遍这个脚本和 tools/test-git.mjs，没问题再把 BUNDLE_SHA256 换成新的值。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const workDir = join(projectRoot, "tools", "isogit-bundle");
export const ISOGIT_DIR = join(projectRoot, "engine", "vendor", "isomorphic-git");
export const BUNDLE = join(ISOGIT_DIR, "isomorphic-git.bundle.mjs");
/** 仓库里那一份单文件的 sha256。2026-12-06 打的；和实验分支在 P26 上验证过的是同一个文件。 */
export const BUNDLE_SHA256 = "e73db9b367f928c42330be65d95cef21becd46480d0238efc8c68871b0a78485";
const OFFICIAL_REGISTRY = "https://registry.npmjs.org/";
const REGISTRY = process.env.npm_config_registry || "https://registry.npmmirror.com/";
// 打成 ESM 之后，isomorphic-git 的 CJS 部分里写着 require("crypto")：要给它一个真的 require，
// 否则运行时报「Dynamic require of "crypto" is not supported」（做实验的时候踩过）。
const BANNER = 'import{createRequire as __zcr}from"node:module";const require=__zcr(import.meta.url);';

const log = (message) => console.log(`[build-isogit-bundle] ${message}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** npm 的入口脚本：项目自带的 Node 里就有；没有就退回 PATH 上的 npm。返回 [命令, 前缀参数]。 */
function npmCommand() {
  const bundled = join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(bundled) ? [process.execPath, [bundled]] : ["npm", []];
}

/** 按锁文件装依赖（不跑安装脚本）。已经装好就不动。 */
function ensureDependencies() {
  if (existsSync(join(workDir, "node_modules", "esbuild", "bin", "esbuild"))) return;
  log("installing the pinned dependencies (npm ci)");
  const [command, prefix] = npmCommand();
  const result = spawnSync(command, [...prefix, "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--registry", REGISTRY], {
    cwd: workDir,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("装依赖失败（npm ci）");
}

/** 打包，返回产物的字节。 */
async function bundle() {
  const work = await mkdtemp(join(tmpdir(), "zcode-isogit-"));
  const out = join(work, "bundle.mjs");
  try {
    const result = spawnSync(
      process.execPath,
      [
        join(workDir, "node_modules", "esbuild", "bin", "esbuild"),
        join(workDir, "entry.mjs"),
        "--bundle",
        "--platform=node",
        "--format=esm",
        "--log-level=warning",
        `--banner:js=${BANNER}`,
        `--outfile=${out}`,
      ],
      { cwd: workDir, encoding: "utf8" },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`esbuild 打包失败：${result.stderr || result.stdout}`);
    return readFileSync(out);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
}

/** 锁文件里不是「只在开发时用」的包：它们会被打进单文件，来源和许可声明要列上。 */
function productionPackages() {
  const lock = JSON.parse(readFileSync(join(workDir, "package-lock.json"), "utf8"));
  const out = [];
  for (const [location, info] of Object.entries(lock.packages)) {
    if (location === "" || info.dev) continue;
    out.push({ location, name: info.name || location.replace(/^.*node_modules\//, ""), version: info.version, license: info.license ?? "" });
  }
  return out.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** 每个打进单文件的包：名字、版本、许可证，以及包里带着的许可证全文。 */
function licenseTexts(packages) {
  return packages
    .map((pkg) => {
      const dir = join(workDir, pkg.location);
      let files = [];
      try { files = readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(name)); } catch {}
      const texts = files.map((name) => `--- ${name} ---\n${readFileSync(join(dir, name), "utf8").trim()}\n`);
      return `${pkg.name} ${pkg.version}（${pkg.license || "许可证见下"}）\n${texts.join("\n")}`.trim();
    })
    .join("\n\n" + "=".repeat(70) + "\n\n");
}

function sourceNotes(packages, digest) {
  return [
    "isomorphic-git 单文件的来源",
    "",
    ...packages.map((pkg) => `  ${pkg.name} ${pkg.version}（${pkg.license}）`),
    "",
    "打包工具：esbuild（版本钉在 tools/isogit-bundle/package-lock.json 里）",
    `下载源：${REGISTRY}（锁文件里记的是官方源 ${OFFICIAL_REGISTRY} 的地址，装的时候按配置换成镜像）`,
    `产物的 sha256：${digest}`,
    "由 tools/build-isogit-bundle.mjs 生成，不要手改。每个包的许可证全文见 LICENSES.txt；单文件的末尾还带着各个包自己的许可注释。",
    "",
  ].join("\n");
}

/** 核对仓库里的单文件：在，而且 sha256 是钉死的那个。对不上返回一句说明，对得上返回 null。 */
export function verifyIsogitBundle() {
  if (!existsSync(BUNDLE)) return `缺少 ${relative(projectRoot, BUNDLE)}（先跑 node tools/build-isogit-bundle.mjs）`;
  const digest = sha256(readFileSync(BUNDLE));
  return digest === BUNDLE_SHA256 ? null : `${relative(projectRoot, BUNDLE)} 的 sha256 是 ${digest}，和钉死的 ${BUNDLE_SHA256} 不一样`;
}

async function main() {
  ensureDependencies();
  const bytes = await bundle();
  const digest = sha256(bytes);
  if (process.argv.includes("--check")) {
    const problem = digest === BUNDLE_SHA256 ? verifyIsogitBundle() : `重新打出来的单文件（sha256 ${digest}）和钉死的 ${BUNDLE_SHA256} 不一样`;
    if (problem) throw new Error(problem);
    log("重新打出来的单文件和仓库里的那一份逐字节一致");
    return;
  }
  if (digest !== BUNDLE_SHA256) {
    throw new Error(
      `打出来的单文件 sha256 是 ${digest}，不是钉死的 ${BUNDLE_SHA256}。升级 isomorphic-git 或它的依赖之后，先跑一遍 tools/test-git.mjs ` +
        "并在手机上验证，确认没问题再把脚本里的 BUNDLE_SHA256 换成新的值。",
    );
  }
  const packages = productionPackages();
  await rm(ISOGIT_DIR, { force: true, recursive: true });
  await mkdir(ISOGIT_DIR, { recursive: true });
  await writeFile(BUNDLE, bytes);
  await writeFile(join(ISOGIT_DIR, "SOURCES.txt"), sourceNotes(packages, digest));
  await writeFile(join(ISOGIT_DIR, "LICENSES.txt"), licenseTexts(packages) + "\n");
  log(`engine/vendor/isomorphic-git: isomorphic-git.bundle.mjs ${(bytes.length / 1024).toFixed(0)} KB，sha256 ${digest.slice(0, 16)}；${packages.length} 个包的许可声明`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`[build-isogit-bundle] ${error.message}`);
    process.exit(1);
  }
}
