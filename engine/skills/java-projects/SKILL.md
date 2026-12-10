---
name: java-projects
description: 在这台安卓手机上写、编译、运行 Java / Kotlin / Gradle，以及直接编出安卓 App（APK）。JDK、Kotlin 编译器、Gradle 是项目级依赖：第一次用时自动下载（JDK 约 148MB、Kotlin 约 87MB、Gradle 约 129MB），之后这个项目一直用它。用户要编 Java、跑 javac/jar/keytool、编 Kotlin、用 Gradle，或者做安卓 App、写 Activity、改 APK、在本机安装自己编的程序时用这一份。
---

# Java / Kotlin / Gradle / 安卓 App

这台手机上的涂鸦zcode 带一个很小的 Java 启动器（`java`、`javac`、`jar`、`keytool`、`jshell` 都是它）。**JDK 本身不在安装包里**：
它是「项目级依赖」，每个项目第一次用到时各下载一份（下载约 92MB，转换后约 148MB），放在这个项目的缓存目录下
（`~/.zcode/projects/<名字>/deps/jdk`），和这个项目的 `node_modules` 一样，在「设置 → 项目管理」里一起看大小、一起清理。
Kotlin 编译器、Gradle 同样（87 / 129MB）。

    java -version                 # 第一次会自动下载 JDK，要等一会儿（有进度）
    javac -encoding UTF-8 -d out Hello.java
    java -cp out Hello
    kotlinc Hello.kt                # 编 Kotlin（第一次自动下载 Kotlin 编译器）
    gradle build --offline           # Gradle（第一次自动下载；不用守护进程）

> 这里说的是 **Java / Kotlin / 安卓 App**。写 C 程序、用 Go 工具链看 `c-go-projects` 技能（`cc` / `make`、`go build`），那是另外几套。

## 依赖从哪来、装不上怎么办

1. 默认从公开外源下载（JDK 是 Termux 官方仓库的 openjdk-17 原始包，下载后在项目缓存里按固定步骤转换；Kotlin / Gradle 是 JetBrains / Gradle 官方，Gradle 还有腾讯镜像）。某个源连续 15 秒没数据或太慢会自动换下一个。
2. 默认源慢时，**你可以自己测/选镜像**：先用 `zc_dep_sources jdk` 看清单，再用 `zc_dep_install jdk --url <镜像根地址或主包地址>` 指定你测过更快的那个；装之前校验值必须对得上（版本和 sha256 不能变）。
3. 都不行时**你可以自己找同一个文件**（别的镜像、用户给的路径、用户已经下好的文件），放到工作区或下载文件夹，然后：

       zc_dep_install jdk --source <文件路径>        # 包名：jdk、kotlin、gradle；Python 的包组 py-data（画图）、py-pdf（PDF）、py-db（连数据库）、py-office（改 Word / PPT），见 python-run

   **来源可以换，校验不能省**：版本和 sha256 写死在 App 的清单里（`zc_dep_sources jdk` 能看到），对不上不会装，并会说清差在哪。
4. 看装了什么、装在哪：`zc_dep_status`、`zc_dep_dir jdk`。

## 能做什么

- **Java**：完整的 Java 17（官方 javac、jar、keytool、jshell）。中文、emoji 的文件名和输出都正常，文件编码默认 UTF-8。
- **Kotlin**：K2JVMCompiler（2.5.0），可以编 Kotlin / Compose 源码（Compose 的库要自己用 Gradle 拉）。
- **Gradle**：9.9.3，在**当前进程**里跑（`--no-daemon` 已经替你加上），`GRADLE_USER_HOME` 在这个项目名下。
  第一次跑要联网拉依赖；国内慢的话在 `settings.gradle` 里换镜像。
- **安卓 App（Java + XML）**：`zc` 那套工具仍然在，但 `javac` 现在用的是上面这个 JDK（不再是 ECJ，Java 8 那套已经退役）。

## 安卓 App：`zc` 那套工具

    zc init demo            建一个最小工程
    （改 src/ 和 res/ 里的代码）
    zc build demo           编出 demo/build/<应用名>.apk
    zc install demo/build/<应用名>.apk --launch      安装：系统会弹确认框，要用户自己点「安装」

