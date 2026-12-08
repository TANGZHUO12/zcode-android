---
name: c-go-projects
description: 在这台安卓手机上写、编译、运行、测试 C 程序（cc / clang 的用法、tcc、Makefile、多文件工程、静态库、单元测试）和 Go 程序（go build 交叉编译、gofmt、go vet、go-run / go-test 跑 wasm、依赖和缓存）时用。说明哪些能编、编出来的程序能不能运行、不支持什么。用户提到 C、clang、tcc、Makefile、Go、golang、go build、go test、wasm 时看这一份。
---

# 写 C 程序、用 Go

这台手机上两套编译器，规矩不一样：

- **C**：`cc`（就是 TinyCC，`gcc` 是同义词）、`tcc`、`ar`、`make`。编出来的程序**直接就能跑**。
- **Go**：`go`、`gofmt` 随安装包带，能编、能格式化、能做静态检查。编出来的**原生程序在手机上不能运行**——安卓不让执行 App 数据目录里的文件。
  要看程序运行、要跑测试，就编成 wasm，用 `go-run` / `go-test`（下面第二节）。

## 一、C：编出来就能跑

TinyCC 以 `cc` / `gcc` 的名字接在 PATH 上：**Makefile 和常见写法都不用改**。

    cc -c a.c              # 编成目标文件
    cc -o 程序 a.o b.o -lm # 链接
    ./程序                  # 直接运行
    ar rcs libfoo.a a.o    # 打静态库；ranlib 也有

### 怎么做到的（你只要知道，不用管）

安卓不让 App 执行自己数据目录里的文件，所以链接出来的「程序」其实是一个导出了 `main` 的共享库；你执行它的时候，
护栏会把它交给启动器（`zc-run`）加载并调用 `main`。参数、标准输入输出、环境变量、退出码都和普通程序一样，
Makefile 里的 `./程序`、脚本里调用都不受影响。

如果哪天报「Permission denied」，说明「设置 → 权限 → 命令行增强保护」被关了：这时用 `zc-run ./程序` 运行。

### 能做什么

- C99（大部分 C11）：多文件工程、头文件、结构体、函数指针、`math.h` 等标准库、静态库。
- Makefile：变量、隐式规则、`CC` / `CFLAGS` / `LDFLAGS` 都认；`make`、`make test`、增量编译都正常。
- 单元测试：把测试写成程序，`return 失败的个数`；`make test` 里跑，make 会用退出码告诉你有没有失败。

### 不能做什么

- **不能编 C++**（`.cpp`、`-lstdc++` 会直接报「不支持 C++」）。要 C++ 只能写代码，不能在这台机器上编译。
- **不能编汇编文件**（`.s`、`.S`）。
- 不是 glibc 的扩展都能用：这里是安卓的 Bionic libc。`pthread` 可用（链接时会自动带上）。
- TinyCC 不做优化（`-O2` 之类会被忽略），产物比 gcc 慢，但编译非常快。
- `./configure` 那种探测式的构建脚本不保证能跑；自己写 Makefile 最稳。

### 建议的做法

1. 先写一个最小的 `main.c` 和 `Makefile`，确认 `make && ./程序` 通了，再往上加。
2. 产物（目标文件、程序、库）放工作区里；不要往 `Download` 写。
3. 要验证命令行行为（参数、退出码），直接写几个测试程序，让 `make test` 一条命令跑完。

## 二、Go：能编、能查、能跑 wasm

### 有什么

- `go`、`gofmt` 在 PATH 上（Go 1.27 的工具链，`go version` 看得到确切版本），标准库源码随安装包带，第一次用不用装任何东西。
- `go build`：**交叉编译**给电脑或服务器。给手机自己编没有意义——编出来也跑不了。
- `gofmt -w .`、`go vet ./...`：格式化和静态检查，直接在手机上跑。
- `go-run`、`go-test`：两个 shell 函数，把程序 / 测试编成 wasm，交给 App 自带的 Node（WASI）跑。**手机上唯一能看到 Go 程序运行结果的办法。**
- 依赖：`go mod tidy`、`go mod download` 走国内代理（`goproxy.cn`），带第三方依赖的纯 Go 工程能编。

以 `go` 开头的命令直接写名字就行：

    go mod init 例子
    GOOS=linux GOARCH=amd64 go build -o 服务端 .    # 给 64 位 Linux
    GOOS=linux GOARCH=arm64 go build -o 服务端 .    # 给 arm64 Linux
    gofmt -l .                                      # 哪些文件格式不对
    gofmt -w .                                      # 直接改好
    go vet ./...

