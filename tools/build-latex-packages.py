#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 LaTeX（XeLaTeX + ctex 中文排版，Debian 11 bullseye 官方包，TeX Live 2020）的包清单生成器：
# 算出要下的 .deb、真实递归 DT_NEEDED 依赖闭包、每个运行时包只取哪些文件、8 个宏包 / 字体载荷的离线解包规则，
# 生成 engine/cli/latex-packages.mjs（外层清单 engine/cli/state.mjs 的 latex 条目从它拿常量）和
# 附件 engine/cli/latex-support/（LICENSES、locale、deps-manifest.json、SOURCES.txt；另带手写的 latex_main.py 与模板）。
#
#   python3 -I tools/build-latex-packages.py            生成（缓存里没有的 .deb 从公开源下载并核对）
#   python3 -I tools/build-latex-packages.py --check    只核对、不联网：缓存里的 .deb 和清单一致、生成物和现在重新算的一字不差
#
# 形态（1.7.5；只做 LaTeX 自身，不改共享文件）：
#   · 借外置 Python（runtime / requires: python；默认 glibc 2.31 套，bullseye 的 xetex 最高只要 GLIBC_2.29）。
#   · 安装器（archive: "files" + extraPackages，现有机制不用改就能工作）：
#       packages（8 个宏包 / 字体包）     整包下载、校验、原样落到工具目录 payload/debs/（只读载荷留底）；
#       extraPackages（15 个运行时包）   texlive-binaries + 真实 NEEDED 闭包里的 14 个库包；只取
#                                        bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 和 lib/<SONAME>，解完删 .deb。
#   · 首次项目运行（或换项目 / 清理项目依赖后）：latex_main.py 用 Python 标准库 ar + tar 把 payload/debs
#     里的 .deb 离线解到 $ZCODE_CLI_DEPS（latex-texmf），生成 fonts.conf、ls-R，第一次编译时生成 xelatex.fmt。
#     换项目 = 再离线解一遍；不自动删旧数据（只清冒充 pzdr.tfm 的遗留副本、重生成被手改的 ls-R）。
#   · 所有来源都是公开官方归档 / 国内镜像（archive.debian.org + 华为云 / 清华 TUNA / 南大），每个包四个地址；
#     哪个来源下回来的都按 bytes / sha256 核对。版本钉死：换版本只改下面 PACKAGES，然后重新生成。
#
# 依赖闭包（按 ELF 的 DT_NEEDED 从 xetlatex / xdvipdfmx / kpsewhich 递归算，不写死）：
#   02/06 文档列 13 个库；09 真机记录说还缺 7 个间接库（libuuid1、libexpat1、libffi7、libmount1、libpcre3、
#   libselinux1、libblkid1）。重新从三个入口的 DT_NEEDED 逐层走：
#     xetex -> libharfbuzz -> libglib-2.0 -> libpcre.so.3（bullseye glib 2.66 用 PCRE1；pcre2-8 是 trixie 那套）；
#     xetex -> libfontconfig -> libexpat.so.1 / libuuid.so.1；libfreetype -> libbrotlidec/common；
#     libicuuc -> libicudata；其余是 libharfbuzz/libgraphite2/libTECkit/libpng/libkpathsea/libpaper。
#   真实闭包是 16 个 .so、14 个库包（不含 libpcre2-8-0 / libffi7 / libmount1 / libselinux1 / libblkid1：
#   那 5 个只有把 libglib2.0-0 包里没被 NEEDED 的 libgio / libgobject 也一起带上时才会出现——09 的
#   latex-full/lib 里整包拷了 5 个 glib 库，所以闭包多出 gio -> mount / selinux -> blkid、gobject -> ffi）。
#   生成器只按三个入口的 NEEDED 走到底，不硬编码；算出来的库名 / 包名和下面 EXPECTED_LIB_NAMES /
#   EXPECTED_LIB_PACKAGES 对不上就报错。
#
# 运行时库文件按 SONAME 落盘：Debian 包里的真文件名带完整版本号（libicuuc.so.67.1），程序要的是
#   SONAME（libicuuc.so.67）；解包器不落软链，所以 pick 用 exact 指向真文件、dest 改成 SONAME，落 lib/<SONAME>。
#
# texlive-fonts-recommended 只解出 fonts/tfm/adobe/zapfding/pzdr.tfm：hyperref 的 XeTeX 驱动无条件加载
#   \font\XeTeXLink@font=pzdr，缺这个真实 TFM 就编译失败；只取这 1 个文件，不拿别的字体冒充，也不保留旧补丁。
#   生成器在清单里给它的相对路径钉了 sha256，latex_main.py 复用已有项目依赖目录时按内容核对（防止同大小冒充）。
#
# 许可：23 个被取 / 被保留的包，每个的 usr/share/doc/<包>/copyright 原文都放进附件 LICENSES/<包>_copyright。
# locale：附件 locale/C.UTF-8/ 从 engine/cli/jdk-support/locale/C.UTF-8/ 原样拷 12 个文件（同一份 Debian 11
#   libc-bin 2.31 的 C.UTF-8 数据，逐文件核 sha256），启动器见到工具目录下真实 locale/ 就把 LOCPATH 指过去。
# 模板：share/latex/fonts.conf.in（首次解包时填成 $ZCODE_CLI_DEPS/etc/fonts/fonts.conf）、
#   share/latex/templates/ctexart.tex（最小中文模板）。这两样和 bin/latex_main.py 是手写文件，生成器只核
#   存在 / 权限 / 是否被意外改动（哈希写进 SOURCES.txt，--check 会对照）。
#
# 下载缓存在 ~/.zcode-android/deps-cache/latex-bullseye/（环境变量 ZCODE_DEPS_CACHE 可改；下过的、校验值对得上的不重下）。
import argparse
import gzip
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
JDK_SUPPORT = ROOT / "engine" / "cli" / "jdk-support"
CACHE = (
    Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser()
    / "latex-bullseye"
)
OUTPUT = ROOT / "engine" / "cli" / "latex-packages.mjs"
SUPPORT_DIR = ROOT / "engine" / "cli" / "latex-support"
SUPPORT_NAME = "latex-support"
GENERATOR = "tools/build-latex-packages.py"
MANIFEST_REL = "share/latex/deps-manifest.json"
STATIC_SUPPORT_FILES = (
    "bin/latex_main.py",
    "share/latex/fonts.conf.in",
    "share/latex/templates/ctexart.tex",
)
LOCALE_REL = "locale/C.UTF-8"
LOCALE_FILES = 12
TREE_REL = "share/texlive/texmf-dist"
LATEX_VERSION = "2020.20210202-3"
TEXLIVE_VERSION = "2020"
DEPS_SUBDIR = "latex-texmf"

# 来源：三个国内镜像（和 Octave 同一组，用户定的）+ 归档站兜底。顺序就是清单里的顺序。
MIRROR_BASES = (
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
    "https://mirror.nju.edu.cn/debian/",
)
ARCHIVE_BASE = "https://archive.debian.org/debian/"
BASES = MIRROR_BASES + (ARCHIVE_BASE,)

# 23 个 Debian 11（bullseye）arm64 官方包：版本 / 归档路径 / 字节 / sha256 取自 bullseye main arm64 的
# Packages 索引（2026-12-20 核对；archive.debian.org 与三个镜像上的字节一致）。
PACKAGES = {
    # ── 载荷：整包保留到工具目录 payload/debs/，首次项目运行时离线解包 ──
    "texlive-base": {
        "version": "2020.20210202-3",
        "path": "pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
        "bytes": 20842444,
        "sha256": "79f084832a40e29f281ebc6f3e66a8f641bbb93c3ae7b45179b08b0168b7a785",
    },
    "texlive-latex-base": {
        "version": "2020.20210202-3",
        "path": "pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
        "bytes": 1119676,
        "sha256": "3b5431c79e2758eed85858e42479e75d4fc69f2649ab787c4d3750b58bceea16",
    },
    "texlive-latex-recommended": {
        "version": "2020.20210202-3",
        "path": "pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
        "bytes": 14502668,
        "sha256": "57d8c79223adc451dd8dbe028601a8610a9e795b2cd799aed2dd89caf9bf0957",
    },
    "texlive-xetex": {
        "version": "2020.20210202-3",
        "path": "pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
        "bytes": 12542520,
        "sha256": "e6e87a414abdff8deb9978bc07310df475cc8819dd6f3bdf9ddacf9c5c231b3f",
    },
    "texlive-lang-cjk": {
        "version": "2020.20210202-2",
        "path": "pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
        "bytes": 1165780,
        "sha256": "db951f96eaf3d489bba95414d91748f89d0d496751a6c69eabe983d3b9e6a74f",
    },
    "texlive-lang-chinese": {
        "version": "2020.20210202-2",
        "path": "pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
        "bytes": 46513940,
        "sha256": "e2d39009242cb8b745aa58cc5cfb44943809ab2a17afee8dbe46f46abb16cc25",
    },
    "fonts-lmodern": {
        "version": "2.004.5-6.1",
        "path": "pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
        "bytes": 4540324,
        "sha256": "9c4083207f4dc66f8d2c70d2bbe53eabcbed082ba8ed87f63450708237417387",
    },
    "texlive-fonts-recommended": {
        "version": "2020.20210202-3",
        "path": "pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
        "bytes": 5002112,
        "sha256": "525f68bdc5f36ae9352dde618f8a2daa42df09ddbfaa4d7ed4f26dab5305c6b7",
    },
    # ── 运行时：安装时只取二进制 / 库（解完删 .deb） ──
    "texlive-binaries": {
        "version": "2020.20200327.54578-7+deb11u1",
        "path": "pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
        "bytes": 7568240,
        "sha256": "41fcad16d2ff66823cee1fa65ca5966a1744d676c955ba0087a8d4e4fc4ecb9b",
    },
    "libbrotli1": {
        "version": "1.0.9-2+b2",
        "path": "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
        "bytes": 266964,
        "sha256": "52ca7f90de6cb6576a0a5cf5712fc4ae7344b79c44b8a1548087fd5d92bf1f64",
    },
    "libexpat1": {
        "version": "2.2.10-2+deb11u5",
        "path": "pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
        "bytes": 84128,
        "sha256": "8d20bfd061845bda0321d01accd6f8386ead5b1d7250a585d12b8d5fb1408ffa",
    },
    "libfontconfig1": {
        "version": "2.13.1-4.2",
        "path": "pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
        "bytes": 343668,
        "sha256": "18b13ef8a46e9d79ba6a6ba2db0c86e42583277b5d47f6942f3223e349c22641",
    },
    "libfreetype6": {
        "version": "2.10.4+dfsg-1+deb11u1",
        "path": "pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
        "bytes": 392932,
        "sha256": "b25f1c148498dd2b49dc30da0a2b2537a7bd0cb34afb8ea681dd145053c9a3f8",
    },
    "libglib2.0-0": {
        "version": "2.66.8-1+deb11u4",
        "path": "pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
        "bytes": 1289288,
        "sha256": "6acd43e7296d0f1baceb582bf323fffa6ce4d428f6ee88d9ebc0a45d9001a399",
    },
    "libgraphite2-3": {
        "version": "1.3.14-1",
        "path": "pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
        "bytes": 75560,
        "sha256": "473362a74ba74ae630fc43675460fb5a1058564a635a301875e00f1c6f9b27cb",
    },
    "libharfbuzz0b": {
        "version": "2.7.4-1",
        "path": "pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
        "bytes": 1444764,
        "sha256": "d9f0345391cc661503d1508ccd318b3db48add354e706cf9d66fa16bf99e2d03",
    },
    "libicu67": {
        "version": "67.1-7",
        "path": "pool/main/i/icu/libicu67_67.1-7_arm64.deb",
        "bytes": 8467172,
        "sha256": "776303db230b275d8a17dfe8f0012bf61093dfc910f0d51f175be36707686efe",
    },
    "libkpathsea6": {
        "version": "2020.20200327.54578-7+deb11u1",
        "path": "pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
        "bytes": 169612,
        "sha256": "5a1c8c80a5f7b274841199a9a95692d51548b64356e3cef51cc3a33ab3c95095",
    },
    "libpaper1": {
        "version": "1.1.28+b1",
        "path": "pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
        "bytes": 21364,
        "sha256": "434b598249ceb4dda0eafd5d098bf53ae6b14aff3414419dc9285bb39b8f58cf",
    },
    "libpcre3": {
        "version": "2:8.39-13",
        "path": "pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
        "bytes": 318400,
        "sha256": "21cac4064a41dbc354295c437f37bf623f9004513a97a6fa030248566aa986e9",
    },
    "libpng16-16": {
        "version": "1.6.37-3",
        "path": "pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
        "bytes": 288696,
        "sha256": "f5f61274aa5f71b9e44b077bd7b9fa9cd5ff71d8b8295f47dc1b2d45378aa73e",
    },
    "libteckit0": {
        "version": "2.5.10+ds1-3",
        "path": "pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
        "bytes": 292644,
        "sha256": "0bb9ce0ca1df8e13895b6dff590e2c0cd91f1cc0fa32527543613b322b74d5b5",
    },
    "libuuid1": {
        "version": "2.36.1-8+deb11u2",
        "path": "pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
        "bytes": 83444,
        "sha256": "2b3df73a725c3fe4ec8565ec04124e556122370fc63fd7886f7dfa25092df0ba",
    },
}

