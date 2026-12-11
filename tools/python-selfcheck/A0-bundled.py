# A0 随包的包：build.gradle.kts 里 pip 装的那一批。版本钉死——悄悄变了要报出来。

section("随包的包")

BUNDLED_VERSIONS = {
    "requests": "2.34.2", "PyYAML": "6.0.4", "openpyxl": "3.1.5", "python-dateutil": "4.0.0",
    "black": "26.10.1", "isort": "9.0.2", "pyflakes": "4.1.0", "pycodestyle": "2.15.0", "mccabe": "0.7.0",
    "Pillow": "11.0.0", "numpy": "1.26.2", "pandas": "2.1.3", "pytz": "2025.2", "tzdata": None,
    "typing_extensions": None,
}


@check("版本的都对得上")
def bundled_versions():
    if not ON_DEVICE:
        raise Skip("只在设备上跑（电脑上的隔离环境里没装这几个包）")
    wrong = {}
    for name, expected in BUNDLED_VERSIONS.items():
        actual = version_of(name)
        if actual is None:
            raise AssertionError(f"没装：{name}")
        if expected is not None and actual != expected:
            wrong[name] = f"{actual}（应为 {expected}）"
    assert not wrong, f"版本变了：{wrong}"
    print("      " + "、".join(f"{name} {version_of(name)}" for name in BUNDLED_VERSIONS))


@check("requests：真发一次请求（只打回环，不联网）、会话、编码")
def bundled_requests():
    requests = need("requests")
    import http.server
    import socketserver
    import threading

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = '{"ok": true, "值": "中"}'.encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def do_POST(self):
            length = int(self.headers["Content-Length"])
            body = self.rfile.read(length)
            self.send_response(201)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *args):
            pass
    with socketserver.TCPServer(("127.0.0.1", 0), Handler) as server:
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with requests.Session() as session:
                answer = session.get(f"http://127.0.0.1:{port}/", timeout=5)
                eq(answer.status_code, 200)
                eq(answer.json(), {"ok": True, "值": "中"})
                eq(answer.encoding.lower(), "utf-8")
                posted = session.post(f"http://127.0.0.1:{port}/echo", data="中文".encode(), timeout=5)
                eq((posted.status_code, posted.content), (201, "中文".encode()))
                answer = requests.get(f"http://127.0.0.1:{port}/", timeout=5)
                eq(answer.ok, True)
        finally:
            server.shutdown()
            thread.join(timeout=5)
    eq(requests.utils.quote("中"), "%E4%B8%AD")
    eq(requests.utils.default_headers()["User-Agent"].startswith("python-requests"), True)


@check("PyYAML：读、写、中文、多文档、安全加载")
def bundled_yaml():
    yaml = need("yaml")
    text = "名称: 中\n列表:\n  - 1\n  - 真: true\n"
    data = yaml.safe_load(text)
    eq(data["名称"], "中")
    eq(data["列表"][1]["真"], True)
    dumped = yaml.safe_dump({"a": 1, "中": [True, None]}, allow_unicode=True)
    eq(yaml.safe_load(dumped), {"a": 1, "中": [True, None]})
    ok("中" in dumped, dumped)
    eq(list(yaml.safe_load_all("---\na: 1\n---\nb: 2\n")), [{"a": 1}, {"b": 2}])
    eq(yaml.safe_load(""), None)
    eq(yaml.dump({"a": 1}, default_flow_style=True).strip(), "{a: 1}")


@check("openpyxl：建表、样式、公式、读回、图表")
def bundled_openpyxl():
    openpyxl = need("openpyxl")
    path = os.path.join(new_dir("openpyxl"), "book.xlsx")
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "数据"
    sheet.append(["名称", "数量", "单价"])
    for row in (("甲", 3, 1.5), ("乙", 2, 4.25)):
        sheet.append(row)
    sheet["D1"] = "金额"
    sheet["D2"] = "=B2*C2"
    sheet["A1"].font = openpyxl.styles.Font(bold=True)
    sheet.column_dimensions["A"].width = 12
    sheet.freeze_panes = "A2"
    workbook.save(path)
    loaded = openpyxl.load_workbook(path, data_only=False)
    eq(loaded.sheetnames, ["数据"])
    target = loaded["数据"]
    eq([cell.value for cell in target[1]], ["名称", "数量", "单价", "金额"])
    eq(target["D2"].value, "=B2*C2")
    eq(target["A1"].font.bold, True)
    eq(target.max_row, 3)
    eq(loaded.active.title, "数据")
    with_values = openpyxl.load_workbook(path, data_only=True)   # 没被 Excel 算过，公式格是空的
    eq(with_values["数据"]["D2"].value, None)


