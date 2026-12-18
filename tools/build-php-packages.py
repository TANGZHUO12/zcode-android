#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 PHP 8.4（Debian 13 trixie 官方包）的包清单生成器：算出真正要下的 .deb 和每个包只取哪些文件，
# 生成 engine/cli/php-packages.mjs（外层清单 engine/cli/state.mjs 的 php 条目从它拿 PHP_PACKAGES）和附件 engine/cli/php-support/。
#
#   python3 -I tools/build-php-packages.py                  生成（默认：必选 PHP 包 + 4 个可选扩展，装好总量超过 150 MB 时从后往前去掉可选）
#   python3 -I tools/build-php-packages.py --check          只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新算的一字不差
#   python3 -I tools/build-php-packages.py --without-gd     不带某个可选扩展（bcmath / bz2 / intl / gd 可分别 --without-<名字>）
#   python3 -I tools/build-php-packages.py --verify-sources 生成后逐个包、逐个来源发 HEAD 核对（200 且字节数一致），只打印结果、不写产物
#   python3 -I tools/build-php-packages.py --out PATH       清单写到别处（--check 核对这个文件；附件目录照常写 / 核）
#
# 这一档是 Debian 13（trixie）+ PHP 8.4 + engine/glibc241（glibc 2.41）。旧的 Debian 12（bookworm）+ PHP 8.2 + glibc 2.36
# 那一档已经取消（主会话最终只保留 2.31 和 2.41 两套 glibc），所以生成器只做 trixie，不提供 --suite 开关。
#
# 产物（进仓库）有两样：
#   engine/cli/php-packages.mjs   包清单（外层清单的 php 条目从它拿 PHP_PACKAGES）。装的时候安装器（engine/cli/install.mjs 的 deb-pick）
#                                按它逐包下载、逐包校验、按 pick 只取要的文件；
#   engine/cli/php-support/       附件（清单条目写 support: "php-support"，安装器的 copySupport 原样叠进工具目录）：
#                                扩展与路径配置模板、公共 CA 根证书包、SOURCES.txt。
# 两者落到 files/cli/php/ 下面：
#   bin/php                       入口（php8.4-cli 包里的 usr/bin/php8.4，一字节没改）
#   lib/php/20240924/<扩展>.so    扩展（php8.4-common 和各个 php8.4-<扩展> 包里的 .so，平铺）
#   lib/<NEEDED 名>               依赖库里这套 glibc 2.41 运行库没有的，平铺、按加载器找的名字命名
#   etc/php/conf.d/zz-zcode.ini   附件里的模板展开（extension_dir、extension=…、opcache、临时目录、证书路径）
#   etc/ssl/cacert.pem            附件里的公共 CA 根证书包（和 engine/cli-certs/cacert.pem 逐字节相同）
#   LICENSES/<包>_copyright       每个被取的包的 copyright 原文
#   SOURCES.txt                   附件的来源说明（含每个包的来源、版本、字节数、sha256）
# 下载缓存在 ~/.zcode-android/deps-cache/php-trixie/（环境变量 ZCODE_DEPS_CACHE 可改；下过的、校验值对得上的不重下）。
#
# ── 跟 Octave 那套的差别 ─────────────────────────────────────────────────────────────────────────────────────────
# Octave 用的是 Debian 11（glibc 2.31），包和校验值钉死在生成器里；PHP 要 Debian 13（glibc 2.41），所以：
#   · 索引不钉死：按来源顺序试拉 dists/trixie/main/binary-arm64/Packages.xz 和
#     dists/trixie-security/main/binary-arm64/Packages.xz（Python 的 lzma 解；第一家能用就用，索引缓存在缓存目录的
#     indexes/ 下，--check 只读缓存、不联网），按包名取「主池和安全池里版本最高的那一个」；.deb 的字节数和 sha256 从索引里
#     读出来再按它核。
#   · 依赖闭包不钉死：从下面 REQUIRED / OPTIONAL 里的 PHP 包出发，按索引的 Depends / Pre-Depends 递归解析（含 Provides 虚拟包、
#     = / >= 这类版本约束、t64 包名）；libc6、libgcc-s1、libstdc++6、libatomic1、zlib1g、libexpat1、libzstd1、liblzma5、
#     libbz2-1.0 由主会话另做的 engine/glibc241/ 那套提供，不进候选包（也不下载）。
#   · 每个要落盘的 ELF 按上限核符号版本：GLIBC_2.41、GLIBCXX_3.4.33、CXXABI_1.3.15（GLIBC 上限是 libc6 2.41 的；
#     GLIBCXX / CXXABI 是从 engine/glibc241/libstdc++.so.6 实测出来 GCC 14.2 定义到的最高版本）；动态库不许有解释器，
#     可执行文件的解释器必须是 /lib/ld-linux-aarch64.so.1。LOAD 段对齐不足 16384 不是否决项，只统计、在头部和摘要里列出。
#
# ── 来源 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# 主池四家：deb.debian.org、mirrors.aliyun.com、mirrors.huaweicloud.com、mirrors.tuna.tsinghua.edu.cn（顺序就是清单里的顺序）；
# 安全池把路径里的 debian 换成 debian-security（同样四家），另外加上 security.debian.org（安全池原站，更新最及时）。
# 每个包的 URL 就是对应池的来源 + 索引里的 Filename。每个来源都要能下到同一份字节（安装器下载时照样按 bytes / sha256 核）；
# 镜像站安全池同步慢的问题由 --verify-sources 逐条 HEAD 实测，结果写进生成汇总。
#
# ── 取哪些文件 ──────────────────────────────────────────────────────────────────────────────────────────────────
# 规则和 engine/cli/tar.mjs 的 extractDebPick 一个口径（全用 exact，不用 subtree）：exact 必须是包里的真文件（不是软链 / 硬链），
# 解包器不落盘任何链接；库取包里的真文件、落到 lib/<NEEDED 名>（加载器按 NEEDED 名找文件，不要求是软链）。
#   php8.4-cli       usr/bin/php8.4 -> bin/php（0755）。
#   php8.4-common    usr/lib/php/20240924/ 下的 ctype、calendar、exif、fileinfo、ftp、gettext、iconv、pdo、phar、posix、
#                    sockets、tokenizer 这 12 个 .so -> lib/php/20240924/<同名>（0755）。
#                    不取 ffi（能调任意系统调用，不开）、shmop、sysvmsg、sysvsem、sysvshm（System V IPC / 共享内存在安卓用不了）。
#                    Debian 13 的 php8.4-common 包里也只有这 17 个 .so（没有新冒出来的 System V / 不该开的扩展）；filter 仍然编
#                    在 CLI 二进制里、没有 filter.so / filter.ini，所以 pick 和模板里都没有它。
#   php8.4-<扩展>    各扩展包 usr/lib/php/20240924/<扩展>.so（xml 包 6 个：dom、simplexml、xml、xmlreader、xmlwriter、xsl；
#                    sqlite3 包 2 个：sqlite3、pdo_sqlite；其余各 1 个）-> lib/php/20240924/<同名>（0755）。
#   依赖库包         只收「真正被 NEEDED 的 ELF 真文件」（从 bin/php 和所有扩展 .so 按 NEEDED 递归走到的库），落成 lib/<soname>（0755）。
#                    包里的 .a、不带版本号的 .so 开发链接、软链、文档都不取。
#   许可            每个被取到文件的包的 usr/share/doc/<包>/copyright -> LICENSES/<包>_copyright（0644）。Debian 的
#                    php8.4-* 包里 usr/share/doc/php8.4-<扩展> 是指向 php8.4-common 的软链（真文件只有 php8.4-common/copyright），
#                    解包器不跟软链，所以它们共用 LICENSES/php8.4-common_copyright（和 Octave 的 LICENSE_FROM 同一个做法）。
#
# ── 校验（不通过就拒绝生成）──────────────────────────────────────────────────────────────────────────────────────
# 1. 每个候选 .deb 的字节数和 sha256 对索引；索引的索引缓存和 .deb 缓存都核。
# 2. NEEDED 闭包完整：bin/php 和所有扩展 .so 要的每个 NEEDED 都要在「glibc241 提供的名字」或「本清单收的 lib/」里找到。
# 3. 每个要落盘的 ELF：aarch64、类型对（入口 ET_DYN / ET_EXEC，库必须 ET_DYN）；动态库没有解释器；入口解释器是
#    /lib/ld-linux-aarch64.so.1；verneed 里 GLIBC <= 2.41、GLIBCXX <= 3.4.33、CXXABI <= 1.3.15；非 glibc241 的库要的版本
#    目标库都定义了。LOAD 段对齐 >= 16384 的比例统计出来（不够的不是否决项，只如实列出）。
# 4. pick 规则模拟解包器过一遍：exact 是真文件、一个包内不重复、所有落盘路径互不冲突、都在 bin/ lib/ LICENSES/ 下；
#    包里不能有设备节点（解析 .deb 时见到就直接报错）；装好总量 <= 1 GiB。
# 5. 可选扩展：默认都收；算出的装好总量超过 150 MB 就从最后一个可选（gd -> intl -> bz2 -> bcmath）往前去掉，直到不超过 150 MB；
#    某个可选扩展自己的依赖库核不过上限（或 ELF 校验不过）时去掉那个可选。原因写进清单头部 / SOURCES.txt，并在摘要里打印。
#    每个可选的「多下载 / 多装」增量单独算出来打印（某个可选被去掉时也把增量算出来供主会话参考）。
#
# ── 固定路径数据（tzdata + tzdata-legacy）─────────────────────────────────────────────────────────────────────────
# PHP 的 Debian 补丁（0006-Add-support-for-use-of-the-system-timezone-database.patch / 0020-Use-system-timezone.patch）
# 把系统时区库路径写死成 /usr/share/zoneinfo/{zone.tab, %s, %s/%s}；启动器按清单条目的 redirect 把 /usr/share/zoneinfo
# 重定向到工具目录的 usr/share/zoneinfo。tzdata 不是 NEEDED 闭包带进来的，单独列在 DATA_RULES 里，不混进 NEEDED 逻辑：
#   · 只取 usr/share/zoneinfo 下的普通文件（zone.tab、各地区 tzfile；Etc/GMT+5 这种带 +/- 的名字照常取）；
#   · 排除 posix/**、right/**（Leap 秒重复变体；trixie 的 tzdata 没有这两棵，tzdata-legacy 的 436 个真文件全在 right/ 下）、
#     tzdata.zi、leap-seconds.list、leapseconds、iso3166.tab、zone1970.tab、zonenow.tab（PHP 源码都不读）、
#     localtime、posixrules（软链）；
#   · 软链解包器都不落盘（解包器本来就不落软链）；两个包共有 162 条软链指向真 tzfile 的常用别名：
#     tzdata 49 条（UTC、GMT、Etc/UCT、Asia/Chongqing 等）、tzdata-legacy 113 条（US/Pacific、Japan、PRC、GB 等，
#     目标都在 tzdata 主包）。按 DATA_ALIAS_RULES 把目标内容复制到附件 usr/share/zoneinfo/<别名路径>，
#     SOURCES.txt 逐个记「tzdata 包里的 <目标> 复制」+ sha256；localtime、posixrules 不是时区名不补；目标也是软链 /
#     指向被排除目录 / 与已有重名的也不补。Etc/UTC 真文件按原路径落盘，UTC 是它的软链别名，由附件复制。
#   · tzdata-legacy 另外的 162 条软链都在 right/ 下，按规则排除；这个包没有可按 subtree 落的真 tzfile（436 个真文件全在
#     right/），所以清单里只取它的 copyright，老时区名全靠附件复制。
#   · 核过两个包的路径重名：只有 9 个目录共用（Africa、America、America/Argentina、Antarctica、Asia、Atlantic、Australia、
#     Europe、Pacific），没有文件 / 软链重名；如果将来重名，按包优先级 tzdata 为准跳过 legacy 的。
#
# ── 附件 ────────────────────────────────────────────────────────────────────────────────────────────────────────
# engine/cli/php-support/ 由这个生成器一并产出，装的时候 copySupport 原样叠进工具目录（.tmpl 去掉后缀展开 {tool} / {home}）。
# 全是 0644 的普通文件，没有软链：
#   etc/php/conf.d/zz-zcode.ini.tmpl   PHP 唯一的配置来源（清单 env 设 PHP_INI_SCAN_DIR={tool}/etc/php/conf.d，没有主 php.ini）。
#                                       extension_dir、按收进来的扩展逐条 extension=…、opcache（zend_extension=opcache.so、
#                                       opcache.enable_cli=0、opcache.jit=off、opcache.lockfile_path={home}/tmp）、
#                                       sys_temp_dir={home}/tmp、openssl.cafile / curl.cainfo -> {tool}/etc/ssl/cacert.pem。
#                                       不设 date.timezone：PHP 8.4 的默认值就是 UTC，也不读 TZ 环境变量（ext/date/php_date.c：
#                                       STD_PHP_INI_ENTRY("date.timezone", "UTC", …)，guess_timezone 里没有 getenv("TZ")）；
#                                       脚本要本地时间就 date_default_timezone_set(...) 或用 DateTimeZone。不设 memory_limit：PHP 8.4 CLI 在
#                                       没有任何 php.ini 时的内置默认是 128M（main/main.c 的 PHP_INI_ENTRY("memory_limit", "128M", …)；
#                                       sapi/cli/php_cli.c 没有为 CLI 改它），真机核过 php -r 输出 128M。
#   etc/ssl/cacert.pem                 从 engine/cli-certs/cacert.pem 原样拷（curl.se 的公共 CA 根证书包，MPL-2.0）。
#   SOURCES.txt                        上面两样的来源、每个被取的包的来源 / 版本 / 字节数 / sha256、证书包的来源。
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
import sys
import tarfile
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache" / "php-trixie")).expanduser()
OUTPUT = ROOT / "engine" / "cli" / "php-packages.mjs"
GENERATOR = "tools/build-php-packages.py"

