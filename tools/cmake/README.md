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

## 默认目标 API 29 与 GCC UBSan trap（仓库维护层）

改动只落在仓库维护的包装器、shell 函数与 `share/zcode-cmake` 里；上游 CMake/Ninja 源码补丁与二进制不变。

### 默认目标 API 29（minSdk 一致性根因修复）

随包 GCC 16.2.0（`libzcgcc.so` / `libzcgpp.so`）configure 虽带 `--with-android-version-min=29`，但驱动 extra-options 钩子
在展开的选项里没看到 `-mandroid-version-min=` 时，会读 `__system_property_get("ro.build.version.sdk")`（读不到才回落 `"29"`）
追加到选项尾部——在 API 34 设备上不加参数就把产物按 API 34 编（已在二进制 `0x139a04` 处反汇编核实）。钩子还逐个校验每个
`-mandroid-version-min=` 值必须是 `10`–`99` 的两位数字（否则 `invalid platform version: %qs`），并在有显式值时不追加属性值。

因此默认 API 29 统一落在四处：
- shell `gcc` / `g++` 函数（`engine/gcc-tools.mjs`）：`zc_gcc_has_version_min` 检查 argv 与 `@rsp`，没有显式值时才补 `-mandroid-version-min=29`；
- `ZCODE_GCC_FLAGS`（`engine/gcc-tools.mjs` 与 `engine/cli/builtin-tools.mjs` 的 `builtinGccFlagsForFiles` 同式，
  `guard-rules.cjs` 给 builtin `make` 注入的也是这同一份）：固定包含 `-mandroid-version-min=29`；
- CMake `zc-gcc` / `zc-g++`（`tools/native/zcode-gcc-wrapper.c` → `libzcwrap.so`）：检查 argv 与响应文件（支持引号、反斜杠、
  嵌套 `@` 最多 4 层、64 MiB 总扫描字节上限），用户没显式给时才补 `-mandroid-version-min=29`。

因为补上条件统一是「用户完全没给」，GCC 展开后命令行始终只有一个 `-mandroid-version-min=`，避免
`%{mandroid-version-min=*: -D...=%*}` 按匹配项重复展开成宏重定义。用户显式 `-mandroid-version-min=N`（更高 API 属于显式
opt-in）原样透传给驱动校验，产物最低运行 API 随 N 提高；旧产物不被修改，默认 API 29 产物可在 API 29–34+ 运行。
Makefile 里要改 API 用 `override CFLAGS := $(filter-out -mandroid-version-min=%,$(CFLAGS)) -mandroid-version-min=34` 这类替换，
避免与 `$(ZCODE_GCC_FLAGS)` 叠加出两个值。

### `zcode_enable_sanitizer` / `zcode_add_trap_test`

接口在 `share/zcode-cmake/ZCodeHelpers.cmake`（`zcode-toolchain.cmake` 自动 include）：

- `zcode_enable_sanitizer(<target> undefined-trap)`：显式 per-target opt-in。向 target 的 `PRIVATE COMPILE_OPTIONS`
  （C/C++ 通用）与可链接类型的 `PRIVATE LINK_OPTIONS` 追加 `-fno-sanitize=all -fno-sanitize-trap=all -fsanitize=undefined -fsanitize-trap=undefined`。
  依据上游 GCC 16.2 `opts.cc` / `gcc.cc`：`-fsanitize=` 与 `-fsanitize-trap=` 分别改 `flag_sanitize` 与 `flag_sanitize_trap` 两个独立掩码；
  链接 spec 的 `%:sanitize(undefined)` 条件是 `(flag_sanitize & ~flag_sanitize_trap & (SANITIZE_UNDEFINED | SANITIZE_UNDEFINED_NONDEFAULT)) != 0`。
  先清空两个掩码再只开 `undefined` 并 trap，链接计划不含 `-lubsan`，也不被之前的非 trap sanitizer 或 `@rsp` 内容拖累。
  结果只写 target 属性（`ZCODE_SANITIZER_MODE` / `ZCODE_SANITIZER_FLAGS`），不写 CACHE、不改 `CMAKE_<LANG>_FLAGS`、不影响兄弟目标与
  `try_compile`/`try_run`；用户 `option()` 关闭后重配置同一 build 目录即清理干净。重复调用幂等；非法模式/目标配置期 `FATAL_ERROR`。
- `zcode_add_trap_test(<test> <target> [args...])`：生成 CTest 测试，经 `cmake -P` + `execute_process`（带目标
  `CROSSCOMPILING_EMULATOR`，即工具链下的 `zc-run`）运行产物，断言 `RESULT_VARIABLE` 为 `SIGTRAP` 且无运行库报告文本。
  不依赖 `WILL_FAIL`（`WILL_FAIL` 不反转信号死亡）。未构建产物、正常退出、SIGABRT/SIGSEGV 都判失败。
