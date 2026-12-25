---
name: cli-octave
description: "在手机上使用外置 GNU Octave 6.2.0（「科学计算（外置）」；开源软件，不是 MATLAB，语法和 MATLAB 高度兼容）：入口 octave 的写法、只算不画（图交给 matplotlib）、能用的模块和用不了的函数、装不了 Octave 包、设死的环境变量、中文文件名、256 MB 内存预留与 1.5 GB 看门狗、窄权限边界、失败怎么回话。这份技能随外置 Octave 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「科学计算（外置）」，且任务涉及编写、运行或排查 MATLAB 风格的 .m 脚本，或者以矩阵运算、线性方程、FFT、拟合、数值积分这类数值计算为主时使用。"
---

# 科学计算（外置，GNU Octave 6.2.0）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「科学计算（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 GNU Octave 6.2.0（不升版，新能力另立新工具）。

- **装了什么**：GNU Octave 6.2.0，Debian 11 的官方包（Linux arm64，glibc 版）。它是**开源软件，不是 MATLAB**（用户点名要 MATLAB 时如实说明）；语法和 MATLAB 高度兼容，多数 `.m` 脚本不用改就能跑。下载约 **40 MB**、装好约 **112 MB**。
- **没带什么**：没有 Simulink、没有 MATLAB 的那些工具箱；装不了 Octave 的扩展包（`pkg install -forge` 用不了，**没带 Octave 开发包和编译器**：内置 GCC 是安卓版、和外置工具对不上，工具窄权限也读不到引擎工具链）；没有界面工具包和音频那几个模块；**不能画图**（见第三节）。
- **什么时候用**：用户手里有 MATLAB 风格的 `.m` 脚本、点名 MATLAB / Octave，或要做矩阵、线性方程、FFT、数值积分、常微分方程为主的数值计算。几百行以内数据和几十乘几十的小矩阵，内置 `python_run`（numpy / pandas）更快更省内存；用户点名要 R 的走 R工程（外置）（`cli-r`）。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。** 手机内置没有 Octave，所以它**只有开关、没有两档**。

---

## 一、入口：只有一个 `octave`

`octave` 就是命令行版的 `octave-cli`，没有图形界面：

```bash
octave --version
octave --eval "disp(1 + 1); A = [1 2; 3 4]; disp(inv(A))"
octave 分析.m
```

用 `cli_run` 调时**不给 `program`**（只有一个入口）：

```json
{ "name": "octave", "args": ["--eval", "disp(eig([4 7; 2 6]))"] }
{ "name": "octave", "args": ["分析.m"], "timeoutMs": 300000 }
```

**写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run octave --eval "disp(1 + 1)"
"$ZCODE_NATIVE_DIR/libzctool.so" run octave 分析.m
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 Octave 自己的退出码。

四条硬规矩：

