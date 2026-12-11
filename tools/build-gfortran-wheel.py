#!/usr/bin/env python3
# libgfortran 的 16KB 版：从 GCC 4.9.4 源码编出 openblas 需要的那几个函数，做成和 Chaquopy 同结构的 wheel。
#
#   python3 -I tools/build-gfortran-wheel.py --check              核对仓库里的 wheel（出包前自动跑）
#   python3 -I tools/build-gfortran-wheel.py --rebuild            重新编一份（下载 GCC 4.9.4 源码 → 编 → 出 wheel）
#   python3 -I tools/build-gfortran-wheel.py --from-so <文件>     从编好的 .so 生成 wheel（调试用）
#
# 为什么要有这个库（2026-12-12 查实，指令级证据）：
#   numpy / pandas / matplotlib 都靠 openblas，openblas 依赖 libgfortran。Chaquopy 给的 libgfortran（GCC 4.9 编译，
#   仓库里只有 4.9 这一个版本）的 GNU_RELRO 段结尾在 0x183000，不在 16KB 页边界上。安卓的加载器把 RELRO「碰到的每一页」
#   都设成只读（bionic 的 linker_phdr.cpp），16KB 页上这一页是 [0x180000, 0x184000)，而 .data 正好从 0x183000 开始：
#   库一加载、构造函数往 .data 写第一个变量就 SIGSEGV，整个 Python 子进程被反复带走。
#   1.6.5 先用过「把 RELRO 段头改成 PT_NULL」的 4 字节补丁；本脚本是从源码重编的正式做法（用户 2026-12-12 定）。
#
# 为什么是「简化版」：整个 App 里只有 openblas 用到 libgfortran，而且只要 11 个符号——
#   GFORTRAN_1.0：_gfortran_etime、_gfortran_concat_string、_gfortran_compare_string
#   GFORTRAN_C99_1.0：cabs、cabsf、cexp、cexpf、csin、csinf、csqrt、csqrtf（openblas 的复数运算走它们；
#   只给前 3 个的话，openblas 一 dlopen 就报 cannot locate symbol "cabsf"）
# 所以只编 GCC 4.9.4 的 intrinsics/etime.c、intrinsics/string_intrinsics.c、intrinsics/c99_functions.c，
# 加一个 runtime_error 的替身（etime 的错误路径用；真的那一份会把 I/O 和 backtrace 全拖进来）。
# 不需要 Fortran 编译器：libgfortran 本身是 C 写的。
#
# 16KB 对齐的关键：链接时 **max-page-size 和 common-page-size 都要给 16384**。只给前者时 LLD 只把 .relro_padding
# 补到 4KB 边界（实测 RELRO 结尾 0x9000，不在 16KB 页边界上）；两个都给，才能补到 0xc000。
# 这个库经 --gc-sections 之后没有 .data / .bss，可写数据全在 RELRO 里——上游那个「构造函数写 .data 崩」的失败模式
# 在本库里不存在。
#
# 构建材料在 tools/gfortran/（手写的最小 config.h / kinds.h / gstdint.h、版本脚本、runtime_error 替身），
# 源码是 GCC 4.9.4（官方 tarball，下载后缓存到 ~/.zcode-android/deps-cache/gcc-4.9.4/）。
# 2026-12-12 在真 16KB 页的模拟器上动态验过：dlopen 本库、openblas 自动加载、三个函数和 8 个数学 shim 调用正确、
# cblas_sdot 算对。
import argparse
import base64
import hashlib
import io
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WHEELS = ROOT / "android" / "app" / "wheels"
MATERIALS = Path(__file__).resolve().parent / "gfortran"
WHEEL_NAME = "chaquopy_libgfortran-4.9-2-py3-none-android_21_arm64_v8a.whl"
TARGET = WHEELS / WHEEL_NAME
SO = "chaquopy/lib/libgfortran.so.3"
INFO = "chaquopy_libgfortran-4.9.dist-info/"
# 钉死的校验值：.so 和 wheel 都要对得上（--rebuild 之后把新的填进来）。
SO_SHA256 = "725aa53263f8938fc666b8124bde79af41e0634bbab47698ae2c091f4a088887"
SO_BYTES = 8288
WHEEL_SHA256 = "7dd58663d29e34d5f7eb0f11fe81ce215e17136a18574e2fe029a216fa6c8314"
# 上游 GCC 4.9.4 的源码包（镜像；官方 ftp 也能下）。
GCC_VERSION = "4.9.4"
GCC_URLS = [
    "https://mirrors.tuna.tsinghua.edu.cn/gnu/gcc/gcc-4.9.4/gcc-4.9.4.tar.bz2",
    "https://mirrors.aliyun.com/gnu/gcc/gcc-4.9.4/gcc-4.9.4.tar.bz2",
    "https://ftp.gnu.org/gnu/gcc/gcc-4.9.4/gcc-4.9.4.tar.bz2",
]
GCC_CACHE = Path.home() / ".zcode-android" / "deps-cache" / f"gcc-{GCC_VERSION}"
# 源码里要编的三个文件，和导出的符号（给 --check 用）。
SOURCES = ["intrinsics/etime.c", "intrinsics/string_intrinsics.c", "intrinsics/c99_functions.c"]
EXPORTS = {
    "GFORTRAN_1.0": ["_gfortran_etime", "_gfortran_concat_string", "_gfortran_compare_string"],
    "GFORTRAN_C99_1.0": ["cabs", "cabsf", "cexp", "cexpf", "csin", "csinf", "csqrt", "csqrtf"],
}
NDK = Path(os.environ.get("ANDROID_NDK_HOME") or Path.home() / "Library" / "Android" / "sdk" / "ndk" / "27.2.12479018")
TOOLCHAIN = NDK / "toolchains" / "llvm" / "prebuilt" / "darwin-x86_64"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def record_hash(data):
    return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")


