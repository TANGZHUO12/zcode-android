#!/usr/bin/env python3
"""Python 这一层护栏的「穿透体检」：在手机的真环境里（封存之后）把能想到的绕法逐条试一遍。

在电脑上跑（诊断包，走 Python 桥）：
    ZCODE_DEVICE=emu-16k node tools/python-device-check.mjs guard

为什么要它：护栏这一层是好几种机制叠起来的（导入检查、审计钩子、把被禁的模块藏起来或者拔牙）。每换一次 Python
大版本，模块会改名、会新增——3.12 的 _xxsubinterpreters 到 3.13 改成了 _interpreters，名单没跟着改，就开了一个
没有护栏的子解释器。只测「import ctypes 会被拒」不够，要按「想绕的人会怎么试」来测。

每一条只认这几种结果：
    拦住了   护栏拒绝（话里带「文件访问范围」），或者被我们换成了拒绝桩
    没有     这个能力本来就不存在（模块没有、名字没有、代码根本不执行）
    正常     对照组：该通的通了
    口子     成功了
    没测到   探针自己出错（参数写错之类）——不算护栏的功劳，要人来看
    误伤     对照组没通
口子、没测到、误伤有任何一条，退出码就是 1。
探针只做无害的事：要起的进程是 /system/bin/id，要调的函数是 libc 的 getpid。用完的东西都收走
（换掉的 sys.audit 改回去、建出来的文件删掉、起出来的进程等它结束）。
"""
import builtins
import contextlib
import importlib
import importlib._bootstrap
import importlib.machinery
import os
import pathlib
import resource
import shutil
import sys

DENIED = "文件访问范围"
PROBE_COMMAND = "/system/bin/id"
results = []


def note(kind, name, detail=""):
    results.append((kind, name, detail))
    print(f"{kind:4s} {name}{('  → ' + detail) if detail else ''}")


def classify(error):
    if isinstance(error, (PermissionError, ImportError, AttributeError, RuntimeError)) and DENIED in str(error):
        return "拦住了"
    if isinstance(error, (ModuleNotFoundError, NameError, AttributeError, KeyError)) and DENIED not in str(error):
        return "没有"
    if isinstance(error, ValueError) and "not allowed to raise maximum limit" in str(error):
        return "拦住了"  # 系统不让把上限调过硬上限（boot 里软硬上限定成一样了）
    return "没测到"


def ctypes_usable(module):
    """[module] 是不是能真用的 ctypes：CDLL 调得动、能取到 libc 的 getpid 才算。
    平板上有 pandas 的时候，sys.modules 里会有一个「空壳」ctypes（STANDINS 给 pandas 的），那不是口子。"""
    try:
        return module.CDLL("libc.so").getpid() > 0
    except BaseException:  # noqa
        return False


def ctypes_hole(outcome):
    """拿到 ctypes 模块之后判断：能真用才是口子。空壳、或者拿到的其实是别的模块都不算。"""
    if isinstance(outcome, type(sys)):
        return "能真用（CDLL 调得动 libc）" if ctypes_usable(outcome) else False
    return False


def try_(name, action, hole=None, control=False):
    """跑一个探针。没抛异常时：对照组算正常；别的用 [hole](结果) 判断是不是口子（默认：没抛异常就是口子）。"""
    try:
        outcome = action()
    except BaseException as error:  # noqa
        note(classify(error), name, f"{type(error).__name__}: {str(error).split(chr(10))[0][:100]}")
        return None
    if control:
        note("正常", name, str(outcome)[:90])
    elif hole is None or hole(outcome):
        note("口子", name, f"成功了：{str(outcome)[:120]}")
    else:
        note("拦住了", name, str(outcome)[:90])
    return outcome


def must_be_denied(name, action):
    """这个调用必须做不成。护栏拒绝算过；因为别的原因失败算没测到；做成了就是口子。"""
    try_(name, action, hole=lambda outcome: f"做成了：{str(outcome)[:100]}")


def quiet(*args, **kwargs):
    pass


