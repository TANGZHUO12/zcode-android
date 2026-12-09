#!/usr/bin/env python3
# 把交叉编好、已在真机验证过的 GCC 16.2.0 接进安装包（1.6.0；用户 2026-12-09 定：GCC 进安装包）。
#
# 输入是 ~/.zcode-android/gcc-build 的产物（怎么编出来的见那边的 REPORT.md，真机探针见 gcc-probe/REPORT.md）：
#   --dist  gcc-build/dist/gcc-aarch64-linux-android（169 MB，2542 个文件，硬链接已展开的版本在探针目录里）
#   --crt   gcc-build/work/install-c（未 strip 的 crt 对象在这里；dist 里的被 package.sh 的 --strip-all 剥坏了）
#
# 产出两处：
#   android/prebuilts/jniLibs/arm64-v8a/   要执行的程序，全部改名成 lib*.so（安卓只让执行安装包库目录里的程序）：
#                                            gcc→libzcgcc.so、g++→libzcgpp.so、cc1→libzccc1.so、cc1plus→libzccc1plus.so、
#                                            collect2→libzccollect2.so、as→libzcas.so、ld→libzcld.so、nm→libzcnm.so、
#                                            strip→libzcstrip.so、objcopy→libzcobjcopy.so；
#                                            GCC 自带的 binutils ar/ranlib 改名 libzcgccar.so / libzcgccranlib.so（PATH 上叫 gcc-ar /
#                                            gcc-ranlib，不覆盖 1.5.8 的 ar / ranlib —— 那是 TinyCC 工程里自己写的 libzcar.so）；
#                                            运行库 libestdc++.so、libegcc.so 保持原名（zc-run 跑动态链接的 C++ 产物时要能找到它们）。
#   android/app/src/main/assets/gcc/
#     gcc-runtime.tar.xz   其余的数据树：lib/gcc/**、aarch64-linux-android/include/c++/**、sysroot/**。解到 files/gcc/<版本>/。
#                          无硬链接、无符号链接（硬链接在 App 身份下会被 SELinux 拒绝，真机探针 §3.1），
#                          固定 mtime / uid / gid / 顺序，同样的输入每次 sha256 一致。
#     gcc-version.txt      第一行是 gcc-runtime.tar.xz 的 sha256（App 取前 16 位当目录名），后面几行是说明。
#     SOURCES.txt          来源、crt 替换清单、每个产物的校验值。
#
#   python3 -I tools/pack-gcc-toolchain.py                 打包（默认用上面那两个输入目录）
#   python3 -I tools/pack-gcc-toolchain.py --check         只核对仓库里的产物，不读 dist
#
# 两个必须知道的打包细节（都来自真机探针 REPORT.md）：
#   1. tar 包里不能有硬链接：App 在 app_data_file 上建硬链接被 SELinux 拒绝，解压直接失败。本脚本把每个路径都写成
#      独立文件（顺带把 dist 里唯一一个符号链接 libatomic_asneeded.a 也展开成普通文件），--check 会核对包里没有链接条目。
#   2. crt 必须是未 strip 的：dist 里的 crt*.o 被 --strip-all 剥空了符号表，-static-libstdc++ 会报
#      undefined reference to '__dso_handle'。本脚本用 work/install-c 里的 12 个对象覆盖，--check 核对它们还有符号表、
#      crtbegin* 里有 __dso_handle。
#
# 可执行文件不能放进数据目录：App 不能 exec 自己数据目录里的文件。所以 bin/、libexec/、aarch64-linux-android/bin/ 不进
# 数据包（它们和 jniLibs 里的是同一批程序）；GCC 驱动靠 realpath(argv[0]) 推前缀，推到安装库目录，数据树的位置就靠
# gcc-tools.mjs 里那 5 个 -B / --sysroot / -isystem 显式给（探针 §7.2 验证过）。
import argparse
import hashlib
import io
import lzma
import os
import shutil
import struct
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JNI = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
ASSETS = ROOT / "android" / "app" / "src" / "main" / "assets" / "gcc"
TAR = ASSETS / "gcc-runtime.tar.xz"
VERSION_FILE = ASSETS / "gcc-version.txt"
SOURCES = ASSETS / "SOURCES.txt"

