#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 16KB 内存页上加载不了的 4 个原生库，用 NDK 27.2 重编成和 Chaquopy 原包一样的 wheel。

产物（3 个 wheel + 1 份清单，都进仓库）：
    android/app/wheels/chaquopy_freetype-2.9.1-3-py3-none-android_24_arm64_v8a.whl
    engine/python-libs/chaquopy_libxml2-2.9.8-3-py3-none-android_24_arm64_v8a.whl
    engine/python-libs/chaquopy_libxslt-1.1.32-3-py3-none-android_24_arm64_v8a.whl
    engine/python-libs/manifest.json

    python3 -I tools/build-python-libs.py            下载源码、编、核对、写产物（要 NDK 27.2）
    python3 -I tools/build-python-libs.py --check    只核对：产物在、校验值对、ELF / 符号 / wheel 结构全过，
                                                     再在另一个目录里整个重编一遍，比对 sha256（证明可复现）

为什么要有这个脚本
    App 的 Python 用 Chaquopy。16KB 内存页的手机（安卓 15 起有）上，安装包里 136 个原生库、Python 标准库 48 个、
    JDK 62 个都是 16KB 对齐的，只有 Chaquopy 仓库里这四个是 4KB 对齐、加载失败：
        libfreetype.so            chaquopy-freetype 2.9.1-2      Pillow 的 _imagingft.so、matplotlib 的 ft2font.so 都依赖
        libxml2.so                chaquopy-libxml2 2.9.8-2        lxml 5.3.0 的 etree.so / objectify.so 依赖
        libxslt.so / libexslt.so  chaquopy-libxslt 1.1.32-2      （同上）
    官方只有 2020–2022 年的构建，没打算重发。这里用 NDK 27.2 加 -Wl,-z,max-page-size=16384 从**同一个版本**的源码
    重编（版本不能变：依赖它们的扩展模块是按这些版本的头文件编好的），做成和原包结构、名字规则一样的 wheel：
      - 包名、版本号和官方一样，构建号 3（比官方的 2 大，pip 会选我们这份）；
      - 标签是 py3-none-android_24_arm64_v8a（消费者 Pillow 11.0.0 / matplotlib 3.8.4 / lxml 5.3.0 的 cp313 wheel
        用的就是 android_24；App 的 minSdk 是 29，这个标签装得进）；
      - 目录结构、METADATA / WHEEL / RECORD、.pc 文件、许可证文件照官方那三个 wheel 原样做（下下来解开对比过）。

怎么编的
    三个项目都用它们自己发布包里的 autotools（configure 是发布包里带好的，不需要 autoconf / automake，本机没有；
    也不需要 cmake——libxml2 2.9.8 和 libxslt 1.1.32 的发布包里根本没有 CMakeLists.txt）。
        ./configure --host=aarch64-linux-android --prefix=/usr/local --disable-static ...
        make ... -avoid-version
    几个必须的参数和它们的原因：
      - CC 用 NDK 的 aarch64-linux-android24-clang；LDFLAGS 带 -Wl,-z,max-page-size=16384（16KB 页对齐的根因）
        和 -Wl,--build-id=none（不写构建号，产物只由源码和参数决定）。
      - -avoid-version：libtool 默认把 SONAME 写成 libxml2.so.2 那样带版本号的后缀，官方的 SONAME 不带后缀
        （libfreetype.so / libxml2.so / libxslt.so / libexslt.so），必须一样，否则消费者按 SONAME 找不到。
      - -Wl,--version-script=<源码里的 .syms>：libxml2 / libxslt 的符号版本（LIBXML2_2.4.30 这种）必须和官方一致——
        lxml 的扩展模块按带版本的符号链接（llvm-nm 能看到 xmlAddChild@LIBXML2_2.4.30），版本对不上就加载不了。
      - -Wl,--undefined-version：.syms 里列了没编进来的符号（docbParseFile 这类）和 Windows 专有的 xmlDllMain，
        新一点儿的 lld 遇到会直接报错。**官方产物里也没有这些符号**（逐条比过），加这个参数的结果和官方一致。
      - freetype 用它自己的 ftexport.sym 控制导出：官方的 199 个导出符号我们一个不差。
      - 关掉的功能和官方一样：freetype 只留 zlib（png / bzip2 / harfbuzz 关掉）；libxml2 关掉 iconv / lzma / python
        （官方把 lzma 静态链进了 libxml2，所以官方的 libxml2.so 多导出 42 个 lzma_* / __libxml2_xz* 符号；lxml 用不到
        xz，这里按任务要求关掉，导出符号的差异在 --check 里逐个列出来）；libxslt 关掉 python / crypto / plugins。
      - 依赖的系统库以 llvm-readelf -d 实测官方的为准：freetype → libc / libm / libdl / libz（我们的少一个 libm，
        是子集）；libxml2 → libc / libm / libdl / libz；libxslt / libexslt → libc / libm / libdl + libxml2。
      - 编译时把源码路径映射成 /build（-ffile-prefix-map），.so 里不留本机路径；最后 llvm-strip --strip-all 去符号。

源码（sha256 都是官方公布的值，下载后逐个核对；官方站连不上时用括号里注明的镜像，下的是同一个文件）
    freetype 2.9.1   官方 https://download.savannah.gnu.org/releases/freetype/freetype-2.9.1.tar.gz
                     （下载镜像：https://mirror.accum.se/mirror/gnu.org/savannah/freetype/freetype-2.9.1.tar.gz）
    libxml2  2.9.8   官方 https://download.gnome.org/sources/libxml2/2.9/libxml2-2.9.8.tar.xz
                     （2026-12-11 在这台构建机上官方站连不上（连接被重置），所以脚本先试镜像
                       https://mirrors.dotsrc.org/gnome/sources/libxml2/2.9/libxml2-2.9.8.tar.xz，
                       官方站作为备用；同目录的 libxml2-2.9.8.sha256sum 里写的就是这个值）
    libxslt  1.1.32  官方 https://download.gnome.org/sources/libxslt/1.1/libxslt-1.1.32.tar.xz
                     （同上，先试镜像 https://mirrors.dotsrc.org/gnome/sources/libxslt/1.1/libxslt-1.1.32.tar.xz）
    没有本地 xz 命令也能解 .tar.xz：Python 3.9 自带 lzma 模块。

怎么核对（--check 里全做，任何一条不满足就非 0 退出）
    1. 产物在、字节数和 manifest.json 一致、sha256 一致；
    2. ELF：AArch64 / ET_DYN、LOAD 段对齐全部 ≥ 0x4000、SONAME 和官方相同、NEEDED 不比官方多、
       没有 RUNPATH / RPATH、没有 .symtab（去过符号）、里面没有 Termux / 本机路径；
    3. 消费者符号：把 Pillow 11.0.0、matplotlib 3.8.4、lxml 5.3.0 的 cp313 wheel 下下来（缓存在
       ~/.zcode-android/python-libs-cache/），对每个依赖这四个库的扩展模块列 llvm-nm -D --undefined-only，
       逐个确认在我们重编的库里（带符号版本一起对）或系统库（NDK 的 libc / libm / libdl / libz 桩）里有定义，
       缺一个就报错；
    4. 导出符号：和官方那三个 wheel 里的库逐个比。官方有我们没有的只允许是：lzma 那一组（关掉了）、
       链接器给版本节点生成的符号 / __bss_start 这类（GNU ld 的产物，lld 不生成）；我们有官方没有的一个都不许有；
    5. wheel：解开后的文件列表和官方一致；METADATA 和官方逐字节相同；WHEEL 只差 Build / Tag 两行；
       许可证文件和官方逐字节相同；RECORD 里的 sha256 对得上；
    6. 可复现：在 /tmp/zcode-python-libs-build-again 里从解包开始整个重编一遍，三个 wheel 的 sha256 必须和仓库里的一样。

