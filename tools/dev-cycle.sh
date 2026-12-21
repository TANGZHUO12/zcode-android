#!/bin/bash
# 开发循环（只在开发时用，产出的是调试包；日志在 /tmp/zcode-android/，不和别的副本共用）：
#   重新打包引擎（不重新构建 ZCode）→ 编调试 APK → 装到 P26 → 启动 → 等引擎就绪并打印结果
# 用法：tools/dev-cycle.sh            全流程
#       tools/dev-cycle.sh --no-engine 跳过引擎打包（只改了安卓代码时）
#       tools/dev-cycle.sh --no-install 只编译，不装机
set -u
source "$(dirname "$0")/env.sh"
cd "$ZCODE_ROOT"
# 自带的 esbuild 程序：对不上就不出包（见 tools/fetch-esbuild.mjs）。
node tools/fetch-esbuild.mjs --check || exit 1
# 内置 YQ 程序：文件、哈希和 ELF 检查对不上就不出包（见 tools/build-yq.py）。
python3 -I tools/build-yq.py --check || exit 1
if [ "${1:-}" != "--no-engine" ] && [ "${1:-}" != "--no-install" ]; then
  node engine/build-engine.mjs --skip-build > engine/logs/build-engine.log 2>&1 || { tail -20 engine/logs/build-engine.log; exit 1; }
fi
cd android
./gradlew :app:assembleDebug --console=plain > /tmp/zcode-android/gradle.log 2>&1 || {
  grep -E '^e: |What went wrong|error:' -A3 /tmp/zcode-android/gradle.log | head -40; exit 1; }
ls -la app/build/outputs/apk/debug/app-debug.apk | awk '{print "APK:", $5, "bytes"}'
[ "${1:-}" = "--no-install" ] && exit 0
P=../tools/device.sh
# 只连着一台真机时自动用它；两台都连着时默认 P26，要装到 Q25 就 ZCODE_DEVICE=q25
$P install -r app/build/outputs/apk/debug/app-debug.apk 2>&1 | tail -1
$P shell am force-stop com.tangzhuo.zcode.android
$P logcat -c
# 包名是 com.tangzhuo.zcode.android，类的全名还是 com.tangzhuo.zcode.ui.MainActivity（命名空间没变），所以要写全。
$P shell am start -n com.tangzhuo.zcode.android/com.tangzhuo.zcode.ui.MainActivity > /dev/null
for i in $(seq 1 40); do
  if $P shell run-as com.tangzhuo.zcode.android cat files/run/private/engine-status.json 2>/dev/null | grep -q '"port"'; then
    echo "引擎就绪，用时约 $((i*2)) 秒"; break
  fi
  if $P logcat -d 2>/dev/null | grep -qE 'node exited with'; then echo "引擎已退出"; break; fi
  sleep 2
done
$P logcat -d -v brief 2>/dev/null | grep -E 'EngineService|EngineController|zcode-p26:engine|FATAL|AndroidRuntime' | tail -12
echo "--- engine.log 末尾 ---"
$P shell run-as com.tangzhuo.zcode.android tail -n 15 files/logs/engine.log 2>&1
