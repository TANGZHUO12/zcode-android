#!/usr/bin/env python3
# 【1.5.9 这版没做】用户 2026-12-08 定：Rust 放到下一版，这版不弄（体积代价大：APK 要 +120MB 左右）。
# 这份脚本是把做法和踩过的点整理下来的稿子，**没有完整跑通过、产物也没在手机上验过**；下一版接着做时从它入手。
# 桌面有一份给人看的说明：Rust工具链-这版不做的做法说明.txt
#
# 把 Rust 工具链做成能在安卓 App 身份下跑的版本（host = aarch64-linux-android），放进 android/prebuilts/。
#
#   android/prebuilts/jniLibs/arm64-v8a/   要执行的程序和要 dlopen 的库，名字都像 lib*.so（安卓只让执行安装库目录里的程序）：
#                                            libzcrustc.so（rustc）、libzccargo.so（cargo）、libzcrustfmt.so（rustfmt）、
#                                            libzcclippy.so（clippy-driver）、libzcrustlld.so（rust-lld，链接器）；
#                                            librustc_driver-<hash>.so、libLLVM-<hash>.so、libproc_macro-<hash>.so
#                                            保留原文件名（前两个按名字加载，第三个是 proc-macro 的 NEEDED）
#   android/prebuilts/rust/rust-sysroot.zip 标准库（aarch64-linux-android 和 wasm32-wasip1 两个目标的 rlib）+ NDK 的 crt 对象，
#                                            App 首次启动时解到 files/rust/<版本>/，rustc 用 --sysroot 指过去
#   android/prebuilts/rust/SOURCES.txt      版本、每个输入和产物的校验值、怎么编的
#
#   python3 -I tools/fetch-rust-toolchain.py            装工具、下源码、编、后处理、写进 prebuilts（约 1.5~2 小时，视机器）
#   python3 -I tools/fetch-rust-toolchain.py --check    只核对：产物都在、和 SOURCES.txt 里记的校验值一致、ELF 的几条硬要求都满足
#
# 为什么不能直接下现成的：
#   - rustup 只有 aarch64-unknown-linux-gnu / -musl 的 host 包，没有 android 的。linux-gnu 的包在安卓上根本起不来：
#     安卓对 App 有系统调用过滤，faccessat2 在黑名单里，一跑就被 SIGSYS 杀掉（Go 那边实测过，见
#     docs/泛办公与Go-可行性与实测.md 第 2.5 节）。
#   - musl 的包能起来但没用：它编出来的产物要 /lib/ld-musl-aarch64.so.1，安卓没有；proc-macro 的 .so 也加载不了；
#     查域名走 /etc/resolv.conf，安卓也没有，cargo 拉不了 crate。
#   - 所以只能自己编 android host：用 NDK 的 clang 链接 bionic（和 Termux 发行 rust 包同一类做法）。产物依赖
#     libc.so / libm.so / libdl.so / liblog.so / libunwind.so（都是系统自带的），不碰 faccessat2。
#
# 编法（为什么是 --stage 2、两遍）：
#   在 Mac 上交叉编出来的 rustc 是安卓程序，Mac 上跑不起来，所以编不出 stage 2 的「自己编自己」。官方的做法是：
#   先用 stage0（镜像上下的 1.99.0 darwin 版）编出 stage1 的 darwin 版 rustc，再用这个能跑的 darwin rustc 去编
#   - stage2 的 aarch64-linux-android 版 rustc/cargo/rustfmt/clippy（真正要打进包的）
#   - stage1 的 aarch64-linux-android / wasm32-wasip1 标准库（rustc 用同一份源码编，元数据版本才对得上）
#   bootstrap 自己就是这么串的，它会在缺 stage0 标准库时报 "not possible to build the standard library ... using the
#   stage0 compiler" 并告诉你先编 darwin 版。wasm32-wasip1 的 std 单独用 darwin 版再跑一次 x.py（--host darwin）。
#   LLVM 要编两份（一份 darwin 的给 stage1 rustc 用，一份 android 的给 rustc 本体用），所以慢；只留 AArch64 和
#   WebAssembly 两个后端把时间压下来。LLVM 用共享库（libLLVM-*.so），rustc 和 clippy 共用一份，省体积。
#
# 几条硬要求（后处理逐个核对）：
#   1. 16KB 页对齐：NDK 27 的链接器默认 4KB，安卓 15 起有 16KB 内存页的机型要求载入段对齐到 16KB。rustc 编出来的
#      产物靠 [target.aarch64-linux-android] rustflags 里的 -Wl,-z,max-page-size=16384；LLVM 的 .so 靠
#      LDFLAGS_aarch64_linux_android 传给它的 cmake（不能用 [llvm] ldflags，那份对 darwin 的 LLVM 也生效，ld64 不认 -z）。
#   2. 要执行的程序必须是带 /system/bin/linker64 的 PIE，名字像 lib*.so，放安装库目录。
#   3. NEEDED 只能是系统库、包里已有的 libc++_shared.so，以及我们自己这几个（librustc_driver / libLLVM / libproc_macro）。
#      不引入第二份 libc++_shared.so：LLVM 就是按名字要 libc++_shared.so，包里 Compose 那份（ABI 同为 libc++ 的 __ndk1，
#      而且比 NDK 27 带的新）直接顶上，这里只核对符号够不够。
#   4. strings 里不能有 faccessat2（有就说明不是为安卓编的）。
#
# 手机侧（照 GoToolchain 的做法，详见 tools/fetch-rust-toolchain.py --check 的输出和 SOURCES.txt）：
#   - 安装库目录里放上面那些 .so；files/rust/<版本>/ 解 rust-sysroot.zip，--sysroot 指到 files/rust/<版本>。
#   - 链接器不能是 PATH 上的 cc（那是 TinyCC 垫片，不认 Rust 的链接参数），必须显式指 libzcrustlld.so。
#   - rust-lld 走 -C linker-flavor=ld.lld，但它不会自己加 crt 对象和解释器，所以要显式给
#     crtbegin_dynamic.o、crtend_android.o、--dynamic-linker=/system/bin/linker64（zip 里带了 crt 对象）。
#   - proc-macro：rustc 给 proc-macro 的 .so 写了到 sysroot 的相对 rpath，正常情况下加载得到 libproc_macro-<hash>.so；
#     保险起见 libproc_macro-<hash>.so 也放一份在安装库目录。
#
# 下载的包缓存在 ~/.zcode-android/rust-cache/（dl/、tools/、src/、logs/），不放进仓库；源码树和构建树也在那里，
# 十几 GB，编完可以留着（下次 x.py 会增量）。
import argparse
import hashlib
import json
import os
import re
import shutil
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
RUST = PREBUILT / "rust"
SOURCES = RUST / "SOURCES.txt"
SYSROOT_ZIP = RUST / "rust-sysroot.zip"

