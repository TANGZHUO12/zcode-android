#!/usr/bin/env python3
"""Materialize tracked Poppler runtime assets from the verified source archives — atomically.

    python3 -I -B tools/poppler/sync-poppler-assets.py [--dest DIR --mirror DIR]

Writes android/prebuilts/poppler/ and APK license mirror android/app/src/main/assets/licenses/poppler/
(or --dest/--mirror for isolated tests). Staging directories are created in the SAME parent filesystem
as each destination. All staged trees are built and verified BEFORE any live target is touched, then
atomically renamed with per-directory backups; any failure rolls back via atomic rename and never
deletes a backup it failed to restore. Never touches jniLibs, engine/out, devices, network, or sidecars.
"""
import argparse
import os
import shutil
import sys
import tempfile
import uuid
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import poppler_licenses  # noqa: E402
import safe_extract  # noqa: E402

LOCK_PATH = HERE / "sources.lock.json"
SOURCES_DIR = HERE / "sources"
DEFAULT_DEST = ROOT / "android" / "prebuilts" / "poppler"
DEFAULT_MIRROR = ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "poppler"
FONTS_CONF = HERE / "config" / "fonts.conf"
DATA_SUBDIRS = ("cMap", "cidToUnicode", "nameToUnicode", "unicodeMap")


def snapshot_files(root: Path) -> dict:
    out = {}
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root).as_posix()
        if p.is_symlink():
            raise ValueError(f"symlink not allowed in synced tree: {p}")
        if p.is_file():
            out[rel] = p.read_bytes()
    return out


def atomic_swap_dirs(pairs: list, mover=os.replace) -> int:
    """Swap [(target_dir, staged_dir)] atomically with rollback on any failure.

    Every staged dir must already be fully built in target_dir.parent (same filesystem) and
    be a plain non-symlink directory. mover defaults to os.replace and is injectable for tests.
    Backups are deleted ONLY after all targets are in place and content-verified. If rollback
    itself cannot restore a backup, that backup is left on disk and the error names its path.
    """
    if not pairs:
        return 0
    prepared = []
    for target, staged in pairs:
        target = Path(target)
        staged = Path(staged)
        if target.is_symlink() or (target.exists() and not target.is_dir()):
            raise ValueError(f"target is symlink or non-directory, refusing: {target}")
        if not staged.is_dir() or staged.is_symlink():
            raise ValueError(f"staged tree missing or symlink: {staged}")
        if staged.parent.resolve() != target.parent.resolve():
            raise ValueError(f"staged dir must be in target's parent filesystem directory: {staged} vs {target}")
        target.parent.mkdir(parents=True, exist_ok=True)
        expected = snapshot_files(staged)
        if not expected:
            raise ValueError(f"staged tree is empty: {staged}")
        prepared.append({"target": target, "staged": staged, "expected": expected})

    token = uuid.uuid4().hex
    ops = []  # dicts: {target, backup, existed_before, installed}

    try:
        for item in prepared:
            target = item["target"]
            op = {"target": target, "backup": None, "existed_before": target.exists(), "installed": False}
            ops.append(op)
            if op["existed_before"]:
                backup = target.parent / f".{target.name}.poppler-backup-{token}"
                mover(target, backup)
                op["backup"] = backup
            mover(item["staged"], target)
            op["installed"] = True

        # Verify all targets now hold the exact expected bytes before deleting backups.
        for item in prepared:
            actual = snapshot_files(item["target"])
            if actual != item["expected"]:
                raise RuntimeError(f"post-swap content verification failed at {item['target']}")
    except Exception as original_error:
        rollback_problems = []
        for op in reversed(ops):
            target = op["target"]
            backup = op["backup"]
            discard = None
            try:
                if target.exists() or target.is_symlink():
                    if target.is_symlink():
                        raise RuntimeError(f"rollback found unexpected symlink at {target}")
                    if op["installed"]:
                        discard = target.parent / f".{target.name}.poppler-discard-{token}"
                        mover(target, discard)
                if backup is not None and backup.exists():
                    mover(backup, target)
                # Backup restored (or nothing to restore); clean only our discarded new tree.
                if discard is not None and discard.exists():
                    shutil.rmtree(discard)
                    discard = None
            except Exception as rb_error:  # noqa: BLE001
                # Never delete an un-restored backup; report its exact path.
                rollback_problems.append(f"{target}: {rb_error}（原备份保留在 {backup}）")
        if rollback_problems:
            raise RuntimeError("sync 原子切换失败且部分回滚未完成：" + "；".join(rollback_problems)) from original_error
        raise original_error
    else:
        for op in ops:
            backup = op["backup"]
            if backup is not None and backup.exists() and backup.is_dir() and not backup.is_symlink():
                shutil.rmtree(backup)
        return sum(len(item["expected"]) for item in prepared)
    finally:
        for item in prepared:
            stg = item["staged"]
            # Only remove leftover dirs whose names are our own staging prefix.
            if stg.exists() and stg.is_dir() and not stg.is_symlink() and stg.name.startswith(".poppler-staging-"):
                shutil.rmtree(stg, ignore_errors=True)


