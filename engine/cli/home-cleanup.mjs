// 外置 CLI 工具「工具家里的旧依赖」一次性清理（1.7.5）。
//
// 口径：
//   - 只处理 registry 里已安装、且在 CATALOG 里的工具；白名单只含已知依赖/缓存目录。
//   - 启动时只把目标 rename 成同目录下的受控墓碑，并写 files/run/private/cli-home-cleanup.json（0600、原子写）；
//     真正删除在引擎起来后异步分批做；下次启动按 marker 里的 pending 续航。
//   - 绝不删 tmp、.ssh、.libtv、配置、NuGet.Config、Composer auth、Dart 凭据、R 配置/历史、SQLLine/Python 历史；
//     不删整个 .gradle / .local / .dotnet。
//   - 目标或祖先软链、普通文件冒充目录、其它类型一律跳过；删除遍历也不跟随软链。
//   - 任何异常只记日志：不能把清理失败带成引擎启动失败。
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { catalogEntry, readRegistry } from "./state.mjs";

export const CLEANUP_ID = 1;
const MARKER_PARTS = ["files", "run", "private", "cli-home-cleanup.json"];
const TOMB_PREFIX = `.zcode-cleanup-${CLEANUP_ID}-`;

/**
 * 保守白名单：只清「专用于依赖/下载缓存」的相对目录。
 * Dart 的 .pub-cache 单独做凭据/软链检查（见 selectDartTargets）。
 */
export const HOME_CLEANUP_WHITELIST = Object.freeze({
  r: ["library"],
  dart: [
    ".pub-cache/hosted",
    ".pub-cache/git",
    ".pub-cache/global_packages",
    ".pub-cache/bin",
    ".pub-cache/_temp",
    ".pub-cache/hosted-hashes",
  ],
  dotnet: [
    ".nuget/packages",
    ".local/share/NuGet/http-cache",
    ".local/share/NuGet/plugin-cache",
    ".templateengine",
  ],
  php: [".cache/composer", ".composer/cache"],
  jdk: [".gradle/caches", ".gradle/wrapper/dists", ".m2/repository"],
  python: [".cache/pip"],
  rust: [".cargo/registry", ".cargo/git"],
});

export function cleanupMarkerFile(appDir) {
  return join(appDir, ...MARKER_PARTS);
}

function safeRealDir(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** 逐级 lstat：files / cli-home / 工具名 每一级都必须真实目录且不是软链。 */
function safeHomeDir(appDir, tool) {
  if (typeof tool !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tool)) return null;
  let root;
  try {
    root = realpathSync(appDir);
  } catch {
    return null;
  }
  let current = root;
  for (const part of ["files", "cli-home", tool]) {
    const next = join(current, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    current = next;
  }
  try {
    return realpathSync(current);
  } catch {
    return null;
  }
}

/**
 * 逐级检查 `home` 下的相对路径：返回 missing / dir / file / symlink / bad / error。
 * 中间级必须是真实目录；最后一级单独报告类型，调用方只接受 dir。
 */
function inspectUnder(home, rel) {
  const parts = String(rel ?? "").split("/");
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === "..")) return { state: "bad" };
  let current = home;
  for (let index = 0; index < parts.length; index += 1) {
    const next = join(current, parts[index]);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (error) {
      if (error && error.code === "ENOENT") return { state: "missing" };
      return { state: "error", error };
    }
    if (stat.isSymbolicLink()) return { state: "symlink" };
    const last = index === parts.length - 1;
    if (!last) {
      if (!stat.isDirectory()) return { state: "bad" };
      current = next;
      continue;
    }
    if (stat.isDirectory()) return { state: "dir", path: next };
    if (stat.isFile()) return { state: "file", path: next };
    return { state: "bad" };
  }
  return { state: "bad" };
}

function realUnderHome(home, target) {
  try {
    const real = realpathSync(target);
    return real === home || real.startsWith(`${home}/`);
  } catch {
    return false;
  }
}

function containsSymlink(path) {
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return true; // 读不了就按不安全处理（整棵跳过）。
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) return true;
    if (entry.isDirectory() && containsSymlink(join(path, entry.name))) return true;
  }
  return false;
}

