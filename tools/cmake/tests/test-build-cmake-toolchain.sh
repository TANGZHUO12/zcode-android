#!/bin/bash
# 离线自测：语法、补丁洁净度、--check 缺失失败、--verify-archive 坏包拒绝、
# 以及宿主 CMake/CTest/Ninja 临时工程 smoke。不联网、不编译完整工具链、
# 不触碰源码缓存、不写工作树（只读现有产物，临时文件都在 mktemp 目录）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd -P)"
BUILD_SH="$ROOT/tools/build-cmake-toolchain.sh"
PY_HELPER="$ROOT/tools/build-cmake-toolchain.py"
PYTHON_BIN="${ZCODE_CMAKE_PYTHON:-/usr/bin/python3}"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}
pass() {
  printf 'PASS: %s\n' "$*"
}

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/zcode-cmake-selftest.XXXXXX")"
cleanup() {
  rm -rf "$TMP_ROOT"
  return 0
}
trap cleanup EXIT

# 1. 语法
bash -n "$BUILD_SH" || fail "bash -n 失败"
"$PYTHON_BIN" -I - "$PY_HELPER" <<'PY' || fail "Python 助手语法失败"
import sys
path = sys.argv[1]
compile(open(path, encoding="utf-8").read(), path, "exec")
PY
pass "shell / Python 语法"

# 2. 帮助与固定版本
"$BUILD_SH" --help | grep -F -- '--check' >/dev/null || fail "--help 缺少 --check"
for needle in \
  'https://cmake.org/files/v4.5/cmake-4.5.2.tar.gz' \
  '643d30d1e939eaf827a9a8c4f1ec3ff67c2f6df9f8b90dc523f2c37eb545a2a7' \
  'https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.13.2' \
  '974d6b2f4eeefa25625d34da3cb36bdcebe7fbce40f4c16ac0835fd1c0cbae17'; do
  grep -Fq -- "$needle" "$BUILD_SH" || fail "构建脚本缺少固定版本/哈希：$needle"
done
pass "固定官方 URL 与 SHA-256"

# 3. 补丁洁净度与许可/修改声明
for patch_file in "$ROOT/tools/cmake/patches/0001-cmake-4.5.2-android.patch" \
                  "$ROOT/tools/cmake/patches/0001-android-shell-path.patch"; do
  grep -Fq 'ZCode Android modification' "$patch_file" || fail "$patch_file 缺少修改声明"
  grep -Fq 'License' "$patch_file" || fail "$patch_file 缺少许可说明"
done
pass "补丁许可与修改声明"

# 4. 缺失输出必须明确失败（临时空根，不触碰真实工作树）
mkdir -p "$TMP_ROOT/missing-root"
ln -s "$ROOT/tools" "$TMP_ROOT/missing-root/tools"
set +e
"$PYTHON_BIN" -I "$PY_HELPER" --check --root "$TMP_ROOT/missing-root" \
  --cache "$TMP_ROOT/no-cache" >"$TMP_ROOT/missing.out" 2>"$TMP_ROOT/missing.err"
MISSING_RC=$?
set -e
[ "$MISSING_RC" -ne 0 ] || fail "缺失输出时 --check 不应成功"
grep -Fq '缺少' "$TMP_ROOT/missing.err" || fail "缺失输出错误信息不明确"
grep -Fq 'host-cmake' "$TMP_ROOT/missing.err" || fail "缺失输出点名 host-cmake"
pass "缺失输出明确失败"

# 5. 坏源码包必须被 --verify-archive 拒绝
printf 'not a tarball\n' > "$TMP_ROOT/bad.tar.gz"
set +e
"$PYTHON_BIN" -I "$PY_HELPER" --verify-archive cmake "$TMP_ROOT/bad.tar.gz" \
  >"$TMP_ROOT/bad.out" 2>"$TMP_ROOT/bad.err"
BAD_RC=$?
set -e
[ "$BAD_RC" -ne 0 ] || fail "--verify-archive 接受了坏源码包"
grep -Fq 'SHA-256' "$TMP_ROOT/bad.err" || fail "坏源码包错误信息缺少 SHA-256"
pass "坏源码包拒绝"

# 6. 真实工作树 --check（不联网、不重建）
"$BUILD_SH" --check > "$TMP_ROOT/check.out"
pass "真实工作树 --check"

# 7. 若已有源码缓存，一并核对源码包与打补丁源码树
DEFAULT_CACHE="$ROOT/engine/.cache/cmake-toolchain"
if [ -d "$DEFAULT_CACHE/downloads" ] && [ -d "$DEFAULT_CACHE/src" ]; then
  "$BUILD_SH" --check --cache "$DEFAULT_CACHE" > "$TMP_ROOT/check-source.out"
  pass "源码缓存核对"
else
  printf 'SKIP: 默认源码缓存未建立（%s），跳过源码树核对\n' "$DEFAULT_CACHE"
fi

# 8. 宿主产物小规模 smoke：配置、构建、运行、CTest（临时目录，系统 clang）
HOST_CMAKE="$ROOT/engine/.cache/host-cmake/bin/cmake"
HOST_CTEST="$ROOT/engine/.cache/host-cmake/bin/ctest"
HOST_NINJA="$ROOT/engine/.cache/host-cmake/bin/ninja"
[ -x "$HOST_CMAKE" ] || fail "缺少宿主 cmake"
[ -x "$HOST_CTEST" ] || fail "缺少宿主 ctest"
[ -x "$HOST_NINJA" ] || fail "缺少宿主 ninja"
SMOKE="$TMP_ROOT/smoke"
mkdir -p "$SMOKE/project"
cat > "$SMOKE/project/CMakeLists.txt" <<'EOF'
cmake_minimum_required(VERSION 3.20)
project(zcode_cmake_toolchain_smoke LANGUAGES C)
add_executable(smoke main.c)
enable_testing()
add_test(NAME smoke_pass COMMAND smoke)
EOF
cat > "$SMOKE/project/main.c" <<'EOF'
#include <stdio.h>
int main(void) {
  printf("smoke-ok\n");
  return 0;
}
EOF
(
  cd "$TMP_ROOT"
  "$HOST_CMAKE" -S "$SMOKE/project" -B "$SMOKE/build" -G Ninja \
    -DCMAKE_MAKE_PROGRAM="$HOST_NINJA" \
    -DCMAKE_C_COMPILER=/usr/bin/clang \
    -DCMAKE_BUILD_TYPE=Release
) > "$TMP_ROOT/smoke-configure.log" 2>&1 || fail "宿主 CMake 配置失败"
"$HOST_CMAKE" --build "$SMOKE/build" > "$TMP_ROOT/smoke-build.log" 2>&1 || fail "宿主 CMake 构建失败"
[ "$("$SMOKE/build/smoke")" = "smoke-ok" ] || fail "宿主 smoke 输出不对"
(
  cd "$TMP_ROOT"
  "$HOST_CTEST" --test-dir "$SMOKE/build" --output-on-failure
) > "$TMP_ROOT/smoke-ctest.log" 2>&1 || fail "宿主 CTest 失败"
grep -Fq '100% tests passed' "$TMP_ROOT/smoke-ctest.log" || fail "CTest 未报告 100% passed"
pass "宿主 CMake/CTest/Ninja 小规模 smoke"

printf 'ok：CMake 工具链离线自测全部通过\n'
