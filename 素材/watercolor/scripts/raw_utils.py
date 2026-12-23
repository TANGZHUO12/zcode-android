# -*- coding: utf-8 -*-
"""水彩极简流水线共用的原图 / 节点 JSON 检查工具。

独立水彩极简素材工具函数（与国风皮肤管线无关）。
生成脚本（gen.sh / gen-all.sh）、处理脚本（process_icons.py / process_surfaces.py）和
校验脚本（validate_assets.py）都用这里同一套规则，避免「能下载但处理时报错」或
「损坏的原图被跳过/覆盖」这类不一致。

与国风版的差别：
  - 资产分两类：51 个语义图标（icon）与 26 个表面素材（surface），用同一套
    raw/<kind>-<id>-<n>.* 证据命名；节点名统一 watercolor-<id>-<n>；
  - 图标沿用「正方形、主体居中、不贴边、透明充足」规则；
  - 表面不套用「主体必须居中 / 四周留白」的图标规则：外框是满幅边框，笔触是横贯整幅的细线，
    按各自的几何规则校验（覆盖率、长宽比、中央是否透明 / 填充）；
  - LibTV JSON 里提示词的 {{Node <key>}} 会被还原成 {{Node "节点名"}} 再与 prompt.txt 比较；
  - 新增色彩画像（color_profile）：统计彩色像素的色族分布，用来守住「多语义色，不是全蓝」。

命令行用法（gen.sh 调用）：
    python3 raw_utils.py check-png <png> [icon|surface:<id>]
    python3 raw_utils.py check-json <json> [节点名]
    python3 raw_utils.py next-attempt <raw目录> <资产id> <起始序号>
    python3 raw_utils.py node-name-present <node-list.json> <节点名>
退出码 0 表示通过 / 可用，非 0 表示不通过；失败原因打印在 stdout。
"""
import json
import os
import re
import subprocess
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
WC = os.path.join(ROOT, "素材", "watercolor")
PROMPTS_SH = os.path.join(WC, "gen", "prompts.sh")
RAW = os.path.join(WC, "raw")
OUT_ICONS = os.path.join(WC, "out", "icons")
OUT_SURFACES = os.path.join(WC, "out", "surfaces")
CANVAS_JSON = os.path.join(WC, "manifest", "canvas.json")

PREFIX = "watercolor-"
MIN_RAW_SIZE = 1024          # 图标原图最短边
MIN_SURFACE_RAW_SIZE = 600   # 表面原图最短边（21:9 / 16:9 的短边较小）
NOISE_ALPHA = 24
MIN_SUBJECT_FRACTION = 0.15
MIN_TRANSPARENT_FRACTION = 0.10
BORDER_ALPHA_LIMIT = 128
VALID_SUFFIXES = ("png", "json", "prompt.txt", "params.json", "gen.log", "download.log", "download.path",
                  "import.json")
# 提示词必须禁止的内容：写成「不要文字、字母、数字、Logo、水印、动物」这种一个「不要」带一串的列表即可。
FORBIDDEN_TOKENS = ("文字", "字母", "数字", "Logo", "水印", "动物")
SUBJECT_FORBIDDEN_WORDS = ("蛇", "象", "猫", "狗", "猴", "恐龙", "螃蟹", "公爵", "吉祥物", "动物", "人物", "角色",
                           "PHP", "JDK", "Logo", "字样")


NEGATION_RE = re.compile(r"(不要|没有|不画|不含|不带|并非|不是)[^，。；]*")


def subject_violations(subject_line_text):
    """主体描述（subject_of 的一行）里不允许出现的内容：具体的动物 / 品牌 / 文字字样。
    否定短语（「没有字母」「不画五官」）先剔除再查，避免把「禁止」误报成「出现」。"""
    text = NEGATION_RE.sub("", subject_line_text.split('echo "', 1)[-1]).replace("S 形", "弯形")
    hits = [w for w in SUBJECT_FORBIDDEN_WORDS if w in text]
    if re.search(r"[A-Za-z0-9]", text):
        hits.append("字母/数字")
    return hits


