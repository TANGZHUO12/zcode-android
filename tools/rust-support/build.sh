#!/bin/bash
# 外置 Rust 工具自带的三个小程序和「最小 glibc 链接环境」→ engine/cli/rust-support/（1.6.8）
#
#   tools/rust-support/build.sh            生成。要 NDK（和 tools/build-native.sh 同一个）、Debian 11 的 glibc 头文件
#                                          （python3 -I tools/fetch-glibc.py --dev 解出来）；两个 Debian 包和一份版权说明会自己下、核对
#   tools/rust-support/build.sh --check    只核对，不重编、不用 NDK：校验清单、没有软链、三个程序和源码对得上、架构对。
#                                          出包前的一道关卡（建议加进 tools/build-release.sh，和 fetch-glibc.py --check 并排）
#
# 产物随引擎包带（engine/cli/ 整个目录本来就在包里，engine/build-engine.mjs 不用加行），装 Rust 时由安装器拷进
# files/cli/rust/ 下同样相对的位置：
#   bin/cargo-shim  bin/rustc-shim  bin/lld-wrapper   三个 glibc 程序（aarch64，只依赖 libc.so.6）。源码在本目录
#   sysroot/lib/                                       rustc 链接要用的：crt 对象、libgcc、运行库副本、文本链接脚本
#   licenses/  SOURCES.txt  MANIFEST.sha256
#
# 为什么需要链接环境：官方 rustc 用 -C linker-flavor=ld.lld 时自己不传 crt 对象（那是 cc 驱动的事），而 App 带的
# engine/glibc/ 只有运行库、没有开发文件。这里补的正好是链接要用的那几样，和前期在真机上验证过的那一版（约 2.8 MB）
# 是同一批文件（1.6.8 前期准备的夹具 build-rust-sysroot.sh 能复现）。
#
# 为什么不带版本号的名字是普通文件、不是软链：那一版里 libm.so 等 6 个名字是指向运行库副本的软链；engine/build-engine.mjs
# 打包时见到符号链接就报错（引擎包解到 App 私有目录，软链指向的东西不一定在），安装器那边也就不用管软链。
# 这里每个名字写成一个文本链接脚本（注释 + OUTPUT_FORMAT + GROUP），rust-lld 认——电脑上用同一版 rustc 1.100.1 + 自带的
# rust-lld 交叉链接核过。libc.so 本来就是这种文本脚本（Debian 原版写死了 /lib/aarch64-linux-gnu/…，手机上没有这个路径，
# 这里按名字找）。
#
# 输入全部钉死（版本和 sha256 在下面），所以重跑得到同样的字节；编出来的三个程序里记着源码指纹，MANIFEST.sha256 记着
# 每个产物的 sha256，--check 两样都核。
set -euo pipefail
umask 022

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
src="$root/tools/rust-support"
out="$root/engine/cli/rust-support"
glibc_dir="$root/engine/glibc"
cache="${ZCODE_DEPS_CACHE:-$HOME/.zcode-android/deps-cache}/debian11-glibc"
GLIBC_INC="${ZCODE_GLIBC_INCLUDE:-$cache/include}"
# 默认用和 tools/build-native.sh 同一个 NDK；换版本编出来的字节会变（要重编就重跑本脚本、重提产物）。
ndk="${ZCODE_NDK:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/ndk/27.2.12479018}"

