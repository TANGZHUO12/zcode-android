#!/bin/bash
# 用 LibTV（Seedream 5.5，透明背景）生成一个涂鸦风图标。在项目的任何位置执行：
#   素材/gen/gen.sh <图标 id> [序号，默认 1]
# 产物：素材/raw/<id>.png（序号大于 1 时是 <id>-<序号>.png），以及节点返回的 JSON（<id>.json）。
# 每个图标默认生成一次；第一次不满意可以自己再生成一次（序号 2）；再要生成必须先问用户。
# 节点名在画布上要唯一，所以是「<id>-<序号>」。
set -euo pipefail
cd "$(dirname "$0")/../.."
. "素材/gen/prompts.sh"
id="${1:?用法: gen.sh <图标 id> [序号]}"
n="${2:-1}"
prompt="$(prompt_of "$id" "$n")"
name="$id-$n"
mkdir -p 素材/raw
echo "[gen] $name"
libtv node create "$name" -t image \
  --prompt "$prompt" \
  --set "model=Seedream 5.5" \
  --set ratio=1:1 \
  --set quality=1.5K \
  --set background=transparent \
  --run > "素材/raw/$name.json"
# 按显示名下载（这个版本的 CLI 按节点 id 下载会报「未找到节点」）。
# 账号是会员就不带社区水印（传 false）；不是会员要传 true，报错信息里会说明该传哪个。
if ! libtv download -n "$name" --watermark false -o 素材/raw 2> "素材/raw/$name.download.log"; then
  cat "素材/raw/$name.download.log"
  libtv download -n "$name" --watermark true -o 素材/raw
fi
echo "[gen] 完成：$name"
