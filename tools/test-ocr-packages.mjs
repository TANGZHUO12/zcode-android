#!/usr/bin/env node
// 验证外置 OCR 的包清单（engine/cli/ocr-packages.mjs）和附件目录（engine/cli/ocr-support/），
// 两个都由 tools/build-ocr-packages.py 生成（bin/ocr_main.py 是静态入口）。
//
//   node tools/test-ocr-packages.mjs
//
// 在开发机上跑，不需要手机、不需要网络（缓存里没有文件时只核形状，不联网下载）：
//   · 导出齐全、版本钉死（rapidocrlite 5.0.0a18 / onnxruntime 1.32.0 / PP-OCRv6 small 模型）；
//   · 18 个载荷文件（14 个 wheel + 4 个模型）的形状、来源主机、bytes/sha256；
//   · 下载/载荷/附件/工具目录装好/项目依赖解压的字节数、文件数自洽；
//   · 附件目录（bin/ocr_main.py、payload.json、PAYLOAD.md、SOURCES.txt、LICENSES/）齐全、无软链；
//   · 入口脚本是纯标准库引导（静态检查 + Python 语法检查）、解压安全参数和本地模型路径齐全；
//   · 本机专用缓存（~/.zcode-android/deps-cache/ocr-py313/）里有文件时逐个核字节数和 sha256；
//   · 生成器自己的 --check 退出码 0（生成物和现在重新算的一字不差）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = join(root, "engine", "cli", "ocr-packages.mjs");
const text = readFileSync(file, "utf8");
const module = await import(file);
const PACKAGES = module.OCR_PACKAGES;
const MODELS = module.OCR_MODEL_FILES;
const SUPPORT = join(root, "engine", "cli", "ocr-support");
const CACHE = join(homedir(), ".zcode-android", "deps-cache", "ocr-py313");
const { CATALOG } = await import(join(root, "engine", "cli", "state.mjs"));
const SHA256 = /^[0-9a-f]{64}$/;
const WHEEL_HOSTS = new Set([
  "pypi.tuna.tsinghua.edu.cn",
  "mirrors.aliyun.com",
  "mirrors.cloud.tencent.com",
  "repo.huaweicloud.com",
  "files.pythonhosted.org",
]);
const MODEL_HOSTS = new Set(["www.modelscope.cn", "modelscope.cn"]);
const PKG_VERSIONS = {
  rapidocrlite: "5.0.0a18",
  onnxruntime: "1.32.0",
  numpy: "2.5.5",
  pillow: "13.0.0",
  PyYAML: "6.0.5",
  requests: "2.34.2",
  urllib3: "2.8.1",
  "charset-normalizer": "3.5.3",
  idna: "3.22",
  certifi: "2026.11.20",
  tqdm: "4.70.2",
  flatbuffers: "26.12.11",
  packaging: "26.4",
  protobuf: "7.37.1",
};
const MODEL_NAMES = [
  "PP-OCRv6_det_small.onnx",
  "PP-OCRv6_rec_small.onnx",
  "ppocrv6_dict.txt",
  "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
];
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

