# -*- coding: utf-8 -*-
"""把 LibTV 生成的透明底图标处理成界面里用的贴图。

    python3 素材/scripts/process_icons.py            处理全部，输出到 素材/out/
    python3 素材/scripts/process_icons.py a b c      只处理这几个 id

每一步：
  1. 清理透明底：模型会在整张图上留一层几乎看不见的杂点（alpha 很低），全部归零；
  2. 按不透明区域裁切，摆进正方形画布，四周留一点边；
  3. 加一圈「贴纸白边」：把图形的外轮廓向外扩一圈填成纸白色——浅色底上几乎看不出，深色底上把图形和背景分开；
  4. 缩到 192px（界面上最大按 40dp 显示，约 58px，足够清楚），存成无损 WebP。

每个图标取序号最大且处理成功的那一次（序号 2 是自己决定的重生成）。
"""
import glob
import os
import sys

from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RAW = os.path.join(ROOT, "素材", "raw")
OUT = os.path.join(ROOT, "素材", "out")
SIZE = 192
PAPER = (251, 250, 246, 255)  # 贴纸白边的颜色：纸白，不是纯白
NOISE_ALPHA = 24  # 低于这个不透明度的当杂点
MARGIN = 0.04  # 图形四周的留白（占边长的比例）
BORDER = 0.035  # 贴纸白边的宽度（占边长的比例）
# 个别图标要单独放大或缩小的倍数（生成出来图形在画面里偏小 / 偏大的）。
SCALE = {"dock-workflow": 1.2}


def load(icon_id):
    """找到这个图标最新一次生成的原图。"""
    best = None
    for path in glob.glob(os.path.join(RAW, f"{icon_id}-*.png")):
        try:
            n = int(os.path.splitext(os.path.basename(path))[0].split("-")[-1])
        except ValueError:
            continue
        if best is None or n > best[0]:
            best = (n, path)
    return best[1] if best else None


def process(icon_id):
    src = load(icon_id)
    if src is None:
        return None
    im = Image.open(src).convert("RGBA")
    # 1. 清杂点
    r, g, b, a = im.split()
    a = a.point(lambda v: 0 if v < NOISE_ALPHA else v)
    im = Image.merge("RGBA", (r, g, b, a))
    box = a.getbbox()
    if box is None:
        return None
    im = im.crop(box)
    # 2. 摆正：等比缩到 (1 - 2*留白 - 2*白边)，居中
    # 放大之后也不能顶到画布边上（贴纸白边要在画布里面）。
    inner = min(int(SIZE * (1 - 2 * MARGIN - 2 * BORDER) * SCALE.get(icon_id, 1.0)), int(SIZE * (1 - 2 * BORDER)) - 2)
    scale = min(inner / im.width, inner / im.height)
    w, h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    im = im.resize((w, h), Image.LANCZOS)
    # 先在一张大一点的画布上合成，白边的边缘才平滑
    ss = 4
    canvas = Image.new("RGBA", (SIZE * ss, SIZE * ss), (0, 0, 0, 0))
    big = im.resize((w * ss, h * ss), Image.LANCZOS)
    canvas.alpha_composite(big, ((SIZE * ss - w * ss) // 2, (SIZE * ss - h * ss) // 2))
    # 3. 贴纸白边：不透明度模糊后取低阈值，得到向外扩一圈的圆角轮廓
    alpha = canvas.getchannel("A")
    radius = BORDER * SIZE * ss
    grown = alpha.filter(ImageFilter.GaussianBlur(radius / 2)).point(lambda v: 255 if v > 60 else 0)
    grown = grown.filter(ImageFilter.GaussianBlur(ss))  # 软化锯齿
    sticker = Image.new("RGBA", canvas.size, PAPER)
    sticker.putalpha(grown)
    sticker.alpha_composite(canvas)
    # 4. 缩到成品尺寸
    return sticker.resize((SIZE, SIZE), Image.LANCZOS)


def main(argv):
    os.makedirs(OUT, exist_ok=True)
    sys.path.insert(0, os.path.join(ROOT, "素材", "gen"))
    ids = argv[1:]
    if not ids:
        text = open(os.path.join(ROOT, "素材", "gen", "prompts.sh"), encoding="utf-8").read()
        start = text.index("ALL_ICONS=") + len("ALL_ICONS=")
        end = text.index('"', start + 1)
        ids = text[start + 1:end].split()
    for icon_id in ids:
        out = process(icon_id)
        if out is None:
            print(f"  {icon_id}: 没有原图")
            continue
        path = os.path.join(OUT, f"{icon_id}.webp")
        out.save(path, "WEBP", lossless=True)
        print(f"  {icon_id}: {os.path.getsize(path) // 1024} KB")


if __name__ == "__main__":
    main(sys.argv)
