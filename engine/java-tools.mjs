// Java、Kotlin、Gradle 的启动准备（1.6.0，用户 2026-12-09 定）。引擎启动时由 main.mjs 在服务端启动之前调用：
// 把 java / javac / jar / keytool / jshell / kotlinc / gradle 和几个 zc_dep_* 函数写进 ~/.zcode/java-tools.sh，
// 再在 ~/.bashrc 里放一段带标记的引用。
//
// JDK、Kotlin 编译器、Gradle 是「项目级依赖」，不进安装包（一个就 50~130MB），也不做成全局的：
// 每个项目第一次用时各装一份，放在这个项目自己的缓存目录下（zc_project_cache/deps/<包名>），和它的 node_modules
// 一样在「设置 → 项目管理」里一起清理。下载、校验、来源顺序都在 project-deps.mjs 里。
//
// 为什么 java 是函数而不是 PATH 上的命令：安卓不让 App 执行自己数据目录里的文件，JDK 自带的 bin/java、bin/javac
// 一个都不能直接跑。安装包里只有一个很小的启动器（files/bin/java → libzcjava.so，源码 tools/native/java.c），
// 它去加载这个项目的 JDK 再启动。javac、jar、keytool、jshell 是指向同一个启动器的链接，启动器按被调用的名字
// 决定跑 JDK 里的哪个工具。这里的函数只多做的事：先确保这个项目装了 JDK（没装就下载安装），再把 JDK 目录告诉启动器。
//
// 1.4 那套「不装 JDK、借系统运行时跑 ECJ」的做法随这一版退役（用户 2026-12-09 定）：以后编 Java 只有这一条路。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withMarkedBlock } from "./bashrc.mjs";

const BASHRC_MARKER = "# zcode-android-java-tools";

