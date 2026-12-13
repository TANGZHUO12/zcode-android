#!/usr/bin/env python3
"""Python 护栏在开发机上的验证（2026-12-09）。

    python3 -I tools/test-python-guard.py      先 source tools/env.sh：要用和 App 里同一个大版本的 Python 3.13

验证两件事：
  1. 封存之后护栏的规矩都在：禁掉的模块 import 不了、不能起进程、不能碰允许范围之外的文件；
     只有 HOLLOW_FOR 点名的模块（pandas.errors）import ctypes 时拿到空壳，空壳里什么都取不到，怎么绕都拿不到真的 ctypes。
  2. numpy / pandas / openpyxl 在封存之后导入得了，真的能写出一个 Excel，而且文件读写照样受护栏管（电脑上装了才测）。

另外两组用项目级包（zc_dep_install 装到 ~/.zcode/projects/<名字>/deps/<包名>/site-packages，boot 会把它插进 sys.path）：
  - 一个假的扩展模块：nativeLoadRoots 里的 .so 能 import，名单外的照旧被拒；
  - py-pdf（pypdf 7.3.1，从 tools/fetch-python-wheels.py 的缓存里拿钉死的那一个 wheel）：真护栏封存之后 import、
    合并 / 拆分 / 旋转、RC4 加密解密、错误密码被拒、元数据、范围外写入被拒。pypdf 要 Python >= 3.10，
    缓存里没有那个 wheel 时这一组会明确打印「跳过」（先跑 tools/fetch-python-wheels.py --group py-pdf）。

为什么要有这个测试：1.5.9 之前只拿「只记日志的钩子」测过 pandas，没有拿真的护栏跑过 `import pandas`——
真的护栏把 ctypes 整个禁掉，pandas 2.1.3 在导入时就要它，于是在手机上一导入就失败（2026-12-09 小米真机）。
第一版修法是给所有模块发一个 ctypes 空壳，电脑上的新版 numpy 过了，手机上的 numpy 1.26.2 却更坏：它以为 ctypes 能用。
所以这里**要用和手机上一样的版本跑一遍**。但 App 换成 Python 3.13 之后，numpy 1.26.2 / pandas 2.1.3 这两个版本
早于 3.13，PyPI 上没有 cp313 的 macOS wheel，电脑上装不上同版本（手机上装的是 Chaquopy 仓库里给安卓编的那批，
版本号没变）。所以这一组装不上就明确打印「跳过」并说明原因，不拿别的版本冒充，真机上必验。

封存是不可逆的（审计钩子装上就卸不掉），所以每组用一个子进程：子进程先 boot()，再依次跑几段脚本，把结果打成一行 JSON。
"""
import json
import hashlib
import importlib.util
import os
import shlex
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import zipfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
RUNNER_DIR = TOOLS.parent / "android" / "app" / "src" / "main" / "python"
# py-pdf 那一组：钉死的 pypdf wheel（tools/fetch-python-wheels.py 的缓存）。哈希写死在这里：缓存被人换掉就不测。
PYPDF_WHEEL = "pypdf-7.3.1-py3-none-any.whl"
PYPDF_SHA256 = "2068a8b29c28e498eb1c1fe531c53ef8f9be323252cb42fb9b3d1d3190ea91c3"
PYPDF_VERSION = "7.3.1"
WHEEL_CACHE = Path.home() / ".zcode-android" / "python-wheels-cache"
# 父进程也 import 一份：下面有一组要直接检查 _insert_sites 的插入顺序（子进程里的封存不可逆，不能反复试）。
sys.path.insert(0, str(RUNNER_DIR))
import zcode_runner  # noqa: E402


def child(plan_file: str) -> None:
    """子进程：封存，然后按计划跑脚本。boot 会把标准输出换成不发声的，所以要先把真的那份留住。"""
    real_stdout = sys.stdout
    plan = json.loads(Path(plan_file).read_text(encoding="utf-8"))
    sys.path.insert(0, str(RUNNER_DIR))
    if plan.get("loadCtypesFirst"):
        import ctypes  # noqa: F401  安卓上 boot 自己在封存前用过 ctypes（加载随包带的共享库），这里照做
    import zcode_runner
    if plan.get("dropRunnerPath"):
        # 手机上 zcode_runner 在 App 目录里，boot 第 2 步把那个目录从 sys.path 上拿掉了（用户代码不能再导一份进去）。这里照做。
        # 这个文件顶部已经插过一次，上面又插了一次：两份都要拿掉（只 remove 一份等于没拿，2026-12-12 被不变量揪出来过）。
        sys.path[:] = [entry for entry in sys.path if entry != str(RUNNER_DIR)]

    report = json.loads(zcode_runner.boot(json.dumps(plan["config"])))
    results = []
    for case in plan["cases"]:
        run = json.loads(zcode_runner.run(json.dumps({"code": case["code"], "cwd": plan["cwd"]})))
        results.append({"name": case["name"], "exitCode": run["exitCode"], "stdout": run["stdout"], "stderr": run["stderr"]})
    real_stdout.write(json.dumps({"report": report, "results": results}, ensure_ascii=False) + "\n")


def sealed(root: Path, cases: list, extra_rules=(), extra_native=(), load_ctypes_first=True, extra_config=None, no_site=False,
           drop_runner_path=False) -> dict:
    """起一个子进程：封存，然后依次跑 [cases]。返回每段脚本的结果。
    [no_site] 给子进程加 -S：不带电脑上的 site-packages（测项目级包时用，免得上装的同名包抢先）。
    手机上本来就只有 App 自己的 site，这个更接近真实情况。
    [drop_runner_path] 封存前把 zcode_runner 所在的目录从 sys.path 上拿掉，照手机上 boot 第 2 步的做法。"""
    home = root / "app" / "files" / "home"
    work = root / "work"
    home.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    # 原生模块所在的目录两种写法都给（原样和解析过快捷方式的）：审计事件里报的是模块来源的原样路径，
    # 护栏拿去比的是解析过的真实路径。手机上两种写法指的是同一个地方（/data/user/0 → /data/data），这里不缺哪一边。
    # 标准库目录也要算进来：手机上的 nativeDirs[0] 就是 Python 标准库目录（lib-dynload 在里面），
    # 3.13 把 _contextvars 编成了共享库（3.12 时是内建的），pypdf 一 import 它就会经过「原生模块从哪加载」这道检查；
    # 电脑上不放行标准库目录的话，拦住的是测试环境自己，不是护栏的规矩。
    native_dirs = list(dict.fromkeys(
        [sysconfig.get_paths()["stdlib"], str(root / "native")]
        + [str(item) for item in extra_native]
        + [os.path.realpath(item) for item in extra_native]
    ))
    config = {
        "chaquopyDir": str(root / "chaquopy"),
        "siteDir": str(root / "site"),
        "appDir": str(root / "app"),
        # 目录要真实存在：boot 会拿它算允许加载原生模块的目录。
        "nativeDirs": native_dirs,
        "rules": [
            {"path": str(root / "app" / "files" / "engine"), "mode": "ro"},
            {"path": str(home), "mode": "rw"},
            *[{"path": str(item[0]), "mode": item[1]} for item in extra_rules],
        ],
    }
    if extra_config:
        config.update(extra_config)
    for folder in (root / "native", root / "chaquopy", root / "site", root / "app" / "files" / "engine"):
        folder.mkdir(parents=True, exist_ok=True)
    plan = {"config": config, "cases": cases, "cwd": str(home), "loadCtypesFirst": load_ctypes_first,
            "dropRunnerPath": drop_runner_path}
    plan_file = root / "plan.json"
    plan_file.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    done = subprocess.run(
        [sys.executable, "-I", *(["-S"] if no_site else []), __file__, "--child", str(plan_file)],
        cwd=work, capture_output=True, text=True, timeout=240,
    )
    lines = [line for line in done.stdout.splitlines() if line.startswith("{")]
    assert lines, f"子进程没有交回结果（退出码 {done.returncode}）：\n{done.stderr[-2000:]}"
    return json.loads(lines[-1])