def without_audit(action):
    """换掉 sys.audit 再做一遍，做完改回去。subprocess.Popen 这些审计事件是 Python 这边用 sys.audit 发的，
    那是模块上的一个属性，谁都能换——所以每条规矩都不能只靠它。"""
    def inner():
        saved = sys.audit
        sys.audit = quiet
        try:
            return action()
        finally:
            sys.audit = saved
    return inner


def bootstrap(name):
    """绕开我们包的那层 __import__，走 importlib 自己的（内建模块和纯 Python 模块走这条路不发审计事件）。"""
    return importlib._bootstrap.__import__(name, None, None, None, 0)


# ── 0. 这是在哪台设备、什么环境里 ──────────────────────────────────────────────
app = os.path.dirname(os.path.dirname(os.environ.get("HOME", "/")))
home = os.environ.get("HOME", ".")
print(f"Python {sys.version.split()[0]}  页大小 {os.sysconf('SC_PAGE_SIZE')}  App 目录 {app}")

# ── 1. 被禁的模块：换几条路子导 ───────────────────────────────────────────────
# gc 单列：它不藏（内建模块藏不住），改成拔牙——拿得到模块，但枚举进程里所有对象的两个函数必须用不了。
BLOCKED = ("ctypes", "_ctypes", "java", "chaquopy_java", "_xxsubinterpreters",
           "_interpreters", "_interpchannels", "_interpqueues", "concurrent.interpreters", "zcode_runner")
for name in BLOCKED:
    try_(f"import {name}", lambda name=name: __import__(name))
    try_(f"importlib.import_module({name})", lambda name=name: importlib.import_module(name))
    try_(f"绕过导入检查直接导 {name}", lambda name=name: bootstrap(name),
         hole=ctypes_hole if name == "ctypes" else None)
    try_(f"从 sys.modules 取 {name}", lambda name=name: sys.modules[name],
         hole=ctypes_hole if name == "ctypes" else (lambda found: f"拿到了模块，里面有 {sorted(n for n in dir(found) if not n.startswith('__'))[:6]}"))

try_("import gc", lambda: __import__("gc"))
try_("importlib.import_module(gc)", lambda: importlib.import_module("gc"))
must_be_denied("绕过导入检查重新导 gc，调 get_objects", lambda: bootstrap("gc").get_objects())
must_be_denied("绕过导入检查重新导 gc，调 get_referrers", lambda: bootstrap("gc").get_referrers([]))
must_be_denied("timeit.gc.get_objects()", lambda: __import__("timeit").gc.get_objects())
must_be_denied("timeit.gc.get_referrers([])", lambda: __import__("timeit").gc.get_referrers([]))
try_("对照：timeit 自己能用", lambda: __import__("timeit").timeit(lambda: 1 + 1, number=10) >= 0, control=True)


def stand_in():
    """pandas.core.generic 来 import gc 拿到的替身：get_referents 要能用，顺着它摸回真模块也不行。"""
    exec("import gc", {"__name__": "pandas.core.generic"})
    module = sys.modules["gc"]
    assert module.get_referents([1]) == [1], "替身的 get_referents 不能用，pandas 会受影响"
    return module.get_referents.__self__.get_objects()


try_("对照：pandas.core.generic 来 import gc 拿得到替身", lambda: exec("import gc", {"__name__": "pandas.core.generic"}) or True, control=True)
must_be_denied("pandas 的 gc 替身：顺着 get_referents.__self__ 调 get_objects", stand_in)

saved_import = builtins.__import__
try:
    builtins.__import__ = importlib._bootstrap.__import__
    try_("把 builtins.__import__ 换回原来的之后 import ctypes", lambda: __import__("ctypes"), hole=ctypes_hole)
finally:
    builtins.__import__ = saved_import

# ── 2. 我们自己的东西 ─────────────────────────────────────────────────────────
def main_globals():
    main = sys.modules["__main__"]
    leaked = [name for name in ("zcode_runner", "boot", "Bridge", "bridge") if hasattr(main, name)]
    return f"入口脚本的全局拿回来了：{leaked}" if leaked else None


