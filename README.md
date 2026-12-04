# zcode-P26

> 在 **P26**（Zinwa / Xelex P26，1440×1440 方形屏、实体全键盘；本机实测系统为 Android 14 / SDK 34，型号属性报告为 Q25、固件标识 `P26_09.11.2026`，12 GB）上**本地运行 ZCode**：
> ZCode 自己的服务端和智能体跑在 App 自己的进程里（Node 24），界面是**原生的安卓程序**（Kotlin / Jetpack Compose，照 ZCode 桌面版实现）。不 root，不用 Termux / proot，不用 WebView 承载界面，模型直连各厂商 API。

- 状态：**进行中**（见 [`docs/04-进度日志.md`](docs/04-进度日志.md)）
- 先做 P26，不做 Q25。
- 详细文档：
  - [`docs/01-决策与对齐.md`](docs/01-决策与对齐.md)：已定的需求、对需求的理解、待对齐事项
  - [`docs/02-架构设计.md`](docs/02-架构设计.md)：进程模型、各组成部分、关键设计点
  - [`docs/03-构建与安装.md`](docs/03-构建与安装.md)：环境、构建、安装、调试
  - [`docs/04-进度日志.md`](docs/04-进度日志.md)：每一步做了什么（持续追加）
  - [`docs/05-真机验证.md`](docs/05-真机验证.md)：真机上的验证记录（验证阶段再建）
  - [`docs/协议/`](docs/协议/)：ZCode 客户端协议规范、真实数据样本
  - [`docs/design/`](docs/design/)：ZCode 桌面版界面清单、官方主题样式
- 代码里的版本号是 1.2（**还没有发布**；桌面上给人的正式包仍是 1.1）。仓库里只有本项目自己的东西：上游 ZCode 的源码、开发用的工具链和构建产物都不在里面，怎么拿见下面「从源码构建」。2026-12-05 下午的进度和卡住的地方见 [`docs/04-进度日志.md`](docs/04-进度日志.md) 最后两节。


## 一句话原理

DSH-Android 已经解决了「在安卓 App 进程里跑 Node」的全部难题（Node 24 编成 `libnode.so`、JNI 启动、子进程 node 启动器、AT_SECURE 环境变量、Android 16 的 JIT 兼容模式等）。本项目**复用这套壳**，把里面的引擎从 dsh 换成 ZCode；界面则用 Kotlin / Jetpack Compose **原生重写 ZCode 桌面版**，直接对接 ZCode 服务端（和桌面版走同一条 RPC 通道 `@zcode/rpc`），所以登录、模型、插件、技能、自动化等能力全部由官方服务端提供。

上游仓库里有一个 `packages/android`：那是官方的「手机远控」App（WebView 打开 `zcode.z.ai/remote`，用于从手机远程操控电脑上的 ZCode），和本项目无关，本项目也不做手机远控。

## 目录结构

```
zcode-P26/
├── README.md                 ← 本文件
├── docs/                     ← 项目文档
├── upstream/ZCode/           ← ZCode 源码（v4.0.0，commit a4b4445）。只读，不改
├── engine/                   ← 引擎入口、预载脚本、打包脚本；从 ZCode 构建产物组装 engine.zip
├── android/                  ← 安卓工程（原生界面 + 引擎前台服务）
│   └── prebuilts/jniLibs/    ← 原生库：libnode、JNI 启动库、node 启动器、ripgrep、bash
├── prebuilts/                ← bash 的原始可执行文件（打包成 libbash.so 之前的那份）
├── dist/                     ← 产出的正式签名 APK
└── tools/                    ← 构建用工具链与调试脚本（Node 24.14.0 等）
```

## 从源码构建

详细的步骤和调试办法见 [`docs/03-构建与安装.md`](docs/03-构建与安装.md)，大致是：

1. 把 ZCode 的源码（v4.0.0，commit `a4b4445`）放到 `upstream/ZCode/`（仓库里不带，它是另一个开源项目），按它自己的办法构建一次。
2. 准备 Node 24（`tools/env.sh` 里配路径），Android SDK 放到 `android/local.properties` 里写的位置。
3. `tools/build-release.sh`：重新打包引擎 → 编正式签名的 APK → `dist/`。只改了安卓代码时加 `--no-engine`。

正式签名的密钥不在仓库里；要出自己的包，在 `~/.zcode-p26/` 放自己的 `zcode-p26.keystore` 和 `signing.env`（见 `docs/03`「发新版」）。

## 来源与许可

| 部分 | 来源 | 许可 |
|---|---|---|
| Node 24 安卓原生库（`libnode.so` 等）、JNI 启动库、node 启动器、ripgrep | [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android) 的预编译产物 | Node.js 许可 / Apache-2.0 |
| 内置的 BusyBox（ls、grep、cp、sed、awk、find、tar 等 310 个命令） | Alpine Linux 官方仓库的 `busybox-static` 1.38.0（aarch64） | GPL-2.0-only（见 `docs/licenses/第三方程序.md`） |
| 引擎进程管理的做法与部分代码 | DSH-Android（Apache-2.0）及本项目作者此前对它的定制 | Apache-2.0 |
| 智能体、服务端；界面照它的桌面版用 Kotlin 重写 | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| 界面文案、界面图标 | ZCode 的中文语言包；图标库 lucide（经 `tools/gen-icons.mjs` 生成） | Apache-2.0；ISC |