def segments(data):
    """ELF64 的程序头：[(类型, 文件偏移, 虚拟地址, 文件内长度, 内存内长度, 对齐)]。"""
    if len(data) < 64 or data[:5] != b"\x7fELF\x02" or data[5] != 1:
        raise SystemExit("不是 64 位小端的 ELF")
    phoff, = struct.unpack_from("<Q", data, 32)
    phentsize, phnum = struct.unpack_from("<HH", data, 54)
    found = []
    for index in range(phnum):
        at = phoff + index * phentsize
        kind, = struct.unpack_from("<I", data, at)
        offset, vaddr = struct.unpack_from("<QQ", data, at + 8)
        filesz, memsz = struct.unpack_from("<QQ", data, at + 32)
        align, = struct.unpack_from("<Q", data, at + 48)
        found.append((kind, offset, vaddr, filesz, memsz, align))
    return found


def readelf(*args):
    """跑 NDK 的 llvm-readelf，返回输出文本（找不到工具就返回空）。"""
    tool = TOOLCHAIN / "bin" / "llvm-readelf"
    if not tool.is_file():
        return ""
    done = subprocess.run([str(tool), *args], capture_output=True, text=True)
    return done.stdout if done.returncode == 0 else ""


def layout_problems(so_bytes):
    """16KB 页上能不能加载：三个 LOAD 段按 16KB 对齐、偏移和地址同余、RELRO 结尾在页边界上（或正好覆盖可写段）。"""
    problems = []
    page = 16384
    try:
        found = segments(so_bytes)
    except SystemExit as error:
        return [str(error)]
    loads = [item for item in found if item[0] == 1]
    if not loads:
        return ["没有 LOAD 段"]
    for _, offset, vaddr, _, _, align in loads:
        if align < page:
            problems.append(f"LOAD 段对齐 0x{align:x}，小于 0x{page:x}")
        if (vaddr - offset) % page:
            problems.append("段偏移和虚拟地址不是按 16KB 同余的")
    for kind, _, vaddr, _, memsz, _ in found:
        if kind != 0x6474E552:
            continue
        end = vaddr + memsz
        if end % page == 0:
            continue
        covers = any(vaddr == load[2] and end == load[2] + load[4] for load in loads)
        if not covers:
            problems.append(f"RELRO 结尾 0x{end:x} 不在 16KB 页边界上")
    return problems


