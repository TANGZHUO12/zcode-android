---
name: cli-r
description: "在手机上使用 R工程（外置）R 4.5.1（CRAN 的 Debian 11 包）：入口 r 与 r-script、png / svg / pdf 出图（中文直接能显示）、没有编译器（需要编译的包装不了，纯 R 包安装未真机验证）、system() 子进程只有整机护栏、中文文件名、512 MB/1.5 GB 内存、窄权限边界与失败回话。随外置 R 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 R，且任务涉及编写、运行或排查 R 脚本，用 R 做统计计算、数据处理、建模或者出图时使用。"
---

# R工程（外置）4.5.1（CRAN 的 Debian 11 包）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「R工程（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 R 4.5.1（不升版，新能力另立新工具）。

- **装了什么**：R 4.5.1，CRAN 给 Debian 11 编的官方包（Linux arm64，glibc 版）。带 R 本体、base 包和 15 个推荐包（名单在第二节）；下载约 **86 MB**、装好约 **146 MB**。
- **没带什么**：**没有编译器**（没有面向 R 的编译器工具链：内置 GCC 是安卓版、和外置工具对不上，工具窄权限也读不到引擎里的编译器；`R CMD SHLIB` / `R CMD INSTALL` 用不了，**需要编译的包仍装不了**；纯 R 包的在线安装也没有在真机上验证过，不要向用户承诺能装）；没有 Tk，也没有显示服务器（开不了窗口）；没有 tidyverse、`data.table`、`ggplot2` 这些第三方包。
- **什么时候用**：用户点名要 R、手头是 R 脚本或 `.rds` / `.RData` 数据、要用只在 R 里才有的模型时。普通算数、画图、整理表格，内置 `python_run`（pandas / matplotlib）更快也更省内存。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。** 手机内置没有 R，所以它**只有开关、没有两档**。

---

## 一、入口：`r` 和 `r-script`

跑的是同一个程序（真正的 R 二进制是包里的 `usr/lib/R/bin/exec/R`），区别只在前面的参数：

| 入口 | 就是 | 例子 |
|---|---|---|
| `r` | R 本体，后面跟的全是 R 自己的参数 | `r --version`；`r --slave -e 'mean(1:10)'`；`r -f 分析.R` |
| `r-script` | `R --slave --no-echo -f`（和 `Rscript` 一个意思） | `r-script 分析.R`；`r-script 分析.R --args 数据.csv 图.png` |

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

**写进 `.sh` 脚本或构建系统时**（函数不在，统一走 `zc-tool run`；工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本 / 构建系统仍写完整路径）：`--program` 填相对工具目录的程序路径，`r-script` 的前置参数第一期要自己写全：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run --program usr/lib/R/bin/exec/R r --slave -e 'mean(1:10)'
"$ZCODE_NATIVE_DIR/libzctool.so" run --program usr/lib/R/bin/exec/R r --slave --no-echo -f 分析.R
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 R 自己的退出码。

五条硬规矩：

