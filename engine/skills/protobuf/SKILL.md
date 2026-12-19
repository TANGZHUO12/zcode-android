---
name: protobuf
description: "用内置的 protoc 36.2（Protocol Buffers 编译器）把 .proto 编成 C++ / C# / Java / Kotlin / Objective-C / PHP / Python / Ruby 代码或描述符集合；带标准 .proto 库（自动 -I）、三个 upb 插件（C 代码）；哪些插件在手机上跑不起来、输出目录要先建、各语言运行时怎么装。"
---

# protoc（Protocol Buffers 编译器）

`protoc` 是 Protocol Buffers 的官方编译器（36.2，随 App 内置，装好的时候就有）。它读 `.proto` 定义，生成各语言的代码，或者导出「描述符集合」。命令名就是 `protoc`。

## 一、怎么调

在命令里直接写 `protoc …`——它是一个 shell 函数（和 `gcc` 一样），会自动补两个 `-I`：当前目录、内置的标准库（`google/protobuf/*.proto`）。所以**不用自己写标准库的 `-I`**，也不用写保护目录的路径（模型的命令里本来也不许写）。

```bash
mkdir -p out                          # 输出目录必须先建好（protoc 不会自己建 --xxx_out 的这个目录）
protoc --python_out=out hello.proto   # 引用 google/protobuf/timestamp.proto 也没问题，标准库自动带上
protoc --java_out=out --descriptor_set_out=out/all.pb --include_imports a.proto b.proto
```

- 写 `-I 自己目录` 也可以；`-I` 放在文件名后面也行。自己写的 `-I` 排在自动补的前面，**同名的文件谁的 `-I` 在前用谁**（项目自带了 `google/protobuf/timestamp.proto` 就用项目那份）。
- 在独立 `.sh` 脚本、`Makefile`、cargo 的构建脚本里函数用不了：用环境变量 `$ZCODE_PROTOC`（程序路径）和 `$ZCODE_PROTOC_INCLUDE`（标准库目录）：`"$ZCODE_PROTOC" -I. -I"$ZCODE_PROTOC_INCLUDE" --…_out=…`。
- **外置 Rust 用 `protoc`**：统一入口 `zc-tool run` 已经把 `files/bin` 放进了工具进程的 `PATH`，所以外置 Rust 的 `prost-build` 按名字就能找到 `protoc`（`files/bin/protoc`）；不要另外设 `PROTOC=…` 指向别的程序。构建脚本里要用标准库目录时用 `$ZCODE_PROTOC_INCLUDE`。
- 输出目录不存在时 protoc 报 `No such file or directory`（不会自己建）；建好之后包名对应的子目录它会自己建。输出还可以直接写成 `.zip` / `.jar`（`--java_out=out/gen.jar`）。
- **标准的 `.proto` 文件名全是小写**（`empty.proto`、`struct.proto`、`any.proto`）——`import` 路径必须逐个字母对上；安卓分大小写，从 Mac / Windows 拿来的 `.proto` 常在这里报 `File not found`。

## 二、能生成什么

内置生成器（`protoc --help` 里 `*_out`，共 11 个）：

| 目标 | 选项 | 说明 |
|---|---|---|
| C++ | `--cpp_out=DIR` | 出 `.pb.h` / `.pb.cc`；手机上没 C++ 的 protobuf 运行库，拿回电脑编 |
| C# | `--csharp_out=DIR` | 在手机上接着编跑：`dotnet` 工程 + NuGet 包 `Google.Protobuf`（源已配好） |
| Java | `--java_out=DIR` | 在手机上接着编：外置 JDK + Maven 镜像的 `protobuf-java` |
| Kotlin | `--kotlin_out=DIR` | 配 Java 一起用（`protobuf-kotlin`） |
| Python | `--python_out=DIR` | 在手机上接着跑：外置 Python `pip install protobuf`（内置 Python 装不了包） |
| Python 类型桩 | `--pyi_out=DIR` | 和 Python 一起出 |
| Ruby / Ruby 类型桩 | `--ruby_out=DIR` / `--rbs_out=DIR` | 手机上没 Ruby 运行时；`rbs_out` 不支持 edition 文件 |
| Objective-C | `--objc_out=DIR` | 拿回电脑用 |
| PHP | `--php_out=DIR` | 拿回电脑用；**不支持 proto2 的 `required` 字段**（报 `Can't generate PHP code for required field`） |
| Rust（实验性） | `--rust_out=DIR` + `--rust_opt=experimental-codegen=enabled,kernel=upb` | 36.2 自带、实验性质。只能给**不引用标准库**的文件用；引用了 `google/protobuf/*.proto` 的文件要 bootstrap 的 crate 映射，没配会直接中止（退出码 134）。日常 Rust 用 `prost-build` / `rust-protobuf`，`prost-build` 按 `PATH` 找到 `protoc`（外置 Rust 的工具进程 `PATH` 里有 `files/bin`） |

