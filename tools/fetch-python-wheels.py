#!/usr/bin/env python3
# 把「py-data」「py-pdf」这些包组的固定 wheel 抓到开发机缓存里并按清单核对（1.6.1）。
#
#   python3 -I tools/fetch-python-wheels.py                     下载清单里所有包组缺的 wheel，逐个核对大小和 sha256（缓存：~/.zcode-android/python-wheels-cache/）
#   python3 -I tools/fetch-python-wheels.py --group py-pdf      只抓一个包组（可以给多次）
#   python3 -I tools/fetch-python-wheels.py --check             只核对：本地缓存有的算一遍哈希；没有的对远端 HEAD / Range 拿大小，不下载
#   python3 -I tools/fetch-python-wheels.py --segments 24
#
# 清单的唯一来源是 engine/deps/python-wheels.json（project-deps.mjs 也读它）：按包名分段，每段是
# { label, version, note?, wheels: [{ name, file, sha256, bytes, sources }] }；包名就是安装目录名（deps/<包名>）
# 和 zc_dep_install 的参数。这个脚本只把文件抓到缓存里核对，不把 wheel 提交进仓库——wheel 是运行时按需下载的项目级
# 依赖，不进安装包。
#
# 为什么自己写分段下载：Chaquopy 的仓库（chaquo.com）只有单源，单连接实测 10–14 KB/s，但它支持 Range 请求；
# 分 16 段并发几乎是线性的（tools/fetch-wheel.sh 下 numpy 时也是这么下的）。这里不依赖 curl，只用标准库。
import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "engine" / "deps" / "python-wheels.json"
CACHE = Path.home() / ".zcode-android" / "python-wheels-cache"
ANDROID_PLATFORM = "android_21_arm64_v8a"
# 内置 Python 的版本标签（1.6.5 起是 3.13）：带原生代码的安卓 wheel 的 ABI 标签必须和它一致。
# 换 Python 版本时和 engine/deps/python-wheels.mjs 的 PYTHON_TAG 一起改。
PYTHON_TAG = "cp313"
# 小文件不值得分段（Chaquopy 的 libpng / kiwisolver 只有一两百 KB）；大文件分段。
SEGMENT_MIN_BYTES = 256 * 1024
TIMEOUT = 60
RETRIES = 6


def log(text):
    print(text, flush=True)


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_wheel(group_name, wheel):
    """一个 wheel 的清单项要齐全、标签要对、来源要用 https。tags 也要对：错平台的 wheel 下下来也 import 不了，早报比晚报好。"""
    for key in ("name", "file", "sha256", "bytes", "sources"):
        if key not in wheel:
            raise SystemExit(f"清单 {group_name} 里 {wheel.get('file', '?')} 缺少 {key}")
    if not wheel["file"].endswith(".whl"):
        raise SystemExit(f"不是 wheel：{wheel['file']}")
    if len(wheel["sha256"]) != 64 or any(ch not in "0123456789abcdef" for ch in wheel["sha256"]):
        raise SystemExit(f"{wheel['file']} 的 sha256 不是 64 位十六进制")
    if not isinstance(wheel["bytes"], int) or wheel["bytes"] <= 0:
        raise SystemExit(f"{wheel['file']} 的大小没填")
    if not wheel["sources"] or not all(source.get("url", "").startswith("https://") for source in wheel["sources"]):
        raise SystemExit(f"{wheel['file']} 的来源必须是 https")
    parts = wheel["file"][: -len(".whl")].split("-")
    if len(parts) < 5:
        raise SystemExit(f"{wheel['file']} 的文件名少了标签")
    python, abi, platform = parts[-3:]
    native = re.fullmatch(r"android_\d+_arm64_v8a", platform) is not None
    if not native and platform != "any":
        raise SystemExit(f"{wheel['file']} 不是给这台手机的（平台 {platform}）")
    if platform == "any" and not (abi == "none" and python in ("py3", "py2.py3")):
        raise SystemExit(f"{wheel['file']}：纯 Python 的 wheel 必须是 py3-none-any 或 py2.py3-none-any")
    if native and (python, abi) not in ((PYTHON_TAG, PYTHON_TAG), ("py3", "none")):
        raise SystemExit(f"{wheel['file']}：安卓 wheel 必须标 {PYTHON_TAG}-{PYTHON_TAG} 或 py3-none")


