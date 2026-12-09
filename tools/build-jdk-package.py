#!/usr/bin/env python3
# 把 Termux 的 OpenJDK 17 做成 App 可以「每个项目下一份」的 aarch64 JDK 包。
#
#   python3 -I tools/build-jdk-package.py            从零重建：下载 → 校验 → 解包 → 裁剪 → 重编
#                                                      libandroid-spawn → 改 RUNPATH → 换 cacerts →
#                                                      写 NOTICE → 打确定性 zip → 体检
#   python3 -I tools/build-jdk-package.py --check    重建一遍，和已有包的 sha256 比较（证明可复现），
#                                                      再对已有包做一遍体检
#
# 产物（不进仓库）：
#   ~/.zcode-android/deps/jdk-17.0.21.1-android-arm64.zip
#   下载缓存：~/.zcode-android/deps-cache/
#
# 为什么是 Termux 的 openjdk-17：
#   - 它是少数为 aarch64 Android（bionic）真正编过的 OpenJDK，java/javac/jar/keytool 都能跑；
#   - 官方 linux-aarch64 包链接 glibc，安卓上起不来；
#   - 这个包的 ELF 已经全部按 16KB 内存页对齐（0x4000），只有它依赖的 libandroid-spawn.so 是 4KB，
#     所以这里自己重编那一个库（源码是 termux-packages 里的 posix_spawn.cpp，BSD-2-Clause）。
#
# 安全边界：下载来的 .deb 只做解包和静态读取，绝不执行里面的程序；唯一编译的源码是
# posix_spawn.cpp（和它的头文件），编译用本机 NDK 的 clang++。
#
# 可复现性：所有输入都钉死 sha256；zip 用固定时间戳、固定顺序、UTF-8 文件名；libandroid-spawn.so
# 的编译命令固定，且不带调试信息（同一台机器上重复编译逐字节相同）。
import argparse
import hashlib
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

HOME = Path.home()
CACHE = HOME / ".zcode-android" / "deps-cache"
OUT_DIR = HOME / ".zcode-android" / "deps"
OUTPUT = OUT_DIR / "jdk-17.0.21.1-android-arm64.zip"

# 包根目录留空：App 的清单是 strip=0（engine/project-deps.mjs 里 jdk 那一项），
# 解压后 ZCODE_JDK_HOME 直接指向 bin/、lib/、release 所在的那一层。
PACKAGE_ROOT = ""

NDK_VERSION = "27.2.12479018"
ANDROID_API = 29

# Termux 主仓库的镜像。文件都按 sha256 校验，换镜像不会换内容。
MIRRORS = (
    "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/",
    "https://mirrors.bfsu.edu.cn/termux/apt/termux-main/",
)

# 主包。sha256 / 大小来自镜像的 dists/stable/main/binary-aarch64/Packages。
OPENJDK = {
    "filename": "pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb",
    "sha256": "2a5d2dd9da2bca153877b664a100495262562c4a7bb6c850b00c1d6412b4c6b8",
    "size": 96280964,
    "version": "17.0.21.1",
    "root": "data/data/com.termux/files/usr/lib/jvm/java-17-openjdk",
}

# 一起带的 Termux 库。包 sha256 来自同一个 Packages 索引；解出来的文件再钉一次 sha256/大小。
DEPENDENCIES = (
    {
        "name": "zlib",
        "filename": "pool/main/z/zlib/zlib_1.4_aarch64.deb",
        "sha256": "e3027565ae50bcd8ba5113c988b589754ae192c9cc3e6afbe3e4ed7c06b2598e",
        "size": 63780,
        "member": "data/data/com.termux/files/usr/lib/libz.so.1",
        "target": "lib/libz.so.1",
        "file_sha256": "df5e95e3ea1ffb8f2e0dcebfc43a6c0824b6aebec11752ad8f8764123e24f8a6",
        "file_size": 74056,
    },
    {
        "name": "libandroid-shmem",
        "filename": "pool/main/liba/libandroid-shmem/libandroid-shmem_0.7_aarch64.deb",
        "sha256": "0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6",
        "size": 7216,
        "member": "data/data/com.termux/files/usr/lib/libandroid-shmem.so",
        "target": "lib/libandroid-shmem.so",
        "file_sha256": "84475798e07c8174dbbfaec70a827fdb02f19ffa69a589380c13e7507fd0e731",
        "file_size": 14432,
    },
    {
        "name": "ca-certificates-java",
        "filename": "pool/main/c/ca-certificates-java/ca-certificates-java_1:2026.12.03_all.deb",
        "sha256": "a9573b7fe917f79f8e53ee7c0d92452d831fd1e6929f7adec396f5ec8b676957",
        "size": 89292,
        "member": "data/data/com.termux/files/usr/etc/tls/certs/java/cacerts",
        "target": "lib/security/cacerts",
        "file_sha256": "37265710555fa610af80b61e0c85db35ecb8dad8edfb685dd8f39ac7bb381b0d",
        "file_size": 130503,
    },
)

# libandroid-spawn：源码固定到 termux-packages 的一个提交（不是 master 的最新版），文件和 sha256 都钉死。
SPAWN_COMMIT = "c1fc84723d9581bf3ca942b7f67c0be68d332d8c"
SPAWN_DIR = f"packages/libandroid-spawn"
SPAWN_FILES = {
    "posix_spawn.cpp": "5267405b1b14fcbe885bd815d9bd5dde94144dc90b319d6f4be17e47f43bcad3",
    "posix_spawn.h": "5cc27528237cf17727709eaab624f20878b71013b2eb265e3a6e6dae1e4294a0",
    "LICENSE": "511ce23b36ca7dd3858570d8ee3054ceed18e12d284f96661d030a82590a5954",
}
# 优先用 jsDelivr 的 GitHub 镜像（国内可达）；raw.githubusercontent.com 作为退路。
SPAWN_URLS = (
    "https://fastly.jsdelivr.net/gh/termux/termux-packages@{commit}/{path}/{name}",
    "https://cdn.jsdelivr.net/gh/termux/termux-packages@{commit}/{path}/{name}",
    "https://raw.githubusercontent.com/termux/termux-packages/{commit}/{path}/{name}",
)

