# CMake / Ninja / CTest 工具链复现入口

本目录配合 `tools/build-cmake-toolchain.sh` 与 `tools/build-cmake-toolchain.py`，
用于从官方源码包复现 App 内置的：

- CMake 4.5.2 + CTest 4.5.2（宿主 arm64 与 Android arm64-v8a / API 29）
- Ninja 1.13.2（宿主 arm64 与 Android arm64-v8a / API 29）
- 运行时资源资产与 `engine/out/cmake-runtime.zip`

所有路径都按仓库根目录相对推算，不依赖外部目录，也不使用个人绝对路径。

## 固定版本与构建事实

| 组件 | 版本 | 官方源码包 | 源码包 SHA-256 |
|---|---|---|---|
| CMake | 4.5.2 | `https://cmake.org/files/v4.5/cmake-4.5.2.tar.gz` | `643d30d1e939eaf827a9a8c4f1ec3ff67c2f6df9f8b90dc523f2c37eb545a2a7` |
| Ninja | 1.13.2 | `https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.13.2` | `974d6b2f4eeefa25625d34da3cb36bdcebe7fbce40f4c16ac0835fd1c0cbae17` |

- 宿主工具：Android SDK 自带 CMake 3.22.1、Ninja 1.10.2；宿主编译器 `/usr/bin/clang`、`/usr/bin/clang++`。
- NDK：27.2.12479018（r27c），`ANDROID_ABI=arm64-v8a`，`ANDROID_PLATFORM=android-29`，
  `ANDROID_STL=c++_static`，`ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON`（16KB 页对齐）。
- CMake：`Release`、`CMAKE_USE_SYSTEM_LIBRARIES=OFF`、`CMAKE_USE_SYSTEM_KWIML=OFF`、
  `CMAKE_USE_OPENSSL=OFF`、`BUILD_CursesDialog=OFF`、`BUILD_QtDialog=OFF`、`BUILD_TESTING=OFF`、
  `CMake_ENABLE_DEBUGGER=OFF`、`CMake_INSTALL_COMPONENTS=ON`。
- 只构建 `cmake`、`ctest` 目标；不构建 CPack、ccmake、cmake-gui。
- Android CMake/CTest 安装使用 `--strip`；Ninja Android 使用 `-g0`，保留符号表（与既有产物一致）。
- Ninja 宿主测试所需的 GoogleTest 来自 NDK 27.2 自带源码（离线），不联网下载。

最小补丁与许可/修改声明见 `tools/cmake/patches/README.md`。

ZCode 平台隐式 `gcc_s`/`gcc_s_asneeded` 库的过滤放在仓库维护的
`android/prebuilts/cmake/share/zcode-cmake/zcode-toolchain.cmake`（设置 CMake 4.1+ 的
`CMAKE_<LANG>_IMPLICIT_LINK_LIBRARIES_EXCLUDE` 环境变量），不修改上游 CMake 源码补丁；
因此上游补丁、源码树与二进制哈希保持不变，只有运行时资产包与固定清单随 `zcode-cmake` 更新。

## 用法

```bash
# 1) 完整构建并恢复工作树输出（会下载源码包、编译、打包、最后自动 --check）
tools/build-cmake-toolchain.sh

# 2) 只核对现有产物（不联网、不重建、不写文件）
tools/build-cmake-toolchain.sh --check

# 3) 指定 SDK / NDK / 缓存 / 并行数
tools/build-cmake-toolchain.sh --android-home "$HOME/Library/Android/sdk" \
  --ndk "$HOME/Library/Android/sdk/ndk/27.2.12479018" \
  --cache /path/to/cache --jobs 4

# 4) 查看全部选项
tools/build-cmake-toolchain.sh --help
```

环境变量也可配置：`ANDROID_HOME` / `ANDROID_SDK_ROOT`、`ANDROID_NDK_HOME` /
`ANDROID_NDK_ROOT` / `ZCODE_CMAKE_NDK` / `ZCODE_NDK`、
`ZCODE_CMAKE_TOOLCHAIN_CACHE`、`JOBS`、`ZCODE_CMAKE_PYTHON`（始终以 `-I` 调用）。

脚本不会自动安装系统工具或使用新的包管理器；缺少 SDK、NDK、编译器或 Python 时会明确失败。

## 构建流程与缓存

默认缓存目录为 `engine/.cache/cmake-toolchain`（可用 `--cache` 覆盖）：

```text
engine/.cache/cmake-toolchain/
├── downloads/
│   ├── cmake-4.5.2.tar.gz                 # 下载后核对 SHA-256
│   └── ninja-1.13.2.tar.gz                # 下载后核对 SHA-256
├── src/
│   ├── cmake-4.5.2/                       # 从独立空目录解压、打补丁
│   └── ninja-1.13.2/
├── third_party/googletest/                # 从 NDK 27.2 复制，离线构建测试
├── build/                                 # cmake-host、cmake-android、ninja-host、ninja-android
├── install/                               # cmake-host、cmake-android 安装树
├── logs/                                  # 每个步骤的命令与日志
└── run/                                   # 所有构建命令的固定 cwd，绝不进入上游源码目录
```

- 每个下载先写临时文件、核对 SHA-256，再进入 `downloads/`；归档成员经检查无绝对路径、
  路径穿越、软链/硬链/设备文件后，才解压到新建的空目录。
