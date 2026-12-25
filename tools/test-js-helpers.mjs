// test-js-* 共享测试辅助（纯辅助库，直接执行时不跑测试）。
import { mkdirSync, cpSync, readdirSync, realpathSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

export const REPO_ROOT = resolve(import.meta.dirname, "..");
export const SRC_ENGINE_DIR = join(REPO_ROOT, "engine");

export function makeTempRoot(prefix = "zcode-js-test-") {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let v = n;
  for (let b = 0; b < 8; b += 1) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
  return v >>> 0;
});
function crc32(buf) {
  let v = 0xffffffff;
  for (const b of buf) v = CRC_TABLE[(v ^ b) & 0xff] ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

export function makeZipBuffer(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const nb = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nb.length, 26);
    locals.push(local, nb, raw);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(raw.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nb.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nb);
    offset += 30 + nb.length + raw.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export function makeDocxBuffer(text) {
  return makeZipBuffer({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  });
}

/**
 * 生产同形测试引擎目录：<appDir>/files/engine（在文件护栏允许读取的 appDir 内，且属于 APP_PROTECTED_ROOTS files/engine）。
 * 复制真实的护栏预载与 engine/js/*.mjs，确保测试跑的是真实护栏预载 + 真实 bootstrap + 真实控制 Worker。
 */
export function createEngineFixture({ scratch = makeTempRoot(), includeGuards = true } = {}) {
  const appDir = join(scratch, "app");
  const engineDir = join(appDir, "files", "engine");
  const homeDir = join(appDir, "files", "home");
  const tmpDir = join(appDir, "tmp");
  mkdirSync(join(engineDir, "js"), { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  for (const f of readdirSync(join(SRC_ENGINE_DIR, "js"))) {
    if (f.endsWith(".mjs")) cpSync(join(SRC_ENGINE_DIR, "js", f), join(engineDir, "js", f));
  }
  if (includeGuards) {
    for (const f of ["file-guard.cjs", "android-env.cjs", "hardline.cjs", "guard-rules.cjs"]) {
      cpSync(join(SRC_ENGINE_DIR, f), join(engineDir, f));
    }
    mkdirSync(join(engineDir, "npm"), { recursive: true });
    cpSync(join(SRC_ENGINE_DIR, "npm/scan.mjs"), join(engineDir, "npm/scan.mjs"));
    cpSync(join(SRC_ENGINE_DIR, "npm/native-rules.json"), join(engineDir, "npm/native-rules.json"));
  } else {
    // 不带护栏逻辑的极简桩：仅为隔离纯调度测试的文件副作用，或测试自定义预载时仍可验环境形状。
    writeFileSync(join(engineDir, "file-guard.cjs"), "'use strict';\n");
    writeFileSync(join(engineDir, "android-env.cjs"), "'use strict';\n");
  }

  const createWorkspace = (name) => {
    const ws = join(homeDir, ".zcode", "workspace", name);
    mkdirSync(ws, { recursive: true });
    return realpathSync(ws);
  };
  const makeBaseEnv = (extra = {}) => ({
    ZCODE_ENGINE_DIR: engineDir,
    ZCODE_P26_APP_DIR: appDir,
    ZCODE_P26_FILE_SCOPE: "downloads",
    HOME: homeDir,
    TMPDIR: tmpDir,
    PATH: process.env.PATH || "/usr/bin:/bin",
    TZ: "Asia/Shanghai",
    LANG: "en_US.UTF-8",
    ...extra,
  });
  return { appDir, engineDir, homeDir, tmpDir, createWorkspace, makeBaseEnv, scratch };
}

export function isGroupAlive(pgid) {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitGroupGone(pgid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isGroupAlive(pgid)) return true;
    await sleep(25);
  }
  return !isGroupAlive(pgid);
}

export async function callOk(server, name, args = {}) {
  const r = await server.callTool(name, args);
  assert.equal(r.isError, false, `${name} 预期成功但失败：${r.text}`);
  return JSON.parse(r.text);
}

export async function callFail(server, name, args = {}) {
  const r = await server.callTool(name, args);
  assert.equal(r.isError, true, `${name} 预期失败但成功：${r.text}`);
  return r.text;
}