# ── 最小集规则 ────────────────────────────────────────────────────────────────
# 只保留「跑 java/javac/jar/keytool 以及 Kotlin/Gradle（纯 JVM）」需要的东西。
# 明确列出要的；没列到的一律不要。jmods/ demo/ include/ man/ etc/ 全部不要。
KEEP_BIN = ("java", "javac", "jar", "keytool")

KEEP_CONF_FILES = (
    "conf/logging.properties",
    "conf/net.properties",
    "conf/management/jmxremote.access",
    "conf/management/jmxremote.password.template",
    "conf/management/management.properties",
    "conf/security/java.security",
    "conf/security/java.policy",
    "conf/sdp/sdp.conf.template",
)
# 这些目录整个要（policy 只有 README + limited/ + unlimited/，按普通文件展开，不留符号链接）。
KEEP_CONF_TREES = ("conf/security/policy",)

# 23 个 JDK 自己的原生库。裁掉的：libjsig、libinstrument、libjdwp、libjavajpeg、liblcms、
# libjsound、libj2pcsc（分别只在 -agentlib、imageio、声音、智能卡时才加载）。
KEEP_LIB_SO = (
    "libattach",
    "libawt",
    "libawt_headless",
    "libdt_socket",
    "libextnet",
    "libj2gss",
    "libj2pkcs11",
    "libjaas",
    "libjava",
    "libjimage",
    "libjli",
    "libmanagement",
    "libmanagement_agent",
    "libmanagement_ext",
    "libmlib_image",
    "libnet",
    "libnio",
    "libprefs",
    "librmi",
    "libsctp",
    "libsyslookup",
    "libverify",
    "libzip",
)

# lib/ 下不属于 .so 的固定文件（cacerts 在下面单独用真实文件替换）。
KEEP_LIB_FILES = (
    "lib/classlist",
    "lib/ct.sym",
    "lib/jrt-fs.jar",
    "lib/jspawnhelper",
    "lib/jvm.cfg",
    "lib/modules",
    "lib/server/libjvm.so",
    "lib/tzdb.dat",
)
KEEP_LIB_TREES = ("lib/jfr",)
KEEP_LIB_SECURITY = ("lib/security/blocked.certs", "lib/security/default.policy", "lib/security/public_suffix_list.dat")

# 三个 Termux 库的 RUNPATH 只需要 $ORIGIN；JDK 自己的库要能同时找到 lib/ 和 lib/server/。
TERMUX_LIBS = ("libz.so.1", "libandroid-shmem.so", "libandroid-spawn.so")
RUNPATH_JDK_LIB = "$ORIGIN:$ORIGIN/server"
RUNPATH_LIBJVM = "$ORIGIN:$ORIGIN/.."
RUNPATH_TERMUX = "$ORIGIN"


class BuildError(Exception):
    """可以预期的失败：打印一行中文错误，不甩 traceback。"""


def log(text=""):
    print(text, flush=True)


def fail(text):
    raise BuildError(text)


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(1 << 20)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def is_within(path, root):
    path = Path(path).resolve()
    root = Path(root).resolve()
    return path == root or root in path.parents


def package_path(relative):
    """包内相对路径 → zip 条目名 / 解压后的路径。"""
    return f"{PACKAGE_ROOT}/{relative}" if PACKAGE_ROOT else relative