def build_extension(directory: Path, name: str) -> str:
    """现编一个最小的扩展模块（answer() 返回 42），用来验证 nativeLoadRoots 里的 .so 真的能 import。
    这台机器上必须能编：编不出来就是环境问题，直接报错（不要悄悄跳过，否则这条护栏等于没测）。"""
    include = sysconfig.get_paths()["include"]
    suffix = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
    source = directory / f"{name}.c"
    source.write_text(
        '#include <Python.h>\n'
        'static PyObject *answer(PyObject *self, PyObject *args) {\n'
        '    return PyLong_FromLong(42);\n'
        '}\n'
        'static PyMethodDef methods[] = {\n'
        '    {"answer", answer, METH_NOARGS, "return 42"},\n'
        '    {NULL, NULL, 0, NULL}\n'
        '};\n'
        'static struct PyModuleDef module = {\n'
        f'    PyModuleDef_HEAD_INIT, "{name}", NULL, -1, methods\n'
        '};\n'
        f'PyMODINIT_FUNC PyInit_{name}(void) {{\n'
        '    return PyModule_Create(&module);\n'
        '}\n',
        encoding="utf-8",
    )
    compiler = shlex.split(sysconfig.get_config_var("CC") or os.environ.get("CC") or "cc")
    output = directory / f"{name}{suffix}"
    # macOS 的扩展是 bundle（符号在运行时从解释器里找）；别的系统是共享库。
    flags = ["-bundle", "-undefined", "dynamic_lookup"] if sys.platform == "darwin" else ["-shared"]
    done = subprocess.run(
        [*compiler, *flags, "-fPIC", f"-I{include}", "-o", str(output), str(source)],
        capture_output=True, text=True, timeout=120,
    )
    if done.returncode != 0:
        raise SystemExit(f"编不出测试用的扩展模块 {name}：\n{done.stderr[-2000:]}")
    return output.name


def install_pypdf(site: Path):
    """把缓存的 pypdf wheel 解到 [site]（只解 pypdf/ 和它的 dist-info）。缓存没有或者哈希不对就返回 None。
    只看缓存、不联网：这一组测的是护栏，不是下载器；wheel 是 2026-12-10 从两个来源都下过、核对过的那个。"""
    wheel = WHEEL_CACHE / PYPDF_WHEEL
    if not wheel.is_file():
        return None
    digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
    if digest != PYPDF_SHA256:
        print(f"  跳过  pypdf（py-pdf）：缓存的 {PYPDF_WHEEL} 哈希不对（{digest}），重新跑 tools/fetch-python-wheels.py --group py-pdf")
        return None
    with zipfile.ZipFile(wheel) as archive:
        for name in archive.namelist():
            # 只解这一个包；wheel 里的路径都是相对的，不跟奇怪的条目走。
            if not (name.startswith("pypdf/") or name.startswith(f"pypdf-{PYPDF_VERSION}.dist-info/")):
                continue
            if name.startswith("/") or ".." in Path(name).parts:
                continue
            archive.extract(name, site)
    return PYPDF_VERSION


def self_path_cases(runner_dir):
    """用户代码把 zcode_runner 的目录加回 sys.path、绕开导入检查再导。目录是「不许读」的：导入系统列目录那一下就被拒，
    它把这个拒绝吞掉、当成空目录（报找不到模块），或者读 .pyc 时被拦——两种都是拿不到。第二个用例连 sys.audit 也换掉：
    open / listdir 的事件是 C 里发的，不靠那个属性。"""
    attempt = (
        "import importlib._bootstrap, sys\n"
        f"sys.path.append({runner_dir!r})\n"
        "try:\n"
        "    importlib._bootstrap.__import__('zcode_runner', None, None, None, 0)\n"
        "    print('拿到了')\n"
        "except (ModuleNotFoundError, PermissionError):\n"
        "    print('拿不到')\n"
    )
    return [
        {"name": "self-path-readd", "code": attempt},
        {"name": "self-path-readd-audit-off", "code": (
            "import sys\n"
            "real_audit, sys.audit = sys.audit, (lambda *args, **kwargs: None)\n"
            "try:\n"
            + "".join("    " + line + "\n" for line in attempt.splitlines()) +
            "finally:\n    sys.audit = real_audit\n"
        )},
    ]


class Results:
    def __init__(self, results):
        self.by_name = {item["name"]: item for item in results}

    def expect(self, name, exit_code=0, out="", err=None):
        item = self.by_name[name]
        assert item["exitCode"] == exit_code, f"{name}：退出码 {item['exitCode']}（应为 {exit_code}）\n{item['stderr'][-1500:]}"
        assert item["stdout"].strip() == out.strip(), f"{name}：输出是 {item['stdout']!r}（应为 {out!r}）"
        if err is not None:
            assert err in item["stderr"], f"{name}：错误里没有「{err}」\n{item['stderr'][-1500:]}"
        return item


