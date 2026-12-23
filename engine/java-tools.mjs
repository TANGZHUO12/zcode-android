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
  "# JDK、Kotlin 编译器、Gradle、安卓 SDK 骨架是「项目级依赖」：不进安装包，每个项目第一次用时各装一份",
  "# （下载约 92 / 87 / 129 / 1.5 MB，JDK 转换后约 148MB），放在当前项目的缓存目录下（zc_project_cache/deps/<包名>），",
  "# 和 node_modules 一样在「设置 → 项目管理」里一起清理。",
  "# 安装包里只有启动器 java（files/bin/java → libzcjava.so）：安卓不让 App 执行数据目录里的程序，",
  "# JDK 自带的 java / javac 不能直接跑，由启动器去加载这个项目的 JDK 再启动。",
  "#",
  "# zc_dep_dir <包>                     这个包在这个项目里的目录（不看装没装）",
  "# zc_dep_ensure <包>                  装了就给目录；没装就下载安装（来源顺序、校验值在引擎的清单里），失败时说明原因",
  "# zc_dep_install <包> [--source 文件]  一定装（重装）。给了 --source 就从这个本地文件装，一样要过校验值",
  "# zc_dep_status                       这个项目装了哪些（JSON）",
  "# zc_dep_sources <包>                 这个包的版本、校验值、按顺序尝试的来源",
  "# 包名：jdk、kotlin、gradle、android-sdk",
  "zc_dep_dir() {",
  "  local cache",
  '  cache="$(zc_project_cache)" || return 1',
  '  printf \'%s/deps/%s\\n\' "$cache" "$1"',
  "}",
  "zc_dep_ensure() {",
  "  local dir",
  '  dir="$(zc_dep_dir "$1")" || return 1',
  "  # SDK 骨架的两个链接指向安装库目录（覆盖安装后会变，旧链接就断了）：每次都由安装器核对一遍，断了就重指。",
  '  if [ "$1" = android-sdk ]; then zc_dep_node ensure "$1"; return $?; fi',
  "  # 老 JDK 缺 libinstrument / libjdwp 时交给安装器按 repairFiles 补齐（普通构建与受控 JDB 共用同一份依赖）。",
  "  # 其它情况装好了就直接给目录，不用再起一个 node 进程去问。",
  '  if [ -f "$dir/.zcode-dep.json" ] && { [ "$1" != jdk ] || { [ -f "$dir/lib/libinstrument.so" ] && [ -f "$dir/lib/libjdwp.so" ]; }; }; then',
  '    printf \'%s\\n\' "$dir"',
  "    return 0",
  "  fi",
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
  "# JDK 目录 bin/ 里的五个工具换成指向安装库目录的启动器的链接（1.6.5）：",
  "# 安卓插件对「目标是 Java 9 以上」的工程会直接执行 <JDK>/bin/javac、jmod、jlink（JDK 自带的那几个在这台手机上",
  "# 执行不了）。**还有 java 这一条最要紧**：Gradle 要另起一个 JVM 时会去执行 <JDK>/bin/java，",
  "# 那是 Termux 原来的程序、在数据目录里——安卓不让执行数据目录里的程序（我们的原生护栏也按这条拦），",
  "# 报的是「Could not start .../jdk/bin/java: error=13, Permission denied」（2026-12-11 在平板上撞到）。",
  "# 所以它们只能是指向安装库目录 libzcjava.so 的链接。",
  "# 覆盖安装之后安装库目录会变、旧链接就断了，所以每次用之前都刷一遍（已经是那个目标就什么都不做）。",
  "zc_java_links() {",
  '  local home="$1" target="${ZCODE_NATIVE_DIR:-}/libzcjava.so"',
  '  if [ ! -d "$home/bin" ]; then',
  '    echo "这个项目的 JDK 里没有 bin/（装坏了？）：zc_dep_install jdk --force 重装一次。" >&2',
  "    return 1",
  "  fi",
  '  if [ -z "${ZCODE_NATIVE_DIR:-}" ] || [ ! -f "$target" ]; then',
  '    echo "找不到 Java 的启动器（ZCODE_NATIVE_DIR 没有设置，或安装包里没有 libzcjava.so）" >&2',
  "    return 127",
  "  fi",
  "  local tool link",
  "  for tool in java javac jar keytool jshell jmod jlink; do",
  '    link="$home/bin/$tool"',
  '    if [ -L "$link" ] && [ "$(readlink "$link")" = "$target" ]; then continue; fi',
  '    rm -f "$link" && ln -s "$target" "$link" || { echo "改不了 ${link}（这个项目的 JDK 目录不能写？）" >&2; return 1; }',
  "  done",
  "}",
  "# JDK 里的工具：先确保这个项目装了 JDK，再交给启动器（java、javac、jar、keytool、jshell 都是 files/bin 里指向启动器的链接）。",
  "zc_java_tool() {",
  "  local tool=\"$1\" home",
  "  shift",
  "  if ! type -P \"$tool\" >/dev/null 2>&1; then",
  '    echo "${tool}：这个安装包里没有 Java 的启动器（files/bin/${tool} 不在）" >&2',
  "    return 127",
  "  fi",
  '  home="$(zc_dep_ensure jdk)" || return $?',
  '  zc_java_links "$home" || return $?',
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
  "# Gradle 的改道脚本（谷歌 / Maven Central / Gradle 插件仓库 → 阿里云镜像）：每个项目一份，放在它的 Gradle 缓存里",
  "# （GRADLE_USER_HOME/init.d/），清项目缓存时一起清掉。脚本正文在引擎包里（build-tools/gradle-mirrors.gradle），",
  "# 里面第一行的版本标记还在就不覆盖——用户自己改过的照旧生效。",
  "zc_gradle_mirrors() {",
  '  local init="$1/gradle-home/init.d"',
  '  local source="$ZCODE_ENGINE_DIR/build-tools/gradle-mirrors.gradle"',
  '  local file="$init/zcode-mirrors.gradle"',
  '  if [ -z "$ZCODE_ENGINE_DIR" ] || [ ! -f "$source" ]; then',
  '    echo "gradle：引擎包里没有改道镜像的脚本（${source}），下载会卡在谷歌的仓库上。重启一次涂鸦zcode 试试。" >&2',
  "    return 1",
  "  fi",
  '  if [ -f "$file" ] && grep -qx "// zcode-mirrors v1" "$file" 2>/dev/null; then return 0; fi',
  '  mkdir -p "$init" || return 1',
  '  cp "$source" "$file" || return 1',
  "}",
  "# Gradle：不用常驻的守护进程（--no-daemon，编完就退）。但 Gradle 9 即使这样也会另起一个「单次守护进程」来真正干活：",
  "# 启动它的这个 Java 没带它要求的探针，它不肯在同一个进程里编（2026-12-11 平板上的构建日志和电脑上的对照实验都看到了）。",
  "# 所以编安卓工程的是它另起的那个 java，这里启动的这个只负责转发输出；那个 java 同样是经 <JDK>/bin/java 这个链接",
  "# （zc_java_links 刷的）去启动器的，照样受内存预算管。",
  "# Gradle 的缓存（GRADLE_USER_HOME）也放在这个项目的缓存目录下。",
  "#",
  "# 每次构建都告诉它这几件事：",
  "#   ANDROID_HOME=安卓 SDK 骨架（第一次用时几秒钟拼出来，装在项目缓存里）；",
  "#   android.aapt2FromMavenOverride=骨架里那个叫 aapt2 的链接（安卓插件只认这个名字，而且它不会自己去下 x86 的 aapt2）；",
  "#   android.builder.sdkDownload=false：缺东西就直接报缺什么，不去下载（下回来的原生工具在安卓上也跑不了）；",
  "#   org.gradle.jvmargs：真正干活的那个 java 的参数。Gradle 的默认值是堆 512MB，从头编一个 Kotlin + Compose 工程不够",
  "#     （2026-12-11 平板实测：打包 APK 那一步 OutOfMemoryError）。这里只把元空间放大到 512MB，堆故意不写：",
  "#     堆由启动器按预算在 1024–1536MB 之间定（ZCODE_JAVA_XMX=auto，那个进程会继承；放不下 1024 就拒绝启动，",
  "#     并说清「关掉别的任务再试」）。写了堆反而坏事——启动器见命令里已经有 -Xmx 就照它来，不再按预算定。",
  "#     它会盖过工程 gradle.properties 里的 org.gradle.jvmargs。",
  "#   关文件监听、工作线程限 2、Kotlin 编译器放在 Gradle 自己的进程里跑（少起一个进程）。",
  "gradle() {",
  "  local home jdk sdk cache",
  '  jdk="$(zc_dep_ensure jdk)" || return $?',
  '  home="$(zc_dep_ensure gradle)" || return $?',
  '  sdk="$(zc_dep_ensure android-sdk)" || return $?',
  '  cache="$(zc_project_cache)" || return 1',
  '  zc_java_links "$jdk" || return $?',
  '  zc_gradle_mirrors "$cache" || return $?',
  '  GRADLE_USER_HOME="$cache/gradle-home" ANDROID_HOME="$sdk" ANDROID_SDK_ROOT="$sdk" \\',
  '    ZCODE_JDK_HOME="$jdk" ZCODE_JAVA_TOOL=java ZCODE_JAVA_XMX=auto \\',
  '    command java -cp "$home/lib/gradle-launcher-"*.jar org.gradle.launcher.GradleMain \\',
  '      --no-daemon --no-watch-fs --max-workers=2 \\',
  '      "-Dorg.gradle.jvmargs=-XX:MaxMetaspaceSize=512m" \\',
  '      -Pkotlin.compiler.execution.strategy=in-process \\',
  '      -Pandroid.aapt2FromMavenOverride="$sdk/aapt2" \\',
  '      -Pandroid.builder.sdkDownload=false "$@"',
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
