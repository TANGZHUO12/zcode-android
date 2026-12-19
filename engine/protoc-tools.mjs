// protoc 的启动准备（1.7.x）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 zc_protoc_files / zc_protoc_home / protoc 写进 ~/.zcode/protoc-tools.sh，再在 ~/.bashrc 里放一段带标记的引用。
//
// 为什么是 shell 函数而不是 PATH 里的命令：protoc 自己不会去找 google/protobuf/*.proto，必须用 -I 指出来；标准库目录
// 是受保护目录（模型连路径都不能提），模型不能在命令里写它。函数在运行时算出目录、追加在参数最后——和 gcc
// （gcc-tools.mjs）、Go（go-tools.mjs）是同一个理由：上游给智能体的每条命令套一层「快照」，快照带着登录 shell 里定义的函数。
//
// -I 必须放在最后：同名的文件谁的 -I 在前面用谁的，项目自带的一份要优先；但当前目录必须补上——protoc 只有在
// 「一个 -I 都没给」时才默认用当前目录，模型习惯的 `protoc --python_out=out a.proto`（不写 -I）会报
// 「File does not reside within any path specified using --proto_path」（Mac 上实测）。
// 输出目录要先建好：protoc 不会自己建 --xxx_out 的那个目录（技能里写明）。
//
// 独立脚本、cargo 的构建脚本（build.rs）里拿不到 shell 函数：引擎进程的环境里给了 ZCODE_PROTOC（安装库目录的
// libprotocbin.so）和 ZCODE_PROTOC_INCLUDE（标准库目录），见 EngineEnv.kt。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-protoc-tools";

/** 写进 ~/.zcode/protoc-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 protoc 编译 .proto。不要手改。",
  "#",
  "# 标准库（google/protobuf/*.proto）在受保护目录里，路径由函数自己找：优先用引擎给的 ZCODE_PROTOC_INCLUDE，",
  "#   没有就到 files/protoc/*/ 里找最新的。函数在命令的最后追加两个 -I：当前目录、标准库。",
  "# 独立脚本、cargo 构建脚本里用不了这个函数：用环境变量 ZCODE_PROTOC 和 ZCODE_PROTOC_INCLUDE。",
  "zc_protoc_files() {",
  '  if [ -n "$ZCODE_P26_APP_DIR" ]; then printf "%s\\n" "$ZCODE_P26_APP_DIR/files"; else printf "%s\\n" "${HOME%/*}"; fi',
  "}",
  "zc_protoc_home() {",
  "  # 标准库目录：引擎给的 ZCODE_PROTOC_INCLUDE；没有就到 files/protoc/*/ 里找最新的",
  "  local root",
  '  if [ -n "$ZCODE_PROTOC_INCLUDE" ] && [ -d "$ZCODE_PROTOC_INCLUDE/google/protobuf" ]; then',
  '    printf "%s\\n" "$ZCODE_PROTOC_INCLUDE"',
  "    return 0",
  "  fi",
  '  root="$(ls -dt "$(zc_protoc_files)/protoc"/*/ 2>/dev/null | head -n 1)" || root=""',
  '  root="${root%/}"',
  '  if [ -z "$root" ] || [ ! -d "$root/google/protobuf" ]; then',
  '    echo "protoc：没有找到标准 .proto 库（files/protoc/<版本>/ 不存在，数据可能还没解出来；见 protobuf 技能）" >&2',
  "    return 1",
  "  fi",
  '  printf "%s\\n" "$root"',
  "}",
  "protoc() {",
  "  local files home",
  '  files="$(zc_protoc_files)"',
  '  if [ ! -x "$files/bin/protoc" ]; then',
  '    echo "protoc：这个安装包里没带（files/bin/protoc 不存在）" >&2',
  "    return 127",
  "  fi",
  '  home="$(zc_protoc_home)" || return 1',
  "  # 用户参数原样接在前面；最后追加两个 -I：当前目录、标准库。",
  "  #  · 当前目录必须补：protoc 只有在「一个 -I 都没给」时才默认用当前目录；这里既然要补标准库的 -I，",
  "  #    就得把当前目录也补上，不然模型习惯的 `protoc --python_out=out a.proto`（不写 -I）会报",
  "  #    「File does not reside within any path specified using --proto_path」（Mac 上实测）。",
  "  #  · 标准库放最后：同名的文件谁的 -I 在前面用谁的，项目自带的一份要优先（Mac 上实测）。",
  "  #  · protoc 允许 -I 出现在文件名后面，也允许重复（Mac 上实测）。",
  "  #  · 输出目录要先建好：protoc 不会自己建 --xxx_out 的那个目录（技能里写明）。",
  '  command "$files/bin/protoc" "$@" -I. -I"$home"',
  "}",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "protoc-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 protoc 编译 .proto；删掉这一段就没有 protoc）",
    ['if [ -f "$HOME/.zcode/protoc-tools.sh" ]; then . "$HOME/.zcode/protoc-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。函数照写：安装包里没带 protoc 时，执行 protoc 会给出「没带」的提示。
 * 失败只记日志：装不了这几个函数不该影响 ZCode 本身启动。返回各步的结果（给验证脚本用）。
 */
export function prepareProtocTools({ home, log = () => {}, env = process.env }) {
  const result = { functions: null, shipped: Boolean(env.ZCODE_NATIVE_DIR && existsSync(join(env.ZCODE_NATIVE_DIR, "libprotocbin.so"))) };
  try {
    result.functions = installShellFunctions(home);
    log(
      `protoc tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc` +
        (result.shipped ? "" : " (this build has no protoc: protoc will say so)"),
    );
  } catch (error) {
    log(`protoc tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
