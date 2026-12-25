---
name: npm-packages
description: 在这台手机上给项目装 npm 包（第三方 JS 库）时用。这里没有 npm / npx / yarn，用的是随 App 自带的 pnpm。前端工具链（Vite 7 / 8、vitest 3、TypeScript、esbuild）能用了；带原生模块的包（.node 动态库）只有名单里核对过的那几个（lightningcss、@tailwindcss/oxide、rolldown）能装，说明里有替代品和出错时的做法。
---

# 装 npm 包

这台手机上没有 npm、npx、yarn，用的是 pnpm（随 App 自带，纯 JS，由 App 自带的 node 运行）。命令里直接写 `pnpm …`。

**写文档用的 `docx`、`pptxgenjs` 已经随 App 带了**：引擎给 Node 设了 `NODE_PATH`，脚本里直接 `require("docx")` / `require("pptxgenjs")` 就行，
**不要 `pnpm add`**（装了也用不上，只多占地方）。Excel 用 `python_run` 的 openpyxl（或 pandas），公式用文档工具 `xlsx_calc` 核对，都不用装。

## 怎么装

```bash
cd <项目目录>
pnpm init               # 目录里还没有 package.json 时先建一个（pnpm add 自己也会建）
pnpm add lodash         # 装进当前项目
pnpm add -D typescript  # 开发依赖
pnpm remove lodash
pnpm install            # 按 package.json 和锁文件重装
```

- **只装到当前项目**：`node_modules` 在这个项目里。不要加 `-g`，全局安装在手机上没有意义。
- 不要写 `npm install`、`npx`、`yarn`：这台手机上没有，会提示你改用 pnpm。
- 商店和缓存在 `~/.zcode/pnpm/`，多个项目共用。
- 安装脚本不会运行。需要编译才能用的包装不上（见下面）。
- 默认从国内镜像下载。手机上装包比电脑慢，依赖多的大包要几十秒：**等这一条命令跑完，不要重复发**。

## 装完怎么用

- 装出来的包是扁平的，直接用：`require('lodash')` 或 `import lodash from 'lodash'`。
- **`node_modules/.bin/` 里的命令直接运行不了**：系统不让运行 App 数据目录里的普通可执行文件（会报 `bad interpreter: Permission denied`，退出码 126）。`pnpm exec`、`pnpm dlx` 也一样跑不了，原因相同。要运行包自带的命令行工具，写成 `node node_modules/<包名>/bin/xxx.js 参数`。
- `package.json` 里自己写的脚本（`"test": "node test.js"`）用 `pnpm run test` 能跑；脚本里如果调用了 `.bin/` 里的命令，同样会失败。
- **esbuild、rollup、TypeScript 会自动换成这台手机上能用的版本**：不管哪个包依赖它们，装出来的都是 esbuild 0.28.2（和 App 自带的程序同一个版本）、rollup 的 wasm 版、TypeScript 6.0.3。TypeScript 是**只在依赖写法够得到 7 的时候**才换成 6.0.3（`^7`、`>=6`、`latest` 这类）；本来就锁在 5 / 6 的不动。pnpm 可能打一行 `[WARN] Ignoring "typescript@latest": …`，是它如实报告这件事，**不是错误**，不用处理。

## 前端工具链

esbuild 的程序由 App 自带，rollup 换成了纯 wasm 的版本，TypeScript 用纯 JS 的 6.x——所以 Vite、vitest、tsc 都能跑了。
Vite 8 也能装：它依赖的 lightningcss 和 rolldown 在 1.6.5 的白名单里（版本钉死，见下面「1.6.5 起放行的原生包」）。

