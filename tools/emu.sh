#!/bin/bash
# 对 1440×1440 的模拟器（虚拟机 p26，端口 5556）执行 adb。用法和 tools/p26.sh 一样：tools/emu.sh <adb 参数…>
# 手机没连着的时候用它（用户 2026-12-05 让拉一台来试）。启动办法见 docs/03「模拟器」一节。
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
if [ ! -x "$ADB" ]; then ADB=$HOME/Library/Android/sdk/platform-tools/adb; fi
exec "$ADB" -s emulator-5556 "$@"
