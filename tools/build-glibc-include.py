#!/usr/bin/env python3
# glibc 和 R 的头文件：给「统一入口 zc-tool cc」做外置工具的纯 C 库编译用（1.7.4）。
#
# 内置 GCC 16 是安卓（bionic）目标；外置工具是 glibc 程序，要另外有一份按工具用的 glibc 版本选的头文件：
#   engine/glibc-include/231.tar.xz   glibc 2.31（Debian 11 bullseye）的 libc6-dev + linux-libc-dev 的 usr/include 合并树
#   engine/glibc-include/241.tar.xz   glibc 2.41（Debian 13 trixie）的 libc6-dev + linux-libc-dev 的 usr/include 合并树
#   engine/cli/r-include/             R 4.5.1 的 usr/share/R/include（42 个文件，R 头文件）
# 三份头都放在引擎目录里（不放进任何工具目录，已装工具不用重装）。入口用的时候给两个 -isystem：
#   <头> 和 <头>/aarch64-linux-gnu
# 所以两套 glibc 头都保留 aarch64-linux-gnu/ 这一层。
#
# 为什么 2.31 / 2.41 是 tar.xz 而不是目录：linux-libc-dev 的 usr/include/linux/netfilter* 下有 8 对只差大小写、
# 内容不同的头文件（如 linux/netfilter/xt_CONNMARK.h 与 linux/netfilter/xt_connmark.h）。macOS 的 APFS 默认不区分
# 大小写，两种名字放不进同一个普通目录。生成器检查每套头的小写相对路径有没有重复：有冲突的套打成确定性的 tar.xz
# （PAX 格式、固定 mtime / uid / gid / 顺序，无硬链接、无符号链接），设备上解压成 engine/glibc-include/<编号>/；
# 没冲突的套（R）直接按目录入库。2.41 的 linux-libc-dev 里 aarch64-linux-gnu/asm/*.h 有 38 条软链（指向包内
# usr/lib/linux/uapi/arm64/asm/*.h），生成时解引用成普通文件；其余架构的 asm 软链不取。
#
# 来源：Debian 官方包（2.31 用 archive.debian.org 及其镜像；2.41 用 deb.debian.org 及其镜像）和 CRAN 的
# r-base-core 官方包。包名、版本、字节数、sha256 都钉在下面的 PACKAGES 里，下载后逐个核对；缓存放在
# ~/.zcode-android/deps-cache/glibc-include/，不进仓库。
#
#   python3 -I tools/build-glibc-include.py             取包、核对、生成三份头和 manifest.json / SOURCES.txt
#   python3 -I tools/build-glibc-include.py --check     只核对、不联网、不要缓存、不写：产物和清单一字不差
#   python3 -I tools/build-glibc-include.py --full-check  核对，另外从缓存里的包重新生成一遍逐字节比对（不联网）
import argparse
import collections
import hashlib
import io
import json
import lzma
import os
import posixpath
import shutil
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENGINE = ROOT / "engine"
OUT = ENGINE / "glibc-include"
R_OUT = ENGINE / "cli" / "r-include"
MANIFEST = OUT / "manifest.json"
SOURCES = OUT / "SOURCES.txt"
DEPS_CACHE = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser()
CACHE = DEPS_CACHE / "glibc-include"
MTIME = 1767225600  # 2026-01-01T00:00:00Z：固定的时间戳（打包可重复）
GENERATOR = "tools/build-glibc-include.py"
SCHEMA = 1

DEBIAN11_BASES = (
    "https://archive.debian.org/debian/",
    "https://mirrors.aliyun.com/debian-archive/debian/",
    "https://mirrors.huaweicloud.com/debian-archive/debian/",
)
DEBIAN13_BASES = (
    "https://deb.debian.org/debian/",
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
)
R_BASES = (
    "https://cloud.r-project.org/bin/linux/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/CRAN/bin/linux/debian/",
    "https://mirrors.ustc.edu.cn/CRAN/bin/linux/debian/",
)


def urls_for(bases, filename):
    return [base + filename for base in bases]


