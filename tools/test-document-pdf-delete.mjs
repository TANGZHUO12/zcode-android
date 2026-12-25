#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { documentEdit } from "../engine/documents/document-edit.mjs";

const require = createRequire(import.meta.url);
const lib = require(resolve(import.meta.dirname, "..", "engine", "documents", "vendor", "pdf-lib", "cjs", "index.js"));
const scratch = mkdtempSync(join(tmpdir(), "zcode-pdf-delete-"));
const appDir = join(scratch, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });
const context = { workspaceHint: workspace, cwd: workspace, env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" } };
const sha = (b) => createHash("sha256").update(b).digest("hex");

async function source(withAppearance) {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([320, 320]);
  const fields = {
    Type: lib.PDFName.of("Annot"),
    Subtype: lib.PDFName.of(withAppearance ? "FreeText" : "Text"),
    Rect: [20, 250, 160, 280],
    NM: lib.PDFString.of("delete-me"),
    Contents: lib.PDFString.of("DELETE_MARKER_ASCII"),
  };
  if (withAppearance) {
    const stream = doc.context.register(doc.context.flateStream("BT /F1 10 Tf (DELETE_MARKER_ASCII) Tj ET"));
    fields.AP = doc.context.obj({ N: stream });
  }
  const ref = doc.context.register(doc.context.obj(fields));
  page.node.set(lib.PDFName.of("Annots"), doc.context.obj([ref]));
  const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  const path = join(workspace, withAppearance ? "appearance.pdf" : "plain.pdf");
  writeFileSync(path, bytes);
  return { path, bytes };
}

try {
  const plain = await source(false);
  assert(plain.bytes.includes(Buffer.from("DELETE_MARKER_ASCII")), "夹具必须包含待删标记");
  const edited = await documentEdit({
    path: plain.path,
    expectedSourceSha256: sha(plain.bytes),
    operations: [{ op: "delete_annotation", nm: "delete-me" }],
  }, context);
  assert.equal(edited.ok, true);
  const output = readFileSync(edited.outputPath);
  assert.equal(output.includes(Buffer.from("DELETE_MARKER_ASCII")), false, "删除后间接对象和 Contents 不得继续残留");

  const appearance = await source(true);
  await assert.rejects(() => documentEdit({
    path: appearance.path,
    expectedSourceSha256: sha(appearance.bytes),
    operations: [{ op: "delete_annotation", nm: "delete-me" }],
  }), /外观流|AP|残留/);
  assert.equal(existsSync(join(workspace, "appearance_reviewed.pdf")), false, "含外观流删除必须 fail-closed");
  console.log("ok：PDF 删除对象清除与外观流保守拒绝 2 组检查通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
