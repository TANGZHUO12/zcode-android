# 10 运行环境：解释器本身、编码、标准输出，以及 App 这边给的约定（后面几份都用到这些）。

section("运行环境")


@check("解释器版本和基本信息")
def env_basic():
    ok(sys.version_info[:2] == (3, 13), f"不是 3.13：{sys.version}")
    eq(sys.byteorder, "little")
    eq(sys.maxunicode, 0x10FFFF)
    eq(sys.getdefaultencoding().lower(), "utf-8")
    ok(sys.getfilesystemencoding().lower().replace("-", "") == "utf8", sys.getfilesystemencoding())
    eq(repr(0.1 + 0.2), "0.30000000000000004")
    eq(repr(sys.float_info.max), "1.7976931348623157e+308")
    eq(sys.int_info.default_max_str_digits, 4300)
    int("1" * 4300)
    raises(ValueError, lambda: int("1" * 4301), "digit")
    print(f"      {sys.version.split()[0]}  {platform.platform()}  {platform.machine()}  页大小 {os.sysconf('SC_PAGE_SIZE')}")


@check("编码和时区设置")
def env_locale():
    import locale
    ok(locale.getpreferredencoding(False).lower().replace("-", "") in ("utf8", "utf8"), locale.getpreferredencoding(False))
    ok(locale.getencoding().lower().replace("-", "") == "utf8", locale.getencoding())
    eq(len(time.tzname), 2)
    eq(datetime.UTC.utcoffset(None), datetime.timedelta(0))
    print(f"      本地时区 {time.tzname}  UTC 偏移 {-time.timezone // 3600:+d} 小时")


@check("标准输出和标准错误：中文、表情、大段输出")
def env_streams():
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        print("中文输出 ✓", "\U0001F600")
        sys.stdout.write("没有换行的尾巴\n")
        sys.stderr.write("这是一行标准错误\n")
    ok("中文输出 ✓" in out.getvalue() and "\U0001F600" in out.getvalue(), out.getvalue())
    eq(err.getvalue(), "这是一行标准错误\n")
    ok(len("汉字" * 20000) == 40000)


@check("App 给的约定：工作目录、标准输入、资源上限")
def env_app():
    if not ON_DEVICE:
        raise Skip("只在设备上跑")
    home = os.environ["HOME"]
    ok(os.path.isdir(home) and os.access(home, os.W_OK), home)
    eq(os.path.realpath(os.getcwd()), os.path.realpath(home), "python_run 不给 cwd 时应当在主目录里跑")   # 两种写法：/data/user/0 和 /data/data
    eq(sys.stdin.read(), "", "没给标准输入时应当是空的")
    eq(sys.argv, ["<string>"])
    eq(os.get_terminal_size(), os.terminal_size((80, 24)))
    eq(os.get_terminal_size(1), os.terminal_size((80, 24)))
    eq(os.get_exec_path()[0], os.environ["PATH"].split(os.pathsep)[0])
    import resource
    eq(resource.getrlimit(resource.RLIMIT_FSIZE), (256 * 1024 * 1024,) * 2)
    eq(resource.getrlimit(resource.RLIMIT_CORE), (0, 0))
    eq(int(os.environ["ZCODE_PY_MEMORY_KB"]), 1048576)
    ok(os.path.isdir(os.environ.get("MPLCONFIGDIR", "")) or not os.environ.get("MPLCONFIGDIR"))
    print(f"      内存上限 {int(os.environ['ZCODE_PY_MEMORY_KB']) // 1024}MB；默认超时 {os.environ.get('ZCODE_PY_TIMEOUT_MS')}ms")


@check("能读系统字体目录（画图、写文档要用）")
def env_system_fonts():
    if not ON_DEVICE:
        raise Skip("只在设备上跑")
    fonts = os.listdir("/system/fonts")
    ok(len(fonts) > 10, f"/system/fonts 里只有 {len(fonts)} 个文件")
    cjk = [name for name in fonts if "CJK" in name or "NotoSansSC" in name or "NotoSerifSC" in name]
    ok(cjk, "没找到中文字体")
    print(f"      /system/fonts 有 {len(fonts)} 个文件，中文字体如 {cjk[0]}")


@check("下载文件夹能写能删")
def env_download():
    if not ON_DEVICE:
        raise Skip("只在设备上跑")
    target = "/storage/emulated/0/Download/zc-selfcheck-probe.txt"
    with open(target, "w", encoding="utf-8") as handle:
        handle.write("x")
    ok(os.path.isfile(target))
    os.remove(target)
    ok(not os.path.exists(target))
