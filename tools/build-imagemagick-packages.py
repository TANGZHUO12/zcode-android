#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 ImageMagick 7.1.1-43（Debian 13 trixie 官方包，带 HEIC / AVIF 插件、Ghostscript 10.05.1、文泉驿微米黑 / 正黑）的包清单生成器：
# 从 Debian 13 的包索引算闭包（主池 + 安全池取最高版本），算出真正要下的 .deb 和每个包只取哪些文件，生成
# engine/cli/imagemagick-packages.mjs（外层清单 engine/cli/state.mjs 的 imagemagick 条目从它拿 IMAGEMAGICK_PACKAGES）和附件
# engine/cli/imagemagick-support/。
#
#   python3 -I tools/build-imagemagick-packages.py                      生成（默认：ImageMagick 全部模块 + HEIC/AVIF 插件 + Ghostscript + 两个中文字体）
#   python3 -I tools/build-imagemagick-packages.py --check              只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新算的一字不差
#   python3 -I tools/build-imagemagick-packages.py --out PATH           清单写到别处（--check 核对这个文件；附件目录照常写 / 核）
#
# 这一档是 Debian 13（trixie）+ engine/glibc241（glibc 2.41），和 tools/build-php-packages.py 同一套运行库。没有 --suite 开关。
# 调研资料在开发机上，不进仓库（报告、草案、数据、tools）。
#
# 产物（进仓库）有两样：
#   engine/cli/imagemagick-packages.mjs   包清单（外层清单的 imagemagick 条目从它拿 IMAGEMAGICK_PACKAGES）。装的时候安装器
#                                         （engine/cli/install.mjs 的 deb-pick）按它逐包下载、逐包校验、按 pick 只取要的文件；
#   engine/cli/imagemagick-support/       附件（清单条目写 support: "imagemagick-support"，安装器的 copySupport 原样叠进工具目录，
#                                         *.tmpl 去掉后缀并展开 {tool} / {home}）：
#                                         policy.xml（加固）、delegates.xml（只留 gs）、type.xml（字体路径指向工具目录）、
#                                         etc/fonts/fonts.conf（fontconfig）、locale/C.UTF-8/（12 个文件）、SOURCES.txt。
# 两者落到 files/cli/imagemagick/ 下面：
#   bin/magick                           入口（imagemagick-7.q16 包里的 usr/bin/magick-im7.q16，一字节没改，改个名）
#   bin/gs                               Ghostscript 10.05.1 本体（usr/bin/gs）；bin/fc-cache、fc-list、fc-match 是 fontconfig 的小工具
#   lib/<NEEDED 名>                      依赖库里 engine/glibc241 那套没有的，平铺、按加载器找的名字命名（94 个）
#   lib/ImageMagick-7.1.1/modules-Q16/coders/*.so   格式模块（133 个）
#   lib/ImageMagick-7.1.1/modules-Q16/filters/*.so  滤镜模块（1 个）
#   lib/ImageMagick-7.1.1/config-Q16/configure.xml
#   lib/libheif/plugins/*.so             HEIC / AVIF 的编解码插件（7 个：libde265、x265、aomdec、aomenc、dav1d、jpegdec、jpegenc）
#   share/ghostscript/10.05.1/Resource/**  gs 的初始化脚本、各色资源、35 个 PostScript 字体（按软链名落成真文件）、中日韩字符映射（poppler-data）
#   share/ghostscript/10.05.1/lib/**     gs 的设备参数
#   share/ghostscript/10.05.1/iccprofiles/**  gs 的 ICC 配置（libgs-common 包；Debian 里是指向 share/color/icc/ghostscript 的软链，这里落成真目录）
#   share/poppler/**                     poppler-data 的其余数据（cidToUnicode、nameToUnicode、unicodeMap）
#   etc/ghostscript/**                   gs 的 cidfmap.d、fontmap.d
#   etc/ImageMagick-7/*.xml              配置（包里的 policy.xml / delegates.xml / type.xml 不取，换成附件里加固过的那三份）
#   etc/fonts/**                         fontconfig 配置（包里的 fonts.conf 不取，换成附件里的模板展开）
#   share/fonts/**                       DejaVu（core + mono）+ 文泉驿微米黑、正黑
#   share/ImageMagick-7/{english,locale}.xml
#   share/X11/XErrorDB                   来自 libx11-data（libx11 报错信息里要用）
#   LICENSES/<包>_copyright              每个被取到文件的包的 copyright 原文（libgomp1 共用 gcc-14-base 的那一份）
#   LICENSES/<名字>                      copyright 里引用到的 /usr/share/common-licenses/<名字> 全文（取自 base-files）
#   locale/C.UTF-8/                      C.UTF-8 的 locale 数据（附件，12 个文件）
#   SOURCES.txt                          附件的来源说明（含每个包的来源、版本、字节数、sha256、sha1、urls）
# 下载缓存在 ~/.zcode-android/deps-cache/imagemagick-trixie/（环境变量 ZCODE_DEPS_CACHE 可改；下过的、校验值对得上的不重下）。
# 索引缓存在同目录的 index.json（调研抓的 trixie main + trixie-security 合并索引）；没有时按来源顺序拉
# dists/trixie/main/binary-arm64/Packages.xz 和 dists/trixie-security/main/binary-arm64/Packages.xz 到 indexes/ 再合并。
#
# ── 包从哪来、闭包怎么算 ────────────────────────────────────────────────────────────────────────────────────────
# 根包：imagemagick（元包）+ libmagickcore-7.q16-10-extra（扩展模块：svg / pango / exr / djvu / wmf / dot）+ 7 个 libheif 插件
#   （libheif 的插件是运行时 dlopen 的，不出现在依赖关系里，必须显式收）+ ghostscript + fonts-droid-fallback（gs 的
#   CIDFSubst/DroidSansFallback.ttf 软链目标）+ fonts-wqy-microhei + fonts-wqy-zenhei。
# 按索引的 Depends / Pre-Depends 递归解析（含 Provides 虚拟包、版本约束、t64 包名），主池和安全池取版本最高的那一个。
# 依赖里有这些，但由主会话另做的 engine/glibc241/ 那套提供，不进候选、不下载、不落盘：
#   libc6、libgcc-s1、libstdc++6、libatomic1、zlib1g、libexpat1、libzstd1、liblzma5、libbz2-1.0。
# libmvec.so.1：第二套 glibc 2.41 现在还没有它（engine/glibc241/manifest.json 里没有）；写 HEIC 的 libx265.so.215 的 NEEDED 依赖它，
#   由主会话加进第二套运行库。生成器只把它记成「由 glibc241 提供」（写进清单头部 / SOURCES.txt），不取 libc6 的那一份、也不往
#   engine/glibc241/ 放任何东西（只读 manifest.json 并核对里面已有文件的 sha256）。libssl / libcrypto 若 gs 的闭包真要，就照普通库取；
#   这一版的 libgs.so.10 的 NEEDED 里没有它们（cups 走 gnutls），所以 libssl3t64 不在清单里。
#
# ── 怎么算 ───────────────────────────────────────────────────────────────────────────────────────────────────────
# 1. 把候选包（闭包里的 121 个）的文件表读进内存（.deb 是 ar 归档，里面 data.tar.xz 是 tar；只在内存 / 缓存目录里解，
#    不解到磁盘当工具、不执行里面的任何程序）。软链在包内跟到底；包里出现设备节点就整包拒。
# 2. 落盘映射照调研的落盘方案（数据/落盘清单-trixie-extra-gs-fonts.csv 的逐文件清单，842 个文件）：bin、ImageMagick 的
#    coders / filters / config、etc/ImageMagick-7、share/ImageMagick-7、HEIC/AVIF 插件、gs 的资源 / lib / ICC / 字体 / CMap、
#    字体和 fontconfig 配置、XErrorDB；不取文档、man、桌面图标、X11 本地化数据、空壳包、图标主题包、App glibc241 已有的库。
#    （模块目录 coders / filters 里的 .la 要带：libltdl 的构建靠它定位模块，2026-12-18 pad 上查出来的；别处的 .la 不取。）
#    · Ghostscript 的 35 个 PostScript 字体在 Debian 里是 usr/share/ghostscript/10.05.1/Resource/Font/* 指向 fonts-urw-base35
#      的 usr/share/fonts/type1/urw-base35/*.t1 的软链（Resource/CIDFSubst/DroidSansFallback.ttf 指向 fonts-droid-fallback 的
#      DroidSansFallbackFull.ttf）：解包器不落软链，这里按软链的名字把目标字体以真文件落到 Resource/Font/<链接名>、
#      Resource/CIDFSubst/DroidSansFallback.ttf；同一套字体在 fonts-urw-base35 里的另外两份（X11/Type1、opentype）不取。
#    · 中日韩字符映射 poppler-data 的 usr/share/poppler/cMap/** 直接落到 gs 的 Resource/CMap/**（Debian 里 Resource/CMap 是指向
#      /var/lib/ghostscript/CMap 的软链，解包器不落软链）；poppler 其余数据落 share/poppler/**。
#    · 包里的 etc/ImageMagick-7/policy.xml、delegates.xml、type.xml 和 etc/fonts/fonts.conf 不落盘（换成附件里那四份：
#      copySupport 遇到同名文件会报错，原装的那几份既不安全路径也不对）。
# 3. 从 bin/magick、bin/gs、bin/fc-*、133 个 coders、1 个 filter、7 个 heif 插件出发，按 ELF 的 NEEDED 逐层走，落成 lib/<NEEDED 名>；
#    engine/glibc241/ 已有的库名（libc.so.6、libstdc++.so.6、libz.so.1 这些）不再往下找；libmvec.so.1 按上面的特例记成 glibc241 提供。
# 4. 许可：每个被取到文件的包取 usr/share/doc/<包>/copyright -> LICENSES/<包>_copyright；libgomp1 的 doc 目录是指向 gcc-14-base 的
#    软链，共用 LICENSES/gcc-14-base_copyright（gcc-14-base 因此进清单，只取 copyright，+49,444 字节下载）；所有 copyright 里引用到的
#    /usr/share/common-licenses/<名字> 全文从 base-files 取到 LICENSES/<名字>（base-files 因此进清单，只取这些许可全文；
#    旧写法里的 GPL / LGPL 在 trixie 的 base-files 里是软链，指向 GPL-3 / LGPL-3，按真文件落成 GPL-3 / LGPL-3）。
# 5. 附件 engine/cli/imagemagick-support/（见下面「附件」）和产物 engine/cli/imagemagick-packages.mjs 一起产出。
# 6. 出清单之前把装好之后的样子核一遍，有一条不过就不出：
#    · ELF（240 个：5 个 bin + 94 个库 + 133 coders + 1 filter + 7 插件）全部用 NDK 的 llvm-readelf 读（不用自己写的解析器读符号版本）：
#      aarch64；入口的解释器是 /lib/ld-linux-aarch64.so.1；LOAD 段对齐 >= 16384；没有写死的绝对 RPATH / RUNPATH；
#      verneed 里 GLIBC <= 2.41、GLIBCXX <= 3.4.33、CXXABI <= 1.3.15；verneed 记的库和版本在提供方（lib/ 或 glibc241）的 verdef 里都有
#      （libmvec.so.1 由 glibc241 提供，等主会话加进运行库后再上真机验）；每个 ELF 的 NEEDED 都在 lib/ 或 glibc241 里。
#      注：lib/libcap.so.2 自己带一个 /lib/ld-linux-aarch64.so.1 的 INTERP（Debian 的构建如此），作为库加载不受影响，只记录、不拒绝。
#    · pick 规则和 engine/cli/tar.mjs 的 extractDebPick 一个口径模拟一遍：exact 是真文件、一个包里 exact 不重复、subtree 里没有
#      需要落盘的链接（软链解包器跳过，35 个 gs 字体已经按链接名换成了 exact 真文件）、subtree 至少取到一个文件、所有落盘路径互不冲突、
#      都在 bin/ lib/ share/ etc/ LICENSES/ 下面；附件的落盘路径不和 pick 的撞（copySupport 遇到同名文件会报错）。
#    · 模拟出来的落盘文件逐个和调研的落盘方案比（去掉换成附件的 4 个文件后一字不差：842 - 4 = 838 个；lib/ 94 个含在内）。
#    · 模板里的占位符只许是 {tool} / {home}；locale 的 12 个文件逐个和 engine/cli/jdk-support/locale/C.UTF-8/ 的 sha256 一致。
#    · 功能包（取到非 LICENSES 文件的包）必须是 109 个；加 gcc-14-base、base-files 两个许可来源包 = 111 个。
#
# ── 来源 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# 每个包 7 个来源，顺序就是清单里的顺序：阿里云、华为云、清华 TUNA、南大、腾讯云、官方 deb.debian.org，最后 snapshot.debian.org 兜底。
# 主池用 .../debian/ 前缀，安全池用 .../debian-security/ 前缀（安全池的 Filename 是 pool/updates/main/...）。
# snapshot 地址按文件的 SHA1 生成：https://snapshot.debian.org/file/<sha1>/<文件名>；sha1 在生成器里对缓存里的 .deb 现算。
# 为什么要兜底：Debian 13 在安全更新期，被取代的旧包在常规镜像上会 404；snapshot 永久保存历史版本。
# 安装器对一组来源先测速排顺序、同一组只测一次（download.mjs 的 rankUrls 对 urls 数量没有上限，7 个都带上）；每个来源下回来的
# 字节都要按 bytes / sha256 核对。调研实测（2026-12-18，127 个包的闭包，含本清单的 109 个功能包）：阿里云 / 清华 / 南大 / 腾讯云 /
# 官方 127/127；华为云 125/127（imagemagick-7-common、libcups2t64 两个瞬时超时，上一轮 83 个包全通）；snapshot 127/127 全在、字节数全对。
#
# ── 附件 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# engine/cli/imagemagick-support/ 由这个生成器一并产出，装的时候安装器的 copySupport 叠进工具目录（.tmpl 去掉后缀并展开 {tool} / {home}）。
# 全是 0644 的普通文件，没有软链，没有可执行文件：
#   etc/ImageMagick-7/policy.xml.tmpl     加固过的策略：先全禁代理再按名单只放行 gs 的 10 条；关网络取图 / 管道 / MSL / 脚本类模块；
#                                         资源收到手机档（memory 256MiB、map 512MiB、disk 1GiB、64KP、thread 4、time 540）；temporary-path={home}/tmp
#   etc/ImageMagick-7/delegates.xml.tmpl  只留 gs 的 10 条代理，命令写成 {tool}/bin/gs 绝对路径
#   etc/ImageMagick-7/type.xml.tmpl       字体路径指向 {tool}/share/fonts/**（DejaVu、文泉驿）和 {tool}/share/ghostscript/.../Resource/Font/**
#   etc/fonts/fonts.conf.tmpl             fontconfig 配置（<dir>{tool}/share/fonts</dir>、<cachedir>{home}/.cache/fontconfig</cachedir>、字体别名）
#   locale/C.UTF-8/                       12 个文件，原样拷 engine/cli/jdk-support/locale/C.UTF-8/（同一份 Debian 11 libc-bin 数据）
#   SOURCES.txt                           上面各样的来源、每个包的来源 / 版本 / 字节数 / sha256 / sha1 / urls、libmvec.so.1 的说明
#
# ── 换版本 ───────────────────────────────────────────────────────────────────────────────────────────────────────
# 索引和校验值都不钉死在脚本里：重新抓索引（删缓存 index.json 或让它缺失）→ 不带 --check 跑一次，清单里的 file / bytes / sha256 /
# snapshot 地址跟着索引和缓存里的 .deb 变；外层清单的 bytes / installedBytes / sha256 跟着 imagemagick-packages.mjs 的常量改。
import argparse
import datetime
import gzip
import hashlib
import io
import json
import lzma
import os
import posixpath
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache" / "imagemagick-trixie")).expanduser()
OUTPUT = ROOT / "engine" / "cli" / "imagemagick-packages.mjs"
GENERATOR = "tools/build-imagemagick-packages.py"
GLIBC241_DIR = ROOT / "engine" / "glibc241"
GLIBC241_MANIFEST = GLIBC241_DIR / "manifest.json"
SUPPORT_NAME = "imagemagick-support"
SUPPORT_DIR = ROOT / "engine" / "cli" / SUPPORT_NAME
JDK_SUPPORT = ROOT / "engine" / "cli" / "jdk-support"
LOCALE_FILES = 12
LOCALE_REL = "locale/C.UTF-8"

