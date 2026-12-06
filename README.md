# 涂鸦zcode（仓库 zcode-P26）

> **一个 App，同时适配两台手机**：Zinwa / Xelex 的 **Q25**（720×720）和 **P26**（1440×1440），都是 3.5 英寸方形屏、实体全键盘、Android 14。
> 在手机上**本地运行 ZCode**：ZCode 自己的服务端和智能体跑在 App 自己的进程里（Node 24），界面是**原生的安卓程序**（Kotlin / Jetpack Compose）。
> 不 root，不用 Termux / proot，不拿 WebView 承载界面，模型直连各厂商 API。

- 版本：**1.5.2**（设置 → 常规的最底下）。应用名：**涂鸦zcode**。许可证：**MIT**（见 [LICENSE](LICENSE)）。
- 状态：**1.5.2 已完成**（Q25 真机上验证过，用户又让模型在真实链路上跑了一遍）。更早的：1.4「在手机上编安卓 App」在 Q25 真机上用户实测通过（从编译到安装）；1.3.6 修好的裸命令在 P26 和 Q25 上通过；1.3.7 修好的文件护栏在 P26 上通过。1.4.1 是两条开发线的合并加内置技能，按用户要求没有上真机。

## 1.5.2 做了什么

**前端工具链能用了、多了一道命令底线、图片能处理了，还有两处界面的修正。**

### 一、前端工具链：Vite 7、vitest 3、TypeScript 能用了

- **内置 esbuild**：它是独立的程序，App 不能运行数据目录里的程序，所以以 `libesbuild.so` 自带（`tools/fetch-esbuild.mjs`，版本和校验值钉死，出包前核对）。
- **原生包闸门改写**：不管哪个包依赖，esbuild 都钉在自带的 0.28.2，rollup 换成纯 wasm 的 `@rollup/wasm-node`，TypeScript 够得到 7 的写法改成纯 JS 的 6.0.3。
  `dependencies`、`devDependencies` 都改（`pnpm add -D typescript` 是常规写法，不能漏）。
- **护栏修了一处误伤（不放松护栏）**：vite、vitest、eslint 这些工具会一路往上层找配置文件，问范围外的文件在不在，原来一律拒绝，工具当场就崩。
  现在只在**模型用命令起的子进程**里，`stat` / `lstat` / `access` 对范围外的文件一律回答「不存在」（在不在都是同一个回答，探不出任何东西）；
  智能体自己的进程和四个 MCP 服务器一个字不改，照旧拒绝并说明原因。
- Q25 真机实测：`pnpm add vite@7 vitest@3 typescript esbuild` 约 4 秒装完；`vite build` 1.2 秒；vitest、tsc 都正常；开发服务器 + 内置浏览器能看页面。
- **还是不行的**：Vite 8、最新的 vitest（依赖 lightningcss / rolldown）；所有 `.node` 动态库（这个 App 的启动器没有把 Node 的接口开放给外部模块，要改启动器才行）。
  `node_modules/.bin/` 里的命令、`pnpm exec`、`pnpm dlx` 在手机上跑不了——要用 `node node_modules/<包名>/bin/xxx.js`，技能说明里写清楚了。

### 二、命令底线：有几类命令永远不会运行

范围护栏管「文件能碰哪里」，管不了 `rm -rf ~` 这种范围内的灾难命令。新增 `engine/hardline.cjs`（改编自 DSH-Android，MIT）：
递归删整个存储 / 工作区 / Download、删引擎 / 密钥 / 凭据目录、往块设备写、格式化、重启、恢复出厂、fork 炸弹、把下载或解码的内容直接交给 shell 执行……
**用户同意也不跑，任何权限档位下都不跑**。模型看到的是「[命令底线] 这条命令没有执行……不要换个写法去绕」。删项目里的东西不受影响。
上游的命令快照是用 base64 + eval 定义函数的，所以底线是**把字面量解出来查内容**，不是一见编码就拦（真机上才知道的，否则每条命令都被拦）。

### 三、Python 能处理图片了：随包带 Pillow

以前以为装不了，其实是 pip 的配置造成的（传了 `-i` 就不再加 Chaquopy 自己的仓库）。Pillow 11.0.0：建图、缩放、旋转、裁剪、按质量存 JPEG / PNG。
这个编译没带 WebP；numpy 还是不能装。

