---
name: cli-jdk
description: "在手机上使用外置完整版 JDK 21（Temurin，arm64 Linux）：jdk 与 jdk-javac / jdk-jlink 等入口怎么调、堆参数 -Xmx1024m 与两档内存建议、中文输出与文件名编码、jdk-cache 依赖缓存、窄权限边界、和项目级 JDK 17 的分工、jlink 镜像怎么跑、失败怎么回话。这份技能随外置 JDK 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 JDK，且任务涉及编译或运行 Java 代码、需要 javap / javadoc / jlink / jmod / jshell 等完整版工具、或要用 JDK 21 语法时使用。"
---

# 外置 JDK 21（完整版 Temurin）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「JDK（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 OpenJDK 21.0.13.1（不升版，新能力另立新工具）。

- **装了什么**：完整版 OpenJDK 21.0.13.1 LTS（Temurin / Adoptium，glibc 版）：javac、jar、javap、javadoc、jmod、jlink、keytool、jshell 全套都在。下载约 **196 MB**、装好约 **346 MB**。
- **设备建议**：**建议 12 GB 内存及以上的手机使用。**
- **控制权**：安装、卸载、开关和换档全由用户在「设置 → CLI」做。它有两档，**档位只是给你选 JDK 的建议**，不改权限也不改参数。

---

## 一、和项目级 JDK 17 的分工

手机上有两个 JDK，**并存、互不相干**：本工具是外置完整版 OpenJDK 21（全套工具、工具本体全局一份，Gradle / Maven / Android 缓存按项目）；项目级 JDK 17 是每个项目依赖缓存里的裁剪版，入口 `java` / `javac` / `jar` / `keytool` 等。**本工具不接管 `java` / `javac` / `Gradle` / `zc build`**——写 Android 工程、跑 Gradle 照旧走 `java-projects` 技能里的项目级 JDK 17，不要为了用这个工具去改工程的 JDK 配置。要用完整版工具或 JDK 21 语法，用下面的 `jdk` / `jdk-*` 入口。详细分工和 Gradle 规则见 `java-projects`。

---

## 二、入口

主入口 `jdk` 直接就是 java 本体：`jdk -version`、`jdk Hello`、`jdk -jar app.jar`。其余工具一个入口一个函数，名字带 `jdk-` 前缀：

| 入口 | 就是 | 例子 |
|---|---|---|
| `jdk-javac` | javac | `jdk-javac Hello.java` |
| `jdk-jar` | jar | `jdk-jar cf out.jar -C classes .` |
| `jdk-javap` | javap | `jdk-javap -c Foo` |
| `jdk-javadoc` | javadoc | `jdk-javadoc -d doc src/…` |
| `jdk-jmod` | jmod | `jdk-jmod list lib.jmod`；`jdk-jmod create --class-path out lib.jmod`（`out` 里要有 `module-info.class`） |
| `jdk-jlink` | jlink | `jdk-jlink --add-modules java.base --output myjre` |
| `jdk-keytool` | keytool | `jdk-keytool -genkeypair -keystore ks.p12` |
| `jdk-jshell` | jshell | `echo '1+1' \| jdk-jshell -s` |

用 `cli_run` 调时用 `program` 选入口：

```json
{ "name": "jdk", "program": "jdk-javac", "args": ["Hello.java"], "timeoutMs": 300000 }
```

**脚本 / 构建系统写法**：交互 shell 的 `jdk*` 函数不在时，走统一入口 `zc-tool run --program bin/java`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本仍推荐完整路径）。**第一期入口不会自动补 JVM 参数和 `LC_ALL`**，要自己写全（参数顺序：JVM 参数 → 入口前置参数 → 用户参数；`-m` 之后的全是程序参数）：

```bash
JVM_TMP="$ZCODE_P26_APP_DIR/files/cli-home/jdk/tmp"
LC_ALL=C.UTF-8 "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/java jdk \
  -Djava.io.tmpdir="$JVM_TMP" -Djava.awt.headless=true -Dfile.encoding=UTF-8 \
  -Dsun.jnu.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 \
  -Djdk.lang.Process.launchMechanism=fork -Xmx1024m -m jdk.compiler/com.sun.tools.javac.Main Hello.java
```