CACHE = Path.home() / ".zcode-android" / "rust-cache"
DL = CACHE / "dl"
TOOLS = CACHE / "tools"
SRC_ROOT = CACHE / "src"
LOGS = CACHE / "logs"

RUST_VERSION = "1.100.1"
RUST_DATE = "2026-11-27"
# 源码包的校验值：官方 dist 目录旁边那个 .sha256 文件里的值（https://static.rust-lang.org/dist/2026-11-27/）。
SRC_TARBALL = f"rustc-{RUST_VERSION}-src.tar.xz"
SRC_SHA256 = "0478d9d8c0e462dfc51bc277c77dab80de8f93d83a39ad8f258bf92e6678a5ad"
# wasm32-wasip1 的标准库用官方发布的组件（channel-rust-stable.toml 里 pkg.rust-std.target.wasm32-wasip1 的 xz_hash）。
WASM_STD_SHA256 = "e5510b89296c6a546228f5b7355226774cb25591109682249b649215e844760f"
# 引导编译器（bootstrap 自动下的那份，版本和校验值在源码包的 src/stage0 里）。这里手动备下来，从同一个镜像下，
# 免得 bootstrap 自己下的时候走一个慢地址。
STAGE0 = [
    ("rustc-1.99.0-aarch64-apple-darwin.tar.xz", "334a66714ca316d71bbe5efe44f71762d0b276cea73be2987374693a837f7450"),
    ("rust-std-1.99.0-aarch64-apple-darwin.tar.xz", "a7c6de8aa21e7c31163a7656295b321bb85f5dce55ed8ea95ac9ac561202bb5b"),
    ("cargo-1.99.0-aarch64-apple-darwin.tar.xz", "76abff0ad79a10a3152dff640ea0d8b3c37637d9300bf55da41b95c3ddc069c1"),
]
STAGE0_DATE = "2026-10-01"
# 镜像。rsproxy 的 /dist 是 static.rust-lang.org 的镜像，USTC 的 rust-static 也有；下面按顺序试。
DIST_MIRRORS = ["https://rsproxy.cn", "https://mirrors.ustc.edu.cn/rust-static"]
NDK_VERSION = "27.2.12479018"
NDK_API = 29
# rustup 的安装包（只要一个能跑的 darwin 版 rustc，用来在电脑上验证链接参数、以及当 bootstrap 的备用工具链）。
RUSTUP_HOST = "aarch64-apple-darwin"
RUSTUP_VERSION = "1.29.3"
MIN_PAGE = 0x4000  # 16KB

# 要执行的程序 → 打进包里的文件名。前四个在 bin/，rust-lld 在 lib/rustlib/<目标>/bin/。
PROGRAMS = [
    ("bin/rustc", "libzcrustc.so"),
    ("bin/cargo", "libzccargo.so"),
    ("bin/rustfmt", "libzcrustfmt.so"),
    ("bin/clippy-driver", "libzcclippy.so"),
    ("lib/rustlib/aarch64-linux-android/bin/rust-lld", "libzcrustlld.so"),
]
# 保留原文件名的（被按名字加载 / 是别人的 NEEDED）。哈希在文件名里，所以按前缀找。
# libLLVM 挑的是真正的那个文件（libLLVM.so.<版本>），不是 libLLVM.so / libLLVM-<版本>.so 这两个软链。
KEEP_NAME = [
    ("lib", "librustc_driver-"),                                    # rustc 入口按名字加载编译器主体
    ("lib", "libLLVM.so."),                                         # rustc 和 clippy 共用的 LLVM 后端（下面会改名成 .so 结尾）
    ("lib/rustlib/aarch64-linux-android/lib", "libproc_macro-"),    # proc-macro 的 NEEDED
]
# 允许出现在 NEEDED 里的库：系统自带的，加上包里本来就有的 libc++_shared.so。
ALLOWED_NEEDED = {
    "libc.so", "libm.so", "libdl.so", "liblog.so", "libunwind.so", "libz.so", "libandroid.so",
    "libc++_shared.so",
}
# 本工程自己的库（相互依赖，名字由本脚本决定或带哈希）。
OWN_NEEDED_PREFIX = ("librustc_driver-", "libLLVM-", "libproc_macro-")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    return sha256(Path(path).read_bytes())


def log(text):
    print(text, flush=True)


def run(args, env=None, cwd=None, capture=True):
    result = subprocess.run(
        args, env=env, cwd=cwd,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        text=True,
    )
    if result.returncode != 0:
        if capture:
            sys.stdout.write(result.stdout[-4000:])
        raise SystemExit(f"命令失败（退出码 {result.returncode}）：{' '.join(str(a) for a in args)}")
    return result.stdout or ""


