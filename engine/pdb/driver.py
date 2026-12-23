#!/usr/bin/env python3
"""受控 PDB 核心（直接 bdb.Bdb，不走交互式 REPL）。

用法：
1) Python API：PdbSession(workspace, target, args, emit=...)，worker 内嵌调用；
   capture_output=True 时目标 sys.stdout/sys.stderr 写入有界缓冲，handle({"action": "output"}) 增量取走。
2) 外部进程：python driver.py --workspace WS --target T -- [args...]
   fd0（复制到非继承 command_fd，随后原 fd0 重定向到 /dev/null）收 JSON 行命令，fd3 回结果/事件；
   目标程序的 fd1/fd2（及 sys.stdout/sys.stderr）始终走真实标准输出/错误管道，与控制协议分离。
"""
from __future__ import annotations

import ast
import bdb
import io
import json
import math
import os
import signal
import sys
import threading
import tokenize
import types
from pathlib import Path

MAX_EXPRESSION = 512
MAX_STACK = 32
MAX_ITEMS = 16
MAX_DEPTH = 4
MAX_TEXT = 2048
MAX_SOURCE_LINE_TEXT = 400
MAX_LOCALS = 64
MAX_BREAKPOINTS = 128
MAX_SOURCE_FILE_BYTES = 8 * 1024 * 1024
MAX_COMMAND_LINE_BYTES = 256 * 1024
MAX_BREAK_LINE = 2_147_483_647
BUDGET_NODES = 800
BUDGET_UNITS = 24_000
OUTPUT_BUFFER_BYTES = 64 * 1024


class ProtocolError(Exception):
    pass


class Budget:
    """一次查看结果的总预算：节点数和字符数双上限，避免深/宽容器指数展开把会话撑爆。"""

    def __init__(self, units: int = BUDGET_UNITS, nodes: int = BUDGET_NODES):
        self.units = units
        self.nodes = nodes

    def take_node(self) -> bool:
        if self.nodes <= 0 or self.units <= 0:
            return False
        self.nodes -= 1
        return True


def _inside_workspace(workspace: Path, candidate: Path, suffix: str) -> Path:
    if not candidate.is_absolute() or ".." in candidate.parts:
        raise ProtocolError("目标必须是工作区内的绝对真实路径，且不能包含 ..")
    workspace = workspace.resolve()
    try:
        relative = candidate.relative_to(workspace)
    except ValueError as error:
        raise ProtocolError("目标不在当前工作区内") from error
    if workspace.is_symlink() or not workspace.is_dir():
        raise ProtocolError("工作区本身不是可信目录")
    current = workspace
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            raise ProtocolError("目标路径不能经过符号链接")
    if candidate.suffix != suffix or not candidate.is_file():
        raise ProtocolError(f"目标必须是工作区内的普通 {suffix} 文件")
    if candidate.resolve() != candidate:
        raise ProtocolError("目标真实路径与请求不一致（可能经过软链）")
    return candidate


def _read_source_text(path: Path) -> str:
    try:
        if path.stat().st_size > MAX_SOURCE_FILE_BYTES:
            raise ProtocolError("Python 源文件超过 8 MiB，超出受控调试支持的大小")
    except OSError as error:
        raise ProtocolError("源文件不可读") from error
    try:
        with tokenize.open(path) as source:
            return source.read()
    except (OSError, SyntaxError, UnicodeError, ValueError) as error:
        raise ProtocolError(f"源文件读取失败：{type(error).__name__}") from error


def _executable_lines(path: Path):
    source_text = _read_source_text(path)
    try:
        code = compile(source_text, str(path), "exec")
    except (SyntaxError, ValueError, RecursionError, MemoryError) as error:
        raise ProtocolError(f"源文件无法编译（{type(error).__name__}），不能设断点") from error
    lines = set()

    def collect(item):
        for start, end, line in item.co_lines():
            if line is not None and (end is None or start != end):
                lines.add(line)
        for constant in item.co_consts:
            if isinstance(constant, types.CodeType):
                collect(constant)

    collect(code)
    return lines


