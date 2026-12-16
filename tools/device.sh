#!/bin/bash
# 对设备执行 adb，所有调试脚本都经过它：tools/device.sh <adb 参数…>
# 用哪一台由环境变量 ZCODE_DEVICE 定：
#   p26 / q25 / xiaomi / k100  真机。序列号从环境变量读：ZCODE_SERIAL_P26 / ZCODE_SERIAL_Q25 / ZCODE_SERIAL_XIAOMI / ZCODE_SERIAL_K100
#                       （`adb devices` 里那一列）。不填这几个就只用模拟器。
#                       k100 是 1.6.9 起的 USB 测试机（REDMI K100，Android 17），见 docs/01 的 A138；下面的 auto 不会挑它，要显式指定。
#   emu-q25   模拟器（720×720、232dpi，端口 5558）
#   emu-p26   模拟器（1440×1440、416dpi，端口 5556）
#   emu-portrait  模拟器（1080×2396、450dpi、顶部挖孔、软键盘，端口 5560）：竖屏布局在这上面验
#   emu-16k   16KB 内存页的模拟器（AVD zcode-ps16k，端口 5562）：验证 16KB 页的库能不能加载，见 docs/1.6.5
# 不指定（auto）时：设置过序列号的真机里只连着哪台就用哪台；都没设或都没连，用 P26 的序列号（同样要设）。
# 例：ZCODE_DEVICE=q25 tools/dev-cycle.sh --no-engine
#
# 🔴 auto 是个坑：只要变量没传到，它就会挑一台真机。2026-12-05 出过事——四个包装脚本（p26.sh、q25.sh、emu-p26.sh、
# emu-q25.sh）设了变量却没 export，这里收不到，退回 auto 挑了唯一连着的真机，结果一整轮「模拟器实验」全做到了 Q25 真机上
# （装了可调试的实验包、往 App 私有目录里推了测试文件）。所以：包装脚本必须 export；指定模拟器时下面会先确认对方真是模拟器。
# 改了这一片之后跑 node tools/test-device-wrappers.cjs。
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
if [ ! -x "$ADB" ] && [ -x "$HOME/Library/Android/sdk/platform-tools/adb" ]; then ADB="$HOME/Library/Android/sdk/platform-tools/adb"; fi
# 真机序列号：填自己的（`adb devices` 里那一列）。不填的话 p26 / q25 / xiaomi 会拒绝执行，免得命令落到别的设备上。
P26="${ZCODE_SERIAL_P26:-}"
Q25="${ZCODE_SERIAL_Q25:-}"
XIAOMI="${ZCODE_SERIAL_XIAOMI:-}"
K100="${ZCODE_SERIAL_K100:-}"
# 真机序列号没设置时直接报错（不猜、不落到别的设备上）。
need_serial() {
  [ -n "$2" ] && return 0
  echo "device.sh：要连 $1，但没有设置序列号。先 export ZCODE_SERIAL_$(printf %s "$1" | tr a-z A-Z)=<adb devices 里的序列号>" >&2
  return 1
}
case "${ZCODE_DEVICE:-auto}" in
  p26) need_serial p26 "$P26" || exit 2; serial=$P26 ;;
  q25) need_serial q25 "$Q25" || exit 2; serial=$Q25 ;;
  xiaomi) need_serial xiaomi "$XIAOMI" || exit 2; serial=$XIAOMI ;;
  k100) need_serial k100 "$K100" || exit 2; serial=$K100 ;;
  emu-q25) serial=emulator-5558 ;;
  emu-p26) serial=emulator-5556 ;;
  emu-portrait) serial=emulator-5560 ;;
  emu-16k) serial=emulator-5562 ;;
  auto)
    present=$("$ADB" devices 2>/dev/null | awk '$2 == "device" {print $1}')
    has_p26=no; has_q25=no
    [ -n "$P26" ] && echo "$present" | grep -qx "$P26" && has_p26=yes
    [ -n "$Q25" ] && echo "$present" | grep -qx "$Q25" && has_q25=yes
    if [ "$has_p26" = yes ] && [ "$has_q25" = no ]; then serial=$P26
    elif [ "$has_q25" = yes ] && [ "$has_p26" = no ]; then serial=$Q25
    else serial=$P26; fi ;;
  *) echo "不认识的 ZCODE_DEVICE：$ZCODE_DEVICE（可以是 p26 / q25 / xiaomi / k100 / emu-q25 / emu-p26 / emu-portrait / emu-16k）" >&2; exit 2 ;;
esac
# 什么设备都没定下来（没设序列号、也没有可挑的真机）：直接拒绝，不要让 adb 用「唯一连着的那台」。
if [ -z "${serial:-}" ]; then
  echo "device.sh：没有可用的设备。设 ZCODE_DEVICE + 对应的 ZCODE_SERIAL_*（真机），或者用 emu-*（模拟器）。" >&2
  exit 2
fi
# 指定的是模拟器时，先确认那头真的是模拟器（内核带 qemu 标记），不是或者没连上就拒绝执行，免得命令落到真机上。
case "$serial" in
  emulator-*)
    # 这一句必须 </dev/null：adb shell 会把标准输入整个读走，不挡住的话，后面真正的命令（比如「… tee 文件 < 某个配置」）拿到的是空的输入。
    if [ "$("$ADB" -s "$serial" shell getprop ro.kernel.qemu 2>/dev/null </dev/null | tr -d '\r')" != "1" ]; then
      echo "device.sh：$serial 不是模拟器，或者没连上。拒绝执行，免得命令落到真机上。" >&2
      exit 2
    fi ;;
esac
exec "$ADB" -s "$serial" "$@"
