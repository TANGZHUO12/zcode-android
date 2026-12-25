#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteNewFile } from "../engine/documents/safe-write.mjs";
import { bigintStat, sha256Hex } from "../engine/documents/review-paths.mjs";
import { documentEditErrorAction } from "../engine/documents/errors.mjs";

const scratch = mkdtempSync(join(tmpdir(), "zcode-publish-boundary-"));
try {
  const sourcePath = join(scratch, "source.txt");
  const outputPath = join(scratch, "published.txt");
  const sourceBytes = Buffer.from("source");
  const outputBytes = Buffer.from("complete-output");
  writeFileSync(sourcePath, sourceBytes);
  let thrown = null;
  try {
    await atomicWriteNewFile({
      sourcePath,
      sourceIdentity: bigintStat(sourcePath, false),
      sourceSha256: sha256Hex(sourceBytes),
      expectedSourceSha256: sha256Hex(sourceBytes),
      outputPath,
      bytes: outputBytes,
      hooks: {
        afterPublish: async () => { throw new Error("injected post publish failure"); },
      },
    });
  } catch (error) {
    thrown = error;
  }
  assert(thrown, "发布后异常必须如实上抛");
  assert.equal(thrown.committed, true, "发布后异常必须带 committed=true");
  assert.equal(thrown.outputPath, outputPath);
  assert.equal(existsSync(outputPath), true);
  assert(readFileSync(outputPath).equals(outputBytes), "已发布文件不能被误删或写成半截");
  const action = documentEditErrorAction(thrown);
  assert.match(action, /已发布.*复核失败/);
  assert.match(action, /published\.txt/);
  assert(!action.includes("未发布半成品"), "已提交后不能谎报未发布");
  console.log("ok：发布后异常保留产物与 committed 语义，不误报未发布");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
