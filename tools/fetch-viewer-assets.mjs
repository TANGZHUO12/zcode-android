#!/usr/bin/env node
// 重建安卓内置的文档查看页：android/app/src/main/assets/viewer/
//
//   node tools/fetch-viewer-assets.mjs            拷第三方资源、打包、下载 SheetJS、写来源和许可声明
//   node tools/fetch-viewer-assets.mjs --check    重新生成到临时目录，和仓库里的逐字节比对
//
// 页面本身（index.html、viewer.css、viewer.js、*-view.js）是手写源文件，随 viewer 目录一起提交；
// 这个脚本负责的「产物」是：
//   pdfjs/                     pdf.js 5.4.296 的 build、cmaps、standard_fonts、wasm（都是离线所需）
//   vendor/docx-preview.js     docx-preview 0.4.0 + jszip 3.10.1，用上游 esbuild 打包成单文件
//   vendor/xlsx.js             SheetJS 0.18.5（从 npmmirror 下载安装包，校验 sha256 后打包）
//   vendor/pptx-renderer.js    @aiden0z/pptx-renderer 1.2.4 的浏览器单文件（已内含 jszip、echarts）
//   SOURCES.txt / LICENSES.txt 第三方件的名称、版本、来源、许可证、sha256 和许可证全文
//
// 可复现：版本钉在下面的常量里；pdfjs 的一组文件按「相对路径 + 文件 sha256」逐行哈希得到一个组件摘要，
// 三个单文件各有一个 sha256。上游 node_modules 里的版本对不上、或生成结果和钉死的摘要不一致时脚本会非零退出。
// 升级库的步骤：改版本常量 → 跑这个脚本（第一次允许占位符）→ 跑 tools/test-viewer-assets.cjs →
// 在桌面浏览器里逐类型看一遍 → 把新的摘要和单文件 sha256 换进常量。
//
// SheetJS 的安装包从 https://registry.npmmirror.com 下载到脚本自己的临时目录，不装进上游 node_modules。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
export const VIEWER_DIR = join(projectRoot, "android", "app", "src", "main", "assets", "viewer");
const UPSTREAM = join(projectRoot, "upstream", "ZCode", "node_modules");
const ESBUILD = join(UPSTREAM, "esbuild", "bin", "esbuild");

// 第三方件的版本。pdf.js / docx-preview / pptx-renderer / jszip / echarts 都取上游 node_modules 里现成的那一份。
export const PDFJS_VERSION = "5.4.296";
export const DOCX_PREVIEW_VERSION = "0.4.0";
export const JSZIP_VERSION = "3.10.1";
export const PPTX_RENDERER_VERSION = "1.2.4";
export const ECHARTS_VERSION = "6.1.0";
export const XLSX_VERSION = "0.18.5";
export const ESBUILD_VERSION = "0.25.12";

/** SheetJS 安装包的 sha256（从镜像下载后先核对，再解压）。 */
export const XLSX_TARBALL_SHA256 = "5b23e25faa2472e50679e5f6ee52fced3ae4c4b1e46e8dfebb221c59747461ee";

/** 生成结果的摘要。第一次生成时是占位符，确认渲染无误后再换成真实值。 */
export const PDFJS_DIGEST = "928120a2f33fd3986795ed10c8ec1f663911f6d55536171374383db60845ae3d";
export const DOCX_PREVIEW_BUNDLE_SHA256 = "06d345b48cc69e4e3b78b5806696f604cd3d00da7d74b1cad0ad7c5b1e6f7536";
export const XLSX_BUNDLE_SHA256 = "67b149a15709771f0065168a9b1b0430d6b56513b3aa1bf29862a9dd2180ea83";
export const PPTX_RENDERER_SHA256 = "ef2a8ca1e8be3c925e163899546c9b9f14bf9020ca9c5e08581f82ab6e21f439";

/** 手写的页面文件：脚本不改写，只核对在不在。 */
export const AUTHORED_FILES = [
  "index.html",
  "viewer.css",
  "viewer.js",
  "pdf-view.js",
  "docx-view.js",
  "xlsx-view.js",
  "pptx-view.js",
];

/** pdf.js 入口文件改名为 .js：WebViewAssetLoader 默认按扩展名猜 MIME，.js 一定能拿到 text/javascript。 */
const PDFJS_SOURCE_NAMES = new Map([
  ["build/pdf.min.js", "build/pdf.min.mjs"],
  ["build/pdf.worker.min.js", "build/pdf.worker.min.mjs"],
]);

