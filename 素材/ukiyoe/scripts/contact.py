# -*- coding: utf-8 -*-
"""把处理好的国风简约图标拼成对比图，检查细节、实际小尺寸、浅底和深底。

    python3 素材/ukiyoe/scripts/contact.py
    python3 素材/ukiyoe/scripts/contact.py <输出png> [id ...]
输出默认写到 素材/ukiyoe/sheet/ukiyoe-sheet.png（全量）与 ukiyoe-small.png（小尺寸条）。
"""
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
OUT = os.path.join(ROOT, "素材", "ukiyoe", "out")
SHEET = os.path.join(ROOT, "素材", "ukiyoe", "sheet")
LIGHT = (244, 237, 220)  # 宣纸底
DARK = (13, 18, 16)      # 墨夜底
INK = (23, 25, 20)
BIG = 152
SMALL = 40
PAD = 14
COLS = 5


def get_font(size):
    for path in (
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/Library/Fonts/Arial Unicode.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def load_icons(only):
    files = sorted(glob.glob(os.path.join(OUT, "*.webp")))
    if only:
        files = [f for f in files if os.path.splitext(os.path.basename(f))[0] in only]
    return files


def main(argv):
    os.makedirs(SHEET, exist_ok=True)
    default_out = os.path.join(SHEET, "ukiyoe-sheet.png")
    out_path = argv[1] if len(argv) > 1 else default_out
    only = set(argv[2:])
    files = load_icons(only)
    if not files:
        raise SystemExit("素材/ukiyoe/out 里还没有处理好的图标")
    font = get_font(15)
    cell_w = BIG + SMALL * 2 + PAD * 4
    cell_h = BIG + PAD * 2 + 24
    rows = (len(files) + COLS - 1) // COLS
    sheet = Image.new("RGB", (cell_w * COLS, cell_h * rows), LIGHT)
    draw = ImageDraw.Draw(sheet)
    for i, path in enumerate(files):
        name = os.path.splitext(os.path.basename(path))[0]
        icon = Image.open(path).convert("RGBA")
        x, y = (i % COLS) * cell_w, (i // COLS) * cell_h
        big = icon.resize((BIG, BIG), Image.LANCZOS)
        sheet.paste(big, (x + PAD, y + PAD), big)
        small = icon.resize((SMALL, SMALL), Image.LANCZOS)
        sheet.paste(small, (x + PAD + BIG + PAD, y + PAD), small)
        dx = x + PAD + BIG + PAD + SMALL + PAD
        draw.rectangle((dx - 6, y + PAD - 6, dx + SMALL + 6, y + PAD + SMALL + 6), fill=DARK)
        sheet.paste(small, (dx, y + PAD), small)
        draw.text((x + PAD, y + PAD + BIG + 4), name, fill=INK, font=font)
    sheet.save(out_path)
    print(len(files), "个 ->", out_path)

    # 小尺寸条：模拟 dock 40dp / 正文 28dp / 标签 24dp 在浅底与深底上的可辨性
    if not only:
        sizes = [(64, "64"), (56, "56"), (48, "48"), (40, "40"), (32, "32")]
        row_h = 80
        width = max(COLS * cell_w, 900)
        h = row_h * len(sizes) + 10
        strip = Image.new("RGB", (width, h), LIGHT)
        d = ImageDraw.Draw(strip)
        for r, (sz, label) in enumerate(sizes):
            y = 5 + r * row_h
            d.rectangle((0, y, width // 2, y + row_h - 1), fill=LIGHT)
            d.rectangle((width // 2, y, width, y + row_h - 1), fill=DARK)
            x = 20
            for path in files:
                icon = Image.open(path).convert("RGBA").resize((sz, sz), Image.LANCZOS)
                strip.paste(icon, (x, y + (row_h - sz) // 2), icon)
                strip.paste(icon, (width // 2 + x, y + (row_h - sz) // 2), icon)
                x += sz + 14
                if x + sz > width // 2 - 10:
                    break
        small_path = os.path.join(SHEET, "ukiyoe-small.png")
        strip.save(small_path)
        print("小尺寸条 ->", small_path)


if __name__ == "__main__":
    main(sys.argv)