def missing_constraints(prompt):
    """返回提示词里没有明确禁止的内容（每一项都要出现在某个「不要…。」句子内）；另外必须有「透明背景」。"""
    missing = [tok for tok in FORBIDDEN_TOKENS if not re.search(r"不要[^。]*?" + re.escape(tok), prompt)]
    if "透明背景" not in prompt:
        missing.append("透明背景")
    return missing
RATIO_TOLERANCE = 0.04       # 实际宽高比与声明比例的相对容差

# 色族：提示词里的色名 -> 色族 key（与 prompts.sh 的 color_family_of 一致）
COLOR_FAMILIES = {
    "水蓝": "blue", "蓝色": "blue",
    "嫩叶绿": "green", "绿色": "green",
    "青绿": "teal", "青绿色": "teal",
    "暖黄": "yellow", "暖黄色": "yellow", "杏色": "yellow",
    "杏粉": "apricot", "珊瑚橙": "apricot",
    "珊瑚红": "coral",
    "玫瑰粉": "pink", "玫粉": "pink", "粉紫色": "pink",
    "淡紫": "purple", "紫色": "purple",
}
FAMILY_LABEL = {
    "blue": "水蓝", "green": "嫩叶绿", "teal": "青绿", "yellow": "暖黄",
    "apricot": "杏粉", "coral": "珊瑚红", "pink": "玫粉", "purple": "淡紫",
}
# HSV 色相分段（0..180，即色相度数 / 2）。用 2026-12 第二轮已确认样张校准：
#   水蓝 200°±20、嫩叶绿 60°±25、暖黄 40-60°（杏色 30-40°）、杏粉/珊瑚橙 0-32°、玫粉 340°±20、淡紫 250-280°。
HUE_BANDS = (
    ("coral", 0, 5), ("apricot", 5, 16), ("yellow", 16, 25), ("green", 25, 50),
    ("teal", 50, 95), ("blue", 95, 120), ("purple", 120, 142), ("pink", 142, 175), ("coral", 175, 180),
)
COLOR_MIN_ALPHA = 160
COLOR_MIN_SAT = 0.14
COLOR_MIN_VAL = 0.45
# 校验时每个色族可接受的色族集合（主色 + 同族辅色）；非水蓝资产同时要求水蓝占比不过高。
FAMILY_COMPAT = {
    "blue": {"blue"}, "green": {"green"}, "teal": {"teal", "green"},
    "yellow": {"yellow", "apricot"}, "apricot": {"apricot", "coral"}, "coral": {"coral", "apricot"},
    "pink": {"pink", "purple", "coral"}, "purple": {"purple", "pink"},
}
MIN_EXPECTED_SHARE = 0.55   # 兼容色族合计占彩色像素的比例下限
MAX_BLUE_SHARE_OTHERS = 0.25  # 非水蓝资产里水蓝占比上限（守住「不是全蓝」）


# ------------------------------------------------------------------ 提示词表（prompts.sh 是唯一事实来源）

def _bash_table(fn, ids):
    """用 bash 3.2 source prompts.sh，一次性取出每个 id 的属性，避免重复起进程。"""
    script = (
        '. "$1"; shift; fn="$1"; shift; '
        'for id in "$@"; do printf "%s\\t" "$id"; "$fn" "$id" || echo "?"; done'
    )
    out = subprocess.check_output(
        ["/bin/bash", "-c", script, "bash", PROMPTS_SH, fn, *ids], cwd=ROOT, encoding="utf-8"
    )
    table = {}
    for line in out.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        table[parts[0]] = parts[1] if len(parts) > 1 else "?"
    return table


def _split_list(text, name):
    start = text.index(name + "=") + len(name + "=")
    m = re.search(r'"([^"]*)"', text[start:])
    return m.group(1).split()


def _read_prompts():
    with open(PROMPTS_SH, encoding="utf-8") as f:
        return f.read()


def icon_ids():
    return _split_list(_read_prompts(), "ALL_ICONS")


def surface_ids():
    return _split_list(_read_prompts(), "ALL_SURFACES")


_TABLE_CACHE = {}