function selectDartTargets(home) {
  const root = inspectUnder(home, ".pub-cache");
  if (root.state === "missing") return [];
  if (root.state !== "dir") return [];
  // 旧 Dart 2.15 之前的凭据在 .pub-cache/credentials.json：存在（包括软链）就整棵跳过。
  if (inspectUnder(home, ".pub-cache/credentials.json").state !== "missing") return [];
  // Dart 的 .pub-cache 子树里有任何软链：按要求整棵跳过，不 rename 也不删。
  if (containsSymlink(root.path)) return [];
  const targets = [];
  for (const rel of HOME_CLEANUP_WHITELIST.dart) {
    const inspected = inspectUnder(home, rel);
    if (inspected.state === "symlink") return []; // .pub-cache 里有软链：整棵跳过
    if (inspected.state !== "dir") continue;
    if (!realUnderHome(home, inspected.path)) continue;
    targets.push({ rel, target: inspected.path });
  }
  return targets;
}

function selectTargets(home, tool) {
  if (tool === "dart") return selectDartTargets(home);
  const targets = [];
  for (const rel of HOME_CLEANUP_WHITELIST[tool] ?? []) {
    const inspected = inspectUnder(home, rel);
    if (inspected.state !== "dir") continue;
    if (!realUnderHome(home, inspected.path)) continue;
    targets.push({ rel, target: inspected.path });
  }
  return targets;
}

function activeServeTools(appDir) {
  const tools = new Set();
  const file = join(appDir, "files", "run", "cli-serve.json");
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (entry && typeof entry.tool === "string" && entry.state !== "stopped") tools.add(entry.tool);
      }
    }
  } catch {
    // 没有登记文件 / 读不出来：按没有活跃服务处理。
  }
  return tools;
}

function readMarker(appDir) {
  const file = cleanupMarkerFile(appDir);
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeMarker(appDir, marker) {
  const file = cleanupMarkerFile(appDir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let fd = null;
  try {
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW || 0);
    fd = openSync(temporary, flags, 0o600);
    fchmodSync(fd, 0o600);
    writeFileSync(fd, `${JSON.stringify(marker, null, 2)}\n`, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temporary, file);
    chmodSync(file, 0o600);
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(temporary);
    } catch {
      // ignore
    }
    throw error;
  }
}

function safeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("\\") &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !/[\u0000-\u001f\u007f]/.test(part))
  );
}

function pendingSource(item) {
  return typeof item?.source === "string" ? item.source : item?.rel;
}

function safePendingItem(item) {
  return Boolean(
    item &&
      typeof item === "object" &&
      typeof item.tool === "string" &&
      safeRelativePath(pendingSource(item)) &&
      safeRelativePath(item.tomb) &&
      basename(item.tomb).startsWith(TOMB_PREFIX),
  );
}

/**
 * 启动阶段：只规划并 rename；不删除任何目录。
 * 返回 { renamed, pending, skipped, marker }。如果 marker 已经是 CLEANUP_ID 且有 pending，则只返回 pending，不再 plan 新目标。
 */
