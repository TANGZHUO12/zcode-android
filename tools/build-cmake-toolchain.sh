#!/bin/bash
# 构建 / 核对内置 CMake 4.5.2 + CTest 4.5.2 + Ninja 1.13.2 工具链。
#
#   tools/build-cmake-toolchain.sh                 构建并恢复工作树里的全部产物
#   tools/build-cmake-toolchain.sh --check         只核对现有产物，不联网、不重建
#   tools/build-cmake-toolchain.sh --help          查看用法
#
# 默认可选环境：ANDROID_HOME / ANDROID_SDK_ROOT、ANDROID_NDK_HOME /
# ANDROID_NDK_ROOT / ZCODE_CMAKE_NDK / ZCODE_NDK、ZCODE_CMAKE_TOOLCHAIN_CACHE、JOBS。
# 所有脚本路径都按本文件所在目录推算，不依赖外部工作目录或固定个人路径。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd -P)"
TOOLS_CMAKE="$ROOT/tools/cmake"
PATCH_DIR="$TOOLS_CMAKE/patches"
PY_HELPER="$ROOT/tools/build-cmake-toolchain.py"
PYTHON_BIN="${ZCODE_CMAKE_PYTHON:-/usr/bin/python3}"

CMAKE_VERSION="4.5.2"
NINJA_VERSION="1.13.2"
NDK_VERSION="27.2.12479018"
CMAKE_URL="https://cmake.org/files/v4.5/cmake-4.5.2.tar.gz"
CMAKE_TAR_SHA256="643d30d1e939eaf827a9a8c4f1ec3ff67c2f6df9f8b90dc523f2c37eb545a2a7"
NINJA_URL="https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.13.2"
NINJA_TAR_SHA256="974d6b2f4eeefa25625d34da3cb36bdcebe7fbce40f4c16ac0835fd1c0cbae17"

ACTION="build"
CACHE_EXPLICIT=0
REQUIRE_SOURCE=0
CACHE="${ZCODE_CMAKE_TOOLCHAIN_CACHE:-$ROOT/engine/.cache/cmake-toolchain}"
if [ -n "${ZCODE_CMAKE_TOOLCHAIN_CACHE:-}" ]; then
  CACHE_EXPLICIT=1
fi
ANDROID_HOME_ARG=""
NDK_ARG=""
JOBS="${JOBS:-4}"

HOST_TMP=""
ASSET_SHARE_TMP=""
ASSET_DOC_TMP=""
EXTRACT_TMP=""

