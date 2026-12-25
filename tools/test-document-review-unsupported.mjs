#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { createRequire } from "node:module";
import { buildReviewBundle, documentReview } from "../engine/documents/document-review.mjs";

const require = createRequire(import.meta.url);
const docsDir = resolve(import.meta.dirname, "..", "engine", "documents");
const pdfLib = require(join(docsDir, "vendor", "pdf-lib", "cjs", "index.js"));

function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.from(entry.data, "utf8");
    const name = Buffer.from(entry.name, "utf8");
    const method = entry.method ?? 8;
    const payload = method === 0 ? raw : deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(payload.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(Buffer.concat([lh, name, payload]));
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    offset += 30 + name.length + payload.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_R = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOCX_CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const XLSX_CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const docxBytes = makeZip([
  { name: "[Content_Types].xml", data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${DOCX_CT}"/></Types>` },
  { name: "_rels/.rels", data: `<?xml version="1.0"?><Relationships xmlns="${PKG_R}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
  { name: "word/document.xml", data: `<w:document xmlns:w="${W}"><w:body><w:p><w:ins w:id="1"><w:del w:id="2"><w:r><w:t>nested</w:t></w:r></w:del></w:ins></w:p></w:body></w:document>` },
  { name: "word/_rels/document.xml.rels", data: `<?xml version="1.0"?><Relationships xmlns="${PKG_R}"/>` },
]);
const xlsxBytes = makeZip([
  { name: "[Content_Types].xml", data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${XLSX_CT}"/><Override PartName="/xl/chartsheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml"/></Types>` },
  { name: "_rels/.rels", data: `<?xml version="1.0"?><Relationships xmlns="${PKG_R}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: "xl/workbook.xml", data: `<workbook xmlns="${W.replace("wordprocessingml", "spreadsheetml")}" xmlns:r="${R}"><sheets><sheet name="Chart" sheetId="1" r:id="rIdChart"/></sheets></workbook>` },
  { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0"?><Relationships xmlns="${PKG_R}"><Relationship Id="rIdChart" Type="${R}/chartsheet" Target="chartsheet1.xml"/></Relationships>` },
  { name: "xl/chartsheet1.xml", data: `<chartsheet xmlns="${W.replace("wordprocessingml", "spreadsheetml")}"/>` },
]);

const scratch = mkdtempSync(join(tmpdir(), "zcode-review-unsupported-"));
const appDir = join(scratch, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });

try {
  const docx = await buildReviewBundle(docxBytes, "docx");
  assert(docx.unsupportedFeatures.some((f) => f.feature === "nested-revision"), "嵌套修订必须进入 unsupportedFeatures");
  assert(docx.summary.unsupportedCount >= 1);

  const xlsx = await buildReviewBundle(xlsxBytes, "xlsx");
  assert(xlsx.unsupportedFeatures.some((f) => String(f.reason || f.feature).includes("worksheet") || String(f.reason || f.feature).includes("Chart")), "chartsheet/工作表问题必须可见");
  assert(xlsx.summary.unsupportedCount >= 1);

  const pdfDoc = await pdfLib.PDFDocument.create();
  const page = pdfDoc.addPage([300, 300]);
  const ref = pdfDoc.context.register(pdfDoc.context.obj({ Type: pdfLib.PDFName.of("Annot"), Subtype: pdfLib.PDFName.of("Text"), Rect: [20, 250, 100, 280], Contents: pdfLib.PDFString.of("visible-comment"), NM: pdfLib.PDFString.of("n1") }));
  page.node.set(pdfLib.PDFName.of("Annots"), pdfDoc.context.obj([ref]));
  const pdfPath = join(workspace, "comments.pdf");
  writeFileSync(pdfPath, Buffer.from(await pdfDoc.save({ useObjectStreams: false })));
  const reviewed = await documentReview({ path: pdfPath, section: "comments" }, {
    workspaceHint: workspace,
    cwd: workspace,
    env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" },
  });
  assert.equal(reviewed.summary.comments, 1);
  assert.equal(reviewed.total, 1, "section=comments 必须返回 PDF Annots");
  assert.equal(reviewed.items[0].contents, "visible-comment");
  console.log("ok：3 组 review 不支持特性与 PDF comments 分区检查通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