```bash
pnpm add vite@7 vitest@3 esbuild     # vitest 5 还起不来，写 vitest@3；Vite 7 / 8 都行
pnpm add -D typescript               # 自动装成 6.x（最新的 7.x 是原生程序，手机上跑不起来）

node node_modules/vite/bin/vite.js build                # 生产构建
node node_modules/vite/bin/vite.js --host 127.0.0.1    # 开发服务器
node node_modules/vitest/vitest.mjs run                # 跑测试
node node_modules/typescript/bin/tsc --noEmit          # 类型检查
```

要写进 `package.json` 的 `scripts`，命令里把 `node` 和路径写全（比如 `"build": "node node_modules/vite/bin/vite.js build"`），这样 `pnpm run build` 能跑；只写 `vite build` 不行（见上面「`.bin/` 里的命令直接运行不了」）。脚本里要调外置工具（外置 Python / R / JDK / ffmpeg 等）时**走统一入口 `zc-tool run`**（`"$ZCODE_NATIVE_DIR/libzctool.so" run <工具名> …`，见 `cli` 技能），输入和产物都用工作区里的文件。

- **要看页面效果**：起开发服务器，再用内置浏览器打开 `http://127.0.0.1:<端口>`（这个地址是允许打开的）；要看画面用 `browser_screenshot`（图直接随结果发给你，不用请用户截图）。**Vite / Node 开发服务器不在 `cli_serve` 白名单里**（受控常驻只支持已装的外置 `php` / `python`，见 `cli` 的 `serve` 一节）；Vite 这类就用命令行方式起（前台起，或用后台任务自己管）。
- **three.js** 这类纯 JS 的库直接装。它要在浏览器里跑，做法同上（起本地服务，再用内置浏览器打开）；直接用 `file://` 打开带 `import` 的页面会被浏览器拦掉。这台手机的 GPU 是入门级，小场景可以，大型 3D 不行。
- uni-app、Taro 的 Vite 版没有在这个 App 上逐个试过；装的时候被拒或有报错，按下面「出错怎么办」处理。

起项目时两个常踩的坑（2026-12-07 真机上踩过）：

- **vitest 默认在 node 环境里跑**，没有 `document`、`window`。别在模块顶层直接操作 DOM；要么把逻辑和 DOM 分开（测试只测逻辑），要么在动 DOM 之前判断 `typeof document !== "undefined"`。
- **`tsconfig.json` 里加上 `"skipLibCheck": true`**（Vite 官方模板就是这么配的）。不装 `@types/node` 的话，`tsc --noEmit` 会在 vite、vitest、rollup 自己的类型声明里报几十条错（缺 `Buffer`、`NodeJS`、`Disposable` 这些），`src/` 下面反而是干净的。`lib` 写 `"ESNext", "DOM"`，不要只写 `ES2020`。

## 什么包装不了

带原生模块的包——依赖 `.node` 动态库的。1.6.4 给 `libnode.so` 加了全局符号标志（`DF_1_GLOBAL`）之后，安卓的 `.node` 在底层已经能加载了；
现在拦着的是**闸门**：只有逐个核对过的那几个原生包（见下面「1.6.5 起放行的原生包」）能装、能加载，别的照样拒。
常见的：better-sqlite3、sqlite3、canvas、@swc/core、sharp、puppeteer、playwright、onnxruntime-node、tree-sitter、node-pty。

**最新的 vitest 也在这里**：`pnpm add vitest` 不写版本会装 5.x，它依赖的原生包没进白名单，会被拒。写 `vitest@3`。
（Vite 8 不在此列了：它依赖的 lightningcss 和 rolldown 1.6.5 起按版本放行。）

被拒了，命令的输出里会有一句「涂鸦zcode 说明」，告诉你卡在哪个包。这时**没有下载任何文件**，换版本大多没用
（vitest 例外：换低一个大版本就行，用 `vitest@3`），实在不行就换纯 JS 的实现：

