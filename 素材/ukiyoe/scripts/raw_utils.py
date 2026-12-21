# -*- coding: utf-8 -*-
"""国风简约流水线共用的原图 / 节点 JSON 检查工具。

生成脚本（gen.sh / gen-all.sh）、处理脚本（process_icons.py）和校验脚本
（validate_assets.py）都用这里同一套规则，避免「能下载但处理时报错」或
「损坏的原图被跳过/覆盖」这类不一致。

命令行用法（gen.sh 调用）：
    python3 素材/ukiyoe/scripts/raw_utils.py check-png <png>
    python3 素材/ukiyoe/scripts/raw_utils.py check-json <json> [节点名]
    python3 素材/ukiyoe/scripts/raw_utils.py next-attempt <raw目录> <图标id> <起始序号>
    python3 素材/ukiyoe/scripts/raw_utils.py node-name-present <node-list.json> <节点名>
退出码 0 表示通过 / 可用，非 0 表示不通过；失败原因打印在 stdout。
"""
import glob
import json
import os
import re
import sys

import numpy as np
from PIL import Image

MIN_RAW_SIZE = 1024
NOISE_ALPHA = 24
MIN_SUBJECT_FRACTION = 0.15
MIN_TRANSPARENT_FRACTION = 0.10
BORDER_ALPHA_LIMIT = 128
VALID_SUFFIXES = ("png", "json", "prompt.txt", "params.json", "gen.log", "download.log", "download.path")


def inspect_png(path):
    """完整解码并检查原始透明底 PNG 的规格；任何问题都返回 ok=False，不抛异常。"""
    result = {
        "ok": False,
        "path": path,
        "error": None,
        "size": None,
        "transparentFraction": None,
        "contentBox": None,
    }
    if not os.path.isfile(path):
        result["error"] = "文件不存在"
        return result
    if os.path.getsize(path) == 0:
        result["error"] = "文件为空"
        return result
    try:
        with Image.open(path) as im:
            if im.format != "PNG":
                result["error"] = f"不是 PNG（{im.format}）"
                return result
            im.verify()
        with Image.open(path) as im:
            im.load()  # 完整解码所有像素；截断/损坏的 PNG 会在这里报错
            if im.format != "PNG":
                result["error"] = f"不是 PNG（{im.format}）"
                return result
            w, h = im.size
            result["size"] = [w, h]
            rgba = im.convert("RGBA")
            arr = np.array(rgba)
    except Exception as e:  # noqa: BLE001 - 损坏文件可能抛各种异常，统一给出可读原因
        result["error"] = f"无法完整解码: {type(e).__name__}: {e}"
        return result

    errors = []
    if w != h:
        errors.append(f"不是正方形: {w}x{h}")
    if min(w, h) < MIN_RAW_SIZE:
        errors.append(f"尺寸过小: {w}x{h}（需要至少 {MIN_RAW_SIZE}x{MIN_RAW_SIZE}）")

    alpha = arr[:, :, 3]
    transparent = float((alpha == 0).mean())
    result["transparentFraction"] = round(transparent, 6)
    mask = alpha >= NOISE_ALPHA
    if mask.sum() == 0:
        errors.append("图像全透明，没有主体")
    else:
        ys, xs = np.where(mask)
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        tw, th = x1 - x0, y1 - y0
        result["contentBox"] = [x0, y0, x1, y1]
        if tw < w * MIN_SUBJECT_FRACTION or th < h * MIN_SUBJECT_FRACTION:
            errors.append(f"主体过小: {tw}x{th}（至少占画布 {int(MIN_SUBJECT_FRACTION * 100)}%）")
        border = np.concatenate(
            [alpha[:4, :].ravel(), alpha[-4:, :].ravel(), alpha[:, :4].ravel(), alpha[:, -4:].ravel()]
        )
        if int(border.max()) >= BORDER_ALPHA_LIMIT:
            errors.append("主体贴边/可能被裁切")
    if transparent < MIN_TRANSPARENT_FRACTION:
        errors.append(f"透明背景不足: {transparent:.2%}（至少 {int(MIN_TRANSPARENT_FRACTION * 100)}%）")

    result["ok"] = not errors
    result["error"] = "；".join(errors) if errors else None
    return result


def inspect_libtv_json(path, expected_name=None):
    """检查 LibTV node --run 的 NDJSON 输出是否是成功终态、节点名是否正确。"""
    result = {"ok": False, "error": None, "name": None, "status": None}
    if not os.path.isfile(path):
        result["error"] = "JSON 文件不存在"
        return result
    try:
        text = open(path, encoding="utf-8").read()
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
    result["ok"] = True
    return result


def list_raw_attempts(raw_dir, icon_id):
    """列出某个图标在 raw 目录里出现过的所有序号（按序号从大到小）。"""
    pattern = re.compile(r"^ukiyoe-" + re.escape(icon_id) + r"-(\d+)\.(.+)$")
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
        base = os.path.join(raw_dir, f"ukiyoe-{icon_id}-{n}")
        attempts.append(
            {
                "attempt": n,
                "suffixes": sorted(found[n]),
                "png": base + ".png",
                "json": base + ".json",
                "base": base,
            }
        )
    return attempts


def select_raw(raw_dir, icon_id):
    """选择序号最大且能完整解码、符合透明/尺寸要求的原图。

    返回 (selected, skipped)：
      selected = {"attempt": n, "png": path, "info": inspect_png 结果} 或 None
      skipped  = 比选中序号更高、但 PNG 缺失或损坏/不合格的尝试列表（按序号从大到小），
                 每项 {"attempt": n, "file": png_path, "reason": 原因}
    """
    skipped = []
    for item in list_raw_attempts(raw_dir, icon_id):
        n = item["attempt"]
        png = item["png"]
        if not os.path.exists(png):
            skipped.append({"attempt": n, "file": png, "reason": "缺少 PNG 文件"})
            continue
        info = inspect_png(png)
        if info["ok"]:
            return {"attempt": n, "png": png, "info": info}, skipped
        skipped.append({"attempt": n, "file": png, "reason": info["error"] or "PNG 不合格"})
    return None, skipped


def next_attempt(raw_dir, icon_id, start):
    """返回一个未被本地文件占用、也不早于已有尝试的新序号。

    - 如果起始序号及之后的序号都未出现，用起始序号（例如首次生成 1）；
    - 如果起始序号已被占用，或已经有更大的尝试，则取 max(已有, 起始)+1；
    - 只考虑本地 raw 目录，画布上的节点名占用由 gen.sh 再核对。
    """
    attempts = [item["attempt"] for item in list_raw_attempts(raw_dir, icon_id)]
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
        data = json.load(open(node_list_path, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return False
    names = set()
    _collect_names(data, names)
    return name in names


def _cli(argv):
    if len(argv) < 3:
        print("用法: raw_utils.py check-png <png> | check-json <json> [name] | next-attempt <raw> <id> <n> | node-name-present <file> <name>")
        return 2
    cmd = argv[1]
    if cmd == "check-png":
        info = inspect_png(argv[2])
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
            print("用法: raw_utils.py next-attempt <raw目录> <图标id> <起始序号>")
            return 2
        print(next_attempt(argv[2], argv[3], argv[4]))
        return 0
    if cmd == "node-name-present":
        if len(argv) < 4:
            return 2
        return 0 if node_name_present(argv[2], argv[3]) else 1
    print(f"未知子命令: {cmd}")
    return 2


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