def icon_table():
    """{id: {"name","where","primary","secondary","family"}}"""
    if "icon" not in _TABLE_CACHE:
        ids = icon_ids()
        names = _bash_table("icon_name_of", ids)
        wheres = _bash_table("icon_where_of", ids)
        colors = _bash_table("color_of", ids)
        fams = _bash_table("color_family_of", [c.split("|")[0] for c in colors.values()])
        table = {}
        for i in ids:
            primary, _, secondary = colors[i].partition("|")
            table[i] = {
                "name": names[i], "where": wheres[i],
                "primary": primary, "secondary": secondary, "family": fams[primary],
            }
        _TABLE_CACHE["icon"] = table
    return _TABLE_CACHE["icon"]


def surface_table():
    """{id: {"kind","ratio","mode","color","family"}}"""
    if "surface" not in _TABLE_CACHE:
        ids = surface_ids()
        kinds = _bash_table("surface_kind_of", ids)
        ratios = _bash_table("surface_ratio_of", ids)
        modes = _bash_table("surface_mode_of", ids)
        colors = _bash_table("surface_color_of", ids)
        table = {}
        for i in ids:
            table[i] = {
                "kind": kinds[i], "ratio": ratios[i], "mode": modes[i],
                "color": colors[i], "family": COLOR_FAMILIES[colors[i]],
            }
        _TABLE_CACHE["surface"] = table
    return _TABLE_CACHE["surface"]


def asset_kind(asset_id):
    """icon / surface / None"""
    if asset_id in icon_table():
        return "icon"
    if asset_id in surface_table():
        return "surface"
    return None


def icon_prompt(asset_id, n=1):
    """直接向 prompts.sh 要完整提示词（与 gen.sh 写入 raw 的文本逐字一致）。"""
    script = '. "$1"; prompt_of "$2" "$3"'
    return subprocess.check_output(
        ["/bin/bash", "-c", script, "bash", PROMPTS_SH, asset_id, str(n)], cwd=ROOT, encoding="utf-8"
    ).rstrip("\n")


def surface_prompt(asset_id, n=1):
    script = '. "$1"; surface_prompt_of "$2" "$3"'
    return subprocess.check_output(
        ["/bin/bash", "-c", script, "bash", PROMPTS_SH, asset_id, str(n)], cwd=ROOT, encoding="utf-8"
    ).rstrip("\n")


def asset_prompt(asset_id, n=1):
    kind = asset_kind(asset_id)
    if kind == "icon":
        return icon_prompt(asset_id, n)
    if kind == "surface":
        return surface_prompt(asset_id, n)
    raise KeyError(asset_id)


DARK_LIGHT_LINE_SURFACES = {"frame_card_dark", "frame_dialog_dark", "frame_menu_dark", "frame_input_dark",
                            "frame_input_focus_dark", "frame_input_error_dark", "divider_dark", "button_secondary_dark"}


def surface_resource_name(surface_id):
    return "watercolor_" + surface_id


def icon_drawable_name(icon_id):
    return "watercolor_" + icon_id.replace("-", "_")


# ------------------------------------------------------------------ 画布绑定

def canvas():
    """读取 manifest/canvas.json（由 gen/setup-canvas.sh 写入）。"""
    with open(CANVAS_JSON, encoding="utf-8") as f:
        return json.load(f)


def ref_key_to_name(canvas_json=None):
    c = canvas_json or canvas()
    return {r["nodeKey"]: r["name"] for r in c["references"]}


def normalize_prompt(text, key_to_name):
    """LibTV 回显的提示词里是 {{Node <nodeKey>}}；还原成发送时的 {{Node "节点名"}}。"""
    def repl(m):
        key = m.group(1).strip()
        if key in key_to_name:
            return '{{Node "%s"}}' % key_to_name[key]
        return m.group(0)
    return re.sub(r"\{\{Node\s+([^}]+?)\}\}", repl, text)


# ------------------------------------------------------------------ PNG 检查

def _rgba_array(path):
    with Image.open(path) as im:
        if im.format != "PNG":
            raise ValueError(f"不是 PNG（{im.format}）")
        im.verify()
    with Image.open(path) as im:
        im.load()  # 完整解码所有像素；截断/损坏的 PNG 会在这里报错
        if im.format != "PNG":
            raise ValueError(f"不是 PNG（{im.format}）")
        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        return np.array(im.convert("RGBA")), has_alpha


