// 在这台手机上直接编安卓 App。引擎启动时做的两件准备，由 main.mjs 在服务端启动之前调用：
//
//   1. 把 aapt2 / d8 / apksigner / zc 做成 shell 函数，写进 ~/.bashrc。
//      上游给智能体的每条命令都套了一层「快照」，快照里带着登录 shell 里定义的函数（上游自己注入的 find()、grep() 就是这么进来的），
//      所以模型可以直接写 `zc build`、`d8 …`。写成 PATH 里的程序不行，原因见 build-tools/cli.mjs 的文件头。
//      javac 不在这里：1.6.0 起编译 Java 用项目自己的 JDK，javac 函数由 java-tools.mjs 提供（A75）。
//   2. 生成签名密钥。必须在引擎进程里做：智能体那一侧的进程都装着文件护栏，连第一次生成（写进受保护的目录）都做不了。
//
// 工具本身（d8、apksigner 的 jar，android.jar，aapt2 和它的共享库）随安装包来，不归这里管：
// jar 由 BuildToolsInstaller 解压到 files/build-tools/<版本>，aapt2 直接在安装包的库目录里。
// ECJ（1.4 那套「不装 JDK 也编 Java 8」的做法）1.6.0 退役：安装包里不再带它（A75）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";
import { certificateFingerprint, ensureSigningKey } from "./build-tools/signing-key.mjs";

/** 写进 ~/.zcode/build-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = `# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在手机上编安卓 App 的命令，不要手改。
#
# 为什么是函数、不是 PATH 里的程序：安卓不让 App 执行自己数据目录里的文件；安装包库目录里能执行的只有 bash、node、rg，
# 拿它们链接成 aapt2 倒是可以，但参数以 - 开头时（d8 --version）会先被 bash / node 当成自己的选项解析掉。
# 上游给每条命令套的「快照」会带上登录 shell 里定义的函数，函数没有这个问题。
#
# javac 不在这里：1.6.0 起用项目自己的 JDK，函数由 java-tools.sh 提供（第一次用时自动下载 JDK）。
aapt2() {
  if [ -z "$ZCODE_NATIVE_DIR" ] || [ ! -e "$ZCODE_NATIVE_DIR/libaapt2.so" ]; then
    echo "aapt2：不在这个 App 的工具环境里（ZCODE_NATIVE_DIR 没有设置，或 aapt2 没装好）" >&2
    return 127
  fi
  LD_LIBRARY_PATH="$ZCODE_NATIVE_DIR" "$ZCODE_NATIVE_DIR/libaapt2.so" "$@"
}
zcode_build_cli() {
  if [ -z "$ZCODE_BUILD_TOOLS_CLI" ] || [ ! -f "$ZCODE_BUILD_TOOLS_CLI" ]; then
    echo "$1：不在这个 App 的工具环境里（ZCODE_BUILD_TOOLS_CLI 没有设置）。写进脚本里时用 node \\"\\$ZCODE_BUILD_TOOLS_CLI\\" $1 …" >&2
    return 127
  fi
  "\${ZCODE_NODE_BIN:-node}" "$ZCODE_BUILD_TOOLS_CLI" "$@"
}
d8() { zcode_build_cli d8 "$@"; }
apksigner() { zcode_build_cli apksigner "$@"; }
zc() { zcode_build_cli zc "$@"; }
`;

const BASHRC_MARKER = "# zcode-android-build-tools";

/** ~/.bashrc 里带标记的那一段：只引用上面那个文件。文件里别的内容原样保留（做法见 bashrc.mjs）。 */
function withBashrcBlock(existing) {
  return withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能直接用 aapt2 / d8 / apksigner / zc 在手机上编安卓 App；删掉这一段就没有这些命令）",
    ['if [ -f "$HOME/.zcode/build-tools.sh" ]; then . "$HOME/.zcode/build-tools.sh"; fi'],
  );
}

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "build-tools.sh");
  const wanted = FUNCTIONS; // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== wanted) writeFileSync(functions, wanted);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withBashrcBlock(existing);
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。任何一步失败都只记日志：编不了安卓 App 不该影响 ZCode 本身启动。
 * 返回各步的结果（给验证脚本用）。
 */
export function prepareBuildTools({ home, signingDir, log = () => {} }) {
  const result = { functions: null, key: null };
  try {
    result.functions = installShellFunctions(home);
    log(`build tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`build tools: cannot write the shell functions: ${error.message}`);
  }
  try {
    if (signingDir) {
      const key = ensureSigningKey(signingDir);
      result.key = { created: key.created, fingerprint: certificateFingerprint(readFileSync(key.cert)) };
      log(`build tools: signing key ${key.created ? `created (certificate ${result.key.fingerprint})` : "already exists"}`);
    }
  } catch (error) {
    log(`build tools: cannot create the signing key: ${error.message}`);
  }
  return result;
}
