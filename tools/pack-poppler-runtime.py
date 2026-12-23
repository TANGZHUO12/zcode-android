#!/usr/bin/env python3
"""Deterministic poppler-runtime.zip / .sha256 / .manifest.json packer and verifier.

    python3 -I tools/pack-poppler-runtime.py                     # rebuild engine/out zip/.sha256/.manifest.json (never edits fixed manifest)
    python3 -I tools/pack-poppler-runtime.py --update-manifest   # maintainer explicit path: update fixed manifest and pack
    python3 -I tools/pack-poppler-runtime.py --check             # offline, no writes: verify fixed manifest + outputs + upstream + license mirror

Default write mode verifies the existing fixed manifest (android/prebuilts/poppler-manifest.json for the repo
source) BEFORE writing any package file and never creates or overwrites it. Only --update-manifest may update
the fixed manifest, so a plain pack followed by --check can never self-certify tampered/changed assets.

The tracked source tree is android/prebuilts/poppler/. It is verified directly against
the nine pinned archives in tools/poppler/sources/ (no old build prefix or mac-tests tree):
  - share/poppler/{cMap,cidToUnicode,nameToUnicode,unicodeMap}/ == poppler-data archive files
  - licenses/ == canonical license/notice files extracted from verified archives
  - etc/fonts.conf == tools/poppler/config/fonts.conf
Only data and license files go in this zip; ELF executables live in jniLibs.
"""
import argparse
import hashlib
import io
import json
import os
import stat
import sys
import tarfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path, PurePosixPath

# 不写 __pycache__（配合 -I -B 调用，保持源码树干净）。
sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
POPPLER_TOOLS = ROOT / "tools" / "poppler"
sys.path.insert(0, str(POPPLER_TOOLS))

import poppler_licenses  # noqa: E402
import safe_extract  # noqa: E402

DEFAULT_SOURCE = ROOT / "android" / "prebuilts" / "poppler"
DEFAULT_OUT = ROOT / "engine" / "out"
TRACKED_MANIFEST = ROOT / "android" / "prebuilts" / "poppler-manifest.json"
LICENSE_MIRROR = ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "poppler"
LOCK_PATH = POPPLER_TOOLS / "sources.lock.json"
SOURCES_DIR = POPPLER_TOOLS / "sources"
FONTS_CONF_SOURCE = POPPLER_TOOLS / "config" / "fonts.conf"

MAX_FILES = 2_000
MAX_TOTAL_BYTES = 64 * 1024 * 1024
MACHO_MAGICS = (b"\xcf\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf")

BASE14 = (
    "Courier", "Courier-Bold", "Courier-BoldOblique", "Courier-Oblique",
    "Helvetica", "Helvetica-Bold", "Helvetica-BoldOblique", "Helvetica-Oblique",
    "Symbol", "Times-Bold", "Times-BoldItalic", "Times-Italic", "Times-Roman", "ZapfDingbats",
)
CJK_ALIASES = (
    "SimSun", "SimHei", "Microsoft YaHei", "PingFang SC",
    "PMingLiU", "Microsoft JhengHei", "MS Gothic", "Malgun Gothic",
)
DATA_SUBDIRS = ("cMap", "cidToUnicode", "nameToUnicode", "unicodeMap")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_relative_path(relative: str) -> bool:
    if not relative or "\\" in relative or "\x00" in relative or relative.startswith("/"):
        return False
    pure = PurePosixPath(relative)
    if pure.is_absolute() or ".." in pure.parts or "." in pure.parts:
        return False
    if any(part == "" for part in relative.split("/")):
        return False
    return pure.as_posix() == relative


def allowed_payload_path(relative: str) -> bool:
    if not safe_relative_path(relative):
        return False
    if relative == "etc/fonts.conf":
        return True
    if relative.startswith("licenses/") and relative != "licenses/":
        return True
    return any(relative.startswith(f"share/poppler/{sub}/") and len(relative) > len(f"share/poppler/{sub}/") for sub in DATA_SUBDIRS)


