#!/usr/bin/env python3
# glibc 2.31 的运行库和加载器：从 Debian 11 的官方包取，给「官方 Linux 版」的命令行工具用。
#
#   python3 -I tools/fetch-glibc.py            取包、核对、打 libpthread 的补丁、写进引擎目录，加载器另外写进安装库目录
#                                                并重算安装库目录的校验清单（出包时用）
#   python3 -I tools/fetch-glibc.py --check    只核对：仓库里那份还在、校验值对得上、补丁打过了、三个加载段对齐、
#                                                安装库目录里的 libld231.so 和引擎目录里的加载器是同一份
#
# 为什么是 2.31（Debian 11）：2.41 起启动就死——glibc 自己初始化时会调 rseq、faccessat2，而安卓对 App 进程
# 有系统调用白名单（466 个里 251 个直接杀），这两个都在黑名单里；2.31 只撞上 set_robust_list 一个，打补丁就能过。
# 见桌面《CLI环境-实测与施工说明.md》第三节实验 3、10（平板上实测）。
#
# 为什么 libpthread 要打补丁（A100「能不打补丁就不打」的例外）：2.31 的 libpthread 在初始化线程描述符时无条件调
# set_robust_list（调用号 99），安卓直接 SIGSYS 杀进程。这一步发生在 .init_array 里，排在 LD_PRELOAD 的垫片之前——
# 垫片救不了（实验 6–9 证实）。所以把 3 处「mov x8,#99; svc 0」里的 svc 换成「mov x0, xzr」（每条 4 字节）：
# 系统调用不再发生，x0 置 0 当「成功」返回，pthread 继续往下走。找不到、或者不是恰好 3 处，就拒绝出包。
#
# 产物有两处：
#   engine/glibc/（随引擎包带，app/build.gradle.kts 的 assets 目录就是 engine/out，build-engine 会把它打进去）
#     libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0 librt.so.1 libresolv.so.2 libnss_files.so.2
#     libnss_dns.so.2 libutil.so.1 libanl.so.1 libnsl.so.1 libgcc_s.so.1 libstdc++.so.6 libatomic.so.1
#     libz.so.1 libexpat.so.1 libzstd.so.1 liblzma.so.5 libbz2.so.1.0（按 manylinux_2_28 非桌面宿主库约定补齐）
#   android/prebuilts/jniLibs/arm64-v8a/libld231.so   加载器（Debian 的 ld-linux-aarch64.so.1）。同一份字节在
#     engine/glibc/ld-2.31.so 里也留一份（校验值钉在下面），--check 核对两处逐字节相同。
#     为什么加载器要放进安装库目录、还要叫这个名字：glibc 的程序只能由它来跑，而安卓不让执行 App 数据目录里的程序
#     （见 docs/02 铁律 1）——加载器必须由内核直接执行，那就只能在安装库目录（nativeLibraryDir）里；
#     系统只把 lib 开头、.so 结尾的文件当原生库从安装包里解出来，所以叫 libld231.so。
#     2026-12-13 上午的第一版只把它留在引擎目录里（数据目录，系统不让执行），CLI 的启动器和护栏找的却是安装库目录里
#     这一份，结果工具根本起不来。启动器（libzccli.so）和护栏（guard.c）都按自己的位置找它，这里不写它就找不到。
#   全部按 64KB 对齐（Debian arm64 就是这么编的），4KB / 16KB 页的手机都能加载。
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
OUT = ROOT / "engine" / "glibc"
# 加载器在安装库目录里的那一份（文件头「产物有两处」）。安装库目录的校验清单由 tools/jni-manifest.py 管。
JNIBS = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
INSTALLED_LOADER = JNIBS / "libld231.so"
CACHE = Path.home() / ".zcode-android" / "deps-cache" / "debian11-glibc"
MIRRORS = [
    "https://mirrors.tuna.tsinghua.edu.cn/debian",
    "https://mirrors.ustc.edu.cn/debian",
    "https://mirrors.aliyun.com/debian",
]
SUITE = "bullseye"
# 钉死的包和校验值（Debian 官方索引里的 SHA256，2026-12-13 核对；镜像上逐字节相同）。
PACKAGES = {
    "libc6": {
        "version": "2.31-13+deb11u11",
        "filename": "pool/main/g/glibc/libc6_2.31-13+deb11u11_arm64.deb",
        "sha256": "baaa9aa184e2f21738c5819055e6740cc5b22f198e3f416e33f82b40ff6933d8",
        "bytes": 2455356,
    },
    "libgcc-s1": {
        "version": "10.2.1-6",
        "filename": "pool/main/g/gcc-10/libgcc-s1_10.2.1-6_arm64.deb",
        "sha256": "e2fcdb378d3c1ad1bcb64d4fb6b37aab44011152beca12a4944f435a2582df1f",
        "bytes": 34572,
    },
    "libstdc++6": {
        "version": "10.2.1-6",
        "filename": "pool/main/g/gcc-10/libstdc++6_10.2.1-6_arm64.deb",
        "sha256": "7869aa540cc46e9f3d4267d5bde2af0e5b429a820c1d6f1a4cfccfe788c31890",
        "bytes": 450672,
    },
    # manylinux_2_28 非桌面宿主库与通用压缩库（Debian 11 bullseye arm64 官方索引 SHA256，2026-12-14 核对）。
    "libatomic1": {
        "version": "10.2.1-6",
        "filename": "pool/main/g/gcc-10/libatomic1_10.2.1-6_arm64.deb",
        "sha256": "d0b8a02896479a6eac49019d71142da9561482759f40eb7aeb15cfdc7d3e39ec",
        "bytes": 9468,
    },
    "zlib1g": {
        "version": "1:1.2.11.dfsg-2+deb11u2",
        "filename": "pool/main/z/zlib/zlib1g_1.2.11.dfsg-2+deb11u2_arm64.deb",
        "sha256": "e3963985d1a020d67ffd4180e6f9c4b5c600b515f0c9d8fda513d7a0e48e63a1",
        "bytes": 88168,
    },
    "libexpat1": {
        "version": "2.2.10-2+deb11u5",
        "filename": "pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
        "sha256": "8d20bfd061845bda0321d01accd6f8386ead5b1d7250a585d12b8d5fb1408ffa",
        "bytes": 84128,
    },
    "libzstd1": {
        "version": "1.4.8+dfsg-2.1",
        "filename": "pool/main/libz/libzstd/libzstd1_1.4.8+dfsg-2.1_arm64.deb",
        "sha256": "dd01659c6c122f983a3369a04ede63539f666585d52a03f8aa2c27b307e547e0",
        "bytes": 288592,
    },
    "liblzma5": {
        "version": "5.2.5-2.1~deb11u1",
        "filename": "pool/main/x/xz-utils/liblzma5_5.2.5-2.1~deb11u1_arm64.deb",
        "sha256": "d865bba41952c707b3fa3ae8cab4d4bd337ee92991d2aead66c925bf7cc48846",
        "bytes": 164644,
    },
    "libbz2-1.0": {
        "version": "1.0.8-4",
        "filename": "pool/main/b/bzip2/libbz2-1.0_1.0.8-4_arm64.deb",
        "sha256": "da340e8470e96445c56966f74e48a9a91dee0fa5c89876e88a4575cc17d17a97",
        "bytes": 46504,
    },
    # 只给构建机用（编 glibc 版的护栏和垫片要头文件），不进安装包、不进引擎包。--dev 时才取。
    "libc6-dev": {
        "version": "2.31-13+deb11u11",
        "filename": "pool/main/g/glibc/libc6-dev_2.31-13+deb11u11_arm64.deb",
        "sha256": "28d478134722dcd4b0bd2045a199301d18713bf95947b9fce66634e7aeacab2e",
        "bytes": 2029884,
    },
    # glibc 的头文件里会引用内核头（linux/limits.h 这类），也要一起解出来。
    "linux-libc-dev": {
        "version": "5.10.223-1",
        "filename": "pool/main/l/linux/linux-libc-dev_5.10.223-1_arm64.deb",
        "sha256": "8b6374a64412d33eac61d74f77b8f932da4b8a707ea8a614791e2a35b8917618",
        "bytes": 1735984,
    },
}
# 构建机上的头文件目录（build-native.sh 编 glibc 版时用）。
DEV_INCLUDE = CACHE / "include"
# 从包里取哪些文件：(包, 包里的路径) → 放进 engine/glibc/ 的名字。
FILES = {
    ("libc6", "lib/aarch64-linux-gnu/ld-2.31.so"): "ld-2.31.so",
    ("libc6", "lib/aarch64-linux-gnu/libc.so.6"): "libc.so.6",
    ("libc6", "lib/aarch64-linux-gnu/libm.so.6"): "libm.so.6",
    ("libc6", "lib/aarch64-linux-gnu/libdl.so.2"): "libdl.so.2",
    ("libc6", "lib/aarch64-linux-gnu/libpthread.so.0"): "libpthread.so.0",
    ("libc6", "lib/aarch64-linux-gnu/librt.so.1"): "librt.so.1",
    ("libc6", "lib/aarch64-linux-gnu/libresolv.so.2"): "libresolv.so.2",
    ("libc6", "lib/aarch64-linux-gnu/libnss_files.so.2"): "libnss_files.so.2",
    ("libc6", "lib/aarch64-linux-gnu/libnss_dns.so.2"): "libnss_dns.so.2",
    ("libc6", "lib/aarch64-linux-gnu/libutil.so.1"): "libutil.so.1",
    ("libc6", "lib/aarch64-linux-gnu/libanl.so.1"): "libanl.so.1",
    ("libc6", "lib/aarch64-linux-gnu/libnsl.so.1"): "libnsl.so.1",
    ("libgcc-s1", "lib/aarch64-linux-gnu/libgcc_s.so.1"): "libgcc_s.so.1",
    ("libstdc++6", "usr/lib/aarch64-linux-gnu/libstdc++.so.6"): "libstdc++.so.6",
    ("libatomic1", "usr/lib/aarch64-linux-gnu/libatomic.so.1"): "libatomic.so.1",
    ("zlib1g", "lib/aarch64-linux-gnu/libz.so.1"): "libz.so.1",
    ("libexpat1", "lib/aarch64-linux-gnu/libexpat.so.1"): "libexpat.so.1",
    ("libzstd1", "usr/lib/aarch64-linux-gnu/libzstd.so.1"): "libzstd.so.1",
    ("liblzma5", "lib/aarch64-linux-gnu/liblzma.so.5"): "liblzma.so.5",
    ("libbz2-1.0", "lib/aarch64-linux-gnu/libbz2.so.1.0"): "libbz2.so.1.0",
}
# 打补丁之后的 libpthread 和加载器，校验值钉死（--check 靠它）。
PATCHED_SHA256 = {
    "libpthread.so.0": "064b3ea9154ce028afb3becf83cac636bc2bf5e93569ee6654cc43ddca814037",
    "ld-2.31.so": "25d7bad1d9c340a9bc2d095a8ae419f750f1532d5bd39695143b82588d32129d",
}
MOV_X8_99 = bytes.fromhex("680c80d2")  # mov x8, #99（set_robust_list 的调用号）
SVC = bytes.fromhex("010000d4")        # svc #0
MOV_X0_XZR = bytes.fromhex("e0031faa")  # mov x0, xzr（当「成功」返回）
PATCH_SITES = 3
ALIGN_16K = 0x4000


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def fetch(url, timeout=120):
    request = urllib.request.Request(url, headers={"User-Agent": "tuya-zcode-fetch-glibc"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def download(name, info, log=print):
    """下载（有缓存就不下）、核对大小和 sha256。镜像按顺序试。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / Path(info["filename"]).name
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
            # libc.so.6 这类在包里是符号链接（→ libc-2.31.so）：按链接把内容也记一份。
            for entry in entries:
                if entry.issym() and clean(entry.name) not in members:
                    target = clean(os.path.normpath(os.path.join(os.path.dirname(clean(entry.name)), entry.linkname)))
                    if target in members:
                        members[clean(entry.name)] = members[target]
    return members


def patch_pthread(data):
    """把 3 处「mov x8,#99 … svc #0」里的 svc 换成 mov x0, xzr。找不到或不是恰好 3 处就拒绝。"""
    out = bytearray(data)
    sites, index = [], out.find(MOV_X8_99)
    while index != -1:
        site = out.find(SVC, index + 4, index + 4 + 64)
        sites.append((index, site))
        index = out.find(MOV_X8_99, index + 1)
    if len(sites) != PATCH_SITES:
        raise SystemExit(f"libpthread 里「mov x8,#99」应该是 {PATCH_SITES} 处，实际 {len(sites)} 处：这个版本没有验证过，拒绝打包")
    for origin, site in sites:
        if site < 0:
            raise SystemExit(f"偏移 {hex(origin)} 的 mov x8,#99 之后 64 字节里没有 svc #0：格式和预期不同，拒绝打包")
        out[site:site + 4] = MOV_X0_XZR
    return bytes(out), [origin for origin, _ in sites]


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


def build(log=print):
    """取包 → 核对 → 取文件 → 打补丁 → 写进 engine/glibc/。返回文件名 → 字节。"""
    OUTPUT = {}
    for name, info in PACKAGES.items():
        data = download(name, info, log)
        for path, content in deb_files(data).items():
            for (package, inside), target in FILES.items():
                if package == name and clean(path) == inside:
                    OUTPUT[target] = content
    missing = [target for target in FILES.values() if target not in OUTPUT]
    if missing:
        sys.exit(f"包里的文件没找齐，缺：{', '.join(missing)}")
    patched, sites = patch_pthread(OUTPUT["libpthread.so.0"])
    log(f"libpthread：改了 {len(sites)} 处（偏移 {', '.join(hex(x) for x in sites)}），{len(patched)} 字节，sha256 {sha256(patched)}")
    OUTPUT["libpthread.so.0"] = patched
    for name, expected in PATCHED_SHA256.items():
        if sha256(OUTPUT[name]) != expected:
            sys.exit(f"{name} 的校验值和钉死的对不上：{sha256(OUTPUT[name])}（应为 {expected}）。上游换过版本？核对之后更新 PATCHED_SHA256")
    return OUTPUT


def write(output, log=print):
    OUT.mkdir(parents=True, exist_ok=True)
    for name, content in sorted(output.items()):
        path = OUT / name
        path.write_bytes(content)
        os.chmod(path, 0o755)
    # SOURCES.txt：这些文件从哪来（Debian 11 的哪个包、什么版本、官方索引里的校验值）。
    lines = ["glibc 2.31（Debian 11 bullseye）的运行库与加载器，给官方 Linux 版的命令行工具用。",
             "来源：Debian 官方软件源（镜像：清华 TUNA / 中科大 USTC / 阿里云），包与校验值见下表。",
             "libpthread.so.0 改过：3 处 set_robust_list 的 svc 换成 mov x0, xzr（见 tools/fetch-glibc.py 的文件头）。",
             "许可证：LGPL-2.1-or-later（glibc）、GPL-3.0-with-GCC-exception（libgcc/libstdc++/libatomic）、zlib（zlib1g）、MIT（expat）、BSD-3-Clause（zstd）、Public-Domain/LGPL-2.1+（xz/lzma）、bzip2-1.0.6（bzip2）。",
             "加载器另有一份原样放在安装库目录里（android/prebuilts/jniLibs/arm64-v8a/libld231.so）：它必须由内核直接执行，实际跑工具用的是那一份。", ""]
    for name, info in PACKAGES.items():
        lines.append(f"{name} {info['version']}  sha256 {info['sha256']}  {info['filename']}")
    (OUT / "SOURCES.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (OUT / "manifest.json").write_text(json.dumps({name: sha256(content) for name, content in sorted(output.items())}, indent=2) + "\n", encoding="utf-8")
    log(f"写进 {OUT.relative_to(ROOT)}：{len(output)} 个文件，共 {sum(len(c) for c in output.values())} 字节")
    # 加载器另外写一份到安装库目录（为什么要在那里、为什么叫这个名字，见文件头「产物有两处」）。
    # build() 已经按钉死的校验值核对过它，这里原样照抄；可执行位照旁边那几个启动器的样子给。
    JNIBS.mkdir(parents=True, exist_ok=True)
    INSTALLED_LOADER.write_bytes(output["ld-2.31.so"])
    os.chmod(INSTALLED_LOADER, 0o755)
    log(f"加载器另外写进 {INSTALLED_LOADER.relative_to(ROOT)}（{len(output['ld-2.31.so'])} 字节，和 engine/glibc/ld-2.31.so 相同）")
    # 安装库目录的校验清单（android/prebuilts/jniLibs/SHA256SUMS.txt）：清单只有一份、只有一个地方写
    # （tools/jni-manifest.py），和 tools/build-native.sh 末尾的调法一样——不带参数就是按目录里现在的文件重写。
    subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "jni-manifest.py")], check=True)


