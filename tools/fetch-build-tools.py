#!/usr/bin/env python3
# 生成「在这台手机上编安卓 App」的工具包，放进 android/prebuilts/：
#
#   android/prebuilts/jniLibs/arm64-v8a/   aapt2（改名 libaapt2.so）和它依赖的共享库
#   android/prebuilts/build-tools/jars/    d8.jar、apksigner.jar（都是 dex 形式的 jar）、android.jar
#                                          （1.6.0 起不再带 ECJ：编 Java 用项目级 JDK，见 A75）
#   android/prebuilts/build-tools/         安卓 SDK 骨架要的两个真文件（1.6.5）：core-lambda-stubs.jar（17KB）、
#                                          core-for-system-modules.jar（1.4MB）。它们和 jar 一起随安装包带，
#                                          由 project-deps.mjs 拼「安卓 SDK 骨架」时拷进项目；同样登记进 MANIFEST。
#   android/prebuilts/build-tools/MANIFEST.sha256   上面这些 jar 的校验值（engine/build-engine.mjs 打包前会核对）
#   android/prebuilts/build-tools/SOURCES.txt       每个文件从哪来、什么版本
#
#   android/prebuilts/build-tools/c/        C 工具链的数据文件（1.5.8）：TinyCC 的 libtcc1.a 和它自带的头、安卓的系统头
#                                            （给 tcc 编 C 用）；android/prebuilts/build-tools/terminfo/ 是终端能力表（方向键这些靠它）
#
#   python3 -I tools/fetch-build-tools.py               按锁文件里记下的版本生成（日常用这个）
#   python3 -I tools/fetch-build-tools.py --update-lock 先按软件源现在的版本重写锁文件，再生成
#
# 为什么要这么麻烦：
#   - aapt2 是要执行的程序，安卓只让执行安装包库目录里的，而且名字必须像 libxxx.so；它依赖 Termux 编译的一串共享库，
#     其中 libc++_shared.so 和我们自带的（node 用的）重名、ABI 还不一样（__ndk1 对 __1），所以改名成 libzcxx.so，
#     再把所有依赖它的文件里的依赖名原地改掉（新名字不长于旧名字，补 \\0，文件大小不变）。libz.so.1、libexpat.so.1
#     同理改成 libz.so（系统的）和 libexpat.so。
#   - aapt2 和它依赖的库的 RUNPATH 写的是 Termux 的绝对路径（/data/data/com.termux/files/usr/lib），这台手机上不存在。
#     安卓插件（Gradle）是直接调它的，没人替它设 LD_LIBRARY_PATH，所以打包时像 patch / make 那样**原地改成 `$ORIGIN`**：
#     它和 node 一样在自己那个目录里找库（2026-12-11 小米上验过：不设环境变量也能跑）。
#   - d8、apksigner 是 Java 写的，借系统自带的运行时（app_process）跑，而它只认 dex：两个都要先用
#     d8 自己转一遍（这一步在电脑上做，需要 JDK 和安卓 SDK 的 build-tools）。
#   - 下载来的东西全部按锁文件里的校验值核对；生成出来的 jar 全部记进 MANIFEST.sha256。这些文件会被系统直接加载。
#
# 需要：python3、JDK（javac、java）、安卓 SDK（build-tools 里的 d8.jar、apksigner.jar；platforms 里的 android.jar）。
# 下载的包缓存在 ~/.zcode-p26/build-tools-cache/，不放进仓库。
import argparse
import hashlib
import io
import json
import os
import struct
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREBUILT = ROOT / "android" / "prebuilts"
JNIBS = PREBUILT / "jniLibs" / "arm64-v8a"
TOOLS = PREBUILT / "build-tools"
ENGINE_OUT = ROOT / "engine" / "out"
LOCK = TOOLS / "termux.lock.json"
MANIFEST = TOOLS / "MANIFEST.sha256"
SOURCES = TOOLS / "SOURCES.txt"
MIRROR = "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/"
CACHE = Path.home() / ".zcode-p26" / "build-tools-cache"

# 依赖名 →（打进包里的文件名，要不要带）。系统自带的库不带。
RENAME = {
    "libc++_shared.so": "libzcxx.so",
    "libexpat.so.1": "libexpat.so",
    "libz.so.1": "libz.so",
}
SYSTEM_LIBS = {"libc.so", "libm.so", "libdl.so", "liblog.so", "libz.so"}
# 原地改写依赖名：(旧, 新)。新名字必须不长于旧名字。
PATCHES = [("libc++_shared.so", "libzcxx.so"), ("libz.so.1", "libz.so"), ("libexpat.so.1", "libexpat.so")]

