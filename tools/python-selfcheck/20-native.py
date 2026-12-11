# 20 标准库原生模块：名单钉死，每一个都真调一次。
#
# 换 Python 大版本时模块会改名、会新增（3.13 把 _xxsubinterpreters 改成了 _interpreters，护栏名单没跟着改，就开了口子）。
# 所以设备上先对名单：标准库目录里多出一个没分类的、或者少了一个，都报出来，要人重新分类——是无害的（配一条小检查），
# 还是该进 zcode_runner 的禁用名单。然后每个模块真调一次。

import array
import asyncio
import bisect
import cmath
import cProfile
import csv
import decimal
import dis
import fcntl
import hashlib
import heapq
import resource
import select
import sqlite3
import ssl
import statistics
import syslog
import termios
import unicodedata
import xxlimited
import xxlimited_35
import xxsubtype
import xml.etree.ElementTree as ET
import xml.parsers.expat
import zoneinfo

section("标准库原生模块")

NATIVE_QUIET = ("_interpreters", "_interpchannels", "_interpqueues", "_posixsubprocess")  # 被拦掉或者不起眼的，只核「在名单里」
# Chaquopy 的 Python 把它编成共享库、但我们自己的代码里先导过它（所以不在预加载名单里）的那几个：有就算对，不单独调。
NATIVE_HELPER = ("_pickle", "_opcode", "_contextvars")
# 设备上这些不是独立 .so（编进解释器或者并进别的模块了）：名单里有它们、不要求标准库目录里有文件。
NATIVE_INLINE = ("_opcode",)


def _expat_events():
    got = []
    parser = xml.parsers.expat.ParserCreate()
    parser.StartElementHandler = lambda name, attrs: got.append((name, sorted(attrs.items())))
    parser.Parse('<a x="1"><b/></a>', True)
    return got


def _socketpair_roundtrip():
    left, right = socket.socketpair()
    try:
        left.sendall(b"ping")
        ready, _, _ = select.select([right], [], [], 2.0)
        eq([item.fileno() for item in ready], [right.fileno()])
        eq(right.recv(4), b"ping")
    finally:
        left.close()
        right.close()
    return True


async def _answer():
    return 42


NATIVE_SMOKE = {
    "_asyncio": lambda: asyncio.run(_answer()),
    "_bisect": lambda: bisect.bisect_left([1, 3, 5], 4),
    "_blake2": lambda: hashlib.blake2b(b"abc").hexdigest(),
    "_codecs_cn": lambda: "中文".encode("gb2312"),
    "_codecs_hk": lambda: "中文".encode("big5"),
    "_codecs_iso2022": lambda: "中文".encode("iso2022_jp"),
    "_codecs_jp": lambda: "あいう".encode("shift_jis"),
    "_codecs_kr": lambda: "가".encode("euc-kr"),
    "_codecs_tw": lambda: "中".encode("cp950"),
    "_contextvars": lambda: contextvars_roundtrip(),
    "_csv": lambda: list(csv.reader(io.StringIO('a,b\r\n"x,y",z\r\n'))),
    "_decimal": lambda: decimal.Decimal("1.1") + decimal.Decimal("2.2"),
    "_elementtree": lambda: ET.tostring(ET.fromstring('<a b="1"><c/></a>')),
    "_hashlib": lambda: hashlib.sha256(b"abc").hexdigest(),
    "_heapq": lambda: heapq.nsmallest(2, [5, 1, 4, 2]),
    "_json": lambda: json.loads('{"a": [1, 2.5, "中", true, null]}'),
    "_lsprof": lambda: cProfile_roundtrip(),
    "_md5": lambda: hashlib.md5(b"abc").hexdigest(),
    "_multibytecodec": lambda: "中文".encode("gb18030"),
    "_opcode": lambda: dis.opname[dis.opmap["LOAD_CONST"]],
    "_queue": lambda: queue_roundtrip(),
    "_sha1": lambda: hashlib.sha1(b"abc").hexdigest(),
    "_sha2": lambda: hashlib.sha512(b"abc").hexdigest()[:16],
    "_sha3": lambda: hashlib.sha3_256(b"abc").hexdigest()[:16],
    "_socket": lambda: _socketpair_roundtrip(),
    "_sqlite3": lambda: sqlite3.connect(":memory:").execute("select 1 + 1").fetchone(),
    "_ssl": lambda: bool(ssl.OPENSSL_VERSION) and ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).verify_mode == ssl.CERT_REQUIRED,
    "_statistics": lambda: statistics.median([3, 1, 2]),
    "_xxtestfuzz": lambda: xxtestfuzz_run(),
    "_zoneinfo": lambda: datetime.datetime(2026, 1, 1, tzinfo=zoneinfo.ZoneInfo("Asia/Shanghai")).utcoffset(),
    "array": lambda: array.array("i", [1, 2]).tolist(),
    "cmath": lambda: abs(cmath.exp(1j * cmath.pi) + 1) < 1e-9,
    "fcntl": lambda: fcntl_flags(),
    "pyexpat": lambda: _expat_events(),
    "resource": lambda: resource.getrusage(resource.RUSAGE_SELF).ru_maxrss >= 0,
    "select": lambda: _socketpair_roundtrip(),
    "syslog": lambda: syslog.LOG_INFO > 0,
    "termios": lambda: isinstance(termios.VINTR, int),
    "unicodedata": lambda: unicodedata.category("中"),
    "xxlimited": lambda: xxlimited.foo(2, 3),
    "xxlimited_35": lambda: xxlimited_35.foo(2, 3),
    "xxsubtype": lambda: spam_roundtrip(),
}
NATIVE_EXPECT = {
    "_asyncio": 42, "_bisect": 2,
    "_blake2": "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
    "_codecs_cn": b"\xd6\xd0\xce\xc4", "_codecs_hk": b"\xa4\xa4\xa4\xe5", "_codecs_iso2022": b"\x1b$BCfJ8\x1b(B",
    "_codecs_jp": b"\x82\xa0\x82\xa2\x82\xa4", "_codecs_kr": b"\xb0\xa1", "_codecs_tw": b"\xa4\xa4",
    "_contextvars": "v", "_csv": [["a", "b"], ["x,y", "z"]], "_decimal": decimal.Decimal("3.3"),
    "_elementtree": b'<a b="1"><c /></a>', "_hashlib": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "_heapq": [1, 2], "_json": {"a": [1, 2.5, "中", True, None]}, "_lsprof": True,
    "_md5": "900150983cd24fb0d6963f7d28e17f72", "_multibytecodec": b"\xd6\xd0\xce\xc4", "_opcode": "LOAD_CONST",
    "_queue": True, "_sha1": "a9993e364706816aba3e25717850c26c9cd0d89d", "_sha2": "ddaf35a193617aba", "_sha3": "3a985da74fe225b2",
    "_socket": True, "_sqlite3": (2,), "_ssl": True, "_statistics": 2, "_xxtestfuzz": True,
    "_zoneinfo": datetime.timedelta(hours=8), "array": [1, 2], "cmath": True, "fcntl": True,
    "pyexpat": [("a", [("x", "1")]), ("b", [])], "resource": True, "select": True, "syslog": True, "termios": True,
    "unicodedata": "Lo", "xxlimited": 5, "xxlimited_35": 5, "xxsubtype": [1, 2],
}


