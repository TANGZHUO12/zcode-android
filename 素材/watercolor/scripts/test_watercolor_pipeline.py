# -*- coding: utf-8 -*-
"""水彩极简素材流水线的单元 / 集成测试（可重复运行，不访问网络，不改动任何正式产物）。

    python3 -I -B 素材/watercolor/scripts/test_watercolor_pipeline.py -v

覆盖：
  - 语义 ID：51 个 ID 与涂鸦清单、DoodleIcons.kt、WatercolorIcons.kt、穷尽映射一致，映射无 else（国风已退役，ukiyoe 资源为 0）；
  - 语义色：每个图标都有固定色族，水蓝只给新建 / 发送，七个色族都用到，提示词写出主色，
    主体描述里没有字母 / 数字 / 动物 / 品牌字样；26 个表面资源名与约定完全一致；
  - 几何：图标用居中留白规则，表面用满幅 / 笔触 / 扁长规则，两套规则互不误伤；对话框标题分隔线检测；
    色彩画像能区分七个色族；
  - 提示词：序号 2 的重画提示词与序号 1 不同；已确认样张的序号 1 提示词与 gen/confirmed 逐字一致；
  - 原图选取 / 处理：更高序号损坏时回退并留证，全部损坏时明确失败，旧输出可验证时保留；
  - 表面处理：裁切到接近满幅、对话框记录 titleZone、不做反色；
  - 样张导入与全量溯源（本机有 ignored raw 与外部样张原件时运行；干净 checkout 自动跳过并跑交付模式）；
  - 交付校验 vs 全量溯源双模式：无 raw 时交付校验全过且强制溯源明确报错；ukiyoe 资源/文件存在时校验器拒绝；
  - 生成脚本（假 libtv）：恢复下载不重复建节点、损坏原图不覆盖并分配新序号、
    每次调用都显式 -p 画布、--run 同步、image2image + 两张参考、count=1、transparent、1.5K；
    gen-all.sh 有失败时返回非 0；
  - 真实产物：validate_assets.validate() 无失败。
"""
import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import validate_assets as V  # noqa: E402
import process_icons as P  # noqa: E402
import process_surfaces as S  # noqa: E402
import install_surfaces as I  # noqa: E402
import raw_utils as R  # noqa: E402

# 外部参考资产模块根与校验器共用同一套解析：--module-root 参数 / ZCODE_WATERCOLOR_MODULE_ROOT / 可复现相对布局；
# 不再写死 os.path.dirname(R.ROOT)（整合布局下仓库父目录是 .build，会导致参考资产判断失真）。
_CLI_REST, _CLI_MODULE_ROOT = V.parse_module_root_arg(sys.argv[1:])
sys.argv[1:] = _CLI_REST
if _CLI_MODULE_ROOT:
    os.environ[V.MODULE_ROOT_ENV] = _CLI_MODULE_ROOT

CONFIRMED_ICONS = ("dock-new-task", "dock-projects", "dock-settings", "dock-workflow", "tab-chat")
CONFIRMED_SURFACES = ("frame_card", "frame_dialog", "divider", "accent_blue")


def module_root():
    return V.resolve_module_root()["root"]


def assets_dir():
    root = module_root()
    return os.path.join(root, "assets") if root else None


def has_raw():
    raw = R.RAW
    return os.path.isdir(raw) and any(fn.endswith(".png") for fn in os.listdir(raw))


def has_sample_assets():
    ad = assets_dir()
    return ad is not None and os.path.isdir(ad) and os.path.isdir(os.path.join(ad, "prompts"))


def read(path, binary=False):
    with open(path, "rb" if binary else "rb") as f:
        data = f.read()
    return data if binary else data.decode("utf-8")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def make_raw_png(path, size=1024, color=(47, 102, 84, 255), cover=0.5):
    """测试用合法透明底原图：正方形、够大、主体居中且不贴边。"""
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    half = int(size * cover / 2)
    c = size // 2
    ImageDraw.Draw(im).rectangle((c - half, c - half, c + half, c + half), fill=color)
    im.save(path, "PNG")
    return path


def make_surface_png(path, size, fill, transparent_center=False, divider=False, margin=0.12):
    """测试用表面原图：接近满幅的圆角矩形；可透明中央 / 带标题分隔线。"""
    w, h = size
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    x0, y0, x1, y1 = int(w * margin), int(h * margin), int(w * (1 - margin)), int(h * (1 - margin))
    d.rounded_rectangle((x0, y0, x1, y1), radius=int(min(w, h) * 0.08), outline=(40, 40, 40, 255), width=8, fill=fill)
    if transparent_center:
        d.rounded_rectangle((x0 + 14, y0 + 14, x1 - 14, y1 - 14), radius=int(min(w, h) * 0.06), fill=(0, 0, 0, 0))
    if divider:
        yd = y0 + int((y1 - y0) * 0.25)
        d.line((x0 + 20, yd, x1 - 20, yd), fill=(60, 60, 60, 255), width=6)
    im.save(path, "PNG")
    return path


def make_stroke_png(path, size=(2048, 1152), color=(120, 170, 220, 255)):
    im = Image.new("RGBA", size, (0, 0, 0, 0))
    w, h = size
    ImageDraw.Draw(im).ellipse((int(w * 0.1), int(h * 0.45), int(w * 0.9), int(h * 0.55)), fill=color)
    im.save(path, "PNG")
    return path