| 想做的事 | 用这个 |
|---|---|
| SQLite 数据库 | 用 `sqlite3` 命令，或者 `python_run` 里的 `sqlite3`（python-run 技能）。JS 代码里非要不可时 Node 自带的 `node:sqlite` 能用，但它打开数据库文件不经过 Node 这层文件护栏，别拿它去碰工作区外的库 |
| 处理图片 | jimp（纯 JS）；或者用 `python_run` 的 Pillow |
| 读写 zip | fflate、yauzl、yazl |
| 压缩、加密、哈希 | Node 自带的 zlib、crypto |

装完如果看到「涂鸦zcode 提示：某个包里带有预编译的二进制」，说明闸门漏掉了一个：**先看那个二进制是不是安卓 arm64 的**——
不是（linux-x64、darwin-arm64 这些别的平台的）就加载不了，脚本里 `require` 它会失败，同样要找替代包。

**可选依赖里的原生包、别的平台的包会被静默去掉**（上游本来就为「这个平台没有」留了退路），这不是失败，也不用去装回来。

## 1.6.5 起放行的原生包

按「包名 + 精确版本 + 平台包」放行了一小批，它们的安卓 arm64 版在手机上能加载：

| 包 | 版本 | 平台包 |
|---|---|---|
| `lightningcss` | 1.33.0 | `lightningcss-android-arm64` |
| `@tailwindcss/oxide` | 4.3.5 | `@tailwindcss/oxide-android-arm64` |
| `rolldown` | 1.4.0 | `@rolldown/binding-android-arm64` |

- 版本**不在名单里照旧拒**（不默认信任以后的版本）；装 Vite 8、Tailwind 4 时会用到它们。
- 装完会核对原生文件的 sha256，加载时还会再核一次；对不上就删掉并说清原因。
- `@swc/core`、`sharp` 没有安卓产物，不开。
- 想要名单里加新包，那是改 App 的事：告诉用户，不要自己试版本。

## 出错怎么办

| 现象 | 怎么做 |
|---|---|
| 连不上下载源、校验没过 | 检查网络；或者在命令后面加 `--registry https://registry.npmjs.org/` 换官方源 |
| 下载源上没有这个包 | 检查包名；刚发布的版本镜像可能还没同步，过一会儿再试或换官方源 |
| `ZCODE_NATIVE vite@8…` 这类被拒 | 它依赖的原生包版本不在名单里；换低一个大版本（vitest 用 3），或者看看是不是名单里那个包的版本写错了 |
| 这个项目的 node_modules 不是 pnpm 装的 | 先把 node_modules 删掉，再 `pnpm install` |
| `是项目自己的脚本运行时出错了` | pnpm 只是转发了脚本的退出码，看上面的输出；脚本里只能用 node、系统自带的命令，或经 `zc-tool run` 调已装的外置工具 |

## 不支持的

- 不支持需要安装时编译的包，和名单外带 `.node` 动态库的包（名单见上面「1.6.5 起放行的原生包」）。
- `pnpm exec`、`pnpm dlx` 用不了（见上面「`.bin/` 里的命令直接运行不了」）。要临时用一个包：`pnpm add -D <包名>` 装进项目，再用 `node node_modules/<包名>/bin/xxx.js` 运行，用完 `pnpm remove <包名>`。
- 包自己调系统 Python（`python` / `python3`）或桌面包管理器：手机上没有系统 Python（只有内置 `python_run`，以及用户装了并打开「Python（外置）」后才有命令行 `python`），这类包装了也用不上；脚本文本里真要调外置 Python 得显式写 `zc-tool run python …`（见 `cli` 技能）。
- **反过来，这个能用**：从 git 地址安装（`git+https://`、GitHub 地址）1.6.2 起可以了——这台手机上有真的 `git` 命令（http / https 都行；装了外置 SSH 后 ssh 也行，见 `cli` / `cli-ssh` 技能）。
  私有仓库要先按 `git` 技能里的办法把令牌存好。

## 脚本文件里

`pnpm` 是命令里的函数，写进脚本文件就没了。脚本里要用就这样调用：

