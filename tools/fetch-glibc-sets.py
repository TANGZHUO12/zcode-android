#!/usr/bin/env python3
# 多套 glibc 的运行库和加载器：给需要不同 glibc 版本的官方 Linux 版命令行工具用。
# 已知的套只有一张表：SETS（编号 → Debian 版本、包与校验值、文件映射、补丁调用点数、补丁后的校验值）。
# 启动器和护栏那边对应的表在 tools/native/cli-policy.h，engine/guard-rules.cjs 里有一份同样的 JS 列表，测试钉着两边一样。
#
#   python3 -I tools/fetch-glibc-sets.py                  两套都取包、核对、打补丁、写进 engine/glibc<编号>/，加载器另外
#                                                          写进安装库目录并重算安装库目录的校验清单（出包时用）
#   python3 -I tools/fetch-glibc-sets.py --set <编号>      只做这一套
#   python3 -I tools/fetch-glibc-sets.py --check           只核对（不带 --set 就把每一套都核一遍）
#   python3 -I tools/fetch-glibc-sets.py --set <编号> --check
#
# 为什么要有这些套：engine/glibc/ 那套 2.31 是 Debian 11 的，足够的工具都跑得了，但有些新工具要 2.32 以上的符号，
# 2.31 的加载器在加载阶段就失败。每套都是 Debian 官方包：清单里给工具写明 glibc: "<编号>" 的才走那一套，
# 其余工具照旧用 2.31（engine/glibc/，脚本 tools/fetch-glibc.py 一个字节都不动）。每套完全隔离：各自的目录
# （engine/glibc<编号>）、各自的加载器（安装库目录里的 libld<编号>.so）。启动器按规则文件里这个工具的 glibc 字段
# 选一套，选错/缺东西就不运行（退出码 126），绝不退回去用别的套。
#
# 为什么还要打补丁（和 2.31 的 libpthread 同一个原因，见 tools/fetch-glibc.py 文件头）：glibc 初始化时会无条件调
# set_robust_list（调用号 99），安卓的 App 进程系统调用白名单直接 SIGSYS 杀进程；这一步在 LD_PRELOAD 的垫片之前，
# 垫片救不了。所以把「mov x8,#99; svc #0」里的 svc 换成「mov x0, xzr」（当成功返回）。每套的 libc.so.6 与加载器里
# 各有几处调用点钉在 SETS 里（不是恰好那么多处就拒绝出包）。
#
# rseq（调用号 293）：2.35 起 glibc 启动时会注册 rseq，安卓的白名单也拦它，而且同样排在垫片之前。这些套的加载器里
# 都有 glibc.pthread.rseq=0 这个 tunable：启动器给用了非 2.31 套的工具设 GLIBC_TUNABLES=glibc.pthread.rseq=0
# （主会话先在真机上验它能不能过）。过不了再打开下面的 PATCH_RSEQ：把「mov x8,#293; svc #0」里的 svc 换成
# 「mov x0, #-38」（返回 -ENOSYS，调用方按内核不支持处理），两种状态下的 sha256 都已钉死在 SETS 里。
# 默认只关不补（PATCH_RSEQ = False）。
#
# 产物有两处（每套各一份）：
#   engine/glibc<编号>/（随引擎包带，build-engine.mjs 会拷进引擎包；和 engine/glibc 并列，互不覆盖）
#     ld-2.x.so、libc.so.6 等 21 个文件（前 20 个文件名和 engine/glibc 一一对应；libmvec.so.1 是 2.31 那套没有的）
#     + SOURCES.txt + manifest.json
#   android/prebuilts/jniLibs/arm64-v8a/libld<编号>.so   加载器（Debian 的 ld-linux-aarch64.so.1）。同一份字节在
#     engine/glibc<编号>/ld-2.x.so 里也留一份（校验值钉在下面），--check 核对两处逐字节相同。
#     为什么还要放安装库目录、为什么叫这个名字：和 2.31 那套一样——glibc 程序只能由它来跑，而安卓不让执行 App
#     数据目录里的程序，加载器必须由内核直接执行，只能放进安装库目录（nativeLibraryDir）；系统只把 lib 开头、.so
#     结尾的文件当原生库解出来，所以叫 libld<编号>.so（和 libld231.so 并列）。
#   全部按 64KB 对齐（Debian arm64 就是这么编的），4KB / 16KB 页的手机都能加载；libc 和加载器按 64KB 核。
import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JNIBS = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
DEPS_CACHE = Path.home() / ".zcode-android" / "deps-cache"
MIRRORS = [
    "https://mirrors.tuna.tsinghua.edu.cn/debian",
    "https://mirrors.ustc.edu.cn/debian",
    "https://mirrors.aliyun.com/debian",
    "https://deb.debian.org/debian",
]
MOV_X8_99 = bytes.fromhex("680c80d2")          # mov x8, #99（set_robust_list 的调用号）
MOV_X8_293 = bytes.fromhex("a82480d2")         # mov x8, #293（rseq 的调用号）
SVC = bytes.fromhex("010000d4")                # svc #0
MOV_X0_XZR = bytes.fromhex("e0031faa")         # mov x0, xzr（当「成功」返回）
MOV_X0_MINUS_ENOSYS = bytes.fromhex("a0048092")  # mov x0, #-38（-ENOSYS；NDK llvm 汇编核对：a0 04 80 92）
# rseq 先「只关不补」：启动器给用了这些套的工具设 GLIBC_TUNABLES=glibc.pthread.rseq=0（主会话在真机上先验这个）。
# 真机过不了就改成 True，重新跑一次本脚本（SETS 里两种状态的 sha256 都已钉死）。
PATCH_RSEQ = False
ALIGN_16K = 0x4000
ALIGN_64K = 0x10000