/** pdf.js 里必须随包带的文件（相对 pdfjs-dist 包根目录，也是 viewer/pdfjs 下的相对路径）。 */
export function pdfjsFiles() {
  const files = ["build/pdf.min.js", "build/pdf.worker.min.js"];
  for (const name of readdirSync(join(UPSTREAM, "pdfjs-dist", "cmaps")).sort()) {
    if (name.endsWith(".bcmap") || name === "LICENSE") files.push(`cmaps/${name}`);
  }
  for (const name of readdirSync(join(UPSTREAM, "pdfjs-dist", "standard_fonts")).sort()) {
    files.push(`standard_fonts/${name}`);
  }
  for (const name of ["openjpeg.wasm", "qcms_bg.wasm", "LICENSE_OPENJPEG", "LICENSE_PDFJS_OPENJPEG", "LICENSE_PDFJS_QCMS", "LICENSE_QCMS"]) {
    files.push(`wasm/${name}`);
  }
  return files;
}

const log = (message) => console.log(`[fetch-viewer-assets] ${message}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** 「相对路径 + 文件 sha256」逐行连起来再哈希：一个组件一组文件，也有一个总的摘要。 */
function componentDigest(baseDir, relativePaths) {
  const lines = relativePaths
    .slice()
    .sort()
    .map((rel) => `${rel} ${sha256(readFileSync(join(baseDir, rel)))}`)
    .join("\n");
  return sha256(Buffer.from(lines, "utf8"));
}

function packageVersion(name) {
  return JSON.parse(readFileSync(join(UPSTREAM, name, "package.json"), "utf8")).version;
}

/** 上游依赖的版本必须和脚本钉的一致，否则摘要对不上时很难找到原因。 */
function checkUpstreamVersions() {
  const expected = [
    ["pdfjs-dist", PDFJS_VERSION],
    ["docx-preview", DOCX_PREVIEW_VERSION],
    ["jszip", JSZIP_VERSION],
    ["@aiden0z/pptx-renderer", PPTX_RENDERER_VERSION],
    ["echarts", ECHARTS_VERSION],
  ];
  for (const [name, version] of expected) {
    const actual = packageVersion(name);
    if (actual !== version) throw new Error(`upstream/ZCode/node_modules 里的 ${name} 是 ${actual}，脚本钉的是 ${version}`);
  }
  const esbuild = spawnSync(process.execPath, [ESBUILD, "--version"], { encoding: "utf8" });
  if (esbuild.error) throw esbuild.error;
  if (esbuild.status !== 0) throw new Error(`跑不起来上游的 esbuild：${esbuild.stderr || esbuild.stdout}`);
  const actualEsbuild = esbuild.stdout.trim();
  if (actualEsbuild !== ESBUILD_VERSION) {
    throw new Error(`上游的 esbuild 是 ${actualEsbuild}，脚本钉的是 ${ESBUILD_VERSION}`);
  }
}

/** 用 esbuild 把一个入口打成浏览器用的单文件 ESM。 */
function bundle(entry, outfile, work) {
  const result = spawnSync(
    process.execPath,
    [
      ESBUILD,
      entry,
      "--bundle",
      "--platform=browser",
      "--format=esm",
      "--target=chrome100",
      "--minify",
      "--legal-comments=inline",
      "--log-level=warning",
      `--outfile=${outfile}`,
    ],
    { cwd: work, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`esbuild 打包失败（${basename(entry)}）：${result.stderr || result.stdout}`);
}

/** 下载 SheetJS 的安装包，核对 sha256 后解压到 work/xlsx。 */
async function fetchXlsx(work) {
  const tarball = join(work, "xlsx.tgz");
  const urls = [
    `https://registry.npmmirror.com/xlsx/-/xlsx-${XLSX_VERSION}.tgz`,
    `https://registry.npmjs.org/xlsx/-/xlsx-${XLSX_VERSION}.tgz`,
  ];
  let downloaded = null;
  for (const url of urls) {
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
      if (!response.ok) {
        log(`${url} 返回 ${response.status}`);
        continue;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const digest = sha256(bytes);
      if (digest !== XLSX_TARBALL_SHA256) throw new Error(`${url} 的 sha256 是 ${digest}，和钉死的 ${XLSX_TARBALL_SHA256} 不一样`);
      await writeFile(tarball, bytes);
      downloaded = bytes.length;
      break;
    } catch (error) {
      log(`${url} 下不下来：${error.message}`);
    }
  }
  if (downloaded === null) throw new Error("SheetJS 的安装包没下载到");
  const xlsxDir = join(work, "xlsx");
  await mkdir(xlsxDir, { recursive: true });
  const extracted = spawnSync("tar", ["-xzf", tarball, "-C", xlsxDir], { stdio: "inherit" });
  if (extracted.status !== 0) throw new Error("解压 SheetJS 的安装包失败");
  return join(xlsxDir, "package", "xlsx.mjs");
}

