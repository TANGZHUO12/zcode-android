import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep, dirname, extname } from "node:path";
import { resolveWorkspaceFile } from "../debug-target.mjs";
import { SUPPORTED, IMAGES } from "../documents/index.mjs";

const LINT_KINDS = new Set(["docx", "xlsx", "pptx"]);

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export function extOf(filePath) {
  return extname(filePath).slice(1).toLowerCase();
}

export function isImageExt(ext) {
  return IMAGES.has(ext);
}

export function isVerifySupportedExt(ext) {
  return SUPPORTED.includes(ext) && !IMAGES.has(ext);
}

export function sha256FileSync(filePath) {
  const fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("expectedOutput 不是普通文件");
    const hash = createHash("sha256");
    const chunkSize = 64 * 1024;
    const buf = Buffer.allocUnsafe(chunkSize);
    let remaining = st.size;
    while (remaining > 0) {
      const want = Math.min(chunkSize, remaining);
      const n = readSync(fd, buf, 0, want, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
      remaining -= n;
    }
    return hash.digest("hex");
  } finally {
    try { closeSync(fd); } catch { /* 已关闭 */ }
  }
}

function assertOutputRawPath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > 4096 || /[\u0000-\u001f\u007f]/.test(rawPath)) {
    throw new Error("expectedOutput 必须是 1–4096 字符且不含控制字符的路径");
  }
  if (rawPath.split(/[\\/]/).includes("..")) throw new Error("expectedOutput 路径不能包含 ..");
  if (rawPath.endsWith("/") || rawPath.endsWith("\\")) throw new Error("expectedOutput 必须是文件路径，不能是目录斜杠结尾");
}

function assertMissingFilePathInsideWorkspace(workspaceReal, candidateAbs) {
  if (candidateAbs === workspaceReal || !inside(workspaceReal, candidateAbs)) {
    throw new Error("expectedOutput 不在当前工作区内");
  }
  const rel = relative(workspaceReal, candidateAbs);
  const parts = rel.split(sep).filter(Boolean);
  // 逐级核验已存在的路径段：不得是软链；最近存在的祖先 realpath 必须仍在 workspaceReal 内。
  let cur = workspaceReal;
  let existingPrefix = workspaceReal;
  for (const part of parts) {
    cur = resolve(cur, part);
    let st;
    try { st = lstatSync(cur); } catch (error) {
      if (error && error.code === "ENOENT") break;
      throw new Error(`expectedOutput 路径段不可读：${error.message}`);
    }
    if (st.isSymbolicLink()) throw new Error("expectedOutput 路径不能经过符号链接");
    if (!st.isDirectory() && part !== parts[parts.length - 1]) throw new Error("expectedOutput 的父路径段不是目录");
    existingPrefix = cur;
  }
  const realExisting = realpathSync(existingPrefix);
  if (!inside(workspaceReal, realExisting)) throw new Error("expectedOutput 真实祖先越出工作区");
  if (relative(workspaceReal, realExisting) !== relative(workspaceReal, existingPrefix)) {
    throw new Error("expectedOutput 的祖先目录经过符号链接");
  }
}

/** 启动前/当前产物快照：存在的路径走 resolveWorkspaceFile（拒越界/软链）；不存在则记 exists:false 并严格核祖先。 */
export function snapshotExpectedOutput(workspace, rawPath) {
  assertOutputRawPath(rawPath);
  if (typeof workspace !== "string" || !workspace) throw new Error("工作区未配置");
  const workspaceRaw = resolve(workspace);
  const workspaceReal = realpathSync(workspaceRaw);
  const candidateAbs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceReal, rawPath);
  if (!inside(workspaceReal, candidateAbs) || candidateAbs === workspaceReal) {
    throw new Error("expectedOutput 必须位于当前工作区内");
  }
  let lstat = null;
  try { lstat = lstatSync(candidateAbs); } catch (error) {
    if (!error || error.code !== "ENOENT") throw new Error(`expectedOutput 不可读：${error && error.message}`);
  }
  if (lstat) {
    // 存在（含软链/目录）：统一交给 resolveWorkspaceFile 严格拒绝软链、越界与非普通文件。
    const real = resolveWorkspaceFile(workspaceReal, candidateAbs);
    if (lstat.isDirectory()) throw new Error("expectedOutput 不能是目录");
    const st = statSync(real);
    return {
      path: real,
      exists: true,
      size: st.size,
      mtimeMs: st.mtimeMs,
      sha256: sha256FileSync(real),
    };
  }
  assertMissingFilePathInsideWorkspace(workspaceReal, candidateAbs);
  return {
    path: candidateAbs,
    exists: false,
    size: 0,
    mtimeMs: null,
    sha256: null,
  };
}

