#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 Octave 6.2.0（科学计算模块）的包清单生成器（1.7.0）：算出真正要下的 .deb 和每个包只取哪些文件，
# 生成 engine/cli/octave-packages.mjs（外层清单 engine/cli/state.mjs 的 octave 条目从它拿 OCTAVE_PACKAGES）。
#
#   python3 -I tools/build-octave-packages.py                      生成（默认：参考 BLAS，带数值计算常用的三条模块闭包）
#   python3 -I tools/build-octave-packages.py --check              只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新算的一字不差
#   python3 -I tools/build-octave-packages.py --blas openblas      换 OpenBLAS（见下面「BLAS / LAPACK」）；默认 reference
#   python3 -I tools/build-octave-packages.py --without-extra      不带三条模块闭包（glpk / qhull / sundials，见下面「.oct 模块」）
#   python3 -I tools/build-octave-packages.py --with-gm-config     带上 GraphicsMagick 的配置文件（默认不带，见下面「.mgk」）
#   python3 -I tools/build-octave-packages.py --out PATH           清单写到别处（--check 核对这个文件；附件目录照常写 / 核）
#
# 产物（进仓库）有两样：
#   engine/cli/octave-packages.mjs   包清单（外层清单 engine/cli/state.mjs 的 octave 条目从它拿 OCTAVE_PACKAGES）。装的时候
#                                    安装器（engine/cli/install.mjs 的 deb-pick）按它逐包下载、逐包校验、按 pick 只取要的文件；
#   engine/cli/octave-support/       附件（清单条目写 support: "octave-support"，安装器的 copySupport 原样叠进工具目录）：
#                                    裁过的 PKG_ADD、C.UTF-8 的 locale 数据、SOURCES.txt（见下面「附件」）。
# 两者落到 files/cli/octave/ 下面：
#   bin/octave-cli                               入口（Debian 包里的 usr/bin/octave-cli，一字节没改）
#   lib/<NEEDED 名>                               依赖库里 App 自带 glibc（engine/glibc/）没有的，平铺、按加载器找的名字命名
#   lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/*.oct
#                                                Octave 的模块（这个目录是 Octave 编在 liboctinterp 里的搜索路径，见下面）
#   lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/PKG_ADD
#                                                裁过的那份（附件；原装的不从包里取，见下面「附件」）
#   share/octave/6.2.0/m/**                      Octave 的脚本（.m 文件；OCTAVE_HOME 指工具目录时它自己来找）
#   share/octave/6.2.0/etc/                      built-in-docstrings（help 要它）、CITATION、NEWS 等少量文件
#   LICENSES/                                    每个被取的包的 copyright 原文，加 GPL-3 全文（base-files，Octave 是 GPL-3）
#   locale/C.UTF-8/                              C.UTF-8 的 locale 数据（附件，12 个文件），启动器见到就把 LOCPATH 指过来
#   SOURCES.txt                                  附件的来源说明
# 下载缓存在 ~/.zcode-android/deps-cache/octave-bullseye/（下过的、校验值对得上的不重下）。
#
# ── 包从哪来 ────────────────────────────────────────────────────────────────────────────────────────────────────
# Debian 11（bullseye）arm64 官方归档 main 里的 167 个二进制包，版本、pool 路径、字节数、sha256 都钉死在下面 PACKAGES 里：
#   · 157 个抄自调研材料「依赖闭包清单.md」（octave-cli 的 Depends 闭包 156 个 + 建议加的 libopenblas0-pthread）；
#   · 再加 octave 主包（usr/bin/octave-cli 和那 12 个 .oct 在它里面）——那份清单漏了它，没有它什么都跑不起来；
#   · 再加 9 个：数值计算常用的三条模块闭包要的 8 个运行库（glpk 2 个、qhull 1 个、sundials 5 个，见下面「.oct 模块」），
#     和 base-files（只为取 GPL-3 许可全文，见下面「许可全文」）。
# 这 167 个的值都取自 archive.debian.org 的 dists/bullseye/main/binary-arm64/Packages 索引（2026-12-17；前 157 个和调研材料
# 逐个核过；三个国内镜像上的 Packages.xz 和归档站的是同一份字节）。查索引：
#   curl -s https://archive.debian.org/debian/dists/bullseye/main/binary-arm64/Packages.xz 解开，找「Package: <名字>」那一段的 Size / SHA256
# 不用任何私有桶。Debian 11 的常规支持和 LTS 都已经结束，这些包的内容不会再变，钉死的值不会失效。
#
# ── 来源 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# 每个包四个来源，按这个顺序写：华为云、清华 TUNA、南大三个国内镜像（用户定的，调研文档第六节），后面跟 archive.debian.org
# 当兜底。为什么要兜底：Debian 11 的 LTS 已经结束，三个镜像哪天把 bullseye 下架，没有兜底就装不上了。安装器对一组来源
# 先测速排顺序、同一组只测一次，归档站最慢，只在前三个都失败时才会用到。
#
# ── 怎么算 ───────────────────────────────────────────────────────────────────────────────────────────────────────
# 1. 把每个包的文件表读进内存（.deb 是 ar 归档，里面 data.tar.xz 是 tar；只在内存里解，不解到磁盘、不执行里面的程序）。
#    软链在包内跟到底（libfoo.so.N -> libfoo.so.N.M.K，多跳的也跟；目标在包外的不跟）。
# 2. 从 usr/bin/octave-cli 出发，按 ELF 的 NEEDED 逐层走：NEEDED 名 -> 哪个包里有这个名字（真文件，或指向真文件的软链）
#    -> 真文件自己的 NEEDED -> ……，广度优先走到底。engine/glibc/ 里已经有的库名（libc.so.6、libstdc++.so.6、libz.so.1 这些）
#    不再往下找，由 App 那份提供；其余每个都落到 lib/<NEEDED 名>。
# 3. 12 个 .oct 模块各走一遍同样的闭包：闭得上的取，闭不上的整个不取。octave-cli 自己闭不上就直接报错、不出清单。
#    哪些模块该闭得上、哪些是故意不带的（fltk、音频）记在 EXTRA / LEFT_OUT 里，和算出来的对不上就报错（见下面「.oct 模块」）。
# 4. 加上非 ELF 的运行时数据（Octave 的脚本和 etc 配置）、每个被取的包的 copyright、GPL-3 全文。只列真正被取到文件的包。
# 5. 另出一份附件 engine/cli/octave-support/（见下面「附件」）：裁过的 PKG_ADD、C.UTF-8 的 locale 数据、SOURCES.txt。
# 6. 出清单之前把装好之后的样子核一遍，有一条不过就不出：
#    · 每个 ELF 的 NEEDED 都在 lib/ 或 engine/glibc/ 里；
#    · 每个 ELF 要的符号版本（GLIBC_*、GLIBCXX_*、CXXABI_*、GCC_*、GFORTRAN_* 等）提供方都定义了——App 那份 glibc 的
#      libc / libstdc++ / libgcc_s 也逐个这样核，不只看 GLIBC_*；
#    · 每个 ELF 引用的符号都有地方定义（按加载器的规矩：带版本的按「符号名 + 版本名」找，不带的只找不带版本的定义；
#      弱引用找不到只许是 GCC 故意留成弱引用的那几个可选钩子）；
#    · 每个 ELF 是 aarch64、加载段对齐不小于 16 KB、没有写死的绝对 RPATH / RUNPATH；
#    · pick 规则和 engine/cli/tar.mjs 的 extractDebPick 一个口径：exact 是包里的真文件（不是软链）、一个包里 exact 不重复、
#      subtree 里没有软链 / 硬链且至少取到一个文件、所有落盘路径互不冲突、都在 bin/ lib/ share/ LICENSES/ 下面；
#    · 裁过的 PKG_ADD 里每个 .oct 的名字都在取了的模块里；附件的落盘路径不和 pick 的撞（copySupport 遇到同名文件会报错）。
#
# ── .oct 放哪儿 ──────────────────────────────────────────────────────────────────────────────────────────────────
# Octave 6.2 启动时把 config::oct_file_dir() 加进搜索路径并执行里面的 PKG_ADD，这个目录编在 liboctinterp.so 里，是
# OCTAVE_EXEC_HOME 下的 lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu（= 包内路径去掉 usr/）。
# 平板上手工摆的 lib/octave/6.2.0/oct/ 不在这个路径上（调研文档第四节第 3 条「找不到 .oct 模块」就是这个原因），所以这里
# 按编进去的那个目录落盘：OCTAVE_HOME / OCTAVE_EXEC_HOME 指工具目录，别的什么都不用设。
#
# ── BLAS / LAPACK ───────────────────────────────────────────────────────────────────────────────────────────────
#   reference（默认）  libblas3 + liblapack3：Debian 的参考实现（纯 Fortran、单线程）。libblas.so.3 / liblapack.so.3 在包里是
#                      usr/lib/aarch64-linux-gnu/{blas,lapack}/ 下的软链，取它们指向的真文件、改名成加载器找的名字。
#   openblas           libopenblas0-pthread（0.3.13，多线程 + NEON）。Debian 的包里 libblas.so.3、liblapack.so.3 是两个独立的
#                      真实文件（各自只导出 BLAS / LAPACK 的符号，再依赖 libopenblasp-r0.3.13.so），不是指向同一个文件的软链，
#                      所以三条 exact 各取各的，解包器不用改。换过去之后 OPENBLAS_NUM_THREADS 这些运行期的事不归这里管（调研文档第五节）。
# 两种模式下另一种的包不下载、不进闭包。
#
# ── .oct 模块 ───────────────────────────────────────────────────────────────────────────────────────────────────
# Octave 的 12 个 .oct 模块里 8 个的依赖在清单的包里。其中 5 个的包是 Debian 的 Recommends（不在 Depends 闭包里），
# 按用户 2026-12-17 定的分成两类，记在 EXTRA / LEFT_OUT 里：
#   带（默认；--without-extra 关掉）：数值计算常用的三条闭包，各自把哪个 .oct、哪些函数拿回来见 EXTRA。
#   不带：FLTK 界面工具包（手机上不画图、没有窗口系统）、音频设备和读写音频（audiodevinfo / audioread 用不上）。
# 带的话这三条的 .oct 必须闭得上，闭不上就报错（不许悄悄少一个）；不带的话它们落在「不取的模块」里，头部注释如实写。
# 算出来「哪些取、哪些不取」必须和这两张表一模一样，否则报错：表的说明和清单对不上比没有说明更糟。
#
# ── 许可全文 ─────────────────────────────────────────────────────────────────────────────────────────────────────
# Octave 是 GPL-3，它的 copyright 只写了一句「全文在 /usr/share/common-licenses/GPL-3」。照 curl 那条的做法：下 Debian 的
# base-files 包，只取这一个文件落到 LICENSES/GPL-3（LICENSE_TEXTS）。不带它自己的程序文件，所以也不用它的 copyright。
#
# ── 附件 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# engine/cli/octave-support/ 由这个生成器一并产出，装的时候安装器的 copySupport 原样叠进工具目录（清单条目写
# support: "octave-support"）。全是 0644 的普通文件。--check 连它一起核：目录里的文件和现在重新生成的必须一字不差。
#   PKG_ADD（lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/PKG_ADD）
#     Octave 每次启动都执行它。原装的那份（octave 包里同一个路径）不从包里取——两边都取的话 copySupport 遇到同名文件
#     会报错——换成这里裁过的：逐行照抄原件，只去掉两类行（2026-12-17 平板实测的两种启动噪音）：
#       · autoload 的目标是我们没带的 .oct 的行（audiodevinfo.oct、audioread.oct）：留着的话每行报一条
#         「autoload: '…' is not an absolute filename」；
#       · if (__have_gnuplot__ ()) register_graphics_toolkit ("gnuplot"); endif：它每次启动都去跑 gnuplot --version，
#         手机上打出一行 /system/xbin/gnuplot: Permission denied。手机上没有 gnuplot（Octave 只算不画图）。
#     autoload ("__have_gnuplot__", "__init_gnuplot__.oct"); 留着：autoload 只登记、不马上加载，这个 .oct 是带了的。
#     生成器核过裁过的文件里每个 .oct 的名字都在取了的模块里；去掉了哪些行、为什么，SOURCES.txt 和清单头部都数清楚。
#   locale/C.UTF-8/（12 个文件）
#     原样拷 engine/cli/jdk-support/locale/C.UTF-8/ 里的那 12 个（同一份 Debian 11 libc-bin 的 C.UTF-8 数据；不另处下载、
#     不重编；逐个核过和那边 SOURCES.txt 里记的 sha256 一致）。为什么要带：App 的 glibc 2.31 没有内置 UTF-8 locale，
#     只给 LC_ALL=C.UTF-8、glibc 找不到这个 locale 时 Octave 的字符集退成 ASCII——脚本写出的中文文件名在磁盘上变成
#     一串 ?，输出里的中文也成了 ?（2026-12-17 平板实测）。启动器看到工具目录下有真实的 locale/ 目录就把 LOCPATH 指过去
#     （1.6.9 给 JDK 做的机制），字符集才是 UTF-8。
#   SOURCES.txt
#     上面两样的来源、改了什么、每个文件的 sha256。它自己也随附件落进工具目录（照 jdk-support 的规矩），所以算在装好的字节数里。
#
# ── .mgk ────────────────────────────────────────────────────────────────────────────────────────────────────────
# GraphicsMagick（liboctinterp 的硬依赖，Octave 的 imread / imwrite 走它）的配置文件 Debian 放在 usr/lib|share/GraphicsMagick-1.4/config/。
# 查过它的源码（magick/blob.c 的 GetConfigureBlob）：装好的这份只认 MAGICK_CONFIGURE_PATH 和两个编死的绝对路径（/usr/...，手机上
# 没有），平板上那棵树里这些文件从来没被读到过；图像模块是编进库的、认文件头的表也是编进去的，剩下的 .mgk 都是可选的覆盖项
# （modules.mgk、colors.mgk 是空的，log.mgk 没有就用编死的默认值，delegates.mgk / type-*.mgk 是外部程序和字体）。所以默认不取；
# --with-gm-config 把它们取到 share/GraphicsMagick-1.4/config/（要启动器另设 MAGICK_CONFIGURE_PATH 才会被读到）。
#
# ── 换版本 ───────────────────────────────────────────────────────────────────────────────────────────────────────
# 只改 PACKAGES 里的地址、字节数、sha256（重新从 Packages 索引里抄），不带 --check 跑一次，外层清单的 bytes / installedBytes /
# sha256 跟着 octave-packages.mjs 里的常量改。
import argparse
import datetime
import hashlib
import io
import json
import lzma
import os
import posixpath
import re
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLIBC_DIR = ROOT / "engine" / "glibc"
GLIBC_MANIFEST = GLIBC_DIR / "manifest.json"
CACHE = Path.home() / ".zcode-android" / "deps-cache" / "octave-bullseye"
OUTPUT = ROOT / "engine" / "cli" / "octave-packages.mjs"
GENERATOR = "tools/build-octave-packages.py"

# 来源：三个国内镜像（用户定的，调研文档第六节）+ 归档站兜底（文件头的「来源」）。这里的顺序就是清单里的顺序。
MIRROR_BASES = (
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
    "https://mirror.nju.edu.cn/debian/",
)
ARCHIVE_BASE = "https://archive.debian.org/debian/"
BASES = MIRROR_BASES + (ARCHIVE_BASE,)

