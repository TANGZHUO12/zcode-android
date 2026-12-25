---
name: cli-rust
description: "在手机上使用外置 Rust（rustc / cargo / rust-std，arm64 Linux）：讲清何时用 Rust、cargo 与 rustc 怎么调、target/ 里的程序能否直接跑、依赖缓存 rust-cache、约 500 MB 体积与 12 GB 内存建议、窄权限与下载文件夹边界、哪些编不了、开关关着或失败怎么回话。这份技能随外置 Rust 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 Rust，且任务涉及编写、检查、编译或运行 Rust 代码与 Cargo 工程、管理 crates 依赖、或者排查 rustc / cargo 报错时使用。"
---

# 外置 Rust（rustc 与 cargo 命令行）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「Rust（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 Rust 1.100.1（不升版，新能力另立新工具）。

- **装了什么**：官方 Linux（glibc，`aarch64-unknown-linux-gnu`）版 Rust 1.100.1，含 `rustc`、`cargo`、`rust-std` 与 `rustdoc`。装好约 **500 MB**（压缩包约 181 MB）。
- **没带什么**：没有 `rustup`、`rustfmt`、`clippy`、`rust-docs`；只带 `aarch64-unknown-linux-gnu` 这一个目标。
- **设备建议**：**建议 12 GB 内存及以上的手机再用**。手机内置没有 Rust，所以它只有开关、没有两档。

---

## 一、什么时候用外置 Rust

手机上已经带着内置的 C / C++（`cc` / `gcc` / `g++`）、Go（`go` / `go-run` / `go-test`）、Node 和 Python（`python_run`）；Java / Kotlin / Gradle 是项目级依赖（见 `java-projects`），但**内置没有 Rust**。外置 Rust 是多出来的完整编译型语言：

- **该用**：用户明确要写 Rust、看或改已有 `Cargo.toml` 工程、编译 Rust 命令行工具 / 库、检查语法与借用规则（`cargo check` / `rustc`）。
- **不用强行用**：普通文本处理、算个数、一次性胶水脚本，用内置 Node、bash 或 `python_run` 更快更省内存；已有 C / Go / Java 工程照旧走对应内置技能（`c-go-projects`、`java-projects`）。
- **用户点名听用户的**：会话中途开关被关掉，按第五节如实告知去「设置 → CLI」打开，**不要自行绕过或擅自换路子**。

---

## 二、怎么调用与编译产物

### 1. 两种跑法 + 脚本写法

```bash
rustc --version
cargo --version
cargo new demo --bin --vcs none
cargo check
cargo build
```

- `cargo` / `rustc` 是交互 shell 里的函数，只在直接敲的命令里有；写进独立 `.sh` 脚本、构建系统，或在工具子进程里调用时，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径），两个入口用 `--program` 选：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/cargo-shim rust cargo build --release
  "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/rustc-shim rust rustc main.rs -o hello
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是程序自己的退出码。
- `cargo new` 默认会建 git 仓库；项目本身有 git 时加 `--vcs none`。
- **用 `cli_run` 调**：这个工具有 `rustc`、`cargo` 两个入口，用 `program` 指定；默认超时 120 秒、上限 **600 秒**，编译工程常常超时，记得调大 `timeoutMs`（或命令行 / `zc-tool run` 方式）：

  ```json
  { "name": "rust", "program": "cargo", "args": ["build", "--release"], "timeoutMs": 600000 }
  { "name": "rust", "program": "rustc", "args": ["main.rs", "-o", "hello"] }
  ```

  `cli_run` 不经 shell、不接 stdin、stdout / stderr 各截断 200 KB（参数最多 64 个，每个不超过 4096 字符）。具体子命令和参数以 **`cargo --help`**、**`cargo <子命令> --help`** 和 **`rustc --help`** 为准。

### 2. 编译产物位置与能不能直接跑

- **产物位置**：Cargo 产物默认落在当前工作区的 **`target/`**（如 `target/debug/<程序名>`、`target/release/<程序名>`）；`rustc main.rs -o hello` 落在你指定的路径。`target/` 会越长越大，不需要时用 `cargo clean` 释放空间。
- **当前工作区里编出来的程序可以直接运行**：`./target/debug/<程序名>` 或 `cargo run`。`cargo test` 和纯 Rust 的 build script（`build.rs`）也能用。
  - 这些程序同样在窄权限下，而且**比工具本身更窄**：只能读写当前工作区和本项目依赖目录，**拿不到工具自己的家**，**绝不能碰下载文件夹、其他项目、App 配置与凭据或受保护目录**。
  - **只在当前工作区里有效**：拷到下载文件夹、别的项目目录或外部存储去跑一律被拒绝（退出码 **126**）。
  - **跑测试用 `cargo test --tests`**：`cargo test` 默认还会跑 doc-test，而 doc-test 的程序写在工具的临时目录里、不在工作区，能不能跑还没定；需要 doc-test 时如实告诉用户「这一项在手机上还没验证」。
  - 命令行里直接跑的程序没有 `cli_run` 的运行期看门狗，只有启动器启动前的内存预算检查。