`--rbs_out` 不支持 edition 文件；内置生成器输出的**目录结构**：Java / C# / Kotlin / C++ 等按包名（`com/example/…`），**Python 按源文件所在目录**（`example/hello_pb2.py`），别找错。
**PHP 的 `required` 字段不支持**、**`--rbs_out` 遇到 `edition = "2023"` 的文件会被拒**（报 `hasn't been updated to support editions yet`）——改用 proto3 或换目标。

**手机上没有、别试的**：Go、Dart、各语言的 gRPC 插件（`--go_out`、`--dart_out`、`--grpc-*` 等是外部程序：脚本和下载来的程序在手机上不能执行，App 的 Go 只能编成 wasm 跑）。写 `--go_out` 会报 `protoc-gen-go: program not found or is not executable`——如实告诉用户手机上生成不了这些，可以生成描述符/其它语言或回电脑做。Gradle 的 protobuf 插件也不行（它会去下官方的静态 protoc）。

**随 protoc 带的三个 upb 插件**（给嵌入式 C 生成代码，按名字直接用）：
```bash
protoc --upb_out=out --upb_minitable_out=out --upbdefs_out=out msg.proto   # 出 .upb.h/.c、.upb_minitable.h/.c、.upbdefs.h/.c
```
也可以用 `--plugin=protoc-gen-upb=<安装库目录>/libprotocgenupb.so` 指定，一般不用。

## 三、编码 / 解码（不用写代码就能看 protobuf 数据）

```bash
# 先导出描述符集合：必须带 --include_imports（否则里面没有被引用的标准库文件，--encode 会报一串 Import not found）
protoc --descriptor_set_out=types.pb --include_imports msg.proto
# 文本 → 二进制、二进制 → 文本（数据走标准输入）
protoc --descriptor_set_in=types.pb --encode=pkg.Msg < msg.txt > msg.bin
protoc --descriptor_set_in=types.pb --decode=pkg.Msg < msg.bin
# 不需要类型定义、直接看字段
protoc --decode_raw < msg.bin
```
`--decode_raw` 不需要类型定义，也**不能**带 `--descriptor_set_in`（会报 `When using --decode_raw, no input files should be given`）。

## 四、常见报错

| 报错 | 原因 / 怎么办 |
|---|---|
| `google/protobuf/xxx.proto: File not found.` | 没走 `protoc` 函数（比如在独立脚本里直接用了别的路径），或者用了 `$ZCODE_PROTOC` 却没加 `$ZCODE_PROTOC_INCLUDE`；或者 `import` 的大小写不对（标准库文件名全小写） |
| `File does not reside within any path specified using --proto_path` | 输入的 `.proto` 不在任何 `-I` 下面：用 `protoc` 函数（会自动补 `-I.`），或自己加 `-I` |
| `xxx/: No such file or directory` | 输出目录不存在：先 `mkdir -p` |
| `warning: Import google/protobuf/struct.proto is unused.` | 只是警告（退出码 0）；加 `--fatal_warnings` 会变错误 |
| `Could not make proto path relative: …: No such file or directory` | 输入的 `.proto` 路径写错了 |
| `Can't generate PHP code for required field` | PHP 不支持 proto2 的 `required` |
| `code generator --rbs_out hasn't been updated to support editions yet` | `--rbs_out` 不支持 edition 文件 |
| `Mandatory option kernel missing` / `experimental-codegen` 相关 | Rust 内置生成器要 `--rust_opt=experimental-codegen=enabled,kernel=upb`，且只能给不引用标准库的文件 |
| `protoc-gen-go: program not found or is not executable` | 手机上没有 Go 插件；见上 |
| 改 `.proto` 时 `protoc` 报权限不足（写不了标准库目录） | 那是受保护的只读目录，是故意的；不要设法去写它 |

## 五、别做的事

- 不要往内置的标准库目录（`files/protoc/` 下的）写文件、也不要改它——那是受保护目录，没这个必要。
- 别在命令里写 `files/protoc/…` 的路径（受保护目录的路径会被命令文本检查拒绝）；用 `protoc` 函数或 `$ZCODE_PROTOC_INCLUDE`。
- 别指望 `--plugin` 去启动工作区里的脚本、下载来的程序或装不上的 Go/Dart 插件——手机上这些都不能执行。

## 六、内存

很小：普通文件几 MB 到十几 MB；20 个标准库全编一遍峰值约 28 MB（upb 全编约 5 MB）。不用管看门狗。
