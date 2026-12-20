#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""OCR（外置）入口脚本：纯标准库引导，首次在项目里把 OCR 载荷解压到项目依赖目录，再加载 PP-OCRv6 small 识别。

这是清单里 `ocr` 工具的原生入口（借外置 Python 3.13，launch.program=bin/python3.13）：
  · 工具目录 files/cli/ocr/ 里的 payload/ 是只读安装载荷（wheels/ + models/）；
  · 项目依赖目录由启动器通过 ZCODE_CLI_DEPS 给出（应为 ~/.zcode/projects/<哈希>/ocr-site）；
  · 首次在当前项目运行（或版本/完整性校验不通过）时，用标准库把 wheel 安全解压到
    $ZCODE_CLI_DEPS/site-packages，并把 PP-OCRv6 small 的 det / rec / 字典和 PP-OCRv4 mobile
    方向分类模型放到 site-packages/rapidocr/models/ppocrv6_small/；全部在临时目录里做完、
    按完整性清单校验通过后原子切换，失败清理临时目录并恢复旧目录（恢复失败保留备份）；
  · 每次运行按完整性清单核对全部文件路径/尺寸 + 关键文件抽样 sha256 + 4 个模型完整 sha256；
    缺文件/尺寸不符或 import/引擎创建失败时自动做一次受控重解再重试；
  · 换项目或「设置 → 项目管理 → 项目依赖」清理掉之后，下一次运行会离线重新解压（不联网、不 pip）；
  · 只用本地模型文件，显式传 Det.model_path / Rec.model_path / Rec.rec_keys_path / Cls.model_path，
    绝不调用 modelscope / 运行时下载。

入口脚本在解压前只 import 标准库；解压并校验完成后才把 site-packages 插到 sys.path 前面并 import
numpy / Pillow / rapidocr（rapidocrlite）。输入只许来自当前工作区，输出写 stdout 或工作区里的文件。

退出码：0 成功；1 OCR 运行失败；2 用法/输入/工作区不对；3 载荷/项目依赖解压或校验失败；4 模型校验失败。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import sys
import time
import zipfile
from pathlib import Path, PurePosixPath

sys.dont_write_bytecode = True

TOOL_DIR = Path(__file__).resolve().parent.parent
PAYLOAD_JSON = TOOL_DIR / "payload.json"
PAYLOAD_DIR = TOOL_DIR / "payload"
MARKER_NAME = ".ocr-ready.json"
DEFAULT_MAX_SIDE = 1600
MAX_INPUT_PIXELS = 80_000_000
COPY_CHUNK = 1024 * 1024

EXIT_OCR = 1
EXIT_USAGE = 2
EXIT_DEPS = 3
EXIT_MODELS = 4