/** 生成全部第三方产物到 target 目录（不碰手写文件）。 */
async function generate(target, work) {
  await mkdir(join(target, "pdfjs"), { recursive: true });
  await mkdir(join(target, "vendor"), { recursive: true });

  const pdfFiles = pdfjsFiles();
  for (const rel of pdfFiles) {
    const destination = join(target, "pdfjs", rel);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(UPSTREAM, "pdfjs-dist", PDFJS_SOURCE_NAMES.get(rel) || rel), destination);
  }

  await copyFile(
    join(UPSTREAM, "@aiden0z", "pptx-renderer", "dist", "aiden0z-pptx-renderer.browser.es.js"),
    join(target, "vendor", "pptx-renderer.js"),
  );

  bundle(join(UPSTREAM, "docx-preview", "dist", "docx-preview.mjs"), join(target, "vendor", "docx-preview.js"), work);

  const xlsxEntry = await fetchXlsx(work);
  bundle(xlsxEntry, join(target, "vendor", "xlsx.js"), work);

  const result = {
    pdfFiles,
    pdfDigest: componentDigest(target, pdfFiles.map((rel) => `pdfjs/${rel}`)),
    docxSha256: sha256(readFileSync(join(target, "vendor", "docx-preview.js"))),
    xlsxSha256: sha256(readFileSync(join(target, "vendor", "xlsx.js"))),
    pptxSha256: sha256(readFileSync(join(target, "vendor", "pptx-renderer.js"))),
    totalBytes: [...pdfFiles.map((rel) => `pdfjs/${rel}`), "vendor/docx-preview.js", "vendor/xlsx.js", "vendor/pptx-renderer.js"].reduce(
      (sum, rel) => sum + statSync(join(target, rel)).size,
      0,
    ),
  };
  await writeFile(join(target, "SOURCES.txt"), sourcesNotes(result));
  await writeFile(join(target, "LICENSES.txt"), licenseTexts(work) + "\n");
  return result;
}

function sourcesNotes(result) {
  const total = result.totalBytes;
  return [
    "文档查看页（android/app/src/main/assets/viewer）的第三方资源来源",
    "",
    `pdfjs-dist ${PDFJS_VERSION}（Apache-2.0）`,
    "  来源：upstream/ZCode/node_modules/pdfjs-dist（由 ZCode 上游按 pnpm 锁定版本安装；npm 上同名包）",
    `  文件：pdfjs/build/pdf.min.js、pdfjs/build/pdf.worker.min.js、pdfjs/cmaps（${result.pdfFiles.filter((rel) => rel.startsWith("cmaps/")).length} 个）、pdfjs/standard_fonts（${result.pdfFiles.filter((rel) => rel.startsWith("standard_fonts/")).length} 个）、pdfjs/wasm（openjpeg.wasm、qcms_bg.wasm）`,
    `  组件 sha256（按相对路径排序后逐行哈希）：${result.pdfDigest}`,
    "",
    `docx-preview ${DOCX_PREVIEW_VERSION}（Apache-2.0）`,
    `  依赖：jszip ${JSZIP_VERSION}（MIT 或 GPL-3.0-or-later，这里按 MIT 使用）`,
    "  来源：upstream/ZCode/node_modules/docx-preview/dist/docx-preview.mjs，由 tools/fetch-viewer-assets.mjs 用 esbuild 打包",
    `  vendor/docx-preview.js 的 sha256：${result.docxSha256}`,
    "",
    `@aiden0z/pptx-renderer ${PPTX_RENDERER_VERSION}（Apache-2.0）`,
    `  浏览器单文件里已内含 jszip ${JSZIP_VERSION}（MIT）和 echarts ${ECHARTS_VERSION}（Apache-2.0）`,
    "  来源：upstream/ZCode/node_modules/@aiden0z/pptx-renderer/dist/aiden0z-pptx-renderer.browser.es.js（原样拷贝）",
    `  vendor/pptx-renderer.js 的 sha256：${result.pptxSha256}`,
    "",
    `SheetJS xlsx ${XLSX_VERSION}（Apache-2.0）`,
    `  来源：https://registry.npmmirror.com/xlsx/-/xlsx-${XLSX_VERSION}.tgz（安装包 sha256 ${XLSX_TARBALL_SHA256}）`,
    "  安装包解压到临时目录后用 esbuild 打包，不装进上游 node_modules",
    `  vendor/xlsx.js 的 sha256：${result.xlsxSha256}`,
    "",
    `打包工具：esbuild ${ESBUILD_VERSION}（MIT，上游 ZCode 自带的那个）`,
    `总体积：约 ${(total / 1024 / 1024).toFixed(2)} MB（含 pdf.js 的 cmaps、标准字体和 wasm）`,
    "由 tools/fetch-viewer-assets.mjs 生成，不要手改。每个第三方件的许可证全文见 LICENSES.txt。",
    "",
  ].join("\n");
}

