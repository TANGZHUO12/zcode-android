---
name: java-projects
description: 在这台安卓手机上写、编译、运行 Java / Kotlin / Gradle，也能直接编出安卓 App（APK）。JDK、Kotlin、Gradle、安卓 SDK 骨架是项目级依赖，第一次用时自动装好。纯 Java + XML 用 zc build；Kotlin / Compose / AndroidX 用 zc init --gradle 再 gradle assembleDebug。要编 Java、跑 javac、编 Kotlin、做安卓 App 时看这一份。
---

# Java / Kotlin / Gradle / 安卓 App

这台手机上的涂鸦zcode 带一个很小的 Java 启动器（`java`、`javac`、`jar`、`keytool`、`jshell`，以及 Gradle 会直接执行的
`jmod` / `jlink`，都是它）。**JDK 本身不在安装包里**：
它是「项目级依赖」，每个项目第一次用到时各下载一份（下载约 92MB，转换后约 148MB），放在这个项目的缓存目录下
（`~/.zcode/projects/<名字>/deps/jdk`，`<名字>` 是项目根目录路径的 sha256 前 16 位），和这个项目的 `node_modules` 一样，
在「设置 → 项目管理」里一起看大小、一起清理。Kotlin 编译器、Gradle、安卓 SDK 骨架同样（87 / 129MB / 约 1.5MB）。

**这台手机上有两套 JDK，并存、互不相干**。上面这些名字（`java` / `javac` / `jar` / `keytool` / `jshell`）、Gradle 和 `zc build` 走的都是
**项目级 JDK 17**（裁剪版，本技能讲的就是它）。**外置 JDK 21**（完整版 OpenJDK 21.0.13.1 LTS，Temurin；用户在「设置 → CLI」里装「JDK（外置）」）
不接管这些名字，只用自己的 `jdk` / `jdk-*` 入口（`jdk` 就是 java，`jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell` 带前缀；`jdk javac …` 这种写法不可用）。要用完整版工具或 JDK 21 的语法才去用它——入口、包名、分工和 JNI 细节见随行技能 `cli-jdk`。外置 JDK 21 的工具本体是全局一份，但它的 Gradle / Maven / Android 用户缓存按项目隔离：`GRADLE_USER_HOME`、`MAVEN_OPTS`（Maven 本地仓库）、`ANDROID_USER_HOME` 分别指到当前项目 `jdk-cache` 下的 `gradle-home` / `maven-repository` / `android-home`，在「设置 → 项目管理 → 项目依赖」里按项目清理。

    java -version                 # 第一次会自动下载 JDK，要等一会儿（有进度）
    javac -encoding UTF-8 -d out Hello.java
    java -cp out Hello
    kotlinc Hello.kt                # 编 Kotlin（第一次自动下载 Kotlin 编译器）
    gradle assembleDebug            # 编安卓工程（第一次自动下载 Gradle 和 SDK 骨架）

> 这里说的是 **Java / Kotlin / 安卓 App**。写 C 程序、用 Go 工具链看 `c-go-projects` 技能（`cc` / `make`、`go build`），那是另外几套；要写 Rust 用外置 Rust（「设置 → CLI」里装，见 `cli-rust` 技能）。

## 两条路：先分清用户要哪种 App

| 用户要的 | 用什么 | 为什么 |
|---|---|---|
| 纯 Java + XML 资源的小 App | `zc init 名字` → 改 `src/`、`res/` → `zc build 名字` | 自带的 aapt2 / d8 / apksigner / javac 一条龙，最省事 |
| Kotlin / Compose / AndroidX、或者现成的 Gradle 工程 | `zc init 名字 --gradle`（新建）或直接用用户的工程 → `gradle assembleDebug` | 这些要靠安卓 Gradle 插件处理资源、依赖、Kotlin 编译，`zc build` 做不了 |

**`zc build` 对 Gradle 工程会直接拒绝**，并让你 `cd 进去跑 gradle assembleDebug`——别改 `zc.json` 硬塞，也不要自己写一套编译脚本。

