#!/usr/bin/env python3
"""CMake 4.5.2 / Ninja 1.13.2 工具链的下载包校验与 --check 静态核对。

用法（必须使用 Python 隔离模式 -I）：
    python3 -I tools/build-cmake-toolchain.py --check
    python3 -I tools/build-cmake-toolchain.py --check --cache <缓存目录>
    python3 -I tools/build-cmake-toolchain.py --check --root <仓库根> --require-source
    python3 -I tools/build-cmake-toolchain.py --verify-archive cmake <tar.gz>
    python3 -I tools/build-cmake-toolchain.py --verify-archive ninja <tar.gz>

`--check` 不联网、不写文件、不重建。它只读取现有源码缓存、补丁、产物与资源，
核对哈希、版本、ELF/Mach-O 关键属性、许可资源和运行时 zip；缺失文件会明确报错。
"""

import argparse
import hashlib
import os
import re
import stat
import struct
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

CMAKE_VERSION = "4.5.2"
NINJA_VERSION = "1.13.2"
NDK_VERSION = "27.2.12479018"

CMAKE_URL = "https://cmake.org/files/v4.5/cmake-4.5.2.tar.gz"
CMAKE_TAR_SHA256 = "643d30d1e939eaf827a9a8c4f1ec3ff67c2f6df9f8b90dc523f2c37eb545a2a7"
NINJA_URL = "https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.13.2"
NINJA_TAR_SHA256 = "974d6b2f4eeefa25625d34da3cb36bdcebe7fbce40f4c16ac0835fd1c0cbae17"

CMAKE_PATCH_SHA256 = "93946dd00074c7b8b07207e14c068ce0458bab7af1611cb40cbec82af0046da5"
NINJA_PATCH_SHA256 = "33f8e267f596e4a72fec4eb508eb8f638e06137d606020b02d434e0d388d1af2"

# 定义：按相对路径排序，逐项写入 path + NUL + file SHA-256 原始摘要，再整体 SHA-256。
CMAKE_PATCHED_TREE_SHA256 = "b100fffa296f5e5a140aa71c39df8dd7220d0463ab327b181532761e492c3462"
NINJA_PATCHED_TREE_SHA256 = "da56f24e1d4e3ee10494be26e6fe8628e5c1a674178dae65f861093a5d9973c1"

HOST_CMAKE_CONTENT_SHA256 = "512187f88ca8b72bbcb1eedbdc39e21cec06e63cb1a6f5e79bf10d96d3aea7db"
HOST_CTEST_CONTENT_SHA256 = "209a1d849a7237e816512fe6df1390016aa383e5f6f135e458fe8f1f6d38033f"
HOST_NINJA_CONTENT_SHA256 = "394db5a9b44838859dba410caefd0df607871a2fb2c482dd6ed49c8c96b2dbb7"

ANDROID_CMAKE_SHA256 = "23a8e5531b52cb33658b3af7cc3919a76bc5814e12874c753fc8a7f6f1623697"
ANDROID_CTEST_SHA256 = "86de3251156772f32f49f2f8f3c6f51559baa0ef9c3e66d112b38f6892249122"
ANDROID_NINJA_SHA256 = "735a452ad6d74aefb870d9f00f80b5175d64ad996ff4f811944c25a1358a7812"

HOST_SHARE_TREE_SHA256 = "61199017c1ca97ee30fef0656ce9efd8cacc02fcf7438556248f6834d6c16b61"
CMAKE_SHARE_TREE_SHA256 = "8dccc8b9658308d9055393ce6ca92addc55c6366c6edf60643a296b5ce47beed"
CMAKE_DOC_TREE_SHA256 = "a997b521a8b79af24402fcdc121cc7317ffb372e0e4ab963d7047395ce4202a0"
NINJA_COPYING_SHA256 = "eb7e9ab9690124c5c9f42bdc81383d886a3dede26345b6ed15bbad7caf81f7ea"

CMAKE_REQUIRED_DOC_FILES = [
    "CONTRIBUTORS.rst",
    "LICENSE.rst",
    "cmcurl/COPYING",
    "cmlibarchive/COPYING",
    "cmliblzma/COPYING",
    "cmlibrhash/COPYING",
    "cmlibuv/LICENSE",
    "cmnghttp2/COPYING",
    "cmrapidhash/LICENSE",
    "cmsys/Copyright.txt",
    "cmzlib/Copyright.txt",
    "cmzstd/LICENSE",
    "bundled/cmbzip2/LICENSE",
    "bundled/cmexpat/COPYING",
    "bundled/cmjsoncpp/LICENSE",
    "bundled/cmllpkgc/LICENSE.rst",
    "bundled/KWIML/Copyright.txt",
]

FORBIDDEN_TEXT = [
    "/Users/",
    "Desktop/",
    "CMake + Ninja",
]

