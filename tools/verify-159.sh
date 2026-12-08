#!/bin/bash
# 1.5.9 的真机自测（设备：小米测试机；只读+自己操作，不碰用户数据）。
# 用法：tools/verify-159.sh [包名后缀]   需要先装好新包。
set -u
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
SERIAL="${ZCODE_SERIAL_XIAOMI:?先设 ZCODE_SERIAL_XIAOMI（adb devices 里的序列号）}"
PKG="com.tangzhuo.zcode.android"
say() { printf '\n== %s ==\n' "$1"; }

say "装的版本"
$ADB -s "$SERIAL" shell "dumpsys package $PKG | grep -E 'versionName|versionCode|lastUpdateTime'" </dev/null | tr -d '\r'

say "进程（三个：界面、引擎、Python）"
$ADB -s "$SERIAL" shell "ps -A | grep $PKG" </dev/null | tr -d '\r'

say "引擎就绪 + Go 工具链接线（引擎日志里的这几行）"
$ADB -s "$SERIAL" logcat -d -s zcode-p26:engine:I </dev/null 2>/dev/null | grep -E "go tools|project tools|go toolchain|builtin skills|native guard" | tail -8 | cut -c1-220

say "Python 的 numpy / pandas 能不能导入（看引擎日志里 python-mcp 的启动，再等模型调一次）"
$ADB -s "$SERIAL" logcat -d -s zcode-python:I </dev/null 2>/dev/null | tail -6 | cut -c1-220

say "护栏：files/go 现在是只许读"
$ADB -s "$SERIAL" logcat -d -s zcode-p26:agent:I </dev/null 2>/dev/null | grep -E "files/go|allowedTools|permission" | tail -5 | cut -c1-200

say "界面：文件标签下的三个面板"
$ADB -s "$SERIAL" shell "dumpsys activity activities | grep -m2 $PKG" </dev/null | tr -d '\r' | cut -c1-160

say "崩溃记录（有新崩溃会列在这）"
$ADB -s "$SERIAL" shell "dumpsys dropbox" </dev/null 2>&1 | grep -E "data_app_(crash|native_crash)" | tail -3

cat <<'TXT'

需要手动/用模型跑一遍的（在这台手机上，由 App 自己完成）：
 1. 设置 → 项目管理：每个项目一行（依赖 + 工具缓存），点「重新扫描」有变化。
 2. 项目页 → 文件 → 查看：点一个 .docx / .pdf / .xlsx / .pptx，应该能画出来，不是「打不开」。
 3. 对话里让模型生成一个 docx（用 documents 技能），应该出现产物卡片：查看 / 分享 / 存到下载文件夹。
 4. 让模型跑一个 Go 任务（go build 交叉编译 + go-test），看是否通过。
 5. 工具那一行应该显示中文（运行命令 / 读取文件）+ 一句简介，不是英文工具名和原始命令。
TXT
