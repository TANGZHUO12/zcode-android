#!/usr/bin/env python3
"""Python 进程的入口脚本（1.6.4 起）。

这个脚本由安装库目录里的启动器（`libzcpython.so`）执行，执行时环境里带着 `LD_PRELOAD=libzcguard.so`——
原生护栏排在 libpython 和所有扩展前面，Python 里带 C 代码的库（SQLite、ssl、以后的 lxml）读写文件也按真实路径拦。
原来是 App 在自己进程里用 JNI 起解释器，护栏只能在解释器之后加载，拦不到那些库（2026-12-11 实测）。

它做三件事，和原来的 PythonHost（Kotlin）一一对应：
  1. 调 `zcode_runner.boot(配置)` 封存解释器、装上 Python 那一层的审计钩子（配置由 App 写成一个 JSON 文件，路径在环境变量里）；
  2. 连上引擎里的 Python 桥（一行一个 JSON），以 `python` 的身份报到；
  3. 一条一条收命令：执行、回结果。超时或内存超限时先把结果发回去，再结束自己——跑飞的线程停不下来，只能整个进程重来，
     App 那边会再起一个（和原来杀 :python 进程的做法一样，只是现在杀的是子进程）。

环境变量（都由 App 设好）：
  ZCODE_PY_CONFIG      boot 配置的 JSON 文件路径
  ZCODE_PY_BRIDGE_PORT / ZCODE_PY_BRIDGE_TOKEN   引擎里的 Python 桥
  ZCODE_PY_MEMORY_KB   常驻内存上限（KB）
  ZCODE_PY_TIMEOUT_MS / ZCODE_PY_MAX_TIMEOUT_MS  默认和最长执行时间
"""
import json
import os
import socket
import sys
import threading
import time

DEFAULT_TIMEOUT_MS = int(os.environ.get("ZCODE_PY_TIMEOUT_MS", "60000"))
MAX_TIMEOUT_MS = int(os.environ.get("ZCODE_PY_MAX_TIMEOUT_MS", "300000"))
MEMORY_LIMIT_KB = int(os.environ.get("ZCODE_PY_MEMORY_KB", "1048576"))


def log(message):
    # 直接写文件描述符 2：boot 会把 sys.stderr 换掉，之后用 sys.stderr 写就看不见了。
    try:
        os.write(2, f"zcode-python-worker: {message}\n".encode("utf-8", "replace"))
    except Exception:
        pass


class Bridge:
    """到引擎里那条桥的连接。写要加锁：超时和内存看门狗在别的线程上写。"""

    def __init__(self, port, token):
        self.port = port
        self.token = token
        self.socket = None
        self.lock = threading.Lock()

    def connect(self, timeout=10.0):
        deadline = time.time() + timeout
        while True:
            try:
                self.socket = socket.create_connection(("127.0.0.1", self.port), timeout=min(5.0, timeout))
                # 连上之后取消超时：这个超时只在连接阶段有用，留着会让 recv 每 5 秒就超时、进程跟着退出。
                self.socket.settimeout(None)
                self.socket.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                tok = self.token
                self.send({"kind": "hello", "role": "python", "token": tok})
                tok = ""
                self.token = ""
                return True
            except OSError as error:
                if time.time() >= deadline:
                    log(f"连不上桥（127.0.0.1:{self.port}）：{error}")
                    return False
                time.sleep(0.2)

    def send(self, message):
        line = (json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8")
        with self.lock:
            if not self.socket:
                return
            try:
                self.socket.sendall(line)
            except OSError:
                pass



def rss_kb(status_path="/proc/self/status"):
    """这个进程现在的常驻内存（KB）。读不到返回 None：「不知道」不能当成 0——看门狗只认「读到了、而且超过上限」。

    1.6.8 及之前读不到返回 0，被当成「超过上限」：正在跑的脚本 0.5 秒内就被结束，还告诉模型「内存超限」。
    触发面很窄（/proc/self/status 读失败才会，比如脚本把文件描述符耗光了），但一旦中招，模型会据此以为要省内存、改写脚本。
    """
    try:
        with open(status_path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1])
    except Exception:
        pass
    return None