FORBIDDEN_BINARY_PATHS = [
    b"/Users/",
    b"CMake + Ninja",
    b"ninja-1.13.2-work",
    b"cmake-4.5.2-work",
    b"build-android",
    b"zcode-android",
    b"/Library/Android/sdk",
    b"/Desktop/",
    b"libandroid-spawn",
]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_macho_host_bytes(raw) -> str:
    """宿主 Mach-O 的确定性内容摘要：仅在内存中排除 Apple 随机 UUID 与签名数据，绝不修改二进制。"""
    data = bytearray(raw)
    if len(data) < 32 or struct.unpack_from("<I", data, 0)[0] != 0xFEEDFACF:
        raise ValueError("不是 64 位小端 Mach-O")
    ncmds = struct.unpack_from("<I", data, 16)[0]
    sizeofcmds = struct.unpack_from("<I", data, 20)[0]
    if ncmds > 4096 or sizeofcmds > len(data) - 32:
        raise ValueError("Mach-O 加载命令表越界")
    offset = 32
    signatures = []
    for _ in range(ncmds):
        if offset + 8 > len(data):
            raise ValueError("Mach-O 加载命令截断")
        cmd, cmdsize = struct.unpack_from("<II", data, offset)
        if cmdsize < 8 or cmdsize % 8 or offset + cmdsize > len(data):
            raise ValueError("Mach-O 加载命令长度非法")
        if cmd == 0x1B:  # LC_UUID：Apple 链接器每次随机生成，不参与确定性内容比较。
            if cmdsize < 24:
                raise ValueError("LC_UUID 长度非法")
            data[offset + 8:offset + 24] = b"\0" * 16
        elif cmd == 0x1D:  # LC_CODE_SIGNATURE：签名数据单独经 codesign --verify 验证。
            if cmdsize < 16:
                raise ValueError("LC_CODE_SIGNATURE 长度非法")
            dataoff, datasize = struct.unpack_from("<II", data, offset + 8)
            if dataoff > len(data) or datasize > len(data) - dataoff:
                raise ValueError("Mach-O 签名区越界")
            signatures.append((dataoff, dataoff + datasize))
        offset += cmdsize
    if offset != 32 + sizeofcmds:
        raise ValueError("Mach-O 加载命令表长度不一致")
    for start, end in signatures:
        data[start:end] = b"\0" * (end - start)
    return hashlib.sha256(data).hexdigest()


def sha256_macho_host(path: Path) -> str:
    return sha256_macho_host_bytes(path.read_bytes())


def compute_tree_hash(root: Path):
    """返回 (tree_sha256, file_count)；遇到软链/非普通文件抛出 ValueError。"""
    entries = []
    for current, dirs, files in os.walk(str(root), followlinks=False):
        dirs.sort()
        files.sort()
        current_path = Path(current)
        for name in dirs + files:
            full = current_path / name
            if full.is_symlink():
                raise ValueError("符号链接不允许：%s" % full.relative_to(root).as_posix())
        for name in files:
            full = current_path / name
            info = full.lstat()
            if not stat.S_ISREG(info.st_mode):
                raise ValueError("非普通文件：%s" % full.relative_to(root).as_posix())
            entries.append(full.relative_to(root).as_posix())
    entries.sort()
    digest = hashlib.sha256()
    for rel in entries:
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256((root / rel).read_bytes()).digest())
    return digest.hexdigest(), len(entries)


class Report:
    def __init__(self):
        self.problems = []
        self.notes = []

    def problem(self, message):
        self.problems.append(message)

    def note(self, message):
        self.notes.append(message)

    def ok(self, message):
        self.notes.append("ok " + message)


def check_regular_file(report: Report, root: Path, rel: str, what=""):
    path = root / rel
    if path.is_symlink():
        report.problem("不允许符号链接：%s" % rel)
        return None
    if not path.exists():
        report.problem("缺少%s：%s" % (what or "文件", rel))
        return None
    if not path.is_file():
        report.problem("不是普通文件：%s" % rel)
        return None
    return path


def check_dir(report: Report, root: Path, rel: str, what=""):
    path = root / rel
    if path.is_symlink():
        report.problem("不允许符号链接：%s" % rel)
        return None
    if not path.exists():
        report.problem("缺少%s目录：%s" % (what or "", rel))
        return None
    if not path.is_dir():
        report.problem("不是目录：%s" % rel)
        return None
    return path


def check_text_forbidden(report: Report, root: Path, rel: str):
    path = root / rel
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8", errors="replace")
    for token in FORBIDDEN_TEXT:
        if token in text:
            report.problem("%s 含禁止的研究路径/字眼 %r" % (rel, token))


