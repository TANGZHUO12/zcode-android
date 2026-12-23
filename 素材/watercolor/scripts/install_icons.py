# -*- coding: utf-8 -*-
"""把处理好的水彩极简图标（素材/watercolor/out/icons/）装进独立副本工程，并生成 WatercolorIcons.kt。

    python3 素材/watercolor/scripts/install_icons.py

独立水彩流水线：
  - 只写 watercolor_* 资源，绝不写 doodle_*，不覆盖 DoodleIcons.kt；
  - 51 个图标 × 三个密度档，每档统一尺寸：xhdpi 96、xxhdpi 144、xxxhdpi 192（无损 WebP，透明底）；
  - 生成 ui/icons/WatercolorIcons.kt：WatercolorIcon 枚举 + DoodleIcon.watercolor() 穷尽映射（没有 else，
    少一个图标或资源都是编译错误，不存在静默回退到 doodle_* 资源的路径）；
  - 写入 素材/watercolor/manifest/install.json 记录每个产物的 SHA-256 与像素尺寸（out -> res 哈希链）。
"""
import hashlib
import json
import os
import re
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils as R  # noqa: E402
from process_icons import resize_rgba  # noqa: E402

ROOT = R.ROOT
WC = R.WC
OUT = R.OUT_ICONS
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
KT = os.path.join(
    ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "WatercolorIcons.kt"
)
MANIFEST = os.path.join(WC, "manifest", "install.json")
BUCKETS = {"xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}

HEADER = '''package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/watercolor/scripts/install_icons.py 生成，不要手改。
// 图标清单在 素材/watercolor/gen/prompts.sh 的 ALL_ICONS（与 素材/gen/prompts.sh 的 51 个语义 ID 完全一致、顺序一致）。
// 独立水彩极简流水线：不改 DoodleIcons.kt，不写 doodle_* 资源。

/**
 * 水彩极简风格的图标：LibTV（Seedream 5.5，透明背景）按文字 + 两张风格参考图生成，
 * 统一透明底、居中留白、无贴纸白边（见 `素材/watercolor/`）。墨线负责识别，透明水彩按语义固定分配颜色
 * （水蓝 = 新建 / 发送；嫩叶绿 = 项目与文件；青绿 = 数据 / 安全 / 浏览；暖黄 = 工作流 / 命令 / 终端；
 * 杏粉 = 设置 / 个人；玫粉 = 对话 / 插件；淡紫 = 模型 / 技能 / 运行时），不是全蓝。
 * 与 [DoodleIcon] 一一对应，资源名 `watercolor_<id>`，xhdpi / xxhdpi / xxxhdpi 三档齐全。
 * 缺失任何一项都会在编译期暴露，不做静默回退。
 */
enum class WatercolorIcon(@DrawableRes val res: Int) {
'''


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def camel(icon_id):
    return "".join(part.capitalize() for part in icon_id.split("-"))


def main():
    os.makedirs(os.path.dirname(MANIFEST), exist_ok=True)
    ids = R.icon_ids()
    if len(ids) != 51 or len(set(ids)) != 51:
        raise SystemExit(f"图标清单应为 51 个唯一 ID，实际 {len(ids)} / {len(set(ids))}")
    for bucket in BUCKETS:
        os.makedirs(os.path.join(RES, "drawable-" + bucket), exist_ok=True)

    lines = [HEADER]
    mapping = []
    manifest = {"buckets": BUCKETS, "prefix": "watercolor_", "icons": {}, "files": {}}
    total = 0
    files = 0
    expected_files = set()
    for icon_id in ids:
        source = os.path.join(OUT, f"{icon_id}.webp")
        if not os.path.exists(source):
            raise SystemExit(f"素材/watercolor/out/icons 里没有 {icon_id}，先跑 process_icons.py")
        name = R.icon_drawable_name(icon_id)
        if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            raise SystemExit(f"资源名不合法: {name}")
        image = Image.open(source)
        if image.format != "WEBP":
            raise SystemExit(f"{source} 不是 WebP（{image.format}）")
        image = image.convert("RGBA")
        if image.size != (256, 256):
            raise SystemExit(f"{source} 应为 256x256 母版，实际 {image.size}")
        enum_name = camel(icon_id)
        lines.append(f"    {enum_name}(R.drawable.{name}),\n")
        mapping.append(f"    DoodleIcon.{enum_name} -> WatercolorIcon.{enum_name}\n")
        per_bucket = {}
        for bucket, size in BUCKETS.items():
            target = os.path.join(RES, "drawable-" + bucket, name + ".webp")
            tmp = target + ".tmp"
            # 预乘 alpha 后缩放（与处理脚本同一函数），无损 WebP
            resize_rgba(image, (size, size)).save(tmp, "WEBP", lossless=True, quality=100, method=6)
            os.replace(tmp, target)  # 原子写入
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
                "lossless": True,
            }
            manifest["files"][os.path.relpath(target, ROOT)] = per_bucket[bucket]
        manifest["icons"][icon_id] = {
            "drawable": name,
            "enum": enum_name,
            "semanticColor": R.icon_table()[icon_id],
            "outPath": os.path.relpath(source, ROOT),
            "outSha256": sha256(source),
            "res": per_bucket,
        }
    lines.append("}\n")
    lines.append("\n")
    lines.append(
        "/**\n"
        " * 语义映射：涂鸦图标枚举 -> 水彩极简图标枚举。\n"
        " * `when` 穷尽且没有 else：漏掉任何一个图标都会编译失败，不会静默回退到 doodle_* 资源。\n"
        " */\n"
        "fun DoodleIcon.watercolor(): WatercolorIcon = when (this) {\n"
    )
    lines.extend(mapping)
    lines.append("}\n")
    os.makedirs(os.path.dirname(KT), exist_ok=True)
    tmp = KT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("".join(lines))
    os.replace(tmp, KT)  # 原子写入

    # 清理本流水线自己的孤儿 watercolor_* 资源（只删 watercolor_ 前缀，绝不碰 doodle_*）
    orphans = []
    for bucket in BUCKETS:
        d = os.path.join(RES, "drawable-" + bucket)
        for fn in os.listdir(d):
            if fn.startswith("watercolor_") and fn.endswith(".webp") and (bucket, fn) not in expected_files:
                os.remove(os.path.join(d, fn))
                orphans.append(os.path.join("drawable-" + bucket, fn))
            elif fn.startswith("watercolor_") and fn.endswith(".tmp"):
                os.remove(os.path.join(d, fn))
    manifest["orphansRemoved"] = orphans
    manifest["kt"] = {"path": os.path.relpath(KT, ROOT), "sha256": sha256(KT)}
    manifest["totals"] = {"files": files, "bytes": total}
    tmp = MANIFEST + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    os.replace(tmp, MANIFEST)

    print(f"{len(ids)} 个图标 × {len(BUCKETS)} 档 = {files} 个文件，共 {total // 1024} KB")
    for bucket in BUCKETS:
        print("->", os.path.join(RES, "drawable-" + bucket))
    print("->", KT)
    if orphans:
        print("清理孤儿:", ", ".join(orphans))


if __name__ == "__main__":
    main()