1. **`r` 后面没有子命令**，全是 R 自己的参数（`--version`、`--slave`、`-e 表达式`、`-f 文件`）。直接用 `r` 时带上 `--slave`；不给 `-e` / `-f` 会去读标准输入，`cli_run` 不接标准输入，会什么也不做地退出。
2. **`r-script 脚本.R` 就是 `R --slave --no-echo -f 脚本.R`**。它不像 `Rscript` 那样自动把后面的参数交给脚本：要带参数在脚本名后面写 `--args`，脚本里用 `commandArgs(trailingOnly = TRUE)` 取。
3. **`cli_run` 用 `program` 选 `r-script`**，名字只有这一个写法（没有 `rscript`，写错是 127）。`zc_cli r …` 等价于 `r …`；`zc_cli` 没有 `program` 参数，`r-script` 用它自己的函数。
4. **写进独立 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run --program usr/lib/R/bin/exec/R r …` 完整写法，不能直接写 `r` / `r-script`。
5. **不要把整张表打印出来**：`cli_run` 的 stdout、stderr 各截断 200 KB，看数据用 `head()`、`summary()`、`str()`。

R 的参数和函数以 **`r --help`**、`?函数名` 为准，不要凭记忆猜。

---

## 二、能用的包：只有 base 和 15 个推荐包

- **预装的就这些**：R 自带的 base 包（`stats`、`graphics`、`grDevices`、`utils`、`datasets`、`methods`、`grid` 这些）和 15 个推荐包——`boot`、`class`、`cluster`、`codetools`、`foreign`、`KernSmooth`、`lattice`、`MASS`、`Matrix`、`mgcv`、`nlme`、`nnet`、`rpart`、`spatial`、`survival`。
- **没有编译器，装不了需要编译的包**：`install.packages()` / `update.packages()` 里需要编译的包装不了（没有面向 R 的编译器，`R CMD INSTALL` 调不到编译器；预装库也是只读的）；纯 R 包的在线安装未在真机上验证，**不要向用户承诺能装包**。要别的功能，看能不能用预装 base 和 15 个推荐包做到；做不到就如实告诉用户。**不要换路子**：不去下载源码或别的二进制来装，也不让用户去别处找。
- **数据整理和画图用 base R 和 `lattice`**；Excel 先由你用内置 Python（`python_run` 的 pandas / openpyxl）转成 CSV 再交给 R；中间结果用 `saveRDS()` / `readRDS()` 存在当前工作区。
- **版本以机器上报的为准**：包版本查 `packageVersion("MASS")`，装了哪些查 `rownames(installed.packages())`，R 版本查 `R.version.string`——**不要凭记忆报版本号**。**不要动预装的包**（`remove.packages()`、`update.packages()` 都不调）。

---

## 三、出图：存成文件，不开窗口

- **开不了窗口**：没有显示服务器，`x11()` 报 `unable to open connection to X11 display`；Tk 没带，`tcltk` 用不了。出图一律存文件。
- **走 cairo 的图形设备都能用**：`png()` / `jpeg()` / `tiff()` / `bmp()` / `svg()` / `cairo_pdf()`，再加上 `pdf()`（它自带字体、不用系统的，**图里不能有中文**）。图存到**当前工作区**，PNG/JPEG/SVG/PDF 成品画完用 `present_file` 出卡；TIFF/BMP 不在白名单，直接给路径：

  ```r
  png("拟合图.png", width = 1200, height = 800, res = 150)
  plot(mtcars$wt, mtcars$mpg); abline(lm(mpg ~ wt, data = mtcars))
  dev.off()

  cairo_pdf("报告图.pdf", width = 8, height = 5)   # 矢量图、要中文就用它
  plot(1:10, main = "十个点")
  dev.off()
  ```

- **先开设备再画、画完 `dev.off()`**：不开设备直接 `plot()`，R 会自己开 `pdf()` 设备、把图写进 `Rplots.pdf`。**图里的中文直接能显示**（2026-12-17 真机实测：png / jpeg / tiff / bmp / svg / `cairo_pdf()` 都正常，默认字体和指定黑体 / 文泉驿微米黑都行）：拉丁字母用 **DejaVu**，中文用随 R 装的文泉驿字体，字体配置由启动器设好。例外是 `pdf()`：一有中文就报 `unknown encoding 'latin1' in 'mbcsToSbcs'`，要矢量图又有中文用 `cairo_pdf()`。
- `capabilities()` 里 X11 是 TRUE（模块能加载），但这台手机没有显示服务器，`x11()` 开不了窗口。

---

## 四、外部命令只调系统自带的，PSOCK 集群用不了

- **`system()` / `system2()` / `pipe()` 能用，但子进程只有整机护栏**：安卓有 `/bin/sh`（`Sys.which("sh")` 给 `/system/bin/sh`），2026-12-17 真机实测 `system("ls")`、`system2("ls")`、`pipe("ls")` 都正常。**但它们起的子进程拿的是整机护栏规则，不是这个工具的窄权限**——收窄的那一层只管工具自己的进程。所以：读文件用 R 自己的 `read.csv()` / `readLines()` / `readRDS()`，写用 `write.csv()` / `saveRDS()` / `sink()`；真要调外部命令，只调系统自带的那几个（`ls` / `wc` / `sort` 之类），**绝不让它去读下载文件夹、别的项目、App 配置与凭据**。
- **`system()` 里调外置工具走统一入口**：要调 Python / ffmpeg 这些，优先由你在 R 脚本外面分步做（R 存中间文件，你再用 `"$ZCODE_NATIVE_DIR/libzctool.so" run <工具> …` 调下一个）；必须在 R 内部调时，写成 `system('"$ZCODE_NATIVE_DIR/libzctool.so" run python script.py')`（注意引号，命令里不要直接写 `python` / `ffmpeg` 名字；工具进程 `PATH` 里有 `files/bin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，仍写完整入口）。
- **`system()` 里调内置命令要显式 `builtin`**：`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`，写成 `system('"$ZCODE_NATIVE_DIR/libzctool.so" builtin jq …')`；跑的是整机护栏，白名单不是隔离。**其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的会失败（如 `install.packages()` 调编译器），如实说「改成模型分步做」。
- **`parallel::mclapply`（fork）可用**，`makeCluster()` 建 PSOCK 集群会挂住（2026-12-17 真机实测：4 分钟没返回、被超时杀掉），不要用。fork 出来的子进程算在同一个进程组里，一起受 `cli_run` 的 1.5 GB 看门狗管，`mc.cores` 不要开大。

