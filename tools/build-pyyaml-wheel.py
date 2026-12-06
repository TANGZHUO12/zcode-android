#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 PyYAML 的源码包做成一个纯 Python 的 wheel：android/app/wheels/PyYAML-6.0.4-py3-none-any.whl

    python3 tools/build-pyyaml-wheel.py            下载源码包（核对 sha256）、做 wheel
    python3 tools/build-pyyaml-wheel.py --check    只核对：仓库里的 wheel 和重新做出来的一模一样

为什么要这么做：Chaquopy 的 pip 只装纯 Python 的 wheel（手机上没有编译器，带原生扩展的包装不了），
而 PyYAML 在 PyPI 上只发了各平台带原生扩展的 wheel 和源码包，没有纯 Python 的那一种，直接 install 会报
「Could not find a version that satisfies the requirement」。PyYAML 本身不带 libyaml 也能用（纯 Python 的实现），
所以这里从源码包里把 Python 代码原样拿出来，按 wheel 的规范手工拼一个（只用标准库，不需要 setuptools）。
PyYAML 的许可（MIT）随包保留：dist-info/LICENSE 和源码包里的一样。
"""
import base64
import csv
import hashlib
import io
import os
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "android" / "app" / "wheels" / "PyYAML-6.0.4-py3-none-any.whl"
VERSION = "6.0.4"
# PyPI 上这个源码包的 sha256（和下载地址里的校验值是同一个）；下载地址是 PyPI 官方的路径，换成国内镜像。
SDIST_PATH = "76/b8/c0b780928e2fb1c87e9e375818c6f121da2398b071012d1747be300b83f4/pyyaml-6.0.4.tar.gz"
SDIST_SHA256 = "e24bf71af8a432d7808fabff134d38dfe16d3cbb41f2873bb4b1e42422de0a1a"
SDIST_URLS = [
    f"https://mirrors.aliyun.com/pypi/packages/{SDIST_PATH}",
    f"https://files.pythonhosted.org/packages/{SDIST_PATH}",
]
# wheel 里所有条目的时间戳固定成这个（zip 能表示的最早时间），同样的输入每次得到同样的文件。
STAMP = (1980, 1, 1, 0, 0, 0)


def download():
    for url in SDIST_URLS:
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() == SDIST_SHA256:
                print(f"下载了 {url}（{len(data)} 字节，sha256 对得上）")
                return data
            print(f"{url} 下到的东西 sha256 不对，换下一个地址")
        except Exception as error:  # noqa
            print(f"{url} 下不下来：{error}")
    sys.exit("PyYAML 的源码包没下载到")


def build(sdist_bytes):
    """按 wheel 的规范拼出来：yaml/ 包 + dist-info（METADATA、WHEEL、LICENSE、RECORD）。返回 zip 的字节。"""
    files = []  # (归档里的名字, 内容)
    metadata = license_text = None
    with tarfile.open(fileobj=io.BytesIO(sdist_bytes), mode="r:gz") as tar:
        members = [member for member in tar.getmembers() if member.isfile()]
        # 源码包的顶层目录名大小写不时会变（现在是 pyyaml-6.0.4），从包里认，不写死。
        roots = {member.name.split("/")[0] for member in members}
        if len(roots) != 1:
            sys.exit(f"源码包的顶层目录不止一个：{sorted(roots)}")
        prefix = roots.pop() + "/"
        for member in members:
            name = member.name
            if not name.startswith(prefix):
                continue
            relative = name[len(prefix):]
            content = tar.extractfile(member).read()
            if relative == "PKG-INFO":
                metadata = content
            elif relative == "LICENSE":
                license_text = content
            elif relative.startswith("lib/yaml/") and relative.endswith(".py"):
                files.append((relative[len("lib/"):], content))
    if metadata is None or license_text is None or not files:
        sys.exit("源码包的结构和预期的不一样（找不到 PKG-INFO、LICENSE 或 lib/yaml/*.py）")
    dist_info = f"PyYAML-{VERSION}.dist-info"
    files.append((f"{dist_info}/METADATA", metadata))
    files.append((f"{dist_info}/WHEEL", b"Wheel-Version: 1.0\nGenerator: zcode pure-wheel (1.0)\nRoot-Is-Purelib: true\nTag: py3-none-any\n"))
    files.append((f"{dist_info}/LICENSE", license_text))
    files.sort(key=lambda item: item[0])
    record = io.StringIO()
    writer = csv.writer(record, lineterminator="\n")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in files:
            info = zipfile.ZipInfo(name, date_time=STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, content)
            digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
            writer.writerow((name, f"sha256={digest}", len(content)))
        writer.writerow((f"{dist_info}/RECORD", "", ""))
        info = zipfile.ZipInfo(f"{dist_info}/RECORD", date_time=STAMP)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        archive.writestr(info, record.getvalue())
    return buffer.getvalue()


def main():
    data = download()
    wheel = build(data)
    digest = hashlib.sha256(wheel).hexdigest()
    if "--check" in sys.argv[1:]:
        if not OUT.exists():
            sys.exit(f"缺少 {OUT}（先跑 python3 tools/build-pyyaml-wheel.py）")
        if OUT.read_bytes() != wheel:
            sys.exit(f"{OUT} 和重新做出来的不一样（重新做出来的 sha256 是 {digest}）")
        print(f"ok：{OUT.name} 和重新做出来的一模一样（sha256 {digest}）")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(wheel)
    print(f"已生成 {OUT.relative_to(ROOT)}（{len(wheel)} 字节，sha256 {digest}）")


if __name__ == "__main__":
    main()
