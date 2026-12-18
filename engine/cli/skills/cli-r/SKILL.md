---
name: cli-r
description: "在手机上使用外置 R 4.5.1（CRAN 的 Debian 11 包）：入口 r 与 r-script 的写法、怎么用 png / svg / pdf 出图（中文直接能显示）、装不了新版本的包（没有编译器）、system() 能起外部命令但子进程只有整机护栏、中文文件名、512 MB 内存预留与 1.5 GB 看门狗、窄权限边界、失败怎么回话。这份技能随外置 R 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 R，且任务涉及编写、运行或排查 R 脚本，用 R 做统计计算、数据处理、建模或者出图时使用。"
---

# 外置 R 4.5.1（CRAN 的 Debian 11 包）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「R工程」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：R 4.5.1，CRAN 给 Debian 11 编的官方包（Linux arm64，glibc 版）。带 R 本体、base 包和 15 个推荐包（名单在第二节）；下载约 **86 MB**、装好约 **146 MB**（整棵树，没有裁剪别的）。
- **没带什么**：没有编译器（所以装不了新的 CRAN 包）；没有 Tk，也没有显示服务器（开不了窗口）；没有 tidyverse、`data.table`、`ggplot2` 这些第三方包。
- **什么时候用**：用户点名要 R、手头是 R 脚本或 `.rds` / `.RData` 数据、要用只在 R 里才有的模型时。普通的算个数、画张图、整理表格，内置的 `python_run`（pandas / matplotlib）更快也更省内存，不必绕到 R 来。
- **控制权**：安装、卸载和开关**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。手机内置没有 R，所以它**只有开关、没有两档**。开关关掉以后，模型和用户终端都不能用它，这份技能也会同步消失。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。**

---

## 一、入口：`r` 和 `r-script`

两个入口跑的是同一个程序（真正的 R 二进制是包里的 `usr/lib/R/bin/exec/R`），区别只在前面的参数：

| 入口 | 就是 | 例子 |
|---|---|---|
| `r` | R 本体，后面跟的全是 R 自己的参数 | `r --version`；`r --slave -e 'mean(1:10)'`；`r -f 分析.R` |
| `r-script` | `R --slave --no-echo -f`（和电脑上 `Rscript` 一个意思） | `r-script 分析.R` |

```bash
r --version
r --slave -e 'cat(R.version.string, "\n"); print(packageVersion("MASS"))'
r-script 分析.R
r-script 分析.R --args 数据.csv 图.png
```

用 `cli_run` 调：不给 `program` 就是 `r`；跑脚本文件用 `program` 选 `r-script`：

```json
{ "name": "r", "args": ["--slave", "-e", "summary(mtcars)"] }
{ "name": "r", "program": "r-script", "args": ["分析.R"], "timeoutMs": 300000 }
{ "name": "r", "program": "r-script", "args": ["分析.R", "--args", "数据.csv", "图.png"], "timeoutMs": 300000 }
```

五条硬规矩：

1. **`r` 后面没有子命令**，全是 R 自己的参数（`--version`、`--slave`、`-e 表达式`、`-f 文件`），和电脑上的 `R` 一样。直接用 `r` 时带上 `--slave`：不打印启动横幅、不回显命令。不给 `-e` / `-f` 的话 R 会去读标准输入（在终端里就是等人敲的交互模式）；`cli_run` 不接标准输入，读到末尾就什么也不做地退出了。
2. **`r-script 脚本.R` 就是 `R --slave --no-echo -f 脚本.R`**。它不像 `Rscript` 那样自动把脚本后面的参数交给脚本：脚本要带参数，在脚本名后面写 `--args`，脚本里用 `commandArgs(trailingOnly = TRUE)` 取。
3. **`cli_run` 用 `program` 选 `r-script`**，名字只有这一个写法（没有 `rscript`，写错了是退出码 127）。`zc_cli r …` 等价于 `r …`；`zc_cli` 没有 `program` 参数，`r-script` 用它自己的函数。
4. **写进独立 `.sh` 脚本文件时函数就不在了**（`r` / `r-script` 是交互 shell 里的函数）：改用 `cli_run`；一定要写进脚本时，照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器调 `files/cli/r/` 下的 R 二进制，后面接 R 自己的参数（`r-script` 就是它带上 `--slave --no-echo -f`）。
5. **不要把整张表打印出来**：`cli_run` 的 stdout、stderr 各截断 200 KB，看数据用 `head()`、`summary()`、`str()`。

