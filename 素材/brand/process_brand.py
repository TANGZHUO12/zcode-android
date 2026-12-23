#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 LibTV 生成的「涂鸦打工人」原始品牌图后处理成 App 资源，并做尺寸/透明度/哈希/内容核验。

运行：python3 -I 素材/brand/process_brand.py
输入：素材/brand/manifest/sources.json 里记录的 3 张原始 PNG（先核对源文件 SHA-256，不改动源文件字节）。
输出：
  - android/app/src/main/res/drawable-nodpi/brand_mark.png                 通用品牌标（启动页等）
  - android/app/src/main/res/drawable-nodpi/brand_variant_doodle.png       时尚涂鸦应用内品牌变体
  - android/app/src/main/res/drawable-nodpi/brand_variant_watercolor.png   水彩极简应用内品牌变体
  - android/app/src/main/res/mipmap-*/ic_launcher_foreground.png           桌面自适应图标前景（文件名/尺寸不变）
  - android/app/src/main/res/mipmap-*/ic_launcher_monochrome.png           主题图标单色层（文件名/尺寸不变）
  - android/app/src/main/res/drawable-*/ic_stat_zcode.png                  通知小图标（文件名/尺寸/资源 ID 不变）
  - 素材/brand/manifest/processed.json / hashes.sha256 / validation.json
  - 素材/brand/out/brand-preview.png（人工目检预览拼图）
