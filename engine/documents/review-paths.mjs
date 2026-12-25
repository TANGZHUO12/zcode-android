// document_review / document_diff / document_edit 共用的路径判定（path-judge 唯一规则 + 工作区边界 + 文件身份核验）。
// 不自抄 file-guard 的秘密/受保护名单：一律 borrowPathRules + judgeLocalPath，再叠加编辑器自己的写根与 App 配置/缓存禁区。

import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { borrowPathRules, judgeLocalPath } from "../path-judge.mjs";
import { LIMITS } from "./limits.mjs";

export const REVIEW_FORMATS = Object.freeze(["docx", "xlsx", "pptx", "odt", "pdf"]);
const LEGACY_EXTENSIONS = new Set(["doc", "xls", "ppt"]);
const MACRO_EXTENSIONS = new Set(["docm", "xlsm", "pptm", "dotm", "xltm", "potm", "docb"]);

export const O_NOFOLLOW_FLAG = constants.O_NOFOLLOW || 0;

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function insidePath(root, target) {
  if (typeof root !== "string" || typeof target !== "string" || !root || !target) return false;
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function cleanPathArg(value, label) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || /[\0-\x1f\x7f]/.test(value)) {
    throw new Error(`${label}要是没有控制字符、首尾空白的非空字符串`);
  }
  if (value.split("/").includes("..")) throw new Error(`${label}不能含 .. 路径段：${value}`);
  return value;
}

export function getBorrowedRules({ env = process.env, engineDir = resolve(import.meta.dirname, ".."), rules = null, scope = null } = {}) {
  if (rules) {
    return { rules, scope: scope || rules.scope || env.ZCODE_P26_FILE_SCOPE || "downloads" };
  }
  const borrowed = borrowPathRules({ engineDir, env });
  if (!borrowed.rules) throw new Error(`文件护栏没能给出判定依据${borrowed.error ? `（${borrowed.error}）` : ""}`);
  return borrowed;
}

export function resolveWorkspace({ workspaceHint = null, cwd = process.cwd(), rules }) {
  let processRoot;
  try {
    processRoot = rules.realPath(cwd);
  } catch (error) {
    throw new Error(`无法解析进程工作目录真实路径：${error.message}`);
  }
  let workspace = processRoot;
  if (workspaceHint !== undefined && workspaceHint !== null) {
    const hint = cleanPathArg(workspaceHint, "宿主工作目录");
    try {
      workspace = rules.realPath(hint);
    } catch (error) {
      throw new Error(`无法解析宿主工作目录真实路径：${error.message}`);
    }
    if (workspace !== processRoot && !insidePath(workspace, processRoot) && !insidePath(processRoot, workspace)) {
      throw new Error("宿主工作目录与文档服务进程工作目录不一致，拒绝处理");
    }
  }
  const st = statSync(workspace, { throwIfNoEntry: false });
  if (!st || !st.isDirectory()) throw new Error(`工作区不是现有目录：${workspace}`);
  if (rules.isProtected(workspace) || (typeof rules.isSecret === "function" && rules.isSecret(workspace))) {
    throw new Error("工作区落在受保护或秘密目录内，拒绝处理");
  }
  return workspace;
}

export function readAllFromFd(fd, size) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("文件大小异常");
  const buf = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, buf, offset, size - offset, offset);
    if (n <= 0) throw new Error("读取文件时提前遇到 EOF（文件可能被并发截断）");
    offset += n;
  }
  // 再确认文件末尾没有多长出字节
  const extra = Buffer.alloc(1);
  const n = readSync(fd, extra, 0, 1, size);
  if (n > 0) throw new Error("读取期间文件被并发改写（变长了），放弃本次读取");
  return buf;
}

export function bigintStat(target, isFd = false) {
  const st = isFd ? fstatSync(target, { bigint: true }) : statSync(target, { bigint: true });
  return {
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeNs: st.mtimeNs,
    mode: st.mode,
    nlink: st.nlink,
    isFile: st.isFile(),
    isDirectory: st.isDirectory(),
  };
}

