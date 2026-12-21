// 「每个项目自己的工具缓存」放哪里（1.5.9）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 zc_project_cache 这个 shell 函数写进 ~/.zcode/project-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 用户 2026-12-08 定：所有工具都一致起来——Go、Rust 这些工具的缓存（下载的依赖、编译的中间结果）和每个项目自己的
// node_modules 一样是**项目级**的，清理统一在「设置 → 项目管理」，一个项目一个清理按钮。
// 但不放进项目文件夹：那会在项目里多出几千个缓存文件，模型的搜索和文件列表都会被刷屏（要屏蔽得改上游代码）。
// 所以放在 ~/.zcode/projects/<名字>/ 下面，一个项目一个子目录，里面放一个 project 文件记着它属于哪个项目
// （界面那边的「项目管理」按这个文件把缓存对回各个项目，项目删掉之后留下的也靠它认出来）。
//
// 当前是哪个项目：看 ZCODE_PROJECT_DIR。上游给模型的每条命令都设了它（工作区根目录，不随 cd 变）；界面里的终端也照给
// （engine/terminal-gateway.mjs）。没有这个变量时（比如用户自己起的 shell）就用当前目录。
// 安卓上 /data/user/0/<包名> 和 /data/data/<包名> 是同一处，哈希和 project 标记统一把前者归一成后者
// （和 zcode-toolchain.cmake / zcode-project-env.c / ProjectCaches.kt 一致）。
// 用这个函数的工具：go（go-tools.mjs）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-project-tools";

/** 项目根目录归一化：把安卓的 /data/user/0 别名写成 /data/data（只改确定的别名，其它路径原样）。 */
export function normalizeProjectRoot(root) {
  const value = String(root);
  if (value === "/data/user/0") return "/data/data";
  if (value.startsWith("/data/user/0/")) return "/data/data" + value.slice("/data/user/0".length);
  return value;
}

/** 写进 ~/.zcode/project-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。当前项目的工具缓存放在哪。不要手改。",
  "#",
  "# 每个项目的工具缓存（Go、Rust 下载的依赖、编译的中间结果）和这个项目自己的 node_modules 一样是项目级的，",
  "# 清理在「设置 → 项目管理」。但不放进项目文件夹（会在项目里多出几千个缓存文件，刷屏搜索和文件列表），",
  "# 而是放在 ~/.zcode/projects/<名字>/ 下面。名字按项目根目录算；子目录里的 project 文件记着它属于哪个项目。",
  "# 项目根目录取 ZCODE_PROJECT_DIR（工作区的根，不随 cd 变）；没有它就用当前目录。",
  "# /data/user/0/<包名> 与 /data/data/<包名> 是同一处：哈希和 project 标记统一用 /data/data 写法。",
  "# 输出：这个项目的缓存目录（绝对路径）。失败时返回非 0。",
  "zc_project_cache() {",
  '  local root="${ZCODE_PROJECT_DIR:-$PWD}"',
  '  case "$root" in',
  '    /data/user/0) root="/data/data" ;;',
  '    /data/user/0/*) root="/data/data/${root#/data/user/0/}" ;;',
  "  esac",
  '  local dir="$HOME/.zcode/projects/$(printf \'%s\' "$root" | sha256sum | cut -c1-16)"',
  '  mkdir -p "$dir" || return 1',
  "  # 只在内容不一样时才写，免得每次调用都动这个文件的时间。",
  '  if [ "$(cat "$dir/project" 2>/dev/null)" != "$root" ]; then printf \'%s\\n\' "$root" > "$dir/project" || return 1; fi',
  '  printf \'%s\\n\' "$dir"',
  "}",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "project-tools.sh");
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让 go、cargo 这些命令知道当前项目的缓存放哪；删掉这一段它们就没法按项目分缓存）",
    ['if [ -f "$HOME/.zcode/project-tools.sh" ]; then . "$HOME/.zcode/project-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。失败只记日志。返回各步的结果（给验证脚本用）。
 */
export function prepareProjectTools({ home, log = () => {}, env = process.env }) {
  const result = { functions: null };
  try {
    result.functions = installShellFunctions(home);
    log(`project tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`project tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