### 四、界面

- **对话里的表格**：库自带的表格每格只显示一行，长的内容全变成「…」。换成自己的组件：列宽按内容算，放不下先换行，怎么压都放不下才横向滚动。
- **输入框打不出中文**：输入框每次变化都把输入法的「组合区」丢了，正在拼的拼音被当成英文提交掉。现在保留组合区。
  代码层面的原因确定了、单测钉住了；模拟器上没能复现，要在你自己的手机上用输入法试。

### 五、顺手修的

- `read_document`：rtf 的行范围结束行原来不生效；`.markdown` / `.jsonl` / `.ini` / `.srt` 这些纯文本后缀原来读不了；越界时的提示换成中文。
- Node 这一侧的护栏把内置 Python 的运行时目录（`files/chaquopy`、`files/chaquopy-ext`）也设成只读，和 Python 那一侧对齐。
- 「登录完成」的通知跟着「任务通知」的开关（原来关了还会弹）。
- `npm` / `npx` 的指引、八份技能说明都按这次的变化更新了（命令底线、前端工具链、Pillow、本地开发服务器用内置浏览器打开）。

## 1.5.1 做了什么

**五件事合成一个版本**：手机上能跑 Python、能装 npm 包、能做 git、读文档补齐了 outline、设置里能检查更新。

### 一、内置 Python（给模型的工具：`python_run`）

真的 CPython 3.12（Chaquopy，MIT），跑在独立的 `:python` 进程里：卡死、吃光内存都能直接杀，下次调用自动重启。
- 能用的第三方库：requests（联网）、PyYAML、openpyxl（Excel）、python-dateutil、black（格式化）、isort（整理 import）、
  pyflakes / pycodestyle / mccabe（检查；**flake8 本身没有**——它要 multiprocessing，Chaquopy 没带）。
- 不能：asyncio、numpy/pandas 这类带原生扩展的包（1.5.2 起带了 Pillow）、起子进程、ctypes、multiprocessing、Java 互调。
- 文件只能在 App 自己的目录和 Download 里读写，和别的工具同一套护栏（Python 侧用审计钩子实现，见 `docs/02`）。
- 默认 60 秒、最多 300 秒；内存超过 512 MB 结束进程。输出各截 100 KB。
- 包体：APK 增加约 8 MB（Python 运行时 + 标准库 + 上面的包）。

### 二、内置 pnpm（模型在命令里直接 `pnpm add`）

- pnpm 11.28.9 随引擎包走（裁掉 node-gyp、别的平台的二进制之后 18 MB），模型直接写 `pnpm add lodash`。
- 安装前把必须的设置并进工作区的 `pnpm-workspace.yaml`：扁平布局、拷贝安装、关安装脚本、商店在 `~/.zcode/pnpm`、原生包闸门。
- **原生包装不了**：在解析阶段就拒（不下载任何文件），并给一句中文说明和纯 JS 的替代品（node:sqlite、jimp、fflate……）。
- 没有 npm / npx / yarn：写这几个会给一句「用 pnpm 怎么写」的指引。

### 三、内置 git（9 个 `git_` 开头的工具）

isomorphic-git 1.45.2（纯 JS 的 git 子集，单文件 569 KB）：`git_init` / `status` / `diff` / `log` / `commit` /
`branch`（含合并）/ `clone` / `pull` / `push`。
- **`git_push` 每次都要用户确认**；其余八个免确认。
- 凭据在 `~/.zcode/git-credentials.json`（按主机），署名在 `~/.zcode/gitconfig.json`。
- 有冲突时列出冲突文件、留下冲突标记，解决后 `git_commit` 自动生成合并提交；也可以放弃合并。
- 没有 rebase、submodule、hooks、SSH；远端只走 HTTP(S)。
- 给上游打了第二个补丁：工作区一旦是 git 仓库，模型环境信息里的分支/状态/最近提交用 isomorphic-git 来答
  （以前没有 git 程序时给的是假快照）。

### 四、读文档：`mode="outline"` 真的实现了

1.5.0 的说明里写了「大文档先 outline 看结构」，但代码里只实现了 info，传 outline 会返回全文。
现在每种格式只返回结构：docx/odt 给段落数、表格数和标题目录；xlsx 列全部工作表和行列数；pptx 每页标题；
pdf 页数；epub 章数和章标题；Markdown 标题目录；CSV 表头。

