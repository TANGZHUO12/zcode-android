#!/usr/bin/env python3
"""原生库目录的校验清单：整份生成、整份核对。清单是 android/prebuilts/jniLibs/SHA256SUMS.txt。

清单里是安装库目录（android/prebuilts/jniLibs/arm64-v8a/）里的每一个 .so：一行「sha256  文件名」，按文件名排序。
这些文件都会被系统直接加载，所以目录里有什么、每一个是不是预期的那一份，要有一份对得上的记录。

    python3 -I tools/jni-manifest.py            按目录里现在的文件重新生成清单
    python3 -I tools/jni-manifest.py --check    只核对：目录里的每个 .so 都在清单里、清单里的每个文件都在、
                                                sha256 都对得上。任何一处不对就说明原因、以非 0 退出。

谁往目录里加、换了一个 .so，都调这里，不要各自去改清单（以前五个脚本各写一份同样的逻辑，谁后跑谁重写）：
  tools/build-native.sh            编完自己写的原生程序之后
  tools/fetch-build-tools.py       取 aapt2、patch、make 这些命令行工具之后
  tools/fetch-go-toolchain.py      取 Go 工具链之后
  tools/build-git.py               编完 git 之后
  tools/fetch-esbuild.mjs          取 esbuild 之后
  tools/patch-node-global.py       给 libnode.so 打上全局符号标志之后
出包脚本（tools/build-release.sh）出包前跑一遍 --check，对不上就不出包。

为什么要有这一道（2026-12-11）：在那之前没有任何关卡核对这份清单。自己编的原生程序不维护它，
1.6.4 发出去的那份就有 3 行对不上（libzcguard.so、libzcrun.so 重编过）、1 个没登记（libzcpython.so）、
1 个已经删了还列着（libzcpreload.so）。发出去的包本身没问题，只是这份记录不可信。
"""
import argparse
import hashlib
import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
JNIBS = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
MANIFEST = JNIBS.parent / "SHA256SUMS.txt"


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def manifest_lines():
    return [f"{file_sha256(p)}  {p.name}" for p in sorted(JNIBS.glob("*.so"), key=lambda p: p.name)]


def write():
    """Atomically replace SHA256SUMS.txt (write temp in same directory, then os.replace)."""
    JNIBS.parent.mkdir(parents=True, exist_ok=True)
    payload = ("\n".join(manifest_lines()) + "\n").encode("utf-8")
    tmp = MANIFEST.parent / f".tmp-SHA256SUMS-{os.getpid()}.txt"
    try:
        with open(str(tmp), "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(tmp), str(MANIFEST))
    finally:
        if tmp.exists():
            tmp.unlink()


def write_for(jni_dir: Path) -> Path:
    """Atomic write for a custom jniLibs directory (used by isolated/standalone tests and build-native --out-dir)."""
    jni_dir = Path(jni_dir)
    target_manifest = jni_dir.parent / "SHA256SUMS.txt"
    names = sorted((p for p in jni_dir.glob("*.so") if p.is_file()), key=lambda p: p.name)
    lines = []
    for p in names:
        lines.append(f"{file_sha256(p)}  {p.name}\n")
    payload = "".join(lines).encode("utf-8")
    tmp = target_manifest.parent / f".tmp-SHA256SUMS-{os.getpid()}.txt"
    try:
        with open(str(tmp), "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(tmp), str(target_manifest))
    finally:
        if tmp.exists():
            tmp.unlink()
    return target_manifest


def check():
    """返回不对的地方（空列表就是全对）。只读，不改任何文件。"""
    problems = []
    if not MANIFEST.is_file():
        return [f"没有清单 {MANIFEST.relative_to(ROOT)}：先跑 python3 -I tools/jni-manifest.py"]
    listed = {}
    for number, line in enumerate(MANIFEST.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.split("  ", 1)
        if len(parts) != 2 or len(parts[0]) != 64 or any(c not in "0123456789abcdef" for c in parts[0]):
            problems.append(f"清单第 {number} 行不是「64 位十六进制的 sha256、两个空格、文件名」：{line!r}")
            continue
        if parts[1] in listed:
            problems.append(f"清单里 {parts[1]} 出现了两次")
        listed[parts[1]] = parts[0]
    for path in sorted(JNIBS.glob("*.so"), key=lambda p: p.name):
        if path.name not in listed:
            problems.append(f"{path.name} 在目录里，但清单里没有它")
        elif listed[path.name] != file_sha256(path):
            problems.append(f"{path.name} 和清单里记的 sha256 对不上（文件被换过，清单没跟上）")
    for name in sorted(listed):
        if not (JNIBS / name).is_file():
            problems.append(f"清单里有 {name}，但目录里没有这个文件")
    return problems


def main():
    parser = argparse.ArgumentParser(description="原生库目录的校验清单")
    parser.add_argument("--check", action="store_true", help="只核对，不写清单")
    args = parser.parse_args()
    if args.check:
        problems = check()
        if problems:
            print("原生库的校验清单对不上：", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            print("  改过目录里的 .so 就跑一次 python3 -I tools/jni-manifest.py（各取工具的脚本和 build-native.sh 会自己调它）。", file=sys.stderr)
            return 1
        print(f"ok：目录里的 {len(list(JNIBS.glob('*.so')))} 个 .so 都在清单里，sha256 全部一致")
        return 0
    write()
    print(f"已重写 {MANIFEST.relative_to(ROOT)}（{len(manifest_lines())} 个文件）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