def symbols_of(so_bytes):
    """从 .so 里读导出符号和它们的版本（用 NDK 的 llvm-readelf；没有工具时返回 None）。"""
    with tempfile.NamedTemporaryFile("wb", suffix=".so", delete=False) as handle:
        handle.write(so_bytes)
        path = handle.name
    try:
        dynamic = readelf("--dyn-syms", "-V", path)
    finally:
        os.remove(path)
    if not dynamic:
        return None
    exported = {}
    inside = False
    for line in dynamic.splitlines():
        text = line.strip()
        if text.startswith("Version definition section"):
            inside = False
        if text.startswith("Name: ") and text.endswith(("GFORTRAN_1.0", "GFORTRAN_C99_1.0")):
            inside = True
            current = text[6:]
            exported.setdefault(current, set())
            continue
        if inside and text.startswith("Name: "):
            inside = False
        if inside and text and text.split()[0].startswith("0x"):
            # 版本定义段里前几列是 Flags/Version/Index/Name
            parts = text.split()
            if len(parts) >= 4:
                exported[current].add(parts[3])
    if not exported:
        # 换一种读法：直接看 dyn-syms 的版本后缀（name@@GFORTRAN_1.0）
        for line in dynamic.splitlines():
            for version, names in EXPORTS.items():
                for name in names:
                    if f"{name}@@" in line or f"{name}@" in line:
                        exported.setdefault(version, set()).add(name)
    return exported


def build_wheel(so_path, output):
    """从编好的 .so 生成和 Chaquopy 同结构的 wheel（版本 4.9、构建号 2）。"""
    so_bytes = Path(so_path).read_bytes()
    license_bytes = (MATERIALS / "LICENSE.txt").read_bytes()
    metadata = f"Metadata-Version: 1.2\nName: chaquopy-libgfortran\nVersion: 4.9\nSummary: \nDownload-URL: \n".encode()
    wheel_file = (
        "Wheel-Version: 1.0\nRoot-Is-Purelib: false\nGenerator: build-wheel.py\nBuild: 2\n"
        "Tag: py3-none-android_21_arm64_v8a\n"
    ).encode()
    # 这一份是重编的，和上游不是同一份：按 GPL 的要求说明改动。
    notice = (
        "This wheel contains libgfortran.so.3 rebuilt from GCC 4.9.4 sources by 涂鸦zcode (ZCode for Android).\n"
        "It is a reduced build: only the symbols that libopenblas needs are provided, and the library is linked\n"
        "for 16 KB page-size Android devices (which the upstream 2020 build is not).\n"
        "Sources: https://ftp.gnu.org/gnu/gcc/gcc-4.9.4/\n"
        "Build script: tools/build-gfortran-wheel.py and tools/gfortran/ in the 涂鸦zcode repository.\n"
        "License: GPL-3.0 with the GCC Runtime Library Exception (see LICENSE.txt).\n"
    ).encode()
    entries = {
        SO: so_bytes,
        INFO + "LICENSE.txt": license_bytes,
        INFO + "METADATA": metadata,
        INFO + "WHEEL": wheel_file,
        INFO + "REBUILT.txt": notice,
    }
    record = []
    for name in [SO, INFO + "LICENSE.txt", INFO + "METADATA", INFO + "WHEEL", INFO + "REBUILT.txt"]:
        record.append(f"{name},{record_hash(entries[name])},{len(entries[name])}")
    record.append(f"{INFO}RECORD,,")
    entries[INFO + "RECORD"] = ("\n".join(record) + "\n").encode()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if name == SO else 0o644) << 16
            info.create_system = 3
            archive.writestr(info, data)
    return sha256(Path(output).read_bytes())


