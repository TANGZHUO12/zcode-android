"""Python 的宿主模块。Kotlin 那边（PythonHost.kt）启动时调 boot() 一次，之后每条命令调 run()。

boot(配置)：预加载原生模块（标准库的，加上随包带的 pip 包自己带的共享库）→ 拆掉 Chaquopy 的导入机制、把散落的 Java 互调入口
换成拒绝桩 → 设资源上限 → 装上护栏。
run(请求)：在一个新线程里跑一段脚本，把标准输出、标准错误收下来，返回结果的 JSON。

护栏只有一层、装上就不能卸（CPython 的审计钩子），而且不认「谁在跑」：装上之后对所有线程一视同仁。
之所以能这样做，是因为装之前已经把该准备的都准备好了，之后我们自己的代码要碰的文件都在允许范围里，
也就不需要「可信」这个开关——没有开关，用户代码就没有可以伪造的东西。
"""
# Chaquopy 按「代码里静态 import 了什么」来裁剪标准库（只打包用得到的模块和它们的原生部分）。
# 用户脚本里的 import 是运行时才发生的，它看不到——所以把用户可能用到的标准库在这里显式列一遍，
# 否则 _csv、_ssl、_sqlite3 这些原生模块不会进包，脚本一 import csv 就 ModuleNotFoundError（2026-12-06 在 P26 上踩到）。
import array  # noqa: F401
import binascii  # noqa: F401
import bz2  # noqa: F401
import csv  # noqa: F401
import datetime  # noqa: F401
import decimal  # noqa: F401
import hashlib  # noqa: F401
import heapq  # noqa: F401
import lzma  # noqa: F401
import math  # noqa: F401
import mmap  # noqa: F401
import pickle  # noqa: F401
import pyexpat  # noqa: F401
import queue  # noqa: F401
import random  # noqa: F401
import select  # noqa: F401
import socket  # noqa: F401
import sqlite3  # noqa: F401
import ssl  # noqa: F401
import struct  # noqa: F401
import unicodedata  # noqa: F401
import xml.etree.ElementTree  # noqa: F401
import zoneinfo  # noqa: F401
import zlib  # noqa: F401

import builtins
import importlib
import importlib.machinery
import io
import json
import os
import shutil
import stat
import sys
import threading
import time
import timeit  # noqa: F401  见下面那段注释
import traceback
import warnings
import types
import zipimport

OUTPUT_LIMIT = 100 * 1024
# 一次运行的输出最多在内存里留多少（超出的只丢不计）
OUTPUT_KEEP = 8 * 1024 * 1024
# 项目级 Python 包的包名：装在 <项目缓存>/deps/<包名>/site-packages（zc_dep_install py-data / py-pdf / py-db）。
# boot 的配置里有 projectPackages 就用它（以后加包不用改这里），没有就用这一份（Kotlin 那边还没更新的版本也能跑）。
PROJECT_PACKAGES = ("py-data", "py-pdf", "py-db", "py-office")

# timeit 和上面那批不是一回事，它要抢在封存之前加载，原因是它自己的开头就写着 `import gc`：
# 封存之后 gc 导不进，连带要用 timeit 的库也导不进——fontTools 的 loggingTools 在模块顶部 `import timeit`，
# 存 PDF / EPS 要经过它（2026-12-09 在电脑上用真的护栏跑 matplotlib 时踩到）。
# 封存之前加载好，之后再用就是直接从内存拿，不会再去碰 gc；`import gc` 照旧被拒（tools/test-python-guard.py 钉着）。
#
# 不让 import 的模块（顶层名）：能绕开护栏的（java 一家、ctypes）、能枚举进程里所有对象的（gc）、
# 能开子解释器的、我们自己的启动模块。别的都放行——第三方库自己要 import subprocess、posix、fcntl 这些，
# 拦了库就坏了；它们能碰到的东西都受审计钩子管（起进程、读写文件都会触发）。2026-12-06 在 P26 上踩到：
# requests 的依赖链里就有一个 settings.py 要 import subprocess。
#
# 换 Python 大版本时对着这份名单重查一遍（2026-12-12 的教训）：模块会改名。3.12 里子解释器叫 _xxsubinterpreters，
# 3.13 改成了下面这三个，名单没跟着改，它们就被 boot 第 1 步预加载了、还能直接 import——开出来的子解释器里
# 没有审计钩子、没有导入检查，ctypes 和起进程都通。出了包先在两台设备上跑 tools/python-device-check.mjs guard。
BLOCKED_MODULES = (
    "java", "chaquopy_java", "ctypes", "_ctypes",
    "gc",
    "_xxsubinterpreters",
    # 3.13 起的子解释器和它的队列、通道。
    "_interpreters", "_interpchannels", "_interpqueues",
    # 我们自己的启动模块：里面有 boot、钩子。它在 App 目录里，而那个目录本来就在 sys.path 上。
    "zcode_runner",
)
# 原生护栏是不是「真拦」模式。lxml 的可用性和它绑在一起：护栏没开（或只记录）时不让 import lxml。
_NATIVE_GUARD = False
# 个别模块在导入时无条件 `import` 被禁的模块、其实只用到里面无害的一小块（或者根本不用）。对它们给一个「替身」：
#   ("hollow")  一个什么都没有的模块：import 得到，取里面任何名字都报错。
#   ("referents")  gc 的替身，只留 get_referents（看一个对象直接引用了什么，和访问它的属性差不多）。
# 能枚举进程里所有对象的 get_objects、get_referrers 不给。
# 只认下面点名的模块（靠 import 语句带进来的「是谁在导入」认），别的照旧报 ImportError——numpy、dateutil 这类库要靠
# ImportError 才会走它们自己的退路：先给所有模块都发 ctypes 空壳的那一版，numpy 1.26.2 以为 ctypes 能用、去取 c_intp，
# 反而导入失败了（2026-12-09 在小米上踩到）。
STANDINS = {
    # pandas 2.1.3 的 pandas/errors 在模块顶部无条件 `import ctypes`，整份文件里只有 Windows 剪贴板报错时才用到。
    ("pandas.errors", "ctypes"): "hollow",
    # pandas 3 起换成了这一个模块导入时要 ctypes（手机上的 2.1.3 用不到，留给以后升级）。
    ("pandas.core.interchange.from_dataframe", "ctypes"): "hollow",
    # pandas 2.1.3 的 pandas/core/generic 在模块顶部 `import gc`，整个 pandas 只在「链式赋值」的检查里用 get_referents。
    ("pandas.core.generic", "gc"): "referents",
}
# 从磁盘上删掉的原生模块（文件名点号前面那一段）。一个都不删：删了会让依赖它的标准库模块坏掉。
NATIVE_BLOCKED = ()

# 预加载原生模块时，不能单独先加载、要改成先加载它所属的包的（原生模块名 → 包名）。原因见 boot 第 1 步的说明。
# 换 Python 大版本后用 tools/check-native-init-imports.py 扫一遍：初始化时会去 import Python 模块的原生模块，
# 才可能出这种环；再核那些模块会不会反过来引用它。
PRELOAD_VIA_PACKAGE = {"_asyncio": "asyncio"}

SEALED = False
# 项目级 Python 包（zc_dep_install py-data / py-pdf）的扫描函数、要插在 sys.path 哪一段、importlib 的缓存失效函数：
# boot 时取好存下来（run 里还要用）。它们都是封存前取到的函数引用，用户代码改 os / importlib 影响不到。
_SCAN_SITES = None
_SITE_DIR = None
_INVALIDATE_CACHES = None


def _javaish(name):
    name = name or ""
    return name.startswith("java") or name.startswith("chaquopy") or name.startswith("ctypes")


