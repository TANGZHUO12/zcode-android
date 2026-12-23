import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function cleanAbsPath(value, what) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || value.includes("\u0000")) {
    throw new Error(`${what}必须是合法的绝对路径`);
  }
  if (!isAbsolute(value) || value.split(/[\\/]/).includes("..")) {
    throw new Error(`${what}必须是绝对路径，且不能包含 ..`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${what}不能包含控制字符`);
  return resolve(value);
}

/** 逐级检查 base 到 target 相对路径的每一级都不是软链，且最后一级是普通文件/目录。 */
function assertNoSymlinkSegments(base, relParts, what) {
  let current = base;
  for (const part of relParts) {
    if (!part || part === "." || part === "..") throw new Error(`${what}路径含无效路径段`);
    current = resolve(current, part);
    const st = lstatSync(current);
    if (st.isSymbolicLink()) throw new Error(`${what}不能经过符号链接`);
  }
}

export function resolveWorkspaceFile(workspace, candidate, suffix) {
  const candidateRaw = cleanAbsPath(candidate, "目标路径");
  if (typeof workspace !== "string" || !workspace) throw new Error("工作区未配置");
  const workspaceRaw = resolve(workspace);
  const workspaceReal = realpathSync(workspaceRaw);
  if (!statSync(workspaceReal).isDirectory() || lstatSync(workspaceRaw).isSymbolicLink()) {
    throw new Error("工作区必须是真实目录");
  }
  const relToRaw = relative(workspaceRaw, candidateRaw);
  const insideRaw = inside(workspaceRaw, candidateRaw);
  const insideReal = inside(workspaceReal, candidateRaw);
  if (!insideRaw && !insideReal) throw new Error("目标不在当前工作区内");
  let relativeRaw;
  if (insideRaw) relativeRaw = relToRaw;
  else if (insideReal) relativeRaw = relative(workspaceReal, candidateRaw);
  else throw new Error("目标路径写法无法和当前工作区对应");
  const parts = relativeRaw.split(sep).filter(Boolean);
  assertNoSymlinkSegments(workspaceReal, parts, "目标路径");
  let candidateReal;
  try {
    candidateReal = realpathSync(candidateRaw);
  } catch {
    throw new Error("目标文件不存在或不可读");
  }
  if (!inside(workspaceReal, candidateReal)) throw new Error("目标真实路径越出当前工作区");
  const relReal = relative(workspaceReal, candidateReal);
  if (relativeRaw.split(sep).join("/") !== relReal.split(sep).join("/")) {
    throw new Error("目标路径不能经过符号链接");
  }
  const st = lstatSync(candidateReal);
  if (!st.isFile()) throw new Error(`目标必须是普通 ${suffix || ""} 文件`);
  if (suffix && !candidateReal.endsWith(suffix)) throw new Error(`目标文件后缀必须是 ${suffix}（收到 ${candidate}）`);
  return candidateReal;
}

export function resolveClassPathEntries(workspace, entries, dependencyRoots = []) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 128) {
    throw new Error("classpath 必须是 1–128 个路径组成的非空数组");
  }
  if (!Array.isArray(dependencyRoots)) throw new Error("依赖根配置无效");
  const workspaceReal = realpathSync(workspace);
  const roots = [workspaceReal];
  for (const root of dependencyRoots) {
    if (typeof root !== "string" || !isAbsolute(root)) continue;
    try {
      const realRoot = realpathSync(root);
      if (statSync(realRoot).isDirectory() && !roots.includes(realRoot)) roots.push(realRoot);
    } catch {
      // 不存在的可选依赖根跳过；下面会逐个核 classpath 条目是否落在允许的根内。
    }
  }
  return entries.map((entry) => {
    const raw = cleanAbsPath(entry, "classpath 条目");
    // 入口本身就不能是软链（realpath 后永远查不出软链，必须先 lstat 原路径）。
    let rawStat;
    try {
      rawStat = lstatSync(raw);
    } catch {
      throw new Error(`classpath 路径不存在：${raw}`);
    }
    if (rawStat.isSymbolicLink()) throw new Error(`classpath 条目不能是符号链接：${raw}`);
    const matchingRoots = roots.filter((root) => inside(root, raw));
    if (matchingRoots.length === 0) throw new Error(`classpath 越过工作区或当前项目允许的依赖根：${raw}`);
    let real;
    try {
      real = realpathSync(raw);
    } catch {
      throw new Error(`classpath 路径解析失败：${raw}`);
    }
    const realRoot = roots.filter((root) => inside(root, real)).sort((a, b) => b.length - a.length)[0];
    if (!realRoot) throw new Error(`classpath 真实路径越出允许根：${raw}`);
    // 从允许根到条目的每一级（含中间目录）都不能是软链，且相对写法与真实相对路径一致。
    const relRaw = relative(realRoot, raw);
    assertNoSymlinkSegments(realRoot, relRaw ? relRaw.split(sep) : [], "classpath 路径");
    if (relative(realRoot, real) !== relRaw) throw new Error(`classpath 条目不能经过符号链接：${raw}`);
    const st = lstatSync(real);
    if (!st.isDirectory() && !(st.isFile() && real.endsWith(".jar"))) {
      throw new Error("classpath 只允许真实目录或 .jar 文件，且不能是软链");
    }
    return real;
  });
}

export function mainClassFile(classPathEntries, mainClass) {
  if (typeof mainClass !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(mainClass)) {
    throw new Error("主类名不合法");
  }
  const relativeName = `${mainClass.replaceAll(".", sep)}.class`;
  const parts = relativeName.split(sep);
  const matches = [];
  for (const root of classPathEntries) {
    const rootReal = realpathSync(root);
    const rootStat = lstatSync(rootReal);
    if (!rootStat.isDirectory()) continue; // 主类必须在目录型 classpath 项下唯一存在
    let current = rootReal;
    let ok = true;
    for (let index = 0; index < parts.length; index++) {
      current = resolve(current, parts[index]);
      let st;
      try {
        st = lstatSync(current);
      } catch {
        ok = false;
        break;
      }
      if (st.isSymbolicLink()) {
        throw new Error(`主类路径不能经过符号链接：${current}`);
      }
      if (index < parts.length - 1 && !st.isDirectory()) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const real = realpathSync(current);
    if (!inside(rootReal, real) || relative(rootReal, current) !== relative(rootReal, real)) {
      throw new Error("主类 .class 真实路径不能经过符号链接或越出 classpath 根");
    }
    if (lstatSync(real).isFile()) matches.push(real);
  }
  if (matches.length !== 1) throw new Error(`主类 ${mainClass} 必须在 classpath 的目录项中恰好有一个 .class 文件（不能只放在 jar 里）`);
  return matches[0];
}