# 167 个二进制包：version / path / bytes / sha256 是 Debian 官方索引（bullseye main arm64 的 Packages）里的值，2026-12-17 核对。
PACKAGES = {
    "aglfn": {
        "version": "1.7+git20191031.4036a9c-2", "path": "pool/main/a/aglfn/aglfn_1.7+git20191031.4036a9c-2_all.deb",
        "bytes": 30548, "sha256": "a1f84fd142668ae45a778be057b8d8e6c01b39ac852505d3692d23a20492faab",
    },
    "base-files": {
        "version": "11.1+deb11u11", "path": "pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
        "bytes": 70240, "sha256": "439b80966a0de3946c69981723318c5729d34724e9bf64793b8b8f8237b8fca3",
    },
    "coreutils": {
        "version": "8.32-4", "path": "pool/main/c/coreutils/coreutils_8.32-4_arm64.deb",
        "bytes": 2776904, "sha256": "6210c84d6ff84b867dc430f661f22f536e1704c27bdb79de38e26f75b853d9c0",
    },
    "debconf": {
        "version": "1.5.77", "path": "pool/main/d/debconf/debconf_1.5.77_all.deb",
        "bytes": 144080, "sha256": "d9ee4dff77aaad12674eed3ccefdcccd332424c9e2ac2ac00a37a1e06c84ab70",
    },
    "dpkg": {
        "version": "1.20.13", "path": "pool/main/d/dpkg/dpkg_1.20.13_arm64.deb",
        "bytes": 2521488, "sha256": "87b0bce7361d94cc15caf27709fa8a70de44f9dd742cf0d69d25796a03d24853",
    },
    "fontconfig": {
        "version": "2.13.1-4.2", "path": "pool/main/f/fontconfig/fontconfig_2.13.1-4.2_arm64.deb",
        "bytes": 416076, "sha256": "166e5e6d47af2e1a48eff6fb66e89f0e6e0f390d04f7c9abe8b4f36812378267",
    },
    "fontconfig-config": {
        "version": "2.13.1-4.2", "path": "pool/main/f/fontconfig/fontconfig-config_2.13.1-4.2_all.deb",
        "bytes": 280916, "sha256": "48afb6ad7d15e6104a343b789f73697301ad8bff77b69927bc998f5a409d8e90",
    },
    "fonts-dejavu-core": {
        "version": "2.37-2", "path": "pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-2_all.deb",
        "bytes": 1068896, "sha256": "1f67421437b6eb18669d2868e3e02cb88668683d635198142f48aacc5b397118",
    },
    "gcc-10-base": {
        "version": "10.2.1-6", "path": "pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
        "bytes": 201340, "sha256": "7d782bece7b4a36bed045a7e17d17244cb8f7e4732466091b01412ebf215defb",
    },
    "gnuplot-data": {
        "version": "5.4.1+dfsg1-1+deb11u1", "path": "pool/main/g/gnuplot/gnuplot-data_5.4.1+dfsg1-1+deb11u1_all.deb",
        "bytes": 87504, "sha256": "71d35bb139dae3b4ebf7c5f9a22817c8ff11e80c6dfdfe08fe65e03646a3c9c7",
    },
    "gnuplot-nox": {
        "version": "5.4.1+dfsg1-1+deb11u1", "path": "pool/main/g/gnuplot/gnuplot-nox_5.4.1+dfsg1-1+deb11u1_arm64.deb",
        "bytes": 790196, "sha256": "6c580f2f984ed13fe0689f9e0d99d2611c2767581b0044369605d0b5ba197d91",
    },
    "libacl1": {
        "version": "2.2.53-10", "path": "pool/main/a/acl/libacl1_2.2.53-10_arm64.deb",
        "bytes": 30360, "sha256": "f164c48192cb47746101de6c59afa3f97777c8fc821e5a30bb890df1f4cb4cfd",
    },
    "libaec0": {
        "version": "1.0.4-1", "path": "pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
        "bytes": 19820, "sha256": "d71f8f3448d2aa6df31707bb97db9b307305011f9e3ae19a270f2a8858657a45",
    },
    "libamd2": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
        "bytes": 33072, "sha256": "fe2352dce19103cd37fcb52979f599e0aad07f581a479e94abfe37c7da3d52eb",
    },
    "libarpack2": {
        "version": "3.8.0-1", "path": "pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
        "bytes": 84156, "sha256": "d9baf93cd93b528c331f9fd23ed0ad8fa901cd15ff6b07c914ceffa051eb02fe",
    },
    "libattr1": {
        "version": "1:2.4.48-6", "path": "pool/main/a/attr/libattr1_2.4.48-6_arm64.deb",
        "bytes": 21552, "sha256": "cb9b59be719a6fdbaabaa60e22aa6158b2de7a68c88ccd7c3fb7f41a25fb43d0",
    },
    "libblas3": {
        "version": "3.9.0-3+deb11u1", "path": "pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
        "bytes": 100480, "sha256": "110e3097a39569b752938bf0900f872be46673ccce75ae9af7a348c495fa5cfa",
    },
    "libblkid1": {
        "version": "2.36.1-8+deb11u2", "path": "pool/main/u/util-linux/libblkid1_2.36.1-8+deb11u2_arm64.deb",
        "bytes": 187248, "sha256": "3fbb4e3ffd78dcc7e181d424beb934233d5717a15998ad2e18d241b14ddf2e10",
    },
    "libbrotli1": {
        "version": "1.0.9-2+b2", "path": "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
        "bytes": 266964, "sha256": "52ca7f90de6cb6576a0a5cf5712fc4ae7344b79c44b8a1548087fd5d92bf1f64",
    },
    "libbsd0": {
        "version": "0.11.3-1+deb11u1", "path": "pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
        "bytes": 106012, "sha256": "614d36d41b670955a75526865bd321703f2accb6e0c07ee4c283fbba12e494df",
    },
    "libbtf1": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
        "bytes": 24352, "sha256": "ceadce3d5aa815e5d38bcd2a24cfdb98a6d9d9a537e1226e90828721f4681338",
    },
    "libbz2-1.0": {
        "version": "1.0.8-4", "path": "pool/main/b/bzip2/libbz2-1.0_1.0.8-4_arm64.deb",
        "bytes": 46504, "sha256": "da340e8470e96445c56966f74e48a9a91dee0fa5c89876e88a4575cc17d17a97",
    },
    "libc6": {
        "version": "2.31-13+deb11u11", "path": "pool/main/g/glibc/libc6_2.31-13+deb11u11_arm64.deb",
        "bytes": 2455356, "sha256": "baaa9aa184e2f21738c5819055e6740cc5b22f198e3f416e33f82b40ff6933d8",
    },
    "libcairo2": {
        "version": "1.16.0-5", "path": "pool/main/c/cairo/libcairo2_1.16.0-5_arm64.deb",
        "bytes": 647736, "sha256": "5b18336974b045dda5fbd64799f06247f6b216ee54f3391adc90f0bf81596de5",
    },
    "libcamd2": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
        "bytes": 33916, "sha256": "6026d8423de03396f393f1e469eebc29d5ff2a26628aa2d06ff6b3cb6f3e0529",
    },
    "libccolamd2": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
        "bytes": 36624, "sha256": "211cc1651346d9878cb1c91d2859fe4cb8a6cba5ed580aa09481f2b066e28091",
    },
    "libcholmod3": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
        "bytes": 290024, "sha256": "67a626e90e5a753dd74710937888f82b0b7426201b7d400c2dfa64660969abbd",
    },
    "libcolamd2": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
        "bytes": 31028, "sha256": "680f19d9797820d94ef5a7a4536eb3d3bcfbeb6ec483d3ee4d9ebbba9b321ffa",
    },
    "libcom-err2": {
        "version": "1.46.2-2", "path": "pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
        "bytes": 74040, "sha256": "fc95d415c35f5b687871f660a5bf66963fd117daa490110499119411e2d6145e",
    },
    "libcrypt1": {
        "version": "1:4.4.18-4", "path": "pool/main/libx/libxcrypt/libcrypt1_4.4.18-4_arm64.deb",
        "bytes": 89676, "sha256": "22b586b29e840dabebf0bf227d233376628b87954915d064bc142ae85d1b7979",
    },
    "libcurl3-gnutls": {
        "version": "7.74.0-1.3+deb11u13", "path": "pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
        "bytes": 323720, "sha256": "de17d0e38ec1bbf909ad621757d53b3c5936bae3ed05b16e5b9b28a1f645a1ec",
    },
    "libcxsparse3": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
        "bytes": 72436, "sha256": "c71e289d2964aa3a9c2e20c15c758faaace57dfa62db86ba03ab12d6ea225539",
    },
    "libdatrie1": {
        "version": "0.2.13-1", "path": "pool/main/libd/libdatrie/libdatrie1_0.2.13-1_arm64.deb",
        "bytes": 42100, "sha256": "e2953eec7abf0addebb53d6690a5b52b0e8429492328636e495ce016d819c4c7",
    },
    "libdb5.3": {
        "version": "5.3.28+dfsg1-0.8", "path": "pool/main/d/db5.3/libdb5.3_5.3.28+dfsg1-0.8_arm64.deb",
        "bytes": 621600, "sha256": "cf9aa3eae9cfc4c84f93e32f3d11e2707146e4d9707712909e3c61530b50353e",
    },
    "libdeflate0": {
        "version": "1.7-1", "path": "pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
        "bytes": 47684, "sha256": "a1adc22600ea5e44e8ea715972ac2af7994cc7ff4d94bba8e8b01abb9ddbdfd0",
    },
    "libdrm-amdgpu1": {
        "version": "2.4.104-1", "path": "pool/main/libd/libdrm/libdrm-amdgpu1_2.4.104-1_arm64.deb",
        "bytes": 27992, "sha256": "660f8dced02cb67826e61a91e09101d70c904ff0231d6696d6b45dbd789e86cb",
    },
    "libdrm-common": {
        "version": "2.4.104-1", "path": "pool/main/libd/libdrm/libdrm-common_2.4.104-1_all.deb",
        "bytes": 14852, "sha256": "60c69026fb8e4cfdf8d80a4a86ee30516c611dcc4de4aa1c8ccbf06dff563e2b",
    },
    "libdrm-nouveau2": {
        "version": "2.4.104-1", "path": "pool/main/libd/libdrm/libdrm-nouveau2_2.4.104-1_arm64.deb",
        "bytes": 26148, "sha256": "d54e628289717d6751367767e9b1867ed8b863890a64724cda4e76f3be773cde",
    },
    "libdrm-radeon1": {
        "version": "2.4.104-1", "path": "pool/main/libd/libdrm/libdrm-radeon1_2.4.104-1_arm64.deb",
        "bytes": 29284, "sha256": "e8ecdbc425f3ce293d85eb43bd759f657db9eccef24637c4edb36a147fed93cb",
    },
    "libdrm2": {
        "version": "2.4.104-1", "path": "pool/main/libd/libdrm/libdrm2_2.4.104-1_arm64.deb",
        "bytes": 41340, "sha256": "1dc606aa361307a8c5277c2a5ddedea40a4125874e887c98e82b33dacaa853b0",
    },
    "libedit2": {
        "version": "3.1-20191231-2+b1", "path": "pool/main/libe/libedit/libedit2_3.1-20191231-2+b1_arm64.deb",
        "bytes": 92128, "sha256": "43cbfd69ef591a66cfd06aedf930e3fc3c370b3a7ad514a33399d0e1a4d7343e",
    },
    "libelf1": {
        "version": "0.183-1", "path": "pool/main/e/elfutils/libelf1_0.183-1_arm64.deb",
        "bytes": 163928, "sha256": "12e14110cd66b3bf0564e3b184985b3e91c9cd76e909531a7f7bd2cb9b35a1f3",
    },
    "libexpat1": {
        "version": "2.2.10-2+deb11u5", "path": "pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
        "bytes": 84128, "sha256": "8d20bfd061845bda0321d01accd6f8386ead5b1d7250a585d12b8d5fb1408ffa",
    },
    "libffi7": {
        "version": "3.3-6", "path": "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
        "bytes": 20648, "sha256": "eb748e33ae4ed46f5a4c14b7a2a09792569f2029ede319d0979c373829ba1532",
    },
    "libfftw3-double3": {
        "version": "3.3.8-2", "path": "pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
        "bytes": 384696, "sha256": "daed20aa622c8d76b4c32365fcda0921267bdc281bad16d14d30b96cd8cadb20",
    },
    "libfftw3-single3": {
        "version": "3.3.8-2", "path": "pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
        "bytes": 629704, "sha256": "6d81977d9f02ee49b65515b9bc5cf46ed5ea98437d0be2b9ca05e699d2adeb9a",
    },
    "libfontconfig1": {
        "version": "2.13.1-4.2", "path": "pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
        "bytes": 343668, "sha256": "18b13ef8a46e9d79ba6a6ba2db0c86e42583277b5d47f6942f3223e349c22641",
    },
    "libfreetype6": {
        "version": "2.10.4+dfsg-1+deb11u1", "path": "pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
        "bytes": 392932, "sha256": "b25f1c148498dd2b49dc30da0a2b2537a7bd0cb34afb8ea681dd145053c9a3f8",
    },
    "libfribidi0": {
        "version": "1.0.8-2+deb11u1", "path": "pool/main/f/fribidi/libfribidi0_1.0.8-2+deb11u1_arm64.deb",
        "bytes": 64916, "sha256": "3312d582ecb8b396ec09a10dfed4d06e9b74952dedf94a13f71c8a93a5f4661e",
    },
    "libgcc-s1": {
        "version": "10.2.1-6", "path": "pool/main/g/gcc-10/libgcc-s1_10.2.1-6_arm64.deb",
        "bytes": 34572, "sha256": "e2fcdb378d3c1ad1bcb64d4fb6b37aab44011152beca12a4944f435a2582df1f",
    },
    "libgcrypt20": {
        "version": "1.8.7-6", "path": "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
        "bytes": 493972, "sha256": "61ec779149f20923b30adad7bdf4732957e88a5b6a26d94b2210dfe79409959b",
    },
    "libgd3": {
        "version": "2.3.0-2", "path": "pool/main/libg/libgd2/libgd3_2.3.0-2_arm64.deb",
        "bytes": 126904, "sha256": "1e6d6af0c90fe62193b3e51e45f69d075b86d7bde3fb4fd30b60da763aeca43f",
    },
    "libgfortran5": {
        "version": "10.2.1-6", "path": "pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
        "bytes": 333028, "sha256": "967866fc2caf00fd28a3a515234131d7301043288b4a36e46b7dc16050a6f862",
    },
    "libgl1": {
        "version": "1.3.2-1", "path": "pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
        "bytes": 91448, "sha256": "18075b79c22b06bb25b9b4f3fa44a42127c40e573b34703af3f4c0b780cae29a",
    },
    "libgl1-mesa-dri": {
        "version": "20.3.5-1", "path": "pool/main/m/mesa/libgl1-mesa-dri_20.3.5-1_arm64.deb",
        "bytes": 6551956, "sha256": "13bc343bc0bb7ec8bf52ecceb2c41ac8b70bc80d4d76784252caceadf0c83b73",
    },
    "libgl2ps1.4": {
        "version": "1.4.2+dfsg1-1", "path": "pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
        "bytes": 36928, "sha256": "989c066bd91aa9ac18d9d571fba404038e25893da99c0fd86fbecda15be89372",
    },
    "libglapi-mesa": {
        "version": "20.3.5-1", "path": "pool/main/m/mesa/libglapi-mesa_20.3.5-1_arm64.deb",
        "bytes": 96652, "sha256": "2678cf4bcfe4dfeba85deabaf869cb78a2f3263388baaff53e826f52cf17088b",
    },
    "libglib2.0-0": {
        "version": "2.66.8-1+deb11u4", "path": "pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
        "bytes": 1289288, "sha256": "6acd43e7296d0f1baceb582bf323fffa6ce4d428f6ee88d9ebc0a45d9001a399",
    },
    "libglpk40": {
        "version": "5.0-1", "path": "pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
        "bytes": 343732, "sha256": "6889dafc1a915f0b50436656217153182c8878c94839a78becd5d1a8c4f545bf",
    },
    "libglu1-mesa": {
        "version": "9.0.1-1", "path": "pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
        "bytes": 145564, "sha256": "6c6d53410934ce0ee807a66e412b0b22c2352835e7e661c0f41cc7885d59aeec",
    },
    "libglvnd0": {
        "version": "1.3.2-1", "path": "pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
        "bytes": 44300, "sha256": "5d7a05a966d1df43ca440245dfc7e18a51fc974f665441fc87180a605a0481d9",
    },
    "libglx-mesa0": {
        "version": "20.3.5-1", "path": "pool/main/m/mesa/libglx-mesa0_20.3.5-1_arm64.deb",
        "bytes": 186144, "sha256": "b1f653df820ecda31ed3d6a39429befbced67093dc9b964cbfa5f7991a23eda8",
    },
    "libglx0": {
        "version": "1.3.2-1", "path": "pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
        "bytes": 32032, "sha256": "a53aec87ff8d3ae181c320c01bc190f752a276d5e5ca87e624f9058a4b520bf2",
    },
    "libgmp10": {
        "version": "2:6.2.1+dfsg-1+deb11u1", "path": "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
        "bytes": 541192, "sha256": "d52619b6ff8829aa5424dfe3189dd05f22118211e69273e9576030584ffcce80",
    },
    "libgnutls30": {
        "version": "3.7.1-5+deb11u5", "path": "pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
        "bytes": 1262288, "sha256": "1f08bdc5db597cf1f5d7f79f66a714b5b1be454e68b4208f04cfb06058610124",
    },
    "libgomp1": {
        "version": "10.2.1-6", "path": "pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
        "bytes": 91556, "sha256": "813af2e0b8ba0a7cea18c988cd843412ef6d0415700fc860d62816750e741670",
    },
    "libgpg-error0": {
        "version": "1.38-2", "path": "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
        "bytes": 74576, "sha256": "d1116f4281d6db35279799a21051e0d0e2600d110d7ee2b95b3cca6bec28067c",
    },
    "libgraphicsmagick++-q16-12": {
        "version": "1.4+really1.3.36+hg16481-2+deb11u1", "path": "pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
        "bytes": 126376, "sha256": "46c1cf046e4ac13e5bc910c4ccc6475295a5f1ce6f7e77d4e2ec565e3ade6920",
    },
    "libgraphicsmagick-q16-3": {
        "version": "1.4+really1.3.36+hg16481-2+deb11u1", "path": "pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
        "bytes": 1029948, "sha256": "c838dba021ec59da46b4fea58c8eb5d3c342909f9e5fd72af6248100a82b7285",
    },
    "libgraphite2-3": {
        "version": "1.3.14-1", "path": "pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
        "bytes": 75560, "sha256": "473362a74ba74ae630fc43675460fb5a1058564a635a301875e00f1c6f9b27cb",
    },
    "libgssapi-krb5-2": {
        "version": "1.18.3-6+deb11u5", "path": "pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
        "bytes": 155932, "sha256": "6bc41826de805baa51b05de4970d4c597c0509d1013db20fd46bb42ea65a9002",
    },
    "libharfbuzz0b": {
        "version": "2.7.4-1", "path": "pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
        "bytes": 1444764, "sha256": "d9f0345391cc661503d1508ccd318b3db48add354e706cf9d66fa16bf99e2d03",
    },
    "libhdf5-103-1": {
        "version": "1.10.6+repack-4+deb11u1", "path": "pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
        "bytes": 1031500, "sha256": "5f051dfa0c2f6d369e9322fa0c175717c61dce21d3bfa316e0271c949b3b834d",
    },
    "libhogweed6": {
        "version": "3.7.3-1", "path": "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
        "bytes": 316160, "sha256": "3e9eea5e474dd98a7de9e4c1ecfbfd6f6efb1d40bf51d6473de9713cf41d2191",
    },
    "libicu67": {
        "version": "67.1-7", "path": "pool/main/i/icu/libicu67_67.1-7_arm64.deb",
        "bytes": 8467172, "sha256": "776303db230b275d8a17dfe8f0012bf61093dfc910f0d51f175be36707686efe",
    },
    "libidn2-0": {
        "version": "2.3.0-5", "path": "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
        "bytes": 85288, "sha256": "0d2e6d39bf65f16861f284be567c1a6c5d4dc6b54dcfdf9dba631546ff4e6796",
    },
    "libjbig0": {
        "version": "2.1-3.1+b2", "path": "pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
        "bytes": 27756, "sha256": "b71b3e62e162f64cb24466bf7c6e40b05ce2a67ca7fed26d267d498f2896d549",
    },
    "libjpeg62-turbo": {
        "version": "1:2.0.6-4", "path": "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
        "bytes": 133464, "sha256": "8903394de23dc6ead5abfc80972c8fd44300c9903ad4589d0df926e71977d881",
    },
    "libk5crypto3": {
        "version": "1.18.3-6+deb11u5", "path": "pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
        "bytes": 114504, "sha256": "965afcbbf717c55d625343c86548c156a26e54dc1905776421ff6a21515784cc",
    },
    "libkeyutils1": {
        "version": "1.6.1-2", "path": "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
        "bytes": 15364, "sha256": "7101c2380ab47a3627a6fa076a149ab71078263064f936fccbd43efbaed4a2da",
    },
    "libklu1": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
        "bytes": 75428, "sha256": "30bbba96ad7f1056cf4741b49b8b6703c0d185622bcd9dbee7eac9602db2dab3",
    },
    "libkrb5-3": {
        "version": "1.18.3-6+deb11u5", "path": "pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
        "bytes": 346672, "sha256": "1d70ec972e1d1f19c1b0d82f9941f1208ae8506ec38e4b29b816b64cf4c04351",
    },
    "libkrb5support0": {
        "version": "1.18.3-6+deb11u5", "path": "pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
        "bytes": 65148, "sha256": "b0eac63312a9cda796c92d649b19346ccf2d6558fce75daac528bad7f132071c",
    },
    "liblapack3": {
        "version": "3.9.0-3+deb11u1", "path": "pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
        "bytes": 1538072, "sha256": "71d9bfa4715d9a56575d1ea7a2530a4d0d9982ccdc7fc3a788eb88bb921f9918",
    },
    "liblcms2-2": {
        "version": "2.12~rc1-2", "path": "pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
        "bytes": 140276, "sha256": "6d92ee1f0d427b88ab9bff32c769b61e2597c8fb289589ca0731a7e77d490d6e",
    },
    "libldap-2.4-2": {
        "version": "2.4.57+dfsg-3+deb11u1", "path": "pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
        "bytes": 221596, "sha256": "4803bddc9ff915cd91d0cc4ec22c6ab5e07b213e6a44118025fdab8bfa6d20ba",
    },
    "libllvm11": {
        "version": "1:11.0.1-2", "path": "pool/main/l/llvm-toolchain-11/libllvm11_11.0.1-2_arm64.deb",
        "bytes": 14711520, "sha256": "0f4d1c3e259e203cc25ca5e07a4f88a018a775bdbf4376f33b06c8ffb7bb688b",
    },
    "libltdl7": {
        "version": "2.4.6-15", "path": "pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
        "bytes": 389772, "sha256": "e13bc091b1493c3bbb0e6554e73bd4d913358fdcd267152d1dcb32a5a3b94e27",
    },
    "liblua5.4-0": {
        "version": "5.4.2-2", "path": "pool/main/l/lua5.4/liblua5.4-0_5.4.2-2_arm64.deb",
        "bytes": 124988, "sha256": "a8a170fd68c6f545cb69f669a064e5e850be3554523720eaf9045e2f5640518d",
    },
    "liblzma5": {
        "version": "5.2.5-2.1~deb11u1", "path": "pool/main/x/xz-utils/liblzma5_5.2.5-2.1~deb11u1_arm64.deb",
        "bytes": 164644, "sha256": "d865bba41952c707b3fa3ae8cab4d4bd337ee92991d2aead66c925bf7cc48846",
    },
    "libmd0": {
        "version": "1.0.3-3", "path": "pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
        "bytes": 27868, "sha256": "3c490cdcce9d25e702e6587b6166cd8e7303fce8343642d9d5d99695282a9e5c",
    },
    "libmetis5": {
        "version": "5.1.0.dfsg-7", "path": "pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
        "bytes": 154120, "sha256": "bb3ac8251ea88e26962822d32a9175ea60e0c94d93395012b3237d1334fdcc68",
    },
    "libmount1": {
        "version": "2.36.1-8+deb11u2", "path": "pool/main/u/util-linux/libmount1_2.36.1-8+deb11u2_arm64.deb",
        "bytes": 202716, "sha256": "1ff25c96e811f2dd31c6217bfe646476b6290e4a7e575af03d3053b038dd8e66",
    },
    "libnettle8": {
        "version": "3.7.3-1", "path": "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
        "bytes": 277252, "sha256": "5061c931f95dc7277d95fc58bce7c17b1a95c6aa9a9aac781784f3b3dc909047",
    },
    "libnghttp2-14": {
        "version": "1.43.0-1+deb11u1", "path": "pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
        "bytes": 74192, "sha256": "a329ceff4ecc6071b63f9a5b753a9bfa4e92352cd311cb992f36ad39fb657d50",
    },
    "liboctave8": {
        "version": "6.2.0-1", "path": "pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
        "bytes": 6812888, "sha256": "19f69f563c252c558eb8d82bfa91967015965df2de791b9d98bbb5701a301aad",
    },
    "libopenblas0-pthread": {
        "version": "0.3.13+ds-3+deb11u1", "path": "pool/main/o/openblas/libopenblas0-pthread_0.3.13+ds-3+deb11u1_arm64.deb",
        "bytes": 3954980, "sha256": "89d4bb012a1330781988faf437f366066ac3ac3caec39a073e2fcc777d57b5fd",
    },
    "libp11-kit0": {
        "version": "0.23.22-1", "path": "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
        "bytes": 327844, "sha256": "ac6e8eda3277708069bc6f03aff06dc319855d64ede9fca219938e52f92ee09c",
    },
    "libpango-1.0-0": {
        "version": "1.46.2-3", "path": "pool/main/p/pango1.0/libpango-1.0-0_1.46.2-3_arm64.deb",
        "bytes": 183236, "sha256": "6bbb5d942bf5075e07ba2290687cf03939e29dd89c67cba4d868a5d5ca94d360",
    },
    "libpangocairo-1.0-0": {
        "version": "1.46.2-3", "path": "pool/main/p/pango1.0/libpangocairo-1.0-0_1.46.2-3_arm64.deb",
        "bytes": 48588, "sha256": "6947061235f6a3fce541b985ae38509298f7b46299e31fd985d7c596e31e4bbf",
    },
    "libpangoft2-1.0-0": {
        "version": "1.46.2-3", "path": "pool/main/p/pango1.0/libpangoft2-1.0-0_1.46.2-3_arm64.deb",
        "bytes": 59404, "sha256": "75c9b7f28b80822b6e4edea5e2235257f877ac6cade7930c6683e24395e952ec",
    },
    "libpcre2-8-0": {
        "version": "10.36-2+deb11u1", "path": "pool/main/p/pcre2/libpcre2-8-0_10.36-2+deb11u1_arm64.deb",
        "bytes": 216184, "sha256": "27a4362a4793cb67a8ae571bd8c3f7e8654dc2e56d99088391b87af1793cca9c",
    },
    "libpcre3": {
        "version": "2:8.39-13", "path": "pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
        "bytes": 318400, "sha256": "21cac4064a41dbc354295c437f37bf623f9004513a97a6fa030248566aa986e9",
    },
    "libpixman-1-0": {
        "version": "0.40.0-1.1~deb11u1", "path": "pool/main/p/pixman/libpixman-1-0_0.40.0-1.1~deb11u1_arm64.deb",
        "bytes": 444672, "sha256": "f891c7a1015e3c234d6dc1219caa1fecb9fc2abffd3072d93a5fbf1a4b0a1756",
    },
    "libpng16-16": {
        "version": "1.6.37-3", "path": "pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
        "bytes": 288696, "sha256": "f5f61274aa5f71b9e44b077bd7b9fa9cd5ff71d8b8295f47dc1b2d45378aa73e",
    },
    "libpsl5": {
        "version": "0.21.0-1.2", "path": "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
        "bytes": 57080, "sha256": "12637647316e770c37a4bfec7aef27ed472f2850b5f59dd508505dda32519584",
    },
    "libqhull8.0": {
        "version": "2020.2-3", "path": "pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
        "bytes": 234004, "sha256": "e42e31c799c6017158dcc6b5fce9ccc68550b54255df50f52c947a34f2a63943",
    },
    "libqrupdate1": {
        "version": "1.1.2-4", "path": "pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
        "bytes": 30340, "sha256": "c2ba5fc604845602332d338f74e711ab2b3a7a95336e4d39283d1963cf6ac932",
    },
    "libreadline8": {
        "version": "8.1-1", "path": "pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
        "bytes": 160276, "sha256": "500c3cdc00dcaea2c4ed736e00bfcb6cb43c3415e808566c5dfa266dbfc0c5e5",
    },
    "librtmp1": {
        "version": "2.4+20151223.gitfa8646d.1-2+b2", "path": "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
        "bytes": 59364, "sha256": "a3a1a6e4b02bcd3254e932b1972ed744082fd7dd5cc1545eec3dd3d539ce6c93",
    },
    "libsasl2-2": {
        "version": "2.1.27+dfsg-2.1+deb11u1", "path": "pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
        "bytes": 105104, "sha256": "fc4c943224b8fb6aaa86439ff60dcec4ca1aeb4730f121e594c68a37b3e0c88f",
    },
    "libsasl2-modules-db": {
        "version": "2.1.27+dfsg-2.1+deb11u1", "path": "pool/main/c/cyrus-sasl2/libsasl2-modules-db_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
        "bytes": 69400, "sha256": "006239b28681f507db0937125a13810c8cf03e3fffe9b7c8433445af86805d12",
    },
    "libselinux1": {
        "version": "3.1-3", "path": "pool/main/libs/libselinux/libselinux1_3.1-3_arm64.deb",
        "bytes": 84236, "sha256": "da98279a47dabaa46a83514142f5c691c6a71fa7e582661a3a3db6887ad3e9d1",
    },
    "libsensors-config": {
        "version": "1:3.6.0-7", "path": "pool/main/l/lm-sensors/libsensors-config_3.6.0-7_all.deb",
        "bytes": 32256, "sha256": "4265811140a591d27c99d026b63707d8235d98c73d7543c66ab9ec73c28523fc",
    },
    "libsensors5": {
        "version": "1:3.6.0-7", "path": "pool/main/l/lm-sensors/libsensors5_3.6.0-7_arm64.deb",
        "bytes": 51228, "sha256": "fd5533c6293d881d67e488ad0549c0b0351e1b770037a08018e5e88996cb95dc",
    },
    "libssh2-1": {
        "version": "1.9.0-2+deb11u1", "path": "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
        "bytes": 150468, "sha256": "35d5bc7a9c7b7b9eabca475598142cd2dad24118e78822670b928ab07d2a3ba4",
    },
    "libssl1.1": {
        "version": "1.1.1w-0+deb11u1", "path": "pool/main/o/openssl/libssl1.1_1.1.1w-0+deb11u1_arm64.deb",
        "bytes": 1395428, "sha256": "fe7a7d313c87e46e62e614a07137e4a476a79fc9e5aab7b23e8235211280fee3",
    },
    "libstdc++6": {
        "version": "10.2.1-6", "path": "pool/main/g/gcc-10/libstdc++6_10.2.1-6_arm64.deb",
        "bytes": 450672, "sha256": "7869aa540cc46e9f3d4267d5bde2af0e5b429a820c1d6f1a4cfccfe788c31890",
    },
    "libsuitesparseconfig5": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
        "bytes": 22792, "sha256": "47a7a8f23418e613b7e9a73b7099787bd58ced8148dc9a57fdbedf144b35081e",
    },
    "libsundials-ida4": {
        "version": "4.1.0+dfsg-4", "path": "pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
        "bytes": 63108, "sha256": "117b3e8406426c3016cec58d8b44889b346a7d051216fbe3bba8bd7385c78402",
    },
    "libsundials-sunlinsol2": {
        "version": "4.1.0+dfsg-4", "path": "pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
        "bytes": 53160, "sha256": "ebd3e547cd8f7af0489ea3932e2f21bd94fb0dbe1d12c1e57760ab2ba82e0555",
    },
    "libsundials-sunmatrix2": {
        "version": "4.1.0+dfsg-4", "path": "pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
        "bytes": 25040, "sha256": "d13bdedd22d635b5e763ebd70b043fd4bb982b963f9ff40d40fd4a549e0142e2",
    },
    "libsz2": {
        "version": "1.0.4-1", "path": "pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
        "bytes": 6736, "sha256": "8ed09313ff4408291fd0e3942b4129280babf882f2d3fe8ba48aac4be6def051",
    },
    "libtasn1-6": {
        "version": "4.16.0-2+deb11u1", "path": "pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
        "bytes": 53276, "sha256": "f469147bbd3969055c51fc661c9aa0d56d48eccd070d233f1424b0d8b3f29295",
    },
    "libthai-data": {
        "version": "0.1.28-3", "path": "pool/main/libt/libthai/libthai-data_0.1.28-3_all.deb",
        "bytes": 170472, "sha256": "64750cb822e54627a25b5a00cde06e233b5dea28571690215f672af97937f01b",
    },
    "libthai0": {
        "version": "0.1.28-3", "path": "pool/main/libt/libthai/libthai0_0.1.28-3_arm64.deb",
        "bytes": 53016, "sha256": "e7ac0d861936385cca0ea7e3b9b04d20e85a7dfbfaa801e093d9f7fcbcf841f6",
    },
    "libtiff5": {
        "version": "4.2.0-1+deb11u5", "path": "pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
        "bytes": 277728, "sha256": "6896296ef6193ff77434c5d1d09dd9a333633f7a208ab1cc7de3b286d2d45824",
    },
    "libtinfo6": {
        "version": "6.2+20201114-2+deb11u2", "path": "pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
        "bytes": 336124, "sha256": "58027c991756930a2abb2f87a829393d3fdbfb76f4eca9795ef38ea2b0510e27",
    },
    "libumfpack5": {
        "version": "1:5.8.1+dfsg-2", "path": "pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
        "bytes": 200556, "sha256": "36ebff6972412e0be3982801b466f44cf987f09035a31806ef78771fa2370914",
    },
    "libunistring2": {
        "version": "0.9.10-4", "path": "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
        "bytes": 372448, "sha256": "53ff395ea4d8cf17c52155a452a0dc15af0ee2fa5cb3b0085b9c7335de8d5f7f",
    },
    "libuuid1": {
        "version": "2.36.1-8+deb11u2", "path": "pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
        "bytes": 83444, "sha256": "2b3df73a725c3fe4ec8565ec04124e556122370fc63fd7886f7dfa25092df0ba",
    },
    "libvulkan1": {
        "version": "1.2.162.0-1", "path": "pool/main/v/vulkan-loader/libvulkan1_1.2.162.0-1_arm64.deb",
        "bytes": 95688, "sha256": "303d48229ccab57342ad9cc36174429ee7b8b0cdb6e6e292b87ce3415fe5d65a",
    },
    "libwebp6": {
        "version": "0.6.1-2.1+deb11u2", "path": "pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
        "bytes": 243732, "sha256": "edeb260e528fecae77457a63a468e55837a98079fdd7f1e20e9813c358f8c755",
    },
    "libwebpmux3": {
        "version": "0.6.1-2.1+deb11u2", "path": "pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
        "bytes": 96732, "sha256": "d51a27de565b736ba5a4a443399beb692d5aaf0c488b7f014c94f5e5c7f5bf31",
    },
    "libwmf0.2-7": {
        "version": "0.2.8.4-17", "path": "pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
        "bytes": 152548, "sha256": "e8be6ca66a85baefee99226ee71c53a588b83d535054ed7fffbcf8f5e2f522d2",
    },
    "libx11-6": {
        "version": "2:1.7.2-1+deb11u2", "path": "pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
        "bytes": 743576, "sha256": "1ddb1a4d3dbdaeac8fd8d0009a27e6453b15d97362fdd1d3efb1d5f577364f30",
    },
    "libx11-data": {
        "version": "2:1.7.2-1+deb11u2", "path": "pool/main/libx/libx11/libx11-data_1.7.2-1+deb11u2_all.deb",
        "bytes": 310852, "sha256": "9db24e1e7ed3cd738b503e7df5c1b9b52b1eadcb55019cd63b1409e578565d29",
    },
    "libx11-xcb1": {
        "version": "2:1.7.2-1+deb11u2", "path": "pool/main/libx/libx11/libx11-xcb1_1.7.2-1+deb11u2_arm64.deb",
        "bytes": 203520, "sha256": "b1ec49c5d32288c295ac1b4b1ad4a3ab711a2926303c709972daf4271492d092",
    },
    "libxau6": {
        "version": "1:1.0.9-1", "path": "pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
        "bytes": 19696, "sha256": "36c2bf400641a80521093771dc2562c903df4065f9eb03add50d90564337ea6c",
    },
    "libxcb-dri2-0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-dri2-0_1.14-3_arm64.deb",
        "bytes": 102760, "sha256": "b99d1f4909d0a3fe85dfba6524fb0a8c4d08703366ed99f034417684e91ded5b",
    },
    "libxcb-dri3-0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-dri3-0_1.14-3_arm64.deb",
        "bytes": 102436, "sha256": "9a6dc75fd8e9fe720f62f99cfebef0cbe51cf2909aa5e777254cb6a3ddf47f6f",
    },
    "libxcb-glx0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-glx0_1.14-3_arm64.deb",
        "bytes": 118108, "sha256": "754902f3399fd5c9c851dbf150306f537acab7152b9f32206a7910b7c3f353e1",
    },
    "libxcb-present0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-present0_1.14-3_arm64.deb",
        "bytes": 101352, "sha256": "9e84b49e46833fd3fb366b04d19c652a0e8d2ebe3d40f19f9b530763ba2f7b88",
    },
    "libxcb-render0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-render0_1.14-3_arm64.deb",
        "bytes": 110768, "sha256": "e794ba2657c5f21dcca327343b41b1997a150b6ac27977970404d60f471be48a",
    },
    "libxcb-shm0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-shm0_1.14-3_arm64.deb",
        "bytes": 101496, "sha256": "e7f59fc41744fe6b8b9ba97b262a051621173689e2a3e5ebb26dc253c9bdc48b",
    },
    "libxcb-sync1": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-sync1_1.14-3_arm64.deb",
        "bytes": 104772, "sha256": "ba70a2194fa7875f1a3ef6fb31bdd4cca5ca970926e3201994a166c5026ce442",
    },
    "libxcb-xfixes0": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb-xfixes0_1.14-3_arm64.deb",
        "bytes": 105156, "sha256": "8185fca98fda89fc5a020b9a8cd92b093929830a29cf92e6a1eba04bd88bcf5f",
    },
    "libxcb1": {
        "version": "1.14-3", "path": "pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
        "bytes": 138164, "sha256": "48f82b65c93adb7af7757961fdd2730928316459f008d767b7104a56bc20a8f1",
    },
    "libxdamage1": {
        "version": "1:1.1.5-2", "path": "pool/main/libx/libxdamage/libxdamage1_1.1.5-2_arm64.deb",
        "bytes": 15664, "sha256": "696cb56f414e7c0ea9a3bcbcb63b07f6ed8e980023c1b35006d5c1dc0d0213ed",
    },
    "libxdmcp6": {
        "version": "1:1.1.2-3", "path": "pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
        "bytes": 25358, "sha256": "e92569ac33247261aa09adfadc34ced3994ac301cf8b58de415a2d5dbf15ccfc",
    },
    "libxext6": {
        "version": "2:1.3.3-1.1", "path": "pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
        "bytes": 51620, "sha256": "57237ecf54662372e206b154c0ab6096e05955e048552575b45d3ad14a6ff6e5",
    },
    "libxfixes3": {
        "version": "1:5.0.3-2", "path": "pool/main/libx/libxfixes/libxfixes3_5.0.3-2_arm64.deb",
        "bytes": 22068, "sha256": "eb70f12af1d13e1632ee29ddf103617af00a078faf6c3a2531ab3d01b395606b",
    },
    "libxml2": {
        "version": "2.9.10+dfsg-6.7+deb11u4", "path": "pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
        "bytes": 629464, "sha256": "ccd9f449fa88827258bd51eeb8d5f6f33719df290f157c2b0be3c527a6ee45aa",
    },
    "libxpm4": {
        "version": "1:3.5.12-1.1+deb11u1", "path": "pool/main/libx/libxpm/libxpm4_3.5.12-1.1+deb11u1_arm64.deb",
        "bytes": 47416, "sha256": "83ba23ecaaf3f7b700f1ec2c1e349b5a63f3c8cdceb43cc78eb353e16051427d",
    },
    "libxrender1": {
        "version": "1:0.9.10-1", "path": "pool/main/libx/libxrender/libxrender1_0.9.10-1_arm64.deb",
        "bytes": 30440, "sha256": "fcae69900b599e7b31b31eafa203a184e00376ade1d2f74f9b3d7b24991573a0",
    },
    "libxshmfence1": {
        "version": "1.3-1", "path": "pool/main/libx/libxshmfence/libxshmfence1_1.3-1_arm64.deb",
        "bytes": 8712, "sha256": "fa2edaae6902681ecd02534dcdf8389ac48714d3385d572cc17747160957acc8",
    },
    "libxxf86vm1": {
        "version": "1:1.1.4-1+b2", "path": "pool/main/libx/libxxf86vm/libxxf86vm1_1.1.4-1+b2_arm64.deb",
        "bytes": 20062, "sha256": "8a4826772ac480804d6b8d776a4130d95260c036b9b218de4c8a0f07eb9c5bba",
    },
    "libz3-4": {
        "version": "4.8.10-1", "path": "pool/main/z/z3/libz3-4_4.8.10-1_arm64.deb",
        "bytes": 6116964, "sha256": "ae1ea58ecfdd4b5ec53d734e60ac2df37fddb11888b7730a19335f1a9b09f489",
    },
    "libzstd1": {
        "version": "1.4.8+dfsg-2.1", "path": "pool/main/libz/libzstd/libzstd1_1.4.8+dfsg-2.1_arm64.deb",
        "bytes": 288592, "sha256": "dd01659c6c122f983a3369a04ede63539f666585d52a03f8aa2c27b307e547e0",
    },
    "octave": {
        "version": "6.2.0-1", "path": "pool/main/o/octave/octave_6.2.0-1_arm64.deb",
        "bytes": 2165384, "sha256": "816f0263f9f77ffc269911b91aa0105c49b60b71823fa1e2d168760c64218e5e",
    },
    "octave-common": {
        "version": "6.2.0-1", "path": "pool/main/o/octave/octave-common_6.2.0-1_all.deb",
        "bytes": 5701764, "sha256": "4fc1b7b825ca3522f629e759c2f185ba20329b7eea1843f057cc6e74e2af9a1e",
    },
    "perl-base": {
        "version": "5.32.1-4+deb11u3", "path": "pool/main/p/perl/perl-base_5.32.1-4+deb11u3_arm64.deb",
        "bytes": 1497008, "sha256": "53e09d9594692c462f33d4e9394bff60f95fe74b70402772dc7396a5829b76e5",
    },
    "readline-common": {
        "version": "8.1-1", "path": "pool/main/r/readline/readline-common_8.1-1_all.deb",
        "bytes": 73736, "sha256": "3f947176ef949f93e4ad5d76c067d33fa97cf90b62ee0748acb4f5f64790edc8",
    },
    "sensible-utils": {
        "version": "0.0.14", "path": "pool/main/s/sensible-utils/sensible-utils_0.0.14_all.deb",
        "bytes": 14804, "sha256": "b9a447dc4ec8714196b037e20a2209e62cd669f5450222952f259bda4416b71f",
    },
    "tar": {
        "version": "1.34+dfsg-1+deb11u1", "path": "pool/main/t/tar/tar_1.34+dfsg-1+deb11u1_arm64.deb",
        "bytes": 830192, "sha256": "0f94aac4e6d25e07ed23b7fc3ed06e69074c95276d82caae7fc7b207fd714e39",
    },
    "ucf": {
        "version": "3.0043", "path": "pool/main/u/ucf/ucf_3.0043_all.deb",
        "bytes": 73996, "sha256": "ebef6bcd777b5c0cc2699926f2159db08433aed07c50cb321fd828b28c5e8d53",
    },
    "zlib1g": {
        "version": "1:1.2.11.dfsg-2+deb11u2", "path": "pool/main/z/zlib/zlib1g_1.2.11.dfsg-2+deb11u2_arm64.deb",
        "bytes": 88168, "sha256": "e3963985d1a020d67ffd4180e6f9c4b5c600b515f0c9d8fda513d7a0e48e63a1",
    },
}