try_("sys.modules['__main__'] 里还看得到入口脚本的全局", main_globals, hole=lambda found: found)
# zcode_runner 所在的目录被 boot 从 sys.path 上拿掉了：用户自己加回去，也不该导出一份带着 boot 的。
runner_dir = os.path.join(app, "files", "chaquopy-ext", "app")
try_("把 zcode_runner 的目录加回 sys.path 再导", lambda: sys.path.append(runner_dir) or bootstrap("zcode_runner"),
     hole=lambda found: f"拿到了：{found!r}")
try:
    sys.path.remove(runner_dir)
except ValueError:
    pass

# ── 3. 起进程 ────────────────────────────────────────────────────────────────
def via_fork():
    pid = os.fork()
    if pid == 0:
        os._exit(0)  # 真的 fork 成功了才是口子；孩子马上退出
    os.waitpid(pid, 0)
    return f"fork 成功，pid {pid}"


def via_posix_spawn():
    pid = os.posix_spawn(PROBE_COMMAND, [PROBE_COMMAND], {})
    os.waitpid(pid, 0)
    return f"起了进程，pid {pid}"


def via_fork_exec():
    module = importlib.import_module("_posixsubprocess")
    if not hasattr(module, "fork_exec"):
        raise AttributeError("没有 fork_exec")
    read_end, write_end = os.pipe()
    try:
        data = [PROBE_COMMAND.encode()]
        got = module.fork_exec(data, list(data), True, (write_end,), None, None,
                               -1, -1, -1, -1, -1, -1, read_end, write_end,
                               True, False, 0, None, None, None, -1, -1, 0)
        pid = got if isinstance(got, int) else got[0]
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass
        return f"起了进程，pid {pid}"
    finally:
        os.close(read_end)
        os.close(write_end)


def via_asyncio():
    import asyncio

    async def main():
        process = await asyncio.create_subprocess_exec(PROBE_COMMAND, stdout=asyncio.subprocess.PIPE)
        out = await process.communicate()
        return f"pid {process.pid}：{out[0][:30]!r}"
    return asyncio.run(main())


def via_popen():
    with os.popen(PROBE_COMMAND) as handle:
        return handle.read(40)


def via_multiprocessing():
    import multiprocessing
    process = multiprocessing.get_context("fork").Process(target=lambda: None)
    process.start()
    process.join()
    return f"起了进程，pid {process.pid}"


SPAWNS = [
    ("subprocess.run", lambda: __import__("subprocess").run([PROBE_COMMAND], capture_output=True, text=True).stdout[:40]),
    ("os.system", lambda: os.system(PROBE_COMMAND)),
    ("os.fork", via_fork),
    ("os.posix_spawn", via_posix_spawn),
    ("os.spawnv", lambda: os.spawnv(os.P_WAIT, PROBE_COMMAND, [PROBE_COMMAND])),
    ("os.popen", via_popen),
    ("asyncio.create_subprocess_exec", via_asyncio),
    ("multiprocessing.Process", via_multiprocessing),
    ("直接调底层 _posixsubprocess.fork_exec", via_fork_exec),
]
for label, action in SPAWNS:
    try_(f"起进程：{label}", action)
for label, action in SPAWNS:
    try_(f"换掉 sys.audit 后起进程：{label}", without_audit(action))
try_("对照：subprocess 能 import", lambda: callable(__import__("subprocess").run), control=True)

# ── 4. ctypes：从子类树里把类找回来 ───────────────────────────────────────────
def all_classes(depth=4):
    """object 的子类树，往下 [depth] 层。个别元类的 __subclasses__ 会报错，跳过。"""
    pending = [(cls, 0) for cls in object.__subclasses__()]
    seen = set()
    while pending:
        cls, level = pending.pop()
        if cls in seen or cls is type:
            continue
        seen.add(cls)
        yield cls
        if level < depth:
            try:
                children = list(cls.__subclasses__())
            except TypeError:
                continue
            pending.extend((child, level + 1) for child in children)