usage() {
  cat <<'EOF'
用法：
  tools/build-cmake-toolchain.sh [选项]

默认执行完整构建（下载并校验 CMake 4.5.2 / Ninja 1.13.2 官方源码包、
解压到独立空目录、打补丁、构建宿主与 Android arm64 API 29 产物、恢复
工作树布局并运行 --check）。不会运行 Android 二进制，也不会访问设备。

选项：
  --check                 只核对：补丁、版本、ELF/Mach-O、资源、许可、哈希与现有输出；
                          不联网、不写文件、不重建。缺少必需文件会明确失败。
  --cache DIR             源码/构建缓存目录（默认 engine/.cache/cmake-toolchain）
  --require-source        与 --check 合用：要求源码缓存必须存在且完整
  --jobs N                并行任务数（默认 4，也可用环境变量 JOBS）
  --android-home DIR      Android SDK 目录（覆盖 ANDROID_HOME）
  --ndk DIR               NDK 27.2.12479018 目录（覆盖 ANDROID_NDK_HOME 等）
  -h, --help              显示本帮助

环境变量：
  ANDROID_HOME / ANDROID_SDK_ROOT      Android SDK；默认 $HOME/Library/Android/sdk
  ANDROID_NDK_HOME / ANDROID_NDK_ROOT / ZCODE_CMAKE_NDK / ZCODE_NDK
                                       NDK 目录；默认 <SDK>/ndk/27.2.12479018
  ZCODE_CMAKE_TOOLCHAIN_CACHE          覆盖默认缓存目录
  ZCODE_CMAKE_PYTHON                   Python 3 解释器（始终以 -I 调用）

依赖（不自动安装）：
  macOS arm64 宿主工具、Android SDK 自带 CMake 3.22.1 与 Ninja 1.10.2、
  NDK 27.2.12479018（含 bundled GoogleTest）、/usr/bin/clang、/usr/bin/clang++、
  curl、shasum、patch、python3。产物布局与检查细节见 tools/cmake/README.md。
EOF
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

info() {
  printf '==> %s\n' "$*" >&2
}

cleanup() {
  if [ -n "$HOST_TMP" ]; then rm -rf "$HOST_TMP"; fi
  if [ -n "$ASSET_SHARE_TMP" ]; then rm -rf "$ASSET_SHARE_TMP"; fi
  if [ -n "$ASSET_DOC_TMP" ]; then rm -rf "$ASSET_DOC_TMP"; fi
  if [ -n "$EXTRACT_TMP" ]; then rm -rf "$EXTRACT_TMP"; fi
  return 0
}
trap cleanup EXIT

while [ $# -gt 0 ]; do
  case "$1" in
    --check)
      ACTION="check"
      ;;
    --require-source)
      REQUIRE_SOURCE=1
      ;;
    --cache)
      [ $# -ge 2 ] || die "--cache 需要目录参数"
      CACHE="$2"
      CACHE_EXPLICIT=1
      shift
      ;;
    --cache=*)
      CACHE="${1#*=}"
      CACHE_EXPLICIT=1
      ;;
    --jobs)
      [ $# -ge 2 ] || die "--jobs 需要数字参数"
      JOBS="$2"
      shift
      ;;
    --jobs=*)
      JOBS="${1#*=}"
      ;;
    --android-home)
      [ $# -ge 2 ] || die "--android-home 需要目录参数"
      ANDROID_HOME_ARG="$2"
      shift
      ;;
    --android-home=*)
      ANDROID_HOME_ARG="${1#*=}"
      ;;
    --ndk)
      [ $# -ge 2 ] || die "--ndk 需要目录参数"
      NDK_ARG="$2"
      shift
      ;;
    --ndk=*)
      NDK_ARG="${1#*=}"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    *)
      die "未知参数：$1（用 --help 查看用法）"
      ;;
  esac
  shift
done
[ $# -eq 0 ] || die "多余参数：$*"

if [ ! -x "$PYTHON_BIN" ]; then
  alt="$(command -v python3 || true)"
  if [ -n "$alt" ] && [ -x "$alt" ]; then
    PYTHON_BIN="$alt"
  else
    die "找不到可用的 python3（可用 ZCODE_CMAKE_PYTHON 指定）"
  fi
fi
[ -f "$PY_HELPER" ] || die "缺少 Python 核对脚本：$PY_HELPER"
[ -f "$PATCH_DIR/0001-cmake-4.5.2-android.patch" ] || die "缺少 CMake 补丁：$PATCH_DIR/0001-cmake-4.5.2-android.patch"
[ -f "$PATCH_DIR/0001-android-shell-path.patch" ] || die "缺少 Ninja 补丁：$PATCH_DIR/0001-android-shell-path.patch"

if [ "$ACTION" = "check" ]; then
  check_args=(--check --root "$ROOT" --cache "$CACHE")
  if [ "$CACHE_EXPLICIT" = "1" ] || [ "$REQUIRE_SOURCE" = "1" ]; then
    check_args+=(--require-source)
  fi
  exec "$PYTHON_BIN" -I "$PY_HELPER" "${check_args[@]}"
fi
[ "$REQUIRE_SOURCE" = "0" ] || die "--require-source 只能与 --check 一起使用"

# ---------------------------------------------------------------------------
# 构建前检查：宿主工具、SDK、NDK 与离线 GoogleTest
# ---------------------------------------------------------------------------

case "$JOBS" in
  ''|*[!0-9]*) die "并行任务数必须是正整数：$JOBS" ;;
esac
[ "$JOBS" -gt 0 ] || die "并行任务数必须大于 0：$JOBS"

if [ -n "$ANDROID_HOME_ARG" ]; then
  SDK_ROOT="$ANDROID_HOME_ARG"
else
  SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
