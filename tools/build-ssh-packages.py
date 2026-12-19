#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 SSH（OpenSSH 客户端，Debian 13 trixie 官方包）的包清单生成器：算出要下的 18 个 .deb，
# 生成 engine/cli/ssh-packages.mjs（外层清单 engine/cli/state.mjs 的 ssh 条目从它拿 SSH_PACKAGES）
# 和附件 engine/cli/ssh-support/（SOURCES.txt）。
#
#   python3 -I tools/build-ssh-packages.py            生成（缓存里没有的 .deb 从公开源下载并核对）
#   python3 -I tools/build-ssh-packages.py --check    只核对、不联网：缓存里的 .deb 和清单一致、生成物和现在重新算的一字不差
#
# 装的是什么（做法 A：只当普通工具、给模型用；全部可执行文件都装，以便生成密钥、传文件、端口转发）：
#   · openssh-client 1:10.0p1-7+deb13u4（main）——ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add /
#     ssh-agent + 2 个脚本（ssh-copy-id / ssh-argv0，经启动器跑不了，只在磁盘上）+ 3 个 helper
#     （ssh-keysign / ssh-pkcs11-helper / ssh-sk-helper，落在 lib/openssh/）+ etc/ssh/ssh_config + copyright；
#   · 17 个运行时库包（libbsd0、libcap2、libcbor0.10、libcom-err2、libedit2、libfido2-1、libgssapi-krb5-2、
#     libk5crypto3、libkeyutils1、libkrb5-3、libkrb5support0、libmd0、libpcre2-8-0、libselinux1、libssl3t64、
#     libtinfo6、libudev1），各取真正的 .so 文件按 NEEDED 名落到 lib/<soname> + copyright。
#   引擎已有的 engine/glibc241（glibc 2.41）提供 libc.so.6、加载器、libm / libdl / libpthread / librt / libresolv、
#   libz.so.1 等，不再取；ssh 这一组需要的最高 GLIBC 是 2.38（libc 2.41 提供得到）。
#   不取的：man / doc / locale / lintian / apport / systemd unit / tmpfiles；libssl3t64 的 libssl.so.3、libcap2 的
#   libpsx.so.2、libkrb5-3 的 spake 插件（都不在 NEEDED 闭包里的东西）。
#
#   每个包 7 个来源（主池：官方 + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot；安全池：官方 deb.debian.org +
#   security.debian.org + 阿里云 / 华为云 / 清华 + snapshot）。所有来源下回来的字节都按 bytes / sha256 核对。
#   版本钉死：换了版本在下面的 PACKAGES 里改，重新生成；生成器不联网查索引。
#
# 产物（进仓库）有两样：
#   engine/cli/ssh-packages.mjs   包清单（装的时候安装器按 pick 逐包下载、逐包校验、只取指定的文件）
#   engine/cli/ssh-support/       附件（清单条目写 support: "ssh-support"，安装器 copySupport 叠进工具目录）：
#                                 只有 SOURCES.txt（每个包的来源、版本、字节数、sha256、urls、许可说明）。
# 两者落到 files/cli/ssh/ 下面：
#   bin/ssh、scp、sftp、ssh-keygen、ssh-keyscan、ssh-add、ssh-agent、ssh-argv0、ssh-copy-id
#   lib/openssh/{ssh-keysign,ssh-pkcs11-helper,ssh-sk-helper}
#   lib/<NEEDED 名>               17 个依赖库（glibc241 那套已有的不收）
#   etc/ssh/ssh_config            客户端系统配置（-F /dev/null 可以丢掉它）
#   LICENSES/<包>_copyright        每个被取的包的 copyright 原文
#   SOURCES.txt                   附件的来源说明
#
# 数字怎么来的（生成器从 .deb 里现算，不是估的）：
#   包数 18 = openssh-client + 17 个 NEEDED 闭包里的库包。
#   SSH_DOWNLOAD_BYTES = 5505680     18 个包在归档里的字节数之和。
#   SSH_INSTALLED_BYTES = 15933391   = 从包里取的 48 个文件（附件只带一份 SOURCES.txt，另计，不在这两个数里）。
#   SSH_INSTALLED_FILES = 48         = 从包里取的 48 个文件。
#   SSH_PACKAGES_SHA256             按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256。
#
# 下载缓存在 ~/.zcode-android/deps-cache/ssh-trixie/（环境变量 ZCODE_DEPS_CACHE 可改；下过的、校验值对得上的不重下）。
import argparse
import hashlib
import io
import json
import os
import re
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = (
    Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser()
    / "ssh-trixie"
)
OUT = ROOT / "engine" / "cli" / "ssh-packages.mjs"
SUPPORT = ROOT / "engine" / "cli" / "ssh-support"
OPENSSH_VERSION = "1:10.0p1-7+deb13u4"
OPENSSH_DISPLAY_VERSION = "10.0p2"