### 五、设置里能检查更新

设置 → 通用 最底下，版本号旁边：**检查更新 → 下载更新 → 安装更新**。
- 清单在腾讯云 COS 上（`apps/tuya-zcode/version.json`），比的是内部版本号。
- 下载时边下边算 SHA-256，校验通过才留下；安装交给系统安装器，用户点「安装」才装（覆盖安装不丢数据）。
- 签名必须一致：出包脚本每次都核对签名指纹（桌面「涂鸦zcode-签名备份」里有说明和备份）。

### 顺带的

- 修掉打包脚本末尾体积报告的一个老毛病（统计子目录时互相覆盖，pdfjs 一直没被算进去）。
- `build.gradle.kts` 里重复的 `isDebuggable` 赋值去掉了。

## 1.5.0 做了什么

**手机上能读文档了，工具链也变得更省缓存。** 两件事合成一个版本发（工具集只变一次）。

### 一、文档读取（给模型的工具：`read_document`，只加这一个）

- 支持 **docx / xlsx / pptx / pdf / rtf / odt / epub**，以及 **GBK/GB18030 编码的 txt、csv**。
  docx 保留标题层级、列表、表格；xlsx 有工作表名、单元格、日期、合并提示；pptx 按页给标题和要点；
  pdf 抽文本层，扫描件会明确说「需要 OCR」；epub 按章节分页。
- 大文档先 `mode="outline"` 看结构，再按 `pages` / `sheet` / `slide` / `range` 分页读，结果带「还有多少、怎么继续」。
- 旧格式 doc/xls/ppt 不支持，会提示另存为新格式。
- GBK：安卓上的 Node 是 small ICU，不支持 GB18030 解码，所以随包带了一张 GBK 映射表（47 KB）。
- 安全：zip 炸弹上限、单文件解压上限、解析超时、返回字数上限。
- 包体增加约 3.4 MB（pdfjs 文本抽取 + cmaps + 字体 + GBK 表）。

### 二、工具清单稳定化（缓存命中率）

- 工具排序一律用字节序；本地工具（插件带来的）也按名字排，不再按注册先后。
- 打开探针（放一个 `files/home/.zcode/cache-debug.flag` 再重启）时，每轮记录工具集指纹（sha256 前 16 位），
  变了才记一行、带新增/移除，写在 `files/home/.zcode/toolset.log`。
- `ZCODE_TOOL_FREEZE=1` 可冻结会话内的工具集（中途新连上的工具下个对话生效），默认关。

### 三、内置技能

现在是五份，都是内置、默认开启：`android-build`、`android-cli`、`documents`、`zcode-browser`、`涂鸦zcode使用引导`。

## 1.4.3 做了什么

**修好 1.4.2 里提示文字没填空的问题**：截图、录屏保存后的提示会把 `{path}` 原样显示出来（该填文件路径的地方）；
失败提示里的 `{reason}` 也一样。原因是用错了填空方法（用了 `format`，项目里其它文案都用 `replace("{path}", …)`）。
现在提示里显示真实路径，例如「已截图，存在 Download/涂鸦zcode浏览器/截图-20261206-023457.png」。只改提示文字，功能没动。

## 1.4.2 做了什么

**内置浏览器加了三样：截图、录屏、转 PDF。**

- **截图、录屏是给用户用的**：浏览器面板工具条上多了两个涂鸦图标的小按钮（用 LibTV 生成，和界面其它图标是一套）。
  截图按一下就存一张 PNG；录屏按一下开始、再按一下结束，存成 MP4，录的时候按钮旁边显示计时。
  两个都**只截、只录浏览器里的网页**，不含浏览器外面的任何东西。文件存在 `Download/涂鸦zcode浏览器/` 里。
- **没有做成给模型的工具**：安卓的网页控件只有 App 在前台、面板显示着时才出画面，模型没法保证这一点。
  所以技能说明里告诉模型：需要看画面时可以请用户按按钮，然后自己去读存下来的文件。
- **转 PDF 是给模型的工具**（`browser_pdf`）：把当前网页整页转成 PDF，按纸张分页，参数照 Chrome 的打印框
  （纸张、横竖、缩放、页码、页边距）。每一页是一张画面：版面同屏幕，但文字不能选中。