def verify_archive(kind: str, archive: Path):
    """核对源码包哈希并检查 tar 成员安全；返回 (problem_list, file_count)。"""
    problems = []
    if not archive.is_file():
        return ["缺少源码包：%s" % archive], 0
    expected_sha = CMAKE_TAR_SHA256 if kind == "cmake" else NINJA_TAR_SHA256
    expected_prefix = "cmake-4.5.2" if kind == "cmake" else "ninja-1.13.2"
    actual_sha = sha256_file(archive)
    if actual_sha != expected_sha:
        problems.append(
            "%s 源码包 SHA-256 不匹配：实际 %s，期望 %s" % (kind, actual_sha, expected_sha)
        )
        return problems, 0
    count = 0
    seen = set()
    try:
        with tarfile.open(str(archive), mode="r:gz") as tar:
            for member in tar:
                name = member.name
                if not name or name.startswith("/") or name.startswith("\\"):
                    problems.append("%s 源码包含绝对路径成员：%r" % (kind, name))
                    continue
                if "\\" in name:
                    problems.append("%s 源码包含反斜杠成员：%r" % (kind, name))
                    continue
                parts = [part for part in name.split("/") if part not in ("", ".")]
                if not parts or ".." in parts:
                    problems.append("%s 源码包含路径穿越成员：%r" % (kind, name))
                    continue
                if parts[0] != expected_prefix:
                    problems.append("%s 源码包含意外顶层目录成员：%r" % (kind, name))
                    continue
                if not (member.isdir() or member.isfile()):
                    problems.append("%s 源码包含非普通文件成员（链接/设备等）：%r" % (kind, name))
                    continue
                if member.isfile():
                    if name in seen:
                        problems.append("%s 源码包含重复文件成员：%r" % (kind, name))
                    seen.add(name)
                    count += 1
    except (tarfile.TarError, OSError) as error:
        return ["%s 源码包无法读取：%s" % (kind, error)], 0
    if count == 0:
        problems.append("%s 源码包里没有普通文件" % kind)
    return problems, count


def check_patches(report: Report, root: Path):
    patch_dir = root / "tools" / "cmake" / "patches"
    required = [
        ("0001-cmake-4.5.2-android.patch", CMAKE_PATCH_SHA256),
        ("0001-android-shell-path.patch", NINJA_PATCH_SHA256),
    ]
    for name, expected_sha in required:
        rel = "tools/cmake/patches/" + name
        path = check_regular_file(report, root, rel, "补丁")
        if path is None:
            continue
        actual = sha256_file(path)
        if actual != expected_sha:
            report.problem("%s 的 SHA-256 不匹配：实际 %s，期望 %s" % (rel, actual, expected_sha))
        check_text_forbidden(report, root, rel)
        text = path.read_text(encoding="utf-8", errors="replace")
        if "ZCode Android modification" not in text:
            report.problem("%s 缺少显著的修改声明" % rel)
        if "License" not in text and "License:" not in text:
            report.problem("%s 缺少许可说明" % rel)
    readme = check_regular_file(report, root, "tools/cmake/patches/README.md", "补丁说明")
    if readme is not None:
        check_text_forbidden(report, root, "tools/cmake/patches/README.md")
        text = readme.read_text(encoding="utf-8", errors="replace")
        for needle in ("BSD-3-Clause", "Apache-2.0", CMAKE_TAR_SHA256, NINJA_TAR_SHA256):
            if needle not in text:
                report.problem("tools/cmake/patches/README.md 缺少必要记录：%s" % needle)
    report.ok("补丁与许可说明")


