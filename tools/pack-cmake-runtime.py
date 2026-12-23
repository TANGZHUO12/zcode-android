#!/usr/bin/env python3
"""把 CMake 运行时资产打成确定性 zip：android/prebuilts/cmake → engine/out/cmake-runtime.zip (+ .sha256)。

用法：
    python3 -I tools/pack-cmake-runtime.py                     重新打包 zip/.sha256（先核现有固定清单，绝不改清单；不一致即失败）
    python3 -I tools/pack-cmake-runtime.py --update-manifest   维护者显式更新固定清单并重新打包（仅在确认资产源变更后使用）
    python3 -I tools/pack-cmake-runtime.py --check             只核对：固定清单、现有 zip / sha256 和资产源一致、内容完整

维护者更新路径：资产源（如 share/zcode-cmake/**）有意变更导致固定清单不一致时，先跑
    python3 -I tools/pack-cmake-runtime.py --update-manifest
提交更新后的 android/prebuilts/cmake-manifest.sha256，再跑正常构建或 --check。日常打包脚本 / --no-engine 绝不传 --update-manifest。

资产包内容（根目录按上游安装前缀布局，二进制度不在包里——它们是 jniLibs 里的 libzccmake.so/libzcctest.so/libzcninja.so）：
    share/cmake-4.5/**         CMake 4.5.2 的 Modules/Templates/Help（来自 POC install-android 安装树）
    share/zcode-cmake/**       受保护的 ZCode toolchain / Platform / Helpers（本仓库维护）
    doc/cmake-4.5/**           许可：上游安装树自带的 12 份 + 补齐的 bundled 组件许可
    doc/ninja-1.13.2/**        Ninja 1.13.2 的 COPYING 与 Android /system/bin/sh 修改补丁（Apache-2.0 改动说明）

资产源由主会话从 POC 复制；这个脚本只负责校验、确定性打包和 --check，不联网、不改 POC 目录。
"""
import argparse
import hashlib
import os
import stat
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = ROOT / "android" / "prebuilts" / "cmake"
DEFAULT_OUT = ROOT / "engine" / "out"
DEFAULT_MANIFEST = ROOT / "android" / "prebuilts" / "cmake-manifest.sha256"
NAME = "cmake-runtime"

# 必须齐全的文件 / 目录（相对资产源根目录）。目录只要求存在且是目录。
REQUIRED_DIRS = [
    "share/cmake-4.5/Modules",
    "share/cmake-4.5/Templates",
    "share/cmake-4.5/Help",
    "share/zcode-cmake",
    "share/zcode-cmake/Platform",
    "doc/cmake-4.5",
    "doc/ninja-1.13.2",
]
REQUIRED_FILES = [
    "share/cmake-4.5/Modules/CMake.cmake",
    "share/zcode-cmake/zcode-toolchain.cmake",
    "share/zcode-cmake/Platform/ZCode.cmake",
    "share/zcode-cmake/ZCodeHelpers.cmake",
    # 安卓宿主检测使用的最低目标 API 资源，由本仓库维护且受保护
    "share/zcode-cmake/android-prefix/include/android/api-level.h",
    "doc/cmake-4.5/LICENSE.rst",
    "doc/cmake-4.5/CONTRIBUTORS.rst",
    # 上游安装树自带的 10 份组件许可（详见 docs/poc-cmake.md 8.5）
    "doc/cmake-4.5/cmcurl/COPYING",
    "doc/cmake-4.5/cmlibarchive/COPYING",
    "doc/cmake-4.5/cmliblzma/COPYING",
    "doc/cmake-4.5/cmlibrhash/COPYING",
    "doc/cmake-4.5/cmlibuv/LICENSE",
    "doc/cmake-4.5/cmnghttp2/COPYING",
    "doc/cmake-4.5/cmrapidhash/LICENSE",
    "doc/cmake-4.5/cmsys/Copyright.txt",
    "doc/cmake-4.5/cmzlib/Copyright.txt",
    "doc/cmake-4.5/cmzstd/LICENSE",
    # 上游安装树漏掉、但实际编进 CMake 的 bundled 组件许可
    "doc/cmake-4.5/bundled/cmbzip2/LICENSE",
    "doc/cmake-4.5/bundled/cmexpat/COPYING",
    "doc/cmake-4.5/bundled/cmjsoncpp/LICENSE",
    "doc/cmake-4.5/bundled/cmllpkgc/LICENSE.rst",
    "doc/cmake-4.5/bundled/KWIML/Copyright.txt",
    # Ninja 许可与 Android 修改说明
    "doc/ninja-1.13.2/COPYING",
    "doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch",
]


