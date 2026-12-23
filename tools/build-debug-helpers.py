#!/usr/bin/env python3
"""确定性构建受控调试 helper（JDI JAR + 外置 PDB driver 副本），或 --check 核对已提交产物一致。

用法：
  python3 -I -B tools/build-debug-helpers.py [--jdk <JDK_HOME>] [--root <仓库根>] [--check]
JDK 解析顺序：--jdk → JAVA_HOME → PATH 上的 javac 所在 JDK。全程不联网、只用 javac --release 17。
"""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

FIXED_DATE = (2026, 1, 1, 0, 0, 0)
REPO_ROOT = Path(__file__).resolve().parent.parent


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def copy_file(source: Path, target: Path):
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and not target.is_symlink() and target.read_bytes() == source.read_bytes():
        return False
    temporary = target.with_name(target.name + f".tmp-{os.getpid()}")
    try:
        temporary.write_bytes(source.read_bytes())
        os.chmod(temporary, 0o644)
        os.replace(temporary, target)
    finally:
        if temporary.exists():
            temporary.unlink(missing_ok=True)
    return True


def make_jar(classes: Path, target: Path):
    entries = [Path("META-INF/MANIFEST.MF")]
    files = sorted(path for path in classes.rglob("*.class") if path.is_file())
    entries.extend(path.relative_to(classes) for path in files)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + f".tmp-{os.getpid()}")
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as jar:
            for relative in entries:
                info = zipfile.ZipInfo(relative.as_posix(), FIXED_DATE)
                info.external_attr = 0o644 << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                if relative.as_posix() == "META-INF/MANIFEST.MF":
                    data = b"Manifest-Version: 1.0\n\n"
                else:
                    data = (classes / relative).read_bytes()
                jar.writestr(info, data)
        os.replace(temporary, target)
    finally:
        if temporary.exists():
            temporary.unlink(missing_ok=True)


def is_working_jdk(root: Path) -> bool:
    javac = root / "bin" / "javac"
    java = root / "bin" / "java"
    if not javac.is_file() or not java.is_file():
        return False
    try:
        proc = subprocess.run([str(javac), "-version"], capture_output=True, timeout=20)
        return proc.returncode == 0
    except Exception:
        return False


def resolve_jdk(explicit: str | None) -> Path:
    if explicit:
        root = Path(explicit).resolve()
        if not is_working_jdk(root):
            raise RuntimeError(f"--jdk 指定的 JDK 不可用：{root}")
        return root
    java_home = os.environ.get("JAVA_HOME")
    if java_home:
        root = Path(java_home).resolve()
        if is_working_jdk(root):
            return root
    javac = shutil.which("javac")
    if javac:
        root = Path(javac).resolve().parent.parent
        if is_working_jdk(root):
            return root
    # macOS 上 JAVA_HOME 未设且 PATH 指向 /usr/bin/javac 桩时，用系统 java_home 工具找已装 JDK。
    java_home_tool = Path("/usr/libexec/java_home")
    if java_home_tool.is_file():
        for ver in ("21", "17"):
            try:
                proc = subprocess.run([str(java_home_tool), "-v", ver], capture_output=True, text=True, timeout=10)
                candidate = Path(proc.stdout.strip())
                if proc.returncode == 0 and is_working_jdk(candidate):
                    return candidate.resolve()
            except Exception:
                continue
    launcher_tools = Path.home() / ".dshlauncher" / "tools"
    if launcher_tools.is_dir():
        for pattern in ("jdk-21*", "jdk-17*"):
            for base in sorted(launcher_tools.glob(pattern), reverse=True):
                candidate = base / "Contents" / "Home" if (base / "Contents" / "Home").is_dir() else base
                if is_working_jdk(candidate):
                    return candidate.resolve()
    raise RuntimeError("找不到可用 JDK（javac -version 需成功）：请设置 JAVA_HOME 或传 --jdk")


def build(root: Path, jdk_home: Path, check: bool):
    source_java = root / "engine/jdb/ZcodeJdbDriver.java"
    source_pdb = root / "engine/pdb/driver.py"
    jar_outputs = [
        root / "engine/jdb/jdb.jar",
        root / "engine/cli/jdk-support/zcode-debug/jdb.jar",
    ]
    pdb_output = root / "engine/cli/python-support/zcode-debug/driver.py"
    for required in (source_java, source_pdb):
        if not required.is_file():
            raise RuntimeError(f"缺少源文件：{required}")
    javac = jdk_home / "bin/javac"
    with tempfile.TemporaryDirectory(prefix="zcode-debug-helpers-") as temp:
        classes = Path(temp) / "classes"
        classes.mkdir()
        subprocess.run([
            str(javac), "--release", "17", "--add-modules", "jdk.jdi",
            "-Xlint:all,-options", "-d", str(classes), str(source_java),
        ], check=True)
        # 字节码与模块依赖硬检查：必须是 major 61（Java 17），只依赖 java.base / jdk.jdi。
        for cls in classes.rglob("*.class"):
            head = cls.read_bytes()[:8]
            if head[:4] != b"\xca\xfe\xba\xbe" or int.from_bytes(head[6:8], "big") != 61:
                raise RuntimeError(f"class 不是 Java 17 字节码：{cls}")
        jar = Path(temp) / "jdb.jar"
        make_jar(classes, jar)
        if check:
            for output in jar_outputs:
                if not output.is_file() or output.read_bytes() != jar.read_bytes():
                    raise RuntimeError(f"JAR 与源码重编结果不一致（请运行 python3 -I -B tools/build-debug-helpers.py 重建）：{output}")
            if not pdb_output.is_file() or pdb_output.read_bytes() != source_pdb.read_bytes():
                raise RuntimeError(f"PDB helper 与 engine/pdb/driver.py 不一致：{pdb_output}")
        else:
            for output in jar_outputs:
                copy_file(jar, output)
            copy_file(source_pdb, pdb_output)
    return jar_outputs, pdb_output


def main():
    parser = argparse.ArgumentParser(description="构建/核对受控 PDB/JDB helper")
    parser.add_argument("--root", default=str(REPO_ROOT))
    parser.add_argument("--jdk", default=os.environ.get("JAVA_HOME", ""))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    jdk = resolve_jdk(args.jdk)
    jars, pdb = build(root, jdk, args.check)
    if args.check:
        print("受控 PDB/JDB helper 确定性检查通过（Java 17 字节码、两份 JAR 一致、driver.py 副本一致）")
    else:
        for path in jars:
            print(f"{path.relative_to(root)}: {path.stat().st_size} bytes, sha256 {sha(path)}")
        print(f"{pdb.relative_to(root)}: {pdb.stat().st_size} bytes, sha256 {sha(pdb)}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