DEFAULT_DIST = Path.home() / ".zcode-android" / "gcc-build" / "dist" / "gcc-aarch64-linux-android"
DEFAULT_CRT = Path.home() / ".zcode-android" / "gcc-build" / "work" / "install-c"
MIN_PAGE = 0x4000
MTIME = 1767225600  # 2026-01-01T00:00:00Z：固定的时间戳（打包可重复）

# 要执行的程序：dist 里的位置 → 安装库目录里的名字 → files/bin 里的命令名。
EXECUTABLES = [
    ("bin/gcc", "libzcgcc.so", "gcc"),
    ("bin/g++", "libzcgpp.so", "g++"),
    ("libexec/gcc/aarch64-linux-android/16/cc1", "libzccc1.so", "cc1"),
    ("libexec/gcc/aarch64-linux-android/16/cc1plus", "libzccc1plus.so", "cc1plus"),
    ("libexec/gcc/aarch64-linux-android/16/collect2", "libzccollect2.so", "collect2"),
    ("aarch64-linux-android/bin/as", "libzcas.so", "as"),
    ("aarch64-linux-android/bin/ld", "libzcld.so", "ld"),
    ("aarch64-linux-android/bin/nm", "libzcnm.so", "nm"),
    ("aarch64-linux-android/bin/strip", "libzcstrip.so", "strip"),
    ("aarch64-linux-android/bin/objcopy", "libzcobjcopy.so", "objcopy"),
    # GCC 自带的 binutils ar / ranlib：PATH 上的名字是 gcc-ar / gcc-ranlib，不覆盖 TinyCC 工程的 ar / ranlib。
    ("aarch64-linux-android/bin/ar", "libzcgccar.so", "gcc-ar"),
    ("aarch64-linux-android/bin/ranlib", "libzcgccranlib.so", "gcc-ranlib"),
]
# 运行期真正要用的 C++ 运行库（从 sysroot/lib64 抄一份到安装库目录，供 zc-run 跑动态链接的 C++ 产物）。
RUNTIME_LIBS = [("sysroot/lib64/libestdc++.so", "libestdc++.so"), ("sysroot/lib64/libegcc.so", "libegcc.so")]
# 进数据包的目录（相对 dist 根）。bin/、libexec/、aarch64-linux-android/bin/、share/ 不进。
DATA_DIRS = [
    "lib/gcc",
    "aarch64-linux-android/include",
    "sysroot/include",
    "sysroot/lib",
    "sysroot/lib64",
]
# dist 里被 strip 坏的 crt：两个位置各 6 个，一共 12 个。换成 install-c 里的未 strip 版本。
CRT_FILES = [
    "sysroot/lib/crtbegin_so.o",
    "sysroot/lib/crtend_so.o",
    "sysroot/lib/crtbegin_dynamic.o",
    "sysroot/lib/crtbegin_static.o",
    "sysroot/lib/crtend_android.o",
    "sysroot/lib/crt_pad_segment.o",
    "lib/gcc/aarch64-linux-android/16/crtbegin.o",
    "lib/gcc/aarch64-linux-android/16/crtbeginS.o",
    "lib/gcc/aarch64-linux-android/16/crtbeginT.o",
    "lib/gcc/aarch64-linux-android/16/crtend.o",
    "lib/gcc/aarch64-linux-android/16/crtendS.o",
    "lib/gcc/aarch64-linux-android/16/crtfastmath.o",
]
# 这 6 个里有 __dso_handle（另外 6 个是 end / pad / fastmath，没有它）；--check 据此判断有没有被 strip 坏。
CRT_WITH_DSO = {
    "sysroot/lib/crtbegin_so.o",
    "sysroot/lib/crtbegin_dynamic.o",
    "sysroot/lib/crtbegin_static.o",
    "lib/gcc/aarch64-linux-android/16/crtbegin.o",
    "lib/gcc/aarch64-linux-android/16/crtbeginS.o",
    "lib/gcc/aarch64-linux-android/16/crtbeginT.o",
}
# 数据包里必须有这些东西，否则 gcc --version 写完了也编不了 hello。
REQUIRED_DATA = [
    "lib/gcc/aarch64-linux-android/16/libgcc.a",
    "lib/gcc/aarch64-linux-android/16/libgcc_eh.a",
    "lib/gcc/aarch64-linux-android/16/include/stddef.h",
    "aarch64-linux-android/include/c++/16/iostream",
    "aarch64-linux-android/include/c++/16/aarch64-linux-android/bits/c++config.h",
    "sysroot/include/stdio.h",
    "sysroot/lib/libc.so",
    "sysroot/lib/libm.so",
    "sysroot/lib/libdl.so",
    "sysroot/lib/libandroid-stb.a",
    "sysroot/lib64/libestdc++.a",
    "sysroot/lib64/libestdc++.so",
    "sysroot/lib64/libegcc.so",
    "sysroot/lib64/libsupc++.a",
] + CRT_FILES
SYSTEM_LIBS = {"libc.so", "libm.so", "libdl.so"}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    return sha256(Path(path).read_bytes())