# ── 钉死的输入 ─────────────────────────────────────────────────────────────────────────────────────────────────
# Debian 11（bullseye）arm64 的两个包。libc6-dev 和 engine/glibc/SOURCES.txt 里记的是同一个包、同一个校验值，
# 所以 crt 对象和 App 带的 glibc 是同一份；libgcc-10-dev 和清单里的 libgcc-s1 是同一个源码包、同一个版本。
# 校验值 2026-12-13、14、15 核对（Debian 官方索引；镜像上逐字节相同）。
LIBC6_DEV="libc6-dev_2.31-13+deb11u11_arm64.deb"
LIBC6_DEV_SHA="28d478134722dcd4b0bd2045a199301d18713bf95947b9fce66634e7aeacab2e"
LIBC6_DEV_URL="pool/main/g/glibc/$LIBC6_DEV"
LIBGCC_DEV="libgcc-10-dev_10.2.1-6_arm64.deb"
LIBGCC_DEV_SHA="80fc73d339ada2e194175afe83cd89014565242153b6e3c2128849d8817da367"
LIBGCC_DEV_URL="pool/main/g/gcc-10/$LIBGCC_DEV"
# Debian 给 gcc-10 源码包 10.2.1-6 写的版权说明（GPL 第 3 版全文 + GCC 运行库例外 3.1 全文；libgcc-10-dev 自己的包里没有这一份，
# 它是个指向 gcc-10 的软链）。随产物带上，许可全文就不用另找。
GCC_COPYRIGHT="gcc-10_10.2.1-6_copyright"
GCC_COPYRIGHT_SHA="719dd73912334e65a64c63fb1f7ccdacf70c27258570de0fb123b33d490eddf5"
GCC_COPYRIGHT_URL="https://metadata.ftp-master.debian.org/changelogs/main/g/gcc-10/gcc-10_10.2.1-6_copyright"
# 主池在前、归档池在后：bullseye 出了 LTS 以后主池里迟早会撤，归档池一直有。
MIRRORS=(
  "https://mirrors.tuna.tsinghua.edu.cn/debian"
  "https://mirrors.ustc.edu.cn/debian"
  "https://mirrors.aliyun.com/debian"
  "https://deb.debian.org/debian"
  "https://mirrors.aliyun.com/debian-archive"
  "https://archive.debian.org/debian"
)
# 运行库副本：engine/glibc/ 里原样的字节（libpthread.so.0 是打过补丁的那一份）。链接时 rust-lld 要按这些名字找到它们。
RUNTIME_LIBS=(libc.so.6 libm.so.6 libpthread.so.0 libdl.so.2 librt.so.1 libutil.so.1 libgcc_s.so.1 libz.so.1)
# rustc 让链接器按不带版本号的名字找库（-lgcc_s -lutil -lrt -lpthread -lm -ldl -lc）。每个名字一个文本链接脚本：
# 「脚本名 它指向的运行库」。-lc 的 libc.so 单独写（要连 libc_nonshared.a 一起）。
LINK_SCRIPTS=(
  "libgcc_s.so libgcc_s.so.1"
  "libutil.so libutil.so.1"
  "librt.so librt.so.1"
  "libpthread.so libpthread.so.0"
  "libm.so libm.so.6"
  "libdl.so libdl.so.2"
)
LIBC6_DEV_FILES=(Scrt1.o crt1.o crti.o crtn.o libc_nonshared.a)                      # 包里 usr/lib/aarch64-linux-gnu/ 下
LIBGCC_DEV_FILES=(crtbeginS.o crtendS.o crtbegin.o crtend.o libgcc.a libgcc_eh.a)    # 包里 usr/lib/gcc/aarch64-linux-gnu/10/ 下
PROGRAMS=(cargo-shim rustc-shim lld-wrapper)

