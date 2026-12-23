#!/bin/bash
# 建立水彩极简的独立 LibTV 完整素材画布，并把两张风格参考图上传为资源节点。可重复运行（幂等）。
#
#   素材/watercolor/gen/setup-canvas.sh
#
# 产物：
#   素材/watercolor/manifest/canvas.json             画布 UUID、参考节点 key、URL（gen.sh 每次都显式 -p 使用）
#   素材/watercolor/manifest/canvas-create.json      libtv project create 的原始输出
#   素材/watercolor/manifest/canvas-reference-*.json libtv upload 的原始输出
#   素材/watercolor/logs/setup-canvas.log
#
# 约束：
#   - 工作区固定 22157656（水彩极简），由 WATERCOLOR_WORKSPACE_ID 覆盖；
#   - 样张画布「水彩极简-首批风格样张」(f755417b…) 只读：本脚本不写入它，也不在任何目录执行
#     `libtv project use`（模块根目录的 .libtv/project.json 仍指向样张画布，保持不动）；
#   - 参考图只用于借鉴水彩、墨线、配色与留白关系；提示词里明确禁止复制动物 / 角色 / 水印。
set -euo pipefail
cd "$(dirname "$0")/../../.."
. "素材/watercolor/gen/prompts.sh"

WS_ID="${WATERCOLOR_WORKSPACE_ID:-22157656}"
MODULE="$(cd .. && pwd -P)"
MANIFEST="素材/watercolor/manifest"
LOG="素材/watercolor/logs"
CANVAS_JSON="$MANIFEST/canvas.json"
REF_FILES=("references/user/IMG_3729.webp" "references/user/IMG_3726.webp")   # 与 REF_NAMES 一一对应
REF_SHA=("885d992b7d17bf93d2450b448f8b7b7f5b1b78e27018cacc6492fda35a2459c3" "ae0e21d5615aa78a54d2dc65416472d756dddf8715a7806c52c9fe9e741dd87d")
SAMPLE_CANVAS="f755417b42534dbb871b3cf2e1a78ba3"
CANVAS_NAME="水彩极简-完整素材"
CANVAS_DESC="涂鸦zcode 1.7.7 水彩极简：51 个语义图标 + 26 个表面素材的正式生成画布（Seedream 5.5 / 1.5K / transparent）。节点名 watercolor-<id>-<序号>；样张画布不动。"
mkdir -p "$MANIFEST" "$LOG"

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG/setup-canvas.log"; }
PY="${WATERCOLOR_PYTHON:-python3}"

command -v libtv >/dev/null 2>&1 || { echo "[canvas] 找不到 libtv 命令" >&2; exit 1; }
for i in 0 1; do
  f="$MODULE/${REF_FILES[$i]}"
  [ -f "$f" ] || { echo "[canvas] 缺少参考图 $f" >&2; exit 1; }
  got="$(shasum -a 256 "$f" | cut -d' ' -f1)"
  [ "$got" = "${REF_SHA[$i]}" ] || { echo "[canvas] 参考图哈希不符: $f ($got)" >&2; exit 1; }
done

uuid_of_create() {
  "$PY" -c 'import json,sys; d=json.load(open(sys.argv[1], encoding="utf-8")); print(d.get("uuid") or (d.get("projectMeta") or {}).get("uuid") or "")' "$1"
}

# 1. 画布：已有 canvas.json 且仍可访问则复用；只有 canvas-create.json（上次中途失败）则续用同一张，绝不重复新建
uuid=""
if [ -f "$CANVAS_JSON" ]; then
  uuid="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["projectUuid"])' "$CANVAS_JSON")"
  if libtv project "$uuid" > /dev/null 2>&1; then
    log "REUSE-CANVAS $uuid"
  else
    echo "[canvas] canvas.json 里的画布 $uuid 无法访问，拒绝自动新建（请人工确认后删除 canvas.json 再运行）" >&2
    exit 1
  fi