# 来源：顺序就是清单里的顺序。主池四家；安全池五家——把 debian 换成 debian-security，另外加上 security.debian.org
# （它是安全池的原站，更新最及时；镜像站的安全池常常晚一两天，2026-12-18 实测 bookworm 的 8.2.37 在华为云/清华还 404）。
# 安装器会测速、失败换源，多一家就多一条退路。
MAIN_BASES = (
    "https://deb.debian.org/debian/",
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
)
SECURITY_BASES = (
    "https://deb.debian.org/debian-security/",
    "https://security.debian.org/debian-security/",
    "https://mirrors.aliyun.com/debian-security/",
    "https://mirrors.huaweicloud.com/debian-security/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian-security/",
)
POOL_BASES = {"main": MAIN_BASES, "security": SECURITY_BASES}
# 兜底源（1.7.2 主会话加）：Debian 13 在安全更新期，被新版本取代的旧包会从上面这些常规镜像上撤掉（ImageMagick 那边 2026-12-18
# 实测：u14 及更早全是 404），清单钉死的版本过几个月就可能一个源都不剩、新用户装不上。snapshot.debian.org 是 Debian 官方的
# 历史归档，按文件的 SHA1 永久保存：https://snapshot.debian.org/file/<sha1>/<文件名>（会 302 跳到带日期的
# 地址；安装器的下载跟随跳转）。每个包把它排在最后一个来源，约 3 MB/s，只当别家都 404 时的退路。
SNAPSHOT_BASE = "https://snapshot.debian.org/file/"
INDEX_PATHS = {
    "main": "dists/trixie/main/binary-arm64/Packages.xz",
    "security": "dists/trixie-security/main/binary-arm64/Packages.xz",
}
INDEX_CACHE = {"main": "trixie-main-arm64-Packages.xz", "security": "trixie-security-arm64-Packages.xz"}

ARCH = "aarch64"
PHP_ABI = "20240924"
PHP_PACKAGES = (
    "php8.4-cli",
    "php8.4-common",
    "php8.4-opcache",
    "php8.4-readline",
    "php8.4-mbstring",
    "php8.4-xml",
    "php8.4-curl",
    "php8.4-sqlite3",
    "php8.4-zip",
)
# 可选扩展：默认都收，装好总量超过 150 MB 时按 OPTIONAL_ORDER 从后往前去掉。
OPTIONAL_PACKAGES = {
    "bcmath": "php8.4-bcmath",
    "bz2": "php8.4-bz2",
    "intl": "php8.4-intl",
    "gd": "php8.4-gd",
}
OPTIONAL_ORDER = ("bcmath", "bz2", "intl", "gd")
OPTIONAL_LIMIT = 150 * 1024 * 1024
MAX_INSTALLED = 1024 * 1024 * 1024

# 每个 PHP 包从 usr/lib/php/20240924/ 取哪些 .so（按 HEAD 顺序排，模板里的扩展顺序和它一致）。
# filter 不在里面：Debian 13 的 php8.4-common 包里没有 filter.so（也不在 mods-available 里），filter 是编进 CLI 二进制的。
# Debian 13 的 php8.4-common 里 .so 还是同样 17 个（calendar/ctype/exif/ffi/fileinfo/ftp/gettext/iconv/pdo/phar/posix/shmop/
# sockets/sysvmsg/sysvsem/sysvshm/tokenizer），没有新冒出来的 System V IPC 或不该开的扩展。
EXTENSIONS = {
    "php8.4-common": (
        "calendar", "ctype", "exif", "fileinfo", "ftp", "gettext", "iconv",
        "pdo", "phar", "posix", "sockets", "tokenizer",
    ),
    "php8.4-opcache": ("opcache",),
    "php8.4-readline": ("readline",),
    "php8.4-mbstring": ("mbstring",),
    "php8.4-xml": ("dom", "simplexml", "xml", "xmlreader", "xmlwriter", "xsl"),
    "php8.4-curl": ("curl",),
    "php8.4-sqlite3": ("sqlite3", "pdo_sqlite"),
    "php8.4-zip": ("zip",),
    "php8.4-bcmath": ("bcmath",),
    "php8.4-bz2": ("bz2",),
    "php8.4-intl": ("intl",),
    "php8.4-gd": ("gd",),
}
# 故意不取的 .so（在 php8.4-common 包里，但不加载）。
EXCLUDED_EXTENSIONS = {
    "php8.4-common": ("ffi", "shmop", "sysvmsg", "sysvsem", "sysvshm"),
}
# 依赖包里有这些，但由主会话另做的 engine/glibc241/ 那套提供，不进候选包、不下载、不落盘。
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
# engine/glibc241/ 里提供的库文件名（按加载器找的名字）；闭包遇到这些名字不再往下找。
GLIBC241_LIBS = (
    "libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libresolv.so.2",
    "libutil.so.1", "libnss_files.so.2", "libnss_dns.so.2", "libanl.so.1", "libnsl.so.1",
    "ld-linux-aarch64.so.1", "libgcc_s.so.1", "libstdc++.so.6", "libatomic.so.1",
    "libz.so.1", "libexpat.so.1", "libzstd.so.1", "liblzma.so.5", "libbz2.so.1.0",
)
GLIBC241_LIB_SET = set(GLIBC241_LIBS)
LOADER_SONAME = "ld-linux-aarch64.so.1"
# 符号版本上限：prefix -> (版本元组, 显示名)。GLIBC 是 libc6 2.41 的上限；GLIBCXX / CXXABI 是从 engine/glibc241/
# libstdc++.so.6（Debian 13 的 libstdc++6 14.2.0-19，GCC 14.2）实测的最高版本脚本号：GLIBCXX_3.4.33、CXXABI_1.3.15。
VERSION_CEILINGS = {
    "GLIBC": ((2, 41), "GLIBC_2.41"),
    "GLIBCXX": ((3, 4, 33), "GLIBCXX_3.4.33"),
    "CXXABI": ((1, 3, 15), "CXXABI_1.3.15"),
}
# 运行时由启动器 / 清单 env 设死：工具目录、工具的家、PHP 的扫描目录、公共 CA 证书包。
SUPPORT_NAME = "php-support"
SUPPORT_DIR = ROOT / "engine" / "cli" / SUPPORT_NAME
CERT_FILE = ROOT / "engine" / "cli-certs" / "cacert.pem"
CERT_SOURCE_URL = "https://curl.se/ca/cacert.pem"
INI_TEMPLATE_REL = "etc/php/conf.d/zz-zcode.ini.tmpl"
CERT_REL = "etc/ssl/cacert.pem"
SOURCES_REL = "SOURCES.txt"
# Copyright 的来源映射：Debian 的 php8.4-* 包把 usr/share/doc/<包> 链到 php8.4-common，真文件只有 common 的那一份。
LICENSE_FROM = {name: "php8.4-common" for name in (
    "php8.4-cli", "php8.4-opcache", "php8.4-readline", "php8.4-mbstring", "php8.4-xml",
    "php8.4-curl", "php8.4-sqlite3", "php8.4-zip", "php8.4-bcmath", "php8.4-bz2",
    "php8.4-intl", "php8.4-gd",
)}
# 自己在 Debian 里不带 copyright 的运行库（doc 目录是软链到同一个源码包的另一个包）：和 Octave 的 LICENSE_FROM 一样，
# 取软链指过去的那一份。2026-12-18 扫过 trixie 的候选包，只有这两个。
LICENSE_FROM.update({
    "libgomp1": "gcc-14-base",
    "libncursesw6": "libtinfo6",
})
DEST_PREFIXES = ("bin/", "lib/", "LICENSES/", "usr/share/zoneinfo/")
# 固定路径数据：不是 NEEDED 闭包带进来的，是 PHP 按编在二进制里的绝对路径去读的。Debian 的 php8.4 源码打了
# 0006-Add-support-for-use-of-the-system-timezone-database.patch / 0020-Use-system-timezone.patch：
#   ext/date/lib/parse_tz.c 里 ZONEINFO_PREFIX = "/usr/share/zoneinfo"，读三条路径：
#     /usr/share/zoneinfo/zone.tab      create_location_table() 读时区 -> 国家/经纬度/注释
#     /usr/share/zoneinfo/%s            map_tzfile() / timelib_timezone_id_is_valid() 读 tzfile
#     /usr/share/zoneinfo/%s/%s         create_zone_index() 递归 scandir/stat 建时区索引
#   启动器按清单条目的 redirect 把 /usr/share/zoneinfo 重定向到工具目录的 usr/share/zoneinfo。
# 所以 tzdata 单独列在这里，不混进 NEEDED 闭包逻辑。只取 zoneinfo 下的时区文件：
#   · zone.tab：PHP 直接读；
#   · 各地区 tzfile（Asia/Shanghai、America/New_York、Etc/UTC、Etc/GMT+5 这些，+/- 是普通文件名字符）；
#   · 不取 posix/、right/（同一批数据的重复变体；trixie 把它们挪到了 tzdata-legacy，这里仍显式排除）；
#   · 不取 tzdata.zi、leap-seconds.list、leapseconds、iso3166.tab、zone1970.tab、zonenow.tab（PHP 源码里一个都不读；
#     index_filter 还专门跳过含 .list/.tab 的名字）；不取 localtime / posixrules（软链，也不是时区名）。
#   · tzdata 包里 51 条软链解包器都不落盘（解包器不落软链）。其中 49 条是指向包内真 tzfile 的常用别名
#     （UTC、GMT、Etc/UCT、Asia/Chongqing、America/Montreal、Europe/Vatican 等）：按 DATA_ALIAS_RULES 把目标文件内容
#     复制到附件 usr/share/zoneinfo/<别名路径>（每个文件记来源和 sha256 到 SOURCES.txt）；localtime、posixrules 不是时区名不补；
#     没有目标也是软链或指向被排除的 posix/right 的（当前 trixie 包里没有，都是 1 跳真文件）。
#     Etc/UTC 本身是真文件，按原路径落盘；UTC 是它的软链别名，由附件复制一份，两个名字都在。
DATA_RULES = (
    {
        "package": "tzdata",
        "rule": {
            "subtree": "usr/share/zoneinfo",
            "dest": "usr/share/zoneinfo",
            "exclude": (
                "posix/**", "right/**",
                "tzdata.zi", "leap-seconds.list", "leapseconds",
                "iso3166.tab", "zone1970.tab", "zonenow.tab",
                "localtime", "posixrules",
            ),
        },
        "why": "zone.tab + 各地区 tzfile（PHP 按写死的 /usr/share/zoneinfo 路径读）",
    },
)
# 软链别名：解包器不落软链；目标是包里的真 tzfile 就复制目标内容到附件（路径用软链自己的名字）。
DATA_ALIAS_RULES = (
    {
        "package": "tzdata",
        "subtree": "usr/share/zoneinfo",
        "skip": ("localtime", "posixrules"),
        "exclude": (
            "posix/**", "right/**",
            "tzdata.zi", "leap-seconds.list", "leapseconds",
            "iso3166.tab", "zone1970.tab", "zonenow.tab",
            "localtime", "posixrules",
        ),
        "why": "tzdata 包里指向真 tzfile 的软链别名；把目标文件内容复制到附件 usr/share/zoneinfo/<别名路径>",
    },
    {
        "package": "tzdata-legacy",
        "subtree": "usr/share/zoneinfo",
        "skip": ("localtime", "posixrules"),
        "exclude": (
            "posix/**", "right/**",
            "tzdata.zi", "leap-seconds.list", "leapseconds",
            "iso3166.tab", "zone1970.tab", "zonenow.tab",
            "localtime", "posixrules",
        ),
        "why": "tzdata-legacy 的老时区名（US/Pacific、Japan、PRC 等）都是指向 tzdata 主包真 tzfile 的软链；"
               "解包器不落软链，把目标内容复制到附件。这个包里没有可按 subtree 落的真 tzfile（436 个真文件全在 right/，已排除），"
               "包本身只取 copyright。",
    },
)
LIB_PREFIXES = ("lib/", "usr/lib/")
ENTRY_IN_DEB = "usr/bin/php8.4"
ENTRY_DEST = "bin/php"
PHP_EXT_DIR = f"lib/php/{PHP_ABI}"
PHP_EXT_DIR_IN_DEB = f"usr/lib/php/{PHP_ABI}"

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
INTERP = "/lib/ld-linux-aarch64.so.1"
PAGE_16K = 16 * 1024
MAX_SYMBOLS = 5_000_000


