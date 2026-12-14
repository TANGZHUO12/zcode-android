#!/usr/bin/env node
// 把模型写文档、算 Excel 公式用的三个库做成 Node 能按包名 require 的 CommonJS 包：
//   engine/vendor/office/node_modules/docx/package.json
//   engine/vendor/office/node_modules/docx/index.js
//   engine/vendor/office/node_modules/pptxgenjs/package.json
//   engine/vendor/office/node_modules/pptxgenjs/index.js
//   engine/vendor/office/node_modules/xlsx-calc/package.json
//   engine/vendor/office/node_modules/xlsx-calc/index.js
//   engine/vendor/office/SOURCES.txt
//   engine/vendor/office/LICENSES.txt
//
//   node tools/build-office-bundles.mjs            装依赖、打包、核对、写来源和许可声明
//   node tools/build-office-bundles.mjs --check    重新打一遍，和仓库里那三份 index.js 逐字节比对
//
// 模型在手机上写的脚本是 CommonJS（.cjs，或项目没有声明 "type": "module" 时的 .js），这样引用：
//   const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require("docx");
//   const pptxgen = require("pptxgenjs");
// 引擎会给 Node 进程设置 NODE_PATH=<引擎目录>/vendor/office/node_modules；项目自己的 node_modules 优先。
// 所以这里不是 ESM 单文件，而是三个「包名 + package.json(main=index.js) + 打包好的 index.js」。
// docx / pptxgenjs 的入口只有一行 module.exports = require("docx"|"pptxgenjs")，esbuild 会把库全部打进去，
// require 拿到的就是库原来的导出对象（pptxgenjs 是构造函数本身）。
// 第三个是 Excel 公式引擎：xlsx-calc + @formulajs/formulajs + 我们自己的几十行胶水（tools/office-entries/xlsx-calc.entry.cjs，
// 不改任何库的代码），给文档服务的 xlsx_calc / xlsx_calc_write 用——engine/documents/calc-worker.cjs 按引擎目录的固定位置
// require 它，不靠 NODE_PATH。
//
// 可复现：三个库（和 xlsx-calc 的入口要的 @formulajs/formulajs）的版本钉在下面的 BUNDLES 表里，用国内镜像装到脚本自己的
// 临时目录（先按版本生成锁文件，再 npm ci --ignore-scripts）。esbuild 用上游 ZCode 自带的那个。
// 三份 index.js 的 sha256 也钉在表里；升级库就改版本、重新跑这个脚本，把 sha256 换成新值，再跑 tools/test-office-bundles.cjs。
// 间接依赖（jszip、bessel、jstat 这些）不在表里单独钉：锁文件按库自己声明的范围解析出精确版本；它们变了，打出来的 index.js
// 的 sha256 就对不上，--check 会拦下来。
//
// 打包目标：--bundle --platform=node --format=cjs。CommonJS 输出里 require("fs") 这类内置模块是原生支持的，
// 不需要 ESM 那套 createRequire banner。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
export const OFFICE_DIR = join(projectRoot, "engine", "vendor", "office");
export const OFFICE_NODE_MODULES = join(OFFICE_DIR, "node_modules");

/** @formulajs/formulajs 的版本：xlsx-calc 的入口要它当函数库（xlsx-calc 自己的 dependencies 是空的）。 */
export const FORMULAJS_VERSION = "4.6.1";

/**
 * Apache License 2.0 的全文，逐字节就是 https://www.apache.org/licenses/LICENSE-2.0.txt 的那一份。
 * bessel 的包里只带了一段几行的声明，没有全文；按 Apache-2.0 的第 4 条要把许可证全文一起带上，所以自己存一份。
 */
const APACHE_2_0_TEXT = join(projectRoot, "tools", "office-entries", "Apache-2.0.txt");
const APACHE_2_0_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

/**
 * 打哪几个包。每个都打成一个 CommonJS 包，放在 engine/vendor/office/node_modules/<name>/：
 *   name / version / license   包名、精确版本、许可证（写进 package.json 和来源清单）。
 *   description                写进 package.json 的说明；不写就是通用的那一句（给模型脚本 require）。
 *   sha256                     打出来的 index.js 的 sha256（第一次生成后钉住；--check 会重新打一遍核对）。
 *   entry                      入口源码：只有一行 module.exports = require("包名")。
 *   entryFile                  入口是一个文件的时候（胶水比较长）：先拷进临时工程再打。esbuild 是从入口文件所在的目录
 *                              往上找 node_modules 的，直接打仓库里那一份，解析不到 require("xlsx-calc")。
 *   extra                      这个包的入口还要的依赖（包名 → 精确版本）。
 *   check                      对打出来的 index.js 做个最低限度的检查，返回一句说明（没问题返回 null）。
 *                              真正的 require 测试在 tools/test-office-bundles.cjs。
 */
