// sqlite3 命令的启动准备（1.6.4）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 shell 函数写进 ~/.zcode/sql-tools.sh，再在 ~/.bashrc 里放一段带标记的引用（和 pnpm、zc 那几个函数同一个做法）。
//
// 函数最后落到 engine/sql-cli.mjs：用的是 App 自带 Node 里的 SQLite（node:sqlite），不另带程序，安装包不涨。
// 上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数，所以模型可以直接写
// `sqlite3 数据库.db "SELECT …"`、`sqlite3 数据库.db < 建表.sql`，和电脑上一样。
// 代价和别的函数一样：只在模型的命令里有，写进脚本文件就没有了——技能里写明脚本里怎么调用。
//
// 系统的 toybox 没有 sqlite3，所以这个函数不会遮住任何系统命令。
// 改完跑 node tools/test-sql-tools.cjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-sql-tools";

/** 写进 ~/.zcode/sql-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = `# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 SQLite：\`sqlite3 库.db "SQL"\`。不要手改。
#
# 为什么是函数、不是 PATH 里的命令：和 pnpm、zc 一样——安卓不让 App 执行自己数据目录里的文件，
# 所以由 App 自带的 node 解释执行（引擎目录里的 sql-cli.mjs，用的是 node 内置的 SQLite）。
# 写进脚本文件时函数就不在了，脚本里要用：node "$ZCODE_ENGINE_DIR/sql-cli.mjs" 库.db "SQL"
sqlite3() {
  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$ZCODE_ENGINE_DIR/sql-cli.mjs" ]; then
    echo "sqlite3：不在这个 App 的工具环境里（ZCODE_ENGINE_DIR 没有设置，或引擎没装好）" >&2
    return 127
  fi
  "\${ZCODE_NODE_BIN:-node}" "$ZCODE_ENGINE_DIR/sql-cli.mjs" "$@"
}
`;

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "sql-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能直接用 sqlite3 查数据库；删掉这一段就没有 sqlite3）",
    ['if [ -f "$HOME/.zcode/sql-tools.sh" ]; then . "$HOME/.zcode/sql-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。失败只记日志：装不了这个函数不该影响 ZCode 本身启动。
 * 返回各步的结果（给验证脚本用）。
 */
export function prepareSqlTools({ home, log = () => {} }) {
  const result = { functions: null };
  try {
    result.functions = installShellFunctions(home);
    log(`sql tools: shell function ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`sql tools: cannot write the shell function: ${error.message}`);
  }
  return result;
}
