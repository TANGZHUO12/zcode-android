#!/bin/bash
# 用 LibTV（Seedream 5.5，1.5K，透明背景，count=1）生成一个水彩极简资产（图标或表面素材）。
# 由国风管线 gen.sh 复制改造。独立水彩流水线，绝不写入 素材/raw、素材/out。
# 在项目的任何位置执行：
#   素材/watercolor/gen/gen.sh <资产 id> [序号，默认 1]
#     资产 id：51 个图标 id（如 dock-market）或 26 个表面 id（如 frame_menu_dark），见 gen/prompts.sh
# 产物（raw/ 目录名 = watercolor-<id>-<n>）：
#   素材/watercolor/raw/watercolor-<id>-<n>.png           原始透明底图
#   素材/watercolor/raw/watercolor-<id>-<n>.json          LibTV node --run 的完整 JSON 输出（NDJSON）
#   素材/watercolor/raw/watercolor-<id>-<n>.prompt.txt    完整 prompt
#   素材/watercolor/raw/watercolor-<id>-<n>.params.json   完整生成参数与元数据
#   素材/watercolor/raw/watercolor-<id>-<n>.gen.log       node create 的 stderr 日志
#   素材/watercolor/raw/watercolor-<id>-<n>.download.log  下载日志
#   素材/watercolor/raw/watercolor-<id>-<n>.download.path 下载落盘路径
# 节点名在画布上要唯一：watercolor-<id>-<n>。画布固定为 manifest/canvas.json 里的独立素材画布，
# 每条 libtv 命令都显式带 -p，不依赖任何目录绑定，也永远不碰样张画布。
#
# 每次 `--run` 都是同步阻塞到终态：不包 timeout、不后台化、不自行轮询、不提前 kill。
# 两张风格参考节点通过 --left 连到新节点，并显式 modeType=image2image（CLI 要求有图片入边时必须是图生图模式），
# 提示词用 {{Node "参考-…"}} 引用（与已确认样张一致）。
#
# 可恢复重试：
#   - 已有完整可解码、符合规格的原图 -> 跳过（损坏/不合格的 PNG 不跳过）；
#   - 已有成功 JSON（status=2）但缺 PNG -> 复用该节点恢复下载，不新建节点、不覆盖 prompt/raw/日志；
#   - 同名节点已有失败 JSON / 残留文件 / 画布已有同名节点 / 原图损坏 -> 不覆盖旧记录，
#     自动分配唯一的新序号（同时避开本地文件和画布节点名）重新生成。
set -euo pipefail
cd "$(dirname "$0")/../../.."
. "素材/watercolor/gen/prompts.sh"
id="${1:?用法: watercolor/gen/gen.sh <资产 id> [序号]}"
n="${2:-1}"
case "$n" in
  ''|*[!0-9]*)
    echo "[gen] 序号必须是正整数: $n" >&2
    exit 2
    ;;
esac
if [ "$n" -lt 1 ]; then
  echo "[gen] 序号必须是正整数: $n" >&2
  exit 2
fi

kind=""
if subject_of "$id" >/dev/null 2>&1 && icon_name_of "$id" >/dev/null 2>&1; then
  kind="icon"
elif surface_kind_of "$id" >/dev/null 2>&1; then
  kind="surface"
else
  echo "没有这个资产（既不是图标也不是表面素材）: $id" >&2
  exit 1
fi
req_n="$n"
RAW="素材/watercolor/raw"
LOG="素材/watercolor/logs"
PY="${WATERCOLOR_PYTHON:-python3}"
HELPER="素材/watercolor/scripts/raw_utils.py"
CANVAS_JSON="素材/watercolor/manifest/canvas.json"
mkdir -p "$RAW" "$LOG"

