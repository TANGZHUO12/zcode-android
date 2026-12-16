#!/bin/bash
# 对 REDMI K100 测试机执行 adb：tools/k100.sh <adb 参数…>（就是 ZCODE_DEVICE=k100 的 device.sh）
# 用户 2026-12-16 指定的真机测试机（Android 17，USB 调试，16 GB 内存，4 KB 内存页）。认的是序列号，不是型号。
# 序列号从环境变量 ZCODE_SERIAL_K100 读；device.sh 的「自动挑一台」不会挑它，要用就写这个名字。
# 必须导出：device.sh 是另一个进程，不导出它收不到，会退回「自动挑一台真机」。
export ZCODE_DEVICE=k100
exec "$(dirname "$0")/device.sh" "$@"