# 来源包。字节数、sha256 取自官方索引（Debian 11 / 13 的 Packages.xz；CRAN 的 r-base-core 与 engine/cli/state.mjs 同一份）。
PACKAGES = {
    "libc6-dev-2.31": {
        "package": "libc6-dev",
        "version": "2.31-13+deb11u11",
        "architecture": "arm64",
        "filename": "pool/main/g/glibc/libc6-dev_2.31-13+deb11u11_arm64.deb",
        "bytes": 2029884,
        "sha256": "28d478134722dcd4b0bd2045a199301d18713bf95947b9fce66634e7aeacab2e",
        "urls": urls_for(DEBIAN11_BASES, "pool/main/g/glibc/libc6-dev_2.31-13+deb11u11_arm64.deb"),
    },
    "linux-libc-dev-2.31": {
        "package": "linux-libc-dev",
        "version": "5.10.223-1",
        "architecture": "arm64",
        "filename": "pool/main/l/linux/linux-libc-dev_5.10.223-1_arm64.deb",
        "bytes": 1735984,
        "sha256": "8b6374a64412d33eac61d74f77b8f932da4b8a707ea8a614791e2a35b8917618",
        "urls": urls_for(DEBIAN11_BASES, "pool/main/l/linux/linux-libc-dev_5.10.223-1_arm64.deb"),
    },
    "libc6-dev-2.41": {
        "package": "libc6-dev",
        "version": "2.41-12+deb13u5",
        "architecture": "arm64",
        "filename": "pool/main/g/glibc/libc6-dev_2.41-12+deb13u5_arm64.deb",
        "bytes": 1626676,
        "sha256": "ff13ef61799ef4a9526a9e9568a8b91311f25f4211ea2ab1dd63028c000b0451",
        "urls": urls_for(DEBIAN13_BASES, "pool/main/g/glibc/libc6-dev_2.41-12+deb13u5_arm64.deb"),
    },
    "linux-libc-dev-2.41": {
        "package": "linux-libc-dev",
        "version": "6.12.117-1",
        "architecture": "all",
        "filename": "pool/main/l/linux/linux-libc-dev_6.12.117-1_all.deb",
        "bytes": 3085840,
        "sha256": "8b4848725a2705e5b1612f2135c44300716690ba762368ab87df127e9a5ed416",
        "urls": urls_for(DEBIAN13_BASES, "pool/main/l/linux/linux-libc-dev_6.12.117-1_all.deb"),
        # aarch64-linux-gnu/asm/*.h 的软链指向包内 usr/lib/linux/uapi/arm64/asm/*.h，解引用时要从这里读目标内容。
        "extra_prefixes": ("usr/lib/linux/uapi/arm64/asm/",),
    },
    "r-base-core-4.5.1": {
        "package": "r-base-core",
        "version": "4.5.1-1~bullseyecran.0",
        "architecture": "arm64",
        "filename": "bullseye-cran40/r-base-core_4.5.1-1~bullseyecran.0_arm64.deb",
        "bytes": 28537588,
        "sha256": "0279ffb21203bc37828e7816b832e1ba910ff7d268710acc132800d9af57e995",
        "urls": urls_for(R_BASES, "bullseye-cran40/r-base-core_4.5.1-1~bullseyecran.0_arm64.deb"),
    },
}

# 三份头。file_count / bytes / dereferenced 是从钉死的包量出来的，对不上就拒绝生成（上游换过版本？）。
SUITES = {
    "231": {
        "kind": "glibc",
        "version": "2.31",
        "packages": ("libc6-dev-2.31", "linux-libc-dev-2.31"),
        "source_prefix": "usr/include/",
        "default_dir": "engine/glibc-include/231",
        "expected": {"file_count": 1355, "bytes": 7039256, "dereferenced": 0, "case_collision_groups": 8},
    },
    "241": {
        "kind": "glibc",
        "version": "2.41",
        "packages": ("libc6-dev-2.41", "linux-libc-dev-2.41"),
        "source_prefix": "usr/include/",
        "default_dir": "engine/glibc-include/241",
        "expected": {"file_count": 1444, "bytes": 8958207, "dereferenced": 38, "case_collision_groups": 8},
    },
    "r": {
        "kind": "r",
        "version": "4.5.1",
        "packages": ("r-base-core-4.5.1",),
        "source_prefix": "usr/share/R/include/",
        "default_dir": "engine/cli/r-include",
        "expected": {"file_count": 42, "bytes": 420260, "dereferenced": 0, "case_collision_groups": 0},
    },
}

