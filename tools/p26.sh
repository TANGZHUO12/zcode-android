#!/bin/bash
# 对 P26 真机执行 adb 命令：tools/p26.sh <adb 参数…>
# 例：tools/p26.sh shell dumpsys activity top ；tools/p26.sh logcat -d
exec "$HOME/Library/Android/sdk/platform-tools/adb" -s <P26序列号> "$@"