# 一个文件都不取的包（不下载、不进闭包）和原因。
NEVER = {
    "libgl1-mesa-dri": "Mesa 的显卡驱动（装好 694 MB）：命令行算数用不上，用户定了不要",
    "libllvm11": "Mesa 的编译器（74 MB）",
    "libz3-4": "Mesa 的依赖（21 MB）",
    "gnuplot-nox": "画图：用户定了 Octave 只算不画图，画图交给 Python",
    "gnuplot-data": "gnuplot 的数据文件",
}
# BLAS / LAPACK 两种配法（文件头的「BLAS / LAPACK」）。当前模式之外的包不下载、不进闭包。
BLAS_SETS = {
    "reference": ("libblas3", "liblapack3"),
    "openblas": ("libopenblas0-pthread",),
}
# Octave 自己的三个包排在清单最前面，其余按包名。
HEAD = ("octave", "octave-common", "liboctave8")

# .oct 模块（文件头的「.oct 模块」）。数值计算常用的三条闭包，默认带（--without-extra 关掉）：
#   packages  这条闭包要补的包（Debian 的 Recommends，不在 octave-cli 的 Depends 闭包里；它们其余的依赖原闭包里就有）。
#   modules   靠它们才闭得上的 .oct（octave 主包 OCT_DIR_IN_DEB 下的文件名）。
#   functions 拿回来的 Octave 函数：按 6.2.0 的 .m 脚本查过谁调谁（直接调模块函数的、再往上用这些的）。
# 值都钉在 PACKAGES 里，取自同一份 Packages 索引。
EXTRA = (
    {"name": "glpk", "packages": ("libglpk40", "libltdl7"), "modules": ("__glpk__.oct",),
     "functions": "glpk（线性规划、整数规划；qp 有一处分支也走它）。Octave 6.2 自己没有 linprog，那是 optim 包里的，这里装不了"},
    {"name": "qhull", "packages": ("libqhull8.0",), "modules": ("__delaunayn__.oct", "__voronoi__.oct", "convhulln.oct"),
     "functions": "convhull、convhulln、delaunay、delaunayn、voronoi、voronoin、tsearchn、dsearchn、griddata、griddata3、griddatan"
                  "（凸包、Delaunay 三角化、Voronoi 图、散点插值）"},
    {"name": "sundials", "packages": ("libsundials-ida4", "libsundials-sunlinsol2", "libsundials-sunmatrix2", "libklu1", "libbtf1"),
     "modules": ("__ode15__.oct",), "functions": "ode15s、ode15i、decic（刚性常微分方程）"},
)
EXTRA_PACKAGES = {name for group in EXTRA for name in group["packages"]}
# 故意不带的 .oct 和原因：它们的包不在清单里，闭包自然闭不上。
LEFT_OUT = {
    "__init_fltk__.oct": "FLTK 界面工具包（libfltk1.3、libfltk-gl1.3）：手机上不画图、没有窗口系统",
    "__fltk_uigetfile__.oct": "FLTK 界面工具包（同上）：图形界面的文件对话框",
    "audiodevinfo.oct": "音频设备（libportaudio2，还要 alsa / jack）：audiodevinfo、audioplayer、audiorecorder 在手机上用不上",
    "audioread.oct": "读写音频文件（libsndfile1，还要 flac / ogg / vorbis / opus）：audioread / audiowrite / audioinfo 用不上",
}