# 每套至少要有这些头（入口拿这套头编 stdio / asm 等的时候会碰到）。
REQUIRED_HEADERS = {
    "231": (
        "stdio.h",
        "stdlib.h",
        "string.h",
        "aarch64-linux-gnu/bits/libc-header-start.h",
        "aarch64-linux-gnu/bits/types.h",
        "aarch64-linux-gnu/sys/types.h",
        "aarch64-linux-gnu/gnu/stubs.h",
        "aarch64-linux-gnu/asm/errno.h",
        "linux/errno.h",
        "asm-generic/errno.h",
    ),
    "241": (
        "stdio.h",
        "stdlib.h",
        "string.h",
        "aarch64-linux-gnu/bits/libc-header-start.h",
        "aarch64-linux-gnu/bits/types.h",
        "aarch64-linux-gnu/sys/types.h",
        "aarch64-linux-gnu/gnu/stubs.h",
        "aarch64-linux-gnu/asm/errno.h",
        "linux/errno.h",
        "asm-generic/errno.h",
    ),
    "r": (
        "R.h",
        "Rinternals.h",
        "Rdefines.h",
        "R_ext/Rdynload.h",
        "R_ext/GraphicsEngine.h",
    ),
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def log(text):
    print(text, flush=True)


def clean(name):
    name = name.replace("\\", "/")
    while name.startswith("./"):
        name = name[2:]
    return name.lstrip("/")


def safe_rel(rel):
    if not rel or rel.startswith("/"):
        return False
    return all(part not in ("", ".", "..") for part in rel.split("/"))


def obtain(pkg_key, allow_download, log_fn=log):
    """拿到包的字节：缓存里有、字节数和 sha256 对得上的就用它；没有就下载（只走官方源和国内镜像，逐个核）。"""
    pkg = PACKAGES[pkg_key]
    path = CACHE / posixpath.basename(pkg["filename"])
    if path.is_file():
        data = path.read_bytes()
        if len(data) == pkg["bytes"] and sha256(data) == pkg["sha256"]:
            return data
        if not allow_download:
            sys.exit(f"缓存里的 {path} 校验值对不上（删掉它，再不带 --check / --full-check 跑一次重新下）")
        log_fn(f"缓存里的 {path.name} 校验值对不上，重新下载")
        path.unlink()
    if not allow_download:
        sys.exit(f"缓存里没有 {pkg['package']} {pkg['version']}（{path}）：先不带 --check / --full-check 跑一次把它下下来")
    CACHE.mkdir(parents=True, exist_ok=True)
    problems = []
    for url in pkg["urls"]:
        try:
            log_fn(f"下载 {url}")
            request = urllib.request.Request(url, headers={"User-Agent": "tuya-zcode-build-glibc-include"})
            with urllib.request.urlopen(request, timeout=180) as response:
                data = response.read()
        except Exception as error:  # noqa: BLE001 —— 换下一家，最后一起报
            problems.append(f"{url}: {error}")
            continue
        if len(data) != pkg["bytes"] or sha256(data) != pkg["sha256"]:
            problems.append(f"{url}: 字节数或 sha256 对不上")
            continue
        path.write_bytes(data)
        log_fn(f"{pkg['package']} {pkg['version']}：{len(data)} 字节，校验值对得上")
        return data
    sys.exit(f"{pkg['package']} {pkg['version']} 没下下来：\n  " + "\n  ".join(problems))


def deb_members(data, package_name, prefixes):
    """从 .deb（ar 归档）里读 data.tar.* 中路径落在 prefixes 下的普通文件和软链。
    返回 ({包内路径: 字节}, {包内路径: 解析后的目标路径})；不改磁盘、不解压到目录。"""
    if data[:8] != b"!<arch>\n":
        sys.exit(f"{package_name} 不是 ar 归档")
    files, links = {}, {}
    offset = 8
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        try:
            size = int(header[48:58].strip())
        except ValueError:
            sys.exit(f"{package_name} 的 ar 归档头像不对")
        name = header[:16].decode("utf-8", "replace").strip()
        body = data[offset + 60:offset + 60 + size]
        offset += 60 + size + (size % 2)
        if not name.startswith("data.tar"):
            continue
        with tarfile.open(fileobj=io.BytesIO(body), mode="r:*") as archive:
            for entry in archive.getmembers():
                path = clean(entry.name)
                if not any(path.startswith(prefix) for prefix in prefixes):
                    continue
                if entry.isdir():
                    continue
                if not safe_rel(path):
                    sys.exit(f"{package_name} 里有不安全的路径：{entry.name!r}")
                if entry.isfile():
                    files[path] = archive.extractfile(entry).read()
                elif entry.issym():
                    target = entry.linkname
                    if target.startswith("/"):
                        resolved = clean(posixpath.normpath(target))
                    else:
                        resolved = clean(posixpath.normpath(posixpath.join(posixpath.dirname(path), target)))
                    if resolved == ".." or resolved.startswith("../"):
                        sys.exit(f"{package_name} 的软链指到包外：{path} -> {target}")
                    links[path] = resolved
                elif entry.islnk():
                    sys.exit(f"{package_name} 里有硬链接条目 {path}：不处理")
    return files, links


def collect_suite(suite_id, allow_download, log_fn=log):
    """从两个/一个 Debian 包里拼出一套头：返回 (文件映射, 大小写冲突组, 解引用的软链列表, 忽略的软链数)。"""
    cfg = SUITES[suite_id]
    prefix = cfg["source_prefix"]
    full_files, links = {}, {}
    for pkg_key in cfg["packages"]:
        pkg = PACKAGES[pkg_key]
        data = obtain(pkg_key, allow_download, log_fn)
        prefixes = [prefix] + list(pkg.get("extra_prefixes", ()))
        pfiles, plinks = deb_members(data, pkg["package"], prefixes)
        for path, content in pfiles.items():
            if path in full_files and full_files[path] != content:
                sys.exit(f"[{suite_id}] 两个包给出不同的 {path}")
            full_files[path] = content
        for path, target in plinks.items():
            links[path] = target

    files = {}
    for path, content in full_files.items():
        if path.startswith(prefix):
            rel = path[len(prefix):]
            if not safe_rel(rel):
                sys.exit(f"[{suite_id}] 不安全的相对路径：{path!r}")
            files[rel] = content

    dereferenced, ignored_links = [], []
    for path in sorted(links):
        if not path.startswith(prefix):
            continue
        rel = path[len(prefix):]
        if cfg["kind"] == "glibc" and rel.startswith("aarch64-linux-gnu/asm/"):
            resolved, hops = links[path], 0
            while resolved in links and hops < 16:
                resolved = links[resolved]
                hops += 1
            if resolved not in full_files:
                sys.exit(f"[{suite_id}] 软链 {path} 的目标 {resolved} 不在包里")
            files[rel] = full_files[resolved]
            dereferenced.append(rel)
        else:
            ignored_links.append(rel)

    expected = cfg["expected"]
    total_bytes = sum(len(content) for content in files.values())
    collisions = case_collisions(files)
    if len(files) != expected["file_count"] or total_bytes != expected["bytes"]:
        sys.exit(
            f"[{suite_id}] 文件数或字节数和钉死的不一样：{len(files)} 个 / {total_bytes} 字节"
            f"（应为 {expected['file_count']} / {expected['bytes']}）——上游换过版本？核对之后更新 SUITES"
        )
    if len(dereferenced) != expected["dereferenced"]:
        sys.exit(f"[{suite_id}] 解引用的软链有 {len(dereferenced)} 条（应为 {expected['dereferenced']} 条）")
    if len(collisions) != expected["case_collision_groups"]:
        sys.exit(f"[{suite_id}] 大小写冲突有 {len(collisions)} 组（应为 {expected['case_collision_groups']} 组）")
    log_fn(
        f"[{suite_id}] {len(files)} 个文件、{total_bytes} 字节；大小写冲突 {len(collisions)} 组；"
        f"解引用软链 {len(dereferenced)} 条（忽略其它架构的软链 {len(ignored_links)} 条）"
    )
    return files, collisions, dereferenced, len(ignored_links)


def case_collisions(files):
    by_lower = collections.defaultdict(list)
    for rel in files:
        by_lower[rel.lower()].append(rel)
    return sorted(sorted(names) for names in by_lower.values() if len(names) > 1)


def tree_digest(members):
    """成员清单（sha256  相对路径，按路径排序）的 sha256；和 manifest.json 的 members 对应。"""
    text = "".join(f"{members[name]}  {name}\n" for name in sorted(members))
    return sha256(text.encode("utf-8"))


def dirs_for(files):
    dirs = set()
    for rel in files:
        parts = rel.split("/")
        for end in range(1, len(parts)):
            dirs.add("/".join(parts[:end]) + "/")
    return dirs


def pack_tar_xz(files):
    """确定性的 tar.xz：PAX 格式、固定 mtime / uid / gid / 权限，按名字排序，无链接。"""
    entries = [(name, None) for name in dirs_for(files)]
    entries += [(rel, content) for rel, content in files.items()]
    entries.sort(key=lambda item: item[0])
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for name, content in entries:
            info = tarfile.TarInfo(name)
            info.mtime = MTIME
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            if content is None:
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                archive.addfile(info)
            else:
                info.type = tarfile.REGTYPE
                info.mode = 0o644
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
    return lzma.compress(
        raw.getvalue(), format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64, preset=9 | lzma.PRESET_EXTREME
    )


def source_entry(pkg_key):
    pkg = PACKAGES[pkg_key]
    return {
        "package": pkg["package"],
        "version": pkg["version"],
        "architecture": pkg["architecture"],
        "filename": pkg["filename"],
        "bytes": pkg["bytes"],
        "sha256": pkg["sha256"],
        "urls": list(pkg["urls"]),
    }


def layout_for(suite_id, collisions):
    if collisions:
        return "tar.xz", f"engine/glibc-include/{suite_id}.tar.xz"
    return "directory", SUITES[suite_id]["default_dir"]


def suite_entry(suite_id, files, collisions, dereferenced, archive_bytes=None):
    cfg = SUITES[suite_id]
    members = {rel: sha256(content) for rel, content in sorted(files.items())}
    layout, path = layout_for(suite_id, collisions)
    entry = {
        "kind": cfg["kind"],
        "version": cfg["version"],
        "format": layout,
        "path": path,
        "file_count": len(files),
        "bytes": sum(len(content) for content in files.values()),
        "tree_sha256": tree_digest(members),
        "members": members,
        "sources": [source_entry(pkg_key) for pkg_key in cfg["packages"]],
        "case_collisions": collisions,
    }
    if dereferenced:
        entry["dereferenced_symlinks"] = sorted(dereferenced)
    if layout == "tar.xz":
        data = archive_bytes if archive_bytes is not None else pack_tar_xz(files)
        entry["archive_bytes"] = len(data)
        entry["archive_sha256"] = sha256(data)
    return entry, layout, path


def write_directory(target, files):
    target.mkdir(parents=True, exist_ok=True)
    wanted = set(files)
    for existing in sorted(target.rglob("*"), reverse=True):
        if existing.is_symlink() or existing.is_file():
            if existing.relative_to(target).as_posix() not in wanted:
                existing.unlink()
        elif existing.is_dir() and not any(existing.iterdir()):
            existing.rmdir()
    for rel, content in sorted(files.items()):
        path = target / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        os.chmod(path, 0o644)


def render_sources(manifest):
    suites = manifest["suites"]
    lines = [
        "glibc / R 头文件（外置工具「zc-tool cc」给 glibc 程序编纯 C 库用）。由 tools/build-glibc-include.py 生成，不要手改。",
        "用途：按工具用的 glibc 选一套头（2.31 或 2.41），入口加两个 -isystem：<头>/ 和 <头>/aarch64-linux-gnu/；R 的头供编 R 扩展用。",
        "三份头都在引擎目录里（不放进任何工具的目录，已装工具不用重装）。",
        "",
        "生成与核对：",
        "  python3 -I tools/build-glibc-include.py              从 Debian / CRAN 官方包重新生成（缓存：~/.zcode-android/deps-cache/glibc-include/）",
        "  python3 -I tools/build-glibc-include.py --check      只核对、不联网、不要缓存、不写：产物和清单一字不差",
        "  python3 -I tools/build-glibc-include.py --full-check  核对，另外从缓存里的包重新生成一遍逐字节比对（不联网）",
        "",
        "大小写冲突与打包方式：",
        "  linux-libc-dev 的 usr/include/linux/netfilter* 下有 8 对只差大小写、内容不同的头文件（例如 linux/netfilter/xt_CONNMARK.h 与",
        "  linux/netfilter/xt_connmark.h；完整名单见 manifest.json 的 case_collisions）。macOS 的 APFS 默认不区分大小写，两套 glibc 头放不进",
        "  普通目录，所以各打成一个确定性 tar.xz（PAX 格式、固定 mtime / uid / gid / 顺序，无硬链接、无符号链接）；设备上解压成",
        "  engine/glibc-include/<编号>/（入口用 -isystem <头> 和 -isystem <头>/aarch64-linux-gnu）。R 的头没有大小写冲突，直接按目录入库。",
        "  每个文件的 sha256 见 manifest.json 的 members；tree_sha256 是「sha256  相对路径」清单的 sha256。",
        "",
        "产物：",
    ]
    titles = {
        "231": "glibc 2.31（Debian 11 bullseye）",
        "241": "glibc 2.41（Debian 13 trixie）",
        "r": "R 4.5.1 的 usr/share/R/include（R 头文件）",
    }
    contents = {
        "231": "内容：libc6-dev 的 usr/include（485 个文件）与 linux-libc-dev 的 usr/include（870 个文件）合并成 1355 个；路径相对 usr/include，保留 aarch64-linux-gnu/ 这一层。",
        "241": "内容：libc6-dev 的 usr/include（472 个文件）与 linux-libc-dev 的 usr/include（934 个常规文件）合并成 1406 个；再把 linux-libc-dev 的 aarch64-linux-gnu/asm/*.h 38 条软链（指向包内 usr/lib/linux/uapi/arm64/asm/*.h）解引用成普通文件，共 1444 个。其余架构的 asm 软链不取；产物里没有符号链接。",
        "r": "内容：r-base-core 包内 usr/share/R/include 下全部 42 个文件，原样拷贝（字节未改，无软链）。",
    }
    licenses = {
        "glibc": "许可：glibc 头文件 LGPL-2.1-or-later；linux-libc-dev（内核 UAPI 头）GPL-2.0 WITH Linux-syscall-note。各包的 Debian copyright 全文在对应 .deb 的 usr/share/doc/<包>/copyright。",
        "r": "许可：R 以 GPL-2.0-or-later / GPL-3.0 分发；头文件随 r-base-core 以同样许可分发（copyright 全文在包内 usr/share/doc/r-base-core/copyright）。",
    }
    for suite_id in ("231", "241", "r"):
        entry = suites[suite_id]
        pkg_names = {source["package"]: source["version"] for source in entry["sources"]}
        lines += [
            "",
            f"{titles[suite_id]}",
            f"  产物：{entry['path']}" + ("/" if entry["format"] == "directory" else ""),
            f"  文件数：{entry['file_count']}；字节数：{entry['bytes']}" + ("（解压后普通文件）" if entry["format"] == "tar.xz" else ""),
        ]
        if entry["format"] == "tar.xz":
            lines.append(f"  tar.xz：{entry['archive_bytes']} 字节，sha256 {entry['archive_sha256']}")
        lines.append(f"  tree_sha256：{entry['tree_sha256']}（members 见 manifest.json）")
        if entry.get("case_collisions"):
            pairs = "；".join(" ↔ ".join(pair) for pair in entry["case_collisions"])
            lines.append(f"  大小写冲突（{len(entry['case_collisions'])} 组）：{pairs}")
        if entry.get("dereferenced_symlinks"):
            lines.append(
                f"  解引用的 aarch64-linux-gnu/asm/*.h 软链 {len(entry['dereferenced_symlinks'])} 条（名单见 manifest.json 的 dereferenced_symlinks）"
            )
        lines.append(f"  {contents[suite_id]}")
        lines.append("  来源包：")
        for source in entry["sources"]:
            lines.append(
                f"    {source['package']} {source['version']}（{source['architecture']}） {source['filename']}"
            )
            lines.append(f"      {source['bytes']} 字节  sha256 {source['sha256']}")
            for url in source["urls"]:
                lines.append(f"      {url}")
        lines.append(f"  {licenses[entry['kind']]}")
        if suite_id == "r":
            lines.append("  对应源码：R 4.5.1 源码 https://cran.r-project.org/src/base/R-4/R-4.5.1.tar.gz 。")
        else:
            lines.append(
                f"  对应源码：Debian 源码包 glibc（{pkg_names.get('libc6-dev', '')}）与 linux（{pkg_names.get('linux-libc-dev', '')}），在 Debian 归档 / 镜像按包名和版本取。"
            )
    return "\n".join(lines) + "\n"


def generate(log_fn=log):
    OUT.mkdir(parents=True, exist_ok=True)
    suites, pending = {}, {}
    for suite_id in ("231", "241", "r"):
        files, collisions, dereferenced, _ignored = collect_suite(suite_id, True, log_fn)
        archive_bytes = pack_tar_xz(files) if collisions else None
        entry, layout, path = suite_entry(suite_id, files, collisions, dereferenced, archive_bytes)
        suites[suite_id] = entry
        pending[suite_id] = (files, layout, path, archive_bytes)
    manifest = {"schema": SCHEMA, "generator": GENERATOR, "suites": suites}
    for suite_id in ("231", "241", "r"):
        files, layout, path, archive_bytes = pending[suite_id]
        target = ROOT / path
        total = sum(len(content) for content in files.values())
        if layout == "tar.xz":
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive_bytes)
            os.chmod(target, 0o644)
            stale = ROOT / SUITES[suite_id]["default_dir"]
            if stale.exists():
                shutil.rmtree(stale)
            log_fn(f"[{suite_id}] 写入 {path}（{len(archive_bytes)} 字节，{len(files)} 个文件，{total} 字节）")
        else:
            write_directory(target, files)
            log_fn(f"[{suite_id}] 写入 {path}/（{len(files)} 个文件，{total} 字节）")
    MANIFEST.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    SOURCES.write_text(render_sources(manifest), encoding="utf-8")
    log_fn(f"写入 {MANIFEST.relative_to(ROOT)}、{SOURCES.relative_to(ROOT)}")