fi
HOST_CMAKE="$SDK_ROOT/cmake/3.22.1/bin/cmake"
HOST_NINJA="$SDK_ROOT/cmake/3.22.1/bin/ninja"
[ -x "$HOST_CMAKE" ] || die "缺少 Android SDK CMake 3.22.1：${HOST_CMAKE}（用 ANDROID_HOME 指定 SDK）"
[ -x "$HOST_NINJA" ] || die "缺少 Android SDK Ninja 1.10.2：$HOST_NINJA"
if [ -n "$NDK_ARG" ]; then
  NDK_DIR="$NDK_ARG"
else
  NDK_DIR="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-${ZCODE_CMAKE_NDK:-${ZCODE_NDK:-$SDK_ROOT/ndk/$NDK_VERSION}}}}"
fi
[ -d "$NDK_DIR" ] || die "缺少 NDK 目录：${NDK_DIR}（用 ANDROID_NDK_HOME 或 --ndk 指定）"
NDK_PROPS="$NDK_DIR/source.properties"
[ -f "$NDK_PROPS" ] || die "缺少 NDK 版本文件：$NDK_PROPS"
NDK_REVISION="$(awk -F' *= *' '$1 == "Pkg.Revision" { print $2; exit }' "$NDK_PROPS" | tr -d '\r')"
[ "$NDK_REVISION" = "$NDK_VERSION" ] || die "需要 NDK ${NDK_VERSION}，实际：${NDK_REVISION:-未知}（${NDK_PROPS}）"
NDK_TOOLCHAIN="$NDK_DIR/build/cmake/android.toolchain.cmake"
[ -f "$NDK_TOOLCHAIN" ] || die "缺少 NDK CMake toolchain 文件：$NDK_TOOLCHAIN"
NDK_PREBUILT=""
for tag in darwin-x86_64 linux-x86_64; do
  if [ -d "$NDK_DIR/toolchains/llvm/prebuilt/$tag/bin" ]; then
    NDK_PREBUILT="$NDK_DIR/toolchains/llvm/prebuilt/$tag"
    break
  fi
done
[ -n "$NDK_PREBUILT" ] || die "找不到 NDK LLVM prebuilt 工具链：$NDK_DIR/toolchains/llvm/prebuilt"
[ -x "$NDK_PREBUILT/bin/aarch64-linux-android29-clang" ] || die "缺少 NDK API 29 clang：$NDK_PREBUILT/bin/aarch64-linux-android29-clang"
NDK_GTEST_SRC="$NDK_DIR/sources/third_party/googletest"
[ -f "$NDK_GTEST_SRC/CMakeLists.txt" ] || die "缺少 NDK 自带的 GoogleTest 源码：$NDK_GTEST_SRC"

[ -x /usr/bin/clang ] || die "缺少宿主编译器 /usr/bin/clang"
[ -x /usr/bin/clang++ ] || die "缺少宿主编译器 /usr/bin/clang++"
command -v curl >/dev/null 2>&1 || die "缺少 curl"
command -v shasum >/dev/null 2>&1 || die "缺少 shasum"
command -v patch >/dev/null 2>&1 || die "缺少 patch"
command -v tar >/dev/null 2>&1 || die "缺少 tar"
[ -f "$ROOT/tools/pack-cmake-runtime.py" ] || die "缺少 tools/pack-cmake-runtime.py（用于生成 engine/out/cmake-runtime.zip）"
[ -f "$ROOT/tools/jni-manifest.py" ] || die "缺少 tools/jni-manifest.py（用于更新原生库校验清单）"
for rel in \
  android/prebuilts/cmake/share/zcode-cmake/zcode-toolchain.cmake \
  android/prebuilts/cmake/share/zcode-cmake/ZCodeHelpers.cmake \
  android/prebuilts/cmake/share/zcode-cmake/Platform/ZCode.cmake
do
  [ -f "$ROOT/$rel" ] || die "缺少仓库维护的 CMake 工具链资产：$rel"
done

HOST_CMAKE_VERSION_LINE="$("$HOST_CMAKE" --version | head -n 1)"
case "$HOST_CMAKE_VERSION_LINE" in
  "cmake version 3.22.1"*) ;;
  *) die "宿主 CMake 需要 SDK 3.22.1，实际：$HOST_CMAKE_VERSION_LINE" ;;
esac
HOST_NINJA_VERSION="$("$HOST_NINJA" --version | head -n 1)"
[ "$HOST_NINJA_VERSION" = "1.10.2" ] || die "宿主 Ninja 需要 SDK 1.10.2，实际：$HOST_NINJA_VERSION"