MAIN_BASES = (
    "https://deb.debian.org/debian/",
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
    "https://mirror.nju.edu.cn/debian/",
    "https://mirrors.tencent.com/debian/",
)
SECURITY_BASES = (
    "https://deb.debian.org/debian-security/",
    "https://security.debian.org/debian-security/",
    "https://mirrors.aliyun.com/debian-security/",
    "https://mirrors.huaweicloud.com/debian-security/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian-security/",
)
SNAPSHOT_BASE = "https://snapshot.debian.org/file/"

BINARIES = ("scp", "sftp", "ssh", "ssh-add", "ssh-agent", "ssh-argv0", "ssh-copy-id", "ssh-keygen", "ssh-keyscan")
HELPERS = ("ssh-keysign", "ssh-pkcs11-helper", "ssh-sk-helper")

# (包名, 版本, 归档路径, 字节, sha256, sha1)
OPENSSH = (
    "openssh-client",
    "1:10.0p1-7+deb13u4",
    "pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
    926832,
    "e900c13c9a5267714fc2c2c1f369fe4a667c7dd4031266b1480250320f0bfcfb",
    "a11a3a99492a69b6cfa862dfb1197334ca08bce3",
)
# (包名, 版本, 归档路径, 字节, sha256, sha1, 库在包里的路径, 落盘的 NEEDED 名)
LIBS = (
    ("libbsd0", "0.12.2-2", "pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb", 128944, "6827c1b3ad8dcbf3478803f9150359433e3376a3bde01c4503888a22eb3924e3", "bf9e11cc725cba043e9bc68835837aa9deaf746c", "usr/lib/aarch64-linux-gnu/libbsd.so.0.12.2", "libbsd.so.0"),
    ("libcap2", "1:2.75-10+deb13u1+b3", "pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb", 28568, "863aa5b9cdf6f80010b48982d4639126b09a89eeef2c0c5c7be226297c811581", "2f11f716354a7ab401a65d0779de2579965dca5d", "usr/lib/aarch64-linux-gnu/libcap.so.2.75", "libcap.so.2"),
    ("libcbor0.10", "0.10.2-2", "pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb", 27372, "5e129095192ff766884e5ed13260644e510d20ed6b4facc47809bf2cb630117d", "b6fc2eed791c948b334e765a9fcad32e7a116c62", "usr/lib/aarch64-linux-gnu/libcbor.so.0.10.2", "libcbor.so.0.10"),
    ("libcom-err2", "1.47.2-3+b12", "pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb", 24932, "1acba7e14a17a3f4b8008454e1a75840a5cdff4259d3c1d369092d82089ea0d8", "2e84eee074d761fce690376c1cf7e052fca6c3e6", "usr/lib/aarch64-linux-gnu/libcom_err.so.2.1", "libcom_err.so.2"),
    ("libedit2", "3.1-20250104-1", "pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb", 89296, "496c31df89fac9cb7e98102fcc21daf887376dcd9914f6322c86dd5bd4360ff1", "15b1682c4cc74efa277bd7f8793a26f17ed48f24", "usr/lib/aarch64-linux-gnu/libedit.so.2.0.75", "libedit.so.2"),
    ("libfido2-1", "1.15.0-1+b1", "pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb", 74348, "510f81957f2905c57d3d8681c3ed9bf68a17bfb254d721a578c88edd8158477c", "4a4636c1cc85f2426b588fb9a0ac77c7daac9b33", "usr/lib/aarch64-linux-gnu/libfido2.so.1.15.0", "libfido2.so.1"),
    ("libgssapi-krb5-2", "1.21.3-5+deb13u2", "pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb", 127872, "10eed2ae453ec56135bf23fbf8b2b19cc6536017a3fe7702814c2bc6e185bf8c", "8a0e3be94ba0d3290d0f6111fa5df5539e0ebfe7", "usr/lib/aarch64-linux-gnu/libgssapi_krb5.so.2.2", "libgssapi_krb5.so.2"),
    ("libk5crypto3", "1.21.3-5+deb13u2", "pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb", 82180, "1982449c930a9b52de8f976cb53af9e8aafb4382e63d7f619659a1e408a2cc5c", "e4b7c6786c1285ac1262516b5a845ae6116de16f", "usr/lib/aarch64-linux-gnu/libk5crypto.so.3.1", "libk5crypto.so.3"),
    ("libkeyutils1", "1.6.3-6", "pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb", 9716, "5e680f317a6613161986417fb3ed63007c9228343f5ac2348551b103cc7fd7b4", "bcb2ef3b92a9a8dd5652b73efa8b1beeb5e07d0a", "usr/lib/aarch64-linux-gnu/libkeyutils.so.1.10", "libkeyutils.so.1"),
    ("libkrb5-3", "1.21.3-5+deb13u2", "pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb", 309152, "613608b23bf38abc0ddbf167e6498e443e3cfb3d48e397f01a1af4d3497779f7", "2e27d7c6b55403a792128be0c84c50eb91bccd7b", "usr/lib/aarch64-linux-gnu/libkrb5.so.3.3", "libkrb5.so.3"),
    ("libkrb5support0", "1.21.3-5+deb13u2", "pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb", 33236, "637bc4633e83c7d46c08aa00e1680440bd63a1329e5e552955dab59579ddf1d4", "f76e7a513ea86ece4a7db62d43fc26356af383aa", "usr/lib/aarch64-linux-gnu/libkrb5support.so.0.1", "libkrb5support.so.0"),
    ("libmd0", "1.1.0-2+b1", "pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb", 33664, "772e86842fd3fa1816a0cfee4833a73996aaa550461491543b886b9c8f999052", "8116ea5ad4527d00e5555b62a35aae2869ebd51c", "usr/lib/aarch64-linux-gnu/libmd.so.0.1.0", "libmd.so.0"),
    ("libpcre2-8-0", "10.46-1~deb13u3", "pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb", 262648, "1a02b7129990690ea095fd35d7ace6853742923d158019e1fb4ef27efd2c51a7", "278de97d430c18fce681d027ecd0b3b13fb667ef", "usr/lib/aarch64-linux-gnu/libpcre2-8.so.0.14.0", "libpcre2-8.so.0"),
    ("libselinux1", "3.8.1-1", "pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb", 79352, "fc13da4c7783b8f4361d92ef1045931f298d1b0ac78ed1a85c2232615f49fc6f", "fb4a4673feba6e9418143e9bf3f43743f94bb494", "usr/lib/aarch64-linux-gnu/libselinux.so.1", "libselinux.so.1"),
    ("libssl3t64", "3.5.10-1~deb13u1", "pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb", 2781672, "4b4eaf64e5c5eccbbd561f30620f4e37e66b32de0cde5f90c7c44f5c2a42fc56", "4862f730fdc245eacb70aee01d24e0ab3525a176", "usr/lib/aarch64-linux-gnu/libcrypto.so.3", "libcrypto.so.3"),
    ("libtinfo6", "6.5+20250216-2", "pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb", 341360, "2a747f7fff3c2347c357387a7133df997410f07ba1b1df1a1461a97bd7fbc2fc", "50dda313e588973a1657f81fce4cbb1d3b000055", "usr/lib/aarch64-linux-gnu/libtinfo.so.6.5", "libtinfo.so.6"),
    ("libudev1", "257.13-1~deb13u1", "pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb", 144536, "459b1c9c17cc3c586e90d13d2a991715d498c6eed6c046cabf321021167bc380", "8cd4ebb59c350a4214d6e45398cbe3b558940ab2", "usr/lib/aarch64-linux-gnu/libudev.so.1.7.10", "libudev.so.1"),
)