def log(text):
    print(text, flush=True)


# ── ELF 的几条硬要求 ─────────────────────────────────────────────────────────

def elf_programs(data):
    """程序头：[(p_type, p_offset, p_filesz, p_align)]。"""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit("不是 64 位小端 ELF")
    phoff = struct.unpack_from("<Q", data, 0x20)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    return [struct.unpack_from("<IIQQQQQQ", data, phoff + i * phentsize) for i in range(phnum)]


def section_types(data):
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    return {struct.unpack_from("<I", data, shoff + i * shentsize + 4)[0] for i in range(shnum)}


def elf_check(path, executable):
    """AArch64、16KB 对齐、PIE（可执行的要有系统加载器）、只依赖系统库、没有 Termux 路径。"""
    name = Path(path).name
    data = Path(path).read_bytes()
    if struct.unpack_from("<H", data, 18)[0] != 183:
        raise SystemExit(f"{name} 不是 AArch64")
    e_type = struct.unpack_from("<H", data, 16)[0]
    if e_type != 3:
        raise SystemExit(f"{name} 不是 PIE / 共享库（ELF 类型 {e_type}）")
    programs = elf_programs(data)
    aligns = [p[7] for p in programs if p[0] == 1]
    if not aligns or min(aligns) < MIN_PAGE:
        raise SystemExit(f"{name} 的载入段对齐不到 16KB（{min(aligns) if aligns else 0:#x}）")
    interp = None
    for program in programs:
        if program[0] == 3:  # PT_INTERP：p_offset 是第 3 项、p_filesz 是第 6 项
            interp = data[program[2]:program[2] + program[5]].rstrip(b"\0").decode()
    if executable and interp != "/system/bin/linker64":
        raise SystemExit(f"{name} 的加载器是 {interp!r}，不是 /system/bin/linker64")
    if b"com.termux" in data:
        raise SystemExit(f"{name} 里有 Termux 路径（这台手机上不存在）")
    if executable:
        needed = elf_needed(data)
        extra = needed - SYSTEM_LIBS
        if extra:
            raise SystemExit(f"{name} 还依赖 {sorted(extra)}：安装库目录里没有，手机上起不来")
    return data


def elf_needed(data):
    """DT_NEEDED 里的库名。"""
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = []
    for i in range(shnum):
        off = shoff + i * shentsize
        sections.append({
            "type": struct.unpack_from("<I", data, off + 4)[0],
            "offset": struct.unpack_from("<Q", data, off + 0x18)[0],
            "size": struct.unpack_from("<Q", data, off + 0x20)[0],
            "link": struct.unpack_from("<I", data, off + 0x28)[0],
        })
    dynamic = next((s for s in sections if s["type"] == 6), None)
    if not dynamic:
        return set()
    strtab = sections[dynamic["link"]]
    names = set()
    for off in range(dynamic["offset"], dynamic["offset"] + dynamic["size"], 16):
        tag = struct.unpack_from("<q", data, off)[0]
        if tag == 0:
            break
        if tag == 1:  # DT_NEEDED
            value = struct.unpack_from("<Q", data, off + 8)[0]
            start = strtab["offset"] + value
            names.add(data[start:data.index(0, start)].decode())
    return names


def check_crt(name, data):
    """未 strip 的目标文件：有符号表；crtbegin* 里有 __dso_handle。"""
    if 2 not in section_types(data):
        raise SystemExit(f"{name} 没有符号表：被 strip 过，-static-libstdc++ 会链接失败")
    if name in CRT_WITH_DSO and b"__dso_handle" not in data:
        raise SystemExit(f"{name} 里没有 __dso_handle：被 strip 坏了")