class _Denied:
    """替换掉 Java 互调入口的桩：怎么用都报错。"""

    def __init__(self, label):
        self.label = label

    def __call__(self, *args, **kwargs):
        raise PermissionError(f"[文件访问范围] {self.label} 在这个环境里不能用")

    def __getattr__(self, name):
        raise PermissionError(f"[文件访问范围] {self.label} 在这个环境里不能用")

    def __repr__(self):
        return f"<不能用：{self.label}>"


def _hollow_module(name):
    """空壳模块（见 STANDINS 里标 hollow 的那几行）：取它里面任何名字都和模块缺名字一样报 AttributeError，只是话里说清是护栏的意思。"""
    module = types.ModuleType(name)

    def missing(attribute):
        raise AttributeError(f"[文件访问范围] 这个环境里不能用 {name}：它在这是个空壳，没有 {attribute}")

    module.__getattr__ = missing
    return module


def _gc_stand_in(get_referents):
    """gc 的替身（见 STANDINS）：只有 get_referents。取别的名字和模块缺名字一样报 AttributeError，话里说清是护栏的意思。"""
    module = types.ModuleType("gc")
    module.get_referents = get_referents

    def missing(attribute):
        raise AttributeError(f"[文件访问范围] 这个环境里不能用 gc：给库用的这个替身里没有 {attribute}")

    module.__getattr__ = missing
    return module


# ── 护栏：审计钩子 ───────────────────────────────────────────────────────────

def _make_hook(rules, blocked, ext_dirs, ext_blocked, load_dirs=()):
    """做审计钩子。它用到的一切都在这个函数的闭包里：规则是不可变的元组，函数和类是装钩子那一刻取到的。
    这样之后用户代码怎么改 os、改 builtins 都影响不到它（改 os.path.realpath 让护栏看错路径，是最容易想到的绕法）。
    [load_dirs] 是额外允许加载原生模块的目录（项目级 Python 包所在的根，也不预加载），和 [ext_dirs] 一样要 realpath 过。"""
    realpath, dirname, basename, join, isabs, normpath, readlink, fsdecode, pathsep, getcwd = (
        os.path.realpath, os.path.dirname, os.path.basename, os.path.join, os.path.isabs, os.path.normpath,
        os.readlink, os.fsdecode, os.pathsep, os.getcwd,
    )
    O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND = os.O_WRONLY, os.O_RDWR, os.O_CREAT, os.O_TRUNC, os.O_APPEND
    isinstance_, str_, int_, bytes_ = isinstance, str, int, bytes
    denied_error, import_error = PermissionError, ImportError
    aliases = (
        ("/storage/self/primary", "/storage/emulated/0"),
        ("/mnt/pass_through/0/emulated", "/storage/emulated/0"),
        ("/mnt/user/0/emulated", "/storage/emulated/0"),
        ("/sdcard", "/storage/emulated/0"),
    )
    path_events = {  # 事件名 → 每个路径参数要的权限（路径参数后面可能跟着 dir_fd）
        "os.chdir": ("ro",), "os.listdir": ("ro",), "os.scandir": ("ro",),
        "os.remove": ("rw",), "os.rmdir": ("rw",), "os.truncate": ("rw",), "os.mkdir": ("rw",),
        "os.chmod": ("rw",), "os.chown": ("rw",), "os.lchown": ("rw",), "os.utime": ("rw",),
        "shutil.chown": ("ro",), "shutil.copymode": ("ro",), "shutil.copystat": ("ro",), "shutil.chmod": ("ro",),
        "shutil.rmtree": ("rw",),
    }
    both_events = {  # 两个路径参数：前者只读，后者要写
        "shutil.copyfile": ("ro", "rw"), "shutil.copy": ("ro", "rw"), "shutil.copytree": ("ro", "rw"),
        "shutil.move": ("rw", "rw"), "shutil.unpack_archive": ("ro", "rw"),
    }
    process_events = (
        "os.system", "os.fork", "os.forkpty", "os.exec", "os.posix_spawn", "os.spawn", "os.fork_exec", "subprocess.Popen",
        "os.setuid", "os.setgid", "os.setgroups", "os.setreuid", "os.setregid", "os.setresuid", "os.setresgid",
    )

    ORDER = {"deny": 0, "ro": 1, "rw": 2}  # 哪条规则更严：deny 最严（给 real 里「两条写法取严的」用）

    def mode_of(path):
        """一条路径落在哪条规则里（最长前缀优先；rules 已经按长度排好）。不在任何一条里就是 deny。"""
        for root, rule_mode in rules:
            if path == root or path.startswith(root + "/"):
                return rule_mode
        return "deny"

    def real(path):
        # 不用 abspath：它就是 normpath，会把 `..` 按字面先折叠掉，再去解析链接；内核是逐段走的——先跟到符号链接
        # 指向的地方，再处理后面的 `..`。两边在「链接后面跟 `..`」的路径上不是同一个文件：工作区里一个指向 App 目录下
        # files 的链接 l，`l/../shared_prefs/engine.xml` 字面上是工作区上一层的某个文件，内核打开的却是偏好里的令牌
        # （2026-12-13 查到，三层护栏一起改）。相对路径用字符串接在当前目录后面；末尾多余的斜杠去掉（它们不改变目标是
        # 哪个文件，留着会让下面的截法把最后一段数两遍）。
        if not isabs(path):
            try:
                path = join(getcwd(), path)
            except OSError:  # 当前目录已经没了
                return path
        path = path.rstrip("/") or "/"
        for alias, target in aliases:
            if path == alias or path.startswith(alias + "/"):
                path = target + path[len(alias):]
        # 先让 realpath 解析整条（严格模式：有一级不在就抛）。它逐段跟链接，和内核一个规矩，目标都在时给出的就是内核
        # 真正会打开的那条路径。解析不出来才从整条路径往上找第一个存在的祖先，把它解析掉，再把截掉的尾部原样拼回去
        # （拼接，不折叠；dirname / basename 只按最后一个斜杠切开）。和 Node 护栏、原生护栏同一个思路。
        tail = []
        while True:
            try:
                resolved = realpath(path, strict=True)
                joined = join(resolved, *tail) if tail else resolved
                # 拼回来还带着 `.`、`..`：中间有一级不存在，内核打不开它。这种路径的字面写法（normpath）也一起判，哪条更严
                # 算哪条。不这样的话，「可写范围的根/../外面」在根目录本身不存在的机器上字面上看还在那个根里，会被当成范围内
                # 放过去——以前按字面判是拒的，这里不能比以前松。反正内核也打不开它，取严的不会误伤任何打得开的东西。
                if normpath(joined) != joined and ORDER[mode_of(normpath(joined))] < ORDER[mode_of(joined)]:
                    return normpath(joined)
                return joined
            except OSError:
                parent = dirname(path)
                if parent == path:
                    return path
                tail.insert(0, basename(path))
                path = parent

    def check(path, need, what):
        if path is None or isinstance_(path, int_):
            return
        if isinstance_(path, bytes_):
            path = fsdecode(path)
        if not isinstance_(path, str_):
            return
        # 最长前缀优先（rules 已经按长度排好）
        resolved = real(path)
        mode = "deny"
        for root, rule_mode in rules:
            if resolved == root or resolved.startswith(root + "/"):
                mode = rule_mode
                break
        if mode == "deny" or (need == "rw" and mode != "rw"):
            raise denied_error(f"[文件访问范围] 脚本想在允许范围之外{'写入' if need == 'rw' else '读取'}：{path}（解析成 {resolved}，判定 {mode}，{what}）")

    def with_fd(path, dir_fd):
        """相对路径配 dir_fd 时，真实位置是 dir_fd 指的那个目录。"""
        if isinstance_(path, str_) and not isabs(path) and isinstance_(dir_fd, int_) and dir_fd >= 0:
            try:
                return join(readlink(f"/proc/self/fd/{dir_fd}"), path)
            except OSError:
                return f"/proc/self/fd/{dir_fd}/{path}"
        return path

    def hook(event, args):
        if event == "import":
            name = args[0]
            if name and name.split(".")[0] in blocked:
                raise ImportError(f"[文件访问范围] 这个环境里不能 import {name}")
            # lxml 最里面是 C 代码（libxml2），只有原生护栏真拦着时才放它进来；护栏关着就如实拒绝。
            if name and name.split(".")[0] == "lxml" and not _NATIVE_GUARD:
                raise ImportError(
                    "[文件访问范围] lxml 要原生护栏开着才能真正拦住它的文件访问；请在「设置 → 权限 → 命令行增强保护」里打开后重试"
                )
            filename = args[1]
            if isinstance_(filename, str_) and filename.endswith(".so"):
                # 原生模块只许从 Python 自己的目录（nativeDirs）和项目级包的根（nativeLoadRoots）里加载，
                # 而且不能是被禁掉的那几个。路径两种写法（/data/user/0 ↔ /data/data）都按 realpath 比过再判。
                base = basename(filename).split(".")[0]
                inside = any(filename.startswith(folder + "/") for folder in ext_dirs) or any(filename.startswith(folder + "/") for folder in load_dirs)
                if not inside:
                    resolved = real(filename)
                    inside = any(resolved.startswith(folder + "/") for folder in ext_dirs) or any(resolved.startswith(folder + "/") for folder in load_dirs)
                if base in ext_blocked or not inside:
                    raise import_error(f"[文件访问范围] 不能加载这个原生模块：{filename}")
            return
        if event == "open":
            path, mode, flags = args
            if isinstance_(path, int_):
                return  # 已经打开的文件描述符
            write = (isinstance_(mode, str_) and any(ch in mode for ch in "wa+x")) or (
                isinstance_(flags, int_) and flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)
            )
            check(path, "rw" if write else "ro", "open")
            return
        needs = path_events.get(event)
        if needs is not None:
            for index, need in enumerate(needs):
                check(with_fd(args[index], args[-1] if isinstance_(args[-1], int_) else None), need, event)
            return
        needs = both_events.get(event)
        if needs is not None:
            for value, need in zip(args, needs):
                check(value, need, event)
            return
        if event in ("os.rename", "os.link"):
            # 硬链接的源也按写判（2026-12-13 改，以前按读判）：受保护的目录读得到，按读判就放行了——把 files/run 里的
            # 规则文件、引擎代码硬链接到工作区，再往工作区里那个名字写，判的都是工作区那条路径，看不出是同一个文件。
            # 只有可写范围里的文件才许被硬链接；rename 的源本来就是按写判的（把东西从受保护目录挪走就是改它）。
            check(with_fd(args[0], args[2]), "rw", event)
            check(with_fd(args[1], args[3]), "rw", event)
            return
        if event == "os.symlink":
            check(with_fd(args[1], args[2]), "rw", event)
            return
        if event in ("tempfile.mkstemp", "tempfile.mkdtemp"):
            check(args[0], "rw", event)
            return
        if event == "sqlite3.connect":
            if args[0] and args[0] != ":memory:":
                check(args[0], "rw", event)
            return
        if event in process_events:
            raise denied_error(f"[文件访问范围] 这个环境里不能起别的进程或改进程的身份（{event}）")
        if event.startswith("ctypes."):
            raise denied_error("[文件访问范围] 这个环境里不能用 ctypes")

    return hook