def expected_ratio(ratio):
    w, h = ratio.split(":")
    return float(w) / float(h)


def inspect_png(path, spec=None):
    """完整解码并检查原始透明底 PNG；任何问题都返回 ok=False，不抛异常。

    spec=None 或 {"kind": "icon"}：图标规则（正方形、主体居中不贴边、透明充足）。
    spec={"kind": "surface", "surfaceKind": ..., "ratio": "4:3", ...}：表面规则。
    """
    result = {
        "ok": False, "path": path, "error": None, "size": None, "hasAlpha": None,
        "transparentFraction": None, "contentBox": None, "centerAlpha": None,
    }
    if not os.path.isfile(path):
        result["error"] = "文件不存在"
        return result
    if os.path.getsize(path) == 0:
        result["error"] = "文件为空"
        return result
    try:
        arr, has_alpha = _rgba_array(path)
    except Exception as e:  # noqa: BLE001 - 损坏文件可能抛各种异常，统一给出可读原因
        result["error"] = f"无法完整解码: {type(e).__name__}: {e}"
        return result

    h, w = arr.shape[:2]
    result["size"] = [w, h]
    result["hasAlpha"] = bool(has_alpha)
    errors = []
    if not has_alpha:
        errors.append(f"没有透明通道（mode 无 alpha）")
    alpha = arr[:, :, 3]
    transparent = float((alpha == 0).mean())
    result["transparentFraction"] = round(transparent, 6)
    mask = alpha >= NOISE_ALPHA
    if mask.sum() == 0:
        errors.append("图像全透明，没有主体")
        result["error"] = "；".join(errors)
        return result
    ys, xs = np.where(mask)
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    tw, th = x1 - x0, y1 - y0
    result["contentBox"] = [x0, y0, x1, y1]
    cy, cx = h // 2, w // 2
    patch = alpha[max(0, cy - 8):cy + 8, max(0, cx - 8):cx + 8]
    result["centerAlpha"] = int(patch.max()) if patch.size else int(alpha[cy, cx])
    border = np.concatenate(
        [alpha[:4, :].ravel(), alpha[-4:, :].ravel(), alpha[:, :4].ravel(), alpha[:, -4:].ravel()]
    )

    kind = (spec or {}).get("kind", "icon")
    if kind == "icon":
        if w != h:
            errors.append(f"不是正方形: {w}x{h}")
        if min(w, h) < MIN_RAW_SIZE:
            errors.append(f"尺寸过小: {w}x{h}（需要至少 {MIN_RAW_SIZE}x{MIN_RAW_SIZE}）")
        if tw < w * MIN_SUBJECT_FRACTION or th < h * MIN_SUBJECT_FRACTION:
            errors.append(f"主体过小: {tw}x{th}（至少占画布 {int(MIN_SUBJECT_FRACTION * 100)}%）")
        if int(border.max()) >= BORDER_ALPHA_LIMIT:
            errors.append("主体贴边/可能被裁切")
        if transparent < MIN_TRANSPARENT_FRACTION:
            errors.append(f"透明背景不足: {transparent:.2%}（至少 {int(MIN_TRANSPARENT_FRACTION * 100)}%）")
    else:
        errors.extend(_surface_errors(spec, w, h, tw, th, x0, y0, x1, y1, alpha, transparent, result))
    result["ok"] = not errors
    result["error"] = "；".join(errors) if errors else None
    return result


