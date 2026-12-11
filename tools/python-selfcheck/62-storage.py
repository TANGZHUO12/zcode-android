# 62 存储：临时文件、io 流、内存映射、SQLite、dbm。

import dbm.sqlite3
import mmap
import sqlite3
import tempfile

section("存储")


@check("临时文件")
def storage_tempfile():
    with tempfile.TemporaryDirectory(dir=WORK) as folder:
        ok(os.path.isdir(folder))
        inside = folder
    ok(not os.path.exists(inside))
    fd, path = tempfile.mkstemp(dir=WORK)
    os.write(fd, b"x")
    os.close(fd)
    ok(os.path.isfile(path))
    os.remove(path)
    with tempfile.NamedTemporaryFile("w+", encoding="utf-8", dir=WORK) as handle:
        handle.write("临时")
        handle.seek(0)
        eq(handle.read(), "临时")
        name = handle.name
    ok(not os.path.exists(name))
    with tempfile.SpooledTemporaryFile(max_size=4, dir=WORK) as handle:
        handle.write(b"12345678")
        handle.seek(0)
        eq(handle.read(), b"12345678")
    made = tempfile.mkdtemp(dir=WORK)
    ok(os.path.isdir(made))
    shutil.rmtree(made)
    ok(tempfile.gettempdir())


@check("io 流和换行处理")
def storage_io():
    text = io.StringIO("ab")
    eq(text.getvalue(), "ab")
    text.seek(0)
    eq(text.read(1), "a")
    text.truncate(1)
    eq(text.getvalue(), "a")
    data = io.BytesIO(b"abc")
    eq(data.read(2), b"ab")
    data.seek(1)
    eq(data.read(), b"bc")
    eq(len(io.BytesIO(b"ab").getbuffer()), 2)
    # newline=None 是「通用换行」：\r\n、\r 都读成 \n；给了具体值就原样读，只在写的时候换。
    for newline, expected in (("", "a\r\nb\n"), (None, "a\nb\n"), ("\n", "a\r\nb\n"), ("\r\n", "a\r\nb\n")):
        stream = io.TextIOWrapper(io.BytesIO("a\r\nb\n".encode()), encoding="utf-8", newline=newline)
        eq(stream.read(), expected, repr(newline))


@check("内存映射")
def storage_mmap():
    path = os.path.join(new_dir("mmap"), "data.bin")
    with open(path, "wb") as handle:
        handle.write(bytes(8192))
    with open(path, "r+b") as handle:
        view = mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_WRITE)
        view[0:4] = b"ABCD"
        view.flush()
        eq((view[0:4], view.size(), view.find(b"ABCD")), (b"ABCD", 8192, 0))
        view.seek(4)
        eq(view.read(2), b"\x00\x00")
        view.close()
    with open(path, "rb") as handle:
        eq(handle.read(4), b"ABCD")
    anon = mmap.mmap(-1, 16)
    anon[0] = 65
    eq(anon[:2], b"A\x00")
    anon.close()


@check("SQLite：建表、事务、行工厂、函数、索引、备份、文件库")
def storage_sqlite():
    memory = sqlite3.connect(":memory:")
    eq(memory.execute("select 1 + 1").fetchone(), (2,))
    memory.execute("create table t (id integer primary key, name text, score real)")
    memory.executemany("insert into t (name, score) values (?, ?)", [("a", 1.5), ("b", 2.5), ("c", 0.5)])
    eq(memory.execute("select count(*) from t").fetchone()[0], 3)
    eq(memory.execute("select name from t order by score desc").fetchall(), [("b",), ("a",), ("c",)])
    memory.row_factory = sqlite3.Row
    row = memory.execute("select * from t where id = 2").fetchone()
    eq((row["name"], dict(row)["score"]), ("b", 2.5))
    memory.commit()                                             # 前面的插入已经隐式开了一个事务
    memory.execute("begin")
    memory.execute("delete from t")
    memory.execute("rollback")
    eq(memory.execute("select count(*) from t").fetchone()[0], 3)
    memory.create_function("zc_double", 1, lambda x: x * 2)
    eq(memory.execute("select zc_double(21)").fetchone()[0], 42)
    memory.execute("create unique index t_name on t (name)")
    raises(sqlite3.IntegrityError, lambda: memory.execute("insert into t (name) values ('a')"))
    memory.commit()                                             # 失败的那次插入会留下一个未结束的事务：先收尾再备份
    with contextlib.closing(sqlite3.connect(":memory:")) as copied:
        memory.backup(copied)
        eq(copied.execute("select count(*) from t").fetchone()[0], 3)
    try:
        eq(memory.execute("""select json_extract('{"a": [1, 2]}', '$.a[1]')""").fetchone()[0], 2)
        has_json = True
    except sqlite3.OperationalError:
        has_json = False
    path = os.path.join(new_dir("sqlite"), "db.sqlite")
    with contextlib.closing(sqlite3.connect(path)) as db:
        db.execute("create table k (v text)")
        db.execute("insert into k values ('中')")
        db.commit()
    with contextlib.closing(sqlite3.connect(path)) as db:
        eq(db.execute("select v from k").fetchone()[0], "中")
    memory.close()
    print(f"      SQLite {sqlite3.sqlite_version}，JSON 函数：{'有' if has_json else '没有'}")


@check("dbm.sqlite3 键值库（3.13 新增）")
def storage_dbm():
    path = os.path.join(new_dir("dbm"), "env")
    with dbm.sqlite3.open(path, "c") as db:
        db[b"k"] = b"v"
        db["中"] = "文"
    with dbm.sqlite3.open(path, "r") as db:
        eq((db[b"k"], db["中"], b"k" in db), (b"v", "文".encode(), True))   # 它只存字节，不转编码
    with dbm.sqlite3.open(path, "w") as db:
        del db[b"k"]
        eq(len(db), 1)