# ── 下载 ─────────────────────────────────────────────────────────────────────

def fetch(url, path, expected=None):
    """下到 path（已经有了且校验值对得上就跳过）。expected 为空表示不核对。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and (expected is None or file_sha256(path) == expected):
        return path
    path.unlink(missing_ok=True)
    log(f"下载 {url}")
    tmp = path.with_suffix(path.suffix + ".part")
    subprocess.run(["curl", "-sSL", "--fail", "--retry", "3", "--retry-delay", "2",
                    "-o", str(tmp), url], check=False)
    if not tmp.exists() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"下载失败：{url}")
    tmp.rename(path)
    if expected is not None and file_sha256(path) != expected:
        path.unlink()
        raise SystemExit(f"{path.name} 的校验值和预期对不上")
    return path


def fetch_from_mirrors(relative, path, expected):
    """按镜像顺序试同一个相对路径（比如 dist/2026-11-27/rustc-1.100.1-src.tar.xz）。"""
    if path.exists() and file_sha256(path) == expected:
        return path
    for base in DIST_MIRRORS:
        try:
            return fetch(f"{base}/{relative}", path, expected)
        except SystemExit as error:
            log(f"  {base} 没下来：{error}")
    raise SystemExit(f"哪个镜像都下不了 {relative}")


# ── 工具 ─────────────────────────────────────────────────────────────────────

def find_ndk():
    sdk = Path(os.environ.get("ANDROID_HOME", Path.home() / "Library" / "Android" / "sdk"))
    ndk = Path(os.environ.get("ZCODE_NDK", sdk / "ndk" / NDK_VERSION))
    tools = ndk / "toolchains" / "llvm" / "prebuilt" / "darwin-x86_64" / "bin"
    clang = tools / f"aarch64-linux-android{NDK_API}-clang"
    for path in (clang, tools / "llvm-strip", tools / "llvm-readelf", tools / "llvm-nm"):
        if not path.exists():
            raise SystemExit(f"找不到 NDK 的 {path.name}：{tools}（可以用 ZCODE_NDK 指定别的 NDK 目录）")
    return ndk, tools


def ensure_rustup():
    """装一份 darwin 版 rustc（aarch64-linux-android 目标也装上）。只放缓存目录，不动用户的 shell 和系统位置。"""
    rustup = TOOLS / "rustup-init"
    if not rustup.exists():
        fetch(f"{DIST_MIRRORS[0]}/rustup/dist/{RUSTUP_HOST}/rustup-init", rustup)
        rustup.chmod(0o755)
    env = dict(os.environ)
    env.update({
        "CARGO_HOME": str(CACHE / "cargo"),
        "RUSTUP_HOME": str(CACHE / "rustup"),
        "RUSTUP_DIST_SERVER": DIST_MIRRORS[0],
        "RUSTUP_UPDATE_ROOT": f"{DIST_MIRRORS[0]}/rustup",
    })
    rustc = Path(env["CARGO_HOME"]) / "bin" / "rustc"
    if not rustc.exists():
        log("装 rustup（只为拿一个能跑的 darwin 版 rustc）…")
        run([str(rustup), "-y", "--no-modify-path", "--profile", "minimal",
             "--default-toolchain", RUST_VERSION, "--default-host", RUSTUP_HOST], env=env)
    run([str(Path(env["CARGO_HOME"]) / "bin" / "rustup"), "target", "add", "aarch64-linux-android",
         "--toolchain", f"{RUST_VERSION}-{RUSTUP_HOST}"], env=env)
    return rustc, env


def ensure_cmake():
    """bootstrap 和 LLVM 都要 cmake + ninja。优先用现成的（PATH 上、或者 Android SDK 里那份），都没有就用 pip 装进 venv。"""
    bindir = TOOLS / "bin"
    bindir.mkdir(parents=True, exist_ok=True)
    have = shutil.which("cmake")
    sdk_cmake = Path(os.environ.get("ANDROID_HOME", Path.home() / "Library" / "Android" / "sdk")) / "cmake"
    if not have and sdk_cmake.exists():
        versions = sorted(p for p in sdk_cmake.iterdir() if (p / "bin" / "cmake").exists())
        if versions:
            have = str(versions[-1] / "bin" / "cmake")
    if have:
        (bindir / "cmake").unlink(missing_ok=True)
        (bindir / "cmake").symlink_to(Path(have).resolve())
        ninja = Path(have).with_name("ninja")
        if not ninja.exists():
            ninja = shutil.which("ninja")
            if not ninja:
                raise SystemExit("找到了 cmake 但没有 ninja（LLVM 要用）")
        (bindir / "ninja").unlink(missing_ok=True)
        (bindir / "ninja").symlink_to(Path(ninja).resolve())
        return bindir
    venv = TOOLS / "venv"
    python = venv / "bin" / "python"
    if not python.exists():
        log("建 venv 装 cmake/ninja …")
        run([sys.executable, "-m", "venv", str(venv)])
        run([str(venv / "bin" / "pip"), "install", "-q", "-i", "https://mirrors.aliyun.com/pypi/simple/",
             "cmake", "ninja"])
    (bindir / "cmake").unlink(missing_ok=True)
    (bindir / "cmake").symlink_to(venv / "bin" / "cmake")
    (bindir / "ninja").unlink(missing_ok=True)
    (bindir / "ninja").symlink_to(venv / "bin" / "ninja")
    return bindir


def ensure_source():
    """下源码包、核对校验值、解开。返回源码树（x.py 就在里面）。"""
    tarball = fetch_from_mirrors(f"dist/{RUST_DATE}/{SRC_TARBALL}", DL / SRC_TARBALL, SRC_SHA256)
    tree = SRC_ROOT / f"rustc-{RUST_VERSION}-src"
    stamp = tree / "src" / "bootstrap" / "Cargo.toml"
    if not stamp.exists():
        log(f"解源码到 {tree} …")
        if tree.exists():
            shutil.rmtree(tree)
        SRC_ROOT.mkdir(parents=True, exist_ok=True)
        with tarfile.open(tarball) as tar:
            members = [m for m in tar.getmembers() if m.isdir() or m.isfile()]
            if len(members) != len(tar.getmembers()):
                raise SystemExit("源码包里有不认识的条目（链接/设备文件）")
            tar.extractall(SRC_ROOT, members=members)
    return tree


def write_config(tree, ndk, tools):
    """写 bootstrap 的 config.toml。里面的绝对路径都是开发机上的，只在缓存目录里，不进仓库。

    几个非默认值为什么这么写：
      - host 只有 android：target 是 android + wasm32-wasip1；bootstrap 会自己补一个 darwin 的 stage1 来编 std。
      - link-shared：LLVM 做成 libLLVM-*.so，rustc 和 clippy 共用一份。
      - rustflags 只加在 android 目标上：加在 [build] 上会连 darwin 的构建脚本一起加，ld64 不认 -z。
      - LDFLAGS_aarch64_linux_android（见 build()）给 LLVM 的 cmake 加同样的对齐参数。
    """
    clang = tools / f"aarch64-linux-android{NDK_API}-clang"
    cxx = tools / f"aarch64-linux-android{NDK_API}-clang++"
    config = f"""[build]