PAYLOAD_ORDER = (
    "texlive-base",
    "texlive-latex-base",
    "texlive-latex-recommended",
    "texlive-xetex",
    "texlive-lang-cjk",
    "texlive-lang-chinese",
    "fonts-lmodern",
    "texlive-fonts-recommended",
)
RUNTIME_ORDER = (
    "texlive-binaries",
    "libbrotli1",
    "libexpat1",
    "libfontconfig1",
    "libfreetype6",
    "libglib2.0-0",
    "libgraphite2-3",
    "libharfbuzz0b",
    "libicu67",
    "libkpathsea6",
    "libpaper1",
    "libpcre3",
    "libpng16-16",
    "libteckit0",
    "libuuid1",
)
PACKAGE_ORDER = PAYLOAD_ORDER + RUNTIME_ORDER
PAYLOAD_SET = set(PAYLOAD_ORDER)
RUNTIME_SET = set(RUNTIME_ORDER)

# 载荷 .deb 的离线解包规则（和 bin/latex_main.py 一个口径：subtree / dest / exclude，glob 同 tar.mjs）。
# 只解宏包、字体、texmf.cnf / dvipdfmx.cfg / ls-R 需要的部分；doc / source / Perl 脚本（scripts）不要。
PAYLOAD_RULES = {
    "texlive-base": [
        {
            "subtree": "usr/share/texlive/texmf-dist",
            "dest": TREE_REL,
            "exclude": ["doc/**", "source/**", "scripts/**", "texdoc/**", "texdoctk/**"],
        },
    ],
    "texlive-latex-base": [
        {
            "subtree": "usr/share/texlive/texmf-dist",
            "dest": TREE_REL,
            "exclude": ["doc/**", "source/**", "scripts/**"],
        },
    ],
    "texlive-latex-recommended": [
        {
            "subtree": "usr/share/texlive/texmf-dist",
            "dest": TREE_REL,
            "exclude": ["doc/**", "source/**", "scripts/**"],
        },
    ],
    "texlive-xetex": [
        {
            "subtree": "usr/share/texlive/texmf-dist",
            "dest": TREE_REL,
            "exclude": ["doc/**", "source/**", "scripts/**"],
        },
    ],
    "texlive-lang-cjk": [
        {
            "subtree": "usr/share/texlive/texmf-dist",
            "dest": TREE_REL,
            "exclude": ["doc/**", "source/**", "scripts/**"],
        },
    ],
    "texlive-lang-chinese": [
        {"subtree": "usr/share/texlive/texmf-dist/tex", "dest": TREE_REL + "/tex"},
        {
            "subtree": "usr/share/texlive/texmf-dist/fonts/opentype/public/fandol",
            "dest": TREE_REL + "/fonts/opentype/public/fandol",
        },
    ],
    "fonts-lmodern": [
        {
            "subtree": "usr/share/texmf/fonts/opentype/public/lm",
            "dest": TREE_REL + "/fonts/opentype/public/lm",
        },
        {
            "subtree": "usr/share/texmf/fonts/opentype/public/lm-math",
            "dest": TREE_REL + "/fonts/opentype/public/lm-math",
        },
    ],
    # 只取 hyperref / XeTeX 驱动需要的 Zapf Dingbats 度量文件 pzdr.tfm（该目录里也只有这一个文件）。
    "texlive-fonts-recommended": [
        {
            "subtree": "usr/share/texlive/texmf-dist/fonts/tfm/adobe/zapfding",
            "dest": TREE_REL + "/fonts/tfm/adobe/zapfding",
        },
    ],
}

# 运行时从 texlive-binaries 取的三个真 ELF（xetex 改名成 xelatex：argv[0] / -fmt=xelatex 决定格式名）。
BINARIES = (
    ("usr/bin/xetex", "bin/xelatex"),
    ("usr/bin/xdvipdfmx", "bin/xdvipdfmx"),
    ("usr/bin/kpsewhich", "bin/kpsewhich"),
)

# 真实闭包（从三个入口 DT_NEEDED 递归算；生成时和它逐项核，不一致就报错）。
EXPECTED_LIB_NAMES = (
    "libTECkit.so.0",
    "libbrotlicommon.so.1",
    "libbrotlidec.so.1",
    "libexpat.so.1",
    "libfontconfig.so.1",
    "libfreetype.so.6",
    "libglib-2.0.so.0",
    "libgraphite2.so.3",
    "libharfbuzz.so.0",
    "libicudata.so.67",
    "libicuuc.so.67",
    "libkpathsea.so.6",
    "libpaper.so.1",
    "libpcre.so.3",
    "libpng16.so.16",
    "libuuid.so.1",
)
EXPECTED_LIB_PACKAGES = (
    "libbrotli1",
    "libexpat1",
    "libfontconfig1",
    "libfreetype6",
    "libglib2.0-0",
    "libgraphite2-3",
    "libharfbuzz0b",
    "libicu67",
    "libkpathsea6",
    "libpaper1",
    "libpcre3",
    "libpng16-16",
    "libteckit0",
    "libuuid1",
)
EXPECTED_APP_USED = (
    "libc.so.6",
    "libdl.so.2",
    "libgcc_s.so.1",
    "libm.so.6",
    "libpthread.so.0",
    "libstdc++.so.6",
    "libz.so.1",
)
EXPECTED_PAYLOAD_FILES = 6241
EXPECTED_PAYLOAD_BYTES = 90840016
EXPECTED_PAYLOAD_LINKS = 219
# 这些小文件除了大小还要在复用依赖目录时核对内容 sha256（防同大小冒充 / 旧临时补丁被当成正确内容）。
CONTENT_VERIFY_PACKAGES = ("texlive-fonts-recommended",)
EXPECTED_PAYLOAD_CHECKSUMS = {
    "fonts/tfm/adobe/zapfding/pzdr.tfm": "6b4254217851e285d1d5c6dfe677284396eeffc59f709ad775404b76dc99d513",
}

# ELF 解析（只读字节，不执行）：和 tools/build-octave-packages.py 同一套规矩。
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
LOADER_FILE = "ld-2.31.so"
OPTIONAL_WEAK = re.compile(
    r"^(_ITM_(de)?registerTMCloneTable|__gmon_start__|_Jv_RegisterClasses|__cxa_finalize"
    r"|__pthread_key_create|pthread_[a-z_]+)$"
)
INTERP = "/lib/ld-linux-aarch64.so.1"
PAGE_16K = 16 * 1024
MAX_SYMBOLS = 5_000_000


def log(text=""):
    print(text, flush=True)


def fail(text):
    raise SystemExit("出错：%s" % text)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def mb(size):
    return "%.1f MB" % (size / 1048576.0)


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
            fail("动态符号表大得离谱（%d 条），多半是解析错了" % count)
        self.symbols = []
        if symtab_offset is not None:
            for index in range(count):
                item = symtab_offset + 24 * index
                self.symbols.append((text(u32(item)), data[item + 4] >> 4, data[item + 5] & 3, u16(item + 6)))

        self.versym = None
        if at(DT_VERSYM) is not None and self.symbols:
            table = at(DT_VERSYM)
            self.versym = [u16(table + 2 * index) for index in range(len(self.symbols))]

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

        self.defined = {}
        self.undefined = []
        for index, (name, bind, visibility, shndx) in enumerate(self.symbols):
            if not name:
                continue
            version = (self.versym[index] & 0x7FFF) if self.versym is not None else 1
            if shndx == SHN_UNDEF:
                if bind != STB_GLOBAL and bind != STB_WEAK:
                    continue
                self.undefined.append((name, bind, version))
            elif bind in (STB_GLOBAL, STB_WEAK) and visibility not in (STV_INTERNAL, STV_HIDDEN):
                self.defined.setdefault(name, set()).add(version)


