---
name: cli-jdk
description: "在手机上使用外置完整版 JDK 21（Temurin，arm64 Linux）：jdk 与 jdk-javac / jdk-jlink 等入口怎么调、堆参数 -Xmx1024m 与两档内存建议、中文输出与文件名编码、jdk-cache 依赖缓存、窄权限边界、和项目级 JDK 17 的分工、jlink 镜像怎么跑、失败怎么回话。这份技能随外置 JDK 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 JDK，且任务涉及编译或运行 Java 代码、需要 javap / javadoc / jlink / jmod / jshell 等完整版工具、或要用 JDK 21 语法时使用。"
---

# 外置 JDK 21（完整版 Temurin）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「JDK（外置）」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：完整版 OpenJDK 21.0.13.1 LTS（Temurin / Adoptium，glibc 版）：javac、jar、javap、javadoc、jmod、jlink、keytool、jshell 全套都在。下载约 **196 MB**、装好约 **346 MB**。
- **设备建议**：**建议 12 GB 内存及以上的手机使用。**
- **控制权**：安装、卸载和开关**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。它有两档（省着用 / 大活优先），档位只是给你选 JDK 的建议。

---

## 一、和项目级 JDK 17 的分工（重要）

手机上有两个 JDK，**并存、互不相干**：

| | 本工具（外置 JDK 21） | 项目级 JDK 17 |
|---|---|---|
| 版本 | 21.0.13.1 完整版 | 17.0.21.1 裁剪版 |
| 入口 | `jdk` / `jdk-javac` 等（见下节） | `java` / `javac` / `jar` / `keytool` 等 |
| 工具 | 全套（javap / javadoc / jlink / jmod / jshell 都有） | 裁剪版只留了少数几个 |
| 位置 | 设置 → CLI，全局一份 | 每个项目的依赖缓存里各一份 |

**本工具不接管 `java` / `javac` / Gradle / `zc build` 这些名字**——项目级 JDK 17 管着它们，写 Android 工程、跑 Gradle 照旧走老入口，不要为了用这个工具去改工程的 JDK 配置。要用完整版工具或 JDK 21 语法，用下面的入口。

---

## 二、入口

主入口 `jdk` 直接就是 java 本体：

```bash
jdk -version
jdk Hello
jdk -jar app.jar
```

其余工具一个入口一个函数，名字都带 `jdk-` 前缀：

| 入口 | 就是 | 例子 |
|---|---|---|
| `jdk-javac` | javac | `jdk-javac Hello.java` |
| `jdk-jar` | jar | `jdk-jar cf out.jar -C classes .` |
| `jdk-javap` | javap | `jdk-javap -c Foo` |
| `jdk-javadoc` | javadoc | `jdk-javadoc -d doc src/…` |
| `jdk-jmod` | jmod | `jdk-jmod list lib.jmod`；`jdk-jmod create --class-path out lib.jmod`（`out` 里要有 `module-info.class`，而且类不能在默认包里，不然它直接报错） |
| `jdk-jlink` | jlink | `jdk-jlink --add-modules java.base --output myjre` |
| `jdk-keytool` | keytool | `jdk-keytool -genkeypair -keystore ks.p12` |
| `jdk-jshell` | jshell | `echo '1+1' | jdk-jshell -s` |

用 `cli_run` 调时用 `program` 选入口：

```json
{ "name": "jdk", "program": "jdk-javac", "args": ["Hello.java"], "timeoutMs": 300000 }
```

四条硬规矩：

1. **`jdk javac Hello.java` 不可用**——`jdk` 就是 java，`javac` 会被当成类名。工具用对应的 `jdk-*` 入口。
2. **`zc_cli` 只认主程序**：`zc_cli jdk …` 等价于 `jdk …`；它没有 program 参数，工具入口用对应的 `jdk-*` 函数。
3. **不要自己去跑 `<工具目录>/bin/javac` 这类 launcher 路径**——不经启动器、直接拿加载器跑会报 `Could not determine application home`；经启动器能起来，但入口平时替你补的那组参数（临时目录、无界面、编码、堆上限）它一样都没有：临时文件没地方放、中文文件名会坏。每个入口实质是 `java -m <模块>/<Main>`（映射和参数都替你拼好了），统一走入口。
4. **写进脚本文件时函数就不在了**：照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器调 `files/cli/jdk/bin/java`，最前面带上 `LC_ALL=C.UTF-8`（不然中文文件名会变成 `????`），并把入口平时替你补的那组参数自己带上（它们要排在 `-m` 前面）：`-Djava.io.tmpdir=<工具的家>/tmp -Djava.awt.headless=true -Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -Djdk.lang.Process.launchMechanism=fork -Xmx1024m`，后面再接 `-m <模块>/<Main>` 和你的参数（模块名照上表的入口换；`javac` 前面还要加 `--add-modules ALL-DEFAULT`）。工具的家是 App 数据目录下的 `files/cli-home/jdk`。