/** 把一份许可证文件包成统一格式。 */
function licenseBlock(title, files) {
  const texts = files
    .filter((file) => existsSync(file))
    .map((file) => `--- ${basename(file)} ---\n${readFileSync(file, "utf8").trim()}\n`);
  return `${title}\n${texts.join("\n")}`.trim();
}

function licenseTexts(work) {
  const sections = [
    licenseBlock(`pdfjs-dist ${PDFJS_VERSION}（Apache-2.0）`, [join(UPSTREAM, "pdfjs-dist", "LICENSE")]),
    licenseBlock("pdf.js 附带的 CMap、标准字体和 wasm 许可", [
      join(UPSTREAM, "pdfjs-dist", "cmaps", "LICENSE"),
      join(UPSTREAM, "pdfjs-dist", "standard_fonts", "LICENSE_FOXIT"),
      join(UPSTREAM, "pdfjs-dist", "standard_fonts", "LICENSE_LIBERATION"),
      join(UPSTREAM, "pdfjs-dist", "wasm", "LICENSE_OPENJPEG"),
      join(UPSTREAM, "pdfjs-dist", "wasm", "LICENSE_PDFJS_OPENJPEG"),
      join(UPSTREAM, "pdfjs-dist", "wasm", "LICENSE_PDFJS_QCMS"),
      join(UPSTREAM, "pdfjs-dist", "wasm", "LICENSE_QCMS"),
    ]),
    licenseBlock(`docx-preview ${DOCX_PREVIEW_VERSION}（Apache-2.0）`, [join(UPSTREAM, "docx-preview", "LICENSE")]),
    licenseBlock(`jszip ${JSZIP_VERSION}（MIT OR GPL-3.0-or-later；这里按 MIT 使用）`, [join(UPSTREAM, "jszip", "LICENSE.markdown")]),
    licenseBlock(`@aiden0z/pptx-renderer ${PPTX_RENDERER_VERSION}（Apache-2.0）`, [join(UPSTREAM, "@aiden0z", "pptx-renderer", "LICENSE")]),
    licenseBlock(`echarts ${ECHARTS_VERSION}（Apache-2.0）`, [
      join(UPSTREAM, "echarts", "LICENSE"),
      join(UPSTREAM, "echarts", "NOTICE"),
      join(UPSTREAM, "echarts", "licenses", "LICENSE-d3"),
    ]),
    licenseBlock(`SheetJS xlsx ${XLSX_VERSION}（Apache-2.0）`, [join(work, "xlsx", "package", "LICENSE")]),
    licenseBlock(`esbuild ${ESBUILD_VERSION}（MIT，打包工具，不随页面运行）`, [join(UPSTREAM, "esbuild", "LICENSE.md")]),
  ];
  return sections.join("\n\n" + "=".repeat(70) + "\n\n");
}

/** 递归列出目录里的文件（相对 baseDir，用 / 分隔）。 */
function walkFiles(baseDir, root = baseDir) {
  const out = [];
  if (!existsSync(baseDir)) return out;
  for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
    const full = join(baseDir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, root));
    else out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

/** 期望生成的相对路径（含 SOURCES / LICENSES）。 */
function expectedFiles(result) {
  return [
    ...result.pdfFiles.map((rel) => `pdfjs/${rel}`),
    "vendor/docx-preview.js",
    "vendor/xlsx.js",
    "vendor/pptx-renderer.js",
    "SOURCES.txt",
    "LICENSES.txt",
  ];
}