def _type_name(value) -> str:
    try:
        cls = type(value)
        name = type.__dict__["__dict__"].__get__(cls, type)["__name__"]
        # 上面直接拿 mappingproxy['__name__'] 是类字典里的字符串，不经元类 property；
        # 保险起见再核类型与长度。
        if type(name) is str and 0 < len(name) <= 128:
            return name
        raw_name = type.__dict__["__name__"].__get__(cls, type)
        return raw_name if type(raw_name) is str and 0 < len(raw_name) <= 128 else "object"
    except Exception:
        try:
            raw_name = type.__dict__["__name__"].__get__(type(value), type)
            return raw_name if type(raw_name) is str and 0 < len(raw_name) <= 128 else "object"
        except Exception:
            return "object"


def safe_value(value, depth: int = 0, budget: Budget | None = None):
    """不调用自定义 repr/str/getattr/getitem，只读精确内建类型或给对象摘要；受总预算约束。"""
    if budget is None:
        budget = Budget()
    kind = type(value)
    if value is None:
        return {"type": "NoneType", "value": None}
    if kind is bool:
        return {"type": "bool", "value": value}
    if kind is int:
        if -(1 << 63) <= value < (1 << 63):
            budget.units -= 32
            return {"type": "int", "value": value}
        # 超大整数走十六进制摘要：不受十进制 str 4300 位限制影响，大小固定有界。
        text = hex(value)
        limit = min(68, max(0, budget.units))
        out = text[:limit]
        budget.units -= len(out)
        return {"type": "int", "hex": out, "bits": value.bit_length(), "truncated": len(text) > limit}
    if kind is float:
        if not math.isfinite(value):
            return {"type": "float", "value": str(value)}
        return {"type": "float", "value": value}
    if kind is str:
        limit = max(0, min(MAX_TEXT, budget.units))
        text = value[:limit]
        budget.units -= len(text)
        return {"type": "str", "value": text, "truncated": len(value) > limit, "length": len(value)}
    if kind is bytes:
        raw = value[:128].hex()
        budget.units -= len(raw)
        return {"type": "bytes", "hex": raw, "length": len(value), "truncated": len(value) > 128}
    if depth >= MAX_DEPTH or not budget.take_node():
        tname = _type_name(value)
        if kind in (list, tuple, set, frozenset, dict):
            return {"type": tname, "length": len(value), "truncated": True, "summary": f"<{tname} id={id(value):#x}>"}
        return {"type": tname, "summary": f"<{tname} id={id(value):#x}>" if kind not in (list, tuple, set, frozenset, dict) else f"<object id={id(value):#x}>"}
    if kind is list or kind is tuple:
        items = []
        truncated = len(value) > MAX_ITEMS
        for item in value[:MAX_ITEMS]:
            if budget.nodes <= 0 or budget.units <= 0:
                truncated = True
                break
            items.append(safe_value(item, depth + 1, budget))
        return {"type": _type_name(value), "items": items, "length": len(value), "truncated": truncated}
    if kind is set or kind is frozenset:
        items = []
        count = 0
        truncated = False
        for item in value:
            if count >= MAX_ITEMS or budget.nodes <= 0 or budget.units <= 0:
                truncated = True
                break
            items.append(safe_value(item, depth + 1, budget))
            count += 1
        return {"type": _type_name(value), "items": items, "length": len(value), "truncated": truncated}
    if kind is dict:
        items = []
        truncated = False
        for index, (key, item) in enumerate(value.items()):
            if index >= MAX_ITEMS or budget.nodes <= 0 or budget.units <= 0:
                truncated = True
                break
            items.append([safe_value(key, depth + 1, budget), safe_value(item, depth + 1, budget)])
        return {"type": "dict", "items": items, "length": len(value), "truncated": truncated}
    budget.units -= 64
    return {"type": _type_name(value), "summary": f"<object id={id(value):#x}>"}


def _parse_index(node):
    if isinstance(node, ast.Constant) and type(node.value) in (int, str):
        if type(node.value) is str and len(node.value) > 256:
            raise ProtocolError("字符串键长度不能超过 256")
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant) and type(node.operand.value) is int:
        return -node.operand.value
    raise ProtocolError("下标只允许整数或字符串常量（不支持切片）")


