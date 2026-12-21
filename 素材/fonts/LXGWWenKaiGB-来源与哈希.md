# 霞鹜文楷 GB（LXGW WenKai GB）来源与哈希

> 核验日期：2026-12-21。官方未修改 TTF，按 SIL OFL 1.1 随 App 分发。
> 本文件记录实际落地到 `workspace` 的两份字体资源与许可证副本的来源、完整性和英文覆盖核验结果。

## 1. 字体与版本

| 项目 | 内容 |
|---|---|
| 字体正式名称 | LXGW WenKai GB（霞鹜文楷 GB） |
| 版本 | v1.530（`name` 版本串：`Version 1.530; October 18, 2026`；`head.fontRevision` ≈ 1.53） |
| 官方仓库 | https://github.com/lxgw/LxgwWenKaiGB |
| 官方发布页 | https://github.com/lxgw/LxgwWenKaiGB/releases/tag/v1.530 |
| 许可证 | SIL Open Font License 1.1（保留字体名 `霞鹜`、`霞鶩`、`落霞孤鹜`、`落霞孤鶩`、`LXGW`，另附官方 Additional Permission） |
| 作者/版权 | Copyright 2022-2026 LXGW；Copyright 2020 The Klee Project Authors |
| 修改情况 | 未修改、未子集化、未改内部字体名、未做伪粗；官方 TTF 原样复制 |

## 2. 已落地的文件

| 用途 | workspace 内路径 | 官方原文件名 | 字节数 | SHA-256 |
|---|---|---|---|---|
| 常规字重（400） | `android/app/src/main/res/font/zcode_guofeng_regular.ttf` | `LXGWWenKaiGB-Regular.ttf` | 26,170,696 | `5561d48097d92e5ab99fe7b1459d381bbcdff533bfc479207b089c6860c3990e` |
| 中等字重（500） | `android/app/src/main/res/font/zcode_guofeng_medium.ttf` | `LXGWWenKaiGB-Medium.ttf` | 26,162,776 | `6d30174e433f33c582f6dc2e221aea0d53ca70f2f6ee12929bb60577bb24cc73` |
| 许可证原文 | `素材/fonts/OFL-LXGWWenKaiGB.txt` | `OFL.txt` | 5,173 | `a8aa32c38a3402ba4e40fb6d39c913300dd4a0336290dce5c14e3a2f9308d092` |
| 随 APK 打包的许可证副本 | `android/app/src/main/assets/licenses/LXGWWenKaiGB-OFL.txt` | `OFL.txt` | 5,173 | `a8aa32c38a3402ba4e40fb6d39c913300dd4a0336290dce5c14e3a2f9308d092` |

两个字重合计 52,333,472 字节（约 49.91 MiB）。资源文件名使用项目语义名，字体文件内部名称保持官方原样。随包许可证副本与 `素材/fonts/OFL-LXGWWenKaiGB.txt` 逐字节一致，放在 Android 默认 assets 目录下的 `assets/licenses/`，会随 APK 一起分发；`素材/ukiyoe/scripts/validate_assets.py` 会校验两份 OFL 文本与两份字体文件的哈希。

### 官方下载地址

- Regular：https://github.com/lxgw/LxgwWenKaiGB/releases/download/v1.530/LXGWWenKaiGB-Regular.ttf
- Medium：https://github.com/lxgw/LxgwWenKaiGB/releases/download/v1.530/LXGWWenKaiGB-Medium.ttf
- OFL：https://raw.githubusercontent.com/lxgw/LxgwWenKaiGB/v1.530/OFL.txt

### 下载与完整性说明

- 官方 GitHub 直连在大文件上不稳定（超时、HTTP/2 中断），因此使用 512 KiB 分块、逐块校验长度并拼装；最终字节数与 GitHub 发布资产 `Content-Length` 完全一致（Regular 26,170,696；Medium 26,162,776）。
- Regular 的 50 个分块中 48 块直接取自 `github.com` 官方发布地址，2 块（第 5、44 块）经镜像 `gh-proxy.org` 取得；这 2 块已重新从 `github.com` 官方地址下载并逐字节比对一致，故整份 Regular 与官方发行字节一致。
- Medium 的 50 个分块全部直接取自 `github.com` 官方发布地址。
- `OFL.txt` 取自 GitHub tag `v1.530` 的 jsDelivr 镜像（`fastly.jsdelivr.net` 与 `jsd.onmicrosoft.cn` 两个节点），两份 5,173 字节完全一致；文件头为 LXGW 版权声明与保留字体名，正文为 SIL OFL 1.1 全文。
- 下载与核验中间产物保存在独立目录 `font-work/`，脚本在 `font-work/scripts/`；未写入主会话的 `font-probe/` 文件，未改动主仓库。

## 3. 字体结构与元数据（fontTools 4.60.2 实测）