[ -f "$CANVAS_JSON" ] || { echo "[gen] 缺少 $CANVAS_JSON，先运行 素材/watercolor/gen/setup-canvas.sh" >&2; exit 1; }
PROJECT="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["projectUuid"])' "$CANVAS_JSON")"
SAMPLE_CANVAS="f755417b42534dbb871b3cf2e1a78ba3"
[ -n "$PROJECT" ] || { echo "[gen] canvas.json 没有 projectUuid" >&2; exit 1; }
[ "$PROJECT" != "$SAMPLE_CANVAS" ] || { echo "[gen] 拒绝在样张画布上生成" >&2; exit 1; }
ref_keys() {
  # 每行一个 nodeKey，末尾带换行，保证 bash 3.2 的 read 能读到最后一行
  "$PY" -c 'import json,sys; d=json.load(open(sys.argv[1], encoding="utf-8")); print("".join(r["nodeKey"] + "\n" for r in d["references"]))' "$CANVAS_JSON"
}
REF_KEYS=()
while IFS= read -r k; do
  [ -n "$k" ] && REF_KEYS+=("$k")
done < <(ref_keys)
[ "${#REF_KEYS[@]}" -eq 2 ] || { echo "[gen] canvas.json 里应有 2 个参考节点" >&2; exit 1; }
REF_ARGS=(--left "${REF_KEYS[0]}" --left "${REF_KEYS[1]}")

ratio="1:1"
check_spec="icon"
prompt_fn="prompt_of"
if [ "$kind" = "surface" ]; then
  ratio="$(surface_ratio_of "$id")"
  check_spec="surface:$id"
  prompt_fn="surface_prompt_of"
fi

# 画布落点：图标一行 7 个，表面接在下面；重试的序号向右下错开。只是为了让画布可读。
pos_of() {
  local idx i=0 col row base_y
  idx="-1"
  for a in $ALL_ICONS; do
    if [ "$a" = "$id" ]; then idx="$i"; break; fi
    i=$((i + 1))
  done
  if [ "$idx" -ge 0 ]; then
    col=$((idx % 7)); row=$((idx / 7))
  else
    i=0
    for a in $ALL_SURFACES; do
      if [ "$a" = "$id" ]; then idx="$i"; break; fi
      i=$((i + 1))
    done
    col=$((idx % 7)); row=$((idx / 7 + 8))
  fi
  base_y=$((row * 420 + (n - 1) * 120))
  printf '%s %s' $((620 + col * 420 + (n - 1) * 210)) "$base_y"
}
NODE_TMP=""
cleanup() {
  if [ -n "$NODE_TMP" ]; then rm -f "$NODE_TMP"; fi
}
trap cleanup EXIT

ts() { date '+%Y-%m-%d %H:%M:%S'; }
log_gen() { printf '[%s] %s\n' "$(ts)" "$*" >> "$LOG/gen.log"; }

has_any_artifact() {
  local num="$1" base ext
  base="$RAW/watercolor-$id-$num"
  for ext in png json prompt.txt params.json gen.log download.log download.path import.json; do
    if [ -e "$base.$ext" ]; then return 0; fi
  done
  return 1
}

names_loaded=0
NODE_LIST_FILE="${WATERCOLOR_NODE_LIST_FILE:-}"
ensure_nodes_loaded() {
  if [ "$names_loaded" -eq 1 ]; then return 0; fi
  names_loaded=1
  if [ -z "$NODE_LIST_FILE" ] && command -v libtv >/dev/null 2>&1; then
    NODE_TMP="$(mktemp "${TMPDIR:-/tmp}/watercolor-nodes.XXXXXX" 2>/dev/null || true)"
    if [ -n "$NODE_TMP" ]; then
      if ! libtv node list -p "$PROJECT" > "$NODE_TMP" 2>> "$LOG/gen.log"; then :; fi
      NODE_LIST_FILE="$NODE_TMP"
    fi
  fi
}