def run_command(args, cwd=None, what="命令"):
    """跑一条本机命令；失败时把输出尾巴打出来，便于定位。"""
    result = subprocess.run(
        [str(arg) for arg in args],
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if result.returncode != 0:
        tail = (result.stdout or "")[-3000:]
        if tail:
            log(tail)
        fail(f"{what}失败（退出码 {result.returncode}）：{Path(str(args[0])).name}")
    return result.stdout or ""


# ── 下载 ─────────────────────────────────────────────────────────────────────

def download(urls, dest, expected_sha, expected_size=None, label=None):
    """按 [urls] 依次尝试下载到 [dest]；缓存里已有且校验对得上的直接复用。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    label = label or dest.name
    if dest.exists():
        if file_sha256(dest) == expected_sha and (expected_size is None or dest.stat().st_size == expected_size):
            log(f"  缓存命中：{label}")
            return dest
        log(f"  缓存里的 {label} 校验不对，删掉重下")
        dest.unlink()
    tmp = dest.with_name(dest.name + ".part")
    last_error = None
    for url in urls:
        log(f"  下载：{url}")
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-jdk-builder/1.0"})
            with urllib.request.urlopen(request, timeout=120) as response, open(tmp, "wb") as handle:
                total = int(response.headers.get("Content-Length") or 0)
                got = 0
                mark = 0
                while True:
                    chunk = response.read(1 << 20)
                    if not chunk:
                        break
                    handle.write(chunk)
                    got += len(chunk)
                    if total:
                        percent = got * 100 // total
                        if percent >= mark + 10:
                            mark = percent - percent % 10
                            log(f"    {mark}%")
            if expected_size is not None and tmp.stat().st_size != expected_size:
                raise BuildError(f"大小不对：{tmp.stat().st_size} 字节，期望 {expected_size}")
            actual = file_sha256(tmp)
            if actual != expected_sha:
                raise BuildError(f"sha256 不对：{actual}，期望 {expected_sha}")
            os.replace(tmp, dest)
            log(f"  校验通过：{label}")
            return dest
        except Exception as error:  # noqa: BLE001  换下一个地址/镜像再试
            last_error = error
            log(f"  这个地址没成：{error}")
            tmp.unlink(missing_ok=True)
    fail(f"下载不了 {label}：{last_error}")


def download_package(entry):
    urls = [f"{mirror}{entry['filename']}" for mirror in MIRRORS]
    dest = CACHE / Path(entry["filename"]).name
    return download(urls, dest, entry["sha256"], entry["size"], label=dest.name)


def fetch_spawn_sources():
    """取固定提交里的 posix_spawn.cpp / .h / LICENSE，缓存并校验。"""
    directory = CACHE / f"termux-packages-{SPAWN_COMMIT[:12]}"
    paths = {}
    for name, expected in SPAWN_FILES.items():
        urls = [template.format(commit=SPAWN_COMMIT, path=SPAWN_DIR, name=name) for template in SPAWN_URLS]
        paths[name] = download(urls, directory / name, expected, label=f"libandroid-spawn/{name}")
    return paths


# ── .deb / tar 解包（不执行任何东西）─────────────────────────────────────────

AR_MAGIC = b"!<arch>\n"


def extract_ar_member(deb_path, wanted, out_path):
    """从 ar 归档里切出一个成员（Python 自己做，不依赖系统的 ar）。"""
    with open(deb_path, "rb") as handle:
        if handle.read(len(AR_MAGIC)) != AR_MAGIC:
            fail(f"{deb_path} 不是 ar 归档")
        long_names = b""
        while True:
            header = handle.read(60)
            if not header:
                break
            if len(header) < 60 or header[58:60] != b"`\n":
                fail(f"{deb_path} 的 ar 头坏了")
            raw_name = header[:16].decode("ascii", "replace").strip()
            size = int(header[48:58].decode("ascii").strip())
            padded = size + (size & 1)
            if raw_name == "//":
                long_names = handle.read(size)
                handle.seek(size & 1, 1)
                continue
            name = raw_name.rstrip("/")
            if raw_name.startswith("/") and raw_name[1:].isdigit():
                offset = int(raw_name[1:])
                end = long_names.find(b"/\n", offset)
                if end < 0:
                    end = long_names.find(b"\n", offset)
                name = long_names[offset:end].decode("ascii", "replace")
            if name == wanted:
                out_path.parent.mkdir(parents=True, exist_ok=True)
                remaining = size
                with open(out_path, "wb") as out:
                    while remaining:
                        chunk = handle.read(min(1 << 20, remaining))
                        if not chunk:
                            fail(f"{deb_path} 里的 {wanted} 被截断了")
                        out.write(chunk)
                        remaining -= len(chunk)
                return out_path
            handle.seek(padded, 1)
    fail(f"{deb_path} 里没有 {wanted}")


def safe_extract_tar_xz(archive, dest, label):
    """解 data.tar.xz：只接受普通文件/目录/相对符号链接，拒绝越界路径。"""
    dest = dest.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:xz") as tar:
        for member in tar:
            name = member.name
            while name.startswith("./"):
                name = name[2:]
            if not name or name == ".":
                continue
            pure = PurePosixPath(name)
            if pure.is_absolute() or ".." in pure.parts:
                fail(f"{label} 里有越界路径：{member.name}")
            target = dest.joinpath(*pure.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                target.parent.mkdir(parents=True, exist_ok=True)
                source = tar.extractfile(member)
                if source is None:
                    fail(f"{label} 读不出 {member.name}")
                with open(target, "wb") as out:
                    shutil.copyfileobj(source, out, 1 << 20)
            elif member.issym():
                link = member.linkname
                if link.startswith("/"):
                    # 上游的 lib/security/cacerts 是指向 Termux 前缀的绝对链接，本来就是悬空的。
                    # 我们后面用 ca-certificates-java 里的真实文件替换它，这里不创建（也不跟随）。
                    log(f"  跳过绝对符号链接：{member.name} -> {link}")
                    continue
                resolved = (target.parent / link).resolve()
                if not is_within(resolved, dest):
                    fail(f"{label} 里的符号链接跑到外面了：{member.name} -> {link}")
                target.parent.mkdir(parents=True, exist_ok=True)
                if os.path.lexists(target):
                    target.unlink()
                os.symlink(link, target)
            elif member.islnk():
                link_name = member.linkname
                while link_name.startswith("./"):
                    link_name = link_name[2:]
                source = dest.joinpath(*PurePosixPath(link_name).parts)
                if not source.exists():
                    fail(f"{label} 里的硬链接指向不存在的文件：{member.name} -> {link_name}")
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            else:
                fail(f"{label} 里有不认识的条目类型：{member.name}")
    return dest


def unpack_deb(deb_path, work_dir, label):
    """取出 data.tar.xz 并解开，返回解开的根目录。"""
    data_tar = work_dir / "data.tar.xz"
    extract_ar_member(deb_path, "data.tar.xz", data_tar)
    root = work_dir / "root"
    safe_extract_tar_xz(data_tar, root, label)
    data_tar.unlink()
    return root


# ── ELF 的 RUNPATH 原地改写 ───────────────────────────────────────────────────

def patch_runpath(data, new_value):
    """只改 .dynstr 里的字节：新串必须不更长，剩余补 \0；文件大小和段布局不变。

    返回 (新字节, 改了什么)。参照工程里 tools/fetch-build-tools.py 的 patch_runpath()。
    """
    if data[:4] != b"\x7fELF":
        fail("不是 ELF")
    if data[4] != 2 or data[5] != 1:
        fail("不是 ELF64 小端")
    shoff = struct.unpack_from("<Q", data, 0x28)[0]
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + index * shentsize) for index in range(shnum)]
    dynamic = next((section for section in sections if section[1] == 6), None)  # SHT_DYNAMIC
    if dynamic is None:
        return bytes(data), []
    string_section = sections[dynamic[6]]
    strings = data[string_section[4]:string_section[4] + string_section[5]]
    encoded = new_value.encode()
    changed = []
    buffer = bytearray(data)
    for position in range(dynamic[4], dynamic[4] + dynamic[5], 16):
        tag, value = struct.unpack_from("<QQ", data, position)
        if tag == 0:
            break
        if tag not in (15, 29):  # DT_RPATH / DT_RUNPATH
            continue
        try:
            end = strings.index(b"\0", value)
        except ValueError:
            fail("DT_RUNPATH 指向的字符串坏了")
        old = strings[value:end]
        if old == encoded:
            continue
        if len(encoded) > len(old):
            fail(f"放不下：{old.decode(errors='replace')!r} ({len(old)}B) < {new_value!r} ({len(encoded)}B)")
        start = string_section[4] + value
        buffer[start:start + len(encoded)] = encoded
        buffer[start + len(encoded):start + len(old)] = b"\0" * (len(old) - len(encoded))
        changed.append(f"{old.decode(errors='replace')} -> {new_value}")
    return bytes(buffer), changed


def patch_file(path, new_value):
    data = path.read_bytes()
    patched, changed = patch_runpath(data, new_value)
    if len(patched) != len(data):
        fail(f"{path} 改写后大小变了")
    if patched != data:
        path.write_bytes(patched)
    return changed


def patch_all(stage):
    """按报告第 7 节的规则统一改 RUNPATH。"""
    changes = []
    changes += [("lib/server/libjvm.so", item) for item in patch_file(stage / "lib/server/libjvm.so", RUNPATH_LIBJVM)]
    for path in sorted((stage / "lib").iterdir()):
        if not path.is_file() or ".so" not in path.name:
            continue
        target = RUNPATH_TERMUX if path.name in TERMUX_LIBS else RUNPATH_JDK_LIB
        changes += [(f"lib/{path.name}", item) for item in patch_file(path, target)]
    changes += [("lib/jspawnhelper", item) for item in patch_file(stage / "lib/jspawnhelper", RUNPATH_TERMUX)]
    for path in sorted((stage / "bin").iterdir()):
        # bin/* 只是作存在性检查用；也把 Termux 绝对路径清掉，免得体检和以后误用。
        changes += [(f"bin/{path.name}", item) for item in patch_file(path, "$ORIGIN:$ORIGIN/../lib")]
    return changes


# ── 重编 libandroid-spawn.so ─────────────────────────────────────────────────

def find_ndk():
    candidates = []
    for variable in ("ANDROID_NDK_HOME", "ANDROID_NDK_ROOT"):
        value = os.environ.get(variable)
        if value:
            candidates.append(Path(value))
    for variable in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        value = os.environ.get(variable)
        if value:
            candidates.append(Path(value) / "ndk" / NDK_VERSION)
    candidates += [
        HOME / "Library" / "Android" / "sdk" / "ndk" / NDK_VERSION,
        HOME / "Android" / "Sdk" / "ndk" / NDK_VERSION,
    ]
    for candidate in candidates:
        for host in ("darwin-arm64", "darwin-x86_64"):
            binary_dir = candidate / "toolchains" / "llvm" / "prebuilt" / host / "bin"
            if (binary_dir / f"aarch64-linux-android{ANDROID_API}-clang++").exists():
                tools = {
                    "cxx": binary_dir / f"aarch64-linux-android{ANDROID_API}-clang++",
                    "readelf": binary_dir / "llvm-readelf",
                    "strip": binary_dir / "llvm-strip",
                    "nm": binary_dir / "llvm-nm",
                }
                missing = [name for name, tool in tools.items() if not tool.exists()]
                if missing:
                    fail(f"NDK 在 {candidate}，但缺 {', '.join(missing)}")
                return tools
    tried = "\n".join(f"  {path}" for path in candidates)
    fail(f"找不到 NDK {NDK_VERSION}。试过：\n{tried}\n可以设 ANDROID_NDK_HOME。")


def compile_spawn(source_paths, work_dir, ndk):
    """用 NDK 编 libandroid-spawn.so：16KB 对齐，不依赖 libc++_shared。"""
    build_dir = work_dir / "spawn-build"
    build_dir.mkdir(parents=True, exist_ok=True)
    for name in ("posix_spawn.cpp", "posix_spawn.h"):
        shutil.copyfile(source_paths[name], build_dir / name)
    output = build_dir / "libandroid-spawn.so"
    command = [
        ndk["cxx"],
        "-O2",
        "-fPIC",
        "-fno-exceptions",
        "-fno-rtti",
        "-nostdlib++",  # 代码只用 C++ 的类语法，不需要 libc++ 运行时
        "-shared",
        str(build_dir / "posix_spawn.cpp"),
        "-I",
        str(build_dir),
        "-o",
        str(output),
        "-Wl,-soname,libandroid-spawn.so",
        "-Wl,-z,max-page-size=16384",
        "-Wl,-rpath,$ORIGIN",
        "-Wl,--build-id=none",
        "-Wl,--no-undefined",
    ]
    log(f"  编译：{Path(command[0]).name} -O2 -fPIC -fno-exceptions -fno-rtti -nostdlib++ ...")
    run_command(command, cwd=build_dir, what="编译 libandroid-spawn.so")
    run_command([ndk["strip"], "--strip-unneeded", output], what="strip libandroid-spawn.so")

    dynamic = run_command([ndk["readelf"], "-dW", output], what="读 libandroid-spawn.so 的动态段")
    needed = re.findall(r"\(NEEDED\).*?\[(.*?)\]", dynamic)
    if "libc++_shared.so" in needed:
        fail("重编出来的 libandroid-spawn.so 仍然依赖 libc++_shared.so")
    if "libandroid-spawn.so" not in dynamic:
        fail("重编出来的 libandroid-spawn.so 没有 SONAME")
    if RUNPATH_TERMUX not in dynamic:
        fail("重编出来的 libandroid-spawn.so 没有 $ORIGIN RUNPATH")
    program = run_command([ndk["readelf"], "-lW", output], what="读 libandroid-spawn.so 的程序头")
    for line in program.splitlines():
        fields = line.split()
        if fields and fields[0] == "LOAD":
            if int(fields[-1], 16) < 0x4000:
                fail(f"重编出来的 libandroid-spawn.so 只有 {fields[-1]} 对齐")
    symbols = run_command([ndk["nm"], "-D", "--defined-only", output], what="读 libandroid-spawn.so 的导出符号")
    if " T posix_spawn" not in symbols:
        fail("重编出来的 libandroid-spawn.so 没有导出 posix_spawn")
    log(f"  libandroid-spawn.so：{output.stat().st_size} 字节，NEEDED={', '.join(needed)}，LOAD 对齐 0x4000")
    return output


# ── 组装最小集 ───────────────────────────────────────────────────────────────

def copy_file(source, target, mode=0o644):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    os.chmod(target, mode)


def copy_from_tree(root, stage, relative, mode=0o644):
    source = root / relative
    if not source.exists():
        fail(f"源包里缺少 {relative}")
    resolved = source.resolve()
    if not is_within(resolved, root):
        fail(f"{relative} 的符号链接跑到源包外面了")
    copy_file(resolved, stage / relative, mode)


def stage_jdk(jdk_root, stage, dependency_roots, spawn_library):
    log("  复制 bin/conf/lib/legal（按白名单）")
    for name in KEEP_BIN:
        copy_from_tree(jdk_root, stage, f"bin/{name}", 0o755)
    for relative in KEEP_CONF_FILES:
        copy_from_tree(jdk_root, stage, relative)
    for tree in KEEP_CONF_TREES:
        tree_root = jdk_root / tree
        for path in sorted(tree_root.rglob("*")):
            if path.is_file():
                relative = path.relative_to(jdk_root).as_posix()
                copy_from_tree(jdk_root, stage, relative)
    for relative in KEEP_LIB_FILES:
        mode = 0o755 if relative == "lib/jspawnhelper" else 0o644
        copy_from_tree(jdk_root, stage, relative, mode)
    for name in KEEP_LIB_SO:
        copy_from_tree(jdk_root, stage, f"lib/{name}.so")
    for tree in KEEP_LIB_TREES:
        tree_root = jdk_root / tree
        for path in sorted(tree_root.rglob("*")):
            if path.is_file():
                relative = path.relative_to(jdk_root).as_posix()
                copy_from_tree(jdk_root, stage, relative)
    for relative in KEEP_LIB_SECURITY:
        copy_from_tree(jdk_root, stage, relative)
    copy_from_tree(jdk_root, stage, "release")

    # legal/ 必须原样带。上游用相对符号链接复用 java.base 的文本；zip 里展开成普通文件，
    # 这样解压出来每个文件都是能直接读的许可证全文（不再是十几字节的链接目标字符串）。
    legal_root = jdk_root / "legal"
    legal_count = 0
    for path in sorted(legal_root.rglob("*")):
        if path.is_symlink() and not path.exists():
            fail(f"legal 里的符号链接是悬空的：{path}")
        if not path.is_file():
            continue
        resolved = path.resolve()
        if not is_within(resolved, legal_root):
            fail(f"legal 里的符号链接跑到外面了：{path}")
        relative = path.relative_to(jdk_root).as_posix()
        copy_file(resolved, stage / relative)
        legal_count += 1
    log(f"    legal/：{legal_count} 个文件")

    # 三个 Termux 库。
    copy_file(dependency_roots["zlib"], stage / "lib/libz.so.1")
    copy_file(dependency_roots["libandroid-shmem"], stage / "lib/libandroid-shmem.so")
    copy_file(spawn_library, stage / "lib/libandroid-spawn.so")
    # 真实的 cacerts（源包里那个是绝对符号链接，指向 Termux 前缀，在这里是悬空的）。
    cacerts = dependency_roots["cacerts"]
    if cacerts.stat().st_size <= 100000:
        fail(f"cacerts 太小：{cacerts.stat().st_size} 字节")
    if cacerts.read_bytes()[:4] != b"\xfe\xed\xfe\xed":
        fail("cacerts 不是 Java KeyStore（魔数不对）")
    copy_file(cacerts, stage / "lib/security/cacerts")

    # 不用 libc++ 之后就不带 libc++_shared.so 了（省 1.4 MB）。确认没有任何东西还要它。
    log("  最小集组装完成")


def write_notice(stage, source_paths):
    bsd_license = source_paths["LICENSE"].read_text(encoding="utf-8").strip()
    notice = f"""ZCode Android 内置 JDK 说明
========================================

包名：jdk-17.0.21.1-android-arm64
用途：ZCode Android App 的「项目级 JDK」。每个项目按需下载，不打进 APK，由 App 自带的启动器加载。
根目录：压缩包根目录（没有外层目录；解开后直接是 bin/、lib/、release，对应 App 清单里的 strip=0）。

一、来源与版本
  OpenJDK 17.0.21.1（aarch64），来自 Termux 的 openjdk-17 包：
    https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/{OPENJDK['filename']}
    sha256 {OPENJDK['sha256']}
    大小 {OPENJDK['size']} 字节
  上游源码：openjdk/jdk17u，tag jdk-17.0.21.1-ga
    https://github.com/openjdk/jdk17u/archive/refs/tags/jdk-17.0.21.1-ga.tar.gz
    sha256 e25ed894ac1c20173e52435d56bc3d44030e7a468a9fd12d184a097e3ebde752
  Termux 打包脚本（openjdk-17）：
    https://github.com/termux/termux-packages/tree/{SPAWN_COMMIT}/packages/openjdk-17

二、一起带的 Termux 组件
  zlib 1.4（libz.so.1）
    https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/pool/main/z/zlib/zlib_1.4_aarch64.deb
    sha256 e3027565ae50bcd8ba5113c988b589754ae192c9cc3e6afbe3e4ed7c06b2598e
    许可证：zlib License
  libandroid-shmem 0.7（libandroid-shmem.so）
    https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/pool/main/liba/libandroid-shmem/libandroid-shmem_0.7_aarch64.deb
    sha256 0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6
    许可证：BSD 2-Clause（Sergii Pylypenko / Fredrik Fornwall）
  ca-certificates-java 1:2026.12.03（lib/security/cacerts）
    https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/pool/main/c/ca-certificates-java/ca-certificates-java_1:2026.12.03_all.deb
    sha256 a9573b7fe917f79f8e53ee7c0d92452d831fd1e6929f7adec396f5ec8b676957
    cacerts 的 sha256 37265710555fa610af80b61e0c85db35ecb8dad8edfb685dd8f39ac7bb381b0d
    许可证：Mozilla CA 列表（通常按 MPL-2.0 分发）
  libandroid-spawn 0.3（libandroid-spawn.so，本项目重编）
    源码：termux-packages 提交 {SPAWN_COMMIT}
      https://github.com/termux/termux-packages/tree/{SPAWN_COMMIT}/packages/libandroid-spawn
    posix_spawn.cpp sha256 5267405b1b14fcbe885bd815d9bd5dde94144dc90b319d6f4be17e47f43bcad3
    posix_spawn.h   sha256 5cc27528237cf17727709eaab624f20878b71013b2eb265e3a6e6dae1e4294a0
    许可证：BSD 2-Clause（AOSP 血统，全文见文末）

三、许可证
  OpenJDK 17 按 GPLv2 + Classpath Exception 分发。legal/ 目录原样来自上游包，
  包含每个模块的 LICENSE / ASSEMBLY_EXCEPTION / ADDITIONAL_LICENSE_INFO 和第三方声明。
  zip 里 legal/ 下的相对符号链接已展开为普通文件（内容与链接目标完全一致）。
  这棵 JDK 树没有修改任何 Java 代码或原生代码逻辑。

四、我们改了什么
  1. 重编了 libandroid-spawn.so：用 NDK 27 的 clang++，加 -Wl,-z,max-page-size=16384
     让 LOAD 段按 16KB 对齐，并加 -nostdlib++ 去掉对 libc++_shared.so 的依赖。
     源码和编译命令见 tools/build-jdk-package.py。
  2. 原地改写 ELF 的 RUNPATH（只改 .dynstr 字节，文件大小和段布局不变）：
       lib/server/libjvm.so -> $ORIGIN:$ORIGIN/..
       lib/*.so             -> $ORIGIN:$ORIGIN/server
       三个 Termux 库         -> $ORIGIN
       lib/jspawnhelper      -> $ORIGIN
       bin/*                 -> $ORIGIN:$ORIGIN/../lib
  3. 把 lib/security/cacerts 从指向 Termux 前缀的绝对符号链接换成
     ca-certificates-java 里的真实文件。
  4. 裁掉了 jmods/ demo/ include/ man/ etc/、lib/jexec、lib/{{libjsig,libinstrument,
     libjdwp,libjavajpeg,liblcms,libjsound,libj2pcsc}}.so、lib/psfont*.properties、
     conf/sound.properties。因为重编后的 libandroid-spawn 不再需要，也去掉了 libc++_shared.so。
  5. 增加本文件。

五、对应源码
  OpenJDK 17.0.21.1 源码：https://github.com/openjdk/jdk17u/releases/tag/jdk-17.0.21.1-ga
  Termux 打包脚本与补丁：https://github.com/termux/termux-packages/tree/{SPAWN_COMMIT}/packages/openjdk-17
  libandroid-spawn 源码：https://github.com/termux/termux-packages/tree/{SPAWN_COMMIT}/packages/libandroid-spawn
  本包的构建脚本（含全部 sha256 和裁剪规则）：ZCode Android 仓库 tools/build-jdk-package.py

附：libandroid-spawn 的 BSD 2-Clause 许可证全文
--------------------------------------------------------------------
{bsd_license}
"""
    (stage / "ZCODE-JDK-NOTICE.txt").write_text(notice, encoding="utf-8")


# ── 确定性 zip ───────────────────────────────────────────────────────────────

def zip_info(arcname, is_dir, mode):
    info = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
    info.create_system = 3  # Unix
    info.compress_type = zipfile.ZIP_STORED if is_dir else zipfile.ZIP_DEFLATED
    info.external_attr = ((stat.S_IFDIR if is_dir else stat.S_IFREG) | mode) << 16
    if is_dir:
        info.external_attr |= 0x10  # DOS 目录位
    info.flag_bits |= 0x800  # 文件名按 UTF-8
    return info


def make_zip(stage, destination):
    """固定时间戳、固定顺序、UTF-8 文件名，保证同样的输入得到同样的字节。"""
    files = []
    for root, directories, names in os.walk(stage):
        directories.sort()
        names.sort()
        for name in names:
            path = Path(root) / name
            files.append(path.relative_to(stage).as_posix())
    files.sort()
    directories_set = {""}
    for relative in files:
        for parent in PurePosixPath(relative).parents:
            directories_set.add("" if str(parent) == "." else parent.as_posix())
    entries = [("", True)] if PACKAGE_ROOT else []
    entries += [(name + "/", True) for name in sorted(directories_set) if name]
    entries += [(name, False) for name in files]
    entries.sort(key=lambda item: item[0])

    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9, allowZip64=True) as archive:
        for name, is_dir in entries:
            if name == "":
                arcname = PACKAGE_ROOT + "/"
            else:
                arcname = f"{PACKAGE_ROOT}/{name}" if PACKAGE_ROOT else name
            if is_dir:
                archive.writestr(zip_info(arcname, True, 0o755), b"")
                continue
            mode = 0o755 if (name.startswith("bin/") or name == "lib/jspawnhelper") else 0o644
            info = zip_info(arcname, False, mode)
            source = stage / name
            with archive.open(info, "w") as out, open(source, "rb") as handle:
                shutil.copyfileobj(handle, out, 1 << 20)
    force_utf8_flag(destination)
    return destination


def force_utf8_flag(path):
    """把文件名统一标成 UTF-8（zip 的通用标志位 bit 11）。

    zipfile 只在文件名不是纯 ASCII 时才自动置这个位；我们的路径虽然都是 ASCII，
    但为了让「UTF-8 文件名」这条规则在 zip 元数据里也成立，这里把每个条目的
    local header 和 central directory 都补上。只改 2 字节的标志，不动偏移和内容。
    """
    data = bytearray(path.read_bytes())
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
    for info in infos:
        offset = info.header_offset
        if data[offset:offset + 4] != b"PK\x03\x04":
            fail(f"{path} 的 local header 位置不对：{info.filename}")
        flags = struct.unpack_from("<H", data, offset + 6)[0]
        struct.pack_into("<H", data, offset + 6, flags | 0x800)
    end = data.rfind(b"PK\x05\x06")
    if end < 0:
        fail(f"{path} 没有中央目录结束记录")
    count = struct.unpack_from("<H", data, end + 10)[0]
    position = struct.unpack_from("<I", data, end + 16)[0]
    for _ in range(count):
        if data[position:position + 4] != b"PK\x01\x02":
            fail(f"{path} 的中央目录坏了")
        flags = struct.unpack_from("<H", data, position + 8)[0]
        struct.pack_into("<H", data, position + 8, flags | 0x800)
        name_length, extra_length, comment_length = struct.unpack_from("<HHH", data, position + 28)
        position += 46 + name_length + extra_length + comment_length
    path.write_bytes(data)


# ── 体检 ─────────────────────────────────────────────────────────────────────

# Android 系统库（NEEDED 里允许出现、但不需要打进包的）。
SYSTEM_LIBS = {
    "libandroid.so",
    "libc.so",
    "libcamera2ndk.so",
    "libdl.so",
    "libEGL.so",
    "libGLESv1_CM.so",
    "libGLESv2.so",
    "libjnigraphics.so",
    "liblog.so",
    "libm.so",
    "libmediandk.so",
    "libnativewindow.so",
    "libneuralnetworks.so",
    "libOpenMAXAL.so",
    "libOpenSLES.so",
    "libstdc++.so",
    "libsync.so",
    "libvulkan.so",
    "libz.so",
}


def readelf(tool, mode, path, relative):
    try:
        return run_command([tool, mode, path], what=f"读 {relative} 的 ELF")
    except BuildError as error:
        fail(str(error))


def check_elf(tool, path, relative, package_libraries):
    header = readelf(tool, "-hW", path, relative)
    if "Class:" not in header or "ELF64" not in header:
        fail(f"{relative} 不是 ELF64")
    machine = ""
    for line in header.splitlines():
        if line.strip().startswith("Machine:"):
            machine = line.split(":", 1)[1].strip()
            break
    if machine != "AArch64":
        fail(f"{relative} 不是 AArch64（{machine or '未知'}）")

    program = readelf(tool, "-lW", path, relative)
    aligns = []
    for line in program.splitlines():
        fields = line.split()
        if fields and fields[0] == "LOAD":
            try:
                aligns.append(int(fields[-1], 16))
            except ValueError:
                fail(f"{relative} 的 LOAD 对齐读不出来：{line}")
    if not aligns:
        fail(f"{relative} 没有 LOAD 段")
    for align in aligns:
        if align < 0x4000:
            fail(f"{relative} 的 LOAD 段只有 {hex(align)} 对齐（要求 >= 0x4000）")

    dynamic = readelf(tool, "-dW", path, relative)
    needed = []
    runpaths = []
    for line in dynamic.splitlines():
        match = re.search(r"\((NEEDED|RUNPATH|RPATH)\)\s+.*?\[(.*?)\]", line)
        if not match:
            continue
        if match.group(1) == "NEEDED":
            needed.append(match.group(2))
        else:
            runpaths.append(match.group(2))

    for runpath in runpaths:
        if "/data/data/com.termux" in runpath or "/com.termux" in runpath:
            fail(f"{relative} 的 RUNPATH 里还有 Termux 路径：{runpath}")
        for part in runpath.split(":"):
            if part and not part.startswith("$ORIGIN"):
                fail(f"{relative} 的 RUNPATH 里有绝对路径：{part}")

    origin = path.parent
    search_dirs = []
    for runpath in runpaths:
        for part in runpath.split(":"):
            if part.startswith("$ORIGIN"):
                search_dirs.append(Path(os.path.normpath(part.replace("$ORIGIN", str(origin), 1))))
    for dependency in needed:
        if dependency in package_libraries:
            if not any((directory / dependency).is_file() for directory in search_dirs):
                fail(f"{relative} 需要 {dependency}，包里有，但 RUNPATH 找不到它")
            continue
        if dependency in SYSTEM_LIBS:
            continue
        fail(f"{relative} 的依赖 {dependency} 既不是系统库，也不在包里")

    return len(needed)


def health_check(zip_path, ndk):
    """对包做静态体检；任何一条不过就失败。"""
    log(f"[体检] {zip_path.name}")
    with zipfile.ZipFile(zip_path) as archive:
        infos = archive.infolist()
        for info in infos:
            name = info.filename
            pure = PurePosixPath(name)
            if name.startswith("/") or ".." in pure.parts:
                fail(f"zip 里有越界路径：{name}")
            mode = (info.external_attr >> 16) & 0xFFFF
            if stat.S_ISLNK(mode):
                fail(f"zip 里有符号链接：{name}")
        names = [info.filename for info in infos if not info.is_dir()]
        file_count = len(names)
        if not 280 <= file_count <= 330:
            fail(f"文件数 {file_count} 不在约 300 的量级（280–330）")

        if PACKAGE_ROOT:
            relative_names = {name[len(PACKAGE_ROOT) + 1:] for name in names if name.startswith(PACKAGE_ROOT + "/")}
        else:
            relative_names = set(names)
        for required in ("release", "legal/java.base/LICENSE", "lib/security/cacerts", "lib/modules", "lib/server/libjvm.so", "conf/security/java.security"):
            if required not in relative_names:
                fail(f"包里缺少 {required}")
        for forbidden in ("jmods", "demo", "include", "man", "etc"):
            if any(name == forbidden or name.startswith(forbidden + "/") for name in relative_names):
                fail(f"包里不应该有 {forbidden}/")
        for forbidden in ("lib/libc++_shared.so", "lib/jexec", "lib/libjsig.so", "lib/libinstrument.so",
                          "lib/libjdwp.so", "lib/libjavajpeg.so", "lib/liblcms.so", "lib/libjsound.so",
                          "lib/libj2pcsc.so", "conf/sound.properties"):
            if forbidden in relative_names:
                fail(f"包里不应该有 {forbidden}")

        cacerts_info = archive.getinfo(package_path("lib/security/cacerts"))
        if cacerts_info.file_size <= 100000:
            fail(f"cacerts 太小：{cacerts_info.file_size} 字节")
        cacerts_head = archive.read(cacerts_info)[:8]
        if cacerts_head[:4] != b"\xfe\xed\xfe\xed":
            fail("cacerts 开头不是 Java KeyStore 魔数（feedfeed）")

        release = archive.read(package_path("release")).decode("utf-8", "replace")
        if 'JAVA_VERSION="17.0.21.1"' not in release:
            fail("release 里的 JAVA_VERSION 不是 17.0.21.1")
        license_info = archive.getinfo(package_path("legal/java.base/LICENSE"))
        if license_info.file_size < 10000:
            fail("legal/java.base/LICENSE 不像 GPLv2 全文")

        with tempfile.TemporaryDirectory(prefix="zcode-jdk-check-") as temporary:
            archive.extractall(temporary)
            root = Path(temporary) / PACKAGE_ROOT if PACKAGE_ROOT else Path(temporary)
            package_libraries = {path.name for path in (root / "lib").iterdir() if path.is_file()}
            package_libraries |= {path.name for path in (root / "lib/server").iterdir() if path.is_file()}
            elf_count = 0
            for path in sorted(root.rglob("*")):
                if not path.is_file():
                    continue
                relative = path.relative_to(root).as_posix()
                with open(path, "rb") as handle:
                    magic = handle.read(4)
                if magic == b"\x7fELF":
                    elf_count += 1
                    check_elf(ndk["readelf"], path, relative, package_libraries)
                elif relative.endswith(".so") or relative.endswith(".so.1"):
                    fail(f"{relative} 不是 ELF")
            if elf_count < 30:
                fail(f"只找到 {elf_count} 个 ELF，数量不对")
    log(f"  文件 {file_count} 个，ELF {elf_count} 个：AArch64、LOAD 对齐 >= 0x4000、RUNPATH 无 Termux 路径、依赖闭包完整")
    log(f"  cacerts {cacerts_info.file_size} 字节（Java KeyStore），release / legal 都在")
    return file_count


# ── 主流程 ───────────────────────────────────────────────────────────────────

def build_package(destination, verify=True):
    """从零构建一个包到 [destination]，返回 (sha256, 文件数)。"""
    work_parent = Path(tempfile.mkdtemp(prefix="zcode-jdk-build-"))
    try:
        log("[1/9] 准备下载缓存和 NDK")
        CACHE.mkdir(parents=True, exist_ok=True)
        ndk = find_ndk()
        log(f"  NDK：{ndk['cxx'].parents[5]}")

        log("[2/9] 下载并校验输入")
        jdk_deb = download_package(OPENJDK)
        dependency_debs = {}
        for entry in DEPENDENCIES:
            dependency_debs[entry["name"]] = download_package(entry)
        source_paths = fetch_spawn_sources()

        log("[3/9] 解 .deb（ar 自己切，xz 用 lzma/tarfile）")
        jdk_raw = unpack_deb(jdk_deb, work_parent / "jdk-deb", "openjdk-17")
        dependency_raws = {}
        dependency_roots = {}
        for entry in DEPENDENCIES:
            dependency_raws[entry["name"]] = unpack_deb(
                dependency_debs[entry["name"]], work_parent / "dependency-deb" / entry["name"], entry["name"]
            )
        jdk_root = jdk_raw / OPENJDK["root"]
        if not (jdk_root / "release").is_file():
            fail(f"解出来的 JDK 不对，找不到 {OPENJDK['root']}/release")

        log("[4/9] 核对解出来的文件")
        for entry in DEPENDENCIES:
            member = dependency_raws[entry["name"]] / entry["member"]
            if not member.exists():
                fail(f"{entry['name']} 里缺少 {entry['member']}")
            if member.stat().st_size != entry["file_size"]:
                fail(f"{entry['name']} 的 {entry['member']} 大小不对：{member.stat().st_size}")
            if file_sha256(member) != entry["file_sha256"]:
                fail(f"{entry['name']} 的 {entry['member']} sha256 不对")
            key = "cacerts" if entry["name"] == "ca-certificates-java" else entry["name"]
            dependency_roots[key] = member

        log("[5/9] 重编 libandroid-spawn.so（16KB 对齐，不带 libc++）")
        spawn_library = compile_spawn(source_paths, work_parent, ndk)

        log("[6/9] 按白名单组装最小集")
        stage = work_parent / "stage"
        stage.mkdir()
        stage_jdk(jdk_root, stage, dependency_roots, spawn_library)
        write_notice(stage, source_paths)

        log("[7/9] 原地改写 RUNPATH")
        changes = patch_all(stage)
        for relative, change in changes:
            log(f"  {relative}: {change}")
        log(f"  共改写 {len(changes)} 处")

        log("[8/9] 打确定性 zip")
        make_zip(stage, destination)
        digest = file_sha256(destination)
        with zipfile.ZipFile(destination) as archive:
            count = sum(1 for info in archive.infolist() if not info.is_dir())
        log(f"  {destination}：{destination.stat().st_size} 字节，{count} 个文件")
        log(f"  sha256 {digest}")

        if verify:
            log("[9/9] 体检")
            health_check(destination, ndk)
        return digest, count
    finally:
        shutil.rmtree(work_parent, ignore_errors=True)


def describe(path):
    size = path.stat().st_size
    log(f"  大小：{size} 字节（{size / 1024 / 1024:.1f} MiB）")
    log(f"  sha256：{file_sha256(path)}")


def main():
    parser = argparse.ArgumentParser(description="重建 ZCode Android 的 JDK 包（aarch64，16KB 页）")
    parser.add_argument("--check", action="store_true", help="重建一遍并与已有包比较 sha256，再做体检")
    arguments = parser.parse_args()

    if not arguments.check:
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        temporary = OUT_DIR / (".build-" + str(os.getpid()) + ".zip")
        try:
            digest, count = build_package(temporary, verify=True)
            os.replace(temporary, OUTPUT)
            log("")
            log(f"完成：{OUTPUT}")
            log(f"  大小：{OUTPUT.stat().st_size} 字节（{OUTPUT.stat().st_size / 1024 / 1024:.1f} MiB）")
            log(f"  sha256：{digest}")
            log(f"  文件数：{count}")
            log("  这个包不进仓库；App 按需下载。")
        finally:
            temporary.unlink(missing_ok=True)
        return

    if not OUTPUT.exists():
        fail(f"包不存在：{OUTPUT}（先不带参数跑一遍）")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    existing = file_sha256(OUTPUT)
    log(f"[检查] 已有包：{OUTPUT}")
    log(f"  大小：{OUTPUT.stat().st_size} 字节")
    log(f"  sha256：{existing}")
    log("[检查] 重新构建一遍（输出到临时文件，不覆盖已有包）")
    temporary = OUT_DIR / (".check-" + str(os.getpid()) + ".zip")
    try:
        rebuilt, count = build_package(temporary, verify=False)
        log("")
        if rebuilt != existing:
            fail(f"重建出来的 sha256 和已有包不一致：\n  已有 {existing}\n  重建 {rebuilt}")
        log(f"[检查] 两次构建一致：{existing}")
        health_check(OUTPUT, find_ndk())
        log("")
        log(f"通过：{OUTPUT}")
        log(f"  大小：{OUTPUT.stat().st_size} 字节（{OUTPUT.stat().st_size / 1024 / 1024:.1f} MiB）")
        log(f"  sha256：{existing}")
        log(f"  文件数：{count}")
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except BuildError as error:
        print(f"错误：{error}", file=sys.stderr, flush=True)
        sys.exit(1)