def elf_of(data):
    if len(data) < 64 or data[:4] != ELF_MAGIC or data[4] != 2 or data[5] != 1:
        return None
    return Elf(data)


def urls_for(path):
    return [base + path for base in BASES]


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-latex-packages"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


def obtain(name, allow_download):
    info = PACKAGES[name]
    filename = info["path"].rsplit("/", 1)[1]
    path = CACHE / filename
    if path.is_file():
        data = path.read_bytes()
        if len(data) == info["bytes"] and sha256(data) == info["sha256"]:
            return data
        if not allow_download:
            fail("缓存里的 %s 和清单对不上（删掉它，再不带 --check 跑一次重新下）" % path)
        log("  缓存里的 %s 和清单对不上，重新下载" % filename)
    elif not allow_download:
        fail("缓存里没有 %s（%s）：先不带 --check 跑一次把它下下来" % (filename, CACHE))
    problems = []
    for url in urls_for(info["path"]):
        try:
            log("  下载 %s" % url)
            data = download(url)
        except Exception as error:  # noqa: BLE001 —— 换下一个地址，最后一起报
            problems.append("%s: %s" % (url, error))
            continue
        if len(data) != info["bytes"] or sha256(data) != info["sha256"]:
            problems.append(
                "%s: 下回来的字节和清单对不上（%d 字节，sha256 %s）" % (url, len(data), sha256(data)[:16])
            )
            continue
        CACHE.mkdir(parents=True, exist_ok=True)
        temporary = CACHE / (".%s.part-%d" % (filename, os.getpid()))
        temporary.write_bytes(data)
        os.replace(str(temporary), str(path))
        return data
    fail("%s 没下下来：\n  " % name + "\n  ".join(problems))


def sanitize_path(raw):
    if "\0" in raw:
        fail("归档里有带空字节的路径名")
    unified = raw.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
        fail("归档里有绝对路径：%s" % raw)
    if ".." in [part for part in unified.split("/") if part]:
        fail("归档里有带 .. 的路径：%s" % raw)
    return "/".join(part for part in unified.split("/") if part not in ("", "."))


class Entry(object):
    __slots__ = ("kind", "link", "size", "mode")

    def __init__(self, kind, link, size, mode):
        self.kind, self.link, self.size, self.mode = kind, link, size, mode


def in_lib_dir(path):
    return path.startswith(("lib/", "usr/lib/")) and ".so" in posixpath.basename(path)


def deb_body(data, name):
    if data[:8] != b"!<arch>\n":
        fail("%s 不是 ar 归档" % name)
    offset, body, member = 8, None, None
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        if header[58:60] != b"`\n":
            fail("%s 的 ar 头坏了" % name)
        if not header[48:58].strip().isdigit():
            fail("%s 的 ar 头里成员大小不是数字" % name)
        size = int(header[48:58].decode("ascii").strip())
        field = header[:16].decode("ascii").strip().rstrip("/")
        if field.startswith("data.tar"):
            body, member = data[offset + 60:offset + 60 + size], field
        offset += 60 + size + (size % 2)
    if body is None:
        fail("%s 里没有 data.tar" % name)
    if member.endswith(".xz"):
        return lzma.decompress(body)
    if member.endswith(".gz"):
        return gzip.decompress(body)
    fail("%s 的 data.tar 用的是不认识的压缩（%s）" % (name, member))


class Deb(object):
    """一个 .deb：文件表（路径 -> 类型 / 链接目标 / 字节数 / 权限）、ELF 动态信息、copyright 原文。只在内存里打开。"""

    def __init__(self, name, allow_download):
        self.name = name
        data = obtain(name, allow_download)
        self.path = CACHE / PACKAGES[name]["path"].rsplit("/", 1)[1]
        self.entries = {}
        self.elves = {}
        self.sha256s = {}
        self.copyright = None
        parse_elf = name in RUNTIME_SET
        hash_contents = name in CONTENT_VERIFY_PACKAGES
        copyright_path = "usr/share/doc/%s/copyright" % name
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
                    fail("%s 里有解包器不认的条目：%s（类型 %r）" % (name, path, item.type))
                self.entries[path] = Entry(kind, item.linkname if kind in ("l", "h") else "", item.size, item.mode)
                if kind == "f" and path == copyright_path:
                    handle = tar.extractfile(item)
                    if handle is not None:
                        self.copyright = handle.read()
                elif kind == "f" and parse_elf and (
                    in_lib_dir(path) or item.mode & 0o111 or path.startswith("usr/bin/")
                ):
                    handle = tar.extractfile(item)
                    if handle is not None:
                        head = handle.read(4)
                        if head == ELF_MAGIC:
                            elf = elf_of(head + handle.read())
                            if elf is not None:
                                self.elves[path] = elf
                if kind == "f" and hash_contents:
                    handle = tar.extractfile(item)
                    if handle is not None:
                        self.sha256s[path] = sha256(handle.read())

    def resolve(self, path):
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


def load_glibc():
    if not GLIBC_MANIFEST.is_file():
        fail("找不到 %s（App 自带的 glibc 运行库）" % GLIBC_MANIFEST)
    manifest = json.loads(GLIBC_MANIFEST.read_text(encoding="utf-8"))
    have = {}
    for name in sorted(manifest):
        path = GLIBC_DIR / name
        if not path.is_file():
            fail("%s 里缺 %s（manifest.json 里有它）" % (GLIBC_DIR, name))
        data = path.read_bytes()
        if sha256(data) != manifest[name]:
            fail("%s 和 manifest.json 里的 sha256 对不上（被换过？）" % path)
        have[name] = data
    return have


def glob_regex(pattern):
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


def payload_stats(deb, rules):
    """按规则算一个载荷包会解出多少普通文件 / 字节、跳过多少条链接；同时返回落盘路径清单（查冲突）。"""
    files = []
    links = 0
    matched = set()
    for rule in rules:
        excludes = [glob_regex(pattern) for pattern in rule.get("exclude", [])]
        for path in sorted(deb.entries):
            if path in matched or path == rule["subtree"] or not inside(rule["subtree"], path):
                continue
            entry = deb.entries[path]
            if entry.kind == "d":
                continue
            inner = path[len(rule["subtree"]):].lstrip("/")
            if not inner or any(pattern.match(inner) for pattern in excludes):
                continue
            matched.add(path)
            if entry.kind in ("l", "h"):
                links += 1
                continue
            if entry.kind != "f":
                fail("%s 里有不支持的条目：%s" % (deb.name, path))
            dest = posixpath.join(rule["dest"], inner)
            if not dest.startswith(TREE_REL + "/"):
                fail("%s 的解包目标不在 %s 下面：%s" % (deb.name, TREE_REL, dest))
            files.append((dest, path, entry.size))
    return files, links