# ── 命令行工具（2026-12-07 加）────────────────────────────────────────────────
# 方案和实测要点：
#  - 全部是 Termux 的 bionic 动态链接程序，解释器是 /system/bin/linker64，不需要 root、不需要 Termux；
#  - 它们的 DT_RUNPATH 指向 /data/data/com.termux/files/usr/lib（我们这儿没有），所以打包时**原地改写**成
#    `$ORIGIN`（比自己写一堆 shell 函数干净：改完之后和 node 一样裸链接就能跑，脚本里也能用）；
#  - 程序名不能和库名撞（`curl` 的库叫 libcurl.so，所以程序得叫 libcurlbin.so）；
#  - 只取包里的那一个程序：zip 包里还有 zipcloak/zipnote/zipsplit，git 包里还有 git-shell/scalar，都不带。
#  - bash（1.5.8 换的）：Termux 为安卓编译的动态版，取代原来的 Alpine 静态版。静态版自己做的重定向（>、exec N>）
#    文件护栏完全接不到，而且要靠打一处二进制补丁（原来的 tools/patch-bash.py）才能在这台手机的系统调用过滤下活下来；
#    动态版两样都不用。模型跑命令和终端共用它。
#  - tcc（1.5.8）：TinyCC，给 C 工程用的编译器。它的程序名叫 tcc、库叫 libtcc.so，所以程序这里改叫 libtccbin.so。
#  - 7zip（1.6.1）：7-Zip。包里 7z 要配 libexec/zip/7z.so 才能跑、7za 能认的格式少，只有 7zz 是独立的一个程序、
#    格式也最全（rar、zstd 这些都能解），所以只带 bin/7zz，另外两个不带。
#  - protobuf（1.7.x）：Protocol Buffers 的编译器 protoc 和三个 upb 插件（同一个包）。包里的 bin/protoc、bin/protoc-gen-upb
#    等是指向带版本号文件的软链，取真文件。程序不能叫 libprotoc.so（那是库的名字），所以 protoc 叫 libprotocbin.so；
#    它依赖的 libprotoc.so、libabsl_log_initialize.so 由 build_programs 顺着 DT_NEEDED 自动带进来。插件在 files/bin 里的
#    链接名必须是 protoc-gen-upb 这种：protoc 按 protoc-gen-<名字> 在 PATH 里找插件（见 EngineInstaller.kt）。
#    一个包出多个程序时，值写成「(库名, [文件]) 的列表」；只出一个的照旧写一个元组。
PROGRAMS = {
    "bash": ("libbash.so", ["bin/bash"]),
    "tcc": ("libtccbin.so", ["bin/tcc"]),
    "patch": ("libpatch.so", ["bin/patch"]),
    "make": ("libmake.so", ["bin/make"]),
    "tree": ("libtreebin.so", ["bin/tree"]),
    "zip": ("libzipbin.so", ["bin/zip"]),
    "xz-utils": ("libxzbin.so", ["bin/xz"]),
    "jq": ("libjqbin.so", ["bin/jq"]),
    "7zip": ("lib7zz.so", ["bin/7zz"]),
    "protobuf": [
        ("libprotocbin.so", ["bin/protoc-36.2.0"]),
        ("libprotocgenupb.so", ["bin/protoc-gen-upb-36.2.0"]),
        ("libprotocgenupbminitable.so", ["bin/protoc-gen-upb_minitable-36.2.0"]),
        ("libprotocgenupbdefs.so", ["bin/protoc-gen-upbdefs-36.2.0"]),
    ],
}
# 这几个库的名字（编译时依赖上面那些库，包名和库名不是一回事）。名字按 Termux 的实际情况写。
NEW_RENAMES = {
    "libbz2.so.1.0": "libbz2.so",
    "libreadline.so.8": "libreadline.so",
    "libncursesw.so.6": "libncursesw.so",
    "liblzma.so.5": "liblzma.so",
    "libonig.so.5": "libonig.so",
    "libjq.so.1": "libjq.so",
}
RENAME.update({k: v for k, v in NEW_RENAMES.items() if len(v) <= len(k)})
PATCHES.extend([(k, v) for k, v in NEW_RENAMES.items() if len(v) <= len(k)])


def sha256(data):
    return hashlib.sha256(data).hexdigest()


# ── Termux 软件源 ────────────────────────────────────────────────────────────

