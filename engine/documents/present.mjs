// 交付文件：只核对真实路径和文件类型，不读正文，也不创建、修改、复制、移动或删除文件。
// 当前工作区边界叠加在 file-guard 之上：即使用户开了「整个存储」，也不能把无关的私人文件交给卡片。
import { statSync } from "node:fs";
import { basename, extname, isAbsolute, resolve, sep } from "node:path";
import { borrowPathRules, judgeLocalPath } from "../path-judge.mjs";

export const MAX_PRESENT_FILES = 6;
export const PRESENT_FILE_EXTENSIONS = new Set([
  "docx", "xlsx", "pptx", "pdf",
  "png", "jpg", "jpeg", "gif", "webp", "svg",
  "mp4", "m4v", "mov", "webm", "mkv",
  "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus",
  "srt", "vtt", "md", "html", "htm", "txt", "csv", "json", "zip", "apk",
]);

function inside(root, target) {
  return target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function realDirectory(value, rules, label) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error(`${label}不是绝对路径，不能确定交付边界`);
  const real = rules.realPath(value);
  if (!statSync(real).isDirectory()) throw new Error(`${label}不是一个目录`);
  return real;
}

/**
 * 校验一组交付路径。workspaceHint 来自上游宿主每次调用写入的 _meta，不接受模型在 arguments 里自报工作区。
 * 模型 cd 到子目录时 hint 可能小于进程 cwd；只有 hint 等于 cwd 或位于 cwd 内才接受，边界仍是会话启动根 cwd。
 */
export function validatePresentFiles({ paths, workspaceHint, cwd = process.cwd(), env = process.env, engineDir = resolve(import.meta.dirname, "..") }) {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("paths 要是非空数组");
  if (paths.length > MAX_PRESENT_FILES) throw new Error(`一次最多交付 ${MAX_PRESENT_FILES} 个文件`);
  const borrowed = borrowPathRules({ engineDir, env });
  if (!borrowed.rules) throw new Error(`文件护栏没能给出判定依据${borrowed.error ? `（${borrowed.error}）` : ""}`);
  const rules = borrowed.rules;
  if (workspaceHint === undefined || workspaceHint === null) throw new Error("宿主没有给出本次调用的工作目录，拒绝猜测交付边界");
  // 边界只信宿主本次调用注入的目录；cwd 只用于交叉核对，绝不能因为它更宽就扩大可交付范围。
  const workspace = realDirectory(workspaceHint, rules, "宿主给出的工作目录");
  const processRoot = realDirectory(cwd, rules, "MCP 进程工作目录");
  if (workspace !== processRoot && !inside(processRoot, workspace)) {
    throw new Error("宿主工作目录与 MCP 进程工作目录不一致，拒绝交付");
  }

  const found = [];
  const seen = new Set();
  for (const raw of paths) {
    if (typeof raw !== "string" || raw.trim() === "" || raw !== raw.trim() || /[\0-\x1f\x7f]/.test(raw)) {
      throw new Error("每个 path 都要是没有控制字符、首尾空白的非空字符串");
    }
    if (raw.split("/").includes("..")) throw new Error(`路径不能带 ..：${raw}`);
    const candidate = isAbsolute(raw) ? raw : resolve(workspace, raw);
    // 先让 path-judge 检查原始绝对路径（含 /proc 链接），再由它返回 realpath；不能在检查前把 /proc 消掉。
    const judged = judgeLocalPath({
      rules,
      scope: borrowed.scope,
      value: candidate,
      writing: false,
      where: "要交付的文件",
      cwd: workspace,
    });
    if (judged.problem) throw new Error(judged.problem);
    const real = judged.real;
    if (!inside(workspace, real)) throw new Error(`文件不在当前工作区内：${raw}`);
    const info = statSync(real);
    if (!info.isFile()) throw new Error(`不是一个普通文件：${raw}`);
    const extension = extname(real).slice(1).toLowerCase();
    if (!PRESENT_FILE_EXTENSIONS.has(extension)) throw new Error(`这个后缀不能做成文件卡片：${raw}`);
    if (seen.has(real)) continue;
    seen.add(real);
    found.push({ path: real, name: basename(real), size: info.size, extension });
  }
  return found;
}
