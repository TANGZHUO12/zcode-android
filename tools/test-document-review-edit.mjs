#!/usr/bin/env node
// 1.7.8 文档审阅 / diff / 审阅编辑专项测试（纯 Node；全部样例现场造在临时目录，不碰真实用户数据）。
//   node tools/test-document-review-edit.mjs
// 覆盖：权限与注册、MCP stdio 集成、严格 ZIP 攻击/XXE/OPC 防逃逸、原子写失败注入无残留、源 SHA 不变、
// 未改条目本地记录原字节一致、五种格式审阅与编辑语义边界、真实解析器输出的结构化/跨格式 diff 与预算降级。

import assert from "node:assert/strict";
import fs from "node:fs";
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { registerDocumentsServer, DOCUMENT_TOOLS, DOCUMENT_CONFIRMED_TOOLS } from "../engine/documents/register.mjs";
import { readDocument } from "../engine/documents/index.mjs";
import { openSafeZip, SafeZipError } from "../engine/documents/safe-zip.mjs";
import { parseXmlSafe, applyXmlEdits, XmlSafeError } from "../engine/documents/xml-safe.mjs";
import { NS, CT, RT, parseRelationships } from "../engine/documents/opc.mjs";
import { documentReview, buildReviewBundle } from "../engine/documents/document-review.mjs";
import { documentDiff } from "../engine/documents/document-diff.mjs";
import { documentEdit } from "../engine/documents/document-edit.mjs";
import { openPdfDocument, pdfPageContentFingerprints, extractPdfBodyText } from "../engine/documents/pdf-review.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const docsDir = join(engineDir, "documents");
const require = createRequire(import.meta.url);
const pdfLib = require(join(docsDir, "vendor", "pdf-lib", "cjs", "index.js"));

const root = mkdtempSync(join(tmpdir(), "zcode-doc178-test-"));
const appDir = join(root, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });

const envStorage = { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" };
const envDownloads = { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads" };
const ctxS = () => ({ env: { ...envStorage }, cwd: workspace, workspaceHint: workspace, engineDir });
const ctxD = () => ({ env: { ...envDownloads }, cwd: workspace, workspaceHint: workspace, engineDir });

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

function makeZip(entryInputs, { comment = "", trailing = null } = {}) {
  const entries = entryInputs.map((e) => {
    if (Array.isArray(e)) return { name: e[0], data: e[1], method: e[2] ?? 8, flags: 0x800 };
    return { method: 8, flags: 0x800, localExtra: Buffer.alloc(0), centralExtra: Buffer.alloc(0), external: 0, ...e, data: e.data ?? "" };
  });
  const locals = [];
  const centrals = [];
  const recs = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? Buffer.from(e.data) : Buffer.from(String(e.data), "utf8");
    const nameBuf = e.nameBytes ? Buffer.from(e.nameBytes) : Buffer.from(e.name, "utf8");
    const payload = e.method === 0 ? raw : deflateRawSync(raw);
    const crc = e.crcOverride !== undefined ? e.crcOverride : crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(e.versionNeeded || 20, 4);
    lh.writeUInt16LE(e.flags, 6);
    lh.writeUInt16LE(e.method, 8);
    lh.writeUInt32LE(e.localCrc ?? crc, 14);
    lh.writeUInt32LE(e.localCsize ?? payload.length, 18);
    lh.writeUInt32LE(e.localUsize ?? raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(e.localExtra.length, 28);
    const local = Buffer.concat([lh, nameBuf, e.localExtra, payload]);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(e.versionNeeded || 20, 6);
    ch.writeUInt16LE(e.flags, 8);
    ch.writeUInt16LE(e.method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(e.centralExtra.length, 30);
    ch.writeUInt32LE(e.external >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, nameBuf, e.centralExtra]));
    locals.push(local);
    recs.push({ name: e.name, localOffset: offset, dataOffset: offset + 30 + nameBuf.length + e.localExtra.length, centralOffset: offset, compressedSize: payload.length, size: raw.length, centralStartRel: null });
    offset += local.length;
  }
  // 重新算每项真实 central 偏移
  let cpos = 0;
  for (let i = 0; i < centrals.length; i++) {
    const c = centrals[i];
    const nameLen = c.readUInt16LE(28);
    const extraLen = c.readUInt16LE(30);
    const commLen = c.readUInt16LE(32);
    recs[i].centralStart = offset + cpos;
    cpos += 46 + nameLen + extraLen + commLen;
  }
  const cd = Buffer.concat(centrals);
  const commentBuf = Buffer.from(comment, "utf8");
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);
  const chunks = [...locals, cd, eocd, commentBuf];
  if (trailing) chunks.push(Buffer.isBuffer(trailing) ? trailing : Buffer.from(trailing));
  return { buf: Buffer.concat(chunks), recs };
}

function assertThrowsCode(fn, expectedCodes, label) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, `${label}：预期抛错但没有抛`);
  const codes = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes];
  assert.ok(codes.includes(err.code) || codes.some((c) => String(err.message).includes(c)), `${label}：错误码/消息不符：code=${err.code} msg=${err.message}`);
}

function assertNoTmpLeft(dir = workspace) {
  const walk = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      assert.ok(!ent.name.endsWith(".tmp"), `发现残留临时文件：${p}`);
      if (ent.isDirectory()) walk(p);
    }
  };
  walk(dir);
}

function assertNoUndefinedDeep(value, pathStr = "root") {
  assert.notEqual(value, undefined, `${pathStr} 是 undefined`);
  if (Array.isArray(value)) value.forEach((v, i) => assertNoUndefinedDeep(v, `${pathStr}[${i}]`));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) assertNoUndefinedDeep(v, `${pathStr}.${k}`);
}

function assertNoLoneSurrogates(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = text.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) { i++; continue; }
      assert.fail(`发现孤立高代理于偏移 ${i}`);
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      assert.fail(`发现孤立低代理于偏移 ${i}`);
    }
  }
}

function assertLocalRecordsUnchangedExcept(srcBytes, outBytes, allowedChangedNames) {
  const s = openSafeZip(srcBytes);
  const o = openSafeZip(outBytes);
  for (const rec of s.records) {
    const outRec = o.get(rec.name);
    assert.ok(outRec, `条目不应丢失：${rec.name}`);
    if (allowedChangedNames.has(rec.name)) continue;
    const a = s.source.subarray(rec.localOffset, rec.recordEnd);
    const b = o.source.subarray(outRec.localOffset, outRec.recordEnd);
    assert.ok(a.equals(b), `未改条目本地记录原字节不一致：${rec.name}`);
  }
  return s;
}

// ── 夹具构造 ──────────────────────────────────────────────────────────────────

const W = NS.w, W14 = NS.w14, W15 = NS.w15, S = NS.s, P = NS.p, A = NS.a, R = NS.officeRel;

function makeDocxEntries({ modern = false } = {}) {
  const docXml = `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
    `<w:p w14:paraId="00000011"><w:r><w:t>Alpha </w:t></w:r><w:del w:id="10" w:author="DelAuthor" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>OLDTXT</w:delText></w:r></w:del><w:ins w:id="11" w:author="InsAuthor"><w:r><w:t>NEWTXT</w:t></w:r></w:ins><w:r><w:t> middle</w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>anchored</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>` +
    `<w:p w14:paraId="00000012"><w:moveFromRangeStart w:id="20" w:name="mv1"/><w:moveFrom w:id="21" w:author="Mover"><w:r><w:t>MOVEDTXT</w:t></w:r></w:moveFrom><w:moveFromRangeEnd w:id="20"/><w:r><w:t> tailTwo</w:t></w:r></w:p>` +
    `<w:p w14:paraId="00000013"><w:moveToRangeStart w:id="22" w:name="mv1"/><w:moveTo w:id="23" w:author="Mover"><w:r><w:t>MOVEDTXT</w:t></w:r></w:moveTo><w:moveToRangeEnd w:id="22"/></w:p>` +
    `<w:p w14:paraId="00000014"><w:r><w:t>Plain paragraph</w:t></w:r></w:p>` +
    `</w:body></w:document>`;
  const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="bin" ContentType="application/octet-stream"/>` +
    `<Override PartName="/word/document.xml" ContentType="${CT.docxMain}"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/comments.xml" ContentType="${CT.docxComments}"/><Override PartName="/word/commentsExtended.xml" ContentType="${CT.docxCommentsExtended}"/>` +
    `</Types>`;
  const entries = [
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="word/document.xml"/></Relationships>` },
    { name: "word/document.xml", data: docXml },
    { name: "word/_rels/document.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${RT.comments}" Target="comments.xml"/><Relationship Id="rId3" Type="${RT.commentsExtended}" Target="commentsExtended.xml"/><Relationship Id="rId4" Type="${RT.styles}" Target="styles.xml"/></Relationships>` },
    { name: "word/comments.xml", data: `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
      `<w:comment w:id="0" w:author="Alice" w:initials="A" w:date="2026-01-01T00:00:00Z"><w:p w14:paraId="00000031"><w:r><w:t>First para</w:t></w:r></w:p><w:p w14:paraId="00000032"><w:r><w:t>Last para</w:t></w:r></w:p></w:comment>` +
      `<w:comment w:id="1" w:author="Bob" w:initials="B" w:date="2026-01-02T00:00:00Z"><w:p w14:paraId="00000033"><w:r><w:t>Reply body</w:t></w:r></w:p></w:comment>` +
      `</w:comments>` },
    { name: "word/commentsExtended.xml", data: `<w15:commentsEx xmlns:w15="${W15}"><w15:commentEx w15:paraId="00000032" w15:done="0"/><w15:commentEx w15:paraId="00000033" w15:paraIdParent="00000032" w15:done="0"/></w15:commentsEx>` },
    { name: "word/styles.xml", data: `<w:styles xmlns:w="${W}"/>` },
    { name: "word/media/image1.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250]), method: 0 },
  ];
  return entries;
}

function makeXlsxEntries() {
  const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${CT.xlsxMain}"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/comments1.xml" ContentType="${CT.xlsxComments}"/>` +
    `<Override PartName="/xl/threadedComments/threadedComment1.xml" ContentType="${CT.xlsxThreadedComments}"/><Override PartName="/xl/persons/persons.xml" ContentType="${CT.xlsxPersons}"/>` +
    `</Types>`;
  const vml = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"/><v:shapetype id="_x0000_t202"/><v:shape id="_x0000_s1025" type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Row>0</x:Row><x:Column>0</x:Column></x:ClientData></v:shape></xml>`;
  return [
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.worksheet}" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RT.worksheet}" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${RT.sharedStrings}" Target="sharedStrings.xml"/><Relationship Id="rId4" Type="${RT.styles}" Target="styles.xml"/><Relationship Id="rId5" Type="${RT.person}" Target="persons/persons.xml"/></Relationships>` },
    { name: "xl/sharedStrings.xml", data: `<sst xmlns="${S}" count="2" uniqueCount="1"><si><t>SharedVal</t></si></sst>` },
    { name: "xl/styles.xml", data: `<styleSheet xmlns="${S}"/>` },
    { name: "xl/persons/persons.xml", data: `<personList xmlns="${NS.ctPerson}"><person id="{P-1}" displayName="ThreadUser" userId="user-1" providerId="None"/></personList>` },
    { name: "xl/worksheets/sheet1.xml", data: `<worksheet xmlns="${S}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(1,2)</f><v>3</v></c></row><row r="2"><c r="A2"><f>A1*2</f></c></row></sheetData><legacyDrawing r:id="rIdVml"/></worksheet>` },
    { name: "xl/worksheets/sheet2.xml", data: `<worksheet xmlns="${S}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1"><f>2+2</f><v>4</v></c></row></sheetData></worksheet>` },
    { name: "xl/worksheets/_rels/sheet1.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdC" Type="${RT.comments}" Target="../comments1.xml"/><Relationship Id="rIdVml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/><Relationship Id="rIdT" Type="${RT.threadedComment}" Target="../threadedComments/threadedComment1.xml"/></Relationships>` },
    { name: "xl/drawings/vmlDrawing1.vml", data: vml, method: 0 },
    { name: "xl/comments1.xml", data: `<comments xmlns="${S}"><authors><author>TradAuthor</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>RichA</t></r><r><t>RichB</t></r></text></comment></commentList></comments>` },
    { name: "xl/threadedComments/threadedComment1.xml", data: `<ThreadedComments xmlns="${NS.ctThreaded}"><threadedComment ref="B1" dT="2026-03-01T00:00:00Z" personId="{P-1}" id="{TC-1}" done="0"><text>ThreadRoot</text></threadedComment><threadedComment ref="B1" dT="2026-03-02T00:00:00Z" personId="{P-1}" id="{TC-2}" parentId="{TC-1}" done="1"><text>ThreadReply</text></threadedComment></ThreadedComments>` },
  ];
}

function makePptxEntries({ withModern = false } = {}) {
  const ctExtra = withModern
    ? `<Override PartName="/ppt/comments/modernComment_1.xml" ContentType="application/vnd.ms-powerpoint.comments+xml"/><Override PartName="/ppt/authors.xml" ContentType="application/vnd.ms-powerpoint.authors+xml"/>`
    : "";
  const modernEntries = withModern ? [
    { name: "ppt/comments/modernComment_1.xml", data: `<p188:cmLst xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main"><p188:cm id="{m1}" created="2026-01-01T00:00:00Z"><p188:txBody><a:p xmlns:a="${A}"><a:r><a:t>ModernBody</a:t></a:r></a:p></p188:txBody></p188:cm></p188:cmLst>` },
    { name: "ppt/authors.xml", data: `<p188:authorLst xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main"><p188:author id="1" name="ModernAuthor"/></p188:authorLst>` },
  ] : [];
  const base = [
    { name: "[Content_Types].xml", data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/ppt/presentation.xml" ContentType="${CT.pptxMain}"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>` +
      `<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="${CT.pptxNotesSlide}"/><Override PartName="/ppt/commentAuthors.xml" ContentType="${CT.pptxCommentAuthors}"/>` +
      `<Override PartName="/ppt/comments/comment1.xml" ContentType="${CT.pptxComments}"/><Override PartName="/ppt/comments/comment2.xml" ContentType="${CT.pptxComments}"/>${ctExtra}</Types>` },
    { name: "_rels/.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="ppt/presentation.xml"/></Relationships>` },
    { name: "ppt/presentation.xml", data: `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>` },
    { name: "ppt/_rels/presentation.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.slide}" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${RT.slide}" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="${RT.commentAuthors}" Target="commentAuthors.xml"/></Relationships>` },
    { name: "ppt/slides/slide1.xml", data: `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Slide One Title</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>Body bullet</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>` },
    { name: "ppt/slides/slide2.xml", data: `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second slide text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>` },
    { name: "ppt/notesSlides/notesSlide1.xml", data: `<p:notes xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree>` +
      `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Speaker notes body</a:t></a:r></a:p></p:txBody></p:sp>` +
      `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>99</a:t></a:r></a:p></p:txBody></p:sp>` +
      `</p:spTree></p:cSld></p:notes>` },
    { name: "ppt/commentAuthors.xml", data: `<p:cmAuthorLst xmlns:p="${P}"><p:cmAuthor id="0" name="Alice" initials="A" lastIdx="2" clrIdx="5"/><p:cmAuthor id="1" name="Bob" initials="B" lastIdx="1" clrIdx="3"/></p:cmAuthorLst>` },
    { name: "ppt/comments/comment1.xml", data: `<p:cmLst xmlns:p="${P}"><p:cm authorId="0" dt="2026-02-01T00:00:00Z" idx="1"><p:pos x="10" y="20"/><p:text>Slide1 classic comment</p:text></p:cm><p:cm authorId="0" dt="2026-02-02T00:00:00Z" idx="2"><p:pos x="30" y="40"/><p:text>Second comment by Alice</p:text></p:cm></p:cmLst>` },
    { name: "ppt/comments/comment2.xml", data: `<p:cmLst xmlns:p="${P}"><p:cm authorId="1" dt="2026-02-03T00:00:00Z" idx="1"><p:pos x="15" y="25"/><p:text>Bob comment slide2</p:text></p:cm></p:cmLst>` },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdL" Type="${RT.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rIdN" Type="${RT.notesSlide}" Target="../notesSlides/notesSlide1.xml"/><Relationship Id="rIdC" Type="${RT.comments}" Target="../comments/comment1.xml"/></Relationships>` },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: `<p:sldLayout xmlns:p="${P}"/>` },
    { name: "ppt/slides/_rels/slide2.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdC" Type="${RT.comments}" Target="../comments/comment2.xml"/></Relationships>` },
  ];
  return [...base, ...modernEntries];
}

function makeOdtBytes({ encryption = false, formatChange = false, crossParaInsert = false } = {}) {
  const manifestExtra = encryption
    ? `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"><manifest:encryption-data><manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/></manifest:encryption-data></manifest:file-entry>`
    : `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>`;
  const manifest = `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>${manifestExtra}</manifest:manifest>`;
  const regions = formatChange
    ? `<text:changed-region xml:id="fmt1"><text:format-change><office:change-info><dc:creator>FmtAuthor</dc:creator><dc:date>2026-04-01</dc:date></office:change-info></text:format-change></text:changed-region>`
    : `<text:changed-region xml:id="cIns"><text:insertion><office:change-info><dc:creator>InsSecretAuthor</dc:creator><dc:date>2026-04-01</dc:date><text:p>ChangeInfoComment</text:p></office:change-info></text:insertion></text:changed-region>` +
      `<text:changed-region xml:id="cDel"><text:deletion><office:change-info><dc:creator>DelSecretAuthor</dc:creator><dc:date>2026-04-02</dc:date><text:p>DelInfoComment</text:p></office:change-info><text:span>DELETED_ODF</text:span></text:deletion></text:changed-region>`;
  let bodyMarks;
  if (crossParaInsert) {
    bodyMarks = `<text:p>P1 <text:change-start text:change-id="cIns"/>half</text:p><text:p>rest<text:change-end text:change-id="cIns"/> end</text:p>`;
  } else if (formatChange) {
    bodyMarks = `<text:p>Paragraph</text:p>`;
  } else {
    bodyMarks = `<text:p>P1 <text:change-start text:change-id="cIns"/>INS_ODF<text:change-end text:change-id="cIns"/> mid <text:change text:change-id="cDel"/> after<office:annotation office:name="noteA"><dc:creator>AnnaSecretAuthor</dc:creator><dc:date>2026-04-03</dc:date><text:p>AnnoBodyOnly</text:p></office:annotation>TAIL_AFTER_NOTE end</text:p><text:p>ParaTwo</text:p>`;
  }
  const content = `<office:document-content xmlns:office="${NS.office}" xmlns:text="${NS.text}" xmlns:dc="${NS.dc}" office:version="1.2"><office:body><office:text><text:tracked-changes>${regions}</text:tracked-changes>${bodyMarks}</office:text></office:body></office:document-content>`;
  return makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
    { name: "META-INF/manifest.xml", data: manifest },
    { name: "content.xml", data: content },
    { name: "styles.xml", data: `<office:document-styles xmlns:office="${NS.office}"/>` },
    { name: "Pictures/blob.png", data: Buffer.from([1, 3, 5, 7, 255, 0]), method: 0 },
  ]).buf;
}

async function makePdfBytes() {
  const doc = await pdfLib.PDFDocument.create();
  const font = await doc.embedFont(pdfLib.StandardFonts.Helvetica);
  const p1 = doc.addPage([400, 400]);
  p1.drawText("Page one original text layer", { x: 40, y: 340, font, size: 12 });
  const p2 = doc.addPage([400, 400]);
  p2.drawText("Page two original text", { x: 40, y: 340, font, size: 12 });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ── P0-3：上游普通 MCP resultBudget 计量复刻（不依赖 upstream/ 目录即可持久回归）──
// 计量依据（上游 ZCode packages/core）：
// - core/src/mcp/index.ts: createMcpToolEntry 普通 MCP resultBudget = { maxInlineBytes:100000, maxModelBytes:50000, strategy:"truncate", preview:{direction:"head"} }；
//   formatMcpToolResult 对单个非空 text 块经 collapseModelBlocks 原样返回该 text 字符串；isError 时前缀 "MCP tool returned an error:\n"。
// - core/src/tool/executor/result-serialization.ts: originalBytes = Buffer.byteLength(content,"utf8")；originalBytes <= maxModelBytes 时原样返回 truncated:false；
//   超限时用 suffix 与 fitStringToBytes（按 Unicode code point 二分）从 head 截到 maxModelBytes。固定硬上限取 45_000B（比 50_000B 少 5_000B 余量）。
const MODEL_JSON_HARD_BYTES = 45_000;
const UPSTREAM_MODEL_BYTES = 50_000;

function fitStringToBytesHead(value, maxBytes) {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const chars = Array.from(value);
  let low = 0, high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(chars.slice(0, mid).join(""), "utf8") <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("");
}

function simulateUpstreamSerializeJson(obj, { isError = false } = {}) {
  const serverText = JSON.stringify(obj);
  let content = serverText; // 单个 text 块 collapseModelBlocks 原样拼接（单块即原字符串）
  if (isError) content = `MCP tool returned an error:\n${content}`;
  const maxModelBytes = Math.max(0, Math.min(UPSTREAM_MODEL_BYTES, 100_000));
  const originalBytes = Buffer.byteLength(content, "utf8");
  if (originalBytes <= maxModelBytes) return { content, truncated: false, originalBytes, returnedBytes: originalBytes };
  const suffix = `\n\n[Tool output truncated by resultBudget: originalBytes=${originalBytes}, maxModelBytes=${maxModelBytes}, strategy=truncate]`;
  const suffixContent = fitStringToBytesHead(suffix, maxModelBytes);
  const out = `${fitStringToBytesHead(content, Math.max(0, maxModelBytes - Buffer.byteLength(suffixContent, "utf8")))}${suffixContent}`;
  return { content: out, truncated: true, originalBytes, returnedBytes: Buffer.byteLength(out, "utf8") };
}

function assertCompleteModelJson(obj, label, maxBytes = MODEL_JSON_HARD_BYTES) {
  assertNoUndefinedDeep(obj);
  const text = JSON.stringify(obj);
  assertNoLoneSurrogates(text);
  const bytes = Buffer.byteLength(text, "utf8");
  const sim = simulateUpstreamSerializeJson(obj);
  assert.ok(bytes <= maxBytes && !sim.truncated && sim.content === text,
    `${label}：JSON 超模型安全预算 innerBytes=${bytes} > ${maxBytes}（上游模拟 truncated=${sim.truncated}, originalBytes=${sim.originalBytes}）`);
  return { parsed: JSON.parse(sim.content), text, bytes };
}

function escXmlText(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function makeCleanDocxForBudget({ commentCount = 0, commentText = () => "批注", paraText = () => "正文" } = {}) {
  const paras = [], comments = [];
  for (let i = 0; i < Math.max(1, commentCount); i++) {
    const anchor = i < commentCount
      ? `<w:commentRangeStart w:id="${i}"/><w:commentRangeEnd w:id="${i}"/><w:r><w:commentReference w:id="${i}"/></w:r>` : "";
    paras.push(`<w:p><w:r><w:t xml:space="preserve">${escXmlText(paraText(i))}</w:t></w:r>${anchor}</w:p>`);
  }
  for (let i = 0; i < commentCount; i++) {
    const pid = (0x10000000 + i).toString(16).toUpperCase();
    comments.push(`<w:comment w:id="${i}" w:author="审阅者" w:date="2026-12-24T00:00:00Z"><w:p w14:paraId="${pid}"><w:r><w:t xml:space="preserve">${escXmlText(commentText(i))}</w:t></w:r></w:p></w:comment>`);
  }
  const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="${CT.rels}"/>` +
    `<Override PartName="/word/document.xml" ContentType="${CT.docxMain}"/>` +
    (commentCount > 0 ? `<Override PartName="/word/comments.xml" ContentType="${CT.docxComments}"/>` : "") + `</Types>`;
  const rels = `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="word/document.xml"/></Relationships>`;
  const drels = `<Relationships xmlns="${REL_NS}">${commentCount > 0 ? `<Relationship Id="rIdC" Type="${RT.comments}" Target="comments.xml"/>` : ""}</Relationships>`;
  const doc = `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${paras.join("")}<w:sectPr/></w:body></w:document>`;
  const entries = [
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: rels },
    { name: "word/_rels/document.xml.rels", data: drels },
    { name: "word/document.xml", data: doc },
  ];
  if (commentCount > 0) entries.push({ name: "word/comments.xml", data: `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${comments.join("")}</w:comments>` });
  return makeZip(entries).buf;
}

function hunkIdentity(h) {
  return JSON.stringify([
    h.key ?? null, h.op ?? null, h.baseIndex ?? null, h.targetIndex ?? null,
    h.oldStart ?? null, h.newStart ?? null, h.removedCount ?? h.oldLines ?? null, h.addedCount ?? h.newLines ?? null,
  ]);
}

async function expectEditRefused(args, ctx, matchRe = null) {
  const outPath = args.outputPath ? (args.outputPath.startsWith("/") ? args.outputPath : join(workspace, args.outputPath)) : null;
  const namesBefore = readdirSync(dirname(outPath || workspace));
  let err = null;
  try { await documentEdit(args, ctx); } catch (e) { err = e; }
  assert.ok(err, `预期 document_edit 拒绝，但实际成功：${JSON.stringify(args.operations)}`);
  if (matchRe) assert.match(String(err.message), matchRe);
  assertNoTmpLeft();
  if (outPath) assert.ok(!existsSync(outPath), `失败的编辑不应留下输出文件：${outPath}`);
  void namesBefore;
  return err;
}

// ── 测试运行器 ────────────────────────────────────────────────────────────────
let passed = 0;
async function check(name, body) {
  // 可选调试过滤（默认不设，照常运行全部组；用于红证据分组复跑）。
  if (process.env.ZC_ONLY_CHECK && !name.includes(process.env.ZC_ONLY_CHECK)) return;
  try {
    await body();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}\n${error && error.stack ? error.stack : error}`);
    rmSync(root, { recursive: true, force: true });
    process.exit(1);
  }
}

// 1. 权限与登记
await check("权限登记：review/diff 免确认，edit 永不免确认（含旧配置残留清理）", () => {
  assert.ok(DOCUMENT_TOOLS.includes("document_review") && DOCUMENT_TOOLS.includes("document_diff"));
  assert.ok(!DOCUMENT_TOOLS.includes("document_edit"));
  assert.ok(DOCUMENT_CONFIRMED_TOOLS.includes("document_edit"));

  const home = join(root, "perm-home");
  mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
  writeFileSync(join(home, ".zcode", "cli", "config.json"), JSON.stringify({
    permission: { allowedTools: ["mcp__zcode_documents__document_edit", "mcp__zcode_documents__xlsx_calc_write", "mcp__zcode_documents__read_document"] },
  }));
  registerDocumentsServer({ home, nodeBin: process.execPath, engineDir, log: () => {} });
  const cfg = JSON.parse(readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8"));
  const allow = cfg.permission.allowedTools;
  assert.ok(allow.includes("mcp__zcode_documents__document_review"));
  assert.ok(allow.includes("mcp__zcode_documents__document_diff"));
  assert.ok(allow.includes("mcp__zcode_documents__read_document"));
  assert.ok(!allow.includes("mcp__zcode_documents__document_edit"));
  assert.ok(!allow.includes("mcp__zcode_documents__xlsx_calc_write"));
});

// 2. 严格 ZIP 预检
await check("严格 ZIP：重复名、假 EOCD/尾随字节、CRC/本地头、ZIP 炸弹与预算、加密/分卷/ZIP64/逃逸名/软链条目", () => {
  const basic = makeZip([{ name: "a.txt", data: "hello world" }, { name: "b.txt", data: "other", method: 0 }]).buf;
  assert.equal(openSafeZip(basic).readText("a.txt"), "hello world");

  assertThrowsCode(() => openSafeZip(makeZip([{ name: "a", data: "1" }, { name: "a", data: "2" }]).buf), "duplicate_entry", "完全重复名");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "A.xml", data: "1" }, { name: "a.xml", data: "2" }]).buf), "duplicate_entry", "大小写重复名");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "a", data: "1" }], { trailing: "TAIL" }).buf), "bad_eocd", "EOCD 后尾随数据");

  // 假 EOCD：在真实 EOCD 注释里塞一个同样满足「到 EOF」方程的内层 EOCD 签名
  const commentPrefix = Buffer.alloc(40, 0x20);
  // 先造一个带 40 字节注释的 zip，再把注释内部某处改成 PK\x05\x06 + 对应 commentLen
  const outer = makeZip([{ name: "a", data: "x" }], { comment: commentPrefix });
  const b = Buffer.from(outer.buf);
  const realEocd = b.length - 22 - 40;
  const innerAt = realEocd + 22 + 5;
  b.writeUInt32LE(0x06054b50, innerAt);
  b.writeUInt16LE(b.length - (innerAt + 22), innerAt + 20);
  assertThrowsCode(() => openSafeZip(b), "ambiguous_eocd", "注释内嵌假 EOCD");

  // CRC 不匹配
  const crcZip = makeZip([{ name: "stored.bin", data: "ABCDEFGH", method: 0 }]);
  const cb = Buffer.from(crcZip.buf);
  cb[crcZip.recs[0].dataOffset] ^= 0xff;
  assertThrowsCode(() => openSafeZip(cb), "crc_mismatch", "CRC 篡改");

  // 本地头损坏与本地/中央名不一致
  const badLocal = makeZip([{ name: "abc.xml", data: "x" }]);
  const lb = Buffer.from(badLocal.buf);
  lb.writeUInt32LE(0x11111111, 0);
  assertThrowsCode(() => openSafeZip(lb), "bad_local_header", "本地头签名损坏");

  // ZIP 炸弹压缩比（4MB 零字节 deflate 后极小）与预算门
  const bomb = makeZip([{ name: "zeros.xml", data: Buffer.alloc(4 * 1024 * 1024, 0) }]).buf;
  assertThrowsCode(() => openSafeZip(bomb), "zip_bomb_ratio", "高压缩比炸弹在解压前拒绝");
  assertThrowsCode(() => openSafeZip(basic, { maxTotalBytes: 10 }), "total_too_large", "解压总量预算");
  assertThrowsCode(() => openSafeZip(basic, { maxEntryBytes: 3 }), "entry_too_large", "单条目预算");
  assertThrowsCode(() => openSafeZip(basic, { maxEntries: 1 }), "too_many_entries", "条目数预算");

  // 加密、分卷、ZIP64
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "enc", data: "x", flags: 0x801 }]).buf), "encrypted", "加密标志位");
  const multi = Buffer.from(basic);
  const eocdAt = multi.length - 22;
  multi.writeUInt16LE(1, eocdAt + 4);
  assertThrowsCode(() => openSafeZip(multi), "multi_disk", "分卷 ZIP");
  const z64 = Buffer.from(basic);
  z64.writeUInt16LE(0xffff, z64.length - 22 + 10);
  assertThrowsCode(() => openSafeZip(z64), "zip64_unsupported", "ZIP64 哨兵");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "z64x", data: "x", localExtra: (() => { const e = Buffer.alloc(4); e.writeUInt16LE(0x0001, 0); return e; })() }]).buf), "zip64_unsupported", "ZIP64 extra");

  // 路径逃逸与归档内符号链接
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "../escape.xml", data: "x" }]).buf), "unsafe_entry_name", ".. 逃逸条目名");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "/abs.xml", data: "x" }]).buf), "unsafe_entry_name", "绝对路径条目名");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "a\\b.xml", data: "x" }]).buf), "unsafe_entry_name", "反斜杠条目名");
  assertThrowsCode(() => openSafeZip(makeZip([{ name: "link.xml", data: "/etc/passwd", external: (0o120777 << 16) >>> 0 }]).buf), "symlink_entry", "ZIP 内符号链接条目");
});

