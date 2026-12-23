import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncExternalDebugHelpers } from "../engine/debug-helpers.mjs";
import { ENGINE_DIR, makeTempDir } from "./lib/debug-test-env.mjs";

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

test("debug-helpers 同步、幂等、0444 只读、防软链目录穿透且单个工具异常不影响另一个", () => {
  const base = makeTempDir("zc-debug-helpers-");
  const appDir = join(base, "app");
  const pyDir = join(appDir, "files", "cli", "python");
  const jdkDir = join(appDir, "files", "cli", "jdk");
  mkdirSync(pyDir, { recursive: true });
  mkdirSync(jdkDir, { recursive: true });

  const logs = [];
  const updated = syncExternalDebugHelpers({ appDir, engineDir: ENGINE_DIR, log: (m) => logs.push(m) });
  assert.equal(updated.length, 2);
  const pyTarget = join(pyDir, "zcode-debug", "driver.py");
  const jdkTarget = join(jdkDir, "zcode-debug", "jdb.jar");
  assert.equal(sha(pyTarget), sha(join(ENGINE_DIR, "cli/python-support/zcode-debug/driver.py")));
  assert.equal(sha(jdkTarget), sha(join(ENGINE_DIR, "cli/jdk-support/zcode-debug/jdb.jar")));
  assert.equal(lstatSync(pyTarget).mode & 0o777, 0o444);
  assert.deepEqual(syncExternalDebugHelpers({ appDir, engineDir: ENGINE_DIR }), []);

  // 人为破坏 python helper 内容为旧版（非软链普通文件）-> 只修 python，不改 jdk 的 mtime/内容。
  rmSync(pyTarget);
  writeFileSync(pyTarget, "old-version");
  const updated2 = syncExternalDebugHelpers({ appDir, engineDir: ENGINE_DIR });
  assert.deepEqual(updated2, ["python:zcode-debug/driver.py"]);

  // python 的 zcode-debug 目录被换成指向外部目录的软链：拒绝穿透写入，同时 jdk 仍正常补，外部目录不被写入。
  rmSync(join(pyDir, "zcode-debug"), { recursive: true, force: true });
  const outsideDir = join(base, "outside-dir");
  mkdirSync(outsideDir, { recursive: true });
  symlinkSync(outsideDir, join(pyDir, "zcode-debug"));
  rmSync(jdkTarget);
  const updated3 = syncExternalDebugHelpers({ appDir, engineDir: ENGINE_DIR, log: (m) => logs.push(m) });
  assert.deepEqual(updated3, ["jdk:zcode-debug/jdb.jar"], "python 软链异常不影响 jdk 补齐");
  assert.equal(existsSync(join(outsideDir, "driver.py")), false, "绝不写穿软链目录到外部路径");
  assert.ok(logs.some((line) => line.includes("python") && line.includes("软链")));

  // 目标文件本身是软链也拒绝覆盖其指向的外部文件。
  rmSync(jdkTarget, { force: true });
  const outsideFile = join(base, "outside.jar");
  writeFileSync(outsideFile, "sentinel");
  symlinkSync(outsideFile, jdkTarget);
  syncExternalDebugHelpers({ appDir, engineDir: ENGINE_DIR });
  assert.equal(readFileSync(outsideFile, "utf8"), "sentinel");
});
