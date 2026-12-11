# 68 导入机制和自省：importlib、元数据、打包资源、内省、命令行、日志。

import linecache
import logging
import pkgutil
import runpy
import sysconfig

section("导入机制和自省")


@check("importlib：导入、找规格、从文件加载、模块属性")
def introspect_importlib():
    eq(importlib.import_module("json").__name__, "json")
    eq(importlib.util.find_spec("os").origin, "frozen")
    folder = new_dir("modules")
    write(os.path.join(folder, "zc_mod_a.py"), "value = 41\n")
    write(os.path.join(folder, "zc_mod_b.py"), "from zc_mod_a import value\ndef plus(n):\n    return value + n\n")
    sys.path.insert(0, folder)
    try:
        spec = importlib.util.find_spec("zc_mod_b")
        eq(spec.name, "zc_mod_b")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sys.modules["zc_mod_b"] = module
        eq(module.plus(1), 42)
        eq(importlib.import_module("zc_mod_a").value, 41)
        reloaded = importlib.reload(module)
        eq(reloaded.plus(1), 42)
        assert importlib.util.find_spec("zc_mod_missing") is None
        assert not importlib.util.find_spec("zc_mod_missing")
        ok(importlib.machinery.SourceFileLoader)
        eq(importlib.machinery.SOURCE_SUFFIXES, [".py"])
    finally:
        sys.path.remove(folder)
        for name in ("zc_mod_a", "zc_mod_b"):
            sys.modules.pop(name, None)
    ok(importlib.invalidate_caches is not None)
    eq(importlib.import_module("json").dumps([1]), "[1]")


@check("包元数据")
def introspect_metadata():
    # 这个 Python 里至少装了随包带的那几个：版本号读得出来，包名到发行版的映射是个字典。
    found = importlib.metadata.packages_distributions()
    ok(isinstance(found, dict))
    count = len(list(importlib.metadata.distributions()))
    # 设备上随包带的那一整套都有元数据；电脑上用 -I 跑时可能一个都看不到，那就只验接口能用。
    if count:
        ok(importlib.metadata.version("requests"))
        ok(found.get("requests"))
    print(f"      装了 {count} 个发行版")


@check("包资源")
def introspect_resources():
    # 设备上包是从 .imy 里读的：目录结构、文件名可能和电脑上不一样（实测 json 包里没有 __init__.py）。
    # 只验「能拿到包对象、能枚举出名字、挑一个读得到字节」。
    package = importlib.resources.files("json")
    ok(package is not None)
    names = [item.name for item in package.iterdir()]
    if not names:
        raise Skip("这个打包方式下列不出包里的文件（.imy），接口本身可用")
    for name in names:
        try:
            data = package.joinpath(name).read_bytes()
        except (IsADirectoryError, FileNotFoundError, OSError):
            continue
        ok(len(data) > 0, name)
        print(f"      json 包里 {len(names)} 项，读了 {name}（{len(data)} 字节）")
        break
    else:
        raise AssertionError(f"包里一个读得出来的文件都没有：{names}")


