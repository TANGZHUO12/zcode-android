import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extractDebMember, patchRunpath, readLoadAligns } from "../engine/deps/termux-deb.mjs";
import { findCachedJdkDeb } from "./lib/debug-test-env.mjs";

export function verifyJdwp(deb, work) {
  if (readdirSync(work).length !== 0) throw new Error("解包目录必须是新建的空目录");
  const target = join(work, "libjdwp.so");
  extractDebMember(deb, "lib/libjdwp.so", target, join(work, "unpack"));
  const original = readFileSync(target);
  const patchedResult = patchRunpath(original, "$ORIGIN:$ORIGIN/server");
  const patched = patchedResult.data;
  const sha = (data) => createHash("sha256").update(data).digest("hex");
  const result = {
    bytes: original.length,
    memberSha256: sha(original),
    sha256: sha(patched),
    loadAligns: readLoadAligns(original).map((value) => `0x${value.toString(16)}`),
  };
  const expected = {
    bytes: 254352,
    memberSha256: "176b2a2f43238d2854a2925a60d21a57301a4cb933116ec3a52fc2fbd25907e4",
    sha256: "fdfdfdb86f8eec6b5596e26875cf3ad856675583d585f4811b867b21cf70b6b5",
  };
  for (const key of Object.keys(expected)) {
    if (result[key] !== expected[key]) throw new Error(`${key} 不符：${result[key]} != ${expected[key]}`);
  }
  if (!result.loadAligns.every((value) => Number(value) >= 0x4000)) throw new Error(`LOAD 对齐不足 0x4000：${result.loadAligns.join(",")}`);
  return result;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("verify-jdwp.mjs")) {
  const deb = process.argv[2] || findCachedJdkDeb();
  if (!deb || !existsSync(deb)) {
    console.log("跳过：本机没有 openjdk-17 .deb 缓存（可用 node tools/verify-jdwp.mjs <deb> [空目录] 指定）");
    process.exit(0);
  }
  const ownWork = !process.argv[3];
  const work = process.argv[3] || mkdtempSync(join(tmpdir(), "zc-jdwp-verify-"));
  try {
    const result = verifyJdwp(deb, work);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (ownWork) rmSync(work, { recursive: true, force: true });
  }
}
