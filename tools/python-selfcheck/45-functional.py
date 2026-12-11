# 45 函数工具：迭代工具、容器类型、函数工具、运算符。

import collections
import heapq
import itertools
import operator

section("函数工具")


@check("迭代工具")
def functional_itertools():
    eq(list(itertools.islice(itertools.count(10, 2), 3)), [10, 12, 14])
    eq(list(itertools.islice(itertools.cycle("ab"), 5)), ["a", "b", "a", "b", "a"])
    eq(list(itertools.repeat("x", 3)), ["x", "x", "x"])
    eq(list(itertools.accumulate([1, 2, 3], initial=10)), [10, 11, 13, 16])
    eq(list(itertools.accumulate([1, 2, 3], operator.mul)), [1, 2, 6])
    eq(list(itertools.chain([1], (2,), [3])), [1, 2, 3])
    eq(list(itertools.chain.from_iterable([[1, 2], [3]])), [1, 2, 3])
    eq(list(itertools.compress("abc", [1, 0, 1])), ["a", "c"])
    eq(list(itertools.dropwhile(lambda x: x < 3, [1, 2, 3, 1])), [3, 1])
    eq(list(itertools.takewhile(lambda x: x < 3, [1, 2, 3, 1])), [1, 2])
    eq(list(itertools.filterfalse(lambda x: x % 2, range(6))), [0, 2, 4])
    eq([(k, list(g)) for k, g in itertools.groupby("aaabbc")], [("a", ["a"] * 3), ("b", ["b"] * 2), ("c", ["c"])])
    eq(list(itertools.starmap(operator.add, [(1, 2), (3, 4)])), [3, 7])
    left, right = itertools.tee("ab", 2)
    eq(("".join(left), "".join(right)), ("ab", "ab"))
    eq(list(itertools.zip_longest("ab", "c", fillvalue="-")), [("a", "c"), ("b", "-")])
    eq(list(itertools.product("ab", repeat=2)), [("a", "a"), ("a", "b"), ("b", "a"), ("b", "b")])
    eq(list(itertools.permutations("ab")), [("a", "b"), ("b", "a")])
    eq(list(itertools.combinations("abc", 2)), [("a", "b"), ("a", "c"), ("b", "c")])
    eq(list(itertools.combinations_with_replacement("ab", 2)), [("a", "a"), ("a", "b"), ("b", "b")])
    eq(list(itertools.pairwise([1, 2, 3])), [(1, 2), (2, 3)])
    eq(list(itertools.batched("abcd", 2)), [("a", "b"), ("c", "d")])  # 3.12 新增
    eq(list(itertools.islice(range(10), 1, 8, 3)), [1, 4, 7])


@check("容器类型")
def functional_collections():
    Point = collections.namedtuple("Point", ["x", "y"], defaults=[0])
    point = Point(1, 2)
    eq(point._asdict(), {"x": 1, "y": 2})
    eq(point._replace(y=9).y, 9)
    eq(Point._make([3, 4]).x, 3)
    eq(Point(1).y, 0)  # 默认值给的是最后几个字段
    eq(collections.Counter("abracadabra").most_common(2), [("a", 5), ("b", 2)])
    eq(collections.Counter(a=3) - collections.Counter(a=1), collections.Counter(a=2))
    eq((collections.Counter(a=1) | collections.Counter(a=2)).total(), 2)
    line = collections.deque([1, 2, 3], maxlen=3)
    line.append(4)
    eq(list(line), [2, 3, 4])
    line.rotate(-1)
    eq(list(line), [3, 4, 2])
    line.extendleft([0])
    eq(list(line), [0, 3, 4])
    ordered = collections.OrderedDict(a=1, b=2)
    ordered.move_to_end("a")
    eq(list(ordered), ["b", "a"])
    eq(ordered.popitem(last=False), ("b", 2))
    bucket = collections.defaultdict(list)
    bucket["k"].append(1)
    eq(dict(bucket), {"k": [1]})
    chained = collections.ChainMap({"a": 1}, {"b": 2, "a": 3})
    eq((chained["a"], chained["b"], len(chained.maps)), (1, 2, 2))
    eq(chained.new_child({"c": 4})["c"], 4)
    ok(issubclass(dict, collections.abc.Mapping) and issubclass(list, collections.abc.Sequence))
    ok(isinstance(iter([]), collections.abc.Iterator))
    eq(heapq.nsmallest(2, [5, 1, 4, 2]), [1, 2])
    eq(heapq.nlargest(1, [5, 1, 4, 2]), [5])


@check("函数工具和运算符")
def functional_functools():
    calls = []

    @functools.lru_cache(maxsize=2)
    def cached(n):
        calls.append(n)
        return n * 2
    eq([cached(1), cached(1), cached(2), cached(3), cached(1)], [2, 2, 4, 6, 2])
    eq(len(calls), 4)
    eq(cached.cache_info().hits, 1)
    cached.cache_clear()
    eq(cached.cache_info().currsize, 0)

    class Holder:
        @functools.cached_property
        def value(self):
            calls.append("prop")
            return 7
    eq(Holder().value + Holder().value, 14)
    eq(calls.count("prop"), 2)
    eq(functools.partial(operator.add, 10)(5), 15)
    eq(functools.reduce(operator.add, [1, 2, 3], 10), 16)
    raises(TypeError, lambda: functools.reduce(operator.add, []))

    @functools.singledispatch
    def dispatch(arg):
        return "base"
    @dispatch.register
    def _(arg: int):
        return "int"
    eq([dispatch("s"), dispatch(1)], ["base", "int"])

    @functools.total_ordering
    class Version:
        def __init__(self, n):
            self.n = n
        def __eq__(self, other):
            return self.n == other.n
        def __lt__(self, other):
            return self.n < other.n
    ok(Version(1) <= Version(1) and Version(2) >= Version(1) and Version(1) != Version(2))
    eq(sorted([(2, "b"), (1, "a")], key=functools.cmp_to_key(lambda x, y: y[0] - x[0])), [(2, "b"), (1, "a")])

    def original():
        """doc"""
    @functools.wraps(original)
    def wrapped():
        return "w"
    eq((wrapped.__name__, wrapped.__doc__, wrapped()), ("original", "doc", "w"))
    eq(operator.attrgetter("a.b")(types.SimpleNamespace(a=types.SimpleNamespace(b=3))), 3)
    eq(operator.itemgetter(1, 0)([10, 20]), (20, 10))
    eq(operator.itemgetter(slice(1, None))("abc"), "bc")
    eq(operator.methodcaller("upper")("ab"), "AB")
    eq(operator.truediv(7, 2), 3.5)
    eq(operator.floordiv(-7, 2), -4)
    eq(operator.mod(-5, 3), 1)
    eq(operator.lshift(1, 3), 8)
    eq(operator.rshift(-8, 1), -4)
    eq((operator.and_(6, 3), operator.or_(6, 3), operator.xor(6, 3)), (2, 7, 5))
    eq(operator.invert(0), -1)
    eq(operator.indexOf([1, 2], 2), 1)
    eq(operator.countOf([1, 1, 2], 1), 2)
