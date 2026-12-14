#!/usr/bin/env python3
# 外置 curl 的安装包：把 Debian 11（bullseye）arm64 官方源里的 curl 7.74.0 和它在 NEEDED 里写死带出来的 29 个共享库，
# 在电脑上重打包成一个确定性的 tar.gz（1.6.8）。
#
#   python3 -I tools/build-curl-package.py                 出包（.deb 不在手上就按下面钉死的地址下载到缓存）
#   python3 -I tools/build-curl-package.py --check         只核对：手上的 .deb 和清单一致；已有的产物和钉死的值一致、
#                                                         重打一遍逐字节相同、体检通过
#   python3 -I tools/build-curl-package.py --deb-dir DIR   用手上的 .deb 目录（缺的仍从缓存 / 下载补）
#   python3 -I tools/build-curl-package.py --out-dir DIR   产物写到别处
#
# 产物（不进仓库，放 GitHub Releases，由用户自己上传）：
#   curl-7.74.0-deb11-arm64.tar.gz         清单 engine/cli/state.mjs 里 curl 那一条的 bytes / sha256 就是它的
#   curl-7.74.0-deb11-arm64.manifest.json  每个文件来自哪个包的哪个路径、原文件的 sha256、完整的依赖闭包
#   默认在 ~/.zcode-android/deps/；下载缓存在 ~/.zcode-android/deps-cache/debian11-curl/
#
# 包里的结构（App 那边 archive: "tar-gz-tree"、stripPrefix: "curl/"，解出来是 files/cli/curl/{bin,lib,LICENSES}）：
#   curl/bin/curl                 程序本体（Debian 包里的 usr/bin/curl，一字节没改）
#   curl/lib/<SONAME>             依赖闭包里 engine/glibc 没有的库（一字节没改；按 SONAME 命名，不要软链）
#   curl/LICENSES/                27 份 copyright 原文 + Debian 通用许可全文 + README.txt / SOURCES.txt
#
# 为什么是这些库：Debian 的 libcurl.so.4 的 NEEDED 里写死了 LDAP、Kerberos、RTMP、GnuTLS 这些库，少一个加载器就拒绝加载。
# 哪些要带、哪些复用引擎自带的 glibc（engine/glibc/manifest.json 的 20 个），不写死，每次出包从 NEEDED 出发重算；
# 算出来和钉死的 EXPECTED 对不上就拒绝出包。
#
# 确定性：同样的输入每次 sha256 一致——
#   - 条目顺序按路径排序；mtime / uid / gid 归零（Apple 自带的 tar 不认 --mtime，所以先把暂存目录的时间戳改成 0）；
#   - COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --format ustar：不带扩展属性、不带 macOS 的元数据，
#     ustar 格式不会产生 PAX 头，也不会有 ._ 文件；
#   - gzip -n：gzip 头里不写文件名和时间。
#   打完再自己拆开核对一遍（verify_archive）：这些只要有一条不成立就拒绝出包。只在这台 Mac 的 bsdtar / gzip 上验过，
#   换一台机器如果 sha256 变了，以重新钉死的值为准（清单里的 bytes / sha256 跟着改）。
#
# 安全边界：下载来的 .deb 只读字节、解到内存，绝不执行里面的程序；解出来的程序和库也只做静态检查。
# 电脑上跑不了 glibc 程序，能不能起来、联网对不对，只能真机验（docs/1.6.8 的统一验）。
#
# 换版本：只改下面 PACKAGES 里的地址、字节数、sha256，重新出包、重新钉 EXPECTED、重新上传。
import argparse
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLIBC_MANIFEST = ROOT / "engine" / "glibc" / "manifest.json"
CACHE = Path.home() / ".zcode-android" / "deps-cache" / "debian11-curl"
OUT_DIR = Path.home() / ".zcode-android" / "deps"
NAME = "curl-7.74.0-deb11-arm64"
OUTPUT = f"{NAME}.tar.gz"
MANIFEST = f"{NAME}.manifest.json"

# glibc 的加载器（安装库目录里的 libld231.so）。库的 NEEDED 里会写它，但加载器总是满足自己那一条，不用带。
LOADER_SONAME = "ld-linux-aarch64.so.1"
ARCH = "aarch64"
PAGE_16K = 0x4000
GLIBC_VERSION = (2, 31)

# 归档池。Bullseye 已经停止维护，安全源里的包只在归档站和它的镜像上还有；主归档的包两边都有。
# 2026-12-15 实测：下面每个包的两个地址都能下，逐字节和清单一致。
BASES = {
    "security": ("https://archive.debian.org/debian-security/", "https://mirrors.aliyun.com/debian-archive/debian-security/"),
    "main": ("https://archive.debian.org/debian/", "https://mirrors.aliyun.com/debian-archive/debian/"),
}

