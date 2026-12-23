# -*- coding: utf-8 -*-
"""把用户已审美确认的样张导入水彩极简正式管线（作为对应资产的序号 1）。

    python3 素材/watercolor/scripts/import_samples.py            导入 / 校验全部 9 张
    python3 素材/watercolor/scripts/import_samples.py a b c     只处理这几个 id

样张目录（模块根目录 assets/，只读，绝不覆盖）：
    assets/raw/样张XX-*.png              原始透明底图
    assets/prompts/样张XX-*.txt          完整提示词
    assets/evidence/样张XX-*-run.json    LibTV node --run 的完整 NDJSON
    assets/evidence/样张XX-*-download.txt 下载记录（落盘路径）

导入后写入 素材/watercolor/raw/（全部是原件的字节级副本或由原件推导的记录）：
    watercolor-<id>-1.png              原图副本（SHA-256 与原件一致）
    watercolor-<id>-1.prompt.txt       提示词副本
    watercolor-<id>-1.json             run JSON 副本
    watercolor-<id>-1.download.path    下载记录副本
    watercolor-<id>-1.params.json      按正式管线格式整理的参数（imported=true）
    watercolor-<id>-1.import.json      来源与哈希链（原件路径 + SHA-256 + 画布 / 节点 key）

样张当时没有单独保存 gen.log / download.log，这里不会伪造：校验器对带 .import.json 的尝试
改用 import.json 的来源哈希链作为证据。重复运行是幂等的：目标已存在且与原件一致则跳过，
不一致则报错退出，绝不覆盖任何已有文件。
"""
import datetime
import hashlib
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import raw_utils as R  # noqa: E402

ASSETS = os.path.join(os.path.dirname(R.ROOT), "assets")  # 模块根目录下的 assets/（只读）
LOG = os.path.join(R.WC, "logs", "import.log")

# 资产 id -> 样张文件名主体（assets/raw、assets/prompts、assets/evidence 共用）
SAMPLES = {
    "dock-new-task": "样张01-新建任务",
    "dock-projects": "样张07-项目-叶绿",
    "dock-settings": "样张08-设置-杏粉",
    "dock-workflow": "样张09-工作流-暖黄",
    "tab-chat": "样张10-对话-玫粉",
    "frame_card": "样张05-卡片边框",
    "frame_dialog": "样张11-对话框-多彩",
    "divider": "样张12-分隔线-多彩",
    "accent_blue": "样张06-选中笔触",
}
SAMPLE_CANVAS = "f755417b42534dbb871b3cf2e1a78ba3"  # 样张画布「水彩极简-首批风格样张」（只读，不改）


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _copy_identical(src, dst, log):
    """字节级复制；目标已存在时必须与原件完全一致，否则报错（不覆盖）。"""
    if os.path.exists(dst):
        if sha256(dst) == sha256(src) and os.path.getsize(dst) == os.path.getsize(src):
            log.append(f"SKIP 已存在且一致 {os.path.relpath(dst, R.ROOT)}")
            return "kept"
        raise SystemExit(f"拒绝覆盖：{dst} 与原件 {src} 不一致")
    shutil.copyfile(src, dst)
    shutil.copystat(src, dst)
    log.append(f"COPIED {os.path.relpath(src, os.path.dirname(R.ROOT))} -> {os.path.relpath(dst, R.ROOT)}")
    return "copied"


def _write_json_once(path, obj, log):
    text = json.dumps(obj, ensure_ascii=False, indent=2) + "\n"
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = f.read()
        if json.loads(old) == obj:
            log.append(f"SKIP 已存在且一致 {os.path.relpath(path, R.ROOT)}")
            return "kept"
        raise SystemExit(f"拒绝覆盖：{path} 已存在且内容不同")
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    log.append(f"WROTE {os.path.relpath(path, R.ROOT)}")
    return "written"


