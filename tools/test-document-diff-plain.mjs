#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentDiff } from "../engine/documents/document-diff.mjs";

const scratch = mkdtempSync(join(tmpdir(), "zcode-diff-plain-"));
const appDir = join(scratch, "app");
const workspace = join(appDir, "files", "home", ".zcode", "workspace", "ws");
mkdirSync(workspace, { recursive: true });
const context = {
  workspaceHint: workspace,
  cwd: workspace,
  env: { ...process.env, ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "storage" },
};
const write = (name, text) => {
  const path = join(workspace, name);
  writeFileSync(path, text);
  return path;
};
const diff = (basePath, targetPath) => documentDiff({ basePath, targetPath, maxChars: 45_000 }, context);

try {
  const sameText = Array.from({ length: 450 }, (_, i) => `line-${i + 1}-same`).join("\n");
  const same = await diff(write("same-a.txt", sameText), write("same-b.txt", sameText));
  assert.equal(same.body.hunks.length, 0, "同内容不同文件名不能制造元信息伪差异");
  assert.equal(same.degraded, false);

  const baseLines = Array.from({ length: 450 }, (_, i) => `line-${i + 1}-same`);
  const targetLines = [...baseLines];
  baseLines[400] = "line-401-old";
  targetLines[400] = "line-401-new";
  const after400 = await diff(write("old-a.txt", baseLines.join("\n")), write("new-b.txt", targetLines.join("\n")));
  const serialized401 = JSON.stringify(after400.body.hunks);
  assert.match(serialized401, /line-401-old/, "第 401 行的旧值必须进入 diff");
  assert.match(serialized401, /line-401-new/, "第 401 行的新值必须进入 diff");
  assert(!serialized401.includes("old-a.txt") && !serialized401.includes("new-b.txt"), "文件名不能混进正文差异");

  const longBase = Array.from({ length: 24_000 }, (_, i) => `row-${i}-same`).join("\n");
  const longTarget = longBase.replace("row-23000-same", "row-23000-changed");
  assert(longBase.length > 200 * 1024, "夹具必须超过旧 read_document 的字符上限");
  const afterLimit = await diff(write("long-a.txt", longBase), write("long-b.txt", longTarget));
  assert.match(JSON.stringify(afterLimit.body.hunks), /row-23000-(same|changed)/, "20 万字符之后的差异不能被静默截掉");
  assert.equal(afterLimit.degraded, false, "4MiB 以内的完整文本不应误标 degraded");

  console.log("ok：3 组纯文本 diff 正文边界检查通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