def log(text=""):
    print(text, flush=True)


def fail(text):
    raise SystemExit(f"出错：{text}")


class PlanRejected(Exception):
    """装好之后的样子核不过（可选的组合可以因此被去掉；必选也过不了就是真出错）。"""


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def mb(size):
    return f"{size / 1048576:.1f} MB"


class Elf(object):
    """ELF64 小端文件的动态信息：NEEDED、SONAME、RPATH / RUNPATH、符号版本的需求和定义。"""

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

        # 动态符号表的条数：先看节头里的 .dynsym；没有节头的（strip 得干净的）按哈希表算。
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

        # 对外的定义：{符号名: {版本下标}}；引用：[(符号名, 绑定, 版本下标)]。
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
    """是 ELF64 小端就解析；不是就返回 None。"""
    if len(data) < 64 or data[:4] != ELF_MAGIC or data[4] != 2 or data[5] != 1:
        return None
    return Elf(data)


# ── Debian 版本号比较（dpkg 的算法）────────────────────────────────────────────────────────────────────────────────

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
    epoch = 0
    rest = version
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
    if operator == ">=":
        return result >= 0
    if operator == "<=":
        return result <= 0
    if operator == ">>" or operator == ">":
        return result > 0
    if operator == "<<" or operator == "<":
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


def fetch_index(pool, allow_download):
    """拿到一个池的 Packages.xz 字节和解析后的段。--check 只读缓存；生成时按来源顺序试，全部失败就报错。"""
    cache_path = CACHE / "indexes" / INDEX_CACHE[pool]
    if not allow_download:
        if not cache_path.is_file():
            fail(f"缓存里没有索引 {cache_path}（先不带 --check 跑一次）")
        data = cache_path.read_bytes()
    else:
        problems = []
        data = None
        for base in POOL_BASES[pool]:
            url = base + INDEX_PATHS[pool]
            try:
                log(f"  拉索引 {url}")
                request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-php-packages"})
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
    try:
        text = lzma.decompress(data).decode("utf-8", "replace")
    except Exception as error:  # noqa: BLE001
        fail(f"索引 {cache_path} 解不开：{error}")
    return data, parse_packages(text)


def merge_indexes(main_stanzas, security_stanzas):
    """按包名取「主池和安全池里版本最高的那一个」；同版本两池都有且字节一样时用主池的地址。"""
    packages = {}
    for pool, stanzas in (("main", main_stanzas), ("security", security_stanzas)):
        for stanza in stanzas:
            if stanza.get("Architecture") not in ("arm64", "all"):
                continue
            name = stanza.get("Package")
            if not name or "Version" not in stanza or "Filename" not in stanza or "Size" not in stanza or "SHA256" not in stanza:
                continue
            info = {
                "version": stanza["Version"],
                "filename": stanza["Filename"],
                "bytes": int(stanza["Size"]),
                "sha256": stanza["SHA256"],
                "pool": pool,
                "depends": stanza.get("Depends", ""),
                "pre_depends": stanza.get("Pre-Depends", ""),
                "provides": stanza.get("Provides", ""),
                "arch": stanza.get("Architecture"),
            }
            current = packages.get(name)
            if current is None:
                packages[name] = info
                continue
            order = version_compare(info["version"], current["version"])
            if order > 0:
                packages[name] = info
            elif order == 0:
                if info["sha256"] != current["sha256"] or info["bytes"] != current["bytes"]:
                    fail(f"{name} 的 {info['version']} 在主池和安全池里 sha256 / 字节数不一样")
                if current["pool"] == "security" and pool == "main":
                    packages[name] = info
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
    """一个依赖项落在哪个真包上：真包 -> 虚拟包（优先已经在闭包里的提供者，再按名字）。"""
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
    """从 targets 出发按 Depends / Pre-Depends 走到底（跳过 glibc241 提供的包）；返回 (包集合, 父边)。"""
    seen = set()
    parents = {}
    stack = sorted(set(targets))
    while stack:
        name = stack.pop()
        if name in seen:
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
            if chosen in GLIBC241_PACKAGES:
                continue
            if chosen not in seen:
                parents.setdefault(chosen, set()).add(name)
                stack.append(chosen)
    return seen, parents


_SHA1_CACHE = {}


def deb_sha1(info):
    """缓存里那个 .deb 的 SHA1（snapshot 兜底地址按它拼）。文件不在缓存里就返回 None（生成和 --check 时包都已经取到缓存里了）。"""
    filename = info["filename"].rsplit("/", 1)[1]
    if filename not in _SHA1_CACHE:
        path = CACHE / filename
        if not path.is_file():
            return None
        _SHA1_CACHE[filename] = hashlib.sha1(path.read_bytes()).hexdigest()
    return _SHA1_CACHE[filename]


def urls_for(info):
    """常规来源（主池四家 / 安全池五家）在前，snapshot 兜底在最后；算不出 SHA1（包还没下过）就没有兜底那一条。"""
    urls = [base + info["filename"] for base in POOL_BASES[info["pool"]]]
    digest = deb_sha1(info)
    if digest:
        urls.append(f"{SNAPSHOT_BASE}{digest}/{info['filename'].rsplit('/', 1)[1]}")
    return urls


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-php-packages"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


def obtain(name, info, allow_download):
    """拿到一个包的字节：缓存 -> 下载（下完存进缓存）。每一步都核字节数和 sha256。--check 不下载。"""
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
    for url in urls_for(info):
        try:
            log(f"  下载 {url}")
            data = download(url)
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


# ── .deb（ar 归档）─────────────────────────────────────────────────────────────────────────────────────────────

def sanitize_path(raw):
    """归档里的路径：不许绝对路径、空字节、.. 组件；去掉开头的 ./（和 extractDebPick 一个规矩）。"""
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
    fail(f"{name} 的 data.tar 用的是不认识的压缩（{member}）")


class Deb(object):
    """一个 .deb：包里的文件表（路径 -> 类型 / 链接目标 / 字节数 / 权限）和 ELF 文件的动态信息。只在内存里打开，不解到磁盘。"""

    def __init__(self, name, info, allow_download):
        self.name = name
        data = obtain(name, info, allow_download)
        self.path = CACHE / info["filename"].rsplit("/", 1)[1]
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
                elif item.ischr() or item.isblk() or item.isfifo():
                    fail(f"{name} 里有设备节点 / 特殊文件：{path}（类型 {item.type!r}）——包里不许有设备节点")
                else:
                    fail(f"{name} 里有解包器不认的条目：{path}（类型 {item.type!r}）")
                self.entries[path] = Entry(kind, item.linkname if kind in ("l", "h") else "", item.size, item.mode)
                if kind == "f" and (in_lib_dir(path) or item.mode & 0o111):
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


def order_key(name):
    """PHP 自己的包排最前面（按 REQUIRED 的顺序，再按可选包名），其余按包名。"""
    head = list(PHP_PACKAGES) + [OPTIONAL_PACKAGES[key] for key in OPTIONAL_ORDER]
    return (head.index(name) if name in head else len(head), name)


def glob_regex(pattern):
    """和 engine/cli/tar.mjs 的 globToRegExp 同一个算法（* 不跨目录、** 跨目录、? 一个字符，整段匹配）。"""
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


def dest_allowed(dest):
    """落盘路径：bin/、lib/、LICENSES/、usr/share/zoneinfo/ 下；子树规则的根 usr/share/zoneinfo 也允许。"""
    if dest == "usr/share/zoneinfo":
        return True
    return dest.startswith(DEST_PREFIXES)


# ── 符号版本 / 对齐 ─────────────────────────────────────────────────────────────────────────────────────────────

def parse_version_tuple(version_name):
    """GLIBC_2.35 -> (2, 35)；不是数字点分版本返回 None。"""
    if "_" not in version_name:
        return None
    suffix = version_name.split("_", 1)[1]
    if not re.match(r"^\d+(?:\.\d+)*$", suffix):
        return None
    return tuple(int(part) for part in suffix.split("."))


def tuple_le(left, right):
    length = max(len(left), len(right))
    return left + (0,) * (length - len(left)) <= right + (0,) * (length - len(right))


def check_versions(elves, providers, enforce=True):
    """逐个 ELF 核 verneed：上限（GLIBC / GLIBCXX / CXXABI）和提供方的 verdef。返回统计信息。"""
    problems = []
    highest = {}
    highest_where = {}
    others = {}
    provider_versions = {}
    for name, elf in providers.items():
        provider_versions[name] = {version for version, _index in elf.verdef}
    for dest, (package, path, elf) in sorted(elves.items()):
        label = f"{package}:{path}"
        for library, version_name, _index in elf.verneed:
            if not isinstance(version_name, str):
                problems.append(f"{label} 的 verneed 里有一个读不出来的版本名")
                continue
            matched = None
            for prefix in VERSION_CEILINGS:
                if version_name.startswith(prefix + "_"):
                    matched = prefix
                    break
            if matched is not None:
                parsed = parse_version_tuple(version_name)
                if parsed is None:
                    problems.append(f"{label} 要 {library} 的 {version_name}，不是数字版本，没法比上限")
                elif not tuple_le(parsed, VERSION_CEILINGS[matched][0]):
                    if enforce:
                        problems.append(
                            f"{label} 要 {library} 的 {version_name}，超过上限 {VERSION_CEILINGS[matched][1]}"
                        )
                current = highest.get(matched)
                if current is None or not tuple_le(parsed or (), parse_version_tuple(current) or ()):
                    highest[matched] = version_name
                    highest_where[matched] = label
            else:
                others.setdefault(version_name, set()).add(label)
            if library in provider_versions:
                if version_name not in provider_versions[library]:
                    problems.append(f"{label} 要 {library} 的版本 {version_name}，lib/ 里那一份没有")
            elif library not in GLIBC241_LIB_SET:
                problems.append(f"{label} 的版本需求表的库 {library} 既不在 lib/ 也不在 glibc241 里")
    return problems, highest, highest_where, others


# ── 附件 ────────────────────────────────────────────────────────────────────────────────────────────────────────

def template_extensions(selected_extensions):
    """模板里的扩展顺序：pdo 先（Debian 的 ini 也是 pdo=10、其余=20），其余按文件名排。"""
    names = sorted(selected_extensions)
    if "pdo" in names:
        names.remove("pdo")
        names.insert(0, "pdo")
    return names