def exceeds_memory_limit(used_kb, limit_kb):
    """看门狗的判定：读到了内存数、而且确实超过上限，才算超限。读不到（None）不算——和 cli_run 的看门狗、
    45% 内存预算同一个口径（读不到不拦）。"""
    return used_kb is not None and used_kb > limit_kb


def preload_project_libs(bucket_roots=None, libs_dir=None):
    """以 RTLD_GLOBAL 预加载项目包 chaquopy/lib 下的共享库并建立供动态加载器按名查找的软链目录。

    不传参数（普通 python_run 路径）：保持原行为——扫 <HOME>/.zcode/projects/*/deps/*/site-packages/chaquopy/lib/*.so，
    软链放进全局 <HOME>/.zcode/python-libs。
    传入 bucket_roots + libs_dir（仅内置 PDB 调试 worker）：只扫给出的当前项目桶目录，不枚举上层 projects 根，
    桶内软链若解析到桶外也跳过；软链写进该 worker 专属的 libs_dir，绝不碰全局 python-libs 或其它会话目录。
    """
    import ctypes
    import glob
    if bucket_roots is None:
        pattern = os.path.join(os.environ.get("HOME", ""), ".zcode", "projects", "*", "deps", "*", "site-packages", "chaquopy", "lib", "*.so")
        pending = sorted(glob.glob(pattern))
        target_libs_dir = libs_dir or os.path.join(os.environ.get("HOME", ""), ".zcode", "python-libs")
    else:
        roots = sorted({os.path.realpath(root) for root in bucket_roots if isinstance(root, str) and root})
        if not roots or not libs_dir:
            raise ValueError("按项目隔离预加载共享库必须同时提供项目桶目录与独立 libs_dir")
        target_libs_dir = libs_dir
        selected = set()
        for root in roots:
            pattern = os.path.join(root, "deps", "*", "site-packages", "chaquopy", "lib", "*.so")
            for path in glob.glob(pattern):
                resolved = os.path.realpath(path)
                # 项目包目录里的符号链接不能借道把别的项目桶（或桶外）的 .so 带进来。
                if resolved != root and not resolved.startswith(root + os.sep):
                    continue
                selected.add(path)
        pending = sorted(selected)
    # 先把库链接到动态加载器搜索目录（LD_LIBRARY_PATH 里有它）：扩展模块按名字 NEEDED 这些库时去那里找。
    if bucket_roots is not None and os.path.islink(target_libs_dir):
        raise OSError(f"调试 worker 独立 libs_dir 不能是符号链接：{target_libs_dir}")
    os.makedirs(target_libs_dir, exist_ok=True)
    if bucket_roots is not None and (os.path.islink(target_libs_dir) or not os.path.isdir(target_libs_dir)):
        raise OSError(f"调试 worker 独立 libs_dir 不是真实目录：{target_libs_dir}")
    for path in pending:
        link = os.path.join(target_libs_dir, os.path.basename(path))
        try:
            exists = os.path.lexists(link) if bucket_roots is not None else os.path.exists(link)
            if not exists:
                os.symlink(path, link)
        except OSError:
            pass
    loaded = []
    # 库之间有依赖（libexslt 依赖 libxslt）：按字母序一次加载会失败，多转几轮，直到都装上或者一轮没有任何进展。
    for _ in range(len(pending) + 1):
        failed = []
        for path in pending:
            try:
                ctypes.CDLL(path, mode=ctypes.RTLD_GLOBAL)
                loaded.append(os.path.basename(path))
            except OSError:
                failed.append(path)
        if not failed or len(failed) == len(pending):
            break
        pending = failed
    if loaded:
        log(f"预加载项目包共享库 {len(loaded)} 个：{', '.join(loaded[:8])}")


