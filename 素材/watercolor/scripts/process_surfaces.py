# -*- coding: utf-8 -*-
"""把 LibTV 生成的水彩极简表面素材原图（外框 / 按钮 / 笔触 / 分隔线 / 加载）处理成 drawable-nodpi 母版。

    python3 素材/watercolor/scripts/process_surfaces.py            处理全部 26 个，输出到 素材/watercolor/out/surfaces/
    python3 素材/watercolor/scripts/process_surfaces.py a b c      只处理这几个 id

与图标的区别（表面不能用「主体必须居中留白」的图标规则去套）：
  - 外框（frame_*）：按不透明区域裁掉四周多余透明画布，只留 1.5% 的均匀外边距，得到「接近满幅」的边框；
    保留外框以内的一切（透明中央 / 不透明纸面 / 标题分隔线）；记录墨线外框在成品里的内缩比例 frameInsets，
    对话框另外记录标题分隔线位置 titleZone（分隔线到上边线的距离 / 外框内高度），供主题排布标题区。
  - 横向笔触（divider / accent_*）：裁到笔触边界 + 12% 笔触高度的均匀边距，等比缩放到宽 1024。
  - 按钮（button_*）：裁到水彩面边界 + 3% 宽度的边距，等比缩放到宽 1024。
  - 加载（loading）：裁到圆环边界 + 12% 边距，居中放进 256×256。
  - 统一清理 alpha<24 的背景杂点；无损 WebP、透明通道保留；深色表面不做任何反色，原样处理。
原图选取、回退与留证规则与 process_icons.py 相同：序号最大且合格的原图；更高序号损坏则回退并记录；
所有原图都不可用时保留已验证旧输出并明确记录，退出码 1。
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
from process_icons import clean_alpha, resize_rgba, sha256  # noqa: E402

RAW = R.RAW
OUT = R.OUT_SURFACES
FRAME_LONG_SIDE = 896    # 外框成品长边（原图长边 1792 的一半）
STROKE_WIDTH = 896       # 笔触 / 按钮成品宽度
LOADING_SIZE = 256
# 裁切后保留的均匀透明边距：外框只留 1.5%（接近满幅，主题按九宫格拉伸时外缘几乎不浪费空间），
# 笔触留 12% 笔触高度，按钮留 3% 宽度，加载圆环留 12% 宽度。
PAD = {"frame_clear": ("long", 0.015), "frame_fill": ("long", 0.015), "stroke": ("height", 0.12),
       "button": ("width", 0.03), "loading": ("width", 0.12)}


def surface_spec(sid):
    spec = dict(R.surface_table()[sid])
    spec["surfaceKind"] = spec["kind"]
    spec["kind"] = "surface"
    spec["surfaceId"] = sid
    return spec


def frame_extents(arr, mode):
    """外框在图像里的像素范围 [left, top, right, bottom]：不透明区域（墨线或纸面）的外缘，
    半透明的水彩晕染不算在内。深浅外框都用 alpha 判定，不受线条颜色影响。"""
    mask = arr[:, :, 3] >= 128
    rows = R._row_blocks(mask.mean(axis=1), 0.35)
    cols = R._row_blocks(mask.mean(axis=0), 0.35)
    if not rows or not cols:
        return None
    return [cols[0][0], rows[0][0], cols[-1][1], rows[-1][1]]


def trim_box(alpha, kind):
    """按清理后的 alpha 计算裁切框与边距。返回 (box, pad_px, basis)。"""
    ys, xs = np.where(alpha > 0)
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    bw, bh = x1 - x0, y1 - y0
    basis_name, frac = PAD[kind]
    if basis_name == "long":
        basis, pad = max(bw, bh), int(round(max(bw, bh) * frac))
    elif basis_name == "height":
        basis, pad = bh, int(round(bh * frac))
    else:
        basis, pad = bw, int(round(bw * frac))
    h, w = alpha.shape
    box = (max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad))
    return box, pad, basis_name


def process_surface(sid):
    spec = surface_spec(sid)
    kind = spec["surfaceKind"]
    mode = {"frame_clear": "clear", "frame_fill": spec["mode"], "button": spec["mode"], "stroke": spec["mode"],
            "loading": "clear"}[kind]
    selected, skipped = R.select_raw(RAW, sid, spec)
    skipped_meta = [{"attempt": s["attempt"], "file": os.path.relpath(s["file"], R.ROOT), "reason": s["reason"]}
                    for s in skipped]
    if selected is None:
        return {"ok": False, "surfaceId": sid, "skipped": skipped_meta,
                "error": "没有可完整解码且符合表面规格（比例 / 覆盖 / 中央）的原图"}
    n, src = selected["attempt"], selected["png"]
    try:
        im = clean_alpha(Image.open(src).convert("RGBA"))
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "surfaceId": sid, "skipped": skipped_meta + [
            {"attempt": n, "file": os.path.relpath(src, R.ROOT), "reason": f"处理时无法解码: {type(e).__name__}: {e}"}],
            "error": "选中的原图在解码阶段失败"}
    arr = np.array(im)
    alpha = arr[:, :, 3]
    if (alpha > 0).sum() == 0:
        return {"ok": False, "surfaceId": sid, "skipped": skipped_meta + [
            {"attempt": n, "file": os.path.relpath(src, R.ROOT), "reason": "清理透明杂点后没有内容"}],
            "error": "原图清理后为空"}
    box, pad, basis = trim_box(alpha, kind)
    im = im.crop(box)
    if kind == "loading":
        # 居中放进正方形
        inner = int(round(LOADING_SIZE * (1.0 - 2 * 0.06)))
        scale = min(inner / im.width, inner / im.height)
        w, h = max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))
        im = resize_rgba(im, (w, h))
        canvas = Image.new("RGBA", (LOADING_SIZE, LOADING_SIZE), (0, 0, 0, 0))
        canvas.alpha_composite(im, ((LOADING_SIZE - w) // 2, (LOADING_SIZE - h) // 2))
        im = canvas
    elif kind in ("frame_clear", "frame_fill"):
        scale = FRAME_LONG_SIDE / max(im.width, im.height)
        im = resize_rgba(im, (max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))))
    else:
        scale = STROKE_WIDTH / im.width
        im = resize_rgba(im, (STROKE_WIDTH, max(1, int(round(im.height * scale)))))
    meta = {
        "surfaceId": sid,
        "resource": R.surface_resource_name(sid),
        "kind": kind,
        "mode": spec["mode"],
        "declaredRatio": spec["ratio"],
        "semanticColor": {"primary": spec["color"], "family": spec["family"]},
        "rawAttempt": n,
        "rawFile": os.path.relpath(src, R.ROOT),
        "rawSha256": sha256(src),
        "rawImported": bool(selected.get("imported")),
        "rawSize": list(selected["info"]["size"]),
        "rawCoverageInCanvas": selected["info"].get("coverage"),
        "trimBoxInRaw": list(box),
        "trimPadPx": pad,
        "trimPadBasis": basis,
        "outSize": list(im.size),
        "outAspect": round(im.width / im.height, 4),
        "noiseAlphaThreshold": R.NOISE_ALPHA,
        "inverted": False,
        "rawSkipped": skipped_meta,
        "rawFallback": bool(skipped_meta),
    }
    out_arr = np.array(im)
    meta["colorProfile"] = R.color_profile(im)
    if kind in ("frame_clear", "frame_fill"):
        ext = frame_extents(out_arr, mode)
        if ext:
            W, H = im.size
            meta["frameInsets"] = {"left": round(ext[0] / W, 4), "top": round(ext[1] / H, 4),
                                   "right": round((W - ext[2]) / W, 4), "bottom": round((H - ext[3]) / H, 4)}
        if sid.startswith("frame_dialog"):
            meta["titleDivider"] = R.has_title_divider(im, mode)
    return {"ok": True, "surfaceId": sid, "canvas": im, "meta": meta, "skipped": skipped_meta, "error": None}


def verify_existing_output(path, meta, expected_size=None):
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
            if expected_size and rgba.size != expected_size:
                return False, f"旧输出尺寸异常: {rgba.size}"
            arr = np.array(rgba)
            if (arr[:, :, 3] == 0).sum() == 0:
                return False, "旧输出没有透明区域"
            if (arr[:, :, 3] >= R.NOISE_ALPHA).sum() == 0:
                return False, "旧输出没有内容"
        return True, None
    except Exception as e:  # noqa: BLE001
        return False, f"旧输出无法完整解码: {type(e).__name__}: {e}"


def main(argv):
    os.makedirs(OUT, exist_ok=True)
    ids = argv[1:] or R.surface_ids()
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
    for sid in ids:
        res = process_surface(sid)
        if res["ok"]:
            out, meta = res["canvas"], res["meta"]
            path = os.path.join(OUT, f"{sid}.webp")
            tmp = path + ".tmp"
            out.save(tmp, "WEBP", lossless=True, quality=100, method=6)
            os.replace(tmp, path)  # 原子写入
            meta["outSha256"] = sha256(path)
            meta["outBytes"] = os.path.getsize(path)
            old[sid] = meta
            ok += 1
            for item in res["skipped"]:
                print(f"  ! {sid}: 跳过不可用原图 attempt={item['attempt']}（{item['reason']}），"
                      f"回退到 attempt={meta['rawAttempt']}")
            extra = ""
            if "titleDivider" in meta:
                td = meta["titleDivider"]
                extra = f" titleDivider={'有' if td.get('ok') else '无'} titleZone={td.get('titleZone')}"
            if "frameInsets" in meta:
                fi = meta["frameInsets"]
                extra += f" insets=L{fi['left']:.2f} T{fi['top']:.2f}"
            print(f"  {sid}: attempt={meta['rawAttempt']} {meta['outSize']} aspect={meta['outAspect']} "
                  f"{meta['outBytes'] // 1024} KB{' [样张]' if meta['rawImported'] else ''}{extra}")
            continue
        out_path = os.path.join(OUT, f"{sid}.webp")
        prev_meta = old.get(sid) if isinstance(old.get(sid), dict) else {}
        valid, why = verify_existing_output(out_path, prev_meta) if prev_meta else (False, "没有可回退的已验证输出")
        if valid:
            kept += 1
            meta = dict(prev_meta)
            meta.update({"rawSkipped": res["skipped"], "rawFallback": True, "keptExistingOutput": True,
                         "rawError": res["error"]})
            old[sid] = meta
            print(f"  ! {sid}: {res['error']}，保留已验证的旧输出 {os.path.relpath(out_path, R.ROOT)}")
        else:
            unresolved += 1
            print(f"  ✗ {sid}: {res['error']}（{why}）")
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
