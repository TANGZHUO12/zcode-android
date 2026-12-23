# -*- coding: utf-8 -*-
"""把处理好的水彩极简表面素材（素材/watercolor/out/surfaces/）安装为 drawable-nodpi WebP。

    python3 素材/watercolor/scripts/install_surfaces.py

  - 资源名必须是主线约定的 26 个确切名字（见 REQUIRED_SURFACES），不多不少、不另造后缀；
    名单同时与 gen/prompts.sh 的 ALL_SURFACES 交叉核对，任何一方改动都会在这里报错；
  - out/surfaces/<id>.webp 原样字节复制到 res/drawable-nodpi/watercolor_<id>.webp（out -> res 哈希一致）；
  - 只清理本流水线自己的孤儿 watercolor_*.webp，绝不碰 drawable-nodpi 里的 provider_logo_* 等其它资源；
  - 写入 素材/watercolor/manifest/surfaces.json：每个表面的 SHA-256、尺寸、几何元数据（外框内缩比例、
    标题区比例）与语义色，供主题实现和 docs/03 清单引用。
"""
import hashlib
import json
import os
import shutil
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils as R  # noqa: E402

ROOT = R.ROOT
WC = R.WC
OUT = R.OUT_SURFACES
NODPI = os.path.join(ROOT, "android", "app", "src", "main", "res", "drawable-nodpi")
MANIFEST = os.path.join(WC, "manifest", "surfaces.json")
PROCESSING = os.path.join(OUT, "processing.json")

# 主线（主题实现）按这些名字引用；顺序即清单顺序。
REQUIRED_SURFACES = [
    "frame_card", "frame_card_dark",
    "frame_dialog", "frame_dialog_dark",
    "frame_menu", "frame_menu_dark",
    "frame_input", "frame_input_dark",
    "frame_input_focus", "frame_input_focus_dark",
    "frame_input_error", "frame_input_error_dark",
    "button_primary", "button_primary_dark",
    "button_secondary", "button_secondary_dark",
    "button_danger", "button_danger_dark",
    "divider", "divider_dark",
    "accent_blue", "accent_green", "accent_yellow", "accent_pink", "accent_purple",
    "loading",
]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ids = R.surface_ids()
    if sorted(ids) != sorted(REQUIRED_SURFACES) or len(ids) != 26:
        raise SystemExit(
            "prompts.sh 的 ALL_SURFACES 与约定的 26 个表面资源名不一致：\n"
            f"  prompts 独有: {sorted(set(ids) - set(REQUIRED_SURFACES))}\n"
            f"  约定独有: {sorted(set(REQUIRED_SURFACES) - set(ids))}"
        )
    if ids != REQUIRED_SURFACES:
        raise SystemExit("ALL_SURFACES 的顺序应与约定的清单顺序一致")
    if not os.path.exists(PROCESSING):
        raise SystemExit("缺少 out/surfaces/processing.json，先跑 process_surfaces.py")
    with open(PROCESSING, encoding="utf-8") as f:
        processing = json.load(f)
    os.makedirs(NODPI, exist_ok=True)

    manifest = {"directory": "drawable-nodpi", "prefix": "watercolor_", "count": len(ids), "surfaces": {}, "files": {}}
    expected = set()
    total = 0
    for sid in ids:
        source = os.path.join(OUT, f"{sid}.webp")
        if not os.path.exists(source):
            raise SystemExit(f"素材/watercolor/out/surfaces 里没有 {sid}，先跑 process_surfaces.py")
        name = R.surface_resource_name(sid)
        target = os.path.join(NODPI, name + ".webp")
        tmp = target + ".tmp"
        shutil.copyfile(source, tmp)
        os.replace(tmp, target)  # 原子写入
        if sha256(target) != sha256(source):
            raise SystemExit(f"安装后哈希不一致: {target}")
        with Image.open(target) as im:
            if im.format != "WEBP":
                raise SystemExit(f"{target} 不是 WebP（{im.format}）")
            im.load()
            size = list(im.size)
            has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
            if not has_alpha:
                raise SystemExit(f"{target} 没有透明通道")
        nbytes = os.path.getsize(target)
        total += nbytes
        expected.add(name + ".webp")
        meta = processing.get(sid, {})
        entry = {
            "resource": name,
            "path": os.path.relpath(target, ROOT),
            "size": size,
            "bytes": nbytes,
            "sha256": sha256(target),
            "lossless": True,
            "kind": meta.get("kind"),
            "mode": meta.get("mode"),
            "outAspect": meta.get("outAspect"),
            "semanticColor": meta.get("semanticColor"),
            "frameInsets": meta.get("frameInsets"),
            "titleDivider": meta.get("titleDivider"),
            "rawAttempt": meta.get("rawAttempt"),
            "rawFile": meta.get("rawFile"),
            "rawSha256": meta.get("rawSha256"),
            "rawImported": meta.get("rawImported", False),
            "outSha256": meta.get("outSha256"),
        }
        manifest["surfaces"][sid] = entry
        manifest["files"][os.path.relpath(target, ROOT)] = {
            "size": size, "bytes": nbytes, "sha256": entry["sha256"], "lossless": True,
        }

    # 只清理本流水线自己的孤儿 watercolor_*.webp（以及残留 .tmp）
    orphans = []
    for fn in os.listdir(NODPI):
        if fn.startswith("watercolor_") and fn.endswith(".webp") and fn not in expected:
            os.remove(os.path.join(NODPI, fn))
            orphans.append(os.path.join("drawable-nodpi", fn))
        elif fn.startswith("watercolor_") and fn.endswith(".tmp"):
            os.remove(os.path.join(NODPI, fn))
    manifest["orphansRemoved"] = orphans
    manifest["totals"] = {"files": len(ids), "bytes": total}
    tmp = MANIFEST + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    os.replace(tmp, MANIFEST)
    print(f"{len(ids)} 个表面素材 -> {NODPI}，共 {total // 1024} KB")
    print("->", MANIFEST)
    if orphans:
        print("清理孤儿:", ", ".join(orphans))


if __name__ == "__main__":
    main()