def inspect(path):
    """仓库里那个 wheel 对不对。返回问题清单（空的就是对的）。"""
    problems = []
    path = Path(path)
    if not path.is_file():
        return [f"仓库里没有 {path}"]
    raw = path.read_bytes()
    digest = sha256(raw)
    if digest != WHEEL_SHA256:
        # 哈希不对就不用往下看了：坏文件解压时可能抛各种异常，报「哈希不对」已经足够让人重编。
        return [f"wheel 的 sha256 不对：记录的是 {WHEEL_SHA256}，实际 {digest}"]
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            if archive.testzip() is not None:
                problems.append("zip 里有损坏的条目")
            files = {name: archive.read(name) for name in archive.namelist()}
    except (zipfile.BadZipFile, KeyError, OSError, RuntimeError, ValueError) as error:
        return problems + [f"打不开这个 wheel：{type(error).__name__}: {error}"]
    so_bytes = files.get(SO)
    if so_bytes is None:
        return problems + [f"wheel 里没有 {SO}"]
    if sha256(so_bytes) != SO_SHA256:
        problems.append(f".so 的 sha256 不对：记录的是 {SO_SHA256}，实际 {sha256(so_bytes)}")
    if len(so_bytes) != SO_BYTES:
        problems.append(f".so 的大小不对：{len(so_bytes)} 字节，应当 {SO_BYTES}")
    problems.extend(layout_problems(so_bytes))
    exported = symbols_of(so_bytes)
    if exported is None:
        problems.append("没有 llvm-readelf 可用，符号没法核对（装了 NDK 27.2 再跑）")
    else:
        for version, names in EXPORTS.items():
            missing = sorted(set(names) - exported.get(version, set()))
            if missing:
                problems.append(f"缺少 {version} 的符号：{', '.join(missing)}")
    if INFO + "REBUILT.txt" not in files:
        problems.append("缺少 REBUILT.txt（重编的说明，GPL 要求）")
    wheel_text = files.get(INFO + "WHEEL", b"").decode("utf-8", "replace")
    if "Build: 2" not in wheel_text:
        problems.append("WHEEL 文件里的构建号不是 2")
    return problems


def fetch_sources(log):
    """把 GCC 4.9.4 源码的 libgfortran 目录放到缓存里（第一次要下 ~90MB，之后直接用）。"""
    source = GCC_CACHE / f"gcc-{GCC_VERSION}"
    if (source / "libgfortran" / "intrinsics" / "etime.c").is_file():
        return source
    GCC_CACHE.mkdir(parents=True, exist_ok=True)
    tarball = GCC_CACHE / f"gcc-{GCC_VERSION}.tar.bz2"
    if not tarball.is_file():
        last = None
        for url in GCC_URLS:
            log(f"下载 {url}（约 90MB，只下一次）")
            try:
                with urllib.request.urlopen(url, timeout=120) as response, open(tarball, "wb") as handle:
                    shutil.copyfileobj(response, handle)
                log(f"  下好了 {tarball.stat().st_size} 字节")
                break
            except OSError as error:
                last = error
                tarball.unlink(missing_ok=True)
                log(f"  这个源不行：{error}")
        else:
            raise SystemExit(f"源码没下来：{last}")
    log("解出 libgfortran（还有编译要用的 gcc/fortran/libgfortran.h）")
    with tarfile.open(tarball) as archive:
        wanted = [f"gcc-{GCC_VERSION}/libgfortran", f"gcc-{GCC_VERSION}/gcc/fortran/libgfortran.h"]
        members = [member for member in archive.getmembers()
                   if any(member.name == item or member.name.startswith(item + "/") for item in wanted)]
        archive.extractall(GCC_CACHE, members=members, filter="data")
    if not (source / "libgfortran" / "intrinsics" / "etime.c").is_file():
        raise SystemExit("解出来的源码不完整")
    return source


