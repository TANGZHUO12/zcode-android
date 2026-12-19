#!/bin/bash
# 用官方客户端代码调用 P26 上的 ZCode 服务端（调试 / 查数据用）。
#   tools/zcall.sh <服务属性名> <方法名> ['[参数 JSON 数组]']
# 自动做端口转发并从手机读取访问令牌；需要 App 的引擎正在运行。
source "$(dirname "$0")/env.sh"
P="$ZCODE_ROOT/tools/device.sh"
"$P" forward tcp:42626 tcp:42626 >/dev/null
export ZCODE_P26_TOKEN
ZCODE_P26_TOKEN=$("$P" shell run-as com.tangzhuo.zcode.android cat files/run/private/access-token | tr -d '\r\n')
cd "$ZCODE_ROOT/upstream/ZCode"
exec pnpm exec tsx ../../tools/zcall.mts "$@"
