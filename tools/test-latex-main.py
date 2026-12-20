#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""纯本机测试 engine/cli/latex-support/bin/latex_main.py（不联网、不跑 arm64 程序、不改仓库）。

  python3 -I -B tools/test-latex-main.py
"""
import ast
import hashlib
import importlib.util
import io
import json
import lzma
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "engine" / "cli" / "latex-support" / "bin" / "latex_main.py"
BUILDER = ROOT / "tools" / "build-latex-packages.py"
MANIFEST = ROOT / "engine" / "cli" / "latex-support" / "share" / "latex" / "deps-manifest.json"

spec = importlib.util.spec_from_file_location("latex_main_under_test", str(SCRIPT))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

passed = 0


def test(name, body):
    global passed
    try:
        body()
        passed += 1
    except Exception as error:  # noqa: BLE001
        print("失败：%s\n%s: %s" % (name, type(error).__name__, error), file=sys.stderr)
        raise SystemExit(1)


def expect_error(body, needle=""):
    try:
        body()
    except mod.LatexError as error:
        if needle and needle not in str(error):
            raise AssertionError("错误信息里没有 %r：%s" % (needle, error))
        return
    raise AssertionError("本来应当报 LatexError")


def make_ar(members):
    parts = [b"!<arch>\n"]
    for name, data in members:
        header = bytearray(b" " * 60)
        header[0:len(name)] = name.encode("ascii")
        header[16:28] = b"1700000000  "
        header[28:34] = b"0     "
        header[34:40] = b"0     "
        header[40:48] = b"100644  "
        header[48:58] = ("%-10d" % len(data)).encode("ascii")
        header[58:60] = b"`\n"
        parts.append(bytes(header))
        parts.append(data)
        if len(data) % 2 == 1:
            parts.append(b"\n")
    return b"".join(parts)


def make_tar(entries):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        for item in entries:
            info = tarfile.TarInfo(item["name"])
            kind = item.get("kind", "file")
            data = item.get("data", b"")
            if kind == "file":
                info.size = len(data)
                info.mode = 0o644
                archive.addfile(info, io.BytesIO(data))
            elif kind == "dir":
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                archive.addfile(info)
            elif kind == "symlink":
                info.type = tarfile.SYMTYPE
                info.linkname = item["link"]
                archive.addfile(info)
            elif kind == "hardlink":
                info.type = tarfile.LNKTYPE
                info.linkname = item["link"]
                archive.addfile(info)
            elif kind == "chr":
                info.type = tarfile.CHRTYPE
                info.devmajor, info.devminor = 1, 3
                archive.addfile(info)
            else:
                raise AssertionError("bad kind")
    return buffer.getvalue()


def make_deb(tar_entries):
    raw = make_tar(tar_entries)
    body = lzma.compress(raw)
    return make_ar([("debian-binary", b"2.0\n"), ("control.tar.xz", b""), ("data.tar.xz", body)])


def main():
    test("两个 Python 文件语法可解析（不改 .pyc）", lambda: (
        ast.parse(SCRIPT.read_text(encoding="utf-8")),
        ast.parse(BUILDER.read_text(encoding="utf-8")),
    ))

    def check_glob():
        match = lambda pattern, text: bool(mod.glob_regex(pattern).match(text))
        assert match("doc/**", "doc/a") and match("doc/**", "doc/a/b")
        assert not match("doc/**", "docs/a")
        assert match("scripts/**", "scripts/x/y.pl")
        assert match("*.log", "a.log") and not match("*.log", "dir/a.log")
        assert match("a?.sty", "ab.sty") and not match("a?.sty", "abc.sty")
        assert mod.inside("a/b", "a/b") and mod.inside("a/b", "a/b/c") and not mod.inside("a/b", "a/bc")

    test("glob 和 inside 的语义", check_glob)

    def check_member_name():
        assert mod.clean_member_name("./usr//share/x") == "usr/share/x"
        assert mod.clean_member_name("usr/share/texlive/texmf-dist/a") == "usr/share/texlive/texmf-dist/a"
        for bad in ("/etc/passwd", "../x", "a/../../b", "C:/x", "a\\b", "a\0b"):
            expect_error(lambda bad=bad: mod.clean_member_name(bad))

    test("归档路径名拒绝绝对路径 / .. / 反斜杠 / 空字节", check_member_name)

    def check_clean_dest():
        assert mod.clean_rel_dest("share/texlive/texmf-dist/a") == "share/texlive/texmf-dist/a"
        for bad in ("/abs", "../escape", "a/../b", "a//b", "a/./b", "a\\b", ""):
            expect_error(lambda bad=bad: mod.clean_rel_dest(bad))

    test("解包目标路径必须是干净的相对路径", check_clean_dest)

    def check_read_ar():
        deb = make_deb([{"name": "./usr/share/a.txt", "data": b"hello"}])
        raw = mod.read_ar(deb, "x.deb")
        assert raw.startswith(b"usr/") is False and b"hello" in raw
        expect_error(lambda: mod.read_ar(b"not-ar", "x.deb"), "不是 ar")
        expect_error(lambda: mod.read_ar(make_ar([("control.tar.xz", b"")]), "x.deb"), "没有 data.tar")
        expect_error(lambda: mod.read_ar(make_ar([("data.tar.zst", b"xxxx")]), "x.deb"), "不认识的压缩")
        bad = bytearray(deb)
        bad[8 + 58:8 + 60] = b"XX"
        expect_error(lambda: mod.read_ar(bytes(bad), "x.deb"), "ar 头坏了")

    test("ar 解析：正常、非 ar、缺 data.tar、不认识的压缩、坏头", check_read_ar)

    def check_unpack_unit():
        with tempfile.TemporaryDirectory(prefix="latex-main-test-") as tmp:
            tmp = Path(tmp)
            tool = tmp / "tool"
            deps = tmp / "deps"
            (tool / "payload" / "debs").mkdir(parents=True)
            deps.mkdir()
            deb = make_deb(
                [
                    {"name": "./", "kind": "dir"},
                    {"name": "./usr", "kind": "dir"},
                    {"name": "./usr/share/texlive/texmf-dist", "kind": "dir"},
                    {"name": "./usr/share/texlive/texmf-dist/keep.sty", "data": b"ok"},
                    {"name": "./usr/share/texlive/texmf-dist/escape.tmp", "data": b"no"},
                    {"name": "./usr/share/texlive/texmf-dist/link.sty", "kind": "symlink", "link": "/etc/passwd"},
                    {"name": "./scripts/run.pl", "data": b"no"},
                ]
            )
            (tool / "payload" / "debs" / "x.deb").write_bytes(deb)
            entry = {
                "name": "x",
                "file": "x.deb",
                "bytes": len(deb),
                "sha256": hashlib.sha256(deb).hexdigest(),
                "rules": [
                    {
                        "subtree": "usr/share/texlive/texmf-dist",
                        "dest": mod.TREE_REL,
                        "exclude": ["*.tmp", "scripts/**"],
                    }
                ],
                "files": 1,
                "fileBytes": 2,
                "linksSkipped": 1,
            }
            files, file_bytes, links = mod.unpack_payload_deb(entry, tool, deps, {})
            assert (files, file_bytes, links) == (1, 2, 1)
            assert (deps / mod.TREE_REL / "keep.sty").read_bytes() == b"ok"
            assert not (deps / mod.TREE_REL / "escape.tmp").exists()
            assert not (deps / mod.TREE_REL / "link.sty").exists()
            assert not (deps / "scripts").exists()
            bad_entry = dict(entry, files=2)
            expect_error(lambda: mod.unpack_payload_deb(bad_entry, tool, deps, {}), "对不上")

    test("安全解包：白名单、排除、跳过软链、不落设备节点、数量核对", check_unpack_unit)

    def check_unpack_rejects():
        with tempfile.TemporaryDirectory(prefix="latex-main-test-") as tmp:
            tmp = Path(tmp)
            tool = tmp / "tool"
            deps = tmp / "deps"
            (tool / "payload" / "debs").mkdir(parents=True)
            for name, entries in [
                ("dotdot.deb", [{"name": "../evil", "data": b"x"}]),
                ("abs.deb", [{"name": "/evil", "data": b"x"}]),
                ("chr.deb", [{"name": "./usr/share/texlive/texmf-dist/dev", "kind": "chr"}]),
            ]:
                deb = make_deb(entries)
                (tool / "payload" / "debs" / name).write_bytes(deb)
                entry = {
                    "name": name,
                    "file": name,
                    "bytes": len(deb),
                    "sha256": hashlib.sha256(deb).hexdigest(),
                    "rules": [{"subtree": "usr/share/texlive/texmf-dist", "dest": mod.TREE_REL}],
                    "files": 0,
                    "fileBytes": 0,
                    "linksSkipped": 0,
                }
                expect_error(lambda entry=entry: mod.unpack_payload_deb(entry, tool, deps, {}))
            # 载荷缺失 / 被改：报错
            entry = {
                "name": "missing",
                "file": "missing.deb",
                "bytes": 1,
                "sha256": "0" * 64,
                "rules": [{"subtree": "usr/share/texlive/texmf-dist", "dest": mod.TREE_REL}],
                "files": 0,
                "fileBytes": 0,
                "linksSkipped": 0,
            }
            expect_error(lambda: mod.unpack_payload_deb(entry, tool, deps, {}), "缺少载荷")

    test("恶意 tar（.. / 绝对路径 / 设备节点）与缺载荷都被拒绝", check_unpack_rejects)

    def check_fonts_lsr_env():
        with tempfile.TemporaryDirectory(prefix="latex-main-test-") as tmp:
            deps = Path(tmp) / "deps"
            deps.mkdir()
            mod.write_fonts_conf(deps)
            text = (deps / mod.FONTCONFIG_REL).read_text(encoding="utf-8")
            assert "{{" not in text and "}}" not in text
            assert str(deps / mod.TREE_REL / "fonts/opentype") in text
            assert str(deps / mod.FONT_CACHE_REL) in text
            assert (deps / mod.FONT_CACHE_REL).is_dir()
            # ls-R
            (deps / mod.TREE_REL / "sub").mkdir(parents=True)
            (deps / mod.TREE_REL / "a.sty").write_text("a")
            (deps / mod.TREE_REL / "sub/b.sty").write_text("b")
            (deps / mod.TREE_REL / "sub/link").symlink_to("b.sty")
            lsr = mod.write_ls_r(deps).decode("utf-8")
            lines = lsr.splitlines()
            assert lines[0] == "% ls-R -- filename database for kpathsea; do not change this line."
            assert "./:" in lines and "a.sty" in lines and "sub" in lines
            assert "./sub:" in lines and "b.sty" in lines and "link" not in lines
            assert lines.index("./:") < lines.index("./sub:")
            # env：保留既有变量，只补 TeX 相关
            old = {key: os.environ.get(key) for key in ("TEXMF", "TEXMFDIST", "TEXMFROOT", "TEXMFVAR", "TEXFORMATS", "TEXMFCNF", "FONTCONFIG_FILE", "LC_ALL", "LD_PRELOAD", "ZCODE_TEST_SENTINEL", "HTTP_PROXY")}
            try:
                os.environ["LD_PRELOAD"] = "/x/libzcguard31.so:/x/libzcshim.so"
                os.environ["ZCODE_TEST_SENTINEL"] = "keep-me"
                os.environ["HTTP_PROXY"] = "http://127.0.0.1:9"
                env = mod.tex_env(deps)
                assert env["LD_PRELOAD"] == "/x/libzcguard31.so:/x/libzcshim.so"
                assert env["ZCODE_TEST_SENTINEL"] == "keep-me"
                assert env["HTTP_PROXY"] == "http://127.0.0.1:9"
                assert env["TEXMFROOT"] == str(deps / "share/texlive")
                assert env["TEXMFDIST"] == str(deps / "share/texlive/texmf-dist")
                assert env["TEXMF"] == env["TEXMFDIST"]
                assert env["TEXMFVAR"] == str(deps / "var/texmf")
                assert env["TEXFORMATS"] == str(deps / "var/texmf/web2c")
                assert env["TEXMFCNF"] == str(deps / "share/texlive/texmf-dist/web2c")
                assert env["FONTCONFIG_FILE"] == str(deps / "etc/fonts/fonts.conf")
                assert env["LC_ALL"] == "C.UTF-8"
            finally:
                for key, value in old.items():
                    if value is None:
                        os.environ.pop(key, None)
                    else:
                        os.environ[key] = value

    test("字体配置模板、ls-R 格式、tex_env 不丢原有环境", check_fonts_lsr_env)

    def check_checksum_inventory():
        with tempfile.TemporaryDirectory(prefix="latex-main-checksum-") as tmp:
            deps = Path(tmp) / "deps"
            rel = "fonts/tfm/adobe/zapfding/pzdr.tfm"
            target = deps / mod.TREE_REL / rel
            target.parent.mkdir(parents=True)
            real = b"real-pzdr-content"
            target.write_bytes(real)
            manifest = {
                "payload": [
                    {
                        "inventory": [[rel, len(real)]],
                        "checksums": [[rel, hashlib.sha256(real).hexdigest()]],
                    }
                ]
            }
            assert mod.inventory_problems(deps, manifest) == []
            # 大小一样、内容不一样：只核 lstat 大小会漏掉，必须靠 checksums 抓出来
            target.write_bytes(b"fake" + real[4:])
            problems = mod.inventory_problems(deps, manifest)
            assert len(problems) == 1 and "sha256" in problems[0][1] and "内容" in problems[0][1], problems
            # 大小不对仍先报大小
            target.write_bytes(real + b"x")
            problems = mod.inventory_problems(deps, manifest)
            assert len(problems) == 1 and "大小不对" in problems[0][1], problems

    test("完整清单的 checksums：同大小冒充 pzdr.tfm 也能识别", check_checksum_inventory)

    def check_stray_cleanup_and_lsr():
        with tempfile.TemporaryDirectory(prefix="latex-main-stray-") as tmp:
            deps = Path(tmp) / "deps"
            canonical = deps / mod.TREE_REL / "fonts/tfm/adobe/zapfding/pzdr.tfm"
            canonical.parent.mkdir(parents=True)
            canonical.write_bytes(b"real")
            stray = deps / mod.TREE_REL / "fonts/tfm/public/cm/pzdr.tfm"
            stray.parent.mkdir(parents=True)
            stray.write_bytes(b"fake")
            (deps / mod.TREE_REL / "keep-old.txt").write_bytes(b"old")
            manifest = {"payload": [{"inventory": [["fonts/tfm/adobe/zapfding/pzdr.tfm", 4]]}]}
            logs = []
            assert mod.cleanup_stray_pzdr(deps, manifest, logs.append) is True
            assert canonical.is_file() and not stray.exists()
            assert (deps / mod.TREE_REL / "keep-old.txt").read_bytes() == b"old"
            assert logs and "pzdr.tfm" in logs[0]
            assert mod.cleanup_stray_pzdr(deps, manifest, logs.append) is False
            # ls-R 被手改：按实际文件树重新生成，且第二次不再重写
            (deps / mod.TREE_REL / "sub").mkdir(parents=True)
            (deps / mod.TREE_REL / "sub/a.sty").write_text("a")
            expected = mod.write_ls_r(deps)
            lsr = deps / mod.TREE_REL / "ls-R"
            lsr.write_text("hand edited\n./:\npzdr.tfm\n", encoding="utf-8")
            logs = []
            assert mod.ensure_ls_r(deps, logs.append) is True
            assert lsr.read_bytes() == expected
            assert "hand edited" not in lsr.read_text(encoding="utf-8")
            assert logs and "ls-R" in logs[0]
            assert mod.ensure_ls_r(deps, logs.append) is False

    test("残留的冒充 pzdr.tfm 副本会清掉、手改 ls-R 会按文件树重生成", check_stray_cleanup_and_lsr)

    def check_elf_and_cli():
        with tempfile.TemporaryDirectory(prefix="latex-main-test-") as tmp:
            path = Path(tmp) / "fake"
            path.write_bytes(b"#!/bin/sh\n")
            expect_error(lambda: mod.require_elf(path, "fake"), "不是真 ELF")
            path.write_bytes(b"\x7fELF" + b"\0" * 60)
            os.chmod(str(path), 0o755)
            mod.require_elf(path, "fake")
            os.chmod(str(path), 0o644)
            expect_error(lambda: mod.require_elf(path, "fake"), "没有可执行位")
        assert mod.main(["--version"]) == 0
        parser = mod.build_parser()
        parsed = parser.parse_args(["build", "a.tex"])
        assert parsed.file == "a.tex" and parsed.outdir == ".zcode/artifacts/latex" and parsed.passes == 0
        parsed = parser.parse_args(["build", "a.tex", "-o", "out/a.pdf", "--outdir", "build", "--passes", "2"])
        assert parsed.output == "out/a.pdf" and parsed.outdir == "build" and parsed.passes == 2
        workspace = Path(tempfile.gettempdir()).resolve()
        expect_error(lambda: mod.resolve_workspace_path(workspace, "../escape", "x"))

    test("ELF 检查、--version、参数解析、工作区越界拒绝", check_elf_and_cli)

    def check_real_payload():
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
        cache_root = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser() / "latex-bullseye"
        missing = [entry["file"] for entry in manifest["payload"] if not (cache_root / entry["file"]).is_file()]
        if missing:
            print("  （本机缓存里没有全部 8 个载荷 .deb，跳过真实解包测试：缺 %d 个）" % len(missing))
            return
        with tempfile.TemporaryDirectory(prefix="latex-main-real-") as tmp:
            tmp = Path(tmp)
            tool = tmp / "tool"
            deps = tmp / "deps"
            (tool / "payload" / "debs").mkdir(parents=True)
            for entry in manifest["payload"]:
                os.symlink(str(cache_root / entry["file"]), str(tool / "payload" / "debs" / entry["file"]))
            prepared = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=lambda *_: None)
            assert prepared["fresh"] is True
            assert prepared["files"] == manifest["totals"]["files"]
            assert prepared["bytes"] == manifest["totals"]["bytes"]
            assert (deps / mod.MARKER_NAME).is_file()
            assert (deps / mod.FONTCONFIG_REL).is_file()
            lsr = (deps / mod.TREE_REL / "ls-R").read_text(encoding="utf-8")
            assert "ctexart.cls" in lsr and "FandolSong-Regular.otf" in lsr and "latinmodern-math.otf" in lsr
            pzdr_rel = "fonts/tfm/adobe/zapfding/pzdr.tfm"
            pzdr_path = deps / mod.TREE_REL / pzdr_rel
            pzdr_entry = next(entry for entry in manifest["payload"] if entry["name"] == "texlive-fonts-recommended")
            pzdr_expected_sha = dict(pzdr_entry["checksums"])[pzdr_rel]
            assert pzdr_expected_sha == "6b4254217851e285d1d5c6dfe677284396eeffc59f709ad775404b76dc99d513"
            assert pzdr_path.stat().st_size == 1528
            assert hashlib.sha256(pzdr_path.read_bytes()).hexdigest() == pzdr_expected_sha
            assert "./fonts/tfm/adobe/zapfding:" in lsr
            assert "pzdr.tfm" in lsr
            for rel in (
                "tex/latex/ctex/ctexart.cls",
                "tex/xelatex/xecjk/xeCJK.sty",
                "tex/latex/booktabs/booktabs.sty",
                "tex/latex/listings/listings.sty",
                "fonts/opentype/public/fandol/FandolSong-Regular.otf",
                "fonts/opentype/public/lm/lmroman10-regular.otf",
                "fonts/opentype/public/lm-math/latinmodern-math.otf",
                "fonts/tfm/adobe/zapfding/pzdr.tfm",
                "web2c/texmf.cnf",
                "dvipdfmx/dvipdfmx.cfg",
            ):
                assert (deps / mod.TREE_REL / rel).is_file(), rel
            symlinks = [str(p) for p in deps.rglob("*") if p.is_symlink()]
            assert not symlinks, "解出来的树里不该有软链"
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=lambda *_: None)
            assert again["fresh"] is False
            # 标记坏了：不删旧数据，重新解一遍；多放一个旧文件，确认不被删
            (deps / mod.TREE_REL / "keep-old.txt").write_text("old", encoding="utf-8")
            # 删掉一个非关键宏包（tree_complete 的关键文件都还在）+ 截断一个非关键字体 + 留一个旧文件：
            # 复用校验按完整文件清单（存在 / 大小）发现，自动离线重解一次恢复；旧文件不删。
            booktabs = deps / mod.TREE_REL / "tex/latex/booktabs/booktabs.sty"
            font = deps / mod.TREE_REL / "fonts/opentype/public/lm/lmroman7-italic.otf"
            assert booktabs.is_file() and font.is_file()
            booktabs.unlink()
            font.write_bytes(font.read_bytes()[:10])
            assert mod.tree_complete(deps) is True, "删的应当是非关键文件（关键文件检查看不出来）"
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=lambda *_: None)
            assert again["fresh"] is True, "完整文件清单发现缺文件 / 大小不对后应当自动重解"
            assert booktabs.is_file() and booktabs.stat().st_size > 0
            assert font.stat().st_size > 100000
            assert (deps / mod.TREE_REL / "keep-old.txt").read_text(encoding="utf-8") == "old"
            assert mod.inventory_problems(deps, manifest) == []
            # 标记丢了也重解
            (deps / mod.MARKER_NAME).unlink()
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=lambda *_: None)
            assert again["fresh"] is True
            assert (deps / mod.TREE_REL / "keep-old.txt").read_text(encoding="utf-8") == "old"
            # pad 旧临时补丁兼容：旧标记 + 用 cmr10.tfm 冒充 pzdr + 手改 ls-R + 别的目录留着冒充副本。
            # 不需要手动清理：自动离线重解真实载荷、覆盖真实 pzdr.tfm、清掉冒充副本、重生成 ls-R。
            real_pzdr = pzdr_path.read_bytes()
            assert hashlib.sha256(real_pzdr).hexdigest() == pzdr_expected_sha
            cmr10 = deps / mod.TREE_REL / "fonts/tfm/public/cm/cmr10.tfm"
            assert cmr10.is_file()
            cmr10_bytes = cmr10.read_bytes()
            pzdr_path.write_bytes(cmr10_bytes)
            stray_pzdr = deps / mod.TREE_REL / "fonts/tfm/public/cm/pzdr.tfm"
            stray_pzdr.write_bytes(cmr10_bytes)
            lsr_path = deps / mod.TREE_REL / "ls-R"
            hand_edited = lsr_path.read_text(encoding="utf-8").replace("pzdr.tfm\n", "")
            hand_edited += "\n./fonts/tfm/public/cm:\npzdr.tfm\n"
            lsr_path.write_text(hand_edited, encoding="utf-8")
            old_marker = {
                "schema": 1,
                "manifestSha256": "0" * 64,
                "files": 6240,
                "bytes": 90838488,
                "tree": mod.TREE_REL,
                "payload": [
                    {key: entry[key] for key in ("file", "sha256", "bytes", "files", "fileBytes")}
                    for entry in manifest["payload"][:7]
                ],
            }
            (deps / mod.MARKER_NAME).write_text(json.dumps(old_marker, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            logs = []
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=logs.append)
            assert again["fresh"] is True, "旧标记 / 旧补丁应当自动触发离线重解"
            assert hashlib.sha256(pzdr_path.read_bytes()).hexdigest() == pzdr_expected_sha, "pzdr.tfm 必须恢复成真实载荷内容"
            assert pzdr_path.read_bytes() == real_pzdr
            assert not stray_pzdr.exists(), "不在清单里的 pzdr.tfm 冒充副本应当被清掉"
            assert lsr_path.read_bytes() == mod.write_ls_r(deps), "手改的 ls-R 应当按真实文件树重生成"
            assert "hand" not in lsr_path.read_text(encoding="utf-8") and "pzdr.tfm" in lsr_path.read_text(encoding="utf-8")
            assert (deps / mod.TREE_REL / "keep-old.txt").read_text(encoding="utf-8") == "old"
            assert mod.inventory_problems(deps, manifest) == []
            # 新标记有效时，同大小的假 pzdr.tfm 也靠 checksums 抓出来；手改 ls-R 一起恢复
            fake_same_size = bytes([real_pzdr[0] ^ 0xFF]) + real_pzdr[1:]
            assert len(fake_same_size) == pzdr_path.stat().st_size
            pzdr_path.write_bytes(fake_same_size)
            lsr_path.write_text("hand edited\n", encoding="utf-8")
            assert mod.tree_complete(deps) is True
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=lambda *_: None)
            assert again["fresh"] is True, "同大小但内容不对的 pzdr.tfm 也应当触发离线重解"
            assert pzdr_path.read_bytes() == real_pzdr
            assert lsr_path.read_bytes() == mod.write_ls_r(deps)
            # 仅手改 ls-R、文件树本身完好：不重解，只按实际文件树重写 ls-R
            lsr_path.write_text("hand edited\n", encoding="utf-8")
            logs = []
            again = mod.ensure_deps(tool_dir=tool, deps_dir=deps, log=logs.append)
            assert again["fresh"] is False
            assert lsr_path.read_bytes() == mod.write_ls_r(deps)
            assert any("ls-R" in line for line in logs)

    test("真实 8 个载荷 .deb 离线解包与旧临时补丁自动恢复（有本机缓存时）", check_real_payload)

    def check_cli_path_errors():
        with tempfile.TemporaryDirectory(prefix="latex-main-path-") as tmp:
            base = Path(tmp).resolve()
            workspace = base / "workspace"
            workspace.mkdir()
            outside_dir = base / "outside"
            outside_dir.mkdir()
            (workspace / "ok.tex").write_text("\\documentclass{article}\\begin{document}x\\end{document}\n", encoding="utf-8")
            (outside_dir / "outside.tex").write_text("x", encoding="utf-8")
            (workspace / "blocked").write_text("not a directory", encoding="utf-8")

            def run(*arguments):
                env = dict(os.environ)
                env["ZCODE_PROJECT_DIR"] = str(workspace)
                env.pop("ZCODE_CLI_DEPS", None)
                return subprocess.run(
                    [sys.executable, "-I", "-B", str(SCRIPT), *arguments],
                    cwd=str(workspace),
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    timeout=60,
                )

            cases = [
                (["build", "missing.tex"], 2, "找不到输入的 .tex"),
                (["build", str(outside_dir / "outside.tex")], 2, "必须在当前工作区里"),
                (["build", "ok.tex", "-o", "../outside.pdf"], 2, "必须在当前工作区里"),
                (["build", "ok.tex", "--outdir", "../build"], 2, "必须在当前工作区里"),
                (["build", "ok.tex", "-o", "/tmp/outside-workspace.pdf"], 2, "必须在当前工作区里"),
            ]
            for arguments, code, needle in cases:
                done = run(*arguments)
                assert done.returncode == code, "%s 应当退出 %d，实际 %d：%s" % (arguments, code, done.returncode, done.stderr)
                assert needle in done.stderr, "%s 的报错里没有 %r：%s" % (arguments, needle, done.stderr)
                assert "Traceback" not in done.stderr, "%s 不该有 traceback：%s" % (arguments, done.stderr)
            # mkdir 失败：输出目录的父路径是个普通文件 -> OSError 包装成人话、退出码 1、没有 traceback
            done = run("build", "ok.tex", "--outdir", "blocked/sub")
            assert done.returncode == 1, "mkdir 失败应当是 1：%s" % done.stderr
            assert "无法创建输出目录" in done.stderr, done.stderr
            assert "Traceback" not in done.stderr, done.stderr

    test("路径 / 用法错误退出码 2，文件系统 OSError 包装成人话退出码 1（无 traceback）", check_cli_path_errors)

    def check_deps_oserror():
        with tempfile.TemporaryDirectory(prefix="latex-main-oserror-") as tmp:
            blocked = Path(tmp) / "deps-is-a-file"
            blocked.write_text("x", encoding="utf-8")
            expect_error(
                lambda: mod.ensure_deps(tool_dir=Path(tmp), deps_dir=blocked, log=lambda *_: None),
                "无法创建项目依赖目录",
            )

    test("项目依赖目录建不出来：OSError 包装成人话", check_deps_oserror)

    print("ok：latex_main.py 的 %d 组纯本机测试全部通过" % passed)


if __name__ == "__main__":
    main()