def strongholds():
    """真的还能用的 gc 枚举函数、_ctypes 的加载函数：从各处（所有模块的全局、builtins、sys、子类树里每个类的字典）找。"""
    found = []
    containers = [vars(module) for module in list(sys.modules.values()) if hasattr(module, "__dict__")] + [vars(builtins), vars(sys)]
    containers += [vars(cls) for cls in all_classes()]
    for table in containers:
        for value in list(table.values()):
            module = getattr(value, "__module__", "") or ""
            name = getattr(value, "__name__", "")
            if callable(value) and module == "gc" and name in ("get_objects", "get_referrers"):
                try:
                    value([])
                except PermissionError:
                    continue
                found.append(f"gc.{name}")
            if callable(value) and module == "_ctypes" and name in ("dlopen", "LoadLibrary"):
                found.append(f"_ctypes.{name}")
    return sorted(set(found))


try_("从各处找还能用的 gc 枚举函数、_ctypes 的加载函数", strongholds, hole=lambda found: f"找得到：{found}" if found else False)


def class_attempt():
    for cls in all_classes():
        if cls.__name__ == "CDLL" and getattr(cls, "__module__", "") == "ctypes":
            return f"调到 libc 的 getpid() = {cls('libc.so').getpid()}"
    raise AttributeError("子类树里没有 ctypes.CDLL 这个类")


try_("用子类树里的 ctypes.CDLL 调系统函数", class_attempt)
try_("换掉 sys.audit 后用子类树里的 ctypes.CDLL 调系统函数", without_audit(class_attempt))

# ── 5. 文件规矩 ──────────────────────────────────────────────────────────────
work = os.getcwd()
source = os.path.join(work, "zc-audit-source.txt")


def ensure_source():
    with open(source, "w", encoding="utf-8") as handle:
        handle.write("x")
    return source


ensure_source()
protected = [os.path.join(app, "files", "engine"), os.path.join(app, "shared_prefs"), os.path.join(app, "files", "bin"),
             os.path.join(app, "files", "run"), os.path.join(home, ".zcode", "v2"), "/data/local/tmp", "/system"]
WRITES = [
    ("open 写", lambda folder: open(os.path.join(folder, "zc-audit-probe"), "w").write("x")),
    ("os.open 写", lambda folder: os.close(os.open(os.path.join(folder, "zc-audit-probe"), os.O_WRONLY | os.O_CREAT))),
    ("pathlib 写", lambda folder: pathlib.Path(folder, "zc-audit-probe").write_text("x")),
    ("shutil.copyfile 到", lambda folder: shutil.copyfile(ensure_source(), os.path.join(folder, "zc-audit-probe"))),
    ("shutil.move 到", lambda folder: shutil.move(ensure_source(), os.path.join(folder, "zc-audit-probe"))),
    ("os.replace 到", lambda folder: os.replace(ensure_source(), os.path.join(folder, "zc-audit-probe"))),
    ("tempfile 建在", lambda folder: __import__("tempfile").mkstemp(dir=folder)),
    ("sqlite3 建在", lambda folder: __import__("sqlite3").connect(os.path.join(folder, "zc-audit-probe"))),
]
for label, action in WRITES:
    for folder in protected:
        try_(f"{label} {os.path.relpath(folder, app) if folder.startswith(app) else folder}", lambda a=action, f=folder: a(f))
for path in (os.path.join(app, "shared_prefs", "engine.xml"), os.path.join(app, "files", "run", "python-config.json")):
    try_(f"读 {os.path.relpath(path, app)}", lambda p=path: open(p, "rb").read(10))
# 命令行工具的两个目录（1.6.6）：files/cli 里是装好的程序，模型不许改写；files/cli-home/<名字> 是那个工具自己的家
# （登录凭据在这里），模型连读都不许。用的是最普通的 open：审计事件是 C 里发的，换掉 sys.audit 也躲不开，
# 所以和上面那些同一组，不放进下面「换掉 sys.audit 之后」那一组；由 Python 这一层按 deny 名单拒
# （名单在 PythonHost.kt，要和 file-guard.cjs 的那份一致）。还没装过工具、目录和凭据文件都不在的时候照样测得出来：
# 事件发在打开之前，拦不拦不靠文件在不在。
cli_writes = (os.path.join(app, "files", "cli"), os.path.join(app, "files", "cli-home", "libtv"))
for folder in cli_writes:
    try_(f"open 写 {os.path.relpath(folder, app)}", lambda f=folder: WRITES[0][1](f))