def _surface_errors(spec, w, h, tw, th, x0, y0, x1, y1, alpha, transparent, result):
    """表面素材的几何规则：满幅边框 / 横贯笔触不能用「主体必须居中留白」去套。"""
    errors = []
    skind = spec.get("surfaceKind", "stroke")
    ratio = spec.get("ratio", "1:1")
    if min(w, h) < MIN_SURFACE_RAW_SIZE:
        errors.append(f"尺寸过小: {w}x{h}（表面至少 {MIN_SURFACE_RAW_SIZE}px）")
    exp = expected_ratio(ratio)
    actual = w / h
    if abs(actual - exp) / exp > RATIO_TOLERANCE:
        errors.append(f"宽高比 {actual:.3f} 与声明比例 {ratio}（{exp:.3f}）不符")
    if transparent < 0.02:
        errors.append(f"透明区域不足: {transparent:.2%}（表面素材必须带透明背景）")
    cover_w, cover_h = tw / w, th / h
    result["coverage"] = [round(cover_w, 4), round(cover_h, 4)]
    box_aspect = tw / th
    center = result.get("centerAlpha", 0)
    if skind in ("frame_clear", "frame_fill"):
        if cover_w < 0.60 or cover_h < 0.30:
            errors.append(f"外框没有接近满幅: 覆盖 {cover_w:.0%}x{cover_h:.0%}（至少 60%x30%）")
        # 外框自身的长宽比随声明比例而变：竖向菜单约 0.6-0.9，横向卡片 / 对话框约 1.4-2.2，扁长输入框 2-7
        if exp < 1:
            lo, hi = 0.40, 1.20
        elif exp < 2:
            lo, hi = 1.05, 4.50
        else:
            lo, hi = 1.20, 8.00
        if not lo <= box_aspect <= hi:
            errors.append(f"外框长宽比异常: {box_aspect:.2f}（声明比例 {ratio} 下应在 {lo}-{hi}）")
        if skind == "frame_clear" and center >= 24:
            errors.append(f"卡片外框中央应是透明的，实际中心 alpha={center}")
        if skind == "frame_fill" and center < 250:
            errors.append(f"外框内部应有不透明纸面，实际中心 alpha={center}")
    elif skind == "stroke":
        if cover_w < 0.50:
            errors.append(f"笔触没有横贯画面: 宽度覆盖 {cover_w:.0%}（至少 50%）")
        if cover_h > 0.40:
            errors.append(f"笔触过厚: 高度覆盖 {cover_h:.0%}（应不超过 40%）")
        if box_aspect < 4.0:
            errors.append(f"笔触应是横向细长: 内容长宽比 {box_aspect:.2f}")
    elif skind == "button":
        if cover_w < 0.55 or cover_h < 0.30:
            errors.append(f"按钮水彩面没有接近满幅: 覆盖 {cover_w:.0%}x{cover_h:.0%}（至少 55%x30%）")
        if not 1.5 <= box_aspect <= 7.0:
            errors.append(f"按钮水彩面长宽比异常: {box_aspect:.2f}")
        if center < 250 and spec.get("surfaceId", "") not in ("button_secondary", "button_secondary_dark"):
            errors.append(f"按钮中央应有水彩色面，实际中心 alpha={center}")
    elif skind == "loading":
        if not 0.6 <= box_aspect <= 1.6:
            errors.append(f"加载圆环应接近正圆: 内容长宽比 {box_aspect:.2f}")
        if cover_w < 0.25:
            errors.append(f"加载圆环过小: 宽度覆盖 {cover_w:.0%}")
        if center >= 24:
            errors.append(f"加载圆环中央应是透明的，实际中心 alpha={center}")
    return errors


def _dilate_vertical(mask, k):
    """垂直方向的最大值膨胀（半宽 k 行），把手绘线的上下起伏并进同一行块。"""
    out = mask.copy()
    for d in range(1, k + 1):
        out[d:, :] |= mask[:-d, :]
        out[:-d, :] |= mask[d:, :]
    return out


def _merge_blocks(blocks, max_gap):
    """把间隔小于 max_gap 行的行块合并（手绘线被水彩遮断时会裂成相邻的几块）。"""
    merged = []
    for b in blocks:
        if merged and b[0] - merged[-1][1] <= max_gap:
            merged[-1] = (merged[-1][0], b[1])
        else:
            merged.append(b)
    return merged


def _row_blocks(cover, thr=0.50):
    rows = np.where(cover >= thr)[0]
    blocks = []
    if len(rows):
        s = p = int(rows[0])
        for r in rows[1:]:
            r = int(r)
            if r != p + 1:
                blocks.append((s, p))
                s = r
            p = r
        blocks.append((s, p))
    return blocks


