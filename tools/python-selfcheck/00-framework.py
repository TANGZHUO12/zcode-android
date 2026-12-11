# Python 全量功能自检的公共框架。tools/python-selfcheck/ 下的各份按文件名顺序拼成一个脚本，发到设备上跑：
#
#     ZCODE_DEVICE=emu-16k node tools/python-device-check.mjs python
#
# 为什么要它：2026-12-11 把内置 Python 从 3.12 换到 3.13，当时只验了「装得上、导得入」，漏了东西——asyncio 的
# TaskGroup 一用就报错（启动时预加载的顺序不对），护栏也开了口子（那个由 tools/python-guard-audit.py 管）。
# 所以这份自检不看「能 import」，每一样都真调一次、对结果。以后再换 Python 版本，出包前在两台设备上各跑一遍。
#
# 各份的分工：00 框架；10 运行环境；20 标准库原生模块（名单钉死，逐个真调）；30 文本编码正则；40 数据类型；
#            50 日期时间；60 文件目录压缩归档序列化；70 网络；80 并发；90 运行时与自省；
#            A0 随包的包（版本钉死）；B0 numpy / pandas；C0 项目级包组；Z9 收尾。
# 在电脑上跑（source 过 tools/env.sh 之后）：只跑标准库那几块，用来先把每一份自己调对；设备才有的部分会标「跳过」。
# 每一条的结果：过了 / 没过 / 出错 / 跳过（没装的可选包、只在设备上才有、没有网络）。有「没过」「出错」退出码就是 1。
# 脚本本身不许 import 被禁的模块（ctypes、gc），那几样由护栏体检去验。用完的东西都收走。

import asyncio
import collections
import concurrent.futures
import contextlib
import csv
import dataclasses
import datetime
import decimal
import enum
import glob
import functools
import fnmatch
import fractions
import filecmp
import importlib
import importlib.metadata
import importlib.machinery
import importlib.util
import ipaddress
import inspect
import io
import itertools
import json
import math
import os
import pathlib
import pathlib
import pickle
import platform
import queue
import re
import shutil
import socket
import stat
import string
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import traceback
import types
import uuid
import typing
import warnings
import xml.etree.ElementTree as ET
import weakref
import zipfile

ON_DEVICE = bool(os.environ.get("ZCODE_PY_CONFIG"))  # App 起的 Python 进程才带这个环境变量
CHECKS = []          # [(分节, 名字, 函数)]，按定义的顺序跑
STATE = {"section": "（还没分节）"}
WORK = tempfile.mkdtemp(prefix="zc-selfcheck-", dir=os.getcwd())


class Skip(Exception):
    """这一条不适用（没装的可选包、只在设备上才有、没有网络）。"""


def section(title):
    STATE["section"] = title


def check(name):
    def wrap(body):
        CHECKS.append((STATE["section"], name, body))
        return body
    return wrap


def eq(actual, expected, why=""):
    assert actual == expected, f"{why + '：' if why else ''}得到 {actual!r}，应为 {expected!r}"


def ok(cond, why=""):
    assert cond, why or "应当为真"


def near(actual, expected, tol=1e-9, why=""):
    assert abs(actual - expected) <= tol * max(1.0, abs(actual), abs(expected)), f"{why + '：' if why else ''}{actual} 和 {expected} 差太多"


def raises(kind, action, contains=None):
    """[action] 应当抛 [kind]（或它的子类）。返回那个异常。"""
    try:
        action()
    except kind as error:
        if contains is not None:
            assert contains in str(error), f"报错的话里没有「{contains}」：{error!r}"
        return error
    except BaseException as error:  # noqa
        raise AssertionError(f"应当报 {kind.__name__}，实际报了 {type(error).__name__}: {str(error)[:120]}") from None
    raise AssertionError(f"应当报 {kind.__name__}，实际没有报错")


def need(distribution, module=None):
    """可选的包：装了就返回模块，没装就跳过这一条。[distribution] 是安装时登记的名字。"""
    module = module or distribution.replace("-", "_")
    try:
        return importlib.import_module(module)
    except ImportError as error:
        raise Skip(f"没装（{str(error)[:60]}）") from None


def version_of(distribution):
    try:
        return importlib.metadata.version(distribution)
    except importlib.metadata.PackageNotFoundError:
        return None


_directories = [0]


def new_dir(label):
    """在工作目录下建一个这一条专用的小目录（名字是「标签-序号」，只用 ASCII）。"""
    _directories[0] += 1
    path = os.path.join(WORK, f"d{_directories[0]:02d}-{label}")
    os.mkdir(path)
    return path


def write(path, text, encoding="utf-8"):
    with open(path, "w", encoding=encoding) as handle:
        handle.write(text)
    return path


def run_checks(only=None):
    """按顺序跑，打印结果，返回有没有没过的。只在设备上跑的那几条在电脑上自动跳过。"""
    counts = {}
    lines = []
    began = time.monotonic()
    for where, name, body in CHECKS:
        if only and not any(word in name for word in only):
            continue
        start = time.monotonic()
        try:
            body()
            kind, detail = "过了", ""
        except Skip as why:
            kind, detail = "跳过", str(why)
        except AssertionError as error:
            kind, detail = "没过", str(error)[:400]
        except BaseException as error:  # noqa
            where_ = traceback.format_exc().splitlines()[-2].strip()[:140]
            kind, detail = "出错", f"{type(error).__name__}: {str(error)[:200]}  @ {where_}"
        counts[kind] = counts.get(kind, 0) + 1
        mark = {"过了": "  ", "跳过": "～", "没过": "✗ ", "出错": "✗ "}[kind]
        lines.append(f"{mark}[{where}] {name}（{int((time.monotonic() - start) * 1000)}ms）{('  → ' + detail) if detail else ''}")
    for line in lines:
        print(line)
    bad = counts.get("没过", 0) + counts.get("出错", 0)
    print()
    print(f"共 {sum(counts.values())} 条："
          + "，".join(f"{key} {counts[key]}" for key in ("过了", "跳过", "没过", "出错") if key in counts)
          + f"；用时 {int((time.monotonic() - began) * 1000)}ms")
    print("RESULT " + ("FAIL" if bad else "PASS"))
    return bad
