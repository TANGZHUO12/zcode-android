#!/bin/bash
# 批量生成国风简约图标（按 素材/ukiyoe/gen/prompts.sh 的 ALL_ICONS 顺序）。
#   素材/ukiyoe/gen/gen-all.sh                生成所有还没有原图的图标（序号 1）
#   素材/ukiyoe/gen/gen-all.sh 1 a b c        只生成指定图标
# 已经有完整可解码的 素材/ukiyoe/raw/ukiyoe-<id>-<n>.png 的跳过；损坏的 PNG 不跳过，
# 交给 gen.sh 恢复下载或分配唯一新序号。进度写在 素材/ukiyoe/logs/batch.log。
# 独立流水线：不读写 素材/raw、素材/out、DoodleIcons.kt 或 doodle_*。
set -u
cd "$(dirname "$0")/../../.."
. "素材/ukiyoe/gen/prompts.sh"
RAW="素材/ukiyoe/raw"
LOG="素材/ukiyoe/logs"
PY="${UKIYOE_PYTHON:-python3}"
HELPER="素材/ukiyoe/scripts/raw_utils.py"
mkdir -p "$RAW" "$LOG"

# 整个批次只查一次画布节点名，传给每个 gen.sh，避免 51 次重复查询。
NODE_TMP=""
cleanup() {
  if [ -n "$NODE_TMP" ]; then rm -f "$NODE_TMP"; fi
}
trap cleanup EXIT
if [ -z "${UKIYOE_NODE_LIST_FILE:-}" ] && command -v libtv >/dev/null 2>&1; then
  NODE_TMP="$(mktemp "${TMPDIR:-/tmp}/ukiyoe-nodes.XXXXXX" 2>/dev/null || true)"
  if [ -n "$NODE_TMP" ]; then
    if ! libtv node list > "$NODE_TMP" 2>/dev/null; then :; fi
    export UKIYOE_NODE_LIST_FILE="$NODE_TMP"
  fi
fi

n="${1:-1}"
if [ $# -gt 0 ]; then shift; fi
if [ $# -gt 0 ]; then ids="$*"; else ids="$ALL_ICONS"; fi
for id in $ids; do
  # bash 3.2 会把「${n}」后面紧跟的中文当成变量名的一部分，所以写 ${n}。
  if [ -e "$RAW/ukiyoe-$id-${n}.png" ] && "$PY" "$HELPER" check-png "$RAW/ukiyoe-$id-${n}.png" >/dev/null 2>&1; then
    echo "[$(date '+%H:%M:%S')] 跳过 ukiyoe-$id-${n}（已有完整原图）" >> "$LOG/batch.log"
    continue
  fi
  if ! subject_of "$id" >/dev/null 2>&1; then
    echo "[$(date '+%H:%M:%S')] 没有这个图标: $id" >> "$LOG/batch.log"
    continue
  fi
  if out="$(素材/ukiyoe/gen/gen.sh "$id" "$n" 2>&1)"; then
    printf '%s\n' "$out" >> "$LOG/batch.log"
    final="$(printf '%s\n' "$out" | sed -n 's/^\[gen\] RESULT //p' | tail -n 1)"
    if [ -z "$final" ]; then final="ukiyoe-$id-${n}"; fi
    echo "[$(date '+%H:%M:%S')] 成功 $final" >> "$LOG/batch.log"
  else
    printf '%s\n' "$out" >> "$LOG/batch.log"
    final="$(printf '%s\n' "$out" | sed -n 's/^\[gen\] RESULT //p' | tail -n 1)"
    if [ -z "$final" ]; then final="ukiyoe-$id-${n}"; fi
    echo "[$(date '+%H:%M:%S')] 失败 $final" >> "$LOG/batch.log"
  fi
done
echo "[$(date '+%H:%M:%S')] 批量结束" >> "$LOG/batch.log"