- 顺带：给编辑器里的模拟模型加了「带参数调工具」的剧本，模拟器上就是这么验的。

## 1.4.1 做了什么

**两条开发线合并成一个项目，技能改成随安装包内置。**

- 合并了「在手机上编安卓 App」那条分支（1.4）和主线（1.3.7 的护栏修复）。两边都动了文件护栏，但改的不是同一处，互不冲突。
- 内置技能：装完就有，默认开启（用户自己手动关掉的除外）。
  - `android-build`：怎么在手机上编安卓 App
  - `android-cli`：这台手机的命令行环境有什么、没什么
  - `zcode-browser`：怎么用内置浏览器
  - `涂鸦zcode使用引导`：在这个 App 里工作的基本规矩——文件能写在哪、哪些程序能跑、踩过的坑
- 「浏览器控制」开关的默认值从关改成开（浏览器技能要靠它才有效）；手动关过的不受影响。


## 在这个项目里加工具前，先看三条铁律

在这台手机上跑外部程序有三条实测出来的规矩，违反其中任何一条，表现都是「命令没有输出、会话突然结束」：

1. **不能执行 App 数据目录里的程序**（`Permission denied`，退出码 126）。要执行的程序必须以 `lib*.so` 打进 APK（落在 `nativeLibraryDir`），再在 `files/bin` 里建链接。只被读取的内容（jar、脚本、数据）放数据目录没问题。
2. **自带的 bash 必须是打过补丁的**（`tools/patch-bash.py`，出包时会自动核对）。它是 Alpine 的 bash-static（musl 静态链接），
   判断「文件能不能执行」时会调 `faccessat2`，安卓对 App 的系统调用过滤直接把 bash 杀掉——这就是「裸命令静默中断」的真正原因。
   换 bash、或者新增任何 musl 静态链接的程序，都要先在 App 自己的进程里按 `docs/02` 的对照实验测一遍。
3. **不要再引入 BusyBox**：它在这个环境下跑不起来，还会连累整条命令会话。

细节、对照实验的完整表格和自查办法见 [`docs/02-架构设计.md`](docs/02-架构设计.md) 开头的「三条铁律」。
那一节还有一条用五个版本换来的教训：**验证必须在智能体真正走的链路上做**（上游会给每条命令套一层「快照」，不是随手起的 `bash -c`）。

## 1.4 做了什么

**在手机上直接编、装安卓 App，不用装 JDK。** 模型在这台手机上就能把一个纯 Java 的安卓工程从源码编成 APK、装上、打开。

- 给模型用的命令：`zc init`（建工程）→ `zc build`（编出 APK）→ `zc install`（安装）；另有 `zc run`、`zc install-status`、`zc key`、`zc doctor`。
  单步工具 `aapt2`、`javac`（背后是 ECJ）、`d8`、`apksigner` 用法和官方的一样。
- 做法：借系统自带的 Java 运行时跑 ECJ、d8、apksigner，加原生的 aapt2，全部随安装包分发（约 40 MB；安装包从 92 MB 涨到 126 MB）。
- 安装要多开一个权限：**设置 → 权限 → 开发 → 安装自己编出来的 App**。不做安卓开发不用开；开了之后每次安装系统仍会弹确认框，由你点「安装」。
- 范围：纯 Java 8 + XML 资源的 App。Kotlin、Compose、Gradle 工程、AndroidX 这类带资源的第三方库不支持。
- 2026-12-05：Q25 真机上用户实测从编译到安装全部通过；zcode-q25 模拟器上连模型的真链路也验过。

细节见 [`docs/02-架构设计.md`](docs/02-架构设计.md) 的「在手机上编安卓 App」一节。

## 1.3.7 做了什么

**修好了文件访问护栏的三处毛病**。它们都出自一次真实使用：在手机上让模型做一份 PDF，结果屡屡碰壁。

- **写文件被误拒**：文件内容只要以 `/` 开头（JS 文件第一行的 `//` 注释、CSS 的 `/*` 注释），就被当成越界的路径拒掉。护栏检查文件句柄的方法时，把「要写的内容」当成了「路径」。
- **命令被误伤**：脚本里的正则 `/url\(...\)/` 被当成要访问 `/url`；习惯性的 `cd /tmp 2>/dev/null || cd ~` 被当成越界（安卓上根本没有 `/tmp`）。现在命令里的 `/xxx` 只有在第一段是真实存在的顶级目录时才算路径，真正的越界照拦。
- **拦截记录一直没写出来**：护栏把自己拦掉了。现在每次拦截都会记进 `files/logs/file-guard.log`。

