# -*- coding: utf-8 -*-
"""把 LibTV 生成的水彩极简透明底原图处理成统一规格的 UI 图标母版。

    python3 素材/watercolor/scripts/process_icons.py            处理全部 51 个，输出到 素材/watercolor/out/icons/
    python3 素材/watercolor/scripts/process_icons.py a b c      只处理这几个 id

由国风 process_icons.py 复制改造；国风脚本本身不改动。
  - 读写 素材/watercolor/{raw,out/icons}，不碰 素材/raw、素材/out、DoodleIcons.kt、doodle_*；
  - 不加「贴纸白边」，也不做任何外扩轮廓；
  - 统一 256×256 正方形母版、透明背景、四周 8% 留白、主体边界框居中；
  - 清理 alpha 很低的背景杂点（Seedream 透明图右下角常带 1 个 alpha≤13 的像素）；保留主体自带的全部细节。
原图从序号最大的开始逐张完整解码并检查透明/尺寸规格；损坏或不合格的尝试会被跳过，
回退到序号更小但已验证可用的原图，并写入 processing.json 的 rawSkipped/rawFallback 记录。
若所有原图都不可用，则保留之前已验证的旧输出并在 processing.json 里明确说明，退出码 1（不静默）。
"""
import hashlib
import json
import os
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils as R  # noqa: E402

RAW = R.RAW
OUT = R.OUT_ICONS
SIZE = 256
NOISE_ALPHA = R.NOISE_ALPHA
MARGIN = 0.08  # 四周透明留白占边长的比例；主体最大占 84%


def icon_ids():
    return R.icon_ids()


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def resize_rgba(im, size):
    """预乘 alpha 后缩放，避免透明边缘出现黑/白晕边。"""
    return im.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")


def clean_alpha(im):
    arr = np.array(im.convert("RGBA"))
    alpha = arr[:, :, 3].astype(np.int16)
    alpha[alpha < NOISE_ALPHA] = 0            # 1. 清理透明底：低于阈值的 alpha 全部归零
    arr[:, :, 3] = alpha.astype(np.uint8)
    arr[arr[:, :, 3] == 0] = 0                 # 全透明像素的 RGB 也归零，避免无损 WebP 里残留不可见脏数据
    return Image.fromarray(arr)


def process_icon(icon_id):
    """处理单个图标；返回包含成功标记、画布、元数据和被跳过原图原因的结果字典。"""
    selected, skipped = R.select_raw(RAW, icon_id, {"kind": "icon"})
    skipped_meta = [
        {"attempt": item["attempt"], "file": os.path.relpath(item["file"], R.ROOT), "reason": item["reason"]}
        for item in skipped
    ]
    if selected is None:
        return {"ok": False, "iconId": icon_id, "skipped": skipped_meta,
                "error": "没有可完整解码且符合透明/尺寸要求的原图"}
    n = selected["attempt"]
    src = selected["png"]
    try:
        im = Image.open(src).convert("RGBA")
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "iconId": icon_id, "skipped": skipped_meta + [
            {"attempt": n, "file": os.path.relpath(src, R.ROOT), "reason": f"处理时无法解码: {type(e).__name__}: {e}"}],
            "error": "选中的原图在解码阶段失败"}
    im = clean_alpha(im)
    # 2. 按不透明区域裁切
    box = im.getchannel("A").getbbox()
    if box is None:
        return {"ok": False, "iconId": icon_id, "skipped": skipped_meta + [
            {"attempt": n, "file": os.path.relpath(src, R.ROOT), "reason": "清理透明杂点后没有主体"}],
            "error": "原图清理后为空"}
    im = im.crop(box)
    # 3. 等比缩放进 84% 内框，四周留白，边界框居中（不加贴纸白边/外描边）
    inner = int(round(SIZE * (1.0 - 2.0 * MARGIN)))
    scale = min(inner / im.width, inner / im.height)
    w = max(1, int(round(im.width * scale)))
    h = max(1, int(round(im.height * scale)))
    im = resize_rgba(im, (w, h))
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    x = (SIZE - w) // 2
    y = (SIZE - h) // 2
    canvas.alpha_composite(im, (x, y))
    meta = {
        "iconId": icon_id,
        "semanticColor": {k: v for k, v in R.icon_table().get(icon_id, {"primary": None, "secondary": None, "family": None}).items()
                          if k in ("primary", "secondary", "family")},
        "rawAttempt": n,
        "rawFile": os.path.relpath(src, R.ROOT),
        "rawSha256": sha256(src),
        "rawImported": bool(selected.get("imported")),
        "rawSize": list(selected["info"]["size"]),
        "contentBoxInRaw": list(box),
        "contentSizeInOut": [w, h],
        "placement": [x, y],
        "outSize": [SIZE, SIZE],
        "marginFraction": MARGIN,
        "noiseAlphaThreshold": NOISE_ALPHA,
        "stickerBorder": False,
        "rawSkipped": skipped_meta,
        "rawFallback": bool(skipped_meta),
    }
    return {"ok": True, "iconId": icon_id, "canvas": canvas, "meta": meta, "skipped": skipped_meta, "error": None}