| 项目 | Regular | Medium |
|---|---|---|
| 格式 | 静态 TrueType（`glyf` + `loca`，非可变字体、非 CFF） | 同左 |
| 表数量 | 16 个真实表（`head`/`hhea`/`maxp`/`OS/2`/`cmap`/`glyf`/`loca`/`hmtx`/`name`/`post`/`vhea`/`vmtx`/`GPOS`/`GSUB`/`gasp`/`prep`） | 同左 |
| 字形数 `maxp.numGlyphs` | 47,278 | 47,278 |
| cmap 映射码位数 | 46,926（format 4 BMP 43,493；format 12 全量 46,926） | 46,926（同左） |
| `unitsPerEm` | 1000 | 1000 |
| 上伸/下伸/行距 | 928 / -256 / 0 | 928 / -256 / 0 |
| xHeight / capHeight | 468 / 695 | 468 / 695 |
| `OS/2.usWeightClass` | 400 | 500 |
| `OS/2.fsSelection` | `0x0040`（Regular） | `0x0040`（Regular 位） |
| `OS/2.fsType` | 0（Installable Embedding） | 0 |
| `head.macStyle` / `post.italicAngle` | 0 / 0 | 0 / 0 |
| 内部家族名（nameID 1） | `LXGW WenKai GB` | `LXGW WenKai GB Medium` |
| 内部子家族名（nameID 2） | `Regular` | `Regular` |
| 排版家族/子家族（nameID 16/17） | 无（即 `LXGW WenKai GB` / `Regular`） | `LXGW WenKai GB` / `Medium` |
| 全名（nameID 4） | `LXGW WenKai GB` | `LXGW WenKai GB Medium` |
| PostScript 名（nameID 6） | `LXGWWenKaiGB-Regular` | `LXGWWenKaiGB-Medium` |
| 厂商 ID | `LXGW` | `LXGW` |
| 整文件校验和（含 `checkSumAdjustment`） | `0xB1B0AFBA`（通过） | `0xB1B0AFBA`（通过） |
| fontTools `checkChecksums=2` | 全部表校验通过，无加载错误 | 同左 |

说明：Medium 是官方独立字重文件（字重类 500），其旧式 family name 为 `LXGW WenKai GB Medium`、旧式 subfamily 为 `Regular`，同时以 nameID 16/17 声明排版家族 `LXGW WenKai GB` / `Medium`。Android 侧通过资源名引用，不应依赖旧式 family 名判断字重；Compose 侧应显式按字重 500 映射该资源。

## 4. 英文、标点、符号与中英混排核验

核验使用 `fontTools.ttLib.TTFont` 读取 cmap（平台 0/3 的 Unicode 子表与最佳 cmap 一致，均为 46,926 个码位），结果两个字重完全相同：

| 核验项 | Regular / Medium 结果 |
|---|---|
| A-Z 大写字母 | 26/26 通过 |
| a-z 小写字母 | 26/26 通过 |
| 0-9 数字 | 10/10 通过 |
| 可打印 ASCII（U+0020–U+007E，95 个） | 95/95 通过 |
| 指定符号 `©®™°±×÷–—‘’“”…•€£¥` | 18/18 通过 |
| 常用中文/全角标点（52 个：`，。、；：？！“”‘’（）【】《》〈〉「」『』〔〕〖〗…—–·～￥％＃＆＊＋－／＜＞＝＠＿｛｜｝＾`、表意空格、`〝〞` 等） | 52/52 通过 |
| 全角 ASCII 变体 U+FF01–U+FF5E | 94/94 通过 |
| 全角形式区 U+FFE0–U+FFE5 | 6/6 通过 |
| CJK 标点区 U+3000–U+303F | 60/64；缺 U+302E `〮`、U+302F `〯`、U+3031 `〱`、U+3032 `〲`（韩文声调/迭代记号，非常用中文标点） |
| 中英混排样本（10 条 + 1 条符号样本，169 个去重非空白字符） | 169/169 全部有字形映射 |

中英混排样本覆盖：设置/主题界面文案、字体自身名称与版本、英文全字母句与数字、模型 ID 与文件路径、全角标点、中英文对话正文、更新日志与货币符号。所有非空白字符均解析到非 `.notdef` 字形。

补充观察（非硬性要求）：`→←↑↓`、`●○★☆✓✗№℃℉∞≈≠≤≥`、半角片假名、带重音拉丁字母均在 cmap 中；未发现 `✔`（U+2714）与 `✘`（U+2718）。

## 5. 许可证与再分发注意

- 许可证文件：`素材/fonts/OFL-LXGWWenKaiGB.txt`（与官方 v1.530 `OFL.txt` 逐字节一致，SHA-256 见上表）；APK 内副本在 `android/app/src/main/assets/licenses/LXGWWenKaiGB-OFL.txt`（同样逐字节一致，随包分发）。
- 官方版权声明含保留字体名 `霞鹜`、`霞鶩`、`落霞孤鹜`、`落霞孤鶩`、`LXGW`，并附 Additional Permission（仅针对未改源码重新编译，或仅为 Web 字体交付而子集化/转换格式的修改版）。
- 本次随 App 分发的是官方未修改 TTF，未子集化、未改内部名称、未伪粗；按 OFL 1.1 随包附带许可证原文与版权声明即可。README 中英许可表、`docs/licenses/第三方程序.md` 与 `docs/03-构建与安装.md` 已同步补齐霞鹜文楷 GB v1.530 的来源与许可说明。
- 如果后续要子集化、改名或修改字体，将构成 Modified Version，须遵守 OFL 的保留字体名等条款，不能沿用官方名称冒充原版；当前实施明确不做此类修改。

## 6. 复现与核验记录

- 隔离虚拟环境：`probe-tools/venv`（Python 3.9.6 + fontTools 4.60.2）。
- 核验脚本：`font-work/scripts/verify_fonts.py`（`python -I` 运行）。
- 核验报告：`font-work/reports/verify_fonts.json`（含完整 name 表、cmap 子表、样本逐条结果）。
- 下载分块与日志：`font-work/chunks/`、`font-work/downloads/`、`font-work/reports/*_download.json|log`。
