#!/usr/bin/env python3
# 共用的时区数据库（engine/zoneinfo/）。1.7.2。
#
# 给谁用：清单里声明了 systemTimezone 的外置工具。启动器起这种工具时读安卓的系统时区（persist.sys.timezone，形如
# Asia/Shanghai），设 TZ=<时区名>，再把这份库的目录交给它（glibc 认 TZDIR、Python 的 zoneinfo 认 PYTHONTZPATH）；
# 没声明的工具这三样都不设，行为和以前一字不差（外置 R / Python / Octave 现在默认 UTC 是既有问题，要不要给它们开
# 由用户定）。.NET（C#）靠 TZ + 自带的 ICU 拿到本地时区。PHP 不认 TZ，它自带一份时区库、默认 UTC，不靠这里。
#
# 数据从哪来：和 PHP 工具用的是同一个 Debian 13 官方包（tzdata + tzdata-legacy），版本、字节数、sha256 都钉死在下面
# （和 engine/cli/php-packages.mjs 里那两个包是同一份字节，tools/test-zoneinfo.mjs 钉着两边一致）。
#   · tzdata 的 usr/share/zoneinfo 下的普通文件：zone.tab + 各地区时区文件；
#   · 不取 posix/**、right/**（同一批数据的闰秒变体）、tzdata.zi、leap-seconds.list、leapseconds、iso3166.tab、
#     zone1970.tab、zonenow.tab、localtime、posixrules；
#   · 两个包里的时区别名在 Debian 里都是软链（UTC、GMT、Asia/Chongqing、US/Pacific、Japan、PRC 这些），这里把目标的
#     内容复制成真文件（引擎包和工具目录一样不落软链）。
# 许可：时区数据是公有领域；两个包在 Debian 里的 copyright 全文附在 SOURCES.txt 里。
#
#   python3 -I tools/build-zoneinfo.py              生成 engine/zoneinfo/（缓存里没有包就从公开源下载）
#   python3 -I tools/build-zoneinfo.py --check      只核对、不联网、不要缓存：目录里的文件和 manifest.json 一字不差、关键时区在、都是时区文件
#   python3 -I tools/build-zoneinfo.py --full-check 核对，另外从缓存里的包重新取一遍逐个文件比（不联网；缓存里要有那两个包）
import argparse
import hashlib
import io
import json
import os
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "engine" / "zoneinfo"
DEPS_CACHE = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser()
CACHE = DEPS_CACHE / "zoneinfo"
BASES = (
    "https://deb.debian.org/debian/",
    "https://mirrors.aliyun.com/debian/",
    "https://mirrors.huaweicloud.com/debian/",
    "https://mirrors.tuna.tsinghua.edu.cn/debian/",
)
PACKAGES = (
    {
        "name": "tzdata",
        "file": "pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
        "bytes": 267528,
        "sha256": "2c1c561091402883430d0d47c57a3c0aa00b44afc8a6239265065a87211a5c11",
    },
    {
        "name": "tzdata-legacy",
        "file": "pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
        "bytes": 186704,
        "sha256": "92bb8f5ee8f87e6ee641ec3b24876d2d83b64dd1d7fe864b1cceac4cea7f1549",
    },
)
PREFIX = "usr/share/zoneinfo"
EXCLUDED_FILES = {"tzdata.zi", "leap-seconds.list", "leapseconds", "iso3166.tab", "zone1970.tab", "zonenow.tab", "localtime", "posixrules"}
EXCLUDED_DIRS = ("posix", "right")
# 没有这几个就不算一份时区库：启动器拿到的时区名十有八九就在这里面（含几个老名字的别名）。
REQUIRED_ZONES = (
    "UTC", "GMT", "Etc/UTC", "Asia/Shanghai", "Asia/Chongqing", "Asia/Hong_Kong", "Asia/Tokyo", "Asia/Kolkata", "Asia/Jerusalem",
    "America/New_York", "America/Los_Angeles", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Moscow",
    "Africa/Cairo", "Australia/Sydney", "Pacific/Auckland", "US/Pacific", "Japan", "PRC", "GB", "Australia/Canberra",
)
TEXT_FILES = {"zone.tab"}
KEEP_FILES = ("manifest.json", "SOURCES.txt")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def obtain(package, allow_download, log=print):
    """拿到包的字节：缓存里有一份校验值对得上的就用它；没有就下载（只走公开的官方源和镜像站，逐个核字节数和 sha256）。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / package["file"].rsplit("/", 1)[1]
    if path.is_file():
        data = path.read_bytes()
        if len(data) == package["bytes"] and sha256(data) == package["sha256"]:
            return data
        if not allow_download:
            sys.exit(f"缓存里的 {path} 校验值对不上（删掉它，再不带 --check / --full-check 跑一次重新下）")
        log(f"缓存里的 {path.name} 校验值对不上，重新下载")
        path.unlink()
    if not allow_download:
        sys.exit(f"缓存里没有 {path.name}（{CACHE}）：先不带 --check / --full-check 跑一次把它下下来")
    problems = []
    for base in BASES:
        url = base + package["file"]
        try:
            log(f"下载 {url}")
            request = urllib.request.Request(url, headers={"User-Agent": "tuya-zcode-build-zoneinfo"})
            with urllib.request.urlopen(request, timeout=180) as response:
                data = response.read()
        except Exception as error:  # noqa: BLE001 —— 换下一家，最后一起报
            problems.append(f"{url}: {error}")
            continue
        if len(data) != package["bytes"] or sha256(data) != package["sha256"]:
            problems.append(f"{url}: 字节数或 sha256 对不上")
            continue
        path.write_bytes(data)
        log(f"{package['name']}：{len(data)} 字节，校验值对得上")
        return data
    sys.exit(f"{package['name']} 没下下来：\n  " + "\n  ".join(problems))


def clean(name):
    while name.startswith("./"):
        name = name[2:]
    return name.lstrip("/")


def deb_members(data, package_name):
    """.deb 是 ar 归档，里面有一个 data.tar.*。返回 ({包里的路径: 字节}, {软链路径: 链接目标}, copyright 全文)：
    普通文件原样；软链只记下它指向哪里（目标在另一个包里的也有，所以留到 build 里两个包合起来解）。"""
    if data[:8] != b"!<arch>\n":
        sys.exit(f"{package_name} 不是 ar 归档")
    members, links = {}, {}
    offset = 8
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        size = int(header[48:58].strip())
        body = data[offset + 60:offset + 60 + size]
        name = header[:16].decode().strip()
        offset += 60 + size + (size % 2)
        if not name.startswith("data.tar"):
            continue
        with tarfile.open(fileobj=io.BytesIO(body), mode="r:*") as tar:
            for entry in tar.getmembers():
                path = clean(entry.name)
                if entry.isfile():
                    members[path] = tar.extractfile(entry).read()
                elif entry.issym():
                    links[path] = clean(os.path.normpath(os.path.join(os.path.dirname(path), entry.linkname)))
    return members, links, members.get(f"usr/share/doc/{package_name}/copyright", b"")


def wanted(path):
    """usr/share/zoneinfo 下要不要这个路径：排除整棵 posix/、right/ 和几个不是时区名的文件。"""
    if not path.startswith(PREFIX + "/"):
        return False
    rest = path[len(PREFIX) + 1:]
    if not rest or rest in EXCLUDED_FILES or rest.split("/")[0] in EXCLUDED_DIRS:
        return False
    return True


def build(allow_download, log=print):
    """从两个包里取出时区文件。返回 (时区路径 -> 字节, 其中来自 tzdata-legacy 的路径, [(copyright 路径, 字节)])。
    普通文件以 tzdata 为准（tzdata-legacy 只补它没有的）；软链别名两个包合起来解——老时区名（US/Pacific、Japan、PRC 这些）
    在 tzdata-legacy 里，链接目标却是 tzdata 里的真文件。别名的目标找不到就不收（宁缺，不留半截）。"""
    files, links, copyrights, legacy_names = {}, {}, [], []
    for package in PACKAGES:
        members, package_links, copyright_text = deb_members(obtain(package, allow_download, log), package["name"])
        copyrights.append((f"usr/share/doc/{package['name']}/copyright", copyright_text))
        for path, content in members.items():
            if path not in files:
                files[path] = content
                if package["name"] == "tzdata-legacy":
                    legacy_names.append(path)
        links.update(package_links)
    zones = {path: content for path, content in files.items() if wanted(path)}
    aliases = []
    for path in sorted(links):
        if not wanted(path) or path in zones:
            continue
        target, hops = links[path], 0
        while target in links and hops < 16:
            target = links[target]
            hops += 1
        if target in zones:
            zones[path] = zones[target]
            aliases.append(path)
    legacy = sorted(path for path in zones if path in legacy_names or path in aliases)
    missing = [zone for zone in REQUIRED_ZONES if f"{PREFIX}/{zone}" not in zones]
    if missing:
        sys.exit("两个包里找不到这些时区（版本换过？核对之后更新 REQUIRED_ZONES）：" + "、".join(missing))
    return zones, legacy, copyrights


def zone_name(path):
    return path[len(PREFIX) + 1:]


def write(zones, legacy, copyrights, log=print):
    OUT.mkdir(parents=True, exist_ok=True)
    # 先清掉上一次生成、这一次不再有的文件（不留旧版本的时区）。
    for stale in sorted(OUT.rglob("*"), reverse=True):
        if stale.is_file() and stale.name not in KEEP_FILES and f"{PREFIX}/{stale.relative_to(OUT).as_posix()}" not in zones:
            stale.unlink()
        elif stale.is_dir() and not any(stale.iterdir()):
            stale.rmdir()
    for path, content in zones.items():
        target = OUT / zone_name(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        os.chmod(target, 0o644)
    manifest = {zone_name(path): sha256(content) for path, content in sorted(zones.items())}
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    total = sum(len(content) for content in zones.values())
    lines = [
        "共用的时区数据库（外置工具里清单声明了 systemTimezone 的那些用：启动器把 TZ、TZDIR、PYTHONTZPATH 指到这里）。",
        "来源：Debian 13 官方包 tzdata 和 tzdata-legacy（同一个版本；字节、校验值见下表），只取 usr/share/zoneinfo 下的时区文件：",
        "  zone.tab + 各地区时区文件；不取 posix/、right/（闰秒变体）和 tzdata.zi、leap-seconds.list、leapseconds、",
        "  iso3166.tab、zone1970.tab、zonenow.tab、localtime、posixrules。包里的时区别名都是软链，这里把目标的内容复制成真文件。",
        f"共 {len(zones)} 个文件、{total} 字节（其中 tzdata-legacy 补进来的老时区名 {len(legacy)} 个）。每个文件的 sha256 见 manifest.json。",
        "许可：时区数据是公有领域；两个包在 Debian 里的 copyright 全文附在下面。生成器：tools/build-zoneinfo.py（--check 核对）。",
        "",
    ]
    for package in PACKAGES:
        lines.append(f"{package['name']}  {package['file']}  {package['bytes']} 字节  sha256 {package['sha256']}")
        lines.append(f"  来源：{' 、'.join(base + package['file'] for base in BASES)}")
    for path, content in copyrights:
        lines += ["", f"===== {path} =====", content.decode("utf-8", "replace").rstrip()]
    (OUT / "SOURCES.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    log(f"写进 {OUT.relative_to(ROOT)}：{len(zones)} 个时区文件、{total} 字节（manifest.json 记了每个文件的 sha256）")


def problems(zones=None):
    """核对目录里的东西。[zones] 是从包里重新取出来的「时区路径 -> 字节」：给了就逐个文件比内容；没给只看目录自己和 manifest 对不对得上。"""
    found = []
    manifest_path = OUT / "manifest.json"
    if not manifest_path.is_file():
        return [f"缺 {manifest_path.relative_to(ROOT)}（跑 python3 -I tools/build-zoneinfo.py）"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    for name, expected in manifest.items():
        path = OUT / name
        if not path.is_file():
            found.append(f"缺 {path.relative_to(ROOT)}")
            continue
        data = path.read_bytes()
        if sha256(data) != expected:
            found.append(f"{path.relative_to(ROOT)} 和 manifest.json 里的 sha256 对不上（被换过）")
        if name not in TEXT_FILES and not data.startswith(b"TZif"):
            found.append(f"{path.relative_to(ROOT)} 不是时区文件（开头不是 TZif）")
        if zones is not None and zones.get(f"{PREFIX}/{name}") != data:
            found.append(f"{path.relative_to(ROOT)} 和从包里重新取出来的不一样")
    if zones is not None:
        for path in zones:
            if zone_name(path) not in manifest:
                found.append(f"{path} 在包里，目录里没有")
    on_disk = sorted(p.relative_to(OUT).as_posix() for p in OUT.rglob("*") if p.is_file() and p.name not in KEEP_FILES)
    if on_disk != sorted(manifest):
        found.append("目录里的文件和 manifest.json 的名单对不上（多了或少了文件）")
    for zone in REQUIRED_ZONES:
        if zone not in manifest:
            found.append(f"缺少关键时区 {zone}")
    if not (OUT / "SOURCES.txt").is_file():
        found.append(f"缺 {(OUT / 'SOURCES.txt').relative_to(ROOT)}")
    return found


def main():
    parser = argparse.ArgumentParser(description="共用的时区数据库 engine/zoneinfo/（清单里声明了 systemTimezone 的外置工具用）")
    parser.add_argument("--check", action="store_true", help="只核对、不联网、不要缓存：目录里的文件和 manifest.json 一字不差、关键时区在、都是时区文件")
    parser.add_argument("--full-check", action="store_true", help="核对，另外从缓存里的包重新取一遍逐个文件比（不联网；缓存里要有那两个包）")
    arguments = parser.parse_args()
    zones = None
    if not (arguments.check or arguments.full_check):
        zones, legacy, copyrights = build(True)
        write(zones, legacy, copyrights)
    elif arguments.full_check:
        zones, _legacy, _copyrights = build(False)
    bad = problems(zones)
    for line in bad:
        print(f"  - {line}", file=sys.stderr)
    if bad:
        return 1
    count = len(json.loads((OUT / "manifest.json").read_text(encoding="utf-8")))
    how = "和从包里重新取出来的一字不差" if zones is not None else "和 manifest.json 一字不差"
    print(f"ok：engine/zoneinfo 的 {count} 个时区文件都在、{how}；关键时区齐；都是时区文件")
    return 0


if __name__ == "__main__":
    sys.exit(main())