host = ["aarch64-linux-android"]
target = ["aarch64-linux-android", "wasm32-wasip1"]
android-ndk = "{ndk}"

[llvm]
download-ci-llvm = false
targets = "AArch64;WebAssembly"
experimental-targets = ""
link-shared = true
assertions = false
ninja = true

[build.tool.cargo]
# cargo 的 HTTPS 要 OpenSSL。交叉编到 android 时没有现成的 openssl 可以用，让它带源码自己编
# （rust 源码包的 vendor/openssl-src 里有那份源码，它认 ANDROID_NDK_HOME）。
features = ["vendored-openssl"]

[target.aarch64-linux-android]
cc = "{clang}"
cxx = "{cxx}"
ar = "{tools / 'llvm-ar'}"
linker = "{clang}"
rustflags = ["-C", "link-arg=-Wl,-z,max-page-size=16384"]

[rust]
debug = false
debuginfo-level = 0
# 默认不开（只有 x86_64-linux 默认开）。我们要 rust-lld 当手机上的链接器，所以要显式打开：
# 它会把 rust-lld 装进 sysroot 的 lib/rustlib/<目标>/bin/。
lld = true


"""
    path = tree / "config.toml"
    if not path.exists() or path.read_text(encoding="utf-8") != config:
        path.write_text(config, encoding="utf-8")
    return path


def prefetch_stage0(tree):
    """把引导编译器备进 build/cache/stage0/（bootstrap 自己也会下，但它的地址慢；校验值在源码包的 src/stage0 里）。"""
    cache = tree / "build" / "cache" / "stage0"
    cache.mkdir(parents=True, exist_ok=True)
    for name, expected in STAGE0:
        target = cache / name
        if target.exists() and file_sha256(target) == expected:
            continue
        fetch_from_mirrors(f"dist/{STAGE0_DATE}/{name}", target, expected)


# bootstrap 的一个坑：从 darwin 交叉编到 android、并且用共享的 LLVM（link-shared = true）时，
# 它把 host 那份 LLVM 的文件名（libLLVM-23-rust-1.100.1-stable.dylib）直接套到目标目录上，
# 目标那边实际叫 libLLVM.so.23.1-rust-1.100.1-stable，于是报 "File ... not found" 并 panic。
# 这里给源码树打一个小补丁：找不到那个名字时按目标目录里真正的 libLLVM.so.* 来。只改缓存里的源码树，不动仓库。
BOOTSTRAP_PATCH_OLD = """            let file = if let Ok(relative_path) = Path::new(file).strip_prefix(build_llvm_out) {
                target_llvm_out.join(relative_path)
            } else {
                PathBuf::from(file)
            };
            install_llvm_file(builder, &file, dst_libdir, install_symlink);"""

BOOTSTRAP_PATCH_NEW = """            let file = if let Ok(relative_path) = Path::new(file).strip_prefix(build_llvm_out) {
                let mapped = target_llvm_out.join(relative_path);
                // ZCODE：交叉编（darwin -> android）时按目标目录里真正的 libLLVM.so.* 找文件。
                if mapped.exists() {
                    mapped
                } else {
                    std::fs::read_dir(target_llvm_out.join("lib"))
                        .ok()
                        .and_then(|dir| {
                            dir.filter_map(|entry| entry.ok())
                                .map(|entry| entry.path())
                                .find(|path| {
                                    path.file_name()
                                        .map(|name| name.to_string_lossy().starts_with("libLLVM.so."))
                                        .unwrap_or(false)
                                })
                        })
                        .unwrap_or(mapped)
                }
            } else {
                PathBuf::from(file)
            };
            install_llvm_file(builder, &file, dst_libdir, install_symlink);"""


def patch_bootstrap(tree):
    path = tree / "src" / "bootstrap" / "src" / "core" / "build_steps" / "dist.rs"
    text = path.read_text(encoding="utf-8")
    if BOOTSTRAP_PATCH_NEW in text:
        return
    if BOOTSTRAP_PATCH_OLD not in text:
        raise SystemExit(f"给 {path.name} 打补丁失败：没找到那段代码（换了 Rust 版本就得跟着改脚本）")
    path.write_text(text.replace(BOOTSTRAP_PATCH_OLD, BOOTSTRAP_PATCH_NEW), encoding="utf-8")
    log("给 bootstrap 打了交叉编 libLLVM 的补丁（见脚本注释）")


# ── ELF 的几条硬要求 ─────────────────────────────────────────────────────────

def elf_report(path, readelf):
    """返回（类型、解释器、载入段最小对齐、NEEDED 列表、rpath）。用 NDK 的 llvm-readelf，省得自己解动态段。"""
    info = {"type": None, "interp": None, "align": None, "needed": [], "rpath": []}
    out = run([str(readelf), "-h", "-l", "-d", str(path)])
    for line in out.splitlines():
        line = line.strip()
        if line.startswith("Type:"):
            info["type"] = line.split()[1]
        elif "interpreter:" in line or line.startswith("[Requesting program interpreter"):
            info["interp"] = line.split(":")[-1].strip().strip("]")
        elif line.startswith("LOAD"):
            parts = line.split()
            info["align"] = min(info["align"] or 1 << 62, int(parts[-1], 16))
        elif "Shared library:" in line and "NEEDED" in line:
            info["needed"].append(line.rsplit("[", 1)[1].rstrip("]"))
        elif ("RUNPATH" in line or "RPATH" in line) and "Library" in line:
            info["rpath"].append(line.rsplit("[", 1)[1].rstrip("]"))
    raw = Path(path).read_bytes()
    if raw[:4] != b"\x7fELF" or raw[4] != 2 or raw[5] != 1 or struct.unpack_from("<H", raw, 18)[0] != 183:
        raise SystemExit(f"{Path(path).name} 不是 64 位小端的 AArch64 ELF")
    return info


def check_elf(path, readelf, own_names=(), executable=False):
    """执行/加载的产物逐条核对：PIE、系统加载器、16KB 对齐、NEEDED 只有允许的、没有 faccessat2。"""
    name = Path(path).name
    info = elf_report(path, readelf)
    if info["type"] != "DYN":
        raise SystemExit(f"{name} 不是 PIE（ELF 类型 {info['type']}）：在安卓上执行不了")
    if executable and info["interp"] != "/system/bin/linker64":
        raise SystemExit(f"{name} 的系统加载器是 {info['interp']!r}，不是 /system/bin/linker64")
    if not executable and info["interp"] is not None:
        raise SystemExit(f"{name} 是共享库，不该有系统加载器")
    if (info["align"] or 0) < MIN_PAGE:
        raise SystemExit(f"{name} 的载入段只对齐到 {info['align']:#x}，不到 16KB")
    for needed in info["needed"]:
        if needed in ALLOWED_NEEDED or needed in own_names or needed.startswith(OWN_NEEDED_PREFIX):
            continue
        raise SystemExit(f"{name} 依赖了不该依赖的库：{needed}")
    if b"faccessat2" in Path(path).read_bytes():
        raise SystemExit(f"{name} 里有 faccessat2：这不是为安卓编的（见文件头的说明）")
    return info


def strip_elf(src, dst, tools, extra_args=()):
    dst.parent.mkdir(parents=True, exist_ok=True)
    run([str(tools / "llvm-strip"), *extra_args, "-o", str(dst), str(src)])
    return dst


def dynstr_range(path, readelf):
    """找到 .dynstr 在文件里的区间（偏移、长度）。"""
    out = run([str(readelf), "-S", "-W", str(path)])
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 6 and parts[1] == ".dynstr":
            return int(parts[4], 16), int(parts[5], 16)
    raise SystemExit(f"{Path(path).name} 里没有 .dynstr")


def rewrite_dynstr(path, old, new, readelf):
    """把 .dynstr 里的一条字符串换个名字（只换内容，不动偏移）。

    LLVM 的 .so 名字是 libLLVM.so.23.1-rust-1.100.1-stable（SONAME 也是它，Linux 的习惯）。这个名字不以 .so
    结尾，Gradle 的 jniLibs 只打包 *.so，会把它丢掉。所以把名字改成 libLLVM-23-rust-1.100.1-stable.so：
    比原来短，用 NUL 补齐，后面的字符串位置不变（安卓加载器按 NEEDED 里的名字找文件，改完两边一致就行）。
    """
    data = bytearray(Path(path).read_bytes())
    offset, size = dynstr_range(path, readelf)
    region = bytes(data[offset:offset + size])
    old_bytes, new_bytes = old.encode(), new.encode()
    if len(new_bytes) >= len(old_bytes):
        raise SystemExit(f"新名字 {new} 不比重名字短，换不了")
    if region.count(old_bytes) != 1:
        raise SystemExit(f"{Path(path).name} 的 .dynstr 里 {old} 出现 {region.count(old_bytes)} 次，不敢改")
    start = offset + region.find(old_bytes)
    data[start:start + len(old_bytes)] = new_bytes + b"\0" * (len(old_bytes) - len(new_bytes))
    Path(path).write_bytes(bytes(data))


def rename_llvm_dylib(paths, readelf, old, new):
    """把 libLLVM 的 SONAME 和所有引用它的 NEEDED 一起改名。"""
    for path in paths:
        data = Path(path).read_bytes()
        if old.encode() not in data:
            continue
        rewrite_dynstr(path, old, new, readelf)
    return new


def libcxx_symbols(tools):
    """包里那份 libc++_shared.so 导出的符号（LLVM 需要的都在里面才敢复用）。"""
    path = JNIBS / "libc++_shared.so"
    out = run([str(tools / "llvm-nm"), "-D", "--defined-only", str(path)])
    return {line.split()[-1].split("@")[0] for line in out.splitlines() if line.strip()}


def undefined_cxx_symbols(path, tools, defined):
    """产物里没解析的 C++ 符号（_Z 开头的乱码名）：这些只能由 libc++ 提供，用来验包里那份够不够新。

    只挑 _Z 开头的：__cxa_* 这类是 bionic 的 libc.so 给的，不该算在 libc++ 头上。
    """
    out = run([str(tools / "llvm-nm"), "-D", "--undefined-only", str(path)])
    missing = []
    for line in out.splitlines():
        parts = line.split()
        if not parts:
            continue
        symbol = parts[-1].split("@")[0]
        if not symbol.startswith("_Z"):
            continue
        if symbol not in defined:
            missing.append(symbol)
    return missing


# ── 编 ───────────────────────────────────────────────────────────────────────

def build_env(tools):
    env = dict(os.environ)
    ndk, ndk_tools = find_ndk()
    env.update({
        "PATH": f"{tools}:{env.get('PATH', '')}",
        # LLVM 的 cmake 从这几个变量找 NDK 和 16KB 对齐参数（[llvm] ldflags 对 darwin 那份也生效，不能用）。
        "ANDROID_NDK_HOME": str(ndk),
        "ANDROID_NDK": str(ndk),
        "LDFLAGS_aarch64_linux_android": "-Wl,-z,max-page-size=16384",
        "RUSTUP_DIST_SERVER": DIST_MIRRORS[0],
    })
    return env


def xpy(tree, args, env, log_name):
    LOGS.mkdir(parents=True, exist_ok=True)
    log_path = LOGS / log_name
    log(f"x.py {' '.join(args)}  →  {log_path}")
    with open(log_path, "w", encoding="utf-8") as log_file:
        proc = subprocess.run(
            [sys.executable, "./x.py", *args], cwd=tree, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        log_file.write(proc.stdout)
    if proc.returncode != 0:
        sys.stdout.write(proc.stdout[-4000:])
        raise SystemExit(f"x.py {' '.join(args)} 失败，完整日志在 {log_path}")
    return proc.stdout


def build(tree, env, with_clippy=True):
    """编 android host 的 rustc/cargo/rustfmt/clippy（stage 2；顺带编出 aarch64-linux-android 的标准库）。"""
    tools = ["compiler/rustc", "src/tools/cargo", "src/tools/rustfmt"]
    if with_clippy:
        tools.append("src/tools/clippy")
    xpy(tree, ["build", "--stage", "2", "--host", "aarch64-linux-android", *tools],
        env, "build-android.log")
    return tree / "build" / "aarch64-linux-android" / "stage2"


def ensure_wasm_std():
    """wasm32-wasip1 的标准库用官方那一份（同一个版本、同一个 commit，元数据认得上；里面还带 wasi-libc 的
    libc.a 和 crt1-*.o，手机上链 wasm 要这几个）。

    为什么不自己编：在源码树里编 wasm32-wasip1 的 std 要求给 bootstrap 一个 wasi-sdk（wasi-libc 的 sysroot），
    多一份 100 多 MB 的下载和一份许可证，换来的东西和官方那一份完全一样。
    """
    name = f"rust-std-{RUST_VERSION}-wasm32-wasip1.tar.xz"
    tarball = fetch_from_mirrors(f"dist/{RUST_DATE}/{name}", DL / name, WASM_STD_SHA256)
    target = CACHE / "wasm-std"
    tree = target / f"rust-std-{RUST_VERSION}-wasm32-wasip1"
    libdir = tree / "rust-std-wasm32-wasip1" / "lib" / "rustlib" / "wasm32-wasip1"
    if not libdir.exists():
        if tree.exists():
            shutil.rmtree(tree)
        target.mkdir(parents=True, exist_ok=True)
        with tarfile.open(tarball) as tar:
            tar.extractall(target, members=[m for m in tar.getmembers() if m.isdir() or m.isfile()])
    if not (libdir / "lib").exists():
        raise SystemExit(f"解出来的 {libdir} 里没有 lib")
    return libdir


def find_program(stage, relative):
    """找一个要打进包的程序。跨编时 rustfmt/clippy 在 stage2/bin 里，cargo 在 build/<构建机>/stage2-tools/<目标>/release/ 下。"""
    direct = stage / relative
    if direct.exists():
        return direct
    name = Path(relative).name
    for candidate in sorted(stage.parent.parent.glob(f"*/stage2-tools/aarch64-linux-android/release/{name}")):
        return candidate
    raise SystemExit(f"没找到 {relative}（x.py 没编出来？）")


def rustlib_libdir(build, target):
    """某个目标的标准库目录（libcore-*.rlib 那些）。跨编时它在能跑的那台机器的 stage1 下。"""
    for path in sorted(build.glob(f"*/stage*/lib/rustlib/{target}/lib")):
        if any(path.glob("libstd-*.rlib")):
            return path
    raise SystemExit(f"没找到 {target} 的标准库（在 {build} 下找了 */stage*/lib/rustlib/{target}/lib）")


def stage2_artifacts(stage, with_clippy=True):
    """从 stage2 里挑出要打进包的东西：有名字改名的，带哈希的保留原名。"""
    programs, kept = [], []
    for relative, name in PROGRAMS:
        if not with_clippy and name == "libzcclippy.so":
            continue
        programs.append((find_program(stage, relative), name))
    for relative_dir, prefix in KEEP_NAME:
        found = sorted(p for p in (stage / relative_dir).iterdir()
                       if p.name.startswith(prefix) and not p.is_symlink())
        if not found:
            raise SystemExit(f"没找到 {relative_dir}/{prefix}*")
        if len(found) > 1:
            raise SystemExit(f"{relative_dir}/{prefix}* 有好几个，不知道怎么挑：{[p.name for p in found]}")
        kept.append((found[0], found[0].name))
    return programs, kept


def install(with_clippy=True):
    ndk, ndk_tools = find_ndk()
    robust_assert_machine()
    rustc, _ = ensure_rustup()
    tools = ensure_cmake()
    tree = ensure_source()
    write_config(tree, ndk, ndk_tools)
    prefetch_stage0(tree)
    patch_bootstrap(tree)
    env = build_env(tools)
    stage = build(tree, env, with_clippy)

    programs, kept = stage2_artifacts(stage, with_clippy)
    JNIBS.mkdir(parents=True, exist_ok=True)
    RUST.mkdir(parents=True, exist_ok=True)

    # 先 strip 到临时目录，再核对 ELF，最后才拷进仓库（出错时仓库里不会留半成品）。
    work = CACHE / "out"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)

    names = {}
    for path, name in programs + kept:
        names[name] = strip_elf(path, work / name, ndk_tools)

    # libLLVM 的 SONAME 是 libLLVM.so.23.1-rust-1.100.1-stable：不以 .so 结尾，Gradle 的 jniLibs 会把它丢掉。
    # 改成 libLLVM-23.1-rust-1.100.1-stable.so，并把引用它的 NEEDED 一起改（只改 .dynstr 里的字符串，不动偏移）。
    llvm_name = next((n for n in names if n.startswith("libLLVM.so.")), None)
    if llvm_name:
        new_llvm = llvm_name.replace(".so.", "-") + ".so"
        rename_llvm_dylib(names.values(), ndk_tools / "llvm-readelf", llvm_name, new_llvm)
        names[new_llvm] = names.pop(llvm_name)
        if llvm_name != new_llvm:
            log(f"  libLLVM 改名：{llvm_name} → {new_llvm}")

    own = set(names)
    executables = {n for _, n in programs}
    for name, path in names.items():
        executable = name in executables
        check_elf(path, ndk_tools / "llvm-readelf", own, executable=executable)

    # libc++：LLVM 要的是 libc++_shared.so，包里 Compose 那份顶上，只核对符号全不全。
    defined = libcxx_symbols(ndk_tools)
    for name in own:
        missing = undefined_cxx_symbols(names[name], ndk_tools, defined)
        if missing:
            raise SystemExit(f"{name} 缺 {len(missing)} 个 libc++ 符号（包里那份太老）：{missing[:5]}")

    for name, path in names.items():
        target = JNIBS / name
        shutil.copyfile(path, target)
        target.chmod(target.stat().st_mode | 0o111)
        log(f"  {name}  {target.stat().st_size / 1048576:.1f} MB")

    count = pack_sysroot(tree, ndk)
    write_sources(names, count)
    total = sum((JNIBS / n).stat().st_size for n in names)
    log(f"完成：{len(names)} 个库/程序共 {total / 1048576:.1f} MB，"
        f"sysroot 包 {SYSROOT_ZIP.stat().st_size / 1048576:.1f} MB（{count} 个文件）")
    log("再跑一遍 python3 -I tools/fetch-rust-toolchain.py --check")


def robust_assert_machine():
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        raise SystemExit("这个脚本只在 darwin/arm64 的开发机上跑过（NDK 路径、引导编译器都是按它写的）")


# ── sysroot ──────────────────────────────────────────────────────────────────

def pack_sysroot(tree, ndk):
    """把标准库打成确定性 zip：里面的 lib/rustlib/<目标>/lib/... 和 --sysroot 指的目录对得上。

    只放「被读、不被执行」的东西：两个目标的 rlib、proc-macro 的 .so，加上 NDK 的 crt 对象
    （rust-lld 不会自己加，手机侧要显式给，放 zip 里免得另外再下发一份）。
    libLLVM 不算：它要放安装库目录（rustc 运行时按名字加载），放 zip 里只是白占十几 MB。
    """
    build = tree / "build"
    wasm_libdir = ensure_wasm_std() / "lib"
    libdirs = {"aarch64-linux-android": rustlib_libdir(build, "aarch64-linux-android"),
               "wasm32-wasip1": wasm_libdir}
    entries = {}
    for target, libdir in libdirs.items():
        for path in sorted(libdir.iterdir()):
            if not path.is_file() or path.suffix not in (".rlib", ".rmeta", ".so", ".a"):
                continue
            if path.name.startswith("libLLVM"):
                continue
            entries[f"lib/rustlib/{target}/lib/{path.name}"] = path.read_bytes()
        # wasm 的 self-contained（wasi-libc 的 libc.a、crt1-*.o）：链 wasm 程序要用
        self_contained = libdir / "self-contained"
        if self_contained.is_dir():
            for path in sorted(self_contained.iterdir()):
                if path.is_file():
                    entries[f"lib/rustlib/{target}/lib/self-contained/{path.name}"] = path.read_bytes()
    if not any("/libstd-" in name for name in entries):
        raise SystemExit("sysroot 里没有 libstd：标准库没编出来")
    sysroot = ndk / "toolchains" / "llvm" / "prebuilt" / "darwin-x86_64" / "sysroot" / "usr" / "lib" / \
        "aarch64-linux-android" / str(NDK_API)
    for name in ("crtbegin_dynamic.o", "crtend_android.o"):
        source = sysroot / name
        if not source.exists():
            raise SystemExit(f"NDK 里没有 {source}")
        entries[f"lib/rustlib/aarch64-linux-android/lib/self-contained/{name}"] = source.read_bytes()
    write_zip(SYSROOT_ZIP, entries)
    return len(entries)


def write_zip(path, entries):
    """固定时间戳、按键排序、固定压缩级别：同样的内容每次得到同样的包。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name in sorted(entries):
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, entries[name])


