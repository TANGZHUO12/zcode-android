---
name: c-go-projects
description: 在这台安卓手机上写、编译、运行 C/C++（cc / tcc、gcc / g++、CMake / Ninja / CTest、Makefile）和 Go（go build、gofmt、go vet、go-run / go-test）时用；说明能编/能跑什么、不支持什么。写 C 可用受控 GDB（16 个 gdb_* 工具，内置 GCC -g -O0、不 strip、只调自己启动的内置 bionic .so）。写 Rust 用 Rust（外置）见 cli-rust。
---

# 写 C / C++、用 Go

**先分清两件事：内置编译器编的是安卓产物，给不了外置工具；给外置工具编 C 库要用 `zc-tool cc`。**

- 内置 `cc` / `tcc` / `gcc` / `g++` 是安卓版编译器（target `aarch64-linux-android`，bionic 头），编出来的是**安卓程序 / 共享库**（`./程序` 由 `zc-run` 接管、打包进 APK）——**不能给外置 glibc 工具加载**（它们要 glibc 2.31 / 2.41 的库，`DT_NEEDED` 和 ABI 都对不上）。
- 给外置工具（R / 外置 Python / JDK / C# / Dart 等）编纯 C 库用内置 GCC 的另一个模式：**`zc-tool cc <工具名> …`**（换 glibc 的头、`-nostdinc`、`-shared -nostdlib`，产物零依赖、由宿主 `dlopen`）。用法见下面「六、给外置工具编 C 库」和 `cli` 技能。
- 外置工具里**不要**直接调 `gcc` / `cc` / `g++`，也不要用 `zc-tool builtin gcc`——`builtin` **永久不放行 gcc 全家**（ABI 不通 + 整机护栏下跑编译器风险高）。要用内置命令只放行第一批 10 个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`），其余走模型转递（见 `cli` 技能）。

这台手机上有三套：

- **GCC 16.2.0**（`gcc`、`g++`）：GNU 的正式编译器，C17、C++17、`-O2`、as/ld/ar 全套，随安装包带。
  **编出来的程序不能直接执行**（安卓不让 App 执行数据目录里的文件），要编成共享库用 `zc-run` 跑（这里说的是这三套编出来的安卓程序，外置 Rust 编的不在此列，见下）。
- **TinyCC**（`cc`、`tcc`）：秒级编译，适合小 C 程序、改一下看一眼。**写 `cc`**：它是垫片，编出来的「程序」是导出了 `main` 的共享库，
  `./程序` 由 `zc-run` 接管。**直接叫 `tcc` 时是原样转给 TinyCC 本体**，链接出来的是普通可执行文件，手机上跑不了——
  `tcc` 只适合 `-c`（编目标文件）。
  `gcc` 这个名字 1.6.0 起属于 GNU GCC，不再是 TinyCC 的别名。
- **Go**（`go`、`gofmt`）：能编、能格式化、能做静态检查；原生程序跑不了，要看运行就编 wasm 用 `go-run` / `go-test`。

Rust 不在这三套里：要写 Rust 用外置 Rust（「设置 → CLI」里装，见 `cli-rust` 技能）；它编出来的程序走的是另一条路，能不能跑以 `cli-rust` 里写的为准。

C# 也不在这三套里：要写 C# / `.csproj` / `.sln` 工程用外置 C#（「设置 → CLI」里装「C#（外置）」，见 `cli-dotnet` 技能）；它编出来的程序可以在当前工作区里直接跑，以 `cli-dotnet` 里写的为准。

选哪套：C++ 或要 `-O2` / 严格 C17 → `gcc` / `g++`；小 C 程序想 `./程序` 直接跑 → `cc`（不是 `tcc`，见下面）；
C 项目要跑测试、要快 → 先用 `cc`，最后用 `gcc` 出正式产物。

## 一、GCC / G++：正式编译

### 有什么

- `gcc`、`g++` 是 shell 函数，自动带 5 个路径参数（数据在 `files/gcc/<sha 前 16 位>/`，不在 PATH 上；目录名是工具包内容的 sha256，
  不是版本号）和默认目标参数 `-mandroid-version-min=29`。**直接写名字，别手写 -B / --sysroot**：

      gcc -O2 -Wall hello.c -c              # 目标文件
      gcc -O2 -Wall a.c b.c -lm -o 程序      # 链接（产物是普通可执行文件，手机上不能直接跑）
      g++ -std=c++17 -O2 -pthread main.cpp -c
      g++ --version                          # gcc (GCC) 16.2.0

- 编译耗时和峰值内存这台手机没有记录，**要自己量**：`time gcc …` 看耗时；编的时候另开一条命令读 `/proc/<pid>/status` 的 `VmHWM`
  （pid 是 cc1 / cc1plus 的进程号，用 `ps -A` 找）。C 很轻；C++ 慢一些，工程大就按分钟算。
  长编译在 App 的前台服务里跑（引擎本来就是），不用管。
- 产物是 arm64 的安卓程序（bionic），只能给这台手机（或同架构手机）用；不能给电脑编，**也不能给外置 glibc 工具加载**（要那种库用 `zc-tool cc`，见第六节）。

### 一定要编成共享库才能在手机上跑

普通 `gcc hello.c -o 程序` 链接出来的可执行文件在数据目录里执行会被系统拒绝。要给 `zc-run` 跑，用这一段
（`-shared -fPIC -nostartfiles -Wl,-e,main`；`zc-run` 加载后调用 `main`，参数 / 退出码 / 中文输出都正常）：

    # C：-lgcc -lc 就够（别写 -legcc：它会引入对 libegcc.so 的运行时依赖，要靠 zc-run 的 LD_LIBRARY_PATH 才找得到）
    gcc -shared -fPIC -nostartfiles -Wl,-e,main hello.c -o hello.so -lgcc -lc
    zc-run ./hello.so 参数1 参数2

    # C++：推荐静态运行库，产物不需要额外的 .so
    g++ -shared -fPIC -nostartfiles -Wl,-e,main -static-libstdc++ -static-libgcc \
        -Wl,--defsym,__dso_handle=0 hello.cpp -o hello.so -pthread
    zc-run ./hello.so 参数1 参数2

- `-Wl,--defsym,__dso_handle=0` 是 `-nostartfiles` 下必须的，不加就是 `undefined reference to '__dso_handle'`。
- 全局构造函数 / 析构函数、`std::runtime_error` 异常、iostream 在 `zc-run` 下都正常（真机验过）。
- 动态链接 C++ 运行库（不加 `-static-libstdc++`）：`zc-run` 函数会把安装库目录加进 `LD_LIBRARY_PATH`（`libestdc++.so`、
  `libegcc.so` 在那里）。这条没在真机上验过；不生效时把 `libestdc++.so`、`libegcc.so` 拷到产物同目录，链接加
  `-Wl,-rpath,'$ORIGIN'`。
- 拿不准就用 `-static-libstdc++`。

### 默认目标 API 29 与 UBSan trap（显式 opt-in）

App `minSdk` 是 29，但随包 GCC 驱动在没看到 `-mandroid-version-min=`（含 `@响应文件`）时会读设备 `ro.build.version.sdk` 追加目标（API34 设备会编成 34，即使 configure 写了 `--with-android-version-min=29`）。因此 shell `gcc`/`g++` 函数、`ZCODE_GCC_FLAGS`（含 builtin `make` 注入的那份）、CMake 的 `zc-gcc`/`zc-g++` 包装器统一默认补 `-mandroid-version-min=29`：`__ANDROID_MIN_SDK_VERSION__`/`__ANDROID_API__` 都是 29、链接按 API29，API29 产物在 API29–34+ 都能运行，旧产物不受影响。用户显式传 `-mandroid-version-min=N`（含 `@rsp`）时不再补 29，原样交驱动校验（驱动只收 10–99 两位数字，否则报 `invalid platform version`）；显式更高 API 是用户主动 opt-in，`N>29` 的产物最低只能跑在 API ≥ N 的设备上，不能当全设备兼容产物。

内置 GCC 有 UBSan 插桩但**不带 `libubsan` 运行库**。本版唯一开放、显式 opt-in 的 sanitizer 是钉死这一组的 trap 模式：

    # C：触发默认组 UB（如有符号溢出、移位越界、整数除零、空指针等）时 SIGTRAP；正常样本照常跑
    gcc -O2 -g -fsanitize=undefined -fsanitize-trap=undefined -shared -fPIC -nostartfiles -Wl,-e,main ub.c -o ub.so -lgcc -lc
    zc-run ./ub.so      # 正常退出码 0；触发 UB 被 SIGTRAP 杀死（shell $?=133），没有任何报告文字
    # C++：同样把 trap 参数加到 g++ 共享库配方（含静态运行库与 __dso_handle）：
    g++ -O2 -g -fsanitize=undefined -fsanitize-trap=undefined -shared -fPIC -nostartfiles -Wl,-e,main -static-libstdc++ -static-libgcc -Wl,--defsym,__dso_handle=0 ub.cpp -o ubxx.so -pthread -lc
    zc-run ./ubxx.so

- **参数必须钉死成这一组**：省略 `-fsanitize-trap=undefined` 或额外开未 trap 的检查（如 `-fsanitize=undefined,float-divide-by-zero`），链接行都会加 `-lubsan` 并报 `cannot find -lubsan`；后加 `-fno-sanitize-trap=undefined` 也会把 `-lubsan` 拉回来。
- **边界**：只承诺默认 `undefined` 组的 trap 检查；**不检查 `vptr`**（trap undefined 会禁用 vptr，`-fsanitize-trap=vptr` 被驱动拒绝），**不做 ASan 那种堆 UAF / 堆越界检测**（`object-size` 只管静态可知大小的边界）；触发时只有信号 `SIGTRAP`、**没有 `runtime error:` 等 sanitizer 报告文本**，判据看信号/退出码（`zc-run`/`./x.so` 退出码 133），不要拿 grep 文字当判据。
- **不提供的 sanitizer**：不提供 ASan / HWASan / TSan / LSan / MSan，也不提供不带 trap 的完整动态 UBSan 或 minimal UBSan（要运行库或 Clang，本版不进包）；不需要也不改 `LD_PRELOAD`、`guard.c`、`run.c` 或护栏顺序。

### Makefile

`gcc` / `g++` 是函数，传不进 make 起的 `/system/bin/sh`。把 5 个路径参数（外加默认 `-mandroid-version-min=29`）换成环境变量 `ZCODE_GCC_FLAGS`：引擎启动时把与函数同源的 `ZCODE_GCC_FLAGS` 放进进程环境（`prepareGccTools().env` 合并进 `process.env`），函数文件 `~/.zcode/gcc-tools.sh` 也同源导出：

    CC = gcc
    CFLAGS = -O2 -Wall $(ZCODE_GCC_FLAGS)
    LDFLAGS = $(ZCODE_GCC_FLAGS)

    CXX = g++
    CXXFLAGS = -std=c++17 -O2 -pthread $(ZCODE_GCC_FLAGS)

注意：这样 `make` 出来的是普通可执行文件，**编得过但跑不了**。要跑就把链接那一步改成上面的共享库写法，测试也用 `zc-run`（比如 `make test` 的配方写 `zc-run ./测试.so`）。`LDFLAGS` 也带上 `$(ZCODE_GCC_FLAGS)` 让链接同带默认 API；要显式换更高 API 时用 `filter-out` 替换而不是叠第二个值（避免宏重定义）：

    override CFLAGS := $(filter-out -mandroid-version-min=%,$(CFLAGS)) -mandroid-version-min=34
    override LDFLAGS := $(filter-out -mandroid-version-min=%,$(LDFLAGS)) -mandroid-version-min=34

**外置工具里的 `make`（`zc-tool builtin make`）**：`builtin` 只放行第一批 10 个内置命令，`make` 在里面（`git` / `node` / `jq` / `rg` / `tree` / `patch` / `zip` / `xz` / `7zz` 也在）；它跑的是**整机护栏**（比工具窄权限宽）、白名单不是隔离。普通外置工具进程的环境过白名单，`ZCODE_GCC_FLAGS`（连同 `ZCODE_BUILD_TOOLS_*`、`GOROOT` 等）会被剥掉；但 `zc-tool builtin make` 不同：**guard-rules 会把同一套 `ZCODE_GCC_FLAGS` 注入它的固定规则环境**，而且它的 `PATH` 有 `files/bin`，Makefile 里 `CC = gcc` 能找到内置 GCC 并带上同样的 5 个路径参数。不过它编出来的仍是 **bionic 安卓产物**，不能给外置 glibc 工具加载；外置 glibc 库仍走 `zc-tool cc`（见第六节），或者把编译步骤交给模型自己在 shell 里做（转递）。`gcc` / `cc` / `g++` 函数不进 builtin，`builtin` **永久不放行**内置 `gcc` 全家。

### 静态库、汇编、查看产物

    ar rcs libfoo.a a.o b.o      # 自带的最小版 ar（tools/native/ar.c，GNU 归档格式），GCC 编的 .o 能用
    gcc-ar rcs libbar.a c.o      # 想用 binutils 的 ar 时（binutils 的 ranlib 叫 gcc-ranlib）
    gcc -S hello.c               # 汇编
    gcc -c hello.s -o hello.o    # .s / .S 都能编（TinyCC 不行）
    nm hello.o                   # 看符号
    strip hello.so               # 去调试信息

`ar` 和 `gcc-ar` 二选一即可，别把同一个库混着改。`ranlib` 是自带 ar 的另一个名字，对已经建好的库是**空操作**
（`rcs` 里的 `s` 已经写好符号索引了）；要 binutils 版的用 `gcc-ranlib`。

### 不能做什么

- **产物不能直接 `./程序`**：`Permission denied`、退出码 126。用 `zc-run`（见上）或者打包成 APK。
- **产物不能给外置工具加载**：编出来的是安卓 bionic 的 .so / 可执行文件；外置 R / Python / JDK / C# / Dart 是 glibc 进程，加载会失败。给它们编库用 `zc-tool cc`（第六节）。
- **只能编 arm64 安卓**：没有 x86 / 电脑版。
- **没有 LTO、OpenMP；sanitizer 只开放显式 opt-in 的 UBSan trap**：`-flto`、`-fopenmp` 不可用；裸 `-fsanitize=undefined`（不 trap）或 ASan 等会缺运行库失败；只用上面钉死的 trap 参数或 CMake 的 `zcode_enable_sanitizer(<target> undefined-trap)`，并行用 `std::thread` / `pthread`。
- C++ 是 libstdc++（`libestdc++`），不是 libc++；模板报错里的路径是 GCC 的。
- 头文件是安卓 bionic，不是 glibc：`<bits/...>` 之类 glibc 私有头没有，`/usr/include` 那些也不存在。
- 编译很吃内存：同时开几个 `g++` 可能被系统杀；C++ 大文件一次编一个。

## 二、TinyCC：小 C 程序直接跑

**写 `cc`**：它是垫片（`libzccc.so`，`tools/native/cc.c`），把 gcc 风格的调用翻成 tcc 能懂的，链接时套上
`-shared -fPIC -nostartfiles`，编出来的「程序」是导出了 `main` 的共享库，护栏会把它交给 `zc-run` 加载，所以 `./程序`
看着和普通程序一样：

    cc -c a.c
    cc -o 程序 a.o b.o -lm
    ./程序
    ar rcs libfoo.a a.o          # 同一套 ar

- **`tcc` 不要拿来出可执行程序**：直接叫 `tcc` 时，垫片只是把参数原样转给 TinyCC 本体（`libtccbin.so`），
  链接出来的是普通可执行文件，手机上跑不了（`Permission denied`）。`tcc` 只适合 `-c`（编目标文件）这类用法。
- 支持 C99（大部分 C11）、多文件、头文件、`math.h`、静态库、Makefile。
- **不能编 C++**、不能编汇编；不做优化（`-O2` 被忽略），产物比 GCC 慢。
- 报 `Permission denied` 时（「命令行增强保护」被关了，`./` 没有被接管）用 `zc-run ./程序`。

## 三、CMake / Ninja / CTest（1.7.6 内置）

`cmake`、`ninja`、`ctest` 是随安装包带的正式程序（CMake 4.5.2、Ninja 1.13.2），也是模型 shell 里的函数：
函数只负责补默认参数，真正的构建规则由 CMake + 内置 GCC 完成。首版只支持 **Ninja 生成器** 和安卓 arm64/bionic，
不支持 CPack、ccmake/cmake-gui、Gradle `externalNativeBuild` 自动接入，也不支持外置 glibc 工程的自动原生扩展。

### 配置与构建

    cmake -S . -B build -G Ninja        # 配置；函数已默认加 -G Ninja、受保护工具链、稳定 ninja
    cmake --build build                  # 构建；并行预算由函数自动注入
    zc-run build/hello.so 参数1 参数2    # 普通 add_executable 产物是导出 main 的共享库，由 zc-run 跑
    ctest --test-dir build --output-on-failure
    ninja -C build test                  # 也走正式的 CTest + zc-run emulator
    ninja -C build clean                 # 清理构建产物（不要删用户源码和 build 目录之外的路径）

- **在 CMake 自定义命令里调内置 Poppler（`pdftotext` / `pdftoppm` / `pdfinfo`）**：它们是随 App 带的 bionic 命令，不走 `zc-tool`，也不在 `zc-tool builtin` 名单（调了返回 126）。配置时把真实入口传进缓存，例如 `cmake -S . -B build -DPDFTOTEXT_EXE="$(command -v pdftotext)"`；`CMakeLists.txt` 用 `add_custom_command(OUTPUT out.txt COMMAND "${CMAKE_COMMAND}" -E make_directory "${CMAKE_CURRENT_BINARY_DIR}" COMMAND "${PDFTOTEXT_EXE}" -layout in.pdf out.txt DEPENDS in.pdf VERBATIM)`，先 `-E make_directory` 建输出父目录，多页预期文件写进 `BYPRODUCTS`。
- wrapper 在子进程内自己固定 `ZCODE_POPPLER_DATA` / `FONTCONFIG_*` / `XDG_CACHE_HOME`（缓存在 App 专用 `cache/poppler-fontconfig`，不是项目级 CMake 依赖缓存），无需调用方导出变量；输入输出都走项目普通文件。Poppler 自带页数（≤50）/DPI（≤600）/像素/输出字节上限、暂存后发布与失败回滚、超时进程组（60s/120s）和 RSS 限制，拒绝 `-upw`/`-opw` 密码参数（详见 `documents` 技能）；自定义命令失败要让 Ninja/CMake 如实报错，不要加忽略错误的前缀。

- `cmake` 配置默认注入 `-DCMAKE_TOOLCHAIN_FILE=<files>/share/zcode-cmake/zcode-toolchain.cmake` 和
  `-DCMAKE_MAKE_PROGRAM=<files>/bin/ninja`；**不用自己写路径，也不要换成宿主编译器/其它工具链**。
  用户显式 `-G Ninja` / 同一个受保护工具链/稳定 ninja 不会重复加；换成别的生成器/工具链会被拒绝。
- `--version`、`--help`、`-E`、`-P`、`--install` 等原样透传，不会误加工具链。
- `add_executable(foo ...)` 默认产物是 `foo.so`（`-shared -fPIC -nostartfiles -Wl,-e,main`），用 `zc-run` 运行；
  普通 `add_library(SHARED)` 保持正常共享库规则；`zcode_add_jni_library(target ...)` 默认输出到
  `<项目根>/jniLibs/arm64-v8a/`（`zc build` 只扫项目根 `jniLibs`，可直接打包进 APK）；
  要输出到 Gradle 的 `app/src/main/jniLibs/arm64-v8a` 时显式传 `-DZCODE_JNI_OUT_DIR=<绝对路径>`（或在包含
  `ZCodeHelpers.cmake` 前设置该变量），不要改默认目录。
- C/C++ 可执行目标和共享库都带 `-static-libgcc`，C++ 另外带 `-static-libstdc++`；工具链过滤掉 ZCode 的隐式
  `gcc_s`/`gcc_s_asneeded`，产物不依赖未随 APK 打包的 `libegcc.so`/`libestdc++.so`。C++ 可执行目标还带 `__dso_handle=0`
  和 `-pthread`；所有目标按 16KB 页对齐链接（`-Wl,-z,max-page-size=16384`）。`try_run` / `add_test` / 自定义命令经
  `CMAKE_CROSSCOMPILING_EMULATOR=files/bin/zc-run` 真实执行，成功、失败、超时和退出码都如实回报，不伪造成功。
- 编译器由工具链固定到稳定入口 `files/bin/zc-gcc` / `zc-g++`（包装器默认补 `-mandroid-version-min=29`），sysroot、find 根和安装前缀都已收在工作区/稳定视图；
  `find_package` / package registry 不读宿主全局注册表。
- `CMAKE_BUILD_TYPE=Debug` 在当前规则里默认只追加 `-g`，没有显式 `-O` 时 GCC 默认就是 O0；需要把调优参数写死在构建记录里时，显式传 `CMAKE_C_FLAGS_DEBUG` / `CMAKE_CXX_FLAGS_DEBUG` 为 `-g -O0`，不要把“Debug”字样当成参数证明。

### CMake UBSan trap：`zcode_enable_sanitizer`（默认目标完全不变）

`ZCodeHelpers.cmake`（工具链已自动 include）提供显式 opt-in 接口，**不调用它的旧目标 flags 和产物完全不变**：

    option(ENABLE_UB_TRAP "为选定目标开启 UBSan trap" OFF)
    add_executable(ub_test ub.c)   # 产物 build/ub_test.so；假设参数 normal 正常退出、不带参数触发 UB
    if(ENABLE_UB_TRAP)
      zcode_enable_sanitizer(ub_test undefined-trap)
    endif()
    add_test(NAME ub_normal COMMAND ub_test normal)
    zcode_add_trap_test(ub_overflow_traps ub_test)   # 后面的参数原样传给被测程序
    # 然后：cmake -S . -B build -DENABLE_UB_TRAP=ON && cmake --build build && ctest --test-dir build --output-on-failure

- **接口与 flags**：只接受 `zcode_enable_sanitizer(<target> undefined-trap)`（其它模式、`address`/`vptr-trap`、不存在的 target、`IMPORTED`/`INTERFACE` 都配置期 `FATAL_ERROR`，重复调用幂等）。向目标 `PRIVATE COMPILE_OPTIONS`（C/C++ 通用）追加 `-fno-sanitize=all -fno-sanitize-trap=all -fsanitize=undefined -fsanitize-trap=undefined`；`EXECUTABLE`/`SHARED`/`MODULE` 同时加 `PRIVATE LINK_OPTIONS`，`STATIC`/`OBJECT` 只加编译参数（链静态库的下游目标若也要 trap 需各自 opt-in）。
- **为何不拉 libubsan 与顺序覆盖**：GCC 的 `flag_sanitize` 与 `flag_sanitize_trap` 是两个独立掩码，链接 spec 只在 `flag_sanitize & ~flag_sanitize_trap` 含未 trap 检查时才加 `-lubsan`。四元组先清空两个掩码再只开 undefined 并 trap，排在 `CMAKE_<LANG>_FLAGS`、`LINK_FLAGS`、调用前的 `target_*_options` 和这些位置里的 `@rsp` **之后**，所以之前开了非 trap sanitizer 也会被压掉。调用 helper **之后**再追加的 `target_*_options`（含 `@rsp`）排在后面可显式覆盖：后加 `-fno-sanitize-trap=...` 或 `-fno-sanitize=all` 会关掉 trap（未 trap 检查随之重新拉运行库）；注意只后加 `-fsanitize=undefined` **不会**清 trap 位（undefined 仍 trap）。
- **重配置清理与全局 flags**：helper 不写 `CMAKE_C_FLAGS` 缓存或目录属性。用 `option()` 包住调用，`cmake -S . -B build -DENABLE_UB_TRAP=OFF` 重配置同一 build 目录后 helper 参数即从规则里消失（你自己写的其它 flags 原样保留），重建后不再 trap。反过来，不要把非 trap `-DCMAKE_C_FLAGS=-fsanitize=undefined` 放全局：CMake `project()` 的 `try_compile` 编译器自检也用 `CMAKE_C_FLAGS`，链接会拉 `-lubsan` 直接失败。
- **CTest 真实 SIGTRAP 断言**：直接 `add_test` 跑 trap 样本会报 `SIGTRAP***Exception:`（`ctest` 退出码 8），**`WILL_FAIL TRUE` 也不会判通过**（它只反转非零退出码，不反转信号死亡）。要断言「确实因 UB 收到 SIGTRAP」用 `zcode_add_trap_test(<test名> <target> [args...])`：它在 `cmake -P` 里用 `execute_process` 经目标 `CROSSCOMPILING_EMULATOR`（工具链下是 `zc-run`）运行产物，断言 `RESULT_VARIABLE` 恰为 `SIGTRAP` 且无运行库报告文本（须先 `cmake --build` 再 `ctest`；正常退出 0、`SIGABRT`/`SIGSEGV` 都判失败）。自写脚本断言也查 `RESULT_VARIABLE STREQUAL "SIGTRAP"`，不 grep 文字。
- **try_run / try_compile 边界**：target opt-in **不会传进 `try_compile`/`try_run`**，工程里只给个别目标开 trap 时普通 `try_run` 仍正常返回 `0`。显式让 `try_run` 被测程序带 trap（`COMPILE_DEFINITIONS` 传上述四元组列表）时是 **编译 `compile=TRUE`、运行变量 `FAILED_TO_RUN`**（输出变量里有 trap 前 stdout 和 `SIGTRAP`），不是数字退出码。也不要用 `try_run(... CMAKE_FLAGS "-DCMAKE_C_FLAGS=...")` 传 flag：`try_compile` 自己的 `-DCMAKE_C_FLAGS` 会盖掉它（实测 `run=0` 没插桩），传编译参数用 `COMPILE_DEFINITIONS` 或 `try_run` 前的目录 `CMAKE_C_FLAGS`（后者会影响后续 `try_compile`）。独立脚本调 CMake 也请保留/导出 `ZCODE_PROJECT_DIR`：缺失时 `try_compile` 子 cmake 按 `CMakeTmp` 算出不同项目哈希，可能因继承父进程 `FETCHCONTENT_BASE_DIR` 被 `zcode-project-env` 判越界。

### 并行预算与退出码

- 并行入口是 `files/bin/zcode-build-env`：复用当前 App 的后台 PSS 内存预算（设备内存 45%），输出 `0` / `1` / `2`；
  CMake 工具链用它决定 job pool 深度，`cmake --build` / `ninja` / `ctest` 函数和 `files/bin/ninja` wrapper 都按同一个结果注入 `-j`。
- 输出 `0` 表示连 1 路预算都不够，配置/构建会安全失败（exit 2），不会启动无界并行；读不到 `/proc` 或 helper 失败按保守 **1 路**；
  不接受 `ZCODE_BUILD_JOBS`、`CMAKE_BUILD_PARALLEL_LEVEL` 等环境变量抬高上限。
- 直接调用 `files/bin/ninja` 或 `$ZCODE_NINJA` 也不能绕过预算（入口是 wrapper，真 Ninja 仍在安装库目录）；
  `--version`/`--help`/`-t` 子工具原样透传。用户显式 `-j N` / `--parallel N` 优先，但非法值或超过预算会用退出码 2 拒绝开工。
- `zcode-build-env --explain` 里的 **`jobs` 才是最终并行路数**；`allowed` 是“两路是否获准”的原始判定（1 / 0 / -1），不是路数，脚本不要拿 `allowed` 当 `-j` 的值。
- 长构建用前台命令或放到后台任务并留日志；失败看第一条报错和退出码，不要靠手改 build.ninja / 产物。

### 项目级依赖与缓存

- 下载的源码/构建依赖归**当前项目依赖管理**：默认 `FETCHCONTENT_BASE_DIR` 为
  `<files>/home/.zcode/projects/<项目哈希>/cmake/fetchcontent`，`CPM_SOURCE_CACHE` 为
  `.../cmake/cpm`（设备上 `<files>` 就是 App 的 `files`，和 `~/.zcode/projects` 同一处）；目录里有 `project` 标记，
  项目哈希是 `ZCODE_PROJECT_DIR`（没有时用真实当前目录）归一化后的 SHA-256 前 16 位（`/data/user/0` 与 `/data/data`
  统一成 `/data/data`），和 Go/JDK 等工具的项目缓存同一个算法。工具链通过受保护的 `files/bin/zcode-project-env` 校验
  项目根、缓存桶、标记和软链；显式 `FETCHCONTENT_BASE_DIR`/`CPM_SOURCE_CACHE` 只允许当前项目桶 `cmake` 下的安全子目录，
  越界或软链会被拒绝。`ZCODE_PROJECT_DIR` 由环境保留，不要用构建目录或 `HOME` 顶替项目根；独立脚本也显式保留/导出它，保证 `try_compile` 子进程算出的项目桶一致。
- 两个项目互相隔离，不写全局包缓存/家目录缓存；清理统一在「设置 → 项目管理」里按项目清理（会保留 `project` 标记），
  不要自己 `rm -rf ~/.zcode/projects`。工具本体（CMake 资源、工具链文件）是受保护的 App 资产，模型不能改写。

### 独立脚本和升级

- `cmake` / `ninja` / `ctest` 是 shell 函数，脚本里用导出的稳定变量：
  `"$ZCODE_CMAKE" -S . -B build -G Ninja -DCMAKE_TOOLCHAIN_FILE="$ZCODE_CMAKE_TOOLCHAIN" -DCMAKE_MAKE_PROGRAM="$ZCODE_CMAKE_MAKE_PROGRAM"`；
  其它变量：`ZCODE_CTEST`、`ZCODE_NINJA`、`ZCODE_ZC_GCC`、`ZCODE_ZC_GXX`、`ZCODE_BUILD_ENV`、`ZCODE_PROJECT_ENV`、`ZCODE_CMAKE_SHARE`、`ZCODE_CMAKE_PREFIX`。
  首次配置时 CMake 的 Android 宿主检测会读 `$PREFIX/include/android/api-level.h`；`cmake-tools.sh` 顶层已把 `PREFIX` 导出成 `ZCODE_CMAKE_PREFIX`，
  脚本只继承导出变量也能配置成功（不要手动换成别的前缀）。脚本里不要回调宿主 `cmake`/`ninja`，缺工具/预算时按真实报错处理。
- 覆盖升级后旧构建目录仍可继续增量构建（CMake 缓存里都是 `files/bin`、`files/gcc/current`、`files/share` 稳定路径）；
  改过 CMakeLists 后 Ninja 会自动重新配置。GCC 大版本升级（16 → 17）或工具链路径异常时，删掉自己的 build 目录重新
  `cmake -S . -B build`（不要删源码；旧二进制/产物先确认是否需要保留）。
- 报错提示缺 CMake/Ninja 资源或工具链时，如实告诉用户安装包/资产未就绪，不要下载第三方 CMake 或退回宿主工具。

## 四、Go：能编、能查、能跑 wasm

### 有什么

- `go`、`gofmt` 在 PATH 上（Go 1.27，`go version` 看得到），标准库源码随安装包带。
- `go build`：交叉编译给电脑或服务器（`GOOS=linux GOARCH=amd64`）。给手机自己编原生程序跑不了。
- `gofmt -w .`、`go vet ./...`：直接在手机上跑。
- `go-run`、`go-test`：两个 shell 函数，把程序 / 测试编成 wasm，交给 App 自带的 Node（WASI）跑。
- 依赖走国内代理（`goproxy.cn`），纯 Go 的第三方依赖能编。

    go mod init 例子
    GOOS=linux GOARCH=amd64 go build -o 服务端 .
    gofmt -l .
    gofmt -w .
    go vet ./...

### 看运行：`go-run` 和 `go-test`

    go-run .                     # 编译当前目录的包，跑起来
    go-run . 参数1 参数2
    go-test ./...                # 跑这个工程的全部测试
    go-test -v ./...

它们用 `GOOS=wasip1 GOARCH=wasm` 编，再用 `node` 的 WASI 运行器跑。所以：

- **wasm 里没有网络**。
- **wasm 只能读写当前目录和 `$TMPDIR`**（护栏，不是 bug）。
- **不要直接写 `go test`**：它会去执行原生测试程序，手机上跑不了。用 `go-test`。
- 手机开着兼容模式（`--jitless`）时没有 WebAssembly，`go-run` 会明说。

### 依赖和缓存

- 下载的依赖和编译的中间结果**按项目分开**：`~/.zcode/projects/<项目>/go`，`<项目>` 是**项目根目录路径的 sha256 前 16 位**
  （不是项目名；子目录里的 `project` 文件记着它属于哪个项目）。清理在「设置 → 项目管理」。
- 不要自己删 `~/.zcode/projects`。
- `go.mod` 里的 go 版本比自带的工具链新会报错：把 `go` 那一行改低（比如 `go 1.27`），别让它下载工具链。

### 不能做什么

- **不能运行编出来的原生程序**：`./程序` 会 `Permission denied`（126）。用 `go-run`。
- **不支持 cgo**：`import "C"` 和需要 cgo 的包编不过。要 cgo 的工程不是这台手机的活。
- 只能编纯 Go 的工程。

### 写进脚本文件时

`go-run` / `go-test`、`gcc` / `g++` 是 shell 函数，只在模型的命令里有；`zc-run` 是自带程序，脚本里照写名字就行
（函数只是替它把安装库目录加进 `LD_LIBRARY_PATH`）。脚本里这样写：

    GOOS=wasip1 GOARCH=wasm go build -o "$TMPDIR/程序.wasm" .
    node "$ZCODE_ENGINE_DIR/go-wasi.mjs" "$TMPDIR/程序.wasm" 参数
    GOOS=wasip1 GOARCH=wasm go test -exec="node $ZCODE_ENGINE_DIR/go-wasi.mjs" ./...

    # GCC 的 5 个参数在脚本里直接用导出的变量（引擎启动时把同源变量放进进程环境，函数文件 ~/.zcode/gcc-tools.sh 同源导出）
    gcc $ZCODE_GCC_FLAGS -O2 -c hello.c
    g++ $ZCODE_GCC_FLAGS -std=c++17 -shared -fPIC -nostartfiles -Wl,-e,main \
        -static-libstdc++ -static-libgcc -Wl,--defsym,__dso_handle=0 hello.cpp -o hello.so -pthread
    zc-run ./hello.so

`go`、`gofmt`、`go vet` 在脚本里照写名字；只是脚本里没有按项目分缓存的包装。**注意 `ZCODE_GCC_FLAGS` 的来源与边界**：引擎启动时把与函数同源的 `ZCODE_GCC_FLAGS` 放进进程环境（`prepareGccTools().env` 合并进 `process.env`），函数文件 `~/.zcode/gcc-tools.sh` 也同源导出。普通外置工具进程（`cli_run` 或经启动器起的）的环境过白名单，`ZCODE_GCC_FLAGS`（连同 `ZCODE_BUILD_TOOLS_*`、`GOROOT` 等）会被剥掉；`gcc` / `g++` 本身也是 shell 函数，普通外置工具里调不到。但 `zc-tool builtin make` 由 guard-rules 注入同一套 `ZCODE_GCC_FLAGS` 且 `PATH` 有 `files/bin`，可以在 Makefile 里用 `CC = gcc` 调内置 GCC；它仍跑整机护栏、产物是 bionic，外置 glibc 库仍走 `zc-tool cc`。

### 出错了怎么办

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `gcc：这个安装包里没带 GCC（files/bin/gcc 不存在）`、`g++：这个安装包里没带 GCC（files/bin/g++ 不存在）` | GCC 的数据没解出来（GCC 16.2 随安装包带，见上；正常不该出现） | 别去下载；C 先用 `cc`（`gcc` 是函数，不会出现 `gcc: command not found`），并如实告诉用户 GCC 的数据不对 |
| `gcc：没有找到 GCC 工具链` | 数据没解出来（安装包里没带或解压失败） | 重启引擎；还不行就如实告诉用户这台手机上 GCC 的数据没解出来，C 先用 `cc` |
| `undefined reference to '__dso_handle'` | 编共享库时少了 `-Wl,--defsym,__dso_handle=0` | 补上（见上） |
| `library "libestdc++.so" not found` | C++ 产物动态链接，运行库没找到 | 加 `-static-libstdc++ -static-libgcc` 重编 |
| `Permission denied`、退出码 126 | 安卓不让执行数据目录里的文件 | 用 `zc-run`，或编成共享库 |
| `-flto` / `-fopenmp` 报错 | 这一版 GCC 没开 LTO / OpenMP | 去掉；并行用 `std::thread` / `pthread` |
| `cannot find -lubsan` 链接失败 | 用了不带 trap 的 `-fsanitize=undefined`，或额外开了没 trap 的 `float-divide-by-zero` 等，或后加了 `-fno-sanitize-trap=...` | 改用钉死的 `-fsanitize=undefined -fsanitize-trap=undefined`（CMake 用 `zcode_enable_sanitizer(<t> undefined-trap)`），去掉其它未 trap 的 sanitizer |
| `-fsanitize-trap=vptr` 报 not supported | GCC trap 模式不支持 vptr | 去掉 vptr trap；不要承诺 C++ 虚表/vptr 检查 |
| `invalid platform version` | `-mandroid-version-min=` 的值不是 10–99 两位数字（如 `9`、`100`、`abc`） | 改成合法两位数字；默认不加参数时工具链已固定 29 |
| CTest 里测试报 `SIGTRAP***Exception:` 失败（含加了 `WILL_FAIL TRUE`） | 被测程序触发了 UBSan trap；`WILL_FAIL` 不反转信号死亡 | 预期 trap 的断言改用 `zcode_add_trap_test`；不想 trap 的正常测试不要对该目标开 trap |
| `try_run` 结果变量是 `FAILED_TO_RUN` | `try_run` 的被测程序被信号（如 SIGTRAP）杀死 | 别把它当普通退出码解析；UB trap 断言放到 CTest 用 `zcode_add_trap_test` |
| `go: command not found` | 这个安装包里没带 Go | 老实说没有，别下载 |
| `import "C"` / cgo 报错 | 手机不支持 cgo | 换纯 Go 写法，或说明要上电脑 |
| `go-test` 报「没有 WebAssembly」 | 手机开着 `--jitless` | 只能编译和检查，看不了运行 |

## 五、都适用的

- 产物放当前工作区，不要放 `Download`（除非用户明确要求）。
- 编不过先看第一条报错和退出码，不要一次改十处；改完重跑整条命令，不要手改产物。
- 小 C 程序先用 `cc` 快速验证逻辑，再用 `gcc -O2` 出正式产物；C++ 直接用 `g++`。

## 六、给外置工具编 C 库（`zc-tool cc`）

外置工具（glibc 进程）加载的 C 库要用统一入口的 `cc` 动作编，**不要用内置 `cc` / `gcc` 直接编**（那是安卓版，bionic ABI，外置工具加载不了）：

    zc-tool cc <工具名> [选项…] 源文件.c -o 工作区里的相对路径.so

- **原理**：还是内置的 GNU GCC 16.2，但换成 glibc 的头（`engine/glibc-include` 2.31 / 2.41，按工具选）、工具的开发头（`python` 的 `include/python3.13`、`jdk` 的 `include`、`dart` 的 `include`、`r` 的 `engine/cli/r-include`），加 `-nostdinc -U__ANDROID__ -fPIC -O2 -shared -nostdlib -fno-stack-protector`。产物是**零依赖的共享库**（没有 `DT_NEEDED`、没有解释器）。
- **宿主怎么加载**：
  - R：`zc-tool cc r ext.c -o ext.so` → `dyn.load("ext.so")` → `.C` / `.Call`；
  - Python（外置）：`zc-tool cc python ext.c -o ext.so` → `ctypes.CDLL("…/ext.so")`（内置 Python 仍禁用 ctypes）；
  - JDK：`javac -h` 出 JNI 头 → `zc-tool cc jdk … -o libext.so` → Java `System.load("…/libext.so")`；
  - C#：`zc-tool cc dotnet … -o ext.so` → `[DllImport]` / `NativeLibrary.Load`；
  - Dart：`zc-tool cc dart … -o ext.so` → `DynamicLibrary.open`。
- **能收的**：`.c` / `.i` / `.o` / `.a`，**只支持 C**；拒绝 C++ 后缀（`.cpp` / `.cc` / `.hpp` …）和汇编；选项只放行 `-I` / `-isystem` / `-idirafter` / `-iquote` / `-D` / `-U` / `-include` / `-O*` / `-g*` / `-std=*` / `-x c`；拒绝 `-l` / `-L` / `-Wl,` / `-Xlinker` / `-B` / `-shared` / `-static` / `-nostdlib` / `@file` 等；`-I` 等只能是工作区里的相对路径。
- **输出**：必须是当前工作区里的相对路径、以 `.so` 结尾（不能以 `/` 开头、不能带 `..`、目录要先存在、不能是软链）。
- **编不了的**：Octave——这次没带它的开发包（`.oct` 是 C++ ABI），`zc-tool cc octave` 直接 127，如实说；其它没带开发包的目标同样直接 127。
- **不能当工具内部（`R CMD SHLIB` / `build.rs` / `phpize`）的编译器**：工具内部自己调编译器的路不通（窄权限也读不到编译器和头）；`cargo` 的 `build.rs` 调 `cc`、R 的 `install.packages()` 调编译器这类，改成**模型分步做**：先在模型 shell 里 `zc-tool cc rust` / `zc-tool cc r` 编好库，再交给工具加载。
- **失败码**：125 用法错 / 127 工具没装或不支持（含 Octave）/ 126 被停用或输出越出工作区 / 2 参数不合规矩 / 71 内存不够。通用说明和 `run` / `builtin` / `serve` 见 `cli` 技能。

## 七、受控 GDB（16 个 `gdb_*` 工具）

这台手机内置了受控 GDB（不是外置 CLI 工具，没有 `gdb` 命令、也不用在「设置 → CLI」装）：模型只能通过 16 个结构化工具调试，**每次调用（包括只读）都要用户在 App 里确认**，同一时刻只开一个会话：

`gdb_start`、`gdb_stop`、`gdb_restart`、`gdb_break`、`gdb_breakpoint_list`、`gdb_breakpoint_delete`、`gdb_continue`、`gdb_step`、`gdb_next`、`gdb_finish`、`gdb_backtrace`、`gdb_locals`、`gdb_print`、`gdb_memory`、`gdb_source`、`gdb_state`。

- **只能调自己启动的内置 bionic `.so`**：目标必须是当前工作区里的普通 `.so` 文件（绝对路径，不能经过软链接、不能带 `..`），由内置 `gcc` / `g++` 编出来的安卓 bionic 程序（导出 `main` 的共享库）。GDB 只自己用 `libzcrun.so` 启动这个目标（`gdb_start` 后先停在入口，再设断点 `gdb_continue`）；**不能 attach 到已有进程，不能调试别的进程、外置 glibc 工具（R / Python / JDK / C# / Dart 等）或系统程序**。`gdb_restart` 用同样的 target / args 重新启动并重放结构化断点（地址因 ASLR 每次不同，不要记地址）。
- **编译要带调试信息、不要 strip**：用内置 GCC 编调试目标时带 `-g -O0`（例如在共享库写法上加 `-g -O0`）；发布前 `strip` 过的产物别拿来调，`strip` 后就没有符号和行号了。断点只能按函数名或 `工作区文件:行号` 设（拒绝裸地址）；`gdb_source` 只是读当前工作区里的源码文件，不是 GDB 的 `source` 命令，不执行脚本。
- **没有任意 GDB 命令入口**：没有 `gdb_command` / `gdb_mi` / shell / Python / Guile / attach / `target remote` 等工具（这个 GDB 本身也没编入 Python / Guile，没有任何转义口子）；模型传的值只作为 `gdb_break` / `gdb_print` 等结构化参数使用。`gdb_print` 只看值（不能调用函数、赋值或使用 `$` 便利变量），`gdb_memory` 只认 `0x` 十六进制地址；所有命令参数看工具自己的 schema，不猜。
- **自动加载边界**：工作区脚本和库一律不自动加载；只有 App 自带、位于受保护 `files/gdb/<版本>/lib` 的 `libthread_db.so.1` 用精确 safe-path 放行，用于多线程调试。这个例外不是工作区加载权限，也不是任意 GDB 设置入口。
- **GDB 是给内置 C/C++ 调试用的**，不能拿来调试外置工具或绕过护栏；普通运行验证仍按上面 `zc-run` / 内置 GCC 的写法。
- **UBSan trap 与 GDB 的边界（T3 待真机验收）**：trap 让进程收到 `SIGTRAP`（GDB 自己也用 SIGTRAP 做断点/单步），非断点 `brk` 在 App 内受控 GDB 下停在哪、信号是否重放、源码行/回溯是否符合预期**尚未在真机验收（T3 留给主线）**，不能写成已验证。UB 验证先用 `zc-run` / CTest（`zcode_add_trap_test`）；断点调试仍只用上面 16 个 `gdb_*` 工具（`-g -O0`、不 strip），不开 `gdb_command` / 任意 MI / shell / attach，不放松 `ptrace` / `LD_PRELOAD`；T3 结构化计划与判定器是仓库侧离线测试 / 验收 helper `tools/lib/gdb-trap-t3.mjs`（纯函数、不启动 GDB，不放进 `engine/gdb/`、也不随生产引擎包分发到 `files/engine/gdb/`；模型在会话里只用现有 16 个 `gdb_*` 工具执行步骤）。

**别的语言断点别套 GDB，也不是没有调试器**：Python `.py` 用内置 MCP `zcode_pdb`（16 个 `pdb_*` 工具，`runtime` 显式选 `builtin` 内置 Python 或 `external` 外置 Python，见 `python-run`）；Java 控制台 `main` 类用 `zcode_jdb`（16 个 `jdb_*` 工具，`runtime` 显式选 `project` 项目 JDK 17 或 `external` 外置 JDK 21，见 `java-projects`）。它们和 GDB 一样是 App 内置 MCP（共用「每会话 stdio 代理 + `:engine` 回环 broker」结构），不是外置 CLI 命令、不占 17 个外置工具名额，不进免确认清单、默认需要审批（不是每次强制弹窗）。PDB `start` 后是 `ready`（首次 continue 停首行可执行代码），断点参数是 `path` + `line`；JDB `start` 后是入口前挂起的 `ready`（不自动停在 main），断点参数是 `className` + `line`。PDB 只看 Python 层、JDB 只看 Java 层；外置 Python 的 `ctypes` C 库、外置 JDK 的 JNI C 库内部断点不在三者范围内，内置 bionic `.so` 的 C 断点才用 GDB。