def fetch(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def read_index():
    """软件源的索引：包名 → { version, filename, sha256, depends }。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    cached = CACHE / "Packages.gz"
    if not cached.exists() or LOCK.exists() and "--update-lock" in sys.argv:
        cached.write_bytes(fetch(MIRROR + "dists/stable/main/binary-aarch64/Packages.gz"))
    import gzip
    text = gzip.decompress(cached.read_bytes()).decode("utf-8", "replace")
    index = {}
    for block in text.split("\n\n"):
        if not block.startswith("Package: "):
            continue
        fields = {}
        key = None
        for line in block.split("\n"):
            if line.startswith(" ") and key:
                fields[key] += "\n" + line
            elif ": " in line:
                key, value = line.split(": ", 1)
                fields[key] = value
        if "Package" in fields:
            index[fields["Package"]] = fields
    return index


def dependencies(entry):
    out = []
    for item in entry.get("Depends", "").split(","):
        item = item.strip()
        if item:
            out.append(item.split("|")[0].strip().split(" ")[0])
    return out


def write_lock(index):
    """记下 aapt2（连同它整条依赖链）的版本、下载地址、校验值。"""
    lock, todo = {}, ["aapt2"] + list(PROGRAMS)
    while todo:
        name = todo.pop()
        if name in lock or name in SYSTEM_LIBS:
            continue
        entry = index.get(name)
        if entry is None:
            sys.exit(f"软件源里没有 {name}")
        lock[name] = {"version": entry["Version"], "filename": entry["Filename"], "sha256": entry.get("SHA256", "")}
        todo.extend(dependencies(entry))
    LOCK.write_text(json.dumps(dict(sorted(lock.items())), indent=2, ensure_ascii=False) + "\n")
    print(f"锁文件已更新：{LOCK.relative_to(ROOT)}（{len(lock)} 个包）")
    return lock


def load_deb(name, info):
    """下载（有缓存就不下）、核对校验值、解包，返回包里文件的映射：路径 → 字节。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / Path(info["filename"]).name
    if not path.exists():
        print(f"下载 {name} {info['version']}")
        path.write_bytes(fetch(MIRROR + info["filename"]))
    data = path.read_bytes()
    if info["sha256"] and sha256(data) != info["sha256"]:
        sys.exit(f"{path.name} 的校验值和锁文件对不上")
    # .deb 是 ar 归档，里面有一个 data.tar.*
    assert data[:8] == b"!<arch>\n", path
    offset, files = 8, {}
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        size = int(header[48:58].strip())
        body = data[offset + 60:offset + 60 + size]
        name_in = header[:16].decode().strip().rstrip("/")
        offset += 60 + size + (size % 2)
        if name_in.startswith("data.tar"):
            with tarfile.open(fileobj=io.BytesIO(body), mode="r:*") as tar:
                members = tar.getmembers()
                for member in members:
                    if member.isfile():
                        files["/" + member.name.split("/usr/", 1)[-1]] = tar.extractfile(member).read()
                # 带版本号的库名通常是指向真实文件的符号链接（libexpat.so.1 → libexpat.so.1.14.0）：按链接把内容也记一份。
                for member in members:
                    if member.issym() or member.islnk():
                        here = member.name.lstrip("./")
                        target = member.linkname.lstrip("/") if member.linkname.startswith("/") else os.path.normpath(os.path.join(os.path.dirname(here), member.linkname))
                        key, real = "/" + here.split("/usr/", 1)[-1], "/" + target.split("/usr/", 1)[-1]
                        if "/usr/" in target and key not in files and real in files:
                            files[key] = files[real]
    return files


# ── ELF：读依赖名、改依赖名 ──────────────────────────────────────────────────

def needed_libraries(data):
    """ELF64 小端程序或库的 DT_NEEDED 列表（按 .dynamic 段）。"""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        sys.exit("不是 64 位小端的 ELF")
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    dynamic = next(s for s in sections if s[1] == 6)  # SHT_DYNAMIC
    strtab = sections[dynamic[6]]  # sh_link
    strings = data[strtab[4]:strtab[4] + strtab[5]]
    needed = []
    for pos in range(dynamic[4], dynamic[4] + dynamic[5], 16):
        tag, value = struct.unpack_from("<qQ", data, pos)
        if tag == 0:
            break
        if tag == 1:  # DT_NEEDED
            needed.append(strings[value:strings.index(b"\0", value)].decode())
    return needed


def patch_needed(data):
    changed = []
    for old, new in PATCHES:
        needle, count = old.encode() + b"\0", 0
        count = data.count(needle)
        if count:
            data = data.replace(needle, new.encode() + b"\0" * (len(old) - len(new) + 1))
            changed.append(f"{old}→{new}×{count}")
    return data, changed


def patch_runpath(data):
    """把 DT_RUNPATH / DT_RPATH 改写成 `$ORIGIN`（原地：新串更短，补 \0，文件大小和布局都不变）。

    Termux 的程序写的是 RUNPATH = /data/data/com.termux/files/usr/lib（35 字节），我们这儿没有这个路径，
    依赖库就找不到。改成 `$ORIGIN`（7 字节）之后，它和 node 一样在自己那个目录里找库——
    于是可以做裸符号链接，脚本里也能直接用（不用 shell 函数）。
    """
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        return data, []
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    dynamic = next((s for s in sections if s[1] == 6), None)
    if dynamic is None:
        return data, []
    strtab = sections[dynamic[6]]
    strings = data[strtab[4]:strtab[4] + strtab[5]]
    origin = b"$ORIGIN"
    buffer = bytearray(data)
    changed = []
    for pos in range(dynamic[4], dynamic[4] + dynamic[5], 16):
        tag, value = struct.unpack_from("<qQ", data, pos)
        if tag == 0:
            break
        if tag not in (15, 29):  # DT_RPATH / DT_RUNPATH
            continue
        end = strings.index(b"\0", value)
        old = strings[value:end]
        if old == origin:
            continue
        if len(origin) > len(old):
            sys.exit(f"RUNPATH 太短，放不下 $ORIGIN：{old!r}")
        start = strtab[4] + value
        buffer[start:start + len(origin)] = origin
        buffer[start + len(origin):start + len(old)] = b"\0" * (len(old) - len(origin))
        changed.append(f"RUNPATH {old.decode()}→$ORIGIN")
    return bytes(buffer), changed


# C 工具链和终端能力表要的包（1.5.8）。默认运行时会补进锁文件，不动已经记着的那些包的版本。
EXTRA_PACKAGES = ["bash", "readline", "libiconv", "ncurses", "tcc", "ndk-sysroot", "protobuf"]

# 系统头里不要的：C++ 的（tcc 不编 C++，占一半还多）、别的 CPU 架构的。
SKIP_INCLUDE_DIRS = {"c++", "i686-linux-android", "x86_64-linux-android", "riscv64-linux-android", "arm-linux-androideabi"}
# 终端能力表只带用得上的几个：xterm-256color 是终端默认的，其余是常见的退路。
TERMINFO_ENTRIES = ["x/xterm-256color", "x/xterm", "s/screen", "v/vt100", "d/dumb"]


def extend_lock(index, names):
    """把 [names]（连同它们的依赖）补进锁文件，已经记着的不动。返回锁文件内容。"""
    lock = json.loads(LOCK.read_text()) if LOCK.exists() else {}
    todo = [name for name in names if name not in lock]
    while todo:
        name = todo.pop()
        if name in lock or name in SYSTEM_LIBS:
            continue
        entry = index.get(name)
        if entry is None:
            sys.exit(f"软件源里没有 {name}")
        lock[name] = {"version": entry["Version"], "filename": entry["Filename"], "sha256": entry.get("SHA256", "")}
        todo.extend(dependencies(entry))
    text = json.dumps(dict(sorted(lock.items())), indent=2, ensure_ascii=False) + "\n"
    current = LOCK.read_text() if LOCK.exists() else None
    if text != current:
        LOCK.write_text(text)
        print(f"锁文件补了几项：{LOCK.relative_to(ROOT)}（共 {len(lock)} 个包）")
    return lock


def build_ctoolchain(lock):
    """C 工具链的数据文件和终端能力表 → android/prebuilts/build-tools/ 下，随「在手机上编安卓 App」的工具包一起打进去。

    这些不是能执行的程序，是给 tcc 和 bash 的 readline 读的数据，所以不走安装包的库目录，走工具包
    （App 启动时解压到 files/build-tools/<版本>/，只读，模型改不了）。
    """
    import shutil
    out = TOOLS / "c"
    terminfo = TOOLS / "terminfo"
    for stale in (out, terminfo):
        if stale.exists():
            shutil.rmtree(stale)
    packages = {name: load_deb(name, info) for name, info in lock.items() if name in ("tcc", "ndk-sysroot", "ncurses")}

    # TinyCC 自己的那一份：libtcc1.a（软浮点、变参这些辅助例程）和它带的几个头（stddef.h、stdarg.h …）。
    written = 0
    for path, data in packages["tcc"].items():
        key = path if path.startswith("/") else "/" + path
        if key.startswith("/lib/tcc/") and ("/include/" in key or key.endswith("/libtcc1.a")):
            target = out / "tcc" / key[len("/lib/tcc/"):]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            written += 1

    # 安卓（Bionic）的系统头：编 C 的时候 stdio.h、stdlib.h 这些从这里来。
    for path, data in packages["ndk-sysroot"].items():
        key = path if path.startswith("/") else "/" + path
        if not key.startswith("/include/"):
            continue
        rest = key[len("/include/"):]
        if rest.split("/", 1)[0] in SKIP_INCLUDE_DIRS:
            continue
        target = out / "sysroot" / "include" / rest
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        written += 1

    count = 0
    for entry in TERMINFO_ENTRIES:
        data = packages["ncurses"].get("/share/terminfo/" + entry)
        if data is None:
            sys.exit(f"ncurses 包里没有终端能力表 {entry}")
        target = terminfo / entry
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        count += 1
    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"  C 工具链的数据文件 → android/prebuilts/build-tools/c/：{written} 个文件，{total / 1e6:.2f} MB")
    print(f"  终端能力表 → android/prebuilts/build-tools/terminfo/：{count} 个")
    return packages