def check_elf_android(report: Report, path: Path, label: str, is_ninja: bool):
    if not path.is_file():
        return
    data = path.read_bytes()
    if len(data) < 64:
        report.problem("%s 不是有效 ELF（文件过短）" % label)
        return
    if data[:4] != b"\x7fELF":
        report.problem("%s 不是 ELF 文件" % label)
        return
    ei_class, ei_data, ei_version, ei_osabi = data[4], data[5], data[6], data[7]
    if ei_class != 2 or ei_data != 1 or ei_version != 1:
        report.problem("%s ELF 头不是 64 位小端" % label)
        return
    try:
        (
            e_type,
            e_machine,
            e_version,
            e_entry,
            e_phoff,
            e_shoff,
            e_flags,
            e_ehsize,
            e_phentsize,
            e_phnum,
            e_shentsize,
            e_shnum,
            e_shstrndx,
        ) = struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
    except struct.error:
        report.problem("%s ELF 头解析失败" % label)
        return
    if e_type != 3:
        report.problem("%s ELF Type 不是 DYN/PIE：%d" % (label, e_type))
    if e_machine != 183:
        report.problem("%s ELF Machine 不是 AArch64：%d" % (label, e_machine))
    if e_phentsize != 56:
        report.problem("%s ELF program header 大小异常：%d" % (label, e_phentsize))
        return
    load_allocs = []
    interp = None
    dynamic = None
    for index in range(e_phnum):
        off = e_phoff + index * e_phentsize
        if off + 56 > len(data):
            report.problem("%s program header 越界" % label)
            break
        p_type, p_flags, p_offset, p_vaddr, p_paddr, p_filesz, p_memsz, p_align = struct.unpack_from(
            "<IIQQQQQQ", data, off
        )
        if p_type == 1:  # PT_LOAD
            load_allocs.append((p_offset, p_vaddr, p_filesz, p_memsz, p_align))
        elif p_type == 3:  # PT_INTERP
            raw = data[p_offset : p_offset + p_filesz]
            interp = raw.split(b"\x00", 1)[0].decode("utf-8", "replace")
        elif p_type == 2:  # PT_DYNAMIC
            dynamic = (p_offset, p_filesz)
    if interp != "/system/bin/linker64":
        report.problem("%s PT_INTERP 不是 /system/bin/linker64：%r" % (label, interp))
    if not load_allocs:
        report.problem("%s 没有 PT_LOAD 段" % label)
    else:
        for _, _, _, _, align in load_allocs:
            if align < 0x4000 or align % 0x4000 != 0:
                report.problem("%s 的 PT_LOAD 对齐不是 16KB 的倍数：%#x" % (label, align))
                break

    def vaddr_to_offset(addr):
        for p_offset, p_vaddr, p_filesz, p_memsz, _ in load_allocs:
            if p_vaddr <= addr < p_vaddr + p_memsz:
                return p_offset + (addr - p_vaddr)
        return None

    if dynamic is None:
        report.problem("%s 缺少 PT_DYNAMIC" % label)
    else:
        dyn_off, dyn_size = dynamic
        strtab_addr = None
        strtab_size = 0
        needed_offsets = []
        has_rpath = False
        has_runpath = False
        for pos in range(dyn_off, dyn_off + dyn_size, 16):
            if pos + 16 > len(data):
                break
            d_tag, d_val = struct.unpack_from("<qQ", data, pos)
            if d_tag == 0:
                break
            if d_tag == 1:
                needed_offsets.append(d_val)
            elif d_tag == 5:
                strtab_addr = d_val
            elif d_tag == 10:
                strtab_size = d_val
            elif d_tag == 15:
                has_rpath = True
            elif d_tag == 29:
                has_runpath = True
        needed = []
        if strtab_addr is None:
            report.problem("%s 缺少 DT_STRTAB" % label)
        else:
            strtab_off = vaddr_to_offset(strtab_addr)
            if strtab_off is None:
                report.problem("%s DT_STRTAB 无法映射到文件" % label)
            else:
                for value in needed_offsets:
                    start = strtab_off + value
                    end = min(start + 256, len(data))
                    raw = data[start:end].split(b"\x00", 1)[0]
                    needed.append(raw.decode("utf-8", "replace"))
        if sorted(needed) != ["libc.so", "libdl.so", "libm.so"]:
            report.problem("%s DT_NEEDED 不是恰好 libc/libdl/libm：%s" % (label, ",".join(needed)))
        if has_rpath or has_runpath:
            report.problem("%s 存在 RPATH/RUNPATH" % label)

    # Section headers: CMake/CTest 必须 strip 掉 .symtab 和 .debug_*；Ninja 保留符号表但不得有 debug 段。
    section_names = []
    if e_shoff == 0 or e_shnum == 0:
        report.problem("%s 缺少 section header table" % label)
    elif e_shentsize != 64:
        report.problem("%s section header 大小异常：%d" % (label, e_shentsize))
    else:
        shstr_off = shstr_size = None
        sections = []
        for index in range(e_shnum):
            off = e_shoff + index * 64
            if off + 64 > len(data):
                report.problem("%s section header 越界" % label)
                break
            (
                sh_name,
                sh_type,
                sh_flags,
                sh_addr,
                sh_offset,
                sh_size,
                sh_link,
                sh_info,
                sh_addralign,
                sh_entsize,
            ) = struct.unpack_from("<IIQQQQIIQQ", data, off)
            sections.append((sh_name, sh_type, sh_flags, sh_offset, sh_size, sh_link))
            if index == e_shstrndx:
                shstr_off, shstr_size = sh_offset, sh_size
        if shstr_off is None:
            report.problem("%s 缺少 section 名称表" % label)
        else:
            for sh_name, sh_type, _flags, sh_offset, sh_size, _link in sections:
                start = shstr_off + sh_name
                end = data.find(b"\x00", start, shstr_off + shstr_size)
                if end == -1:
                    end = shstr_off + shstr_size
                section_names.append(data[start:end].decode("utf-8", "replace"))
    has_symtab = ".symtab" in section_names or any(
        name == ".symtab" for name in section_names
    )
    # 通过类型再核一次 SHT_SYMTAB=2，兼容名称表缺失的情况
    if not has_symtab and e_shoff and e_shentsize == 64 and e_shnum:
        for index in range(e_shnum):
            off = e_shoff + index * 64
            if off + 64 <= len(data):
                sh_type = struct.unpack_from("<I", data, off + 4)[0]
                if sh_type == 2:
                    has_symtab = True
                    break
    debug_sections = [name for name in section_names if name.startswith(".debug_")]
    if debug_sections:
        report.problem("%s 含 debug 段：%s" % (label, ",".join(debug_sections)))
    if is_ninja:
        # Ninja 与既有产物一致：-g0 无 debug 段，但不额外 strip，保留 .symtab。
        if not has_symtab:
            report.problem("%s 缺少预期的 .symtab（既有 Ninja 产物未 strip）" % label)
    else:
        if has_symtab:
            report.problem("%s 未 strip：仍含 .symtab" % label)

    strings_set = set()
    for match in re.finditer(rb"[\x20-\x7e]{4,}", data):
        strings_set.add(match.group(0).decode("ascii", "replace"))
    for token in FORBIDDEN_BINARY_PATHS:
        if token in data:
            report.problem("%s 含构建机/研究路径字符串：%s" % (label, token.decode("ascii", "replace")))
    version_needle = NINJA_VERSION if is_ninja else CMAKE_VERSION
    if version_needle not in strings_set:
        report.problem("%s 未嵌入版本字符串 %s" % (label, version_needle))
    if "/system/bin/sh" not in strings_set:
        report.problem("%s 未嵌入 /system/bin/sh" % label)
    if "/bin/sh" in strings_set or "/bin/sh " in strings_set:
        report.problem("%s 仍含独立 /bin/sh 执行字符串" % label)
    if not is_ninja:
        if "/system/bin/sh " not in strings_set:
            report.problem("%s 未嵌入长命令前缀 /system/bin/sh " % label)
        if "/share/cmake-4.5" not in strings_set:
            report.problem("%s 未嵌入资源目录 /share/cmake-4.5" % label)
    else:
        raw_bin = data.count(b"/bin/sh\x00")
        raw_system = data.count(b"/system/bin/sh\x00")
        if raw_bin != raw_system or raw_system == 0:
            report.problem(
                "%s 含独立 /bin/sh 字节串（total=%d system=%d）" % (label, raw_bin, raw_system)
            )

    # 版本与字符串核对通过后，仅输出简短摘要。
    report.ok(
        "%s ELF/版本/ELF 段检查（size=%d sha256=%s）" % (label, len(data), sha256_file(path))
    )


