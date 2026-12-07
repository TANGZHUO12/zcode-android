#!/bin/bash
# 看引擎日志的末尾（去掉通道注册的噪音）：tools/enginelog.sh [关键字] [最多几行]
source "$(dirname "$0")/env.sh"
P="$ZCODE_ROOT/tools/device.sh"
lines="${2:-60}"
"$P" shell run-as com.tangzhuo.zcode.android tail -n 1500 files/logs/engine.log | grep -v 'rpc:register' | grep -E "${1:-.}" | tail -"$lines"