def validate_fonts_conf_bytes(payload: bytes) -> list:
    problems = []
    try:
        root = ET.fromstring(payload.decode("utf-8"))
    except Exception as error:  # noqa: BLE001
        return [f"fonts.conf XML 解析失败：{error}"]
    if root.tag != "fontconfig":
        problems.append("fonts.conf 根元素不是 fontconfig")
        return problems
    if root.find("reset-dirs") is None:
        problems.append("fonts.conf 缺少 reset-dirs")
    dirs = [(element.text or "").strip() for element in root.findall("dir")]
    expected_dirs = {"/system/fonts", "/product/fonts", "/system_ext/fonts", "/vendor/fonts"}
    if set(dirs) != expected_dirs:
        problems.append(f"fonts.conf 字体目录集合不对：{dirs}")
    for d in dirs:
        if not d.startswith("/") or any(token in d for token in ("/Users", "/Library", "/opt", "/homebrew", "/usr/local")):
            problems.append(f"fonts.conf 含非 Android 字体目录：{d}")
    cachedirs = [(el.get("prefix"), (el.text or "").strip()) for el in root.findall("cachedir")]
    if cachedirs != [("xdg", "fontconfig")]:
        problems.append(f"fonts.conf cachedir 必须是 [('xdg', 'fontconfig')]，实际 {cachedirs}")
    if root.findall("include"):
        problems.append("fonts.conf 不允许 include 外部配置（必须自包含）")
    aliases = {}
    for alias in root.findall("alias"):
        fam = alias.find("family")
        prefer = alias.find("prefer")
        if fam is not None and fam.text and prefer is not None:
            aliases[fam.text.strip()] = [f.text.strip() for f in prefer.findall("family") if f.text and f.text.strip()]
    for family in BASE14 + CJK_ALIASES + ("Times", "sans-serif", "serif", "monospace"):
        if not aliases.get(family):
            problems.append(f"fonts.conf 缺少字体别名：{family}")
    return problems


def collect_source_entries(source_dir: Path) -> list:
    source_dir = Path(source_dir)
    if source_dir.is_symlink() or not source_dir.is_dir():
        raise SystemExit(f"Poppler 资产源目录不存在或是符号链接：{source_dir}")
    entries = []
    for current, dirs, files in os.walk(str(source_dir), followlinks=False):
        dirs.sort()
        files.sort()
        for name in dirs:
            full = Path(current) / name
            if full.is_symlink():
                raise SystemExit(f"Poppler 资产源含目录符号链接：{full}")
        for name in files:
            full = Path(current) / name
            relative = full.relative_to(source_dir).as_posix()
            if not allowed_payload_path(relative):
                raise SystemExit(f"Poppler 资产源含不在白名单内的路径：{relative}")
            info = os.lstat(str(full))
            if not stat.S_ISREG(info.st_mode):
                raise SystemExit(f"Poppler 资产源含非普通文件：{relative}")
            if info.st_nlink != 1:
                raise SystemExit(f"Poppler 资产源含硬链接文件（st_nlink != 1）：{relative}")
            entries.append((relative, full.read_bytes()))
    entries.sort(key=lambda item: item[0])
    if len(entries) > MAX_FILES:
        raise SystemExit(f"Poppler 资产文件数超过上限：{len(entries)}")
    total = sum(len(data) for _, data in entries)
    if total > MAX_TOTAL_BYTES:
        raise SystemExit(f"Poppler 资产解压后字节数超过上限：{total}")
    return entries


def upstream_poppler_data_entries(lock: dict, sources_dir: Path, archive_paths: dict = None) -> dict:
    """Read the exact four data directories from the SHA-verified poppler-data archive."""
    entry = next(item for item in lock["archives"] if item["id"] == "poppler-data")
    archive = archive_paths["poppler-data"] if archive_paths is not None else Path(sources_dir) / entry["filename"]
    safe_extract.verify_archive(archive, entry["sha256"], entry["bytes"])
    result = {}
    prefix = entry["topDir"] + "/"
    with tarfile.open(str(archive), "r:gz") as bundle:
        validated = safe_extract.inspect_members(bundle, entry["topDir"])
        for member, parts, is_dir in validated:
            if is_dir:
                continue
            sub = parts[1] if len(parts) > 2 else ""
            if len(parts) >= 3 and parts[1] in DATA_SUBDIRS:
                rel = "/".join(parts[1:])
                stream = bundle.extractfile(member)
                with stream:
                    payload = stream.read(member.size + 1)
                if len(payload) != member.size:
                    raise SystemExit(f"poppler-data 成员大小不符：{rel}")
                result[f"share/poppler/{rel}"] = payload
    if len(result) < 100:
        raise SystemExit(f"poppler-data 数据文件异常少：{len(result)}")
    return result


