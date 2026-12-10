#!/usr/bin/env node
// 验证文档读取：engine/documents 下的各个格式解析 + MCP 服务（一个工具 read_document）。
//
//   node tools/test-documents.mjs
//
// 全部在开发机上跑：现场造样例文件（docx/xlsx/pptx/odt/epub 用最小 zip 写出来，PDF 手写），
// 不需要手机、不需要网络、不碰真实用户数据。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readDocument, imageSize } from "../engine/documents/index.mjs";
import { decodeGbkTable } from "../engine/documents/zip.mjs";
import { readErrorText } from "../engine/documents/errors.mjs";
import { registerDocumentsServer } from "../engine/documents/register.mjs";
import { readFileSync } from "node:fs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const root = mkdtempSync(join(tmpdir(), "zcode-documents-"));
let passed = 0;
const test = (name, body) => {
  body();
  passed += 1;
};

// ── 最小的 zip 写入器（只 store，不压缩）─────────────────────────────────────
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
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const nameBuffer = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuffer.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuffer);
    offset += 30 + nameBuffer.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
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
    console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
    process.exit(1);
  }
}

test("登记进 ZCode 配置：一个服务器、一个工具在免确认清单（permission.allowedTools）里", () => {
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
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
});

// 1.6.1：浏览器的 document_pdf 和文档服务登记在同一个清单里。登记文档服务只能「并进去」，
// 不能把浏览器已经登记的工具（包括 document_pdf）冲掉，否则那些工具又会变成每次都要用户点确认。
test("登记文档服务时不冲掉已经登记的浏览器工具（含 document_pdf）", () => {
  const home = join(root, "home-merge");
  const file = join(home, ".zcode", "cli", "config.json");
  mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      mcp: { servers: { zcode_browser: { enabled: true, timeoutMs: 190000 } } },
      permission: { allowedTools: ["mcp__zcode_browser__browser_open", "mcp__zcode_browser__document_pdf"] },
    }),
  );
  registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
  const config = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_browser__browser_open"));

  assert.ok(config.permission.allowedTools.includes("mcp__zcode_browser__document_pdf"), "登记文档服务不能把 document_pdf 从免确认清单里冲掉");
  assert.ok(config.permission.allowedTools.includes("mcp__zcode_documents__read_document"));
  // 浏览器那条服务器配置本身也原样留着。
  assert.deepEqual(config.mcp.servers.zcode_browser, { enabled: true, timeoutMs: 190000 });
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
});

// ── MCP 服务 ────────────────────────────────────────────────────────────────
await new Promise((resolveDone, reject) => {
  const child = spawn(process.execPath, [join(engineDir, "documents", "server.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
  const replies = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) replies.push(JSON.parse(line));
    }
  });
  child.stderr.on("data", () => {});
  const request = (message) => new Promise((resolveReply, rejectReply) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const deadline = setTimeout(() => rejectReply(new Error(`没有回复：${message.method}`)), 15000);
    const tick = () => {
      const index = replies.findIndex((reply) => reply.id === message.id);
      if (index === -1) return setTimeout(tick, 20);
      clearTimeout(deadline);
      resolveReply(replies.splice(index, 1)[0]);
    };
    tick();
  });
  (async () => {
    const init = await request({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.result.serverInfo.name, "zcode-documents");
    const listed = await request({ id: 2, method: "tools/list" });
    // 1.5.9 起还有三个自检工具（写完 Word / Excel / PPT 之后跑一遍）。
    assert.deepEqual(listed.result.tools.map((tool) => tool.name), ["read_document", "docx_lint", "xlsx_lint", "pptx_lint"]);
    // 自检工具真的能跑：拿刚才那份 docx 试一次，返回一段中文结论。
    const linted = await request({ id: 5, method: "tools/call", params: { name: "docx_lint", arguments: { path: files.docx } } });
    assert.equal(linted.result.isError, false);
    assert.match(linted.result.content[0].text, /Word 文档自检/);
    // 自检一份不存在的文件：如实报错，不是崩掉。
    const missingLint = await request({ id: 6, method: "tools/call", params: { name: "pptx_lint", arguments: { path: files.docx + ".missing.pptx" } } });
    assert.equal(missingLint.result.isError, true);
    const called = await request({ id: 3, method: "tools/call", params: { name: "read_document", arguments: { path: files.docx } } });
    assert.equal(called.result.isError, false);
    assert.match(called.result.content[0].text, /季度报告/);
    const failed = await request({ id: 4, method: "tools/call", params: { name: "read_document", arguments: { path: files.legacy } } });
    assert.equal(failed.result.isError, true);
    assert.match(failed.result.content[0].text, /旧版 Office 格式/);
    // 1.6.0：读一张小图，结果里先是一个图片内容块（上游会把它变成模型的图片输入），后面才是文字。
    const pictured = await request({ id: 7, method: "tools/call", params: { name: "read_document", arguments: { path: files.png } } });
    assert.equal(pictured.result.isError, false);
    assert.deepEqual(pictured.result.content, [{ type: "image", data: TINY_PNG.toString("base64"), mimeType: "image/png" }, { type: "text", text: "[png] tiny.png，70 字节，1×1\n\n（图随这条结果一起发给你了。）" }]);
    // 工具的说明里要教模型：扫描页和图片怎么办。
    assert.match(listed.result.tools[0].description, /document_screenshot 的 page 参数逐页看/);
  })().then(() => {
    child.kill();
    passed += 1;
    resolveDone();
  }, (error) => {
    child.kill();
    reject(error);
  });
});

rmSync(root, { recursive: true, force: true });
console.log(`ok：${passed} 组检查全部通过`);