# ── 数据包 ───────────────────────────────────────────────────────────────────

def collect(entries, base, keep, dist):
    """把一个目录下的普通文件收进 [entries]（arcname 相对 [dist]）。链接一律展开成普通文件。"""
    for root, dirs, files in os.walk(base):
        dirs.sort()
        rel_root = Path(root).relative_to(dist)
        rel_name = rel_root.as_posix()
        if rel_name not in ("", "."):
            entries.append({"name": rel_name + "/", "dir": True, "data": None})
        for name in sorted(files):
            path = Path(root) / name
            if not path.exists():
                raise SystemExit(f"{path} 是死链")
            arcname = (rel_root / name).as_posix()
            entries.append({"name": arcname, "dir": False, "data": path.read_bytes()})


def build_entries(dist, crt):
    entries = []
    for rel in DATA_DIRS:
        base = dist / rel
        if not base.is_dir():
            raise SystemExit(f"缺少数据目录 {base}")
        collect(entries, base, rel, dist)
    # 换 crt：用 install-c 里未 strip 的版本覆盖。同一个相对路径在两个树里都存在。
    by_name = {entry["name"]: entry for entry in entries}
    for rel in CRT_FILES:
        source = crt / rel
        if not source.is_file():
            raise SystemExit(f"缺少未 strip 的 crt：{source}")
        data = source.read_bytes()
        check_crt(rel, data)
        target = by_name.get(rel)
        if target is None:
            raise SystemExit(f"数据树里没有 {rel}，没法换 crt")
        target["data"] = data
    log(f"数据树：{sum(1 for e in entries if not e['dir'])} 个文件（crt 已换成未 strip 的 {len(CRT_FILES)} 个）")
    return entries


def pack(entries):
    """确定性的 tar.xz：固定 mtime / uid / gid / 权限，按名字排序。

    用 PAX 格式：它和真机探针里那个能解开的 gz 是同一种（gcc-probe/make-tar.py 用的 PAX_FORMAT），
    长文件名（C++ 的 pb_ds 头有 121 字符的）不靠 GNU 的 @LongLink 私有写法。
    """
    entries = sorted(entries, key=lambda entry: entry["name"])
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for entry in entries:
            info = tarfile.TarInfo(entry["name"])
            info.mtime = MTIME
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            if entry["dir"]:
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                tar.addfile(info)
            else:
                info.type = tarfile.REGTYPE
                info.mode = 0o644
                info.size = len(entry["data"])
                tar.addfile(info, io.BytesIO(entry["data"]))
    data = raw.getvalue()
    # xz -9e（preset 9 + PRESET_EXTREME）。App 里用 files/bin/xz -dc 解。
    return lzma.compress(data, format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64, preset=9 | lzma.PRESET_EXTREME)