## 依赖从哪来、装不上怎么办

这一节说的 JDK 是**项目级 JDK 17**。`zc_dep_*` 的**包名 `jdk`** 和外置 JDK 的**命令入口 `jdk`**（跑 `jdk -version` 的那个）只是重名：
前者是这个项目依赖里的包，归 `zc_dep_*` 管；后者是用户在「设置 → CLI」里装的外置工具，`zc_dep_*` 管不了它，它也不是项目级依赖。

1. 默认从公开外源下载（JDK 是 Termux 仓库的 openjdk-17 原始包，从国内镜像下，下载后在项目缓存里按固定步骤转换；Kotlin / Gradle 是 JetBrains / Gradle 官方，Gradle 还有腾讯镜像）。某个源连续 15 秒没数据或太慢会自动换下一个。
2. 默认源慢时，**你可以自己测/选镜像**：先用 `zc_dep_sources jdk` 看清单，再用 `zc_dep_install jdk --url <镜像根地址或主包地址>` 指定你测过更快的那个；装之前校验值必须对得上（版本和 sha256 不能变）。
3. 都不行时**你可以自己找同一个文件**（别的镜像、用户给的路径、用户已经下好的文件），放到工作区或下载文件夹，然后：

       zc_dep_install jdk --source <文件路径>        # 包名：jdk（项目级 JDK 17，不是外置 JDK 的入口 jdk）、kotlin、gradle、android-sdk；Python 的包组 py-data（画图）、py-pdf（PDF）、py-db（连数据库）、py-office（改 Word / PPT），见 python-run

   **来源可以换，校验不能省**：版本和 sha256 写死在 App 的清单里（`zc_dep_sources jdk` 能看到），对不上不会装，并会说清差在哪。
4. 看装了什么、装在哪：`zc_dep_status`、`zc_dep_dir jdk`。

## 安卓 App 一：纯 Java + XML（`zc` 那套）

    zc init demo            建一个最小工程
    （改 src/ 和 res/ 里的代码）
    zc build demo           编出 demo/build/<应用名>.apk
    zc install demo/build/<应用名>.apk --launch      安装：系统会弹确认框，要用户自己点「安装」

工程结构：`zc.json`（包名、应用名、minSdk、targetSdk、版本）、`AndroidManifest.xml`、`src/<包名路径>/*.java`、
`res/`（strings、layout、drawable…，R 类自动生成）、`assets/`（原样打包）、`libs/`（纯 Java 的 jar）、`jniLibs/arm64-v8a/*.so`（只收**安卓 `.so`**——内置 GCC / TinyCC 编出来的产物，名字必须 `lib` 开头；`zc build` 会核对它们的 ELF / 架构，确认是安卓 bionic 库再放进 APK 的 `lib/arm64-v8a/`，不压缩、按 16 KB 对齐，安卓装上之后 `System.loadLibrary("名字")` 就能加载）、`build/`（中间产物）。

| 命令 | 做什么 |
|---|---|
| `zc init [目录] [--id 包名] [--name 应用名]` | 新建纯 Java 工程（已经有清单就拒绝，确实要覆盖加 `--force`） |
| `zc init [目录] --gradle` | 新建 **Kotlin + Compose** 工程（用 `gradle` 编，见下一节） |
| `zc build [目录]` | 编出 APK（只对纯 Java 工程）。出错时看 javac 的 `文件.java:行: 错误: …`，那几行就是原因 |
| `zc install <apk> [--launch]` | 请系统安装。**退出码 3** = 用户还没给涂鸦zcode「安装应用」的权限 |
| `zc install-status` | 上一次安装的结果：`pending`（弹窗还开着）/ `success` / `failure` + 原因 |
| `zc run [目录]` | 编 + 装 + 装完打开（只对纯 Java 工程） |
| `zc key` | 这台手机的签名密钥 |
| `zc doctor` | 体检：工具、JDK 链接、SDK 骨架、aapt2、改道镜像、内存预算 |
| `aapt2`、`d8`、`apksigner` | 单步工具，用法和官方的一样（`javac` 是项目级 JDK 17 的 javac，外置 JDK 21 的那个是 `jdk-javac`；单独编安卓代码时把 android.jar 放进类路径：`javac -cp "$ZCODE_BUILD_TOOLS_DIR/jars/android.jar" …`） |