/** 纯判定：只有目标自然退出 0、未被 stop、产物变化且为可校验非图片格式时才放行到子进程 lint/read。 */
export function evaluateVerifyGate({ baseline, current, exitState }) {
  const exitCode = exitState && typeof exitState.exitCode === "number" ? exitState.exitCode : null;
  const signal = (exitState && exitState.signal) || null;
  if (exitState && (exitState.stoppedByUser || exitState.closeReason === "user_stop")) {
    return {
      runCheck: false, verified: false, code: "stopped", changed: null,
      message: "目标已被 js_stop 或会话关闭终止，不给成功验证。",
    };
  }
  if (!exitState || exitState.state !== "exited") {
    return {
      runCheck: false, verified: false, code: "not_exited", changed: null,
      message: `目标尚未自然退出（当前状态 ${exitState?.state || "unknown"}）；只有自然退出码 0 才做产物验证。`,
    };
  }
  if (signal || exitCode !== 0) {
    return {
      runCheck: false, verified: false, code: "nonzero_exit", changed: null,
      message: `目标未以退出码 0 自然退出（exitCode=${exitCode}, signal=${signal || "无"}），不给成功验证。`,
    };
  }
  if (!current || !current.exists) {
    return {
      runCheck: false, verified: false, code: "output_missing", changed: false,
      message: "目标以退出码 0 结束，但 expectedOutput 仍不存在，不给成功验证。",
    };
  }
  const unchanged = Boolean(baseline) && baseline.exists === true
    && baseline.size === current.size
    && baseline.mtimeMs === current.mtimeMs
    && baseline.sha256 === current.sha256;
  if (unchanged) {
    return {
      runCheck: false, verified: false, code: "unchanged", stale: true, changed: false,
      message: "expectedOutput 与启动前基线完全一致（size/mtime/sha256 均未变化），判定为旧产物，不做成功验证。",
    };
  }
  const ext = extOf(current.path);
  if (isImageExt(ext)) {
    return {
      runCheck: false, verified: false, code: "image", image: true, stale: false, changed: true,
      message: "expectedOutput 是图片产物：js_verify 不解析图片内容，请改用 read_document 查看。",
    };
  }
  if (!isVerifySupportedExt(ext)) {
    return {
      runCheck: false, verified: false, code: "unsupported_type", stale: false, changed: true,
      message: `expectedOutput 是已变化的产物，但 .${ext || "未知"} 不在 documents 支持范围内（支持 ${SUPPORTED.filter((x) => !IMAGES.has(x)).join("/")}），不做成功验证。`,
    };
  }
  return {
    runCheck: true, code: "ready", changed: true, stale: false,
    useLint: LINT_KINDS.has(ext),
  };
}