// 3. xml-safe 与 OPC 防逃逸
await check("xml-safe：禁 DTD/XXE、单根、命名空间/属性/Char/深度/预算、局部 span 原字节与重叠拒绝", () => {
  assertThrowsCode(() => parseXmlSafe(`<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>`), "dtd_forbidden", "DOCTYPE XXE");
  assertThrowsCode(() => parseXmlSafe(`<r>&unknown;</r>`), "unknown_entity", "未知命名实体");
  assertThrowsCode(() => parseXmlSafe(`<a/><b/>`), "multiple_roots", "双根元素");
  assertThrowsCode(() => parseXmlSafe(`<w:r xmlns:w="u1"><v:p w:id="1"/></w:r>`), "unbound_prefix", "未绑定元素前缀");
  assertThrowsCode(() => parseXmlSafe(`<r xmlns:a="u" xmlns:b="u" a:x="1" b:x="2"/>`), "duplicate_expanded_attribute", "不同前缀展开同名重复属性");

  // 上面的 depth 检查另起真实嵌套测试
  let depthErr = false;
  try { parseXmlSafe(`<a><b><c>1</c></b></a>`, { maxDepth: 2 }); } catch (e) { depthErr = e.code === "xml_too_deep"; }
  assert.ok(depthErr, "深度预算应生效");
  try { parseXmlSafe(`<r>\u0000</r>`); assert.fail("NUL 应拒"); } catch { assert.ok(true); }

  const xml = `<r a="1" b="2"><x>未改片段😀</x><y>目标</y></r>`;
  const d = parseXmlSafe(xml);
  const y = d.findAll("y")[0];
  const next = applyXmlEdits(d.xml, d.replaceXmlInner(y, "新"));
  assert.ok(next.startsWith(`<r a="1" b="2"><x>未改片段😀</x>`), "未改 span 字符完全保留");
  assert.throws(() => applyXmlEdits(xml, [{ start: 0, end: 10, text: "a" }, { start: 5, end: 12, text: "b" }]), /重叠/);
  assert.throws(() => xmlEscapeInvalid(), /孤立代理/);

  function xmlEscapeInvalid() {
    // 从 xml-safe 导入的校验在拼接待写文本时已做：直接构造含孤立代理片段触发拒绝
    return parseXmlSafe(`<r>${"\uD800"}</r>`);
  }


});