export const BUNDLES = [
  {
    name: "docx",
    version: "9.16.2",
    sha256: "98b829d47b5a0de74149abc0679ab2d8d51cc6c893aea2b72a0f70ae6b11224e",
    license: "MIT",
    entry: 'module.exports = require("docx");\n',
    check: (text) => {
      if (!/module\.exports\s*=/.test(text)) return "docx 的 index.js 没有 module.exports";
      if (!text.includes("Document") || !text.includes("Packer")) return "docx 的 index.js 里看不到 Document / Packer，导出可能没打进去";
      return null;
    },
  },
  {
    name: "pptxgenjs",
    version: "4.0.1",
    sha256: "eec69bf7a02ae84c82a22cbfa07263acc49840b6ecf0b36be5e3126f57f9c4dc",
    license: "MIT",
    entry: 'module.exports = require("pptxgenjs");\n',
    check: (text) => (/module\.exports\s*=/.test(text) ? null : "pptxgenjs 的 index.js 没有 module.exports"),
  },
  {
    name: "xlsx-calc",
    version: "0.9.2",
    sha256: "36fd63b0375b5219c3a17c01afbdff2ab73c0cbb42a8dca983526429c80333c2",
    license: "MIT",
    description: "Excel 公式引擎（xlsx-calc + @formulajs/formulajs + 入口里的胶水）的 CommonJS 单文件包，给 ZCode 文档服务的 xlsx_calc / xlsx_calc_write 用。",
    entryFile: join(projectRoot, "tools", "office-entries", "xlsx-calc.entry.cjs"),
    extra: { "@formulajs/formulajs": FORMULAJS_VERSION },
    check: (_text, outfile) => smokeCalc(outfile),
  },
];

// 下面这些名字以前的调用方可能在用（写死「两个库」的那一版），按表派生出来留着。
const byName = Object.fromEntries(BUNDLES.map((item) => [item.name, item]));
const packageDir = (name) => join(OFFICE_NODE_MODULES, name);
export const DOCX_VERSION = byName.docx.version;
export const PPTXGENJS_VERSION = byName.pptxgenjs.version;
export const XLSX_CALC_VERSION = byName["xlsx-calc"].version;
export const DOCX_BUNDLE_SHA256 = byName.docx.sha256;
export const PPTXGENJS_BUNDLE_SHA256 = byName.pptxgenjs.sha256;
export const XLSX_CALC_BUNDLE_SHA256 = byName["xlsx-calc"].sha256;
export const DOCX_PACKAGE_DIR = packageDir("docx");
export const PPTXGENJS_PACKAGE_DIR = packageDir("pptxgenjs");
export const XLSX_CALC_PACKAGE_DIR = packageDir("xlsx-calc");
export const DOCX_INDEX = join(DOCX_PACKAGE_DIR, "index.js");
export const PPTXGENJS_INDEX = join(PPTXGENJS_PACKAGE_DIR, "index.js");
export const XLSX_CALC_INDEX = join(XLSX_CALC_PACKAGE_DIR, "index.js");

/** 打包用的 esbuild 版本，和上游 ZCode 里装的一致。 */
export const ESBUILD_VERSION = "0.25.12";

const OFFICIAL_REGISTRY = "https://registry.npmjs.org/";
const REGISTRY = process.env.npm_config_registry || "https://registry.npmmirror.com/";
const ESBUILD = join(projectRoot, "upstream", "ZCode", "node_modules", "esbuild", "bin", "esbuild");

