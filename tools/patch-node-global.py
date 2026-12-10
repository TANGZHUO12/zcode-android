#!/usr/bin/env python3
"""给 libnode.so 加上「全局符号」标志（1.6.4）。

npm 里带原生代码的包（.node）现在装得上、加载不了，报 cannot locate symbol "napi_*"：libnode.so 是通过
System.loadLibrary / 普通 NEEDED 进来的，只在局部符号组里；.node 自己不链接它，所以找不到 Node 的接口。
把 ELF 动态段里 DT_FLAGS_1 或上 DF_1_GLOBAL（0x2），libnode 的符号就进全局组，.node 加载时找得到
（2026-12-10 在小米上实测：lightningcss 的插件从加载失败变成成功）。

只改一个 4 字节的数，文件大小、布局都不变。做法照 tools/patch-bash.py：原地改、幂等、钉住原文件的 sha256，
换 Node 版本要显式改脚本里的那个值。

  python3 -I tools/patch-node-global.py           改（已经是全局的就跳过）
  python3 -I tools/patch-node-global.py --check   只核对（必须是带 DF_1_GLOBAL 的那一份）
"""
import argparse
import hashlib
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a" / "libnode.so"
SUMS = ROOT / "android" / "prebuilts" / "jniLibs" / "SHA256SUMS.txt"

# 原版（DSH-Android 带过来的 libnode.so，82,049,240 字节）的 sha256：换 Node 版本时一起改这里。
ORIGINAL = "8d440bc2d34b852d7386db11c1fb2c534aba7d1024737e8fdd671f00aa308bc1"
# 打过标志之后应有的 sha256 —— 第一次跑出来后填在这里，之后 --check 认它。
PATCHED = "96f082a9f9a7a4d6c31e55de67c8e5d90721e2da99815b8db544214f6b070990"
DF_1_GLOBAL = 0x2


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def flags1_offset(data: bytes) -> int:
    """找到动态段里 DT_FLAGS_1 这个条目的值所在的文件偏移；没有就报错（不自己造槽位）。"""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit("不是 64 位小端的 ELF")
    e_phoff, = struct.unpack_from("<Q", data, 0x20)
    e_phentsize, e_phnum = struct.unpack_from("<HH", data, 0x36)
    dynamic = None
    for index in range(e_phnum):
        base = e_phoff + index * e_phentsize
        p_type, = struct.unpack_from("<I", data, base)
        if p_type == 2:  # PT_DYNAMIC
            p_offset, = struct.unpack_from("<Q", data, base + 0x08)
            p_filesz, = struct.unpack_from("<Q", data, base + 0x20)
            dynamic = (p_offset, p_filesz)
    if dynamic is None:
        raise SystemExit("没有 PT_DYNAMIC")
    offset, size = dynamic
    for at in range(offset, offset + size, 16):
        tag, value = struct.unpack_from("<qQ", data, at)
        if tag == 0:  # DT_NULL
            break
        if tag == 0x6FFFFFFB:  # DT_FLAGS_1
            return at + 8
    raise SystemExit("libnode.so 的动态段里没有 DT_FLAGS_1：不自己加槽位，先确认这份二进制是不是预期的")


def main() -> int:
    parser = argparse.ArgumentParser(description="给 libnode.so 加 DF_1_GLOBAL")
    parser.add_argument("--check", action="store_true", help="只核对")
    args = parser.parse_args()

    data = bytearray(LIB.read_bytes())
    before = hashlib.sha256(bytes(data)).hexdigest()
    if before not in (ORIGINAL, PATCHED):
        raise SystemExit(f"libnode.so 的 sha256 不是预期的（{before}）：换版本了就先改脚本里的 ORIGINAL")
    at = flags1_offset(bytes(data))
    flags, = struct.unpack_from("<Q", data, at)
    if args.check:
        if not flags & DF_1_GLOBAL:
            raise SystemExit(f"libnode.so 还没有 DF_1_GLOBAL（DT_FLAGS_1 = 0x{flags:x}）：跑一次 tools/patch-node-global.py")
        if PATCHED != "PENDING" and before != PATCHED:
            raise SystemExit(f"libnode.so 的 sha256（{before}）和记录的 {PATCHED} 不一样")
        print(f"ok：libnode.so 带 DF_1_GLOBAL（DT_FLAGS_1 = 0x{flags:x}，sha256 {before}）")
        return 0
    if flags & DF_1_GLOBAL:
        print(f"已经是全局符号（DT_FLAGS_1 = 0x{flags:x}），不用改")
        return 0
    struct.pack_into("<Q", data, at, flags | DF_1_GLOBAL)
    if len(data) != LIB.stat().st_size:
        raise SystemExit("改完大小变了（不应该）：放弃")
    LIB.write_bytes(data)
    after = sha256(LIB)
    print(f"已改：DT_FLAGS_1 0x{flags:x} → 0x{flags | DF_1_GLOBAL:x}，大小不变（{len(data)} 字节），sha256 {after}")
    # 校验清单里 libnode 那一行跟着改（清单由 tools/fetch-*.py 维护，这里只替换这一行）。
    if SUMS.exists():
        lines = SUMS.read_text().splitlines()
        lines = [f"{after}  libnode.so" if line.endswith("  libnode.so") else line for line in lines]
        SUMS.write_text("\n".join(lines) + "\n")
        print(f"已更新 {SUMS.relative_to(ROOT)} 里 libnode.so 那一行")
    print("把上面这个 sha256 填进脚本的 PATCHED，之后 --check 就能核对")
    return 0


if __name__ == "__main__":
    sys.exit(main())
