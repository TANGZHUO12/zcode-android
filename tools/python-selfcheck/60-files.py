# 60 文件：读写、路径、目录操作、临时文件、io、内存映射、SQLite。

import dbm.sqlite3
import filecmp
import fnmatch
import glob
import mmap
import pathlib
import sqlite3
import tempfile

section("文件")


@check("读写、追加、二进制、底层读写")
def files_rw():
    folder = new_dir("rw")
    path = os.path.join(folder, "a.txt")
    with open(path, "w", encoding="utf-8") as handle:
        eq(handle.write("中文\nsecond\n"), 10)          # 返回写进去的字符数
    with open(path, encoding="utf-8") as handle:
        eq(handle.readline(), "中文\n")
        eq(handle.readlines(), ["second\n"])
    with open(path, "a", encoding="utf-8") as handle:
        handle.write("!\n")
    with open(path, encoding="utf-8") as handle:
        eq(len(handle.read()), 12)
    with open(path, "r+b") as handle:
        handle.seek(-1, os.SEEK_END)
        eq(handle.read(), b"\n")
    fd = os.open(path, os.O_RDONLY)
    try:
        eq(os.read(fd, 10)[:3], "中".encode())
        os.lseek(fd, 0, os.SEEK_SET)
        eq(os.read(fd, 3), "中".encode())
    finally:
        os.close(fd)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND)
    os.write(fd, b"x")
    os.close(fd)
    with open(path, encoding="utf-8") as handle:
        ok(handle.read().endswith("!\nx"))
        eq(os.fstat(handle.fileno()).st_size, len("中文\nsecond\n!\nx".encode()))
    read_end, write_end = os.pipe()
    os.write(write_end, b"hi")
    os.close(write_end)
    eq(os.read(read_end, 10), b"hi")
    os.close(read_end)
    with open(path, "w+", encoding="utf-8", newline="") as handle:   # 换行原样读
        handle.write("a\r\nb\n")
        handle.seek(0)
        eq(handle.read(), "a\r\nb\n")
    with open(path, encoding="utf-8") as handle:               # 默认：各种换行都读成 \n
        eq(handle.read(), "a\nb\n")
    with open(path, "w", encoding="utf-8", newline="\r\n") as handle:
        handle.write("a\nb\n")
    with open(path, "rb") as handle:
        eq(handle.read(), b"a\r\nb\r\n")
    raises(FileNotFoundError, lambda: open(os.path.join(folder, "nope")))
    os.close(os.open(os.path.join(folder, "x"), os.O_CREAT | os.O_WRONLY))