# 27 个二进制包：sha256 / 字节数是 Debian 官方索引里的值（2026-12-14 核对）。license 是随包二进制的许可证，
# 依据是各包 usr/share/doc/<包>/copyright 的原文（写进 LICENSES/README.txt）。
PACKAGES = {
    "curl": {
        "version": "7.74.0-1.3+deb11u16", "pool": "security",
        "path": "pool/updates/main/c/curl/curl_7.74.0-1.3+deb11u16_arm64.deb",
        "bytes": 265608, "sha256": "4d7df63b1d6364caa529d1613c5c70e49af815e4846cbcacdd185fdedb4b51e2",
        "source": "curl", "license": "curl 许可（MIT 式；个别文件 ISC、BSD-3-Clause、BSD-4-Clause、公有领域）",
    },
    "libbrotli1": {
        "version": "1.0.9-2+b2", "pool": "main",
        "path": "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
        "bytes": 266964, "sha256": "52ca7f90de6cb6576a0a5cf5712fc4ae7344b79c44b8a1548087fd5d92bf1f64",
        "source": "brotli", "license": "MIT",
    },
    "libcom-err2": {
        "version": "1.46.2-2+deb11u1", "pool": "security",
        "path": "pool/updates/main/e/e2fsprogs/libcom-err2_1.46.2-2+deb11u1_arm64.deb",
        "bytes": 74148, "sha256": "e2e8d7bd8b4edcc20f4fcee0db1ab50d81c7879e17b58a62fe96974d414a6e11",
        # 2026-12-15 重核：这个包里的 copyright 是 MIT SIPB 那段许可原文（带广告条款），通篇没有提 LGPL。
        # 调研文档里写的「LGPL-2+（待核）」是猜的，不采用。
        "source": "e2fsprogs", "license": "MIT 风格（带广告条款）",
    },
    "libcurl4": {
        "version": "7.74.0-1.3+deb11u16", "pool": "security",
        "path": "pool/updates/main/c/curl/libcurl4_7.74.0-1.3+deb11u16_arm64.deb",
        "bytes": 326616, "sha256": "1c621b8c4787c4c155c198552b4d8d47ec6e3a4cb87a371fffef790f870a476b",
        "source": "curl", "license": "curl 许可（MIT 式；个别文件 ISC、BSD-3-Clause、BSD-4-Clause、公有领域）",
    },
    "libffi7": {
        "version": "3.3-6", "pool": "main",
        "path": "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
        "bytes": 20648, "sha256": "eb748e33ae4ed46f5a4c14b7a2a09792569f2029ede319d0979c373829ba1532",
        "source": "libffi", "license": "MIT 风格",
    },
    "libgcrypt20": {
        "version": "1.8.7-6", "pool": "main",
        "path": "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
        "bytes": 493972, "sha256": "61ec779149f20923b30adad7bdf4732957e88a5b6a26d94b2210dfe79409959b",
        "source": "libgcrypt20",
        "license": "LGPL-2.1+（库里个别文件另有 BSD-3-Clause、X11、OCB 的声明，全文见 copyright；辅助和调试工具、手册是 GPL-2+，不在本包里）",
    },
    "libgmp10": {
        "version": "2:6.2.1+dfsg-1+deb11u1", "pool": "main",
        "path": "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
        "bytes": 541192, "sha256": "d52619b6ff8829aa5424dfe3189dd05f22118211e69273e9576030584ffcce80",
        "source": "gmp", "license": "LGPL-3+ 或 GPL-2+",
    },
    "libgnutls30": {
        "version": "3.7.1-5+deb11u10", "pool": "security",
        "path": "pool/updates/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u10_arm64.deb",
        "bytes": 1267852, "sha256": "a5d731be1bb0b6de3f1a10bfbe10b9a32826972041bc4d8c61caab1d6bb5c08a",
        "source": "gnutls28", "license": "LGPL-2.1+（个别文件 LGPLv3+/GPLv2+、Expat、CC0、Apache-2.0）",
    },
    "libgpg-error0": {
        "version": "1.38-2", "pool": "main",
        "path": "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
        "bytes": 74576, "sha256": "d1116f4281d6db35279799a21051e0d0e2600d110d7ee2b95b3cca6bec28067c",
        "source": "libgpg-error", "license": "LGPL-2.1+（个别文件 LGPL-2.1+ 或 BSD-3-Clause）",
    },
    "libgssapi-krb5-2": {
        "version": "1.18.3-6+deb11u8", "pool": "security",
        "path": "pool/updates/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u8_arm64.deb",
        "bytes": 156564, "sha256": "06579dd253a284c87f60cc421d531efeaab54341abab6f3abdacc96796dcdfe6",
        "source": "krb5", "license": "MIT 风格（含出口条款）",
    },
    "libhogweed6": {
        "version": "3.7.3-1", "pool": "main",
        "path": "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
        "bytes": 316160, "sha256": "3e9eea5e474dd98a7de9e4c1ecfbfd6f6efb1d40bf51d6473de9713cf41d2191",
        "source": "nettle", "license": "LGPL-3+ 或 GPL-2+",
    },
    "libidn2-0": {
        "version": "2.3.0-5", "pool": "main",
        "path": "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
        "bytes": 85288, "sha256": "0d2e6d39bf65f16861f284be567c1a6c5d4dc6b54dcfdf9dba631546ff4e6796",
        "source": "libidn2", "license": "LGPL-3+ 或 GPL-2+（库里的 Unicode 数据文件另有许可）",
    },
    "libk5crypto3": {
        "version": "1.18.3-6+deb11u8", "pool": "security",
        "path": "pool/updates/main/k/krb5/libk5crypto3_1.18.3-6+deb11u8_arm64.deb",
        "bytes": 115364, "sha256": "366d6fb7b17507d56818f2c41774d13df3831deee86b927eec417cfc250da8b5",
        "source": "krb5", "license": "MIT 风格（含出口条款）",
    },
    "libkeyutils1": {
        "version": "1.6.1-2", "pool": "main",
        "path": "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
        "bytes": 15364, "sha256": "7101c2380ab47a3627a6fa076a149ab71078263064f936fccbd43efbaed4a2da",
        "source": "keyutils", "license": "LGPL-2+（库；同包的程序是 GPL-2+，不在本包里）",
    },
    "libkrb5-3": {
        "version": "1.18.3-6+deb11u8", "pool": "security",
        "path": "pool/updates/main/k/krb5/libkrb5-3_1.18.3-6+deb11u8_arm64.deb",
        "bytes": 346784, "sha256": "22cf8b164f4c6b68ff827e61feaa2cb514835b0d4393998de68a589c448cbe50",
        "source": "krb5", "license": "MIT 风格（含出口条款）",
    },
    "libkrb5support0": {
        "version": "1.18.3-6+deb11u8", "pool": "security",
        "path": "pool/updates/main/k/krb5/libkrb5support0_1.18.3-6+deb11u8_arm64.deb",
        "bytes": 66004, "sha256": "ab24fb0fa34f5fa17b5122a3469de10f967432fb32b9e6541f97990de1640643",
        "source": "krb5", "license": "MIT 风格（含出口条款）",
    },
    "libldap-2.4-2": {
        "version": "2.4.57+dfsg-3+deb11u1", "pool": "security",
        "path": "pool/updates/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
        "bytes": 221596, "sha256": "4803bddc9ff915cd91d0cc4ec22c6ab5e07b213e6a44118025fdab8bfa6d20ba",
        "source": "openldap", "license": "OpenLDAP Public License 2.8",
    },
    "libnettle8": {
        "version": "3.7.3-1", "pool": "main",
        "path": "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
        "bytes": 277252, "sha256": "5061c931f95dc7277d95fc58bce7c17b1a95c6aa9a9aac781784f3b3dc909047",
        "source": "nettle", "license": "LGPL-3+ 或 GPL-2+",
    },
    "libnghttp2-14": {
        "version": "1.43.0-1+deb11u3", "pool": "security",
        "path": "pool/updates/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u3_arm64.deb",
        "bytes": 74364, "sha256": "cc931465b8e5afd330f67336a579f28d9dc72e1d065140146652279d9bded4a5",
        "source": "nghttp2", "license": "MIT",
    },
    "libp11-kit0": {
        "version": "0.23.22-1", "pool": "main",
        "path": "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
        "bytes": 327844, "sha256": "ac6e8eda3277708069bc6f03aff06dc319855d64ede9fca219938e52f92ee09c",
        "source": "p11-kit", "license": "BSD-3-Clause（个别文件 ISC）",
    },
    "libpsl5": {
        "version": "0.21.0-1.2", "pool": "main",
        "path": "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
        "bytes": 57080, "sha256": "12637647316e770c37a4bfec7aef27ed472f2850b5f59dd508505dda32519584",
        "source": "libpsl", "license": "MIT（一小段来自 Chromium，BSD-3-Clause）",
    },
    "librtmp1": {
        "version": "2.4+20151223.gitfa8646d.1-2+b2", "pool": "main",
        "path": "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
        "bytes": 59364, "sha256": "a3a1a6e4b02bcd3254e932b1972ed744082fd7dd5cc1545eec3dd3d539ce6c93",
        "source": "rtmpdump", "license": "LGPL-2.1+（库；同包的程序是 GPL-2+，不在本包里）",
    },
    "libsasl2-2": {
        "version": "2.1.27+dfsg-2.1+deb11u1", "pool": "security",
        "path": "pool/updates/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
        "bytes": 105104, "sha256": "fc4c943224b8fb6aaa86439ff60dcec4ca1aeb4730f121e594c68a37b3e0c88f",
        "source": "cyrus-sasl2", "license": "BSD-4-Clause（第 4 条要求随分发保留一句致谢语，见 README.txt 第四节）",
    },
    "libssh2-1": {
        "version": "1.9.0-2+deb11u1", "pool": "main",
        "path": "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
        "bytes": 150468, "sha256": "35d5bc7a9c7b7b9eabca475598142cd2dad24118e78822670b928ab07d2a3ba4",
        "source": "libssh2", "license": "BSD-3-Clause",
    },
    "libssl1.1": {
        "version": "1.1.1w-0+deb11u8", "pool": "security",
        "path": "pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u8_arm64.deb",
        "bytes": 1396228, "sha256": "0fba4e602e499c97c4b623bd56295115667c312ff583221a71b476dd6983a5e0",
        # OpenSSL 1.1.1 还是旧的「OpenSSL License + SSLeay License」（3.0 起才换成 Apache-2.0）。
        "source": "openssl", "license": "OpenSSL License + SSLeay License",
    },
    "libtasn1-6": {
        "version": "4.16.0-2+deb11u2", "pool": "security",
        "path": "pool/updates/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u2_arm64.deb",
        "bytes": 53604, "sha256": "ab522eb1456a3686a1b66477a47bba08d95d9b544bcfa4ab64d54158dff05132",
        "source": "libtasn1-6", "license": "LGPL-2.1+（库；构建脚本、测试和命令行工具是 GPL-3+，不在本包里）",
    },
    "libunistring2": {
        "version": "0.9.10-4", "pool": "main",
        "path": "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
        "bytes": 372448, "sha256": "53ff395ea4d8cf17c52155a452a0dc15af0ee2fa5cb3b0085b9c7335de8d5f7f",
        "source": "libunistring", "license": "LGPL-3+ 或 GPL-2+",
    },
}

