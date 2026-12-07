#!/bin/bash
# 看 App 界面进程的日志（去掉堆栈）：tools/applog.sh [标签或关键字，多个用竖线] [最多几行]
source "$(dirname "$0")/env.sh"
P="$ZCODE_ROOT/tools/device.sh"
pid=$("$P" shell pidof com.tangzhuo.zcode.android | tr -d '\r')
lines="${2:-200}"
"$P" logcat -d -v time --pid="$pid" | grep -E "${1:-AppStore|ConversationSession|TopicFeed|ZCodeConnection|AttachmentUploader|AttachmentScope|ComposerCatalog|SessionsIndex|AndroidRuntime|EngineController|EngineService}" \
  | grep -v -E "\\):[[:space:]]*(at |Caused|kotlinx|android\\.|java\\.)" \
  | tail -"$lines"
