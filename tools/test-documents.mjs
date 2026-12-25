#!/usr/bin/env node
// 验证文档读取：engine/documents 下的各个格式解析 + MCP 服务（七个工具：read_document、三个自检、xlsx_calc / xlsx_calc_write、present_file）。
//
//   node tools/test-documents.mjs
//
// 全部在开发机上跑：现场造样例文件（docx/xlsx/pptx/odt/epub 用最小 zip 写出来，PDF 手写），
// 不需要手机、不需要网络、不碰真实用户数据。算公式的那几个用例要用随仓库带的公式引擎
// （engine/vendor/office/node_modules/xlsx-calc，没有就先跑 node tools/build-office-bundles.mjs）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, statSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { readDocument, imageSize } from "../engine/documents/index.mjs";
import { decodeGbkTable, openZip, rewriteZip, ZipError } from "../engine/documents/zip.mjs";
import { readErrorText } from "../engine/documents/errors.mjs";
import { LIMITS } from "../engine/documents/limits.mjs";
import { lintDocument } from "../engine/documents/lint.mjs";
import { calculate, formatNumber, loadModel, normalizeFormula, isHalfOpenRange, formulaProblem, rangeTooBig, serializeValue, shiftFormula, writeBack } from "../engine/documents/calc.mjs";
import { registerDocumentsServer } from "../engine/documents/register.mjs";
import { PRESENT_FILE_EXTENSIONS } from "../engine/documents/present.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const root = mkdtempSync(join(tmpdir(), "zcode-documents-"));
let passed = 0;
const test = (name, body) => {
  body();
  passed += 1;
};
/** 失败：打印原因，把临时目录清掉再退出（不清的话每失败一轮就在系统临时目录里留一份样例）。 */
function fail(name, error) {
  console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
  rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
const testAsync = async (name, body) => {
  try {
    await body();
    passed += 1;
  } catch (error) {
    fail(name, error);
  }
};

// ── 最小的 zip 写入器（默认只 store，不压缩）─────────────────────────────────
const CRC_TABLE = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
/**
 * zip(files, options)：options.deflate 条目用 deflate 压缩；options.descriptor 本地文件头里不写 crc 和大小、数据后面跟一个
 * 数据描述符（流式写入的 zip 是这个样子）；options.comment 给压缩包加注释。
 */
function zip(files, { deflate = false, descriptor = false, comment = "" } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBuffer = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const method = deflate ? 8 : 0;
    const flags = 0x0800 | (descriptor ? 0x0008 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(descriptor ? 0 : crc, 14);
    local.writeUInt32LE(descriptor ? 0 : data.length, 18);
    local.writeUInt32LE(descriptor ? 0 : raw.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, data);
    if (descriptor) {
      const trailer = Buffer.alloc(16);
      trailer.writeUInt32LE(0x08074b50, 0);
      trailer.writeUInt32LE(crc, 4);
      trailer.writeUInt32LE(data.length, 8);
      trailer.writeUInt32LE(raw.length, 12);
      locals.push(trailer);
    }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuffer.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuffer);
    offset += 30 + nameBuffer.length + data.length + (descriptor ? 16 : 0);
  }
  const directory = Buffer.concat(central);
  const commentBuffer = Buffer.from(comment, "utf8");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBuffer.length, 20);
  return Buffer.concat([...locals, directory, end, commentBuffer]);
}

/**
 * 严格核对一个 zip 的中央目录：结尾记录里的条目数、大小、偏移要和实际对得上，每一项指向的本地文件头签名要对。
 * 仓库的读取器和 unzip 都不靠「中央目录大小」这个数，Python 的 zipfile 靠——1.6.8 写 rewriteZip 时这里错过一次，
 * unzip -t 说没问题，Python 读出来是 0 个条目。返回每项的 { name, flags, method, localOffset }。
 */
function strictDirectory(bytes) {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, "找不到结尾记录");
  assert.equal(bytes.readUInt16LE(eocd + 20), bytes.length - eocd - 22, "结尾记录里写的注释长度和实际的对不上");
  const count = bytes.readUInt16LE(eocd + 10);
  const size = bytes.readUInt32LE(eocd + 12);
  const offset = bytes.readUInt32LE(eocd + 16);
  assert.equal(offset + size, eocd, "中央目录的偏移 + 大小应该正好到结尾记录");
  assert.equal(bytes.readUInt16LE(eocd + 4), 0, "分卷号应该是 0");
  const records = [];
  let at = offset;
  for (let index = 0; index < count; index++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50, `第 ${index + 1} 个中央目录项签名不对`);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const record = {
      name: bytes.toString("utf8", at + 46, at + 46 + nameLength),
      flags: bytes.readUInt16LE(at + 8),
      method: bytes.readUInt16LE(at + 10),
      crc: bytes.readUInt32LE(at + 16),
      compressedSize: bytes.readUInt32LE(at + 20),
      size: bytes.readUInt32LE(at + 24),
      localOffset: bytes.readUInt32LE(at + 42),
    };
    assert.equal(bytes.readUInt32LE(record.localOffset), 0x04034b50, `「${record.name}」的本地文件头签名不对`);
    records.push(record);
    at += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(at, offset + size, "按条目数走完中央目录，应该正好走完它的大小");
  return records;
}

