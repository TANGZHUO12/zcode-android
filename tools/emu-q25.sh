#!/bin/bash
# 对 720×720、232dpi 的模拟器 zcode-q25（端口 5558，显示参数和 Q25 真机一致）执行 adb：tools/emu-q25.sh <adb 参数…>
ZCODE_DEVICE=emu-q25
exec "$(dirname "$0")/device.sh" "$@"