def import_one(asset_id, raw_dir=None):
    raw_dir = raw_dir or R.RAW
    sample = SAMPLES[asset_id]
    kind = R.asset_kind(asset_id)
    if kind is None:
        raise SystemExit(f"prompts.sh 里没有这个资产: {asset_id}")
    os.makedirs(raw_dir, exist_ok=True)
    log = []
    name = f"{R.PREFIX}{asset_id}-1"
    base = os.path.join(raw_dir, name)
    src_png = os.path.join(ASSETS, "raw", sample + ".png")
    src_prompt = os.path.join(ASSETS, "prompts", sample + ".txt")
    src_run = os.path.join(ASSETS, "evidence", sample + "-run.json")
    src_dl = os.path.join(ASSETS, "evidence", sample + "-download.txt")
    for p in (src_png, src_prompt, src_run, src_dl):
        if not os.path.isfile(p):
            raise SystemExit(f"缺少样张原件: {p}")

    # 1. 原件副本（字节级，不改样张目录）
    _copy_identical(src_png, base + ".png", log)
    _copy_identical(src_prompt, base + ".prompt.txt", log)
    _copy_identical(src_run, base + ".json", log)
    _copy_identical(src_dl, base + ".download.path", log)

    # 2. 从 run JSON 推导参数与来源链
    recs = [json.loads(line) for line in open(src_run, encoding="utf-8").read().splitlines() if line.strip()]
    params_recs = [r for r in recs if isinstance(r.get("data"), dict) and isinstance(r["data"].get("params"), dict)]
    if not params_recs:
        raise SystemExit(f"{sample}: run JSON 里没有 data.params")
    final = params_recs[-1]
    dp = final["data"]["params"]
    node_name = final["data"].get("name")
    if node_name != sample:
        raise SystemExit(f"{sample}: run JSON 节点名 {node_name!r} 与样张名不一致")
    if final.get("status") != 2:
        raise SystemExit(f"{sample}: run JSON 终态不是 status=2")
    prompt = open(src_prompt, encoding="utf-8").read().rstrip("\n")
    echoed = R.normalize_prompt(dp.get("prompt", ""), {
        "i-AHx9mTuNT6": "参考-水彩猴子", "i-UNbsQCA4Ju": "参考-水彩恐龙",
    })
    if echoed != prompt:
        raise SystemExit(f"{sample}: run JSON 里的提示词与提示词文件不一致")
    # 提示词文件必须与 prompts.sh 序号 1 的输出逐字一致（gen/confirmed/<id>.txt）
    if R.asset_prompt(asset_id, 1) != prompt:
        raise SystemExit(f"{asset_id}: prompts.sh 序号 1 的提示词与样张原件不一致")
    settings = dp.get("settings", {})
    recorded_at = datetime.datetime.fromtimestamp(os.path.getmtime(src_run)).astimezone().isoformat(timespec="seconds")
    node_key = final.get("nodeKey") or recs[0].get("newNodeKey")
    image_list = dp.get("imageList") or []
    params = {
        "assetId": asset_id,
        "kind": kind,
        "attempt": 1,
        "nodeName": node_name,
        "model": dp.get("model"),
        "modelKey": dp.get("modelKey") or "doubao-seedream-5-5",
        "quality": settings.get("quality"),
        "ratio": settings.get("ratio"),
        "background": settings.get("background"),
        "count": dp.get("count"),
        "modeType": dp.get("modeType"),
        "prompt": prompt,
        "references": [{"nodeId": i.get("nodeId"), "label": i.get("label")} for i in image_list],
        "pipeline": "素材/watercolor",
        "imported": True,
        "recordedAt": recorded_at,
    }
    _write_json_once(base + ".params.json", params, log)
    meta = final["data"].get("resourceMeta", {}).get("items", [{}])[0]
    provenance = {
        "imported": True,
        "assetId": asset_id,
        "attempt": 1,
        "sampleName": sample,
        "approvedBy": "用户 2026-12 第二轮审美确认（assets/sheets/第二轮-多彩图标对比.png、第二轮-对话框与线条.png）",
        "sourceCanvas": {"projectUuid": SAMPLE_CANVAS, "name": "水彩极简-首批风格样张", "workspaceId": 22157656},
        "sourceNodeKey": node_key,
        "sourceNodeId": final.get("nodeKey"),
        "sourceTaskId": final.get("taskId"),
        "generatedSize": [meta.get("width"), meta.get("height")],
        "generatedAt": recorded_at,
        "downloadedPath": open(src_dl, encoding="utf-8").read().strip(),
        "copied": [],
        "notAvailable": ["gen.log（样张阶段未单独保存 stderr 日志，以 run JSON 的 status=2 终态为证）",
                         "download.log（样张阶段未单独保存，以 download.path 落盘记录为证）"],
        "copiedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    for suffix, src in ((".png", src_png), (".prompt.txt", src_prompt), (".json", src_run), (".download.path", src_dl)):
        provenance["copied"].append({
            "source": os.path.relpath(src, os.path.dirname(R.ROOT)),
            "target": os.path.relpath(base + suffix, R.ROOT),
            "sha256": sha256(src),
            "bytes": os.path.getsize(src),
        })
    # 目标副本的哈希必须与原件一致
    for item in provenance["copied"]:
        if sha256(os.path.join(R.ROOT, item["target"])) != item["sha256"]:
            raise SystemExit(f"副本哈希与原件不一致: {item['target']}")
    _write_json_once(base + ".import.json", provenance, log)
    return log


def main(argv):
    ids = argv[1:] or list(SAMPLES)
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    stamp = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(f"\n[{stamp}] import_samples {(' '.join(ids))}\n")
        for asset_id in ids:
            if asset_id not in SAMPLES:
                f.write(f"  FAIL {asset_id}: 不是已确认样张\n")
                print(f"  ✗ {asset_id}: 不是已确认样张", file=sys.stderr)
                return 1
            log = import_one(asset_id)
            for line in log:
                f.write(f"  {asset_id}: {line}\n")
                print(f"  {asset_id}: {line}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