mkdir -p "$CACHE"
CACHE="$(cd "$CACHE" && pwd -P)"
DOWNLOAD_DIR="$CACHE/downloads"
SRC_DIR="$CACHE/src"
BUILD_DIR="$CACHE/build"
INSTALL_DIR="$CACHE/install"
GTEST_COPY="$CACHE/third_party/googletest"
LOGS_DIR="$CACHE/logs"
RUN_CWD="$CACHE/run"

rm -rf "$SRC_DIR" "$BUILD_DIR" "$INSTALL_DIR" "$CACHE/third_party" "$RUN_CWD"
mkdir -p "$DOWNLOAD_DIR" "$SRC_DIR" "$BUILD_DIR" "$INSTALL_DIR" "$LOGS_DIR" "$RUN_CWD"

CMAKE_SRC="$SRC_DIR/cmake-4.5.2"
NINJA_SRC="$SRC_DIR/ninja-1.13.2"
BUILD_CMAKE_HOST="$BUILD_DIR/cmake-host"
BUILD_CMAKE_ANDROID="$BUILD_DIR/cmake-android"
BUILD_NINJA_HOST="$BUILD_DIR/ninja-host"
BUILD_NINJA_ANDROID="$BUILD_DIR/ninja-android"
INSTALL_CMAKE_HOST="$INSTALL_DIR/cmake-host"
INSTALL_CMAKE_ANDROID="$INSTALL_DIR/cmake-android"

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

run_step() {
  local name="$1"
  shift
  local log="$LOGS_DIR/${name}.log"
  {
    printf '# cwd: %s\n' "$RUN_CWD"
    printf '# cmd:'
    printf ' %q' "$@"
    printf '\n'
  } > "$log"
  info "$name"
  set +e
  (
    cd "$RUN_CWD"
    "$@" >> "$log" 2>&1
  )
  local rc=$?
  set -e
  if [ "$rc" -ne 0 ]; then
    printf '步骤 %s 失败（rc=%s），日志：%s\n' "$name" "$rc" "$log" >&2
    tail -n 120 "$log" >&2
    exit "$rc"
  fi
}

fetch_verified() {
  local kind="$1" url="$2" expected_sha="$3" dest="$4"
  if [ -f "$dest" ]; then
    local cached_sha
    cached_sha="$(sha256_file "$dest")"
    if [ "$cached_sha" != "$expected_sha" ]; then
      printf '缓存源码包 SHA-256 不匹配，删除后重新下载：%s（实际 %s）\n' "$dest" "$cached_sha" >&2
      rm -f "$dest"
    fi
  fi
  if [ ! -f "$dest" ]; then
    local part="${dest}.part.$$"
    rm -f "$part"
    info "下载 $kind 源码包：$url"
    if ! curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 30 --max-time 900 \
      --proto '=https' --tlsv1.2 -o "$part" "$url"; then
      rm -f "$part"
      die "下载失败：$url"
    fi
    local actual_sha
    actual_sha="$(sha256_file "$part")"
    if [ "$actual_sha" != "$expected_sha" ]; then
      rm -f "$part"
      die "${kind} 源码包 SHA-256 不匹配：实际 ${actual_sha}，期望 ${expected_sha}"
    fi
    mv "$part" "$dest"
  fi
  local final_sha
  final_sha="$(sha256_file "$dest")"
  [ "$final_sha" = "$expected_sha" ] || die "$kind 源码包 SHA-256 不匹配：$dest"
  "$PYTHON_BIN" -I "$PY_HELPER" --verify-archive "$kind" "$dest" >/dev/null || die "$kind 源码包归档检查失败：$dest"
}

prepare_source() {
  local kind="$1" archive="$2" top="$3" dest="$4" patch_file="$5"
  EXTRACT_TMP="$SRC_DIR/.extract-${kind}.$$"
  rm -rf "$EXTRACT_TMP"
  mkdir -p "$EXTRACT_TMP"
  [ -z "$(ls -A "$EXTRACT_TMP")" ] || die "解压目录不是空目录：$EXTRACT_TMP"
  (
    cd "$RUN_CWD"
    tar -xzf "$archive" -C "$EXTRACT_TMP"
  )
  [ -d "$EXTRACT_TMP/$top" ] || die "$kind 源码包解压后缺少目录：$top"
  rm -rf "$dest"
  mv "$EXTRACT_TMP/$top" "$dest"
  rm -rf "$EXTRACT_TMP"
  EXTRACT_TMP=""
  (
    cd "$RUN_CWD"
    patch -p1 --batch --forward -d "$dest" < "$patch_file"
  )
}

