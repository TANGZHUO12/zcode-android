#!/usr/bin/env python3
"""内置 Chaquopy Python 的独立受控调试 worker；与普通 python-worker.py 不共享进程/解释器。

关键点：
- 在 zcode_runner.boot 之前加载 pdb/driver.py（boot 后 files/engine 被审计钩子 deny），并且只预加载当前项目桶的共享库；
- 一个进程只承接一个调试会话：start 过一次（哪怕后来 stop 或目标已退出）后拒绝再次 start，新会话必须由新 worker 承接；
- 父进程（:python 宿主）存活监测：每 0.5s 比对 os.getppid()，ppid 改变说明宿主被杀，立即停会话并退出，且 worker 自身清理本 launch 目录；
- 控制面是回环 TCP 桥（角色 python-debug），目标 sys.stdout/sys.stderr 指向会话自己的有界缓冲，
  由 pdb_output（action="output"）拉取，不向桥刷输出事件、不因目标 print 快而积压内存；
- 到桥 socket 的发送有超时，写失败/超时立即 os._exit；桥断开（EOF）立即停会话并 os._exit；
  SIGTERM/SIGINT 立即 os._exit；内存超限/空闲超时用短超时的原始 send 尽力发事件后 finally os._exit。
"""
import atexit
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import stat
import sys
import threading
import time

MEMORY_LIMIT_KB = int(os.environ.get("ZCODE_PY_MEMORY_KB", "1048576"))
IDLE_LIMIT_SECONDS = int(os.environ.get("ZCODE_PDB_IDLE_SECONDS", "1800"))
SEND_TIMEOUT_SECONDS = 5.0
MAX_BRIDGE_MESSAGE_BYTES = 4 * 1024 * 1024


def log(message):
    try:
        os.write(2, f"zcode-python-debug: {message}\n".encode("utf-8", "replace"))
    except Exception:
        pass