class OcrFailure(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(COPY_CHUNK)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def is_symlink(path: Path) -> bool:
    try:
        return path.is_symlink() or stat.S_ISLNK(path.lstat().st_mode)
    except OSError:
        return False


def clean_relative(value: str) -> str:
    """干净相对路径：非空、不以 / 开头、不含 \\ / 空字节 / .. / 空段。"""
    if not isinstance(value, str) or not value or value.startswith("/") or "\\" in value or "\0" in value:
        raise OcrFailure(EXIT_DEPS, f"路径不合规矩：{value!r}")
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise OcrFailure(EXIT_DEPS, f"路径不合规矩：{value!r}")
    return value


def load_payload() -> dict:
    if not PAYLOAD_JSON.is_file() or is_symlink(PAYLOAD_JSON):
        raise OcrFailure(EXIT_DEPS, f"找不到载荷清单 {PAYLOAD_JSON}")
    try:
        payload = json.loads(PAYLOAD_JSON.read_text(encoding="utf-8"))
    except Exception as error:
        raise OcrFailure(EXIT_DEPS, f"载荷清单读不了：{error}")
    if not isinstance(payload, dict) or payload.get("schema") != 1:
        raise OcrFailure(EXIT_DEPS, "载荷清单版本不认识（schema 不是 1）")
    for key in ("payload_version", "site_packages", "wheels", "models", "limits"):
        if key not in payload:
            raise OcrFailure(EXIT_DEPS, f"载荷清单缺字段：{key}")
    if not isinstance(payload["wheels"], list) or not payload["wheels"]:
        raise OcrFailure(EXIT_DEPS, "载荷清单里没有 wheel")
    if not isinstance(payload["models"], list) or not payload["models"]:
        raise OcrFailure(EXIT_DEPS, "载荷清单里没有模型")
    clean_relative(payload["site_packages"])
    limits = payload["limits"]
    if not isinstance(limits, dict):
        raise OcrFailure(EXIT_DEPS, "载荷清单的 limits 不是对象")
    for key in ("max_entries", "max_total_bytes", "max_entry_bytes"):
        value = limits.get(key)
        if not isinstance(value, int) or value <= 0:
            raise OcrFailure(EXIT_DEPS, f"载荷清单的 limits.{key} 不对")
    integrity = payload.get("integrity")
    if not isinstance(integrity, dict):
        raise OcrFailure(EXIT_DEPS, "载荷清单缺完整性引用 integrity")
    clean_relative(integrity.get("file", ""))
    if not isinstance(integrity.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", integrity["sha256"]):
        raise OcrFailure(EXIT_DEPS, "载荷清单的 integrity.sha256 不对")
    for key in ("files", "bytes"):
        value = integrity.get(key)
        if not isinstance(value, int) or value <= 0:
            raise OcrFailure(EXIT_DEPS, f"载荷清单的 integrity.{key} 不对")
    return payload


def load_integrity(payload: dict) -> dict:
    info = payload["integrity"]
    path = Path(PAYLOAD_DIR).parent / clean_relative(info["file"])
    if not path.is_file() or is_symlink(path):
        raise OcrFailure(EXIT_DEPS, f"找不到完整性清单：{path}")
    try:
        data = path.read_bytes()
    except OSError as error:
        raise OcrFailure(EXIT_DEPS, f"读不了完整性清单 {path}：{error}")
    actual = sha256_bytes(data)
    if actual != info["sha256"]:
        raise OcrFailure(EXIT_DEPS, f"完整性清单 sha256 不对：{actual} != {info['sha256']}")
    try:
        integrity = json.loads(data.decode("utf-8"))
    except Exception as error:
        raise OcrFailure(EXIT_DEPS, f"完整性清单解析失败：{error}")
    if not isinstance(integrity, dict) or integrity.get("schema") != 1:
        raise OcrFailure(EXIT_DEPS, "完整性清单 schema 不认识")
    if integrity.get("manifest_version") != payload.get("payload_version"):
        raise OcrFailure(EXIT_DEPS, "完整性清单版本和载荷版本不一致")
    files = integrity.get("files")
    samples = integrity.get("samples")
    if not isinstance(files, list) or not files or not isinstance(samples, list):
        raise OcrFailure(EXIT_DEPS, "完整性清单缺 files / samples")
    if len(files) != int(info["files"]) or len(files) != integrity.get("file_count"):
        raise OcrFailure(EXIT_DEPS, "完整性清单文件数和载荷引用不一致")
    total = 0
    seen = set()
    for item in files:
        if not isinstance(item, dict):
            raise OcrFailure(EXIT_DEPS, "完整性清单 files 项不是对象")
        rel = clean_relative(item.get("path", ""))
        if rel in seen:
            raise OcrFailure(EXIT_DEPS, f"完整性清单重复路径：{rel}")
        seen.add(rel)
        size = item.get("bytes")
        if not isinstance(size, int) or size < 0:
            raise OcrFailure(EXIT_DEPS, f"完整性清单 {rel} 的 bytes 不对")
        total += size
    if total != int(info["bytes"]) or total != integrity.get("total_bytes"):
        raise OcrFailure(EXIT_DEPS, "完整性清单总字节和载荷引用不一致")
    sample_seen = set()
    for item in samples:
        if not isinstance(item, dict):
            raise OcrFailure(EXIT_DEPS, "完整性清单 samples 项不是对象")
        rel = clean_relative(item.get("path", ""))
        if rel in sample_seen:
            raise OcrFailure(EXIT_DEPS, f"完整性抽样重复路径：{rel}")
        sample_seen.add(rel)
        if not isinstance(item.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
            raise OcrFailure(EXIT_DEPS, f"完整性抽样 {rel} 的 sha256 不对")
        if rel not in seen:
            raise OcrFailure(EXIT_DEPS, f"完整性抽样路径不在文件清单里：{rel}")
    return integrity


def verify_payload_file(path: Path, expected_bytes: int, expected_sha256: str, label: str, code: int = EXIT_DEPS) -> None:
    if not path.is_file() or is_symlink(path):
        raise OcrFailure(code, f"缺少{label}：{path}")
    try:
        size = path.stat().st_size
    except OSError as error:
        raise OcrFailure(code, f"读不了{label} {path}：{error}")
    if size != expected_bytes:
        raise OcrFailure(code, f"{label}的字节数不对：{path} 是 {size}，清单是 {expected_bytes}")
    actual = sha256_file(path)
    if actual != expected_sha256:
        raise OcrFailure(code, f"{label}的 sha256 不对：{path} 是 {actual}，清单是 {expected_sha256}")


def zip_member_name(info: zipfile.ZipInfo) -> str:
    raw = info.filename
    if not isinstance(raw, str) or not raw or "\0" in raw or "\\" in raw or raw.startswith("/"):
        raise OcrFailure(EXIT_DEPS, f"压缩包条目路径不合规矩：{raw!r}")
    name = raw.rstrip("/")
    if not name:
        raise OcrFailure(EXIT_DEPS, f"压缩包条目路径不合规矩：{raw!r}")
    parts = name.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise OcrFailure(EXIT_DEPS, f"压缩包条目路径含越界段：{raw!r}")
    # PurePosixPath 只是再核一遍规范化后的形状。
    normalized = str(PurePosixPath(name))
    if normalized != name or normalized.startswith("/") or "/../" in f"/{normalized}/":
        raise OcrFailure(EXIT_DEPS, f"压缩包条目路径不合规矩：{raw!r}")
    return name


def zip_member_is_dir(info: zipfile.ZipInfo, name: str) -> bool:
    if info.is_dir() or info.filename.endswith("/"):
        return True
    mode = (info.external_attr >> 16) & 0xFFFF
    return stat.S_ISDIR(mode)


def validate_zip_info(info: zipfile.ZipInfo, limits: dict) -> tuple[str, bool]:
    if info.flag_bits & 0x1:
        raise OcrFailure(EXIT_DEPS, f"压缩包条目被加密：{info.filename!r}")
    name = zip_member_name(info)
    mode = (info.external_attr >> 16) & 0xFFFF
    file_type = stat.S_IFMT(mode)
    if file_type == stat.S_IFLNK:
        raise OcrFailure(EXIT_DEPS, f"压缩包里有软链：{info.filename!r}")
    if file_type not in (0, stat.S_IFREG, stat.S_IFDIR):
        raise OcrFailure(EXIT_DEPS, f"压缩包里有非普通文件：{info.filename!r}")
    is_dir = zip_member_is_dir(info, name)
    if not is_dir:
        if info.file_size < 0 or info.file_size > limits["max_entry_bytes"]:
            raise OcrFailure(
                EXIT_DEPS,
                f"压缩包条目太大：{info.filename!r}（{info.file_size} 字节，上限 {limits['max_entry_bytes']}）",
            )
    return name, is_dir


def ensure_parent_dirs(root: Path, relative: str) -> Path:
    """在 root 下逐级建目录，拒绝经过软链。返回目标文件的绝对路径。"""
    current = root
    parts = relative.split("/")
    for part in parts[:-1]:
        current = current / part
        if current.is_symlink():
            raise OcrFailure(EXIT_DEPS, f"解压路径经过软链：{current}")
        if current.exists():
            if not current.is_dir():
                raise OcrFailure(EXIT_DEPS, f"解压路径上不是目录：{current}")
        else:
            current.mkdir(mode=0o700)
    target = current / parts[-1]
    if target.is_symlink():
        raise OcrFailure(EXIT_DEPS, f"解压目标已是软链：{target}")
    return target


def extract_wheel(
    wheel_path: Path,
    wheel_spec: dict,
    target_root: Path,
    limits: dict,
    seen_files: set,
    counters: dict,
) -> None:
    excludes = tuple(wheel_spec.get("exclude_prefixes") or ())
    try:
        archive = zipfile.ZipFile(wheel_path)
    except (OSError, zipfile.BadZipFile) as error:
        raise OcrFailure(EXIT_DEPS, f"wheel 打不开：{wheel_path}：{error}")
    try:
        with archive:
            for info in archive.infolist():
                name, is_dir = validate_zip_info(info, limits)
                if is_dir:
                    # 目录条目也核一遍？只要路径干净；真正建目录时按文件路径建。
                    if name in seen_files:
                        raise OcrFailure(EXIT_DEPS, f"压缩包里目录/文件重名：{name}")
                    continue
                if excludes and any(name.startswith(prefix) for prefix in excludes):
                    continue
                if name in seen_files:
                    raise OcrFailure(EXIT_DEPS, f"压缩包里重复文件：{name}")
                counters["files"] += 1
                if counters["files"] > limits["max_entries"]:
                    raise OcrFailure(EXIT_DEPS, f"解压文件数超过上限 {limits['max_entries']}")
                counters["bytes"] += info.file_size
                if counters["bytes"] > limits["max_total_bytes"]:
                    raise OcrFailure(EXIT_DEPS, f"解压总字节超过上限 {limits['max_total_bytes']}")
                target = ensure_parent_dirs(target_root, name)
                written = 0
                try:
                    source = archive.open(info, "r")
                except (OSError, RuntimeError, zipfile.BadZipFile) as error:
                    raise OcrFailure(EXIT_DEPS, f"读 wheel 条目失败 {name}：{error}")
                try:
                    with source, target.open("xb") as sink:
                        while True:
                            chunk = source.read(COPY_CHUNK)
                            if not chunk:
                                break
                            written += len(chunk)
                            if written > info.file_size or written > limits["max_entry_bytes"]:
                                raise OcrFailure(EXIT_DEPS, f"解压写入超过声明大小：{name}")
                            sink.write(chunk)
                except FileExistsError:
                    raise OcrFailure(EXIT_DEPS, f"解压目标已存在：{target}")
                except OcrFailure:
                    raise
                except Exception as error:
                    raise OcrFailure(EXIT_DEPS, f"解压失败 {name}：{error}")
                if written != info.file_size:
                    raise OcrFailure(EXIT_DEPS, f"解压字节数和声明不一致：{name}（{written} != {info.file_size}）")
                os.chmod(target, 0o644)
                seen_files.add(name)
    except OcrFailure:
        raise


def copy_model_file(source: Path, target: Path, spec: dict, counters: dict) -> None:
    parent = target.parent
    parent.mkdir(parents=True, exist_ok=True)
    if target.is_symlink() or target.exists():
        raise OcrFailure(EXIT_DEPS, f"模型目标已存在：{target}")
    written = 0
    with source.open("rb") as src, target.open("xb") as sink:
        while True:
            chunk = src.read(COPY_CHUNK)
            if not chunk:
                break
            written += len(chunk)
            sink.write(chunk)
    if written != spec["bytes"]:
        raise OcrFailure(EXIT_DEPS, f"模型复制字节数不对：{spec['name']}")
    os.chmod(target, 0o644)
    counters["files"] += 1
    counters["bytes"] += written


def extract_payload(payload: dict, target_root: Path) -> tuple[int, int]:
    if target_root.is_symlink() or (target_root.exists() and not target_root.is_dir()):
        raise OcrFailure(EXIT_DEPS, f"解压目标不对：{target_root}")
    target_root.mkdir(parents=True, exist_ok=True)
    limits = payload["limits"]
    counters = {"files": 0, "bytes": 0}
    seen_files = set()
    wheels_dir = PAYLOAD_DIR / "wheels"
    models_dir = PAYLOAD_DIR / "models"
    for wheel_spec in payload["wheels"]:
        filename = clean_relative(wheel_spec.get("file", ""))
        source = wheels_dir / filename
        verify_payload_file(source, int(wheel_spec["bytes"]), str(wheel_spec["sha256"]), f"wheel {filename}")
        extract_wheel(source, wheel_spec, target_root, limits, seen_files, counters)
    for model_spec in payload["models"]:
        name = clean_relative(model_spec.get("name", ""))
        dest = clean_relative(model_spec.get("dest", ""))
        if dest in seen_files:
            raise OcrFailure(EXIT_DEPS, f"模型落点和 wheel 文件重名：{dest}")
        source = models_dir / name
        verify_payload_file(source, int(model_spec["bytes"]), str(model_spec["sha256"]), f"模型 {name}", EXIT_MODELS)
        target = ensure_parent_dirs(target_root, dest)
        copy_model_file(source, target, model_spec, counters)
        seen_files.add(dest)
    return counters["files"], counters["bytes"]


def model_list(payload: dict) -> list:
    result = []
    for spec in payload["models"]:
        name = clean_relative(spec.get("name", ""))
        dest = clean_relative(spec.get("dest", ""))
        result.append(
            {
                "name": name,
                "dest": dest,
                "bytes": int(spec["bytes"]),
                "sha256": str(spec["sha256"]),
            }
        )
    return result


def verify_models(site_packages: Path, payload: dict) -> None:
    for spec in model_list(payload):
        path = site_packages / spec["dest"]
        if not path.is_file() or is_symlink(path):
            raise OcrFailure(EXIT_MODELS, f"缺少模型文件：{path}")
        size = path.stat().st_size
        if size != spec["bytes"]:
            raise OcrFailure(EXIT_MODELS, f"模型字节数不对：{path}（{size} != {spec['bytes']}）")
        actual = sha256_file(path)
        if actual != spec["sha256"]:
            raise OcrFailure(EXIT_MODELS, f"模型 sha256 不对：{path}（{actual} != {spec['sha256']}）")


def verify_expected_files(site_packages: Path, payload: dict) -> None:
    for relative in payload.get("expected_top_level") or ():
        relative = clean_relative(relative)
        path = site_packages / relative
        if not path.is_file() or is_symlink(path):
            raise OcrFailure(EXIT_DEPS, f"解压后的 site-packages 缺文件：{relative}")


def validate_site_packages(site_packages: Path, payload: dict, integrity: dict) -> None:
    """快速完整性校验：全部文件路径+尺寸（不读内容）、抽样关键文件 sha256、模型完整 sha256。"""
    if site_packages.is_symlink() or not site_packages.is_dir():
        raise OcrFailure(EXIT_DEPS, f"site-packages 不对：{site_packages}")
    for item in integrity["files"]:
        relative = clean_relative(item["path"])
        path = site_packages / relative
        try:
            info = path.lstat()
        except FileNotFoundError:
            raise OcrFailure(EXIT_DEPS, f"依赖文件缺失：{relative}")
        except OSError as error:
            raise OcrFailure(EXIT_DEPS, f"依赖文件读不了：{relative}：{error}")
        if stat.S_ISLNK(info.st_mode):
            raise OcrFailure(EXIT_DEPS, f"依赖文件是软链：{relative}")
        if not stat.S_ISREG(info.st_mode):
            raise OcrFailure(EXIT_DEPS, f"依赖文件不是普通文件：{relative}")
        if info.st_size != item["bytes"]:
            raise OcrFailure(EXIT_DEPS, f"依赖文件尺寸不对：{relative}（{info.st_size} != {item['bytes']}）")
    for item in integrity["samples"]:
        relative = clean_relative(item["path"])
        path = site_packages / relative
        if not path.is_file() or is_symlink(path):
            raise OcrFailure(EXIT_DEPS, f"抽样文件缺失：{relative}")
        actual = sha256_file(path)
        if actual != item["sha256"]:
            raise OcrFailure(EXIT_DEPS, f"抽样文件 sha256 不对：{relative}")
    verify_models(site_packages, payload)


def read_marker(path: Path) -> dict | None:
    if not path.is_file() or is_symlink(path):
        return None
    try:
        marker = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    return marker if isinstance(marker, dict) else None


def marker_matches(marker: dict | None, payload: dict) -> bool:
    if not marker or marker.get("schema") != 1:
        return False
    if marker.get("payload_version") != payload.get("payload_version"):
        return False
    if marker.get("packages_sha256") != payload.get("packages_sha256"):
        return False
    if marker.get("site_packages") != payload.get("site_packages"):
        return False
    if marker.get("integrity_sha256") != payload.get("integrity", {}).get("sha256"):
        return False
    return True


def write_marker(deps_dir: Path, payload: dict, files: int, total_bytes: int) -> None:
    marker = {
        "schema": 1,
        "payload_version": payload.get("payload_version"),
        "packages_sha256": payload.get("packages_sha256"),
        "site_packages": payload.get("site_packages"),
        "integrity_sha256": payload.get("integrity", {}).get("sha256"),
        "files": files,
        "bytes": total_bytes,
        "models": {item["name"]: item["sha256"] for item in model_list(payload)},
    }
    target = deps_dir / MARKER_NAME
    if target.is_symlink():
        raise OcrFailure(EXIT_DEPS, f"版本标记是软链：{target}")
    tmp = deps_dir / f".{MARKER_NAME}.tmp-{os.getpid()}-{secrets.token_hex(4)}"
    data = (json.dumps(marker, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")
    try:
        fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, data)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, target)
    except Exception as error:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise OcrFailure(EXIT_DEPS, f"写版本标记失败：{error}")


def remove_dir_quiet(path: Path) -> None:
    try:
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.exists():
            shutil.rmtree(path, ignore_errors=True)
    except OSError:
        pass


def cleanup_stale(deps_dir: Path, site_name: str) -> None:
    """清理本工具生成规则命名的陈旧临时目录/备份；只认严格名字，不碰别的文件。"""
    safe_site = clean_relative(site_name)
    temp_re = re.compile(r"^\." + re.escape(safe_site) + r"\.tmp-[0-9]+-[0-9a-f]{12}$")
    backup_re = re.compile(r"^\." + re.escape(safe_site) + r"\.old-[0-9]+-[0-9a-f]{12}$")
    marker_re = re.compile(r"^\.ocr-ready\.json\.tmp-[0-9]+-[0-9a-f]{8}$")
    try:
        entries = list(deps_dir.iterdir())
    except OSError:
        return
    temps = []
    backups = []
    for path in entries:
        name = path.name
        if temp_re.match(name) or marker_re.match(name):
            temps.append(path)
        elif backup_re.match(name):
            backups.append(path)
    for path in temps:
        remove_dir_quiet(path)
    target = deps_dir / safe_site
    if not target.exists() and not target.is_symlink() and backups:
        backups.sort(key=lambda item: item.stat().st_mtime if item.exists() else 0, reverse=True)
        chosen = backups[0]
        try:
            os.replace(chosen, target)
            backups = backups[1:]
        except OSError:
            # 恢复不了就保留备份，不删。
            return
    for path in backups:
        remove_dir_quiet(path)


def ensure_site_packages(deps_dir: Path, payload: dict, force: bool = False) -> Path:
    if not deps_dir.is_absolute():
        raise OcrFailure(EXIT_USAGE, f"ZCODE_CLI_DEPS 不是绝对路径：{deps_dir}")
    if deps_dir.is_symlink():
        raise OcrFailure(EXIT_DEPS, f"项目依赖目录是软链：{deps_dir}")
    if deps_dir.exists():
        if not deps_dir.is_dir():
            raise OcrFailure(EXIT_DEPS, f"项目依赖路径不是目录：{deps_dir}")
    else:
        try:
            deps_dir.mkdir(parents=True, mode=0o700)
            os.chmod(deps_dir, 0o700)
        except OSError as error:
            raise OcrFailure(EXIT_DEPS, f"建不出项目依赖目录 {deps_dir}：{error}")

    site_name = clean_relative(payload["site_packages"])
    cleanup_stale(deps_dir, site_name)
    integrity = load_integrity(payload)
    target = deps_dir / site_name
    if is_symlink(target):
        raise OcrFailure(EXIT_DEPS, f"site-packages 是软链：{target}")
    if target.exists() and not target.is_dir():
        raise OcrFailure(EXIT_DEPS, f"site-packages 不是目录：{target}")

    marker_file = deps_dir / MARKER_NAME
    if not force:
        marker = read_marker(marker_file)
        if marker_matches(marker, payload) and target.is_dir():
            try:
                validate_site_packages(target, payload, integrity)
                return target
            except OcrFailure:
                pass

    # 临时目录和旧目录备份都放在同一个项目依赖目录里，保证 rename 是同一文件系统上的原子操作。
    temp = deps_dir / f".{site_name}.tmp-{os.getpid()}-{secrets.token_hex(6)}"
    backup = deps_dir / f".{site_name}.old-{os.getpid()}-{secrets.token_hex(6)}"
    remove_dir_quiet(temp)
    try:
        temp.mkdir(mode=0o700)
        files, total_bytes = extract_payload(payload, temp)
        validate_site_packages(temp, payload, integrity)
    except Exception:
        remove_dir_quiet(temp)
        raise

    old_moved = False
    new_in_place = False
    try:
        if target.exists():
            os.replace(target, backup)
            old_moved = True
        os.replace(temp, target)
        new_in_place = True
        try:
            write_marker(deps_dir, payload, files, total_bytes)
        except Exception as marker_error:
            remove_dir_quiet(target)
            new_in_place = False
            if old_moved and backup.exists():
                try:
                    os.replace(backup, target)
                    old_moved = False
                except Exception as restore_error:
                    raise OcrFailure(
                        EXIT_DEPS,
                        f"写版本标记失败（{marker_error}），恢复旧目录也失败（{restore_error}）；旧目录备份保留在 {backup}",
                    )
            raise
    except OcrFailure:
        raise
    except Exception as error:
        if old_moved and backup.exists() and not target.exists():
            try:
                os.replace(backup, target)
                old_moved = False
            except Exception:
                pass
        raise OcrFailure(EXIT_DEPS, f"切换 site-packages 失败：{error}")
    finally:
        # 只有切换成功（新目录已就位）或旧目录已恢复成功，才删备份；恢复失败时保留 backup。
        if old_moved and new_in_place:
            remove_dir_quiet(backup)
        if not new_in_place:
            remove_dir_quiet(temp)
    return target


def get_deps_dir() -> Path:
    raw = os.environ.get("ZCODE_CLI_DEPS", "").strip()
    if not raw:
        raise OcrFailure(
            EXIT_DEPS,
            "没有拿到 ZCODE_CLI_DEPS（项目依赖目录）。请确认 OCR 清单声明了 depsSubdir，并且经启动器 / zc-tool 运行。",
        )
    deps_dir = Path(raw)
    if not deps_dir.is_absolute():
        raise OcrFailure(EXIT_DEPS, f"ZCODE_CLI_DEPS 不是绝对路径：{raw}")
    return deps_dir


def workspace_dir() -> Path:
    raw = os.environ.get("ZCODE_PROJECT_DIR", "").strip()
    base = Path(raw) if raw else Path.cwd()
    try:
        return base.resolve(strict=True)
    except OSError:
        return base.resolve()


def resolve_in_workspace(raw: str, label: str, must_exist: bool) -> Path:
    workspace = workspace_dir()
    candidate = Path(raw)
    if not candidate.is_absolute():
        candidate = workspace / candidate
    try:
        resolved = candidate.resolve(strict=must_exist)
    except FileNotFoundError:
        raise OcrFailure(EXIT_USAGE, f"{label}不存在：{raw}")
    except OSError as error:
        raise OcrFailure(EXIT_USAGE, f"{label}解析失败：{raw}：{error}")
    if resolved != workspace and workspace not in resolved.parents:
        raise OcrFailure(EXIT_USAGE, f"{label}必须在当前工作区里：{raw}（工作区是 {workspace}）")
    return resolved


def build_engine_params(payload: dict, site_packages: Path, use_cls: bool) -> dict:
    models = {item["name"]: item for item in model_list(payload)}
    model_dir = None
    for item in models.values():
        current = site_packages / item["dest"]
        if model_dir is None:
            model_dir = current.parent
    if model_dir is None:
        raise OcrFailure(EXIT_MODELS, "载荷清单里没有模型")
    required = [
        "PP-OCRv6_det_small.onnx",
        "PP-OCRv6_rec_small.onnx",
        "ppocrv6_dict.txt",
        "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    ]
    for name in required:
        if name not in models:
            raise OcrFailure(EXIT_MODELS, f"载荷清单缺模型：{name}")
    params = {
        "Global.use_cls": bool(use_cls),
        "Global.model_root_dir": str(model_dir),
        "Global.log_level": "warning",
        "Det.model_path": str(model_dir / "PP-OCRv6_det_small.onnx"),
        "Det.model_type": "small",
        "Det.ocr_version": "PP-OCRv6",
        "Rec.model_path": str(model_dir / "PP-OCRv6_rec_small.onnx"),
        "Rec.rec_keys_path": str(model_dir / "ppocrv6_dict.txt"),
        "Rec.model_type": "small",
        "Rec.ocr_version": "PP-OCRv6",
        "Cls.model_path": str(model_dir / "ch_ppocr_mobile_v2.0_cls_mobile.onnx"),
        "Cls.model_type": "mobile",
        "Cls.ocr_version": "PP-OCRv4",
    }
    return params


def load_rapidocr(site_packages: Path):
    sys.path.insert(0, str(site_packages))
    try:
        from PIL import Image
        from rapidocr import RapidOCR
    except Exception as error:
        raise OcrFailure(EXIT_DEPS, f"加载 OCR 依赖失败（{site_packages}）：{error}")
    return Image, RapidOCR


def clear_imported_modules(site_packages: Path) -> None:
    """重解前清掉从 site-packages 导入的模块，避免第二次 import 拿旧模块。"""
    try:
        root = site_packages.resolve()
    except OSError:
        root = site_packages
    prefix = str(root) + os.sep
    for name, module in list(sys.modules.items()):
        file = getattr(module, "__file__", None)
        if not isinstance(file, str):
            continue
        try:
            resolved = str(Path(file).resolve())
        except OSError:
            continue
        if resolved == str(root) or resolved.startswith(prefix):
            sys.modules.pop(name, None)
    text = str(site_packages)
    sys.path[:] = [item for item in sys.path if item != text]
    text_resolved = str(root)
    sys.path[:] = [item for item in sys.path if item != text_resolved]


def build_engine(site_packages: Path, payload: dict, use_cls: bool):
    Image, RapidOCR = load_rapidocr(site_packages)
    params = build_engine_params(payload, site_packages, use_cls)
    try:
        engine = RapidOCR(params=params)
    except Exception as error:
        raise OcrFailure(EXIT_MODELS, f"创建 OCR 引擎失败：{error}")
    return Image, engine


def prepare_engine(deps_dir: Path, payload: dict, use_cls: bool, builder=None):
    """确保项目依赖可用并创建引擎；import/引擎创建失败时自动做一次受控重解再重试。"""
    builder = builder or build_engine
    site_packages = ensure_site_packages(deps_dir, payload)
    try:
        return site_packages, builder(site_packages, payload, use_cls)
    except Exception as first_error:
        print("ocr_main: 加载 OCR 依赖失败，正在重新解压项目依赖并重试一次…", file=sys.stderr, flush=True)
        clear_imported_modules(site_packages)
        site_packages = ensure_site_packages(deps_dir, payload, force=True)
        try:
            return site_packages, builder(site_packages, payload, use_cls)
        except OcrFailure:
            raise
        except Exception as second_error:
            raise OcrFailure(
                EXIT_DEPS,
                f"加载 OCR 依赖失败（已自动重解一次）：{second_error}",
            ) from first_error


def load_image(Image, path: Path, max_side: int):
    try:
        with Image.open(path) as opened:
            width, height = opened.size
            if width <= 0 or height <= 0:
                raise OcrFailure(EXIT_USAGE, f"图片尺寸不对：{path}（{width}x{height}）")
            if width * height > MAX_INPUT_PIXELS:
                raise OcrFailure(
                    EXIT_USAGE,
                    f"图片像素太多：{path}（{width}x{height}，上限 {MAX_INPUT_PIXELS} 像素）",
                )
            image = opened.convert("RGB")
    except OcrFailure:
        raise
    except Exception as error:
        raise OcrFailure(EXIT_USAGE, f"打不开图片 {path}：{error}")
    scaled = image
    if max_side and max(image.size) > max_side:
        scale = max_side / float(max(image.size))
        new_size = (max(1, int(round(image.size[0] * scale))), max(1, int(round(image.size[1] * scale))))
        scaled = image.resize(new_size, Image.LANCZOS)
    return image.size, scaled


def result_lines(result) -> list:
    texts = list(getattr(result, "txts", None) or ())
    scores = list(getattr(result, "scores", None) or ())
    boxes = getattr(result, "boxes", None)
    box_list = boxes.tolist() if boxes is not None and hasattr(boxes, "tolist") else []
    lines = []
    for index, text in enumerate(texts):
        score = None
        if index < len(scores):
            try:
                score = float(scores[index])
            except (TypeError, ValueError):
                score = None
        box = box_list[index] if index < len(box_list) else None
        lines.append({"text": str(text), "score": score, "box": box})
    return lines


def write_output(path: Path, content: str) -> None:
    parent = path.parent
    if not parent.is_dir() or parent.is_symlink():
        raise OcrFailure(EXIT_USAGE, f"输出目录不在或不对：{parent}")
    tmp = parent / f".{path.name}.tmp-{os.getpid()}-{secrets.token_hex(4)}"
    try:
        tmp.write_text(content, encoding="utf-8")
        os.replace(tmp, path)
    except Exception as error:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise OcrFailure(EXIT_USAGE, f"写输出文件失败 {path}：{error}")


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="ocr",
        description="PP-OCRv6 small 中文/英文 OCR（借外置 Python 运行；输入必须先放在当前工作区里）",
    )
    parser.add_argument("images", nargs="+", help="图片路径（当前工作区内的相对或绝对路径；PDF 请先转成图片）")
    parser.add_argument("--json", action="store_true", help="输出 JSON（每张图的文字、score、box）")
    parser.add_argument("--score", type=float, default=0.5, help="文字置信度阈值（0~1，默认 0.5）")
    parser.add_argument("--max-side", type=int, default=DEFAULT_MAX_SIDE, help="输入图片最长边上限（默认 1600；不放大）")
    parser.add_argument("--output", default=None, help="把结果写到工作区里的这个文件（默认写 stdout）")
    parser.add_argument("--no-cls", action="store_true", help="不做 180 度方向分类（模型仍在载荷里）")
    args = parser.parse_args(argv)
    if not (0.0 <= args.score <= 1.0):
        raise OcrFailure(EXIT_USAGE, f"--score 必须在 0~1 之间：{args.score}")
    if args.max_side < 64 or args.max_side > 8192:
        raise OcrFailure(EXIT_USAGE, f"--max-side 必须在 64~8192 之间：{args.max_side}")
    return args


def main(argv=None) -> int:
    try:
        args = parse_args(sys.argv[1:] if argv is None else argv)
        payload = load_payload()
        deps_dir = get_deps_dir()
        site_packages, (Image, engine) = prepare_engine(deps_dir, payload, use_cls=not args.no_cls)

        images = []
        for raw in args.images:
            path = resolve_in_workspace(raw, "输入图片", must_exist=True)
            if not path.is_file():
                raise OcrFailure(EXIT_USAGE, f"输入不是文件：{raw}")
            images.append((raw, path))

        output_path = None
        if args.output is not None:
            if not args.output.strip():
                raise OcrFailure(EXIT_USAGE, "--output 不能是空字符串")
            try:
                output_path = resolve_in_workspace(args.output, "输出文件", must_exist=False)
            except OcrFailure:
                raise

        results = []
        text_chunks = []
        for raw, path in images:
            original_size, prepared = load_image(Image, path, args.max_side)
            started = time.monotonic()
            try:
                result = engine(prepared, text_score=args.score)
            except Exception as error:
                raise OcrFailure(EXIT_OCR, f"OCR 失败（{raw}）：{error}")
            elapsed_ms = round((time.monotonic() - started) * 1000.0, 1)
            lines = result_lines(result)
            if len(images) > 1:
                text_chunks.append(f"--- {raw} ---")
            text_chunks.extend(line["text"] for line in lines)
            results.append(
                {
                    "path": raw,
                    "width": original_size[0],
                    "height": original_size[1],
                    "input_width": prepared.size[0],
                    "input_height": prepared.size[1],
                    "elapsed_ms": elapsed_ms,
                    "lines": lines,
                }
            )
        if args.json:
            content = json.dumps(
                {
                    "ok": True,
                    "payload_version": payload.get("payload_version"),
                    "max_side": args.max_side,
                    "images": results,
                },
                ensure_ascii=False,
                indent=2,
            ) + "\n"
        else:
            content = ("\n".join(text_chunks) + "\n") if text_chunks else ""
        if output_path is not None:
            write_output(output_path, content)
        else:
            sys.stdout.write(content)
            sys.stdout.flush()
        return 0
    except OcrFailure as error:
        print(f"ocr_main: {error}", file=sys.stderr, flush=True)
        return error.code
    except KeyboardInterrupt:
        print("ocr_main: 被中断", file=sys.stderr, flush=True)
        return 130
    except Exception as error:
        print(f"ocr_main: 意外错误：{error}", file=sys.stderr, flush=True)
        return EXIT_OCR


if __name__ == "__main__":
    raise SystemExit(main())
