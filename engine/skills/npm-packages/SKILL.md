---
name: npm-packages
description: 在这台手机上给项目装 npm 包（第三方 JS 库）时用。这里没有 npm / npx / yarn，用的是随 App 自带的 pnpm；只支持纯 JS 的包，原生包装不了，说明里有替代品和出错时的做法。
---

# 装 npm 包

这台手机上没有 npm、npx、yarn，用的是 pnpm（随 App 自带，纯 JS，由 App 自带的 node 运行）。命令里直接写 `pnpm …`。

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
- **`node_modules/.bin/` 里的命令直接运行不了**（它们开头的 `#!/usr/bin/env node` 在这台手机上找不到解释器）。要运行包自带的命令行工具，写成 `node node_modules/<包名>/bin/xxx.js 参数`。
- `package.json` 里自己写的脚本（`"test": "node test.js"`）用 `pnpm run test` 能跑；脚本里如果调用了 `.bin/` 里的命令，同样会失败。

## 什么包装不了

原生包——要编译的、或者带着电脑上用的二进制程序的。常见的：better-sqlite3、sqlite3、canvas、esbuild、@swc/core、sharp、puppeteer、playwright、onnxruntime-node、tree-sitter、node-pty。

被拒了，命令的输出里会有一句「涂鸦zcode 说明」，告诉你卡在哪个包。这时**没有下载任何文件**，换版本、重试都没用，要换纯 JS 的实现：

| 想做的事 | 用这个 |
|---|---|
| SQLite 数据库 | `node:sqlite`（Node 自带，不用装）或 sql.js |
| 处理图片 | jimp |
| 读写 zip | fflate、yauzl、yazl |
| 压缩、加密、哈希 | Node 自带的 zlib、crypto |

装完如果看到「涂鸦zcode 提示：某个包里带有预编译的二进制」，说明闸门漏掉了一个：那个包在手机上加载不了，脚本里 `require` 它会失败，同样要找替代包。

## 出错怎么办

| 现象 | 怎么做 |
|---|---|
| 连不上下载源、校验没过 | 检查网络；或者在命令后面加 `--registry https://registry.npmjs.org/` 换官方源 |
| 下载源上没有这个包 | 检查包名；刚发布的版本镜像可能还没同步，过一会儿再试或换官方源 |
| 这个项目的 node_modules 不是 pnpm 装的 | 先把 node_modules 删掉，再 `pnpm install` |
| `是项目自己的脚本运行时出错了` | pnpm 只是转发了脚本的退出码，看上面的输出；脚本里只能用 node 和系统自带的命令 |

## 不支持的

- 不支持从 git 地址安装（`git+https://`、GitHub 地址）：pnpm 要靠 git 命令，这台手机上没有。
- 不支持需要安装时编译、或带原生可执行文件的包。
- 调用系统 Python、调用桌面包管理器的包自然也不行。

## 脚本文件里

`pnpm` 是命令里的函数，写进脚本文件就没了。脚本里要用就这样调用：

```bash
node "$ZCODE_ENGINE_DIR/npm/launch.mjs" add lodash
```