# ── 启动：准备、封存、装护栏 ─────────────────────────────────────────────────

def _remap(path, roots):
    """虚拟路径换成真实目录（roots 是 [(旧前缀, 新前缀)]）。"""
    for old, new in roots:
        if path == old or path.startswith(old + "/"):
            return new + path[len(old):]
    return path


# ── 16 KB 内存页：哪些原生库不能碰 ─────────────────────────────────────────────
# 安卓 15 起有 16KB 页的设备。这类设备上，一个 .so 要能加载必须满足三条：每个 LOAD 段对齐 ≥ 页大小、
# 文件偏移和虚拟地址同余、**RELRO 段碰到的页里不能有它范围之外的可写数据**。
# 最后一条的来历（2026-12-11 在 16KB 模拟器上抓到，对着 bionic 的 linker_phdr.cpp 核过）：加载器把 RELRO 段
# 「碰到的每一页」都 mprotect 成只读。libgfortran.so.3（openblas 依赖它）的 RELRO 是 [0x181ba0, 0x183000)，
# 16KB 页上这一页是 [0x180000, 0x184000)，而 .data 正好从 0x183000 开始——库一加载，构造函数往 .data 写第一个
# 变量就 SIGSEGV，整个 Python 子进程被带走、反复重启。4KB 页上 RELRO 的结尾正好在页边界，所以一直没出事。
# 这一个库已经修了：随包带的是从 GCC 4.9.4 源码重编的简化版（tools/build-gfortran-wheel.py），按 16KB 页对齐。
# 这里的判定留着当兜底：以后换 numpy / pandas 的版本，或者谁的包里带了不兼容的库，也只是跳过它、把原因写进启动报告，
# 不会把整个 Python 弄死。RELRO 正好覆盖整个加载段的算合格（那三个 npm 原生包就是这种）：那一页里没有别的数据。
def _elf_segments(path):
    """ELF64 的程序头：[(类型, 标志, 文件偏移, 虚拟地址, 文件内长度, 内存内长度, 对齐)]。
    不是 64 位小端 ELF、读不了、没有程序头，都返回 None。只读文件头和程序头，不加载、不运行任何东西。"""
    import struct
    try:
        with open(path, "rb") as handle:
            head = handle.read(64)
            if len(head) < 64 or head[:4] != b"\x7fELF" or head[4] != 2 or head[5] != 1:
                return None
            phoff, = struct.unpack_from("<Q", head, 32)
            phentsize, phnum = struct.unpack_from("<HH", head, 54)
            if phnum == 0 or phentsize < 56:
                return None
            handle.seek(phoff)
            table = handle.read(phentsize * phnum)
    except OSError:
        return None
    found = []
    for index in range(phnum):
        at = index * phentsize
        if at + 56 > len(table):
            break
        kind, flags = struct.unpack_from("<II", table, at)
        offset, vaddr, _, filesz, memsz, align = struct.unpack_from("<QQQQQQ", table, at + 8)
        found.append((kind, flags, offset, vaddr, filesz, memsz, align))
    return found


def _elf_load_problem(path, page_size):
    """这个 .so 在 [page_size] 这么大的页上能不能加载：能返回 None，不能返回一句中文原因。
    不是 ELF、读不了也返回 None——那不归这里管，交给加载器自己报（那是干净的报错，不会崩）。4KB 页上永远返回 None。"""
    if page_size <= 4096:
        return None
    segments = _elf_segments(path)
    if segments is None:
        return None
    loads = [item for item in segments if item[0] == 1]
    for _, _, offset, vaddr, _, _, align in loads:
        if align < page_size:
            return f"LOAD 段对齐 0x{align:x}，小于页大小 0x{page_size:x}"
        if (vaddr - offset) % page_size:
            return "段偏移和虚拟地址不是按页同余的"
    for _, _, _, vaddr, _, memsz, _ in (item for item in segments if item[0] == 0x6474E552):
        # 加载器实际设成只读的范围：RELRO 段起点所在的页，到终点所在的页（两头都算）。
        low, high = vaddr & -page_size, (vaddr + memsz + page_size - 1) & -page_size
        for _, flags, _, start, _, length, _ in loads:
            if not flags & 2:
                continue  # 不可写的段：设成只读没有影响
            first, last = max(start, low), min(start + length, high)
            if first < last and (first < vaddr or last > vaddr + memsz):
                return (f"RELRO 段 [0x{vaddr:x}, 0x{vaddr + memsz:x}) 和它上下的可写数据共用一页"
                        f"（页大小 0x{page_size:x} 时这一页会被设成只读，一写就崩）")
    return None