elif [ -e "$MANIFEST/canvas-create.json" ]; then
  uuid="$(uuid_of_create "$MANIFEST/canvas-create.json")"
  if [ -n "$uuid" ] && libtv project "$uuid" > /dev/null 2>&1; then
    log "RESUME-CANVAS $uuid"
  else
    echo "[canvas] canvas-create.json 记录的画布无法访问，请人工核对" >&2
    exit 1
  fi
fi
if [ -z "$uuid" ]; then
  libtv project create "$CANVAS_NAME" -w "$WS_ID" -d "$CANVAS_DESC" > "$MANIFEST/canvas-create.json"
  uuid="$(uuid_of_create "$MANIFEST/canvas-create.json")"
  [ -n "$uuid" ] || { echo "[canvas] 新建画布后拿不到 uuid" >&2; exit 1; }
  log "CREATE-CANVAS $uuid workspace=$WS_ID"
fi

# 绝不等于样张画布
[ "$uuid" != "$SAMPLE_CANVAS" ] || { echo "[canvas] 拒绝：目标画布就是样张画布" >&2; exit 1; }

# 2. 参考节点：按名字在画布上查找，缺哪个就上传哪个
NODE_LIST="$MANIFEST/canvas-nodes.json"
libtv node list -p "$uuid" > "$NODE_LIST"
declare -a REF_KEYS=()
for i in 0 1; do
  name="${REF_NAMES[$i]}"
  key="$("$PY" - "$NODE_LIST" "$name" <<'PYEOF'
import json, sys
nodes = json.load(open(sys.argv[1], encoding="utf-8")).get("nodes", [])
for n in nodes:
    if n.get("name") == sys.argv[2]:
        print(n.get("id") or n.get("nodeKey") or "")
        break
PYEOF
)"
  if [ -z "$key" ]; then
    out="$MANIFEST/canvas-reference-$i.json"
    libtv upload "$name" -f "$MODULE/${REF_FILES[$i]}" -t image -p "$uuid" --x "$((i * 520))" --y 0 > "$out"
    key="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8")).get("nodeKey", ""))' "$out")"
    [ -n "$key" ] || { echo "[canvas] 上传参考图 $name 后拿不到 nodeKey" >&2; exit 1; }
    log "UPLOAD-REFERENCE $name nodeKey=$key file=${REF_FILES[$i]}"
  else
    log "REUSE-REFERENCE $name nodeKey=$key"
  fi
  REF_KEYS+=("$key")
done

# 3. 写 canvas.json（原子替换）
TMP="$(mktemp "${TMPDIR:-/tmp}/watercolor-canvas.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
"$PY" - "$TMP" "$uuid" "$WS_ID" "$CANVAS_NAME" "$SAMPLE_CANVAS" "${REF_NAMES[0]}" "${REF_KEYS[0]}" "${REF_FILES[0]}" "${REF_SHA[0]}" "${REF_NAMES[1]}" "${REF_KEYS[1]}" "${REF_FILES[1]}" "${REF_SHA[1]}" <<'PYEOF'
import datetime, json, sys
(out, uuid, ws, name, sample, n0, k0, f0, s0, n1, k1, f1, s1) = sys.argv[1:14]
doc = {
    "projectUuid": uuid,
    "name": name,
    "workspaceId": int(ws),
    "url": f"https://www.liblib.tv/canvas?spaceId={ws}&projectId={uuid}",
    "model": "Seedream 5.5",
    "quality": "1.5K",
    "background": "transparent",
    "count": 1,
    "nodeNaming": "watercolor-<id>-<序号>",
    "references": [
        {"name": n0, "nodeKey": k0, "file": f0, "sha256": s0},
        {"name": n1, "nodeKey": k1, "file": f1, "sha256": s1},
    ],
    "sampleCanvas": {"projectUuid": sample, "name": "水彩极简-首批风格样张", "readOnly": True},
    "recordedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=2)
    f.write("\n")
PYEOF
mv -f "$TMP" "$CANVAS_JSON"
trap - EXIT
log "WROTE $CANVAS_JSON"
echo "[canvas] $CANVAS_NAME -> $uuid"
echo "[canvas] $(cat "$CANVAS_JSON" | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["url"])')"