def build_plan(allow_download):
    debs = {}
    for name in PACKAGE_ORDER:
        debs[name] = Deb(name, allow_download)

    # ── 载荷：统计 + 目标冲突检查 ──
    payload = []
    payload_dests = {}
    total_payload_files = 0
    total_payload_bytes = 0
    total_payload_links = 0
    for name in PAYLOAD_ORDER:
        deb = debs[name]
        files, links = payload_stats(deb, PAYLOAD_RULES[name])
        if not files:
            fail("载荷 %s 的解包规则一个文件都没取到" % name)
        for dest, path, size in files:
            if dest in payload_dests:
                fail("解包目标冲突：%s（%s 和 %s）" % (dest, payload_dests[dest], name))
            payload_dests[dest] = "%s:%s" % (name, path)
        file_bytes = sum(size for _dest, _path, size in files)
        # 完整文件清单（相对 texmf-dist 的路径 + 字节数）：latex_main.py 复用已有项目依赖目录时逐项核对，
        # 少一个非关键宏包 / 字体或大小不对就自动受控重解一次（不用每次把 90 MB 全哈希一遍）。
        inventory = sorted(
            (dest[len(TREE_REL) + 1:], size)
            for dest, _path, size in files
        )
        checksums = []
        if name in CONTENT_VERIFY_PACKAGES:
            for dest, path, _size in files:
                digest = deb.sha256s.get(path)
                if digest is None:
                    fail("载荷 %s 里的 %s 读不出内容，算不了 sha256" % (name, path))
                checksums.append([dest[len(TREE_REL) + 1:], digest])
            checksums.sort(key=lambda item: item[0])
        payload.append(
            {
                "name": name,
                "version": PACKAGES[name]["version"],
                "file": PACKAGES[name]["path"].rsplit("/", 1)[1],
                "bytes": PACKAGES[name]["bytes"],
                "sha256": PACKAGES[name]["sha256"],
                "rules": PAYLOAD_RULES[name],
                "files": len(files),
                "fileBytes": file_bytes,
                "linksSkipped": links,
                "dest": "payload/debs/" + PACKAGES[name]["path"].rsplit("/", 1)[1],
                "inventory": [[rel, size] for rel, size in inventory],
                "checksums": checksums,
            }
        )
        total_payload_files += len(files)
        total_payload_bytes += file_bytes
        total_payload_links += links
    if total_payload_files != EXPECTED_PAYLOAD_FILES or total_payload_bytes != EXPECTED_PAYLOAD_BYTES or total_payload_links != EXPECTED_PAYLOAD_LINKS:
        fail(
            "载荷解包统计和钉住的值对不上：%d 个文件 / %d 字节 / %d 链接，应当是 %d / %d / %d"
            % (
                total_payload_files,
                total_payload_bytes,
                total_payload_links,
                EXPECTED_PAYLOAD_FILES,
                EXPECTED_PAYLOAD_BYTES,
                EXPECTED_PAYLOAD_LINKS,
            )
        )
    actual_checksums = {}
    for entry in payload:
        for rel, digest in entry["checksums"]:
            actual_checksums[rel] = digest
    for rel, expected in EXPECTED_PAYLOAD_CHECKSUMS.items():
        actual = actual_checksums.get(rel)
        if actual != expected:
            fail("载荷里的 %s 内容 sha256 对不上：%s，期望 %s（不能拿别的字体冒充）" % (rel, actual, expected))

    # ── App 自带的 glibc（2.31）──
    app = {}
    for name, data in load_glibc().items():
        elf = elf_of(data)
        if elf is not None:
            app[LOADER_SONAME if name == LOADER_FILE else name] = {"path": GLIBC_DIR / name, "elf": elf}

    # ── 运行时：库索引（只从运行时库里找，不让载荷包碰巧满足）──
    index = {}
    by_soname = {}
    for name in RUNTIME_ORDER:
        deb = debs[name]
        for path, entry in deb.entries.items():
            if entry.kind in ("f", "l") and in_lib_dir(path):
                index.setdefault(posixpath.basename(path), []).append((name, path))
            if entry.kind == "f":
                elf = deb.elves.get(path)
                if elf is not None and elf.soname:
                    by_soname.setdefault(elf.soname, []).append((name, path))

    def provider(needed, who):
        finals = set()
        for name, path in by_soname.get(needed, []):
            if name in RUNTIME_SET:
                finals.add((name, path))
        for name, path in index.get(needed, []):
            if name not in RUNTIME_SET:
                continue
            real = debs[name].resolve(path)
            if real is not None:
                finals.add((name, real))
        if len(finals) > 1:
            fail("%s 在两个地方都有（%s），%s 需要它" % (needed, "、".join("%s:%s" % item for item in sorted(finals)), who))
        if finals:
            name, real = finals.pop()
            # 包优先于 App 自带的 glibc（libexpat.so.1 两边都有，按调研 09 把 Debian 的 libexpat1 带在闭包里）
            if name in RUNTIME_SET:
                return ("package", name, real)
        if needed == LOADER_SONAME:
            return ("loader", None)
        if needed in app:
            return ("app", needed)
        return None

    libs = {}
    app_used = {}

    def close(label, package, path, elf):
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
                    if where[0] == "app":
                        app_used.setdefault(needed, set()).add(who)
                    continue
                key = (where[1], where[2])
                if key in libs:
                    libs[key]["via"].add(who)
                    continue
                lib_elf = debs[where[1]].elves.get(where[2])
                if lib_elf is None:
                    fail("%s 需要的 %s 落到了 %s:%s，可它不是 ELF" % (label, needed, where[1], where[2]))
                if lib_elf.soname != needed:
                    fail("%s 要 %s，但 %s:%s 的 SONAME 是 %r" % (label, needed, where[1], where[2], lib_elf.soname))
                libs[key] = {"name": needed, "via": {who}, "elf": lib_elf}
                queue.append((where[1], where[2], lib_elf))
        if missing:
            for key in set(libs) - before:
                del libs[key]
        return missing

    binaries = debs["texlive-binaries"]
    for source, dest in BINARIES:
        entry = binaries.entries.get(source)
        if entry is None or entry.kind != "f":
            fail("texlive-binaries 里没有普通文件 %s" % source)
        elf = binaries.elves.get(source)
        if elf is None:
            fail("texlive-binaries 里的 %s 不是 ELF" % source)
        missing = close(dest, "texlive-binaries", source, elf)
        if missing:
            fail(
                "%s 的依赖闭包不齐（清单的包里没有、App 的 glibc 里也没有）：%s"
                % (
                    source,
                    "、".join("%s（%s 要）" % (needed, "、".join(sorted(who))) for needed, who in sorted(missing.items())),
                )
            )

    actual_lib_names = tuple(sorted(item["name"] for item in libs.values()))
    if actual_lib_names != EXPECTED_LIB_NAMES:
        fail(
            "真实 DT_NEEDED 闭包和钉住的库名对不上：\n  算出 %s\n  期望 %s"
            % ("、".join(actual_lib_names), "、".join(EXPECTED_LIB_NAMES))
        )
    actual_lib_packages = tuple(sorted({key[0] for key in libs}))
    if actual_lib_packages != EXPECTED_LIB_PACKAGES:
        fail(
            "真实 DT_NEEDED 闭包和钉住的库包对不上：\n  算出 %s\n  期望 %s"
            % ("、".join(actual_lib_packages), "、".join(EXPECTED_LIB_PACKAGES))
        )
    actual_app_used = tuple(sorted(app_used))
    if actual_app_used != EXPECTED_APP_USED:
        fail(
            "用到的 App glibc 库和钉住的对不上：%s，期望 %s"
            % ("、".join(actual_app_used), "、".join(EXPECTED_APP_USED))
        )
    if any(name not in RUNTIME_SET for name in actual_lib_packages):
        fail("闭包里出现了载荷包，不对")

    # ── 每个包取什么 ──
    picks = {}

    def add(package, rule):
        picks.setdefault(package, []).append(rule)

    for source, dest in BINARIES:
        add("texlive-binaries", {"exact": source, "dest": dest, "mode": 0o755})
    for (package, path), item in sorted(libs.items(), key=lambda kv: kv[1]["name"]):
        add(package, {"exact": path, "dest": "lib/" + item["name"], "mode": 0o755})

    # ── 模拟解包器过一遍 pick：exact 必须是真文件、落盘路径不冲突、只在 bin/ lib/ 下 ──
    problems = []
    dests = {}
    owners = {}
    taken = {}
    for package in sorted(picks):
        deb = debs[package]
        seen_exact = set()
        files = []
        for rule in picks[package]:
            if rule["exact"] in seen_exact:
                problems.append("%s: 同一条 exact 出现了两次（%s）" % (package, rule["exact"]))
            seen_exact.add(rule["exact"])
            entry = deb.entries.get(rule["exact"])
            if entry is None or entry.kind != "f":
                problems.append("%s: %s 不是包里的真文件——解包器会报缺文件" % (package, rule["exact"]))
                continue
            dest = rule["dest"]
            if not (dest.startswith("bin/") or dest.startswith("lib/")):
                problems.append("%s: %s 不在 bin/ 或 lib/ 下面" % (package, dest))
            if dest in dests:
                problems.append("%s 被写了两遍（%s 和 %s:%s）" % (dest, owners[dest], package, rule["exact"]))
            dests[dest] = (package, rule["exact"], entry.size)
            owners[dest] = "%s:%s" % (package, rule["exact"])
            files.append((dest, rule["exact"], entry.size))
        taken[package] = files
    if problems:
        fail("pick 规则自己就对不上：\n  " + "\n  ".join(problems))

    # ── 装好之后的样子：ELF 硬要求、NEEDED、符号版本、符号 ──
    elves = {
        dest: (package, path, debs[package].elves.get(path))
        for dest, (package, path, _size) in dests.items()
    }
    for dest, (package, path, elf) in sorted(elves.items()):
        label = "%s:%s" % (package, path)
        if elf is None:
            problems.append("%s（->%s）不是 ELF" % (label, dest))
            continue
        if elf.machine != EM_AARCH64:
            problems.append("%s 不是 aarch64（machine=%d）" % (label, elf.machine))
        if elf.type != ET_DYN and not (dest.startswith("bin/") and elf.type == ET_EXEC):
            problems.append("%s 的 ELF 类型是 %d（库必须是 ET_DYN）" % (label, elf.type))
        if elf.align < PAGE_16K:
            problems.append("%s 的加载段只按 %#x 对齐——16 KB 页的手机加载不了" % (label, elf.align))
        if elf.interp not in (None, INTERP):
            problems.append("%s 的加载器是 %r，不是 %s" % (label, elf.interp, INTERP))
        for values in (elf.rpath, elf.runpath):
            for item in values:
                if item.startswith("/"):
                    problems.append("%s 有写死的绝对搜索路径：%s" % (label, item))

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
        label = "%s:%s" % (package, path)
        for needed in elf.needed:
            if needed in app and needed not in providers:
                app_used.setdefault(needed, set()).add(posixpath.basename(path))
            elif needed != LOADER_SONAME and needed not in providers:
                problems.append("%s 需要的 %s 既不在 lib/ 里，也不在 App 的 glibc 里" % (label, needed))
        for library, version_name, _index in elf.verneed:
            giver = providers.get(library)
            if giver is None:
                continue
            if def_index(giver, version_name) is None:
                where = "App 的 glibc" if library in app else "lib/" + library
                problems.append("%s 要 %s 的版本 %s，%s 里那一份没有" % (label, library, version_name, where))
            versions.setdefault(library, set()).add(version_name)
        for symbol, bind, version in elf.undefined:
            weak = bind == STB_WEAK
            stats["weak" if weak else "versioned" if version >= 2 else "unversioned"] += 1
            if version >= 2:
                library, version_name = elf.need_map.get(version, (None, None))
                if library is None:
                    found = version in elf.def_map and version in elf.defined.get(symbol, ())
                    detail = "%s 引用了带版本的符号 %s（版本下标 %d），它自己没有定义这个版本的这个符号" % (label, symbol, version)
                else:
                    found = (symbol, version_name) in defined_versioned
                    detail = "%s 要 %s@%s（版本需求表里记的是 %s），没有哪个库按这个版本定义它" % (label, symbol, version_name, library)
            else:
                found = version in elf.defined.get(symbol, ()) or any(
                    1 in providers[name].defined.get(symbol, ()) or providers[name].versym is None
                    for name in defined_any.get(symbol, [])
                )
                detail = (
                    "%s 引用了不带版本的 %s，" % (label, symbol)
                    + ("提供方只有带版本的（加载器不给不带版本的引用匹配具名版本）" if symbol in defined_any else "闭包里谁都没有定义")
                )
            if found:
                continue
            if weak and OPTIONAL_WEAK.match(symbol):
                weak_missing.setdefault(symbol, set()).add(label)
            elif weak:
                problems.append("%s 的弱引用 %s 在闭包里没有定义（不在已知可选的那几个里）" % (label, symbol))
            else:
                problems.append(detail)
    if problems:
        fail("装好之后的样子核不过：\n  " + "\n  ".join(problems))

    # ── 附件 ──
    support = build_support(
        debs, payload, total_payload_files, total_payload_bytes, total_payload_links, libs, picks, taken, app_used
    )
    for rel in sorted(support["files"]):
        if rel in dests:
            fail("附件 %s/%s 和 pick 要落的同一个文件撞了（%s）" % (SUPPORT_NAME, rel, owners[rel]))

    return {
        "debs": debs,
        "payload": payload,
        "payload_files": total_payload_files,
        "payload_bytes": total_payload_bytes,
        "payload_links": total_payload_links,
        "libs": libs,
        "app_used": app_used,
        "app": app,
        "versions": versions,
        "picks": picks,
        "taken": taken,
        "elves": elves,
        "stats": stats,
        "weak_missing": weak_missing,
        "support": support,
    }