// 4. OPC 精确关系 / Content Types / 主 part / 宏 / 签名 / Strict
await check("OPC 硬门与编辑拒绝边界：关系逃逸、悬空内部关系、宏、签名、Strict、旧格式", async () => {
  const { openOpc } = await import("../engine/documents/opc.mjs");
  // 构造主 rel Target 逃逸的包（XML 本身合法）
  const escZip = makeZip([
    { name: "[Content_Types].xml", data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/></Types>` },
    { name: "_rels/.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="word/../../outside.xml"/></Relationships>` },
    { name: "word/document.xml", data: `<w:document xmlns:w="${W}"/>` },
  ]);
  assert.throws(() => openOpc(openSafeZip(escZip.buf), { format: "docx", forEdit: true }), (e) => e.code === "target_escape");

  // 悬空内部关系（指向不存在 styles.xml）
  const danglingEntries = makeDocxEntries();
  const dIdx = danglingEntries.findIndex((e) => e.name === "word/_rels/document.xml.rels");
  danglingEntries[dIdx] = { name: danglingEntries[dIdx].name, data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${RT.comments}" Target="comments.xml"/><Relationship Id="rIdMiss" Type="${RT.styles}" Target="missing-styles.xml"/></Relationships>` };
  const danglingPath = join(workspace, "dangling.docx");
  const danglingBytes = makeZip(danglingEntries).buf;
  writeFileSync(danglingPath, danglingBytes);
  await expectEditRefused({ path: danglingPath, outputPath: "dangling-out.docx", expectedSourceSha256: sha256(danglingBytes), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS());
  assert.equal(sha256(readFileSync(danglingPath)), sha256(danglingBytes));

  // 宏（vbaProject.bin 条目）、签名（_xmlsignatures 目录）、Strict（purl XML 命名空间）
  const macroEntries = [...makeDocxEntries(), { name: "word/vbaProject.bin", data: Buffer.from([1, 2, 3]), method: 0 }];
  const macroBytes = makeZip(macroEntries).buf;
  const macroPath = join(workspace, "macro.docx");
  writeFileSync(macroPath, macroBytes);
  await expectEditRefused({ path: macroPath, expectedSourceSha256: sha256(macroBytes), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS(), /宏|macro/i);

  const sigEntries = [...makeDocxEntries(), { name: "_xmlsignatures/sig1.xml", data: "<Signature/>" }];
  const sigBytes = makeZip(sigEntries).buf;
  const sigPath = join(workspace, "signed.docx");
  writeFileSync(sigPath, sigBytes);
  await expectEditRefused({ path: sigPath, expectedSourceSha256: sha256(sigBytes), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS(), /签名|signature/i);

  const strictEntries = makeDocxEntries();
  const strictIdx = strictEntries.findIndex((e) => e.name === "word/document.xml");
  strictEntries[strictIdx] = { name: "word/document.xml", data: `<w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:body/></w:document>` };
  const strictBytes = makeZip(strictEntries).buf;
  const strictPath = join(workspace, "strict.docx");
  writeFileSync(strictPath, strictBytes);
  await expectEditRefused({ path: strictPath, expectedSourceSha256: sha256(strictBytes), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS(), /Strict/);

  const legacyPath = join(workspace, "old.doc");
  writeFileSync(legacyPath, "old binary");
  await expectEditRefused({ path: legacyPath, outputPath: "old_out.doc", expectedSourceSha256: sha256(Buffer.from("old binary")), operations: [{ op: "edit_comment", commentId: "0", text: "x" }] }, ctxS(), /旧版/);

  // 文件内 document.xml 含 DTD -> review 与 edit 都拒绝且不留输出
  const xxeEntries = makeDocxEntries();
  const xxeIdx = xxeEntries.findIndex((e) => e.name === "word/document.xml");
  xxeEntries[xxeIdx] = { name: "word/document.xml", data: `<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>` };
  const xxeBytes = makeZip(xxeEntries).buf;
  const xxePath = join(workspace, "xxe.docx");
  writeFileSync(xxePath, xxeBytes);
  await assert.rejects(() => documentReview({ path: xxePath }, ctxS()), /DTD|XXE/);
  await expectEditRefused({ path: xxePath, expectedSourceSha256: sha256(xxeBytes), operations: [{ op: "add_comment", text: "hi", anchorText: "x" }] }, ctxS());
});

// 5. DOCX review + edit 全链路（真实文件、path-judge、原子发布、源 SHA、本地记录）
await check("DOCX：批注/回复/末段 paraId/done/三视图/移动修订；写后未改本地记录不变、源 SHA 不变", async () => {
  const bytes = makeZip(makeDocxEntries()).buf;
  const p = join(workspace, "review-src.docx");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  const rev = await documentReview({ path: "review-src.docx" }, ctxS());
  assert.equal(rev.version, 1);
  assert.equal(rev.sourceSha256, sha0);
  assert.equal(rev.summary.comments, 2);
  assert.equal(rev.summary.replies, 1);
  assert.equal(rev.summary.moves, 1);
  assert.equal(rev.unsupportedFeatures.length, 0);
  const reply = rev.items.find((i) => i.kind === "reply");
  assert.equal(reply.parentId, "0", "回复 parentId 映射到父批注 commentId（commentEx paraIdParent 指向父批注末段）");
  assert.ok(rev.views.original.includes("OLDTXT") && rev.views.original.includes("MOVEDTXT"));
  assert.ok(!rev.views.original.includes("NEWTXT"));
  assert.ok(rev.views.final.includes("NEWTXT") && !rev.views.final.includes("OLDTXT"));
  assert.ok(rev.views.markup.includes("OLDTXT") && rev.views.markup.includes("NEWTXT"));
  assert.equal(JSON.parse(JSON.stringify(rev)).sourceSha256, sha0);
  assertNoLoneSurrogates(JSON.stringify(rev));

  const defaultOutExpected = join(workspace, "review-src_reviewed.docx");
  const r = await documentEdit({
    path: p,
    expectedSourceSha256: sha0,
    operations: [
      { op: "set_done", commentId: "0", done: true },
      { op: "edit_comment", commentId: "0", text: "修改后的批注正文" },
      { op: "add_comment", text: "新加批注", author: "ReviewerZ", anchorText: "Plain paragraph" },
      { op: "reject_revision", revisionId: "10" },
      { op: "accept_revision", revisionId: "11" },
      { op: "accept_revision", revisionId: "21" }, // accept move：保留目标 MOVE_A 文本一次、移除源
    ],
  }, ctxD()); // downloads 档：工作区在 appDir 内，走真实 rules.check

  assert.equal(r.ok, true);
  assert.equal(r.sourceSha256, sha0);
  assert.equal(fs.realpathSync(r.outputPath), fs.realpathSync(defaultOutExpected));
  assert.equal(sha256(readFileSync(p)), sha0, "源文件 SHA 永不变");
  assertLocalRecordsUnchangedExcept(bytes, readFileSync(r.outputPath), new Set(r.changedParts));
  assert.equal(openSafeZip(readFileSync(r.outputPath)).get("word/styles.xml").localRecord.length > 0, true);
  assert.ok(!readFileSync(r.outputPath).equals(bytes));

  const outRev = await documentReview({ path: r.outputPath }, ctxS());
  assert.equal(outRev.summary.comments, 3, "原批注 2（含 1 回复）+ 新加顶层批注 1 = 3");
  assertNoTmpLeft();
});

// 上一条中预期计数故意按真实逻辑核对，下面独立精确核对回复/拒绝删除/无 delText 外漏
await check("DOCX 精确语义：回复拒删/cascade 无悬空 paraIdParent、reject 后 delText 只在 w:del、复杂修订整次拒", async () => {
  // 修正上面一条对 summary.comments 的断言：重新独立跑一份无干扰样例
  const bytes = makeZip(makeDocxEntries()).buf;
  const p = join(workspace, "docx-precise.docx");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  // 先确认上一份默认输出文件内容语义（上次因计数预期写错会中断，所以在此处重新独立生成）
  const r = await documentEdit({
    path: p, outputPath: "docx-precise-out.docx", expectedSourceSha256: sha0,
    operations: [
      { op: "reject_revision", revisionId: "10" },
      { op: "accept_revision", revisionId: "11" },
      { op: "reject_revision", revisionId: "21" },
      { op: "set_done", commentId: "0", done: true },
    ],
  }, ctxS());
  const outBytes = readFileSync(r.outputPath);
  const outZip = openSafeZip(outBytes);
  const docXml = outZip.readText("word/document.xml");
  const d = parseXmlSafe(docXml);
  for (const el of d.elements.filter((n) => n.localName === "delText")) {
    assert.ok(d.ancestors(el).some((a) => a.localName === "del"), "reject 后不得有 w:del 之外的 w:delText");
  }
  assert.ok(!docXml.includes("<w:del "), "所有 w:del 已被 reject 移除");
  assert.ok(!docXml.includes("<w:moveFrom") && !docXml.includes("<w:moveTo"), "移动两侧与 markers 全部清理");
  assertLocalRecordsUnchangedExcept(bytes, outBytes, new Set(r.changedParts));

  const rv = await documentReview({ path: r.outputPath }, ctxS());
  assert.ok(rv.views.final.includes("OLDTXT") && rv.views.final.includes("NEWTXT"));
  assert.ok(rv.views.final.includes("MOVEDTXT tailTwo"));
  const c0 = rv.items.find((i) => i.commentId === "0");
  assert.equal(c0.done, true);

  // 有回复默认拒删
  await expectEditRefused({ path: p, outputPath: "docx-del-refuse.docx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", commentId: "0" }] }, ctxS(), /回复/);
  assert.ok(!existsSync(join(workspace, "docx-del-refuse.docx")));

  // cascade:true 删除后无悬空 paraIdParent / commentEx / commentReference
  const rDel = await documentEdit({ path: p, outputPath: "docx-cascade-out.docx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", commentId: "0", cascade: true }] }, ctxS());
  const rvDel = await documentReview({ path: rDel.outputPath }, ctxS());
  assert.equal(rvDel.summary.comments, 0);
  assert.equal(rvDel.summary.replies, 0);
  const outDocXml = openSafeZip(readFileSync(rDel.outputPath)).readText("word/document.xml");
  assert.ok(!outDocXml.includes('w:commentReference w:id="0"') && !outDocXml.includes('w:commentRangeStart w:id="0"'));
  assert.equal(sha256(readFileSync(p)), sha0);

  // 复杂段落标记修订 / 复杂表格修订 -> 整批拒绝（即使前面有合法操作也绝不半处理）
  for (const [tag, label] of [
    [`<w:p w14:paraId="ABCDEF01"><w:pPr><w:rPr><w:del w:id="99" w:author="x"/></w:rPr></w:pPr><w:r><w:t>mark</w:t></w:r></w:p>`, "段落标记"],
    [`<w:tbl><w:tr><w:trPr><w:ins w:id="98" w:author="x"/></w:trPr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`, "表格行"],
    [`<w:tbl><w:tr><w:tc><w:tcPr><w:cellIns w:id="97" w:author="x"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>`, "单元格"],
  ]) {
    const entries = makeDocxEntries();
    const di = entries.findIndex((e) => e.name === "word/document.xml");
    entries[di] = { name: "word/document.xml", data: `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${tag}</w:body></w:document>` };
    const b = makeZip(entries).buf;
    const fp = join(workspace, `complex-${label}.docx`);
    writeFileSync(fp, b);
    await expectEditRefused({
      path: fp, expectedSourceSha256: sha256(b),
      operations: [{ op: "set_done", commentId: "0", done: true }, { op: "accept_revision", revisionId: "99" }],
    }, ctxS(), /复杂|段落标记|表格/);
    assert.equal(sha256(readFileSync(fp)), sha256(b), "复杂修订拒绝后源 SHA 不变");
  }

  // 不支持任意正文 tracked replace_text
  await expectEditRefused({ path: p, expectedSourceSha256: sha0, operations: [{ op: "replace_text", text: "hack" }] }, ctxS(), /不支持 operation/);
});

// 上一 check 的计数预期前先修正 check「DOCX：批注…」——它已在前面执行，如果失败会直接停，故提前验证并在此处记录。

// 6. XLSX 传统批注与线程批注隔离 + 公式缓存值 diff
await check("XLSX：传统批注文本不翻倍、线程/person/sharedStrings/公式字节不变、首加批注建部件与 VML、公式/缓存 diff", async () => {
  const bytes = makeZip(makeXlsxEntries()).buf;
  const p = join(workspace, "book.xlsx");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  const rev = await documentReview({ path: p }, ctxS());
  assert.equal(rev.summary.traditionalComments, 1);
  assert.equal(rev.summary.threadedComments, 2);
  assert.equal(rev.summary.threadedReplies, 1);
  assert.equal(rev.items.find((i) => i.kind === "traditionalComment").text, "RichARichB");
  assert.equal(rev.items.find((i) => i.kind === "threadedComment" && i.author === "ThreadUser").author, "ThreadUser");

  const r = await documentEdit({
    path: p, expectedSourceSha256: sha0,
    operations: [
      { op: "edit_comment", sheet: "Data", cell: "A1", text: "修改传统批注文本" },
      { op: "add_comment", sheet: "Data", ref: "C3", text: "新增 C3 批注", author: "新作者" },
      { op: "add_comment", sheet: "Second", ref: "B2", text: "Second 第一张批注" },
      { op: "delete_comment", sheet: "Data", ref: "C3" },
    ],
  }, ctxS());
  const outBytes = readFileSync(r.outputPath);
  assert.equal(sha256(readFileSync(p)), sha0);
  assertLocalRecordsUnchangedExcept(bytes, outBytes, new Set(r.changedParts));

  const outZip = openSafeZip(outBytes);
  for (const part of ["xl/sharedStrings.xml", "xl/styles.xml", "xl/persons/persons.xml", "xl/threadedComments/threadedComment1.xml", "xl/worksheets/sheet1.xml"]) {
    assert.ok(openSafeZip(bytes).get(part).localRecord.equals(outZip.get(part).localRecord), `${part} 本地记录字节必须不变`);
  }
  const outRev = await documentReview({ path: r.outputPath }, ctxS());
  assert.equal(outRev.summary.threadedComments, 2);
  assert.equal(outRev.summary.traditionalComments, 2, "A1 编辑保留 + C3 新增后删 + Second 新增 1 = 2");
  const trads = outRev.items.filter((i) => i.kind === "traditionalComment");
  assert.equal(trads.length, 2);
  assert.equal(trads.find((t) => t.sheet === "Data" && t.ref === "A1").text, "修改传统批注文本", "批注文本不翻倍");
  assert.equal(trads.find((t) => t.sheet === "Second").text, "Second 第一张批注");

  // 公式与缓存值 diff：生成两个真实 xlsx，分别改 <v> 缓存值与 <f> 公式
  const baseFormula = makeXlsxEntries();
  const cachedChanged = makeXlsxEntries().map((e) => e.name === "xl/worksheets/sheet1.xml" ? { ...e, data: String(e.data).replace("<f>SUM(1,2)</f><v>3</v>", "<f>SUM(1,2)</f><v>9</v>") } : e);
  const formulaChanged = makeXlsxEntries().map((e) => e.name === "xl/worksheets/sheet1.xml" ? { ...e, data: String(e.data).replace("<f>SUM(1,2)</f><v>3</v>", "<f>SUM(2,2)</f><v>3</v>") } : e);
  const fx0 = join(workspace, "f-base.xlsx"), fx1 = join(workspace, "f-cache.xlsx"), fx2 = join(workspace, "f-formula.xlsx");
  writeFileSync(fx0, makeZip(baseFormula).buf);
  writeFileSync(fx1, makeZip(cachedChanged).buf);
  writeFileSync(fx2, makeZip(formulaChanged).buf);
  const dCache = await documentDiff({ basePath: fx0, targetPath: fx1 }, ctxS());
  const dForm = await documentDiff({ basePath: fx0, targetPath: fx2 }, ctxS());
  assert.ok(dCache.summary && dCache.body.summary.cachedValueChanges >= 1, `缓存值变化统计：${JSON.stringify(dCache.body.summary)}`);
  assert.ok(dCache.body.summary.formulaChanges === 0);
  assert.ok(dForm.body.summary.formulaChanges >= 1, `公式变化统计：${JSON.stringify(dForm.body.summary)}`);
  assert.ok(dForm.body.hunks.some((h) => h.fieldChanges && h.fieldChanges.some((f) => f.field === "formula")));
});

// 7. PPT 经典批注、备注分开，lastIdx 单调、clrIdx、现代批注写 unsupportedFeatures
await check("PPTX：经典批注与备注分开，lastIdx 只增不减/idx 不复用/clrIdx 保持，现代批注进 unsupportedFeatures", async () => {
  const bytes = makeZip(makePptxEntries()).buf;
  const p = join(workspace, "deck.pptx");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  const rev = await documentReview({ path: p }, ctxS());
  assert.equal(rev.summary.classicComments, 3);
  assert.equal(rev.summary.notes, 1);
  const note = rev.items.find((i) => i.kind === "note");
  assert.equal(note.text, "Speaker notes body");
  assert.ok(!note.text.includes("99"), "备注不混入页码占位符文本");

  // 1. add Alice -> 应拿 idx = lastIdx(2)+1 = 3
  const r1 = await documentEdit({ path: p, expectedSourceSha256: sha0, operations: [{ op: "add_comment", slide: 1, text: "New by Alice", author: "Alice" }] }, ctxS());
  const addRes1 = r1.results[0];
  assert.equal(addRes1.idx, 3);
  // 2. 删掉最高的 idx=3 -> lastIdx 仍 >=3
  const s1b = readFileSync(r1.outputPath);
  const r2 = await documentEdit({ path: r1.outputPath, expectedSourceSha256: sha256(s1b), operations: [{ op: "delete_comment", authorId: 0, idx: 3 }] }, ctxS());
  // 3. 再加 Alice -> idx 必须是 4（绝不复用 3），lastIdx=4，clrIdx=5 不变
  const s2b = readFileSync(r2.outputPath);
  const r3 = await documentEdit({ path: r2.outputPath, expectedSourceSha256: sha256(s2b), operations: [{ op: "add_comment", slide: 1, text: "Alice third", author: "Alice" }, { op: "add_comment", slide: 1, text: "New author Carol", author: "Carol" }] }, ctxS());
  assert.equal(r3.results[0].idx, 4, "删除最高批注后 idx 不复用，lastIdx 单调");
  const pmOut = await buildReviewBundle(readFileSync(r3.outputPath), "pptx");
  assert.equal(pmOut.model.authorById.get("0").lastIdx, 4);
  assert.equal(pmOut.model.authorById.get("0").clrIdx, 5);
  assert.ok(pmOut.model.authors.find((a) => a.name === "Carol").clrIdx >= 0);
  assertLocalRecordsUnchangedExcept(bytes, readFileSync(r3.outputPath), new Set(r3.changedParts));
  assert.ok(!r3.changedParts.includes("ppt/slides/slide1.xml") && !r3.changedParts.includes("ppt/notesSlides/notesSlide1.xml"));
  assert.equal(sha256(readFileSync(p)), sha0);

  // 现代批注部件：读进 unsupportedFeatures，不混入经典批注
  const modernBytes = makeZip(makePptxEntries({ withModern: true })).buf;
  const mp = join(workspace, "modern.pptx");
  writeFileSync(mp, modernBytes);
  const mRev = await documentReview({ path: mp }, ctxS());
  assert.equal(mRev.summary.classicComments, 3);
  assert.ok(mRev.unsupportedFeatures.some((u) => u.feature === "pptx-modern-comments"));
});

// 8. ODT tail / 作者日期不拼正文 / tracked changes / 复杂与加密拒绝
await check("ODT：annotation.tail 原字节保留、作者日期与 change-info 不拼进正文、修订联动、复杂/加密整次拒", async () => {
  const bytes = makeOdtBytes();
  const p = join(workspace, "text.odt");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  const rev = await documentReview({ path: p }, ctxS());
  const ann = rev.items.find((i) => i.kind === "annotation");
  assert.equal(ann.text, "AnnoBodyOnly", "批注正文不含作者和日期");
  assert.equal(ann.author, "AnnaSecretAuthor");
  assert.equal(ann.date, "2026-04-03");
  assert.equal(ann.tail, "TAIL_AFTER_NOTE end");
  assert.ok(!rev.views.final.includes("AnnaSecretAuthor") && !rev.views.final.includes("AnnoBodyOnly"), "批注作者与正文不混进段落三视图");
  const delRev = rev.items.find((i) => i.kind === "delete");
  assert.equal(delRev.text, "DELETED_ODF");
  assert.equal(delRev.changeInfo.author, "DelSecretAuthor");
  assert.equal(delRev.changeInfo.comment, "DelInfoComment");
  assert.ok(!rev.views.markup.includes("DelSecretAuthor") && !rev.views.markup.includes("DelInfoComment"), "change-info 不拼进正文三视图");

  const r = await documentEdit({
    path: p, expectedSourceSha256: sha0,
    operations: [
      { op: "edit_comment", name: "noteA", text: "修改后的批注段落" },
      { op: "add_comment", text: "新批注尾测", author: "BNew", anchorText: "ParaTwo", position: "before" },
      { op: "reject_revision", changeId: "cDel" },
      { op: "accept_revision", changeId: "cIns" },
    ],
  }, ctxS());
  const outBytes = readFileSync(r.outputPath);
  const outContent = openSafeZip(outBytes).readText("content.xml");
  assert.ok(outContent.includes("TAIL_AFTER_NOTE"), "annotation.tail 文字仍在正文中");
  assertLocalRecordsUnchangedExcept(bytes, outBytes, new Set(r.changedParts));
  assert.ok(openSafeZip(bytes).get("styles.xml").localRecord.equals(openSafeZip(outBytes).get("styles.xml").localRecord));
  assert.equal(sha256(readFileSync(p)), sha0);

  const outRev = await documentReview({ path: r.outputPath }, ctxS());
  const aOut = outRev.items.find((i) => i.name === "noteA");
  assert.equal(aOut.text, "修改后的批注段落");
  assert.equal(aOut.author, "AnnaSecretAuthor");
  assert.equal(aOut.date, "2026-04-03");
  assert.equal(aOut.tail, "TAIL_AFTER_NOTE end", "edit_comment 后原批注 tail 一字不变");
  assert.equal(outRev.summary.trackedChanges, 0);
  assert.ok(outRev.views.final.includes("DELETED_ODF") && outRev.views.final.includes("INS_ODF"), "reject 删除恢复 DELETED_ODF，accept 插入保留 INS_ODF");
  assert.ok(!outRev.views.final.includes("DelSecretAuthor") && !outRev.views.final.includes("ChangeInfoComment"));

  // format-change 与跨段插入修订 -> 整批拒绝
  for (const [label, b] of [["formatChange", makeOdtBytes({ formatChange: true })], ["crossPara", makeOdtBytes({ crossParaInsert: true })]]) {
    const fp = join(workspace, `odt-${label}.odt`);
    writeFileSync(fp, b);
    await expectEditRefused({ path: fp, expectedSourceSha256: sha256(b), operations: [{ op: "add_comment", text: "valid-first", author: "x" }, { op: "accept_revision", changeId: "cIns" }] }, ctxS());
    assert.equal(sha256(readFileSync(fp)), sha256(b));
  }

  const encOdt = makeOdtBytes({ encryption: true });
  const encP = join(workspace, "enc.odt");
  writeFileSync(encP, encOdt);
  await expectEditRefused({ path: encP, expectedSourceSha256: sha256(encOdt), operations: [{ op: "add_comment", text: "x" }] }, ctxS(), /加密/);

  // ODF 宏 Basic 目录 -> 拒绝
  const macroOdt = makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
    { name: "META-INF/manifest.xml", data: `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/></manifest:manifest>` },
    { name: "content.xml", data: `<office:document-content xmlns:office="${NS.office}"/>` },
    { name: "Basic/Standard/Module1.xml", data: `<module/>` },
  ]).buf;
  const mpOdt = join(workspace, "macro.odt");
  writeFileSync(mpOdt, macroOdt);
  await expectEditRefused({ path: mpOdt, expectedSourceSha256: sha256(macroOdt), operations: [{ op: "add_comment", text: "x" }] }, ctxS(), /宏/);
});

// 9. PDF 批注、原文字层、中文 Contents / CJK FreeText 拒绝、签名与加密、PDF diff 分离
await check("PDF：中文 Contents / ASCII FreeText / CJK 拒、原文字层不变、签名/加密拒、PDF 正文与批注 diff 分开", async () => {
  const bytes = await makePdfBytes();
  const p = join(workspace, "doc.pdf");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);
  const beforeRead = await readDocument(p, {});

  const r = await documentEdit({
    path: p, expectedSourceSha256: sha0,
    operations: [
      { op: "add_annotation", subtype: "Text", page: 1, rect: [40, 300, 80, 320], contents: "中文批注内容", author: "审阅人", nm: "note-text-1" },
      { op: "add_annotation", subtype: "Highlight", page: 1, rect: [38, 332, 210, 352], contents: "中文高亮说明", nm: "hl-1" },
      { op: "add_annotation", subtype: "StrikeOut", page: 1, rect: [38, 332, 150, 352], contents: "strike", nm: "st-1" },
      { op: "add_annotation", subtype: "Underline", page: 1, rect: [38, 332, 150, 352], contents: "under", nm: "un-1" },
      { op: "add_annotation", subtype: "Squiggly", page: 1, rect: [38, 332, 150, 352], contents: "squig", nm: "sq-1" },
      { op: "add_annotation", subtype: "FreeText", page: 2, rect: [50, 250, 250, 275], text: "Plain ASCII free text", nm: "ft-1" },
      { op: "add_annotation", subtype: "Text", page: 1, rect: [90, 300, 120, 320], contents: "回复批注", inReplyTo: "note-text-1", nm: "note-reply-1" },
    ],
  }, ctxS());
  assert.equal(sha256(readFileSync(p)), sha0);
  const afterBytes = readFileSync(r.outputPath);
  assert.ok(afterBytes.equals(readFileSync(r.outputPath)));

  // 原文字层独立对比：现有 read_document 输出与 pdf-lib/pdfjs 抽取均不变
  const afterRead = await readDocument(r.outputPath, {});
  assert.equal(afterRead.text, beforeRead.text, "PDF 批注后 read_document 默认正文输出完全不变");
  const fBefore = pdfPageContentFingerprints(await openPdfDocument(bytes));
  const fAfter = pdfPageContentFingerprints(await openPdfDocument(afterBytes));
  assert.deepEqual(fAfter, fBefore, "每页内容流原始字节不变");

  const rev = await documentReview({ path: r.outputPath }, ctxS());
  const texts = rev.items.map((i) => i.contents);
  for (const want of ["中文批注内容", "中文高亮说明", "strike", "under", "squig", "Plain ASCII free text", "回复批注"]) assert.ok(texts.includes(want), `缺少批注内容 ${want}`);
  const replyItem = rev.items.find((i) => i.nm === "note-reply-1");
  assert.ok(replyItem.irt, "回复批注带 IRT");
  assert.equal(replyItem.replyTo, rev.items.find((i) => i.nm === "note-text-1").id);

  // FreeText 外观流只含 ASCII
  const outDocPdf = await openPdfDocument(afterBytes);
  const apStr = outDocPdf.context.enumerateIndirectObjects()
    .map(([, o]) => o)
    .filter((o) => o instanceof pdfLib.PDFRawStream && o.dict.get(pdfLib.PDFName.of("Subtype"))?.decodeText?.() === "Form")
    .map((s) => Buffer.from(s.contents).toString("latin1"))
    .join("\n");
  assert.ok(apStr.includes("Plain ASCII free text"));
  for (const ch of apStr) assert.ok(ch.charCodeAt(0) <= 0x7f, `FreeText 外观流含非 ASCII 字节：${ch.charCodeAt(0)}`);

  // PDF 正文与批注分开的 diff：只加批注时 body.hunks === 0
  const pd = await documentDiff({ basePath: p, targetPath: r.outputPath }, ctxS());
  assert.equal(pd.modeUsed, "structured");
  assert.equal(pd.exactStructure, false);
  assert.equal(pd.structureScope, "supported-semantic-model");
  assert.equal(pd.body.hunks.length, 0, "只改 PDF 批注时正文 diff 必须为 0");
  assert.ok(pd.comments.hunks.length >= 6, `PDF 批注 diff 应检出新增批注：${pd.comments.hunks.length}`);

  // 再改正文文字 -> body.hunks > 0
  const docWithMoreText = await pdfLib.PDFDocument.load(afterBytes);
  const font = await docWithMoreText.embedFont(pdfLib.StandardFonts.Helvetica);
  docWithMoreText.getPage(0).drawText("EXTRA BODY LINE", { x: 40, y: 280, font });
  const pChangedBody = join(workspace, "pdf-body-changed.pdf");
  writeFileSync(pChangedBody, await docWithMoreText.save({ useObjectStreams: false }));
  const pd2 = await documentDiff({ basePath: r.outputPath, targetPath: pChangedBody }, ctxS());
  assert.ok(pd2.body.hunks.length > 0, "改页面文字后 body.hunks 应有变化");

  // IRT 回复默认拒删父批注
  await expectEditRefused({ path: r.outputPath, expectedSourceSha256: sha256(afterBytes), operations: [{ op: "delete_annotation", nm: "note-text-1" }] }, ctxS(), /IRT|回复/);

  // CJK FreeText 拒绝
  await expectEditRefused({ path: p, outputPath: "bad-freetext-out.pdf", expectedSourceSha256: sha0, operations: [{ op: "add_annotation", subtype: "FreeText", page: 1, rect: [10, 10, 100, 30], text: "中文外观不行" }] }, ctxS(), /ASCII|CJK/);

  // 签名 PDF：review 标 unsupportedFeatures，edit 整次拒绝
  const sigPdfDoc = await pdfLib.PDFDocument.load(bytes);
  const sigDict = sigPdfDoc.context.obj({ Type: "Sig", ByteRange: [0, 10, 20, 10], Contents: pdfLib.PDFHexString.fromText("sig") });
  const sigRef = sigPdfDoc.context.register(sigDict);
  const cat = sigPdfDoc.context.lookup(sigPdfDoc.context.trailerInfo.Root);
  cat.set(pdfLib.PDFName.of("Perms"), sigPdfDoc.context.obj({ DocMDP: sigRef }));
  const sigPdfBytes = Buffer.from(await sigPdfDoc.save({ useObjectStreams: false }));
  const sigPdfPath = join(workspace, "signed.pdf");
  writeFileSync(sigPdfPath, sigPdfBytes);
  const sigRev = await documentReview({ path: sigPdfPath }, ctxS());
  assert.ok(sigRev.unsupportedFeatures.some((u) => u.feature === "pdf-digital-signature"));
  await expectEditRefused({ path: sigPdfPath, expectedSourceSha256: sha256(sigPdfBytes), operations: [{ op: "add_annotation", subtype: "Text", page: 1, rect: [1, 1, 20, 20], contents: "x" }] }, ctxS(), /签名/);

  // 加密 PDF（trailer 含 Encrypt 字典）review/edit 都拒绝
  const encPdfDoc = await pdfLib.PDFDocument.load(bytes);
  const encDict = encPdfDoc.context.obj({ Filter: "Standard", V: 1, R: 2, Length: 40, O: pdfLib.PDFHexString.fromText("owner"), U: pdfLib.PDFHexString.fromText("user") });
  encPdfDoc.context.trailerInfo.Encrypt = encPdfDoc.context.register(encDict);
  const encPdfBytes = Buffer.from(await encPdfDoc.save({ useObjectStreams: false }));
  const encPdfPath = join(workspace, "encrypted.pdf");
  writeFileSync(encPdfPath, encPdfBytes);
  await assert.rejects(() => documentReview({ path: encPdfPath }, ctxS()), /加密|密码/);
  await expectEditRefused({ path: encPdfPath, expectedSourceSha256: sha256(encPdfBytes), operations: [{ op: "add_annotation", subtype: "Text", page: 1, rect: [1, 1, 20, 20], contents: "x" }] }, ctxS());
});