---

## 三、依赖管理、项目缓存与 HTTPS 证书

```bash
cargo add serde --features derive
cargo build
cargo check --offline        # 本项目已拉过依赖时，离线更快
```

- **依赖缓存**（`CARGO_HOME`：crates.io 索引、下载的 crate 源码、git 检出）自动落在**本项目依赖目录**的 **`rust-cache`**（`~/.zcode/projects/<哈希>/rust-cache`），和 `node_modules`、`py-ext` 一样按项目隔离，用户在「设置 → 项目管理 → 项目依赖」里看得到、一键清得掉。
- **不要**把 `CARGO_HOME` 改指到当前工作区里（会塞进大量源码文件），也不要手动改 `~/.zcode/projects` 或 `files/cli-home/rust`。
- 首次拉依赖访问 crates.io 可能较慢；依赖已在本项目 `rust-cache` 后用 `--offline` 不联网。
- **HTTPS 证书**：启动器提供 `SSL_CERT_FILE`（指向 `cli-certs/cacert.pem`），`cargo` 访问 crates.io 或 HTTPS git 仓库照常校验。**严禁关闭证书校验**：不设跳过校验的 cargo 选项、不配不校验证书的代理、不换不明来源镜像。遇到证书错误把原文告诉用户，请用户核对网络或系统时间。

---

## 四、权限边界、内存与消息

- **窄权限**：外置 Rust 只能读写当前工作区、工具自己的家（`files/cli-home/rust`，模型连读都不许）、本项目依赖目录的 `rust-cache`；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录。即使开了「整个存储」，外置工具仍走窄规则。**严禁让 `rustc` / `cargo` 或编出来的程序直接读写 Download**，也看不到其他项目、App 配置与凭据、引擎、日志和其他工具的家。需要 Download 里的源码 / 数据时你先拷进当前工作区；产物先留工作区；文档、zip 等白名单内成品用 `present_file` 出卡，二进制和 `.so` 直接给路径。通用规则见 `cli`。
- **临时文件**：工具进程的临时目录由启动器指到工具家目录下的 `tmp/`；模型与工具之间不要用模型 shell 的 `$TMPDIR` 交接（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完立刻删。
- **体积与内存**：装好约 **500 MB**（压缩包约 181 MB），**建议 12 GB 内存及以上**。启动前过 45% 后台内存预算（按**设备总内存的 18%**预留，不够退出码 **126**）；`cli_run` 有 **3 GB** 运行期看门狗（退出码 **125**）。简单程序编译约 0.2 秒 / 峰值约 118 MB；中等泛型编译约 1.1 秒 / 约 215 MB；真实大型 crate 常驻容易上 0.5–1.5 GB。日常优先 `cargo check`。**并行度默认是 1**：cargo 一次只起一个 rustc，不要主动加 `-j` 调高并行度。少开 LTO 或重度优化（`--release` 只在确实需要时跑）。**一次只跑一个大活**（别和媒体、ffmpeg、JDK / Dart / C# 大编译、Python / R / Octave 大计算同时跑）。`cli_run` 默认 120 秒、上限 600 秒，编不完就分步或改用命令行方式。

---

## 五、哪些编不了 / 跑不了（如实说）

