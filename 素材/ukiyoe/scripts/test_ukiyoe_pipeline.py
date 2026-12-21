# -*- coding: utf-8 -*-
"""国风简约图标流水线的单元/集成测试。

    python3 素材/ukiyoe/scripts/test_ukiyoe_pipeline.py -v
    # 或用带 Pillow / numpy / fontTools 的隔离环境：
    python3 -I 素材/ukiyoe/scripts/test_ukiyoe_pipeline.py -v
"""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import validate_assets as V  # noqa: E402
import process_icons as P  # noqa: E402
import raw_utils as R  # noqa: E402


def make_raw_png(path, size=1024, color=(47, 102, 84, 255)):
    """生成一张测试用的合法透明底原图：正方形、够大、主体居中且不贴边。"""
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    box = (size // 4, size // 4, size * 3 // 4, size * 3 // 4)
    ImageDraw.Draw(im).rectangle(box, fill=color)
    im.save(path, "PNG")
    return path


def write_corrupt_png(path, good_path):
    data = open(good_path, "rb").read()
    with open(path, "wb") as f:
        f.write(data[: len(data) // 2] if len(data) > 32 else b"not a png")
    return path


def write_fake_libtv(bin_dir):
    """写一个可控的假 libtv：记录调用；node create 写 NDJSON；download 可被开关置为失败。"""
    script = '''#!/usr/bin/env python3
import json
import os
import shutil
import sys

state = os.environ["FAKE_LIBTV_STATE"]
os.makedirs(state, exist_ok=True)
with open(os.path.join(state, "calls.log"), "a", encoding="utf-8") as f:
    f.write(json.dumps(sys.argv[1:], ensure_ascii=False) + "\\n")
args = sys.argv[1:]
nodes_file = os.path.join(state, "nodes.json")

def load_nodes():
    if os.path.exists(nodes_file):
        return json.load(open(nodes_file, encoding="utf-8"))
    return []

if len(args) >= 2 and args[0] == "node" and args[1] == "list":
    nodes = load_nodes()
    print(json.dumps({
        "scope": "fake",
        "count": len(nodes),
        "nodes": [{"name": n, "nodeKey": "i-" + n} for n in nodes],
    }, ensure_ascii=False))
    sys.exit(0)

if len(args) >= 3 and args[0] == "node" and args[1] == "create":
    name = args[2]
    nodes = load_nodes()
    if name in nodes:
        print("node already exists: " + name, file=sys.stderr)
        sys.exit(1)
    prompt = ""
    for i, a in enumerate(args):
        if a == "--prompt" and i + 1 < len(args):
            prompt = args[i + 1]
    nodes.append(name)
    json.dump(nodes, open(nodes_file, "w", encoding="utf-8"), ensure_ascii=False)
    params = {
        "prompt": prompt,
        "model": "Seedream 5.5",
        "count": 1,
        "modeType": "text2image",
        "settings": {"quality": "1.5K", "ratio": "1:1", "background": "transparent"},
    }
    rec1 = {"nodeKey": "i-" + name, "nodeType": "image",
            "data": {"type": "image", "name": name, "params": params}}
    rec2 = {"nodeKey": "i-" + name, "nodeType": "image", "status": 2,
            "data": {"type": "image", "name": name, "url": ["https://example.invalid/x.png"],
                     "params": params}}
    print(json.dumps(rec1, ensure_ascii=False))
    print(json.dumps(rec2, ensure_ascii=False))
    print("[run] task=fake status=2 progress=100%", file=sys.stderr)
    sys.exit(0)

if len(args) >= 2 and args[0] == "download":
    name = ""
    outdir = "."
    for i, a in enumerate(args):
        if a == "-n" and i + 1 < len(args):
            name = args[i + 1]
        if a == "-o" and i + 1 < len(args):
            outdir = args[i + 1]
    if os.path.exists(os.path.join(state, "fail_download")):
        print("download failed (simulated)", file=sys.stderr)
        sys.exit(1)
    src = os.path.join(state, "valid.png")
    if not os.path.exists(src):
        print("fake valid.png missing", file=sys.stderr)
        sys.exit(2)
    dst = os.path.join(outdir, name + ".png")
    shutil.copyfile(src, dst)
    print(os.path.abspath(dst))
    sys.exit(0)

print("unsupported fake libtv call: " + " ".join(args), file=sys.stderr)
sys.exit(64)
'''
    path = os.path.join(bin_dir, "libtv")
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(path, 0o755)
    return path


class TestSemanticAlignment(unittest.TestCase):
    def test_51_ids_match_existing_all_icons(self):
        old_ids = V.parse_all_icons(V.PROMPTS_OLD)
        uki_ids = V.parse_all_icons(V.PROMPTS_UKI)
        self.assertEqual(51, len(old_ids))
        self.assertEqual(old_ids, uki_ids)
        self.assertEqual(51, len(set(uki_ids)))

    def test_ukiyoe_enum_and_mapping_cover_all_ids(self):
        uki_ids = V.parse_all_icons(V.PROMPTS_UKI)
        expected = [(V.camel(i), V.snake(i)) for i in uki_ids]
        with open(V.KT_UKIYOE, encoding="utf-8") as f:
            txt = f.read()
        self.assertEqual(expected, V.parse_enum(txt, "UkiyoeIcon", "ukiyoe"))
        pairs, block = V.parse_mapping(txt)
        self.assertIsNotNone(block)
        self.assertNotIn("else", block)
        self.assertEqual(len(uki_ids), len(pairs))
        self.assertEqual({c for c, _ in expected}, {d for d, _ in pairs})
        self.assertTrue(all(d == u for d, u in pairs))


class TestGeometryRules(unittest.TestCase):
    def _canvas(self, draw_fn):
        im = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        draw_fn(d)
        return im

    def test_centered_icon_with_margin_and_transparent_border_passes(self):
        im = self._canvas(lambda d: d.rectangle((28, 48, 227, 207), fill=(47, 102, 84, 255)))
        g = V.geometry_metrics(im, margin=0.06, center_tol=1.5)
        self.assertTrue(g["ok"], g)
        self.assertGreaterEqual(g["min_margin_px"], 28)
        self.assertEqual(0, g["low_alpha_noise_pixels"])

    def test_full_bleed_sticker_border_is_rejected(self):
        im = self._canvas(lambda d: d.rectangle((0, 0, 255, 255), fill=(244, 237, 220, 255)))
        g = V.geometry_metrics(im, margin=0.06, center_tol=1.5)
        self.assertFalse(g["ok"])
        self.assertGreater(g["border_max_alpha"], 0)

    def test_off_center_icon_is_rejected(self):
        im = self._canvas(lambda d: d.rectangle((10, 10, 150, 150), fill=(182, 58, 45, 255)))
        g = V.geometry_metrics(im, margin=0.06, center_tol=1.5)
        self.assertFalse(g["ok"])

    def test_low_alpha_noise_is_rejected(self):
        im = self._canvas(lambda d: d.rectangle((28, 48, 227, 207), fill=(47, 102, 84, 255)))
        d = ImageDraw.Draw(im)
        d.point((2, 2), fill=(0, 0, 0, 8))
        g = V.geometry_metrics(im, margin=0.06, center_tol=1.5)
        self.assertFalse(g["ok"])

    def test_resize_rgba_keeps_transparency(self):
        im = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
        ImageDraw.Draw(im).rectangle((50, 50, 249, 249), fill=(47, 102, 84, 255))
        small = P.resize_rgba(im, (96, 96))
        self.assertEqual((96, 96), small.size)
        self.assertEqual(0, small.getpixel((0, 0))[3])


class TestRetryPrompts(unittest.TestCase):
    def _prompts(self):
        script = r'''
. "素材/ukiyoe/gen/prompts.sh"
for id in $ALL_ICONS; do
  printf '@@ID@@%s\n' "$id"
  prompt_of "$id" 1
  printf '\n@@SPLIT@@\n'
  prompt_of "$id" 2
  printf '\n@@END@@\n'
done
'''
        out = subprocess.check_output(
            ["bash", "-c", script], cwd=V.ROOT, encoding="utf-8", errors="replace"
        )
        result = {}
        for block in out.split("@@ID@@")[1:]:
            icon_id, rest = block.split("\n", 1)
            p1, p2 = rest.split("\n@@SPLIT@@\n", 1)
            p2 = p2.split("\n@@END@@", 1)[0]
            result[icon_id.strip()] = (p1.strip(), p2.strip())
        return result

    def test_every_icon_retry_prompt_differs_and_has_generic_reinforcement(self):
        prompts = self._prompts()
        ids = V.parse_all_icons(V.PROMPTS_UKI)
        self.assertEqual(set(ids), set(prompts.keys()))
        for icon_id in ids:
            p1, p2 = prompts[icon_id]
            self.assertNotEqual(p1, p2, f"{icon_id}: 重画 prompt 与第一次完全一样")
            for token in ("减少多余装饰", "只保留主体", "严格无字"):
                self.assertIn(token, p2, f"{icon_id}: 重画 prompt 缺少通用补强 {token}")
        self.assertIn("只有气泡和三条横线这两个元素", prompts["tab-chat"][1])


class TestRawSelectionAndProcessing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.raw = os.path.join(self.root, "raw")
        self.out = os.path.join(self.root, "out")
        os.makedirs(self.raw)
        os.makedirs(self.out)
        self._old_raw, self._old_out = P.RAW, P.OUT
        P.RAW, P.OUT = self.raw, self.out

    def tearDown(self):
        P.RAW, P.OUT = self._old_raw, self._old_out
        self.tmp.cleanup()

    def test_falls_back_to_lower_valid_attempt_when_higher_png_corrupt(self):
        good1 = make_raw_png(os.path.join(self.raw, "ukiyoe-demo-1.png"), color=(47, 102, 84, 255))
        bad2 = os.path.join(self.raw, "ukiyoe-demo-2.png")
        write_corrupt_png(bad2, good1)
        selected, skipped = R.select_raw(self.raw, "demo")
        self.assertEqual(1, selected["attempt"])
        self.assertEqual([2], [s["attempt"] for s in skipped])
        self.assertTrue(skipped[0]["reason"])
        self.assertEqual((1, good1), P.load_raw("demo"))

        res = P.process_icon("demo")
        self.assertTrue(res["ok"], res)
        self.assertEqual(1, res["meta"]["rawAttempt"])
        self.assertTrue(res["meta"]["rawFallback"])
        self.assertEqual([2], [s["attempt"] for s in res["meta"]["rawSkipped"]])
        self.assertEqual((256, 256), res["canvas"].size)
        self.assertEqual(0, res["canvas"].getpixel((0, 0))[3])

    def test_skips_non_transparent_and_too_small_attempts_in_descending_order(self):
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-1.png"), color=(47, 102, 84, 255))
        # attempt 2: 不透明满幅，缺透明背景
        opaque = Image.new("RGBA", (1024, 1024), (182, 58, 45, 255))
        opaque.save(os.path.join(self.raw, "ukiyoe-demo-2.png"), "PNG")
        # attempt 3: 透明但尺寸只有 512
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-3.png"), size=512, color=(255, 255, 255, 255))
        selected, skipped = R.select_raw(self.raw, "demo")
        self.assertEqual(1, selected["attempt"])
        self.assertEqual([3, 2], [s["attempt"] for s in skipped])
        self.assertIn("尺寸", skipped[0]["reason"])
        self.assertIn("透明", skipped[1]["reason"])

    def test_selects_highest_valid_attempt(self):
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-1.png"), color=(47, 102, 84, 255))
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-2.png"), color=(182, 58, 45, 255))
        selected, skipped = R.select_raw(self.raw, "demo")
        self.assertEqual(2, selected["attempt"])
        self.assertEqual([], skipped)
        res = P.process_icon("demo")
        self.assertTrue(res["ok"])
        self.assertEqual(2, res["meta"]["rawAttempt"])
        self.assertFalse(res["meta"]["rawFallback"])
        self.assertEqual([], res["meta"]["rawSkipped"])

    def test_all_raw_corrupt_reports_reasons_instead_of_silent_failure(self):
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-1.png"))
        write_corrupt_png(os.path.join(self.raw, "ukiyoe-demo-2.png"), os.path.join(self.raw, "ukiyoe-demo-1.png"))
        os.remove(os.path.join(self.raw, "ukiyoe-demo-1.png"))
        res = P.process_icon("demo")
        self.assertFalse(res["ok"])
        self.assertIsNone(P.process("demo"))
        self.assertEqual([2], [s["attempt"] for s in res["skipped"]])
        self.assertTrue(all(s["reason"] for s in res["skipped"]))

    def test_main_keeps_verified_previous_output_and_records_fallback(self):
        make_raw_png(os.path.join(self.raw, "ukiyoe-demo-1.png"))
        with contextlib.redirect_stdout(io.StringIO()) as buf:
            self.assertEqual(0, P.main(["process_icons.py", "demo"]))
        meta = json.load(open(os.path.join(self.out, "processing.json"), encoding="utf-8"))
        out_path = os.path.join(self.out, "demo.webp")
        old_hash = V.sha256(out_path)
        self.assertEqual(meta["demo"]["outSha256"], old_hash)
        self.assertFalse(meta["demo"]["rawFallback"])

        # 原图损坏后：保留已验证旧输出，明确记录，不静默中断
        with open(os.path.join(self.raw, "ukiyoe-demo-1.png"), "wb") as f:
            f.write(b"corrupted after processing")
        with contextlib.redirect_stdout(io.StringIO()) as buf2:
            self.assertEqual(0, P.main(["process_icons.py", "demo"]))
        self.assertIn("保留已验证的旧输出", buf2.getvalue())
        meta2 = json.load(open(os.path.join(self.out, "processing.json"), encoding="utf-8"))
        self.assertTrue(meta2["demo"]["keptExistingOutput"])
        self.assertTrue(meta2["demo"]["rawFallback"])
        self.assertEqual(old_hash, V.sha256(out_path))
        self.assertEqual(1, meta2["demo"]["rawSkipped"][0]["attempt"])
        self.assertTrue(meta2["demo"]["rawSkipped"][0]["reason"])


class TestGeneratedPipeline(unittest.TestCase):
    def test_asset_validation_has_no_failures(self):
        failures, warnings, facts = V.validate()
        self.assertEqual([], failures)
        self.assertEqual(51, len(facts["semanticIds"]))
        self.assertEqual(51, facts["resFileCount"] // 3)
        self.assertEqual(153, facts["doodleFileCount"])
        self.assertEqual({}, facts.get("rawFallbacks", {}))

    def test_packaged_ofl_matches_source_and_official_hash(self):
        self.assertTrue(os.path.isfile(V.FONT_OFL_SOURCE))
        self.assertTrue(os.path.isfile(V.FONT_OFL_ASSET))
        self.assertEqual(V.FONT_OFL_SHA256, V.sha256(V.FONT_OFL_SOURCE))
        self.assertEqual(V.FONT_OFL_SHA256, V.sha256(V.FONT_OFL_ASSET))
        with open(V.FONT_OFL_SOURCE, "rb") as a, open(V.FONT_OFL_ASSET, "rb") as b:
            self.assertEqual(a.read(), b.read())
        text = open(V.FONT_OFL_ASSET, encoding="utf-8").read()
        self.assertIn("SIL OPEN FONT LICENSE Version 1.1", text)
        self.assertIn("Reserved Font Name", text)
        self.assertIn("LXGW", text)

    def test_guofeng_font_files_match_recorded_hashes(self):
        for path, expected in V.FONT_FILES.items():
            self.assertTrue(os.path.isfile(path), path)
            self.assertEqual(expected, V.sha256(path), path)


class TestGenShellRetry(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.bin_dir = os.path.join(self.root, "bin")
        self.state_dir = os.path.join(self.root, "state")
        os.makedirs(self.bin_dir)
        os.makedirs(self.state_dir)
        os.makedirs(os.path.join(self.root, "素材", "ukiyoe", "gen"))
        os.makedirs(os.path.join(self.root, "素材", "ukiyoe", "scripts"))
        os.makedirs(os.path.join(self.root, "素材", "ukiyoe", "raw"))
        os.makedirs(os.path.join(self.root, "素材", "ukiyoe", "logs"))
        for name in ("gen.sh", "gen-all.sh", "prompts.sh"):
            shutil.copy2(
                os.path.join(V.ROOT, "素材", "ukiyoe", "gen", name),
                os.path.join(self.root, "素材", "ukiyoe", "gen", name),
            )
        shutil.copy2(
            os.path.join(V.ROOT, "素材", "ukiyoe", "scripts", "raw_utils.py"),
            os.path.join(self.root, "素材", "ukiyoe", "scripts", "raw_utils.py"),
        )
        write_fake_libtv(self.bin_dir)
        make_raw_png(os.path.join(self.state_dir, "valid.png"))
        self.raw = os.path.join(self.root, "素材", "ukiyoe", "raw")
        self.logs = os.path.join(self.root, "素材", "ukiyoe", "logs")
        self.script = os.path.join(self.root, "素材", "ukiyoe", "gen", "gen.sh")
        self.gen_all = os.path.join(self.root, "素材", "ukiyoe", "gen", "gen-all.sh")

    def tearDown(self):
        self.tmp.cleanup()

    def _env(self):
        env = os.environ.copy()
        env["PATH"] = self.bin_dir + os.pathsep + env.get("PATH", "")
        env["FAKE_LIBTV_STATE"] = self.state_dir
        env["UKIYOE_PYTHON"] = sys.executable
        return env

    def _run(self, args):
        return subprocess.run(
            ["bash", *args],
            cwd=self.root,
            env=self._env(),
            encoding="utf-8",
            errors="replace",
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

    def _calls(self):
        path = os.path.join(self.state_dir, "calls.log")
        return [json.loads(line) for line in open(path, encoding="utf-8") if line.strip()]

    def test_recovers_download_from_existing_json_without_recreating_or_overwriting(self):
        fail_flag = os.path.join(self.state_dir, "fail_download")
        open(fail_flag, "w").close()
        first = self._run([self.script, "dock-new-task", "1"])
        self.assertNotEqual(0, first.returncode, first.stderr)
        base = os.path.join(self.raw, "ukiyoe-dock-new-task-1")
        for suffix in (".prompt.txt", ".params.json", ".json", ".gen.log", ".download.log", ".download.path"):
            self.assertTrue(os.path.exists(base + suffix), suffix)
        self.assertFalse(os.path.exists(base + ".png"))
        before = {s: open(base + s, "rb").read() for s in (".prompt.txt", ".params.json", ".json", ".gen.log")}
        dl_log_before = open(base + ".download.log", "rb").read()
        dl_path_before = open(base + ".download.path", "rb").read()

        os.remove(fail_flag)
        second = self._run([self.script, "dock-new-task", "1"])
        self.assertEqual(0, second.returncode, second.stdout + second.stderr)
        self.assertTrue(R.inspect_png(base + ".png")["ok"])
        for suffix, content in before.items():
            self.assertEqual(content, open(base + suffix, "rb").read(), f"恢复下载不应覆盖 {suffix}")
        self.assertTrue(open(base + ".download.log", "rb").read().startswith(dl_log_before))
        self.assertTrue(open(base + ".download.path", "rb").read().startswith(dl_path_before))
        calls = self._calls()
        creates = [c for c in calls if len(c) >= 2 and c[0] == "node" and c[1] == "create"]
        self.assertEqual(1, len(creates), calls)
        self.assertEqual("ukiyoe-dock-new-task-1", creates[0][2])
        self.assertIn("RECOVER ukiyoe-dock-new-task-1", open(os.path.join(self.logs, "gen.log"), encoding="utf-8").read())

    def test_corrupt_png_is_not_skipped_and_new_unique_sequence_does_not_overwrite(self):
        base = os.path.join(self.raw, "ukiyoe-dock-new-task-1")
        with open(base + ".png", "wb") as f:
            f.write(b"not a png at all")
        with open(base + ".prompt.txt", "w", encoding="utf-8") as f:
            f.write("OLD PROMPT\n")
        with open(base + ".params.json", "w", encoding="utf-8") as f:
            f.write('{"old": true}\n')
        with open(base + ".gen.log", "w", encoding="utf-8") as f:
            f.write("old gen log\n")
        old_files = {
            s: open(base + s, "rb").read()
            for s in (".png", ".prompt.txt", ".params.json", ".gen.log")
        }
        res = self._run([self.script, "dock-new-task", "1"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        for suffix, content in old_files.items():
            self.assertEqual(content, open(base + suffix, "rb").read(), f"不应覆盖已有 {suffix}")
        new_base = os.path.join(self.raw, "ukiyoe-dock-new-task-2")
        self.assertTrue(R.inspect_png(new_base + ".png")["ok"])
        new_prompt = open(new_base + ".prompt.txt", encoding="utf-8").read()
        self.assertIn("减少多余装饰", new_prompt)
        self.assertIn("只保留主体", new_prompt)
        self.assertIn("严格无字", new_prompt)
        params = json.load(open(new_base + ".params.json", encoding="utf-8"))
        self.assertEqual(2, params["attempt"])
        self.assertEqual("ukiyoe-dock-new-task-2", params["nodeName"])
        calls = self._calls()
        creates = [c for c in calls if len(c) >= 2 and c[0] == "node" and c[1] == "create"]
        self.assertEqual(1, len(creates), calls)
        self.assertEqual("ukiyoe-dock-new-task-2", creates[0][2])
        gen_log = open(os.path.join(self.logs, "gen.log"), encoding="utf-8").read()
        self.assertIn("CORRUPT-PNG ukiyoe-dock-new-task-1", gen_log)
        self.assertIn("ALLOCATE-NEW dock-new-task", gen_log)

    def test_gen_all_does_not_skip_corrupt_png(self):
        base = os.path.join(self.raw, "ukiyoe-dock-new-task-1")
        with open(base + ".png", "wb") as f:
            f.write(b"broken")
        res = self._run([self.gen_all, "1", "dock-new-task"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        self.assertEqual(b"broken", open(base + ".png", "rb").read())
        new_png = os.path.join(self.raw, "ukiyoe-dock-new-task-2.png")
        self.assertTrue(os.path.exists(new_png))
        self.assertTrue(R.inspect_png(new_png)["ok"])
        batch = open(os.path.join(self.logs, "batch.log"), encoding="utf-8").read()
        self.assertIn("成功 ukiyoe-dock-new-task-2", batch)


if __name__ == "__main__":
    unittest.main()
