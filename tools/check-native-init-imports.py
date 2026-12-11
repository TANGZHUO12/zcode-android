#!/usr/bin/env python3
"""换 Python 大版本之后扫一遍：哪些标准库原生模块在初始化时会去 import Python 模块。

    python3 -I tools/check-native-init-imports.py            # 扫当前这个 Python 的 lib-dynload
    python3 -I tools/check-native-init-inspect.py json       # 同上，只看一个模块

为什么要它（2026-12-12 查 asyncio 时总结的）：boot 第 1 步会按字母序预加载标准库的原生模块。绝大多数原生模块
初始化时不碰 Python 这边；少数会 import 点别的（_decimal 导入 numbers、_zoneinfo 导入 sysconfig 这些，无害）。
出问题的是「反过来导入自己所属的包」那种：_asyncio 初始化时去 import asyncio.exceptions，把整个 asyncio 包拉进来，
而包里的 tasks.py 正反过来 `from _asyncio import …`——这时 _asyncio 还没初始化完，那几行静默失败、退回纯 Python 版本，
TaskGroup / current_task 就坏了。这种模块不能单独先加载，要先进 zcode_runner 的 PRELOAD_VIA_PACKAGE。

怎么做：每个模块单独起一个子进程导入，用 meta_path 上的一个 finder 记下导入过程中出现了哪些别的名字。
然后把「新导入的纯 Python 模块」的源码读一遍，看里面有没有反过来引用这个原生模块的：有就在最后一行报出来。
退出码：有「反向引用」的模块不在 PRELOAD_VIA_PACKAGE 名单里时是 1（要么名单漏了，要么核实无害后把它加进白名单）。
"""
import importlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import sysconfig
from pathlib import Path

# 已知无害的（初始化时导入别的模块，但那些模块不会反过来引用它）：只在报告里列出来，不用人看。
KNOWN_HARMLESS = {
    "_curses_panel": "导入 _curses",
    "_decimal": "导入 numbers",
    "_elementtree": "导入 pyexpat / xml",
    "_pickle": "导入 _compat_pickle",
    "_ssl": "导入 _socket",
    "_testbuffer": "导入 struct",
    "_zoneinfo": "导入 datetime / sysconfig",
}
# boot 第 1 步要改成「先加载它所属的包」的（和 zcode_runner 的 PRELOAD_VIA_PACKAGE 保持一致）。
PRELOAD_VIA_PACKAGE = {"_asyncio": "asyncio"}

PROBE = r'''
import importlib, json, sys
target = sys.argv[1]
before = set(sys.modules)
seen = []
class Watcher:
    def find_spec(self, name, path=None, target=None):
        if name != target:
            seen.append(name)
        return None
sys.meta_path.insert(0, Watcher())
try:
    importlib.import_module(target)
except BaseException as error:
    print(json.dumps({"error": type(error).__name__ + ": " + str(error)[:80]}))
else:
    print(json.dumps({"imported": sorted(set(sys.modules) - before), "fresh": seen}))
'''


def probe(module):
    """这个模块初始化时新导入了哪些模块。每个模块一个子进程：导入过的模块不会再初始化。"""
    done = subprocess.run([sys.executable, "-I", "-c", PROBE, module], capture_output=True, text=True, timeout=60)
    line = next((item for item in done.stdout.splitlines() if item.startswith("{")), "")
    try:
        return json.loads(line)
    except ValueError:
        return {"error": (done.stderr or done.stdout).strip()[-200:]}


def back_references(module, imported):
    """新导入的纯 Python 模块里，有没有反过来引用 [module] 的（import 它、from 它 import）。"""
    pattern = re.compile(r"(?<![\w.])" + re.escape(module) + r"(?![\w])")
    found = []
    for name in imported:
        try:
            spec = importlib.util.find_spec(name)
        except (ImportError, ValueError):
            continue  # 找不到来源的（内建模块、已经不在了的）：没源码可查
        if spec is None or not spec.origin or not spec.origin.endswith((".py", ".pyc")):
            continue
        try:
            text = Path(spec.origin).read_text(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            continue
        # 只认 import 语句那一行（注释、文档字符串里的不算）
        for number, line in enumerate(text.splitlines(), 1):
            stripped = line.strip()
            if stripped.startswith("#") or not pattern.search(stripped):
                continue
            if re.match(r"(from\s+" + re.escape(module) + r"\s+import|import\s+" + re.escape(module) + r"\b)", stripped):
                found.append(f"{name}:{number}")
    return found


def main():
    folder = sysconfig.get_config_var("DESTSHARED")
    names = sorted({name.split(".")[0] for name in os.listdir(folder) if name.endswith(".so")})
    if len(sys.argv) > 1:
        names = sys.argv[1:]
    noisy, cycles, errors = [], [], []
    for name in names:
        result = probe(name)
        if "error" in result:
            errors.append((name, result["error"]))
            continue
        imported = [item for item in result["imported"] if item != name]
        if not imported:
            continue
        roots = sorted({item.split(".")[0] for item in imported})
        back = back_references(name, imported)
        if back:
            cycles.append((name, back))
        noisy.append((name, roots))
    print(f"扫了 {len(names)} 个原生模块，初始化时会 import 别的模块的有 {len(noisy)} 个：")
    for name, roots in noisy:
        note = KNOWN_HARMLESS.get(name)
        mark = "（已知无害）" if note and not any(name == item[0] for item in cycles) else ""
        print(f"  {name:20s} → {' '.join(roots[:6])}{' …' if len(roots) > 6 else ''}  {note or ''}{mark}")
    print()
    bad = []
    for name, back in cycles:
        known = PRELOAD_VIA_PACKAGE.get(name)
        print(f"  反向引用：{name} ← {'、'.join(back[:4])}" + (f"   已处理：先加载包 {known}" if known else "   ← 没处理！"))
        if not known:
            bad.append(name)
    if bad or errors:
        for name, error in errors:
            print(f"  没测到：{name}  {error}")
        if errors:
            print(f"有 {len(errors)} 个模块没测到（导不进，或者探针自己出错了）——测不到不算通过，要人来看")
        if bad:
            print(f"没处理的有：{', '.join(bad)}——要么加进 zcode_runner 的 PRELOAD_VIA_PACKAGE，要么核实无害后说明理由")
        return 1
    print("ok：会反过来引用自己的原生模块都处理了，每一个都测到了")
    return 0


if __name__ == "__main__":
    sys.exit(main())
