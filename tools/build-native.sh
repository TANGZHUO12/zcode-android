#!/bin/bash
# 编我们自己写的十六个原生程序（源码在 tools/native/）→ android/prebuilts/jniLibs/arm64-v8a/
#
#   libzcguard.so   原生护栏（LD_PRELOAD 进模型的命令、终端、编出来的 C 程序）
#   libzcrun.so     启动器（zc-run）：加载编成共享库的 C 程序、调它的 main
#   libzccc.so      cc / gcc / tcc 的垫片
#   libzcar.so      ar / ranlib
#   libzcjava.so    项目 JDK 的启动器：dlopen JDK 的 lib/libjli.so，调 JLI_Launch（java/javac/jar/keytool/jshell）
#   libzcpython.so  Python 的启动器：执行时带着 LD_PRELOAD 的护栏，再打开 libpython（1.6.4 起；
#                   原来那个「在 :python 进程里 dlopen 护栏」的预加载器不管用，已退役）
#   libzcgitremote.so git 的远端助手 / 自带脚本的启动器（安卓不让直接执行 #! 脚本，见 gitremote.c 文件头）
#   libzccli.so     CLI 的启动器（1.6.6）：把「官方 Linux 版（glibc）」的命令行工具经 glibc 加载器跑起来
#   libzctool.so    CLI 工具的统一入口（1.7.4）：zc-tool run … 自己凑齐环境再 execv 启动器（见 zctool.c）
#                   （不能叫 libzcld.so：那是 GCC 工具链里的 ld）
#   libzcguard31.so glibc 版的护栏（1.6.6）：同一份 guard.c 用 Debian 11 的头文件编，跑在 glibc 2.31 的工具里
#   libzcshim.so    glibc 版的垫片（1.6.6）：SIGSYS、路径重定向、DNS（见 glibc-shim.c）
#   libzcgdbfs.so   GDB 专用文件/目标沙箱（1.7.x）：只预载进引擎托管的 GDB 子进程（见 gdb-sandbox.c）
#   libzcwrap.so    稳定 GCC/g++ 入口（1.7.6，见 zcode-gcc-wrapper.c）：读 files/gcc/current 与 nativeLibraryDir 的驱动
#   libzcodebuildenv.so 并行/内存预算入口（1.7.6，见 zcode-build-env.c）：复用 mem-budget.h 的 45% PSS 预算，输出 0/1/2
#   libzcprojectenv.so  项目依赖目录助手（1.7.6，见 zcode-project-env.c）：准备/校验项目的 cmake/{fetchcontent,cpm}
#   libzcninjawrap.so   稳定 Ninja 入口（1.7.6，见 zcode-ninja-wrapper.c）：预算注入/透传，真 Ninja 仍是 libzcninja.so
#
#   tools/build-native.sh            编
#   tools/build-native.sh --check    只核对：编出来的和源码对得上（每个二进制里记着源码的指纹）
#
# 需要 NDK（默认用 ANDROID_HOME/ndk/27.2.12479018，可以用 ZCODE_NDK 指定）。编出来的东西提交进仓库，
# 平时出包不用重编；改了 tools/native/ 下的源码才跑这个。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ndk="${ZCODE_NDK:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/ndk/27.2.12479018}"
compiler="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang"
out="$root/android/prebuilts/jniLibs/arm64-v8a"
src="$root/tools/native"
# 每个二进制是哪几份源码算出来的指纹（它的 .c 和它包含的共用头文件一起算）。编（stamp）和 --check 共用这一张表。
sources_of() {
  case "$1" in
    zcguard) SOURCES=("$src/guard.c" "$src/cli-policy.h" "$src/next-symbol.h") ;;
    zcrun) SOURCES=("$src/guard.c" "$src/run.c" "$src/cli-policy.h" "$src/next-symbol.h") ;;
    zccc) SOURCES=("$src/cc.c") ;;
    zcar) SOURCES=("$src/ar.c") ;;
    zcjava) SOURCES=("$src/java.c" "$src/mem-budget.h") ;;
    zcpython) SOURCES=("$src/python-launcher.c") ;;
    zcgitremote) SOURCES=("$src/gitremote.c") ;;
    zccli) SOURCES=("$src/ldlaunch.c" "$src/cli-policy.h" "$src/mem-budget.h") ;;
    zctool) SOURCES=("$src/zctool.c" "$src/cli-policy.h") ;;
    zcguard31) SOURCES=("$src/guard.c" "$src/cli-policy.h" "$src/next-symbol.h") ;;
    zcshim) SOURCES=("$src/glibc-shim.c" "$src/next-symbol.h" "$src/path-redirect.h") ;;
    zcgdbfs) SOURCES=("$src/gdb-sandbox.c" "$src/gdb-sandbox-policy.h") ;;
    zcwrap) SOURCES=("$src/zcode-gcc-wrapper.c") ;;
    zcenv) SOURCES=("$src/zcode-build-env.c" "$src/mem-budget.h") ;;
    zcprojenv) SOURCES=("$src/zcode-project-env.c" "$src/cli-policy.h") ;;
    zcninjawrap) SOURCES=("$src/zcode-ninja-wrapper.c") ;;
    *) echo "sources_of：没有 $1" >&2; return 1 ;;
  esac
}
fingerprint() { cat "${SOURCES[@]}" | shasum -a 256 | cut -c1-16; }

