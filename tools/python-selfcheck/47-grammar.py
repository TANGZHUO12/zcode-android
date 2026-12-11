# 47 语法和面向对象：模式匹配、生成器、异常、类型标注、上下文管理、类、警告、内建函数。

import abc
import warnings

section("语法和面向对象")


def classify(value):
    match value:
        case 1 | 2:
            return "small"
        case 3:
            return "three"
        case [1, 2, *rest] if len(rest) == 1:
            return "list3"
        case {"k": found}:
            return f"map{found}"
        case str() as text:
            return f"str{text}"
        case _:
            return "other"


def recurse(depth):
    return recurse(depth + 1)


@check("语法：模式匹配、参数形式、海象、生成器、异常")
def grammar_syntax():
    eq([classify(1), classify(3), classify([1, 2, 3]), classify({"k": 5}), classify("x"), classify(9)],
       ["small", "three", "list3", "map5", "strx", "other"])

    def pos_only(a, /, b, *, c=3):
        return a + b + c
    eq(pos_only(1, b=2), 6)
    raises(TypeError, lambda: pos_only(a=1, b=2))
    values = [1, 2, 3, 4, 5]
    eq(([v for v in values if v % 2 == 0], (n := len(values))), ([2, 4], 5))

    def counter(start):
        yield start
        got = yield "second"
        yield got
    gen = counter(1)
    eq((next(gen), gen.send(None), gen.send("x")), (1, "second", "x"))
    gen.close()

    def yielding():
        yield from range(2)
    eq(list(yielding()), [0, 1])

    def returning():
        yield 1
        return "done"
    gen = returning()
    next(gen)
    eq(raises(StopIteration, lambda: next(gen)).value, "done")

    try:
        try:
            raise ValueError("inner")
        except ValueError:
            raise TypeError("outer") from None
    except TypeError as error:
        eq(error.__suppress_context__, True)
    try:
        raise ExceptionGroup("g", [ValueError("v"), TypeError("t")])
    except* ValueError as group:
        eq(len(group.exceptions), 1)      # 只接住对得上的那一半
    except* TypeError as group:
        eq(len(group.exceptions), 1)      # 另一半由另一个分支接，没人接的会接着往外抛
    error = ValueError("note")
    error.add_note("added")
    ok("added" in "".join(traceback.format_exception(error)))
    raises(RecursionError, lambda: recurse(0))
    for item in [1, 2]:
        pass
    else:
        loop_finished = True
    ok(loop_finished)
    total = 0
    for item in range(10):
        if item == 3:
            break
        total += item
    eq(total, 3)


@check("类型标注和抽象类")
def grammar_typing():
    @typing.runtime_checkable
    class Runnable(typing.Protocol):
        def run(self) -> int: ...
    class Impl:
        def run(self):
            return 1
    eq(isinstance(Impl(), Runnable), True)

    class Movie(typing.TypedDict, total=False):
        title: str
    eq(list(Movie.__optional_keys__), ["title"])

    Item = typing.TypeVar("Item")
    def first(items: list[Item]) -> Item:
        return items[0]
    eq(first([3]), 3)
    eq(typing.get_args(typing.Annotated[int, "note"]), (int, "note"))
    eq(typing.get_origin(list[int]), list)

    def annotated(a: int, b: "str" = "x") -> bool:
        return True
    eq(typing.get_type_hints(annotated), {"a": int, "b": str, "return": bool})
    type Alias = list[int]
    ok(isinstance(Alias, typing.TypeAliasType))
    ok(typing.TypeIs and typing.ReadOnly)  # 3.13 新增
    eq(str(int | None), "int | None")

    class Vehicle(abc.ABC):
        @abc.abstractmethod
        def wheels(self): ...
    raises(TypeError, lambda: Vehicle())

    class Car(Vehicle):
        def wheels(self):
            return 4
    eq(Car().wheels(), 4)


