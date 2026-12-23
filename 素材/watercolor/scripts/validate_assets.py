# -*- coding: utf-8 -*-
"""水彩极简素材交付校验与全量溯源校验（两风格版：时尚涂鸦 + 水彩极简，国风简约皮肤已退役）。

用法（在仓库根目录执行）：
    python3 素材/watercolor/scripts/validate_assets.py                  自动模式：无 ignored raw 跑交付校验；有 raw 跑全量溯源
    python3 素材/watercolor/scripts/validate_assets.py --delivery       强制交付校验（干净 checkout、无 raw 也能完整通过）
    python3 素材/watercolor/scripts/validate_assets.py --traceability   强制全量溯源（要求本机有 素材/watercolor/raw 与外部参考资产，缺则明确失败）
    python3 素材/watercolor/scripts/validate_assets.py --write-hash     重写交付哈希册 hashes.sha256 与 raw 哈希分册 raw-hashes.sha256（有 raw 时）
    外部参考资产模块根目录（含 assets/ 与 references/ 的那一层，不在仓库内）可显式指定（不硬编码任何个人路径）：
        --module-root <目录>  或环境变量 ZCODE_WATERCOLOR_MODULE_ROOT（显式 --module-root 优先）
        未显式指定时只按可复现相对布局探测：仓库根目录 ROOT 或仓库父目录 os.path.dirname(ROOT) 下存在 assets/。
        delivery 模式下找不到参考资产：protected-samples 明确记为 executed=false（未执行）并给出 warning 与控制台提示，绝不静默跳过；
        traceability 模式或显式指定的 module root 无效/文件缺失：明确报错失败。

两种模式共同的交付校验（不依赖任何 git 忽略的 raw 文件）：
  1. 语义 ID 51 个：涂鸦 prompts.sh ALL_ICONS、DoodleIcon 枚举、水彩 ALL_ICONS、WatercolorIcons.kt 枚举与穷尽映射一致；
  2. 语义色与 prompts.sh 提示词规则：七色族、水蓝限制、主体禁词、所选序号提示词约束（含对话框无内嵌标题线、深色素材米白亮线且提示词不同于浅色）；
  3. 独立素材画布 manifest/canvas.json 校验（不是样张画布）；
  4. processing.json / surfaces.json / install.json 的产出哈希链、序号、rawSha256 形态、深色 inverted=false 且与浅色 rawSha256 不同；
  5. 图标母版与三档 res 几何/透明/色彩/无损规格、表面成品几何与 drawable-nodpi 字节一致、颜色覆盖；
     6. 受保护资产：doodle_* 153 个相对 HEAD 未改、DoodleIcons.kt 与 Doodle 素材脚本未改；旧 Z 源位图
        （素材/launcher/ZCode图标-涂鸦配色-五色.png）严禁覆盖；素材/launcher/ 下的 README.md 与 make-icons.mjs
        允许品牌线加入防旧 Z 覆盖守卫（显式校验守卫未被移除、README 当前入口指向 process_brand.py、现行品牌 PNG 未被改回旧 Z）；
     **国风皮肤已退役：ukiyoe_*.webp 资源必须恰好为 0，UkiyoeIcons.kt / UkiyoeIconsTest.kt / UkiyoeTheme.kt / 素材/ukiyoe 必须不存在**；
     新国风体字体与 OFL 不属于皮肤，保留由 check-apk-engine 与单测负责；
  7. 交付哈希册 manifest/hashes.sha256：只含非忽略文件（不含 raw/），逐项 sha256 匹配，且覆盖全部 179 个水彩 res 资源，
     并经 git check-ignore 验证清单里没有任何被 .gitignore 忽略的文件。

全量溯源模式（--traceability，或 auto 检测到有 raw 时）在交付校验之上额外核对：
  - 77 个资产的 raw 原始 PNG / params / prompt.txt / LibTV run JSON（status=2、Seedream 5.5、透明 1.5K、image2image、独立素材画布）；
  - 生成/下载日志或 import.json 样张来源哈希链、最大合格序号选择、损坏高序号回退记录、序号 1 旧对话框证据未覆盖；
  - 原始 PNG 实物 sha256 与 processing.json 一致且互不重复，并与 manifest/raw-hashes.sha256 分册逐项核对。
"""
import datetime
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
import raw_utils as R  # noqa: E402
import process_surfaces as S  # noqa: E402

