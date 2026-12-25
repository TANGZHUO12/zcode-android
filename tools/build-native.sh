#!/bin/bash
# 编我们自己写的十八个原生程序（源码在 tools/native/）→ 默认安装到 android/prebuilts/jniLibs/arm64-v8a/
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
#   libzcpopplerwrap.so 内置 Poppler 三命令受控默认入口（见 zcode-poppler-wrapper.c）：固定子进程资源环境、密码/页数/DPI/像素/输出限制、超时进程组/RSS、暂存后发布
#   libzcjshard.so     JS 调试目标专用不可 dumpable 加固（见 zc-js-dumpable.c）：只做 PR_SET_DUMPABLE(0)，不改变其它护栏
#
# 以上清单共十八个（18 个），与 check-apk-engine.py 的 OWN_NATIVE_LIBS 一一对应。
#
# 构建与原子安装语义：
#   - 先全部编译到安装目录同文件系统下的私有暂存目录（.build-native.XXXXXX），不在安装目录里直接写半成品；
#   - 每个暂存二进制都通过 ELF magic、内嵌 zc-native-fp 与当前源码指纹一致性核验后才允许安装；
#   - 安装阶段用同文件系统 mv -f 原子替换 .so（仓库模式 .fp 也先写临时文件再 mv -f 原子替换），
#     清空暂存目录后才在最后调用 tools/jni-manifest.py（-I -B）重算 JNI 清单——清单永远最后更新，绝不出现新旧混合清单；
#   - 任何中途失败/中断都由 trap 清理暂存目录与临时 .fp 文件，不污染安装目录或源码目录。
#
#   tools/build-native.sh                 编全部十八个并原子安装 + 最后更新 JNI 清单
#   tools/build-native.sh --check         只核对：二进制内嵌源码指纹、源码现在指纹（与仓库 .fp）一致
#   tools/build-native.sh --only=zcpopplerwrap [--out-dir DIR] [--no-jni-manifest]   单独编 Poppler 受控 wrapper（不动其余十七个）
#
# 独立 GPL 对应源码包内编 wrapper（包内没有 JNI 清单脚本、没有 android/prebuilts 目录，也不向源码目录写 .fp）：
#   bash tools/build-native.sh --only=zcpopplerwrap --no-jni-manifest --out-dir /path/to/out/jniLibs/arm64-v8a
# 随后用 verify_poppler.py 对独立 jni-dir / zip / manifest 验证（见 tools/poppler/BUILD-INSTRUCTIONS.txt）。
#
# 平台 prebuilt 自适应：macOS 用 darwin-x86_64，Linux 用 linux-x86_64（可用 ZCODE_NDK_PREBUILT 覆盖）。
# 需要 NDK 27.2.12479018（默认用 ANDROID_HOME/ndk/27.2.12479018，可以用 ZCODE_NDK 指定）。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ndk="${ZCODE_NDK:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/ndk/27.2.12479018}"
case "$(uname -s)" in
  Darwin) host_pre="darwin-x86_64" ;;
  Linux) host_pre="linux-x86_64" ;;
  *) host_pre="" ;;
esac
host_pre="${ZCODE_NDK_PREBUILT:-$host_pre}"
if [ -z "$host_pre" ]; then
  echo "无法识别宿主平台（uname=$(uname -s)），请用 ZCODE_NDK_PREBUILT 指定 NDK prebuilt 目录名" >&2
  exit 1
fi
compiler="$ndk/toolchains/llvm/prebuilt/$host_pre/bin/aarch64-linux-android29-clang"
default_out="$root/android/prebuilts/jniLibs/arm64-v8a"
src="$root/tools/native"