```bash
node "$ZCODE_ENGINE_DIR/npm/launch.mjs" add lodash
```

脚本 / 构建系统里要调外置工具（已装且开着的）走统一入口（模型 shell、`cli_run` 和工具进程的 `PATH` 都是 `<App>/files/bin:/system/bin:/system/xbin`；但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本 / 构建系统仍推荐写完整路径 `"$ZCODE_NATIVE_DIR/libzctool.so"`）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run python 脚本.py      # 输入 / 产物都放工作区
"$ZCODE_NATIVE_DIR/libzctool.so" run ffmpeg -version
```

## 1.7.8 受控 JS 调试器（`zcode_js`）

需要暂停、下断点、单步、看局部变量或只读表达式时，用内置 `zcode_js`（19 个 `js_*` 工具，默认每次审批），不是 `npm` / `node` / `cli_serve` 的新启动参数。它不会改普通 `node`、pnpm、上游 server 或常驻服务的行为。

- `js_start`：直接给 `path`（工作区内 `.js/.cjs/.mjs`），或给 `packageScript` + `packageDir` + 显式 `phase`（主脚本或某个 pre/post）。packageScript 只解析单个 `node <工作区脚本>` 与字面量参数；`.bin`、管道、重定向、`$()`、反引号、`sh -c`、非白名单 Node 选项一律拒绝，不经过 pnpm/sh。
- `js_stop` / `js_restart` / `js_pause` / `js_continue` / `js_step` / `js_next` / `js_finish` / `js_break` / `js_breakpoint_list` / `js_breakpoint_delete` / `js_backtrace` / `js_locals` / `js_properties` / `js_print` / `js_source` / `js_output` / `js_state` / `js_verify` 与 `js_start` 配套使用。首版停在入口首个顶层可执行语句前；超时恢复不杀目标，只有 `getProperties` 挂死、坏帧、控制通道 EOF 或显式 stop 才按 pgid 回收。
- `js_print` 是**封闭 AST 只读子集**：局部/闭包变量、静态成员、字面量下标、可选链、字面量、算术/比较/`&&`/`||`/`??`。禁调用、赋值、`new`、`await`、模板字符串、正则、对象/数组字面量、三元、根 `process/global/globalThis/require/eval/Function/module`、属性 `__proto__/prototype/constructor`。普通 getter 与 bound getter 都不会被调用；残余副作用只出现在对 Proxy 取属性时可能触发其陷阱，工具会标边界。
- 禁止任意 `evaluate` / `callFunctionOn` / `evaluateOnCallFrame`、改值、条件断点、attach 现有进程、跟随 Worker/子进程、Heap/Profiler/Target/NodeWorker 原始域。非工作区帧会剥 `scopeChain` 和 `this`；`js_source` 只读工作区文件，不执行 loader。
- 目标独立进程组，Worker fd3 + `connectToMainThread()`，不开 TCP 监听、不写 broker token；bootstrap 首 `await` 前清理 execArgv/NODE_OPTIONS 并自验 `Dumpable==0`（内核的 `/proc/self/status` 不输出这一行时，按本线程 `/proc` 文件属主为 root 判定加固已生效）。`libzcjshard.so` 只做 `PR_SET_DUMPABLE(0)`，原生护栏和文件护栏保持不变。
- `js_verify` 只用于 `expectedOutput`：记录启动前 exists/size/mtime/sha256 基线，目标自然退出 0 才在独立短子进程跑 `lintDocument` + `readDocument`；大小、修改时间、SHA-256 与基线完全相同才判未变化（报 `unchanged`），任一不同或新产生即视为已变化；非零退出/被 stop 不给成功验证，图片提示改用 `read_document`。
- 终端 PTY、CMake 步骤解析、条件断点和任意表达式求值本版不做。普通 `node` / pnpm 调试之外的行为必须保持一致；不要给普通脚本全局塞 `--inspect`、`--import` 或新环境变量。
