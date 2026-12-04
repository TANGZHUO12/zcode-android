# -*- coding: utf-8 -*-
"""把处理好的图标拼成一张对比图，用来逐个检查：左边放大看细节，中间是 Q25 上的实际大小（浅底、深底）。"""
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "素材", "out")
LIGHT = (247, 247, 245)
DARK = (30, 31, 34)
INK = (40, 46, 60)
BIG = 160      # 放大看细节
SMALL = 58     # 40dp 在 Q25（232dpi）上的像素
PAD = 14
COLS = 5


def main(argv):
    out = argv[1] if len(argv) > 1 else "/tmp/zcode-q25/ref/icons-sheet.png"
    only = set(argv[2:])
    files = sorted(glob.glob(os.path.join(OUT, "*.webp")))
    if only:
        files = [f for f in files if os.path.splitext(os.path.basename(f))[0] in only]
    cell_w = BIG + SMALL * 2 + PAD * 4
    cell_h = BIG + PAD * 2 + 22
    rows = (len(files) + COLS - 1) // COLS
    sheet = Image.new("RGB", (cell_w * COLS, cell_h * rows), LIGHT)
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/tmp/zcode-q25/fonts/zcoolqingkehuangyou.ttf", 17)
    except OSError:
        font = ImageFont.load_default()
    for i, path in enumerate(files):
        name = os.path.splitext(os.path.basename(path))[0]
        icon = Image.open(path).convert("RGBA")
        x, y = (i % COLS) * cell_w, (i // COLS) * cell_h
        big = icon.resize((BIG, BIG), Image.LANCZOS)
        sheet.paste(big, (x + PAD, y + PAD), big)
        small = icon.resize((SMALL, SMALL), Image.LANCZOS)
        # 浅底
        sheet.paste(small, (x + PAD + BIG + PAD, y + PAD), small)
        # 深底
        dx, dy = x + PAD + BIG + PAD + SMALL + PAD, y + PAD
        draw.rectangle((dx - 6, dy - 6, dx + SMALL + 6, dy + SMALL + 6), fill=DARK)
        sheet.paste(small, (dx, dy), small)
        draw.text((x + PAD, y + PAD + BIG + 2), name, fill=(194, 103, 74), font=font)
    sheet.save(out)
    print(len(files), "个 ->", out)


if __name__ == "__main__":
    main(sys.argv)