# 许可全文的来源：Debian 的 copyright 凡写「见 /usr/share/common-licenses/<名字>」的，全文都在 base-files 包里。
# 只取这六个文件，不带 base-files 的别的东西。27 个包的 copyright 一共引用到这几个：GPL-2（含旧写法的 GPL）、
# GPL-3、LGPL-2、LGPL-2.1（含旧写法的 LGPL）、LGPL-3、Apache-2.0；GFDL 只管手册，不在二进制里。
LICENSE_PACKAGE = {
    "version": "11.1+deb11u11", "pool": "main",
    "path": "pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
    "bytes": 70240, "sha256": "439b80966a0de3946c69981723318c5729d34724e9bf64793b8b8f8237b8fca3",
}
COMMON_LICENSES = {
    "Apache-2.0": (11358, "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"),
    "GPL-2": (18092, "8177f97513213526df2cf6184d8ff986c675afb514d4e68a404010521b880643"),
    "GPL-3": (35147, "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903"),
    "LGPL-2": (25383, "b7993225104d90ddd8024fd838faf300bea5e83d91203eab98e29512acebd69c"),
    "LGPL-2.1": (26530, "dc626520dcd53a22f727af3ee42c770e56c97a64fe3adb063799d8ab032fe551"),
    "LGPL-3": (7651, "da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768"),
}

# 出包后钉死的值：(tar.gz 的字节数, sha256)。engine/cli/state.mjs 里 curl 那一条的 bytes / sha256 和它一致。
# 改了上面任何一张表、或者改了这个脚本里会写进包里的文字，这里都会对不上——那是故意的：核对之后重新钉死、重新上传。
EXPECTED = (6219334, "71947c5806c04b4bb0ee32dc6981c78bb85505382750ef2eb837e3ca7d7cbfbe")

# 许可证里要求随分发保留的致谢语（原文，不能改写）。
ACKNOWLEDGEMENTS = [
    ("OpenSSL License 第 6 条", "This product includes software developed by the OpenSSL Project for use in the OpenSSL Toolkit. (http://www.openssl.org/)"),
    ("Original SSLeay License", "This product includes cryptographic software written by Eric Young (eay@cryptsoft.com)"),
    ("Original SSLeay License", "This product includes software written by Tim Hudson (tjh@cryptsoft.com)"),
    ("Cyrus SASL（BSD-4-Clause 第 4 条）", "This product includes software developed by Computing Services at Carnegie Mellon University (http://www.cmu.edu/computing/)."),
]


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def log(text):
    print(text, flush=True)


def fail(text):
    raise SystemExit(f"出错：{text}")


# ── 取包 ─────────────────────────────────────────────────────────────────────

def urls(info):
    return [base + info["path"] for base in BASES[info["pool"]]]


def source_version(version):
    """源码包的版本：去掉 epoch（2:）和 bin-NMU 的后缀（+b2）。"""
    return re.sub(r"\+b\d+$", "", re.sub(r"^\d+:", "", version))


def source_dsc_url(info):
    """对应源码的入口（.dsc）：和二进制包同一个池目录，.dsc 里列着原始源码包和 Debian 打包文件的文件名与 SHA256。"""
    directory, _ = info["path"].rsplit("/", 1)
    return f"{BASES[info['pool']][0]}{directory}/{info['source']}_{source_version(info['version'])}.dsc"


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-curl-package"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()


def obtain(name, info, deb_dir, allow_download=True):
    """拿到一个包的字节：--deb-dir → 缓存 → 下载（下完存进缓存）。每一步都核字节数和 sha256。

    --deb-dir 里那份对不上就直接报错（那是人给的输入，不悄悄换一份）；缓存里那份对不上（多半是没下完）就重新下载。
    """
    filename = info["path"].rsplit("/", 1)[1]
    problems = []
    for place in (deb_dir, CACHE):
        path = place / filename if place is not None else None
        if path is None or not path.is_file():
            continue
        data = path.read_bytes()
        if len(data) == info["bytes"] and sha256(data) == info["sha256"]:
            return data, path
        if place is deb_dir or not allow_download:
            fail(f"{path} 和清单对不上（{len(data)} 字节，sha256 {sha256(data)[:16]}；应为 {info['bytes']} 字节、{info['sha256'][:16]}）")
        log(f"  缓存里的 {filename} 和清单对不上，重新下载")
    if not allow_download:
        fail(f"手上没有 {filename}（--deb-dir 和 {CACHE} 里都没有）")
    for url in urls(info):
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
        (CACHE / filename).write_bytes(data)
        return data, CACHE / filename
    fail(f"{name} 没下下来：\n  " + "\n  ".join(problems))


def deb_tar(data):
    """.deb 是 ar 归档，里面的 data.tar.* 是一个 tar。只在内存里打开，不解到磁盘。"""
    if data[:8] != b"!<arch>\n":
        fail("不是 ar 归档")
    offset, body = 8, None
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        size = int(header[48:58].decode().strip())
        name = header[:16].decode().strip().rstrip("/")
        if name.startswith("data.tar"):
            body = data[offset + 60:offset + 60 + size]
        offset += 60 + size + (size % 2)
    if body is None:
        fail(".deb 里没有 data.tar")
    return tarfile.open(fileobj=io.BytesIO(body), mode="r:*")


def deb_regular_files(data):
    """包里的普通文件：[(去掉 ./ 和开头 / 的路径, 字节)]。软链不跟（要的真文件都在）。"""
    out = []
    with deb_tar(data) as tar:
        for member in tar.getmembers():
            if member.isfile():
                name = member.name
                while name.startswith("./"):
                    name = name[2:]
                out.append((name.lstrip("/"), tar.extractfile(member).read(), member.mode))
    return out


# ── ELF 的静态检查 ───────────────────────────────────────────────────────────

PT_LOAD, PT_DYNAMIC, PT_INTERP = 1, 2, 3
DT_NEEDED, DT_STRTAB, DT_SONAME, DT_RPATH, DT_RUNPATH = 1, 5, 14, 15, 29
DT_VERNEED, DT_VERNEEDNUM = 0x6FFFFFFE, 0x6FFFFFFF
EM_AARCH64 = 183


