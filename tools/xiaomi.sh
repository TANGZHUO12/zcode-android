#!/bin/bash
# 对小米 Redmi Note 17 测试机执行 adb：tools/xiaomi.sh <adb 参数…>（就是 ZCODE_DEVICE=xiaomi 的 device.sh）
# 用户 2026-12-07 指定的竖屏真机测试机（HyperOS 3 / Android 16，1080×2396、450dpi）。认的是序列号，不是型号。
# 必须导出：device.sh 是另一个进程，不导出它收不到，会退回「自动挑一台真机」。
# 2026-12-05 就是这样把要在模拟器上做的实验做到了 Q25 真机上（见 docs/04 当天的记录）。
export ZCODE_DEVICE=xiaomi
exec "$(dirname "$0")/device.sh" "$@"