const log = (message) => console.log(`[build-office-bundles] ${message}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const kb = (bytes) => `${(bytes.length / 1024).toFixed(0)} KB`;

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

/** 临时工程要装的依赖：每个包的入口直接 require 的那几个，都是精确版本。 */
function dependencies() {
  const all = {};
  for (const item of BUNDLES) {
    all[item.name] = item.version;
    Object.assign(all, item.extra);
  }
  return all;
}

/** 在临时目录里装依赖（先按版本生成锁文件，再 npm ci）。 */
async function installDependencies(work) {
  const manifest = {
    name: "zcode-office-bundles",
    version: "1.0.0",
    private: true,
    description: `把 ${BUNDLES.map((item) => item.name).join(" / ")} 打成 CommonJS 包用的临时工程（tools/build-office-bundles.mjs 生成，不进仓库）。`,
    dependencies: dependencies(),
  };
  await writeFile(join(work, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  const [command, prefix] = npmCommand();
  log(`installing ${Object.entries(manifest.dependencies).map(([name, version]) => `${name}@${version}`).join(", ")} into a temporary directory (npm ci)`);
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

/**
 * xlsx-calc 的最低限度的功能检查：在子进程里 require 打出来的包，算三条公式。
 * --minify 会改函数名，xlsx-calc 自带的 ISERROR 靠函数名认人；入口里登记的 raw 函数要是没生效，这里第二条就会算成 #DIV/0!。
 */
function smokeCalc(outfile) {
  const script = `
    const assert = require("node:assert/strict");
    const calc = require(process.argv[1]);
    assert.equal(typeof calc, "function", "require(\\"xlsx-calc\\") 拿到的不是函数");
    const sheet = Object.create(null);
    sheet.A1 = { t: "n", v: 1 };
    sheet.A2 = { t: "n", v: 2 };
    sheet.B1 = { f: "SUM(A1:A2)" };
    sheet.B2 = { f: "ISERROR(1/0)" };
    sheet.B3 = { f: "IFERROR(1/0,-1)" };
    sheet["!ref"] = "A1:B3";
    calc({ Sheets: { S: sheet }, SheetNames: ["S"], Workbook: { Names: [] } }, { continue_after_error: true });
    assert.equal(sheet.B1.v, 3, "SUM(A1:A2) 算出来是 " + sheet.B1.v);
    assert.equal(sheet.B2.v, true, "ISERROR(1/0) 算出来是 " + sheet.B2.v);
    assert.equal(sheet.B3.v, -1, "IFERROR(1/0,-1) 算出来是 " + sheet.B3.v);
    const functions = Object.keys(calc.xlsx_Fx).filter((key) => typeof calc.xlsx_Fx[key] === "function");
    assert.ok(functions.length >= 400, "引擎里只登记了 " + functions.length + " 个函数");
    assert.ok(Array.isArray(calc.XLSX_CALC_ALIASES), "入口里的别名表没有挂上去");
  `;
  const result = spawnSync(process.execPath, ["-e", script, outfile], { cwd: dirname(outfile), encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) return `xlsx-calc 的 index.js 功能自检没过：${(result.stderr || result.stdout).trim()}`;
  return null;
}

/** 每个包的 package.json：name、version、main=index.js，不要 type 字段（有就是 ESM 了）。 */
function packageManifest(item) {
  return JSON.stringify(
    {
      name: item.name,
      version: item.version,
      description: item.description ?? `${item.name} 的 CommonJS 单文件包，供 ZCode 在手机上运行的脚本 require。`,
      main: "index.js",
      license: item.license,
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
    const pkg = {
      location,
      name: info.name || location.replace(/^.*node_modules\//, ""),
      version: info.version,
      license: info.license ?? "",
    };
    const dir = join(work, location);
    const files = licenseFiles(dir);
    const texts = files.map((name) => readFileSync(join(dir, name), "utf8"));
    const readme = files.length === 0 ? readmeLicense(dir) : null;
    pkg.texts = files.map((name, index) => `--- ${name} ---\n${texts[index].trim()}\n`);
    if (readme) pkg.texts.push(`--- README（许可证段）---\n${readme}\n`);
    pkg.license = detectLicense(pkg, [readme ?? "", ...texts]);
    out.push(pkg);
  }
  return out.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** 包里带许可证全文的文件：LICENSE / LICENCE / COPYING / NOTICE（可以带 .md / .txt 这类后缀）。 */
function licenseFiles(dir) {
  try {
    return readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(name));
  } catch {
    return [];
  }
}

/**
 * README 里的许可证段：从「# MIT LICENSE」「## License」这类标题起，到下一个标题为止。
 * xlsx-calc 的包里没有 LICENSE 文件，MIT 全文只在 README 里。找不到、或者不像许可证全文，返回 null。
 */
function readmeLicense(dir) {
  let readme;
  try {
    readme = readdirSync(dir).find((name) => /^readme(\..*)?$/i.test(name));
  } catch {
    return null;
  }
  if (!readme) return null;
  const text = readFileSync(join(dir, readme), "utf8");
  const heading = /^#{1,6}[ \t]*[^\n]*licen[cs]e[^\n]*$/im.exec(text);
  if (!heading) return null;
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^#{1,6}[ \t]+\S/m.exec(rest);
  const body = (next ? rest.slice(0, next.index) : rest).trim();
  return /Permission is hereby granted|Licensed under the .*License|Apache License/.test(body) ? body : null;
}

/** 包自己声明的许可证；没写的话（jstat 的 package.json 里就没有），从许可证全文里认出 MIT / Apache-2.0。 */
function detectLicense(pkg, texts) {
  if (pkg.license) return pkg.license;
  const all = texts.join("\n");
  if (/Permission is hereby granted/.test(all)) return "MIT";
  if (/Apache License/.test(all)) return "Apache-2.0";
  return "";
}

/** Apache-2.0 要求带上许可证全文。包里那段只是声明、没有全文的时候，补上 tools/office-entries/Apache-2.0.txt。 */
function apacheFullText() {
  if (!existsSync(APACHE_2_0_TEXT)) throw new Error(`缺少 ${relative(projectRoot, APACHE_2_0_TEXT)}（bessel 是 Apache-2.0，要带许可证全文）`);
  const bytes = readFileSync(APACHE_2_0_TEXT);
  const digest = sha256(bytes);
  if (digest !== APACHE_2_0_SHA256) {
    throw new Error(`${relative(projectRoot, APACHE_2_0_TEXT)} 的 sha256 是 ${digest}，不是 apache.org 那一份（${APACHE_2_0_SHA256}），不要手改这个文件`);
  }
  return bytes.toString("utf8").trim();
}

/** 每个包带着的许可证全文（xlsx-calc 从 README 里取；Apache-2.0 的包没有全文时补上）。 */
function licenseTexts(packages) {
  return packages
    .map((pkg) => {
      const texts = [...pkg.texts];
      if (/^Apache-2\.0/.test(pkg.license) && !/Version 2\.0, January 2004[\s\S]*limitations under the License\./.test(pkg.texts.join("\n"))) {
        texts.push(`--- Apache License 2.0 全文（包里只有一段声明；这一份来自 https://www.apache.org/licenses/LICENSE-2.0.txt）---\n${apacheFullText()}\n`);
      }
      return `${pkg.name} ${pkg.version}（${pkg.license || "许可证见下"}）\n${texts.join("\n")}`.trim();
    })
    .join("\n\n" + "=".repeat(70) + "\n\n");
}