def elf_info(data):
    """ELF64 小端的动态信息；不是这样的 ELF 返回 None。只读字节，不执行。"""
    if len(data) < 64 or data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        return None
    u16 = lambda at: int.from_bytes(data[at:at + 2], "little")
    u32 = lambda at: int.from_bytes(data[at:at + 4], "little")
    u64 = lambda at: int.from_bytes(data[at:at + 8], "little")
    s64 = lambda at: int.from_bytes(data[at:at + 8], "little", signed=True)
    etype, machine = u16(0x10), u16(0x12)
    phoff, phentsize, phnum = u64(0x20), u16(0x36), u16(0x38)
    loads, dynamic, interp = [], None, None
    for index in range(phnum):
        at = phoff + index * phentsize
        kind = u32(at)
        offset, vaddr, filesz = u64(at + 8), u64(at + 16), u64(at + 32)
        if kind == PT_LOAD:
            loads.append((offset, vaddr, filesz, u64(at + 48)))
        elif kind == PT_DYNAMIC:
            dynamic = (offset, offset + filesz)
        elif kind == PT_INTERP:
            interp = data[offset:offset + filesz].rstrip(b"\0").decode()

    def file_offset(vaddr):
        for offset, base, filesz, _ in loads:
            if base <= vaddr < base + filesz:
                return offset + vaddr - base
        return None

    # 动态段：[(标签, 值)]，到 DT_NULL 为止。段在文件里的范围是 [p_offset, p_offset + p_filesz)。
    entries = []
    if dynamic:
        at, end = dynamic
        while at + 16 <= end:
            tag, value = s64(at), u64(at + 8)
            if tag == 0:
                break
            entries.append((tag, value))
            at += 16
    strtab = next((value for tag, value in entries if tag == DT_STRTAB), None)

    def text(index):
        if strtab is None or file_offset(strtab) is None:
            fail("ELF 的动态段里没有 DT_STRTAB（或它指向的地方不在文件里）")
        start = file_offset(strtab) + index
        return data[start:data.index(b"\0", start)].decode("utf-8")

    needed = [text(value) for tag, value in entries if tag == DT_NEEDED]
    rpath = [text(value) for tag, value in entries if tag == DT_RPATH]
    runpath = [text(value) for tag, value in entries if tag == DT_RUNPATH]
    soname = next((text(value) for tag, value in entries if tag == DT_SONAME), None)

    # 符号版本需求（GLIBC_2.28 这种）：DT_VERNEED 指向 Verneed 数组（16 字节一条：vn_cnt 在 +2、vn_file 在 +4、
    # vn_aux 在 +8、vn_next 在 +12），每个跟着一串 Vernaux（也是 16 字节一条：vna_name 在 +8、vna_next 在 +12）。
    # 2026-12-15 第一版把 Vernaux 当成 20 字节读，版本名全是空的，「要求的 glibc 不高于 2.31」那条检查于是空转——
    # 是拿 llvm-readelf -V 对出来的。所以下面 elf_problems 里加了一条：链接了 libc 却读不出 GLIBC 版本需求的，算错。
    versions = []
    verneed = next((file_offset(value) for tag, value in entries if tag == DT_VERNEED), None)
    count = next((value for tag, value in entries if tag == DT_VERNEEDNUM), 0)
    if verneed is not None:
        position = verneed
        for _ in range(count):
            auxiliary = position + u32(position + 8)
            library = text(u32(position + 4))
            for _ in range(u16(position + 2)):
                versions.append(f"{library} {text(u32(auxiliary + 8))}")
                step = u32(auxiliary + 12)
                if step == 0:
                    break
                auxiliary += step
            step = u32(position + 12)
            if step == 0:
                break
            position += step

    # 要求最高的 GLIBC_2.xx 版本（没有就是 None）。
    required = []
    for item in versions:
        name = item.split(" ", 1)[1]
        if name.startswith("GLIBC_2."):
            major, minor = name[len("GLIBC_"):].split(".")
            required.append((int(major), int(minor)))
    return {
        "type": etype, "machine": machine, "soname": soname,
        "needed": needed, "rpath": rpath, "runpath": runpath, "interp": interp,
        "align": min((entry[3] for entry in loads), default=0),
        "versions": versions, "glibc": "{}.{}".format(*max(required)) if required else None,
    }


def elf_problems(label, info, executable):
    """能在这台电脑上查的硬要求。返回不对的地方（空 = 都对）。"""
    problems = []
    if info["machine"] != EM_AARCH64:
        problems.append(f"{label} 不是 aarch64（machine={info['machine']}）")
    if info["type"] != 3 and not (executable and info["type"] == 2):
        problems.append(f"{label} 的 ELF 类型是 {info['type']}（库必须是 ET_DYN）")
    if info["align"] < PAGE_16K:
        problems.append(f"{label} 的加载段只按 {info['align']:#x} 对齐，16 KB 页的手机加载不了")
    for kind in ("rpath", "runpath"):
        for path in info[kind]:
            problems.append(f"{label} 有 {kind.upper()}={path}：不该有写死的库搜索路径")
    if info["glibc"] and tuple(int(part) for part in info["glibc"].split(".")) > GLIBC_VERSION:
        problems.append(f"{label} 要求 GLIBC_{info['glibc']}，比引擎带的 2.31 新")
    if executable and info["interp"] != "/lib/ld-linux-aarch64.so.1":
        problems.append(f"{label} 的加载器是 {info['interp']!r}，不是 /lib/ld-linux-aarch64.so.1")
    if not executable and not info["soname"]:
        problems.append(f"{label} 没有 SONAME")
    # 动态链接的程序一定要 libc。读出来是空的，多半是动态段没读对（2026-12-15 第一版就把 p_filesz 当成了段的结尾），
    # 不能当成「它什么都不需要」放过去。
    if executable and "libc.so.6" not in info["needed"]:
        problems.append(f"{label} 的 NEEDED 里没有 libc.so.6（动态段没读对，或者它不是动态链接的）")
    # 链接了 libc 的文件一定带着 GLIBC_2.xx 的版本需求；读不出来说明符号版本那段没读对，这条检查不能空转。
    if "libc.so.6" in info["needed"] and not info["glibc"]:
        problems.append(f"{label} 链接了 libc，却没读出 GLIBC 版本需求（符号版本段没读对）")
    return problems


# ── 依赖闭包 ─────────────────────────────────────────────────────────────────

def collect(debs):
    """从 27 个包里找 ELF：程序本体，以及按 SONAME 索引的库（只认真文件；Debian 包里 libcurl.so.4 这种是软链）。"""
    program, libraries = None, {}
    for name in sorted(PACKAGES):
        for path, content, _ in deb_regular_files(debs[name]):
            info = elf_info(content)
            if not info:
                continue
            if path == "usr/bin/curl" and name == "curl":
                program = {"package": name, "in_deb": path, "data": content, "elf": info}
            elif info["soname"]:
                if info["soname"] in libraries:
                    fail(f"{info['soname']} 在 {name} 和 {libraries[info['soname']]['package']} 里都有")
                libraries[info["soname"]] = {"package": name, "in_deb": path, "data": content, "elf": info}
    if program is None:
        fail("curl 包里没有 usr/bin/curl")
    return program, libraries