/** 写进 ~/.zcode/java-tools.sh 的函数。名字不能以下划线开头：上游导出快照时会滤掉那种名字。 */
const FUNCTIONS = [
  "# 由涂鸦zcode 生成（引擎每次启动都会覆盖）。在这台手机上用 Java、Kotlin、Gradle。不要手改。",
  "#",
  "# JDK、Kotlin 编译器、Gradle 是「项目级依赖」：不进安装包，每个项目第一次用时各装一份（约 53 / 87 / 129 MB），",
  "# 放在当前项目的缓存目录下（zc_project_cache/deps/<包名>），和 node_modules 一样在「设置 → 项目管理」里一起清理。",
  "# 安装包里只有启动器 java（files/bin/java → libzcjava.so）：安卓不让 App 执行数据目录里的程序，JDK 自带的",
  "# java / javac 不能直接跑，由启动器去加载这个项目的 JDK 再启动。",
  "#",
  "# zc_dep_dir <包>                     这个包在这个项目里的目录（不看装没装）",
  "# zc_dep_ensure <包>                  装了就给目录；没装就下载安装（来源顺序、校验值在引擎的清单里），失败时说明原因",
  "# zc_dep_install <包> [--source 文件]  一定装（重装）。给了 --source 就从这个本地文件装，一样要过校验值",
  "# zc_dep_status                       这个项目装了哪些（JSON）",
  "# zc_dep_sources <包>                 这个包的版本、校验值、按顺序尝试的来源",
  "# 包名：jdk、kotlin、gradle",
  "zc_dep_dir() {",
  "  local cache",
  '  cache="$(zc_project_cache)" || return 1',
  '  printf \'%s/deps/%s\\n\' "$cache" "$1"',
  "}",
  "zc_dep_ensure() {",
  "  local dir",
  '  dir="$(zc_dep_dir "$1")" || return 1',
  "  # 装好了就直接给目录，不用再起一个 node 进程去问。",
  '  if [ -f "$dir/.zcode-dep.json" ]; then printf \'%s\\n\' "$dir"; return 0; fi',
  '  zc_dep_node ensure "$1"',
  "}",
  "zc_dep_node() {",
  '  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$ZCODE_ENGINE_DIR/project-deps.mjs" ]; then',
  '    echo "zc_dep：不在这个 App 的工具环境里（ZCODE_ENGINE_DIR 没有设置，或引擎没装好）" >&2',
  "    return 127",
  "  fi",
  '  "${ZCODE_NODE_BIN:-node}" "$ZCODE_ENGINE_DIR/project-deps.mjs" "$@"',
  "}",
  "zc_dep_install() { zc_dep_node install \"$@\"; }",
  "zc_dep_status() { zc_dep_node status; }",
  "zc_dep_sources() { zc_dep_node sources \"$@\"; }",
  "# JDK 里的工具：先确保这个项目装了 JDK，再交给启动器（java、javac、jar、keytool、jshell 都是 files/bin 里指向启动器的链接）。",
  "zc_java_tool() {",
  "  local tool=\"$1\" home",
  "  shift",
  "  if ! type -P \"$tool\" >/dev/null 2>&1; then",
  '    echo "$tool：这个安装包里没有 Java 的启动器（files/bin/$tool 不在）" >&2',
  "    return 127",
  "  fi",
  '  home="$(zc_dep_ensure jdk)" || return $?',
  '  ZCODE_JDK_HOME="$home" command "$tool" "$@"',
  "}",
  "java() { zc_java_tool java \"$@\"; }",
  "javac() { zc_java_tool javac \"$@\"; }",
  "jar() { zc_java_tool jar \"$@\"; }",
  "keytool() { zc_java_tool keytool \"$@\"; }",
  "jshell() { zc_java_tool jshell \"$@\"; }",
  "# Kotlin 编译器：不用它自带的 kotlinc 脚本（那个脚本要去执行 java），直接跑它的 jar。",
  "# 包的 lib/ 里有编译器和它依赖的几个 jar（stdlib / reflect / coroutines），-cp 用 lib/* 全部带上。",
  "kotlinc() {",
  "  local home jdk",
  '  jdk="$(zc_dep_ensure jdk)" || return $?',
  '  home="$(zc_dep_ensure kotlin)" || return $?',
  '  ZCODE_JDK_HOME="$jdk" command java -Xmx1024m -cp "$home/lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -kotlin-home "$home" "$@"',
  "}",
  "# Gradle：不用它的守护进程（守护进程是再起一个 java 进程，安卓不让执行数据目录里的程序），在当前进程里跑。",
  "# Gradle 的缓存（GRADLE_USER_HOME）也放在这个项目的缓存目录下。",
  "gradle() {",
  "  local home jdk",
  '  jdk="$(zc_dep_ensure jdk)" || return $?',
  '  home="$(zc_dep_ensure gradle)" || return $?',
  '  GRADLE_USER_HOME="$(zc_project_cache)/gradle-home" ZCODE_JDK_HOME="$jdk" \\',
  '    command java -Xmx1536m -XX:MaxMetaspaceSize=512m -cp "$home/lib/gradle-launcher-"*.jar org.gradle.launcher.GradleMain --no-daemon "$@"',
  "}",
  "",
].join("\n");

/** 写（或更新）函数文件和 ~/.bashrc 里的那一段。 */
export function installShellFunctions(home) {
  const dir = join(home, ".zcode");
  mkdirSync(dir, { recursive: true });
  const functions = join(dir, "java-tools.sh");
  // 函数文件是整份生成的：内容不一样就整份覆盖，不用版本号。
  if (!existsSync(functions) || readFileSync(functions, "utf8") !== FUNCTIONS) writeFileSync(functions, FUNCTIONS);
  const bashrc = join(home, ".bashrc");
  const existing = existsSync(bashrc) ? readFileSync(bashrc, "utf8") : "";
  const next = withMarkedBlock(
    existing,
    BASHRC_MARKER + " （由涂鸦zcode 生成：让模型能在这台手机上用 Java、Kotlin、Gradle；删掉这一段就没有 java / javac / kotlinc / gradle）",
    ['if [ -f "$HOME/.zcode/java-tools.sh" ]; then . "$HOME/.zcode/java-tools.sh"; fi'],
  );
  if (next !== existing) writeFileSync(bashrc, next);
  return { functions, bashrc, bashrcChanged: next !== existing };
}

/**
 * 引擎启动时调用一次。失败只记日志：装不了这几个函数不该影响 ZCode 本身启动。返回各步的结果（给验证脚本用）。
 */
export function prepareJavaTools({ home, log = () => {} }) {
  const result = { functions: null };
  try {
    result.functions = installShellFunctions(home);
    log(`java tools: shell functions ${result.functions.bashrcChanged ? "written to" : "already in"} ~/.bashrc`);
  } catch (error) {
    log(`java tools: cannot write the shell functions: ${error.message}`);
  }
  return result;
}
