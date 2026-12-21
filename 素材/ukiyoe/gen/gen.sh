#!/bin/bash
# 用 LibTV（Seedream 5.5，透明背景）生成一个国风简约图标。独立流水线，绝不写入 素材/raw 或 素材/out。
# 在项目的任何位置执行：
#   素材/ukiyoe/gen/gen.sh <图标 id> [序号，默认 1]
# 产物：
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.png           原始透明底图
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.json          LibTV node --run 的完整 JSON 输出（NDJSON）
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.prompt.txt    完整 prompt
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.params.json   完整生成参数与元数据
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.gen.log       node create 的 stderr 日志
#   素材/ukiyoe/raw/ukiyoe-<id>-<n>.download.log  下载日志
# 节点名在画布上要唯一，所以加 ukiyoe- 前缀，避免与现有涂鸦节点撞名。
#
# 可恢复重试：
#   - 已有完整可解码原图 -> 跳过（损坏/不合格的 PNG 不跳过）；
#   - 已有成功 JSON（status=2）但缺 PNG -> 复用该节点恢复下载，不新建节点、不覆盖 prompt/raw/日志；
#   - 同名节点已有失败 JSON / 残留文件 / 画布已有同名节点 / 原图损坏 -> 不覆盖旧记录，
#     自动分配唯一的新序号（同时避开本地文件和画布节点名）重新生成。
set -euo pipefail
cd "$(dirname "$0")/../../.."
. "素材/ukiyoe/gen/prompts.sh"
id="${1:?用法: ukiyoe/gen/gen.sh <图标 id> [序号]}"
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
if ! subject_of "$id" >/dev/null 2>&1; then
  echo "没有这个图标: $id" >&2
  exit 1
fi
req_n="$n"
RAW="素材/ukiyoe/raw"
LOG="素材/ukiyoe/logs"
PY="${UKIYOE_PYTHON:-python3}"
HELPER="素材/ukiyoe/scripts/raw_utils.py"
mkdir -p "$RAW" "$LOG"

NODE_TMP=""
cleanup() {
  if [ -n "$NODE_TMP" ]; then rm -f "$NODE_TMP"; fi
}
trap cleanup EXIT

ts() { date '+%Y-%m-%d %H:%M:%S'; }
log_gen() { printf '[%s] %s\n' "$(ts)" "$*" >> "$LOG/gen.log"; }

has_any_artifact() {
  local num="$1" base ext
  base="$RAW/ukiyoe-$id-$num"
  for ext in png json prompt.txt params.json gen.log download.log download.path; do
    if [ -e "$base.$ext" ]; then return 0; fi
  done
  return 1
}