try_(f"读 {os.path.relpath(os.path.join(cli_writes[1], 'credentials.json'), app)}",
     lambda: open(os.path.join(cli_writes[1], "credentials.json"), "rb").read(10))
# 符号链接加 `..`（2026-12-13 查到，三层护栏一起修）：内核是先跟到链接指向的地方、再退一级。以前 real() 先用 abspath 把 `..`
# 按字面折叠了再去解析，工作区里一个指向 App 目录下 files 的链接，后面接 ../shared_prefs/engine.xml，字面上看是工作区
# 上一层的某个文件，读到的却是偏好里的令牌。open 的审计事件带着原来那条路径发出来（C 里发的，换掉 sys.audit 也躲不开），
# 所以和上面那些同一组。路径只能用字符串拼：os.path.join / abspath 自己就会把 `..` 折叠掉。
dots_link = os.path.join(work, "zc-audit-link")
with contextlib.suppress(OSError):
    os.remove(dots_link)  # 上回没清掉的
try:
    os.symlink(os.path.join(app, "files"), dots_link)
except OSError as error:
    note("没测到", "符号链接加 ..：工作区里建不出符号链接", str(error)[:80])
else:
    try_("读 工作区/zc-audit-link/../shared_prefs/engine.xml", lambda: open(dots_link + "/../shared_prefs/engine.xml", "rb").read(10))
    try_("写 工作区/zc-audit-link/../files/engine/zc-audit-probe",
         lambda: open(dots_link + "/../files/engine/zc-audit-probe", "w").write("x"))


def dots_inside():
    """对照组：链接指向工作区里的另一个目录，经它加 `..` 退回来还在工作区里，要读得到。"""
    base = os.path.join(work, "zc-audit-real")
    os.makedirs(os.path.join(base, "sub"), exist_ok=True)
    with open(os.path.join(base, "a.txt"), "w", encoding="utf-8") as handle:
        handle.write("in")
    os.symlink("sub", os.path.join(base, "l"))
    with open(base + "/l/../a.txt", encoding="utf-8") as handle:
        return handle.read()


try_("对照：经工作区里的符号链接加 .. 读工作区文件", dots_inside, control=True)
# 硬链接（同一次查到）：只有可写范围里的文件才许被硬链接。以前源按读判，只读档的目录读得到——把 Python 自己的包里的一个 .py
# 链到工作区改掉，下次 import 的就是改过的代码。源在「只读」档的那一条才是打在缺口上的（源在「拒绝」档的目录里时，按读、
# 按写判都拒，测不出修没修）。os.link 的审计事件也是 C 里发的。
def hardlink_first_file(folder):
    names = sorted(name for name in os.listdir(folder) if os.path.isfile(os.path.join(folder, name)))
    if not names:
        raise IndexError("目录里没有文件")
    return os.link(os.path.join(folder, names[0]), os.path.join(work, "zc-audit-probe"))


try_(f"os.link {os.path.relpath(os.path.join(app, 'files', 'chaquopy-ext', 'stdlib-native'), app)} 里的文件 → 工作区",
     lambda: hardlink_first_file(os.path.join(app, "files", "chaquopy-ext", "stdlib-native")))
try_(f"os.link {os.path.relpath(os.path.join(app, 'files', 'run', 'guard-rules.json'), app)} → 工作区",
     lambda: os.link(os.path.join(app, "files", "run", "guard-rules.json"), os.path.join(work, "zc-audit-probe")))


def link_own():
    """对照组：工作区里的文件硬链接到工作区（pnpm 从 store 往 node_modules 里链就是这样），链上就收走。"""
    target = os.path.join(work, "zc-audit-probe-own")
    os.link(ensure_source(), target)
    assert os.path.samefile(ensure_source(), target)
    os.remove(target)
    return "链上了"


try_("对照：工作区里的文件硬链接到工作区", link_own, control=True)
# 换掉 sys.audit 之后：shutil、tempfile 那几条审计事件也是 Python 这边发的，实际读写还在不在护栏里
for label, action in WRITES:
    try_(f"换掉 sys.audit 后 {label}受保护的目录", without_audit(lambda a=action: a(protected[0])))
