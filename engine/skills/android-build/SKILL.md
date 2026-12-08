---
name: android-build
description: 在这台安卓手机上直接写、编译、安装安卓 App（Android APK，Java + XML）——涂鸦zcode 自带一套轻量的构建工具（不装 JDK）。用户要做安卓 App、写 Activity、改 APK、在本机安装自己编的程序时用。
---

# 在手机上编安卓 App

这台手机上的涂鸦zcode 自带一套轻量的安卓构建工具，不需要 JDK。做法是借系统自带的 Java 运行时来跑 ECJ（编译）、d8（转 dex）、
apksigner（签名），加上原生的 aapt2（资源和清单）。

    zc init demo          建一个最小工程
    （改 src/ 和 res/ 里的代码）
    zc build demo         编出 demo/build/<应用名>.apk
    zc install demo/build/<应用名>.apk --launch      安装：系统会弹确认框，要用户自己点「安装」

> 这里说的是**安卓 App**（Java + XML）。要写 C 程序、要用 Go 工具链，看 c-go-projects 技能（`cc` / `make`、`go build`），那是另外几套。

## 能做什么、做不了什么

- **能**：纯 Java 8 的代码（lambda、静态接口方法、Stream、方法引用都行）+ XML 资源（strings、layout、drawable、mipmap、
  styles、colors…）+ `assets/` 里原样打包的文件 + 清单里的 Activity、Service、Receiver、权限、 intent-filter。
  只能用安卓系统自带的 API（minSdk 默认 24）。
- **不能**：Kotlin、Compose、Jetpack、Gradle 工程、注解处理器、带资源的第三方库（AndroidX、Room、Material 组件都不行）。
- **第三方库**：只有纯 Java 的 jar 可以，放进工程的 `libs/`，会一起编进去。
- `.so` 原生库、多模块、产品变种这些都不支持。

## 工程结构（`zc init` 生成）

| 文件 | 作用 |
|---|---|
| `zc.json` | 包名 `id`、应用名 `name`、`minSdk`、`targetSdk`、`versionCode`、`versionName`。改包名的话 `src/` 的目录要跟着改 |
| `AndroidManifest.xml` | 清单。`package` 要和 `zc.json` 的 `id` 一致 |
| `src/<包名路径>/*.java` | 源码 |
| `res/` | 资源。R 类（`R.id.*`、`R.layout.*`、`R.string.*`）是编的时候自动生成的 |
| `assets/` | 原样打进 APK；程序里 `getAssets().open("文件名")` 读 |
| `libs/` | 可选：纯 Java 的 jar |
| `build/` | 编译的中间文件和最后的 APK，不用管 |

## 命令

| 命令 | 做什么 |
|---|---|
| `zc init [目录] [--id 包名] [--name 应用名]` | 新建工程（目录里已经有清单就拒绝，确实要覆盖加 `--force`） |
| `zc build [目录]` | 编出 APK。出错时 ECJ 的 `ERROR in <文件> (at line N)` 行就是原因 |
| `zc install <apk> [--launch]` | 请系统安装。**退出码 3** = 用户还没给涂鸦zcode「安装应用」的权限 |
| `zc install-status` | 上一次安装的结果（`success` / `failure` + 原因） |
| `zc run [目录]` | 编 + 装 + 装完打开 |
| `zc key` | 这台手机的签名密钥 |
| `zc doctor` | 检查工具都在不在、能不能跑 |
| `aapt2`、`javac`、`d8`、`apksigner` | 单步工具，用法和官方的一样（`javac` 背后是 ECJ，只到 Java 8；默认已经对着 android.jar 编，不用再写 `-bootclasspath`） |

这几个是 shell 函数，只在模型的命令里存在。**写进脚本文件时不能直接写 `javac`**，要写
`node "$ZCODE_BUILD_TOOLS_CLI" javac …`。

## 要注意的

1. **安装永远要用户在系统弹窗里点「安装」**，这是安卓的规定。调了 `zc install` 之后不要说「已经装好了」，
   要说「请在弹出的窗口里点安装」；之后用 `zc install-status` 确认。
2. 退出码 3 表示用户没开「安装应用」权限。告诉他到「设置 → 权限 → 安装自己编出来的 App」里打开，**不要反复重试**。
3. 签名用的是这台手机自己的本地密钥（相当于安卓开发里的 debug.keystore），编出来的 App 只适合自己装，不能上应用商店。
   同一个 App 再次 `zc install` 是覆盖安装，数据不丢。
4. 应用图标：放 `res/mipmap-*/ic_launcher.png`，清单的 `<application>` 上写 `android:icon="@mipmap/ic_launcher"`；不放就是默认图标。
5. `targetSdk` 默认 34；调高之前确认新规则（比如 35 起对前台服务的限制）用得上。
6. 界面怎么写： `res/layout/*.xml` 里用安卓自带的控件（LinearLayout、TextView、Button、EditText、RecyclerView、ViewPager…），
   代码里 `setContentView(R.layout.xxx)`。没有 AppCompat，主题用 `@android:style/Theme.Material.Light` 这类系统的。