# 写死在程序里的字符串原地换掉（新串不长于旧串，补 \0，文件大小和布局都不变）。
#   make：它的默认 shell 被编成了 Termux 的路径（这台手机上没有），一条配方都跑不了（2026-12-08 真机上查明）。
#   换成系统的 sh 之后 make 的默认行为就对了；用户自己的 Makefile 里写了 SHELL 的照旧以他的为准。
#   （往环境里塞 MAKEFLAGS=SHELL=… 也能修，但那会压过 Makefile 里的设置，不好。）
STRING_REWRITES = {
    "libmake.so": [(b"/data/data/com.termux/files/usr/bin/sh", b"/system/bin/sh")],
}


def rewrite_strings(data, out_name):
    changed = []
    for old, new in STRING_REWRITES.get(out_name, []):
        if len(new) > len(old):
            sys.exit(f"{out_name}：新字符串比旧的长，放不下：{new!r}")
        count = data.count(old)
        if not count:
            sys.exit(f"{out_name}：没找到要换的字符串 {old!r}（换了新版本？先核对再改这里）")
        data = data.replace(old, new + b"\0" * (len(old) - len(new)))
        changed.append(f"{old.decode()}→{new.decode()}×{count}")
    return data, changed


def build_programs(lock):
    """把 PROGRAMS 里的命令行工具打进 jniLibs，连同它们依赖的 Termux 库。

    和 aapt2 一样的做法：按库文件名一级一级追 DT_NEEDED，每到一个库就去锁文件里的包找是谁带着它。
    区别是这里还会改每个程序的 RUNPATH（见 patch_runpath），改完之后裸链接就能跑。
    """
    JNIBS.mkdir(parents=True, exist_ok=True)
    wanted = {name: spec for name, spec in PROGRAMS.items() if name in lock}
    if not wanted:
        print("  （锁文件里没有命令行工具，跳过）")
        return
    # 依赖可能在任何包里（jq 依赖的 oniguruma 就不在 wanted 里），所以锁文件里的包全解一遍。
    packages = {name: load_deb(name, info) for name, info in lock.items()}

    def provider(lib):
        for name, files in packages.items():
            if "/lib/" + lib in files:
                return name, files["/lib/" + lib]
        return None, None

    outputs, origin = {}, {}
    for package, spec in wanted.items():
        # 一个包出一个程序时写 (库名, [文件])，一个包出多个程序时写 [(库名, [文件]), …]（protobuf 包里的 protoc 和三个 upb 插件）。
        specs = spec if isinstance(spec, list) else [spec]
        members = packages[package]
        for out_name, files in specs:
            for path in files:
                # load_deb 记的键带前导斜杠（/bin/patch），这里两种写法都认。
                key = path if path.startswith("/") else "/" + path
                if key not in members:
                    sys.exit(f"{package} 包里没有 {path}")
                outputs[out_name] = members[key]
                origin[out_name] = package
    # 依赖：从每个程序出发把 DT_NEEDED 追下去。
    pending = []
    for out_name in list(outputs):
        pending.extend(needed_libraries(outputs[out_name]))
    seen = set()
    while pending:
        lib = pending.pop()
        if lib in SYSTEM_LIBS or lib in seen:
            continue
        seen.add(lib)
        out_name = RENAME.get(lib, lib)
        if out_name in outputs:
            continue
        package, data = provider(lib)
        if data is None:
            sys.exit(f"{lib} 在锁文件里的包中都找不到（先 --update-lock）")
        outputs[out_name], origin[out_name] = data, package
        pending.extend(needed_libraries(data))

    # 改名后和系统库同名的不能带（和 build_aapt2 同一条规矩）：带上了就会顶替系统的那个，App 的所有进程都会受影响。
    # 以前的命令行工具都没依赖过 zlib，protoc 是第一个（它依赖的 libprotobuf.so 要 libz.so.1，被改名成 libz.so）。
    for out_name in [name for name in outputs if name in SYSTEM_LIBS]:
        print(f"  {out_name} 和系统库同名，不带（依赖名已经改成系统的）")
        del outputs[out_name]
    total = 0
    for out_name in sorted(outputs):
        data, changed = patch_needed(outputs[out_name])
        data, runpath = patch_runpath(data)
        data, strings = rewrite_strings(data, out_name)
        changed += strings
        target = JNIBS / out_name
        target.write_bytes(data)
        os.chmod(target, 0o755)
        total += len(data)
        print(f"  {out_name:24s} {len(data) // 1024:6d} KB  来自 {origin[out_name]}  {' '.join(changed + runpath)}")
    # 检查：剩下的依赖要么在同目录里，要么是系统自带的。
    for out_name in outputs:
        for lib in needed_libraries((JNIBS / out_name).read_bytes()):
            if lib not in SYSTEM_LIBS and not (JNIBS / lib).exists():
                sys.exit(f"{out_name} 依赖 {lib}，但包里没有它")
    print(f"  命令行工具共 {len(outputs)} 个文件，{total / 1e6:.2f} MB")