/** 手写一个最小的 PDF：一页一行英文；给数组就一页一项（空串 = 这一页一个字都没有，像扫描页）。 */
function pdfPages(texts) {
  const pages = [].concat(texts);
  // 对象号从 1 起：1 目录、2 页树、3 字体，然后每页两个：页面（4 + 2i）和它的内容流（5 + 2i）。
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((text, index) => {
    const stream = text === "" ? "" : `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects[1] = `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  let out = Buffer.from("%PDF-1.4\n");
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out = Buffer.concat([out, Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`)]);
  });
  const xref = out.length;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) tail += `${String(at).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([out, Buffer.from(tail)]);
}
const pdf = (text) => pdfPages([text]);

/** 一个 1×1 的 PNG（70 字节）。 */
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// ── 样例文件 ────────────────────────────────────────────────────────────────
const files = {};
test("造样例文件", () => {
  files.docx = join(root, "report.docx");
  writeFileSync(
    files.docx,
    zip({
      "[Content_Types].xml": "<Types/>",
      "docProps/core.xml": "<cp><dc:title>季度报告</dc:title></cp>",
      "word/document.xml": `<w:document xmlns:w="w"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>季度报告</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>概述</w:t></w:r></w:p>
        <w:p><w:r><w:t>正文</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>金额</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        </w:body></w:document>`,
    }),
  );
  files.xlsx = join(root, "sales.xlsx");
  writeFileSync(
    files.xlsx,
    zip({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml": `<workbook><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>月份</t></si><si><t>金额</t></si><si><t>一月</t></si></sst>`,
      "xl/styles.xml": `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>100</v></c><c r="C2" s="1"><v>45658</v></c></row>
        </sheetData></worksheet>`,
    }),
  );
  files.pptx = join(root, "deck.pptx");
  writeFileSync(
    files.pptx,
    zip({
      "[Content_Types].xml": "<Types/>",
      "ppt/presentation.xml": `<p:presentation xmlns:p="p"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>要点</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>`,
    }),
  );
  files.odt = join(root, "doc.odt");
  writeFileSync(files.odt, zip({ "content.xml": `<office><text><text:h text:outline-level="1">标题</text:h><text:p>正文</text:p></text></office>` }));
  files.epub = join(root, "book.epub");
  writeFileSync(
    files.epub,
    zip({
      "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
      "OEBPS/content.opf": `<package><manifest><item id="c1" href="ch1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      "OEBPS/ch1.xhtml": `<html><body><h1>第一章</h1><p>内容。</p></body></html>`,
    }),
  );
  files.rtf = join(root, "note.rtf");
  writeFileSync(files.rtf, String.raw`{\rtf1\ansi{\fonttbl{\f0 SimSun;}}\u31532?\u19968?\par \u31532?\u20108?\par}`);
  files.pdf = join(root, "hello.pdf");
  writeFileSync(files.pdf, pdf("Hello PDF 123"));
  // 1.6.0：没有文字层的页（扫描页）和图片文件。
  files.scanned = join(root, "scanned.pdf");
  writeFileSync(files.scanned, pdfPages(["first page text", "", "third page text", ""]));
  files.allBlank = join(root, "all-blank.pdf");
  writeFileSync(files.allBlank, pdfPages(["", ""]));
  files.png = join(root, "tiny.png");
  writeFileSync(files.png, TINY_PNG);
  files.bigJpg = join(root, "big.jpg");
  // 一个超过「直接发图」上限的 JPEG：帧头写着 4000×3000，后面拿填充凑够大小（读取器只看文件头）。
  files.bigJpgBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x0b, 0xb8, 0x0f, 0xa0]), Buffer.alloc(160_000, 0x11)]);
  writeFileSync(files.bigJpg, files.bigJpgBytes);
  // GB18030 的「第一行」（第 B5DA、一 D2BB、行 D0D0）
  files.gbk = join(root, "gbk.txt");
  writeFileSync(files.gbk, Buffer.concat([Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd0, 0xd0]), Buffer.from("\nsecond\n")]));
  files.legacy = join(root, "old.doc");
  writeFileSync(files.legacy, "not really a doc");
});

// ── 各格式 ──────────────────────────────────────────────────────────────────
const cases = [
  ["docx 的标题、段落和表格", async () => {
    const { text } = await readDocument(files.docx, {});
    assert.match(text, /^\[docx\] 共 \d+ 段、1 个表格；标题：季度报告/);
    assert.match(text, /^# 季度报告$/m);
    assert.match(text, /^## 概述$/m);
    assert.match(text, /\| 项目 \| 金额 \|/);
    assert.match(text, /\| 收入 \| 100 \|/);
  }],
  ["xlsx 的表名、单元格和日期", async () => {
    const { text } = await readDocument(files.xlsx, {});
    assert.match(text, /^\[xlsx\] 1 张工作表/);
    assert.match(text, /## 销售/);
    assert.match(text, /\| 月份 \| 金额 \|/);
    assert.match(text, /\| 一月 \| 100 \| 2025-01-01 \|/);
    await assert.rejects(() => readDocument(files.xlsx, { sheet: "没有这张表" }), /没有叫「没有这张表」的工作表/);
  }],
  ["xlsx 的公式格：有缓存值给缓存值，没有缓存值给公式文本（2026-12-15 修；以前公式文本会拼在值前面）", async () => {
    files.formulas = join(root, "formulas.xlsx");
    writeFileSync(
      files.formulas,
      zip({
        "[Content_Types].xml": "<Types/>",
        "xl/workbook.xml": `<workbook><sheets><sheet name="表一" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
        // 一行一种情况，右边的注释是期望读到的值。
        "xl/worksheets/sheet1.xml": `<worksheet><dimension ref="A1:F5"/><sheetData>
          <row r="1"><c r="A1"><v>10</v></c><c r="B1"><v>20</v></c></row>
          <row r="2">
            <c r="A2"><f>A1*2</f><v>999</v></c>
            <c r="B2"><f>A1+A1</f><v>30</v></c>
            <c r="C2" t="e"><f>1/0</f><v>#DIV/0!</v></c>
            <c r="D2" t="b"><f>A1&gt;5</f><v>1</v></c>
            <c r="E2" t="b"><f>A1&gt;50</f><v>0</v></c>
            <c r="F2" t="str"><f>CONCATENATE(A1,"-x")</f><v>10-x</v></c>
          </row>
          <row r="3">
            <c r="A3"><f>A1*2</f><v></v></c>
            <c r="B3" t="b"><f>A1&gt;5</f><v></v></c>
            <c r="C3" t="e"><f>1/0</f><v></v></c>
            <c r="D3"><f>A1*2</f><v/></c>
          </row>
          <row r="4"><c r="A4"><v>3</v></c><c r="B4"><f t="shared" ref="B4:B5" si="0">A4*3</f><v>9</v></c></row>
          <row r="5"><c r="A5"><v>30</v></c><c r="B5"><f t="shared" si="0"/><v>90</v></c><c r="C5"><f t="shared" si="0"/></c></row>
          </sheetData></worksheet>`,
      }),
    );
    const { text } = await readDocument(files.formulas, {});
    const lines = text.split("\n");
    assert.equal(lines[2], "## 表一（5 行 × 6 列）");
    // 第 1 行是普通值；第 2 行是带缓存值的公式格：999（不是 A1*2999）、30（不是 A1+A230）、#DIV/0!（不是 #1/0#DIV/0!，
    // 也不是 ##DIV/0!）、TRUE（不是 FALSE）、10-x（不是 CONCATENATE(…)10-x）。
    assert.equal(lines[4], "| 10 | 20 |  |  |  |  |");
    assert.equal(lines[6], "| 999 | 30 | #DIV/0! | TRUE | FALSE | 10-x |");
    // 空 <v></v>、自闭合 <v/> 都算没有缓存值：给公式文本。t="b" / t="e" 的也要先过这一条（以前读成 FALSE 和 #）。
    assert.equal(lines[7], "| A1*2 | A1>5 | 1/0 | A1*2 |  |  |");
    // 共享公式：主格 B4 带文本，从属格只有 <f t="shared" si="0"/>。有缓存值给缓存值（B5 是 90）；
    // 从属格没有缓存值时公式文本是空的，读出来是空格（C5）。
    assert.equal(lines[8], "| 3 | 9 |  |  |  |  |");
    assert.equal(lines[9], "| 30 | 90 |  |  |  |  |");
    assert.equal(lines.length, 10, text);
    // 第一行说明有几个公式还没算，并指一下 xlsx_calc。
    assert.match(lines[0], /共 5 行.*；5 个公式还没有算好的结果（读到的是公式文本）：要结果就调 xlsx_calc，要把结果补进文件用 xlsx_calc_write$/);
    // 全都有缓存值的表不带这一句。
    assert.doesNotMatch((await readDocument(files.xlsx, {})).text.split("\n")[0], /公式/);
  }],
  ["pptx 的标题和要点", async () => {
    const { text } = await readDocument(files.pptx, {});
    assert.match(text, /^\[pptx\] 共 1 页/);
    assert.match(text, /## 第 1 页：第一页/);
    assert.match(text, /- 要点/);
  }],
  ["odt", async () => {
    const { text } = await readDocument(files.odt, {});
    assert.match(text, /^# 标题$/m);
    assert.match(text, /正文/);
  }],
  ["epub", async () => {
    const { text } = await readDocument(files.epub, {});
    assert.match(text, /共 1 章/);
    assert.match(text, /第一章/);
    assert.match(text, /内容。/);
  }],
  ["rtf（中文靠 \\uN 转义）", async () => {
    const { text } = await readDocument(files.rtf, {});
    assert.match(text, /第一/);
    assert.match(text, /第二/);
  }],
  ["rtf 的行范围：结束行生效（原来一直读到文件末尾，2026-12-07 修）", async () => {
    const many = join(root, "many.rtf");
    // 一、二、三、四、五 各一段。
    writeFileSync(many, [1, 2, 3, 4, 5].map((n) => `\\u${0x4e00 + n}?`).join("\\par"));
    const { text } = await readDocument(many, { range: "2-3" });
    assert.match(text, /^\[rtf\] 5 行；本次 2-3 行；还有 2 行，用 range="4-5" 继续\n\n/);
    const body = text.split("\n\n").slice(1).join("\n\n");
    assert.ok(body.includes("\u4e02") && body.includes("\u4e03"), body);
    assert.ok(!body.includes("\u4e01") && !body.includes("\u4e04") && !body.includes("\u4e05"), body);
    await assert.rejects(() => readDocument(many, { range: "4-2" }), /结束行比开始行小/);
  }],
  ["纯文本的其它后缀读得了：markdown、jsonl、ini、srt（以前被白名单挡在外面，2026-12-07 补）", async () => {
    for (const [name, content] of [["notes.markdown", "# 标题\n正文\n"], ["events.jsonl", '{"a":1}\n{"a":2}\n'], ["app.ini", "[main]\nx=1\n"], ["film.srt", "1\n00:00:01,000 --> 00:00:02,000\n你好\n"]]) {
      const file = join(root, name);
      writeFileSync(file, content);
      const { text } = await readDocument(file, {});
      assert.match(text, new RegExp(`^\\[${name.split(".").pop()}\\] `), name);
    }
    const { text } = await readDocument(join(root, "notes.markdown"), { mode: "outline" });
    assert.match(text, /# 标题/);
  }],
  ["pdf 文本", async () => {
    const { text } = await readDocument(files.pdf, {});
    assert.match(text, /^\[pdf\] 共 1 页/);
    assert.match(text, /Hello PDF 123/);
  }],
  ["pdf 里没有文字层的页：在第一行列出页码，告诉模型用 document_screenshot 逐页看（1.6.0）", async () => {
    const { text } = await readDocument(files.scanned, {});
    assert.equal(text.split("\n")[0], "[pdf] 共 4 页，本次读第 1-4 页；没有文字层的页：2、4（那几页是图，要用 document_screenshot 的 page 参数逐页看）");
    assert.match(text, /first page text/);
    assert.match(text, /third page text/);
    // 有文字的页照常给正文，不再说「需要 OCR」。
    assert.doesNotMatch(text, /需要 OCR|请让用户提供文字版/);
    // 只读其中一页有字的：没有空页就不提这一句。
    assert.equal((await readDocument(files.scanned, { pages: "3" })).text.split("\n")[0], "[pdf] 共 4 页，本次读第 3-3 页；还有更多：pages=\"4-4\"");
  }],
  ["pdf 整份都没有文字层：如实说没有 OCR，并指一条能看图的路（1.6.0）", async () => {
    const { text } = await readDocument(files.allBlank, {});
    assert.match(text, /^\[pdf\] 共 2 页，本次读第 1-2 页；没有文本层（是扫描件或纯图片）\n\n/);
    assert.match(text, /这里没有 OCR/);
    assert.match(text, /document_screenshot/);
    assert.doesNotMatch(text, /需要 OCR，这里做不到；请让用户提供文字版/);
  }],
  ["图片文件：小的把图本身随结果发给模型（1.6.0）", async () => {
    const result = await readDocument(files.png, {});
    assert.equal(result.image.mimeType, "image/png");
    assert.equal(result.image.data, TINY_PNG.toString("base64"));
    assert.equal(result.text, "[png] tiny.png，70 字节，1×1\n\n（图随这条结果一起发给你了。）");
    // base64 不能超过上游放行的 200KiB。
    assert.ok(result.image.data.length <= 200 * 1024);
    assert.equal((await readDocument(files.png, { mode: "info" })).text, "[png] tiny.png，70 字节，1×1\n（只看了文件信息；要读正文请去掉 mode=info）");
    assert.equal((await readDocument(files.png, { mode: "outline" })).text, "[png] tiny.png，70 字节，1×1");
  }],
  ["图片文件：太大的不发图（发了也会被换成占位文字），指一条用 document_screenshot 的路（1.6.0）", async () => {
    const result = await readDocument(files.bigJpg, {});
    assert.equal(result.image, undefined);
    assert.match(result.text, /^\[jpg\] big\.jpg，156 KB，4000×3000\n\n/);
    assert.match(result.text, /document_screenshot/);
  }],
  ["图片的像素尺寸只读文件头：JPEG、PNG、GIF、WebP（三种）、BMP", async () => {
    const png = Buffer.concat([Buffer.alloc(16), Buffer.from([0, 0, 0x03, 0x20, 0, 0, 0x02, 0x58])]); // 800×600
    assert.deepEqual(imageSize(png, "png"), { width: 800, height: 600 });
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x20, 0x03, 0x58, 0x02])]); // 800×600（小端）
    assert.deepEqual(imageSize(gif, "gif"), { width: 800, height: 600 });
    // JPEG：先一段 APP0（16 字节），再一段帧头 SOF0：高 0x02d0=720、宽 0x05,0x00=1280。
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14), Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00]), Buffer.alloc(9)]);
    assert.deepEqual(imageSize(jpg, "jpeg"), { width: 1280, height: 720 });
    const webp = (chunk, body) => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.from(chunk), Buffer.alloc(4), body]);
    assert.deepEqual(imageSize(webp("VP8X", Buffer.concat([Buffer.alloc(4), Buffer.from([0x1f, 0x03, 0x00, 0x57, 0x02, 0x00]), Buffer.alloc(10)])), "webp"), { width: 800, height: 600 }); // 24 位小端：宽-1=799、高-1=599
    assert.deepEqual(imageSize(webp("VP8L", Buffer.concat([Buffer.from([0x2f, 0x1f, 0xc3, 0x95, 0x00]), Buffer.alloc(12)])), "webp"), { width: 800, height: 600 }); // 签名字节 0x2f 之后是 14 位宽-1、14 位高-1
    assert.deepEqual(imageSize(webp("VP8 ", Buffer.concat([Buffer.alloc(3), Buffer.from([0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02]), Buffer.alloc(4)])), "webp"), { width: 800, height: 600 });
    const bmp = Buffer.concat([Buffer.from("BM"), Buffer.alloc(12), Buffer.from([40, 0, 0, 0]), Buffer.from([0x20, 0x03, 0, 0, 0x58, 0x02, 0, 0])]);
    assert.deepEqual(imageSize(bmp, "bmp"), { width: 800, height: 600 });
    // 认不出来就说认不出来，不乱报。
    assert.equal(imageSize(Buffer.from("not an image at all"), "png"), null);
    assert.equal(imageSize(Buffer.from([0x00]), "png"), null);
  }],
  ["GBK 表解码（安卓没有 ICU 时走的那条路）", async () => {
    // 「第一行」的 GBK 字节，直接用随包的表解（不经过 TextDecoder），模拟安卓 small ICU 的情况。
    assert.equal(decodeGbkTable(Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd0, 0xd0])), "第一行");
    assert.equal(decodeGbkTable(Buffer.from("ascii\ntext")), "ascii\ntext");
  }],
  ["GB18030 文本", async () => {
    const { text } = await readDocument(files.gbk, {});
    assert.match(text, /gb18030/);
    assert.match(text, /第一行/);
  }],
  ["旧格式给明确提示", async () => {
    await assert.rejects(() => readDocument(files.legacy, {}), /旧版 Office 格式/);
  }],
  ["给模型看的报错：越界时护栏的英文说明换成中文，别的原样（2026-12-07）", async () => {
    const out = readErrorText(Object.assign(new Error("EACCES: denied by the file access scope, stat '/linkerconfig/ld.config.txt' (allowed: the workspace and the Download folder; change it in Settings > Permissions > File access scope)"), { code: "EACCES" }));
    assert.match(out, /不在允许访问的范围内/);
    assert.match(out, /设置 → 权限 → 文件访问范围/);
    assert.doesNotMatch(out, /file access scope/);
    // 范围里没有的文件：照旧报「不存在」，不说成越界。
    assert.equal(readErrorText(Object.assign(new Error("ENOENT: no such file or directory, stat 'x.docx'"), { code: "ENOENT" })), "ENOENT: no such file or directory, stat 'x.docx'");
    // 别的 EACCES（不是护栏说的）也原样。
    assert.equal(readErrorText(Object.assign(new Error("EACCES: permission denied, open 'x'"), { code: "EACCES" })), "EACCES: permission denied, open 'x'");
  }],
  ["不认识的后缀给明确提示", async () => {
    const unknown = join(root, "x.bin");
    writeFileSync(unknown, "x");
    await assert.rejects(() => readDocument(unknown, {}), /不认识的文件类型/);
  }],
  ["mode=info 只看信息", async () => {
    const { text } = await readDocument(files.docx, { mode: "info" });
    assert.match(text, /^\[docx\] report\.docx/);
  }],
  ["mode=outline 只给结构：docx 的段落/表格数和标题目录", async () => {
    const { text } = await readDocument(files.docx, { mode: "outline" });
    assert.equal(text, "[docx] 共 3 段、1 个表格；标题：季度报告\n\n# 季度报告\n## 概述");
  }],
  ["mode=outline：xlsx 列出全部工作表和行列数", async () => {
    const { text } = await readDocument(files.xlsx, { mode: "outline" });
    assert.equal(text, "[xlsx] 1 张工作表：销售\n\n## 销售（2 行 × 3 列）");
  }],
  ["mode=outline：pptx 每页的标题", async () => {
    const { text } = await readDocument(files.pptx, { mode: "outline" });
    assert.equal(text, "[pptx] 共 1 页\n\n第 1 页：第一页");
  }],
  ["mode=outline：pdf 只报页数", async () => {
    const { text } = await readDocument(files.pdf, { mode: "outline" });
    assert.equal(text, "[pdf] 共 1 页");
  }],
  ["mode=outline：odt 的标题目录", async () => {
    const { text } = await readDocument(files.odt, { mode: "outline" });
    assert.equal(text, "[odt] 共 2 段\n\n# 标题");
  }],
  ["mode=outline：epub 的章数和每章标题", async () => {
    const { text } = await readDocument(files.epub, { mode: "outline" });
    assert.equal(text, "[epub] 共 1 章\n\n第 1 章：第一章");
  }],
  ["mode=outline：rtf 没有结构，只报行数", async () => {
    const { text } = await readDocument(files.rtf, { mode: "outline" });
    assert.match(text, /^\[rtf\] 共 \d+ 行（rtf 没有结构信息，用 range 参数分段读）$/);
  }],
  ["mode=outline：纯文本的行数、Markdown 的标题目录、CSV 的表头", async () => {
    assert.equal((await readDocument(files.gbk, { mode: "outline" })).text, "[txt] 共 3 行；按 gb18030 解码");
    const md = join(root, "notes.md");
    writeFileSync(md, "# 标题一\n\n正文\n\n## 小节\n");
    assert.equal((await readDocument(md, { mode: "outline" })).text, "[md] 共 6 行\n\n# 标题一\n## 小节");
    const csv = join(root, "data.csv");
    writeFileSync(csv, "name,amount\na,1\n");
    assert.equal((await readDocument(csv, { mode: "outline" })).text, "[csv] 共 3 行\n\n表头（2 列）：name,amount");
  }],
];
for (const [name, body] of cases) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    fail(name, error);
  }
}

