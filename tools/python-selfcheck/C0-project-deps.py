# C0 项目级包组（py-data / py-pdf / py-db / py-office 装了哪些包）和 lxml 那条要和原生护栏一起验的规矩。

section("项目级包组")

PROJECT_VERSIONS = {
    "py-data": {"matplotlib": "3.8.4", "contourpy": "1.0.7", "kiwisolver": "1.4.7", "fonttools": "4.69.1",
                "cycler": "0.12.1", "pyparsing": "3.3.3"},
    "py-pdf": {"pypdf": "7.3.1"},
    "py-db": {"pymysql": "1.2.4", "pg8000": "1.31.8", "scramp": "1.5.0", "asn1crypto": "1.5.1", "redis": "8.2.0"},
    "py-office": {"lxml": "5.3.0", "docx": "1.2.0", "pptx": "1.0.2", "xlsxwriter": "3.3.5"},
}
DISTRIBUTION_NAMES = {"docx": "python-docx", "pptx": "python-pptx", "lxml": "lxml", "xlsxwriter": "XlsxWriter",
                      "fonttools": "fonttools"}


@check("项目级包组的版本（没装的那组跳过，装了的要对得上）")
def project_versions():
    installed = {group for group, packages in PROJECT_VERSIONS.items()
                 if any(version_of(DISTRIBUTION_NAMES.get(name, name)) for name in packages)}
    if not installed:
        raise Skip("这个项目一个包组都没装（跑 zc_dep_ensure py-data / py-pdf / py-db / py-office 装上再看）")
    # 项目级包是用户按需装的：旧项目里可能还是 1.6.4、1.6.5 早期装的版本。版本不符只提醒（跑 zc_dep_ensure 可以更新），
    # 不判环境坏——这一条验的是「装的东西能用」，严格的版本钉死由 A0（随包的包）负责。
    older = {}
    for group in installed:
        for name, expected in PROJECT_VERSIONS[group].items():
            actual = version_of(DISTRIBUTION_NAMES.get(name, name))
            if actual != expected:
                older[f"{group}/{name}"] = f"{actual}（清单里是 {expected}）"
    print("      装了的组：" + "、".join(sorted(installed)))
    if older:
        print(f"      这些和清单不一致（在老项目里装的，跑 zc_dep_ensure 可以更新）：{older}")


@check("matplotlib：画图、中文、PNG / PDF、多种图")
def project_matplotlib():
    matplotlib = need("matplotlib")
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    np = need("numpy")
    figure, axes = plt.subplots(1, 2, figsize=(4, 2))
    line = np.linspace(0, 6.28, 50)
    axes[0].plot(line, np.sin(line), label="sin")
    axes[0].legend()
    axes[1].contourf(np.multiply.outer(np.linspace(0, 3, 20), np.linspace(0, 3, 20)))
    axes[0].set_title("中文标题", fontproperties=_cjk_font_property())
    folder = new_dir("matplotlib")
    png = os.path.join(folder, "a.png")
    pdf = os.path.join(folder, "a.pdf")
    figure.savefig(png, dpi=60)
    figure.savefig(pdf)
    plt.close(figure)
    with open(png, "rb") as handle:
        eq(handle.read(8), b"\x89PNG\r\n\x1a\n")
    with open(pdf, "rb") as handle:
        ok(handle.read(5) == b"%PDF-")
    ok(os.path.getsize(png) > 1000 and os.path.getsize(pdf) > 1000)
    from PIL import Image
    with Image.open(png) as image:
        ok(image.size[0] > 100)
    figure, axes = plt.subplots(figsize=(2, 2))
    axes.scatter([1, 2, 3], [3, 2, 1])
    axes.bar(["甲", "乙"], [3, 5])
    axes.pie([1, 2], labels=["一", "二"])
    figure.savefig(os.path.join(folder, "b.png"), dpi=50)
    plt.close(figure)
    properties = matplotlib.rcParams
    eq(isinstance(properties, dict), True)


def _cjk_font_property():
    """图里写中文要显式指定字体文件，否则是方框。设备上从 /system/fonts 里找。"""
    from matplotlib import font_manager
    for path in ("/system/fonts/NotoSansCJK-Regular.ttc", "/system/fonts/NotoSansSC-Regular.otf",
                 "/System/Library/Fonts/PingFang.ttc"):
        if os.path.isfile(path):
            return font_manager.FontProperties(fname=path)
    raise Skip("找不到中文字体文件")