纯 Java 这条路能做的：Java + XML + 安卓系统 API（minSdk 默认 24），可以带 `jniLibs/arm64-v8a/` 里的**安卓 `.so`**（用内置 GCC / TinyCC 编，见 c-go-projects；内置 CMake 工程的 `zcode_add_jni_library` 默认也输出到**项目根** `jniLibs/arm64-v8a`，正好是 `zc build` 的输入目录；`zc build` 会校验它是不是安卓产物——**外置 JDK 的 JNI 库不是这一套**，那是 glibc 库、用 `zc-tool cc jdk` 编、由 `System.load` 加载，不要放进 jniLibs）。
如果用内置 CMake 为 Gradle 工程出 JNI 库，显式传 `-DZCODE_JNI_OUT_DIR=<项目根>/app/src/main/jniLibs/arm64-v8a`（或在包含 `ZCodeHelpers.cmake` 前设置）；不要把外置 glibc 的 `.so` 混进 jniLibs。
**不能做** Kotlin、Compose、AndroidX、注解处理器、多模块——要这些就走下面的 Gradle。

### JNI：给外置 JDK 编原生库（`zc-tool cc jdk`）

外置 JDK 是 glibc 进程，内置 GCC / TinyCC / CMake 编的安卓 bionic `.so` 它加载不了；给外置 JDK 的 JNI 库要用统一入口的 `cc` 编（自动带 JDK 的 `include` 和 `include/linux` 头，产物零依赖，不能放进 jniLibs）：

    jdk-javac -h include Hello.java                 # 生成 JNI 头
    zc-tool cc jdk -Iinclude -Iinclude/linux native.c -o libnative.so
    # Java 里 System.load("<工作区绝对路径>/libnative.so")，不是 System.loadLibrary

只支持纯 C（不支持 C++）；细节见 `cli-jdk` 和 `cli` 的「统一入口」。

## 安卓 App 二：Kotlin / Compose（`zc init --gradle` + `gradle`）

    zc init hello --gradle           # 生成 Kotlin + Compose 工程
    cd hello && gradle assembleDebug # 编出 app/build/outputs/apk/debug/app-debug.apk
    zc install app/build/outputs/apk/debug/app-debug.apk --launch

### 版本天花板（模板里钉死的）

`zc init --gradle` 生成的模板是：安卓插件（AGP）**8.7.3** + Kotlin **2.0.21** + Compose BOM **2024.12.01** + Gradle 9.9.3 + JDK 17。
（这里的 Kotlin 2.0.21 是 Gradle 插件版本，Gradle 工程按 2.0 的语法写；单独用 `kotlinc` 命令时用的是项目里的
Kotlin 编译器 2.5.0，两者不是一回事。）

- `compileSdk` / `targetSdk` **只能写 35**：SDK 骨架只有 `platforms/android-35` 这一个平台。写 36/37 会报「依赖要求 compileSdk 36」，
  而接口包现在装不了。
- 安卓插件**别低于 8.6**（8.6 以下找不到接口 35）；也别轻易换更新的插件——它配套的 Compose 依赖要求更高的 compileSdk。
- 用户自己的工程版本更高、又非要在这台手机上编：先照报错如实说缺什么，不要硬改版本号去凑。

### 不要自己接线：`gradle` 函数已经做好了

`gradle` 是引擎提供的 shell 函数，每次调用都替你带上这些（**不要再设一遍，写重了反而出问题**）：