工程结构：`zc.json`（包名、应用名、minSdk、targetSdk、版本）、`AndroidManifest.xml`、`src/<包名路径>/*.java`、
`res/`（strings、layout、drawable…，R 类自动生成）、`assets/`（原样打包）、`libs/`（纯 Java 的 jar）、`jniLibs/arm64-v8a/*.so`（C/C++ 编出来的原生库，名字必须 `lib` 开头；`zc build` 会把它们放进 APK 的 `lib/arm64-v8a/`，不压缩、按 16 KB 对齐，安卓装上之后 `System.loadLibrary("名字")` 就能加载——GCC / TinyCC 编的 .so 直接能用）、`build/`（中间产物）。

| 命令 | 做什么 |
|---|---|
| `zc init [目录] [--id 包名] [--name 应用名]` | 新建工程（已经有清单就拒绝，确实要覆盖加 `--force`） |
| `zc build [目录]` | 编出 APK。出错时 javac 的 `ERROR in <文件> (at line N)` 行就是原因 |
| `zc install <apk> [--launch]` | 请系统安装。**退出码 3** = 用户还没给涂鸦zcode「安装应用」的权限 |
| `zc install-status` | 上一次安装的结果（`success` / `failure` + 原因） |
| `zc run [目录]` | 编 + 装 + 装完打开 |
| `zc key` | 这台手机的签名密钥 |
| `zc doctor` | 检查工具都在不在、能不能跑 |
| `aapt2`、`d8`、`apksigner` | 单步工具，用法和官方的一样（`javac` 是上面那个 JDK 的 javac；单独编安卓代码时把 android.jar 放进类路径：`javac -cp "$ZCODE_BUILD_TOOLS_DIR/jars/android.jar" …`） |

这几个是 shell 函数，只在模型的命令里存在。**写进脚本文件时不能直接写 `javac`**，要写
`node "$ZCODE_BUILD_TOOLS_CLI" javac …`；Java 本身写进脚本也一样，用 `java` 的绝对路径或 `$ZCODE_BIN_DIR/java`。

## 要注意的

1. **第一次用要下载**：`java` / `kotlinc` / `gradle` 第一次调用时会下载（几十 MB），会有进度；不要以为卡住了。
   一个项目装一次，之后同一个项目直接用。
2. **内存**：启动 Java 之前会算这个 App 所有后台进程的内存，超过设备内存的 45% 就**拒绝启动**并说明原因
   （这时关掉别的任务，或者用 `-Xmx` 给小一点的堆）。默认堆：javac 这类 512MB，`java` 1GB。
3. **子进程**：Java 起子进程用 `fork` 方式（启动器已经替你设好），`ProcessBuilder` 可以用。
4. **安装永远要用户在系统弹窗里点「安装」**，这是安卓的规定。调了 `zc install` 之后不要说「已经装好了」，
   要说「请在弹出的窗口里点安装」；之后用 `zc install-status` 确认。
5. 退出码 3 表示用户没开「安装应用」权限：到「设置 → 权限 → 安装自己编出来的 App」里打开，**不要反复重试**。
6. 签名用的是这台手机自己的本地密钥（相当于 debug.keystore），编出来的 App 只适合自己装；同一个 App 再次安装是覆盖，数据不丢。
7. `zc build` 出来的 App 是 Java + XML + 安卓系统 API（minSdk 默认 24），可以带 `jniLibs/arm64-v8a/` 里的 `.so`（C/C++ 用本机的 GCC / TinyCC 编，见 c-go-projects）；**不支持的**：Kotlin、Compose、AndroidX、
   Gradle 工程、注解处理器、多模块（`.so` 是支持的，见上一段）。要用这些就写 Gradle 工程、用 `gradle build`（JVM 那套），打包 APK 仍可交给 `zc` 的工具。
8. 应用图标放 `res/mipmap-*/ic_launcher.png`，清单里写 `android:icon="@mipmap/ic_launcher"`。
9. 界面用系统自带控件（LinearLayout、TextView、Button…），主题用 `@android:style/Theme.Material.Light` 这类系统的，没有 AppCompat。
10. 清理：JDK / Kotlin / Gradle 和依赖都在「设置 → 项目管理」里按项目清；不用的项目清掉能省几百 MB。