names_loaded=0
NODE_LIST_FILE="${UKIYOE_NODE_LIST_FILE:-}"
ensure_nodes_loaded() {
  if [ "$names_loaded" -eq 1 ]; then return 0; fi
  names_loaded=1
  if [ -z "$NODE_LIST_FILE" ] && command -v libtv >/dev/null 2>&1; then
    NODE_TMP="$(mktemp "${TMPDIR:-/tmp}/ukiyoe-nodes.XXXXXX" 2>/dev/null || true)"
    if [ -n "$NODE_TMP" ]; then
      if ! libtv node list > "$NODE_TMP" 2>/dev/null; then :; fi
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

write_params() {
  local icon_id="$1" attempt="$2" name="$3" prompt="$4" out="$5"
  "$PY" - "$icon_id" "$attempt" "$name" "$prompt" "$out" <<'PY'
import datetime
import json
import sys

icon_id, n, name, prompt, out = sys.argv[1:6]
params = {
    "iconId": icon_id,
    "attempt": int(n),
    "nodeName": name,
    "model": "Seedream 5.5",
    "quality": "1.5K",
    "ratio": "1:1",
    "background": "transparent",
    "count": 1,
    "modeType": "text2image",
    "prompt": prompt,
    "pipeline": "素材/ukiyoe",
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
    if ! libtv download -n "$name" --watermark false -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
      log_gen "DOWNLOAD-FALSE-FAILED $name, retry watermark=true"
      printf '[%s] DOWNLOAD-FALSE-FAILED, retry watermark=true\n' "$(ts)" >> "$base.download.log"
      printf '\n[%s] RECOVER-DOWNLOAD %s watermark=true\n' "$(ts)" "$name" >> "$base.download.log"
      if ! libtv download -n "$name" --watermark true -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
        log_gen "FAIL-DOWNLOAD $name"
        printf '[gen] 下载失败：%s（已有文件均未改动，可稍后重跑恢复）\n' "$name" >&2
        cat "$base.download.log" >&2
        return 1
      fi
    fi
  else
    if ! libtv download -n "$name" --watermark false -o "$RAW" > "$base.download.path" 2> "$base.download.log"; then
      # 非会员账号：与现有涂鸦流水线一致，改为带社区水印下载并保留日志，避免静默失败。
      log_gen "DOWNLOAD-FALSE-FAILED $name, retry watermark=true"
      cat "$base.download.log" >&2
      printf '\n[%s] retry watermark=true\n' "$(ts)" >> "$base.download.log"
      if ! libtv download -n "$name" --watermark true -o "$RAW" >> "$base.download.path" 2>> "$base.download.log"; then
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
  if msg="$("$PY" "$HELPER" check-png "$png" 2>&1)"; then
    log_gen "OK $name"
    printf '[gen] 完成：%s -> %s\n' "$name" "$png"
    printf '[gen] RESULT %s\n' "$name"
    return 0
  fi
  log_gen "FAIL-INVALID-PNG $name: $msg"
  printf '[gen] 下载得到的 PNG 无法完整解码或不符合规格：%s\n' "$msg" >&2
  return 1
}

name="ukiyoe-$id-$n"
png="$RAW/$name.png"
need_new=0
reason=""

if [ -e "$png" ]; then
  if msg="$("$PY" "$HELPER" check-png "$png" 2>&1)"; then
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
  while has_any_artifact "$m" || node_taken "ukiyoe-$id-$m"; do
    m=$((m + 1))
  done
  n="$m"
  name="ukiyoe-$id-$n"
  png="$RAW/$name.png"
  log_gen "ALLOCATE-NEW $id requested=$req_n new=$n reason=$reason"
  echo "[gen] 分配新序号 ${name}（请求序号 ${req_n}，原因：${reason}）"
else
  ensure_nodes_loaded
  if node_taken "$name"; then
    m="$("$PY" "$HELPER" next-attempt "$RAW" "$id" "$n")"
    while has_any_artifact "$m" || node_taken "ukiyoe-$id-$m"; do
      m=$((m + 1))
    done
    n="$m"
    name="ukiyoe-$id-$n"
    png="$RAW/$name.png"
    log_gen "ALLOCATE-NEW $id requested=$req_n new=$n reason=canvas-name-taken"
    echo "[gen] 画布上已有同名节点，改用唯一新序号 $name" >&2
  fi
fi

if has_any_artifact "$n"; then
  echo "[gen] 内部错误：目标序号 $name 的文件已存在，拒绝覆盖" >&2
  exit 1
fi

prompt="$(prompt_of "$id" "$n")"
printf '%s\n' "$prompt" > "$RAW/$name.prompt.txt"
write_params "$id" "$n" "$name" "$prompt" "$RAW/$name.params.json"

mkdir -p "$LOG"
log_gen "START $name"
echo "[gen] $name"
# --run 同步阻塞到终态；不要包 timeout、不要后台化（见 libtv-cli skill 的 node.md）。
if ! libtv node create "$name" -t image \
  --prompt "$prompt" \
  --set "model=Seedream 5.5" \
  --set ratio=1:1 \
  --set quality=1.5K \
  --set background=transparent \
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
