#!/usr/bin/env python3
"""内置 Python 的 worker（engine/python-worker.py）里内存看门狗的判定。

    python3 -I tools/test-python-worker.py

为什么要有这个测试：1.6.8 及之前 rss_kb() 读不到 /proc/self/status 时返回 0，看门狗的判断是「只有读到非零、且不超过上限
才继续」，0 就掉进了「超限」那一支——正在跑的脚本被结束，日志和发给模型的消息都说「内存超过了上限」（2026-12-15 读代码查到）。
1.6.9 改成读不到返回 None、只有「读到了、而且超过上限」才算超限，和 cli_run 的看门狗、45% 内存预算同一个口径。
"""
import importlib.util
import os
import sys
import tempfile

WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "engine", "python-worker.py")
spec = importlib.util.spec_from_file_location("python_worker", WORKER)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

passed = 0


def test(name, body):
    global passed
    body()
    passed += 1


def expect(actual, wanted, why):
    assert actual == wanted, f"{why}：得到 {actual!r}，应当 {wanted!r}"


LIMIT = 1048576  # 1 GB（App 传进来的上限，KB）


def status(path, text):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


root = tempfile.mkdtemp(prefix="zc-worker-")
good = os.path.join(root, "status")
status(good, "Name:\tpython\nState:\tR (running)\nVmRSS:\t   524288 kB\nVmHWM:\t  600000 kB\nThreads:\t4\n")
empty = os.path.join(root, "empty")
status(empty, "Name:\tpython\n")  # 没有 VmRSS 那一行
broken = os.path.join(root, "broken")
status(broken, "VmRSS:\tnot-a-number kB\n")
directory = os.path.join(root, "dir")
os.makedirs(directory)

# 读到了：取出数字；读不到的几种情况（文件不在、是个目录、没有那一行、数字是坏的）都是 None，不是 0。
test("读到了就取出常驻内存的数字", lambda: expect(worker.rss_kb(good), 524288, "VmRSS 的值"))
test("文件不存在 → None（电脑上没有 /proc/self/status，正好就是这一种）", lambda: expect(worker.rss_kb(), None, "读不到"))
test("路径是个目录 → None", lambda: expect(worker.rss_kb(directory), None, "读不到"))
test("文件里没有 VmRSS 那一行 → None", lambda: expect(worker.rss_kb(empty), None, "读不到"))
test("VmRSS 的值不是数字 → None", lambda: expect(worker.rss_kb(broken), None, "读不到"))

# 判定：只有「读到了、而且超过上限」才算超限。
test("读不到（None）不算超限——1.6.8 及之前这里会被当成超限", lambda: expect(
    worker.exceeds_memory_limit(None, LIMIT), False, "读不到"))
test("读到了、没超 → 不算", lambda: expect(worker.exceeds_memory_limit(524288, LIMIT), False, "没超"))
test("读到了、正好等于上限 → 不算（上限本身是允许的）", lambda: expect(
    worker.exceeds_memory_limit(LIMIT, LIMIT), False, "正好等于"))
test("读到了、超了 → 算", lambda: expect(worker.exceeds_memory_limit(LIMIT + 1, LIMIT), True, "超了"))
test("读到了 0（不正常，但不是「不知道」）→ 不算超限，也不会被当成超限", lambda: expect(
    worker.exceeds_memory_limit(0, LIMIT), False, "0"))

# 看门狗那一段的写法：判定函数对「读不到」和「超限」的区分要一直成立（把 rss_kb 和判定接起来走一遍）。
test("接起来：status 读得到且没超 → 不结束进程", lambda: expect(
    worker.exceeds_memory_limit(worker.rss_kb(good), LIMIT), False, "没超"))
test("接起来：status 读不到 → 不结束进程", lambda: expect(
    worker.exceeds_memory_limit(worker.rss_kb(os.path.join(root, "no-such-file")), LIMIT), False, "读不到"))

import shutil  # noqa: E402
shutil.rmtree(root, ignore_errors=True)
print(f"ok：{passed} 组检查全部通过（读不到不算超限、读到了超了才算、正好等于不算）")