function sourceNotes(packages, built) {
  const calc = byName["xlsx-calc"];
  return [
    `${BUNDLES.map((item) => item.name).join(" / ")} CommonJS 包的来源`,
    "",
    "包的位置（Node 按 NODE_PATH 找到的就是这里）：",
    ...built.map(({ item }) => `  node_modules/${item.name}/package.json、node_modules/${item.name}/index.js`),
    "",
    "docx / pptxgenjs 的 index.js 入口只有一行 module.exports = require(\"包名\")；xlsx-calc 的入口是 tools/office-entries/xlsx-calc.entry.cjs",
    "（我们自己的胶水：同名函数以 @formulajs/formulajs 为准、新旧函数名接别名、几个要接住错误的函数登记成 raw 函数），",
    "库和它的依赖都由 esbuild 打进去：",
    ...built.map(({ item }) => `  ${item.name} ${item.version}（${item.license}）${item.extra ? `，入口另外 require：${Object.entries(item.extra).map(([name, version]) => `${name} ${version}`).join("、")}` : ""}`),
    "",
    "临时工程的锁文件里解析出来的运行依赖（版本是精确的；@types/* 是类型声明，不会被打进去）：",
    ...packages.map((pkg) => `  ${pkg.name} ${pkg.version}（${pkg.license || "许可证见 LICENSES.txt"}）`),
    "",
    `打包工具：esbuild ${ESBUILD_VERSION}（用上游 ZCode 自带的那个）`,
    `下载源：${REGISTRY}（锁文件里记的是官方源 ${OFFICIAL_REGISTRY} 的地址，装的时候按配置换成镜像）`,
    ...built.map(({ item, bytes, digest }) => `node_modules/${item.name}/index.js 的 sha256：${digest}（${kb(bytes)}）`),
    ...(calc
      ? ["xlsx-calc 只给文档服务的 xlsx_calc / xlsx_calc_write 用（engine/documents/calc-worker.cjs 按引擎目录的固定位置 require，不靠 NODE_PATH）；", "它的函数库是 @formulajs/formulajs，间接依赖 bessel（Apache-2.0）和 jstat（MIT）。"]
      : []),
    "由 tools/build-office-bundles.mjs 生成，不要手改。每个包的许可证全文见 LICENSES.txt；",
    "每个 index.js 的末尾还带着各个包自己的许可注释。",
    "",
  ].join("\n");
}

