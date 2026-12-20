#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LaTeX（外置，XeLaTeX + ctex / Debian 11 TeX Live 2020）的入口脚本。

只用 Python 标准库；由外置 Python（`python3.13 -I`）经统一启动器拉起。
工具目录（只读）里带：
  bin/xelatex、bin/xdvipdfmx、bin/kpsewhich   真 ELF（Debian 11 arm64，glibc 2.29 上限）
  lib/<SONAME>                                依赖闭包里的 16 个共享库（真文件，不是软链）
  payload/debs/*.deb                          8 个宏包 / 字体包的原始 .deb（保留，只读）
  share/latex/deps-manifest.json              载荷清单 + 解包规则（tools/build-latex-packages.py 生成）
  locale/C.UTF-8/、LICENSES/、SOURCES.txt     随附件带的 locale、许可、来源

首次运行（或换项目 / 清理项目依赖后）把 payload/debs 里的 .deb 用 Python 标准库 ar + tar
离线解到项目依赖目录 `$ZCODE_CLI_DEPS`（启动器按清单的 depsSubdir 建好的 `latex-texmf`）：
  $ZCODE_CLI_DEPS/share/texlive/texmf-dist/   宏包、字体、texmf.cnf、dvipdfmx.cfg、ls-R
  $ZCODE_CLI_DEPS/var/texmf/web2c/xelatex.fmt 首次编译时生成（材料在平板上实测约 1.6 秒；
                                               本仓库没有重新实测，不写死耗时）
  $ZCODE_CLI_DEPS/etc/fonts/fonts.conf        按模板生成（安卓没有 /etc/fonts）
  $ZCODE_CLI_DEPS/var/fontconfig-cache/       fontconfig 缓存（可写）
  $ZCODE_CLI_DEPS/.zcode-latex-deps.json      解包完成标记（版本 / 哈希 / 文件数 / 字节数）

不自动删旧数据：只覆盖自己解出来的同名文件，不清理目录里别的东西（例外：清掉不在清单里的 pzdr.tfm 冒充副本，
修复之前用 cmr10.tfm 冒充 pzdr + 手改 ls-R 的临时补丁）；换项目或清理后会再离线解一遍。
复用已有依赖目录时除完整清单（存在 / 类型 / 大小）外，pzdr.tfm 还核对 sha256；手改过的 ls-R 按实际文件树重生成。

编译固定两段，不经过 shell（不用 shell=True / fexecve / execveat）：
  1) bin/xelatex -no-shell-escape -interaction=nonstopmode -halt-on-error -no-pdf
  2) bin/xdvipdfmx -q -o <job>.pdf <job>.xdv
环境是在 os.environ.copy() 上补齐 TEXMF* / FONTCONFIG_FILE / LC_ALL，不重建不完整的 env。
"""

import argparse
import gzip
import hashlib
import io
import json
import lzma
import os
import posixpath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent.parent
MANIFEST_PATH = TOOL_DIR / "share" / "latex" / "deps-manifest.json"
FONTS_TEMPLATE_PATH = TOOL_DIR / "share" / "latex" / "fonts.conf.in"
PAYLOAD_DIR = TOOL_DIR / "payload" / "debs"
XELATEX = TOOL_DIR / "bin" / "xelatex"
XDVIPDFMX = TOOL_DIR / "bin" / "xdvipdfmx"
KPSEWHICH = TOOL_DIR / "bin" / "kpsewhich"

TREE_REL = "share/texlive/texmf-dist"
TEXMF_ROOT_REL = "share/texlive"
VAR_REL = "var/texmf"
FONTCONFIG_REL = "etc/fonts/fonts.conf"
FONT_CACHE_REL = "var/fontconfig-cache"
MARKER_NAME = ".zcode-latex-deps.json"

MAX_DEB_BYTES = 128 * 1024 * 1024
MAX_TAR_BYTES = 300 * 1024 * 1024
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_TOTAL_BYTES = 256 * 1024 * 1024
MAX_ENTRIES_PER_DEB = 30000
FMT_TIMEOUT_SECONDS = 300
COMPILE_TIMEOUT_SECONDS = 300
PDF_TIMEOUT_SECONDS = 180
LOG_TAIL_LINES = 40


class LatexError(Exception):
    """给模型 / 用户看的失败原因（中文一句话，退出码 1：真正的编译 / 运行错误）。"""


class UsageError(LatexError):
    """路径 / 用法错误（退出码 2）：输入 / 输出越界、找不到输入的 .tex、参数不对等。"""


def eprint(message=""):
    print(message, file=sys.stderr, flush=True)


def fs_error(action, path, error):
    """把文件系统 OSError 包装成一句人话，不把 traceback 甩给模型。"""
    reason = getattr(error, "strerror", None) or str(error) or error.__class__.__name__
    return LatexError("无法%s（%s）：%s" % (action, path, reason))


def describe_os_error(error):
    reason = getattr(error, "strerror", None) or str(error) or error.__class__.__name__
    name = getattr(error, "filename", None)
    return "文件操作失败：%s（%s）" % (reason, name) if name else "文件操作失败：%s" % reason


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
    except OSError as error:
        raise fs_error("读取文件", path, error)
    return digest.hexdigest()


def glob_regex(pattern):
    """和 engine/cli/tar.mjs 的 globToRegExp 同一个算法（* 不跨目录、** 跨目录、? 一个字符）。"""
    source, index = "^", 0
    while index < len(pattern):
        char = pattern[index]
        if char == "*":
            double = index + 1 < len(pattern) and pattern[index + 1] == "*"
            while index + 1 < len(pattern) and pattern[index + 1] == "*":
                index += 1
            if double and index + 1 < len(pattern) and pattern[index + 1] == "/":
                source += "(?:.*/)?"
                index += 1
            else:
                source += ".*" if double else "[^/]*"
        elif char == "?":
            source += "[^/]"
        else:
            source += re.escape(char)
        index += 1
    return re.compile(source + "$")


def inside(subtree, path):
    return path == subtree or path.startswith(subtree + "/")