export function startHomeCleanup({ appDir, log = () => {}, isToolActive = () => false, now = Date.now() } = {}) {
  const result = { renamed: [], pending: [], skipped: [] };
  let root;
  try {
    root = realpathSync(appDir);
  } catch (error) {
    log(`cli home cleanup: cannot resolve app dir: ${error.message}`);
    return result;
  }
  const marker = readMarker(root);
  const done = Boolean(marker && Number(marker.cleanup) >= CLEANUP_ID);
  const existingPending = done && Array.isArray(marker.pending)
    ? marker.pending.filter(safePendingItem).map((item) => ({ ...item, source: pendingSource(item) }))
    : [];
  const deferred = new Set(done && Array.isArray(marker.deferred) ? marker.deferred.filter((tool) => typeof tool === "string") : []);
  if (done && existingPending.length === 0 && deferred.size === 0) {
    return result;
  }

  const registry = readRegistry(root);
  const active = activeServeTools(root);
  const planned = [];
  const stamp = String(now);
  let serial = 0;
  const tools = done ? [...deferred] : Object.keys(registry);
  for (const tool of tools) {
    if (!Object.prototype.hasOwnProperty.call(registry, tool) || !catalogEntry(tool)) {
      deferred.delete(tool);
      result.skipped.push({ tool, rel: "*", why: "not-installed-or-not-in-catalog" });
      continue;
    }
    if (active.has(tool) || isToolActive(tool)) {
      // 还在被 cli_serve 使用：这次不做，记在 deferred 里等下一次启动再试。
      if (HOME_CLEANUP_WHITELIST[tool]) deferred.add(tool);
      result.skipped.push({ tool, rel: "*", why: "active-serve" });
      continue;
    }
    deferred.delete(tool);
    const home = safeHomeDir(root, tool);
    if (!home) {
      result.skipped.push({ tool, rel: "*", why: "home-missing-or-unsafe" });
      continue;
    }
    for (const target of selectTargets(home, tool)) {
      const parent = dirname(target.target);
      let tombPath;
      for (;;) {
        serial += 1;
        tombPath = join(parent, `${TOMB_PREFIX}${stamp}-${serial}-${randomBytes(3).toString("hex")}`);
        try {
          lstatSync(tombPath);
          continue;
        } catch (error) {
          if (error && error.code === "ENOENT") break;
          tombPath = null;
          break;
        }
      }
      if (!tombPath) {
        result.skipped.push({ tool, rel: target.rel, why: "tomb-name-unavailable" });
        continue;
      }
      planned.push({
        tool,
        rel: target.rel,
        source: relative(home, target.target).split("\\").join("/"),
        tomb: relative(home, tombPath).split("\\").join("/"),
      });
    }
  }
  const deferredList = [...deferred];
  if (planned.length === 0) {
    try {
      writeMarker(root, {
        cleanup: CLEANUP_ID,
        startedAt: new Date(now).toISOString(),
        pending: existingPending,
        deferred: deferredList,
        done: [],
      });
    } catch (error) {
      log(`cli home cleanup: cannot write marker: ${error.message}`);
    }
    result.pending = existingPending;
    result.deferred = deferredList;
    return result;
  }

  // 先写 marker 再 rename：进程在 rename 后被杀，下一次也能从 pending 找到墓碑；
  // source 和 tomb 都记进 marker，rename 前崩溃时 drain 还能就地把源再 rename 过去。
  const plannedPending = planned.map(({ tool, rel, source, tomb }) => ({ tool, rel, source, tomb }));
  try {
    writeMarker(root, {
      cleanup: CLEANUP_ID,
      startedAt: new Date(now).toISOString(),
      pending: [...existingPending, ...plannedPending],
      deferred: deferredList,
      done: [],
    });
  } catch (error) {
    log(`cli home cleanup: cannot write marker before rename: ${error.message}`);
    return result;
  }
  const remaining = [...existingPending];
  for (const item of planned) {
    const home = safeHomeDir(root, item.tool);
    if (!home) {
      result.skipped.push({ tool: item.tool, rel: item.rel, why: "home-missing-or-unsafe" });
      remaining.push({ tool: item.tool, rel: item.rel, source: item.source, tomb: item.tomb });
      continue;
    }
    const source = join(home, item.source);
    const tomb = join(home, item.tomb);
    let stat;
    try {
      stat = lstatSync(source);
    } catch (error) {
      if (error && error.code === "ENOENT") {
        result.skipped.push({ tool: item.tool, rel: item.rel, why: "source-missing" });
        continue;
      }
      result.skipped.push({ tool: item.tool, rel: item.rel, why: `rename-failed: ${error.message}` });
      remaining.push({ tool: item.tool, rel: item.rel, source: item.source, tomb: item.tomb });
      log(`cli home cleanup: cannot inspect ${item.tool}/${item.rel}: ${error.message}`);
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      result.skipped.push({ tool: item.tool, rel: item.rel, why: "not-real-dir" });
      continue;
    }
    if (!realUnderHome(home, source) || !realUnderHome(home, dirname(tomb))) {
      result.skipped.push({ tool: item.tool, rel: item.rel, why: "boundary" });
      continue;
    }
    try {
      renameSync(source, tomb);
    } catch (error) {
      result.skipped.push({ tool: item.tool, rel: item.rel, why: `rename-failed: ${error.message}` });
      remaining.push({ tool: item.tool, rel: item.rel, source: item.source, tomb: item.tomb });
      log(`cli home cleanup: cannot rename ${item.tool}/${item.rel}: ${error.message}`);
      continue;
    }
    result.renamed.push({ tool: item.tool, rel: item.rel, tomb: item.tomb });
    remaining.push({ tool: item.tool, rel: item.rel, source: item.source, tomb: item.tomb });
  }
  result.pending = remaining;
  result.deferred = deferredList;
  try {
    writeMarker(root, {
      cleanup: CLEANUP_ID,
      startedAt: new Date(now).toISOString(),
      pending: remaining,
      deferred: deferredList,
      done: [],
    });
  } catch (error) {
    log(`cli home cleanup: cannot update marker: ${error.message}`);
  }
  return result;
}