def read_tar_xz(path, label):
    problems, files, dirs = [], {}, set()
    try:
        with tarfile.open(path, mode="r:xz") as archive:
            for member in archive.getmembers():
                name = member.name
                if member.isdir():
                    clean_name = name.rstrip("/") + "/"
                    dirs.add(clean_name)
                    if (
                        member.mtime != MTIME
                        or member.uid != 0
                        or member.gid != 0
                        or member.uname != ""
                        or member.gname != ""
                        or (member.mode & 0o7777) != 0o755
                    ):
                        problems.append(f"{label} 里的目录 {name} 元数据不是固定的（mtime/uid/gid/mode）")
                elif member.isfile():
                    rel = name
                    if not safe_rel(rel):
                        problems.append(f"{label} 里有不安全的路径：{name!r}")
                        continue
                    if (
                        member.mtime != MTIME
                        or member.uid != 0
                        or member.gid != 0
                        or member.uname != ""
                        or member.gname != ""
                        or (member.mode & 0o7777) != 0o644
                    ):
                        problems.append(f"{label} 里的文件 {name} 元数据不是固定的（mtime/uid/gid/mode）")
                    if rel in files:
                        problems.append(f"{label} 里文件 {rel} 出现多次")
                        continue
                    files[rel] = archive.extractfile(member).read()
                else:
                    problems.append(f"{label} 里有非普通文件条目 {name}（类型 {member.type!r}）")
    except Exception as error:  # noqa: BLE001
        problems.append(f"{label} 解不开：{error}")
    return files, dirs, problems