---

## 五、用 `cc r` 编 C 库给 R（`dyn.load`）

外置 R **调不了工具内部编译器**，但可以用统一入口 `cc` 编一个纯 C 共享库再交给 R 的 `dyn.load`（产物零依赖、无解释器）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" cc r add.c -o lib/add.so
```

```r
dyn.load("lib/add.so")                       # 工作区里的相对/绝对路径
.C("add", as.integer(2), as.integer(3), out = integer(1))   # .C 接口
.Call("add", 2L, 3L)                                        # .Call 接口（函数用 SEXP，需包含 R 头）
```

- `cc r` 自动带上 R 的头目录（`engine/cli/r-include`）和 glibc 头；只收 `.c` / `.i` / `.o` / `.a`，拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared`；`-o` 必须是工作区里的相对 `.so`。
- **`cc` 不能当工具内部的编译器**：`install.packages()` 里需要编译的包、`R CMD SHLIB` 都不行（窄权限读不到工具链），只能手工用 `cc r` 编好再 `dyn.load`，或改用预装包 / 内置 Python。

---

## 六、环境变量、中文、时区与临时文件

- **启动器按清单设死了** `R_HOME`、`R_SHARE_DIR`、`R_LIBS_SITE`、`FONTCONFIG_PATH`、`LC_ALL=C.UTF-8`，**你改不了**（不在传给工具的环境变量白名单里），在命令前写 `R_HOME=…` 也不会生效。
- **R 库目录按项目隔离**：`R_LIBS_USER` 由启动器的 `depsEnv` 固定指向 `~/.zcode/projects/<哈希>/r-lib`（本项目依赖目录，不是工具家），在「设置 → 项目管理 → 项目依赖」里按项目清理。预装库仍是只读；没有编译器，需要编译的包装不了，纯 R 包安装未真机验证，不要承诺。
- **中文文件名、中文输出直接正常**（`LC_ALL=C.UTF-8` 已设）：读 `数据.csv`、写 `结果.csv`、打印中文都正常。遇到乱码先确认跑的是本工具的 `r` / `r-script` 入口。
- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`Sys.timezone()` 是 `Asia/Shanghai`，`OlsonNames()` 有 599 个时区，`as.POSIXct(..., tz="Asia/Shanghai")` 正确（已真机验证），不再需要按 UTC 处理。
- **临时文件**：R 自己的 `tempdir()` 落在工具家目录下的 `tmp/`；模型与工具之间不要用模型 shell 的 `$TMPDIR` 交接（那是 App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完立刻删。

