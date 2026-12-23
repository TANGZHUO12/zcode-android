#!/bin/bash
# 批量生成水彩极简资产（按 素材/watercolor/gen/prompts.sh 的 ALL_ICONS / ALL_SURFACES 顺序）。
# 由国风 gen-all.sh 复制改造，并修正国风版「有失败仍返回 0」的问题：这里只要有任何失败就返回非 0。
#
#   素材/watercolor/gen/gen-all.sh                      生成所有还没有合格原图的资产（图标 + 表面），序号 1
#   素材/watercolor/gen/gen-all.sh icons                只生成 51 个图标
#   素材/watercolor/gen/gen-all.sh surfaces             只生成 26 个表面素材
#   素材/watercolor/gen/gen-all.sh 2 a b c              只生成指定资产，序号 2（重画）
#   素材/watercolor/gen/gen-all.sh icons 2 dock-market  指定范围 + 序号 + 资产 id
#
# 已经有「序号最大且完整可解码、符合规格」原图的资产跳过；损坏 / 不合格的 PNG 不跳过，交给 gen.sh
# 恢复下载或分配唯一新序号。进度写在 素材/watercolor/logs/batch.log。
# 每个资产内部都是一次同步 `--run`（见 gen.sh），逐个串行，不并发、不后台、不轮询。
# 退出码：全部成功 0；任何失败（包括未知 id）1。
# 独立流水线：不读写 素材/raw、素材/out、DoodleIcons.kt 或 doodle_*。
set -u
cd "$(dirname "$0")/../../.."
. "素材/watercolor/gen/prompts.sh"
RAW="素材/watercolor/raw"
LOG="素材/watercolor/logs"
PY="${WATERCOLOR_PYTHON:-python3}"
HELPER="素材/watercolor/scripts/raw_utils.py"
mkdir -p "$RAW" "$LOG"

scope="all"
if [ "${1:-}" = "icons" ] || [ "${1:-}" = "surfaces" ] || [ "${1:-}" = "all" ]; then
  scope="$1"
  shift
fi
n="1"
if [ $# -gt 0 ]; then
  case "$1" in
    ''|*[!0-9]*) ;;
    *) n="$1"; shift ;;
  esac
fi
if [ $# -gt 0 ]; then
  ids="$*"
else
  case "$scope" in
    icons) ids="$ALL_ICONS" ;;
    surfaces) ids="$ALL_SURFACES" ;;
    *) ids="$ALL_ICONS $ALL_SURFACES" ;;
  esac
fi

# 整个批次只查一次画布节点名，传给每个 gen.sh，避免重复查询。
NODE_TMP=""
cleanup() {
  if [ -n "$NODE_TMP" ]; then rm -f "$NODE_TMP"; fi
}
trap cleanup EXIT
if [ -z "${WATERCOLOR_NODE_LIST_FILE:-}" ] && command -v libtv >/dev/null 2>&1; then
  NODE_TMP="$(mktemp "${TMPDIR:-/tmp}/watercolor-nodes.XXXXXX" 2>/dev/null || true)"
  if [ -n "$NODE_TMP" ]; then
    if libtv node list -p "$("$PY" -c 'import json,sys; print(json.load(open("素材/watercolor/manifest/canvas.json", encoding="utf-8"))["projectUuid"])')" > "$NODE_TMP" 2>/dev/null; then
      export WATERCOLOR_NODE_LIST_FILE="$NODE_TMP"
    else
      rm -f "$NODE_TMP"; NODE_TMP=""
    fi
  fi
fi

ok=0
fail=0
skipped=0
failed_ids=""
stamp() { date '+%H:%M:%S'; }
echo "[$(stamp)] 批量开始 scope=$scope n=$n ids=$(echo $ids | wc -w | tr -d ' ')" >> "$LOG/batch.log"
for id in $ids; do
  if ! subject_of "$id" >/dev/null 2>&1 && ! surface_kind_of "$id" >/dev/null 2>&1; then
    echo "[$(stamp)] 没有这个资产: $id" >> "$LOG/batch.log"
    failed_ids="$failed_ids $id(unknown)"
    fail=$((fail + 1))
    continue
  fi
  if attempt="$("$PY" "$HELPER" has-valid "$RAW" "$id" 2>/dev/null)"; then
    echo "[$(stamp)] 跳过 watercolor-$id-${attempt}（已有完整合格的原图）" >> "$LOG/batch.log"
    skipped=$((skipped + 1))
    continue
  fi
  # 用 bash 显式启动，不依赖 gen.sh 的可执行位（从临时目录复制脚本时也能跑）
  if out="$(bash 素材/watercolor/gen/gen.sh "$id" "$n" 2>&1)"; then
    printf '%s\n' "$out" >> "$LOG/batch.log"
    final="$(printf '%s\n' "$out" | sed -n 's/^\[gen\] RESULT //p' | tail -n 1)"
    if [ -z "$final" ]; then final="watercolor-$id-${n}"; fi
    echo "[$(stamp)] 成功 $final" >> "$LOG/batch.log"
    ok=$((ok + 1))
  else
    printf '%s\n' "$out" >> "$LOG/batch.log"
    final="$(printf '%s\n' "$out" | sed -n 's/^\[gen\] RESULT //p' | tail -n 1)"
    if [ -z "$final" ]; then final="watercolor-$id-${n}"; fi
    echo "[$(stamp)] 失败 $final" >> "$LOG/batch.log"
    failed_ids="$failed_ids $id"
    fail=$((fail + 1))
  fi
done
echo "[$(stamp)] BATCH-DONE scope=$scope ok=$ok skipped=$skipped fail=$fail failed=[$failed_ids ]" >> "$LOG/batch.log"
echo "[gen-all] 成功 ${ok}，跳过 ${skipped}，失败 ${fail} failed=[$failed_ids ]"
if [ "$fail" -gt 0 ]; then
  echo "[gen-all] 有失败，退出码 1；详见 $LOG/batch.log 与 $LOG/gen.log" >&2
  exit 1
fi
exit 0
