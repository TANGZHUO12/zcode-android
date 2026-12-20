---
name: c-go-projects
description: 在这台安卓手机上写、编译、运行 C/C++（cc / tcc、gcc / g++、Makefile）和 Go（go build、gofmt、go vet、go-run / go-test）时用；说明能编/能跑什么、不支持什么。写 C 可用受控 GDB（16 个 gdb_* 工具，内置 GCC -g -O0、不 strip、只调自己启动的内置 bionic .so）。写 Rust 用 Rust（外置）见 cli-rust。
---

# 写 C / C++、用 Go

**先分清两件事：内置编译器编的是安卓产物，给不了外置工具；给外置工具编 C 库要用 `zc-tool cc`。**

- 内置 `cc` / `tcc` / `gcc` / `g++` 是安卓版编译器（target `aarch64-linux-android`，bionic 头），编出来的是**安卓程序 / 共享库**（`./程序` 由 `zc-run` 接管、打包进 APK）——**不能给外置 glibc 工具加载**（它们要 glibc 2.31 / 2.41 的库，`DT_NEEDED` 和 ABI 都对不上）。
- 给外置工具（R / 外置 Python / JDK / C# / Dart 等）编纯 C 库用内置 GCC 的另一个模式：**`zc-tool cc <工具名> …`**（换 glibc 的头、`-nostdinc`、`-shared -nostdlib`，产物零依赖、由宿主 `dlopen`）。用法见下面「五、给外置工具编 C 库」和 `cli` 技能。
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
  不是版本号）。**直接写名字，别手写 -B / --sysroot**：

      gcc -O2 -Wall hello.c -c              # 目标文件
      gcc -O2 -Wall a.c b.c -lm -o 程序      # 链接（产物是普通可执行文件，手机上不能直接跑）
      g++ -std=c++17 -O2 -pthread main.cpp -c
      g++ --version                          # gcc (GCC) 16.2.0

- 编译耗时和峰值内存这台手机没有记录，**要自己量**：`time gcc …` 看耗时；编的时候另开一条命令读 `/proc/<pid>/status` 的 `VmHWM`
  （pid 是 cc1 / cc1plus 的进程号，用 `ps -A` 找）。C 很轻；C++ 慢一些，工程大就按分钟算。
  长编译在 App 的前台服务里跑（引擎本来就是），不用管。
- 产物是 arm64 的安卓程序（bionic），只能给这台手机（或同架构手机）用；不能给电脑编，**也不能给外置 glibc 工具加载**（要那种库用 `zc-tool cc`，见第五节）。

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

### Makefile

`gcc` / `g++` 是函数，传不进 make 起的 `/system/bin/sh`。把 5 个参数换成环境变量 `ZCODE_GCC_FLAGS`（函数文件里已经导出）：

    CC = gcc
    CFLAGS = -O2 -Wall $(ZCODE_GCC_FLAGS)
    LDFLAGS = $(ZCODE_GCC_FLAGS)

    CXX = g++
    CXXFLAGS = -std=c++17 -O2 -pthread $(ZCODE_GCC_FLAGS)

注意：这样 `make` 出来的是普通可执行文件，**编得过但跑不了**。要跑就把链接那一步改成上面的共享库写法，
测试也用 `zc-run`（比如 `make test` 的配方写 `zc-run ./测试.so`）。

**外置工具里的 `make`（`zc-tool builtin make`）**：`builtin` 只放行第一批 10 个内置命令，`make` 在里面（`git` / `node` / `jq` / `rg` / `tree` / `patch` / `zip` / `xz` / `7zz` 也在）；但它跑的是**整机护栏**（比工具窄权限宽）、白名单不是隔离，而且 **`ZCODE_GCC_FLAGS` 在工具进程里会被剥掉**（工具进程的环境过白名单），Makefile 里 `CC = gcc` 会找不到或只指到系统/安卓版编译器；`gcc` / `cc` / `g++` 的函数本来就只在模型 shell 里。所以外置工具里要编 C 库，不要指望 `make` / `builtin`：用 `zc-tool cc` 直接编（见第五节），或者把编译步骤交给模型自己在 shell 里做（转递）。`builtin` **永久不放行**内置 `gcc` 全家。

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
- **产物不能给外置工具加载**：编出来的是安卓 bionic 的 .so / 可执行文件；外置 R / Python / JDK / C# / Dart 是 glibc 进程，加载会失败。给它们编库用 `zc-tool cc`（第五节）。
- **只能编 arm64 安卓**：没有 x86 / 电脑版。
- **没有 LTO、OpenMP、sanitizer**：`-flto`、`-fopenmp`、`-fsanitize=*` 会报错或链接失败。要并行就用 `std::thread` / `pthread`。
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

## 三、Go：能编、能查、能跑 wasm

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

    # GCC 的 5 个参数在脚本里直接用导出的变量（函数文件由 ~/.bashrc 引用）
    gcc $ZCODE_GCC_FLAGS -O2 -c hello.c
    g++ $ZCODE_GCC_FLAGS -std=c++17 -shared -fPIC -nostartfiles -Wl,-e,main \
        -static-libstdc++ -static-libgcc -Wl,--defsym,__dso_handle=0 hello.cpp -o hello.so -pthread
    zc-run ./hello.so