没有验证的
    - 没在 16KB 内存页的手机 / 模拟器上装过、加载过（这一条子任务不许用 adb / 模拟器）。
    - 官方 .pc / .la 里写的是他们构建机的路径，我们的统一写 /usr/local（这些文件只在编译消费者时用，运行时不读）。
"""
import argparse
import base64
import csv
import hashlib
import io
import json
import os
import re
import shutil
import struct
import subprocess
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_WHEELS = ROOT / "android" / "app" / "wheels"
LIB_DIR = ROOT / "engine" / "python-libs"
MANIFEST = LIB_DIR / "manifest.json"
# 源码包、官方 wheel、消费者的 wheel 缓存在这里（和 tools/build-git.py 的 git-cache 一个位置、一个办法）。
CACHE = Path.home() / ".zcode-android" / "python-libs-cache"
# 编译目录固定（.pc / .la 里会出现它，固定了产物才能复现）；--check 再编一遍时用另一个目录。
BUILD_ROOT = Path("/tmp/zcode-python-libs-build")
AGAIN_ROOT = Path("/tmp/zcode-python-libs-build-again")

NDK_VERSION = "27.2.12479018"
API = 24  # 和 wheel 标签 android_24 一致；App 的 minSdk 是 29，装得进
ABI = "arm64-v8a"
TAG = f"py3-none-android_{API}_arm64_v8a"
MIN_PAGE = 0x4000  # 16KB
BUILD_NUMBER = 3  # 官方是 2；比它大，pip 才会选我们这份
# zip 里所有条目的时间戳固定成这个（zip 能表示的最早时间），同样的输入每次得到同样的文件。
STAMP = (1980, 1, 1, 0, 0, 0)

# 源码包：文件名、sha256（官方公布的）、地址（官方在前，镜像在后）、许可证文件在源码包里的相对路径。
SOURCES = {
    "freetype": {
        "version": "2.9.1",
        "tarball": "freetype-2.9.1.tar.gz",
        "sha256": "ec391504e55498adceb30baceebd147a6e963f636eb617424bcfc47a169898ce",
        "urls": [
            "https://download.savannah.gnu.org/releases/freetype/freetype-2.9.1.tar.gz",
            "https://mirror.accum.se/mirror/gnu.org/savannah/freetype/freetype-2.9.1.tar.gz",
        ],
        "license": "docs/FTL.TXT",
    },
    "libxml2": {
        "version": "2.9.8",
        "tarball": "libxml2-2.9.8.tar.xz",
        "sha256": "dcca21d624bbbe094fcc104e1f15f2eacfb65aecd0e38ed220aeca56b62c81e2",
        # 官方站（download.gnome.org）在这台构建机上连不上（连接被重置），所以先试镜像；
        # 镜像旁边有官方发布的 libxml2-2.9.8.sha256sum，值就是下面这个。
        "urls": [
            "https://mirrors.dotsrc.org/gnome/sources/libxml2/2.9/libxml2-2.9.8.tar.xz",
            "https://download.gnome.org/sources/libxml2/2.9/libxml2-2.9.8.tar.xz",
        ],
        "license": "COPYING",
    },
    "libxslt": {
        "version": "1.1.32",
        "tarball": "libxslt-1.1.32.tar.xz",
        "sha256": "b7da90eaa6b0dae9e9a3769e29a757342eef0edb9a7b431424814375414422af",
        # 同上：官方站连不上，先试镜像（旁边有官方的 .sha256sum）。
        "urls": [
            "https://mirrors.dotsrc.org/gnome/sources/libxslt/1.1/libxslt-1.1.32.tar.xz",
            "https://download.gnome.org/sources/libxslt/1.1/libxslt-1.1.32.tar.xz",
        ],
        "license": "COPYING",
    },
}

# 官方那三个 wheel（arm64、构建号 2）：用来照抄结构、对比导出符号。sha256 是 2026-12-11 下载后算的。
OFFICIAL = {
    "chaquopy-freetype": {
        "file": "chaquopy_freetype-2.9.1-2-py3-none-android_21_arm64_v8a.whl",
        "sha256": "7a8262dc69d1bbf7209b3b7576744743670bd5a8cba48c7d8f08c151943ccbc7",
    },
    "chaquopy-libxml2": {
        "file": "chaquopy_libxml2-2.9.8-2-py3-none-android_21_arm64_v8a.whl",
        "sha256": "f8a7adf4f565e4cec6add811a9886be2191e8214913987dce24a3bb522dcb4e3",
    },
    "chaquopy-libxslt": {
        "file": "chaquopy_libxslt-1.1.32-2-py3-none-android_21_arm64_v8a.whl",
        "sha256": "0526c414fc0af6f02b9e922042c79e3aa0e3c28fe093de3a38d834755ffc2a27",
    },
}
OFFICIAL_BASE = "https://chaquo.com/pypi-13.1"

# 消费者（谁依赖这四个库）：cp313 版的 Pillow / matplotlib / lxml，和换到 Python 3.13 后 App 里要装的一样。
# 里面每个依赖我们这四个库之一的扩展模块都要过符号核对。
CONSUMERS = [
    {
        "name": "pillow 11.0.0",
        "file": "pillow-11.0.0-0-cp313-cp313-android_24_arm64_v8a.whl",
        "url": f"{OFFICIAL_BASE}/pillow/pillow-11.0.0-0-cp313-cp313-android_24_arm64_v8a.whl",
        "sha256": "0d380685ae11d55ab6ac8152b1eb79999913c458f412fa50d7cc9157558bd174",
    },
    {
        "name": "matplotlib 3.8.4",
        "file": "matplotlib-3.8.4-0-cp313-cp313-android_24_arm64_v8a.whl",
        "url": f"{OFFICIAL_BASE}/matplotlib/matplotlib-3.8.4-0-cp313-cp313-android_24_arm64_v8a.whl",
        "sha256": "fd5818625e4bb374d06dc46c74f4a51f00fa137f657fb3e9c39ad3776787bcb4",
    },
    {
        "name": "lxml 5.3.0",
        "file": "lxml-5.3.0-0-cp313-cp313-android_24_arm64_v8a.whl",
        "url": f"{OFFICIAL_BASE}/lxml/lxml-5.3.0-0-cp313-cp313-android_24_arm64_v8a.whl",
        "sha256": "d509c438f9907e40afdf7a634abacd3b1750f58683b32dac2217ff9b48578e48",
    },
]

# 每个库允许依赖的系统库（以 llvm-readelf -d 实测官方的结果为准；比这个少可以，多一个都不行）。
ALLOWED_NEEDED = {
    "libfreetype.so": {"libc.so", "libm.so", "libdl.so", "libz.so"},
    "libxml2.so": {"libc.so", "libm.so", "libdl.so", "libz.so"},
    "libxslt.so": {"libc.so", "libm.so", "libdl.so", "libxml2.so"},
    "libexslt.so": {"libc.so", "libm.so", "libdl.so", "libxml2.so", "libxslt.so"},
}

# 三个 wheel 的定义：包名、放进哪个目录、里面的库、许可证文件名、METADATA 里多出来的行。
WHEELS = [
    {
        "name": "chaquopy-freetype",
        "dist": "chaquopy_freetype",
        "version": "2.9.1",
        "where": "app",  # android/app/wheels：Pillow 和 matplotlib 都靠它，随 App 装
        "libs": ["libfreetype.so"],
        "license_name": "FTL.TXT",
        "extra_metadata": [],
    },
    {
        "name": "chaquopy-libxml2",
        "dist": "chaquopy_libxml2",
        "version": "2.9.8",
        "where": "engine",  # engine/python-libs：随安装包带，装 py-office 时不用下载
        "libs": ["libxml2.so"],
        "license_name": "COPYING",
        "extra_metadata": [],
    },
    {
        "name": "chaquopy-libxslt",
        "dist": "chaquopy_libxslt",
        "version": "1.1.32",
        "where": "engine",
        "libs": ["libxslt.so", "libexslt.so"],
        "license_name": "COPYING",
        "extra_metadata": ["Requires-Dist: chaquopy-libxml2 (>=2.9.8)"],
    },
]

# 官方有、我们没有的导出符号：只允许这几类（--check 里逐条核对）。
IGNORED_OFFICIAL_ONLY = [
    (r"^LIBXML2_[0-9.]+$", "链接器给版本节点生成的 ABS 符号（GNU ld 的产物，lld 不生成，不是接口）"),
    (r"^lzma_", "liblzma 的符号：官方把 lzma 静态链进了 libxml2，我们按要求关掉了 xz"),
    (r"^__libxml2_xz", "libxml2 里包 lzma 的那层内部函数（同上）"),
    (r"^__bss_start(__)?$", "静态链接带出来的链接器符号"),
    (r"^__bss_end__$", "静态链接带出来的链接器符号"),
    (r"^_bss_end__$", "静态链接带出来的链接器符号"),
    (r"^_edata$", "静态链接带出来的链接器符号"),
    (r"^_end$", "静态链接带出来的链接器符号"),
    (r"^__end__$", "静态链接带出来的链接器符号"),
]

# 消费者没定义、要由 Python 运行时和 C++ 运行时提供的符号（不是这四个库的事）。
PYTHON_PREFIXES = ("Py", "_Py")
CXX_PREFIXES = ("_Z", "__cxa", "__gxx", "_Unwind", "__cxx", "__clang")
# 这两个库不归我们管：Python 运行时（Chaquopy 的 libpython3.13.so）和 C++ 运行时（libc++_shared.so）。
# 但扩展模块的 DT_NEEDED 里必须有它们，否则那些符号真的没人提供。
PYTHON_RUNTIME = "libpython3.13.so"
CXX_RUNTIME = "libc++_shared.so"

# NDK 里的工具，find_ndk() 之后填。
TOOLS = {}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    return sha256(Path(path).read_bytes())


def log(text=""):
    print(text, flush=True)


def run(args, cwd=None, env=None):
    result = subprocess.run([str(a) for a in args], cwd=None if cwd is None else str(cwd), env=env)
    if result.returncode != 0:
        raise SystemExit(f"命令失败了（{result.returncode}）：{' '.join(str(a) for a in args[:8])}…")


def find_ndk():
    """NDK 里的 clang / llvm-nm / llvm-strip / llvm-readelf。"""
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or (Path.home() / "Library" / "Android" / "sdk")
    base = Path(sdk) / "ndk" / NDK_VERSION / "toolchains" / "llvm" / "prebuilt"
    for host in ("darwin-x86_64", "darwin", "linux-x86_64"):
        if (base / host / "bin" / f"aarch64-linux-android{API}-clang").exists():
            return base / host / "bin"
    raise SystemExit(f"找不到 NDK {NDK_VERSION}（在 {sdk} 下）。这四个库要用它交叉编译。")


def setup_tools(ndk):
    TOOLS["cc"] = ndk / f"aarch64-linux-android{API}-clang"
    TOOLS["nm"] = ndk / "llvm-nm"
    TOOLS["strip"] = ndk / "llvm-strip"
    TOOLS["ar"] = ndk / "llvm-ar"
    TOOLS["ranlib"] = ndk / "llvm-ranlib"
    TOOLS["sysroot"] = ndk.parent / "sysroot" / "usr" / "lib" / "aarch64-linux-android" / str(API)


def cached_download(file_name, urls, expected_sha256):
    """下载并核对 sha256；缓存里已经有、校验值对得上的就不重复下。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / file_name
    if path.exists() and file_sha256(path) == expected_sha256:
        return path
    for url in urls:
        log(f"下载 {url}")
        try:
            with urllib.request.urlopen(url, timeout=180) as response:
                data = response.read()
        except Exception as error:  # noqa: BLE001 网络错误种类多，都要换下一个地址
            log(f"  不行：{error}")
            continue
        digest = sha256(data)
        if digest != expected_sha256:
            log(f"  下到的东西 sha256 是 {digest}，和钉住的值不一样，不要它")
            continue
        path.write_bytes(data)
        return path
    raise SystemExit(f"{file_name} 没下载到（或者校验值不对）。手动放到 {path} 再跑一遍。")