@check("内省：签名、源码、类型、栈帧")
def introspect_inspect():
    def sample(a, b=1, *args, c, d=2, **kwargs):
        return a
    signature = inspect.signature(sample)
    eq(list(signature.parameters), ["a", "b", "args", "c", "d", "kwargs"])
    eq(signature.parameters["b"].default, 1)
    eq(signature.parameters["c"].kind, inspect.Parameter.KEYWORD_ONLY)
    ok(inspect.isfunction(sample) and not inspect.ismethod(sample) and inspect.isbuiltin(len))
    folder = new_dir("source")
    write(os.path.join(folder, "zc_source.py"), "def ideal(x):\n    \"\"\"doc\"\"\"\n    return x\n")
    sys.path.insert(0, folder)
    try:
        module = importlib.import_module("zc_source")
        text = inspect.getsource(module.ideal)            # 从文件加载的模块才拿得到源码
        ok("def ideal" in text and "doc" in text, text)
    finally:
        sys.path.remove(folder)
        sys.modules.pop("zc_source", None)
    eq(inspect.isclass(dict), True)

    class Base:
        def run(self):
            return 1

    class Sub(Base):
        pass
    eq([cls.__name__ for cls in inspect.getmro(Sub)], ["Sub", "Base", "object"])
    ok(any(name == "run" for name, _ in inspect.getmembers(Sub, predicate=inspect.isfunction)))
    frame = inspect.currentframe()
    ok(frame is not None and frame.f_code.co_name == "introspect_inspect")
    eq(frame.f_back is not None, True)
    eq(inspect.isgenerator((x for x in [])), True)
    eq(inspect.isawaitable(_coroutine()), True)
    ok(inspect.iscoroutinefunction(_async_function))
    ok("id" in " ".join(dir(__builtins__)) if isinstance(__builtins__, dict) is False else "id" in __builtins__)

    class Meta(type):
        pass

    class WithMeta(metaclass=Meta):
        pass
    eq(inspect.isclass(WithMeta), True)
    eq(isinstance(WithMeta, Meta), True)


def Ideal(x):
    """一个普通的函数，给 get_source 用。"""
    return x


async def _async_function():
    return 1


def _coroutine():
    return _async_function()


@check("缓存、命令行、配置、路径")
def introspect_misc():
    write(os.path.join(WORK, "linecache_target.txt"), "第一行\n第二行\n")
    eq(linecache.getline(os.path.join(WORK, "linecache_target.txt"), 2), "第二行\n")
    linecache.clearcache()
    import getopt
    eq(getopt.getopt(["-a", "-b", "value"], "ab:"), ([("-a", ""), ("-b", "value")], []))
    eq(getopt.getopt(["-a", "extra"], "a"), ([("-a", "")], ["extra"]))
    import gettext
    eq(gettext.translation("zc", fallback=True).gettext("x"), "x")
    import mimetypes
    eq(mimetypes.guess_type("a.json")[0], "application/json")
    ok(mimetypes.guess_type("a.unknown-ext")[0] is None)
    eq(sysconfig.get_paths()["stdlib"].endswith(("lib/python3.13", "python3.13")), True)
    ok(sysconfig.get_config_var("SOABI") or "SITE_PACKAGES" in sysconfig.get_paths())
    eq(os.path.basename(sys.executable) or sys.executable, sys.executable.split("/")[-1])
    ok(platform.python_version().startswith("3.13"))
    eq(platform.machine() in ("aarch64", "arm64"), True)
    eq(platform.system(), "Android" if ON_DEVICE else platform.system())   # 安卓上 platform.system() 返回 "Android"


@check("日志")
def introspect_logging():
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
    logger = logging.getLogger("zc_selfcheck")
    logger.setLevel(logging.DEBUG)
    logger.addHandler(handler)
    logger.propagate = False
    try:
        logger.info("中文 %s", "参数")
        logger.debug("调试")
    finally:
        logger.removeHandler(handler)
    ok("INFO zc_selfcheck 中文 参数" in stream.getvalue())
    ok("DEBUG zc_selfcheck 调试" in stream.getvalue())
    records = []

    class Catcher(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())
    catcher = Catcher()
    logger.addHandler(catcher)
    try:
        logger.warning("w %d", 5)
    finally:
        logger.removeHandler(catcher)
    eq(records, ["w 5"])


@check("runpy：按路径运行脚本")
def introspect_runpy():
    path = os.path.join(new_dir("runpy"), "script.py")
    write(path, "import sys\nprint('run', sys.argv[0].endswith('script.py'))\n")
    saved = sys.argv
    sys.argv = [path]
    try:
        with contextlib.redirect_stdout(io.StringIO()) as buffer:
            runpy.run_path(path, run_name="__main__")
        ok("run True" in buffer.getvalue(), buffer.getvalue())
    finally:
        sys.argv = saved