def _parse_expression(text: str):
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_EXPRESSION:
        raise ProtocolError(f"表达式不能为空且不能超过 {MAX_EXPRESSION} 字符")
    if "\x00" in text:
        raise ProtocolError("表达式不能包含 NUL 字符")
    if text.count("(") > 32 or text.count("[") > 32 or text.count(".") > 32:
        raise ProtocolError("表达式括号或属性层级过多")
    try:
        tree = ast.parse(text, mode="eval")
    except (SyntaxError, ValueError, RecursionError, MemoryError) as error:
        raise ProtocolError("表达式语法不正确") from error

    def check(node, depth=0):
        if depth > 16:
            raise ProtocolError("表达式层级过深")
        if isinstance(node, ast.Expression):
            return check(node.body, depth + 1)
        if isinstance(node, ast.Name):
            if node.id.startswith("_"):
                raise ProtocolError("不读取下划线开头的名称")
            return
        if isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                raise ProtocolError("不读取下划线开头的属性")
            check(node.value, depth + 1)
            return
        if isinstance(node, ast.Subscript):
            check(node.value, depth + 1)
            _parse_index(node.slice)
            return
        raise ProtocolError("只允许变量名、数据字段链和常量下标；禁止调用、赋值及任意表达式")

    check(tree)
    return tree.body


def safe_eval(frame, text: str):
    node = _parse_expression(text)

    def resolve(current):
        if isinstance(current, ast.Name):
            name = current.id
            if name in frame.f_locals:
                return frame.f_locals[name]
            if name in frame.f_globals:
                return frame.f_globals[name]
            if name in frame.f_builtins:
                return frame.f_builtins[name]
            raise ProtocolError(f"找不到变量 {name}")
        if isinstance(current, ast.Attribute):
            parent = resolve(current.value)
            try:
                descriptor = None
                for cls in type(parent).__mro__:
                    mapping = type.__dict__["__dict__"].__get__(cls, type)
                    candidate = mapping.get("__dict__")
                    if type(candidate) in (types.GetSetDescriptorType, types.MemberDescriptorType):
                        descriptor = candidate
                        break
                if descriptor is None:
                    raise KeyError("__dict__")
                values = descriptor.__get__(parent, type(parent))
            except Exception as error:
                raise ProtocolError("只读取对象已有数据字段，不执行属性描述器") from error
            if type(values) is not dict or current.attr not in values:
                raise ProtocolError(f"对象没有可直接读取的数据字段 {current.attr}")
            return values[current.attr]
        if isinstance(current, ast.Subscript):
            parent = resolve(current.value)
            key = _parse_index(current.slice)
            kind = type(parent)
            if kind in (list, tuple, str, bytes):
                if type(key) is not int:
                    raise ProtocolError("序列下标必须是整数")
                try:
                    return parent[key]
                except (IndexError, TypeError) as error:
                    raise ProtocolError("下标越界或类型不对") from error
            if kind is dict:
                if type(key) not in (int, str):
                    raise ProtocolError("字典只支持整数或字符串常量键")
                for candidate, value in parent.items():
                    if type(candidate) is type(key) and candidate == key:
                        return value
                raise ProtocolError("字典里找不到这个键")
            raise ProtocolError("只允许精确内建 list/tuple/str/bytes/dict 的安全下标")
        raise ProtocolError("不支持的表达式")

    return resolve(node)


class ControlledBdb(bdb.Bdb):
    def __init__(self, session):
        super().__init__()
        self.session = session

    def do_clear(self, arg):
        return None

    def trace_dispatch(self, frame, event, arg):
        # 不用 Bdb.set_quit()：set_quit 在调用线程（非目标线程）执行 sys.settrace(None)，
        # 且 Bdb.trace_dispatch 见 quitting=True 会直接返回 None 而不再调用 user_line，
        # 结果目标线程摘掉 trace 后照跑不误。这里由目标线程的 trace 回调直接抛 BdbQuit。
        if self.session._quitting:
            raise bdb.BdbQuit()
        return super().trace_dispatch(frame, event, arg)

    def user_line(self, frame):
        if not self.session._in_workspace_name(frame.f_code.co_filename):
            return
        self.session._pause(frame, "line")

    def user_return(self, frame, return_value):
        return None

    def user_exception(self, frame, exc_info):
        if not self.session._in_workspace_name(frame.f_code.co_filename):
            return
        self.session._pause(frame, "exception")


