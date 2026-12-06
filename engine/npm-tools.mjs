// npm 包管理（pnpm）的启动准备。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 shell 函数写进 ~/.zcode/npm-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 为什么是函数、不是 PATH 里的命令：和「在手机上编安卓 App」那一套（build-tools.mjs）是同一个原因——
// 安卓不让 App 执行自己数据目录里的文件；pnpm 是纯 JS 的，要由 App 自带的 node 解释执行（vendor/pnpm）。
// 上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数，所以模型可以直接写 `pnpm add lodash`。
// 代价：函数只在模型的命令里有，写进脚本文件就没有了——技能里写明脚本里怎么调用。
//
// pnpm 本体（engine/vendor/pnpm，tools/fetch-pnpm.mjs 生成）、薄封装和原生包闸门（engine/npm/）都不归这里管；
// 这里只负责把入口做进模型的 shell。改完跑 node tools/test-npm-tools.mjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-npm-tools";

/** 写进 ~/.zcode/npm-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = `# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上装 npm 包，用的是 pnpm。不要手改。
#
# 为什么是函数、不是 PATH 里的命令：和 aapt2 / javac 一样——安卓不让 App 执行自己数据目录里的文件，
# 而 pnpm 是纯 JS 的，要由 App 自带的 node 解释执行（引擎目录里的 vendor/pnpm）。
# 写进脚本文件时函数就不在了，脚本里要用：node "$ZCODE_ENGINE_DIR/npm/launch.mjs" <子命令…>
pnpm() {
  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$ZCODE_ENGINE_DIR/npm/launch.mjs" ]; then
    echo "pnpm：不在这个 App 的工具环境里（ZCODE_ENGINE_DIR 没有设置，或引擎没装好）" >&2
    return 127
  fi
  "\${ZCODE_NODE_BIN:-node}" "$ZCODE_ENGINE_DIR/npm/launch.mjs" "$@"
}
# 这台手机上没有 npm / npx / yarn。模型最习惯写这几个，所以给一句指引，而不是 command not found。
# 指引里只说在这台手机上真能做的（2026-12-07 在 Q25 上逐个试过）：pnpm dlx、pnpm exec、脚本里直接写 .bin 的命令都跑不了——
# 系统不让运行 App 数据目录里的可执行文件，而这几样都要直接运行 node_modules/.bin 里的那个文件。
npm() {
  echo "这台手机上没有 npm，用的是 pnpm：装包写 pnpm add <包名>，初始化写 pnpm init，跑脚本写 pnpm run <名字>（脚本里的命令要用 node 把路径写全，比如 node node_modules/vite/bin/vite.js build；不能只写 vite build，那是 .bin 里的命令，在这台手机上运行不了）。" >&2
  return 127
}
npx() {
  echo "这台手机上没有 npx；pnpm dlx 和 pnpm exec 在这里也跑不了（它们要直接运行 .bin 里的命令，系统不让）。要临时用一个包：pnpm add -D <包名> 装进项目，再用 node node_modules/<包名>/bin/xxx.js 运行，用完 pnpm remove <包名>。" >&2
  return 127
}
yarn() {
  echo "这台手机上没有 yarn，用的是 pnpm：装包写 pnpm add <包名>。" >&2
  return 127
}
`;

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "npm-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能直接用 pnpm 在手机上装 npm 包；删掉这一段就没有 pnpm）",
    ['if [ -f "$HOME/.zcode/npm-tools.sh" ]; then . "$HOME/.zcode/npm-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。失败只记日志：装不了 npm 包不该影响 ZCode 本身启动。
 * 返回各步的结果（给验证脚本用）。
 */
export function prepareNpmTools({ home, log = () => {} }) {
  const result = { functions: null };
  try {
    result.functions = installShellFunctions(home);
    log(`npm tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`npm tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