def closure(program, libraries, have):
    """从 bin/curl 的 NEEDED 出发走到底：[{soname, 被哪些文件需要, 去向, 库}]。有找不到的就拒绝。

    顺序是广度优先：第一层是 bin/curl 直接需要的，后面是逐层带出来的。vias 记全所有需要它的（去重、排序）。
    """
    order, queue = [], [(item, "bin/curl") for item in program["elf"]["needed"]]
    vias, reached = {}, {}
    while queue:
        soname, via = queue.pop(0)
        vias.setdefault(soname, set()).add(via)
        if soname in reached:
            continue
        if soname in have:
            reached[soname] = {"soname": soname, "where": "loader" if soname == LOADER_SONAME else "glibc", "library": None}
            order.append(reached[soname])
            continue
        library = libraries.get(soname)
        if library is None:
            fail(f"闭包里缺 {soname}（{'、'.join(sorted(vias[soname]))} 需要它，27 个包里没有，引擎的 glibc 里也没有）")
        reached[soname] = {"soname": soname, "where": "package", "library": library}
        order.append(reached[soname])
        queue.extend((item, soname) for item in library["elf"]["needed"])
    for item in order:
        item["vias"] = sorted(vias[item["soname"]])
    return order


# ── 许可说明文件 ─────────────────────────────────────────────────────────────

def license_texts(base_files):
    texts = {}
    for path, content, _ in deb_regular_files(base_files):
        prefix = "usr/share/common-licenses/"
        if path.startswith(prefix):
            texts[path[len(prefix):]] = content
    missing = [name for name in COMMON_LICENSES if name not in texts]
    if missing:
        fail(f"base-files 里没有 {', '.join(missing)}")
    for name, (size, digest) in COMMON_LICENSES.items():
        if len(texts[name]) != size or sha256(texts[name]) != digest:
            fail(f"base-files 里的 common-licenses/{name} 和钉死的值对不上")
    return {name: texts[name] for name in sorted(COMMON_LICENSES)}


def shipped_by_package(order):
    out = {}
    for item in order:
        if item["where"] == "package":
            out.setdefault(item["library"]["package"], []).append(item["soname"])
    return out


def readme_text(order):
    """LICENSES/README.txt：给人看的版权与许可说明。"""
    by_package = shipped_by_package(order)
    lines = [
        "外置 curl 安装包：版权与许可说明",
        "================================",
        "",
        "这个包里的程序和库都是 Debian 11（bullseye）arm64 官方软件源里的原文件，一个字节都没改。重打包只做了三件事：",
        "按 SONAME 改库的文件名（Debian 包里 libcurl.so.4 是指向 libcurl.so.4.7.0 的软链，这里直接把真文件写成",
        "lib/libcurl.so.4）、给库加上可执行位、把这些说明文件放进来。每个文件来自哪个包、校验值是多少，见 SOURCES.txt。",
        "",
        "一、许可证一览（二进制部分）",
    ]
    for name in sorted(PACKAGES):
        files = sorted(by_package.get(name, ["bin/curl"] if name == "curl" else []))
        if not files:
            continue
        lines.append(f"  {name} {PACKAGES[name]['version']}")
        lines.append(f"    文件：{'、'.join(files)}")
        lines.append(f"    许可证：{PACKAGES[name]['license']}")
    reused = [item["soname"] for item in order if item["where"] == "glibc"]
    lines += [
        f"  程序和库还链接了引擎自带的 glibc 运行库（{'、'.join(reused)}，共 {len(reused)} 个）和 glibc 的加载器，",
        "  那些不在本包里，许可说明随 App 的引擎包。",
        "",
        "二、各包的 copyright 原文",
        "  <包名>_copyright 就是该包 usr/share/doc/<包名>/copyright 的原文，版权声明和各文件适用的许可条款都在里面。",
        "",
        "三、Debian 通用许可全文",
        "  copyright 里凡写「见 /usr/share/common-licenses/<名字>」的，全文就在本目录的同名文件里：",
        "  " + "、".join(f"{name}（{COMMON_LICENSES[name][0]} 字节）" for name in sorted(COMMON_LICENSES)),
        "  旧式写法里的 /usr/share/common-licenses/GPL 指 GPL-2，LGPL 指 LGPL-2.1。",
        "  这六个文件是 Debian base-files 包（" + LICENSE_PACKAGE["version"] + "）里 usr/share/common-licenses/ 的原文。",
        "  copyright 里另外提到的 GFDL 只管手册；给命令行工具、测试和构建脚本用的 GPL 也不在二进制里，所以没带全文。",
        "",
        "四、必须随分发保留的致谢语（原文）",
    ]
    for where, sentence in ACKNOWLEDGEMENTS:
        lines.append(f"  {where}：")
        lines.append(f"    \"{sentence}\"")
    lines += [
        "",
        "五、LGPL / GPL 许可的库",
        "  这些库都是单独的共享库文件，放在 lib/ 下，和程序动态链接，没有合并或静态链接进别的文件；",
        "  用同一套 ABI 的修改版替换掉 lib/ 下的 .so 文件即可生效。完整条款见上面第二、三节的全文。",
        "  本项目不限制用户为了调试对这些库的修改而做的逆向工程。",
        "",
        "六、对应源码",
        "  源码就是 Debian 的源码包，没有改动过。每个包的 .dsc 地址见 SOURCES.txt：.dsc 里列着原始源码包",
        "  （.orig.tar.*）和 Debian 打包文件（.debian.tar.xz）的文件名与 SHA256，这些文件和 .dsc 在同一个目录下。",
        "  也可以在 Debian 的 apt 源里加 bullseye 的 deb-src 后 apt-get source <源码包名>=<版本>，",
        "  或在 https://snapshot.debian.org/ 按包名和版本取。",
        "",
        "七、不附加额外限制",
        "  以上组件按各自的许可证提供，本项目没有对它们附加任何额外的限制。",
        "",
    ]
    return "\n".join(lines).encode("utf-8")


def sources_text(program, order, licenses, copyrights):
    """LICENSES/SOURCES.txt：来源、地址、校验值、每个文件来自哪里。"""
    lines = [
        "外置 curl 安装包的来源和校验值。由 tools/build-curl-package.py 生成，不要手改。",
        "",
        "curl 7.74.0（Debian 包版本 " + PACKAGES["curl"]["version"] + "，Debian 11 bullseye，arm64）。",
        "程序和库都是 Debian 官方包里的原文件；只按 SONAME 改了库的文件名，并把库的可执行位设成 0755。",
        "",
        "一、二进制包（27 个）",
    ]
    for name in sorted(PACKAGES):
        info = PACKAGES[name]
        lines.append(f"  {name} {info['version']}")
        lines.append(f"    sha256 {info['sha256']}  {info['bytes']} 字节")
        lines.append(f"    {info['path']}")
        for url in urls(info):
            lines.append(f"    下载：{url}")
        lines.append(f"    源码：{source_dsc_url(info)}")
    lines += ["", "二、许可全文的来源"]
    lines.append(f"  base-files {LICENSE_PACKAGE['version']}")
    lines.append(f"    sha256 {LICENSE_PACKAGE['sha256']}  {LICENSE_PACKAGE['bytes']} 字节")
    lines.append(f"    {LICENSE_PACKAGE['path']}")
    lines += ["", "三、包里的每个文件来自哪里（路径  字节数  sha256  ← 来源）"]
    lines.append(f"  bin/curl  {len(program['data'])}  {sha256(program['data'])}  ← curl：{program['in_deb']}")
    for item in order:
        if item["where"] != "package":
            continue
        library = item["library"]
        lines.append(f"  lib/{item['soname']}  {len(library['data'])}  {sha256(library['data'])}  ← {library['package']}：{library['in_deb']}")
    for name in sorted(PACKAGES):
        content = copyrights[name]
        lines.append(f"  LICENSES/{name}_copyright  {len(content)}  {sha256(content)}  ← {name}：usr/share/doc/{name}/copyright")
    for name, content in licenses.items():
        lines.append(f"  LICENSES/{name}  {len(content)}  {sha256(content)}  ← base-files：usr/share/common-licenses/{name}")
    lines += [
        "  LICENSES/README.txt、LICENSES/SOURCES.txt 是重打包时生成的说明。",
        "",
        "四、用到的引擎自带 glibc 运行库（不在本包里）",
        "  " + "、".join(item["soname"] for item in order if item["where"] == "glibc"),
        "  " + LOADER_SONAME + " 是 glibc 的加载器（安装库目录里的 libld231.so），由启动器指定。",
        "",
        "五、没带的东西",
        "  各包里的手册、头文件、静态库、pkg-config、开发用的命令行工具；运行时按需加载的插件",
        "  （libbrotlienc、OpenSSL 的 engine、Kerberos 的 spake 插件、SASL 的数据库插件）——普通 HTTP / HTTPS 用不到。",
        "",
    ]
    return "\n".join(lines).encode("utf-8")