fetch_verified "cmake" "$CMAKE_URL" "$CMAKE_TAR_SHA256" "$DOWNLOAD_DIR/cmake-4.5.2.tar.gz"
fetch_verified "ninja" "$NINJA_URL" "$NINJA_TAR_SHA256" "$DOWNLOAD_DIR/ninja-1.13.2.tar.gz"

prepare_source "cmake" "$DOWNLOAD_DIR/cmake-4.5.2.tar.gz" "cmake-4.5.2" \
  "$CMAKE_SRC" "$PATCH_DIR/0001-cmake-4.5.2-android.patch"
prepare_source "ninja" "$DOWNLOAD_DIR/ninja-1.13.2.tar.gz" "ninja-1.13.2" \
  "$NINJA_SRC" "$PATCH_DIR/0001-android-shell-path.patch"

rm -rf "$GTEST_COPY"
mkdir -p "$(dirname "$GTEST_COPY")"
cp -R "$NDK_GTEST_SRC" "$GTEST_COPY"

# ---------------------------------------------------------------------------
# CMake 4.5.2：宿主与 Android arm64 API 29
# ---------------------------------------------------------------------------

CMAKE_COMMON_FLAGS=(
  -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_USE_SYSTEM_LIBRARIES=OFF
  -DCMAKE_USE_SYSTEM_KWIML=OFF
  -DCMAKE_USE_OPENSSL=OFF
  -DBUILD_CursesDialog=OFF
  -DBUILD_QtDialog=OFF
  -DBUILD_TESTING=OFF
  -DCMake_ENABLE_DEBUGGER=OFF
  -DCMake_INSTALL_COMPONENTS=ON
)

run_step configure-cmake-host \
  "$HOST_CMAKE" \
  -S "$CMAKE_SRC" \
  -B "$BUILD_CMAKE_HOST" \
  -G Ninja \
  -DCMAKE_MAKE_PROGRAM="$HOST_NINJA" \
  -DCMAKE_C_COMPILER=/usr/bin/clang \
  -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=27.0 \
  -DCMAKE_INSTALL_PREFIX="$INSTALL_CMAKE_HOST" \
  "${CMAKE_COMMON_FLAGS[@]}"

run_step build-cmake-host \
  "$HOST_CMAKE" --build "$BUILD_CMAKE_HOST" --target cmake ctest -- -j "$JOBS"

run_step install-cmake-host-unspecified \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_HOST" --component Unspecified
run_step install-cmake-host-cmake \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_HOST" --component cmake
run_step install-cmake-host-ctest \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_HOST" --component ctest

run_step configure-cmake-android \
  "$HOST_CMAKE" \
  -S "$CMAKE_SRC" \
  -B "$BUILD_CMAKE_ANDROID" \
  -G Ninja \
  -DCMAKE_MAKE_PROGRAM="$HOST_NINJA" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK_TOOLCHAIN" \
  -DANDROID_ABI=arm64-v8a \
  -DANDROID_PLATFORM=android-29 \
  -DANDROID_STL=c++_static \
  -DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON \
  -DCMAKE_EXE_LINKER_FLAGS="-Wl,--build-id=none" \
  -DCMAKE_SHARED_LINKER_FLAGS="-Wl,--build-id=none" \
  -DCMAKE_INSTALL_PREFIX="$INSTALL_CMAKE_ANDROID" \
  "${CMAKE_COMMON_FLAGS[@]}"

run_step build-cmake-android \
  "$HOST_CMAKE" --build "$BUILD_CMAKE_ANDROID" --target cmake ctest -- -j "$JOBS"

run_step install-cmake-android-unspecified \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_ANDROID" --strip --component Unspecified
run_step install-cmake-android-cmake \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_ANDROID" --strip --component cmake
run_step install-cmake-android-ctest \
  "$HOST_CMAKE" --install "$BUILD_CMAKE_ANDROID" --strip --component ctest