def build_aapt2(lock):
    """aapt2 → libaapt2.so，加上它整条依赖链里 Termux 自带的那些库。

    依赖按「库文件名」一级一级追（读 ELF 的 DT_NEEDED），每到一个库就去锁文件里的包找是谁带着它——
    包名和库文件名不是一回事（提供 libc++_shared.so 的包叫 libc++），锁文件按包之间的 Depends 记，范围只会大不会小。
    每个文件（包括 aapt2 自己）的 RUNPATH 都原地改成 `$ORIGIN`：安卓插件直接执行它，不设 LD_LIBRARY_PATH。
    """
    JNIBS.mkdir(parents=True, exist_ok=True)
    packages = {name: load_deb(name, info) for name, info in lock.items()}

    def provider(lib):
        for name, files in packages.items():
            if "/lib/" + lib in files:
                return name, files["/lib/" + lib]
        return None, None

    aapt2 = packages["aapt2"]["/bin/aapt2"]
    outputs, origin, pending = {"libaapt2.so": aapt2}, {"libaapt2.so": "aapt2"}, needed_libraries(aapt2)
    while pending:
        lib = pending.pop()
        if lib in SYSTEM_LIBS:
            continue
        out_name = RENAME.get(lib, lib)
        if out_name in outputs:
            continue
        package, data = provider(lib)
        if data is None:
            sys.exit(f"aapt2 依赖 {lib}，锁文件里的包都不带它（先 --update-lock）")
        outputs[out_name], origin[out_name] = data, package
        pending.extend(needed_libraries(data))

    # 改名后和系统库同名的（libz.so）不能带：带上了就会顶替系统的那个，App 的所有进程都会受影响。
    for out_name in [name for name in outputs if name in SYSTEM_LIBS]:
        del outputs[out_name]
    # 上一次生成留下的、这一次不再需要的文件清掉，免得库里越积越多。
    for stale in list(JNIBS.glob("libabsl_*.so")) + [JNIBS / n for n in ("libaapt2.so", "libzcxx.so", "libexpat.so", "libfmt.so", "libpng16.so", "libprotobuf.so", "libutf8_validity.so", "libz.so")]:
        if stale.exists():
            stale.unlink()

    total = 0
    for out_name in sorted(outputs):
        data, changed = patch_needed(outputs[out_name])
        # 库搜索路径改成「跟着自己所在的目录找」：Gradle 直接调 aapt2，没人替它设环境变量（见文件头）。
        data, runpath = patch_runpath(data)
        changed += runpath
        target = JNIBS / out_name
        target.write_bytes(data)
        os.chmod(target, 0o755)
        total += len(data)
        print(f"  {out_name:40s} {len(data) // 1024:6d} KB  来自 {origin[out_name]}  {' '.join(changed)}")
    # 检查：剩下的依赖要么在同目录里，要么是系统自带的。
    for out_name in outputs:
        for lib in needed_libraries((JNIBS / out_name).read_bytes()):
            if lib not in SYSTEM_LIBS and not (JNIBS / lib).exists():
                sys.exit(f"{out_name} 依赖 {lib}，但包里没有它")
    print(f"  共 {len(outputs)} 个文件，{total / 1e6:.1f} MB")
    return origin