def check(full=False, log_fn=log):
    problems = []
    if not MANIFEST.is_file():
        return [f"缺 {MANIFEST.relative_to(ROOT)}（跑 python3 -I tools/build-glibc-include.py）"]
    try:
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    except Exception as error:  # noqa: BLE001
        return [f"{MANIFEST.relative_to(ROOT)} 读不懂：{error}"]
    if manifest.get("schema") != SCHEMA or manifest.get("generator") != GENERATOR:
        problems.append("manifest.json 的 schema / generator 不对")
    suites = manifest.get("suites")
    if not isinstance(suites, dict):
        return problems + ["manifest.json 里没有 suites"]
    if set(suites) != set(SUITES):
        problems.append(f"manifest.json 的套名单不对：{sorted(suites)}（应为 {sorted(SUITES)}）")

    allowed = {"manifest.json", "SOURCES.txt"}
    for suite_id in ("231", "241", "r"):
        cfg = SUITES[suite_id]
        expected = cfg["expected"]
        entry = suites.get(suite_id)
        if not isinstance(entry, dict):
            problems.append(f"manifest.json 里没有 {suite_id}")
            continue
        if entry.get("sources") != [source_entry(pkg_key) for pkg_key in cfg["packages"]]:
            problems.append(f"[{suite_id}] manifest.json 里记的来源包和生成器里钉死的不一样（版本 / sha256 / 字节数 / 地址）")
        if entry.get("file_count") != expected["file_count"] or entry.get("bytes") != expected["bytes"]:
            problems.append(f"[{suite_id}] manifest.json 里的文件数 / 字节数和钉死的不一样")
        fmt = entry.get("format")
        path_rel = entry.get("path")
        if fmt not in ("tar.xz", "directory") or not isinstance(path_rel, str):
            problems.append(f"[{suite_id}] manifest.json 里的格式或路径不对（{fmt!r} / {path_rel!r}）")
            continue
        if path_rel.startswith("engine/glibc-include/"):
            allowed.add(path_rel[len("engine/glibc-include/"):].split("/")[0])
        path = ROOT / path_rel
        dirs = set()
        if fmt == "tar.xz":
            if not path.is_file():
                problems.append(f"[{suite_id}] 缺 {path_rel}（跑 python3 -I tools/build-glibc-include.py）")
                continue
            data = path.read_bytes()
            if entry.get("archive_bytes") != len(data):
                problems.append(f"[{suite_id}] {path_rel} 的字节数和 manifest.json 对不上")
            if entry.get("archive_sha256") != sha256(data):
                problems.append(f"[{suite_id}] {path_rel} 的 sha256 和 manifest.json 对不上（被换过，或者没重新生成）")
            files, dirs, archive_problems = read_tar_xz(path, path_rel)
            problems.extend(archive_problems)
            if dirs != dirs_for(files):
                problems.append(f"[{suite_id}] {path_rel} 里的目录条目和文件不匹配（多 / 少目录）")
        else:
            if not path.is_dir():
                problems.append(f"[{suite_id}] 缺目录 {path_rel}（跑 python3 -I tools/build-glibc-include.py）")
                continue
            files = {}
            for item in sorted(path.rglob("*")):
                if item.is_symlink():
                    problems.append(f"[{suite_id}] {path_rel} 里有符号链接 {item.relative_to(path).as_posix()}")
                elif item.is_file():
                    rel = item.relative_to(path).as_posix()
                    files[rel] = item.read_bytes()
                elif item.is_dir():
                    dirs.add(item.relative_to(path).as_posix() + "/")
            if dirs != dirs_for(files):
                problems.append(f"[{suite_id}] {path_rel} 里有空目录或不匹配的目录（多 / 少目录）")
        members = {rel: sha256(content) for rel, content in sorted(files.items())}
        recorded = entry.get("members")
        if not isinstance(recorded, dict):
            problems.append(f"[{suite_id}] manifest.json 缺 members")
        elif recorded != members:
            missing = sorted(set(recorded) - set(members))
            extra = sorted(set(members) - set(recorded))
            wrong = sorted(rel for rel in set(recorded) & set(members) if recorded[rel] != members[rel])
            problems.append(
                f"[{suite_id}] 文件和 manifest.json 对不上（少 {len(missing)}、多 {len(extra)}、sha256 不同 {len(wrong)}）"
            )
        if entry.get("tree_sha256") != tree_digest(members):
            problems.append(f"[{suite_id}] tree_sha256 和实际文件 / members 对不上")
        actual_bytes = sum(len(content) for content in files.values())
        if len(files) != entry.get("file_count") or actual_bytes != entry.get("bytes"):
            problems.append(
                f"[{suite_id}] 实际 {len(files)} 个文件 / {actual_bytes} 字节，和 manifest.json 记的不一样"
            )
        if len(files) != expected["file_count"] or actual_bytes != expected["bytes"]:
            problems.append(
                f"[{suite_id}] 实际 {len(files)} / {actual_bytes} 和钉死的 {expected['file_count']} / {expected['bytes']} 不一样"
            )
        collisions = case_collisions(files)
        if entry.get("case_collisions") != collisions:
            problems.append(f"[{suite_id}] 大小写冲突名单和 manifest.json 对不上")
        expected_fmt, expected_path = layout_for(suite_id, collisions)
        if fmt != expected_fmt or path_rel != expected_path:
            problems.append(
                f"[{suite_id}] 产物形式 / 路径不对：{path_rel}（{fmt}）；按当前规则应是 {expected_path}（{expected_fmt}）"
            )
        deref = entry.get("dereferenced_symlinks", [])
        if not isinstance(deref, list) or len(deref) != expected["dereferenced"]:
            problems.append(f"[{suite_id}] 解引用的软链数不对（manifest 里 {len(deref) if isinstance(deref, list) else '?'}，应为 {expected['dereferenced']}）")
        for header in REQUIRED_HEADERS[suite_id]:
            if header not in files:
                problems.append(f"[{suite_id}] 缺关键头文件 {header}")

    if OUT.is_dir():
        for child in sorted(OUT.iterdir()):
            if child.name not in allowed:
                problems.append(f"engine/glibc-include 下多出 {child.name}（不是这一版生成器的产物）")
    if not SOURCES.is_file():
        problems.append(f"缺 {SOURCES.relative_to(ROOT)}")
    elif SOURCES.read_text(encoding="utf-8") != render_sources(manifest):
        problems.append(f"{SOURCES.relative_to(ROOT)} 和 manifest.json 对不上（被手改过？）")
    if full and not problems:
        for suite_id in ("231", "241", "r"):
            cfg = SUITES[suite_id]
            files, collisions, dereferenced, _ignored = collect_suite(suite_id, False, lambda *_: None)
            archive_bytes = pack_tar_xz(files) if collisions else None
            entry, layout, path = suite_entry(suite_id, files, collisions, dereferenced, archive_bytes)
            if manifest["suites"].get(suite_id) != entry:
                problems.append(f"[{suite_id}] 从缓存里的源包重新生成的清单和仓库里的 manifest.json 不一样")
            if layout == "tar.xz":
                if (ROOT / path).read_bytes() != archive_bytes:
                    problems.append(f"[{suite_id}] 从源包重新打的 {path} 和仓库里的不是逐字节相同（压缩结果不确定）")
            else:
                disk = {}
                target = ROOT / path
                if target.is_dir():
                    for item in sorted(target.rglob("*")):
                        if item.is_file() and not item.is_symlink():
                            disk[item.relative_to(target).as_posix()] = item.read_bytes()
                if disk != files:
                    problems.append(f"[{suite_id}] {path}/ 里的文件和从源包重新取出来的不一样")
    return problems