# ── 组包、打包、核对 ─────────────────────────────────────────────────────────

def assemble(debs, have):
    """定下包里的每个文件：{包内路径: {data, mode, origin, elf}}。顺序在这里不固定，打包时统一按路径排序。"""
    program, libraries = collect(debs)
    order = closure(program, libraries, have)
    if not any(item["where"] == "package" for item in order):
        fail("闭包里一个随包带的库都没有：Debian 这版 libcurl 的 NEEDED 里写死了 LDAP、Kerberos、RTMP、GnuTLS，一个都不带说明算错了")
    files = {}

    def add(path, content, mode, origin, elf=None):
        files[path] = {"data": content, "mode": mode, "origin": origin, "elf": elf}

    problems = elf_problems("bin/curl", program["elf"], executable=True)
    for item in order:
        if item["where"] == "package":
            problems += elf_problems(item["soname"], item["library"]["elf"], executable=False)
    if problems:
        fail("ELF 静态检查没过：\n  " + "\n  ".join(problems))

    add("bin/curl", program["data"], 0o755, {"package": "curl", "inDeb": program["in_deb"]}, program["elf"])
    for item in order:
        if item["where"] == "package":
            library = item["library"]
            add(f"lib/{item['soname']}", library["data"], 0o755,
                {"package": library["package"], "inDeb": library["in_deb"]}, library["elf"])

    copyrights = {}
    for name in sorted(PACKAGES):
        wanted = f"usr/share/doc/{name}/copyright"
        found = [content for path, content, _ in deb_regular_files(debs[name]) if path == wanted]
        if len(found) != 1:
            fail(f"{name} 的包里没有 {wanted}")
        copyrights[name] = found[0]
        add(f"LICENSES/{name}_copyright", found[0], 0o644, {"package": name, "inDeb": wanted})
    licenses = license_texts(debs["base-files"])
    for name, content in licenses.items():
        add(f"LICENSES/{name}", content, 0o644, {"package": "base-files", "inDeb": f"usr/share/common-licenses/{name}"})
    add("LICENSES/README.txt", readme_text(order), 0o644, {"generated": True})
    add("LICENSES/SOURCES.txt", sources_text(program, order, licenses, copyrights), 0o644, {"generated": True})
    return files, order, program


def make_archive(files):
    """把 {包内路径: 条目} 打成 tar.gz。先写到暂存目录并把时间戳改成 0，再用系统的 tar / gzip（见文件头「确定性」）。"""
    tar_tool, gzip_tool = shutil.which("tar"), shutil.which("gzip")
    if not tar_tool or not gzip_tool:
        fail("找不到系统的 tar / gzip")
    version = subprocess.run([tar_tool, "--version"], capture_output=True, text=True).stdout
    if "bsdtar" not in version:
        fail(f"{tar_tool} 不是 bsdtar：--no-mac-metadata 只有 bsdtar 认，这个脚本只在这上面验过")
    names = sorted(files)
    for name in names:
        if len(name.encode("utf-8")) > 95 or not name.isascii() or any(character in name for character in " \\"):
            fail(f"包里的路径要是不超过 95 字节的 ASCII、不带空格的短名（ustar 的 name 字段只有 100 字节）：{name}")
    work = Path(tempfile.mkdtemp(prefix="zc-curl-package-"))
    try:
        stage = work / "stage"
        paths = []
        for name in names:
            path = stage / "curl" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(files[name]["data"])
            path.chmod(files[name]["mode"])
            paths.append(path)
        directories = sorted(path for path in (stage / "curl").rglob("*") if path.is_dir()) + [stage / "curl"]
        for path in paths:
            os.utime(path, (0, 0))
        for path in directories:
            path.chmod(0o755)
            os.utime(path, (0, 0))
        # 顺序：目录条目紧跟它的内容（按整条路径排序，目录名带结尾的 /，所以排在它的内容前面）。
        entries = sorted([f"curl/{name}" for name in names] + [f"{path.relative_to(stage).as_posix()}/" for path in directories])
        listing = work / "list"
        listing.write_text("\n".join(entries) + "\n", encoding="utf-8")
        tar_path = work / "out.tar"
        environment = dict(os.environ, COPYFILE_DISABLE="1", LC_ALL="C", TZ="UTC")
        subprocess.run(
            [tar_tool, "--no-xattrs", "--no-mac-metadata", "--format", "ustar", "--uid", "0", "--gid", "0",
             "--numeric-owner", "-n", "-c", "-f", str(tar_path), "-C", str(stage), "-T", str(listing)],
            env=environment, check=True, capture_output=True,
        )
        packed = subprocess.run([gzip_tool, "-n", "-9"], input=tar_path.read_bytes(), capture_output=True, check=True)
        return packed.stdout
    finally:
        shutil.rmtree(work, ignore_errors=True)


def read_tar(tar):
    """逐条读 tar（只认 512 字节的头部）。返回 (条目, 结尾剩下的字节)。"""
    members, at = [], 0
    while at + 512 <= len(tar):
        header = tar[at:at + 512]
        if header == bytes(512):
            break
        stored = int(header[148:156].rstrip(b"\0 ").decode("ascii") or "0", 8)

        def octal(start, end, header=header):
            return int(header[start:end].rstrip(b"\0 ").decode("ascii") or "0", 8)

        size = octal(124, 136)
        name = header[0:100].rstrip(b"\0").decode("utf-8")
        prefix = header[345:500].rstrip(b"\0").decode("utf-8")
        members.append({
            "name": f"{prefix}/{name}" if prefix else name,
            "mode": octal(100, 108), "uid": octal(108, 116), "gid": octal(116, 124),
            "mtime": octal(136, 148), "type": chr(header[156]) if header[156] else "0",
            "magic": header[257:265], "uname": header[265:297].rstrip(b"\0").decode("utf-8"),
            "gname": header[297:329].rstrip(b"\0").decode("utf-8"),
            "checksum": stored == sum(header[:148]) + 8 * 32 + sum(header[156:]),
            "data": tar[at + 512:at + 512 + size],
        })
        at += 512 + (size + 511) // 512 * 512
    return members, tar[at:]