def write_sources(names, count):
    lines = [
        "Rust 工具链（为安卓编，host = aarch64-linux-android）——来源和校验值。由 tools/fetch-rust-toolchain.py 生成，不要手改。",
        "",
        f"Rust {RUST_VERSION}（{RUST_DATE}，https://static.rust-lang.org/dist），许可证 MIT / Apache-2.0（见源码包里的 LICENSE-MIT、LICENSE-APACHE）。",
        f"LLVM（源码包 src/llvm-project 里那一份）随 Rust 分发，许可证 Apache-2.0 WITH LLVM-exception。",
        f"引导编译器 {RUST_VERSION} 之前的稳定版（1.99.0，{STAGE0_DATE}），同上许可。",
        f"crtbegin_dynamic.o / crtend_android.o 来自 NDK {NDK_VERSION}（compiler-rt，Apache-2.0 WITH LLVM-exception）。",
        "编法：",
        f"  host = aarch64-linux-android，target = aarch64-linux-android + wasm32-wasip1；C 部分用 NDK {NDK_VERSION} 的",
        f"  aarch64-linux-android{NDK_API}-clang（bionic，不是 Linux glibc/musl）。",
        "  ./x.py build --stage 2 --host aarch64-linux-android compiler/rustc src/tools/cargo src/tools/rustfmt src/tools/clippy",
        "  ./x.py build --stage 1 --host aarch64-apple-darwin --target wasm32-wasip1 library/std",
        "  LLVM 从源码编（download-ci-llvm = false），只留 AArch64 和 WebAssembly 两个后端，链接成 libLLVM-*.so 共用；",
        "  16KB 页对齐靠 -Wl,-z,max-page-size=16384（rustc 产物走 target rustflags，LLVM 走 LDFLAGS_aarch64_linux_android）；",
        "  全部用 NDK 的 llvm-strip 去掉符号。为什么这么做见脚本头部的说明。",
        "",
        "输入：",
        f"  {SRC_SHA256}  {SRC_TARBALL}",
    ]
    for name, expected in STAGE0:
        lines.append(f"  {expected}  {name}")
    lines += ["", "产出（每行「校验值  路径」）："]
    for name in sorted(names):
        lines.append(f"  {file_sha256(JNIBS / name)}  jniLibs/arm64-v8a/{name}")
    lines.append(f"  {file_sha256(SYSROOT_ZIP)}  rust/rust-sysroot.zip")
    lines.append("")
    lines.append(f"  rust-sysroot.zip 共 {count} 个文件：aarch64-linux-android 和 wasm32-wasip1 的 rlib、libproc_macro-*.so，"
                 f"外加 NDK 的 crtbegin_dynamic.o / crtend_android.o。")
    SOURCES.write_text("\n".join(lines) + "\n", encoding="utf-8")