def source_problems(source: Path) -> list[str]:
    problems = []
    if not source.is_dir() or source.is_symlink():
        return [f"资产源目录不存在或不是普通目录：{source}"]
    for relative in REQUIRED_DIRS:
        path = source / relative
        if path.is_symlink():
            problems.append(f"{relative} 是符号链接（不允许）")
        elif not path.is_dir():
            problems.append(f"缺少目录 {relative}")
    for relative in REQUIRED_FILES:
        path = source / relative
        if path.is_symlink():
            problems.append(f"{relative} 是符号链接（不允许）")
        elif not path.is_file():
            problems.append(f"缺少文件 {relative}")
    return problems


def collect_files(source: Path) -> list[tuple[str, bytes]]:
    """按相对路径排序收集普通文件；拒绝软链、硬链接、路径逃逸。"""
    entries = []
    for current, dirs, files in os.walk(source, followlinks=False):
        dirs.sort()
        files.sort()
        for name in dirs + files:
            full = Path(current) / name
            relative = full.relative_to(source).as_posix()
            if ".." in Path(relative).parts or relative.startswith("/"):
                raise SystemExit(f"资产源里有非法路径：{relative}")
            if os.path.islink(full):
                raise SystemExit(f"资产源里有符号链接，拒绝打包：{relative}")
        for name in files:
            full = Path(current) / name
            relative = full.relative_to(source).as_posix()
            info = os.lstat(full)
            if not stat.S_ISREG(info.st_mode):
                raise SystemExit(f"资产源里有非普通文件，拒绝打包：{relative}")
            if info.st_nlink != 1:
                raise SystemExit(f"资产源里有硬链接，拒绝打包：{relative}")
            entries.append((relative, full.read_bytes()))
    entries.sort(key=lambda item: item[0])
    return entries


