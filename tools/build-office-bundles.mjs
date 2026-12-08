#!/usr/bin/env node
// 把模型写文档用的两个库做成 Node 能按包名 require 的 CommonJS 包：
//   engine/vendor/office/node_modules/docx/package.json
//   engine/vendor/office/node_modules/docx/index.js
//   engine/vendor/office/node_modules/pptxgenjs/package.json
//   engine/vendor/office/node_modules/pptxgenjs/index.js
//   engine/vendor/office/SOURCES.txt
//   engine/vendor/office/LICENSES.txt
//
//   node tools/build-office-bundles.mjs            装依赖、打包、核对、写来源和许可声明
//   node tools/build-office-bundles.mjs --check    重新打一遍，和仓库里那两份 index.js 逐字节比对
//
// 模型在手机上写的脚本是 CommonJS（.cjs，或项目没有声明 "type": "module" 时的 .js），这样引用：
//   const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require("docx");
//   const pptxgen = require("pptxgenjs");
// 引擎会给 Node 进程设置 NODE_PATH=<引擎目录>/vendor/office/node_modules；项目自己的 node_modules 优先。
// 所以这里不是 ESM 单文件，而是两个「包名 + package.json(main=index.js) + 打包好的 index.js」。
// 两个 index.js 的入口都只有一行 module.exports = require("docx"|"pptxgenjs")，esbuild 会把库全部打进去，
// require 拿到的就是库原来的导出对象（pptxgenjs 是构造函数本身）。
//
// 可复现：docx 9.16.2 / pptxgenjs 4.0.1 钉在下面的常量里，用国内镜像装到脚本自己的临时目录
// （先按版本生成锁文件，再 npm ci --ignore-scripts）。esbuild 用上游 ZCode 自带的那个。
// 两个 index.js 的 sha256 钉在 DOCX_BUNDLE_SHA256 / PPTXGENJS_BUNDLE_SHA256；升级库就改版本、
// 重新跑这个脚本，把 sha256 换成新值，再跑 tools/test-office-bundles.cjs。
//
// 打包目标：--bundle --platform=node --format=cjs。CommonJS 输出里 require("fs") 这类内置模块是原生支持的，
// 不需要 ESM 那套 createRequire banner。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
export const OFFICE_DIR = join(projectRoot, "engine", "vendor", "office");
export const OFFICE_NODE_MODULES = join(OFFICE_DIR, "node_modules");
export const DOCX_PACKAGE_DIR = join(OFFICE_NODE_MODULES, "docx");
export const PPTXGENJS_PACKAGE_DIR = join(OFFICE_NODE_MODULES, "pptxgenjs");
export const DOCX_INDEX = join(DOCX_PACKAGE_DIR, "index.js");
export const PPTXGENJS_INDEX = join(PPTXGENJS_PACKAGE_DIR, "index.js");

/** 两个库的版本（npm 上的 9.x / 4.x 最新版）。升版本要同时换下面的 sha256。 */
export const DOCX_VERSION = "9.16.2";
export const PPTXGENJS_VERSION = "4.0.1";
/** 打包用的 esbuild 版本，和上游 ZCode 里装的一致。 */
export const ESBUILD_VERSION = "0.25.12";

/** 两个 index.js 的 sha256（第一次生成后钉住；--check 会重新打一遍核对）。 */
export const DOCX_BUNDLE_SHA256 = "98b829d47b5a0de74149abc0679ab2d8d51cc6c893aea2b72a0f70ae6b11224e";
export const PPTXGENJS_BUNDLE_SHA256 = "eec69bf7a02ae84c82a22cbfa07263acc49840b6ecf0b36be5e3126f57f9c4dc";

const OFFICIAL_REGISTRY = "https://registry.npmjs.org/";
const REGISTRY = process.env.npm_config_registry || "https://registry.npmmirror.com/";
const ESBUILD = join(projectRoot, "upstream", "ZCode", "node_modules", "esbuild", "bin", "esbuild");

const log = (message) => console.log(`[build-office-bundles] ${message}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** npm 的入口脚本：项目自带的 Node 里就有；没有就退回 PATH 上的 npm。 */
function npmCommand() {
  const bundled = join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(bundled) ? [process.execPath, [bundled]] : ["npm", []];
}

function run(command, args, cwd, what) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${what}失败（退出码 ${result.status}）`);
}