EXPECTED_PACKAGES = 18
EXPECTED_FILES = 48
EXPECTED_INSTALLED_BYTES = 15933391
EXPECTED_DOWNLOAD_BYTES = 5505680


class CheckError(Exception):
    pass


def digest(data):
    return hashlib.sha256(data).hexdigest()


def package_urls(file, sha1):
    bases = SECURITY_BASES if file.startswith("pool/updates/") else MAIN_BASES
    name = file.rsplit("/", 1)[-1]
    return [base + file for base in bases] + [f"{SNAPSHOT_BASE}{sha1}/{name}"]


def package_specs():
    """全部 18 个包的清单（顺序：openssh-client 在前，库按包名字典序）。"""
    specs = []
    root = {
        "name": OPENSSH[0],
        "version": OPENSSH[1],
        "file": OPENSSH[2],
        "bytes": OPENSSH[3],
        "sha256": OPENSSH[4],
        "sha1": OPENSSH[5],
        "urls": package_urls(OPENSSH[2], OPENSSH[5]),
        "pick": [
            *({"exact": f"usr/bin/{name}", "dest": f"bin/{name}", "mode": 0o755} for name in BINARIES),
            *({"exact": f"usr/lib/openssh/{name}", "dest": f"lib/openssh/{name}", "mode": 0o755} for name in HELPERS),
            {"exact": "etc/ssh/ssh_config", "dest": "etc/ssh/ssh_config", "mode": 0o644},
            {"exact": "usr/share/doc/openssh-client/copyright", "dest": "LICENSES/openssh-client_copyright", "mode": 0o644},
        ],
    }
    specs.append(root)
    for name, version, file, size, sha256, sha1, lib_path, soname in LIBS:
        specs.append({
            "name": name,
            "version": version,
            "file": file,
            "bytes": size,
            "sha256": sha256,
            "sha1": sha1,
            "urls": package_urls(file, sha1),
            "pick": [
                {"exact": lib_path, "dest": f"lib/{soname}", "mode": 0o755},
                {"exact": f"usr/share/doc/{name}/copyright", "dest": f"LICENSES/{name}_copyright", "mode": 0o644},
            ],
        })
    return specs