1. **没有 `octave-cli`、`octave-gui` 这些别的入口**，子命令和参数都跟在 `octave` 后面。
2. **不要交互模式**：不带脚本也不带 `--eval` 时它在等人敲命令，`cli_run` 不接标准输入；跑一段代码用 `--eval "…"` 或写成 `.m` 文件。
3. **`zc_cli octave …` 等价于 `octave …`**。
4. **写进独立 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run octave …` 写法，别直接写 `octave`。

函数和参数以 **`octave --help`**、**`help 函数名`** 为准，不要凭记忆猜；**别用 `lookfor`**（每次重扫全部脚本，真机上要 40 秒以上）。`cli_run` 的 stdout、stderr 各截断 200 KB，看矩阵用 `size()`、`disp(x(1:5, :))`。**脚本别起和内建函数一样的名字**（`plot.m`、`help.m`、`pkg.m`、`data.m` 这类）：会警告「shadows a core library function」且盖掉内建函数，脚本名加个前缀。

---

## 二、能用的和用不了的

- **能用的**：Octave 6.2 自带的全部内建函数和脚本（矩阵、线性方程 `A \ b`、`eig` / `svd` / `qr` / `chol`、FFT、多项式与样条、插值、`ode45` / `ode15s` / `ode15i` 这类常微分方程求解、统计和排序、`csvread` / `csvwrite` / `dlmread` / `dlmwrite`、`fopen` / `fprintf`、结构体和 cell），加上这几个模块：`glpk`（线性规划、整数规划）、`convhull` / `convhulln` / `delaunay` / `delaunayn` / `voronoi` / `voronoin` / `griddata`、`fftw`。
- **用不了的**（没带就是没带，不要换路子去装）：
  - `linprog` 不存在——Octave 6.2 自己没有它（在 optim 扩展包里）；线性规划用 `glpk`，二次规划用 `qp`。
  - `audioread` / `audiowrite` / `audioinfo` / `audiodevinfo`（音频模块没带）；处理音频走内置媒体工具。
  - 所有扩展包（statistics、signal、optim、image 这些）：`pkg install` 用不了。要这些包里的功能，看内置 Python（`python_run` 里只有 numpy / pandas / matplotlib，**没有 scipy**）够不够；不够就如实说做不到。
- **版本以机器上报的为准**：`version()`、`pkg('list')`，**不要凭记忆报版本号**。
- **Excel 文件这里读不了**：先由你用内置 Python（`python_run` 的 pandas / openpyxl）转成 CSV，再用 `csvread` / `dlmread` 读；中间结果用 `save -v7 结果.mat x y` 或 `csvwrite` 存在当前工作区。

---

## 三、只算不画：图交给 matplotlib

- **Octave 在这台手机上不能画图**：`plot` / `figure` / `print` / `surf` 都不出图（它画图要自己起 gnuplot，那一步在手机上过不去）。调用了会报错，这是已知的、不是坏了，**不要反复试，也不要去装 gnuplot**。
- **要图就分两步**：Octave 算完把数据存到**当前工作区**，接着用内置 Python 的 matplotlib 画（`python_run`，先 `zc_dep_ensure py-data`），存成 PNG，用 `present_file` 交付最终图片：

  ```matlab
  % 第一步：Octave（科学计算（外置））——只存数据，不画图
  x = linspace(0, 2 * pi, 200);
  y = sin(x) + 0.1 * randn(size(x));
  csvwrite('wave.csv', [x(:), y(:)]);
  ```

  ```python
  # 第二步：Python（内置 python_run）——matplotlib 画图
  import numpy as np, matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt
  d = np.loadtxt("wave.csv", delimiter=",")
  plt.plot(d[:, 0], d[:, 1]); plt.savefig("wave.png", dpi=150)
  ```

- 用户手里现成的 MATLAB 画图脚本，把 `plot(...)` 那几行换成「存数据」。存 **PNG** 最稳：SVG 在「查看」面板和 `document_screenshot` 里不认。

---

## 四、外部命令、内置命令与转递

- **`system()` / `unix()` / `popen()` 能用**（2026-12-17 真机实测：`system('echo hi')` 返回 0、拿到输出，退出码和 stderr 照常透传；`unix('ls')` 正常；`popen('…', 'r')` 能读）。**但它们起的子进程只有整机护栏，不是这个工具的窄权限**——收窄的那一层只管工具自己的进程。读文件用 Octave 自己的函数（`fopen` / `fprintf` / `csvread` / `csvwrite` / `dlmread` / `dlmwrite` / `load` / `save`）；真要调外部命令，只调系统自带的那几个（`ls` / `wc` / `sort` 之类），**绝不让它去读下载文件夹、别的项目、App 配置与凭据**。
- **`system()` 里调外置工具走统一入口**：要调 Python / ffmpeg 这些，优先由你在 Octave 脚本外面分步做（Octave 存中间文件，你再用 `"$ZCODE_NATIVE_DIR/libzctool.so" run <工具> …` 调下一个）；必须在 Octave 内部调时写成 `system('"$ZCODE_NATIVE_DIR/libzctool.so" run python script.py')`（注意引号，命令里不要直接写工具名；工具进程 `PATH` 里有 `files/bin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，仍写完整入口）。
- **`system()` 里调内置命令要显式 `builtin`**：`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`，写成 `system('"$ZCODE_NATIVE_DIR/libzctool.so" builtin jq …')`；内置子进程跑整机护栏，白名单不是隔离。**其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的会失败（如 `pkg install` 编译扩展），如实说「改成模型分步做」。
- `popen2` 双向管道没细验过；要读写两头交互用 `system()` 或分步做。

---

## 五、环境变量、中文、时区、内存与权限