async function removeTree(path) {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (error && error.code === "ENOENT") return { ok: true, bytes: 0 };
    throw error;
  }
  if (stat.isSymbolicLink()) return { ok: false, bytes: 0, why: "symlink" };
  if (stat.isDirectory()) {
    let ok = true;
    let bytes = 0;
    let names = [];
    try {
      names = await readdir(path);
    } catch (error) {
      if (error && error.code === "ENOENT") return { ok: true, bytes: 0 };
      throw error;
    }
    for (const name of names) {
      const result = await removeTree(join(path, name));
      bytes += result.bytes;
      if (!result.ok) ok = false;
    }
    if (ok) {
      try {
        await rmdir(path);
      } catch (error) {
        if (!error || error.code !== "ENOENT") throw error;
      }
    }
    return { ok, bytes };
  }
  if (stat.isFile()) {
    const bytes = stat.size;
    try {
      await unlink(path);
    } catch (error) {
      if (error && (error.code === "EACCES" || error.code === "EPERM")) {
        await chmod(path, 0o600);
        await unlink(path);
      } else if (error && error.code === "ENOENT") {
        return { ok: true, bytes: 0 };
      } else {
        throw error;
      }
    }
    return { ok: true, bytes };
  }
  return { ok: false, bytes: 0, why: "not-file-or-dir" };
}