/** 在临时目录里装两个库（先按版本生成锁文件，再 npm ci）。 */
async function installDependencies(work) {
  const manifest = {
    name: "zcode-office-bundles",
    version: "1.0.0",
    private: true,
    description: "把 docx / pptxgenjs 打成 CommonJS 包用的临时工程（tools/build-office-bundles.mjs 生成，不进仓库）。",
    dependencies: {
      docx: DOCX_VERSION,
      pptxgenjs: PPTXGENJS_VERSION,
    },
  };
  await writeFile(join(work, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  const [command, prefix] = npmCommand();
  log(`installing docx@${DOCX_VERSION} and pptxgenjs@${PPTXGENJS_VERSION} into a temporary directory (npm ci)`);
  run(
    command,
    [...prefix, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--registry", REGISTRY],
    work,
    "生成 package-lock.json",
  );
  run(
    command,
    [...prefix, "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--registry", REGISTRY],
    work,
    "装依赖（npm ci）",
  );
}

/** 用上游自带的 esbuild 打一个 CommonJS 单文件。 */
function bundle(entry, outfile, work) {
  if (!existsSync(ESBUILD)) throw new Error("找不到上游的 esbuild（先按 README 装 upstream/ZCode 的依赖）");
  const result = spawnSync(
    process.execPath,
    [
      ESBUILD,
      entry,
      "--bundle",
      "--platform=node",
      "--format=cjs",
      "--target=node20",
      "--minify",
      "--legal-comments=eof",
      "--log-level=warning",
      `--outfile=${outfile}`,
    ],
    { cwd: work, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`esbuild 打包失败：${result.stderr || result.stdout}`);
  return readFileSync(outfile);
}

/** 每个包的 package.json：name、version、main=index.js，不要 type 字段（有就是 ESM 了）。 */
function packageManifest(name, version, license) {
  return JSON.stringify(
    {
      name,
      version,
      description: `${name} 的 CommonJS 单文件包，供 ZCode 在手机上运行的脚本 require。`,
      main: "index.js",
      license,
    },
    null,
    2,
  ) + "\n";
}

/** 锁文件里不是「只在开发时用」的包：它们会被打进 index.js，来源和许可声明要列上。 */
function productionPackages(work) {
  const lock = JSON.parse(readFileSync(join(work, "package-lock.json"), "utf8"));
  const out = [];
  for (const [location, info] of Object.entries(lock.packages)) {
    if (location === "" || info.dev) continue;
    out.push({
      location,
      name: info.name || location.replace(/^.*node_modules\//, ""),
      version: info.version,
      license: info.license ?? "",
    });
  }
  return out.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** 每个包带着的许可证全文。 */
function licenseTexts(work, packages) {
  return packages
    .map((pkg) => {
      const dir = join(work, pkg.location);
      let files = [];
      try {
        files = readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(name));
      } catch {}
      const texts = files.map((name) => `--- ${name} ---\n${readFileSync(join(dir, name), "utf8").trim()}\n`);
      return `${pkg.name} ${pkg.version}（${pkg.license || "许可证见下"}）\n${texts.join("\n")}`.trim();
    })
    .join("\n\n" + "=".repeat(70) + "\n\n");
}

function sourceNotes(packages, docxDigest, pptxDigest, docxBytes, pptxBytes) {
  return [
    "docx / pptxgenjs CommonJS 包的来源",
    "",
    "包的位置（Node 按 NODE_PATH 找到的就是这里）：",
    "  node_modules/docx/package.json、node_modules/docx/index.js",
    "  node_modules/pptxgenjs/package.json、node_modules/pptxgenjs/index.js",
    "",
    "两个 index.js 的入口都是 module.exports = require(\"包名\")，由 esbuild 把库和它的依赖打进去：",
    `  docx ${DOCX_VERSION}（MIT）`,
    `  pptxgenjs ${PPTXGENJS_VERSION}（MIT）`,
    "",
    ...packages.map((pkg) => `  ${pkg.name} ${pkg.version}（${pkg.license}）`),
    "",
    `打包工具：esbuild ${ESBUILD_VERSION}（用上游 ZCode 自带的那个）`,
    `下载源：${REGISTRY}（锁文件里记的是官方源 ${OFFICIAL_REGISTRY} 的地址，装的时候按配置换成镜像）`,
    `node_modules/docx/index.js 的 sha256：${docxDigest}（${(docxBytes.length / 1024).toFixed(0)} KB）`,
    `node_modules/pptxgenjs/index.js 的 sha256：${pptxDigest}（${(pptxBytes.length / 1024).toFixed(0)} KB）`,
    "由 tools/build-office-bundles.mjs 生成，不要手改。每个包的许可证全文见 LICENSES.txt；",
    "两个 index.js 的末尾还带着各个包自己的许可注释。",
    "",
  ].join("\n");
}

async function buildAll(work) {
  await installDependencies(work);

  const docxEntry = join(work, "docx.entry.cjs");
  const pptxEntry = join(work, "pptxgenjs.entry.cjs");
  // 入口只有这一行：把库的全部导出原样交出去。
  await writeFile(docxEntry, 'module.exports = require("docx");\n');
  await writeFile(pptxEntry, 'module.exports = require("pptxgenjs");\n');

  const docxBytes = bundle(docxEntry, join(work, "docx.index.js"));
  const pptxBytes = bundle(pptxEntry, join(work, "pptxgenjs.index.js"));

  // 做个最低限度的形状检查；真正的 require 测试在 tools/test-office-bundles.cjs。
  const docxText = docxBytes.toString("utf8");
  const pptxText = pptxBytes.toString("utf8");
  if (!/module\.exports\s*=/.test(docxText)) throw new Error("docx 的 index.js 没有 module.exports");
  if (!/module\.exports\s*=/.test(pptxText)) throw new Error("pptxgenjs 的 index.js 没有 module.exports");
  if (!docxText.includes("Document") || !docxText.includes("Packer")) {
    throw new Error("docx 的 index.js 里看不到 Document / Packer，导出可能没打进去");
  }
  return { docxBytes, pptxBytes };
}

/** 仓库里的两个包：index.js 的 sha256 和钉死的一致，package.json 的 main 正确。 */
function verifyOutputs() {
  for (const [file, expected] of [
    [DOCX_INDEX, DOCX_BUNDLE_SHA256],
    [PPTXGENJS_INDEX, PPTXGENJS_BUNDLE_SHA256],
  ]) {
    if (!existsSync(file)) return `缺少 ${relative(projectRoot, file)}（先跑 node tools/build-office-bundles.mjs）`;
    const digest = sha256(readFileSync(file));
    if (digest !== expected) {
      return `${relative(projectRoot, file)} 的 sha256 是 ${digest}，和钉死的 ${expected} 不一样`;
    }
  }
  for (const [file, name] of [
    [join(DOCX_PACKAGE_DIR, "package.json"), "docx"],
    [join(PPTXGENJS_PACKAGE_DIR, "package.json"), "pptxgenjs"],
  ]) {
    if (!existsSync(file)) return `缺少 ${relative(projectRoot, file)}`;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (manifest.name !== name || manifest.main !== "index.js" || "type" in manifest) {
      return `${relative(projectRoot, file)} 不是预期的包声明（name=${manifest.name}，main=${manifest.main}，type=${manifest.type}）`;
    }
  }
  return null;
}

async function main() {
  const check = process.argv.includes("--check");
  const work = await mkdtemp(join(tmpdir(), "zcode-office-bundles-"));
  try {
    const { docxBytes, pptxBytes } = await buildAll(work);
    const docxDigest = sha256(docxBytes);
    const pptxDigest = sha256(pptxBytes);

    if (check) {
      if (docxDigest !== DOCX_BUNDLE_SHA256) {
        throw new Error(`重新打出来的 docx/index.js（sha256 ${docxDigest}）和钉死的 ${DOCX_BUNDLE_SHA256} 不一样`);
      }
      if (pptxDigest !== PPTXGENJS_BUNDLE_SHA256) {
        throw new Error(`重新打出来的 pptxgenjs/index.js（sha256 ${pptxDigest}）和钉死的 ${PPTXGENJS_BUNDLE_SHA256} 不一样`);
      }
      const problem = verifyOutputs();
      if (problem) throw new Error(problem);
      log("重新打出来的两个 index.js 和仓库里的逐字节一致");
      return;
    }

    if (docxDigest !== DOCX_BUNDLE_SHA256 || pptxDigest !== PPTXGENJS_BUNDLE_SHA256) {
      // 第一次生成时两个常量还是占位符：允许直接写出来，之后把它们换成真实值。
      if (DOCX_BUNDLE_SHA256.startsWith("__") || PPTXGENJS_BUNDLE_SHA256.startsWith("__")) {
        log(`第一次生成：docx ${docxDigest}，pptxgenjs ${pptxDigest}`);
      } else {
        throw new Error(
          `打出来的 sha256 是 docx ${docxDigest}、pptxgenjs ${pptxDigest}，和钉死的值对不上。` +
            "升级版本后先跑 tools/test-office-bundles.cjs 验证，再把脚本里的两个 sha256 换成新值。",
        );
      }
    }

    const packages = productionPackages(work);
    // 重新生成整个目录：旧的 docx.mjs / pptxgenjs.mjs（上一版 ESM 形态）要一起清掉。
    await rm(OFFICE_DIR, { recursive: true, force: true });
    await mkdir(DOCX_PACKAGE_DIR, { recursive: true });
    await mkdir(PPTXGENJS_PACKAGE_DIR, { recursive: true });
    await writeFile(DOCX_INDEX, docxBytes);
    await writeFile(PPTXGENJS_INDEX, pptxBytes);
    await writeFile(join(DOCX_PACKAGE_DIR, "package.json"), packageManifest("docx", DOCX_VERSION, "MIT"));
    await writeFile(join(PPTXGENJS_PACKAGE_DIR, "package.json"), packageManifest("pptxgenjs", PPTXGENJS_VERSION, "MIT"));
    await writeFile(join(OFFICE_DIR, "SOURCES.txt"), sourceNotes(packages, docxDigest, pptxDigest, docxBytes, pptxBytes));
    await writeFile(join(OFFICE_DIR, "LICENSES.txt"), licenseTexts(work, packages) + "\n");
    log(
      `engine/vendor/office: docx/index.js ${(docxBytes.length / 1024).toFixed(0)} KB，` +
        `pptxgenjs/index.js ${(pptxBytes.length / 1024).toFixed(0)} KB；${packages.length} 个包的许可声明`,
    );
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`[build-office-bundles] ${error.message}`);
    process.exit(1);
  }
}