async function buildAll(work) {
  await installDependencies(work);

  const built = [];
  for (const item of BUNDLES) {
    // 入口放进临时工程：胶水长的先从仓库里拷过来（那里有 node_modules，esbuild 才解析得到包名）。
    const entry = join(work, `${item.name}.entry.cjs`);
    if (item.entryFile) copyFileSync(item.entryFile, entry);
    else await writeFile(entry, item.entry);
    const outfile = join(work, `${item.name}.index.js`);
    const bytes = bundle(entry, outfile, work);
    const problem = item.check(bytes.toString("utf8"), outfile);
    if (problem) throw new Error(problem);
    built.push({ item, bytes, digest: sha256(bytes) });
  }
  return built;
}

/** 仓库里的几个包：index.js 的 sha256 和钉死的一致，package.json 的 main 正确，来源和许可声明都在。 */
function verifyOutputs() {
  for (const item of BUNDLES) {
    const index = join(packageDir(item.name), "index.js");
    if (!existsSync(index)) return `缺少 ${relative(projectRoot, index)}（先跑 node tools/build-office-bundles.mjs）`;
    const digest = sha256(readFileSync(index));
    if (digest !== item.sha256) {
      return `${relative(projectRoot, index)} 的 sha256 是 ${digest}，和钉死的 ${item.sha256} 不一样`;
    }
    const manifestFile = join(packageDir(item.name), "package.json");
    if (!existsSync(manifestFile)) return `缺少 ${relative(projectRoot, manifestFile)}`;
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    if (manifest.name !== item.name || manifest.main !== "index.js" || "type" in manifest) {
      return `${relative(projectRoot, manifestFile)} 不是预期的包声明（name=${manifest.name}，main=${manifest.main}，type=${manifest.type}）`;
    }
  }
  for (const name of ["SOURCES.txt", "LICENSES.txt"]) {
    const file = join(OFFICE_DIR, name);
    if (!existsSync(file)) return `缺少 ${relative(projectRoot, file)}`;
    for (const item of BUNDLES) {
      if (!readFileSync(file, "utf8").includes(item.name)) return `${name} 里没有提到 ${item.name}`;
    }
  }
  return null;
}

async function main() {
  const check = process.argv.includes("--check");
  const work = await mkdtemp(join(tmpdir(), "zcode-office-bundles-"));
  try {
    const built = await buildAll(work);

    if (check) {
      for (const { item, digest } of built) {
        if (digest !== item.sha256) throw new Error(`重新打出来的 ${item.name}/index.js（sha256 ${digest}）和钉死的 ${item.sha256} 不一样`);
      }
      const problem = verifyOutputs();
      if (problem) throw new Error(problem);
      log(`重新打出来的 ${built.length} 份 index.js 和仓库里的逐字节一致`);
      return;
    }

    const changed = built.filter(({ item, digest }) => digest !== item.sha256);
    const unexpected = changed.filter(({ item }) => !item.sha256.startsWith("__"));
    if (unexpected.length > 0) {
      throw new Error(
        `打出来的 sha256 是 ${unexpected.map(({ item, digest }) => `${item.name} ${digest}`).join("、")}，和钉死的值对不上。` +
          "升级版本后先跑 tools/test-office-bundles.cjs 验证，再把脚本 BUNDLES 表里的 sha256 换成新值。",
      );
    }
    // 第一次生成时有的 sha256 还是占位符：允许直接写出来，之后把它们换成真实值。
    if (changed.length > 0) log(`第一次生成：${changed.map(({ item, digest }) => `${item.name} ${digest}`).join("，")}`);

    const packages = productionPackages(work);
    // 重新生成整个目录：旧的 docx.mjs / pptxgenjs.mjs（上一版 ESM 形态）要一起清掉。
    await rm(OFFICE_DIR, { recursive: true, force: true });
    for (const { item, bytes } of built) {
      await mkdir(packageDir(item.name), { recursive: true });
      await writeFile(join(packageDir(item.name), "index.js"), bytes);
      await writeFile(join(packageDir(item.name), "package.json"), packageManifest(item));
    }
    await writeFile(join(OFFICE_DIR, "SOURCES.txt"), sourceNotes(packages, built));
    await writeFile(join(OFFICE_DIR, "LICENSES.txt"), licenseTexts(packages) + "\n");
    log(
      `engine/vendor/office: ${built.map(({ item, bytes }) => `${item.name}/index.js ${kb(bytes)}`).join("，")}；${packages.length} 个包的许可声明`,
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