---

## 七、内存、权限与失败回话

- **内存**：启动前预留 **512 MB**，过 45% 后台内存预算（不够退出码 126）；经 `cli_run` 跑有 **1.5 GB** 运行期看门狗（退出码 **125**）；直跑没有运行期看门狗。R 把数据读进内存，大文件只读要用的列和行（`read.csv(..., colClasses = ..., nrows = ...)`）、分批处理、用完 `rm()` 再 `gc()`。**一次只跑一个大活**（别和媒体、ffmpeg、大编译、Python / Octave 大计算同时跑）。`cli_run` 默认 120 秒、最多 600 秒，拟合模型记得调大 `timeoutMs`。
- **窄权限**：R 只能读写当前工作区、工具自己的家（`files/cli-home/r`，模型连读都不许）和本项目的 `r-lib`；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录。即使开了「整个存储」，外置工具仍走窄规则。**绝不让 R 直接读写下载文件夹（`Download`）**；输入先拷进工作区，白名单内最终成品用 `present_file` 出卡，其它文件直接给路径；用户明确要求时再单独搬运。通用规则见 `cli`。
- **退出码**：0 正常；126 被拒（预算 / 停用 / 环境变量没设上）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 会报）；其余是 R 自己的退出码（脚本出错退出码 1）。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「R工程」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 告诉用户把报错原文并说明建议 8 GB 内存及以上；等其他重任务结束再试 |
| `install.packages()` / `update.packages()` 里需要编译的包报错（找不到 `gcc` / `gfortran` / `make`） | 这里没有面向 R 的编译器，需要编译的包装不了；纯 R 包安装也未真机验证 | 如实说明；看能否用预装 base 和 15 个推荐包做到，做不到就直说，不要承诺能装包；**不要换路子** |
| `there is no package called 'ggplot2'` 等 | 要的包不在预装名单里 | 同上：没带就是没带，用预装包改写或如实说做不到 |
| `system()` / `system2()` / `pipe()` 起的子进程读到了不该读的东西 | 子进程只有整机护栏、没有本工具的窄权限 | 改用 R 自己的读写函数；只调系统自带命令；绝不让子进程碰下载文件夹、别的项目、App 凭据 |
| `x11()` 报 `unable to open connection to X11 display`；`tcltk` 不可用 | 没有显示服务器；Tk 没带 | 改用 `png()` / `svg()` / `cairo_pdf()` 存文件，白名单内成品用 `present_file` 交付 |
| 图里中文空白或方框，或 `pdf()` 报 `unknown encoding 'latin1'` | 用了 `pdf()` 设备（不用系统字体、没中文字形） | 换 `cairo_pdf()`（或 png / svg）重出；仍不行改英文 / 数字标注并如实告诉用户 |
| stderr 有一行 `rm: …/RtmpXXXXXX: No such file or directory` | R 退出时用系统 `rm` 删自己的临时目录，在手机上删不掉 | 无害，不用管；旧目录 R 下次启动会自己清 |
| 工作区多出 `Rplots.pdf` | 没开设备就直接画图，R 自己开了 pdf 设备 | 删掉它；先 `png()` / `pdf()` 再画、画完 `dev.off()` |
| 脚本取不到后面的参数，有 `ARGUMENT '…' __ignored__` | 脚本名后的参数没交给脚本 | 脚本名和参数之间加 `--args`，脚本里用 `commandArgs(trailingOnly = TRUE)` 取 |
| 中文乱码 / 变问号 | 多半跑的不是本工具入口（`LC_ALL=C.UTF-8` 由启动器设） | 确认用的是 `r` / `r-script`；还不好就把报错原文告诉用户 |
| `Permission denied`（碰了 `Download`、别的项目、工具的家或受保护目录） | 被外置工具窄护栏拦下 | 绝不绕过；下载文件夹输入 / 产物由你在工作区和下载文件夹之间搬运；受保护目录照实说不允许访问 |