# 来源：顺序就是清单里的顺序。主池六家、安全池六家；最后加 snapshot 兜底（地址按文件 SHA1 生成）。
MAIN_BASES = (
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
    "https://mirror.nju.edu.cn/debian/",
    "https://mirrors.cloud.tencent.com/debian/",
    "https://deb.debian.org/debian/",
)
SECURITY_BASES = (
    "https://mirrors.aliyun.com/debian-security/",
    "https://mirrors.huaweicloud.com/debian-security/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian-security/",
    "https://mirror.nju.edu.cn/debian-security/",
    "https://mirrors.cloud.tencent.com/debian-security/",
    "https://deb.debian.org/debian-security/",
)
POOL_BASES = {"main": MAIN_BASES, "security": SECURITY_BASES}
SNAPSHOT_BASE = "https://snapshot.debian.org/file/"
INDEX_PATHS = {
    "main": "dists/trixie/main/binary-arm64/Packages.xz",
    "security": "dists/trixie-security/main/binary-arm64/Packages.xz",
}
INDEX_CACHE = {"main": "trixie-main-arm64-Packages.xz", "security": "trixie-security-arm64-Packages.xz"}

# 根包（文件头的说明）。libheif 插件是运行时 dlopen 的，不出现在依赖关系里，必须显式收。
HEIF_PLUGINS = (
    "libheif-plugin-libde265",
    "libheif-plugin-x265",
    "libheif-plugin-aomdec",
    "libheif-plugin-aomenc",
    "libheif-plugin-dav1d",
    "libheif-plugin-jpegdec",
    "libheif-plugin-jpegenc",
)
ROOT_PACKAGES = (
    "imagemagick",
    "libmagickcore-7.q16-10-extra",
) + HEIF_PLUGINS + (
    "ghostscript",
    "fonts-droid-fallback",
    "fonts-wqy-microhei",
    "fonts-wqy-zenhei",
)
# 依赖里有这些，但由 engine/glibc241/ 那套提供，不进候选、不下载、不落盘。
GLIBC241_PACKAGES = {
    "libc6": "libc / libm / libdl / libpthread / librt / libresolv / libutil / libnss_files / libnss_dns / libanl / libnsl / 加载器",
    "libgcc-s1": "libgcc_s.so.1",
    "libstdc++6": "libstdc++.so.6",
    "libatomic1": "libatomic.so.1",
    "zlib1g": "libz.so.1",
    "libexpat1": "libexpat.so.1",
    "libzstd1": "libzstd.so.1",
    "liblzma5": "liblzma.so.5",
    "libbz2-1.0": "libbz2.so.1.0",
}
# 安装期 / 打包用的包：闭包里碰到不跟（和调研脚本的 NOT_RUNTIME 一样；base-files 另外作为许可全文来源显式加进来）。
NOT_RUNTIME = {
    "dpkg", "install-info", "debconf", "debconf-2.0", "ucf", "perl", "perl-base", "base-files",
    "adduser", "passwd", "lsb-base", "init-system-helpers", "gcc-10-base", "mount", "util-linux",
    "sysvinit-utils", "coreutils", "bash", "dash",
}
# 第二套 glibc（engine/glibc241）还缺、由主会话补进运行库的那一份；生成器只记录，不取、不急。
GLIBC241_SPECIAL = {
    "libmvec.so.1": "由 glibc241 提供（engine/glibc241 当前 manifest.json 里还没有它；主会话会加进第二套运行库）",
}
# 符号版本上限：prefix -> (版本元组, 显示名)。GLIBC 是 libc6 2.41 的上限；GLIBCXX / CXXABI 是 engine/glibc241/libstdc++.so.6
# （Debian 13 的 libstdc++6 14.2.0-19，GCC 14.2）实测的最高版本。
VERSION_CEILINGS = {
    "GLIBC": ((2, 41), "GLIBC_2.41"),
    "GLIBCXX": ((3, 4, 33), "GLIBCXX_3.4.33"),
    "CXXABI": ((1, 3, 15), "CXXABI_1.3.15"),
}
# 被附件替换掉的包内文件（copySupport 遇到同名文件会报错）：这些不落在 pick 里，由附件提供。
SUPPORT_REPLACED = {
    "etc/ImageMagick-7/policy.xml",
    "etc/ImageMagick-7/delegates.xml",
    "etc/ImageMagick-7/type.xml",
    "etc/fonts/fonts.conf",
}
# 附件里的模板（去掉 .tmpl 后落盘）。
POLICY_TMPL_REL = "etc/ImageMagick-7/policy.xml.tmpl"
DELEGATES_TMPL_REL = "etc/ImageMagick-7/delegates.xml.tmpl"
TYPE_TMPL_REL = "etc/ImageMagick-7/type.xml.tmpl"
FONTS_CONF_TMPL_REL = "etc/fonts/fonts.conf.tmpl"
SOURCES_REL = "SOURCES.txt"
# 自己不带 copyright 的运行库（doc 目录是指向同一个源码包另一个包的软链）：取软链指过去的那一份。
LICENSE_FROM = {"libgomp1": "gcc-14-base"}
LICENSE_EXEMPT = {"base-files"}

DEST_PREFIXES = ("bin/", "lib/", "share/", "etc/", "LICENSES/")
LIB_PREFIXES = ("lib/", "usr/lib/")
ENTRY_IN_DEB = "usr/bin/magick-im7.q16"
GS_IN_DEB = "usr/bin/gs"
INTERP = "/lib/ld-linux-aarch64.so.1"
PAGE_16K = 16 * 1024
LOADER_SONAME = "ld-linux-aarch64.so.1"


def log(text=""):
    print(text, flush=True)


