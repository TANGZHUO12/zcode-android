#!/usr/bin/env python3
"""项目级 Python 包的扫描（zcode_runner 的 _make_site_scan）：换过 Python 大版本之后，老项目里那些
给旧版本编的原生 wheel 不能插进 sys.path。

    python3 -I tools/test-python-sites.py

背景：1.6.5 把内置 Python 从 3.12 换到 3.13。老项目里 1.6.4 装的 py-data / py-office 里的 .so 是按 3.12 编的，
插进来 import 就报「library "libpython3.12.so" not found」（2026-12-11 在平板上实测撞到）。
做法是看每个包里登记的 wheel 文件名：python/abi 标签和当前这个 Python 对不上的，整个目录跳过。
不删、不改用户的东西——在那个项目里跑一次 zc_dep_ensure 就会按新版本重装。
"""
import json
import os
import shutil
import sys
import tempfile

RUNNER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "android", "app", "src", "main", "python")
sys.path.insert(0, RUNNER)
import zcode_runner  # noqa: E402

PACKAGES = ("py-data", "py-office")
passed = 0


def test(name, body):
    global passed
    body()
    passed += 1


root = tempfile.mkdtemp(prefix="zc-sites-")


def project(name, wheels=None):
    dep = os.path.join(root, name, "deps", "py-data")
    os.makedirs(os.path.join(dep, "site-packages"), exist_ok=True)
    if wheels is not None:
        with open(os.path.join(dep, ".zcode-dep.json"), "w", encoding="utf-8") as handle:
            json.dump({"id": "py-data", "version": "x", "wheels": [{"file": wheel} for wheel in wheels]}, handle)


project("old", ["matplotlib-3.8.2-0-cp312-cp312-android_21_arm64_v8a.whl", "cycler-0.12.1-py3-none-any.whl"])
project("new", ["matplotlib-3.8.4-0-cp313-cp313-android_24_arm64_v8a.whl", "cycler-0.12.1-py3-none-any.whl"])
project("pure", ["pypdf-7.3.1-py3-none-any.whl"])
project("mixed", ["python_docx-1.2.0-py3-none-any.whl", "lxml-5.3.0-0-cp312-cp312-android_24_arm64_v8a.whl"])
project("legacy")   # 没有登记文件的（老版本装的）：照旧插进去，出错时按它自己的错报


def scan(python_tag=None):
    read_text = (lambda path: open(path, encoding="utf-8").read()) if python_tag else None
    found = zcode_runner._make_site_scan(
        os.listdir, os.path.isdir, os.path.join, os.path.realpath, [root], PACKAGES,
        read_text=read_text, python_tag=python_tag,
    )()
    return sorted(path.split(os.sep)[-4] for path in found)


def expect(actual, wanted, why):
    assert actual == wanted, f"{why}：得到 {actual}，应当 {wanted}"


test("3.13：给 3.12 编的跳过，给 3.13 编的、纯 Python 的、没登记的都插进来", lambda: expect(
    scan("cp313"), ["legacy", "new", "pure"], "3.13 下该插哪几个"))
test("3.12：反过来——给 3.13 编的跳过（mixed 里那个 lxml 是 3.12 的，所以它能插）", lambda: expect(
    scan("cp312"), ["legacy", "mixed", "old", "pure"], "3.12 下该插哪几个"))
test("不给 python_tag（老调用方式）：全部都插进来（行为和 1.6.4 一样）", lambda: expect(
    scan(), ["legacy", "mixed", "new", "old", "pure"], "不做版本检查时"))
test("wheel 文件名的标签解析", lambda: expect(
    [
        zcode_runner._wheel_tags("matplotlib-3.8.4-0-cp313-cp313-android_24_arm64_v8a.whl"),
        zcode_runner._wheel_tags("pypdf-7.3.1-py3-none-any.whl"),
        zcode_runner._wheel_tags("bad.whl"),
    ],
    [("cp313", "cp313"), ("py3", "none"), None], "标签解析"))

shutil.rmtree(root, ignore_errors=True)
print(f"ok：{passed} 组检查全部通过（老版本的包跳过、新版本照插、没登记的不拦、标签解析）")