def alignment_problems(name, data):
    """加载段：对齐不到 16KB 的装不上 16KB 页的手机；文件里的偏移和内存里的地址不同余的，页大小一变就映射错位。"""
    found = []
    for offset, vaddr, align in segments(data):
        if align < ALIGN_16K:
            found.append(f"{name} 的加载段对齐只有 {hex(align)}，16KB 页的手机加载不了")
        if offset % ALIGN_16K != vaddr % ALIGN_16K:
            found.append(f"{name} 的加载段偏移和地址不同余（{hex(offset)} / {hex(vaddr)}）")
    return found


def check():
    """只核对：文件都在、校验值对得上、补丁打过了、加载段按 64KB 对齐、安装库目录里的加载器是同一份。返回不对的地方。"""
    problems = []
    for name in FILES.values():
        path = OUT / name
        if not path.is_file():
            problems.append(f"缺 {name}（跑 python3 -I tools/fetch-glibc.py）")
            continue
        data = path.read_bytes()
        expected = PATCHED_SHA256.get(name)
        if expected is not None and sha256(data) != expected:
            problems.append(f"{name} 和钉死的校验值对不上（被换过，或者补丁没打）")
        if name == "libpthread.so.0":
            # 逐处看：每一处 mov x8,#99 的后面 64 字节里都不该再有 svc（打过补丁的已经换成 mov x0, xzr）。
            index = data.find(MOV_X8_99)
            left = 0
            while index != -1:
                if data.find(SVC, index + 4, index + 4 + 64) >= 0:
                    left += 1
                index = data.find(MOV_X8_99, index + 1)
            if left:
                problems.append(f"libpthread.so.0 的补丁没打全（还有 {left} 处 set_robust_list 的 svc）")
        problems += alignment_problems(name, data)
    # 安装库目录里的加载器：它才是内核真正执行的那一份（引擎目录里的那份系统不让执行）。
    # 必须在，并且和引擎目录里那份逐字节相同——被手工换过、或者引擎目录那份重新生成过而这里没跟上，就不是一个核对过的东西了。
    engine_loader = OUT / "ld-2.31.so"
    if not INSTALLED_LOADER.is_file():
        problems.append(f"缺 {INSTALLED_LOADER.relative_to(ROOT)}（跑 python3 -I tools/fetch-glibc.py；少了它 CLI 的工具起不来）")
    elif engine_loader.is_file():
        installed = INSTALLED_LOADER.read_bytes()
        if installed != engine_loader.read_bytes():
            problems.append(f"{INSTALLED_LOADER.relative_to(ROOT)} 和 engine/glibc/ld-2.31.so 不是同一份（被换过，或者没重新生成）")
        elif sha256(installed) != PATCHED_SHA256["ld-2.31.so"]:
            problems.append("libld231.so 和钉死的校验值对不上（上游换过版本？核对之后更新 PATCHED_SHA256）")
        else:
            problems += alignment_problems("libld231.so", installed)
    return problems


