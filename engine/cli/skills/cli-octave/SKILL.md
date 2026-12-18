---
name: cli-octave
description: "在手机上使用外置 GNU Octave 6.2.0（「科学计算」；开源软件，不是 MATLAB，语法和 MATLAB 高度兼容）：入口 octave 的写法、只算不画（图交给 matplotlib）、能用的模块和用不了的函数、装不了 Octave 包、设死的环境变量、中文文件名、256 MB 内存预留与 1.5 GB 看门狗、窄权限边界、失败怎么回话。这份技能随外置 Octave 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「科学计算」，且任务涉及编写、运行或排查 MATLAB 风格的 .m 脚本，或者以矩阵运算、线性方程、FFT、拟合、数值积分这类数值计算为主时使用。"
---

# 科学计算（外置 GNU Octave 6.2.0）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「科学计算」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：GNU Octave 6.2.0，Debian 11 的官方包（Linux arm64，glibc 版）。它是**开源软件，不是 MATLAB**（用户点名要 MATLAB 时如实说明这一点）；语法和 MATLAB 高度兼容，多数 `.m` 脚本不用改就能跑。下载约 **40 MB**、装好约 **112 MB**。
- **没带什么**：没有 Simulink、没有 MATLAB 的那些工具箱；装不了 Octave 的扩展包（`pkg install -forge` 用不了）；没有界面工具包和音频那几个模块（见第二节）；**不能画图**（见第三节）。
- **什么时候用**：用户手里有 MATLAB 风格的 `.m` 脚本、点名 MATLAB / Octave，或者要做以矩阵、线性方程、FFT、数值积分、常微分方程为主的数值计算。几百行以内的数据和几十乘几十的小矩阵，内置的 `python_run`（numpy / pandas）更快也更省内存，不必绕到这里来；用户点名要 R 的走 R工程（`cli-r`）。
- **控制权**：安装、卸载和开关**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。手机内置没有 Octave，所以它**只有开关、没有两档**。开关关掉以后，模型和用户终端都不能用它，这份技能也会同步消失。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。**

---

## 一、入口：只有一个 `octave`

`octave` 就是命令行版的 `octave-cli`，没有图形界面。常用的写法：

```bash
octave --version
octave --eval "disp(1 + 1); A = [1 2; 3 4]; disp(inv(A))"
octave 分析.m
```

用 `cli_run` 调时**不给 `program`**（这个工具只有一个入口）：

```json
{ "name": "octave", "args": ["--eval", "disp(eig([4 7; 2 6]))"] }
{ "name": "octave", "args": ["分析.m"], "timeoutMs": 300000 }
```

四条硬规矩：

1. **没有 `octave-cli`、`octave-gui` 这些别的入口**，子命令和参数都跟在 `octave` 后面。
2. **不要交互模式**：不带脚本也不带 `--eval` 时它在等人敲命令，`cli_run` 不接标准输入，读到末尾就什么也不做地退出了。跑一段代码用 `--eval "…"` 或写成 `.m` 文件。
3. **`zc_cli octave …` 等价于 `octave …`**。
4. **写进独立 `.sh` 脚本文件时函数就不在了**（`octave` 是交互 shell 里的函数）：改用 `cli_run`；一定要写进脚本时，照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器调 `files/cli/octave/bin/octave-cli`。

函数和参数以 **`octave --help`**、**`help 函数名`** 为准，不要凭记忆猜；**别用 `lookfor`**（它每次要重新扫一遍全部脚本，真机上要 40 秒以上）。`cli_run` 的 stdout、stderr 各截断 200 KB，看矩阵用 `size()`、`disp(x(1:5, :))`，不要把整张表打印出来。

5. **脚本别起和内建函数一样的名字**（`plot.m`、`help.m`、`pkg.m`、`data.m` 这类）：Octave 会警告「shadows a core library function」，而且你的脚本会把那个函数盖掉，之后 `help`、`plot` 这些全都出错。脚本名前面加个前缀（`分析_第一步.m`、`o_plot.m`）。

---

## 二、能用的和用不了的

- **能用的**：Octave 6.2 自带的全部内建函数和脚本（矩阵、线性方程 `A \ b`、`eig` / `svd` / `qr` / `chol`、FFT、多项式与样条、插值、`ode45` / `ode15s` / `ode15i` 这类常微分方程求解、统计和排序、`csvread` / `csvwrite` / `dlmread` / `dlmwrite`、`fopen` / `fprintf` 这些文件操作、结构体和 cell），加上这几个模块：`glpk`（线性规划、整数规划）、`convhull` / `convhulln` / `delaunay` / `delaunayn` / `voronoi` / `voronoin` / `griddata`（凸包、三角化、网格插值）、`fftw`（FFT 的调优接口）。
- **用不了的**（没带就是没带，不要换路子去装）：
  - `linprog` 不存在——Octave 6.2 自己没有它（它在 optim 扩展包里）；线性规划用 `glpk`，二次规划用 `qp`。
  - `audioread` / `audiowrite` / `audioinfo` / `audiodevinfo`（音频那几个模块没带）；处理音频走内置媒体工具。
  - 所有扩展包（statistics、signal、optim、image 这些）：`pkg install` 用不了。要这些包里的功能，看内置 Python（`python_run` 里的 numpy / pandas / scipy 这一路，见 `python-run` 技能）够不够。