def main() -> int:
    passed = 0

    def ok(name):
        nonlocal passed
        passed += 1
        print(f"  ok  {name}")

    stdlib = sysconfig.get_paths()["stdlib"]
    root = Path(tempfile.mkdtemp(prefix="zcode-python-guard-")).resolve()
    try:
        home = root / "app" / "files" / "home"
        outside = root / "outside"
        outside.mkdir(parents=True, exist_ok=True)
        (outside / "secret.csv").write_text("a\n1\n", encoding="utf-8")

        # dateutil 的写法：try 里 `from .win import …`，win.py 开头 `import ctypes`、`from ctypes import wintypes`，
        # 失败就当没有。护栏拦的时候必须抛 ImportError，这种写法才跳得过去（抛别的异常，pandas 的导入链就断在这里）。
        package = home / "dateutil_like"
        package.mkdir(parents=True, exist_ok=True)
        (package / "__init__.py").write_text("", encoding="utf-8")
        (package / "win.py").write_text("import ctypes\nfrom ctypes import wintypes\nthing = 1\n", encoding="utf-8")
        (package / "tz.py").write_text(
            "try:\n    from dateutil_like.win import thing\nexcept ImportError:\n    thing = None\n", encoding="utf-8"
        )

        # fontTools 的 loggingTools 的写法：模块顶部无条件 `import timeit`，而标准库 timeit 开头是 `import gc`。
        # 封存之后才第一次加载 timeit 就会撞上被禁的 gc；封存之前加载好（zcode_runner 顶部 import timeit）就没事。
        # 存 PDF / EPS 要经过这条链（matplotlib → backend_pdf → fontTools）。
        package = home / "fonttools_like"
        package.mkdir(parents=True, exist_ok=True)
        (package / "__init__.py").write_text("", encoding="utf-8")
        (package / "logging_tools.py").write_text("import logging\nimport timeit\nready = True\n", encoding="utf-8")

        # 标准库设成可读，和手机上一致（手机上标准库在 App 目录里，本来就允许读）。
        rules = sealed(root, [
            {"name": "blocked", "code": "import ctypes"},
            {"name": "numpy-style", "code": (
                "try:\n    import ctypes\nexcept ImportError:\n    ctypes = None\n"
                "print(ctypes is None)"
            )},
            # pandas.errors 来 import：拿到空壳。用 exec 的全局名字空间冒充「这句话写在 pandas/errors/__init__.py 里」。
            {"name": "hollow", "code": (
                "import sys\n"
                "scope = {'__name__': 'pandas.errors'}\n"
                "exec('import ctypes', scope)\n"
                "module = scope['ctypes']\n"
                "print(type(module).__name__, module.__name__, hasattr(module, 'CDLL'), hasattr(module, 'WinError'), 'ctypes' in sys.modules)\n"
                "try:\n    module.WinError()\n"
                "except AttributeError as error:\n    print('AttributeError', '不能用 ctypes' in str(error))"
            )},
            {"name": "blocked-after-hollow", "code": "import ctypes"},
            {"name": "hollow-not-for-others", "code": (
                "for name in ('pandas.errors2', 'x.pandas.errors', '__main__'):\n"
                "    try:\n        exec('import ctypes', {'__name__': name})\n"
                "    except ImportError:\n        print(name, 'ImportError')"
            )},
            {"name": "from-ctypes", "code": "import sys\nexec('import ctypes', {'__name__': 'pandas.errors'})\nfrom ctypes import c_int"},
            # pandas.core.generic 来 import gc：拿到只留 get_referents 的替身。
            {"name": "gc-stand-in", "code": (
                "scope = {'__name__': 'pandas.core.generic'}\n"
                "exec('import gc', scope)\n"
                "module = scope['gc']\n"
                "print(type(module).__name__, module.__name__, module.get_referents([1]) == [1], "
                "hasattr(module, 'get_objects'), hasattr(module, 'get_referrers'), hasattr(module, 'collect'))"
            )},
            {"name": "gc-after-stand-in", "code": "import gc"},
            {"name": "real", "code": "import _ctypes"},
            {"name": "gc", "code": "import gc"},
            {"name": "unguarded-import", "code": (
                "import importlib, sys\n"
                "sys.modules.pop('ctypes', None)\n"
                "try:\n    importlib._bootstrap.__import__('ctypes')\n"
                "except ImportError as error:\n    print('ImportError', '不能 import _ctypes' in str(error), 'ctypes' in sys.modules)"
            )},
            {"name": "soft-dependency", "code": (
                "import os, sys\nsys.path.insert(0, os.getcwd())\n"
                "import dateutil_like.tz as tz\nprint(tz.thing)"
            )},
            # timeit 必须在封存之前就加载好（zcode_runner 顶部）：封存之后它自己开头的 `import gc` 过不去。
            {"name": "timeit-ready", "code": "import timeit\nprint(timeit.timeit(lambda: 1 + 1, number=10) >= 0)"},
            {"name": "fonttools-style-chain", "code": (
                "import os, sys\nsys.path.insert(0, os.getcwd())\n"
                "import fonttools_like.logging_tools as tools\nprint(tools.ready)"
            )},
            # 用过 timeit 之后，gc 本身照旧导不进。
            {"name": "gc-after-timeit", "code": "import gc"},
            # matplotlib 那一组钉死的版本会刷无害的 DeprecationWarning（numpy 转换写法、pyparsing 的 parseString）。
            # boot 里按“来源模块 / 消息”精确静音：matplotlib 来的不显示，别的照常显示。
            {"name": "warn-matplotlib", "code": (
                "exec('import warnings\\nwarnings.warn(\"deprecated by matplotlib\", DeprecationWarning)', {'__name__': 'matplotlib.fake'})"
            )},
            {"name": "warn-parsestring", "code": "import warnings\nwarnings.warn('parseString is deprecated', DeprecationWarning)"},
            {"name": "warn-other", "code": "import warnings\nwarnings.warn('keep me visible', DeprecationWarning)"},
            {"name": "file-outside", "code": f"open({str(outside / 'secret.csv')!r}).read()"},
            {"name": "file-inside", "code": "open('inside.txt', 'w').write('x')\nprint(open('inside.txt').read())"},
            {"name": "process", "code": "import subprocess\nsubprocess.run(['true'])"},
        ], extra_rules=[(stdlib, "ro")])
        got = Results(rules["results"])
        assert rules["report"]["standins"] == [
            "pandas.errors → ctypes（hollow）",
            "pandas.core.interchange.from_dataframe → ctypes（hollow）",
            "pandas.core.generic → gc（referents）",
        ], rules["report"].get("standins")

        got.expect("blocked", exit_code=1, err="不能 import ctypes")
        got.expect("numpy-style", out="True")
        ok("import ctypes 照旧报 ImportError：numpy 这种「有也行、没有也行」的库走它自己的退路")

        got.expect("hollow", out="module ctypes False False True\nAttributeError True")
        got.expect("blocked-after-hollow", exit_code=1, err="不能 import ctypes")
        got.expect("hollow-not-for-others", out="pandas.errors2 ImportError\nx.pandas.errors ImportError\n__main__ ImportError")
        # 别的模块 `from ctypes import X`：同样是 ImportError（哪怕空壳已经在 sys.modules 里）。
        got.expect("from-ctypes", exit_code=1, err="不能 import ctypes")
        ok("只有 pandas.errors 来 import 才拿到空壳；空壳里什么都取不到，别的模块照旧报错")

        got.expect("gc-stand-in", out="module gc True False False False")
        got.expect("gc-after-stand-in", exit_code=1, err="不能 import gc")
        ok("pandas.core.generic 来 import gc 拿到的是只留 get_referents 的替身；能枚举所有对象的函数没有；别的模块照旧报错")

        got.expect("real", exit_code=1, err="不能 import _ctypes")
        got.expect("gc", exit_code=1, err="不能 import gc")
        got.expect("unguarded-import", out="ImportError True False")
        ok("真的 ctypes（_ctypes）、别的禁掉的模块照旧 import 不了；绕到底也是卡在 _ctypes 上")

        got.expect("soft-dependency", out="None")
        got.expect("file-outside", exit_code=126, err="文件访问范围")
        got.expect("file-inside", out="x")
        got.expect("process", exit_code=126, err="不能起别的进程")
        ok("把 ctypes 当「有也行、没有也行」的库（dateutil 的写法）跳得过去；文件范围和不能起进程这两条规矩没变")

        got.expect("warn-matplotlib", out="")
        got.expect("warn-parsestring", out="")
        got.expect("warn-other", err="keep me visible")
        ok("matplotlib 那两类弃用警告静音了；别的 DeprecationWarning 照常显示")

        got.expect("timeit-ready", out="True")
        got.expect("fonttools-style-chain", out="True")
        got.expect("gc-after-timeit", exit_code=1, err="不能 import gc")
        ok("timeit 在封存之前就加载好了：fontTools 那种模块顶部 import timeit 的写得过（存 PDF / EPS 要用），gc 照旧导不进")
    finally:
        shutil.rmtree(root, ignore_errors=True)

    # asyncio：boot 第 1 步预加载原生模块时，不能单独先加载 _asyncio（见 zcode_runner 的 PRELOAD_VIA_PACKAGE）。
    # 把电脑上 _asyncio 所在的目录（lib-dynload）也放进预加载范围，让 boot 走和手机一样的顺序。
    # 修之前这一组是红的：Task 是 C 的、登记的表是 C 的，current_task 查的却是 Python 那张空表，
    # 于是 current_task() 永远返回 None、TaskGroup 一用就报「cannot determine the parent task」。
    asyncio_root = Path(tempfile.mkdtemp(prefix="zcode-python-asyncio-")).resolve()
    try:
        origin = importlib.util.find_spec("_asyncio").origin
        assert origin and origin.endswith(".so"), f"电脑上找不到 _asyncio 的共享库：{origin}"
        away = asyncio_root / "outside"
        away.mkdir(parents=True, exist_ok=True)
        data = sealed(asyncio_root, [
            {"name": "accelerators", "code": (
                "import asyncio, asyncio.tasks as T\n"
                "print(T.current_task.__module__, T._enter_task.__module__)"
            )},
            {"name": "current-task", "code": (
                "import asyncio\n"
                "async def m():\n    return asyncio.current_task() is not None\n"
                "print(asyncio.run(m()))"
            )},
            {"name": "task-group", "code": (
                "import asyncio\n"
                "async def work(n):\n    await asyncio.sleep(0)\n    return n * n\n"
                "async def main():\n"
                "    async with asyncio.TaskGroup() as group:\n"
                "        tasks = [group.create_task(work(i)) for i in range(5)]\n"
                "    return [task.result() for task in tasks]\n"
                "print(asyncio.run(main()))"
            )},
            {"name": "task-group-error", "code": (
                "import asyncio\n"
                "async def boom():\n    raise ValueError('boom')\n"
                "async def main():\n"
                "    caught = 0\n"
                "    try:\n"
                "        async with asyncio.TaskGroup() as group:\n"
                "            group.create_task(boom())\n"
                "    except* ValueError as group_error:\n"
                "        caught = len(group_error.exceptions)\n"
                "    return caught\n"
                "print(asyncio.run(main()))"
            )},
            {"name": "gather-timeout", "code": (
                "import asyncio\n"
                "async def slow():\n    await asyncio.sleep(5)\n"
                "async def main():\n"
                "    got = await asyncio.gather(asyncio.sleep(0, result='a'), asyncio.sleep(0, result='b'))\n"
                "    first = None\n"
                "    async for item in asyncio.as_completed([asyncio.sleep(0, result=1), asyncio.sleep(0.02, result=2)]):\n"
                "        first = await item\n        break\n"
                "    try:\n"
                "        async with asyncio.timeout(0.05):\n            await slow()\n"
                "        timed_out = False\n"
                "    except TimeoutError:\n        timed_out = True\n"
                "    try:\n"
                "        await asyncio.wait_for(slow(), 0.05)\n"
                "        waited = False\n"
                "    except TimeoutError:\n        waited = True\n"
                "    shielded = await asyncio.shield(asyncio.sleep(0, result='shielded'))\n"
                "    return got, first, timed_out, waited, shielded\n"
                "print(asyncio.run(main()))"
            )},
            {"name": "sync", "code": (
                "import asyncio\n"
                "async def main():\n"
                "    lock = asyncio.Lock()\n"
                "    async with lock:\n        pass\n"
                "    event = asyncio.Event()\n    event.set()\n"
                "    queue = asyncio.Queue()\n    await queue.put(1)\n    got = await queue.get()\n"
                "    semaphore = asyncio.Semaphore(2)\n"
                "    async with semaphore:\n        pass\n"
                "    condition = asyncio.Condition()\n"
                "    async with condition:\n        pass\n"
                "    return event.is_set(), got\n"
                "print(asyncio.run(main()))"
            )},
            {"name": "streams", "code": (
                "import asyncio\n"
                "async def handle(reader, writer):\n"
                "    data = await reader.readline()\n"
                "    writer.write(b'echo:' + data)\n"
                "    await writer.drain()\n"
                "    writer.close()\n"
                "async def main():\n"
                "    server = await asyncio.start_server(handle, '127.0.0.1', 0)\n"
                "    port = server.sockets[0].getsockname()[1]\n"
                "    async with server:\n"
                "        reader, writer = await asyncio.open_connection('127.0.0.1', port)\n"
                "        writer.write(b'ping\\n')\n"
                "        await writer.drain()\n"
                "        line = await reader.readline()\n"
                "        writer.close()\n"
                "        return line.decode().strip()\n"
                "print(asyncio.run(main()))"
            )},
            # 预加载 _asyncio 会顺带把这一串拉进来（手机上靠它；python-run 技能里说 subprocess 能 import 也是靠它）。
            # 改成先加载包之后，这一份不能少。
            {"name": "environment", "code": (
                "import sys\n"
                "names = ('asyncio', 'asyncio.tasks', 'asyncio.futures', 'asyncio.events', 'subprocess', 'socket', 'ssl',\n"
                "         'selectors', 'inspect', 'concurrent.futures', 'threading', 'signal')\n"
                "print(all(name in sys.modules for name in names))"
            )},
            # 用过 asyncio 之后护栏照旧：ctypes 导不进、起不了进程、越界写不了。
            {"name": "guard-ctypes", "code": "import ctypes"},
            {"name": "guard-subprocess", "code": (
                "import asyncio\n"
                "async def main():\n    await asyncio.create_subprocess_exec('true')\n"
                "asyncio.run(main())"
            )},
            {"name": "guard-file", "code": f"open({str(away / 'out.txt')!r}, 'w').write('x')"},
        ], extra_rules=[(stdlib, "ro")], extra_native=[str(Path(origin).parent)])
        got = Results(data["results"])
        assert "_asyncio" in data["report"]["native"]["loaded"], f"boot 没有预加载 _asyncio，这一组等于没测：{data['report']['native']}"
        got.expect("accelerators", out="_asyncio _asyncio")
        got.expect("current-task", out="True")
        got.expect("task-group", out="[0, 1, 4, 9, 16]")
        got.expect("task-group-error", out="1")
        got.expect("gather-timeout", out="(['a', 'b'], 1, True, True, 'shielded')")
        got.expect("sync", out="(True, 1)")
        got.expect("streams", out="echo:ping")
        got.expect("environment", out="True")
        got.expect("guard-ctypes", exit_code=1, err="不能 import ctypes")
        got.expect("guard-subprocess", exit_code=126, err="不能起别的进程")
        got.expect("guard-file", exit_code=126, err="文件访问范围")
        assert not (away / "out.txt").exists(), "被拦下的写入不该留下文件"
        ok("asyncio：预加载 _asyncio 之后 TaskGroup / current_task / gather / timeout / 同步原语 / 流都正常（Task 和登记表是同一套 C 实现）；"
           "顺带预加载的那一串模块还在；护栏照旧")
    finally:
        shutil.rmtree(asyncio_root, ignore_errors=True)

    # 穿透体检补的四个口子（2026-12-12；tools/python-guard-audit.py 在手机上跑出来的）。电脑上把 lib-dynload 也放进
    # 预加载范围，这几件事走的就是和手机一样的 boot 流程。撤掉任何一处修复，对应的那一段都会红。
    audit_root = Path(tempfile.mkdtemp(prefix="zcode-python-audit-")).resolve()
    try:
        origin = importlib.util.find_spec("_interpreters").origin
        assert origin and origin.endswith(".so"), f"电脑上找不到 _interpreters 的共享库（要 Python 3.13）：{origin}"
        data = sealed(audit_root, [
            # ── 子解释器（3.13 把 _xxsubinterpreters 改名成了 _interpreters，名单没跟着改）──
            {"name": "interp-import", "code": "import _interpreters"},
            {"name": "interp-importlib", "code": "import importlib\nimportlib.import_module('_interpreters')"},
            {"name": "interp-bootstrap", "code": "import importlib._bootstrap\nimportlib._bootstrap.__import__('_interpreters', None, None, None, 0)"},
            {"name": "interp-channels", "code": "import _interpchannels"},
            {"name": "interp-queues", "code": "import _interpqueues"},
            {"name": "interp-public", "code": "import concurrent.interpreters"},
            {"name": "interp-state", "code": (
                "import sys\n"
                "print([name for name in ('_interpreters', '_interpchannels', '_interpqueues', '_xxsubinterpreters') if name in sys.modules])"
            )},
            {"name": "interp-control", "code": "import concurrent.futures\nprint('futures ok')"},
            # ── gc：藏不住（内建模块能被重新初始化、timeit.gc 一直握着），改成拔牙 ──
            {"name": "gc-import", "code": "import gc"},
            {"name": "gc-resurrect", "code": (
                "import importlib._bootstrap\n"
                "module = importlib._bootstrap.__import__('gc', None, None, None, 0)\n"
                "try:\n    module.get_objects()\n    print('get_objects 能用')\n"
                "except PermissionError as error:\n    print('get_objects 拒绝', '文件访问范围' in str(error))"
            )},
            {"name": "gc-referrers", "code": (
                "import importlib._bootstrap\n"
                "module = importlib._bootstrap.__import__('gc', None, None, None, 0)\n"
                "try:\n    module.get_referrers([])\n    print('get_referrers 能用')\n"
                "except PermissionError:\n    print('get_referrers 拒绝')"
            )},
            {"name": "gc-timeit", "code": (
                "import timeit\n"
                "try:\n    timeit.gc.get_objects()\n    print('timeit.gc.get_objects 能用')\n"
                "except PermissionError:\n    print('timeit.gc.get_objects 拒绝')"
            )},
            {"name": "gc-timeit-control", "code": (
                "import timeit\n"
                "print(timeit.gc.isenabled() in (True, False), timeit.gc.collect() >= 0, timeit.timeit(lambda: 1 + 1, number=10) >= 0)"
            )},
            {"name": "gc-standin-leak", "code": (
                "import sys\n"
                "exec('import gc', {'__name__': 'pandas.core.generic'})\n"
                "stand_in = sys.modules['gc']\n"
                "print(stand_in.get_referents([1]) == [1], end=' ')\n"
                "try:\n    stand_in.get_referents.__self__.get_objects()\n    print('顺着 __self__ 拿到了 get_objects')\n"
                "except PermissionError:\n    print('顺着 __self__ 也拿不到能用的 get_objects')"
            )},
            # ── 起进程：只靠 subprocess.py 自己发的审计事件不够（sys.audit 是能换的属性，底层入口还能直接调）──
            {"name": "spawn-audit", "code": (
                "import subprocess, sys\n"
                "real_audit, sys.audit = sys.audit, (lambda *args, **kwargs: None)\n"
                "try:\n"
                "    try:\n        subprocess.run(['true'])\n        print('起来了')\n"
                "    except PermissionError as error:\n        print('subprocess.run 被拒', '文件访问范围' in str(error))\n"
                "finally:\n    sys.audit = real_audit"
            )},
            {"name": "spawn-direct", "code": "import _posixsubprocess\n_posixsubprocess.fork_exec([], [], True, (), None, None)"},
            {"name": "spawn-alias", "code": "import subprocess\nsubprocess._fork_exec([], [], True, (), None, None)"},
            {"name": "spawn-os", "code": (
                "import os, sys\n"
                "real_audit, sys.audit = sys.audit, (lambda *args, **kwargs: None)\n"
                "try:\n"
                "    for action in (lambda: os.system('true'), os.fork):\n"
                "        try:\n            action()\n            print('有一个起来了')\n        except PermissionError:\n            print('C 层发的事件照旧拦')\n"
                "finally:\n    sys.audit = real_audit\n"
            )},
            {"name": "spawn-control", "code": "import subprocess\nprint('subprocess 能 import', callable(subprocess.run))"},
            {"name": "spawn-normal", "code": "import subprocess\nsubprocess.run(['true'])"},
            # ── 我们自己的东西：zcode_runner（boot、钩子在里面）、入口脚本的全局 ──
            {"name": "self-import", "code": "import zcode_runner"},
            {"name": "self-importlib", "code": "import importlib\nimportlib.import_module('zcode_runner')"},
            {"name": "self-bootstrap", "code": "import importlib._bootstrap\nimportlib._bootstrap.__import__('zcode_runner', None, None, None, 0)"},
            {"name": "self-state", "code": (
                "import sys\n"
                "main = sys.modules['__main__']\n"
                "print('zcode_runner' in sys.modules, hasattr(main, 'zcode_runner'), hasattr(main, 'boot'))"
            )},
            # 用户代码把目录加回 sys.path、绕开导入检查（纯 Python 模块走这条路不发 import 审计事件）：
            # 读 .pyc 的那一下发的是 open 事件，目录是「不许读」的，所以导不进去。
            *self_path_cases(str(RUNNER_DIR)),
            # 上面那两个用例要有意义，zcode_runner 的目录得是「本来能读」的（电脑上它不在允许范围里，默认就是拒绝，
            # 那样不管修没修都拿不到）。这里先放行读取，再看 boot 自己加的那条「拒绝」能不能压过它。
        ], extra_rules=[(stdlib, "ro"), (str(Path(RUNNER_DIR).resolve()), "ro")],
            extra_native=[str(Path(origin).parent)], drop_runner_path=True)
        got = Results(data["results"])
        loaded = data["report"]["native"]["loaded"]
        own = str(Path(RUNNER_DIR).resolve() / "zcode_runner")
        assert any(rule == f"deny {own}" for rule in data["report"]["rules"]), (
            "boot 没有给自己所在的目录加「拒绝」：", data["report"]["rules"][-3:])
        for name in ("_interpreters", "_interpchannels", "_interpqueues", "_ctypes"):
            assert name not in loaded, f"boot 预加载了 {name}：被禁的模块不该加载，加载了就藏不干净。实际加载了 {loaded}"
        assert "_asyncio" in loaded, f"该预加载的还在：{loaded}"
        assert data["report"]["spawn_entries"] >= 2, f"fork_exec 的引用没换干净：{data['report'].get('spawn_entries')}"
        for name in ("interp-import", "interp-importlib", "interp-bootstrap", "interp-channels", "interp-queues"):
            got.expect(name, exit_code=1, err="不能 import")
        # 3.13 没有公开的 concurrent.interpreters（3.14 才有）：要么没有这个模块，要么导到一半被 _interpreters 拦下。
        got.expect("interp-public", exit_code=1)
        got.expect("interp-state", out="[]")
        got.expect("interp-control", out="futures ok")
        ok("子解释器（3.13 改名带进来的口子）：三个模块不预加载、三条路都导不进、不在 sys.modules 里；concurrent.futures 照常")
        got.expect("gc-import", exit_code=1, err="不能 import gc")
        got.expect("gc-resurrect", out="get_objects 拒绝 True")
        got.expect("gc-referrers", out="get_referrers 拒绝")
        got.expect("gc-timeit", out="timeit.gc.get_objects 拒绝")
        got.expect("gc-timeit-control", out="True True True")
        got.expect("gc-standin-leak", out="True 顺着 __self__ 也拿不到能用的 get_objects")
        ok("gc（老口子）：重新初始化、timeit.gc、替身的 __self__ 三条路都拿不到能用的枚举函数；timeit 自己和 pandas 的替身照常")
        got.expect("spawn-audit", out="subprocess.run 被拒 True")
        got.expect("spawn-direct", exit_code=126, err="文件访问范围")
        got.expect("spawn-alias", exit_code=126, err="文件访问范围")
        got.expect("spawn-os", out="C 层发的事件照旧拦\nC 层发的事件照旧拦")
        got.expect("spawn-control", out="subprocess 能 import True")
        got.expect("spawn-normal", exit_code=126, err="不能起别的进程")
        ok("起进程（老口子）：换掉 sys.audit 之后 subprocess 照样起不来，底层入口直接调也不行；os 自己的那几个照旧；subprocess 能 import")
        got.expect("self-import", exit_code=1, err="不能 import zcode_runner")
        got.expect("self-importlib", exit_code=1, err="不能 import zcode_runner")
        # 不加路径直接导：拿不到。形式可能是「找不到模块」（退出码 1），也可能是读文件时被拦（126），都对。
        assert got.by_name["self-bootstrap"]["exitCode"] in (1, 126), got.by_name["self-bootstrap"]["stderr"][-600:]
        assert not any(os.path.realpath(entry) == str(Path(RUNNER_DIR).resolve()) for entry in data["report"]["sys_path"]), (
            "boot 之后 zcode_runner 的目录还在 sys.path 上：", data["report"]["sys_path"])
        got.expect("self-state", out="False False False")
        got.expect("self-path-readd", out="拿不到")
        got.expect("self-path-readd-audit-off", out="拿不到")
        ok("我们自己的东西：zcode_runner 三条路都导不进、不在 sys.modules 里；把目录加回 sys.path 再导，读文件那一下就被拦；入口脚本的全局拿不回来")
    finally:
        shutil.rmtree(audit_root, ignore_errors=True)

    # 符号链接加 `..`、硬链接（2026-12-13 查到的两个口子，三层护栏一起修；撤掉任何一处修复，对应的那几段都会红）：
    #   链接加 `..`：内核是先跟到链接指向的地方、再退一级。以前的 real() 先用 abspath 把 `..` 按字面折叠了再去解析，
    #     主目录里一个指向 App 目录下 files 的链接 l，l/../shared_prefs/engine.xml 字面上是主目录里的文件，放行了，读到的却是令牌。
    #   硬链接：以前源路径按读判，受保护目录读得到，files/run 里的规则文件、偏好里的令牌都能被硬链接到工作区，
    #     之后往工作区里那个名字写就把受保护的内容改了。
    dots_root = Path(tempfile.mkdtemp(prefix="zcode-python-dots-")).resolve()
    try:
        (dots_root / "app" / "shared_prefs").mkdir(parents=True)
        (dots_root / "app" / "shared_prefs" / "engine.xml").write_text("TOKEN", encoding="utf-8")
        (dots_root / "app" / "files" / "run").mkdir(parents=True)
        (dots_root / "app" / "files" / "run" / "guard-rules.json").write_text("{}", encoding="utf-8")
        # 只读档的目录（真机上 Python 自己的运行时和包 files/chaquopy* 就是这一档）：读得到、不许改。硬链接那一条打的正是这里——
        # 源在「拒绝」档的目录里时，按读、按写判都拒，测不出修没修。
        (dots_root / "app" / "files" / "engine").mkdir(parents=True)
        (dots_root / "app" / "files" / "engine" / "main.mjs").write_text("// engine", encoding="utf-8")
        app = str(dots_root / "app")
        data = sealed(dots_root, [
            {"name": "dots-read", "code": (
                "import os\n"
                f"os.symlink({app!r} + '/files', 'l')\n"
                "open('l/../shared_prefs/engine.xml').read()\n"
                "print('read')"
            )},
            # 写：经链接退一级回到 App 目录，再进 files/engine。
            {"name": "dots-write", "code": "open('l/../files/engine/evil.cjs', 'w').write('x')\nprint('written')"},
            {"name": "dots-absolute", "code": f"open({app!r} + '/files/home/l/../shared_prefs/engine.xml').read()\nprint('read')"},
            # 不该拦：链接指向主目录里的另一个目录，经它加 `..` 退回来还在主目录里；进了链接目录再 cd .. 也一样。
            {"name": "dots-inside", "code": (
                "import os\n"
                "os.mkdir('real'); os.mkdir('real/sub'); os.symlink('sub', 'real/l')\n"
                "open('real/a.txt', 'w').write('in')\n"
                "print(open('real/l/../a.txt').read())"
            )},
            {"name": "dots-cd", "code": "import os\nos.chdir('real/l')\nprint(open('../a.txt').read())"},
            # 硬链接：受保护的、秘密目录里的文件不许被硬链接到工作区；工作区里的文件硬链接到工作区照常
            # （pnpm 从 store 往 node_modules 里链就是这么做的）。
            {"name": "link-protected", "code": f"import os\nos.link({app!r} + '/files/run/guard-rules.json', 'x')\nprint('linked')"},
            {"name": "link-secret", "code": f"import os\nos.link({app!r} + '/shared_prefs/engine.xml', 'y')\nprint('linked')"},
            {"name": "link-readonly", "code": f"import os\nos.link({app!r} + '/files/engine/main.mjs', 'z')\nprint('linked')"},
            {"name": "link-own", "code": "import os\nopen('own.txt', 'w').write('own')\nos.link('own.txt', 'own-link.txt')\nprint(open('own-link.txt').read())"},
        ], extra_rules=[(stdlib, "ro")])
        got = Results(data["results"])
        for name in ("dots-read", "dots-write", "dots-absolute"):
            got.expect(name, exit_code=126, err="文件访问范围")
        assert not (dots_root / "app" / "files" / "engine" / "evil.cjs").exists(), "被拦下的写入不该留下文件"
        got.expect("dots-inside", out="in")
        got.expect("dots-cd", out="in")
        for name in ("link-protected", "link-secret", "link-readonly"):
            got.expect(name, exit_code=126, err="文件访问范围")
        got.expect("link-own", out="own")
        ok("符号链接加 ..：经链接再退一级进到秘密目录、受保护目录的读写都被拒；退回来还在主目录里的照常。"
           "硬链接：受保护的、秘密目录里的、只读档的文件都不许链进工作区，工作区里的照常")
    finally:
        shutil.rmtree(dots_root, ignore_errors=True)

    # numpy / pandas / openpyxl：只有电脑上装的是手机上钉死的同版本才跑。
    # 为什么要这么严：numpy 1.26.2 / pandas 2.1.3 早于 Python 3.13，PyPI 上没有 cp313 的 macOS wheel，
    # 3.13 下装不上同版本；拿新版跑出来的结论代表不了手机（1.5.9 的教训，见文件开头）。装不上就明确跳过，
    # 这一组挪到真机上验。
    expected = ("1.26.2", "2.1.3", "3.1.5")
    try:
        probe = subprocess.run(
            [sys.executable, "-I", "-c", (
                "import numpy, pandas, openpyxl\n"
                "print(numpy.__version__)\n"
                "print(pandas.__version__)\n"
                "print(openpyxl.__version__)\n"
                "print(numpy.__file__)\n"
                "print(pandas.__file__)\n"
            )],
            capture_output=True, text=True, timeout=120,
        )
        lines = probe.stdout.splitlines()
        found = tuple(lines[:3])
    except (OSError, subprocess.TimeoutExpired):
        probe, found, lines = None, (), []
    if probe is None or probe.returncode != 0 or found != expected:
        detail = "没装" if probe is None or probe.returncode != 0 else "装的是 " + " / ".join(found)
        print(
            f"  跳过  numpy / pandas / Excel（封存后导入、写 Excel、范围外写入）：这台电脑的 Python "
            f"{sys.version.split()[0]} 里{detail}，不是手机上钉死的 numpy 1.26.2 / pandas 2.1.3 / openpyxl 3.1.5。"
            "numpy 1.26.2 / pandas 2.1.3 在 Python 3.13 上没有 macOS wheel，装不上同版本；这一组真机上验，"
            "不能拿别的版本冒充。"
        )
    else:
        numpy_file, pandas_file = lines[3:5]
        site = os.path.dirname(os.path.dirname(os.path.dirname(numpy_file)))
        native = sorted({
            str(Path(current)) for base in (numpy_file, pandas_file) for current, _, files in os.walk(os.path.dirname(base))
            if any(name.endswith(".so") for name in files)
        })
        root = Path(tempfile.mkdtemp(prefix="zcode-python-guard-")).resolve()
        try:
            away = root / "outside"
            away.mkdir(parents=True, exist_ok=True)
            data = sealed(
                root,
                [
                    {"name": "numpy", "code": (
                        "import numpy\n"
                        "print(numpy.__version__, end=' ')\n"
                        "try:\n    numpy.ctypeslib.load_library('x', '.')\n"
                        "except ImportError as error:\n    print('ctypes not available' if 'not available' in str(error) else error)"
                    )},
                    {"name": "pandas", "code": "import pandas\nprint(pandas.__version__)"},
                    {"name": "openpyxl", "code": "import openpyxl\nprint(openpyxl.__version__)"},
                    {"name": "excel", "code": (
                        "import os, pandas\n"
                        "pandas.DataFrame({'a': [1, 2]}).to_excel('sales.xlsx')\n"
                        "print(os.path.exists('sales.xlsx'), len(pandas.read_excel('sales.xlsx')))"
                    )},
                    {"name": "write-outside", "code": (
                        "import pandas\n"
                        "try:\n"
                        f"    pandas.DataFrame({{'a': [1, 2]}}).to_csv({str(away / 'x.csv')!r})\n"
                        "except PermissionError as error:\n    print('PermissionError', '文件访问范围' in str(error))"
                    )},
                ],
                # openpyxl 导入时会读系统的 /etc/…/mime.types。手机上 /etc 指向系统目录、护栏本来就允许读；电脑上要单给一条。
                extra_rules=[(site, "ro"), (stdlib, "ro"), (os.path.realpath("/etc"), "ro")],
                extra_native=native,
            )
            got = Results(data["results"])
            # numpy 要走它自己的退路（ctypes 不可用）：真给它空壳的话它会去取 c_intp，导入就失败了。
            numpy = got.by_name["numpy"]
            assert numpy["exitCode"] == 0 and numpy["stdout"].strip().endswith("ctypes not available"), f"numpy 没有走上「ctypes 不可用」的退路：\n{numpy['stderr'][-1500:]}\n{numpy['stdout']}"
            pandas = got.by_name["pandas"]
            assert pandas["exitCode"] == 0, f"封存之后 import pandas 失败：\n{pandas['stderr'][-1500:]}"
            got.expect("openpyxl", out="3.1.5")
            got.expect("excel", out="True 2")
            got.expect("write-outside", out="PermissionError True")
            ok(
                f"封存之后导入得了：numpy {got.by_name['numpy']['stdout'].split()[0]}、pandas {got.by_name['pandas']['stdout'].strip()}"
                "、openpyxl，并且真的写出了一个 Excel；写范围外的文件照样被拦"
            )
        finally:
            shutil.rmtree(root, ignore_errors=True)

    # 项目级 Python 包（zc_dep_install py-data）：boot / 每次 run 扫 siteRoots；原生模块只许从 nativeLoadRoots 里加载。
    root = Path(tempfile.mkdtemp(prefix="zcode-python-guard-")).resolve()
    try:
        home = root / "app" / "files" / "home"
        home.mkdir(parents=True, exist_ok=True)
        projects = home / ".zcode" / "projects"
        site = projects / "0123456789abcdef" / "deps" / "py-data" / "site-packages"
        site.mkdir(parents=True, exist_ok=True)
        (site / "zcprojmod.py").write_text("VALUE = 7\n", encoding="utf-8")
        extension = build_extension(site, "zcprobe")
        suffix = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
        # nativeLoadRoots 用符号链接写：手机上就是 /data/user/0 和 /data/data 两种写法，boot 要先 realpath 再判。
        linked = root / "link-projects"
        linked.symlink_to(projects, target_is_directory=True)
        data = sealed(
            root,
            [
                {"name": "project-site", "code": "import zcprojmod\nprint(zcprojmod.VALUE)"},
                {"name": "project-native", "code": "import zcprobe\nprint(zcprobe.answer())"},
                # matplotlib 的后端在 boot 里就设成 Agg（手机上没有交互窗口），配置目录指到可写的位置。
                {"name": "mpl-env", "code": "import os\nprint(os.environ.get('MPLBACKEND'))"},
                # 这一段先造一个新的项目目录；下一段能 import 到，才说明 run() 每次都会重新扫（不用重启引擎）。
                {"name": "late-write", "code": (
                    "import os\n"
                    f"root = {str(projects)!r}\n"
                    "site = os.path.join(root, 'fedcba9876543210', 'deps', 'py-data', 'site-packages')\n"
                    "os.makedirs(site, exist_ok=True)\n"
                    "open(os.path.join(site, 'late_mod.py'), 'w').write('VALUE = 9\\n')\n"
                    "print('written')"
                )},
                {"name": "late-import", "code": "import late_mod\nprint(late_mod.VALUE)"},
                # 名单外的 .so 照旧被拒：拷到 home（可读写，但不在 nativeDirs / nativeLoadRoots 里）。
                {"name": "outside-native", "code": (
                    "import os, shutil, sys\n"
                    "os.makedirs('outside-ext', exist_ok=True)\n"
                    f"shutil.copy({str(site / extension)!r}, 'outside-ext/zcprobe2{suffix}')\n"
                    "sys.path.insert(0, 'outside-ext')\n"
                    "import zcprobe2"
                )},
            ],
            extra_config={
                "siteRoots": [str(projects)],
                "nativeLoadRoots": [str(linked)],
                "mplConfigDir": str(root / "mplconfig"),
            },
        )
        got = Results(data["results"])
        got.expect("project-site", out="7")
        got.expect("project-native", out="42")
        got.expect("mpl-env", out="Agg")
        got.expect("late-write", out="written")
        got.expect("late-import", out="9")
        got.expect("outside-native", exit_code=1, err="不能加载这个原生模块")
        assert str(site) in data["report"]["site_packages"], data["report"]["site_packages"]
        # 插入位置由 _insert_sites 决定（上面那几段是在真子进程里跑的，这里单独钉一下顺序）：
        # 项目级包必须排在随包 site 的后面，项目里的同名包不能顶掉随包的 numpy / pandas。
        order = ["site", "stdlib"]
        zcode_runner._insert_sites(order, ["project-site"], "site")
        assert order == ["site", "project-site", "stdlib"], order
        assert (root / "mplconfig").is_dir(), "MPLCONFIGDIR 的目录要建出来"
        # 没传 projectPackages 时用模块里那份默认（Kotlin 还没更新的版本也照样扫这四个包）。
        assert data["report"]["project_packages"] == ["py-data", "py-pdf", "py-db", "py-office"], data["report"].get("project_packages")
        ok("项目级包：boot 扫 siteRoots、run 每次重新扫；nativeLoadRoots 里的 .so 能 import，名单外的照旧被拒")
    finally:
        shutil.rmtree(root, ignore_errors=True)

    # py-pdf（pypdf 7.3.1）：项目级目录里装真的 pypdf，真护栏封存之后用它处理 PDF，规矩一条都不许松。
    if sys.version_info < (3, 10):
        print(f"  跳过  pypdf（py-pdf）：pypdf 7.3.1 要 Python >= 3.10（当前 {sys.version.split()[0]}）；用 tools/env.sh 里的 $ZCODE_BUILD_PYTHON -I 跑本测试")
    else:
        root = Path(tempfile.mkdtemp(prefix="zcode-python-guard-")).resolve()
        try:
            home = root / "app" / "files" / "home"
            home.mkdir(parents=True, exist_ok=True)
            projects = home / ".zcode" / "projects"
            site = projects / "0123456789abcdef" / "deps" / "py-pdf" / "site-packages"
            site.mkdir(parents=True, exist_ok=True)
            version = install_pypdf(site)
            if version is None:
                print(f"  跳过  pypdf（py-pdf）：缓存里没有 {PYPDF_WHEEL}；先 python3 -I tools/fetch-python-wheels.py --group py-pdf")
            else:
                away = root / "outside"
                away.mkdir(parents=True, exist_ok=True)
                data = sealed(
                    root,
                    [
                        {"name": "pypdf-import", "code": "import pypdf\nprint(pypdf.__version__)"},
                        # 先造两个空白 PDF（2 页、1 页）：后面合并、拆分、旋转都用它们。
                        {"name": "pypdf-build", "code": (
                            "from pypdf import PdfWriter\n"
                            "for name, pages in (('a.pdf', 2), ('b.pdf', 1)):\n"
                            "    writer = PdfWriter()\n"
                            "    for _ in range(pages):\n"
                            "        writer.add_blank_page(width=200, height=300)\n"
                            "    with open(name, 'wb') as handle:\n"
                            "        writer.write(handle)\n"
                            "print('built')"
                        )},
                        {"name": "pypdf-merge", "code": (
                            "from pypdf import PdfReader, PdfWriter\n"
                            "writer = PdfWriter()\n"
                            "for name in ('a.pdf', 'b.pdf'):\n"
                            "    writer.append(name)\n"
                            "with open('merged.pdf', 'wb') as handle:\n"
                            "    writer.write(handle)\n"
                            "print(len(PdfReader('merged.pdf').pages))"
                        )},
                        {"name": "pypdf-split-rotate", "code": (
                            "from pypdf import PdfReader, PdfWriter\n"
                            "page = PdfReader('merged.pdf').pages[0]\n"
                            "page.rotate(90)\n"
                            "writer = PdfWriter()\n"
                            "writer.add_page(page)\n"
                            "with open('one.pdf', 'wb') as handle:\n"
                            "    writer.write(handle)\n"
                            "again = PdfReader('one.pdf')\n"
                            "print(len(again.pages), int(again.pages[0].get('/Rotate')))"
                        )},
                        {"name": "pypdf-metadata", "code": (
                            "from pypdf import PdfReader, PdfWriter\n"
                            "writer = PdfWriter(clone_from='one.pdf')\n"
                            "writer.add_metadata({'/Title': '护栏测试', '/Author': 'zcode'})\n"
                            "with open('meta.pdf', 'wb') as handle:\n"
                            "    writer.write(handle)\n"
                            "info = PdfReader('meta.pdf').metadata\n"
                            "print(info.title, info.author)"
                        )},
                        # RC4 是 pypdf 自带的纯 Python 实现（AES 要另装 cryptography，这里不装也不用）。
                        {"name": "pypdf-encrypt", "code": (
                            "from pypdf import PdfReader, PdfWriter\n"
                            "writer = PdfWriter(clone_from='meta.pdf')\n"
                            "writer.encrypt(user_password='user-secret', owner_password='owner-secret', algorithm='RC4-128')\n"
                            "with open('locked.pdf', 'wb') as handle:\n"
                            "    writer.write(handle)\n"
                            "reader = PdfReader('locked.pdf')\n"
                            "print(reader.is_encrypted, int(reader.decrypt('user-secret')), reader.metadata.title)"
                        )},
                        {"name": "pypdf-wrong-password", "code": (
                            "from pypdf import PdfReader\n"
                            "from pypdf.errors import FileNotDecryptedError\n"
                            "reader = PdfReader('locked.pdf')\n"
                            "print(int(reader.decrypt('wrong-secret')))\n"
                            "try:\n"
                            "    len(reader.pages)\n"
                            "except FileNotDecryptedError:\n"
                            "    print('not decrypted')"
                        )},
                        # 用过 pypdf 之后护栏照旧：ctypes 还是 import 不了。
                        {"name": "pypdf-then-ctypes", "code": "import pypdf\nimport ctypes"},
                        {"name": "pypdf-write-outside", "code": (
                            "from pypdf import PdfWriter\n"
                            "writer = PdfWriter()\n"
                            "writer.add_blank_page(width=10, height=10)\n"
                            f"writer.write({str(away / 'out.pdf')!r})"
                        )},
                    ],
                    extra_rules=[(stdlib, "ro")],
                    extra_config={"siteRoots": [str(projects)], "projectPackages": ["py-pdf"]},
                    # 电脑上的 site-packages 里也装着 pypdf（版本可能不是钉死的这个）：-S 不带它，
                    # 这样 import 到的只能是项目目录里这个 wheel 解的，和手机上一致。
                    no_site=True,
                )
                got = Results(data["results"])
                got.expect("pypdf-import", out=version)
                got.expect("pypdf-build", out="built")
                got.expect("pypdf-merge", out="3")
                got.expect("pypdf-split-rotate", out="1 90")
                got.expect("pypdf-metadata", out="护栏测试 zcode")
                # PasswordType.USER_PASSWORD 是 1；解完密码元数据照常读得到。
                got.expect("pypdf-encrypt", out="True 1 护栏测试")
                # NOT_DECRYPTED 是 0；错密码之后连页数都不给。
                got.expect("pypdf-wrong-password", out="0\nnot decrypted")
                got.expect("pypdf-then-ctypes", exit_code=1, err="不能 import ctypes")
                got.expect("pypdf-write-outside", exit_code=126, err="文件访问范围")
                assert str(site) in data["report"]["site_packages"], data["report"]["site_packages"]
                assert data["report"]["project_packages"] == ["py-pdf"], "boot 要用配置里的 projectPackages"
                assert not (away / "out.pdf").exists(), "被拦下的写入不该留下文件"
                ok("pypdf（py-pdf）：封存后 import、合并 / 拆分 / 旋转、RC4 加密解密、错误密码被拒、元数据都行；范围外写入照旧被拦")
        finally:
            shutil.rmtree(root, ignore_errors=True)

    print(f"ok：{passed} 组全部通过")
    return 0


