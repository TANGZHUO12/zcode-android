#!/bin/bash
# 批量生成还没生成的图标（按 prompts.sh 里的 ALL_ICONS 顺序，一个接一个）。
#   素材/gen/gen-all.sh            生成所有还没有产物的图标（序号 1）
#   素材/gen/gen-all.sh 2 a b c    给指定的图标再生成一次（序号 2，只能自己决定这一次）
# 已经有素材/raw/<id>-<n>.png 的跳过。进度写在 素材/raw/batch.log。
set -u
cd "$(dirname "$0")/../.."
. "素材/gen/prompts.sh"
mkdir -p 素材/raw
n="${1:-1}"
# macOS 自带的 bash 3.2 在 set -u 下，没有位置参数时读 $* 会报「unbound variable」，所以先数个数再取。
if [ $# -gt 0 ]; then shift; fi
if [ $# -gt 0 ]; then ids="$*"; else ids="$ALL_ICONS"; fi
for id in $ids; do
  # bash 3.2 会把「$n」后面紧跟的中文当成变量名的一部分，所以这里必须写 ${n}。
  if [ -s "素材/raw/$id-$n.png" ]; then echo "跳过 ${id}-${n}（已有）" >> 素材/raw/batch.log; continue; fi
  if ! subject_of "$id" >/dev/null 2>&1; then echo "没有这个图标: $id" >> 素材/raw/batch.log; continue; fi
  if 素材/gen/gen.sh "$id" "$n" >> "素材/raw/batch.log" 2>&1; then
    echo "[$(date +%H:%M:%S)] 成功 $id-$n" >> 素材/raw/batch.log
  else
    echo "[$(date +%H:%M:%S)] 失败 $id-$n" >> 素材/raw/batch.log
  fi
done
echo "[$(date +%H:%M:%S)] 批量结束" >> 素材/raw/batch.log