- **版本以机器上报的为准**：`version()`、`pkg('list')`，**不要凭记忆报版本号**。
- **Excel 文件这里读不了**：先由你用内置 Python（`python_run` 里的 pandas / openpyxl）转成 CSV，再用 `csvread` / `dlmread` 读进来；中间结果用 `save -v7 结果.mat x y` 或 `csvwrite` 存在当前工作区里。

---

## 三、只算不画：图交给 matplotlib

- **Octave 在这台手机上不能画图**：`plot` / `figure` / `print` / `surf` 这些都不出图（它画图要自己起 gnuplot，那一步在手机上过不去）。调用了会报错，这是已知的、不是坏了，**不要反复试，也不要去装 gnuplot**。
- **要图就分两步**：Octave 算完把数据存到**当前工作区**，接着用内置 Python 的 matplotlib 画（`python_run`，先 `zc_dep_ensure py-data`），存成 PNG，把路径写进回话，用户点开就能预览：

  ```matlab
  % 第一步：Octave（科学计算）
  x = linspace(0, 2 * pi, 200);
  y = sin(x) + 0.1 * randn(size(x));
  csvwrite('wave.csv', [x(:), y(:)]);
  ```

  ```python
  # 第二步：Python（内置 python_run）
  import numpy as np, matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt
  d = np.loadtxt("wave.csv", delimiter=",")
  plt.plot(d[:, 0], d[:, 1]); plt.savefig("wave.png", dpi=150)
  ```

- 用户手里现成的 MATLAB 画图脚本，把 `plot(...)` 那几行换成「存数据」，画图交给第二步。
- 存 **PNG** 最稳：SVG 在「查看」面板和 `document_screenshot` 里不认。

---

## 四、外部命令：只调系统自带的，子进程只有整机护栏

- **`system()` / `unix()` / `popen()` 能用**（2026-12-17 真机实测：`system('echo hi')` 返回 0、拿到输出，退出码和 stderr 照常透传；`unix('ls')` 正常；`popen('…', 'r')` 能读）。**但它们起的子进程拿的是整机护栏规则，不是这个工具的窄权限**——收窄的那一层只管工具自己的进程。所以：读文件用 Octave 自己的函数（`fopen` / `fprintf` / `csvread` / `csvwrite` / `dlmread` / `dlmwrite` / `load` / `save`）；真要调外部命令，只调系统自带的那几个（`ls` / `wc` / `sort` 之类），**绝不让它去读下载文件夹、别的项目、App 配置与凭据**。
- **要调别的工具（Python、ffmpeg 这些）由你在 Octave 脚本外面分步做**：Octave 存出中间文件，你接着调下一个。
- `popen2` 做双向管道怎么读没细验过，要读写两头交互的话用 `system()` 或分步做。

## 五、环境变量与中文

- **该设的启动器都按清单设死了**：`OCTAVE_HOME`、`OCTAVE_EXEC_HOME`（都指工具自己的目录——Octave 编在二进制里的脚本目录和模块目录都从它们拼）、`LC_ALL=C.UTF-8`。**你改不了**——它们不在传给工具的环境变量白名单里，你在命令前面写 `OCTAVE_HOME=… octave …` 也不会生效，不要试着换，也不要让用户去改。
- **中文文件名、中文输出直接就是正常的，不用加任何参数**：读 `数据.csv`、写 `结果.txt`、`disp('中文')` 都正常。真遇到乱码或问号，先确认跑的是本工具的 `octave` 入口，再把报错原文告诉用户。
- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`now()`、`datestr()`、`ctime()` 是本地时间，时区数据库可用（已真机验证）。不再需要按 UTC 处理。

---

## 六、内存与耗时

- **启动前预留 256 MB**：过 45% 后台内存预算，不够直接拒（退出码 126，stderr 里有「内存不够，不启动」的人话提示）。
- **经 `cli_run` 跑有 1.5 GB 的运行期看门狗**：进程组内存超过 1.5 GB 就整组停掉，退出码 **125**。Octave 自己的基线只有 40 MB 左右，内存全看矩阵多大——一个 2000×2000 的双精度矩阵 32 MB，解方程时中间量要好几份。大矩阵分块、只读要用的行列。这是有意的闸，不要想法子绕。命令行直跑没有这个看门狗，内存吃爆可能被安卓系统直接杀掉。
- **算得快不快**：几千行数据、几十到几百阶的矩阵、统计、拟合、FFT 都是秒出；几千阶的大矩阵要等十几秒（笔记本上的 3–5 倍）。**记得调大 `timeoutMs`**（默认 120 秒、最多 600 秒），跑不完的分步、把中间结果存成文件。
- **一次只跑一个大活**：Octave 的大矩阵运算，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。

