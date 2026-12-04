# zcode-Q25

> 把 **zcode-P26 的 1.1 版**适配到 **Q25**（Xelex Q25：720×720 的 3.5 英寸方形屏、实体全键盘；本机实测 Android 14 / SDK 34、arm64、12 GB）。
> 引擎、数据层、各设置页和 P26 的 1.1 是同一份代码；不一样的是两样：**界面外壳**（屏太小，放不下 P26 的左侧栏，换成左侧 dock）和一套**素雅涂鸦风的皮肤**。
> ZCode 自己的服务端和智能体跑在 App 自己的进程里（Node 24），界面是原生的安卓程序（Kotlin / Jetpack Compose）。不 root，不用 Termux / proot。

- 版本：**1.1**（设置 → 常规的最底下）。
- 状态：**进行中，等用户在 Q25 上实测**（见 [`docs/04-进度日志.md`](docs/04-进度日志.md) 的 2026-12-05 Q25 部分）。
- 和 P26 的关系：两条线并行。本目录是从 `~/Desktop/zcode-P26` 的 1.1 提交（`9ba5644`）整体复制出来的，在复制出来的仓库里另起了一条 `q25` 分支；那个文件夹本身没有动过。P26 的 1.2 做完之后，再把它的改动同步到这里。
- 详细文档：
  - [`docs/01-决策与对齐.md`](docs/01-决策与对齐.md)：已定的需求（P26 的全部沿用，文末是 Q25 新增的决定）
  - [`docs/02-架构设计.md`](docs/02-架构设计.md)：进程模型、各组成部分；开头是 Q25 版的界面结构，后面是和 P26 共用的部分
  - [`docs/03-构建与安装.md`](docs/03-构建与安装.md)：环境、构建、装机、调试；Q25 版的不同之处在开头
  - [`docs/04-进度日志.md`](docs/04-进度日志.md)：每一步做了什么（持续追加）
  - [`docs/协议/`](docs/协议/)、[`docs/design/`](docs/design/)：ZCode 客户端协议规范、界面清单、调研规格（都是 P26 阶段留下来的，同样适用）

## 界面长什么样

屏幕按显示密度算只有约 **497dp 见方**（720px、系统把显示密度覆盖成了 232dpi），去掉顶上的状态栏可用高度约 470dp。P26 那套「左侧栏 208dp + 主内容区」在这里放不下，所以外壳重做了：

```
┌────┬──────────────────────────────┐
│    │ 新建任务 │ 工作流 │ 插件市场 │ 项目列表 │ 设置 │ 个人中心   ← 左侧 dock，六个涂鸦贴纸图标
│ D  ├──────────────────────────────┤
│ O  │                              │
│ C  │       当前这一页的内容         │
│ K  │                              │
└────┴──────────────────────────────┘
```

- **dock**（常驻在左边，像 Ubuntu 的那种）：图标是 LibTV 按文字生成的涂鸦贴纸。现在所在的页面，图标背后用马克笔圈了一圈。
- **新建任务**：问候语加输入框。输入框卡片上方是项目选择，点开是项目菜单（搜索、新建工作区、项目列表）。
- **项目列表**：顶条分两层——上面是两个下拉，左边选项目（里面还有「新建工作区」），右边选这个项目里的任务，再右边是任务的「⋯」菜单；下面是三个标签页：**对话**（任务的主界面；没打开任务时是这个项目的任务列表）、**预览**（浏览器、预览）、**文件**（文件树、Treemapping）。三者不同屏、只能切换，切换不影响引擎。
- **设置**：顶条上是 17 个分区的涂鸦图标和小字，点哪个下面就是哪个分区的内容。内容和 P26 的 1.1 一样。
- **个人中心**：原来侧栏底部账户菜单里的东西（账户、界面主题、升级、断开连接）。
- **皮肤**：背景一直是 ZCode 自己的素色（浅色、深色两套都保留），不带任何涂鸦和杂色；涂鸦风只落在图标、文字和各种框上——藏青墨线的手绘描边、马克笔高亮、手写体（站酷庆科黄油体）的标题和标签。对话正文、说明、代码还是原来的黑体。

