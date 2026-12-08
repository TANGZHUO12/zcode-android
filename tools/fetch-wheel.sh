#!/bin/bash
# 分段并发下载 Chaquopy 仓库里的安卓 wheel（numpy、pandas 这类带原生扩展的包，PyPI 和国内镜像上都没有安卓版）。
#
#   tools/fetch-wheel.sh <仓库里的路径> <输出文件> [段数]
#   例：tools/fetch-wheel.sh numpy/numpy-1.26.2-0-cp312-cp312-android_21_arm64_v8a.whl \
#         android/app/wheels/numpy-1.26.2-0-cp312-cp312-android_21_arm64_v8a.whl
#
# 为什么要分段：那台仓库（chaquo.com）单连接只有约 10KB/s，而且经常中途断流（pip 自己重试会反复退步）；
# 但它支持 Range 请求，分段并发能线性加速（16 段大约快 10 倍）。下完会核对总大小和 zip 完整性。
# 这些 wheel 装在 app/wheels/ 里，build.gradle.kts 用 install("wheels/…") 从本地装。
set -u
url="$1"
out="$2"
segments="${3:-16}"
len=$(curl -sI --max-time 60 "$url" | tr -d '\r' | awk 'tolower($1)=="content-length:" {print $2}')
[ -n "$len" ] || { echo "拿不到大小：$url" >&2; exit 1; }
echo "目标 $((len / 1048576)) MB，分 $segments 段：$(basename "$out")"
chunk=$(( (len + segments - 1) / segments ))
rm -f "$out".part* 2>/dev/null
pids=""
for i in $(seq 0 $((segments - 1))); do
  start=$((i * chunk))
  end=$((start + chunk - 1))
  [ "$end" -ge "$len" ] && end=$((len - 1))
  want=$((end - start + 1))
  # 段号补零，拼接时才是按顺序的（不然 part10 会排在 part2 前面）。
  part="$out.part$(printf %03d "$i")"
  (
    for attempt in 1 2 3 4 5 6; do
      curl -s --max-time 600 -r "$start-$end" -o "$part" "$url" 2>/dev/null || true
      size=$(stat -f %z "$part" 2>/dev/null || echo 0)
      [ "$size" = "$want" ] && exit 0
      sleep 1
    done
    exit 1
  ) &
  pids="$pids $!"
done
ok=1
for pid in $pids; do wait "$pid" || ok=0; done
[ "$ok" = 1 ] || { echo "有一段没下全，重跑一次" >&2; exit 1; }
cat "$out".part* > "$out"
rm -f "$out".part*
size=$(stat -f %z "$out" 2>/dev/null || echo 0)
[ "$size" = "$len" ] || { echo "总大小不对：$size != $len" >&2; exit 1; }
python3 -I -c '
import sys, zipfile
try:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        bad = archive.testzip()
        print("完整：%d 个文件%s" % (len(archive.infolist()), "，损坏：" + bad if bad else ""))
except Exception as error:
    print("zip 有问题：%s" % error, file=sys.stderr)
    sys.exit(1)
' "$out"