- **启动器按清单设死了** `OCTAVE_HOME`、`OCTAVE_EXEC_HOME`（都指工具自己的目录）、`LC_ALL=C.UTF-8`。**你改不了**（不在传给工具的环境变量白名单里），在命令前写 `OCTAVE_HOME=…` 也不会生效。
- **中文文件名、中文输出直接正常**：读 `数据.csv`、写 `结果.txt`、`disp('中文')` 都正常；乱码先确认用的是本工具的 `octave` 入口。
- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`now()`、`datestr()`、`ctime()` 是本地时间，时区数据库可用（已真机验证），不再需要按 UTC 处理。
- **内存**：启动前预留 **256 MB**，过 **45%** 后台内存预算（不够退出码 126）；经 `cli_run` 跑有 **1.5 GB** 运行期看门狗（退出码 **125**）；直跑没有看门狗。Octave 基线约 40 MB，内存全看矩阵多大（2000×2000 双精度矩阵 32 MB，解方程中间量好几份）；大矩阵分块、只读要用的行列。**一次只跑一个大活**（别和媒体、ffmpeg、大编译、Python / R 大计算同时跑）。`cli_run` 默认 120 秒、上限 600 秒，大计算调大 `timeoutMs`。
- **窄权限与临时文件**：只能读写当前工作区、工具自己的家（`files/cli-home/octave`，模型连读都不许）；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录；**没有专属依赖子目录**。即使开了「整个存储」仍走窄规则；**绝不让 Octave 直接读写 Download**；输入先拷进工作区，最终成品用 `present_file` 出卡，白名单外文件直接给路径。工具进程内部临时目录在工具家 `tmp/`；**不要用模型 shell 的 `$TMPDIR` 交接**（App 缓存、外置工具没权限），临时文件放当前工作区（建议 `.zcode/artifacts/`），用完删。通用规则见 `cli`。

---

## 六、`cc` 不能给 Octave 编 `.oct`，以及失败回话

- **`cc octave` 会直接拒绝（退出码 127）**：这个版本**没带 Octave 开发包**（没有 mkoctfile 和 octave 头），而且 **`.oct` 是 C++ ABI**、只支持 C 的 `cc` 编不了。`cc` 也不能当工具内部编译器（窄权限读不到工具链）；不要尝试装开发包，需要扩展就如实说做不到，改用内置 Python / 模型分步。
- **退出码**：0 正常；126 启动前被拒（预算 / 停用 / 工作区不合 / 环境变量没设上）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 报）；1 脚本出错停下；其它原样透传。通用证书、权限、预算回话见 `cli`。本工具专属：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「科学计算（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；说明建议 8 GB 及以上；等其他重任务结束再试 |
| `plot` / `figure` / `print` / `surf` 报错（gnuplot、toolkit） | 手机上的 Octave 不能画图（已知） | 按第三节把数据存 CSV，交给 `python_run` 的 matplotlib；不要装 gnuplot，不要反复试 |
| `undefined` 某个函数（`linprog`、`audioread`、`signal` / `statistics` 包里的函数） | 该函数或扩展包没带 | 看第二节：`linprog` 用 `glpk` / `qp`；别的看内置 Python（没有 scipy）够不够，做不到如实说；**不要换路子**装包 |
| `pkg install` 报错 | 这里装不了 Octave 扩展包 | 同上 |
| 用户点名 MATLAB | 这里是 GNU Octave（开源，不是 MATLAB），语法高度兼容 | 如实说明；多数脚本能直接跑，Simulink 和工具箱没有 |
| 中文乱码 / 问号 | 多半跑的不是本工具入口（`LC_ALL=C.UTF-8` 由入口设） | 确认用的是 `octave`；还不好就把原文告诉用户 |
| `system()` / `unix()` 起的子进程读到了不该读的东西或返回非 0 | 子进程只有整机护栏、没有本工具窄权限；或命令不存在 | 改用 Octave 自己读写；只调系统自带命令；绝不让子进程碰下载文件夹、别的项目、App 凭据 |
| `shadows a core library function` 或 `invalid call to script` | 脚本名和内建函数重名（`plot.m`、`help.m` 等） | 给脚本改名（加前缀），删掉重名的那个文件 |
| `Permission denied`（碰了 Download、别的项目、工具家、受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 大矩阵、大计算耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run`；中间结果存文件分步做 |
