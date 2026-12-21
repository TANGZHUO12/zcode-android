# -*- coding: utf-8 -*-
"""把处理好的国风简约图标（素材/ukiyoe/out/）装进独立副本工程，并生成 UkiyoeIcons.kt。

    python3 素材/ukiyoe/scripts/install_icons.py

  - 只写 ukiyoe_* 资源，绝不写 doodle_*、不覆盖 DoodleIcons.kt；
  - 51 个图标 × 三个密度档，每档统一尺寸：xhdpi 96、xxhdpi 144、xxxhdpi 192（无损 WebP，透明底）；
  - 生成 ui/icons/UkiyoeIcons.kt：UkiyoeIcon 枚举 + DoodleIcon.ukiyoe() 穷尽映射（没有 else，
    少一个图标或资源都是编译错误，不存在静默回退到 doodle_* 的路径）；
  - 写入 素材/ukiyoe/manifest/install.json 记录每个产物的 SHA-256 与像素尺寸。
"""
import hashlib
import json
import os
import re

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
MATERIAL = os.path.join(ROOT, "素材", "ukiyoe")
OUT = os.path.join(MATERIAL, "out")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
KT = os.path.join(
    ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "UkiyoeIcons.kt"
)
MANIFEST = os.path.join(MATERIAL, "manifest", "install.json")
BUCKETS = {"xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}

HEADER = '''package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/ukiyoe/scripts/install_icons.py 生成，不要手改。
// 图标清单在 素材/ukiyoe/gen/prompts.sh 的 ALL_ICONS（与 素材/gen/prompts.sh 的 51 个语义 ID 完全一致）。
// 独立国风简约流水线：不改 DoodleIcons.kt，不写 doodle_* 资源。

/**
 * 国风简约风格的图标：LibTV（Seedream 5.5）按文字生成，统一透明底、居中留白、无贴纸白边（见 `素材/ukiyoe/`）。
 * 与 [DoodleIcon] 一一对应，资源名 `ukiyoe_<id>`，xhdpi / xxhdpi / xxxhdpi 三档齐全。
 * 缺失任何一项都会在编译期暴露，不做静默回退。
 */
enum class UkiyoeIcon(@DrawableRes val res: Int) {
'''


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def icon_ids():
    text = open(os.path.join(MATERIAL, "gen", "prompts.sh"), encoding="utf-8").read()
    start = text.index("ALL_ICONS=") + len("ALL_ICONS=") + 1
    return text[start:text.index('"', start + 1)].split()


def camel(icon_id):
    return "".join(part.capitalize() for part in icon_id.split("-"))


def main():
    os.makedirs(os.path.dirname(MANIFEST), exist_ok=True)
    ids = icon_ids()
    if len(ids) != 51 or len(set(ids)) != 51:
        raise SystemExit(f"图标清单应为 51 个唯一 ID，实际 {len(ids)} / {len(set(ids))}")
    for bucket in BUCKETS:
        os.makedirs(os.path.join(RES, "drawable-" + bucket), exist_ok=True)

    lines = [HEADER]
    mapping = []
    manifest = {"buckets": BUCKETS, "icons": {}, "files": {}}
    total = 0
    files = 0
    expected_files = set()
    for icon_id in ids:
        source = os.path.join(OUT, f"{icon_id}.webp")
        if not os.path.exists(source):
            raise SystemExit(f"素材/ukiyoe/out 里没有 {icon_id}，先跑 process_icons.py")
        name = "ukiyoe_" + icon_id.replace("-", "_")
        if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            raise SystemExit(f"资源名不合法: {name}")
        image = Image.open(source).convert("RGBA")
        if image.size[0] != image.size[1]:
            raise SystemExit(f"{source} 不是正方形: {image.size}")
        enum_name = camel(icon_id)
        lines.append(f"    {enum_name}(R.drawable.{name}),\n")
        mapping.append(f"    DoodleIcon.{enum_name} -> UkiyoeIcon.{enum_name}\n")
        per_bucket = {}
        for bucket, size in BUCKETS.items():
            target = os.path.join(RES, "drawable-" + bucket, name + ".webp")
            image.resize((size, size), Image.LANCZOS).save(target, "WEBP", lossless=True, quality=100, method=6)
            digest = sha256(target)
            nbytes = os.path.getsize(target)
            total += nbytes
            files += 1
            expected_files.add((bucket, name + ".webp"))
            per_bucket[bucket] = {
                "path": os.path.relpath(target, ROOT),
                "size": [size, size],
                "bytes": nbytes,
                "sha256": digest,
            }
            manifest["files"][os.path.relpath(target, ROOT)] = per_bucket[bucket]
        manifest["icons"][icon_id] = {
            "drawable": name,
            "enum": enum_name,
            "outSha256": sha256(source),
            "res": per_bucket,
        }
    lines.append("}\n")
    lines.append("\n")
    lines.append(
        "/**\n"
        " * 语义映射：涂鸦图标枚举 -> 国风简约图标枚举。\n"
        " * `when` 穷尽且没有 else：漏掉任何一个图标都会编译失败，不会静默回退到 doodle_* 资源。\n"
        " */\n"
        "fun DoodleIcon.ukiyoe(): UkiyoeIcon = when (this) {\n"
    )
    lines.extend(mapping)
    lines.append("}\n")
    os.makedirs(os.path.dirname(KT), exist_ok=True)
    open(KT, "w", encoding="utf-8").write("".join(lines))

    # 清理本流水线自己的孤儿 ukiyoe_* 资源（只删 ukiyoe_ 前缀，绝不碰 doodle_*）
    orphans = []
    for bucket in BUCKETS:
        d = os.path.join(RES, "drawable-" + bucket)
        for fn in os.listdir(d):
            if fn.startswith("ukiyoe_") and fn.endswith(".webp") and (bucket, fn) not in expected_files:
                os.remove(os.path.join(d, fn))
                orphans.append(os.path.join("drawable-" + bucket, fn))
    manifest["orphansRemoved"] = orphans
    manifest["kt"] = {"path": os.path.relpath(KT, ROOT), "sha256": sha256(KT)}
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")

    print(f"{len(ids)} 个图标 × {len(BUCKETS)} 档 = {files} 个文件，共 {total // 1024} KB")
    for bucket in BUCKETS:
        print("->", os.path.join(RES, "drawable-" + bucket))
    print("->", KT)
    if orphans:
        print("清理孤儿:", ", ".join(orphans))


if __name__ == "__main__":
    main()