# ── 小工具 ───────────────────────────────────────────────────────────────────────────────────────────────────
say() { echo "[rust-support] $*"; }
die() { echo "[rust-support] 错误：$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
sha256_file() {
  if have shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  else sha256sum "$1" | cut -d' ' -f1; fi
}
# 源码指纹：三个 .c、共用头文件、这个脚本（编译参数写在这里，改了它产物也会变）。
source_fp() { cat "$src/shim-common.h" "$src/cargo-shim.c" "$src/rustc-shim.c" "$src/lld-wrapper.c" "$src/build.sh" | shasum -a 256 | cut -c1-16; }
# 目录里的全部文件（清单自己除外），排好序。
manifest_files() { (cd "$1" && find . -type f ! -name MANIFEST.sha256 | sed 's|^\./||' | LC_ALL=C sort); }
# 程序头里的架构：e_machine 在偏移 0x12 的两个字节，小端，AArch64 = 0x00b7。只用 dd / od，--check 不用 NDK 也核得了。
elf_machine() { dd if="$1" bs=1 skip=18 count=2 2>/dev/null | od -An -tx1 | tr -d ' \n'; }
# engine/glibc/manifest.json 里记的某个库的 sha256（那一份由 tools/fetch-glibc.py 维护）。
recorded_sha() { grep -E "^  \"$1\": " "$glibc_dir/manifest.json" | sed -E 's/.*"([0-9a-f]{64})".*/\1/' | head -1; }
# 某个目录（产物或者暂存目录）里的运行库副本，必须和仓库里 engine/glibc/ 的那一份是同一份字节，
# 而那一份要和它自己的清单对得上。
check_runtime_libs() {  # $1 = 目录
  local lib want
  for lib in "${RUNTIME_LIBS[@]}"; do
    [ -f "$1/sysroot/lib/$lib" ] || die "sysroot/lib 里没有 $lib"
    [ -f "$glibc_dir/$lib" ] || die "engine/glibc 里没有 ${lib}（先跑 python3 -I tools/fetch-glibc.py）"
    want="$(recorded_sha "$lib")"
    [ "${#want}" = 64 ] || die "engine/glibc/manifest.json 里没有记 $lib 的校验值"
    [ "$(sha256_file "$glibc_dir/$lib")" = "$want" ] || die "engine/glibc/$lib 和 manifest.json 里记的对不上（先跑 python3 -I tools/fetch-glibc.py --check）"
    [ "$(sha256_file "$1/sysroot/lib/$lib")" = "$want" ] || die "sysroot/lib/$lib 不是 engine/glibc 里那一份"
  done
}
check_no_symlink() { [ -z "$(find "$1" -type l)" ] || die "$1 里有符号链接：$(find "$1" -type l | tr '\n' ' ')"; }

# ── --check：只核对 ────────────────────────────────────────────────────────────────────────────────────────
if [ "${1:-}" = "--check" ]; then
  [ -f "$out/MANIFEST.sha256" ] || die "没有 $out/MANIFEST.sha256：先跑 tools/rust-support/build.sh"
  have strings || die "找不到 strings"
  # 1. 每个产物的 sha256 和清单对得上
  if have shasum; then (cd "$out" && shasum -a 256 -c MANIFEST.sha256 --quiet) || die "engine/cli/rust-support/ 里有文件和 MANIFEST.sha256 对不上：重跑 tools/rust-support/build.sh"
  else (cd "$out" && sha256sum -c MANIFEST.sha256 --quiet) || die "engine/cli/rust-support/ 里有文件和 MANIFEST.sha256 对不上：重跑 tools/rust-support/build.sh"; fi
  # 2. 清单记的是目录里的全部文件（清单自己除外）：多一个、少一个都不行
  [ "$(manifest_files "$out")" = "$(cut -d' ' -f3 "$out/MANIFEST.sha256" | LC_ALL=C sort)" ] || die "engine/cli/rust-support/ 里的文件和 MANIFEST.sha256 的名单不一样（多了或少了）"
  # 3. 不能有软链（引擎打包会报错）
  check_no_symlink "$out"
  # 4. 三个程序和源码对得上，而且都是 aarch64 的
  wanted="$(source_fp)"
  for name in "${PROGRAMS[@]}"; do
    text="$(strings -a "$out/bin/$name")"   # 先整个接住再查，不用管道（原因见下面 check_program）
    got="$(grep -m1 -o 'zc-rust-support-fp: [0-9a-f]*' <<< "$text" | cut -d' ' -f2)"
    [ "$got" = "$wanted" ] || die "bin/$name 和源码对不上（指纹 ${got}，应为 ${wanted}）：重跑 tools/rust-support/build.sh"
    [ "$(elf_machine "$out/bin/$name")" = "b700" ] || die "bin/$name 不是 aarch64 的程序"
  done
  # 5. 运行库副本还是 engine/glibc 里那一份
  check_runtime_libs "$out"
  say "ok：engine/cli/rust-support/ 的 $(grep -c '' "$out/MANIFEST.sha256") 个文件都和清单对得上，三个程序和源码对得上"
  exit 0
fi

# ── 生成 ─────────────────────────────────────────────────────────────────────────────────────────────────────
case "$(uname -s)" in
  Darwin) host_tag="darwin-x86_64" ;;
  Linux) host_tag="linux-x86_64" ;;
  *) die "不认识的系统：$(uname -s)" ;;
esac
prebuilt="$ndk/toolchains/llvm/prebuilt/$host_tag/bin"
clang="$prebuilt/clang"
readelf="$prebuilt/llvm-readelf"
[ -x "$clang" ] || die "找不到 NDK 的编译器：${clang}（可以用 ZCODE_NDK 指定别的版本）"
[ -x "$readelf" ] || die "找不到 NDK 的 llvm-readelf：$readelf"
[ -d "$GLIBC_INC" ] || die "找不到 glibc 的头文件：${GLIBC_INC}（先跑 python3 -I tools/fetch-glibc.py --dev，或者用 ZCODE_GLIBC_INCLUDE 指定）"
for tool in ar tar curl; do have "$tool" || die "找不到 $tool"; done
mkdir -p "$cache"