# 每套一张表。键就是套的编号（启动器 / 护栏 / 规则文件里的 glibc 字段值）。要加一套或删一套，只动这里（和
# tools/native/cli-policy.h、engine/guard-rules.cjs 里对应的那张表）。版本、字节数、sha256 都从发行版的
# Packages.xz 索引里查出后钉死，不手抄。
SETS = {
    "241": {
        "glibc_version": "2.41",
        "debian": "Debian 13 trixie",
        "suite": "trixie",
        "cache": "debian13-glibc",
        # Debian 13 trixie 官方索引 dists/trixie/main/binary-arm64/Packages.xz（2026-12-18 核对）。
        "packages": {
            "libc6": {
                "version": "2.41-12+deb13u5",
                "filename": "pool/main/g/glibc/libc6_2.41-12+deb13u5_arm64.deb",
                "sha256": "0966fc3da1a26cc57647c68b5736f791b6e7eb498173a7993f63b6c89b4ed4f5",
                "bytes": 2488872,
            },
            "libgcc-s1": {
                "version": "14.2.0-19",
                "filename": "pool/main/g/gcc-14/libgcc-s1_14.2.0-19_arm64.deb",
                "sha256": "1108bc87879833d6d9a145f22a4a15cddb34e065b4b5f4b97bee586adbac2851",
                "bytes": 54104,
            },
            "libstdc++6": {
                "version": "14.2.0-19",
                "filename": "pool/main/g/gcc-14/libstdc++6_14.2.0-19_arm64.deb",
                "sha256": "6669b0c52a2e7c6af9adfdabce3ff6e286065cdfbc7b85280862b5f799daebee",
                "bytes": 637536,
            },
            "libatomic1": {
                "version": "14.2.0-19",
                "filename": "pool/main/g/gcc-14/libatomic1_14.2.0-19_arm64.deb",
                "sha256": "7ccff90234484bf21ae5ecb79d25b6a84b2f4038f65dd139085b2e3a937cd8dc",
                "bytes": 10128,
            },
            "zlib1g": {
                "version": "1:1.3.dfsg+really1.3.1-1+deb13u1",
                "filename": "pool/main/z/zlib/zlib1g_1.3.dfsg+really1.3.1-1+deb13u1_arm64.deb",
                "sha256": "0e41b3d7ad8ad7fcd36dd4d61ca91a70018478fc4af652e044f4be770784ddff",
                "bytes": 85028,
            },
            "libexpat1": {
                "version": "2.9.0-1~deb13u1",
                "filename": "pool/main/e/expat/libexpat1_2.9.0-1~deb13u1_arm64.deb",
                "sha256": "d9e1c50fcdad079fe16d77f1578adcc763be1bf7f2da7fa8adca7010b0c84c83",
                "bytes": 113920,
            },
            "libzstd1": {
                "version": "1.5.7+dfsg-1",
                "filename": "pool/main/libz/libzstd/libzstd1_1.5.7+dfsg-1_arm64.deb",
                "sha256": "924540bd59fdbfa77a0604360efdaca54411a43daf11c7e002a3c64791b67448",
                "bytes": 266052,
            },
            "liblzma5": {
                "version": "5.8.1-1+deb13u2",
                "filename": "pool/main/x/xz-utils/liblzma5_5.8.1-1+deb13u2_arm64.deb",
                "sha256": "88f3aa499dc30edf01b9209ab40f11e37edfbecef971f84f4721de1874ed4827",
                "bytes": 302984,
            },
            "libbz2-1.0": {
                "version": "1.0.8-6",
                "filename": "pool/main/b/bzip2/libbz2-1.0_1.0.8-6_arm64.deb",
                "sha256": "3537fe4fc577a60c8a9568873cd577db7ebc135eb8bb1825f18caf8972d9d2f2",
                "bytes": 37772,
            },
        },
        # Debian 13 的包里文件都在 usr/lib/aarch64-linux-gnu/ 下面（usr/lib/ld-linux-aarch64.so.1 是软链，不落）。
        "files": {
            ("libc6", "usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1"): "ld-2.41.so",
            ("libc6", "usr/lib/aarch64-linux-gnu/libc.so.6"): "libc.so.6",
            ("libc6", "usr/lib/aarch64-linux-gnu/libm.so.6"): "libm.so.6",
            # libmvec：glibc 自己的一部分（向量数学库），2.31 那套没带；ImageMagick 写 HEIC 用的 libx265 依赖它。
            ("libc6", "usr/lib/aarch64-linux-gnu/libmvec.so.1"): "libmvec.so.1",
            ("libc6", "usr/lib/aarch64-linux-gnu/libdl.so.2"): "libdl.so.2",
            ("libc6", "usr/lib/aarch64-linux-gnu/libpthread.so.0"): "libpthread.so.0",
            ("libc6", "usr/lib/aarch64-linux-gnu/librt.so.1"): "librt.so.1",
            ("libc6", "usr/lib/aarch64-linux-gnu/libresolv.so.2"): "libresolv.so.2",
            ("libc6", "usr/lib/aarch64-linux-gnu/libnss_files.so.2"): "libnss_files.so.2",
            ("libc6", "usr/lib/aarch64-linux-gnu/libnss_dns.so.2"): "libnss_dns.so.2",
            ("libc6", "usr/lib/aarch64-linux-gnu/libanl.so.1"): "libanl.so.1",
            ("libc6", "usr/lib/aarch64-linux-gnu/libnsl.so.1"): "libnsl.so.1",
            ("libc6", "usr/lib/aarch64-linux-gnu/libutil.so.1"): "libutil.so.1",
            ("libgcc-s1", "usr/lib/aarch64-linux-gnu/libgcc_s.so.1"): "libgcc_s.so.1",
            ("libstdc++6", "usr/lib/aarch64-linux-gnu/libstdc++.so.6"): "libstdc++.so.6",
            ("libatomic1", "usr/lib/aarch64-linux-gnu/libatomic.so.1"): "libatomic.so.1",
            ("zlib1g", "usr/lib/aarch64-linux-gnu/libz.so.1"): "libz.so.1",
            ("libexpat1", "usr/lib/aarch64-linux-gnu/libexpat.so.1"): "libexpat.so.1",
            ("libzstd1", "usr/lib/aarch64-linux-gnu/libzstd.so.1"): "libzstd.so.1",
            ("liblzma5", "usr/lib/aarch64-linux-gnu/liblzma.so.5"): "liblzma.so.5",
            ("libbz2-1.0", "usr/lib/aarch64-linux-gnu/libbz2.so.1.0"): "libbz2.so.1.0",
        },
        "robust_sites": {"libc": 2, "loader": 1},
        "rseq_sites": {"libc": 1, "loader": 1},
        "pinned_sha256": {
            "ld-2.41.so": "ba646a346ebfc1b0d5f86c4f5e1bf80821696089fbabf5d0f124616d1f450ee4",
            "libanl.so.1": "76adaed6c3d615135dd2ec39a80b1636d7baf745afa3ee77f4fc7a04efe948b2",
            "libatomic.so.1": "6465c95aef505776652e9caf582d54c67b8e6314ae5a26973bd188b8f5d56c8e",
            "libbz2.so.1.0": "810fa9b02adc39be4a7542bde79f1da0575e9bbdf8fc3c27deeb1ee97f59fe46",
            "libc.so.6": "a998b9d70ad98c5d9d6c359daaf97756e813428070269757e4127f52c879fe04",
            "libdl.so.2": "8023ba7cb6ecabb57d1910ecd24ce347cba5653d1b547d9c7950301ed59716ca",
            "libexpat.so.1": "9852d754604063d671c14e66817b2d55d70883ac83208af3d85a8b847e66c522",
            "libgcc_s.so.1": "9a146967dc38c3820c5dc21c3209812655f66b6551264072b187bd0e787947e0",
            "liblzma.so.5": "abc92a2b9322d612f7a7f418b25965361098d0a534c5527fc692f2f0c33d0f9f",
            "libm.so.6": "a8afb2d1f4a0c5e14c0fc82f794ec839eafe29738907aa92895410f57630bbe2",
            "libmvec.so.1": "56a0c6ff299d2961dc75e94161164aef4721f490ee8bdb23c27ea806e1f1f13f",
            "libnsl.so.1": "e86e41cfd758953005042ba1d63f4ef8bf7695135b9670e0c1036e37e084a063",
            "libnss_dns.so.2": "a69d397ca7b354e1e954ce87cbb046c06a62d8042721f90d6d9ef47773af2e7d",
            "libnss_files.so.2": "5dff3521fe00ea802ff94f4285f35e9038f52fc80ba4906db068392cb4eff272",
            "libpthread.so.0": "b4f0bcbb029e42861545757592356a490d87ef42cfa8a7f2d4295846e42698b5",
            "libresolv.so.2": "32350d33eecae756cbc154555f329e908c4552c642c650d9720cd6edb29d3d66",
            "librt.so.1": "a4b07c4b8bf45da4ec97170e6cd15097c42af1f94124a9ab251551a9a0a79556",
            "libstdc++.so.6": "fff1f0050a33ddf29c44634c7639ac16e2573a61e3daab4fcc4c007b432ccf19",
            "libutil.so.1": "7a9ee1e1a208b3721b1cacc5c68beb8f03c588cc270da5842af0c2de368d5354",
            "libz.so.1": "ac4b7f163145ca73ddba8e657cc35c5b5380ce01f75cbf3b65f8deeebd9c1e72",
            "libzstd.so.1": "1279c4edfbfb08878b5b7fb40d392c1bdc9b30100d9b7a019d4aefaf10d2046c",
        },
        "pinned_sha256_rseq": {
            "libc.so.6": "a6af1826ad8f35eb218b5f38f5ac6d36501011ec9a292be833de9baf33631956",
            "ld-2.41.so": "df4429f83b7d4565ca90fdccf8c2f3f4c68c1bbe4a3f3f2790ba166e35706dfc",
        },
    },
}
SET_IDS = list(SETS)


