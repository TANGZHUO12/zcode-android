#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""OCR 入口脚本的纯本机测试：不跑识别模型、不联网。

  python3 -I tools/test-ocr-main.py

覆盖：
  · 入口脚本语法、顶层只 import 标准库；
  · 真实 payload.json / 载荷清单形状（缓存存在时逐个核 wheel 条目能通过安全校验，并核对解压统计）；
  · 合成 wheel 的安全解压：排除前缀、路径穿越、软链、加密、条目/字节上限、模型 sha256；
  · 项目依赖目录的版本标记、原子切换、失败恢复、旧项目数据不删；
  · 工作区路径校验（输入/输出必须在当前工作区里）、参数默认值。
"""

import ast
import hashlib
import importlib.util
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "engine" / "cli" / "ocr-support" / "bin" / "ocr_main.py"
SUPPORT = ROOT / "engine" / "cli" / "ocr-support"
CACHE = Path.home() / ".zcode-android" / "deps-cache" / "ocr-py313"
STDLIB_TOP = {
    "__future__",
    "argparse",
    "hashlib",
    "json",
    "os",
    "secrets",
    "shutil",
    "stat",
    "sys",
    "time",
    "zipfile",
    "pathlib",
    "re",
}


def load_module():
    spec = importlib.util.spec_from_file_location("ocr_main_under_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def make_zip(path: Path, entries: list) -> None:
    """entries: [(name, bytes, mode)]；mode 传 0 表示普通文件（不给 external_attr）。"""
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item in entries:
            name, data, mode = item
            info = zipfile.ZipInfo(name)
            if mode:
                info.external_attr = (mode & 0xFFFF) << 16
            archive.writestr(info, data)


def make_payload(root: Path, wheels: list, models: list, **overrides) -> dict:
    """在 root 下造一个假载荷目录（root/payload/wheels、root/payload/models）。"""
    payload_dir = root / "payload"
    (payload_dir / "wheels").mkdir(parents=True, exist_ok=True)
    (payload_dir / "models").mkdir(parents=True, exist_ok=True)
    wheel_specs = []
    for spec in wheels:
        dest = payload_dir / "wheels" / spec["file"]
        dest.write_bytes(spec["data"])
        wheel_specs.append(
            {
                "package": spec.get("package", "test"),
                "version": spec.get("version", "1"),
                "file": spec["file"],
                "bytes": len(spec["data"]),
                "sha256": sha(spec["data"]),
                "exclude_prefixes": spec.get("exclude_prefixes", []),
            }
        )
    model_specs = []
    for spec in models:
        dest = payload_dir / "models" / spec["name"]
        dest.write_bytes(spec["data"])
        model_specs.append(
            {
                "name": spec["name"],
                "bytes": len(spec["data"]),
                "sha256": sha(spec["data"]),
                "dest": spec.get("dest", "rapidocr/models/ppocrv6_small/" + spec["name"]),
            }
        )
    manifest = {}
    samples = {}
    for spec in wheels:
        with zipfile.ZipFile(payload_dir / "wheels" / spec["file"]) as archive:
            excludes = tuple(spec.get("exclude_prefixes", []))
            for info in archive.infolist():
                if info.is_dir():
                    continue
                name = info.filename
                if excludes and any(name.startswith(prefix) for prefix in excludes):
                    continue
                manifest[name] = info.file_size
                if not samples:
                    samples[name] = sha(archive.read(name))
    for spec in models:
        dest = spec.get("dest", "rapidocr/models/ppocrv6_small/" + spec["name"])
        manifest[dest] = len(spec["data"])
    files = [{"path": name, "bytes": manifest[name]} for name in sorted(manifest)]
    sample_list = [{"path": name, "sha256": value} for name, value in sorted(samples.items())]
    integrity = {
        "schema": 1,
        "manifest_version": overrides.get("payload_version", "test-1"),
        "file_count": len(files),
        "total_bytes": sum(item["bytes"] for item in files),
        "files": files,
        "samples": sample_list,
    }
    payload_version = overrides.pop("payload_version", "test-1")
    integrity["manifest_version"] = payload_version
    integrity_bytes = (json.dumps(integrity, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    (root / "integrity.json").write_bytes(integrity_bytes)
    payload = {
        "schema": 1,
        "payload_version": payload_version,
        "packages_sha256": overrides.pop("packages_sha256", "0" * 64),
        "deps_subdir": "ocr-site",
        "site_packages": "site-packages",
        "payload_dir": "payload",
        "wheels": wheel_specs,
        "models": model_specs,
        "limits": overrides.pop(
            "limits",
            {"max_entries": 100, "max_total_bytes": 1024 * 1024, "max_entry_bytes": 64 * 1024},
        ),
        "expected_top_level": overrides.pop("expected_top_level", ["rapidocr/__init__.py"]),
        "integrity": {
            "file": "integrity.json",
            "sha256": sha(integrity_bytes),
            "files": len(files),
            "bytes": sum(item["bytes"] for item in files),
        },
    }
    payload.update(overrides)
    return payload


class OcrMainTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_module()

    def test_syntax_and_top_level_stdlib_only(self):
        source = SCRIPT.read_text(encoding="utf-8")
        compile(source, str(SCRIPT), "exec")
        tree = ast.parse(source)
        for node in tree.body:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertIn(alias.name.split(".")[0], STDLIB_TOP, f"顶层 import 了非标准库：{alias.name}")
            elif isinstance(node, ast.ImportFrom):
                self.assertIn((node.module or "").split(".")[0], STDLIB_TOP, f"顶层 import 了非标准库：{node.module}")
        # 第三方导入只能出现在函数体里（解压完成之后），且不能有 subprocess 调用。
        nested = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                nested.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                nested.append(node.module or "")
        self.assertIn("rapidocr", nested)
        self.assertIn("PIL", nested)
        self.assertNotIn("subprocess", nested)
        self.assertNotIn("urllib", nested)
        self.assertNotIn("requests", nested)
        self.assertNotIn("onnxruntime", nested)
        self.assertNotIn("shell=True", source)
        self.assertNotIn("download_models", source)

    def test_real_payload_json_shape_and_cache_entries(self):
        payload = self.mod.load_payload()
        integrity = self.mod.load_integrity(payload)
        self.assertEqual(payload["schema"], 1)
        self.assertEqual(integrity["file_count"], 1717)
        self.assertEqual(integrity["total_bytes"], 175173704)
        self.assertEqual(len(integrity["files"]), 1717)
        self.assertGreaterEqual(len(integrity["samples"]), 10)
        self.assertTrue(any(item["path"] == "rapidocr/librapidocrlite.so" for item in integrity["samples"]))
        self.assertEqual(payload["deps_subdir"], "ocr-site")
        self.assertEqual(payload["site_packages"], "site-packages")
        self.assertEqual(len(payload["wheels"]), 14)
        self.assertEqual(len(payload["models"]), 4)
        self.assertEqual(
            [item["name"] for item in payload["models"]],
            [
                "PP-OCRv6_det_small.onnx",
                "PP-OCRv6_rec_small.onnx",
                "ppocrv6_dict.txt",
                "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
            ],
        )
        for item in payload["models"]:
            self.assertTrue(item["dest"].startswith("rapidocr/models/ppocrv6_small/"))
        rapid = next(item for item in payload["wheels"] if item["package"] == "rapidocrlite")
        self.assertIn("rapidocr/models/lite/", rapid["exclude_prefixes"])
        if not (CACHE / "wheels").is_dir():
            self.skipTest("本机没有 OCR 缓存，跳过真实 wheel 条目检查")
        total_files = 0
        total_bytes = 0
        lite_skipped = 0
        all_names = set()
        for spec in payload["wheels"]:
            path = CACHE / "wheels" / spec["file"]
            if not path.is_file():
                self.skipTest(f"缓存里缺少 {spec['file']}")
            with zipfile.ZipFile(path) as archive:
                excludes = tuple(spec.get("exclude_prefixes") or ())
                for info in archive.infolist():
                    name, is_dir = self.mod.validate_zip_info(info, payload["limits"])
                    if is_dir:
                        continue
                    if excludes and any(name.startswith(prefix) for prefix in excludes):
                        lite_skipped += 1
                        continue
                    total_files += 1
                    total_bytes += info.file_size
                    all_names.add(name)
        for top in payload["expected_top_level"]:
            self.assertIn(top, all_names, f"真实 wheel 里没有 {top}")
        self.assertGreater(lite_skipped, 0, "rapidocrlite 里应当有被排除的 lite 模型文件")
        mjs = (ROOT / "engine" / "cli" / "ocr-packages.mjs").read_text(encoding="utf-8")
        self.assertIn(f"OCR_EXTRACTED_FILES = {total_files + len(payload['models'])}", mjs)
        model_bytes = sum(item["bytes"] for item in payload["models"])
        self.assertIn(f"OCR_EXTRACTED_BYTES = {total_bytes + model_bytes}", mjs)

    def test_synthetic_extract_excludes_lite_and_checks_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wheel_path = root / "fake.whl"
            make_zip(
                wheel_path,
                [
                    ("rapidocr/__init__.py", b"# fake\n", 0),
                    ("rapidocr/models/lite/det.onnx", b"must-not-extract", 0),
                    ("pkg/data.txt", b"hello", 0),
                ],
            )
            payload = make_payload(
                root,
                [{"file": "fake.whl", "data": wheel_path.read_bytes(), "exclude_prefixes": ["rapidocr/models/lite/"]}],
                [{"name": "m.onnx", "data": b"fake-model"}],
                expected_top_level=["rapidocr/__init__.py", "pkg/data.txt"],
            )
            old_dir = self.mod.PAYLOAD_DIR
            self.mod.PAYLOAD_DIR = root / "payload"
            try:
                target = root / "target"
                target.mkdir()
                files, total = self.mod.extract_payload(payload, target)
                self.assertEqual(files, 3)
                self.assertEqual(total, len(b"# fake\n") + len(b"hello") + len(b"fake-model"))
                self.assertTrue((target / "rapidocr/__init__.py").is_file())
                self.assertTrue((target / "pkg/data.txt").is_file())
                self.assertTrue((target / "rapidocr/models/ppocrv6_small/m.onnx").is_file())
                self.assertFalse((target / "rapidocr/models/lite/det.onnx").exists())
                self.mod.verify_expected_files(target, payload)
                self.mod.verify_models(target, payload)
            finally:
                self.mod.PAYLOAD_DIR = old_dir

    def test_extract_rejects_bad_hashes_traversal_symlink_encryption_and_limits(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # 正常 wheel + 模型，然后分别破坏
            good_wheel = root / "good.whl"
            make_zip(good_wheel, [("rapidocr/__init__.py", b"# ok\n", 0)])
            good_model = {"name": "m.onnx", "data": b"model"}
            old_dir = self.mod.PAYLOAD_DIR
            try:
                payload = make_payload(
                    root,
                    [{"file": "good.whl", "data": good_wheel.read_bytes()}],
                    [good_model],
                )
                self.mod.PAYLOAD_DIR = root / "payload"
                bad = json.loads(json.dumps(payload))
                bad["models"][0]["sha256"] = "f" * 64
                with self.assertRaises(self.mod.OcrFailure) as caught:
                    self.mod.extract_payload(bad, root / "out-bad-model")
                self.assertEqual(caught.exception.code, self.mod.EXIT_MODELS)

                bad = json.loads(json.dumps(payload))
                bad["wheels"][0]["sha256"] = "f" * 64
                with self.assertRaises(self.mod.OcrFailure) as caught:
                    self.mod.extract_payload(bad, root / "out-bad-wheel")
                self.assertEqual(caught.exception.code, self.mod.EXIT_DEPS)

                # 路径穿越 / 绝对路径
                for bad_name in ("../evil.txt", "/abs.txt", "a//b.txt", "a\\b.txt", "a/./b.txt"):
                    with self.assertRaises(self.mod.OcrFailure, msg=bad_name):
                        self.mod.zip_member_name(zipfile.ZipInfo(bad_name))

                # 软链条目
                sym = zipfile.ZipInfo("rapidocr/link")
                sym.external_attr = (stat.S_IFLNK | 0o777) << 16
                self.assertRaises(
                    self.mod.OcrFailure,
                    self.mod.validate_zip_info,
                    sym,
                    {"max_entry_bytes": 100},
                )
                # 加密条目
                enc = zipfile.ZipInfo("rapidocr/enc")
                enc.flag_bits |= 0x1
                self.assertRaises(
                    self.mod.OcrFailure,
                    self.mod.validate_zip_info,
                    enc,
                    {"max_entry_bytes": 100},
                )
                # 单条太大
                big = zipfile.ZipInfo("rapidocr/big")
                big.file_size = 101
                self.assertRaises(
                    self.mod.OcrFailure,
                    self.mod.validate_zip_info,
                    big,
                    {"max_entry_bytes": 100},
                )

                # 条目数上限 / 总字节上限
                two = root / "two.whl"
                make_zip(two, [("rapidocr/a.txt", b"a", 0), ("rapidocr/b.txt", b"b", 0)])
                payload2 = make_payload(
                    root / "p2",
                    [{"file": "two.whl", "data": two.read_bytes()}],
                    [good_model],
                    limits={"max_entries": 1, "max_total_bytes": 1024, "max_entry_bytes": 1024},
                )
                self.mod.PAYLOAD_DIR = root / "p2" / "payload"
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.extract_payload(payload2, root / "out-entries")
                payload3 = make_payload(
                    root / "p3",
                    [{"file": "two.whl", "data": two.read_bytes()}],
                    [good_model],
                    limits={"max_entries": 10, "max_total_bytes": 1, "max_entry_bytes": 1024},
                )
                self.mod.PAYLOAD_DIR = root / "p3" / "payload"
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.extract_payload(payload3, root / "out-bytes")
            finally:
                self.mod.PAYLOAD_DIR = old_dir

    def test_ensure_site_packages_marker_atomic_restore_and_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wheel = root / "fake.whl"
            make_zip(wheel, [("rapidocr/__init__.py", b"# v1\n", 0), ("pkg/data.txt", b"payload-v1\n", 0)])
            payload = make_payload(
                root,
                [{"file": "fake.whl", "data": wheel.read_bytes()}],
                [{"name": "m.onnx", "data": b"model"}],
                expected_top_level=["rapidocr/__init__.py", "pkg/data.txt"],
            )
            deps = root / "deps"
            old_dir = self.mod.PAYLOAD_DIR
            self.mod.PAYLOAD_DIR = root / "payload"
            try:
                target = self.mod.ensure_site_packages(deps, payload)
                self.assertEqual(target, deps / "site-packages")
                self.assertTrue((target / "rapidocr/__init__.py").is_file())
                self.assertTrue((target / "rapidocr/models/ppocrv6_small/m.onnx").is_file())
                marker = json.loads((deps / ".ocr-ready.json").read_text(encoding="utf-8"))
                self.assertEqual(marker["payload_version"], "test-1")
                self.assertEqual(marker["packages_sha256"], "0" * 64)
                self.assertEqual(marker["integrity_sha256"], payload["integrity"]["sha256"])
                # 临时/备份目录已清理
                leftovers = [p.name for p in deps.iterdir() if p.name.startswith(".site-packages.")]
                self.assertEqual(leftovers, [])

                # 删掉一个非顶层文件：快速完整性清单应能发现并自动重解恢复
                (target / "pkg/data.txt").unlink()
                target_recovered = self.mod.ensure_site_packages(deps, payload)
                self.assertEqual(target_recovered, target)
                self.assertTrue((target / "pkg/data.txt").is_file())
                self.assertEqual((target / "pkg/data.txt").read_bytes(), b"payload-v1\n")

                # 标记版本不匹配 -> 重新解压（换项目/清理后的行为）
                marker["payload_version"] = "old"
                (deps / ".ocr-ready.json").write_text(json.dumps(marker), encoding="utf-8")
                target2 = self.mod.ensure_site_packages(deps, payload)
                self.assertEqual(target2, target)
                self.assertEqual(json.loads((deps / ".ocr-ready.json").read_text())["payload_version"], "test-1")

                # 新版本解压失败：旧 site-packages 必须原样保留，临时目录清理
                (target / "keep.txt").write_text("old-data", encoding="utf-8")
                payload_bad = json.loads(json.dumps(payload))
                payload_bad["payload_version"] = "test-2"
                payload_bad["models"][0]["sha256"] = "0" * 64
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.ensure_site_packages(deps, payload_bad)
                self.assertTrue((target / "keep.txt").is_file(), "失败时旧目录被动了")
                leftovers = [p.name for p in deps.iterdir() if p.name.startswith(".site-packages.")]
                self.assertEqual(leftovers, [], "失败后临时/备份目录没清干净")

                # 切换后写标记失败：撤掉新目录、恢复旧目录，不留下半套状态
                payload_new = make_payload(
                    root / "newpayload",
                    [{"file": "fake.whl", "data": wheel.read_bytes()}],
                    [{"name": "m.onnx", "data": b"model-v2"}],
                    payload_version="test-2",
                    packages_sha256="1" * 64,
                )
                self.mod.PAYLOAD_DIR = root / "newpayload" / "payload"
                target_before = deps / "site-packages"
                (target_before / "keep.txt").write_text("old-data", encoding="utf-8")
                original_write_marker = self.mod.write_marker

                def fail_marker(*_args, **_kwargs):
                    raise self.mod.OcrFailure(self.mod.EXIT_DEPS, "模拟写标记失败")

                self.mod.write_marker = fail_marker
                try:
                    with self.assertRaises(self.mod.OcrFailure):
                        self.mod.ensure_site_packages(deps, payload_new)
                finally:
                    self.mod.write_marker = original_write_marker
                self.assertTrue((target_before / "keep.txt").is_file(), "写标记失败没恢复旧目录")
                self.assertEqual((target_before / "keep.txt").read_text(encoding="utf-8"), "old-data")
                leftovers = [p.name for p in deps.iterdir() if p.name.startswith(".site-packages.")]
                self.assertEqual(leftovers, [], "写标记失败后临时/备份目录没清干净")

                # 写标记失败且恢复旧目录也失败时：备份必须保留，不能被 finally 删掉
                payload_new3 = make_payload(
                    root / "newpayload3",
                    [{"file": "fake.whl", "data": wheel.read_bytes()}],
                    [{"name": "m.onnx", "data": b"model-v3"}],
                    payload_version="test-3",
                    packages_sha256="2" * 64,
                    expected_top_level=["rapidocr/__init__.py", "pkg/data.txt"],
                )
                self.mod.PAYLOAD_DIR = root / "newpayload3" / "payload"
                (target_before / "keep.txt").write_text("old-data", encoding="utf-8")
                original_write_marker = self.mod.write_marker
                original_replace = self.mod.os.replace

                def fail_marker3(*_args, **_kwargs):
                    raise self.mod.OcrFailure(self.mod.EXIT_DEPS, "模拟写标记失败3")

                def fail_restore(src, dst):
                    if ".old-" in str(src) and Path(dst).name == "site-packages":
                        raise OSError("模拟恢复旧目录失败")
                    return original_replace(src, dst)

                self.mod.write_marker = fail_marker3
                self.mod.os.replace = fail_restore
                try:
                    with self.assertRaises(self.mod.OcrFailure):
                        self.mod.ensure_site_packages(deps, payload_new3)
                finally:
                    self.mod.write_marker = original_write_marker
                    self.mod.os.replace = original_replace
                backups = [p for p in deps.iterdir() if re.match(r"^\.site-packages\.old-[0-9]+-[0-9a-f]{12}$", p.name)]
                self.assertEqual(len(backups), 1, "恢复失败时必须保留旧目录备份")
                self.assertTrue((backups[0] / "keep.txt").is_file())
                self.assertEqual((backups[0] / "keep.txt").read_text(encoding="utf-8"), "old-data")

                # 陈旧受控前缀清理：只删本工具名字规则的 temp/backup，不碰无关文件
                self.mod.PAYLOAD_DIR = root / "payload"
                stale_temp = deps / ".site-packages.tmp-424242-abcdefabcdef"
                stale_marker = deps / ".ocr-ready.json.tmp-424242-abcdef12"
                unrelated = deps / ".site-packages.tmp-notours"
                unrelated_other = deps / "keep-other"
                stale_temp.mkdir()
                (stale_temp / "x").write_text("x", encoding="utf-8")
                stale_marker.write_text("x", encoding="utf-8")
                unrelated.mkdir()
                unrelated_other.write_text("keep", encoding="utf-8")
                self.mod.ensure_site_packages(deps, payload, force=True)
                self.assertFalse(stale_temp.exists())
                self.assertFalse(stale_marker.exists())
                self.assertTrue(unrelated.is_dir(), "无关名字不应被清理")
                self.assertTrue(unrelated_other.is_file(), "无关文件不应被清理")
                # 备份恢复：target 不存在、有本工具规则的 backup 时启动清理会把它恢复回 target
                shutil.rmtree(target)
                restore_backup = deps / ".site-packages.old-424242-abcdefabcdef"
                restore_backup.mkdir()
                (restore_backup / "restored.txt").write_text("from-backup", encoding="utf-8")
                self.mod.cleanup_stale(deps, "site-packages")
                self.assertTrue((target / "restored.txt").is_file(), "target 缺失时应恢复旧备份")
                self.assertFalse(restore_backup.exists())
            finally:
                self.mod.PAYLOAD_DIR = old_dir

    def test_prepare_engine_retries_once_after_import_or_engine_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wheel = root / "fake.whl"
            make_zip(wheel, [("rapidocr/__init__.py", b"# v1\n", 0), ("pkg/data.txt", b"payload\n", 0)])
            payload = make_payload(
                root,
                [{"file": "fake.whl", "data": wheel.read_bytes()}],
                [{"name": "m.onnx", "data": b"model"}],
                expected_top_level=["rapidocr/__init__.py", "pkg/data.txt"],
            )
            deps = root / "deps"
            old_dir = self.mod.PAYLOAD_DIR
            self.mod.PAYLOAD_DIR = root / "payload"
            calls = []

            def builder(site_packages, payload_arg, use_cls):
                calls.append(use_cls)
                if len(calls) == 1:
                    # 模拟 import/引擎创建前文件被破坏，然后失败
                    (site_packages / "pkg/data.txt").unlink()
                    raise RuntimeError("模拟 import 失败")
                self.assertTrue((site_packages / "pkg/data.txt").is_file(), "重试前应当已重新解压恢复被删文件")
                return "ENGINE"

            try:
                site_packages, engine = self.mod.prepare_engine(deps, payload, True, builder=builder)
                self.assertEqual(len(calls), 2)
                self.assertEqual(calls, [True, True])
                self.assertEqual(engine, "ENGINE")
                self.assertTrue((site_packages / "pkg/data.txt").is_file())
            finally:
                self.mod.PAYLOAD_DIR = old_dir

    def test_workspace_resolution_and_args(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "ws"
            outside = Path(tmp) / "outside"
            ws.mkdir()
            outside.mkdir()
            (ws / "a.png").write_bytes(b"x")
            (outside / "b.png").write_bytes(b"x")
            old_env = os.environ.get("ZCODE_PROJECT_DIR")
            os.environ["ZCODE_PROJECT_DIR"] = str(ws)
            try:
                resolved = self.mod.resolve_in_workspace("a.png", "输入图片", must_exist=True)
                self.assertEqual(resolved, (ws / "a.png").resolve())
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.resolve_in_workspace(str(outside / "b.png"), "输入图片", must_exist=True)
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.resolve_in_workspace("../outside/b.png", "输入图片", must_exist=True)
                link = ws / "link.png"
                os.symlink(outside / "b.png", link)
                with self.assertRaises(self.mod.OcrFailure):
                    self.mod.resolve_in_workspace("link.png", "输入图片", must_exist=True)
                out = self.mod.resolve_in_workspace("new.txt", "输出文件", must_exist=False)
                self.assertEqual(out, (ws / "new.txt").resolve())
            finally:
                if old_env is None:
                    os.environ.pop("ZCODE_PROJECT_DIR", None)
                else:
                    os.environ["ZCODE_PROJECT_DIR"] = old_env
        args = self.mod.parse_args(["a.png"])
        self.assertEqual(args.max_side, 1600)
        self.assertEqual(args.score, 0.5)
        self.assertFalse(args.json)
        self.assertFalse(args.no_cls)
        with self.assertRaises(self.mod.OcrFailure):
            self.mod.parse_args(["a.png", "--score", "1.5"])
        with self.assertRaises(self.mod.OcrFailure):
            self.mod.parse_args(["a.png", "--max-side", "0"])

    def test_result_lines_are_json_friendly(self):
        class FakeResult:
            txts = ("你好", "world")
            scores = (0.99, 0.5)
            boxes = type("Boxes", (), {"tolist": lambda self: [[[0, 0], [1, 0], [1, 1], [0, 1]], [[2, 2], [3, 2], [3, 3], [2, 3]]]})()

        lines = self.mod.result_lines(FakeResult())
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0]["text"], "你好")
        self.assertAlmostEqual(lines[0]["score"], 0.99)
        self.assertEqual(lines[0]["box"][0], [0, 0])
        json.dumps(lines, ensure_ascii=False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