（`jdk-javac` 在 `-m` 前还要加 `--add-modules ALL-DEFAULT`；模块名见上表：`jdk.jartool/sun.tools.jar.Main`、`jdk.jdeps/com.sun.tools.javap.Main`、`jdk.javadoc/jdk.javadoc.internal.tool.Main`、`jdk.jlink/jdk.tools.jmod.Main`、`jdk.jlink/jdk.tools.jlink.internal.Main`、`java.base/sun.security.tools.keytool.Main`、`jdk.jshell/jdk.internal.jshell.tool.JShellToolProvider`。）退出码 125 用法 / 126 拒绝 / 127 没装或缺东西。

五条硬规矩：

1. **`jdk javac Hello.java` 不可用**——`jdk` 就是 java，`javac` 会被当成类名。用对应的 `jdk-*` 入口。
2. **`zc_cli` 只认主程序**：`zc_cli jdk …` 等价于 `jdk …`；它没有 `program` 参数，工具入口用对应的 `jdk-*` 函数。
3. **不要自己去跑 `<工具目录>/bin/javac` 这类 launcher 路径**——不经启动器直接跑会报 `Could not determine application home`；经启动器能起来，但入口平时补的参数（临时目录、无界面、编码、堆上限）一样都没有，中文文件名会坏。统一走入口。
4. **写进 `.sh` 脚本或构建系统时**用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/java jdk …` 完整写法，别直接写 `jdk` / `jdk-javac`（函数不在）。
5. **不要把长输出整段打印**：`cli_run` 的 stdout、stderr 各截断 200 KB；默认超时 120 秒、上限 600 秒。

---

## 三、堆参数、内存与编码

- 入口**固定补 `-Xmx1024m`**；你自己的参数里带了任何一个堆参数（`-Xmx` / `-Xms` / `-XX:MaxRAMPercentage` / `-XX:MaxRAM`）时入口就不补，你的生效。要更大的堆自己给，例如 `jdk -Xmx2g Hello`。**档位只是选 JDK 的建议，不改任何参数**。
- 启动前过 **45% 内存预算**，不够直接拒（退出码 126）；经 `cli_run` 跑还有 **3 GB** 的运行期看门狗（退出码 **125**）。**一次只跑一个大活**（别和媒体、ffmpeg、Rust / Dart / C# 大编译、Python / R / Octave 大计算同时跑）。`cli_run` 默认 120 秒、上限 600 秒，编译大工程 / jlink 记得调大 `timeoutMs`。
- **中文与编码**：入口已经补好了编码参数（`-Dstdout.encoding=UTF-8`、`-Dstderr.encoding=UTF-8`、`-Dfile.encoding=UTF-8`、`-Dsun.jnu.encoding=UTF-8`）和 UTF-8 locale 数据，**中文输出和中文文件名直接正常，不用自己加参数**。真遇到问号，多是跑错了程序（不是本工具的入口）。临时目录也已补好（`-Djava.io.tmpdir` 指到工具自己的家），不用管 TMPDIR。

---

## 四、依赖缓存、窄权限与 jlink

- **jdk-cache（项目级依赖）**：启动器把 `GRADLE_USER_HOME` 指到 `jdk-cache/gradle-home`、`MAVEN_OPTS` 指到 `-Dmaven.repo.local=<项目>/jdk-cache/maven-repository`、`ANDROID_USER_HOME` 指到 `jdk-cache/android-home`。都在本项目 `~/.zcode/projects/<哈希>/jdk-cache` 下，按项目隔离，在「设置 → 项目管理 → 项目依赖」里看得到、一键清得掉。不要改指到工作区或工具家。
- **窄权限**：能读写当前工作区、工具自己的家（`files/cli-home/jdk`）和本项目的 `jdk-cache`（上面三个环境变量指向的目录）；只读自己的程序目录、glibc 运行库、证书和系统目录。**碰不到 Download、别的项目、别的工具的家、引擎其余目录、日志、App 配置和凭据**；即使开了「整个存储」仍走窄规则。通用规则见 `cli`。
- HTTPS 用 JDK 自带的 cacerts 照常校验，**严禁关闭证书校验**（不要给 `-Dtrust.url` 之类绕证书的参数，也不要换不明来源仓库）。
- **jlink 生成的镜像**：镜像里的 `bin/java` 是 glibc 程序，**直接执行会失败**（安卓没有 glibc 加载器）。要在当前工作区里经启动器加载；**`zc-tool run --program` 第一期只认工具目录里的程序、不认工作区产物**，所以 jlink 镜像仍按旧办法（`libzccli.so` + 启动器要求的环境）加载，或直接用本工具的 `jdk` 跑同一个程序——多数场景不需要做镜像。

---

## 五、JNI：用 `cc jdk` 编 native 库给 Java 加载

外置 JDK 可以编 JNI 库（**纯 C**，零依赖、不链 `libjvm`）：

```bash
jdk-javac -h headers Foo.java        # 在工作区生成 headers/Foo.h
"$ZCODE_NATIVE_DIR/libzctool.so" cc jdk -Iheaders Foo.c -o lib/libfoo.so
```

```java
static { System.load(new java.io.File("lib/libfoo.so").getAbsolutePath()); }
```

- `cc jdk` 自动带上 JDK 的 `include` 和 `include/linux`（`jni.h` / `jni_md.h` 都能找到）以及 glibc 头；只收 `.c` / `.i` / `.o` / `.a`，拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared`；`-I` 必须是工作区里的相对路径，`-o` 必须是工作区里的相对 `.so`。
- **加载写法用 `System.load` 并给工作区里的绝对路径**（`loadLibrary` 依赖 `java.library.path`，不保证找得到）。**不要链接 `libjvm`**（产物必须零 `DT_NEEDED`）。
- **`cc` 不能当工具内部的编译器**：`javah` / 构建脚本自己调 `cc` / `make` 编译 C 会失败（窄权限读不到工具链），改成模型分步做：先用 `cc jdk` 编好库，再编 / 跑 Java。

