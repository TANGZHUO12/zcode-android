#!/bin/bash
# 对 Q25 真机执行 adb：tools/q25.sh <adb 参数…>（就是 ZCODE_DEVICE=q25 的 device.sh）
ZCODE_DEVICE=q25
exec "$(dirname "$0")/device.sh" "$@"
