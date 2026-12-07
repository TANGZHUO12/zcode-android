#!/bin/bash
# 看 P26 上文件访问护栏的拦截记录（files/logs/file-guard.log）：每拦一次一行（哪个调用、哪个路径、调用栈）。
# 用法：tools/guardlog.sh [行数，默认 60]；记录为空说明装完这一版之后护栏一次都没拦过。
cd "$(dirname "$0")/.." || exit 1
source tools/env.sh >/dev/null 2>&1
tools/device.sh shell "run-as com.tangzhuo.zcode.android tail -n ${1:-60} files/logs/file-guard.log 2>&1"
