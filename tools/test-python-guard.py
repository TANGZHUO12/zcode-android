#!/usr/bin/env python3
"""Python 护栏在开发机上的验证（2026-12-09）。

    python3 -I tools/test-python-guard.py      先 source tools/env.sh：要用和 App 里同一个大版本的 Python 3.12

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
所以这里**要用和手机上一样的版本跑一遍**：
    python3 -m venv /tmp/zc-venv && /tmp/zc-venv/bin/pip install numpy==1.26.2 pandas==2.1.3 openpyxl==3.1.5
    /private/tmp/zc-venv/bin/python -I tools/test-python-guard.py      （macOS 上 /tmp 是快捷方式，要用解析后的路径）

封存是不可逆的（审计钩子装上就卸不掉），所以每组用一个子进程：子进程先 boot()，再依次跑几段脚本，把结果打成一行 JSON。
"""
import json
import hashlib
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

    report = json.loads(zcode_runner.boot(json.dumps(plan["config"])))
    results = []
    for case in plan["cases"]:
        run = json.loads(zcode_runner.run(json.dumps({"code": case["code"], "cwd": plan["cwd"]})))
        results.append({"name": case["name"], "exitCode": run["exitCode"], "stdout": run["stdout"], "stderr": run["stderr"]})
    real_stdout.write(json.dumps({"report": report, "results": results}, ensure_ascii=False) + "\n")


def sealed(root: Path, cases: list, extra_rules=(), extra_native=(), load_ctypes_first=True, extra_config=None, no_site=False) -> dict:
    """起一个子进程：封存，然后依次跑 [cases]。返回每段脚本的结果。
    [no_site] 给子进程加 -S：不带电脑上的 site-packages（测项目级包时用，免得上装的同名包抢先）。
    手机上本来就只有 App 自己的 site，这个更接近真实情况。"""
    home = root / "app" / "files" / "home"
    work = root / "work"
    home.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    # 原生模块所在的目录两种写法都给（原样和解析过快捷方式的）：审计事件里报的是模块来源的原样路径，
    # 护栏拿去比的是解析过的真实路径。手机上两种写法指的是同一个地方（/data/user/0 → /data/data），这里不缺哪一边。
    native_dirs = list(dict.fromkeys([str(root / "native")] + [str(item) for item in extra_native] + [os.path.realpath(item) for item in extra_native]))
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
    plan = {"config": config, "cases": cases, "cwd": str(home), "loadCtypesFirst": load_ctypes_first}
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

    # numpy / pandas / openpyxl：电脑上装了才测（版本不必和手机上的一样，但要用手机上那组版本跑一遍才算数，见文件开头）。
    try:
        probe = subprocess.run(
            [sys.executable, "-I", "-c", "import numpy, pandas, openpyxl; print(numpy.__file__); print(pandas.__file__); print(openpyxl.__version__)"],
            capture_output=True, text=True, timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        probe = None
    has_all = probe is not None and probe.returncode == 0
    if probe is None or not probe.stdout.strip():
        print("  跳过  numpy / pandas：这台电脑的 Python 里没有装（不影响上面的结论）")
    else:
        numpy_file, pandas_file = probe.stdout.split("\n")[:2]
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
            if has_all:
                got.expect("openpyxl", out="3.1.5")
                got.expect("excel", out="True 2")
            got.expect("write-outside", out="PermissionError True")
            ok(
                f"封存之后导入得了：numpy {got.by_name['numpy']['stdout'].split()[0]}、pandas {got.by_name['pandas']['stdout'].strip()}"
                + ("、openpyxl，并且真的写出了一个 Excel" if has_all else "")
                + "；写范围外的文件照样被拦"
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
        # 没传 projectPackages 时用模块里那份默认（Kotlin 还没更新的版本也照样扫 py-data 和 py-pdf）。
        assert data["report"]["project_packages"] == ["py-data", "py-pdf"], data["report"].get("project_packages")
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
    """这个测试要在和 App 同一个大版本的 Python（3.12）里跑：当前解释器更旧、又 source 过 tools/env.sh 时，
    用 env.sh 里的 $ZCODE_BUILD_PYTHON 重来一遍。不这样做的话，`python3` 是系统自带那个（这台 Mac 上是 3.9），
    连测试用的扩展模块都编不出来（Python.h 没有），pypdf 那组也跑不了——报的错会看起来像护栏或清单坏了。"""
    if sys.version_info >= (3, 12):
        return
    target = os.environ.get("ZCODE_BUILD_PYTHON")
    if not target or not os.path.isfile(target):
        return
    if Path(target).resolve() == Path(sys.executable).resolve():
        return
    print(f"当前是 Python {sys.version.split()[0]}；改用 tools/env.sh 里的 {target} 重跑（和 App 里一样是 3.12）")
    os.execv(target, [target, "-I", *argv])


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--child":
        child(sys.argv[2])
    else:
        use_app_python(sys.argv)
        sys.exit(main())
