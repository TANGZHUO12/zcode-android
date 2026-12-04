# -*- coding: utf-8 -*-
"""把站酷庆科黄油体整理成 App 里用的字体文件（OFL 开源许可，原件和许可文本在 素材/fonts/）。

    python3 素材/scripts/subset_font.py

界面里的标题、标签、按钮用它；对话正文、说明、代码不用。

字符一个不裁：保留字体原有的全部字符（简体、繁体、日文假名、韩文、全角符号、拉丁扩展等）。
用户 2026-12-05 定的：一开始只留了 3891 个常用字，任务标题、项目名里出现字表以外的字就会掉回系统黑体，
一行字混两种字体，所以宁可文件大一点也要全覆盖。这里只去掉对安卓没用、也不影响字形的东西：
  - TrueType 的微调指令（hinting）：安卓的字体引擎不执行它；
  - 排版特性表（连写、字距微调这类）：界面文字用不上；
  - 数字签名表。
字体本身就没有的字（emoji、极生僻的字）才由系统补上。
"""
import os

from fontTools import subset

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "素材", "fonts", "ZCOOLQingKeHuangYou-Regular.ttf")
OUT = os.path.join(ROOT, "android", "app", "src", "main", "res", "font", "zcode_doodle.ttf")


def main():
    from fontTools.ttLib import TTFont

    before = os.path.getsize(SRC)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    # 原件的全部字符（不指定范围的话工具反而会输出一个空字体，所以要显式给全）。
    all_chars = sorted(TTFont(SRC).getBestCmap())
    unicodes = ",".join(f"U+{cp:04X}" for cp in all_chars)
    subset.main(
        [
            SRC,
            f"--output-file={OUT}",
            f"--unicodes={unicodes}",
            "--no-hinting",
            "--layout-features=",
            "--drop-tables+=DSIG",
            "--name-IDs=1,2",
            "--notdef-outline",
        ]
    )
    # 核对：整理后的字体覆盖的字符不能比原件少。
    after_chars = TTFont(OUT).getBestCmap()
    missing = set(all_chars) - set(after_chars or [])
    print(f"{before // 1024} KB -> {os.path.getsize(OUT) // 1024} KB；字符 {len(all_chars)} -> {len(after_chars or [])}")
    if missing:
        raise SystemExit(f"整理后的字体比原件少了 {len(missing)} 个字符，不能用")


if __name__ == "__main__":
    main()