def load_manifest(groups):
    """读清单（按包名分段的对象），返回选中的 [(包名, 分段)]。文件名全局不许重名：缓存是按文件名放的。"""
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not data:
        raise SystemExit(f"清单是空的或者不是「按包名分段的对象」：{MANIFEST}")
    if groups:
        missing = [name for name in groups if name not in data]
        if missing:
            raise SystemExit(f"清单里没有这些包组：{', '.join(missing)}；有：{', '.join(data)}")
    picked = []
    files = {}
    for name, group in data.items():
        if not isinstance(name, str) or not name or "/" in name or name in (".", ".."):
            raise SystemExit(f"包名不合法（它会用作目录名）：{name!r}")
        if not isinstance(group, dict):
            raise SystemExit(f"清单 {name} 这一段不是对象")
        for key in ("label", "version", "wheels"):
            if key not in group:
                raise SystemExit(f"清单 {name} 缺少 {key}")
        if not isinstance(group["wheels"], list) or not group["wheels"]:
            raise SystemExit(f"清单 {name} 的 wheels 是空的")
        for wheel in group["wheels"]:
            check_wheel(name, wheel)
            previous = files.get(wheel["file"])
            if previous:
                raise SystemExit(f"{wheel['file']} 在 {previous} 和 {name} 里都有：缓存按文件名放，不能重名")
            files[wheel["file"]] = name
        if not groups or name in groups:
            picked.append((name, group))
    return picked


def probe(url):
    """问文件多大、支不支持 Range。HEAD 够用就用 HEAD；不行再 GET 0-0 从 Content-Range 里取。"""
    request = urllib.request.Request(url, method="HEAD")
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            length = int(response.headers.get("Content-Length") or 0)
            ranges = "bytes" in (response.headers.get("Accept-Ranges") or "").lower()
            if length > 0 and ranges:
                return length, True
    except (urllib.error.URLError, OSError, ValueError):
        pass
    request = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        content_range = response.headers.get("Content-Range") or ""
        total = int(content_range.rsplit("/", 1)[-1]) if "/" in content_range else 0
        return total, response.status == 206 and total > 0


def download_range(url, start, end, part, want):
    """下载一段。任何一次不完整就重试；重试用完抛错（调用方负责清理）。"""
    last = None
    for _ in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                if response.status != 206:
                    raise OSError(f"服务器没有按段返回（HTTP {response.status}）")
                size = 0
                with open(part, "wb") as handle:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        handle.write(chunk)
                        size += len(chunk)
                if size != want:
                    raise OSError(f"这一段是 {size} 字节，不是 {want}")
                return
        except (urllib.error.URLError, OSError) as error:
            last = error
    raise OSError(f"第 {start}-{end} 段重试 {RETRIES} 次都没下完：{last}")


def download_segmented(url, target, size, segments):
    """分 [segments] 段并发下到 target，再按顺序拼起来。返回实际字节数。"""
    count = max(2, min(64, segments))
    chunk = (size + count - 1) // count
    parts = []
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=count) as pool:
            futures = []
            for index in range(count):
                start = index * chunk
                end = min(size - 1, start + chunk - 1)
                if start > end:
                    break
                part = Path(f"{target}.part{index:03d}")
                parts.append(part)
                futures.append(pool.submit(download_range, url, start, end, part, end - start + 1))
            for future in futures:
                future.result()
        with open(target, "wb") as out:
            for part in parts:
                with open(part, "rb") as handle:
                    shutil.copyfileobj(handle, out)
        return target.stat().st_size
    finally:
        # 失败也好、成功也好，中间段都不留（失败时不能让半截文件混进缓存目录）。
        for part in parts:
            part.unlink(missing_ok=True)


def download(url, target, size, segments):
    """先问支不支持 Range：支持且文件够大就分段，否则单连接。下完由调用方核对 sha256。"""
    try:
        total, ranges = probe(url)
    except (urllib.error.URLError, OSError) as error:
        # 连问大小都失败，直接按单连接试一次（有些服务器不认 HEAD / Range）。
        total, ranges = 0, False
        log(f"  问大小失败（{error}），按单连接再试")
    if ranges and total == size and size >= SEGMENT_MIN_BYTES:
        log(f"  分 {segments} 段并发下载（{size / 1048576:.2f} MB）…")
        got = download_segmented(url, target, size, segments)
    else:
        log(f"  单连接下载（{size / 1024:.0f} KB）…")
        with urllib.request.urlopen(url, timeout=TIMEOUT) as response, open(target, "wb") as handle:
            shutil.copyfileobj(response, handle)
        got = target.stat().st_size
    if got != size:
        raise OSError(f"大小不对：清单里 {size} 字节，拿到 {got} 字节")
    return target