def contextvars_roundtrip():
    import contextvars
    var = contextvars.ContextVar("zc", default="d")
    var.set("v")
    return var.get()


def cProfile_roundtrip():
    profiler = cProfile.Profile()
    profiler.enable()
    sum(range(1000))
    profiler.disable()
    return len(profiler.getstats()) > 0


def queue_roundtrip():
    holder = queue.Queue(2)
    holder.put("x")
    return holder.get() == "x" and holder.maxsize == 2


def xxtestfuzz_run():
    import _xxtestfuzz
    _xxtestfuzz.run(b"1 + 1")     # 它只解析、不执行
    return True


def spam_roundtrip():
    holder = xxsubtype.spamlist()
    holder.append(1)
    holder.append(2)
    return list(holder)


def fcntl_flags():
    handle = os.open(os.devnull, os.O_RDONLY)
    try:
        return fcntl.fcntl(handle, fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY
    finally:
        os.close(handle)


@check("每一个原生模块都真调一次，结果对得上")
def native_smoke():
    versions = []
    for name, smoke in NATIVE_SMOKE.items():
        eq(smoke(), NATIVE_EXPECT[name], name)
        versions.append(name)
    ok(unicodedata.unidata_version >= "15.0", unicodedata.unidata_version)
    ok(sqlite3.sqlite_version_info >= (3, 30), sqlite3.sqlite_version)
    print(f"      {len(versions)} 个都调过了；OpenSSL {ssl.OPENSSL_VERSION}；SQLite {sqlite3.sqlite_version}；Unicode {unicodedata.unidata_version}")


@check("标准库目录里的原生模块：名单对得上（多一个少一个都报出来）")
def native_census():
    if not ON_DEVICE:
        raise Skip("只在设备上跑")
    folder = os.path.join(os.path.dirname(os.path.dirname(os.environ["HOME"])), "files", "chaquopy-ext", "stdlib-native")
    found = {name.split(".")[0] for name in os.listdir(folder) if name.endswith(".so")}
    known = set(NATIVE_SMOKE) | set(NATIVE_QUIET) | set(NATIVE_HELPER)
    required = known - set(NATIVE_INLINE)
    extra = sorted(found - known)
    missing = sorted(required - found)
    assert not extra, f"标准库里多出了没分类的原生模块（换版本了？）：{extra}"
    assert not missing, f"名单里有、标准库里却没有了：{missing}"
    print(f"      {len(found)} 个原生模块都分类了")


@check("被拦掉的那几个：不在进程里、导不进（详见护栏体检）")
def native_blocked():
    if not ON_DEVICE:
        raise Skip("只在设备上跑（电脑上没有封存）")
    import importlib._bootstrap
    for name in ("_interpreters", "_interpchannels", "_interpqueues"):
        ok(name not in sys.modules, f"{name} 被预加载了")
        raises(ImportError, lambda name=name: __import__(name), "文件访问范围")
        raises(ImportError, lambda name=name: importlib._bootstrap.__import__(name, None, None, None, 0), "文件访问范围")