def load_driver():
    path = Path(__file__).resolve().parent / "pdb" / "driver.py"
    spec = importlib.util.spec_from_file_location("zcode_controlled_pdb", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 必须在 boot 之前加载（封存后 files/engine 被护栏拒绝读取）。
DRIVER = load_driver()

# 进程加载模块时的初始父进程（:python 宿主）；main 启动时也会再取一次作为监测基准。
INITIAL_PPID = os.getppid()


def remove_nofollow(path):
    """NOFOLLOW（lstat）递归删除：遇软链（含断链与根软链）只 unlink 链接本身，绝不进入软链目标目录。"""
    if not path:
        return
    try:
        st = os.lstat(path)
    except OSError:
        return
    try:
        if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
            try:
                names = os.listdir(path)
            except OSError:
                return
            for name in names:
                remove_nofollow(os.path.join(path, name))
            try:
                os.rmdir(path)
            except OSError:
                pass
        else:
            os.unlink(path)
    except OSError:
        pass


def cleanup_launch_files(config_path, libs_dir, tmp_dir):
    """worker 自身退出时清理本 launch 的配置、共享库软链目录与临时目录（与 PythonHost.watch 幂等并存）。

    带路径成分护栏：libs_dir 必须含独立的 python-debug-libs 路径段、tmp_dir 必须含 python-debug-tmp 路径段，
    配置名必须以 python-debug-config- 开头——即便环境变量被误配，也绝不删全局 ~/.zcode/python-libs 或 App 公共 TMPDIR。
    """
    if config_path and os.path.basename(config_path).startswith("python-debug-config-"):
        remove_nofollow(config_path)
    if libs_dir and "python-debug-libs" in Path(libs_dir).parts:
        remove_nofollow(libs_dir)
    if tmp_dir and "python-debug-tmp" in Path(tmp_dir).parts:
        remove_nofollow(tmp_dir)


_EXIT_CLEANUP_LOCK = threading.Lock()
_EXIT_CLEANUP_CALLBACKS = []
_ATEXIT_REGISTERED = False


def register_launch_cleanup(config_path, libs_dir, tmp_dir):
    global _ATEXIT_REGISTERED
    def _callback():
        cleanup_launch_files(config_path, libs_dir, tmp_dir)
    with _EXIT_CLEANUP_LOCK:
        _EXIT_CLEANUP_CALLBACKS.append(_callback)
        if not _ATEXIT_REGISTERED:
            _ATEXIT_REGISTERED = True
            atexit.register(_run_exit_cleanups)


def _run_exit_cleanups():
    """只执行一次已注册的退出清理；从列表摘除后释放锁再执行文件操作，重入/多次调用安全幂等。"""
    with _EXIT_CLEANUP_LOCK:
        callbacks = list(_EXIT_CLEANUP_CALLBACKS)
        _EXIT_CLEANUP_CALLBACKS.clear()
    for callback in callbacks:
        try:
            callback()
        except Exception:
            pass


def _exit_process(code):
    """所有非信号 os._exit 出口统一走这里：先 NOFOLLOW 清理本 launch 目录，再立即结束整个进程（不等非 daemon 线程）。"""
    try:
        _run_exit_cleanups()
    finally:
        os._exit(code)


def parent_watch_loop(initial_ppid, on_orphan, interval=0.5, exit_fn=_exit_process):
    """每 interval 秒比对真实父进程 PID；宿主 :python 死亡导致 ppid 改变（如被 init/launchd 接管）时立即 stop 并退出。"""
    while True:
        time.sleep(interval)
        try:
            current_ppid = os.getppid()
        except OSError:
            current_ppid = -1
        if current_ppid != initial_ppid:
            log(f"父进程已变化（{initial_ppid} -> {current_ppid}），宿主已退出，回收孤儿调试 worker")
            try:
                on_orphan()
            finally:
                exit_fn(0)
            return


def preload_project_libs(site_roots, libs_dir):
    """只预加载当前项目桶（site_roots 仅含该桶目录）的共享库，并软链到本 worker 专属 libs_dir。"""
    roots = [item for item in (site_roots or []) if isinstance(item, str) and item]
    if not roots or not isinstance(libs_dir, str) or not libs_dir:
        # fail closed：绝不退回 python-worker.py 的全局扫描或全局 ~/.zcode/python-libs。
        raise ValueError("内置调试 worker 缺少当前项目桶 siteRoots 或独立 libs_dir，拒绝预加载共享库")
    path = Path(__file__).resolve().parent / "python-worker.py"
    spec = importlib.util.spec_from_file_location("zcode_python_worker_support", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.preload_project_libs(bucket_roots=roots, libs_dir=libs_dir)


class Bridge:
    def __init__(self, port, token, request_key=""):
        self.port = port
        self.token = token
        self.request_key = request_key
        self.socket = None
        self.lock = threading.Lock()
        self.dead = False

    def connect(self, timeout=10.0):
        deadline = time.time() + timeout
        while True:
            try:
                sock = socket.create_connection(("127.0.0.1", self.port), timeout=min(5.0, timeout))
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                sock.settimeout(SEND_TIMEOUT_SECONDS)
                self.socket = sock
                self.send({"kind": "hello", "role": "python-debug", "token": self.token, "requestKey": self.request_key})
                # hello 成功后立即清掉内存里的 token 与 requestKey 字段：目标代码顺着帧/对象引用也拿不到桥密钥。
                self.token = ""
                self.request_key = ""
                return True
            except OSError as error:
                try:
                    if self.socket:
                        self.socket.close()
                except OSError:
                    pass
                self.socket = None
                if time.time() >= deadline:
                    log(f"连不上桥：{error}")
                    return False
                time.sleep(0.2)

    def try_send_nowait(self, message):
        """看门狗退出前的尽力发送：非阻塞短写，绝不等待锁或网络。"""
        sock = self.socket
        if sock is None:
            return
        try:
            data = (json.dumps(message, ensure_ascii=True, allow_nan=False) + "\n").encode("utf-8")
            sock.setblocking(False)
            sock.send(data)
        except OSError:
            pass

    def send(self, message):
        try:
            data = (json.dumps(message, ensure_ascii=True, allow_nan=False) + "\n").encode("utf-8")
        except (TypeError, ValueError):
            data = b'{"kind":"result","ok":false,"error":{"code":"encode_error","message":"result encode failed"}}\n'
        if len(data) > MAX_BRIDGE_MESSAGE_BYTES:
            data = (json.dumps({
                "kind": "result",
                "id": message.get("id") if isinstance(message, dict) else None,
                "ok": False,
                "error": {"code": "result_too_large", "message": "调试返回超过桥协议上限（已丢弃）"},
            }, ensure_ascii=True) + "\n").encode("utf-8")
        with self.lock:
            if self.dead or self.socket is None:
                return
            try:
                self.socket.sendall(data)
            except OSError:
                self.dead = True
                # 桥不可写/超时：控制器已收不到结果，worker 不能带着无人看的目标继续跑；退出前清理本 launch 目录。
                _exit_process(1)


class DebugWorker:
    def __init__(self, bridge, driver=None, expected_workspace=None):
        self.bridge = bridge
        self.driver = driver or DRIVER
        self.session = None
        self.start_args = None
        self.lock = threading.Lock()
        self.last_active = time.time()
        self.broken = False
        # 不变量：一旦承接过 start（无论后来 stop、目标退出还是 start 半途失败），本解释器不再开新会话。
        self.used = False
        self.expected_workspace = expected_workspace

    def emit(self, event):
        if not isinstance(event, dict):
            return
        kind = event.get("kind")
        payload = {"kind": "event", "event": kind}
        for key, value in event.items():
            if key != "kind":
                payload[key] = value
        self.bridge.send(payload)

    def start(self, args, replay=None):
        if self.broken:
            raise self.driver.ProtocolError("调试 worker 已标记为不可复用（broken），拒绝在同进程开新会话；请让服务端拉起新 worker")
        if self.used:
            # 标记 broken 让 main 在把拒绝原因回给桥之后立即结束进程，杜绝任何桥端残留连接继续复用本进程。
            self.broken = True
            raise self.driver.ProtocolError("该调试 worker 已运行过会话，拒绝在同进程再次 start；请用新 requestKey 拉起新 worker")
        if not isinstance(args, dict):
            raise self.driver.ProtocolError("start 参数必须是对象")
        workspace = args.get("workspace")
        target = args.get("target") or args.get("path")
        program_args = args.get("args") or []
        if not isinstance(workspace, str) or not workspace or not isinstance(target, str) or not isinstance(program_args, list):
            raise self.driver.ProtocolError("start 缺少 workspace / target / args")
        if self.expected_workspace is not None and os.path.realpath(workspace) != os.path.realpath(self.expected_workspace):
            raise self.driver.ProtocolError("start 的 workspace 与该调试 worker 启动时绑定的可信工作区不一致")
        # 先占住 used 再构造会话：即便 PdbSession 构造中途异常，也已经预加载/导入了当前环境，进程不可再用于另一会话。
        self.used = True
        self.stop()
        self.driver.bdb.Breakpoint.clearBreakpoints()
        session = self.driver.PdbSession(workspace, target, program_args, emit=self.emit, capture_output=True)
        self.session = session
        self.start_args = {"workspace": workspace, "target": str(session.target), "args": list(program_args)}
        replay_errors = []
        for point in replay or []:
            if not isinstance(point, dict):
                continue
            try:
                session.handle({"action": "break", "path": point.get("file"), "line": point.get("line")})
            except Exception as error:
                replay_errors.append({"path": point.get("file"), "line": point.get("line"), "error": str(error)[:512]})
        result = session.state_result()
        if replay_errors:
            result["breakpointReplayErrors"] = replay_errors
        return result

    def stop(self):
        with self.lock:
            session = self.session
            self.session = None
        if session is None:
            return {"state": "exited", "alreadyStopped": True}
        result = session.stop_and_join(timeout=2.5)
        thread = session.thread
        if thread is not None and thread.is_alive():
            # 目标线程卡在不可中断的原生调用里：解释器不能再安全复用，发完回复后由外层结束本进程。
            self.broken = True
            result["workerWillExit"] = True
        return result

    def handle(self, args):
        self.last_active = time.time()
        if not isinstance(args, dict):
            raise self.driver.ProtocolError("参数必须是对象")
        action = args.get("action")
        if type(action) is not str:
            raise self.driver.ProtocolError("缺少 action")
        if action == "start":
            return self.start(args)
        if action == "restart":
            raise self.driver.ProtocolError("worker/桥不支持原地 restart；请由服务端关闭会话后重新 start（避免同进程残留）")
        if action == "stop":
            return self.stop()
        with self.lock:
            session = self.session
        if session is None:
            raise self.driver.ProtocolError("还没有调试会话，请先 start")
        return session.handle(args)


def rss_kb():
    try:
        with open("/proc/self/status", "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1])
    except Exception:
        pass
    return None


def main():
    initial_ppid = os.getppid()
    config_path = os.environ.get("ZCODE_PY_CONFIG")
    port = int(os.environ.get("ZCODE_PY_BRIDGE_PORT", "0") or 0)
    token = os.environ.get("ZCODE_PY_BRIDGE_TOKEN", "")
    request_key = os.environ.get("ZCODE_PY_DEBUG_REQUEST_KEY", "")
    libs_dir = os.environ.get("ZCODE_PY_DEBUG_LIBS_DIR", "")
    tmp_dir = os.environ.get("TMPDIR", "")
    # 一拿到本 launch 路径就注册退出清理：后续 boot/preload 早期失败 return 也会经底部 _exit_process 清理。
    register_launch_cleanup(config_path or "", libs_dir or "", tmp_dir or "")
    # worker 环境擦除调试秘密与内部目录参数：在 boot 和目标运行之前就从 os.environ（同时调 libc unsetenv）删除，
    # 目标代码与子进程都读不到调试桥令牌、端口、requestKey。Bridge 握手后也会清掉自身字段。
    for secret_key in ("ZCODE_PY_BRIDGE_TOKEN", "ZCODE_PY_BRIDGE_PORT", "ZCODE_PY_DEBUG_REQUEST_KEY", "ZCODE_PY_DEBUG_LIBS_DIR"):
        os.environ.pop(secret_key, None)
    if not config_path or not port or not token or not request_key:
        log("缺配置：ZCODE_PY_CONFIG / ZCODE_PY_BRIDGE_PORT / ZCODE_PY_BRIDGE_TOKEN / ZCODE_PY_DEBUG_REQUEST_KEY")
        return 2
    signal.signal(signal.SIGTERM, lambda *_args: os._exit(0))
    signal.signal(signal.SIGINT, lambda *_args: os._exit(0))
    with open(config_path, "r", encoding="utf-8") as handle:
        config_json = handle.read()
    try:
        boot_config = json.loads(config_json)
    except ValueError:
        log("ZCODE_PY_CONFIG 不是合法 JSON")
        return 2
    site_roots = boot_config.get("siteRoots") if isinstance(boot_config.get("siteRoots"), list) else []
    expected_workspace = boot_config.get("debugWorkspace")
    if boot_config.get("siteRootsAreBuckets") is not True or not expected_workspace or not libs_dir:
        log("调试配置未限定当前项目桶（siteRootsAreBuckets / debugWorkspace / libs_dir），拒绝启动")
        return 2
    import zcode_runner
    try:
        preload_project_libs(site_roots, libs_dir)
    except Exception as error:
        log(f"按项目预加载共享库失败，拒绝退回全局预加载：{type(error).__name__}: {error}")
        return 2
    zcode_runner.boot(config_json)

    # 把进程真实 fd0 也指到 /dev/null：即便目标绕过 sys.stdin 读 os.read(0)，也读不到控制数据。
    try:
        devnull_fd = os.open(os.devnull, os.O_RDONLY)
        try:
            os.dup2(devnull_fd, 0)
        finally:
            if devnull_fd != 0:
                os.close(devnull_fd)
    except OSError:
        pass

    bridge = Bridge(port, token, request_key)
    if not bridge.connect():
        return 3
    worker = DebugWorker(bridge, DRIVER, expected_workspace=expected_workspace)

    def on_orphan():
        try:
            worker.stop()
        except Exception:
            pass

    # 父进程存活监测独立于桥连接与内存看门狗：:python 宿主被系统杀掉时桥 socket 可能还来不及关/卡在目标执行，
    # 本监测线程按真实 ppid 变化在 0.5s 周期内识别孤儿，停会话、NOFOLLOW 清理本 launch 目录并结束进程。
    threading.Thread(
        target=parent_watch_loop, args=(initial_ppid, on_orphan), kwargs={"interval": 0.5},
        name="zcode-python-debug-ppid-watchdog", daemon=True,
    ).start()

    def watchdog():
        while True:
            time.sleep(0.5)
            used = rss_kb()
            if used is not None and used > MEMORY_LIMIT_KB:
                try:
                    bridge.try_send_nowait({"kind": "event", "event": "memoryLimit", "rssKb": used})
                finally:
                    _exit_process(0)
            if time.time() - worker.last_active > IDLE_LIMIT_SECONDS:
                try:
                    bridge.try_send_nowait({"kind": "event", "event": "idleTimeout"})
                finally:
                    _exit_process(0)

    threading.Thread(target=watchdog, name="zcode-python-debug-watchdog", daemon=True).start()
    buffer = bytearray()
    try:
        while True:
            try:
                chunk = bridge.socket.recv(65536)
            except TimeoutError:
                continue
            except OSError:
                return 0
            if not chunk:
                log("桥断开，结束调试 worker")
                return 0
            buffer.extend(chunk)
            while True:
                newline = buffer.find(b"\n")
                if newline < 0:
                    # 协议行上限保护：异常大输入直接断开本 worker，不在内存里无限攒。
                    if len(buffer) > 16 * 1024 * 1024:
                        return 0
                    break
                line = bytes(buffer[:newline])
                del buffer[:newline + 1]
                if not line.strip():
                    continue
                try:
                    message = json.loads(line.decode("utf-8", "strict"))
                except ValueError:
                    continue
                if not isinstance(message, dict) or message.get("kind") != "cmd":
                    continue
                # worker 侧兜底：只处理 pdb_debug 工具命令，绝不执行 python_run。
                if message.get("tool") != "pdb_debug":
                    bridge.send({"kind": "result", "id": message.get("id"), "ok": False, "error": {"code": "tool_not_allowed", "message": "debug worker only accepts pdb_debug"}})
                    continue
                request_id = message.get("id")
                args = message.get("args") if isinstance(message.get("args"), dict) else {}
                try:
                    result = worker.handle(args)
                    bridge.send({"kind": "result", "id": request_id, "ok": True, "result": result})
                except BaseException as error:
                    code = "protocol_error" if isinstance(error, DRIVER.ProtocolError) else "debug_error"
                    bridge.send({"kind": "result", "id": request_id, "ok": False, "error": {"code": code, "message": str(error)[:2048]}})
                if worker.broken:
                    log("目标线程未在时限内退出（或 worker 已 broken），结束调试 worker 进程以保证干净环境")
                    return 0
            if bridge.dead:
                return 0
    finally:
        # 无论桥断开还是 worker 损坏，退出前停掉目标会话（短等）、NOFOLLOW 清理本 launch 目录并立即结束进程。
        # 必须 os._exit（在 _exit_process 末尾）：目标代码可能起过非 daemon 线程，普通解释器退出会等它们而把 worker 卡成孤儿。
        try:
            worker.stop()
        finally:
            _exit_process(0)


if __name__ == "__main__":
    code = main()
    _exit_process(code if type(code) is int else 0)