def fail(text):
    raise SystemExit(f"出错：{text}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def sha1(data):
    return hashlib.sha1(data).hexdigest()


def mb(size):
    return f"{size / 1048576:.1f} MB"


# ── Debian 版本号比较（dpkg 的算法；只在按原始索引合并时用）──────────────────────────────────────────────────────

def _order_char(char):
    if char == "":
        return 0
    if char == "~":
        return -1
    if char.isdigit():
        return 0
    if char.isalpha():
        return ord(char)
    return ord(char) + 256


def _verrevcmp(left, right):
    i = j = 0
    while i < len(left) or j < len(right):
        first_diff = 0
        while (i < len(left) and not left[i].isdigit()) or (j < len(right) and not right[j].isdigit()):
            lc = left[i] if i < len(left) else ""
            rc = right[j] if j < len(right) else ""
            ac, bc = _order_char(lc), _order_char(rc)
            if ac != bc:
                return -1 if ac < bc else 1
            if lc != "" and not lc.isdigit():
                i += 1
            if rc != "" and not rc.isdigit():
                j += 1
        while i < len(left) and left[i] == "0":
            i += 1
        while j < len(right) and right[j] == "0":
            j += 1
        while i < len(left) and left[i].isdigit() and j < len(right) and right[j].isdigit():
            if not first_diff:
                first_diff = ord(left[i]) - ord(right[j])
            i += 1
            j += 1
        if i < len(left) and left[i].isdigit():
            return 1
        if j < len(right) and right[j].isdigit():
            return -1
        if first_diff:
            return -1 if first_diff < 0 else 1
    return 0


def _split_version(version):
    epoch, rest = 0, version
    if ":" in version:
        head, tail = version.split(":", 1)
        if head.isdigit():
            epoch = int(head)
            rest = tail
    if "-" in rest:
        upstream, revision = rest.rsplit("-", 1)
    else:
        upstream, revision = rest, ""
    return epoch, upstream, revision


def version_compare(left, right):
    le, lu, lr = _split_version(left)
    re_, ru, rr = _split_version(right)
    if le != re_:
        return -1 if le < re_ else 1
    result = _verrevcmp(lu, ru)
    if result:
        return result
    return _verrevcmp(lr, rr)


def version_satisfies(version, constraint):
    if not constraint:
        return True
    match = re.match(r"^\s*(>=|<=|>>|<<|=|>|<)?\s*(.+?)\s*$", constraint)
    if match is None:
        return True
    operator = match.group(1) or "="
    wanted = match.group(2)
    result = version_compare(version, wanted)
    if operator == "=":
        return result == 0
    if operator in (">=",):
        return result >= 0
    if operator in ("<=",):
        return result <= 0
    if operator in (">>", ">"):
        return result > 0
    if operator in ("<<", "<"):
        return result < 0
    return True


# ── 索引 ────────────────────────────────────────────────────────────────────────────────────────────────────────

def parse_packages(text):
    """Debian Packages 索引的纯文本 -> 每段的字段 dict（续行按原样拼回）。"""
    stanzas = []
    current, key = {}, None
    for line in text.split("\n"):
        if not line.strip():
            if current:
                stanzas.append(current)
                current, key = {}, None
            continue
        if line[0] in " \t" and key is not None:
            current[key] += "\n" + line
        elif ":" in line:
            name, value = line.split(":", 1)
            key = name.strip()
            current[key] = value.strip()
    if current:
        stanzas.append(current)
    return stanzas


def merge_stanzas(main_stanzas, security_stanzas):
    """按包名取「主池和安全池里版本最高的那一个」；同版本两池都有且字节一样时用主池的写法。"""
    merged = {}
    for pool, stanzas in (("main", main_stanzas), ("security", security_stanzas)):
        for stanza in stanzas:
            if stanza.get("Architecture") not in ("arm64", "all"):
                continue
            name = stanza.get("Package")
            if not name or not all(key in stanza for key in ("Version", "Filename", "Size", "SHA256")):
                continue
            info = dict(stanza)
            info["_pool"] = pool
            current = merged.get(name)
            if current is None:
                merged[name] = info
                continue
            order = version_compare(info["Version"], current["Version"])
            if order > 0:
                merged[name] = info
            elif order == 0:
                if info["SHA256"] != current["SHA256"] or int(info["Size"]) != int(current["Size"]):
                    fail(f"{name} 的 {info['Version']} 在主池和安全池里 sha256 / 字节数不一样")
                if current["_pool"] == "security" and pool == "main":
                    merged[name] = info
    return merged


def fetch_raw_index(pool, allow_download):
    """拿到一个池的 Packages.xz 字节（缓存 -> 按来源顺序拉）。--check 只读缓存、不联网。"""
    cache_path = CACHE / "indexes" / INDEX_CACHE[pool]
    if cache_path.is_file():
        return cache_path.read_bytes()
    if not allow_download:
        fail(f"缓存里没有索引 {cache_path}（先不带 --check 跑一次）")
    problems = []
    data = None
    for base in POOL_BASES[pool]:
        url = base + INDEX_PATHS[pool]
        try:
            log(f"  拉索引 {url}")
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-imagemagick-packages"})
            with urllib.request.urlopen(request, timeout=180) as response:
                candidate = response.read()
            text = lzma.decompress(candidate).decode("utf-8", "replace")
            if "Package: " not in text:
                raise ValueError("解出来不像 Packages 索引")
            data = candidate
            log(f"    用 {base}（{len(data)} 字节）")
            break
        except Exception as error:  # noqa: BLE001 —— 换下一家
            problems.append(f"{url}: {error}")
    if data is None:
        fail(f"{pool} 的 Packages.xz 哪家都没拉下来：\n  " + "\n  ".join(problems))
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = cache_path.with_name(f".{cache_path.name}.part-{os.getpid()}")
    temporary.write_bytes(data)
    os.replace(temporary, cache_path)
    return data


def load_index(allow_download):
    """trixie main + trixie-security 合并后的包表 {包名: {version, filename, bytes, sha256, pool, depends, pre_depends, provides}}。
    优先用缓存的 index.json（调研抓的合并索引）；没有时用缓存的 Packages.xz，缺了（且允许联网时）按来源顺序拉。"""
    merged = None
    index_path = CACHE / "index.json"
    if index_path.is_file():
        try:
            merged = json.loads(index_path.read_text(encoding="utf-8"))
        except Exception as error:  # noqa: BLE001
            fail(f"缓存索引 {index_path} 解不开：{error}")
    else:
        stanzas = {}
        for pool in ("main", "security"):
            data = fetch_raw_index(pool, allow_download)
            try:
                text = lzma.decompress(data).decode("utf-8", "replace")
            except Exception as error:  # noqa: BLE001
                fail(f"索引 {INDEX_CACHE[pool]} 解不开：{error}")
            stanzas[pool] = parse_packages(text)
        merged = merge_stanzas(stanzas["main"], stanzas["security"])
    packages = {}
    for name, stanza in merged.items():
        if stanza.get("Architecture") not in ("arm64", "all"):
            continue
        if not all(key in stanza for key in ("Version", "Filename", "Size", "SHA256")):
            continue
        raw_pool = stanza.get("_pool", "main")
        if raw_pool not in ("main", "security", "updates"):
            fail(f"索引里 {name} 的池子 {raw_pool!r} 不认识")
        pool = "security" if raw_pool == "security" else "main"
        filename = stanza["Filename"]
        if not filename.startswith("pool/"):
            fail(f"索引里 {name} 的 Filename 不在 pool/ 下：{filename}")
        packages[name] = {
            "version": stanza["Version"],
            "filename": filename,
            "bytes": int(stanza["Size"]),
            "sha256": stanza["SHA256"],
            "pool": pool,
            "raw_pool": raw_pool,
            "depends": stanza.get("Depends", ""),
            "pre_depends": stanza.get("Pre-Depends", ""),
            "provides": stanza.get("Provides", ""),
        }
    provides = {}
    for name, info in packages.items():
        for item in info["provides"].split(","):
            item = item.strip()
            if not item:
                continue
            match = re.match(r"^([^\s(]+)(?:\s*\(([^)]+)\))?", item)
            if match is None:
                continue
            provides.setdefault(match.group(1), []).append((name, (match.group(2) or "").strip()))
    return packages, provides


# ── 闭包 ───────────────────────────────────────────────────────────────────────────────────────────────────────

def parse_depends(text):
    """Depends / Pre-Depends -> [[(包名, 约束)], ...]（每组是 || 的备选）。"""
    groups = []
    for group in (text or "").split(","):
        group = group.strip()
        if not group:
            continue
        alternatives = []
        for alternative in group.split("|"):
            alternative = alternative.strip()
            match = re.match(r"^([^\s:(]+)(?::[^\s(]+)?(?:\s*\(([^)]+)\))?", alternative)
            if match:
                alternatives.append((match.group(1), (match.group(2) or "").strip()))
        if alternatives:
            groups.append(alternatives)
    return groups


def resolve_package(name, constraint, packages, provides, selected):
    info = packages.get(name)
    if info is not None and version_satisfies(info["version"], constraint):
        return name
    candidates = []
    for provider, provided_version in provides.get(name, []):
        provider_info = packages.get(provider)
        if provider_info is None:
            continue
        if constraint and provided_version:
            if not version_satisfies(provided_version, constraint):
                continue
        elif constraint and not provided_version:
            continue
        candidates.append(provider)
    if not candidates:
        return None
    for provider in sorted(candidates):
        if provider in selected:
            return provider
    return sorted(candidates)[0]


def dependency_closure(targets, packages, provides):
    """从 targets 出发按 Depends / Pre-Depends 走到底（跳过 glibc241 提供的包和安装期包）；返回包集合。"""
    skip = set(GLIBC241_PACKAGES) | NOT_RUNTIME
    seen = set()
    queue = sorted(set(targets))
    while queue:
        name = queue.pop(0)
        if name in seen or name in skip:
            continue
        info = packages.get(name)
        if info is None:
            fail(f"索引里没有包 {name}")
        seen.add(name)
        for group in parse_depends(info["depends"]) + parse_depends(info["pre_depends"]):
            chosen = None
            for dep_name, constraint in group:
                resolved = resolve_package(dep_name, constraint, packages, provides, seen)
                if resolved is not None:
                    chosen = resolved
                    break
            if chosen is None:
                fail(f"{name} 的依赖 {group} 在索引里找不到能用的包")
            if chosen in skip:
                continue
            if chosen not in seen:
                queue.append(chosen)
    return seen


def download_urls(info):
    """一个包的 6 个常规来源（不含 snapshot；snapshot 要用文件的 SHA1，拿到字节后才能拼）。"""
    return [base + info["filename"] for base in POOL_BASES[info["pool"]]]


def package_urls(info, file_sha1):
    filename = info["filename"].rsplit("/", 1)[1]
    return download_urls(info) + [f"{SNAPSHOT_BASE}{file_sha1}/{filename}"]


def download_bytes(url):
    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-imagemagick-packages"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


# ── .deb（ar 归档）─────────────────────────────────────────────────────────────────────────────────────────────

def sanitize_path(raw):
    """归档里的路径：不许绝对路径、空字节、.. 组件；去掉开头的 ./（和 extractDebPick 的 sanitizeEntryPath 一个规矩）。"""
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
        return gzip.decompress(body)
    if member.endswith(".bz2"):
        import bz2
        return bz2.decompress(body)
    fail(f"{name} 的 data.tar 用的是不认识的压缩（{member}）")


def obtain(name, info, allow_download):
    """拿到一个包的字节：缓存 -> 下载（下完存进缓存）。每一步都核字节数和 sha256。--check 不下载，缺了、对不上直接报错。"""
    filename = info["filename"].rsplit("/", 1)[1]
    path = CACHE / filename
    if path.is_file():
        data = path.read_bytes()
        if len(data) == info["bytes"] and sha256(data) == info["sha256"]:
            return data
        if not allow_download:
            fail(f"缓存里的 {path} 和索引对不上（删掉它，再不带 --check 跑一次重新下）")
        log(f"  缓存里的 {filename} 和索引对不上，重新下载")
    elif not allow_download:
        fail(f"缓存里没有 {filename}（{CACHE}）：先不带 --check 跑一次把它下下来")
    problems = []
    for url in download_urls(info):
        try:
            log(f"  下载 {url}")
            data = download_bytes(url)
        except Exception as error:  # noqa: BLE001 —— 换下一个地址，最后一起报
            problems.append(f"{url}: {error}")
            continue
        if len(data) != info["bytes"] or sha256(data) != info["sha256"]:
            problems.append(f"{url}: 下回来的字节和索引对不上（{len(data)} 字节，sha256 {sha256(data)[:16]}）")
            continue
        CACHE.mkdir(parents=True, exist_ok=True)
        temporary = CACHE / f".{filename}.part-{os.getpid()}"
        temporary.write_bytes(data)
        os.replace(temporary, path)
        return data
    fail(f"{name} 没下下来：\n  " + "\n  ".join(problems))


class Deb(object):
    """一个 .deb：包里的文件表（路径 -> 类型 / 链接目标 / 字节数 / 权限）和 ELF 文件的原始字节。只在内存里打开，不解到磁盘。"""

    def __init__(self, name, info, allow_download):
        self.name = name
        self.info = info
        data = obtain(name, info, allow_download)
        self.sha1 = sha1(data)
        self.filename = info["filename"].rsplit("/", 1)[1]
        self.entries = {}
        self.elf_data = {}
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
                elif item.type in (tarfile.CHRTYPE, tarfile.BLKTYPE, tarfile.FIFOTYPE):
                    fail(f"{name} 里有设备节点 / FIFO：{path}（类型 {item.type!r}）——整包拒")
                else:
                    fail(f"{name} 里有解包器不认的条目：{path}（类型 {item.type!r}）")
                self.entries[path] = Entry(kind, item.linkname if kind in ("l", "h") else "", item.size, item.mode)
                if kind == "f" and (".so" in posixpath.basename(path) or path.startswith(("usr/bin/", "usr/sbin/"))):
                    handle = tar.extractfile(item)
                    head = handle.read(4)
                    if head == b"\x7fELF":
                        self.elf_data[path] = head + handle.read()

    def read(self, path):
        """读包里一个普通文件的原字节（缓存里那份校验值已经核过；ELF 用 __init__ 里留下的字节，其它重新在内存里解一次）。"""
        if path in self.elf_data:
            return self.elf_data[path]
        entry = self.entries.get(path)
        if entry is None or entry.kind != "f":
            fail(f"{self.name} 包里没有普通文件 {path}")
        data = obtain(self.name, self.info, False)
        with tarfile.open(fileobj=io.BytesIO(deb_body(data, self.name)), mode="r:") as tar:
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
            entry = self.entries[path]
            target = entry.link
            if "\0" in target:
                return None
            unified = target.replace("\\", "/")
            if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
                return None
            if entry.kind == "h":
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


# ── llvm-readelf（NDK）──────────────────────────────────────────────────────────────────────────────────────────

def find_readelf():
    """NDK 的 llvm-readelf（调研踩过坑：自己写的 ELF 解析器读符号版本不可靠，符号版本一律以它为准）。"""
    fixed = Path.home() / "Library/Android/sdk/ndk/27.2.12479018/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-readelf"
    if fixed.exists():
        return fixed
    candidates = sorted((Path.home() / "Library/Android/sdk/ndk").glob("*/toolchains/llvm/prebuilt/darwin-*/bin/llvm-readelf"))
    if not candidates:
        fail("找不到 NDK 的 llvm-readelf（~/Library/Android/sdk/ndk/27.2.12479018/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-readelf）")
    return candidates[-1]


class ElfInspector(object):
    """用 NDK 的 llvm-readelf 读 ELF：机器、类型、解释器、LOAD 对齐、NEEDED / SONAME / RPATH / RUNPATH、verneed、verdef。
    临时文件只放在缓存目录里，用完就删；绝不执行包里的程序。"""

    def __init__(self):
        self.readelf = find_readelf()
        self.cache = {}
        self.tmpdir = None
        self.counter = 0

    def _directory(self):
        if self.tmpdir is None:
            CACHE.mkdir(parents=True, exist_ok=True)
            self.tmpdir = tempfile.mkdtemp(prefix=".readelf-", dir=str(CACHE))
        return self.tmpdir

    def close(self):
        if self.tmpdir is not None:
            import shutil
            shutil.rmtree(self.tmpdir, ignore_errors=True)
            self.tmpdir = None

    def inspect_bytes(self, data, label):
        if label in self.cache:
            return self.cache[label]
        self.counter += 1
        path = os.path.join(self._directory(), f"{self.counter}.elf")
        try:
            with open(path, "wb") as handle:
                handle.write(data)
            result = subprocess.run(
                [str(self.readelf), "-h", "-l", "-d", "-V", path],
                capture_output=True, text=True,
            )
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass
        if result.returncode != 0:
            fail(f"llvm-readelf 读 {label} 失败（退出码 {result.returncode}）：{result.stderr.strip()[:300]}")
        info = parse_readelf(result.stdout, label)
        self.cache[label] = info
        return info

    def inspect_deb(self, deb, path):
        data = deb.elf_data.get(path)
        if data is None:
            data = deb.read(path)
        return self.inspect_bytes(data, f"{deb.name}:{path}")

    def inspect_path(self, path, label):
        if label in self.cache:
            return self.cache[label]
        result = subprocess.run(
            [str(self.readelf), "-h", "-l", "-d", "-V", str(path)],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            fail(f"llvm-readelf 读 {label} 失败（退出码 {result.returncode}）：{result.stderr.strip()[:300]}")
        info = parse_readelf(result.stdout, label)
        self.cache[label] = info
        return info


def parse_readelf(text, label):
    """解析 `llvm-readelf -h -l -d -V` 的输出。符号版本只从这里来（不自己解析 ELF 的版本结构）。"""
    machine_match = re.search(r"^\s*Machine:\s+(.+?)\s*$", text, re.M)
    type_match = re.search(r"^\s*Type:\s+(.+?)\s*$", text, re.M)
    if machine_match is None or type_match is None:
        fail(f"llvm-readelf 的输出里没有 ELF 头（{label}）")
    needed = re.findall(r"\(NEEDED\)\s+Shared library:\s+\[(.+?)\]", text)
    soname_match = re.search(r"\(SONAME\)\s+Library soname:\s+\[(.+?)\]", text)
    rpath = re.findall(r"\(RPATH\)\s+Library rpath:\s+\[(.+?)\]", text)
    runpath = re.findall(r"\(RUNPATH\)\s+Library runpath:\s+\[(.+?)\]", text)
    interp_match = re.search(r"Requesting program interpreter:\s+([^\]]+)\]", text)
    aligns = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 8 and parts[0] == "LOAD" and parts[-1].startswith("0x"):
            try:
                aligns.append(int(parts[-1], 16))
            except ValueError:
                pass
    verneed = []
    if "Version needs section" in text:
        section = text.split("Version needs section", 1)[1]
        current = None
        for line in section.splitlines():
            match = re.search(r"\bFile:\s+(\S+)\s+Cnt:", line)
            if match:
                current = match.group(1)
                continue
            match = re.search(r"^\s+\S+:\s+Name:\s+(\S+)\s+Flags:", line)
            if match and current is not None:
                verneed.append((current, match.group(1)))
    verdef = set()
    if "Version definition section" in text:
        section = text.split("Version definition section", 1)[1]
        section = section.split("Version needs section", 1)[0]
        for match in re.finditer(r"\bName:\s+(\S+)", section):
            verdef.add(match.group(1))
    return {
        "machine": machine_match.group(1).strip(),
        "type": type_match.group(1).strip(),
        "interp": interp_match.group(1).strip() if interp_match else None,
        "align": min(aligns) if aligns else 0,
        "needed": needed,
        "soname": soname_match.group(1) if soname_match else None,
        "rpath": rpath,
        "runpath": runpath,
        "verneed": verneed,
        "verdef": verdef,
    }
# ── 落盘方案（照调研的落盘清单）──────────────────────────────────────────────────────────────────────────────────

UTILITIES = ("convert", "mogrify", "identify", "compare", "composite", "montage", "conjure", "stream", "magick")
LIBDIR = "usr/lib/aarch64-linux-gnu/"
IM_RE = re.compile(r"^" + re.escape(LIBDIR) + r"ImageMagick-(\d+\.\d+\.\d+)/")
ETC_RE = re.compile(r"^etc/ImageMagick-(\d)/([^/]+)\.xml$")
SHARE_RE = re.compile(r"^usr/share/ImageMagick-(\d)/(english|locale)\.xml$")


def wanted_entry(path, kind):
    """调研落盘方案里一个包内文件对应的（落盘路径, 类别）；不是要取的返回 None。只收普通文件（软链不落盘）。"""
    if kind != "f":
        return None
    base = posixpath.basename(path)
    match = re.match(r"^usr/bin/([a-z]+)-im(\d)\.q16$", path)
    if match and match.group(1) in UTILITIES:
        return "bin/" + match.group(1), "bin"
    match = IM_RE.match(path)
    if match:
        version, rel = match.group(1), path[len(match.group(0)):]
        # 模块目录里 .so 和 .la 都取：libltdl 的构建靠 .la 定位模块（2026-12-18 pad 上查出来的，见 build_functional_rules）。
        if rel.startswith("modules-Q16/coders/") and (base.endswith(".so") or base.endswith(".la")):
            return f"lib/ImageMagick-{version}/modules-Q16/coders/{base}", ("coder" if base.endswith(".so") else "coder-la")
        if rel.startswith("modules-Q16/filters/") and (base.endswith(".so") or base.endswith(".la")):
            return f"lib/ImageMagick-{version}/modules-Q16/filters/{base}", ("filter" if base.endswith(".so") else "filter-la")
        if rel == "config-Q16/configure.xml":
            return f"lib/ImageMagick-{version}/config-Q16/configure.xml", "config"
    match = ETC_RE.match(path)
    if match:
        return f"etc/ImageMagick-{match.group(1)}/{match.group(2)}.xml", "config"
    match = SHARE_RE.match(path)
    if match:
        return f"share/ImageMagick-{match.group(1)}/{match.group(2)}.xml", "share"
    if path == GS_IN_DEB:
        return "bin/gs", "bin"
    if path.startswith("usr/share/color/icc/ghostscript/"):
        # Debian 里 share/ghostscript/10.05.1/iccprofiles 是指向 usr/share/color/icc/ghostscript 的软链；
        # 软链不落盘，直接放到 gs 找默认 ICC 配置的那个位置（2026-12-18 pad 上查出来的：少了它 gs 连默认设备都打不开，
        # setdevice 失败 ->「Unable to open the initial device」）。
        return "share/ghostscript/10.05.1/iccprofiles/" + path[len("usr/share/color/icc/ghostscript/"):], "gs-res"
    if path.startswith(("usr/share/ghostscript/10.05.1/Resource/", "usr/share/ghostscript/10.05.1/lib/",
                        "etc/ghostscript/")):
        return (path[len("usr/"):] if path.startswith("usr/") else path), "gs-res"
    if path.startswith("usr/share/poppler/cMap/"):
        # Debian 里 gs 的 Resource/CMap 是指向 /var/lib/ghostscript/CMap 的软链（内容来自 poppler-data）；
        # 软链不落盘，直接放到 gs 找的那个目录。
        return "share/ghostscript/10.05.1/Resource/CMap/" + path[len("usr/share/poppler/cMap/"):], "gs-res"
    if path.startswith("usr/share/poppler/"):
        return path[len("usr/"):], "gs-res"
    if path == "usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf":
        # gs 里 Resource/CIDFSubst/DroidSansFallback.ttf 是指向它的软链：按链接的名字放真文件。
        return "share/ghostscript/10.05.1/Resource/CIDFSubst/DroidSansFallback.ttf", "gs-res"
    if path.startswith("usr/lib/aarch64-linux-gnu/libheif/plugins/") and base.endswith(".so"):
        return "lib/libheif/plugins/" + base, "heif-plugin"
    # fonts-urw-base35 把同一套字体放了三份（type1、X11/Type1、opentype）：gs 要的 35 个按链接名落成真文件，其余不取。
    if path.startswith(("usr/share/fonts/", "etc/fonts/")) and not path.startswith(
        ("usr/share/fonts/type1/urw-base35/", "usr/share/fonts/X11/", "usr/share/fonts/opentype/urw-base35/")
    ):
        return (path[len("usr/"):] if path.startswith("usr/") else path), "font"
    if path.startswith("usr/bin/fc-") and base in ("fc-cache", "fc-list", "fc-match"):
        return "bin/" + base, "bin"
    if path.startswith("usr/share/icu/"):
        return path[len("usr/"):], "icu"
    if path == "usr/share/X11/XErrorDB":
        return "share/X11/XErrorDB", "x11"
    return None


def resolve_cross_package(target, debs):
    """跨包找一个包内路径（软链目标可能不在软链所在的那个包里）：返回 (包名, Entry)；真文件唯一才算。"""
    found = []
    for pkg in sorted(debs):
        entry = debs[pkg].entries.get(target)
        if entry is not None and entry.kind == "f":
            found.append((pkg, entry))
    if len(found) != 1:
        fail(f"包内路径 {target} 在候选包里找到 {len(found)} 个普通文件（要恰好 1 个）")
    return found[0]


def collect_gs_links(debs):
    """Ghostscript 的 35 个 PostScript 字体 + CIDFSubst 的 Droid 字体：都是软链，解包器不落软链，按链接名把目标放成真文件。"""
    links = []
    for pkg in sorted(debs):
        for path, entry in sorted(debs[pkg].entries.items()):
            if entry.kind != "l":
                continue
            if not path.startswith(("usr/share/ghostscript/10.05.1/Resource/Font/",
                                    "usr/share/ghostscript/10.05.1/Resource/CIDFSubst/")):
                continue
            link = entry.link
            if "\0" in link or link.startswith("/"):
                fail(f"{pkg}:{path} 的软链目标不对：{link!r}")
            target = posixpath.normpath(posixpath.join(posixpath.dirname(path), link.replace("\\", "/")))
            if target == ".." or target.startswith("../"):
                fail(f"{pkg}:{path} 的软链逃出包外：{link!r}")
            target_pkg, target_entry = resolve_cross_package(target, debs)
            dest = "share/ghostscript/10.05.1/Resource/" + path[len("usr/share/ghostscript/10.05.1/Resource/"):]
            category = "gs-font" if "/Font/" in path else "gs-res"
            links.append({
                "link_pkg": pkg, "link_path": path, "target_pkg": target_pkg, "target_path": target,
                "target_size": target_entry.size, "dest": dest, "category": category,
            })
    font_links = [item for item in links if item["category"] == "gs-font"]
    cid_links = [item for item in links if item["category"] == "gs-res"]
    if len(font_links) != 35 or len(cid_links) != 1:
        fail(f"gs 的字体软链数量不对（Font {len(font_links)} 个、CIDFSubst {len(cid_links)} 个；应当 35 + 1）："
             "Debian 包里的链接变了，落盘规则要跟着改")
    if cid_links[0]["dest"] != "share/ghostscript/10.05.1/Resource/CIDFSubst/DroidSansFallback.ttf":
        fail(f"gs 的 CIDFSubst 软链不是 DroidSansFallback.ttf：{cid_links[0]}")
    return sorted(links, key=lambda item: item["dest"])


def expected_functional(debs):
    """调研方案里每个包内普通文件该落到哪里（不含 NEEDED 闭包算出来的 lib/，那部分后面补）。"""
    expected = {}
    for pkg in sorted(debs):
        for path, entry in debs[pkg].entries.items():
            hit = wanted_entry(path, entry.kind)
            if hit is None:
                continue
            dest, category = hit
            record = (pkg, path, entry.size, category)
            if dest in expected and expected[dest] != record:
                fail(f"落盘路径冲突：{dest} 同时来自 {expected[dest][:2]} 和 {record[:2]}")
            expected[dest] = record
    links = collect_gs_links(debs)
    for link in links:
        record = (link["target_pkg"], link["target_path"], link["target_size"], link["category"])
        dest = link["dest"]
        if dest in expected and expected[dest] != record:
            fail(f"落盘路径冲突：{dest}（gs 字体软链和 wanted 映射对不上）")
        expected[dest] = record
    counts = {}
    for _dest, (_pkg, _path, _size, category) in expected.items():
        counts[category] = counts.get(category, 0) + 1
    wanted_counts = {"coder": 133, "coder-la": 133, "filter": 1, "filter-la": 1, "gs-font": 35, "gs-res": 521, "heif-plugin": 7,
                     "bin": 5, "font": 28, "config": 15, "share": 2, "x11": 1}
    if counts != wanted_counts:
        fail(f"调研落盘方案的类别对不上（算出来 {counts}，应当是 {wanted_counts}）：包里的文件变了，规则要跟着改")
    return expected, links


def add_exact(picks, pkg, exact, dest, mode):
    picks.setdefault(pkg, []).append({"exact": exact, "dest": dest, "mode": mode})


def add_subtree(picks, pkg, subtree, dest, exclude=None):
    rule = {"subtree": subtree, "dest": dest}
    if exclude:
        rule["exclude"] = list(exclude)
    picks.setdefault(pkg, []).append(rule)


def build_functional_rules(debs, gs_links):
    """调研落盘方案的 pick 规则：大目录用 subtree（换成附件的四份配置），其余用 exact。
    生成的规则会被 simulate_picks 逐个模拟，并和 expected_functional 逐文件比对，对不上就报错。

    模块目录（coders / filters）里的 .la **必须带**（2026-12-18 pad 上查出来的）：ImageMagick 用 libltdl 的构建靠它定位模块——
    先按「<模块名>.la」在 MAGICK_CODER_MODULE_PATH 里找，再由 libltdl 读出 .la 里的 dlname 去加载真正的 .so
    （MagickCore/module.c 的 TagToCoderModuleName / OpenModule；没有 libltdl 的构建才直接找 .so）。
    调研方案和这个生成器的第一版照「不取 .la 文件」的老规矩把它们排除了，真机上连 PNG 都报 NoDecodeDelegateForThisImageFormat。
    """
    picks = {}

    def need(pkg):
        if pkg not in debs:
            fail(f"候选包里没有 {pkg}")
        return debs[pkg]

    def exact(pkg, src, dest, mode):
        need(pkg)
        entry = debs[pkg].entries.get(src)
        if entry is None or entry.kind != "f":
            fail(f"{pkg} 包里没有普通文件 {src}（落盘规则要跟着改）")
        add_exact(picks, pkg, src, dest, mode)

    add_exact(picks, "imagemagick-7.q16", ENTRY_IN_DEB, "bin/magick", 0o755)
    exact("ghostscript", GS_IN_DEB, "bin/gs", 0o755)
    for tool in ("fc-cache", "fc-list", "fc-match"):
        exact("fontconfig", f"usr/bin/{tool}", f"bin/{tool}", 0o755)
    exact("libx11-data", "usr/share/X11/XErrorDB", "share/X11/XErrorDB", 0o644)

    for pkg, single in (("libmagickcore-7.q16-10", True), ("libmagickcore-7.q16-10-extra", False)):
        need(pkg)
        # 模块目录里的 .la 要带（见函数头的说明）。
        add_subtree(picks, pkg, "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/coders",
                    "lib/ImageMagick-7.1.1/modules-Q16/coders")
        if single:
            add_subtree(picks, pkg, "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/filters",
                        "lib/ImageMagick-7.1.1/modules-Q16/filters")
            exact(pkg, "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/config-Q16/configure.xml",
                  "lib/ImageMagick-7.1.1/config-Q16/configure.xml", 0o644)

    need("imagemagick-7-common")
    add_subtree(picks, "imagemagick-7-common", "etc/ImageMagick-7", "etc/ImageMagick-7",
                ["policy.xml", "delegates.xml", "type.xml"])
    # share/ImageMagick-7 里还有各语言的报错文案（francais.xml 等），只取英文原文和 locale 索引两个文件。
    for name in ("english.xml", "locale.xml"):
        exact("imagemagick-7-common", f"usr/share/ImageMagick-7/{name}", f"share/ImageMagick-7/{name}", 0o644)

    for pkg in HEIF_PLUGINS:
        need(pkg)
        plugins = [path for path, entry in sorted(debs[pkg].entries.items())
                   if entry.kind == "f" and path.startswith("usr/lib/aarch64-linux-gnu/libheif/plugins/") and path.endswith(".so")]
        if len(plugins) != 1:
            fail(f"{pkg} 里 libheif 插件 .so 不是 1 个（{plugins}）")
        exact(pkg, plugins[0], "lib/libheif/plugins/" + posixpath.basename(plugins[0]), 0o755)

    need("libgs10-common")
    add_subtree(picks, "libgs10-common", "usr/share/ghostscript/10.05.1/Resource",
                "share/ghostscript/10.05.1/Resource",
                ["CMap", "CMap/**", "Font", "Font/**", "CIDFSubst", "CIDFSubst/**", "iccprofiles"])
    add_subtree(picks, "libgs10-common", "usr/share/ghostscript/10.05.1/lib", "share/ghostscript/10.05.1/lib")
    need("libgs-common")
    add_subtree(picks, "libgs-common", "usr/share/color/icc/ghostscript", "share/ghostscript/10.05.1/iccprofiles")

    need("poppler-data")
    add_subtree(picks, "poppler-data", "usr/share/poppler/cMap", "share/ghostscript/10.05.1/Resource/CMap")
    add_subtree(picks, "poppler-data", "usr/share/poppler/cidToUnicode", "share/poppler/cidToUnicode")
    add_subtree(picks, "poppler-data", "usr/share/poppler/nameToUnicode", "share/poppler/nameToUnicode")
    add_subtree(picks, "poppler-data", "usr/share/poppler/unicodeMap", "share/poppler/unicodeMap")
    add_subtree(picks, "poppler-data", "etc/ghostscript", "etc/ghostscript")

    need("fontconfig-config")
    add_subtree(picks, "fontconfig-config", "etc/fonts", "etc/fonts", ["fonts.conf"])
    for pkg in ("fonts-dejavu-core", "fonts-dejavu-mono"):
        need(pkg)
        add_subtree(picks, pkg, "usr/share/fonts/truetype/dejavu", "share/fonts/truetype/dejavu")
        add_subtree(picks, pkg, "etc/fonts/conf.avail", "etc/fonts/conf.avail")
    need("fonts-wqy-microhei")
    add_subtree(picks, "fonts-wqy-microhei", "usr/share/fonts/truetype/wqy", "share/fonts/truetype/wqy")
    need("fonts-wqy-zenhei")
    add_subtree(picks, "fonts-wqy-zenhei", "usr/share/fonts/truetype/wqy", "share/fonts/truetype/wqy")
    add_subtree(picks, "fonts-wqy-zenhei", "etc/fonts/conf.avail", "etc/fonts/conf.avail")
    need("fonts-droid-fallback")
    add_subtree(picks, "fonts-droid-fallback", "etc/fonts/conf.avail", "etc/fonts/conf.avail")
    need("fonts-urw-base35")
    add_subtree(picks, "fonts-urw-base35", "etc/ghostscript", "etc/ghostscript")

    for link in gs_links:
        exact(link["target_pkg"], link["target_path"], link["dest"], 0o644)
    return picks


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


def simulate_picks(picks, debs):
    """按 engine/cli/tar.mjs 的 extractDebPick 口径把规则模拟一遍：exact 优先，subtree 跳过链接、按 exclude 过滤。
    返回 (problems, dests, taken)；dests: 落盘路径 -> (包, 包内路径, 字节数)。"""
    problems, dests, owners, taken = [], {}, {}, {}
    for pkg in sorted(picks):
        if pkg not in debs:
            problems.append(f"{pkg} 没有对应的 .deb")
            continue
        deb = debs[pkg]
        exact_rules, subtree_rules = {}, []
        for rule in picks[pkg]:
            if "exact" in rule:
                if "subtree" in rule:
                    problems.append(f"{pkg}: 规则同时有 exact 和 subtree：{rule}")
                    continue
                exact = rule["exact"]
                dest = rule["dest"]
                if not isinstance(dest, str) or not dest.startswith(DEST_PREFIXES) or dest.startswith("/") \
                        or ".." in dest.split("/") or dest.endswith("/"):
                    problems.append(f"{pkg}: 落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下或者写得不对")
                if rule.get("mode") not in (0o755, 0o644):
                    problems.append(f"{pkg}: {dest} 的 mode 应当是 0o755 或 0o644")
                if exact in exact_rules:
                    problems.append(f"{pkg}: 同一条 exact 出现了两次（{exact}）——解包器第二条永远匹配不上，会报缺文件")
                entry = deb.entries.get(exact)
                if entry is None or entry.kind != "f":
                    kind = entry.kind if entry is not None else "不存在"
                    problems.append(f"{pkg}: {exact} 不是包里的真文件（{kind}）——解包器会报缺文件 / 不落链")
                exact_rules[exact] = rule
            elif "subtree" in rule:
                subtree = rule["subtree"]
                dest = rule["dest"]
                if not isinstance(dest, str) or not dest.startswith(DEST_PREFIXES) or dest.startswith("/") \
                        or ".." in dest.split("/") or dest.endswith("/"):
                    problems.append(f"{pkg}: 子树落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下或者写得不对")
                if rule.get("mode"):
                    problems.append(f"{pkg}: 子树规则 {dest} 不该带 mode")
                exclude = rule.get("exclude", [])
                if not isinstance(exclude, list) or not all(isinstance(item, str) and item for item in exclude):
                    problems.append(f"{pkg}: 子树规则 {dest} 的 exclude 写得不对")
                    exclude = []
                subtree_rules.append((rule, [glob_regex(item) for item in exclude], 0))
            else:
                problems.append(f"{pkg}: 规则既没有 exact 也没有 subtree：{rule}")
        files = []
        exact_paths = set(exact_rules)
        for path in sorted(deb.entries):
            entry = deb.entries[path]
            if entry.kind == "d":
                continue
            if entry.kind != "f":
                continue  # 解包器跳过软链 / 硬链（不落盘）
            if path in exact_paths:
                rule = exact_rules[path]
                files.append((rule["dest"], path, entry.size))
                continue
            for index, (rule, excludes, count) in enumerate(subtree_rules):
                if not inside(rule["subtree"], path):
                    continue
                inner = path[len(rule["subtree"]):].lstrip("/")
                if not inner:
                    break
                if any(pattern.match(inner) for pattern in excludes):
                    break
                dest = posixpath.join(rule["dest"], inner)
                if not dest.startswith(DEST_PREFIXES) or ".." in dest.split("/"):
                    problems.append(f"{pkg}: 子树落盘路径 {dest!r} 不在 {' / '.join(DEST_PREFIXES)} 下")
                files.append((dest, path, entry.size))
                subtree_rules[index] = (rule, excludes, count + 1)
                break
        for exact, rule in exact_rules.items():
            if exact not in deb.entries:
                continue
            if not any(path == exact for _dest, path, _size in files):
                problems.append(f"{pkg}: exact {exact} 没有命中（包里的真文件怎么没匹配上？）")
        for rule, _excludes, count in subtree_rules:
            if count == 0:
                problems.append(f"{pkg}: 子树 {rule['subtree']} 一个文件都没取到——解包器会报缺文件")
        for dest, path, size in files:
            if dest in dests:
                problems.append(f"{dest} 被写了两遍（{owners[dest]} 和 {pkg}:{path}）——后写的盖前面的")
            dests[dest] = (pkg, path, size)
            owners[dest] = f"{pkg}:{path}"
        taken[pkg] = files
    return problems, dests, taken


def compare_expected(dests, expected, label):
    """模拟出来的落盘文件 vs 预期：少了的、多出来的、来源不同的都报出来。"""
    problems = []
    for dest in sorted(set(expected) - set(dests)):
        problems.append(f"少了 {dest}（应当是 {expected[dest][0]}:{expected[dest][1]}）")
    for dest in sorted(set(dests) - set(expected)):
        problems.append(f"多了 {dest}（来自 {dests[dest][0]}:{dests[dest][1]}）")
    for dest in sorted(set(dests) & set(expected)):
        want = expected[dest][:3]
        got = dests[dest]
        if want != got:
            problems.append(f"{dest} 来源对不上：算出来 {got[0]}:{got[1]}（{got[2]} 字节），应当是 {want[0]}:{want[1]}（{want[2]} 字节）")
    if problems:
        fail(f"{label} 和调研的落盘方案对不上（{len(problems)} 处）：\n  " + "\n  ".join(problems[:40]))


def load_glibc241(inspector):
    """engine/glibc241/ 的运行库：核对 manifest.json 里每个文件的 sha256，并用 llvm-readelf 读它们的 verdef。
    返回 (manifest, {SONAME: {filename, path, info, verdef}})。只读，不往里面放任何东西。"""
    if not GLIBC241_MANIFEST.is_file():
        fail(f"找不到 {GLIBC241_MANIFEST}（第二套 glibc 2.41 运行库）")
    manifest = json.loads(GLIBC241_MANIFEST.read_text(encoding="utf-8"))
    have = {}
    for filename in sorted(manifest):
        path = GLIBC241_DIR / filename
        if not path.is_file():
            fail(f"{GLIBC241_DIR} 里缺 {filename}（manifest.json 里有它）")
        data = path.read_bytes()
        if sha256(data) != manifest[filename]:
            fail(f"{path} 和 manifest.json 里的 sha256 对不上（被换过？）")
        soname = LOADER_SONAME if filename == "ld-2.41.so" else filename
        info = inspector.inspect_path(path, f"engine/glibc241/{filename}")
        have[soname] = {
            "filename": filename, "path": path, "info": info,
            "verdef": info["verdef"], "sha256": manifest[filename],
        }
    return manifest, have


def close_needed_libs(roots, debs, inspector, glibc_have):
    """从 roots（落盘路径 -> (包, 包内路径)）按 NEEDED 走到底。返回 (libs, missing, glibc_used, special_used, libmvec_users)。"""
    glibc_present = set(glibc_have)
    glibc_special = {name for name in GLIBC241_SPECIAL if name not in glibc_present}
    lib_index = {}
    excluded_prefixes = (
        "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/",
        "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/config-Q16/",
        "usr/lib/aarch64-linux-gnu/libheif/plugins/",
    )
    for pkg in sorted(debs):
        if pkg in ("base-files",):
            continue
        for path, entry in debs[pkg].entries.items():
            if path.startswith(excluded_prefixes):
                continue
            if entry.kind in ("f", "l") and in_lib_dir(path):
                lib_index.setdefault(posixpath.basename(path), []).append((pkg, path))

    def provider(needed, who):
        if needed in glibc_present or needed in glibc_special:
            return ("glibc", needed)
        finals = set()
        for pkg, path in lib_index.get(needed, []):
            real = debs[pkg].resolve(path)
            if real is not None:
                finals.add((pkg, real))
        if not finals:
            # 兜底：包里没有叫这个名字的链接，但 SONAME 是它的真文件（只扫带 ELF 字节的库；不常用）。
            for pkg in sorted(debs):
                if pkg in ("base-files",):
                    continue
                for path, entry in debs[pkg].entries.items():
                    if path.startswith(excluded_prefixes) or entry.kind != "f" or not in_lib_dir(path):
                        continue
                    if path not in debs[pkg].elf_data:
                        continue
                    info = inspector.inspect_deb(debs[pkg], path)
                    if info["soname"] == needed:
                        finals.add((pkg, path))
        if len(finals) > 1:
            fail(f"{needed} 在两个地方都有（{'、'.join(f'{p}:{x}' for p, x in sorted(finals))}），{who} 需要它")
        if not finals:
            return None
        pkg, real = finals.pop()
        return ("package", pkg, real)

    libs = {}
    missing = {}
    glibc_used = {}
    special_used = {}
    libmvec_users = set()
    queue = list(roots)
    while queue:
        pkg, path = queue.pop(0)
        info = inspector.inspect_deb(debs[pkg], path)
        who = posixpath.basename(path)
        for needed in info["needed"]:
            if needed == "libmvec.so.1":
                libmvec_users.add(who)
            where = provider(needed, who)
            if where is None:
                missing.setdefault(needed, set()).add(who)
                continue
            if where[0] == "glibc":
                if needed in glibc_special:
                    special_used.setdefault(needed, set()).add(who)
                else:
                    glibc_used.setdefault(needed, set()).add(who)
                continue
            _kind, lib_pkg, real = where
            key = (lib_pkg, real)
            if key in libs:
                if libs[key]["name"] != needed:
                    fail(f"{lib_pkg}:{real} 同时被当成 {libs[key]['name']} 和 {needed} 用，没法按一个名字落盘")
                libs[key]["via"].add(who)
                continue
            entry = debs[lib_pkg].entries.get(real)
            if entry is None or entry.kind != "f":
                fail(f"{who} 需要的 {needed} 落到了 {lib_pkg}:{real}，可它不是普通文件")
            if real not in debs[lib_pkg].elf_data:
                fail(f"{who} 需要的 {needed} 落到了 {lib_pkg}:{real}，可它不是 ELF")
            libs[key] = {"name": needed, "via": {who}}
            queue.append(key)
    if missing:
        fail("NEEDED 闭包闭不上（清单的包里没有、glibc241 名单里也没有）："
             + "、".join(f"{needed}（{'、'.join(sorted(who))} 要）" for needed, who in sorted(missing.items())))
    if libmvec_users != {"libx265.so.215"}:
        fail(f"libmvec.so.1 的依赖方和预期不一样：{sorted(libmvec_users)}（应当只有 libx265.so.215）")
    for needed, who in special_used.items():
        if needed not in GLIBC241_SPECIAL:
            fail(f"glibc241 里没有的 {needed} 被 {sorted(who)} 需要，生成器里没有它的说明")
    return libs, glibc_used, special_used, glibc_present, glibc_special, libmvec_users


def license_rules(picks, debs, packages, allow_download):
    """每个取到文件的包取 copyright（libgomp1 用 gcc-14-base 的那份）；copyright 引用到的 common-licenses 全文从 base-files 取。
    返回 (copyright_sources, license_texts, aliases, computed)；会往 picks 里加规则。"""
    if "gcc-14-base" not in debs:
        if "gcc-14-base" not in packages:
            fail("索引里没有 gcc-14-base（libgomp1 的 copyright 在它那里）")
        debs["gcc-14-base"] = Deb("gcc-14-base", packages["gcc-14-base"], allow_download)
    if "base-files" not in debs:
        if "base-files" not in packages:
            fail("索引里没有 base-files（common-licenses 全文在它那里）")
        debs["base-files"] = Deb("base-files", packages["base-files"], allow_download)
    functional = sorted(pkg for pkg in picks if pkg not in LICENSE_EXEMPT)
    copyright_sources = {}
    for pkg in functional:
        source = LICENSE_FROM.get(pkg, pkg)
        if pkg in LICENSE_FROM:
            doc_path = f"usr/share/doc/{pkg}"
            entry = debs[pkg].entries.get(doc_path)
            if entry is None or entry.kind != "l":
                fail(f"{pkg} 的 {doc_path} 不是软链（Debian 的打包变了？）：copyright 来源要重新核")
            target = posixpath.normpath(posixpath.join(posixpath.dirname(doc_path), entry.link.replace("\\", "/")))
            if target != f"usr/share/doc/{source}":
                fail(f"{pkg} 的 {doc_path} 指向 {entry.link!r}，不是 {source}")
        if source not in debs:
            if source not in packages:
                fail(f"{pkg} 的 copyright 来源 {source} 不在索引里")
            debs[source] = Deb(source, packages[source], allow_download)
        copyright_path = f"usr/share/doc/{source}/copyright"
        entry = debs[source].entries.get(copyright_path)
        if entry is None or entry.kind != "f":
            fail(f"{pkg} 被取了文件，但 {source} 包里没有普通文件 {copyright_path}：许可全文必须有去处")
        copyright_sources[source] = copyright_path
    for source in sorted(copyright_sources):
        path = copyright_sources[source]
        add_exact(picks, source, path, f"LICENSES/{source}_copyright", 0o644)

    # 从每个 copyright 里找 /usr/share/common-licenses/<名字>；旧名字（GPL / LGPL 等）在 base-files 里是软链，映射到真文件。
    base = debs["base-files"]
    real_common = {posixpath.basename(path): path for path, entry in base.entries.items()
                   if path.startswith("usr/share/common-licenses/") and entry.kind == "f"}
    alias_common = {}
    for path, entry in base.entries.items():
        if path.startswith("usr/share/common-licenses/") and entry.kind == "l":
            real = base.resolve(path)
            if real is None:
                fail(f"base-files 的 {path} 软链跟不到真文件")
            alias_common[posixpath.basename(path)] = posixpath.basename(real)
    refs = {}
    for source, copyright_path in copyright_sources.items():
        text = debs[source].read(copyright_path).decode("utf-8", "replace")
        for raw_name in re.findall(r"/usr/share/common-licenses/([A-Za-z0-9.+_-]+)", text):
            name = raw_name.rstrip(".")
            if name in real_common:
                refs.setdefault(name, set()).add(source)
            elif name in alias_common:
                refs.setdefault(alias_common[name], set()).add(source)
            else:
                fail(f"{source} 的 copyright 引用了 /usr/share/common-licenses/{name}，base-files 里没有")
    aliases = {}
    for path, entry in base.entries.items():
        if path.startswith("usr/share/common-licenses/") and entry.kind == "l":
            name = posixpath.basename(path)
            referenced = []
            for source, copyright_path in copyright_sources.items():
                if re.search(r"/usr/share/common-licenses/" + re.escape(name) + r"(?![A-Za-z0-9_+-])",
                             debs[source].read(copyright_path).decode("utf-8", "replace")):
                    referenced.append(source)
            if referenced:
                aliases[name] = {"target": alias_common[name], "referenced_by": sorted(referenced)}
    texts = []
    for name in sorted(refs):
        path = real_common[name]
        entry = base.entries[path]
        add_exact(picks, "base-files", path, f"LICENSES/{name}", 0o644)
        data = base.read(path)
        texts.append({"name": name, "path": path, "bytes": len(data), "sha256": sha256(data),
                      "referenced_by": sorted(refs[name])})
    return copyright_sources, texts, aliases


def verify_elfs(dests, debs, inspector, glibc_have, special_pending):
    """逐个 ELF：用 llvm-readelf 的结果核机器 / 类型 / 解释器 / 对齐 / RPATH / verneed 上限 / 提供方 verdef。"""
    elves = {}
    for dest, (pkg, path, _size) in sorted(dests.items()):
        if not dest.startswith(("bin/", "lib/")):
            continue
        data = debs[pkg].elf_data.get(path)
        if data is None:
            if dest.endswith(".xml"):
                continue
            raw = debs[pkg].read(path)
            if raw[:4] != b"\x7fELF":
                continue
        info = inspector.inspect_deb(debs[pkg], path)
        elves[dest] = (pkg, path, info)
    problems = []
    if len(elves) != 240:
        problems.append(f"ELF 数量是 {len(elves)}，应当是 240（5 bin + 94 库 + 133 coders + 1 filter + 7 插件）")
    lib_verdef = {}
    for dest, (_pkg, _path, info) in elves.items():
        if dest.startswith("lib/") and "/" not in dest[len("lib/"):]:
            lib_verdef[dest[len("lib/"):]] = info["verdef"]
    highest = {}
    highest_where = {}
    other_versions = {}
    libs_with_interp = []
    unverified = []
    libmvec_needed_by = set()
    rpaths = []
    aligns = []
    for dest, (pkg, path, info) in sorted(elves.items()):
        label = f"{pkg}:{path}（->{dest}）"
        if info["machine"] != "AArch64":
            problems.append(f"{label} 不是 aarch64（Machine={info['machine']}）")
        type_text = info["type"]
        if "DYN" not in type_text and "EXEC" not in type_text:
            problems.append(f"{label} 的 ELF 类型不认识：{type_text}")
        if dest.startswith("bin/"):
            if info["interp"] != INTERP:
                problems.append(f"{label} 的加载器是 {info['interp']!r}，不是 {INTERP}")
        else:
            if "DYN" not in type_text:
                problems.append(f"{label} 是库但 ELF 类型是 {type_text}")
            if info["interp"] is not None:
                libs_with_interp.append(dest)
                if info["interp"] != INTERP:
                    problems.append(f"{label} 带解释器 {info['interp']!r}（不是 {INTERP}）")
        aligns.append(info["align"])
        if info["align"] < PAGE_16K:
            problems.append(f"{label} 的 LOAD 段只按 {info['align']:#x} 对齐，< 16 KB")
        for value in info["rpath"] + info["runpath"]:
            if value.startswith("/"):
                problems.append(f"{label} 有写死的绝对搜索路径：{value}")
            rpaths.append((dest, value))
        for needed in info["needed"]:
            if needed == "libmvec.so.1":
                libmvec_needed_by.add(dest)
            if needed in glibc_have or needed in special_pending:
                continue
            if f"lib/{needed}" not in dests:
                problems.append(f"{label} 需要的 {needed} 既不在 lib/ 里，也不在 glibc241 里")
        for library, version_name in info["verneed"]:
            matched = None
            for prefix in VERSION_CEILINGS:
                if version_name.startswith(prefix + "_"):
                    matched = prefix
                    break
            if matched is not None:
                suffix = version_name.split("_", 1)[1]
                if not re.match(r"^\d+(?:\.\d+)*$", suffix):
                    problems.append(f"{label} 要 {library} 的 {version_name}，不是数字版本，没法比上限")
                else:
                    parsed = tuple(int(part) for part in suffix.split("."))
                    ceiling = VERSION_CEILINGS[matched][0]
                    length = max(len(parsed), len(ceiling))
                    if parsed + (0,) * (length - len(parsed)) > ceiling + (0,) * (length - len(ceiling)):
                        problems.append(f"{label} 要 {library} 的 {version_name}，超过上限 {VERSION_CEILINGS[matched][1]}")
                    current = highest.get(matched)
                    if current is None or parsed + (0,) * (length - len(parsed)) > current[0] + (0,) * (length - len(current[0])):
                        highest[matched] = (parsed, version_name)
                        highest_where[matched] = label
            else:
                prefix = version_name.split("_", 1)[0] if "_" in version_name else version_name
                other_versions.setdefault(prefix, set()).add(version_name)
            if library in lib_verdef:
                if version_name not in lib_verdef[library]:
                    problems.append(f"{label} 要 {library} 的版本 {version_name}，lib/ 里那一份没有")
            elif library in glibc_have:
                if version_name not in glibc_have[library]["verdef"]:
                    problems.append(f"{label} 要 {library} 的版本 {version_name}，glibc241 里那一份没有")
            elif library in special_pending:
                unverified.append((dest, library, version_name))
            else:
                problems.append(f"{label} 的版本需求表的库 {library} 既不在 lib/ 也不在 glibc241 里")
    if problems:
        fail("装好之后的样子核不过：\n  " + "\n  ".join(problems))
    return {
        "elves": elves, "highest": highest, "highest_where": highest_where,
        "other_versions": other_versions, "libs_with_interp": sorted(set(libs_with_interp)),
        "unverified": unverified, "libmvec_needed_by": sorted(libmvec_needed_by),
        "rpaths": rpaths, "aligns": aligns, "min_align": min(aligns) if aligns else 0,
    }


def build_plan(allow_download):
    """算出清单：每个包取什么、各种字节数、没进清单的包、ELF 和 pick 的核对结果。有任何一条硬要求不满足就 fail()。"""
    inspector = ElfInspector()
    try:
        packages, provides = load_index(allow_download)
        candidate_names = dependency_closure(ROOT_PACKAGES, packages, provides)
        log(f"[闭包] 候选包 {len(candidate_names)} 个（根：{'、'.join(ROOT_PACKAGES)}）")
        debs = {}
        for name in sorted(candidate_names):
            if name in GLIBC241_PACKAGES:
                continue
            debs[name] = Deb(name, packages[name], allow_download)
        if "gcc-14-base" not in debs:
            fail("候选闭包里没有 gcc-14-base（libgomp1 的 copyright 在它那里）")
        glibc_manifest, glibc_have = load_glibc241(inspector)
        glibc_present = set(glibc_have)
        glibc_pending_special = sorted(name for name in GLIBC241_SPECIAL if name not in glibc_present)
        if any(name != "libmvec.so.1" for name in glibc_pending_special):
            fail(f"第二套 glibc 2.41 的待补库名单和预期不一样：{glibc_pending_special}（只允许 libmvec.so.1）")
        log(f"[glibc241] manifest {len(glibc_have)} 个库（libmvec.so.1 当前{'在' if 'libmvec.so.1' in glibc_present else '不在'} manifest.json 里）")

        expected, gs_links = expected_functional(debs)
        log(f"[落盘方案] 调研方案 {len(expected)} 个文件（含后面闭包算的 lib/ 之外的；gs 字体软链 {len(gs_links)} 条）")
        picks = build_functional_rules(debs, gs_links)
        problems, dests, taken = simulate_picks(picks, debs)
        if problems:
            fail("pick 规则自己就对不上：\n  " + "\n  ".join(problems))
        expected_filtered = {dest: value for dest, value in expected.items() if dest not in SUPPORT_REPLACED}
        compare_expected(dests, expected_filtered, "功能文件（去掉换成附件的 4 个）")
        log(f"[pick] 功能文件 {len(dests)} 个（976 - 换成附件的 4 个 = 972，其中模块目录的 .la 134 个）")

        # NEEDED 闭包
        # 模块目录里的 .la 是给 libltdl 看的文本描述，不是 ELF：闭包的起点只算 .so。
        root_dests = {dest: (pkg, path) for dest, (pkg, path, _size) in sorted(dests.items())
                      if not dest.endswith(".la")
                      and (dest.startswith("bin/") or dest.startswith("lib/ImageMagick-7.1.1/modules-Q16/")
                           or dest.startswith("lib/libheif/plugins/"))}
        if len(root_dests) != 146:
            fail(f"NEEDED 闭包的起点应当是 146 个（5 bin + 133 coders + 1 filter + 7 插件），算出来 {len(root_dests)}")
        libs, glibc_used, special_used, _glibc_present, _glibc_special, libmvec_users = close_needed_libs(
            list(root_dests.values()), debs, inspector, glibc_have)
        if len(libs) != 94:
            fail(f"依赖库应当是 94 个，算出来 {len(libs)} 个")
        log(f"[闭包] NEEDED 依赖库 {len(libs)} 个（libmvec.so.1 由 glibc241 提供，被 {'、'.join(sorted(libmvec_users))} 需要）")
        for (pkg, real), info in sorted(libs.items(), key=lambda item: (item[1]["name"], item[0][0], item[0][1])):
            add_exact(picks, pkg, real, f"lib/{info['name']}", 0o755)
            entry = debs[pkg].entries[real]
            dest = f"lib/{info['name']}"
            if dest in expected_filtered:
                fail(f"{dest} 和功能文件撞名了")
            expected_filtered[dest] = (pkg, real, entry.size, "lib")
        problems, dests, taken = simulate_picks(picks, debs)
        if problems:
            fail("加了依赖库之后的 pick 规则对不上：\n  " + "\n  ".join(problems))
        compare_expected(dests, expected_filtered, "功能文件 + 依赖库")
        # 838 = 调研方案 744 个功能文件 + 94 个依赖库；另加模块目录里的 134 个 .la（133 coders + 1 filter，libltdl 靠它们定位模块）。
        la_count = sum(1 for dest in dests if dest.endswith(".la"))
        if len(dests) != 838 + 134 or la_count != 134:
            fail(f"功能文件 + 依赖库应当是 838 + 134（.la）个，算出来 {len(dests)} 个（其中 .la {la_count} 个）")

        # 许可
        copyright_sources, license_texts, license_aliases = license_rules(picks, debs, packages, allow_download)
        expected_all = dict(expected_filtered)
        for source, copyright_path in sorted(copyright_sources.items()):
            dest = f"LICENSES/{source}_copyright"
            entry = debs[source].entries[copyright_path]
            expected_all[dest] = (source, copyright_path, entry.size, "license")
        for item in license_texts:
            dest = f"LICENSES/{item['name']}"
            entry = debs["base-files"].entries[item["path"]]
            expected_all[dest] = ("base-files", item["path"], entry.size, "license")
        problems, dests, taken = simulate_picks(picks, debs)
        if problems:
            fail("加了许可文件之后的 pick 规则对不上：\n  " + "\n  ".join(problems))
        compare_expected(dests, expected_all, "功能文件 + 依赖库 + 许可")
        functional_packages = sorted(pkg for pkg in picks if pkg not in LICENSE_EXEMPT and pkg != "base-files")
        functional_only = sorted(pkg for pkg in functional_packages if any(
            not rule["dest"].startswith("LICENSES/") for rule in picks[pkg]))
        if len(functional_only) != 109:
            fail(f"功能包应当是 109 个，算出来 {len(functional_only)} 个")
        if set(picks) - set(functional_only) != {"gcc-14-base", "base-files"}:
            fail(f"许可来源包和预期不一样：{sorted(set(picks) - set(functional_only))}")

        unused = sorted(set(candidate_names) - set(picks) - set(GLIBC241_PACKAGES))
        support = build_support(picks, dests, debs, packages, glibc_have, license_texts, license_aliases,
                                copyright_sources, unused)
        for rel in sorted(support["files"]):
            if rel in dests:
                fail(f"附件 {SUPPORT_NAME}/{rel} 和 pick 要落的同一个文件撞了（{dests[rel][0]}:{dests[rel][1]}）：copySupport 会报错")

        elf_stats = verify_elfs(dests, debs, inspector, glibc_have, set(glibc_pending_special))
        if elf_stats["libmvec_needed_by"] != ["lib/libx265.so.215"]:
            fail(f"libmvec.so.1 的依赖方和预期不一样：{elf_stats['libmvec_needed_by']}")

        names = sorted(picks)
        extracted_bytes = sum(size for files in taken.values() for _dest, _path, size in files)
        extracted_files = sum(len(files) for files in taken.values())
        support_bytes = sum(len(data) for data in support["files"].values())
        numbers = {
            "download": sum(packages[name]["bytes"] for name in names),
            "installed": extracted_bytes + support_bytes,
            "files": extracted_files + len(support["files"]),
            "extracted": extracted_bytes,
            "extracted_files": extracted_files,
            "support": support_bytes,
            "support_files": len(support["files"]),
        }
        return {
            "packages": names, "all_packages": {name: packages[name] for name in names},
            "picks": picks, "taken": taken, "dests": dests, "libs": libs,
            "glibc_have": glibc_have, "glibc_present": sorted(glibc_present),
            "glibc_pending_special": glibc_pending_special, "glibc_used": glibc_used,
            "special_used": special_used, "libmvec_users": sorted(libmvec_users),
            "elf_stats": elf_stats, "unused": unused, "functional_only": functional_only,
            "copyright_sources": copyright_sources, "license_texts": license_texts,
            "license_aliases": license_aliases, "support": support, "numbers": numbers,
            "debs": debs, "packages_index": packages,
        }
    finally:
        inspector.close()
# ── 附件（engine/cli/imagemagick-support/）────────────────────────────────────────────────────────────────────

POLICY_TMPL = """<?xml version="1.0" encoding="UTF-8"?>
<!--
  外置 ImageMagick 7.1.1 + Ghostscript 10.05（都是 Debian 13 官方包）给手机用的策略文件——调研建议稿，没有上过真机。
  放进附件目录 engine/cli/imagemagick-support/etc/ImageMagick-7/policy.xml.tmpl，安装器展开 {tool} / {home}；
  原装包里那份 policy.xml 不落盘（和 Octave 的 PKG_ADD 一个做法）。
  Debian 原装的那份是给台式机的：内存 1 GiB、映射 2 GiB、2.56 亿像素、磁盘 2 GiB，还留着 67 条代理命令（gs / curl -k / ffmpeg …）。
  下面每一组上面写了为什么；具体的数值（内存、宽高、线程）都是起步值，等真机量过再调。
  用户定的：护栏（原生护栏和它的规则）不动——加固只落在这个文件里。
  带上 Ghostscript（为了读 PDF / PS）时，「不调任何外部程序」那一组要换成「先全禁、再按名单放行 gs 的几条」，
  而且 7.1.1 是不是这个语义（后条盖前条）要真机验；附件里还要有一份把 gs 写成绝对路径（{tool}/bin/gs）的 delegates.xml。
-->
<policymap>
  <!-- ── 资源：按手机收紧 ─────────────────────────────────────────────── -->
  <policy domain="resource" name="temporary-path" value="{home}/tmp"/>
  <policy domain="resource" name="memory" value="256MiB"/>
  <policy domain="resource" name="map" value="512MiB"/>
  <policy domain="resource" name="disk" value="1GiB"/>
  <policy domain="resource" name="width" value="64KP"/>
  <policy domain="resource" name="height" value="64KP"/>
  <policy domain="resource" name="thread" value="4"/>
  <policy domain="resource" name="time" value="540"/>
  <!-- ── 外部程序：只放行 Ghostscript（读 PDF / PS / EPS），其余一律不调 ─────────────────── -->
  <!-- 先全禁，再只放行 Ghostscript。匹配规则（2026-12-18 读 7.1.1-43 的 MagickCore/policy.c、delegate.c 核实的，pad 上验过）：
       策略里的模式去匹配「代理命令的第一个词」，也就是要执行的那个程序的完整路径；同一个域里后一条匹配上的盖前一条。
       所以放行要写 gs 的绝对路径（{tool} 在安装时展开），不是代理的 decode/encode 标签——调研草稿里按标签写，pad 上读 PDF 报 NotAuthorized。
       附件 delegates.xml 里 10 条代理的命令都以 {tool}/bin/gs 开头，都落在这一条上；原装的其余 57 条代理（curl、ffmpeg、display、lpr……）都落在「全禁」上。 -->
  <policy domain="delegate" rights="none" pattern="*"/>
  <policy domain="delegate" rights="all" pattern="{tool}/bin/gs"/>
  <!-- ── 不从网络取、不走管道、不跑脚本、不开窗口、不打印 ──────────────── -->
  <policy domain="pipe" rights="none" pattern="*"/>
  <policy domain="coder" rights="none" pattern="{URL,HTTP,HTTPS,FTP,FTPS,MSL,EPHEMERAL,FD,SHOW,WIN,PRINT,CLIPBOARD,SCREENSHOT,X,VIDEO,DOT,HTML,XTRN}"/>
  <!-- PS / EPS / PDF 由 Ghostscript 读和写，不在这里禁；PCL / XPS 要的别的程序没带，照旧禁 -->
  <policy domain="coder" rights="none" pattern="{PCL,XPS}"/>
  <policy domain="path" rights="none" pattern="@*"/>
</policymap>
"""

DELEGATES_TMPL = """<?xml version="1.0" encoding="UTF-8"?>
<!--
  外置 ImageMagick 7.1.1 的代理命令表——调研建议稿，没有上过真机。
  放进附件目录 engine/cli/imagemagick-support/etc/ImageMagick-7/delegates.xml.tmpl，安装器展开 {tool}。
  只留 Ghostscript 的这几条（读 PDF / PS / EPS、互相转换），并把命令里的 gs 写成绝对路径：工具的 PATH 里只有 /system/bin 和
  /system/xbin，裸写 gs 找不到。其余 57 条（curl、ffmpeg、rsvg-convert、libreoffice、display、lpr、xdg-open …）一条不留，
  由 policy.xml 里「先全禁、再按名单放行」兜住库里编着的那份默认代理表。
  ImageMagick（glibc）→ /system/bin/sh → gs（glibc）：护栏的 plan_exec 会把 glibc 程序转交给 CLI 启动器（guard.c 1503–1547 行），不用改护栏。
  待真机验：附件里这份的同名条目能不能盖掉库里编着的那份默认代理表。
-->
<delegatemap>
  <delegate decode="eps" encode="pdf" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 &apos;-sDEVICE=pdfwrite&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="eps" encode="ps" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=ps2write&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="pdf" encode="eps" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=eps2write&apos; &apos;-sPDFPassword=%a&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="pdf" encode="ps" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=ps2write&apos; &apos;-sPDFPassword=%a&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="ps:alpha" stealth="True" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=pngalpha&apos; -dTextAlphaBits=%u -dGraphicsAlphaBits=%u &apos;-r%s&apos; %s &apos;-sOutputFile=%s&apos; &apos;-f%s&apos; &apos;-f%s&apos;"/>
  <delegate decode="ps:cmyk" stealth="True" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=pamcmyk32&apos; -dTextAlphaBits=%u -dGraphicsAlphaBits=%u &apos;-r%s&apos; %s &apos;-sOutputFile=%s&apos; &apos;-f%s&apos; &apos;-f%s&apos;"/>
  <delegate decode="ps:color" stealth="True" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=png16m&apos; -dTextAlphaBits=%u -dGraphicsAlphaBits=%u &apos;-r%s&apos; %s &apos;-sOutputFile=%s&apos; &apos;-f%s&apos; &apos;-f%s&apos;"/>
  <delegate decode="ps" encode="eps" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=eps2write&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="ps" encode="pdf" mode="bi" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=pdfwrite&apos; &apos;-sOutputFile=%o&apos; &apos;-f%i&apos;"/>
  <delegate decode="ps:mono" stealth="True" command="&apos;{tool}/bin/gs&apos; -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -dMaxBitmap=500000000 -dAlignToPixels=0 -dGridFitTT=2 &apos;-sDEVICE=pbmraw&apos; -dTextAlphaBits=%u -dGraphicsAlphaBits=%u &apos;-r%s&apos; %s &apos;-sOutputFile=%s&apos; &apos;-f%s&apos; &apos;-f%s&apos;"/>
</delegatemap>
"""

FONTS_CONF_TMPL = """<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<!--
  外置 ImageMagick 的 fontconfig 配置。装 ImageMagick 的时候由安装器从这个模板生成 etc/fonts/fonts.conf：{tool} 换成工具目录、
  {home} 换成工具的家（engine/cli/install.mjs 的 copySupport）。

  - 启动器设 FONTCONFIG_PATH=<工具>/etc/fonts，libfontconfig 就读这里的 fonts.conf（它只认 FONTCONFIG_PATH / FONTCONFIG_FILE
    两个环境变量，不读别的）。
  - <dir> 只能写绝对路径：fontconfig 的 <dir> 只认原样的路径和 prefix="xdg"，相对路径按进程的当前工作目录算，所以用模板。
  - 不 include 别的文件：Debian 的 fontconfig-config 的 conf.d 里都是指向 /usr/share/fontconfig 的软链（解包器不落软链），
    需要的规则都在这一个文件里（和 engine/cli/r-support/etc/fonts/fonts.conf.tmpl 同一套写法）。
  - 规则是顺序执行的：先把常用字体名接到通用字族上（下面第一段），再给通用字族排先后（第二段）。
  -->
<fontconfig>
  <!-- 字体目录：dejavu/（拉丁）、wqy/（文泉驿微米黑、文泉驿正黑）都在这下面，fontconfig 会递归扫 -->
  <dir>{tool}/share/fonts</dir>

  <!-- 字体缓存放工具的家（工具目录对 ImageMagick 自己是只读的）；建不出来只是每次启动多扫一遍字体，不影响出图 -->
  <cachedir>{home}/.cache/fontconfig</cachedir>

  <!-- 第一段：字体名 → 通用字族 -->
  <alias binding="same"><family>Helvetica</family><accept><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>Arial</family><accept><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>Times</family><accept><family>serif</family></accept></alias>
  <alias binding="same"><family>Times New Roman</family><accept><family>serif</family></accept></alias>
  <alias binding="same"><family>Courier</family><accept><family>monospace</family></accept></alias>
  <!-- 中文脚本里常写的几个名字（手机上没有这些字体）：黑体类的接到文泉驿微米黑，宋体类的接到文泉驿正黑，再往后是通用字族 -->
  <alias binding="same"><family>SimHei</family><accept><family>WenQuanYi Micro Hei</family><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>黑体</family><accept><family>WenQuanYi Micro Hei</family><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>Microsoft YaHei</family><accept><family>WenQuanYi Micro Hei</family><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>微软雅黑</family><accept><family>WenQuanYi Micro Hei</family><family>sans-serif</family></accept></alias>
  <alias binding="same"><family>SimSun</family><accept><family>WenQuanYi Zen Hei</family><family>serif</family></accept></alias>
  <alias binding="same"><family>宋体</family><accept><family>WenQuanYi Zen Hei</family><family>serif</family></accept></alias>

  <!-- 第二段：通用字族的先后。拉丁字母用 DejaVu；中文先找文泉驿微米黑，它没有的字（扩展 A、扩展 B–F 的一部分、若干符号）
       再找文泉驿正黑。 -->
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family><family>WenQuanYi Micro Hei</family><family>WenQuanYi Zen Hei</family></prefer></alias>
  <alias><family>serif</family><prefer><family>DejaVu Serif</family><family>WenQuanYi Micro Hei</family><family>WenQuanYi Zen Hei</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family><family>WenQuanYi Micro Hei Mono</family><family>WenQuanYi Zen Hei Mono</family></prefer></alias>

  <!-- 直接点名中文字体时，它没有的字还能落回通用字族（default = 只在没别的字族时接在最后） -->
  <alias><family>WenQuanYi Micro Hei</family><default><family>sans-serif</family></default></alias>
  <alias><family>WenQuanYi Micro Hei Mono</family><default><family>monospace</family></default></alias>
  <alias><family>WenQuanYi Zen Hei</family><default><family>sans-serif</family></default></alias>
  <alias><family>WenQuanYi Zen Hei Mono</family><default><family>monospace</family></default></alias>

  <!-- 第三段：单个字体的渲染设置（照 Debian 给这两个字体包写的 fontconfig 片段，etc/fonts/conf.avail/65-wqy-microhei.conf、
       25-wqy-zenhei.conf）。文泉驿正黑的小字号点阵（Zen Hei Sharp 那个字面带内嵌点阵）在出图里会发糊，关掉，只用轮廓 -->
  <match target="font">
    <test name="family"><string>WenQuanYi Micro Hei</string></test>
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
  </match>
  <match target="font">
    <test name="family"><string>WenQuanYi Micro Hei Mono</string></test>
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
  </match>
  <match target="font">
    <test name="family"><string>WenQuanYi Zen Hei</string></test>
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="hinting" mode="assign"><bool>true</bool></edit>
    <edit name="hintstyle" mode="assign"><const>hintnone</const></edit>
    <edit name="autohint" mode="assign"><bool>false</bool></edit>
    <edit name="embeddedbitmap" mode="assign"><bool>false</bool></edit>
  </match>
  <match target="font">
    <test name="family"><string>WenQuanYi Zen Hei Mono</string></test>
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="hinting" mode="assign"><bool>true</bool></edit>
    <edit name="hintstyle" mode="assign"><const>hintnone</const></edit>
    <edit name="autohint" mode="assign"><bool>false</bool></edit>
    <edit name="embeddedbitmap" mode="assign"><bool>false</bool></edit>
  </match>
  <match target="font">
    <test name="family"><string>WenQuanYi Zen Hei Sharp</string></test>
    <edit name="embeddedbitmap" mode="assign"><bool>false</bool></edit>
  </match>
</fontconfig>
"""

DEJAVU_FACES = {
    "DejaVuSans.ttf": ("DejaVu-Sans", "DejaVu Sans", "400", "normal"),
    "DejaVuSans-Bold.ttf": ("DejaVu-Sans-Bold", "DejaVu Sans", "700", "normal"),
    "DejaVuSerif.ttf": ("DejaVu-Serif", "DejaVu Serif", "400", "normal"),
    "DejaVuSerif-Bold.ttf": ("DejaVu-Serif-Bold", "DejaVu Serif", "700", "normal"),
    "DejaVuSansMono.ttf": ("DejaVu-Sans-Mono", "DejaVu Sans Mono", "400", "normal"),
    "DejaVuSansMono-Bold.ttf": ("DejaVu-Sans-Mono-Bold", "DejaVu Sans Mono", "700", "normal"),
    "DejaVuSansMono-Oblique.ttf": ("DejaVu-Sans-Mono-Oblique", "DejaVu Sans Mono", "400", "oblique"),
    "DejaVuSansMono-BoldOblique.ttf": ("DejaVu-Sans-Mono-BoldOblique", "DejaVu Sans Mono", "700", "oblique"),
}
WQY_FACES = (
    ("WenQuanYi-Micro-Hei", "WenQuanYi Micro Hei", "400", "normal", "share/fonts/truetype/wqy/wqy-microhei.ttc"),
    ("WenQuanYi-Zen-Hei", "WenQuanYi Zen Hei", "400", "normal", "share/fonts/truetype/wqy/wqy-zenhei.ttc"),
)


def build_type_xml(dests):
    """type.xml：字体路径全部指向 {tool} 工具目录（DejaVu 8 个 ttf、文泉驿 2 个 ttc、gs 的 35 个 Type1 字体）。"""
    entries = []
    for dest in sorted(dests):
        if not dest.startswith("share/fonts/"):
            continue
        base = posixpath.basename(dest)
        if base in DEJAVU_FACES:
            name, family, weight, style = DEJAVU_FACES[base]
            entries.append((name, name.replace("-", " "), family, "DejaVu", weight, style, "truetype", dest))
        elif dest.endswith("wqy-microhei.ttc"):
            name, family, weight, style, _ = WQY_FACES[0]
            entries.append((name, family, family, "WenQuanYi", weight, style, "truetype", dest))
        elif dest.endswith("wqy-zenhei.ttc"):
            name, family, weight, style, _ = WQY_FACES[1]
            entries.append((name, family, family, "WenQuanYi", weight, style, "truetype", dest))
    dejavu_dests = {dest for dest in dests if dest.startswith("share/fonts/truetype/dejavu/")}
    if len(dejavu_dests) != 8:
        fail(f"DejaVu 字体应当是 8 个，算出来 {len(dejavu_dests)} 个：{sorted(dejavu_dests)}")
    for name, _family, _weight, _style, dest in WQY_FACES:
        if dest not in dests:
            fail(f"type.xml 要的字体 {dest} 不在 pick 里")
    gs_fonts = sorted(dest for dest in dests if dest.startswith("share/ghostscript/10.05.1/Resource/Font/"))
    if len(gs_fonts) != 35:
        fail(f"gs 的 PostScript 字体应当是 35 个，算出来 {len(gs_fonts)} 个")
    for dest in gs_fonts:
        name = posixpath.basename(dest)
        weight = "700" if "Bold" in name or "Demi" in name else "400"
        style = "italic" if "Italic" in name or "Oblique" in name else "normal"
        entries.append((name, name, name, "URW", weight, style, "type1", dest))
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<!DOCTYPE typemap [",
        "  <!ELEMENT typemap (type)+>",
        "  <!ATTLIST typemap xmlns CDATA #FIXED ''>",
        "  <!ELEMENT type EMPTY>",
        "  <!ATTLIST type xmlns CDATA #FIXED '' encoding NMTOKEN #IMPLIED",
        "    family CDATA #REQUIRED format NMTOKEN #REQUIRED foundry NMTOKEN #REQUIRED",
        "    fullname CDATA #REQUIRED glyphs CDATA #REQUIRED metrics CDATA #REQUIRED",
        "    name NMTOKEN #REQUIRED stretch NMTOKEN #REQUIRED style NMTOKEN #REQUIRED",
        "    version CDATA #IMPLIED weight CDATA #REQUIRED>",
        "]>",
        "<!--",
        "  外置 ImageMagick 7.1.1 的字体表（附件 etc/ImageMagick-7/type.xml.tmpl，安装器把 {tool} 换成工具目录）。",
        "  路径都指向工具目录里的字体：DejaVu（share/fonts/truetype/dejavu/）、文泉驿微米黑 / 正黑（share/fonts/truetype/wqy/）、",
        "  gs 的 35 个 PostScript 字体（share/ghostscript/10.05.1/Resource/Font/）。原装包里那份 type.xml 不落盘。",
        "-->",
        "<typemap>",
    ]
    for name, fullname, family, foundry, weight, style, fmt, dest in entries:
        lines.append(
            f'  <type name="{name}" fullname="{fullname}" family="{family}" foundry="{foundry}" '
            f'weight="{weight}" style="{style}" stretch="normal" format="{fmt}" glyphs="{{tool}}/{dest}"/>'
        )
    lines += ["</typemap>", ""]
    return "\n".join(lines)


# policy.xml 里的三处 ImageMagick 花括号模式（是 XML 属性值，不是模板占位符；copySupport 只替换 {tool} / {home}）。
POLICY_BRACE_VALUES = {
    "{ps:alpha,ps:cmyk,ps:color,ps:mono,eps:pdf,eps:ps,pdf:eps,pdf:ps,ps:eps,ps:pdf,pdf,eps,ps}",
    "{URL,HTTP,HTTPS,FTP,FTPS,MSL,EPHEMERAL,FD,SHOW,WIN,PRINT,CLIPBOARD,SCREENSHOT,X,VIDEO,DOT,HTML,XTRN}",
    "{PCL,XPS}",
}


def template_problems(text, label):
    """模板里的占位符只许是 {tool} 和 {home}（copySupport 只认识这两个；policy.xml 里另外三处是 XML 属性里的模式值，
    不是占位符），也不许有落单的花括号。"""
    found = re.findall(r"\{[^{}]*\}", text)
    allowed = {"{tool}", "{home}"} | (POLICY_BRACE_VALUES if label == POLICY_TMPL_REL else set())
    bad = sorted({token for token in found if token not in allowed})
    if bad:
        return f"{label} 里有不认识的占位符：" + "、".join(bad)
    stripped = text
    for token in allowed:
        stripped = stripped.replace(token, "")
    if "{" in stripped or "}" in stripped:
        return f"{label} 里有落单的花括号（不是 {{tool}} / {{home}}）"
    return None


def support_sources_text(plan, support):
    """附件 SOURCES.txt：每个支持文件的 sha256、附件的来源、每个包的来源 / 版本 / 字节数 / sha256 / sha1 / urls。"""
    files = support["files"]
    template_lines = []
    for rel, why in (
        (POLICY_TMPL_REL, "加固过的策略（照调研草案；本项目的文件）"),
        (DELEGATES_TMPL_REL, "只留 gs 的 10 条代理，命令写成 {tool}/bin/gs（照调研草案；本项目的文件）"),
        (TYPE_TMPL_REL, "字体表：DejaVu、文泉驿、gs 的 35 个 Type1 字体，路径都指向 {tool} 工具目录（生成器产出）"),
        (FONTS_CONF_TMPL_REL, "fontconfig 配置：{tool}/share/fonts、{home}/.cache/fontconfig、字体别名（照 r-support 的写法）"),
    ):
        data = files[rel]
        template_lines.append(f"  {rel}   {len(data)} 字节   sha256 {sha256(data)}\n    {why}")
    locale_lines = "\n".join(
        f"    {item['sha256']}  {LOCALE_REL}/{item['rel']}  ({item['bytes']} 字节)" for item in support["locale"]
    )
    package_lines = []
    for name in plan["packages"]:
        info = plan["all_packages"][name]
        deb = plan["debs"][name]
        urls = package_urls(info, deb.sha1)
        package_lines.append(
            f"  {name}  {info['version']}  [{info['pool']}]  {info['bytes']} 字节  sha256 {info['sha256']}  sha1 {deb.sha1}\n"
            f"    file: {info['filename']}\n"
            + "".join(f"    url:  {url}\n" for url in urls)
        )
    aliases = plan["license_aliases"]
    alias_text = "、".join(f"{name} -> {value['target']}（{len(value['referenced_by'])} 个包引用）"
                           for name, value in sorted(aliases.items())) or "（无）"
    license_lines = "\n".join(
        f"  LICENSES/{item['name']}   {item['bytes']} 字节  sha256 {item['sha256']}  ← base-files：{item['path']}"
        for item in plan["license_texts"]
    )
    copyright_lines = "\n".join(
        f"  LICENSES/{source}_copyright  ← {source}：{path}"
        for source, path in sorted(plan["copyright_sources"].items())
    )
    unpicked = "、".join(plan["unused"]) or "（无）"
    special = "、".join(plan["glibc_pending_special"]) or "（无）"
    if plan.get("libmvec_present"):
        libmvec_text = (
            "libmvec.so.1：由 glibc241 提供（engine/glibc241/ 里已经有 libmvec.so.1 了——主会话已加进第二套运行库；生成器不取 libc6 的这份、\n"
            "  也不往 engine/glibc241 放任何文件）。写 HEIC 的 libx265.so.215 的 NEEDED 和 verneed 要它（GLIBC_2.39 / GLIBC_2.38），\n"
            "  生成器已按 glibc241 的 verdef 核过。"
        )
    else:
        libmvec_text = (
            "libmvec.so.1：由 glibc241 提供（engine/glibc241 当前 manifest.json 里还没有它；主会话会加进第二套运行库。生成器不取 libc6 的这份、\n"
            "  也不往 engine/glibc241 放任何文件）。写 HEIC 的 libx265.so.215 的 NEEDED 和 verneed 要它（GLIBC_2.39 / GLIBC_2.38）；\n"
            "  等主会话把它加进第二套运行库后，真机再验。"
        )
    return f"""外置 ImageMagick 7.1.1（「设置 → CLI」里的「ImageMagick（外置）」，清单名 imagemagick，files/cli/imagemagick/）自带的附件，
随引擎包带；装 ImageMagick 时由安装器（engine/cli/install.mjs 的 copySupport）叠进 files/cli/imagemagick/ 下同样相对的位置
（*.tmpl 去掉后缀并展开 {{tool}} / {{home}}；其余原样拷）。
由 tools/build-imagemagick-packages.py 生成（和 engine/cli/imagemagick-packages.mjs 同一个生成器），不要手改：
python3 -I tools/build-imagemagick-packages.py --check 会逐字节核。

模板（装的时候 {{tool}} 换成工具目录、{{home}} 换成工具的家）：
{chr(10).join(template_lines)}

{LOCALE_REL}/  （{len(support['locale'])} 个文件，共 {sum(item['bytes'] for item in support['locale'])} 字节）
  glibc 的 C.UTF-8 locale 数据，从 engine/cli/jdk-support/{LOCALE_REL}/ 逐字节拷过来的（来源和理由见那边的 SOURCES.txt：
  Debian 11 libc-bin 2.31-13+deb11u11，LGPL-2.1-or-later；不另处下载、不重编）。每个文件的 sha256（和 jdk-support 里的完全一样）：
{locale_lines}

包（Debian 13 trixie arm64；主池 / 安全池索引里最高的那个；每个包 7 个来源 = 阿里云、华为云、清华、南大、腾讯云、官方 deb.debian.org、
snapshot.debian.org 兜底；snapshot 的地址是 https://snapshot.debian.org/file/<文件的 SHA1>/<文件名>，这里的 sha1 就是对缓存里的 .deb 现算的）：
{''.join(package_lines)}
依赖闭包里没有取到文件、因而没进清单的包（不下也不落盘）：{unpicked}。
由 engine/glibc241/ 那套提供、不在清单里的包：{'、'.join(sorted(GLIBC241_PACKAGES))}。
{libmvec_text}
待补的 glibc241 库：{special}。

ghostscript 的落盘说明：
  · Resource/Font/ 下的 35 个 PostScript 字体在 Debian 包里是指向 fonts-urw-base35 的 usr/share/fonts/type1/urw-base35/*.t1 的软链，
    解包器不落软链：清单按软链的名字把目标字体作为真文件落到 share/ghostscript/10.05.1/Resource/Font/<链接名>；
    fonts-urw-base35 的另外两份拷贝（X11/Type1、opentype）不取。
  · Resource/CIDFSubst/DroidSansFallback.ttf 是指向 fonts-droid-fallback 的 usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf 的
    软链：按链接名放成真文件；fonts-droid-fallback 的 usr/share/fonts/truetype/droid/ 不再单独落盘。
  · Resource/CMap 在 Debian 里是指向 /var/lib/ghostscript/CMap 的软链：poppler-data 的 usr/share/poppler/cMap/** 直接落到
    share/ghostscript/10.05.1/Resource/CMap/**；poppler 其余数据落 share/poppler/**。
  · 包里原装的 etc/ImageMagick-7/policy.xml、delegates.xml、type.xml 和 etc/fonts/fonts.conf 不取，换成附件里的四份模板展开；
    copySupport 遇到同名文件会报错。

许可证（进工具目录的 LICENSES/，不是附件目录）：
  每个被取到文件的包的 usr/share/doc/<包>/copyright 落到 LICENSES/<包>_copyright；libgomp1 的 doc 目录是指向 gcc-14-base 的软链，
  共用 gcc-14-base 的那一份（gcc-14-base 因此进清单，只取 copyright）。copyright 里引用到的 /usr/share/common-licenses/<名字> 全文
  从 base-files 取到 LICENSES/<名字>（base-files 因此进清单，只取这些许可全文）：
{license_lines}
  旧名字（base-files 里是软链，指向真文件）：{alias_text}。
  各 copyright 原文：
{copyright_lines}

调研实测的来源情况（2026-12-18，127 个包的闭包，含本清单的 109 个功能包）：
  阿里云 / 清华 TUNA / 南大 / 腾讯云 / 官方 deb.debian.org：127/127 全 200 且字节数一致；
  华为云：125/127（imagemagick-7-common、libcups2t64 两个瞬时超时；上一轮 83 个包全通）；
  snapshot.debian.org：127/127 全在且字节数一致。
  gcc-14-base 在上面这 127 个里；base-files 是新增的许可全文来源包（不在 127 个里），同样按 7 个来源写。
"""


def build_support(picks, dests, debs, packages, glibc_have, license_texts, license_aliases, copyright_sources, unused):
    """生成附件 engine/cli/imagemagick-support/ 的全部内容：四份模板、C.UTF-8 的 locale 数据、SOURCES.txt。"""
    type_xml = build_type_xml(dests)
    templates = {
        POLICY_TMPL_REL: POLICY_TMPL.encode("utf-8"),
        DELEGATES_TMPL_REL: DELEGATES_TMPL.encode("utf-8"),
        TYPE_TMPL_REL: type_xml.encode("utf-8"),
        FONTS_CONF_TMPL_REL: FONTS_CONF_TMPL.encode("utf-8"),
    }
    for rel, data in templates.items():
        problem = template_problems(data.decode("utf-8"), rel)
        if problem:
            fail(problem)
    locale_dir = JDK_SUPPORT / LOCALE_REL
    sources_text = JDK_SUPPORT / "SOURCES.txt"
    if not locale_dir.is_dir() or not sources_text.is_file():
        fail(f"找不到 {locale_dir}（外置 JDK 的附件）：C.UTF-8 的 locale 数据从那里原样拷")
    documented = {name: digest for digest, name in
                  re.findall(r"^\s+([0-9a-f]{64})\s+(\S+)\s*$", sources_text.read_text(encoding="utf-8"), re.M)}
    files = dict(templates)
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
    # 先把 files 放进 plan 传给来源说明（SOURCES.txt 里要写四份模板和 locale 的 sha256；它自己不算自己的哈希）。
    placeholder_plan = {
        "packages": sorted(picks),
        "all_packages": {name: packages[name] for name in sorted(picks)},
        "debs": {name: debs[name] for name in sorted(picks)},
        "license_texts": license_texts,
        "license_aliases": license_aliases,
        "copyright_sources": copyright_sources,
        "unused": list(unused),
        "glibc_pending_special": sorted(name for name in GLIBC241_SPECIAL if name not in glibc_have),
        "libmvec_present": "libmvec.so.1" in glibc_have,
    }
    support_so_far = {"files": files, "locale": locale}
    sources = support_sources_text(placeholder_plan, support_so_far).encode("utf-8")
    files[SOURCES_REL] = sources
    return {"files": files, "locale": locale, "templates": {rel: data for rel, data in templates.items()}}


def support_problems(files):
    """附件目录和现在生成的内容比。返回不对的地方（空 = 一字不差）。"""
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
    """把附件写进 engine/cli/imagemagick-support/：已经一字不差、权限也对的文件不动，其余的逐个原子替换。"""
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


# ── 出清单 ─────────────────────────────────────────────────────────────────────────────────────────────────────

def fingerprint(names, all_packages):
    """整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来再算一次 sha256（和 R / Octave / PHP 同一个算法）。"""
    return sha256("".join(
        f"{all_packages[name]['filename']} {all_packages[name]['sha256']}\n" for name in names
    ).encode("utf-8"))


def render_rule(rule):
    if "exact" in rule:
        return "{ exact: %s, dest: %s, mode: 0o%o }" % (
            json.dumps(rule["exact"]), json.dumps(rule["dest"]), rule["mode"],
        )
    text = "{ subtree: %s, dest: %s" % (json.dumps(rule["subtree"]), json.dumps(rule["dest"]))
    if rule.get("exclude"):
        text += ", exclude: [%s]" % ", ".join(json.dumps(pattern) for pattern in rule["exclude"])
    return text + " }"


def render(plan, date):
    names = plan["packages"]
    all_packages = plan["all_packages"]
    support = plan["support"]
    numbers = dict(plan["numbers"])
    numbers["fingerprint"] = fingerprint(names, all_packages)
    elf_stats = plan["elf_stats"]
    lines = []
    w = lines.append
    w(f"// 外置 ImageMagick 7.1.1（Debian 13 trixie 官方包）的包清单：Debian 13 arm64 main / trixie-security 里的 {len(names)} 个 .deb，"
      "装的时候在设备上")
    w("// 逐包下载、校验、只取要的文件（和 curl / R / Octave / PHP 同一个装法，archive: \"deb-pick\"）。不自己托管，不用任何私有桶。")
    w("//")
    w(f"// 由 {GENERATOR} 生成（{date}），不要手改：要改规矩改生成器，再重新生成。本文件是生成物。")
    w(f"//   生成：python3 -I {GENERATOR}")
    w(f"//   核对：python3 -I {GENERATOR} --check")
    w("//")
    w("// 这一档：Debian 13（trixie）+ engine/glibc241（glibc 2.41）；功能包 109 个（ImageMagick 7.1.1 + 全部模块 + HEIC/AVIF 插件 +")
    w("//   Ghostscript 10.05.1 + 文泉驿微米黑 / 正黑），另有 2 个许可来源包：gcc-14-base（libgomp1 的 copyright）、base-files（通用许可全文）。")
    w("//")
    w("// 用法：state.mjs 的 imagemagick 条目写 archive: \"deb-pick\"、packages: IMAGEMAGICK_PACKAGES；bytes / installedBytes / sha256")
    w("// 用下面导出的常量（IMAGEMAGICK_INSTALLED_FILES 也导出，给摘要 / 测试用）。")
    w("// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。")
    w("// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径（exact / subtree；软链一律不落盘）：")
    w("//   { exact: \"包内路径\", dest: \"工具目录里的相对路径\", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字")
    w("//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。")
    w("//   { subtree: \"包内前缀\", dest, exclude?: [glob…] }          取子树里的普通文件；exclude 按子树内相对路径比。")
    w("// 入口：bin/magick 是 imagemagick-7.q16 包里的 usr/bin/magick-im7.q16（改个名，一字节没改）；bin/gs 是 ghostscript 的 usr/bin/gs；")
    w("// 另有 fontconfig 的 bin/fc-cache / fc-list / fc-match。Debian 里 convert / identify / mogrify / composite / montage / compare /")
    w("// conjure / stream 都是指向 magick 的软链，解包器不落软链，所以清单条目用 programs 把这 8 个做成映射入口（magick convert … 这种")
    w("// 写法 ImageMagick 7 认）：convert、identify、mogrify、composite、montage、compare、conjure、stream。")
    w("// 来源：每个包 7 个，按这个顺序写（同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：")
    for base in MAIN_BASES:
        w(f"//   主池   {base}")
    for base in SECURITY_BASES:
        w(f"//   安全池 {base}")
    w("//   兜底   https://snapshot.debian.org/file/<文件 SHA1>/<文件名>（SHA1 对缓存里的 .deb 现算；旧包被常规镜像撤掉时用）")
    w("//   版本取「主池和安全池索引里最高的那一个」；落在主池的包用主池六家拼 URL，落在安全池的用安全池六家拼 URL。")
    w("//   安装器测速换源按 urls 逐个试（download.mjs 的 rankUrls 对来源数量没有上限，7 个都带上）。")
    w("//")
    w("// 装好之后的布局（files/cli/imagemagick/）：")
    w("//   bin/magick                                      入口（imagemagick-7.q16 的 usr/bin/magick-im7.q16）")
    w("//   bin/gs                                          Ghostscript 10.05.1（ghostscript 的 usr/bin/gs）")
    w("//   bin/fc-cache、fc-list、fc-match                 fontconfig 的小工具")
    w("//   lib/<NEEDED 名>                                 {} 个依赖库平铺（engine/glibc241 已有的不收；libmvec.so.1 由 glibc241 提供）".format(len(plan["libs"])))
    w("//   lib/ImageMagick-7.1.1/modules-Q16/coders/*.so   格式模块（133 个）")
    w("//   lib/ImageMagick-7.1.1/modules-Q16/filters/*.so  滤镜模块（1 个）")
    w("//   lib/ImageMagick-7.1.1/config-Q16/configure.xml")
    w("//   lib/libheif/plugins/*.so                        HEIC / AVIF 的编解码插件（7 个）")
    w("//   share/ghostscript/10.05.1/Resource/**           gs 的初始化脚本、各色资源、35 个 PostScript 字体（按软链名落成真文件）、")
    w("//                                                   poppler-data 的中日韩字符映射（Resource/CMap/**）")
    w("//   share/ghostscript/10.05.1/lib/**                gs 的设备参数")
    w("//   share/color/icc/ghostscript/**、share/poppler/**、etc/ghostscript/**  gs 的 ICC / poppler 其余数据 / gs 的 cidfmap.d、fontmap.d")
    w("//   etc/ImageMagick-7/*.xml                         配置（包里的 policy.xml / delegates.xml / type.xml 不取，换成附件里的三份）")
    w("//   etc/fonts/**                                    fontconfig 配置（包里的 fonts.conf 不取，换成附件里的模板展开）")
    w("//   share/fonts/**                                  DejaVu（core + mono）+ 文泉驿微米黑、正黑")
    w("//   share/ImageMagick-7/{english,locale}.xml、share/X11/XErrorDB")
    w("//   LICENSES/<包>_copyright                         每个被取到文件的包的 copyright 原文（109 个；libgomp1 共用 gcc-14-base 的那一份）")
    w("//   LICENSES/<名字>                                 copyright 里引用到的 common-licenses 全文（base-files，12 个）")
    w("//   locale/C.UTF-8/                                 C.UTF-8 的 locale 数据（附件，12 个文件）")
    w("//   SOURCES.txt                                     附件的来源说明（含每个包的来源 / 版本 / 字节数 / sha256 / sha1 / urls）")
    w("//")
    w("// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：")
    w(f"//   包数 {len(names)}：功能包 109 个（从 bin/magick、bin/gs、bin/fc-*、133 个 coders、1 个 filter、7 个 heif 插件按 NEEDED 逐层算闭包，")
    w("//     真正被取到文件的才在清单里；libheif 插件是运行时 dlopen 的，显式当根包；另加 gcc-14-base、base-files 两个许可来源包）。")
    w("//     调研推演是 109 个包（842 个文件 / 148,953,967 字节）：那版没算 LICENSES（109 个 copyright + 12 个 common-licenses）和附件里的")
    w("//     locale / 四份模板，也没把换成附件的 4 个包内配置文件减掉；下载字节多出 gcc-14-base + base-files 两个包。")
    w(f"//   IMAGEMAGICK_DOWNLOAD_BYTES = {numbers['download']}    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。")
    w(f"//   IMAGEMAGICK_INSTALLED_BYTES = {numbers['installed']}    = 从包里取的 {numbers['extracted']} + 附件的 {numbers['support']}：")
    w("//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/imagemagick-support/ 里全部文件的字节数（装的时候都落进工具目录）。")
    w(f"//   IMAGEMAGICK_INSTALLED_FILES = {numbers['files']}    = 从包里取的 {numbers['extracted_files']} 个 + 附件的 {numbers['support_files']} 个。")
    w(f"//   IMAGEMAGICK_PACKAGES_SHA256 = {numbers['fingerprint']}")
    w("//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave / PHP 同一个算法；")
    w("//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。")
    w("//")
    if "libmvec.so.1" in plan["glibc_have"]:
        w("// libmvec.so.1：由 glibc241 提供（engine/glibc241/ 里已经有 libmvec.so.1 了——主会话已加进第二套运行库；生成器不取 libc6 的这份、")
        w("//   也不往 engine/glibc241 放任何文件）。写 HEIC 的 libx265.so.215 需要它（NEEDED 和 verneed 的 GLIBC_2.39 / GLIBC_2.38 都指向它，已核过）。")
    else:
        w("// libmvec.so.1：由 glibc241 提供（engine/glibc241 当前 manifest.json 里还没有它；主会话会加进第二套运行库；生成器不取 libc6 的这份、")
        w("//   也不往 engine/glibc241 放任何文件）。写 HEIC 的 libx265.so.215 需要它（NEEDED 和 verneed 的 GLIBC_2.39 / GLIBC_2.38 都指向它）。")
    w("//   除它之外没有别的待补库：engine/glibc241 已有的 {} 个库照旧由它提供；libssl / libcrypto 这一版的 gs 闭包没用到（cups 走 gnutls）。".format(len(plan["glibc_present"])))
    w("//")
    w("// Ghostscript / 字体的落盘：Resource/Font 的 35 个字体和 Resource/CIDFSubst/DroidSansFallback.ttf 在包里都是软链，")
    w("//   按链接名把目标（fonts-urw-base35 的 type1/*.t1、fonts-droid-fallback 的 DroidSansFallbackFull.ttf）落成真文件；")
    w("//   poppler-data 的 cMap/** 直接落到 Resource/CMap/**（Debian 里那个目录是指向 /var/lib/ghostscript/CMap 的软链）；")
    w("//   同一套 urw 字体在 fonts-urw-base35 里的另外两份拷贝（X11/Type1、opentype）不取。")
    w("//")
    w("// 附件 engine/cli/imagemagick-support/（也是这个生成器产出的；清单条目写 support: \"imagemagick-support\"，安装器的 copySupport")
    w(f"//   把它原样叠进工具目录，{numbers['support_files']} 个文件、{numbers['support']} 字节，都算在上面的装好字节数里）：")
    w(f"//   {POLICY_TMPL_REL}   加固过的策略（先全禁代理再按名单只放行 gs 的 10 条；关网络取图 / 管道 / MSL / 脚本类模块；资源收到手机档）")
    w(f"//   {DELEGATES_TMPL_REL}   只留 gs 的 10 条代理，命令写成 {{tool}}/bin/gs")
    w(f"//   {TYPE_TMPL_REL}   字体表：DejaVu、文泉驿、gs 的 35 个 Type1 字体，路径都指向 {{tool}} 工具目录")
    w(f"//   {FONTS_CONF_TMPL_REL}   fontconfig 配置（{{tool}}/share/fonts、{{home}}/.cache/fontconfig、字体别名）")
    w(f"//   {LOCALE_REL}/   12 个文件（和 engine/cli/jdk-support/{LOCALE_REL}/ 逐字节相同）")
    w(f"//   {SOURCES_REL}   上面各样和每个包的来源说明")
    w("//")
    highest = elf_stats["highest"]
    version_bits = [f"{prefix} 最高要 {highest[prefix][1]}" for prefix in ("GLIBC", "GLIBCXX", "CXXABI") if prefix in highest]
    w(f"// ELF {len(elf_stats['elves'])} 个（5 bin + {len(plan['libs'])} 库 + 133 coders + 1 filter + 7 插件），都用 NDK 的 llvm-readelf 读过：")
    w("//   全是 aarch64；入口解释器是 /lib/ld-linux-aarch64.so.1；LOAD 段对齐最小 {}（都 >= 16384）；没有写死的绝对 RPATH / RUNPATH。".format(hex(elf_stats["min_align"])))
    if version_bits:
        w("//   符号版本需求上限 GLIBC_2.41 / GLIBCXX_3.4.33 / CXXABI_1.3.15；" + "；".join(version_bits) + "（都核过；verneed 记的库版本在提供方 verdef 里都有")
        if "libmvec.so.1" in plan["glibc_have"]:
            w("//   ——含 libmvec.so.1 的 GLIBC_2.38 / GLIBC_2.39，glibc241 里那一份定义了它们）。")
        else:
            w("//   ；libmvec.so.1 那两条等主会话加进 glibc241 后由真机验）。")
    if elf_stats["libs_with_interp"]:
        w("//   注：带 INTERP 的库 " + "、".join(elf_stats["libs_with_interp"]) + "（Debian 的 libcap2 构建如此，作为库加载不受影响，只记录）。")
    w("//")
    w("// 没验的（要真机）：magick / gs 在手机 App 进程里起不起得来；MAGICK_CONFIGURE_PATH 和 GS_LIB 认不认冒号分隔的多个目录；")
    w("//   LIBHEIF_PLUGIN_PATH 的行为；policy 里「先全禁再放行」的语义和 10 条代理的匹配写法；附件 delegates.xml 能不能盖掉库里编着的默认表；")
    w("//   gs 在 App 进程里跑不跑得起来、-dSAFER 下的读写范围、中文 PDF 的字显示不显示；type.xml / fonts.conf 在真机上的字体效果。")
    w("")
    w(f'export const IMAGEMAGICK_PACKAGES_SHA256 = "{numbers["fingerprint"]}";')
    w(f"export const IMAGEMAGICK_DOWNLOAD_BYTES = {numbers['download']};")
    w(f"export const IMAGEMAGICK_INSTALLED_BYTES = {numbers['installed']};")
    w(f"export const IMAGEMAGICK_INSTALLED_FILES = {numbers['files']};")
    w("")
    w("export const IMAGEMAGICK_PACKAGES = [")
    for name in names:
        info = all_packages[name]
        w("  {")
        w(f"    file: {json.dumps(info['filename'])},")
        w("    urls: [")
        for url in package_urls(info, plan["debs"][name].sha1):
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
    """从已有产物的头部读出生成日期。这个生成器没有生成参数（只做 trixie 这一档）。"""
    match = re.search(r"^//   生成：python3 -I " + re.escape(GENERATOR) + r"(.*)$", text, re.M)
    if match is None:
        fail("产物头部没有「生成：…」那一行：不是这个生成器出的")
    if match.group(1).strip():
        fail(f"产物头部记了不认识的生成参数：{match.group(1).strip()}")
    date = re.search(r"生成（(\d{4}-\d{2}-\d{2})）", text)
    if date is None:
        fail("产物头部没有生成日期")
    return date.group(1)


def print_summary(plan, numbers):
    log()
    log(f"包 {len(plan['packages'])} 个（功能包 {len(plan['functional_only'])} + 许可来源 gcc-14-base / base-files）；"
        f"下载 {numbers['download']} 字节（{mb(numbers['download'])}）；"
        f"装好 {numbers['installed']} 字节（{mb(numbers['installed'])}）、{numbers['files']} 个文件")
    log(f"  = 从包里取的 {numbers['extracted']} 字节 / {numbers['extracted_files']} 个 + 附件的 {numbers['support']} 字节 / {numbers['support_files']} 个")
    pending = f"，待补 {'、'.join(plan['glibc_pending_special'])}（由 glibc241 提供）" if plan["glibc_pending_special"] else ""
    log(f"依赖库 {len(plan['libs'])} 个平铺在 lib/；glibc241 提供 {len(plan['glibc_present'])} 个库{pending}")
    log(f"  libmvec.so.1 的依赖方：{'、'.join(plan['libmvec_users'])}")
    log(f"没进清单的候选包（{len(plan['unused'])} 个）：{'、'.join(plan['unused'])}")
    log()
    log("每个包取了什么（落盘路径 <- 包内路径，子树的列出目录和 exclude）：")
    for name in plan["packages"]:
        files = plan["taken"][name]
        info = plan["all_packages"][name]
        log(f"  {name} {info['version']} [{info['pool']}]  下载 {info['bytes']}  取 {len(files)} 个文件 / {sum(item[2] for item in files)} 字节")
        for rule in plan["picks"][name]:
            if "exact" in rule:
                log(f"      {rule['dest']} <- {rule['exact']}")
            else:
                exclude = "、".join(rule.get("exclude", ())) or "（无）"
                log(f"      {rule['dest']}/** <- {rule['subtree']}（排除：{exclude}）")
    support = plan["support"]
    log()
    log(f"附件 engine/cli/{SUPPORT_NAME}/：{numbers['support_files']} 个文件、{numbers['support']} 字节")
    for rel in sorted(support["files"]):
        data = support["files"][rel]
        log(f"  {rel}   {len(data)} 字节   sha256 {sha256(data)}")
    elf_stats = plan["elf_stats"]
    log()
    log(f"ELF {len(elf_stats['elves'])} 个；LOAD 对齐最小 {elf_stats['min_align']:#x}；带 INTERP 的库：{'、'.join(elf_stats['libs_with_interp']) or '（无）'}")
    for prefix in ("GLIBC", "GLIBCXX", "CXXABI"):
        if prefix in elf_stats["highest"]:
            _tuple, version_name = elf_stats["highest"][prefix]
            log(f"  {prefix} 最高要 {version_name}（{elf_stats['highest_where'][prefix]}；上限 {VERSION_CEILINGS[prefix][1]}）")
    if elf_stats["unverified"]:
        log("  verneed 等 glibc241 补齐后再验的："
            + "；".join(f"{dest} 要 {library} 的 {version}" for dest, library, version in elf_stats["unverified"][:10]))
    log()
    log("来源：每个包 7 个（阿里云、华为云、清华、南大、腾讯云、官方、snapshot 兜底）；没有私有桶 / myqcloud.com / COS 地址。")


def check(out):
    if not out.is_file():
        fail(f"{out} 不存在：先不带 --check 跑一次")
    existing = out.read_bytes()
    date = header_options(existing.decode("utf-8"))
    log("[检查] 手上的 .deb 和索引：逐个核字节数和 sha256（不联网；缺的、对不上的在这里报）")
    plan = build_plan(False)
    text, numbers = render(plan, date)
    log(f"[检查] 从缓存重新算：{len(plan['packages'])} 个包、下载 {numbers['download']} 字节、"
        f"装好 {numbers['installed']} 字节 / {numbers['files']} 个文件（其中附件 {numbers['support_files']} 个 / {numbers['support']} 字节）")
    log("[检查] 闭包、NEEDED、符号版本上限（llvm-readelf）、对齐、解释器、pick 规则、许可、模板占位符——都核过（有一条不过，上面就报错了，到不了这里）")
    if text.encode("utf-8") != existing:
        fail(f"{out} 和现在重新算出来的不一样（有人手改了，或者生成器 / 缓存 / 索引变了）：重新生成")
    problems = support_problems(plan["support"]["files"])
    if problems:
        fail(f"附件 {SUPPORT_DIR} 和现在重新生成的不一字不差（重新生成；多出来的文件要先删掉）：\n  " + "\n  ".join(problems))
    for rel in sorted(plan["support"]["templates"]):
        if rel.endswith(".tmpl"):
            problem = template_problems(plan["support"]["files"][rel].decode("utf-8"), rel)
            if problem:
                fail(problem)
    log(f"[检查] 附件 {SUPPORT_DIR}：{numbers['support_files']} 个文件，和现在重新生成的一字不差；模板占位符只有 {{tool}} / {{home}}（policy.xml 的三处花括号是 ImageMagick 的模式值）")
    log(f"通过：{len(existing)} 字节，sha256 {sha256(existing)}")
    return 0


def run(out):
    plan = build_plan(True)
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


def main():
    parser = argparse.ArgumentParser(
        description="生成外置 ImageMagick 7.1.1（Debian 13 trixie，带 Ghostscript + 中文字体）的包清单 engine/cli/imagemagick-packages.mjs 和附件 engine/cli/imagemagick-support/")
    parser.add_argument("--check", action="store_true",
                        help="只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新计算的一字不差")
    parser.add_argument("--out", type=Path, default=OUTPUT, help=f"产物（默认 {OUTPUT.relative_to(ROOT)}）")
    arguments = parser.parse_args()
    out = arguments.out.expanduser().resolve()
    return check(out) if arguments.check else run(out)


if __name__ == "__main__":
    sys.exit(main())