# ── 核对 ─────────────────────────────────────────────────────────────────────

def check():
    """核对仓库里的产物：都在、和 SOURCES.txt 记的校验值一致、ELF 的几条硬要求都满足。"""
    if not SOURCES.exists():
        raise SystemExit(f"缺少 {SOURCES}（先跑 python3 -I tools/fetch-rust-toolchain.py）")
    ndk_tools = find_ndk()[1]
    recorded = {}
    for line in SOURCES.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) == 2 and len(parts[0]) == 64:
            recorded[parts[1]] = parts[0]
    expected = [f"jniLibs/arm64-v8a/{name}" for name in recorded
                if name.startswith("jniLibs/arm64-v8a/")] + ["rust/rust-sysroot.zip"]
    for relative in expected:
        if relative not in recorded:
            raise SystemExit(f"SOURCES.txt 里没有记 {relative}")
        path = PREBUILT / relative
        if not path.exists():
            raise SystemExit(f"缺少 {path}")
        if file_sha256(path) != recorded[relative]:
            raise SystemExit(f"{relative} 和 SOURCES.txt 里记的校验值对不上")
    names = {Path(r).name for r in expected if r.startswith("jniLibs/")}
    for name in names:
        if not name.startswith(("libzcrust", "librustc_driver-", "libLLVM-", "libproc_macro-")):
            raise SystemExit(f"jniLibs 里混进了不该带的：{name}")
        check_elf(JNIBS / name, ndk_tools / "llvm-readelf", names)
    for name in ("libzcrustc.so", "libzccargo.so", "libzcrustlld.so"):
        if name not in names:
            raise SystemExit(f"缺少必放的那几个：{name}")
    with zipfile.ZipFile(SYSROOT_ZIP) as z:
        entries = set(z.namelist())
        for must in ("lib/rustlib/aarch64-linux-android/lib/libcore-", "lib/rustlib/wasm32-wasip1/lib/libcore-"):
            if not any(e.startswith(must) for e in entries):
                raise SystemExit(f"rust-sysroot.zip 里缺少 {must}*")
        for must in ("lib/rustlib/aarch64-linux-android/lib/self-contained/crtbegin_dynamic.o",
                     "lib/rustlib/aarch64-linux-android/lib/self-contained/crtend_android.o"):
            if must not in entries:
                raise SystemExit(f"rust-sysroot.zip 里缺少 {must}")
        if not any("libproc_macro-" in e for e in entries):
            raise SystemExit("rust-sysroot.zip 里缺少 libproc_macro-*.so")
        bad = [e for e in entries if not e.startswith("lib/rustlib/")]
        if bad:
            raise SystemExit(f"rust-sysroot.zip 里有不该带的：{bad[:3]}")
    log(f"ok：Rust 工具链的 {len(names)} 个产物都在、校验值一致、ELF 的硬要求都满足"
        f"（sysroot 包 {len(entries)} 个文件）")


def main():
    parser = argparse.ArgumentParser(description="把 Rust 工具链做成能在安卓上跑的版本")
    parser.add_argument("--check", action="store_true", help="只核对仓库里的产物，不下载也不编")
    parser.add_argument("--no-clippy", action="store_true",
                        help="不带 clippy（它和 rustc 一样大，就是编译器加一层检查；默认带）")
    args = parser.parse_args()
    check() if args.check else install(with_clippy=not args.no_clippy)


if __name__ == "__main__":
    main()
