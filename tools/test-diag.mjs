#!/usr/bin/env node
// 诊断自检的控制文件只在秘密目录 files/run/private 里认；模型可写的 files/diag.flag 不得生效。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { runDiagnostics } = await import(pathToFileURL(join(process.cwd(), "engine", "diag.mjs")).href);
const root = mkdtempSync(join(tmpdir(), "zcode-diag-"));
const engineDir = join(root, "files", "engine", "test");
const privateDir = join(root, "files", "run", "private");
const logsDir = join(root, "files", "logs");
const marker = join(root, "模型不该能执行");
mkdirSync(engineDir, { recursive: true });
mkdirSync(privateDir, { recursive: true });
mkdirSync(logsDir, { recursive: true });

// 老位置即使在，也完全不看；这里故意放一条会留下文件的命令，验证它没有被执行。
writeFileSync(join(root, "files", "diag.flag"), JSON.stringify([`touch "${marker}"`]));
assert.equal(await runDiagnostics({ engineDir, nodeBin: process.execPath }), null);
assert.equal(existsSync(marker), false);
assert.equal(existsSync(join(logsDir, "diag.log")), false);

// 秘密目录里的空探针数组是合法输入：只写起止记录，不起任何子进程。
writeFileSync(join(privateDir, "diag.flag"), "[]\n");
const logPath = await runDiagnostics({ engineDir, nodeBin: process.execPath });
assert.equal(logPath, join(logsDir, "diag.log"));
const log = readFileSync(logPath, "utf8");
assert.ok(log.includes("==== 沙箱自检"));
assert.ok(log.includes("==== 自检结束 ===="));
assert.equal(existsSync(marker), false);

console.log("test-diag: 2 组通过（老位置拒绝、秘密目录空探针）");