---

## 七、窄权限与下载文件夹

- 外置 Octave 自己只能读写：**当前工作区**、**工具自己的家（`files/cli-home/octave`，模型连读都不许）**；只能只读：自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。它**没有项目依赖目录**。即使「文件访问范围」开了「整个存储」，外置工具依然走窄规则。
- **绝不让 Octave 直接读写下载文件夹（`Download`）**，它也看不到其他项目、App 配置与凭据、引擎、日志和其他工具的家。
- **需要用下载文件夹里的数据，或交付产物时**：读输入先由你用正常文件操作拷进当前工作区；交付时把产物留在当前工作区，把路径写进回话出产物卡片（用户可点「存到下载文件夹」）；只有用户明确要求存进下载文件夹时，再由你单独搬运。
- **临时文件**：工具自身临时目录由启动器指到工具家目录下的 `tmp/`，不占用 App 公共缓存；工作区里的临时测试文件用完立刻删。

---

## 八、退出码

| 码 | 含义 |
|---|---|
| 0 | 正常 |
| 126 | 启动前被拒：内存预算不够 / 工具被停用 / 工作区不合法 / 清单钉死的环境变量没设上 |
| 127 | 没装或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 1 | 脚本里出错停下（Octave 在脚本模式下遇到错就停，退出码 1；错误原文在 stderr 里） |
| 其它 | 程序自己的退出码，原样透传 |

## 九、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；说明建议 8 GB 内存及以上的手机使用；等其他重任务结束再试 |
| 退出码 126（提示已停用） | 用户把「科学计算」的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「环境变量 … 设不上」 | 启动器按清单设 `OCTAVE_HOME` 这些变量时没设上（正常不该出现） | 把报错原文如实告诉用户，请用户到「设置 → CLI」里删掉重装；不要自己去设这些变量绕 |
| 退出码 127 | 没装或程序文件不在 | 没装就告知去「设置 → CLI」安装（下载约 40 MB、装好约 112 MB，建议 8 GB 内存及以上）；程序文件不在就请用户到那里删掉重装；你没有安装工具 |
| 退出码 125（`cli_run`），返回里带「内存超过上限」 | 进程组内存超过 1.5 GB 看门狗上限 | 如实把退出码和报错原文告诉用户；建议把矩阵分块、只读要用的数据，不要并行跑重活 |
| `plot` / `figure` / `print` / `surf` 报错（gnuplot、toolkit 这一类） | 手机上的 Octave 不能画图（已知的） | 按第三节把数据存成 CSV，交给 `python_run` 的 matplotlib 画；不要去装 gnuplot，也不要反复试 |
| `undefined` 某个函数（`linprog`、`audioread`、`signal` / `statistics` 包里的函数这一类） | 这个函数或扩展包没带 | 看第二节：`linprog` 用 `glpk` / `qp`；别的看内置 Python 够不够，做不到就如实说；**不要换路子**去装包 |
| `pkg install` 报错 | 这里装不了 Octave 的扩展包 | 同上一条 |
| 用户点名 MATLAB | 这里是 GNU Octave（开源软件，不是 MATLAB），语法高度兼容 | 如实说明；脚本多数能直接跑，Simulink 和工具箱没有 |
| 中文乱码 / 变问号 | 多半跑的不是本工具的入口（`LC_ALL=C.UTF-8` 是启动器按入口设的） | 确认用的是 `octave`；还不好就把报错原文告诉用户 |
| `system()` / `unix()` 起的子进程读到了不该读的东西，或返回非 0 | 子进程只有整机护栏、没有这个工具的窄权限；或者那个外部命令本身不存在 | 改用 Octave 自己的读写函数；只调系统自带的那几个命令；绝不让子进程去碰下载文件夹、别的项目、App 凭据 |
| `shadows a core library function`，或者 `help` / `plot` 报 `invalid call to script` | 脚本名和内建函数重名（`plot.m`、`help.m` 这类），把函数盖掉了 | 给脚本改名（加个前缀），删掉工作区里重名的那个文件 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目、工具的家或受保护目录） | 被外置工具的窄护栏拦下 | 绝不绕过；涉及下载文件夹的输入 / 产物按第七节先由你在工作区与下载文件夹之间搬运；涉及受保护目录或工具家目录照实告知不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 大矩阵、大计算耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行方式；把中间结果存成文件，分步做 |