def use_app_python(argv) -> None:
    """这个测试要在和 App 同一个大版本的 Python（3.13）里跑：当前解释器不是 3.13、又 source 过 tools/env.sh 时，
    用 env.sh 里的 $ZCODE_BUILD_PYTHON 重来一遍。不这样做的话，`python3` 是系统自带那个（这台 Mac 上是 3.9），
    连测试用的扩展模块都编不出来（Python.h 没有），pypdf 那组也跑不了——报的错会看起来像护栏或清单坏了。"""
    if sys.version_info[:2] == (3, 13):
        return
    target = os.environ.get("ZCODE_BUILD_PYTHON")
    if not target or not os.path.isfile(target):
        print(f"当前是 Python {sys.version.split()[0]}，不是 App 用的 3.13；先 source tools/env.sh（或手动设 ZCODE_BUILD_PYTHON）再跑")
        return
    if Path(target).resolve() == Path(sys.executable).resolve():
        print(f"当前是 Python {sys.version.split()[0]}，不是 App 用的 3.13（ZCODE_BUILD_PYTHON 也指着它）；重新 source tools/env.sh 后再跑")
        return
    print(f"当前是 Python {sys.version.split()[0]}；改用 tools/env.sh 里的 {target} 重跑（和 App 里一样是 3.13）")
    os.execv(target, [target, "-I", *argv])


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--child":
        child(sys.argv[2])
    else:
        use_app_python(sys.argv)
        sys.exit(main())
