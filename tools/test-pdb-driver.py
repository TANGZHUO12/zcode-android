#!/usr/bin/env python3
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest

DRIVER = Path(__file__).resolve().parents[1] / "engine" / "pdb" / "driver.py"
spec = importlib.util.spec_from_file_location("zcode_pdb_driver", DRIVER)
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)


class Frame:
    def __init__(self, values):
        self.f_locals = values
        self.f_globals = {}
        self.f_builtins = {}


class SafeValueTests(unittest.TestCase):
    def test_primitive_and_containers(self):
        self.assertEqual(driver.safe_value(7)["value"], 7)
        self.assertEqual(driver.safe_value("中文")["value"], "中文")
        self.assertEqual(driver.safe_value([1, 2])["length"], 2)
        self.assertEqual(driver.safe_value({"x": 7})["items"][0][1]["value"], 7)
        self.assertEqual(driver.safe_value(float("nan"))["value"], "nan")
        self.assertEqual(driver.safe_value(float("inf"))["value"], "inf")
        self.assertEqual(driver.safe_value(-float("inf"))["value"], "-inf")

    def test_metaclass_name_descriptor_is_not_executed(self):
        events = []

        class Meta(type):
            @property
            def __name__(cls):
                events.append("meta")
                return "Wrong"

        class Bad(metaclass=Meta):
            pass

        result = driver.safe_value(Bad())
        self.assertEqual(result["type"], "Bad")
        self.assertEqual(events, [])

    def test_class_dict_descriptor_is_not_executed(self):
        events = []

        class Bad:
            def __init__(self):
                self.good = 7

            @property
            def __dict__(self):
                events.append("dict")
                return {}

        frame = Frame({"obj": Bad()})
        with self.assertRaises(driver.ProtocolError):
            driver.safe_eval(frame, "obj.good")
        self.assertEqual(events, [])

    def test_malicious_repr_is_not_called(self):
        events = []

        class Bad:
            def __repr__(self):
                events.append("repr")
                raise RuntimeError("must not run")

            def __str__(self):
                events.append("str")
                raise RuntimeError("must not run")

        result = driver.safe_value(Bad())
        self.assertIn("object id=", result["summary"])
        self.assertEqual(events, [])

    def test_data_field_does_not_execute_descriptor(self):
        events = []

        class Bad:
            def __init__(self):
                self.good = 7

            @property
            def bad(self):
                events.append("property")
                return 9

            def __getattr__(self, name):
                events.append(name)
                raise RuntimeError("must not run")

        frame = Frame({"obj": Bad()})
        self.assertEqual(driver.safe_eval(frame, "obj.good"), 7)
        for expression in ("obj.bad", "obj.missing"):
            with self.assertRaises(driver.ProtocolError):
                driver.safe_eval(frame, expression)
        self.assertEqual(events, [])

    def test_dangerous_expressions_are_rejected(self):
        frame = Frame({"x": 7, "items": [7], "d": {"k": 1}})
        self.assertEqual(driver.safe_eval(frame, "x"), 7)
        self.assertEqual(driver.safe_eval(frame, "items[0]"), 7)
        self.assertEqual(driver.safe_eval(frame, "items[-1]"), 7)
        self.assertEqual(driver.safe_eval(frame, "d['k']"), 1)
        for expression in (
            "x()", "__import__('os')", "x = 8", "lambda: x", "x + 1", "items[-1] if x else 0", "obj.__class__",
            "items[0:1]", "items[:]", "_x", "obj._field", "x[0][0]", "x()()", "(" * 80 + "x" + ")" * 80, "x" + ".a" * 20, "items[0][0]",
            "d[1+1]", "d['" + "k" * 300 + "']", "x\0",
        ):
            with self.assertRaises(driver.ProtocolError, msg=expression):
                driver.safe_eval(frame, expression)

    def test_total_budget_bounds_exponential_containers_and_big_int_and_surrogates(self):
        # 深度 4、每层 16 个：无总预算会到 16^4 = 65536 个叶子（含 4096 字符长串时上百 MB）。
        deep = "A" * 4000
        for _ in range(4):
            deep = [deep for _ in range(16)]
        result = driver.safe_value(deep)
        encoded = json.dumps(result, ensure_ascii=True, allow_nan=False).encode("utf-8")
        self.assertLess(len(encoded), 300 * 1024, f"value budget failed: {len(encoded)} bytes")
        self.assertIn(b'"truncated":true', encoded.replace(b" ", b""))

        # 5000 位十进制整数在 Python 3.11+ 直接 str() 会抛 ValueError；这里用有界 hex 摘要。
        big_int = driver.safe_value(10 ** 5000)
        self.assertEqual(big_int["type"], "int")
        self.assertIn("hex", big_int)
        json.dumps(big_int, allow_nan=False)

        # 孤立代理字符在 ensure_ascii=True 下纯 ASCII 输出，encode('utf-8') 不会炸。
        surrogate = driver.safe_value("\ud800abc")
        raw = json.dumps(surrogate, ensure_ascii=True).encode("utf-8")
        self.assertIn(b"\\ud800", raw)


class DriverLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.target = self.root / "demo.py"
        self.target.write_text(
            "def calc(x):\n"
            "    local = 7\n"
            "    return local + x\n"
            "result = calc(1)\n"
            "print('done', result)\n",
            encoding="utf-8",
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_integer_and_boolean_schema_consistency(self):
        session = driver.PdbSession(str(self.root), str(self.target))
        for bad in (True, False, 1.5, 0, -1, "1", None, 99_999_999_999):
            with self.assertRaises(driver.ProtocolError, msg=repr(bad)):
                session.handle({"action": "break", "path": str(self.target), "line": bad})
        for bad in (True, 1.5, "x", -1, 51, None):
            with self.assertRaises(driver.ProtocolError):
                session.handle({"action": "source", "path": str(self.target), "line": 1, "context": bad})
        with self.assertRaises(driver.ProtocolError):
            session.handle({"action": "source", "path": str(self.target)})
        with self.assertRaises(driver.ProtocolError):
            session.handle({"action": "breakpoint_delete", "id": True})
        with self.assertRaises(driver.ProtocolError):
            session.handle({"action": "locals", "frame": True})

    def test_comment_line_not_executable_and_source_context_default(self):
        target = self.root / "comments.py"
        target.write_text("# only comment\n\nvalue = 1\n", encoding="utf-8")
        session = driver.PdbSession(str(self.root), str(target))
        with self.assertRaises(driver.ProtocolError):
            session.handle({"action": "break", "path": str(target), "line": 1})
        with self.assertRaises(driver.ProtocolError):
            session.handle({"action": "break", "path": str(target), "line": 2})
        point = session.handle({"action": "break", "path": str(target), "line": 3})
        self.assertEqual(point["line"], 3)
        src = session.handle({"action": "source", "path": str(target), "line": 2})
        self.assertEqual(src["first"], 1)
        self.assertEqual(len(src["lines"]), 3)

    def test_path_rejects_escape_symlink_and_nul(self):
        outside = Path(self.temp.name).parent / f"outside-{self.root.name}.py"
        outside.write_text("x = 1\n", encoding="utf-8")
        try:
            with self.assertRaises(driver.ProtocolError):
                driver.PdbSession(str(self.root), str(outside))
        finally:
            outside.unlink(missing_ok=True)
        link = self.root / "link.py"
        os.symlink(self.target, link)
        with self.assertRaises(driver.ProtocolError):
            driver.PdbSession(str(self.root), str(link))
        with self.assertRaises(driver.ProtocolError):
            driver.PdbSession(str(self.root), str(self.target / ".." / "demo.py"))
        with self.assertRaises(driver.ProtocolError):
            driver.PdbSession(str(self.root), str(self.target), ["a\0b"])

    def run_to_exit(self, session):
        deadline = time.time() + 10
        while time.time() < deadline:
            st = session.state_result()["state"]
            if st == "exited":
                return session.state_result()
            if st == "stopped":
                session.handle({"action": "continue"})
            elif st == "ready":
                session.handle({"action": "continue"})
            time.sleep(0.03)
        raise AssertionError("目标未在时限内退出")

    def test_continue_without_breakpoint_runs_to_exit_and_cleans_path(self):
        events = []
        before_path = list(sys.path)
        before_cwd = os.getcwd()
        session = driver.PdbSession(str(self.root), str(self.target), ["a", "b"], emit=events.append, capture_output=True)
        self.run_to_exit(session)
        thread = session.thread
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive(), "目标线程未结束")
        self.assertEqual(session.state_result()["state"], "exited")
        kinds = [e["kind"] for e in events]
        self.assertIn("stopped", kinds)
        self.assertEqual(kinds[-1], "exited")
        self.assertEqual(events[-1].get("code"), 0, events[-1])
        out = session.handle({"action": "output"})
        self.assertIn("done 8", out["stdout"])
        self.assertEqual(sys.path, before_path, "结束后 sys.path 完整恢复")
        self.assertEqual(os.getcwd(), before_cwd, "结束后 cwd 恢复")

    def test_stop_running_infinite_loop_interrupts_target_thread(self):
        loop = self.root / "loop.py"
        loop.write_text("x = 0\nwhile True:\n    x = x + 1\n", encoding="utf-8")
        session = driver.PdbSession(str(self.root), str(loop))
        session.handle({"action": "continue"})
        time.sleep(0.1)
        self.assertEqual(session.state_result()["state"], "stopped")
        session.handle({"action": "continue"})
        time.sleep(0.15)
        self.assertEqual(session.state_result()["state"], "running")
        result = session.stop_and_join(timeout=3.0)
        self.assertFalse(session.thread.is_alive(), "BdbQuit 未中断正在运行的纯 Python 死循环")
        self.assertEqual(result["state"], "exited")

    def test_cleanup_still_finishes_session_when_sys_path_cleared_and_cwd_deleted(self):
        hostile = self.root / "hostile.py"
        sub = self.root / "cwd-sub"
        sub.mkdir()
        hostile.write_text(
            "import os, sys\n"
            "os.chdir(" + repr(str(sub)) + ")\n"
            "os.rmdir(" + repr(str(sub)) + ")\n"
            "sys.path.clear()\n"
            "print('before exit')\n",
            encoding="utf-8",
        )
        session = driver.PdbSession(str(self.root), str(hostile))
        self.run_to_exit(session)
        session.thread.join(timeout=5)
        self.assertFalse(session.thread.is_alive())
        self.assertEqual(session.state_result()["state"], "exited", "sys.path/cwd 被破坏后也必须到 exited")

    def test_main_module_object_is_target_and_restored_after_exit(self):
        import types as _types
        sentinel = _types.ModuleType("__main__")
        sentinel.SENTINEL = "boot-placeholder"
        prev_main = sys.modules.get("__main__", None)
        sys.modules["__main__"] = sentinel
        script = self.root / "main_check.py"
        script.write_text(
            "import __main__, json\n"
            "result = 99\n"
            "print('MAIN_AFTER=' + json.dumps({'has_result': hasattr(__main__, 'result'), 'result': getattr(__main__, 'result', None), 'file_ok': str(__main__.__file__).endswith('main_check.py'), 'name_ok': __name__ == '__main__'}))\n",
            encoding="utf-8",
        )
        try:
            session = driver.PdbSession(str(self.root), str(script), capture_output=True)
            self.run_to_exit(session)
            session.thread.join(timeout=5)
            self.assertFalse(session.thread.is_alive(), "目标线程未结束")
            out = session.handle({"action": "output"})["stdout"]
            line = next(l for l in out.splitlines() if l.startswith("MAIN_AFTER="))
            info = json.loads(line[len("MAIN_AFTER="):])
            self.assertEqual(info, {"has_result": True, "result": 99, "file_ok": True, "name_ok": True}, out)
            self.assertIs(sys.modules["__main__"], sentinel, "调试结束后 sys.modules['__main__'] 必须恢复为进入前的对象")
            self.assertEqual(sentinel.SENTINEL, "boot-placeholder")
        finally:
            if prev_main is None:
                sys.modules.pop("__main__", None)
            else:
                sys.modules["__main__"] = prev_main

    def test_symlink_workspace_and_symlink_escape_realpath(self):
        real_ws = self.root / "real-ws"
        real_ws.mkdir()
        target_in = real_ws / "inner.py"
        target_in.write_text("x = 1\n", encoding="utf-8")
        # 1) workspace 本身是软链：拒绝启动会话。
        link_ws = self.root / "link-ws"
        os.symlink(real_ws, link_ws)
        with self.assertRaises(driver.ProtocolError):
            driver.PdbSession(str(link_ws), str(target_in))
        # 2) 工作区内目录软链指向工作区外：realpath 后必须判越界。
        outside_dir = Path(self.temp.name).parent / f"outside-dir-{self.root.name}"
        outside_dir.mkdir(exist_ok=True)
        try:
            (outside_dir / "evil.py").write_text("y = 2\n", encoding="utf-8")
            os.symlink(outside_dir, real_ws / "escape-link")
            session = driver.PdbSession(str(real_ws), str(target_in))
            self.assertFalse(session._in_workspace_name(str(real_ws / "escape-link" / "evil.py")))
            self.assertTrue(session._in_workspace_name(str(target_in)))
            with self.assertRaises(driver.ProtocolError):
                session.handle({"action": "source", "path": str(real_ws / "escape-link" / "evil.py"), "line": 1})
        finally:
            import shutil
            shutil.rmtree(outside_dir, ignore_errors=True)

    def test_output_buffer_is_bounded(self):
        session = driver.PdbSession(str(self.root), str(self.target), capture_output=True)
        for _ in range(2000):
            session.write_output("stdout", "0123456789" * 10)
        out = session.handle({"action": "output"})
        self.assertLessEqual(len(out["stdout"].encode("utf-8")), driver.OUTPUT_BUFFER_BYTES)
        self.assertTrue(out["truncated"])
        self.assertGreater(out["droppedStdoutBytes"], 0)
        self.assertEqual(session.handle({"action": "output"})["stdout"], "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