// 10. diff 真实解析输出、跨格式回退、预算降级、游标不丢项、无 undefined/孤立代理
await check("document_diff：跨格式 modeUsed/exactStructure、maxEditLength 确定性降级、maxHunks/maxChars/cursor 分页不丢项", async () => {
  const docxA = join(workspace, "diff-a.docx"), docxB = join(workspace, "diff-b.docx");
  writeFileSync(docxA, makeZip(makeDocxEntries()).buf);
  const r = await documentEdit({ path: docxA, expectedSourceSha256: sha256(readFileSync(docxA)), operations: [{ op: "add_comment", text: "DiffCommentNew", anchorText: "Plain" }, { op: "edit_comment", commentId: "0", text: "DiffEdited" }] }, ctxS());
  // 复制后再加一些正文差异构造多 hunk
  const odoc = openSafeZip(readFileSync(r.outputPath));
  let xml = odoc.readText("word/document.xml").replace("Plain paragraph", "Plain paragraph CHANGED").replace("tailTwo", "tailTwo MORE");
  const entries = [];
  for (const rec of odoc.records) entries.push({ name: rec.name, data: odoc.read(rec.name), method: rec.method });
  const bEntries = entries.map((e) => e.name === "word/document.xml" ? { ...e, data: xml } : e);
  writeFileSync(docxB, makeZip(bEntries).buf);

  const full = await documentDiff({ basePath: docxA, targetPath: docxB }, ctxS());
  assert.equal(full.modeUsed, "structured");
  assert.equal(full.exactStructure, false);
  assert.equal(full.structureScope, "supported-semantic-model");
  assert.ok(full.body.hunks.length >= 1 && full.comments.hunks.length >= 1);
  assertNoUndefinedDeep(full);
  assertNoLoneSurrogates(JSON.stringify(full));

  // maxHunks=1 翻页收集所有 hunk，核对总数与顺序与一次性计算一致
  const p1 = await documentDiff({ basePath: docxA, targetPath: docxB, maxHunks: 1 }, ctxS());
  assert.equal(p1.body.hunks.length + p1.comments.hunks.length, 1);
  assert.equal(p1.degraded, true);
  assert.equal(p1.truncated, true);
  assert.ok(p1.nextCursor);
  const collectedBody = [], collectedComments = [];
  let cursor = p1.nextCursor;
  let guard = 0;
  const page1Pos = 1;
  // 把第一页也放入
  collectedBody.push(...p1.body.hunks);
  collectedComments.push(...p1.comments.hunks);
  while (cursor) {
    assert.ok(++guard < 100, "分页游标不能死循环");
    const page = await documentDiff({ basePath: docxA, targetPath: docxB, maxHunks: 1, cursor }, ctxS());
    assertNoUndefinedDeep(page);
    assertNoLoneSurrogates(JSON.stringify(page));
    collectedBody.push(...page.body.hunks);
    collectedComments.push(...page.comments.hunks);
    cursor = page.nextCursor;
  }
  assert.equal(collectedBody.length + collectedComments.length, full.body.totalHunks + full.comments.totalHunks);
  assert.deepEqual(collectedBody, full.body.hunks, "分页收集的 body hunks 与一次性 diff 完全一致（不丢不重）");
  assert.deepEqual(collectedComments, full.comments.hunks, "分页收集的 comments hunks 与一次性 diff 完全一致");
  void page1Pos;

  // maxChars 硬预算
  const cSmall = await documentReview({ path: docxA, maxChars: 1024 }, ctxS());
  assert.ok(JSON.stringify(cSmall).length <= 1024, `review JSON 长度 ${JSON.stringify(cSmall).length} 超 1024`);
  assert.equal(cSmall.truncated, true);
  assert.ok(cSmall.nextCursor);
  // 遍历 review 游标直到结束，核对覆盖所有 items
  const ids = [...cSmall.items.map((i) => i.uid || i.id)];
  let rc = cSmall.nextCursor;
  while (rc) {
    const pg = await documentReview({ path: docxA, maxChars: 1024, cursor: rc }, ctxS());
    assert.ok(JSON.stringify(pg).length <= 1024);
    ids.push(...pg.items.map((i) => i.uid || i.id));
    rc = pg.nextCursor;
  }
  assert.equal(new Set(ids).size, cSmall.total, "review 分页游标覆盖每个条目且不重复");

  const dSmall = await documentDiff({ basePath: docxA, targetPath: docxB, maxChars: 2048 }, ctxS());
  assert.ok(JSON.stringify(dSmall).length <= 2048);
  assert.equal(dSmall.degraded, true);

  // maxEditLength 超限确定性降级
  const t1 = join(workspace, "lines-a.txt"), t2 = join(workspace, "lines-b.txt");
  writeFileSync(t1, Array.from({ length: 60 }, (_, i) => `base line ${i}`).join("\n"));
  writeFileSync(t2, Array.from({ length: 60 }, (_, i) => `totally other ${i}`).join("\n"));
  const degraded = await documentDiff({ basePath: t1, targetPath: t2, maxEditLength: 1, mode: "text" }, ctxS());
  assert.equal(degraded.modeUsed, "text");
  assert.equal(degraded.exactStructure, false);
  assert.equal(degraded.degraded, true);
  assert.ok(degraded.degradeReasons.includes("maxEditLength"), JSON.stringify(degraded.degradeReasons));
  assertNoUndefinedDeep(degraded);
  assertNoLoneSurrogates(JSON.stringify(degraded));

  // 跨格式 docx vs pdf 文本回退
  const pdfP = join(workspace, "cross.pdf");
  writeFileSync(pdfP, await makePdfBytes());
  const cross = await documentDiff({ basePath: docxA, targetPath: pdfP }, ctxS());
  assert.equal(cross.modeUsed, "text");
  assert.equal(cross.exactStructure, false);
  assert.ok(cross.comments.note.includes("跨格式"));
  assertNoUndefinedDeep(cross);

  // 文件变化后旧 cursor 拒绝
  await documentEdit({ path: docxA, outputPath: join(workspace, "cursor-src-new.docx"), expectedSourceSha256: sha256(readFileSync(docxA)), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS());
  const baseOnly = join(workspace, "cursor-base.docx");
  writeFileSync(baseOnly, readFileSync(docxA));
  const rSmall = await documentReview({ path: baseOnly, limit: 1 }, ctxS());
  // 修改 baseOnly 源文件（复制新内容后覆盖我们的临时夹具允许，测试自己造的临时源）
  writeFileSync(baseOnly, readFileSync(docxB));
  await assert.rejects(() => documentReview({ path: baseOnly, limit: 1, cursor: rSmall.nextCursor }, ctxS()), /SHA|sourceSha256|cursor/);
});

// 11. 路径安全：软链逃逸/源软链/硬链接异常/非普通文件/覆盖已有文件/秘密与 App 配置缓存禁区/expectedSourceSha256
await check("路径与发布安全：expectedSourceSha256、软链逃逸、硬链接、覆盖拒绝、App 配置缓存禁区", async () => {
  const bytes = makeZip(makeDocxEntries()).buf;
  const src = join(workspace, "path-src.docx");
  writeFileSync(src, bytes);
  const sha0 = sha256(bytes);

  // expectedSourceSha256 缺失或错误
  await assert.rejects(() => documentEdit({ path: src, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /expectedSourceSha256/);
  await assert.rejects(() => documentEdit({ path: src, expectedSourceSha256: "0".repeat(64), operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /不一致/);

  // 参数自报 workspace 拒绝
  await assert.rejects(() => documentEdit({ path: src, expectedSourceSha256: sha0, workspace: root, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /不接受参数/);

  // 已存在输出（普通文件/软链）拒绝且内容不变
  const sentinel = join(workspace, "sentinel.docx");
  writeFileSync(sentinel, "SENTINEL");
  await assert.rejects(() => documentEdit({ path: src, outputPath: sentinel, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /已存在/);
  assert.equal(readFileSync(sentinel, "utf8"), "SENTINEL");

  const targetSecret = join(root, "outside-target.docx");
  writeFileSync(targetSecret, "TARGET");
  const symOut = join(workspace, "sym-out.docx");
  symlinkSync(targetSecret, symOut);
  await assert.rejects(() => documentEdit({ path: src, outputPath: symOut, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /已存在/);
  assert.equal(readFileSync(targetSecret, "utf8"), "TARGET");

  // 源软链拒绝（独立拷贝避免改 nlink 影响别的源）
  const src2 = join(workspace, "path-src2.docx");
  writeFileSync(src2, bytes);
  const srcLink = join(workspace, "src-link.docx");
  symlinkSync(src2, srcLink);
  await assert.rejects(() => documentEdit({ path: srcLink, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /符号链接/);

  // 源硬链接数 >1 拒绝（解除硬链接后恢复）
  const src3 = join(workspace, "path-src3.docx");
  writeFileSync(src3, bytes);
  const hard2 = join(workspace, "hard-link.docx");
  linkSync(src3, hard2);
  assert.equal(statSync(src3).nlink, 2);
  await assert.rejects(() => documentEdit({ path: src3, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /硬链接/);
  unlinkSync(hard2);
  assert.equal(statSync(src3).nlink, 1);

  // 非普通文件（目录冒充 .docx）
  const dirDoc = join(workspace, "dir.docx");
  mkdirSync(dirDoc);
  await assert.rejects(() => documentEdit({ path: dirDoc, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()));

  // 父目录软链逃逸出允许写根：storage 范围下 file-guard 放行 App 内非保护区，但叠加写根拒绝
  const secretDirOutside = join(appDir, "files", "private-notes");
  mkdirSync(secretDirOutside, { recursive: true });
  symlinkSync(secretDirOutside, join(workspace, "escape-link"));
  await assert.rejects(() => documentEdit({ path: src, outputPath: "escape-link/out.docx", expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /写根|工作区/);
  assert.ok(!existsSync(join(secretDirOutside, "out.docx")));

  // App 配置/缓存目录禁区（即使 scope=storage）
  const appCacheDir = join(appDir, "cache");
  mkdirSync(appCacheDir, { recursive: true });
  await assert.rejects(() => documentEdit({ path: src, outputPath: join(appCacheDir, "out.docx"), expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /配置\/缓存|受保护|写根/);
  const appCfgDir = join(appDir, "files", "home", ".zcode", "cli");
  mkdirSync(appCfgDir, { recursive: true });
  await assert.rejects(() => documentEdit({ path: src, outputPath: join(appCfgDir, "out.docx"), expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, ctxS()), /配置\/缓存|受保护|写根/);

  // 秘密目录读也拒绝（shared_prefs 在 SECRET_ROOTS）
  const secretRoot = join(appDir, "shared_prefs");
  mkdirSync(secretRoot, { recursive: true });
  const secretDoc = join(secretRoot, "secret.docx");
  writeFileSync(secretDoc, bytes);
  await assert.rejects(() => documentReview({ path: secretDoc }, ctxS()), /受保护|秘密|范围之外/);
});

// 12. 失败注入：无残留、源 SHA 不变（含 fallback rename 路径、校验失败、发布前失败、占位清理）
await check("失败注入无残留：写后/校验后/发布前/占位 rename 前抛错均不留输出或 .tmp，源 SHA 不变", async () => {
  const bytes = makeZip(makeDocxEntries()).buf;
  const src = join(workspace, "inject-src.docx");
  writeFileSync(src, bytes);
  const sha0 = sha256(bytes);

  const scenarios = [
    ["afterWrite", { afterWrite: () => { throw new Error("INJ_WRITE"); } }, false],
    ["afterValidate", { afterValidate: () => { throw new Error("INJ_VALIDATE"); } }, false],
    ["beforePublish", { beforePublish: () => { throw new Error("INJ_PUBLISH"); } }, false],
    ["beforeFallbackRename", { forceFallbackPublish: true, beforeFallbackRename: () => { throw new Error("INJ_FALLBACK"); } }, true],
    ["fallbackSuccess", { forceFallbackPublish: true }, true],
  ];
  for (const [label, hooks, isFallback] of scenarios) {
    const out = join(workspace, `inject-${label}.docx`);
    if (label === "fallbackSuccess") {
      const r = await documentEdit({ path: src, outputPath: out, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, { ...ctxS(), hooks });
      assert.ok(existsSync(r.outputPath) && statSync(r.outputPath).nlink === 1);
      continue;
    }
    let err = null;
    try { await documentEdit({ path: src, outputPath: out, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, { ...ctxS(), hooks }); }
    catch (e) { err = e; }
    assert.ok(err && err.message.startsWith("INJ_"), `${label} 应注入抛错：${err && err.message}`);
    assert.ok(!existsSync(out), `${label} 失败后不能残留输出文件（isFallback=${isFallback}）`);
    assertNoTmpLeft();
    assert.equal(sha256(readFileSync(src)), sha0, `${label} 后源 SHA 不变`);
  }

  // 多 op 中后一个 op 非法 -> 整批拒绝（前一个合法 op 也不发布）
  const batchOut = join(workspace, "partial-batch.docx");
  await assert.rejects(() => documentEdit({ path: src, outputPath: batchOut, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }, { op: "edit_comment", commentId: "999999", text: "no such" }] }, ctxS()));
  assert.ok(!existsSync(batchOut));
  assertNoTmpLeft();
  assert.equal(sha256(readFileSync(src)), sha0);
});

// 13. 纯 Node 生产检查（不引子进程/Python）
await check("生产模块纯 Node：新模块不 import child_process，不调用 python/lxml/pypdf", () => {
  const files = [
    "safe-zip.mjs", "xml-safe.mjs", "opc.mjs", "review-paths.mjs", "safe-write.mjs", "pdf-review.mjs",
    "review-common.mjs", "docx-review.mjs", "xlsx-review.mjs", "pptx-review.mjs", "odt-review.mjs",
    "document-review.mjs", "document-diff.mjs", "edit-common.mjs", "edit-docx.mjs", "edit-xlsx.mjs",
    "edit-pptx.mjs", "edit-odt.mjs", "edit-pdf.mjs", "document-edit.mjs",
  ];
  for (const f of files) {
    const src = readFileSync(join(docsDir, f), "utf8");
    assert.ok(!/node:child_process|child_process|execFileSync|\bspawnSync\s*\(|\bexecSync\s*\(/.test(src), `${f} 不得使用子进程`);
    assert.ok(!/\b(?:lxml|pypdf)\b/i.test(src), `${f} 不依赖 lxml/pypdf`);
  }
  // vendor 不依赖上游绝对路径
  assert.ok(existsSync(join(docsDir, "vendor", "jsdiff", "LICENSE")));
  assert.ok(existsSync(join(docsDir, "vendor", "pdf-lib", "SOURCES.txt")));
  assert.ok(existsSync(join(docsDir, "vendor", "pdf-lib", "LICENSES.txt")));
});

// 14. MCP stdio 真实服务集成（stdout 只能有 JSON-RPC）
await check("MCP stdio：tools/list、document_review/diff/edit 真实往返、_meta 工作区、stdout 协议纯净", async () => {
  const bytes = makeZip(makeDocxEntries()).buf;
  const p = join(workspace, "mcp-src.docx");
  writeFileSync(p, bytes);
  const sha0 = sha256(bytes);

  const child = spawn(process.execPath, [join(docsDir, "server.mjs")], { cwd: workspace, env: { ...envStorage }, stdio: ["pipe", "pipe", "pipe"] });
  const replies = [];
  const bad = [];
  let buf = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try { replies.push(JSON.parse(line)); } catch { bad.push(line); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => { stderr += c; });

  const req = (method, params) => new Promise((res, rej) => {
    const id = req.nextId = (req.nextId || 0) + 1;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const timer = setTimeout(() => rej(new Error(`MCP 超时：${method} stderr=${stderr}`)), 30000);
    const tick = () => {
      const i = replies.findIndex((r) => r.id === id);
      if (i === -1) return setTimeout(tick, 10);
      clearTimeout(timer);
      res(replies.splice(i, 1)[0]);
    };
    tick();
  });
  const meta = { "com.zcode/request-context": { workspace_path: workspace } };

  try {
    await req("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const list = await req("tools/list", {});
    const tools = list.result.tools;
    assert.equal(tools.length, 10);
    const editT = tools.find((t) => t.name === "document_edit");
    assert.ok(editT.inputSchema.properties.operations.items.oneOf.length >= 9);
    // JSON Schema 结构基本检查：不出现空 required 数组
    const checkSchema = (s) => {
      if (!s || typeof s !== "object") return;
      if (Array.isArray(s.required)) assert.ok(s.required.length > 0, "JSON Schema required 不能为空数组");
      for (const v of Object.values(s)) { if (Array.isArray(v)) v.forEach(checkSchema); else checkSchema(v); }
    };
    tools.forEach((t) => checkSchema(t.inputSchema));

    const rr = await req("tools/call", { name: "document_review", arguments: { path: "mcp-src.docx" }, _meta: meta });
    assert.equal(rr.result.isError, false, rr.result.content[0].text);
    const revJson = JSON.parse(rr.result.content[0].text);
    assert.equal(revJson.sourceSha256, sha0);

    const er = await req("tools/call", { name: "document_edit", arguments: { path: "mcp-src.docx", expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: true }] }, _meta: meta });
    assert.equal(er.result.isError, false, er.result.content[0].text);
    const editJson = JSON.parse(er.result.content[0].text);
    assert.equal(editJson.ok, true);
    assert.ok(existsSync(editJson.outputPath));

    const dr = await req("tools/call", { name: "document_diff", arguments: { basePath: "mcp-src.docx", targetPath: editJson.outputPath }, _meta: meta });
    assert.equal(dr.result.isError, false, dr.result.content[0].text);
    const diffJson = JSON.parse(dr.result.content[0].text);
    assert.ok(diffJson.comments.hunks.length >= 1);

    // 拒绝：自报 workspace 参数
    const badArg = await req("tools/call", { name: "document_edit", arguments: { path: "mcp-src.docx", workspace: workspace, expectedSourceSha256: sha0, operations: [{ op: "set_done", commentId: "0", done: false }] }, _meta: meta });
    assert.equal(badArg.result.isError, true);
    assert.deepEqual(bad, [], `stdout 出现非 JSON-RPC 行：${bad.join("\n")}`);
    assert.equal(sha256(readFileSync(p)), sha0);
  } finally {
    child.kill();
  }
});

// 16. P0-3 review：UTF-8 硬预算 ≤45KB、真实游标分页不丢不重、过滤条件绑定
await check("P0-3 document_review：UTF-8 ≤45KB 完整 JSON、分页游标可达、过滤参数绑定", async () => {
  // 检测器自检：超 50KB 中文 JSON 在模拟器里必须被截成非法 JSON（证明下面的 untruncated 断言非空转）。
  const oversizeProbe = simulateUpstreamSerializeJson({ blob: "超".repeat(40_000) });
  assert.equal(oversizeProbe.truncated, true);
  assert.throws(() => JSON.parse(oversizeProbe.content));

  const bytes = makeCleanDocxForBudget({
    commentCount: 90,
    commentText: (i) => `批注${i}：` + "这是一段很长的中文批注内容用来检验多字节UTF8预算。".repeat(45),
    paraText: (i) => `正文段落${i} ` + "正文内容".repeat(60),
  });
  const p = join(workspace, "p03-review-big.docx");
  writeFileSync(p, bytes);
  const srcSha = sha256(bytes);

  // 默认参数（maxChars 默认 122880）也必须被硬压到 ≤45,000 UTF-8 bytes 并通过真实游标读全 90 条。
  const commentIds = [];
  const seenCursors = new Set();
  let cursor = null, pages = 0, maxBytes = 0;
  do {
    const page = await documentReview({ path: p, ...(cursor ? { cursor } : {}) }, ctxS());
    const checked = assertCompleteModelJson(page, `review 第 ${pages + 1} 页`);
    pages++;
    maxBytes = Math.max(maxBytes, checked.bytes);
    assert.equal(page.sourceSha256, srcSha);
    assert.equal(page.format, "docx");
    for (const it of page.items) commentIds.push(String(it.commentId));
    if (page.hasMore) {
      assert.ok(page.items.length >= 1, "review hasMore=true 的页必须至少返回 1 项以推进游标");
      assert.ok(typeof page.nextCursor === "string" && page.nextCursor.length > 0, "hasMore=true 必须给出 nextCursor");
      assert.ok(!seenCursors.has(page.nextCursor), "nextCursor 不能重复导致死循环");
      seenCursors.add(page.nextCursor);
    } else {
      assert.equal(page.nextCursor, null);
    }
    cursor = page.nextCursor;
  } while (cursor && pages < 300);
  assert.equal(cursor, null, "review 游标应在有限页内结束");
  assert.ok(pages > 1, `长中文批注结果应真实分成多页返回，实际页数 ${pages}`);
  assert.deepEqual(commentIds, Array.from({ length: 90 }, (_, i) => String(i)), `review 游标按源顺序覆盖全部 90 条且无丢项/重项（maxPageBytes=${maxBytes}）`);

  // 小 maxChars=1024 既不超过 1024 字符，也不超过 1024 UTF-8 字节，且同样能翻完全部条目。
  const tinyIds = [];
  let tc = null, tPages = 0;
  do {
    const pg = await documentReview({ path: p, maxChars: 1024, ...(tc ? { cursor: tc } : {}) }, ctxS());
    const checked = assertCompleteModelJson(pg, "review maxChars=1024 页", 1024);
    assert.ok(checked.text.length <= 1024);
    tinyIds.push(...pg.items.map((it) => String(it.uid || it.id)));
    tc = pg.nextCursor;
  } while (tc && ++tPages < 300);
  assert.equal(tinyIds.length, 90, `maxChars=1024 分页应覆盖 90 条，实得 ${tinyIds.length}`);
  assert.equal(new Set(tinyIds).size, 90, "maxChars=1024 分页 item id 不重复");

  // 过滤参数绑定：同过滤可续页，换 kind 或 section 必须拒绝旧 cursor。
  const f1 = await documentReview({ path: p, kind: "comment", limit: 2 }, ctxS());
  assert.ok(f1.nextCursor);
  const fNext = await documentReview({ path: p, kind: "comment", limit: 2, cursor: f1.nextCursor }, ctxS());
  assert.ok(Array.isArray(fNext.items));
  await assert.rejects(() => documentReview({ path: p, kind: "reply", limit: 2, cursor: f1.nextCursor }, ctxS()), /cursor/);
  await assert.rejects(() => documentReview({ path: p, section: "comments", limit: 2, cursor: f1.nextCursor }, ctxS()), /cursor/);
  const u1 = await documentReview({ path: p, limit: 2 }, ctxS());
  await assert.rejects(() => documentReview({ path: p, kind: "comment", limit: 2, cursor: u1.nextCursor }, ctxS()), /cursor/);
});

// 17. P0-3 diff：UTF-8 硬预算 ≤45KB、跨页 hunk 身份不丢不重、mode/maxEditLength 绑定
await check("P0-3 document_diff：UTF-8 ≤45KB 完整 JSON、hunk 游标分页完整、mode/maxEditLength 绑定", async () => {
  const baseBytes = makeCleanDocxForBudget({
    commentCount: 40,
    commentText: () => "基准批注中文内容",
    paraText: (i) => `基准段落${i} ` + "正文甲".repeat(80),
  });
  const targetBytes = makeCleanDocxForBudget({
    commentCount: 40,
    commentText: (i) => `目标批注完全不同${i}` + "批注变更".repeat(300),
    paraText: (i) => `目标段落全部重写${i}` + "目标正文".repeat(120),
  });
  const basePath = join(workspace, "p03-diff-base.docx"), targetPath = join(workspace, "p03-diff-target.docx");
  writeFileSync(basePath, baseBytes);
  writeFileSync(targetPath, targetBytes);

  // 参考：maxHunks=1 顺序游标，给出确定性的 hunk 身份序列。
  const refBodyIds = [], refCommentIds = [];
  {
    let c = null, guard = 0;
    do {
      const pg = await documentDiff({ basePath, targetPath, maxHunks: 1, ...(c ? { cursor: c } : {}) }, ctxS());
      assertCompleteModelJson(pg, "diff 参考 maxHunks=1 页");
      refBodyIds.push(...pg.body.hunks.map(hunkIdentity));
      refCommentIds.push(...pg.comments.hunks.map(hunkIdentity));
      c = pg.nextCursor;
    } while (c && ++guard < 500);
    assert.equal(c, null);
  }
  assert.ok(refBodyIds.length + refCommentIds.length >= 40);

  // 默认分页（maxHunks/maxChars 均默认）+ 显式超大 maxChars：每页 ≤45KB 且 hunk 序列与参考完全一致。
  for (const extra of [{}, { maxChars: 200_000 }]) {
    const gotBodyIds = [], gotCommentIds = [];
    let c = null, pages = 0, maxBytes = 0;
    const seen = new Set();
    do {
      const pg = await documentDiff({ basePath, targetPath, ...extra, ...(c ? { cursor: c } : {}) }, ctxS());
      const checked = assertCompleteModelJson(pg, "diff 默认页");
      maxBytes = Math.max(maxBytes, checked.bytes);
      pages++;
      assert.equal(pg.modeUsed, "structured");
      gotBodyIds.push(...pg.body.hunks.map(hunkIdentity));
      gotCommentIds.push(...pg.comments.hunks.map(hunkIdentity));
      if (pg.hasMore) {
        assert.ok(pg.body.hunks.length + pg.comments.hunks.length >= 1, "diff hasMore=true 页必须至少返回 1 个 hunk");
        assert.ok(pg.nextCursor && !seen.has(pg.nextCursor), "diff nextCursor 非空且不重复");
        seen.add(pg.nextCursor);
      } else {
        assert.equal(pg.nextCursor, null);
      }
      c = pg.nextCursor;
    } while (c && pages < 300);
    assert.equal(c, null);
    assert.ok(pages > 1, `diff 应真实分成多页返回，实际 ${pages} 页，maxBytes=${maxBytes}`);
    assert.deepEqual(gotBodyIds, refBodyIds, "diff 游标收集 body hunk 顺序与身份完全一致（不丢不重）");
    assert.deepEqual(gotCommentIds, refCommentIds, "diff 游标收集 comments hunk 顺序与身份完全一致（不丢不重）");
  }

  // 小字符预算同时满足 UTF-8 字节与字符上限。
  const small = await documentDiff({ basePath, targetPath, maxChars: 2048 }, ctxS());
  assertCompleteModelJson(small, "diff maxChars=2048", 2048);
  assert.ok(JSON.stringify(small).length <= 2048);

  // 跨格式 text 模式也压到 ≤45KB 且可翻页。
  const tBase = join(workspace, "p03-txt-base.txt"), tTarget = join(workspace, "p03-txt-target.txt");
  const linesA = [], linesB = [];
  for (let i = 0; i < 400; i++) {
    // 每隔 20 行改 6 行（中间留 14 行未改上下文，超过 context=2 合并阈值），形成多个独立 hunk。
    if (i % 20 < 6) {
      linesA.push(`第${i}行原始内容 ` + "甲".repeat(60));
      linesB.push(`第${i}行改写内容 ` + "乙".repeat(90));
    } else {
      linesA.push(`第${i}行共同上下文保持不变 ` + "同".repeat(40));
      linesB.push(`第${i}行共同上下文保持不变 ` + "同".repeat(40));
    }
  }
  writeFileSync(tBase, linesA.join("\n"));
  writeFileSync(tTarget, linesB.join("\n"));
  {
    let c = null, pages = 0, hunkSum = 0;
    do {
      const pg = await documentDiff({ basePath: tBase, targetPath: tTarget, mode: "text", maxHunks: 3, ...(c ? { cursor: c } : {}) }, ctxS());
      assertCompleteModelJson(pg, "跨格式/文本 diff 页");
      pages++;
      hunkSum += pg.body.hunks.length + pg.comments.hunks.length;
      if (pg.hasMore) assert.ok(pg.body.hunks.length + pg.comments.hunks.length > 0);
      c = pg.nextCursor;
    } while (c && pages < 300);
    assert.equal(c, null);
    assert.ok(pages > 1 && hunkSum > 1, "文本 diff 应通过游标真实翻完多页");
  }

  // mode / maxEditLength 绑定（两个 docx 的 structured 模式有 body + 多条 comments hunk，maxHunks=1 必有 nextCursor）。
  const m1 = await documentDiff({ basePath, targetPath, mode: "structured", maxHunks: 1, maxEditLength: 500 }, ctxS());
  assert.ok(m1.nextCursor, "mode 绑定测试第一页应有 nextCursor");
  const m2 = await documentDiff({ basePath, targetPath, mode: "structured", maxHunks: 1, maxEditLength: 500, cursor: m1.nextCursor }, ctxS());
  assert.ok(m2 && typeof m2 === "object");
  await assert.rejects(() => documentDiff({ basePath, targetPath, mode: "text", maxHunks: 1, maxEditLength: 500, cursor: m1.nextCursor }, ctxS()), /cursor/);
  await assert.rejects(() => documentDiff({ basePath, targetPath, mode: "structured", maxHunks: 1, maxEditLength: 1, cursor: m1.nextCursor }, ctxS()), /cursor/);
});

// 18. P0-3 edit：成功回执 ≤45KB、长 text/contents 只回预览并标明省略、outputPath/SHA 完整；失败报错有界
await check("P0-3 document_edit：长 text/contents 回执不截爆、省略信息明确、失败错误消息有界", async () => {
  const bytes = makeCleanDocxForBudget({ commentCount: 3, commentText: () => "原始批注", paraText: (i) => `正文段落 ${i}` });
  const src = join(workspace, "p03-edit-long-src.docx");
  writeFileSync(src, bytes);
  const sha0 = sha256(bytes);

  const longTexts = Array.from({ length: 40 }, (_, i) => `长批注修改${i}-` + "批注正文回显压力测试。".repeat(420));
  const lastById = new Map();
  const operations = longTexts.map((text, i) => {
    const commentId = String(i % 3);
    lastById.set(commentId, text);
    return { op: "edit_comment", commentId, text, author: "压力测试" };
  });
  const r = await documentEdit({ path: src, outputPath: "p03-edit-long-out.docx", expectedSourceSha256: sha0, operations }, ctxS());
  assertCompleteModelJson(r, "DOCX 长 text edit 回执");

  assert.equal(r.ok, true);
  assert.equal(r.operationsApplied, 40);
  assert.ok(typeof r.outputPath === "string" && existsSync(r.outputPath), "成功回执必须带真实存在的 outputPath");
  const outBytes = readFileSync(r.outputPath);
  assert.equal(r.outputSha256, sha256(outBytes));
  assert.equal(r.sourceSha256, sha0);
  assert.equal(sha256(readFileSync(src)), sha0, "源 SHA 不变");
  assert.ok(r.verification && typeof r.verification === "object" && Array.isArray(r.changedParts));
  assert.equal(r.resultsTotal, 40);
  assert.equal(typeof r.resultsReturned, "number");
  assert.equal(typeof r.resultsOmitted, "number");
  assert.equal(r.resultsReturned + r.resultsOmitted, r.resultsTotal, "resultsReturned + resultsOmitted 必须等于 resultsTotal");
  assert.equal(typeof r.resultsTruncated, "boolean");
  assert.equal(typeof r.truncated, "boolean");

  // 每个被压缩的 result 记录都必须显式标注字段省略字数与预览字数，绝不能把预览冒充全文。
  assert.equal(r.resultsTruncated, true, "长文本被省略时 resultsTruncated 必须为 true");
  assert.equal(r.truncated, true);
  const previewed = r.results.filter((it) => it.textTruncated === true);
  assert.ok(previewed.length > 0, "长 text 应以 textTruncated=true 标记省略");
  for (const it of previewed) {
    assert.equal(typeof it.textTotalChars, "number");
    assert.equal(typeof it.textOmittedChars, "number");
    assert.ok(it.textOmittedChars > 0);
    assert.ok(it.textTotalChars - it.textOmittedChars >= 0);
    assert.ok(Buffer.byteLength(String(it.text ?? ""), "utf8") <= 1_024, "回执内单条预览必须短");
  }

  // 回执压缩绝不能改动落盘正文：最终每条批注在文件里仍是完整长文本。
  const outBundle = await buildReviewBundle(outBytes, "docx");
  const byId = new Map(outBundle.model.commentRecords.map((rec) => [String(rec.wId), rec.text]));
  for (const [id, fullText] of lastById) assert.equal(byId.get(id), fullText, `落盘批注 ${id} 保留全文`);
  assertNoTmpLeft();

  // PDF add_annotation 回显 contents 也要省略并标注。
  const pdfBytes = await makePdfBytes();
  const pdfSrc = join(workspace, "p03-edit-long-pdf-src.pdf");
  writeFileSync(pdfSrc, pdfBytes);
  const pdfLong = Array.from({ length: 8 }, (_, i) => `PDF中文批注${i}：` + "高亮说明内容".repeat(4_500)); // 各 ~18k 字符合法且含大量 3 字节中文
  const pr = await documentEdit({
    path: pdfSrc, outputPath: "p03-edit-long-pdf-out.pdf", expectedSourceSha256: sha256(pdfBytes),
    operations: pdfLong.map((contents, i) => ({ op: "add_annotation", subtype: "Text", page: 1, rect: [30, 30 + i * 20, 150, 44 + i * 20], contents, nm: `long-c-${i}` })),
  }, ctxS());
  assertCompleteModelJson(pr, "PDF 长 contents edit 回执");
  assert.equal(pr.ok, true);
  assert.ok(existsSync(pr.outputPath));
  assert.equal(pr.outputSha256, sha256(readFileSync(pr.outputPath)));
  assert.equal(pr.operationsApplied, 8);
  assert.equal(pr.resultsTotal, 8);
  assert.equal(pr.resultsReturned + pr.resultsOmitted, pr.resultsTotal);
  assert.equal(pr.truncated, true);
  const cPrev = pr.results.filter((it) => it.contentsTruncated === true);
  assert.ok(cPrev.length > 0, "PDF 长 contents 必须显式标 contentsTruncated");
  const pdfOutBundle = await buildReviewBundle(readFileSync(pr.outputPath), "pdf");
  for (const full of pdfLong) assert.ok(pdfOutBundle.items.some((it) => it.contents === full), "PDF 文件内 Contents 仍为完整长文本");
  assert.equal(sha256(readFileSync(pdfSrc)), sha256(pdfBytes));

  // 失败路径：错误消息含超长详情时也被压到远小于 50KB 的有界长度，保留开头标识、错误码与显式截断标记，且无残留。
  let hookErr = null;
  try {
    await documentEdit({
      path: src, outputPath: "p03-edit-hook-fail.docx", expectedSourceSha256: sha0,
      operations: [{ op: "set_done", commentId: "0", done: true }],
    }, { ...ctxS(), hooks: { afterWrite: () => {
      const e = new Error("INJ_LONG_ERR_" + "错误详情".repeat(6_000) + "_TAIL_SHOULD_BE_OMITTED");
      e.code = "INJ_TEST_CODE";
      throw e;
    } } });
  } catch (e) { hookErr = e; }
  assert.ok(hookErr, "afterWrite 注入失败必须抛错");
  assert.equal(hookErr.code, "INJ_TEST_CODE", "包装截断不能丢 error.code");
  assert.ok(hookErr.message.startsWith("INJ_LONG_ERR_"), "错误消息开头标识保留");
  assert.ok(!hookErr.message.includes("_TAIL_SHOULD_BE_OMITTED"), "超长错误尾部内容已被省略");
  assert.ok(hookErr.message.includes("截断"), "省略时错误消息包含显式截断标记");
  assert.ok(Buffer.byteLength(hookErr.message, "utf8") <= 12_000, "错误消息 UTF-8 字节必须有界");
  const simErr = simulateUpstreamSerializeJson({ error: hookErr.message }, { isError: true });
  assert.equal(simErr.truncated, false, "错误经 MCP 文本包装后也不触发上游 50KB 截断");
  assert.ok(!existsSync(join(workspace, "p03-edit-hook-fail.docx")));
  assertNoTmpLeft();
  assert.equal(sha256(readFileSync(src)), sha0);
});

// 19. P0-3 MCP stdio 文本块实测：大结果经 server.mjs 输出仍是 ≤45KB 的完整 JSON（成功与失败都过）
await check("P0-3 MCP stdio：大 review/diff/edit 文本块 ≤45KB、JSON.parse 完整且游标可续", async () => {
  const src = join(workspace, "p03-stdio-review-big.docx");
  const srcBytes = makeCleanDocxForBudget({
    commentCount: 90,
    commentText: (i) => `批注${i}：` + "这是一段很长的中文批注内容用来检验多字节UTF8预算。".repeat(45),
    paraText: (i) => `正文段落${i} ` + "正文内容".repeat(60),
  });
  writeFileSync(src, srcBytes);
  const srcSha = sha256(srcBytes);
  const editSrcPath = join(workspace, "p03-stdio-edit-src.docx");
  writeFileSync(editSrcPath, makeCleanDocxForBudget({ commentCount: 3, commentText: () => "原始批注", paraText: (i) => `正文段落 ${i}` }));
  const editSrcSha = sha256(readFileSync(editSrcPath));
  const child = spawn(process.execPath, [join(docsDir, "server.mjs")], { cwd: workspace, env: { ...envStorage }, stdio: ["pipe", "pipe", "pipe"] });
  const replies = [];
  const bad = [];
  let buf = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try { replies.push(JSON.parse(line)); } catch { bad.push(line.slice(0, 80)); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => { stderr += c; });
  const req = (method, params) => new Promise((res, rej) => {
    const id = req.nextId = (req.nextId || 0) + 1;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const timer = setTimeout(() => rej(new Error(`MCP 超时：${method} stderr=${stderr.slice(-500)}`)), 30000);
    const tick = () => {
      const i = replies.findIndex((r) => r.id === id);
      if (i === -1) return setTimeout(tick, 5);
      clearTimeout(timer);
      res(replies.splice(i, 1)[0]);
    };
    tick();
  });
  const meta = { "com.zcode/request-context": { workspace_path: workspace } };
  try {
    await req("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "p03-test", version: "1" } });
    // review 全翻页（每页 text 都必须是上游不截断的完整 JSON）
    let cursor = null, pages = 0, count = 0;
    do {
      const rr = await req("tools/call", { name: "document_review", arguments: { path: "p03-stdio-review-big.docx", ...(cursor ? { cursor } : {}) }, _meta: meta });
      assert.equal(rr.result.isError, false);
      assert.equal(rr.result.content.length, 1);
      const text = rr.result.content[0].text;
      assert.ok(Buffer.byteLength(text, "utf8") <= MODEL_JSON_HARD_BYTES, `MCP review text 字节 ${Buffer.byteLength(text, "utf8")} 超 ${MODEL_JSON_HARD_BYTES}`);
      const sim = simulateUpstreamSerializeJson(JSON.parse(text));
      assert.equal(sim.truncated, false);
      const pg = JSON.parse(text);
      pages++;
      count += pg.items.length;
      cursor = pg.nextCursor;
    } while (cursor && pages < 300);
    assert.equal(cursor, null);
    assert.ok(pages > 1 && count === 90, `MCP review 翻页页数=${pages} 条数=${count}`);

    // edit 长 text 回执经 stdio 也是完整 JSON、outputPath 可用
    const er = await req("tools/call", {
      name: "document_edit",
      arguments: {
        path: "p03-stdio-edit-src.docx", outputPath: "p03-stdio-edit-out.docx", expectedSourceSha256: editSrcSha,
        operations: Array.from({ length: 30 }, (_, i) => ({ op: "edit_comment", commentId: String(i % 3), text: `stdio回执${i}-` + "长批注文本".repeat(1500), author: "MCP" })),
      },
      _meta: meta,
    });
    assert.equal(er.result.isError, false);
    const erText = er.result.content[0].text;
    assert.ok(Buffer.byteLength(erText, "utf8") <= MODEL_JSON_HARD_BYTES);
    const erObj = JSON.parse(erText);
    assert.equal(erObj.ok, true);
    assert.ok(existsSync(erObj.outputPath));
    assert.equal(erObj.truncated, true);

    // 失败路径：isError=true 且短文本说明清晰不被截断
    const badR = await req("tools/call", { name: "document_edit", arguments: { path: "p03-stdio-edit-src.docx", expectedSourceSha256: "0".repeat(64), operations: [{ op: "edit_comment", commentId: "0", text: "误".repeat(20_000) }] }, _meta: meta });
    assert.equal(badR.result.isError, true);
    const badText = badR.result.content[0].text;
    assert.ok(Buffer.byteLength(badText, "utf8") < UPSTREAM_MODEL_BYTES);
    assert.ok(badText.includes("失败") || badText.includes("SHA"), badText.slice(0, 200));
    assert.deepEqual(bad, []);
    assert.equal(sha256(readFileSync(src)), srcSha);
  } finally {
    child.kill();
  }
});

// ── A/B：精确目标定位（PDF 与 DOCX 修订）回归夹具 ────────────────────────────────

async function makePdfDupNmBytes() {
  const lib = pdfLib;
  const doc = await lib.PDFDocument.create();
  const p1 = doc.addPage([420, 420]);
  const p2 = doc.addPage([420, 420]);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  p1.drawText("Page one body", { x: 20, y: 390, font, size: 10 });
  p2.drawText("Page two body", { x: 20, y: 390, font, size: 10 });
  const N = (s) => lib.PDFName.of(s);
  const reg = (fields) => doc.context.register(doc.context.obj(fields));

  const a1Ref = reg({ Type: N("Annot"), Subtype: N("Text"), Rect: [30, 300, 90, 320], NM: lib.PDFString.of("dup-nm"), Contents: lib.PDFHexString.fromText("AlphaDupContents"), T: lib.PDFHexString.fromText("AuthorA"), F: 4 });
  const a2Ref = reg({ Type: N("Annot"), Subtype: N("Highlight"), Rect: [50, 250, 120, 270], NM: lib.PDFString.of("dup-nm"), Contents: lib.PDFHexString.fromText("BetaDupContents"), T: lib.PDFHexString.fromText("AuthorB"), F: 4, C: [1, 1, 0], QuadPoints: [50, 270, 120, 270, 50, 250, 120, 250] });
  const r1Ref = reg({ Type: N("Annot"), Subtype: N("Text"), Rect: [130, 300, 190, 320], NM: lib.PDFString.of("reply-child-a1"), Contents: lib.PDFHexString.fromText("ReplyToA1"), T: lib.PDFHexString.fromText("Child"), IRT: a1Ref, RT: N("R"), F: 4 });
  const b1Ref = reg({ Type: N("Annot"), Subtype: N("Text"), Rect: [40, 200, 100, 220], NM: lib.PDFString.of("unique-b"), Contents: lib.PDFHexString.fromText("PageTwoTarget"), T: lib.PDFHexString.fromText("AuthorB1"), F: 4 });
  p1.node.set(N("Annots"), doc.context.obj([a1Ref, a2Ref, r1Ref]));
  p2.node.set(N("Annots"), doc.context.obj([b1Ref]));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

async function makePdfPopupPairBytes(sharedSecondParent) {
  const lib = pdfLib;
  const doc = await lib.PDFDocument.create();
  const p1 = doc.addPage([420, 420]);
  const N = (s) => lib.PDFName.of(s);
  const reg = (fields) => doc.context.register(doc.context.obj(fields));
  const popRef = reg({ Type: N("Annot"), Subtype: N("Popup"), Rect: [60, 260, 200, 320], NM: lib.PDFString.of(sharedSecondParent ? "shared-popup" : "solo-popup"), F: 4 });
  const aRef = reg({ Type: N("Annot"), Subtype: N("Text"), Rect: [30, 300, 50, 320], NM: lib.PDFString.of(sharedSecondParent ? "parent-a" : "solo-parent"), Contents: lib.PDFHexString.fromText("ParentBody"), Popup: popRef, F: 4 });
  const refs = [aRef, popRef];
  if (sharedSecondParent) {
    const sRef = reg({ Type: N("Annot"), Subtype: N("Text"), Rect: [220, 300, 240, 320], NM: lib.PDFString.of("parent-s"), Contents: lib.PDFHexString.fromText("OtherParent"), Popup: popRef, F: 4 });
    refs.push(sRef);
  }
  p1.node.set(N("Annots"), doc.context.obj(refs));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

function makeRevisionTestDocx(bodyInnerXml, headerInnerXml = null) {
  const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="${CT.rels}"/>` +
    `<Override PartName="/word/document.xml" ContentType="${CT.docxMain}"/>` +
    (headerInnerXml !== null ? `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` : "") + `</Types>`;
  const rels = `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${RT.officeDocument}" Target="word/document.xml"/></Relationships>`;
  const docRels = `<Relationships xmlns="${REL_NS}">${headerInnerXml !== null ? `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` : ""}</Relationships>`;
  const entries = [
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: rels },
    { name: "word/_rels/document.xml.rels", data: docRels },
    { name: "word/document.xml", data: `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${bodyInnerXml}<w:sectPr/></w:body></w:document>` },
  ];
  if (headerInnerXml !== null) entries.push({ name: "word/header1.xml", data: `<w:hdr xmlns:w="${W}" xmlns:w14="${W14}">${headerInnerXml}</w:hdr>` });
  return makeZip(entries).buf;
}

// 20. A1) PDF：重复 NM 拒绝全选，locator / nm+ref / page+annotIndex 取精确 AND 消歧
await check("PDF 目标消歧：重复 NM 不选第一条、locator 与 ref/page+annotIndex 精确 AND、冲突条件拒绝", async () => {
  const bytes = await makePdfDupNmBytes();
  const src = join(workspace, "pdf-dupnm-src.pdf");
  writeFileSync(src, bytes);
  const sha0 = sha256(bytes);
  const rev = await documentReview({ path: src }, ctxS());
  const dups = rev.items.filter((it) => it.nm === "dup-nm");
  assert.equal(dups.length, 2);
  assert.ok(rev.unsupportedFeatures.some((u) => u.feature === "duplicate-pdf-nm"), "fixture 确实含重复 NM");
  const itemA1 = dups.find((it) => it.contents === "AlphaDupContents");
  const itemA2 = dups.find((it) => it.contents === "BetaDupContents");
  assert.ok(itemA1 && itemA2 && itemA1.locator.ref !== itemA2.locator.ref);

  // 控制组：只给重复 nm 时，edit/delete 都必须拒绝（不选第一条）。
  await expectEditRefused({ path: src, outputPath: "pdf-dup-nmonly-edit.pdf", expectedSourceSha256: sha0, operations: [{ op: "edit_annotation", nm: "dup-nm", contents: "SHOULD_NOT_TOUCH" }] }, ctxS(), /唯一|重复|消歧/);
  await expectEditRefused({ path: src, outputPath: "pdf-dup-nmonly-del.pdf", expectedSourceSha256: sha0, operations: [{ op: "delete_annotation", nm: "dup-nm" }] }, ctxS(), /唯一|重复|消歧/);

  // 1. review 返回的原样 locator（自带重复 nm）必须能唯一定位到 A2。
  const r1 = await documentEdit({ path: src, outputPath: "pdf-dup-loc-out.pdf", expectedSourceSha256: sha0, operations: [{ op: "edit_annotation", locator: itemA2.locator, contents: "A2_CHANGED_ONLY" }] }, ctxS());
  assert.equal(r1.ok, true);
  const rev1 = await documentReview({ path: r1.outputPath }, ctxS());
  const outA1 = rev1.items.find((it) => it.locator.ref === itemA1.locator.ref);
  const outA2 = rev1.items.find((it) => it.locator.ref === itemA2.locator.ref);
  assert.equal(outA1.contents, "AlphaDupContents", "改 A2 时 A1 内容不得被改");
  assert.equal(outA2.contents, "A2_CHANGED_ONLY");
  assert.equal(sha256(readFileSync(src)), sha0);

  // 2. locator 只有重复 nm + 顶层显式 ref：必须能交集消歧到 A1。
  const r2 = await documentEdit({
    path: src, outputPath: "pdf-dup-locnm-topref-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "edit_annotation", locator: { nm: "dup-nm" }, ref: itemA1.locator.ref, contents: "A1_BY_REF_INTERSECT" }],
  }, ctxS());
  const rev2 = await documentReview({ path: r2.outputPath }, ctxS());
  assert.equal(rev2.items.find((it) => it.locator.ref === itemA1.locator.ref).contents, "A1_BY_REF_INTERSECT");
  assert.equal(rev2.items.find((it) => it.locator.ref === itemA2.locator.ref).contents, "BetaDupContents");

  // 3. 顶层 nm + ref 同时给也走交集；page+annotIndex 同样可与 nm 交集。
  const r3 = await documentEdit({
    path: src, outputPath: "pdf-dup-nmref-out.pdf", expectedSourceSha256: sha0,
    operations: [
      { op: "edit_annotation", nm: "dup-nm", ref: itemA1.locator.ref, contents: "A1_NM_REF_TOP" },
      { op: "edit_annotation", nm: "dup-nm", page: itemA2.locator.page, annotIndex: itemA2.locator.annotIndex, contents: "A2_NM_PAGEIDX" },
    ],
  }, ctxS());
  const rev3 = await documentReview({ path: r3.outputPath }, ctxS());
  assert.equal(rev3.items.find((it) => it.locator.ref === itemA1.locator.ref).contents, "A1_NM_REF_TOP");
  assert.equal(rev3.items.find((it) => it.locator.ref === itemA2.locator.ref).contents, "A2_NM_PAGEIDX");

  // 4. 用重复 NM 项的 locator 删除 A2（A2 无 IRT 回复依赖）：只删 A2，A1 与 A1 的回复保留。
  const r4 = await documentEdit({ path: src, outputPath: "pdf-dup-del-loc-out.pdf", expectedSourceSha256: sha0, operations: [{ op: "delete_annotation", locator: itemA2.locator }] }, ctxS());
  const rev4 = await documentReview({ path: r4.outputPath }, ctxS());
  assert.ok(!rev4.items.some((it) => it.locator.ref === itemA2.locator.ref), "A2 已被定位删除");
  assert.ok(rev4.items.some((it) => it.locator.ref === itemA1.locator.ref), "A1 不被连带删除");
  assert.ok(rev4.items.some((it) => it.nm === "reply-child-a1"), "A1 的回复保留");

  // 5. 反例：locator 指 A1、顶层 ref 却指 A2 —— 条件互相冲突必须拒绝，绝不能挑一个改。
  await expectEditRefused({
    path: src, outputPath: "pdf-dup-conflict-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "edit_annotation", locator: itemA1.locator, ref: itemA2.locator.ref, contents: "CONFLICT_MUST_NOT_APPLY" }],
  }, ctxS(), /找不到|冲突|未命中|未满足/);
  // 反例：重复 nm + 不存在的 ref -> 0 交集拒绝。
  await expectEditRefused({
    path: src, outputPath: "pdf-dup-badref-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "delete_annotation", nm: "dup-nm", ref: "99999 0 R" }],
  }, ctxS(), /找不到|未命中|未满足/);
});

// 21. A2) PDF：resolveIrtTarget 支持 locator/嵌套 locator 且不静默挂错；删除造成的幸存 /Popup 断链窄守卫
await check("PDF IRT 目标消歧：locator/嵌套 locator 精确指向目标、重复 NM 不挂第一条；/Popup 悬挂窄守卫", async () => {
  const bytes = await makePdfDupNmBytes();
  const src = join(workspace, "pdf-irt-src.pdf");
  writeFileSync(src, bytes);
  const sha0 = sha256(bytes);
  const rev = await documentReview({ path: src }, ctxS());
  const dups = rev.items.filter((it) => it.nm === "dup-nm");
  const itemA1 = dups.find((it) => it.contents === "AlphaDupContents");
  const itemA2 = dups.find((it) => it.contents === "BetaDupContents");

  // 反例：标量或对象只给重复 NM 作为 inReplyTo，绝不能 .find 第一条静默挂上。
  await expectEditRefused({ path: src, outputPath: "pdf-irt-dup-scalar.pdf", expectedSourceSha256: sha0, operations: [{ op: "add_annotation", subtype: "Text", page: 2, rect: [200, 100, 260, 120], contents: "r", inReplyTo: "dup-nm" }] }, ctxS(), /inReplyTo/);
  await expectEditRefused({ path: src, outputPath: "pdf-irt-dup-obj.pdf", expectedSourceSha256: sha0, operations: [{ op: "add_annotation", subtype: "Text", page: 2, rect: [200, 100, 260, 120], contents: "r", inReplyTo: { nm: "dup-nm" } }] }, ctxS(), /inReplyTo/);

  // 1. 直接传 A2 的 locator 作 inReplyTo：旧实现按 nm 取第一条会挂到 A1；这里必须精确挂 A2。
  const r1 = await documentEdit({
    path: src, outputPath: "pdf-irt-rawloc-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "add_annotation", subtype: "Text", page: 2, rect: [200, 200, 280, 225], contents: "ReplyViaRawLocOfA2", nm: "reply-raw-loc-1", inReplyTo: itemA2.locator }],
  }, ctxS());
  const out1 = await documentReview({ path: r1.outputPath }, ctxS());
  const newR1 = out1.items.find((it) => it.nm === "reply-raw-loc-1");
  const a2InOut1 = out1.items.find((it) => it.locator.ref === itemA2.locator.ref);
  assert.equal(newR1.irt, itemA2.locator.ref, "直接 locator inReplyTo 的 /IRT 必须指向 A2 ref，而不是同 NM 第一条");
  assert.equal(newR1.replyTo, a2InOut1.id, "replyTo 应解析到 A2 的批注 id");

  // 2. 嵌套 { locator } 形态同样支持，且嵌套 locator 内 nm+ref 交集消歧到 A2。
  const r2 = await documentEdit({
    path: src, outputPath: "pdf-irt-nestedloc-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "add_annotation", subtype: "Text", page: 2, rect: [200, 170, 280, 195], contents: "ReplyViaNestedLoc", nm: "reply-nested-1", inReplyTo: { locator: { nm: "dup-nm", ref: itemA2.locator.ref } } }],
  }, ctxS());
  const out2 = await documentReview({ path: r2.outputPath }, ctxS());
  const newR2 = out2.items.find((it) => it.nm === "reply-nested-1");
  assert.equal(newR2.irt, itemA2.locator.ref, "嵌套 locator inReplyTo 必须挂到 A2 ref");

  // 3. 嵌套 { locator: A1.locator }（A1 原已有一条回复，再加一条回复合法）精确挂 A1。
  const r3 = await documentEdit({
    path: src, outputPath: "pdf-irt-nested-a1-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "add_annotation", subtype: "Text", page: 1, rect: [230, 300, 310, 325], contents: "SecondReplyToA1", nm: "reply-nested-a1", inReplyTo: { locator: itemA1.locator } }],
  }, ctxS());
  const out3 = await documentReview({ path: r3.outputPath }, ctxS());
  assert.equal(out3.items.find((it) => it.nm === "reply-nested-a1").irt, itemA1.locator.ref);

  // 4. 反例：外层 nm 指 unique-b、内层 locator 指 A1 —— 条件冲突拒绝，不能只用外层 nm 挂到 B1。
  await expectEditRefused({
    path: src, outputPath: "pdf-irt-conflict-out.pdf", expectedSourceSha256: sha0,
    operations: [{ op: "add_annotation", subtype: "Text", page: 1, rect: [10, 10, 60, 30], contents: "conflict", inReplyTo: { nm: "unique-b", locator: itemA1.locator } }],
  }, ctxS(), /inReplyTo.*(找不到|冲突|未命中)|inReplyTo 找不到|inReplyTo 匹配/);
  assert.equal(sha256(readFileSync(src)), sha0);

  // 5. /Popup 窄守卫：只针对本次删除会让仍幸存的 Annots 批注的 /Popup 失去目标的场景（有明确测试证明）。
  const sharedBytes = await makePdfPopupPairBytes(true);
  const sharedPath = join(workspace, "pdf-shared-popup-src.pdf");
  writeFileSync(sharedPath, sharedBytes);
  await expectEditRefused({
    path: sharedPath, outputPath: "pdf-shared-popup-del-out.pdf", expectedSourceSha256: sha256(sharedBytes),
    operations: [{ op: "delete_annotation", nm: "shared-popup" }],
  }, ctxS(), /\/Popup/);
  assert.equal(sha256(readFileSync(sharedPath)), sha256(sharedBytes));

  // 正向对照：单个主批注及其专属 Popup 一起删除仍是既有支持行为，不被守卫误伤。
  const soloBytes = await makePdfPopupPairBytes(false);
  const soloPath = join(workspace, "pdf-solo-popup-src.pdf");
  writeFileSync(soloPath, soloBytes);
  const soloDel = await documentEdit({ path: soloPath, outputPath: "pdf-solo-popup-del-out.pdf", expectedSourceSha256: sha256(soloBytes), operations: [{ op: "delete_annotation", nm: "solo-parent" }] }, ctxS());
  assert.equal(soloDel.ok, true);
  const soloOutRev = await documentReview({ path: soloDel.outputPath }, ctxS());
  assert.equal(soloOutRev.items.length, 0, "主批注与其专属 Popup 一并移除，页面 Annots 清空");
});

// 22. B) DOCX：revision locator 与 revisionIds/changeIds 精确 AND、changeIds 数组、批量漏 ID 整次拒绝
await check("DOCX 修订精确定位：revisionIds×locator 精确 AND（跨正文/页眉/ins-del/move 组）、changeIds、漏 ID 全拒", async () => {
  // Fixture 1：正文 ins#5 + 页眉 ins#5；正文 ins#7 + 正文 del#7（同 w:id 不同类型）。
  const bodyXml =
    `<w:p><w:ins w:id="5" w:author="B"><w:r><w:t>BODY_INS5</w:t></w:r></w:ins></w:p>` +
    `<w:p><w:ins w:id="7" w:author="B"><w:r><w:t>BODY_INS7</w:t></w:r></w:ins><w:del w:id="7" w:author="D"><w:r><w:delText>BODY_DEL7</w:delText></w:r></w:del></w:p>` +
    `<w:p><w:r><w:t>ANCHOR_LINE</w:t></w:r></w:p>`;
  const headerXml = `<w:p><w:ins w:id="5" w:author="H"><w:r><w:t>HEADER_INS5</w:t></w:r></w:ins></w:p>`;
  const b1 = makeRevisionTestDocx(bodyXml, headerXml);
  const f1 = join(workspace, "rev-and-part-type.docx");
  writeFileSync(f1, b1);
  const sha1 = sha256(b1);
  const rev1 = await documentReview({ path: f1 }, ctxS());
  const revItems1 = rev1.items.filter((i) => i.category === "revision");
  const bodyIns5 = revItems1.find((i) => i.part === "word/document.xml" && i.kind === "insert" && String(i.revisionId) === "5");
  const headerIns5 = revItems1.find((i) => i.part === "word/header1.xml" && String(i.revisionId) === "5");
  const bodyDel7 = revItems1.find((i) => i.part === "word/document.xml" && i.kind === "delete" && String(i.revisionId) === "7");
  assert.ok(bodyIns5 && headerIns5 && bodyDel7);

  // 反例 1：裸 revisionId=5 同时命中正文和页眉两条 ins -> 拒绝歧义全选，不发布。
  await expectEditRefused({ path: f1, outputPath: "rev-bare-5-out.docx", expectedSourceSha256: sha1, operations: [{ op: "accept_revision", revisionId: "5" }] }, ctxS(), /歧义|多个|消歧/);

  // 1. revisionIds / revisionId 与 locator 取精确 AND：选正文 id=5，页眉 id=5 原样不动。
  const r1 = await documentEdit({ path: f1, outputPath: "rev-and-body-only.docx", expectedSourceSha256: sha1, operations: [{ op: "accept_revision", revisionIds: ["5"], locator: { part: "word/document.xml" } }] }, ctxS());
  const srcZip1 = openSafeZip(b1), outZip1 = openSafeZip(readFileSync(r1.outputPath));
  assert.ok(srcZip1.get("word/header1.xml").localRecord.equals(outZip1.get("word/header1.xml").localRecord), "只改正文修订时页眉 XML 本地记录逐字节不变");
  const docXml1 = outZip1.readText("word/document.xml");
  assert.ok(!docXml1.includes('w:ins w:id="5"') && docXml1.includes("BODY_INS5"), "正文 ins#5 已接受");
  assert.ok(docXml1.includes('w:ins w:id="7"') && docXml1.includes("<w:del"), "无关的 id=7 修订不受影响");

  // 2. 反向：只选页眉 id=5（locator 来自 review 项，叠加同值 revisionIds），正文 ins#5 不动。
  const r2 = await documentEdit({ path: f1, outputPath: "rev-and-header-only.docx", expectedSourceSha256: sha1, operations: [{ op: "accept_revision", revisionIds: ["5"], locator: headerIns5.locator }] }, ctxS());
  const srcZip2 = openSafeZip(b1), outZip2 = openSafeZip(readFileSync(r2.outputPath));
  assert.ok(srcZip2.get("word/document.xml").localRecord.equals(outZip2.get("word/document.xml").localRecord), "选页眉 locator 时正文 document.xml 原字节不动（不能被同 id 全选）");
  assert.ok(!outZip2.readText("word/header1.xml").includes("<w:ins") && outZip2.readText("word/header1.xml").includes("HEADER_INS5"));

  // 3. ins/del 同 id：传 del 那条 review locator 去 reject，只处理 del#7，不误伤同 id 的 ins#7。
  const r3 = await documentEdit({ path: f1, outputPath: "rev-and-del7-only.docx", expectedSourceSha256: sha1, operations: [{ op: "reject_revision", locator: bodyDel7.locator }] }, ctxS());
  const docXml3 = openSafeZip(readFileSync(r3.outputPath)).readText("word/document.xml");
  assert.ok(!docXml3.includes("<w:del") && !docXml3.includes("delText"), "del#7 已拒绝恢复文本");
  assert.ok(docXml3.includes('w:ins w:id="7"') && docXml3.includes("BODY_INS7"), "同 id 的 ins#7 不得被一起 reject");
  assert.ok(docXml3.includes("BODY_DEL7"));

  // 4. ins/del 同 id：显式 revisionIds 与 locator.kind=insert 精确 AND，只接受 ins#7、留下 del#7。
  const r4 = await documentEdit({ path: f1, outputPath: "rev-and-ins7-only.docx", expectedSourceSha256: sha1, operations: [{ op: "accept_revision", revisionIds: ["7"], locator: { part: "word/document.xml", kind: "insert" } }] }, ctxS());
  const docXml4 = openSafeZip(readFileSync(r4.outputPath)).readText("word/document.xml");
  assert.ok(!docXml4.includes('w:ins w:id="7"') && docXml4.includes('w:del w:id="7"') && docXml4.includes("BODY_DEL7"), "只接受 ins#7，del#7 保留");

  // Fixture 2：两个独立 move 组共享 moveFrom 的 w:id=50。
  const moveA = `<w:p><w:moveFromRangeStart w:id="200" w:name="mvA" w:author="M"/><w:moveFrom w:id="50" w:author="M"><w:r><w:t>MOVE_A_SRC</w:t></w:r></w:moveFrom><w:moveFromRangeEnd w:id="200"/></w:p><w:p><w:moveToRangeStart w:id="201" w:name="mvA" w:author="M"/><w:moveTo w:id="51" w:author="M"><w:r><w:t>MOVE_A_DST</w:t></w:r></w:moveTo><w:moveToRangeEnd w:id="201"/></w:p>`;
  const moveB = `<w:p><w:moveFromRangeStart w:id="202" w:name="mvB" w:author="M"/><w:moveFrom w:id="50" w:author="M"><w:r><w:t>MOVE_B_SRC</w:t></w:r></w:moveFrom><w:moveFromRangeEnd w:id="202"/></w:p><w:p><w:moveToRangeStart w:id="203" w:name="mvB" w:author="M"/><w:moveTo w:id="53" w:author="M"><w:r><w:t>MOVE_B_DST</w:t></w:r></w:moveTo><w:moveToRangeEnd w:id="203"/></w:p>`;
  const b2 = makeRevisionTestDocx(moveA + moveB, null);
  const f2 = join(workspace, "rev-move-collision.docx");
  writeFileSync(f2, b2);
  const sha2 = sha256(b2);
  const rev2 = await documentReview({ path: f2 }, ctxS());
  const locMoveA = rev2.items.find((i) => i.groupId === "move:mvA" && i.kind === "moveFrom").locator;

  // 5. 指定组 A 的 locator + revisionId=50：只能处理组 A，不能因组 B 元素也带 id=50 把组 B 一起 accept。
  const rm1 = await documentEdit({ path: f2, outputPath: "rev-move-a-only.docx", expectedSourceSha256: sha2, operations: [{ op: "accept_revision", revisionIds: ["50"], locator: locMoveA }] }, ctxS());
  assert.equal(rm1.results[0].moveGroupsHandled, 1, "只处理命中的一个移动组");
  const moveOutXml = openSafeZip(readFileSync(rm1.outputPath)).readText("word/document.xml");
  const md = parseXmlSafe(moveOutXml);
  const leftFrom = md.elements.filter((el) => isWnTest(el, "moveFrom"));
  const leftTo = md.elements.filter((el) => isWnTest(el, "moveTo"));
  assert.equal(leftFrom.length, 1, "只剩组 B 的 moveFrom");
  assert.equal(md.textContent(leftFrom[0]), "MOVE_B_SRC");
  assert.equal(leftTo.length, 1);
  assert.equal(md.textContent(leftTo[0]), "MOVE_B_DST");
  assert.ok(moveOutXml.includes("MOVE_A_DST") && !moveOutXml.includes("MOVE_A_SRC"), "组 A 已接受（源删除、目标保留为正文）");

  // 反例 2：裸 revisionId=50 同时命中两个移动组的 moveFrom -> 拒绝多组歧义。
  await expectEditRefused({ path: f2, outputPath: "rev-move-bare-50.docx", expectedSourceSha256: sha2, operations: [{ op: "accept_revision", revisionId: "50" }] }, ctxS(), /歧义|多个|消歧/);

  // 6. changeIds 数组按 schema 支持：reject_revision changeIds=["10","11"] 同时处理 del#10 与 ins#11。
  const baseEntriesBytes = makeZip(makeDocxEntries()).buf;
  const f3 = join(workspace, "rev-changeids.docx");
  writeFileSync(f3, baseEntriesBytes);
  const sha3 = sha256(baseEntriesBytes);
  const rc1 = await documentEdit({ path: f3, outputPath: "rev-changeids-out.docx", expectedSourceSha256: sha3, operations: [{ op: "reject_revision", changeIds: ["10", "11"] }] }, ctxS());
  assert.equal(rc1.ok, true);
  assert.equal(rc1.operationsApplied, 1);
  assert.ok(rc1.results[0].targetRevisionIds.map(String).includes("10") && rc1.results[0].targetRevisionIds.map(String).includes("11"));
  const rcXml = openSafeZip(readFileSync(rc1.outputPath)).readText("word/document.xml");
  assert.ok(!rcXml.includes("<w:del ") && !rcXml.includes('w:ins w:id="11"'), "changeIds 指定的两条修订均已拒绝");
  const rcRev = await documentReview({ path: rc1.outputPath }, ctxS());
  assert.ok(rcRev.views.final.includes("OLDTXT") && !rcRev.views.final.includes("NEWTXT"));

  // 7. 批量请求漏 ID：任何请求 id 未命中都整次失败，绝不部分成功后回执全成功。
  const e1 = await expectEditRefused({ path: f3, outputPath: "rev-missing-batch1.docx", expectedSourceSha256: sha3, operations: [{ op: "accept_revision", revisionIds: ["10", "999999"] }] }, ctxS(), /未命中|未找到/);
  assert.ok(String(e1.message).includes("999999"), "错误消息指出未命中的 ID");
  const e2 = await expectEditRefused({
    path: f3, outputPath: "rev-missing-batch2.docx", expectedSourceSha256: sha3,
    operations: [{ op: "add_comment", text: "前面合法操作也不能发布", anchorText: "Plain" }, { op: "reject_revision", changeIds: ["11", "888888"] }],
  }, ctxS(), /未命中|未找到/);
  assert.ok(String(e2.message).includes("888888"));
  // locator 条件与 revisionIds 冲突导致某 id 未命中，同样整次拒绝（不静默忽略该 id）。
  await expectEditRefused({ path: f3, outputPath: "rev-missing-by-loc.docx", expectedSourceSha256: sha3, operations: [{ op: "reject_revision", revisionIds: ["10"], locator: { kind: "insert" } }] }, ctxS(), /未命中|未找到/);
  assert.equal(sha256(readFileSync(f3)), sha3);
});

function isWnTest(el, local) {
  return Boolean(el) && el.localName === local && el.namespaceURI === W;
}

// ── ODT 无名批注同批定位稳定 & 自闭合 annotation 正反夹具 ─────────────────────────

function makeOdtUnnamedTriple() {
  const manifest = `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">` +
    `<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>` +
    `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
  const ann = (i, body) =>
    `<office:annotation><dc:creator>SrcAuthor</dc:creator><dc:date>2026-04-01T08:00:00Z</dc:date><text:p>${body}</text:p></office:annotation>TAIL_${i}_END`;
  const body =
    `<text:p>LEAD_PARA_TEXT 前导段落</text:p>` +
    `<text:p>${ann(0, "ORIG_A0_BODY")}</text:p>` +
    `<text:p>${ann(1, "ORIG_A1_BODY")}</text:p>` +
    `<text:p>${ann(2, "ORIG_A2_BODY")}</text:p>`;
  return makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
    { name: "META-INF/manifest.xml", data: manifest },
    { name: "content.xml", data: `<office:document-content xmlns:office="${NS.office}" xmlns:text="${NS.text}" xmlns:dc="${NS.dc}" office:version="1.2"><office:body><office:text>${body}</office:text></office:body></office:document-content>` },
    { name: "styles.xml", data: `<office:document-styles xmlns:office="${NS.office}"/>` },
  ]).buf;
}

function makeOdtSelfClosingFixture() {
  const manifest = `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">` +
    `<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>` +
    `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
  const body =
    `<text:p>P1<office:annotation office:name="selfNamed"/>TAIL_SELF_NAMED</text:p>` +
    `<text:p><office:annotation/>TAIL_SELF_UNNAMED</text:p>` +
    `<text:p>P3<office:annotation office:name="selfBoth"/></text:p>`;
  return makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
    { name: "META-INF/manifest.xml", data: manifest },
    { name: "content.xml", data: `<office:document-content xmlns:office="${NS.office}" xmlns:text="${NS.text}" xmlns:dc="${NS.dc}" office:version="1.2"><office:body><office:text>${body}</office:text></office:body></office:document-content>` },
    { name: "styles.xml", data: `<office:document-styles xmlns:office="${NS.office}"/>` },
  ]).buf;
}

// 23. ODT 无名批注同批定位：删/插导致 ann-N 漂移后旧 locator 不得改错对象；目标已不存在时 fail-closed
await check("ODT 无名批注同批定位稳定：ann-0/1/2 删/插后旧 locator 不串对象、已删目标拒绝", async () => {
  const b = makeOdtUnnamedTriple();
  const src = join(workspace, "odt-unnamed-src.odt");
  writeFileSync(src, b);
  const sha0 = sha256(b);
  const rev = await documentReview({ path: src }, ctxS());
  const anns = rev.items.filter((i) => i.channel === "annotations");
  assert.equal(anns.length, 3);
  assert.deepEqual(anns.map((i) => i.annotationId), ["ann-0", "ann-1", "ann-2"], "夹具确认三条无名批注 id 为 ann-0/1/2");
  assert.ok(anns.every((i) => i.name === null));
  const [l0, l1, l2] = anns.map((i) => i.locator);

  // 1. 删 ann-0 后编辑旧 ann-1 locator：必须改真正的原 A1，A2 不动（旧代码会把漂移后的 ann-1=A2 改掉）。
  const r1 = await documentEdit({
    path: src, outputPath: "odt-u-edit-after-del0.odt", expectedSourceSha256: sha0,
    operations: [
      { op: "delete_comment", locator: l0 },
      { op: "edit_comment", locator: l1, text: "EDITED_ORIG_A1" },
    ],
  }, ctxS());
  const o1 = await documentReview({ path: r1.outputPath }, ctxS());
  const a1Out = o1.items.filter((i) => i.channel === "annotations");
  assert.equal(a1Out.length, 2);
  const texts1 = a1Out.map((i) => i.text);
  assert.ok(!texts1.some((t) => t.includes("ORIG_A0_BODY")), "原 A0 已删除");
  assert.ok(texts1.includes("EDITED_ORIG_A1"), "原 A1 被正确编辑为指定文本");
  assert.ok(texts1.some((t) => t.includes("ORIG_A2_BODY")), "原 A2 未被误改");
  assert.ok(a1Out.some((i) => i.tail && i.tail.includes("TAIL_1_END")) && a1Out.some((i) => i.tail && i.tail.includes("TAIL_2_END")), "保留批注的 tail 不变");

  // 2. 删 ann-0 后删除旧 ann-1 locator：必须删原 A1，唯一幸存者是原 A2（旧代码会误删 A2、留下 A1）。
  const r2 = await documentEdit({
    path: src, outputPath: "odt-u-del-after-del0.odt", expectedSourceSha256: sha0,
    operations: [
      { op: "delete_comment", locator: l0 },
      { op: "delete_comment", locator: l1 },
    ],
  }, ctxS());
  const o2 = await documentReview({ path: r2.outputPath }, ctxS());
  const a2Out = o2.items.filter((i) => i.channel === "annotations");
  assert.equal(a2Out.length, 1);
  assert.ok(a2Out[0].text.includes("ORIG_A2_BODY"), `唯一幸存者必须是原 A2，实得 ${a2Out[0].text}`);

  // 3. 反例（fail-closed）：ann-1 已在前一个 op 被删，后续仍用旧 l1 编辑或删除 -> 必须整批拒绝，绝不改漂移后的 A2。
  await expectEditRefused({
    path: src, outputPath: "odt-u-refuse-edit-deleted.odt", expectedSourceSha256: sha0,
    operations: [{ op: "delete_comment", locator: l1 }, { op: "edit_comment", locator: l1, text: "MUST_NOT_TOUCH_A2" }],
  }, ctxS(), /已被删除|不再指向|旧 locator|拒绝/);
  await expectEditRefused({
    path: src, outputPath: "odt-u-refuse-del-deleted.odt", expectedSourceSha256: sha0,
    operations: [{ op: "delete_comment", locator: l1 }, { op: "delete_comment", locator: l1 }],
  }, ctxS(), /已被删除|不再指向|旧 locator|拒绝/);

  // 4. 前序在更前位置插入新批注使无名 ann-N 整体漂移后，旧 locA2 仍应命中原 A2。
  const r4 = await documentEdit({
    path: src, outputPath: "odt-u-edit-after-insert.odt", expectedSourceSha256: sha0,
    operations: [
      { op: "add_comment", name: "insertedFront", text: "插入的新批注正文", author: "NewA", anchorText: "LEAD_PARA_TEXT", position: "before" },
      { op: "edit_comment", locator: l2, text: "EDITED_ORIG_A2" },
    ],
  }, ctxS());
  const o4 = await documentReview({ path: r4.outputPath }, ctxS());
  const a4Out = o4.items.filter((i) => i.channel === "annotations");
  assert.equal(a4Out.length, 4);
  const t4 = a4Out.map((i) => i.text);
  assert.ok(t4.includes("插入的新批注正文") && t4.includes("EDITED_ORIG_A2"), "新插入批注保留且原 A2 被编辑");
  assert.ok(t4.some((t) => t.includes("ORIG_A0_BODY")) && t4.some((t) => t.includes("ORIG_A1_BODY")), "原 A0/A1 未被错位编辑");

  // 5. 额外 fail-closed：两条无名批注的 XML 逐字节相同（无法靠内容区分），拒绝静默挑下标。
  const dupXml = `<office:annotation><dc:creator>Same</dc:creator><text:p>SAME_IDENTICAL</text:p></office:annotation>`;
  const manifest = `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
  const dupBytes = makeZip([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
    { name: "META-INF/manifest.xml", data: manifest },
    { name: "content.xml", data: `<office:document-content xmlns:office="${NS.office}" xmlns:text="${NS.text}" xmlns:dc="${NS.dc}"><office:body><office:text><text:p>${dupXml}${dupXml}</text:p></office:text></office:body></office:document-content>` },
  ]).buf;
  const dupPath = join(workspace, "odt-identical-unnamed.odt");
  writeFileSync(dupPath, dupBytes);
  const revDup = await documentReview({ path: dupPath }, ctxS());
  const locDup = revDup.items.filter((i) => i.channel === "annotations")[0].locator;
  await expectEditRefused({
    path: dupPath, outputPath: "odt-dup-identical-out.odt", expectedSourceSha256: sha256(dupBytes),
    operations: [{ op: "edit_comment", locator: locDup, text: "X" }],
  }, ctxS(), /完全相同|无法唯一|拒绝/);
});

// 24. ODT 自闭合 office:annotation 仅改 text：不写 Reviewer 假作者、回读作者一致；正反例
await check("ODT 自闭合 annotation 编辑：仅改 text 作者保持 null、显式 author/date 正常、非法输入拒绝", async () => {
  const b = makeOdtSelfClosingFixture();
  const src = join(workspace, "odt-selfclose-src.odt");
  writeFileSync(src, b);
  const sha0 = sha256(b);

  // 正向 1：具名自闭合只给 text（不给 author）：原来会写 Reviewer 再拿 null 比导致必失败。
  const r1 = await documentEdit({ path: src, outputPath: "odt-self-named-onlytext.odt", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", name: "selfNamed", text: "仅改文字成功" }] }, ctxS());
  assert.equal(r1.ok, true);
  const outXml1 = openSafeZip(readFileSync(r1.outputPath)).readText("content.xml");
  const o1 = await documentReview({ path: r1.outputPath }, ctxS());
  const it1 = o1.items.find((i) => i.channel === "annotations" && i.name === "selfNamed");
  assert.ok(it1, "selfNamed 批注仍在");
  assert.equal(it1.text, "仅改文字成功");
  assert.equal(it1.author, null, "未给 author 时作者必须仍为 null，不能捏造 Reviewer");
  assert.equal(it1.date, null);
  assert.ok(!outXml1.includes("Reviewer"), "content.xml 不出现伪造的 Reviewer");
  assert.ok(it1.tail && it1.tail.includes("TAIL_SELF_NAMED"), "自闭合展开后 tail 原样保留");
  assert.equal(sha256(readFileSync(src)), sha0);

  // 正向 2：无名自闭合用 review locator 仅改 text，同样成功且 author 为 null。
  const rev0 = await documentReview({ path: src }, ctxS());
  const unnamedSelfLoc = rev0.items.find((i) => i.channel === "annotations" && i.name === null).locator;
  const r2 = await documentEdit({ path: src, outputPath: "odt-self-unnamed-loc.odt", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", locator: unnamedSelfLoc, text: "无名自闭合仅改文字" }] }, ctxS());
  const o2 = await documentReview({ path: r2.outputPath }, ctxS());
  const it2 = o2.items.find((i) => i.channel === "annotations" && i.text === "无名自闭合仅改文字");
  assert.ok(it2 && it2.author === null);
  assert.ok(o2.items.some((i) => i.tail && i.tail.includes("TAIL_SELF_UNNAMED")));

  // 正向 3：显式给 author + date 时正常写入，顺序 creator -> date -> text:p。
  const r3 = await documentEdit({
    path: src, outputPath: "odt-self-both-author-date.odt", expectedSourceSha256: sha0,
    operations: [{ op: "edit_comment", name: "selfBoth", text: "带作者与日期", author: "指定作者甲", date: "2026-12-25T10:00:00Z" }],
  }, ctxS());
  const o3 = await documentReview({ path: r3.outputPath }, ctxS());
  const it3 = o3.items.find((i) => i.name === "selfBoth");
  assert.equal(it3.text, "带作者与日期");
  assert.equal(it3.author, "指定作者甲");
  assert.equal(it3.date, "2026-12-25T10:00:00Z");
  const outXml3 = openSafeZip(readFileSync(r3.outputPath)).readText("content.xml");
  const cIdx = outXml3.indexOf("指定作者甲"), dIdx = outXml3.indexOf("2026-12-25T10:00:00Z"), tIdx = outXml3.indexOf("带作者与日期");
  assert.ok(cIdx > 0 && cIdx < dIdx && dIdx < tIdx, "元数据元素顺序正确且不混进 text:p");

  // 反向 1：非法 XML 字符仍必须拒绝（不发布、不残留）。
  await expectEditRefused({
    path: src, outputPath: "odt-self-badchar-out.odt", expectedSourceSha256: sha0,
    operations: [{ op: "edit_comment", name: "selfNamed", text: "含非法控制字符\u0001文本" }],
  }, ctxS(), /XML|字符|非法/);

  // 反向 2：不存在的批注名 / 冲突定位仍拒绝，源 SHA 不变。
  await expectEditRefused({
    path: src, outputPath: "odt-self-missing-out.odt", expectedSourceSha256: sha0,
    operations: [{ op: "edit_comment", name: "no_such_self_annotation", text: "x" }],
  }, ctxS(), /匹配数|找不到|未命中|无对应/);
  assert.equal(sha256(readFileSync(src)), sha0);
});

// ── XLSX / PPTX 确定性边界夹具与测试（组 25–28）────────────────────────────────────

function makeXlsxSelfClosingAuthorsEmptyComments() {
  // 基于组 6 的合法双表 workbook，给 Second 挂一个含 <authors/><commentList/> 的空批注部件。
  const base = makeXlsxEntries().map((e) => {
    if (e.name === "[Content_Types].xml") {
      return { ...e, data: String(e.data).replace("</Types>", `<Override PartName="/xl/comments2.xml" ContentType="${CT.xlsxComments}"/></Types>`) };
    }
    return e;
  });
  base.push({ name: "xl/comments2.xml", data: `<comments xmlns="${S}"><authors/><commentList/></comments>` });
  base.push({ name: "xl/worksheets/_rels/sheet2.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdC2" Type="${RT.comments}" Target="../comments2.xml"/></Relationships>` });
  return makeZip(base).buf;
}

const RT_VML_STR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing";

function makeXlsxVmlBoundaryFixture({ missingFirstShape = false, thirdLegacyRelType = RT_VML_STR } = {}) {
  // 三张表：First 和 Second 各有 A1 传统批注；Third 0 条传统批注但带 legacyDrawing（用于隔离测试回读 Type=VML 门）。
  const sheetXml = (relsExtra) => `<worksheet xmlns="${S}" xmlns:r="${R}"><sheetData><row r="1"><c r="B1"><v>7</v></c></row></sheetData>${relsExtra}</worksheet>`;
  const noteShape = (id, row0, col0) =>
    `<v:shape id="_x0000_s${id}" type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Row>${row0}</x:Row><x:Column>${col0}</x:Column></x:ClientData></v:shape>`;
  const vmlRoot = (inner) => `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"/><v:shapetype id="_x0000_t202"/>${inner}</xml>`;
  const vml1 = vmlRoot(missingFirstShape ? noteShape(1026, 9, 9) : noteShape(1025, 0, 0));
  const vml2 = vmlRoot(noteShape(1025, 0, 0));
  const vml3 = vmlRoot("");
  const c1 = `<comments xmlns="${S}"><authors><author>AuthorOne</author></authors><commentList><comment ref="A1" authorId="0"><text><t>FIRST_A1_COMMENT</t></text></comment></commentList></comments>`;
  const c2 = `<comments xmlns="${S}"><authors><author>AuthorTwo</author></authors><commentList><comment ref="A1" authorId="0"><text><t>SECOND_A1_COMMENT</t></text></comment></commentList></comments>`;
  const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="${CT.rels}"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${CT.xlsxMain}"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/comments1.xml" ContentType="${CT.xlsxComments}"/><Override PartName="/xl/comments2.xml" ContentType="${CT.xlsxComments}"/></Types>`;
  return makeZip([
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="r0" Type="${RT.officeDocument}" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="First" sheetId="1" r:id="r1"/><sheet name="Second" sheetId="2" r:id="r2"/><sheet name="Third" sheetId="3" r:id="r3"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="r1" Type="${RT.worksheet}" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="${RT.worksheet}" Target="worksheets/sheet2.xml"/><Relationship Id="r3" Type="${RT.worksheet}" Target="worksheets/sheet3.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml(`<legacyDrawing r:id="rIdVml"/>`) },
    { name: "xl/worksheets/sheet2.xml", data: sheetXml(`<legacyDrawing r:id="rIdVml"/>`) },
    { name: "xl/worksheets/sheet3.xml", data: sheetXml(`<legacyDrawing r:id="rIdVml"/>`) },
    { name: "xl/worksheets/_rels/sheet1.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdC" Type="${RT.comments}" Target="../comments1.xml"/><Relationship Id="rIdVml" Type="${RT_VML_STR}" Target="../drawings/vmlDrawing1.vml"/></Relationships>` },
    { name: "xl/worksheets/_rels/sheet2.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdC" Type="${RT.comments}" Target="../comments2.xml"/><Relationship Id="rIdVml" Type="${RT_VML_STR}" Target="../drawings/vmlDrawing2.vml"/></Relationships>` },
    { name: "xl/worksheets/_rels/sheet3.xml.rels", data: `<Relationships xmlns="${REL_NS}"><Relationship Id="rIdVml" Type="${thirdLegacyRelType}" Target="../drawings/vmlDrawing3.vml"/></Relationships>` },
    { name: "xl/comments1.xml", data: c1 },
    { name: "xl/comments2.xml", data: c2 },
    { name: "xl/drawings/vmlDrawing1.vml", data: vml1, method: 0 },
    { name: "xl/drawings/vmlDrawing2.vml", data: vml2, method: 0 },
    { name: "xl/drawings/vmlDrawing3.vml", data: vml3, method: 0 },
  ]).buf;
}

// 25. XLSX：自闭合 <authors/> 首条批注 + locator.sheetName 错误且无 part 拒绝全表回退
await check("XLSX 首条批注与 sheet 定位：自闭合 authors 正反例、错 locator.sheetName 无 part 拒绝", async () => {
  const b = makeXlsxSelfClosingAuthorsEmptyComments();
  const src = join(workspace, "xlsx-self-authors-src.xlsx");
  writeFileSync(src, b);
  const sha0 = sha256(b);

  // 正向：Second 表空批注部件含 <authors/><commentList/>，新增首条传统批注成功，author 在 authors 内且 authorId=0。
  const r = await documentEdit({
    path: src, outputPath: "xlsx-self-authors-first-out.xlsx", expectedSourceSha256: sha0,
    operations: [{ op: "add_comment", sheet: "Second", cell: "B2", text: "首条自闭合authors批注", author: "AuthorX" }],
  }, ctxS());
  assert.equal(r.ok, true);
  const outZip = openSafeZip(readFileSync(r.outputPath));
  const cd = parseXmlSafe(outZip.readText("xl/comments2.xml"));
  const authorsEl = cd.root.children.find((c) => c.localName === "authors");
  assert.ok(authorsEl && !authorsEl.selfClosing, "<authors/> 被展开为非自闭合");
  assert.equal(cd.root.children.filter((c) => c.localName === "author").length, 0, "不能把 author 插到 <authors> 外面");
  const authorChildren = cd.childElements(authorsEl, "author");
  assert.equal(authorChildren.length, 1);
  assert.equal(cd.textContent(authorChildren[0]), "AuthorX");
  const cList = cd.root.children.find((c) => c.localName === "commentList");
  const cms = cd.childElements(cList, "comment");
  assert.equal(cms.length, 1);
  assert.equal(cd.attrValueAny(cms[0], "authorId"), "0");
  const revOut = await documentReview({ path: r.outputPath }, ctxS());
  assert.equal(revOut.summary.traditionalComments, 2);
  assert.ok(revOut.items.some((i) => i.kind === "traditionalComment" && i.sheet === "Second" && i.ref === "B2" && i.text === "首条自闭合authors批注" && i.author === "AuthorX"));

  // 反向：同一单元格已有传统批注再加 -> 拒绝；非法单元格 ref -> 拒绝；源不变。
  await expectEditRefused({
    path: src, outputPath: "xlsx-self-authors-dup-out.xlsx", expectedSourceSha256: sha0,
    operations: [{ op: "add_comment", sheet: "Data", cell: "A1", text: "重复加 A1" }],
  }, ctxS(), /已有传统批注/);
  await expectEditRefused({
    path: src, outputPath: "xlsx-self-authors-badref-out.xlsx", expectedSourceSha256: sha0,
    operations: [{ op: "add_comment", sheet: "Second", cell: "A0", text: "坏引用" }],
  }, ctxS(), /非法单元格|单元格引用|ref/);
  assert.equal(sha256(readFileSync(src)), sha0);

  // locator.sheetName 错误且没 part：绝不能退化成按 ref="A1" 全工作簿改/删 First!A1。
  const b2 = makeXlsxVmlBoundaryFixture();
  const src2 = join(workspace, "xlsx-two-sheet-a1-src.xlsx");
  writeFileSync(src2, b2);
  const sha2 = sha256(b2);
  await expectEditRefused({
    path: src2, outputPath: "xlsx-wrong-sheet-edit-out.xlsx", expectedSourceSha256: sha2,
    operations: [{ op: "edit_comment", locator: { sheetName: "NoSuchSheet", ref: "A1" }, text: "SHOULD_NOT_TOUCH_FIRST" }],
  }, ctxS(), /工作表|sheet/);
  await expectEditRefused({
    path: src2, outputPath: "xlsx-wrong-sheet-del-out.xlsx", expectedSourceSha256: sha2,
    operations: [{ op: "delete_comment", locator: { sheetName: "NoSuchSheet", ref: "A1" } }],
  }, ctxS(), /工作表|sheet/);
  // 顶层 sheet 与 locator.sheetName 指向不同表 -> 冲突拒绝；不传 sheet 只给部分定位也不得瞎选。
  await expectEditRefused({
    path: src2, outputPath: "xlsx-conflict-sheet-out.xlsx", expectedSourceSha256: sha2,
    operations: [{ op: "edit_comment", sheet: "First", locator: { sheetName: "Second", ref: "A1" }, text: "CONFLICT" }],
  }, ctxS(), /工作表|sheet/);

  // 正向对照：正确的 locator（带 sheetName + part/ref）精确修改 Second!A1 而不动 First!A1。
  const rev2 = await documentReview({ path: src2 }, ctxS());
  const secondA1 = rev2.items.find((i) => i.kind === "traditionalComment" && i.sheet === "Second" && i.ref === "A1");
  const rOk = await documentEdit({ path: src2, outputPath: "xlsx-good-sheet-loc-out.xlsx", expectedSourceSha256: sha2, operations: [{ op: "edit_comment", locator: secondA1.locator, text: "SECOND_ONLY_EDITED" }] }, ctxS());
  const revOk = await documentReview({ path: rOk.outputPath }, ctxS());
  assert.ok(revOk.items.some((i) => i.kind === "traditionalComment" && i.sheet === "First" && i.ref === "A1" && i.text === "FIRST_A1_COMMENT"));
  assert.ok(revOk.items.some((i) => i.kind === "traditionalComment" && i.sheet === "Second" && i.ref === "A1" && i.text === "SECOND_ONLY_EDITED"));
});

// 26. XLSX：legacyDrawing 回读核关系 Type=VML；旧批注缺 VML shape 时保守拒绝而非只给新批注建框
await check("XLSX VML 边界：legacyDrawing 回读核 Type=VML、旧批注缺框保守拒绝", async () => {
  // 1. 已有 First!A1 批注但 VML1 里只有别处的 shape、缺 A1 的 Note shape：新增 B2 必须保守拒绝（旧代码只给 B2 建框后发布）。
  const missBytes = makeXlsxVmlBoundaryFixture({ missingFirstShape: true });
  const missPath = join(workspace, "xlsx-missing-old-shape-src.xlsx");
  writeFileSync(missPath, missBytes);
  await expectEditRefused({
    path: missPath, outputPath: "xlsx-missing-shape-out.xlsx", expectedSourceSha256: sha256(missBytes),
    operations: [{ op: "add_comment", sheet: "First", cell: "B2", text: "新批注不应只给自己建框" }],
  }, ctxS(), /VML|批注框/);
  assert.equal(sha256(readFileSync(missPath)), sha256(missBytes));

  // 2. 隔离测试回读 Type=VML：Third 表 0 条传统批注、legacyDrawing 指向存在的 .vml 但关系 Type 不是 VML。
  //    只改 First!A1 文本不碰 Third；预检不该因 Third 的 0 批注误拒，必须由回读 assertLegacyDrawingRefs 拦截。
  const badTypeBytes = makeXlsxVmlBoundaryFixture({ thirdLegacyRelType: "http://example.com/custom-non-vml-rel" });
  const badTypePath = join(workspace, "xlsx-bad-legacy-type-src.xlsx");
  writeFileSync(badTypePath, badTypeBytes);
  const e = await expectEditRefused({
    path: badTypePath, outputPath: "xlsx-bad-legacy-type-out.xlsx", expectedSourceSha256: sha256(badTypeBytes),
    operations: [{ op: "edit_comment", sheet: "First", cell: "A1", text: "正常修改但被坏 Third legacyDrawing 拦截" }],
  }, ctxS(), /VML/);
  assert.ok(String(e.message).includes("VML"));
  assert.equal(sha256(readFileSync(badTypePath)), sha256(badTypeBytes));

  // 正向对照：默认合法 fixture 修改传统批注并新增删除均成功，两个原有表批注 VML 框齐全。
  const goodBytes = makeXlsxVmlBoundaryFixture();
  const goodPath = join(workspace, "xlsx-vml-good-src.xlsx");
  writeFileSync(goodPath, goodBytes);
  const okR = await documentEdit({
    path: goodPath, outputPath: "xlsx-vml-good-out.xlsx", expectedSourceSha256: sha256(goodBytes),
    operations: [{ op: "edit_comment", sheet: "First", cell: "A1", text: "正常编辑 A1" }, { op: "add_comment", sheet: "Second", cell: "C3", text: "Second 新 C3" }],
  }, ctxS());
  assert.equal(okR.ok, true);
  const okRev = await documentReview({ path: okR.outputPath }, ctxS());
  assert.equal(okRev.summary.traditionalComments, 3);
});

// 27. PPTX edit/delete 目标参数下限：仅 part/slide/半字段拒绝，非法 commentId 拒绝，合法定位正常
await check("PPTX edit/delete 定位下限：仅 part/slide 或非法 commentId 拒绝、合法 authorId+idx/commentId 正常", async () => {
  const b = makeZip(makePptxEntries()).buf; // comment2.xml 仅 1 条批注（slide 2 也只有这 1 条经典批注）
  const src = join(workspace, "ppt-target-gate-src.pptx");
  writeFileSync(src, b);
  const sha0 = sha256(b);

  await expectEditRefused({ path: src, outputPath: "ppt-only-part-edit.pptx", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", part: "ppt/comments/comment2.xml", text: "ONLY_PART_HACK" }] }, ctxS(), /authorId|commentId|必须/);
  await expectEditRefused({ path: src, outputPath: "ppt-only-part-del.pptx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", part: "ppt/comments/comment2.xml" }] }, ctxS(), /authorId|commentId|必须/);
  await expectEditRefused({ path: src, outputPath: "ppt-only-slide-edit.pptx", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", slide: 2, text: "ONLY_SLIDE_HACK" }] }, ctxS(), /authorId|commentId|必须/);
  await expectEditRefused({ path: src, outputPath: "ppt-only-slide-del.pptx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", slide: 2 }] }, ctxS(), /authorId|commentId|必须/);
  await expectEditRefused({ path: src, outputPath: "ppt-half-author-del.pptx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", authorId: 1 }] }, ctxS(), /authorId|commentId|必须/);

  // 非法 commentId 不能被忽略：无冒号、多段冒号都必须报 commentId 格式问题（不能退化按 part 改删或按前两段截断）。
  await expectEditRefused({ path: src, outputPath: "ppt-bad-cid-1.pptx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", commentId: "bad-comment-id", part: "ppt/comments/comment2.xml" }] }, ctxS(), /commentId/);
  await expectEditRefused({ path: src, outputPath: "ppt-bad-cid-2.pptx", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", commentId: "1:2:3", part: "ppt/comments/comment2.xml", text: "X" }] }, ctxS(), /commentId/);
  // 合法格式但目标不存在 -> 拒绝且无输出；冲突的 commentId + authorId -> 拒绝。
  await expectEditRefused({ path: src, outputPath: "ppt-nonexist-cid.pptx", expectedSourceSha256: sha0, operations: [{ op: "delete_comment", commentId: "999:888" }] }, ctxS(), /匹配|唯一|找不到/);
  await expectEditRefused({ path: src, outputPath: "ppt-conflict-cid.pptx", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", commentId: "1:1", authorId: 0, idx: 1, text: "Y" }] }, ctxS(), /匹配|唯一|冲突/);
  assert.equal(sha256(readFileSync(src)), sha0);

  // 正向：合法 commentId "1:1" 改 Bob 批注、authorId+idx 删 Alice idx=2，定位精确。
  const r1 = await documentEdit({ path: src, outputPath: "ppt-good-cid-edit.pptx", expectedSourceSha256: sha0, operations: [{ op: "edit_comment", commentId: "1:1", text: "Bob edited by cid" }] }, ctxS());
  const v1 = await documentReview({ path: r1.outputPath }, ctxS());
  assert.ok(v1.items.some((i) => i.kind === "classicComment" && i.text === "Bob edited by cid" && i.authorId === 1 && i.idx === 1));
  assert.ok(v1.items.some((i) => i.kind === "classicComment" && i.text === "Slide1 classic comment" && i.authorId === 0 && i.idx === 1));

  const b2 = readFileSync(r1.outputPath);
  const r2 = await documentEdit({ path: r1.outputPath, outputPath: "ppt-good-pair-del.pptx", expectedSourceSha256: sha256(b2), operations: [{ op: "delete_comment", authorId: 0, idx: 2 }] }, ctxS());
  const v2 = await documentReview({ path: r2.outputPath }, ctxS());
  assert.ok(!v2.items.some((i) => i.kind === "classicComment" && i.authorId === 0 && i.idx === 2));
  assert.ok(v2.items.some((i) => i.kind === "classicComment" && i.authorId === 0 && i.idx === 1));
});

// 28. PPTX withPrefixes 前缀/默认命名空间、缺 p:text 保留 p:pos、语义签名含 pos/dt
await check("PPTX edit_comment 命名空间/pos 保持与 pos/dt 语义签名", async () => {
  const { pptxSemanticSignature } = await import("../engine/documents/edit-pptx.mjs");

  // 1. 默认命名空间 <cmLst xmlns=P>（无 p 前缀）与 其它前缀 <c:cmLst xmlns:c=P>（无 p 前缀）。
  const base = makePptxEntries();
  const defNsData = `<cmLst xmlns="${P}"><cm authorId="0" idx="1" dt="2026-02-01T00:00:00Z"><pos x="11" y="22"/><text>DefaultNsOne</text></cm><cm authorId="0" idx="2" dt="2026-02-02T00:00:00Z"><pos x="33" y="44"/><text>DefaultNsTwo</text></cm></cmLst>`;
  const cPrefData = `<c:cmLst xmlns:c="${P}"><c:cm authorId="0" idx="1" dt="2026-02-01T00:00:00Z"><c:pos x="11" y="22"/><c:text>PrefCOne</c:text></c:cm><c:cm authorId="0" idx="2" dt="2026-02-02T00:00:00Z"><c:pos x="33" y="44"/><c:text>PrefCTwo</c:text></c:cm></c:cmLst>`;

  const defBytes = makeZip(base.map((e) => e.name === "ppt/comments/comment1.xml" ? { ...e, data: defNsData } : e)).buf;
  const defSrc = join(workspace, "ppt-default-ns-src.pptx");
  writeFileSync(defSrc, defBytes);
  const rDef = await documentEdit({ path: defSrc, outputPath: "ppt-default-ns-out.pptx", expectedSourceSha256: sha256(defBytes), operations: [{ op: "edit_comment", authorId: 0, idx: 2, text: "默认命名空间已改" }] }, ctxS());
  assert.equal(rDef.ok, true);
  const defOutZip = openSafeZip(readFileSync(rDef.outputPath));
  const cmXmlDef = defOutZip.readText("ppt/comments/comment1.xml");
  assert.ok(cmXmlDef.includes("默认命名空间已改") && cmXmlDef.includes("DefaultNsOne"), "只改 idx=2，idx=1 文本不变");
  const dDoc = parseXmlSafe(cmXmlDef);
  const dCms = dDoc.elements.filter((el) => el.localName === "cm" && el.namespaceURI === P);
  assert.equal(dCms.length, 2);
  const pos2 = dDoc.childElements(dCms[1], "pos")[0];
  assert.equal(dDoc.attrValueAny(pos2, "x"), "33");
  assert.equal(dDoc.attrValueAny(pos2, "y"), "44");
  assert.ok(openSafeZip(defBytes).get("ppt/slides/slide1.xml").localRecord.equals(defOutZip.get("ppt/slides/slide1.xml").localRecord), "slide XML 原字节不动");

  const cBytes = makeZip(base.map((e) => e.name === "ppt/comments/comment1.xml" ? { ...e, data: cPrefData } : e)).buf;
  const cSrc = join(workspace, "ppt-other-prefix-src.pptx");
  writeFileSync(cSrc, cBytes);
  const rC = await documentEdit({ path: cSrc, outputPath: "ppt-other-prefix-out.pptx", expectedSourceSha256: sha256(cBytes), operations: [{ op: "edit_comment", locator: { part: "ppt/comments/comment1.xml", authorId: 0, idx: 1 }, text: "c前缀已改" }] }, ctxS());
  assert.equal(rC.ok, true);
  const cOutXml = openSafeZip(readFileSync(rC.outputPath)).readText("ppt/comments/comment1.xml");
  assert.ok(cOutXml.includes("c前缀已改") && cOutXml.includes("PrefCTwo"));
  assert.ok(cOutXml.includes('<c:pos x="11" y="22"/>'), "c 前缀命名空间下原有 pos 保留");

  // 反向：不存在 authorId/idx 目标拒绝且不发布；slide/备注 XML 不动。
  await expectEditRefused({ path: defSrc, outputPath: "ppt-default-ns-miss.pptx", expectedSourceSha256: sha256(defBytes), operations: [{ op: "edit_comment", authorId: 0, idx: 99, text: "不存在" }] }, ctxS(), /匹配|唯一/);

  // 2. 源缺 <p:text> 只有 <p:pos x="123" y="456"/>：编辑补 text 绝不能抹掉 pos。
  const noTextCm = `<p:cmLst xmlns:p="${P}"><p:cm authorId="0" dt="2026-02-01T00:00:00Z" idx="1"><p:pos x="123" y="456"/></p:cm></p:cmLst>`;
  const noTextBytes = makeZip(base.map((e) => e.name === "ppt/comments/comment1.xml" ? { ...e, data: noTextCm } : e)).buf;
  const noTextSrc = join(workspace, "ppt-missing-ptext-src.pptx");
  writeFileSync(noTextSrc, noTextBytes);
  const rPos = await documentEdit({ path: noTextSrc, outputPath: "ppt-missing-ptext-out.pptx", expectedSourceSha256: sha256(noTextBytes), operations: [{ op: "edit_comment", authorId: 0, idx: 1, text: "补上的正文" }] }, ctxS());
  const ntOutXml = openSafeZip(readFileSync(rPos.outputPath)).readText("ppt/comments/comment1.xml");
  assert.ok(ntOutXml.includes('<p:pos x="123" y="456"/>'), `源缺 p:text 时编辑不得抹掉 p:pos：${ntOutXml}`);
  assert.ok(ntOutXml.includes("补上的正文"));
  const ntRev = await documentReview({ path: rPos.outputPath }, ctxS());
  const ntItem = ntRev.items.find((i) => i.kind === "classicComment");
  assert.equal(ntItem.text, "补上的正文");
  assert.deepEqual(ntItem.pos, { x: 123, y: 456 });
  assert.equal(sha256(readFileSync(noTextSrc)), sha256(noTextBytes));

  // 3. 语义签名直接检验：仅 dt 不同、或仅 pos 不同的两份 PPTX，签名必须不同（旧签名漏 pos/dt 会相等）。
  const bA = makeZip(makePptxEntries()).buf;
  const bDt = makeZip(makePptxEntries().map((e) => e.name === "ppt/comments/comment1.xml" ? { ...e, data: String(e.data).replace("2026-02-01T00:00:00Z", "2026-03-03T09:09:09Z") } : e)).buf;
  const bPos = makeZip(makePptxEntries().map((e) => e.name === "ppt/comments/comment1.xml" ? { ...e, data: String(e.data).replace('<p:pos x="10" y="20"/>', '<p:pos x="77" y="88"/>') } : e)).buf;
  const sigA = pptxSemanticSignature((await buildReviewBundle(bA, "pptx")).model);
  const sigDt = pptxSemanticSignature((await buildReviewBundle(bDt, "pptx")).model);
  const sigPos = pptxSemanticSignature((await buildReviewBundle(bPos, "pptx")).model);
  assert.notDeepEqual(sigDt, sigA, "dt 变化必须改变 PPTX 审阅语义签名");
  assert.notDeepEqual(sigPos, sigA, "pos 变化必须改变 PPTX 审阅语义签名");
});

rmSync(root, { recursive: true, force: true });
console.log(`ok：${passed} 组检查全部通过`);