def build_protoc_include(lock):
    """标准 .proto 库（google/protobuf/*.proto）→ engine/out/protoc-include.zip + .sha256。

    和 Go 的标准库源包（go.zip）一样作为 assets 打进 APK，App 首次启动时解到 files/protoc/<版本>/（ProtocInclude.kt）。
    固定时间戳的确定性 zip：同样的内容每次得到同样的包，版本目录名（sha256 前 16 位）不会因为重新打包而变。
    """
    if "libprotobuf" not in lock:
        sys.exit("锁文件里没有 libprotobuf：标准 .proto 库从这里取")
    files = load_deb("libprotobuf", lock["libprotobuf"])
    entries = []
    for path, data in files.items():
        key = path if path.startswith("/") else "/" + path
        marker = "/include/google/protobuf/"
        if marker in key and key.endswith(".proto"):
            entries.append(("google/protobuf/" + key.split(marker, 1)[1], data))
    if len(entries) != 20:
        sys.exit(f"libprotobuf 包里应当正好有 20 个标准 .proto，现在是 {len(entries)} 个（换了新版本？先核对再改这里）")
    ENGINE_OUT.mkdir(parents=True, exist_ok=True)
    out = ENGINE_OUT / "protoc-include.zip"
    zip_deterministic(out, entries)
    digest = sha256(out.read_bytes())
    (ENGINE_OUT / "protoc-include.sha256").write_text(digest + "\n")
    print(f"  标准 .proto → engine/out/protoc-include.zip：{len(entries)} 个文件，{out.stat().st_size // 1024} KB，sha256 {digest[:16]}…")


