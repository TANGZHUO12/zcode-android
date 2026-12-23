#!/usr/bin/env python3
"""Pure-Python ELF64 (AArch64 Android) verifier: ELF, API29, 16KB, RUNPATH, SONAME, symbols.

Standard library only, Python 3.9 compatible; never executes the target ELF.
"""
import struct
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # importing this checker (and zcode_runner below) never writes .pyc


_NM_TYPE_LETTERS = frozenset("TtDdBbRrWwVvNnIiAaSsGgUu?")


def parse_nm_defined_symbols(nm_output: str) -> set:
    """Parse `llvm-nm --defined-only` output into exact symbol names (no substring false positives).

    Handles lines like `0000000000012340 T XML_Parse` by taking the LAST whitespace token as
    symbol name and stripping `@VERSION` suffixes. Lines with an undefined type letter (`U`/`u`)
    are never counted as definitions even if fed non-filtered nm output by mistake.
    """
    symbols = set()
    for line in nm_output.splitlines():
        parts = line.strip().split()
        if not parts:
            continue
        type_tokens = [p for p in parts[:-1] if p in _NM_TYPE_LETTERS]
        if "U" in type_tokens or "u" in type_tokens:
            continue
        sym = parts[-1]
        if not sym or sym in _NM_TYPE_LETTERS:
            continue
        symbols.add(sym.split("@", 1)[0])
    return symbols

EM_AARCH64 = 183
ET_DYN = 3
PT_LOAD = 1
PT_DYNAMIC = 2
PT_INTERP = 3
PT_NOTE = 4
SHT_DYNSYM = 11

DT_NULL = 0
DT_NEEDED = 1
DT_STRTAB = 5
DT_STRSZ = 10
DT_SONAME = 14
DT_RPATH = 15
DT_RUNPATH = 29
DT_FLAGS_1 = 0x6FFFFFFB
DF_1_PIE = 0x08000000

MACHO_MAGICS = (b"\xcf\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf")


def _cstr(data: bytes, offset: int, limit: int = None) -> str:
    if offset < 0 or offset >= len(data) or (limit is not None and offset >= limit):
        raise ValueError(f"string offset out of range: {offset}")
    end_limit = len(data) if limit is None else min(len(data), limit)
    end = data.find(b"\x00", offset, end_limit)
    if end < 0:
        raise ValueError(f"unterminated string at {offset}")
    return data[offset:end].decode("utf-8", errors="strict")