## 目录结构

```
zcode-Q25/
├── README.md                 ← 本文件
├── docs/                     ← 项目文档
├── upstream/ZCode/           ← ZCode 源码（v4.0.0，commit a4b4445）。只读，不改
├── engine/                   ← 引擎入口、预载脚本、打包脚本；从 ZCode 构建产物组装 engine.zip
├── android/                  ← 安卓工程（原生界面 + 引擎前台服务）
│   └── prebuilts/jniLibs/    ← 原生库：libnode、JNI 启动库、node 启动器、ripgrep、bash、BusyBox
├── prebuilts/                ← bash 的原始可执行文件
├── 素材/                     ← Q25 版的贴图和字体：LibTV 生成的图标、处理脚本、字体原件
├── dist/                     ← 产出的正式签名 APK
└── tools/                    ← 构建用工具链与调试脚本（Node 24.14.0 等）
```

## 构建与装机

```bash
source tools/env.sh
cd android && ./gradlew :app:assembleDebug        # 调试包
cd android && ./gradlew :app:testDebugUnitTest    # 单元测试（323 个，不需要手机）
tools/dev-cycle.sh --no-engine                    # 编调试包 → 装到 Q25 → 启动 → 等引擎就绪
tools/build-release.sh --no-engine                # 正式签名的包 → dist/zcode-Q25-v1.1.apk
```

对手机执行 adb 用 `tools/q25.sh`（Q25 真机，序列号 `<Q25序列号>`）；没有手机的时候用 `tools/emu.sh`（一台 720×720、232dpi 的模拟器 `zcode-q25`）。详细的步骤和调试办法见 [`docs/03`](docs/03-构建与安装.md)。

正式签名用的是和 P26 **同一把钥匙**（放在 `~/.zcode-q25/`，是 `~/.zcode-p26/` 里那份的副本）：两边是同一个包名 `com.tangzhuo.zcode`，所以是同一个 App，数据格式互通。

## 贴图和字体怎么来的

- **26 个涂鸦图标**（dock 6 个、项目列表页的标签页 3 个、设置分区 17 个）：用 LibTV 的 Seedream 5.5 按文字生成透明底的图，再用 `素材/scripts/process_icons.py` 处理成贴纸（清杂点、裁切、加白边）、`install_icons.py` 装进工程并生成 `ui/icons/DoodleIcons.kt`。提示词在 `素材/gen/prompts.sh`，生成脚本是 `素材/gen/gen.sh`、`gen-all.sh`。
- **手写体**：站酷庆科黄油体（开源许可 OFL），`素材/scripts/subset_font.py` 整理后放在 `res/font/zcode_doodle.ttf`（保留字体原有的全部 9429 个字符）。

## 来源与许可

| 部分 | 来源 | 许可 |
|---|---|---|
| 引擎运行时（Node 24 安卓原生库等）、bash、ripgrep | [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android) 的预编译产物 | Node.js 许可 / Apache-2.0 |
| 内置的 BusyBox（310 个命令） | Alpine Linux 官方仓库的 `busybox-static` 1.38.0（aarch64） | GPL-2.0-only（见 `docs/licenses/第三方程序.md`） |
| 智能体、服务端；界面照它的桌面版用 Kotlin 重写 | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| 界面文案、线画的小图标 | ZCode 的中文语言包；图标库 lucide | Apache-2.0；ISC |
| 涂鸦图标的原图 | 本项目用 LibTV（Seedream 5.5）按文字生成，仅用于本项目 | — |
| 手写体 | [站酷庆科黄油体 ZCOOL QingKe HuangYou](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1（全文在 `素材/fonts/OFL-ZCOOLQingKeHuangYou.txt`） |