1. **没带的周边工具和别的目标**：没有 `rustup`、`rustfmt`、`clippy`、`rust-docs`；不能交叉编译到 `x86_64`、Windows、macOS、musl 静态目标或 `wasm32`。报「target may not be installed」「can't find crate for `std`」就是这一类。
2. **依赖现场编译 C / C++ 或系统 C 库的 `*-sys` crate**：这个工具**没有面向 glibc 目标的 C/C++ 编译器**（内置 GCC 是安卓版、和外置工具对不上，工具窄权限也读不到引擎里的编译器）；`cc` crate 调不到可用的 `cc`，`openssl-sys`、`sqlite3-sys`、`ring`、依赖桌面库（X11 / OpenGL / GPU）的 crate 大概率编不过。**`zc-tool cc rust` 也不能当 `cc` crate 的编译器**：它只按固定配方编单个纯 C 库、产物必须是工作区 `.so`，不接受任意编译 / 链接参数，也不能被 `cargo` 内部调用。**优先换纯 Rust 的 crate**（如用 `rustls` 替代 OpenSSL）；确实离不开的，如实说明要上电脑或 NAS 编译。
3. **`build.rs`**：纯 Rust 的 build script 可以跑；build script 里要调外部命令时，内置白名单命令显式走 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（详见第六节），但 **`cc` crate、`pkg-config`、`bindgen` 这类需要在构建过程中调用 C 编译器 / 系统头文件的不行**；工具内部自己调的不会停下来等，失败了如实说「改成模型分步做」，或换纯 Rust 方案。
4. **依赖桌面图形界面 / GPU / 特殊内核权限的程序**：编得出来也跑不了，不要换路径硬试。
5. **超大型工程**：依赖上百个重型 crate 在手机内存和时限下带不动，建议拆小模块或转到电脑 / NAS 上编译。

---

## 六、内置命令、转递与 `cc`

- **工具里要用内置命令**：`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`。Rust 工程 / build.rs 里可能用到 `make`、`git`、`patch`、`rg`、`jq`、`zip`、`xz`、`7zz`、`node`。工具进程 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`（`files/bin` 有这些命令），但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 也不是自动拦截器；必须显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`；内置子进程跑整机护栏，白名单不是隔离。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。**`cargo` 的 `build.rs` 调 `cc` 这类工具内部自己调的命令会失败，改成模型分步做**。
- **`cc rust` 编通用 C 库给 FFI**：`cc rust` 没有 Rust 专属头（只用 glibc 头），可以编一个纯 C 共享库（零依赖、无解释器），再在 Rust 侧用 `extern "C"` 声明后链接或运行时 `dlopen` 加载（`.so` 放工作区，用绝对路径）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" cc rust add.c -o lib/libadd.so
  ```

- **Rust `cdylib` 给别的工具加载（本期只做文档 + 真机验证）**：Cargo.toml 写 `[lib] crate-type = ["cdylib"]`，导出 `#[no_mangle] pub extern "C" fn add(a: i32, b: i32) -> i32 { a + b }`，`cargo build --release` 得到工作区 `target/release/lib<名>.so`；可以尝试用外置 Python 的 `ctypes.CDLL(<绝对路径>)` 或 R 的 `dyn.load` 加载。这条链路本期只做文档和真机验证，**未验证前不要向用户承诺**；若加载失败，如实说明并改用 `cc <宿主>` 编纯 C 库。

---

## 七、遇到失败怎么回话

通用退出码 126 / 127 / 124 / 125、证书、权限、超时回话见 `cli`。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 提示已停用（退出码 126） | 用户关了「Rust（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 运行编出来的程序 / `cargo run` 返回 126 | 程序不在当前工作区，或启动器认不出当前工作区 | 把程序放回当前工作区再跑；工作区之外就是跑不了，绝不绕过 |
| 退出码 126，stderr 有「内存不够，不启动」 | 后台已占超过总内存的 27%（45% 预算减去 18% 预留） | 把原文告诉用户；说明建议 12 GB 及以上；等其他重任务结束、改用 `cargo check` |
| 退出码 125 或「被信号终止」 | 编译进程组超 **3 GB** 硬限，或直跑被系统杀 | 告诉用户退出码 / 信号 / 原文；拆小 crate、用 `cargo check`、不要并行编译 |
| `cargo test` 的 doc-test 失败或 126 | doc-test 程序在工具临时目录、不在工作区 | 改用 `cargo test --tests`；需要 doc-test 时如实说这一项未验证 |
| 编译 `*-sys` crate 报找不到 C 编译器 / 头文件 / 系统库 | 该 crate 需现场编译 C/C++ 或链接手机没有的系统库；`cc` crate 调不到可用的 `cc` | 如实说明手机上编不了；建议换纯 Rust 替代库（如 `rustls`），或上电脑 / NAS；`zc-tool cc rust` 不能当 `cc` crate 的编译器 |
| `rustfmt` / `clippy` / `rustup` 找不到；别的目标报 `std` 缺失 | 没带这些组件和交叉目标 | 如实说明没带，不要下载别的二进制 |
| 证书校验报错（crates.io / git 失败） | 网络代理、系统时间异常或站点证书无效（`SSL_CERT_FILE` 已提供公共 CA） | **严禁关闭证书校验**；把原文告诉用户确认网络环境或依赖源 |
| `Permission denied` / `No such file or directory`（碰了 Download、别的项目、工具家或受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 首次拉取和编译大量依赖耗时过长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run`，分步编译 |