usage() {
  cat <<'EOF'
用法：tools/build-native.sh [--check] [--only=zcpopplerwrap | --only zcpopplerwrap] [--no-jni-manifest] [--out-dir DIR]

  默认编全部 18 个自有原生程序：先编进私有暂存目录并逐个核验，再原子 mv 安装，最后更新 tools/jni-manifest.py 清单。
  --check              只核对已安装二进制内嵌源码指纹与当前源码/.fp 是否一致，不编译。
  --only NAME          当前只开放单独编译 zcpopplerwrap（不触碰其余十六个已核对二进制）。
  --no-jni-manifest    显式跳过 JNI 校验清单更新；同时不向源码目录写 .fp 文件（独立 GPL 源码包内使用必加）。
  --out-dir DIR        指定输出目录（默认 android/prebuilts/jniLibs/arm64-v8a）。自定义目录须与 --no-jni-manifest 同用。
环境变量：ZCODE_NDK 指定 NDK 27.2.12479018；ZCODE_NDK_PREBUILT 可覆盖 prebuilt 标签（默认 Darwin=darwin-x86_64、Linux=linux-x86_64）。
EOF
}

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
    zcpopplerwrap) SOURCES=("$src/zcode-poppler-wrapper.c") ;;
    zcjshard) SOURCES=("$src/zc-js-dumpable.c") ;;
    *) echo "sources_of：没有 $1" >&2; return 1 ;;
  esac
}
fingerprint() { cat "${SOURCES[@]}" | shasum -a 256 | cut -c1-16; }

# 少数源码短名和正式库名不同，统一映射，--check 与编译/安装共用这一份。
lib_file_of() {
  case "$1" in
    zcenv) echo "libzcodebuildenv.so" ;;
    zcprojenv) echo "libzcprojectenv.so" ;;
    *) echo "lib$1.so" ;;
  esac
}

only=""
out_override=""
no_jni_manifest=0
check_mode=0
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check_mode=1; shift ;;
    --only=*) only="${1#--only=}"; shift ;;
    --only)
      [ $# -ge 2 ] || { echo "--only 后面缺参数名（如 zcpopplerwrap）" >&2; exit 1; }
      only="$2"; shift 2 ;;
    --no-jni-manifest) no_jni_manifest=1; shift ;;
    --out-dir=*)
      out_override="${1#--out-dir=}"
      [ -n "$out_override" ] || { echo "--out-dir 不能为空" >&2; exit 1; }
      shift ;;
    --out-dir)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "--out-dir 后面缺目录路径" >&2; exit 1; }
      out_override="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "不认识的参数：$1（用 --help 查看用法）" >&2; exit 1 ;;
  esac
done

if [ -n "$only" ] && [ "$only" != "zcpopplerwrap" ]; then
  echo "--only 当前只开放单独构建 zcpopplerwrap（其余原有原生程序保持整批构建规则）" >&2
  exit 1
fi

# 自定义 --out-dir 时不能去改仓库全局 jniLibs 清单（清单记的是默认目录里的文件）。
if [ -n "$out_override" ] && [ "$no_jni_manifest" -eq 0 ]; then
  mkdir -p "$out_override"
  resolved_out="$(cd "$out_override" && pwd -P)"
  resolved_default="$(cd "$default_out" 2>/dev/null && pwd -P || true)"
  if [ "$resolved_out" != "$resolved_default" ]; then
    echo "自定义 --out-dir（${out_override}）不等于仓库默认安装库目录；请显式加 --no-jni-manifest 以免误改仓库清单" >&2
    exit 1
  fi
fi

# 需要更新 JNI 清单（未显式 --no-jni-manifest）时先确认清单脚本存在：独立 GPL 源码包里不带它，要在编译前明确失败并提示加 --no-jni-manifest。
if [ "$check_mode" -eq 0 ] && [ "$no_jni_manifest" -eq 0 ] && [ ! -f "$root/tools/jni-manifest.py" ]; then
  echo "缺少 JNI 校验清单脚本 $root/tools/jni-manifest.py：若在独立 GPL 对应源码包中构建，请显式加 --no-jni-manifest 跳过清单更新" >&2
  exit 1
fi

check_names="zcguard zcrun zccc zcar zcjava zcpython zcgitremote zccli zctool zcguard31 zcshim zcgdbfs zcwrap zcenv zcprojenv zcninjawrap zcpopplerwrap zcjshard"
if [ -n "$only" ]; then check_names="$only"; fi