@check("目录操作、拷贝、移动、链接、权限")
def files_dirs():
    folder = new_dir("dirs")
    inner = os.path.join(folder, "a", "b")
    os.makedirs(inner)
    write(os.path.join(inner, "one.txt"), "一")
    write(os.path.join(folder, "a", "two.txt"), "二")
    write(os.path.join(folder, "a", "three.py"), "print(1)")
    eq(sorted(os.listdir(inner)), ["one.txt"])
    entries = list(os.scandir(os.path.join(folder, "a")))
    eq(sorted((entry.name, entry.is_file()) for entry in entries), [("b", False), ("three.py", True), ("two.txt", True)])
    walked = [(os.path.relpath(root, folder), sorted(dirs), sorted(files)) for root, dirs, files in os.walk(folder)]
    eq(walked, [(".", ["a"], []), ("a", ["b"], ["three.py", "two.txt"]), ("a/b", [], ["one.txt"])])
    eq(sorted(os.path.basename(p) for p in glob.glob(os.path.join(folder, "a", "*.txt"))), ["two.txt"])
    eq(sorted(os.path.basename(p) for p in glob.glob(os.path.join(folder, "a", "**", "*.txt"), recursive=True)), ["one.txt", "two.txt"])
    eq(fnmatch.filter(["a.txt", "b.py"], "*.py"), ["b.py"])
    eq(glob.escape("a[1].txt"), "a[[]1].txt")
    ok(re.match(glob.translate("*.txt"), "x.txt"))        # 3.13 新增：模式转成正则
    copy = os.path.join(folder, "copy.txt")
    shutil.copy2(os.path.join(inner, "one.txt"), copy)
    eq(filecmp.cmp(os.path.join(inner, "one.txt"), copy, shallow=False), True)
    shutil.copytree(os.path.join(folder, "a"), os.path.join(folder, "a-copy"))
    eq(os.path.isfile(os.path.join(folder, "a-copy", "b", "one.txt")), True)
    shutil.move(copy, os.path.join(folder, "moved.txt"))
    ok(os.path.isfile(os.path.join(folder, "moved.txt")) and not os.path.exists(copy))
    os.chmod(os.path.join(folder, "moved.txt"), 0o600)            # 后面要写它：先放开权限（设备上默认可能是只读）
    final = os.path.join(folder, "final.txt")
    if os.path.exists(final):
        os.chmod(final, 0o600)                                   # 覆盖已有的文件也要能写
    os.replace(os.path.join(folder, "moved.txt"), final)
    info = os.stat(os.path.join(folder, "final.txt"))
    eq(info.st_size, len("一".encode()))
    os.utime(os.path.join(folder, "final.txt"), (1_700_000_000, 1_700_000_000))
    eq(int(os.stat(os.path.join(folder, "final.txt")).st_mtime), 1_700_000_000)
    os.chmod(os.path.join(folder, "final.txt"), 0o600)
    eq(stat.S_IMODE(os.stat(os.path.join(folder, "final.txt")).st_mode), 0o600)
    ok(stat.S_ISDIR(os.stat(inner).st_mode) and stat.S_ISREG(info.st_mode))
    link = os.path.join(folder, "hard")
    try:
        os.link(os.path.join(folder, "final.txt"), link)
        eq(os.stat(link).st_nlink, 2)
        ok(os.path.samefile(link, os.path.join(folder, "final.txt")))
        link_made = True
    except PermissionError:
        # 安卓的 App 数据目录里 SELinux 不许建硬链接（PERMISSION denied）：不是 Python 的问题，跳过这几条。
        link_made = False
        print("      这台设备不许在数据目录里建硬链接（SELinux），跳过硬链接那几条")
    soft = os.path.join(folder, "soft")
    os.symlink("final.txt", soft)
    eq(os.readlink(soft), "final.txt")
    eq(os.path.islink(soft), True)
    eq(os.path.realpath(soft), os.path.realpath(os.path.join(folder, "final.txt")))
    raises(FileExistsError, lambda: os.symlink("x", soft))
    fd = os.open(os.path.join(folder, "final.txt"), os.O_RDWR)   # 截断要写权限
    try:
        os.ftruncate(fd, 0)
    finally:
        os.close(fd)
    eq(os.path.getsize(os.path.join(folder, "final.txt")), 0)
    previous = os.umask(0o022)
    os.umask(previous)
    ok(isinstance(previous, int))                          # 能取能设，不规定是多少
    shutil.rmtree(os.path.join(folder, "a-copy"))
    ok(not os.path.exists(os.path.join(folder, "a-copy")))
    eq(os.path.splitext("a/b.tar.gz"), ("a/b.tar", ".gz"))
    eq(os.path.split("/a/b/c"), ("/a/b", "c"))


@check("pathlib")
def files_pathlib():
    base = pathlib.Path(new_dir("pathlib"))
    target = base / "x.txt"
    target.write_text("数据", encoding="utf-8")
    eq(target.read_text(encoding="utf-8"), "数据")
    target.write_bytes(b"\x00\x01")
    eq(target.read_bytes(), b"\x00\x01")
    eq((target.suffix, target.stem, target.name), (".txt", "x", "x.txt"))
    (base / "sub" / "deeper").mkdir(parents=True)
    (base / "sub" / "y.txt").write_text("y")
    (base / "sub" / "deeper" / "z.txt").write_text("z")
    eq(sorted(item.name for item in base.iterdir()), ["sub", "x.txt"])
    eq(sorted(item.name for item in base.glob("**/*.txt")), ["x.txt", "y.txt", "z.txt"])
    eq(sorted(item.name for item in base.rglob("*.txt")), ["x.txt", "y.txt", "z.txt"])
    eq(pathlib.PurePosixPath("/a/b/c").full_match("/a/*/c"), True)     # 3.13 新增
    eq(pathlib.PurePosixPath("/a/b/d").full_match("/a/*/c"), False)
    eq(pathlib.Path.from_uri("file:///tmp/x"), pathlib.PurePosixPath("/tmp/x"))   # 3.13 新增
    eq(pathlib.PurePosixPath("/tmp/x").as_uri(), "file:///tmp/x")
    eq([name.name for name, _, _ in base.walk()][:1], [base.name])
    eq((base / "x.txt").relative_to(base).as_posix(), "x.txt")
    ok((base / "x.txt").is_file() and (base / "nope").exists() is False)
    ok((base / "sub").resolve() == (base / "sub"))
    (base / "x.txt").touch()
    (base / "x.txt").unlink()
    ok(not (base / "x.txt").exists())
    ok(shutil.which("no-such-program-zc") is None)
    ok(shutil.disk_usage(base).total > 0)