test("导出齐全、头部说明是生成的，版本和模型路线钉死", () => {
  for (const name of [
    "OCR_VERSION",
    "OCR_MODEL_VERSION",
    "OCR_PAYLOAD_VERSION",
    "OCR_DEPS_SUBDIR",
    "OCR_SITE_PACKAGES",
    "OCR_PAYLOAD_DIR",
    "OCR_PACKAGE_VERSIONS",
    "OCR_PACKAGES_SHA256",
    "OCR_DOWNLOAD_BYTES",
    "OCR_PAYLOAD_BYTES",
    "OCR_SUPPORT_BYTES",
    "OCR_INSTALLED_BYTES",
    "OCR_INSTALLED_FILES",
    "OCR_EXTRACTED_BYTES",
    "OCR_EXTRACTED_FILES",
    "OCR_PROJECT_DEPS_BYTES",
    "OCR_PROJECT_DEPS_FILES",
    "OCR_MODEL_BYTES",
    "OCR_MODEL_FILES",
    "OCR_PACKAGES",
  ]) {
    assert.ok(module[name] !== undefined, `没有导出 ${name}`);
  }
  assert.equal(module.OCR_VERSION, "5.0.0a18");
  assert.equal(module.OCR_MODEL_VERSION, "v3.10.0");
  assert.equal(module.OCR_DEPS_SUBDIR, "ocr-site");
  assert.equal(module.OCR_SITE_PACKAGES, "site-packages");
  assert.equal(module.OCR_PAYLOAD_DIR, "payload");
  assert.deepEqual(module.OCR_PACKAGE_VERSIONS, PKG_VERSIONS);
  assert.equal(module.OCR_DEPS_SUBDIR, "ocr-site", "依赖项目子目录应当是 ocr-site");
  assert.match(text, /^\/\/ 外置 OCR 的包清单（engine\/cli\/ocr-packages\.mjs）。/m);
  assert.match(text, /^\/\/ 由 tools\/build-ocr-packages\.py 生成，不要手改/m);
  assert.match(text, /^\/\/   python3 -I tools\/build-ocr-packages\.py --check /m);
  assert.ok(text.includes("PP-OCRv6 small"), "头部没写 PP-OCRv6 small 路线");
  assert.ok(text.includes("PP-OCRv4 mobile"), "头部没写方向分类是 PP-OCRv4 mobile");
  assert.ok(text.includes("不用 lite / OpenRAIL，不用 OpenCV"), "头部没写路线限制");
});