def extract(tarball, dest):
    """解到 dest，返回顶层目录。tarfile 会保留包里的时间戳（autotools 的 make 靠它判断要不要重新生成 configure）。"""
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(tarball) as tar:
        roots = {name.split("/")[0] for name in tar.getnames()}
        roots.discard("")
        if len(roots) != 1:
            raise SystemExit(f"{Path(tarball).name} 的顶层目录不止一个：{sorted(roots)}")
        try:
            tar.extractall(dest, filter="data")
        except TypeError:  # Python 3.9 没有 filter 参数
            tar.extractall(dest)
    return dest / roots.pop()


def fix_mtimes(tree):
    """把源码树里的时间戳定死：所有文件先定成一个基准时间，再把 configure / Makefile.in 这些**生成物**按依赖顺序
    定成更新的时间。这样 make 不会想着去跑 autoconf / automake（本机没有，跑了就 Error 127），
    而且时间戳固定，产物不会因为解包时间不同而变化。"""
    base = 1000000000
    for path in tree.rglob("*"):
        if path.is_file():
            os.utime(path, (base, base))
    stamp = base
    for name in ("aclocal.m4", "configure", "config.h.in", "Makefile.in"):
        stamp += 10
        for target in [tree / name] + sorted(tree.glob(f"*/{name}")):
            if target.exists():
                os.utime(target, (stamp, stamp))
    for libtool in (tree / "builds" / "unix" / "ltmain.sh", tree / "ltmain.sh"):
        if libtool.exists():
            stamp += 10
            os.utime(libtool, (stamp, stamp))


# ---- ELF ---------------------------------------------------------------------------------