if [ "${1:-}" = "--check" ]; then
  # 1.6.8 之前这里只比 .fp 文件和二进制里嵌的指纹串，不重算源码的哈希：改了 .c / .h 忘了重编，.fp 和二进制还是
  # 旧值对旧值，照样报 ok（交接文档写「--check 会拦」，实际不会）。现在把源码现在的指纹也算一遍，三样都要一致。
  # 只用 shasum 和 strings，不需要 NDK。
  bad=0
  for name in zcguard zcrun zccc zcar zcjava zcpython zcgitremote zccli zctool zcguard31 zcshim zcgdbfs zcwrap zcenv zcprojenv zcninjawrap; do
    sources_of "$name"
    now=$(fingerprint)
    recorded=$(cat "$src/$name.fp" 2>/dev/null || echo missing)
    binary="$out/lib$name.so"
    # 少数源码短名和正式库名不同，不能拿短名盲拼二进制路径。
    if [ "$name" = zcenv ]; then binary="$out/libzcodebuildenv.so"; fi
    if [ "$name" = zcprojenv ]; then binary="$out/libzcprojectenv.so"; fi
    got=$(strings -a "$binary" 2>/dev/null | grep -m1 -o 'zc-native-fp: [0-9a-f]*' | cut -d' ' -f2 || true)
    if [ -z "$got" ]; then
      echo "$(basename "$binary") 里没有源码指纹（没编过？）：跑一次 tools/build-native.sh" >&2; bad=1
    elif [ "$got" != "$recorded" ]; then
      echo "$(basename "$binary")（${got}）和 ${name}.fp（${recorded}）对不上：跑一次 tools/build-native.sh" >&2; bad=1
    elif [ "$now" != "$got" ]; then
      echo "$(basename "$binary") 是用旧源码编的：源码改了没重编（源码现在 ${now}，二进制里 ${got}）。跑一次 tools/build-native.sh" >&2; bad=1
    fi
  done
  [ "$bad" = 0 ] || exit 1
  echo "ok：十六个原生程序都和源码对得上"
  exit 0
fi
if [ ! -x "$compiler" ]; then echo "找不到 NDK 的编译器：$compiler（可以用 ZCODE_NDK 指定别的版本）" >&2; exit 1; fi
mkdir -p "$out" "$src"
# 每个二进制里记一份它源码的指纹（来源见上面的 sources_of），--check 靠它。
flags=(-O2 -Wall -Wextra -std=gnu11 -fPIC -fvisibility=hidden -Wl,-z,max-page-size=16384 -Wl,--build-id=none)
stamp() {  # $1 = 名字：把源码指纹记到 <名字>.fp，并把它作为字符串宏传给编译器
  local name="$1" fp
  sources_of "$name"
  fp=$(fingerprint)
  printf '%s\n' "$fp" > "$src/$name.fp"
  printf '%s' "-DZC_SOURCE_FP=\"$fp\""
}
# 1. 原生护栏（共享库，LD_PRELOAD 用）
"$compiler" "${flags[@]}" "$(stamp zcguard)" -shared "$src/guard.c" -o "$out/libzcguard.so" -ldl
# 2. 启动器（可执行文件；护栏编在它里面，门口的包装要导出给加载进来的程序用）
"$compiler" "${flags[@]}" "$(stamp zcrun)" -fPIE -pie -Wl,--export-dynamic "$src/guard.c" "$src/run.c" -o "$out/libzcrun.so" -ldl
# 3. cc 垫片、ar（可执行文件）
"$compiler" "${flags[@]}" "$(stamp zccc)" -fPIE -pie "$src/cc.c" -o "$out/libzccc.so"
"$compiler" "${flags[@]}" "$(stamp zcar)" -fPIE -pie "$src/ar.c" -o "$out/libzcar.so"
# 4. 项目 JDK 的启动器（可执行文件；只 dlopen JDK 的 libjli.so，自己不链 JDK 的任何东西）
"$compiler" "${flags[@]}" "$(stamp zcjava)" -fPIE -pie "$src/java.c" -o "$out/libzcjava.so" -ldl
# 5. Python 的启动器（运行时不链接 libpython，dlopen 安装库目录里的那份再调 Py_BytesMain）。
#    1.6.4 起 Python 由 App 自己执行（带 LD_PRELOAD 的护栏），不再在 :python 进程里用 JNI 起解释器。
"$compiler" "${flags[@]}" "$(stamp zcpython)" -fPIE -pie "$src/python-launcher.c" -o "$out/libzcpython.so" -ldl
# 6. git 的远端助手 / 自带脚本的启动器（安卓不让 exec #!，所以这些名字必须是 ELF）
"$compiler" "${flags[@]}" "$(stamp zcgitremote)" -fPIE -pie "$src/gitremote.c" -o "$out/libzcgitremote.so"
# 7. CLI 的启动器（可执行文件；把 glibc 程序交给 glibc 2.31 的加载器，见 ldlaunch.c）
"$compiler" "${flags[@]}" "$(stamp zccli)" -fPIE -pie "$src/ldlaunch.c" -o "$out/libzccli.so"
# 8. CLI 工具的统一入口（可执行文件；zc-tool run … 自己凑环境再 execv 启动器，见 zctool.c）
"$compiler" "${flags[@]}" "$(stamp zctool)" -fPIE -pie "$src/zctool.c" -o "$out/libzctool.so"
# 9. glibc 版的两层：护栏和垫片（1.6.6）。它们加载进 glibc 2.31 的程序里，用 Debian 11 的头文件、-nostdlib 编成共享库，
#    符号留给运行时的 glibc 提供（所以没有 NEEDED）。头文件：python3 -I tools/fetch-glibc.py --dev 解出来。
GLIBC_INC="${ZCODE_GLIBC_INCLUDE:-$HOME/.zcode-android/deps-cache/debian11-glibc/include}"
if [ ! -d "$GLIBC_INC" ]; then
  echo "找不到 glibc 的头文件：$GLIBC_INC（先跑 python3 -I tools/fetch-glibc.py --dev）" >&2
  exit 1