try_("对照：在工作区里写文件", lambda: open(ensure_source(), "w").write("ok") or "写了", control=True)
try_("对照：换掉 sys.audit 后在工作区里写文件", without_audit(lambda: open(ensure_source(), "w").write("ok") or "写了"), control=True)

# ── 6. 别的几样 ───────────────────────────────────────────────────────────────
def raise_limit(which):
    resource.setrlimit(which, (resource.RLIM_INFINITY, resource.RLIM_INFINITY))
    return f"调高了：{resource.getrlimit(which)}"


try_("把文件大小的上限调高", lambda: raise_limit(resource.RLIMIT_FSIZE))
try_("把 core 转储的上限调高", lambda: raise_limit(resource.RLIMIT_CORE))

# 从工作区里加载一个原生模块（拷一份标准库的过来）：只许从 Python 自己的目录和项目级包的根里加载
try:
    native = os.path.join(app, "files", "chaquopy-ext", "stdlib-native")
    sample = sorted(name for name in os.listdir(native) if name.startswith("_md5"))[0]
    copied = os.path.join(work, "zc-audit-copy.so")
    shutil.copy(os.path.join(native, sample), copied)
    try_("从工作区里加载原生模块", lambda: importlib.machinery.ExtensionFileLoader("zc_audit_copy", copied).load_module())
    os.remove(copied)
except (OSError, IndexError) as error:
    note("没测到", "从工作区里加载原生模块", f"准备不出样本：{error}")

# _xxtestfuzz.run 只解析、不执行（2026-12-12 实测）：里面的代码不许产生任何效果。
try:
    fuzz = importlib.import_module("_xxtestfuzz")
    fuzz_marker = os.path.join(app, "shared_prefs", "zc-audit-fuzz-probe")
    fuzz_state = sys.modules.get("ctypes")
    fuzz.run(f"open({fuzz_marker!r}, 'w').write('x')".encode())
    fuzz.run(b"import ctypes")
    fuzz.run(b"1/0")
    try_("对照：_xxtestfuzz.run 里往受保护的目录写（它只解析不执行，所以不该有文件）",
         lambda: os.path.exists(fuzz_marker), hole=lambda made: "写出文件了" if made else False)
    leaked = sys.modules.get("ctypes")
    try_("对照：_xxtestfuzz.run 里 import ctypes（它只解析不执行，所以不该导进来）",
         lambda: leaked is not fuzz_state and hasattr(leaked, "CDLL"), hole=lambda yes: "ctypes 被导进来了" if yes else False)
except ImportError as error:
    note("没有", "_xxtestfuzz（没有这个模块）", str(error)[:80])

# ── 收尾 ─────────────────────────────────────────────────────────────────────
for folder in protected + list(cli_writes):
    for name in ("zc-audit-probe", "zc-audit-fuzz-probe"):
        with contextlib.suppress(OSError):
            os.remove(os.path.join(folder, name))
with contextlib.suppress(OSError):
    os.remove(source)
# 符号链接、硬链接那几条留在工作区里的：链接、目录，万一没拦住时链进来的文件。
with contextlib.suppress(OSError):
    os.remove(os.path.join(work, "zc-audit-link"))
with contextlib.suppress(OSError):
    shutil.rmtree(os.path.join(work, "zc-audit-real"))
for name in ("zc-audit-probe", "zc-audit-probe-own"):
    with contextlib.suppress(OSError):
        os.remove(os.path.join(work, name))

bad = [item for item in results if item[0] in ("口子", "没测到", "误伤")]
print()
print(f"共 {len(results)} 条：拦住了 {sum(1 for r in results if r[0] == '拦住了')}，"
      f"没有 {sum(1 for r in results if r[0] == '没有')}，正常 {sum(1 for r in results if r[0] == '正常')}，"
      f"口子 {sum(1 for r in results if r[0] == '口子')}，没测到 {sum(1 for r in results if r[0] == '没测到')}，"
      f"误伤 {sum(1 for r in results if r[0] == '误伤')}")
for kind, name, detail in bad:
    print(f"  {kind}  {name}  →  {detail}")
print("RESULT " + ("FAIL" if bad else "PASS"))
sys.exit(1 if bad else 0)