def main():
    parser = argparse.ArgumentParser(description="glibc / R 头文件（engine/glibc-include/、engine/cli/r-include/）生成器")
    parser.add_argument("--check", action="store_true", help="只核对、不联网、不要缓存、不写：产物和 manifest.json / SOURCES.txt 一字不差")
    parser.add_argument("--full-check", action="store_true", help="核对，另外从缓存里的包重新生成一遍逐字节比对（不联网；缓存里要有那 5 个包）")
    arguments = parser.parse_args()
    if not (arguments.check or arguments.full_check):
        generate()
    problems = check(full=arguments.full_check)
    for line in problems:
        print(f"  - {line}", file=sys.stderr)
    if problems:
        return 1
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    summary = []
    for suite_id in ("231", "241", "r"):
        entry = manifest["suites"][suite_id]
        if entry["format"] == "tar.xz":
            summary.append(
                f"{suite_id}（{entry['path']}，{entry['file_count']} 个文件 / {entry['bytes']} 字节，sha256 {entry['archive_sha256'][:16]}…）"
            )
        else:
            summary.append(
                f"{suite_id}（{entry['path']}/，{entry['file_count']} 个文件 / {entry['bytes']} 字节，tree_sha256 {entry['tree_sha256'][:16]}…）"
            )
    print("ok：" + "；".join(summary) + "；manifest.json、SOURCES.txt 对得上")
    return 0


if __name__ == "__main__":
    sys.exit(main())
