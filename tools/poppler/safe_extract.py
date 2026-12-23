#!/usr/bin/env python3
"""SHA-verified, link-free tar extraction for the pinned Poppler source inputs.

Run via `python3 -I`. Standard library only, Python 3.9 compatible. Never executes
archive scripts and never trusts tarfile.extractall defaults.
"""
import hashlib
import os
import shutil
import stat
import tarfile
from pathlib import Path, PurePosixPath

MAX_MEMBERS = 100_000
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
DEFAULT_SOURCE_DATE_EPOCH = 1_767_225_600  # 2026-01-01T00:00:00Z
CHUNK = 1024 * 1024


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(str(path), "rb") as stream:
        for block in iter(lambda: stream.read(CHUNK), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_archive(archive: Path, expected_sha256: str, expected_bytes: int = None) -> None:
    """Verify size and SHA-256 BEFORE tarfile is allowed to open the file."""
    archive = Path(archive)
    if archive.is_symlink() or not archive.is_file():
        raise ValueError(f"archive missing or not a regular file: {archive}")
    size = archive.stat().st_size
    if expected_bytes is not None and size != expected_bytes:
        raise ValueError(f"archive size mismatch for {archive.name}: {size} != {expected_bytes}")
    actual = sha256_file(archive)
    if actual != expected_sha256:
        raise ValueError(f"archive sha256 mismatch for {archive.name}: {actual} != {expected_sha256}")


def _clean_parts(name: str) -> tuple:
    if not name or "\x00" in name or "\\" in name or name.startswith("/"):
        raise ValueError(f"unsafe archive member path: {name!r}")
    raw_parts = name.split("/")
    if raw_parts[-1] == "":
        raw_parts = raw_parts[:-1]
    if not raw_parts or any(part in ("", ".", "..") for part in raw_parts):
        raise ValueError(f"unsafe archive member path: {name!r}")
    pure = PurePosixPath(*raw_parts)
    if pure.is_absolute() or ".." in pure.parts:
        raise ValueError(f"unsafe archive member path: {name!r}")
    return pure.parts


def inspect_members(bundle: tarfile.TarFile, expected_top_dir: str, max_members: int = MAX_MEMBERS,
                    max_total_bytes: int = MAX_TOTAL_BYTES) -> list:
    members = bundle.getmembers()
    if not members or len(members) > max_members:
        raise ValueError(f"invalid archive member count: {len(members)}")
    seen = set()
    total = 0
    validated = []
    for member in members:
        parts = _clean_parts(member.name)
        if parts[0] != expected_top_dir:
            raise ValueError(f"member outside expected top directory {expected_top_dir}: {member.name}")
        key = "/".join(parts)
        if key in seen:
            raise ValueError(f"duplicate archive member path: {key}")
        seen.add(key)
        if not (member.isdir() or member.isfile()):
            raise ValueError(f"links and special files are not accepted: {member.name} (type {member.type!r})")
        if member.size < 0:
            raise ValueError(f"negative member size: {member.name}")
        if member.isdir() and member.size != 0:
            raise ValueError(f"directory with non-zero size: {member.name}")
        total += member.size
        if total > max_total_bytes:
            raise ValueError(f"archive expands beyond limit ({max_total_bytes} bytes)")
        validated.append((member, parts, member.isdir()))
    return validated


def safe_extract_archive(archive: Path, target: Path, expected_sha256: str, expected_bytes: int,
                         expected_top_dir: str, source_date_epoch: int = DEFAULT_SOURCE_DATE_EPOCH) -> dict:
    """Verify SHA-256 first, then extract regular files/dirs into a new or empty directory."""
    archive = Path(archive).resolve()
    target = Path(target)
    verify_archive(archive, expected_sha256, expected_bytes)
    if target.is_symlink():
        raise ValueError(f"target is a symlink: {target}")
    if target.exists():
        if not target.is_dir() or any(target.iterdir()):
            raise ValueError(f"target is not an empty directory: {target}")
    else:
        target.mkdir(parents=True, exist_ok=False)

    extracted_files = 0
    expanded = 0
    try:
        with tarfile.open(str(archive), "r:*") as bundle:
            validated = inspect_members(bundle, expected_top_dir)
            dirs = []
            for member, parts, is_dir in validated:
                dest = target.joinpath(*parts)
                # Parents are inside our freshly created target and we never create symlinks.
                dest.parent.mkdir(parents=True, exist_ok=True)
                if is_dir:
                    if dest.exists() and not dest.is_dir():
                        raise ValueError(f"file/directory collision: {member.name}")
                    dest.mkdir(parents=True, exist_ok=True)
                    dirs.append((dest, member.mode))
                    continue
                if dest.exists():
                    raise ValueError(f"duplicate output destination: {dest}")
                src = bundle.extractfile(member)
                if src is None:
                    raise ValueError(f"cannot read member payload: {member.name}")
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
                if hasattr(os, "O_NOFOLLOW"):
                    flags |= os.O_NOFOLLOW
                fd = os.open(str(dest), flags, 0o600)
                remaining = member.size
                try:
                    with os.fdopen(fd, "wb") as out, src:
                        while remaining > 0:
                            data = out_src_read(src, min(CHUNK, remaining))
                            if not data:
                                raise ValueError(f"unexpected EOF in {member.name}")
                            out.write(data)
                            remaining -= len(data)
                    mode = 0o755 if (member.mode & 0o111) else 0o644
                    os.chmod(str(dest), mode)
                    os.utime(str(dest), (source_date_epoch, source_date_epoch))
                except Exception:
                    # fd ownership was transferred to fdopen when it succeeded.
                    raise
                extracted_files += 1
                expanded += member.size
            for dest, mode in sorted(dirs, key=lambda item: len(item[0].parts), reverse=True):
                clean_mode = 0o755 if (mode & 0o111) else 0o755
                os.chmod(str(dest), clean_mode)
                os.utime(str(dest), (source_date_epoch, source_date_epoch))
    except Exception:
        shutil.rmtree(str(target), ignore_errors=True)
        raise
    return {"files": extracted_files, "expandedBytes": expanded}


def out_src_read(src, size: int) -> bytes:
    data = src.read(size)
    return data if data is not None else b""


def read_verified_member(archive: Path, member_name: str, expected_sha256: str, expected_bytes: int,
                         expected_top_dir: str) -> bytes:
    """Read one regular member after full archive SHA check and full member-list validation."""
    verify_archive(archive, expected_sha256, expected_bytes)
    with tarfile.open(str(archive), "r:*") as bundle:
        validated = inspect_members(bundle, expected_top_dir)
        wanted = tuple(PurePosixPath(member_name).parts)
        for member, parts, is_dir in validated:
            if tuple(parts) == wanted and not is_dir:
                stream = bundle.extractfile(member)
                if stream is None:
                    break
                with stream:
                    data = stream.read(member.size + 1)
                if len(data) != member.size:
                    raise ValueError(f"member size mismatch: {member_name}")
                return data
    raise ValueError(f"member not found in archive: {member_name}")


if __name__ == "__main__":
    raise SystemExit("import safe_extract from tools/poppler/build-android.py (Python -I callers pass explicit paths)")