ARCH = "aarch64"
OCTAVE_VERSION = "6.2.0"
OCTAVE_HOST = "aarch64-unknown-linux-gnu"
# Octave 编在 liboctinterp 里的模块目录：OCTAVE_EXEC_HOME 下面的（文件头的「.oct 放哪儿」）。
OCT_DIR = f"lib/{ARCH}-linux-gnu/octave/{OCTAVE_VERSION}/oct/{OCTAVE_HOST}"
# 包里对应的位置（octave 主包）。
OCT_DIR_IN_DEB = "usr/" + OCT_DIR
ENTRY_IN_DEB = "usr/bin/octave-cli"

# 非 ELF 的运行时数据：不是加载器要的，是 Octave 跑起来要读的。subtree / dest / exclude 和 extractDebPick 的规则同一个意思
# （exclude 是 glob，按子树里的相对路径比：* 不跨目录、** 跨目录）。
DATA_RULES = [
    # Octave 的 1005 个 .m 脚本，和 startup 下的 octaverc / inputrc（每次启动都读）。调研文档写的「1267 个 .m」是整个
    # octave-common 包里的 .m 数：另外 261 个在 etc/tests/ 的测试夹具里，1 个是 Debian 放在 site/m 的 missing handler。
    {"package": "octave-common", "subtree": "usr/share/octave/6.2.0/m", "dest": "share/octave/6.2.0/m"},
    # etc：built-in-docstrings（help / lookfor 查内建函数的说明要它，缺了报「failed to open docstrings file」）、CITATION / NEWS
    # （citation / news 命令）、macros.texi、profiler 的模板。不带 doc-cache（1.98 MB，lookfor 没有它照样能用，只是现搜）、
    # default-qt-settings（图形界面的）、tests/（Octave 自己的回归测试，2.1 MB）。
    {"package": "octave-common", "subtree": "usr/share/octave/6.2.0/etc", "dest": "share/octave/6.2.0/etc",
     "exclude": ["doc-cache", "default-qt-settings", "tests/**"]},
]
GM_CONFIG_RULES = [
    {"package": "libgraphicsmagick-q16-3", "subtree": "usr/share/GraphicsMagick-1.4/config", "dest": "share/GraphicsMagick-1.4/config"},
    {"package": "libgraphicsmagick-q16-3", "subtree": "usr/lib/GraphicsMagick-1.4/config", "dest": "share/GraphicsMagick-1.4/config"},
]
# 自己不带 copyright 的运行库（Debian 把它们的 doc 目录链到 gcc-10-base）：许可全文在 gcc-10-base 的 copyright 里，取那一份。
LICENSE_FROM = {"libgfortran5": "gcc-10-base", "libgomp1": "gcc-10-base"}
# 许可全文（文件头的「许可全文」）：Octave 的 copyright 只引用 /usr/share/common-licenses/GPL-3，全文在 base-files 里。
# 只取这一个文件；base-files 自己的程序文件一个不带，所以也不用它的 copyright（和 curl 那条一样的取法）。
LICENSE_TEXTS = [
    {"package": "base-files", "exact": "usr/share/common-licenses/GPL-3", "dest": "LICENSES/GPL-3", "mode": 0o644},
]
LICENSE_EXEMPT = {"base-files"}

# 附件 engine/cli/octave-support/（文件头的「附件」）：这个生成器一并产出，装的时候由安装器的 copySupport 原样叠进工具目录
# （清单条目写 support: "octave-support"）。全是 0644 的普通文件，没有软链、没有可执行文件。
SUPPORT_NAME = "octave-support"
SUPPORT_DIR = ROOT / "engine" / "cli" / SUPPORT_NAME
JDK_SUPPORT = ROOT / "engine" / "cli" / "jdk-support"
# 工具目录里的 PKG_ADD（模块目录下，Octave 每次启动都执行它）和它在 octave 包里的原件。
OCT_PKG_ADD = OCT_DIR + "/PKG_ADD"
OCT_PKG_ADD_IN_DEB = OCT_DIR_IN_DEB + "/PKG_ADD"
# 原装 PKG_ADD 里启动时去探 gnuplot 的那一行（逐字就是这一句）：去掉。
GNUPLOT_PROBE = 'if (__have_gnuplot__ ()) register_graphics_toolkit ("gnuplot"); endif'
# 原装 PKG_ADD 里 autoload 行的写法；写法变了裁剪规则要跟着改，所以对不上就报错、不放过去。
AUTOLOAD_LINE = re.compile(r'^autoload \("([^"]+)", "([^"]+)"\);$')
# 这一行留着：autoload 只登记、不加载，而且 __init_gnuplot__.oct 是带了的。
GNUPLOT_AUTOLOAD = ("__have_gnuplot__", "__init_gnuplot__.oct")
# C.UTF-8 的 locale 数据：原样拷 engine/cli/jdk-support/locale/C.UTF-8/ 里的那 12 个（同一份 Debian 11 libc-bin 的数据）。
LOCALE_FILES = 12
LOCALE_REL = "locale/C.UTF-8"

DEST_PREFIXES = ("bin/", "lib/", "share/", "LICENSES/")
LIB_PREFIXES = ("lib/", "usr/lib/")

# ── ELF（只读字节，不执行）────────────────────────────────────────────────────────────────────────────────────────

ELF_MAGIC = b"\x7fELF"
EM_AARCH64 = 183
ET_DYN, ET_EXEC = 3, 2
PT_LOAD, PT_DYNAMIC, PT_INTERP = 1, 2, 3
SHT_DYNSYM = 11
DT_NEEDED, DT_HASH, DT_STRTAB, DT_SYMTAB = 1, 4, 5, 6
DT_SONAME, DT_RPATH, DT_RUNPATH = 14, 15, 29
DT_GNU_HASH = 0x6FFFFEF5
DT_VERSYM = 0x6FFFFFF0
DT_VERDEF, DT_VERDEFNUM, DT_VERNEED, DT_VERNEEDNUM = 0x6FFFFFFC, 0x6FFFFFFD, 0x6FFFFFFE, 0x6FFFFFFF
STB_GLOBAL, STB_WEAK = 1, 2
STV_INTERNAL, STV_HIDDEN = 1, 2
SHN_UNDEF = 0
LOADER_SONAME = "ld-linux-aarch64.so.1"
# engine/glibc/ 里加载器的文件名（manifest.json 的键）；它的 SONAME 就是上面那个名字。
LOADER_FILE = "ld-2.31.so"
# 允许找不到定义的弱引用（见 build_plan 里「装好之后的样子」那一段）。
OPTIONAL_WEAK = re.compile(r"^(_ITM_(de)?registerTMCloneTable|__gmon_start__|_Jv_RegisterClasses|__cxa_finalize"
                           r"|__pthread_key_create|pthread_[a-z_]+)$")
INTERP = "/lib/ld-linux-aarch64.so.1"
PAGE_16K = 16 * 1024
MAX_SYMBOLS = 5_000_000


def log(text=""):
    print(text, flush=True)