# 钉死的输入：缓存里有、校验值对得上就用；没有（或不对）就挨个地址下，下回来先核对再认。核对不上的一律不留。
fetch_pinned() {  # $1 = 缓存里的文件名  $2 = sha256  其余 = 地址
  local file="$1" want="$2" url
  shift 2
  if [ -f "$cache/$file" ] && [ "$(sha256_file "$cache/$file")" = "$want" ]; then say "用缓存里的 $file"; return; fi
  for url in "$@"; do
    say "下载 $url"
    if curl -fsSL --connect-timeout 20 --max-time 600 -o "$cache/$file.part" "$url" && [ "$(sha256_file "$cache/$file.part")" = "$want" ]; then
      mv "$cache/$file.part" "$cache/$file"
      return
    fi
    rm -f "$cache/$file.part"
  done
  die "下不到 ${file}，或者下回来的校验值不是 $want"
}
mirror_urls() { local base; for base in "${MIRRORS[@]}"; do echo "$base/$1"; done; }
# 编出来之后逐个核：aarch64、只依赖 libc.so.6、没有 RPATH / RUNPATH、有动态链接器那一项（护栏靠它认出是 glibc 程序）、
# 加载段按 16 KB 或者更大对齐（16 KB 页的手机上才加载得了）。
check_program() {  # $1 = 文件
  local file="$1" name machine needed dynamic program align
  name="$(basename "$file")"
  machine="$("$readelf" -h "$file" | sed -n 's/^ *Machine: *//p')"
  [ "$machine" = "AArch64" ] || die "$name 的架构不对：${machine}"
  # readelf 的输出先整个接住再查：pipefail 下「readelf | grep -q」会在 grep 一匹配就掐断管道，readelf 被 SIGPIPE 弄成非零退出。
  dynamic="$("$readelf" -d "$file")"
  needed="$(sed -n 's/^ *0x[0-9a-f]* *(NEEDED) *Shared library: \[\(.*\)\]$/\1/p' <<< "$dynamic" | LC_ALL=C sort | tr '\n' ' ')"
  [ "$needed" = "libc.so.6 " ] || die "$name 依赖的库不对：${needed:-（没有）}，应当只有 libc.so.6"
  if grep -Eq '\((RPATH|RUNPATH)\)' <<< "$dynamic"; then die "$name 带了 RPATH / RUNPATH"; fi
  program="$("$readelf" -lW "$file")"
  grep -q 'Requesting program interpreter: /lib/ld-linux-aarch64.so.1\]' <<< "$program" || die "$name 没有动态链接器那一项（PT_INTERP）"
  for align in $(awk '$1 == "LOAD" { print $NF }' <<< "$program"); do
    [ "$((align))" -ge 16384 ] || die "$name 的加载段只按 ${align} 对齐"
  done
}

stage="$(mktemp -d "${TMPDIR:-/tmp}/rust-support.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
lib="$stage/out/sysroot/lib"
mkdir -p "$lib" "$stage/out/bin" "$stage/out/licenses" "$stage/x/libc6-dev" "$stage/x/libgcc-10-dev"

say "[1/5] 取输入（libc6-dev、libgcc-10-dev 两个包，gcc-10 的版权说明）"
urls=()
while IFS= read -r url; do urls+=("$url"); done < <(mirror_urls "$LIBC6_DEV_URL")
fetch_pinned "$LIBC6_DEV" "$LIBC6_DEV_SHA" "${urls[@]}"
urls=()
while IFS= read -r url; do urls+=("$url"); done < <(mirror_urls "$LIBGCC_DEV_URL")
fetch_pinned "$LIBGCC_DEV" "$LIBGCC_DEV_SHA" "${urls[@]}"
fetch_pinned "$GCC_COPYRIGHT" "$GCC_COPYRIGHT_SHA" "$GCC_COPYRIGHT_URL"
# .deb 是一个 ar 归档：debian-binary、control.tar.*、data.tar.*。只把 data.tar 解出来（不跑任何维护脚本）。
extract_deb() { (cd "$2" && ar x "$cache/$1" && mkdir -p data && tar -xf data.tar.* -C data); }
extract_deb "$LIBC6_DEV" "$stage/x/libc6-dev"
extract_deb "$LIBGCC_DEV" "$stage/x/libgcc-10-dev"