- 自写脚本的所有构建命令都在 `run/` 作为 cwd 执行，源码只作为 `-S` 参数；
  打补丁使用 `patch -d <源码目录>`，不把 cwd 切进上游源码树。
- 所有 Python 调用都带 `-I`（隔离模式）。

## 输出布局

构建完成后恢复以下工作树路径（`--check` 逐一核对）：

| 路径 | 内容 |
|---|---|
| `engine/.cache/host-cmake/bin/cmake` | 宿主 CMake 4.5.2（Mach-O arm64） |
| `engine/.cache/host-cmake/bin/ctest` | 宿主 CTest 4.5.2（Mach-O arm64） |
| `engine/.cache/host-cmake/bin/ninja` | 宿主 Ninja 1.13.2（Mach-O arm64） |
| `engine/.cache/host-cmake/share/**` | 宿主 CMake 资源与补全文件（Modules、Templates、Help 等） |
| `android/prebuilts/jniLibs/arm64-v8a/libzccmake.so` | Android CMake 4.5.2（stripped PIE ELF） |
| `android/prebuilts/jniLibs/arm64-v8a/libzcctest.so` | Android CTest 4.5.2（stripped PIE ELF） |
| `android/prebuilts/jniLibs/arm64-v8a/libzcninja.so` | Android Ninja 1.13.2（-g0，16KB） |
| `android/prebuilts/cmake/share/cmake-4.5/**` | 运行时资源（Help、Modules、Templates） |
| `android/prebuilts/cmake/doc/cmake-4.5/**` | 上游 12 份许可 + 5 份 bundled 组件许可 |
| `android/prebuilts/cmake/doc/ninja-1.13.2/**` | `COPYING` 与 Android shell 补丁 |
| `android/prebuilts/cmake/share/zcode-cmake/**` | 仓库维护的工具链配置（构建不覆盖） |
| `engine/out/cmake-runtime.zip` | 由 `tools/pack-cmake-runtime.py` 生成的确定性运行时包 |
| `engine/out/cmake-runtime.sha256` | 运行时包 SHA-256 |

Android 三个 ELF 产物本质是 PIE 可执行文件，按 `jniLibs` 规则改成 `lib*.so` 文件名，
不要 `dlopen`，由 App 的 `files/bin` 软链直接执行。构建结束会调用
`python3 -I tools/jni-manifest.py` 更新原生库校验清单。

## `--check` 核对内容

`--check` 只读、不联网、不重建；缺少任何必需文件都会明确失败并列出原因：

- 补丁文件存在、SHA-256 匹配、含修改声明与许可说明，且不含研究目录路径或个人路径。
- 宿主 bin：存在、可执行、SHA-256 固定、Mach-O arm64；实际执行 `--version` 核对
  CMake 4.5.2 / CTest 4.5.2 / Ninja 1.13.2；`share` 资源树哈希固定。
- Android 三个 ELF：SHA-256 固定、ELF64 小端 AArch64 PIE、`PT_INTERP=/system/bin/linker64`、
  全部 `PT_LOAD` 16KB 对齐、`DT_NEEDED` 恰好 `libc.so/libdl.so/libm.so`、无 RPATH/RUNPATH、
  无构建机路径、含版本与 `/system/bin/sh` 字符串；CMake/CTest 必须 stripped（无 `.symtab`、
  无 `.debug_*`），Ninja 无 debug 段并按既有产物保留 `.symtab`。
- 运行时资产：`share/cmake-4.5`、`doc/cmake-4.5` 树哈希固定；三项 `zcode-cmake` 文件存在；
  Ninja `COPYING` 哈希固定；Ninja 补丁含 Apache-2.0 与修改声明。
- `engine/out/cmake-runtime.zip`：存在、与 `.sha256` 一致、zip 完整、路径安全、不含 `bin/`、
  上游资源与资产源逐字节一致、必要条目齐全。
- 源码缓存（存在时核对，缺失会明确报错）：两个源码包 SHA-256 与归档成员安全、
  打补丁后的 CMake/Ninja 源码树哈希匹配。默认缓存完全未建立时跳过源码包核对并给出提示；
  传入 `--cache DIR` 或 `--require-source` 时要求源码缓存完整。

## 测试

不重新编译完整工具链即可做的检查：

```bash
# 脚本语法与 Python 语法
bash -n tools/build-cmake-toolchain.sh
python3 -I -c 'import sys; compile(open(sys.argv[1]).read(), sys.argv[1], "exec")' tools/build-cmake-toolchain.py

# 现有产物的完整静态核对
tools/build-cmake-toolchain.sh --check

# 小规模自测：语法、补丁洁净度、缺失输出失败、--verify-archive 拒绝坏包、
# 宿主 CMake/CTest/Ninja 临时工程 smoke（不联网、不触碰源码缓存、不写工作树）
tools/cmake/tests/test-build-cmake-toolchain.sh
```

## 已知边界

- 只支持 macOS arm64 宿主；只构建 Android arm64-v8a / API 29；32 位 ABI 未支持。
- 只支持 Ninja 生成器；Unix Makefiles 生成器未适配。
- 未构建 CPack、ccmake、cmake-gui；debugger 关闭；OpenSSL/TLS 关闭。
- `--check` 与自测不执行 Android 二进制，也不操作设备或模拟器；真机运行需另行验收。
- `engine/out/cmake-runtime.zip` 的生成依赖仓库现有 `tools/pack-cmake-runtime.py`，
  原生库清单依赖 `tools/jni-manifest.py`。