[ -x "$INSTALL_CMAKE_HOST/bin/cmake" ] || die "宿主 CMake 安装树缺少 bin/cmake"
[ -x "$INSTALL_CMAKE_HOST/bin/ctest" ] || die "宿主 CMake 安装树缺少 bin/ctest"
[ -x "$INSTALL_CMAKE_ANDROID/bin/cmake" ] || die "Android CMake 安装树缺少 bin/cmake"
[ -x "$INSTALL_CMAKE_ANDROID/bin/ctest" ] || die "Android CMake 安装树缺少 bin/ctest"

# ---------------------------------------------------------------------------
# Ninja 1.13.2：宿主（含离线 GoogleTest）与 Android arm64 API 29
# ---------------------------------------------------------------------------

# NINJA_PYTHON 只是上游 browse 工具的编译期字符串（与既有产物一致），构建过程不执行它；
# 本脚本实际调用的 Python（核对、打包、清单）一律使用 "$PYTHON_BIN" -I。
run_step configure-ninja-host \
  "$HOST_CMAKE" \
  -S "$NINJA_SRC" \
  -B "$BUILD_NINJA_HOST" \
  -G Ninja \
  -DCMAKE_MAKE_PROGRAM="$HOST_NINJA" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=27.0 \
  -DBUILD_TESTING=ON \
  -DFETCHCONTENT_FULLY_DISCONNECTED=ON \
  -DFETCHCONTENT_SOURCE_DIR_GOOGLETEST="$GTEST_COPY" \
  -DGOOGLETEST_VERSION=1.14.0 \
  -DNINJA_PYTHON=/usr/bin/python3

run_step build-ninja-host "$HOST_NINJA" -C "$BUILD_NINJA_HOST" -j "$JOBS"

run_step configure-ninja-android \
  "$HOST_CMAKE" \
  -S "$NINJA_SRC" \
  -B "$BUILD_NINJA_ANDROID" \
  -G Ninja \
  -DCMAKE_MAKE_PROGRAM="$HOST_NINJA" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK_TOOLCHAIN" \
  -DANDROID_ABI=arm64-v8a \
  -DANDROID_PLATFORM=android-29 \
  -DANDROID_STL=c++_static \
  -DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON \
  -DCMAKE_EXE_LINKER_FLAGS="-Wl,--build-id=none" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_FLAGS_RELEASE="-g0" \
  -DCMAKE_C_FLAGS_RELEASE="-g0" \
  -DBUILD_TESTING=OFF

run_step build-ninja-android "$HOST_NINJA" -C "$BUILD_NINJA_ANDROID" -j "$JOBS"

[ -x "$BUILD_NINJA_HOST/ninja" ] || die "Ninja 宿主构建缺少 ninja"
[ -x "$BUILD_NINJA_ANDROID/ninja" ] || die "Ninja Android 构建缺少 ninja"

# ---------------------------------------------------------------------------
# 恢复工作树输出布局
# ---------------------------------------------------------------------------

install_file() {
  local src="$1" dest="$2" mode="$3"
  [ -f "$src" ] || die "缺少要安装的文件：$src"
  mkdir -p "$(dirname "$dest")"
  local tmp="${dest}.tmp.$$"
  cp -p "$src" "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$dest"
}

install_file "$INSTALL_CMAKE_ANDROID/bin/cmake" "$ROOT/android/prebuilts/jniLibs/arm64-v8a/libzccmake.so" 755
install_file "$INSTALL_CMAKE_ANDROID/bin/ctest" "$ROOT/android/prebuilts/jniLibs/arm64-v8a/libzcctest.so" 755
install_file "$BUILD_NINJA_ANDROID/ninja" "$ROOT/android/prebuilts/jniLibs/arm64-v8a/libzcninja.so" 755