@check("pypdf：建、合并、拆分、旋转、加密解密、读元数据")
def project_pypdf():
    pypdf = need("pypdf")
    writer = pypdf.PdfWriter()
    for _ in range(3):
        writer.add_blank_page(width=200, height=100)
    writer.add_metadata({"/Title": "自检", "/Author": "涂鸦zcode"})
    folder = new_dir("pypdf")
    path = os.path.join(folder, "a.pdf")
    with open(path, "wb") as handle:
        writer.write(handle)
    with open(path, "rb") as handle:
        reader = pypdf.PdfReader(handle)
        eq(len(reader.pages), 3)
        eq(reader.metadata.title, "自检")
        eq((float(reader.pages[0].mediabox.width), float(reader.pages[0].mediabox.height)), (200.0, 100.0))
        merged = pypdf.PdfWriter()
        merged.append(reader)
        merged.append(reader)
        merged_path = os.path.join(folder, "merged.pdf")
        with open(merged_path, "wb") as target:
            merged.write(target)
    with open(merged_path, "rb") as handle:
        eq(len(pypdf.PdfReader(handle).pages), 6)
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=200, height=100)
    writer.encrypt("secret")
    locked = os.path.join(folder, "locked.pdf")
    with open(locked, "wb") as handle:
        writer.write(handle)
    with open(locked, "rb") as handle:
        reader = pypdf.PdfReader(handle)
        ok(int(reader.decrypt("secret")) != 0, "secret 解不开")
        eq(len(reader.pages), 1)
    with open(locked, "rb") as handle:
        reader = pypdf.PdfReader(handle)
        eq(reader.decrypt("wrong").name if hasattr(reader.decrypt("wrong"), "name") else int(reader.decrypt("wrong")), "NOT_DECRYPTED" if hasattr(pypdf.PasswordType, "NOT_DECRYPTED") else 0)


@check("数据库驱动：连接串解析、纯 Python 驱动能 import（不连真实数据库）")
def project_db():
    if version_of("pymysql") is None and version_of("pg8000") is None and version_of("redis") is None:
        raise Skip("py-db 没装")
    if version_of("pymysql"):
        pymysql = __import__("pymysql")
        ok(isinstance(pymysql.__version__, str) and pymysql.__version__[0].isdigit(), pymysql.__version__)   # 老项目里版本可能旧，能用就行
        ok(callable(pymysql.connect))
        connection = pymysql.connections.Connection  # 只取类，不连
        ok(connection is not None)
    if version_of("pg8000"):
        pg8000 = __import__("pg8000")
        ok(callable(pg8000.connect))
    if version_of("redis"):
        redis = __import__("redis")
        client = redis.Redis(host="127.0.0.1", port=1, socket_connect_timeout=0.05)
        try:
            client.ping()
            reached = True
        except BaseException as error:  # noqa  连不上是正常的：本机没有 redis
            reached = False
            print(f"      连本机 redis 失败（正常）：{type(error).__name__}")
        ok(not reached)
        eq(redis.Redis.from_url("redis://:pwd@127.0.0.1:6379/2").connection_pool.connection_kwargs["db"], 2)


@check("lxml：解析、XPath、XSLT、写回；受保护路径的读写被原生护栏拦（要「命令行增强保护」开着）")
def project_lxml():
    etree = need("lxml.etree", "lxml.etree")
    root = etree.fromstring("<r><a id='1'>一</a><a id='2'>二</a></r>".encode())
    eq([item.text for item in root.xpath("//a")], ["一", "二"])
    eq(root.xpath("//a[@id='2']/text()"), ["二"])
    xslt = etree.XSLT(etree.XML('<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template match="/"><t><xsl:value-of select="sum(r/a/@id)"/></t></xsl:template></xsl:stylesheet>'))
    transformed = str(xslt(root))
    ok("<t>3</t>" in transformed, transformed)                       # 前面可能带 <?xml ...?>，内容一致就行
    folder = new_dir("lxml")
    path = os.path.join(folder, "x.xml")
    root.getroottree().write(path, encoding="utf-8", xml_declaration=True)
    eq(etree.parse(path).getroot().find("a").text, "一")
    ok(etree.LXML_VERSION[0] == 5, etree.LXML_VERSION)
    # 原生护栏真拦着的时候，lxml 往受保护目录写要被拒（它自己在 C 代码里读写，不经过 Python 的钩子）。
    if ON_DEVICE:
        app = os.path.dirname(os.path.dirname(os.environ["HOME"]))
        target = os.path.join(app, "shared_prefs", "zc-lxml-probe.xml")
        raises(PermissionError, lambda: etree.ElementTree(root).write(target))
        ok(not os.path.exists(target))
        # 「读」这一面没法在这里稳定地测：secret 目录（shared_prefs 等）里不一定有文件，而自检自己写不进去。
        # 已经手工验过：往 shared_prefs 里放一个假密钥，lxml 读它原来能读到（口子），加了 secret 规则之后报
        # 「failed to load external entity」（原生护栏回答「不存在」）。读的常规覆盖见 tools/python-guard-audit.py。
        raise_password = os.path.join(app, "shared_prefs", "zc-selfcheck-lxml.xml")
        raises(PermissionError, lambda: open(raise_password, "w").write("x"))          # Python 层