def build_ini_template(selected_extensions):
    ext_names = template_extensions(selected_extensions)
    lines = []
    w = lines.append
    w("; 外置 PHP 8.4 的扩展与路径配置（engine/cli/php-support/etc/php/conf.d/zz-zcode.ini.tmpl）。")
    w("; 安装时 copySupport 去掉 .tmpl 后缀，把 {tool} 换成工具目录、{home} 换成工具的家。")
    w("; 这是 PHP 唯一的配置来源：清单用 env 设 PHP_INI_SCAN_DIR={tool}/etc/php/conf.d，没有主 php.ini。")
    w("")
    w("; 不设 date.timezone：PHP 8.4 的默认值就是 UTC，也不读 TZ 环境变量（ext/date/php_date.c 的 STD_PHP_INI_ENTRY 默认 \"UTC\"；")
    w(";   guess_timezone 里没有 getenv(\"TZ\")）。要用本地时间就在脚本里 date_default_timezone_set('Asia/Shanghai')，或用 DateTimeZone。")
    w('; 不设 memory_limit：PHP 8.4 CLI 在没有 php.ini 时的内置默认是 128M')
    w(';   （php-src php-8.4.29 的 main/main.c：PHP_INI_ENTRY("memory_limit", "128M", PHP_INI_ALL, OnChangeMemoryLimit)；')
    w(";    sapi/cli/php_cli.c 没有为 CLI 改它）。真机核过：php -r 'echo ini_get(\"memory_limit\");' 输出 128M。")
    w('extension_dir="{tool}/lib/php/20240924"')
    w("")
    w("; PHP 的 http 流（file_get_contents('https://…') 等）默认不发 User-Agent：ext/standard/http_fopen_wrapper.c 里")
    w("; user_agent 没设就不写这个头。阿里云镜像和 GitHub 的接口对没有 UA 的请求回 403（真机实测带上就通）。")
    w("; 脚本要换可以传 stream context 的 http.user_agent，或 ini_set('user_agent', …) / php -d user_agent=…。")
    w('user_agent="PHP/8.4"')
    w("")
    w("; Debian 13 的 php8.4-common 包里没有 filter.so / filter.ini：filter 编在 CLI 二进制里，这里不写它。")
    w("")
    w("; pdo 要先于 pdo_sqlite 加载（Debian 的 ini 优先级也是 pdo=10、其余=20）；其余按文件名排。")
    for name in ext_names:
        if name == "opcache":
            continue
        w(f"extension={name}.so")
    w("")
    if "opcache" in selected_extensions:
        w("; opcache 是 Zend 扩展，命令行下默认关（这里显式写上）；锁文件放在工具家的 tmp 里（/tmp 不可写）。")
        w("zend_extension=opcache.so")
        w("opcache.enable_cli=0")
        w("opcache.jit=off")
        w('opcache.lockfile_path="{home}/tmp"')
        w("")
    w("; 临时目录：启动器把 TMPDIR 指到 {home}/tmp，这里再显式设一次 sys_temp_dir。")
    w('sys_temp_dir="{home}/tmp"')
    w("")
    w("; HTTPS 证书：openssl 扩展和 curl 扩展都指向附件里的公共 CA 根证书包（engine/cli-certs/cacert.pem 的原样拷贝）。")
    w("; 上一轮调研核过：curl 扩展先读 openssl.cafile 再读 curl.cainfo。")
    w('openssl.cafile="{tool}/etc/ssl/cacert.pem"')
    w('curl.cainfo="{tool}/etc/ssl/cacert.pem"')
    w("")
    return "\n".join(lines)


def template_problems(text):
    """模板里的占位符只许是 {tool} 和 {home}（copySupport 只认识这两个），也不许有落单的花括号。"""
    found = re.findall(r"\{[^{}]*\}", text)
    bad = sorted({token for token in found if token not in ("{tool}", "{home}")})
    if bad:
        return "模板里有不认识的占位符：" + "、".join(bad)
    stripped = text.replace("{tool}", "").replace("{home}", "")
    if "{" in stripped or "}" in stripped:
        return "模板里有落单的花括号（不是 {tool} / {home}）"
    return None


def alias_skipped_text(items):
    """把没补的软链按（包、原因）分组写短一点：164 条 right/ 软链不能一条一条铺开。"""
    groups = {}
    for item in items:
        key = (item.get("package", ""), item["why"])
        groups.setdefault(key, []).append(item["path"])
    rows = []
    for (package, why), paths in sorted(groups.items()):
        if len(paths) > 6:
            rows.append(f"{package}: {len(paths)} 条（{why}；如 {'、'.join(paths[:4])} 等）")
        else:
            rows.append(f"{package}: {'、'.join(paths)}（{why}）")
    return "；".join(rows) or "（无）"


def alias_line_text(item):
    """SOURCES.txt 里一条别名的来源：目标文件所在包 + 复制；别名软链在另一个包时补一句。"""
    source = f"{item['source_package']} 包里的 {item['target']} 复制"
    if item.get("alias_package") and item["alias_package"] != item["source_package"]:
        source += f"（软链在 {item['alias_package']}）"
    return source


def support_sources_text(plan, support):
    """附件的 SOURCES.txt：每个包 / 证书 / 模板的来源、版本、字节数、sha256。内容只跟数据有关（不写日期和会自指的合计），--check 才能逐字节比。"""
    template_bytes = support["files"][INI_TEMPLATE_REL]
    cert_bytes = support["files"][CERT_REL]
    ext_names = template_extensions(plan["extensions"])
    package_lines = []
    for name in plan["packages"]:
        info = plan["all_packages"][name]
        package_lines.append(
            f"  {name}  {info['version']}  {info['bytes']} 字节  sha256 {info['sha256']}\n"
            f"    file: {info['filename']}\n"
            + "".join(f"    url:  {url}\n" for url in urls_for(info))
        )
    dropped_rows = []
    for key in OPTIONAL_ORDER:
        if key in plan["dropped_reasons"]:
            dropped_rows.append(f"{OPTIONAL_PACKAGES[key]}（{plan['dropped_reasons'][key]}）")
    dropped = "、".join(dropped_rows) if dropped_rows else "（无）"
    data_stats = plan["data_stats"]
    data_rule_lines = []
    for item in DATA_RULES:
        rule = item["rule"]
        if "exact" in rule:
            data_rule_lines.append(f"exact {rule['exact']} -> {rule['dest']}（mode 0o{rule['mode']:o}）：{item['why']}")
        else:
            exclude = "、".join(rule.get("exclude", ())) or "（无）"
            data_rule_lines.append(f"subtree {rule['subtree']} -> {rule['dest']}（exclude: {exclude}）：{item['why']}")
    aliases = data_stats.get("aliases", [])
    alias_skipped = data_stats.get("alias_skipped", [])
    alias_lines = "\n".join(
        f"    usr/share/zoneinfo/{item['path']}  sha256 {item['sha256']}  ({item['bytes']} 字节) <- {alias_line_text(item)}"
        for item in aliases
    ) or "    （无）"
    alias_skipped_summary = alias_skipped_text(alias_skipped)
    legacy_aliases = [item for item in aliases if item.get("alias_package") == "tzdata-legacy"]
    legacy_skipped = [item for item in alias_skipped if item.get("package") == "tzdata-legacy"]
    data_rule_text = "\n  ".join([
        "、".join(data_stats["packages"]) + "（Debian php8.4 的 0006/0020 补丁把 ZONEINFO_PREFIX 写死为 /usr/share/zoneinfo；"
        "ext/date/lib/parse_tz.c 的 create_location_table 读 zone.tab，map_tzfile / timelib_timezone_id_is_valid 读 %s，"
        "create_zone_index 递归 scandir/stat 读 %s/%s；启动器用清单条目的 redirect 把这个目录指到工具目录）",
    ] + ["    " + line for line in data_rule_lines] + [
        "    为什么不取 posix/、right/：同一批数据的 Leap 秒变体（trixie 的 tzdata 没有这两棵，tzdata-legacy 的 436 个真文件全在 right/ 下）；"
        "tzdata.zi、leap-seconds.list、leapseconds、iso3166.tab、zone1970.tab、zonenow.tab PHP 源码都不读；"
        "localtime、posixrules 是软链，解包器不落盘。",
        f"    两个数据包里共 {len(aliases) + len(alias_skipped)} 条软链，解包器一条都不落盘；其中 {len(aliases)} 条（tzdata {len(aliases) - len(legacy_aliases)} 条 + "
        f"tzdata-legacy {len(legacy_aliases)} 条）指向包内真 tzfile，复制到附件（共 {data_stats.get('alias_bytes', 0)} 字节）；"
        f"没补的 {len(alias_skipped)} 条：{alias_skipped_summary}。",
        "    Etc/UTC 本身是真文件，按原路径落盘；UTC 是它的软链别名，由附件复制一份（两个名字都在）。",
        "    tzdata-legacy：包里 zoneinfo 的真文件 436 个全在 right/ 下（已排除），没有可按 subtree 落的真 tzfile，所以清单里只取它的 copyright；"
        f"{len(legacy_aliases)} 个老时区名软链（US/Pacific、Japan、PRC 等）复制目标（目标都在 tzdata 主包）到附件。",
    ])
    data_pkg_files, data_pkg_bytes = data_stats["taken_for_package"].get("tzdata", (0, 0))
    legacy_pkg_files, legacy_pkg_bytes = data_stats["taken_for_package"].get("tzdata-legacy", (0, 0))
    return f"""外置 PHP 8.4（「设置 → CLI」里的「PHP（外置）」，清单名 php，files/cli/php/）自带的附件，随引擎包带；装 PHP 时由安装器（engine/cli/install.mjs 的
copySupport）叠进 files/cli/php/ 下同样相对的位置（原样拷，全是普通文件 0644，没有软链，没有可执行文件）。
由 tools/build-php-packages.py 生成（和 engine/cli/php-packages.mjs 同一个生成器），不要手改：python3 -I tools/build-php-packages.py --check 会逐字节核。

{INI_TEMPLATE_REL}   {sha256(template_bytes)}  ({len(template_bytes)} 字节)
  PHP 唯一的配置来源（清单 env 设 PHP_INI_SCAN_DIR={{tool}}/etc/php/conf.d；没有主 php.ini）。由生成器按收进来的扩展生成：
    扩展：{'、'.join(ext_names) or '（无）'}
    extension_dir="{{tool}}/lib/php/20240924"；sys_temp_dir="{{home}}/tmp"
    opcache：zend_extension=opcache.so、opcache.enable_cli=0、opcache.jit=off、opcache.lockfile_path="{{home}}/tmp"
    openssl.cafile / curl.cainfo 都指向 "{{tool}}/etc/ssl/cacert.pem"
    user_agent="PHP/8.4"：PHP 的 http 流默认不发 User-Agent（ext/standard/http_fopen_wrapper.c），阿里云镜像 / GitHub 接口会 403
  不设 date.timezone：PHP 8.4 默认就是 UTC，也不读 TZ 环境变量（ext/date/php_date.c）；脚本要用本地时间就
  date_default_timezone_set(...) 或用 DateTimeZone。不设 memory_limit：PHP 8.4 CLI 在没有任何 php.ini 时的内置默认是 128M
  （php-src php-8.4.29 的 main/main.c 里 PHP_INI_ENTRY("memory_limit", "128M", PHP_INI_ALL, OnChangeMemoryLimit)；
   sapi/cli/php_cli.c 没有为 CLI 改它），真机核过 php -r 输出 128M。
  Debian 13 的 php8.4-common 包里没有 filter.so / filter.ini（filter 编在 CLI 二进制里），所以扩展列表里没有 filter。
  这次可选扩展：没带的 {dropped}。

{CERT_REL}   {sha256(cert_bytes)}  ({len(cert_bytes)} 字节)
  从 engine/cli-certs/cacert.pem 逐字节拷过来（同一个 sha256）。来源：{CERT_SOURCE_URL}（curl 官方从 Mozilla 的
  certdata.txt 抽出来的公共 CA 根证书包；MPL-2.0），由 tools/fetch-ca-bundle.mjs 取并核对字节数 / sha256。
  为什么要带：安卓上没有 /etc/ssl/cert.pem，PHP 的 openssl 扩展和 curl 扩展默认找不到 CA 包；模板里用
  openssl.cafile / curl.cainfo 把它们指到这里（只读、公开的根证书，不含秘密）。

固定路径数据（不在 NEEDED 闭包里；PHP 按编进二进制的绝对路径读系统时区库）：
  {data_rule_text}
  实际取到（不含 copyright）：{data_stats['files']} 个文件、{data_stats['bytes']} 字节；tzdata 包总共 {data_pkg_files} 个文件 / {data_pkg_bytes} 字节；tzdata-legacy 包 {legacy_pkg_files} 个文件 / {legacy_pkg_bytes} 字节（只有 copyright）。

时区别名（附件，安装时叠进工具目录的 usr/share/zoneinfo/；解包器不落软链，所以把目标文件内容复制一份）：
  共 {len(aliases)} 个文件、{data_stats.get('alias_bytes', 0)} 字节。每个文件都来自目标所在包里的真 tzfile（「tzdata 包里的 <目标> 复制」）：
{alias_lines}
  没补的软链（{len(alias_skipped)} 条）：{alias_skipped_summary}。

包（Debian 13 trixie arm64；主池 / 安全池索引里最高的那个；每个包的来源（主池四家 / 安全池五家）和 php-packages.mjs 的 urls 一致）：
{''.join(package_lines)}
由 engine/glibc241/ 那套提供、不在清单里的包：{'、'.join(sorted(GLIBC241_PACKAGES))}。
没取的扩展：php8.4-common 里的 {'、'.join(EXCLUDED_EXTENSIONS['php8.4-common'])}（System V IPC / 共享内存 / FFI 在手机上用不了或不开）。
依赖闭包里没有 NEEDED ELF、因而没进清单的包（安装时不下也不落盘；生成时为了核 NEEDED 会下到本机缓存）：{'、'.join(plan['unused_packages']) or '（无）'}。

许可证
  PHP 与各扩展：PHP-3.01（附带的组件许可见 LICENSES/php8.4-common_copyright 和各库的 copyright）。
  依赖库：各自许可见 LICENSES/<包>_copyright（Debian 的 php8.4-* 包 usr/share/doc 是软链，共用 php8.4-common 的那一份）。
  CA 证书包：MPL-2.0（{CERT_SOURCE_URL}）。
"""