class SessionTextStream(io.TextIOBase):
    """内置 debug worker 里替换 sys.stdout / sys.stderr 的流：写入会话的有界字节缓冲，不碰网络。"""

    encoding = "utf-8"

    def __init__(self, session, stream):
        self._session = session
        self._stream = stream

    def write(self, text):
        return self._session.write_output(self._stream, text)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def flush(self):
        return None

    def writable(self):
        return True


class PdbSession:
    """一个会话对象对应一次目标执行；外部 driver 进程或内置 worker 里每次 start 都新建它。"""

    def __init__(self, workspace: str, target: str, args=None, emit=None, capture_output: bool = False):
        if not isinstance(workspace, str) or not os.path.isabs(workspace) or "\x00" in workspace:
            raise ProtocolError("工作区必须是合法的绝对路径")
        # 先 lstat 检查原始路径本身不是软链再 realpath（先 resolve 会把软链藏起来）。
        if os.path.islink(workspace) or not os.path.isdir(workspace):
            raise ProtocolError("工作区本身必须是真实目录（不能是软链）")
        self.workspace = Path(os.path.realpath(workspace))
        self._ws_real_str = str(self.workspace)
        self._driver_real = os.path.realpath(__file__)
        self._path_real_cache = {}
        self.target = _inside_workspace(self.workspace, Path(target), ".py")
        if args is None:
            args = []
        if not isinstance(args, list) or len(args) > 64 or any(type(arg) is not str or len(arg) > 4096 or "\x00" in arg for arg in args):
            raise ProtocolError("程序参数必须是最多 64 个字符串，每个不超过 4096 字符且不含 NUL")
        self.args = list(args)
        self.emit = emit or (lambda event: None)
        self.capture_output = capture_output
        self._out_lock = threading.Lock()
        self._stdout_buf = bytearray()
        self._stderr_buf = bytearray()
        self._out_dropped = 0
        self._err_dropped = 0
        self.tracer = ControlledBdb(self)
        self.tracer.reset()
        self.condition = threading.Condition(threading.RLock())
        self.state = "ready"
        self.current_frame = None
        self.stop_reason = None
        self.exit_info = None
        self.thread = None
        self.breakpoints = {}
        self._lines_cache = {}
        self._quitting = False

    def _in_workspace_name(self, filename: str) -> bool:
        if not filename:
            return False
        if filename in self._path_real_cache:
            return self._path_real_cache[filename]
        try:
            real = os.path.realpath(os.path.abspath(filename))
            inside = real != self._driver_real and real.startswith(self._ws_real_str + os.sep)
        except Exception:
            inside = False
        if len(self._path_real_cache) >= 512:
            self._path_real_cache.clear()
        self._path_real_cache[filename] = inside
        return inside

    def write_output(self, stream: str, text) -> int:
        if type(text) is not str:
            text = str(text)
        data = text.encode("utf-8", "replace")
        with self._out_lock:
            buf = self._stderr_buf if stream == "stderr" else self._stdout_buf
            buf.extend(data)
            if len(buf) > OUTPUT_BUFFER_BYTES:
                excess = len(buf) - OUTPUT_BUFFER_BYTES
                del buf[:excess]
                if stream == "stderr":
                    self._err_dropped += excess
                else:
                    self._out_dropped += excess
        return len(text)

    def read_output(self):
        with self._out_lock:
            out = bytes(self._stdout_buf).decode("utf-8", "replace")
            err = bytes(self._stderr_buf).decode("utf-8", "replace")
            out_drop, err_drop = self._out_dropped, self._err_dropped
            self._stdout_buf.clear()
            self._stderr_buf.clear()
            self._out_dropped = 0
            self._err_dropped = 0
        return {
            "stdout": out,
            "stderr": err,
            "droppedStdoutBytes": out_drop,
            "droppedStderrBytes": err_drop,
            "truncated": out_drop > 0 or err_drop > 0,
        }

    def stream(self, name: str) -> SessionTextStream:
        return SessionTextStream(self, name)

    def _event(self, kind, **values):
        self.emit({"kind": kind, "state": self.state, **values})

    def _flush_target_streams(self):
        if self.capture_output:
            return
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except Exception:
                pass

    def _pause(self, frame, reason):
        self._flush_target_streams()
        with self.condition:
            if self._quitting or self.state == "exiting":
                raise bdb.BdbQuit()
            self.current_frame = frame
            self.stop_reason = reason
            self.state = "stopped"
        self._event("stopped", file=frame.f_code.co_filename, line=frame.f_lineno, function=frame.f_code.co_name, reason=reason)
        with self.condition:
            while self.state == "stopped" and not self._quitting:
                self.condition.wait()
            if self._quitting or self.state == "exiting":
                raise bdb.BdbQuit()

    def _run(self):
        # 目标在真正的 __main__ 模块对象的 __dict__ 里执行（import __main__ 拿到的是目标自身），
        # 结束后恢复进入前的 sys.modules["__main__"] 对象（zcode_runner.boot 放的空模块）。
        main_module = types.ModuleType("__main__")
        main_module.__dict__.update({
            "__name__": "__main__",
            "__file__": str(self.target),
            "__package__": None,
            "__cached__": None,
        })
        namespace = main_module.__dict__
        missing_main = object()
        old_main = sys.modules.get("__main__", missing_main)
        old_argv = sys.argv
        old_stdin = sys.stdin
        old_stdout = sys.stdout
        old_stderr = sys.stderr
        old_cwd = None
        try:
            old_cwd = os.getcwd()
        except Exception:
            pass
        old_sys_path = list(sys.path)
        devnull = None
        code = 0
        values = {}
        try:
            sys.argv = [str(self.target), *self.args]
            devnull = open(os.devnull, "r", encoding="utf-8")
            sys.stdin = devnull
            if self.capture_output:
                sys.stdout = self.stream("stdout")
                sys.stderr = self.stream("stderr")
            # 插入而不是覆盖 sys.path[0]：boot 已把当前项目 site-packages 插在 sys.path 前面，
            # 覆盖 [0] 会把项目包路径挤掉；完整原列表在 finally 里恢复。
            sys.path.insert(0, str(self.target.parent))
            os.chdir(str(self.workspace))
            source_text = _read_source_text(self.target)
            code_object = compile(source_text, str(self.target), "exec")
            self.tracer.reset()
            self.tracer._set_stopinfo(None, None, 0)
            sys.modules["__main__"] = main_module
            sys.settrace(self.tracer.trace_dispatch)
            try:
                exec(code_object, namespace, namespace)
            finally:
                sys.settrace(None)
        except bdb.BdbQuit:
            values = {"stopped": True}
        except SystemExit as error:
            code = error.code if type(error.code) is int else 0
        except BaseException as error:
            code = 1
            values = {"errorType": _type_name(error)}
        finally:
            # 每一步恢复独立容错：即使目标把 sys.path 清空、把 cwd 删掉，也必须走到 _finish，
            # 不能让会话永远卡在 running（否则恢复与状态查询永远等不到终点事件）。
            try:
                sys.settrace(None)
            except Exception:
                pass
            try:
                if old_main is missing_main:
                    sys.modules.pop("__main__", None)
                else:
                    sys.modules["__main__"] = old_main
            except Exception:
                pass
            try:
                sys.argv = old_argv
            except Exception:
                pass
            try:
                sys.stdin = old_stdin
            except Exception:
                pass
            try:
                sys.stdout = old_stdout
            except Exception:
                pass
            try:
                sys.stderr = old_stderr
            except Exception:
                pass
            if devnull is not None:
                try:
                    devnull.close()
                except Exception:
                    pass
            try:
                if isinstance(sys.path, list):
                    sys.path[:] = old_sys_path
                else:
                    sys.path = list(old_sys_path)
            except Exception:
                try:
                    sys.path = list(old_sys_path)
                except Exception:
                    pass
            if old_cwd is not None:
                try:
                    os.chdir(old_cwd)
                except Exception:
                    pass
            self._flush_target_streams()
            try:
                self._finish(code, **values)
            except Exception:
                with self.condition:
                    self.state = "exited"
                    self.current_frame = None
                    self.exit_info = {"code": code}
                    self.condition.notify_all()

    def _finish(self, code, **values):
        with self.condition:
            if self.state == "exited":
                return
            self.state = "exited"
            self.current_frame = None
            self.exit_info = {"code": code, **values}
            self.condition.notify_all()
        self._event("exited", **self.exit_info)

    def _require_stopped(self):
        if self.state != "stopped" or self.current_frame is None:
            raise ProtocolError("只有停在断点或步进位置时才能执行这个操作")

    def _resume(self, action):
        with self.condition:
            self._require_stopped()
            frame = self.current_frame
            # 只改 bdb 内部停止位置状态，不在控制线程调用 set_continue/set_quit（它们会对错误的线程 sys.settrace）。
            if action == "continue":
                self.tracer._set_stopinfo(self.tracer.botframe or frame, None, -1)
            elif action == "step":
                self.tracer._set_stopinfo(None, None, 0, cmdframe=frame, cmdlineno=frame.f_lineno)
            elif action == "next":
                self.tracer._set_stopinfo(frame, None, 0, cmdframe=frame, cmdlineno=frame.f_lineno)
            elif action == "finish":
                self.tracer._set_stopinfo(frame.f_back, frame, 0)
            else:
                raise ProtocolError("未知的恢复方式")
            self.current_frame = None
            self.stop_reason = None
            self.state = "running"
            self.condition.notify_all()
            return self.state_result()

    def state_result(self):
        with self.condition:
            return {
                "state": self.state,
                "runtimeTarget": str(self.target),
                "args": list(self.args),
                "reason": self.stop_reason,
                "location": self._location(self.current_frame) if self.current_frame is not None else None,
                "exit": self.exit_info,
                "breakpoints": self.breakpoint_list(),
            }

    def breakpoint_list(self):
        with self.condition:
            return [
                {"id": item["id"], "file": item["file"], "line": item["line"]}
                for item in sorted(self.breakpoints.values(), key=lambda item: item["id"])
            ]

    def _location(self, frame):
        return {"file": frame.f_code.co_filename, "line": frame.f_lineno, "function": frame.f_code.co_name}

    def _stack(self):
        self._require_stopped()
        stack, index = self.tracer.get_stack(self.current_frame, None)
        del index
        frames = list(reversed(stack))[:MAX_STACK]
        return [{"index": number, **self._location(frame)} for number, (frame, lineno) in enumerate(frames)]

    def _frame_at(self, index):
        self._require_stopped()
        stack, unused = self.tracer.get_stack(self.current_frame, None)
        del unused
        frames = list(reversed(stack))[:MAX_STACK]
        if type(index) is not int or index < 0 or index >= len(frames):
            raise ProtocolError("帧序号越界")
        return frames[index][0]

    def _lines_for(self, path: Path):
        key = str(path)
        cached = self._lines_cache.get(key)
        stamp = (path.stat().st_mtime_ns, path.stat().st_size)
        if cached and cached[0] == stamp:
            return cached[1]
        lines = _executable_lines(path)
        if len(self._lines_cache) >= 64:
            self._lines_cache.clear()
        self._lines_cache[key] = (stamp, lines)
        return lines

    def handle(self, command):
        if not isinstance(command, dict) or type(command.get("action")) is not str:
            raise ProtocolError("命令必须是含 action 字符串的对象")
        action = command["action"]
        if action == "state":
            return self.state_result()
        if action == "break":
            if self.state == "exited":
                raise ProtocolError("会话已退出，请先 restart")
            raw_path = command.get("path")
            if not isinstance(raw_path, str):
                raise ProtocolError("断点 path 必须是字符串")
            with self.condition:
                if len(self.breakpoints) >= MAX_BREAKPOINTS:
                    raise ProtocolError(f"断点数不能超过 {MAX_BREAKPOINTS} 个")
            path = _inside_workspace(self.workspace, Path(raw_path), ".py")
            line = command.get("line")
            if type(line) is not int or line < 1 or line > MAX_BREAK_LINE:
                raise ProtocolError("断点行号必须是正整数")
            if line not in self._lines_for(path):
                raise ProtocolError("这一行没有可执行代码，不能设断点")
            filename = str(path)
            with self.condition:
                if any(item["file"] == filename and item["line"] == line for item in self.breakpoints.values()):
                    raise ProtocolError("这个断点已经存在")
                error = self.tracer.set_break(filename, line)
                if error:
                    raise ProtocolError(str(error))
                points = bdb.Breakpoint.bplist.get((filename, line), [])
                if not points:
                    raise ProtocolError("断点登记失败")
                number = max(point.number for point in points)
                self.breakpoints[number] = {"id": number, "file": filename, "line": line}
                return {"id": number, "file": filename, "line": line}
        if action == "breakpoint_list":
            return self.breakpoint_list()
        if action == "breakpoint_delete":
            number = command.get("id")
            with self.condition:
                if type(number) is not int or number < 1 or number not in self.breakpoints:
                    raise ProtocolError("断点编号不存在")
                error = self.tracer.clear_bpbynumber(number)
                if error:
                    raise ProtocolError(str(error))
                del self.breakpoints[number]
                return self.breakpoint_list()
        if action == "continue":
            with self.condition:
                if self.state == "exited":
                    raise ProtocolError("目标已退出，请 restart 或重新 start")
                if self.state == "ready":
                    self.state = "running"
                    self.thread = threading.Thread(target=self._run, name="zcode-pdb-target", daemon=True)
                    self.thread.start()
                    return self.state_result()
            return self._resume("continue")
        if action in ("step", "next", "finish"):
            return self._resume(action)
        if action == "backtrace":
            with self.condition:
                return self._stack()
        if action == "locals":
            with self.condition:
                frame = self._frame_at(command.get("frame", 0))
                snapshot = [(name, frame.f_locals[name]) for name in frame.f_locals
                            if type(name) is str and not name.startswith("_") and len(name) <= 256][:MAX_LOCALS]
            budget = Budget()
            out = {}
            for name, value in snapshot:
                if budget.nodes <= 0 or budget.units <= 0:
                    break
                out[name] = safe_value(value, 0, budget)
            return out
        if action == "print":
            with self.condition:
                frame = self._frame_at(command.get("frame", 0))
            value = safe_eval(frame, command.get("expression"))
            return safe_value(value, 0, Budget())
        if action == "source":
            raw_path = command.get("path")
            if not isinstance(raw_path, str):
                raise ProtocolError("path 必须是字符串")
            center = command.get("line")
            context = command["context"] if "context" in command else 4
            if type(center) is not int or center < 1 or center > MAX_BREAK_LINE or type(context) is not int or context < 0 or context > 50:
                raise ProtocolError("源码行号或上下文范围不合法")
            path = _inside_workspace(self.workspace, Path(raw_path), ".py")
            first = max(1, center - context)
            last = center + context
            picked = []
            try:
                if path.stat().st_size > MAX_SOURCE_FILE_BYTES:
                    raise ProtocolError("源文件超过 8 MiB，超出读取上限")
                with tokenize.open(path) as source:
                    for number, text in enumerate(source, 1):
                        if number > last:
                            break
                        if number >= first:
                            picked.append({"line": number, "text": text.rstrip("\r\n")[:MAX_SOURCE_LINE_TEXT]})
            except ProtocolError:
                raise
            except (OSError, SyntaxError, UnicodeError, ValueError) as error:
                raise ProtocolError(f"源码读取失败：{type(error).__name__}") from error
            return {"file": str(path), "first": first, "lines": picked}
        if action == "output":
            return self.read_output()
        if action == "stop":
            emit_exited = False
            with self.condition:
                if self.state != "exited":
                    self._quitting = True
                    self.condition.notify_all()
                    if self.thread is None:
                        self.state = "exited"
                        self.current_frame = None
                        self.exit_info = {"code": None, "stopped": True}
                        emit_exited = True
                    else:
                        self.state = "exiting"
            if emit_exited:
                self._event("exited", **self.exit_info)
            return self.state_result()
        raise ProtocolError(f"未知调试动作 {action}")

    def stop_and_join(self, timeout: float = 3.0):
        result = self.handle({"action": "stop"})
        thread = self.thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=max(0.0, min(timeout, 10.0)))
        return self.state_result()