def set_dir_name(set_id):
    return f"glibc{set_id}"


def loader_installed_name(set_id):
    return f"libld{set_id}.so"


def loader_target_name(cfg):
    return f"ld-{cfg['glibc_version']}.so"


def out_dir(set_id):
    return ROOT / "engine" / set_dir_name(set_id)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def expected_hashes(cfg):
    hashes = dict(cfg["pinned_sha256"])
    if PATCH_RSEQ:
        hashes.update(cfg["pinned_sha256_rseq"])
    return hashes


def fetch(url, timeout=120):
    request = urllib.request.Request(url, headers={"User-Agent": "tuya-zcode-fetch-glibc-sets"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def download(name, info, cache, log=print):
    """下载（有缓存就不下）、核对大小和 sha256。镜像按顺序试。"""
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / Path(info["filename"]).name
    if path.is_file():
        data = path.read_bytes()
        if len(data) == info["bytes"] and sha256(data) == info["sha256"]:
            log(f"{name} {info['version']}：用缓存（校验值对得上）")
            return data
        log(f"{name}：缓存的那份校验值对不上，重新下载")
        path.unlink()
    errors = []
    for mirror in MIRRORS:
        url = f"{mirror}/{info['filename']}"
        try:
            log(f"{name} {info['version']}：下载 {url}")
            data = fetch(url)
        except Exception as error:  # noqa: BLE001 —— 换下一个镜像，最后一起报
            errors.append(f"{mirror}: {error}")
            continue
        if len(data) != info["bytes"]:
            errors.append(f"{mirror}: 大小 {len(data)}，应为 {info['bytes']}")
            continue
        if sha256(data) != info["sha256"]:
            errors.append(f"{mirror}: sha256 对不上")
            continue
        path.write_bytes(data)
        log(f"{name}：{len(data)} 字节，校验值对得上")
        return data
    sys.exit(f"{name} 没下下来：\n  " + "\n  ".join(errors))


def clean(name):
    """tar 里的路径统一成「不带 ./ 前缀、不带开头斜杠」的样子。"""
    while name.startswith("./"):
        name = name[2:]
    return name.lstrip("/")


def deb_files(data):
    """.deb 是 ar 归档，里面有一个 data.tar.*；返回 {包里的路径: 字节}（跟文件走，链接解析成真文件）。"""
    if data[:8] != b"!<arch>\n":
        raise SystemExit("不是 ar 归档")
    offset, members = 8, {}
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        size = int(header[48:58].strip())
        body = data[offset + 60:offset + 60 + size]
        name = header[:16].decode().strip().rstrip("/")
        offset += 60 + size + (size % 2)
        if not name.startswith("data.tar"):
            continue
        with tarfile.open(fileobj=io.BytesIO(body), mode="r:*") as tar:
            entries = tar.getmembers()
            for entry in entries:
                if entry.isfile():
                    members[clean(entry.name)] = tar.extractfile(entry).read()
            # libc.so.6 这类在包里是符号链接：按链接把内容也记一份（最后只落真字节，不落软链）。
            for entry in entries:
                if entry.issym() and clean(entry.name) not in members:
                    target = clean(os.path.normpath(os.path.join(os.path.dirname(clean(entry.name)), entry.linkname)))
                    if target in members:
                        members[clean(entry.name)] = members[target]
    return members


def patch_calls(data, marker, replacement, expected, label, call_name):
    """把 [marker]（mov x8,#号）后面 64 字节内的 svc #0 换成 [replacement]。找不到或不是恰好 [expected] 处就拒绝。"""
    out = bytearray(data)
    sites, index = [], out.find(marker)
    while index != -1:
        site = out.find(SVC, index + 4, index + 4 + 64)
        sites.append((index, site))
        index = out.find(marker, index + 1)
    if len(sites) != expected:
        raise SystemExit(f"{label} 里 {call_name} 的「mov x8」应该是 {expected} 处，实际 {len(sites)} 处：这个版本没有验证过，拒绝打包")
    for origin, site in sites:
        if site < 0:
            raise SystemExit(f"{label} 偏移 {hex(origin)} 的 {call_name}「mov x8」之后 64 字节里没有 svc #0：格式和预期不同，拒绝打包")
        out[site:site + 4] = replacement
    return bytes(out), sites


def patch_pair(cfg, output, marker, replacement, counts, call_name, log):
    """给一套的 libc.so.6 和加载器打 [call_name] 补丁；调用点数来自这套表的 [counts]。"""
    libc_file = "libc.so.6"
    loader_file = loader_target_name(cfg)
    for key, label in (("libc", libc_file), ("loader", loader_file)):
        expected = counts[key]
        patched, sites = patch_calls(output[label], marker, replacement, expected, label, call_name)
        log(f"{label}：{call_name} 改了 {len(sites)} 处（" + ", ".join(f"{hex(a)} 的 svc@{hex(b)}" for a, b in sites) + f"），{len(patched)} 字节，sha256 {sha256(patched)}")
        output[label] = patched


def segments(data):
    """ELF 的加载段：[(offset, vaddr, align)]。"""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit("不是 64 位小端的 ELF")
    phoff = int.from_bytes(data[32:40], "little")
    phentsize = int.from_bytes(data[54:56], "little")
    phnum = int.from_bytes(data[56:58], "little")
    result = []
    for i in range(phnum):
        at = phoff + i * phentsize
        if int.from_bytes(data[at:at + 4], "little") != 1:  # PT_LOAD
            continue
        offset = int.from_bytes(data[at + 8:at + 16], "little")
        vaddr = int.from_bytes(data[at + 16:at + 24], "little")
        align = int.from_bytes(data[at + 48:at + 56], "little")
        result.append((offset, vaddr, align))
    return result


def build_set(set_id, cfg, log=print):
    """取包 → 核对 → 取文件 → 打补丁 → 核对钉死的校验值。返回文件名 → 字节。"""
    cache = DEPS_CACHE / cfg["cache"]
    output = {}
    for name, info in cfg["packages"].items():
        data = download(name, info, cache, log)
        for path, content in deb_files(data).items():
            for (package, inside), target in cfg["files"].items():
                if package == name and clean(path) == inside:
                    output[target] = content
    missing = [target for target in cfg["files"].values() if target not in output]
    if missing:
        sys.exit(f"[{set_id}] 包里的文件没找齐，缺：{', '.join(missing)}")
    patch_pair(cfg, output, MOV_X8_99, MOV_X0_XZR, cfg["robust_sites"], "set_robust_list", log)
    if PATCH_RSEQ:
        patch_pair(cfg, output, MOV_X8_293, MOV_X0_MINUS_ENOSYS, cfg["rseq_sites"], "rseq", log)
    for name, expected in expected_hashes(cfg).items():
        if sha256(output[name]) != expected:
            sys.exit(f"[{set_id}] {name} 的校验值和钉死的对不上：{sha256(output[name])}（应为 {expected}）。上游换过版本？核对之后更新 SETS")
    return output


def write_set(set_id, cfg, output, log=print):
    target_dir = out_dir(set_id)
    target_dir.mkdir(parents=True, exist_ok=True)
    for name, content in sorted(output.items()):
        path = target_dir / name
        path.write_bytes(content)
        os.chmod(path, 0o755)
    loader_file = loader_target_name(cfg)
    loader_name = loader_installed_name(set_id)
    robust = cfg["robust_sites"]
    lines = [
        f"glibc {cfg['glibc_version']}（{cfg['debian']}）的运行库与加载器，给需要更新 glibc 的官方 Linux 版命令行工具用。",
        "来源：Debian 官方软件源（镜像：清华 TUNA / 中科大 USTC / 阿里云 / deb.debian.org），包与校验值见下表。",
        f"libc.so.6 改过：{robust['libc']} 处 set_robust_list 的 svc 换成 mov x0, xzr；加载器（{loader_file} / {loader_name}）改过：{robust['loader']} 处同样处理（见 tools/fetch-glibc-sets.py 的文件头）。",
        "rseq：默认不补，由启动器设 GLIBC_TUNABLES=glibc.pthread.rseq=0；打开 PATCH_RSEQ 后 libc.so.6 与加载器各 1 处 rseq 的 svc 换成 mov x0, #-38。",
        "许可证：LGPL-2.1-or-later（glibc）、GPL-3.0-with-GCC-exception（libgcc/libstdc++/libatomic）、zlib（zlib1g）、MIT（expat）、BSD-3-Clause（zstd）、Public-Domain/LGPL-2.1+（xz/lzma）、bzip2-1.0.6（bzip2）。",
        f"加载器另有一份原样放在安装库目录里（android/prebuilts/jniLibs/arm64-v8a/{loader_name}）：它必须由内核直接执行，实际跑工具用的是那一份。",
        "",
    ]
    for name, info in cfg["packages"].items():
        lines.append(f"{name} {info['version']}  sha256 {info['sha256']}  {info['filename']}")
    (target_dir / "SOURCES.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (target_dir / "manifest.json").write_text(json.dumps({name: sha256(content) for name, content in sorted(output.items())}, indent=2) + "\n", encoding="utf-8")
    log(f"[{set_id}] 写进 {target_dir.relative_to(ROOT)}：{len(output)} 个文件，共 {sum(len(c) for c in output.values())} 字节")
    JNIBS.mkdir(parents=True, exist_ok=True)
    installed = JNIBS / loader_name
    installed.write_bytes(output[loader_file])
    os.chmod(installed, 0o755)
    log(f"[{set_id}] 加载器另外写进 {installed.relative_to(ROOT)}（{len(output[loader_file])} 字节，和 {target_dir.relative_to(ROOT)}/{loader_file} 相同）")


def alignment_problems(cfg, name, data):
    """加载段：libc 和加载器按 64KB、其余至少 16KB；偏移和地址不同余的，页大小一变就映射错位。"""
    found = []
    strict64 = name in ("libc.so.6", loader_target_name(cfg), loader_installed_name(cfg))
    minimum = ALIGN_64K if strict64 else ALIGN_16K
    for offset, vaddr, align in segments(data):
        if align < minimum:
            found.append(f"{name} 的加载段对齐只有 {hex(align)}，至少要 {hex(minimum)}")
        if offset % ALIGN_16K != vaddr % ALIGN_16K:
            found.append(f"{name} 的加载段偏移和地址不同余（{hex(offset)} / {hex(vaddr)}）")
        if strict64 and offset % ALIGN_64K != vaddr % ALIGN_64K:
            found.append(f"{name} 的加载段偏移和地址按 64KB 不同余（{hex(offset)} / {hex(vaddr)}）")
    return found


def patch_problems(cfg, name, data):
    """按调用点数核对 set_robust_list（以及打开时的 rseq）补丁打过没有。"""
    found = []
    libc_file = "libc.so.6"
    loader_file = loader_target_name(cfg)
    key = "libc" if name == libc_file else "loader" if name == loader_file else None
    if key is None:
        return found
    checks = [(MOV_X8_99, "set_robust_list", cfg["robust_sites"][key])]
    if PATCH_RSEQ:
        checks.append((MOV_X8_293, "rseq", cfg["rseq_sites"][key]))
    for marker, call_name, expected in checks:
        sites = []
        index = data.find(marker)
        while index != -1:
            sites.append((index, data.find(SVC, index + 4, index + 4 + 64)))
            index = data.find(marker, index + 1)
        if len(sites) != expected:
            found.append(f"{name} 里 {call_name} 的 mov x8 有 {len(sites)} 处（应为 {expected} 处）：版本不对，或者补丁没打")
        left = sum(1 for _, site in sites if site >= 0)
        if left:
            found.append(f"{name} 的 {call_name} 补丁没打全（还有 {left} 处 svc）")
    return found


def check_set(set_id, cfg):
    """只核对一套：文件都在、校验值对得上、补丁打过了、加载段对齐、安装库目录里的加载器是同一份。返回不对的地方。"""
    target_dir = out_dir(set_id)
    loader_file = loader_target_name(cfg)
    loader_name = loader_installed_name(set_id)
    installed_loader = JNIBS / loader_name
    hashes = expected_hashes(cfg)
    problems = []
    for name in cfg["files"].values():
        path = target_dir / name
        if not path.is_file():
            problems.append(f"缺 {path.relative_to(ROOT)}（跑 python3 -I tools/fetch-glibc-sets.py --set {set_id}）")
            continue
        data = path.read_bytes()
        if sha256(data) != hashes[name]:
            problems.append(f"{set_dir_name(set_id)}/{name} 和钉死的校验值对不上（被换过，或者补丁没打）")
        problems += patch_problems(cfg, name, data)
        problems += alignment_problems(cfg, name, data)
    manifest = target_dir / "manifest.json"
    if not manifest.is_file():
        problems.append(f"缺 {manifest.relative_to(ROOT)}（跑 python3 -I tools/fetch-glibc-sets.py --set {set_id}）")
    else:
        try:
            recorded = json.loads(manifest.read_text(encoding="utf-8"))
        except Exception as error:  # noqa: BLE001
            problems.append(f"{manifest.relative_to(ROOT)} 读不了：{error}")
        else:
            for name in cfg["files"].values():
                path = target_dir / name
                if path.is_file() and recorded.get(name) != sha256(path.read_bytes()):
                    problems.append(f"{manifest.relative_to(ROOT)} 里 {name} 的校验值和文件对不上")
    if not (target_dir / "SOURCES.txt").is_file():
        problems.append(f"缺 {(target_dir / 'SOURCES.txt').relative_to(ROOT)}（跑 python3 -I tools/fetch-glibc-sets.py --set {set_id}）")
    engine_loader = target_dir / loader_file
    if not installed_loader.is_file():
        problems.append(f"缺 {installed_loader.relative_to(ROOT)}（跑 python3 -I tools/fetch-glibc-sets.py --set {set_id}）")
    elif engine_loader.is_file():
        installed = installed_loader.read_bytes()
        if installed != engine_loader.read_bytes():
            problems.append(f"{installed_loader.relative_to(ROOT)} 和 {engine_loader.relative_to(ROOT)} 不是同一份（被换过，或者没重新生成）")
        elif sha256(installed) != hashes[loader_file]:
            problems.append(f"{loader_name} 和钉死的校验值对不上（上游换过版本？核对之后更新 SETS）")
        else:
            problems += alignment_problems(cfg, loader_name, installed)
            problems += patch_problems(cfg, loader_file, installed)
    return problems


def main():
    parser = argparse.ArgumentParser(description="多套 glibc 的运行库和加载器（给需要更新 glibc 的官方 Linux 版命令行工具用）")
    parser.add_argument("--check", action="store_true", help="只核对仓库里那份（每一套都核，或者核 --set 指定的）")
    parser.add_argument("--set", dest="sets", action="append", choices=SET_IDS, metavar="编号",
                        help=f"只处理这一套（可重复；不带就是全部：{', '.join(SET_IDS)}）")
    args = parser.parse_args()
    selected = list(dict.fromkeys(args.sets)) if args.sets else list(SET_IDS)
    if args.check:
        bad = False
        for set_id in selected:
            cfg = SETS[set_id]
            problems = check_set(set_id, cfg)
            if problems:
                bad = True
                print(f"{set_dir_name(set_id)}（glibc {cfg['glibc_version']}）运行时对不上：", file=sys.stderr)
                for problem in problems:
                    print(f"  - {problem}", file=sys.stderr)
            else:
                print(f"ok：{set_dir_name(set_id)} 里的 {len(cfg['files'])} 个文件都在、校验值对得上、补丁打过、"
                      f"加载段对齐（libc 和加载器 64KB，其余至少 16KB）；安装库目录里的 {loader_installed_name(set_id)} 是同一份")
        return 1 if bad else 0
    for set_id in selected:
        cfg = SETS[set_id]
        output = build_set(set_id, cfg)
        write_set(set_id, cfg, output)
    # 安装库目录的校验清单只有一份、只有一个地方写（tools/jni-manifest.py）；写完之后重算一次。
    subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "jni-manifest.py")], check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