- 边界：只用现有 GCC trap；不改 `run.c`/`guard.c`/`LD_PRELOAD`；无 `libubsan`；不承诺 `vptr`（trap undefined 会禁用 vptr，
  `-fsanitize-trap=vptr` 被 GCC 拒绝）或 ASan 级堆 UAF；无报告文本（不要匹配 `runtime error`）。
  `try_run` 不继承 target opt-in；显式带 trap 编译的 `try_run` 得到 `compile=TRUE`、运行变量 `FAILED_TO_RUN`（输出含 `SIGTRAP`）；
  `try_run` 的 `CMAKE_FLAGS "-DCMAKE_C_FLAGS=..."` 会被 `try_compile` 自身 `-DCMAKE_C_FLAGS` 盖掉，传 flag 用 `COMPILE_DEFINITIONS`。
- 独立脚本请保留/导出 `ZCODE_PROJECT_DIR`（引擎给模型命令已设）：缺失时 `try_compile` 子 cmake 按 `CMakeTmp` 算出不同项目哈希，
  可能因继承父进程 `FETCHCONTENT_BASE_DIR` 被 `zcode-project-env` 判越界。

### GDB T3 结构化接口（真机执行留给主线）

`tools/lib/gdb-trap-t3.mjs`（纯离线测试 helper，只供测试与验收脚本引用，不随 `engine/gdb` 打进生产引擎包）提供：
- `gdbT3FixtureSource()` / `gdbT3FixtureInfo()`：`-g -O0` 夹具源码与从标记算出的断点行、trap 行；
- `buildGdbT3Plan({ target, sourceFile, args? })`：只由现有 16 个白名单 `gdb_*` 工具组成的分步计划
  （`gdb_start` → `gdb_break` → `gdb_continue`（断点）→ `gdb_continue`（预期 SIGTRAP）→ `gdb_backtrace` → `gdb_stop`），
  附带编译参数与清理工具；`validateGdbT3PlanInputs` 用 `protocol.mjs` 真实 validator 校验每一步；
- `evaluateGdbT3Run(plan, records, { executedOnAndroidDevice })`：核对断点命中、`signal-received` + `SIGTRAP` + 源码行/文件与回溯。
  只要没传 `executedOnAndroidDevice: true` 或任一步不符，`deviceVerification` 都是 `"pending-real-device"`、`realDeviceVerified` 为 `false`。
  它不开新 MCP 工具、不开任意 MI/shell/attach、不放松 `ptrace`/`LD_PRELOAD`；Mac 测试通过不等于 T3 真机通过。

### 项目缓存 `choose_cache_path` 别名补丁的评估（结论：不带入）

调研交接包里的 `respell_alias_like` 补丁只处理 `/data/user/0` 与 `/data/data` 互换：
- 正常引擎命令由 `engine/project-tools.mjs` 提供 `ZCODE_PROJECT_DIR`，且工具链第一次配置后把 `zcode-project-env` 输出的
  缓存路径（按 `files` 同一拼写生成）`FORCE` 写进 `CMakeCache.txt`，后续重配置读的缓存候选与 `--files` 本来就是同一拼写；
  Q25 T8 初次失败的根因已核实是测试环境漏传 `ZCODE_PROJECT_DIR`，不是该别名路径缺陷。
- 补丁写死了 user 0 两个别名：对 `/data/user/10` 等多用户目录与 `/data/user_de/0` 不通用，`like_prefix` 默认回落 `/data/data`
  在多用户语义下没有价值；设备端也未验证（交接包里的设备实验脚本因变量未定义而自披露无效）。
因此本版不改 `zcode-project-env.c`、不重编 `libzcprojectenv.so`；改为在文档里明确独立脚本带 `ZCODE_PROJECT_DIR` 的约定。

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

# 默认 API29 / GCC UBSan trap / CTest SIGTRAP / 参数与链接计划 / NDK ELF 专项
node tools/test-sanitizer-trap.mjs
# GDB T3 结构化计划与判定器离线测试（不代表真机 T3 通过）
node tools/test-gdb-trap-t3.mjs
# 既有 GCC / CMake / builtin / 原生指纹 / JNI 清单核对
node tools/test-gcc-tools.mjs
node tools/test-cmake-tools.mjs
node tools/test-builtin-tools.mjs
bash tools/build-native.sh --check
python3 -I tools/jni-manifest.py --check
python3 -I tools/pack-cmake-runtime.py --check
```

`tools/pack-cmake-runtime.py` 默认写模式只重打 `engine/out/cmake-runtime.zip`（与 `.sha256`），写入前先核
`android/prebuilts/cmake-manifest.sha256` 与当前资产源一致，绝不覆写该固定清单；清单缺失或不一致直接失败。
资产源有意变更时，由维护者显式运行 `python3 -I tools/pack-cmake-runtime.py --update-manifest` 更新固定清单。
T3 计划与判定 helper 已移到 `tools/lib/gdb-trap-t3.mjs`，不进入 `engine/gdb/` 与生产引擎包。

## 已知边界

- 只支持 macOS arm64 宿主；只构建 Android arm64-v8a / API 29；32 位 ABI 未支持。
- 只支持 Ninja 生成器；Unix Makefiles 生成器未适配。
- 未构建 CPack、ccmake、cmake-gui；debugger 关闭；OpenSSL/TLS 关闭。
- `--check` 与自测不执行 Android 二进制，也不操作设备或模拟器；真机运行需另行验收。
- `engine/out/cmake-runtime.zip` 的生成依赖仓库现有 `tools/pack-cmake-runtime.py`，
  原生库清单依赖 `tools/jni-manifest.py`。