def process_support_static():
    """核手写文件（latex_main.py、模板）：存在、普通文件、没有软链；返回 {相对路径: 字节}。"""
    files = {}
    for rel in STATIC_SUPPORT_FILES:
        path = SUPPORT_DIR / rel
        if path.is_symlink() or not path.is_file():
            fail("附件 %s 里缺手写文件 %s（或者它是软链）" % (SUPPORT_NAME, rel))
        data = path.read_bytes()
        if not data:
            fail("附件 %s 里 %s 是空的" % (SUPPORT_NAME, rel))
        files[rel] = data
    return files


def build_support(debs, payload, payload_files, payload_bytes, payload_links, libs, picks, taken, app_used):
    files = process_support_static()
    static_names = set(STATIC_SUPPORT_FILES)

    # LICENSES：23 个包各自的 copyright 原文
    license_rows = []
    for name in PACKAGE_ORDER:
        deb = debs[name]
        if not deb.copyright:
            fail("%s 包里的 usr/share/doc/%s/copyright 没找到（许可证全文必须有去处）" % (name, name))
        rel = "LICENSES/%s_copyright" % name
        files[rel] = deb.copyright
        license_rows.append({"name": name, "rel": rel, "bytes": len(deb.copyright), "sha256": sha256(deb.copyright)})

    # locale/C.UTF-8/：从 jdk-support 原样拷 12 个，逐个核那边 SOURCES.txt 的 sha256
    locale_dir = JDK_SUPPORT / LOCALE_REL
    sources_text = JDK_SUPPORT / "SOURCES.txt"
    if not locale_dir.is_dir() or not sources_text.is_file():
        fail("找不到 %s（外置 JDK 的附件）：C.UTF-8 的 locale 数据从那里原样拷" % locale_dir)
    documented = {
        name: digest
        for digest, name in re.findall(r"^\s+([0-9a-f]{64})\s+(\S+)\s*$", sources_text.read_text(encoding="utf-8"), re.M)
    }
    locale = []
    for path in sorted(locale_dir.rglob("*")):
        if path.is_dir() and not path.is_symlink():
            continue
        if path.is_symlink() or not path.is_file():
            fail("%s 不是普通文件：附件里不许有软链（copySupport 见到就报错）" % path)
        rel = path.relative_to(locale_dir).as_posix()
        data = path.read_bytes()
        digest = sha256(data)
        if documented.get(rel) != digest:
            fail("%s 的 sha256 和 jdk-support/SOURCES.txt 里记的对不上（那边没有这一项，或者文件被换过）" % path)
        files["%s/%s" % (LOCALE_REL, rel)] = data
        locale.append({"rel": rel, "bytes": len(data), "sha256": digest})
    if len(locale) != LOCALE_FILES:
        fail("%s 里是 %d 个文件，应当是 %d 个" % (locale_dir, len(locale), LOCALE_FILES))

    # deps-manifest.json：载荷清单 + 解包规则（latex_main.py 运行时的唯一依据）
    payload_manifest = []
    for entry in payload:
        payload_manifest.append(
            {
                "name": entry["name"],
                "version": entry["version"],
                "file": entry["file"],
                "bytes": entry["bytes"],
                "sha256": entry["sha256"],
                "dest": entry["dest"],
                "rules": [
                    {
                        "subtree": rule["subtree"],
                        "dest": rule["dest"],
                        **({"exclude": list(rule["exclude"])} if rule.get("exclude") else {}),
                    }
                    for rule in entry["rules"]
                ],
                "files": entry["files"],
                "fileBytes": entry["fileBytes"],
                "linksSkipped": entry["linksSkipped"],
                "inventory": [[rel, size] for rel, size in entry["inventory"]],
                "checksums": [[rel, digest] for rel, digest in entry["checksums"]],
            }
        )
    manifest = {
        "schema": 1,
        "generator": GENERATOR,
        "version": LATEX_VERSION,
        "texlive": TEXLIVE_VERSION,
        "packagesSha256": fingerprint(PACKAGE_ORDER),
        "tree": TREE_REL,
        "var": "var/texmf",
        "fontconfig": "etc/fonts/fonts.conf",
        "fontCache": "var/fontconfig-cache",
        "lsR": TREE_REL + "/ls-R",
        "payload": payload_manifest,
        "totals": {
            "packages": len(payload_manifest),
            "files": payload_files,
            "bytes": payload_bytes,
            "linksSkipped": payload_links,
        },
    }
    manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    files[MANIFEST_REL] = manifest_text.encode("utf-8")

    # SOURCES.txt（不依赖总附件字节数，避免循环；自己本身也算在附件里）
    sources = support_sources_text(
        debs, payload, payload_files, payload_bytes, payload_links, license_rows, locale, files, static_names,
        libs, picks, taken, app_used,
    )
    files["SOURCES.txt"] = sources.encode("utf-8")

    return {
        "files": files,
        "static": static_names,
        "locale": locale,
        "licenses": license_rows,
        "manifest": manifest,
        "manifestText": manifest_text,
    }