def fetch(urls, log):
    last = None
    for url in urls:
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build-ssh-packages"})
            with urllib.request.urlopen(request, timeout=120) as response:
                data = response.read()
            log(f"  下了 {len(data)} 字节 ← {url}")
            return data
        except Exception as error:  # 换下一个来源
            last = error
            log(f"  取不到 {url}：{error}")
    raise CheckError(f"所有来源都取不到：{urls[0]}（{last}）")


def load_deb(spec, log, network):
    target = CACHE / spec["file"].rsplit("/", 1)[-1]
    if not target.is_file():
        if not network:
            raise CheckError(f"缓存里没有 {target.name}（{target}）")
        data = fetch(spec["urls"], log)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    data = target.read_bytes()
    if len(data) != spec["bytes"] or digest(data) != spec["sha256"]:
        raise CheckError(f"{target} 和清单对不上：{len(data)} 字节 / {digest(data)}，清单是 {spec['bytes']} / {spec['sha256']}")
    return data


def ar_members(data):
    """解析 .deb 的 ar 归档，返回 {name: bytes}。"""
    if not data.startswith(b"!<arch>\n"):
        raise CheckError("不是 .deb（开头不是 ar 归档）")
    offset = 8
    members = {}
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        if header[58:60] != b"`\n":
            raise CheckError("ar 头坏了")
        name = header[0:16].decode("ascii", "replace").strip().rstrip("/")
        try:
            size = int(header[48:58].decode("ascii").strip())
        except ValueError:
            raise CheckError("ar 成员大小读不出来")
        start = offset + 60
        members[name] = data[start:start + size]
        offset = start + size
        if offset % 2 == 1:
            offset += 1
    return members


