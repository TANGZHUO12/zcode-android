# 外置 Python 常见包兼容性与排障参考

> 本参考文件配合 `SKILL.md` 使用，记录真机实测结果与常见包兼容性边界。

## 一、真机已验证可用的包与内存基线

以下均在真机（Android 16，glibc 2.31 + 20 个宿主库）经 `pip` 实测安装并运行通过：

| 包 | 实测版本 | 轮子形态 | 实测常驻内存（`VmRSS`） | 备注 |
|---|---|---|---|---|
| 空载解释器 | CPython 3.13.18 | 官方 `python-build-standalone` | **12.5 MB**（12,816 kB） | 启动即用，已自动设 `PYTHONDONTWRITEBYTECODE=1` |
| `six` | 1.17.0 | 纯 Python (`py2.py3-none-any`) | — | 典型纯 Python 包 |
| `numpy` | 2.5.5 | `manylinux_2_28_aarch64` | **30.6 MB**（31,352 kB） | 原生扩展运行正常 |
| `pandas` | 3.1.2 | `manylinux_2_28_aarch64` | **69.6 MB**（71,284 kB） | 依赖 `python-dateutil`、`tzdata` |
| `matplotlib` + `Pillow` | 3.11.2 / 13.0.0 | `manylinux_2_28_aarch64` | **70.2 MB**（71,892 kB） | `Agg` 后端画 PNG 正常；需显式加载 `/system/fonts/` 中文字体 |
| `scipy` | 1.18.1 | `manylinux_2_28_aarch64` | **92.1 MB**（94,292 kB） | `linalg` / `fft` / `stats` 计算正常 |

宿主库已覆盖 `manylinux_2_28` 非桌面核心库（共 20 个 `.so`，含 `libz.so.1`、`libexpat.so.1`、`libatomic.so.1`、`libanl.so.1`、`libnsl.so.1`、`libzstd.so.1`、`liblzma.so.5`、`libbz2.so.1.0`）。

## 二、常见报错速查

1. **安装时提示 `Cannot read termcap database; using dumb terminal settings.`**
   - 无害的终端提示（stderr），只要退出码为 0 就表示成功，不必当成故障。
2. **用 `pip` 命令报 `No such file or directory` 或无法执行**
   - 原因是直接调用了 `bin/pip` / `bin/pip3`（包装脚本不经统一入口、解释器路径和环境对不上；安卓本身有 `/bin/sh`，不是缺 shell）。一律改写为 `python -m pip …`。
3. **画图出中文方块字**
   - 与内置 `python_run` 相同，默认字体不含汉字。从 `/system/fonts/` 读取 `NotoSansCJK-Regular.ttc`（或 `NotoSerifCJK*` / `DroidSansFallback*`）注册到 `matplotlib.font_manager`，并设 `axes.unicode_minus = False`。存 PDF 时若 `.ttc` 子集化失败，先用 `fontTools.ttLib.TTFont` 拆出 `.ttf` 到当前工作区（如 `.zcode/artifacts/`）再注册。
4. **装包后 `import` 报 `ModuleNotFoundError`**
   - shell 函数、`cli_run` 和 `zc-tool run` 已把 `PYTHONUSERBASE` 指到当前项目的 `~/.zcode/projects/<哈希>/py-ext`（`$(zc_project_cache)/py-ext`），用 `python -m pip install --user --only-binary=:all: <包名>` 装完直接 `import`，不需要自己设 `PYTHONPATH`。
   - 若仍报缺包，先确认：① 装包时是在**同一个项目工作区**里且带了 `--user`（换了工作区会落到另一个项目的 `py-ext`）；② 没有误在内置 `python_run` 里导入装在外置项目目录里的包（两套环境完全隔离）。
5. **查看项目依赖占用与清理**
   - 项目级外置依赖落在 `~/.zcode/projects/<哈希>/py-ext`（`$(zc_project_cache)/py-ext`），且默认 `PIP_NO_CACHE_DIR=1` 不留下载缓存。用户可在「设置 → 项目管理 → 项目依赖」里看到该项目总占用并一键清理；删除会话或卸载外置 Python 不会自动扫删各项目已装的包。
6. **切忌把 `files/cli-home/python` 当工作区**
   - 该目录仅用于工具自身运行态与专属临时目录（工具进程里的 `TMPDIR` 指向这里），不放用户产物、不放项目源码，也不要往里塞项目依赖。跨模型与工具的交接一律用当前工作区，不要用模型 shell 的 `$TMPDIR`（那是 App 缓存、外置工具没权限）。
