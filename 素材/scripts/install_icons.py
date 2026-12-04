# -*- coding: utf-8 -*-
"""把处理好的图标（素材/out/）装进安卓工程，并生成对应的 Kotlin 映射表。

    python3 素材/scripts/install_icons.py

  - 每个图标缩到 96px，存成无损 WebP，放在 res/drawable-xhdpi/（320dpi 档）：
    Q25 的显示密度是 232dpi，dock 上按 36dp 显示约 52px，和这张图几乎是 1:1，不需要运行时大幅缩小。
  - 生成 ui/icons/DoodleIcons.kt：一个枚举，每项对应一张图，顺序照 ALL_ICONS。不要手改，
    改了图标清单就重新生成（gen-all.sh）、处理（process_icons.py）、安装（本脚本）。
"""
import os
import re

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MATERIAL = os.path.join(ROOT, "素材")
OUT = os.path.join(MATERIAL, "out")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res", "drawable-xhdpi")
KT = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "DoodleIcons.kt")
# 两个尺寸：dock 上的按 36dp 左右显示，用 96px；标签页和设置顶条上的按 24dp 以内显示，用 48px。
# 都是让显示时的像素和图片差不多 1:1（Q25 是 232dpi，xhdpi 档的图会被系统先缩到 232/320）。
SIZES = {"dock": 96, "tab": 48, "set": 48}

HEADER = '''package com.tangzhuo.zcode.ui.icons

import androidx.annotation.DrawableRes
import com.tangzhuo.zcode.R

// 由 素材/scripts/install_icons.py 生成，不要手改：图标清单在 素材/gen/prompts.sh 的 ALL_ICONS，
// 改了就重新生成（gen-all.sh）、处理（process_icons.py）、安装（install_icons.py）。

/**
 * 涂鸦风的图标：LibTV（Seedream 5.5）按文字生成、处理成贴纸的透明底图（见 `素材/`）。
 * 用在左侧 dock、项目列表页的三个标签页、设置的分区顶条上。界面里其它小图标还是线画的 ZIcons。
 * 每一项的名字就是图标 id 的驼峰写法，资源名是 doodle_<id>。
 */
enum class DoodleIcon(@DrawableRes val res: Int) {
'''


def icon_ids():
    text = open(os.path.join(MATERIAL, "gen", "prompts.sh"), encoding="utf-8").read()
    start = text.index("ALL_ICONS=") + len("ALL_ICONS=") + 1
    return text[start:text.index('"', start + 1)].split()


def main():
    os.makedirs(RES, exist_ok=True)
    lines = [HEADER]
    total = 0
    count = 0
    for icon_id in icon_ids():
        source = os.path.join(OUT, f"{icon_id}.webp")
        if not os.path.exists(source):
            raise SystemExit(f"素材/out 里没有 {icon_id}，先跑 process_icons.py")
        name = "doodle_" + icon_id.replace("-", "_")
        if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            raise SystemExit(f"资源名不合法: {name}")
        target = os.path.join(RES, name + ".webp")
        size = SIZES[icon_id.split("-")[0]]
        Image.open(source).convert("RGBA").resize((size, size), Image.LANCZOS).save(target, "WEBP", lossless=True)
        total += os.path.getsize(target)
        count += 1
        enum_name = "".join(part.capitalize() for part in icon_id.split("-"))
        lines.append(f"    {enum_name}(R.drawable.{name}),\n")
    lines.append("}\n")
    os.makedirs(os.path.dirname(KT), exist_ok=True)
    open(KT, "w", encoding="utf-8").write("".join(lines))
    print(f"{count} 个图标，共 {total // 1024} KB")
    print("->", RES)
    print("->", KT)


if __name__ == "__main__":
    main()