def support_sources_text(debs, payload, payload_files, payload_bytes, payload_links, license_rows, locale, files, static_names, libs, picks, taken, app_used):
    lines = []
    w = lines.append
    w("外置 LaTeX（XeLaTeX + ctex，Debian 11 bullseye / TeX Live 2020）的来源说明")
    w("（engine/cli/latex-support/SOURCES.txt，由 tools/build-latex-packages.py 生成，不要手改）。")
    w("")
    w("装的是什么（借外置 Python 运行，默认 glibc 2.31 套：bullseye 的 xetex / xdvipdfmx 最高只要 GLIBC_2.29）：")
    w("  · 运行时：texlive-binaries 里的 xetex（落盘改名 bin/xelatex）、xdvipdfmx、kpsewhich + 真实 DT_NEEDED 闭包里的 14 个库包（共 %d 个包）；" % len(RUNTIME_ORDER))
    w("    只取二进制 / 库的真文件（按 SONAME 落到 lib/<SONAME>），解完删 .deb；")
    w("  · 载荷：%d 个宏包 / 字体包的原始 .deb 原样留在工具目录 payload/debs/（只读），首次项目运行时由" % len(payload))
    w("    bin/latex_main.py 用 Python 标准库 ar + tar 离线解到项目依赖目录 $ZCODE_CLI_DEPS（latex-texmf）；")
    w("    deps-manifest.json 带 %s 个解出文件的完整清单（相对路径 + 字节数），复用已有目录时逐项核存在与大小，" % format(payload_files, ","))
    w("    其中 hyperref / XeTeX 需要的 pzdr.tfm 还按 sha256 核对内容；缺文件 / 大小或内容不对就自动离线重解一次，")
    w("    手改的 ls-R 会按实际文件树重新生成，冒充 pzdr.tfm 的旧临时补丁副本会被清掉；")
    w("    不每次做 %s 全哈希，也不删其它旧数据；" % mb(payload_bytes))
    w("  · 附件（本目录）：bin/latex_main.py、locale/C.UTF-8/、模板、LICENSES/、deps-manifest.json、SOURCES.txt。")
    w("")
    w("版本钉死：TeX Live %s（Debian 11 的 TeX 包 2020.20210202-*，texlive-binaries 2020.20200327.54578-7+deb11u1）；" % TEXLIVE_VERSION)
    w("不升版、不联网装宏包（没有 tlmgr / Perl），要新宏包另立新工具。")
    w("")
    w("来源（每个包四个公开来源，按顺序；任何一处下回来的字节都按 bytes / sha256 核对）：")
    for base in BASES:
        w("  %s" % base)
    w("当前全部 %d 个包（顺序：载荷 %d + 运行时 %d）：" % (len(PACKAGE_ORDER), len(PAYLOAD_ORDER), len(RUNTIME_ORDER)))
    w("")
    w("  包名 | 版本 | 归档路径 | 字节 | sha256")
    w("  " + "-" * 110)
    for name in PACKAGE_ORDER:
        info = PACKAGES[name]
        w("  %s | %s | %s | %d | %s" % (name, info["version"], info["path"], info["bytes"], info["sha256"]))
    w("")
    w("下载地址（%s + 文件名）：" % " / ".join(BASES))
    for name in PACKAGE_ORDER:
        info = PACKAGES[name]
        w("  %s:" % name)
        for url in urls_for(info["path"]):
            w("    %s" % url)
    w("")
    w("载荷（%d 个 .deb -> 工具目录 payload/debs/<文件名>；首次项目运行 / 换项目 / 清理后离线解到 $ZCODE_CLI_DEPS）：" % len(payload))
    for entry in payload:
        w(
            "  %s %s -> payload/debs/%s（%d 字节；解出 %d 个文件 / %d 字节，跳过 %d 条软链）"
            % (entry["name"], entry["version"], entry["file"], entry["bytes"], entry["files"], entry["fileBytes"], entry["linksSkipped"])
        )
        for rule in entry["rules"]:
            note = "；排除 " + "、".join(rule["exclude"]) if rule.get("exclude") else ""
            w("      %s -> %s%s" % (rule["subtree"], rule["dest"], note))
    w(
        "  合计：%d 个载荷包，解出 %d 个文件 / %d 字节，跳过 %d 条软链（doc / source / scripts 不要；"
        % (len(payload), payload_files, payload_bytes, payload_links)
    )
    w("  texlive-fonts-recommended 只取 fonts/tfm/adobe/zapfding/pzdr.tfm（1528 字节，sha256 %s）："
      % EXPECTED_PAYLOAD_CHECKSUMS["fonts/tfm/adobe/zapfding/pzdr.tfm"])
    w("  软链不落盘：texlive-base 的 language.dat* / fmtutil.cnf / updmap.cfg（指向 /var/lib/texmf 的软链）、")
    w("  texlive-lang-cjk 的 fonts/cmap/adobemapping 212 条（指向 poppler-data，未带）；xelatex.ini 不读 language.dat，")
    w("  直接 xetex -ini 生成 xelatex.fmt；adobemapping 若在真机报 CJK CMap 缺失，需另立工具补 poppler-data（未核）。）")
    w("")
    w("运行时（%d 个 .deb：texlive-binaries + 真实 DT_NEEDED 闭包里的 14 个库包；只取下面的文件，解完删 .deb）：" % len(RUNTIME_ORDER))
    for name in RUNTIME_ORDER:
        info = PACKAGES[name]
        w("  %s %s（下载 %d 字节）" % (name, info["version"], info["bytes"]))
        if name == "texlive-binaries":
            for source, dest in BINARIES:
                w("      %s -> %s（真 ELF）" % (source, dest))
        else:
            w("      见 engine/cli/latex-packages.mjs 的 LATEX_RUNTIME_PACKAGES.pick（lib/<SONAME>）")
    w("")
    w("依赖闭包（从 bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 的 ELF DT_NEEDED 递归算，不写死）：")
    w("  入口：usr/bin/xetex -> bin/xelatex、usr/bin/xdvipdfmx -> bin/xdvipdfmx、usr/bin/kpsewhich -> bin/kpsewhich")
    w("  闭包里的 16 个共享库（14 个包）：")
    for (package, path), item in sorted(libs.items(), key=lambda kv: kv[1]["name"]):
        w("    %s <- %s:%s（%s 要）" % (item["name"], package, path, "、".join(sorted(item["via"]))))
    w("  说明：02/06 文档列的 13 个库里有 libpcre2-8-0（那是 trixie glib 用的）；bullseye 的 libglib-2.0 2.66.8 的")
    w("  DT_NEEDED 写的是 libpcre.so.3（libpcre3）。09 真机记录列的 7 个遗漏包里，libuuid1 / libexpat1 / libpcre3")
    w("  确实在真实闭包里；libffi7 / libmount1 / libselinux1 / libblkid1 只有把 libglib2.0-0 包里的 libgio / libgobject")
    w("  （没有任何入口 NEEDED 它们）也一起带上时才会出现；生成器按真实闭包不取这 4 个包；")
    w("  02/06 列里的 libpcre2-8-0 也不取（bullseye 的 libglib 用 libpcre3）。")
    w("  闭包之外的库由 App 自带的 glibc 2.31（engine/glibc/）提供：%s。" % "、".join(sorted(app_used)))
    w("  ELF 逐个核过：aarch64、16 KB 加载段对齐、无写死的绝对 RPATH/RUNPATH、符号版本与未定义符号都有定义。")
    w("")
    w("环境（主线清单的 depsSubdir / depsEnv 精确值；启动器会设，latex_main.py 也会在 os.environ.copy() 上补齐）：")
    w("  depsSubdir: %s" % DEPS_SUBDIR)
    w("  depsEnv:")
    for key, value in DEPS_ENV.items():
        w("    %s: %s" % (key, value))
    w("  env: LC_ALL=C.UTF-8（static env；depsEnv 白名单里没有它）")
    w("")
    w("附件里的文件（%d 个，不含本文件时 %d 个）：" % (len(files) + 1, len(files)))
    for rel in sorted(files):
        if rel == "SOURCES.txt":
            w("  SOURCES.txt   本文件")
        else:
            data = files[rel]
            w("  %s   %d 字节   sha256 %s" % (rel, len(data), sha256(data)))
    w("  SOURCES.txt   本文件")
    w("")
    w("LICENSES（每个包的 usr/share/doc/<包>/copyright 原文，共 %d 个）：" % len(license_rows))
    for row in license_rows:
        w("  %s   %d 字节   sha256 %s" % (row["rel"], row["bytes"], row["sha256"]))
    w("")
    w("locale/C.UTF-8/（%d 个文件，共 %d 字节）：" % (len(locale), sum(item["bytes"] for item in locale)))
    w("  从 engine/cli/jdk-support/locale/C.UTF-8/ 原样拷（同一份 Debian 11 libc-bin 2.31-13+deb11u11 的 C.UTF-8 数据，")
    w("  LGPL-2.1-or-later；每个文件的 sha256 和那边 SOURCES.txt 一致）。为什么要带：glibc 2.31 没有内置 UTF-8 locale，")
    w("  没有它中文文件名和输出会退成 ASCII；启动器看到工具目录下真实 locale/ 就把 LOCPATH 指过来。")
    for item in locale:
        w("  %s/%s   %d 字节   sha256 %s" % (LOCALE_REL, item["rel"], item["bytes"], item["sha256"]))
    w("")
    w("手写文件（不是生成器产出的；哈希在这里钉住，改了要重新生成）：")
    for rel in sorted(static_names):
        w("  %s   sha256 %s" % (rel, sha256(files[rel])))
    w("    bin/latex_main.py：纯标准库入口。首次运行 / 换项目 / 清理后用 ar + tar 安全解 payload/debs（拒绝绝对路径 / .. /")
    w("    设备节点，软链跳过不落盘），生成 fonts.conf（FONTCONFIG_FILE）和 ls-R；复用已有目录时按完整清单核存在 / 大小、")
    w("    对 pzdr.tfm 核 sha256，发现不符自动离线重解，手改 ls-R 会重生成、遗留的 pzdr.tfm 冒充副本会清掉；首次编译生成 xelatex.fmt 到项目依赖目录")
    w("    var/texmf/web2c/；编译两段：bin/xelatex -no-shell-escape -interaction=nonstopmode -halt-on-error -no-pdf 然后")
    w("    bin/xdvipdfmx；不用 shell=True / fexecve / execveat，不用 PATH 找 xdvipdfmx，不重建不完整 env。")
    w("    share/latex/fonts.conf.in：字体配置模板；share/latex/templates/ctexart.tex：最小中文模板。")
    w("")
    w("许可：")
    w("  TeX Live 汇编许可（LPPL / GPL / OFL 等）+ 各依赖库许可（BSD / MIT / LGPL / GPL 等）；逐包原文在 LICENSES/。")
    w("  本工具不修改包里的二进制 / 库 / 宏包 / 字体字节，只按规则取文件、按 SONAME 改名（真文件，不是软链）。")
    w("")
    w("没验的 / 限制（电脑上只做静态核对，没在手机上编 PDF）：")
    w("  · 真机经启动器跑通完整：解包、生成 xelatex.fmt（材料在平板上实测约 1.6 秒 / 167 MB，本仓库没有重新实测，不夸大）、")
    w("    ctex 中文 + 公式 + 常用宏包编出 PDF、xdvipdfmx 字体嵌入、窄权限、16 KB 页（这台 pad 是 4 KB 页）；")
    w("  · 不支持的宏包（载荷里没有）：tikz / pgf、tcolorbox、enumitem、biblatex、multirow、makecell、siunitx、")
    w("    titlesec、tocloft、xurl、cleveref 等；只能用实际包清单里有的；")
    w("  · 没有 Perl / tlmgr / bibtex 可执行驱动（只带 xelatex + xdvipdfmx + kpsewhich）；")
    w("  · texlive-lang-cjk 的 adobemapping 软链未带（见上「载荷」）；")
    w("  · 安装器对 archive: files + extraPackages 的进度 / 空间预检会把 extraPackages 漏算（共享文件不改，需主线补）。")
    w("")
    return "\n".join(lines) + "\n"


def fingerprint(names):
    return sha256("".join("%s %s\n" % (PACKAGES[name]["path"], PACKAGES[name]["sha256"]) for name in names).encode("utf-8"))


def render_rule(rule):
    return "{ exact: %s, dest: %s, mode: 0o%o }" % (json.dumps(rule["exact"]), json.dumps(rule["dest"]), rule["mode"])


DEPS_ENV = {
    "TEXMFROOT": "{deps}/share/texlive",
    "TEXMFDIST": "{deps}/share/texlive/texmf-dist",
    "TEXMF": "{deps}/share/texlive/texmf-dist",
    "TEXMFVAR": "{deps}/var/texmf",
    "TEXFORMATS": "{deps}/var/texmf/web2c",
    "TEXMFCNF": "{deps}/share/texlive/texmf-dist/web2c",
    "FONTCONFIG_FILE": "{deps}/etc/fonts/fonts.conf",
}


