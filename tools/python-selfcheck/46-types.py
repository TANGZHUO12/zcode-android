# 46 类型系统：拷贝、弱引用、数组、二进制打包、枚举、数据类。

import copy
import enum
import struct
import weakref

section("类型系统")


@check("拷贝")
def types_copy():
    original = {"a": [1], "b": {"c": 2}}
    eq(copy.copy(original)["a"] is original["a"], True)      # 浅拷贝：里面的还是同一个
    deep = copy.deepcopy(original)
    eq(deep["a"] is original["a"], False)
    eq(deep, original)
    cycle = []
    cycle.append(cycle)
    eq(copy.deepcopy(cycle)[0] is not None, True)            # 自己指向自己的也能拷
    eq(copy.deepcopy(len) is len, True)                      # 函数不拷

    @dataclasses.dataclass
    class Point:
        n: int
    eq(dataclasses.replace(Point(1), n=2).n, 2)

    class Plain:
        def __init__(self, n):
            self.n = n
        def __replace__(self, **changes):
            return Plain(changes.get("n", self.n))
    eq(copy.replace(Plain(1), n=5).n, 5)                     # 3.13 新增


@check("弱引用")
def types_weakref():
    seen = []
    raises(TypeError, lambda: weakref.ref(1))

    class Thing:
        pass
    item = Thing()
    ref = weakref.ref(item, lambda dead: seen.append("gone"))
    eq(ref(), item)
    holder = weakref.WeakValueDictionary()
    holder["k"] = item
    group = weakref.WeakSet([item])
    final_calls = []
    finalizer = weakref.finalize(item, final_calls.append, "bye")
    eq((holder["k"], item in group, bool(finalizer.peek())), (item, True, True))
    del item
    eq((ref(), len(holder), len(group)), (None, 0, 0))      # 对象没了：弱引用、弱字典、弱集合里都不剩
    eq(seen, ["gone"])                                       # 弱引用的回调在对象被回收时调用
    eq(final_calls, ["bye"])                                 # finalize 的回调也是在对象被回收时跑，只跑一次
    ok(finalizer.detach() is not True)                       # 跑过了，detach 不再返回 True


@check("数组和二进制打包")
def types_struct():
    eq(struct.calcsize("<ih"), 6)
    eq(struct.calcsize("=I"), 4)
    eq(struct.pack("<IH", 1, 2), b"\x01\x00\x00\x00\x02\x00")
    eq(struct.unpack("<IH", b"\x01\x00\x00\x00\x02\x00"), (1, 2))
    eq(struct.unpack_from(">H", b"xx\x00\x05", 2), (5,))
    eq(struct.pack("!h", -2), b"\xff\xfe")
    eq(struct.pack("4s", b"ab"), b"ab\x00\x00")
    eq([frame for frame in struct.iter_unpack("<h", b"\x01\x00\x02\x00")], [(1,), (2,)])
    raises(struct.error, lambda: struct.unpack("i", b"\x00"))
    raises(struct.error, lambda: struct.pack("c", "x"))


@check("枚举")
def types_enum():
    Color = enum.Enum("Color", ["RED", "GREEN"])
    eq((Color.RED.name, Color.RED.value), ("RED", 1))
    raises(ValueError, lambda: Color(3))
    raises(KeyError, lambda: Color["BLUE"])
    eq([member.value for member in Color], [1, 2])
    eq(str(Color.RED), "Color.RED")

    class Level(enum.IntEnum):
        LOW = 1
        HIGH = 3
    eq(Level.HIGH + 1, 4)
    eq(str(Level.HIGH), "3")

    class Tag(enum.StrEnum):
        A = "a"
    eq((str(Tag.A), Tag.A == "a", Tag.A.upper()), ("a", True, "A"))

    class Perm(enum.Flag):
        R = enum.auto()
        W = enum.auto()
    eq((Perm.R | Perm.W) & Perm.W, Perm.W)
    eq(Perm.R in Perm.R | Perm.W, True)
    eq(list(Perm.R | Perm.W), [Perm.R, Perm.W])

    @enum.verify(enum.UNIQUE)
    class Unique(enum.Enum):
        A = 1
        B = 2
    eq(Unique.A.value, 1)

    class Auto(enum.Enum):
        A = enum.auto()
        B = enum.auto()
    eq([member.value for member in Auto], [1, 2])


@check("数据类")
def types_dataclass():
    @dataclasses.dataclass
    class Person:
        name: str
        age: int = 0
        tags: list = dataclasses.field(default_factory=list)
    person = Person("a", age=2)
    eq(dataclasses.asdict(person), {"name": "a", "age": 2, "tags": []})
    eq(dataclasses.astuple(Person("a")), ("a", 0, []))
    eq([field.name for field in dataclasses.fields(person)], ["name", "age", "tags"])
    eq(Person("a").tags is Person("a").tags, False)         # 每个实例各一份
    eq(person.__match_args__, ("name", "age", "tags"))
    match Person("a", age=2):
        case Person(name="a", age=2):
            matched = True
    ok(matched)

    @dataclasses.dataclass(frozen=True)
    class Frozen:
        n: int
    raises(dataclasses.FrozenInstanceError, lambda: setattr(Frozen(1), "n", 2))

    @dataclasses.dataclass(slots=True)
    class Slotted:
        n: int
    raises(AttributeError, lambda: setattr(Slotted(1), "other", 2))

    @dataclasses.dataclass
    class KwOnly:
        a: int
        b: int = dataclasses.field(kw_only=True, default=1)
    eq((KwOnly(1).b, KwOnly(1, b=2).b), (1, 2))

    @dataclasses.dataclass
    class Scaled:
        n: int
        factor: dataclasses.InitVar(int) = 2
        def __post_init__(self, factor):
            self.n = self.n * factor
    eq(Scaled(3).n, 6)
    ok(dataclasses.is_dataclass(Person) and not dataclasses.is_dataclass(1))
