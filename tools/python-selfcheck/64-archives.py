# 64 压缩和归档：zlib、gzip、bz2、lzma、zip、tar、shutil.make_archive。

import bz2
import gzip
import lzma
import tarfile
import zipfile
import zlib

section("压缩和归档")


@check("zlib、gzip、bz2、lzma")
def archive_compress():
    payload = "压缩内容".encode() * 100
    packed = zlib.compress(payload)
    eq(zlib.decompress(packed), payload)
    eq(zlib.crc32(b"123456789"), 0xCBF43926)
    eq(zlib.adler32(b"123456789"), 0x091E01DE)
    compressor = zlib.compressobj(level=9)
    packed = compressor.compress(payload[:50]) + compressor.compress(payload[50:]) + compressor.flush()
    eq(zlib.decompress(packed), payload)
    decoder = zlib.decompressobj()
    eq(decoder.decompress(packed + b"tail") + decoder.flush(), payload)
    eq(decoder.unused_data, b"tail")
    eq(gzip.decompress(gzip.compress(payload, mtime=0)), payload)
    eq(bz2.decompress(bz2.compress(payload)), payload)
    eq(lzma.decompress(lzma.compress(payload, format=lzma.FORMAT_XZ), format=lzma.FORMAT_XZ), payload)
    eq(lzma.decompress(lzma.compress(payload, format=lzma.FORMAT_ALONE), format=lzma.FORMAT_ALONE), payload)
    raises(lzma.LZMAError, lambda: lzma.decompress(b"not xz"))
    raises(OSError, lambda: gzip.decompress(b"not gzip"))
    raises(OSError, lambda: bz2.decompress(b"not bz2"))
    folder = new_dir("gzip")
    path = os.path.join(folder, "x.gz")
    with gzip.open(path, "wb") as handle:
        handle.write(payload)
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        eq(handle.read(4), "压缩内容")
    with open(path, "rb") as source:
        eq(gzip.decompress(source.read()), payload)


@check("zip：读写、追加、目录、注释、压缩方法")
def archive_zip():
    folder = new_dir("zip")
    write(os.path.join(folder, "one.txt"), "一")
    with open(os.path.join(folder, "two.bin"), "wb") as handle:
        handle.write(bytes(range(256)))
    path = os.path.join(folder, "x.zip")
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(os.path.join(folder, "one.txt"), "one.txt")
        archive.write(os.path.join(folder, "two.bin"), "dir/two.bin")
        archive.writestr("empty/", b"")
        for name, method in (("bz", zipfile.ZIP_BZIP2), ("lz", zipfile.ZIP_LZMA)):
            info = zipfile.ZipInfo(name)
            info.compress_type = method
            archive.writestr(info, "数据".encode() * 50)
        archive.comment = b"selfcheck"
    with zipfile.ZipFile(path) as archive:
        eq(sorted(archive.namelist()), ["bz", "dir/two.bin", "empty/", "lz", "one.txt"])
        eq(archive.read("one.txt"), "一".encode())
        eq(archive.read("dir/two.bin"), bytes(range(256)))
        eq(archive.read("bz"), "数据".encode() * 50)
        eq(archive.testzip(), None)
        eq(archive.getinfo("one.txt").compress_type, zipfile.ZIP_DEFLATED)
        eq(archive.comment, b"selfcheck")
        eq(zipfile.Path(archive, "one.txt").read_text(), "一")
        target = os.path.join(folder, "out")
        archive.extractall(target)
    eq(sorted(os.listdir(target)), ["bz", "dir", "empty", "lz", "one.txt"])
    with zipfile.ZipFile(path, "a") as archive:
        archive.writestr("added", b"new")
        eq(archive.read("added"), b"new")
    raises(zipfile.BadZipFile, lambda: zipfile.ZipFile(io.BytesIO(b"PK\x03\x04broken")))
    raises(FileNotFoundError, lambda: zipfile.ZipFile(os.path.join(folder, "nope.zip")))


@check("tar：几种压缩、成员、解包")
def archive_tar():
    folder = new_dir("tar")
    write(os.path.join(folder, "one.txt"), "一")
    with open(os.path.join(folder, "two.bin"), "wb") as handle:
        handle.write(bytes(range(256)))
    for mode, name in (("w", "x.tar"), ("w:gz", "x.tar.gz"), ("w:bz2", "x.tar.bz2"), ("w:xz", "x.tar.xz")):
        path = os.path.join(folder, name)
        with tarfile.open(path, mode, format=tarfile.PAX_FORMAT) as archive:
            archive.add(os.path.join(folder, "one.txt"), arcname="root/one.txt")
            archive.add(os.path.join(folder, "two.bin"), arcname="root/two.bin")
            link = tarfile.TarInfo("root/link")
            link.type = tarfile.SYMTYPE
            link.linkname = "one.txt"
            archive.addfile(link)
        with tarfile.open(path) as archive:
            names = sorted(member.name for member in archive.getmembers())
            eq([n for n in names if n in ("root/one.txt", "root/two.bin", "root/link")], ["root/link", "root/one.txt", "root/two.bin"], name)
            ok(all(n.startswith("root") for n in names), name)
            eq(archive.extractfile("root/one.txt").read(), "一".encode())
            ok(archive.getmember("root/link").issym())          # 符号链接：成员类型是链接，不是普通文件
            eq(archive.getmember("root/link").linkname, "one.txt")
            with tempfile.TemporaryDirectory() as target:
                archive.extractall(target, filter="data")
                eq(open(os.path.join(target, "root", "one.txt"), encoding="utf-8").read(), "一")
        with tarfile.open(path, "r|*") as stream:                 # 流式读也支持
            eq([member.name for member in stream if member.name == "root/two.bin"], ["root/two.bin"])
    path = os.path.join(folder, "garbage.tar")
    with open(path, "wb") as handle:
        handle.write(b"garbage" * 100)
    raises(tarfile.ReadError, lambda: tarfile.open(path))            # 文件不像 tar：报 ReadError


@check("shutil 的打包和解包")
def archive_shutil():
    folder = new_dir("shutil")
    write(os.path.join(folder, "a.txt"), "a")
    os.mkdir(os.path.join(folder, "sub"))
    write(os.path.join(folder, "sub", "b.txt"), "b")
    formats = [name for name, _ in shutil.get_archive_formats()]
    for kind in ("gztar", "zip", "bztar", "xztar"):
        ok(kind in formats, f"没有注册 {kind}：{formats}")
        made = shutil.make_archive(os.path.join(WORK, f"pack-{kind}"), kind, root_dir=folder)
        ok(os.path.isfile(made), kind)
        target = os.path.join(WORK, f"unpack-{kind}")
        shutil.unpack_archive(made, target)
        eq(open(os.path.join(target, "sub", "b.txt"), encoding="utf-8").read(), "b", kind)
        shutil.rmtree(target)
        os.remove(made)
