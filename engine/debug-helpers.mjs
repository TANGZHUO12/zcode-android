import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MANAGED = [
  { tool: "python", source: "cli/python-support/zcode-debug/driver.py", target: "zcode-debug/driver.py" },
  { tool: "jdk", source: "cli/jdk-support/zcode-debug/jdb.jar", target: "zcode-debug/jdb.jar" },
];

function sha(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function realDirNoSymlink(path, what) {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${what}不是真实目录（拒绝软链）：${path}`);
  return path;
}

function ensureManagedSubdir(toolDir, relDir) {
  realDirNoSymlink(toolDir, "工具目录");
  let current = toolDir;
  for (const part of relDir.split("/").filter(Boolean)) {
    current = join(current, part);
    if (existsSync(current)) {
      realDirNoSymlink(current, "受管调试助手目录");
    } else {
      mkdirSync(current, { mode: 0o755 });
      realDirNoSymlink(current, "受管调试助手目录");
    }
  }
  return current;
}

function syncFile(source, target, relDir, toolDir) {
  const directory = ensureManagedSubdir(toolDir, relDir);
  const dest = join(directory, target.split("/").pop());
  if (existsSync(dest)) {
    const st = lstatSync(dest);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`受管调试助手不是普通文件（或软链）：${dest}`);
    if (sha(source) === sha(dest)) return false;
  }
  const temporary = join(directory, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(temporary, readFileSync(source), { mode: 0o444 });
    renameSync(temporary, dest);
  } finally {
    try { rmSync(temporary, { force: true }); } catch { /* 已改名 */ }
  }
  return true;
}

/** 引擎启动时给已安装的父工具补齐受管 helper；新安装则由 cli support 自动带上。只碰固定受管路径，不跟随软链。 */
export function syncExternalDebugHelpers({ appDir, engineDir, log = () => {} }) {
  const updated = [];
  const errors = [];
  if (typeof appDir !== "string" || !appDir) return updated;
  for (const item of MANAGED) {
    try {
      const toolDir = join(appDir, "files", "cli", item.tool);
      if (!existsSync(toolDir)) continue;
      const source = join(engineDir, item.source);
      const target = join(toolDir, item.target);
      if (!existsSync(source) || lstatSync(source).isSymbolicLink()) {
        throw new Error(`缺少受控调试助手源文件或源文件是软链：${source}`);
      }
      const relDir = dirname(item.target).split(/[\\/]/).join("/");
      if (syncFile(source, target, relDir === "." ? "" : relDir, toolDir)) updated.push(`${item.tool}:${item.target}`);
    } catch (error) {
      // 一个工具的 helper 目录被放成软链/异常文件，不影响另一个工具补齐；也不替它写穿软链。
      const message = error && error.message ? error.message : String(error);
      errors.push({ tool: item.tool, error: message });
      log(`debug helper sync failed for ${item.tool}: ${message}`);
    }
  }
  if (updated.length) log(`debug helpers updated: ${updated.join(", ")}`);
  return updated;
}