def elf_report(path):
    """ELF64 的几样事实：机器类型、文件类型、解释器、载入段对齐、依赖的库、SONAME、搜索路径、有没有符号表。"""
    data = Path(path).read_bytes()
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit(f"{path} 不是 ELF64 小端")
    e_type = struct.unpack_from("<H", data, 16)[0]
    machine = struct.unpack_from("<H", data, 18)[0]
    phoff = struct.unpack_from("<Q", data, 0x20)[0]
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    shstrndx = struct.unpack_from("<H", data, 0x3E)[0]
    aligns, interp, dynamic, sections = set(), None, None, set()
    for i in range(phnum):
        at = phoff + i * phentsize
        p_type = struct.unpack_from("<I", data, at)[0]
        p_offset, _, _, p_filesz = struct.unpack_from("<QQQQ", data, at + 8)
        if p_type == 1:  # PT_LOAD
            aligns.add(struct.unpack_from("<Q", data, at + 48)[0])
        elif p_type == 3:  # PT_INTERP
            interp = data[p_offset:p_offset + p_filesz].rstrip(b"\0").decode()
        elif p_type == 2:  # PT_DYNAMIC
            dynamic = (p_offset, p_filesz)
    if shnum:
        str_off = struct.unpack_from("<Q", data, shoff + shstrndx * shentsize + 0x18)[0]
        for i in range(shnum):
            name_at = struct.unpack_from("<I", data, shoff + i * shentsize)[0]
            end = data.index(b"\0", str_off + name_at)
            sections.add(data[str_off + name_at:end].decode())
    needed, soname, runpath = [], None, None
    if dynamic:
        strings_at = None
        for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
            tag, value = struct.unpack_from("<qQ", data, pos)
            if tag == 5:  # DT_STRTAB
                strings_at = value
            if tag == 0:
                break
        for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
            tag, value = struct.unpack_from("<qQ", data, pos)
            if tag == 0:
                break
            if tag in (1, 14, 15, 29):  # NEEDED / SONAME / RPATH / RUNPATH
                end = data.index(b"\0", strings_at + value)
                text = data[strings_at + value:end].decode()
                if tag == 1:
                    needed.append(text)
                elif tag == 14:
                    soname = text
                else:
                    runpath = text
    return {
        "machine": machine, "type": e_type, "interp": interp, "aligns": aligns, "needed": needed,
        "soname": soname, "runpath": runpath, "has_symtab": ".symtab" in sections,
    }


def check_elf(path, expected_soname):
    """产物的硬要求：arm64、16KB 对齐、SONAME 和官方相同、只依赖允许的系统库、没有搜索路径、去过符号、
    里面没有 Termux / 本机路径。"""
    report = elf_report(path)
    where = Path(path).name
    if report["machine"] != 183:
        raise SystemExit(f"{where} 不是 arm64 的（e_machine {report['machine']}）")
    if report["type"] != 3:
        raise SystemExit(f"{where} 不是共享库（e_type {report['type']}）")
    # 共享库没有 PT_INTERP：加载器由进程决定（arm64 进程是 /system/bin/linker64）。官方那三个 wheel 里的库也没有。
    if report["interp"] not in (None, "/system/bin/linker64"):
        raise SystemExit(f"{where} 的 PT_INTERP 是 {report['interp']!r}，不是 /system/bin/linker64")
    if not report["aligns"] or min(report["aligns"]) < MIN_PAGE:
        raise SystemExit(f"{where} 的载入段对齐是 {sorted(hex(a) for a in report['aligns'])}，不到 16KB")
    if report["soname"] != expected_soname:
        raise SystemExit(f"{where} 的 SONAME 是 {report['soname']!r}，应当是 {expected_soname!r}")
    extra = sorted(set(report["needed"]) - ALLOWED_NEEDED[expected_soname])
    if extra:
        raise SystemExit(f"{where} 依赖了不该依赖的库：{extra}（只许 {sorted(ALLOWED_NEEDED[expected_soname])}）")
    if report["runpath"]:
        raise SystemExit(f"{where} 里写死了库搜索路径 {report['runpath']}")
    if report["has_symtab"]:
        raise SystemExit(f"{where} 还带着符号表（没去符号）")
    data = Path(path).read_bytes()
    for bad in (b"com.termux", b"/data/data/com.termux", b"/Users/", b"/private/", b"/tmp/zcode-python-libs", b"/home/"):
        if bad in data:
            raise SystemExit(f"{where} 里有一段不该有的路径：{bad!r}")
    return report


# ---- 符号 ---------------------------------------------------------------------------------

def nm(args, path):
    result = subprocess.run([str(TOOLS["nm"]), *args, str(path)], capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"llvm-nm 读不了 {path}：{result.stderr.strip()}")
    return [line.split()[-1] for line in result.stdout.splitlines() if line.strip()]


def parse_symbol(token):
    """'xmlAddChild@@LIBXML2_2.4.30' / 'xmlAddChild@LIBXML2_2.4.30' / 'malloc' → (名字, 版本或 None)。"""
    if "@@" in token:
        name, version = token.split("@@", 1)
        return name, version
    if "@" in token:
        name, version = token.split("@", 1)
        return name, version
    return token, None


def defined_symbols(path):
    """库导出的动态符号，元素是 (名字, 版本或 None)；每个带版本的符号另外加一条 (名字, None)，
    因为不带版本的引用可以被默认版本满足。"""
    out = set()
    for token in nm(["-D", "--defined-only"], path):
        name, version = parse_symbol(token)
        out.add((name, version))
        out.add((name, None))
    return out


def undefined_tokens(path):
    return nm(["-D", "--undefined-only"], path)


# ---- 编译 ---------------------------------------------------------------------------------

def build_freetype(root, source):
    """freetype 2.9.1：只留 zlib；SONAME 用 -avoid-version 去掉 .6 后缀。"""
    log(f"编译 freetype {SOURCES['freetype']['version']}")
    src = extract(source, root / "src")
    fix_mtimes(src)
    build = root / "freetype"
    build.mkdir(parents=True, exist_ok=True)
    stage = root / "stage-freetype"
    env = dict(os.environ)
    for name in ("CFLAGS", "LDFLAGS", "CPPFLAGS"):
        env.pop(name, None)
    env.update({
        "CC": str(TOOLS["cc"]),
        "AR": str(TOOLS["ar"]),
        "RANLIB": str(TOOLS["ranlib"]),
        "CFLAGS": f"-O2 -fPIC -fstack-protector-strong -ffile-prefix-map={src}=/build -fmacro-prefix-map={src}=/build",
        "LDFLAGS": "-Wl,-z,max-page-size=16384 -Wl,--build-id=none",
    })
    run([src / "configure", "--host=aarch64-linux-android", "--prefix=/usr/local",
         "--with-zlib=yes", "--without-bzip2", "--without-png", "--without-harfbuzz", "--disable-static"],
        cwd=build, env=env)
    # LINK_LIBRARY 是 freetype 自己 makefile 里的变量：在 -version-info 后面加 -avoid-version。
    # libtool 会照版本信息写 .la 里的 current/age/revision（官方那份是 22:16:1），但库名和 SONAME 不带 .6
    # （官方的 SONAME 就是 libfreetype.so，说明他们也是这么编的）。
    link = ("$(LIBTOOL) --mode=link $(CCraw) -o $@ $(OBJECTS_LIST) -rpath $(libdir) "
            "-version-info $(version_info) -avoid-version "
            "$(LDFLAGS) -no-undefined -export-symbols $(EXPORTS_LIST)")
    run(["make", "-j8", f"LINK_LIBRARY={link}"], cwd=build, env=env)
    run(["make", "install", f"DESTDIR={stage}"], cwd=build, env=env)
    return stage / "usr" / "local", src


