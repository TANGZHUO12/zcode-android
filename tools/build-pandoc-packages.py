#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 Pandoc（Debian 13 trixie 官方包，动态 glibc arm64）的包清单生成器：算出要下的 7 个 .deb，
# 生成 engine/cli/pandoc-packages.mjs（主线清单条目从它拿 PANDOC_PACKAGES）和附件 engine/cli/pandoc-support/
# （SOURCES.txt、LICENSES/ 里的许可全文、补了东亚字体的 DOCX 样式、zcode.latex 模板）。
#
#   python3 -I tools/build-pandoc-packages.py                     生成（缓存里没有的 .deb 从官方源 / 镜像下载并核对）
#   python3 -I tools/build-pandoc-packages.py --check             只核对、不联网、不写任何文件：缓存里的 .deb 和清单一致，
#                                                                  产物和现在重新算出来的一字不差
#   python3 -I tools/build-pandoc-packages.py --verify-sources    联网核全部清单来源（并发；覆盖 7 个 .deb、许可来源、buildd 构建记录
#                                                                 和对应源码清单里全部 .dsc 与全部源码 tar 包的全部 URL，不写产物）
#   python3 -I tools/build-pandoc-packages.py --verify-sources --verify-sources-download
#                                                                  同上，但每个地址都整个下回来核 sha256（源码 tar 包总量大，按需）
#   python3 -I tools/build-pandoc-packages.py --self-test         自测：内存里拼假 .deb，核安全解析、pick 模拟、deb822/.buildinfo 解析和拒绝路径
#
# 选项：--repo-root（默认脚本上级）  --cache（.deb 缓存）  --sources（许可全文与 .buildinfo 的来源目录，默认 <repo-root>/sources）
#       --glibc（glibc 2.41 运行库目录，只读；默认 <repo-root>/engine/glibc241）  --readelf（llvm-readelf，交叉核对用）  --no-readelf
#
# 装的是什么（archive: "deb-pick"，和 curl / PHP / ImageMagick / SSH 同一个装法）：
#   · pandoc 3.1.11.1+ds-2（arm64）：usr/bin/pandoc -> bin/pandoc + copyright。动态链接 glibc（PT_INTERP 是
#     /lib/ld-linux-aarch64.so.1），NEEDED libm / libz / libyaml-0 / liblua5.4 / libgmp / libc / libffi / libnuma；
#     最高要 GLIBC_2.38，由引擎的 engine/glibc241（glibc 2.41）提供 libc / 加载器 / libm / libz 等；
#   · pandoc-data 3.1.11.1-3（all）：usr/share/pandoc/data 整棵子树（模板、reference 文档、翻译、default.csl……）。
#     Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data，所以按包内原路径落盘，必须靠清单条目的 redirect
#     把 /usr/share/pandoc 重定向到工具目录的 usr/share/pandoc（--data-dir 不能单独替代 redirect，真实 DOCX 已证明）。
#     其中 usr/share/pandoc/data/docx/word/styles.xml 不取（附件给的是补了 w:eastAsia 的那一份）。
#   · 5 个运行时库包（libffi8、libgmp10、liblua5.4-0、libnuma1、libyaml-0-2），各取真正的 .so 文件按 NEEDED 名落到
#     lib/<soname> + copyright；glibc241 已有的库不收。
#
# 附件（engine/cli/pandoc-support/，安装时 copySupport 叠进工具目录）全部由生成器算出来，没有手写文件：
#   usr/share/pandoc/data/docx/word/styles.xml   从 pandoc-data 包里的默认 styles.xml 补 w:eastAsia="宋体"（13 处）
#   usr/share/pandoc/data/templates/zcode.latex  从包里的 templates/default.latex 改：去掉 lmodern 默认依赖，
#                                                XeLaTeX 下 CJKmainfont 默认 FandolSong-Regular.otf（可 -V 覆盖），
#                                                CJK 主 / 黑 / 仿宋三套字体补 Fandol 粗体 / 斜体（等宽用伪粗伪斜）
#   LICENSES/GPL-2、GPL-3、LGPL-2.1、LGPL-3、MPL-1.1   copyright 里引用的 /usr/share/common-licenses 全文（取自 Debian base-files 官方包）
#   LICENSES/pandoc-upstream_COPYRIGHT、pandoc-upstream_COPYING.md   Pandoc 3.1.11.1 上游的版权说明和 GPL-2 全文
#   SOURCES.txt                                   来源、版本、哈希、取件规则、ELF 核对、许可、对应源码
#
# 每个包 7 个来源（官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot 兜底，地址按文件 SHA1 生成）。
# 哪个来源下回来的都照样按 bytes / sha256 核对。版本钉死：换版本在下面的 PACKAGES 里改，重新生成；生成器不联网查索引。
#
# 数字怎么来的（生成器从 .deb 里现算，不是估的；和钉住的期望值对不上就报错）：
#   包数 7；下载字节 = 7 个包字节数之和；取件 = 按设备上 extractDebPick 的口径模拟 pick 命中的普通文件；
#   装好 = 取件 + 附件；PANDOC_PACKAGES_SHA256 = 按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256。
#
# 下载缓存（--cache 优先；否则 ZCODE_PANDOC_CACHE 直接指定 pandoc 缓存目录；否则 ZCODE_DEPS_CACHE——支持给父目录 deps-cache 或直接给
# pandoc-trixie 目录；默认 ~/.zcode-android/deps-cache/pandoc-trixie/；下过的、校验值对得上的不重下）。
# 绝不运行包里的程序：只读字节、解析 ar / tar / ELF；有 llvm-readelf（NDK）时用它交叉核对自写的 ELF 解析。
import argparse
import base64
import concurrent.futures
import gzip
import hashlib
import html
import io
import json
import lzma
import os
import posixpath
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ElementTree
import zlib
from pathlib import Path

TOOL = "pandoc"
GENERATOR = "tools/build-pandoc-packages.py"
OUTPUT_REL = "engine/cli/pandoc-packages.mjs"
SUPPORT_NAME = "pandoc-support"
SUPPORT_REL = "engine/cli/" + SUPPORT_NAME
SOURCES_REL = "sources"
GLIBC_REL = "engine/glibc241"
USER_AGENT = "zcode-android-build-pandoc-packages"

# 对应源码清单（从官方 .buildinfo + Release-SHA256 核过的 Debian Packages/Sources 索引 + 全部 .dsc 生成的事实数据）与 .buildinfo 原文。
# 这两个文件都进仓库：生成器每次 --check / 生成都会读并解析它们，SHA-256 钉在下面，清单内容不是手写口号。
MANIFEST_JSON_REL = "tools/pandoc-corresponding-sources.json"
SOURCE_MANIFEST_SHA256 = "af06bd3f3860d9b46942eeaa65b64d49bff3dc0fa6e3170cbe747fd289c4416f"
BUILDINFO_REL = "sources/buildinfo/pandoc_3.1.11.1+ds-2_arm64.buildinfo"
BUILDINFO_SHA256 = "96d5dfb3dc63287cae76f96f1d627e1000692513cf5973aeff2c054071ca45ca"
BUILDINFO_BYTE_COUNT = 20892

PANDOC_VERSION = "3.1.11.1"
PANDOC_DEBIAN_VERSION = "3.1.11.1+ds-2"
PANDOC_DATA_VERSION = "3.1.11.1-3"
# 二进制里的 Haskell 单元标识（pandoc-版本-哈希）：静态核对 usr/bin/pandoc 确实是 3.1.11.1，不用运行它。
PANDOC_UNIT_ID = b"pandoc-3.1.11.1-74KDmySQTlhLhFyCT0PheZ"

# ── 固定元数据（生成器自包含：不读 Packages 索引，不依赖别的清单）────────────────────────────────────────────────
# 来源顺序就是清单里的顺序：官方在前，然后国内四个公开镜像 + 腾讯云，最后 snapshot 兜底。
MAIN_BASES = (
    "https://deb.debian.org/debian/",
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
    "https://mirror.nju.edu.cn/debian/",
    "https://mirrors.tencent.com/debian/",
)
SNAPSHOT_BASE = "https://snapshot.debian.org/file/"
SNAPSHOT_HOST = "snapshot.debian.org"

# (包名, 版本, 架构, 归档路径, 字节, sha256, sha1)。字节 / sha256 是 Packages 索引里的值；
# sha1 索引里没有（trixie 的索引不再带 SHA1），是从核对过的包文件算出来的，只用来拼 snapshot 地址。
PACKAGES = (
    ("pandoc", "3.1.11.1+ds-2", "arm64", "pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
     26212992, "07c935c85ded7751a75b56c67d4471741e3a9f77f81d93b16b6806284b36963d", "90dbc5e299375aa4a6a8aad5a3e87c788d034a2d"),
    ("pandoc-data", "3.1.11.1-3", "all", "pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
     458988, "68cd7e251886eb84a3865a0ac5fbe202fd464b66ce66d4c203e29657e669af84", "cfda157043304c867aa64eb8b8753aaac415a755"),
    ("libffi8", "3.4.8-2", "arm64", "pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
     21260, "d84a783b818f2386627604e64b793eb4ac5bb9ea1ba321a194a1c9c82fe09a01", "4c9a0dae1e87367e6794583e71d9bac024e71ac7"),
    ("libgmp10", "2:6.3.0+dfsg-3", "arm64", "pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
     535088, "a27bbc27f119161ea9702c8dd66f54131cdf0d2ca73000f50ea91ef2fdfef0fb", "a83ac683df04ef61869b581222c88731009d2028"),
    ("liblua5.4-0", "5.4.7-1+b2", "arm64", "pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
     133868, "56c90caee447f0c9bc9390f822cb1d8ffd37e44041c736e2d8d86040c23547d8", "809e0aee7cd0e82771c1f766415af728feb3f2c0"),
    ("libnuma1", "2.0.19-1", "arm64", "pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
     21612, "23bd0d4ecdc8cb44438791c10aab969bc9eb11a4b635aae573376c4e23994ff5", "7dbd3f22d035491b4512c40a2e8f04ffa51b405a"),
    ("libyaml-0-2", "0.2.5-2", "arm64", "pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
     49164, "c81500b4c93e29ac28cdded7ec5bf9950c75f8c76c386669ccb6fb854c4daf72", "e9938f6d799596cd5b79fc0a93377008a9832b3f"),
)

# 运行时库：包名 -> (包里真文件的路径, 落盘的 NEEDED 名)。Debian 包里 soname 是软链，解包器不落软链，所以取真文件改名。
LIBRARIES = {
    "libffi8": ("usr/lib/aarch64-linux-gnu/libffi.so.8.1.4", "libffi.so.8"),
    "libgmp10": ("usr/lib/aarch64-linux-gnu/libgmp.so.10.5.0", "libgmp.so.10"),
    "liblua5.4-0": ("usr/lib/aarch64-linux-gnu/liblua5.4.so.0.0.0", "liblua5.4.so.0"),
    "libnuma1": ("usr/lib/aarch64-linux-gnu/libnuma.so.1.0.0", "libnuma.so.1"),
    "libyaml-0-2": ("usr/lib/aarch64-linux-gnu/libyaml-0.so.2.0.9", "libyaml-0.so.2"),
}

# 包里数据的落盘位置（保持包内路径：Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data）。
DATA_PREFIX = "usr/share/pandoc/data"
REDIRECT_FROM = "/usr/share/pandoc"
DOCX_STYLES = DATA_PREFIX + "/docx/word/styles.xml"
DEFAULT_LATEX = DATA_PREFIX + "/templates/default.latex"
ZCODE_LATEX = DATA_PREFIX + "/templates/zcode.latex"
EAST_ASIA_FONT = "宋体"
LICENSES_PREFIX = "LICENSES/"

# 7 个交付二进制包「自身的直接来源」摘要：包名 -> (源码包, 源码版本, 池目录, .dsc, 上游原始码, Debian 改动, 上游主页)。
# 注意：这只是 7 个 deb 自己的来源索引，**绝不是**静态链接的 pandoc 二进制对应的完整源码闭包！完整对应源码清单（171 个 libghc-dev
# 源码 + ghc 源码 + 7 个 deb 源码 + glibc/zlib 等 C 运行库源码，共 181 个精确版本条目）来自 .buildinfo + pandoc-corresponding-sources.json，
# 由 verify_corresponding_sources() 交叉核对并在 SOURCES.txt 第十节逐条列出（每个 .dsc / 源码 tar 的 sha256 / sha1 / 字节和 URL 都在）。
# pandoc 的 +ds 是 Debian 重新打包：只留 COPYING.md、MANUAL、man、pandoc-cli 等构建要用的，上游整仓不在这里（见它的 copyright）。
SOURCE_PACKAGES = {
    "pandoc": ("pandoc", "3.1.11.1+ds-2", "pool/main/p/pandoc",
               "pandoc_3.1.11.1+ds-2.dsc", "pandoc_3.1.11.1+ds.orig.tar.xz", "pandoc_3.1.11.1+ds-2.debian.tar.xz",
               "https://github.com/jgm/pandoc"),
    "pandoc-data": ("haskell-pandoc", "3.1.11.1-3", "pool/main/h/haskell-pandoc",
                    "haskell-pandoc_3.1.11.1-3.dsc", "haskell-pandoc_3.1.11.1.orig.tar.gz", "haskell-pandoc_3.1.11.1-3.debian.tar.xz",
                    "https://hackage.haskell.org/package/pandoc"),
    "libffi8": ("libffi", "3.4.8-2", "pool/main/libf/libffi",
                "libffi_3.4.8-2.dsc", "libffi_3.4.8.orig.tar.gz", "libffi_3.4.8-2.debian.tar.xz",
                "https://sourceware.org/libffi/"),
    "libgmp10": ("gmp", "2:6.3.0+dfsg-3", "pool/main/g/gmp",
                 "gmp_6.3.0+dfsg-3.dsc", "gmp_6.3.0+dfsg.orig.tar.xz", "gmp_6.3.0+dfsg-3.debian.tar.xz",
                 "https://gmplib.org/"),
    "liblua5.4-0": ("lua5.4", "5.4.7-1", "pool/main/l/lua5.4",
                    "lua5.4_5.4.7-1.dsc", "lua5.4_5.4.7.orig.tar.gz", "lua5.4_5.4.7-1.debian.tar.xz",
                    "https://www.lua.org/"),
    "libnuma1": ("numactl", "2.0.19-1", "pool/main/n/numactl",
                 "numactl_2.0.19-1.dsc", "numactl_2.0.19.orig.tar.gz", "numactl_2.0.19-1.debian.tar.xz",
                 "https://github.com/numactl/numactl"),
    "libyaml-0-2": ("libyaml", "0.2.5-2", "pool/main/liby/libyaml",
                    "libyaml_0.2.5-2.dsc", "libyaml_0.2.5.orig.tar.gz", "libyaml_0.2.5-2.debian.tar.xz",
                    "https://github.com/yaml/libyaml"),
}
LICENSE_SUMMARY = {
    "pandoc": "GPL-2+（pandoc 本体；debian/* 另为 GPL-3+ / GPL-2+）",
    "pandoc-data": "GPL-2+（templates 为 GPL-2+ 或 BSD-3-Clause 双许可；data/dzslides/template.html 为 WTFPL-2）",
    "libffi8": "Expat（MIT）",
    "libgmp10": "GPL-2+ 或 LGPL-3+（库按 LGPL-3+ 用）",
    "liblua5.4-0": "Expat（MIT）",
    "libnuma1": "LGPL-2.1（libnuma 库；numactl 程序是 GPL-2+，本工具不取）",
    "libyaml-0-2": "Expat（MIT）",
}

# 许可全文来源一：上面各 copyright 引用的 /usr/share/common-licenses/<名字>。全文在 Debian 官方包 base-files 里
# （一个只装基础文本的小包，88 KB）。它只给生成器取全文用，不进安装清单、不落到设备上。
# (包名, 版本, 归档路径, 字节, sha256, sha1)
BASE_FILES = ("base-files", "13.8+deb13u8", "pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
              88320, "893616b7ce203a05a0528652f7d754cc5e3de7e8eff3b396f95383a5b8b1c668", "f67a9f240116999521efd14390709d6589869355")
COMMON_PREFIX = "usr/share/common-licenses/"
# (名字, 字节, sha256)：GPL-2 / LGPL-2.1 是 pandoc 本体和 libnuma 库实际适用的版本；GPL-3 是 gmp 的 LGPL-3+ 所引用的
# 和 trixie 里 GPL / LGPL 两个软链指向的；MPL-1.1 在 libffi 的 copyright 里被引用。生成器会扫 copyright 里的引用，漏了就报错。
COMMON_LICENSES = (
    ("GPL-2", 17984, "edaef632cbb643e4e7a221717a6c441a4c1a7c918e6e4d56debc3d8739b233f6"),
    ("GPL-3", 35149, "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"),
    ("LGPL-2.1", 26419, "20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95"),
    ("LGPL-3", 7652, "e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118"),
    ("MPL-1.1", 25755, "f849fc26a7a99981611a3a370e83078deb617d12a45776d6c4cada4d338be469"),
)
# trixie 的 base-files 里 common-licenses 下这几个名字是软链（libnuma / libffi 的 copyright 引用了它们）。
COMMON_LICENSE_ALIASES = {"GPL": "GPL-3", "LGPL": "LGPL-3", "GFDL": "GFDL-1.3"}

# 许可全文来源二：Pandoc 上游 3.1.11.1 的 COPYRIGHT 和 COPYING.md（GPL-2 全文）。两个来源都是 GitHub 官方：
# raw 文本地址在前；取不到时走 Contents API（返回 base64 JSON）。不管哪来的字节都核 sha256 和 git blob 的 sha1。
UPSTREAM_TAG = "3.1.11.1"
UPSTREAM_SOURCE_URL = "https://github.com/jgm/pandoc/tree/" + UPSTREAM_TAG
UPSTREAM = (
    # (来源目录里的相对路径, 附件里的文件名, 字节, sha256, git blob sha1, 来源地址…)
    ("pandoc-3.1.11.1/COPYRIGHT", "pandoc-upstream_COPYRIGHT", 8291,
     "d08e01a4da8ec37b4645a1708483d8845731b5760b411d12736c648de8ccdc21", "f02086c11dc739984a020b86b0f2fa7d9923d057",
     "https://raw.githubusercontent.com/jgm/pandoc/3.1.11.1/COPYRIGHT",
     "https://api.github.com/repos/jgm/pandoc/contents/COPYRIGHT?ref=3.1.11.1"),
    ("pandoc-3.1.11.1/COPYING.md", "pandoc-upstream_COPYING.md", 17894,
     "e7ea3adeab955103a837b692ca0017cb3abbed0d3dccbfa499d6b2b825d698c3", "90ae12017c9656645386f404e89506593dd31d32",
     "https://raw.githubusercontent.com/jgm/pandoc/3.1.11.1/COPYING.md",
     "https://api.github.com/repos/jgm/pandoc/contents/COPYING.md?ref=3.1.11.1"),
)

# 引擎的 engine/glibc241（glibc 2.41）提供的库名（就是它 manifest.json 的键；ld-2.41.so 的 SONAME 是加载器的名字）。
# 给了 --glibc 目录就按目录里的真文件核 sha256 和 verdef；目录不在时只拿这份名单核 NEEDED 闭包和版本上限。
GLIBC241_PROVIDES = (
    "ld-linux-aarch64.so.1", "libanl.so.1", "libatomic.so.1", "libbz2.so.1.0", "libc.so.6", "libdl.so.2",
    "libexpat.so.1", "libgcc_s.so.1", "liblzma.so.5", "libm.so.6", "libmvec.so.1", "libnsl.so.1", "libnss_dns.so.2",
    "libnss_files.so.2", "libpthread.so.0", "libresolv.so.2", "librt.so.1", "libstdc++.so.6", "libutil.so.1",
    "libz.so.1", "libzstd.so.1",
)
GLIBC241_LOADER_FILE = "ld-2.41.so"
LOADER_SONAME = "ld-linux-aarch64.so.1"
INTERP = "/lib/ld-linux-aarch64.so.1"
PAGE_16K = 16 * 1024
# 符号版本上限：GLIBC 是 glibc 2.41；GLIBCXX / CXXABI 是 engine/glibc241/libstdc++.so.6（Debian 13，GCC 14.2）的最高版本。
VERSION_CEILINGS = {
    "GLIBC": ((2, 41), "GLIBC_2.41"),
    "GLIBCXX": ((3, 4, 33), "GLIBCXX_3.4.33"),
    "CXXABI": ((1, 3, 15), "CXXABI_1.3.15"),
}
MAX_GLIBC_VERSION = "2.41"

# pandoc 3.1.11.1 组装默认 reference 文档时逐个读的文件（haskell-pandoc 3.1.11.1-3 的 src/Text/Pandoc/Data.hs 里
# getDefaultReferenceDocx / getDefaultReferenceODT / getDefaultReferencePptx 的列表，一字不差）：少一个，docx / odt / pptx
# 输出就缺部件。生成器核 pandoc-data 的 docx/ odt/ pptx/ 三个目录恰好就是这些文件。
REFERENCE_DOCX = (
    "[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "docProps/custom.xml",
    "word/document.xml", "word/fontTable.xml", "word/footnotes.xml", "word/comments.xml", "word/numbering.xml",
    "word/settings.xml", "word/webSettings.xml", "word/styles.xml", "word/_rels/document.xml.rels",
    "word/_rels/footnotes.xml.rels", "word/theme/theme1.xml",
)
REFERENCE_ODT = ("mimetype", "manifest.rdf", "styles.xml", "content.xml", "meta.xml", "META-INF/manifest.xml")
REFERENCE_PPTX = (
    "[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml",
    "ppt/_rels/presentation.xml.rels", "ppt/presProps.xml", "ppt/presentation.xml",
    *("ppt/slideLayouts/_rels/slideLayout%d.xml.rels" % index for index in range(1, 12)),
    *("ppt/slideLayouts/slideLayout%d.xml" % index for index in range(1, 12)),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels", "ppt/slideMasters/slideMaster1.xml",
    *("ppt/slides/_rels/slide%d.xml.rels" % index for index in range(1, 5)),
    *("ppt/slides/slide%d.xml" % index for index in range(1, 5)),
    "ppt/tableStyles.xml", "ppt/theme/theme1.xml", "ppt/viewProps.xml",
    "ppt/notesMasters/notesMaster1.xml", "ppt/notesMasters/_rels/notesMaster1.xml.rels",
    "ppt/notesSlides/notesSlide1.xml", "ppt/notesSlides/_rels/notesSlide1.xml.rels",
    "ppt/notesSlides/notesSlide2.xml", "ppt/notesSlides/_rels/notesSlide2.xml.rels",
    "ppt/theme/theme2.xml",
)
# 另外必须有的数据文件（常用模板、中英文翻译、默认 CSL 等）。
REQUIRED_DATA_FILES = (
    "templates/default.latex", "templates/default.html5", "templates/default.epub3", "templates/default.docbook5",
    "translations/en.yaml", "translations/zh-Hans.yaml", "translations/zh-Hant.yaml",
    "default.csl", "abbreviations", "docbook-entities.txt", "epub.css", "init.lua",
)

DEST_PREFIXES = ("bin/", "lib/", LICENSES_PREFIX, DATA_PREFIX + "/")


def allowed_dest(path):
    """落盘路径只许在允许的前缀下（子树规则的根目录本身也算，比如 usr/share/pandoc/data）。"""
    return path.startswith(DEST_PREFIXES) or any(path == prefix[:-1] for prefix in DEST_PREFIXES)

# 和设备上 extractDebPick 的默认上限一致（单文件 256 MiB、每包合计 1 GiB）；pandoc 二进制 213 MB，离 256 MiB 不远，核一遍。
INSTALL_MAX_FILE_BYTES = 256 * 1024 * 1024
INSTALL_MAX_TOTAL_BYTES = 1024 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
MAX_TAR_BYTES = 2 * 1024 * 1024 * 1024
HTTP_TIMEOUT = 120

# 钉住的期望值（生成器现算出来的数必须和这些一样；换版本 / 换规则时先看清楚再一起改）。
EXPECTED = {
    "packages": 7,
    "pickFiles": 190,          # bin/pandoc + 7 份 copyright + 177 个数据文件 + 5 个库
    "pickBytes": 214620934,
    "dataFiles": 177,          # pandoc-data 数据目录里从包里取的文件（178 个减去被附件顶替的 styles.xml）
    "supportFiles": 10,        # LICENSES 7 个 + styles.xml + zcode.latex + SOURCES.txt
    "supportBytes": 615613,    # 含 SOURCES.txt 自己（含 181 个对应源码包全清单，字节数以 pandoc-packages.mjs 常量为准）：改了 SOURCES.txt 或模板的文字要连同这个数一起改
    "elfCount": 6,             # bin/pandoc + 5 个库
    "docxEastAsia": 13,
    "glibcHighest": "GLIBC_2.38",
}


class Failure(Exception):
    """核对不过：带着原因退出（退出码 1）。"""


VERBOSE = [True]


def log(message=""):
    if VERBOSE[0]:
        print(f"  {message}", file=sys.stderr)


def fail(message):
    raise Failure(message)


def pin(name, value):
    expected = EXPECTED[name]
    if expected is None:
        log(f"[钉值] EXPECTED[{name!r}] 应当填 {value!r}")
        return value
    if expected != value:
        fail(f"{name} 现算是 {value!r}，钉住的是 {expected!r}（换版本 / 换规则了？先核清楚，再一起改生成器和钉值）")
    return value


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def sha1_hex(data):
    return hashlib.sha1(data).hexdigest()