def line_mask(arr, mode):
    """线条像素掩码。

    clear：中央透明的外框，不透明像素即线条；
    light：浅色纸面上的深灰黑墨线（亮度低）；
    dark ：深墨蓝灰纸面上的米白浅线（亮度高）。
    """
    alpha = arr[:, :, 3]
    rgb = arr[:, :, :3].astype(np.float32) / 255.0
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    if mode == "light":
        return (alpha >= 128) & (lum < 0.80)
    if mode == "dark":
        return (alpha >= 128) & (lum > 0.62)
    return alpha >= 128


def has_title_divider(rgba_or_path, mode="clear", min_cover=0.50):
    """对话框外框是否带标题分隔线，以及标题区占外框高度的比例。

    逐行统计线条像素覆盖率（先做少量垂直膨胀，吸收手绘线的起伏），找覆盖 ≥ min_cover 的行块：
    普通卡片外框只有上、下两条边线（2 个行块）；对话框在两者之间多出一条标题分隔线（≥ 3 个行块）。
    返回的 titleZone =（分隔线行块起点 − 上边线行块终点）/（下边线行块起点 − 上边线行块终点），
    供主题排布标题区使用。深浅两种对话框都适用，只是线条掩码不同。
    """
    if isinstance(rgba_or_path, str):
        with Image.open(rgba_or_path) as im:
            arr = np.array(im.convert("RGBA"))
    else:
        arr = np.array(rgba_or_path.convert("RGBA"))
    h = arr.shape[0]
    mask = _dilate_vertical(line_mask(arr, mode), max(2, int(round(h * 0.003))))
    cover = mask.mean(axis=1)
    blocks = _merge_blocks(_row_blocks(cover, min_cover), max(3, int(round(h * 0.03))))  # 同一条粗 / 抖动的线并成一块
    result = {"ok": False, "mode": mode, "blocks": [list(b) for b in blocks[:6]], "blockCount": len(blocks),
              "titleZone": None}
    if len(blocks) < 3:
        result["bestCover"] = round(float(cover.max()) if cover.size else 0.0, 4)
        return result
    top, divider, bottom = blocks[0], blocks[1], blocks[-1]
    frame_h = bottom[0] - top[1]
    if frame_h <= 0 or not (0 < divider[0] - top[1] < frame_h):
        return result
    result["titleZone"] = round((divider[0] - top[1]) / frame_h, 4)
    result["topEdge"] = list(top)
    result["bottomEdge"] = list(bottom)
    result["divider"] = list(divider)
    result["dividerCover"] = round(float(cover[divider[0]:divider[1] + 1].max()), 4)
    result["ok"] = True
    return result


# ------------------------------------------------------------------ 色彩画像

def color_profile(rgba_or_path):
    """彩色像素（alpha≥160、饱和度与明度达到阈值）的色族占比。

    返回 {"coloredFraction": 彩色像素占不透明像素的比例, "shares": {family: 占比}, "dominant": family}
    """
    if isinstance(rgba_or_path, str):
        with Image.open(rgba_or_path) as im:
            arr = np.array(im.convert("RGBA"))
    else:
        arr = np.array(rgba_or_path.convert("RGBA"))
    a = arr[:, :, 3]
    opaque = a >= COLOR_MIN_ALPHA
    if opaque.sum() == 0:
        return {"coloredFraction": 0.0, "shares": {}, "dominant": None}
    rgb = arr[:, :, :3].astype(np.float32) / 255.0
    mx = rgb.max(axis=2)
    mn = rgb.min(axis=2)
    delta = mx - mn
    sat = np.where(mx > 0, delta / np.maximum(mx, 1e-6), 0)
    # 色相（度）
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    hue = np.zeros_like(mx)
    nz = delta > 1e-6
    idx = nz & (mx == r)
    hue[idx] = (60 * ((g - b) / np.where(delta == 0, 1, delta)) % 360)[idx]
    idx = nz & (mx == g) & ~(mx == r)
    hue[idx] = (60 * ((b - r) / np.where(delta == 0, 1, delta)) + 120)[idx]
    idx = nz & (mx == b) & ~(mx == r) & ~(mx == g)
    hue[idx] = (60 * ((r - g) / np.where(delta == 0, 1, delta)) + 240)[idx]
    colored = opaque & (sat >= COLOR_MIN_SAT) & (mx >= COLOR_MIN_VAL)
    total = int(colored.sum())
    shares = {}
    for fam, lo, hi in HUE_BANDS:
        # HUE_BANDS 用 0..180（度数 / 2），与 OpenCV 约定一致；同一色族可能分成两段（珊瑚红跨 0°），要累加
        band = colored & (((hue / 2 >= lo) & (hue / 2 < hi)) if lo < hi else ((hue / 2 >= lo) | (hue / 2 < hi)))
        shares[fam] = shares.get(fam, 0.0) + (float(band.sum()) / total if total else 0.0)
    shares = {k: round(v, 4) for k, v in shares.items() if v > 0}
    dominant = max(shares, key=shares.get) if shares else None
    return {
        "coloredFraction": round(total / float(opaque.sum()), 4),
        "shares": shares,
        "dominant": dominant,
    }


