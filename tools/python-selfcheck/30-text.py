# 30 文本、编码、正则：字符串和字节的操作、各种中文编码、Unicode 数据库、正则、几个文本小工具。

import array
import codecs
import difflib
import html.entities
import html
import html.parser
import pprint
import reprlib
import string
import textwrap
import unicodedata

section("文本、编码、正则")


@check("字符串方法")
def text_str():
    eq("  Hello, 世界  ".strip(), "Hello, 世界")
    eq("a,b,,c".split(","), ["a", "b", "", "c"])
    eq("a,b,,c".rsplit(",", 1), ["a,b,", "c"])
    eq("  a  b ".split(), ["a", "b"])
    eq("a\nb\r\nc".splitlines(keepends=True), ["a\n", "b\r\n", "c"])
    eq("a-b-c".partition("-"), ("a", "-", "b-c"))
    eq("a-b-c".rpartition("-"), ("a-b", "-", "c"))
    eq("abcabc".replace("b", "X", 1), "aXcabc")
    eq("abcabc".find("b", 3), 4)
    eq("abcabc".count("bc"), 2)
    eq("prefix_name".removeprefix("prefix_"), "name")
    eq("name.txt".removesuffix(".txt"), "name")
    eq("42".zfill(5), "00042")
    eq("ab".ljust(5, "."), "ab...")
    eq("a\tb".expandtabs(4), "a   b")
    eq("aA".swapcase(), "Aa")
    eq("hello world".title(), "Hello World")
    eq("ß".casefold(), "ss")
    eq("²".isdigit(), True)
    eq("Ⅷ".isnumeric(), True)
    eq("½".isdecimal(), False)
    ok("a1_中".isidentifier() and not "1a".isidentifier())
    eq("abc".startswith(("x", "a")), True)
    eq("x=1".translate(str.maketrans("x", "y")), "y=1")
    eq("%s=%d" % ("a", 3), "a=3")
    eq("{} and {name}".format(1, name="n"), "1 and n")
    eq("{a[b]}".format(a={"b": 7}), "7")
    eq("{:.3f}".format(3.14159), "3.142")
    eq("{:,}".format(1234567), "1,234,567")
    value = 3
    eq(f"{value} {value!r} {value:04d} {value =}", "3 3 0003 value =3")  # 3.13 起等号后面不留空格
    eq(f"{'a' if value == 3 else 'b'}", "a")  # 3.12 起里面可以用同样的引号
    eq("-".join(["a", "b"]), "a-b")
    eq(len("\U0001F600"), 1)
    eq("中" * 3, "中中中")


@check("字节和内存视图")
def text_bytes():
    data = bytearray(b"hello")
    data[0] = 72
    data.extend(b"!")
    eq(bytes(data), b"Hello!")
    eq(bytes.fromhex("e4b8ad").decode(), "中")
    eq("中".encode().hex(), "e4b8ad")
    eq(b"a,b".split(b","), [b"a", b"b"])
    eq(b"  x ".strip(), b"x")
    eq(b"Hello".lower(), b"hello")
    eq(b"%s=%d" % (b"a", 3), b"a=3")
    view = memoryview(b"abcdef")
    eq(view[2:4].tobytes(), b"cd")
    eq(view.cast("B")[0], 97)
    eq(memoryview(array.array("i", [1, 2])).cast("B").tobytes(), b"\x01\x00\x00\x00\x02\x00\x00\x00")
    numbers = memoryview(array.array("i", [1, 2]))
    numbers[0] = 5
    eq(numbers.tolist(), [5, 2])
    eq(b"\x00" in bytes(3), True)


@check("编码解码：中文的各种编码、错误处理、增量解码")
def text_codecs():
    for encoding in ("gb2312", "gbk", "gb18030", "big5", "big5hkscs", "shift_jis", "cp932", "euc-jp", "iso2022_jp", "euc-kr", "cp949"):
        text = "中文"
        eq(text.encode(encoding).decode(encoding), text, encoding)
    eq("中".encode("gb18030"), b"\xd6\xd0")
    eq("中".encode("big5"), b"\xa4\xa4")
    eq("中".encode("shift_jis"), b"\x92\x86")
    eq("가".encode("euc-kr"), b"\xb0\xa1")
    eq("あ".encode("euc-jp"), b"\xa4\xa2")
    for encoding in ("utf-8", "utf-8-sig", "utf-16", "utf-16-le", "utf-16-be", "utf-32", "utf-32-le", "utf-32-be", "latin-1", "cp1252", "ascii"):
        text = "plain ascii text"
        eq(text.encode(encoding).decode(encoding), text, encoding)
    eq("中文".encode("utf-8-sig").startswith(codecs.BOM_UTF8), True)
    eq("中文".encode("utf-16").decode("utf-16"), "中文")
    raises(UnicodeEncodeError, lambda: "中".encode("ascii"))
    eq("中".encode("ascii", "replace"), b"?")
    eq("中".encode("ascii", "xmlcharrefreplace"), b"&#20013;")
    eq("中".encode("ascii", "backslashreplace"), b"\\u4e2d")
    eq(b"\xe4\xb8".decode("utf-8", "ignore"), "")
    eq(b"\xe4\xb8\xad\xff".decode("utf-8", "replace"), "中\ufffd")
    decoder = codecs.getincrementaldecoder("utf-8")()
    eq(decoder.decode("中".encode()[:1]), "")
    eq(decoder.decode("中".encode()[1:]), "中")
    eq(codecs.lookup("gb18030").name, "gb18030")
    eq(codecs.decode("中文".encode("gbk"), "gbk"), "中文")
    eq(b"\\u4e2d".decode("unicode_escape"), "中")
    eq(codecs.encode(b"abc", "base64_codec"), b"YWJj\n")
    eq(codecs.encode(b"abc", "hex_codec"), b"616263")
    eq(codecs.encode(b"abc", "zlib_codec")[:2], b"x\x9c")
    ok(codecs.encode(b"abc", "bz2_codec").startswith(b"BZh"))
    eq(codecs.decode(codecs.encode(b"abc", "quopri_codec"), "quopri_codec"), b"abc")
    eq(codecs.decode(b"xn--fiqs8s.cn", "idna"), "中国.cn")
    seen = []

    def handler(error):
        seen.append(error.start)
        return "?", error.end
    codecs.register_error("zc_selfcheck", handler)
    eq("中a中".encode("ascii", "zc_selfcheck"), b"?a?")
    eq(seen, [0, 2])