def build_libxml2(root, source):
    """libxml2 2.9.8：zlib 开、iconv / lzma / python 关；符号版本用源码里的 libxml2.syms。"""
    log(f"编译 libxml2 {SOURCES['libxml2']['version']}")
    src = extract(source, root / "src")
    fix_mtimes(src)
    build = root / "libxml2"
    build.mkdir(parents=True, exist_ok=True)
    stage = root / "stage-libxml2"
    env = dict(os.environ)
    for name in ("CFLAGS", "LDFLAGS", "CPPFLAGS"):
        env.pop(name, None)
    env.update({
        "CC": str(TOOLS["cc"]),
        "AR": str(TOOLS["ar"]),
        "RANLIB": str(TOOLS["ranlib"]),
        "CFLAGS": f"-O2 -fPIC -fstack-protector-strong -ffile-prefix-map={src}=/build -fmacro-prefix-map={src}=/build",
        "LDFLAGS": "-Wl,-z,max-page-size=16384 -Wl,--build-id=none",
    })
    run([src / "configure", "--host=aarch64-linux-android", "--prefix=/usr/local",
         "--without-python", "--without-lzma", "--without-iconv", "--with-zlib=yes",
         "--without-icu", "--without-readline", "--disable-static"], cwd=build, env=env)
    ldflags = f"-Wl,--undefined-version -Wl,--version-script={src / 'libxml2.syms'} -avoid-version"
    run(["make", "-j8", f"libxml2_la_LDFLAGS={ldflags}"], cwd=build, env=env)
    run(["make", "install", f"DESTDIR={stage}"], cwd=build, env=env)
    # 这个 .la 只在编 libxslt 时会被 libtool 捡到，会把 -lz 传染给 libxslt（官方的 libxslt 不依赖 libz），
    # 而且 wheel 里本来也不带 .la：编完就删。
    (stage / "usr" / "local" / "lib" / "libxml2.la").unlink(missing_ok=True)
    return stage / "usr" / "local", src


def build_libxslt(root, source, xml2_prefix):
    """libxslt 1.1.32：python / crypto / plugins 关；符号版本用源码里的 libxslt.syms（libexslt 不用版本脚本）。"""
    log(f"编译 libxslt {SOURCES['libxslt']['version']}")
    src = extract(source, root / "src")
    fix_mtimes(src)
    build = root / "libxslt"
    build.mkdir(parents=True, exist_ok=True)
    stage = root / "stage-libxslt"
    # libxslt 的 configure 只认 <prefix>/bin/xml2-config：给它一个指向刚编好的 libxml2 的小脚本。
    shim = root / "bin"
    shim.mkdir(parents=True, exist_ok=True)
    script = shim / "xml2-config"
    script.write_text(
        "#!/bin/sh\n"
        "case \"$1\" in\n"
        f"  --cflags) echo \"-I{xml2_prefix}/include/libxml2\" ;;\n"
        f"  --libs)   echo \"-L{xml2_prefix}/lib -lxml2\" ;;\n"
        '  --version) echo "2.9.8" ;;\n'
        '  --modules) echo "0" ;;\n'
        '  --prefix) echo "/usr/local" ;;\n'
        f"  *) echo \"-I{xml2_prefix}/include/libxml2\" ;;\n"
        "esac\n", encoding="utf-8")
    script.chmod(0o755)
    env = dict(os.environ)
    for name in ("CFLAGS", "LDFLAGS", "CPPFLAGS"):
        env.pop(name, None)
    env["PATH"] = f"{shim}{os.pathsep}{env.get('PATH', '')}"
    env.update({
        "CC": str(TOOLS["cc"]),
        "AR": str(TOOLS["ar"]),
        "RANLIB": str(TOOLS["ranlib"]),
        # libxslt 1.1.32 是老代码，Clang 16 起把这两个警告变成了错误；只是旧的类型写法，行为不变。
        "CFLAGS": ("-O2 -fPIC -fstack-protector-strong -Wno-incompatible-function-pointer-types "
                   "-Wno-int-conversion "
                   f"-ffile-prefix-map={src}=/build -fmacro-prefix-map={src}=/build"),
        # -ldl 是为了让 libxslt / libexslt 的 NEEDED 和官方一样有 libdl（安卓上符号在 libc 里，纯属对齐官方）。
        "LDFLAGS": f"-Wl,-z,max-page-size=16384 -Wl,--build-id=none -L{xml2_prefix}/lib -ldl",
    })
    run([src / "configure", "--host=aarch64-linux-android", "--prefix=/usr/local",
         "--without-python", "--without-crypto", "--without-plugins",
         f"--with-libxml-prefix={root}", "--disable-static"], cwd=build, env=env)
    xslt_ldflags = f"-Wl,--undefined-version -Wl,--version-script={src / 'libxslt' / 'libxslt.syms'} -avoid-version"
    run(["make", "-C", "libxslt", "-j8", f"libxslt_la_LDFLAGS={xslt_ldflags}"], cwd=build, env=env)
    # libexslt 不用版本脚本（官方导出的 17 个 exslt* 符号也是不带版本的）。
    run(["make", "-C", "libexslt", "-j8", "libexslt_la_LDFLAGS=-avoid-version"], cwd=build, env=env)
    run(["make", "-C", "libxslt", "install", f"DESTDIR={stage}"], cwd=build, env=env)
    run(["make", "-C", "libexslt", "install", f"DESTDIR={stage}"], cwd=build, env=env)
    # .pc 是顶层 Makefile 生成和安装的（顶层的 make install 会去编 xsltproc，我们不需要）：自己放过去。
    pkgconfig = stage / "usr" / "local" / "lib" / "pkgconfig"
    pkgconfig.mkdir(parents=True, exist_ok=True)
    for name in ("libxslt.pc", "libexslt.pc"):
        shutil.copyfile(build / name, pkgconfig / name)
    return stage / "usr" / "local", src


# ---- 打 wheel -----------------------------------------------------------------------------

def metadata_text(wheel):
    lines = [
        "Metadata-Version: 1.2",
        f"Name: {wheel['name']}",
        f"Version: {wheel['version']}",
        "Summary: ",
        "Download-URL: ",
    ] + wheel["extra_metadata"]
    return ("\n".join(lines) + "\n\n").encode("utf-8")


def wheel_text(wheel):
    # 末尾的空行是照官方那份来的（官方三个 wheel 的 WHEEL 都是 ...Tag: xxx\n\n）；空白行在头部元数据里没有意义，
    # 但为了让 --check 能逐字节比对，就跟它一样。
    return (f"Wheel-Version: 1.0\nRoot-Is-Purelib: false\nGenerator: build-wheel.py\n"
            f"Build: {BUILD_NUMBER}\nTag: {TAG}\n\n").encode("utf-8")


def rewrite_paths(data, *prefixes):
    """把 .pc / .la / .cmake 里的构建目录换成固定的路径（官方写的是他们构建机的路径；这些文件只在编译消费者时用）。
    安装前缀（prefixes，通常是 <构建目录>/stage-xxx/usr/local）换成 /usr/local，构建目录本身换成 /build。
    macOS 的 /tmp 实际是 /private/tmp，两种写法都要换；而且 AGAIN_ROOT 以 BUILD_ROOT 开头，必须长的先换。"""
    text = data.decode("utf-8")
    for prefix in prefixes:
        for value in (str(prefix), os.path.realpath(str(prefix))):
            text = text.replace(value, "/usr/local")
    for root in (AGAIN_ROOT, BUILD_ROOT):
        for value in (str(root), os.path.realpath(str(root))):
            text = text.replace(value, "/build")
    return text.encode("utf-8")


