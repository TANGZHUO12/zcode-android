import { lstatSync, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  buildGuardNodeOptions,
  cleanExecArgvTokens,
  cleanNodeArgTokens,
  cleanNodeOptionsEnv,
} from "./env-rules.mjs";

export const TARGET_EXTENSIONS = Object.freeze([".js", ".cjs", ".mjs"]);

const SAFE_BASE_ENV_KEYS = Object.freeze([
  "HOME", "PATH", "TMPDIR", "TZ", "LANG", "LC_ALL", "ANDROID_ROOT", "ANDROID_DATA",
]);

function hasControl(value) {
  return /[\u0000-\u001f\u007f]/.test(value);
}

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function realDirIfExists(path) {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    const real = realpathSync(path);
    if (!lstatSync(real).isDirectory()) return null;
    return real;
  } catch {
    return null;
  }
}

function realFileIfInside(nativeDirReal, filePath) {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const real = realpathSync(filePath);
    if (!inside(nativeDirReal, real)) return null;
    return real;
  } catch {
    return null;
  }
}

export function isTargetScriptExtension(filePath) {
  return typeof filePath === "string" && TARGET_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

/**
 * 目标 LD_PRELOAD：nativeDir/libzcjshard.so（存在时）在最前，接原生护栏 libzcguard.so（存在且未禁用时）。
 * 不继承调用方的 LD_PRELOAD。返回 { preload, shardIncluded, guardIncluded }。
 */
export function buildTargetLdPreload({ nativeDir, nativeGuard = true } = {}) {
  if (typeof nativeDir !== "string" || !nativeDir) return { preload: "", shardIncluded: false, guardIncluded: false };
  const nativeDirReal = realDirIfExists(nativeDir) || realpathSyncOrSelf(nativeDir);
  const list = [];
  const shard = realFileIfInside(nativeDirReal, join(nativeDirReal, "libzcjshard.so"));
  if (shard) list.push(shard);
  let guardIncluded = false;
  if (nativeGuard !== false) {
    const guard = realFileIfInside(nativeDirReal, join(nativeDirReal, "libzcguard.so"));
    if (guard) {
      list.push(guard);
      guardIncluded = true;
    }
  }
  return {
    preload: list.join(":"),
    shardIncluded: Boolean(shard),
    guardIncluded,
  };
}

function realpathSyncOrSelf(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/**
 * 目标环境从零白名单：不带引擎 access token / CLI admin / debug broker / 桥 token / 代理密码。
 * NODE_OPTIONS 固定只含 file-guard.cjs、android-env.cjs 护栏预载和明确允许的运行时项。
 * NODE_PATH 只注入 realpath 核验的引擎自带 office node_modules。
 */
export function buildTargetEnv({
  engineDir,
  nativeDir,
  nodeBin,
  workspaceReal,
  baseEnv = process.env,
  runtimeNodeOptions = [],
  nativeGuard = true,
} = {}) {
  if (typeof engineDir !== "string" || !isAbsolute(engineDir)) throw new Error("engineDir 必须是绝对路径");
  if (typeof nodeBin !== "string" || !isAbsolute(nodeBin)) throw new Error("nodeBin（libdshnode.so 或测试 node 路径）必须是绝对路径");
  const engineReal = realpathSyncOrSelf(engineDir);
  const env = {};

  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = baseEnv ? baseEnv[key] : undefined;
    if (typeof val === "string" && val.length > 0 && !hasControl(val)) env[key] = val;
  }
  if (!env.PATH) env.PATH = process.platform === "darwin" ? process.env.PATH || "/usr/bin:/bin" : "/system/bin:/system/xbin";

  env.ZCODE_ENGINE_DIR = engineReal;
  if (typeof workspaceReal === "string" && isAbsolute(workspaceReal)) env.ZCODE_JS_WS = workspaceReal;
  env.ZCODE_NODE_BIN = resolve(nodeBin);
  if (typeof nativeDir === "string" && nativeDir) env.ZCODE_NATIVE_DIR = realpathSyncOrSelf(nativeDir);

  // 文件护栏作用域参数（非秘密）：appDir 与 scope 供 file-guard.cjs 计算白名单与秘密目录。
  const baseAppDir = baseEnv && typeof baseEnv.ZCODE_P26_APP_DIR === "string" ? baseEnv.ZCODE_P26_APP_DIR : "";
  if (baseAppDir && isAbsolute(baseAppDir) && !hasControl(baseAppDir)) env.ZCODE_P26_APP_DIR = baseAppDir;
  const scope = baseEnv && baseEnv.ZCODE_P26_FILE_SCOPE;
  env.ZCODE_P26_FILE_SCOPE = scope === "storage" || scope === "downloads" ? scope : "downloads";

  if (typeof baseEnv?.ZCODE_GUARD_RULES === "string" && baseEnv.ZCODE_GUARD_RULES.startsWith("/") && !hasControl(baseEnv.ZCODE_GUARD_RULES)) {
    env.ZCODE_GUARD_RULES = baseEnv.ZCODE_GUARD_RULES;
  }

  // LD_PRELOAD：libzcjshard.so 最前 + 原生护栏。
  const ld = buildTargetLdPreload({ nativeDir, nativeGuard });
  if (ld.preload) env.LD_PRELOAD = ld.preload;
  env.ZCODE_NATIVE_GUARD = ld.guardIncluded ? "1" : "0";

  // NODE_OPTIONS：只含两个护栏预载与明确允许的运行时项（不从 baseEnv.NODE_OPTIONS 继承 --inspect 等）。
  env.NODE_OPTIONS = buildGuardNodeOptions({ engineDir: engineReal, extraRuntimeOptions: runtimeNodeOptions });

  // NODE_PATH：只准注入 realpath 核验的引擎 office node_modules。
  const nodePathCandidates = [
    join(engineReal, "vendor", "office", "node_modules"),
    join(engineReal, "documents", "vendor", "office", "node_modules"),
  ];
  const nodePaths = [];
  for (const candidate of nodePathCandidates) {
    const real = realDirIfExists(candidate);
    if (real && inside(engineReal, real) && !nodePaths.includes(real)) nodePaths.push(real);
  }
  if (nodePaths.length > 0) env.NODE_PATH = nodePaths.join(delimiter);

  return env;
}

/**
 * 构造目标 spawn 参数与选项：
 * command = libdshnode.so（或测试传入的 nodeBin），argv = --disable-sigusr1 --import <bootstrap> -- <script> [args]。
 * detached:true、shell:false、stdio 第四根管道为 fd3（Worker 独占）。
 */
export function buildTargetLaunchSpec({
  engineDir,
  nativeDir,
  nodeBin,
  workspaceReal,
  targetScript,
  scriptArgs = [],
  cwd,
  baseEnv = process.env,
  runtimeNodeOptions = [],
  nativeGuard = true,
}) {
  if (typeof targetScript !== "string" || !isAbsolute(targetScript)) throw new Error("targetScript 必须是绝对真实路径");
  if (!Array.isArray(scriptArgs)) throw new Error("scriptArgs 必须是数组");
  const bootstrapPath = resolve(engineRealOrAbs(engineDir), "js", "bootstrap.mjs");
  const nodeCommand = resolve(nodeBin);
  // spawn 前再核一次固定 Node 参数段没有任何 --inspect*/--debug*（bootstrap 路径在 --import 后精确给出）。
  const nodeFixedArgs = cleanNodeArgTokens(["--disable-sigusr1", "--import", bootstrapPath], {});
  if (nodeFixedArgs.some((a) => a.startsWith("--inspect") || a.startsWith("--debug"))) {
    throw new Error("内部错误：固定启动参数含 inspect/debug");
  }
  const args = [...nodeFixedArgs, "--", targetScript, ...scriptArgs];
  const env = buildTargetEnv({ engineDir, nativeDir, nodeBin, workspaceReal, baseEnv, runtimeNodeOptions, nativeGuard });
  return {
    command: nodeCommand,
    args,
    options: {
      cwd: cwd || workspaceReal,
      env,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      detached: true,
      shell: false,
    },
  };
}

function engineRealOrAbs(dir) {
  if (typeof dir !== "string" || !isAbsolute(dir)) throw new Error("engineDir 必须是绝对路径");
  return realpathSyncOrSelf(dir);
}

export { cleanExecArgvTokens, cleanNodeOptionsEnv, cleanNodeArgTokens };