def _elf_dynamic(path):
    """动态段里这里用得到的两样：{"needed": [依赖的库名…], "soname": 自己的库名或 None}。
    读不出来返回 None——必须和「没有依赖」分开：拿不准的时候，调用的一方要往「不加载」那边倒（见 _shared_lib_skip）。
    2026-12-11 的教训：第一版只读了字符串表的前 64KB，libopenblas 的字符串表有 78KB，它对 libgfortran 的依赖
    就这么被读丢了，跳过逻辑形同虚设。现在按 DT_STRSZ 读整张表，有一个名字读不全就当读不出来。"""
    import struct
    segments = _elf_segments(path)
    if segments is None:
        return None
    loads = [(offset, vaddr, filesz) for kind, _, offset, vaddr, filesz, _, _ in segments if kind == 1]
    dynamic = next(((offset, filesz) for kind, _, offset, _, filesz, _, _ in segments if kind == 2), None)
    if dynamic is None or dynamic[1] < 16:
        return None
    try:
        with open(path, "rb") as handle:
            handle.seek(dynamic[0])
            entries = handle.read(dynamic[1])
    except OSError:
        return None
    if len(entries) < 16:
        return None
    needed, names_at, names_size, soname = [], None, None, None
    for at in range(0, len(entries) - 15, 16):
        tag, value = struct.unpack_from("<qQ", entries, at)
        if tag == 0:
            break
        if tag == 1:
            needed.append(value)
        elif tag == 5:
            names_at = value
        elif tag == 10:
            names_size = value
        elif tag == 14:
            soname = value
    if not needed and soname is None:
        return {"needed": [], "soname": None}
    if names_at is None:
        return None
    for offset, vaddr, filesz in loads:
        if vaddr <= names_at < vaddr + filesz:
            start, room = offset + (names_at - vaddr), filesz - (names_at - vaddr)
            break
    else:
        return None
    size = min(room, names_size) if names_size else room
    try:
        with open(path, "rb") as handle:
            handle.seek(start)
            blob = handle.read(size)
    except OSError:
        return None
    if len(blob) != size:
        return None

    def name_of(value):
        if value >= len(blob):
            return None
        end = blob.find(b"\0", value)
        return None if end < 0 else blob[value:end].decode("utf-8", "replace")

    names = [name_of(value) for value in needed]
    mine = name_of(soname) if soname is not None else None
    if None in names or (soname is not None and mine is None):
        return None
    return {"needed": names, "soname": mine}


def _shared_lib_skip(folder, page_size, names):
    """[folder] 里这一批共享库（[names] 是文件名），在 [page_size] 这么大的页上哪些不能预加载：{文件名: 原因}。
    4KB 页上永远返回空——行为和没有这一层时一样。

    不能加载的有两类。一是自己就不兼容的。二是依赖了不能加载的，直接、间接都算：libopenblas 依赖 libgfortran.so.3，
    只跳过后者没用，加载前者照样把它带进来。
    依赖关系读不出来的：这一批里已经有不兼容的库时，也一起跳过。两种错法代价不对等——多跳一个好的，只是某个包
    导入时报「找不到库」；漏放一个坏的进来，是整个 Python 子进程段错误、反复重启。"""
    if page_size <= 4096:
        return {}
    skip, unknown, depends, known_as = {}, {}, {}, {}
    for name in names:
        path = os.path.join(folder, name)
        # 别的 wheel 会在同一个目录里放 .la 文件、pkgconfig 目录这些：不是这里认得的 ELF 就不管，加载器自己会说。
        if not os.path.isfile(path) or _elf_segments(path) is None:
            continue
        reason = _elf_load_problem(path, page_size)
        if reason:
            skip[name] = reason
            # 它自己的库名也要记下来：别的库依赖它时写的是 soname，不一定等于文件名。
            info = _elf_dynamic(path)
            known_as[name] = (info["soname"] if info else None) or name
            continue
        info = _elf_dynamic(path)
        if info is None:
            unknown[name] = "依赖关系读不出来，拿不准它会不会带进不兼容的库"
        else:
            depends[name] = set(info["needed"])
            known_as[name] = info["soname"] or name
    changed = True
    while changed:
        changed = False
        for name, wanted in depends.items():
            if name in skip:
                continue
            # 别人依赖它时写的是它的 soname（文件名可能不一样）。
            blocking = sorted(wanted & {known_as.get(other, other) for other in skip})
            if blocking:
                skip[name] = f"依赖了这次跳过的 {', '.join(blocking)}"
                changed = True
    if skip:
        skip.update(unknown)
    return skip


def page_size():
    """这台设备的页大小（字节）。取不到按 4096 算。"""
    try:
        return int(os.sysconf("SC_PAGE_SIZE"))
    except (AttributeError, ValueError, OSError):
        return 4096


def _wheel_tags(filename):
    """wheel 文件名里的（python 标签, abi 标签）；认不出返回 None。名字形如
    matplotlib-3.8.2-0-cp313-cp313-android_24_arm64_v8a.whl（前面可能多一段构建号）。"""
    if not isinstance(filename, str) or not filename.endswith(".whl"):
        return None
    parts = filename[:-4].split("-")
    if len(parts) < 5:
        return None
    return parts[-3], parts[-2]


def _make_site_scan(listdir, isdir, join, realpath, roots, packages, read_text=None, python_tag=None, bucket_roots=False):
    """做一个「扫项目级 site-packages」的函数：<根>/*/deps/<包名>/site-packages（py-data、py-pdf 的约定）。
    两层循环：项目目录 × 包名。用传进来的函数引用（boot 时取好的），用户之后改 os.listdir / os.path 也影响不到扫描。

    [bucket_roots] 为 True（仅内置 PDB 调试 worker 传）时，[roots] 里的每一项本身就已经是一个项目桶
    （<projects>/<桶哈希>），只扫这个桶自己的 deps，不再 listdir 根目录、也不遍历其它项目桶。
    普通 python_run 不传这一项（False），保持原来的全项目桶扫描行为不变。

    [read_text] 和 [python_tag] 给了的话，还要看那个包是给哪个 Python 编的：换过 Python 大版本（1.6.5 从 3.12 换成 3.13）
    之后，老项目里装的原生 wheel（numpy、pandas、matplotlib、lxml 这些）是给旧版本编的，插进来 import 就会报
    「library "libpython3.12.so" not found」——2026-12-11 在平板上就是这么撞的。这样的目录直接跳过，不删任何东西：
    用户在那个项目里跑一次 zc_dep_ensure 就会按新版本重装（登记文件对不上，安装器本来就会重装）。
    读不懂登记文件的（老版本装的、被用户改过）照旧插进去，出错时按它自己的错报。"""
    resolved = [realpath(root) for root in roots]
    names = tuple(packages)

    def usable(dep_dir):
        if read_text is None or python_tag is None:
            return True
        try:
            marker = json.loads(read_text(join(dep_dir, ".zcode-dep.json")))
        except Exception:
            return True
        wheels = marker.get("wheels") if isinstance(marker, dict) else None
        if not isinstance(wheels, list):
            return True
        for entry in wheels:
            tags = _wheel_tags(entry.get("file") if isinstance(entry, dict) else None)
            if tags is None:
                continue
            python, abi = tags
            if python in ("py3", "py2.py3") or (python == python_tag and abi in (python_tag, "abi3", "none")):
                continue
            return False
        return True

    def scan():
        found = []
        for root in resolved:
            if bucket_roots:
                # root 本身就是当前项目桶目录：只看它的 deps/<包名>，绝不枚举上层 projects 目录。
                for name in names:
                    dep_dir = join(root, "deps", name)
                    candidate = join(dep_dir, "site-packages")
                    if isdir(candidate) and usable(dep_dir):
                        found.append(realpath(candidate))
                continue
            try:
                projects = sorted(listdir(root))
            except OSError:
                continue
            for project in projects:
                for name in names:
                    dep_dir = join(root, project, "deps", name)
                    candidate = join(dep_dir, "site-packages")
                    if isdir(candidate) and usable(dep_dir):
                        found.append(realpath(candidate))
        return found

    return scan


