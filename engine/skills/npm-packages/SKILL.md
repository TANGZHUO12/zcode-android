---
name: npm-packages
description: 在这台手机上给项目装 npm 包（第三方 JS 库）时用。这里没有 npm / npx / yarn，用的是随 App 自带的 pnpm。前端工具链（Vite 7、vitest 3、TypeScript、esbuild）能用了；带原生模块的包（.node 动态库）还是装不了，说明里有替代品和出错时的做法。
---

# 装 npm 包

这台手机上没有 npm、npx、yarn，用的是 pnpm（随 App 自带，纯 JS，由 App 自带的 node 运行）。命令里直接写 `pnpm …`。

**写文档用的 `docx`、`pptxgenjs` 已经随 App 带了**：引擎给 Node 设了 `NODE_PATH`，脚本里直接 `require("docx")` / `require("pptxgenjs")` 就行，
**不要 `pnpm add`**（装了也用不上，只多占地方）。Excel 用 `python_run` 的 openpyxl（或 pandas），也不用装。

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
- **`node_modules/.bin/` 里的命令直接运行不了**：系统不让运行 App 数据目录里的普通可执行文件（会报 `bad interpreter: Permission denied`，退出码 126）。`pnpm exec`、`pnpm dlx` 也一样跑不了，原因相同（用 `cc` 编出来的 C 程序是例外，见 c-go-projects 技能）。要运行包自带的命令行工具，写成 `node node_modules/<包名>/bin/xxx.js 参数`。
- `package.json` 里自己写的脚本（`"test": "node test.js"`）用 `pnpm run test` 能跑；脚本里如果调用了 `.bin/` 里的命令，同样会失败。
- **esbuild、rollup、TypeScript 会自动换成这台手机上能用的版本**：不管哪个包依赖它们，装出来的都是 esbuild 0.28.2（和 App 自带的程序同一个版本）、rollup 的 wasm 版、TypeScript 6.x。pnpm 可能打一行 `[WARN] Ignoring "typescript@latest": …`，是它如实报告这件事，**不是错误**，不用处理。

## 前端工具链

esbuild 的程序由 App 自带，rollup 换成了纯 wasm 的版本，TypeScript 用纯 JS 的 6.x——所以 Vite、vitest、tsc 都能跑了。

```bash
pnpm add vite@7 vitest@3 esbuild     # 版本要写：最新的 Vite 8、vitest 5 还起不来（见下面「什么包装不了」）
pnpm add -D typescript               # 自动装成 6.x（最新的 7.x 是原生程序，手机上跑不起来）

node node_modules/vite/bin/vite.js build                # 生产构建
node node_modules/vite/bin/vite.js --host 127.0.0.1    # 开发服务器
node node_modules/vitest/vitest.mjs run                # 跑测试
node node_modules/typescript/bin/tsc --noEmit          # 类型检查
```

要写进 `package.json` 的 `scripts`，命令里把 `node` 和路径写全（比如 `"build": "node node_modules/vite/bin/vite.js build"`），这样 `pnpm run build` 能跑；只写 `vite build` 不行（见上面「`.bin/` 里的命令直接运行不了」）。

- **要看页面效果**：起开发服务器，再用内置浏览器打开 `http://127.0.0.1:<端口>`（这个地址是允许打开的）；要看画面用 `browser_screenshot`（图直接随结果发给你，不用请用户截图）。
- **three.js** 这类纯 JS 的库直接装。它要在浏览器里跑，做法同上（起本地服务，再用内置浏览器打开）；直接用 `file://` 打开带 `import` 的页面会被浏览器拦掉。这台手机的 GPU 是入门级，小场景可以，大型 3D 不行。
- uni-app、Taro 的 Vite 版没有在这个 App 上逐个试过；装的时候被拒或有报错，按下面「出错怎么办」处理。

起项目时两个常踩的坑（2026-12-07 真机上踩过）：