/** 删除 marker 里的 pending 墓碑（异步、逐个；不跟随软链；失败只记日志并保留 pending）。 */
export async function drainHomeCleanup({ appDir, log = () => {}, isToolActive = () => false } = {}) {
  const result = { removed: [], failed: [], skipped: [], bytes: 0 };
  let root;
  try {
    root = realpathSync(appDir);
  } catch (error) {
    log(`cli home cleanup: cannot resolve app dir: ${error.message}`);
    return result;
  }
  const marker = readMarker(root);
  if (!marker || !Array.isArray(marker.pending) || marker.pending.length === 0) return result;
  const remaining = [];
  const done = Array.isArray(marker.done) ? [...marker.done].slice(-64) : [];
  const active = activeServeTools(root);
  for (const raw of marker.pending) {
    if (!safePendingItem(raw)) continue;
    const sourceRel = pendingSource(raw);
    const item = raw.source === sourceRel ? raw : { ...raw, source: sourceRel };
    if (active.has(item.tool) || isToolActive(item.tool)) {
      result.skipped.push({ tool: item.tool, rel: item.rel, why: "active-serve" });
      remaining.push(item);
      continue;
    }
    const home = safeHomeDir(root, item.tool);
    if (!home) {
      result.failed.push({ tool: item.tool, rel: item.rel, why: "home-missing-or-unsafe" });
      remaining.push(item);
      continue;
    }
    const inspected = inspectUnder(home, item.tomb);
    let tombPath = null;
    if (inspected.state === "dir" && realUnderHome(home, inspected.path)) {
      tombPath = inspected.path;
    } else if (inspected.state === "missing") {
      // 写 marker 后、rename 前/中崩溃：墓碑还不存在。源仍在就恢复 rename，源也没了才算完成。
      const sourceInspected = inspectUnder(home, sourceRel);
      if (sourceInspected.state === "missing") {
        done.push({ tool: item.tool, rel: item.rel, bytes: 0, at: new Date().toISOString() });
        continue;
      }
      const sameParent = dirname(sourceRel) === dirname(item.tomb);
      if (sourceInspected.state !== "dir" || !realUnderHome(home, sourceInspected.path) || !sameParent) {
        const why = sourceInspected.state === "dir" ? "source-boundary" : `source-${sourceInspected.state}`;
        result.failed.push({ tool: item.tool, rel: item.rel, why });
        remaining.push(item);
        log(`cli home cleanup: cannot recover ${item.tool}/${item.rel} (${why})`);
        continue;
      }
      const recoveredTomb = join(home, item.tomb);
      try {
        renameSync(sourceInspected.path, recoveredTomb);
        tombPath = recoveredTomb;
        log(`cli home cleanup: recovered ${item.tool}/${item.rel} -> ${item.tomb}`);
      } catch (error) {
        result.failed.push({ tool: item.tool, rel: item.rel, why: `recover-rename-failed: ${error.message}` });
        remaining.push(item);
        log(`cli home cleanup: cannot recover-rename ${item.tool}/${item.rel}: ${error.message}`);
        continue;
      }
    } else {
      result.failed.push({ tool: item.tool, rel: item.rel, why: `tomb-${inspected.state}` });
      remaining.push(item);
      continue;
    }
    try {
      const removed = await removeTree(tombPath);
      if (!removed.ok) {
        result.failed.push({ tool: item.tool, rel: item.rel, why: removed.why || "incomplete" });
        remaining.push(item);
        log(`cli home cleanup: skipped part of ${item.tool}/${item.rel} (${removed.why || "incomplete"})`);
        continue;
      }
      result.removed.push({ tool: item.tool, rel: item.rel, bytes: removed.bytes });
      result.bytes += removed.bytes;
      done.push({ tool: item.tool, rel: item.rel, bytes: removed.bytes, at: new Date().toISOString() });
      log(`cli home cleanup: removed ${item.tool}/${item.rel} (${removed.bytes} bytes)`);
    } catch (error) {
      result.failed.push({ tool: item.tool, rel: item.rel, why: error.message });
      remaining.push(item);
      log(`cli home cleanup: cannot delete ${item.tool}/${item.rel}: ${error.message}`);
    }
  }
  try {
    writeMarker(root, { ...marker, cleanup: CLEANUP_ID, pending: remaining, done });
  } catch (error) {
    log(`cli home cleanup: cannot update marker after delete: ${error.message}`);
  }
  return result;
}

function scheduleDrain(appDir, log, isToolActive) {
  const run = () => {
    drainHomeCleanup({ appDir, log, isToolActive }).catch((error) => log(`cli home cleanup: drain failed: ${error.message}`));
  };
  // 不阻塞启动；引擎进程还活着就在后面分批跑。进程提前退出时 marker 里的 pending 会留到下次启动。
  const timer = setTimeout(run, 0);
  timer.unref?.();
}

/** main.mjs 的总入口：启动时 rename，随后异步删除。永远不抛错。 */
export async function cleanupLegacyCliHomes({
  appDir,
  log = () => {},
  isToolActive = () => false,
  now = Date.now(),
  background = true,
} = {}) {
  if (!appDir) return { renamed: [], pending: [], skipped: [] };
  let result;
  try {
    result = startHomeCleanup({ appDir, log, isToolActive, now });
  } catch (error) {
    log(`cli home cleanup: startup failed: ${error.message}`);
    return { renamed: [], pending: [], skipped: [] };
  }
  if (result.pending.length === 0) return result;
  if (background) {
    scheduleDrain(appDir, log, isToolActive);
  } else {
    try {
      const drained = await drainHomeCleanup({ appDir, log, isToolActive });
      result.drained = drained;
      const after = readMarker(realpathSync(appDir));
      result.pending = Array.isArray(after?.pending) ? after.pending : [];
    } catch (error) {
      log(`cli home cleanup: drain failed: ${error.message}`);
    }
  }
  return result;
}
