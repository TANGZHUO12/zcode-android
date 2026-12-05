#!/bin/bash
# 对 1440×1440 的模拟器 p26（端口 5556）执行 adb：tools/emu-p26.sh <adb 参数…>
# 必须导出：device.sh 是另一个进程，不导出它收不到，会退回「自动挑一台真机」。
# 2026-12-05 就是这样把要在模拟器上做的实验做到了 Q25 真机上（见 docs/04 当天的记录）。
export ZCODE_DEVICE=emu-p26
exec "$(dirname "$0")/device.sh" "$@"