def build_support(plan):
    """生成附件 php-support/ 的全部内容。返回 {files: {相对路径: 字节}, ...}。"""
    template = build_ini_template(plan["extensions"]).encode("utf-8")
    problem = template_problems(template.decode("utf-8"))
    if problem:
        fail(problem)
    if not CERT_FILE.is_file():
        fail(f"找不到 {CERT_FILE}（公共 CA 根证书包）")
    cert = CERT_FILE.read_bytes()
    files = {
        INI_TEMPLATE_REL: template,
        CERT_REL: cert,
    }
    pick_dests = {dest for entries in plan["taken"].values() for dest, _path, _size in entries}
    alias_files = (plan.get("data_stats") or {}).get("alias_files", {})
    for rel, data in sorted(alias_files.items()):
        if rel in pick_dests:
            fail(f"附件里的时区别名 {rel} 和 pick 的落盘路径撞了：copySupport 会报冲突")
        files[rel] = data
    support = {"files": files}
    files[SOURCES_REL] = support_sources_text(plan, support).encode("utf-8")
    return support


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
    """把附件写进 engine/cli/php-support/：已经一字不差、权限也对的文件不动，其余的逐个原子替换。"""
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


# ── 算清单 ──────────────────────────────────────────────────────────────────────────────────────────────────────

def selected_extensions_for(package_names):
    """选定在清单里的 PHP 包各自要加载哪些扩展名（按包顺序）。"""
    extensions = {}
    selected = []
    for name in sorted(package_names, key=order_key):
        if name not in EXTENSIONS:
            continue
        for ext in EXTENSIONS[name]:
            selected.append(ext)
            extensions[ext] = name
    return selected


def build_plan(selected_keys, packages, provides, all_debs, allow_download, dropped_reasons=None, enforce_version_limits=True):
    """按选定的可选扩展算一份完整的计划（候选包、NEEDED 闭包、pick、license、附件、校验、字节数）。"""
    dropped_reasons = dict(dropped_reasons or {})
    target_php = list(PHP_PACKAGES) + [OPTIONAL_PACKAGES[key] for key in selected_keys]
    candidate_names, parents = dependency_closure(target_php, packages, provides)
    # 只解析这次用到的候选包（运行生成时 all_debs 可以是所有可选的并集；--check 只给选中的那些）。
    debs = {}
    for name in sorted(candidate_names):
        if name in GLIBC241_PACKAGES:
            continue
        deb = all_debs.get(name)
        if deb is None:
            info = packages[name]
            deb = Deb(name, info, allow_download)
            all_debs[name] = deb
        debs[name] = deb

    # 固定路径数据包（tzdata 等）：不靠 NEEDED，单独确保它的 .deb 已解析（即使不在依赖闭包里）。
    data_package_names = sorted({item["package"] for item in DATA_RULES} | {item["package"] for item in DATA_ALIAS_RULES})
    for name in data_package_names:
        if name in GLIBC241_PACKAGES:
            fail(f"固定路径数据包 {name} 和 glibc241 提供的包撞名了")
        if name not in packages:
            fail(f"固定路径数据包 {name} 不在索引里")
        if name not in debs:
            deb = all_debs.get(name)
            if deb is None:
                deb = Deb(name, packages[name], allow_download)
                all_debs[name] = deb
            debs[name] = deb

    # 库名 -> [(包, 包内路径)]：包里的 .so 真文件和软链（只用来找真文件；解包器不落软链）。
    index = {}
    for name in sorted(debs):
        for path, entry in debs[name].entries.items():
            if path.startswith(PHP_EXT_DIR_IN_DEB + "/"):
                continue  # PHP 扩展 .so 不是给别的 ELF 当共享库找的
            if entry.kind in ("f", "l") and in_lib_dir(path):
                index.setdefault(posixpath.basename(path), []).append((name, path))

    def provider(needed, who):
        """一个 NEEDED 名落在哪儿：('glibc241', 名字) / ('package', 包, 真文件路径)；哪儿都没有返回 None。"""
        if needed in GLIBC241_LIB_SET:
            return ("glibc241", needed)
        finals = set()
        for name, path in index.get(needed, []):
            real = debs[name].resolve(path)
            if real is not None:
                finals.add((name, real))
        if not finals:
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

    # 入口 + 选中的扩展 .so
    selected_ext_names = selected_extensions_for(target_php)
    php_ext_files = []  # (package, path, ext_name)
    for package_name in sorted(EXTENSIONS, key=order_key):
        if package_name not in target_php:
            continue
        deb = debs.get(package_name)
        if deb is None:
            fail(f"清单里有 {package_name} 但候选包里没有")
        for ext in EXTENSIONS[package_name]:
            path = f"{PHP_EXT_DIR_IN_DEB}/{ext}.so"
            entry = deb.entries.get(path)
            if entry is None or entry.kind != "f":
                fail(f"{package_name} 包里没有扩展 {path}（或者不是真文件）")
            if path not in deb.elves:
                fail(f"{package_name}:{path} 不是 ELF")
            php_ext_files.append((package_name, path, ext))

    # 核过包里没有 filter.so：规则里不取它，若包里出现了要提醒改规则。
    common_deb = debs.get("php8.4-common")
    if common_deb is not None and f"{PHP_EXT_DIR_IN_DEB}/filter.so" in common_deb.entries:
        fail("php8.4-common 里竟然有 filter.so：扩展规则要跟着改（原规则以为没有）")
    for package_name, excluded in EXCLUDED_EXTENSIONS.items():
        deb = debs.get(package_name)
        if deb is None:
            continue
        for ext in excluded:
            path = f"{PHP_EXT_DIR_IN_DEB}/{ext}.so"
            if path in deb.entries and (package_name, ext) in [(p, e) for p, _x, e in php_ext_files]:
                fail(f"故意不取的扩展 {package_name}:{ext} 被选进来了")

    entry_deb = debs.get("php8.4-cli")
    if entry_deb is None:
        fail("候选包里没有 php8.4-cli")
    entry_elf = entry_deb.elves.get(ENTRY_IN_DEB)
    if entry_elf is None:
        fail(f"php8.4-cli 包里没有 {ENTRY_IN_DEB}（或者它不是 ELF）")

    # NEEDED 闭包：从 bin/php 和所有扩展 .so 出发。
    libs = {}
    missing = {}
    queue = [("php8.4-cli", ENTRY_IN_DEB, entry_elf)] + [
        (package_name, path, debs[package_name].elves[path]) for package_name, path, _ext in php_ext_files
    ]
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
                if libs[key]["name"] != needed:
                    fail(f"{where[1]}:{where[2]} 同时被当成 {libs[key]['name']} 和 {needed} 用，没法按一个名字落盘")
                libs[key]["via"].add(who)
                continue
            lib_elf = debs[where[1]].elves.get(where[2])
            if lib_elf is None:
                fail(f"{who} 需要的 {needed} 落到了 {where[1]}:{where[2]}，可它不是 ELF")
            libs[key] = {"name": needed, "via": {who}, "elf": lib_elf}
            queue.append((where[1], where[2], lib_elf))
    if missing:
        fail("NEEDED 闭包闭不上（清单的包里没有、glibc241 名单里也没有）："
             + "、".join(f"{needed}（{'、'.join(sorted(who))} 要）" for needed, who in sorted(missing.items())))

    # 每个包取什么
    picks = {}

    def add(package, rule):
        picks.setdefault(package, []).append(rule)

    add("php8.4-cli", {"exact": ENTRY_IN_DEB, "dest": ENTRY_DEST, "mode": 0o755})
    for package_name, path, ext in php_ext_files:
        add(package_name, {"exact": path, "dest": f"{PHP_EXT_DIR}/{ext}.so", "mode": 0o755})
    for (package_name, real), info in sorted(libs.items(), key=lambda item: (order_key(item[0][0]), item[1]["name"])):
        add(package_name, {"exact": real, "dest": f"lib/{info['name']}", "mode": 0o755})
    for item in DATA_RULES:
        add(item["package"], dict(item["rule"]))
    # 只有别名（没有可按 subtree 落的真文件）的数据包也要进清单：保证 picks 里有它，许可循环会加 copyright。
    for item in DATA_ALIAS_RULES:
        picks.setdefault(item["package"], [])

    # 许可：每个被取到文件的包取它的 copyright；php8.4-* 的 doc 目录是到 php8.4-common 的软链，共用 common 的。
    license_sources = {}
    for package_name in sorted(picks, key=order_key):
        source = LICENSE_FROM.get(package_name, package_name)
        if source not in debs:
            fail(f"{package_name} 被取了文件，但它的 copyright 来源 {source} 不在候选包里")
        doc_path = f"usr/share/doc/{package_name}"
        if package_name in LICENSE_FROM:
            doc_entry = debs[package_name].entries.get(doc_path)
            if doc_entry is None or doc_entry.kind != "l" or doc_entry.link != source:
                fail(f"{package_name} 的 {doc_path} 不是指向 {source} 的软链（Debian 的打包变了？）：许可归属要重新核")
        copyright_path = f"usr/share/doc/{source}/copyright"
        if copyright_path not in debs[source].entries or debs[source].entries[copyright_path].kind != "f":
            fail(f"{package_name} 被取了文件，但 {source} 包里找不到普通文件 {copyright_path}")
        license_sources[source] = copyright_path
    for source, copyright_path in sorted(license_sources.items()):
        add(source, {"exact": copyright_path, "dest": f"LICENSES/{source}_copyright", "mode": 0o644})

    # 模拟解包器过一遍规则（exact 和 subtree 两种；和 extractDebPick 一样的匹配优先级：exact 优先，subtree 跳过已被 exact 匹配的源条目）
    problems, dests, owners, taken = [], {}, {}, {}
    for package_name in sorted(picks, key=order_key):
        deb = debs[package_name]
        rule_list = picks[package_name]
        exact_paths = {rule["exact"] for rule in rule_list if "exact" in rule}
        seen_exact, files = set(), []
        for rule in rule_list:
            if "exact" in rule:
                exact = rule["exact"]
                dest = rule["dest"]
                if not (dest_allowed(dest) and not dest.startswith("/") and ".." not in dest.split("/") and not dest.endswith("/")):
                    problems.append(f"{package_name}: 落盘路径 {dest} 不在 {' / '.join(DEST_PREFIXES)} 下或者写得不对")
                if exact in seen_exact:
                    problems.append(f"{package_name}: 同一条 exact 出现了两次（{exact}）——解包器第二条永远匹配不上，会报缺文件")
                seen_exact.add(exact)
                entry = deb.entries.get(exact)
                if entry is None or entry.kind != "f":
                    kind = entry.kind if entry is not None else "不存在"
                    problems.append(f"{package_name}: {exact} 不是包里的真文件（{kind}）——解包器会报缺文件 / 不落链")
                    continue
                files.append((dest, exact, entry.size))
                continue
            if "subtree" not in rule:
                problems.append(f"{package_name}: 规则既没有 exact 也没有 subtree：{rule}")
                continue
            subtree = rule["subtree"]
            dest_root = rule["dest"]
            if not (dest_allowed(dest_root) and not dest_root.startswith("/") and ".." not in dest_root.split("/") and not dest_root.endswith("/")):
                problems.append(f"{package_name}: 子树落盘路径 {dest_root} 不在 {' / '.join(DEST_PREFIXES)} 下或者写得不对")
            excludes = [glob_regex(pattern) for pattern in rule.get("exclude", ())]
            count = 0
            for path in sorted(deb.entries):
                if not inside(subtree, path):
                    continue
                if path in exact_paths:
                    continue  # exact 规则优先：extractDebPick 只走 exact，不再把它当子树文件取一遍
                entry = deb.entries[path]
                if entry.kind == "d":
                    continue
                if entry.kind != "f":
                    continue  # 解包器跳过软链 / 硬链；tzdata 里的软链别名（posix/right/、GMT、UTC 等）不落盘
                inner = path[len(subtree):].lstrip("/")
                if not inner:
                    continue
                if any(pattern.match(inner) for pattern in excludes):
                    continue
                dest = posixpath.join(dest_root, inner)
                if not (dest_allowed(dest) and not dest.startswith("/") and ".." not in dest.split("/") and not dest.endswith("/")):
                    problems.append(f"{package_name}: 子树落盘路径 {dest} 不在 {' / '.join(DEST_PREFIXES)} 下或者写得不对")
                files.append((dest, path, entry.size))
                count += 1
            if count == 0:
                problems.append(f"{package_name}: 子树 {subtree} 一个文件都没取到——解包器会报缺文件")
        for dest, exact, size in files:
            if dest in dests:
                problems.append(f"{dest} 被写了两遍（{owners[dest]} 和 {package_name}:{exact}）——后写的盖前面的")
            dests[dest] = (package_name, exact, size)
            owners[dest] = f"{package_name}:{exact}"
        taken[package_name] = files
    if problems:
        fail("pick 规则自己就对不上：\n  " + "\n  ".join(problems))

    # 装好之后的样子：ELF 硬要求
    elves = {}
    for dest, (package_name, path, size) in dests.items():
        if dest.startswith(("bin/", "lib/")):
            elf = debs[package_name].elves.get(path)
            elves[dest] = (package_name, path, elf)
    for dest, (package_name, path, elf) in sorted(elves.items()):
        label = f"{package_name}:{path}（->{dest}）"
        if elf is None:
            problems.append(f"{label} 不是 ELF")
            continue
        if elf.machine != EM_AARCH64:
            problems.append(f"{label} 不是 aarch64（machine={elf.machine}）")
        if dest == ENTRY_DEST:
            if elf.type not in (ET_DYN, ET_EXEC):
                problems.append(f"{label} 的 ELF 类型是 {elf.type}（入口必须是可执行 / PIE）")
            if elf.interp != INTERP:
                problems.append(f"{label} 的加载器是 {elf.interp!r}，不是 {INTERP}")
        else:
            if elf.type != ET_DYN:
                problems.append(f"{label} 的 ELF 类型是 {elf.type}（动态库必须是 ET_DYN）")
            if elf.interp is not None:
                problems.append(f"{label} 是动态库却带解释器 {elf.interp!r}")
        for values in (elf.rpath, elf.runpath):
            for item in values:
                if item.startswith("/"):
                    problems.append(f"{label} 有写死的绝对搜索路径：{item}")
        for needed in elf.needed:
            if needed in GLIBC241_LIB_SET:
                continue
            if not any(info["name"] == needed for info in libs.values()):
                problems.append(f"{label} 需要的 {needed} 既不在 lib/ 里，也不在 glibc241 名单里")

    providers = {info["name"]: info["elf"] for info in libs.values()}
    version_problems, highest, highest_where, others = check_versions(elves, providers, enforce=enforce_version_limits)
    problems.extend(version_problems)
    if problems:
        raise PlanRejected("装好之后的样子核不过：\n  " + "\n  ".join(sorted(problems)))

    # 对齐统计（不够 16384 不是否决项，只记录）
    low_align = []
    aligns = []
    for dest, (package_name, path, elf) in sorted(elves.items()):
        if elf is None:
            continue
        aligns.append(elf.align)
        if elf.align < PAGE_16K:
            low_align.append({"dest": dest, "package": package_name, "path": path, "align": elf.align})

    # 哪些候选包没被取任何文件（不进清单）
    picked_packages = [name for name in sorted(picks, key=order_key)]
    unused = sorted(set(candidate_names) - set(picked_packages) - set(GLIBC241_PACKAGES))
    # 没有进候选的依赖包说明依赖闭包没用到；保留给摘要。

    # 固定路径数据规则实际取了多少文件 / 字节（不含 copyright，那是许可证）
    data_files = []
    for package_name in data_package_names:
        roots = [item["rule"]["dest"] for item in DATA_RULES if item["package"] == package_name]
        for dest, path, size in taken.get(package_name, []):
            if any(dest == root or dest.startswith(root + "/") for root in roots):
                data_files.append((dest, path, size))
    # 固定路径数据里的软链别名（tzdata 的 UTC、GMT、Asia/Chongqing 等；tzdata-legacy 的 US/Pacific、Japan、PRC 等）：
    # 解包器不落软链，目标是真 tzfile 就把目标内容复制进附件（路径用软链自己的名字）。目标可以跨数据包解析
    # （tzdata-legacy 的软链目标都在 tzdata 主包里）；按数据包优先级（tzdata 在前）解析，重名的以已有（tzdata）为准。
    alias_files = {}
    alias_records = []
    alias_skipped = []
    data_priority = []
    for item in DATA_RULES:
        if item["package"] not in data_priority:
            data_priority.append(item["package"])
    for item in DATA_ALIAS_RULES:
        if item["package"] not in data_priority:
            data_priority.append(item["package"])
    # 合并的路径表（txdata 优先）：path -> (包名, Entry)
    combined_entries = {}
    for pkg in data_priority:
        deb = debs.get(pkg)
        if deb is None:
            fail(f"固定路径数据包 {pkg} 不在 debs 里")
        for path, entry in deb.entries.items():
            if path not in combined_entries:
                combined_entries[path] = (pkg, entry)

    def data_excludes(pkg, subtree):
        for data_item in DATA_RULES:
            rule = data_item["rule"]
            if data_item["package"] == pkg and rule.get("subtree") == subtree:
                return [glob_regex(pattern) for pattern in rule.get("exclude", ())]
        for alias_item in DATA_ALIAS_RULES:
            if alias_item["package"] == pkg and alias_item["subtree"] == subtree:
                return [glob_regex(pattern) for pattern in alias_item.get("exclude", ())]
        return []

    for item in DATA_ALIAS_RULES:
        package_name = item["package"]
        deb = debs.get(package_name)
        if deb is None:
            fail(f"时区别名规则要的包 {package_name} 不在 debs 里")
        subtree = item["subtree"]
        exclude_patterns = [glob_regex(pattern) for pattern in item.get("exclude", ())]
        skip_names = set(item.get("skip", ()))
        for path in sorted(deb.entries):
            if not inside(subtree, path):
                continue
            entry = deb.entries[path]
            if entry.kind != "l":
                continue
            rel = path[len(subtree):].lstrip("/")
            if not rel:
                continue
            if rel in skip_names:
                alias_skipped.append({"package": package_name, "path": rel, "link": entry.link, "why": "不是时区名（glibc 用的）"})
                continue
            if any(pattern.match(rel) for pattern in exclude_patterns):
                alias_skipped.append({"package": package_name, "path": rel, "link": entry.link, "why": "被 exclude 排除（posix/right 等）"})
                continue
            link = entry.link
            if "\0" in link:
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": "软链目标带空字节"})
                continue
            unified = link.replace("\\", "/")
            if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": "软链目标是绝对路径 / 包外"})
                continue
            candidate = posixpath.normpath(posixpath.join(posixpath.dirname(path), unified))
            if candidate == ".." or candidate.startswith("../"):
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": "软链目标逃出包外"})
                continue
            target_pair = combined_entries.get(candidate)
            if target_pair is None:
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": "软链目标不在数据包里"})
                continue
            target_pkg, target_entry = target_pair
            if target_entry.kind in ("l", "h"):
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": f"目标 {candidate} 也是软链 / 硬链"})
                continue
            if target_entry.kind != "f":
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": f"目标 {candidate} 不是普通文件"})
                continue
            if not inside(subtree, candidate):
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": f"目标 {candidate} 不在 {subtree} 里"})
                continue
            target_rel = candidate[len(subtree):].lstrip("/")
            target_excludes = data_excludes(target_pkg, subtree)
            if any(pattern.match(target_rel) for pattern in target_excludes):
                alias_skipped.append({"package": package_name, "path": rel, "link": link,
                                      "why": f"目标 {target_rel}（{target_pkg}）被 exclude 排除"})
                continue
            dest = f"{subtree}/{rel}"
            if dest in dests:
                alias_skipped.append({"package": package_name, "path": rel, "link": link,
                                      "why": f"和 pick 落盘路径撞了（{owners[dest]}，以已有为准）"})
                continue
            if dest in alias_files:
                alias_skipped.append({"package": package_name, "path": rel, "link": link, "why": "和已有别名重名（以 tzdata 为准）"})
                continue
            data = debs[target_pkg].read(candidate)
            alias_files[dest] = data
            alias_records.append({
                "alias_package": package_name, "path": rel, "dest": dest,
                "source_package": target_pkg, "target": target_rel, "link": link,
                "bytes": len(data), "sha256": sha256(data),
            })
    data_stats = {
        "packages": data_package_names,
        "files": len(data_files),
        "bytes": sum(size for _dest, _path, size in data_files),
        "taken_for_package": {
            name: (len(taken.get(name, [])), sum(size for _dest, _path, size in taken.get(name, [])))
            for name in data_package_names
        },
        "aliases": alias_records,
        "alias_files": alias_files,
        "alias_bytes": sum(len(data) for data in alias_files.values()),
        "alias_skipped": alias_skipped,
    }

    plan = {
        "optionals": list(selected_keys),
        "packages": picked_packages,
        "all_packages": {name: packages[name] for name in picked_packages},
        "picks": picks,
        "taken": taken,
        "libs": libs,
        "debs": debs,
        "candidate_names": candidate_names,
        "parents": parents,
        "unused_packages": unused,
        "extensions": selected_ext_names,
        "elfs": elves,
        "highest": highest,
        "highest_where": highest_where,
        "other_versions": others,
        "aligns": aligns,
        "low_align": low_align,
        "data_stats": data_stats,
        "dropped_optionals": [key for key in OPTIONAL_ORDER if key in dropped_reasons],
        "dropped_reasons": {key: dropped_reasons[key] for key in OPTIONAL_ORDER if key in dropped_reasons},
    }
    support = build_support(plan)
    plan["support"] = support
    extracted_bytes = sum(size for files in taken.values() for _dest, _path, size in files)
    extracted_files = sum(len(files) for files in taken.values())
    support_bytes = sum(len(data) for data in support["files"].values())
    plan["numbers"] = {
        "download": sum(packages[name]["bytes"] for name in picked_packages),
        "installed": extracted_bytes + support_bytes,
        "files": extracted_files + len(support["files"]),
        "extracted": extracted_bytes,
        "extracted_files": extracted_files,
        "support": support_bytes,
        "support_files": len(support["files"]),
    }
    if plan["numbers"]["installed"] > MAX_INSTALLED:
        fail(f"装好总量 {plan['numbers']['installed']} 字节超过 1 GiB 上限")
    return plan


