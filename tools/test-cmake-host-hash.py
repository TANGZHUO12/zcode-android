#!/usr/bin/env python3
"""宿主 Mach-O 确定性摘要的单元回归。"""
import importlib.util
import struct
from pathlib import Path

MODULE = Path(__file__).resolve().parent / "build-cmake-toolchain.py"
spec = importlib.util.spec_from_file_location("cmake_host_hash", MODULE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture():
    uuid = struct.pack("<II16s", 0x1B, 24, bytes(range(16)))
    signature = struct.pack("<IIII", 0x1D, 16, 104, 64)
    other = struct.pack("<II16s", 0x2, 24, b"deterministic-load")
    header = struct.pack("<IiiIIIII", 0xFEEDFACF, 0x0100000C, 0, 2, 3, 64, 0, 0)
    return bytearray(header + uuid + signature + other + b"real-machine-code" + bytes(range(64)))


def main():
    original = fixture()
    changed_random = bytearray(original)
    changed_random[40:56] = b"RANDOM-UUID-16B!"
    changed_random[104:168] = b"different-signature" + bytes(64 - len(b"different-signature"))
    assert module.sha256_macho_host_bytes(original) == module.sha256_macho_host_bytes(changed_random)
    changed_code = bytearray(original)
    changed_code[-1] ^= 1
    assert module.sha256_macho_host_bytes(original) != module.sha256_macho_host_bytes(changed_code)
    changed_load = bytearray(original)
    changed_load[88] ^= 1
    assert module.sha256_macho_host_bytes(original) != module.sha256_macho_host_bytes(changed_load)
    for bad in (bytearray(), bytearray(original[:40]), bytearray(original)):
        if bad == original:
            struct.pack_into("<I", bad, 16, 99)
        try:
            module.sha256_macho_host_bytes(bad)
        except ValueError:
            pass
        else:
            raise AssertionError("截断或非法 Mach-O 必须拒绝")
    print("ok：Mach-O 摘要只排除随机 UUID/签名，代码和加载命令变化仍失败")


if __name__ == "__main__":
    main()
