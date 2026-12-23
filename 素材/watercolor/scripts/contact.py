# -*- coding: utf-8 -*-
"""把处理好的水彩极简图标与表面素材拼成对比图，检查细节、实际小尺寸、浅底和深底。

    python3 素材/watercolor/scripts/contact.py              两张对比图都生成
    python3 素材/watercolor/scripts/contact.py icons        只生成图标对比图
    python3 素材/watercolor/scripts/contact.py surfaces     只生成表面素材对比图

输出：
    素材/watercolor/sheet/watercolor-icons.png     51 个图标：256 母版放大 + 32/24/20dp 模拟尺寸，浅底 / 深底，标注 id 与语义色
    素材/watercolor/sheet/watercolor-surfaces.png  26 个表面素材：浅底 / 深底并排，标注资源名、尺寸与 kind
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils as R  # noqa: E402

OUT_ICONS = R.OUT_ICONS
OUT_SURFACES = R.OUT_SURFACES
SHEET = os.path.join(R.WC, "sheet")
LIGHT = (250, 247, 242)   # 暖纸白
DARK = (24, 30, 44)       # 墨蓝灰
INK = (36, 40, 46)
PAPER_INK = (236, 234, 226)
BIG = 120
SMALLS = ((32, "32"), (24, "24"), (20, "20"))
PAD = 14
COLS = 5
LIGHT_BG = (255, 255, 255)
DARK_BG = (0, 0, 0)


def get_font(size, bold=False):
    for path in (
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc" if bold else "/System/Library/Fonts/STHeiti Light.ttc",
        "/Library/Fonts/Arial Unicode.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def load(path):
    with Image.open(path) as im:
        return im.convert("RGBA")


def paste_fit(sheet, im, box, bg):
    """把 im 等比缩进 box（留 6% 内边距）贴到 sheet 上，底下垫 bg 色块。"""
    x, y, w, h = box
    ImageDraw.Draw(sheet).rectangle((x, y, x + w, y + h), fill=bg)
    pad = int(min(w, h) * 0.06)
    scale = min((w - 2 * pad) / im.width, (h - 2 * pad) / im.height)
    tw, th = max(1, int(im.width * scale)), max(1, int(im.height * scale))
    t = im.resize((tw, th), Image.LANCZOS)
    sheet.alpha_composite(t, (x + (w - tw) // 2, y + (h - th) // 2)) if sheet.mode == "RGBA" else sheet.paste(t, (x + (w - tw) // 2, y + (h - th) // 2), t)


def icons_sheet():
    ids = R.icon_ids()
    table = R.icon_table()
    font = get_font(14)
    small_font = get_font(12)
    title_font = get_font(26, bold=True)
    cell_w = BIG + 2 * PAD + 3 * 40
    cell_h = BIG + 2 * PAD + 58
    cols = COLS
    rows = (len(ids) + cols - 1) // cols
    header = 92
    width = cell_w * cols
    sheet = Image.new("RGB", (width, header + cell_h * rows), LIGHT)
    d = ImageDraw.Draw(sheet)
    d.text((24, 18), "水彩极简 · 51 个语义图标", fill=INK, font=title_font)
    d.text((24, 56), "左：256 母版放大（浅底）  中：32 / 24 / 20dp 模拟（浅底）  右：32 / 24 / 20dp 模拟（深底）  ·  标注 id 与语义色", fill=(104, 112, 118), font=font)
    for i, icon_id in enumerate(ids):
        path = os.path.join(OUT_ICONS, f"{icon_id}.webp")
        if not os.path.exists(path):
            continue
        icon = load(path)
        x, y = (i % cols) * cell_w, header + (i // cols) * cell_h
        d.rectangle((x + 4, y + 4, x + cell_w - 4, y + cell_h - 4), fill=LIGHT_BG)
        paste_fit(sheet, icon, (x + PAD, y + PAD, BIG, BIG), LIGHT_BG)
        for k, (sz, label) in enumerate(SMALLS):
            t = icon.resize((sz, sz), Image.LANCZOS)
            sheet.paste(t, (x + PAD + BIG + PAD + k * 40 + (40 - sz) // 2, y + PAD + 40 + (40 - sz) // 2), t)
            d.text((x + PAD + BIG + PAD + k * 40 + 8, y + PAD + 86), label, fill=(120, 126, 132), font=small_font)
            d.rectangle((x + PAD + BIG + PAD + k * 40, y + cell_h - 76, x + PAD + BIG + PAD + k * 40 + 40, y + cell_h - 36), fill=DARK)
            sheet.paste(t, (x + PAD + BIG + PAD + k * 40 + (40 - sz) // 2, y + cell_h - 76 + (40 - sz) // 2), t)
        t = table[icon_id]
        d.text((x + PAD, y + PAD + BIG + 6), icon_id, fill=INK, font=font)
        color = t["primary"] + (" / " + t["secondary"] if t["secondary"] else "")
        d.text((x + PAD, y + PAD + BIG + 28), color, fill=(120, 126, 132), font=small_font)
    os.makedirs(SHEET, exist_ok=True)
    out = os.path.join(SHEET, "watercolor-icons.png")
    sheet.save(out)
    print(len(ids), "个图标 ->", out, sheet.size)
    return out


def surfaces_sheet():
    ids = R.surface_ids()
    st = R.surface_table()
    font = get_font(14)
    title_font = get_font(26, bold=True)
    cell_w = 520
    cell_h = 250
    cols = 2
    rows = (len(ids) + cols - 1) // cols
    header = 92
    sheet = Image.new("RGB", (cell_w * cols, header + cell_h * rows), LIGHT)
    d = ImageDraw.Draw(sheet)
    d.text((24, 18), "水彩极简 · 26 个表面素材（drawable-nodpi）", fill=INK, font=title_font)
    d.text((24, 56), "每个格子：左半浅底 / 右半深底并排显示同一份素材；深色变体为单独生成，不是反色。", fill=(104, 112, 118), font=font)
    for i, sid in enumerate(ids):
        path = os.path.join(OUT_SURFACES, f"{sid}.webp")
        if not os.path.exists(path):
            continue
        im = load(path)
        x, y = (i % cols) * cell_w, header + (i // cols) * cell_h
        d.rectangle((x + 4, y + 4, x + cell_w - 4, y + cell_h - 4), fill=(236, 233, 226))
        half = (cell_w - 24) // 2
        box_h = cell_h - 70
        d.rectangle((x + 12, y + 12, x + 12 + half, y + 12 + box_h), fill=LIGHT_BG)
        d.rectangle((x + 12 + half, y + 12, x + 12 + 2 * half, y + 12 + box_h), fill=DARK_BG)
        pad = 10
        scale = min((half - 2 * pad) / im.width, (box_h - 2 * pad) / im.height)
        tw, th = max(1, int(im.width * scale)), max(1, int(im.height * scale))
        t = im.resize((tw, th), Image.LANCZOS)
        sheet.paste(t, (x + 12 + (half - tw) // 2, y + 12 + (box_h - th) // 2), t)
        sheet.paste(t, (x + 12 + half + (half - tw) // 2, y + 12 + (box_h - th) // 2), t)
        label = f"watercolor_{sid}   {im.width}×{im.height}   {st[sid]['kind']} / {st[sid]['mode']}"
        d.text((x + 16, y + cell_h - 44), label, fill=INK, font=font)
    os.makedirs(SHEET, exist_ok=True)
    out = os.path.join(SHEET, "watercolor-surfaces.png")
    sheet.save(out)
    print(len(ids), "个表面 ->", out, sheet.size)
    return out


def main(argv):
    what = argv[1] if len(argv) > 1 else "all"
    if what in ("all", "icons"):
        icons_sheet()
    if what in ("all", "surfaces"):
        surfaces_sheet()


if __name__ == "__main__":
    main(sys.argv)
