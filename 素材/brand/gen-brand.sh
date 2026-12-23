#!/bin/bash
# 用 LibTV（Seedream 5.5，透明背景）生成「涂鸦打工人」品牌源图。
# 用法（在仓库根目录或任意位置执行）：
#   素材/brand/gen-brand.sh [序号，默认 1] [图标 id ...]
# 产物（全部放在本脚本所在目录，不碰 素材/gen、素材/launcher、素材/ukiyoe 的既有素材）：
#   素材/brand/raw/<id>-<n>.png          LibTV 下载的原始透明底 PNG
#   素材/brand/raw/<id>-<n>.json         libtv node create --run 返回的完整节点/任务 JSON（含 nodeId、params、prompt）
#   素材/brand/raw/<id>-<n>.download.log 下载日志
#   素材/brand/manifest/sources.json     汇总每个源图的画布、节点、模型参数、提示词、原始文件 SHA-256
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
BRAND_DIR="素材/brand"
RAW_DIR="$BRAND_DIR/raw"
mkdir -p "$RAW_DIR" "$BRAND_DIR/manifest"
. "$BRAND_DIR/prompts.sh"

# 独立画布 UUID：优先读 manifest/canvas.json，也可用 LIBTV_BRAND_PROJECT 覆盖。
CANVAS="${LIBTV_BRAND_PROJECT:-}"
if [ -z "$CANVAS" ] && [ -s "$BRAND_DIR/manifest/canvas.json" ]; then
  CANVAS="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["projectMeta"]["uuid"])' "$BRAND_DIR/manifest/canvas.json")"
fi
if [ -z "$CANVAS" ]; then echo "找不到品牌画布 UUID（设 LIBTV_BRAND_PROJECT）" >&2; exit 1; fi

n="${1:-1}"
if [ $# -gt 0 ]; then shift; fi
if [ $# -gt 0 ]; then ids="$*"; else ids="brand-mark brand-doodle brand-watercolor"; fi

for id in $ids; do
  if ! brand_subject_of "$id" >/dev/null 2>&1; then echo "未知品牌资产 id: $id" >&2; exit 1; fi
  name="$id-$n"
  prompt="$(brand_prompt_of "$id" "$n")"
  watermark="false"
  if [ -s "$RAW_DIR/$name.png" ] && [ -s "$RAW_DIR/$name.json" ]; then
    echo "[gen-brand] 已有 ${name}，跳过生成只更新清单"
  else
    printf '%s\n' "$prompt" > "$RAW_DIR/$name.prompt.txt"
    echo "[gen-brand] 生成 ${name}（画布 ${CANVAS}）"
    libtv node create "$name" -t image -p "$CANVAS" \
      --prompt "$prompt" \
      --set "model=Seedream 5.5" \
      --set ratio=1:1 \
      --set quality=2K \
      --set background=transparent \
      --run > "$RAW_DIR/$name.json"
    if ! libtv download -p "$CANVAS" -n "$name" --watermark false -o "$RAW_DIR" 2> "$RAW_DIR/$name.download.log"; then
      cat "$RAW_DIR/$name.download.log" >&2
      watermark="true"
      libtv download -p "$CANVAS" -n "$name" --watermark true -o "$RAW_DIR" 2>> "$RAW_DIR/$name.download.log"
    fi
  fi
  # download 直存单文件时文件名可能是节点名.png；统一核对并落定为 $RAW_DIR/$name.png。
  python3 - "$RAW_DIR" "$name" <<'PY'
import os, sys, glob, shutil, hashlib
raw_dir, name = sys.argv[1], sys.argv[2]
target = os.path.join(raw_dir, name + ".png")
if not os.path.isfile(target):
    candidates = sorted(glob.glob(os.path.join(raw_dir, name + "*.png")), key=os.path.getmtime, reverse=True)
    candidates = [c for c in candidates if not c.endswith(".tmp")] or sorted(glob.glob(os.path.join(raw_dir, "*.png")), key=os.path.getmtime, reverse=True)[:1]
    if not candidates:
        raise SystemExit("下载后找不到 PNG: " + name)
    if os.path.abspath(candidates[0]) != os.path.abspath(target):
        shutil.copyfile(candidates[0], target)
data = open(target, "rb").read()
assert data[:8] == b"\x89PNG\r\n\x1a\n", target + " 不是 PNG"
print(name, "bytes=", len(data), "sha256=", hashlib.sha256(data).hexdigest())
PY
  # 汇总/更新 sources.json
  python3 - "$ROOT" "$BRAND_DIR" "$CANVAS" "$id" "$name" "$n" "$watermark" <<'PY'
import json, os, sys, hashlib, struct
root, brand_dir, canvas, asset_id, name, n, watermark = sys.argv[1:8]
raw_dir = os.path.join(brand_dir, "raw")
png_path = os.path.join(raw_dir, name + ".png")
json_path = os.path.join(raw_dir, name + ".json")
ndjson = [json.loads(l) for l in open(json_path, encoding="utf-8") if l.strip()]
node_json = ndjson[-1]
with open(png_path, "rb") as f:
    head = f.read(24)
w, h = struct.unpack(">II", head[16:24])
sha = hashlib.sha256(open(png_path, "rb").read()).hexdigest()
manifest_path = os.path.join(brand_dir, "manifest", "sources.json")
manifest = json.load(open(manifest_path)) if os.path.isfile(manifest_path) else {
    "generator": "libtv CLI (text-to-image only; no local reference images uploaded)",
    "model": "Seedream 5.5",
    "modelKey": "doubao-seedream-5-5",
    "canvasUuid": canvas,
    "parameters": {"model": "Seedream 5.5", "ratio": "1:1", "quality": "2K", "background": "transparent"},
    "sources": {},
}
manifest["sources"][name] = {
    "assetId": asset_id,
    "attempt": int(n),
    "nodeName": name,
    "nodeKey": node_json.get("nodeKey"),
    "taskId": node_json.get("taskId"),
    "taskStatus": node_json.get("status"),
    "resultUrls": node_json.get("data", {}).get("url"),
    "canvasUuid": canvas,
    "params": {"model": "Seedream 5.5", "ratio": "1:1", "quality": "2K", "background": "transparent"},
    "watermarkParam": watermark == "true",
    "prompt": (node_json.get("data", {}).get("params", {}) or {}).get("prompt") or open(os.path.join(raw_dir, name + ".prompt.txt"), encoding="utf-8").read().strip(),
    "rawPng": os.path.relpath(png_path, root),
    "rawJson": os.path.relpath(json_path, root),
    "width": w,
    "height": h,
    "bytes": os.path.getsize(png_path),
    "sha256": sha,
}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
  echo "[gen-brand] 完成 ${name}"
done
