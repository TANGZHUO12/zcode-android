#!/bin/bash
# 截 P26 的屏并拉回本机：tools/shot.sh [名字]（默认 shot，存到 /tmp/zcode-q25/名字.png）
source "$(dirname "$0")/env.sh"
P="$ZCODE_Q25_ROOT/tools/q25.sh"
name="${1:-shot}"
mkdir -p /tmp/zcode-q25
"$P" shell screencap -p "/sdcard/$name.png" >/dev/null && "$P" pull "/sdcard/$name.png" "/tmp/zcode-q25/$name.png" >/dev/null && echo "/tmp/zcode-q25/$name.png"