@check("Unicode 数据库")
def text_unicode():
    eq(unicodedata.category("a"), "Ll")
    eq(unicodedata.category("中"), "Lo")
    eq(unicodedata.name("A"), "LATIN CAPITAL LETTER A")
    eq(unicodedata.lookup("LATIN SMALL LETTER A"), "a")
    eq(unicodedata.normalize("NFC", "e\u0301"), "\xe9")
    eq(unicodedata.normalize("NFD", "\xe9"), "e\u0301")
    eq(unicodedata.normalize("NFKC", "\uff41\uff42"), "ab")
    eq(unicodedata.digit("٥"), 5)
    eq(unicodedata.numeric("½"), 0.5)
    eq(unicodedata.east_asian_width("中"), "W")
    eq(unicodedata.combining("\u0301"), 230)


@check("正则")
def text_re():
    eq(re.findall(r"\d+", "a1b22c333"), ["1", "22", "333"])
    eq(re.sub(r"(\w+) (\w+)", r"\2 \1", "hello world", count=1), "world hello")
    match = re.match(r"(?P<year>\d{4})-(?P<month>\d{2})", "2026-01-02")
    eq((match.group("month"), match[0], match.span(1)), ("01", "2026-01", (0, 4)))
    eq(re.split(r"[,;]\s*", "a, b;c"), ["a", "b", "c"])
    eq(re.findall(r"^b", "a\nb\nc", re.M), ["b"])
    eq(re.findall(r"(?i)ABC", "abc"), ["abc"])
    eq(re.findall(r"(?<=#)\w+", "#one #two"), ["one", "two"])
    eq(re.findall(r"\d+(?!px)", "1px 2em"), ["2"])
    eq(re.sub(r"\s+", " ", " a   b "), " a b ")
    eq(re.fullmatch(r"a+", "aaa").group(), "aaa")
    eq(re.fullmatch(r"a+", "aab"), None)
    pattern = re.compile(r"(a)(b)?")
    eq([(m.group(1), m.group(2)) for m in pattern.finditer("a ab")], [("a", None), ("a", "b")])
    eq(re.findall(r"a++", "aaa"), ["aaa"])  # 3.11 起的占有量词
    eq(re.findall(r"(?>a+)b", "aab"), ["aab"])  # 原子分组
    eq(re.sub(r"\d", lambda m: str(int(m.group()) * 2), "a1b2"), "a2b4")
    eq(re.findall(r"[\u4e00-\u9fff]+", "abc中文def汉字"), ["中文", "汉字"])
    eq(re.split(r"(\s+)", "a b", maxsplit=1), ["a", " ", "b"])
    eq(re.escape("a.b*c"), "a\\.b\\*c")


@check("文本小工具：模板、换行、差异、美化打印、HTML")
def text_tools():
    eq(string.Template("$name is $$ $age").substitute(name="a", age=1), "a is $ 1")
    eq(string.Template("$name $missing").safe_substitute(name="a"), "a $missing")
    eq(textwrap.wrap("a b c d e f", width=6), ["a b c", "d e f"])
    ok(len(textwrap.shorten("a " * 30, width=12, placeholder="…")) <= 12)
    eq(textwrap.dedent("    a\n      b\n"), "a\n  b\n")
    eq(textwrap.indent("a\nb\n", "  "), "  a\n  b\n")
    eq(list(difflib.unified_diff(["a", "b", "c"], ["a", "B", "c"], lineterm="", n=0))[-2:], ["-b", "+B"])
    eq(difflib.SequenceMatcher(None, "abcd", "abXd").ratio(), 0.75)
    eq(difflib.get_close_matches("appel", ["apple", "pear"]), ["apple"])
    ok("..." in reprlib.repr(set(range(100))))
    eq(pprint.isreadable(pprint.pformat({"b": 1, "a": [1, 2, 3]}, width=12)), True)
    eq(html.escape('<b>&"\''), "&lt;b&gt;&amp;&quot;&#x27;")
    eq(html.unescape("&lt;b&gt; 中"), "<b> 中")
    got = []
    parser = html.parser.HTMLParser()
    parser.handle_starttag = lambda tag, attrs: got.append(("start", tag, sorted(attrs)))
    parser.handle_endtag = lambda tag: got.append(("end", tag))
    parser.feed('<p class="x">hi<br/>there</p>')
    parser.close()
    eq(got, [("start", "p", [("class", "x")]), ("start", "br", []), ("end", "br"), ("end", "p")])  # <br/> 会连着报开始和结束
    eq(html.entities.html5["amp"], "&")