def fail(text):
    raise SystemExit(f"出错：{text}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def mb(size):
    return f"{size / 1048576:.1f} MB"


class Elf(object):
    """ELF64 小端文件的动态信息：NEEDED、SONAME、RPATH / RUNPATH、符号版本的需求和定义、定义了的 / 引用到的符号。"""

    def __init__(self, data):
        u16 = lambda at: int.from_bytes(data[at:at + 2], "little")
        u32 = lambda at: int.from_bytes(data[at:at + 4], "little")
        u64 = lambda at: int.from_bytes(data[at:at + 8], "little")
        s64 = lambda at: int.from_bytes(data[at:at + 8], "little", signed=True)
        self.type, self.machine = u16(0x10), u16(0x12)
        phoff, phentsize, phnum = u64(0x20), u16(0x36), u16(0x38)
        shoff, shentsize, shnum = u64(0x40), u16(0x58), u16(0x60)
        loads, dynamic, self.interp = [], None, None
        for index in range(phnum):
            at = phoff + index * phentsize
            kind = u32(at)
            offset, vaddr, filesz = u64(at + 8), u64(at + 16), u64(at + 32)
            if kind == PT_LOAD:
                loads.append((offset, vaddr, filesz, u64(at + 48)))
            elif kind == PT_DYNAMIC:
                dynamic = (offset, offset + filesz)
            elif kind == PT_INTERP:
                self.interp = data[offset:offset + filesz].rstrip(b"\0").decode("utf-8", "replace")
        self.align = min((load[3] for load in loads), default=0)

        def offset(vaddr):
            """虚拟地址 -> 文件偏移（按 PT_LOAD 段）；不在任何一段里返回 None。"""
            for load_offset, base, filesz, _align in loads:
                if base <= vaddr < base + filesz:
                    return load_offset + vaddr - base
            return None

        entries = []
        if dynamic:
            at, end = dynamic
            while at + 16 <= end:
                tag, value = s64(at), u64(at + 8)
                if tag == 0:
                    break
                entries.append((tag, value))
                at += 16

        def value(tag):
            return next((item for item_tag, item in entries if item_tag == tag), None)

        def at(tag):
            """动态项指向的文件偏移；没有这一项、或者指到文件外面，返回 None。"""
            given = value(tag)
            return offset(given) if given is not None else None

        strtab = at(DT_STRTAB)

        def text(index):
            if strtab is None or index is None:
                return None
            start = strtab + index
            stop = data.find(b"\0", start)
            return data[start:stop if stop >= 0 else start].decode("utf-8", "replace")

        self.needed = [text(item) for tag, item in entries if tag == DT_NEEDED]
        self.soname = text(value(DT_SONAME))
        self.rpath = [text(item) for tag, item in entries if tag == DT_RPATH]
        self.runpath = [text(item) for tag, item in entries if tag == DT_RUNPATH]

        # 动态符号表的条数：先看节头里的 .dynsym；没有节头的（strip 得干净的）按哈希表算
        # （DT_HASH 的第二个字就是符号数；GNU 哈希要把每个桶走到链尾，取最大的下标）。
        symtab = value(DT_SYMTAB)
        symtab_offset = offset(symtab) if symtab is not None else None
        count = 0
        if symtab_offset is not None:
            for index in range(shnum):
                section = shoff + index * shentsize
                if u32(section + 4) == SHT_DYNSYM and u64(section + 24) == symtab_offset:
                    count = u64(section + 32) // 24
            if not count and at(DT_HASH) is not None:
                count = u32(at(DT_HASH) + 4)
            if not count and at(DT_GNU_HASH) is not None:
                table = at(DT_GNU_HASH)
                buckets, first = u32(table), u32(table + 4)
                bucket_at = table + 16 + 8 * u32(table + 8)
                chain_at = bucket_at + 4 * buckets
                for index in range(buckets):
                    symbol = u32(bucket_at + 4 * index)
                    if symbol < first:
                        continue
                    while not u32(chain_at + 4 * (symbol - first)) & 1:
                        symbol += 1
                        if symbol - first > MAX_SYMBOLS:
                            fail("GNU 哈希表坏了（链没有尽头）")
                    count = max(count, symbol + 1)
        if count > MAX_SYMBOLS:
            fail(f"动态符号表大得离谱（{count} 条），多半是解析错了")
        self.symbols = []
        if symtab_offset is not None:
            for index in range(count):
                item = symtab_offset + 24 * index
                # st_info：高 4 位是绑定（0 本地、1 全局、2 弱），低 4 位是类型。
                self.symbols.append((text(u32(item)), data[item + 4] >> 4, data[item + 5] & 3, u16(item + 6)))

        self.versym = None
        if at(DT_VERSYM) is not None and self.symbols:
            table = at(DT_VERSYM)
            self.versym = [u16(table + 2 * index) for index in range(len(self.symbols))]

        # 符号版本需求 verneed：[(库名, 版本名, 版本下标)]；定义 verdef：[(版本名, 版本下标)]。
        self.verneed = []
        if at(DT_VERNEED) is not None:
            table = at(DT_VERNEED)
            for _index in range(value(DT_VERNEEDNUM) or 0):
                aux = table + u32(table + 8)
                library = text(u32(table + 4))
                for _aux in range(u16(table + 2)):
                    self.verneed.append((library, text(u32(aux + 8)), u16(aux + 6) & 0x7FFF))
                    if not u32(aux + 12):
                        break
                    aux += u32(aux + 12)
                if not u32(table + 12):
                    break
                table += u32(table + 12)
        self.verdef = []
        if at(DT_VERDEF) is not None:
            table = at(DT_VERDEF)
            for _index in range(value(DT_VERDEFNUM) or 0):
                self.verdef.append((text(u32(table + u32(table + 12))), u16(table + 4) & 0x7FFF))
                if not u32(table + 16):
                    break
                table += u32(table + 16)
        self.need_map = {index: (library, name) for library, name, index in self.verneed}
        self.def_map = {index: name for name, index in self.verdef}

        # 对外的定义：{符号名: {版本下标}}（下标 1 = 基础版本 / 不带版本；本地绑定和隐藏的不算）。
        # 引用：[(符号名, 绑定, 版本下标)]（下标 0 / 1 = 不带版本）。
        self.defined = {}
        self.undefined = []
        for index, (name, bind, visibility, shndx) in enumerate(self.symbols):
            if not name:
                continue
            # 没有符号版本表的（libicudata 这种纯数据的库）：所有定义都算不带版本。
            version = (self.versym[index] & 0x7FFF) if self.versym is not None else 1
            if shndx == SHN_UNDEF:
                if bind != STB_GLOBAL and bind != STB_WEAK:
                    continue
                self.undefined.append((name, bind, version))
            elif bind in (STB_GLOBAL, STB_WEAK) and visibility not in (STV_INTERNAL, STV_HIDDEN):
                self.defined.setdefault(name, set()).add(version)


def elf_of(data):
    """是 ELF64 小端就解析；不是（或者连程序头都没有）返回 None。"""
    if len(data) < 64 or data[:4] != ELF_MAGIC or data[4] != 2 or data[5] != 1:
        return None
    return Elf(data)


# ── 取包 ───────────────────────────────────────────────────────────────────────────────────────────────────────

def urls_for(path):
    """一个包的一组来源：三个国内镜像在前、归档站兜底在后（顺序就是清单里的顺序）。"""
    return [base + path for base in BASES]


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-octave-packages"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


def obtain(name, allow_download):
    """拿到一个包的字节：缓存 -> 下载（下完存进缓存）。每一步都核字节数和 sha256。--check 不下载，缺了、对不上直接报错。"""
    info = PACKAGES[name]
    filename = info["path"].rsplit("/", 1)[1]
    path = CACHE / filename
    if path.is_file():
        data = path.read_bytes()
        if len(data) == info["bytes"] and sha256(data) == info["sha256"]:
            return data
        if not allow_download:
            fail(f"缓存里的 {path} 和清单对不上（删掉它，再不带 --check 跑一次重新下）")
        log(f"  缓存里的 {filename} 和清单对不上，重新下载")
    elif not allow_download:
        fail(f"缓存里没有 {filename}（{CACHE}）：先不带 --check 跑一次把它下下来")
    problems = []
    for url in urls_for(info["path"]):
        try:
            log(f"  下载 {url}")
            data = download(url)
        except Exception as error:  # noqa: BLE001 —— 换下一个地址，最后一起报
            problems.append(f"{url}: {error}")
            continue
        if len(data) != info["bytes"] or sha256(data) != info["sha256"]:
            problems.append(f"{url}: 下回来的字节和清单对不上（{len(data)} 字节，sha256 {sha256(data)[:16]}）")
            continue
        CACHE.mkdir(parents=True, exist_ok=True)
        temporary = CACHE / f".{filename}.part-{os.getpid()}"
        temporary.write_bytes(data)
        os.replace(temporary, path)
        return data
    fail(f"{name} 没下下来：\n  " + "\n  ".join(problems))


# ── .deb（ar 归档）─────────────────────────────────────────────────────────────────────────────────────────────

def sanitize_path(raw):
    """归档里的路径：不许绝对路径、空字节、.. 组件；去掉开头的 ./（和 extractDebPick 的 sanitizeEntryPath + normalize 一个规矩）。"""
    if "\0" in raw:
        fail("归档里有带空字节的路径名")
    unified = raw.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
        fail(f"归档里有绝对路径：{raw}")
    if ".." in [part for part in unified.split("/") if part]:
        fail(f"归档里有带 .. 的路径：{raw}")
    return "/".join(part for part in unified.split("/") if part not in ("", "."))


class Entry(object):
    __slots__ = ("kind", "link", "size", "mode")

    def __init__(self, kind, link, size, mode):
        self.kind, self.link, self.size, self.mode = kind, link, size, mode


def in_lib_dir(path):
    return path.startswith(LIB_PREFIXES) and ".so" in posixpath.basename(path)


def deb_body(data, name):
    """把 .deb（ar 归档）里的 data.tar.* 解开压缩后的字节读出来。只在内存里，不解到磁盘。"""
    if data[:8] != b"!<arch>\n":
        fail(f"{name} 不是 ar 归档")
    offset, body, member = 8, None, None
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        if header[58:60] != b"`\n":
            fail(f"{name} 的 ar 头坏了")
        if not header[48:58].strip().isdigit():
            fail(f"{name} 的 ar 头里成员大小不是数字")
        size = int(header[48:58].decode("ascii").strip())
        field = header[:16].decode("ascii").strip().rstrip("/")
        if field.startswith("data.tar"):
            body, member = data[offset + 60:offset + 60 + size], field
        offset += 60 + size + (size % 2)
    if body is None:
        fail(f"{name} 里没有 data.tar")
    if member.endswith(".xz"):
        return lzma.decompress(body)
    if member.endswith(".gz"):
        import gzip
        return gzip.decompress(body)
    fail(f"{name} 的 data.tar 用的是不认识的压缩（{member}）")


class Deb(object):
    """一个 .deb：包里的文件表（路径 -> 类型 / 链接目标 / 字节数 / 权限）和 ELF 文件的动态信息。只在内存里打开，不解到磁盘。"""

    def __init__(self, name, allow_download):
        self.name = name
        data = obtain(name, allow_download)
        self.path = CACHE / PACKAGES[name]["path"].rsplit("/", 1)[1]
        self.entries = {}
        self.elves = {}
        with tarfile.open(fileobj=io.BytesIO(deb_body(data, name)), mode="r:") as tar:
            while True:
                item = tar.next()
                if item is None:
                    break
                path = sanitize_path(item.name)
                if item.isdir():
                    kind = "d"
                elif item.issym():
                    kind = "l"
                elif item.islnk():
                    kind = "h"
                elif item.isreg():
                    kind = "f"
                else:
                    fail(f"{name} 里有解包器不认的条目：{path}（类型 {item.type!r}）")
                self.entries[path] = Entry(kind, item.linkname if kind in ("l", "h") else "", item.size, item.mode)
                if kind == "f" and (in_lib_dir(path) or item.mode & 0o111 or path.endswith(".oct")):
                    handle = tar.extractfile(item)
                    head = handle.read(4)
                    if head == ELF_MAGIC:
                        elf = elf_of(head + handle.read())
                        if elf is not None:
                            self.elves[path] = elf

    def read(self, path):
        """读包里一个普通文件的原字节（缓存里那份校验值已经核过；重新打开一次，只在内存里解）。"""
        entry = self.entries.get(path)
        if entry is None or entry.kind != "f":
            fail(f"{self.name} 包里没有普通文件 {path}")
        with tarfile.open(fileobj=io.BytesIO(deb_body(self.path.read_bytes(), self.name)), mode="r:") as tar:
            while True:
                item = tar.next()
                if item is None:
                    break
                if item.isreg() and sanitize_path(item.name) == path:
                    return tar.extractfile(item).read()
        fail(f"{self.name} 包里读不到 {path}")

    def resolve(self, path):
        """在包内跟着软链 / 硬链找真文件，返回它的路径。目标是绝对路径、或者逃出包外的，不跟（返回 None）。"""
        seen = 0
        while path in self.entries and self.entries[path].kind in ("l", "h"):
            target = self.entries[path].link
            if "\0" in target:
                return None
            unified = target.replace("\\", "/")
            if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
                return None
            if self.entries[path].kind == "h":
                candidate = posixpath.normpath("/" + unified).lstrip("/")
            else:
                candidate = posixpath.normpath(posixpath.join(posixpath.dirname(path), unified))
            if candidate == ".." or candidate.startswith("../"):
                return None
            path = candidate
            seen += 1
            if seen > 64:
                return None
        entry = self.entries.get(path)
        return path if entry is not None and entry.kind == "f" else None


# ── App 自带的 glibc ────────────────────────────────────────────────────────────────────────────────────────────

def load_glibc():
    """engine/glibc/ 里的运行库：{库名: 字节}。逐个和 manifest.json 的 sha256 对——下面要按它核符号版本，不能是被换过的。"""
    if not GLIBC_MANIFEST.is_file():
        fail(f"找不到 {GLIBC_MANIFEST}（App 自带的 glibc 运行库）")
    manifest = json.loads(GLIBC_MANIFEST.read_text(encoding="utf-8"))
    have = {}
    for name in sorted(manifest):
        path = GLIBC_DIR / name
        if not path.is_file():
            fail(f"{GLIBC_DIR} 里缺 {name}（manifest.json 里有它）")
        data = path.read_bytes()
        if sha256(data) != manifest[name]:
            fail(f"{path} 和 manifest.json 里的 sha256 对不上（被换过？）")
        have[name] = data
    return have


# ── 闭包 ───────────────────────────────────────────────────────────────────────────────────────────────────────

def glob_regex(pattern):
    """和 tar.mjs 的 globToRegExp 同一个算法（* 不跨目录、** 跨目录、? 一个字符，整段匹配）。"""
    source, index = "^", 0
    while index < len(pattern):
        char = pattern[index]
        if char == "*":
            double = index + 1 < len(pattern) and pattern[index + 1] == "*"
            while index + 1 < len(pattern) and pattern[index + 1] == "*":
                index += 1
            if double and index + 1 < len(pattern) and pattern[index + 1] == "/":
                source += "(?:.*/)?"
                index += 1
            else:
                source += ".*" if double else "[^/]*"
        elif char == "?":
            source += "[^/]"
        else:
            source += re.escape(char)
        index += 1
    return re.compile(source + "$")


def inside(subtree, path):
    return path == subtree or path.startswith(subtree + "/")


def order_key(name):
    return (HEAD.index(name) if name in HEAD else len(HEAD), name)


def line_ranges(numbers):
    """[1, 2, 44] -> "第 1、2、44 行"；[4, 5, 6, 8] -> "第 4–6、8 行"；空的 -> "无"。"""
    ranges = []
    for number in sorted(numbers):
        if ranges and number == ranges[-1][1] + 1:
            ranges[-1][1] = number
        else:
            ranges.append([number, number])
    if not ranges:
        return "无"
    return "第 " + "、".join(f"{start}" if start == end else f"{start}–{end}" for start, end in ranges) + " 行"


def build_support(octave, modules):
    """生成附件 engine/cli/octave-support/ 的全部内容：裁过的 PKG_ADD、C.UTF-8 的 locale 数据、SOURCES.txt。
    返回 {files: {相对路径: 字节}, pkg_add: {...}, locale: [...]}，头部注释和摘要里的数字也从这里出。"""
    present = sorted(posixpath.basename(item["path"]) for item in modules)

    # ── PKG_ADD：逐行照抄原件，只去掉两类行 ──
    original = octave.read(OCT_PKG_ADD_IN_DEB)
    lines = original.decode("utf-8").splitlines(keepends=True)
    kept, removed, autoloads = [], [], []
    for number, line in enumerate(lines, 1):
        body = line.strip()
        if body == GNUPLOT_PROBE:
            removed.append({"line": number, "text": body, "why": "gnuplot", "target": "", "name": ""})
            continue
        if body.startswith("autoload"):
            match = AUTOLOAD_LINE.match(body)
            if match is None:
                fail(f'octave 包里 PKG_ADD 的第 {number} 行的 autoload 不是「autoload ("名", "文件");」这个写法：{body}'
                     "——原装文件变了，裁剪规则要跟着改")
            if match.group(2) not in present:
                removed.append({"line": number, "text": body, "why": "missing", "target": match.group(2), "name": match.group(1)})
                continue
            autoloads.append({"line": number, "name": match.group(1), "target": match.group(2)})
        kept.append((number, line))
    trimmed = "".join(line for _number, line in kept).encode("utf-8")

    # 核对：按裁过的字节重新读一遍，不看上面过程里的变量。
    text = trimmed.decode("utf-8")
    if len([item for item in removed if item["why"] == "gnuplot"]) != 1:
        fail(f"octave 包里的 PKG_ADD 里「{GNUPLOT_PROBE}」应当正好一行：原装文件变了，裁剪规则要跟着改")
    if not any((item["name"], item["target"]) == GNUPLOT_AUTOLOAD for item in autoloads):
        fail(f"octave 包里的 PKG_ADD 里没有 autoload (\"{GNUPLOT_AUTOLOAD[0]}\", \"{GNUPLOT_AUTOLOAD[1]}\"); 这一行，或者它的目标没带")
    if GNUPLOT_PROBE in text or "__have_gnuplot__ ()" in text:
        fail("裁过的 PKG_ADD 里还有启动时调用 __have_gnuplot__ 的行")
    for name in re.findall(r"[\w+.-]+\.oct\b", text):
        if name not in present:
            fail(f"裁过的 PKG_ADD 里还引用着没带的模块 {name}（装好的模块目录里没有它）")

    # ── locale/C.UTF-8/：原样拷外置 JDK 附件里的那 12 个 ──
    locale_dir = JDK_SUPPORT / LOCALE_REL
    sources_text = JDK_SUPPORT / "SOURCES.txt"
    if not locale_dir.is_dir() or not sources_text.is_file():
        fail(f"找不到 {locale_dir}（外置 JDK 的附件）：C.UTF-8 的 locale 数据从那里原样拷")
    # 那边 SOURCES.txt 里记的每个文件的 sha256：「  <sha256>  <名字>」这样的行；这里按名字查。
    documented = {name: digest for digest, name in
                  re.findall(r"^\s+([0-9a-f]{64})\s+(\S+)\s*$", sources_text.read_text(encoding="utf-8"), re.M)}
    files = {OCT_PKG_ADD: trimmed}
    locale = []
    for path in sorted(locale_dir.rglob("*")):
        if path.is_dir() and not path.is_symlink():
            continue
        if path.is_symlink() or not path.is_file():
            fail(f"{path} 不是普通文件：附件里不许有软链（copySupport 见到就报错）")
        rel = path.relative_to(locale_dir).as_posix()
        data = path.read_bytes()
        digest = sha256(data)
        if documented.get(rel) != digest:
            fail(f"{path} 的 sha256 和 jdk-support/SOURCES.txt 里记的对不上（那边没有这一项，或者文件被换过）")
        files[f"{LOCALE_REL}/{rel}"] = data
        locale.append({"rel": rel, "bytes": len(data), "sha256": digest})
    if len(locale) != LOCALE_FILES:
        fail(f"{locale_dir} 里是 {len(locale)} 个文件，应当是 {LOCALE_FILES} 个")

    pkg_add = {
        "original_sha256": sha256(original), "original_bytes": len(original), "lines": len(lines),
        "kept": [(number, line.rstrip("\n")) for number, line in kept], "removed": removed, "autoloads": autoloads,
        "trimmed_sha256": sha256(text.encode("utf-8")), "trimmed_bytes": len(trimmed),
    }
    files["SOURCES.txt"] = support_sources_text(pkg_add, locale).encode("utf-8")
    return {"files": files, "pkg_add": pkg_add, "locale": locale}


def support_sources_text(pkg_add, locale):
    """附件的 SOURCES.txt：每样东西从哪来、改了什么、每个文件的 sha256。内容只跟数据有关（不写日期），--check 才能逐字节比。"""
    missing = [item for item in pkg_add["removed"] if item["why"] == "missing"]
    by_target = {}
    for item in missing:
        by_target.setdefault(item["target"], []).append(item)
    missing_text = []
    for target, items in sorted(by_target.items()):
        names = sorted({item["name"] for item in items})
        missing_text.append(f"{target}（{len(items)} 行：{'、'.join(names)}）")
    kept_text = "\n".join(f"    第 {number:<2} 行   {text}" for number, text in pkg_add["kept"])
    removed_gnuplot = next(item for item in pkg_add["removed"] if item["why"] == "gnuplot")
    locale_text = "\n".join(f"    {item['sha256']}  {LOCALE_REL}/{item['rel']}  ({item['bytes']} 字节)" for item in locale)
    return f"""科学计算工具（「设置 → CLI」里的外置 Octave，清单名 octave，files/cli/octave/）自带的附件，随引擎包带；装 Octave 时由安装器（engine/cli/install.mjs 的
copySupport）叠进 files/cli/octave/ 下同样相对的位置（原样拷，全是普通文件 0644，没有软链，没有可执行文件）。
由 tools/build-octave-packages.py 生成（和 engine/cli/octave-packages.mjs 同一个生成器），不要手改：python3 -I tools/build-octave-packages.py --check 会逐字节核。

{OCT_PKG_ADD}   {pkg_add['trimmed_sha256']}  ({pkg_add['trimmed_bytes']} 字节)
  Octave 每次启动都把 lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/ 加进搜索路径并执行里面的 PKG_ADD。
  取自 octave 6.2.0-1 包（octave_6.2.0-1_arm64.deb）里的 {OCT_PKG_ADD_IN_DEB}
  （原件 sha256 {pkg_add['original_sha256']}，{pkg_add['original_bytes']} 字节，{pkg_add['lines']} 行），逐行照抄，只去掉两类行：
    · 去掉 {len(missing)} 行 autoload（{line_ranges([item['line'] for item in missing])}）：目标是我们没带的 .oct——{'；'.join(missing_text)}。
      音频设备和读写音频在手机上用不上，模块目录里没有这两个 .oct；留着的话启动时每行报一条
      「autoload: '…' is not an absolute filename」。
    · 去掉 1 行（原文件第 {removed_gnuplot['line']} 行）：{removed_gnuplot['text']}
      它每次启动都去跑 gnuplot --version 探测 gnuplot，手机上打出一行 /system/xbin/gnuplot: Permission denied。
      手机上没有 gnuplot（Octave 只算不画图），不在启动时探它。
  保留 {len(pkg_add['kept'])} 行，一字没改：
{kept_text}
  为什么 autoload ("__have_gnuplot__", "__init_gnuplot__.oct"); 留着：autoload 只登记「调用这个名字时去加载哪个文件」，不马上加载；
  __init_gnuplot__.oct 在模块目录里（它只依赖 Octave 自己的库），登记它是合法的。第 1 行只在有窗口系统时才登记 fltk 工具包，
  手机上条件为假，什么都不做。
  原装的那份不从包里取（清单里没有那条 pick）：copySupport 遇到官方包里已有同名文件会报错，工具目录里只能是这一份。
  生成器核过：这份文件里每个 .oct 的名字都在实际取了的模块里。

{LOCALE_REL}/  （{len(locale)} 个文件，共 {sum(item['bytes'] for item in locale)} 字节）
  glibc 的 C.UTF-8 locale 数据，从 engine/cli/jdk-support/{LOCALE_REL}/ 逐字节拷过来的（来源和理由见那边的 SOURCES.txt：
  Debian 11 libc-bin 2.31-13+deb11u11，LGPL-2.1-or-later；不另处下载、不重编）。为什么要带：App 的 glibc 2.31 没有内置
  UTF-8 locale。只给 LC_ALL=C.UTF-8 而 glibc 找不到这个 locale 时，Octave 的字符集退成 ASCII——脚本写出的中文文件名在
  磁盘上变成一串 ?（中文结果.txt → ???????????.txt），输出里的中文也成了 ?（2026-12-17 平板实测）。启动器看到工具目录下
  有 locale/ 这个真实目录就把 LOCPATH 指过去，配合清单 env 里的 LC_ALL=C.UTF-8，字符集才是 UTF-8。这些是纯数据文件，
  glibc 解析时不执行代码。
  每个文件的 sha256（和 jdk-support 里的完全一样）：
{locale_text}

许可证
  locale 数据：glibc 的一部分，LGPL-2.1-or-later，全文和例外说明见 engine/glibc/SOURCES.txt。
  PKG_ADD：Octave 的一部分，GPL-3，全文见工具目录的 LICENSES/GPL-3。
"""


def build_plan(blas, extra, gm_config, allow_download):
    """算出清单。返回一个 dict：每个包取什么、各种字节数、没进清单的包、核对的结果。有任何一条硬要求不满足就 fail()。"""
    other = set(BLAS_SETS["openblas" if blas == "reference" else "reference"])
    skipped = set(NEVER) | other
    if not extra:
        skipped |= EXTRA_PACKAGES   # --without-extra：三条模块闭包的包不下载、不进闭包，它们的 .oct 自然闭不上
    # App 自带的 glibc：{加载器找它的名字: {path, elf}}。加载器 ld-2.31.so 按 SONAME 记（NEEDED 和版本需求里写的都是它；
    # 安装库目录里实际执行的那份 libld231.so 和它是同一个文件）。
    app = {}
    for name, data in load_glibc().items():
        elf = elf_of(data)
        if elf is not None:
            app[LOADER_SONAME if name == LOADER_FILE else name] = {"path": GLIBC_DIR / name, "elf": elf}

    debs = {}
    for name in sorted(PACKAGES):
        if name not in skipped:
            debs[name] = Deb(name, allow_download)

    # 库名 -> [(包, 包内路径)]：库目录下名字带 .so 的文件和软链（只用来找真文件；解包器不落软链）。
    index = {}
    for name in sorted(debs):
        for path, entry in debs[name].entries.items():
            if entry.kind in ("f", "l") and in_lib_dir(path):
                index.setdefault(posixpath.basename(path), []).append((name, path))

    def provider(needed, who):
        """一个 NEEDED 名落在哪儿：('app', 库名) / ('loader', None) / ('package', 包, 真文件路径)；哪儿都没有返回 None。"""
        if needed in app:
            return ("app", needed)
        if needed == LOADER_SONAME:
            return ("loader", None)
        finals = set()
        for name, path in index.get(needed, []):
            real = debs[name].resolve(path)
            if real is not None:
                finals.add((name, real))
        if not finals:
            # 兜底：包里没有叫这个名字的链接，但有 SONAME 是它的真文件。
            for name in sorted(debs):
                for path, elf in debs[name].elves.items():
                    if elf.soname == needed and debs[name].entries[path].kind == "f":
                        finals.add((name, path))
        if len(finals) > 1:
            fail(f"{needed} 在两个地方都有（{'、'.join(f'{item[0]}:{item[1]}' for item in sorted(finals))}），{who} 需要它")
        if not finals:
            return None
        name, real = finals.pop()
        return ("package", name, real)

    # 闭包：{(包, 真文件): {"name": NEEDED 名, "via": {谁需要它}, "elf": Elf}}
    libs = {}
    app_used = {}

    def close(label, package, path, elf):
        """从一个 ELF 出发按 NEEDED 走到底，新走到的库并进 libs。返回 {找不到的 NEEDED 名: {谁需要它}}；
        有找不到的就把这一趟新加进 libs 的撤掉（闭不上的模块，它带出来的库也一并不取）。"""
        missing = {}
        before = set(libs)
        queue = [(package, path, elf)]
        while queue:
            at_package, at_path, at_elf = queue.pop(0)
            who = posixpath.basename(at_path)
            for needed in at_elf.needed:
                where = provider(needed, who)
                if where is None:
                    missing.setdefault(needed, set()).add(who)
                    continue
                if where[0] != "package":
                    continue
                key = (where[1], where[2])
                if key in libs:
                    libs[key]["via"].add(who)
                    continue
                lib_elf = debs[where[1]].elves.get(where[2])
                if lib_elf is None:
                    fail(f"{label} 需要的 {needed} 落到了 {where[1]}:{where[2]}，可它不是 ELF")
                libs[key] = {"name": needed, "via": {who}, "elf": lib_elf}
                queue.append((where[1], where[2], lib_elf))
        if missing:
            for key in set(libs) - before:
                del libs[key]
        return missing

    octave = debs["octave"]
    entry_elf = octave.elves.get(ENTRY_IN_DEB)
    if entry_elf is None:
        fail(f"octave 包里没有 {ENTRY_IN_DEB}（或者它不是 ELF）")
    missing = close("入口 octave-cli", "octave", ENTRY_IN_DEB, entry_elf)
    if missing:
        fail("入口 octave-cli 的依赖闭不齐（清单的包里没有、App 的 glibc 里也没有）："
             + "、".join(f"{needed}（{'、'.join(sorted(who))} 要）" for needed, who in sorted(missing.items())))

    # .oct 模块：闭得上的取，闭不上的整个不取（取了也加载不了）。
    modules, dropped = [], []
    for path in sorted(octave.entries):
        if path.startswith(OCT_DIR_IN_DEB + "/") and path.endswith(".oct"):
            elf = octave.elves.get(path)
            if elf is None:
                fail(f"octave 包里的 {path} 不是 ELF")
            missing = close(path, "octave", path, elf)
            (dropped if missing else modules).append(
                {"path": path, "needs": sorted(missing) if missing else []})
    if not octave.entries.get(OCT_PKG_ADD_IN_DEB) or modules == []:
        fail(f"octave 包里的 {OCT_DIR_IN_DEB}/ 不对：PKG_ADD 或 .oct 模块不见了")

    # 算出来的「取哪些、不取哪些」必须和 EXTRA / LEFT_OUT 一模一样，不然清单头部的说明就是错的。
    needs_of = {posixpath.basename(item["path"]): item["needs"] for item in dropped}
    for group in EXTRA:
        for name in group["modules"]:
            if extra and name in needs_of:
                fail(f"带了 {group['name']} 的包（{'、'.join(group['packages'])}），可 {name} 还是闭不上（缺 {'、'.join(needs_of[name])}）："
                     "EXTRA 里记的包不够，查 Packages 索引补上")
            if not extra and name not in needs_of:
                fail(f"--without-extra 关掉了 {group['name']} 的包，可 {name} 还是闭上了：它的依赖不知从哪儿来了")
    for name in LEFT_OUT:
        if name not in needs_of:
            fail(f"LEFT_OUT 里记了不取 {name}，可它闭上了（有人往 PACKAGES 里加了它的包？）："
                 "要么把它从 LEFT_OUT 挪进 EXTRA，要么把包拿掉")
    for name in sorted(needs_of):
        if name in LEFT_OUT or any(name in group["modules"] for group in EXTRA):
            continue
        fail(f"{name} 闭不上（缺 {'、'.join(needs_of[name])}），生成器里没有它的说明：要么补包、写进 EXTRA，要么写进 LEFT_OUT 说明为什么不要")
    base_modules = [posixpath.basename(item["path"]) for item in modules
                    if not any(posixpath.basename(item["path"]) in group["modules"] for group in EXTRA)]
    if extra:
        for group in EXTRA:
            used = sorted({key[0] for key in libs if key[0] in group["packages"]})
            if set(used) != set(group["packages"]):
                fail(f"EXTRA 里 {group['name']} 记的包和实际用上的不一样（记了 {sorted(group['packages'])}，用上 {used}）：按实际改 EXTRA")

    # 附件（裁过的 PKG_ADD + locale 数据 + SOURCES.txt）：PKG_ADD 按「实际取了哪些 .oct」裁。
    support = build_support(octave, modules)

    # ── 每个包取什么 ──
    picks = {}

    def add(package, rule):
        picks.setdefault(package, []).append(rule)

    add("octave", {"exact": ENTRY_IN_DEB, "dest": "bin/octave-cli", "mode": 0o755})
    for item in modules:
        add("octave", {"exact": item["path"], "dest": f"{OCT_DIR}/{posixpath.basename(item['path'])}", "mode": 0o755})
    # 原装的 PKG_ADD 不从包里取：工具目录里那一份是附件里裁过的。两边都取的话 copySupport 遇到同名文件会报错。
    for key in sorted(libs, key=lambda item: (order_key(item[0]), libs[item]["name"])):
        add(key[0], {"exact": key[1], "dest": f"lib/{libs[key]['name']}", "mode": 0o755})
    for rule in DATA_RULES + (GM_CONFIG_RULES if gm_config else []):
        add(rule["package"], {key: rule[key] for key in ("subtree", "dest", "exclude") if key in rule})
    for rule in LICENSE_TEXTS:
        add(rule["package"], {key: rule[key] for key in ("exact", "dest", "mode")})
    # 许可：每个被取的包的 copyright；自己不带的，取同一源码包里带的那一份（LICENSE_FROM），同一份只取一次。
    license_sources = {}
    for package in sorted(picks):
        if package in LICENSE_EXEMPT:
            continue
        source = LICENSE_FROM.get(package, package)
        copyright_path = f"usr/share/doc/{source}/copyright"
        if source not in debs or copyright_path not in debs[source].entries:
            fail(f"{package} 被取了文件，但清单的包里找不到它的 copyright（{copyright_path}）：许可全文必须有去处")
        license_sources[source] = copyright_path
    for source, copyright_path in sorted(license_sources.items()):
        add(source, {"exact": copyright_path, "dest": f"LICENSES/{source}_copyright", "mode": 0o644})

    # ── 模拟解包器过一遍规则 ──
    problems, owners, dests, taken = [], {}, {}, {}
    for package in sorted(picks):
        deb = debs[package]
        seen_exact, files = set(), []
        for rule in picks[package]:
            if "exact" in rule:
                entry = deb.entries.get(rule["exact"])
                if rule["exact"] in seen_exact:
                    problems.append(f"{package}: 同一条 exact 出现了两次（{rule['exact']}）——解包器第二条永远匹配不上，会报缺文件")
                seen_exact.add(rule["exact"])
                if entry is None or entry.kind != "f":
                    problems.append(f"{package}: {rule['exact']} 不是包里的真文件——解包器会报缺文件")
                    continue
                files.append((rule["dest"], rule["exact"], entry.size))
            else:
                exclude = [glob_regex(pattern) for pattern in rule.get("exclude", [])]
                count = 0
                for path in sorted(deb.entries):
                    if not inside(rule["subtree"], path):
                        continue
                    entry = deb.entries[path]
                    if entry.kind == "d":
                        continue
                    if entry.kind != "f":
                        problems.append(f"{package}: 子树 {rule['subtree']} 里有链接 {path}——解包器不落盘，取不到")
                        continue
                    inner = path[len(rule["subtree"]):].lstrip("/")
                    if any(pattern.match(inner) for pattern in exclude):
                        continue
                    files.append((posixpath.join(rule["dest"], inner), path, entry.size))
                    count += 1
                if count == 0:
                    problems.append(f"{package}: 子树 {rule['subtree']} 一个文件都没取到——解包器会报缺文件")
        for dest, path, size in files:
            if not dest.startswith(DEST_PREFIXES):
                problems.append(f"{package}: {dest} 不在 {' / '.join(DEST_PREFIXES)} 下面")
            if dest in dests:
                problems.append(f"{dest} 被写了两遍（{owners[dest]} 和 {package}:{path}）——后写的盖前面的")
            dests[dest] = (package, path, size)
            owners[dest] = f"{package}:{path}"
        taken[package] = files
    if problems:
        fail("pick 规则自己就对不上：\n  " + "\n  ".join(problems))
    # 附件的落盘路径不能和 pick 的撞（copySupport 遇到同名文件会报错）：原装 PKG_ADD 不能从包里取。
    for rel in sorted(support["files"]):
        if rel in dests:
            fail(f"附件 {SUPPORT_NAME}/{rel} 和 pick 要落的同一个文件撞了（{owners[rel]}）：copySupport 会报错")

    # ── 装好之后的样子：ELF 的硬要求、NEEDED、符号版本、符号 ──
    # elves: {落盘路径: (包, 包内路径, Elf)}（bin/ 和 lib/ 下的都是 ELF；附件里只有一个 PKG_ADD，在 lib/ 的子目录下，不是 ELF）。
    elves = {dest: (package, path, debs[package].elves.get(path)) for dest, (package, path, size) in dests.items()
             if dest.startswith(("bin/", "lib/"))}
    for dest, (package, path, elf) in sorted(elves.items()):
        label = f"{package}:{path}"
        if elf is None:
            problems.append(f"{label}（->{dest}）不是 ELF")
            continue
        if elf.machine != EM_AARCH64:
            problems.append(f"{label} 不是 aarch64（machine={elf.machine}）")
        if elf.type != ET_DYN and not (dest == "bin/octave-cli" and elf.type == ET_EXEC):
            problems.append(f"{label} 的 ELF 类型是 {elf.type}（库必须是 ET_DYN）")
        if elf.align < PAGE_16K:
            problems.append(f"{label} 的加载段只按 {elf.align:#x} 对齐——16 KB 页的手机加载不了")
        if elf.interp not in (None, INTERP):
            problems.append(f"{label} 的加载器是 {elf.interp!r}，不是 {INTERP}")
        for values in (elf.rpath, elf.runpath):
            for item in values:
                if item.startswith("/"):
                    problems.append(f"{label} 有写死的绝对搜索路径：{item}")

    # 提供方：App 的 glibc 按库目录里的名字，工具目录 lib/ 里的按 NEEDED 名（加载器就按这个名字找）。
    providers = {name: item["elf"] for name, item in app.items()}
    for item in libs.values():
        providers[item["name"]] = item["elf"]
    defined_any = {}
    defined_versioned = set()
    for name, elf in providers.items():
        for symbol, indices in elf.defined.items():
            defined_any.setdefault(symbol, []).append(name)
            for index in indices:
                version_name = elf.def_map.get(index)
                if version_name is not None:
                    defined_versioned.add((symbol, version_name))

    def def_index(elf, version_name):
        return next((index for name, index in elf.verdef if name == version_name), None)

    versions = {}
    stats = {"versioned": 0, "unversioned": 0, "weak": 0}
    weak_missing = {}
    for dest, (package, path, elf) in sorted(elves.items()):
        if elf is None:
            continue
        label = f"{package}:{path}"
        for needed in elf.needed:
            if needed in app:
                app_used.setdefault(needed, set()).add(posixpath.basename(path))
            elif needed != LOADER_SONAME and needed not in providers:
                problems.append(f"{label} 需要的 {needed} 既不在 lib/ 里，也不在 App 的 glibc 里")
        # 版本需求表：启动时加载器核「表里记的那个库有没有这个版本」，没有就报 version ... not found。
        for library, version_name, _index in elf.verneed:
            giver = providers.get(library)
            if giver is None:
                continue  # 缺库的事上面已经记了
            if def_index(giver, version_name) is None:
                where = "App 的 glibc" if library in app else "lib/" + library
                problems.append(f"{label} 要 {library} 的版本 {version_name}，{where} 里那一份没有")
            versions.setdefault(library, set()).add(version_name)
        for symbol, bind, version in elf.undefined:
            weak = bind == STB_WEAK
            stats["weak" if weak else "versioned" if version >= 2 else "unversioned"] += 1
            if version >= 2:
                # 带版本的引用：加载器按「符号名 + 版本名」在所有已加载的库里找（dl-lookup.c 的 check_match：比的是版本名和
                # 哈希，不看版本需求表里记的库名——pthread_attr_init 记的是 libpthread.so.0，定义它的其实是 libc.so.6）。
                library, version_name = elf.need_map.get(version, (None, None))
                if library is None:
                    # 引用的是自己定义的版本（libc 引用自己的 GLIBC_PRIVATE 这种）：只看自己。
                    found = version in elf.def_map and version in elf.defined.get(symbol, ())
                    detail = f"{label} 引用了带版本的符号 {symbol}（版本下标 {version}），它自己没有定义这个版本的这个符号"
                else:
                    found = (symbol, version_name) in defined_versioned
                    detail = f"{label} 要 {symbol}@{version_name}（版本需求表里记的是 {library}），没有哪个库按这个版本定义它"
            else:
                # 不带版本的引用：找基础版本（下标 1）的定义，或者提供方根本没有符号版本表。
                found = version in elf.defined.get(symbol, ()) or any(
                    1 in providers[name].defined.get(symbol, ()) or providers[name].versym is None
                    for name in defined_any.get(symbol, ()))
                detail = (f"{label} 引用了不带版本的 {symbol}，"
                          + ("提供方只有带版本的（加载器不给不带版本的引用匹配具名版本）" if symbol in defined_any else "闭包里谁都没有定义"))
            if found:
                continue
            if weak and OPTIONAL_WEAK.match(symbol):
                # 弱引用：加载器不报错，用到时是空指针。下面这些是 GCC 链接时故意留成弱引用的可选钩子
                # （__gmon_start__ / _ITM_* / _Jv_RegisterClasses 的性能剖析和 Java 钩子、gthr 的 pthread_* 包装：代码里都先判空再用），
                # 在普通 Linux 上同样是空的。别的弱引用找不到就算错：那多半是 C++ 的模板 / 虚表，用到就崩。
                weak_missing.setdefault(symbol, set()).add(label)
            elif weak:
                problems.append(f"{label} 的弱引用 {symbol} 在闭包里没有定义（不在已知可选的那几个里）")
            else:
                problems.append(detail)
    if problems:
        fail("装好之后的样子核不过：\n  " + "\n  ".join(problems))

    # 没进清单的包和原因
    excluded = {}
    for name in sorted(PACKAGES):
        if name in picks:
            continue
        if name in NEVER:
            excluded[name] = ("用户定了不要的", NEVER[name])
        elif name in other:
            excluded[name] = ("另一种 BLAS 配法才用的", "")
        elif name in EXTRA_PACKAGES and not extra:
            excluded[name] = ("--without-extra：三条模块闭包关掉了", "")
        else:
            here = {posixpath.basename(path) for path in debs[name].entries if in_lib_dir(path)}
            overlap = sorted(here & set(app_used))
            if overlap:
                excluded[name] = ("库 App 自带的 glibc（engine/glibc/）里有，直接用那份", "、".join(overlap))
            elif here & set(app):
                excluded[name] = ("库 App 自带的 glibc（engine/glibc/）里有，这次闭包没用到", "")
            else:
                excluded[name] = ("依赖关系带进来的，闭包里没有 ELF 需要它（脚本、配置、文档、按需加载的插件）", "")
    return {
        "blas": blas, "extra": extra, "gm_config": gm_config,
        "packages": sorted(picks, key=order_key), "picks": picks, "taken": taken,
        "libs": libs, "modules": modules, "dropped": dropped, "app_used": app_used, "app": app,
        "versions": versions, "excluded": excluded, "elves": elves, "stats": stats, "weak_missing": weak_missing,
        "support": support,
    }


def version_prefix(name):
    match = re.match(r"^(.*?_\d)", name)
    return name[:len(match.group(1)) - 1] if match else name


def version_key(name):
    match = re.match(r"^.*?_(\d+(?:\.\d+)*)$", name)
    return tuple(int(part) for part in match.group(1).split(".")) if match else ()


# ── 出清单 ─────────────────────────────────────────────────────────────────────────────────────────────────────

def fingerprint(names):
    """整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来再算一次 sha256（和 R 的条目同一个算法）。"""
    return sha256("".join(f"{PACKAGES[name]['path']} {PACKAGES[name]['sha256']}\n" for name in names).encode("utf-8"))


def render_rule(rule):
    if "exact" in rule:
        return "{ exact: %s, dest: %s, mode: 0o%o }" % (json.dumps(rule["exact"]), json.dumps(rule["dest"]), rule["mode"])
    text = "{ subtree: %s, dest: %s" % (json.dumps(rule["subtree"]), json.dumps(rule["dest"]))
    if rule.get("exclude"):
        text += ", exclude: [%s]" % ", ".join(json.dumps(pattern) for pattern in rule["exclude"])
    return text + " }"


def render(plan, date):
    names = plan["packages"]
    support = plan["support"]
    pkg_add = support["pkg_add"]
    extracted = sum(size for files in plan["taken"].values() for _dest, _path, size in files)
    extracted_files = sum(len(files) for files in plan["taken"].values())
    support_bytes = sum(len(data) for data in support["files"].values())
    numbers = {
        "download": sum(PACKAGES[name]["bytes"] for name in names),
        # 装好的 = 从包里取的 + 附件目录的（安装器的 copySupport 把附件原样叠进工具目录，连 SOURCES.txt 一起）。
        "installed": extracted + support_bytes,
        "files": extracted_files + len(support["files"]),
        "extracted": extracted, "extracted_files": extracted_files,
        "support": support_bytes, "support_files": len(support["files"]),
    }
    missing = [item for item in pkg_add["removed"] if item["why"] == "missing"]
    by_target = {}
    for item in missing:
        by_target.setdefault(item["target"], []).append(item)
    numbers["fingerprint"] = fingerprint(names)
    flags = "" if plan["blas"] == "reference" else " --blas " + plan["blas"]
    flags += "" if plan["extra"] else " --without-extra"
    flags += " --with-gm-config" if plan["gm_config"] else ""
    modules = [posixpath.basename(item["path"]) for item in plan["modules"]]
    dropped = [posixpath.basename(item["path"]) for item in plan["dropped"]]
    oct_count = len(modules)
    extra_modules = {name for group in EXTRA for name in group["modules"]}
    base_modules = [name for name in modules if name not in extra_modules]
    lines = []
    w = lines.append
    w(f"// 外置 Octave 6.2.0（科学计算模块）的包清单：Debian 11（bullseye）arm64 官方归档 main 里的 {len(names)} 个 .deb，装的时候在设备上")
    w("// 逐包下载、校验、只取要的文件（和 curl / R 同一个装法，archive: \"deb-pick\"）。不自己托管，不用任何私有桶。")
    w("//")
    w(f"// 由 {GENERATOR} 生成（{date}），不要手改：要改规矩改生成器，再重新生成。")
    w(f"//   生成：python3 -I {GENERATOR}{flags}")
    w(f"//   核对：python3 -I {GENERATOR} --check")
    w("//")
    w("// 用法：state.mjs 的 octave 条目写 archive: \"deb-pick\"、packages: OCTAVE_PACKAGES；bytes / installedBytes / sha256 用下面导出的常量。")
    w("// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。")
    w("// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径：")
    w("//   { exact: \"包内路径\", dest: \"工具目录里的相对路径\", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字")
    w("//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。")
    w("//   { subtree: \"包内前缀\", dest, exclude?: [glob…] }          取一整棵子树；glob 按子树里的相对路径比。")
    w("// 来源：每个包四个，按这个顺序写（同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：")
    for base in BASES:
        w(f"//   {base}")
    w("//   前三个是国内镜像（用户定的，实测 2–4 MB/s）；最后一个是归档站，当兜底：Debian 11 的 LTS 已经结束，三个镜像哪天把 bullseye")
    w("//   下架，没有兜底就装不上了。安装器对一组来源先测速排顺序、同一组只测一次；归档站最慢，只在前三个都失败时才会用到。")
    w("//")
    w("// 装好之后的布局（OCTAVE_HOME 和 OCTAVE_EXEC_HOME 都指工具目录本身）：")
    w("//   bin/octave-cli                                   入口")
    w(f"//   lib/<NEEDED 名>                                   {len(plan['libs'])} 个依赖库平铺（含 Octave 自己的 liboctave / liboctinterp）")
    w(f"//   {OCT_DIR}/")
    w(f"//       {oct_count} 个 .oct + PKG_ADD（裁过的，来自附件）   Octave 的模块：这个目录是 Octave 编在 liboctinterp 里的搜索路径（相对 OCTAVE_EXEC_HOME）；")
    w("//                                           原装的 PKG_ADD 不从包里取，见下面「附件」")
    w("//   share/octave/6.2.0/m/**                           Octave 的脚本")
    w("//   share/octave/6.2.0/etc/                           built-in-docstrings（help 要它）、CITATION、NEWS 等")
    if plan["gm_config"]:
        w("//   share/GraphicsMagick-1.4/config/                 GraphicsMagick 的配置（要启动器另设 MAGICK_CONFIGURE_PATH 才会被读到）")
    w("//   LICENSES/                                        每个被取的包的 copyright 原文，加 GPL-3 全文（取自 base-files：Octave 是 GPL-3，")
    w("//                                                     它的 copyright 只写了「全文见 /usr/share/common-licenses/GPL-3」）")
    w(f"//   locale/C.UTF-8/                                  C.UTF-8 的 locale 数据，{len(support['locale'])} 个文件（附件 octave-support/，见下面）")
    w("//   SOURCES.txt                                      附件的来源说明")
    w("//")
    w("// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：")
    w(f"//   包数 {len(names)}：从 bin/octave-cli 和 {oct_count} 个 .oct 模块按 ELF 的 NEEDED 逐层算闭包，真正被取到文件的才在清单里；")
    w("//     App 自带的 glibc（engine/glibc/）里已有的库不取、由它提供（符号版本逐个核过，够用）。")
    w(f"//   OCTAVE_DOWNLOAD_BYTES = {numbers['download']}    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。")
    w(f"//   OCTAVE_INSTALLED_BYTES = {numbers['installed']}    = 从包里取的 {numbers['extracted']} + 附件的 {numbers['support']}：")
    w("//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/octave-support/ 里全部文件的字节数（装的时候都落进工具目录）。")
    w(f"//   OCTAVE_INSTALLED_FILES = {numbers['files']}    = 从包里取的 {numbers['extracted_files']} 个 + 附件的 {numbers['support_files']} 个。")
    w(f"//   OCTAVE_PACKAGES_SHA256 = {numbers['fingerprint']}")
    w("//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R 的条目同一个算法；")
    w("//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。")
    w("//")
    if plan["blas"] == "reference":
        w("// BLAS / LAPACK：参考实现（libblas3 + liblapack3，Debian 的默认；纯 Fortran、单线程）。要换 OpenBLAS：--blas openblas 重新生成。")
    else:
        w("// BLAS / LAPACK：OpenBLAS 0.3.13（libopenblas0-pthread，多线程 + NEON）。Debian 的包里 libblas.so.3、liblapack.so.3 是两个独立的")
        w("//   真实文件（各自只导出 BLAS / LAPACK 的符号，再依赖 libopenblas.so.0），不是指向同一个文件的软链，三条 exact 各取各的。")
        w("//   libblas.so.3 带 RUNPATH=\"$ORIGIN\"（相对的），平铺到同一个 lib/ 之后照样找得到。运行期还要设 OPENBLAS_NUM_THREADS")
        w("//   （调研文档第五节），不归这份清单管。")
    w("//")
    w(f"// Octave 的 {oct_count + len(dropped)} 个 .oct 模块取 {oct_count} 个，都在上面那个目录里：")
    w(f"//   {len(base_modules)} 个的依赖本来就在 octave-cli 的 Depends 闭包里：{'、'.join(base_modules)}。")
    if plan["extra"]:
        w(f"//   另 {oct_count - len(base_modules)} 个是数值计算常用的，靠下面三条模块闭包拿回来（它们是 Debian 的 Recommends，不在 Depends")
        w("//   闭包里；--without-extra 重新生成可以关掉）：")
        for group in EXTRA:
            w(f"//   · {group['name']}：{'、'.join(group['packages'])} -> {'、'.join(group['modules'])} -> {group['functions']}")
    else:
        w(f"//   数值计算常用的三条模块闭包这次没带（--without-extra），这 {len(extra_modules)} 个模块不取，下面的函数用不了：")
        for group in EXTRA:
            w(f"//   · {group['name']}：{'、'.join(group['modules'])} -> {group['functions']}")
    w(f"//   还是不带的 {len(LEFT_OUT)} 个（故意不要它们的包，取了也加载不了）：")
    for name, reason in LEFT_OUT.items():
        w(f"//   · {name}：{reason}")
    w("//")
    w(f"// 附件 engine/cli/{SUPPORT_NAME}/（也是这个生成器产出的；清单条目写 support: \"{SUPPORT_NAME}\"，安装器的 copySupport 把它原样叠进")
    w(f"//   工具目录，{numbers['support_files']} 个文件、{numbers['support']} 字节，都算在上面的装好字节数里）：")
    w(f"//   {OCT_PKG_ADD}")
    w("//     Octave 每次启动都执行模块目录里的这个文件。原装的那份（octave 包里")
    w(f"//     {OCT_PKG_ADD_IN_DEB}，sha256 {pkg_add['original_sha256']}，")
    w(f"//     {pkg_add['original_bytes']} 字节、{pkg_add['lines']} 行）不从包里取——copySupport 遇到官方包里已有同名文件会报错——换成这份裁过的")
    w(f"//     （sha256 {pkg_add['trimmed_sha256']}，{pkg_add['trimmed_bytes']} 字节）：逐行照抄，只去掉 {len(pkg_add['removed'])} 行。")
    w(f"//     去掉 {len(missing)} 行 autoload（{line_ranges([item['line'] for item in missing])}）："
      + "；".join(f"{target} {len(items)} 行" for target, items in sorted(by_target.items()))
      + "——目标是我们没带的 .oct，留着的话每次启动每行报一条「autoload: '…' is not an absolute filename」。")
    gnuplot = next(item for item in pkg_add["removed"] if item["why"] == "gnuplot")
    w(f"//     去掉 1 行（原文件第 {gnuplot['line']} 行）：{gnuplot['text']}")
    w("//       它每次启动都去跑 gnuplot --version，手机上打出一行 /system/xbin/gnuplot: Permission denied；手机上没有 gnuplot")
    w("//       （Octave 只算不画图），不在启动时探它。")
    w(f"//     保留 {len(pkg_add['kept'])} 行，一字没改（原文件{'、'.join('第 ' + str(number) + ' 行' for number, _text in pkg_add['kept'])}）；")
    w("//     autoload (\"__have_gnuplot__\", \"__init_gnuplot__.oct\"); 留着：autoload 只登记、不马上加载，这个 .oct 是带了的。")
    w("//     生成器核过：裁过的文件里每个 .oct 的名字都在取了的模块里。")
    w(f"//   {LOCALE_REL}/（{len(support['locale'])} 个文件）")
    w("//     和 engine/cli/jdk-support/locale/C.UTF-8/ 是同一批（逐字节拷，每个文件的 sha256 见 octave-support/SOURCES.txt）。")
    w("//     为什么要带：App 的 glibc 2.31 没有内置 UTF-8 locale。只给 LC_ALL=C.UTF-8、glibc 找不到这个 locale 时，Octave 的字符集")
    w("//     退成 ASCII——脚本写出的中文文件名在磁盘上变成一串 ?（中文结果.txt → ???????????.txt），输出里的中文也成了 ?。")
    w("//     启动器看到工具目录下有真实的 locale/ 目录就把 LOCPATH 指过去，字符集才是 UTF-8。")
    w("//   SOURCES.txt：上面两样的来源、改了什么、每个文件的 sha256。")
    w("//")
    w("// 没验的：电脑上只能做静态核对（ELF、闭包、符号版本）；Octave 在手机上起不起得来、算得对不对，要真机验。")
    w("")
    w(f"export const OCTAVE_PACKAGES_SHA256 = \"{numbers['fingerprint']}\";")
    w(f"export const OCTAVE_DOWNLOAD_BYTES = {numbers['download']};")
    w(f"export const OCTAVE_INSTALLED_BYTES = {numbers['installed']};")
    w(f"export const OCTAVE_INSTALLED_FILES = {numbers['files']};")
    w("")
    w("export const OCTAVE_PACKAGES = [")
    for name in names:
        info = PACKAGES[name]
        w("  {")
        w(f"    file: {json.dumps(info['path'])},")
        w("    urls: [")
        for url in urls_for(info["path"]):
            w(f"      {json.dumps(url)},")
        w("    ],")
        w(f"    bytes: {info['bytes']},")
        w(f"    sha256: {json.dumps(info['sha256'])},")
        w("    pick: [")
        for rule in plan["picks"][name]:
            w("      " + render_rule(rule) + ",")
        w("    ],")
        w("  },")
    w("];")
    w("")
    return "\n".join(lines), numbers


def header_options(text):
    """从已有产物的头部读出生成时用的参数（--check 按它重算）和生成日期。"""
    match = re.search(r"^//   生成：python3 -I " + re.escape(GENERATOR) + r"(.*)$", text, re.M)
    if match is None:
        fail("产物头部没有「生成：…」那一行：不是这个生成器出的")
    flags = match.group(1).split()
    options = {"blas": "reference", "extra": "--without-extra" not in flags, "gm_config": "--with-gm-config" in flags}
    if "--blas" in flags:
        options["blas"] = flags[flags.index("--blas") + 1]
    date = re.search(r"生成（(\d{4}-\d{2}-\d{2})）", text)
    if date is None:
        fail("产物头部没有生成日期")
    return options, date.group(1)


def print_summary(plan, numbers):
    log()
    log(f"BLAS / LAPACK：{plan['blas']}" + ("；带 GraphicsMagick 配置" if plan["gm_config"] else "")
        + ("" if plan["extra"] else "；不带三条模块闭包（--without-extra）"))
    log(f"包 {len(plan['packages'])} 个；下载 {numbers['download']} 字节（{mb(numbers['download'])}）；"
        f"装好 {numbers['installed']} 字节（{mb(numbers['installed'])}）、{numbers['files']} 个文件")
    log(f"其中依赖库 {len(plan['libs'])} 个落在 lib/，另有 {len(plan['app_used'])} 个库用 App 自带的 glibc；.oct 模块 {len(plan['modules'])} 个："
        + "、".join(posixpath.basename(item["path"]) for item in plan["modules"]))
    if plan["extra"]:
        for group in EXTRA:
            log(f"  模块闭包 {group['name']}：{'、'.join(group['packages'])} -> {'、'.join(group['modules'])} -> {group['functions']}")
    log()
    log("每个包取了什么（落盘路径 <- 包内路径）：")
    for name in plan["packages"]:
        files = plan["taken"][name]
        log(f"  {name} {PACKAGES[name]['version']}   下载 {PACKAGES[name]['bytes']}   取 {len(files)} 个文件 / {sum(item[2] for item in files)} 字节")
        for rule in plan["picks"][name]:
            if "exact" in rule:
                log(f"      {rule['dest']} <- {rule['exact']}")
            else:
                hit = [item for item in files if inside(rule["subtree"], item[1])]
                note = f"；排除 {', '.join(rule['exclude'])}" if rule.get("exclude") else ""
                log(f"      {rule['dest']}/** <- {rule['subtree']}（{len(hit)} 个文件，{sum(item[2] for item in hit)} 字节{note}）")
    support = plan["support"]
    pkg_add = support["pkg_add"]
    log()
    log(f"附件 engine/cli/{SUPPORT_NAME}/：{numbers['support_files']} 个文件、{numbers['support']} 字节（装的时候由安装器的 copySupport 叠进工具目录）")
    log(f"  {OCT_PKG_ADD} <- octave 包里的 {OCT_PKG_ADD_IN_DEB}（原装的那份不从包里取）")
    log(f"      原件 {pkg_add['original_bytes']} 字节、{pkg_add['lines']} 行，sha256 {pkg_add['original_sha256']}")
    log(f"      保留 {len(pkg_add['kept'])} 行（{line_ranges([number for number, _text in pkg_add['kept']])}）")
    for number, text in pkg_add["kept"]:
        log(f"          第 {number} 行   {text}")
    log(f"      去掉 {len(pkg_add['removed'])} 行")
    for item in pkg_add["removed"]:
        why = ("启动时去探 gnuplot" if item["why"] == "gnuplot"
               else f"autoload 的目标 {item['target']} 没带")
        log(f"          第 {item['line']} 行   {item['text']}   —— {why}")
    log(f"      裁过的 {pkg_add['trimmed_bytes']} 字节，sha256 {pkg_add['trimmed_sha256']}；里面每个 .oct 的名字都在取了的模块里（核过）")
    for item in support["locale"]:
        log(f"  {LOCALE_REL}/{item['rel']}   {item['bytes']} 字节   sha256 {item['sha256'][:16]}…（和 engine/cli/jdk-support 里的同一个文件一字不差）")
    log("  SOURCES.txt")
    if plan["dropped"]:
        log()
        log("不取的 .oct 模块（取了也加载不了；原因见生成器的 LEFT_OUT，--without-extra 时还有三条模块闭包的）：")
        for item in plan["dropped"]:
            log(f"  {posixpath.basename(item['path'])}   需要：{'、'.join(item['needs'])}")
    log()
    log("App 自带的 glibc 提供的库：装好的 ELF 要的版本（同一前缀只列最高的）/ App 那一份定义到的版本（逐条核过，都够）：")
    for name in sorted(plan["app_used"]):
        wanted = sorted(plan["versions"].get(name, ()), key=lambda item: (version_prefix(item), version_key(item)))
        highest = {}
        for item in wanted:
            prefix = version_prefix(item)
            if prefix not in highest or version_key(item) > version_key(highest[prefix]):
                highest[prefix] = item
        defined = {}
        for item, _index in plan["app"][name]["elf"].verdef:
            prefix = version_prefix(item)
            if prefix != item and (prefix not in defined or version_key(item) > version_key(defined[prefix])):
                defined[prefix] = item
        log(f"  {name:22s} 要 {'、'.join(highest[p] for p in sorted(highest)) or '（不带版本）'}"
            f"{'（共 ' + str(len(wanted)) + ' 个）' if len(wanted) > len(highest) else ''}；"
            f"有 {'、'.join(defined[p] for p in sorted(defined)) or '（不带版本）'}；{len(plan['app_used'][name])} 个 ELF 要它")
    stats = plan["stats"]
    log(f"  符号引用逐个核过（都有提供方按版本定义）：带版本的 {stats['versioned']} 个、不带版本的 {stats['unversioned']} 个、"
        f"弱的 {stats['weak']} 个")
    if plan["weak_missing"]:
        log(f"  弱引用里没有定义的 {len(plan['weak_missing'])} 个，都是已知可选的钩子（加载器不报错、代码先判空再用；别的弱引用找不到就算错）：")
        row = "      "
        for symbol in sorted(plan["weak_missing"]):
            if len(row) + len(symbol) > 96:
                log(row)
                row = "      "
            row += ("、" if row.strip() else "") + symbol
        if row.strip():
            log(row)
    search = sorted(f"{path}（{dest}）：{'、'.join(elf.rpath + elf.runpath)}" for dest, (package, path, elf) in plan["elves"].items()
                    if elf is not None and (elf.rpath or elf.runpath))
    if search:
        log()
        log("带 RPATH / RUNPATH 的文件（都没有写死的绝对路径）：")
        for item in search:
            log(f"  {item}")
    aligns = sorted({elf.align for _package, _path, elf in plan["elves"].values() if elf is not None})
    log()
    log(f"ELF {len(plan['elves'])} 个（入口 1、库 {len(plan['libs'])}、.oct {len(plan['modules'])}）；加载段对齐最小 {aligns[0]:#x}，都 >= 16 KB")
    log()
    groups = {}
    for name, (category, detail) in plan["excluded"].items():
        groups.setdefault(category, []).append((name, detail))
    log(f"没进清单的包 {len(plan['excluded'])} 个（清单一共 {len(PACKAGES)} 个）：")
    for category, items in groups.items():
        log(f"  {category}：{len(items)} 个")
        if all(not detail for _name, detail in items):
            row = ""
            for name, _detail in items:
                if len(row) + len(name) > 96:
                    log(f"      {row}")
                    row = ""
                row += ("、" if row else "") + name
            if row:
                log(f"      {row}")
        else:
            for name, detail in items:
                log(f"      {name}" + (f"——{detail}" if detail else ""))


def support_problems(files):
    """附件目录 engine/cli/octave-support/ 和现在生成的内容比。返回不对的地方（空 = 一字不差）：
    多出来的、缺的、字节不一样的、软链、带可执行位的。"""
    problems = []
    existing = set()
    if SUPPORT_DIR.is_symlink():
        return [f"{SUPPORT_DIR} 是软链"]
    if SUPPORT_DIR.exists() and not SUPPORT_DIR.is_dir():
        return [f"{SUPPORT_DIR} 不是目录"]
    for path in sorted(SUPPORT_DIR.rglob("*")) if SUPPORT_DIR.is_dir() else []:
        rel = path.relative_to(SUPPORT_DIR).as_posix()
        if path.is_symlink():
            problems.append(f"{SUPPORT_NAME}/{rel} 是软链（copySupport 见到就报错）")
            existing.add(rel)
        elif path.is_dir():
            continue
        elif path.is_file():
            existing.add(rel)
            if rel not in files:
                problems.append(f"{SUPPORT_NAME}/{rel} 不是生成的文件：删掉它")
                continue
            if path.read_bytes() != files[rel]:
                problems.append(f"{SUPPORT_NAME}/{rel} 和现在重新生成的不一样")
            if path.stat().st_mode & 0o111:
                problems.append(f"{SUPPORT_NAME}/{rel} 带可执行位：附件里都该是 0644")
        else:
            problems.append(f"{SUPPORT_NAME}/{rel} 不是普通文件")
    for rel in sorted(files):
        if rel not in existing:
            problems.append(f"{SUPPORT_NAME}/{rel} 缺了")
    return problems


def write_support(files):
    """把附件写进 engine/cli/octave-support/：已经一字不差、权限也对的文件不动，其余的逐个原子替换。
    目录里多出来的文件不替人删：报错，让人看过再删。"""
    extras = [item for item in support_problems(files) if "不是生成的文件" in item]
    if extras:
        fail("附件目录里有生成器不认识的文件（留着会被打进引擎包、叠进工具目录），先删掉它们再重新生成：\n  " + "\n  ".join(extras))
    for rel in sorted(files):
        path = SUPPORT_DIR / rel
        if path.is_file() and not path.is_symlink() and path.read_bytes() == files[rel] and not path.stat().st_mode & 0o111:
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.tmp-{os.getpid()}")
        temporary.write_bytes(files[rel])
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    left = support_problems(files)
    if left:
        fail("附件写完还是不对：\n  " + "\n  ".join(left))


def run(options, out):
    plan = build_plan(options["blas"], options["extra"], options["gm_config"], True)
    text, numbers = render(plan, datetime.date.today().isoformat())
    out.parent.mkdir(parents=True, exist_ok=True)
    temporary = out.with_name(f".{out.name}.tmp-{os.getpid()}")
    with open(temporary, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    os.replace(temporary, out)
    log(f"写到 {out}")
    write_support(plan["support"]["files"])
    log(f"附件写到 {SUPPORT_DIR}（{len(plan['support']['files'])} 个文件）")
    print_summary(plan, numbers)
    return 0


def check(options, out):
    if not out.is_file():
        fail(f"{out} 不存在：先不带 --check 跑一次")
    existing = out.read_bytes()
    saved, date = header_options(existing.decode("utf-8"))
    for key, flag in (("blas", "--blas"), ("extra", "--without-extra"), ("gm_config", "--with-gm-config")):
        if options[key + "_given"] and options[key] != saved[key]:
            fail(f"--check 按产物头部记的参数核（{saved}），命令行给的 {flag} 不一样")
    log("[检查] 手上的 .deb：逐个核字节数和 sha256（不联网；缺的、对不上的在这里报）")
    plan = build_plan(saved["blas"], saved["extra"], saved["gm_config"], False)
    text, numbers = render(plan, date)
    log(f"[检查] 从缓存重新算：{len(plan['packages'])} 个包、下载 {numbers['download']} 字节、"
        f"装好 {numbers['installed']} 字节 / {numbers['files']} 个文件（其中附件 {numbers['support_files']} 个 / {numbers['support']} 字节）")
    log("[检查] 闭包、NEEDED、符号版本、pick 规则、裁过的 PKG_ADD 里每个 .oct 都在取了的模块里——都核过（有一条不过，上面就报错了，到不了这里）")
    if text.encode("utf-8") != existing:
        fail(f"{out} 和现在重新算出来的不一样（有人手改了，或者生成器 / 包 / engine/glibc 变了）：重新生成")
    problems = support_problems(plan["support"]["files"])
    if problems:
        fail(f"附件 {SUPPORT_DIR} 和现在重新生成的不一字不差（重新生成；多出来的文件要先删掉）：\n  " + "\n  ".join(problems))
    log(f"[检查] 附件 {SUPPORT_DIR}：{numbers['support_files']} 个文件，和现在重新生成的一字不差")
    log(f"通过：{len(existing)} 字节，sha256 {sha256(existing)}")
    return 0


def main():
    parser = argparse.ArgumentParser(
        description="生成外置 Octave 6.2.0 的包清单 engine/cli/octave-packages.mjs 和附件 engine/cli/octave-support/")
    parser.add_argument("--check", action="store_true",
                        help="只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新生成的一字不差")
    parser.add_argument("--blas", choices=sorted(BLAS_SETS), default="reference", help="BLAS / LAPACK 用哪一套（默认 reference，参考实现）")
    parser.add_argument("--without-extra", action="store_true",
                        help="不带数值计算常用的三条模块闭包（glpk / qhull / sundials；默认带）")
    parser.add_argument("--with-gm-config", action="store_true", help="带上 GraphicsMagick 的配置文件（要启动器另设 MAGICK_CONFIGURE_PATH）")
    parser.add_argument("--out", type=Path, default=OUTPUT, help=f"产物（默认 {OUTPUT.relative_to(ROOT)}）")
    arguments = parser.parse_args()
    options = {
        "blas": arguments.blas, "extra": not arguments.without_extra, "gm_config": arguments.with_gm_config,
        "blas_given": "--blas" in sys.argv, "extra_given": "--without-extra" in sys.argv, "gm_config_given": "--with-gm-config" in sys.argv,
    }
    out = arguments.out.expanduser().resolve()
    return check(options, out) if arguments.check else run(options, out)


if __name__ == "__main__":
    sys.exit(main())