---

## 六、内置命令、转递与 `ProcessBuilder`

- **`builtin` 只放行第一批十个**：`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`。Java 程序 / 构建脚本里可能用到 `git`、`make`、`node`、`zip`、`xz`、`7zz`、`jq`、`rg`、`tree`、`patch`；工具进程 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`（`files/bin` 有这些命令），但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 也不是自动拦截器；**`ProcessBuilder` 仍必须显式写成**：

  ```java
  new ProcessBuilder("$ZCODE_NATIVE_DIR/libzctool.so", "builtin", "git", "status")
  ```

  内置子进程跑整机护栏，白名单不是隔离。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的不能保证成功（如 Java 程序里起 `bash` / `cc`；Gradle 调 `node` 不会自动走 `builtin`——工具进程 `PATH` 里有 `files/bin/node`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 不是自动拦截器），需要时显式用 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin node …` 或改成模型分步做。

---

## 七、退出码与失败回话

通用退出码：0 正常；126 被拒（内存预算 / 停用 / 工作区不合法）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 会报）；其它原样透传。通用证书、权限、超时回话见 `cli`。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；说明建议 12 GB 及以上；等其他重任务结束再试 |
| 退出码 126（提示已停用） | 用户关了「JDK（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 127 | 没装、入口名写错或程序文件不在 | 对照入口表检查名字；没装就告知去「设置 → CLI」安装（下载约 196 MB、装好约 346 MB，建议 12 GB 及以上） |
| 自己拼了 `<工具目录>/bin/javac` 路径来跑 | 绕过了入口：临时目录、编码、堆上限都没有；`jdk javac …` 把 `javac` 当成类名 | 改用 `jdk-javac` 等入口，不要自己拼工具目录路径 |
| 跑 jlink 镜像里的 `bin/java` 报 No such file or directory | 镜像里的 java 是 glibc 程序，不能直接执行 | 按第四节经启动器加载，或改用 `jdk` 跑 |
| 编译 / 运行报 unsupported class file version | 项目级 JDK 17 与 JDK 21 混用 | 说清两个 JDK 的分工；用 JDK 21 就全用本工具入口 |
| 中文输出 / 文件名变问号 | 跑的不是本工具入口（编码参数由入口补） | 确认用的是 `jdk` / `jdk-*` 入口；还不好就把原文告诉用户 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 编译大工程、jlink 耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run` 分步 |