# ── jar ─────────────────────────────────────────────────────────────────────

def zip_deterministic(out, entries):
    """entries: [(包内路径, 字节)]。固定时间戳、排序，同样的内容每次得到同样的 jar。"""
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, data in sorted(entries):
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            # 自己构造的条目默认是不压缩的，要显式写上（否则 dex 几乎原样存进 jar）。
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)


def tool(name):
    from_env = os.environ.get(f"ZCODE_{name.upper()}")
    if from_env:
        return from_env
    found = subprocess.run(["which", name], capture_output=True, text=True).stdout.strip()
    if not found:
        sys.exit(f"找不到 {name}：这一步要在电脑上做（JDK 和安卓 SDK）")
    return found


def dex_with_d8(d8_jar, android_jar, source, work):
    """用 build-tools 里的 d8.jar 把一个 jar 转成 dex，返回 [(classesN.dex, 字节)]。"""
    out = work / source.stem
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [tool("java"), "-cp", str(d8_jar), "com.android.tools.r8.D8", "--min-api", "29", "--lib", str(android_jar), "--output", str(out), str(source)],
        check=True,
    )
    return sorted((p.name, p.read_bytes()) for p in out.glob("classes*.dex"))


def build_jars(lock, build_tools_dir, android_jar, work):
    jars = TOOLS / "jars"
    jars.mkdir(parents=True, exist_ok=True)
    sources = []

    # ECJ 和 LambdaMetafactory 占位类 1.6.0 退役：编 Java 改用项目级 JDK（A75），安装包里不再带它们。
    for name, main in (("d8", "d8.jar"), ("apksigner", "apksigner.jar")):
        origin = build_tools_dir / "lib" / f"{name}.jar"
        if not origin.exists():
            sys.exit(f"找不到 {origin}")
        zip_deterministic(jars / main, dex_with_d8(build_tools_dir / "lib" / "d8.jar", android_jar, origin, work))
        sources.append(f"{main:16s} 安卓 SDK build-tools {build_tools_dir.name} 里的 {name}.jar，用 d8 自己转成了 dex（BSD-3-Clause / Apache-2.0）")
    if "protobuf" in lock:
        sources.append(
            f"protoc-include.zip  Termux 软件源 protobuf {lock['protobuf']['version']}（BSD-3-Clause）的 libprotobuf 包里的"
            " 20 个标准 .proto（google/protobuf/*.proto），确定性 zip（assets/protoc-include.zip）"
        )

    (jars / "android.jar").write_bytes(android_jar.read_bytes())
    sources.append(f"android.jar       安卓 SDK platforms/android-{android_jar.parent.name.replace('android-', '')} 的 android.jar（安卓 SDK 许可）")

    # 安卓 SDK 骨架要的两个「真的」小文件（1.6.5）：拼骨架时由 project-deps.mjs 拷进项目。
    #   core-lambda-stubs.jar：生成脱糖代码那一步会读，空文件会报错；build-tools 的每个版本目录都要一份。
    #   core-for-system-modules.jar：目标是 Java 9 以上的工程会读（1.4MB，用户定了随安装包带）。
    small = [
        (build_tools_dir / "core-lambda-stubs.jar", "core-lambda-stubs.jar", f"安卓 SDK build-tools {build_tools_dir.name} 的 core-lambda-stubs.jar（安卓 SDK 许可）"),
        (android_jar.parent / "core-for-system-modules.jar", "core-for-system-modules.jar", f"安卓 SDK {android_jar.parent.name} 的 core-for-system-modules.jar（安卓 SDK 许可）"),
    ]
    for origin, name, note in small:
        if not origin.exists():
            sys.exit(f"找不到 {origin}（安卓 SDK 里应该有；先用 sdkmanager 装上）")
        data = origin.read_bytes()
        # 这两个是真 jar（zip），不是空文件：空文件在 Gradle 的脱糖那一步会报错。
        if not zipfile.is_zipfile(io.BytesIO(data)):
            sys.exit(f"{origin} 不像 jar（不是 zip）")
        (TOOLS / name).write_bytes(data)
        sources.append(f"{name:28s} {note}")

    lines = []
    for jar in sorted(jars.glob("*.jar")):
        lines.append(f"{sha256(jar.read_bytes())}  jars/{jar.name}")
    for name in sorted(name for _origin, name, _note in small):
        lines.append(f"{sha256((TOOLS / name).read_bytes())}  {name}")
    MANIFEST.write_text("\n".join(lines) + "\n")
    (TOOLS / "SOURCES.txt").write_text(
        "在手机上编安卓 App 的工具包里都有什么、从哪来（由 tools/fetch-build-tools.py 生成）：\n\n"
        + "\n".join(sources) + "\n\nTermux 软件源的包（版本和校验值见 termux.lock.json）：\n"
        + "\n".join(f"  {name} {info['version']}" for name, info in lock.items()) + "\n"
    )
    for jar in sorted(jars.glob("*.jar")):
        print(f"  jars/{jar.name:22s} {jar.stat().st_size // 1024:7d} KB")
    for _origin, name, _note in small:
        print(f"  {name:28s} {(TOOLS / name).stat().st_size // 1024:7d} KB")