def write_sources(dist, crt, packed_sha, count):
    lines = [
        "GCC 工具链（为安卓编）——来源和校验值。由 tools/pack-gcc-toolchain.py 生成，不要手改。",
        "",
        "GCC 16.2.0（https://gcc.gnu.org/），target = aarch64-linux-android，C/C++（没有 Fortran/Go/D，没有 LTO/OpenMP/sanitizer）。",
        f"构建机上的产物：{dist}（怎么编出来的见 ~/.zcode-android/gcc-build/REPORT.md）",
        f"真机验证：~/.zcode-android/gcc-probe/REPORT.md（普通 App 身份下 gcc/g++/as/ld 都能 fork+exec，编出来的 .so 能被 zc-run 跑）。",
        "",
        "输入：",
        f"  {dist}",
        f"  {crt}（只取未 strip 的 crt 对象）",
        "",
        "crt 替换（dist 里的被 --strip-all 剥坏了，这 12 个换成 install-c 里未 strip 的）：",
    ]
    for rel in CRT_FILES:
        lines.append(f"  {file_sha256(crt / rel)}  {rel}")
    lines += ["", "产出："]
    for _, lib, _ in EXECUTABLES:
        lines.append(f"  {file_sha256(JNI / lib)}  jniLibs/arm64-v8a/{lib}")
    for _, lib in RUNTIME_LIBS:
        lines.append(f"  {file_sha256(JNI / lib)}  jniLibs/arm64-v8a/{lib}")
    lines.append(f"  {packed_sha}  assets/gcc/gcc-runtime.tar.xz")
    lines += [
        "",
        f"  gcc-runtime.tar.xz 共 {count} 个文件（解压约 45 MB）：lib/gcc/**、aarch64-linux-android/include/c++/**、sysroot/**。",
        "",
        "说明：",
        "  - gcc / g++ 是驱动，按被叫的名字决定前端；它们是两个不同的文件（inode 不同），各放了一份。",
        "  - as / ld / nm / strip / objcopy / ar / ranlib 是 binutils 2.47（ld 打了 Android relr / pack-dyn-relocs 补丁）。",
        "  - ar / ranlib：binutils 的这两个以 gcc-ar / gcc-ranlib 的名字接在 PATH 上；ar / ranlib 这两个名字还是 1.5.8 的",
        "    TinyCC 工程（libzcar.so）。Makefile 里的 `ar rcs` 用后者，GNU 归档的行为要一样的用 gcc-ar。",
        "  - bin/、libexec/、aarch64-linux-android/bin/、share/ 不进数据包：可执行文件在安装库目录（App 不能 exec 数据目录里的文件），",
        "    share/gcc-16 是 gdb 的 pretty-printer，手机上不用。",
        "  - libestdc++.so / libegcc.so 在安装库目录里另有一份，给 zc-run 跑动态链接的 C++ 产物用；推荐 -static-libstdc++（不需要它们）。",
        "  - 数据包没有硬链接也没有符号链接（App 在 app_data_file 上建硬链接会被 SELinux 拒绝，见探针 §3.1），",
        "    mtime / uid / gid / 顺序都是固定的，同样的输入每次 sha256 一致。",
    ]
    SOURCES.write_text("\n".join(lines) + "\n", encoding="utf-8")


# ── 打包 / 核对 ──────────────────────────────────────────────────────────────

def install(dist, crt):
    if not dist.is_dir():
        raise SystemExit(f"找不到 dist：{dist}")
    if not crt.is_dir():
        raise SystemExit(f"找不到 install-c：{crt}")
    ASSETS.mkdir(parents=True, exist_ok=True)
    JNI.mkdir(parents=True, exist_ok=True)

    entries = build_entries(dist, crt)
    packed = pack(entries)
    digest = sha256(packed)
    log(f"gcc-runtime.tar.xz：{len(packed) / 1048576:.1f} MB  sha256 {digest[:16]}")
    TAR.write_bytes(packed)

    log("可执行文件 → jniLibs/…")
    for rel, lib, _ in EXECUTABLES:
        source = dist / rel
        if not source.is_file():
            raise SystemExit(f"缺少 {source}")
        elf_check(source, executable=True)
        target = JNI / lib
        shutil.copyfile(source, target)
        target.chmod(0o755)
    for rel, lib in RUNTIME_LIBS:
        source = dist / rel
        if not source.is_file():
            raise SystemExit(f"缺少 {source}")
        elf_check(source, executable=False)
        target = JNI / lib
        shutil.copyfile(source, target)
        target.chmod(0o755)
    for _, lib, _ in EXECUTABLES + [(None, l, None) for _, l in RUNTIME_LIBS]:
        log(f"  {lib}  {file_sha256(JNI / lib)[:16]}")

    # gcc 和 g++ 必须不是一个文件（驱动的行为按被叫的名字分，内容不同）。
    if file_sha256(JNI / "libzcgcc.so") == file_sha256(JNI / "libzcgpp.so"):
        raise SystemExit("libzcgcc.so 和 libzcgpp.so 内容一样：gcc / g++ 应该是两个不同的驱动")

    count = sum(1 for entry in entries if not entry["dir"])
    VERSION_FILE.write_text(
        "\n".join([
            digest,
            "gcc 16.2.0 (GCC)，target aarch64-linux-android，C/C++",
            "首行是 gcc-runtime.tar.xz 的 sha256（App 用前 16 位当 files/gcc/<版本>/ 的目录名）。",
            "生成：tools/pack-gcc-toolchain.py；来源和 crt 替换清单见 SOURCES.txt。",
        ]) + "\n",
        encoding="utf-8",
    )
    write_sources(dist, crt, digest, count)
    total = sum((JNI / lib).stat().st_size for _, lib, _ in EXECUTABLES) + sum((JNI / lib).stat().st_size for _, lib in RUNTIME_LIBS)
    log(f"完成：安装库 {total / 1048576:.1f} MB，数据包 {len(packed) / 1048576:.1f} MB（{count} 个文件）")
    log("再跑 python3 -I tools/pack-gcc-toolchain.py --check，以及 node tools/test-gcc-tools.mjs / test-command-tools.cjs")