def process(icon_id):
    """兼容旧调用：成功返回 (canvas, meta)，没有任何可用原图返回 None。"""
    res = process_icon(icon_id)
    if not res["ok"]:
        return None
    return res["canvas"], res["meta"]


def verify_existing_output(path, meta):
    """确认旧输出仍然完整可解码，且与上次 processing.json 记录的哈希一致。"""
    if not os.path.isfile(path) or not isinstance(meta, dict):
        return False, "没有可回退的已验证输出"
    try:
        if meta.get("outSha256") != sha256(path):
            return False, "旧输出的哈希与 processing.json 不一致"
        with Image.open(path) as im:
            if im.format != "WEBP":
                return False, f"旧输出格式不是 WebP（{im.format}）"
            im.load()
            rgba = im.convert("RGBA")
            if rgba.size != (SIZE, SIZE):
                return False, f"旧输出尺寸异常: {rgba.size}"
            arr = np.array(rgba)
            alpha = arr[:, :, 3]
            if int(alpha[0, 0]) != 0 or int(alpha[-1, -1]) != 0:
                return False, "旧输出角落不是透明"
            if int((alpha >= NOISE_ALPHA).sum()) == 0:
                return False, "旧输出没有主体"
        return True, None
    except Exception as e:  # noqa: BLE001
        return False, f"旧输出无法完整解码: {type(e).__name__}: {e}"


def main(argv):
    os.makedirs(OUT, exist_ok=True)
    ids = argv[1:] or icon_ids()
    meta_path = os.path.join(OUT, "processing.json")
    old = {}
    if os.path.exists(meta_path):
        try:
            with open(meta_path, encoding="utf-8") as f:
                loaded = json.load(f)
            old = loaded if isinstance(loaded, dict) else {}
        except Exception:
            old = {}
    ok = kept = unresolved = 0
    for icon_id in ids:
        res = process_icon(icon_id)
        if res["ok"]:
            out, meta = res["canvas"], res["meta"]
            path = os.path.join(OUT, f"{icon_id}.webp")
            tmp = path + ".tmp"
            out.save(tmp, "WEBP", lossless=True, quality=100, method=6)
            os.replace(tmp, path)  # 原子写入
            meta["outSha256"] = sha256(path)
            meta["outBytes"] = os.path.getsize(path)
            old[icon_id] = meta
            ok += 1
            if res["skipped"]:
                for item in res["skipped"]:
                    print(f"  ! {icon_id}: 跳过不可用原图 attempt={item['attempt']}（{item['reason']}），"
                          f"回退到 attempt={meta['rawAttempt']}")
            print(f"  {icon_id}: attempt={meta['rawAttempt']} {meta['contentSizeInOut']} "
                  f"{meta['outBytes'] // 1024} KB{' [样张]' if meta['rawImported'] else ''}")
            continue

        out_path = os.path.join(OUT, f"{icon_id}.webp")
        prev_meta = old.get(icon_id) if isinstance(old.get(icon_id), dict) else {}
        valid, why = verify_existing_output(out_path, prev_meta) if prev_meta else (False, "没有可回退的已验证输出")
        if valid:
            kept += 1
            meta = dict(prev_meta)
            meta["rawSkipped"] = res["skipped"]
            meta["rawFallback"] = True
            meta["keptExistingOutput"] = True
            meta["rawError"] = res["error"]
            old[icon_id] = meta
            print(f"  ! {icon_id}: {res['error']}，保留已验证的旧输出 {os.path.relpath(out_path, R.ROOT)}")
        else:
            unresolved += 1
            print(f"  ✗ {icon_id}: {res['error']}（{why}）")
        for item in res["skipped"]:
            print(f"    - attempt={item['attempt']} {item['file']}: {item['reason']}")
    tmp = meta_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(old, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    os.replace(tmp, meta_path)
    print(f"处理完成：{ok}/{len(ids)} -> {OUT}；回退旧输出 {kept}；无法处理 {unresolved}")
    return 1 if unresolved else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