def refresh_jni_manifest():
    lines = [f"{sha256(p.read_bytes())}  {p.name}" for p in sorted(JNIBS.glob("*.so"))]
    (JNIBS.parent / "SHA256SUMS.txt").write_text("\n".join(lines) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--update-lock", action="store_true", help="先按软件源现在的版本重写锁文件")
    parser.add_argument("--sdk", default=os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or str(Path.home() / "Library/Android/sdk"))
    parser.add_argument("--api", default="35", help="android.jar 用哪个 API 等级（默认 35）")
    args = parser.parse_args()
    TOOLS.mkdir(parents=True, exist_ok=True)
    if args.update_lock:
        lock = write_lock(read_index())
    else:
        if not LOCK.exists():
            sys.exit(f"没有锁文件 {LOCK}：先跑一次 --update-lock")
        # C 工具链和动态 bash 要的包是 1.5.8 加的：旧锁文件里没有，这里补上（不动别的包的版本）。
        lock = extend_lock(read_index(), EXTRA_PACKAGES)
    print("aapt2 和它的共享库 → android/prebuilts/jniLibs/arm64-v8a/")
    build_aapt2(lock)
    # aapt2 那一步开头会把所有 libabsl_*.so 当旧文件删掉、再按它自己的需要重写；protoc 依赖的 libabsl_log_initialize.so
    # 只有命令行工具要、aapt2 不要，所以命令行工具必须放在 aapt2 之后（放前面会被它悄悄删掉，而且不报错）。
    print("命令行工具 → android/prebuilts/jniLibs/arm64-v8a/")
    build_programs(lock)
    build_ctoolchain(lock)
    refresh_jni_manifest()
    print("标准 .proto 库 → engine/out/protoc-include.zip")
    build_protoc_include(lock)
    print("jar → android/prebuilts/build-tools/jars/")
    sdk = Path(args.sdk)
    candidates = sorted(sdk.glob("build-tools/*/lib/d8.jar"), key=lambda p: tuple(int(x) if x.isdigit() else 0 for x in p.parts[-3].split(".")))
    if not candidates:
        sys.exit(f"{sdk} 里找不到 build-tools/*/lib/d8.jar")
    build_tools = candidates[-1].parent.parent
    build_jars(lock, build_tools, sdk / "platforms" / f"android-{args.api}" / "android.jar", CACHE / "work")
    print("完成。")


if __name__ == "__main__":
    main()