def verify_archive(packed, files=None, modes=None):
    """拆开 tar.gz 核对打包的规矩。给了 [files] 就连清单、顺序、内容、权限一起比。

    返回 {包内路径: 字节}；给了 [modes]（一个 dict）就顺手把每个文件的权限填进去。
    """
    if packed[:3] != b"\x1f\x8b\x08" or packed[3] & 0x18 or packed[4:8] != bytes(4):
        fail("gzip 头里带了文件名、备注或时间（要用 gzip -n）")
    try:
        tar = gzip.decompress(packed)
    except (OSError, EOFError, zlib.error) as error:  # BadGzipFile 是 OSError 的子类
        fail(f"tar.gz 解不开（{error}）：文件坏了，或者根本不是 gzip")
    members, rest = read_tar(tar)
    problems, contents, seen = [], {}, set()
    if len(rest) < 1024 or rest.strip(b"\0"):
        problems.append("tar 的结尾不是两个以上的零块")
    for member in members:
        label = member["name"]
        if not member["checksum"]:
            problems.append(f"{label} 的头部校验和不对")
        if member["magic"] != b"ustar\x0000" or not label.isascii():
            problems.append(f"{label} 不是 ustar 头（{member['magic']!r}）")
        if member["type"] not in ("0", "5"):
            problems.append(f"{label} 是不该有的条目类型 {member['type']!r}（软链、硬链、PAX 头、长名字、设备节点……）")
        if member["mtime"] != 0 or member["uid"] != 0 or member["gid"] != 0 or member["uname"] or member["gname"]:
            problems.append(f"{label} 的 mtime / uid / gid / 用户名没归零")
        if label != "curl/" and not label.startswith("curl/"):
            problems.append(f"{label} 不在 curl/ 下")
        if any(part.startswith("._") or part == ".DS_Store" for part in label.split("/")):
            problems.append(f"包里有 macOS 的元数据文件：{label}")
        if label in seen:
            problems.append(f"{label} 出现了两次")
        seen.add(label)
        if member["type"] == "5":
            if not label.endswith("/") or member["mode"] != 0o755 or member["data"]:
                problems.append(f"{label} 这个目录条目的权限或大小不对")
            continue
        if member["mode"] not in (0o755, 0o644):
            problems.append(f"{label} 的权限是 {member['mode']:04o}，只能是 0755 或 0644")
        if not label.startswith("curl/"):
            continue
        relative = label[len("curl/"):]
        contents[relative] = member["data"]
        if modes is not None:
            modes[relative] = member["mode"]
    if files is not None:
        expected = {f"curl/{name}": entry for name, entry in files.items()}
        actual = [member["name"] for member in members if member["type"] == "0"]
        if actual != sorted(expected):
            problems.append("包里的文件清单或顺序和预期不一样")
        by_name = {member["name"]: member for member in members}
        for label, entry in expected.items():
            member = by_name.get(label)
            if member and (member["data"] != entry["data"] or member["mode"] != entry["mode"]):
                problems.append(f"{label} 的内容或权限和暂存的不一样")
    if problems:
        fail("打出来的包核对没过：\n  " + "\n  ".join(problems))
    return contents


