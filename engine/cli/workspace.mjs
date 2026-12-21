// 当前工作区怎么认定（1.6.7）。cli_run、shell 函数、启动器、护栏四处都按这一个规矩：
// 工作区必须是 <App>/files/home/.zcode/workspace/ 下面正好一层的目录（default 或 ws-…）。
// 拿不到合法的工作区（没给、是 files/home、是 /、带 ..、不存在、经符号链接指到别处）就用默认工作区——
// 绝不把 files/home 整棵放出去（那里有配置和凭据）。
//
// 护栏（tools/native/cli-policy.h 的 zc_workspace_real）和启动器（ldlaunch.c 的 project_dir_shape_ok）里各有一份同样的判定：
// 那边按解析后的真实路径核，这边给 cli_run 算 cwd 用。规则一样，实现各是各的；测试（tools/test-cli.mjs）两边都钉。
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

export function workspaceRoot(appDir) {
  return join(appDir, "files", "home", ".zcode", "workspace");
}

export function defaultWorkspace(appDir) {
  return join(workspaceRoot(appDir), "default");
}

/**
 * [raw] 是不是一个合法的工作区。是就返回 { raw, dir }：
 *   raw 是原始字符串（项目依赖目录的哈希按归一化后的根算——/data/user/0 统一成 /data/data，
 *   和 shell 函数 zc_project_cache / project-deps.mjs / CMake 工具链一致），dir 是解析后的真实路径（工具的 cwd 用它）。不是就返回 null。
 */
export function resolveWorkspace(appDir, raw) {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  let root;
  let dir;
  try {
    root = realpathSync(workspaceRoot(appDir));
    dir = realpathSync(raw);
  } catch {
    return null;
  }
  if (dir === root || !dir.startsWith(`${root}/`)) return null;
  const leaf = dir.slice(root.length + 1);
  if (!leaf || leaf.includes("/") || leaf === "." || leaf === "..") return null;
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  return { raw, dir };
}

/** 拿不到合法的工作区就用默认工作区（没有就建一个）。 */
export function workspaceOrDefault(appDir, raw) {
  const found = resolveWorkspace(appDir, raw);
  if (found) return found;
  const dir = defaultWorkspace(appDir);
  mkdirSync(dir, { recursive: true });
  return { raw: dir, dir: realpathSync(dir) };
}