def stripped(path, dest_dir):
    out = dest_dir / Path(path).name
    out.parent.mkdir(parents=True, exist_ok=True)
    run([TOOLS["strip"], "--strip-all", "-o", out, path])
    return out.read_bytes()


def collect_wheel_files(wheel, stages, trees, work):
    """按官方 wheel 的结构列出要放进去的文件：[(归档里的名字, 内容, 权限)]。"""
    dist_info = f"{wheel['dist']}-{wheel['version']}.dist-info"
    files = []
    key = wheel["name"]
    if key == "chaquopy-freetype":
        stage = stages["freetype"]
        base = stage / "include" / "freetype2"
        for path in sorted(base.rglob("*")):
            if path.is_file():
                files.append((f"chaquopy/include/{path.relative_to(base)}", path.read_bytes(), 0o644))
        files.append(("chaquopy/lib/libfreetype.so",
                      stripped(stage / "lib" / "libfreetype.so", work), 0o755))
        files.append(("chaquopy/lib/libfreetype.la",
                      rewrite_paths((stage / "lib" / "libfreetype.la").read_bytes(), stage), 0o644))
        files.append(("chaquopy/lib/pkgconfig/freetype2.pc",
                      rewrite_paths((stage / "lib" / "pkgconfig" / "freetype2.pc").read_bytes(), stage), 0o644))
        license_path = trees["freetype"] / SOURCES["freetype"]["license"]
    elif key == "chaquopy-libxml2":
        stage = stages["libxml2"]
        base = stage / "include" / "libxml2"
        for path in sorted(base.rglob("*")):
            if path.is_file():
                files.append((f"chaquopy/include/libxml2/{path.relative_to(base)}", path.read_bytes(), 0o644))
        files.append(("chaquopy/lib/libxml2.so",
                      stripped(stage / "lib" / "libxml2.so", work), 0o755))
        files.append(("chaquopy/lib/cmake/libxml2/libxml2-config.cmake",
                      rewrite_paths((stage / "lib" / "cmake" / "libxml2" / "libxml2-config.cmake").read_bytes(), stage),
                      0o644))
        files.append(("chaquopy/lib/pkgconfig/libxml-2.0.pc",
                      rewrite_paths((stage / "lib" / "pkgconfig" / "libxml-2.0.pc").read_bytes(), stage), 0o644))
        license_path = trees["libxml2"] / SOURCES["libxml2"]["license"]
    else:
        stage = stages["libxslt"]
        for sub in ("libxslt", "libexslt"):
            base = stage / "include" / sub
            for path in sorted(base.rglob("*")):
                if path.is_file():
                    files.append((f"chaquopy/include/{sub}/{path.relative_to(base)}", path.read_bytes(), 0o644))
        for lib in ("libxslt.so", "libexslt.so"):
            files.append((f"chaquopy/lib/{lib}", stripped(stage / "lib" / lib, work), 0o755))
        for pc in ("libxslt.pc", "libexslt.pc"):
            files.append((f"chaquopy/lib/pkgconfig/{pc}",
                          rewrite_paths((stage / "lib" / "pkgconfig" / pc).read_bytes(), stage), 0o644))
        license_path = trees["libxslt"] / SOURCES["libxslt"]["license"]
    files.append((f"{dist_info}/{wheel['license_name']}", license_path.read_bytes(), 0o644))
    return files


def wheel_bytes(wheel, files):
    """按 wheel 规范打 zip：条目有序、时间戳固定、权限照官方（.so 755，其余 644）。"""
    dist_info = f"{wheel['dist']}-{wheel['version']}.dist-info"
    entries = list(files)
    entries.append((f"{dist_info}/METADATA", metadata_text(wheel), 0o644))
    entries.append((f"{dist_info}/WHEEL", wheel_text(wheel), 0o644))
    entries.sort(key=lambda item: item[0])
    record = io.StringIO()
    writer = csv.writer(record, lineterminator="\n")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content, mode in entries:
            info = zipfile.ZipInfo(name, date_time=STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (0o100000 | mode) << 16
            archive.writestr(info, content)
            digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
            writer.writerow((name, f"sha256={digest}", len(content)))
        writer.writerow((f"{dist_info}/RECORD", "", ""))
        info = zipfile.ZipInfo(f"{dist_info}/RECORD", date_time=STAMP)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3
        info.external_attr = (0o100000 | 0o644) << 16
        archive.writestr(info, record.getvalue())
    return buffer.getvalue()


def build_all(root):
    """从解包开始整个编一遍，返回 {wheel 文件名: 字节}、各个安装暂存目录、源码树。"""
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True)
    for key, info in SOURCES.items():
        info["path"] = cached_download(info["tarball"], info["urls"], info["sha256"])
    work = root / "work"
    work.mkdir()
    stages, trees = {}, {}
    stages["freetype"], trees["freetype"] = build_freetype(root, SOURCES["freetype"]["path"])
    stages["libxml2"], trees["libxml2"] = build_libxml2(root, SOURCES["libxml2"]["path"])
    stages["libxslt"], trees["libxslt"] = build_libxslt(
        root, SOURCES["libxslt"]["path"], stages["libxml2"])
    wheels = {}
    for wheel in WHEELS:
        files = collect_wheel_files(wheel, stages, trees, work)
        wheels[wheel_file_name(wheel)] = wheel_bytes(wheel, files)
    return wheels, stages


def wheel_file_name(wheel):
    return f"{wheel['dist']}-{wheel['version']}-{BUILD_NUMBER}-{TAG}.whl"


def wheel_target(wheel):
    return (APP_WHEELS if wheel["where"] == "app" else LIB_DIR) / wheel_file_name(wheel)


def write_artifacts(wheels):
    """把 wheel 写到仓库里，再写 manifest.json（字节数和 sha256 就是这里记的）。"""
    APP_WHEELS.mkdir(parents=True, exist_ok=True)
    LIB_DIR.mkdir(parents=True, exist_ok=True)
    entries = []
    for wheel in WHEELS:
        name = wheel_file_name(wheel)
        data = wheels[name]
        target = wheel_target(wheel)
        target.write_bytes(data)
        tmp = BUILD_ROOT / "manifest-elf"
        tmp.mkdir(parents=True, exist_ok=True)
        libs = []
        for lib in wheel["libs"]:
            local = tmp / lib
            local.write_bytes(read_member(name, wheels, f"chaquopy/lib/{lib}"))
            report = check_elf(local, lib)
            libs.append({
                "file": f"chaquopy/lib/{lib}",
                "soname": report["soname"],
                "needed": sorted(report["needed"]),
                "load_align": sorted(hex(a) for a in report["aligns"]),
                "exported_symbols": len({name2 for name2, _ in defined_symbols(local)}),
            })
        entries.append({
            "name": wheel["name"],
            "version": wheel["version"],
            "build": BUILD_NUMBER,
            "file": name,
            "path": str(target.relative_to(ROOT)),
            "bytes": len(data),
            "sha256": sha256(data),
            "libs": libs,
        })
    manifest = {
        "note": ("由 tools/build-python-libs.py 生成，不要手改。这四个原生库是给 16KB 内存页的手机重编的："
                 "版本和 Chaquopy 官方的包相同（消费者是按这些头文件编的），构建号 3 比官方的大，"
                 "pip 会选这一份。"),
        "built_by": "tools/build-python-libs.py",
        "toolchain": {
            "ndk": NDK_VERSION,
            "api": API,
            "abi": ABI,
            "cc": f"aarch64-linux-android{API}-clang",
            "cflags": "-O2 -fPIC -fstack-protector-strong -ffile-prefix-map=<源码>=/build",
            "ldflags": "-Wl,-z,max-page-size=16384 -Wl,--build-id=none"
                       "（libxml2 / libxslt 另加 --version-script 和 --undefined-version）",
            "strip": "llvm-strip --strip-all",
        },
        "sources": [
            {"name": key, "version": info["version"], "file": info["tarball"],
             "sha256": info["sha256"], "urls": info["urls"]}
            for key, info in SOURCES.items()
        ],
        "consumers": [
            {"name": item["name"], "file": item["file"], "sha256": item["sha256"]} for item in CONSUMERS
        ],
        "wheels": entries,
    }
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


