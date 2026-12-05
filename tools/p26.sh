#!/bin/bash
# 对 P26 真机执行 adb：tools/p26.sh <adb 参数…>（就是 ZCODE_DEVICE=p26 的 device.sh）
# 必须导出：device.sh 是另一个进程，不导出它收不到，会退回「自动挑一台真机」。
# 2026-12-05 就是这样把要在模拟器上做的实验做到了 Q25 真机上（见 docs/04 当天的记录）。
export ZCODE_DEVICE=p26
exec "$(dirname "$0")/device.sh" "$@"