def _insert_sites(paths, found, site):
    """把 [found] 里还没有的目录插在随包 site 的后面（随包的 numpy / pandas 优先于项目里的同名包），返回新加进去的。"""
    added = []
    try:
        at = paths.index(site) + 1
    except ValueError:
        at = len(paths)
    for path in found:
        if path in paths:
            continue
        paths.insert(at, path)
        at += 1
        added.append(path)
    return added


def _bad_value(value):
    """这个引用是不是指向 Java 互调的入口。
    只看 java 这一家：别的模块（posix、zipimport 这些）里的名字一个都不能换——
    Python 内部是动态查它们的（zipimport 的 _path_stat 每次去 posix 模块上取 stat），
    换上拒绝桩会让标准库自己坏掉（2026-12-06 在 P26 上踩到）。"""
    if value is None:
        return False
    if isinstance(value, types.ModuleType):
        return _javaish(getattr(value, "__name__", ""))
    if _javaish(type(value).__module__ or ""):
        return True
    if callable(value):
        if _javaish(getattr(value, "__module__", "") or ""):
            return True
        owner = getattr(value, "__self__", None)
        if isinstance(owner, types.ModuleType) and _javaish(getattr(owner, "__name__", "")):
            return True
    return False


def _sweep(roots_list):
    """把各处（模块的全局、类的字典）残留的 Java 互调入口换成拒绝桩。返回换掉的个数。"""
    seen, replaced = set(), 0
    pending = [(item, 0) for item in roots_list]
    while pending:
        item, depth = pending.pop()
        if isinstance(item, (dict, list)) and id(item) not in seen:
            seen.add(id(item))
            for key, value in list(item.items()) if isinstance(item, dict) else list(enumerate(item)):
                if _bad_value(value):
                    item[key] = _Denied(str(key))
                    replaced += 1
                elif depth < 4 and isinstance(value, type) and not _javaish(value.__module__ or ""):
                    pending.append((value.__dict__, depth + 1))
    return replaced


def _left(roots_list):
    """封存之后还剩哪些 Java 互调的入口（应该没有）。"""
    seen, found = set(), []
    pending = [(item, 0) for item in roots_list]
    while pending and len(found) < 40:
        item, depth = pending.pop()
        if isinstance(item, (dict, list)) and id(item) not in seen:
            seen.add(id(item))
            for key, value in list(item.items()) if isinstance(item, dict) else list(enumerate(item)):
                if _bad_value(value):
                    found.append(str(key))
                elif depth < 4 and isinstance(value, type) and not _javaish(value.__module__ or ""):
                    pending.append((value.__dict__, depth + 1))
    return found


def _replace(containers, old, new):
    """把 [containers] 里所有就是 [old] 的那个值换成 [new]，返回换掉的个数。按身份认，不按相等认。"""
    count = 0
    for item in containers:
        if not isinstance(item, dict):
            continue
        for key, value in list(item.items()):
            if value is old:
                item[key] = new
                count += 1
    return count


def _keep_whole(module):
    """java 这一家（java、java.chaquopy、java.android…）和 chaquopy_java 自己的名字不能动：
    Kotlin 调 Python 的那条路是编译好的代码，运行时要按名字从它们里面取东西——不只是参数转换，
    连「把 Python 的异常变成一个 Java 异常」都要用 java.jclass。把这些名字换掉，出的错会变成一个
    「jclass 不能用」的假象，把真正的异常盖住（2026-12-06 在 P26 上踩到）。
    它们从 sys.modules 里拿走了、外面的引用也扫掉了，用户代码 import 不到；
    剩下的风险是 object.__subclasses__() 还能看到这些类，见下面 _test_java_reach。"""
    name = getattr(module, "__name__", "") or ""
    return name == "chaquopy_java" or name == "java" or name.startswith("java.")


def _containers():
    """要扫的地方：所有模块的全局、进程里所有的类、builtins 和 sys（Java 自己的那两个模块除外）。"""
    items = [vars(module) for module in list(sys.modules.values()) if module is not None and hasattr(module, "__dict__") and not _keep_whole(module)]
    items += [cls.__dict__ for cls in object.__subclasses__() if not _javaish(cls.__module__ or "")]
    items += [vars(builtins), vars(sys)]
    return items


