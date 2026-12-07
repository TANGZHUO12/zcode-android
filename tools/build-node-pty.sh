#!/bin/bash
# 编 node-pty 的原生模块（pty.node），给终端开伪终端用（1.5.8）。
#
#   源码：upstream/ZCode/node_modules/node-pty/src/unix/pty.cc（上游带的 node-pty 1.1.0，MIT）
#   产物：engine/node-pty/android-arm64/pty.node（引擎打包时放进 node_modules/node-pty/prebuilds/android-arm64/）
#
#   tools/build-node-pty.sh            编
#   tools/build-node-pty.sh --check    只核对：产物和源码、头文件的指纹对得上
#
# 和官方编译配置的三处不同（binding.gyp 是给桌面系统的）：
#   - 不链 -lutil：安卓没有这个库，openpty / forkpty 在 libc 里；
#   - 显式依赖 libnode.so：App 的 Node 是被界面进程加载进来的，不在全局符号域里，插件不写上依赖就找不到 napi_* 的符号
#     （开发说明里的「关卡 1」；内置 Python 的原生模块也是这么做的）；
#   - C++ 运行库静态链进来、加载段按 16KB 对齐（安卓 15 起有的手机是 16KB 页）。
# Node 的头文件用开发机上那一份 Node 24.14（tools/node-v24.14.0-darwin-arm64/include/node），和引擎的版本一致。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ndk="${ZCODE_NDK:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/ndk/27.2.12479018}"
compiler="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang++"
source_file="$root/upstream/ZCode/node_modules/node-pty/src/unix/pty.cc"
headers="$root/tools/node-v24.14.0-darwin-arm64/include/node"
addon_api="$root/upstream/ZCode/node_modules/node-addon-api"
out_dir="$root/engine/node-pty/android-arm64"
out="$out_dir/pty.node"
stamp_file="$root/engine/node-pty/android-arm64.fp"
source tools/env.sh >/dev/null 2>&1 || true
if [ ! -x "$compiler" ]; then echo "找不到 NDK 的编译器：$compiler（可以用 ZCODE_NDK 指定别的版本）" >&2; exit 1; fi
# 指纹：源码、两个头文件目录里的所有 .h、libnode.so 的版本。
fingerprint() {
  { cat "$source_file"; find "$headers" "$addon_api" -name '*.h' -type f | LC_ALL=C sort | xargs cat; } | shasum -a 256 | cut -c1-16
}
fp=$(fingerprint)
if [ "${1:-}" = "--check" ]; then
  # 用 -o 截出「名字: 指纹」再取第二段：指纹前面一个字节是不是可打印的，每次编出来不一定，不能锚定行首。
  got=$(strings -a "$out" 2>/dev/null | grep -o 'zc-node-pty-fp: [0-9a-f]*' | head -1 | cut -d' ' -f2)
  [ -n "$got" ] && [ "$got" = "$fp" ] || { echo "pty.node 和源码 / 头文件对不上（指纹 ${got} 应为 ${fp}）：跑一次 tools/build-node-pty.sh" >&2; exit 1; }
  echo "ok：pty.node 和源码、头文件对得上"
  exit 0
fi
mkdir -p "$out_dir"
# 指纹编进二进制里（--check 靠它）：放到一个不会被优化掉的全局数组里。
printf '%s\n' "__attribute__((used)) const char zc_node_pty_fp[] = \"zc-node-pty-fp: $fp\";" > /tmp/zc-node-pty-fp.cc
# 把本机路径从二进制里抹掉：编译器和 assert 会把源文件路径写进 .comment / __FILE__ 里，
# 默认是开发机的绝对路径（/Users/<用户名>/…），随仓库发出去就暴露了目录结构。三样映射都加上。
"$compiler" -shared -fPIC -O2 -Wall -std=c++17 -D_FORTIFY_SOURCE=2 -static-libstdc++ \
  -ffile-prefix-map="$HOME=/build" -fdebug-prefix-map="$HOME=/build" -fmacro-prefix-map="$HOME=/build" \
  -Wl,-z,max-page-size=16384 -Wl,--build-id=none -Wl,--exclude-libs,ALL \
  -I"$headers" -I"$addon_api" -L"$root/android/prebuilts/jniLibs/arm64-v8a" -lnode \
  "$source_file" /tmp/zc-node-pty-fp.cc -o "$out"
rm -f /tmp/zc-node-pty-fp.cc
printf '%s\n' "$fp" > "$stamp_file"
ls -la "$out" | awk '{print $5, $9}'
echo "完成。"