def check():
    if not TAR.exists() or not VERSION_FILE.exists() or not SOURCES.exists():
        raise SystemExit("缺少 assets/gcc 下的产物（先跑 python3 -I tools/pack-gcc-toolchain.py）")
    recorded = VERSION_FILE.read_text(encoding="utf-8").splitlines()[0].strip()
    digest = file_sha256(TAR)
    if digest != recorded:
        raise SystemExit(f"gcc-runtime.tar.xz 的 sha256 和 gcc-version.txt 对不上（{digest[:16]} != {recorded[:16]}）")

    # SOURCES.txt 里记的每个校验值都要对得上。
    recorded_files = {}
    for line in SOURCES.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) == 2 and len(parts[0]) == 64:
            recorded_files[parts[1]] = parts[0]
    for rel in [f"jniLibs/arm64-v8a/{lib}" for _, lib, _ in EXECUTABLES] + [f"jniLibs/arm64-v8a/{lib}" for _, lib in RUNTIME_LIBS]:
        if rel not in recorded_files:
            raise SystemExit(f"SOURCES.txt 里没有记 {rel}")
        path = ROOT / "android" / "prebuilts" / rel
        if not path.exists():
            raise SystemExit(f"缺少 {path}")
        if file_sha256(path) != recorded_files[rel]:
            raise SystemExit(f"{rel} 和 SOURCES.txt 里记的校验值对不上")
    if recorded_files.get("assets/gcc/gcc-runtime.tar.xz") != digest:
        raise SystemExit("SOURCES.txt 里记的 gcc-runtime.tar.xz 校验值和实际对不上")

    # 安装库目录：AArch64、16KB 对齐、PIE + 系统加载器、只依赖系统库。
    for rel, lib, _ in EXECUTABLES:
        elf_check(JNI / lib, executable=True)
    for _, lib in RUNTIME_LIBS:
        elf_check(JNI / lib, executable=False)
    if file_sha256(JNI / "libzcgcc.so") == file_sha256(JNI / "libzcgpp.so"):
        raise SystemExit("libzcgcc.so 和 libzcgpp.so 内容一样")

    # 数据包：没有链接，必要文件都在，crt 未 strip。
    members = {}
    with tarfile.open(TAR, "r:xz") as tar:
        for member in tar.getmembers():
            if member.islnk() or member.issym():
                raise SystemExit(f"gcc-runtime.tar.xz 里有链接条目：{member.name}（SELinux 会拒绝解压）")
            if member.name.startswith(("bin/", "libexec/", "share/", "aarch64-linux-android/bin/")):
                raise SystemExit(f"gcc-runtime.tar.xz 里混进了不该带的：{member.name}")
            members[member.name] = member
        for rel in REQUIRED_DATA:
            if rel not in members or not members[rel].isfile():
                raise SystemExit(f"gcc-runtime.tar.xz 里缺少 {rel}")
        for rel in CRT_FILES:
            data = tar.extractfile(members[rel]).read()
            check_crt(rel, data)
    files = sum(1 for member in members.values() if member.isfile())
    log(f"ok：12 个程序 + 2 个运行库在安装库目录里（AArch64、16KB 对齐、只依赖系统库），"
        f"数据包 {TAR.stat().st_size / 1048576:.1f} MB、{files} 个文件、无链接、crt 是未 strip 的 {len(CRT_FILES)} 个")


def main():
    parser = argparse.ArgumentParser(description="把 GCC 16.2.0 接进安卓安装包")
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST, help="交叉编出来的工具链目录")
    parser.add_argument("--crt", type=Path, default=DEFAULT_CRT, help="未 strip 的 crt 所在的 install-c 目录")
    parser.add_argument("--check", action="store_true", help="只核对仓库里的产物，不读 dist")
    args = parser.parse_args()
    check() if args.check else install(args.dist, args.crt)


if __name__ == "__main__":
    main()
