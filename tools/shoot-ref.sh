#!/bin/bash
# 在 Q25 尺寸的模拟器（emu-q25）上给各个页面截参考图。不碰真机。
#   tools/shoot-ref.sh shot <名字>      截一张，存成 /tmp/zcode-android/shots/<名字>.png
#   tools/shoot-ref.sh tap <x> <y> [秒] 点一下，等一会儿
# 模拟器底下有一条 70px 的虚拟按键栏（真机 Q25 没有）：App 的窗口是 720×650，截图裁到 650 行。
ZCODE_DEVICE=emu-q25
E="$(dirname "$0")/device.sh"
OUT=/tmp/zcode-android/shots
mkdir -p "$OUT"
shot() {
  "$E" shell screencap -p /sdcard/ref.png >/dev/null && "$E" pull /sdcard/ref.png "$OUT/$1.raw.png" >/dev/null
  python3 -c "
import sys
from PIL import Image
im = Image.open(sys.argv[1])
im.crop((0, 0, im.width, min(im.height, 650))).save(sys.argv[2])
print(sys.argv[2])
" "$OUT/$1.raw.png" "$OUT/$1.png"
  rm -f "$OUT/$1.raw.png"
}
tap() { "$E" shell input tap "$1" "$2"; sleep "${3:-2}"; }
"$@"