class ElfImage:
    def __init__(self, path: Path):
        self.path = str(path)
        self.data = Path(path).read_bytes()
        data = self.data
        if data[:4] in MACHO_MAGICS:
            raise ValueError(f"Mach-O binary is not allowed: {path}")
        if len(data) < 64 or data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
            raise ValueError(f"not a little-endian ELF64 file: {path}")
        header = struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
        (
            self.e_type, self.e_machine, _version, self.entry, self.phoff, self.shoff,
            _flags, self.ehsize, self.phentsize, self.phnum, self.shentsize, self.shnum,
            self.shstrndx,
        ) = header
        self.phdrs = []
        for index in range(self.phnum):
            off = self.phoff + index * self.phentsize
            vals = struct.unpack_from("<IIQQQQQQ", data, off)
            self.phdrs.append({
                "type": vals[0], "flags": vals[1], "offset": vals[2], "vaddr": vals[3],
                "filesz": vals[5], "memsz": vals[6], "align": vals[7],
            })
        self.loads = [p for p in self.phdrs if p["type"] == PT_LOAD]
        self.shdrs = []
        for index in range(self.shnum):
            vals = struct.unpack_from("<IIQQQQIIQQ", data, self.shoff + index * self.shentsize)
            self.shdrs.append({
                "name_off": vals[0], "type": vals[1], "flags": vals[2], "addr": vals[3],
                "offset": vals[4], "size": vals[5], "link": vals[6], "info": vals[7],
                "align": vals[8], "entsize": vals[9],
            })
        shstr = self.shdrs[self.shstrndx] if 0 <= self.shstrndx < len(self.shdrs) else None
        for sh in self.shdrs:
            sh["name"] = _cstr(data, shstr["offset"] + sh["name_off"], shstr["offset"] + shstr["size"]) if shstr else ""

        self.interp = None
        self.needed = []
        self.soname = None
        self.runpath = None
        self.rpath = None
        self.flags1 = 0
        dyn = next((p for p in self.phdrs if p["type"] == PT_DYNAMIC), None)
        if dyn is not None:
            pos = dyn["offset"]
            end = pos + dyn["filesz"]
            tags = {}
            needed_offsets = []
            while pos + 16 <= end:
                tag, value = struct.unpack_from("<qQ", data, pos)
                pos += 16
                if tag == DT_NULL:
                    break
                if tag == DT_NEEDED:
                    needed_offsets.append(value)
                else:
                    tags[tag] = value
            if DT_STRTAB in tags:
                str_off = self.vaddr_to_offset(tags[DT_STRTAB])
                str_end = str_off + tags.get(DT_STRSZ, 0) if DT_STRSZ in tags else len(data)
                self.needed = [_cstr(data, str_off + noff, str_end) for noff in needed_offsets]
                if DT_SONAME in tags:
                    self.soname = _cstr(data, str_off + tags[DT_SONAME], str_end)
                if DT_RUNPATH in tags:
                    self.runpath = _cstr(data, str_off + tags[DT_RUNPATH], str_end)
                if DT_RPATH in tags:
                    self.rpath = _cstr(data, str_off + tags[DT_RPATH], str_end)
            self.flags1 = tags.get(DT_FLAGS_1, 0)
        interp_hdr = next((p for p in self.phdrs if p["type"] == PT_INTERP), None)
        if interp_hdr is not None:
            self.interp = _cstr(data, interp_hdr["offset"], interp_hdr["offset"] + interp_hdr["filesz"])

    def vaddr_to_offset(self, vaddr: int) -> int:
        for seg in self.loads:
            if seg["vaddr"] <= vaddr < seg["vaddr"] + seg["filesz"]:
                return seg["offset"] + (vaddr - seg["vaddr"])
        raise ValueError(f"vaddr 0x{vaddr:x} is not mapped by a PT_LOAD segment in {self.path}")

    def section(self, name: str) -> bytes:
        for sh in self.shdrs:
            if sh["name"] == name:
                return self.data[sh["offset"]:sh["offset"] + sh["size"]]
        return b""

    def android_min_sdk(self):
        """Return minSdkVersion from .note.android.ident (NT_ANDROID_TYPE_IDENT = 1)."""
        raw = self.section(".note.android.ident")
        pos = 0
        while pos + 12 <= len(raw):
            namesz, descsz, ntype = struct.unpack_from("<III", raw, pos)
            pos += 12
            name = raw[pos:pos + namesz]
            pos += (namesz + 3) & ~3
            desc = raw[pos:pos + descsz]
            pos += (descsz + 3) & ~3
            if name.rstrip(b"\x00") == b"Android" and ntype == 1 and len(desc) >= 4:
                return struct.unpack_from("<I", desc, 0)[0]
        return None

    def dynsyms(self) -> list:
        dynsym = next((s for s in self.shdrs if s["type"] == SHT_DYNSYM), None)
        if dynsym is None:
            raise ValueError(f"no .dynsym section in {self.path}")
        strtab = self.shdrs[dynsym["link"]]
        str_start = strtab["offset"]
        str_end = str_start + strtab["size"]
        entsize = dynsym["entsize"] or 24
        result = []
        for off in range(dynsym["offset"], dynsym["offset"] + dynsym["size"], entsize):
            st_name, st_info, _other, st_shndx, _value, _size = struct.unpack_from("<IBBHQQ", self.data, off)
            name = _cstr(self.data, str_start + st_name, str_end) if st_name else ""
            result.append({
                "name": name.split("@", 1)[0],
                "bind": st_info >> 4,
                "type": st_info & 0xF,
                "defined": st_shndx != 0,
            })
        return result

    def defined_exports(self) -> set:
        return {s["name"] for s in self.dynsyms() if s["defined"] and s["name"]}

    def strong_undefined(self) -> set:
        return {s["name"] for s in self.dynsyms() if not s["defined"] and s["bind"] != 2 and s["name"]}