# ------------------------------------------------------------------ LibTV JSON

def inspect_libtv_json(path, expected_name=None):
    """检查 LibTV node --run 的 NDJSON 输出是否是成功终态、节点名是否正确。"""
    result = {"ok": False, "error": None, "name": None, "status": None, "nodeKey": None, "taskId": None}
    if not os.path.isfile(path):
        result["error"] = "JSON 文件不存在"
        return result
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
        if not text.strip():
            result["error"] = "JSON 文件为空"
            return result
        recs = [json.loads(line) for line in text.splitlines() if line.strip()]
    except Exception as e:  # noqa: BLE001
        result["error"] = f"JSON 解析失败: {type(e).__name__}: {e}"
        return result
    if not isinstance(recs, list) or not recs:
        result["error"] = "JSON 中没有记录"
        return result
    params_recs = []
    names = []
    statuses = []
    for rec in recs:
        if not isinstance(rec, dict):
            continue
        if rec.get("status") is not None:
            statuses.append(rec.get("status"))
            result["status"] = rec.get("status")
        data = rec.get("data")
        if isinstance(data, dict):
            if isinstance(data.get("name"), str):
                names.append(data["name"])
            if isinstance(data.get("params"), dict):
                params_recs.append(rec)
    if not params_recs:
        result["error"] = "原始 JSON 中没有 data.params"
        return result
    if expected_name:
        if expected_name not in names:
            got = sorted(set(names))
            result["error"] = f"节点名不匹配: 期望 {expected_name}，实际 {got}"
            return result
        result["name"] = expected_name
    elif names:
        result["name"] = names[-1]
    if 2 not in statuses:
        result["error"] = "没有 status=2 的成功终态"
        return result
    result["nodeKey"] = params_recs[-1].get("nodeKey") or recs[-1].get("nodeKey")
    result["taskId"] = params_recs[-1].get("taskId") or recs[-1].get("taskId")
    result["ok"] = True
    return result


# ------------------------------------------------------------------ raw 目录里的尝试记录

def list_raw_attempts(raw_dir, asset_id):
    """列出某个资产在 raw 目录里出现过的所有序号（按序号从大到小）。"""
    pattern = re.compile(r"^" + PREFIX + re.escape(asset_id) + r"-(\d+)\.(.+)$")
    found = {}
    if os.path.isdir(raw_dir):
        for fn in os.listdir(raw_dir):
            m = pattern.match(fn)
            if not m:
                continue
            n = int(m.group(1))
            found.setdefault(n, set()).add(m.group(2))
    attempts = []
    for n in sorted(found, reverse=True):
        base = os.path.join(raw_dir, f"{PREFIX}{asset_id}-{n}")
        attempts.append(
            {"attempt": n, "suffixes": sorted(found[n]), "png": base + ".png", "json": base + ".json",
             "base": base, "imported": os.path.exists(base + ".import.json")}
        )
    return attempts


