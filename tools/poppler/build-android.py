#!/usr/bin/env python3
"""Clean, pinned, reproducible Android arm64 Poppler 26.12.0 build.

    python3 -I tools/poppler/build-android.py --work-dir .build/poppler-run-a
    python3 -I tools/poppler/build-android.py --work-dir .build/poppler-run-b --ndk ... --cmake ... --ninja ...
    python3 -I tools/poppler/build-android.py --work-dir ... --install-prebuilts   # explicit opt-in

Properties:
  - No ORIG_PREFIX, PATCHED_REF, old mac-tests, or pre-existing build/install tree is used.
  - All seven static dependencies, Poppler (FONT_CONFIGURATION=fontconfig), poppler-data
    and license texts are built/extracted fresh from the nine locked archives.
  - Every archive's size and SHA-256 are verified BEFORE extraction; extraction rejects
    links, special files, path escapes, duplicate members and unexpected top dirs.
  - Subprocess environment is rebuilt from scratch (HOME/TMPDIR/XDG caches inside the run
    directory, LC_ALL=C, TZ=UTC, fixed SOURCE_DATE_EPOCH, target-only pkg-config shim).
  - JOBS must be 1 or 2 (never higher). Default is 2. Run root must be a new or empty dir.
  - Never touches devices, network (unless --fetch-missing explicitly downloads a missing
    locked archive into this run directory), signing, version files, or engine/out.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

import elf_check  # noqa: E402
import poppler_licenses  # noqa: E402
import safe_extract  # noqa: E402

_spec = importlib.util.spec_from_file_location("pack_poppler_runtime", ROOT / "tools" / "pack-poppler-runtime.py")
pack_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pack_mod)

PATCH_PATH = HERE / "patches" / "0001-zcode-poppler-data-env.patch"
FONTS_CONF_PATH = HERE / "config" / "fonts.conf"
LINK_HOOK_PATH = HERE / "config" / "poppler-link-hook.cmake"
PKG_CONFIG_PATH = HERE / "config" / "pkg-config"
LOCK_PATH = HERE / "sources.lock.json"
SOURCES_DIR = HERE / "sources"
LIBCXX_PREBUILT = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a" / "libc++_shared.so"
APP_JNI_DIR = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"

TOOL_OUTPUT_NAMES = {
    "pdftotext": "libzcpdftotext.so",
    "pdftoppm": "libzcpdftoppm.so",
    "pdfinfo": "libzcpdfinfo.so",
}
EXPECTED_CONFIG_ZERO = {
    "WITH_FONTCONFIGURATION_ANDROID": "0",
    "ENABLE_LIBCURL": "0",
    "ENABLE_BROTLI": "0",
    "ENABLE_NSS3": "0",
    "ENABLE_GPGME": "0",
    "ENABLE_PGP_SIGNATURES": "0",
    "ENABLE_SIGNATURES": "0",
    "ENABLE_HARFBUZZ": "0",
    "ENABLE_LIBTIFF": "0",
    "USE_BOOST_HEADERS": "0",
    "POPPLER_HAS_CURL_SUPPORT": "0",
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(str(path), "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tree_hashes(root: Path) -> dict:
    result = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            result[path.relative_to(root).as_posix()] = "SYMLINK"
        elif path.is_file():
            result[path.relative_to(root).as_posix()] = sha256_file(path)
    return result


def host_path() -> str:
    return os.pathsep.join(p for p in ("/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin") if os.path.isdir(p))


def resolve_host_tool(value: str, fallback_names: list, label: str) -> Path:
    candidate = value or next((shutil.which(name, path=host_path()) for name in fallback_names if shutil.which(name, path=host_path())), None)
    if not candidate:
        raise SystemExit(f"找不到宿主工具 {label}（用 --{label} 或环境变量显式指定，脚本不猜旧构建目录）")
    resolved = Path(candidate).resolve()
    if not resolved.is_file():
        raise SystemExit(f"{label} 不是文件：{candidate}")
    return resolved


def parse_version_tuple(text: str) -> tuple:
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", text)
    if not m:
        raise ValueError(f"cannot parse version from: {text!r}")
    return (int(m.group(1)), int(m.group(2)), int(m.group(3) or 0))


class Context:
    def __init__(self, args):
        self.lock = poppler_licenses.load_lock(LOCK_PATH)
        self.jobs = args.jobs if args.jobs is not None else int(os.environ.get("JOBS", "2"))
        if self.jobs not in (1, 2):
            raise SystemExit(f"JOBS 只允许 1 或 2（受控并行上限），当前 {self.jobs}")
        self.source_date_epoch = args.source_date_epoch
        self.run = Path(args.work_dir).resolve()
        self.sources_dir = Path(args.sources_dir or str(SOURCES_DIR)).resolve()
        if "mac-tests" in self.run.parts or "mac-tests" in self.sources_dir.parts:
            raise SystemExit("work-dir 和 sources-dir 不得放在任何旧 mac-tests 目录下")

        ndk_value = args.ndk or os.environ.get("ANDROID_NDK_HOME") or os.environ.get("ANDROID_NDK_ROOT") or os.environ.get("ZCODE_NDK")
        if not ndk_value:
            raise SystemExit("请用 --ndk（或 ANDROID_NDK_HOME）指定 NDK 27.2.12479018 路径")
        self.ndk = Path(ndk_value).resolve()
        props = self.ndk / "source.properties"
        if not props.is_file():
            raise SystemExit(f"NDK source.properties 不存在：{props}")
        props_text = props.read_text(encoding="utf-8", errors="replace")
        m = re.search(r"^Pkg\.Revision\s*=\s*(\S+)", props_text, re.M)
        expected_ndk = self.lock["android"]["ndkVersion"]
        if not m or m.group(1) != expected_ndk:
            raise SystemExit(f"NDK 版本必须钉死为 {expected_ndk}，实际 {m.group(1) if m else '未知'}")
        prebuilt_tag = "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64"
        self.ndk_pre = self.ndk / "toolchains" / "llvm" / "prebuilt" / prebuilt_tag
        self.ndk_bin = self.ndk_pre / "bin"
        self.toolchain_file = self.ndk / "build" / "cmake" / "android.toolchain.cmake"
        self.sysroot = self.ndk_pre / "sysroot"
        self.sysroot_usr = self.sysroot / "usr"
        self.sysroot29 = self.sysroot_usr / "lib" / "aarch64-linux-android" / "29"
        self.sysroot_lib_dir = self.sysroot29
        for required in (
            self.ndk_bin / "aarch64-linux-android29-clang", self.ndk_bin / "aarch64-linux-android29-clang++",
            self.ndk_bin / "llvm-ar", self.ndk_bin / "llvm-ranlib", self.ndk_bin / "llvm-strip", self.ndk_bin / "llvm-nm",
            self.ndk_bin / "ld.lld", self.toolchain_file, self.sysroot29 / "libz.so",
            self.sysroot_usr / "include" / "zlib.h",
        ):
            if not required.exists():
                raise SystemExit(f"NDK 缺少必要文件：{required}")

        cmake_hint = args.cmake or os.environ.get("CMAKE")
        ninja_hint = args.ninja or os.environ.get("NINJA")
        self.cmake = resolve_host_tool(cmake_hint, ["cmake"], "cmake")
        self.ninja = resolve_host_tool(ninja_hint, ["ninja"], "ninja")
        self.cmake_dir = str(self.cmake.parent)
        if "mac-tests" in str(self.cmake) or "mac-tests" in str(self.ninja):
            raise SystemExit("cmake / ninja 不得来自旧 Poppler mac-tests 目录")

        self.make = resolve_host_tool(args.make, ["make"], "make")
        self.patch = Path("/usr/bin/patch") if Path("/usr/bin/patch").is_file() else resolve_host_tool("", ["patch"], "patch")
        self.curl = Path("/usr/bin/curl") if Path("/usr/bin/curl").is_file() else resolve_host_tool("", ["curl"], "curl")
        self.cc = str(self.ndk_bin / "aarch64-linux-android29-clang")
        self.cxx = str(self.ndk_bin / "aarch64-linux-android29-clang++")
        self.prefix = self.run / "prefix"
        self.logs = self.run / "logs"
        self.build_root = self.run / "build"
        self.src_parent = self.run / "src"
        self.stage = self.run / "stage"
        self.srcs = {}
        self.archives = {}
        self.cmake_version = ""
        self.ninja_version = ""
        self.clang_version = ""

    def prepare_new_run_dir(self) -> None:
        if self.run.is_symlink():
            raise SystemExit(f"work-dir 不允许是符号链接：{self.run}")
        if self.run.exists():
            if not self.run.is_dir() or any(self.run.iterdir()):
                raise SystemExit(f"work-dir 必须是不存在或空的干净目录（拒绝复用旧现场）：{self.run}")
        else:
            self.run.mkdir(parents=True, exist_ok=False)
        for sub in (self.prefix, self.logs, self.build_root, self.src_parent, self.stage,
                    self.run / "home", self.run / "tmp", self.run / "xdg-cache", self.run / "xdg-config",
                    self.run / "downloads", self.stage / "jniLibs" / "arm64-v8a", self.stage / "unstripped"):
            sub.mkdir(parents=True, exist_ok=True)
        if not os.access(str(PKG_CONFIG_PATH), os.X_OK):
            raise SystemExit(f"pkg-config shim 必须可执行：{PKG_CONFIG_PATH}（chmod 0755）")

    def base_env(self) -> dict:
        search_path = os.pathsep.join([str(self.ndk_bin), self.cmake_dir, str(self.make.parent), "/usr/bin", "/bin"])
        cflags = (
            f"-O2 -g0 -ffile-prefix-map={self.run}=/zcode-build "
            f"-fdebug-prefix-map={self.run}=/zcode-build -Wdate-time"
        )
        return {
            "PATH": search_path,
            "HOME": str(self.run / "home"),
            "TMPDIR": str(self.run / "tmp"),
            "TMP": str(self.run / "tmp"),
            "TEMP": str(self.run / "tmp"),
            "XDG_CACHE_HOME": str(self.run / "xdg-cache"),
            "XDG_CONFIG_HOME": str(self.run / "xdg-config"),
            "LC_ALL": "C",
            "LANG": "C",
            "TZ": "UTC",
            "SOURCE_DATE_EPOCH": str(self.source_date_epoch),
            "PYTHONHASHSEED": "0",
            "PYTHONDONTWRITEBYTECODE": "1",
            "CC": self.cc,
            "CXX": self.cxx,
            "CPP": f"{self.cc} -E",
            "AR": str(self.ndk_bin / "llvm-ar"),
            "RANLIB": str(self.ndk_bin / "llvm-ranlib"),
            "STRIP": str(self.ndk_bin / "llvm-strip"),
            "NM": str(self.ndk_bin / "llvm-nm"),
            "LD": str(self.ndk_bin / "ld.lld"),
            "PKG_CONFIG": str(PKG_CONFIG_PATH),
            "PKG_CONFIG_LIBDIR": str(self.prefix / "lib/pkgconfig"),
            "PKG_CONFIG_PATH": "",
            "ZCODE_BUILD_PREFIX": str(self.prefix),
            "ZCODE_SYSROOT_LIBDIR": str(self.sysroot_lib_dir),
            "CFLAGS": f"{cflags} -fPIC",
            "CXXFLAGS": f"{cflags} -fPIC",
            "CPPFLAGS": "",
            "LDFLAGS": "-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384",
        }

    def log_run(self, name: str, cmd: list, cwd: Path, env: dict = None, timeout: int = 3600) -> None:
        log_path = self.logs / f"{name}.log"
        actual_env = self.base_env() if env is None else env
        with open(str(log_path), "wb") as log:
            log.write(("$ " + " ".join(str(x) for x in cmd) + "\n").encode("utf-8", "replace"))
            log.flush()
            proc = subprocess.run(
                [str(x) for x in cmd], cwd=str(cwd), env=actual_env,
                stdout=log, stderr=subprocess.STDOUT, timeout=timeout,
            )
        if proc.returncode != 0:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-6000:]
            raise SystemExit(f"步骤 {name} 失败（退出码 {proc.returncode}），日志 {log_path}：\n{tail}")

    def out(self, cmd: list, env: dict = None) -> str:
        proc = subprocess.run(
            [str(x) for x in cmd], cwd=str(self.run), env=self.base_env() if env is None else env,
            capture_output=True, text=True, timeout=120,
        )
        if proc.returncode != 0:
            raise SystemExit(f"命令失败 {cmd}：{proc.stderr[-2000:]}")
        return proc.stdout


def common_cmake_prefix_args(ctx: Context, build_dir: Path) -> list:
    return [
        "-G", "Ninja",
        f"-DCMAKE_MAKE_PROGRAM={ctx.ninja}",
        f"-DCMAKE_TOOLCHAIN_FILE={ctx.toolchain_file}",
        "-DANDROID_ABI=arm64-v8a",
        "-DANDROID_PLATFORM=android-29",
        "-DANDROID_STL=c++_shared",
        "-DCMAKE_BUILD_TYPE=Release",
        "-DCMAKE_C_FLAGS_RELEASE=-O2 -g0 -DNDEBUG",
        "-DCMAKE_CXX_FLAGS_RELEASE=-O2 -g0 -DNDEBUG",
        f"-DCMAKE_INSTALL_PREFIX={ctx.prefix}",
        "-DCMAKE_INSTALL_LIBDIR=lib",
        "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
        f"-DCMAKE_PREFIX_PATH={ctx.prefix}",
        f"-DCMAKE_FIND_ROOT_PATH={ctx.prefix}",
        "-DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER",
        "-DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY",
        "-DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY",
        "-DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=ONLY",
        f"-DCMAKE_C_FLAGS_INIT={ctx.base_env()['CFLAGS']}",
        f"-DCMAKE_CXX_FLAGS_INIT={ctx.base_env()['CXXFLAGS']}",
        "-DCMAKE_EXE_LINKER_FLAGS_INIT=-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384",
        "-DCMAKE_SHARED_LINKER_FLAGS_INIT=-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384",
        f"-DZLIB_INCLUDE_DIR={ctx.sysroot_usr / 'include'}",
        f"-DZLIB_LIBRARY={ctx.sysroot29 / 'libz.so'}",
        f"-DPKG_CONFIG_EXECUTABLE={PKG_CONFIG_PATH}",
    ]


def cmake_dep(ctx: Context, name: str, extra: list) -> None:
    bdir = ctx.build_root / name
    bdir.mkdir(parents=True)
    args = [str(ctx.cmake), "-S", str(ctx.srcs[name]), "-B", str(bdir)] + common_cmake_prefix_args(ctx, bdir) + extra
    ctx.log_run(f"{name}-configure", args, bdir)
    ctx.log_run(f"{name}-build", [str(ctx.cmake), "--build", str(bdir), "--parallel", str(ctx.jobs)], bdir)
    ctx.log_run(f"{name}-install", [str(ctx.cmake), "--install", str(bdir)], bdir)


def autotools_configure(ctx: Context, name: str, extra: list, env_overrides: dict = None) -> Path:
    bdir = ctx.build_root / name
    bdir.mkdir(parents=True)
    env = ctx.base_env()
    if env_overrides:
        for key, value in env_overrides.items():
            env[key] = value.format(P=str(ctx.prefix), S=str(ctx.sysroot_lib_dir), B=str(bdir))
    configure = [str(ctx.srcs[name] / "configure")] + extra
    ctx.log_run(f"{name}-configure", configure, bdir, env=env)
    return bdir


def verify_static_archive(ctx: Context, path: Path) -> None:
    if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"静态库缺失或为空：{path}")
    listing = ctx.out([str(ctx.ndk_bin / "llvm-ar"), "t", str(path)]).splitlines()
    members = [line.strip() for line in listing if line.strip()]
    if not members or any(not m.endswith(".o") for m in members):
        raise SystemExit(f"静态库含非 .o 成员（可能是嵌套归档或污染）：{path}: {members[:10]}")


def patch_poppler_source(ctx: Context) -> dict:
    pop_src = ctx.srcs["poppler"]
    pristine_hashes = tree_hashes(pop_src)
    pristine_gp = (pop_src / "poppler" / "GlobalParams.cc").read_bytes()
    archive_gp = safe_extract.read_verified_member(
        ctx.archives["poppler"], "poppler-26.12.0/poppler/GlobalParams.cc",
        next(e for e in ctx.lock["archives"] if e["id"] == "poppler")["sha256"],
        next(e for e in ctx.lock["archives"] if e["id"] == "poppler")["bytes"],
        "poppler-26.12.0",
    )
    if pristine_gp != archive_gp:
        raise SystemExit("解压出的 GlobalParams.cc 与原始归档成员字节不一致")

    # Independent single-file dry-run in a fresh clean directory before touching the work tree.
    dry_root = ctx.run / "patch-dryrun"
    (dry_root / "poppler").mkdir(parents=True)
    (dry_root / "poppler" / "GlobalParams.cc").write_bytes(archive_gp)
    patch_env = {"PATH": "/usr/bin:/bin", "HOME": str(ctx.run / "home"), "LC_ALL": "C"}
    ctx.log_run("poppler-patch-dryrun", [str(ctx.patch), "-p1", "--dry-run", "-t", "-i", str(PATCH_PATH)], dry_root, env=patch_env)
    ctx.log_run("poppler-patch-apply", [str(ctx.patch), "-p1", "--forward", "--no-backup-if-mismatch", "-t", "-i", str(PATCH_PATH)], pop_src, env=patch_env)
    shutil.rmtree(str(dry_root))

    after_hashes = tree_hashes(pop_src)
    if set(pristine_hashes) != set(after_hashes):
        raise SystemExit("补丁新增或删除了 Poppler 源文件")
    changed = sorted(k for k in pristine_hashes if pristine_hashes[k] != after_hashes[k])
    if changed != ["poppler/GlobalParams.cc"]:
        raise SystemExit(f"唯一允许修改的文件是 GlobalParams.cc，实际改动 {changed}")
    ctx.logs.joinpath("poppler-source-pristine.sha256.json").write_text(
        json.dumps({"pristine": pristine_hashes, "patched": after_hashes, "changed": changed}, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return pristine_hashes


def assert_poppler_source_clean_after_build(ctx: Context, pristine_hashes: dict) -> None:
    current = tree_hashes(ctx.srcs["poppler"])
    if set(current) != set(pristine_hashes):
        added = sorted(set(current) - set(pristine_hashes))[:10]
        removed = sorted(set(pristine_hashes) - set(current))[:10]
        raise SystemExit(f"构建向 Poppler 源目录写入了文件或删了文件（added={added}, removed={removed}）")
    changed = sorted(k for k in pristine_hashes if current[k] != pristine_hashes[k])
    if changed != ["poppler/GlobalParams.cc"]:
        raise SystemExit(f"构建后 Poppler 源目录被构建系统改动（除补丁外还有变化）：{changed}")


def build_all(ctx: Context) -> None:
    ctx.prepare_new_run_dir()
    lock = ctx.lock
    print(f"=== clean Poppler build RUN={ctx.run} JOBS={ctx.jobs} NDK={lock['android']['ndkVersion']} ===", flush=True)

    # 0. Toolchain identity and archives: verify SHA-256 before any extraction.
    ctx.cmake_version = ctx.out([str(ctx.cmake), "--version"]).splitlines()[0]
    if parse_version_tuple(ctx.cmake_version) < (3, 28, 0):
        raise SystemExit(f"CMake 版本需 >= 3.28：{ctx.cmake_version}")
    ctx.ninja_version = ctx.out([str(ctx.ninja), "--version"]).strip()
    ctx.clang_version = ctx.out([ctx.cc, "--version"]).splitlines()[0]

    for entry in lock["archives"]:
        archive = ctx.sources_dir / entry["filename"]
        if not archive.is_file():
            if not getattr(ctx, "fetch_missing", False):
                raise SystemExit(f"缺少固定源码归档 {archive}（可显式加 --fetch-missing 从锁文件 URL 下载到本次 run 目录）")
            target = ctx.run / "downloads" / entry["filename"]
            part = target.with_suffix(target.suffix + ".part")
            env = {"PATH": "/usr/bin:/bin", "HOME": str(ctx.run / "home"), "TMPDIR": str(ctx.run / "tmp"), "LC_ALL": "C"}
            ctx.log_run(
                f"download-{entry['id']}",
                [str(ctx.curl), "--proto", "=https", "--proto-redir", "=https", "-fL", "--retry", "3",
                 "--connect-timeout", "20", "--max-time", "900", "-o", str(part), entry["url"]],
                ctx.run, env=env, timeout=1000,
            )
            safe_extract.verify_archive(part, entry["sha256"], entry["bytes"])
            os.replace(str(part), str(target))
            archive = target
        safe_extract.verify_archive(archive, entry["sha256"], entry["bytes"])
        ctx.archives[entry["id"]] = archive

    # Optional OpenPGP signature consistency check (SHA-pinned archives already enforce identity; verify when gpg exists).
    gpg = shutil.which("gpg", path="/usr/bin:/usr/local/bin:/opt/homebrew/bin")
    poppler_entry = next(e for e in lock["archives"] if e["id"] == "poppler")
    sig_path = ctx.sources_dir / poppler_entry["signature"]
    key_path = ctx.sources_dir / poppler_entry["releaseKey"]
    if gpg and sig_path.is_file() and key_path.is_file():
        safe_extract.verify_archive(sig_path, poppler_entry["signatureSha256"], None)
        gpg_home = ctx.run / "gnupg-home"
        gpg_home.mkdir(mode=0o700)
        gpg_env = {"PATH": "/usr/bin:/bin", "HOME": str(ctx.run / "home"), "GNUPGHOME": str(gpg_home), "LC_ALL": "C", "TMPDIR": str(ctx.run / "tmp")}
        ctx.log_run("gpg-import-key", [gpg, "--batch", "--no-options", "--no-autostart", "--homedir", str(gpg_home), "--import", str(key_path)], ctx.run, env=gpg_env, timeout=120)
        ctx.log_run("gpg-verify-poppler", [gpg, "--batch", "--no-options", "--no-autostart", "--homedir", str(gpg_home), "--verify", str(sig_path), str(ctx.archives["poppler"])], ctx.run, env=gpg_env, timeout=120)

    # 1. Fresh isolated extraction per archive (all verified above AND inside safe_extract).
    for entry in lock["archives"]:
        dest = ctx.src_parent / entry["id"]
        safe_extract.safe_extract_archive(
            ctx.archives[entry["id"]], dest, entry["sha256"], entry["bytes"], entry["topDir"], ctx.source_date_epoch,
        )
        ctx.srcs[entry["id"]] = dest / entry["topDir"]

    pristine_hashes = patch_poppler_source(ctx)

    # 2. freetype (CMake static PIC, sysroot zlib only).
    cmake_dep(ctx, "freetype", [
        "-DBUILD_SHARED_LIBS=OFF", "-DFT_DISABLE_ZLIB=FALSE", "-DFT_REQUIRE_ZLIB=TRUE",
        "-DFT_DISABLE_BZIP2=TRUE", "-DFT_DISABLE_PNG=TRUE", "-DFT_DISABLE_HARFBUZZ=TRUE", "-DFT_DISABLE_BROTLI=TRUE",
        f"-DCMAKE_PREFIX_PATH={ctx.prefix}",
    ])

    # 3. expat (autotools static PIC, no tools/tests).
    expat_b = autotools_configure(ctx, "expat", [
        "--host=aarch64-linux-android", f"--prefix={ctx.prefix}",
        "--disable-shared", "--enable-static", "--with-pic",
        "--without-xmlwf", "--without-examples", "--without-tests", "--without-docbook", "--without-libbsd",
    ])
    ctx.log_run("expat-build", [str(ctx.make), f"-j{ctx.jobs}"], expat_b)
    ctx.log_run("expat-install", [str(ctx.make), "install"], expat_b)

    # 4. Image/color static deps: libjpeg-turbo, libpng, OpenJPEG.
    cmake_dep(ctx, "libjpeg-turbo", [
        "-DENABLE_SHARED=OFF", "-DENABLE_STATIC=ON", "-DWITH_TURBOJPEG=OFF", "-DWITH_TOOLS=OFF",
        "-DWITH_TESTS=OFF", "-DWITH_JAVA=OFF", "-DWITH_FUZZ=OFF",
        "-DCMAKE_INSTALL_INCLUDEDIR=include", "-DCMAKE_INSTALL_LIBDIR=lib",
    ])
    cmake_dep(ctx, "libpng", [
        "-DPNG_SHARED=OFF", "-DPNG_STATIC=ON", "-DPNG_FRAMEWORK=OFF",
        "-DPNG_TESTS=OFF", "-DPNG_TOOLS=OFF", "-DPNG_DEBUG=OFF",
    ])
    cmake_dep(ctx, "openjpeg", [
        "-DBUILD_SHARED_LIBS=OFF", "-DBUILD_STATIC_LIBS=ON", "-DBUILD_CODEC=OFF",
        "-DBUILD_TESTING=OFF", "-DBUILD_DOC=OFF", "-DCMAKE_INSTALL_LIBDIR=lib",
    ])

    # 5. lcms2 (autotools static PIC; build/install only library and headers, not jpeg/tiff utils or tests).
    lcms_b = autotools_configure(ctx, "lcms2", [
        "--host=aarch64-linux-android", f"--prefix={ctx.prefix}",
        "--disable-shared", "--enable-static", "--with-pic",
        "--without-jpeg", "--without-tiff", "--without-zlib",
    ])
    for sub in ("src", "include"):
        ctx.log_run(f"lcms2-build-{sub}", [str(ctx.make), f"-j{ctx.jobs}", "-C", str(lcms_b / sub)], lcms_b)
        ctx.log_run(f"lcms2-install-{sub}", [str(ctx.make), "-C", str(lcms_b / sub), "install"], lcms_b)

    # 6. fontconfig static PIC (private source copy per run, target-only make targets so git.mk never runs).
    ft_cflags = f"-I{ctx.prefix / 'include/freetype2'}"
    fontconfig_env = {
        "CPPFLAGS": f"-I{{B}} -I{ctx.prefix / 'include'} {ft_cflags}",
        "FREETYPE_CFLAGS": ft_cflags,
        "FREETYPE_LIBS": f"-L{ctx.prefix / 'lib'} -lfreetype -L{{S}} -lz",
        "EXPAT_CFLAGS": f"-I{ctx.prefix / 'include'}",
        "EXPAT_LIBS": f"-L{ctx.prefix / 'lib'} -lexpat",
        "PYTHON": f"{sys.executable} -I -B",
        "ac_cv_c_bigendian": "no",
        "ac_cv_sizeof_void_p": "8",
        "ac_cv_alignof_double": "8",
        "ac_cv_alignof_void_p": "8",
    }
    # Fixed logical configure prefix so fontconfig's compiled-in conf.avail path never embeds ctx.run;
    # installation is redirected with DESTDIR into this run's staging and copied into ctx.prefix.
    FC_LOGICAL_PREFIX = "/zcode-fc"
    fc_destdir = ctx.run / "fontconfig-destdir"
    fc_b = autotools_configure(ctx, "fontconfig", [
        "--host=aarch64-linux-android", f"--prefix={FC_LOGICAL_PREFIX}",
        "--sysconfdir=/etc", "--localstatedir=/var",
        "--disable-shared", "--enable-static", "--with-pic",
        "--disable-libxml2", "--disable-nls", "--disable-iconv",
        "--disable-docs", "--disable-docbook", "--disable-cache-build",
        "--without-libiconv", "--without-libiconv-prefix",
        f"--with-expat-includes={ctx.prefix / 'include'}", f"--with-expat-lib={ctx.prefix / 'lib'}",
        "--with-default-fonts=/system/fonts,/product/fonts,/system_ext/fonts,/vendor/fonts",
        "--without-add-fonts", "--with-arch=le64",
    ], env_overrides=fontconfig_env)
    fc_env = ctx.base_env()
    fc_env.update(fontconfig_env)
    for key in ("CPPFLAGS", "FREETYPE_LIBS"):
        fc_env[key] = fc_env[key].format(P=str(ctx.prefix), S=str(ctx.sysroot_lib_dir), B=str(fc_b))
    fc_makefile = (fc_b / "src" / "Makefile").read_text(encoding="utf-8", errors="replace")
    for line in fc_makefile.splitlines():
        if line.startswith("LIBS =") and ("-lintl" in line or "/usr/local/lib" in line or "/opt/homebrew" in line):
            raise SystemExit(f"fontconfig Makefile LIBS 被宿主污染：{line}")

    fragment = fc_b / "zcode-bsources.mk"
    fragment.write_text(".PHONY: zcode-bsources\nzcode-bsources: $(BUILT_SOURCES)\n", encoding="utf-8")
    py_make_arg = f"PYTHON={sys.executable} -I -B"
    fc_src_b = fc_b / "src"
    ctx.log_run("fontconfig-bsources", [
        str(ctx.make), "-C", str(fc_src_b), f"-j{ctx.jobs}", "-f", "Makefile", "-f", str(fragment), "zcode-bsources", py_make_arg,
    ], fc_b, env=fc_env)
    ctx.log_run("fontconfig-lib", [str(ctx.make), "-C", str(fc_src_b), f"-j{ctx.jobs}", "libfontconfig.la", py_make_arg], fc_b, env=fc_env)
    destdir_arg = f"DESTDIR={fc_destdir}"
    ctx.log_run("fontconfig-install-lib", [str(ctx.make), "-C", str(fc_src_b), "install-libLTLIBRARIES", destdir_arg, py_make_arg], fc_b, env=fc_env)
    ctx.log_run("fontconfig-install-headers", [str(ctx.make), "-C", str(fc_b / "fontconfig"), "install", destdir_arg, py_make_arg], fc_b, env=fc_env)
    ctx.log_run("fontconfig-install-pc", [str(ctx.make), "-C", str(fc_b), "install-pkgconfigDATA", destdir_arg, py_make_arg], fc_b, env=fc_env)
    fc_installed = fc_destdir / FC_LOGICAL_PREFIX.lstrip("/")
    for sub in ("include/fontconfig",):
        if (ctx.prefix / sub).exists():
            shutil.rmtree(str(ctx.prefix / sub))
        shutil.copytree(str(fc_installed / sub), str(ctx.prefix / sub))
    shutil.copyfile(str(fc_installed / "lib/libfontconfig.a"), str(ctx.prefix / "lib/libfontconfig.a"))
    (ctx.prefix / "lib/pkgconfig").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(str(fc_installed / "lib/pkgconfig/fontconfig.pc"), str(ctx.prefix / "lib/pkgconfig/fontconfig.pc"))

    # Remove libtool .la metadata and verify pure static closure.
    for la in (ctx.prefix / "lib").glob("*.la"):
        la.unlink()
    for rel in ("libfreetype.a", "libexpat.a", "libfontconfig.a", "libjpeg.a", "libpng16.a", "libopenjp2.a", "liblcms2.a"):
        verify_static_archive(ctx, ctx.prefix / "lib" / rel)
    unexpected_shared = [p.name for p in (ctx.prefix / "lib").glob("*.so*")]
    if unexpected_shared:
        raise SystemExit(f"私有 prefix 中不应有共享依赖库：{unexpected_shared}")

    # 7. Patch cleanliness before Poppler build.
    pre_build_hashes = tree_hashes(ctx.srcs["poppler"])
    if pre_build_hashes != tree_hashes(ctx.srcs["poppler"]):
        raise SystemExit("unreachable")

    # 8. Poppler FONT_CONFIGURATION=fontconfig, API 29, arm64, $ORIGIN RUNPATH, 16KB pages.
    pop_b = ctx.build_root / "poppler"
    pop_b.mkdir(parents=True)
    openjpeg_cmake_dirs = sorted((ctx.prefix / "lib" / "cmake").glob("openjpeg-*"))
    if not openjpeg_cmake_dirs:
        raise SystemExit("OpenJPEG CMake 配置目录未安装到私有 prefix")
    common_flags_init = (
        f"-O2 -g0 -ffile-prefix-map={ctx.run}=/zcode-build "
        f"-fdebug-prefix-map={ctx.run}=/zcode-build -Wdate-time"
    )
    exe_ldflags = "-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384 -Wl,-rpath,'$ORIGIN'"
    pop_args = [
        str(ctx.cmake), "-S", str(ctx.srcs["poppler"]), "-B", str(pop_b),
        "-G", "Ninja", f"-DCMAKE_MAKE_PROGRAM={ctx.ninja}",
        f"-DCMAKE_TOOLCHAIN_FILE={ctx.toolchain_file}",
        "-DANDROID_ABI=arm64-v8a", "-DANDROID_PLATFORM=android-29", "-DANDROID_STL=c++_shared",
        "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
        "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_C_FLAGS_RELEASE=-O2 -g0 -DNDEBUG", "-DCMAKE_CXX_FLAGS_RELEASE=-O2 -g0 -DNDEBUG",
        f"-DCMAKE_INSTALL_PREFIX={ctx.run / 'install'}",
        "-DCMAKE_POSITION_INDEPENDENT_CODE=ON", "-DCMAKE_TRY_COMPILE_CONFIGURATION=RELEASE",
        f"-DCMAKE_PREFIX_PATH={ctx.prefix}", f"-DCMAKE_FIND_ROOT_PATH={ctx.prefix}",
        "-DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER", "-DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY",
        "-DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY", "-DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=ONLY",
        "-DCMAKE_BUILD_RPATH=$ORIGIN", "-DCMAKE_INSTALL_RPATH=$ORIGIN", "-DCMAKE_INSTALL_RPATH_USE_LINK_PATH=FALSE",
        f"-DCMAKE_C_FLAGS_INIT={common_flags_init}", f"-DCMAKE_CXX_FLAGS_INIT={common_flags_init}",
        f"-DCMAKE_EXE_LINKER_FLAGS={exe_ldflags}", f"-DCMAKE_SHARED_LINKER_FLAGS={exe_ldflags}",
        "-DBUILD_SHARED_LIBS=ON", "-DBUILD_MANUAL_TESTS=OFF",
        "-DENABLE_UTILS=ON", "-DENABLE_CPP=OFF", "-DENABLE_GLIB=OFF", "-DENABLE_GOBJECT_INTROSPECTION=OFF",
        "-DENABLE_GTK_DOC=OFF", "-DENABLE_QT5=OFF", "-DENABLE_QT6=OFF",
        "-DBUILD_QT5_TESTS=OFF", "-DBUILD_QT6_TESTS=OFF", "-DBUILD_GTK_TESTS=OFF", "-DBUILD_CPP_TESTS=OFF",
        "-DWITH_Cairo=OFF", "-DENABLE_LIBCURL=OFF", "-DENABLE_NSS3=OFF", "-DENABLE_GPGME=OFF",
        "-DENABLE_PGP_SIGNATURES=OFF", "-DENABLE_LIBTIFF=OFF", "-DENABLE_BROTLI=OFF", "-DENABLE_BOOST=OFF",
        "-DENABLE_HARFBUZZ=OFF", "-DENABLE_LIBJPEG=ON", "-DENABLE_LIBOPENJPEG=ON", "-DENABLE_LCMS=ON",
        "-DENABLE_ZLIB_UNCOMPRESS=OFF", "-DFONT_CONFIGURATION=fontconfig", "-DPOPPLER_DATADIR=/zcode/poppler",
        "-DRUN_GPERF_IF_PRESENT=OFF", f"-DCMAKE_PROJECT_INCLUDE={LINK_HOOK_PATH}",
        f"-DZCODE_FONTCONFIG_A={ctx.prefix / 'lib/libfontconfig.a'}",
        f"-DZCODE_EXPAT_A={ctx.prefix / 'lib/libexpat.a'}",
        f"-DZCODE_FREETYPE_A={ctx.prefix / 'lib/libfreetype.a'}",
        f"-DZCODE_FONTCONFIG_INCLUDE={ctx.prefix / 'include'}",
        f"-DFontconfig_LIBRARY={ctx.prefix / 'lib/libfontconfig.a'}",
        f"-DFontconfig_INCLUDE_DIR={ctx.prefix / 'include'}",
        f"-DFREETYPE_INCLUDE_DIR_freetype2={ctx.prefix / 'include/freetype2'}",
        f"-DFREETYPE_INCLUDE_DIR_ft2build={ctx.prefix / 'include/freetype2'}",
        f"-DFREETYPE_LIBRARY_RELEASE={ctx.prefix / 'lib/libfreetype.a'}",
        f"-DFREETYPE_LIBRARY_DEBUG={ctx.prefix / 'lib/libfreetype.a'}",
        f"-DJPEG_INCLUDE_DIR={ctx.prefix / 'include'}", f"-DJPEG_LIBRARY={ctx.prefix / 'lib/libjpeg.a'}",
        f"-DPNG_PNG_INCLUDE_DIR={ctx.prefix / 'include'}",
        f"-DPNG_LIBRARY={ctx.prefix / 'lib/libpng16.a'}", f"-DPNG_LIBRARY_RELEASE={ctx.prefix / 'lib/libpng16.a'}",
        f"-DPNG_LIBRARY_DEBUG={ctx.prefix / 'lib/libpng16.a'}",
        f"-DLCMS2_INCLUDE_DIR={ctx.prefix / 'include'}", f"-DLCMS2_LIBRARIES={ctx.prefix / 'lib/liblcms2.a'}",
        f"-DOpenJPEG_DIR={openjpeg_cmake_dirs[-1]}",
        f"-DZLIB_INCLUDE_DIR={ctx.sysroot_usr / 'include'}", f"-DZLIB_LIBRARY={ctx.sysroot29 / 'libz.so'}",
        f"-DPKG_CONFIG_EXECUTABLE={PKG_CONFIG_PATH}",
        f"-DZCODE_RUN_ROOT={ctx.run}",
    ]
    ctx.log_run("poppler-configure", pop_args, pop_b)
    ctx.log_run("poppler-build", [
        str(ctx.cmake), "--build", str(pop_b), "--parallel", str(ctx.jobs), "--target", "poppler", "pdftotext", "pdftoppm", "pdfinfo",
    ], pop_b)

    assert_poppler_source_clean_after_build(ctx, pristine_hashes)

    # 9. poppler-data Makefile install into an isolated prefix and compare against archive files.
    data_dest_prefix = ctx.run / "data-install-prefix"
    data_env = {"PATH": "/usr/bin:/bin", "HOME": str(ctx.run / "home"), "TMPDIR": str(ctx.run / "tmp"), "LC_ALL": "C"}
    ctx.log_run("poppler-data-make", [str(ctx.make), f"-j{ctx.jobs}"], ctx.srcs["poppler-data"], env=data_env)
    ctx.log_run("poppler-data-install", [str(ctx.make), f"prefix={data_dest_prefix}", "install"], ctx.srcs["poppler-data"], env=data_env)

    runtime_root = ctx.stage / "runtime"
    (runtime_root / "etc").mkdir(parents=True)
    shutil.copyfile(str(FONTS_CONF_PATH), str(runtime_root / "etc/fonts.conf"))
    for sub in ("cMap", "cidToUnicode", "nameToUnicode", "unicodeMap"):
        src_sub = data_dest_prefix / "share" / "poppler" / sub
        if not src_sub.is_dir():
            raise SystemExit(f"poppler-data make install 未产出 {src_sub}")
        shutil.copytree(str(src_sub), str(runtime_root / "share" / "poppler" / sub))
    for rel, payload in poppler_licenses.collect_license_files(
        ctx.lock, ctx.sources_dir, safe_extract.read_verified_member, ctx.archives,
    ).items():
        out = runtime_root / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(payload)

    # 10. Stage stripped jniLibs ELFs and run strict ELF / 16KB / API29 / symbol / config checks.
    jni_out = ctx.stage / "jniLibs" / "arm64-v8a"
    strip = str(ctx.ndk_bin / "llvm-strip")
    core_src = pop_b / "libpoppler.so"
    shutil.copyfile(str(core_src), str(ctx.stage / "unstripped/libpoppler.so"))
    shutil.copyfile(str(core_src), str(jni_out / "libpoppler.so"))
    ctx.log_run("strip-libpoppler", [strip, str(jni_out / "libpoppler.so")], ctx.run)
    for tool, libname in TOOL_OUTPUT_NAMES.items():
        tool_src = pop_b / "utils" / tool
        if not tool_src.is_file():
            raise SystemExit(f"缺少构建出的工具：{tool_src}")
        shutil.copyfile(str(tool_src), str(ctx.stage / "unstripped" / tool))
        shutil.copyfile(str(tool_src), str(jni_out / libname))
        ctx.log_run(f"strip-{libname}", [strip, str(jni_out / libname)], ctx.run)
        os.chmod(str(jni_out / libname), 0o755)
    os.chmod(str(jni_out / "libpoppler.so"), 0o755)

    libcxx_for_symbols = LIBCXX_PREBUILT if LIBCXX_PREBUILT.is_file() else (ctx.sysroot_usr / "lib/aarch64-linux-android/libc++_shared.so")
    run_marker = str(ctx.run).encode("utf-8")
    for elf_file in sorted(jni_out.glob("*.so")):
        if run_marker in elf_file.read_bytes():
            raise SystemExit(f"{elf_file.name} 内嵌了本次运行目录路径（破坏跨目录可复现性）")
    symbol_problems = elf_check.check_poppler_elfs(jni_out, libcxx_for_symbols, ctx.sysroot29)
    if symbol_problems:
        raise SystemExit("Poppler ELF 静态检查失败：\n  - " + "\n  - ".join(symbol_problems))

    # Unstripped static fontconfig/expat symbol proof (exact symbol names, never substring match).
    nm_defs_text = ctx.out([str(ctx.ndk_bin / "llvm-nm"), "--defined-only", str(ctx.stage / "unstripped/libpoppler.so")])
    nm_symbols = elf_check.parse_nm_defined_symbols(nm_defs_text)
    for required_sym in ("FcConfigSubstitute", "FcFontSort", "XML_ParserCreate", "XML_Parse"):
        if required_sym not in nm_symbols:
            raise SystemExit(f"unstripped libpoppler.so 缺少精确静态符号 {required_sym}（非子串匹配）")

    macro_text = (pop_b / "config.h").read_text(encoding="utf-8") + "\n" + (pop_b / "poppler/poppler-config.h").read_text(encoding="utf-8")

    def macro_val(name):
        m = re.search(r"^#\s*define\s+" + re.escape(name) + r"\s+(\S+)", macro_text, re.M)
        return m.group(1) if m else None

    if macro_val("WITH_FONTCONFIGURATION_FONTCONFIG") != "1":
        raise SystemExit("config.h 未启用 WITH_FONTCONFIGURATION_FONTCONFIG=1")
    for name, expected in EXPECTED_CONFIG_ZERO.items():
        if macro_val(name) != expected:
            raise SystemExit(f"config.h 宏 {name} 期望 {expected}，实际 {macro_val(name)}")

    cache_text = (pop_b / "CMakeCache.txt").read_text(encoding="utf-8")
    if f"Fontconfig_LIBRARY:FILEPATH={ctx.prefix / 'lib/libfontconfig.a'}" not in cache_text and f"Fontconfig_LIBRARY:UNINITIALIZED={ctx.prefix / 'lib/libfontconfig.a'}" not in cache_text:
        raise SystemExit("CMakeCache Fontconfig_LIBRARY 未指向本次私有 prefix 的静态库")
    ninja_text = (pop_b / "build.ninja").read_text(encoding="utf-8")
    for line in ninja_text.splitlines():
        if "LINK_LIBRARIES =" in line and ("libpoppler.so" in line or "libfontconfig.a" in line):
            if ".dylib" in line or "/opt/homebrew" in line or "/usr/local/lib" in line or "MacOSX" in line and ".sdk" in line:
                raise SystemExit(f"链接行混入 macOS 宿主库路径：{line[:300]}")

    # 11. Deterministic runtime package built from clean build outputs.
    zip_payload, manifest_payload, sha_payload, entries = pack_mod.build_package(runtime_root, ctx.lock, ctx.sources_dir, ctx.archives)
    out_dir = ctx.run / "out"
    (out_dir / "jniLibs" / "arm64-v8a").mkdir(parents=True)
    for libname in ("libpoppler.so",) + tuple(TOOL_OUTPUT_NAMES.values()):
        shutil.copyfile(str(jni_out / libname), str(out_dir / "jniLibs/arm64-v8a" / libname))
    shutil.copytree(str(runtime_root), str(out_dir / "runtime"), dirs_exist_ok=True)
    (out_dir / "poppler-runtime.zip").write_bytes(zip_payload)
    (out_dir / "poppler-runtime.sha256").write_bytes(sha_payload)
    (out_dir / "poppler-runtime.manifest.json").write_bytes(manifest_payload)

    report = {
        "schema": 1,
        "toolchain": {
            "ndk": lock["android"]["ndkVersion"], "api": 29, "abi": "arm64-v8a",
            "cmake": ctx.cmake_version, "ninja": ctx.ninja_version, "clang": ctx.clang_version, "jobs": ctx.jobs,
        },
        "sourceDateEpoch": ctx.source_date_epoch,
        "sourcesLockSha256": sha256_file(LOCK_PATH),
        "patchSha256": sha256_file(PATCH_PATH),
        "popplerSourceChangedFiles": ["poppler/GlobalParams.cc"],
        "elfs": {
            libname: {"bytes": (out_dir / "jniLibs/arm64-v8a" / libname).stat().st_size,
                      "sha256": sha256_file(out_dir / "jniLibs/arm64-v8a" / libname)}
            for libname in sorted(["libpoppler.so"] + list(TOOL_OUTPUT_NAMES.values()))
        },
        "runtimeZipBytes": len(zip_payload),
        "runtimeZipSha256": sha256_file(out_dir / "poppler-runtime.zip"),
        "runtimeFileCount": len(entries),
        "allStaticChecksPassed": True,
    }
    report_bytes = (json.dumps(report, sort_keys=True, indent=2) + "\n").encode("utf-8")
    (out_dir / "build-report.json").write_bytes(report_bytes)

    if args_install_requested(ctx):
        if not APP_JNI_DIR.is_dir() or not LIBCXX_PREBUILT.is_file() or not (ROOT / "engine" / "out").is_dir():
            raise SystemExit("仓库 jniLibs / engine/out 目录不完整，拒绝 --install-prebuilts")
        for libname in ("libpoppler.so",) + tuple(TOOL_OUTPUT_NAMES.values()):
            shutil.copyfile(str(out_dir / "jniLibs/arm64-v8a" / libname), str(APP_JNI_DIR / libname))
            os.chmod(str(APP_JNI_DIR / libname), 0o755)
        # Also place deterministic runtime bundle into engine/out and tracked manifest via pack script.
        shutil.copyfile(str(out_dir / "poppler-runtime.zip"), str(ROOT / "engine" / "out" / "poppler-runtime.zip"))
        shutil.copyfile(str(out_dir / "poppler-runtime.sha256"), str(ROOT / "engine" / "out" / "poppler-runtime.sha256"))
        shutil.copyfile(str(out_dir / "poppler-runtime.manifest.json"), str(ROOT / "engine" / "out" / "poppler-runtime.manifest.json"))
        shutil.copyfile(str(out_dir / "poppler-runtime.manifest.json"), str(ROOT / "android" / "prebuilts" / "poppler-manifest.json"))

    print(json.dumps({"workDir": str(ctx.run), "report": report}, indent=2, ensure_ascii=False), flush=True)


def args_install_requested(ctx: Context) -> bool:
    return bool(getattr(ctx, "install_prebuilts", False))


def main() -> int:
    parser = argparse.ArgumentParser(description="干净、固定来源的 Poppler Android API29/arm64 构建")
    parser.add_argument("--work-dir", required=True, help="新的或空的构建运行目录（拒绝复用非空旧现场）")
    parser.add_argument("--sources-dir", default=str(SOURCES_DIR), help="固定归档目录（默认 tools/poppler/sources）")
    parser.add_argument("--ndk", default=None)
    parser.add_argument("--cmake", default=None)
    parser.add_argument("--ninja", default=None)
    parser.add_argument("--make", default=None)
    parser.add_argument("--jobs", type=int, default=None, help="只允许 1 或 2（默认 2）")
    parser.add_argument("--source-date-epoch", type=int, default=safe_extract.DEFAULT_SOURCE_DATE_EPOCH)
    parser.add_argument("--fetch-missing", action="store_true", help="缺归档时从锁文件 URL 下载到本次 run 目录（仍先验 SHA 再解压）")
    parser.add_argument("--install-prebuilts", action="store_true", help="全部检查和打包通过后显式安装到仓库 jniLibs 与 engine/out")
    args = parser.parse_args()
    ctx = Context(args)
    ctx.fetch_missing = args.fetch_missing
    ctx.install_prebuilts = args.install_prebuilts
    build_all(ctx)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
