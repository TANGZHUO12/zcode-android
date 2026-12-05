#!/bin/bash
# 对 720×720、232dpi 的模拟器 zcode-q25（端口 5558，显示参数和 Q25 真机一致）执行 adb：tools/emu-q25.sh <adb 参数…>
# 必须导出：device.sh 是另一个进程，不导出它收不到，会退回「自动挑一台真机」。
# 2026-12-05 就是这样把要在模拟器上做的实验做到了 Q25 真机上（见 docs/04 当天的记录）。
export ZCODE_DEVICE=emu-q25
exec "$(dirname "$0")/device.sh" "$@"
