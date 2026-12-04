#!/bin/bash
# 对 P26 真机执行 adb：tools/p26.sh <adb 参数…>（就是 ZCODE_DEVICE=p26 的 device.sh）
ZCODE_DEVICE=p26
exec "$(dirname "$0")/device.sh" "$@"