### 看运行：`go-run` 和 `go-test`

    go-run .                     # 编译当前目录的包，跑起来
    go-run . 参数1 参数2          # 带参数
    go-test ./...                # 跑这个工程的全部测试
    go-test -v ./...             # 参数和 go test 一样

它们做的事：用 `GOOS=wasip1 GOARCH=wasm` 把程序 / 测试编成 wasm，再用 `node` 的 WASI 运行器跑。所以：

- **wasm 里没有网络**：要联网的程序只能交叉编译到别的平台去跑，或者先在手机上把网络那一层去掉再试。
- **wasm 只能读写当前目录和 `$TMPDIR`**：别的地方根本碰不到，这是护栏，不是 bug。
- **`go test` 不要直接写**：直接写 `go test` 会去执行编出来的原生测试程序，手机上跑不了。用 `go-test`。
- 有的手机因为引擎开着兼容模式（`--jitless`）没有 WebAssembly，这时跑不了 wasm：`go-run` 会明说。这种手机上只能编和检查，不能看运行。

### 依赖和缓存

- 下载的依赖和编译的中间结果**按项目分开**：放在 `~/.zcode/projects/<项目>/go` 下面。
- 清理在「设置 → 项目管理」里，按项目清。**不要自己去删 `~/.zcode/projects`**——那里有每个项目的缓存记录，删坏了界面就对不上了。
- `go.mod` 里写的 go 版本比自带的工具链新时会报错。把 `go` 那一行改低（比如 `go 1.27`），**不要让它去下载工具链**——下载来的程序在手机上执行不了，工具已经设成只用自带的这一份。

### 不能做什么

- **不能运行编出来的原生程序**：`./程序` 会 `Permission denied`（退出码 126）。用 `go-run` 看结果。
- **不支持 cgo**：`import "C"`、需要 cgo 的包（很多要调系统库的包都是）编不过。要 cgo 的工程不是这台手机的活。
- 交叉编译只能编，不能在这里跑：给 `linux/amd64`、`linux/arm64` 编出来的文件要拿到电脑或服务器上运行。
- 手机上只能编纯 Go 的工程；带 C 代码、要链接系统库的依赖会在 `go build` 时报错。

### 写进脚本文件时

`go-run`、`go-test` 是 shell 函数，只在模型的命令里有，写进脚本就没了。脚本里这样写：

    # 编译并运行
    GOOS=wasip1 GOARCH=wasm go build -o "$TMPDIR/程序.wasm" .
    node "$ZCODE_ENGINE_DIR/go-wasi.mjs" "$TMPDIR/程序.wasm" 参数

    # 跑测试
    GOOS=wasip1 GOARCH=wasm go test -exec="node $ZCODE_ENGINE_DIR/go-wasi.mjs" ./...

`go`、`gofmt`、`go vet` 在脚本里照写名字就行（它们在 PATH 上）；只是脚本里没有那个把缓存指到当前项目的包装，缓存会落到「默认」那一份里。

### 出错了怎么办

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `go: command not found` | 这个安装包里没带 Go | 老老实实说这台手机没有 Go 工具链，别去下载 |
| `Permission denied`、退出码 126，运行 `./程序` | 安卓不让执行数据目录里的文件 | 用 `go-run` |
| `import "C"` / `cgo` 相关报错 | 手机不支持 cgo | 换纯 Go 的写法，或者说明这个工程要上电脑 |
| `go: downloading go1.x` 之后失败 | 想下载别的工具链 | 把 `go.mod` 的 go 版本改低；工具已经设成只用自带的 |
| 下载依赖失败、域名解析不了 | 网络或代理的问题 | 看命令输出里的地址；等一会儿重试，别反复发同一条 |
| `go-test` 报「没有 WebAssembly」 | 手机开着 `--jitless` 兼容模式 | 说明这台手机跑不了 wasm，只能编译和检查 |
| wasm 程序读文件报错 | 文件不在当前目录或 `$TMPDIR` 里 | 把文件拷到当前目录再跑 |

## 三、两套都适用的

- 产物放当前工作区，不要放 `Download`（除非用户明确要求）。
- 编不过先看第一条报错和退出码，不要一次改十处。改完重跑整条命令，不要手改产物。
- 工程的家在手机上；要给电脑用就把编好的文件放在工作区，告诉用户路径。