// lint.rFonts 正反例（字体名只从 <w:rFonts> 属性取，<w:lang w:eastAsia="…"> 里的值是语言代码，不是字体名）。
await testAsync("lint.rFonts：rFonts eastAsia + w:lang zh-Hans 不误报；中文但 rFonts 全无 eastAsia 仍提示；非白名单字体仍提示", async () => {
  const writeFontDocx = (name, rPrXml, text, stylesXml) => {
    const file = join(root, name);
    writeFileSync(file, zip({
      "[Content_Types].xml": "<Types/>",
      "_rels/.rels": '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      "docProps/core.xml": "<cp><dc:title>字体检查</dc:title></cp>",
      "word/document.xml": `<w:document xmlns:w="w"><w:body><w:p><w:r>${rPrXml}<w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      "word/styles.xml": stylesXml,
    }));
    return file;
  };
  const missingEastAsia = "处字体声明都没写东亚字体（w:eastAsia）";
  const nonWhitelist = "多数电脑上没有的字体";

  // 1. 正例：rFonts 写了合法 w:eastAsia，另有 <w:lang w:eastAsia="zh-Hans">——zh-Hans 是语言代码，不能当成非白名单字体误报。
  const good = lintDocument(writeFontDocx(
    "rfonts-good.docx",
    '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/><w:lang w:val="en-US" w:eastAsia="zh-Hans"/></w:rPr>',
    "中文正文 English",
    '<w:styles xmlns:w="w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/><w:lang w:val="en-US" w:eastAsia="zh-Hans" w:bidi="ar-SA"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>',
  ));
  assert.equal(good.must.length, 0, good.text);
  assert.equal(good.should.length, 0, `合法 rFonts eastAsia + w:lang zh-Hans 不该误报：\n${good.text}`);
  assert.ok(good.checked.includes("中文字体"), "有中文且有 rFonts，应当查了中文字体");
  assert.ok(good.text.includes("没有发现问题"), good.text);

  // 2. 反例一：正文有中文，但 rFonts 全无 w:eastAsia（即便 <w:lang> 写了 w:eastAsia="zh-Hans" 也不能顶替 rFonts 的东亚字体）。
  const noEastAsia = lintDocument(writeFontDocx(
    "rfonts-no-eastasia.docx",
    '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:lang w:val="en-US" w:eastAsia="zh-Hans"/></w:rPr>',
    "这是一段中文正文",
    '<w:styles xmlns:w="w"><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr></w:styles>',
  ));
  assert.equal(noEastAsia.must.length, 0, noEastAsia.text);
  assert.ok(noEastAsia.should.some((item) => item.includes(`2 ${missingEastAsia}`)),
    `中文但 rFonts 全无 eastAsia 应当提示 2 处都没写东亚字体：\n${noEastAsia.text}`);
  assert.ok(!noEastAsia.should.some((item) => item.includes(nonWhitelist)),
    `zh-Hans 是语言代码，不该被当成非白名单字体报出来：\n${noEastAsia.text}`);

  // 3. 反例二：rFonts 写了非白名单字体（eastAsia 已写宋体）——仍提示非白名单字体，且不误报东亚字体缺失、不把 w:lang 算进字体。
  const badFont = lintDocument(writeFontDocx(
    "rfonts-bad-font.docx",
    '<w:rPr><w:rFonts w:ascii="Comic Sans MS" w:hAnsi="Comic Sans MS" w:eastAsia="宋体"/><w:lang w:eastAsia="zh-Hans"/></w:rPr>',
    "中文字体测试",
    '<w:styles xmlns:w="w"><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="宋体"/></w:rPr></w:styles>',
  ));
  assert.equal(badFont.must.length, 0, badFont.text);
  assert.ok(badFont.should.some((item) => item.includes(nonWhitelist) && item.includes("Comic Sans MS")),
    `非白名单字体仍应提示：\n${badFont.text}`);
  assert.ok(!badFont.should.some((item) => item.includes(missingEastAsia)),
    `已写 w:eastAsia="宋体" 时不该再提示缺东亚字体：\n${badFont.text}`);
  assert.ok(!badFont.text.includes("zh-Hans"), `w:lang 的 zh-Hans 不该出现在字体自检结果里：\n${badFont.text}`);
});

// ── 真实组合链数据测试：Pandoc 在 pad 上真实生成的 DOCX / .tex 与 LaTeX 编出的 PDF 作为固定数据样件（不执行任何外部二进制），
// 用仓库真实的 engine/documents 读取器和 lint 在工作区目录里实跑回读与自检，核对 cli-pandoc 技能写的工作链边界。
const PANDOC_FIXTURE_DIR = join(engineDir, "..", "tools", "test-fixtures", "pandoc");
const PANDOC_FIXTURES = {
  "acceptance.docx": "2d4c8df540bb473be5f404184ede240a850f9308b1ca4c0b9ed287d41d3bc8fd",
  "acceptance.tex": "e0577567df8514c6f70cc2a1813d03390f621ff1860b32991e6b359ab216690e",
  "zcode-image.pdf": "15ea48c57df89e47945e050ff71deb23b704c474ffdb1b4c03ed5c7def847e30",
};
const sha256File = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

await testAsync("组合链（真实 Pandoc DOCX → 工作区交接 → read_document 与 docx_lint）：正文表格可读、outline 不给正文、样式附件与字体自检联动", async () => {
  for (const [name, digest] of Object.entries(PANDOC_FIXTURES)) {
    assert.equal(sha256File(join(PANDOC_FIXTURE_DIR, name)), digest, `测试样件 ${name} 的 sha256 被改动`);
  }
  // 模拟真实链的工作区交接位置：上游产物落在工作区 .zcode/artifacts/pandoc/，而不是工具家或 $TMPDIR。
  const workspace = join(root, "ws-pandoc-docx-chain");
  const artifactDir = join(workspace, ".zcode", "artifacts", "pandoc");
  mkdirSync(artifactDir, { recursive: true });
  const docxPath = join(artifactDir, "acceptance.docx");
  copyFileSync(join(PANDOC_FIXTURE_DIR, "acceptance.docx"), docxPath);

  // 1. docx_lint 真实自检：must 清零，只剩长文档 TOC 建议（是建议、不是故障），且「中文字体」检查确实执行了。
  const lint = lintDocument(docxPath);
  assert.deepEqual(lint.must, [], `真实 Pandoc DOCX 不该有必须改项：${lint.text}`);
  assert.deepEqual(lint.should, ["有 4 个标题但没有目录（TOC 域）：长文档建议加目录"], `建议项应与技能描述一致：${lint.text}`);
  assert.ok(lint.checked.includes("中文字体"), "docx_lint 应检查中文字体");
  assert.ok(!lint.text.includes("zh-Hans"), "w:lang 的语言代码不能出现在 lint 结果里");

  // 2. read_document 默认模式读正文和表格；mode="outline" 只给标题结构、不含正文句子（钉住技能里的回读纪律）。
  const body = await readDocument(docxPath);
  for (const needle of ["Pandoc 工作链验证", "这是一段包含", "粗体、斜体、行内代码", "和中文的内容", "| Pandoc | Markdown | DOCX |", "外置 LaTeX | LaTeX | PDF"]) {
    assert.ok(body.text.includes(needle), `默认模式读回的 DOCX 正文缺「${needle}」：\n${body.text}`);
  }
  const outline = await readDocument(docxPath, { mode: "outline" });
  assert.ok(outline.text.includes("# Pandoc 工作链验证") && outline.text.includes("## 一级标题"), "outline 应给标题目录");
  assert.ok(!outline.text.includes("这是一段包含"), `outline 不该含正文段落：\n${outline.text}`);

  // 3. styles.xml 附件与 lint 联动：这个样件里的 styles.xml 就是改过东亚字体的版本；把 13 处 w:eastAsia="宋体" 抹掉（还原成包里原始默认样式），
  //    同一个 lint 立即报 13 处没写东亚字体——证明附件修的就是 lint 检查的那一项，而不是靠删语言标签掩盖。
  const z = openZip(docxPath, LIMITS);
  try {
    const styles = z.readText("word/styles.xml");
    assert.equal((styles.match(/<w:rFonts\b/g) || []).length, 13, "Pandoc 默认 reference 应有 13 处 rFonts");
    assert.equal((styles.match(/w:eastAsia="宋体"/g) || []).length, 13, "生成器附件应给 13 处 rFonts 补上 w:eastAsia=\"宋体\"");
    const stripped = styles.replace(/ w:eastAsia="宋体"/g, "");
    const unpatchedCopy = join(artifactDir, "unpatched-styles.docx");
    rewriteZip(z, new Map([["word/styles.xml", Buffer.from(stripped, "utf8")]]), unpatchedCopy);
    const badLint = lintDocument(unpatchedCopy);
    assert.equal(badLint.must.length, 0, "字体缺声明属于 should 建议，不是结构 must 损坏");
    assert.ok(badLint.should.some((s) => s.includes("13 处") && s.includes("都没写东亚字体")), `抹掉 w:eastAsia 后应报 13 处缺东亚字体：\n${badLint.text}`);
  } finally {
    z.close();
  }
});

await testAsync("组合链（Pandoc → tex → LaTeX → PDF → read_document）：真实 LaTeX PDF 文字层默认可读，PDF outline 只报页数一行字都不抽；默认模板字体指令与已编 .tex 一致", async () => {
  const workspace = join(root, "ws-pandoc-pdf-chain");
  const artifactDir = join(workspace, ".zcode", "artifacts", "pandoc");
  mkdirSync(artifactDir, { recursive: true });
  const pdfPath = join(artifactDir, "zcode-image.pdf");
  copyFileSync(join(PANDOC_FIXTURE_DIR, "zcode-image.pdf"), pdfPath);

  // 1. read_document 默认模式：能从真实 XeLaTeX 产物里抽出中文文字层（证明可选文字 PDF 用默认模式回读有效）。
  const body = await readDocument(pdfPath, { pages: "1" });
  for (const needle of ["图文 PDF 工作链", "中文粗体", "中文斜体", "中文等宽", "蓝橙测试图"]) {
    assert.ok(body.text.includes(needle), `PDF 默认模式应抽出文字「${needle}」：\n${body.text}`);
  }

  // 2. mode="outline" 对 PDF 只返回页数元信息，正文一个字都没有（审查点：不能用 outline 确认文字可选）。
  const outline = await readDocument(pdfPath, { mode: "outline" });
  assert.equal(outline.text.trim(), "[pdf] 共 1 页", `PDF outline 应只有页数摘要，实际：${JSON.stringify(outline.text)}`);
  assert.ok(!outline.text.includes("图文") && !outline.text.includes("中文"), "PDF outline 绝不能带正文文字");

  // 3. 技能写的「默认 CJKmainfont 与显式 -V 等价」交叉核对：已真机编出 PDF 的 acceptance.tex 里 \setCJKmainfont 行，
  //    必须和 zcode.latex 默认分支（CJKoptions 为空时）展开的指令内容完全一致（属性列表与字体文件名逐字相同）。
  const tex = readFileSync(join(PANDOC_FIXTURE_DIR, "acceptance.tex"), "utf8");
  assert.ok(!/\\usepackage(?:\[[^\]]*\])?\{lmodern\}/.test(tex), "真机已编 PDF 的 .tex 不该引 lmodern");
  assert.ok(tex.includes("\\usepackage{xeCJK}"), "acceptance.tex 应加载 xeCJK");
  const renderedDefaultMain = "\\setCJKmainfont[BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolSong-Bold.otf]{FandolSong-Regular.otf}";
  assert.ok(tex.includes(renderedDefaultMain), `已编译的 acceptance.tex 里应有这条主字体设置：${renderedDefaultMain}`);
  const template = readFileSync(join(engineDir, "cli", "pandoc-support", "usr/share/pandoc/data/templates/zcode.latex"), "utf8");
  // 默认分支的模板源码去掉 CJKoptions 条件段（空 CJKoptions 时 $if(CJKoptions)$,$endif$ 和 $for(CJKoptions)$...$endfor$ 都展开为空）应当恰好得到上面的指令。
  const branchMatch = template.match(/\$else\$\n\s+(\\setCJKmainfont\[[^\]]+\]\{FandolSong-Regular\.otf\})\n\s+\$endif\$/);
  assert.ok(branchMatch, "zcode.latex 里没找到 CJKmainfont 默认 FandolSong 分支");
  const expandedDefault = branchMatch[1]
    .replace(/\$if\(CJKoptions\)\$,\$endif\$/g, "")
    .replace(/\$for\(CJKoptions\)\$[\s\S]*?\$endfor\$/g, "");
  assert.equal(expandedDefault, renderedDefaultMain, "模板默认分支展开后的 \\setCJKmainfont 必须与已真机编译的 acceptance.tex 主字体指令一致");
});

await testAsync("工作区模型转递链（OCR 文本 / Python 汇总 / ImageMagick 图 / HTML）在工作区目录落盘后能被内置读取器接住；非工作区工具路径不归文档桥", async () => {
  // 不启动外部工具、不联网安装：模拟各上游工具按技能要求把产物写进当前工作区的交接目录，验证交接文件本身可被内置工具读取，
  // 以及技能要求的交接位置确实是当前工作区（文档桥 document_screenshot/document_pdf 的固定根包含当前工作区，工具家 / $TMPDIR 不在其中）。
  const workspace = join(root, "ws-handoff-chain");
  const handoffDir = join(workspace, ".zcode", "artifacts", "handoff");
  mkdirSync(handoffDir, { recursive: true });

  // OCR 文字落 .txt 后整理成 Markdown（对应技能里 ocr → ocr.md → pandoc 的中间态）与 Python 汇总 CSV：read_document 都能在工作区读到。
  const ocrTxt = join(handoffDir, "ocr.txt");
  const ocrMd = join(handoffDir, "ocr.md");
  const summaryCsv = join(handoffDir, "summary.csv");
  writeFileSync(ocrTxt, "扫描页第一行中文\n第二行要点\n", "utf8");
  writeFileSync(ocrMd, "# OCR 整理稿\n\n扫描页第一行中文\n\n第二行要点\n", "utf8");
  writeFileSync(summaryCsv, "名称,数量\n甲,12\n乙,7\n", "utf8");
  assert.ok((await readDocument(ocrMd)).text.includes("扫描页第一行中文"), "OCR 交接 Markdown 在工作区应可读");
  assert.ok((await readDocument(summaryCsv)).text.includes("名称"), "Python 汇总 CSV 在工作区应可读");

  // Pandoc 输出 HTML 交内置浏览器前的中间态：read_document 能按文本读，且 skill 说明 browser_open 收绝对路径。
  const htmlPath = join(workspace, "out.html");
  writeFileSync(htmlPath, '<html lang="zh-Hans"><body><h1>标题</h1><p>中文正文</p></body></html>\n', "utf8");
  assert.ok((await readDocument(htmlPath)).text.includes("中文正文"), "HTML 产物在工作区可读");

  // 路径纪律：工作区路径必须严格落在 workspace 下面（不以 .. 逃逸、不借用 /tmp 根外的目录当交接位）。
  const relHandoff = ".zcode/artifacts/handoff/ocr.md";
  const resolvedHandoff = resolve(workspace, relHandoff);
  assert.ok(resolvedHandoff.startsWith(`${resolve(workspace)}/`), "交接相对路径必须解析在当前工作区内部");
  assert.ok(!existsSync(join(handoffDir, "..", "..", "..", "..", "outside-workspace-marker")), "交接目录外不额外写文件");

  // 同步钉住工具桥代码里的格式白名单：engine/browser-mcp.mjs 的 document_screenshot / document_pdf 挂在 zcode-browser 服务，
  // 而 read_document / docx_lint 在 zcode-documents 服务（读源码结构断言，防技能把归属写串）。
  const browserMcp = readFileSync(join(engineDir, "browser-mcp.mjs"), "utf8");
  const docsServer = readFileSync(join(engineDir, "documents", "server.mjs"), "utf8");
  assert.ok(browserMcp.includes('name: "document_pdf"') && browserMcp.includes('name: "document_screenshot"'), "document_pdf / document_screenshot 应在 browser-mcp.mjs");
  assert.ok(browserMcp.includes('name: "browser_pdf"') && browserMcp.includes('name: "browser_open"'), "browser_pdf / browser_open 应在 browser-mcp.mjs");
  assert.ok(browserMcp.includes('serverInfo: { name: "zcode-browser"'), "browser-mcp.mjs 的服务名应为 zcode-browser");
  assert.ok(docsServer.includes('serverInfo: { name: "zcode-documents"') && docsServer.includes('"read_document"'), "read_document 应在 zcode-documents 服务");
});


test("登记进 ZCode 配置：一个服务器；读、自检和只算不写的 xlsx_calc 在免确认清单里，写回的 xlsx_calc_write 不在", () => {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
  const config = JSON.parse(readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8"));
  const server = config.mcp.servers.zcode_documents;
  assert.equal(server.enabled, true);
  assert.equal(server.command, process.execPath);
  assert.deepEqual(server.args, [join(engineDir, "documents", "server.mjs")]);
  assert.ok(server.timeoutMs >= 60000);
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__read_document"));
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__present_file"), "present_file 只校验不写文件，应免确认");
  // 1.6.8：只算不写的 xlsx_calc 免确认；会改用户文件的 xlsx_calc_write 每次都要用户确认，不能进清单。
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__xlsx_calc"), "xlsx_calc 只算不写，应该免确认");
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__xlsx_calc_write"), "xlsx_calc_write 会就地改用户的文件，不能免确认");
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__document_review"), "document_review 只读，应免确认");
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__document_diff"), "document_diff 只读，应免确认");
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__document_edit"), "document_edit 每次都要用户确认，绝不能免确认");
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
});

test("present_file 与 Android 卡片使用同一份扩展名集合", () => {
  const artifactSource = readFileSync(join(engineDir, "..", "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "conversation", "Artifacts.kt"), "utf8");
  const androidExtensions = [];
  for (const name of ["DOCUMENTS", "IMAGES", "VIDEOS", "AUDIOS", "OTHERS"]) {
    const block = artifactSource.match(new RegExp(`private val ${name} = setOf\\(([^)]*)\\)`));
    assert.ok(block, `Android 卡片缺少 ${name}`);
    for (const match of block[1].matchAll(/"([^"]+)"/g)) androidExtensions.push(match[1]);
  }
  assert.deepEqual([...new Set(androidExtensions)].sort(), [...PRESENT_FILE_EXTENSIONS].sort());
});

// 1.6.1：浏览器的 document_pdf 和文档服务登记在同一个清单里。登记文档服务只能「并进去」，
// 不能把浏览器已经登记的工具（包括 document_pdf）冲掉，否则那些工具又会变成每次都要用户点确认。
test("登记文档服务时不冲掉已经登记的浏览器工具（含 document_pdf），并把以前可能留下的写回工具从免确认里拿掉", () => {
  const home = join(root, "home-merge");
  const file = join(home, ".zcode", "cli", "config.json");
  mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      mcp: { servers: { zcode_browser: { enabled: true, timeoutMs: 190000 } } },
      permission: {
        allowedTools: ["mcp__zcode_browser__browser_open", "mcp__zcode_browser__document_pdf", "mcp__zcode_documents__xlsx_calc_write", "mcp__zcode_documents__document_edit"],
      },
    }),
  );
  registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
  const config = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_browser__browser_open"));
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_browser__document_pdf"), "登记文档服务不能把 document_pdf 从免确认清单里冲掉");
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__read_document"));
  // 1.6.8：以前的配置里要是留过写回那个工具的名字，登记时要拿掉（回到「每次要确认」）。
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__xlsx_calc_write"), "xlsx_calc_write 不能留在免确认清单里");
  assert.ok(!config.permission.allowedTools.includes("mcp__zcode_documents__document_edit"), "document_edit 不能留在免确认清单里（即使旧配置曾写入）");
  // 浏览器那条服务器配置本身也原样留着。
  assert.deepEqual(config.mcp.servers.zcode_browser, { enabled: true, timeoutMs: 190000 });
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
});

// ── 算公式（1.6.8）：适配层、写回、改写 zip ──────────────────────────────────

const enginePackage = join(engineDir, "vendor", "office", "node_modules", "xlsx-calc");
assert.ok(existsSync(join(enginePackage, "index.js")), `缺少公式引擎（${enginePackage}）：先跑 node tools/build-office-bundles.mjs`);
const engine = createRequire(import.meta.url)(enginePackage);

/** 只有一张表的工作簿。names：定义名称 [名字, 引用, localSheetId?]。 */
function simpleWorkbook(sheetXml, { name = "表", names = [] } = {}) {
  const defined = names.map(([definedName, ref, localSheetId]) => `<definedName name="${definedName}"${localSheetId === undefined ? "" : ` localSheetId="${localSheetId}"`}>${ref}</definedName>`).join("");
  return zip({
    "[Content_Types].xml": "<Types/>",
    "xl/workbook.xml": `<workbook><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets>${defined ? `<definedNames>${defined}</definedNames>` : ""}</workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": sheetXml,
  });
}

/**
 * 一份覆盖各种公式格的工作簿（表一 + 汇总）：
 * 数字 / 布尔 / 错误 / 文字 / 日期、共享公式的主格和从属格（从属格只有自闭合的 <f t="shared" si="0"/>）、
 * 原来就有缓存值的、这里没有的函数、跨表引用和定义名称。
 */
const CALC_SHEET = `<worksheet><dimension ref="A1:D7"/><sheetData>
<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c><c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>
<row r="2"><c r="A2"><f>A1+B1</f><v></v></c><c r="B2"><f>A1&gt;B1</f></c><c r="C2" t="e"><f>1/0</f><v></v></c></row>
<row r="3"><c r="A3" t="str"><f>CONCATENATE("a","&amp;","b")</f><v></v></c><c r="B3"><f>0.1+0.2</f><v></v></c><c r="C3"><f>DATE(2026,12,14)</f><v></v></c></row>
<row r="4"><c r="A4"><v>10</v></c><c r="B4"><f t="shared" ref="B4:B6" si="0">A4*3</f><v></v></c></row>
<row r="5"><c r="A5"><v>20</v></c><c r="B5"><f t="shared" si="0"/><v></v></c></row>
<row r="6"><c r="A6"><v>7</v></c><c r="B6"><f t="shared" si="0"/></c></row>
<row r="7"><c r="A7"><f>A1*2</f><v>999</v></c><c r="C7"><f>XLOOKUP(A1,A1:A1,B1:B1)</f><v></v></c><c r="D7"><f>A7+B1</f><v></v></c></row>
</sheetData></worksheet>`;
function calcWorkbook() {
  return zip({
    "[Content_Types].xml": "<Types/>",
    "_rels/.rels": `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "docProps/app.xml": "<Properties><Application>x</Application></Properties>",
    "xl/workbook.xml": `<workbook><sheets><sheet name="表一" sheetId="1" r:id="rId1"/><sheet name="汇总" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="倍数">表一!$C$1</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet><fonts><font><sz val="11"/></font></fonts></styleSheet>`,
    "xl/worksheets/sheet1.xml": CALC_SHEET,
    "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" s="0"><f>表一!A2*倍数</f><v></v></c></row></sheetData></worksheet>`,
  });
}

/** 让引擎算很久的表：rows 行数值，formulaCount 个「整列求和」（每一格都把整列走一遍）。 */
function heavyWorkbook(rows, formulaCount) {
  let data = "";
  for (let row = 1; row <= rows; row++) {
    data += `<row r="${row}"><c r="A${row}"><v>${row}</v></c>${row <= formulaCount ? `<c r="B${row}"><f>SUM($A$1:$A$${rows})</f><v></v></c>` : ""}</row>`;
  }
  return simpleWorkbook(`<worksheet><sheetData>${data}</sheetData></worksheet>`);
}

/** 在本进程里（不开 worker）算一份工作簿的字节。 */
function calcOf(bytes) {
  const zip = openZipFromBytes(bytes);
  const model = loadModel(zip);
  const result = calculate(model, engine);
  return { zip, model, result };
}
/** openZip 只收路径：写进临时文件再打开。用完要 close。 */
function openZipFromBytes(bytes, name = "in.xlsx") {
  const file = join(root, name);
  writeFileSync(file, bytes);
  return openZip(file, LIMITS);
}
/** 工作表里的一个格子（原样的 XML）。 */
function cellXml(xml, ref) {
  const match = new RegExp(`<c r="${ref}"(?:[^>]*>[\\s\\S]*?</c>|[^>]*/>)`).exec(xml);
  assert.ok(match, `找不到格子 ${ref}`);
  return match[0];
}
const stripCells = (xml) => xml.replace(/<c r="[A-Z]+\d+"[^>]*>[\s\S]*?<\/c>/g, "").replace(/<c r="[A-Z]+\d+"[^>]*\/>/g, "");

await testAsync("算公式：交给引擎之前的规范化、半截范围、范围限额、共享公式平移", () => {
  assert.equal(normalizeFormula('_xlfn.SUMIFS(a1:a4,">2")'), 'SUMIFS(A1:A4,">2")');
  assert.equal(normalizeFormula("_xlfn.SINGLE.MAX(a1:a4)"), "MAX(A1:A4)");
  assert.equal(normalizeFormula("sum(a1:a4)+if(a1>0,1,0)"), "SUM(A1:A4)+IF(A1>0,1,0)");
  // 字符串里、带引号的表名、定义名称都不动。
  assert.equal(normalizeFormula("'My Sheet'!a1+税率*a1+myName1"), "'My Sheet'!A1+税率*A1+myName1");
  assert.equal(normalizeFormula('"a1 & SUM" & a1'), '"a1 & SUM" & A1');
  for (const [formula, expected] of [["SUM(A2:A)", true], ["SUM(A1:B)", true], ["SUM(A:A)", false], ["SUM(A1:A4)", false], ['CONCATENATE("A2:A")', false]]) {
    assert.equal(isHalfOpenRange(normalizeFormula(formula)), expected, formula);
  }
  // 范围限额：开放式的按这张表的已用区域封顶，写死的按写的算。
  assert.equal(rangeTooBig("SUM(A1:A1048576)", null), "A1:A1048576");
  assert.equal(rangeTooBig("SUM(A:A)", { maxRow: 100, maxCol: 5 }), null);
  assert.equal(rangeTooBig("SUM(A1:A300000)", { maxRow: 300000, maxCol: 5 }), null);
  assert.match(rangeTooBig("SUM(A1:B2,Sheet9!C1:C4000000)", { maxRow: 10, maxCol: 3 }), /C1:C4000000/);
  // 共享公式的从属格：相对引用跟着挪，带 $ 的不动，字符串里的不动。
  assert.equal(shiftFormula("A$1+B2+$C3", 2, 1), "B$1+C4+$C5");
  assert.equal(shiftFormula('"A1"&A1', 0, 1), '"A1"&B1');
});

await testAsync("算公式：记号校验——引擎会悄悄给错值的写法不算（没定义的名字、空格交集、全角标点、原型成员名）", () => {
  const names = { exact: new Set(["税率", "Pi", "区域", "Tax.Rate"]), lower: new Map([["税率", "税率"], ["pi", "Pi"], ["区域", "区域"], ["tax.rate", "Tax.Rate"]]), local: new Set(["局部名"]) };
  const problem = (formula) => formulaProblem(normalizeFormula(formula), names);
  // 正常写法都要放过，不然好端端的公式被报成「算不了」。
  for (const formula of [
    "SUM(A:A)", "SUM($A:$C)", "SUM(明细!A:A)", "SUM(1:1)", "SUM(A1:A4)", "A1+B2", "IF(A1>0,\"是\",\"否\")", "税率*A1", "Pi*2", "SUM(区域)", "SUM(A1, B2)",
    "IF(A1 > 0, 1, 2)", "$A$1:$B$2", "明细!A1", "'My Sheet'!A1+1", "'A:B'!A1", "TRUE", "1e5", ".5", "A1%", "SUM($A$1:$A$5000)", "IFERROR(1/0,0)",
    '_xlfn.SUMIFS(A1:A4,">2")', 'TEXT(D22,"0.00")', "IF(A1,\"(\",\")\")", "IF(A1,\"，{@[#]}\")", 'IF(A1,"它\'s","“x”")', "A1<>\"\"", "SUM(A1:A2)\n+B1",
  ]) {
    assert.equal(problem(formula), null, `不该拦：=${formula}`);
  }
  // 引擎遇到这些不报错：整条公式是它不认的记号时把公式当文字返回（=FOO → "FOO"、=A1 B1 → "A1B1"），在函数参数里当成空格
  // （SUM(FOO) → 0）、SUM(A1，A2) 算成 0。Excel 里是 #NAME? / #VALUE!。只算不写只是报告里一个错值，写回就是往用户文件里写错值。
  for (const [formula, reason] of [
    ["FOO", /名字「FOO」没有定义/],
    ["总计", /名字「总计」没有定义/],
    ["CONSTRUCTOR", /名字「CONSTRUCTOR」没有定义/],
    ["A1.constructor", /名字「A1.constructor」没有定义/],
    ["SUM(FOO)", /名字「FOO」没有定义/],
    ["IF(A1,是,否)", /名字「是」没有定义/],
    ["A1 B1", /空格表示交集/],
    ["SUM(A1:A2 B1:B2)", /空格表示交集/],
    ["SUM(A1，A2)", /认不了的字符「，」/],
    ["SUM(A1（A2）)", /认不了的字符「（」/],
    ["=#REF!".slice(1), /直接写着 #REF!/],
    ["A1#", /# 号的引用/],
    ["Table1[金额]", /结构化引用/],
    ["A1..A2", /范围写法不对/],
    ["SUM(@A1:A5)", /隐式交集/],
    ["SUM({1,2,3})", /数组常量/],
    ["PI*2", /大小写不一样/],
    ["局部名+1", /局部名称/],
    ["Tax.Rate*10", /名字「Tax.Rate」里带点或空格/],
  ]) {
    assert.match(problem(formula) ?? "", reason, `=${formula}`);
  }
});

await testAsync("算公式：数字按 15 位有效数字写，错误名走白名单，写不进文件的结果不写", () => {
  assert.equal(formatNumber(0.1 + 0.2), "0.3", "不写 JS 的原文 0.30000000000000004");
  assert.equal(formatNumber(1965.6000000000001), "1965.6");
  assert.equal(formatNumber(0.000992063492063492), "0.000992063492063492", "本来就在 15 位有效数字以内的原样写");
  assert.equal(formatNumber(630), "630");
  assert.equal(formatNumber(1.5), "1.5");
  assert.equal(formatNumber(1e21), "1" + "0".repeat(21), "不写 1e+21 这种科学计数法");
  assert.equal(formatNumber(1.5e-8), "0.000000015");
  assert.equal(formatNumber(Infinity), null);
  assert.equal(formatNumber(NaN), null);
  // 错误值：Excel 认的 7 个才写进文件；引擎自己的 #GETTING_DATA / #CALC! / #ERROR! 只在报告里列，不写。
  assert.deepEqual(serializeValue({ t: "e", w: "#DIV/0!" }, 7), { type: "e", text: "#DIV/0!" });
  for (const name of ["#GETTING_DATA", "#CALC!", "#ERROR!"]) assert.equal(serializeValue({ t: "e", w: name }, 0), null, name);
  assert.deepEqual(serializeValue({ t: "b" }, false), { type: "b", text: "0" });
  assert.deepEqual(serializeValue({ t: "str" }, "a<&>b"), { type: "str", text: "a&lt;&amp;&gt;b" });
  assert.deepEqual(serializeValue({ t: "str" }, "a\u0000\u0008b\u001fc"), { type: "str", text: "abc" }, "XML 不许的控制字符去掉");
  assert.equal(serializeValue({ t: "str" }, "x".repeat(32768)), null, "超过 32767 个字符的不写");
  assert.deepEqual(serializeValue({ t: "n" }, [42]), { type: "n", text: "42" }, "只有一个元素的数组拆出来（INDEX 给的是 [值]）");
  assert.equal(serializeValue({ t: "n" }, [[1, 2]]), null, "矩阵不写");
  assert.equal(serializeValue({ t: "n" }, NaN), null);
  // 日期按本地时间的年月日算序列号（直接减 UTC 的 1899-12-30，东八区的日期会倒退一天）。
  assert.deepEqual(serializeValue({ t: "n" }, new Date(2026, 11, 14)), { type: "n", text: "46370" });
});

await testAsync("算公式并写回：只补没有缓存值的格子，自闭合的 <f/> 不丢，别的字节不动", async () => {
  const file = join(root, "calc.xlsx");
  writeFileSync(file, calcWorkbook());
  // lint 查得出公式格里的错误值（<c t="e"> 和 <v> 之间隔着 <f>，以前用正则匹配不到），提示语指到 xlsx_calc。
  const before = lintDocument(file);
  assert.match(before.text, /必须改：\n1\. 有 1 个错误值.*调 xlsx_calc/);
  assert.match(before.text, /建议改：\n1\. 有 14 个公式，其中 12 个还没有算好的结果.*xlsx_calc_write/s);

  const { zip, model, result } = calcOf(calcWorkbook());
  assert.equal(result.targets.length, 12, "交给引擎的应该正好是没有缓存值的 12 个公式格");
  assert.equal(result.cachedFormulas, 2, "D1 和 A7 原来就有缓存值，不重算");
  assert.deepEqual(result.counted, { computed: 10, errors: 1, untouched: 1 });
  assert.deepEqual(result.unsupported.map((item) => item.functions), [["XLOOKUP"]]);
  // D7 = A7+B1 用的是文件里缓存的 999（不是 A1*2 算出来的 2）：Excel 存下来的数优先。
  const valueOf = (ref) => {
    const target = result.targets.find((item) => item.sheet === "表一" && item.ref === ref);
    return target ? showValueForTest(target.entry) : undefined;
  };
  assert.equal(valueOf("D7"), 1001);

  const out = join(root, "calc.out.xlsx");
  const written = writeBack(model, result, out);
  zip.close();
  assert.equal(written.written.length, 11, "算出来的 10 个加上错误值那 1 个写回去（#DIV/0! 也是合法的缓存值）；没有的函数那格不写");
  assert.equal(written.replaced, 2, "只改了两个工作表这两个 zip 条目");
  const a = openZip(file, LIMITS);
  const b = openZip(out, LIMITS);
  assert.deepEqual(b.names, a.names, "条目不能多也不能少");
  for (const name of a.names) {
    const changed = ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"].includes(name);
    assert.equal(Buffer.compare(a.read(name), b.read(name)) !== 0, changed, `${name}${changed ? "应该变了" : "应该逐字节不变"}`);
  }
  const sheet = b.readText("xl/worksheets/sheet1.xml");
  assert.equal(cellXml(sheet, "A2"), '<c r="A2"><f>A1+B1</f><v>3</v></c>', "数字：空的 <v></v> 换成值，不带 t");
  assert.equal(cellXml(sheet, "B2"), '<c r="B2" t="b"><f>A1&gt;B1</f><v>0</v></c>', '布尔：没有 <v> 的插在 <f> 后面，t="b"；公式里的 &gt; 原样');
  assert.equal(cellXml(sheet, "C2"), '<c r="C2" t="e"><f>1/0</f><v>#DIV/0!</v></c>');
  assert.equal(cellXml(sheet, "A3"), '<c r="A3" t="str"><f>CONCATENATE("a","&amp;","b")</f><v>a&amp;b</v></c>', "文字：XML 转义");
  assert.equal(cellXml(sheet, "B3"), '<c r="B3"><f>0.1+0.2</f><v>0.3</v></c>', "15 位有效数字");
  assert.equal(cellXml(sheet, "C3"), '<c r="C3"><f>DATE(2026,12,14)</f><v>46370</v></c>', "日期是序列号");
  // 共享公式：从属格只有自闭合的 <f t="shared" si="0"/>。原型里这种格子的 <f/> 写回时会丢（用户以后改数，这格就不跟着变了）。
  assert.equal(cellXml(sheet, "B4"), '<c r="B4"><f t="shared" ref="B4:B6" si="0">A4*3</f><v>30</v></c>');
  assert.equal(cellXml(sheet, "B5"), '<c r="B5"><f t="shared" si="0"/><v>60</v></c>', "自闭合的 <f/> 要留着");
  assert.equal(cellXml(sheet, "B6"), '<c r="B6"><f t="shared" si="0"/><v>21</v></c>');
  // 原来就有缓存值的不碰；这里没有的函数那格原样不动。
  assert.equal(cellXml(sheet, "A7"), '<c r="A7"><f>A1*2</f><v>999</v></c>');
  assert.equal(cellXml(sheet, "C7"), '<c r="C7"><f>XLOOKUP(A1,A1:A1,B1:B1)</f><v></v></c>');
  assert.equal(cellXml(sheet, "D7"), '<c r="D7"><f>A7+B1</f><v>1001</v></c>');
  assert.equal(cellXml(sheet, "D1"), '<c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c>');
  assert.equal(cellXml(b.readText("xl/worksheets/sheet2.xml"), "A1"), '<c r="A1" s="0"><f>表一!A2*倍数</f><v>9</v></c>', "跨表引用、定义名称、样式号保留");
  // 格子之外一个字节都没动：把格子挖掉之后和原文件一样。
  assert.equal(stripCells(sheet), stripCells(a.readText("xl/worksheets/sheet1.xml")));
  // 写出来的 zip 结构是对的（中央目录的大小、偏移、条目数都对得上）。
  strictDirectory(readFileSync(out));
  // 写回之后：read_document 读得到数；lint 把算出来的 #DIV/0! 报成「必须改」，没算的那 1 个还提示去算。
  const { text } = await readDocument(out, { sheet: "表一" });
  assert.equal(text.split("\n")[4], "| 1 | 2 | 3 | #DIV/0! |");
  assert.equal(text.split("\n")[6], "| 3 | FALSE | #DIV/0! |  |");
  assert.equal(text.split("\n")[7], "| a&b | 0.3 | 46370 |  |");
  assert.equal(text.split("\n")[11], "| 999 |  | XLOOKUP(A1,A1:A1,B1:B1) | 1001 |");
  assert.match(text.split("\n")[0], /；1 个公式还没有算好的结果/);
  const after = lintDocument(out);
  assert.match(after.text, /必须改：\n1\. 有 2 个错误值/);
  assert.match(after.text, /有 14 个公式，其中 1 个还没有算好的结果/);
  a.close();
  b.close();
});

await testAsync("算公式：循环引用、这里没有的函数、引擎会算错写法的格子都不动；全都有缓存值时一个字节都不写", () => {
  const { zip, model, result } = calcOf(
    simpleWorkbook(`<worksheet><sheetData>
<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>A2+1</f><v></v></c></row>
<row r="2"><c r="A2"><f>B1+1</f><v></v></c><c r="B2"><f>SUM(A2:A)</f><v></v></c></row>
<row r="3"><c r="A3"><f>NOPE(1)</f><v></v></c><c r="B3"><f>SUM({1,2,3})</f><v></v></c><c r="C3"><f>FOO+1</f><v></v></c><c r="D3"><f>A1 B1</f><v></v></c></row>
<row r="4"><c r="A4"><f>SUM(A1:A10)</f><v></v></c></row>
</sheetData></worksheet>`),
  );
  // 交给引擎 4 个：两个循环引用、一个没有的函数、一个引用了自己所在的列（A4 = SUM(A1:A10)）；另外 4 个在交给引擎之前就拦下了。
  assert.deepEqual(
    result.skipped.map((item) => `${item.ref}：${item.reason}`),
    ["B2：半截范围（像 A2:A），这里算不了", "B3：带数组常量 {…}，这里算不了", "C3：名字「FOO」没有定义（Excel 里是 #NAME?），这里不算", "D3：用空格表示交集（像 A1 B1），这里算不了"],
  );
  // 没算出的 4 个 = 两个循环引用 + 一个没有的函数（后者单独记在 unsupported 里）+ 一个引用了自己所在列的。
  assert.deepEqual(result.counted, { computed: 0, errors: 0, untouched: 4 });
  assert.deepEqual(result.unsupported.map((item) => item.functions), [["NOPE"]]);
  assert.match(result.targets.find((item) => item.ref === "A2").reason, /循环引用/);
  // 引擎对这种递归到栈溢出的公式会盖上它自己的 #ERROR!：不算错误值（不写进文件），算「没算出」并说明原因。
  const selfRange = result.targets.find((item) => item.ref === "A4");
  assert.equal(selfRange.engineError, true);
  assert.match(selfRange.reason, /引用了自己所在的整行或整列/);
  assert.equal(selfRange.entry.v, undefined);
  // 一个能写的都没有：不产生文件。
  const out = join(root, "nothing.xlsx");
  const written = writeBack(model, result, out);
  assert.deepEqual([written.written.length, written.replaced, written.bytes], [0, 0, 0]);
  assert.equal(existsSync(out), false);
  zip.close();

  // 全都有缓存值（Excel / WPS 存过的文件）：一个格子都不交给引擎，也就不写。
  const { zip: zip2, model: model2, result: result2 } = calcOf(
    simpleWorkbook(`<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>A1*2</f><v>999</v></c></row></sheetData></worksheet>`),
  );
  assert.deepEqual([result2.targets.length, result2.cachedFormulas], [0, 1]);
  assert.equal(writeBack(model2, result2, join(root, "all-cached.xlsx")).bytes, 0);
  zip2.close();
});

await testAsync("改写 zip：没改的条目整段照搬（store、deflate、带数据描述符的），压缩包注释留着，中央目录对得上", () => {
  for (const [label, options] of [["store", {}], ["deflate", { deflate: true }], ["deflate+数据描述符", { deflate: true, descriptor: true }], ["带注释", { deflate: true, comment: "测试注释" }]]) {
    const payload = "<b>新的内容，比原来的长一些</b>";
    const original = zip({ "[Content_Types].xml": "<Types/>", "a.txt": "aaaa".repeat(50), "中文/b.xml": "<b>原来</b>", "c.bin": Buffer.from([1, 2, 3, 0, 255]) }, options);
    const file = join(root, `rewrite-${options.comment ? "comment" : options.descriptor ? "descriptor" : options.deflate ? "deflate" : "store"}.zip`);
    writeFileSync(file, original);
    const source = openZip(file, LIMITS);
    const out = `${file}.out`;
    rewriteZip(source, new Map([["中文/b.xml", Buffer.from(payload, "utf8")]]), out);
    source.close();
    const a = openZip(file, LIMITS);
    const b = openZip(out, LIMITS);
    assert.deepEqual(b.names, a.names, label);
    for (const name of a.names) {
      const expected = name === "中文/b.xml" ? Buffer.from(payload, "utf8") : a.read(name);
      assert.ok(b.read(name).equals(expected), `${label}：${name}`);
    }
    const records = strictDirectory(readFileSync(out));
    assert.deepEqual(records.map((record) => record.name), ["[Content_Types].xml", "a.txt", "中文/b.xml", "c.bin"], label);
    const replaced = records.find((record) => record.name === "中文/b.xml");
    assert.equal(replaced.method, 8, "改过的条目用 deflate");
    assert.equal(replaced.flags & 0x0008, 0, "改过的条目不用数据描述符");
    assert.ok(replaced.flags & 0x0800, "改过的条目名字按 UTF-8");
    assert.equal(replaced.size, Buffer.byteLength(payload));
    assert.equal(replaced.crc, crc32(Buffer.from(payload, "utf8")));
    // 没改的条目：标志位、压缩方式都没变（带数据描述符的照样带着）。
    for (const record of records.filter((item) => item.name !== "中文/b.xml")) {
      const was = strictDirectory(original).find((item) => item.name === record.name);
      assert.equal(record.flags, was.flags, `${label}：${record.name} 的标志位`);
      assert.equal(record.method, was.method, `${label}：${record.name} 的压缩方式`);
    }
    if (options.comment) assert.ok(readFileSync(out, "utf8").endsWith(options.comment), "压缩包的注释要留着");
    a.close();
    b.close();
  }
});

await testAsync("改写 zip：ZIP64、不存在的条目明确拒绝，不产出半个文件", () => {
  const base = zip({ "a.txt": "aaaa", "b.txt": "bbbb" });
  // 把结尾记录换成 ZIP64 那一套：结尾记录里写满 0xffff / 0xffffffff，真值在 ZIP64 结尾记录里。
  const eocd = base.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const centralSize = base.readUInt32LE(eocd + 12);
  const centralOffset = base.readUInt32LE(eocd + 16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeUInt32LE(2, 24);
  record.writeUInt32LE(2, 32);
  record.writeBigUInt64LE(BigInt(centralSize), 40);
  record.writeBigUInt64LE(BigInt(centralOffset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(centralOffset + centralSize), 8);
  locator.writeUInt32LE(1, 16);
  const eocd64 = Buffer.from(base.subarray(eocd, eocd + 22));
  eocd64.writeUInt16LE(0xffff, 8);
  eocd64.writeUInt16LE(0xffff, 10);
  eocd64.writeUInt32LE(0xffffffff, 12);
  eocd64.writeUInt32LE(0xffffffff, 16);
  const zip64 = join(root, "zip64.zip");
  writeFileSync(zip64, Buffer.concat([base.subarray(0, eocd), record, locator, eocd64]));
  const zip64Open = openZip(zip64, LIMITS);
  assert.deepEqual(zip64Open.names, ["a.txt", "b.txt"], "读还是读得了");
  assert.throws(() => rewriteZip(zip64Open, new Map([["a.txt", Buffer.from("x")]]), `${zip64}.out`), /ZIP64.*这里不改写/);
  assert.equal(existsSync(`${zip64}.out`), false);
  zip64Open.close();

  const plain = join(root, "plain.zip");
  writeFileSync(plain, base);
  const plainOpen = openZip(plain, LIMITS);
  assert.throws(() => rewriteZip(plainOpen, new Map([["nope.txt", Buffer.from("x")]]), `${plain}.out`), /「nope.txt」不在压缩包里/);
  assert.equal(existsSync(`${plain}.out`), false);
  plainOpen.close();
});

/** 给测试用的：一个格子算出来的值（数字按写进文件的写法）。 */
function showValueForTest(entry) {
  if (entry.v === undefined) return undefined;
  const serialized = serializeValue(entry, entry.v);
  return serialized && serialized.type === "n" ? Number(serialized.text) : serialized ? serialized.text : null;
}

// ── MCP 服务 ────────────────────────────────────────────────────────────────
/**
 * 起一个文档服务（stdio），像 ZCode 那样一行一个 JSON-RPC 地说话。
 * stdout 是协议通道：上面只要出现一行不是 JSON-RPC 的，记进 stats.bad，每组用例结尾都要断言它是空的。
 */
function startServer({ cwd, env, defaultMeta } = {}) {
  const child = spawn(process.execPath, [join(engineDir, "documents", "server.mjs")], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const replies = [];
  const stats = { lines: 0, bad: [] };
  let buffer = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      stats.lines += 1;
      let reply;
      try {
        reply = JSON.parse(line);
        if (!reply || reply.jsonrpc !== "2.0") throw new Error("不是 JSON-RPC");
      } catch {
        stats.bad.push(line);
        continue;
      }
      replies.push(reply);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  let nextId = 1;
  const request = (method, params, timeoutMs = 15000) =>
    new Promise((resolveReply, rejectReply) => {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const deadline = setTimeout(() => rejectReply(new Error(`没有回复：${method}（服务的 stderr：${stderr.slice(-400)}）`)), timeoutMs);
      const tick = () => {
        const index = replies.findIndex((item) => item.id === id);
        if (index === -1) return setTimeout(tick, 20);
        clearTimeout(deadline);
        resolveReply(replies.splice(index, 1)[0]);
      };
      tick();
    });
  /**
   * 调一个工具，取出 { isError, text }。工具自己报的错在 result 里（isError=true）；
   * 协议层面的错（比如调一个不存在的工具）是 JSON-RPC 的 error，这里也归成 isError=true、text 是那句说明。
   */
  const call = (name, args, timeoutMs, meta) =>
    request("tools/call", { name, arguments: args, ...((meta ?? defaultMeta) ? { _meta: meta ?? defaultMeta } : {}) }, timeoutMs).then((reply) =>
      reply.result
        ? { isError: reply.result.isError, text: reply.result.content[0].text }
        : { isError: true, protocolError: reply.error, text: reply.error ? String(reply.error.message) : "" },
    );
  return { request, call, stats, close: () => child.kill(), stderr: () => stderr };
}

const leftOvers = () => readdirSync(root).filter((name) => name.endsWith(".tmp"));

await testAsync("MCP：initialize、tools/list、read_document、三个自检", async () => {
  const io = startServer();
  try {
    const init = await io.request("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "zcode-documents");
    const listed = await io.request("tools/list");
    // 1.5.9 起有三个自检工具（写完 Word / Excel / PPT 之后跑一遍）；1.6.8 起有算公式的两个（下面单独测）。
    assert.deepEqual(
      listed.result.tools.map((tool) => tool.name),
      ["read_document", "docx_lint", "xlsx_lint", "pptx_lint", "xlsx_calc", "xlsx_calc_write", "present_file", "document_review", "document_diff", "document_edit"],
    );
    // 自检工具真的能跑：拿刚才那份 docx 试一次，返回一段中文结论。
    const linted = await io.call("docx_lint", { path: files.docx });
    assert.equal(linted.isError, false);
    assert.match(linted.text, /Word 文档自检/);
    // 自检一份不存在的文件：如实报错，不是崩掉。
    const missingLint = await io.call("pptx_lint", { path: `${files.docx}.missing.pptx` });
    assert.equal(missingLint.isError, true);
    assert.match(missingLint.text, /^没法自检这个文档：/);
    const called = await io.call("read_document", { path: files.docx });
    assert.equal(called.isError, false);
    assert.match(called.text, /季度报告/);
    const failed = await io.call("read_document", { path: files.legacy });
    assert.equal(failed.isError, true);
    assert.match(failed.text, /^读不了这个文档：.*旧版 Office 格式/);
    // 1.6.0：读一张小图，结果里先是一个图片内容块（上游会把它变成模型的图片输入），后面才是文字。
    const pictured = await io.request("tools/call", { name: "read_document", arguments: { path: files.png } });
    assert.equal(pictured.result.isError, false);
    assert.deepEqual(pictured.result.content, [{ type: "image", data: TINY_PNG.toString("base64"), mimeType: "image/png" }, { type: "text", text: "[png] tiny.png，70 字节，1×1\n\n（图随这条结果一起发给你了。）" }]);
    // 工具的说明里要教模型：扫描页和图片怎么办；内置不认的图片格式指路 media / 外置 ImageMagick。
    assert.match(listed.result.tools[0].description, /document_screenshot 的 page 参数逐页看/);
    assert.match(listed.result.tools[0].description, /cli-imagemagick/);
    // 1.7.6：所有文档工具的 path 说明支持工作区相对路径和绝对路径，不再写死只能绝对路径。
    for (const tool of listed.result.tools) {
      // present_file 的边界恰好相反：它只认当前工作区，下面单独钉它的 schema / 只读与常驻标记。
      // document_diff 用 basePath/targetPath、document_edit 另有写根叠加限制，也在下面单独断言。
      if (tool.name === "present_file" || tool.name === "document_diff" || tool.name === "document_edit") continue;
      const description = tool.inputSchema.properties.path.description;
      assert.match(description, /相对路径/, `${tool.name} 的 path 说明要支持工作区相对路径`);
      assert.match(description, /绝对路径/, `${tool.name} 的 path 说明也支持绝对路径`);
      assert.ok(!/(文件的|文档的|xlsx 文件的)绝对路径/.test(description), `${tool.name} 的 path 说明不能写死只能绝对路径`);
      assert.ok(
        description.includes("不设固定四根") && description.includes("file-guard") && !description.includes("不认 $TMPDIR"),
        `${tool.name} 的 path 说明应按继承 file-guard 与秘密/受保护规则判定、不设固定四根，不能写不认 $TMPDIR：${description}`,
      );
      if (tool.name === "read_document" || tool.name.endsWith("_lint")) {
        assert.ok(description.includes("秘密/受保护"), `${tool.name} 的 path 说明应写明秘密/受保护规则`);
      }
    }
    const reviewTool = listed.result.tools.find((tool) => tool.name === "document_review");
    const diffTool = listed.result.tools.find((tool) => tool.name === "document_diff");
    const editTool = listed.result.tools.find((tool) => tool.name === "document_edit");
    assert.equal(reviewTool.annotations.readOnlyHint, true);
    assert.equal(diffTool.annotations.readOnlyHint, true);
    assert.equal(editTool.annotations.readOnlyHint, false);
    assert.ok(editTool.inputSchema.properties.operations.items.oneOf.length >= 6, "document_edit operations 必须是有界判别联合");
    assert.ok(editTool.inputSchema.properties.operations.items.oneOf.every((b) => b.additionalProperties === false));
    for (const key of ["basePath", "targetPath"]) {
      assert.match(diffTool.inputSchema.properties[key].description, /相对路径|绝对路径/);
      assert.match(diffTool.inputSchema.properties[key].description, /file-guard/);
    }
    assert.match(editTool.inputSchema.properties.outputPath.description, /工作区|绝对路径/);
    assert.match(editTool.description, /每次用户确认/);
    const presentTool = listed.result.tools.find((tool) => tool.name === "present_file");
    assert.equal(presentTool._meta["anthropic/alwaysLoad"], true);
    assert.deepEqual(presentTool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(presentTool.inputSchema.required, ["paths"]);
    assert.equal(presentTool.inputSchema.additionalProperties, false);
    assert.equal(presentTool.inputSchema.properties.paths.maxItems, 6);
    assert.match(presentTool.description, /不读正文/);
    assert.match(presentTool.description, /当前工作区/);
    const readToolDesc = listed.result.tools.find((tool) => tool.name === "read_document").description;
    assert.ok(readToolDesc.includes("没有固定四根限制") && readToolDesc.includes("只属于 document_screenshot / document_pdf"), "read_document 描述应区分自身 file-guard 规则与截图/PDF 的固定四根");
    assert.ok(!readToolDesc.includes("必须先落当前工作区（或 Download），再交给本工具"), "不能把 read_document 的路径限制写成必须先落工作区/Download");
    // 1.6.8：read_document 读带缓存值的公式格，给的是缓存值（回归，走的是真正的工具）。
    const formulas = await io.call("read_document", { path: files.formulas });
    assert.equal(formulas.text.split("\n")[6], "| 999 | 30 | #DIV/0! | TRUE | FALSE | 10-x |");
    const unknown = await io.call("xlsx_calc_all", { path: files.formulas });
    assert.match(unknown.text, /^unknown tool: xlsx_calc_all（只有 .*\/ xlsx_calc \/ xlsx_calc_write \/ present_file \/ document_review \/ document_diff \/ document_edit）$/);
    assert.deepEqual(io.stats.bad, [], "stdout 上出现了不是 JSON-RPC 的行");
  } finally {
    io.close();
  }
});

await testAsync("MCP：present_file 只校验并交付当前工作区内的最终文件，所有越界与坏状态都关闭", async () => {
  const appDir = join(root, "present-app");
  const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
  const sibling = `${workspace}-sibling`;
  const nested = join(workspace, "nested");
  mkdirSync(nested, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(workspace, "report.pdf"), "finished");
  writeFileSync(join(workspace, "notes.txt"), "notes");
  writeFileSync(join(workspace, "draft.pdf.part"), "partial");
  mkdirSync(join(workspace, "directory.pdf"));
  symlinkSync("notes.txt", join(workspace, "inside-link.txt"));
  const outside = join(appDir, "files", "other", "private.pdf");
  mkdirSync(join(appDir, "files", "other"), { recursive: true });
  writeFileSync(outside, "private");
  writeFileSync(join(sibling, "prefix.pdf"), "sibling");
  symlinkSync(outside, join(workspace, "escape.pdf"));

  const env = { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" };
  const workspaceMeta = { "com.zcode/request-context": { workspace_path: workspace } };
  const io = startServer({ cwd: workspace, env, defaultMeta: workspaceMeta });
  try {
    const beforeNames = readdirSync(workspace).sort();
    const beforeBytes = readFileSync(join(workspace, "report.pdf"));
    const delivered = await io.call("present_file", { paths: ["report.pdf", "inside-link.txt", "report.pdf"] });
    assert.equal(delivered.isError, false, delivered.text);
    const payload = JSON.parse(delivered.text);
    assert.equal(payload.ok, true);
    assert.equal(payload.count, 2, "同一真实文件去重；工作区内软链按真实落点交付");
    assert.deepEqual(payload.paths, [join(realpathSync(workspace), "report.pdf"), join(realpathSync(workspace), "notes.txt")]);
    assert.deepEqual(readdirSync(workspace).sort(), beforeNames, "交付工具不能创建或删除任何文件");
    assert.ok(beforeBytes.equals(readFileSync(join(workspace, "report.pdf"))), "交付工具不能改文件内容");

    writeFileSync(join(nested, "nested.txt"), "nested");
    const nestedResult = await io.call("present_file", { paths: ["nested.txt"] }, 15000, { workspace_path: nested });
    assert.equal(nestedResult.isError, false, "cd 到子目录时以宿主本次目录为窄边界");
    const widerAttempt = await io.call("present_file", { paths: [join(workspace, "report.pdf")] }, 15000, { workspace_path: nested });
    assert.equal(widerAttempt.isError, true, "cwd 更宽时不能把父目录文件放进本次子目录交付");
    const noMeta = await io.call("present_file", { paths: ["report.pdf"] }, 15000, {});
    assert.equal(noMeta.isError, true, "缺宿主工作目录必须 fail-closed");

    const rejected = [
      [outside],
      [relative(workspace, outside)],
      [join(sibling, "prefix.pdf")],
      ["escape.pdf"],
      ["missing.pdf"],
      ["directory.pdf"],
      ["draft.pdf.part"],
      ["/proc/self/cwd/report.pdf"],
      [" report.pdf"],
      [""],
    ];
    for (const paths of rejected) {
      const result = await io.call("present_file", { paths });
      assert.equal(result.isError, true, `不该交付：${paths[0]}；${result.text}`);
      assert.match(result.text, /^不能交付这些文件：/);
    }
    const extra = await io.call("present_file", { paths: ["report.pdf"], workspace: "/tmp" });
    assert.equal(extra.isError, true, "模型不能在 arguments 里自报工作区");
    const mismatch = await io.call("present_file", { paths: ["report.pdf"] }, 15000, { workspace_path: sibling });
    assert.equal(mismatch.isError, true, "宿主工作目录与进程工作区不一致时 fail-closed");
    const tooMany = await io.call("present_file", { paths: Array(7).fill("report.pdf") });
    assert.equal(tooMany.isError, true, "超过 6 个要拒绝");
    assert.deepEqual(io.stats.bad, [], "stdout 上出现了不是 JSON-RPC 的行");
  } finally {
    io.close();
  }

  // 进程 cwd 比宿主本次目录更宽时也不能反向扩权：hint 必须等于 cwd 或是 cwd 的子目录。
  const parentHintIo = startServer({ cwd: nested, env, defaultMeta: { workspace_path: workspace } });
  try {
    const result = await parentHintIo.call("present_file", { paths: ["report.pdf"] });
    assert.equal(result.isError, true, "cwd 较窄时不能用更宽的父目录 hint 交付父目录文件");
    assert.deepEqual(parentHintIo.stats.bad, []);
  } finally {
    parentHintIo.close();
  }

  // 就算进程根被错误地指进秘密目录，工作区包含关系也不能盖过 file-guard 的秘密目录拒绝。
  const secretWorkspace = join(appDir, "files", "run", "private", "secret-workspace");
  mkdirSync(secretWorkspace, { recursive: true });
  writeFileSync(join(secretWorkspace, "secret.json"), "{}");
  const secretIo = startServer({ cwd: secretWorkspace, env, defaultMeta: { workspace_path: secretWorkspace } });
  try {
    const secret = await secretIo.call("present_file", { paths: ["secret.json"] });
    assert.equal(secret.isError, true);
    assert.match(secret.text, /受保护|范围之外/);
    assert.deepEqual(secretIo.stats.bad, []);
  } finally {
    secretIo.close();
  }

  // 默认 downloads 档也走一遍 rules.check，而不是只覆盖 storage 的 isProtected 分支。
  const downloadsIo = startServer({ cwd: workspace, env: { ...env, ZCODE_P26_FILE_SCOPE: "downloads" }, defaultMeta: workspaceMeta });
  try {
    const result = await downloadsIo.call("present_file", { paths: ["report.pdf"] });
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(downloadsIo.stats.bad, []);
  } finally {
    downloadsIo.close();
  }

  // 没有 App 根就借不到唯一护栏规则：不能退化成只看文件存在。
  const noRulesEnv = { ...process.env };
  delete noRulesEnv.ZCODE_P26_APP_DIR;
  delete noRulesEnv.ZCODE_P26_FILE_SCOPE;
  const noRules = startServer({ cwd: workspace, env: noRulesEnv, defaultMeta: workspaceMeta });
  try {
    const result = await noRules.call("present_file", { paths: ["report.pdf"] });
    assert.equal(result.isError, true);
    assert.match(result.text, /判定依据/);
    assert.deepEqual(noRules.stats.bad, []);
  } finally {
    noRules.close();
  }
});

await testAsync("MCP：xlsx_calc 只算不写、xlsx_calc_write 写回；sheet 参数、报错前缀各归各的", async () => {
  const io = startServer();
  try {
    const listed = await io.request("tools/list");
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    for (const name of ["xlsx_calc", "xlsx_calc_write"]) {
      assert.deepEqual(Object.keys(tools[name].inputSchema.properties).sort(), ["maxRows", "path", "sheet", "timeoutMs"], name);
      assert.deepEqual(tools[name].inputSchema.required, ["path"], name);
    }
    // 说明里要讲清楚：一个不写文件，一个每次要确认、只补缺的、不覆盖。
    assert.match(tools.xlsx_calc.description, /只算、不写文件/);
    assert.match(tools.xlsx_calc_write.description, /就地改，每次调用都要用户确认/);
    assert.match(tools.xlsx_calc_write.description, /原有的缓存值一律不碰、不重算、不覆盖/);

    const file = join(root, "calc-copy.xlsx");
    const original = calcWorkbook();
    writeFileSync(file, original);
    const dry = await io.call("xlsx_calc", { path: file, maxRows: 4 });
    assert.equal(dry.isError, false, dry.text);
    assert.match(
      dry.text,
      /^\[xlsx_calc\] calc-copy\.xlsx：公式 14 个，其中 2 个原来就有缓存值（没有重算，以文件里的为准）；交给引擎 12 个：算出 10 个，错误值 1 个，没算出结果 1 个（其中 1 个是因为这里没有那个函数），另有 0 个没交给引擎。读 \d+ ms，算 \d+ ms，总 \d+ ms$/m,
    );
    assert.match(dry.text, /^（只算不写，文件没动。要把结果补进文件，调 xlsx_calc_write。）$/m);
    assert.match(dry.text, /错误值 1 个（交付前要改）：\n  表一!C2  =1\/0  →  #DIV\/0!/);
    assert.match(dry.text, /这里没有的函数：XLOOKUP（Excel \/ WPS 打开后能算；这里不算，写回时这些格子也不动）\n  表一!C7  =XLOOKUP\(A1,A1:A1,B1:B1\)/);
    assert.match(dry.text, /^结果（前 4 个，共 10 个）：$/m);
    assert.match(dry.text, /表一!A2\s+3    =A1\+B1/);
    assert.ok(readFileSync(file).equals(original), "只算不写，文件不能动");
    assert.deepEqual(leftOvers(), []);

    // sheet 参数：只列那张表的结果（表名或序号都认）；别的表照算。
    const only = await io.call("xlsx_calc", { path: file, sheet: "汇总", maxRows: 5 });
    assert.equal(only.isError, false, only.text);
    assert.match(only.text, /汇总!A1\s+9    =表一!A2\*倍数/);
    assert.doesNotMatch(only.text, /表一!A2\s/);
    const wrongSheet = await io.call("xlsx_calc", { path: file, sheet: "没有" });
    assert.equal(wrongSheet.isError, true);
    assert.match(wrongSheet.text, /^没法计算这份 Excel：没有叫「没有」的工作表。有的是：表一、汇总$/);

    // 写回。
    const wrote = await io.call("xlsx_calc_write", { path: file, maxRows: 2 });
    assert.equal(wrote.isError, false, wrote.text);
    assert.match(wrote.text, /^\[xlsx_calc_write\] calc-copy\.xlsx：公式 14 个/m);
    assert.match(wrote.text, /^已写回 calc-copy\.xlsx：补了 11 个格子的缓存值。$/m);
    assert.deepEqual(leftOvers(), [], "目录里不能留临时文件");
    const read = await io.call("read_document", { path: file, sheet: "表一" });
    assert.equal(read.text.split("\n")[6], "| 3 | FALSE | #DIV/0! |  |");
    assert.equal(read.text.split("\n")[11], "| 999 |  | XLOOKUP(A1,A1:A1,B1:B1) | 1001 |");
    const linted = await io.call("xlsx_lint", { path: file });
    assert.match(linted.text, /必须改：\n1\. 有 2 个错误值/);
    // 再写一次：没有要补的格，文件不变（修改时间都不动）。
    const statAfter = statSync(file);
    const again = await io.call("xlsx_calc_write", { path: file, maxRows: 2 });
    assert.equal(again.isError, false, again.text);
    assert.match(again.text, /^没有需要补的格（文件没变）。$/m);
    assert.equal(statSync(file).mtimeMs, statAfter.mtimeMs);
    assert.deepEqual(leftOvers(), []);

    // 报错的前缀按工具分。
    const missing = await io.call("xlsx_calc", { path: join(root, "没有这个.xlsx") });
    assert.match(missing.text, /^没法计算这份 Excel：找不到文件：/);
    const oldXls = join(root, "old.xls");
    writeFileSync(oldXls, "not really");
    const wrongType = await io.call("xlsx_calc_write", { path: oldXls });
    assert.match(wrongType.text, /^没法计算并写回这份 Excel：只支持 \.xlsx/);
    // 后缀是 .xlsx、里面却不是工作簿（拿 docx 的内容冒充）：打开之后如实说，不是崩掉。
    const fake = join(root, "fake.xlsx");
    writeFileSync(fake, readFileSync(files.docx));
    const notWorkbook = await io.call("xlsx_calc", { path: fake });
    assert.match(notWorkbook.text, /^没法计算这份 Excel：.*xl\/workbook\.xml/);
    const noPath = await io.call("xlsx_calc", {});
    assert.match(noPath.text, /^没法计算这份 Excel：缺少 path 参数/);
    assert.deepEqual(io.stats.bad, [], "stdout 上出现了不是 JSON-RPC 的行");
  } finally {
    io.close();
  }
});

await testAsync("MCP：很重的表到点被停掉；同一时刻只算一个；算的期间文件被改就不写回；大范围在 worker 里能算", async () => {
  const io = startServer();
  try {
    // 超时：几千万次单元格访问，1 秒上限。worker 到点被 terminate，之后这个服务照常能算。
    const heavy = join(root, "heavy.xlsx");
    writeFileSync(heavy, heavyWorkbook(8000, 6000));
    const started = Date.now();
    const slow = await io.call("xlsx_calc", { path: heavy, timeoutMs: 1000, maxRows: 1 }, 60000);
    const elapsed = Date.now() - started;
    assert.equal(slow.isError, true, slow.text);
    assert.match(slow.text, /^没法计算这份 Excel：算到 1 秒还没完，已停止。/);
    assert.ok(elapsed >= 900 && elapsed < 20000, `应该在 1 秒附近停掉，实际 ${elapsed} ms`);
    const fine = await io.call("xlsx_calc", { path: join(root, "calc.xlsx"), maxRows: 1 });
    assert.equal(fine.isError, false, fine.text);

    // 同一时刻只算一个：先来一个要算几秒的，马上再来一个，第二个回「正忙」；这期间 ping 照常回。
    const changing = join(root, "changing.xlsx");
    writeFileSync(changing, heavyWorkbook(5000, 5000));
    const first = io.call("xlsx_calc_write", { path: changing, maxRows: 1, timeoutMs: 60000 }, 90000);
    await new Promise((done) => setTimeout(done, 120));
    const second = await io.call("xlsx_calc", { path: join(root, "calc.xlsx"), maxRows: 1 });
    assert.equal(second.isError, true);
    assert.match(second.text, /^没法计算这份 Excel：正在算另一份 Excel，等它算完再调这一个$/);
    const ping = await io.request("ping", {}, 3000);
    assert.equal(ping.result && typeof ping.result === "object", true, "算的时候主线程要能回 ping");
    // 算的这几秒里，别的程序把这个文件存成了另一份：算完发现大小或修改时间变了，就放弃写回。
    const replacement = calcWorkbook();
    writeFileSync(changing, replacement);
    const outcome = await first;
    assert.equal(outcome.isError, false, outcome.text);
    assert.match(outcome.text, /^没有写回：计算期间这个文件被别的程序改过（大小或修改时间变了），这次没有写回，免得盖掉刚存的内容。/m);
    assert.ok(readFileSync(changing).equals(replacement), "文件应该还是被改之后的样子");
    assert.deepEqual(leftOvers(), [], "放弃写回时临时文件也要删掉");

    // 30 万格的范围在 worker 里能算（主线程默认的栈下，调研记的是栈溢出）。
    const wide = join(root, "wide.xlsx");
    writeFileSync(
      wide,
      simpleWorkbook(`<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c></row><row r="2"><c r="B2"><f>SUM(A1:A300000)</f><v></v></c></row></sheetData></worksheet>`),
    );
    // 公式在 B 列：范围 A1:A300000 不包含它自己（放在 A 列的话就是引用了自己所在的列，Excel 也当循环引用）。
    const summed = await io.call("xlsx_calc", { path: wide, maxRows: 5 });
    assert.equal(summed.isError, false, summed.text);
    assert.match(summed.text, /交给引擎 1 个：算出 1 个，错误值 0 个，没算出结果 0 个/);
    assert.match(summed.text, /表!B2\s+1    =SUM\(A1:A300000\)/);
    assert.deepEqual(io.stats.bad, [], "stdout 上出现了不是 JSON-RPC 的行");
  } finally {
    io.close();
  }
});

rmSync(root, { recursive: true, force: true });
console.log(`ok：${passed} 组检查全部通过`);
