#!/bin/bash
# gradle 构建同一时间只能有一个人跑（项目规矩，见 docs/1.6.8-方案与进度.md 一）。
# 用法：bash tools/gradle-lock.sh :app:testDebugUnitTest --console=plain -q
# 参数原样转给 ./gradlew（在 android/ 目录下跑）。
set -eu
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="${TMPDIR:-/tmp}/zcode-android-gradle.lock"
while ! mkdir "$lock" 2>/dev/null; do
  # 持锁的进程已经不在了（被强杀、机器重启）：锁是陈的，删掉重来。
  pid="$(cat "$lock/pid" 2>/dev/null || true)"
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then rm -rf "$lock"; continue; fi
  sleep 5
done
echo $$ > "$lock/pid"
trap 'rm -rf "$lock"' EXIT
cd "$root/android"
./gradlew "$@"
