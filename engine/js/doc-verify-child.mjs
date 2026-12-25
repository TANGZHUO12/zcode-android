#!/usr/bin/env node
// js_verify 的独立短子进程入口：只在自然退出 0 且产物变化后由 doc-verify.mjs 拉起。
// 纯函数调用 documents/lint.mjs 的 lintDocument 与 documents/index.mjs 的 readDocument；图片只回提示、不读取。
import { extname } from "node:path";
import { lintDocument } from "../documents/lint.mjs";
import { readDocument, IMAGES } from "../documents/index.mjs";
import { resolveWorkspaceFile } from "../debug-target.mjs";

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function main() {
  const fileArg = process.argv[2];
  const workspace = process.argv[3];
  if (!fileArg || !workspace) {
    emit({ ok: false, code: "bad_args", error: "缺少文件路径或工作区参数" });
    return;
  }
  const file = resolveWorkspaceFile(workspace, fileArg);
  const ext = extname(file).slice(1).toLowerCase();
  if (IMAGES.has(ext)) {
    emit({ ok: true, lint: null, read: null, note: "图片请改用 read_document" });
    return;
  }

  let lint = null;
  if (ext === "docx" || ext === "xlsx" || ext === "pptx") {
    const report = lintDocument(file);
    lint = {
      kind: report.kind,
      must: report.must.slice(0, 100),
      should: report.should.slice(0, 100),
      checked: report.checked.slice(0, 100),
      text: String(report.text || "").slice(0, 12000),
    };
  }
  const read = await readDocument(file, { maxChars: 2000 });
  emit({
    ok: true,
    lint,
    read: {
      summary: String(read.text || "").split("\n")[0].slice(0, 300),
      textPreview: String(read.text || "").slice(0, 4000),
    },
  });
}

main().catch((error) => {
  emit({ ok: false, code: "doc_verify_exception", error: String(error && error.message || error).slice(0, 2000) });
  process.exitCode = 0;
});