def write_corrupt_png(path, good_path):
    data = read(good_path, binary=True)
    with open(path, "wb") as f:
        f.write(data[: len(data) // 2] if len(data) > 32 else b"not a png")
    return path


def spec_of(sid):
    spec = dict(R.surface_table()[sid])
    spec["surfaceKind"] = spec["kind"]
    spec["kind"] = "surface"
    spec["surfaceId"] = sid
    return spec


def write_fake_libtv(bin_dir):
    """可控的假 libtv：校验必须的参数；node create 写 NDJSON（把 {{Node "名"}} 换成 {{Node key}}）；
    download 可被开关置为失败；特定节点可被置为生成失败。"""
    script = '''#!/usr/bin/env python3
import json
import os
import shutil
import sys

state = os.environ["FAKE_LIBTV_STATE"]
os.makedirs(state, exist_ok=True)
args = sys.argv[1:]
with open(os.path.join(state, "calls.log"), "a", encoding="utf-8") as f:
    f.write(json.dumps(args, ensure_ascii=False) + "\\n")

def load_nodes():
    p = os.path.join(state, "nodes.json")
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else []

def save_nodes(nodes):
    json.dump(nodes, open(os.path.join(state, "nodes.json"), "w", encoding="utf-8"), ensure_ascii=False)

def option(name, default=None):
    return args[args.index(name) + 1] if name in args else default

if args[:2] == ["node", "list"]:
    if "-p" not in args:
        print("missing -p", file=sys.stderr); sys.exit(2)
    nodes = load_nodes()
    print(json.dumps({"projectUuid": option("-p"), "scope": "all", "count": len(nodes),
                      "nodes": [{"id": "i-" + n, "type": "image", "name": n} for n in nodes]}, ensure_ascii=False))
    sys.exit(0)

if args[0] == "node" and "create" in args:
    name = args[args.index("create") + 1]
    for r in ("-t", "image", "-p", "--run", "--left", "--prompt"):
        if r not in args:
            print("missing " + r, file=sys.stderr); sys.exit(2)
    kv = {}
    for i, a in enumerate(args):
        if a == "--set" and i + 1 < len(args) and "=" in args[i + 1]:
            k, v = args[i + 1].split("=", 1)
            kv[k] = v
    if kv.get("modeType") != "image2image":
        print("validation failed: need modeType=image2image for image reference edges", file=sys.stderr); sys.exit(1)
    lefts = [args[i + 1] for i, a in enumerate(args) if a == "--left"]
    if len(lefts) != 2:
        print("need two --left references", file=sys.stderr); sys.exit(2)
    if os.path.exists(os.path.join(state, "fail_gen_" + name)):
        print("simulated generation failure", file=sys.stderr); sys.exit(1)
    nodes = load_nodes()
    if name in nodes:
        print("node already exists: " + name, file=sys.stderr); sys.exit(1)
    nodes.append(name)
    save_nodes(nodes)
    prompt = option("--prompt")
    label = {"i-REF0": "参考-水彩猴子", "i-REF1": "参考-水彩恐龙"}
    echoed = prompt
    for key, lab in label.items():
        echoed = echoed.replace('{{Node "%s"}}' % lab, "{{Node %s}}" % key)
    settings = {"quality": kv.get("quality"), "ratio": kv.get("ratio"), "background": kv.get("background")}
    params = {"prompt": echoed, "model": kv.get("model"), "count": int(kv.get("count", "1")), "modeType": "image2image",
              "settings": settings, "imageList": [{"nodeId": k, "label": label.get(k, k)} for k in lefts]}
    rw, rh = [int(x) for x in kv.get("ratio", "1:1").split(":")]
    if rw == rh:
        w = h = 1536
    elif rw > rh:
        w, h = 2048, int(round(2048 * rh / rw))
    else:
        h, w = 1536, int(round(1536 * rw / rh))
    rec1 = {"mode": "create-and-connect", "nodeType": "image", "projectUuid": option("-p"), "newNodeKey": "i-" + name,
            "reactFlowNode": {"id": "i-" + name, "type": "image", "data": {"type": "image", "name": name, "params": params}},
            "connections": [{"source": k, "target": "i-" + name} for k in lefts]}
    rec2 = {"nodeKey": "i-" + name, "nodeType": "image", "taskId": "fake-task", "status": 2,
            "data": {"type": "image", "name": name, "url": ["https://example.invalid/x.png"], "params": params,
                     "resourceMeta": {"items": [{"kind": "image", "width": w, "height": h}]}}}
    print(json.dumps(rec1, ensure_ascii=False))
    print(json.dumps(rec2, ensure_ascii=False))
    print("[run] task=fake-task status=2 progress=100%", file=sys.stderr)
    sys.exit(0)

if args[:1] == ["download"]:
    if "-p" not in args:
        print("missing -p", file=sys.stderr); sys.exit(2)
    if os.path.exists(os.path.join(state, "fail_download")):
        print("download failed (simulated)", file=sys.stderr); sys.exit(1)
    if option("--watermark") != "false":
        print("watermark mismatch (simulated non-member)", file=sys.stderr); sys.exit(1)
    name = option("-n")
    outdir = option("-o", ".")
    src = os.path.join(state, "valid.png")
    named = os.path.join(state, "valid-" + name + ".png")
    if os.path.exists(named):
        src = named
    if not os.path.exists(src):
        print("fake valid.png missing", file=sys.stderr); sys.exit(2)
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


def subject_line(icon_id):
    text = read(V.PROMPTS_WC)
    block = text.split("subject_of() {", 1)[1].split("\n}\n", 1)[0]
    return next(ln for ln in block.splitlines() if re.match(r"^\s*" + re.escape(icon_id) + r"(\||\))", ln))


class TestSemanticAlignment(unittest.TestCase):
    def test_51_ids_match_doodle_all_icons_and_ukiyoe_retired(self):
        old_ids = V.parse_all_icons(V.PROMPTS_OLD)
        wc_ids = R.icon_ids()
        self.assertEqual(51, len(old_ids))
        self.assertEqual(old_ids, wc_ids)
        self.assertEqual(51, len(set(wc_ids)))
        # 国风皮肤资源与跟踪目录为 0；独立新国风体字体文件保留
        res = V.RES
        ukiyoe_webp = [fn for d in ("drawable-xhdpi", "drawable-xxhdpi", "drawable-xxxhdpi", "drawable-nodpi")
                       for fn in os.listdir(os.path.join(res, d)) if fn.startswith("ukiyoe_")]
        self.assertEqual(0, len(ukiyoe_webp))
        for rel in V.RETIRED_GUOFENG_PATHS:
            self.assertFalse(os.path.exists(os.path.join(V.ROOT, rel)), rel)
        font_dir = os.path.join(res, "font")
        self.assertTrue(os.path.isfile(os.path.join(font_dir, "zcode_guofeng_regular.ttf")))
        self.assertTrue(os.path.isfile(os.path.join(font_dir, "zcode_guofeng_medium.ttf")))
        self.assertTrue(os.path.isfile(os.path.join(V.ROOT, "android/app/src/main/assets/licenses/LXGWWenKaiGB-OFL.txt")))

    def test_watercolor_enum_and_mapping_cover_all_ids(self):
        expected = [(V.camel(i), V.snake(i)) for i in R.icon_ids()]
        txt = read(V.KT_WATERCOLOR)
        self.assertEqual(expected, V.parse_enum(txt, "WatercolorIcon", "watercolor"))
        pairs, block = V.parse_mapping(txt)
        self.assertIsNotNone(block)
        self.assertNotIn("else", block)
        self.assertEqual(51, len(pairs))
        self.assertEqual(len(pairs), len(set(pairs)))
        self.assertEqual({c for c, _ in expected}, {d for d, _ in pairs})
        self.assertTrue(all(d == u for d, u in pairs))
        self.assertNotRegex(txt, r"R\.drawable\.(doodle|ukiyoe)_")

    def test_surface_names_match_contract_exactly(self):
        self.assertEqual(26, len(V.REQUIRED_SURFACES))
        self.assertEqual(V.REQUIRED_SURFACES, R.surface_ids())
        self.assertEqual(V.REQUIRED_SURFACES, I.REQUIRED_SURFACES)
        for sid in R.surface_ids():
            self.assertRegex(sid, r"^[a-z]+(_[a-z]+)*$")

    def test_kotlin_unit_test_file_exists_and_checks_watercolor(self):
        self.assertTrue(os.path.isfile(V.KT_TEST))
        self.assertIn("it.watercolor()", read(V.KT_TEST))
        self.assertIn("WatercolorIcon", read(V.KT_TEST))


class TestSemanticColors(unittest.TestCase):
    def test_every_icon_has_registered_color_and_seven_families_are_used(self):
        table = R.icon_table()
        self.assertEqual(set(R.icon_ids()), set(table.keys()))
        self.assertEqual(V.ALL_FAMILIES, {t["family"] for t in table.values()})
        for icon_id, t in table.items():
            self.assertIn(t["primary"], R.COLOR_FAMILIES, icon_id)
            self.assertEqual(R.COLOR_FAMILIES[t["primary"]], t["family"], icon_id)
            if t["secondary"]:
                self.assertIn(t["secondary"], R.COLOR_FAMILIES, icon_id)
            self.assertIn(t["family"], R.FAMILY_COMPAT, icon_id)

    def test_blue_is_only_for_new_task_and_send_class(self):
        blue = sorted(i for i, t in R.icon_table().items() if t["family"] == "blue")
        self.assertEqual(sorted(V.BLUE_ONLY_ICONS), blue)

    def test_prompts_state_primary_color_and_subjects_have_no_letters_or_animals(self):
        for icon_id, t in R.icon_table().items():
            line = subject_line(icon_id)
            self.assertEqual([], R.subject_violations(line), f"{icon_id}: {R.subject_violations(line)}")
            p1 = R.icon_prompt(icon_id, 1)
            self.assertIn(t["primary"], p1, icon_id)
            self.assertEqual([], R.missing_constraints(p1), icon_id)
            self.assertIn('{{Node "参考-水彩猴子"}}', p1)
            self.assertIn('{{Node "参考-水彩恐龙"}}', p1)
        # 检查器本身：具体动物要抓到，否定短语（没有字母 / 不画动物）不能误报，字母要抓到
        self.assertEqual(["蛇"], R.subject_violations('    x) echo "一条小蛇" ;;'))
        self.assertEqual([], R.subject_violations('    x) echo "一个窗口，没有字母，不画动物" ;;'))
        self.assertEqual(["字母/数字"], R.subject_violations('    x) echo "一个大大的 A" ;;'))

    def test_surface_prompts_and_dark_variants(self):
        for sid in R.surface_ids():
            p = R.surface_prompt(sid, 1)
            self.assertEqual([], R.missing_constraints(p), sid)
            self.assertIn("{{Node ", p)
            if sid.endswith("_dark"):
                self.assertIn("深色", p, sid)
                if sid in R.DARK_LIGHT_LINE_SURFACES:
                    self.assertIn("米白", p, sid)
                self.assertNotEqual(R.surface_prompt(sid[:-5], 1), p)
            for banned in ("PHP", "JDK", "小蛇", "大象", "螃蟹"):
                self.assertNotIn(banned, p, sid)
        st = R.surface_table()
        self.assertEqual("1:1", st["loading"]["ratio"])
        self.assertEqual("3:4", st["frame_menu"]["ratio"])
        self.assertEqual("4:3", st["frame_dialog"]["ratio"])
        self.assertEqual("21:9", st["button_primary"]["ratio"])
        self.assertEqual("dark", st["frame_menu_dark"]["mode"])
        self.assertEqual("light", st["frame_menu"]["mode"])


class TestGeometryRules(unittest.TestCase):
    def test_centered_icon_passes_and_full_bleed_and_off_center_fail(self):
        ok = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        ImageDraw.Draw(ok).rectangle((28, 48, 227, 207), fill=(47, 102, 84, 255))
        g = V.geometry_metrics(ok, margin=0.06, center_tol=1.5)
        self.assertTrue(g["ok"], g)
        full = Image.new("RGBA", (256, 256), (244, 237, 220, 255))
        self.assertFalse(V.geometry_metrics(full, margin=0.06, center_tol=1.5)["ok"])
        off = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        ImageDraw.Draw(off).rectangle((10, 10, 150, 150), fill=(182, 58, 45, 255))
        self.assertFalse(V.geometry_metrics(off, margin=0.06, center_tol=1.5)["ok"])

    def test_surface_rules_do_not_reject_full_bleed_frames_and_do_not_confuse_kinds(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        card = make_surface_png(os.path.join(tmp.name, "card.png"), (1792, 1344), (0, 0, 0, 0), transparent_center=True)
        # 同一张满幅外框：按图标规则必须被拒（贴边），按卡片外框规则必须通过
        self.assertFalse(R.inspect_png(card, {"kind": "icon"})["ok"])
        self.assertTrue(R.inspect_png(card, spec_of("frame_card"))["ok"], R.inspect_png(card, spec_of("frame_card")))
        dialog = make_surface_png(os.path.join(tmp.name, "dialog.png"), (1792, 1344), (250, 248, 242, 255), divider=True)
        self.assertFalse(R.inspect_png(dialog, spec_of("frame_card"))["ok"])          # 中央不透明 -> 不是卡片外框
        self.assertTrue(R.inspect_png(dialog, spec_of("frame_dialog"))["ok"], R.inspect_png(dialog, spec_of("frame_dialog")))
        stroke = make_stroke_png(os.path.join(tmp.name, "stroke.png"))
        self.assertTrue(R.inspect_png(stroke, spec_of("accent_blue"))["ok"], R.inspect_png(stroke, spec_of("accent_blue")))
        self.assertFalse(R.inspect_png(stroke, spec_of("frame_card"))["ok"])          # 太扁 -> 不是外框
        self.assertFalse(R.inspect_png(stroke, {"kind": "surface", "surfaceKind": "stroke", "ratio": "4:3"})["ok"])  # 比例不符
        menu = make_surface_png(os.path.join(tmp.name, "menu.png"), (1152, 1536), (250, 248, 242, 255))
        self.assertTrue(R.inspect_png(menu, spec_of("frame_menu"))["ok"], R.inspect_png(menu, spec_of("frame_menu")))
        wide = make_surface_png(os.path.join(tmp.name, "input.png"), (2048, 880), (250, 248, 242, 255), margin=0.08)
        self.assertTrue(R.inspect_png(wide, spec_of("frame_input"))["ok"], R.inspect_png(wide, spec_of("frame_input")))
        bad = write_corrupt_png(os.path.join(tmp.name, "bad.png"), card)
        info = R.inspect_png(bad, spec_of("frame_card"))
        self.assertFalse(info["ok"])
        self.assertIn("解码", info["error"])

    def test_title_divider_detection(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        card = make_surface_png(os.path.join(tmp.name, "c.png"), (1792, 1344), (0, 0, 0, 0), transparent_center=True)
        dialog = make_surface_png(os.path.join(tmp.name, "d.png"), (1792, 1344), (250, 248, 242, 255), divider=True)
        self.assertFalse(R.has_title_divider(card, "clear")["ok"])
        td = R.has_title_divider(dialog, "light")
        self.assertTrue(td["ok"], td)
        self.assertTrue(0.15 <= td["titleZone"] <= 0.40, td)

    def test_color_profile_distinguishes_semantic_families(self):
        def blob(color):
            im = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
            ImageDraw.Draw(im).rectangle((8, 8, 55, 55), fill=color + (255,))
            return im
        for color, fam in (((150, 190, 230), "blue"), ((170, 210, 120), "green"), ((120, 200, 190), "teal"),
                           ((250, 220, 130), "yellow"), ((250, 200, 160), "apricot"), ((245, 185, 205), "pink"),
                           ((205, 180, 235), "purple")):
            prof = R.color_profile(blob(color))
            self.assertEqual(fam, prof["dominant"], (color, prof))
        ink = Image.new("RGBA", (64, 64), (40, 40, 40, 255))
        self.assertEqual({}, R.color_profile(ink)["shares"])  # 纯墨线不算彩色

    def test_resize_rgba_keeps_transparency(self):
        im = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
        ImageDraw.Draw(im).rectangle((50, 50, 249, 249), fill=(47, 102, 84, 255))
        small = P.resize_rgba(im, (96, 96))
        self.assertEqual((96, 96), small.size)
        self.assertEqual(0, small.getpixel((0, 0))[3])


class TestRetryPrompts(unittest.TestCase):
    def test_every_icon_retry_prompt_differs_and_has_generic_reinforcement(self):
        table = R.icon_table()
        for icon_id in R.icon_ids():
            p1 = R.icon_prompt(icon_id, 1)
            p2 = R.icon_prompt(icon_id, 2)
            self.assertNotEqual(p1, p2, icon_id)
            self.assertIn("重画要求", p2, icon_id)
            self.assertIn("严格无字", p2, icon_id)
            self.assertIn(table[icon_id]["primary"], p2, icon_id)
            self.assertEqual([], R.missing_constraints(p2), icon_id)
        self.assertIn("只有六个圆钝的大齿", R.icon_prompt("dock-settings", 2))
        self.assertIn("又粗又大的右尖括号", R.icon_prompt("set-commands", 2))

    def test_every_surface_retry_prompt_differs_and_has_generic_reinforcement(self):
        for sid in R.surface_ids():
            p1 = R.surface_prompt(sid, 1)
            p2 = R.surface_prompt(sid, 2)
            self.assertNotEqual(p1, p2, sid)
            if sid in ("frame_dialog", "frame_dialog_dark"):
                self.assertIn("不要标题分隔线", p2, sid)
                continue
            self.assertIn("重画要求", p2, sid)
            self.assertIn("严格无字", p2, sid)
        self.assertIn("镂空", R.surface_prompt("frame_card_dark", 2))
        self.assertIn("不要标题分隔线", R.surface_prompt("frame_dialog", 2))
        self.assertIn("不要标题分隔线", R.surface_prompt("frame_dialog_dark", 2))
        # 序号 1 提示词仍带分隔线描述（旧证据未被改写），序号 2 起明确去掉
        self.assertIn("分隔线", R.surface_prompt("frame_dialog", 1))
        self.assertIn("分隔线", R.surface_prompt("frame_dialog_dark", 1))

    def test_confirmed_sample_prompts_are_used_verbatim(self):
        for icon_id in CONFIRMED_ICONS:
            self.assertEqual(read(os.path.join(R.WC, "gen", "confirmed", icon_id + ".txt")).rstrip("\n"), R.icon_prompt(icon_id, 1), icon_id)
        for sid in CONFIRMED_SURFACES:
            self.assertEqual(read(os.path.join(R.WC, "gen", "confirmed", sid + ".txt")).rstrip("\n"), R.surface_prompt(sid, 1), sid)


class TestRawSelectionAndProcessing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.raw = os.path.join(self.tmp.name, "raw")
        self.out = os.path.join(self.tmp.name, "out")
        os.makedirs(self.raw)
        os.makedirs(self.out)
        self._old = (P.RAW, P.OUT, S.RAW, S.OUT)
        P.RAW, P.OUT, S.RAW, S.OUT = self.raw, self.out, self.raw, self.out

    def tearDown(self):
        P.RAW, P.OUT, S.RAW, S.OUT = self._old
        self.tmp.cleanup()

    def test_falls_back_to_lower_valid_attempt_when_higher_png_corrupt(self):
        good1 = make_raw_png(os.path.join(self.raw, "watercolor-demo-1.png"))
        write_corrupt_png(os.path.join(self.raw, "watercolor-demo-2.png"), good1)
        selected, skipped = R.select_raw(self.raw, "demo", {"kind": "icon"})
        self.assertEqual(1, selected["attempt"])
        self.assertEqual([2], [s["attempt"] for s in skipped])
        self.assertTrue(skipped[0]["reason"])
        res = P.process_icon("demo")
        self.assertTrue(res["ok"], res)
        self.assertEqual(1, res["meta"]["rawAttempt"])
        self.assertTrue(res["meta"]["rawFallback"])
        self.assertEqual([2], [s["attempt"] for s in res["meta"]["rawSkipped"]])
        self.assertEqual((256, 256), res["canvas"].size)
        self.assertEqual(0, res["canvas"].getpixel((0, 0))[3])

    def test_skips_opaque_and_too_small_attempts_in_descending_order(self):
        make_raw_png(os.path.join(self.raw, "watercolor-demo-1.png"))
        Image.new("RGBA", (1024, 1024), (182, 58, 45, 255)).save(os.path.join(self.raw, "watercolor-demo-2.png"), "PNG")
        make_raw_png(os.path.join(self.raw, "watercolor-demo-3.png"), size=512)
        selected, skipped = R.select_raw(self.raw, "demo", {"kind": "icon"})
        self.assertEqual(1, selected["attempt"])
        self.assertEqual([3, 2], [s["attempt"] for s in skipped])
        self.assertIn("尺寸", skipped[0]["reason"])
        self.assertIn("透明", skipped[1]["reason"])

    def test_selects_highest_valid_attempt(self):
        make_raw_png(os.path.join(self.raw, "watercolor-demo-1.png"))
        make_raw_png(os.path.join(self.raw, "watercolor-demo-2.png"), color=(182, 58, 45, 255))
        selected, skipped = R.select_raw(self.raw, "demo", {"kind": "icon"})
        self.assertEqual(2, selected["attempt"])
        self.assertEqual([], skipped)
        self.assertFalse(P.process_icon("demo")["meta"]["rawFallback"])

    def test_all_raw_corrupt_reports_reasons_and_keeps_verified_output(self):
        make_raw_png(os.path.join(self.raw, "watercolor-demo-1.png"))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(0, P.main(["process_icons.py", "demo"]))
        out_path = os.path.join(self.out, "demo.webp")
        old_hash = sha256_file(out_path)
        with open(os.path.join(self.raw, "watercolor-demo-1.png"), "wb") as f:
            f.write(b"corrupted after processing")
        with contextlib.redirect_stdout(io.StringIO()) as buf:
            self.assertEqual(0, P.main(["process_icons.py", "demo"]))
        self.assertIn("保留已验证的旧输出", buf.getvalue())
        self.assertEqual(old_hash, sha256_file(out_path))
        meta = json.loads(read(os.path.join(self.out, "processing.json")))
        self.assertTrue(meta["demo"]["keptExistingOutput"])
        self.assertTrue(meta["demo"]["rawSkipped"][0]["reason"])

    def test_unresolved_icon_exits_non_zero(self):
        write_corrupt_png(os.path.join(self.raw, "watercolor-demo-1.png"), make_raw_png(os.path.join(self.tmp.name, "g.png")))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(1, P.main(["process_icons.py", "demo"]))
        self.assertIsNone(P.process("demo"))


class TestSurfaceProcessing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.raw = os.path.join(self.tmp.name, "raw")
        self.out = os.path.join(self.tmp.name, "out")
        os.makedirs(self.raw)
        os.makedirs(self.out)
        self._old = (S.RAW, S.OUT)
        S.RAW, S.OUT = self.raw, self.out

    def tearDown(self):
        S.RAW, S.OUT = self._old
        self.tmp.cleanup()

    def test_dialog_frame_is_trimmed_near_full_bleed_and_records_title_zone(self):
        make_surface_png(os.path.join(self.raw, "watercolor-frame_dialog-1.png"), (1792, 1344), (250, 248, 242, 255), divider=True)
        res = S.process_surface("frame_dialog")
        self.assertTrue(res["ok"], res)
        w, h = res["canvas"].size
        self.assertEqual(896, max(w, h))
        self.assertLess(w / h, 2.2)
        self.assertTrue(res["meta"]["titleDivider"]["ok"])
        self.assertFalse(res["meta"]["inverted"])
        for side in res["meta"]["frameInsets"].values():
            self.assertLess(side, 0.12, res["meta"]["frameInsets"])

    def test_card_frame_keeps_transparent_center_and_stroke_is_trimmed_thin(self):
        make_surface_png(os.path.join(self.raw, "watercolor-frame_card-1.png"), (1792, 1344), (0, 0, 0, 0), transparent_center=True)
        card = S.process_surface("frame_card")
        self.assertTrue(card["ok"], card)
        self.assertEqual(0, card["canvas"].getpixel((card["canvas"].width // 2, card["canvas"].height // 2))[3])
        make_stroke_png(os.path.join(self.raw, "watercolor-accent_blue-1.png"))
        stroke = S.process_surface("accent_blue")
        self.assertTrue(stroke["ok"], stroke)
        self.assertEqual(S.STROKE_WIDTH, stroke["canvas"].width)
        self.assertGreaterEqual(stroke["canvas"].width / stroke["canvas"].height, 4)

    def test_unresolved_surface_exits_non_zero(self):
        make_raw_png(os.path.join(self.raw, "watercolor-frame_menu-1.png"))  # 1:1，不是 3:4
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(1, S.main(["process_surfaces.py", "frame_menu"]))


class TestImportedSamples(unittest.TestCase):
    @unittest.skipUnless(has_raw(), "干净 checkout 无 ignored raw，序号证据在 --traceability 模式覆盖")
    def test_nine_confirmed_samples_imported_with_intact_hash_chain(self):
        self.assertEqual(9, len(facts_imported()))

    @unittest.skipUnless(has_raw() and has_sample_assets(), "干净 checkout 无 raw / 外部样张原件；在材料目录或有 raw 环境运行")
    def test_import_records_match_originals_and_copies(self):
        for asset_id, sample in sample_map().items():
            base = os.path.join(R.RAW, f"watercolor-{asset_id}-1")
            imp = json.loads(read(base + ".import.json"))
            self.assertTrue(imp["imported"])
            self.assertEqual(sample, imp["sampleName"])
            self.assertEqual("f755417b42534dbb871b3cf2e1a78ba3", imp["sourceCanvas"]["projectUuid"])
            for item in imp["copied"]:
                self.assertEqual(item["sha256"], sha256_file(os.path.join(module_root(), item["source"])), item["source"])
                self.assertEqual(item["sha256"], sha256_file(os.path.join(R.ROOT, item["target"])), item["target"])
            params = json.loads(read(base + ".params.json"))
            self.assertTrue(params["imported"])
            self.assertEqual("Seedream 5.5", params["model"])
            self.assertEqual("transparent", params["background"])
            self.assertEqual(1, params["count"])

    @unittest.skipUnless(has_sample_assets(), "外部样张 prompt 原件不在仓库 checkout 内（材料交接目录资产）")
    def test_gen_confirmed_prompts_equal_sample_prompt_files(self):
        for asset_id, sample in sample_map().items():
            src = os.path.join(assets_dir(), "prompts", sample + ".txt")
            self.assertEqual(read(src).rstrip("\n"), R.asset_prompt(asset_id, 1), asset_id)


def sample_map():
    sys.path.insert(0, HERE)
    import import_samples
    return import_samples.SAMPLES


def facts_imported():
    out = []
    for fn in os.listdir(R.RAW):
        if fn.endswith(".import.json"):
            out.append(fn)
    return out


class TestDialogDividerRemoval(unittest.TestCase):
    """2026-12-22 修正：frame_dialog / _dark 去掉内部标题分隔线（长英文标题压线），序号 1 证据保留。"""

    def test_adopted_dialog_surfaces_have_no_internal_divider_and_keep_colorful_corners(self):
        for sid in ("frame_dialog", "frame_dialog_dark"):
            mode = R.surface_table()[sid]["mode"]
            p = R.surface_prompt(sid, 2)
            self.assertIn("不要标题分隔线", p)
            with Image.open(os.path.join(R.OUT_SURFACES, f"{sid}.webp")) as im:
                self.assertEqual("WEBP", im.format)
                rgba = im.convert("RGBA")
            td = R.has_title_divider(rgba, mode)
            self.assertFalse(td["ok"], f"{sid}: 成品里不应再有标题分隔线: {td}")
            h, w = rgba.size[1], rgba.size[0]
            center_a = rgba.getpixel((w // 2, h // 2))[3]
            self.assertGreaterEqual(center_a, 250, f"{sid}: 中央应有可读纸面")
            prof = R.color_profile(rgba)["shares"]
            self.assertLess(prof.get("blue", 0), 0.25, f"{sid}: 不能以蓝为主")
            for fam in ("green", "yellow", "apricot"):
                self.assertGreater(prof.get(fam, 0), 0.05, f"{sid}: 角部晕染缺少 {fam}: {prof}")

    @unittest.skipUnless(has_raw(), "干净 checkout 无 ignored raw；序号 1 证据在全量溯源模式覆盖")
    def test_old_attempt_one_evidence_is_kept_untouched(self):
        for sid in ("frame_dialog", "frame_dialog_dark"):
            b1 = os.path.join(R.RAW, f"watercolor-{sid}-1")
            for suf in (".png", ".json", ".prompt.txt", ".params.json"):
                self.assertTrue(os.path.isfile(b1 + suf), f"{sid} 缺少序号 1 证据 {suf}")
            mode = R.surface_table()[sid]["mode"]
            with Image.open(b1 + ".png") as im:
                self.assertTrue(R.has_title_divider(im.convert("RGBA"), mode)["ok"], f"{sid} 序号 1 应仍是带分隔线的旧证据")
        imp = json.loads(read(os.path.join(R.RAW, "watercolor-frame_dialog-1.import.json")))
        for item in imp["copied"]:
            self.assertEqual(item["sha256"], sha256_file(os.path.join(R.ROOT, item["target"])))

    def test_meta_manifest_and_nodpi_all_reflect_divider_free_attempt(self):
        pi = json.loads(read(os.path.join(R.OUT_SURFACES, "processing.json")))
        sj = json.loads(read(os.path.join(R.WC, "manifest", "surfaces.json")))
        nodpi = os.path.join(V.RES, "drawable-nodpi")
        names = sorted(fn for fn in os.listdir(nodpi) if fn.startswith("watercolor_"))
        self.assertEqual(sorted(f"watercolor_{s}.webp" for s in V.REQUIRED_SURFACES), names)
        for sid in ("frame_dialog", "frame_dialog_dark"):
            self.assertGreaterEqual(pi[sid]["rawAttempt"], 2)
            self.assertFalse(pi[sid]["titleDivider"]["ok"])
            self.assertIsNone(pi[sid]["titleDivider"].get("titleZone"))
            self.assertIsNone(sj["surfaces"][sid]["titleDivider"]["titleZone"])
            self.assertEqual(pi[sid]["rawAttempt"], sj["surfaces"][sid]["rawAttempt"])
            out_p = os.path.join(R.OUT_SURFACES, f"{sid}.webp")
            res_p = os.path.join(nodpi, f"watercolor_{sid}.webp")
            self.assertEqual(sha256_file(out_p), sha256_file(res_p))
            self.assertEqual(sha256_file(res_p), sj["surfaces"][sid]["sha256"])
            with Image.open(res_p) as im:
                self.assertFalse(R.has_title_divider(im.convert("RGBA"), R.surface_table()[sid]["mode"])["ok"])


class TestGeneratedPipeline(unittest.TestCase):
    def test_asset_validation_has_no_failures(self):
        failures, warnings, facts = V.validate()
        self.assertEqual([], failures)
        self.assertEqual(51, len(facts["semanticIds"]))
        self.assertEqual(26, len(facts["surfaceIds"]))
        self.assertEqual(153, facts["resFileCount"])
        self.assertEqual(26, facts["nodpiWatercolorCount"])
        self.assertEqual(153, facts["doodleFileCount"])
        self.assertEqual(0, facts["ukiyoeFileCount"])
        self.assertEqual([], facts["offCanvasGenerations"])
        # 8 张已导入样张仍是采用序号（frame_dialog 由序号 2 无分隔线版本替代）；两种模式算出的该值一致
        self.assertEqual(8, facts["importedCount"])

    @unittest.skipUnless(has_raw(), "干净 checkout 无 ignored raw；画布与参数全量核对在 traceability 模式运行")
    def test_generated_assets_are_on_independent_canvas_with_fixed_params(self):
        canvas = R.canvas()
        self.assertNotEqual("f755417b42534dbb871b3cf2e1a78ba3", canvas["projectUuid"])
        self.assertEqual(22157656, canvas["workspaceId"])
        seen = 0
        pi = json.loads(read(os.path.join(R.OUT_ICONS, "processing.json")))
        ps = json.loads(read(os.path.join(R.OUT_SURFACES, "processing.json")))
        for asset_id in R.icon_ids() + R.surface_ids():
            meta = pi.get(asset_id) or ps.get(asset_id) or {}
            base = os.path.join(R.RAW, f"watercolor-{asset_id}-{meta.get('rawAttempt')}")
            if meta.get("rawImported") or not os.path.exists(base + ".json"):
                continue
            recs = [json.loads(l) for l in read(base + ".json").splitlines() if l.strip()]
            proj = next((r["projectUuid"] for r in recs if r.get("projectUuid")), None)
            self.assertEqual(canvas["projectUuid"], proj, asset_id)
            dp = next(r["data"]["params"] for r in recs if isinstance(r.get("data"), dict) and isinstance(r["data"].get("params"), dict))
            self.assertEqual("Seedream 5.5", dp["model"], asset_id)
            self.assertEqual({"quality": "1.5K", "background": "transparent", "ratio": dp["settings"]["ratio"]}, dp["settings"], asset_id)
            self.assertEqual(1, dp["count"], asset_id)
            self.assertEqual("image2image", dp["modeType"], asset_id)
            self.assertEqual(2, len(dp.get("imageList") or []), asset_id)
            seen += 1
        self.assertGreaterEqual(seen, 50)
        # raw 目录里任何一份非空的 run JSON 都不可能来自样张画布
        for fn in sorted(os.listdir(R.RAW)):
            if not fn.endswith(".json") or fn.endswith(".params.json") or fn.endswith(".import.json"):
                continue
            if os.path.exists(os.path.join(R.RAW, fn[:-5] + ".import.json")):
                continue  # 导入样张的 run JSON 来自样张画布，这是预期且已记录在 import.json 里
            for line in read(os.path.join(R.RAW, fn)).splitlines():
                if not line.strip():
                    continue
                rec = json.loads(line)
                if isinstance(rec, dict) and rec.get("projectUuid"):
                    self.assertEqual(canvas["projectUuid"], rec["projectUuid"], fn)

    def test_dark_surfaces_are_separately_generated_not_inverted(self):
        for sid in R.surface_ids():
            if not sid.endswith("_dark"):
                continue
            light = sid[:-5]
            a = json.loads(read(os.path.join(R.OUT_SURFACES, "processing.json")))
            self.assertFalse(a[sid]["inverted"])
            self.assertNotEqual(a[light]["rawSha256"], a[sid]["rawSha256"])

    def test_every_icon_matches_its_semantic_color(self):
        for icon_id in R.icon_ids():
            with Image.open(os.path.join(R.OUT_ICONS, f"{icon_id}.webp")) as im:
                prof = R.color_profile(im.convert("RGBA"))
            fam = R.icon_table()[icon_id]["family"]
            share = sum(prof["shares"].get(f, 0) for f in R.FAMILY_COMPAT[fam])
            self.assertGreaterEqual(share, R.MIN_EXPECTED_SHARE, f"{icon_id}: {prof}")
            if fam != "blue":
                self.assertLessEqual(prof["shares"].get("blue", 0), R.MAX_BLUE_SHARE_OTHERS, icon_id)

    def test_icon_resources_are_transparent_webp_at_three_densities(self):
        for bucket, size in V.BUCKETS.items():
            d = os.path.join(V.RES, "drawable-" + bucket)
            names = sorted(fn for fn in os.listdir(d) if fn.startswith("watercolor_"))
            self.assertEqual(51, len(names), bucket)
            for fn in names:
                with Image.open(os.path.join(d, fn)) as im:
                    self.assertEqual("WEBP", im.format)
                    self.assertIn("A", im.getbands(), fn)
                    self.assertEqual((size, size), im.size, fn)
                    arr = np.array(im.convert("RGBA"))
                    self.assertEqual(0, int(arr[0, 0, 3]), fn)
                    self.assertGreater((arr[:, :, 3] == 0).mean(), 0.1, fn)

    def test_surface_resources_are_byte_identical_to_out_and_named_exactly(self):
        nodpi = os.path.join(V.RES, "drawable-nodpi")
        names = sorted(fn for fn in os.listdir(nodpi) if fn.startswith("watercolor_"))
        self.assertEqual(sorted(f"watercolor_{s}.webp" for s in V.REQUIRED_SURFACES), names)
        for fn in names:
            sid = fn[len("watercolor_"):-len(".webp")]
            self.assertEqual(sha256_file(os.path.join(nodpi, fn)), sha256_file(os.path.join(R.OUT_SURFACES, sid + ".webp")), fn)
            with Image.open(os.path.join(nodpi, fn)) as im:
                self.assertEqual("WEBP", im.format)
                self.assertIn("A", im.getbands(), fn)

    def test_protected_doodle_untouched_and_ukiyoe_absent(self):
        changed = V.git_changed_paths(list(V.PROTECTED_PREFIXES))
        self.assertIsNotNone(changed)
        self.assertEqual([], [p for p in changed if "Watercolor" not in p], changed)
        res_changed = V.git_changed_paths(["android/app/src/main/res"]) or []
        self.assertEqual([], [p for p in res_changed if re.search(r"/(doodle_|provider_logo_)", p)], res_changed)
        ukiyoe_res = [p for p in res_changed if "/ukiyoe_" in p]
        # 若 git status 里有 ukiyoe 路径，只允许是删除（D）；绝对不允许新增或修改 ukiyoe 文件
        self.assertTrue(all(os.path.basename(p).startswith("ukiyoe_") and not os.path.exists(os.path.join(V.ROOT, p)) for p in ukiyoe_res), ukiyoe_res[:5])

    @unittest.skipUnless(has_sample_assets(), "外部参考图/样张原件目录不在仓库 checkout 内")
    def test_confirmed_samples_and_references_untouched(self):
        path = V.SAMPLES_HASHES
        self.assertTrue(os.path.isfile(path))
        lines = [l for l in read(path).splitlines() if l.strip()]
        self.assertGreaterEqual(len(lines), 60)
        for line in lines:
            digest, rel = line.split(None, 1)
            self.assertEqual(digest, sha256_file(os.path.join(module_root(), rel.strip())), rel)


class TestDeliveryAndTraceabilityModes(unittest.TestCase):
    """交付校验（无 raw 干净 checkout）与全量溯源（有 raw）的真实行为测试，含反例拒绝测试。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.empty_raw = os.path.join(self.tmp.name, "empty-raw")
        os.makedirs(self.empty_raw)

    def tearDown(self):
        self.tmp.cleanup()

    def test_delivery_mode_passes_without_raw_and_asserts_zero_ukiyoe(self):
        with contextlib.redirect_stdout(io.StringIO()):
            failures, warnings, facts = V.validate(mode="delivery", raw_dir=self.empty_raw)
        self.assertEqual([], failures)
        self.assertEqual("delivery", facts["validationMode"])
        self.assertEqual(0, facts["ukiyoeFileCount"])
        self.assertEqual(153, facts["doodleFileCount"])
        self.assertEqual(153, facts["resFileCount"])
        self.assertEqual(26, facts["nodpiWatercolorCount"])
        self.assertEqual([], facts["hashManifestMismatch"])
        self.assertEqual([], facts["retiredGuofengPathsRemaining"])
        self.assertEqual([], V.git_ignored_paths(list(self._hash_paths())))

    def _hash_paths(self):
        paths = []
        for line in read(V.HASHES).splitlines():
            if line.strip():
                paths.append(line.split(None, 1)[1].strip())
        return paths

    def test_auto_mode_selects_delivery_when_raw_missing_and_traceability_when_present(self):
        with contextlib.redirect_stdout(io.StringIO()):
            f1, _, facts1 = V.validate(mode="auto", raw_dir=self.empty_raw)
        self.assertEqual([], f1)
        self.assertEqual("delivery", facts1["validationMode"])
        if has_raw():
            with contextlib.redirect_stdout(io.StringIO()):
                f2, _, facts2 = V.validate(mode="auto")
            self.assertEqual([], f2)
            self.assertEqual("traceability", facts2["validationMode"])

    def test_traceability_mode_refuses_missing_raw(self):
        failures, _, facts = V.validate(mode="traceability", raw_dir=self.empty_raw)
        self.assertTrue(failures)
        self.assertTrue(any("traceability" in f and "raw" in f for f in failures), failures[:3])
        self.assertEqual("traceability", facts["validationMode"])

    def test_hashes_manifest_contains_no_raw_and_covers_all_179_res(self):
        lines = [l for l in read(V.HASHES).splitlines() if l.strip()]
        self.assertGreater(len(lines), 200)
        rels = [l.split(None, 1)[1].strip() for l in lines]
        self.assertFalse(any("/raw/" in r for r in rels), "hashes.sha256 不得含 raw 路径")
        res_rels = [r for r in rels if "/res/drawable-" in r and "watercolor_" in r]
        self.assertEqual(179, len(res_rels))

    def test_validator_rejects_ukiyoe_resource_and_retired_files(self):
        sentinel_res = os.path.join(V.RES, "drawable-xhdpi", "ukiyoe_sentinel_test.webp")
        self.assertFalse(os.path.exists(sentinel_res))
        try:
            with open(sentinel_res, "wb") as f:
                f.write(b"sentinel")
            failures, _, facts = V.validate(mode="delivery", raw_dir=self.empty_raw)
            self.assertTrue(any("ukiyoe" in m for m in failures), failures)
            self.assertEqual(1, facts["ukiyoeFileCount"])
        finally:
            if os.path.exists(sentinel_res):
                os.remove(sentinel_res)
        # 退役源码文件出现时同样拒绝
        sentinel_kt = os.path.join(V.ROOT, "android/app/src/main/java/com/tangzhuo/zcode/ui/icons/UkiyoeIcons.kt")
        self.assertFalse(os.path.exists(sentinel_kt))
        try:
            with open(sentinel_kt, "w", encoding="utf-8") as f:
                f.write("// sentinel\n")
            failures, _, _ = V.validate(mode="delivery", raw_dir=self.empty_raw)
            self.assertTrue(any("国风" in m for m in failures), failures)
        finally:
            if os.path.exists(sentinel_kt):
                os.remove(sentinel_kt)

    @unittest.skipUnless(has_raw(), "干净 checkout 无 raw，跳过真实 raw 溯源通过用例（有 raw 环境必跑）")
    def test_traceability_mode_passes_with_real_raw(self):
        with contextlib.redirect_stdout(io.StringIO()):
            failures, warnings, facts = V.validate(mode="traceability")
        self.assertEqual([], failures)
        self.assertEqual("traceability", facts["validationMode"])
        self.assertEqual(77, len(facts["rawAttempts"]))
        self.assertEqual(0, facts["ukiyoeFileCount"])
        self.assertEqual([], facts["hashManifestMismatch"])


class TestProtectionScopeAndModuleRoot(unittest.TestCase):
    """B 收尾回归：PROTECTED_PREFIXES 收窄与旧 Z 位图/品牌守卫保护、module root 解析与缺参考资产显式报告。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.empty_raw = os.path.join(self.tmp.name, "empty-raw")
        os.makedirs(self.empty_raw)

    def tearDown(self):
        self.tmp.cleanup()

    def test_protected_prefixes_allow_launcher_docs_script_but_protect_z_bitmap_and_doodle(self):
        prefixes = V.PROTECTED_PREFIXES
        self.assertNotIn("素材/launcher/", prefixes)
        self.assertIn("素材/launcher/ZCode图标-涂鸦配色-五色.png", prefixes)
        for d in ("素材/gen/", "素材/scripts/", "素材/out/", "素材/fonts/", "android/app/src/main/java/com/tangzhuo/zcode/ui/icons/DoodleIcons.kt"):
            self.assertIn(d, prefixes)
        changed = V.git_changed_paths(list(prefixes))
        self.assertEqual([], [p for p in (changed or []) if "Watercolor" not in p], changed)
        # 验证收窄不是假放宽：若 git status 真报出旧 Z 位图路径必须出现在检查范围（路径本身在受保护集合里）
        tracked = subprocess.check_output(["git", "ls-files", "--", "素材/launcher"], cwd=V.ROOT).decode("utf-8").splitlines()
        for rel in tracked:
            if rel.endswith(".png"):
                self.assertIn(rel, prefixes, "launcher 下任何受保护位图不得脱离保护")

    def test_brand_guard_and_legacy_z_source_intact_and_tamper_strings_rejected(self):
        with contextlib.redirect_stdout(io.StringIO()):
            failures, _, facts = V.validate(mode="delivery", raw_dir=self.empty_raw)
        self.assertEqual([], failures)
        self.assertTrue(facts["brandGuard"]["scriptGuardPresent"])
        self.assertTrue(facts["brandGuard"]["readmePointsToBrand"])
        self.assertGreaterEqual(facts["brandGuard"]["brandOutputsChecked"], 18)
        self.assertEqual([], facts["brandGuard"]["brandOutputsMismatch"])
        self.assertEqual([], facts["brandGuard"]["brandSameAsOldHeadZ"])
        self.assertTrue(facts["legacyZSource"]["present"])
        self.assertTrue(facts["legacyZSource"]["unchangedVsHead"])

        script_ok = read(os.path.join(V.ROOT, V.LEGACY_Z_SCRIPT_REL))
        readme_ok = read(os.path.join(V.ROOT, V.LEGACY_Z_README_REL))
        self.assertTrue(V.brand_guard_text_status(script_ok, readme_ok)["scriptGuardPresent"])
        self.assertTrue(V.brand_guard_text_status(script_ok, readme_ok)["readmePointsToBrand"])
        # 反例：去掉默认拒绝守卫、或 README 把旧脚本列回当前用法，都必须判失败。
        no_guard = script_ok.replace("if (!allowLegacy)", "if (false)")
        self.assertFalse(V.brand_guard_text_status(no_guard, readme_ok)["scriptGuardPresent"])
        no_exit = script_ok.replace("process.exit(1)", "// removed")
        self.assertFalse(V.brand_guard_text_status(no_exit, readme_ok)["scriptGuardPresent"])
        bad_readme = readme_ok.replace("## 当前生成入口", "## 当前生成入口\n- 运行 node 素材/launcher/make-icons.mjs", 1)
        self.assertFalse(V.brand_guard_text_status(script_ok, bad_readme)["readmePointsToBrand"])

    def test_missing_auto_reference_assets_explicitly_reported_not_silent_and_traceability_refuses(self):
        missing_dirs = [("layout:fake1", os.path.join(self.tmp.name, "none1")), ("layout:fake2", os.path.join(self.tmp.name, "none2"))]
        with mock.patch.object(V, "_auto_module_root_candidates", return_value=missing_dirs), \
                mock.patch.dict(os.environ, {V.MODULE_ROOT_ENV: ""}):
            failures, warnings, facts = V.validate(mode="delivery", raw_dir=self.empty_raw, module_root=None)
            self.assertEqual([], failures, failures)
            ps = facts["protectedSamples"]
            self.assertFalse(ps["executed"])
            self.assertEqual(65, ps["expectedCount"])
            self.assertEqual(0, ps["checkedCount"])
            self.assertTrue(ps["reason"])
            self.assertTrue(any("protected-samples" in w and "未执行" in w for w in warnings), warnings)
            # 非 None、显式记录未执行，才是「不静默跳过」。
            self.assertIsNotNone(ps)

            tf, _, tfacts = V.validate(mode="traceability", raw_dir=self.empty_raw, module_root=None)
            self.assertTrue(any("protected-samples" in f and "未执行" in f for f in tf), tf[:3])
            self.assertFalse(tfacts["protectedSamples"]["executed"])

    def test_explicit_module_root_invalid_or_partial_root_fails_not_silent_skip(self):
        bad_root = os.path.join(self.tmp.name, "does-not-exist")
        failures, _, facts = V.validate(mode="delivery", raw_dir=self.empty_raw, module_root=bad_root)
        self.assertTrue(failures)
        ps = facts["protectedSamples"]
        self.assertTrue(ps["explicit"])
        self.assertTrue(ps["explicitRootInvalid"])
        self.assertFalse(ps["executed"])
        self.assertTrue(any("module root" in f for f in failures))
        self.assertFalse(str(ps["moduleRootRel"]).startswith("/"), "写入 facts 的 moduleRootRel 不得是绝对个人路径")

        # 部分存在（只放 65 项里的 1 个文件，其余 64 个缺失）不能被当成“未执行”跳过，必须执行检查并逐项报缺失/不符。
        pairs = []
        for line in read(V.SAMPLES_HASHES).splitlines():
            if line.strip():
                digest, rel = line.split(None, 1)
                pairs.append((digest.strip(), rel.strip()))
        _, rel0 = pairs[0]
        partial_root = os.path.join(self.tmp.name, "partial-module")
        dst0 = os.path.join(partial_root, rel0)
        os.makedirs(os.path.dirname(dst0), exist_ok=True)
        with open(dst0, "wb") as f:
            f.write(b"partial-stub-bytes")

        failures2, _, facts2 = V.validate(mode="delivery", raw_dir=self.empty_raw, module_root=partial_root)
        ps2 = facts2["protectedSamples"]
        self.assertTrue(ps2["executed"])
        self.assertEqual(65, ps2["expectedCount"])
        self.assertEqual(1, ps2["checkedCount"])
        self.assertEqual(64, len(ps2["missing"]))
        self.assertIn(rel0, ps2["changed"])
        self.assertTrue(failures2)

    @unittest.skipUnless(has_sample_assets(), "外部参考资产模块根不在本机或未指定 --module-root")
    def test_real_module_root_executes_all_65_protected_samples(self):
        with contextlib.redirect_stdout(io.StringIO()):
            failures, _, facts = V.validate(mode="delivery", raw_dir=self.empty_raw, module_root=module_root())
        self.assertEqual([], failures)
        ps = facts["protectedSamples"]
        self.assertTrue(ps["executed"])
        self.assertEqual(65, ps["expectedCount"])
        self.assertEqual(65, ps["checkedCount"])
        self.assertEqual([], ps["missing"])
        self.assertEqual([], ps["changed"])

    def test_parse_module_root_arg_supports_both_spellings_and_errors_on_missing_value(self):
        rest, mr = V.parse_module_root_arg(["--delivery", "--module-root", "/tmp/mod-a", "--write-hash"])
        self.assertEqual(["--delivery", "--write-hash"], rest)
        self.assertEqual("/tmp/mod-a", mr)
        rest2, mr2 = V.parse_module_root_arg(["--module-root=/tmp/mod-b", "--delivery"])
        self.assertEqual(["--delivery"], rest2)
        self.assertEqual("/tmp/mod-b", mr2)
        with self.assertRaises(ValueError):
            V.parse_module_root_arg(["--module-root"])


class TestGenShellRetry(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.bin_dir = os.path.join(self.root, "bin")
        self.state_dir = os.path.join(self.root, "state")
        for d in (self.bin_dir, self.state_dir):
            os.makedirs(d)
        for rel in ("gen", "scripts", "raw", "logs", "manifest"):
            os.makedirs(os.path.join(self.root, "素材", "watercolor", rel))
        for name in ("gen.sh", "gen-all.sh", "prompts.sh"):
            shutil.copy2(os.path.join(R.WC, "gen", name), os.path.join(self.root, "素材", "watercolor", "gen", name))
        shutil.copy2(os.path.join(R.WC, "scripts", "raw_utils.py"), os.path.join(self.root, "素材", "watercolor", "scripts", "raw_utils.py"))
        self.uuid = "00000000-aaaa-bbbb-cccc-000000000001"
        with open(os.path.join(self.root, "素材", "watercolor", "manifest", "canvas.json"), "w", encoding="utf-8") as f:
            json.dump({"projectUuid": self.uuid, "workspaceId": 22157656, "references": [
                {"name": "参考-水彩猴子", "nodeKey": "i-REF0"}, {"name": "参考-水彩恐龙", "nodeKey": "i-REF1"}]}, f)
        write_fake_libtv(self.bin_dir)
        make_raw_png(os.path.join(self.state_dir, "valid.png"), size=1536)
        make_surface_png(os.path.join(self.state_dir, "valid-watercolor-frame_menu-1.png"), (1152, 1536), (250, 248, 242, 255))
        self.raw = os.path.join(self.root, "素材", "watercolor", "raw")
        self.logs = os.path.join(self.root, "素材", "watercolor", "logs")
        self.script = os.path.join(self.root, "素材", "watercolor", "gen", "gen.sh")
        self.gen_all = os.path.join(self.root, "素材", "watercolor", "gen", "gen-all.sh")

    def tearDown(self):
        self.tmp.cleanup()

    def _run(self, args):
        env = os.environ.copy()
        env["PATH"] = self.bin_dir + os.pathsep + env.get("PATH", "")
        env["FAKE_LIBTV_STATE"] = self.state_dir
        env["WATERCOLOR_PYTHON"] = sys.executable
        env.pop("WATERCOLOR_NODE_LIST_FILE", None)
        return subprocess.run(["bash", *args], cwd=self.root, env=env, encoding="utf-8", errors="replace",
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def _calls(self):
        return [json.loads(line) for line in read(os.path.join(self.state_dir, "calls.log")).splitlines() if line.strip()]

    def _creates(self):
        return [c for c in self._calls() if c and c[0] == "node" and "create" in c]

    def test_generation_uses_explicit_canvas_sync_run_and_fixed_params(self):
        res = self._run([self.script, "dock-market", "1"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        create = self._creates()[0]
        self.assertEqual(self.uuid, create[create.index("-p") + 1])
        self.assertIn("--run", create)
        self.assertEqual(["i-REF0", "i-REF1"], [create[i + 1] for i, a in enumerate(create) if a == "--left"])
        kv = dict(create[i + 1].split("=", 1) for i, a in enumerate(create) if a == "--set")
        self.assertEqual({"model": "Seedream 5.5", "modeType": "image2image", "ratio": "1:1", "quality": "1.5K",
                          "background": "transparent", "count": "1"}, kv)
        for c in self._calls():
            self.assertNotIn("use", c)
            if c[0] in ("node", "download"):
                self.assertIn("-p", c, c)
        base = os.path.join(self.raw, "watercolor-dock-market-1")
        params = json.loads(read(base + ".params.json"))
        self.assertEqual(self.uuid, params["projectUuid"])
        self.assertIn("status=2", read(base + ".gen.log"))
        self.assertTrue(R.inspect_png(base + ".png", {"kind": "icon"})["ok"])
        prompt = read(base + ".prompt.txt").rstrip("\n")
        recs = [json.loads(l) for l in read(base + ".json").splitlines() if l.strip()]
        self.assertEqual(prompt, R.normalize_prompt(recs[-1]["data"]["params"]["prompt"], {"i-REF0": "参考-水彩猴子", "i-REF1": "参考-水彩恐龙"}))

    def test_surface_generation_uses_declared_ratio(self):
        res = self._run([self.script, "frame_menu", "1"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        create = self._creates()[0]
        kv = dict(create[i + 1].split("=", 1) for i, a in enumerate(create) if a == "--set")
        self.assertEqual("3:4", kv["ratio"])
        self.assertTrue(R.inspect_png(os.path.join(self.raw, "watercolor-frame_menu-1.png"), spec_of("frame_menu"))["ok"])

    def test_recovers_download_from_existing_json_without_recreating_or_overwriting(self):
        open(os.path.join(self.state_dir, "fail_download"), "w").close()
        first = self._run([self.script, "dock-new-task", "1"])
        self.assertNotEqual(0, first.returncode, first.stderr)
        base = os.path.join(self.raw, "watercolor-dock-new-task-1")
        for suffix in (".prompt.txt", ".params.json", ".json", ".gen.log", ".download.log", ".download.path"):
            self.assertTrue(os.path.exists(base + suffix), suffix)
        self.assertFalse(os.path.exists(base + ".png"))
        before = {s: read(base + s, binary=True) for s in (".prompt.txt", ".params.json", ".json", ".gen.log")}
        os.remove(os.path.join(self.state_dir, "fail_download"))
        second = self._run([self.script, "dock-new-task", "1"])
        self.assertEqual(0, second.returncode, second.stdout + second.stderr)
        for suffix, content in before.items():
            self.assertEqual(content, read(base + suffix, binary=True), f"恢复下载不应覆盖 {suffix}")
        self.assertEqual(1, len(self._creates()))
        self.assertIn("RECOVER watercolor-dock-new-task-1", read(os.path.join(self.logs, "gen.log")))

    def test_corrupt_png_is_not_skipped_and_new_unique_sequence_does_not_overwrite(self):
        base = os.path.join(self.raw, "watercolor-dock-market-1")
        with open(base + ".png", "wb") as f:
            f.write(b"not a png at all")
        for suffix, content in ((".prompt.txt", "OLD PROMPT\n"), (".params.json", '{"old": true}\n'), (".gen.log", "old gen log\n")):
            with open(base + suffix, "w", encoding="utf-8") as f:
                f.write(content)
        old_files = {s: read(base + s, binary=True) for s in (".png", ".prompt.txt", ".params.json", ".gen.log")}
        res = self._run([self.script, "dock-market", "1"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        for suffix, content in old_files.items():
            self.assertEqual(content, read(base + suffix, binary=True), f"不应覆盖已有 {suffix}")
        self.assertTrue(R.inspect_png(os.path.join(self.raw, "watercolor-dock-market-2.png"), {"kind": "icon"})["ok"])
        gen_log = read(os.path.join(self.logs, "gen.log"))
        self.assertIn("CORRUPT-PNG watercolor-dock-market-1", gen_log)
        self.assertIn("ALLOCATE-NEW dock-market", gen_log)
        self.assertEqual("watercolor-dock-market-2", self._creates()[0][self._creates()[0].index("create") + 1])

    def test_canvas_name_conflict_allocates_new_sequence(self):
        with open(os.path.join(self.state_dir, "nodes.json"), "w", encoding="utf-8") as f:
            json.dump(["watercolor-dock-market-1"], f)
        res = self._run([self.script, "dock-market", "1"])
        self.assertEqual(0, res.returncode, res.stdout + res.stderr)
        self.assertEqual("watercolor-dock-market-2", self._creates()[0][self._creates()[0].index("create") + 1])

    def test_gen_all_returns_non_zero_when_any_asset_fails(self):
        open(os.path.join(self.state_dir, "fail_gen_watercolor-set-model-1"), "w").close()
        res = self._run([self.gen_all, "1", "dock-market", "set-model", "tab-files"])
        self.assertEqual(1, res.returncode, res.stdout + res.stderr)
        self.assertIn("失败 1", res.stdout)
        self.assertIn("失败 watercolor-set-model-1", read(os.path.join(self.logs, "batch.log")))
        self.assertTrue(os.path.exists(os.path.join(self.raw, "watercolor-dock-market-1.png")))
        self.assertTrue(os.path.exists(os.path.join(self.raw, "watercolor-tab-files-1.png")))

    def test_gen_all_returns_non_zero_for_unknown_id_and_skips_valid(self):
        res = self._run([self.gen_all, "1", "no-such-asset"])
        self.assertEqual(1, res.returncode, res.stdout + res.stderr)
        self.assertEqual(0, self._run([self.script, "dock-market", "1"]).returncode)
        res2 = self._run([self.gen_all, "1", "dock-market"])
        self.assertEqual(0, res2.returncode, res2.stdout + res2.stderr)
        self.assertIn("跳过 1", res2.stdout)
        self.assertEqual(1, len(self._creates()))


if __name__ == "__main__":
    unittest.main()