test("18 个载荷文件：14 个 wheel + 4 个模型；来源 https、主机在白名单、bytes/sha256/dest 自洽", () => {
  assert.equal(PACKAGES.length, 18, "OCR_PACKAGES 应当是 18 个文件");
  const wheels = PACKAGES.filter((pkg) => pkg.dest.startsWith("payload/wheels/"));
  const models = PACKAGES.filter((pkg) => pkg.dest.startsWith("payload/models/"));
  assert.equal(wheels.length, 14);
  assert.equal(models.length, 4);
  assert.deepEqual(models.map((pkg) => pkg.file), MODEL_NAMES);
  assert.deepEqual(MODELS.map((item) => item.name), MODEL_NAMES);
  assert.equal(module.OCR_MODEL_BYTES, MODELS.reduce((sum, item) => sum + item.bytes, 0));
  const seenFiles = new Set();
  const seenDests = new Set();
  for (const pkg of PACKAGES) {
    assert.deepEqual(Object.keys(pkg).sort(), ["bytes", "dest", "file", "sha256", "urls"]);
    assert.ok(typeof pkg.file === "string" && pkg.file.length > 0 && !pkg.file.includes("/") && !pkg.file.includes(".."), `${pkg.file} 文件名不干净`);
    assert.equal(seenFiles.has(pkg.file), false, `${pkg.file} 重复`);
    seenFiles.add(pkg.file);
    assert.equal(seenDests.has(pkg.dest), false, `${pkg.dest} 重复`);
    seenDests.add(pkg.dest);
    assert.ok(/^payload\/(wheels|models)\/[^/]+$/.test(pkg.dest), `${pkg.dest} 落点不在 payload/wheels 或 payload/models 下`);
    assert.ok(Number.isInteger(pkg.bytes) && pkg.bytes > 0, `${pkg.file} 的 bytes 不对`);
    assert.match(pkg.sha256, SHA256, `${pkg.file} 的 sha256 不对`);
    const isWheel = pkg.dest.startsWith("payload/wheels/");
    assert.equal(isWheel, pkg.file.endsWith(".whl"), `${pkg.file} 和 dest 不匹配`);
    assert.ok(Array.isArray(pkg.urls) && pkg.urls.length === (isWheel ? 5 : 4), `${pkg.file} 来源数不对`);
    assert.equal(new Set(pkg.urls).size, pkg.urls.length, `${pkg.file} 来源重复`);
    for (const url of pkg.urls) {
      assert.ok(url.startsWith("https://"), `${url} 不是 https`);
      const parsed = new URL(url);
      if (isWheel) {
        assert.ok(WHEEL_HOSTS.has(parsed.host), `${url} 的主机不在 PyPI / 公开镜像里`);
        assert.ok(url.endsWith(`/${pkg.file}`), `${url} 的文件名和 ${pkg.file} 对不上`);
      } else {
        assert.ok(MODEL_HOSTS.has(parsed.host), `${url} 的主机不是 ModelScope`);
        assert.ok(url.endsWith(`/${pkg.file}`), `${url} 的路径和 ${pkg.file} 对不上`);
        assert.ok(/\/resolve\/v3\.(10\.0|9\.2)\//.test(url), `${url} 没钉到模型版本`);
      }
    }
  }
  // 关键版本和模型哈希逐个钉住。
  const byName = Object.fromEntries(PACKAGES.map((pkg) => [pkg.file, pkg]));
  assert.equal(byName[MODEL_NAMES[0]].bytes, 9929594);
  assert.equal(byName[MODEL_NAMES[0]].sha256, "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f");
  assert.equal(byName[MODEL_NAMES[1]].bytes, 21234383);
  assert.equal(byName[MODEL_NAMES[1]].sha256, "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884");
  assert.equal(byName[MODEL_NAMES[2]].bytes, 74947);
  assert.equal(byName[MODEL_NAMES[2]].sha256, "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d");
  assert.equal(byName[MODEL_NAMES[3]].bytes, 585532);
  assert.equal(byName[MODEL_NAMES[3]].sha256, "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c");
  assert.ok(byName["rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl"], "缺 rapidocrlite wheel");
  assert.ok(byName["onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl"], "缺 onnxruntime wheel");
  assert.ok(!PACKAGES.some((pkg) => /opencv/i.test(pkg.file)), "不该带 OpenCV");
  assert.ok(!PACKAGES.some((pkg) => /indra/i.test(pkg.file)), "不该单独带 indra-ocr");
});

test("常量自洽：下载/载荷、附件、工具目录装好、项目依赖解压（±0）", () => {
  const support = walkFiles(SUPPORT);
  const supportBytes = support.reduce((sum, item) => sum + lstatSync(item.full).size, 0);
  const download = PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
  assert.equal(module.OCR_DOWNLOAD_BYTES, download);
  assert.equal(module.OCR_DOWNLOAD_BYTES, 96993731);
  assert.equal(module.OCR_PAYLOAD_BYTES, download, "载荷字节应等于下载字节（文件原样落 payload）");
  assert.equal(module.OCR_SUPPORT_BYTES, supportBytes);
  assert.equal(module.OCR_INSTALLED_BYTES, download + supportBytes);
  assert.equal(module.OCR_INSTALLED_BYTES, 97807232);
  assert.equal(module.OCR_INSTALLED_FILES, PACKAGES.length + support.length);
  assert.equal(module.OCR_INSTALLED_FILES, 62);
  assert.equal(support.length, 44, "附件目录应当有 44 个文件");
  assert.equal(module.OCR_MODEL_BYTES, 31824456);
  assert.equal(module.OCR_EXTRACTED_BYTES, 175173704);
  assert.equal(module.OCR_EXTRACTED_FILES, 1717);
  assert.equal(module.OCR_PROJECT_DEPS_BYTES, module.OCR_EXTRACTED_BYTES);
  assert.equal(module.OCR_PROJECT_DEPS_FILES, module.OCR_EXTRACTED_FILES);
  const fingerprint = sha256(PACKAGES.map((pkg) => `${pkg.file} ${pkg.sha256}\n`).join(""));
  assert.equal(module.OCR_PACKAGES_SHA256, fingerprint);
  assert.equal(module.OCR_PACKAGES_SHA256, "56699378366185a7b48a2ea1c3e60df84b3bb8533e849aeaf535f4dc5819abae");
});

test("附件目录：入口脚本、payload.json、PAYLOAD.md、SOURCES.txt、LICENSES 齐全且无软链", () => {
  const support = walkFiles(SUPPORT);
  const rels = new Set(support.map((item) => item.rel));
  for (const required of [
    "bin/ocr_main.py",
    "payload.json",
    "integrity.json",
    "PAYLOAD.md",
    "SOURCES.txt",
    "LICENSES/PaddleOCR-LICENSE",
    "LICENSES/PP-OCRv6-models-NOTICE.txt",
    "LICENSES/rapidocrlite-LICENSE",
    "LICENSES/rapidocrlite-bundled-lite-models-LICENSE",
    "LICENSES/rapidocrlite-bundled-lite-models-NOTICE",
    "LICENSES/onnxruntime-LICENSE",
    "LICENSES/onnxruntime-ThirdPartyNotices.txt",
    "LICENSES/numpy/LICENSE.txt",
    "LICENSES/pillow-LICENSE",
    "LICENSES/pyyaml-LICENSE",
    "LICENSES/requests-LICENSE",
    "LICENSES/urllib3-LICENSE.txt",
    "LICENSES/charset-normalizer-LICENSE",
    "LICENSES/idna-LICENSE.md",
    "LICENSES/certifi-LICENSE",
    "LICENSES/tqdm-LICENCE",
    "LICENSES/flatbuffers-LICENSE",
    "LICENSES/packaging-LICENSE",
    "LICENSES/protobuf-LICENSE",
  ]) {
    assert.ok(rels.has(required), `附件里没有 ${required}`);
  }
  for (const item of support) {
    if (item.rel.startsWith("LICENSES/")) {
      assert.ok(lstatSync(item.full).size > 0, `${item.rel} 是空的`);
    }
  }
  const paddle = readFileSync(join(SUPPORT, "LICENSES/PaddleOCR-LICENSE"), "utf8");
  assert.ok(paddle.includes("Apache License"), "PaddleOCR 许可全文不对");
  const liteNotice = readFileSync(join(SUPPORT, "LICENSES/rapidocrlite-bundled-lite-models-NOTICE"), "utf8");
  assert.ok(liteNotice.includes("OPEN RAIL-M"), "lite 模型 NOTICE 没保留");
  const thirdParty = readFileSync(join(SUPPORT, "LICENSES/onnxruntime-ThirdPartyNotices.txt"), "utf8");
  assert.ok(thirdParty.length > 100000, "onnxruntime ThirdPartyNotices 不完整");
  const numpyLicense = readFileSync(join(SUPPORT, "LICENSES/numpy/LICENSE.txt"), "utf8");
  assert.ok(numpyLicense.includes("BSD-3-Clause"), "numpy 许可全文不对");
  const modelNotice = readFileSync(join(SUPPORT, "LICENSES/PP-OCRv6-models-NOTICE.txt"), "utf8");
  assert.ok(modelNotice.includes("Apache-2.0") && modelNotice.includes("PP-OCRv6"));
});

test("payload.json 与清单逐项一致，排除 lite、限制和模型落点正确", () => {
  const payload = JSON.parse(readFileSync(join(SUPPORT, "payload.json"), "utf8"));
  assert.equal(payload.schema, 1);
  assert.equal(payload.payload_version, module.OCR_PAYLOAD_VERSION);
  assert.equal(payload.packages_sha256, module.OCR_PACKAGES_SHA256);
  assert.equal(payload.deps_subdir, "ocr-site");
  assert.equal(payload.site_packages, "site-packages");
  assert.equal(payload.payload_dir, "payload");
  assert.deepEqual(
    payload.limits,
    { max_entries: 20000, max_total_bytes: 268435456, max_entry_bytes: 134217728 },
  );
  assert.deepEqual(payload.wheels.map((item) => item.file), PACKAGES.filter((pkg) => pkg.dest.startsWith("payload/wheels/")).map((pkg) => pkg.file));
  for (const item of payload.wheels) {
    const pkg = PACKAGES.find((entry) => entry.file === item.file);
    assert.ok(pkg, `payload.json 里的 ${item.file} 不在清单里`);
    assert.equal(item.bytes, pkg.bytes);
    assert.equal(item.sha256, pkg.sha256);
    assert.ok(item.package && item.version, `${item.file} 缺包名/版本`);
    assert.equal(PKG_VERSIONS[item.package], item.version, `${item.file} 的版本和 OCR_PACKAGE_VERSIONS 对不上`);
    assert.ok(Array.isArray(item.exclude_prefixes));
    if (item.package === "rapidocrlite") {
      assert.ok(item.exclude_prefixes.includes("rapidocr/models/lite/"), "没有排除 lite 模型");
    }
  }
  assert.deepEqual(payload.models.map((item) => item.name), MODEL_NAMES);
  for (const item of payload.models) {
    const spec = MODELS.find((entry) => entry.name === item.name);
    assert.ok(spec, `payload.json 里的 ${item.name} 不在 OCR_MODEL_FILES`);
    assert.equal(item.bytes, spec.bytes);
    assert.equal(item.sha256, spec.sha256);
    assert.equal(item.dest, spec.dest);
    assert.ok(item.dest.startsWith("rapidocr/models/ppocrv6_small/"));
  }
  assert.ok(payload.expected_top_level.includes("rapidocr/__init__.py"));
  assert.ok(payload.expected_top_level.includes("rapidocr/librapidocrlite.so"));
  assert.ok(payload.expected_top_level.includes("PIL/__init__.py"));
  // 完整文件清单 + 抽样：数量/总字节/路径/抽样和载荷引用一致。
  const integrityBytes = readFileSync(join(SUPPORT, "integrity.json"));
  assert.equal(payload.integrity.file, "integrity.json");
  assert.equal(payload.integrity.sha256, sha256(integrityBytes));
  assert.equal(module.OCR_INTEGRITY_FILE, "integrity.json");
  assert.equal(module.OCR_INTEGRITY_SHA256, payload.integrity.sha256);
  const integrity = JSON.parse(integrityBytes.toString("utf8"));
  assert.equal(integrity.schema, 1);
  assert.equal(integrity.manifest_version, module.OCR_PAYLOAD_VERSION);
  assert.equal(integrity.file_count, module.OCR_EXTRACTED_FILES);
  assert.equal(integrity.total_bytes, module.OCR_EXTRACTED_BYTES);
  assert.equal(integrity.files.length, integrity.file_count);
  assert.equal(payload.integrity.files, integrity.file_count);
  assert.equal(payload.integrity.bytes, integrity.total_bytes);
  const seenPaths = new Set();
  let totalBytes = 0;
  for (const item of integrity.files) {
    assert.equal(seenPaths.has(item.path), false, `完整性清单重复路径 ${item.path}`);
    seenPaths.add(item.path);
    assert.ok(!item.path.startsWith("/") && !item.path.split("/").includes("..") && !item.path.startsWith("rapidocr/models/lite/"), `完整性清单路径不对：${item.path}`);
    assert.ok(Number.isInteger(item.bytes) && item.bytes >= 0, `${item.path} 的 bytes 不对`);
    totalBytes += item.bytes;
  }
  assert.equal(totalBytes, integrity.total_bytes);
  for (const model of MODELS) assert.ok(seenPaths.has(model.dest), `完整性清单缺模型 ${model.dest}`);
  assert.ok(integrity.samples.length >= 10, "完整性抽样太少");
  for (const item of integrity.samples) {
    assert.ok(seenPaths.has(item.path), `抽样路径不在文件清单里：${item.path}`);
    assert.match(item.sha256, SHA256, `抽样 ${item.path} 的 sha256 不对`);
  }
  assert.ok(integrity.samples.some((item) => item.path === "rapidocr/librapidocrlite.so"), "没抽样 librapidocrlite.so");
});

test("SOURCES.txt / PAYLOAD.md 写清来源、许可、体积、模型和排除项", () => {
  const sources = readFileSync(join(SUPPORT, "SOURCES.txt"), "utf8");
  for (const pkg of PACKAGES) {
    assert.ok(sources.includes(pkg.file), `SOURCES 缺 ${pkg.file}`);
    assert.ok(sources.includes(String(pkg.bytes)), `SOURCES 缺 ${pkg.file} 字节数`);
    assert.ok(sources.includes(pkg.sha256), `SOURCES 缺 ${pkg.file} sha256`);
    for (const url of pkg.urls) assert.ok(sources.includes(url), `SOURCES 缺来源 ${url}`);
  }
  assert.ok(sources.includes(String(module.OCR_DOWNLOAD_BYTES)));
  assert.ok(sources.includes(String(module.OCR_EXTRACTED_BYTES)));
  assert.ok(sources.includes("OpenRAIL-M"));
  assert.ok(sources.includes("Apache-2.0"));
  assert.ok(sources.includes("PP-OCRv4 mobile"));
  assert.ok(sources.includes("models/lite"));
  assert.ok(sources.includes("PaddleOCR-LICENSE"));
  const md = readFileSync(join(SUPPORT, "PAYLOAD.md"), "utf8");
  for (const needle of [
    "ZCODE_CLI_DEPS",
    "ocr-site",
    "site-packages",
    "原子",
    "版本标记",
    "1600",
    "PDF",
    "models/lite",
    "不联网",
    "integrity.json",
    "PP-OCRv4 mobile",
    String(module.OCR_DOWNLOAD_BYTES),
    String(module.OCR_EXTRACTED_BYTES),
  ]) {
    assert.ok(md.includes(needle), `PAYLOAD.md 缺「${needle}」`);
  }
});

test("入口脚本：纯标准库引导、解压安全参数、本地模型路径、禁止联网下载/不使用 lite", () => {
  const script = readFileSync(join(SUPPORT, "bin/ocr_main.py"), "utf8");
  for (const needle of [
    "ZCODE_CLI_DEPS",
    "ZCODE_PROJECT_DIR",
    "payload.json",
    ".ocr-ready.json",
    "site-packages",
    "rapidocr/models/ppocrv6_small",
    "PP-OCRv6_det_small.onnx",
    "PP-OCRv6_rec_small.onnx",
    "ppocrv6_dict.txt",
    "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    "Det.model_path",
    "Rec.model_path",
    "Rec.rec_keys_path",
    "Cls.model_path",
    "Global.model_root_dir",
    "Global.use_cls",
    "Det.model_type",
    "Rec.model_type",
    "PP-OCRv6",
    "zipfile",
    "max_entries",
    "max_total_bytes",
    "max_entry_bytes",
    "os.replace",
    "shutil.rmtree",
    "sha256",
    "--max-side",
    "1600",
    "--json",
    "--output",
    "exclude_prefixes",
    "shell=True",
  ]) {
    if (needle === "shell=True") {
      assert.ok(!script.includes(needle), "入口脚本不该用 shell=True");
    } else {
      assert.ok(script.includes(needle), `入口脚本缺「${needle}」`);
    }
  }
  assert.ok(!script.includes("download_models"), "入口脚本不该调用 download_models");
  assert.ok(!script.includes("requests"), "入口脚本不该 import requests（纯标准库引导）");
  assert.ok(!script.includes("urllib.request"), "入口脚本不该用 urllib 下载");
  // Python 语法检查（系统 python3 -I，只 compile 不写 __pycache__）。
  const compile = spawnSync(
    "python3",
    ["-I", "-c", "import sys; from pathlib import Path; p=Path(sys.argv[1]); compile(p.read_text(encoding='utf-8'), str(p), 'exec')", join(SUPPORT, "bin/ocr_main.py")],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(compile.status, 0, `ocr_main.py 语法检查失败：\n${compile.stdout}\n${compile.stderr}`);
});

test("随行技能 cli-ocr 的 frontmatter 与必备说明齐全", () => {
  const skill = readFileSync(join(root, "engine", "cli", "skills", "cli-ocr", "SKILL.md"), "utf8");
  const head = skill.match(/^---\nname: cli-ocr\ndescription: "([^"]+)"\nwhen_to_use: "([^"]+)"\n---\n/);
  assert.ok(head, "cli-ocr 技能缺少 frontmatter（name/description/when_to_use 单行双引号）");
  assert.ok(head[1].length <= 250, `description 超过 250 字符（${head[1].length}）`);
  assert.match(head[1], /[A-Za-z]{2,}/, "description 缺英文触发词");
  assert.ok(skill.split("\n").length <= 350, "cli-ocr 技能超过 350 行");
  for (const needed of [
    "OCR",
    "Python（外置）",
    "ZCODE_CLI_DEPS",
    "ocr-site",
    "site-packages",
    "1600",
    "PDF",
    "document_screenshot",
    "zc-tool run",
    "$ZCODE_NATIVE_DIR/libzctool.so",
    "cc ocr",
    "builtin",
    "转递",
    "钉死",
    "不升版",
    "PP-OCRv4 mobile",
    "integrity.json",
    "768 MB",
    "120 秒",
    "600 秒",
    "126",
    "125",
    "124",
    "项目依赖",
  ]) {
    assert.ok(skill.includes(needed), `cli-ocr 技能缺「${needed}」`);
  }
  for (const stale of ["/Users/", "cli_install", "Redmi", "HyperOS"]) {
    assert.ok(!skill.includes(stale), `cli-ocr 技能里不该出现「${stale}」`);
  }
});

test("真实 CATALOG 的 OCR 条目：静态 env LC_ALL=C.UTF-8、runtime/requires/launch/depsSubdir/support/精确字节与准确注释", () => {
  const entry = CATALOG.find((item) => item.name === "ocr");
  assert.ok(entry, "CATALOG 里没有 ocr 条目");
  assert.deepEqual(entry.env, { LC_ALL: "C.UTF-8" });
  assert.equal(entry.kind, "glibc");
  assert.equal(entry.glibc, undefined, "OCR 必须用默认 glibc 2.31，不能写 glibc 241");
  assert.equal(entry.runtime, "python");
  assert.equal(entry.requires, "python");
  assert.deepEqual(entry.launch, { mode: "python", program: "bin/python3.13", args: ["-I"], main: "bin/ocr_main.py", defaults: [] });
  assert.equal(entry.archive, "files");
  assert.equal(entry.packages, module.OCR_PACKAGES);
  assert.equal(entry.sha256, module.OCR_PACKAGES_SHA256);
  assert.equal(entry.bytes, module.OCR_DOWNLOAD_BYTES);
  assert.equal(entry.downloadBytes, module.OCR_DOWNLOAD_BYTES);
  assert.equal(entry.installedBytes, module.OCR_INSTALLED_BYTES);
  assert.equal(entry.executable, "bin/ocr_main.py");
  assert.equal(entry.depsSubdir, "ocr-site");
  assert.equal(entry.support, "ocr-support");
  assert.equal(entry.skill, "cli-ocr");
  assert.equal(entry.memoryMb, 768);
  assert.equal(entry.rssLimitKb, 1572864);
  const stateText = readFileSync(join(root, "engine", "cli", "state.mjs"), "utf8");
  const start = stateText.indexOf("// OCR（外置，1.7.5）");
  const end = stateText.indexOf('name: "latex"', start);
  assert.ok(start >= 0 && end > start, "state.mjs 里找不到 OCR 条目");
  const block = stateText.slice(start, end);
  assert.ok(block.includes("det / rec / 字典是 PP-OCRv6 small"), "OCR 注释没写清 PP-OCRv6 small 部分");
  assert.ok(block.includes("方向分类是 PP-OCRv4 mobile"), "OCR 注释没写清方向分类是 PP-OCRv4 mobile");
  assert.ok(block.includes("LC_ALL=C.UTF-8"), "OCR 注释没写静态 env");
  assert.ok(!block.includes("4 个 PP-OCRv6 small 模型"), "OCR 注释还把所有 4 个模型都叫 PP-OCRv6 small");
});

test("本机专用缓存里有文件时逐个核 bytes/sha256（含模型）；生成器 --check 退出码 0", () => {
  let checked = 0;
  for (const pkg of PACKAGES) {
    const cached = pkg.dest.startsWith("payload/wheels/")
      ? join(CACHE, "wheels", pkg.file)
      : join(CACHE, "models", pkg.file);
    if (!existsSync(cached)) continue;
    const data = readFileSync(cached);
    assert.equal(data.length, pkg.bytes, `${pkg.file} 的字节数和清单对不上`);
    assert.equal(sha256(data), pkg.sha256, `${pkg.file} 的 sha256 和清单对不上`);
    checked += 1;
  }
  if (checked === 0) console.log("  （本机缓存里没有 OCR 载荷，跳过缓存核对）");
  const result = spawnSync("python3", ["-I", "tools/build-ocr-packages.py", "--check"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `build-ocr-packages.py --check 失败：\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^ok：/, "生成器 --check 没有输出 ok");
});

console.log(`ok：外置 OCR 的包清单和附件（${PACKAGES.length} 个载荷文件、${passed} 组检查）全部通过`);
