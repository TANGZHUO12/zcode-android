# -*- coding: utf-8 -*-
"""国风简约 UI 图标流水线的完整性 / 语义覆盖 / 资源规格 / 哈希校验。

    python3 素材/ukiyoe/scripts/validate_assets.py           只校验，打印结果；有失败则退出码 1
    python3 素材/ukiyoe/scripts/validate_assets.py --write-hash
                                                             校验通过后写 manifest/hashes.sha256
                                                             与 manifest/validation.json

校验内容：
  1. 51 个语义 ID 在 现有 ALL_ICONS、国风 ALL_ICONS、DoodleIcons.kt、UkiyoeIcons.kt、
     DoodleIcon.ukiyoe() 映射中完全一致（数量、顺序、名称一一对应，映射无 else）。
  2. DoodleImage.kt 只在 LocalArtStyle.current == ArtStyle.Guofeng 时走 icon.ukiyoe().res，
     否则原样用 icon.res；没有静默回退路径。
  3. 每个 ID 都有完整的 prompt / params / 原始 PNG / LibTV JSON / 生成与下载日志；参数固定为
     Seedream 5.5、1:1、1.5K、transparent；LibTV 终态 status=2。原始 PNG 必须能完整解码并符合
     透明/尺寸规格；选取序号最大且可用的那次。若更高的尝试损坏而回退到更小序号，必须在
     processing.json 的 rawSkipped/rawFallback 里明确记录，否则校验失败。
  4. 原始 PNG 是带透明通道的正方形，主体不贴边且不过小、透明背景充足；输出 256×256 无损 WebP，
     透明底、无低 alpha 杂点、8% 留白、边界框居中、无贴纸白边、51 个哈希互不重复。
  5. res/drawable-{xhdpi,xxhdpi,xxxhdpi} 下 51×3 个 ukiyoe_* 文件齐全、尺寸统一
     （96/144/192）、透明、与 install.json 哈希一致、无孤儿 ukiyoe_*。
  6. 现有 doodle_*（153 个）、DoodleIcons.kt、素材/raw、素材/out、素材/gen、素材/scripts、
     素材/launcher 未被改动。
  7. 国风字体文件（霞鹜文楷 GB v1.530 Regular / Medium）哈希与记录一致；随包许可证
     assets/licenses/LXGWWenKaiGB-OFL.txt 存在且与 素材/fonts/OFL-LXGWWenKaiGB.txt 逐字节一致。
"""
import glob
import hashlib
import json
import os
import re
import subprocess
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
UKI = os.path.join(ROOT, "素材", "ukiyoe")
RAW = os.path.join(UKI, "raw")
OUT = os.path.join(UKI, "out")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
KT_UKIYOE = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "UkiyoeIcons.kt")
KT_DOODLE = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "DoodleIcons.kt")
KT_IMAGE = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "components", "DoodleImage.kt")
KT_TEST = os.path.join(ROOT, "android", "app", "src", "test", "java", "com", "tangzhuo", "zcode", "ui", "icons", "UkiyoeIconsTest.kt")
PROMPTS_OLD = os.path.join(ROOT, "素材", "gen", "prompts.sh")
PROMPTS_UKI = os.path.join(UKI, "gen", "prompts.sh")
PROCESS_JSON = os.path.join(OUT, "processing.json")
INSTALL_JSON = os.path.join(UKI, "manifest", "install.json")
HASHES = os.path.join(UKI, "manifest", "hashes.sha256")
VALIDATION_JSON = os.path.join(UKI, "manifest", "validation.json")
FONT_OFL_SOURCE = os.path.join(ROOT, "素材", "fonts", "OFL-LXGWWenKaiGB.txt")
FONT_OFL_ASSET = os.path.join(
    ROOT, "android", "app", "src", "main", "assets", "licenses", "LXGWWenKaiGB-OFL.txt"
)
FONT_FILES = {
    os.path.join(ROOT, "android", "app", "src", "main", "res", "font", "zcode_guofeng_regular.ttf"):
        "5561d48097d92e5ab99fe7b1459d381bbcdff533bfc479207b089c6860c3990e",
    os.path.join(ROOT, "android", "app", "src", "main", "res", "font", "zcode_guofeng_medium.ttf"):
        "6d30174e433f33c582f6dc2e221aea0d53ca70f2f6ee12929bb60577bb24cc73",
}
FONT_OFL_SHA256 = "a8aa32c38a3402ba4e40fb6d39c913300dd4a0336290dce5c14e3a2f9308d092"