def upstream_problems(source_entries: list, lock: dict, sources_dir: Path, archive_paths: dict = None) -> list:
    """Verify that tracked assets are byte-for-byte derived from pinned upstream inputs."""
    problems = []
    data_map = dict(source_entries)
    upstream_data = upstream_poppler_data_entries(lock, sources_dir, archive_paths)
    actual_data = {k: v for k, v in data_map.items() if k.startswith("share/poppler/")}
    if set(actual_data) != set(upstream_data):
        missing = sorted(set(upstream_data) - set(actual_data))[:10]
        extra = sorted(set(actual_data) - set(upstream_data))[:10]
        problems.append(f"share/poppler 文件集合和 poppler-data 归档不一致（缺 {missing}，多 {extra}）")
    else:
        mismatched = [k for k in upstream_data if actual_data[k] != upstream_data[k]]
        if mismatched:
            problems.append(f"share/poppler 有文件字节和归档不一致：{mismatched[:10]}")

    try:
        canonical_licenses = poppler_licenses.collect_license_files(
            lock, sources_dir, safe_extract.read_verified_member, archive_paths,
        )
    except Exception as error:  # noqa: BLE001
        problems.append(f"从源码归档提取许可失败：{error}")
        canonical_licenses = {}
    actual_licenses = {k: v for k, v in data_map.items() if k.startswith("licenses/")}
    if set(actual_licenses) != set(canonical_licenses):
        problems.append(
            f"licenses/ 文件集合不对（缺 {sorted(set(canonical_licenses) - set(actual_licenses))[:10]}，"
            f"多 {sorted(set(actual_licenses) - set(canonical_licenses))[:10]}）"
        )
    else:
        bad = [k for k, v in canonical_licenses.items() if actual_licenses[k] != v]
        if bad:
            problems.append(f"licenses/ 文件内容和规范来源不一致：{bad[:10]}")

    expected_fonts = FONTS_CONF_SOURCE.read_bytes()
    if data_map.get("etc/fonts.conf") != expected_fonts:
        problems.append("etc/fonts.conf 和 tools/poppler/config/fonts.conf 不一致")
    problems.extend(validate_fonts_conf_bytes(data_map.get("etc/fonts.conf", b"")))

    for relative, payload in source_entries:
        if payload.startswith(b"\x7fELF") or payload.startswith(MACHO_MAGICS):
            problems.append(f"运行资源 zip 不允许包含 ELF 或 Mach-O：{relative}")
    return problems