def rebuild(log=print):
    """从源码编出 .so 并把 wheel 写进仓库。返回 (so 的 sha256, wheel 的 sha256)。"""
    source = fetch_sources(log)
    if not TOOLCHAIN.is_dir():
        raise SystemExit(f"没有 NDK：{NDK}（用 ANDROID_NDK_HOME 指定）")
    cc = TOOLCHAIN / "bin" / "aarch64-linux-android24-clang"
    strip = TOOLCHAIN / "bin" / "llvm-strip"
    work = Path(tempfile.mkdtemp(prefix="zc-gfortran-build-"))
    try:
        obj = work / "obj"
        obj.mkdir()
        includes = ["-I", str(MATERIALS), "-I", str(source / "libgfortran"), "-I", str(source / "gcc" / "fortran")]
        cflags = ["-O2", "-fPIC", "-ffunction-sections", "-fdata-sections", "-fno-strict-aliasing",
                  "-fno-common", "-Wall", "-Wno-unused-variable", "-Wno-unused-function"]
        units = []
        for relative in SOURCES:
            unit = obj / (Path(relative).stem + ".o")
            log(f"  编 {relative}")
            done = subprocess.run([str(cc), *cflags, *includes, "-c", str(source / "libgfortran" / relative), "-o", str(unit)],
                                  capture_output=True, text=True)
            if done.returncode != 0:
                raise SystemExit(f"{relative} 编译失败：\n{done.stderr[-2000:]}")
            units.append(str(unit))
        shim = obj / "runtime_error.o"
        done = subprocess.run([str(cc), *cflags, *includes, "-c", str(MATERIALS / "runtime_error.c"), "-o", str(shim)],
                              capture_output=True, text=True)
        if done.returncode != 0:
            raise SystemExit(f"runtime_error.c 编译失败：\n{done.stderr[-2000:]}")
        units.append(str(shim))
        so = work / "libgfortran.so.3"
        ldflags = ["-shared", "-Wl,-soname,libgfortran.so.3",
                   f"-Wl,--version-script={MATERIALS / 'libgfortran.map'}",
                   # 两个 page-size 都要给：只给 max-page-size 时 LLD 只把 .relro_padding 补到 4KB。
                   "-Wl,-z,max-page-size=16384", "-Wl,-z,common-page-size=16384",
                   "-Wl,-z,relro", "-Wl,-z,now", "-Wl,--gc-sections", "-Wl,--no-undefined", "-Wl,--fatal-warnings"]
        log("  链接")
        done = subprocess.run([str(cc), *ldflags, "-o", str(so), *units, "-lm"], capture_output=True, text=True)
        if done.returncode != 0:
            raise SystemExit(f"链接失败：\n{done.stderr[-2000:]}")
        subprocess.run([str(strip), "--strip-unneeded", str(so)], check=True)
        problems = layout_problems(so.read_bytes())
        if problems:
            raise SystemExit("编出来的库在 16KB 页上不合格：" + "；".join(problems))
        size = so.stat().st_size
        if size != SO_BYTES and SO_BYTES:
            log(f"  注意：大小变了（{SO_BYTES} → {size}），把 SO_BYTES / SO_SHA256 / WHEEL_SHA256 更新一下")
        wheel_sha = build_wheel(so, TARGET)
        return sha256(so.read_bytes()), wheel_sha
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description="libgfortran 的 16KB 版（从 GCC 4.9.4 源码编简化版，做成 wheel）")
    parser.add_argument("--check", action="store_true", help="核对仓库里的 wheel")
    parser.add_argument("--rebuild", action="store_true", help="重新编一份并生成 wheel")
    parser.add_argument("--from-so", metavar="文件", help="从编好的 .so 生成 wheel（调试用）")
    args = parser.parse_args()
    if args.rebuild:
        so_digest, wheel_digest = rebuild()
        print(f"  .so    sha256 {so_digest}")
        print(f"  wheel  sha256 {wheel_digest}")
        print("把这两个哈希和 .so 的大小填回脚本顶头的 SO_SHA256 / SO_BYTES / WHEEL_SHA256，再跑一次 --check。")
        return 0
    if args.from_so:
        wheel_digest = build_wheel(args.from_so, TARGET)
        print(f"已生成 {TARGET}（sha256 {wheel_digest}）")
        return 0
    if not args.check:
        parser.error("要么 --check 核对，要么 --rebuild 重编，要么 --from-so 从现成的 .so 生成")
    problems = inspect(TARGET)
    if problems:
        for line in problems:
            print(f"  ✗ {line}")
        print(f"核对不过：{WHEEL_NAME}。重新编：python3 -I tools/build-gfortran-wheel.py --rebuild")
        return 1
    print(f"ok：{WHEEL_NAME} 核对通过（从 GCC 4.9.4 源码重编的简化版 libgfortran，"
          f"{SO_BYTES} 字节，导出 11 个 openblas 需要的符号，三个 LOAD 段按 16KB 对齐、RELRO 结尾在页边界上）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