def render(plan):
    support = plan["support"]
    support_bytes = sum(len(data) for data in support["files"].values())
    support_files = len(support["files"])
    payload_download = sum(PACKAGES[name]["bytes"] for name in PAYLOAD_ORDER)
    runtime_download = sum(PACKAGES[name]["bytes"] for name in RUNTIME_ORDER)
    download = payload_download + runtime_download
    runtime_installed = sum(size for files in plan["taken"].values() for _dest, _path, size in files)
    runtime_files = sum(len(files) for files in plan["taken"].values())
    installed = payload_download + runtime_installed + support_bytes
    installed_files = len(PAYLOAD_ORDER) + runtime_files + support_files
    package_fingerprint = fingerprint(PACKAGE_ORDER)
    numbers = {
        "download": download,
        "payload_download": payload_download,
        "runtime_download": runtime_download,
        "runtime_installed": runtime_installed,
        "runtime_files": runtime_files,
        "support_bytes": support_bytes,
        "support_files": support_files,
        "installed": installed,
        "files": installed_files,
        "payload_files": plan["payload_files"],
        "payload_bytes": plan["payload_bytes"],
        "payload_links": plan["payload_links"],
        "fingerprint": package_fingerprint,
    }
    lib_name_by_package = {}
    for (package, path), item in plan["libs"].items():
        lib_name_by_package.setdefault(package, []).append(
            {"name": item["name"], "path": path, "soname": item["elf"].soname, "via": sorted(item["via"])}
        )
    for package in lib_name_by_package:
        lib_name_by_package[package].sort(key=lambda item: item["name"])

    w = []
    a = w.append
    a("// 外置 LaTeX（XeLaTeX + ctex 中文排版，Debian 11 bullseye 官方包，TeX Live 2020）的包清单。")
    a("// 借外置 Python 的 python3.13 运行（runtime / requires: python；默认 glibc 2.31 套）。")
    a("//")
    a("// 由 %s 生成，不要手改：要改规矩改生成器，再重新生成：" % GENERATOR)
    a("//   python3 -I %s            生成（缓存里没有的 .deb 从公开源下载）" % GENERATOR)
    a("//   python3 -I %s --check    只核对、不联网" % GENERATOR)
    a("//")
    a("// 形态（1.7.5；只做 LaTeX 自身，不改共享文件）：")
    a("//   · 安装器用现有 archive: \"files\" + extraPackages：")
    a("//       LATEX_PAYLOAD_PACKAGES（%d 个宏包 / 字体包）整包下载、校验后原样落到工具目录 payload/debs/（只读载荷留底）；" % len(PAYLOAD_ORDER))
    a("//       LATEX_RUNTIME_PACKAGES（%d 个运行时包 = texlive-binaries + 闭包里的 14 个库包）只取" % len(RUNTIME_ORDER))
    a("//       bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 和 lib/<SONAME>，解完删 .deb；")
    a("//   · 首次项目运行（或换项目 / 清理项目依赖后）：bin/latex_main.py 用 Python 标准库 ar + tar 把 payload/debs")
    a("//     离线解到 $ZCODE_CLI_DEPS（latex-texmf），生成 fonts.conf、ls-R，第一次编译时生成 xelatex.fmt；")
    a("//     换项目 / 清理后离线重新解，不自动删旧数据（例外：清掉冒充 pzdr.tfm 的旧补丁副本、重生成被手改的 ls-R）。")
    a("//")
    a("// 来源：每个包四个公开来源（按顺序），哪个来源下回来的都照样按 bytes / sha256 核对：")
    for base in BASES:
        a("//   %s" % base)
    a("//   不自己托管，不用任何私有存储。")
    a("//")
    a("// 真实依赖闭包（按 ELF DT_NEEDED 从 bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 递归算，不写死）：")
    a("//   xetex 要 libharfbuzz / libgraphite2 / libicuuc / libTECkit / libpng16 / libz / libfontconfig / libfreetype /")
    a("//   libkpathsea / libstdc++ / libm / libgcc_s / libc / ld-linux；libharfbuzz -> libglib-2.0 -> libpcre.so.3；")
    a("//   libfontconfig -> libfreetype / libexpat.so.1 / libuuid.so.1 / libpthread / libc；libfreetype -> libpng16 / libz /")
    a("//   libbrotlidec -> libbrotlicommon；libicuuc -> libicudata；xdvipdfmx -> libkpathsea / libpng16 / libz / libpaper。")
    a("//   结果：%d 个库包、%d 个 .so（%s）。" % (len(EXPECTED_LIB_PACKAGES), len(EXPECTED_LIB_NAMES), "、".join(EXPECTED_LIB_NAMES)))
    a("//   说明：02/06 列的 13 个库里有 libpcre2-8-0（trixie glib 用的）；bullseye 的 libglib-2.0 用 libpcre3。")
    a("//   09 真机记录里的 7 个遗漏包里 libuuid1 / libexpat1 / libpcre3 在真实闭包里；libffi7 / libmount1 /")
    a("//   libselinux1 / libblkid1 只有把 libglib2.0-0 包里没被 NEEDED 的 libgio / libgobject 也带上时才出现，")
    a("//   生成器按真实闭包不取（libpcre2-8-0 同样不取）。App 自带的 engine/glibc/ 2.31 提供：%s。" % "、".join(EXPECTED_APP_USED))
    a("//")
    a("// 装好之后的布局（files/cli/latex/）：")
    a("//   bin/latex_main.py              入口脚本（附件；由外置 Python -I 运行）")
    a("//   bin/xelatex                    真 ELF（texlive-binaries 的 usr/bin/xetex 改名）")
    a("//   bin/xdvipdfmx                  真 ELF（usr/bin/xdvipdfmx）")
    a("//   bin/kpsewhich                  真 ELF（usr/bin/kpsewhich，排错查宏包用）")
    a("//   lib/<SONAME>                   16 个依赖库（真文件，按 SONAME 落盘，没有软链）")
    a("//   payload/debs/*.deb             %d 个载荷 .deb（只读；首次项目运行时离线解到项目依赖目录）" % len(PAYLOAD_ORDER))
    a("//   LICENSES/<包>_copyright        %d 个包的 copyright 原文（附件）" % len(PACKAGE_ORDER))
    a("//   locale/C.UTF-8/                12 个 C.UTF-8 locale 文件（附件）")
    a("//   share/latex/deps-manifest.json 载荷解包清单 + 规则（附件，生成器产出）")
    a("//   share/latex/fonts.conf.in      字体配置模板（附件，手写）")
    a("//   share/latex/templates/ctexart.tex 最小中文模板（附件，手写）")
    a("//   SOURCES.txt                    来源、版本、哈希、闭包说明（附件）")
    a("//")
    a("// 首次项目运行后在 $ZCODE_CLI_DEPS（latex-texmf）里：")
    a("//   share/texlive/texmf-dist/**    载荷解出的宏包 / 字体 / web2c / dvipdfmx / ls-R")
    a("//   var/texmf/web2c/xelatex.fmt    首次编译生成（材料平板实测约 1.6 秒；本仓库未重新实测，不夸大）")
    a("//   etc/fonts/fonts.conf           按 fonts.conf.in 生成，FONTCONFIG_FILE 指它")
    a("//   var/fontconfig-cache/          fontconfig 缓存（可写）")
    a("//   .zcode-latex-deps.json         解包完成标记（manifest 哈希 / 文件数 / 字节数）")
    a("//")
    a("// 主线清单要求（depsSubdir / depsEnv 精确值；env 里放 LC_ALL；launch 走 Python 模式）：")
    a("//   depsSubdir: \"%s\"" % DEPS_SUBDIR)
    a("//   depsEnv:")
    for key, value in DEPS_ENV.items():
        a("//     %s: %s" % (key, value))
    a("//   env: { LC_ALL: \"C.UTF-8\" }")
    a("//   launch: { mode: \"python\", program: \"bin/python3.13\", main: \"bin/latex_main.py\", args: [\"-I\"], defaults: [] }")
    a("//   runtime / requires: \"python\"（runtime-launch.mjs / cli-tools.mjs / run.mjs 的 Python 模式，")
    a("//   以及 install.mjs / guard-rules.cjs / tools/native/zctool.c 的规则形状均已对齐）")
    a("//")
    a("// 数字怎么来的（生成器从 .deb 和附件现算，不是估的）：")
    a("//   包数 %d = 载荷 %d + 运行时 %d（texlive-binaries + %d 个闭包库包）。" % (len(PACKAGE_ORDER), len(PAYLOAD_ORDER), len(RUNTIME_ORDER), len(EXPECTED_LIB_PACKAGES)))
    a("//   LATEX_DOWNLOAD_BYTES = %d    %d 个 .deb 的字节数之和（Packages 索引的 Size）。" % (numbers["download"], len(PACKAGE_ORDER)))
    a("//     = 载荷 %d + 运行时 %d。" % (numbers["payload_download"], numbers["runtime_download"]))
    a("//   LATEX_INSTALLED_BYTES = %d" % numbers["installed"])
    a("//     = 载荷整包 %d + 运行时取的文件 %d（%d 个）+ 附件 %d（%d 个文件）。" % (numbers["payload_download"], numbers["runtime_installed"], numbers["runtime_files"], numbers["support_bytes"], numbers["support_files"]))
    a("//   LATEX_INSTALLED_FILES = %d    = 载荷 %d 个 .deb + 运行时取 %d 个文件 + 附件 %d 个。" % (numbers["files"], len(PAYLOAD_ORDER), numbers["runtime_files"], numbers["support_files"]))
    a("//   LATEX_RUNTIME_INSTALLED_BYTES = %d" % numbers["runtime_installed"])
    a("//   LATEX_SUPPORT_BYTES = %d" % numbers["support_bytes"])
    a("//   LATEX_SUPPORT_FILES = %d" % numbers["support_files"])
    a("//   LATEX_DEPS_EXTRACTED_BYTES = %d    = 载荷 %d 个 .deb 按规则解出的普通文件字节数（首次项目运行写进项目依赖目录）。" % (numbers["payload_bytes"], len(PAYLOAD_ORDER)))
    a("//   LATEX_DEPS_EXTRACTED_FILES = %d    = 解出的普通文件数；另有 %d 条软链跳过不落盘。" % (numbers["payload_files"], numbers["payload_links"]))
    a("//   LATEX_PACKAGES_SHA256 = %s" % numbers["fingerprint"])
    a("//     整组包的指纹：按清单顺序（载荷 %d + 运行时 %d）把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256。" % (len(PAYLOAD_ORDER), len(RUNTIME_ORDER)))
    a("//")
    a("// 支持的宏包以载荷实际内容为准：ctex（ctexart / ctexbook / ctexrep、Fandol 默认字体）、latex-base & recommended")
    a("// （amsmath / amssymb / amsfonts / geometry / hyperref / graphicx / booktabs / listings / xcolor / fancyhdr / caption /")
    a("// mathtools / microtype / float / setspace / polyglossia / pdfpages / xeCJK / xunicode / fontspec 等）；")
    a("// hyperref 的 XeTeX 驱动无条件加载 pzdr.tfm，已由 texlive-fonts-recommended 载荷带真实 TFM。")
    a("// 不支持（载荷里没有）：tikz / pgf、tcolorbox、enumitem、biblatex、multirow、makecell、siunitx、titlesec、tocloft、")
    a("// xurl、cleveref 等；没有 pdflatex / lualatex / bibtex / tlmgr / Perl。")
    a("//")
    a("// 没验的：电脑上只做静态核对（ELF、闭包、符号版本、包哈希、解包规则）；真机解包、xelatex.fmt 生成、ctex 编译、")
    a("// 窄权限、16 KB 页都要真机验；安装器对 files + extraPackages 的进度 / 空间预检已把 extraPackages 一并计入。")
    a("")
    a('export const LATEX_VERSION = %s;' % json.dumps(LATEX_VERSION))
    a('export const LATEX_TEXLIVE_VERSION = %s;' % json.dumps(TEXLIVE_VERSION))
    a('export const LATEX_PACKAGES_SHA256 = %s;' % json.dumps(numbers["fingerprint"]))
    a("export const LATEX_DOWNLOAD_BYTES = %d;" % numbers["download"])
    a("export const LATEX_PAYLOAD_DOWNLOAD_BYTES = %d;" % numbers["payload_download"])
    a("export const LATEX_RUNTIME_DOWNLOAD_BYTES = %d;" % numbers["runtime_download"])
    a("export const LATEX_RUNTIME_INSTALLED_BYTES = %d;" % numbers["runtime_installed"])
    a("export const LATEX_SUPPORT_BYTES = %d;" % numbers["support_bytes"])
    a("export const LATEX_SUPPORT_FILES = %d;" % numbers["support_files"])
    a("export const LATEX_INSTALLED_BYTES = %d;" % numbers["installed"])
    a("export const LATEX_INSTALLED_FILES = %d;" % numbers["files"])
    a("export const LATEX_DEPS_EXTRACTED_BYTES = %d;" % numbers["payload_bytes"])
    a("export const LATEX_DEPS_EXTRACTED_FILES = %d;" % numbers["payload_files"])
    a('export const LATEX_DEPS_SUBDIR = %s;' % json.dumps(DEPS_SUBDIR))
    a("export const LATEX_DEPS_ENV = Object.freeze({")
    for key, value in DEPS_ENV.items():
        a("  %s: %s," % (key, json.dumps(value)))
    a("});")
    a("export const LATEX_ENV = Object.freeze({ LC_ALL: \"C.UTF-8\" });")
    a("")
    a("// %d 个载荷包（archive: \"files\" 的 packages 形状：{ file, urls, bytes, sha256, dest }）。" % len(PAYLOAD_ORDER))
    a("export const LATEX_PAYLOAD_PACKAGES = Object.freeze([")
    for entry in plan["payload"]:
        info = PACKAGES[entry["name"]]
        a("  {")
        a("    file: %s," % json.dumps(info["path"]))
        a("    urls: [")
        for url in urls_for(info["path"]):
            a("      %s," % json.dumps(url))
        a("    ],")
        a("    bytes: %d," % info["bytes"])
        a("    sha256: %s," % json.dumps(info["sha256"]))
        a("    dest: %s," % json.dumps(entry["dest"]))
        a("  },")
    a("]);")
    a("")
    a("// 运行时 %d 个包（extraPackages 形状：{ file, urls, bytes, sha256, pick }；pick 只取真文件、按 SONAME 落 lib/）。" % len(RUNTIME_ORDER))
    a("export const LATEX_RUNTIME_PACKAGES = Object.freeze([")
    for name in RUNTIME_ORDER:
        info = PACKAGES[name]
        a("  {")
        a("    file: %s," % json.dumps(info["path"]))
        a("    urls: [")
        for url in urls_for(info["path"]):
            a("      %s," % json.dumps(url))
        a("    ],")
        a("    bytes: %d," % info["bytes"])
        a("    sha256: %s," % json.dumps(info["sha256"]))
        a("    pick: [")
        for rule in plan["picks"].get(name, []):
            a("      %s," % render_rule(rule))
        a("    ],")
        a("  },")
    a("]);")
    a("")
    return "\n".join(w), numbers