R 的参数和函数以 **`r --help`**、`?函数名` 为准，不要凭记忆猜。

---

## 二、能用的包：只有 base 和 15 个推荐包

- **预装的就这些**：R 自带的 base 包（`stats`、`graphics`、`grDevices`、`utils`、`datasets`、`methods`、`grid` 这些）和 15 个推荐包——`boot`、`class`、`cluster`、`codetools`、`foreign`、`KernSmooth`、`lattice`、`MASS`、`Matrix`、`mgcv`、`nlme`、`nnet`、`rpart`、`spatial`、`survival`。
- **能用的包就是预装的这些**：`installed.packages()` 列出来的那些（base 和上面那 15 个推荐包）。`install.packages()` / `update.packages()` 在这里用不了（没有编译器，预装库也是只读的），所以**装不了新版本的包**。要别的功能，看能不能用预装的包做到；做不到就如实告诉用户。**不要换路子**：不去下载源码或别的二进制来装，也不让用户去别处找。
- **数据整理和画图用 base R 和 `lattice`**；Excel 文件先由你用内置 Python（`python_run` 里的 pandas / openpyxl）转成 CSV 再交给 R 读；中间结果用 `saveRDS()` / `readRDS()` 存在当前工作区里。
- **版本以机器上报的为准**：包版本查 `packageVersion("MASS")`，装了哪些查 `rownames(installed.packages())`，R 的版本查 `R.version.string`——**不要凭记忆报版本号**。
- **不要动预装的包**：`remove.packages()`、`update.packages()` 都不要调。

---

## 三、出图：存成文件，不开窗口

- **开不了窗口**：手机上没有显示服务器，`x11()` 报 `unable to open connection to X11 display`；Tk 没带，`tcltk` 用不了。出图一律存成文件。
- **走 cairo 的图形设备都能用**：`png()` / `jpeg()` / `tiff()` / `bmp()` / `svg()` / `cairo_pdf()`，再加上 `pdf()`（它自带字体、不用系统的，**图里不能有中文**，见下面）。图存到**当前工作区**，画完把路径写进回话，用户点开就能预览：

  ```r
  png("拟合图.png", width = 1200, height = 800, res = 150)
  plot(mtcars$wt, mtcars$mpg); abline(lm(mpg ~ wt, data = mtcars))
  dev.off()

  cairo_pdf("报告图.pdf", width = 8, height = 5)   # 矢量图、要中文就用它（字体嵌进 PDF）；多页就接着画
  plot(1:10, main = "十个点")
  dev.off()
  ```

- **先开设备再画、画完 `dev.off()`**：不开设备直接 `plot()`，R 会自己开一个 `pdf()` 设备、悄悄把图写进当前工作区的 `Rplots.pdf`，那多半不是你要的东西。
- **图里的中文直接能显示**（2026-12-17 真机实测：png / jpeg / tiff / bmp / svg / `cairo_pdf()` 都试过，默认字体和指定「黑体」「文泉驿微米黑」都正常）：拉丁字母用 **DejaVu**，中文用随 R 一起装的两个文泉驿字体（微米黑主力、正黑补缺的字），字体配置由启动器设好，不用自己设。
- **例外是 `pdf()` 这个设备**：它不用系统字体，图里一有中文就报 `unknown encoding 'latin1' in 'mbcsToSbcs'`。要矢量图又有中文，用 `cairo_pdf()`。
- `capabilities()` 里 X11 是 TRUE（模块能加载），但这台手机没有显示服务器，`x11()` 开不了窗口；拿不准别的图形能力时可以跑一下 `capabilities()`。

---

## 四、外部命令只调系统自带的，PSOCK 集群用不了