say "[2/5] 拼 sysroot/lib（链接环境）"
for name in "${LIBC6_DEV_FILES[@]}"; do cp "$stage/x/libc6-dev/data/usr/lib/aarch64-linux-gnu/$name" "$lib/$name"; done
for name in "${LIBGCC_DEV_FILES[@]}"; do cp "$stage/x/libgcc-10-dev/data/usr/lib/gcc/aarch64-linux-gnu/10/$name" "$lib/$name"; done
for name in "${RUNTIME_LIBS[@]}"; do
  want="$(recorded_sha "$name")"
  [ -f "$glibc_dir/$name" ] || die "engine/glibc 里没有 ${name}（先跑 python3 -I tools/fetch-glibc.py）"
  [ "${#want}" = 64 ] || die "engine/glibc/manifest.json 里没有记 $name 的校验值"
  [ "$(sha256_file "$glibc_dir/$name")" = "$want" ] || die "engine/glibc/$name 和 manifest.json 里记的对不上（先跑 python3 -I tools/fetch-glibc.py --check）"
  cp "$glibc_dir/$name" "$lib/$name"
done
# libc.so 把共享库和 libc_nonshared.a 合成「-lc」：这一版 glibc 的 libc.so.6 不导出 stat / lstat / fstatat / fstat / atexit，
# 这些名字在 libc_nonshared.a 里，Rust 标准库的文件操作都要用。
printf '%s\n' \
  '/* 文本链接脚本（tools/rust-support/build.sh 生成）：rust-lld 找 -lc 时，按名字找同一目录下的这两样。 */' \
  'OUTPUT_FORMAT(elf64-littleaarch64)' \
  'GROUP ( libc.so.6 libc_nonshared.a )' > "$lib/libc.so"
for pair in "${LINK_SCRIPTS[@]}"; do
  read -r script target <<< "$pair"
  short="${script%.so}"
  short="${short#lib}"
  printf '%s\n' \
    "/* 文本链接脚本（tools/rust-support/build.sh 生成）：rust-lld 找 -l${short} 时，按名字找同一目录下的 ${target}。 */" \
    'OUTPUT_FORMAT(elf64-littleaarch64)' \
    "GROUP ( $target )" > "$lib/$script"