ROOT = R.ROOT
WC = R.WC
RAW = R.RAW
OUT_ICONS = R.OUT_ICONS
OUT_SURFACES = R.OUT_SURFACES
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
ICONS_JAVA = os.path.join(ROOT, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons")
KT_DOODLE = os.path.join(ICONS_JAVA, "DoodleIcons.kt")
KT_WATERCOLOR = os.path.join(ICONS_JAVA, "WatercolorIcons.kt")
KT_TEST = os.path.join(ROOT, "android", "app", "src", "test", "java", "com", "tangzhuo", "zcode", "ui", "icons",
                       "WatercolorIconsTest.kt")
PROMPTS_OLD = os.path.join(ROOT, "素材", "gen", "prompts.sh")
PROMPTS_WC = R.PROMPTS_SH
PROCESS_ICONS = os.path.join(OUT_ICONS, "processing.json")
PROCESS_SURFACES = os.path.join(OUT_SURFACES, "processing.json")
INSTALL_JSON = os.path.join(WC, "manifest", "install.json")
SURFACES_JSON = os.path.join(WC, "manifest", "surfaces.json")
CANVAS_JSON = R.CANVAS_JSON
SAMPLES_HASHES = os.path.join(WC, "manifest", "protected-samples.sha256")
HASHES = os.path.join(WC, "manifest", "hashes.sha256")
RAW_HASHES = os.path.join(WC, "manifest", "raw-hashes.sha256")
VALIDATION_JSON = os.path.join(WC, "manifest", "validation.json")
BRAND_PROCESSED_JSON = os.path.join(ROOT, "素材", "brand", "manifest", "processed.json")
MODULE_ROOT_ENV = "ZCODE_WATERCOLOR_MODULE_ROOT"

EXPECTED_COUNT = 51
EXPECTED_SURFACES = 26
OUT_SIZE = 256
MARGIN = 0.08
NOISE_ALPHA = R.NOISE_ALPHA
BUCKETS = {"xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
SAMPLE_CANVAS = "f755417b42534dbb871b3cf2e1a78ba3"
REQUIRED_SURFACES = [
    "frame_card", "frame_card_dark", "frame_dialog", "frame_dialog_dark", "frame_menu", "frame_menu_dark",
    "frame_input", "frame_input_dark", "frame_input_focus", "frame_input_focus_dark",
    "frame_input_error", "frame_input_error_dark", "button_primary", "button_primary_dark",
    "button_secondary", "button_secondary_dark", "button_danger", "button_danger_dark",
    "divider", "divider_dark", "accent_blue", "accent_green", "accent_yellow", "accent_pink", "accent_purple",
    "loading",
]
ALL_FAMILIES = {"blue", "green", "teal", "yellow", "apricot", "pink", "purple"}
BLUE_ONLY_ICONS = {"dock-new-task"}
# 主体描述里绝不允许出现的东西（无文字 / 数字 / Logo / 动物 / 角色）
# 旧 Z 源位图本体绝对受保护（防旧 Z 覆盖回品牌线之前绝不能被改/被替换）；
# 同目录 README.md 与 make-icons.mjs 被品牌线合理修改（改指 process_brand.py + 加 --allow-legacy-z-icon 防误触守卫），
# 故不再整目录保护 素材/launcher/，改由下方 brandGuard / legacyZSource 显式断言守住位图与守卫本身。
LEGACY_Z_SOURCE_REL = "素材/launcher/ZCode图标-涂鸦配色-五色.png"
LEGACY_Z_SCRIPT_REL = "素材/launcher/make-icons.mjs"
LEGACY_Z_README_REL = "素材/launcher/README.md"
PROTECTED_PREFIXES = (
    "素材/raw/", "素材/out/", "素材/gen/", "素材/scripts/", "素材/fonts/",
    LEGACY_Z_SOURCE_REL,
    "android/app/src/main/java/com/tangzhuo/zcode/ui/icons/DoodleIcons.kt",
)

# 退役国风皮肤的路径：必须全部不存在（只允许 UiPrefs.kt 里的历史键回退字面量）。
RETIRED_GUOFENG_PATHS = [
    "android/app/src/main/java/com/tangzhuo/zcode/ui/icons/UkiyoeIcons.kt",
    "android/app/src/test/java/com/tangzhuo/zcode/ui/icons/UkiyoeIconsTest.kt",
    "android/app/src/main/java/com/tangzhuo/zcode/ui/theme/UkiyoeTheme.kt",
    "素材/ukiyoe",
]

HASH_EXCLUDED_NAMES = {"hashes.sha256", "validation.json", "raw-hashes.sha256"}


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
    marker = "fun DoodleIcon.watercolor(): WatercolorIcon = when (this) {"
    if marker not in text:
        return [], None
    block = text.split(marker, 1)[1].split("\n}", 1)[0]
    return re.findall(r"DoodleIcon\.(\w+)\s*->\s*WatercolorIcon\.(\w+)", block), block


def geometry_metrics(rgba, margin=0.15, center_tol=2.0):
    """图标几何指标（只用于图标；表面用 surface_output_metrics）。"""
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
    border = np.concatenate([alpha[:4, :].ravel(), alpha[-4:, :].ravel(), alpha[:, :4].ravel(), alpha[:, -4:].ravel()])
    metrics = {
        "empty": False, "size": [arr.shape[1], arr.shape[0]], "bbox": [x0, y0, x1, y1],
        "margins": [left, top, right, bottom], "center": [cx, cy],
        "center_offset": [abs(cx - mid), abs(cy - mid)],
        "min_margin_px": min(left, top, right, bottom), "margin_required_px": margin_px,
        "transparent_fraction": float((alpha == 0).mean()), "border_max_alpha": int(border.max()),
        "low_alpha_noise_pixels": int(((alpha > 0) & (alpha < 24)).sum()),
        "opaque_fraction": float((alpha == 255).mean()),
    }
    metrics["ok"] = (
        min(left, top, right, bottom) >= margin_px - 0.5
        and abs(cx - mid) <= center_tol and abs(cy - mid) <= center_tol
        and metrics["border_max_alpha"] == 0 and metrics["transparent_fraction"] >= 0.15
    )
    return metrics


def surface_output_metrics(rgba, spec):
    """表面成品的几何指标：按 kind 校验，不套用图标的居中 / 留白规则。"""
    arr = np.array(rgba.convert("RGBA"))
    h, w = arr.shape[:2]
    alpha = arr[:, :, 3]
    mask = alpha >= NOISE_ALPHA
    if mask.sum() == 0:
        return {"ok": False, "error": "没有内容"}
    ys, xs = np.where(mask)
    tw, th = int(xs.max()) + 1 - int(xs.min()), int(ys.max()) + 1 - int(ys.min())
    cover_w, cover_h = tw / w, th / h
    patch = alpha[h // 2 - 4:h // 2 + 5, w // 2 - 4:w // 2 + 5]
    center = int(patch.max())
    transparent = float((alpha == 0).mean())
    kind = spec["surfaceKind"]
    errors = []
    if transparent <= 0:
        errors.append("成品没有透明区域")
    if kind in ("frame_clear", "frame_fill"):
        if cover_w < 0.85 or cover_h < 0.75:   # 外缘水彩晕染会让某一侧多留一点透明边
            errors.append(f"外框成品应接近满幅: 覆盖 {cover_w:.0%}x{cover_h:.0%}")
        if kind == "frame_clear" and center >= 24:
            errors.append(f"卡片外框中央应透明: 中心 alpha={center}")
        if kind == "frame_fill" and center < 250:
            errors.append(f"外框内部应有不透明纸面: 中心 alpha={center}")
    elif kind == "stroke":
        if tw / th < 4.0:
            errors.append(f"笔触成品应细长: {tw}x{th}")
        if cover_w < 0.85:
            errors.append(f"笔触成品应横贯: 宽度覆盖 {cover_w:.0%}")
    elif kind == "button":
        if not 1.5 <= tw / th <= 8.0:
            errors.append(f"按钮水彩面长宽比异常: {tw / th:.2f}")
        if cover_w < 0.85 or cover_h < 0.80:
            errors.append(f"按钮水彩面应接近满幅: 覆盖 {cover_w:.0%}x{cover_h:.0%}")
    elif kind == "loading":
        if not 0.7 <= tw / th <= 1.4:
            errors.append(f"加载圆环应接近正圆: {tw}x{th}")
        if center >= 24:
            errors.append(f"加载圆环中央应透明: 中心 alpha={center}")
    return {"ok": not errors, "error": "；".join(errors) or None, "size": [w, h], "coverage": [round(cover_w, 4), round(cover_h, 4)],
            "centerAlpha": center, "transparentFraction": round(transparent, 4)}


def expected_surface_share(surface_id):
    """表面应体现的色族集合；None 表示多彩表面（只要求水蓝不占主导）。"""
    st = R.surface_table()
    fam = st[surface_id]["family"]
    if surface_id.startswith("frame_dialog"):
        return None
    if surface_id == "loading":
        return {"blue", "green", "yellow"}   # 三色圆环
    if surface_id.startswith("frame_menu"):
        return {"green", "teal"}
    if surface_id.startswith("divider"):
        return {"green", "teal", "yellow", "apricot"}
    if surface_id in ("button_secondary", "button_secondary_dark", "frame_input", "frame_input_dark"):
        return {"teal", "green"}   # 极少量，只做下限很低的检查
    return R.FAMILY_COMPAT[fam]


def git_changed_paths(paths):
    """受保护路径相对 HEAD 的改动（含未跟踪文件）；git 不可用时返回 None。"""
    try:
        with open(os.devnull, "wb") as devnull:
            raw = subprocess.check_output(
                ["git", "-c", "core.quotepath=false", "status", "--porcelain=v1", "-uall", "-z", "--", *paths],
                cwd=ROOT, stderr=devnull,
            ).decode("utf-8", "replace")
        return [tok[3:] for tok in raw.split("\0") if tok]
    except Exception:  # noqa: BLE001
        return None


def git_head_sha256(rel):
    """HEAD 中指定路径的字节 sha256；git / 路径不可用返回 None。"""
    try:
        out = subprocess.check_output(["git", "show", "HEAD:" + rel], cwd=ROOT, stderr=subprocess.DEVNULL)
        return hashlib.sha256(out).hexdigest()
    except Exception:  # noqa: BLE001
        return None


def _auto_module_root_candidates():
    """可复现相对布局候选（不含任何硬编码个人路径）：仓库根自身、仓库父目录（如 <module>/workspace 布局）。"""
    return [
        ("layout:root", ROOT),
        ("layout:parent", os.path.dirname(ROOT)),
    ]


def _display_path(path):
    """相对仓库根显示路径，避免把外部绝对个人路径写进清单。"""
    try:
        return os.path.relpath(path, ROOT)
    except Exception:  # noqa: BLE001
        return path


def brand_guard_text_status(script_txt, readme_txt):
    """纯文本检查 launcher 旧脚本防误触守卫与 README 当前入口指引（不读写文件，便于直接测反例）。"""
    guard_block = script_txt.split("if (!allowLegacy)", 1)[1].split("}", 1)[0] if "if (!allowLegacy)" in script_txt else ""
    script_guard_ok = (
        "历史脚本" in script_txt
        and "--allow-legacy-z-icon" in script_txt
        and "process.exit(1)" in guard_block
        and "素材/brand/process_brand.py" in script_txt
    )
    current_idx = readme_txt.find("## 当前生成入口")
    history_idx = readme_txt.find("## 历史归档")
    readme_current_section = readme_txt[current_idx:history_idx] if 0 <= current_idx < history_idx else ""
    readme_ok = (
        current_idx >= 0 and history_idx > current_idx
        and "python3 -I 素材/brand/process_brand.py" in readme_current_section
        and "make-icons.mjs" not in readme_current_section
    )
    return {"scriptGuardPresent": script_guard_ok, "readmePointsToBrand": readme_ok}


def resolve_module_root(module_root=None):
    """解析外部参考资产模块根（含 assets/ 与 references/ 的那一层）。

    优先级：显式参数 module_root（--module-root） > 环境变量 ZCODE_WATERCOLOR_MODULE_ROOT > 可复现布局候选。
    显式来源（参数或环境变量）一旦给出就不再回退到其它候选，避免用户指错目录时被静默吞掉。
    """
    explicit_path = None
    source = None
    if module_root is not None and str(module_root).strip():
        explicit_path = os.path.realpath(os.path.abspath(os.path.expanduser(str(module_root))))
        source = "param"
    elif os.environ.get(MODULE_ROOT_ENV, "").strip():
        explicit_path = os.path.realpath(os.path.abspath(os.path.expanduser(os.environ[MODULE_ROOT_ENV].strip())))
        source = "env"
    if explicit_path is not None:
        return {
            "root": explicit_path,
            "source": source,
            "explicit": True,
            "exists": os.path.isdir(explicit_path),
        }
    for label, cand in _auto_module_root_candidates():
        if os.path.isdir(os.path.join(cand, "assets")):
            return {
                "root": os.path.realpath(cand),
                "source": label,
                "explicit": False,
                "exists": True,
            }
    return {"root": None, "source": None, "explicit": False, "exists": False}


def check_protected_samples(module_root=None):
    """逐项核对 manifest/protected-samples.sha256（65 项外部样张 / 参考 / 证据原件）。

    返回结构化 dict（永远非 None，显式区分已执行 / 未执行）：
      - 显式指定了 module_root 但该目录不存在：executed=False、explicitRootInvalid=True（由调用方判失败，绝不回退假装通过）；
      - 找到了模块根（显式或布局候选）：executed=True，逐项核对全部条目，缺失进 missing、哈希不符进 changed；
      - 自动模式没找到任何 assets/ 目录：executed=False 并写明 reason（由调用方在 delivery 给 warning、traceability 判失败）。
    """
    pairs = []
    if os.path.exists(SAMPLES_HASHES):
        for line in read_text(SAMPLES_HASHES).splitlines():
            if line.strip():
                digest, rel = line.split(None, 1)
                pairs.append((digest.strip(), rel.strip()))
    info = {
        "executed": False,
        "expectedCount": len(pairs),
        "checkedCount": 0,
        "missing": [],
        "changed": [],
        "explicit": False,
        "explicitRootInvalid": False,
        "moduleRootSource": None,
        "moduleRootRel": None,
        "reason": None,
    }
    if not os.path.exists(SAMPLES_HASHES):
        info["reason"] = f"缺少 {os.path.relpath(SAMPLES_HASHES, ROOT)}"
        return info

    resolved = resolve_module_root(module_root)
    info["explicit"] = resolved["explicit"]
    info["moduleRootSource"] = resolved["source"]
    if resolved["root"] is not None:
        info["moduleRootRel"] = _display_path(resolved["root"])

    root_path = resolved["root"]
    if root_path is None:
        info["reason"] = (
            f"外部参考资产目录 assets/ 不在仓库 checkout 内，且未通过 --module-root 或 {MODULE_ROOT_ENV} 指定，本项未执行"
        )
        return info
    if not os.path.isdir(root_path):
        info["explicitRootInvalid"] = resolved["explicit"]
        info["reason"] = f"模块根目录不存在（来源 {resolved['source']}）：{_display_path(root_path)}"
        return info

    missing = []
    changed = []
    checked = 0
    for digest, rel in pairs:
        p = os.path.join(root_path, rel)
        if not os.path.isfile(p):
            missing.append(rel)
            continue
        checked += 1
        if sha256(p) != digest:
            changed.append(rel)
    info.update({
        "executed": True,
        "checkedCount": checked,
        "missing": missing,
        "changed": changed,
    })
    return info




def git_ignored_paths(paths):
    """返回 paths 中会被 .gitignore 忽略的路径；git 不可用时返回 None。"""
    if not paths:
        return []
    try:
        proc = subprocess.run(
            ["git", "check-ignore", "--stdin"],
            input="\n".join(paths) + "\n",
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        if proc.returncode not in (0, 1):
            return None
        return [ln for ln in proc.stdout.splitlines() if ln.strip()]
    except Exception:  # noqa: BLE001
        return None


def read_import_name(asset_id, n, raw_root=None):
    root = raw_root or RAW
    p = os.path.join(root, f"{R.PREFIX}{asset_id}-{n}.import.json")
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f).get("sampleName")
    except Exception:  # noqa: BLE001
        return None


def validate(mode="auto", raw_dir=None, write_hash=False, module_root=None):
    """执行校验，返回 (failures, warnings, facts)。

    mode: "auto"（默认，有 raw 走 traceability，无 raw 走 delivery）| "delivery" | "traceability"。
    raw_dir: 覆盖默认的素材/watercolor/raw 目录（测试模拟干净 checkout 时可传空临时目录）。
    write_hash: True 时在校验无失败后写 hashes.sha256 与（有 raw 时）raw-hashes.sha256 与 validation.json。
    module_root: 显式外部参考资产模块根（含 assets/ 与 references/），也可由 --module-root 或环境变量 ZCODE_WATERCOLOR_MODULE_ROOT 提供。
    """
    if mode not in ("auto", "delivery", "traceability"):
        raise ValueError(f"未知校验模式: {mode}")

    failures = []
    warnings = []
    facts = {}

    def fail(msg):
        failures.append(msg)

    def warn(msg):
        warnings.append(msg)

    raw_root = raw_dir if raw_dir is not None else RAW
    raw_has_png = os.path.isdir(raw_root) and bool(glob.glob(os.path.join(raw_root, "*.png")))
    traceability = (mode == "traceability") or (mode == "auto" and raw_has_png)
    run_raw = traceability and raw_has_png
    facts["validationMode"] = "traceability" if traceability else "delivery"
    resolved_module = resolve_module_root(module_root)
    module_root_path = resolved_module["root"]
    facts["moduleRootSource"] = resolved_module["source"]
    facts["moduleRootRel"] = _display_path(module_root_path) if module_root_path else None
    if mode == "traceability" and not raw_has_png:
        fail(f"traceability 模式要求本机存在原始证据目录 {os.path.relpath(raw_root, ROOT) if str(raw_root).startswith(ROOT) else raw_root}（含 PNG），当前缺失；干净 checkout 请用 --delivery 或默认 auto 模式")

    # ---------- 1. 语义 ID 对齐（不依赖国风） ----------
    try:
        old_ids = parse_all_icons(PROMPTS_OLD)
        wc_ids = R.icon_ids()
        surf_ids = R.surface_ids()
    except Exception as e:  # noqa: BLE001
        fail(f"解析 prompts.sh 失败: {e}")
        return failures, warnings, facts
    facts["semanticIds"] = wc_ids
    facts["surfaceIds"] = surf_ids
    if len(old_ids) != EXPECTED_COUNT:
        fail(f"涂鸦 ALL_ICONS 应为 {EXPECTED_COUNT} 个，实际 {len(old_ids)}")
    if len(wc_ids) != EXPECTED_COUNT or len(set(wc_ids)) != EXPECTED_COUNT:
        fail(f"水彩 ALL_ICONS 应为 {EXPECTED_COUNT} 个唯一 ID，实际 {len(wc_ids)}/{len(set(wc_ids))}")
    if old_ids != wc_ids:
        fail("水彩 ALL_ICONS 与涂鸦 ALL_ICONS 不一致（顺序或内容）")
    if surf_ids != REQUIRED_SURFACES:
        fail(f"ALL_SURFACES 与约定的 {EXPECTED_SURFACES} 个表面资源名（及顺序）不一致: {surf_ids}")
    expected = [(camel(i), snake(i)) for i in wc_ids]
    doodle_enum = parse_enum(read_text(KT_DOODLE), "DoodleIcon", "doodle") if os.path.exists(KT_DOODLE) else []
    if doodle_enum != expected:
        fail("DoodleIcons.kt 枚举与 ALL_ICONS 不一致")
    if not os.path.exists(KT_WATERCOLOR):
        fail(f"缺少 {os.path.relpath(KT_WATERCOLOR, ROOT)}")
        return failures, warnings, facts
    kt_txt = read_text(KT_WATERCOLOR)
    wc_enum = parse_enum(kt_txt, "WatercolorIcon", "watercolor")
    if wc_enum != expected:
        fail(f"WatercolorIcons.kt 枚举与 ALL_ICONS 不一致（实际 {len(wc_enum)} 项）")
    pairs, map_block = parse_mapping(kt_txt)
    if map_block is None:
        fail("WatercolorIcons.kt 中缺少 DoodleIcon.watercolor() 穷尽映射")
    else:
        if re.search(r"\belse\b", map_block):
            fail("DoodleIcon.watercolor() 中出现了 else 分支，存在静默回退风险")
        if len(pairs) != EXPECTED_COUNT or len(set(pairs)) != EXPECTED_COUNT:
            fail(f"DoodleIcon.watercolor() 映射应有 {EXPECTED_COUNT} 条且不重复，实际 {len(pairs)}/{len(set(pairs))}")
        pair_map = dict(pairs)
        if set(pair_map.keys()) != {c for c, _ in expected}:
            fail("DoodleIcon.watercolor() 未覆盖全部 DoodleIcon")
        if any(pair_map.get(c) != c for c, _ in expected):
            fail("DoodleIcon.watercolor() 映射名称未与语义 ID 一一对应")
    if re.search(r"R\.drawable\.(doodle|ukiyoe)_", kt_txt):
        fail("WatercolorIcons.kt 直接引用了 doodle_* / ukiyoe_* 资源")
    facts["mappingPairs"] = len(pairs)
    if os.path.exists(KT_TEST):
        kt_test_txt = read_text(KT_TEST)
        if "UkiyoeIcon" in kt_test_txt or "ukiyoe(" in kt_test_txt:
            fail("WatercolorIconsTest.kt 仍引用已退役的 UkiyoeIcon")
    else:
        fail(f"缺少 WatercolorIconsTest.kt")

    # ---------- 2. 语义色与提示词表 ----------
    table = R.icon_table()
    facts["semanticColors"] = {i: {"primary": t["primary"], "secondary": t["secondary"], "family": t["family"]} for i, t in table.items()}
    used_families = {t["family"] for t in table.values()}
    if used_families != ALL_FAMILIES:
        fail(f"七个色族应全部使用: 缺 {sorted(ALL_FAMILIES - used_families)}，多 {sorted(used_families - ALL_FAMILIES)}")
    blue_icons = {i for i, t in table.items() if t["family"] == "blue"}
    if blue_icons != BLUE_ONLY_ICONS:
        fail(f"水蓝只能用于新建 / 发送类图标 {sorted(BLUE_ONLY_ICONS)}，实际 {sorted(blue_icons)}")
    family_counts = {}
    for t in table.values():
        family_counts[t["family"]] = family_counts.get(t["family"], 0) + 1
    facts["familyCounts"] = family_counts
    prompts_cache = {}

    def prompt_for(asset_id, n):
        key = (asset_id, n)
        if key not in prompts_cache:
            try:
                prompts_cache[key] = R.asset_prompt(asset_id, n)
            except Exception as e:  # noqa: BLE001
                prompts_cache[key] = None
                fail(f"{asset_id}: prompts.sh 无法生成提示词（序号 {n}）: {e}")
        return prompts_cache[key]

    subject_text = read_text(PROMPTS_WC).split("subject_of() {", 1)[1].split("\n}\n", 1)[0]
    for icon_id in wc_ids:
        line = next((ln for ln in subject_text.splitlines() if re.match(rf"^\s*({re.escape(icon_id)})(\||\))", ln)), "")
        if not line:
            fail(f"{icon_id}: subject_of 里缺少主体描述")
            continue
        for word in R.subject_violations(line):
            fail(f"{icon_id}: 主体描述出现不允许的内容“{word}”: {line.strip()[:80]}")
        primary = table[icon_id]["primary"]
        if primary not in R.COLOR_FAMILIES or table[icon_id]["family"] != R.COLOR_FAMILIES[primary]:
            fail(f"{icon_id}: 主色 {primary} 未登记或色族不符")
        secondary = table[icon_id]["secondary"]
        if secondary and secondary not in R.COLOR_FAMILIES:
            fail(f"{icon_id}: 辅色 {secondary} 未登记")

    # ---------- 3. 独立素材画布 ----------
    key_to_name = {"i-AHx9mTuNT6": "参考-水彩猴子", "i-UNbsQCA4Ju": "参考-水彩恐龙"}
    if not os.path.exists(CANVAS_JSON):
        fail("缺少 manifest/canvas.json")
        canvas = None
    else:
        canvas = load_json(CANVAS_JSON)
        if canvas.get("projectUuid") == SAMPLE_CANVAS:
            fail("canvas.json 指向样张画布，绝不允许")
        if len(canvas.get("references", [])) != 2:
            fail("canvas.json 应有 2 个参考节点")
        for k in ("projectUuid", "workspaceId"):
            if k not in canvas:
                fail(f"canvas.json 缺少 {k}")
        if canvas.get("workspaceId") != 22157656:
            fail(f"canvas.json 的 workspaceId 应为 22157656，实际 {canvas.get('workspaceId')}")
        facts["canvas"] = {"projectUuid": canvas.get("projectUuid"), "url": canvas.get("url")}
        key_to_name.update(R.ref_key_to_name(canvas))
        facts["canvasNodes"] = None
        nodes_file = os.path.join(WC, "manifest", "canvas-nodes.json")
        if os.path.exists(nodes_file):
            names = [n.get("name") for n in load_json(nodes_file).get("nodes", [])]
            facts["canvasNodes"] = {"count": len(names), "watercolor": sum(1 for n in names if n and n.startswith("watercolor-"))}

    # ---------- 4. 原始证据与 processing 溯源元数据 ----------
    asset_specs = {i: {"kind": "icon"} for i in wc_ids}
    for s in surf_ids:
        spec = dict(R.surface_table()[s])
        spec["surfaceKind"] = spec["kind"]
        spec["kind"] = "surface"
        spec["surfaceId"] = s
        asset_specs[s] = spec

    processing = load_json(PROCESS_ICONS) if os.path.exists(PROCESS_ICONS) else {}
    s_processing = load_json(PROCESS_SURFACES) if os.path.exists(PROCESS_SURFACES) else {}
    if not processing:
        fail("缺少 out/icons/processing.json")
    if not s_processing:
        fail("缺少 out/surfaces/processing.json")

    # processing.json 中的溯源记录字段在两种模式下都要合法（形态与序号自洽）
    for asset_id, spec in asset_specs.items():
        meta = processing.get(asset_id) if spec["kind"] == "icon" else s_processing.get(asset_id)
        if not meta:
            fail(f"{asset_id}: processing.json 缺少记录")
            continue
        att = meta.get("rawAttempt")
        if not isinstance(att, int) or att < 1:
            fail(f"{asset_id}: processing.json rawAttempt 非法: {att!r}")
        rf = meta.get("rawFile", "")
        if not rf.startswith("素材/watercolor/raw/") or "ukiyoe" in rf:
            fail(f"{asset_id}: processing.json rawFile 不是水彩独立 raw 路径: {rf}")
        rsh = str(meta.get("rawSha256") or "")
        if not re.fullmatch(r"[0-9a-f]{64}", rsh):
            fail(f"{asset_id}: processing.json rawSha256 不是 64 位 hex")

    facts["rawAttempts"] = {}
    facts["rawFallbacks"] = {}
    facts["rawImported"] = []
    facts["offCanvasGenerations"] = []
    raw_selected_rel = {}
    import_sources_checked = 0
    missing_import_sources = []

    if run_raw:
        raw_hashes = {}
        for asset_id, spec in asset_specs.items():
            selected, skipped = R.select_raw(raw_root, asset_id, spec)
            if selected is None:
                detail = "；".join(f"attempt={s['attempt']}: {s['reason']}" for s in skipped) or "没有任何原始产物"
                fail(f"{asset_id}: 没有可完整解码且符合规格的原始 PNG（{detail}）")
                continue
            n = selected["attempt"]
            png_path = selected["png"]
            base = os.path.join(raw_root, f"{R.PREFIX}{asset_id}-{n}")
            json_path, prompt_path, params_path = base + ".json", base + ".prompt.txt", base + ".params.json"
            gen_log, dl_log, dl_path = base + ".gen.log", base + ".download.log", base + ".download.path"
            if selected.get("imported"):
                facts["rawImported"].append(asset_id)
                for p in (json_path, prompt_path, params_path, base + ".import.json"):
                    if not os.path.exists(p):
                        fail(f"{asset_id}: 导入的样张缺少 {os.path.basename(p)}")
                imp_path = base + ".import.json"
                if os.path.exists(imp_path):
                    try:
                        imp = load_json(imp_path)
                        for item in imp.get("copied", []):
                            tgt = os.path.join(ROOT, item["target"])
                            if not os.path.exists(tgt) or sha256(tgt) != item["sha256"]:
                                fail(f"{asset_id}: 样张副本 {item['target']} 与记录的哈希不一致")
                            if module_root_path is not None and os.path.isdir(module_root_path):
                                src = os.path.join(module_root_path, item["source"])
                                if os.path.isfile(src):
                                    import_sources_checked += 1
                                    if sha256(src) != item["sha256"]:
                                        fail(f"{asset_id}: 样张原件 {item['source']} 已被改动（与导入时不一致）")
                                else:
                                    missing_import_sources.append(item["source"])
                            else:
                                missing_import_sources.append(item["source"])
                        if imp.get("sourceCanvas", {}).get("projectUuid") != SAMPLE_CANVAS:
                            fail(f"{asset_id}: import.json 的来源画布不是样张画布")
                    except Exception as e:  # noqa: BLE001
                        fail(f"{asset_id}: import.json 解析失败: {e}")
            else:
                for p in (gen_log, dl_log, dl_path):
                    if not os.path.exists(p):
                        fail(f"{asset_id}: 缺少生成 / 下载证据 {os.path.basename(p)}")
            facts["rawAttempts"][asset_id] = n
            raw_selected_rel[asset_id] = os.path.relpath(png_path, ROOT)
            if skipped:
                facts["rawFallbacks"][asset_id] = [{"attempt": s["attempt"], "reason": s["reason"]} for s in skipped]
            if not (os.path.exists(prompt_path) and os.path.exists(params_path) and os.path.exists(json_path)):
                fail(f"{asset_id}: 缺少 prompt / params / run JSON")
                continue
            prompt = read_text(prompt_path).rstrip("\n")
            if prompt != prompt_for(asset_id, n):
                fail(f"{asset_id}: raw 的 prompt.txt 与 prompts.sh（序号 {n}）不一致")
            try:
                params = load_json(params_path)
                want = {"model": "Seedream 5.5", "quality": "1.5K", "ratio": spec.get("ratio", "1:1"), "background": "transparent",
                        "count": 1, "modeType": "image2image", "imported": selected.get("imported", False)}
                for k, v in want.items():
                    if params.get(k) != v:
                        fail(f"{asset_id}: params.{k}={params.get(k)!r}，应为 {v!r}")
                if params.get("prompt") != prompt:
                    fail(f"{asset_id}: params.prompt 与 prompt.txt 不一致")
                if params.get("attempt") != n:
                    fail(f"{asset_id}: params 的 attempt 与文件名不一致")
                if selected.get("imported"):
                    if params.get("nodeName") != read_import_name(asset_id, n, raw_root):
                        fail(f"{asset_id}: 导入样张的 params.nodeName 与 import.json 不一致")
                elif params.get("nodeName") != f"{R.PREFIX}{asset_id}-{n}":
                    fail(f"{asset_id}: params 的 nodeName 与文件名不一致")
                if not selected.get("imported"):
                    if params.get("projectUuid") != (canvas or {}).get("projectUuid"):
                        fail(f"{asset_id}: params.projectUuid 不是独立素材画布")
                    if [r.get("label") for r in params.get("references", [])] != ["参考-水彩猴子", "参考-水彩恐龙"]:
                        fail(f"{asset_id}: params.references 不是两张约定参考图")
            except Exception as e:  # noqa: BLE001
                fail(f"{asset_id}: params.json 解析失败: {e}")
            try:
                recs = [json.loads(line) for line in read_text(json_path).splitlines() if line.strip()]
                params_recs = [r for r in recs if isinstance(r.get("data", {}).get("params"), dict)]
                if not params_recs:
                    fail(f"{asset_id}: 原始 JSON 中没有 data.params")
                else:
                    dp = params_recs[-1]["data"]["params"]
                    settings = dp.get("settings", {})
                    if dp.get("model") != "Seedream 5.5":
                        fail(f"{asset_id}: 原始 JSON model={dp.get('model')!r}")
                    if settings.get("background") != "transparent" or settings.get("quality") != "1.5K":
                        fail(f"{asset_id}: 原始 JSON background/quality 不符")
                    if settings.get("ratio") != spec.get("ratio", "1:1"):
                        fail(f"{asset_id}: 原始 JSON ratio={settings.get('ratio')!r}")
                    if dp.get("count") != 1 or dp.get("modeType") != "image2image":
                        fail(f"{asset_id}: 原始 JSON count/modeType 不符")
                    if R.normalize_prompt(dp.get("prompt", ""), key_to_name) != prompt:
                        fail(f"{asset_id}: 原始 JSON prompt 与 prompt.txt 不一致")
                    if params_recs[-1]["data"].get("name") != f"{R.PREFIX}{asset_id}-{n}" and not selected.get("imported"):
                        fail(f"{asset_id}: 原始 JSON 节点名不是 {R.PREFIX}{asset_id}-{n}")
                    if len(dp.get("imageList") or []) != 2:
                        fail(f"{asset_id}: 原始 JSON 没有 2 张参考图")
                    if not any(r.get("status") == 2 for r in recs):
                        fail(f"{asset_id}: LibTV 原始 JSON 中没有 status=2 的成功终态")
                    proj_in_rec = next((r.get("projectUuid") for r in recs if isinstance(r, dict) and r.get("projectUuid")), None)
                    if not selected.get("imported"):
                        if proj_in_rec is None or proj_in_rec != (canvas or {}).get("projectUuid"):
                            facts["offCanvasGenerations"].append(asset_id)
                            fail(f"{asset_id}: 生成记录不在独立素材画布上（记录 projectUuid={proj_in_rec}）")
                        size = ((params_recs[-1]["data"].get("resourceMeta") or {}).get("items") or [{}])[0]
                        if size.get("width") != selected["info"]["size"][0]:
                            fail(f"{asset_id}: JSON resourceMeta 尺寸与 PNG 不一致")
            except Exception as e:  # noqa: BLE001
                fail(f"{asset_id}: 原始 JSON 解析失败: {e}")
            if not selected.get("imported") and os.path.exists(gen_log):
                if "status=2" not in read_text(gen_log):
                    fail(f"{asset_id}: gen.log 未记录 status=2")
            raw_hashes[asset_id] = sha256(png_path)
        if len(raw_hashes) != EXPECTED_COUNT + EXPECTED_SURFACES:
            fail(f"原始 PNG 数量不足：{len(raw_hashes)}/{EXPECTED_COUNT + EXPECTED_SURFACES}")
        if len(set(raw_hashes.values())) != len(raw_hashes):
            fail("原始 PNG 存在重复文件哈希")
        for s in surf_ids:
            if s.endswith("_dark") and s[:-5] in raw_hashes and s in raw_hashes:
                if raw_hashes[s] == raw_hashes[s[:-5]]:
                    fail(f"{s}: 与浅色 {s[:-5]} 的原始 PNG 完全相同（不是单独生成）")
        facts["importedCount"] = len(facts["rawImported"])
        old_dialog = {}
        for did in ("frame_dialog", "frame_dialog_dark"):
            b1 = os.path.join(raw_root, f"{R.PREFIX}{did}-1")
            bsel = os.path.join(raw_root, f"{R.PREFIX}{did}-{facts['rawAttempts'].get(did, 0)}")
            for suf in (".png", ".json", ".prompt.txt", ".params.json"):
                if not os.path.exists(b1 + suf):
                    fail(f"{did}: 旧序号 1 证据被覆盖或删除（缺 {os.path.basename(b1 + suf)}）")
            if os.path.exists(b1 + ".png") and os.path.exists(bsel + ".png"):
                if sha256(b1 + ".png") == sha256(bsel + ".png"):
                    fail(f"{did}: 序号 1 与当前采用序号原图完全相同（不是新节点新序号）")
            old_dialog[did] = {"attempt1Present": os.path.exists(b1 + ".png"), "selectedAttempt": facts["rawAttempts"].get(did)}
        facts["dialogOldEvidence"] = old_dialog
    facts["importSourceOriginals"] = {
        "checked": import_sources_checked,
        "missing": sorted(set(missing_import_sources)),
        "executed": run_raw and not missing_import_sources,
    }
    if run_raw and missing_import_sources:
        warn(f"样张原件来源缺失，{len(missing_import_sources)} 项 import.json 原件 SHA-256 复核未执行: {sorted(set(missing_import_sources))[:5]}")
    if not run_raw:
        # 交付模式（或溯源缺 raw 时报清根因）：从 processing.json 恢复所采用的序号、回退记录与导入计数。
        for asset_id in asset_specs:
            meta = processing.get(asset_id) if asset_specs[asset_id]["kind"] == "icon" else s_processing.get(asset_id)
            meta = meta or {}
            facts["rawAttempts"][asset_id] = meta.get("rawAttempt")
            skipped_recorded = meta.get("rawSkipped") or []
            if skipped_recorded:
                facts["rawFallbacks"][asset_id] = [{"attempt": s.get("attempt"), "reason": s.get("reason")} for s in skipped_recorded if isinstance(s, dict)]
            if meta.get("rawImported") is True:
                facts["rawImported"].append(asset_id)
        facts["importedCount"] = len(facts["rawImported"])
        facts["dialogOldEvidence"] = {"checkedInTraceabilityOnly": True}

    # 提示词约束检查（用 prompts.sh 在所采用序号上生成提示词，不依赖 raw 文件存在，两种模式都跑）
    for asset_id, spec in asset_specs.items():
        n = facts["rawAttempts"].get(asset_id) or 1
        prompt = prompt_for(asset_id, n)
        if not prompt:
            continue
        for kw in R.missing_constraints(prompt):
            fail(f"{asset_id}: prompt 缺少约束“{kw}”")
        if asset_id in ("frame_dialog", "frame_dialog_dark"):
            if not re.search(r"不要[^。]*标题分隔线", prompt) or "内部横线" not in prompt:
                fail(f"{asset_id}: 当前采用序号的提示词没有明确禁止标题分隔线 / 内部横线")
        if '{{Node "' not in prompt:
            fail(f"{asset_id}: prompt 没有引用风格参考节点")
        if asset_id in table and table[asset_id]["primary"] not in prompt:
            fail(f"{asset_id}: prompt 没有写出主色“{table[asset_id]['primary']}”")
    for s in surf_ids:
        if s.endswith("_dark"):
            light = s[:-5]
            lp = prompt_for(light, facts["rawAttempts"].get(light) or 1) or ""
            dp_ = prompt_for(s, facts["rawAttempts"].get(s) or 1) or ""
            if lp == dp_:
                fail(f"{s}: 提示词与浅色 {light} 完全相同")
            if s in R.DARK_LIGHT_LINE_SURFACES and "米白" not in dp_:
                fail(f"{s}: 深色表面提示词应说明浅色线条（米白）")
            # processing.json 记录深色不得是浅色反色（rawSha256 不同且 inverted=false）
            la = s_processing.get(light, {})
            da = s_processing.get(s, {})
            if la.get("rawSha256") and la.get("rawSha256") == da.get("rawSha256"):
                fail(f"{s}: processing.json 深色 rawSha256 与浅色相同（疑似反色复用）")

    # ---------- 5. 图标输出 ----------
    out_files = sorted(glob.glob(os.path.join(OUT_ICONS, "*.webp")))
    out_names = {os.path.splitext(os.path.basename(p))[0] for p in out_files}
    if out_names != set(wc_ids):
        fail(f"out/icons 文件集合与 51 个 ID 不一致：缺 {sorted(set(wc_ids) - out_names)}，多 {sorted(out_names - set(wc_ids))}")
    out_hashes = {}
    geometry_summary = {"minMarginPx": None, "maxCenterOffsetPx": 0.0}
    facts["colorProfile"] = {}
    for icon_id in wc_ids:
        path = os.path.join(OUT_ICONS, f"{icon_id}.webp")
        if not os.path.exists(path):
            continue
        try:
            with Image.open(path) as im:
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
            prof = R.color_profile(rgba)
            fam = table[icon_id]["family"]
            compat = R.FAMILY_COMPAT[fam]
            share = sum(prof["shares"].get(f, 0) for f in compat)
            facts["colorProfile"][icon_id] = {"family": fam, "expectedShare": round(share, 3), "blue": round(prof["shares"].get("blue", 0), 3),
                                              "colored": prof["coloredFraction"], "dominant": prof["dominant"]}
            if share < R.MIN_EXPECTED_SHARE:
                fail(f"{icon_id}: 色彩与语义色不符（{fam} 兼容色族仅占彩色像素 {share:.0%}，shares={prof['shares']}）")
            if fam != "blue" and prof["shares"].get("blue", 0) > R.MAX_BLUE_SHARE_OTHERS:
                fail(f"{icon_id}: 非水蓝图标里水蓝占 {prof['shares']['blue']:.0%}（应 ≤ {R.MAX_BLUE_SHARE_OTHERS:.0%}）")
            if prof["coloredFraction"] < 0.05:
                fail(f"{icon_id}: 几乎没有水彩彩色像素（彩色仅占不透明像素 {prof['coloredFraction']:.0%}）")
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
                fail(f"{icon_id}: processing.json rawAttempt 与所采用原图序号不一致")
            if run_raw:
                if meta.get("rawFile", "") != raw_selected_rel.get(icon_id):
                    fail(f"{icon_id}: processing.json rawFile 不是最大可用原图")
                raw_abs = os.path.join(ROOT, meta.get("rawFile", ""))
                if not os.path.exists(raw_abs) or sha256(raw_abs) != meta.get("rawSha256"):
                    fail(f"{icon_id}: processing.json 的 rawSha256 与原始文件不符")
                skipped_expected = facts["rawFallbacks"].get(icon_id, [])
                skipped_recorded = meta.get("rawSkipped", [])
                if skipped_expected:
                    if not skipped_recorded:
                        fail(f"{icon_id}: 存在损坏/不合格的更高序号原图，但 processing.json 未记录 rawSkipped")
                    for item in skipped_expected:
                        if item["attempt"] not in {s.get("attempt") for s in skipped_recorded if isinstance(s, dict)}:
                            fail(f"{icon_id}: processing.json 的 rawSkipped 未记录 attempt={item['attempt']}")
                    if meta.get("rawFallback") is not True:
                        fail(f"{icon_id}: 发生原图回退但 processing.json 未标记 rawFallback=true")
                elif meta.get("rawFallback"):
                    fail(f"{icon_id}: 原图没有回退但 processing.json 标记了 rawFallback")
        except Exception as e:  # noqa: BLE001
            fail(f"{icon_id}: 输出检查失败: {e}")
    if len(out_hashes) == EXPECTED_COUNT and len(set(out_hashes.values())) != EXPECTED_COUNT:
        fail("输出图标存在重复哈希（有图标重复）")
    facts["outGeometry"] = geometry_summary

    # ---------- 6. 图标资源与 install.json ----------
    install = load_json(INSTALL_JSON) if os.path.exists(INSTALL_JSON) else {}
    if not install:
        fail("缺少 manifest/install.json")
    res_hashes = {}
    for bucket, size in BUCKETS.items():
        d = os.path.join(RES, "drawable-" + bucket)
        expected_names = {f"watercolor_{snake(i)}.webp" for i in wc_ids}
        actual_names = {fn for fn in os.listdir(d) if fn.startswith("watercolor_")} if os.path.isdir(d) else set()
        if actual_names != expected_names:
            fail(f"drawable-{bucket} 的 watercolor_* 资源不完整：缺 {sorted(expected_names - actual_names)[:5]}，多 {sorted(actual_names - expected_names)[:5]}")
        for icon_id in wc_ids:
            fn = f"watercolor_{snake(icon_id)}.webp"
            p = os.path.join(d, fn)
            if not os.path.exists(p):
                continue
            try:
                with Image.open(p) as im:
                    if im.format != "WEBP":
                        fail(f"{bucket}/{fn}: 不是 WebP（{im.format}）")
                    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
                    rgba = im.convert("RGBA")
                if not has_alpha:
                    fail(f"{bucket}/{fn}: 没有透明通道")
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
                elif stub.get("size") != [size, size] or stub.get("lossless") is not True:
                    fail(f"{bucket}/{fn}: install.json 尺寸 / 无损标记不一致")
                icon_stub = install.get("icons", {}).get(icon_id, {}).get("res", {}).get(bucket, {})
                if icon_stub.get("sha256") != h:
                    fail(f"{bucket}/{fn}: install.json icons[].res 哈希不一致")
            except Exception as e:  # noqa: BLE001
                fail(f"{bucket}/{fn}: 资源检查失败: {e}")
    facts["resFileCount"] = len(res_hashes)
    if len(res_hashes) != EXPECTED_COUNT * len(BUCKETS):
        fail(f"水彩图标资源文件数应为 {EXPECTED_COUNT * len(BUCKETS)}，实际 {len(res_hashes)}")
    for bucket in BUCKETS:
        hs = [v for k, v in res_hashes.items() if k.startswith(f"drawable-{bucket}/")]
        if len(hs) == EXPECTED_COUNT and len(set(hs)) != EXPECTED_COUNT:
            fail(f"drawable-{bucket} 内存在重复图标哈希")
    if os.path.exists(KT_WATERCOLOR) and install.get("kt", {}).get("sha256") != sha256(KT_WATERCOLOR):
        fail("install.json 的 WatercolorIcons.kt 哈希与当前文件不符")

    # ---------- 7. 表面输出与 nodpi 资源 ----------
    s_out_files = sorted(glob.glob(os.path.join(OUT_SURFACES, "*.webp")))
    s_out_names = {os.path.splitext(os.path.basename(p))[0] for p in s_out_files}
    if s_out_names != set(REQUIRED_SURFACES):
        fail(f"out/surfaces 文件集合与 26 个表面不一致：缺 {sorted(set(REQUIRED_SURFACES) - s_out_names)}，多 {sorted(s_out_names - set(REQUIRED_SURFACES))}")
    s_json = load_json(SURFACES_JSON) if os.path.exists(SURFACES_JSON) else {}
    if not s_json:
        fail("缺少 manifest/surfaces.json")
    nodpi = os.path.join(RES, "drawable-nodpi")
    nodpi_watercolor = {fn for fn in os.listdir(nodpi) if fn.startswith("watercolor_")} if os.path.isdir(nodpi) else set()
    expected_nodpi = {f"watercolor_{s}.webp" for s in REQUIRED_SURFACES}
    if nodpi_watercolor != expected_nodpi:
        fail(f"drawable-nodpi 的 watercolor_* 不完整：缺 {sorted(expected_nodpi - nodpi_watercolor)}，多 {sorted(nodpi_watercolor - expected_nodpi)}")
    facts["surfaces"] = {}
    surf_total = 0
    for sid in REQUIRED_SURFACES:
        spec = asset_specs[sid]
        path = os.path.join(OUT_SURFACES, f"{sid}.webp")
        target = os.path.join(nodpi, f"watercolor_{sid}.webp")
        if not os.path.exists(path):
            continue
        try:
            with Image.open(path) as im:
                if im.format != "WEBP":
                    fail(f"{sid}: 输出不是 WebP（{im.format}）")
                has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
                rgba = im.convert("RGBA")
            if not has_alpha:
                fail(f"{sid}: 输出没有透明通道")
            m = surface_output_metrics(rgba, spec)
            if not m["ok"]:
                fail(f"{sid}: 表面成品几何检查未通过：{m['error']}")
            w, h = rgba.size
            kind = spec["surfaceKind"]
            if kind in ("frame_clear", "frame_fill") and max(w, h) != 896:
                fail(f"{sid}: 外框成品长边应为 896，实际 {w}x{h}")
            if kind in ("stroke", "button") and w != S.STROKE_WIDTH:
                fail(f"{sid}: 笔触 / 按钮成品宽度应为 {S.STROKE_WIDTH}，实际 {w}")
            if kind == "loading" and (w, h) != (256, 256):
                fail(f"{sid}: 加载成品应为 256x256，实际 {w}x{h}")
            prof = R.color_profile(rgba)
            fam_set = expected_surface_share(sid)
            entry = {"size": [w, h], "kind": kind, "mode": spec["mode"], "colorProfile": prof["shares"], "colored": prof["coloredFraction"]}
            if fam_set:
                share = sum(prof["shares"].get(f, 0) for f in fam_set)
                entry["expectedShare"] = round(share, 3)
                low_min = 0.20 if sid in ("frame_input", "frame_input_dark", "button_secondary", "button_secondary_dark") else 0.50
                if share < low_min:
                    fail(f"{sid}: 语义色不足（{sorted(fam_set)} 仅占彩色像素 {share:.0%}，应 ≥ {low_min:.0%}）")
                if prof["coloredFraction"] < 0.01 and sid not in ("button_secondary", "button_secondary_dark", "frame_input", "frame_input_dark"):
                    fail(f"{sid}: 几乎没有水彩彩色像素")
            else:
                if prof["shares"].get("blue", 0) > 0.25:
                    fail(f"{sid}: 多彩表面里水蓝占 {prof['shares']['blue']:.0%}（不能以蓝为主）")
            if sid.startswith("frame_dialog"):
                td = R.has_title_divider(rgba, spec["mode"])
                entry["titleDividerPresent"] = bool(td.get("ok"))
                entry["titleZone"] = None
                if td.get("ok"):
                    fail(f"{sid}: 对话框外框不应带内部横向标题分隔线（长英文标题会压线）：{td}")
            facts["surfaces"][sid] = entry
            oh = sha256(path)
            meta = s_processing.get(sid, {})
            if meta.get("outSha256") != oh:
                fail(f"{sid}: processing.json 的 outSha256 与文件不符")
            if meta.get("rawAttempt") != facts["rawAttempts"].get(sid):
                fail(f"{sid}: processing.json rawAttempt 与所采用原图序号不一致")
            if meta.get("inverted") is not False:
                fail(f"{sid}: processing.json 未标记 inverted=false")
            if run_raw:
                if meta.get("rawFile") != raw_selected_rel.get(sid):
                    fail(f"{sid}: processing.json 的原图选择与最大可用原图不一致")
                raw_abs = os.path.join(ROOT, meta.get("rawFile", ""))
                if not os.path.exists(raw_abs) or sha256(raw_abs) != meta.get("rawSha256"):
                    fail(f"{sid}: processing.json 的 rawSha256 与原始文件不符")
            if not os.path.exists(target):
                fail(f"{sid}: drawable-nodpi 缺少 watercolor_{sid}.webp")
                continue
            th = sha256(target)
            surf_total += os.path.getsize(target)
            if th != oh:
                fail(f"{sid}: drawable-nodpi 资源与 out/surfaces 不是同一份字节")
            sj = s_json.get("surfaces", {}).get(sid, {})
            if sj.get("sha256") != th or sj.get("outSha256") != oh:
                fail(f"{sid}: surfaces.json 哈希链不一致")
            if sj.get("kind") != kind or sj.get("mode") != spec["mode"]:
                fail(f"{sid}: surfaces.json 的 kind / mode 与 prompts.sh 不一致")
        except Exception as e:  # noqa: BLE001
            fail(f"{sid}: 表面检查失败: {e}")
    facts["surfaceTotalBytes"] = surf_total
    if surf_total > 5 * 1024 * 1024:
        fail(f"表面素材总体积 {surf_total // 1024} KB 超过 5 MB 预算")
    if facts["surfaces"] and surf_total > 4 * 1024 * 1024:
        warn(f"表面素材总体积 {surf_total // 1024} KB，超过 4 MB（保留无损质量的已知体积）")
    facts["nodpiWatercolorCount"] = len(nodpi_watercolor)

    # ---------- 8. 受保护涂鸦资产未改 & 国风皮肤资源显式为 0 ----------
    doodle_files = sorted(glob.glob(os.path.join(RES, "drawable-*", "doodle_*.webp")))
    ukiyoe_files = sorted(glob.glob(os.path.join(RES, "drawable-*", "ukiyoe_*.webp")))
    facts["doodleFileCount"] = len(doodle_files)
    facts["ukiyoeFileCount"] = len(ukiyoe_files)
    if len(doodle_files) != 153:
        fail(f"doodle_* 资源数量应为 153，实际 {len(doodle_files)}")
    if len(ukiyoe_files) != 0:
        fail(f"国风皮肤已退役，ukiyoe_* 资源应为 0，实际仍有 {len(ukiyoe_files)} 个")
    retired_left = [rel for rel in RETIRED_GUOFENG_PATHS if os.path.exists(os.path.join(ROOT, rel))]
    facts["retiredGuofengPathsRemaining"] = retired_left
    if retired_left:
        fail(f"国风皮肤文件 / 素材目录仍存在，应删除: {retired_left}")
    install_ukiyoe_entries = [k for k in install.get("files", {}) if "ukiyoe_" in k]
    if install_ukiyoe_entries:
        fail(f"install.json 里仍有 ukiyoe 资源记录: {install_ukiyoe_entries[:5]}")

    protected = list(PROTECTED_PREFIXES)
    changed = git_changed_paths(protected)
    if changed is None:
        warn("无法运行 git status，跳过受保护路径的 git 检查")
        facts["protectedChanged"] = None
    else:
        real = [p for p in changed if not re.search(r"(^|/)watercolor_[^/]*\.webp$", p) and "Watercolor" not in p]
        if real:
            fail(f"受保护的涂鸦资产 / 旧 Z 源位图 / 脚本被改动: {real[:10]}")
        facts["protectedChanged"] = real
    icon_changed = git_changed_paths(["android/app/src/main/res"])
    if icon_changed is not None:
        bad = [p for p in icon_changed if re.search(r"/(doodle_|provider_logo_)", p)]
        if bad:
            fail(f"doodle_* / provider_logo_* 受保护资源被改动: {bad[:10]}")

    # 旧 Z 源位图防覆盖 + 品牌线对 launcher README / make-icons.mjs 的显式允许边界（守卫必须仍在，不能回盖现行品牌 PNG）
    legacy_z_path = os.path.join(ROOT, LEGACY_Z_SOURCE_REL)
    legacy_z_work_hash = sha256(legacy_z_path) if os.path.isfile(legacy_z_path) else None
    legacy_z_head_hash = git_head_sha256(LEGACY_Z_SOURCE_REL)
    legacy_z_unchanged = (
        legacy_z_work_hash is not None
        and (legacy_z_head_hash is None or legacy_z_work_hash == legacy_z_head_hash)
    )
    facts["legacyZSource"] = {
        "path": LEGACY_Z_SOURCE_REL,
        "present": os.path.isfile(legacy_z_path),
        "sha256": legacy_z_work_hash,
        "headSha256": legacy_z_head_hash,
        "unchangedVsHead": legacy_z_unchanged if legacy_z_head_hash is not None else None,
    }
    if legacy_z_work_hash is None:
        fail(f"旧 Z 源位图缺失（历史归档原件必须保留且不得替换）: {LEGACY_Z_SOURCE_REL}")
    elif legacy_z_head_hash is not None and legacy_z_work_hash != legacy_z_head_hash:
        fail(f"旧 Z 源位图被覆盖或与 HEAD 不一致: {LEGACY_Z_SOURCE_REL}")

    script_path = os.path.join(ROOT, LEGACY_Z_SCRIPT_REL)
    readme_path = os.path.join(ROOT, LEGACY_Z_README_REL)
    script_txt = read_text(script_path) if os.path.isfile(script_path) else ""
    readme_txt = read_text(readme_path) if os.path.isfile(readme_path) else ""
    text_guard = brand_guard_text_status(script_txt, readme_txt)
    script_guard_ok = text_guard["scriptGuardPresent"]
    readme_ok = text_guard["readmePointsToBrand"]

    # 只读核对现行品牌 PNG：不生成、不写任何 PNG 字节；确认它们等于品牌线 processed.json 记录且不是 HEAD 的旧 Z 图标。
    brand_outputs_checked = 0
    brand_outputs_mismatch = []
    brand_head_same = []
    brand_head_checked = 0
    if os.path.isfile(BRAND_PROCESSED_JSON):
        brand_outputs = (load_json(BRAND_PROCESSED_JSON) or {}).get("outputs", [])
        for o in brand_outputs:
            rel = o.get("path", "")
            # 只认 android res 下的已安装图标，不碰 raw / out 预览或源图
            if not rel.startswith("android/app/src/main/res/"):
                continue
            brand_outputs_checked += 1
            p = os.path.join(ROOT, rel)
            actual = sha256(p) if os.path.isfile(p) else None
            if actual != o.get("sha256"):
                brand_outputs_mismatch.append(rel)
            if o.get("role") in ("ic_launcher_foreground", "ic_launcher_monochrome", "ic_stat_zcode"):
                head_h = git_head_sha256(rel)
                if head_h is not None and actual is not None:
                    brand_head_checked += 1
                    if head_h == actual:
                        brand_head_same.append(rel)
    else:
        fail("缺少素材/brand/manifest/processed.json，无法只读核对现行品牌 PNG 未被旧 Z 覆盖")

    facts["brandGuard"] = {
        "scriptGuardPresent": script_guard_ok,
        "readmePointsToBrand": readme_ok,
        "brandOutputsChecked": brand_outputs_checked,
        "brandOutputsMismatch": brand_outputs_mismatch,
        "brandHeadChecked": brand_head_checked,
        "brandSameAsOldHeadZ": brand_head_same,
    }
    if not script_guard_ok:
        fail(f"{LEGACY_Z_SCRIPT_REL} 的默认拒绝运行 / --allow-legacy-z-icon 品牌守卫被移除或指向错误入口")
    if not readme_ok:
        fail(f"{LEGACY_Z_README_REL} 当前生成入口小节必须指向 process_brand.py 且不把 make-icons.mjs 列为当前用法")
    if brand_outputs_mismatch:
        fail(f"现行品牌 PNG 与素材/brand/manifest/processed.json 哈希不符（可能被旧 Z 覆盖或字节被改）: {brand_outputs_mismatch[:5]}")
    if brand_head_same:
        fail(f"现行桌面/通知图标字节与 HEAD 旧 Z 图标完全相同（被旧 Z 覆盖）: {brand_head_same[:5]}")

    # 外部 protected-samples（65 项）：显式 module root / 可复现布局解析，绝不静默跳过。
    samples_info = check_protected_samples(module_root=module_root)
    facts["protectedSamples"] = samples_info
    if samples_info["executed"]:
        if samples_info["missing"] or samples_info["changed"]:
            fail(
                f"已确认样张 / 参考图缺失或被改动（缺失 {len(samples_info['missing'])} 项、哈希不符 {len(samples_info['changed'])} 项）: "
                f"{(samples_info['missing'] + samples_info['changed'])[:5]}"
            )
        elif samples_info["checkedCount"] != samples_info["expectedCount"]:
            fail(f"protected-samples 核对数量不完整: {samples_info['checkedCount']}/{samples_info['expectedCount']}")
    elif samples_info["explicitRootInvalid"]:
        fail(f"显式指定的 module root 不是有效目录，protected-samples 未执行: {samples_info['reason']}")
    else:
        msg = f"protected-samples 参考资产检查未执行（{samples_info['expectedCount']} 项）：{samples_info['reason']}；如需执行请传 --module-root <含 assets/ 的模块根>"
        warn(msg)
        if traceability:
            fail(f"traceability 模式必须有外部参考资产完成 protected-samples 溯源核对，当前未执行: {samples_info['reason']}")
    for sp in ("gen/gen.sh", "gen/gen-all.sh", "gen/setup-canvas.sh", "gen/prompts.sh", "scripts/raw_utils.py",
               "scripts/process_icons.py", "scripts/process_surfaces.py", "scripts/install_icons.py",
               "scripts/install_surfaces.py", "scripts/validate_assets.py", "scripts/import_samples.py",
               "scripts/test_watercolor_pipeline.py", "scripts/contact.py"):
        if not os.path.exists(os.path.join(WC, sp)):
            fail(f"缺少流水线脚本 {sp}")
    facts["changedPaths"] = changed or []

    # ---------- 9. 哈希清单：交付册不含 raw，raw 证据单独成册 ----------
    def collect_delivery_entries():
        entries = {}
        for pattern in (os.path.join(WC, "gen", "**", "*"), os.path.join(WC, "scripts", "*"), os.path.join(WC, "manifest", "*"),
                        os.path.join(WC, "out", "**", "*"), os.path.join(WC, "sheet", "*")):
            for p in sorted(glob.glob(pattern, recursive=True)):
                base = os.path.basename(p)
                if os.path.isfile(p) and not p.endswith(".tmp") and base not in HASH_EXCLUDED_NAMES:
                    entries[os.path.relpath(p, ROOT)] = sha256(p)
        for rel in sorted(res_hashes.keys()):
            entries[os.path.join("android", "app", "src", "main", "res", rel)] = res_hashes[rel]
        for s in REQUIRED_SURFACES:
            rel = os.path.join("android", "app", "src", "main", "res", "drawable-nodpi", f"watercolor_{s}.webp")
            p = os.path.join(ROOT, rel)
            if os.path.exists(p):
                entries[rel] = sha256(p)
        for p in (KT_WATERCOLOR, KT_TEST):
            if os.path.exists(p):
                entries[os.path.relpath(p, ROOT)] = sha256(p)
        return dict(sorted(entries.items()))

    if write_hash and not failures:
        entries = collect_delivery_entries()
        tmp = HASHES + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            for rel, h in entries.items():
                f.write(f"{h}  {rel}\n")
        os.replace(tmp, HASHES)
        facts["hashManifestEntries"] = len(entries)
        facts["hashManifest"] = os.path.relpath(HASHES, ROOT)
        if os.path.isdir(raw_root) and glob.glob(os.path.join(raw_root, "*")):
            raw_entries = []
            for p in sorted(glob.glob(os.path.join(raw_root, "*"))):
                if os.path.isfile(p):
                    raw_entries.append((os.path.relpath(p, ROOT), sha256(p)))
            tmp = RAW_HASHES + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                for rel, h in raw_entries:
                    f.write(f"{h}  {rel}\n")
            os.replace(tmp, RAW_HASHES)
            facts["rawHashManifestEntries"] = len(raw_entries)

    # 写册后同样复核一遍刚写出的清单，保证 validation.json 记录的是当前树真实核对结果（含 hashManifestMismatch）。
    if not os.path.exists(HASHES):
        fail("缺少 manifest/hashes.sha256（先运行 --write-hash 或补全交付清单）")
        facts["hashManifestMismatch"] = []
    else:
        listed = {}
        for line in read_text(HASHES).splitlines():
            if not line.strip():
                continue
            digest, rel = line.split(None, 1)
            listed[rel.strip()] = digest
        raw_in_delivery = [rel for rel in listed if rel.startswith("素材/watercolor/raw/") or "/raw/" in rel]
        if raw_in_delivery:
            fail(f"交付哈希册 hashes.sha256 不能包含 ignored raw 文件: {raw_in_delivery[:3]}")
        bad = []
        for rel, digest in listed.items():
            p = os.path.join(ROOT, rel)
            if not os.path.exists(p) or sha256(p) != digest:
                bad.append(rel)
        facts["hashManifestMismatch"] = bad
        facts["hashManifestEntries"] = len(listed)
        if bad:
            fail(f"交付哈希清单不符 {len(bad)} 项: {bad[:5]}")
        ignored = git_ignored_paths(list(listed.keys()))
        if ignored:
            fail(f"交付哈希清单包含被 .gitignore 忽略的路径，干净 checkout 会缺失: {ignored[:5]}")
        required_res = [
            os.path.join("android", "app", "src", "main", "res", rel) for rel in res_hashes
        ] + [
            os.path.join("android", "app", "src", "main", "res", "drawable-nodpi", f"watercolor_{s}.webp") for s in REQUIRED_SURFACES
        ]
        missing_cover = [rel for rel in required_res if rel not in listed]
        if missing_cover:
            fail(f"交付哈希清单未覆盖全部水彩 res 资源，缺 {len(missing_cover)} 个: {missing_cover[:3]}")

    if traceability:
        if not os.path.exists(RAW_HASHES):
            fail("全量溯源模式缺少 manifest/raw-hashes.sha256")
        elif raw_has_png:
            bad_raw = []
            listed_raw = set()
            for line in read_text(RAW_HASHES).splitlines():
                if not line.strip():
                    continue
                digest, rel = line.split(None, 1)
                rel = rel.strip()
                listed_raw.add(rel)
                p = os.path.join(ROOT, rel)
                if not os.path.exists(p) or sha256(p) != digest:
                    bad_raw.append(rel)
            if bad_raw:
                fail(f"raw 哈希分册不符 {len(bad_raw)} 项: {bad_raw[:5]}")
            not_covered = [rel for rel in raw_selected_rel.values() if rel not in listed_raw]
            if not_covered:
                fail(f"raw 哈希分册未覆盖全部所采用原图，缺 {len(not_covered)} 个")

    validation = {
        "ok": not failures,
        "mode": facts["validationMode"],
        "failures": failures,
        "warnings": warnings,
        "facts": facts,
        "checkedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    if write_hash:
        tmp = VALIDATION_JSON + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(validation, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")
        os.replace(tmp, VALIDATION_JSON)
    return failures, warnings, facts


def parse_module_root_arg(argv):
    """从 argv 提取 --module-root <目录>（不修改原列表），返回 (剩余参数, module_root 或 None)；缺值抛 ValueError。"""
    rest = []
    module_root = None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--module-root":
            if i + 1 >= len(argv):
                raise ValueError("--module-root 需要一个目录参数")
            module_root = argv[i + 1]
            i += 2
            continue
        if a.startswith("--module-root="):
            module_root = a.split("=", 1)[1]
            i += 1
            continue
        rest.append(a)
        i += 1
    return rest, module_root


def main():
    try:
        argv, module_root = parse_module_root_arg(sys.argv[1:])
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 2
    write_hash = "--write-hash" in argv
    want_delivery = "--delivery" in argv
    want_trace = "--traceability" in argv
    if want_delivery and want_trace:
        print("--delivery 与 --traceability 不能同时使用", file=sys.stderr)
        return 2
    mode = "delivery" if want_delivery else ("traceability" if want_trace else "auto")
    failures, warnings, facts = validate(mode=mode, write_hash=write_hash, module_root=module_root)
    label = "全量溯源校验 (traceability)" if facts.get("validationMode") == "traceability" else "交付校验 (delivery)"
    print(f"=== 水彩极简素材{label} ===")
    print(f"语义 ID: {len(facts.get('semanticIds', []))} | 表面: {len(facts.get('surfaceIds', []))} | "
          f"采用原图记录: {len(facts.get('rawAttempts', {}))}/{EXPECTED_COUNT + EXPECTED_SURFACES} | "
          f"导入样张计数: {facts.get('importedCount', 0)} | "
          f"图标资源: {facts.get('resFileCount', 0)} | nodpi 表面: {facts.get('nodpiWatercolorCount', 0)} | "
          f"doodle 保留: {facts.get('doodleFileCount', 0)} | ukiyoe 残留: {facts.get('ukiyoeFileCount', 0)}（要求 0）")
    print(f"哈希清单条目: {facts.get('hashManifestEntries', 0)} | 色族分布: {facts.get('familyCounts')} | 表面总体积: {facts.get('surfaceTotalBytes', 0) // 1024} KB")
    ps = facts.get("protectedSamples") or {}
    if ps.get("executed"):
        print(f"protected-samples 参考资产核对: 已执行 {ps.get('checkedCount', 0)}/{ps.get('expectedCount', 0)} 项 | "
              f"缺失 {len(ps.get('missing', []))} | 哈希不符 {len(ps.get('changed', []))}（module root 来源: {facts.get('moduleRootSource')}）")
    else:
        print(f"protected-samples 参考资产核对: 未执行（{ps.get('reason')}）——非静默跳过，详见 warnings 与 facts.protectedSamples")
    if facts.get("validationMode") != "traceability":
        print("说明: 当前为交付校验模式（本 checkout 无 ignored raw），未执行 raw 全量溯源；raw 溯源需在含 raw 的环境显式跑 --traceability。")
    if facts.get("validationMode") == "traceability" and facts.get("rawFallbacks"):
        print(f"原图回退: {facts['rawFallbacks']}")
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
    if write_hash:
        print(f"\n交付哈希册: {HASHES}\nraw 哈希分册: {RAW_HASHES}\n校验记录: {VALIDATION_JSON}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