def deb_entries(data):
    """从 .deb 的 data.tar.xz 里列出普通文件：{包内路径: 字节数}。软链 / 目录不算。"""
    members = ar_members(data)
    raw = members.get("data.tar.xz")
    if raw is None:
        raise CheckError("data.tar.xz 不在（这个包不是 xz 压缩的？）")
    entries = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:xz") as archive:
        for member in archive.getmembers():
            if member.isfile():
                name = member.name
                while name.startswith("./"):
                    name = name[2:]
                entries[name] = member.size
    return entries


def render(log, network):
    specs = package_specs()
    if len(specs) != EXPECTED_PACKAGES:
        raise CheckError(f"包数不对：{len(specs)}，应当是 {EXPECTED_PACKAGES}")

    download = 0
    extracted_files = 0
    extracted_bytes = 0
    details = []
    for spec in specs:
        data = load_deb(spec, log, network)
        download += len(data)
        entries = deb_entries(data)
        for rule in spec["pick"]:
            exact = rule["exact"]
            if exact not in entries:
                raise CheckError(f"{spec['name']} 里没有 {exact}（或者不是普通文件）")
            extracted_files += 1
            extracted_bytes += entries[exact]
        details.append((spec, entries))

    if download != EXPECTED_DOWNLOAD_BYTES:
        raise CheckError(f"下载字节和钉住的值对不上：{download}，应当是 {EXPECTED_DOWNLOAD_BYTES}")

    fingerprint = digest("".join(f"{spec['file']} {spec['sha256']}\n" for spec in specs).encode("utf-8"))

    sources = [
        "外置 SSH（OpenSSH 客户端）的来源说明（engine/cli/ssh-support/SOURCES.txt）——由 tools/build-ssh-packages.py 生成。",
        "",
        f"OpenSSH 客户端：Debian 13（trixie）官方包 openssh-client {OPENSSH_VERSION}（linux/arm64，glibc 2.38 符号上限，",
        "由引擎已有的 engine/glibc241 提供 libc / 加载器 / libz 等；安装时在设备上从 Debian 官方和公开镜像下载，",
        "逐包核对字节数和 sha256，不自己托管，不用任何私有存储）。",
        "",
        "全部可执行文件都装（做法 A：只当普通工具、给模型用；要生成密钥、传文件、端口转发）：",
        "  bin/ssh、bin/scp、bin/sftp、bin/ssh-keygen、bin/ssh-keyscan、bin/ssh-add、bin/ssh-agent",
        "  bin/ssh-argv0、bin/ssh-copy-id（shell 脚本，经启动器跑不了，只落盘）",
        "  lib/openssh/ssh-keysign、lib/openssh/ssh-pkcs11-helper、lib/openssh/ssh-sk-helper（helper 只落盘）",
        "  etc/ssh/ssh_config、LICENSES/openssh-client_copyright",
        "17 个运行时库包各取一个 .so 落到 lib/<NEEDED 名> + copyright 到 LICENSES/。",
        "",
        "每个包（顺序和 ssh-packages.mjs 的 SSH_PACKAGES 一致）：",
        "",
        "  包名 | 版本 | 归档路径 | 字节 | sha256 | 来源数 | 取的件数",
        "  ----------------------------------------------------------------------------------------------------",
    ]
    for spec, _ in details:
        sources.append(
            f"  {spec['name']} | {spec['version']} | {spec['file']} | {spec['bytes']} | {spec['sha256']} | "
            f"{len(spec['urls'])} | {len(spec['pick'])}"
        )
    sources.append("")
    sources.append("每个包的下载地址（任何一处下回来的字节都要按上面的字节和 sha256 核对）：")
    for spec, _ in details:
        sources.append(f"  {spec['name']}:")
        for url in spec["urls"]:
            sources.append(f"    {url}")
    sources.append("")
    sources.append("取哪些文件（pick；和 engine/cli/tar.mjs 的 extractDebPick 同口径，软链不落盘）：")
    for spec, _ in details:
        sources.append(f"  {spec['name']}:")
        for rule in spec["pick"]:
            sources.append(f"    {rule['exact']} -> {rule['dest']} (mode {rule['mode']:04o})")
    sources.append("")
    sources.append("许可：")
    sources.append("  OpenSSH 项目：BSD 式许可（见 LICENSES/openssh-client_copyright）；")
    sources.append("  各依赖库的许可原文都在 LICENSES/<包名>_copyright（取自 Debian 官方包的 usr/share/doc/<包>/copyright）。")
    sources.append("")
    support = {"SOURCES.txt": ("\n".join(sources) + "\n").encode("utf-8")}
    support_bytes = sum(len(content) for content in support.values())
    installed = extracted_bytes
    installed_files = extracted_files

    if installed != EXPECTED_INSTALLED_BYTES:
        raise CheckError(f"装好字节和钉住的值对不上：{installed}，应当是 {EXPECTED_INSTALLED_BYTES}")
    if installed_files != EXPECTED_FILES:
        raise CheckError(f"装好文件数和钉住的值对不上：{installed_files}，应当是 {EXPECTED_FILES}")

    lines = [
        "// 外置 SSH（OpenSSH 客户端，Debian 13 trixie 官方包）的包清单：18 个 .deb，装的时候在设备上逐包下载、",
        "// 校验、只取要的文件（和 curl / PHP / ImageMagick 同一个装法，archive: \"deb-pick\"）。不自己托管，不用任何私有存储。",
        "//",
        "// 由 tools/build-ssh-packages.py 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：",
        "//   python3 -I tools/build-ssh-packages.py            生成（缓存里没有的 .deb 从公开源下载）",
        "//   python3 -I tools/build-ssh-packages.py --check    只核对、不联网",
        "//",
        f"// 版本钉死：openssh-client {OPENSSH_VERSION}（glibc 2.38 符号上限；引擎已有的 engine/glibc241 提供 libc / 加载器 / libz 等）。",
        "// 做法 A（只当普通工具、给模型用）：全部可执行文件都装——ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add /",
        "// ssh-agent + 2 个脚本（ssh-copy-id / ssh-argv0，经启动器跑不了，只落盘）+ 3 个 helper（lib/openssh/）。",
        "// 17 个库包各取真正的 .so 文件按 NEEDED 名落到 lib/<soname> + copyright；引擎 glibc241 已有的库不收。",
        "// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。",
        "// 来源顺序：主池 官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot；安全池 官方 + security.debian.org +",
        "// 阿里云 / 华为云 / 清华 + snapshot。哪个来源下回来的都照样按 bytes / sha256 核对。",
        "//",
        "// 装好之后的布局（files/cli/ssh/）：",
        "//   bin/ssh、bin/scp、bin/sftp、bin/ssh-keygen、bin/ssh-keyscan、bin/ssh-add、bin/ssh-agent、bin/ssh-argv0、bin/ssh-copy-id",
        "//   lib/openssh/{ssh-keysign,ssh-pkcs11-helper,ssh-sk-helper}",
        "//   lib/<NEEDED 名>                  17 个依赖库平铺（含 libcrypto.so.3；glibc241 那套已有的不收）",
        "//   etc/ssh/ssh_config              客户端系统配置（-F /dev/null 可以丢掉它）",
        "//   LICENSES/<包>_copyright          每个被取的包的 copyright 原文",
        "//   SOURCES.txt                      附件的来源说明",
        "//",
        "// 数字怎么来的（生成器从 .deb 里现算，不是估的）：",
        f"//   包数 {len(specs)}：openssh-client + 17 个 NEEDED 闭包里的库包；glibc241 已有的 libc / 加载器 / libz 等不取。",
        f"//   SSH_DOWNLOAD_BYTES = {download}    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。",
        f"//   SSH_INSTALLED_BYTES = {installed}    从包里取的 {extracted_files} 个文件的字节数（pick 命中的普通文件）；",
        f"//     附件 engine/cli/ssh-support/ 只有 SOURCES.txt（{support_bytes} 字节），装的时候也落进工具目录，不在这两个数里。",
        f"//   SSH_INSTALLED_FILES = {installed_files}    从包里取的 {extracted_files} 个文件。",
        f"//   SSH_PACKAGES_SHA256 = {fingerprint}",
        "//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave / PHP 同一个算法；",
        "//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。",
        "//",
        "// 没验的：电脑上只能做静态核对（包、闭包、ELF 符号版本）；ssh 在手机上起不起得来、密钥认证、known_hosts、传文件、",
        "// 端口转发、git 走 SSH，都要真机验（见 SSH 调研的 06 验证清单）。",
        "",
        f'export const SSH_OPENSSH_VERSION = "{OPENSSH_VERSION}";',
        "// 包文件名是 openssh-client_10.0p1-7+deb13u4，但包里的二进制自报 10.0p2（ssh -V 实测 OpenSSH_10.0p2 Debian-7+deb13u4）；对外显示按二进制自报的写。",
        f'export const SSH_VERSION = "{OPENSSH_DISPLAY_VERSION}";',
        f'export const SSH_PACKAGES_SHA256 = "{fingerprint}";',
        f"export const SSH_DOWNLOAD_BYTES = {download};",
        f"export const SSH_INSTALLED_BYTES = {installed};",
        f"export const SSH_INSTALLED_FILES = {installed_files};",
        "",
        "export const SSH_PACKAGES = [",
    ]
    for spec, _ in details:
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
            lines.append(
                f"      {{ exact: {json.dumps(rule['exact'])}, dest: {json.dumps(rule['dest'])}, mode: 0o{rule['mode']:o} }},"
            )
        lines.append("    ],")
        lines.append("  },")
    lines += ["];", ""]
    return "\n".join(lines), support