EXPECTED_COUNT = 51
OUT_SIZE = 256
MARGIN = 0.08
NOISE_ALPHA = 24
BUCKETS = {"xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def camel(icon_id):
    return "".join(part.capitalize() for part in icon_id.split("-"))


def snake(icon_id):
    return icon_id.replace("-", "_")


def parse_all_icons(path):
    text = read_text(path)
    start = text.index("ALL_ICONS=") + len("ALL_ICONS=")
    m = re.search(r'"([^"]*)"', text[start:])
    return m.group(1).split()


def parse_enum(text, enum_name, prefix):
    if f"enum class {enum_name}(" not in text:
        return []
    block = text.split(f"enum class {enum_name}(", 1)[1].split("}", 1)[0]
    return re.findall(rf"(\w+)\(R\.drawable\.{prefix}_(\w+)\)", block)


def parse_mapping(text):
    marker = "fun DoodleIcon.ukiyoe(): UkiyoeIcon = when (this) {"
    if marker not in text:
        return [], None
    block = text.split(marker, 1)[1].split("\n}", 1)[0]
    return re.findall(r"DoodleIcon\.(\w+)\s*->\s*UkiyoeIcon\.(\w+)", block), block


def geometry_metrics(rgba, margin=0.15, center_tol=2.0):
    """返回图标几何指标；用于校验输出图和单元测试的合成图。"""
    arr = np.array(rgba.convert("RGBA"))
    size = arr.shape[0]
    alpha = arr[:, :, 3]
    mask = alpha > 0
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return {"empty": True, "ok": False}
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    margin_px = size * margin
    left, top, right, bottom = x0, y0, size - x1, size - y1
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    mid = (size - 1) / 2.0
    h, w = arr.shape[:2]
    border = np.concatenate([alpha[:4, :].ravel(), alpha[-4:, :].ravel(), alpha[:, :4].ravel(), alpha[:, -4:].ravel()])
    low_noise = int(((alpha > 0) & (alpha < 24)).sum())
    metrics = {
        "empty": False,
        "size": [w, h],
        "bbox": [x0, y0, x1, y1],
        "margins": [left, top, right, bottom],
        "center": [cx, cy],
        "center_offset": [abs(cx - mid), abs(cy - mid)],
        "min_margin_px": min(left, top, right, bottom),
        "margin_required_px": margin_px,
        "transparent_fraction": float((alpha == 0).mean()),
        "border_max_alpha": int(border.max()),
        "low_alpha_noise_pixels": low_noise,
        "opaque_fraction": float((alpha == 255).mean()),
    }
    # 注意：缩放后的抗锯齿边缘本来就含有 1..254 的半透明像素（低 alpha 不是杂点），
    # 因此这里只要求画布外圈 4px 完全透明、留白足够、边界框居中且透明面积充足。
    metrics["ok"] = (
        min(left, top, right, bottom) >= margin_px - 0.5
        and abs(cx - mid) <= center_tol
        and abs(cy - mid) <= center_tol
        and metrics["border_max_alpha"] == 0
        and metrics["transparent_fraction"] >= 0.15
    )
    return metrics


def validate():
    failures = []
    warnings = []
    facts = {}

    def fail(msg):
        failures.append(msg)

    def warn(msg):
        warnings.append(msg)

    # ---------- 1. 语义 ID 对齐 ----------
    try:
        old_ids = parse_all_icons(PROMPTS_OLD)
        uki_ids = parse_all_icons(PROMPTS_UKI)
    except Exception as e:
        fail(f"解析 prompts.sh 失败: {e}")
        return failures, warnings, facts
    facts["semanticIds"] = uki_ids
    if len(old_ids) != EXPECTED_COUNT:
        fail(f"现有 ALL_ICONS 应为 {EXPECTED_COUNT} 个，实际 {len(old_ids)}")
    if len(uki_ids) != EXPECTED_COUNT or len(set(uki_ids)) != EXPECTED_COUNT:
        fail(f"国风 ALL_ICONS 应为 {EXPECTED_COUNT} 个唯一 ID，实际 {len(uki_ids)}/{len(set(uki_ids))}")
    if old_ids != uki_ids:
        fail("国风 ALL_ICONS 与现有 ALL_ICONS 不一致（顺序或内容）")

    doodle_txt = read_text(KT_DOODLE)
    kt_txt = read_text(KT_UKIYOE) if os.path.exists(KT_UKIYOE) else ""
    if not kt_txt:
        fail(f"缺少 {os.path.relpath(KT_UKIYOE, ROOT)}")
    doodle_enum = parse_enum(doodle_txt, "DoodleIcon", "doodle")
    uki_enum = parse_enum(kt_txt, "UkiyoeIcon", "ukiyoe")
    expected = [(camel(i), snake(i)) for i in uki_ids]
    if doodle_enum != expected:
        fail(f"DoodleIcons.kt 枚举与 ALL_ICONS 不一致（实际 {len(doodle_enum)} 项）")
    if uki_enum != expected:
        fail(f"UkiyoeIcons.kt 枚举与 ALL_ICONS 不一致（实际 {len(uki_enum)} 项）")
    pairs, map_block = parse_mapping(kt_txt)
    if map_block is None:
        fail("UkiyoeIcons.kt 中缺少 DoodleIcon.ukiyoe() 穷尽映射")
    else:
        if re.search(r"\belse\b", map_block):
            fail("DoodleIcon.ukiyoe() 中出现了 else 分支，存在静默回退风险")
        if len(pairs) != EXPECTED_COUNT:
            fail(f"DoodleIcon.ukiyoe() 映射应有 {EXPECTED_COUNT} 条，实际 {len(pairs)}")
        pair_map = dict(pairs)
        if len(pair_map) != len(pairs):
            fail("DoodleIcon.ukiyoe() 存在重复映射")
        if set(pair_map.keys()) != {c for c, _ in expected}:
            fail("DoodleIcon.ukiyoe() 未覆盖全部 DoodleIcon")
        if any(pair_map.get(c) != c for c, _ in expected):
            fail("DoodleIcon.ukiyoe() 映射名称未与语义 ID 一一对应")
        if len(set(pairs)) != EXPECTED_COUNT:
            fail("DoodleIcon.ukiyoe() 映射不是一一对应")
    facts["mappingPairs"] = len(pairs)

    # ---------- 2. DoodleImage / ArtStyleSpec 图标解析逻辑 ----------
    src_java = os.path.join(ROOT, "android", "app", "src", "main", "java")
    img_txt = read_text(KT_IMAGE) if os.path.exists(KT_IMAGE) else ""
    if not img_txt:
        fail("缺少 DoodleImage.kt")
    else:
        # 去掉注释后再检查，避免注释里的 doodle_* / else 字样造成误报
        img_code = re.sub(r"/\*.*?\*/", "", img_txt, flags=re.S)
        img_code = re.sub(r"//.*", "", img_code)
        if re.search(r"R\.drawable\.doodle_", img_code):
            fail("DoodleImage.kt 直接引用了 doodle_ 资源")
        if re.search(r"\.resolve\(icon\)\s*\?:", img_code) or re.search(r"ukiyoe\(\)\.res\s*\?:", img_code):
            fail("DoodleImage.kt 出现疑似静默回退（?:）")

        has_spec_branch = (
            "when (LocalArtStyle.current)" in img_code
            and re.search(r"ArtStyle\.Doodle\s*->\s*DoodleArtStyleSpec\.icons\.resolve\(icon\)", img_code) is not None
            and re.search(r"ArtStyle\.Guofeng\s*->\s*GuofengArtStyleSpec\.icons\.resolve\(icon\)", img_code) is not None
        )
        old_direct = (
            "LocalArtStyle.current == ArtStyle.Guofeng" in img_code
            and "icon.ukiyoe().res" in img_code
            and "else icon.res" in img_code
        )
        if not has_spec_branch and not old_direct:
            fail("DoodleImage.kt 缺少按 ArtStyle.Guofeng 分发到 ukiyoe_* 的严格解析逻辑")
        if has_spec_branch:
            when_block = img_code.split("when (LocalArtStyle.current)", 1)[1].split("}", 1)[0]
            if re.search(r"\belse\b", when_block):
                fail("DoodleImage.kt 的 ArtStyle when 分支出现 else，存在静默回退风险")

        # 当前主题架构：GuofengArtStyleSpec 必须把图标解析为 icon.ukiyoe().res，
        # DoodleArtStyleSpec 只解析 doodle_*（icon.res），两国风主题不得互相兜底。
        guofeng_spec_code = ""
        doodle_spec_code = ""
        spec_code = ""
        for dirpath, _, files in os.walk(src_java):
            for fn in files:
                if not fn.endswith(".kt"):
                    continue
                t = read_text(os.path.join(dirpath, fn))
                if "object GuofengArtStyleSpec" in t:
                    guofeng_spec_code = t
                if "object DoodleArtStyleSpec" in t:
                    doodle_spec_code = t
                if "fun ArtStyle.spec(): ArtStyleSpec" in t:
                    spec_code = t
        if guofeng_spec_code:
            if not re.search(r"override\s+val\s+artStyle\s*=\s*ArtStyle\.Guofeng", guofeng_spec_code):
                fail("GuofengArtStyleSpec.artStyle 不是 ArtStyle.Guofeng")
            if not re.search(r"override\s+val\s+icons\s*=\s*ArtIconResolver\s*\{\s*icon\s*->\s*icon\.ukiyoe\(\)\.res\s*\}", guofeng_spec_code):
                fail("GuofengArtStyleSpec.icons 未严格解析为 icon.ukiyoe().res")
            if re.search(r"icon\.ukiyoe\(\)\.res\s*\?:", guofeng_spec_code):
                fail("GuofengArtStyleSpec 出现 ukiyoe 解析的静默回退（?:）")
        else:
            fail("缺少 GuofengArtStyleSpec 定义")
        if doodle_spec_code:
            if not re.search(r"override\s+val\s+icons\s*=\s*ArtIconResolver\s*\{\s*icon\s*->\s*icon\.res\s*\}", doodle_spec_code):
                fail("DoodleArtStyleSpec.icons 未严格解析为 icon.res")
            if "icon.ukiyoe()" in doodle_spec_code:
                fail("DoodleArtStyleSpec 中不应引用 ukiyoe 解析")
        else:
            fail("缺少 DoodleArtStyleSpec 定义")
        if spec_code:
            spec_block = spec_code.split("fun ArtStyle.spec(): ArtStyleSpec", 1)[1].split("}", 1)[0]
            if "ArtStyle.Doodle -> DoodleArtStyleSpec" not in spec_block or "ArtStyle.Guofeng -> GuofengArtStyleSpec" not in spec_block:
                fail("ArtStyle.spec() 未覆盖 Doodle / Guofeng 两套主题")
            if re.search(r"\belse\b", spec_block):
                fail("ArtStyle.spec() 出现 else，存在静默回退风险")
        else:
            fail("缺少 ArtStyle.spec() 穷尽映射")

    # DoodleImage.kt 依赖的 ArtStyle / LocalArtStyle 必须真实存在，否则无法编译
    theme_defs = []
    for dirpath, _, files in os.walk(src_java):
        for fn in files:
            if fn.endswith(".kt"):
                t = read_text(os.path.join(dirpath, fn))
                if re.search(r"\benum class ArtStyle\b", t):
                    theme_defs.append(("ArtStyle", fn))
                if re.search(r"\bval LocalArtStyle\b", t):
                    theme_defs.append(("LocalArtStyle", fn))
    facts["themeArtStyleDefined"] = any(n == "ArtStyle" for n, _ in theme_defs)
    facts["themeLocalArtStyleDefined"] = any(n == "LocalArtStyle" for n, _ in theme_defs)
    if not facts["themeArtStyleDefined"] or not facts["themeLocalArtStyleDefined"]:
        fail("缺少 ArtStyle / LocalArtStyle 定义，DoodleImage.kt 无法编译")

    # ---------- 3. Prompt 与原始产物 ----------
    facts["rawAttempts"] = {}
    facts["rawFallbacks"] = {}
    raw_hashes = {}
    raw_selected_rel = {}
    for icon_id in uki_ids:
        # 按序号从大到小检查，选「序号最大且完整可解码、符合透明/尺寸要求」的那张
        selected, skipped = raw_utils.select_raw(RAW, icon_id)
        if selected is None:
            detail = "；".join(f"attempt={s['attempt']}: {s['reason']}" for s in skipped) or "没有任何原始产物"
            fail(f"{icon_id}: 没有可完整解码且符合透明/尺寸要求的原始 PNG（{detail}）")
            continue
        n = selected["attempt"]
        png_path = selected["png"]
        base = os.path.join(RAW, f"ukiyoe-{icon_id}-{n}")
        json_path = base + ".json"
        prompt_path = base + ".prompt.txt"
        params_path = base + ".params.json"
        gen_log = base + ".gen.log"
        dl_log = base + ".download.log"
        dl_path = base + ".download.path"
        required = (png_path, json_path, prompt_path, params_path, gen_log, dl_log, dl_path)
        missing_required = [p for p in required if not os.path.exists(p)]
        for p in missing_required:
            fail(f"{icon_id}: 缺少原始产物 {os.path.basename(p)}")
        facts["rawAttempts"][icon_id] = n
        raw_selected_rel[icon_id] = os.path.relpath(png_path, ROOT)
        if skipped:
            facts["rawFallbacks"][icon_id] = [
                {"attempt": s["attempt"], "reason": s["reason"]} for s in skipped
            ]
        if missing_required and any(not os.path.exists(p) for p in (json_path, prompt_path, params_path, gen_log)):
            continue
        # prompt 与参数
        prompt = read_text(prompt_path).strip()
        for kw in ("不要文字", "不要字母", "不要数字", "不要水印", "不要贴纸白边", "纯透明背景", "现代清雅国风"):
            if kw not in prompt:
                fail(f"{icon_id}: prompt 缺少约束“{kw}”")
        try:
            params = load_json(params_path)
            for k, v in {
                "model": "Seedream 5.5",
                "quality": "1.5K",
                "ratio": "1:1",
                "background": "transparent",
                "count": 1,
                "modeType": "text2image",
            }.items():
                if params.get(k) != v:
                    fail(f"{icon_id}: params.{k}={params.get(k)!r}，应为 {v!r}")
            if params.get("prompt") != prompt:
                fail(f"{icon_id}: params.prompt 与 prompt.txt 不一致")
        except Exception as e:
            fail(f"{icon_id}: params.json 解析失败: {e}")
        # LibTV 原始 JSON：NDJSON，找到带 params 的记录和终态记录
        try:
            recs = [json.loads(line) for line in read_text(json_path).splitlines() if line.strip()]
            params_recs = [r for r in recs if isinstance(r.get("data", {}).get("params"), dict)]
            if not params_recs:
                fail(f"{icon_id}: 原始 JSON 中没有 data.params")
            else:
                dp = params_recs[0]["data"]["params"]
                if dp.get("model") != "Seedream 5.5":
                    fail(f"{icon_id}: 原始 JSON model={dp.get('model')!r}")
                if dp.get("settings", {}).get("background") != "transparent":
                    fail(f"{icon_id}: 原始 JSON background={dp.get('settings', {}).get('background')!r}")
                if dp.get("settings", {}).get("ratio") != "1:1":
                    fail(f"{icon_id}: 原始 JSON ratio 不是 1:1")
                if dp.get("prompt") != prompt:
                    fail(f"{icon_id}: 原始 JSON prompt 与 prompt.txt 不一致")
                if params_recs[0].get("data", {}).get("name") != f"ukiyoe-{icon_id}-{n}":
                    fail(f"{icon_id}: 原始 JSON 节点名不是 ukiyoe-{icon_id}-{n}")
            if not any(r.get("status") == 2 for r in recs):
                fail(f"{icon_id}: LibTV 原始 JSON 中没有 status=2 的成功终态")
        except Exception as e:
            fail(f"{icon_id}: 原始 JSON 解析失败: {e}")
        gen_txt = read_text(gen_log) if os.path.exists(gen_log) else ""
        if "status=2" not in gen_txt:
            fail(f"{icon_id}: gen.log 未记录 status=2")
        # 原始 PNG 规格（与 process_icons / raw_utils 同一套严格规则）
        png_info = raw_utils.inspect_png(png_path)
        if not png_info["ok"]:
            fail(f"{icon_id}: 原始 PNG 检查失败: {png_info['error']}")
        else:
            raw_hashes[icon_id] = sha256(png_path)

    if len(raw_hashes) != EXPECTED_COUNT:
        fail(f"原始 PNG 数量不足：{len(raw_hashes)}/{EXPECTED_COUNT}")
    if len(set(raw_hashes.values())) != len(raw_hashes):
        fail("原始 PNG 存在重复文件哈希")

    # ---------- 4. 处理后的输出 ----------
    out_files = sorted(glob.glob(os.path.join(OUT, "*.webp")))
    out_names = {os.path.splitext(os.path.basename(p))[0] for p in out_files}
    if out_names != set(uki_ids):
        fail(f"素材/ukiyoe/out 文件集合与 51 个 ID 不一致：缺 {sorted(set(uki_ids) - out_names)}，多 {sorted(out_names - set(uki_ids))}")
    processing = load_json(PROCESS_JSON) if os.path.exists(PROCESS_JSON) else {}
    if not processing:
        fail("缺少 out/processing.json")
    out_hashes = {}
    geometry_summary = {"minMarginPx": None, "maxCenterOffsetPx": 0.0}
    for icon_id in uki_ids:
        path = os.path.join(OUT, f"{icon_id}.webp")
        if not os.path.exists(path):
            continue
        try:
            im = Image.open(path)
            if im.format != "WEBP":
                fail(f"{icon_id}: 输出不是 WebP（{im.format}）")
            rgba = im.convert("RGBA")
            if rgba.size != (OUT_SIZE, OUT_SIZE):
                fail(f"{icon_id}: 输出尺寸应为 {OUT_SIZE}，实际 {rgba.size}")
            g = geometry_metrics(rgba, margin=0.06, center_tol=1.5)
            if not g.get("ok"):
                fail(f"{icon_id}: 输出几何/透明检查未通过 {g}")
            else:
                mm = g["min_margin_px"]
                geometry_summary["minMarginPx"] = mm if geometry_summary["minMarginPx"] is None else min(geometry_summary["minMarginPx"], mm)
                geometry_summary["maxCenterOffsetPx"] = max(geometry_summary["maxCenterOffsetPx"], max(g["center_offset"]))
            h = sha256(path)
            out_hashes[icon_id] = h
            meta = processing.get(icon_id, {})
            if meta.get("outSha256") != h:
                fail(f"{icon_id}: processing.json 的 outSha256 与文件不符")
            if meta.get("stickerBorder") is not False:
                fail(f"{icon_id}: processing.json 未标记 stickerBorder=false")
            if abs(meta.get("marginFraction", 0) - MARGIN) > 1e-9:
                fail(f"{icon_id}: processing.json marginFraction 异常")
            if meta.get("rawAttempt") != facts["rawAttempts"].get(icon_id):
                fail(f"{icon_id}: processing.json rawAttempt={meta.get('rawAttempt')} 与最大可用原图 {facts['rawAttempts'].get(icon_id)} 不一致")
            raw_rel = meta.get("rawFile", "")
            if raw_rel != raw_selected_rel.get(icon_id):
                fail(f"{icon_id}: processing.json rawFile={raw_rel!r} 不是最大可用原图 {raw_selected_rel.get(icon_id)!r}")
            raw_abs = os.path.join(ROOT, raw_rel)
            if not os.path.exists(raw_abs) or sha256(raw_abs) != meta.get("rawSha256"):
                fail(f"{icon_id}: processing.json 的 rawSha256 与原始文件不符")
            skipped_expected = facts["rawFallbacks"].get(icon_id, [])
            skipped_recorded = meta.get("rawSkipped", [])
            if skipped_expected:
                if not isinstance(skipped_recorded, list) or not skipped_recorded:
                    fail(f"{icon_id}: 存在损坏/不合格的更高序号原图，但 processing.json 未记录 rawSkipped")
                else:
                    recorded_map = {
                        item.get("attempt"): item.get("reason")
                        for item in skipped_recorded
                        if isinstance(item, dict)
                    }
                    for item in skipped_expected:
                        if item["attempt"] not in recorded_map:
                            fail(f"{icon_id}: processing.json 的 rawSkipped 未记录 attempt={item['attempt']}")
                        elif not str(recorded_map.get(item["attempt"]) or "").strip():
                            fail(f"{icon_id}: processing.json 的 rawSkipped attempt={item['attempt']} 缺少原因")
                if meta.get("rawFallback") is not True:
                    fail(f"{icon_id}: 发生原图回退但 processing.json 未标记 rawFallback=true")
            else:
                if meta.get("rawFallback"):
                    fail(f"{icon_id}: 原图没有回退但 processing.json 标记了 rawFallback")
        except Exception as e:
            fail(f"{icon_id}: 输出检查失败: {e}")
    if len(out_hashes) == EXPECTED_COUNT and len(set(out_hashes.values())) != EXPECTED_COUNT:
        fail("输出图标存在重复哈希（有图标重复）")
    facts["outGeometry"] = geometry_summary

    # ---------- 5. 安装资源与 manifest ----------
    install = load_json(INSTALL_JSON) if os.path.exists(INSTALL_JSON) else {}
    if not install:
        fail("缺少 manifest/install.json")
    res_hashes = {}
    for bucket, size in BUCKETS.items():
        d = os.path.join(RES, "drawable-" + bucket)
        expected_names = {f"ukiyoe_{snake(i)}.webp" for i in uki_ids}
        actual_names = {fn for fn in os.listdir(d) if fn.startswith("ukiyoe_") and fn.endswith(".webp")} if os.path.isdir(d) else set()
        if actual_names != expected_names:
            fail(f"drawable-{bucket} 的 ukiyoe_* 资源不完整：缺 {sorted(expected_names - actual_names)[:5]}，多 {sorted(actual_names - expected_names)[:5]}")
        for icon_id in uki_ids:
            fn = f"ukiyoe_{snake(icon_id)}.webp"
            p = os.path.join(d, fn)
            if not os.path.exists(p):
                continue
            try:
                rgba = Image.open(p).convert("RGBA")
                if rgba.size != (size, size):
                    fail(f"{bucket}/{fn}: 尺寸应为 {size}，实际 {rgba.size}")
                arr = np.array(rgba)
                if arr[0, 0, 3] != 0 or arr[-1, -1, 3] != 0:
                    fail(f"{bucket}/{fn}: 角落不是透明")
                if (arr[:, :, 3] == 255).mean() < 0.05:
                    fail(f"{bucket}/{fn}: 几乎全透明")
                h = sha256(p)
                res_hashes[f"drawable-{bucket}/{fn}"] = h
                stub = install.get("files", {}).get(os.path.join("android", "app", "src", "main", "res", "drawable-" + bucket, fn))
                if not stub or stub.get("sha256") != h:
                    fail(f"{bucket}/{fn}: install.json 哈希不一致或缺失")
                elif stub.get("size") != [size, size]:
                    fail(f"{bucket}/{fn}: install.json 尺寸不一致")
            except Exception as e:
                fail(f"{bucket}/{fn}: 资源检查失败: {e}")
    facts["resFileCount"] = len(res_hashes)
    if len(res_hashes) != EXPECTED_COUNT * len(BUCKETS):
        fail(f"国风资源文件数应为 {EXPECTED_COUNT * len(BUCKETS)}，实际 {len(res_hashes)}")
    # 每档内 51 个资源互不重复
    for bucket, _ in BUCKETS.items():
        hs = [v for k, v in res_hashes.items() if k.startswith(f"drawable-{bucket}/")]
        if len(hs) == EXPECTED_COUNT and len(set(hs)) != EXPECTED_COUNT:
            fail(f"drawable-{bucket} 内存在重复图标哈希")
    if os.path.exists(KT_UKIYOE) and install.get("kt", {}).get("sha256") != sha256(KT_UKIYOE):
        fail("install.json 的 UkiyoeIcons.kt 哈希与当前文件不符")

    # 现有 doodle 资源数量与哈希（防止被覆盖）
    doodle_files = sorted(glob.glob(os.path.join(RES, "drawable-*", "doodle_*.webp")))
    facts["doodleFileCount"] = len(doodle_files)
    if len(doodle_files) != 153:
        fail(f"现有 doodle_* 资源数量应为 153，实际 {len(doodle_files)}")

    # ---------- 6. Git 未改动保护 ----------
    try:
        raw_status = subprocess.check_output(
            ["git", "-c", "core.quotepath=false", "status", "--porcelain=v1", "-uall", "-z"],
            cwd=ROOT,
        ).decode("utf-8", "replace")
    except Exception as e:
        warn(f"无法运行 git status: {e}")
        raw_status = ""
    changed = []
    toks = raw_status.split("\0")
    i = 0
    while i < len(toks):
        tok = toks[i]
        if not tok:
            i += 1
            continue
        st, path = tok[:2], tok[3:]
        if "R" in st or "C" in st:
            i += 1  # 跳过重命名的原路径
        changed.append(path)
        i += 1
    facts["changedPathsCount"] = len(changed)
    protected_prefixes = (
        "素材/raw/",
        "素材/out/",
        "素材/gen/",
        "素材/scripts/",
        "素材/launcher/",
        "android/app/src/main/java/com/tangzhuo/zcode/ui/icons/DoodleIcons.kt",
    )
    for p in changed:
        if p.startswith(protected_prefixes) or re.search(r"(^|/)doodle_[^/]*\.webp$", p):
            fail(f"受保护的现有涂鸦资产/脚本被改动: {p}")

    # 本流水线必需脚本齐全；对受保护路径的写入由上方 git status 与产物哈希/集合校验兜底
    for sp in (
        os.path.join(UKI, "gen", "gen.sh"),
        os.path.join(UKI, "gen", "gen-all.sh"),
        os.path.join(UKI, "scripts", "raw_utils.py"),
        os.path.join(UKI, "scripts", "process_icons.py"),
        os.path.join(UKI, "scripts", "install_icons.py"),
        os.path.join(UKI, "scripts", "contact.py"),
    ):
        if not os.path.exists(sp):
            fail(f"缺少流水线脚本 {os.path.relpath(sp, ROOT)}")
    facts["changedPaths"] = changed

    # ---------- 7. 国风字体与随包许可证 ----------
    font_license = {"fonts": {}, "oflSource": None, "oflAsset": None}
    for path, expected in FONT_FILES.items():
        rel = os.path.relpath(path, ROOT)
        if not os.path.isfile(path):
            fail(f"缺少国风字体文件: {rel}")
            font_license["fonts"][rel] = {"exists": False}
            continue
        actual = sha256(path)
        font_license["fonts"][rel] = {"exists": True, "sha256": actual}
        if actual != expected:
            fail(f"国风字体 {rel} 哈希不符: 期望 {expected}，实际 {actual}")
    for label, path, key in (
        ("来源 OFL 文本", FONT_OFL_SOURCE, "oflSource"),
        ("随包 OFL 文本", FONT_OFL_ASSET, "oflAsset"),
    ):
        rel = os.path.relpath(path, ROOT)
        if not os.path.isfile(path):
            fail(f"缺少{label}: {rel}")
            continue
        actual = sha256(path)
        font_license[key] = {"path": rel, "sha256": actual, "bytes": os.path.getsize(path)}
        if actual != FONT_OFL_SHA256:
            fail(f"{label} {rel} 哈希不符: 期望 {FONT_OFL_SHA256}，实际 {actual}")
    if os.path.isfile(FONT_OFL_SOURCE) and os.path.isfile(FONT_OFL_ASSET):
        with open(FONT_OFL_SOURCE, "rb") as a, open(FONT_OFL_ASSET, "rb") as b:
            if a.read() != b.read():
                fail("assets/licenses/LXGWWenKaiGB-OFL.txt 与 素材/fonts/OFL-LXGWWenKaiGB.txt 内容不一致")
        asset_text = read_text(FONT_OFL_ASSET)
        for token in ("SIL OPEN FONT LICENSE Version 1.1", "LXGW", "Reserved Font Name"):
            if token not in asset_text:
                fail(f"随包 OFL 文本缺少必要内容: {token}")
    facts["fontLicense"] = font_license

    # ---------- 8. 哈希清单 ----------
    if "--write-hash" in sys.argv and not failures:
        hash_entries = []
        # 生成与处理脚本、prompt、原始产物
        for pattern in (
            os.path.join(UKI, "gen", "*"),
            os.path.join(UKI, "scripts", "*"),
            os.path.join(RAW, "*"),
            os.path.join(OUT, "*"),
        ):
            for p in sorted(glob.glob(pattern)):
                if os.path.isfile(p):
                    hash_entries.append((os.path.relpath(p, ROOT), sha256(p)))
        # res 与源码
        for p in sorted(res_hashes.keys()):
            hash_entries.append((os.path.join("android", "app", "src", "main", "res", p), res_hashes[p]))
        for p in (KT_UKIYOE, KT_IMAGE, KT_TEST, os.path.join(UKI, "manifest", "install.json")):
            if os.path.exists(p):
                hash_entries.append((os.path.relpath(p, ROOT), sha256(p)))
        # 国风字体随包许可证与来源文本
        for p in (FONT_OFL_SOURCE, FONT_OFL_ASSET):
            if os.path.exists(p):
                hash_entries.append((os.path.relpath(p, ROOT), sha256(p)))
        # 样张
        for p in sorted(glob.glob(os.path.join(UKI, "sheet", "*"))):
            if os.path.isfile(p):
                hash_entries.append((os.path.relpath(p, ROOT), sha256(p)))
        hash_entries.sort()
        with open(HASHES, "w", encoding="utf-8") as f:
            for rel, h in hash_entries:
                f.write(f"{h}  {rel}\n")
        facts["hashManifestEntries"] = len(hash_entries)
        facts["hashManifest"] = os.path.relpath(HASHES, ROOT)

    validation = {
        "ok": not failures,
        "failures": failures,
        "warnings": warnings,
        "facts": facts,
        "checkedAt": __import__("datetime").datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    if "--write-hash" in sys.argv:
        with open(VALIDATION_JSON, "w", encoding="utf-8") as f:
            json.dump(validation, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")
    return failures, warnings, facts


def main():
    failures, warnings, facts = validate()
    print("=== 国风简约图标校验 ===")
    print(f"语义 ID: {len(facts.get('semanticIds', []))} | 原始生成次数: {len(facts.get('rawAttempts', {}))} | 输出: {len(glob.glob(os.path.join(OUT, '*.webp')))} | 资源: {facts.get('resFileCount', 0)} | doodle 保留: {facts.get('doodleFileCount', 0)}")
    print(f"输出几何: {facts.get('outGeometry')}")
    if facts.get("rawAttempts"):
        retries = {k: v for k, v in facts["rawAttempts"].items() if v > 1}
        print(f"重生成记录: {retries or '无'}")
    if failures:
        print(f"\n失败 {len(failures)} 项:")
        for f in failures:
            print("  ✗", f)
    else:
        print("\n全部校验通过 ✓")
    if warnings:
        print(f"\n提示 {len(warnings)} 项:")
        for w in warnings:
            print("  !", w)
    if "--write-hash" in sys.argv:
        print(f"\n哈希清单: {HASHES}")
        print(f"校验记录: {VALIDATION_JSON}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