- **`system()` / `system2()` / `pipe()` 能用，但别拿它们碰外面的东西**：这台设备上 `/bin/sh` 是有的（`Sys.which("sh")` 给 `/system/bin/sh`），2026-12-17 真机实测 `system("ls")`、`system2("ls")`、`pipe("ls")` 都正常。**但它们起的子进程拿的是整机护栏规则，不是这个工具的窄权限**——收窄的那一层只管工具自己的进程。所以：读文件用 R 自己的 `read.csv()` / `readLines()` / `readRDS()`，写用 `write.csv()` / `saveRDS()` / `sink()`；真要调外部命令，只调系统自带的那几个（`ls` / `wc` / `sort` 之类），**绝不让它去读下载文件夹、别的项目、App 配置与凭据**。
- **要调别的工具（ffmpeg、Python 这些）由你在 R 脚本外面分步做**：R 存出中间文件，你接着调下一个。
- **`parallel::mclapply`（fork）可用**，`makeCluster()` 建 PSOCK 集群**会挂住**（2026-12-17 真机实测：4 分钟没返回、被超时杀掉），不要用。fork 出来的子进程算在同一个进程组里，一起受 `cli_run` 的 1.5 GB 看门狗管，`mc.cores` 不要开大。

---

## 五、环境变量与中文

- **该设的启动器都按清单设死了**：`R_HOME`、`R_SHARE_DIR`、`R_LIBS_SITE`、`R_LIBS_USER`、`FONTCONFIG_PATH`、`LC_ALL=C.UTF-8`。**你改不了**——它们不在传给工具的环境变量白名单里，你在命令前面写 `R_HOME=… r …` 也不会生效，不要试着换，也不要让用户去改。
- **中文文件名、中文输出直接就是正常的，不用加任何参数**（`LC_ALL=C.UTF-8` 启动器已经设好）：读 `数据.csv`、写 `结果.csv`、打印中文都正常。真遇到乱码或问号，先确认跑的是本工具的 `r` / `r-script` 入口，再把报错原文告诉用户。
- 图里的中文也能显示（`pdf()` 设备除外），见第三节。
- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`Sys.timezone()` 是 `Asia/Shanghai`，`OlsonNames()` 有 599 个时区，`as.POSIXct(..., tz="Asia/Shanghai")` 等带时区名的换算正确（已真机验证）。不再需要按 UTC 处理。

---

## 六、内存

- **启动前预留 512 MB**：过 45% 后台内存预算，不够直接拒（退出码 126，stderr 里有「内存不够，不启动」的人话提示）。
- **经 `cli_run` 跑有 1.5 GB 的运行期看门狗**：进程组内存超过 1.5 GB 就整组停掉，退出码 **125**。R 是把数据读进内存算的：大文件只读要用的列和行（`read.csv(..., colClasses = ..., nrows = ...)`）、分批处理、用完的对象及时 `rm()` 再 `gc()`。这是有意的闸，不要想法子绕。命令行直跑没有这个看门狗，内存吃爆可能被安卓系统直接杀掉。
- **一次只跑一个大活**：R 的大计算，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。
- **有超时**：`cli_run` 默认 120 秒、最多 600 秒；拟合模型常常超过 120 秒，记得调大 `timeoutMs`，跑不完的分步、把中间结果存成文件。

---

## 七、窄权限与下载文件夹

- 外置 R 自己只能读写：**当前工作区**、**工具自己的家（`files/cli-home/r`，模型连读都不许）**；只能只读：自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。即使「文件访问范围」开了「整个存储」，外置工具依然走窄规则。
- **绝不让 R 直接读写下载文件夹（`Download`）**，它也看不到其他项目、App 配置与凭据、引擎、日志和其他工具的家。
- **需要用下载文件夹里的数据，或交付产物（图、表、PDF）时**：读输入先由你用正常文件操作拷进当前工作区；交付时把产物留在当前工作区，把路径写进回话出产物卡片（用户可点「存到下载文件夹」）；只有用户明确要求存进下载文件夹时，再由你单独搬运。
- **临时文件**：工具自身临时目录由启动器指到工具家目录下的 `tmp/`（R 的 `tempdir()` 就在那里），不占用 App 公共缓存；工作区里的临时测试文件用完立刻删。

