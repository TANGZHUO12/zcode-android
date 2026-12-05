# 涂鸦zcode（仓库 zcode-P26）

> **一个 App，同时适配两台手机**：Zinwa / Xelex 的 **Q25**（720×720）和 **P26**（1440×1440），都是 3.5 英寸方形屏、实体全键盘、Android 14。
> 在手机上**本地运行 ZCode**：ZCode 自己的服务端和智能体跑在 App 自己的进程里（Node 24），界面是**原生的安卓程序**（Kotlin / Jetpack Compose）。
> 不 root，不用 Termux / proot，不拿 WebView 承载界面，模型直连各厂商 API。

- 版本：**1.3**（设置 → 常规的最底下）。应用名：**涂鸦zcode**。许可证：**MIT**（见 [LICENSE](LICENSE)）。
- 状态：**1.3 已完成**。P26 真机上实测通过（1.3 修好了「自带命令全部失效」）；Q25 上等用户上机确认。

## 在这个项目里加工具前，先看三条铁律

在这台手机上跑外部程序有三条实测出来的规矩，违反其中任何一条，表现都是「命令没有输出、会话突然结束」：

1. **不能执行 App 数据目录里的程序**（会被系统杀掉）。要执行的程序必须以 `lib*.so` 打进 APK（落在 `nativeLibraryDir`），再在 `files/bin` 里建链接。只被读取的内容（jar、脚本、数据）放数据目录没问题。
2. **系统 `/system/bin` 的程序可以执行，但只能走绝对路径**——这台手机的系统过滤会杀掉「在 PATH 里查找命令」这个操作，裸命令直接死。所以启动时用 `BASH_ENV` + `hash -p` 把命令路径预先登记（`EngineInstaller.writeBashEnv`）。
3. **不要再引入 BusyBox**：它在这个环境下跑不起来，还会连累整条命令会话。

细节、实测记录和自查办法见 [`docs/02-架构设计.md`](docs/02-架构设计.md) 开头的「三条铁律」。

## 1.3 做了什么

**修好了「App 自带的命令行工具全部失效」**——模型在手机上跑 `ls`、`awk`、`head` 这些命令时没有任何输出。
根因有两个，都写在 `docs/02` 开头的「三条铁律」里：BusyBox 在这台手机的系统过滤下跑不起来，而且它会连累整条命令会话；
另外这台手机的系统过滤连「在 PATH 里查找命令」都拦，必须走绝对路径（所以启动时用 `BASH_ENV` + `hash -p` 预设好）。
现在裸命令都能用：`ls`、`cat`、`head`、`grep`、`sed`、`awk`、`find`、`cp`、`mv`、`rm`、`mkdir`、`tar`、`gzip`、`unzip`、`sh`、`node`、`rg`、`bash`…
没有的仍然是 `git`、`python3`、`curl`、`zip`、`wget`、`java`。

## 1.2 做了什么

相比 1.1，1.2 是两件事：

### 一、界面重做：左侧 dock + 素雅涂鸦皮肤

屏只有 3.5 英寸见方，1.1 的左侧栏太占地方。1.2 把外壳整个重做：

```
┌────┬──────────────────────────────┐
│    │ 新建任务│工作流│插件市场│项目列表│设置│个人中心   ← 左侧 dock，六个涂鸦贴纸图标
│ D  ├──────────────────────────────┤
│ O  │       当前这一页的内容          │
│ C  │                              │
│ K  │                              │
└────┴──────────────────────────────┘
```

- **dock**（常驻左边，像 Ubuntu 的那种）：新建任务、工作流、插件市场、项目列表、设置、个人中心。图标是 LibTV 按文字生成的涂鸦贴纸；现在所在的页面，图标背后用马克笔圈一圈。
- **项目列表页**：顶条分两层——上面两个下拉（选项目、选任务，加任务的「⋯」菜单），下面三个标签页：**对话**（任务主界面，没打开任务时是任务列表）、**预览**（浏览器、预览、带界面的插件）、**文件**（文件树、Treemapping）。三者不同屏、只能切换，切换不影响引擎。
- **设置页**：17 个分区的涂鸦图标在顶条上，内容照旧。
- **个人中心**：原来侧栏底部账户菜单里的东西。
- **皮肤**：背景一直是 ZCode 自己的素色（浅色、深色两套都在），不带涂鸦和杂色；涂鸦风落在图标、文字、框上——藏青墨线的手绘描边、马克笔高亮、手写体（站酷庆科黄油体，界面上的全部文字包括对话输出都用它，只有代码是等宽字体）。

### 二、一个 APK 适配两台

同一个安装包装在 Q25 和 P26 上都是最合适的尺寸、最清楚的图标：

- **尺寸分两档**（`ui/theme/UiScale.kt`）：按窗口的实际短边判断，不到 520dp 是 Q25 这一档（约 497dp），520dp 及以上是 P26 这一档（约 554dp），外壳的尺寸放大一成，两台上 dock、图标、顶条的物理大小一样。
- **图标出三个密度档**（xhdpi / xxhdpi / xxxhdpi），系统按设备的显示密度自动挑。

### 顺带的

- **带界面的插件在手机上能用了**（比如用 DeckCraft 做 PPT，面板里实时显示）：修了两处——插件外壳的 iframe 被压成 0 高；手机显卡的贴图上限（4096）低于图形库默认要的 8192。两处都修在所有插件共用的那一层。
- **覆盖安装后命令失效**的问题修了两次：1.2 修的是「链接指向被系统删掉的旧目录」；1.3 才是根子上的——改用系统自带的工具（见上面 1.3 一节）。
- **登录**：授权网页在 App 内打开；遇到算不出页面高度的系统 WebView（P26 上就是这样）会自动转到系统浏览器接着登录，登录完成发一条通知。
- 应用名改成「涂鸦zcode」。