# ---- 核对 ---------------------------------------------------------------------------------

def read_member(wheel_name, wheels, member):
    data = wheels.get(wheel_name)
    if data is None:
        data = (APP_WHEELS / wheel_name).read_bytes() if (APP_WHEELS / wheel_name).exists() \
            else (LIB_DIR / wheel_name).read_bytes()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return archive.read(member)


def extract_wheel(path, dest):
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with zipfile.ZipFile(path) as archive:
        archive.extractall(dest)
    return dest


def load_manifest():
    if not MANIFEST.exists():
        raise SystemExit(f"没有 {MANIFEST.relative_to(ROOT)}：先跑 python3 -I tools/build-python-libs.py")
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def check_record(extracted, dist_info):
    """RECORD 里每个文件的 sha256 和字节数都要对得上。"""
    record = extracted / dist_info / "RECORD"
    if not record.exists():
        raise SystemExit(f"{dist_info}/RECORD 不在")
    seen = set()
    with record.open(encoding="utf-8") as handle:
        for row in csv.reader(handle):
            if len(row) != 3:
                raise SystemExit(f"RECORD 这一行不对：{row}")
            name, digest, size = row
            seen.add(name)
            if name.endswith("/RECORD"):
                continue
            path = extracted / name
            if not path.exists():
                raise SystemExit(f"RECORD 里记了 {name}，wheel 里没有")
            content = path.read_bytes()
            want = "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
            if digest != want:
                raise SystemExit(f"{name} 的 sha256 和 RECORD 里记的不一样")
            if size and int(size) != len(content):
                raise SystemExit(f"{name} 的字节数和 RECORD 里记的不一样")
    for path in extracted.rglob("*"):
        if path.is_file():
            rel = str(path.relative_to(extracted))
            if rel not in seen:
                raise SystemExit(f"wheel 里有 {rel}，RECORD 里没有")


def official_dir(cache_root):
    """下载并解开官方那三个 wheel，返回 {包名: 目录}。"""
    dirs = {}
    for name, info in OFFICIAL.items():
        path = cached_download(info["file"], [f"{OFFICIAL_BASE}/{name}/{info['file']}"], info["sha256"])
        dest = cache_root / "official" / info["file"][:-4]
        if not dest.exists():
            extract_wheel(path, dest)
        dirs[name] = dest
    return dirs


def check_wheel_structure(wheel, extracted, official):
    """文件列表和官方一样；METADATA 逐字节一样；WHEEL 只差 Build / Tag；许可证逐字节一样。"""
    dist_info = f"{wheel['dist']}-{wheel['version']}.dist-info"
    official_dist = [p for p in official.iterdir() if p.name.endswith(".dist-info")][0]
    ours = {str(p.relative_to(extracted)) for p in extracted.rglob("*") if p.is_file()}
    theirs = {str(p.relative_to(official)) for p in official.rglob("*") if p.is_file()}
    if ours != theirs:
        missing = sorted(theirs - ours)
        extra = sorted(ours - theirs)
        raise SystemExit(f"{wheel['dist']} 的文件列表和官方不一样：少了 {missing}，多了 {extra}")
    mine = (extracted / dist_info / "METADATA").read_bytes()
    if mine != (official_dist / "METADATA").read_bytes():
        raise SystemExit(f"{wheel['dist']} 的 METADATA 和官方不一样")
    want_wheel = (official_dist / "WHEEL").read_text(encoding="utf-8")
    want_wheel = re.sub(r"^Build: .*$", f"Build: {BUILD_NUMBER}", want_wheel, flags=re.M)
    want_wheel = re.sub(r"^Tag: .*$", f"Tag: {TAG}", want_wheel, flags=re.M)
    if (extracted / dist_info / "WHEEL").read_text(encoding="utf-8") != want_wheel:
        raise SystemExit(f"{wheel['dist']} 的 WHEEL 和官方（只改 Build / Tag）不一样")
    if (extracted / dist_info / wheel["license_name"]).read_bytes() != \
            (official_dist / wheel["license_name"]).read_bytes():
        raise SystemExit(f"{wheel['dist']} 的 {wheel['license_name']} 和官方不一样")
    for path in extracted.rglob("*"):
        if path.is_file() and path.suffix in (".pc", ".la", ".cmake", ".txt"):
            text = path.read_text(encoding="utf-8", errors="ignore")
            for bad in ("/tmp/", "/Users/", "com.termux"):
                if bad in text:
                    raise SystemExit(f"{path.relative_to(extracted)} 里有不该有的路径 {bad}")
    return sorted(ours)


def exact_defined(path):
    """库导出的动态符号，元素是 (名字, 版本或 None)，**不带**别名——比版本用。"""
    return {parse_symbol(token) for token in nm(["-D", "--defined-only"], path)}


def check_exported_symbols(ours_paths, official_paths):
    """和官方比导出的动态符号（名字和符号版本都要一样）。返回 {库: {'official_only': [...], 'our_only': [...]}}。"""
    result = {}
    for lib, our_path in ours_paths.items():
        mine = exact_defined(our_path)
        theirs = exact_defined(official_paths[lib])
        official_only = sorted(n for n, _ in theirs - mine)
        our_only = sorted(n for n, _ in mine - theirs)
        for name in official_only:
            if not any(re.match(pattern, name) for pattern, _ in IGNORED_OFFICIAL_ONLY):
                raise SystemExit(f"{lib}：官方导出、我们没有的符号 {name} 不在允许的清单里（不是关掉的功能）")
        if our_only:
            raise SystemExit(f"{lib}：我们导出了官方没有的符号（或符号版本不一样）{our_only}")
        # 名字相同、符号版本不同的情况会在上面变成 our_only，所以到这里 common 里的版本已经全一样。
        result[lib] = {"official_only": official_only, "our_only": our_only, "common": len(mine & theirs)}
    return result


def system_symbols():
    """NDK 里系统库桩的导出符号（带版本）：libc / libm / libdl / libz。运行时真正的实现在设备上，接口一样。"""
    out = set()
    for name in ("libc.so", "libm.so", "libdl.so", "libz.so"):
        path = TOOLS["sysroot"] / name
        if not path.exists():
            raise SystemExit(f"NDK 里没有 {path}")
        for token in nm(["-D", "--defined-only"], path):
            symbol, version = parse_symbol(token)
            out.add((symbol, version))
            out.add((symbol, None))
    return out