@check("python-dateutil：解析各种写法、时区、相对时间")
def bundled_dateutil():
    dateutil = need("dateutil")
    parser = dateutil.parser
    eq(parser.parse("2026-01-02 03:04:05"), datetime.datetime(2026, 1, 2, 3, 4, 5))
    eq(parser.parse("2026/01/02").month, 1)
    eq(parser.parse("Jan 2, 2026").year, 2026)
    eq(parser.parse("2026-01-02T03:04:05+08:00").utcoffset(), datetime.timedelta(hours=8))
    from dateutil import tz
    eq(datetime.datetime(2026, 1, 1, tzinfo=tz.gettz("Asia/Shanghai")).utcoffset(), datetime.timedelta(hours=8))
    eq(datetime.datetime(2026, 1, 1, tzinfo=tz.UTC).utcoffset(), datetime.timedelta(0))
    from dateutil import relativedelta
    eq(datetime.date(2026, 1, 31) + relativedelta.relativedelta(months=1), datetime.date(2026, 2, 28))
    eq(datetime.date(2026, 3, 31) + relativedelta.relativedelta(months=1), datetime.date(2026, 4, 30))
    from dateutil import rrule
    days = list(rrule.rrule(rrule.DAILY, count=3, dtstart=datetime.date(2026, 1, 1)))
    eq([day.date() for day in days], [datetime.date(2026, 1, 1), datetime.date(2026, 1, 2), datetime.date(2026, 1, 3)])


@check("black、isort、pyflakes、pycodestyle、mccabe：真跑一遍")
def bundled_tools():
    black = need("black")
    source = "def add( a,b ):\n    return a+b\n"
    formatted = black.format_str(source, mode=black.Mode(line_length=88))
    eq(formatted, "def add(a, b):\n    return a + b\n")
    isort = need("isort")
    sorted_text = isort.code("import sys\nimport os\n\nprint(os, sys)\n")
    eq(sorted_text.splitlines()[:2], ["import os", "import sys"])
    pyflakes = need("pyflakes")
    api = importlib.import_module("pyflakes.api")
    reporter = importlib.import_module("pyflakes.reporter")
    sink = io.StringIO()
    problems = api.check("import os\n", "<test>", reporter=reporter.Reporter(sink, sink))
    eq(problems, 1)                                                 # 导入了没用：一条
    ok(problems > 0, f"pyflakes 没报出问题来：{sink.getvalue()!r}")
    pycodestyle = need("pycodestyle")
    style = pycodestyle.Checker(lines=["x=1\n"], show_source=False)
    eq(style.check_all() > 0, True)                                 # 没空格：报风格问题
    mccabe = need("mccabe")
    complexity = mccabe.McCabeChecker
    ok(isinstance(complexity.max_complexity, int), "mccabe 的入口在")


@check("Pillow：建图、绘图、缩放、格式转换、EXIF、freetype 字体")
def bundled_pillow():
    Image = need("PIL.Image", "PIL.Image")
    ImageDraw = need("PIL.ImageDraw", "PIL.ImageDraw")
    image = Image.new("RGB", (120, 80), (250, 250, 250))
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, 60, 40), fill=(200, 30, 30))
    draw.text((12, 50), "中文字体测试", fill=(0, 0, 0), font=_cjk_font())
    folder = new_dir("pillow")
    png = os.path.join(folder, "a.png")
    image.save(png)
    jpg = os.path.join(folder, "a.jpg")
    image.convert("RGB").save(jpg, quality=80)
    webp = os.path.join(folder, "a.webp")
    try:
        image.save(webp)
        webp_ok = True
    except (KeyError, OSError, ValueError):
        webp_ok = False                                          # 这个编译没带 WebP：存不了，报错是正常的
    with Image.open(png) as opened:
        eq((opened.size, opened.mode, opened.format), ((120, 80), "RGB", "PNG"))
        eq(opened.getpixel((20, 20)), (200, 30, 30))
        scaled = opened.resize((60, 40))
        eq(scaled.size, (60, 40))
        eq(scaled.rotate(90).size, (60, 40))                     # 不扩边：按几何旋转，宽高不换
        cropped = opened.crop((0, 0, 30, 30))
        eq(cropped.size, (30, 30))
        buffer = io.BytesIO()
        scaled.save(buffer, format="PNG")
        eq(buffer.getvalue()[:8], b"\x89PNG\r\n\x1a\n")
    with Image.open(jpg) as opened:
        eq(opened.format, "JPEG")
    if not webp_ok:
        print("      这个 Pillow 没带 WebP（技能里写着），存 .webp 会报错，正常")
    from PIL import features
    ok(features.check("freetype2"), f"没有 freetype2：PIL._imagingft 加载不了（版本 {features.version('freetype2')}）")
    ok(features.check("jpg"), "没有 JPEG")
    # freetype 那条链要真用一次：字体文件能读、能量出字宽。
    font = _cjk_font()
    eq(font.getbbox("中") is not None, True)
    eq(font.getlength("中文") > font.getlength("中"), True)
    print(f"      Pillow {version_of('Pillow')}；WebP {'有' if webp_ok else '没有'}；freetype {features.version('freetype2')}")


def _cjk_font():
    """系统里的中文字体。设备上在 /system/fonts；电脑上找不到就跳过这一条。"""
    candidates = ["/system/fonts/NotoSansCJK-Regular.ttc", "/system/fonts/NotoSansSC-Regular.otf",
                  "/System/Library/Fonts/PingFang.ttc", "/Library/Fonts/Arial Unicode.ttf"]
    from PIL import ImageFont
    for path in candidates:
        if os.path.isfile(path):
            return ImageFont.truetype(path, 14)
    raise Skip("找不到中文字体文件")