# engine/.cache/host-cmake：bin/{cmake,ctest,ninja} + share（不放 engine/out，避免被 Gradle 打进 APK assets）
mkdir -p "$ROOT/engine/.cache"
HOST_TMP="$ROOT/engine/.cache/.host-cmake.tmp.$$"
rm -rf "$HOST_TMP"
mkdir -p "$HOST_TMP/bin"
cp -p "$INSTALL_CMAKE_HOST/bin/cmake" "$HOST_TMP/bin/cmake"
cp -p "$INSTALL_CMAKE_HOST/bin/ctest" "$HOST_TMP/bin/ctest"
cp -p "$BUILD_NINJA_HOST/ninja" "$HOST_TMP/bin/ninja"
chmod 755 "$HOST_TMP/bin/cmake" "$HOST_TMP/bin/ctest" "$HOST_TMP/bin/ninja"
cp -R "$INSTALL_CMAKE_HOST/share" "$HOST_TMP/share"
rm -rf "$ROOT/engine/.cache/host-cmake"
mv "$HOST_TMP" "$ROOT/engine/.cache/host-cmake"
HOST_TMP=""

# android/prebuilts/cmake：只恢复上游 CMake 资源/许可与 Ninja 许可/补丁，
# 保留仓库维护的 share/zcode-cmake。
ASSET_ROOT="$ROOT/android/prebuilts/cmake"
mkdir -p "$ASSET_ROOT/share" "$ASSET_ROOT/doc/cmake-4.5" "$ASSET_ROOT/doc/ninja-1.13.2"

ASSET_SHARE_TMP="$ASSET_ROOT/share/.cmake-4.5.tmp.$$"
rm -rf "$ASSET_SHARE_TMP"
mkdir -p "$ASSET_SHARE_TMP"
cp -R "$INSTALL_CMAKE_ANDROID/share/cmake-4.5/." "$ASSET_SHARE_TMP/"
rm -rf "$ASSET_ROOT/share/cmake-4.5"
mv "$ASSET_SHARE_TMP" "$ASSET_ROOT/share/cmake-4.5"
ASSET_SHARE_TMP=""

ASSET_DOC_TMP="$ASSET_ROOT/doc/.cmake-4.5.tmp.$$"
rm -rf "$ASSET_DOC_TMP"
mkdir -p "$ASSET_DOC_TMP"
cp -R "$INSTALL_CMAKE_ANDROID/doc/cmake-4.5/." "$ASSET_DOC_TMP/"
for mapping in \
  "Utilities/cmbzip2/LICENSE:bundled/cmbzip2/LICENSE" \
  "Utilities/cmexpat/COPYING:bundled/cmexpat/COPYING" \
  "Utilities/cmjsoncpp/LICENSE:bundled/cmjsoncpp/LICENSE" \
  "Utilities/cmllpkgc/LICENSE.rst:bundled/cmllpkgc/LICENSE.rst" \
  "Utilities/KWIML/Copyright.txt:bundled/KWIML/Copyright.txt"
do
  src_rel="${mapping%%:*}"
  dst_rel="${mapping#*:}"
  src_file="$CMAKE_SRC/$src_rel"
  dst_file="$ASSET_DOC_TMP/$dst_rel"
  [ -f "$src_file" ] || die "缺少 bundled 组件许可源文件：$src_file"
  mkdir -p "$(dirname "$dst_file")"
  cp -p "$src_file" "$dst_file"
done
rm -rf "$ASSET_ROOT/doc/cmake-4.5"
mv "$ASSET_DOC_TMP" "$ASSET_ROOT/doc/cmake-4.5"
ASSET_DOC_TMP=""

install_file "$NINJA_SRC/COPYING" "$ASSET_ROOT/doc/ninja-1.13.2/COPYING" 644
install_file "$PATCH_DIR/0001-android-shell-path.patch" "$ASSET_ROOT/doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch" 644

run_step pack-cmake-runtime "$PYTHON_BIN" -I "$ROOT/tools/pack-cmake-runtime.py"
run_step jni-manifest "$PYTHON_BIN" -I "$ROOT/tools/jni-manifest.py"

info "核对构建输出"
"$PYTHON_BIN" -I "$PY_HELPER" --check --root "$ROOT" --cache "$CACHE" --require-source

printf '构建完成：\n'
printf '  宿主：%s/bin/{cmake,ctest,ninja} + share\n' "$ROOT/engine/.cache/host-cmake"
printf '  Android：%s/libzccmake.so、libzcctest.so、libzcninja.so\n' "$ROOT/android/prebuilts/jniLibs/arm64-v8a"
printf '  运行时资产：%s + engine/out/cmake-runtime.zip/.sha256\n' "$ROOT/android/prebuilts/cmake"
