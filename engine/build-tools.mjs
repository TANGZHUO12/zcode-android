// 在这台手机上直接编安卓 App（不装 JDK）。引擎启动时做的三件准备，由 main.mjs 在服务端启动之前调用：
//
//   1. 把 aapt2 / javac / d8 / apksigner / zc 做成 shell 函数，写进 ~/.bashrc。
//      上游给智能体的每条命令都套了一层「快照」，快照里带着登录 shell 里定义的函数（上游自己注入的 find()、grep() 就是这么进来的），
//      所以模型可以直接写 `javac -d classes …`、`zc build`。做成 PATH 里的程序不行，原因见 build-tools/cli.mjs 的文件头。
//   2. 写一份技能 ~/.zcode/skills/android-build/SKILL.md，告诉模型有这么一套东西、怎么用、什么做不了。
//   3. 生成签名密钥。必须在引擎进程里做：智能体那一侧的进程都装着文件护栏，连第一次生成（写进受保护的目录）都做不了。
//
// 工具本身（ECJ、d8、apksigner 的 jar，android.jar，aapt2 和它的共享库）随安装包来，不归这里管：
// jar 由 BuildToolsInstaller 解压到 files/build-tools/<版本>，aapt2 直接在安装包的库目录里。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { certificateFingerprint, ensureSigningKey } from "./build-tools/signing-key.mjs";

const VERSION = 1;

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

const SKILL = `---
name: android-build
description: 在这台安卓手机上直接编写、编译、安装安卓 App——涂鸦zcode 自带一套轻量的构建工具（不装 JDK）。用户要做安卓 App、写 Activity、改 APK、在本机安装自己编的程序时用。
---

# 在手机上编安卓 App

这台手机上的涂鸦zcode 自带一套轻量的安卓构建工具，不需要 JDK。做法是借系统自带的 Java 运行时来跑 ECJ（编译）、d8（转 dex）、
apksigner（签名），加上原生的 aapt2（资源和清单）。

    zc init demo          建一个最小工程
    （改 src/ 和 res/ 里的代码）
    zc build demo         编出 demo/build/<应用名>.apk
    zc install demo/build/<应用名>.apk --launch      安装：系统会弹确认框，要用户自己点「安装」

## 能做什么、做不了什么

- **能**：纯 Java 8 的代码（lambda、静态接口方法、Stream、方法引用都行）+ XML 资源（strings、layout、drawable、mipmap、
  styles、colors…）+ \`assets/\` 里原样打包的文件 + 清单里的 Activity、Service、Receiver、权限、 intent-filter。
  只能用安卓系统自带的 API（minSdk 默认 24）。
- **不能**：Kotlin、Compose、Jetpack、Gradle 工程、注解处理器、带资源的第三方库（AndroidX、Room、Material 组件都不行）。
- **第三方库**：只有纯 Java 的 jar 可以，放进工程的 \`libs/\`，会一起编进去。
- \`.so\` 原生库、多模块、产品变种这些都不支持。

## 工程结构（\`zc init\` 生成）

| 文件 | 作用 |
|---|---|
| \`zc.json\` | 包名 \`id\`、应用名 \`name\`、\`minSdk\`、\`targetSdk\`、\`versionCode\`、\`versionName\`。改包名的话 \`src/\` 的目录要跟着改 |
| \`AndroidManifest.xml\` | 清单。\`package\` 要和 \`zc.json\` 的 \`id\` 一致 |
| \`src/<包名路径>/*.java\` | 源码 |
| \`res/\` | 资源。R 类（\`R.id.*\`、\`R.layout.*\`、\`R.string.*\`）是编的时候自动生成的 |
| \`assets/\` | 原样打进 APK；程序里 \`getAssets().open("文件名")\` 读 |
| \`libs/\` | 可选：纯 Java 的 jar |
| \`build/\` | 编译的中间文件和最后的 APK，不用管 |

## 命令

| 命令 | 做什么 |
|---|---|
| \`zc init [目录] [--id 包名] [--name 应用名]\` | 新建工程（目录里已经有清单就拒绝，确实要覆盖加 \`--force\`） |
| \`zc build [目录]\` | 编出 APK。出错时 ECJ 的 \`ERROR in <文件> (at line N)\` 行就是原因 |
| \`zc install <apk> [--launch]\` | 请系统安装。**退出码 3** = 用户还没给涂鸦zcode「安装应用」的权限 |
| \`zc install-status\` | 上一次安装的结果（\`success\` / \`failure\` + 原因） |
| \`zc run [目录]\` | 编 + 装 + 装完打开 |
| \`zc key\` | 这台手机的签名密钥 |
| \`zc doctor\` | 检查工具都在不在、能不能跑 |
| \`aapt2\`、\`javac\`、\`d8\`、\`apksigner\` | 单步工具，用法和官方的一样（\`javac\` 背后是 ECJ，只到 Java 8；默认已经对着 android.jar 编，不用再写 \`-bootclasspath\`） |

这几个是 shell 函数，只在模型的命令里存在。**写进脚本文件时不能直接写 \`javac\`**，要写
\`node "$ZCODE_BUILD_TOOLS_CLI" javac …\`。

## 要注意的

1. **安装永远要用户在系统弹窗里点「安装」**，这是安卓的规定。调了 \`zc install\` 之后不要说「已经装好了」，
   要说「请在弹出的窗口里点安装」；之后用 \`zc install-status\` 确认。
2. 退出码 3 表示用户没开「安装应用」权限。告诉他到「设置 → 权限 → 安装自己编出来的 App」里打开，**不要反复重试**。
3. 签名用的是这台手机自己的本地密钥（相当于安卓开发里的 debug.keystore），编出来的 App 只适合自己装，不能上应用商店。
   同一个 App 再次 \`zc install\` 是覆盖安装，数据不丢。
4. 应用图标：放 \`res/mipmap-*/ic_launcher.png\`，清单的 \`<application>\` 上写 \`android:icon="@mipmap/ic_launcher"\`；不放就是默认图标。
5. \`targetSdk\` 默认 34；调高之前确认新规则（比如 35 起对前台服务的限制）用得上。
6. 界面怎么写： \`res/layout/*.xml\` 里用安卓自带的控件（LinearLayout、TextView、Button、EditText、RecyclerView、ViewPager…），
   代码里 \`setContentView(R.layout.xxx)\`。没有 AppCompat，主题用 \`@android:style/Theme.Material.Light\` 这类系统的。
`;

/** 技能文件带版本号：内容变了就重写。 */
export function skillText() {
  return `${SKILL}\n<!-- android-build version:${VERSION} -->\n`;
}

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "build-tools.sh");
  const wanted = `# android-build version:${VERSION}\n${FUNCTIONS}`;
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== wanted) writeFileSync(functions, wanted);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withBashrcBlock(existing);
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

function writeSkill(home) {
  const file = join(home, ".zcode", "skills", "android-build", "SKILL.md");
  if (existsSync(file) && readFileSync(file, "utf8") === skillText()) return file;
  mkdirSync(join(home, ".zcode", "skills", "android-build"), { recursive: true });
  writeFileSync(file, skillText());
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
    result.skill = writeSkill(home);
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