def canonical_zip_bytes(entries: list) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for relative, payload in entries:
            info = zipfile.ZipInfo(relative, date_time=(2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100644 << 16)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, payload, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    return buffer.getvalue()


def manifest_bytes_for(entries: list, lock: dict, zip_payload: bytes) -> bytes:
    files_map = {}
    for relative, payload in entries:
        files_map[relative] = {"bytes": len(payload), "mode": "0644", "sha256": sha256_bytes(payload)}
    poppler_version = next(e["version"] for e in lock["archives"] if e["id"] == "poppler")
    data_version = next(e["version"] for e in lock["archives"] if e["id"] == "poppler-data")
    fc_version = next(e["version"] for e in lock["archives"] if e["id"] == "fontconfig")
    obj = {
        "schema": 1,
        "name": "poppler-runtime",
        "popplerVersion": poppler_version,
        "popplerDataVersion": data_version,
        "fontconfigVersion": fc_version,
        "zipBytes": len(zip_payload),
        "zipSha256": sha256_bytes(zip_payload),
        "sourcesLockSha256": sha256_bytes(LOCK_PATH.read_bytes()),
        "files": files_map,
    }
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


def build_package(source_dir: Path, lock: dict = None, sources_dir: Path = SOURCES_DIR, archive_paths: dict = None) -> tuple:
    """Return (zip_bytes, manifest_bytes, sha256_text_bytes, entries) after full upstream validation."""
    if lock is None:
        lock = poppler_licenses.load_lock(LOCK_PATH)
    entries = collect_source_entries(source_dir)
    problems = upstream_problems(entries, lock, sources_dir, archive_paths)
    if problems:
        raise SystemExit("Poppler 运行资源源校验失败：\n  - " + "\n  - ".join(problems))
    zip_payload = canonical_zip_bytes(entries)
    manifest_payload = manifest_bytes_for(entries, lock, zip_payload)
    sha_payload = (sha256_bytes(zip_payload) + "\n").encode("ascii")
    return zip_payload, manifest_payload, sha_payload, entries


def verify_zip_payload(zip_payload: bytes, manifest_obj: dict) -> list:
    """Cross-check a zip against an already parsed manifest object (also used by check-apk)."""
    problems = []
    files_map = manifest_obj.get("files")
    if not isinstance(files_map, dict) or not files_map:
        return ["manifest files 为空或不是对象"]
    try:
        with zipfile.ZipFile(io.BytesIO(zip_payload)) as archive:
            infos = archive.infolist()
            names = [info.filename for info in infos]
            if len(names) != len(set(names)):
                problems.append("zip 内有重复条目名")
            if archive.testzip() is not None:
                problems.append("zip CRC 校验失败")
            if set(names) != set(files_map.keys()):
                problems.append("zip 条目集合与 manifest.files 不一致")
            for info in infos:
                if info.is_dir() or not safe_relative_path(info.filename) or info.filename not in files_map:
                    continue
                expected = files_map[info.filename]
                payload = archive.read(info.filename)
                if len(payload) != expected.get("bytes") or sha256_bytes(payload) != expected.get("sha256"):
                    problems.append(f"zip 内 {info.filename} 的字节数或 sha256 与 manifest 不一致")
                if payload.startswith(b"\x7fELF") or payload.startswith(MACHO_MAGICS):
                    problems.append(f"运行资源 zip 不允许包含 ELF 或 Mach-O：{info.filename}")
    except Exception as error:  # noqa: BLE001
        problems.append(f"zip 打不开：{error}")
    return problems


def fixed_manifest_path(source: Path, out_dir: Path) -> Path:
    """仓库默认源使用固定跟踪清单；独立 source 使用 out_dir 下独立参考清单（与输出 manifest 不同名，绝不混写）。"""
    if Path(source).resolve() == DEFAULT_SOURCE.resolve():
        return TRACKED_MANIFEST
    return Path(out_dir) / "poppler-runtime-fixed-manifest.json"


def maintainer_hint() -> str:
    return (
        "默认写包先核现有固定清单、绝不修改清单。若固定归档/配置/许可源变更是预期的，维护者请显式运行 "
        "python3 -I tools/pack-poppler-runtime.py --update-manifest（必要时先跑 tools/poppler/sync-poppler-assets.py 同步资产源）"
        "更新固定清单并提交，再执行完整构建"
    )


def verify_output_files(zip_path: Path, sha_path: Path, manifest_path: Path, zip_payload: bytes, manifest_payload: bytes, sha_payload: bytes) -> list:
    """只读核对给定 zip / .sha256 / manifest 与按源重算结果逐字节一致，并对实际文件做 zip↔manifest 交叉核对。"""
    problems = []
    for path, expected in ((Path(zip_path), zip_payload), (Path(sha_path), sha_payload), (Path(manifest_path), manifest_payload)):
        if path.is_symlink() or not path.is_file():
            problems.append(f"缺少 {path}（完整构建会确定性重打 engine/out；独立构建请指定自己的 --out-dir/--zip）")
        elif path.read_bytes() != expected:
            problems.append(f"{path} 与资产源重新计算的结果不一致；需要重新打包或修正源文件")
    zp, mp = Path(zip_path), Path(manifest_path)
    if not zp.is_symlink() and zp.is_file() and not mp.is_symlink() and mp.is_file():
        try:
            actual_obj = json.loads(mp.read_text(encoding="utf-8"))
            problems.extend(verify_zip_payload(zp.read_bytes(), actual_obj))
        except Exception as error:  # noqa: BLE001
            problems.append(f"实际 zip/manifest 解析交叉核对失败：{error}")
    return problems


def check(source: Path = DEFAULT_SOURCE, out_dir: Path = DEFAULT_OUT, fixed_manifest: Path = None, check_mirror: bool = None) -> list:
    try:
        lock = poppler_licenses.load_lock(LOCK_PATH)
        zip_payload, manifest_payload, sha_payload, _entries = build_package(source, lock)
    except SystemExit as error:
        return [str(error)]
    zip_path = Path(out_dir) / "poppler-runtime.zip"
    sha_path = Path(out_dir) / "poppler-runtime.sha256"
    manifest_out = Path(out_dir) / "poppler-runtime.manifest.json"
    problems = verify_output_files(zip_path, sha_path, manifest_out, zip_payload, manifest_payload, sha_payload)

    fixed = Path(fixed_manifest) if fixed_manifest is not None else fixed_manifest_path(source, out_dir)
    if fixed.is_symlink() or not fixed.is_file():
        problems.append(f"缺少固定文件清单 {fixed}（默认写包不创建清单；维护者确认源变更后用 --update-manifest）")
    elif fixed.read_bytes() != manifest_payload:
        problems.append(f"固定文件清单 {fixed} 与资产源/固定归档重算 manifest 不一致（清单被篡改或源已改动）")

    do_mirror = (Path(source).resolve() == DEFAULT_SOURCE.resolve()) if check_mirror is None else bool(check_mirror)
    if do_mirror:
        expected_mirror = {
            p.relative_to(source / "licenses").as_posix(): p.read_bytes()
            for p in sorted((source / "licenses").rglob("*")) if p.is_file()
        } if (source / "licenses").is_dir() else {}
        actual_mirror = {}
        if LICENSE_MIRROR.is_dir() or LICENSE_MIRROR.is_symlink():
            if LICENSE_MIRROR.is_symlink():
                problems.append(f"{LICENSE_MIRROR} 是符号链接")
            else:
                for p in sorted(LICENSE_MIRROR.rglob("*")):
                    if p.is_symlink():
                        problems.append(f"APK 许可镜像含符号链接：{p}")
                    elif p.is_file():
                        actual_mirror[p.relative_to(LICENSE_MIRROR).as_posix()] = p.read_bytes()
        if expected_mirror != actual_mirror:
            problems.append("assets/licenses/poppler/ 与 android/prebuilts/poppler/licenses/ 不一致（用 sync-poppler-assets.py 同步）")
    return problems


def pack(source: Path, out_dir: Path, update_manifest: bool = False, fixed_manifest: Path = None) -> int:
    lock = poppler_licenses.load_lock(LOCK_PATH)
    zip_payload, manifest_payload, sha_payload, entries = build_package(source, lock)
    fixed = Path(fixed_manifest) if fixed_manifest is not None else fixed_manifest_path(source, out_dir)
    if not update_manifest:
        if fixed.is_symlink() or not fixed.is_file():
            raise SystemExit(f"没有固定文件清单 {fixed}。{maintainer_hint()}")
        if fixed.read_bytes() != manifest_payload:
            raise SystemExit(f"固定文件清单 {fixed} 与当前资产源不一致（清单被改动/篡改或资产源已变更）。{maintainer_hint()}")
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if update_manifest:
        fixed.parent.mkdir(parents=True, exist_ok=True)
        fixed.write_bytes(manifest_payload)
    (out_dir / "poppler-runtime.zip").write_bytes(zip_payload)
    (out_dir / "poppler-runtime.sha256").write_bytes(sha_payload)
    (out_dir / "poppler-runtime.manifest.json").write_bytes(manifest_payload)
    after = check(source, out_dir, fixed_manifest=fixed)
    if after:
        raise SystemExit("Poppler 打包后自检失败：\n  - " + "\n  - ".join(after))
    action = "已按 --update-manifest 更新固定清单并打包" if update_manifest else "已按现有固定清单打包（固定清单未改动）"
    print(
        f"poppler-runtime.zip：{len(entries)} 个文件，{len(zip_payload)} 字节，{action}，"
        f"sha256 {sha256_bytes(zip_payload)}（版本目录名取完整 sha256）"
    )
    return len(entries)


def main() -> int:
    parser = argparse.ArgumentParser(description="Poppler 运行时资产确定性打包 / 校验")
    parser.add_argument("--check", action="store_true", help="只核对，不写任何文件")
    parser.add_argument("--update-manifest", action="store_true", help="维护者显式更新固定清单并重新打包（默认写模式绝不更新清单）")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--fixed-manifest", type=Path, default=None, help="固定参考清单路径（默认仓库固定清单；自定义 --source 时默认在 out-dir 下独立存放）")
    args = parser.parse_args()
    if args.check and args.update_manifest:
        parser.error("--update-manifest 不能与 --check 同用（--check 必须只读）")
    if args.check:
        problems = check(args.source, args.out_dir, fixed_manifest=args.fixed_manifest)
        if problems:
            print("Poppler 运行资源不对：", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            return 1
        print("ok：poppler-runtime.zip / .sha256 / .manifest.json、固定清单、上游来源、许可镜像全部一致")
        return 0
    pack(args.source, args.out_dir, update_manifest=args.update_manifest, fixed_manifest=args.fixed_manifest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
