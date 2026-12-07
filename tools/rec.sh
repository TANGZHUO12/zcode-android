#!/bin/bash
# 录 P26 的屏，同时执行一段操作；录完把视频拉回本机并抽成帧（每秒 10 帧）。
#   tools/rec.sh <秒> <名字> <要同时执行的 adb shell 命令>
# 视频在 /tmp/zcode-android/名字.mp4，帧在 /tmp/zcode-android/名字/。
source "$(dirname "$0")/env.sh"
P="$ZCODE_ROOT/tools/device.sh"
secs="$1"; name="$2"; shift 2
mkdir -p "/tmp/zcode-android/$name"
"$P" shell "screenrecord --time-limit $secs --bit-rate 8000000 /sdcard/$name.mp4" >/dev/null 2>&1 &
REC=$!
sleep 0.8
"$P" shell "$@"
wait $REC 2>/dev/null
"$P" pull "/sdcard/$name.mp4" "/tmp/zcode-android/$name.mp4" >/dev/null
python3 - "$name" <<'PY'
import subprocess, sys, glob, os
import imageio_ffmpeg
name = sys.argv[1]
out = f"/tmp/zcode-android/{name}"
for f in glob.glob(out + "/*.png"): os.remove(f)
subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", out + ".mp4", "-vf", "fps=10,scale=720:-1", out + "/%04d.png"], check=True)
print(len(glob.glob(out + "/*.png")), "frames ->", out)
PY