def load_and_check_basic(path: Path, min_sdk: int = 29) -> tuple:
    try:
        elf = ElfImage(path)
    except Exception as error:  # noqa: BLE001
        return None, [f"{Path(path).name}: {error}"]
    problems = []
    label = Path(path).name
    if elf.e_machine != EM_AARCH64 or elf.e_type != ET_DYN:
        problems.append(f"{label}: 不是 AArch64 ET_DYN (machine={elf.e_machine}, type={elf.e_type})")
    if not elf.loads:
        problems.append(f"{label}: 没有 PT_LOAD")
    for seg in elf.loads:
        if seg["align"] != 16384 or (seg["vaddr"] - seg["offset"]) % 16384 != 0:
            problems.append(f"{label}: PT_LOAD 未按 16KB 对齐/同余 (align=0x{seg['align']:x})")
    actual_sdk = elf.android_min_sdk()
    if actual_sdk is None or actual_sdk != min_sdk:
        problems.append(f"{label}: .note.android.ident minSdk 期望 {min_sdk}，实际 {actual_sdk}")
    # Use the repository's exact 16KB / RELRO page-sharing rule as well.
    try:
        import sys
        py_root = Path(__file__).resolve().parents[2] / "android" / "app" / "src" / "main" / "python"
        if str(py_root) not in sys.path:
            sys.path.insert(0, str(py_root))
        import zcode_runner  # noqa: E402
        relro_problem = zcode_runner._elf_load_problem(str(path), 16384)
        if relro_problem:
            problems.append(f"{label}: 16KB RELRO 检查失败：{relro_problem}")
    except Exception as error:  # noqa: BLE001
        problems.append(f"{label}: 无法运行仓库 16KB 判定：{error}")
    return elf, problems


