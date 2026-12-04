#!/bin/bash
# 截 P26 的屏并拉回本机：tools/shot.sh [名字]（默认 shot，存到 /tmp/zcode-p26/名字.png）
source "$(dirname "$0")/env.sh"
P="$ZCODE_P26_ROOT/tools/p26.sh"
name="${1:-shot}"
mkdir -p /tmp/zcode-p26
"$P" shell screencap -p "/sdcard/$name.png" >/dev/null && "$P" pull "/sdcard/$name.png" "/tmp/zcode-p26/$name.png" >/dev/null && echo "/tmp/zcode-p26/$name.png"
