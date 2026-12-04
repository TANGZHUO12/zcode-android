#!/bin/bash
# 对 720×720 的模拟器（虚拟机 zcode-q25，端口 5558，显示参数和 Q25 真机一致）执行 adb。
# 用法和 tools/q25.sh 一样：tools/emu.sh <adb 参数…>。手机没连着、或者不想碰真机的时候用它。
# 启动办法见 docs/03「模拟器」一节。
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
if [ ! -x "$ADB" ]; then ADB=$HOME/Library/Android/sdk/platform-tools/adb; fi
exec "$ADB" -s emulator-5558 "$@"