def build_zip(entries: list[tuple[str, bytes]]) -> bytes:
    """确定性 zip：固定时间戳、固定权限、固定顺序。"""
    import io

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for relative, data in entries:
            info = zipfile.ZipInfo(relative, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = (0o100644 & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data)
    return buffer.getvalue()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def manifest_path(source: Path, out_dir: Path) -> Path:
    """真实资产使用仓库内固定清单；临时测试夹具使用自己的 out 目录。"""
    if source == DEFAULT_SOURCE:
        return DEFAULT_MANIFEST
    return out_dir / "cmake-runtime-manifest.sha256"


def manifest_text(entries: list[tuple[str, bytes]]) -> str:
    return "".join(f"{sha256_bytes(data)}  {relative}\n" for relative, data in entries)


def maintainer_hint() -> str:
    return (
        "默认打包不创建也不覆写固定清单。若资产源变更（含源码指纹/工具链配置改动）是预期的，"
        "维护者请显式运行 python3 -I tools/pack-cmake-runtime.py --update-manifest 更新固定清单并提交，再执行构建"
    )


def pack(source: Path, out_dir: Path, update_manifest: bool = False) -> tuple[bytes, str]:
    problems = source_problems(source)
    if problems:
        raise SystemExit("CMake 运行时资产源不完整：\n  - " + "\n  - ".join(problems))
    entries = collect_files(source)
    manifest = manifest_path(source, out_dir)
    expected_manifest = manifest_text(entries)
    if not update_manifest:
        # 先核现有固定清单再写任何包文件：防止「写模式覆写清单 → 之后 --check 自我认证」。
        if not manifest.is_file():
            raise SystemExit(f"没有固定文件清单 {manifest}。{maintainer_hint()}")
        if manifest.read_text(encoding="utf-8") != expected_manifest:
            raise SystemExit(
                f"固定文件清单 {manifest} 与当前资产源不一致（有文件被改动、遗漏或多出，或清单被篡改）。"
                + maintainer_hint()
            )
    payload = build_zip(entries)
    digest = sha256_bytes(payload)
    out_dir.mkdir(parents=True, exist_ok=True)
    zip_path = out_dir / f"{NAME}.zip"
    sha_path = out_dir / f"{NAME}.sha256"
    if update_manifest:
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_text(expected_manifest, encoding="utf-8")
    zip_path.write_bytes(payload)
    sha_path.write_text(digest + "\n", encoding="utf-8")
    # 写完立即用只读 --check 同款逻辑自检产物（只读，不会替产物兜底改清单）。
    after = check(source, out_dir)
    if after:
        raise SystemExit("CMake 运行时打包后自检失败：\n  - " + "\n  - ".join(after))
    action = "已按 --update-manifest 更新固定清单并打包" if update_manifest else "已按现有固定清单打包（固定清单未改动）"
    print(
        f"cmake-runtime.zip：{len(entries)} 个文件，{len(payload) // 1024} KB，{action}，"
        f"sha256 {digest[:16]}…（前 16 位 {digest[:16]} 是设备上的版本目录名）"
    )
    return payload, digest


def check(source: Path, out_dir: Path) -> list[str]:
    problems = source_problems(source)
    if problems:
        return problems
    zip_path = out_dir / f"{NAME}.zip"
    sha_path = out_dir / f"{NAME}.sha256"
    if not zip_path.is_file():
        return [f"没有 {zip_path}（先跑 python3 -I tools/pack-cmake-runtime.py）"]
    if not sha_path.is_file():
        return [f"没有 {sha_path}（先跑 python3 -I tools/pack-cmake-runtime.py）"]
    entries = collect_files(source)
    expected = build_zip(entries)
    expected_sha = sha256_bytes(expected)
    manifest = manifest_path(source, out_dir)
    if not manifest.is_file():
        problems.append(f"没有固定文件清单 {manifest}；先重新打包并明确更新清单")
    elif manifest.read_text(encoding="utf-8") != manifest_text(entries):
        problems.append(f"固定文件清单 {manifest} 与当前资产源不一致；有文件被改动、遗漏或多出")
    actual = zip_path.read_bytes()
    actual_sha = sha256_bytes(actual)
    if actual != expected:
        problems.append(
            f"{zip_path.name} 和资产源不一致（包里 {actual_sha[:16]}…，按现在的资产源应为 {expected_sha[:16]}…）；"
            "重新跑 python3 -I tools/pack-cmake-runtime.py"
        )
    recorded = sha_path.read_text(encoding="utf-8").strip().split()
    if not recorded or recorded[0] != actual_sha:
        problems.append(f"{sha_path.name} 里的 sha256 和 {zip_path.name} 对不上")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description="CMake 运行时资产打包 / 校验")
    parser.add_argument("--check", action="store_true", help="只核对，不写文件")
    parser.add_argument("--update-manifest", action="store_true", help="维护者显式更新固定清单并重新打包（默认写模式绝不更新清单）")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help=argparse.SUPPRESS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.check and args.update_manifest:
        parser.error("--update-manifest 不能与 --check 同用（--check 必须只读）")
    if args.check:
        problems = check(args.source, args.out_dir)
        if problems:
            print("CMake 运行时资产不对：", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            return 1
        print(f"ok：{NAME}.zip 和资产源一致（包括固定清单、share/cmake-4.5、share/zcode-cmake、doc/cmake-4.5 与许可）")
        return 0
    pack(args.source, args.out_dir, update_manifest=args.update_manifest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