# ── 出清单 ─────────────────────────────────────────────────────────────────────────────────────────────────────

def fingerprint(plan):
    """整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来再算一次 sha256（和 R / Octave 同一个算法）。"""
    return sha256("".join(
        f"{plan['all_packages'][name]['filename']} {plan['all_packages'][name]['sha256']}\n"
        for name in plan["packages"]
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


def render(plan, date, disabled_keys):
    names = plan["packages"]
    support = plan["support"]
    numbers = plan["numbers"]
    numbers["fingerprint"] = fingerprint(plan)
    flags = "".join(f" --without-{key}" for key in OPTIONAL_ORDER if key in disabled_keys)
    lines = []
    w = lines.append
    w("// 外置 PHP 8.4（Debian 13 trixie 官方包）的包清单：Debian 13 arm64 main / trixie-security 里的 {} 个 .deb，装的时候在设备上".format(len(names)))
    w("// 逐包下载、校验、只取要的文件（和 curl / R / Octave 同一个装法，archive: \"deb-pick\"）。不自己托管，不用任何私有桶。")
    w("//")
    w(f"// 由 {GENERATOR} 生成（{date}），不要手改：要改规矩改生成器，再重新生成。")
    w(f"//   生成：python3 -I {GENERATOR}{flags}")
    w(f"//   核对：python3 -I {GENERATOR} --check")
    w("//")
    w("// 这一档：Debian 13（trixie）+ PHP 8.4 + engine/glibc241（glibc 2.41）；旧的 bookworm / glibc 2.36 档已取消，生成器不再提供 --suite。")
    w("//")
    w("// 用法：state.mjs 的 php 条目写 archive: \"deb-pick\"、packages: PHP_PACKAGES；bytes / installedBytes / sha256 用下面导出的常量。")
    w("// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。")
    w("// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径（exact / subtree；软链一律不落盘）：")
    w("//   { exact: \"包内路径\", dest: \"工具目录里的相对路径\", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字")
    w("//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。")
    w("//   { subtree: \"包内前缀\", dest, exclude?: [glob…] }          取子树里的普通文件；exclude 按子树内相对路径比。tzdata 用它取时区文件。")
    w("// 来源（主池四家、安全池五家，按这个顺序写；同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：")
    for base in MAIN_BASES:
        w(f"//   主池   {base}")
    for base in SECURITY_BASES:
        w(f"//   安全池 {base}")
    w("//   版本取「主池和安全池索引里最高的那一个」；落在主池的包用主池四家拼 URL，落在安全池的用安全池五家拼 URL。")
    w("//   镜像同步有先后（安全池尤其如此；实测 huawei / tuna 有时比 deb / aliyun 晚几个小时），由 --verify-sources 逐条 HEAD 实测。")
    w("//")
    w("// 装好之后的布局（PHP_INI_SCAN_DIR 指 {tool}/etc/php/conf.d，没有主 php.ini）：")
    w("//   bin/php                                          入口（php8.4-cli 包里的 usr/bin/php8.4）")
    w(f"//   lib/php/{PHP_ABI}/<扩展>.so                      {len(plan['extensions'])} 个扩展（{'、'.join(sorted(plan['extensions']))}）")
    w(f"//   lib/<NEEDED 名>                                  {len(plan['libs'])} 个依赖库平铺（glibc241 那套已有的不收）")
    w("//   etc/php/conf.d/zz-zcode.ini                      附件模板展开（extension_dir、extension=…、opcache、临时目录、证书路径）")
    w("//   etc/ssl/cacert.pem                               附件里的公共 CA 根证书包")
    data_stats = plan.get("data_stats") or {}
    aliases = data_stats.get("aliases", [])
    w(f"//   usr/share/zoneinfo/**                          固定路径时区数据（{'、'.join(data_stats.get('packages', []))}，pick {data_stats.get('files', 0)} 个文件 / {data_stats.get('bytes', 0)} 字节")
    w(f"//                                                   + 附件别名 {len(aliases)} 个文件 / {data_stats.get('alias_bytes', 0)} 字节；不是 NEEDED 进来的，")
    w("//                                                   启动器按清单条目的 redirect 把 /usr/share/zoneinfo 指到这里）")
    w("//   LICENSES/<包>_copyright                          每个被取的包的 copyright 原文")
    w("//   SOURCES.txt                                      附件的来源说明（含每个包的来源、版本、字节数、sha256）")
    w("//")
    w("// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：")
    w(f"//   包数 {len(names)}：从 bin/php 和 {len(plan['extensions'])} 个扩展 .so 按 NEEDED 逐层算闭包，真正被取到文件的才在清单里；")
    w("//     glibc241（engine/glibc241/）里已有的库不取、由它提供（libc6 / libgcc-s1 / libstdc++6 / libatomic1 / zlib1g / libexpat1 /")
    w("//     libzstd1 / liblzma5 / libbz2-1.0 这些包不进清单）；另加固定路径数据包 tzdata、tzdata-legacy（不是 NEEDED，见下面）。")
    w(f"//   PHP_DOWNLOAD_BYTES = {numbers['download']}    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。")
    w(f"//   PHP_INSTALLED_BYTES = {numbers['installed']}    = 从包里取的 {numbers['extracted']} + 附件的 {numbers['support']}：")
    w("//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/php-support/ 里全部文件的字节数（装的时候都落进工具目录）。")
    w(f"//   PHP_INSTALLED_FILES = {numbers['files']}    = 从包里取的 {numbers['extracted_files']} 个 + 附件的 {numbers['support_files']} 个。")
    w(f"//   PHP_PACKAGES_SHA256 = {numbers['fingerprint']}")
    w("//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave 同一个算法；")
    w("//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。")
    w("//")
    all_opts = [key for key in OPTIONAL_ORDER]
    included = [key for key in all_opts if key in plan["optionals"]]
    dropped = [key for key in all_opts if key not in plan["optionals"]]
    w("// 可选扩展（默认都收；装好总量超过 150 MB 时从 gd 往前自动去掉；某个可选自己的库核不过上限时去掉它）：")
    w("//   收了的：" + ("、".join(OPTIONAL_PACKAGES[key] for key in included) or "无"))
    w("//   没收的：" + ("、".join(
        OPTIONAL_PACKAGES[key] + "（" + plan["dropped_reasons"].get(key, "未收") + "）" for key in dropped
    ) or "无"))
    w("//")
    w("// 固定路径数据（tzdata + tzdata-legacy，不在 NEEDED 闭包里）：")
    w("//   PHP 的 Debian 补丁（0006 / 0020）把系统时区库路径写死为 /usr/share/zoneinfo：create_location_table 读 zone.tab，")
    w("//   map_tzfile / timelib_timezone_id_is_valid 读 /usr/share/zoneinfo/%s，create_zone_index 递归读 /usr/share/zoneinfo/%s/%s；")
    w("//   启动器按清单条目的 redirect 把 /usr/share/zoneinfo 重定向到工具目录的 usr/share/zoneinfo。")
    for item in DATA_RULES:
        rule = item["rule"]
        if "exact" in rule:
            w(f"//   exact {rule['exact']} -> {rule['dest']}（0o{rule['mode']:o}）：{item['why']}")
        else:
            w(f"//   subtree {rule['subtree']} -> {rule['dest']}，exclude：{'、'.join(rule.get('exclude', ()))}")
            w(f"//     {item['why']}")
    w("//   posix/、right/（Leap 秒重复变体；trixie 在 tzdata-legacy 里，本包没有）、tzdata.zi、leap-seconds.list、leapseconds、")
    w("//   iso3166.tab、zone1970.tab、zonenow.tab、localtime、posixrules 都不取（PHP 源码不读这些；localtime/posixrules 是软链）。")
    w(f"//   Etc/UTC 真文件按原路径落盘；两个数据包共 {len(aliases) + len(data_stats.get('alias_skipped', []))} 条软链解包器不落盘：")
    w(f"//   {len(aliases)} 条指向真 tzfile 的别名（tzdata 的 UTC、GMT、Etc/UCT、Asia/Chongqing 等 + tzdata-legacy 的 US/Pacific、Japan、PRC、GB 等）")
    w(f"//   复制目标内容到附件 usr/share/zoneinfo/<别名路径>（{data_stats.get('alias_bytes', 0)} 字节，见 SOURCES.txt）；")
    w(f"//   没补的：{alias_skipped_text(data_stats.get('alias_skipped', []))}。")
    w("//   tzdata-legacy 的 436 个 zoneinfo 真文件全在 right/ 下（已排除），没有可按 subtree 落的真 tzfile，清单里只取 copyright + 附件别名。")
    w("//")
    w("// 不可用的东西（没带就是没带，不要换路子去凑）：")
    w("//   · php8.4-common 里的 ffi.so 不取（FFI 能调任意系统调用，不开）；shmop.so / sysvmsg.so / sysvsem.so / sysvshm.so 不取")
    w("//     （System V IPC / 共享内存在安卓的系统调用白名单里过不去）。")
    w("//   · Debian 13 的 php8.4-common 包里没有 filter.so / filter.ini（filter 编在 CLI 二进制里），所以没有 filter 这个扩展文件。")
    w("//   · fpm / apache / phpdbg / pear / dev 包不收。")
    w("//")
    w(f"// 附件 engine/cli/{SUPPORT_NAME}/（也是这个生成器产出的；清单条目写 support: \"{SUPPORT_NAME}\"，安装器的 copySupport 把它原样叠进")
    w(f"//   工具目录，{numbers['support_files']} 个文件、{numbers['support']} 字节，都算在上面的装好字节数里）：")
    w(f"//   {INI_TEMPLATE_REL}")
    w("//     PHP 唯一的配置来源（清单 env 设 PHP_INI_SCAN_DIR={tool}/etc/php/conf.d）。安装时去掉 .tmpl，把 {tool} / {home} 展开。")
    w("//     extension_dir、extension=…、zend_extension=opcache.so、opcache.enable_cli=0 / jit=off / lockfile_path={home}/tmp、")
    w("//     sys_temp_dir={home}/tmp、openssl.cafile / curl.cainfo 指向 {tool}/etc/ssl/cacert.pem、user_agent=\"PHP/8.4\"")
    w("//     （PHP 的 http 流默认不发 User-Agent，阿里云镜像 / GitHub 接口会 403）。")
    w("//     不设 date.timezone：PHP 8.4 默认就是 UTC，也不读 TZ 环境变量（ext/date/php_date.c）；脚本要本地时间就")
    w("//     date_default_timezone_set(...) 或用 DateTimeZone。不设 memory_limit：PHP 8.4 CLI 在没有任何 php.ini 时的内置默认是 128M")
    w("//     （php-src php-8.4.29 的 main/main.c；sapi/cli/php_cli.c 没有为 CLI 改它），真机核过 php -r 输出 128M。")
    w(f"//   {CERT_REL}")
    w("//     从 engine/cli-certs/cacert.pem 原样拷（curl.se 的公共 CA 根证书包，MPL-2.0）。")
    w("//   SOURCES.txt：每个包的来源、版本、字节数、sha256，证书包的来源，模板的说明，时区别名的来源。")
    w("//")
    if plan["low_align"]:
        w(f"// LOAD 段对齐 < 16384 的 ELF：{len(plan['low_align'])}/{len(plan['elfs'])} 个（不是否决项，如实列出）：")
        for item in plan["low_align"]:
            w(f"//   {item['dest']}（{item['package']}:{item['path']}）align={item['align']:#x}")
    else:
        w(f"// LOAD 段对齐：{len(plan['elfs'])}/{len(plan['elfs'])} 个 ELF 都 >= 16384（最小 {min(plan['aligns']):#x}）。" if plan["aligns"] else "// LOAD 段对齐：没有 ELF。")
    top_versions = plan["highest"]
    version_bits = []
    for prefix in ("GLIBC", "GLIBCXX", "CXXABI"):
        if prefix in top_versions:
            version_bits.append(f"{prefix} 最高要 {top_versions[prefix]}")
    if version_bits:
        w("// 符号版本：需求上限 GLIBC_2.41 / GLIBCXX_3.4.33 / CXXABI_1.3.15；" + "；".join(version_bits) + "（都核过）。")
    w("//")
    w("// 没验的：电脑上只能做静态核对（ELF、闭包、符号版本上限）；PHP 在手机上起不起得来、扩展加载、证书、DNS、临时目录、内存，要真机验。")
    w("")
    w(f'export const PHP_PACKAGES_SHA256 = "{numbers["fingerprint"]}";')
    w(f"export const PHP_DOWNLOAD_BYTES = {numbers['download']};")
    w(f"export const PHP_INSTALLED_BYTES = {numbers['installed']};")
    w(f"export const PHP_INSTALLED_FILES = {numbers['files']};")
    w("")
    w("export const PHP_PACKAGES = [")
    for name in names:
        info = plan["all_packages"][name]
        w("  {")
        w(f"    file: {json.dumps(info['filename'])},")
        w("    urls: [")
        for url in urls_for(info):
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
    match = re.search(r"^//   生成：python3 -I " + re.escape(GENERATOR) + r"(.*)$", text, re.M)
    if match is None:
        fail("产物头部没有「生成：…」那一行：不是这个生成器出的")
    flags = match.group(1).split()
    disabled = set()
    for index, token in enumerate(flags):
        if token == "--without" and index + 1 < len(flags):
            disabled.add(flags[index + 1])
        elif token.startswith("--without-"):
            disabled.add(token[len("--without-"):])
    for key in disabled:
        if key not in OPTIONAL_PACKAGES:
            fail(f"产物头部里记了不认识的 --without-{key}")
    date = re.search(r"生成（(\d{4}-\d{2}-\d{2})）", text)
    if date is None:
        fail("产物头部没有生成日期")
    return disabled, date.group(1)


# ── 主流程 ───────────────────────────────────────────────────────────────────────────────────────────────────────

def load_all_debs(plan_packages, packages, provide_map, all_debs, allow_download):
    for name in sorted(plan_packages):
        if name in GLIBC241_PACKAGES:
            continue
        if name not in all_debs:
            all_debs[name] = Deb(name, packages[name], allow_download)


def choose_optionals(disabled, packages, provides, all_debs, allow_download):
    """从所有可选里去掉显式 --without- 的，再按版本上限 / 装好总量 <= 150 MB 去掉不能收的（从后往前）。返回 (选中的 keys, 最终 plan, 截断日志)。"""
    remaining = [key for key in OPTIONAL_ORDER if key not in disabled]
    dropped_reasons = {key: f"--without-{key} 显式关掉" for key in OPTIONAL_ORDER if key in disabled}
    notes = []
    while True:
        target = list(PHP_PACKAGES) + [OPTIONAL_PACKAGES[key] for key in remaining]
        candidate_names, _parents = dependency_closure(target, packages, provides)
        load_all_debs(candidate_names, packages, provides, all_debs, allow_download)
        try:
            plan = build_plan(remaining, packages, provides, all_debs, allow_download, dropped_reasons)
        except PlanRejected as error:
            if not remaining:
                fail(str(error))
            dropped = remaining.pop()
            detail = "；".join(
                line.strip() for line in str(error).splitlines()
                if line.strip() and "装好之后的样子核不过" not in line
            ) or str(error)
            reason = "版本上限 / ELF 校验没过：" + detail
            dropped_reasons[dropped] = reason
            notes.append(f"可选 {OPTIONAL_PACKAGES[dropped]} 没收：{reason}")
            continue
        if plan["numbers"]["installed"] <= OPTIONAL_LIMIT or not remaining:
            return remaining, plan, notes
        dropped = remaining.pop()
        reason = "装好总量超过 150 MB 自动去掉"
        dropped_reasons[dropped] = reason
        notes.append(f"装好总量 {plan['numbers']['installed']} 字节（{mb(plan['numbers']['installed'])}）超过 150 MB，去掉最后一个可选 {OPTIONAL_PACKAGES[dropped]}")


def print_summary(plan, numbers, extra_notes):
    log()
    log(f"包 {len(plan['packages'])} 个；下载 {numbers['download']} 字节（{mb(numbers['download'])}）；"
        f"装好 {numbers['installed']} 字节（{mb(numbers['installed'])}）、{numbers['files']} 个文件")
    log(f"扩展 {len(plan['extensions'])} 个：{'、'.join(plan['extensions'])}")
    log(f"依赖库 {len(plan['libs'])} 个平铺在 lib/；候选依赖闭包 {len(plan['candidate_names'])} 个包，"
        f"其中没被取到文件、不进清单的 {len(plan['unused_packages'])} 个：{'、'.join(plan['unused_packages'])}")
    data_stats = plan.get("data_stats") or {}
    if data_stats.get("packages"):
        log(f"固定路径数据（不在 NEEDED 闭包里）{ '、'.join(data_stats['packages']) }：{data_stats['files']} 个文件、{data_stats['bytes']} 字节")
        aliases = data_stats.get("aliases", [])
        skipped = data_stats.get("alias_skipped", [])
        log(f"时区别名（附件）：{len(aliases)} 个文件、{data_stats.get('alias_bytes', 0)} 字节；没补的软链 {len(skipped)} 条："
            + alias_skipped_text(skipped))
    if plan["dropped_optionals"]:
        log("可选扩展没收：" + "；".join(
            f"{OPTIONAL_PACKAGES[key]}（{plan['dropped_reasons'].get(key, '未收')}）" for key in plan["dropped_optionals"]
        ))
    for note in extra_notes:
        log(f"  {note}")
    log()
    log("每个包取了什么（落盘路径 <- 包内路径）：")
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
    log()
    log("符号版本最高需求：")
    for prefix in ("GLIBC", "GLIBCXX", "CXXABI"):
        if prefix in plan["highest"]:
            log(f"  {prefix}: {plan['highest'][prefix]}（{plan['highest_where'][prefix]}；上限 {VERSION_CEILINGS[prefix][1]}）")
    grouped = {}
    for version_name in plan["other_versions"]:
        prefix = version_name.split("_", 1)[0] if "_" in version_name else version_name
        current = grouped.get(prefix)
        if current is None or _verrevcmp(version_name, current) > 0:
            grouped[prefix] = version_name
    if grouped:
        log("  其他前缀（不在三个上限里，只统计）：" + "、".join(f"{prefix}={version}" for prefix, version in sorted(grouped.items())))
    log()
    log(f"ELF {len(plan['elfs'])} 个（入口 1、扩展 {len(plan['extensions'])}、依赖库 {len(plan['libs'])}）；"
        f"LOAD 对齐最小 {min(plan['aligns']):#x}" if plan["aligns"] else "ELF 0 个")
    if plan["low_align"]:
        log(f"  对齐 < 16384 的 {len(plan['low_align'])} 个：")
        for item in plan["low_align"]:
            log(f"    {item['dest']}（{item['package']}:{item['path']}）align={item['align']:#x}")
    else:
        log(f"  对齐 >= 16384：{len(plan['elfs'])}/{len(plan['elfs'])}（100%，最小 {min(plan['aligns']):#x}）")
    log()
    log("没进清单的候选依赖包（依赖闭包里没有 NEEDED ELF）：")
    if plan["unused_packages"]:
        log("  " + "、".join(plan["unused_packages"]))
    else:
        log("  （无）")


def optional_increments(base_plan, all_debs, packages, provides):
    """每个可选扩展单独加到必选上时，多下载 / 多装多少字节（相对必选）。"""
    rows = []
    base_download = base_plan["numbers"]["download"]
    base_installed = base_plan["numbers"]["installed"]
    for key in OPTIONAL_ORDER:
        target = list(PHP_PACKAGES) + [OPTIONAL_PACKAGES[key]]
        candidate_names, _ = dependency_closure(target, packages, provides)
        load_all_debs(candidate_names, packages, provides, all_debs, True)
        # 增量只是报数字：gd 会因为 libheif1 的 CXXABI_1.3.15 超过上限而进不了清单，这里仍然把它的增量算出来给主会话参考。
        plan = build_plan([key], packages, provides, all_debs, True, enforce_version_limits=False)
        rows.append({
            "key": key,
            "package": OPTIONAL_PACKAGES[key],
            "download_delta": plan["numbers"]["download"] - base_download,
            "installed_delta": plan["numbers"]["installed"] - base_installed,
            "total_download": plan["numbers"]["download"],
            "total_installed": plan["numbers"]["installed"],
        })
    return rows


def verify_sources(plan):
    """逐个包、逐个来源发 HEAD（有的服务器不支持 HEAD 就退回 Range GET），核对 200 且 Content-Length 等于 bytes。"""
    rows = []
    failures = 0
    for name in plan["packages"]:
        info = plan["all_packages"][name]
        for url in urls_for(info):
            method = "HEAD"
            status = None
            length = None
            error = None
            try:
                request = urllib.request.Request(url, method=method, headers={"User-Agent": "zcode-android-build-php-packages"})
                with urllib.request.urlopen(request, timeout=60) as response:
                    status = response.status
                    length = response.headers.get("Content-Length")
                if status == 405:
                    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-php-packages", "Range": "bytes=0-0"})
                    with urllib.request.urlopen(request, timeout=60) as response:
                        status = response.status
                        content_range = response.headers.get("Content-Range", "")
                        match = re.search(r"/(\d+)$", content_range)
                        length = match.group(1) if match else response.headers.get("Content-Length")
            except urllib.error.HTTPError as http_error:
                status = http_error.code
            except Exception as exc:  # noqa: BLE001
                error = str(exc)
            ok = status == 200 and length is not None and str(length).strip() == str(info["bytes"])
            if not ok:
                failures += 1
            rows.append({"package": name, "url": url, "status": status, "length": length, "bytes": info["bytes"], "ok": ok, "error": error})
    return rows, failures


def print_source_report(rows, failures):
    log()
    log(f"[来源实测] {len(rows)} 条（包 × 来源），通过 {len(rows) - failures} 条，不通过 {failures} 条：")
    for row in rows:
        mark = "OK  " if row["ok"] else "FAIL"
        detail = f"HTTP {row['status']}" if row.get("status") is not None else f"错误 {row.get('error')}"
        if row.get("length") is not None:
            detail += f"，Content-Length {row['length']}"
        if not row["ok"]:
            detail += f"（索引记的是 {row['bytes']}）"
        log(f"  {mark} {row['package']:24s} {row['url']}  {detail}")


def run(flags, out, verify, cached_index=False):
    disabled = set(flags)
    main_data, main_stanzas = fetch_index("main", not cached_index)
    sec_data, sec_stanzas = fetch_index("security", not cached_index)
    log(f"[索引] main {len(main_data)} 字节 / {len(main_stanzas)} 段；security {len(sec_data)} 字节 / {len(sec_stanzas)} 段")
    packages, provides = merge_indexes(main_stanzas, sec_stanzas)
    all_debs = {}
    selected, plan, notes = choose_optionals(disabled, packages, provides, all_debs, True)
    log(f"[计划] 可选扩展：{'、'.join(selected) or '（无）'}；显式关掉：{'、'.join(sorted(disabled)) or '（无）'}")
    if notes:
        for note in notes:
            log("  " + note)
    # 算每个可选的增量（相对必选）
    target = list(PHP_PACKAGES)
    candidate_names, _ = dependency_closure(target, packages, provides)
    load_all_debs(candidate_names, packages, provides, all_debs, True)
    base_plan = build_plan([], packages, provides, all_debs, True)
    increments = optional_increments(base_plan, all_debs, packages, provides)
    log("[可选增量] 相对必选扩展：")
    for row in increments:
        log(f"  {row['package']:16s} 多下载 {row['download_delta']:>9d} 字节（{mb(row['download_delta'])}），"
            f"多装 {row['installed_delta']:>9d} 字节（{mb(row['installed_delta'])}）")
    log(f"  必选合计：下载 {base_plan['numbers']['download']} 字节，装好 {base_plan['numbers']['installed']} 字节")
    text, numbers = render(plan, datetime.date.today().isoformat(), disabled)
    out.parent.mkdir(parents=True, exist_ok=True)
    temporary = out.with_name(f".{out.name}.tmp-{os.getpid()}")
    with open(temporary, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    os.replace(temporary, out)
    log(f"写到 {out}")
    write_support(plan["support"]["files"])
    log(f"附件写到 {SUPPORT_DIR}（{len(plan['support']['files'])} 个文件）")
    print_summary(plan, numbers, notes)
    if verify:
        rows, failures = verify_sources(plan)
        print_source_report(rows, failures)
    return 0


def check(flags, out):
    if not out.is_file():
        fail(f"{out} 不存在：先不带 --check 跑一次")
    existing = out.read_bytes()
    saved_disabled, date = header_options(existing.decode("utf-8"))
    for key in flags:
        if key not in saved_disabled:
            fail(f"--check 按产物头部记的参数核（关掉的是 {sorted(saved_disabled)}），命令行多给了 --without-{key}")
    log("[检查] 手上的 .deb 和索引：逐个核字节数和 sha256（不联网；缺的、对不上的在这里报）")
    _main_data, main_stanzas = fetch_index("main", False)
    _sec_data, sec_stanzas = fetch_index("security", False)
    packages, provides = merge_indexes(main_stanzas, sec_stanzas)
    all_debs = {}
    selected, plan, _notes = choose_optionals(saved_disabled, packages, provides, all_debs, False)
    text, numbers = render(plan, date, saved_disabled)
    log(f"[检查] 从缓存重新算：{len(plan['packages'])} 个包、下载 {numbers['download']} 字节、"
        f"装好 {numbers['installed']} 字节 / {numbers['files']} 个文件（其中附件 {numbers['support_files']} 个 / {numbers['support']} 字节）")
    log("[检查] 闭包、NEEDED、符号版本上限、解释器、pick 规则、模板占位符——都核过（有一条不过，上面就报错了，到不了这里）")
    if text.encode("utf-8") != existing:
        fail(f"{out} 和现在重新算出来的不一样（有人手改了，或者生成器 / 缓存 / 索引变了）：重新生成")
    problems = support_problems(plan["support"]["files"])
    if problems:
        fail(f"附件 {SUPPORT_DIR} 和现在重新生成的不一字不差（重新生成；多出来的文件要先删掉）：\n  " + "\n  ".join(problems))
    template_text = plan["support"]["files"][INI_TEMPLATE_REL].decode("utf-8")
    problem = template_problems(template_text)
    if problem:
        fail(problem)
    log(f"[检查] 附件 {SUPPORT_DIR}：{numbers['support_files']} 个文件，和现在重新生成的一字不差；模板占位符只有 {{tool}} / {{home}}")
    log(f"通过：{len(existing)} 字节，sha256 {sha256(existing)}")
    return 0


def main():
    parser = argparse.ArgumentParser(description="生成外置 PHP 8.4 的包清单 engine/cli/php-packages.mjs 和附件 engine/cli/php-support/")
    parser.add_argument("--check", action="store_true", help="只核对、不联网：缓存里的 .deb 和清单一致；产物和附件目录都和现在重新生成的一字不差")
    for key in OPTIONAL_ORDER:
        parser.add_argument(f"--without-{key}", action="store_true", help=f"不带可选扩展 {OPTIONAL_PACKAGES[key]}")
    parser.add_argument("--verify-sources", action="store_true", help="生成后逐个包、逐个来源 HEAD 核对（200 且字节数一致）")
    parser.add_argument("--cached-index", action="store_true", help="用缓存里的 Packages 索引生成、不重新拉（版本和上次生成时一字一样；不联网）")
    parser.add_argument("--out", type=Path, default=OUTPUT, help=f"产物（默认 {OUTPUT.relative_to(ROOT)}）")
    arguments = parser.parse_args()
    disabled = [key for key in OPTIONAL_ORDER if getattr(arguments, f"without_{key}")]
    out = arguments.out.expanduser().resolve()
    if arguments.check:
        return check(disabled, out)
    return run(disabled, out, arguments.verify_sources, arguments.cached_index)


if __name__ == "__main__":
    sys.exit(main())