def build_and_sync(dest: Path = DEFAULT_DEST, mirror: Path = DEFAULT_MIRROR, mover=os.replace) -> int:
    dest = Path(dest)
    mirror = Path(mirror)
    lock = poppler_licenses.load_lock(LOCK_PATH)
    for entry in lock["archives"]:
        safe_extract.verify_archive(SOURCES_DIR / entry["filename"], entry["sha256"], entry["bytes"])
        if "signature" in entry:
            safe_extract.verify_archive(SOURCES_DIR / entry["signature"], entry["signatureSha256"], None)
            key = SOURCES_DIR / entry["releaseKey"]
            if key.is_symlink() or not key.is_file() or key.stat().st_size == 0:
                raise SystemExit(f"缺少 Poppler 发布公钥文件：{key}")

    dest.parent.mkdir(parents=True, exist_ok=True)
    mirror.parent.mkdir(parents=True, exist_ok=True)

    extract_root = Path(tempfile.mkdtemp(prefix="poppler-sync-extract-"))
    staged_dest = Path(tempfile.mkdtemp(prefix=".poppler-staging-dest-", dir=str(dest.parent)))
    staged_mirror = Path(tempfile.mkdtemp(prefix=".poppler-staging-mirror-", dir=str(mirror.parent)))
    try:
        data_entry = next(e for e in lock["archives"] if e["id"] == "poppler-data")
        safe_extract.safe_extract_archive(
            SOURCES_DIR / data_entry["filename"], extract_root,
            data_entry["sha256"], data_entry["bytes"], data_entry["topDir"],
        )
        data_src_root = extract_root / data_entry["topDir"]
        share_dest = staged_dest / "share" / "poppler"
        share_dest.mkdir(parents=True)
        for sub in DATA_SUBDIRS:
            src = data_src_root / sub
            if not src.is_dir():
                raise SystemExit(f"poppler-data 缺少 {sub}")
            shutil.copytree(str(src), str(share_dest / sub), copy_function=shutil.copyfile)
        (staged_dest / "etc").mkdir(parents=True)
        shutil.copyfile(str(FONTS_CONF), str(staged_dest / "etc" / "fonts.conf"))

        licenses = poppler_licenses.collect_license_files(lock, SOURCES_DIR, safe_extract.read_verified_member)
        for relative, payload in licenses.items():
            out = staged_dest / relative
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(payload)
            under = relative[len("licenses/"):]
            m_out = staged_mirror / under
            m_out.parent.mkdir(parents=True, exist_ok=True)
            m_out.write_bytes(payload)

        file_count = atomic_swap_dirs([(dest, staged_dest), (mirror, staged_mirror)], mover=mover)
        # Ensure source mirrors identical after commit.
        if snapshot_files(dest / "licenses") != snapshot_files(mirror):
            raise RuntimeError("post-sync license mirror differs from runtime licenses")
        return file_count
    finally:
        shutil.rmtree(str(extract_root), ignore_errors=True)
        for stg in (staged_dest, staged_mirror):
            if stg.exists() and stg.is_dir() and not stg.is_symlink():
                shutil.rmtree(stg, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="原子同步 Poppler 运行资源与许可镜像（先归档 SHA 校验，再同盘原子替换）")
    parser.add_argument("--dest", type=Path, default=DEFAULT_DEST, help="运行资源目标目录（默认 android/prebuilts/poppler）")
    parser.add_argument("--mirror", type=Path, default=DEFAULT_MIRROR, help="许可镜像目标目录")
    args = parser.parse_args()
    count = build_and_sync(args.dest, args.mirror)
    print(f"ok：已原子写入 {args.dest} 与许可镜像 {args.mirror}（{count} 个文件）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