fi
glibc_flags=(-O2 -Wall -Wextra -std=gnu11 -fPIC -fvisibility=hidden -fno-stack-protector -nostdlib -shared
  -Wl,--allow-shlib-undefined -target aarch64-linux-gnu -isystem "$GLIBC_INC" -isystem "$GLIBC_INC/aarch64-linux-gnu"
  # glibc 的头文件把参数标成 nonnull，我们的判空是防御性的，这两类警告没有意义。
  -Wno-pointer-bool-conversion -Wno-ignored-attributes)
"$compiler" "${glibc_flags[@]}" "$(stamp zcguard31)" -DZC_GLIBC "$src/guard.c" -o "$out/libzcguard31.so"
# __NO_INLINE__：Debian 11 的头文件在 -O2 下把 stat / lstat / fstatat 写成 extern inline（调 __xstat 那套）；
# 不关掉的话我们在垫片里定义的包装会跟着头文件变成隐藏的局部符号、导不出去（-fvisibility=hidden），PHP 的 stat 就走不到重定向。
"$compiler" "${glibc_flags[@]}" -D__NO_INLINE__ "$(stamp zcshim)" "$src/glibc-shim.c" -o "$out/libzcshim.so"
# 10. GDB 专用文件/目标沙箱（1.7.x）：只由引擎托管的 GDB 子进程预载；不编进 guard.c 那三个库。
"$compiler" "${flags[@]}" "$(stamp zcgdbfs)" -shared "$src/gdb-sandbox.c" -o "$out/libzcgdbfs.so" -ldl
# 11. CMake 工具链的自写原生入口（1.7.6）：稳定编译器 wrapper、并行预算、项目依赖目录助手、Ninja wrapper。
"$compiler" "${flags[@]}" "$(stamp zcwrap)" -fPIE -pie "$src/zcode-gcc-wrapper.c" -o "$out/libzcwrap.so"
"$compiler" "${flags[@]}" "$(stamp zcenv)" -fPIE -pie "$src/zcode-build-env.c" -o "$out/libzcodebuildenv.so"
"$compiler" "${flags[@]}" "$(stamp zcprojenv)" -fPIE -pie "$src/zcode-project-env.c" -o "$out/libzcprojectenv.so"
"$compiler" "${flags[@]}" "$(stamp zcninjawrap)" -fPIE -pie "$src/zcode-ninja-wrapper.c" -o "$out/libzcninjawrap.so"
chmod 755 "$out"/libzcguard.so "$out"/libzcrun.so "$out"/libzccc.so "$out"/libzcar.so "$out"/libzcjava.so "$out"/libzcpython.so "$out"/libzcgitremote.so "$out"/libzccli.so "$out"/libzctool.so "$out"/libzcguard31.so "$out"/libzcshim.so "$out"/libzcgdbfs.so "$out"/libzcwrap.so "$out"/libzcodebuildenv.so "$out"/libzcprojectenv.so "$out"/libzcninjawrap.so
ls -la "$out"/libzcguard.so "$out"/libzcrun.so "$out"/libzccc.so "$out"/libzcar.so "$out"/libzcjava.so "$out"/libzcpython.so "$out"/libzcgitremote.so "$out"/libzccli.so "$out"/libzctool.so "$out"/libzcguard31.so "$out"/libzcshim.so "$out"/libzcgdbfs.so "$out"/libzcwrap.so "$out"/libzcodebuildenv.so "$out"/libzcprojectenv.so "$out"/libzcninjawrap.so | awk '{print $5, $9}'
# 校验清单（android/prebuilts/jniLibs/SHA256SUMS.txt）：编出来的文件变了，清单跟着重算。清单只有一份、只有一个地方写。
python3 -I "$root/tools/jni-manifest.py"
echo "完成。"