/** 逐字节比较生成结果和仓库里的那一份；返回问题列表。 */
function compareWithRepo(build, result) {
  const problems = [];
  for (const rel of expectedFiles(result)) {
    const actual = join(VIEWER_DIR, rel);
    if (!existsSync(actual)) {
      problems.push(`缺少 ${rel}`);
      continue;
    }
    if (!readFileSync(join(build, rel)).equals(readFileSync(actual))) problems.push(`${rel} 和重新生成的不一致`);
  }
  for (const sub of ["pdfjs", "vendor"]) {
    const expected = new Set(result.pdfFiles.map((rel) => `pdfjs/${rel}`).concat(["vendor/docx-preview.js", "vendor/xlsx.js", "vendor/pptx-renderer.js"]));
    for (const rel of walkFiles(join(VIEWER_DIR, sub))) {
      const full = `${sub}/${rel}`;
      if (!expected.has(full)) problems.push(`多出 ${full}`);
    }
  }
  for (const name of AUTHORED_FILES) {
    const file = join(VIEWER_DIR, name);
    if (!existsSync(file) || statSync(file).size === 0) problems.push(`缺少手写页面文件 ${name}（它不是这个脚本生成的）`);
  }
  return problems;
}

function verifyPins(result) {
  const problems = [];
  if (result.pdfDigest !== PDFJS_DIGEST) problems.push(`pdfjs 的组件摘要 ${result.pdfDigest} 和钉死的 ${PDFJS_DIGEST} 不一样`);
  if (result.docxSha256 !== DOCX_PREVIEW_BUNDLE_SHA256) {
    problems.push(`vendor/docx-preview.js 的 sha256 ${result.docxSha256} 和钉死的 ${DOCX_PREVIEW_BUNDLE_SHA256} 不一样`);
  }
  if (result.xlsxSha256 !== XLSX_BUNDLE_SHA256) {
    problems.push(`vendor/xlsx.js 的 sha256 ${result.xlsxSha256} 和钉死的 ${XLSX_BUNDLE_SHA256} 不一样`);
  }
  if (result.pptxSha256 !== PPTX_RENDERER_SHA256) {
    problems.push(`vendor/pptx-renderer.js 的 sha256 ${result.pptxSha256} 和钉死的 ${PPTX_RENDERER_SHA256} 不一样`);
  }
  return problems;
}

const PIN_PLACEHOLDERS = [PDFJS_DIGEST, DOCX_PREVIEW_BUNDLE_SHA256, XLSX_BUNDLE_SHA256, PPTX_RENDERER_SHA256];
const pinsArePlaceholders = PIN_PLACEHOLDERS.some((value) => value.startsWith("__"));

/** 把生成结果搬进 viewer 目录：只替换 pdfjs/ 和 vendor/，手写文件原样保留。 */
async function install(build, result) {
  await rm(join(VIEWER_DIR, "pdfjs"), { recursive: true, force: true });
  await rm(join(VIEWER_DIR, "vendor"), { recursive: true, force: true });
  await mkdir(join(VIEWER_DIR, "pdfjs"), { recursive: true });
  await mkdir(join(VIEWER_DIR, "vendor"), { recursive: true });
  for (const rel of expectedFiles(result)) {
    const destination = join(VIEWER_DIR, rel);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(build, rel), destination);
  }
}

async function main() {
  checkUpstreamVersions();

  const work = await mkdtemp(join(tmpdir(), "zcode-viewer-assets-"));
  try {
    const build = join(work, "build");
    await mkdir(build, { recursive: true });
    const result = await generate(build, work);
    const digestText = `pdfjs ${result.pdfDigest}；docx-preview ${result.docxSha256}；xlsx ${result.xlsxSha256}；pptx-renderer ${result.pptxSha256}`;

    if (process.argv.includes("--check")) {
      if (pinsArePlaceholders) throw new Error("脚本里的摘要还是占位符，先不带 --check 跑一遍并填上真实值");
      const pinProblems = verifyPins(result);
      const repoProblems = compareWithRepo(build, result);
      const problems = [...pinProblems, ...repoProblems];
      if (problems.length > 0) throw new Error(`核对失败：\n  - ${problems.join("\n  - ")}`);
      log(`${expectedFiles(result).length} 个生成文件和仓库里的逐字节一致，4 个组件的摘要都对得上`);
      return;
    }

    if (!pinsArePlaceholders) {
      const pinProblems = verifyPins(result);
      if (pinProblems.length > 0) throw new Error(pinProblems.join("；"));
    } else {
      log(`第一次生成：${digestText}`);
    }

    for (const name of AUTHORED_FILES) {
      const file = join(VIEWER_DIR, name);
      if (!existsSync(file) || statSync(file).size === 0) throw new Error(`缺少手写页面文件 ${name}（它不是这个脚本生成的）`);
    }

    await install(build, result);
    log(`${expectedFiles(result).length} 个生成文件已写入 ${relative(projectRoot, VIEWER_DIR)}；${digestText}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`[fetch-viewer-assets] ${error.message}`);
    process.exit(1);
  }
}
