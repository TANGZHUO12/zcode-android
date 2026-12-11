# 66 序列化：pickle、json、csv、XML、configparser、toml、plist。

import configparser
import plistlib
import tomllib
import xml.dom.minidom
import xml.sax
import xml.sax.handler

section("序列化")


@check("pickle：各协议、各种类型、文件流")
def serialize_pickle():
    values = [None, True, 1, 2.5, complex(1, 2), "中", b"\x00", bytearray(b"a"), [1, {"k": (1, 2)}],
              {1, 2}, frozenset([3]), {1: [2]}, range(3), datetime.datetime(2026, 1, 2, 3, 4, 5),
              datetime.date(2026, 1, 2), datetime.timedelta(seconds=90), decimal.Decimal("1.5"),
              fractions.Fraction(1, 3), slice(1, 2, 3), pathlib.PurePosixPath("/x"),
              ipaddress.IPv4Address("1.2.3.4"), collections.Counter(a=1), uuid.UUID("12345678-1234-5678-1234-567812345678")]
    for protocol in range(pickle.HIGHEST_PROTOCOL + 1):
        for value in values:
            eq(pickle.loads(pickle.dumps(value, protocol)), value, f"协议 {protocol}：{type(value).__name__}")
    path = os.path.join(new_dir("pickle"), "items.pkl")
    with open(path, "wb") as handle:
        pickle.dump(1, handle)
        pickle.dump("中", handle, protocol=5)
    with open(path, "rb") as handle:
        eq([pickle.load(handle), pickle.load(handle)], [1, "中"])
    raises(pickle.UnpicklingError, lambda: pickle.loads(b"not a pickle"))
    ok(len(pickle.dumps({"a": 1}, protocol=pickle.HIGHEST_PROTOCOL)) > 0)


@check("json：中文、缩进、特殊值、错误")
def serialize_json():
    text = json.dumps({"名称": "中", "n": [1, 2.5, True, None]}, ensure_ascii=False)
    eq(json.loads(text), {"名称": "中", "n": [1, 2.5, True, None]})
    ok("中文" not in json.dumps("中文"))                     # ensure_ascii 默认转义
    eq(json.loads('"\\u4e2d"'), "中")
    eq(json.loads(json.dumps({"b": 1, "a": 2}, sort_keys=True)), {"a": 2, "b": 1})
    eq(json.dumps({"a": 1}, indent=2), '{\n  "a": 1\n}')
    special = json.loads('{"n": NaN, "i": Infinity}')
    ok(math.isnan(special["n"]) and special["i"] == float("inf"))   # NaN 不等于自己，不能直接比
    raises(ValueError, lambda: json.loads("{bad}"))
    raises(TypeError, lambda: json.dumps(object()))
    eq(json.loads("[]"), [])
    eq(json.dumps([]), "[]")
    eq(json.loads('{"a": {"b": [1, {"c": null}]}}'), {"a": {"b": [1, {"c": None}]}})


@check("csv：读写、方言、字典、引号")
def serialize_csv():
    rows = [["a", "b"], ["中", "1,2"], ['引"号', "换\n行"]]
    target = io.StringIO()
    csv.writer(target).writerows(rows)
    target.seek(0)
    eq(list(csv.reader(target)), rows)
    target = io.StringIO()
    writer = csv.DictWriter(target, fieldnames=["x", "y"])
    writer.writeheader()
    writer.writerows([{"x": 1, "y": 2}])
    target.seek(0)
    eq(list(csv.DictReader(target)), [{"x": "1", "y": "2"}])
    target = io.StringIO()
    csv.writer(target, delimiter=";", quoting=csv.QUOTE_ALL).writerow(["a", "b"])
    eq(target.getvalue(), '"a";"b"\r\n')
    eq(next(csv.reader(io.StringIO("a,b\r\n"), quoting=csv.QUOTE_MINIMAL)), ["a", "b"])
    path = os.path.join(new_dir("csv"), "x.csv")
    with open(path, "w", encoding="utf-8", newline="") as handle:
        csv.writer(handle).writerow(["名称", "值"])
    with open(path, encoding="utf-8", newline="") as handle:
        eq(list(csv.reader(handle)), [["名称", "值"]])
    eq(csv.field_size_limit() > 0, True)


@check("XML：ElementTree、minidom、sax、xpath 风格查找")
def serialize_xml():
    source = '<root><item id="1">一</item><item id="2"><sub/></item></root>'
    root = ET.fromstring(source)
    eq(root.tag, "root")
    eq([item.text for item in root.findall("item")], ["一", None])
    eq(root.find("item").get("id"), "1")
    eq([item.get("id") for item in root.iter("item")], ["1", "2"])
    eq(root.findtext("item"), "一")
    eq(ET.tostring(root, encoding="unicode"), '<root><item id="1">一</item><item id="2"><sub /></item></root>')   # 自闭合标签写成 <sub />
    root.find("item").set("id", "9")
    eq(root.find("item").get("id"), "9")
    tree = ET.ElementTree(ET.Element("t"))
    buffer = io.BytesIO()
    tree.write(buffer, encoding="utf-8", xml_declaration=True)
    ok(buffer.getvalue().startswith(b"<?xml"))
    eq(xml.dom.minidom.parseString("<a><b/></a>").getElementsByTagName("b")[0].tagName, "b")
    seen = []

    class Handler(xml.sax.handler.ContentHandler):
        def startElement(self, name, attrs):
            seen.append(name)
        def characters(self, text):
            if text.strip():
                seen.append(text.strip())
    xml.sax.parseString("<a>一<b/></a>".encode(), Handler())
    eq(seen, ["a", "一", "b"])
    path = os.path.join(new_dir("xml"), "x.xml")
    write(path, '<r><a>1</a></r>')
    eq(ET.parse(path).getroot().findtext("a"), "1")
    raises(ET.ParseError, lambda: ET.fromstring("<a>"))


@check("configparser、toml、plist")
def serialize_configs():
    parser = configparser.ConfigParser()
    parser.read_string("[main]\nname = 中\ncount = 3\n\n[other]\nflag = true\n")
    eq((parser["main"]["name"], parser.getint("main", "count"), parser.getboolean("other", "flag")), ("中", 3, True))
    buffer = io.StringIO()
    parser.write(buffer)
    ok("[main]" in buffer.getvalue())
    parser["main"]["new"] = "值"
    eq(parser["main"]["new"], "值")
    eq(parser.sections(), ["main", "other"])

    data = tomllib.loads('title = "中"\n[owner]\nname = "x"\n[[items]]\nid = 1\n')
    eq((data["title"], data["owner"]["name"], data["items"][0]["id"]), ("中", "x", 1))
    raises(tomllib.TOMLDecodeError, lambda: tomllib.loads("bad = "))

    blob = plistlib.dumps({"name": "中", "count": 2, "flags": [True, False]})
    eq(plistlib.loads(blob), {"name": "中", "count": 2, "flags": [True, False]})
    ok(blob.startswith(b"<?xml") and b"UTF-8" in blob)
    binary = plistlib.dumps({"k": "中"}, fmt=plistlib.FMT_BINARY)
    eq(plistlib.loads(binary), {"k": "中"})