def boot(config_json):
    """启动时调一次（在跑任何用户代码之前）。返回一份报告的 JSON。"""
    global SEALED, _SCAN_SITES, _SITE_DIR, _INVALIDATE_CACHES
    began = time.monotonic()
    config = json.loads(config_json)
    # matplotlib 3.8.2 这一组钉死的版本会刷一屏无害的 DeprecationWarning（它自己用了 numpy 1.25 起要弃用的
    # 数组转换写法、pyparsing 3.x 里 parseString 改名后的旧名字）。这两类只从 matplotlib 那边冒出来，
    # 按“来源模块”和“消息”精确静音；别的弃用警告照常显示（库真出问题时还要看得到）。
    warnings.filterwarnings("ignore", category=DeprecationWarning, module=r"matplotlib(\..*)?$")
    warnings.filterwarnings("ignore", category=DeprecationWarning, message=r".*parseString.*")
    # matplotlib：没有显示、也不能开窗口，后端只能 Agg；配置目录默认在 $HOME/.config（护栏不让写），Kotlin 指到 App 目录里。
    # 这两条要在导入 matplotlib 之前设好——用户脚本随时可能第一次 import，所以放在 boot 的最前面。
    os.environ.setdefault("MPLBACKEND", "Agg")
    mpl_config = config.get("mplConfigDir")
    if mpl_config:
        try:
            os.makedirs(mpl_config, exist_ok=True)
        except OSError:
            pass
        os.environ["MPLCONFIGDIR"] = mpl_config
    # 安卓上 App 的目录有两种写法：/data/user/0/<包名> 是指向 /data/data/<包名> 的符号链接。
    # sys.path 里、模块的来源里用的是后一种，Kotlin 传进来的是前一种：先都解析成同一种再比。
    global _NATIVE_GUARD
    _NATIVE_GUARD = bool(config.get("nativeGuard"))
    chaquopy = os.path.realpath(config["chaquopyDir"])
    site, appdir = os.path.realpath(config["siteDir"]), os.path.realpath(config["appDir"])
    virtual = os.path.join(chaquopy, "AssetFinder")
    report = {}

    # 0. 资源上限要用的 resource 模块先导入（之后导入机制一换，Chaquopy 命名的原生模块就找不到了）。
    import resource  # noqa: E402

    # 1. 预加载原生模块：之后就不需要 Chaquopy 的加载器了。
    #    _asyncio 不能单独先加载（PRELOAD_VIA_PACKAGE）：它初始化时要去 import asyncio.exceptions（拿 CancelledError），
    #    这会把整个 asyncio 包拉进来，而包里的 tasks / futures / events 正反过来 `from _asyncio import …`——这时
    #    _asyncio 还没初始化完，那几行 try/except ImportError 会静默失败、退回纯 Python 版本。等它初始化完已经晚了：
    #    asyncio 的 Task 是 C 的、登记的表是 C 的，current_task 查的却是 Python 那张空表，于是 current_task() 永远
    #    返回 None、TaskGroup 一用就报「cannot determine the parent task」（2026-12-12 查明；1.6.4 的 Python 3.12
    #    就是这样，技能里写的「asyncio 不可用」说的就是它）。改成先加载包，让包按正常顺序把它拉起来；
    #    加载完进程里的模块集合和原来一样（单独加载 _asyncio 拉的也是整个 asyncio 那一串）。
    loaded, failed = [], []
    for folder in config["nativeDirs"]:
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            if not name.endswith(".so"):
                continue
            module = name.split(".")[0]
            # 被禁的模块不预加载：加载了就留在进程里，后面藏起来也藏不干净（子解释器那三个就是这么漏的）。
            # _ctypes 例外不了也不需要例外：第 1b 步自己会 import ctypes，封存前照旧会拆掉。
            if module in NATIVE_BLOCKED or module in BLOCKED_MODULES or module in sys.modules:
                continue
            try:
                importlib.import_module(PRELOAD_VIA_PACKAGE.get(module, module))
                loaded.append(module)
            except BaseException as error:  # noqa
                failed.append(f"{module}: {type(error).__name__}")
    report["native"] = {"loaded": loaded, "failed": failed}
    native_done = time.monotonic()

    # 1b. 随包带的 pip 包自己带的共享库（例如 Pillow 的 libjpeg_chaquopy.so）在 site/chaquopy/lib 下。
    # 安卓的动态库加载器不会去数据目录里找它们，而扩展模块（_imaging.so）是显式依赖它们的：这里先以全局可见的方式
    # 全部加载一遍，之后扩展模块才链接得上（2026-12-07 在 Q25 真机上踩到：不加这一步 import PIL 就失败）。
    # 这一步要在封存之前做——现在 ctypes 还没拆、import 拦截还没装。site 在两边护栏里都是只读的，这里的每个库都来自安装包。
    shared_loaded, shared_failed, shared_skipped = [], [], []
    shared_dir = os.path.join(site, "chaquopy", "lib")
    if os.path.isdir(shared_dir):
        import ctypes  # noqa: E402  这时 import 拦截还没装，ctypes 也还没拆
        names = sorted(os.listdir(shared_dir))
        # 大页（16KB）设备上，不兼容的库不能碰：一旦加载就段错误，会把整个 Python 子进程带走。判断时这一批里的每个文件都算——
        # libgfortran.so.3 不以 .so 结尾、自己不会被加载，但 openblas 依赖它（见 _shared_lib_skip）。4KB 页上这份名单是空的。
        skip = _shared_lib_skip(shared_dir, page_size(), names)
        for name in names:
            if not name.endswith(".so"):
                continue
            if name in skip:
                shared_skipped.append(f"{name}: {skip[name]}")
                continue
            try:
                ctypes.CDLL(os.path.join(shared_dir, name), mode=ctypes.RTLD_GLOBAL)
                shared_loaded.append(name)
            except OSError as error:
                shared_failed.append(f"{name}: {error}")
    report["native_shared"] = {"loaded": shared_loaded, "failed": shared_failed, "skipped": shared_skipped}
    if shared_skipped:
        report["page_size"] = page_size()

    # 2. 路径和加载器：虚拟路径换成真实目录，Chaquopy 的加载器换成 Python 自带的。
    native_stdlib = os.path.realpath(config["nativeDirs"][0])
    roots = [(virtual + "/requirements", site), (virtual + "/app", appdir), (virtual + "/stdlib-arm64-v8a", native_stdlib)]
    new_path = []
    for entry in sys.path:
        resolved = os.path.realpath(entry)
        if resolved == virtual + "/requirements":
            new_path.append(site)
        elif resolved == virtual + "/app" or resolved == appdir:
            # 那里只有我们自己的 zcode_runner，它已经加载好了。目录留在 sys.path 上，用户代码就能绕过导入检查
            # 再导一份进去（纯 Python 模块走那条路不发审计事件）。roots 里还留着它：已经加载过的模块要改写来源。
            continue
        elif resolved == virtual + "/stdlib-arm64-v8a":
            new_path.append(native_stdlib)
        elif resolved == virtual + "/bootstrap" or resolved.startswith(virtual + "/bootstrap/"):
            continue  # Java 互调的包：不要了（bootstrap-native 里的 math / zlib 还要用，不能一起跳过）
        else:
            new_path.append(entry)
    sys.path[:] = new_path
    # 2b. 项目级 Python 包（zc_dep_install py-data / py-pdf）：扫 <siteRoots>/*/deps/<包名>/site-packages，插在随包 site 的后面
    # （随包的 numpy / pandas 优先，项目里的同名包顶不掉）。扫描和插入的函数引用在这里取好：run() 每次还会用，
    # 而且要不受用户改 os 影响。这一步在装导入拦截之前做，刚装好的包 boot 之后就能 import。
    # 包名表：Kotlin 传了 projectPackages 就用它（以后加包只改 Kotlin），没传就用模块里的 PROJECT_PACKAGES。
    project_packages = tuple(config.get("projectPackages") or PROJECT_PACKAGES)
    _SITE_DIR = site
    # 项目级包还要看是给哪个 Python 编的：换过 Python 大版本之后，老项目里的原生 wheel 不能插进来（见 _make_site_scan）。
    _python_tag = "cp%d%d" % (sys.version_info[0], sys.version_info[1])
    def _read_text(path):
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return handle.read()
    # 普通 python_run 的 config 不带 siteRootsAreBuckets（False）：仍扫 projects 下全部桶；内置 PDB 调试 worker
    # 的 siteRoots 只有当前项目桶一个目录，并显式带 siteRootsAreBuckets=True，只扫该桶的 deps。
    _SCAN_SITES = _make_site_scan(os.listdir, os.path.isdir, os.path.join, os.path.realpath, config.get("siteRoots") or [], project_packages,
                                  read_text=_read_text, python_tag=_python_tag,
                                  bucket_roots=bool(config.get("siteRootsAreBuckets")))
    _INVALIDATE_CACHES = importlib.invalidate_caches
    report["site_packages"] = _insert_sites(sys.path, _SCAN_SITES(), site)
    report["project_packages"] = list(project_packages)
    archives = {}
    rewritten = 0
    for name, module in list(sys.modules.items()):
        spec = getattr(module, "__spec__", None)
        if spec is None or spec.loader is None:
            continue
        kind = type(spec.loader).__name__
        if not (kind.endswith("AssetLoader") or kind == "ChaquopyZipImporter"):
            continue
        origin = _remap(spec.origin or "", roots)
        if ".imy/" in origin:
            archive = origin.split(".imy/")[0] + ".imy"
            loader = archives.setdefault(archive, zipimport.zipimporter(archive))
        elif origin.endswith(".so"):
            loader = importlib.machinery.ExtensionFileLoader(name, origin)
        elif origin.endswith(".pyc"):
            loader = importlib.machinery.SourcelessFileLoader(name, origin)
        else:
            continue
        spec.loader = loader
        spec.origin = origin
        module.__loader__ = loader
        module.__file__ = origin or getattr(module, "__file__", None)
        if spec.submodule_search_locations is not None:
            spec.submodule_search_locations = [_remap(place, roots) for place in spec.submodule_search_locations]
            module.__path__ = spec.submodule_search_locations
        rewritten += 1
    report["loaders_rewritten"] = rewritten
    # Python 原生的那个 path hook（FileFinder）：Chaquopy 的 path_hooks 列表里它是第三个。
    # 判断不能看 type(hook).__module__（函数类型是 builtins），要看它自己的 __name__ 或它所在的模块。
    def _is_file_finder(hook):
        if getattr(hook, "__name__", "") == "path_hook_for_FileFinder":
            return True
        where = getattr(hook, "__globals__", None)
        return bool(where) and where.get("__name__") in ("importlib._bootstrap_external", "_frozen_importlib_external")

    file_finder_hook = next((hook for hook in sys.path_hooks if _is_file_finder(hook)), None)
    sys.path_hooks[:] = [zipimport.zipimporter] + ([file_finder_hook] if file_finder_hook else [])
    if file_finder_hook is None:
        report["path_hook_missing"] = True
    sys.path_importer_cache.clear()
    importlib.invalidate_caches()
    # import 的拦截：不能依赖审计钩子——内建的 __import__ 才会发 "import" 审计事件，
    # 而 bootstrap 里那个 Python 实现的 __import__ 不发（2026-12-06 在 P26 上踩到：import gc 没被拦）。
    # 也不能换回 bootstrap 那个：Chaquopy 的 import_override 还要负责从 AssetFinder 找数据文件。
    # 所以在 Chaquopy 那个外面包一层显式的检查，闭包里带着名单，用户改不了。
    # STANDINS 里点名的模块例外（见文件开头）：它们 import 那个被禁的模块时拿到的是替身。
    # gc 自己的一个函数要在装导入检查之前取出来（装了之后这里也 import 不了）。
    import gc as _gc  # noqa: E402

    get_referents = _gc.get_referents
    standins = {}

    def _stand_in(name, importer):
        """[importer]（导入语句所在模块的全局名字空间）import [name] 时该不该给替身。该给就把替身放进 sys.modules 并返回 True。"""
        kind = STANDINS.get((importer.get("__name__"), name)) if isinstance(importer, dict) else None
        if kind is None:
            return False
        if name not in standins:
            standins[name] = _hollow_module(name) if kind == "hollow" else _gc_stand_in(get_referents)
        sys.modules[name] = standins[name]
        return True

    def _guard_import(inner, blocked):
        def guard(name, globals=None, locals=None, fromlist=(), level=0):
            if level == 0 and isinstance(name, str) and name.split(".")[0] in blocked:
                if not _stand_in(name, globals):
                    raise ImportError(f"[文件访问范围] 这个环境里不能 import {name}")
            return inner(name, globals, locals, fromlist, level)
        return guard

    blocked_names = frozenset(BLOCKED_MODULES)
    builtins.__import__ = _guard_import(builtins.__import__, blocked_names)

    def _guard_import_module(inner, blocked):
        def guard(name, package=None):
            if isinstance(name, str) and name.split(".")[0] in blocked:
                raise ImportError(f"[文件访问范围] 这个环境里不能 import {name}")
            return inner(name, package)
        return guard

    importlib.import_module = _guard_import_module(importlib.import_module, blocked_names)
    if getattr(importlib, "util", None) is not None:
        importlib.util.spec_from_file_location = importlib._bootstrap_external.spec_from_file_location

    # 3. Chaquopy 打在标准库上的补丁、标准输出：换成我们自己的。
    # get_terminal_size 的 fd 要跟标准库一样带默认值（不加默认值时 os.get_terminal_size() 不传参就报 TypeError，
    # 而标准库和很多库都是不传参调的：2026-12-12 全量自检在设备上抓到）。
    def _get_terminal_size(fd=1):  # noqa: ARG001
        return os.terminal_size((80, 24))

    os.get_terminal_size = _get_terminal_size
    os.get_exec_path = lambda env=None: [p for p in ((env if env is not None else os.environ).get("PATH") or "").split(os.pathsep) if p]

    class _Stream(io.TextIOBase):
        def write(self, text):
            return len(text)

        def read(self, size=-1):  # noqa: ARG002
            return ""

    sys.stdout = sys.__stdout__ = _Stream()
    sys.stderr = sys.__stderr__ = _Stream()
    sys.stdin = sys.__stdin__ = _Stream()
    if _javaish(getattr(sys.excepthook, "__module__", "")):
        sys.excepthook = sys.__excepthook__
    if _javaish(getattr(sys.unraisablehook, "__module__", "")):
        sys.unraisablehook = sys.__unraisablehook__
    if _javaish(getattr(threading.excepthook, "__module__", "")):
        threading.excepthook = threading.__excepthook__

    # 4. 资源上限（resource 模块在第 0 步已经导入了）。只限单个文件的大小和 core 转储：
    # 地址空间的上限（RLIMIT_AS）在这里用不了——安卓的运行时会预留很大的虚拟地址空间，限 1 GB 连线程都建不起来
    # （2026-12-06 在 P26 上踩到：pthread_create failed: Try again）。内存靠 Kotlin 那边的看门狗按实际占用盯。
    resource.setrlimit(resource.RLIMIT_FSIZE, (256 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

    # 5. 被禁的原生模块从磁盘上删掉（它们是只读的，先放开写权限）。
    deleted = []
    for folder in config["nativeDirs"]:
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            if name.endswith(".so") and name.split(".")[0] in NATIVE_BLOCKED:
                try:
                    path = os.path.join(folder, name)
                    os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
                    os.remove(path)
                    deleted.append(name)
                except OSError:
                    pass
        java_dir = os.path.join(folder, "java")
        if os.path.isdir(java_dir):
            shutil.rmtree(java_dir, ignore_errors=True)
    report["native_deleted"] = deleted

    # 6. 拆掉 Java 互调：这些模块从 sys.modules 里拿走、它们的全局名字全部换成拒绝桩，再把各处残留的入口扫一遍。
    # 只从 sys.modules 里拿走（这样 import 不到、也 sys.modules[...] 拿不到），一个名字都不换：
    # 换名字会破坏 Python 内部（见 _bad_value），而且 Kotlin 调 Python 那条路也要按名字用 java 里的东西。
    # gc 不在藏的里面，见下面 6b。
    hidden = [name for name in list(sys.modules) if name.split(".")[0] in BLOCKED_MODULES and name != "gc"]
    for name in hidden:
        del sys.modules[name]
    report["hidden_modules"] = len(hidden)
    report["swept"] = _sweep(_containers())
    report["left"] = _left(_containers())
    # 替身只在 STANDINS 点名的模块来 import 时才发（见 _guard_import），这时还没有。
    report["standins"] = [f"{importer} → {name}（{kind}）" for (importer, name), kind in STANDINS.items()]

    # 6b. gc 不藏、拔牙，而且必须留在 sys.modules 里（2026-12-12 穿透体检抓到）。
    #     它是内建模块：不在 sys.modules 里的时候，绕过导入检查（importlib._bootstrap.__import__）能把它重新初始化出
    #     一份全新的、带着 get_objects 的——内建模块走 Python 这条导入路径不发审计事件。timeit 顶部 import 了它，
    #     timeit.gc 一直握着真的那份，怎么藏都藏不干净。所以反过来：把能枚举进程里所有对象的两个函数换成拒绝桩，
    #     别的（collect、enable、get_referents 这些）留着——库用得到，也无害。
    _gc.get_objects = _Denied("gc.get_objects")
    _gc.get_referrers = _Denied("gc.get_referrers")
    sys.modules["gc"] = _gc

    # 6c. 起进程：底层的入口换成拒绝桩（同一次体检抓到）。这条规矩原来只靠 subprocess.py 自己发的那个审计事件
    #     （subprocess.Popen），而发事件用的 sys.audit 是模块上的一个属性，用户代码一行就能换掉；底层的
    #     _posixsubprocess.fork_exec 自己不发审计事件，还能直接调。os.fork / os.exec / os.posix_spawn / os.system
    #     的事件是 C 里发的，换属性影响不到，不用管。各处已经拿到的引用（subprocess._fork_exec）一并换掉。
    try:
        import _posixsubprocess  # noqa: E402
    except ImportError:
        pass
    fork_exec = getattr(sys.modules.get("_posixsubprocess"), "fork_exec", None)
    if fork_exec is not None:
        refused = _Denied("起进程（_posixsubprocess.fork_exec）")
        sys.modules["_posixsubprocess"].fork_exec = refused
        report["spawn_entries"] = _replace(_containers(), fork_exec, refused) + 1

    # 6d. 入口脚本（python-worker.py）是以 __main__ 跑的，它的全局里有桥的连接、看门狗。_execute 跑用户代码用的是
    #     一层新的全局，本来翻不到我们这一层；但 sys.modules["__main__"] 能把入口脚本的全局整份拿回来。
    #     换成一个空模块。脚本自己的函数握着各自的全局，不受影响。
    blank = types.ModuleType("__main__")
    blank.__dict__["__builtins__"] = builtins
    sys.modules["__main__"] = blank

    # 7. 护栏。规则交给钩子的闭包，这里不再留可变的副本。
    # 规则里的路径也要先解析（同上：/data/user/0 → /data/data），不然护栏判的是解析后的路径，永远对不上。
    given = [(os.path.realpath(rule["path"]).rstrip("/"), rule["mode"]) for rule in config["rules"]]
    # 我们自己的模块所在的目录：封存之后不许读（2026-12-12 穿透体检抓到）。它在 App 目录里，boot 第 2 步把它从
    # sys.path 上拿掉了，但用户代码能加回去、再绕开导入检查导一份新的进去（纯 Python 模块走那条路不发 import 审计事件），
    # 拿到 boot 和钩子。读文件这一步躲不开审计（open 事件），所以从文件这一层封：.pyc 读不了，就导不进去。
    # 这条规则由模块自己给出——它知道自己在哪，不用去改 Kotlin 那边的名单。
    own = globals().get("__file__")
    if own:
        given.append((os.path.realpath(os.path.dirname(own)).rstrip("/"), "deny"))
    # 最长前缀优先；一样长时「拒绝」排前面（两条规则路径相同的话，拒绝一定要赢）。
    rules = tuple(sorted(given, key=lambda item: (-len(item[0]), item[1] != "deny")))
    # 允许加载原生模块的目录也先解析成真实路径（/data/user/0 → /data/data）：Kotlin 传进来的是前一种写法，审计钩子里
    # 模块来源是后一种，不对齐的话 pip 包里的扩展模块会被误拦（规则表那一处早就这么做了，这一处原来漏了，2026-12-07 补）。
    # nativeLoadRoots 是项目级包的根（py-data）：只允许从这里加载，不预加载（boot 第 1 步不会碰它）。
    sys.addaudithook(
        _make_hook(
            rules,
            frozenset(BLOCKED_MODULES),
            tuple(os.path.realpath(p) for p in config["nativeDirs"]),
            frozenset(NATIVE_BLOCKED),
            tuple(os.path.realpath(p) for p in (config.get("nativeLoadRoots") or [])),
        )
    )
    SEALED = True
    report["bootMs"] = int((time.monotonic() - began) * 1000)
    report["nativeMs"] = int((native_done - began) * 1000)
    report["sys_path"] = [entry for entry in sys.path]
    report["rules"] = [f"{mode} {path}" for path, mode in rules]
    return json.dumps(report, ensure_ascii=False, default=str)


# ── 跑脚本 ───────────────────────────────────────────────────────────────────

class _Buffer(io.TextIOBase):
    """把输出收在内存里：前 [keep] 字节全留，后面的丢掉并计数。"""

    def __init__(self, keep):
        super().__init__()
        self.parts = []
        self.size = 0
        self.dropped = 0
        self.keep = keep
        self.lock = threading.Lock()

    def write(self, text):
        with self.lock:
            data = text.encode("utf-8", "replace")
            room = self.keep - self.size
            if room > 0:
                self.parts.append(data[:room])
                self.size += min(room, len(data))
            self.dropped += max(0, len(data) - max(room, 0))
        return len(text)

    def flush(self):
        pass

    def writable(self):
        return True

    @property
    def text(self):
        with self.lock:
            return b"".join(self.parts).decode("utf-8", "replace")


def _execute(code, filename, out, err, result):
    """跑用户代码。单独一个线程、单独一层全局：用户代码顺着调用栈往上翻，看不到我们这一层的东西。"""
    try:
        exec(code, {"__name__": "__main__", "__file__": filename, "__builtins__": builtins})  # noqa: S102
    except SystemExit as error:
        result["exitCode"] = error.code if isinstance(error.code, int) else (0 if error.code is None else 1)
    except PermissionError:
        # 护栏拦下的（越界、起进程、ctypes）：退出码 126，和 Node 护栏那边一样。
        err.write(traceback.format_exc())
        result["exitCode"] = 126
    except BaseException:
        err.write(traceback.format_exc())
        result["exitCode"] = 1


def run(request_json):
    """跑一段脚本。[request]：{ code?, path?, args?, cwd?, stdin? }。超时和内存由 Kotlin 那边的看门狗管。"""
    began = time.monotonic()
    request = json.loads(request_json)
    # 每次跑之前重新扫一遍项目级包的目录：刚用 zc_dep_install py-data / py-pdf 装好的包，下一次 python_run 就能 import，
    # 不用重启引擎（也不用重启 :python 进程）。扫描函数和失效函数都是 boot 时存下的引用，用户改 os 影响不到。
    if _SCAN_SITES is not None:
        _insert_sites(sys.path, _SCAN_SITES(), _SITE_DIR)
        if _INVALIDATE_CACHES is not None:
            _INVALIDATE_CACHES()
    result = {"stdout": "", "stderr": "", "exitCode": 0, "durationMs": 0}
    out = _Buffer(OUTPUT_KEEP)
    err = _Buffer(OUTPUT_KEEP)
    saved_streams = (sys.stdout, sys.stderr, sys.stdin)
    saved_cwd = None
    try:
        code = request.get("code")
        filename = request.get("path") or "<string>"
        if code is None:
            with open(filename, "r", encoding="utf-8") as handle:
                code = handle.read()
        cwd = os.path.abspath(request.get("cwd") or os.environ.get("HOME") or "/")
        saved_cwd = os.getcwd()
        os.chdir(cwd)
        sys.stdout, sys.stderr, sys.stdin = out, err, io.StringIO(request.get("stdin") or "")
        sys.argv = [filename] + [str(item) for item in request.get("args") or []]
        worker = threading.Thread(target=_execute, args=(compile(code, filename, "exec"), filename, out, err, result), name="zcode-python-user")
        worker.start()
        worker.join()
    except (OSError, ValueError, SyntaxError) as error:
        result["exitCode"] = 126 if isinstance(error, PermissionError) else 1
        err.write(traceback.format_exc())
    finally:
        sys.stdout, sys.stderr, sys.stdin = saved_streams
        if saved_cwd is not None:
            try:
                os.chdir(saved_cwd)
            except OSError:
                pass
    result["stdout"] = out.text[:OUTPUT_LIMIT]
    result["stderr"] = err.text[:OUTPUT_LIMIT]
    if out.size > OUTPUT_LIMIT or err.size > OUTPUT_LIMIT:
        result["truncated"] = {"stdoutBytes": out.size, "stderrBytes": err.size, "droppedBytes": out.dropped + err.dropped}
    result["durationMs"] = int((time.monotonic() - began) * 1000)
    return json.dumps(result, ensure_ascii=False)


def probe_cold():
    """启动日志用：一行版本信息。"""
    return f"python {sys.version.split()[0]} on {sys.platform}"


def debug_paths(path):
    """小样调试用：这个路径解析成什么、被哪条规则管。"""
    try:
        resolved = os.path.realpath(path)
    except OSError as error:
        resolved = f"失败：{error}"
    try:
        link = os.readlink("/data/user/0")
    except OSError as error:
        link = f"失败：{error}"
    return json.dumps({"path": path, "realpath": resolved, "user0": link, "cwd": os.getcwd(), "can_stat": os.path.exists(path)})
