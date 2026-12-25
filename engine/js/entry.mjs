import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep, dirname } from "node:path";
import { resolveWorkspaceFile } from "../debug-target.mjs";
import { validateProgramArgs } from "../debug-runtime.mjs";
import { isTargetScriptExtension } from "./target-env.mjs";
import { isAllowedRuntimeNodeOption } from "./env-rules.mjs";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const SHELL_METACHARS = /[|;&<>`$]/;
const ALLOWED_PACKAGE_NODE_OPTIONS = new Set([
  "--enable-source-maps",
  "--no-warnings",
  "--trace-warnings",
]);
const MAX_PACKAGE_JSON_BYTES = 256 * 1024;

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function assertCleanPathString(value, what) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || CONTROL_CHARS.test(value)) {
    throw new Error(`${what}必须是长度 1–4096 的非空路径且不含控制字符`);
  }
}

function assertNoSymlinkSegments(baseReal, relParts, what) {
  let cur = baseReal;
  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") throw new Error(`${what}不能包含 ..`);
    cur = resolve(cur, part);
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) throw new Error(`${what}不能经过符号链接`);
  }
}

/** 工作区内真实目录核验（与 resolveWorkspaceFile 同样禁软链/越界，但用于目录）。 */
export function resolveWorkspaceDir(workspace, dirCandidate) {
  if (typeof workspace !== "string" || !workspace) throw new Error("工作区未配置");
  const workspaceRaw = resolve(workspace);
  const workspaceReal = realpathSync(workspaceRaw);
  if (!statSync(workspaceReal).isDirectory() || lstatSync(workspaceRaw).isSymbolicLink()) {
    throw new Error("工作区必须是真实目录");
  }
  assertCleanPathString(dirCandidate, "目录路径");
  const abs = isAbsolute(dirCandidate) ? resolve(dirCandidate) : resolve(workspaceReal, dirCandidate);
  if (dirCandidate.split(/[\\/]/).includes("..")) throw new Error("目录路径不能包含 ..");
  if (!inside(workspaceReal, abs)) throw new Error("目录不在当前工作区内");
  const rel = relative(workspaceReal, abs);
  assertNoSymlinkSegments(workspaceReal, rel ? rel.split(sep) : [], "目录路径");
  const real = realpathSync(abs);
  if (!inside(workspaceReal, real) || relative(workspaceReal, real) !== rel) {
    throw new Error("目录真实路径越出工作区或经过符号链接");
  }
  if (!lstatSync(real).isDirectory()) throw new Error("目录路径不是普通目录");
  return real;
}

/** 工作区内 .js/.cjs/.mjs 普通脚本核验（复用 resolveWorkspaceFile：拒越界、..、软链，再核 realpath 后缀）。 */
export function resolveJsWorkspaceScript(workspace, candidate, { baseDir } = {}) {
  assertCleanPathString(candidate, "脚本路径");
  const base = baseDir || realpathSync(resolve(workspace));
  const abs = isAbsolute(candidate) ? resolve(candidate) : resolve(base, candidate);
  const real = resolveWorkspaceFile(workspace, abs);
  if (!isTargetScriptExtension(real) || !isTargetScriptExtension(abs)) {
    throw new Error(`脚本后缀必须是 .js/.cjs/.mjs（收到 ${candidate}）`);
  }
  return real;
}

function isBinSegmentToken(token) {
  const parts = token.split(/[\\/]/);
  return parts.includes(".bin");
}

/**
 * 把 package.json scripts 的一条命令解析成「单个 node + 白名单 Node 选项 + 工作区脚本 + 字面量参数」。
 * 纯字符串解析：绝不经过 sh -c、pnpm、npm；拒绝管道、重定向、;、&&、$()、反引号、.bin、非白名单 Node 选项。
 */
export function parsePackageScriptCommand(commandText) {
  if (typeof commandText !== "string" || commandText.length === 0 || commandText.length > 4096) {
    throw new Error("package.json script 命令必须是 1–4096 字符的非空字符串");
  }
  if (CONTROL_CHARS.test(commandText)) throw new Error("script 命令不能包含换行或控制字符");
  if (SHELL_METACHARS.test(commandText)) {
    throw new Error("script 命令包含禁止的 shell 元字符（仅支持单个 node <工作区脚本>+字面量参数，禁止管道/重定向/;/&&/$/反引号）");
  }

  const tokens = [];
  let cur = "";
  let hasCur = false;
  let quote = null;
  for (let i = 0; i < commandText.length; i += 1) {
    const ch = commandText[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      hasCur = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        const next = commandText[i + 1];
        if (next === '"' || next === "\\") { cur += next; i += 1; } else { cur += ch; }
      } else {
        cur += ch;
      }
      hasCur = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (hasCur) { tokens.push(cur); cur = ""; hasCur = false; }
    } else if (ch === "'") {
      quote = "'";
      hasCur = true;
    } else if (ch === '"') {
      quote = '"';
      hasCur = true;
    } else if (ch === "\\") {
      const next = commandText[i + 1];
      if (next === undefined) throw new Error("script 命令末尾不能有孤立反斜杠");
      cur += next;
      i += 1;
      hasCur = true;
    } else if (ch === "(" || ch === ")" || ch === "#" || ch === "!") {
      throw new Error(`script 命令包含禁止的字符 ${JSON.stringify(ch)}`);
    } else {
      cur += ch;
      hasCur = true;
    }
  }
  if (quote !== null) throw new Error("script 命令存在未闭合引号");
  if (hasCur) tokens.push(cur);

  if (tokens.length < 2) throw new Error("script 命令必须是单个 node <工作区脚本> [参数...]");
  if (tokens[0] !== "node") {
    throw new Error(`script 命令只能以字面量 node 开头（收到 ${JSON.stringify(tokens[0])}，拒绝 sh -c / pnpm / .bin / 路径别名）`);
  }
  for (const tok of tokens) {
    if (tok.includes("\u0000")) throw new Error("参数不能包含 NUL");
    if (isBinSegmentToken(tok)) throw new Error(`拒绝 .bin 路径：${tok.slice(0, 128)}`);
  }

  const nodeOptions = [];
  let i = 1;
  for (; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok.startsWith("-")) break;
    if (tok === "--") throw new Error("script 命令中 node 后不允许 --，直接写 node <工作区脚本> [参数...]");
    let allowed = false;
    if (ALLOWED_PACKAGE_NODE_OPTIONS.has(tok)) allowed = true;
    else {
      const m = /^--max-old-space-size=(\d{2,5})$/.exec(tok);
      if (m) {
        const mb = Number(m[1]);
        if (mb >= 16 && mb <= 16384) allowed = true;
      }
    }
    if (!allowed) throw new Error(`script 命令含非白名单 Node 选项：${tok.slice(0, 128)}`);
    if (!nodeOptions.includes(tok)) nodeOptions.push(tok);
  }
  if (i >= tokens.length) throw new Error("script 命令缺少工作区脚本路径");
  const scriptToken = tokens[i];
  if (!scriptToken || scriptToken.startsWith("-")) throw new Error("script 命令缺少合法的工作区脚本路径");
  const scriptArgs = validateProgramArgs(tokens.slice(i + 1), { maxArgs: 64, maxArgLength: 4096 });
  return { nodeOptions, scriptToken, scriptArgs };
}

function assertPackageScriptName(packageScript) {
  if (typeof packageScript !== "string" || packageScript.length < 1 || packageScript.length > 128
    || !/^[A-Za-z0-9_.:-]+$/.test(packageScript)) {
    throw new Error("packageScript 只能包含字母、数字、下划线、点、冒号或短横线（1–128 字符）");
  }
  if (packageScript === "__proto__" || packageScript === "prototype" || packageScript === "constructor") {
    throw new Error("packageScript 不允许原型相关键名");
  }
}

/**
 * 只读解析 package.json 并解析成入口规格：
 * - Object.hasOwn 防原型键；phase 显式（main -> name，pre -> pre+name，post -> post+name，必须存在）；
 * - 在包目录直接 spawn 目标（cwd = 包目录），不经 pnpm/sh。
 */
export function resolvePackageScriptEntry({ workspace, packageScript, packageDir, phase, args = [] }) {
  assertPackageScriptName(packageScript);
  if (phase !== "main" && phase !== "pre" && phase !== "post") {
    throw new Error("使用 packageScript 时必须显式指定 phase（main / pre / post）");
  }
  const workspaceReal = realpathSync(resolve(workspace));
  const dirReal = packageDir !== undefined
    ? resolveWorkspaceDir(workspaceReal, packageDir)
    : workspaceReal;
  const packageJsonPath = resolveWorkspaceFile(workspaceReal, join(dirReal, "package.json"), ".json");
  const pkgDir = dirname(packageJsonPath);
  const st = lstatSync(packageJsonPath);
  if (st.size > MAX_PACKAGE_JSON_BYTES) throw new Error("package.json 过大（上限 256 KiB）");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  } catch {
    throw new Error("package.json 不是合法 JSON");
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) throw new Error("package.json 顶层必须是对象");
  const scripts = Object.hasOwn(pkg, "scripts") ? pkg.scripts : undefined;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) {
    throw new Error("package.json 缺少 scripts 对象");
  }
  const scriptKey = phase === "main" ? packageScript : `${phase}${packageScript}`;
  if (!Object.hasOwn(scripts, scriptKey)) {
    throw new Error(`package.json scripts 中不存在自有脚本 ${JSON.stringify(scriptKey)}（phase=${phase}）`);
  }
  const commandText = scripts[scriptKey];
  if (typeof commandText !== "string") throw new Error(`scripts.${scriptKey} 必须是字符串`);

  const parsed = parsePackageScriptCommand(commandText);
  const scriptReal = resolveJsWorkspaceScript(workspaceReal, parsed.scriptToken, { baseDir: pkgDir });
  const callArgs = validateProgramArgs(args || [], { maxArgs: 64, maxArgLength: 4096 });
  const combinedArgs = [...parsed.scriptArgs, ...callArgs];
  if (combinedArgs.length > 128) throw new Error("合并后的脚本参数不能超过 128 个");
  const runtimeNodeOptions = parsed.nodeOptions.filter((opt) => isAllowedRuntimeNodeOption(opt));
  return {
    kind: "packageScript",
    script: scriptReal,
    args: combinedArgs,
    cwd: pkgDir,
    packageDir: pkgDir,
    packageJsonPath,
    packageScript,
    scriptKey,
    phase,
    runtimeNodeOptions,
  };
}

/** 统一解析 js_start 入口：path 与 packageScript 必须二选一。只读校验，不执行任何命令。 */
export function resolveJsStartSpec({ workspace, path, packageScript, packageDir, phase, args = [] }) {
  const hasPath = path !== undefined;
  const hasPkg = packageScript !== undefined;
  if (hasPath === hasPkg) throw new Error("js_start 必须且只能提供 path 或 packageScript 之一");
  if (!Array.isArray(args)) throw new Error("args 必须是字符串数组");
  const workspaceReal = realpathSync(resolve(workspace));
  if (hasPath) {
    if (packageDir !== undefined || phase !== undefined) {
      throw new Error("直接 path 入口不接受 packageDir / phase 参数");
    }
    const script = resolveJsWorkspaceScript(workspaceReal, path, { baseDir: workspaceReal });
    const callArgs = validateProgramArgs(args, { maxArgs: 64, maxArgLength: 4096 });
    return {
      kind: "path",
      script,
      args: callArgs,
      cwd: workspaceReal,
      rawPath: path,
      runtimeNodeOptions: [],
    };
  }
  return resolvePackageScriptEntry({ workspace: workspaceReal, packageScript, packageDir, phase, args });
}