---

## 三、堆参数与内存

- 入口**固定补 `-Xmx1024m`**；你自己的参数里带了任何一个堆参数（`-Xmx` / `-Xms` / `-XX:MaxRAMPercentage` / `-XX:MaxRAM`）时入口就不补，你的生效。要更大的堆自己给，例如 `jdk -Xmx2g Hello`。
- **档位只是选 JDK 的建议，不改任何参数**——不要指望切档位能调堆。
- 启动前过 45% 内存预算，不够直接拒（退出码 126，stderr 里有「内存不够，不启动」的人话提示）；经 `cli_run` 跑还有 3 GB 的运行期看门狗（退出码 125）。**一次只跑一个大活**：编译大工程 / jlink / Gradle，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。

---

## 四、中文与编码

- 入口已经补好了编码参数（`-Dstdout.encoding=UTF-8`、`-Dstderr.encoding=UTF-8`、`-Dfile.encoding=UTF-8`、`-Dsun.jnu.encoding=UTF-8`）和 UTF-8 locale 数据：**中文输出和中文文件名直接就是正常的，不用自己加参数**。真遇到问号，多半是跑错了程序（不是本工具的入口），先查那个。
- 临时目录也已补好（`-Djava.io.tmpdir` 指到工具自己的家），不用管 TMPDIR。

---

## 五、依赖缓存与窄权限

- **jdk-cache**：Maven / Gradle 这类下载的缓存落在本项目依赖目录的 `jdk-cache`（`~/.zcode/projects/<哈希>/jdk-cache`），按项目隔离，用户在「设置 → 项目管理 → 项目依赖」里看得到、一键清得掉。不要把它改指到工作区里。
- **窄权限**：能读写当前工作区、工具自己的家（`files/cli-home/jdk`）和本项目的 `jdk-cache`；只读自己的程序目录、glibc 运行库、证书和系统目录。**碰不到 Download（下载文件夹）、别的项目、别的工具的家、引擎其余目录、日志、App 配置和凭据**。即使文件范围开了「整个存储」，外置工具依然走窄规则。
- HTTPS 用 JDK 自带的 cacerts 照常校验，**严禁关闭证书校验**（不要给 `-Dtrust.url` 之类绕证书的参数，也不要换不明来源的仓库）。

---

## 六、jlink 生成的镜像

`jdk-jlink` 生成的自定义运行时镜像里的 `bin/java` 是 glibc 程序，**直接执行会失败**（安卓没有 glibc 加载器）。要跑镜像里的程序：把镜像放在当前工作区里，照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器加载；多数场景直接用本工具的 `jdk` 跑同一个程序就够了，做镜像前先确认真的需要。

---

## 七、退出码

| 码 | 含义 |
|---|---|
| 0 | 正常 |
| 126 | 启动前被拒：内存预算不够 / 工具被停用 / 工作区不合法 |
| 127 | 没装、入口名写错或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 其它 | 程序自己的退出码，原样透传 |

## 八、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；说明建议 12 GB 内存及以上的手机使用；等其他重任务结束再试、或让用户换大堆前先掂量 |
| 退出码 126（提示已停用） | 用户把「JDK（外置）」的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 127 | 没装、入口名写错或程序文件不在 | 对照第二节入口表检查名字；没装就告知去「设置 → CLI」安装（下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上）；你没有安装工具 |
| 自己拼了 `<工具目录>/bin/javac` 这类路径来跑 | 绕过了入口：入口补的那组参数一个都没有（临时目录、编码、堆上限），`jdk javac …` 则是把 `javac` 当成了类名 | 改用 `jdk-javac` 等入口，不要自己拼工具目录里的路径 |
| 跑 jlink 镜像里的 `bin/java` 报 No such file or directory | 镜像里的 java 是 glibc 程序，不能直接执行 | 按第六节经启动器加载，或改用本工具的 `jdk` 跑 |
| 编译 / 运行报 unsupported class file version | 用项目级 JDK 17 跑了 JDK 21 编出来的 class（或反过来） | 说清两个 JDK 的分工；要用 JDK 21 就全用本工具的入口，别混着跑 |
| 中文输出 / 文件名变问号 | 跑的不是本工具的入口（编码参数是入口补的） | 确认用的是 `jdk` / `jdk-*` 入口；还不好就把报错原文告诉用户 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 编译大工程、jlink 耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行方式，分步编译 |
