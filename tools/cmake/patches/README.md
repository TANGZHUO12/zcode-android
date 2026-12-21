# CMake / Ninja Android 补丁与许可记录

本目录保存 CMake 4.5.2 与 Ninja 1.13.2 的最小 Android 适配补丁。补丁只影响 Android
（`__ANDROID__` / `CMAKE_SYSTEM_NAME=Android`），其它平台保持上游行为。

## 上游版本与源码包

| 组件 | 版本 | 官方地址 | 源码包 SHA-256 | 许可 |
|---|---|---|---|---|
| CMake | 4.5.2 | `https://cmake.org/files/v4.5/cmake-4.5.2.tar.gz` | `643d30d1e939eaf827a9a8c4f1ec3ff67c2f6df9f8b90dc523f2c37eb545a2a7` | BSD-3-Clause（`LICENSE.rst`、`CONTRIBUTORS.rst`） |
| Ninja | 1.13.2 | `https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.13.2` | `974d6b2f4eeefa25625d34da3cb36bdcebe7fbce40f4c16ac0835fd1c0cbae17` | Apache-2.0（`COPYING`） |

源码包地址和哈希固定在 `tools/build-cmake-toolchain.sh` 与 `tools/build-cmake-toolchain.py`
中，固定版本与哈希，不使用浮动标签或分支。构建时先把源码包下载到缓存并核对 SHA-256，再解压到独立空目录；
自写脚本不在上游源码目录中作为 cwd 执行。

## 补丁清单

### `0001-cmake-4.5.2-android.patch`

修改 6 个文件，均位于 CMake 4.5.2 上游源码树内：

- `Source/cmExecProgramCommand.cxx`：`execute_process()` 在 Android 下使用 `/system/bin/sh`。
- `Source/cmLocalNinjaGenerator.cxx`：长自定义命令脚本在 Android 下使用 `/system/bin/sh `。
- `Utilities/cmlibuv/CMakeLists.txt`：Android 进入 libuv 的 Linux 分支，但只链接 `dl`（API 29 没有 `librt`）。
- `Utilities/cmlibuv/src/unix/process.c`：Android/OHOS 使用 `sched_setaffinity(pthread_gettid_np(...))`，替代 bionic 不提供的 `pthread_setaffinity_np()`。
- `Utilities/cmlibarchive/libarchive/archive.h`、`archive_entry.h`：只在 32 位 Android（`!__LP64__`）包含未随源码树 vendors 的 `android_lf.h`；64 位 bionic 的 `off_t` 恒为 64 位。

修改处保留原版权与许可头，并在源码和补丁中标注 `ZCode Android modification (2026-12-21)`。
CMake 的 BSD-3-Clause 许可文本和第三方组件许可见源码树 `LICENSE.rst`、`CONTRIBUTORS.rst`
以及 `android/prebuilts/cmake/doc/cmake-4.5/**`（含安装树未自动带出的 bundled 组件许可）。

### `0001-android-shell-path.patch`

只修改 `src/subprocess-posix.cc`：Android 下 `posix_spawn()` 使用 `/system/bin/sh`，其它平台保持
`/bin/sh`。修改文件保留原 Apache-2.0 版权/许可头和显著的修改说明；完整许可见 Ninja 源码树
`COPYING`（构建产物同时部署到 `android/prebuilts/cmake/doc/ninja-1.13.2/COPYING`）。

## 应用方式

从各自的源码根目录应用（`patch -d <source>`，不把 cwd 切进上游源码树）：

```bash
patch -p1 -d "$CMAKE_SOURCE" < tools/cmake/patches/0001-cmake-4.5.2-android.patch
patch -p1 -d "$NINJA_SOURCE" < tools/cmake/patches/0001-android-shell-path.patch
```

## 构建参数摘要

以下参数与既有产物保持一致，修改时不能悄悄漂移：

- 宿主工具：Android SDK 自带 CMake 3.22.1、Ninja 1.10.2；`/usr/bin/clang`、`/usr/bin/clang++`。
- NDK：27.2.12479018（r27c），Android ABI `arm64-v8a`，`ANDROID_PLATFORM=android-29`，
  `ANDROID_STL=c++_static`，`ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON`（16KB 页对齐）。
- CMake 选项：`CMAKE_BUILD_TYPE=Release`、`CMAKE_USE_SYSTEM_LIBRARIES=OFF`、
  `CMAKE_USE_SYSTEM_KWIML=OFF`、`CMAKE_USE_OPENSSL=OFF`、`BUILD_CursesDialog=OFF`、
  `BUILD_QtDialog=OFF`、`BUILD_TESTING=OFF`、`CMake_ENABLE_DEBUGGER=OFF`、
  `CMake_INSTALL_COMPONENTS=ON`。
- 只构建 `cmake`、`ctest` 目标（不构建 CPack、ccmake、cmake-gui）。
- Android CMake/CTest 安装使用 `--strip` 去符号；Ninja Android 使用
  `CMAKE_C_FLAGS_RELEASE=-g0` / `CMAKE_CXX_FLAGS_RELEASE=-g0`，不额外 strip（与既有产物一致）。
- Ninja 宿主测试使用 NDK 自带的 GoogleTest（离线），不使用网络 FetchContent。

## 已知边界

- 32 位 Android ABI 未支持；`android_lf.h` 未随 CMake 源码包提供。
- 只支持 Ninja 生成器；Unix Makefiles 生成器未适配。
- OpenSSL/TLS 关闭，HTTPS 下载不属于已支持能力。
- `--check` 只做静态核对；Android 二进制不在设备或模拟器上执行。
