#!/usr/bin/env python3
"""构建并打包精简的 Android/arm64 GDB 18.1（无 Python/Guile/debuginfod，保留 MI）。

用法：
    python3 -I tools/build-gdb.py [--work-dir DIR] [--ndk DIR]
    python3 -I tools/build-gdb.py --check

产物：
  android/prebuilts/jniLibs/arm64-v8a/libzcgdb.so   GDB 本体（静态链接 libc++/GMP/MPFR，只依赖 bionic 系统库）
  android/app/src/main/assets/gdb/gdb-runtime.tar.xz  GDB 数据（syscalls XML + libthread_db.so.1）
  android/app/src/main/assets/gdb/gdb-version.txt     首行是 gdb-runtime.tar.xz 的 sha256
  android/app/src/main/assets/gdb/SOURCES.txt         来源、补丁、构建参数、产物校验值
  android/app/src/main/assets/gdb/gdb-manifest.json   机器可读的固定清单（--check 用）
  android/app/src/main/assets/gdb/LICENSES/           GDB / GMP / MPFR / NDK 许可文本

固定输入：
  - GDB 18.1（GNU 官方源码，sha256 见 GDB_SHA256）
  - GMP 6.3.0、MPFR 4.2.1（均从 GNU 官方镜像下载并核对 sha256）
  - Termux libthread-db 22-2（只取 bionic 的 libthread_db.so，作为 GDB 运行时 dlopen 用）
  - tools/gdb/patches/ 下的两个显式补丁（eintr.h 编译修复、bionic thread_db 诊断检查）

不修改 tools/native/guard.c / run.c / ldlaunch.c / zctool.c / cli-policy.h；不把 GDB 放进
files/bin，不提供 shell 函数。GDB 的隔离由同目录的 libzcgdbfs.so 完成（tools/native/gdb-sandbox.c）。

下载只写到独立的 --work-dir（默认 ~/zcode-gdb-build）。写共享产物（jniLibs、assets、SHA256SUMS.txt）时
按仓库约定使用 /tmp/zcode-android-native-build.lock 串行化；--check 只读，不拿锁。
"""
import argparse
import hashlib
import io
import json
import lzma
import os
import platform
import shutil
import struct
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JNI = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
ASSETS = ROOT / "android" / "app" / "src" / "main" / "assets" / "gdb"
TAR = ASSETS / "gdb-runtime.tar.xz"
VERSION_FILE = ASSETS / "gdb-version.txt"
SOURCES = ASSETS / "SOURCES.txt"
MANIFEST = ASSETS / "gdb-manifest.json"
LICENSES = ASSETS / "LICENSES"
PATCH_DIR = ROOT / "tools" / "gdb" / "patches"

GDB_VERSION = "18.1"
GDB_SHA256 = "cd9fc3fe2b47743840e42c1592d3d87f8302eb18639c0b8b4ba0898002e2348f"
GDB_URLS = [
    "https://mirrors.tuna.tsinghua.edu.cn/gnu/gdb/gdb-18.1.tar.xz",
    "https://mirrors.kernel.org/gnu/gdb/gdb-18.1.tar.xz",
]
GMP_VERSION = "6.3.0"
GMP_SHA256 = "a3c2b80201b89e68616f4ad30bc66aee4927c3ce50e33929ca819d5c43538898"
GMP_URLS = [
    "https://mirrors.tuna.tsinghua.edu.cn/gnu/gmp/gmp-6.3.0.tar.xz",
    "https://mirrors.kernel.org/gnu/gmp/gmp-6.3.0.tar.xz",
]
MPFR_VERSION = "4.2.1"
MPFR_SHA256 = "277807353a6726978996945af13e52829e3abd7a9a5b7fb2793894e18f1fcbb2"
MPFR_URLS = [
    "https://mirrors.tuna.tsinghua.edu.cn/gnu/mpfr/mpfr-4.2.1.tar.xz",
    "https://mirrors.kernel.org/gnu/mpfr/mpfr-4.2.1.tar.xz",
]
THREAD_DB_VERSION = "22-2"
THREAD_DB_SHA256 = "a172b8fc4a2bd7b7e5aae274e5bcd59215292639db7fb987fcc97a9f60f7f9cb"
THREAD_DB_URLS = [
    "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/pool/main/libt/libthread-db/libthread-db_22-2_aarch64.deb",
    "https://packages.termux.dev/apt/termux-main/pool/main/libt/libthread-db/libthread-db_22-2_aarch64.deb",
]
PATCHES = ["0001-gdbsupport-eintr-open.patch", "0002-android-thread-db-diagnostics.patch"]
NDK_VERSION = "27.2.12479018"
MTIME = 1767225600  # 2026-01-01T00:00:00Z
ALLOWED_NEEDED = {"libc.so", "libm.so", "libdl.so", "libz.so"}
LOCK = Path("/tmp/zcode-android-native-build.lock")