def check_poppler_elfs(jni_dir: Path, libcxx_path: Path, sysroot_lib_dir: Path = None) -> list:
    """Verify libpoppler.so, libzc{pdftotext,pdftoppm,pdfinfo}.so and optional wrapper in jni_dir."""
    jni_dir = Path(jni_dir)
    problems = []
    names = ["libpoppler.so", "libzcpdftotext.so", "libzcpdftoppm.so", "libzcpdfinfo.so"]
    images = {}
    for name in names:
        path = jni_dir / name
        if path.is_symlink() or not path.is_file():
            problems.append(f"缺少普通 ELF 文件 {path}")
            continue
        elf, basic_problems = load_and_check_basic(path)
        problems.extend(basic_problems)
        if elf is not None:
            images[name] = elf

    # Wrapper is optional for early Poppler-only cross-build staging, required in full repo checks via caller.
    wrapper_path = jni_dir / "libzcpopplerwrap.so"
    if wrapper_path.is_file() or wrapper_path.is_symlink():
        elf, basic_problems = load_and_check_basic(wrapper_path)
        problems.extend(basic_problems)
        if elf is not None:
            images["libzcpopplerwrap.so"] = elf
            if elf.interp != "/system/bin/linker64" or not (elf.flags1 & DF_1_PIE):
                problems.append("libzcpopplerwrap.so: 必须是 INTERP=/system/bin/linker64 且 DF_1_PIE 的 PIE")
            if elf.soname is not None or elf.runpath not in ("$ORIGIN", None) or elf.rpath is not None:
                problems.append(f"libzcpopplerwrap.so: SONAME/RUNPATH/RPATH 不对 (soname={elf.soname}, runpath={elf.runpath}, rpath={elf.rpath})")
            allowed_w_needed = {"libm.so", "libdl.so", "libc.so"}
            if set(elf.needed) - allowed_w_needed:
                problems.append(f"libzcpopplerwrap.so: 不允许的动态依赖 {elf.needed}")
            raw = elf.data
            if b"ZCODE_POPPLER_TEST" in raw or b"ZCODE_POPPLER_TESTING" in raw:
                problems.append("libzcpopplerwrap.so: 生产二进制中泄露了 ZCODE_POPPLER_TEST* 测试宏/环境变量字符串")
            w_undef = elf.strong_undefined()
            for required_sym in ("prctl", "setrlimit", "setpgid", "poll"):
                if required_sym not in w_undef:
                    problems.append(f"libzcpopplerwrap.so: 缺少必需 libc 符号引用 {required_sym}（PDEATHSIG/监控未编入？）")
            if b"PR_SET_PDEATHSIG failed" not in raw or b"setrlimit failed" not in raw:
                problems.append("libzcpopplerwrap.so: 缺少 PDEATHSIG 或 setrlimit 失败关闭标记字符串（实现未编入）")

    providers = {}
    try:
        if libcxx_path and Path(libcxx_path).is_file():
            providers["libc++_shared.so"] = ElfImage(libcxx_path).defined_exports()
        else:
            problems.append(f"找不到 App libc++_shared.so 做符号闭包核对：{libcxx_path}")
    except Exception as error:  # noqa: BLE001
        problems.append(f"读取 libc++_shared.so 失败：{error}")
    if sysroot_lib_dir is not None:
        sysroot_lib_dir = Path(sysroot_lib_dir)
        for sysname in ("libz.so", "libm.so", "libdl.so", "libc.so"):
            sys_path = sysroot_lib_dir / sysname
            if sys_path.is_file():
                try:
                    providers[sysname] = ElfImage(sys_path).defined_exports()
                except Exception as error:  # noqa: BLE001
                    problems.append(f"读取 sysroot {sysname} 失败：{error}")
            else:
                problems.append(f"sysroot 缺 {sysname}（在 {sysroot_lib_dir}）")
    if "libpoppler.so" in images:
        providers["libpoppler.so"] = images["libpoppler.so"].defined_exports()

    for name, elf in images.items():
        if name == "libpoppler.so":
            if elf.soname != "libpoppler.so":
                problems.append(f"{name}: SONAME 应为 libpoppler.so，实际 {elf.soname}")
            allowed = {"libz.so", "libm.so", "libdl.so", "libc.so", "libc++_shared.so"}
            if set(elf.needed) - allowed:
                problems.append(f"{name}: 意外的 DT_NEEDED {elf.needed}")
            if elf.runpath != "$ORIGIN" or elf.rpath is not None:
                problems.append(f"{name}: RUNPATH 必须严格是 $ORIGIN 且无 RPATH，实际 runpath={elf.runpath!r} rpath={elf.rpath!r}")
            if b"ZCODE_POPPLER_DATA" not in elf.data or b"/zcode/poppler" not in elf.data:
                problems.append("libpoppler.so: 未同时包含 ZCODE_POPPLER_DATA 和 /zcode/poppler（补丁没编进去？）")
            if b"GlobalParams::findSystemFontFileForFamilyAndStyle not implemented for this platform" in elf.data:
                problems.append("libpoppler.so: 不是 fontconfig 字体后端（含未实现桩字符串）")
            undef_names = {s["name"] for s in elf.dynsyms() if not s["defined"] and s["name"]}
            if any(s.startswith("Fc") for s in undef_names):
                problems.append("libpoppler.so: 有未静态链入的 Fc* 未定义符号")
            if any(s.startswith("XML_") for s in undef_names):
                problems.append("libpoppler.so: 有未静态链入的 XML_* 未定义符号")
            if any(s.startswith("AFontMatcher_") for s in undef_names):
                problems.append("libpoppler.so: 有 AFontMatcher_* 未定义符号")
        elif name.startswith("libzc") and name != "libzcpopplerwrap.so":
            if elf.soname is not None:
                problems.append(f"{name}: PIE 工具不应有 SONAME：{elf.soname}")
            if elf.interp != "/system/bin/linker64" or not (elf.flags1 & DF_1_PIE):
                problems.append(f"{name}: 必须是 /system/bin/linker64 + DF_1_PIE")
            allowed = {"libpoppler.so", "libz.so", "libm.so", "libdl.so", "libc.so", "libc++_shared.so"}
            if set(elf.needed) - allowed or "libpoppler.so" not in elf.needed:
                problems.append(f"{name}: DT_NEEDED 集合不对：{elf.needed}")
            if elf.runpath != "$ORIGIN" or elf.rpath is not None:
                problems.append(f"{name}: RUNPATH 必须严格是 $ORIGIN 且无 RPATH，实际 runpath={elf.runpath!r} rpath={elf.rpath!r}")

        # Strong undefined symbol closure across direct DT_NEEDED providers (or sysroot libc fallback).
        available = set()
        for needed_name in elf.needed:
            if needed_name in providers:
                available |= providers[needed_name]
            elif needed_name not in ("libz.so", "libm.so", "libdl.so", "libc.so"):
                problems.append(f"{name}: 依赖 {needed_name} 不在符号闭包核对提供方里")
        if sysroot_lib_dir is not None and providers:
            missing = sorted(elf.strong_undefined() - available)
            if missing:
                problems.append(f"{name}: 有 {len(missing)} 个强未定义符号在直接依赖中解析不到，前几个：{missing[:10]}")
    return problems