- `ANDROID_HOME` / `ANDROID_SDK_ROOT` 指到项目级的 SDK 骨架；
- `-Pandroid.aapt2FromMavenOverride=<骨架>/aapt2`（安卓插件只认这个名字，也不能让它去下 x86 的 aapt2）；
- `-Pandroid.builder.sdkDownload=false`（缺东西直接报缺什么，不去下载）；
- `--no-daemon --no-watch-fs --max-workers=2`、`-Pkotlin.compiler.execution.strategy=in-process`；
- 真正干活的那个 Java 的内存参数（`-Dorg.gradle.jvmargs=…`）；堆多大由启动器按这台设备的内存预算定（见下一节）；
- `GRADLE_USER_HOME` 指到这个项目的缓存（依赖缓存在 `gradle-home/` 下，**每个项目一份**，在「设置 → 项目管理」里清）；
- `init.d/` 里的阿里云改道脚本（谷歌 / Maven Central / Gradle 插件仓库 → 阿里云镜像）。

所以：**不要写 `sdk.dir`、不要设 `ANDROID_HOME`、不要加 `--daemon`、不要写 `./gradlew`**（模板也不生成 wrapper，
`gradlew` 那个脚本在安卓上跑不了——一律写 `gradle …`）。`gradle.properties` 里的 `org.gradle.jvmargs` 也不用写：
写了不生效，会被 `gradle` 命令按这台设备的内存给的那份盖过。

### 内存：不要写 `-Xmx`

堆由启动器按 45% 的内存预算在 **1024–1536MB** 之间自己定。**不要在命令里写 `-Xmx`，也不要在 `gradle.properties` 里写
`org.gradle.jvmargs`**（写了不生效，只会让人以为设对了），也不要同时跑两个 `gradle`。被拒绝启动时会说明原因——
照原文告诉用户「关掉别的任务再试」，不要自己调小堆去硬跑。

### 第一次构建慢，是正常的

第一次要下 Compose 那一套依赖（**约 220MB**，走阿里云镜像），加上编译，**要几分钟**；之后大部分是增量编译，一两分钟。
期间不要重复发同一条命令，也不要另起一个 `gradle`（两个一起跑会互相抢内存和缓存）。构建时内存峰值能到 1.7GB 左右，
提醒用户把别的后台应用关掉。

## 受控 JDB（zcode_jdb，16 个 `jdb_*` 工具）

Java 控制台 `main` 类需要断点、单步、看线程或局部变量时用内置 MCP `zcode_jdb`（16 个：`jdb_start`、`jdb_stop`、`jdb_restart`、`jdb_break`、`jdb_breakpoint_list`、`jdb_breakpoint_delete`、`jdb_continue`、`jdb_step`、`jdb_next`、`jdb_finish`、`jdb_backtrace`、`jdb_locals`、`jdb_print`、`jdb_threads`、`jdb_output`、`jdb_state`）。它是内置 MCP，不是外置 CLI，不在「设置 → CLI」，不占 17 个外置工具名额，没有 `jdb` shell 命令或 `cli_run` 调试入口。工具都不进免确认清单，**默认需要审批**（选「始终允许」后由 App 权限设置决定是否再询问）。只调试本工具自己启动的 JVM：不 attach 已有进程、没有 PID/host/port 参数、不能调 APK/ART，也不看 JNI 里的 C 代码。