node_taken() {
  ensure_nodes_loaded
  if [ -n "$NODE_LIST_FILE" ] && [ -s "$NODE_LIST_FILE" ]; then
    if "$PY" "$HELPER" node-name-present "$NODE_LIST_FILE" "$1" >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

check_png() {
  "$PY" "$HELPER" check-png "$1" "$check_spec" 2>&1
}

write_params() {
  local asset_id="$1" attempt="$2" name="$3" prompt="$4" out="$5"
  "$PY" - "$asset_id" "$attempt" "$name" "$prompt" "$out" "$kind" "$ratio" "$PROJECT" "${REF_KEYS[0]}" "${REF_KEYS[1]}" "${REF_NAMES[0]}" "${REF_NAMES[1]}" <<'PY'
import datetime
import json
import sys

(asset_id, n, name, prompt, out, kind, ratio, project, k0, k1, n0, n1) = sys.argv[1:13]
params = {
    "assetId": asset_id,
    "kind": kind,
    "attempt": int(n),
    "nodeName": name,
    "projectUuid": project,
    "model": "Seedream 5.5",
    "quality": "1.5K",
    "ratio": ratio,
    "background": "transparent",
    "count": 1,
    "modeType": "image2image",
    "references": [{"nodeId": k0, "label": n0}, {"nodeId": k1, "label": n1}],
    "prompt": prompt,
    "pipeline": "素材/watercolor",
    "imported": False,
    "recordedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(params, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
}

download_attempt() {
  local name="$1" mode="$2"
  local base="$RAW/$name" png="$RAW/$name.png" msg
  if [ "$mode" = "recover" ]; then
    printf '\n[%s] RECOVER-DOWNLOAD %s watermark=false\n' "$(ts)" "$name" >> "$base.download.log"
    if ! libtv download -n "$name" -p "$PROJECT" --watermark false -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
      log_gen "DOWNLOAD-FALSE-FAILED $name, retry watermark=true"
      printf '[%s] DOWNLOAD-FALSE-FAILED, retry watermark=true\n' "$(ts)" >> "$base.download.log"
      printf '\n[%s] RECOVER-DOWNLOAD %s watermark=true\n' "$(ts)" "$name" >> "$base.download.log"
      if ! libtv download -n "$name" -p "$PROJECT" --watermark true -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
        log_gen "FAIL-DOWNLOAD $name"
        printf '[gen] 下载失败：%s（已有文件均未改动，可稍后重跑恢复）\n' "$name" >&2
        cat "$base.download.log" >&2
        return 1
      fi
    fi
  else
    if ! libtv download -n "$name" -p "$PROJECT" --watermark false -o "$RAW" > "$base.download.path" 2> "$base.download.log"; then
      # 非会员账号：与现有涂鸦 / 国风流水线一致，改为带社区水印下载并保留日志，避免静默失败。
      log_gen "DOWNLOAD-FALSE-FAILED $name, retry watermark=true"
      cat "$base.download.log" >&2
      printf '\n[%s] retry watermark=true\n' "$(ts)" >> "$base.download.log"
      if ! libtv download -n "$name" -p "$PROJECT" --watermark true -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
        log_gen "FAIL-DOWNLOAD $name"
        printf '[gen] 下载失败：%s\n' "$name" >&2
        cat "$base.download.log" >&2
        return 1
      fi
    fi
  fi

  if [ ! -s "$png" ]; then
    log_gen "FAIL-NO-PNG $name"
    printf '[gen] 下载后没有找到 %s\n' "$png" >&2
    return 1
  fi
  if msg="$(check_png "$png")"; then
    log_gen "OK $name"
    printf '[gen] 完成：%s -> %s\n' "$name" "$png"
    printf '[gen] RESULT %s\n' "$name"
    return 0
  fi
  log_gen "FAIL-INVALID-PNG $name: $msg"
  printf '[gen] 下载得到的 PNG 无法完整解码或不符合规格：%s\n' "$msg" >&2
  return 1
}

name="watercolor-$id-$n"
png="$RAW/$name.png"
need_new=0
reason=""

if [ -e "$png" ]; then
  if msg="$(check_png "$png")"; then
    log_gen "SKIP-COMPLETE $name"
    echo "[gen] 跳过 ${name}（已有完整原图）"
    echo "[gen] RESULT $name"
    exit 0
  fi
  need_new=1
  reason="已有原图损坏或不合格：$msg"
  log_gen "CORRUPT-PNG $name: $msg"
  echo "[gen] $name 已有 PNG 损坏或不合格（${msg}），不跳过，改用新序号" >&2
fi

if [ "$need_new" -eq 0 ] && [ -e "$RAW/$name.json" ]; then
  if msg="$("$PY" "$HELPER" check-json "$RAW/$name.json" "$name" 2>&1)"; then
    if [ -s "$RAW/$name.prompt.txt" ] && [ -s "$RAW/$name.params.json" ]; then
      log_gen "RECOVER $name"
      echo "[gen] 恢复下载 ${name}（复用已有成功节点的 JSON，不新建节点、不覆盖已有记录）"
      if download_attempt "$name" recover; then
        exit 0
      fi
      exit 1
    fi
    need_new=1
    reason="已有成功 JSON 但缺少 prompt/params"
  else
    need_new=1
    reason="已有 JSON 不可恢复：$msg"
  fi
  if [ "$need_new" -eq 1 ]; then
    log_gen "JSON-UNUSABLE $name: $reason"
    echo "[gen] $name 的已有 JSON 不能复用（${reason}），不覆盖，改用新序号" >&2
  fi
fi

if [ "$need_new" -eq 0 ] && has_any_artifact "$n"; then
  need_new=1
  reason="已有同序号残留文件"
  log_gen "RESIDUAL-FILES $name"
  echo "[gen] $name 已有同序号残留文件，不覆盖，改用新序号" >&2
fi

if [ "$need_new" -eq 1 ]; then
  m="$("$PY" "$HELPER" next-attempt "$RAW" "$id" "$n")"
  while has_any_artifact "$m" || node_taken "watercolor-$id-$m"; do
    m=$((m + 1))
  done
  n="$m"
  name="watercolor-$id-$n"
  png="$RAW/$name.png"
  log_gen "ALLOCATE-NEW $id requested=$req_n new=$n reason=$reason"
  echo "[gen] 分配新序号 ${name}（请求序号 ${req_n}，原因：${reason}）"
else
  ensure_nodes_loaded
  if node_taken "$name"; then
    m="$("$PY" "$HELPER" next-attempt "$RAW" "$id" "$n")"
    while has_any_artifact "$m" || node_taken "watercolor-$id-$m"; do
      m=$((m + 1))
    done
    n="$m"
    name="watercolor-$id-$n"
    png="$RAW/$name.png"
    log_gen "ALLOCATE-NEW $id requested=$req_n new=$n reason=canvas-name-taken"
    echo "[gen] 画布上已有同名节点，改用唯一新序号 $name" >&2
  fi
fi

if has_any_artifact "$n"; then
  echo "[gen] 内部错误：目标序号 $name 的文件已存在，拒绝覆盖" >&2
  exit 1
fi
# 落点按最终序号计算（重试向右下错开），必须在序号分配完成之后再取
read -r POS_X POS_Y <<< "$(pos_of)"

prompt="$("$prompt_fn" "$id" "$n")"
printf '%s\n' "$prompt" > "$RAW/$name.prompt.txt"
write_params "$id" "$n" "$name" "$prompt" "$RAW/$name.params.json"

log_gen "START $name kind=$kind ratio=$ratio project=$PROJECT"
echo "[gen] $name"
# --run 同步阻塞到终态；不要包 timeout、不要后台化、不要自行轮询（见 libtv-cli skill 的 node.md）。
# --x/--y 必须写在 create 之前。
if ! libtv node --x "$POS_X" --y "$POS_Y" create "$name" -t image -p "$PROJECT" \
  --prompt "$prompt" \
  "${REF_ARGS[@]}" \
  --set "model=Seedream 5.5" \
  --set modeType=image2image \
  --set ratio="$ratio" \
  --set quality=1.5K \
  --set background=transparent \
  --set count=1 \
  --run > "$RAW/$name.json" 2> "$RAW/$name.gen.log"; then
  log_gen "FAIL-GEN $name"
  cat "$RAW/$name.gen.log" >&2
  exit 1
fi

if ! msg="$("$PY" "$HELPER" check-json "$RAW/$name.json" "$name" 2>&1)"; then
  log_gen "FAIL-JSON $name: $msg"
  echo "[gen] LibTV 返回的 JSON 不是成功终态（${msg}），不下载" >&2
  exit 1
fi

if download_attempt "$name" fresh; then
  exit 0
fi
exit 1
