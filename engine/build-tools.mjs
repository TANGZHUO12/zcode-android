// 在这台手机上直接编安卓 App（不装 JDK）。引擎启动时做的三件准备，由 main.mjs 在服务端启动之前调用：
//
//   1. 把 aapt2 / javac / d8 / apksigner / zc 做成 shell 函数，写进 ~/.bashrc。
//      上游给智能体的每条命令都套了一层「快照」，快照里带着登录 shell 里定义的函数（上游自己注入的 find()、grep() 就是这么进来的），
//      所以模型可以直接写 `javac -d classes …`、`zc build`。做成 PATH 里的程序不行，原因见 build-tools/cli.mjs 的文件头。
//   2. 装一份技能 ~/.zcode/skills/android-build/SKILL.md（正文是项目里的 engine/skills/android-build/SKILL.md），
//      告诉模型有这么一套东西、怎么用、什么做不了。
//   3. 生成签名密钥。必须在引擎进程里做：智能体那一侧的进程都装着文件护栏，连第一次生成（写进受保护的目录）都做不了。
//
// 工具本身（ECJ、d8、apksigner 的 jar，android.jar，aapt2 和它的共享库）随安装包来，不归这里管：
// jar 由 BuildToolsInstaller 解压到 files/build-tools/<版本>，aapt2 直接在安装包的库目录里。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { certificateFingerprint, ensureSigningKey } from "./build-tools/signing-key.mjs";

/** 给模型看的技能说明（engine/skills/android-build/SKILL.md），引擎启动时装到用户的技能目录。 */
const SKILL_FILE = join(import.meta.dirname, "skills", "android-build", "SKILL.md");

/** 写进 ~/.zcode/build-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = `# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在手机上编安卓 App 的命令，不要手改。
#
# 为什么是函数、不是 PATH 里的程序：安卓不让 App 执行自己数据目录里的文件；安装包库目录里能执行的只有 bash、node、rg，
# 拿它们链接成 aapt2、javac 倒是可以，但参数以 - 开头时（javac -d …、d8 --version）会先被 bash/node 当成自己的选项解析掉。
# 上游给每条命令套的「快照」会带上登录 shell 里定义的函数，函数没有这个问题。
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
javac() { zcode_build_cli javac "$@"; }
d8() { zcode_build_cli d8 "$@"; }
apksigner() { zcode_build_cli apksigner "$@"; }
zc() { zcode_build_cli zc "$@"; }
`;

const BASHRC_MARKER = "# zcode-android-build-tools";

/** ~/.bashrc 里带标记的那一段：只引用上面那个文件。文件里别的内容原样保留。 */
function withBashrcBlock(existing) {
  const block = [
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能直接用 aapt2 / javac / d8 / apksigner / zc 在手机上编安卓 App；删掉这一段就没有这些命令）",
    'if [ -f "$HOME/.zcode/build-tools.sh" ]; then . "$HOME/.zcode/build-tools.sh"; fi',
  ].join("\n");
  const kept = existing.includes(BASHRC_MARKER) ? existing.slice(0, existing.indexOf(BASHRC_MARKER)).trimEnd() : existing.trimEnd();
  return (kept ? `${kept}\n\n` : "") + block + "\n";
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
 * 把技能装到用户的技能目录（~/.zcode/skills/android-build/SKILL.md）。正文是项目里的正式文件
 * engine/skills/android-build/SKILL.md，随引擎包一起走；要改给模型看的说明就改那个文件。
 * 装着的和文件不一样才重写（免得每次启动都动它）。
 */
function installSkill(home) {
  const wanted = readFileSync(SKILL_FILE, "utf8");
  const file = join(home, ".zcode", "skills", "android-build", "SKILL.md");
  if (existsSync(file) && readFileSync(file, "utf8") === wanted) return file;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, wanted);
  return file;
}

/**
 * 引擎启动时调用一次。任何一步失败都只记日志：编不了安卓 App 不该影响 ZCode 本身启动。
 * 返回各步的结果（给验证脚本用）。
 */
export function prepareBuildTools({ home, signingDir, log = () => {} }) {
  const result = { functions: null, skill: null, key: null };
  try {
    result.functions = installShellFunctions(home);
    log(`build tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`build tools: cannot write the shell functions: ${error.message}`);
  }
  try {
    result.skill = installSkill(home);
  } catch (error) {
    log(`build tools: cannot write the skill: ${error.message}`);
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
