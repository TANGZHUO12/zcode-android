// CLI 工具的 shell 函数（1.6.6）。引擎启动时由 main.mjs 调用：写 ~/.zcode/cli-tools.sh，
// 再在 ~/.bashrc 里放一段带标记的引用（和 pnpm、zc、sqlite3 那几个函数同一个做法）。
//
// 为什么是函数：安卓不让执行 App 数据目录里的程序，glibc 程序还要经安装库目录里的启动器（libzccli.so）+ glibc 加载器。
// 函数把这一串环境变量拼好、交给启动器。写进脚本文件时函数就不在了，脚本里要用完整路径（技能里写明）。
//
// 给每个清单里的工具生成一个同名函数（libtv）。没装的工具函数也在：调用时提示「没装」，并说清装的办法。
// 模型也能用 `zc_cli 名字 参数…`。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const MARKER = "# zcode-android-cli-tools";

const FUNCTIONS = `# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上跑已装的命令行工具。
#
# 为什么是函数、不是 PATH 里的命令：这些是官方 Linux 版（glibc）的程序，安卓不能直接执行数据目录里的文件，
# 要经安装库目录里的 libzccli.so + glibc 2.31 的加载器跑，还要带上 glibc 版护栏和垫片。函数把这一串拼好。
# 写进脚本文件时函数就不在了，脚本里要用完整写法（变量都是 $ 开头的，照着展开）：
#   ZCODE_CLI_GLIBC="$ZCODE_ENGINE_DIR/glibc" ZCODE_CLI_TOOLS="$ZCODE_P26_APP_DIR/files/cli" \\
#     ZCODE_CLI_HOME="$ZCODE_P26_APP_DIR/files/cli-home/<名字>" ZCODE_GUARD_RULES="$ZCODE_P26_APP_DIR/files/run/guard-rules.json" \\
#     "$ZCODE_NATIVE_DIR/libzccli.so" "$ZCODE_P26_APP_DIR/files/cli/<名字>/bin/<名字>" 参数…
#
# 删工具只能在「设置 → CLI」里由用户做；模型手里没有删除的工具。

__zc_cli_program() {
  local name="$1"
  shift
  local tools="\${ZCODE_P26_APP_DIR:-}/files/cli"
  local program="$tools/$name/bin/$name"
  if [ -z "\${ZCODE_P26_APP_DIR:-}" ] || [ ! -d "$tools" ]; then
    echo "$name：不在这个 App 的工具环境里（ZCODE_P26_APP_DIR 没有设置，或者引擎没装好）" >&2
    return 127
  fi
  if [ ! -x "$program" ]; then
    echo "$name：还没有装。在对话里让模型装（它会调 cli_install）；删也只能到「设置 → CLI」里删。" >&2
    return 127
  fi
  if [ ! -x "\${ZCODE_NATIVE_DIR:-}/libzccli.so" ]; then
    echo "$name：找不到 CLI 的启动器（ZCODE_NATIVE_DIR/libzccli.so）。这一版安装包没带？" >&2
    return 127
  fi
  # 规则文件的位置自己给，不靠环境里碰巧有：原生护栏关着、或者「整个存储」那一档时，模型的 shell 环境里没有这一项，
  # 启动器会停在「缺 ZCODE_GUARD_RULES」。启动器只认这个 App 的 files/run/ 下面的文件；这里给的就是引擎启动时写的那一份。
  ZCODE_CLI_GLIBC="\${ZCODE_ENGINE_DIR}/glibc" \\
  ZCODE_CLI_TOOLS="$tools" \\
  ZCODE_CLI_HOME="\${ZCODE_P26_APP_DIR}/files/cli-home/$name" \\
  ZCODE_GUARD_RULES="\${ZCODE_P26_APP_DIR}/files/run/guard-rules.json" \\
  "\${ZCODE_NATIVE_DIR}/libzccli.so" "$program" "$@"
}

# zc_cli <名字> [参数…]：跑一个已装的工具（和直接写名字一样）。
zc_cli() {
  if [ $# -lt 1 ]; then
    echo "用法：zc_cli <工具名> [参数…]（已装的工具也能直接写名字，比如 libtv --version）" >&2
    return 2
  fi
  local name="$1"; shift
  __zc_cli_program "$name" "$@"
}

# 每个清单里的工具一个同名函数。没装时提示怎么装。
libtv() { __zc_cli_program libtv "$@"; }
`;

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "cli-tools.sh");
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    MARKER + " （由涂鸦zcode 生成：让模型能直接跑已装的 CLI 工具；删掉这一段就没有这些函数）",
    ['if [ -f "$HOME/.zcode/cli-tools.sh" ]; then . "$HOME/.zcode/cli-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/** 引擎启动时调用一次。失败只记日志：装不了函数不该影响 ZCode 本身启动。 */
export function prepareCliTools({ home, log = () => {} }) {
  try {
    const result = installShellFunctions(home);
    log(`cli tools: shell functions ${result.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
    return result;
  } catch (error) {
    log(`cli tools: cannot write the shell functions: ${error.message}`);
    return null;
  }
}