`go`、`gofmt`、`go vet` 在脚本里照写名字；只是脚本里没有按项目分缓存的包装。**注意 `ZCODE_GCC_FLAGS` 只在模型 shell / 脚本里有效**：外置工具进程（`cli_run` 或经启动器起的）的环境过白名单，`ZCODE_GCC_FLAGS`（连同 `ZCODE_BUILD_TOOLS_*`、`GOROOT` 等）会被剥掉；`gcc` / `g++` 本身也是 shell 函数，外置工具里调不到。需要在内置命令（如 `make`）里用 GCC 时要在模型 shell 的脚本里做，不要塞进 `zc-tool builtin make`。

### 出错了怎么办

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `gcc：这个安装包里没带 GCC（files/bin/gcc 不存在）`、`g++：这个安装包里没带 GCC（files/bin/g++ 不存在）` | GCC 的数据没解出来（GCC 16.2 随安装包带，见上；正常不该出现） | 别去下载；C 先用 `cc`（`gcc` 是函数，不会出现 `gcc: command not found`），并如实告诉用户 GCC 的数据不对 |
| `gcc：没有找到 GCC 工具链` | 数据没解出来（安装包里没带或解压失败） | 重启引擎；还不行就如实告诉用户这台手机上 GCC 的数据没解出来，C 先用 `cc` |
| `undefined reference to '__dso_handle'` | 编共享库时少了 `-Wl,--defsym,__dso_handle=0` | 补上（见上） |
| `library "libestdc++.so" not found` | C++ 产物动态链接，运行库没找到 | 加 `-static-libstdc++ -static-libgcc` 重编 |
| `Permission denied`、退出码 126 | 安卓不让执行数据目录里的文件 | 用 `zc-run`，或编成共享库 |
| `-flto` / `-fopenmp` / `-fsanitize` 报错 | 这一版 GCC 没编这些 | 去掉；并行用 `std::thread` / `pthread` |
| `go: command not found` | 这个安装包里没带 Go | 老实说没有，别下载 |
| `import "C"` / cgo 报错 | 手机不支持 cgo | 换纯 Go 写法，或说明要上电脑 |
| `go-test` 报「没有 WebAssembly」 | 手机开着 `--jitless` | 只能编译和检查，看不了运行 |

## 四、都适用的

- 产物放当前工作区，不要放 `Download`（除非用户明确要求）。
- 编不过先看第一条报错和退出码，不要一次改十处；改完重跑整条命令，不要手改产物。
- 小 C 程序先用 `cc` 快速验证逻辑，再用 `gcc -O2` 出正式产物；C++ 直接用 `g++`。

## 五、给外置工具编 C 库（`zc-tool cc`）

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

## 六、受控 GDB（16 个 `gdb_*` 工具）

这台手机内置了受控 GDB（不是外置 CLI 工具，没有 `gdb` 命令、也不用在「设置 → CLI」装）：模型只能通过 16 个结构化工具调试，**每次调用（包括只读）都要用户在 App 里确认**，同一时刻只开一个会话：

`gdb_start`、`gdb_stop`、`gdb_restart`、`gdb_break`、`gdb_breakpoint_list`、`gdb_breakpoint_delete`、`gdb_continue`、`gdb_step`、`gdb_next`、`gdb_finish`、`gdb_backtrace`、`gdb_locals`、`gdb_print`、`gdb_memory`、`gdb_source`、`gdb_state`。

- **只能调自己启动的内置 bionic `.so`**：目标必须是当前工作区里的普通 `.so` 文件（绝对路径，不能经过软链接、不能带 `..`），由内置 `gcc` / `g++` 编出来的安卓 bionic 程序（导出 `main` 的共享库）。GDB 只自己用 `libzcrun.so` 启动这个目标（`gdb_start` 后先停在入口，再设断点 `gdb_continue`）；**不能 attach 到已有进程，不能调试别的进程、外置 glibc 工具（R / Python / JDK / C# / Dart 等）或系统程序**。`gdb_restart` 用同样的 target / args 重新启动并重放结构化断点（地址因 ASLR 每次不同，不要记地址）。
- **编译要带调试信息、不要 strip**：用内置 GCC 编调试目标时带 `-g -O0`（例如在共享库写法上加 `-g -O0`）；发布前 `strip` 过的产物别拿来调，`strip` 后就没有符号和行号了。断点只能按函数名或 `工作区文件:行号` 设（拒绝裸地址）；`gdb_source` 只是读当前工作区里的源码文件，不是 GDB 的 `source` 命令，不执行脚本。
- **没有任意 GDB 命令入口**：没有 `gdb_command` / `gdb_mi` / shell / Python / Guile / attach / `target remote` 等工具（这个 GDB 本身也没编入 Python / Guile，没有任何转义口子）；模型传的值只作为 `gdb_break` / `gdb_print` 等结构化参数使用。`gdb_print` 只看值（不能调用函数、赋值或使用 `$` 便利变量），`gdb_memory` 只认 `0x` 十六进制地址；所有命令参数看工具自己的 schema，不猜。
- **自动加载边界**：工作区脚本和库一律不自动加载；只有 App 自带、位于受保护 `files/gdb/<版本>/lib` 的 `libthread_db.so.1` 用精确 safe-path 放行，用于多线程调试。这个例外不是工作区加载权限，也不是任意 GDB 设置入口。
- **GDB 是给内置 C/C++ 调试用的**，不能拿来调试外置工具或绕过护栏；普通运行验证仍按上面 `zc-run` / 内置 GCC 的写法。