def compare_support(support, problems):
    wanted = set(support)
    if SUPPORT.is_dir():
        for path in sorted(SUPPORT.rglob("*")):
            if path.is_dir():
                continue
            relative = path.relative_to(SUPPORT).as_posix()
            if relative not in wanted:
                problems.append(f"engine/cli/ssh-support/{relative} 不该在这里（生成器不产它）")
    for relative, content in sorted(support.items()):
        target = SUPPORT / relative
        if not target.is_file():
            problems.append(f"engine/cli/ssh-support/{relative} 不在")
        elif target.read_bytes() != content:
            problems.append(f"engine/cli/ssh-support/{relative} 和生成器现在算出来的不一样")


def main():
    parser = argparse.ArgumentParser(description="外置 SSH 的包清单和附件（engine/cli/ssh-packages.mjs + engine/cli/ssh-support/）")
    parser.add_argument("--check", action="store_true", help="只核对、不联网：缓存里的 .deb 和清单一致、生成物和现在重新算的一字不差")
    args = parser.parse_args()
    log = (lambda message: print(f"  {message}", file=sys.stderr)) if not args.check else (lambda message: None)
    try:
        text, support = render(log, network=not args.check)
        if args.check:
            problems = []
            if not OUT.is_file():
                problems.append(f"{OUT} 不在")
            elif OUT.read_text(encoding="utf-8") != text:
                problems.append(f"{OUT} 和生成器现在算出来的不一样（改了清单没重新生成？）")
            compare_support(support, problems)
            if problems:
                for line in problems:
                    print(f"  - {line}", file=sys.stderr)
                raise CheckError("engine/cli/ssh-packages.mjs 或 engine/cli/ssh-support/ 和生成器对不上")
            print(
                f"ok：缓存里的 {EXPECTED_PACKAGES} 个 .deb 和清单一致；ssh-packages.mjs 和附件目录（{len(support)} 个文件）一字不差，"
                f"下载 {EXPECTED_DOWNLOAD_BYTES} 字节、装好 {EXPECTED_FILES} 个文件 {EXPECTED_INSTALLED_BYTES} 字节"
            )
            return
        OUT.write_text(text, encoding="utf-8")
        for relative, content in support.items():
            target = SUPPORT / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.is_file() or target.read_bytes() != content:
                target.write_bytes(content)
                log(f"写了 engine/cli/ssh-support/{relative}")
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_file() and path.relative_to(SUPPORT).as_posix() not in support:
                path.unlink()
                log(f"删了 engine/cli/ssh-support/{path.relative_to(SUPPORT).as_posix()}")
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        print(
            f"已生成 engine/cli/ssh-packages.mjs（{EXPECTED_PACKAGES} 个包，下载 {EXPECTED_DOWNLOAD_BYTES} 字节）"
            f"和 engine/cli/ssh-support/（{len(support)} 个文件），装好 {EXPECTED_FILES} 个文件 {EXPECTED_INSTALLED_BYTES} 字节"
        )
    except CheckError as error:
        print(f"不对：{error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