def fetch(wheel, segments):
    """确保这个 wheel 在缓存里且核对通过。返回缓存路径。"""
    target = CACHE / wheel["file"]
    if target.exists() and target.stat().st_size == wheel["bytes"] and sha256_file(target) == wheel["sha256"]:
        log(f"已缓存且核对通过：{wheel['file']}")
        return target
    CACHE.mkdir(parents=True, exist_ok=True)
    problems = []
    for source in wheel["sources"]:
        partial = CACHE / f"{wheel['file']}.part"
        try:
            log(f"下载 {wheel['file']}：{source['url']}")
            download(source["url"], partial, wheel["bytes"], segments)
            digest = sha256_file(partial)
            if digest != wheel["sha256"]:
                raise OSError(f"sha256 对不上：清单里 {wheel['sha256']}，拿到 {digest}")
            os.replace(partial, target)
            log(f"  核对通过（sha256 {digest[:12]}…）")
            return target
        except (urllib.error.URLError, OSError) as error:
            problems.append(f"{source.get('note') or source['url']}：{error}")
            partial.unlink(missing_ok=True)
    raise SystemExit(f"{wheel['file']} 没下下来：\n" + "\n".join(f"  - {line}" for line in problems))


def check(wheel):
    """--check：缓存有就算哈希；没有就对远端 HEAD / Range 拿大小（不下载）。返回是否通过。"""
    target = CACHE / wheel["file"]
    if target.exists():
        size = target.stat().st_size
        if size != wheel["bytes"]:
            log(f"  缓存大小不对：{target}（清单 {wheel['bytes']}，实际 {size}）")
            return False
        digest = sha256_file(target)
        if digest != wheel["sha256"]:
            log(f"  缓存哈希不对：{target}（清单 {wheel['sha256']}，实际 {digest}）")
            return False
        log(f"  缓存已核对：{wheel['file']}（{size} 字节）")
        return True
    problems = []
    for source in wheel["sources"]:
        try:
            total, ranges = probe(source["url"])
            if total == wheel["bytes"]:
                log(f"  远端大小一致（未下载校验）：{wheel['file']}（{total} 字节，分段{'可用' if ranges else '不可用'}）")
                return True
            problems.append(f"{source['url']}：远端大小 {total}，清单 {wheel['bytes']}")
        except (urllib.error.URLError, OSError) as error:
            problems.append(f"{source['url']}：{error}")
    log("  远端也核对不了：\n" + "\n".join(f"    - {line}" for line in problems))
    return False


def main():
    parser = argparse.ArgumentParser(description="抓取并核对项目级 Python 包（py-data / py-pdf）的固定 wheel 清单")
    parser.add_argument("--group", action="append", default=[], metavar="包名", help="只处理这些包组（默认全部；可以给多次，例如 --group py-pdf）")
    parser.add_argument("--check", action="store_true", help="只核对本地缓存 / 远端大小，不下载")
    parser.add_argument("--segments", type=int, default=16, help="分段下载的段数（默认 16）")
    args = parser.parse_args()
    groups = load_manifest(args.group)
    wheels = [(name, wheel) for name, group in groups for wheel in group["wheels"]]
    log(f"清单：{len(groups)} 个包组、{len(wheels)} 个 wheel，共 {sum(wheel['bytes'] for _, wheel in wheels)} 字节；缓存 {CACHE}")
    for name, group in groups:
        log(f"  {name} {group['version']}：{len(group['wheels'])} 个 wheel")
        # note 里是核对结论（大小 / sha256 对过哪个元数据）：只在 --check 时打出来，正常下载不刷屏。
        if args.check and group.get("note"):
            log(f"    {group['note']}")
    if args.check:
        failed = [wheel["file"] for _, wheel in wheels if not check(wheel)]
        if failed:
            raise SystemExit(f"核对不过：{len(failed)} 个文件（{', '.join(failed)}）")
        log(f"ok：{len(wheels)} 个文件全部核对通过")
        return 0
    for _, wheel in wheels:
        fetch(wheel, args.segments)
    log(f"ok：{len(wheels)} 个文件都在缓存里且核对通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