def select_raw(raw_dir, asset_id, spec=None):
    """选择序号最大且能完整解码、符合规格的原图。

    返回 (selected, skipped)：
      selected = {"attempt": n, "png": path, "info": inspect_png 结果} 或 None
      skipped  = 比选中序号更高、但 PNG 缺失或损坏/不合格的尝试列表（按序号从大到小），
                 每项 {"attempt": n, "file": png_path, "reason": 原因}
    """
    if spec is None:
        kind = asset_kind(asset_id)
        spec = {"kind": kind}
        if kind == "surface":
            spec.update(surface_table()[asset_id])
            spec["surfaceKind"] = spec["kind"]
            spec["kind"] = "surface"
            spec["surfaceId"] = asset_id
    skipped = []
    for item in list_raw_attempts(raw_dir, asset_id):
        n = item["attempt"]
        png = item["png"]
        if not os.path.exists(png):
            skipped.append({"attempt": n, "file": png, "reason": "缺少 PNG 文件"})
            continue
        info = inspect_png(png, spec)
        if info["ok"]:
            return {"attempt": n, "png": png, "info": info, "imported": item["imported"]}, skipped
        skipped.append({"attempt": n, "file": png, "reason": info["error"] or "PNG 不合格"})
    return None, skipped


def next_attempt(raw_dir, asset_id, start):
    """返回一个未被本地文件占用、也不早于已有尝试的新序号。"""
    attempts = [item["attempt"] for item in list_raw_attempts(raw_dir, asset_id)]
    start = int(start)
    if start not in attempts and all(n < start for n in attempts):
        return start
    candidate = max([start] + attempts) + 1
    while candidate in attempts:
        candidate += 1
    return candidate


def _collect_names(obj, out, depth=0):
    if depth > 6:
        return
    if isinstance(obj, dict):
        name = obj.get("name")
        if isinstance(name, str) and name.strip():
            out.add(name.strip())
        for v in obj.values():
            _collect_names(v, out, depth + 1)
    elif isinstance(obj, list):
        for v in obj:
            _collect_names(v, out, depth + 1)


def node_name_present(node_list_path, name):
    """在 `libtv node list` 输出的 JSON 里查找节点展示名（递归找 name 字段）。"""
    try:
        with open(node_list_path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:  # noqa: BLE001
        return False
    names = set()
    _collect_names(data, names)
    return name in names


def _cli(argv):
    if len(argv) < 3:
        print("用法: raw_utils.py check-png <png> [icon|surface:<id>] | check-json <json> [name] | "
              "next-attempt <raw> <id> <n> | node-name-present <file> <name> | has-valid <raw> <id> | kind <id>")
        return 2
    cmd = argv[1]
    if cmd == "check-png":
        spec = None
        if len(argv) > 3:
            arg = argv[3]
            if arg.startswith("surface:"):
                sid = arg.split(":", 1)[1]
                spec = dict(surface_table()[sid])
                spec["surfaceKind"] = spec["kind"]
                spec["kind"] = "surface"
                spec["surfaceId"] = sid
            else:
                spec = {"kind": "icon"}
        info = inspect_png(argv[2], spec)
        if info["ok"]:
            return 0
        print(info["error"])
        return 1
    if cmd == "check-json":
        expected = argv[3] if len(argv) > 3 else None
        info = inspect_libtv_json(argv[2], expected)
        if info["ok"]:
            return 0
        print(info["error"])
        return 1
    if cmd == "next-attempt":
        if len(argv) < 5:
            print("用法: raw_utils.py next-attempt <raw目录> <资产id> <起始序号>")
            return 2
        print(next_attempt(argv[2], argv[3], argv[4]))
        return 0
    if cmd == "node-name-present":
        if len(argv) < 4:
            return 2
        return 0 if node_name_present(argv[2], argv[3]) else 1
    if cmd == "has-valid":
        # raw 目录里是否已有「序号最大且合格」的原图（gen-all.sh 用它决定是否跳过）
        if len(argv) < 4:
            return 2
        selected, _ = select_raw(argv[2], argv[3])
        if selected is not None:
            print(selected["attempt"])
            return 0
        return 1
    if cmd == "kind":
        k = asset_kind(argv[2]) if len(argv) > 2 else None
        print(k or "?")
        return 0 if k else 1
    print(f"未知子命令: {cmd}")
    return 2


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
