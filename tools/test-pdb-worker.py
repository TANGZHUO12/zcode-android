#!/usr/bin/env python3
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "engine" / "python-debug-worker.py"
spec = importlib.util.spec_from_file_location("zcode_python_debug_worker", MODULE_PATH)
worker_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker_module)


class FakeBridge:
    def __init__(self):
        self.messages = []
        self.cursor = 0

    def send(self, message):
        self.messages.append(json.loads(json.dumps(message)))

    def wait_event(self, kind, timeout=5):
        deadline = time.time() + timeout
        while time.time() < deadline:
            while self.cursor < len(self.messages):
                message = self.messages[self.cursor]
                self.cursor += 1
                if message.get("kind") == kind or message.get("event") == kind:
                    return message
            time.sleep(0.01)
        raise AssertionError(f"等待事件 {kind} 超时：{self.messages}")


class BuiltinWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name).resolve()
        self.root = root
        self.target = root / "demo.py"
        self.target.write_text(
            "def calc():\n    local = 7\n    return local + 1\nresult = calc()\nprint('val', result)\n",
            encoding="utf-8",
        )
        self.workspace = str(root)
        self.bridge = FakeBridge()
        self.worker = worker_module.DebugWorker(self.bridge)

    def tearDown(self):
        self.worker.stop()
        self.temp.cleanup()

    def start(self):
        return self.worker.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})

    def test_worker_drives_same_core_and_pulls_bounded_output(self):
        self.assertEqual(self.start()["state"], "ready")
        point = self.worker.handle({"action": "break", "path": str(self.target), "line": 2})
        self.assertEqual(point["line"], 2)
        self.worker.handle({"action": "continue"})
        stopped = self.bridge.wait_event("stopped")
        self.assertEqual(stopped["line"], 1)
        self.worker.handle({"action": "continue"})
        stopped = self.bridge.wait_event("stopped")
        self.assertEqual(stopped["line"], 2)
        self.worker.handle({"action": "next"})
        self.bridge.wait_event("stopped")
        self.assertEqual(self.worker.handle({"action": "print", "expression": "local"})["value"], 7)
        self.worker.handle({"action": "continue"})
        self.bridge.wait_event("exited")
        out = self.worker.handle({"action": "output"})
        self.assertIn("val 8", out["stdout"])
        # pull 模型：目标 print 不产生推式 output 事件刷桥。
        self.assertEqual([m for m in self.bridge.messages if m.get("event") == "output"], [])
        self.assertEqual(self.worker.handle({"action": "output"})["stdout"], "")
        self.worker.handle({"action": "stop"})
        self.assertIsNone(self.worker.session)

    def test_restart_is_rejected_in_worker_no_inplace_reuse(self):
        self.start()
        self.worker.handle({"action": "break", "path": str(self.target), "line": 2})
        with self.assertRaises(worker_module.DRIVER.ProtocolError):
            self.worker.handle({"action": "restart"})
        # 原地 restart 被拒后旧会话仍完整可控，不会被半途拆掉。
        self.assertIsNotNone(self.worker.session)
        self.assertEqual(self.worker.handle({"action": "state"})["state"], "ready")

    def test_broken_worker_refuses_start_and_stop_allows_clean_stop(self):
        self.start()
        self.worker.broken = True
        with self.assertRaises(worker_module.DRIVER.ProtocolError):
            self.start()
        # 全新未 broken 的 worker 仍可正常 start；broken 标记拒绝复用是 P2 防残留要求。
        self.worker.broken = False
        other = worker_module.DebugWorker(self.bridge)
        try:
            other.broken = True
            with self.assertRaises(worker_module.DRIVER.ProtocolError):
                other.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})
        finally:
            other.stop()

    def test_bridge_flood_produces_zero_output_events_and_bounded_session_buffer(self):
        script = self.root / "flood.py"
        script.write_text("for _ in range(4000):\n    print('x' * 40)\n", encoding="utf-8")
        self.worker.handle({"action": "start", "workspace": self.workspace, "target": str(script), "args": []})
        deadline = time.time() + 15
        while time.time() < deadline:
            st = self.worker.handle({"action": "state"})
            if st["state"] == "exited":
                break
            if st["state"] in ("ready", "stopped"):
                self.worker.handle({"action": "continue"})
            time.sleep(0.02)
        out = self.worker.handle({"action": "output"})
        self.assertLessEqual(len(out["stdout"].encode("utf-8")), worker_module.DRIVER.OUTPUT_BUFFER_BYTES)
        self.assertTrue(out["truncated"])
        self.assertEqual([m for m in self.bridge.messages if m.get("event") == "output"], [])

    def test_local_variable_keys_consistent_with_underscore_rule(self):
        script = self.root / "underscore.py"
        script.write_text("_hidden = 1\nvisible = 2\nsum_val = visible + 1\n", encoding="utf-8")
        self.worker.handle({"action": "start", "workspace": self.workspace, "target": str(script), "args": []})
        self.worker.handle({"action": "break", "path": str(script), "line": 3})
        self.worker.handle({"action": "continue"})
        self.bridge.wait_event("stopped")
        self.worker.handle({"action": "continue"})
        self.bridge.wait_event("stopped")
        locals_map = self.worker.handle({"action": "locals"})
        self.assertIn("visible", locals_map)
        self.assertNotIn("_hidden", locals_map)

    def test_worker_never_reuses_interpreter_after_clean_stop_or_target_exit(self):
        # stop 后旧 worker 干净退出也不能原地再 start：used 不变，拒绝并标 broken 促外层进程退出。
        first_bridge = FakeBridge()
        first = worker_module.DebugWorker(first_bridge, expected_workspace=self.workspace)
        try:
            self.assertEqual(first.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})["state"], "ready")
            first.handle({"action": "stop"})
            self.assertIsNone(first.session)
            with self.assertRaises(worker_module.DRIVER.ProtocolError):
                first.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})
            self.assertTrue(first.broken)
            self.assertIsNone(first.session)
        finally:
            first.stop()

        # 目标自然退出（没调 stop）后同样不能复用旧解释器。
        second = worker_module.DebugWorker(self.bridge, expected_workspace=self.workspace)
        try:
            second.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})
            for _ in range(20):
                state = second.handle({"action": "state"})["state"]
                if state == "exited":
                    break
                if state in ("ready", "stopped"):
                    second.handle({"action": "continue"})
                time.sleep(0.01)
            self.assertEqual(second.handle({"action": "state"})["state"], "exited")
            with self.assertRaises(worker_module.DRIVER.ProtocolError):
                second.start({"workspace": self.workspace, "target": str(self.target), "args": []})
            self.assertTrue(second.broken)
        finally:
            second.stop()

        # 新 DebugWorker（新进程等价物）不受旧 worker 的 used/broken 影响，可正常 start。
        fresh_bridge = FakeBridge()
        fresh = worker_module.DebugWorker(fresh_bridge, expected_workspace=self.workspace)
        try:
            self.assertEqual(fresh.handle({"action": "start", "workspace": self.workspace, "target": str(self.target), "args": []})["state"], "ready")
        finally:
            fresh.stop()

    def test_worker_binds_expected_workspace_and_bridge_erases_token_and_request_key(self):
        import socket
        import threading

        other_dir = self.root / "other-ws"
        other_dir.mkdir()
        other_target = other_dir / "other.py"
        other_target.write_text("x = 1\n", encoding="utf-8")
        bound = worker_module.DebugWorker(self.bridge, expected_workspace=self.workspace)
        try:
            with self.assertRaises(worker_module.DRIVER.ProtocolError):
                bound.handle({"action": "start", "workspace": str(other_dir), "target": str(other_target), "args": []})
            # 工作区不匹配在任何目标代码执行前拒绝；不会错用工作区 A 的项目桶去跑工作区 B。
            self.assertIsNone(bound.session)
        finally:
            bound.stop()

        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        received = []

        def accept_once():
            conn, _ = server.accept()
            try:
                data = b""
                while not data.endswith(b"\n"):
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    data += chunk
                received.append(json.loads(data.decode("utf-8")))
            finally:
                conn.close()

        thread = threading.Thread(target=accept_once, daemon=True)
        thread.start()
        bridge = worker_module.Bridge(port, "debug-worker-secret-token", "one-time-request-key-0123456789")
        try:
            self.assertTrue(bridge.connect(timeout=3.0))
            thread.join(timeout=3.0)
            self.assertEqual(len(received), 1)
            self.assertEqual(received[0]["token"], "debug-worker-secret-token")
            self.assertEqual(received[0]["requestKey"], "one-time-request-key-0123456789")
            self.assertEqual(bridge.token, "", "握手后 Bridge.token 必须擦除")
            self.assertEqual(bridge.request_key, "", "握手后 Bridge.request_key 必须擦除")
        finally:
            if bridge.socket:
                bridge.socket.close()
            server.close()

        # 调试 worker 预加载包装函数 fail closed：缺桶根或独立 libs_dir 绝不退回全局扫描。
        with self.assertRaises(ValueError):
            worker_module.preload_project_libs([], str(self.root / "libs"))
        with self.assertRaises(ValueError):
            worker_module.preload_project_libs([self.workspace], "")

    def _make_launch_fixture(self, tag="L1"):
        home = self.root / f"home-{tag}"
        bucket = home / ".zcode" / "projects" / "0123456789abcdef"
        libs = bucket / "python-debug-libs" / f"launch-{tag}"
        tmp = bucket / "python-debug-tmp" / f"launch-{tag}"
        libs.mkdir(parents=True)
        tmp.mkdir(parents=True)
        cfg = self.root / f"run-{tag}" / f"python-debug-config-{tag}.json"
        cfg.parent.mkdir(parents=True, exist_ok=True)
        cfg.write_text("{}", encoding="utf-8")

        so_file = bucket / "deps" / "py-data" / "site-packages" / "chaquopy" / "lib" / "libreal.so"
        so_file.parent.mkdir(parents=True, exist_ok=True)
        so_file.write_bytes(b"project-so-" + tag.encode())
        src_file = self.root / f"src-{tag}.py"
        src_file.write_text(f"print('src-{tag}')\n", encoding="utf-8")
        before_so = so_file.read_bytes()
        before_src = src_file.read_bytes()

        (libs / "libreal.so").symlink_to(so_file)
        (tmp / "scratch.txt").write_text("tmp-data", encoding="utf-8")
        (tmp / "link-src.py").symlink_to(src_file)
        (tmp / "link-so.so").symlink_to(so_file)
        # 同桶另一 launch 目录不能被误删。
        sibling_tmp = bucket / "python-debug-tmp" / f"launch-other-{tag}"
        sibling_tmp.mkdir(parents=True)
        (sibling_tmp / "keep.txt").write_text("keep", encoding="utf-8")
        return {
            "home": home, "bucket": bucket, "libs": libs, "tmp": tmp, "cfg": cfg,
            "so": so_file, "src": src_file, "before_so": before_so, "before_src": before_src,
            "sibling": sibling_tmp,
        }

    def test_nofollow_cleanup_launch_files_and_shared_dir_guards(self):
        f = self._make_launch_fixture("clean")
        worker_module.cleanup_launch_files(str(f["cfg"]), str(f["libs"]), str(f["tmp"]))
        self.assertFalse(f["libs"].exists(), "本 launch libs 目录应被清理")
        self.assertFalse(f["tmp"].exists(), "本 launch tmp 目录应被清理")
        self.assertFalse(f["cfg"].exists(), "本 launch 配置文件应被清理")
        self.assertEqual(f["so"].read_bytes(), f["before_so"], "清理不能伤到项目 .so")
        self.assertEqual(f["src"].read_bytes(), f["before_src"], "清理不能伤到源码")
        self.assertTrue((f["sibling"] / "keep.txt").is_file(), "其它 launch 目录不动")

        # libs 根路径本身是软链：只删软链本身。
        f2 = self._make_launch_fixture("rootlink")
        # 目录软链根情形单独建干净路径：
        real_dep_dir = f2["bucket"] / "deps" / "py-data" / "site-packages"
        link_root = f2["bucket"] / "python-debug-libs" / "launch-rootlink-only"
        link_root.symlink_to(real_dep_dir)
        worker_module.cleanup_launch_files("", str(link_root), "")
        self.assertFalse(link_root.is_symlink(), "根软链本身应被删除")
        self.assertTrue(real_dep_dir.is_dir(), "根软链目标目录不得被删")
        self.assertEqual(f2["so"].read_bytes(), f2["before_so"])

        # 路径护栏：即便误把全局 python-libs、公共 cache tmp、普通 worker 配置传进来也绝不删。
        global_libs = f2["home"] / ".zcode" / "python-libs"
        global_libs.mkdir(parents=True)
        (global_libs / "libnormal.so").write_text("normal", encoding="utf-8")
        public_tmp = f2["home"].parent / "cache" / "tmp"
        public_tmp.mkdir(parents=True)
        (public_tmp / "normal.tmp").write_text("normal", encoding="utf-8")
        normal_cfg = self.root / "python-config.json"
        normal_cfg.write_text("{}", encoding="utf-8")
        worker_module.cleanup_launch_files(str(normal_cfg), str(global_libs), str(public_tmp))
        self.assertTrue((global_libs / "libnormal.so").is_file(), "全局 python-libs 绝不能被清理")
        self.assertTrue((public_tmp / "normal.tmp").is_file(), "公共 TMPDIR 绝不能被清理")
        self.assertTrue(normal_cfg.is_file(), "普通 worker 配置文件绝不能被清理")

    def test_normal_worker_has_no_parent_orphan_monitor(self):
        # 普通 python_run worker 明确不加 ppid 孤儿监测或 launch 清理行为。
        worker_path = MODULE_PATH.parent / "python-worker.py"
        spec_n = importlib.util.spec_from_file_location("zc_normal_worker_no_ppid", worker_path)
        normal_mod = importlib.util.module_from_spec(spec_n)
        spec_n.loader.exec_module(normal_mod)
        self.assertFalse(hasattr(normal_mod, "parent_watch_loop"))
        self.assertFalse(hasattr(normal_mod, "register_launch_cleanup"))
        self.assertNotIn("getppid", worker_path.read_text(encoding="utf-8"))

    def test_parent_watch_loop_unit_stop_before_exit_and_loop_return(self):
        events = []
        orig_getppid = os.getppid
        state = {"calls": 0}

        def fake_getppid():
            state["calls"] += 1
            # 前两次与 initial 相同，第三次改变。
            return orig_getppid() if state["calls"] <= 2 else orig_getppid() + 777

        orig_fn = worker_module.os.getppid
        worker_module.os.getppid = fake_getppid
        try:
            worker_module.parent_watch_loop(
                orig_getppid(),
                lambda: events.append("stop"),
                interval=0.01,
                exit_fn=lambda code: events.append(f"exit:{code}"),
            )
        finally:
            worker_module.os.getppid = orig_fn
        self.assertEqual(events, ["stop", "exit:0"], "父进程变化后必须先 stop 再退出一次并结束监测循环")
        self.assertEqual(state["calls"], 3, f"fake getppid 调用次数：{state}")

    def test_subprocess_ppid_change_exits_and_cleans_own_launch_nofollow(self):
        import os
        import subprocess

        f = self._make_launch_fixture("sub-ppid")
        proof_file = self.root / "orphan-stop-proof.txt"
        worker_path = str(MODULE_PATH)
        child_code = (
            "import importlib.util, json, os, sys\n"
            f"spec = importlib.util.spec_from_file_location('zc_dbg_worker_child', {worker_path!r})\n"
            "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n"
            f"cfg, libs, tmp, proof = json.loads(sys.argv[1])\n"
            "m.register_launch_cleanup(cfg, libs, tmp)\n"
            "initial = os.getppid()\n"
            "orig = os.getppid\n"
            "st = {'n': 0}\n"
            "def fake_ppid():\n"
            "    st['n'] += 1\n"
            "    return orig() if st['n'] <= 2 else orig() + 4242\n"
            "m.os.getppid = fake_ppid\n"
            "def on_orphan():\n"
            "    open(proof, 'w').write('stopped-by-orphan-watch')\n"
            # 默认 exit_fn 为 worker 的 _exit_process：内部执行已注册 NOFOLLOW 清理后真实 os._exit(0)。
            "m.parent_watch_loop(initial, on_orphan, interval=0.02)\n"
        )
        done = subprocess.run(
            [os.sys.executable, "-I", "-B", "-c", child_code, json.dumps([str(f["cfg"]), str(f["libs"]), str(f["tmp"]), str(proof_file)])],
            capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(done.returncode, 0, f"子进程应以 0 正常 _exit：stdout={done.stdout} stderr={done.stderr}")
        self.assertEqual(proof_file.read_text(encoding="utf-8"), "stopped-by-orphan-watch", "退出前必须先执行停会话回调")
        self.assertFalse(f["libs"].exists())
        self.assertFalse(f["tmp"].exists())
        self.assertFalse(f["cfg"].exists())
        self.assertEqual(f["so"].read_bytes(), f["before_so"])
        self.assertEqual(f["src"].read_bytes(), f["before_src"])

    def test_real_parent_process_death_reparents_orphan_and_cleans_launch(self):
        import os
        import selectors
        import subprocess
        import time

        f = self._make_launch_fixture("real-parent")
        proof_file = self.root / "real-orphan-stopped.txt"
        worker_path = str(MODULE_PATH)
        launcher_code = (
            "import json, subprocess, sys, time\n"
            "cfg = json.loads(sys.argv[1])\n"
            "p = subprocess.Popen([sys.executable, '-I', '-B', '-c', cfg['childCode'], cfg['workerPath'], cfg['cfg'], cfg['libs'], cfg['tmp'], cfg['proof']])\n"
            "sys.stdout.write(str(p.pid) + '\\n'); sys.stdout.flush()\n"
            "time.sleep(60)\n"
        )
        child_loop_code = (
            "import importlib.util, os, sys, threading, time\n"
            "spec = importlib.util.spec_from_file_location('zc_dbg_worker_orphan', sys.argv[1])\n"
            "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n"
            "cfg, libs, tmp, proof = sys.argv[2:6]\n"
            "m.register_launch_cleanup(cfg, libs, tmp)\n"
            "def on_orphan():\n"
            "    open(proof, 'w').write('orphan-stopped')\n"
            "t = threading.Thread(target=m.parent_watch_loop, args=(os.getppid(), on_orphan), kwargs={'interval': 0.05}, daemon=True)\n"
            "t.start()\n"
            "time.sleep(60)\n"
        )
        payload = json.dumps({
            "childCode": child_loop_code, "workerPath": worker_path,
            "cfg": str(f["cfg"]), "libs": str(f["libs"]), "tmp": str(f["tmp"]), "proof": str(proof_file),
        })
        parent_proc = subprocess.Popen(
            [os.sys.executable, "-I", "-B", "-c", launcher_code, payload],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        orphan_pid = None
        try:
            sel = selectors.DefaultSelector()
            sel.register(parent_proc.stdout, selectors.EVENT_READ)
            ready = sel.select(timeout=10)
            sel.close()
            self.assertTrue(ready, "中间宿主进程未按时报告调试子进程 PID")
            orphan_pid = int(parent_proc.stdout.readline().strip())
            self.assertTrue(f["libs"].is_dir() and f["tmp"].is_dir())
            time.sleep(0.3)
            # 宿主还活着时：监测器不得误判、不得提前清目录或杀 worker。
            os.kill(orphan_pid, 0)
            self.assertTrue(f["tmp"].is_dir(), "宿主存活期间临时目录不得被误清")

            # 模拟 :python 宿主被系统杀掉：真实父子关系断裂，子进程 ppid 改变。
            parent_proc.kill()
            parent_proc.wait(timeout=5)

            deadline = time.time() + 8
            cleaned = False
            while time.time() < deadline:
                if proof_file.is_file() and not f["libs"].exists() and not f["tmp"].exists() and not f["cfg"].exists():
                    cleaned = True
                    break
                time.sleep(0.05)
            self.assertTrue(cleaned, "真实父进程死亡后孤儿 worker 必须自行 stop、NOFOLLOW 清理 launch 目录并退出")

            # 确认孤儿进程已不再作为运行中进程存活（已退出或已被新父进程收为 zombie）。
            gone_deadline = time.time() + 4
            exited = False
            while time.time() < gone_deadline:
                ps = subprocess.run(["ps", "-o", "stat=", "-p", str(orphan_pid)], capture_output=True, text=True)
                stat_text = ps.stdout.strip()
                if not stat_text or stat_text.startswith("Z"):
                    exited = True
                    break
                time.sleep(0.05)
            self.assertTrue(exited, f"孤儿 worker pid={orphan_pid} 在父进程死后仍在运行")
            self.assertEqual(f["so"].read_bytes(), f["before_so"], "孤儿自清理不得伤项目 .so")
            self.assertEqual(f["src"].read_bytes(), f["before_src"], "孤儿自清理不得伤项目源码")
            self.assertTrue((f["sibling"] / "keep.txt").is_file(), "孤儿自清理只动自己 launch 目录")
        finally:
            if parent_proc.poll() is None:
                try:
                    parent_proc.kill()
                    parent_proc.wait(timeout=3)
                except Exception:
                    pass
            if orphan_pid:
                try:
                    os.kill(orphan_pid, 9)
                except OSError:
                    pass


if __name__ == "__main__":
    unittest.main(verbosity=2)