def check_macho_host(report: Report, path: Path, label: str):
    if not path.is_file():
        return
    data = path.read_bytes()
    if len(data) < 32:
        report.problem("%s 不是有效 Mach-O" % label)
        return
    magic = struct.unpack_from("<I", data, 0)[0]
    if magic != 0xFEEDFACF:
        report.problem("%s 不是 64 位小端 Mach-O（magic=%#x）" % (label, magic))
        return
    cputype, cpusubtype, filetype = struct.unpack_from("<III", data, 4)
    if cputype != 0x0100000C:
        report.problem("%s CPU 类型不是 arm64（%#x）" % (label, cputype))
    if filetype != 2:
        report.problem("%s 不是 MH_EXECUTE（%d）" % (label, filetype))


def check_host_outputs(report: Report, root: Path):
    base = "engine/.cache/host-cmake"
    bin_dir = check_dir(report, root, base + "/bin", "宿主输出")
    share_dir = check_dir(report, root, base + "/share", "宿主输出")
    if bin_dir is not None:
        expected = [
            ("cmake", HOST_CMAKE_CONTENT_SHA256, "cmake version 4.5.2"),
            ("ctest", HOST_CTEST_CONTENT_SHA256, "ctest version 4.5.2"),
            ("ninja", HOST_NINJA_CONTENT_SHA256, "1.13.2"),
        ]
        names = sorted(p.name for p in bin_dir.iterdir())
        expected_names = sorted(name for name, _, _ in expected)
        if names != expected_names:
            report.problem(
                "%s/bin 文件集合不是预期的 %s：%s" % (base, expected_names, names)
            )
        for name, expected_sha, version_line in expected:
            rel = "%s/bin/%s" % (base, name)
            path = check_regular_file(report, root, rel, "宿主产物")
            if path is None:
                continue
            if not os.access(str(path), os.X_OK):
                report.problem("%s 不可执行" % rel)
            try:
                actual = sha256_macho_host(path)
            except ValueError as error:
                report.problem("%s 无法计算确定性 Mach-O 摘要：%s" % (rel, error))
                continue
            if actual != expected_sha:
                report.problem("%s 的确定性内容 SHA-256 不匹配：实际 %s，期望 %s" % (rel, actual, expected_sha))
            check_macho_host(report, path, rel)
            if os.path.isfile("/usr/bin/codesign"):
                signed = subprocess.run(
                    ["/usr/bin/codesign", "--verify", "--strict", str(path)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=30,
                    check=False,
                )
                if signed.returncode != 0:
                    report.problem("%s 的代码签名无效：%s" % (rel, signed.stderr.decode("utf-8", "replace").strip()))
            try:
                proc = subprocess.run(
                    [str(path), "--version"],
                    cwd=str(root),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=30,
                    check=False,
                )
            except OSError as error:
                report.problem("%s 无法执行 --version：%s" % (rel, error))
                continue
            output = proc.stdout.decode("utf-8", "replace").splitlines()
            first = output[0].strip() if output else ""
            if proc.returncode != 0 or first != version_line:
                report.problem(
                    "%s --version 不符合预期：rc=%d first=%r 期望=%r"
                    % (rel, proc.returncode, first, version_line)
                )
    if share_dir is not None:
        try:
            tree_hash, count = compute_tree_hash(share_dir)
        except ValueError as error:
            report.problem("%s/share %s" % (base, error))
        else:
            if tree_hash != HOST_SHARE_TREE_SHA256:
                report.problem(
                    "%s/share 树哈希不匹配：实际 %s，期望 %s" % (base, tree_hash, HOST_SHARE_TREE_SHA256)
                )
            else:
                report.ok("%s/share 资源树（%d 文件）" % (base, count))
    report.ok("宿主 CMake/CTest/Ninja 产物")


def check_android_binaries(report: Report, root: Path):
    base = "android/prebuilts/jniLibs/arm64-v8a"
    specs = [
        ("libzccmake.so", ANDROID_CMAKE_SHA256, False),
        ("libzcctest.so", ANDROID_CTEST_SHA256, False),
        ("libzcninja.so", ANDROID_NINJA_SHA256, True),
    ]
    for name, expected_sha, is_ninja in specs:
        rel = base + "/" + name
        path = check_regular_file(report, root, rel, "Android 产物")
        if path is None:
            continue
        if not os.access(str(path), os.X_OK):
            report.problem("%s 不可执行" % rel)
        actual = sha256_file(path)
        if actual != expected_sha:
            report.problem("%s 的 SHA-256 不匹配：实际 %s，期望 %s" % (rel, actual, expected_sha))
        check_elf_android(report, path, rel, is_ninja)
    report.ok("Android libzccmake/libzcctest/libzcninja")


def check_assets(report: Report, root: Path):
    asset_root = check_dir(report, root, "android/prebuilts/cmake", "CMake 运行时资产")
    if asset_root is None:
        return
    share = check_dir(report, root, "android/prebuilts/cmake/share/cmake-4.5", "CMake 资源")
    if share is not None:
        for sub in ("Help", "Modules", "Templates"):
            check_dir(report, root, "android/prebuilts/cmake/share/cmake-4.5/" + sub, "CMake 资源")
        for required in (
            "android/prebuilts/cmake/share/cmake-4.5/Modules/CMake.cmake",
            "android/prebuilts/cmake/share/cmake-4.5/Modules/FindPython.cmake",
        ):
            check_regular_file(report, root, required, "CMake 资源")
        try:
            tree_hash, count = compute_tree_hash(share)
        except ValueError as error:
            report.problem("android/prebuilts/cmake/share/cmake-4.5 %s" % error)
        else:
            if tree_hash != CMAKE_SHARE_TREE_SHA256:
                report.problem(
                    "android/prebuilts/cmake/share/cmake-4.5 树哈希不匹配：实际 %s，期望 %s"
                    % (tree_hash, CMAKE_SHARE_TREE_SHA256)
                )
            else:
                report.ok("CMake 运行时资源树（%d 文件）" % count)

    doc = check_dir(report, root, "android/prebuilts/cmake/doc/cmake-4.5", "CMake 许可")
    if doc is not None:
        for rel_doc in CMAKE_REQUIRED_DOC_FILES:
            check_regular_file(report, root, "android/prebuilts/cmake/doc/cmake-4.5/" + rel_doc, "许可")
        try:
            tree_hash, count = compute_tree_hash(doc)
        except ValueError as error:
            report.problem("android/prebuilts/cmake/doc/cmake-4.5 %s" % error)
        else:
            if tree_hash != CMAKE_DOC_TREE_SHA256:
                report.problem(
                    "android/prebuilts/cmake/doc/cmake-4.5 树哈希不匹配：实际 %s，期望 %s"
                    % (tree_hash, CMAKE_DOC_TREE_SHA256)
                )
            else:
                report.ok("CMake 许可树（%d 文件）" % count)

    zcode = check_dir(report, root, "android/prebuilts/cmake/share/zcode-cmake", "工具链资产")
    if zcode is not None:
        for rel_file in (
            "zcode-toolchain.cmake",
            "ZCodeHelpers.cmake",
            "Platform/ZCode.cmake",
        ):
            path = check_regular_file(
                report, root, "android/prebuilts/cmake/share/zcode-cmake/" + rel_file, "工具链资产"
            )
            if path is not None and path.stat().st_size == 0:
                report.problem("工具链资产为空：%s" % path.relative_to(root).as_posix())

    copying = check_regular_file(
        report, root, "android/prebuilts/cmake/doc/ninja-1.13.2/COPYING", "Ninja 许可"
    )
    if copying is not None:
        actual = sha256_file(copying)
        if actual != NINJA_COPYING_SHA256:
            report.problem(
                "android/prebuilts/cmake/doc/ninja-1.13.2/COPYING 的 SHA-256 不匹配：实际 %s，期望 %s"
                % (actual, NINJA_COPYING_SHA256)
            )
    ninja_patch = check_regular_file(
        report,
        root,
        "android/prebuilts/cmake/doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch",
        "Ninja 补丁",
    )
    if ninja_patch is not None:
        text = ninja_patch.read_text(encoding="utf-8", errors="replace")
        for needle in ("ZCode Android modification", "Apache License", "/system/bin/sh", "COPYING"):
            if needle not in text:
                report.problem("Ninja 资产补丁缺少必要说明：%s" % needle)
    report.ok("CMake 运行时资产与许可")


def check_runtime_zip(report: Report, root: Path):
    zip_rel = "engine/out/cmake-runtime.zip"
    sha_rel = "engine/out/cmake-runtime.sha256"
    zip_path = check_regular_file(report, root, zip_rel, "运行时 zip")
    sha_path = check_regular_file(report, root, sha_rel, "运行时哈希")
    asset_root = root / "android" / "prebuilts" / "cmake"
    if zip_path is None or sha_path is None:
        return
    actual_zip_sha = sha256_file(zip_path)
    recorded = sha_path.read_text(encoding="utf-8", errors="replace").strip()
    if recorded != actual_zip_sha:
        report.problem("%s 内容 %s 与 %s 不一致" % (sha_rel, recorded, actual_zip_sha))
    if len(recorded) != 64 or any(c not in "0123456789abcdef" for c in recorded):
        report.problem("%s 不是 64 位小写十六进制 SHA-256" % sha_rel)
    if not asset_root.is_dir():
        return
    source_files = {}
    for current, dirs, files in os.walk(str(asset_root), followlinks=False):
        dirs.sort()
        files.sort()
        current_path = Path(current)
        for name in dirs + files:
            full = current_path / name
            if full.is_symlink():
                report.problem("资产源含符号链接，无法与运行时 zip 对应：%s" % full.relative_to(root).as_posix())
                return
        for name in files:
            full = current_path / name
            if not stat.S_ISREG(full.lstat().st_mode):
                report.problem("资产源含非普通文件：%s" % full.relative_to(root).as_posix())
                return
            source_files[full.relative_to(asset_root).as_posix()] = full.read_bytes()
    try:
        with zipfile.ZipFile(str(zip_path), "r") as archive:
            bad = archive.testzip()
            if bad is not None:
                report.problem("cmake-runtime.zip 损坏：%s" % bad)
                return
            names = archive.namelist()
            if len(names) != len(set(names)):
                report.problem("cmake-runtime.zip 包含重复条目")
            for name in names:
                if name.startswith("/") or ".." in name.split("/") or "\\" in name:
                    report.problem("cmake-runtime.zip 含非法路径条目：%r" % name)
                if name == "bin" or name.startswith("bin/") or "/bin/" in name:
                    report.problem("cmake-runtime.zip 不应包含 bin/ 可执行文件：%s" % name)
            zip_names = set(names)
            source_names = set(source_files.keys())
            # share/zcode-cmake 由仓库工具链维护，可能由其它改动独立更新；
            # 本工具只核对自身上游资源（share/cmake-4.5、doc/cmake-4.5、
            # doc/ninja-1.13.2）与 zip 逐字节一致，并要求 zcode-cmake 必要文件在包内。
            managed_prefixes = ("share/cmake-4.5/", "doc/cmake-4.5/", "doc/ninja-1.13.2/")
            managed_sources = {rel: data for rel, data in source_files.items() if rel.startswith(managed_prefixes)}
            managed_names = set(managed_sources.keys())
            missing = sorted(managed_names - zip_names)
            extra = sorted(
                name for name in zip_names if name.startswith(managed_prefixes) and name not in managed_names
            )
            if missing:
                report.problem("cmake-runtime.zip 缺少上游资源文件：%s" % ", ".join(missing[:5]))
            if extra:
                report.problem("cmake-runtime.zip 含资产源没有的上游资源文件：%s" % ", ".join(extra[:5]))
            for rel, expected_bytes in managed_sources.items():
                if rel not in zip_names:
                    continue
                if archive.read(rel) != expected_bytes:
                    report.problem("cmake-runtime.zip 内 %s 与资产源不一致" % rel)
                    break
            unknown = sorted(name for name in zip_names if name not in source_names)
            if unknown:
                report.problem("cmake-runtime.zip 含资产源没有的文件：%s" % ", ".join(unknown[:5]))
            for required in (
                "share/cmake-4.5/Modules/CMake.cmake",
                "share/zcode-cmake/zcode-toolchain.cmake",
                "share/zcode-cmake/ZCodeHelpers.cmake",
                "share/zcode-cmake/Platform/ZCode.cmake",
                "doc/cmake-4.5/LICENSE.rst",
                "doc/ninja-1.13.2/COPYING",
                "doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch",
            ):
                if required not in zip_names:
                    report.problem("cmake-runtime.zip 缺少必要条目：%s" % required)
    except (zipfile.BadZipFile, OSError) as error:
        report.problem("cmake-runtime.zip 无法读取：%s" % error)
        return
    report.ok("cmake-runtime.zip 校验通过（%d 文件，上游资源与资产源一致）" % len(source_files))


def check_source_cache(report: Report, cache: Path, require_source: bool):
    if not cache.exists():
        if require_source:
            report.problem("缺少源码缓存目录：%s（先运行构建或传入 --cache）" % cache)
        else:
            report.note("源码缓存未建立：跳过源码包/打补丁源码核对（构建时会下载校验到 %s）" % cache)
        return
    if not cache.is_dir():
        report.problem("源码缓存路径不是目录：%s" % cache)
        return
    entries = list(cache.iterdir())
    if not entries:
        if require_source:
            report.problem("源码缓存目录为空：%s（先运行构建）" % cache)
        else:
            report.note("源码缓存目录为空：跳过源码包/打补丁源码核对（%s）" % cache)
        return
    for kind, archive_name, src_name, expected_tree in (
        ("cmake", "cmake-4.5.2.tar.gz", "cmake-4.5.2", CMAKE_PATCHED_TREE_SHA256),
        ("ninja", "ninja-1.13.2.tar.gz", "ninja-1.13.2", NINJA_PATCHED_TREE_SHA256),
    ):
        archive = cache / "downloads" / archive_name
        if not archive.is_file():
            report.problem("缺少缓存的 %s 源码包：%s" % (kind, archive))
        else:
            problems, count = verify_archive(kind, archive)
            for problem in problems:
                report.problem(problem)
            if not problems:
                report.ok("%s 源码包 SHA-256 与归档成员检查（%d 文件）" % (kind, count))
        src_dir = cache / "src" / src_name
        if not src_dir.is_dir() or src_dir.is_symlink():
            report.problem("缺少缓存的 %s 打补丁源码目录：%s" % (kind, src_dir))
        else:
            try:
                actual_tree, files = compute_tree_hash(src_dir)
            except ValueError as error:
                report.problem("%s 打补丁源码目录 %s" % (kind, error))
            else:
                if actual_tree != expected_tree:
                    report.problem(
                        "%s 打补丁源码树哈希不匹配：实际 %s，期望 %s"
                        % (kind, actual_tree, expected_tree)
                    )
                else:
                    report.ok("%s 打补丁源码树（%d 文件）" % (kind, files))


def run_check(args):
    root = args.root.resolve()
    report = Report()
    check_patches(report, root)
    check_host_outputs(report, root)
    check_android_binaries(report, root)
    check_assets(report, root)
    check_runtime_zip(report, root)
    check_source_cache(report, args.cache.resolve(), args.require_source)
    if report.problems:
        print("CMake 工具链核对失败：", file=sys.stderr)
        for problem in report.problems:
            print("  - %s" % problem, file=sys.stderr)
        return 1
    for note in report.notes:
        print(note)
    print("ok：CMake %s / Ninja %s 工具链、补丁、ELF、资源、哈希与现有输出全部通过" % (CMAKE_VERSION, NINJA_VERSION))
    return 0


def main():
    parser = argparse.ArgumentParser(description="CMake/Ninja 工具链核对工具")
    parser.add_argument("--check", action="store_true", help="只核对现有源码缓存、补丁与产物")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument(
        "--cache",
        type=Path,
        default=None,
        help="源码/工作目录缓存（默认 <root>/engine/.cache/cmake-toolchain）",
    )
    parser.add_argument(
        "--require-source",
        action="store_true",
        help="要求源码缓存必须存在且完整（默认在缓存完全不存在时跳过源码包核对）",
    )
    parser.add_argument(
        "--verify-archive",
        nargs=2,
        metavar=("KIND", "ARCHIVE"),
        help="核对 CMake/Ninja 源码包 SHA-256 与归档成员安全",
    )
    args = parser.parse_args()
    if args.verify_archive:
        kind, archive = args.verify_archive
        if kind not in ("cmake", "ninja"):
            parser.error("--verify-archive 的 KIND 必须是 cmake 或 ninja")
        problems, count = verify_archive(kind, Path(archive))
        if problems:
            for problem in problems:
                print(problem, file=sys.stderr)
            return 1
        print("ok：%s 源码包 SHA-256 与归档成员检查通过（%d 文件）" % (kind, count))
        return 0
    if args.cache is None:
        args.cache = args.root / "engine" / ".cache" / "cmake-toolchain"
    if not args.check:
        parser.error("需要 --check 或 --verify-archive")
    return run_check(args)


if __name__ == "__main__":
    sys.exit(main())