def main():
    config_path = os.environ.get("ZCODE_PY_CONFIG")
    port = int(os.environ.get("ZCODE_PY_BRIDGE_PORT", "0") or 0)
    token = os.environ.get("ZCODE_PY_BRIDGE_TOKEN", "")
    # 普通 python_run 的用户脚本同样不该从环境变量读到桥令牌：读完立即从进程环境擦除（不改任何 python_run 行为）。
    os.environ.pop("ZCODE_PY_BRIDGE_TOKEN", None)
    os.environ.pop("ZCODE_PY_BRIDGE_PORT", None)
    if not config_path or not port or not token:
        log("缺配置：ZCODE_PY_CONFIG / ZCODE_PY_BRIDGE_PORT / ZCODE_PY_BRIDGE_TOKEN")
        return 2
    log(f"读取配置 {config_path}")
    with open(config_path, "r", encoding="utf-8") as handle:
        config_json = handle.read()
    log("导入 zcode_runner")
    import zcode_runner
    # 项目级包自带的共享库要在封存之前以全局可见的方式加载好：lxml 的 libxml2 / libxslt 在项目包里，
    # 而封存之后 ctypes 就不能用了（封存只替换引用，已经加载进进程的库不受影响）。
    preload_project_libs()
    began = time.time()
    try:
        report = zcode_runner.boot(config_json)
    except BaseException as error:
        # boot 会把 sys.stderr 换成自己的缓冲，之后的 traceback 看不见，所以这里直接写文件描述符。
        log(f"boot 失败 {type(error).__name__}: {error}")
        raise
    log(f"boot 完成，{int((time.time() - began) * 1000)} ms：{report[:400]}")

    bridge = Bridge(port, token)
    if not bridge.connect():
        return 3

    state = {"id": None, "running": False}
    state_lock = threading.Lock()

    def finish_with(message):
        """先把结果发回去，再结束自己（超时 / 内存超限）。"""
        bridge.send(message)
        time.sleep(0.05)
        os._exit(0)

    def watchdog():
        while True:
            time.sleep(0.5)
            with state_lock:
                busy = state["running"]
                request_id = state["id"]
            if not busy or request_id is None:
                continue
            used = rss_kb()
            if not exceeds_memory_limit(used, MEMORY_LIMIT_KB):
                continue
            log(f"内存超过上限（{used // 1024} MB > {MEMORY_LIMIT_KB // 1024} MB），结束进程")
            finish_with({
                "kind": "result", "id": request_id, "ok": True,
                "result": {"memoryLimit": True, "rssKb": used, "message": "脚本占用的内存超过了上限"},
            })

    threading.Thread(target=watchdog, name="zcode-python-watchdog", daemon=True).start()

    buffer = bytearray()
    while True:
        try:
            chunk = bridge.socket.recv(65536)
        except OSError:
            return 0
        if not chunk:
            log("桥断开了")
            return 0
        buffer.extend(chunk)
        while True:
            newline = buffer.find(b"\n")
            if newline < 0:
                break
            line = bytes(buffer[:newline]).decode("utf-8", "replace").strip()
            del buffer[: newline + 1]
            if not line:
                continue
            try:
                message = json.loads(line)
            except ValueError:
                continue
            kind = message.get("kind")
            if kind == "welcome":
                log("bridge welcomed")
                continue
            if kind != "cmd":
                continue
            request_id = message.get("id")
            args = message.get("args") or {}
            timeout = min(max(int(args.get("timeoutMs") or DEFAULT_TIMEOUT_MS), 1000), MAX_TIMEOUT_MS)
            timer = threading.Timer(timeout / 1000.0, lambda rid=request_id, t=timeout: finish_with({
                "kind": "result", "id": rid, "ok": True,
                "result": {"timedOut": True, "durationMs": t},
            }))
            timer.daemon = True
            with state_lock:
                state["id"] = request_id
                state["running"] = True
            timer.start()
            began = time.time()
            try:
                text = zcode_runner.run(json.dumps(args, ensure_ascii=False))
                result = json.loads(text)
                bridge.send({"kind": "result", "id": request_id, "ok": True, "result": result})
            except BaseException as error:  # noqa: BLE001 - 任何异常都要回给调用方，不能让 worker 无声退出
                bridge.send({
                    "kind": "result", "id": request_id, "ok": False,
                    "error": {"code": "execution_error", "message": f"{type(error).__name__}: {error}"},
                })
            finally:
                timer.cancel()
                with state_lock:
                    state["running"] = False
                    state["id"] = None
                log(f"请求 {request_id} 用时 {int((time.time() - began) * 1000)} ms")


if __name__ == "__main__":
    sys.exit(main())