- **引擎侧 broker 与可信工作区**：和 GDB 同构——模型侧每会话 stdio 代理只转发，真正的 JDI 会话、helper 和目标 JVM 在引擎（`:engine`）broker 里运行。工作区由 broker 按代理进程 `/proc` 的真实 cwd/pid+starttime/cmdline 核验（必须在 `workspace` 下一层，不回退 default，参数不能覆盖）。代理退出/被杀、死代理周期收割或引擎退出都会回收 helper 与目标的进程组；broker 有全局并发上限（默认最多 4 个调试会话）和按进程组 VmRSS 汇总的 RSS 预算看门狗（helper 进程组内非僵尸进程 VmRSS + 目标 JVM 独立进程组内非僵尸进程 VmRSS，不只算组长一个进程），原生启动器自身的内存预算检查也照常生效。
- **运行时必须显式选**：`runtime="project"` 用项目 JDK 17（class 主版本 ≤61；老项目缺 `libjdwp.so` 时先跑一次 `java -version` 或 `zc_dep_ensure jdk` 触发自动补文件，快路同时检查 instrument 与 JDWP 两库）；`runtime="external"` 用外置 JDK 21（class 主版本 ≤65，须已装且开关开着）。显式选择、不随档位切、不自动回退：未安装/停用/缺 `libjdwp.so`/class 版本超上限都明确失败，换 runtime 先问用户。
- **真实启动与反向 JDWP**：项目 JDK 走 `libzcjava.so`（目标 `-Xmx512m`、JDI helper `-Xmx256m`，环境白名单干净构造，原生护栏 `LD_PRELOAD=libzcguard.so` 与可信 `guard-rules.json` 强制 `enforce`、缺库/规则 fail closed）；外置 JDK 走 `libzctool run --program bin/java jdk`（目标 `-Xmx1024m`、helper `-Xmx256m` 加固定 `-D` 编码参数）。helper 在 `127.0.0.1` 随机回环端口开门岗监听；每次会话生成 256 位随机 `zcode.jdb.nonce` 以 `-Dzcode.jdb.nonce=...` 传给目标（`server=n,suspend=y` 主动连门岗，目标 JVM 不开放监听端口），`listen`/`spawn`/`accept` 分步，helper 逐帧校验后用 JDI 只读字段读取目标系统属性核对 nonce，一致才 `ready` 并关闭外部门岗监听（不读 `/proc/net/tcp`、fd 表或 `lsof`）。只加载导出的 JDI API 并编译为 Java 17 字节码（`--release 17`）。
- **项目 JDB 临时目录与依赖路径**：项目级 JDK 依赖本体仍在项目桶 `~/.zcode/projects/<项目桶>/deps/jdk`（`lib/libjdwp.so` 与依赖标记不动、调试临时文件绝不写进依赖目录）。项目 JDK 的 JDI helper 与目标 JVM 共用**本项目桶内、每次会话唯一**的临时目录 `~/.zcode/projects/<项目桶>/jdb-tmp/<launchId>`（`TMPDIR` 与 `ZCODE_JDK_TMP` 同指它，不再共用全局 `files/cache/jdb-tmp`）。工作区必须是拒绝 `..` 和软链的真实目录；`close`/`closeSync`/会话结束或启动失败在回收 helper 与目标两个进程组后**只清理本会话这一个子目录**（不跟随软链、不碰其它会话目录与依赖源文件）。`classPath` 允许的依赖根已精确收窄（不给整个项目桶）：项目 JDK 只认当前项目桶 `deps` 根与 `gradle-home` 两个明确目录；外置 JDK 只认项目桶 `jdk-cache` 下明确的 `gradle-home` 与 `maven-repository` 两个子目录。桶下 `jdb-tmp`、`python-debug-*`（如 `python-debug-libs`、`python-debug-tmp`）以及 `jdk-cache` 根本身都不允许进入 `classPath`（即使里面放了真实 `.class` 也会被拒）。
- **编译与 classpath**：调试编译必须带 `-g`（`javac -g -encoding UTF-8 -d out …`），否则 `jdb_locals` 报缺局部变量表。`mainClass` 写二进制类名（如 `demo.Main`）；`classPath` 给 1–128 个绝对真实路径（无 `..`、路径每一级都不能是软链、必须是真实目录或 `.jar`），只允许当前工作区或当前项目允许依赖根内（项目 JDK：`.zcode/projects/<项目桶>` 下的依赖/Gradle 缓存；外置 JDK：项目桶下 `jdk-cache`）。主类 `.class` 必须在某个**目录项**下唯一存在，不能只打包在 jar 里（jar 程序先解出类目录或把编译输出目录放进 `classPath`；jar 依赖可作其它条目）。不支持 `-jar` 或 jlink 自定义入口。
- **启动、断点与步进**：`jdb_start` 后是 `ready`（目标 JVM 在入口前挂起，不自动停在 `main`）；先 `jdb_break(className, line)` 再 `jdb_continue`。类未加载时断点是 `pending: true`（删除会连同 `ClassPrepareRequest` 一起删）。类已加载时的非可执行行直接报错；待类准备断点在类加载时放不下会移除该断点并在恢复结果里返回 `breakpointWarnings`，**不会中断整个会话**。断点/步进用 `SUSPEND_ALL` 并统一 `vm.resume()`，旧 `StepRequest` 清理后再建、触发后再清，避免多线程漏恢复或报重复 step。
- **安全查看**：「只读查看」指查看路径不调目标方法（无 `invokeMethod`/`newInstance`/`setValue`/`redefineClasses`、不调目标 `toString`），但 `jdb_continue`/`step` 运行的是目标代码本身。`jdb_locals`、`jdb_backtrace`（按区间最多取 32 帧）、`jdb_print` 固定读本次停住线程第 0 帧；`jdb_threads` 只读最多 128 个线程，不能切查看线程。`jdb_print` 只支持局部变量、`this.field` 字段链、非 `_` 开头的 `[非负整数]` 数组下标（每段最多一个 `[n]`）；**不支持**方法调用、赋值、算术、`arr[i]`、`arr.length`、负下标或切片。字符串按内部 `String.value`/`coder` 用纯 JDI 字段/数组只读接口有界拉取前缀（不整串拉取、不回退无界 `value()`，字段结构异常返回 `string unavailable`；截断若切在高代理回退一码元），其它自定义对象只给 `类名 id=…` 摘要，不展开字段。值深度上限 4、数组每项最多 16 个、字符串每条最多 2048 字符，并受每次结果总预算限制，超限标 `truncated`、不杀会话。
- **输出、超时与收尾**：`args` 只传给 `main(String[])`（放在 `mainClass` 之后；即使参数写 `-Xmx` 或 `-agentlib` 也不会变成 JVM 开关）；目标 stdin 忽略（无交互输入，数据用 `args` 或文件）。源码查看直接用普通文件工具读 `.java`（本组工具不含 `jdb_source` / `jdb_memory`）。单次恢复 `timeoutMs` 默认 60000（1000–120000 整数）毫秒，超时不杀 JVM，先看 `jdb_state`/`jdb_output`；非 stop 调用执行中会立即回「上一条操作还在进行」，而 `jdb_stop` 随时可立即回收并杀两组（`jdb_stop` 返回前新的 `jdb_start`/`jdb_restart` 明确拒绝而不交错返回误导成功）。`jdb_output` 增量读取并清空（每流约 64 KiB 有界缓冲，溢出计入 `dropped*Bytes`/`truncated`）。无异常断点，崩溃看输出和状态；`jdb_restart` 重放结构化断点（失败项列 `breakpointReplayErrors`）。生命周期另有兜底：helper 被杀时引擎杀目标进程组；helper stdin EOF（引擎死亡）、空闲 30 分钟或收到 stop 都会在限时内执行 `vm.exit(137)`/`dispose` 并结束 helper。MCP 服务超时 180 秒；不经 `cli_run`，无 `cli_run` 的 600 秒总超时与运行期看门狗。真机 bionic `libjdwp.so` 加载与外置 glibc JDWP 仍须以真机实测为准。