def _write_all_fd(fd: int, data: bytes):
    view = memoryview(data)
    while view:
        written = os.write(fd, view)
        view = view[written:]


def _exit_driver(code: int, kill_group: bool = True):
    """子进程专用立即退出：不跑 Python 解释器线程收尾，防止卡住。detached 下顺带清整组。"""
    try:
        if kill_group and os.getpgrp() == os.getpid():
            try:
                os.killpg(os.getpid(), signal.SIGKILL)
            except OSError:
                pass
    except Exception:
        pass
    os._exit(code)


def serve(workspace: str, target: str, args=None):
    """fd0（复制后重定向原 fd0 到 /dev/null）收命令，fd3 回结果/事件；目标 fd0/fd1/fd2 与控制彻底分离。"""
    if not hasattr(os, "dup2") or os.name != "posix":
        raise ProtocolError("当前平台不支持控制 fd")
    os.fstat(3)
    # 显式关闭 fd3 与子进程继承：外部目标若用 close_fds=False / fork 起子进程也拿不到控制通道 fd3。
    os.set_inheritable(3, False)
    command_fd = os.dup(0)
    os.set_inheritable(command_fd, False)
    devnull_fd = os.open(os.devnull, os.O_RDONLY)
    try:
        os.dup2(devnull_fd, 0)
    finally:
        if devnull_fd != 0:
            os.close(devnull_fd)

    write_lock = threading.Lock()
    closed = {"flag": False}

    def write(message):
        data = (json.dumps(message, ensure_ascii=True, allow_nan=False) + "\n").encode("utf-8")
        with write_lock:
            if closed["flag"]:
                return
            try:
                _write_all_fd(3, data)
            except OSError:
                closed["flag"] = True
                # 控制端（引擎 broker）已经不在：外部 driver 立即回收自己，不留孤儿。
                _exit_driver(3, kill_group=True)

    session = PdbSession(workspace, target, args, emit=write, capture_output=False)
    # 目标 sys.stdin 也直接指向 /dev/null（与真实 fd0 一致）。
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(line_buffering=True)
        except Exception:
            pass
    write({"kind": "ready", "target": str(session.target)})

    buffer = bytearray()
    skipping = False
    should_exit = False
    try:
        while not should_exit:
            try:
                chunk = os.read(command_fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            pos = 0
            while pos < len(chunk):
                nl = chunk.find(b"\n", pos)
                end = len(chunk) if nl < 0 else nl
                seg = chunk[pos:end]
                if skipping:
                    if nl >= 0:
                        skipping = False
                    pos = end + (1 if nl >= 0 else 0)
                    continue
                buffer.extend(seg)
                if len(buffer) > MAX_COMMAND_LINE_BYTES:
                    # 命令行超上限：丢弃到换行并继续服务，不杀会话、不撑内存。
                    buffer.clear()
                    if nl < 0:
                        skipping = True
                        pos = len(chunk)
                        continue
                    write({"kind": "result", "id": None, "ok": False, "error": "命令行超过协议大小上限，已丢弃"})
                    pos = nl + 1
                    continue
                if nl < 0:
                    break
                raw = bytes(buffer).strip()
                buffer.clear()
                pos = nl + 1
                if not raw:
                    continue
                request = None
                try:
                    request = json.loads(raw.decode("utf-8", "strict"))
                    if not isinstance(request, dict):
                        raise ProtocolError("命令必须是 JSON 对象")
                    result = session.handle(request)
                    reply = {"kind": "result", "id": request.get("requestId"), "ok": True, "result": result}
                    try:
                        json.dumps(reply, ensure_ascii=True, allow_nan=False)
                    except (TypeError, ValueError):
                        reply = {"kind": "result", "id": request.get("requestId"), "ok": False, "error": "结果超出可编码范围"}
                    write(reply)
                except Exception as error:
                    try:
                        request_id = request.get("requestId") if isinstance(request, dict) else None
                        text = str(error)[:MAX_TEXT] if isinstance(error, ProtocolError) else f"{type(error).__name__}: 调用失败"
                        write({"kind": "result", "id": request_id, "ok": False, "error": text})
                    except Exception:
                        pass
                if isinstance(request, dict) and request.get("action") == "stop":
                    should_exit = True
                    break
    finally:
        closed["flag"] = True
        try:
            session.stop_and_join(timeout=1.5)
        except Exception:
            pass
        _exit_driver(0, kill_group=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("args", nargs="*")
    options = parser.parse_args()
    serve(options.workspace, options.target, options.args)