def git_blob_sha1(data):
    return hashlib.sha1(b"blob " + str(len(data)).encode("ascii") + b"\0" + data).hexdigest()


def version_tuple(text):
    return tuple(int(part) for part in text.split("."))


def no_longer(left, right):
    """两个版本元组比大小（短的当后面补 0）。"""
    length = max(len(left), len(right))
    return left + (0,) * (length - len(left)) <= right + (0,) * (length - len(right))


def package_urls(file, sha1):
    """一个包的全部来源：主池六家 + snapshot（按文件 SHA1）。"""
    name = file.rsplit("/", 1)[-1]
    return [base + file for base in MAIN_BASES] + [f"{SNAPSHOT_BASE}{sha1}/{name}"]


def inside(subtree, path):
    return path == subtree or path.startswith(subtree + "/")


def glob_regex(pattern):
    """和 tar.mjs 的 globToRegExp 同一个算法（* 不跨目录、** 跨目录、? 一个字符，整段匹配）。"""
    source = "^"
    index = 0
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


def is_clean_relative(path):
    return (
        isinstance(path, str) and path != "" and not path.startswith("/") and "\\" not in path and "\0" not in path
        and all(part not in ("", ".", "..") for part in path.split("/"))
    )


def write_atomic(path, data):
    """写文件：先写同目录的临时文件再换名，不留半截。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp-{os.getpid()}")
    try:
        with open(temporary, "wb") as handle:
            handle.write(data)
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


# ── 联网（只走 HTTPS，只认 Debian 官方 / 公开镜像 / snapshot 和 GitHub 官方两个主机）──────────────────────────────
DEBIAN_HOSTS = frozenset(urllib.parse.urlparse(base).hostname for base in MAIN_BASES) | {SNAPSHOT_HOST}
UPSTREAM_HOSTS = frozenset({"raw.githubusercontent.com", "api.github.com"})
BUILDD_HOSTS = frozenset({"buildd.debian.org"})
ALLOWED_HOSTS = DEBIAN_HOSTS | UPSTREAM_HOSTS | BUILDD_HOSTS


class HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    """重定向只许还是 HTTPS、还是名单里的主机（不让任何 http:// 或陌生主机混进来）。"""

    def redirect_request(self, request, fp, code, msg, headers, newurl):
        parsed = urllib.parse.urlparse(newurl)
        if parsed.scheme != "https" or parsed.hostname not in ALLOWED_HOSTS:
            fail(f"{request.full_url} 重定向到了不许去的地址：{newurl}")
        return urllib.request.HTTPRedirectHandler.redirect_request(self, request, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(HttpsOnlyRedirect())
_THREAD_LOCAL = threading.local()


def _opener():
    """线程独立的 HTTPS opener（--verify-sources 并发核 URL 时各线程用自己的 handler，避免共享状态）。"""
    opener = getattr(_THREAD_LOCAL, "opener", None)
    if opener is None:
        opener = urllib.request.build_opener(HttpsOnlyRedirect())
        _THREAD_LOCAL.opener = opener
    return opener


def check_url(url):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in ALLOWED_HOSTS:
        fail(f"地址不是 HTTPS 官方源 / 公开镜像：{url}")
    return parsed


def http_request(url, limit, method="GET", headers=None, timeout=HTTP_TIMEOUT, truncate=False):
    """一个 HTTP 请求：GET 时最多读 limit 字节（truncate=False 时多一个字节就报错，不给无上限读）。
    返回 (字节, 状态码, 响应头)。"""
    check_url(url)
    request = urllib.request.Request(url, method=method, headers={**{"User-Agent": USER_AGENT}, **(headers or {})})
    with _opener().open(request, timeout=timeout) as response:
        data = response.read(limit + (0 if truncate else 1)) if method == "GET" else b""
        status = response.status
        response_headers = response.headers
    if len(data) > limit:
        fail(f"{url} 回了超过 {limit} 字节")
    return data, status, response_headers


def decode_upstream(url, data):
    """GitHub Contents API 回的是 JSON（base64 正文）；raw 地址回的就是正文。"""
    if not url.startswith("https://api.github.com/"):
        return data
    try:
        document = json.loads(data.decode("utf-8"))
        content = base64.b64decode(document["content"].replace("\n", ""), validate=True)
    except (ValueError, KeyError, TypeError) as error:
        fail(f"{url} 不是 Contents API 的文件应答：{error}")
    if document.get("encoding") != "base64" or not isinstance(content, bytes):
        fail(f"{url} 的 Contents API 应答不是 base64 文件内容")
    return content


def load_asset(relative, urls, size, digest, root, network, decode=None):
    """取一个固定资产（.deb 或上游小文本）。
    先在 root 下找：root/<relative>，或 root 任何一层子目录下同名的文件（复用按包分子目录放着的缓存）；字节 / sha256
    对得上的就用。缺了才按 urls 顺序下载（decode 把应答解成字节），核过字节 / sha256 再写到 root/<relative>。
    network=False（--check）时不联网、不写。返回 (字节, 取到它的路径)。"""
    name = relative.rsplit("/", 1)[-1]
    target = root.joinpath(*relative.split("/"))
    candidates = []
    if target.is_file():
        candidates.append(target)
    if root.is_dir():
        for path in sorted(root.rglob(name)):
            if path.is_file() and not path.is_symlink() and path != target:
                candidates.append(path)
    broken = []
    for path in candidates:
        data = path.read_bytes()
        if len(data) == size and sha256(data) == digest:
            log(f"缓存 {name} ← {path}")
            return data, path
        broken.append(f"{path}（{len(data)} 字节 / {sha256(data)}）")
        log(f"缓存里的 {path} 和清单对不上，不采用")
    if not network:
        if broken:
            fail(f"缓存里的 {name} 和清单对不上（字节 / sha256）：{'；'.join(broken)}")
        fail(f"缓存里没有 {name}（在 {root} 下找过；--check 不联网，取不到）")
    last = None
    for url in urls:
        try:
            data, _status, _headers = http_request(url, max(MAX_DOWNLOAD_BYTES, size), headers=_headers_for(url))
            data = decode(url, data) if decode else data
        except Exception as error:  # 这个来源不行就换下一个
            last = error
            log(f"取不到 {url}：{error}")
            continue
        if len(data) != size or sha256(data) != digest:
            last = Failure(f"{url} 回来的字节 / sha256 和清单对不上（{len(data)} 字节 / {sha256(data)}，清单是 {size} / {digest}）")
            log(f"  {last}")
            continue
        write_atomic(target, data)
        log(f"下了 {len(data)} 字节 ← {url}，存到 {target}")
        return data, target
    fail(f"所有来源都取不到：{name}（{last}）")


def _headers_for(url):
    return {"Accept": "application/vnd.github+json"} if url.startswith("https://api.github.com/") else {}


# ── ar + tar（只读字节：不落盘、不运行）────────────────────────────────────────────────────────────────────────
def sanitize_entry_path(raw, label):
    """和设备上 tar.mjs 的 sanitizeEntryPath 同一个口径：反斜杠当斜杠，拒绝绝对路径 / 盘符 / ..，去掉空段和「.」。"""
    if not raw or "\0" in raw:
        fail(f"{label}：tar 条目路径为空或带 NUL：{raw!r}")
    unified = raw.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
        fail(f"{label}：tar 条目是绝对路径：{raw!r}")
    clean = []
    for part in unified.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            fail(f"{label}：tar 条目带 ..：{raw!r}")
        clean.append(part)
    return "/".join(clean)


def ar_members(raw, label):
    """解析 .deb 的 ar 归档 -> {成员名: 字节}。口径同设备上的 extractDebDataMember，外加严格的边界检查。"""
    if not raw.startswith(b"!<arch>\n"):
        fail(f"{label}：不是 .deb（开头不是 ar 归档）")
    members = {}
    offset = 8
    while offset < len(raw):
        header = raw[offset:offset + 60]
        if len(header) != 60 or header[58:60] != b"`\n":
            fail(f"{label}：ar 头坏了（偏移 {offset}）")
        try:
            name = header[0:16].decode("ascii").strip().rstrip("/")
            size_text = header[48:58].decode("ascii").strip()
        except UnicodeDecodeError:
            fail(f"{label}：ar 头不是 ASCII（偏移 {offset}）")
        if not re.fullmatch(r"\d+", size_text):
            fail(f"{label}：ar 成员大小读不出来（偏移 {offset}）")
        size = int(size_text)
        body = offset + 60
        end = body + size
        if end > len(raw):
            fail(f"{label}：ar 成员 {name or '?'} 越界")
        if not name or name in members:
            fail(f"{label}：ar 成员名重复或为空：{name!r}")
        if name.startswith("#1/"):
            fail(f"{label}：ar 成员用了 BSD 长文件名（设备上的解包器不认）：{name!r}")
        members[name] = raw[body:end]
        offset = end + (size & 1)
    if offset != len(raw):
        fail(f"{label}：ar 归档尾部有多余字节")
    return members


def decompress_capped(raw, kind, label):
    """把 data.tar.xz / data.tar.gz 解开成一段字节（上限 MAX_TAR_BYTES，防解压炸弹）。设备上的解包器也只认这两种。"""
    cap = MAX_TAR_BYTES
    chunks = []
    total = 0
    position = 0
    step = 1 << 20
    if kind == "xz":
        engine = lzma.LZMADecompressor()
        pull = lambda block, limit: engine.decompress(block, max_length=limit)
        finished = lambda: engine.eof
        hungry = lambda: engine.needs_input
    else:
        engine = zlib.decompressobj(31)
        pull = lambda block, limit: engine.decompress(block, limit)
        finished = lambda: engine.eof
        hungry = lambda: not engine.unconsumed_tail
    try:
        while True:
            block = raw[position:position + step]
            position += len(block)
            piece = pull(block, cap - total + 1)
            while True:
                total += len(piece)
                chunks.append(piece)
                if total > cap:
                    fail(f"{label}：data.tar.{kind} 解开超过 {cap} 字节")
                if finished() or hungry():
                    break
                piece = pull(b"", cap - total + 1)
            if finished():
                break
            if position >= len(raw):
                fail(f"{label}：data.tar.{kind} 不完整")
    except (lzma.LZMAError, zlib.error, EOFError) as error:
        fail(f"{label}：data.tar.{kind} 解不开（{error}）")
    return b"".join(chunks)


def entry_kind(info):
    """tar 条目的类别（按 typeflag 原值分，和设备上解包器的判断一致）：f 普通文件、d 目录、l 软链、h 硬链、设备、其它。"""
    kind = info.type
    if kind in (tarfile.REGTYPE, tarfile.AREGTYPE, b""):
        return "f"
    if kind == tarfile.DIRTYPE:
        return "d"
    if kind == tarfile.SYMTYPE:
        return "l"
    if kind == tarfile.LNKTYPE:
        return "h"
    if kind in (tarfile.CHRTYPE, tarfile.BLKTYPE, tarfile.FIFOTYPE):
        return "device"
    return "other"


class Deb(object):
    """一个解析好的 .deb：data.tar 解在内存里，条目路径按设备上解包器的口径归一化。只有读的方法。"""

    def __init__(self, name, data):
        self.name = name
        self.bytes = len(data)
        self.sha256 = sha256(data)
        self.sha1 = sha1_hex(data)
        members = ar_members(data, f"{name}.deb")
        if members.get("debian-binary") != b"2.0\n":
            fail(f"{name}.deb：debian-binary 不是「2.0」")
        data_members = sorted(item for item in members if item.startswith("data.tar."))
        if len(data_members) != 1:
            fail(f"{name}.deb：data.tar.* 成员不是恰好一个：{data_members}")
        self.archive = data_members[0]
        kind = self.archive.rsplit(".", 1)[-1]
        if kind not in ("xz", "gz"):
            fail(f"{name}.deb：{self.archive} 设备上的解包器不认（只认 xz / gz）")
        plain = decompress_capped(members[self.archive], kind, f"{name}.deb")
        self.tar_bytes = len(plain)
        try:
            self.tar = tarfile.open(fileobj=io.BytesIO(plain), mode="r:")
            infos = self.tar.getmembers()
        except (tarfile.TarError, OSError, EOFError) as error:
            fail(f"{name}.deb：data.tar 读不出来（{error}）")
        self.entries = {}
        self.kinds = {}
        for info in infos:
            path = sanitize_entry_path(info.name, f"{name}.deb")
            kind = entry_kind(info)
            if kind == "device":
                fail(f"{name}.deb：包里有设备节点 {info.name}——设备上整包拒绝")
            self.kinds[kind] = self.kinds.get(kind, 0) + 1
            if not path:
                continue  # 根目录条目（"./"）
            if path in self.entries:
                fail(f"{name}.deb：tar 条目归一化后重名：{path}")
            self.entries[path] = {"kind": kind, "mode": info.mode, "size": info.size, "linkname": info.linkname, "info": info}
        self._digests = {}

    def entry(self, path):
        return self.entries.get(path)

    def require_file(self, path):
        entry = self.entries.get(path)
        if entry is None:
            fail(f"{self.name}：包里没有 {path}")
        if entry["kind"] != "f":
            kind = {"l": "软链", "h": "硬链", "d": "目录"}.get(entry["kind"], entry["kind"])
            fail(f"{self.name}：{path} 不是普通文件（是{kind}）——设备上解包器不落它")
        return entry

    def read(self, path):
        entry = self.require_file(path)
        try:
            handle = self.tar.extractfile(entry["info"])
            if handle is None:
                fail(f"{self.name}：{path} 读不出来")
            data = handle.read()
        except (tarfile.TarError, OSError, EOFError) as error:
            fail(f"{self.name}：读 {path} 失败（{error}）")
        if len(data) != entry["size"]:
            fail(f"{self.name}：{path} 读出 {len(data)} 字节，tar 头写的是 {entry['size']}")
        return data

    def digest(self, path):
        if path not in self._digests:
            self._digests[path] = sha256(self.read(path))
        return self._digests[path]


def simulate_picks(specs, debs, support_paths):
    """按 engine/cli/tar.mjs 的 extractDebPick 口径把规则模拟一遍：exact 优先且必须命中真文件；subtree 取整棵子树里的
    普通文件、软链 / 硬链 / 其它不落盘、按 exclude 过滤；每个包的单文件 / 合计字节不过设备上的上限；落盘路径只在
    允许的前缀下、全局不重复（包括不和附件撞名——copySupport 遇到同名文件会报错）。
    返回 (取到的文件 [{dest, package, path, bytes, mode, rule}], {包名: (件数, 字节)})。"""
    taken = []
    owners = {}
    per_package = {}
    for spec in specs:
        package = spec["name"]
        deb = debs[package]
        exact_rules = {}
        subtree_rules = []
        for rule in spec["pick"]:
            has_exact = "exact" in rule
            has_subtree = "subtree" in rule
            if has_exact == has_subtree:
                fail(f"{package}：规则必须且只能写 exact 或 subtree 其中一种：{rule}")
            if has_exact:
                exact, dest = rule["exact"], rule["dest"]
                if not is_clean_relative(exact) or not is_clean_relative(dest):
                    fail(f"{package}：规则写得不对：{rule}")
                if not dest.startswith(DEST_PREFIXES):
                    fail(f"{package}：落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下")
                if rule.get("mode") not in (0o755, 0o644):
                    fail(f"{package}：{dest} 的 mode 应当是 0o755 或 0o644")
                if exact in exact_rules:
                    fail(f"{package}：同一条 exact 出现了两次（{exact}）——解包器第二条永远匹配不上，会报缺文件")
                entry = deb.entries.get(exact)
                if entry is None or entry["kind"] != "f":
                    kind = entry["kind"] if entry is not None else "不存在"
                    fail(f"{package}：{exact} 不是包里的真文件（{kind}）——解包器会报缺文件")
                exact_rules[exact] = rule
            else:
                subtree = rule["subtree"]
                dest = rule.get("dest", subtree)
                if not is_clean_relative(subtree) or not is_clean_relative(dest):
                    fail(f"{package}：子树规则写得不对：{rule}")
                if not allowed_dest(dest):
                    fail(f"{package}：子树落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下")
                if "mode" in rule:
                    fail(f"{package}：子树规则 {subtree} 不该带 mode")
                exclude = rule.get("exclude", [])
                if not isinstance(exclude, list) or not all(isinstance(item, str) and item for item in exclude):
                    fail(f"{package}：子树规则 {subtree} 的 exclude 写得不对：{exclude}")
                subtree_rules.append([rule, dest, [glob_regex(item) for item in exclude], 0])
        files = []
        for path in sorted(deb.entries):
            entry = deb.entries[path]
            if entry["kind"] != "f":
                continue  # 目录、软链、硬链、其它：解包器直接跳过
            rule = None
            if path in exact_rules:
                rule = exact_rules[path]
                dest, mode = rule["dest"], rule["mode"]
            else:
                for item in subtree_rules:
                    if not inside(item[0]["subtree"], path):
                        continue
                    inner = path[len(item[0]["subtree"]):].lstrip("/")
                    if not inner or any(pattern.match(inner) for pattern in item[2]):
                        break
                    dest = posixpath.join(item[1], inner)
                    mode = 0o755 if (entry["mode"] & 0o111) else 0o644
                    rule = item[0]
                    item[3] += 1
                    break
            if rule is None:
                continue
            if not dest.startswith(DEST_PREFIXES) or not is_clean_relative(dest):
                fail(f"{package}：落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下")
            files.append({"dest": dest, "package": package, "path": path, "bytes": entry["size"], "mode": mode, "rule": rule})
        for exact, rule in exact_rules.items():
            if not any(item["path"] == exact for item in files):
                fail(f"{package}：exact {exact} 没有命中（包里的真文件怎么没匹配上？）")
        for item in subtree_rules:
            if item[3] == 0:
                fail(f"{package}：子树 {item[0]['subtree']} 一个文件都没取到——解包器会报缺文件")
        total = 0
        for item in files:
            if item["bytes"] > INSTALL_MAX_FILE_BYTES:
                fail(f"{package}：{item['dest']} 有 {item['bytes']} 字节，超过设备上解包器的单文件上限 {INSTALL_MAX_FILE_BYTES}")
            total += item["bytes"]
            owner = f"{package}:{item['path']}"
            if item["dest"] in owners:
                fail(f"{item['dest']} 被写了两遍（{owners[item['dest']]} 和 {owner}）——后写的盖前面的")
            if item["dest"] in support_paths:
                fail(f"{item['dest']} 既是包里取的（{owner}），附件里又有——copySupport 遇到同名文件会报错")
            owners[item["dest"]] = owner
        if total > INSTALL_MAX_TOTAL_BYTES:
            fail(f"{package}：取的文件合计 {total} 字节，超过设备上解包器的合计上限 {INSTALL_MAX_TOTAL_BYTES}")
        per_package[package] = (len(files), total)
        taken.extend(files)
    return taken, per_package


# ── ELF（自写的 ELF64 解析，只用标准库；有 llvm-readelf 时交叉核对）──────────────────────────────────────────────
PT_LOAD, PT_DYNAMIC, PT_INTERP = 1, 2, 3
SHT_DYNAMIC = 6
SHT_GNU_VERDEF = 0x6FFFFFFD
SHT_GNU_VERNEED = 0x6FFFFFFE
DT_NULL, DT_NEEDED, DT_STRTAB, DT_STRSZ, DT_SONAME, DT_RPATH, DT_RUNPATH = 0, 1, 5, 10, 14, 15, 29
EM_AARCH64 = 183
ELF_TYPES = {2: "EXEC", 3: "DYN"}


def parse_elf(data, label):
    try:
        return _parse_elf(data, label)
    except struct.error as error:
        fail(f"{label}：ELF 结构读不出来（{error}）")


def _parse_elf(data, label):
    def check_range(offset, length, what):
        if offset < 0 or length < 0 or offset + length > len(data):
            fail(f"{label}：{what} 越界（{offset}+{length} > {len(data)}）")

    def c_string(raw, offset):
        if offset < 0 or offset >= len(raw):
            fail(f"{label}：字符串表偏移越界")
        end = raw.find(b"\0", offset)
        if end < 0:
            fail(f"{label}：字符串没有结尾的 NUL")
        return raw[offset:end].decode("utf-8", "replace")

    check_range(0, 64, "ELF 头")
    if data[:4] != b"\x7fELF":
        fail(f"{label}：不是 ELF")
    if data[4] != 2 or data[5] != 1:
        fail(f"{label}：只支持 little-endian ELF64（class {data[4]} / data {data[5]}）")
    (e_type, e_machine, _version, _entry, e_phoff, e_shoff, _flags, _ehsize, e_phentsize, e_phnum,
     e_shentsize, e_shnum, e_shstrndx) = struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
    segments = []
    if e_phnum:
        check_range(e_phoff, e_phnum * 56, "程序头表")
        if e_phentsize != 56:
            fail(f"{label}：程序头长度不是 56")
        segments = [struct.unpack_from("<IIQQQQQQ", data, e_phoff + index * 56) for index in range(e_phnum)]
    sections = []
    shstrndx = 0
    if e_shoff:
        check_range(e_shoff, 64, "节头表")
        first = struct.unpack_from("<IIQQQQIIQQ", data, e_shoff)
        shnum = e_shnum if e_shnum != 0 else first[5]
        shstrndx = e_shstrndx if e_shstrndx != 0xFFFF else first[6]
        if shnum:
            check_range(e_shoff, shnum * 64, "节头表")
            if e_shentsize != 64:
                fail(f"{label}：节头长度不是 64")
            sections = [struct.unpack_from("<IIQQQQIIQQ", data, e_shoff + index * 64) for index in range(shnum)]
            if shstrndx >= shnum:
                fail(f"{label}：节名表索引越界")
    names = []
    if sections:
        table = sections[shstrndx]
        check_range(table[4], table[5], "节名表")
        raw = bytes(data[table[4]:table[4] + table[5]])
        names = [c_string(raw, section[0]) for section in sections]

    def section_data(index, what):
        check_range(sections[index][4], sections[index][5], what)
        return bytes(data[sections[index][4]:sections[index][4] + sections[index][5]])

    def file_offset(address):
        """虚拟地址 -> 文件偏移（按 LOAD 段换算）。"""
        for segment in segments:
            if segment[0] == PT_LOAD and segment[3] <= address < segment[3] + segment[5]:
                return segment[2] + (address - segment[3])
        fail(f"{label}：虚拟地址 {address:#x} 不在任何 LOAD 段里")

    # 动态段：优先用节头表里的 .dynamic（字符串表取 sh_link 指的 .dynstr）；没有节头表时用 PT_DYNAMIC + DT_STRTAB。
    entries = []
    strings = None
    body = None
    dynamic_index = next((index for index, section in enumerate(sections) if section[1] == SHT_DYNAMIC), None)
    if dynamic_index is not None:
        body = section_data(dynamic_index, ".dynamic")
        link = sections[dynamic_index][6]
        if link >= len(sections):
            fail(f"{label}：.dynamic 的 sh_link 越界")
        strings = section_data(link, ".dynstr")
    else:
        segment = next((item for item in segments if item[0] == PT_DYNAMIC), None)
        if segment is not None:
            check_range(segment[2], segment[5], "PT_DYNAMIC")
            body = bytes(data[segment[2]:segment[2] + segment[5]])
    if body is not None:
        for offset in range(0, len(body) - 15, 16):
            tag, value = struct.unpack_from("<qQ", body, offset)
            if tag == DT_NULL:
                break
            entries.append((tag, value))
        if dynamic_index is None and entries:
            strtab = next((value for tag, value in entries if tag == DT_STRTAB), None)
            strsz = next((value for tag, value in entries if tag == DT_STRSZ), 0)
            if strtab is None:
                fail(f"{label}：动态段没有 DT_STRTAB")
            start = file_offset(strtab)
            check_range(start, strsz, ".dynstr")
            strings = bytes(data[start:start + strsz])

    def dynamic_string(value):
        if strings is None:
            fail(f"{label}：动态段没有字符串表")
        if value >= len(strings):
            fail(f"{label}：动态字符串偏移越界")
        return c_string(strings, value)

    needed = [dynamic_string(value) for tag, value in entries if tag == DT_NEEDED]
    soname = next((dynamic_string(value) for tag, value in entries if tag == DT_SONAME), None)
    rpath = [dynamic_string(value) for tag, value in entries if tag == DT_RPATH]
    runpath = [dynamic_string(value) for tag, value in entries if tag == DT_RUNPATH]

    interpreter = None
    loads = []
    for segment in segments:
        kind, _flags, offset, _vaddr, _paddr, filesz, memsz, align = segment
        if kind == PT_INTERP:
            check_range(offset, filesz, "PT_INTERP")
            interpreter = data[offset:offset + filesz].rstrip(b"\0").decode("utf-8", "replace")
        elif kind == PT_LOAD:
            check_range(offset, filesz, "PT_LOAD")
            loads.append({"offset": offset, "fileBytes": filesz, "memoryBytes": memsz, "align": align})

    # 符号版本需求（.gnu.version_r）和定义（.gnu.version_d）。
    verneed = []
    verdef = set()
    for index, section in enumerate(sections):
        if section[1] not in (SHT_GNU_VERNEED, SHT_GNU_VERDEF):
            continue
        link = section[6]
        if link >= len(sections):
            fail(f"{label}：版本节的 sh_link 越界")
        strings = section_data(link, "版本字符串表")
        body = section_data(index, "版本节")
        if section[1] == SHT_GNU_VERNEED:
            cursor = 0
            for _ in range(100000):
                if cursor + 16 > len(body):
                    fail(f"{label}：.gnu.version_r 越界")
                _version, count, file, aux, following = struct.unpack_from("<HHIII", body, cursor)
                library = c_string(strings, file)
                aux_cursor = cursor + aux
                versions = []
                for _ in range(count):
                    if aux_cursor + 16 > len(body):
                        fail(f"{label}：.gnu.version_r 的 auxiliary 越界")
                    _hash, _flags, _other, name, next_aux = struct.unpack_from("<IHHII", body, aux_cursor)
                    versions.append(c_string(strings, name))
                    if next_aux == 0:
                        break
                    aux_cursor += next_aux
                verneed.append((library, versions))
                if following == 0:
                    break
                cursor += following
            else:
                fail(f"{label}：.gnu.version_r 的链条绕不出来")
        else:
            cursor = 0
            for _ in range(100000):
                if cursor + 20 > len(body):
                    fail(f"{label}：.gnu.version_d 越界")
                _version, _flags, _index, count, _hash, aux, following = struct.unpack_from("<HHHHIII", body, cursor)
                if count >= 1 and aux:
                    if cursor + aux + 8 > len(body):
                        fail(f"{label}：.gnu.version_d 的 auxiliary 越界")
                    name, _next = struct.unpack_from("<II", body, cursor + aux)
                    verdef.add(c_string(strings, name))
                if following == 0:
                    break
                cursor += following
            else:
                fail(f"{label}：.gnu.version_d 的链条绕不出来")

    build_id = None
    for index, name in enumerate(names):
        if name == ".note.gnu.build-id":
            note = section_data(index, ".note.gnu.build-id")
            if len(note) >= 16:
                name_size, desc_size, note_type = struct.unpack_from("<III", note, 0)
                start = 12 + ((name_size + 3) & ~3)
                if note_type == 3 and desc_size > 0 and start + desc_size <= len(note):
                    build_id = note[start:start + desc_size].hex()
    return {
        "label": label,
        "bytes": len(data),
        "elfType": ELF_TYPES.get(e_type, str(e_type)),
        "machine": "AArch64" if e_machine == EM_AARCH64 else str(e_machine),
        "interpreter": interpreter,
        "dynamic": bool(entries) or interpreter is not None,
        "needed": needed,
        "soname": soname,
        "rpath": rpath,
        "runpath": runpath,
        "loadSegments": loads,
        "verneed": verneed,
        "verdef": sorted(verdef),
        "buildId": build_id,
    }


def parse_readelf(text, label):
    """解析 `llvm-readelf -h -l -d -V` 的输出（和 tools/build-imagemagick-packages.py 同一个办法）。"""
    machine_match = re.search(r"^\s*Machine:\s+(.+?)\s*$", text, re.M)
    type_match = re.search(r"^\s*Type:\s+(.+?)\s*$", text, re.M)
    if machine_match is None or type_match is None:
        fail(f"llvm-readelf 的输出里没有 ELF 头（{label}）")
    aligns = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 8 and parts[0] == "LOAD" and parts[-1].startswith("0x"):
            try:
                aligns.append(int(parts[-1], 16))
            except ValueError:
                pass
    soname_match = re.search(r"\(SONAME\)\s+Library soname:\s+\[(.+?)\]", text)
    interp_match = re.search(r"Requesting program interpreter:\s+([^\]]+)\]", text)
    # 版本需求段和版本定义段：哪个在前按实际输出找，不写死顺序。
    need_at = text.find("Version needs section")
    def_at = text.find("Version definition section")
    need_text = text[need_at:] if need_at >= 0 else ""
    def_text = text[def_at:] if def_at >= 0 else ""
    if need_at >= 0 and def_at > need_at:
        need_text = text[need_at:def_at]
    if def_at >= 0 and need_at > def_at:
        def_text = text[def_at:need_at]
    verneed = []
    current = None
    for line in need_text.splitlines():
        match = re.search(r"\bFile:\s+(\S+)\s+Cnt:", line)
        if match:
            current = match.group(1)
            continue
        match = re.search(r"^\s+\S+:\s+Name:\s+(\S+)\s+Flags:", line)
        if match and current is not None:
            verneed.append((current, match.group(1)))
    return {
        "machine": machine_match.group(1).strip(),
        "type": type_match.group(1).strip(),
        "interp": interp_match.group(1).strip() if interp_match else None,
        "align": min(aligns) if aligns else 0,
        "needed": re.findall(r"\(NEEDED\)\s+Shared library:\s+\[(.+?)\]", text),
        "soname": soname_match.group(1) if soname_match else None,
        "rpath": re.findall(r"\(RPATH\)\s+Library rpath:\s+\[(.+?)\]", text),
        "runpath": re.findall(r"\(RUNPATH\)\s+Library runpath:\s+\[(.+?)\]", text),
        "verneed": verneed,
        "verdef": set(re.findall(r"\bName:\s+(\S+)", def_text)),
    }


class ElfInspector(object):
    """ELF 解析入口：自写的解析为准，带了 llvm-readelf 就把同一份字节交给它读一遍，两边对不上就报错。
    临时文件只放系统临时目录，用完就删；绝不执行包里的程序。"""

    def __init__(self, readelf):
        self.readelf = readelf
        self.cache = {}
        self.directory = None
        self.counter = 0
        self.cross_checked = 0

    def inspect(self, data, label):
        if label in self.cache:
            return self.cache[label]
        info = parse_elf(data, label)
        if self.readelf is not None:
            self._cross_check(data, label, info)
            self.cross_checked += 1
        self.cache[label] = info
        return info

    def _cross_check(self, data, label, info):
        if self.directory is None:
            self.directory = tempfile.mkdtemp(prefix="pandoc-elf-")
        self.counter += 1
        path = os.path.join(self.directory, f"{self.counter}.elf")
        try:
            with open(path, "wb") as handle:
                handle.write(data)
            result = subprocess.run([str(self.readelf), "-h", "-l", "-d", "-V", path], capture_output=True, text=True)
        finally:
            if os.path.exists(path):
                os.unlink(path)
        if result.returncode != 0:
            fail(f"llvm-readelf 读 {label} 失败（退出码 {result.returncode}）：{result.stderr.strip()[:300]}")
        other = parse_readelf(result.stdout, label)
        mine_align = min([item["align"] for item in info["loadSegments"]] or [0])
        mine_need = sorted({(library, version) for library, versions in info["verneed"] for version in versions})
        problems = []
        if other["machine"] != info["machine"]:
            problems.append(f"机器：自写解析 {info['machine']} / readelf {other['machine']}")
        if ("EXEC" in other["type"]) != (info["elfType"] == "EXEC") or ("DYN" in other["type"]) != (info["elfType"] == "DYN"):
            problems.append(f"类型：自写解析 {info['elfType']} / readelf {other['type']}")
        if other["interp"] != info["interpreter"]:
            problems.append(f"解释器：自写解析 {info['interpreter']!r} / readelf {other['interp']!r}")
        if other["align"] != mine_align:
            problems.append(f"LOAD 最小对齐：自写解析 {mine_align:#x} / readelf {other['align']:#x}")
        if other["needed"] != info["needed"]:
            problems.append(f"NEEDED：自写解析 {info['needed']} / readelf {other['needed']}")
        if other["soname"] != info["soname"]:
            problems.append(f"SONAME：自写解析 {info['soname']!r} / readelf {other['soname']!r}")
        if other["rpath"] != info["rpath"] or other["runpath"] != info["runpath"]:
            problems.append(f"RPATH / RUNPATH：自写解析 {info['rpath']} {info['runpath']} / readelf {other['rpath']} {other['runpath']}")
        if sorted(set(other["verneed"])) != mine_need:
            problems.append(f"版本需求：自写解析 {mine_need} / readelf {sorted(set(other['verneed']))}")
        if other["verdef"] != set(info["verdef"]):
            problems.append(f"版本定义：自写解析 {info['verdef']} / readelf {sorted(other['verdef'])}")
        if problems:
            fail(f"{label}：自写的 ELF 解析和 llvm-readelf 对不上：\n  " + "\n  ".join(problems))

    def close(self):
        if self.directory is not None:
            shutil.rmtree(self.directory, ignore_errors=True)
            self.directory = None


def find_readelf(explicit):
    """找 NDK 的 llvm-readelf：--readelf 指的 > 环境变量 PANDOC_READELF > 固定版本的 NDK > 任意版本 NDK > PATH。"""
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_file():
            fail(f"--readelf 指的文件不在：{path}")
        return path
    candidates = []
    env = os.environ.get("PANDOC_READELF")
    if env:
        candidates.append(Path(env).expanduser())
    sdk = Path(os.environ.get("ANDROID_HOME") or (Path.home() / "Library/Android/sdk"))
    ndk = sdk / "ndk"
    candidates.append(ndk / "27.2.12479018/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-readelf")
    if ndk.is_dir():
        candidates.extend(sorted(ndk.glob("*/toolchains/llvm/prebuilt/*/bin/llvm-readelf")))
    which = shutil.which("llvm-readelf")
    if which:
        candidates.append(Path(which))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def load_glibc(directory, explicit, inspector):
    """engine/glibc241/ 的运行库（只读，一个字节不写）：核对 manifest.json 里每个文件的 sha256，读 SONAME 和 verdef。
    目录在就按真文件核；不在（且不是 --glibc 明确指的）就只用内置名单核 NEEDED 闭包和版本上限。
    返回 {"mode": "dir" / "names", "dir": 目录或 None, "have": {SONAME: 解析结果}, "names": [提供的库名]}。"""
    manifest_path = directory / "manifest.json"
    if not manifest_path.is_file():
        if explicit:
            fail(f"--glibc 指的目录里没有 manifest.json：{directory}")
        log(f"没找到 {directory}：glibc241 只按内置名单核 NEEDED 闭包和版本上限，没对真实库核 verdef")
        return {"mode": "names", "dir": None, "have": {}, "names": list(GLIBC241_PROVIDES)}
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except ValueError as error:
        fail(f"{manifest_path} 不是 JSON：{error}")
    if not isinstance(manifest, dict) or not manifest:
        fail(f"{manifest_path} 不是「文件名 -> sha256」的表")
    have = {}
    for filename in sorted(manifest):
        path = directory / filename
        if "/" in filename or filename in ("", ".", "..") or not path.is_file():
            fail(f"{directory} 里缺 manifest.json 上写的 {filename}")
        data = path.read_bytes()
        if sha256(data) != manifest[filename]:
            fail(f"{path} 和 manifest.json 里的 sha256 对不上（被换过？）")
        info = inspector.inspect(data, f"glibc241/{filename}")
        soname = LOADER_SONAME if filename == GLIBC241_LOADER_FILE else filename
        if info["soname"] != soname:
            fail(f"{path} 的 SONAME 是 {info['soname']!r}，按名单应当是 {soname}")
        have[soname] = info
    missing = [name for name in GLIBC241_PROVIDES if name not in have]
    if missing:
        fail(f"engine/glibc241 里缺内置名单上有的库：{missing}（生成器的 GLIBC241_PROVIDES 要更新）")
    log(f"glibc241：{directory} 的 {len(have)} 个库 sha256 和 manifest.json 一致，SONAME / verdef 读到了")
    return {"mode": "dir", "dir": directory, "have": have, "names": sorted(have)}


def verify_elves(taken, debs, inspector, glibc):
    """逐个 ELF 核：AArch64、ELF64、类型（程序 EXEC / 库 DYN）、解释器、每个 LOAD 段 16 KB 对齐、没有 RPATH / RUNPATH、
    NEEDED 闭包（lib/ 里取的库 + glibc241 的库）、符号版本不过上限且提供方真有这个版本、库的 SONAME 和落盘名一致。
    返回统计（给 SOURCES.txt 和日志用）。"""
    elves = {}
    for item in taken:
        dest = item["dest"]
        if not dest.startswith(("bin/", "lib/")):
            continue
        data = debs[item["package"]].read(item["path"])
        if data[:4] != b"\x7fELF":
            fail(f"{dest} 落在 bin/ lib/ 下，可它不是 ELF")
        info = dict(inspector.inspect(data, f"{item['package']}:{item['path']}"))
        info.update({"dest": dest, "package": item["package"], "path": item["path"], "sha256": sha256(data), "bytes": len(data)})
        elves[dest] = info
    pin("elfCount", len(elves))
    our_libs = {dest[len("lib/"):]: info for dest, info in elves.items() if dest.startswith("lib/") and "/" not in dest[len("lib/"):]}
    problems = []
    highest = {}
    highest_where = {}
    other_versions = {}
    glibc_used = set()
    unverified = []
    libs_with_interp = []
    for dest, info in sorted(elves.items()):
        label = f"{info['package']}:{info['path']}（->{dest}）"
        if info["machine"] != "AArch64":
            problems.append(f"{label} 不是 aarch64（machine={info['machine']}）")
        if dest.startswith("bin/"):
            if info["elfType"] != "EXEC" and info["elfType"] != "DYN":
                problems.append(f"{label} 的 ELF 类型不认识：{info['elfType']}")
            if not info["dynamic"]:
                problems.append(f"{label} 是静态链接的——护栏垫片（LD_PRELOAD）挂不上去")
            if info["interpreter"] != INTERP:
                problems.append(f"{label} 的加载器是 {info['interpreter']!r}，不是 {INTERP}")
        else:
            if info["elfType"] != "DYN":
                problems.append(f"{label} 是库但 ELF 类型是 {info['elfType']}")
            if info["interpreter"] is not None:
                libs_with_interp.append(dest)
            if info["soname"] != dest[len("lib/"):]:
                problems.append(f"{label} 的 SONAME 是 {info['soname']!r}，落盘名却是 {dest[len('lib/'):]}")
        for segment in info["loadSegments"]:
            if segment["align"] < PAGE_16K:
                problems.append(f"{label} 有 LOAD 段只按 {segment['align']:#x} 对齐，不到 16 KB")
        for value in info["rpath"] + info["runpath"]:
            problems.append(f"{label} 带 {'RPATH' if value in info['rpath'] else 'RUNPATH'} {value!r}（应当没有）")
        for needed in info["needed"]:
            if needed in glibc["names"]:
                glibc_used.add(needed)
                continue
            if needed not in our_libs:
                problems.append(f"{label} 需要的 {needed} 既不在 lib/ 里，也不在 glibc241 的名单里")
        for library, versions in info["verneed"]:
            for version in versions:
                matched = None
                for prefix in VERSION_CEILINGS:
                    if version.startswith(prefix + "_"):
                        matched = prefix
                        break
                if matched is not None:
                    suffix = version.split("_", 1)[1]
                    if not re.fullmatch(r"\d+(?:\.\d+)*", suffix):
                        problems.append(f"{label} 要 {library} 的 {version}，不是数字版本，没法比上限")
                    else:
                        parsed = version_tuple(suffix)
                        ceiling, shown = VERSION_CEILINGS[matched]
                        if not no_longer(parsed, ceiling):
                            problems.append(f"{label} 要 {library} 的 {version}，超过上限 {shown}")
                        current = highest.get(matched)
                        if current is None or not no_longer(parsed, current[0]):
                            highest[matched] = (parsed, version)
                            highest_where[matched] = label
                else:
                    other_versions.setdefault(version.split("_", 1)[0], set()).add(version)
                if library in our_libs:
                    if version not in our_libs[library]["verdef"]:
                        problems.append(f"{label} 要 {library} 的版本 {version}，lib/ 里那一份没有")
                elif library in glibc["have"]:
                    if version not in glibc["have"][library]["verdef"]:
                        problems.append(f"{label} 要 {library} 的版本 {version}，glibc241 里那一份没有")
                elif library in glibc["names"]:
                    unverified.append(f"{dest} 要 {library} 的 {version}")
                else:
                    problems.append(f"{label} 的版本需求表里的库 {library} 既不在 lib/ 也不在 glibc241 里")
    if problems:
        fail("装好之后的 ELF 核不过：\n  " + "\n  ".join(problems))
    top = highest.get("GLIBC")
    pin("glibcHighest", top[1] if top else None)
    stats = {
        "elves": elves,
        "highest": {key: value[1] for key, value in highest.items()},
        "highest_where": {key: highest_where[key] for key in highest},
        "other_versions": {key: sorted(value) for key, value in sorted(other_versions.items())},
        "glibc_used": sorted(glibc_used),
        "unverified": unverified,
        "libs_with_interp": libs_with_interp,
        "min_align": min(segment["align"] for info in elves.values() for segment in info["loadSegments"]),
    }
    return stats


# ── 附件：DOCX 样式和 zcode.latex 模板（都从 pandoc-data 包里的默认文件现算，不是手写文件）────────────────────────────
RFONTS_TAG = re.compile(r"<w:rFonts\b[^>]*/?>")
RFONTS_EAST_ASIA = re.compile(r"\bw:eastAsia=")
WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def patch_docx_styles(default):
    """给 pandoc 默认 DOCX reference 的 styles.xml 里每个 <w:rFonts> 补 w:eastAsia="宋体"（已经写了的不动），别的字节不变。
    返回 (新文件字节, 补了几处)。补完自检：每个 rFonts 都有了；把补的那一截去掉应当还原成包里的原文件；XML 还是良构的。"""
    try:
        text = default.decode("utf-8")
    except UnicodeDecodeError as error:
        fail(f"包里的 {DOCX_STYLES} 不是 UTF-8：{error}")
    tags_before = RFONTS_TAG.findall(text)
    if not tags_before:
        fail(f"包里的 {DOCX_STYLES} 一个 <w:rFonts> 都没有——补东亚字体无从下手")
    added = [0]

    def replace(match):
        tag = match.group(0)
        if RFONTS_EAST_ASIA.search(tag):
            return tag
        added[0] += 1
        return tag.replace("<w:rFonts", '<w:rFonts w:eastAsia="%s"' % EAST_ASIA_FONT, 1)

    patched = RFONTS_TAG.sub(replace, text)
    pin("docxEastAsia", added[0])
    tags_after = RFONTS_TAG.findall(patched)
    if len(tags_after) != len(tags_before):
        fail(f"{DOCX_STYLES}：补完 rFonts 的数量变了（{len(tags_before)} -> {len(tags_after)}）")
    if not all(RFONTS_EAST_ASIA.search(tag) for tag in tags_after):
        fail(f"{DOCX_STYLES}：补完还有没写东亚字体的 rFonts")
    marker = ' w:eastAsia="%s"' % EAST_ASIA_FONT
    if marker in text or patched.replace(marker, "") != text:
        fail(f"{DOCX_STYLES}：补进去的不只是 w:eastAsia，别的字节也变了")
    result = patched.encode("utf-8")
    try:
        root = ElementTree.fromstring(result)
    except ElementTree.ParseError as error:
        fail(f"{DOCX_STYLES}：补完不是良构的 XML：{error}")
    fonts = [element for element in root.iter(WORD_NS + "rFonts")]
    if len(fonts) != len(tags_before):
        fail(f"{DOCX_STYLES}：XML 里的 rFonts 数量和正则数出来的不一样")
    for element in fonts:
        if element.get(WORD_NS + "eastAsia") is None:  # 已经写了别的东亚字体的不动，但每个 rFonts 都得有一个
            fail(f"{DOCX_STYLES}：有 rFonts 补完还没有 w:eastAsia")
    return result, added[0]


# zcode.latex：在包里的 templates/default.latex 上做下面这几处替换（每处必须恰好命中一次，上游模板一变就报错）。
CJK_OPTIONS = "$for(CJKoptions)$$CJKoptions$$sep$,$endfor$"
CJK_OPTIONS_TAIL = "$if(CJKoptions)$,$endif$" + CJK_OPTIONS
FANDOL_SONG = "BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolSong-Bold.otf"
FANDOL_HEI = "BoldFont=FandolHei-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolHei-Bold.otf"
FANDOL_FANG = "AutoFakeBold=true,AutoFakeSlant=true"
LMODERN_BLOCK = "\n".join([
    "$if(fontfamily)$",
    "$else$",
    "$-- Set default font before Beamer theme so the theme can override it",
    "\\usepackage{lmodern}",
    "$endif$",
])
LMODERN_NOTE = ("$-- ZCode XeLaTeX: unicode-math/fontspec already supplies font support; "
                "the external LaTeX payload intentionally has no lmodern.sty.")


def font_line(command, options, font, indent):
    return "%s\\%s[%s%s]{%s}" % (indent, command, options, CJK_OPTIONS_TAIL, font)


XE_CJK_OPTIONS_OLD = "$if(CJKmainfont)$\n\\PassOptionsToPackage{space}{xeCJK}\n$endif$"
XE_CJK_OPTIONS_NEW = "\\PassOptionsToPackage{space}{xeCJK}"
XE_CJK_BLOCK_OLD = "\n".join([
    "$if(CJKmainfont)$",
    "  \\ifXeTeX",
    "    \\usepackage{xeCJK}",
    "    \\setCJKmainfont[%s]{$CJKmainfont$}" % CJK_OPTIONS,
    "    $if(CJKsansfont)$",
    "      \\setCJKsansfont[%s]{$CJKsansfont$}" % CJK_OPTIONS,
    "    $endif$",
    "    $if(CJKmonofont)$",
    "      \\setCJKmonofont[%s]{$CJKmonofont$}" % CJK_OPTIONS,
    "    $endif$",
    "  \\fi",
    "$endif$",
])
XE_CJK_BLOCK_NEW = "\n".join([
    "  \\ifXeTeX",
    "    \\usepackage{xeCJK}",
    # XeLaTeX 下 CJKmainfont 也有默认值 FandolSong-Regular.otf（原来必须显式 -V CJKmainfont 才会进 xeCJK 分支）；
    # 用户给了 -V CJKmainfont=… 时仍用用户指定的字体。
    "    $if(CJKmainfont)$",
    font_line("setCJKmainfont", FANDOL_SONG, "$CJKmainfont$", "      "),
    "    $else$",
    font_line("setCJKmainfont", FANDOL_SONG, "FandolSong-Regular.otf", "      "),
    "    $endif$",
    "    $if(CJKsansfont)$",
    font_line("setCJKsansfont", FANDOL_HEI, "$CJKsansfont$", "      "),
    "    $else$",
    font_line("setCJKsansfont", FANDOL_HEI, "FandolHei-Regular.otf", "      "),
    "    $endif$",
    "    $if(CJKmonofont)$",
    font_line("setCJKmonofont", FANDOL_FANG, "$CJKmonofont$", "      "),
    "    $else$",
    font_line("setCJKmonofont", FANDOL_FANG, "FandolFang-Regular.otf", "      "),
    "    $endif$",
    "  \\fi",
])

TEMPLATE_EDITS = (
    # 1. 去掉默认的 lmodern（外置 LaTeX 载荷里没有 lmodern.sty；XeLaTeX 下 unicode-math / fontspec 已经管字体）。
    (LMODERN_BLOCK, LMODERN_NOTE),
    # 2. xeCJK 的 space 选项不再只在外部给了 CJKmainfont 时才传（模板现在自己默认了 CJKmainfont，也要传上）。
    (XE_CJK_OPTIONS_OLD, XE_CJK_OPTIONS_NEW),
    # 3. XeTeX 下无条件加载 xeCJK：CJKmainfont 默认 FandolSong-Regular.otf、CJKsansfont 默认 FandolHei-Regular.otf、
    #    CJKmonofont 默认 FandolFang-Regular.otf（各配 Fandol 粗体/斜体，等宽用伪粗伪斜），用户传了对应 -V 变量就用用户的。
    (XE_CJK_BLOCK_OLD, XE_CJK_BLOCK_NEW),
)


def derive_zcode_template(default):
    """从包里的 templates/default.latex 生成 zcode.latex，并自检：没有 lmodern、CJK 默认字体和 Fandol 粗斜配置都在、$if / $for 配平。"""
    try:
        text = default.decode("utf-8")
    except UnicodeDecodeError as error:
        fail(f"包里的 {DEFAULT_LATEX} 不是 UTF-8：{error}")
    for index, (old, new) in enumerate(TEMPLATE_EDITS, 1):
        count = text.count(old)
        if count != 1:
            fail(f"{DEFAULT_LATEX} 里第 {index} 处要改的那一段出现了 {count} 次（上游模板变了？核对后再改 TEMPLATE_EDITS）")
        text = text.replace(old, new, 1)
    if re.search(r"\\usepackage(?:\[[^\]]*\])?\{lmodern\}", text):
        fail("zcode.latex 里还有 \\usepackage{lmodern}")
    for needle in ("FandolSong-Regular.otf", "FandolSong-Bold.otf", "FandolKai-Regular.otf", "FandolHei-Bold.otf", "FandolHei-Regular.otf",
                   "FandolFang-Regular.otf", "AutoFakeBold=true,AutoFakeSlant=true",
                   "\\PassOptionsToPackage{space}{xeCJK}", "\\usepackage{xeCJK}"):
        if needle not in text:
            fail(f"zcode.latex 里没有 {needle}")
    if text.count("\\usepackage{xeCJK}") != 1:
        fail("zcode.latex 里 \\usepackage{xeCJK} 应当恰好一次")
    for opening, closing in (("$if(", "$endif$"), ("$for(", "$endfor$")):
        if text.count(opening) != text.count(closing):
            fail(f"zcode.latex 的 {opening} 和 {closing} 不配平（{text.count(opening)} / {text.count(closing)}）")
    return text.encode("utf-8")


# ── 许可（copyright 原文进安装清单；它们引用的全文和上游的 COPYRIGHT / COPYING.md 进附件）───────────────────────────
COMMON_REFERENCE = re.compile(r"/usr/share/common-licenses/(\{[^}]*\}|[A-Za-z0-9.+_-]+)")


def common_license_references(text):
    """copyright 里引用的 /usr/share/common-licenses/<名字>（花括号里逗号分开的多个也算）。"""
    names = set()
    for raw in COMMON_REFERENCE.findall(text):
        for item in raw.strip("{}").split(","):
            name = item.strip().rstrip(".")  # 去掉紧跟在名字后面的句点（句末标点）
            if name:
                names.add(name)
    return sorted(names)


def build_licenses(debs, specs, sources_dir, network):
    """返回 (附件里 LICENSES/ 下的文件 {路径: 字节}, 许可信息)。"""
    support = {}
    copyrights = {}
    references = {}
    for spec in specs:
        package = spec["name"]
        path = "usr/share/doc/%s/copyright" % package
        data = debs[package].read(path)
        copyrights[package] = {"path": path, "bytes": len(data), "sha256": sha256(data)}
        references[package] = common_license_references(data.decode("utf-8"))

    # 全文来自 Debian 官方包 base-files（生成器取全文用，不进安装清单）。先把它的信息记下来，免得被下面的循环变量盖掉。
    base = {
        "name": BASE_FILES[0], "version": BASE_FILES[1], "file": BASE_FILES[2], "bytes": BASE_FILES[3],
        "sha256": BASE_FILES[4], "sha1": BASE_FILES[5], "urls": package_urls(BASE_FILES[2], BASE_FILES[5]),
    }
    data, _path = load_asset(base["file"].rsplit("/", 1)[-1], base["urls"], base["bytes"], base["sha256"],
                             sources_dir / "debian", network)
    common_deb = Deb(base["name"], data)
    common = {}
    for license_name, expected_bytes, expected_digest in COMMON_LICENSES:
        content = common_deb.read(COMMON_PREFIX + license_name)
        if len(content) != expected_bytes or sha256(content) != expected_digest:
            fail(f"base-files 里的 {license_name} 全文是 {len(content)} 字节 / {sha256(content)}，钉住的是 "
                 f"{expected_bytes} / {expected_digest}（Debian 换了文本？核对后再改）")
        support[LICENSES_PREFIX + license_name] = content
        common[license_name] = {"bytes": expected_bytes, "sha256": expected_digest}
    for alias, target in COMMON_LICENSE_ALIASES.items():
        entry = common_deb.entry(COMMON_PREFIX + alias)
        if entry is None or entry["kind"] != "l" or entry["linkname"] != target:
            state = "不存在" if entry is None else f"{entry['kind']} -> {entry['linkname']!r}"
            fail(f"base-files 里 /usr/share/common-licenses/{alias} 是{state}，不是指向 {target} 的软链（Debian 换了指向？）")
    needed = set()
    for package in sorted(references):
        for reference in references[package]:
            resolved = COMMON_LICENSE_ALIASES.get(reference, reference)
            if resolved not in common:
                fail(f"{package} 的 copyright 引用了 /usr/share/common-licenses/{reference}，附件里没有它的全文")
            needed.add(resolved)
    extra = sorted(set(common) - needed)
    if extra:
        log(f"（{', '.join(extra)} 的全文没被 copyright 字面引用，是按实际适用的版本一并带的）")

    # Pandoc 上游的 COPYRIGHT 和 COPYING.md。
    upstream = {}
    for relative, output_name, size, digest, blob, *urls in UPSTREAM:
        data, _path = load_asset(relative, urls, size, digest, sources_dir, network, decode=decode_upstream)
        if git_blob_sha1(data) != blob:
            fail(f"上游 {relative} 的 git blob sha1 是 {git_blob_sha1(data)}，钉住的是 {blob}")
        support[LICENSES_PREFIX + output_name] = data
        upstream[output_name] = {"relative": relative, "bytes": size, "sha256": digest, "blob": blob, "urls": urls}
    info = {
        "copyrights": copyrights,
        "references": references,
        "base_files": base,
        "common": common,
        "upstream": upstream,
    }
    return support, info


# ── 清单和计划 ─────────────────────────────────────────────────────────────────────────────────────────────────────
def package_specs():
    """7 个包的清单（顺序：pandoc、pandoc-data 在前，库按包名字典序）。pick 规则的形状就是安装器要的。"""
    names = [item[0] for item in PACKAGES]
    if len(set(names)) != len(names):
        fail("PACKAGES 里有重名的包")
    if sorted(LIBRARIES) != sorted(name for name in names if name not in ("pandoc", "pandoc-data")):
        fail("LIBRARIES 和 PACKAGES 里的库包对不上")
    for name in names:
        if name not in SOURCE_PACKAGES or name not in LICENSE_SUMMARY:
            fail(f"{name} 缺对应源码 / 许可的说明（SOURCE_PACKAGES / LICENSE_SUMMARY）")
    specs = []
    for name, version, arch, file, size, digest, sha1 in PACKAGES:
        if not file.startswith("pool/main/"):
            fail(f"{name} 的归档路径不对（不在主池 pool/main/ 下）：{file}")
        if name == "pandoc":
            pick = [
                {"exact": "usr/bin/pandoc", "dest": "bin/pandoc", "mode": 0o755},
                {"exact": "usr/share/doc/pandoc/copyright", "dest": "LICENSES/pandoc_copyright", "mode": 0o644},
            ]
        elif name == "pandoc-data":
            # 整棵数据目录按包内路径落盘；docx/word/styles.xml 不取——附件里是补了 w:eastAsia 的那一份。
            pick = [
                {"subtree": DATA_PREFIX, "exclude": [DOCX_STYLES[len(DATA_PREFIX) + 1:]]},
                {"exact": "usr/share/doc/pandoc-data/copyright", "dest": "LICENSES/pandoc-data_copyright", "mode": 0o644},
            ]
        else:
            real, soname = LIBRARIES[name]
            pick = [
                {"exact": real, "dest": "lib/" + soname, "mode": 0o755},
                {"exact": "usr/share/doc/%s/copyright" % name, "dest": "LICENSES/%s_copyright" % name, "mode": 0o644},
            ]
        specs.append({
            "name": name, "version": version, "arch": arch, "file": file, "bytes": size,
            "sha256": digest, "sha1": sha1, "urls": package_urls(file, sha1), "pick": pick,
        })
    return specs


def verify_data(deb):
    """pandoc-data 的数据目录：必须有的文件都在、全是普通文件（没有软链 / 可执行位 / 空文件）；附件要顶替和新增的两个位置对得上。
    返回数据目录里的全部文件路径。"""
    root_entry = deb.entries.get(DATA_PREFIX)
    if root_entry is not None and root_entry["kind"] != "d":
        fail(f"{DATA_PREFIX} 在包里不是目录（{root_entry['kind']}）")
    files = {path: entry for path, entry in deb.entries.items() if inside(DATA_PREFIX, path) and path != DATA_PREFIX}
    prefix = DATA_PREFIX + "/"
    for path in sorted(files):
        entry = files[path]
        if not path.startswith(prefix):
            fail(f"{path} 和数据目录 {DATA_PREFIX} 同名，不是它下面的文件")
        if entry["kind"] == "d":
            continue
        if entry["kind"] != "f":
            fail(f"{path} 在数据目录里但不是普通文件（{entry['kind']}）——解包器不落它，数据目录就缺东西")
        if entry["mode"] & 0o111:
            fail(f"{path} 在包里带可执行位（数据文件不应当有）")
        if entry["size"] == 0:
            fail(f"{path} 在包里是空文件")
    missing = [name for name in REQUIRED_DATA_FILES if DATA_PREFIX + "/" + name not in files]
    if missing:
        fail(f"pandoc-data 的数据目录里缺必须有的文件：{missing}")
    regular = [path for path in sorted(files) if files[path]["kind"] == "f"]
    for folder, expected in (("docx", REFERENCE_DOCX), ("odt", REFERENCE_ODT), ("pptx", REFERENCE_PPTX)):
        prefix = DATA_PREFIX + "/" + folder + "/"
        actual = sorted(path[len(prefix):] for path in regular if path.startswith(prefix))
        if actual != sorted(expected):
            extra = sorted(set(actual) - set(expected))
            absent = sorted(set(expected) - set(actual))
            fail(f"pandoc-data 的 {folder}/ 和 pandoc {PANDOC_VERSION} 组装默认 reference 文档要读的清单对不上："
                 f"多出 {extra}、缺少 {absent}")
    if ZCODE_LATEX in deb.entries:
        fail(f"包里已经有 {ZCODE_LATEX}（上游加了同名模板？附件会和它撞名）")
    pin("dataFiles", len(regular) - 1)  # 减去被附件顶替的 styles.xml
    return regular


# ── 对应源码闭包：解析官方 .buildinfo + 钉死的来源清单 + 二进制内 GHC 单元 ID + ELF NEEDED 闭包，做真实机器核对 ────────────────
# 口径说明（只写事实，不作法律结论）：
#   · pandoc 可执行文件是 Haskell 静态链接的单体 ELF（213,067,440 字节），只给 pandoc / haskell-pandoc 两个源码包远不完整；
#   · .buildinfo 来自 Debian buildd 对 pandoc 3.1.11.1+ds-2 arm64 的官方构建日志（URL 见清单 provenance.buildinfoUrl）；
#     它的 Checksums-Sha256 里 pandoc_3.1.11.1+ds-2_arm64.deb 的 sha256 / 字节必须等于本生成器 PACKAGES 钉的值，证明构建记录就是这颗二进制；
#   · libghc-*-dev 闭包取 .buildinfo 的 Installed-Build-Depends（精确到构建时安装的版本，含 +bN binNMU），经 Debian Packages 的 Source:
#     字段映射到 Debian 源码包；类型别名/纯函数包不一定在二进制里留下 <unit>:TyCon 字符串，所以全部 171 个 libghc-*-dev 源码都收进清单，
#     并在每个源码条目里单独标出「直接观测到单元 ID 的 103 个」和「来自 .buildinfo 构建依赖闭包、未单独观测到单元 ID 的」；
#   · GHC 编译器与启动自带库（base / ghc-prim / integer-gmp / bytestring / containers 等，由 ghc 包的 Provides 提供）对应 ghc 源码包；
#   · 运行时动态 C 库按 ELF DT_NEEDED 闭包映射：5 个随附 lib/*.so 对应各自 deb 的源码包，libc/libm/ld 对应 glibc 源码包（glibc241 的 libc 和加载器
#     另有本仓库 tools/fetch-glibc-sets.py 打的补丁），libz 对应 zlib 源码包；任何一个 NEEDED 映射不到就报错，不允许「差不多就行」。
EXPECTED_HASKELL_LIBGH_COUNT = 171
EXPECTED_SOURCE_PACKAGE_COUNT = 181
EXPECTED_BINARY_UNIT_IDS = 103
SOURCE_ROLES = frozenset({
    "haskell-static-build-dep", "ghc-compiler-and-boot-libs", "shipped-deb-source", "glibc241-runtime-c-source",
})
SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
SHA1_HEX = re.compile(r"^[0-9a-f]{40}$")
IBD_ITEM_RE = re.compile(r"^([a-z0-9][a-z0-9+.-]*)\s+\(\s*=\s*([^\s()]+)\s*\)$")


def strip_cleartext_pgp(text, label):
    """处理 Debian .dsc 常见的 RFC 4880 clearsign 外壳（-----BEGIN PGP SIGNED MESSAGE----- / Hash: … / 空行 / 正文 / -----BEGIN PGP SIGNATURE-----），
    去掉外壳并按规则还原以 '- ' 开头的转义行；不带 BEGIN SIGNED 的只去掉末尾签名块。返回纯正文文本。"""
    text = text.replace("\r\n", "\n")
    if text.startswith("-----BEGIN PGP SIGNED MESSAGE-----\n"):
        lines = text.split("\n")
        header_end = None
        for i in range(1, len(lines)):
            if lines[i] == "":
                header_end = i
                break
            if not lines[i].startswith("Hash:"):
                fail(f"{label} 的 PGP clearsign 头里有非 Hash 行：{lines[i][:60]!r}")
        if header_end is None:
            fail(f"{label} 的 PGP clearsign 头没有空行结束")
        body = []
        found_sig = False
        for line in lines[header_end + 1:]:
            if line.startswith("-----BEGIN PGP SIGNATURE-----"):
                found_sig = True
                break
            if line.startswith("- "):
                line = line[2:]
            body.append(line)
        if not found_sig:
            fail(f"{label} 的 PGP clearsign 缺 -----BEGIN PGP SIGNATURE----- 尾")
        return "\n".join(body).rstrip("\n") + "\n"
    if "-----BEGIN PGP SIGNATURE-----" in text:
        return text.split("-----BEGIN PGP SIGNATURE-----", 1)[0].rstrip("\n") + "\n"
    return text


def parse_deb822_fields(text, label):
    """解析单个 Debian control 段落（.buildinfo / 去 clearsign 外壳后的 .dsc 正文）为 {字段名: [首行值, 续行值…]}。
    遇到重复字段、字段间空行、无法识别格式的行时抛 Failure（严格失败关闭，不悄悄漏行）。"""
    text = strip_cleartext_pgp(text, label)
    fields = {}
    current = None
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            if current is not None and text.rstrip("\n").splitlines() and lineno <= len(text.rstrip("\n").splitlines()):
                fail(f"{label} 第 {lineno} 行出现意外空行（单段落里不该有空行）")
            continue
        if line.startswith(" "):
            if current is None:
                fail(f"{label} 第 {lineno} 行续行没有所属字段")
            fields[current].append(line[1:])
            continue
        if ":" not in line or not re.match(r"^[A-Za-z][A-Za-z0-9-]*:", line):
            fail(f"{label} 第 {lineno} 行不是合法的 Debian control 字段：{line[:80]!r}")
        key, value = line.split(":", 1)
        if key in fields:
            fail(f"{label} 字段 {key} 重复出现")
        fields[key] = [value.lstrip(" ")]
        current = key
    return fields


def parse_checksums_lines(lines, label):
    """把 Checksums-Sha256 字段的行解析成 {文件名: (sha256, bytes)}。"""
    result = {}
    # 续行已拆成行列表；按 token 每 3 个（sha256、字节数、文件名）一组严格消费，不留下任何无法解释的字符。
    tokens = " ".join(line.strip() for line in lines).split()
    if len(tokens) % 3 != 0 or not tokens:
        fail(f"{label} 的 Checksums-Sha256 token 数不是 3 的倍数：{tokens[:6]}")
    for index in range(0, len(tokens), 3):
        digest, size_text, name = tokens[index:index + 3]
        if not SHA256_HEX.match(digest) or not size_text.isdigit() or name in result:
            fail(f"{label} 的 Checksums-Sha256 项不合法或重名：{tokens[index:index + 3]}")
        result[name] = (digest, int(size_text))
    return result


def parse_exact_deps(lines, label):
    """解析 Build-Depends 风格的精确 ( = 版本 ) 列表，返回 [(名字, 版本)]。要求每一项都带精确 (= 版本) 且无残留文本。"""
    text = " ".join(line.strip() for line in lines).strip()
    if text.endswith(","):
        text = text[:-1].rstrip()
    items = [item.strip() for item in text.split(",")] if text else []
    if not items:
        fail(f"{label} 依赖列表为空")
    result = []
    seen = set()
    for item in items:
        match = IBD_ITEM_RE.match(item)
        if not match:
            fail(f"{label} 里有非精确版本或无法解析的依赖项：{item!r}")
        name, version = match.group(1), match.group(2)
        if name in seen:
            fail(f"{label} 里包名重复：{name}")
        seen.add(name)
        result.append((name, version))
    return result


def buildinfo_text_from_buildd(raw):
    """从 buildd.debian.org 的 HTML 日志（或纯文本日志）里抽出 pandoc 的 .buildinfo 段落原文（LF 行尾、末尾换行）。"""
    decoded = raw.decode("utf-8", errors="strict")
    text = html.unescape(decoded).replace("\r\n", "\n")
    marker = f"Format: 1.0\nSource: pandoc\nBinary: pandoc\nArchitecture: arm64\nVersion: {PANDOC_DEBIAN_VERSION}\n"
    start = text.find(marker)
    if start < 0:
        fail("buildd 日志里找不到 pandoc 3.1.11.1+ds-2 arm64 的 .buildinfo 段落")
    lines = []
    for line in text[start:].split("\n"):
        if line == "" or line.startswith("-----") or line.startswith("+---") or line.startswith("</") or line.startswith("&lt;"):
            break
        lines.append(line)
    stanza = "\n".join(lines).rstrip() + "\n"
    if sha256(stanza.encode("utf-8")) != BUILDINFO_SHA256:
        fail(f"从 buildd 日志抽出的 .buildinfo sha256 是 {sha256(stanza.encode('utf-8'))}，钉住的是 {BUILDINFO_SHA256}")
    return stanza


def load_source_manifest(root):
    path = root / MANIFEST_JSON_REL
    if not path.is_file() or path.is_symlink():
        fail(f"{MANIFEST_JSON_REL} 不在或是软链（对应源码清单应随仓库提供）")
    data = path.read_bytes()
    if sha256(data) != SOURCE_MANIFEST_SHA256:
        fail(f"{MANIFEST_JSON_REL} 的 sha256 是 {sha256(data)}，钉住的是 {SOURCE_MANIFEST_SHA256}（改了清单必须重新核对并同步钉值）")
    try:
        manifest = json.loads(data.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as error:
        fail(f"{MANIFEST_JSON_REL} 不是合法 UTF-8 JSON：{error}")
    if manifest.get("format") != 1:
        fail(f"{MANIFEST_JSON_REL} format 不是 1")
    prov = manifest.get("provenance") or {}
    if prov.get("buildinfoSha256") != BUILDINFO_SHA256:
        fail(f"{MANIFEST_JSON_REL} provenance.buildinfoSha256 与生成器钉值不一致")
    lib_deps = manifest.get("libghcBuildDeps") or {}
    if len(lib_deps) != EXPECTED_HASKELL_LIBGH_COUNT:
        fail(f"清单里 libghcBuildDeps 是 {len(lib_deps)} 个，钉住的是 {EXPECTED_HASKELL_LIBGH_COUNT} 个")
    sources = manifest.get("sources") or []
    if len(sources) != EXPECTED_SOURCE_PACKAGE_COUNT:
        fail(f"清单里 sources 是 {len(sources)} 个，钉住的是 {EXPECTED_SOURCE_PACKAGE_COUNT} 个")
    seen_sources = set()
    seen_bins = set()
    for entry in sources:
        sname, sver = entry.get("source"), entry.get("version")
        key = (sname, sver)
        if key in seen_sources:
            fail(f"对应源码清单里 (source, version) 重复：{key}")
        seen_sources.add(key)
        pool_dir = entry.get("poolDir") or ""
        if not is_clean_relative(pool_dir) or not pool_dir.startswith("pool/main/"):
            fail(f"{key} 的 poolDir 不合法：{pool_dir!r}")
        roles = set(entry.get("roles") or ())
        if not roles or not roles <= SOURCE_ROLES:
            fail(f"{key} 的 roles 不合法：{entry.get('roles')!r}")
        for bp in entry.get("binaryPackages") or []:
            bname = bp.get("name")
            if bname in seen_bins:
                fail(f"二进制包 {bname} 在对应源码清单里出现了两次（映射到不同源码？）")
            seen_bins.add(bname)
            if not bp.get("version") or not SHA256_HEX.match(bp.get("sha256", "")) or not str(bp.get("file", "")).startswith("pool/main/"):
                fail(f"{key} 的 binaryPackages 项字段不合法：{bp!r}")
        files = entry.get("files") or []
        if sum(1 for f in files if f.get("kind") == "dsc") != 1:
            fail(f"{key} 应当恰好有一个 .dsc 文件条目")
        for f in files:
            if not is_clean_relative(f.get("name", "")) or "/" in f["name"] or not isinstance(f.get("bytes"), int) or f["bytes"] <= 0:
                fail(f"{key} 的文件条目名字/字节不合法：{f!r}")
            if not SHA256_HEX.match(f.get("sha256", "")) or not SHA1_HEX.match(f.get("sha1", "")):
                fail(f"{key} 的文件 {f['name']} 缺合法 sha256 / sha1")
            if f.get("kind") not in ("dsc", "orig", "debian", "signature"):
                fail(f"{key} 的文件 {f['name']} kind 不合法：{f.get('kind')}")
            urls = f.get("urls") or []
            if len(urls) < 2 or len(set(urls)) != len(urls):
                fail(f"{key} 的文件 {f['name']} 至少要有 2 个不重复来源 URL")
            for url in urls:
                check_url(url)
        for url_key in ("browseUrl", "copyrightUrl"):
            url = entry.get(url_key, "")
            if not url.startswith(f"https://sources.debian.org/src/{sname}/"):
                fail(f"{key} 的 {url_key} 不合法：{url!r}")
    return manifest


def load_buildinfo(sources_dir, network):
    """读取 sources/buildinfo/ 下的官方 .buildinfo（sha256 钉死）。network=True 且本地缺失时才从 buildd 拉取并写入 sources/buildinfo/。"""
    relative = BUILDINFO_REL[len(SOURCES_REL) + 1:]
    path = sources_dir.joinpath(*relative.split("/"))
    if path.is_file() and not path.is_symlink():
        data = path.read_bytes()
        if len(data) != BUILDINFO_BYTE_COUNT or sha256(data) != BUILDINFO_SHA256:
            fail(f"{BUILDINFO_REL} 的字节 / sha256 与钉值不符（{len(data)} 字节，sha256 {sha256(data)}；.buildinfo 原文被改过？）")
        return data.decode("utf-8"), False
    if not network:
        fail(f"{BUILDINFO_REL} 不在（--check 不联网、不写文件；请确认 sources/buildinfo/ 已随仓库齐全）")
    url = "https://buildd.debian.org/status/fetch.php?pkg=pandoc&arch=arm64&ver=3.1.11.1%2Bds-2&stamp=1728996581&raw=0"
    data, status, _headers = http_request(url, 16 * 1024 * 1024)
    if status != 200:
        fail(f"拉取 buildd 构建日志返回 {status}")
    stanza = buildinfo_text_from_buildd(data)
    write_atomic(path, stanza.encode("utf-8"))
    return stanza, True


def _split_haskell_unit_id(unit_id):
    """GHC 单元 ID '<包名>-<上游版本>[-<22位哈希>]' -> (包名, 上游版本)。包名段不以数字开头，版本段以数字开头。"""
    parts = unit_id.split("-")
    index = next((i for i, part in enumerate(parts) if part and part[0].isdigit()), None)
    if index is None or index == 0 or len(parts) - index > 2:
        fail(f"GHC 单元 ID 形状不合法：{unit_id!r}")
    return "-".join(parts[:index]), parts[index]


def verify_corresponding_sources(root, sources_dir, specs, debs, taken, elf, glibc, glibc_dir, network):
    """在每次生成 / --check 时实跑：把 .buildinfo、来源清单、二进制里的 GHC 单元 ID、ELF DT_NEEDED 闭包、
    SOURCE_PACKAGES 摘要、glibc241/SOURCES.txt 串成一条互相咬合的校验链。返回渲染 SOURCES.txt 用的闭包统计。"""
    manifest = load_source_manifest(root)
    binfo_text, fetched = load_buildinfo(sources_dir, network)
    if fetched:
        log("已从 buildd 拉取缺失的 .buildinfo 并写入 sources/buildinfo/")
    fields = parse_deb822_fields(binfo_text, ".buildinfo")
    if fields.get("Source") != ["pandoc"] or fields.get("Version") != [PANDOC_DEBIAN_VERSION] \
            or fields.get("Architecture") != ["arm64"] or fields.get("Binary") != ["pandoc"]:
        fail(".buildinfo 的 Source / Version / Architecture / Binary 与 pandoc 包不一致")
    checksums = parse_checksums_lines(fields.get("Checksums-Sha256", []), ".buildinfo")
    pandoc_spec = next(spec for spec in specs if spec["name"] == "pandoc")
    deb_name = pandoc_spec["file"].rsplit("/", 1)[-1]
    if checksums.get(deb_name) != (pandoc_spec["sha256"], pandoc_spec["bytes"]):
        fail(f".buildinfo 里 {deb_name} 的 sha256/bytes 是 {checksums.get(deb_name)}，和钉死的 {pandoc_spec['sha256']}/{pandoc_spec['bytes']} 不一致")
    if "Checksums-Sha1" in fields:
        sha1_tokens = " ".join(line.strip() for line in fields["Checksums-Sha1"]).split()
        sha1_map = {sha1_tokens[i + 2]: sha1_tokens[i] for i in range(0, len(sha1_tokens), 3)}
        if sha1_map.get(deb_name) != pandoc_spec["sha1"]:
            fail(f".buildinfo 里 {deb_name} 的 sha1 和清单钉值不一致")

    ibd_pairs = parse_exact_deps(fields.get("Installed-Build-Depends", []), ".buildinfo Installed-Build-Depends")
    ibd_map = dict(ibd_pairs)
    ibd_libghc = {name: ver for name, ver in ibd_pairs if name.startswith("libghc-") and name.endswith("-dev")}
    if ibd_libghc != manifest["libghcBuildDeps"]:
        fail(".buildinfo Installed-Build-Depends 里的 libghc-*-dev 集合/版本与清单 libghcBuildDeps 不一致")
    if "ghc" not in ibd_map:
        fail(".buildinfo Installed-Build-Depends 里没有 ghc 编译器版本")

    sources = manifest["sources"]
    by_source_key = {(s["source"], s["version"]): s for s in sources}
    by_binary_name = {}
    libghc_in_sources = {}
    shipped_by_deb = {}
    for s in sources:
        for bp in s["binaryPackages"]:
            by_binary_name[bp["name"]] = (s, bp)
            if bp["name"].startswith("libghc-") and bp["name"].endswith("-dev"):
                if "haskell-static-build-dep" not in s["roles"]:
                    fail(f"{bp['name']} 所在的 {s['source']} 缺 haskell-static-build-dep 角色")
                libghc_in_sources[bp["name"]] = bp["version"]
        if "shipped-deb-source" in s["roles"]:
            for bp in s["binaryPackages"]:
                shipped_by_deb[bp["name"]] = (s, bp)

    if libghc_in_sources != ibd_libghc:
        fail("sources[].binaryPackages 里的 libghc-*-dev 与 .buildinfo 的 libghc-*-dev 不完全相等")

    # ghc 源码包版本与 .buildinfo 里的 ghc 二进制包版本核对（ghc 的 Source 就是它自己）
    ghc_entries = [s for s in sources if "ghc-compiler-and-boot-libs" in s["roles"]]
    if len(ghc_entries) != 1 or ghc_entries[0]["source"] != "ghc" or ghc_entries[0]["version"] != ibd_map["ghc"]:
        fail("ghc 源码条目与 .buildinfo 的 ghc 版本对不上")
    ghc_entry = ghc_entries[0]

    # 二进制内单元 ID 与标记实证：usr/bin/pandoc 字节里真的找得到这些字符串才认。
    pandoc_binary = debs["pandoc"].read("usr/bin/pandoc")
    total_unit_ids = 0
    seen_unit_ids = set()
    for s in sources:
        unit_ids = s.get("unitIds") or []
        lib_bins = [bp for bp in s["binaryPackages"] if bp["name"].startswith("libghc-") and bp["name"].endswith("-dev")]
        for u in unit_ids:
            if u in seen_unit_ids:
                fail(f"单元 ID 在清单里重复出现：{u}")
            seen_unit_ids.add(u)
            if (u + ":").encode("utf-8") not in pandoc_binary:
                fail(f"声称静态链入的单元 ID 在 usr/bin/pandoc 里找不到：{u}")
            uname, uver = _split_haskell_unit_id(u)
            matched_bin = False
            for bp in lib_bins:
                short = bp["name"][len("libghc-"):-len("-dev")]
                up_ver = bp["version"].split("-", 1)[0].split(":", 1)[-1].split("+", 1)[0]
                name_ok = uname.lower() == short.lower() or (short == "quickcheck2" and uname == "QuickCheck")
                if name_ok and uver == up_ver:
                    matched_bin = True
                    break
            if not matched_bin:
                fail(f"单元 ID {u} 的名称/上游版本和所在源码条目的 libghc 包版本对不上")
        total_unit_ids += len(unit_ids)
    if total_unit_ids != EXPECTED_BINARY_UNIT_IDS:
        fail(f"二进制实证单元 ID 共 {total_unit_ids} 个，钉住的是 {EXPECTED_BINARY_UNIT_IDS} 个")

    for marker in ghc_entry.get("binaryMarkers") or []:
        needle = marker.encode("latin-1")
        if marker not in ("base:", "ghc-prim:") and not marker.endswith("\x00"):
            needle += b":"
        if needle not in pandoc_binary:
            fail(f"ghc 启动库标记在 usr/bin/pandoc 里找不到：{marker!r}")
    boot_provides = set(ghc_entry.get("bootProvides") or [])
    # 抽查启动库版本在 ghc 的 Packages Provides 里一一对应（version 与二进制单元 ID / 标记一致）
    expected_boot_provides = [
        "libghc-base-dev (= 4.18.2.1)", "libghc-ghc-prim-dev (= 0.10.0)", "libghc-integer-gmp-dev (= 1.1)",
        "libghc-array-dev (= 0.5.6.0)", "libghc-binary-dev (= 0.8.9.1)", "libghc-bytestring-dev (= 0.11.5.3)",
        "libghc-containers-dev (= 0.6.7)", "libghc-text-dev (= 2.0.2)", "libghc-parsec3-dev (= 3.1.16.1)",
    ]
    for item in expected_boot_provides:
        if item not in boot_provides:
            fail(f"ghc 条目的 bootProvides 里缺 {item}（版本与二进制标记对不上）")

    # 7 个交付 deb 自身的对应源码 + 与旧 SOURCE_PACKAGES 摘要互查
    if set(shipped_by_deb.keys()) != {spec["name"] for spec in specs}:
        fail("shipped-deb-source 覆盖的二进制包不是正好那 7 个")
    for spec in specs:
        s, bp = shipped_by_deb[spec["name"]]
        if bp["version"] != spec["version"] or bp["sha256"] != spec["sha256"] or bp["file"] != spec["file"]:
            fail(f"{spec['name']} 在对应源码清单里的二进制包版本/sha256/路径与安装清单不一致")
        legacy = SOURCE_PACKAGES[spec["name"]]
        files_by_name = {f["name"] for f in s["files"]}
        if (s["source"], s["version"], s["poolDir"]) != (legacy[0], legacy[1], legacy[2]) \
                or not {legacy[3], legacy[4], legacy[5]} <= files_by_name:
            fail(f"{spec['name']} 的 SOURCE_PACKAGES 摘要与对应源码清单不一致（{s['source']} {s['version']}）")

    # C 动态库 DT_NEEDED 闭包 -> C 源码包：每个 NEEDED 必须找到明确提供方源码条目，找不到就失败。
    c_sources = {}
    for s in sources:
        for bp in s["binaryPackages"]:
            if bp["name"] in ("libc6", "zlib1g") and "glibc241-runtime-c-source" in s["roles"]:
                c_sources[bp["name"]] = s
    for spec in specs:
        if spec["name"] not in c_sources and spec["name"] in LIBRARIES:
            c_sources[spec["name"]] = shipped_by_deb[spec["name"]][0]
    if set(c_sources.keys()) != {"libc6", "zlib1g", *LIBRARIES.keys()}:
        fail(f"C 源码包映射缺项：{sorted(c_sources.keys())}")

    taken_by_dest = {item["dest"]: item for item in taken}
    soname_source = {}
    for dest in sorted(elf["elves"]):
        info = elf["elves"][dest]
        for soname in info["needed"]:
            if "lib/" + soname in taken_by_dest:
                provider_pkg = taken_by_dest["lib/" + soname]["package"]
            elif soname in GLIBC241_PROVIDES:
                provider_pkg = "zlib1g" if soname == "libz.so.1" else "libc6"
            else:
                fail(f"{dest} 的 DT_NEEDED 库 {soname} 映射不到任何源码包（不在随附 lib/ 也不在 glibc241 提供名单里）")
            source_entry = c_sources[provider_pkg]
            key = f"{source_entry['source']} {source_entry['version']}"
            soname_source.setdefault(soname, set()).add(f"{key}（由 {provider_pkg} 提供）")
    unmapped_glibc = [name for name in elf["glibc_used"] if name not in soname_source]
    if unmapped_glibc:
        fail(f"glibc_used 里的库没有进入源码闭包核对：{unmapped_glibc}")

    # engine/glibc241/SOURCES.txt 在时与清单里 libc6 / zlib1g 的原始 .deb 版本、sha256、归档路径逐个核对。
    glibc_sources_file = Path(glibc_dir) / "SOURCES.txt" if glibc_dir is not None else None
    glibc_checked = False
    if glibc_sources_file is not None and glibc_sources_file.is_file():
        glibc_checked = True
        text = glibc_sources_file.read_text(encoding="utf-8")
        for bname in ("libc6", "zlib1g"):
            match = re.search(rf"^{re.escape(bname)}\s+(\S+)\s+sha256\s+([0-9a-f]{{64}})\s+(\S+)", text, re.M)
            if not match:
                fail(f"{glibc_sources_file} 里没有 {bname} 的 sha256 行")
            _s, bp = next(v for k, v in by_binary_name.items() if k == bname)
            if (match.group(1), match.group(2), match.group(3)) != (bp["version"], bp["sha256"], bp["file"]):
                fail(f"{bname} 在 glibc241/SOURCES.txt 与对应源码清单里的版本 / sha256 / 路径不一致")

    # 汇总渲染用的 soname -> 源码说明（每个 soname 取唯一来源；若多个来源列出合并串）
    soname_summary = {soname: "、".join(sorted(labels)) for soname, labels in sorted(soname_source.items())}
    return {
        "manifest": manifest,
        "libghcCount": len(ibd_libghc),
        "unitIdTotal": total_unit_ids,
        "sourceCount": len(sources),
        "fileCount": sum(len(s["files"]) for s in sources),
        "urlCount": sum(len(f["urls"]) for s in sources for f in s["files"]),
        "sonameSummary": soname_summary,
        "glibcSourcesChecked": bool(glibc_checked),
        "buildinfoPath": BUILDINFO_REL,
    }


def build_plan(root, cache, sources_dir, glibc_dir, glibc_explicit, network, readelf):
    """从头算一遍全部产物（不写任何文件）。--check 和生成走的都是这一条路，区别只在最后写不写。"""
    specs = package_specs()
    pin("packages", len(specs))
    inspector = ElfInspector(readelf)
    try:
        debs = {}
        for spec in specs:
            data, _path = load_asset(spec["file"].rsplit("/", 1)[-1], spec["urls"], spec["bytes"], spec["sha256"], cache, network)
            deb = Deb(spec["name"], data)
            if deb.sha256 != spec["sha256"] or deb.sha1 != spec["sha1"]:
                fail(f"{spec['name']}：包文件的 sha256 / sha1 和清单对不上")
            kinds = "、".join(f"{kind} {count}" for kind, count in sorted(deb.kinds.items()))
            log(f"{spec['name']} {spec['version']}：{deb.archive} 解开 {deb.tar_bytes} 字节；条目 {kinds}")
            debs[spec["name"]] = deb
        glibc = load_glibc(glibc_dir, glibc_explicit, inspector)
        data_files = verify_data(debs["pandoc-data"])
        styles_source = debs["pandoc-data"].read(DOCX_STYLES)
        template_source = debs["pandoc-data"].read(DEFAULT_LATEX)
        # 附件要落的数据文件先占位：模拟 pick 时得知道哪些路径不能从包里取（copySupport 遇到同名会报错）。
        taken, per_package = simulate_picks(specs, debs, {DOCX_STYLES, ZCODE_LATEX})
        for item in taken:
            item["sha256"] = debs[item["package"]].digest(item["path"])
        elf_stats = verify_elves(taken, debs, inspector, glibc)
        program = next((item for item in taken if item["dest"] == "bin/pandoc"), None)
        if program is None:
            fail("取件里没有 bin/pandoc")
        if PANDOC_UNIT_ID not in debs["pandoc"].read(program["path"]):
            fail(f"usr/bin/pandoc 里找不到单元标识 {PANDOC_UNIT_ID.decode()}（不是 pandoc {PANDOC_VERSION} 的二进制？）")
        styles, east_asia = patch_docx_styles(styles_source)
        template = derive_zcode_template(template_source)
        support, license_info = build_licenses(debs, specs, sources_dir, network)
        support[DOCX_STYLES] = styles
        support[ZCODE_LATEX] = template
        taken_bytes = sum(item["bytes"] for item in taken)
        pin("pickFiles", len(taken))
        pin("pickBytes", taken_bytes)
        download_bytes = sum(spec["bytes"] for spec in specs)
        fingerprint = sha256("".join(f"{spec['file']} {spec['sha256']}\n" for spec in specs).encode("utf-8"))
        plan = {
            "specs": specs,
            "debs": debs,
            "taken": taken,
            "per_package": per_package,
            "elf": elf_stats,
            "glibc": glibc,
            "support": support,
            "data_files": data_files,
            "east_asia": east_asia,
            "styles_source_sha256": sha256(styles_source),
            "template_source_sha256": sha256(template_source),
            "licenses": license_info,
            "taken_bytes": taken_bytes,
            "download_bytes": download_bytes,
            "fingerprint": fingerprint,
            "cross_checked": inspector.cross_checked,
            "readelf": readelf,
        }
        # 解包阶段磁盘峰值（不含旧安装目录和 100 MB 余量；这部分在 install.mjs 空间预检里按运行时实际值加）：
        # installOne 解完一个 deb 立即删该 deb（try/finally），所以第 i 步 extractDebPick 执行期间：
        #   未删 .deb 占用 = sum(spec[j].bytes for j >= i)（第 i 个 deb 在解完 finally 前仍在盘上）
        #   staging 已写取件上界 = sum(per_package 取件字节 for j <= i)（copySupport 还没跑，staging 里只有取件）
        #   当前未压缩 data.tar 临时文件 = deb.tar_bytes（extractDebPick 先抽 data.tar 再流式读，期间原文件还在）
        # 下载阶段峰值 = download_bytes（7 个 deb 全在、staging 为空）。三者取最大，既不低估也不重复累加。
        remaining_debs = [sum(s["bytes"] for s in specs[i:]) for i in range(len(specs))]
        cumulative_pick = []
        running_pick = 0
        for s in specs:
            running_pick += per_package[s["name"]][1]
            cumulative_pick.append(running_pick)
        data_tar_sizes = [debs[s["name"]].tar_bytes for s in specs]
        step_peaks = [remaining_debs[i] + cumulative_pick[i] + data_tar_sizes[i] for i in range(len(specs))]
        plan["data_tar_peak_bytes"] = max(data_tar_sizes)
        plan["unpack_peak_bytes"] = max([download_bytes, *step_peaks])

        plan["source_closure"] = verify_corresponding_sources(
            root, sources_dir, specs, debs, taken, elf_stats, glibc, glibc_dir, network)
        plan["support"]["SOURCES.txt"] = sources_text(plan).encode("utf-8")
        support_bytes = sum(len(data) for data in plan["support"].values())
        pin("supportFiles", len(plan["support"]))
        pin("supportBytes", support_bytes)
        plan["support_bytes"] = support_bytes
        plan["installed_bytes"] = taken_bytes + support_bytes
        plan["installed_files"] = len(taken) + len(plan["support"])
        # 附件内容指纹与安装内容指纹（含 SOURCES.txt 等全部附件）：support 变了，content_sha256 必变；
        # registry.sha256 与 CATALOG sha256 用 content_sha256 只用于完整性/来源核对，同 version 不同 support 也保持 already，不触发更新或附件修复。
        plan["support_sha256"] = sha256("".join(f"{rel} {sha256(data)}\n" for rel, data in sorted(plan["support"].items())).encode("utf-8"))
        plan["content_sha256"] = sha256(f"{fingerprint}\n{plan['support_sha256']}\n".encode("utf-8"))
        return plan
    finally:
        inspector.close()


# ── 渲染（pandoc-packages.mjs 和 SOURCES.txt：不写日期、不写本机路径、不写这次核对时顺带知道的事，哪台机器算出来都一样）──────────
def megabytes(size):
    return "%.1f" % (size / 1024 / 1024)


def render_rule(rule):
    if "exact" in rule:
        return "%s <- %s (mode %04o)" % (rule["dest"], rule["exact"], rule["mode"])
    exclude = "、".join(rule.get("exclude", ())) or "（无）"
    return "%s/** <- %s（排除：%s）" % (rule.get("dest", rule["subtree"]), rule["subtree"], exclude)


def render_pick(rule):
    if "exact" in rule:
        return "      { exact: %s, dest: %s, mode: 0o%o }," % (json.dumps(rule["exact"]), json.dumps(rule["dest"]), rule["mode"])
    if rule.get("dest") is not None:
        return "      { subtree: %s, dest: %s, exclude: [%s] }," % (
            json.dumps(rule["subtree"]), json.dumps(rule["dest"]), ", ".join(json.dumps(item) for item in rule.get("exclude", [])))
    if rule.get("exclude"):
        return "      { subtree: %s, exclude: [%s] }," % (
            json.dumps(rule["subtree"]), ", ".join(json.dumps(item) for item in rule["exclude"]))
    return "      { subtree: %s }," % json.dumps(rule["subtree"])


def render_mjs(plan):
    specs = plan["specs"]
    elf = plan["elf"]
    libs = [spec for spec in specs if spec["name"] in LIBRARIES]
    data_files = [item for item in plan["taken"] if item["dest"].startswith(DATA_PREFIX + "/")]
    lines = [
        "// 外置 Pandoc（Debian 13 trixie 官方包，动态 glibc arm64）的包清单：7 个 .deb，装的时候在设备上逐包下载、",
        "// 校验、只取要的文件（和 curl / PHP / ImageMagick / SSH 同一个装法，archive: \"deb-pick\"）。不自己托管，不用任何私有存储。",
        "//",
        f"// 由 {GENERATOR} 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：",
        f"//   python3 -I {GENERATOR}                     生成（缓存里没有的 .deb 从官方源 / 镜像下载）",
        f"//   python3 -I {GENERATOR} --check             只核对、不联网、不写：产物和现在重新算出来的一字不差",
        f"//   python3 -I {GENERATOR} --verify-sources    联网核每个来源（HEAD / 小请求核状态和字节数；加 --verify-sources-download 整个下回来核 sha256）",
        "//",
        f"// 版本钉死：pandoc {PANDOC_DEBIAN_VERSION}（上游 {PANDOC_VERSION}；glibc {MAX_GLIBC_VERSION} 符号上限，实际最高要 {elf['highest'].get('GLIBC')}；",
        "//   引擎的 engine/glibc241 提供 libc / 加载器 / libm / libz，不再取）+ pandoc-data " + PANDOC_DATA_VERSION + "（模板和 reference 文档）",
        "//   + 5 个运行时库包：" + "、".join(f"{spec['name']} {spec['version']}" for spec in libs) + "。",
        "// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。",
        "// 来源顺序：官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot（按文件 SHA1 兜底）。哪个来源下回来的都照样按 bytes / sha256 核对。",
        "// NEEDED 闭包：pandoc 要 " + "、".join(elf["elves"]["bin/pandoc"]["needed"]) + "；其中 libc.so.6、libm.so.6、libz.so.1",
        "//   由 glibc241 提供，其余 5 个从各库包取真文件按 NEEDED 名落到 lib/；5 个库自己的 NEEDED 也都落在这两处。",
        "//",
        "// 装好之后的布局（files/cli/pandoc/）：",
        "//   bin/pandoc                      主程序（usr/bin/pandoc，" + megabytes(elf["elves"]["bin/pandoc"]["bytes"]) + " MB，动态链接，PT_INTERP " + INTERP + "）",
        "//   lib/<NEEDED 名>                 5 个依赖库平铺：" + "、".join(sorted(item for item in elf["elves"] if item.startswith("lib/"))) + "（glibc241 那套已有的不收）",
        f"//   {DATA_PREFIX}/**   模板、reference 文档（docx / pptx / odt）、翻译、default.csl 等 {len(data_files)} 个文件（按包内原路径落盘）",
        "//   LICENSES/<包>_copyright         7 个包的 copyright 原文（从包里取）",
        "//   LICENSES/ 里另有：GPL-2、GPL-3、LGPL-2.1、LGPL-3、MPL-1.1 全文和 pandoc-upstream_COPYRIGHT / _COPYING.md（附件）",
        f"//   {ZCODE_LATEX}  从包里的 default.latex 改的中文模板（附件；去掉 lmodern，XeLaTeX 默认 CJKmainfont=FandolSong-Regular.otf 并配 Fandol 粗斜体）",
        f"//   {DOCX_STYLES}  补了 w:eastAsia=\"{EAST_ASIA_FONT}\" 的 DOCX 样式（附件；包里那一份不取）",
        "//   SOURCES.txt                     附件的来源说明（含完整的静态 Haskell + C 对应源码清单，不止两个顶层源码包）",
        "//   Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data，所以数据按包内原路径落盘，必须靠清单条目的",
        f"//   redirect 把 /usr/share/pandoc 指到 {{tool}}/usr/share/pandoc（PANDOC_REDIRECT，垫片的 ZC_PATH_REDIRECT，和 PHP 的",
        "//   /usr/share/zoneinfo 同一个做法）：真实 DOCX 已证明必须做重定向，单靠 --data-dir 不能替代 redirect。",
        f"//   默认数据目录路径常量 PANDOC_DEFAULT_DATA_DIR（及兼容别名 PANDOC_DATA_DIR）值都是 {{tool}}/{DATA_PREFIX}：",
        "//   它是「默认数据目录的路径模板」，只是 JS 常量字符串，**不是环境变量名、不是环境变量值，也不是 --data-dir 的用户数据目录**！",
        "//   默认数据目录由上面的 redirect 指到工具目录（编译期 /usr/share/pandoc/data 落在这）；--data-dir 改的是用户数据目录（默认在工具家），",
        "//   不能替代 redirect；本清单不声明任何 PANDOC_* 环境变量，也不要往 env / cli_run 里传 PANDOC_DATA_DIR。",
        "//",
        "// 数字怎么来的（生成器从 .deb 里现算，不是估的）：",
        f"//   PANDOC_DOWNLOAD_BYTES = {plan['download_bytes']}    7 个包在归档里的字节数之和（Packages 索引的 Size）。",
        f"//   PANDOC_PICK_BYTES = {plan['taken_bytes']}    从包里取的 {len(plan['taken'])} 个文件（按设备上 extractDebPick 的口径模拟 pick 命中的普通文件）。",
        f"//     = pandoc {plan['per_package']['pandoc'][1]} + pandoc-data {plan['per_package']['pandoc-data'][1]} + 5 个库包 "
        + str(sum(plan['per_package'][spec['name']][1] for spec in libs)) + "。",
        f"//   PANDOC_PICK_FILES = {len(plan['taken'])}    从包里取的 {len(plan['taken'])} 个文件。",
        f"//   附件 {SUPPORT_REL}/：{len(plan['support'])} 个文件（LICENSES 7 个、数据文件 2 个、SOURCES.txt），装的时候也落进工具目录。",
        f"//   PANDOC_INSTALLED_BYTES = {plan['installed_bytes']}    = 取件 {plan['taken_bytes']} + 附件 {plan['support_bytes']}。",
        f"//   PANDOC_INSTALLED_FILES = {plan['installed_files']}    = 取件 {len(plan['taken'])} + 附件 {len(plan['support'])}。",
        f"//   PANDOC_PACKAGES_SHA256 = {plan['fingerprint']}",
        "//     只含 7 个 .deb 的组指纹（file + sha256 拼接的 sha256）：仅作包集合标识，**不再单独用作 CATALOG / registry 的 sha256**。",
        f"//   PANDOC_SUPPORT_SHA256 = {plan['support_sha256']}",
        "//     全部附件（含 SOURCES.txt）逐文件「路径 sha256」的 sha256。",
        f"//   PANDOC_CONTENT_SHA256 = {plan['content_sha256']}",
        "//     安装内容指纹 = sha256(PANDOC_PACKAGES_SHA256 + 换行 + PANDOC_SUPPORT_SHA256 + 换行)。",
        "//     CATALOG.sha256 和注册表 registry.sha256 都用它：support 模板 / 样式 / SOURCES 改了即使 version 没变，内容指纹也变，",
        "//     该指纹只用于完整性/来源核对，不参与更新或附件修复判断；同 version 重复安装保持 already。",
        f"//   空间预检：PANDOC_DATA_TAR_PEAK_BYTES = {plan['data_tar_peak_bytes']}（单包未压缩 data.tar 最大字节）；",
        f"//     PANDOC_UNPACK_PEAK_BYTES = {plan['unpack_peak_bytes']}（解完即删 deb 时 下载完成/解包步骤峰值最大值，不含旧目录与 100 MB 余量）。",
        f"//   6 个 ELF 都核过：AArch64、LOAD 段对齐 ≥ {PAGE_16K:#x}（最小 {elf['min_align']:#x}）、没有 RPATH / RUNPATH、",
        f"//   符号版本不超上限（GLIBC 最高 {elf['highest'].get('GLIBC')}），NEEDED 闭包闭得上（lib/ 里的库 + glibc241）。",
        "//",
        "// 验证状态（详见 SOURCES.txt 第十一节；离线 check 与联网 --verify-sources 分开陈述，不混写）：",
        "//   1. 离线静态核对（--check 每次实跑，不联网、不写文件）：7 包字节与 sha256、ELF NEEDED 闭包 / 16KB 对齐 / 符号版本、pick 模拟、许可与附件重算、",
        "//      官方 .buildinfo 解析（其 .deb sha256 与本清单一致）+ 171 个 libghc-dev 源码闭包 + 二进制单元 ID 实证 + C 源码闭包核对。",
        "//      --check 输出末尾如实打印运行时 glibcSourcesChecked=true/false（表示本次是否真核对了本地 engine/glibc241/SOURCES.txt）。",
        "//   2. 联网 --verify-sources（单独命令，离线 --check 不含这一步，也不把离线通过当成 URL 可达证明）：逐 URL 实测全部清单来源；",
        "//      最近一次在本生成机实测为 1147/1149 个地址通过（181 份 .dsc 内部哈希交叉核对 0 问题），2 个 raw.githubusercontent.com URL 因网络连接重置未过、",
        "//      严格模式退出码 1（未通过）；同文件 api.github.com 官方备用 URL 已通过哈希核对。换网络环境以实际重跑输出为准。",
        "//   3. 前期材料记录的真机验证（非本次重测）与本机未做项见 SOURCES.txt：本机未构建正式 APK、未操作设备；CJKmainfont 默认值改动后的真机 xelatex 编译、",
        "//      设置安装与镜像切换、启停卸载、3 GB 看门狗与并发、超大 / 复杂文档与 pptx 版面均需验收。",
        "",
        f'export const PANDOC_VERSION = "{PANDOC_VERSION}";',
        f'export const PANDOC_DEBIAN_VERSION = "{PANDOC_DEBIAN_VERSION}";',
        f'export const PANDOC_DATA_VERSION = "{PANDOC_DATA_VERSION}";',
        f'export const PANDOC_PACKAGES_SHA256 = "{plan["fingerprint"]}";',
        f'export const PANDOC_SUPPORT_SHA256 = "{plan["support_sha256"]}";',
        f'export const PANDOC_CONTENT_SHA256 = "{plan["content_sha256"]}";',
        f"export const PANDOC_DATA_TAR_PEAK_BYTES = {plan['data_tar_peak_bytes']};",
        f"export const PANDOC_UNPACK_PEAK_BYTES = {plan['unpack_peak_bytes']};",
        f'export const PANDOC_SOURCE_MANIFEST_SHA256 = "{SOURCE_MANIFEST_SHA256}";',
        f"export const PANDOC_DOWNLOAD_BYTES = {plan['download_bytes']};",
        f"export const PANDOC_PICK_BYTES = {plan['taken_bytes']};",
        f"export const PANDOC_PICK_FILES = {len(plan['taken'])};",
        f"export const PANDOC_SUPPORT_BYTES = {plan['support_bytes']};",
        f"export const PANDOC_SUPPORT_FILES = {len(plan['support'])};",
        f"export const PANDOC_INSTALLED_BYTES = {plan['installed_bytes']};",
        f"export const PANDOC_INSTALLED_FILES = {plan['installed_files']};",
        "// 主线清单条目直接用：Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data，必须靠 redirect 指到工具目录里（垫片的 ZC_PATH_REDIRECT）。",
        'export const PANDOC_REDIRECT = Object.freeze({ "/usr/share/pandoc": "{tool}/usr/share/pandoc" });',
        "// 默认数据目录路径模板（非环境变量、非 --data-dir 值）：与 PANDOC_REDIRECT 配套；不能单独替代 redirect，也不作为环境变量传给工具。",
        'export const PANDOC_DEFAULT_DATA_DIR = "{tool}/' + DATA_PREFIX + '";',
        "// 兼容旧名别名：值与 PANDOC_DEFAULT_DATA_DIR 完全相同（默认数据目录路径常量，不是环境变量名）。",
        'export const PANDOC_DATA_DIR = PANDOC_DEFAULT_DATA_DIR;',
        "",
        "export const PANDOC_PACKAGES = [",
    ]
    for spec in specs:
        lines.append("  {")
        lines.append(f"    file: {json.dumps(spec['file'])},")
        lines.append("    urls: [")
        for url in spec["urls"]:
            lines.append(f"      {json.dumps(url)},")
        lines.append("    ],")
        lines.append(f"    bytes: {spec['bytes']},")
        lines.append(f"    sha256: {json.dumps(spec['sha256'])},")
        lines.append("    pick: [")
        for rule in spec["pick"]:
            lines.append(render_pick(rule))
        lines.append("    ],")
        lines.append("  },")
    lines += ["];", ""]
    return "\n".join(lines)


def sources_text(plan):
    specs = plan["specs"]
    elf = plan["elf"]
    licenses = plan["licenses"]
    taken = plan["taken"]
    data_files = [item for item in taken if item["dest"].startswith(DATA_PREFIX + "/")]
    lines = []
    add = lines.append
    add(f"外置 Pandoc 的来源说明（{SUPPORT_REL}/SOURCES.txt）——由 {GENERATOR} 生成，不要手改。")
    add("")
    add("一、这是什么")
    add(f"  Pandoc {PANDOC_VERSION}：Debian 13（trixie）官方包 pandoc {PANDOC_DEBIAN_VERSION}（linux/arm64，动态链接 glibc）")
    add(f"  + pandoc-data {PANDOC_DATA_VERSION}（arch all，模板和 reference 文档）+ 5 个运行时库包。安装时在设备上从 Debian 官方源和")
    add("  公开镜像下载，逐包核对字节数和 sha256，只取第四节写的文件；不自己托管，不用任何私有存储。")
    add(f"  pandoc 二进制最高要 {elf['highest'].get('GLIBC')}，由引擎的 engine/glibc241（glibc {MAX_GLIBC_VERSION}）提供 libc / 加载器 / libm / libz，")
    add("  这些库不在本清单里。本工具没有改动任何二进制；改动的只有两个数据文件（第八节），规则都在生成器里。")
    add("")
    add("二、包（顺序和 pandoc-packages.mjs 的 PANDOC_PACKAGES 一致；字节和 sha256 是 Packages 索引里的值）")
    add("  包名 | 版本 | 架构 | 归档路径 | 字节 | sha256 | 取的件数 / 字节")
    for spec in specs:
        count, size = plan["per_package"][spec["name"]]
        add(f"  {spec['name']} | {spec['version']} | {spec['arch']} | {spec['file']} | {spec['bytes']} | {spec['sha256']} | {count} / {size}")
    add(f"  下载合计 {plan['download_bytes']} 字节（{megabytes(plan['download_bytes'])} MB）。")
    add("")
    add("三、每个包的下载地址（官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot；哪个来源下回来的字节都按第二节核）")
    for spec in specs:
        add(f"  {spec['name']}:")
        for url in spec["urls"]:
            add(f"    {url}")
    add("")
    add("四、取哪些文件（pick；和 engine/cli/tar.mjs 的 extractDebPick 同口径：exact 是包里的真文件，subtree 取整棵子树里的普通文件，")
    add("    软链 / 硬链不落盘；每个包的单文件不过 256 MiB、合计不过 1 GiB）")
    for spec in specs:
        add(f"  {spec['name']}:")
        for rule in spec["pick"]:
            add(f"    {render_rule(rule)}")
        skipped = sorted(
            path for path, entry in plan_entries(plan, spec["name"]).items()
            if entry["kind"] != "d" and not any(item["package"] == spec["name"] and item["path"] == path for item in taken)
        )
        if skipped:
            add("    不取：" + "、".join(skipped))
    add("")
    add("  落盘文件清单（从包里取的全部文件；装好之后可以按 sha256 核）：")
    add("    落盘路径 | 字节 | sha256 | 来自")
    for item in taken:
        add(f"    {item['dest']} | {item['bytes']} | {item['sha256']} | {item['package']}:{item['path']}")
    add("")
    add("五、装好之后的布局（files/cli/pandoc/）")
    program = elf["elves"]["bin/pandoc"]
    add(f"  bin/pandoc                          主程序（{program['bytes']} 字节，{megabytes(program['bytes'])} MB，动态链接）")
    add("  lib/<NEEDED 名>                     " + "、".join(sorted(item for item in elf["elves"] if item.startswith("lib/"))) + "（glibc241 那套已有的不收）")
    add(f"  {DATA_PREFIX}/**")
    add(f"                                      模板、reference 文档（docx / pptx / odt）、翻译、default.csl 等 {len(data_files)} 个文件，按包内原路径落盘；")
    add(f"                                      其中 {DOCX_STYLES} 和 {ZCODE_LATEX} 来自附件（包里的 {DOCX_STYLES} 不取）")
    add("  LICENSES/<包>_copyright             7 个包的 copyright 原文（从包里取）")
    add("  LICENSES/ 里另有（附件）：GPL-2、GPL-3、LGPL-2.1、LGPL-3、MPL-1.1 全文，pandoc-upstream_COPYRIGHT，pandoc-upstream_COPYING.md")
    add("  SOURCES.txt                         本文件（附件）")
    add("  Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data（安装前缀 /usr/share/pandoc；二进制里没有环境变量可改），")
    add("  所以数据按包内原路径落盘，靠清单条目的 redirect 指过去（本工具安装只走这一条，必须重定向）：")
    add("    清单条目的 redirect 把 /usr/share/pandoc 指到 {tool}/usr/share/pandoc（和 PHP 的 /usr/share/zoneinfo 同一个做法，")
    add("    走垫片的 ZC_PATH_REDIRECT；pandoc-packages.mjs 导出的 PANDOC_REDIRECT 就是这一项）。")
    add("    真实 DOCX 已证明必须做这个路径重定向：--data-dir 不能单独替代 redirect，去掉 redirect 只靠 --data-dir 不行。")
    add("  默认数据目录路径常量（不是环境变量）：pandoc-packages.mjs 导出 PANDOC_DEFAULT_DATA_DIR 及兼容别名 PANDOC_DATA_DIR，")
    add("    值都是路径模板 {tool}/usr/share/pandoc/data——指默认数据目录实际落盘位置（redirect 的目标子目录），**不是环境变量名或环境变量值**，")
    add("    也不是 --data-dir 的用户数据目录（用户数据目录默认在工具家，由 --data-dir / XDG_DATA_HOME 控制）。本清单 env 里没有 PANDOC_DATA_DIR，")
    add("    设置该同名 shell 环境变量不会让 Pandoc 找到默认数据目录；默认数据靠上面的 redirect，--data-dir 不能单独替代 redirect。")
    add("  默认的 docx / odt / pptx reference 文档是 pandoc 运行时从 docx/、odt/、pptx/ 三个目录逐个文件组装的（Data.hs 里的清单，")
    add("  生成器核过 pandoc-data 的这三个目录恰好就是那些文件）；styles.xml 换成附件里补了东亚字体的那一份，组装出来的 reference 就是它。")
    add("")
    add("六、数字（生成器现算；pandoc-packages.mjs 的导出常量就是这些）")
    add(f"  PANDOC_DOWNLOAD_BYTES = {plan['download_bytes']}    7 个包在归档里的字节数之和。")
    add(f"  PANDOC_PICK_BYTES = {plan['taken_bytes']}    从包里取的 {len(taken)} 个文件（PANDOC_PICK_FILES = {len(taken)}）。")
    add("  PANDOC_SUPPORT_BYTES / PANDOC_INSTALLED_BYTES / PANDOC_INSTALLED_FILES    附件和装好的字节 / 文件数（含本文件，")
    add("    所以写在这里会自相引用）：见 pandoc-packages.mjs 的导出常量和它的文件头。")
    add(f"  PANDOC_PACKAGES_SHA256 = {plan['fingerprint']}")
    add("    7 个 .deb 的组指纹（只含包路径与包 sha256，不含附件）。")
    add("  PANDOC_SUPPORT_SHA256 / PANDOC_CONTENT_SHA256（具体值见 pandoc-packages.mjs，不在此自嵌避免与本文件哈希循环引用）：")
    add("    PANDOC_SUPPORT_SHA256 = sha256(全部附件按路径排序后每行「相对路径 + 空格 + 文件sha256 + 换行」)；")
    add("    PANDOC_CONTENT_SHA256 = sha256(PANDOC_PACKAGES_SHA256 + 换行 + PANDOC_SUPPORT_SHA256 + 换行)。")
    add("    清单条目 sha256 与注册表 registry.sha256 都用 PANDOC_CONTENT_SHA256：附件任一文件（模板、样式、许可、SOURCES.txt）变化都会改变它，")
    add("    内容指纹只用于完整性/来源核对，不用于更新或附件修复判断；同 version 重复安装保持 already，需要当前钉死附件时先卸载再重新安装。")
    add(f"  PANDOC_DATA_TAR_PEAK_BYTES = {plan['data_tar_peak_bytes']}（7 个包未压缩 data.tar 的最大单包字节数）。")
    add(f"  PANDOC_UNPACK_PEAK_BYTES = {plan['unpack_peak_bytes']}（安装空间预检的下载/解包阶段峰值上界：解完即删 deb 下，取「全部 deb 在盘」与各解包步")
    add("    「未删 deb 字节和 + 累计取件字节上界 + 当前未压缩 data.tar 字节」的最大值；安装器再加运行时旧目录实际字节（升级时 old 目录）和 100 MB 余量）。")
    add("")
    add("七、ELF 核对（电脑上静态核对：ELF64 / AArch64、类型、解释器、每个 LOAD 段 16 KB 对齐、没有 RPATH / RUNPATH、")
    add("    NEEDED 闭包、符号版本不过上限且提供方真有这个版本、库的 SONAME 和落盘名一致）")
    for dest in sorted(elf["elves"]):
        info = elf["elves"][dest]
        aligns = "、".join("%#x" % segment["align"] for segment in info["loadSegments"])
        add(f"  {dest} <- {info['package']}:{info['path']}  {info['bytes']} 字节  {info['elfType']}  sha256 {info['sha256']}")
        add(f"      LOAD 对齐 {aligns}；解释器 {info['interpreter'] or '（库不带）'}；build-id {info['buildId'] or '（无）'}")
        add(f"      NEEDED：{'、'.join(info['needed'])}")
        versions = sorted({version for _library, items in info["verneed"] for version in items})
        add(f"      版本需求：{'、'.join(versions)}")
    add(f"  LOAD 段对齐最小 {elf['min_align']:#x}（都 ≥ {PAGE_16K:#x}）；GLIBC 最高要 {elf['highest'].get('GLIBC')}"
        f"（{elf['highest_where'].get('GLIBC')}）；没有 RPATH / RUNPATH。")
    others_highest = "、".join(f"{key} 最高 {value}" for key, value in elf["highest"].items() if key != "GLIBC") or "无"
    add("  符号版本上限（提供方是 engine/glibc241，glibc 2.41 / GCC 14.2 的 libstdc++）："
        + "、".join(f"{prefix} ≤ {shown}" for prefix, (_ceiling, shown) in VERSION_CEILINGS.items())
        + f"；实际要的 GLIBCXX / CXXABI 版本：{others_highest}。")
    add("  用到的 glibc241 的库：" + "、".join(elf["glibc_used"]) + "；glibc241 提供的全集：" + "、".join(sorted(GLIBC241_PROVIDES)) + "。")
    others = "、".join(version for versions in elf["other_versions"].values() for version in versions)
    if others:
        add(f"  GLIBC 族以外的版本需求（由各自的库提供，已核 verdef）：{others}。")
    add("")
    add("八、数据目录、模板和样式（附件里这两个文件怎么来的；生成器从 pandoc-data 包里的文件现算，不是手写的）")
    add(f"  {ZCODE_LATEX}（工具目录内的完整落盘路径）：")
    add(f"    来源：包里的 {DEFAULT_LATEX}（sha256 {plan['template_source_sha256']}）改 {len(TEMPLATE_EDITS)} 处替换：")
    add("    1. 去掉「没给 fontfamily 就 \\usepackage{lmodern}」那一段（外置 LaTeX 载荷里没有 lmodern.sty；XeLaTeX 下 unicode-math / fontspec 已经管字体）；")
    add("    2. \\PassOptionsToPackage{space}{xeCJK} 不再只在外部给了 CJKmainfont 时才传（模板自己默认了 CJKmainfont，也要带上 space 选项）；")
    add(f"    3. XeTeX 分支无条件加载 xeCJK 并配三套 Fandol 默认字体：CJKmainfont 默认 FandolSong-Regular.otf（{FANDOL_SONG}；给了 -V CJKmainfont 用用户值），")
    add(f"       CJKsansfont 没给时默认 FandolHei-Regular.otf（{FANDOL_HEI}），CJKmonofont 没给时默认 FandolFang-Regular.otf（{FANDOL_FANG}）。")
    add("    用法：pandoc -s --template=zcode -M lang=zh-Hans -o 输出.tex（靠 redirect 从数据目录 templates/zcode.latex 找到；给外置 LaTeX 的两段式：")
    add("    先出 .tex，再 latex build 出 PDF；XeLaTeX 下 CJKmainfont 已有默认值 FandolSong-Regular.otf，--template=zcode 单独即可排中文，-V CJKmainfont=… 仅用于覆盖）。")
    add(f"    本文件 sha256：{sha256(plan['support'][ZCODE_LATEX])}，{len(plan['support'][ZCODE_LATEX])} 字节。")
    add(f"  {DOCX_STYLES}（工具目录内的完整落盘路径）：")
    add(f"    来源：包里的 {DOCX_STYLES}（默认 styles.xml，sha256 {plan['styles_source_sha256']}）每个 <w:rFonts> 补 w:eastAsia=\"{EAST_ASIA_FONT}\"，")
    add(f"    共 {plan['east_asia']} 处；别的字节不变。DOCX 的东亚字体从此是显式的，内置文档检查（lint）据此判中文字体。")
    add("")
    add("九、许可（LICENSES/ 里的原文都是 Debian 包里 / 官方来源的原样，一个字节没改）")
    for spec in specs:
        info = licenses["copyrights"][spec["name"]]
        references = licenses["references"][spec["name"]]
        suffix = f"（引用 /usr/share/common-licenses/ 的 {'、'.join(references)}）" if references else ""
        add(f"  {spec['name']}：{LICENSE_SUMMARY[spec['name']]}{suffix}")
        add(f"    LICENSES/{spec['name']}_copyright  {info['bytes']} 字节  sha256 {info['sha256']}  （{info['path']}）")
    base = licenses["base_files"]
    add("  许可全文（copyright 里引用的 /usr/share/common-licenses/）：取自 Debian 官方包 "
        f"{base['name']} {base['version']}（只给生成器取全文，不进安装清单）")
    add(f"    {base['file']}  {base['bytes']} 字节  sha256 {base['sha256']}")
    add(f"    {base['urls'][0]}")
    for license_name, info in licenses["common"].items():
        add(f"    LICENSES/{license_name}  {info['bytes']} 字节  sha256 {info['sha256']}")
    add("    trixie 的 base-files 里 GPL -> GPL-3、LGPL -> LGPL-3 是软链；libnuma 的库实际是 LGPL-2.1、pandoc 本体是 GPL-2+，")
    add("    所以 GPL-2 和 LGPL-2.1 的全文也一并带上。")
    add("  Pandoc 上游（Pandoc 本体 GPL-2+；COPYING.md 是 GPL-2 全文，COPYRIGHT 列出各部分版权和例外）：")
    for output_name, info in licenses["upstream"].items():
        add(f"    LICENSES/{output_name}  {info['bytes']} 字节  sha256 {info['sha256']}  git blob {info['blob']}")
        for url in info["urls"]:
            add(f"      {url}")
    add(f"    上游整仓：{UPSTREAM_SOURCE_URL}")
    add("  engine/glibc241 那套库（glibc LGPL-2.1+、libstdc++ GPL-3 with GCC exception、zlib 等）的许可见 engine/glibc241/SOURCES.txt。")
    add("")
    closure = plan["source_closure"]
    manifest = closure["manifest"]
    prov = manifest["provenance"]
    role_label = {
        "shipped-deb-source": "交付 deb 自身的直接源码",
        "haskell-static-build-dep": "静态链接 Haskell 依赖（.buildinfo libghc-*-dev 构建闭包）",
        "ghc-compiler-and-boot-libs": "GHC 编译器与其自带启动 Haskell 库（base / bytestring 等）",
        "glibc241-runtime-c-source": "运行时动态链接的 C 库源码（glibc241 提供）",
    }
    add("十、对应源码完整清单（生成器解析 .buildinfo + Debian 官方索引 + ELF DT_NEEDED 生成；不是只有两个顶层源码包）")
    add("  1. 为什么两个顶层源码包不够：usr/bin/pandoc 是 Haskell 静态链接的单体二进制（213,067,440 字节），除了 pandoc CLI 源码包")
    add("     （pandoc 3.1.11.1+ds-2）和 Haskell 库源码包（haskell-pandoc）之外，还静态链入了一百多个 libghc-* Haskell 库和 GHC 自带的")
    add("     base / bytestring / containers 等启动库；运行期又动态加载 libc/libm/libz（glibc241）和 libgmp / libyaml / liblua5.4 / libffi / libnuma")
    add("     （5 个随附库包）。只给 pandoc 和 haskell-pandoc 两个源码包会漏掉绝大多数静态链入的 Haskell 库源码。本清单收全三类：")
    add(f"       - .buildinfo Installed-Build-Depends 里全部 {closure['libghcCount']} 个 libghc-*-dev 对应的 {closure['libghcCount']} 个 Haskell 源码包（精确到构建时安装的版本）；")
    add("       - GHC 编译器与启动库源码包 ghc（覆盖二进制里 base: / ghc-prim: / integer-gmp / bytestring / containers 等启动库单元 ID 和标记）；")
    add(f"       - 7 个交付 deb 自身的对应源码 + 运行时 C 动态库对应的 C 源码包（合计去重后 {closure['sourceCount']} 个 (源码包, 版本) 条目、{closure['fileCount']} 个源文件、")
    add(f"         {closure['urlCount']} 个下载地址）。")
    add("  2. 证据链（生成器每次生成 / --check 都机器核对，不靠文字保证）：")
    add("     a. .buildinfo 原文随仓库保存并钉死 sha256；它的 Checksums-Sha256 里 pandoc_3.1.11.1+ds-2_arm64.deb 的 sha256 / 字节与第二节安装清单")
    add("        完全一致，证明这份构建记录对应的就是清单里那颗二进制。")
    add("     b. 二进制包版本 -> Debian 源码包的映射取自 Debian Packages 索引的 Source: 字段（binNMU 的 +bN 不冒充源码版本：如 liblua5.4-0")
    add("        5.4.7-1+b2 对应源码 lua5.4 5.4.7-1；而 +deb13u1 这类源码上传版本不剥：zlib1g 1:1.3.dfsg+really1.3.1-1+deb13u1 对应同名源码版本）。")
    add("     c. 每个源文件的 SHA-256 和字节取自 Debian Sources 索引的 Checksums-Sha256，并已全部用从 snapshot 拉回的 .dsc 原文交叉核对：")
    add("        181 份 .dsc 的 sha256 / sha1 / 字节逐一核对通过，且 .dsc 内部的 tarball sha256 与 Sources 索引一致（核对 0 错误）。")
    add("     d. 二进制实证：usr/bin/pandoc 的只读数据里直接嵌入 GHC 单元 ID（如 <pkg>-<ver>-<hash>:Module）与 base: / ghc-prim: 等标记；")
    add(f"        生成器逐字节验证清单里标出的 {closure['unitIdTotal']} 个单元 ID 和 ghc 启动库标记真的在二进制里，且单元 ID 的版本与对应 libghc 包版本一致。")
    add("        注意：只有类型别名 / 纯函数或未留下类型构造子字符串的包不一定有单元 ID 字符串——所以即使单元 ID 列表为空，只要它属于")
    add("        .buildinfo 的 171 个 libghc-*-dev 闭包也照样收进本清单（宁可完整覆盖，也不漏掉被链接的库）；每条单独列出观测到的单元 ID 供审计。")
    add("  3. 版本口径差异（如实区分，不混为一个版本）：")
    add("     · pandoc 可执行文件：CLI 源码包 pandoc 3.1.11.1+ds-2 + 库源码包 haskell-pandoc 3.1.11.1-2（编译这颗二进制时用的是 libghc-pandoc-dev")
    add("       3.1.11.1-2，上游 Haskell 库版本 3.1.11.1）。")
    add("     · 随附数据包 pandoc-data：安装的是 3.1.11.1-3，源码是 haskell-pandoc 3.1.11.1-3——所以清单里同时有 haskell-pandoc 3.1.11.1-2")
    add("       （链入库源码）和 haskell-pandoc 3.1.11.1-3（数据包源码）两个不同版本的条目，各有各的用途。")
    add("     · C 运行库源码按「运行时实际加载的 .so」给（即 5 个随附库包当前 trixie 版本 + glibc241 的 glibc / zlib 版本）。编译那天构建 chroot")
    add("       里的开发包版本（如当时的 libgmp10 / liblua5.4-0）是编译环境快照，动态链接在运行时绑定到本清单实际安装的那 5 个 .so 和 glibc241；")
    add("       若 Haskell 包内部嵌了自带 C 源码（如 crypton / network 的内联 C），那些 C 源码包含在对应 Haskell 源码包本身里。")
    add("     · ghc 的源码版本 9.6.6-2 与二进制里编译器版本串 ghc-9.6.6 对应（Debian 修订号 -2）；ghc 的 Provides 提供了 libghc-base-dev (= 4.18.2.1)")
    add("       等启动库，它们的 Haskell 源码在 Debian 的 ghc 源码包里（由 Packages 的 Provides / Source 关系核实）。")
    add("  4. 许可与法律边界（不把法律判断写成已完成）：")
    add("     · 本节与 SOURCES.txt 做的是构建信息、ELF 依赖、包来源和文件哈希的事实核对，不是法律意见，也不声明「GPL / LGPL 合规已完成」。")
    add("     · 本工具随设备分发的许可原文见本目录 LICENSES/（含各 copyright 与 common-licenses 全文、上游 COPYRIGHT / COPYING.md）。")
    add("     · 每个对应源码包自身的版权与许可全文入口在下面各条的「许可全文（在线 HTML）」URL（sources.debian.org 上的 debian/copyright）。")
    add("     · 面向用户的公开可读许可与对应源码入口写进 README 属于主线 README 工作（本生成器不改 README；此处仅给入口清单事实）。")
    add("")
    add("  10.1 构建记录与索引指纹（本次清单生成时的来源指纹）")
    add(f"    .buildinfo 在线出处（buildd 官方构建日志）：{prov['buildinfoUrl']}")
    add(f"    .buildinfo 仓库存档：{BUILDINFO_REL}  sha256 {prov['buildinfoSha256']}")
    add(f"    snapshot 索引目录：{prov['snapshotBase']}")
    add(f"      Release        sha256 {prov['snapshotReleaseSha256']}")
    add(f"      Packages.xz    sha256 {prov['snapshotPackagesSha256']}（binary-arm64）")
    add(f"      Sources.xz     sha256 {prov['snapshotSourcesSha256']}（main/source）")
    add(f"    trixie 索引目录：{prov['trixieBase']}")
    add(f"      Release        sha256 {prov['trixieReleaseSha256']}")
    add(f"      Packages.xz    sha256 {prov['trixiePackagesSha256']}（binary-arm64）")
    add(f"      Sources.xz     sha256 {prov['trixieSourcesSha256']}（main/source）")
    add(f"    机器可读对应源码清单：{MANIFEST_JSON_REL}  sha256 {SOURCE_MANIFEST_SHA256}（tools/ 下，随仓库走；--verify-sources 覆盖下面列出的全部下载地址）")
    add("")
    add("  10.2 运行时 C 动态库 DT_NEEDED 闭包 -> 对应源码（生成器对 6 个 ELF 的全部 NEEDED 逐项核对，缺映射直接报错）")
    for soname, label in closure["sonameSummary"].items():
        add(f"    {soname} <- {label}")
    add("    说明：engine/glibc241 的 libc.so.6 与加载器在本仓库构建时打过 tools/fetch-glibc-sets.py 的补丁（set_robust_list，rseq 规则也在该脚本里），")
    add("          所以对应源码是上面的 Debian glibc 源码包 + 仓库内补丁脚本 tools/fetch-glibc-sets.py（脚本源码在仓库中公开可读）。")
    add("")
    add(f"  10.3 全部 {closure['sourceCount']} 个对应源码包明细（按源码包名与版本字典序；文件 SHA-256 / SHA-1 / 字节均已核对）")
    add("       URL 说明：每个文件给 2 个可下载地址——snapshot 内容寻址地址（/file/<sha1>，永久不变）和 snapshot 日期归档地址；")
    add("       这两个地址都在 --verify-sources 的逐地址核验范围内。后面的 sources.debian.org 地址是给人看的 HTML 网页入口（许可全文 / 源码浏览），")
    add("       不是 tar 包下载项，不混进下载哈希核验统计。主池 https://deb.debian.org/debian/<poolDir>/<文件名> 只对未被取代的当前版本有效，")
    add("       历史被取代的版本（如 libghc-pandoc-dev 3.1.11.1-2）请以本节列出的 snapshot 地址为准。")
    ordered_sources = sorted(sources_iter(plan), key=lambda s: (s["source"], s["version"]))
    for index, s in enumerate(ordered_sources, 1):
        labels = "；".join(role_label.get(r, r) for r in sorted(s["roles"]))
        add(f"  [{index:03d}] 源码包 {s['source']}  版本 {s['version']}  池目录 {s['poolDir']}")
        add(f"        角色：{labels}")
        bin_desc = "、".join(f"{bp['name']} {bp['version']}" for bp in s["binaryPackages"])
        add(f"        对应二进制包：{bin_desc}")
        bin_sha = "；".join(f"{bp['name']}.deb sha256 {bp['sha256']}" for bp in s["binaryPackages"][:2])
        if len(s["binaryPackages"]) > 2:
            bin_sha += f"（其余 {len(s['binaryPackages']) - 2} 个二进制包 sha256 见 {MANIFEST_JSON_REL}）"
        add(f"        {bin_sha}")
        if s.get("unitIds"):
            add(f"        二进制内观测到的单元 ID（{len(s['unitIds'])} 个）：{'、'.join(s['unitIds'])}")
        elif "haskell-static-build-dep" in s["roles"]:
            add("        二进制内观测到的单元 ID：无单独 <unit>:TyCon 字符串（类型别名/纯函数包或多子库包常见）；由 .buildinfo 的 libghc-*-dev 精确版本闭包纳入")
        if s.get("homepage"):
            add(f"        上游主页：{s['homepage']}")
        add(f"        许可全文（在线 HTML）：{s['copyrightUrl']}")
        add(f"        源码浏览（在线 HTML）：{s['browseUrl']}    源码格式 {s.get('dscFormat') or '见 .dsc'}")
        for f in s["files"]:
            add(f"        文件 [{f['kind']}] {f['name']} | {f['bytes']} 字节 | sha256 {f['sha256']} | sha1 {f['sha1']}")
            for url in f["urls"]:
                add(f"          {url}")
    add(f"  pandoc 上游整仓参考：{UPSTREAM_SOURCE_URL}（注意 Debian 的 pandoc 3.1.11.1+ds 是重打包源码；对应源码以本节 Debian 源码包为准）")
    add("  附件里两个数据文件的改动规则在生成器里（patch_docx_styles / TEMPLATE_EDITS），输入是 pandoc-data 包里的原文件。")
    add("")
    add("十一、验证状态（离线 check 与联网 verify 分开写；再分前期材料记录的真机验证、未做 / 待验收，互不冒充）")
    add("  1. 离线核对（--check：不联网、不写任何文件；不带 --check 的本地生成同样跑这条静态核对链，但会在缺缓存时联网下载）：")
    add("     · 离线核对内容：7 个 .deb 的字节与 sha256（必须在真实缓存里，缺包即失败，绝不联网补包）、ELF NEEDED 闭包、LOAD 段 16 KB 对齐、")
    add("       符号版本上限与 verdef、pick 规则按设备 extractDebPick 口径模拟、许可引用与全文、reference 数据文件清单、styles.xml / zcode.latex 重算、")
    add("       pandoc-packages.mjs / SOURCES.txt / sources/ 文件集合逐字节核对。")
    add("     · 对应源码链离线核对：.buildinfo 解析与 .deb sha256 对照、171 个 libghc-dev 三向一致、二进制单元 ID 与 ghc 标记实证、C 库 DT_NEEDED 到")
    add("       C 源码包闭包、来源清单与 .buildinfo 的 sha256 钉值核对。")
    add("     · glibcSourcesChecked（布尔，表示本次运行是否真正核对到了本地 engine/glibc241/SOURCES.txt 的 libc6 / zlib1g 版本、sha256 与池路径）：")
    add("       true = 文件存在且逐项核对通过；false = 本地没有该文件、只按内置 glibc241 名单核了闭包（未冒充核对过 SOURCES.txt）。")
    add("       为保持本文件字节在任何机器上确定，布尔运行时实算值不内嵌在文本里，而在每次 --check 标准输出末尾与生成摘要里真实打印")
    add("       「glibcSourcesChecked=true/false」（取自 plan.source_closure.glibcSourcesChecked 实际计算结果，不是写死的 true）。")
    add("     · 离线核对只说明本地字节、闭包与清单自洽，不证明任何下载 URL 当前在线可达。")
    add("     · 注意：模板 CJKmainfont 默认值改动在离线核对里核了生成规则与模板语法配平，离线核对不运行 xelatex。")
    add("  2. 联网来源核对（--verify-sources：单独手动运行的联网检查，不写文件；离线 --check 不包含、也不代替这一步）：")
    add("     · 覆盖范围（生成器 build_verify_assets 现算，测试钉住 100% 覆盖）：555 个资产、1149 条 URL 探测任务（其中 7 个交付 deb 的 7×7=49 条、")
    add("       base-files 7 条、上游许可 4 条、buildd .buildinfo 1 条、对应源码清单 1088 条文件 URL 项——544 个文件各 2 个 snapshot URL）。")
    add("     · 核对方式：.dsc 与许可文本全量下载核 sha256（.dsc 另核 sha1 并把内部 Checksums-Sha256 与清单源码包哈希交叉核对）；.deb 和源码 tar 包默认")
    add("       HEAD / Range 核状态与字节（--verify-sources-download 则全量下载核 sha256/sha1）。严格规则：任一 URL 失败整体退出码为 1，不算通过。")
    add("     · 最近一次真实联网运行结果（如实记录，未把失败写成通过）：1147/1149 个地址通过，181 个源码包的 .dsc 内部哈希交叉核对问题 0 个；")
    add("       失败的 2 个地址是 raw.githubusercontent.com 的 pandoc COPYRIGHT 和 COPYING.md（本机网络对该域 TCP Connection reset，重试仍失败），")
    add("       因此该轮 --verify-sources 退出码为 1（未通过）；同两份文件的官方备用 api.github.com URL 均通过 sha256 核对。换网络环境以主线实际重跑输出为准。")
    add("  3. 前期材料记录的真机验证（来自前期调研材料记录，**不是本工作副本重跑的结果**）：")
    add("     · 隔离探针（加载器 + 护栏规则直接拉起）：pandoc 3.1.11.1 能启动；redirect 后默认模板和数据文件找得到（真实 DOCX 证明单靠")
    add("       --data-dir 不能替代 redirect）；Markdown → DOCX / EPUB 成功且内置 read_document 能读回；6.6 MB Markdown（5 万段中文 + 100 个表格）")
    add("       → DOCX 用时 23 秒、峰值 VmRSS 约 1.29 GiB；Markdown → 原 zcode 模板 .tex → LaTeX（外置）latex build → 中文 PDF 成功；")
    add("       只读工作区和工具家、拒绝读 Download / 别的工具目录 / 秘密目录、拒绝写工作区外、直接 --pdf-engine=xelatex 失败（退出码 47）等窄权限反例通过。")
    add("     · 前期诊断包（非主线正式构建产物）记录过：在 pad「设置 → CLI」下载并安装 7 个包、经 cli_run 运行 pandoc 生成 DOCX / .tex / HTML、")
    add("       内置文档回读与 LaTeX 编译出 PDF。该记录针对当时的模板（未设 CJKmainfont 默认值）与前期包，不能当作本工作副本真机验收。")
    add("  4. 本工作副本未做（留给主线，不写成已通过）：")
    add("     · 本工作副本未构建正式 APK、未连接或操作任何设备/云；CJKmainfont 默认值改后的模板未在真机用 xelatex 重编验证。")
    add("     · 主线需按标准构建流程重打引擎与 APK 后验收：设置里真实下载安装与各镜像失败切换、旧诊断安装经 updateAvailable / 重装拿到新附件、")
    add("       启停 / 卸载与技能联动、cli_run 3 GB 看门狗与并发预算实测、几十 MB 超大文档峰值与耗时、复杂 docx / epub（脚注、公式、嵌入字体）还原度、pptx 版面。")
    return "\n".join(lines) + "\n"


def sources_iter(plan):
    return plan["source_closure"]["manifest"]["sources"]


def plan_entries(plan, name):
    """某个包的全部条目（渲染「不取」清单用）。"""
    return plan["debs"][name].entries


# ── 入口：生成、--check、--verify-sources ────────────────────────────────────────────────────────────────────────────
def default_cache(environ=None):
    """.deb 缓存目录的统一回退链（与 tools/test-pandoc-packages.mjs、tools/test-cli-install.mjs 完全一致）：
    1. ZCODE_PANDOC_CACHE：直接就是放 7 个 .deb 的目录（不再往下拼 pandoc-trixie）；
    2. ZCODE_DEPS_CACHE：若目录名是 pandoc-trixie 或里面已经有 pandoc 主包 .deb，就直接当叶子缓存目录用；否则当 deps-cache 父目录拼 pandoc-trixie；
    3. 默认 ~/.zcode-android/deps-cache/pandoc-trixie。
    """
    env = os.environ if environ is None else environ
    pandoc_cache = (env.get("ZCODE_PANDOC_CACHE") or "").strip()
    if pandoc_cache:
        return Path(pandoc_cache).expanduser()
    base_raw = (env.get("ZCODE_DEPS_CACHE") or "").strip()
    if base_raw:
        base = Path(base_raw).expanduser()
        if base.name == "pandoc-trixie" or (base / f"pandoc_{PANDOC_DEBIAN_VERSION}_arm64.deb").is_file():
            return base
        return base / "pandoc-trixie"
    return Path.home() / ".zcode-android" / "deps-cache" / "pandoc-trixie"


def walk_files(directory, strict=True):
    """目录下全部文件（相对路径，排好序）。strict 时遇到软链 / 特殊文件报错（产物目录里不该有）。"""
    result = []
    if not directory.is_dir():
        return result
    for path in sorted(directory.rglob("*")):
        if path.is_symlink():
            if strict:
                fail(f"{path} 是软链——产物目录里不该有")
            result.append(path.relative_to(directory).as_posix())
        elif not path.is_dir():
            if not path.is_file() and strict:
                fail(f"{path} 不是普通文件")
            result.append(path.relative_to(directory).as_posix())
    return result


def print_summary(plan, readelf):
    log()
    log(f"包 {len(plan['specs'])} 个；下载 {plan['download_bytes']} 字节（{megabytes(plan['download_bytes'])} MB）；"
        f"装好 {plan['installed_bytes']} 字节（{megabytes(plan['installed_bytes'])} MB）、{plan['installed_files']} 个文件")
    log(f"  = 从包里取的 {plan['taken_bytes']} 字节 / {len(plan['taken'])} 个 + 附件的 {plan['support_bytes']} 字节 / {len(plan['support'])} 个")
    log("每个包取了什么（落盘路径 <- 包内路径；子树的列目录和 exclude）：")
    for spec in plan["specs"]:
        count, size = plan["per_package"][spec["name"]]
        log(f"  {spec['name']} {spec['version']}  下载 {spec['bytes']}  取 {count} 个文件 / {size} 字节")
        for rule in spec["pick"]:
            log(f"      {render_rule(rule)}")
    log(f"附件 {SUPPORT_REL}/：{len(plan['support'])} 个文件、{plan['support_bytes']} 字节")
    for relative in sorted(plan["support"]):
        log(f"  {relative}   {len(plan['support'][relative])} 字节   sha256 {sha256(plan['support'][relative])}")
    elf = plan["elf"]
    log(f"ELF {len(elf['elves'])} 个；LOAD 对齐最小 {elf['min_align']:#x}；带 INTERP 的库：{'、'.join(elf['libs_with_interp']) or '（无）'}")
    for prefix in VERSION_CEILINGS:
        if prefix in elf["highest"]:
            log(f"  {prefix} 最高要 {elf['highest'][prefix]}（{elf['highest_where'][prefix]}；上限 {VERSION_CEILINGS[prefix][1]}）")
    if elf["unverified"]:
        log(f"  没对真实库核 verdef 的版本需求（只核了上限）：{len(elf['unverified'])} 处")
    if plan["readelf"] is None:
        log("ELF 只用自写的解析核（没找 llvm-readelf；装了 NDK 会自动交叉核对，或用 --readelf 指定）")
    else:
        log(f"ELF 自写的解析和 llvm-readelf（{plan['readelf']}）交叉核对 {plan['cross_checked']} 个，全部一致")
    if elf["unverified"]:
        log("  （没给 --glibc 目录：glibc241 的 verdef 没对真实库核；给了目录会核）")
    log(f"整组包的指纹 PANDOC_PACKAGES_SHA256 = {plan['fingerprint']}；安装内容指纹 PANDOC_CONTENT_SHA256 = {plan['content_sha256']}")
    log(f"glibcSourcesChecked={'true' if plan['source_closure']['glibcSourcesChecked'] else 'false'}")
    log()


def check(root, cache, sources_dir, glibc_dir, glibc_explicit, readelf):
    """只核对、不联网、不写任何文件：缓存里的 .deb 和清单一致；pandoc-packages.mjs 和附件目录和现在重新算出来的一字不差。"""
    output = root / OUTPUT_REL
    support_dir = root / SUPPORT_REL
    if not output.is_file():
        fail(f"{OUTPUT_REL} 不在：先不带 --check 跑一次")
    plan = build_plan(root, cache, sources_dir, glibc_dir, glibc_explicit, network=False, readelf=readelf)
    problems = []
    if output.read_bytes() != render_mjs(plan).encode("utf-8"):
        problems.append(f"{OUTPUT_REL} 和现在重新算出来的不一样（改了清单没重新生成？或有人手改了）")
    have = set(walk_files(support_dir))
    for relative in sorted(plan["support"]):
        path = support_dir.joinpath(*relative.split("/"))
        if relative not in have:
            problems.append(f"{SUPPORT_REL}/{relative} 不在")
        elif path.read_bytes() != plan["support"][relative]:
            problems.append(f"{SUPPORT_REL}/{relative} 和现在重新生成的不一样")
    for relative in sorted(have - set(plan["support"])):
        problems.append(f"{SUPPORT_REL}/{relative} 不该在这里（生成器不产它）")
    # sources/ 的入库文件集合也要对（.buildinfo 与许可来源齐全、没有混进 __pycache__ 或来源不明的大文件）。
    expected_sources_files = {
        "buildinfo/pandoc_3.1.11.1+ds-2_arm64.buildinfo",
        "debian/base-files_13.8+deb13u8_arm64.deb",
        "pandoc-3.1.11.1/COPYING.md",
        "pandoc-3.1.11.1/COPYRIGHT",
    }
    have_sources = set(walk_files(sources_dir))
    for relative in sorted(expected_sources_files - have_sources):
        problems.append(f"{SOURCES_REL}/{relative} 不在")
    for relative in sorted(have_sources - expected_sources_files):
        problems.append(f"{SOURCES_REL}/{relative} 不该在这里（sources/ 只放生成器引用的许可来源与 .buildinfo 原文）")
    if problems:
        fail("产物和生成器现在算出来的对不上：\n  " + "\n  ".join(problems))
    cross = f"；ELF 自写的解析和 llvm-readelf 交叉核对 {plan['cross_checked']} 个都一致" if plan["cross_checked"] else ""
    if plan["glibc"]["mode"] == "names":
        cross += "；注意：没给 --glibc（或 engine/glibc241 不在），glibc 那几个库只按内置名单核了 NEEDED 闭包和版本上限，没对真实库核 verdef"
    glibc_flag = "true" if plan["source_closure"]["glibcSourcesChecked"] else "false"
    print(f"ok：缓存里的 {len(plan['specs'])} 个 .deb 和清单一致；{OUTPUT_REL} 和附件目录（{len(plan['support'])} 个文件）一字不差，"
          f"下载 {plan['download_bytes']} 字节、装好 {plan['installed_files']} 个文件 {plan['installed_bytes']} 字节{cross}；"
          f"离线核对（非联网 verify），glibcSourcesChecked={glibc_flag}")
    return 0


def run(root, cache, sources_dir, glibc_dir, glibc_explicit, readelf):
    """生成：缓存里没有的 .deb / 许可文本从官方源下载并核对；写 pandoc-packages.mjs 和附件目录（多余的旧文件删掉）。"""
    plan = build_plan(root, cache, sources_dir, glibc_dir, glibc_explicit, network=True, readelf=readelf)
    output = root / OUTPUT_REL
    text = render_mjs(plan).encode("utf-8")
    if not output.is_file() or output.is_symlink() or output.read_bytes() != text:
        write_atomic(output, text)
        log(f"写了 {OUTPUT_REL}")
    else:
        log(f"{OUTPUT_REL} 没变")
    support_dir = root / SUPPORT_REL
    for relative in sorted(plan["support"]):
        path = support_dir.joinpath(*relative.split("/"))
        if not path.is_file() or path.is_symlink() or path.read_bytes() != plan["support"][relative]:
            write_atomic(path, plan["support"][relative])
            log(f"写了 {SUPPORT_REL}/{relative}")
        else:
            os.chmod(path, 0o644)
    for relative in sorted(walk_files(support_dir, strict=False)):
        if relative not in plan["support"]:
            support_dir.joinpath(*relative.split("/")).unlink()
            log(f"删了 {SUPPORT_REL}/{relative}")
    for path in sorted(support_dir.rglob("*"), reverse=True):
        if path.is_dir() and not path.is_symlink() and not any(path.iterdir()):
            path.rmdir()
    print_summary(plan, readelf)
    print(f"已生成 {OUTPUT_REL}（{len(plan['specs'])} 个包，下载 {plan['download_bytes']} 字节）和 {SUPPORT_REL}/"
          f"（{len(plan['support'])} 个文件），装好 {plan['installed_files']} 个文件 {plan['installed_bytes']} 字节")
    return 0


PREFIX_BYTES = 4096


def local_copy(root, relative):
    """缓存里有没有这个文件（给 Range 小请求比对前几个字节用）；没有就返回 None，不影响核对。"""
    name = relative.rsplit("/", 1)[-1]
    if not root.is_dir():
        return None
    candidates = []
    target = root.joinpath(*relative.split("/"))
    if target.is_file():
        candidates.append(target)
    candidates.extend(path for path in sorted(root.rglob(name)) if path.is_file() and path not in candidates)
    return candidates[0] if candidates else None


def probe_url(url, asset, download_all, local):
    """核一个地址，返回 (通过没有, 说明, 校验通过的完整字节或 None)。
    整包模式 / kind 为 text 或 dsc（.dsc 只有几 KB，全下回来核）：整个下回来核 sha256（有 sha1 也核 sha1），并返回完整字节供调用方交叉核对。
    其余（.deb 和源码 tar 包）默认：HEAD 核 200 和 Content-Length；HEAD 不行或不给长度时退到 Range 小请求（前 4 KiB），
    本地有缓存时顺带比对这 4 KiB。"""
    if download_all or asset["kind"] in ("text", "dsc"):
        data, status, _headers = http_request(url, max(MAX_DOWNLOAD_BYTES, asset["bytes"]), timeout=45, headers=_headers_for(url))
        if asset.get("decode"):
            data = asset["decode"](url, data)
        if len(data) != asset["bytes"] or sha256(data) != asset["sha256"]:
            return False, f"{status} 整个下回来 {len(data)} 字节 / {sha256(data)[:16]}…，和清单不一致", None
        if asset.get("sha1") and sha1_hex(data) != asset["sha1"]:
            return False, f"{status} 整个下回来的 sha1 {sha1_hex(data)} 与钉值 {asset['sha1']} 不一致", None
        return True, f"{status} 整个下回来 {len(data)} 字节，sha256 / sha1 一致" if asset.get("sha1") else f"{status} 整个下回来 {len(data)} 字节，sha256 一致", data
    try:
        _body, status, headers = http_request(url, 0, method="HEAD", timeout=20)
        head_error = None
    except Exception as error:
        status, headers = getattr(error, "code", None), None
        head_error = error
    if status == 200:
        length = headers.get("Content-Length")
        if length is not None and str(length).isdigit():
            if int(length) == asset["bytes"]:
                return True, f"HEAD 200，Content-Length {length} = 清单字节", None
            return False, f"HEAD 200，但 Content-Length {length} 不等于清单字节 {asset['bytes']}", None
        note = "HEAD 200 没给 Content-Length"
    else:
        note = f"HEAD {status}" if status is not None else f"HEAD 失败（{head_error}）"
    try:
        data, status, _headers = http_request(url, PREFIX_BYTES, timeout=25, headers={"Range": f"bytes=0-{PREFIX_BYTES - 1}"}, truncate=True)
    except Exception as error:
        return False, f"{note}；Range 小请求也失败（{error}）", None
    if status not in (200, 206) or len(data) < min(PREFIX_BYTES, asset["bytes"]):
        return False, f"{note}；Range 回 {status}、{len(data)} 字节", None
    if local is not None:
        with open(local, "rb") as handle:
            if handle.read(len(data)) != data:
                return False, f"{note}；Range 回来的前 {len(data)} 字节和缓存里的不一样", None
        return True, f"{note}；Range {status} 取回前 {len(data)} 字节，和缓存里的一致", None
    return True, f"{note}；Range {status} 取回前 {len(data)} 字节（本机没有缓存，没比对内容）", None


def build_verify_assets(root, cache, sources_dir):
    """--verify-sources 要核的全部资产与 URL：7 个交付 .deb、base-files、上游两份许可文本、.buildinfo 构建记录，
    以及对应源码清单里全部 181 个源码包的每一个 .dsc 与每一个源码 tar 包 / 签名文件的全部 URL（不遗漏清单里的任何条目）。"""
    manifest = load_source_manifest(root)
    assets = []
    for name, _version, _arch, file, size, digest, sha1 in PACKAGES:
        assets.append({"label": f"deb:{name}", "kind": "deb", "urls": package_urls(file, sha1), "bytes": size, "sha256": digest, "sha1": sha1,
                       "local": local_copy(cache, file.rsplit("/", 1)[-1])})
    name, _version, file, size, digest, sha1 = BASE_FILES
    assets.append({"label": "base-files（许可全文来源）", "kind": "deb", "urls": package_urls(file, sha1), "bytes": size, "sha256": digest, "sha1": sha1,
                   "local": local_copy(sources_dir, file.rsplit("/", 1)[-1])})
    for relative, _output, size, digest, _blob, *urls in UPSTREAM:
        assets.append({"label": f"upstream:{relative}", "kind": "text", "urls": urls, "bytes": size, "sha256": digest,
                       "decode": decode_upstream, "local": local_copy(sources_dir, relative)})
    assets.append({
        "label": "buildd:.buildinfo(pandoc arm64)", "kind": "text", "urls": [manifest["provenance"]["buildinfoUrl"]],
        "bytes": BUILDINFO_BYTE_COUNT, "sha256": BUILDINFO_SHA256,
        "decode": lambda _url, raw: buildinfo_text_from_buildd(raw).encode("utf-8"), "local": None,
    })
    for s in manifest["sources"]:
        for f in s["files"]:
            assets.append({
                "label": f"src:{s['source']}:{f['name']}",
                "kind": "dsc" if f["kind"] == "dsc" else "src-tar",
                "urls": list(f["urls"]), "bytes": f["bytes"], "sha256": f["sha256"], "sha1": f["sha1"], "local": None,
            })
    return manifest, assets


def verify_sources(root, cache, sources_dir, download_all):
    """联网核来源（只读，不写任何文件）：覆盖清单内全部资产的全部 URL，并发执行（16 线程）；
    并对下回来的每份 .dsc 再做内部 Checksums-Sha256 与清单源码包哈希的一致性交叉核对。任何一个 URL 失败都返回非 0。"""
    manifest, assets = build_verify_assets(root, cache, sources_dir)
    tasks = []
    for asset_index, asset in enumerate(assets):
        for url in asset["urls"]:
            tasks.append((asset_index, url))
    total = len(tasks)
    workers = min(16, max(1, total))
    print(f"核来源（{'整包下载核 sha256' if download_all else '并发：.dsc 与文本全下核哈希、包 HEAD/Range 核字节'}，{workers} 线程）："
          f"{len(assets)} 个资产、{total} 个地址（其中对应源码包文件 URL {sum(len(f['urls']) for s in manifest['sources'] for f in s['files'])} 个）")
    deb_url_count = len(package_urls(PACKAGES[0][3], PACKAGES[0][6]))
    print(f"  覆盖范围：{len(PACKAGES)} 个交付 deb（各 {deb_url_count} 个来源）、base-files、2 份上游许可文本、1 份 buildd .buildinfo、"
          f"{len(manifest['sources'])} 个对应源码包的全部 .dsc 与源码包全部 URL。", flush=True)

    results = [None] * total

    def run_one(index_and_task):
        task_index, (asset_index, url) = index_and_task
        asset = assets[asset_index]
        ok, note, data = False, "未执行", None
        # 只对网络异常（连接重置 / 超时 / DNS 等）重试 1 次；哈希 / 字节对不上属于内容失败，绝不靠重试「刷到不一样的字节」。
        for attempt in range(2):
            try:
                ok, note, data = probe_url(url, asset, download_all, asset["local"])
                break
            except Failure as error:
                ok, note, data = False, f"内容核验失败（{error}）", None
                break
            except Exception as error:
                ok, note, data = False, f"网络失败（{error}）" + (f"（第 {attempt + 1} 次尝试仍失败）" if attempt == 1 else ""), None
                if attempt < 1:
                    time.sleep(1.0)
        return task_index, ok, note, data, asset["label"], url

    # 用 as_completed 按完成顺序收结果（不要用 pool.map 按提交顺序阻塞——个别被网络重置的慢地址不该卡住全部进度输出）。
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(run_one, item) for item in enumerate(tasks)]
        done = 0
        fail_so_far = 0
        for future in concurrent.futures.as_completed(futures):
            task_index, ok, note, data, label, url = future.result()
            results[task_index] = (ok, note, data, label, url)
            done += 1
            if not ok:
                fail_so_far += 1
                print(f"  失败  {label}  {note}\n         {url}", flush=True)
            if done % 150 == 0 or done == total:
                print(f"  进度 {done}/{total}（当前累计失败 {fail_so_far}）", flush=True)

    failed = []
    dsc_data = {}
    for index, (ok, note, data, label, url) in enumerate(results):
        if not ok:
            failed.append(f"{label}  {url}  {note}")
        elif label.startswith("src:") and label.rsplit(":", 1)[-1].endswith(".dsc") and data is not None:
            dsc_data.setdefault(label.rsplit(":", 1)[-1], data)

    # .dsc 内容交叉核对：每个源码包至少要有一份通过哈希核验的 .dsc 原文，且其 Source / Version / Checksums-Sha256 与清单一致。
    dsc_cross_problems = []
    for s in manifest["sources"]:
        dsc_file = next(f for f in s["files"] if f["kind"] == "dsc")
        raw = dsc_data.get(dsc_file["name"])
        if raw is None:
            dsc_cross_problems.append(f"{s['source']} 没有核到可用的 .dsc 原文")
            continue
        fields = parse_deb822_fields(raw.decode("utf-8"), dsc_file["name"])
        if fields.get("Source") != [s["source"]] or fields.get("Version") != [s["version"]]:
            dsc_cross_problems.append(f"{dsc_file['name']} 的 Source / Version 与清单不一致")
        dsc_sums = parse_checksums_lines(fields.get("Checksums-Sha256", []), dsc_file["name"])
        expected_sums = {f["name"]: (f["sha256"], f["bytes"]) for f in s["files"] if f["kind"] != "dsc"}
        if dsc_sums != expected_sums:
            dsc_cross_problems.append(f"{dsc_file['name']} 内部 Checksums-Sha256 与清单的源码包哈希集合不一致")

    passed = total - len(failed)
    print(f"地址核验：{passed}/{total} 通过；{len(manifest['sources'])} 个源码包的 .dsc 内部 Checksums-Sha256 交叉核对问题 {len(dsc_cross_problems)} 个。")
    if failed or dsc_cross_problems:
        if failed:
            print(f"不对：{len(failed)}/{total} 个地址核不过（前 30 条）：\n  " + "\n  ".join(failed[:30]), file=sys.stderr)
        if dsc_cross_problems:
            print("不对：.dsc 交叉核对失败：\n  " + "\n  ".join(dsc_cross_problems[:30]), file=sys.stderr)
        return 1
    print(f"ok：{passed}/{total} 个地址都核过（{len(assets)} 个资产全部通过；{len(manifest['sources'])} 个对应源码包的 .dsc 内部哈希也全部与清单一致）")
    return 0


# ── 自测（--self-test）：用内存里拼出来的假 .deb 核安全解析和 pick 模拟的拒绝路径；不碰缓存、不联网、不写文件 ──────────────────
def ar_header(name, data):
    header = "%-16s%-12d%-6d%-6d%-8o%-10d`\n" % (name + "/", 0, 0, 0, 0o100644, len(data))
    if len(header) != 60:
        fail(f"自测：ar 头拼出来不是 60 字节（{name}）")
    return header.encode("ascii") + data + (b"\n" if len(data) % 2 else b"")


def make_deb(entries, compression="xz", debian_binary=b"2.0\n", extra_members=()):
    """内存里拼一个 .deb：entries 是 [(包内路径, tar 类型, 内容或链接目标, mode)]。"""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as tar:
        for name, kind, payload, mode in entries:
            info = tarfile.TarInfo(name)
            info.type = kind
            info.mode = mode
            data = payload if kind in (tarfile.REGTYPE, tarfile.AREGTYPE) else b""
            info.size = len(data)
            if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                info.linkname = payload
            tar.addfile(info, io.BytesIO(data) if info.size else None)
    plain = buffer.getvalue()
    if compression == "xz":
        body = lzma.compress(plain)
    elif compression == "gz":
        body = gzip.compress(plain)
    else:
        body = b"\x28\xb5\x2f\xfd" + plain  # 假的 zst：反正解包器不认
    members = [("debian-binary", debian_binary)] + list(extra_members) + [("data.tar." + compression, body)]
    return b"!<arch>\n" + b"".join(ar_header(name, data) for name, data in members)


def self_test():
    count = [0]

    def rejected(label, action):
        count[0] += 1
        try:
            action()
        except Failure:
            return
        fail(f"自测：{label} 没有被拒绝")

    def accepted(label, action):
        count[0] += 1
        try:
            return action()
        except Failure as error:
            fail(f"自测：{label} 不该被拒绝（{error}）")

    def patched(name, value):
        original = globals()[name]
        globals()[name] = value
        def restore():
            globals()[name] = original
        return restore

    regular, directory, symlink = tarfile.REGTYPE, tarfile.DIRTYPE, tarfile.SYMTYPE
    good = [
        ("./", directory, None, 0o755), ("./usr", directory, None, 0o755), ("./usr/bin", directory, None, 0o755),
        ("./usr/bin/tool", regular, b"\x7fELFfake", 0o755), ("./usr/lib", directory, None, 0o755),
        ("./usr/lib/libx.so.1.0", regular, b"library", 0o644), ("./usr/lib/libx.so.1", symlink, "libx.so.1.0", 0o777),
        ("./usr/share/doc/x/copyright", regular,
         b"License: Expat\nsee /usr/share/common-licenses/{MPL-1.1,GPL-2,LGPL-2.1}' and /usr/share/common-licenses/GPL.\n", 0o644),
        ("./usr/share/pandoc/data/a.txt", regular, b"a", 0o644), ("./usr/share/pandoc/data/b.txt", regular, b"b", 0o644),
    ]
    deb = accepted("正常的 xz 包", lambda: Deb("t", make_deb(good)))
    if deb.kinds != {"d": 4, "f": 5, "l": 1}:  # kinds 连根目录条目「./」也计；entries 里没有它（归一化后是空路径）
        fail(f"自测：条目分类数不对：{deb.kinds}")
    if "" in deb.entries or "usr/bin/tool" not in deb.entries:
        fail("自测：条目路径归一化不对")
    accepted("正常的 gz 包", lambda: Deb("t", make_deb(good, "gz")))
    rejected("zst 压缩（设备上不认）", lambda: Deb("t", make_deb(good, "zst")))
    rejected("debian-binary 不是 2.0", lambda: Deb("t", make_deb(good, debian_binary=b"1.0\n")))
    rejected("绝对路径条目", lambda: Deb("t", make_deb(good + [("/etc/passwd", regular, b"x", 0o644)])))
    rejected(".. 条目", lambda: Deb("t", make_deb(good + [("./usr/../evil", regular, b"x", 0o644)])))
    rejected("盘符路径条目", lambda: Deb("t", make_deb(good + [("C:/evil", regular, b"x", 0o644)])))
    rejected("字符设备", lambda: Deb("t", make_deb(good + [("./dev/c0", tarfile.CHRTYPE, None, 0o644)])))
    rejected("块设备", lambda: Deb("t", make_deb(good + [("./dev/b0", tarfile.BLKTYPE, None, 0o644)])))
    rejected("FIFO", lambda: Deb("t", make_deb(good + [("./dev/f0", tarfile.FIFOTYPE, None, 0o644)])))
    rejected("重名条目", lambda: Deb("t", make_deb(good + [("./usr/bin/../usr/bin/tool", regular, b"x", 0o755)])))
    rejected("不是 ar 归档", lambda: Deb("t", b"PK\x03\x04" + b"\0" * 200))
    rejected("ar 尾部被截", lambda: Deb("t", make_deb(good)[:-3]))
    rejected("ar 尾部多余字节", lambda: Deb("t", make_deb(good) + b"\0"))
    rejected("两个 data.tar 成员", lambda: Deb("t", make_deb(good, extra_members=[("data.tar.gz", gzip.compress(b""))])))
    rejected("BSD 长文件名成员", lambda: Deb("t", b"!<arch>\n" + ar_header("#1/20", b"x" * 20) + ar_header("data.tar.xz", lzma.compress(b""))))
    rejected("读软链当文件", lambda: deb.read("usr/lib/libx.so.1"))
    rejected("读不存在的文件", lambda: deb.read("nope"))
    restore = patched("MAX_TAR_BYTES", 100)
    try:
        rejected("解压超过上限", lambda: Deb("t", make_deb(good)))
    finally:
        restore()
    rejected("不是 ELF", lambda: parse_elf(b"\x7fELF" + b"\0" * 100, "x"))
    rejected("ELF 头截断", lambda: parse_elf(b"\x7fELF\x02\x01\x01", "x"))

    def run(picks, support=None, debs=None):
        return simulate_picks([{"name": "t", "pick": picks}], debs or {"t": deb}, support or set())

    tool = {"exact": "usr/bin/tool", "dest": "bin/tool", "mode": 0o755}
    taken, _per = accepted("正常的 pick", lambda: run([
        tool,
        {"exact": "usr/lib/libx.so.1.0", "dest": "lib/libx.so.1", "mode": 0o755},
        {"exact": "usr/share/doc/x/copyright", "dest": "LICENSES/x_copyright", "mode": 0o644},
        {"subtree": "usr/share/pandoc/data", "exclude": ["b.txt"]},
    ]))
    if sorted(item["dest"] for item in taken) != ["LICENSES/x_copyright", "bin/tool", "lib/libx.so.1", "usr/share/pandoc/data/a.txt"]:
        fail(f"自测：正常 pick 取到的不对：{[item['dest'] for item in taken]}")
    if [item["mode"] for item in taken if item["dest"] == "usr/share/pandoc/data/a.txt"] != [0o644]:
        fail("自测：子树文件的 mode 该按包里的可执行位算成 0644")
    taken, _per = accepted("exact 优先于子树；子树不带 dest 时落回原路径", lambda: run([
        {"exact": "usr/share/pandoc/data/a.txt", "dest": "LICENSES/a", "mode": 0o644},
        {"subtree": DATA_PREFIX},
    ]))
    if sorted(item["dest"] for item in taken) != ["LICENSES/a", "usr/share/pandoc/data/b.txt"]:
        fail(f"自测：exact 优先于子树的结果不对：{[item['dest'] for item in taken]}")
    rejected("exact 指向软链", lambda: run([{"exact": "usr/lib/libx.so.1", "dest": "lib/libx.so.1", "mode": 0o755}]))
    rejected("同一条 exact 写两遍", lambda: run([tool, dict(tool)]))
    rejected("exact 不存在", lambda: run([{"exact": "usr/bin/nope", "dest": "bin/nope", "mode": 0o755}]))
    rejected("既写 exact 又写 subtree", lambda: run([{"exact": "usr/bin/tool", "subtree": "usr", "dest": "bin/tool"}]))
    rejected("子树一个文件都没取到", lambda: run([{"subtree": "usr/share/nothing"}]))
    rejected("子树撞上附件的文件", lambda: run([{"subtree": "usr/share/pandoc/data"}], {"usr/share/pandoc/data/b.txt"}))
    rejected("mode 不是 0755 / 0644", lambda: run([{"exact": "usr/bin/tool", "dest": "bin/tool", "mode": 0o600}]))
    rejected("落盘路径不在允许的前缀下", lambda: run([{"exact": "usr/bin/tool", "dest": "etc/tool", "mode": 0o755}]))
    rejected("落盘路径带 ..", lambda: run([{"exact": "usr/bin/tool", "dest": "bin/../tool", "mode": 0o755}]))
    rejected("exclude 不是字符串", lambda: run([{"subtree": "usr/share/pandoc/data", "exclude": [1]}]))
    rejected("子树规则带 mode", lambda: run([{"subtree": "usr/share/pandoc/data", "mode": 0o644}]))
    rejected("规则既没有 exact 也没有 subtree", lambda: run([{"dest": "bin/tool"}]))
    rejected("两个包写同一个落盘路径", lambda: simulate_picks(
        [{"name": "t", "pick": [tool]}, {"name": "t2", "pick": [tool]}], {"t": deb, "t2": deb}, set()))
    restore = patched("INSTALL_MAX_FILE_BYTES", 4)
    try:
        rejected("单文件超过设备上的上限", lambda: run([tool]))
    finally:
        restore()

    if not (glob_regex("b*.txt").match("b.txt") and not glob_regex("b*.txt").match("c/b.txt")
            and glob_regex("**/x.sty").match("a/b/x.sty") and glob_regex("**/x.sty").match("x.sty")
            and glob_regex("a?c").match("abc") and not glob_regex("a?c").match("ac")):
        fail("自测：glob 语义和 tar.mjs 的 globToRegExp 不一样")
    if common_license_references(good[7][2].decode()) != ["GPL", "GPL-2", "LGPL-2.1", "MPL-1.1"]:
        fail("自测：copyright 里 common-licenses 引用的提取不对")
    if git_blob_sha1(b"") != "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391":
        fail("自测：git blob sha1 算法不对")
    styles = (b'<?xml version="1.0" encoding="UTF-8"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
              b'<w:rPr><w:rFonts w:ascii="A"/><w:rFonts w:eastAsia="X" w:ascii="B"/><w:lang w:eastAsia="en-US"/></w:rPr></w:styles>')
    restore = patched("EXPECTED", dict(EXPECTED, docxEastAsia=1))
    try:
        patched_styles, added = accepted("补东亚字体", lambda: patch_docx_styles(styles))
    finally:
        restore()
    if added != 1 or patched_styles.replace((' w:eastAsia="%s"' % EAST_ASIA_FONT).encode(), b"") != styles \
            or b'<w:lang w:eastAsia="en-US"/>' not in patched_styles or b'<w:rFonts w:ascii="A"/>' in patched_styles:
        fail("自测：补东亚字体的结果不对")
    restore = patched("EXPECTED", dict(EXPECTED, docxEastAsia=1))
    try:
        rejected("styles.xml 不是良构 XML", lambda: patch_docx_styles(b"<w:styles><w:rFonts w:ascii='A'"))
    finally:
        restore()
    # 缓存回退链：ZCODE_PANDOC_CACHE 优先且不拼子目录；ZCODE_DEPS_CACHE 父目录 / 叶子目录两种给法都认；默认 ~/.zcode-android。
    cache_tmp = Path(tempfile.mkdtemp(prefix="pandoc-cache-selftest-"))
    try:
        leaf = cache_tmp / "custom-leaf"
        leaf.mkdir()
        parent = cache_tmp / "deps-root"
        (parent / "pandoc-trixie").mkdir(parents=True)
        leaf_with_deb = cache_tmp / "leaf-named-otherwise"
        leaf_with_deb.mkdir()
        (leaf_with_deb / f"pandoc_{PANDOC_DEBIAN_VERSION}_arm64.deb").write_bytes(b"marker")
        accepted("ZCODE_PANDOC_CACHE 直接当叶子缓存目录", lambda: _expect_path(default_cache({"ZCODE_PANDOC_CACHE": str(leaf), "ZCODE_DEPS_CACHE": str(parent)}), leaf))
        accepted("ZCODE_DEPS_CACHE 父目录回退拼 pandoc-trixie", lambda: _expect_path(default_cache({"ZCODE_DEPS_CACHE": str(parent)}), parent / "pandoc-trixie"))
        accepted("ZCODE_DEPS_CACHE 直接给 pandoc-trixie 叶子目录不重复拼", lambda: _expect_path(default_cache({"ZCODE_DEPS_CACHE": str(parent / "pandoc-trixie")}), parent / "pandoc-trixie"))
        accepted("ZCODE_DEPS_CACHE 目录里有 pandoc 主包 deb 时直接当缓存目录", lambda: _expect_path(default_cache({"ZCODE_DEPS_CACHE": str(leaf_with_deb)}), leaf_with_deb))
        accepted("无环境变量时默认 ~/.zcode-android/deps-cache/pandoc-trixie", lambda: _expect_path(default_cache({}), Path.home() / ".zcode-android" / "deps-cache" / "pandoc-trixie"))
    finally:
        shutil.rmtree(cache_tmp, ignore_errors=True)

    # deb822 / .buildinfo 严格解析：正常段、PGP 尾剥离、重复字段拒绝、非字段垃圾拒绝、非精确版本依赖拒绝。
    sample_binfo = "Format: 1.0\nSource: t\nVersion: 1.0-1\nInstalled-Build-Depends:\n a (= 1.0-1),\n b (= 2:3.0+ds1-2)\n-----BEGIN PGP SIGNATURE-----\nabc\n"
    f = accepted("deb822 带缩进续行与 PGP 尾解析", lambda: parse_deb822_fields(sample_binfo, "selftest"))
    if parse_exact_deps(f["Installed-Build-Depends"], "selftest") != [("a", "1.0-1"), ("b", "2:3.0+ds1-2")]:
        fail("自测：deb822 Installed-Build-Depends 解析结果不对")
    rejected("deb822 重复字段被拒绝", lambda: parse_deb822_fields("A: 1\nA: 2\n", "selftest"))
    rejected("deb822 非字段垃圾行被拒绝", lambda: parse_deb822_fields("A: 1\ngarbage\n", "selftest"))
    rejected("deb822 字段间空行被拒绝", lambda: parse_deb822_fields("A: 1\n\nB: 2\n", "selftest"))
    clearsign = ("-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\nFormat: 3.0 (quilt)\nVersion: 1.0-1\n"
                 "Checksums-Sha256:\n " + "a" * 64 + " 10 t_1.0.orig.tar.gz\n\n-----BEGIN PGP SIGNATURE-----\nxyz\n-----END PGP SIGNATURE-----\n")
    cs = accepted("PGP clearsign 的 .dsc 外壳剥离与解析", lambda: parse_deb822_fields(clearsign, "selftest.dsc"))
    if cs.get("Version") != ["1.0-1"] or parse_checksums_lines(cs["Checksums-Sha256"], "selftest.dsc") != {"t_1.0.orig.tar.gz": ("a" * 64, 10)}:
        fail("自测：clearsign .dsc 解析字段不对")
    rejected("缺签名尾的 clearsign 被拒绝", lambda: parse_deb822_fields(clearsign.split("-----BEGIN PGP SIGNATURE-----")[0], "selftest"))
    rejected("依赖范围版本（>=）不被当精确版本接受", lambda: parse_exact_deps(["a (>= 1.0),"], "selftest"))
    rejected("依赖缺右括号不被接受", lambda: parse_exact_deps(["a (= 1.0"], "selftest"))
    sums = parse_checksums_lines([" " * 1 + "a" * 64 + " 10 pkg_a.deb", "b" * 64 + " 20 pkg_b.deb"], "selftest")
    if sums != {"pkg_a.deb": ("a" * 64, 10), "pkg_b.deb": ("b" * 64, 20)}:
        fail("自测：Checksums-Sha256 解析不对")
    rejected("Checksums-Sha256 非 64 位哈希被拒绝", lambda: parse_checksums_lines(["abc 10 pkg.deb"], "selftest"))
    rejected("Checksums-Sha256 非 3 倍数 token 被拒绝", lambda: parse_checksums_lines(["a" * 64 + " 10"], "selftest"))

    # zcode 模板：从内存里的 default.latex 片段现算，必须带 CJKmainfont 默认 FandolSong-Regular.otf 分支且语法配平。
    fake_default = ("\n".join([
        XE_CJK_OPTIONS_OLD,
        LMODERN_BLOCK,
        XE_CJK_BLOCK_OLD,
        "\\begin{document}\n\\end{document}\n",
    ])).encode("utf-8")
    fake_template = accepted("zcode 模板现算（内存片段）", lambda: derive_zcode_template(fake_default).decode("utf-8"))
    for needle in ("{FandolSong-Regular.otf}", "{FandolHei-Regular.otf}", "{FandolFang-Regular.otf}",
                   "\\PassOptionsToPackage{space}{xeCJK}\n", "\\usepackage{xeCJK}"):
        if needle not in fake_template:
            fail(f"自测：zcode 模板片段里缺 {needle}")
    if "lmodern}" in fake_template or "$if(CJKmainfont)$\n\\PassOptionsToPackage" in fake_template:
        fail("自测：zcode 模板仍留 lmodern 或 xeCJK space 条件块")
    rejected("default.latex 模板块被改得对不上时拒绝", lambda: derive_zcode_template(fake_default.replace(XE_CJK_OPTIONS_OLD.encode(), b"broken")))

    print(f"ok：自测 {count[0]} 项通过（ar / tar 安全解析与 pick 模拟拒绝路径、glob、样式补丁、模板默认值、缓存回退链、deb822/.buildinfo 严格解析、ELF 解析）")
    return 0


def _expect_path(got, want):
    if Path(got) != Path(want):
        fail(f"路径不符：得到 {got}，预期 {want}")
    return got


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="生成外置 Pandoc（Debian 13 trixie 官方包）的包清单 engine/cli/pandoc-packages.mjs 和附件 engine/cli/pandoc-support/")
    parser.add_argument("--repo-root", help="仓库根（默认脚本上级）")
    parser.add_argument("--cache", help=".deb 缓存目录（默认 $ZCODE_PANDOC_CACHE，或 $ZCODE_DEPS_CACHE 下的 pandoc-trixie，或 ~/.zcode-android/deps-cache/pandoc-trixie）")
    parser.add_argument("--sources", help="许可全文的独立来源目录（默认 <repo-root>/sources；缺的官方小文本下载到这里）")
    parser.add_argument("--glibc", help="engine/glibc241 运行库目录，只读（默认 <repo-root>/engine/glibc241；不在时只按内置名单核）")
    parser.add_argument("--readelf", help="llvm-readelf 的路径（交叉核对自写的 ELF 解析用）")
    parser.add_argument("--no-readelf", action="store_true", help="不找 llvm-readelf 交叉核对")
    parser.add_argument("--check", action="store_true", help="只核对、不联网、不写：缓存里的 .deb 和清单一致，产物和现在重新算的一字不差")
    parser.add_argument("--verify-sources", action="store_true", help="联网核每个来源（HEAD / 小请求核状态和字节数），不写产物")
    parser.add_argument("--verify-sources-download", action="store_true", help="配合 --verify-sources：每个地址整个下回来核 sha256")
    parser.add_argument("--self-test", action="store_true", help="自测安全解析和 pick 模拟的拒绝路径（内存里拼假 .deb；不碰缓存、不联网、不写文件）")
    args = parser.parse_args(argv)
    if args.self_test:
        try:
            return self_test()
        except Failure as error:
            print(f"不对：{error}", file=sys.stderr)
            return 1
    root = Path(args.repo_root).expanduser().resolve() if args.repo_root else Path(__file__).resolve().parent.parent
    cache = Path(args.cache).expanduser() if args.cache else default_cache()
    sources_dir = Path(args.sources).expanduser() if args.sources else root / SOURCES_REL
    glibc_dir = Path(args.glibc).expanduser() if args.glibc else root / GLIBC_REL
    try:
        readelf = None if args.no_readelf else find_readelf(args.readelf)
        if args.verify_sources:
            return verify_sources(root, cache, sources_dir, args.verify_sources_download)
        if not args.verify_sources_download:
            VERBOSE[0] = not args.check
            if readelf is None and not args.no_readelf:
                log("没找到 llvm-readelf：ELF 只用自写的解析核（装了 NDK 会自动交叉核对，或用 --readelf 指定）")
            if args.check:
                return check(root, cache, sources_dir, glibc_dir, args.glibc is not None, readelf)
            return run(root, cache, sources_dir, glibc_dir, args.glibc is not None, readelf)
        parser.error("--verify-sources-download 要和 --verify-sources 一起用")
    except Failure as error:
        print(f"不对：{error}", file=sys.stderr)
        return 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