def write_dev_headers(log=print):
    """把 libc6-dev 和 linux-libc-dev 的 usr/include 解到构建机的缓存目录（编 glibc 版的护栏和垫片要用）。"""
    written = 0
    for name in ("libc6-dev", "linux-libc-dev"):
        data = download(name, PACKAGES[name], log)
        for path, content in deb_files(data).items():
            if not path.startswith("usr/include/"):
                continue
            target = DEV_INCLUDE / path[len("usr/include/"):]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            written += 1
    log(f"头文件：{written} 个，解到 {DEV_INCLUDE}")
    return DEV_INCLUDE


def main():
    parser = argparse.ArgumentParser(description="glibc 2.31 的运行库和加载器（给官方 Linux 版命令行工具用）")
    parser.add_argument("--check", action="store_true", help="只核对仓库里那份")
    parser.add_argument("--dev", action="store_true", help="顺便解出构建机用的头文件（编 glibc 版护栏和垫片）")
    args = parser.parse_args()
    if args.check:
        problems = check()
        if problems:
            print("glibc 运行时对不上：", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            return 1
        print(f"ok：engine/glibc 里的 {len(FILES)} 个文件都在、校验值对得上、补丁打过、加载段 64KB 对齐；安装库目录里的 libld231.so 是同一份")
        return 0
    write(build())
    if args.dev:
        write_dev_headers()
    return 0


if __name__ == "__main__":
    sys.exit(main())