def check_consumer_symbols(ours_paths, cache_root):
    """消费者用到的符号：每个依赖我们这四个库的扩展模块，未定义符号逐个在我们库里或有系统库里有定义。"""
    library_symbols = {}
    for lib, path in ours_paths.items():
        library_symbols[lib] = defined_symbols(path)
    system = system_symbols()
    report = []
    for item in CONSUMERS:
        path = cached_download(item["file"], [item["url"]], item["sha256"])
        extracted = extract_wheel(path, cache_root / "consumers" / item["file"][:-4])
        modules = sorted(p for p in extracted.rglob("*.so"))
        checked = 0
        for module in modules:
            needed = set(elf_report(module)["needed"])
            if not needed & set(ALLOWED_NEEDED):
                continue
            checked += 1
            missing = []
            from_libs = 0
            from_system = 0
            from_runtime = 0
            for token in undefined_tokens(module):
                symbol, version = parse_symbol(token)
                provided = any((symbol, version) in symbols or (symbol, None) in symbols
                               for symbols in library_symbols.values())
                if provided:
                    from_libs += 1
                elif (symbol, version) in system or (symbol, None) in system:
                    from_system += 1
                elif symbol.startswith(PYTHON_PREFIXES) and PYTHON_RUNTIME in needed:
                    from_runtime += 1  # libpython3.13.so（Chaquopy 运行时），不是这四个库的事
                elif symbol.startswith(CXX_PREFIXES) and CXX_RUNTIME in needed:
                    from_runtime += 1  # libc++_shared.so，同上
                else:
                    missing.append(symbol if version is None else f"{symbol}@{version}")
            if missing:
                raise SystemExit(f"{item['name']} 的 {module.name} 有 {len(missing)} 个符号没人提供：{missing[:20]}")
            report.append({
                "consumer": item["name"],
                "module": str(module.relative_to(extracted)),
                "needed": sorted(needed),
                "undefined": from_libs + from_system + from_runtime,
                "from_our_libs": from_libs,
                "from_system": from_system,
                "from_python_or_cxx_runtime": from_runtime,
            })
        if not checked:
            raise SystemExit(f"{item['name']} 里没有依赖这四个库的扩展模块（是不是换版本了？）")
    return report


def diff_wheels(first, second):
    """两个 wheel 里内容不一样的成员（排查不可复现用的）。"""
    def members(data):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            return {info.filename: archive.read(info.filename) for info in archive.infolist()}
    a, b = members(first), members(second)
    names = []
    for name in sorted(set(a) | set(b)):
        if a.get(name) != b.get(name):
            names.append(name)
    return names


def check():
    """只核对：产物、ELF、符号、wheel 结构、可复现性。"""
    manifest = load_manifest()
    recorded = {entry["file"]: entry for entry in manifest["wheels"]}
    for wheel in WHEELS:
        name = wheel_file_name(wheel)
        target = wheel_target(wheel)
        if not target.exists():
            raise SystemExit(f"缺少 {target.relative_to(ROOT)}（先跑 python3 -I tools/build-python-libs.py）")
        data = target.read_bytes()
        if name not in recorded:
            raise SystemExit(f"manifest.json 里没有 {name}")
        if len(data) != recorded[name]["bytes"]:
            raise SystemExit(f"{name} 是 {len(data)} 字节，manifest 里记的是 {recorded[name]['bytes']}")
        if sha256(data) != recorded[name]["sha256"]:
            raise SystemExit(f"{name} 的 sha256 和 manifest 里记的不一样")

    cache_root = BUILD_ROOT / "check"
    cache_root.mkdir(parents=True, exist_ok=True)
    official = official_dir(cache_root)
    extract_root = cache_root / "wheels"
    ours_paths, structure, details = {}, {}, []
    for wheel in WHEELS:
        name = wheel_file_name(wheel)
        target = wheel_target(wheel)
        extracted = extract_wheel(target, extract_root / name[:-4])
        dist_info = f"{wheel['dist']}-{wheel['version']}.dist-info"
        check_record(extracted, dist_info)
        structure[name] = check_wheel_structure(wheel, extracted, official[wheel["name"]])
        libs = []
        for lib in wheel["libs"]:
            path = extracted / "chaquopy" / "lib" / lib
            details.append({"wheel": name, "lib": lib, "report": check_elf(path, lib)})
            ours_paths[lib] = path
            libs.append(lib)
        log(f"ok：{name} 的结构、METADATA / WHEEL / 许可证、RECORD 和官方一致；库 {libs}")

    official_paths = {
        "libfreetype.so": official["chaquopy-freetype"] / "chaquopy" / "lib" / "libfreetype.so",
        "libxml2.so": official["chaquopy-libxml2"] / "chaquopy" / "lib" / "libxml2.so",
        "libxslt.so": official["chaquopy-libxslt"] / "chaquopy" / "lib" / "libxslt.so",
        "libexslt.so": official["chaquopy-libxslt"] / "chaquopy" / "lib" / "libexslt.so",
    }
    exported = check_exported_symbols(ours_paths, official_paths)
    for lib, info in sorted(exported.items()):
        log(f"ok：{lib} 的导出符号覆盖官方；官方有我们没有的 {len(info['official_only'])} 个："
            + ("（无）" if not info["official_only"] else ", ".join(info["official_only"])))

    consumers = check_consumer_symbols(ours_paths, cache_root)
    for item in consumers:
        log(f"ok：{item['consumer']} 的 {item['module']}：{item['undefined']} 个未定义符号都在"
            f"（我们的库 {item['from_our_libs']}，系统库 {item['from_system']}，"
            f"Python / C++ 运行时 {item['from_python_or_cxx_runtime']}）")

    log("再从解包开始重编一遍（另一个目录），比对 sha256 …")
    again, _ = build_all(AGAIN_ROOT)
    for wheel in WHEELS:
        name = wheel_file_name(wheel)
        if sha256(again[name]) != file_sha256(wheel_target(wheel)):
            diff_dir = BUILD_ROOT / "diff"
            diff_dir.mkdir(parents=True, exist_ok=True)
            (diff_dir / f"{name}.repo").write_bytes(wheel_target(wheel).read_bytes())
            (diff_dir / f"{name}.again").write_bytes(again[name])
            for member in diff_wheels(wheel_target(wheel).read_bytes(), again[name]):
                log(f"  不一样的是 {member}")
            raise SystemExit(f"{name} 重编出来的 sha256 和仓库里的不一样（不可复现）；两份分别写在 {diff_dir}")
        log(f"ok：{name} 重编后 sha256 不变（{sha256(again[name])}）")

    for item in details:
        report = item["report"]
        log(f"ok：{item['lib']} arm64 / 载入段对齐 {sorted(hex(a) for a in report['aligns'])} / "
            f"SONAME {report['soname']} / 依赖 {sorted(report['needed'])} / 无 RUNPATH / 已去符号")
    log("全部核对通过。")


def main():
    parser = argparse.ArgumentParser(description="把 16KB 页上加载不了的四个原生库重编成 wheel")
    parser.add_argument("--check", action="store_true", help="只核对仓库里的产物（会整个重编一遍比对 sha256）")
    args = parser.parse_args()
    ndk = find_ndk()
    setup_tools(ndk)
    if args.check:
        check()
        return
    log(f"用 NDK {NDK_VERSION}（api {API}）编四个库，目录 {BUILD_ROOT}")
    wheels, _ = build_all(BUILD_ROOT)
    manifest = write_artifacts(wheels)
    for entry in manifest["wheels"]:
        log(f"已生成 {entry['path']}（{entry['bytes']} 字节，sha256 {entry['sha256']}）")
    log(f"清单写在 {MANIFEST.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