if [ "$check_mode" -eq 1 ]; then
  # 重算当前源码指纹，二进制内嵌值必须与当前源码一致；仓库模式（未加 --no-jni-manifest）还要求 .fp 在且三方一致。
  # 只用 shasum、strings、od，不需要 NDK。
  bad=0
  out_dir_for_check="${out_override:-$default_out}"
  for name in $check_names; do
    sources_of "$name"
    now=$(fingerprint)
    recorded=$(cat "$src/$name.fp" 2>/dev/null || echo "")
    binary="$out_dir_for_check/$(lib_file_of "$name")"
    got=$(strings -a "$binary" 2>/dev/null | grep -m1 -o 'zc-native-fp: [0-9a-f]*' | cut -d' ' -f2 || true)
    if [ -z "$got" ]; then
      echo "$(basename "$binary") 里没有源码指纹或文件不存在（${binary}）：跑一次 tools/build-native.sh" >&2; bad=1
    elif [ "$now" != "$got" ]; then
      echo "$(basename "$binary") 是用旧源码编的：源码改了没重编（源码现在 ${now}，二进制里 ${got}）。跑一次 tools/build-native.sh" >&2; bad=1
    elif [ "$no_jni_manifest" -eq 0 ]; then
      if [ -z "$recorded" ]; then
        echo "$name.fp 缺失：仓库内 --check 要求 .fp、源码、二进制三方一致（独立源码包可加 --no-jni-manifest）" >&2; bad=1
      elif [ "$recorded" != "$got" ]; then
        echo "$(basename "$binary")（${got}）和 ${name}.fp（${recorded}）对不上：跑一次 tools/build-native.sh" >&2; bad=1
      fi
    fi
  done
  [ "$bad" = 0 ] || exit 1
  if [ -n "$only" ]; then echo "ok：$only 和源码对得上"; else echo "ok：十八个原生程序都和源码对得上"; fi
  exit 0
fi

# ===== 写模式：全部前置检查在编译前完成 =====
if [ ! -x "$compiler" ]; then
  echo "找不到 NDK 的编译器：${compiler}（可以用 ZCODE_NDK 指定别的版本，或用 ZCODE_NDK_PREBUILT 指定 prebuilt 标签）" >&2
  exit 1
fi
GLIBC_INC="${ZCODE_GLIBC_INCLUDE:-$HOME/.zcode-android/deps-cache/debian11-glibc/include}"
if [ -z "$only" ] && [ ! -d "$GLIBC_INC" ]; then
  echo "找不到 glibc 的头文件：${GLIBC_INC}（先跑 python3 -I tools/fetch-glibc.py --dev）" >&2
  exit 1
fi