- **vitest 默认在 node 环境里跑**，没有 `document`、`window`。别在模块顶层直接操作 DOM；要么把逻辑和 DOM 分开（测试只测逻辑），要么在动 DOM 之前判断 `typeof document !== "undefined"`。
- **`tsconfig.json` 里加上 `"skipLibCheck": true`**（Vite 官方模板就是这么配的）。不装 `@types/node` 的话，`tsc --noEmit` 会在 vite、vitest、rollup 自己的类型声明里报几十条错（缺 `Buffer`、`NodeJS`、`Disposable` 这些），`src/` 下面反而是干净的。`lib` 写 `"ESNext", "DOM"`，不要只写 `ES2020`。

## 什么包装不了

带原生模块的包——依赖 `.node` 动态库的。这个 App 的启动器加载 Node 引擎的方式没有把接口开放给外部模块，所以 `.node` 在手机上加载不了。常见的：better-sqlite3、sqlite3、canvas、@swc/core、lightningcss、sharp、puppeteer、playwright、onnxruntime-node、tree-sitter、node-pty。

**Vite 8 和最新的 vitest 也在这里**（它们依赖 lightningcss / rolldown）：`pnpm add vite` 不写版本，装的是最新的 8.x，会被拒。写 `vite@7`、`vitest@3`。

被拒了，命令的输出里会有一句「涂鸦zcode 说明」，告诉你卡在哪个包。这时**没有下载任何文件**，换版本、重试都没用，要换纯 JS 的实现：

| 想做的事 | 用这个 |
|---|---|
| SQLite 数据库 | 用 `sqlite3` 命令，或者 `python_run` 里的 `sqlite3`（python-run 技能）。JS 代码里非要不可时 Node 自带的 `node:sqlite` 能用，但它打开数据库文件不经过 Node 这层文件护栏，别拿它去碰工作区外的库 |
| 处理图片 | jimp（纯 JS）；或者用 `python_run` 的 Pillow |
| 读写 zip | fflate、yauzl、yazl |
| 压缩、加密、哈希 | Node 自带的 zlib、crypto |

装完如果看到「涂鸦zcode 提示：某个包里带有预编译的二进制」，说明闸门漏掉了一个：那个包在手机上加载不了，脚本里 `require` 它会失败，同样要找替代包。

## 出错怎么办

| 现象 | 怎么做 |
|---|---|
| 连不上下载源、校验没过 | 检查网络；或者在命令后面加 `--registry https://registry.npmjs.org/` 换官方源 |
| 下载源上没有这个包 | 检查包名；刚发布的版本镜像可能还没同步，过一会儿再试或换官方源 |
| `ZCODE_NATIVE vite@8…` 这类被拒 | 它依赖装不了的包，换低一个大版本（Vite 用 7、vitest 用 3） |
| 这个项目的 node_modules 不是 pnpm 装的 | 先把 node_modules 删掉，再 `pnpm install` |
| `是项目自己的脚本运行时出错了` | pnpm 只是转发了脚本的退出码，看上面的输出；脚本里只能用 node 和系统自带的命令 |

## 不支持的

- 从 git 地址安装（`git+https://`、GitHub 地址）**可以**了：1.6.2 起这台手机上有真的 `git` 命令（只支持 https，没有 ssh）。
  私有仓库要先按 `git` 技能里的办法把令牌存好。
- 不支持需要安装时编译的包，和带 `.node` 动态库的包。
- `pnpm exec`、`pnpm dlx` 用不了（见上面「`.bin/` 里的命令直接运行不了」）。要临时用一个包：`pnpm add -D <包名>` 装进项目，再用 `node node_modules/<包名>/bin/xxx.js` 运行，用完 `pnpm remove <包名>`。
- 调用系统 Python、调用桌面包管理器的包自然也不行。

## 脚本文件里

`pnpm` 是命令里的函数，写进脚本文件就没了。脚本里要用就这样调用：

```bash
node "$ZCODE_ENGINE_DIR/npm/launch.mjs" add lodash
```