export function sameFileIdentity(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

export function assertDocumentExtension(filePath, { formats = REVIEW_FORMATS, allowPlain = false } = {}) {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (LEGACY_EXTENSIONS.has(ext)) throw new Error(`旧版 Office 格式 .${ext} 不支持，请先用 Office/WPS 另存为现代格式`);
  if (MACRO_EXTENSIONS.has(ext)) throw new Error(`带宏或模板宏格式 .${ext} 不支持，拒绝处理宏文档`);
  if (formats.includes(ext)) return ext;
  if (allowPlain && ["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "rtf", "epub"].includes(ext)) return ext;
  throw new Error(`不支持的文档格式 .${ext || "无扩展名"}（支持 ${formats.join(" / ")}）`);
}

/** 读路径：judgeLocalPath（读规则 + 秘密/受保护规则）→ O_NOFOLLOW 打开 → dev/ino/size/mtime 前后一致 → SHA-256。 */
export function judgeAndReadDocument(rawPath, { workspace, rules, scope, where = "文档路径", maxBytes = LIMITS.maxFileBytes, rejectSymlink = false, requireSingleLink = false, formats = REVIEW_FORMATS, allowPlain = false }) {
  const clean = cleanPathArg(rawPath, where);
  const candidate = normalize(isAbsolute(clean) ? clean : resolve(workspace, clean));
  const judged = judgeLocalPath({ rules, scope, value: candidate, writing: false, where, cwd: workspace });
  if (judged.problem) throw new Error(judged.problem);
  const real = judged.real;
  if (rules.isProtected(real) || (typeof rules.isSecret === "function" && rules.isSecret(real))) {
    throw new Error(`${where}「${candidate}」位于受保护或秘密目录，拒绝读取`);
  }
  assertDocumentExtension(real, { formats, allowPlain });

  const lstatCandidate = lstatSync(candidate, { throwIfNoEntry: false });
  if (!lstatCandidate) throw new Error(`文件不存在：${candidate}`);
  if (rejectSymlink && lstatCandidate.isSymbolicLink()) throw new Error(`${where}不能是符号链接（拒绝软链间接写）：${candidate}`);

  const fd = openSync(real, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  try {
    const stBefore = bigintStat(fd, true);
    if (!stBefore.isFile) throw new Error(`不是普通文件：${candidate}`);
    const stPathBefore = bigintStat(real, false);
    if (stBefore.dev !== stPathBefore.dev || stBefore.ino !== stPathBefore.ino) throw new Error("文件在打开期间被替换（inode 变化），拒绝读取");
    if (requireSingleLink && stBefore.nlink !== 1n) throw new Error(`文件有多个硬链接（链接数 ${stBefore.nlink}），硬链接异常拒绝编辑`);
    if (stBefore.size <= 0n) throw new Error(`文件是空的：${candidate}`);
    if (stBefore.size > BigInt(maxBytes)) throw new Error(`文件超过大小上限（${stBefore.size} > ${maxBytes} 字节）`);
    const bytes = readAllFromFd(fd, Number(stBefore.size));
    const stAfter = bigintStat(fd, true);
    if (!sameFileIdentity(stBefore, stAfter)) throw new Error("读取期间文件内容发生变化，拒绝使用本次快照");
    const stPathAfter = bigintStat(real, false);
    if (!sameFileIdentity(stAfter, stPathAfter)) throw new Error("读取期间文件路径被并发替换，拒绝使用本次快照");
    return {
      real,
      candidate,
      bytes,
      sha256: sha256Hex(bytes),
      identity: stBefore,
      format: extname(real).slice(1).toLowerCase(),
    };
  } finally {
    closeSync(fd);
  }
}

export function workspaceHintFromMeta(meta) {
  if (!meta || typeof meta !== "object") return null;
  const nested = meta["com.zcode/request-context"];
  const value = (nested && typeof nested === "object" ? nested.workspace_path : undefined) ?? meta.workspace_path;
  return typeof value === "string" ? value : null;
}

function safeRealPath(rules, path, fallback = path) {
  try { return rules.realPath(path); } catch { return fallback; }
}

function isForbiddenAppConfigOrCache(targetReal, { appDir, workspace, rules }) {
  if (rules.isProtected(targetReal) || (typeof rules.isSecret === "function" && rules.isSecret(targetReal))) return true;
  if (appDir && insidePath(appDir, targetReal)) {
    const fixedForbidden = ["cache", "code_cache", "shared_prefs", "databases", "files/engine", "files/run", "files/logs", "files/cli-home", "files/home/.cache", "files/home/.config"];
    for (const rel of fixedForbidden) {
      if (insidePath(join(appDir, rel), targetReal)) return true;
    }
    const zcodeHome = join(appDir, "files/home/.zcode");
    if (insidePath(zcodeHome, targetReal) && !insidePath(workspace, targetReal)) return true;
  }
  return false;
}

/** 编辑路径准备：源按读判 + 普通非软链 + nlink===1 + SHA 匹配；输出按写判 + 写根 + 拒绝已存在 + App 配置缓存禁区。 */
export function prepareEditorContext(args, { workspaceHint = null, cwd = process.cwd(), env = process.env, engineDir = resolve(import.meta.dirname, ".."), rules: injectedRules = null, scope: injectedScope = null } = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("document_edit 参数必须是对象");
  const sha = args.expectedSourceSha256;
  if (typeof sha !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha)) {
    throw new Error("expectedSourceSha256 必填，且必须是源文件的 64 位十六进制 SHA-256");
  }
  const { rules, scope } = getBorrowedRules({ env, engineDir, rules: injectedRules, scope: injectedScope });
  const workspace = resolveWorkspace({ workspaceHint, cwd, rules });
  const source = judgeAndReadDocument(args.path, {
    workspace, rules, scope, where: "源文档路径", rejectSymlink: true, requireSingleLink: true, formats: REVIEW_FORMATS,
  });
  if (source.sha256 !== sha.toLowerCase()) {
    throw new Error(`源文件 SHA-256（${source.sha256}）与 expectedSourceSha256 不一致，文件已被改动或指纹填错`);
  }
  const format = source.format;
  const stem = basename(source.real, extname(source.real));
  let outputCandidate;
  if (args.outputPath === undefined || args.outputPath === null || args.outputPath === "") {
    outputCandidate = join(workspace, `${stem}_reviewed.${format}`);
  } else {
    const cleanOut = cleanPathArg(args.outputPath, "outputPath");
    outputCandidate = normalize(isAbsolute(cleanOut) ? cleanOut : resolve(workspace, cleanOut));
  }
  if (extname(outputCandidate).toLowerCase() !== `.${format}`) {
    throw new Error(`outputPath 后缀必须与源格式一致（.${format}），不能改成其他格式或宏格式`);
  }
  const existing = lstatSync(outputCandidate, { throwIfNoEntry: false });
  if (existing) throw new Error(`outputPath 已存在，拒绝覆盖已有文件（本工具只另存新文件）：${outputCandidate}`);

  const judgedOut = judgeLocalPath({ rules, scope, value: outputCandidate, writing: true, where: "outputPath 输出路径", cwd: workspace });
  if (judgedOut.problem) throw new Error(judgedOut.problem);
  const projectedReal = judgedOut.real || safeRealPath(rules, outputCandidate, outputCandidate);
  if (projectedReal === source.real || (process.platform === "darwin" && projectedReal.toLowerCase() === source.real.toLowerCase())) {
    throw new Error("outputPath 与源文件是同一路径（含大小写别名），禁止原地覆盖");
  }

  const appDir = rules.appDir ? safeRealPath(rules, rules.appDir, rules.appDir) : (env.ZCODE_P26_APP_DIR ? safeRealPath(rules, env.ZCODE_P26_APP_DIR) : "");
  const packageName = appDir ? basename(appDir) : "";
  const downloads = rules.downloads ? safeRealPath(rules, rules.downloads, rules.downloads) : safeRealPath(rules, "/storage/emulated/0/Download");
  const fourDocRoots = [
    workspace,
    downloads,
    packageName ? safeRealPath(rules, `/storage/emulated/0/Android/data/${packageName}/files`) : "",
    packageName ? safeRealPath(rules, `/storage/emulated/0/Android/obb/${packageName}`) : "",
  ].filter(Boolean);
  const allowedRoots = [...new Set([workspace, ...fourDocRoots])];
  const matchingRoot = allowedRoots.filter((root) => insidePath(root, projectedReal)).sort((a, b) => b.length - a.length)[0];
  if (!matchingRoot) {
    throw new Error(`outputPath 不在编辑器允许的写根内（只允许当前工作区与既有文档根，优先工作区）：${outputCandidate}`);
  }
  if (isForbiddenAppConfigOrCache(projectedReal, { appDir, workspace, rules })) {
    throw new Error("outputPath 落在 App 配置/缓存/受保护目录内，拒绝写入");
  }

  // 输出父目录必须已存在且是目录；不为失败调用预建目录，避免留下空目录残留。
  const parentDir = dirname(outputCandidate);
  const parentStat = lstatSync(parentDir, { throwIfNoEntry: false });
  if (!parentStat || !statSync(parentDir).isDirectory()) {
    throw new Error(`outputPath 的父目录不存在或不是目录（请先在工作区内创建目录）：${parentDir}`);
  }
  const parentReal = safeRealPath(rules, parentDir, parentDir);
  if (!insidePath(matchingRoot, parentReal)) throw new Error("outputPath 父目录经符号链接解析后逃出允许的写根");

  return {
    rules,
    scope,
    workspace,
    allowedRoots,
    source: { ...source, path: source.real },
    output: { candidate: outputCandidate, parentDir, projectedReal },
    format,
    expectedSourceSha256: sha.toLowerCase(),
    pathContext: { rules, scope, workspace },
  };
}
