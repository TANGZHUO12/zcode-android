#!/bin/bash
# 对 Q25 真机执行 adb 命令：tools/q25.sh <adb 参数…>
# 例：tools/q25.sh shell dumpsys activity top ；tools/q25.sh logcat -d
exec "$HOME/Library/Android/sdk/platform-tools/adb" -s <Q25序列号> "$@"