## 体检：`zc doctor`

`zc doctor` 查 9 项：aapt2、JDK 的 javac、d8、apksigner、JDK 里的 `javac` / `jmod` / `jlink` 链接、SDK 骨架、骨架里的 aapt2 链接、
Gradle 改道镜像、内存预算。哪一项不正常就照它给的那句话做：

- aapt2 单独验：`"$(zc_dep_dir android-sdk)/aapt2" version`（要能打印版本号）。
- SDK 骨架坏了、链接断了：`zc_dep_install android-sdk --force` 重拼一次（几秒钟，不下载）。

## 要注意的

1. **第一次用要下载**：`java` / `kotlinc` / `gradle` 第一次调用时会下载（几十 MB 到一百多 MB），会有进度；不要以为卡住了。
   一个项目装一次，之后同一个项目直接用。
2. **内存**：启动 Java 之前会算这个 App 所有后台进程的内存，超过设备内存的 45% 就**拒绝启动**并说明原因
   （这时关掉别的任务）。默认堆：javac / jar / keytool 这类 512MB，`java` 1GB，Gradle 由启动器在 1024–1536MB 之间定。
3. **子进程**：Java 起子进程用 `fork` 方式（启动器已经替你设好），`ProcessBuilder` 可以用。
4. **安装永远要用户在系统弹窗里点「安装」**，这是安卓的规定。调了 `zc install` 之后不要说「已经装好了」，
   要说「请在弹出的窗口里点安装」；之后用 `zc install-status` 确认（`pending` 是弹窗还在等用户点）。