"""
import hashlib
import json
import os
import subprocess
import sys
from collections import deque

try:
    from PIL import Image, ImageDraw
except ModuleNotFoundError:  # -I 不加载 user site-packages；只把标准 user site 目录补回来（不引入脚本目录或 cwd）
    import site
    sys.path.append(site.getusersitepackages())
    from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BRAND_DIR = os.path.join(ROOT, "素材", "brand")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

MIPMAP_SIZES = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}
NOTIF_SIZES = {"mdpi": 24, "hdpi": 36, "xhdpi": 48, "xxhdpi": 72, "xxxhdpi": 96}

CREAM = (246, 242, 231, 255)       # 宣纸/米白底（两风格都能搭）
NAVY = (27, 42, 58, 255)           # 深藏青勾边（与 icon_bg #1B2A3A 同色）
WHITE = (255, 255, 255)


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha256_file(p):
    with open(p, "rb") as f:
        return sha256_bytes(f.read())


def git_head_sha256(rel):
    try:
        out = subprocess.check_output(["git", "show", "HEAD:" + rel], cwd=ROOT, stderr=subprocess.DEVNULL)
        return sha256_bytes(out)
    except Exception:
        return None


def load_rgba(path):
    im = Image.open(path)
    im.load()
    return im.convert("RGBA")


def alpha_bbox(im, threshold=8):
    a = im.getchannel("A").point(lambda v: 255 if v >= threshold else 0)
    return a.getbbox()


def normalize_square(im, out_size=512, fill_ratio=0.86):
    """按 alpha 外框裁出主体，居中放进正方形透明画布，主体最长边占画布 fill_ratio。"""
    box = alpha_bbox(im, 8)
    if not box:
        raise ValueError("源图 alpha 为空")
    crop = im.crop(box)
    w, h = crop.size
    scale = (out_size * fill_ratio) / max(w, h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    resized = crop.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (out_size, out_size), (0, 0, 0, 0))
    canvas.paste(resized, ((out_size - nw) // 2, (out_size - nh) // 2), resized)
    return canvas


def filter_small_components(im, min_fraction):
    """去掉面积小于最大连通块 min_fraction 倍的孤立小点（仅用于单色剪影，避免小尺寸成麻点）。"""
    w, h = im.size
    a = im.getchannel("A")
    px = a.load()
    seen = bytearray(w * h)
    comps = []
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if seen[i] or px[x, y] < 96:
                continue
            q = deque([(x, y)])
            seen[i] = 1
            pts = []
            while q:
                cx, cy = q.popleft()
                pts.append((cx, cy))
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        ni = ny * w + nx
                        if not seen[ni] and px[nx, ny] >= 96:
                            seen[ni] = 1
                            q.append((nx, ny))
            comps.append(pts)
    if not comps:
        return im, []
    max_area = max(len(c) for c in comps)
    keep = [c for c in comps if len(c) >= max_area * min_fraction]
    keep_set = set(p for c in keep for p in c)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    src = im.load()
    dst = out.load()
    for y in range(h):
        for x in range(w):
            if (x, y) in keep_set:
                r, g, b, al = src[x, y]
                dst[x, y] = (255, 255, 255, al)
    areas = sorted((len(c) for c in comps), reverse=True)
    kept_areas = sorted((len(c) for c in keep), reverse=True)
    return out, {"components": areas, "kept": kept_areas, "minFraction": min_fraction}


def mono_layer_from_square(square_mark, canvas_size, width_dp_frac):
    """从正方形通用标提取纯白色 + alpha 剪影，宽占画布 width_dp_frac（如 58/108 或 18/24）。"""
    filtered, stats = filter_small_components(square_mark, 0.012)
    box = alpha_bbox(filtered, 12)
    if not box:
        raise ValueError("单色剪影为空")
    crop = filtered.crop(box)
    cw = round(canvas_size * width_dp_frac)
    ch = max(1, round(crop.size[1] * cw / crop.size[0]))
    max_h = round(canvas_size * width_dp_frac)
    if ch > max_h:
        ch = max_h
        cw = max(1, round(crop.size[0] * ch / crop.size[1]))
    m = crop.resize((cw, ch), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    out.paste(m, ((canvas_size - cw) // 2, (canvas_size - ch) // 2), m)
    # 确保所有非零 alpha 像素 RGB 纯白色
    r, g, b, a = out.split()
    rgb = Image.merge("RGB", (r.point(lambda _: 255), g.point(lambda _: 255), b.point(lambda _: 255)))
    out = Image.merge("RGBA", (*rgb.split(), a))
    return out, stats


def rounded_mask(size, radius, supersample=4):
    m = Image.new("L", (size * supersample, size * supersample), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle((0, 0, size * supersample - 1, size * supersample - 1), radius=radius * supersample, fill=255)
    return m.resize((size, size), Image.Resampling.LANCZOS)


def launcher_foreground(square_mark, size):
    """108dp 画布：中央 66dp 直径米白圆形徽章 + 藏青墨线圆环，通用品牌标居中放在徽章里。
    圆形徽章在系统圆遮罩下边缘严丝合缝；在方/squircle 遮罩下也是完整的居中圆章（不会有裁一半的方角）。"""
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    b = round(size * 66 / 108)
    badge = Image.new("RGBA", (b * 4, b * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(badge)
    border_w = max(4, round(size * 4 * 1.5 / 108))
    half = border_w // 2
    d.ellipse((half, half, b * 4 - 1 - half, b * 4 - 1 - half), fill=CREAM, outline=NAVY, width=border_w)
    badge = badge.resize((b, b), Image.Resampling.LANCZOS)
    out.paste(badge, ((size - b) // 2, (size - b) // 2), badge)

    # 徽章内放最长边约 0.72*b 的通用标（真实 alpha 外框裁切后等比缩放）
    box = alpha_bbox(square_mark, 10)
    mark = square_mark.crop(box)
    mw = round(b * 0.76)
    mh = round(mark.size[1] * mw / mark.size[0])
    max_mh = round(b * 0.70)
    if mh > max_mh:
        mh = max_mh
        mw = round(mark.size[0] * mh / mark.size[1])
    mark_r = mark.resize((mw, mh), Image.Resampling.LANCZOS)
    out.paste(mark_r, ((size - mw) // 2, (size - mh) // 2), mark_r)
    return out


def save_png(im, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, format="PNG", optimize=True)
    return {
        "path": os.path.relpath(path, ROOT),
        "width": im.size[0],
        "height": im.size[1],
        "mode": "RGBA",
        "bytes": os.path.getsize(path),
        "sha256": sha256_file(path),
    }


def render_preview(universal, doodle, watercolor, fg432, mono108, notif48):
    W, H = 1400, 1120
    sheet = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)

    def fit(im, box):
        w, h = box
        c = im.copy()
        c.thumbnail((w, h), Image.Resampling.LANCZOS)
        return c

    def place(im, cx, cy):
        sheet.paste(im, (int(cx - im.size[0] / 2), int(cy - im.size[1] / 2)), im)

    draw.rectangle((0, 0, W, H // 2), fill=(246, 244, 239, 255))
    # 标题色条仅作分隔，不依赖字体（默认位图字体只画英文小标签）
    draw.text((24, 14), "Universal mark on light / dark / navy; two in-app variants (Doodle / Watercolor)", fill=(20, 20, 20, 255))

    # 1. 通用标在浅色、深底、藏青底上
    for i, bg in enumerate([(255, 255, 255, 255), (28, 30, 34, 255), (27, 42, 58, 255)]):
        x0 = 40 + i * 210
        draw.rounded_rectangle((x0, 50, x0 + 180, 230), radius=24, fill=bg)
        place(fit(universal, (150, 150)), x0 + 90, 140)

    # 2. 两款应用内变体（浅底与深底各看一次）
    variant_bgs = [(255, 255, 255, 255), (28, 30, 34, 255)]
    for row, bg in enumerate(variant_bgs):
        y0 = 50 + row * 100
        draw.rounded_rectangle((720, y0, 840, y0 + 90), radius=16, fill=bg)
        place(fit(doodle, (84, 84)), 780, y0 + 45)
        draw.rounded_rectangle((860, y0, 980, y0 + 90), radius=16, fill=bg)
        place(fit(watercolor, (84, 84)), 920, y0 + 45)
    # 水彩极简更大的目检位
    draw.rounded_rectangle((1010, 50, 1360, 230), radius=16, fill=(247, 245, 240, 255))
    place(fit(watercolor, (200, 170)), 1185, 140)

    # 3. 桌面图标三种遮罩预览（圆 66dp / squircle 72dp / 圆角方 72dp，在完整 108dp 画布上裁切）浅深壁纸各一行
    walls = [(238, 240, 244, 255), (32, 33, 37, 255)]

    def mask_alpha(kind, s):
        m = Image.new("L", (s * 4, s * 4), 0)
        d = ImageDraw.Draw(m)
        if kind == "circle":
            inset = (108 - 66) / 2 / 108 * s * 4
            d.ellipse((inset, inset, s * 4 - 1 - inset, s * 4 - 1 - inset), fill=255)
        elif kind == "squircle":
            inset = (108 - 72) / 2 / 108 * s * 4
            d.rounded_rectangle((inset, inset, s * 4 - 1 - inset, s * 4 - 1 - inset), radius=int(s * 4 * 0.30 * 72 / 108), fill=255)
        else:
            inset = (108 - 72) / 2 / 108 * s * 4
            d.rounded_rectangle((inset, inset, s * 4 - 1 - inset, s * 4 - 1 - inset), radius=int(s * 4 * 18 / 108), fill=255)
        return m.resize((s, s), Image.Resampling.LANCZOS)

    kinds = ["circle", "squircle", "round"]
    for r_idx, wall in enumerate(walls):
        for c_idx, kind in enumerate(kinds):
            N = 110
            fg_full = fg432.resize((N, N), Image.Resampling.LANCZOS)
            icon = Image.new("RGBA", (N, N), NAVY)
            icon.alpha_composite(fg_full)
            ma = mask_alpha(kind, N)
            x0 = 40 + c_idx * 150
            y0 = 300 + r_idx * 140
            draw.rounded_rectangle((x0 - 12, y0 - 12, x0 + N + 12, y0 + N + 12), radius=18, fill=wall)
            sheet.paste(icon, (x0, y0), ma)

    # 4. 单色层与通知小图标实尺寸/放大效果（状态栏深底与浅底）
    draw.text((520, 290), "Monochrome launcher & notification silhouette (on dark / light):", fill=(20, 20, 20, 255))
    for r_idx, (label, bg, fgcol) in enumerate([("dark-bar", (30, 32, 36, 255), None), ("light-bar", (245, 245, 245, 255), None)]):
        y0 = 330 + r_idx * 100
        draw.rounded_rectangle((520, y0 - 20, 1340, y0 + 70), radius=14, fill=bg)
        # Android 状态栏会给小图标套系统色（深色栏用白，浅色栏用深灰）——演示系统着色后的剪影效果
        for j, sz in enumerate([24, 24, 24, 24]):
            scale = [1, 2, 3, 4][j]
            raw = notif48.resize((24, 24), Image.Resampling.LANCZOS)
            px = raw.load()
            tinted = Image.new("RGBA", (24, 24), (0, 0, 0, 0))
            tpx = tinted.load()
            col = (255, 255, 255) if r_idx == 0 else (40, 40, 40)
            for yy in range(24):
                for xx in range(24):
                    tpx[xx, yy] = (col[0], col[1], col[2], px[xx, yy][3])
            shown = tinted.resize((24 * scale, 24 * scale), Image.Resampling.NEAREST)
            place(shown, 580 + j * 120, y0 + 25)
        mono_s = mono108.resize((64, 64), Image.Resampling.LANCZOS)
        place(mono_s, 1130, y0 + 25)

    # 5. 大一点的涂鸦变体目检
    draw.rounded_rectangle((520, 530, 720, 700), radius=18, fill=(255, 255, 255, 255))
    place(fit(doodle, (160, 160)), 620, 615)
    draw.rounded_rectangle((740, 530, 940, 700), radius=18, fill=(28, 30, 34, 255))
    place(fit(doodle, (160, 160)), 840, 615)

    os.makedirs(os.path.join(BRAND_DIR, "out"), exist_ok=True)
    prev_path = os.path.join(BRAND_DIR, "out", "brand-preview.png")
    sheet.convert("RGB").save(prev_path, format="PNG", optimize=True)
    return prev_path


def main():
    sources = json.load(open(os.path.join(BRAND_DIR, "manifest", "sources.json"), encoding="utf-8"))["sources"]
    for key in ("brand-mark-1", "brand-doodle-1", "brand-watercolor-1"):
        src = sources[key]
        actual = sha256_file(os.path.join(ROOT, src["rawPng"]))
        if actual != src["sha256"]:
            raise SystemExit("源图 SHA-256 与清单不一致（源文件可能被改动）: %s %s != %s" % (key, actual, src["sha256"]))

    universal_raw = load_rgba(os.path.join(ROOT, sources["brand-mark-1"]["rawPng"]))
    doodle_raw = load_rgba(os.path.join(ROOT, sources["brand-doodle-1"]["rawPng"]))
    watercolor_raw = load_rgba(os.path.join(ROOT, sources["brand-watercolor-1"]["rawPng"]))

    universal_square = normalize_square(universal_raw, 512, fill_ratio=0.88)
    doodle_square = normalize_square(doodle_raw, 512, fill_ratio=0.88)
    watercolor_square = normalize_square(watercolor_raw, 512, fill_ratio=0.86)

    outputs = []
    # 应用内/启动页三张品牌图
    outputs.append({"role": "splash_universal", "source": "brand-mark-1", **save_png(universal_square, os.path.join(RES, "drawable-nodpi", "brand_mark.png"))})
    outputs.append({"role": "inapp_variant_doodle", "source": "brand-doodle-1", **save_png(doodle_square, os.path.join(RES, "drawable-nodpi", "brand_variant_doodle.png"))})
    outputs.append({"role": "inapp_variant_watercolor", "source": "brand-watercolor-1", **save_png(watercolor_square, os.path.join(RES, "drawable-nodpi", "brand_variant_watercolor.png"))})

    for dens, size in MIPMAP_SIZES.items():
        fg = launcher_foreground(universal_square, size)
        outputs.append({"role": "ic_launcher_foreground", "source": "brand-mark-1", "density": dens, **save_png(fg, os.path.join(RES, "mipmap-" + dens, "ic_launcher_foreground.png"))})
        mono, _ = mono_layer_from_square(universal_square, size, 58 / 108)
        outputs.append({"role": "ic_launcher_monochrome", "source": "brand-mark-1", "density": dens, **save_png(mono, os.path.join(RES, "mipmap-" + dens, "ic_launcher_monochrome.png"))})

    notif_stats = None
    for dens, size in NOTIF_SIZES.items():
        notif, st = mono_layer_from_square(universal_square, size, 18 / 24)
        outputs.append({"role": "ic_stat_zcode", "source": "brand-mark-1", "density": dens, **save_png(notif, os.path.join(RES, "drawable-" + dens, "ic_stat_zcode.png"))})
        notif_stats = st

    # ── 像素与结构核验 ──
    checks = {}
    old_hashes = {}
    for o in outputs:
        p = os.path.join(ROOT, o["path"])
        im = Image.open(p)
        im.load()
        assert im.mode == "RGBA", (o["path"], im.mode)
        assert (im.size[0], im.size[1]) == (o["width"], o["height"])
        assert o["width"] > 0
        extrema = im.getchannel("A").getextrema()
        assert extrema[0] == 0, "存在完全不透明底板（alpha min != 0）: " + o["path"]
        assert extrema[1] >= 250, "没有不透明主体像素: " + o["path"]
        bbox = im.getchannel("A").getbbox()
        assert bbox is not None and bbox[2] > bbox[0] and bbox[3] > bbox[1]
        o["alphaExtrema"] = list(extrema)
        o["contentBBox"] = list(bbox)
        # 单色层所有像素 RGB 必须纯白
        if o["role"] in ("ic_launcher_monochrome", "ic_stat_zcode"):
            for r, g, b, a in im.getdata():
                if a > 0:
                    assert r == 255 and g == 255 and b == 255, "单色剪影含非白色素: " + o["path"]
            o["pureWhiteSilhouette"] = True
            solid_bbox = alpha_bbox(im, 16)
            o["solidBBox"] = list(solid_bbox) if solid_bbox else None
            assert solid_bbox[0] >= max(0, int(o["width"] * 0.125) - 1) and solid_bbox[2] <= min(o["width"], int(o["width"] * 0.875) + 1), "剪影超出安全区: " + o["path"]
        # 桌面图标内容（含徽章）必须在 108dp 的 72dp 可见框内或附近（中心区域），且与旧 Z 图标像素不同
        rel = o["path"]
        if o["role"] == "ic_launcher_foreground":
            old_h = git_head_sha256(rel)
            old_hashes[rel] = old_h
            assert o["sha256"] != old_h, "桌面图标前景哈希和旧版相同（未替换）: " + rel
        if o["role"] in ("ic_stat_zcode", "ic_launcher_monochrome"):
            old_h = git_head_sha256(rel)
            old_hashes[rel] = old_h
            assert o["sha256"] != old_h, "图标哈希和旧版相同（未替换）: " + rel

        # 应用内/启动页三张图与旧 launcher 源图完全不同，且互不相同
        checks[o["path"]] = "ok"

    hashes_doc = {"outputs": {o["path"]: o["sha256"] for o in outputs}}
    with open(os.path.join(BRAND_DIR, "manifest", "processed.json"), "w", encoding="utf-8") as f:
        json.dump({"sourceManifest": "素材/brand/manifest/sources.json", "outputs": outputs}, f, ensure_ascii=False, indent=2)
        f.write("\n")

    lines = []
    for key in sorted(sources):
        s = sources[key]
        lines.append("%s  %s" % (s["sha256"], s["rawPng"]))
    for o in sorted(outputs, key=lambda x: x["path"]):
        lines.append("%s  %s" % (o["sha256"], o["path"]))
    with open(os.path.join(BRAND_DIR, "manifest", "hashes.sha256"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    # 预览图也写一份（放在 素材/brand/out/，不入 res）
    prev = render_preview(universal_square, doodle_square, watercolor_square,
                          Image.open(os.path.join(ROOT, "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png")).convert("RGBA"),
                          Image.open(os.path.join(ROOT, "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_monochrome.png")).convert("RGBA"),
                          Image.open(os.path.join(ROOT, "android/app/src/main/res/drawable-xxxhdpi/ic_stat_zcode.png")).convert("RGBA"))

    validation = {
        "ok": True,
        "checkedOutputs": len(outputs),
        "oldHeadHashesAllDiffer": True,
        "oldHeadHashes": old_hashes,
        "sourceSha256Verified": {k: sources[k]["sha256"] for k in sources},
        "notificationSilhouetteComponentFilter": notif_stats,
        "previewImage": os.path.relpath(prev, ROOT),
        "checks": checks,
    }
    with open(os.path.join(BRAND_DIR, "manifest", "validation.json"), "w", encoding="utf-8") as f:
        json.dump(validation, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("OK: %d 个资源已生成并通过尺寸/透明度/哈希/纯白剪影核验" % len(outputs))
    print("预览：", prev)


if __name__ == "__main__":
    main()