@check("上下文管理")
def grammar_context():
    events = []

    class Ctx:
        def __enter__(self):
            events.append("in")
            return "v"
        def __exit__(self, *exc):
            events.append(exc[0])
    with Ctx() as value:
        eq(value, "v")
    try:
        with Ctx():
            raise KeyError("k")
    except KeyError:
        pass
    eq(events, ["in", None, "in", KeyError])

    @contextlib.contextmanager
    def turning():
        try:
            yield 1
        except KeyError:
            raise ValueError("turned") from None
    def use_turning():
        with turning():
            raise KeyError
    raises(ValueError, lambda: use_turning())
    with contextlib.ExitStack() as stack:
        eq(stack.enter_context(Ctx()), "v")
    with contextlib.redirect_stdout(io.StringIO()) as buffer:
        print("captured")
    eq(buffer.getvalue(), "captured\n")

    @contextlib.asynccontextmanager
    async def async_ctx():
        yield 2
    async def use_async():
        async with async_ctx() as value:
            return value
    eq(asyncio.run(use_async()), 2)


@check("类：描述符、元类、继承、槽、协议")
def grammar_classes():
    class Descriptor:
        def __set_name__(self, owner, name):
            self.name = name
        def __get__(self, obj, owner=None):
            return self.name
    class Owner:
        attr = Descriptor()
    eq(Owner.attr, "attr")

    class Meta(type):
        def __new__(mcs, name, bases, ns, **kw):
            cls = super().__new__(mcs, name, bases, ns)
            cls.marker = kw.get("marker")
            return cls
    class WithMeta(metaclass=Meta, marker="m"):
        pass
    eq(WithMeta.marker, "m")

    class Base:
        def __init_subclass__(cls, hook=None, **kwargs):
            super().__init_subclass__(**kwargs)
            cls.hook = hook
    class Child(Base, hook="h"):
        pass
    eq(Child.hook, "h")

    class A:
        def name(self):
            return "A"
        @property
        def value(self):
            return 1
    class B(A):
        def name(self):
            return "B>" + super().name()
    eq((B().name(), B().value), ("B>A", 1))

    class Slotted:
        __slots__ = ("n",)
    obj = Slotted()
    obj.n = 1
    raises(AttributeError, lambda: setattr(obj, "other", 2))

    class Index:
        def __index__(self):
            return 2
    eq([10, 20, 30][Index()], 30)

    class Container:
        def __getitem__(self, index):
            return "abc"[index]
        def __len__(self):
            return 3
    eq((Container()[1], len(Container()), "b" in Container(), list(reversed(Container()))), ("b", 3, True, ["c", "b", "a"]))


@check("警告")
def grammar_warnings():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        warnings.warn("careful", UserWarning)
    eq([str(w.message) for w in caught], ["careful"])
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        raises(UserWarning, lambda: warnings.warn("now error"))

    @warnings.deprecated("use new")  # 3.13 新增
    def old():
        return 1
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        eq(old(), 1)
    ok(any("use new" in str(w.message) for w in caught))


@check("内建函数和动态执行")
def grammar_builtins():
    scope = {}
    exec(compile("x = 1 + 1", "<zc>", "exec"), scope)
    eq(scope["x"], 2)
    eq(eval("2 * 3"), 6)
    eq(callable(len), True)
    eq(isinstance(1, (str, int)), True)
    eq(issubclass(bool, int), True)
    obj = types.SimpleNamespace()
    setattr(obj, "a", 1)
    eq((getattr(obj, "a"), getattr(obj, "b", 9), hasattr(obj, "a")), (1, 9, True))
    delattr(obj, "a")
    eq(hasattr(obj, "a"), False)
    eq(hash(1) == hash(1.0), True)
    eq(sorted({3, 1, 2}), [1, 2, 3])
    eq(__import__("json").__name__, "json")
    eq(max([2, 9, 4], key=lambda x: -x), 2)
    eq(list(iter(range(3))), [0, 1, 2])