out="${out_override:-$default_out}"
mkdir -p "$out"
# 暂存目录放在 $out 内部，保证与最终安装目标同一文件系统，mv 是原子 rename；trap 保证任何失败/中断都清理干净。
stage_dir="$(mktemp -d "$out/.build-native.XXXXXX")"
cleanup() {
  rm -rf "$stage_dir"
  rm -f "$src"/.*.fp.tmp.$$ 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
mkdir -p "$stage_dir/stamps"

flags=(-O2 -Wall -Wextra -std=gnu11 -fPIC -fvisibility=hidden -Wl,-z,max-page-size=16384 -Wl,--build-id=none)
stamp() {  # $1 = 短名：指纹写入暂存 stamps/<短名>.fp（绝不直接写源码目录 .fp），并输出编译宏
  local name="$1" fp
  sources_of "$name"
  fp=$(fingerprint)
  printf '%s\n' "$fp" > "$stage_dir/stamps/$name.fp"
  printf '%s' "-DZC_SOURCE_FP=\"$fp\""
}

if [ -n "$only" ]; then
  # 单独编 wrapper：只编 zcpopplerwrap，不动其余十六个。
  "$compiler" "${flags[@]}" "$(stamp zcpopplerwrap)" -fPIE -pie "$src/zcode-poppler-wrapper.c" -o "$stage_dir/libzcpopplerwrap.so"
else
  # 1. 原生护栏（共享库，LD_PRELOAD 用）
  "$compiler" "${flags[@]}" "$(stamp zcguard)" -shared "$src/guard.c" -o "$stage_dir/libzcguard.so" -ldl
  # 2. 启动器（可执行文件；护栏编在它里面，门口的包装要导出给加载进来的程序用）
  "$compiler" "${flags[@]}" "$(stamp zcrun)" -fPIE -pie -Wl,--export-dynamic "$src/guard.c" "$src/run.c" -o "$stage_dir/libzcrun.so" -ldl
  # 3. cc 垫片、ar（可执行文件）
  "$compiler" "${flags[@]}" "$(stamp zccc)" -fPIE -pie "$src/cc.c" -o "$stage_dir/libzccc.so"
  "$compiler" "${flags[@]}" "$(stamp zcar)" -fPIE -pie "$src/ar.c" -o "$stage_dir/libzcar.so"
  # 4. 项目 JDK 的启动器（可执行文件；只 dlopen JDK 的 libjli.so，自己不链 JDK 的任何东西）
  "$compiler" "${flags[@]}" "$(stamp zcjava)" -fPIE -pie "$src/java.c" -o "$stage_dir/libzcjava.so" -ldl
  # 5. Python 的启动器（运行时不链接 libpython，dlopen 安装库目录里的那份再调 Py_BytesMain）
  "$compiler" "${flags[@]}" "$(stamp zcpython)" -fPIE -pie "$src/python-launcher.c" -o "$stage_dir/libzcpython.so" -ldl
  # 6. git 的远端助手 / 自带脚本的启动器（安卓不让 exec #!，所以这些名字必须是 ELF）
  "$compiler" "${flags[@]}" "$(stamp zcgitremote)" -fPIE -pie "$src/gitremote.c" -o "$stage_dir/libzcgitremote.so"
  # 7. CLI 的启动器（把 glibc 程序交给 glibc 2.31 的加载器，见 ldlaunch.c）
  "$compiler" "${flags[@]}" "$(stamp zccli)" -fPIE -pie "$src/ldlaunch.c" -o "$stage_dir/libzccli.so"
  # 8. CLI 工具的统一入口（zc-tool run … 自己凑环境再 execv 启动器，见 zctool.c）
  "$compiler" "${flags[@]}" "$(stamp zctool)" -fPIE -pie "$src/zctool.c" -o "$stage_dir/libzctool.so"
  # 9. glibc 版的两层：护栏和垫片（1.6.6）。-nostdlib 编成共享库，符号留给运行时 glibc 提供。
  glibc_flags=(-O2 -Wall -Wextra -std=gnu11 -fPIC -fvisibility=hidden -fno-stack-protector -nostdlib -shared
    -Wl,--allow-shlib-undefined -target aarch64-linux-gnu -isystem "$GLIBC_INC" -isystem "$GLIBC_INC/aarch64-linux-gnu"
    -Wno-pointer-bool-conversion -Wno-ignored-attributes)
  "$compiler" "${glibc_flags[@]}" "$(stamp zcguard31)" -DZC_GLIBC "$src/guard.c" -o "$stage_dir/libzcguard31.so"
  "$compiler" "${glibc_flags[@]}" -D__NO_INLINE__ "$(stamp zcshim)" "$src/glibc-shim.c" -o "$stage_dir/libzcshim.so"
  # 10. GDB 专用文件/目标沙箱（1.7.x）：只由引擎托管的 GDB 子进程预载。
  "$compiler" "${flags[@]}" "$(stamp zcgdbfs)" -shared "$src/gdb-sandbox.c" -o "$stage_dir/libzcgdbfs.so" -ldl
  # 11. CMake 工具链与 Poppler 的自写原生入口（1.7.6 起）。
  "$compiler" "${flags[@]}" "$(stamp zcwrap)" -fPIE -pie "$src/zcode-gcc-wrapper.c" -o "$stage_dir/libzcwrap.so"
  "$compiler" "${flags[@]}" "$(stamp zcenv)" -fPIE -pie "$src/zcode-build-env.c" -o "$stage_dir/libzcodebuildenv.so"
  "$compiler" "${flags[@]}" "$(stamp zcprojenv)" -fPIE -pie "$src/zcode-project-env.c" -o "$stage_dir/libzcprojectenv.so"
  "$compiler" "${flags[@]}" "$(stamp zcninjawrap)" -fPIE -pie "$src/zcode-ninja-wrapper.c" -o "$stage_dir/libzcninjawrap.so"
  "$compiler" "${flags[@]}" "$(stamp zcpopplerwrap)" -fPIE -pie "$src/zcode-poppler-wrapper.c" -o "$stage_dir/libzcpopplerwrap.so"
  # 12. JS 调试目标专用不可 dumpable 加固（1.7.8 起）。
  "$compiler" "${flags[@]}" "$(stamp zcjshard)" -shared "$src/zc-js-dumpable.c" -o "$stage_dir/libzcjshard.so"
fi

# ===== 安装前逐个核验暂存产物：ELF magic、源码指纹宏、暂存 stamp 三者一致；全部通过才动安装目录 =====
for name in $check_names; do
  libfile="$(lib_file_of "$name")"
  staged="$stage_dir/$libfile"
  sources_of "$name"
  now=$(fingerprint)
  magic=$(od -An -tx1 -N4 "$staged" 2>/dev/null | tr -d ' \n')
  if [ "$magic" != "7f454c46" ]; then
    echo "暂存产物不是 ELF 文件，拒绝安装：$staged" >&2; exit 1
  fi
  got=$(strings -a "$staged" 2>/dev/null | grep -m1 -o 'zc-native-fp: [0-9a-f]*' | cut -d' ' -f2 || true)
  stamp_fp=$(cat "$stage_dir/stamps/$name.fp" 2>/dev/null || echo missing)
  if [ -z "$got" ] || [ "$got" != "$now" ] || [ "$stamp_fp" != "$now" ]; then
    echo "暂存产物指纹核验失败，拒绝安装（${libfile}：内嵌 ${got:-none}，当前源码 ${now}）" >&2; exit 1
  fi
  chmod 755 "$staged"
done

# ===== 原子安装：同文件系统 mv -f 替换全部目标 .so =====
for name in $check_names; do
  libfile="$(lib_file_of "$name")"
  mv -f "$stage_dir/$libfile" "$out/$libfile"
done

if [ "$no_jni_manifest" -eq 0 ]; then
  # 原子更新源码目录 .fp（先写同目录隐藏临时文件再 mv -f），且只在所有 .so 已原子落位之后。
  for name in $check_names; do
    fp_tmp="$src/.$name.fp.tmp.$$"
    cp "$stage_dir/stamps/$name.fp" "$fp_tmp"
    chmod 644 "$fp_tmp"
    mv -f "$fp_tmp" "$src/$name.fp"
  done
fi

# 先清空暂存目录，再在最后统一重算 JNI 清单（清单永远最后写，不收录任何暂存文件）。
rm -rf "$stage_dir"

built_paths=()
for name in $check_names; do built_paths+=("$out/$(lib_file_of "$name")"); done
if [ "$no_jni_manifest" -eq 0 ]; then
  # 校验清单（android/prebuilts/jniLibs/SHA256SUMS.txt）：所有 .so 原子落位后才重算，清单只有这一处由构建脚本更新。
  python3 -I -B "$root/tools/jni-manifest.py"
  if [ -n "$only" ]; then
    echo "已原子安装 $out/libzcpopplerwrap.so 并在最后更新 JNI 校验清单（其余十六个未触碰）。"
  else
    echo "完成（十八个原生程序已原子安装并最后更新 JNI 清单）。"
  fi
else
  if [ -n "$only" ]; then
    echo "已原子生成 $out/libzcpopplerwrap.so（--no-jni-manifest：未更新 JNI 清单、未写源码目录 .fp）。"
  else
    echo "已原子生成十七个原生程序到 ${out}（--no-jni-manifest：未更新 JNI 清单、未写源码目录 .fp）。"
  fi
fi
ls -la "${built_paths[@]}" | awk '{print $5, $9}'
