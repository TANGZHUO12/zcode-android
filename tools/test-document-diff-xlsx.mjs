#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { documentDiff } from "../engine/documents/document-diff.mjs";

function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.from(entry.data, "utf8");
    const name = Buffer.from(entry.name, "utf8");
    const payload = deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(payload.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(Buffer.concat([lh, name, payload]));
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(payload.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    offset += 30 + name.length + payload.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PR = "http://schemas.openxmlformats.org/package/2006/relationships";
const MAIN = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const SHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
function workbook({ text = "Old", type = "s", order = ["A", "B"] }) {
  const cells = type === "s" ? `<c r="A1" t="s"><v>0</v></c>` : `<c r="A1" t="${type}"><v>1</v></c>`;
  return makeZip([
    { name: "[Content_Types].xml", data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${MAIN}"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET}"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${SHEET}"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>` },
    { name: "_rels/.rels", data: `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<workbook xmlns="${S}" xmlns:r="${R}"><sheets>${order.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${name === "A" ? 1 : 2}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", data: `<worksheet xmlns="${S}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>` },
    { name: "xl/worksheets/sheet2.xml", data: `<worksheet xmlns="${S}"><sheetData/></worksheet>` },
    { name: "xl/sharedStrings.xml", data: `<sst xmlns="${S}" count="1" uniqueCount="1"><si><t>${text}</t></si></sst>` },
  ]);
}

const scratch = mkdtempSync(join(tmpdir(), "zcode-diff-xlsx-"));
const appDir = join(scratch, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });
const context = { workspaceHint: workspace, cwd: workspace, env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" } };
const write = (name, bytes) => { const path = join(workspace, name); writeFileSync(path, bytes); return path; };
const diff = (a, b) => documentDiff({ basePath: a, targetPath: b }, context);

try {
  const shared = await diff(write("sst-old.xlsx", workbook({ text: "Old" })), write("sst-new.xlsx", workbook({ text: "New" })));
  assert.match(JSON.stringify(shared.body.hunks), /"field":"value"/, "sharedStrings 真实显示值变化必须检出");
  assert.match(JSON.stringify(shared.body.hunks), /Old|New/);

  const typed = await diff(write("number.xlsx", workbook({ type: "n" })), write("boolean.xlsx", workbook({ type: "b" })));
  assert.match(JSON.stringify(typed.body.hunks), /"field":"type"/, "数字 1 改布尔 TRUE 必须检出类型变化");

  const ordered = await diff(write("order-a.xlsx", workbook({ order: ["A", "B"] })), write("order-b.xlsx", workbook({ order: ["B", "A"] })));
  assert.match(JSON.stringify(ordered.body.hunks), /workbookOrder/, "工作表顺序变化必须检出");
  console.log("ok：XLSX 显示值、类型与工作表顺序 3 组 diff 检查通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