done
chmod 644 "$lib"/*

say "[3/5] 编三个程序"
fp="$(source_fp)"
# 参数照 1.6.8 前期在真机上验证过的那几个 C 探针（夹具 build-c-probes.sh）：NDK 的 clang + Debian 11 的 glibc 头文件，
# 启动文件和系统库都从刚拼好的 sysroot 里拿，不用 NDK 自带的 bionic——编出来是普通的 PIE glibc 程序，跑在 glibc 的加载器下。
# libgcc.a 静态链进来（编译器自己的辅助函数），所以 NEEDED 只有 libc.so.6。
flags=(--target=aarch64-linux-gnu -fuse-ld=lld -O2 -Wall -Wextra -Werror -std=gnu11
  -isystem "$GLIBC_INC" -isystem "$GLIBC_INC/aarch64-linux-gnu"
  -nostdlib -nostartfiles -fPIE -pie -fno-stack-protector -Wl,--build-id=none
  "-DZC_SOURCE_FP=\"$fp\"")
for name in "${PROGRAMS[@]}"; do
  "$clang" "${flags[@]}" \
    "$lib/Scrt1.o" "$lib/crti.o" "$lib/crtbeginS.o" \
    "$src/$name.c" \
    "$lib/crtendS.o" "$lib/crtn.o" \
    -L "$lib" -lgcc -lc -lgcc -o "$stage/out/bin/$name"
  chmod 755 "$stage/out/bin/$name"
  check_program "$stage/out/bin/$name"
done

say "[4/5] 许可证说明（两份 Debian 的版权说明，原样）"
cp "$stage/x/libc6-dev/data/usr/share/doc/libc6-dev/copyright" "$stage/out/licenses/libc6-dev-copyright"
cp "$cache/$GCC_COPYRIGHT" "$stage/out/licenses/gcc-10-copyright"
chmod 644 "$stage/out/licenses"/*

say "[5/5] 写 SOURCES.txt、MANIFEST.sha256，换进 engine/cli/rust-support/"
cat > "$stage/out/SOURCES.txt" <<EOF
外置 Rust 工具（files/cli/rust/）自带的三个小程序和「最小 glibc 链接环境」，随引擎包带；装 Rust 时由安装器拷进 files/cli/rust/
下同样相对的位置（bin/ 和 sysroot/）。生成：tools/rust-support/build.sh；出包前核对：tools/rust-support/build.sh --check。
源码指纹：$fp

bin/cargo-shim  bin/rustc-shim  bin/lld-wrapper
  本项目自己写的（tools/rust-support/；$("$clang" --version | head -1)；NDK $(basename "$ndk")）。
  aarch64 的 glibc 程序，只依赖 libc.so.6。MIT。

sysroot/lib/
  链接 rustc 编出来的程序要用的开发文件，来自 Debian 11（bullseye）arm64 的两个官方包。版本和 sha256 钉在 build.sh 里；
  下载地址：清华 TUNA / 中科大 USTC / 阿里云 / deb.debian.org 的 debian 池，归档池 aliyun debian-archive / archive.debian.org。
    libc6-dev 2.31-13+deb11u11   sha256 $LIBC6_DEV_SHA
      Scrt1.o crt1.o crti.o crtn.o libc_nonshared.a
      和 ../glibc/SOURCES.txt 里的 glibc 2.31 是同一个包，所以 crt 对象和 App 带的运行库是同一份。
    libgcc-10-dev 10.2.1-6       sha256 $LIBGCC_DEV_SHA
      crtbeginS.o crtendS.o crtbegin.o crtend.o libgcc.a libgcc_eh.a
      和 ../glibc/SOURCES.txt 里的 libgcc-s1 是同一个源码包（gcc-10 10.2.1-6）。
  运行库副本 8 个：$(echo "${RUNTIME_LIBS[@]}")
    engine/glibc/ 里原样的字节（校验值见 ../glibc/manifest.json；libpthread.so.0 是那边打过补丁的那一份）。
    只给链接器按名字解析符号用；运行时加载的仍是 engine/glibc/ 那一份。
  文本链接脚本 7 个（libc.so，和不带版本号的 libgcc_s.so libutil.so librt.so libpthread.so libm.so libdl.so）：
    本项目写的，普通文件，不是软链（引擎包里不许有软链）。

许可证
  glibc 的 crt 对象、libc_nonshared.a、运行库副本：LGPL-2.1-or-later（libz 是 zlib）。全文和例外说明见 licenses/libc6-dev-copyright。
  libgcc 的 crt 对象和静态库：GPL-3.0-or-later，带 GCC 运行库例外 3.1（SPDX：GPL-3.0-with-GCC-exception）。
    全文见 licenses/gcc-10-copyright（Debian 给源码包 gcc-10 10.2.1-6 写的版权说明，原样）。
  链接时 Scrt1.o crti.o crtn.o crtbeginS.o crtendS.o 和用到的 libc_nonshared.a / libgcc.a 成员会被链进用户编出来的程序；
  上面两份许可允许这样用（运行库例外就是为这个设的）。
  对应源码
    glibc   https://deb.debian.org/debian/pool/main/g/glibc/glibc_2.31.orig.tar.xz
            https://deb.debian.org/debian/pool/main/g/glibc/glibc_2.31-13+deb11u11.debian.tar.xz
    gcc-10  https://gcc.gnu.org/pub/gcc/releases/gcc-10.2.0/gcc-10.2.0.tar.xz
            https://sources.debian.org/src/gcc-10/10.2.1-6/（Debian 源码包 gcc-10 10.2.1-6 的改动）
    两个源码包在 Debian 里的页面：https://sources.debian.org/src/glibc/2.31-13+deb11u11/、https://sources.debian.org/src/gcc-10/10.2.1-6/
EOF
(cd "$stage/out" && while IFS= read -r name; do echo "$(sha256_file "$stage/out/$name")  $name"; done < <(manifest_files "$stage/out") > "$stage/out/MANIFEST.sha256")
check_runtime_libs "$stage/out"
check_no_symlink "$stage/out"
mkdir -p "$(dirname "$out")"
[ ! -d "$out" ] || mv "$out" "$stage/previous"
mv "$stage/out" "$out"
say "完成：$(grep -c '' "$out/MANIFEST.sha256") 个文件，共 $(du -sk "$out" | cut -f1) KB"
ls -l "$out/bin" | awk 'NR > 1 { print "  " $5, $9 }'