5. 退出码 3 表示用户没开「安装应用」权限：到「设置 → 权限 → 安装自己编出来的 App」里打开，**不要反复重试**。
6. 签名用的是这台手机自己的本地密钥（相当于 debug.keystore），编出来的 App 只适合自己装；同一个 App 再次安装是覆盖，数据不丢。
7. 应用图标放 `res/mipmap-*/ic_launcher.png`，清单里写 `android:icon="@mipmap/ic_launcher"`。
8. 纯 Java 工程的界面用系统自带控件（LinearLayout、TextView、Button…），主题用 `@android:style/Theme.Material.Light` 这类系统的，没有 AppCompat。
9. **JDK 的补文件清单有两个**：`lib/libinstrument.so`（Gradle 构建 JVM 要加载）和 `lib/libjdwp.so`（受控 JDB 目标 JVM 的 JDWP 代理）。
   老项目在 `java` / `javac` / `gradle` 触发安装器 `ensure` 时按 `repairFiles` 缺哪个补哪个（快路同时查这两个库）；补的时候可能要下一次 92MB 的整包（同机之后的项目走共用缓存，不用再下；只按原 `.deb` 大小和哈希补文件，不动 JDK 其它文件）。
10. 清理：JDK / Kotlin / Gradle / SDK 骨架和依赖都在「设置 → 项目管理」里按项目清；不用的项目清掉能省几百 MB。

## 这几个是 shell 函数，写进脚本文件时

`java` / `javac` / `jar` / `keytool` / `jshell` / `kotlinc` / `gradle` / `zc` / `aapt2` / `d8` / `apksigner` / `zc_dep_*` 都只在模型的命令里存在，
脚本文件里没有；外置 JDK 的 `jdk` / `jdk-javac` 等 `jdk-*` 入口也是函数——脚本、构建系统里要调外置工具，一律走**统一入口 `zc-tool run`**（`"$ZCODE_NATIVE_DIR/libzctool.so" run --program <入口相对路径> <工具名> …`，见 `cli` 技能和 `cli-jdk`；JVM 补参和 `LC_ALL=C.UTF-8` 要自己带全）。`ZCODE_JDK_HOME` / `ZCODE_JAVA_TOOL` / `ZCODE_BUILD_TOOLS_CLI` 这些环境变量**只在模型 shell / 脚本里有效**——外置工具进程的环境过白名单，读不到它们。脚本里这样写：

    # zc 那套（会自动补 android.jar、-encoding UTF-8、--release 8）：最常见
    node "$ZCODE_BUILD_TOOLS_CLI" javac -d out src/*.java

    # 直接调 Java 启动器：叫哪个名字就跑哪个工具（这里用 ZCODE_JAVA_TOOL 指定；
    # 直接执行 libzcjava.so 这个名字时它当 java 用）。ZCODE_JDK_HOME 要给这个项目的 JDK 目录
    ZCODE_JDK_HOME="$HOME/.zcode/projects/<名字>/deps/jdk" ZCODE_JAVA_TOOL=javac "$ZCODE_NATIVE_DIR/libzcjava.so" -version

    # 外置 JDK（jdk / jdk-*）在脚本 / 构建系统里经统一入口调：
    "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/jdk-javac jdk -version

    # Gradle 在脚本里没有包装（不会自动带 SDK / 镜像 / 内存参数）：让模型在交互命令里跑 `gradle`；
    # 脚本要调外置工具（JDK / Python / Node 等）走 zc-tool run。**没把握就别把 gradle 写进脚本**。
