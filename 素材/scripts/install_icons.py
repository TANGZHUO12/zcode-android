# -*- coding: utf-8 -*-
"""把处理好的图标（素材/out/）装进安卓工程，并生成对应的 Kotlin 映射表。

    python3 素材/scripts/install_icons.py

  - 每个图标出三个密度档，都是无损 WebP：xhdpi（320dpi）、xxhdpi（480dpi）、xxxhdpi（640dpi），
    系统按设备的显示密度自动挑最合适的一档。Q25（232dpi）拿 xhdpi 的，P26（416dpi）拿 xxhdpi 的，
    显示时图的像素都比屏幕上要画的多，两台都是清楚的。dock 上的图标大一些，标签页和设置分区上的小一些。
  - 生成 ui/icons/DoodleIcons.kt：一个枚举，每项对应一张图，顺序照 ALL_ICONS。不要手改，
    改了图标清单就重新生成（gen-all.sh）、处理（process_icons.py）、安装（本脚本）。
"""
import os
import re

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MATERIAL = os.path.join(ROOT, "素材")
OUT = os.path.join(MATERIAL, "out")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
KT = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "DoodleIcons.kt")
# 三个密度档各自的边长（像素）：xhdpi 是 2 倍、xxhdpi 3 倍、xxxhdpi 4 倍。
# dock 上的图标最大按 40dp 左右显示，标签页和设置分区上的按 30dp 以内显示，每档都留了余量。
# 处理后的原图只有 192px，所以 dock 在最高一档就是 192。
BUCKETS = {
    "xhdpi": {"dock": 96, "other": 64},
    "xxhdpi": {"dock": 144, "other": 96},
    "xxxhdpi": {"dock": 192, "other": 128},
}

HEADER = '''package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/scripts/install_icons.py 生成，不要手改：图标清单在 素材/gen/prompts.sh 的 ALL_ICONS，
// 改了就重新生成（gen-all.sh）、处理（process_icons.py）、安装（install_icons.py）。

/**
 * 涂鸦风的图标：LibTV（Seedream 5.5）按文字生成、处理成贴纸的透明底图（见 `素材/`）。
 * 用在左侧 dock、项目列表页的三个标签页、设置的分区顶条、浏览器面板工具条（截图、录屏）上。界面里其它小图标还是线画的 ZIcons。
 * 每一项的名字就是图标 id 的驼峰写法，资源名是 doodle_<id>（三个密度档里各有一张同名的）。
 */
enum class DoodleIcon(@DrawableRes val res: Int) {
'''


def icon_ids():
    text = open(os.path.join(MATERIAL, "gen", "prompts.sh"), encoding="utf-8").read()
    start = text.index("ALL_ICONS=") + len("ALL_ICONS=") + 1
    return text[start:text.index('"', start + 1)].split()


def main():
    lines = [HEADER]
    total = 0
    count = 0
    files = 0
    for bucket in BUCKETS:
        os.makedirs(os.path.join(RES, "drawable-" + bucket), exist_ok=True)
    for icon_id in icon_ids():
        source = os.path.join(OUT, f"{icon_id}.webp")
        if not os.path.exists(source):
            raise SystemExit(f"素材/out 里没有 {icon_id}，先跑 process_icons.py")
        name = "doodle_" + icon_id.replace("-", "_")
        if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            raise SystemExit(f"资源名不合法: {name}")
        image = Image.open(source).convert("RGBA")
        for bucket, sizes in BUCKETS.items():
            size = sizes["dock"] if icon_id.startswith("dock-") else sizes["other"]
            target = os.path.join(RES, "drawable-" + bucket, name + ".webp")
            image.resize((size, size), Image.LANCZOS).save(target, "WEBP", lossless=True)
            total += os.path.getsize(target)
            files += 1
        count += 1
        enum_name = "".join(part.capitalize() for part in icon_id.split("-"))
        lines.append(f"    {enum_name}(R.drawable.{name}),\n")
    lines.append("}\n")
    os.makedirs(os.path.dirname(KT), exist_ok=True)
    open(KT, "w", encoding="utf-8").write("".join(lines))
    print(f"{count} 个图标 × {len(BUCKETS)} 档 = {files} 个文件，共 {total // 1024} KB")
    for bucket in BUCKETS:
        print("->", os.path.join(RES, "drawable-" + bucket))
    print("->", KT)


if __name__ == "__main__":
    main()
