#!/bin/bash
# 截 P26 的屏并拉回本机：tools/shot.sh [名字]（默认 shot，存到 /tmp/zcode-android/名字.png）
source "$(dirname "$0")/env.sh"
P="$ZCODE_ROOT/tools/device.sh"
name="${1:-shot}"
mkdir -p /tmp/zcode-android
"$P" shell screencap -p "/sdcard/$name.png" >/dev/null && "$P" pull "/sdcard/$name.png" "/tmp/zcode-android/$name.png" >/dev/null && echo "/tmp/zcode-android/$name.png"
