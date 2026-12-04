#!/bin/bash
# 对 1440×1440 的模拟器 p26（端口 5556）执行 adb：tools/emu-p26.sh <adb 参数…>
ZCODE_DEVICE=emu-p26
exec "$(dirname "$0")/device.sh" "$@"