def manifest_text(packed, files, order, program, have):
    """旁边的 manifest.json：每个文件来自哪个包、原来的 sha256、完整闭包。"""
    def describe(name, entry):
        origin = entry["origin"]
        record = {"path": name, "bytes": len(entry["data"]), "sha256": sha256(entry["data"]), "mode": f"{entry['mode']:04o}"}
        if origin.get("generated"):
            record["generated"] = True
        else:
            record.update({"package": origin["package"], "inDeb": origin["inDeb"],
                           "deb": PACKAGES.get(origin["package"], LICENSE_PACKAGE)["path"].rsplit("/", 1)[1]})
        elf = entry["elf"]
        if elf:
            record["elf"] = {"soname": elf["soname"], "needed": elf["needed"], "rpath": elf["rpath"], "runpath": elf["runpath"],
                             "machine": elf["machine"], "type": elf["type"], "loadAlign": hex(elf["align"]), "glibc": elf["glibc"]}
        return record

    packages = []
    for name in sorted(PACKAGES):
        info = PACKAGES[name]
        packages.append({"name": name, "version": info["version"], "source": info["source"], "license": info["license"],
                         "deb": info["path"].rsplit("/", 1)[1], "bytes": info["bytes"], "sha256": info["sha256"],
                         "urls": urls(info), "sourceDsc": source_dsc_url(info)})
    manifest = {
        "name": "curl",
        "version": "7.74.0",
        "debianVersion": PACKAGES["curl"]["version"],
        "architecture": ARCH,
        "archive": {
            "filename": OUTPUT, "bytes": len(packed), "sha256": sha256(packed),
            "stripPrefix": "curl/", "executable": "bin/curl",
            "format": "ustar + gzip -n；条目按路径排序，mtime / uid / gid 归零；没有软链、硬链、PAX 头和扩展属性",
        },
        "reusedFromEngine": sorted(have),
        "packages": packages,
        "files": [describe(name, entry) for name, entry in sorted(files.items())],
        "closure": [{"soname": item["soname"], "neededBy": item["vias"], "where": item["where"],
                     "path": f"lib/{item['soname']}" if item["where"] == "package" else None} for item in order],
        "totals": {
            "programBytes": len(program["data"]),
            "libraries": sum(1 for item in order if item["where"] == "package"),
            "libraryBytes": sum(len(item["library"]["data"]) for item in order if item["where"] == "package"),
            "installedBytes": sum(len(entry["data"]) for entry in files.values()),
            "binaryPackages": len(PACKAGES),
        },
    }
    return (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


# ── 出包 / 核对 ──────────────────────────────────────────────────────────────

def glibc_have():
    """引擎自带的 glibc 运行库（engine/glibc/manifest.json 的键）加上加载器的 SONAME。"""
    if not GLIBC_MANIFEST.is_file():
        fail(f"找不到 {GLIBC_MANIFEST}")
    return set(json.loads(GLIBC_MANIFEST.read_text(encoding="utf-8"))) | {LOADER_SONAME}


def build(deb_dir, allow_download=True):
    """取包 → 核对 → 算闭包 → 组包 → 打包 → 自己核对一遍。返回 (tar.gz 的字节, manifest.json 的字节, 文件表, 闭包)。"""
    have = glibc_have()
    debs = {}
    for name, info in list(PACKAGES.items()) + [("base-files", LICENSE_PACKAGE)]:
        debs[name], _ = obtain(name, info, deb_dir, allow_download)
    files, order, program = assemble(debs, have)
    packed = make_archive(files)
    verify_archive(packed, files)
    return packed, manifest_text(packed, files, order, program, have), files, order


def check_archive(packed, manifest_bytes):
    """对一个已经打好的包做体检：打包的规矩、和 manifest.json 逐文件对、ELF 的硬要求、依赖闭包。返回 manifest。"""
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    modes = {}
    contents = verify_archive(packed, modes=modes)
    if len(packed) != manifest["archive"]["bytes"] or sha256(packed) != manifest["archive"]["sha256"]:
        fail("tar.gz 和 manifest.json 里记的字节数 / sha256 对不上")
    recorded = {item["path"]: item for item in manifest["files"]}
    if sorted(recorded) != sorted(contents):
        fail("tar.gz 里的文件和 manifest.json 记的不一样")
    problems = [f"{name} 和 manifest.json 里记的字节数 / sha256 对不上" for name, data in sorted(contents.items())
                if len(data) != recorded[name]["bytes"] or sha256(data) != recorded[name]["sha256"]]
    problems += [f"{name} 的权限是 {modes[name]:04o}，manifest.json 记的是 {recorded[name]['mode']}"
                 for name in sorted(contents) if f"{modes[name]:04o}" != recorded[name]["mode"]]
    # 入口和库要可执行（真机上实测的 payload 就是 0755），说明文件不可执行。
    problems += [f"{name} 在 bin/ 或 lib/ 下，权限应当是 0755，实际 {modes[name]:04o}"
                 for name in sorted(contents) if name.startswith(("bin/", "lib/")) and modes[name] != 0o755]
    problems += [f"{name} 在 LICENSES/ 下，权限应当是 0644，实际 {modes[name]:04o}"
                 for name in sorted(contents) if name.startswith("LICENSES/") and modes[name] != 0o644]
    # 闭包按引擎**现在**的 glibc 清单核：出包之后引擎的 glibc 变了（少了一个库），这里要能发现。
    have = glibc_have()
    if sorted(have) != manifest["reusedFromEngine"]:
        log(f"  注意：引擎的 glibc 清单和出包时不一样了（{sorted(set(have) ^ set(manifest['reusedFromEngine']))}），闭包按现在的核")
    elves = {}
    for name, data in sorted(contents.items()):
        if not name.startswith(("bin/", "lib/")):
            continue
        info = elf_info(data)
        if not info:
            problems.append(f"{name} 不是 ELF")
            continue
        elves[name] = info
        problems += elf_problems(name, info, executable=name == "bin/curl")
    sonames = {info["soname"]: name for name, info in elves.items() if info["soname"]}
    for name, info in sorted(elves.items()):
        for needed in info["needed"]:
            if needed in sonames:
                if sonames[needed] == name:
                    problems.append(f"{name} 需要它自己")
            elif needed not in have:
                problems.append(f"{name} 需要的 {needed} 既不在包里，也不在引擎的 glibc 里")
    if "bin/curl" not in elves:
        problems.append("包里没有 bin/curl")
    for soname, name in sonames.items():
        if name != f"lib/{soname}":
            problems.append(f"{name} 没有按 SONAME 命名（它的 SONAME 是 {soname}）")
    recorded_paths = [item["path"] for item in manifest["closure"] if item["where"] == "package"]
    if sorted(recorded_paths) != sorted(f"lib/{soname}" for soname in sonames):
        problems.append("包里的库和 manifest.json 里记的闭包对不上")
    if problems:
        fail("体检没过：\n  " + "\n  ".join(problems))
    return manifest


def write_outputs(out_dir, packed, manifest_bytes):
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, data in ((OUTPUT, packed), (MANIFEST, manifest_bytes)):
        temporary = out_dir / f".{name}.tmp-{os.getpid()}"
        temporary.write_bytes(data)
        os.replace(temporary, out_dir / name)


def run(deb_dir, out_dir):
    packed, manifest_bytes, files, order = build(deb_dir)
    digest = sha256(packed)
    size = len(packed)
    log(f"{OUTPUT}：{size} 字节（{size / 1048576:.2f} MiB），sha256 {digest}")
    log(f"  {len(files)} 个文件：bin/curl、{sum(1 for item in order if item['where'] == 'package')} 个随包带的库、"
        f"LICENSES；另有 {sum(1 for item in order if item['where'] == 'glibc')} 个库用引擎自带的 glibc")
    if EXPECTED is None:
        log("  还没钉死：把上面这一行的字节数和 sha256 填进脚本的 EXPECTED")
    elif (size, digest) != EXPECTED:
        fail(f"打出来的包和钉死的 EXPECTED 不一样：{(size, digest)} != {EXPECTED}"
             "（输入或脚本变了？核对之后更新 EXPECTED，清单里的 bytes / sha256 跟着改，并重新上传）")
    write_outputs(out_dir, packed, manifest_bytes)
    log(f"写到 {out_dir / OUTPUT}")
    log(f"     {out_dir / MANIFEST}")
    return digest


def check(deb_dir, out_dir):
    # 一、手上的 .deb 和清单比。有不一致的就到这里为止：输入不对，后面的重打没有意义。
    log("[检查] 手上的 .deb 和清单比")
    problems = []
    for name, info in list(PACKAGES.items()) + [("base-files", LICENSE_PACKAGE)]:
        try:
            _, path = obtain(name, info, deb_dir, allow_download=False)
            log(f"  ok  {name} {info['version']}  ← {path}")
        except SystemExit as error:
            # fail() 给消息加了「出错：」前缀；这里收进列表、最后统一再报一次，前缀只留一个。
            problems.append(str(error).removeprefix("出错："))
    if problems:
        fail("\n".join(problems))
    target = out_dir / OUTPUT
    if not target.is_file():
        log(f"{target} 不存在：只核对了手上的 .deb（出包：不带 --check 跑一次）")
        return
    # 二、已有的包和钉死的值比。
    existing = target.read_bytes()
    log(f"[检查] 已有的包 {target}：{len(existing)} 字节，sha256 {sha256(existing)}")
    if EXPECTED is not None and (len(existing), sha256(existing)) != EXPECTED:
        fail(f"已有的包和钉死的 EXPECTED 不一样：{(len(existing), sha256(existing))} != {EXPECTED}")
    manifest_path = out_dir / MANIFEST
    if not manifest_path.is_file():
        fail(f"缺 {manifest_path}")
    # 三、体检；四、重打一遍比 sha256（只在内存里，不覆盖已有的包）。
    check_archive(existing, manifest_path.read_bytes())
    log("[检查] 体检通过：打包的规矩、逐文件 sha256、ELF、依赖闭包都对得上 manifest.json")
    log("[检查] 重打一遍（只在内存里，不覆盖已有的包）")
    rebuilt, _, _, _ = build(deb_dir, allow_download=False)
    if rebuilt != existing:
        fail(f"重打出来是 {len(rebuilt)} 字节、sha256 {sha256(rebuilt)}，和已有的 {len(existing)} 字节、"
             f"{sha256(existing)} 不一样（不可复现）")
    log(f"[检查] 两次一致：{sha256(existing)}")
    log(f"通过：{len(existing)} 字节，sha256 {sha256(existing)}")


def main():
    parser = argparse.ArgumentParser(description="把 Debian 11 的 curl 7.74.0 和它的库重打包成外置 curl 的安装包")
    parser.add_argument("--check", action="store_true", help="只核对：手上的 .deb 和清单一致；已有的包和钉死的值一致、可复现、体检通过")
    parser.add_argument("--deb-dir", type=Path, default=None, help="手上的 .deb 目录（没有就按清单里的地址下载到缓存）")
    parser.add_argument("--out-dir", type=Path, default=OUT_DIR, help=f"产物目录（默认 {OUT_DIR}）")
    arguments = parser.parse_args()
    deb_dir = arguments.deb_dir.expanduser() if arguments.deb_dir else None
    if deb_dir is not None and not deb_dir.is_dir():
        fail(f"--deb-dir 不是目录：{deb_dir}")
    out_dir = arguments.out_dir.expanduser()
    check(deb_dir, out_dir) if arguments.check else run(deb_dir, out_dir)


if __name__ == "__main__":
    main()
