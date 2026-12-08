// Go 工具链的启动准备（1.5.9）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 go、go-run、go-test 三个 shell 函数写进 ~/.zcode/go-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 手机上不能直接执行 go 编出来的程序（安卓不让 App 执行自己数据目录里的文件）。要看程序运行、跑测试，就把它编成 wasm，
// 交给 App 自带的 Node 用 WASI 跑（引擎目录里的 go-wasi.mjs，预开了哪些目录、护栏怎么判都写死在那边）。
// 交叉编译（go build，编给电脑或服务器）、格式化（gofmt）、静态检查（go vet）直接用，不经过这里。
//
// 为什么是函数、不是 PATH 里的命令：和 pnpm（npm-tools.mjs）、「在手机上编安卓 App」（build-tools.mjs）是同一个原因——
// 这几样是几行 shell，要由模型自己的 shell 来解释。上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数，
// 所以模型可以直接写 `go build ./...`、`go-test ./...`。代价：函数只在模型的命令里有，写进脚本文件就没有了——技能里写明脚本里怎么写。
//
// go 这个函数只多做的事：把 Go 的缓存指到**当前项目**名下（用户 2026-12-08 定：所有工具一致，缓存是项目级的，
// 清理在「设置 → 项目管理」）。目录由 zc_project_cache 算（engine/project-tools.mjs）。-modcacherw 让下载来的依赖保持可写，
// 不然 Go 会把它们设成只读，清理的时候删不掉。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-go-tools";

/** 写进 ~/.zcode/go-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 Go。不要手改。",
  "#",
  "# go：缓存（下载的依赖、编译的中间结果）放在当前项目名下（zc_project_cache，见 project-tools.sh），",
  "#     和这个项目自己的 node_modules 一样是项目级的，清理在「设置 → 项目管理」。命令本身交给 PATH 上的 go。",
  "# go-run / go-test：手机上不能直接执行 go 编出来的程序（安卓不让 App 执行自己数据目录里的文件）。要看程序运行、跑测试，",
  "#     就把它编成 wasm，交给 App 自带的 Node 用 WASI 跑（引擎目录里的 go-wasi.mjs）。",
  "go() {",
  "  local cache",
  '  cache="$(zc_project_cache)" || { echo "go：建不了这个项目的缓存目录（见 ~/.zcode/projects）" >&2; return 1; }',
  '  GOPATH="$cache/go" GOCACHE="$cache/go/build" GOFLAGS="${GOFLAGS:+$GOFLAGS }-modcacherw" command go "$@"',
  "}",
  "go-run() {",
  "  # 用法：go-run <包> [传给程序的参数…]     例：go-run . 参数1 参数2",
  '  if [ "$#" -eq 0 ]; then echo \'用法：go-run <包> [参数…]（例：go-run .）\' >&2; return 2; fi',
  '  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$ZCODE_ENGINE_DIR/go-wasi.mjs" ]; then',
  '    echo "go-run：不在这个 App 的工具环境里（ZCODE_ENGINE_DIR 没有设置，或引擎没装好）" >&2',
  "    return 127",
  "  fi",
  '  local pkg="$1"',
  "  shift",
  '  local out="${TMPDIR:-.}/go-run-$$.wasm" rc=0',
  "  # 编译失败、程序以非 0 退出都是常事（测试没过就是）。两步都放在不触发「出错即停」的位置，最后一定清掉临时文件。",
  '  if GOOS=wasip1 GOARCH=wasm go build -o "$out" "$pkg"; then',
  '    "${ZCODE_NODE_BIN:-node}" "$ZCODE_ENGINE_DIR/go-wasi.mjs" "$out" "$@" || rc=$?',
  "  else",
  "    rc=$?",
  "  fi",
  '  rm -f "$out"',
  "  return $rc",
  "}",
  "go-test() {",
  "  # 用法和 go test 一样：go-test ./...      go-test -v ./...",
  '  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$ZCODE_ENGINE_DIR/go-wasi.mjs" ]; then',
  '    echo "go-test：不在这个 App 的工具环境里（ZCODE_ENGINE_DIR 没有设置，或引擎没装好）" >&2',
  "    return 127",
  "  fi",
  "  # 测试程序编成 wasm，交给 go-wasi.mjs 跑（-exec 的值按空格拆成「程序 参数」）。",
  '  GOOS=wasip1 GOARCH=wasm go test -exec="${ZCODE_NODE_BIN:-node} $ZCODE_ENGINE_DIR/go-wasi.mjs" "$@"',
  "}",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "go-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 Go、运行 Go 程序、跑测试；删掉这一段就没有 go / go-run / go-test）",
    ['if [ -f "$HOME/.zcode/go-tools.sh" ]; then . "$HOME/.zcode/go-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。安装包里没带 Go（环境里没有 GOROOT）时什么都不写。
 * 失败只记日志：装不了这几个函数不该影响 ZCode 本身启动。返回各步的结果（给验证脚本用）。
 */
export function prepareGoTools({ home, log = () => {}, env = process.env }) {
  const result = { functions: null, shipped: Boolean(env.GOROOT) };
  if (!result.shipped) {
    log("go tools: this build has no Go toolchain (GOROOT is not set); go / go-run / go-test are not installed");
    return result;
  }
  try {
    result.functions = installShellFunctions(home);
    log(`go tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`go tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