另外给模型看的说明里加了一条：临时文件放 `$TMPDIR`。

## 1.3 做了什么

**修好了「模型跑裸命令时整条命令静默中断、只能写绝对路径」。**

- 1.3 移除了跑不起来的 BusyBox，改用系统自带的 toybox（两百来个命令，外加 `awk`、`unzip`）。
- 1.3.1–1.3.5 一直在给 bash「预先登记命令路径」，方向错了：真正的原因是自带的 bash 自己会被系统杀掉（铁律 2），
  而且登记会被上游的快照冲掉。这五个版本都没有解决问题。
- 1.3.6 给 bash 打了一处补丁（只改一条指令的 4 个字节），把那一套登记全部拆掉。

现在裸命令直接写名字就行：`ls`、`cat`、`head`、`grep`、`sed`、`awk`、`find`、`cp`、`mv`、`rm`、`mkdir`、`tar`、`gzip`、`unzip`、`sh`、`node`、`rg`、`bash`…，
`[[ -x 文件 ]]`、`[ -r 文件 ]`、`type`、`command -v` 也都正常。没有的仍然是 `git`、`python3`、`curl`、`zip`、`wget`、`java`。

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
node tools/test-build-tools.cjs                    # 「在手机上编安卓 App」的工具在电脑上能测的部分
tools/dev-cycle.sh --no-engine                    # 编调试包 → 装到连着的手机 → 启动 → 等引擎就绪
tools/build-release.sh --no-engine                # 正式签名的包 → dist/tuya-zcode-v1.2.apk
```

对设备执行 adb 都经过 `tools/device.sh`，用环境变量 `ZCODE_DEVICE` 选设备：`p26`、`q25`、`emu-p26`、`emu-q25`；不指定时两台真机里只连着哪台就用哪台——
**两台都连着时一定写明是哪台**（`tools/p26.sh`、`tools/q25.sh`，或者直接 `adb -s <序列号>`）。细节见 [`docs/03`](docs/03-构建与安装.md)。

整个文件夹可以拷到别处用（1.4 就是这样在一份拷贝里并行开发、做完并回来的）：`tools/env.sh` 按它自己的位置取项目根目录。

## 目录结构

```
zcode-P26/
├── README.md                 ← 本文件
├── LICENSE                   ← MIT
├── docs/                     ← 项目文档
├── upstream/ZCode/           ← ZCode 源码（v4.0.0，commit a4b4445）。只读，不改
├── engine/                   ← 引擎入口、预载脚本、打包脚本；build-tools/ 是「在手机上编安卓 App」的命令行，skills/android-build/ 是给模型看的技能说明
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
| 引擎运行时（Node 24 安卓原生库等）、ripgrep | [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android) 的预编译产物 | Node.js 许可 / Apache-2.0 |
| bash 5.2.15 | Alpine 的 `bash-static`（经 DSH-Android 的预编译产物带入）；**本项目打了一处二进制补丁**（`tools/patch-bash.py`，见「三条铁律」第 2 条） | GPL-3.0-or-later |
| 命令行工具 | 安卓系统自带的 toybox（两百来个命令）、系统里的 `awk` / `unzip`，加上自带的 `node` / `rg` / `bash` | 各自的许可证 |
| aapt2 及其共享库（abseil、protobuf、fmt、libpng、expat、libc++） | Termux 软件源的预编译包（`tools/fetch-build-tools.py` 生成，版本和校验值锁在 `android/prebuilts/build-tools/termux.lock.json`）；**本项目改过它们**：依赖名原地改写，libc++ 改名 `libzcxx.so` | Apache-2.0（aapt2、abseil、libc++）；BSD-3-Clause（protobuf）；MIT（fmt、expat）；libpng 许可 |
| ECJ（Eclipse 的 Java 编译器）、d8、apksigner、android.jar（「在手机上编安卓 App」用） | Termux 软件源的 `ecj` 包；安卓 SDK 的 build-tools 和 platforms | EPL-2.0（ECJ）；BSD-3-Clause（d8）；Apache-2.0（apksigner）；安卓 SDK 许可（android.jar） |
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