## 界面截图

在 P26 尺寸（1440×1440）的模拟器上拍的，用的是测试用的模拟模型。浅色：

| 新建任务 | 项目列表 | 设置 |
|---|---|---|
| <img src="docs/screenshots/p26-newtask.png" alt="新建任务" width="260"> | <img src="docs/screenshots/p26-projects.png" alt="项目列表" width="260"> | <img src="docs/screenshots/p26-settings.png" alt="设置" width="260"> |
| **插件市场** | **工作流** | **个人中心** |
| <img src="docs/screenshots/p26-market.png" alt="插件市场" width="260"> | <img src="docs/screenshots/p26-workflows.png" alt="工作流" width="260"> | <img src="docs/screenshots/p26-account.png" alt="个人中心" width="260"> |

深色（同一套界面，墨线换成浅色）：

| 新建任务 | 项目列表 | 设置 |
|---|---|---|
| <img src="docs/screenshots/p26-newtask-dark.png" alt="新建任务（深色）" width="260"> | <img src="docs/screenshots/p26-projects-dark.png" alt="项目列表（深色）" width="260"> | <img src="docs/screenshots/p26-settings-dark.png" alt="设置（深色）" width="260"> |
| **插件市场** | **个人中心** | |
| <img src="docs/screenshots/p26-market-dark.png" alt="插件市场（深色）" width="260"> | <img src="docs/screenshots/p26-account-dark.png" alt="个人中心（深色）" width="260"> | |

**同一个 APK**，在 Q25 尺寸（720×720）和 P26 尺寸下各是哪一档：dock、图标、输入框卡片占屏幕的比例一样。

| P26 尺寸（放大一成的那一档） | Q25 尺寸（基准那一档） |
|---|---|
| <img src="docs/screenshots/p26-newtask.png" alt="P26 尺寸" width="300"> | <img src="docs/screenshots/q25-newtask.png" alt="Q25 尺寸" width="300"> |

## 和 1.1 的关系

包名、签名钥匙都没变（`com.tangzhuo.zcode`）：用着 1.1 正式包的手机直接装 1.2 就是覆盖升级，登录、设置、任务都还在。

## 构建

```bash
source tools/env.sh
cd android && ./gradlew :app:assembleDebug        # 调试包
cd android && ./gradlew :app:testDebugUnitTest    # 单元测试（338 个，不需要手机）
tools/dev-cycle.sh --no-engine                    # 编调试包 → 装到连着的手机 → 启动 → 等引擎就绪
tools/build-release.sh --no-engine                # 正式签名的包 → dist/tuya-zcode-v1.2.apk
```

对设备执行 adb 都经过 `tools/device.sh`，用环境变量 `ZCODE_DEVICE` 选设备：`p26`、`q25`、`emu-p26`、`emu-q25`；不指定时两台真机里只连着哪台就用哪台。细节见 [`docs/03`](docs/03-构建与安装.md)。

## 目录结构

```
zcode-P26/
├── README.md                 ← 本文件
├── LICENSE                   ← MIT
├── docs/                     ← 项目文档
├── upstream/ZCode/           ← ZCode 源码（v4.0.0，commit a4b4445）。只读，不改
├── engine/                   ← 引擎入口、预载脚本、打包脚本
├── android/                  ← 安卓工程（原生界面 + 引擎前台服务）
├── prebuilts/                ← 原生库和 bash 的原始可执行文件
├── 素材/                     ← 涂鸦图标和手写体：提示词、生成和处理脚本、字体原件
├── dist/                     ← 产出的正式签名 APK
└── tools/                    ← 工具链与调试脚本
```

## 来源与许可

本项目自己的代码采用 **MIT**（[LICENSE](LICENSE)）。带着的第三方部分各有各的许可证：

| 部分 | 来源 | 许可证 |
|---|---|---|
| 引擎运行时（Node 24 安卓原生库等）、bash、ripgrep | [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android) 的预编译产物 | Node.js 许可 / Apache-2.0 |
| 命令行工具 | 安卓系统自带的 toybox（两百来个命令）、系统里的 `awk` / `unzip`，加上自带的 `node` / `rg` / `bash` | 各自的许可证 |
| 智能体、服务端；界面照它的桌面版用 Kotlin 重写 | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| 界面文案、线画的小图标 | ZCode 的中文语言包；图标库 lucide | Apache-2.0；ISC |
| 涂鸦图标的原图 | 本项目用 LibTV（Seedream 5.5）按文字生成 | 本项目素材 |
| 手写体 | [站酷庆科黄油体](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1 |

## 文档

- [`docs/01-决策与对齐.md`](docs/01-决策与对齐.md)：所有已经定下的需求（P26 时期、Q25 时期、合并之后的三部分）
- [`docs/02-架构设计.md`](docs/02-架构设计.md)：进程模型、各组成部分；开头是界面结构、皮肤、两档尺寸，后面是引擎、数据层、设置页、插件界面
- [`docs/03-构建与安装.md`](docs/03-构建与安装.md)：环境、构建、装机、调试、模拟器、贴图和字体
- [`docs/04-进度日志.md`](docs/04-进度日志.md)：每一步做了什么
- [`docs/协议/`](docs/协议/)、[`docs/design/`](docs/design/)：ZCode 客户端协议规范、界面清单、调研规格