def support_problems(files, static_names):
    problems = []
    existing = set()
    if SUPPORT_DIR.is_symlink():
        return ["%s 是软链" % SUPPORT_DIR]
    if SUPPORT_DIR.exists() and not SUPPORT_DIR.is_dir():
        return ["%s 不是目录" % SUPPORT_DIR]
    for path in sorted(SUPPORT_DIR.rglob("*")) if SUPPORT_DIR.is_dir() else []:
        rel = path.relative_to(SUPPORT_DIR).as_posix()
        if path.is_symlink():
            problems.append("%s/%s 是软链（copySupport 见到就报错）" % (SUPPORT_NAME, rel))
            existing.add(rel)
        elif path.is_dir():
            continue
        elif path.is_file():
            existing.add(rel)
            if rel not in files:
                problems.append("%s/%s 不是生成的文件：删掉它" % (SUPPORT_NAME, rel))
                continue
            if path.read_bytes() != files[rel]:
                problems.append("%s/%s 和现在重新生成的不一样" % (SUPPORT_NAME, rel))
            mode = path.stat().st_mode & 0o777
            if rel in static_names:
                want = 0o755 if rel == "bin/latex_main.py" else 0o644
            else:
                want = 0o644
            if mode != want:
                problems.append("%s/%s 权限是 %04o，应当是 %04o" % (SUPPORT_NAME, rel, mode, want))
        else:
            problems.append("%s/%s 不是普通文件" % (SUPPORT_NAME, rel))
    for rel in sorted(files):
        if rel not in existing:
            problems.append("%s/%s 缺了" % (SUPPORT_NAME, rel))
    return problems


def write_support(files, static_names):
    problems = support_problems(files, static_names)
    extras = [item for item in problems if "不是生成的文件" in item]
    if extras:
        fail("附件目录里有生成器不认识的文件（留着会被打进引擎包、叠进工具目录），先删掉它们再重新生成：\n  " + "\n  ".join(extras))
    for rel in sorted(files):
        if rel in static_names:
            path = SUPPORT_DIR / rel
            want = 0o755 if rel == "bin/latex_main.py" else 0o644
            os.chmod(str(path), want)
            continue
        path = SUPPORT_DIR / rel
        if path.is_file() and not path.is_symlink() and path.read_bytes() == files[rel] and (path.stat().st_mode & 0o777) == 0o644:
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(".%s.tmp-%d" % (path.name, os.getpid()))
        temporary.write_bytes(files[rel])
        os.chmod(str(temporary), 0o644)
        os.replace(str(temporary), str(path))
    left = support_problems(files, static_names)
    if left:
        fail("附件写完还是不对：\n  " + "\n  ".join(left))


def print_summary(plan, numbers):
    log("")
    log(
        "包 %d 个（载荷 %d + 运行时 %d）；下载 %d 字节（%s）；装到工具目录 %d 字节（%s）、%d 个文件"
        % (
            len(PACKAGE_ORDER),
            len(PAYLOAD_ORDER),
            len(RUNTIME_ORDER),
            numbers["download"],
            mb(numbers["download"]),
            numbers["installed"],
            mb(numbers["installed"]),
            numbers["files"],
        )
    )
    log(
        "  载荷整包 %d 字节（%d 个 .deb）；运行时取 %d 个文件 / %d 字节；附件 %d 个 / %d 字节"
        % (
            numbers["payload_download"],
            len(PAYLOAD_ORDER),
            numbers["runtime_files"],
            numbers["runtime_installed"],
            numbers["support_files"],
            numbers["support_bytes"],
        )
    )
    log(
        "  首次项目运行解出 %d 个文件 / %d 字节（%s），跳过 %d 条软链"
        % (numbers["payload_files"], numbers["payload_bytes"], mb(numbers["payload_bytes"]), numbers["payload_links"])
    )
    log("")
    log("载荷包解包统计：")
    for entry in plan["payload"]:
        log(
            "  %s %s：%d 个文件 / %d 字节，跳过 %d 条软链"
            % (entry["name"], entry["version"], entry["files"], entry["fileBytes"], entry["linksSkipped"])
        )
    log("")
    log("运行时闭包（%d 个库包、%d 个 .so）：" % (len(EXPECTED_LIB_PACKAGES), len(EXPECTED_LIB_NAMES)))
    for (package, path), item in sorted(plan["libs"].items(), key=lambda kv: kv[1]["name"]):
        log("  %-26s %s <- %s:%s" % (item["name"], "lib/" + item["name"], package, path))
    log("  App glibc 提供：%s" % "、".join(sorted(plan["app_used"])))
    log("")
    log("附件 %d 个文件（%d 字节）：" % (numbers["support_files"], numbers["support_bytes"]))
    for rel in sorted(plan["support"]["files"]):
        log("  %s" % rel)


def run():
    plan = build_plan(True)
    text, numbers = render(plan)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    temporary = OUTPUT.with_name(".%s.tmp-%d" % (OUTPUT.name, os.getpid()))
    with open(str(temporary), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    os.replace(str(temporary), str(OUTPUT))
    log("写到 %s" % OUTPUT)
    write_support(plan["support"]["files"], plan["support"]["static"])
    log("附件写到 %s（%d 个文件）" % (SUPPORT_DIR, len(plan["support"]["files"])))
    print_summary(plan, numbers)
    return 0


def check():
    if not OUTPUT.is_file():
        fail("%s 不存在：先不带 --check 跑一次" % OUTPUT)
    existing = OUTPUT.read_bytes()
    log("[检查] 手上的 .deb：逐个核字节数和 sha256（不联网；缺的、对不上的在这里报）")
    plan = build_plan(False)
    text, numbers = render(plan)
    log(
        "[检查] 从缓存重新算：%d 个包、下载 %d 字节、装到工具目录 %d 字节 / %d 个文件；"
        "首次运行解出 %d 个文件 / %d 字节"
        % (
            len(PACKAGE_ORDER),
            numbers["download"],
            numbers["installed"],
            numbers["files"],
            numbers["payload_files"],
            numbers["payload_bytes"],
        )
    )
    if text.encode("utf-8") != existing:
        fail("%s 和现在重新算出来的不一样（有人手改了，或者生成器 / 包 / engine/glibc 变了）：重新生成" % OUTPUT)
    problems = support_problems(plan["support"]["files"], plan["support"]["static"])
    if problems:
        fail("附件 %s 和现在重新生成的不一字不差（重新生成；多出来的文件要先删掉）：\n  " % SUPPORT_DIR + "\n  ".join(problems))
    log("[检查] 附件 %s：%d 个文件，和现在重新生成的一字不差" % (SUPPORT_DIR, numbers["support_files"]))
    log("通过：%d 字节，sha256 %s" % (len(existing), sha256(existing)))
    return 0


def main():
    parser = argparse.ArgumentParser(
        description="生成外置 LaTeX（XeLaTeX + ctex，Debian 11 TeX Live 2020）的包清单 engine/cli/latex-packages.mjs 和附件 engine/cli/latex-support/"
    )
    parser.add_argument("--check", action="store_true", help="只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新生成的一字不差")
    arguments = parser.parse_args()
    return check() if arguments.check else run()


if __name__ == "__main__":
    sys.exit(main())
