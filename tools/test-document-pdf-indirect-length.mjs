#!/usr/bin/env node
// document_edit 对 PDF 的「原页面内容流」硬门：/Length 只是写法差异时不得误拒，真实改动仍必须拦。
// 2026-12-25 真机验收发现：matplotlib 等导出的 PDF 把内容流 /Length 写成间接引用（/Length 12 0 R），
// pdf-lib 保存时一律改写成直写的实际字节数，旧签名把这两种写法当成「内容流变化」整次拒绝。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { documentEdit } from "../engine/documents/document-edit.mjs";
import { openPdfDocument, pdfPageContentFingerprints, extractPdfBodyText } from "../engine/documents/pdf-review.mjs";

const require = createRequire(import.meta.url);
const lib = require(resolve(import.meta.dirname, "..", "engine", "documents", "vendor", "pdf-lib", "cjs", "index.js"));
const scratch = mkdtempSync(join(tmpdir(), "zcode-pdf-length-"));
const appDir = join(scratch, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });
const context = { workspaceHint: workspace, cwd: workspace, env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" } };
const sha = (b) => createHash("sha256").update(b).digest("hex");
const TEXT_MARKER = "HELLO_PDF_TEXT_LAYER_MARKER";

/** 手写一份结构完全合法的单页 PDF（xref 偏移逐个算出），内容流的 /Length 按参数决定写法。 */
function buildPdf(lengthStyle) {
  const content = `BT /F1 12 Tf 10 60 Td (${TEXT_MARKER}) Tj ET`;
  const contentBytes = Buffer.byteLength(content, "latin1");
  let lengthEntry;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  if (lengthStyle === "indirect") {
    lengthEntry = "/Length 6 0 R";
    objects.push(String(contentBytes)); // 6：间接的长度对象
  } else if (lengthStyle === "wrong") {
    lengthEntry = `/Length ${contentBytes + 4}`; // 声明得比实际多 4 字节
  } else {
    lengthEntry = `/Length ${contentBytes}`;
  }
  // 4 号是内容流；上面按顺序写了 1–3、5，这里把 4 号插回正确位置，6 号留在末尾。
  objects.splice(3, 0, `<< ${lengthEntry} >>\nstream\n${content}\nendstream`);

  const parts = ["%PDF-1.4\n"];
  const offsets = [];
  let size = Buffer.byteLength(parts[0], "latin1");
  for (let i = 0; i < objects.length; i++) {
    offsets.push(size);
    const chunk = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    parts.push(chunk);
    size += Buffer.byteLength(chunk, "latin1");
  }
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  const body = parts.join("");
  const xrefPos = Buffer.byteLength(body, "latin1");
  return Buffer.from(`${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`, "latin1");
}

function pageContentStream(doc) {
  return doc.context.lookup(doc.getPage(0).node.get(lib.PDFName.of("Contents")));
}

async function editAndCheck(label, lengthStyle) {
  const bytes = buildPdf(lengthStyle);
  const path = join(workspace, `${lengthStyle}.pdf`);
  writeFileSync(path, bytes);
  const before = await extractPdfBodyText(bytes, { maxPages: 10 });
  assert.equal(before.length, 1, `${label}：夹具应能被 pdf.js 解析出一页`);
  assert(before[0].text.includes(TEXT_MARKER), `${label}：夹具应带真实文字层`);

  const edited = await documentEdit({
    path,
    expectedSourceSha256: sha(bytes),
    operations: [{ op: "add_annotation", subtype: "Text", page: 1, rect: [120, 60, 200, 80], contents: "REVIEW_NOTE_ADDED" }],
  }, context);
  assert.equal(edited.ok, true, `${label}：加批注应成功`);
  assert.equal(sha(readFileSync(path)), sha(bytes), `${label}：源文件不得改动`);

  const output = readFileSync(edited.outputPath);
  const after = await extractPdfBodyText(output, { maxPages: 10 });
  assert.equal(after.length, before.length, `${label}：页数不变`);
  assert.equal(after[0].text, before[0].text, `${label}：第 1 页原文字层必须逐字一致`);
  const outDoc = await openPdfDocument(output, { maxPages: 10 });
  const annots = outDoc.getPage(0).node.Annots();
  assert.equal(annots.size(), 1, `${label}：输出应恰有 1 条新批注`);
  const annot = outDoc.context.lookup(annots.get(0));
  assert.equal(annot.get(lib.PDFName.of("Contents")).decodeText(), "REVIEW_NOTE_ADDED", `${label}：新批注内容应原样写入`);
  const stream = pageContentStream(outDoc);
  const savedLength = stream.dict.get(lib.PDFName.of("Length"));
  assert(savedLength instanceof lib.PDFNumber, `${label}：保存后 /Length 应是直写数字`);
  assert.equal(savedLength.asNumber(), stream.contents.length, `${label}：保存后 /Length 应等于实际字节数`);
}

try {
  await editAndCheck("直写 /Length", "direct");
  await editAndCheck("间接 /Length（真机失败场景）", "indirect");
  await editAndCheck("声明值写错的 /Length", "wrong");

  // 反向约束 1：真实改动内容流字节，这道门必须仍然报出差异。
  const doc1 = await openPdfDocument(buildPdf("indirect"), { maxPages: 10 });
  const fp1 = pdfPageContentFingerprints(doc1);
  const stream1 = pageContentStream(doc1);
  const mutated = Buffer.from(stream1.contents);
  mutated[mutated.length - 2] ^= 0x01;
  stream1.contents = mutated;
  assert.notDeepEqual(pdfPageContentFingerprints(doc1), fp1, "内容流字节变化必须反映到签名");

  // 反向约束 2：解码方式变了也必须报出差异。
  const doc2 = await openPdfDocument(buildPdf("direct"), { maxPages: 10 });
  const fp2 = pdfPageContentFingerprints(doc2);
  pageContentStream(doc2).dict.set(lib.PDFName.of("Filter"), lib.PDFName.of("DCTDecode"));
  assert.notDeepEqual(pdfPageContentFingerprints(doc2), fp2, "解码方式变化必须反映到签名");

  const leftovers = readdirSync(workspace).filter((n) => n.includes(".tmp") || n.startsWith("."));
  assert.deepEqual(leftovers, [], "成功后不得残留临时文件");
  console.log("ok：PDF /Length 写法差异不误拒 3 组 + 内容流/解码方式变化仍拦截 2 组，共 5 组检查通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