def clean_member_name(raw):
    """归档里的路径名：拒绝绝对路径、..、空字节、反斜杠；去掉开头的 ./ 和空段。"""
    if not isinstance(raw, str) or "\0" in raw or "\\" in raw:
        raise LatexError("载荷 .deb 里有不安全的路径名")
    if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        raise LatexError("载荷 .deb 里有绝对路径：%s" % raw)
    parts = [part for part in raw.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise LatexError("载荷 .deb 里有带 .. 的路径：%s" % raw)
    return "/".join(parts)


def clean_rel_dest(raw):
    if not isinstance(raw, str) or not raw or raw.startswith("/") or "\0" in raw or "\\" in raw:
        raise LatexError("解包目标路径不干净：%r" % (raw,))
    parts = raw.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise LatexError("解包目标路径不干净：%r" % (raw,))
    return raw


def load_manifest():
    if not MANIFEST_PATH.is_file():
        raise LatexError("工具目录里缺 %s（安装不完整？）" % MANIFEST_PATH)
    try:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    except OSError as error:
        raise fs_error("读取 deps-manifest.json", MANIFEST_PATH, error)
    except Exception as error:
        raise LatexError("deps-manifest.json 读不出来：%s" % error)
    if not isinstance(manifest, dict) or manifest.get("schema") != 1:
        raise LatexError("deps-manifest.json 的 schema 不对（不是这个版本的生成器出的）")
    payload = manifest.get("payload")
    if not isinstance(payload, list) or not payload:
        raise LatexError("deps-manifest.json 里没有 payload 清单")
    inventory_total = 0
    inventory_bytes = 0
    for entry in payload:
        if not isinstance(entry, dict):
            raise LatexError("deps-manifest.json 的 payload 项不对")
        for field in ("name", "file", "bytes", "sha256", "rules", "files", "fileBytes", "inventory"):
            if field not in entry:
                raise LatexError("deps-manifest.json 的 payload 项缺 %s" % field)
        if not isinstance(entry["rules"], list) or not entry["rules"]:
            raise LatexError("deps-manifest.json 里 %s 没有解包规则" % entry["name"])
        for rule in entry["rules"]:
            if not isinstance(rule, dict) or not isinstance(rule.get("subtree"), str) or not isinstance(rule.get("dest"), str):
                raise LatexError("deps-manifest.json 里 %s 的解包规则不对" % entry["name"])
            clean_rel_dest(rule["dest"])
            excludes = rule.get("exclude", [])
            if not isinstance(excludes, list) or any(not isinstance(item, str) or not item for item in excludes):
                raise LatexError("deps-manifest.json 里 %s 的排除规则不对" % entry["name"])
        inventory = entry["inventory"]
        if not isinstance(inventory, list) or len(inventory) != entry["files"]:
            raise LatexError("deps-manifest.json 里 %s 的完整文件清单不对（应当 %s 条）" % (entry["name"], entry["files"]))
        entry_bytes = 0
        inventory_rels = set()
        for item in inventory:
            if (
                not isinstance(item, list)
                or len(item) != 2
                or not isinstance(item[0], str)
                or not item[0]
                or not isinstance(item[1], int)
                or item[1] < 0
            ):
                raise LatexError("deps-manifest.json 里 %s 的完整文件清单项不对" % entry["name"])
            try:
                clean_rel_dest(item[0])
            except LatexError:
                raise LatexError("deps-manifest.json 里 %s 的完整文件清单路径不干净" % entry["name"])
            inventory_rels.add(item[0])
            entry_bytes += item[1]
        if entry_bytes != entry["fileBytes"]:
            raise LatexError("deps-manifest.json 里 %s 的完整文件清单字节数对不上" % entry["name"])
        checksums = entry.get("checksums", [])
        if not isinstance(checksums, list):
            raise LatexError("deps-manifest.json 里 %s 的 checksums 不对" % entry["name"])
        seen_checksum = set()
        for item in checksums:
            if (
                not isinstance(item, list)
                or len(item) != 2
                or not isinstance(item[0], str)
                or not item[0]
                or not isinstance(item[1], str)
                or not re.match(r"^[0-9a-f]{64}$", item[1])
            ):
                raise LatexError("deps-manifest.json 里 %s 的 checksums 项不对" % entry["name"])
            try:
                clean_rel_dest(item[0])
            except LatexError:
                raise LatexError("deps-manifest.json 里 %s 的 checksums 路径不干净" % entry["name"])
            if item[0] not in inventory_rels:
                raise LatexError("deps-manifest.json 里 %s 的 checksums 指向清单外的文件" % entry["name"])
            if item[0] in seen_checksum:
                raise LatexError("deps-manifest.json 里 %s 的 checksums 有重复路径" % entry["name"])
            seen_checksum.add(item[0])
        inventory_total += len(inventory)
        inventory_bytes += entry_bytes
    totals = manifest.get("totals")
    if not isinstance(totals, dict) or not isinstance(totals.get("files"), int) or not isinstance(totals.get("bytes"), int):
        raise LatexError("deps-manifest.json 里缺 totals")
    if inventory_total != totals["files"] or inventory_bytes != totals["bytes"]:
        raise LatexError("deps-manifest.json 的完整文件清单和 totals 对不上")
    return manifest


def read_ar(data, label):
    """把 .deb（ar 归档）里 data.tar.* 的原始字节取出来。只支持 Debian 的 data.tar.xz / .gz。"""
    if len(data) > MAX_DEB_BYTES:
        raise LatexError("%s 大得离谱（%d 字节）" % (label, len(data)))
    if not data.startswith(b"!<arch>\n"):
        raise LatexError("%s 不是 ar 归档（不是 .deb）" % label)
    offset, found = 8, None
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        if header[58:60] != b"`\n":
            raise LatexError("%s 的 ar 头坏了" % label)
        name = header[0:16].decode("ascii", "replace").strip()
        if name.endswith("/"):
            name = name[:-1]
        try:
            size = int(header[48:58].decode("ascii").strip())
        except ValueError:
            raise LatexError("%s 的 ar 成员大小读不出来" % label)
        if size < 0 or offset + 60 + size > len(data):
            raise LatexError("%s 的 ar 成员越界" % label)
        if name.startswith("data.tar"):
            found = (name, data[offset + 60:offset + 60 + size])
        offset += 60 + size + (size % 2)
    if found is None:
        raise LatexError("%s 里没有 data.tar.*" % label)
    name, body = found
    try:
        if name.endswith(".xz"):
            raw = lzma.decompress(body)
        elif name.endswith(".gz"):
            raw = gzip.decompress(body)
        else:
            raise LatexError("%s 的 %s 用了不认识的压缩（只支持 xz / gz）" % (label, name))
    except LatexError:
        raise
    except Exception as error:
        raise LatexError("%s 的 %s 解压失败：%s" % (label, name, error))
    if len(raw) > MAX_TAR_BYTES:
        raise LatexError("%s 解压后的 tar 太大（%d 字节）" % (label, len(raw)))
    return raw


def ensure_dir_no_symlink(root, rel, mode=0o755):
    """在 root 下逐级建目录；任何一级是软链 / 同名文件都拒绝。返回最终 Path。"""
    current = root
    for segment in [part for part in rel.split("/") if part]:
        current = current / segment
        try:
            info = os.lstat(str(current))
        except FileNotFoundError:
            try:
                os.mkdir(str(current), mode)
            except OSError as error:
                raise fs_error("创建目录", current, error)
            continue
        except OSError as error:
            raise fs_error("检查目录", current, error)
        if os.path.islink(str(current)):
            raise LatexError("项目依赖目录里有软链，拒绝写入：%s" % current)
        if not os.path.isdir(str(current)):
            raise LatexError("项目依赖目录里同名路径不是目录：%s" % current)
    return current


def safe_write_file(root, rel, write_callback, mode=0o644):
    """把 write_callback 写进 root/rel：先写同目录临时文件再 os.replace，不跟软链。
    返回写入的字节数。"""
    rel = clean_rel_dest(rel)
    parent_rel, name = posixpath.split(rel)
    parent = ensure_dir_no_symlink(root, parent_rel) if parent_rel else root
    target = parent / name
    try:
        info = os.lstat(str(target))
    except FileNotFoundError:
        info = None
    except OSError as error:
        raise fs_error("检查目标文件", target, error)
    if info is not None and os.path.isdir(str(target)):
        raise LatexError("目标路径是个目录，拒绝覆盖：%s" % target)
    try:
        fd, temporary = tempfile.mkstemp(prefix=".%s.tmp-" % name[:32], dir=str(parent))
    except OSError as error:
        raise fs_error("创建临时文件", target, error)
    try:
        try:
            written = 0
            with os.fdopen(fd, "wb") as handle:
                written = write_callback(handle)
                handle.flush()
            os.chmod(temporary, mode)
            os.replace(temporary, str(target))
            return written
        except OSError as error:
            raise fs_error("写入文件", target, error)
    except Exception:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def safe_write_bytes(root, rel, data, mode=0o644):
    return safe_write_file(root, rel, lambda handle: handle.write(data) or len(data), mode)


def marker_path(deps_dir):
    return deps_dir / MARKER_NAME


def tree_complete(deps_dir):
    need = [
        TREE_REL + "/tex/latex/base/latex.ltx",
        TREE_REL + "/tex/generic/tex-ini-files/xelatex.ini",
        TREE_REL + "/tex/latex/ctex/ctexart.cls",
        TREE_REL + "/tex/xelatex/xecjk/xeCJK.sty",
        TREE_REL + "/fonts/opentype/public/fandol/FandolSong-Regular.otf",
        TREE_REL + "/fonts/opentype/public/lm/lmroman10-regular.otf",
        TREE_REL + "/fonts/tfm/adobe/zapfding/pzdr.tfm",
        TREE_REL + "/web2c/texmf.cnf",
        TREE_REL + "/ls-R",
        FONTCONFIG_REL,
    ]
    for rel in need:
        if not (deps_dir / rel).is_file():
            return False
    return True


def inventory_problems(deps_dir, manifest):
    """按 deps-manifest 的完整文件清单（6,241 条）逐项核存在 / 类型 / 大小。
    只对清单里标了 checksums 的小文件（pzdr.tfm）再核 sha256，不把 91 MB 全哈希一遍；
    返回 [(相对路径, 原因)]，空表示和清单一致。"""
    problems = []
    tree = deps_dir / TREE_REL
    for entry in manifest["payload"]:
        checksums = {}
        for pair in entry.get("checksums", []) or []:
            if isinstance(pair, list) and len(pair) == 2 and isinstance(pair[0], str) and isinstance(pair[1], str):
                checksums[pair[0]] = pair[1]
        for pair in entry.get("inventory", []):
            raw_rel, expected_size = pair[0], pair[1]
            try:
                rel = clean_rel_dest(raw_rel)
            except LatexError:
                problems.append((str(raw_rel), "清单里的路径不干净"))
                continue
            target = tree / rel
            try:
                info = os.lstat(str(target))
            except FileNotFoundError:
                problems.append((rel, "缺文件"))
                continue
            except OSError as error:
                problems.append((rel, "检查失败：%s" % (getattr(error, "strerror", None) or error)))
                continue
            if stat.S_ISLNK(info.st_mode):
                problems.append((rel, "是软链"))
            elif not stat.S_ISREG(info.st_mode):
                problems.append((rel, "不是普通文件"))
            elif info.st_size != expected_size:
                problems.append((rel, "大小不对（%d，清单是 %d）" % (info.st_size, expected_size)))
            elif raw_rel in checksums:
                try:
                    digest = sha256_file(target)
                except LatexError as error:
                    problems.append((rel, "读不出内容：%s" % error))
                    continue
                if digest != checksums[raw_rel]:
                    problems.append((rel, "内容 sha256 不对（%s，清单是 %s）" % (digest[:16], checksums[raw_rel][:16])))
    return problems


def cleanup_stray_pzdr(deps_dir, manifest, log=eprint):
    """清掉 texmf 树里不在清单中的 pzdr.tfm 文件 / 软链（旧临时补丁可能把 cmr10.tfm 拷到别的目录），
    返回是否删了东西。清单里的 pzdr.tfm 不动（内容不对由完整清单校验触发离线重解覆盖）。"""
    tree = deps_dir / TREE_REL
    if not tree.is_dir():
        return False
    expected = set()
    for entry in manifest["payload"]:
        for pair in entry.get("inventory", []):
            if posixpath.basename(pair[0]) == "pzdr.tfm":
                expected.add(pair[0])
    removed = False
    for current, dirnames, filenames in os.walk(str(tree), followlinks=False):
        rel_dir = os.path.relpath(current, str(tree))
        rel_dir = "." if rel_dir == "." else rel_dir.replace(os.sep, "/")
        names = list(filenames) + [name for name in dirnames if os.path.islink(os.path.join(current, name))]
        for name in names:
            if name != "pzdr.tfm":
                continue
            rel = name if rel_dir == "." else rel_dir + "/" + name
            if rel in expected:
                continue
            target = Path(current) / name
            try:
                os.unlink(str(target))
            except OSError as error:
                raise fs_error("清理残留的 pzdr.tfm", target, error)
            log("  清理不在清单里的 pzdr.tfm 副本：%s" % rel)
            removed = True
        dirnames[:] = [name for name in dirnames if not os.path.islink(os.path.join(current, name))]
    return removed


def ensure_ls_r(deps_dir, log=eprint):
    """按实际文件树核对 ls-R；被手改过（或和文件树不一致）就重新生成并覆盖。返回是否重写。"""
    expected = write_ls_r(deps_dir)
    target_path = deps_dir / TREE_REL / "ls-R"
    try:
        current = target_path.read_bytes()
    except OSError as error:
        raise fs_error("读取 ls-R", target_path, error)
    if current == expected:
        return False
    log("项目依赖目录里的 ls-R 和实际文件树不一致（被改过？），按实际文件树重新生成…")
    safe_write_bytes(deps_dir, TREE_REL + "/ls-R", expected, 0o644)
    return True


def write_ls_r(deps_dir):
    """按 kpathsea 的 ls-R 格式列出 texmf-dist 下的文件（固定排序，供 kpathsea 快速查文件）。"""
    root = deps_dir / TREE_REL
    if not root.is_dir():
        raise LatexError("texmf-dist 目录不存在：%s" % root)
    lines = ["% ls-R -- filename database for kpathsea; do not change this line."]
    directories = []
    for current, dirnames, filenames in os.walk(str(root), followlinks=False):
        dirnames[:] = sorted(name for name in dirnames if not os.path.islink(os.path.join(current, name)))
        rel = os.path.relpath(current, str(root))
        rel = "." if rel == "." else rel.replace(os.sep, "/")
        files_only = [name for name in filenames if not os.path.islink(os.path.join(current, name))]
        entries = sorted(set(dirnames) | set(files_only))
        # 不把 ls-R 自己列进去（kpathsea 不需要它，列了也没用）
        if rel == ".":
            entries = [name for name in entries if name != "ls-R"]
        directories.append((rel, entries))
    directories.sort(key=lambda item: (item[0] != ".", item[0]))
    for rel, entries in directories:
        lines.append("./%s:" % ("" if rel == "." else rel))
        lines.extend(entries)
        lines.append("")
    return ("\n".join(lines) + "\n").encode("utf-8")


def write_fonts_conf(deps_dir):
    if not FONTS_TEMPLATE_PATH.is_file():
        raise LatexError("工具目录里缺字体配置模板：%s" % FONTS_TEMPLATE_PATH)
    try:
        template = FONTS_TEMPLATE_PATH.read_text(encoding="utf-8")
    except OSError as error:
        raise fs_error("读取字体配置模板", FONTS_TEMPLATE_PATH, error)
    dist = str(deps_dir / TREE_REL)
    cache = str(deps_dir / FONT_CACHE_REL)
    text = template.replace("{{TEXMFDIST}}", dist).replace("{{FONTCONFIG_CACHE}}", cache)
    if "{{" in text or "}}" in text:
        raise LatexError("字体配置模板里有没替换的占位符")
    safe_write_bytes(deps_dir, FONTCONFIG_REL, text.encode("utf-8"), 0o644)
    ensure_dir_no_symlink(deps_dir, FONT_CACHE_REL, 0o700)


def match_rule(path, rules):
    """返回命中的第一条规则（{inner, dest}），没有命中返回 None。"""
    for rule in rules:
        subtree = rule.get("subtree")
        if not isinstance(subtree, str) or not subtree or not inside(subtree, path):
            continue
        if path == subtree:
            continue
        inner = path[len(subtree):].lstrip("/")
        if not inner:
            continue
        excluded = False
        for pattern in rule.get("exclude", []) or []:
            if glob_regex(pattern).match(inner):
                excluded = True
                break
        if excluded:
            continue
        dest = posixpath.join(rule.get("dest", ""), inner)
        return {"inner": inner, "dest": clean_rel_dest(dest)}
    return None


def unpack_payload_deb(entry, tool_dir, deps_dir, seen_dests):
    """把一个载荷 .deb 按规则安全解到 deps_dir。返回 (files, bytes, links_skipped)。"""
    name = entry["name"]
    deb_path = tool_dir / "payload" / "debs" / entry["file"]
    if not deb_path.is_file():
        raise LatexError(
            "工具目录缺少载荷 %s（%s）。安装器需要把原始 .deb 保留在 payload/debs/；"
            "请重新安装，或让主线检查 files 包的落盘" % (entry["file"], deb_path)
        )
    try:
        size = deb_path.stat().st_size
    except OSError as error:
        raise fs_error("检查载荷", deb_path, error)
    if size != entry["bytes"]:
        raise LatexError("载荷 %s 的字节数不对：%d，清单是 %d" % (entry["file"], size, entry["bytes"]))
    digest = sha256_file(deb_path)
    if digest != entry["sha256"]:
        raise LatexError("载荷 %s 的 sha256 不对：%s，清单是 %s" % (entry["file"], digest, entry["sha256"]))
    try:
        raw_deb = deb_path.read_bytes()
    except OSError as error:
        raise fs_error("读取载荷", deb_path, error)
    raw = read_ar(raw_deb, entry["file"])
    rules = entry["rules"]
    files = 0
    file_bytes = 0
    links_skipped = 0
    total_entries = 0
    try:
        archive = tarfile.open(fileobj=io.BytesIO(raw), mode="r:")
    except Exception as error:
        raise LatexError("%s 的 data.tar 打不开：%s" % (entry["file"], error))
    try:
        try:
            for member in archive:
                total_entries += 1
                if total_entries > MAX_ENTRIES_PER_DEB:
                    raise LatexError("%s 的条目太多（超过 %d）" % (entry["file"], MAX_ENTRIES_PER_DEB))
                path = clean_member_name(member.name)
                if not path or member.isdir():
                    continue
                matched = match_rule(path, rules)
                if matched is None:
                    continue
                if member.issym() or member.islnk():
                    # 和安装器的 extractDebPick 一个规矩：软链 / 硬链不落盘（需要的文件都是真文件）。
                    links_skipped += 1
                    continue
                if not member.isfile():
                    raise LatexError("%s 里有不支持的条目类型：%s（类型 %r）" % (entry["file"], path, member.type))
                if member.size > MAX_FILE_BYTES:
                    raise LatexError("%s 里 %s 太大（%d 字节）" % (entry["file"], path, member.size))
                if file_bytes + member.size > MAX_TOTAL_BYTES:
                    raise LatexError("解包总字节超过上限（%d）" % MAX_TOTAL_BYTES)
                dest = matched["dest"]
                if not dest.startswith(TREE_REL + "/"):
                    raise LatexError("解包目标不在 %s 下面：%s" % (TREE_REL, dest))
                if dest in seen_dests:
                    raise LatexError("解包目标冲突：%s（%s 和 %s）" % (dest, seen_dests[dest], name))
                seen_dests[dest] = name
                try:
                    source = archive.extractfile(member)
                except (tarfile.TarError, OSError) as error:
                    raise LatexError("%s 里读不出 %s：%s" % (entry["file"], path, error))
                if source is None:
                    raise LatexError("%s 里读不出 %s" % (entry["file"], path))
                try:
                    def copy_stream(handle):
                        copied = 0
                        while True:
                            try:
                                chunk = source.read(1024 * 1024)
                            except OSError as error:
                                raise fs_error("读取载荷里的 %s" % path, deb_path, error)
                            if not chunk:
                                break
                            if copied + len(chunk) > member.size:
                                raise LatexError("%s 里 %s 的实际内容超过声明大小" % (entry["file"], path))
                            handle.write(chunk)
                            copied += len(chunk)
                        if copied != member.size:
                            raise LatexError("%s 里 %s 的实际内容不足声明大小" % (entry["file"], path))
                        return copied

                    written = safe_write_file(deps_dir, dest, copy_stream, 0o644)
                finally:
                    source.close()
                files += 1
                file_bytes += written
        except (tarfile.TarError, EOFError) as error:
            raise LatexError("%s 的 data.tar 读坏了：%s" % (entry["file"], error))
    finally:
        archive.close()
    if files != entry["files"] or file_bytes != entry["fileBytes"]:
        raise LatexError(
            "%s 解出来的文件数 / 字节数和清单对不上：%d 个 / %d 字节，清单是 %d 个 / %d 字节（包里内容变了？）"
            % (entry["file"], files, file_bytes, entry["files"], entry["fileBytes"])
        )
    expected_links = entry.get("linksSkipped", 0)
    if links_skipped != expected_links:
        raise LatexError(
            "%s 跳过的软链数和清单对不上：%d，清单是 %d" % (entry["file"], links_skipped, expected_links)
        )
    return files, file_bytes, links_skipped


def write_marker(deps_dir, manifest, manifest_sha, totals):
    marker = {
        "schema": 1,
        "manifestSha256": manifest_sha,
        "files": totals["files"],
        "bytes": totals["bytes"],
        "tree": TREE_REL,
        "payload": [
            {
                "file": entry["file"],
                "sha256": entry["sha256"],
                "bytes": entry["bytes"],
                "files": entry["files"],
                "fileBytes": entry["fileBytes"],
            }
            for entry in manifest["payload"]
        ],
    }
    text = json.dumps(marker, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    safe_write_bytes(deps_dir, MARKER_NAME, text.encode("utf-8"), 0o600)


def ensure_deps(tool_dir=TOOL_DIR, deps_dir=None, log=eprint):
    """保证项目依赖目录里的 texmf 树是完整的；第一次（或换项目 / 清理 / 文件缺失时）离线解载荷。"""
    if deps_dir is None:
        raw = os.environ.get("ZCODE_CLI_DEPS")
        if not raw:
            raise UsageError(
                "ZCODE_CLI_DEPS 没有设置：LaTeX 必须通过统一入口（启动器）运行，不能直接拿 Python 跑这个脚本"
            )
        deps_dir = Path(raw)
    try:
        deps_dir = Path(deps_dir).resolve()
    except OSError as error:
        raise fs_error("解析项目依赖目录", deps_dir, error)
    try:
        deps_dir.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise fs_error("创建项目依赖目录", deps_dir, error)
    try:
        os.chmod(str(deps_dir), 0o700)
    except OSError:
        pass
    manifest = load_manifest()
    manifest_sha = sha256_file(MANIFEST_PATH)
    totals = manifest["totals"]
    expected_payload = [
        (entry["file"], entry["sha256"], entry["bytes"], entry["files"], entry["fileBytes"])
        for entry in manifest["payload"]
    ]
    if tree_complete(deps_dir):
        marker = marker_path(deps_dir)
        try:
            marker_text = marker.read_text(encoding="utf-8") if marker.is_file() else None
        except OSError as error:
            raise fs_error("读取解包标记", marker, error)
        saved = None
        if marker_text is not None:
            try:
                saved = json.loads(marker_text)
            except Exception:
                saved = None
        marker_ok = False
        if isinstance(saved, dict) and saved.get("schema") == 1 and saved.get("manifestSha256") == manifest_sha:
            if saved.get("files") == totals["files"] and saved.get("bytes") == totals["bytes"]:
                saved_payload = saved.get("payload")
                if isinstance(saved_payload, list):
                    got = [
                        (item.get("file"), item.get("sha256"), item.get("bytes"), item.get("files"), item.get("fileBytes"))
                        for item in saved_payload
                        if isinstance(item, dict)
                    ]
                    marker_ok = got == expected_payload
        if marker_ok:
            # 复用校验：按 deps-manifest 的完整文件清单逐项核对存在 / 类型 / 大小（只 lstat，不做 91 MB 全哈希）；
            # pzdr.tfm 另外核对 sha256（防同大小冒充）。少一个非关键宏包 / 字体、大小或内容不对，
            # 就当作缓存不完整，下面自动离线重解一次（不删其它旧数据）。
            problems = inventory_problems(deps_dir, manifest)
            if not problems:
                # 旧临时补丁可能留下不在清单里的 pzdr.tfm 副本 / 手改过的 ls-R：自动清掉并重建，不要求手动清理。
                cleanup_stray_pzdr(deps_dir, manifest, log)
                ensure_ls_r(deps_dir, log)
                # 复用已有树时也补齐可写目录（被清理过 / 少了一层也不影响；不删任何旧数据）
                ensure_dir_no_symlink(deps_dir, FONT_CACHE_REL, 0o700)
                ensure_dir_no_symlink(deps_dir, VAR_REL + "/web2c", 0o755)
                return {
                    "deps": str(deps_dir),
                    "fresh": False,
                    "files": totals["files"],
                    "bytes": totals["bytes"],
                }
            sample = "；".join("%s（%s）" % item for item in problems[:3])
            log("项目依赖目录里 %d 个文件缺失、大小或内容不对（%s%s），离线重新解包…" % (
                len(problems), sample, "…" if len(problems) > 3 else ""))
        else:
            log("项目依赖目录的完成标记和当前载荷清单对不上，离线重新解包…")
    else:
        log("首次使用本项目：把 TeX 宏包 / 字体载荷离线解到 %s …" % deps_dir)
    seen_dests = {}
    total_files = 0
    total_bytes = 0
    total_links = 0
    for entry in manifest["payload"]:
        files, file_bytes, links = unpack_payload_deb(entry, tool_dir, deps_dir, seen_dests)
        total_files += files
        total_bytes += file_bytes
        total_links += links
        log("  %s：%d 个文件 / %d 字节（跳过 %d 条软链）" % (entry["name"], files, file_bytes, links))
    if total_files != totals["files"] or total_bytes != totals["bytes"]:
        raise LatexError(
            "解包结果和清单总数对不上：%d 个 / %d 字节，清单是 %d 个 / %d 字节"
            % (total_files, total_bytes, totals["files"], totals["bytes"])
        )
    if total_links != totals.get("linksSkipped", 0):
        raise LatexError("跳过的软链总数和清单对不上：%d，清单是 %d" % (total_links, totals.get("linksSkipped", 0)))
    if not (deps_dir / TREE_REL / "tex/latex/base/latex.ltx").is_file():
        raise LatexError("解包后还是找不到 latex.ltx（texmf 树不完整）")
    ensure_dir_no_symlink(deps_dir, FONT_CACHE_REL, 0o700)
    write_fonts_conf(deps_dir)
    # 删掉旧临时补丁可能留在别的目录里的 pzdr.tfm 副本，再按真实文件树生成 ls-R（至少覆盖手改内容）。
    cleanup_stray_pzdr(deps_dir, manifest, log)
    safe_write_bytes(deps_dir, TREE_REL + "/ls-R", write_ls_r(deps_dir), 0o644)
    leftover = inventory_problems(deps_dir, manifest)
    if leftover:
        raise LatexError(
            "解包后完整文件清单仍然有 %d 项不对（例如 %s）" % (len(leftover), leftover[0][0])
        )
    write_marker(deps_dir, manifest, manifest_sha, totals)
    return {"deps": str(deps_dir), "fresh": True, "files": total_files, "bytes": total_bytes}


def tex_env(deps_dir):
    """在 os.environ.copy() 上补齐 TeX 要的变量；不动 LD_PRELOAD / LD_LIBRARY_PATH / LOCPATH / ZCODE_* 等。"""
    env = os.environ.copy()
    dist = str(deps_dir / TREE_REL)
    env["TEXMFROOT"] = str(deps_dir / TEXMF_ROOT_REL)
    env["TEXMFDIST"] = dist
    env["TEXMF"] = dist
    env["TEXMFVAR"] = str(deps_dir / VAR_REL)
    env["TEXFORMATS"] = str(deps_dir / VAR_REL / "web2c")
    env["TEXMFCNF"] = str(Path(dist) / "web2c")
    env["FONTCONFIG_FILE"] = str(deps_dir / FONTCONFIG_REL)
    env["LC_ALL"] = "C.UTF-8"
    return env


def require_elf(path, label):
    if not path.is_file():
        raise LatexError("工具目录里缺 %s（%s）" % (label, path))
    try:
        with open(path, "rb") as handle:
            magic = handle.read(4)
    except OSError as error:
        raise LatexError("读不到 %s（%s）：%s" % (label, path, error))
    if magic != b"\x7fELF":
        raise LatexError("%s 不是真 ELF（%s 的开头不是 \\x7fELF；不能是脚本或软链）" % (label, path))
    if not os.access(str(path), os.X_OK):
        raise LatexError("%s 没有可执行位（%s）" % (label, path))


def tail_lines(text, limit=LOG_TAIL_LINES, max_bytes=6000):
    lines = (text or "").rstrip("\n").splitlines()
    if len(lines) > limit:
        lines = lines[-limit:]
    joined = "\n".join(lines)
    if len(joined.encode("utf-8", "replace")) > max_bytes:
        joined = joined.encode("utf-8", "replace")[-max_bytes:].decode("utf-8", "replace")
    return joined


def read_log_tail(path, limit=LOG_TAIL_LINES):
    try:
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")
            return tail_lines(text, limit)
    except OSError:
        pass
    return ""


def run_checked(args, cwd, env, timeout, label, log_path=None):
    try:
        done = subprocess.run(
            args,
            cwd=str(cwd),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            close_fds=True,
            shell=False,
        )
    except subprocess.TimeoutExpired:
        raise LatexError("%s 超时（%d 秒）；可以在命令里用 --outdir 或简化文档后再试" % (label, timeout))
    except OSError as error:
        raise LatexError("%s 起不来：%s" % (label, error))
    output = done.stdout.decode("utf-8", "replace") + "\n" + done.stderr.decode("utf-8", "replace")
    if done.returncode != 0:
        detail = read_log_tail(log_path) if log_path else ""
        if not detail:
            detail = tail_lines(output)
        message = "%s 失败（退出码 %d）" % (label, done.returncode)
        if detail:
            message += "：\n" + detail
        raise LatexError(message)
    return done


def ensure_fmt(deps_dir, log=eprint):
    """第一次编译时生成 xelatex.fmt 到项目依赖目录；已有就跳过。"""
    fmt_path = deps_dir / VAR_REL / "web2c" / "xelatex.fmt"
    try:
        if fmt_path.is_file() and fmt_path.stat().st_size > 0:
            return False
    except OSError as error:
        raise fs_error("检查 xelatex.fmt", fmt_path, error)
    require_elf(XELATEX, "xelatex")
    ini = deps_dir / TREE_REL / "tex/generic/tex-ini-files/xelatex.ini"
    if not ini.is_file():
        raise LatexError("找不到 xelatex.ini：%s（项目依赖目录不完整？）" % ini)
    web2c_dir = deps_dir / VAR_REL / "web2c"
    try:
        web2c_dir.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise fs_error("创建格式目录", web2c_dir, error)
    try:
        temp_dir = tempfile.mkdtemp(prefix=".fmt-", dir=str(deps_dir / VAR_REL))
    except OSError as error:
        raise fs_error("创建格式临时目录", deps_dir / VAR_REL, error)
    try:
        log("首次编译：生成 xelatex.fmt（到项目依赖目录）…")
        args = [
            str(XELATEX),
            "-ini",
            "-jobname=xelatex",
            "-progname=xelatex",
            "-etex",
            "-output-directory=%s" % temp_dir,
            str(ini),
        ]
        env = tex_env(deps_dir)
        run_checked(args, deps_dir, env, FMT_TIMEOUT_SECONDS, "生成 xelatex.fmt", Path(temp_dir) / "xelatex.log")
        produced = Path(temp_dir) / "xelatex.fmt"
        if not produced.is_file() or produced.stat().st_size == 0:
            detail = read_log_tail(Path(temp_dir) / "xelatex.log") or "没有生成 xelatex.fmt"
            raise LatexError("生成 xelatex.fmt 失败：\n" + detail)
        try:
            os.replace(str(produced), str(fmt_path))
        except OSError as error:
            raise fs_error("写入 xelatex.fmt", fmt_path, error)
        log("xelatex.fmt 已生成（%d 字节）" % fmt_path.stat().st_size)
        return True
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def workspace_root():
    raw = os.environ.get("ZCODE_PROJECT_DIR")
    try:
        root = Path(raw).resolve() if raw else Path.cwd().resolve()
    except OSError as error:
        raise UsageError("工作区路径解析不了：%s" % (getattr(error, "strerror", None) or error))
    if not root.is_dir():
        raise UsageError("当前工作区不存在：%s" % root)
    return root


def inside_workspace(workspace, path, label):
    try:
        path.relative_to(workspace)
    except ValueError:
        raise UsageError("%s 必须在当前工作区里（%s）：%s" % (label, workspace, path))
    return path


def resolve_workspace_path(workspace, value, label, base=None):
    path = Path(value)
    try:
        resolved = path.resolve() if path.is_absolute() else ((base or workspace) / path).resolve()
    except OSError as error:
        raise UsageError("%s 解析不了（%s）：%s" % (label, value, getattr(error, "strerror", None) or error))
    return inside_workspace(workspace, resolved, label)


def compile_document(args):
    workspace = workspace_root()
    try:
        invocation_cwd = Path.cwd().resolve()
    except OSError as error:
        raise UsageError("当前目录解析不了：%s" % (getattr(error, "strerror", None) or error))

    raw_input = Path(args.file)
    try:
        if raw_input.is_absolute():
            tex_abs = raw_input.resolve()
        else:
            candidate = (invocation_cwd / raw_input).resolve()
            if candidate.exists():
                tex_abs = candidate
            else:
                tex_abs = (workspace / raw_input).resolve()
    except OSError as error:
        raise UsageError("输入路径解析不了（%s）：%s" % (args.file, getattr(error, "strerror", None) or error))
    inside_workspace(workspace, tex_abs, "输入的 .tex")
    if not tex_abs.is_file():
        raise UsageError("找不到输入的 .tex：%s" % tex_abs)
    jobname = tex_abs.stem
    if not jobname or jobname in (".", "..") or jobname.startswith("-") or any(ord(ch) < 0x20 for ch in jobname) or "/" in jobname:
        raise UsageError("输入文件名不合规矩（不能以 - 开头、不能有控制字符）：%s" % tex_abs.name)
    if any(ch in jobname for ch in " \t\r\n"):
        raise UsageError("输入文件名里不要有空白：%s" % tex_abs.name)

    outdir = resolve_workspace_path(workspace, args.outdir, "输出目录")
    try:
        outdir.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise fs_error("创建输出目录", outdir, error)
    try:
        outdir = outdir.resolve()
    except OSError as error:
        raise fs_error("解析输出目录", outdir, error)
    inside_workspace(workspace, outdir, "输出目录")
    if not outdir.is_dir():
        raise UsageError("输出目录不是目录：%s" % outdir)
    out_rel = outdir.relative_to(workspace)

    target_pdf = None
    if args.output:
        target_pdf = resolve_workspace_path(workspace, args.output, "输出 PDF")
        if target_pdf.suffix.lower() != ".pdf":
            target_pdf = target_pdf.with_suffix(".pdf")
        inside_workspace(workspace, target_pdf, "输出 PDF")

    prepared = ensure_deps()
    deps_dir = Path(prepared["deps"])
    ensure_fmt(deps_dir)
    require_elf(XELATEX, "xelatex")
    require_elf(XDVIPDFMX, "xdvipdfmx")

    env = tex_env(deps_dir)
    tex_rel = tex_abs.relative_to(workspace).as_posix()
    base_args = [
        str(XELATEX),
        "-fmt=xelatex",
        "-progname=xelatex",
        "-no-shell-escape",
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-no-pdf",
        "-jobname=%s" % jobname,
    ]
    if str(out_rel) != ".":
        base_args.append("-output-directory=%s" % out_rel.as_posix())
    base_args.append(tex_rel)
    log_path = outdir / ("%s.log" % jobname)
    passes = args.passes if args.passes in (1, 2) else 0
    performed = 0
    while True:
        performed += 1
        run_checked(base_args, workspace, env, COMPILE_TIMEOUT_SECONDS, "xelatex", log_path)
        if performed >= 2:
            break
        if passes == 1:
            break
        if passes == 2:
            continue
        # 自动：日志里提示需要再跑一遍才跑第二遍
        try:
            log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.is_file() else ""
        except OSError:
            log_text = ""
        if not re.search(r"Rerun to get|Label\(s\) may have changed|There were undefined references", log_text):
            break

    xdv = outdir / ("%s.xdv" % jobname)
    if not xdv.is_file() or xdv.stat().st_size == 0:
        raise LatexError("xelatex 没有写出 %s" % xdv)
    pdf_in_out = outdir / ("%s.pdf" % jobname)
    args_pdf = [
        str(XDVIPDFMX),
        "-q",
        "-o",
        "%s.pdf" % jobname,
        "%s.xdv" % jobname,
    ]
    done = run_checked(
        args_pdf,
        outdir,
        env,
        PDF_TIMEOUT_SECONDS,
        "xdvipdfmx",
        None,
    )
    if not pdf_in_out.is_file() or pdf_in_out.stat().st_size == 0:
        raise LatexError("xdvipdfmx 没有写出 %s：%s" % (pdf_in_out, tail_lines(done.stdout.decode("utf-8", "replace") + "\n" + done.stderr.decode("utf-8", "replace"))))
    final_pdf = pdf_in_out
    if target_pdf is not None and target_pdf.resolve() != pdf_in_out.resolve():
        try:
            target_pdf.parent.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise fs_error("创建输出 PDF 目录", target_pdf.parent, error)

        def copy_pdf(handle):
            try:
                with open(str(pdf_in_out), "rb") as source:
                    copied = 0
                    while True:
                        chunk = source.read(1024 * 1024)
                        if not chunk:
                            break
                        handle.write(chunk)
                        copied += len(chunk)
                    return copied
            except OSError as error:
                raise fs_error("复制 PDF", target_pdf, error)

        safe_write_file(workspace, target_pdf.relative_to(workspace).as_posix(), copy_pdf, 0o644)
        final_pdf = target_pdf
    try:
        final_size = final_pdf.stat().st_size
    except OSError as error:
        raise fs_error("检查输出 PDF", final_pdf, error)
    print("生成：%s（%d 字节）" % (final_pdf.relative_to(workspace).as_posix(), final_size), flush=True)
    return 0


def which_command(args):
    prepared = ensure_deps()
    deps_dir = Path(prepared["deps"])
    require_elf(KPSEWHICH, "kpsewhich")
    env = tex_env(deps_dir)
    try:
        done = subprocess.run(
            [str(KPSEWHICH), *args.names],
            cwd=str(workspace_root()),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
            close_fds=True,
            shell=False,
        )
    except subprocess.TimeoutExpired:
        raise LatexError("kpsewhich 超时")
    except OSError as error:
        raise LatexError("kpsewhich 起不来：%s" % error)
    sys.stdout.buffer.write(done.stdout)
    sys.stdout.buffer.flush()
    sys.stderr.buffer.write(done.stderr)
    sys.stderr.buffer.flush()
    return done.returncode


def prepare_command(args):
    prepared = ensure_deps()
    print(
        "TeX 树：%s（%d 个文件，%d 字节；%s）"
        % (
            prepared["deps"],
            prepared["files"],
            prepared["bytes"],
            "这次新解包" if prepared["fresh"] else "已存在，复用",
        ),
        flush=True,
    )
    return 0


def build_parser():
    parser = argparse.ArgumentParser(
        prog="latex",
        description="外置 LaTeX（XeLaTeX + ctex，Debian 11 / TeX Live 2020）：编译工作区里的 .tex 成 PDF。",
    )
    parser.add_argument("--version", action="store_true", help="显示版本信息")
    sub = parser.add_subparsers(dest="command")

    build = sub.add_parser("build", help="编译一个 .tex 成 PDF（默认命令）")
    build.add_argument("file", help="工作区里的 .tex 文件（相对路径按当前目录，或工作区根）")
    build.add_argument("-o", "--output", help="输出 PDF 路径（默认与 .tex 同 jobname，放在输出目录里）")
    build.add_argument("--outdir", default=".zcode/artifacts/latex", help="中间 / 输出目录（工作区内，默认 .zcode/artifacts/latex）")
    build.add_argument("--passes", type=int, choices=(1, 2), default=0, help="xelatex 编译遍数：1 / 2，默认自动（看日志要不要第二遍）")

    which = sub.add_parser("which", help="用 kpsewhich 查宏包 / 字体文件在哪里（排错用）")
    which.add_argument("names", nargs="+", help="要找的文件名，例如 ctex.sty")

    sub.add_parser("prepare", help="只把载荷离线解到项目依赖目录（编译时会自动做，一般不用手动跑）")
    return parser


def main(argv=None):
    raw = list(sys.argv[1:] if argv is None else argv)
    parser = build_parser()
    if not raw:
        parser.print_help()
        return 0
    # 允许省略 `build`：latex report.tex 等价于 latex build report.tex
    if raw[0] not in ("build", "which", "prepare", "-h", "--help", "--version"):
        raw = ["build"] + raw
    args = parser.parse_args(raw)
    if args.version:
        print("LaTeX（外置）TeX Live 2020 / Debian 11（xelatex + xdvipdfmx，借外置 Python 运行）")
        return 0
    if args.command is None:
        parser.print_help()
        return 0
    try:
        if args.command == "build":
            return compile_document(args)
        if args.command == "which":
            return which_command(args)
        if args.command == "prepare":
            return prepare_command(args)
        raise UsageError("不认识的命令：%s" % args.command)
    except UsageError as error:
        eprint("错误：%s" % error)
        return 2
    except LatexError as error:
        eprint("错误：%s" % error)
        return 1
    except OSError as error:
        eprint("错误：%s" % describe_os_error(error))
        return 1
    except KeyboardInterrupt:
        eprint("已取消")
        return 130


if __name__ == "__main__":
    sys.exit(main())