def log(message):
    print(message, flush=True)


def file_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(urls, target, expected_sha):
    target = Path(target)
    if target.is_file() and file_sha256(target) == expected_sha:
        log(f"cache: {target.name} ({expected_sha[:16]})")
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    last = None
    for url in urls:
        tmp = target.with_name(target.name + ".part")
        try:
            log(f"download: {url}")
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-gdb-build"})
            with urllib.request.urlopen(request, timeout=180) as response, tmp.open("wb") as output:
                shutil.copyfileobj(response, output)
            got = file_sha256(tmp)
            if got != expected_sha:
                tmp.unlink()
                last = f"{url}: sha256 {got} != {expected_sha}"
                log(last)
                continue
            tmp.replace(target)
            log(f"ok: {target.name} sha256 {got}")
            return target
        except Exception as error:  # noqa: BLE001
            last = f"{url}: {error}"
            log(last)
            try:
                tmp.unlink()
            except OSError:
                pass
    raise SystemExit(f"下载失败：{target.name}（{last}）")


def safe_extract(archive, destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:xz") as tar:
        for member in tar.getmembers():
            name = member.name
            if name.startswith("/") or ".." in Path(name).parts:
                raise SystemExit(f"压缩包里有不安全的路径：{name}")
            if member.issym() or member.islnk():
                raise SystemExit(f"源码包里有链接，拒绝解压：{name}")
        tar.extractall(destination)


def run(command, cwd=None, env=None, logfile=None):
    logfile = Path(logfile)
    logfile.parent.mkdir(parents=True, exist_ok=True)
    with logfile.open("w", encoding="utf-8", errors="replace") as output:
        result = subprocess.run(command, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT)
    if result.returncode != 0:
        tail = logfile.read_text(encoding="utf-8", errors="replace").splitlines()[-80:]
        raise SystemExit(f"命令失败（{result.returncode}）：{' '.join(str(x) for x in command)}\n" + "\n".join(tail))
    return logfile


def elf_info(data):
    if data[:4] != b"\x7fELF":
        raise SystemExit("不是 ELF")
    if struct.unpack_from("<H", data, 18)[0] != 183:
        raise SystemExit("不是 AArch64")
    if data[4] != 2:
        raise SystemExit("不是 ELF64")
    e_type = struct.unpack_from("<H", data, 16)[0]
    e_phoff = struct.unpack_from("<Q", data, 32)[0]
    e_phentsize = struct.unpack_from("<H", data, 54)[0]
    e_phnum = struct.unpack_from("<H", data, 56)[0]
    programs = []
    for index in range(e_phnum):
        off = e_phoff + index * e_phentsize
        p_type = struct.unpack_from("<I", data, off)[0]
        p_flags = struct.unpack_from("<I", data, off + 4)[0]
        p_offset = struct.unpack_from("<Q", data, off + 8)[0]
        p_filesz = struct.unpack_from("<Q", data, off + 32)[0]
        p_align = struct.unpack_from("<Q", data, off + 48)[0]
        programs.append((p_type, p_flags, p_offset, p_filesz, p_align))
    interp = None
    for p_type, _, p_offset, p_filesz, _ in programs:
        if p_type == 3:
            interp = data[p_offset:p_offset + p_filesz].rstrip(b"\0").decode("ascii", "replace")
    aligns = [p[4] for p in programs if p[0] == 1]
    if not aligns or min(aligns) < 0x4000:
        raise SystemExit(f"LOAD 对齐不到 16KB：{aligns}")
    needed = elf_needed(data)
    return {"type": e_type, "interp": interp, "aligns": aligns, "needed": sorted(needed)}


def elf_needed(data):
    e_shoff = struct.unpack_from("<Q", data, 40)[0]
    e_shentsize = struct.unpack_from("<H", data, 58)[0]
    e_shnum = struct.unpack_from("<H", data, 60)[0]
    sections = []
    for index in range(e_shnum):
        off = e_shoff + index * e_shentsize
        sections.append({
            "type": struct.unpack_from("<I", data, off + 4)[0],
            "offset": struct.unpack_from("<Q", data, off + 24)[0],
            "size": struct.unpack_from("<Q", data, off + 32)[0],
            "link": struct.unpack_from("<I", data, off + 40)[0],
            "entsize": struct.unpack_from("<Q", data, off + 56)[0],
        })
    dyn = next((section for section in sections if section["type"] == 6), None)
    if not dyn:
        return set()
    strings = sections[dyn["link"]]
    strtab = data[strings["offset"]:strings["offset"] + strings["size"]]
    result = set()
    for off in range(dyn["offset"], dyn["offset"] + dyn["size"], 16):
        tag, value = struct.unpack_from("<qQ", data, off)
        if tag == 0:
            break
        if tag == 1:
            end = strtab.find(b"\0", value)
            scalar = strtab[value:end].decode("utf-8", "replace")
            result.add(scalar)
    return result


def check_gdb_elf(path):
    info = elf_info(path.read_bytes())
    if info["type"] != 3:
        raise SystemExit(f"{path.name} 不是 PIE / 共享库")
    if info["interp"] != "/system/bin/linker64":
        raise SystemExit(f"{path.name} 的加载器不是 /system/bin/linker64：{info['interp']!r}")
    extra = set(info["needed"]) - ALLOWED_NEEDED
    if extra:
        raise SystemExit(f"{path.name} 还依赖非系统库：{sorted(extra)}")
    data = path.read_bytes()
    if b"com.termux" in data:
        raise SystemExit(f"{path.name} 里还有 Termux 路径")
    return info


def check_sandbox_elf(path):
    info = elf_info(path.read_bytes())
    if info["type"] != 3:
        raise SystemExit(f"{path.name} 不是共享库")
    if info["interp"] is not None:
        raise SystemExit(f"{path.name} 不应有 PT_INTERP")
    extra = set(info["needed"]) - {"libc.so", "libdl.so"}
    if extra:
        raise SystemExit(f"{path.name} 还依赖：{sorted(extra)}")
    return info


def find_ndk(explicit=None):
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    if os.environ.get("ANDROID_NDK_HOME"):
        candidates.append(Path(os.environ["ANDROID_NDK_HOME"]))
    if os.environ.get("ANDROID_HOME"):
        candidates.append(Path(os.environ["ANDROID_HOME"]) / "ndk" / NDK_VERSION)
    candidates.append(Path.home() / "Library" / "Android" / "sdk" / "ndk" / NDK_VERSION)
    for path in candidates:
        if (path / "toolchains" / "llvm" / "prebuilt").is_dir():
            return path
    raise SystemExit("找不到 NDK 27.2；用 --ndk 指定")


def toolchain(ndk):
    prebuilt = ndk / "toolchains" / "llvm" / "prebuilt"
    host = "darwin-x86_64" if platform.system() == "Darwin" else "linux-x86_64"
    tc = prebuilt / host / "bin"
    if not tc.is_dir():
        choices = list(prebuilt.iterdir())
        if not choices:
            raise SystemExit("NDK 里没有 toolchain")
        tc = choices[0] / "bin"
    make = ndk / "prebuilt" / host / "bin" / "make"
    if not make.is_file():
        make = Path(shutil.which("gmake") or shutil.which("make") or "/usr/bin/make")
    return tc, make


def base_env(tc):
    env = os.environ.copy()
    env["CC"] = str(tc / "aarch64-linux-android29-clang")
    env["CXX"] = str(tc / "aarch64-linux-android29-clang++")
    env["AR"] = str(tc / "llvm-ar")
    env["RANLIB"] = str(tc / "llvm-ranlib")
    env["STRIP"] = str(tc / "llvm-strip")
    env["SOURCE_DATE_EPOCH"] = str(MTIME)
    return env


def build_gmp_mpfr(work, env, make, logdir):
    prefix = work / "prefix"
    gmp_source = work / "src" / "gmp-6.3.0"
    mpfr_source = work / "src" / "mpfr-4.2.1"
    if not gmp_source.is_dir() or not mpfr_source.is_dir():
        raise SystemExit("缺少 GMP/MPFR 源码")
    gmp_build = work / "build-gmp"
    mpfr_build = work / "build-mpfr"
    for directory in [gmp_build, mpfr_build]:
        if directory.exists():
            shutil.rmtree(directory)
        directory.mkdir(parents=True)
    cenv = env.copy()
    cenv["CFLAGS"] = f"-O2 -fPIC -ffile-prefix-map={gmp_source}=gmp-6.3.0 -fmacro-prefix-map={gmp_source}=gmp-6.3.0"
    cenv["LDFLAGS"] = "-Wl,-z,max-page-size=16384"
    run([str(gmp_source / "configure"), "--host=aarch64-linux-android", "--disable-shared", "--enable-static",
         "--with-pic", f"--prefix={prefix}"], cwd=gmp_build, env=cenv, logfile=logdir / "gmp-configure.log")
    run([str(make), "-j", str(os.cpu_count() or 4)], cwd=gmp_build, env=cenv, logfile=logdir / "gmp-make.log")
    run([str(make), "install"], cwd=gmp_build, env=cenv, logfile=logdir / "gmp-install.log")
    cenv2 = env.copy()
    cenv2["CFLAGS"] = f"-O2 -fPIC -ffile-prefix-map={mpfr_source}=mpfr-4.2.1 -fmacro-prefix-map={mpfr_source}=mpfr-4.2.1"
    cenv2["LDFLAGS"] = "-Wl,-z,max-page-size=16384"
    run([str(mpfr_source / "configure"), "--host=aarch64-linux-android", "--disable-shared", "--enable-static",
         f"--prefix={prefix}", f"--with-gmp={prefix}"], cwd=mpfr_build, env=cenv2, logfile=logdir / "mpfr-configure.log")
    run([str(make), "-j", str(os.cpu_count() or 4)], cwd=mpfr_build, env=cenv2, logfile=logdir / "mpfr-make.log")
    run([str(make), "install"], cwd=mpfr_build, env=cenv2, logfile=logdir / "mpfr-install.log")


def build_gdb(work, ndk, make, logdir):
    tc, _ = toolchain(ndk)
    source = work / "src" / "gdb-18.1"
    build = work / "build-gdb"
    prefix = work / "prefix"
    if build.exists():
        shutil.rmtree(build)
    build.mkdir(parents=True)
    env = base_env(tc)
    env["CPPFLAGS"] = f"-I{prefix}/include"
    env["CFLAGS"] = f"-O2 -fPIC -I{prefix}/include -ffile-prefix-map={source}=gdb-18.1 -fmacro-prefix-map={source}=gdb-18.1"
    env["CXXFLAGS"] = f"-O2 -fPIC -std=gnu++17 -I{prefix}/include -ffile-prefix-map={source}=gdb-18.1 -fmacro-prefix-map={source}=gdb-18.1"
    env["LDFLAGS"] = "-Wl,-z,max-page-size=16384 -static-libstdc++"
    env["ac_cv_func_getpwent"] = "no"
    env["ac_cv_func_getpwnam"] = "no"
    for key, value in {
        "gl_cv_func_gettimeofday_clobber": "no",
        "gl_cv_func_gettimeofday_posix_signature": "yes",
        "gl_cv_func_realpath_works": "yes",
        "gl_cv_func_lstat_dereferences_slashed_symlink": "yes",
        "gl_cv_func_memchr_works": "yes",
        "gl_cv_func_stat_file_slash": "yes",
        "gl_cv_func_frexp_no_libm": "no",
        "gl_cv_func_strerror_0_works": "yes",
        "gl_cv_func_working_strerror": "yes",
        "gl_cv_func_getcwd_path_max": "yes",
    }.items():
        env[key] = value
    run([str(source / "configure"),
         "--host=aarch64-linux-android", "--target=aarch64-linux-android",
         "--prefix=/data/user/0/com.tangzhuo.zcode.android/files/gdb",
         "--disable-shared", "--disable-werror", "--disable-nls", "--disable-sim",
         "--disable-gdb-compile", "--disable-source-highlight",
         "--without-python", "--without-guile", "--without-debuginfod",
         "--with-expat=no", "--without-lzma", "--without-zstd",
         "--with-auto-load-safe-path=/nonexistent", "--with-auto-load-dir=/nonexistent",
         "--with-system-zlib", f"--with-gmp={prefix}", f"--with-mpfr={prefix}"],
        cwd=build, env=env, logfile=logdir / "gdb-configure.log")
    run([str(make), "-j", str(os.cpu_count() or 4), "all-gdb"], cwd=build, env=env, logfile=logdir / "gdb-make.log")
    config_h = (build / "gdb" / "config.h").read_text(encoding="utf-8", errors="replace")
    if "#define HAVE_THREAD_DB_H 1" not in config_h:
        raise SystemExit("GDB 没有用 bionic 的 <thread_db.h> 配置（HAVE_THREAD_DB_H 没开）")
    if '#define AUTO_LOAD_DIR "/nonexistent"' not in config_h or '#define AUTO_LOAD_SAFE_PATH "/nonexistent"' not in config_h:
        raise SystemExit("GDB 的 auto-load 目录/安全路径没有钉到 /nonexistent")
    built = build / "gdb" / "gdb"
    if not built.is_file():
        raise SystemExit("GDB 构建后没有 build/gdb/gdb")
    stripped = work / "gdb-stripped"
    shutil.copyfile(built, stripped)
    subprocess.run([str(tc / "llvm-strip"), "--strip-unneeded", str(stripped)], check=True)
    return stripped, build


def read_deb_member(path, wanted):
    blob = Path(path).read_bytes()
    if not blob.startswith(b"!<arch>\n"):
        raise SystemExit("不是 .deb/ar 归档")
    offset = 8
    while offset + 60 <= len(blob):
        header = blob[offset:offset + 60]
        name = header[:16].decode("ascii", "replace").strip().rstrip("/")
        size = int(header[48:58].decode("ascii", "replace").strip())
        start = offset + 60
        if name.startswith("data.tar"):
            with lzma.open(io.BytesIO(blob[start:start + size])) as stream, tarfile.open(fileobj=stream, mode="r|") as tar:
                for member in tar:
                    if member.isfile() and member.name.endswith(wanted):
                        return tar.extractfile(member).read()
        offset = start + size + (size % 2)
    raise SystemExit(f"deb 里没有 {wanted}")


def pack_runtime(entries):
    entries = sorted(entries, key=lambda entry: entry["name"])
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        directories = set()
        for entry in entries:
            parent = str(Path(entry["name"]).parent)
            parts = []
            for part in parent.split("/"):
                if part in ("", "."):
                    continue
                parts.append(part)
                name = "/".join(parts)
                if name not in directories:
                    directories.add(name)
                    info = tarfile.TarInfo(name)
                    info.type = tarfile.DIRTYPE
                    info.mode = 0o755
                    info.mtime = MTIME
                    info.uid = info.gid = 0
                    tar.addfile(info)
            info = tarfile.TarInfo(entry["name"])
            info.type = tarfile.REGTYPE
            info.mode = entry.get("mode", 0o644)
            info.size = len(entry["data"])
            info.mtime = MTIME
            info.uid = info.gid = 0
            tar.addfile(info, io.BytesIO(entry["data"]))
    return lzma.compress(raw.getvalue(), format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64,
                         preset=9 | lzma.PRESET_EXTREME)


def runtime_entries(build, thread_db):
    entries = []
    syscalls = build / "gdb" / "data-directory" / "syscalls"
    if not syscalls.is_dir():
        raise SystemExit(f"GDB 构建没有生成 syscalls 数据：{syscalls}")
    for path in sorted(syscalls.rglob("*")):
        if path.is_file():
            entries.append({"name": "share/gdb/syscalls/" + path.relative_to(syscalls).as_posix(),
                            "data": path.read_bytes(), "mode": 0o644})
    entries.append({"name": "lib/libthread_db.so.1", "data": thread_db, "mode": 0o755})
    return entries


def copy_licenses(work, ndk):
    LICENSES.mkdir(parents=True, exist_ok=True)
    mapping = {
        "GDB-GPL-3.0.txt": work / "src" / "gdb-18.1" / "gdb" / "COPYING",
        "GMP-COPYING.LESSERv3.txt": work / "src" / "gmp-6.3.0" / "COPYING.LESSERv3",
        "GMP-COPYINGv3.txt": work / "src" / "gmp-6.3.0" / "COPYINGv3",
        "GMP-COPYINGv2.txt": work / "src" / "gmp-6.3.0" / "COPYINGv2",
        "MPFR-COPYING.LESSER.txt": work / "src" / "mpfr-4.2.1" / "COPYING.LESSER",
        "MPFR-COPYING.txt": work / "src" / "mpfr-4.2.1" / "COPYING",
        "NDK-NOTICE.txt": ndk / "NOTICE",
    }
    for name, source in mapping.items():
        if not source.is_file():
            raise SystemExit(f"缺少许可文本：{source}")
        (LICENSES / name).write_bytes(source.read_bytes())
    (LICENSES / "README.txt").write_text(
        "GDB 18.1 / GMP 6.3.0 / MPFR 4.2.1 / Termux libthread-db 22-2 的许可文本。\n"
        "GDB 本体按 GPL-3.0-or-later 分发；GMP 按 LGPL-3.0-or-later/GPL-2.0-or-later 双许可；"
        "MPFR 按 LGPL-3.0-or-later；NDK 静态链接的 libc++/compiler-rt 及 libthread_db 的许可见 NDK-NOTICE.txt。\n"
        "对应源码获取地址和校验值见 ../SOURCES.txt。\n",
        encoding="utf-8",
    )


def write_manifest(binary_info, runtime_sha, runtime_bytes, thread_db_sha, patch_hashes):
    payload = {
        "gdbVersion": GDB_VERSION,
        "source": {"gdb": GDB_URLS, "gmp": GMP_URLS, "mpfr": MPFR_URLS, "libthread_db": THREAD_DB_URLS},
        "sourceSha256": {"gdb": GDB_SHA256, "gmp": GMP_SHA256, "mpfr": MPFR_SHA256, "libthread_db": THREAD_DB_SHA256},
        "patches": patch_hashes,
        "features": {
            "python": False,
            "guile": False,
            "debuginfod": False,
            "expat": False,
            "lzma": False,
            "zstd": False,
            "mi": True,
            "static_libcxx": True,
            "static_gmp_mpfr": True,
            "bionic_thread_db_header": True,
        },
        "autoLoad": {"safePath": "/nonexistent", "dir": "/nonexistent"},
        "artifacts": {
            "jniLibs/arm64-v8a/libzcgdb.so": {"sha256": file_sha256(JNI / "libzcgdb.so"),
                                                "bytes": (JNI / "libzcgdb.so").stat().st_size},
            "assets/gdb/gdb-runtime.tar.xz": {"sha256": runtime_sha, "bytes": runtime_bytes},
        },
        "libthread_db": {"sha256": thread_db_sha},
        "gdbElf": binary_info,
    }
    MANIFEST.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_sources(binary_info, runtime_sha, runtime_bytes, thread_db_sha, patch_hashes):
    lines = [
        "GDB 18.1（精简版，Android arm64）来源、补丁和校验值。由 tools/build-gdb.py 生成，不要手改。",
        "",
        "来源：",
        f"  GDB {GDB_VERSION}  https://www.gnu.org/software/gdb/  sha256 {GDB_SHA256}",
        f"  GMP {GMP_VERSION}  https://gmplib.org/  sha256 {GMP_SHA256}（静态链接）",
        f"  MPFR {MPFR_VERSION}  https://www.mpfr.org/  sha256 {MPFR_SHA256}（静态链接）",
        f"  libthread-db {THREAD_DB_VERSION}（Termux bionic 包）  sha256 {THREAD_DB_SHA256}",
        "    （取其 libthread_db.so 作为运行时 dlopen 库，取 thread_db.h 供 GDB 配置时使用 bionic 结构布局）",
        "  编译器：NDK 27.2.12479018 / aarch64-linux-android29-clang 18.0.3",
        "",
        "补丁（显式存放在 tools/gdb/patches/）：",
    ]
    for name, digest in patch_hashes.items():
        lines.append(f"  {digest}  tools/gdb/patches/{name}")
        if name == "0001-gdbsupport-eintr-open.patch":
            lines.append("    原因：bionic 的 open() 声明形式让 gdb::handle_eintr 的函数模板推导失败；"
                         "只把两参数 open 包装换成同样的 EINTR 循环。")
        if name == "0002-android-thread-db-diagnostics.patch":
            lines.append("    原因：使用 bionic libthread_db 的结构体布局（没有 glibc 的 th_ta_p/ti_ta_p）；"
                         "只关掉 maint check libthread-db 里依赖这些字段的一致性检查，正常线程路径不变。")
    lines += [
        "",
        "构建配置（没有 Python / Guile / debuginfod / expat / lzma / zstd；保留 GDB/MI）：",
        "  --disable-shared --disable-werror --disable-nls --disable-sim",
        "  --disable-gdb-compile --disable-source-highlight",
        "  --without-python --without-guile --without-debuginfod",
        "  --with-expat=no --without-lzma --without-zstd --with-system-zlib",
        "  --with-auto-load-safe-path=/nonexistent --with-auto-load-dir=/nonexistent",
        "  --with-gmp=<prefix> --with-mpfr=<prefix>",
        "  LDFLAGS += -Wl,-z,max-page-size=16384 -static-libstdc++",
        "  CC/CXX += -ffile-prefix-map=<source>=gdb-18.1 -fmacro-prefix-map=<source>=gdb-18.1",
        "  CFLAGS/CXXFLAGS = -O2 -fPIC；CXXFLAGS 另有 -std=gnu++17",
        "",
        "产物：",
        f"  {file_sha256(JNI / 'libzcgdb.so')}  jniLibs/arm64-v8a/libzcgdb.so  ({(JNI / 'libzcgdb.so').stat().st_size} bytes)",
        f"  {runtime_sha}  assets/gdb/gdb-runtime.tar.xz  ({runtime_bytes} bytes)",
        f"  {thread_db_sha}  assets/gdb/gdb-runtime.tar.xz#lib/libthread_db.so.1",
        f"  GDB ELF NEEDED: {binary_info['needed']}",
        f"  GDB ELF INTERP: {binary_info['interp']}",
        "",
        "说明：",
        "  - GDB 本体静态链接 libc++、GMP、MPFR 和 compiler-rt builtins，运行时只依赖 bionic 的",
        "    libc.so / libm.so / libdl.so / libz.so（系统库），不依赖 libpython/libguile/libc++_shared。",
        "  - gdb-runtime.tar.xz 只带 share/gdb/syscalls/*.xml 和 lib/libthread_db.so.1；没有 Python/Guile 数据，",
        "    没有符号链接/硬链接，固定 mtime/uid/gid/顺序。",
        "  - 本包不提供 files/bin/gdb 链接或 shell 函数；GDB 只由引擎托管的调试 helper 以绝对路径启动，",
        "    文件访问和 ptrace 目标由 libzcgdbfs.so（tools/native/gdb-sandbox.c）约束。",
        "  - 许可：GDB GPL-3.0-or-later；GMP LGPL-3.0-or-later/GPL-2.0-or-later；MPFR LGPL-3.0-or-later；",
        "    libc++/compiler-rt/libthread_db 见 LICENSES/。",
    ]
    SOURCES.write_text("\n".join(lines) + "\n", encoding="utf-8")


def native_lock():
    class Lock:
        def __enter__(self):
            while True:
                try:
                    LOCK.mkdir()
                    return self
                except FileExistsError:
                    time.sleep(5)
        def __exit__(self, *args):
            try:
                LOCK.rmdir()
            except OSError:
                pass
    return Lock()


def check_all():
    for path in [TAR, VERSION_FILE, SOURCES, MANIFEST, JNI / "libzcgdb.so", JNI / "libzcgdbfs.so"]:
        if not path.is_file():
            raise SystemExit(f"缺少产物：{path}")
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if manifest.get("gdbVersion") != GDB_VERSION:
        raise SystemExit("gdb-manifest.json 的版本不对")
    if manifest.get("autoLoad") != {"safePath": "/nonexistent", "dir": "/nonexistent"}:
        raise SystemExit("gdb-manifest.json 的 auto-load 配置不是 /nonexistent")
    if manifest["sourceSha256"] != {"gdb": GDB_SHA256, "gmp": GMP_SHA256, "mpfr": MPFR_SHA256, "libthread_db": THREAD_DB_SHA256}:
        raise SystemExit("gdb-manifest.json 的源码 sha256 和脚本常量不一致")
    binary = JNI / "libzcgdb.so"
    binary_sha = file_sha256(binary)
    runtime_sha = file_sha256(TAR)
    if manifest["artifacts"]["jniLibs/arm64-v8a/libzcgdb.so"]["sha256"] != binary_sha:
        raise SystemExit("libzcgdb.so 和 gdb-manifest.json 对不上")
    if manifest["artifacts"]["assets/gdb/gdb-runtime.tar.xz"]["sha256"] != runtime_sha:
        raise SystemExit("gdb-runtime.tar.xz 和 gdb-manifest.json 对不上")
    if VERSION_FILE.read_text(encoding="utf-8").splitlines()[0].strip() != runtime_sha:
        raise SystemExit("gdb-version.txt 首行和 gdb-runtime.tar.xz 的 sha256 对不上")
    info = check_gdb_elf(binary)
    if info["needed"] != manifest["gdbElf"]["needed"] or info["interp"] != manifest["gdbElf"]["interp"]:
        raise SystemExit("libzcgdb.so 的 ELF 信息和 manifest 对不上")
    sandbox_info = check_sandbox_elf(JNI / "libzcgdbfs.so")
    if not sandbox_info["needed"]:
        raise SystemExit("libzcgdbfs.so 没有 NEEDED")
    # 规则/沙箱静态检查：不能把 guard.c 的内容复制进来；必须导出关键包装。
    symbols = subprocess.run([str(toolchain(find_ndk())[0] / "llvm-readelf"), "--dyn-syms", str(JNI / "libzcgdbfs.so")],
                             capture_output=True, text=True, check=True).stdout
    for symbol in ["open", "openat", "fopen", "execve", "ptrace", "realpath"]:
        if f" {symbol}$" not in symbols and f" {symbol}\n" not in symbols:
            raise SystemExit(f"libzcgdbfs.so 没有导出 {symbol}")
    # 数据包：无链接，必须有 syscalls/aarch64-linux.xml 和 libthread_db.so.1。
    names = {}
    with tarfile.open(TAR, "r:xz") as tar:
        for member in tar.getmembers():
            if member.issym() or member.islnk():
                raise SystemExit(f"gdb-runtime.tar.xz 里有链接：{member.name}")
            names[member.name] = member
    for required in ["share/gdb/syscalls/aarch64-linux.xml", "share/gdb/syscalls/gdb-syscalls.dtd",
                     "lib/libthread_db.so.1"]:
        if required not in names or not names[required].isfile():
            raise SystemExit(f"gdb-runtime.tar.xz 缺少 {required}")
    if any("python" in name.lower() or "guile" in name.lower() for name in names):
        raise SystemExit("gdb-runtime.tar.xz 里混进了 Python/Guile 数据")
    with tarfile.open(TAR, "r:xz") as tar:
        thread_db = tar.extractfile(names["lib/libthread_db.so.1"]).read()
    if hashlib.sha256(thread_db).hexdigest() != manifest["libthread_db"]["sha256"]:
        raise SystemExit("gdb-runtime.tar.xz 里的 libthread_db.so.1 和 manifest 对不上")
    if elf_info(thread_db)["needed"] != ["libc.so"]:
        raise SystemExit("libthread_db.so.1 的 NEEDED 不对")
    for name in ["GDB-GPL-3.0.txt", "GMP-COPYING.LESSERv3.txt", "MPFR-COPYING.LESSER.txt", "NDK-NOTICE.txt"]:
        if not (LICENSES / name).is_file():
            raise SystemExit(f"缺少许可文件：{name}")
    log(f"ok：GDB {GDB_VERSION} / {binary.stat().st_size} bytes / NEEDED {info['needed']} / "
        f"runtime {runtime_sha[:16]} / sandbox {JNI.joinpath('libzcgdbfs.so').stat().st_size} bytes")


def main():
    parser = argparse.ArgumentParser(description="构建精简 Android arm64 GDB 18.1")
    parser.add_argument("--work-dir", type=Path, default=Path.home() / "zcode-gdb-build")
    parser.add_argument("--ndk", type=Path, default=None)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        check_all()
        return 0

    work = args.work_dir.resolve()
    ndk = find_ndk(args.ndk)
    tc, make = toolchain(ndk)
    source_dir = work / "src"
    downloads = work / "downloads"
    logs = work / "logs"
    source_dir.mkdir(parents=True, exist_ok=True)
    downloads.mkdir(parents=True, exist_ok=True)
    logs.mkdir(parents=True, exist_ok=True)

    gdb_tar = download(GDB_URLS, downloads / f"gdb-{GDB_VERSION}.tar.xz", GDB_SHA256)
    gmp_tar = download(GMP_URLS, downloads / f"gmp-{GMP_VERSION}.tar.xz", GMP_SHA256)
    mpfr_tar = download(MPFR_URLS, downloads / f"mpfr-{MPFR_VERSION}.tar.xz", MPFR_SHA256)
    db_deb = download(THREAD_DB_URLS, downloads / f"libthread-db_{THREAD_DB_VERSION}_aarch64.deb", THREAD_DB_SHA256)

    for target in ["gdb-18.1", "gmp-6.3.0", "mpfr-4.2.1"]:
        path = source_dir / target
        if path.exists():
            shutil.rmtree(path)
    safe_extract(gdb_tar, source_dir)
    safe_extract(gmp_tar, source_dir)
    safe_extract(mpfr_tar, source_dir)
    patch_hashes = {}
    for name in PATCHES:
        patch = PATCH_DIR / name
        if not patch.is_file():
            raise SystemExit(f"缺少补丁：{patch}")
        patch_hashes[name] = file_sha256(patch)
        run(["patch", "-p1", "--forward", "--batch", "-i", str(patch)], cwd=source_dir / "gdb-18.1",
            env=os.environ.copy(), logfile=logs / f"patch-{name}.log")
    build_gmp_mpfr(work, base_env(tc), make, logs)
    thread_db_header = read_deb_member(db_deb, "thread_db.h")
    (work / "prefix" / "include").mkdir(parents=True, exist_ok=True)
    (work / "prefix" / "include" / "thread_db.h").write_bytes(thread_db_header)
    stripped, build = build_gdb(work, ndk, make, logs)

    thread_db = read_deb_member(db_deb, "libthread_db.so")
    thread_db_path = work / "libthread_db.so"
    thread_db_path.write_bytes(thread_db)
    thread_db_sha = file_sha256(thread_db_path)
    # 目录名需要 libthread_db.so.1 这个名字；内容就是包里的 libthread_db.so。
    entries = runtime_entries(build, thread_db)
    packed = pack_runtime(entries)
    runtime_sha = hashlib.sha256(packed).hexdigest()
    runtime_bytes = len(packed)

    with native_lock():
        JNI.mkdir(parents=True, exist_ok=True)
        ASSETS.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(stripped, JNI / "libzcgdb.so")
        (JNI / "libzcgdb.so").chmod(0o755)
        TAR.write_bytes(packed)
        VERSION_FILE.write_text(
            "\n".join([
                runtime_sha,
                f"gdb {GDB_VERSION} (GNU GDB)，aarch64-linux-android，精简版（无 Python/Guile/debuginfod，保留 MI）",
                "首行是 gdb-runtime.tar.xz 的 sha256（App 用前 16 位当 files/gdb/<版本>/ 的目录名）。",
                "生成：tools/build-gdb.py；来源、补丁和构建参数见 SOURCES.txt。",
            ]) + "\n",
            encoding="utf-8",
        )
        copy_licenses(work, ndk)
        binary_info = check_gdb_elf(JNI / "libzcgdb.so")
        write_manifest(binary_info, runtime_sha, runtime_bytes, thread_db_sha, patch_hashes)
        write_sources(binary_info, runtime_sha, runtime_bytes, thread_db_sha, patch_hashes)
        # 共享校验清单由现有脚本整份重写，不能手改。
        subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "jni-manifest.py")], check=True)
    log(f"完成：libzcgdb.so {file_sha256(JNI / 'libzcgdb.so')[:16]} / runtime {runtime_sha[:16]} / "
        f"patch {patch_hashes}")
    check_all()
    return 0


if __name__ == "__main__":
    sys.exit(main())