---

## 八、退出码

| 码 | 含义 |
|---|---|
| 0 | 正常 |
| 126 | 启动前被拒：内存预算不够 / 工具被停用 / 工作区不合法 / 清单钉死的环境变量没设上 |
| 127 | 没装、`program` 写错或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 其它 | 程序自己的退出码，原样透传（脚本里出错停下时 R 的退出码是 1） |

## 九、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；说明建议 8 GB 内存及以上的手机使用；等其他重任务结束再试 |
| 退出码 126（提示已停用） | 用户把「R工程」的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「环境变量 … 设不上」 | 启动器按清单设 `R_HOME` 这些变量时没设上（正常不该出现） | 把报错原文如实告诉用户，请用户到「设置 → CLI」里删掉重装；不要自己去设这些变量绕 |
| 退出码 127 | 没装、`program` 写错，或程序文件不在 | `program` 只认 `r-script` 这个写法；没装就告知去「设置 → CLI」安装（建议 8 GB 内存及以上）；程序文件不在就请用户到那里删掉重装；你没有安装工具 |
| 退出码 125（`cli_run`），返回里带「内存超过上限」 | 进程组内存超过 1.5 GB 看门狗上限 | 如实把退出码和报错原文告诉用户；建议只读要用的数据、分批处理，不要并行跑重活 |
| `install.packages()` / `update.packages()` 报错（预装库只读、找不到 `gcc` / `gfortran` / `make` 这一类） | 这里装不了新版本的包：没有编译器 | 如实说明这个包在手机上装不了；看能不能用预装的 base 和 15 个推荐包做到同样的事，做不到就直说；**不要换路子**（不下源码、不找别的二进制） |
| `there is no package called 'ggplot2'` 这类 | 要的包不在预装名单里 | 同上一条：没带就是没带，用预装的包改写，或如实说做不到 |
| `system()` / `system2()` / `pipe()` 起的子进程读到了不该读的东西，或返回非 0 | 子进程只有整机护栏、没有这个工具的窄权限；或者那个外部命令本身不存在 | 改用 R 自己的读写函数；只调系统自带的那几个命令；绝不让子进程去碰下载文件夹、别的项目、App 凭据 |
| `x11()` 报 `unable to open connection to X11 display`；`tcltk` 报不可用 | 手机上没有显示服务器；Tk 没带 | 改用 `png()` / `svg()` / `cairo_pdf()` 存成文件，把路径写进回话 |
| 图里的中文显示成空白或方框，或 `pdf()` 报 `unknown encoding 'latin1'` | 用了 `pdf()` 设备（它不用系统字体，没有中文字形） | 换成 `cairo_pdf()`（或 png / svg）重出；换了还不行就换成英文 / 数字标注，并如实告诉用户 |
| stderr 里有一行 `rm: …/RtmpXXXXXX: No such file or directory` | R 退出时用系统的 `rm` 删自己的临时目录，那一步在手机上删不掉（系统的 rm 看不到工具自己的家） | 无害，不是出错，不用管；旧目录 R 下次启动时会自己清掉 |
| 工作区里多出一个 `Rplots.pdf` | 没开设备就直接画图，R 自己开了 pdf 设备 | 删掉它；按第三节先 `png()` / `pdf()` 再画、画完 `dev.off()` |
| 脚本取不到后面带的参数，stderr 里有 `ARGUMENT '…' __ignored__` | 脚本名后面的参数没交给脚本 | 脚本名和参数之间加 `--args`，脚本里用 `commandArgs(trailingOnly = TRUE)` 取 |
| 中文乱码 / 变问号 | 多半跑的不是本工具的入口（`LC_ALL=C.UTF-8` 是启动器按入口设的） | 确认用的是 `r` / `r-script`；还不好就把报错原文告诉用户 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目、工具的家或受保护目录） | 被外置工具的窄护栏拦下 | 绝不绕过；涉及下载文件夹的输入 / 产物按第七节先由你在工作区与下载文件夹之间搬运；涉及受保护目录或工具家目录照实告知不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 数据大、拟合模型耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行方式；把中间结果存成文件，分步做 |