/** 在独立短子进程里调用 documents/lint.mjs 与 index.mjs 纯函数（带墙钟超时杀整组）。 */
export function runDocVerifyChild({
  nodeBin,
  childScript,
  workspace,
  targetFile,
  timeoutMs = 15_000,
  spawnImpl = spawn,
}) {
  const cleanEnv = {};
  for (const k of ["PATH", "HOME", "TMPDIR", "TZ", "LANG", "LC_ALL"]) {
    if (typeof process.env[k] === "string" && process.env[k]) cleanEnv[k] = process.env[k];
  }
  return new Promise((resolvePromise) => {
    let settled = false;
    let child = null;
    let pgid = null;
    let out = Buffer.alloc(0);
    let err = Buffer.alloc(0);
    let overflow = false;
    let timer = null;
    const MAX_OUT = 512 * 1024;
    const MAX_ERR = 64 * 1024;

    const killGroup = () => {
      if (pgid) { try { process.kill(-pgid, "SIGKILL"); } catch { /* 组已不存在 */ } }
      try { child?.kill?.("SIGKILL"); } catch { /* 已退出 */ }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      killGroup();
      resolvePromise(result);
    };

    try {
      child = spawnImpl(nodeBin, [childScript, targetFile, workspace], {
        cwd: workspace,
        env: cleanEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        shell: false,
      });
    } catch (error) {
      finish({ ok: false, code: "spawn_failed", error: String(error && error.message || error) });
      return;
    }
    pgid = Number.isSafeInteger(child.pid) && child.pid > 1 ? child.pid : null;
    timer = setTimeout(() => {
      finish({ ok: false, code: "verify_timeout", error: `产物校验子进程超过 ${timeoutMs}ms 未完成，已回收` });
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      if (out.length < MAX_OUT) out = Buffer.concat([out, Buffer.from(chunk)]);
      else overflow = true;
    });
    child.stderr?.on("data", (chunk) => {
      if (err.length < MAX_ERR) err = Buffer.concat([err, Buffer.from(chunk)]);
    });
    child.on("error", (error) => {
      finish({ ok: false, code: "child_error", error: String(error && error.message || error) });
    });
    child.on("exit", (code, signal) => {
      if (overflow) {
        finish({ ok: false, code: "output_too_large", error: "校验子进程输出超过上限" });
        return;
      }
      const text = out.toString("utf8");
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      let parsed = null;
      for (let i = lines.length - 1; i >= 0 && !parsed; i -= 1) {
        try { parsed = JSON.parse(lines[i]); } catch { /* 尝试上一行 */ }
      }
      if (!parsed || typeof parsed !== "object") {
        finish({
          ok: false, code: "bad_child_reply", exitCode: code, signal,
          error: `校验子进程未返回有效 JSON（exit=${code}, signal=${signal || "无"}）：${err.toString("utf8").slice(-1000)}`,
        });
        return;
      }
      finish(parsed);
    });
  });
}

/** 汇总校验结果（纯函数，便于单测钉住 must=0 / must>0 的语义）。 */
export function combineVerifyOutcome(gate, baseInfo, childResult) {
  const shared = {
    verified: false,
    path: baseInfo.path,
    baseline: baseInfo.baseline,
    current: baseInfo.current,
  };
  if (!gate.runCheck) {
    return { ...shared, ...gate, code: gate.code };
  }
  if (!childResult || childResult.ok !== true) {
    return {
      ...shared,
      code: childResult?.code || "verify_failed",
      changed: true,
      stale: false,
      message: `产物已变化，但 documents 纯函数校验子进程失败：${childResult?.error || "未知错误"}`,
    };
  }
  const lint = childResult.lint || null;
  const mustCount = lint ? (Array.isArray(lint.must) ? lint.must.length : 0) : 0;
  const verified = mustCount === 0;
  return {
    ...shared,
    verified,
    code: verified ? "ok" : "lint_must_fix",
    changed: true,
    stale: false,
    message: verified
      ? `产物为新产物且验证通过（目标退出码 0，${lint ? `lint 无必须改问题` : "readDocument 解析成功"}）。`
      : `产物为新产物，但文档自检有 ${mustCount} 处「必须改」问题，判定未通过验证。`,
    lint,
    read: childResult.read ? { summary: childResult.read.summary, textPreview: childResult.read.textPreview } : null,
  };
}
