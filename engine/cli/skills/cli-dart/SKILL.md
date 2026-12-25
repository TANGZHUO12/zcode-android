---
name: cli-dart
description: "在手机上使用外置 Dart SDK 3.13.7（官方 Linux arm64 版）：唯一入口 dart 与子命令写法、dart compile exe 的产物怎么跑、pub 源是设死的国内镜像且改不了、pub 缓存按项目隔开、git 依赖的 PATH 与权限边界、中文文件名、1.5 GB 内存看门狗、窄权限边界、失败怎么回话。这份技能随外置 Dart 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 Dart，且任务涉及编写、运行、编译或分析 Dart 代码、管理 pub 依赖（dart pub get / add）、或者排查 dart 报错时使用。"
---

# 外置 Dart SDK 3.13.7（官方）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「Dart（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 Dart 3.13.7（不升版，新能力另立新工具）。

- **装了什么**：官方 Dart SDK 3.13.7（stable，Linux arm64，glibc 版）。只有 `dart` 一个入口，子命令都在它里面：`run` / `compile` / `pub` / `analyze` / `test` / `format` / `doc` / `fix` / `create` / `build` / `install`。下载约 **226 MB**、装好约 **644 MB**。
- **没带什么**：没有 Flutter SDK，这里只有 Dart。
- **设备建议**：**建议 12 GB 内存及以上的手机使用。** 手机内置没有 Dart，所以它**只有开关、没有两档**。

---

## 一、入口：只有一个 `dart`

子命令全部写成 `dart <子命令>`：

```bash
dart --version
dart run hello.dart
dart analyze
dart test
dart format .
dart pub get
dart pub add path
dart compile exe hello.dart -o hello
```

用 `cli_run` 调时**不给 `program`**（这个工具只有一个入口）：

```json
{ "name": "dart", "args": ["run", "hello.dart"], "timeoutMs": 300000 }
{ "name": "dart", "args": ["pub", "get"], "timeoutMs": 300000 }
```

**脚本 / 构建系统写法**（函数不在时走统一入口；工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run dart run hello.dart
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 Dart 自己的退出码。

四条硬规矩：

1. **没有 `dart-run`、`dart-pub` 这类带前缀的入口**，子命令一律跟在 `dart` 后面。
2. **不要自己去调 `bin/dartvm`、`bin/dartaotruntime`、`bin/utils/` 下的程序**：它们是 SDK 内部程序，要由 `dart` 自己带着快照和参数起；`dart` 起 `dartvm`、`dart compile` 起 `gen_snapshot` 这些嵌套启动由启动器自动接管。
3. **`zc_cli dart …` 等价于 `dart …`**。
4. **写进 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run dart …` 写法，别直接写 `dart`。

具体子命令和参数以 **`dart --help`**、**`dart <子命令> --help`** 为准，不要凭记忆猜选项。

---

## 二、版本钉死 3.13.7（不换版本、不下载别的版本）

- 版本**钉在 3.13.7**，不是最新版。原因：App 自带的是 glibc 2.31，**Dart 3.14.0 起要 glibc 2.32–2.34 的符号，在这台手机上加载阶段就失败——装了也跑不起来**；3.13.7 及更早只要 glibc 2.17 / 2.18。
- 所以：不要去网上下载别的 Dart SDK，也不要照着网上的新版本文档用 3.14 以后才有的选项。拿不准某个选项在不在，看 `--help`。

---

## 三、pub：源是设死的国内镜像，缓存按项目隔离

- **pub 源是启动器设死的**：`PUB_HOSTED_URL` 由启动器按清单钉成国内镜像 `https://pub.flutter-io.cn`（和官方 pub.dev 是同一份字节）。**你改不了**——这个变量不在传给工具的环境变量白名单里，在命令前面写 `PUB_HOSTED_URL=… dart pub get` 也不会生效。不要试着换源，也不要让用户去改。
- **缓存位置**：`dart pub` 下载的包缓存自动落在**本项目依赖目录**的 `pub-cache`（`~/.zcode/projects/<哈希>/pub-cache`，启动器用 `PUB_CACHE` 指过去，按项目隔离）。它在「设置 → 项目管理 → 项目依赖」里看得到、一键清得掉；卸载工具时不会跟着删各项目已经下载的缓存。不要把它改到工作区或工具家。
- **项目文件照常放当前工作区**：`pubspec.yaml`、`pubspec.lock` 跟着项目走。把工程拿到电脑上接着用时，那边如果报包源对不上，先删掉 `pubspec.lock` 再 `dart pub get`。
- **要联网**：`dart pub get` 走 HTTPS，证书由启动器提供（`SSL_CERT_FILE` 指向引擎内置的 `cli-certs/cacert.pem`），照常校验。**严禁关闭证书校验**，不要换不明来源的源。
- **`dart pub` 的 git 依赖**：依赖里写了 `git:` 地址的包（直接写或传递依赖）要 `git clone` 才能拿到。工具进程的 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`，`files/bin` 里有 `git`；但 `dart` 是 glibc 进程、走窄权限，`files/bin` 不在它的只读名单里，跨 bionic/glibc 或权限不保证能直接调起 `git`，`builtin` 也不是自动拦截器、`dart pub` 不会自动改走它。遇到这种依赖如实告诉用户「这个包在手机上装不了」，优先改用同一个包在 pub 上的正式版本（`dart pub add <包名>`）；需要 git 时显式用 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin git …` 或模型转递；不要自己去装 git，也不要换路子。

---

## 四、`dart compile exe` 的产物

- `dart compile exe hello.dart -o hello` 编出来的是自包含可执行文件，**但它是 glibc 程序，在这台手机上必须经启动器跑**，不能直接执行。产物名用 `-o` 写明白。
- **产物要在当前工作区里**：启动器只放行「当前工作区里编出来的程序」。**`zc-tool run --program` 第一期只认工具目录里的程序、不认工作区产物**，所以要跑它仍按旧写法（`libzccli.so` + 启动器要求的环境）加载工作区里的绝对路径；多数时候直接用 `dart run hello.dart` 就够了。
  - 编出来的程序同样在窄权限下，而且**比工具本身更窄**：只能读写当前工作区，**拿不到工具自己的家**，绝不能碰下载文件夹、其他项目、App 配置与凭据或受保护目录。
  - 把产物拷到下载文件夹、别的项目目录或外部存储去跑一律被拒绝（退出码 **126**）。命令行里直接跑的程序没有 `cli_run` 的运行期看门狗，只有启动器启动前的内存预算检查。

---

## 五、中文与文件名、内存、权限

- **中文文件名、中文输出直接正常，不用加任何参数**（真机实测：跑中文文件名的脚本、写出并列出 `中文文件名.txt` 都正常）。遇到乱码先确认跑的是本工具的 `dart` 入口，再把原文告诉用户。
- **内存**：启动前预留 **512 MB**，过 **45%** 后台内存预算（不够退出码 126）；**经 `cli_run` 跑有 1.5 GB 运行期看门狗**（退出码 **125**）；命令行直跑没有运行期看门狗。Dart 自己不设内存上限，程序申请多少涨多少，所以「能用多少」由看门狗说了算。**一次只跑一个大活**（别和媒体、ffmpeg、其他大编译、R / Octave 大计算同时跑）。`cli_run` 默认 120 秒、上限 600 秒。
- **窄权限与下载文件夹**：外置 Dart 只能读写当前工作区、工具自己的家（`files/cli-home/dart`，模型连读都不许）；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录；本项目可读写 `pub-cache`。即使开了「整个存储」仍走窄规则；**绝不让 `dart` 或编出来的程序直接读写 Download**。需要 Download 里的数据时你先拷进工作区；交付产物先留工作区；白名单内成品用 `present_file` 出卡，可执行二进制等其它文件直接给路径。**临时文件**：工具进程的临时目录在工具家下的 `tmp/`；模型与工具之间不要用模型 shell 的 `$TMPDIR` 交接（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完立刻删。通用规则见 `cli`。

---

## 六、FFI：用 `cc dart` 编 C 库给 Dart 调用

Dart 用 `dart:ffi` 的 `DynamicLibrary.open` 加载共享库；库可以用统一入口 `cc dart` 编（自动带 Dart SDK 的 `include` 和 glibc 头，产物零依赖、无解释器）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" cc dart add.c -o lib/libadd.so
```

```dart
import 'dart:ffi';

typedef CAdd = Int32 Function(Int32 a, Int32 b);
typedef DartAdd = int Function(int a, int b);

void main() {
  final lib = DynamicLibrary.open('lib/libadd.so'); // 用工作区里的绝对路径最稳
  final add = lib.lookupFunction<CAdd, DartAdd>('add');
  print(add(2, 3));
}
```

- `cc dart` 只收纯 C（`.c` / `.i` / `.o` / `.a`），拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared`；`-o` 必须是工作区里的相对 `.so`。
- **`cc` 不能当工具内部的编译器**：`dart` 的构建脚本 / 工具内部自己调 `cc` 会失败（窄权限读不到工具链），改成模型分步做：先用 `cc dart` 编好库，再 `dart run` / `dart compile exe`。

---

## 七、内置命令、转递与失败回话

- **`builtin` 只放行第一批十个**：`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`。Dart 工具本身只可能在 pub 依赖里碰到 `git`；工具进程 `PATH` 里有 `files/bin/git`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` **不是自动拦截器**，`dart pub` 不会自动走它，git 依赖仍不能保证；其余九个跟 Dart 无直接关系。若 Dart 脚本要调它们，显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（内置子进程跑整机护栏，白名单不是隔离）。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的不能保证成功（如 `dart pub` 调 `git`、脚本里起 `bash`；`builtin` 不是自动拦截器），如实说「改成模型分步做」。

通用退出码：0 正常；126 被拒（内存预算 / 停用 / 工作区不合法 / 要跑的程序不在当前工作区）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 会报）；其它原样透传。通用证书、权限、超时回话见 `cli`。本工具专属：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；说明建议 12 GB 及以上；等其他重任务结束再试 |
| 退出码 126（提示已停用） | 用户关了「Dart（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 125，带「内存超过上限」 | 进程组超 1.5 GB 看门狗 | 如实告诉退出码和原文；拆小任务、分批处理，不要并行重活 |
| 运行编出来的程序返回 126 | 产物不在当前工作区，或直接执行了没经启动器 | 把产物放回当前工作区、按第四节经启动器跑；工作区之外就是跑不了 |
| `dart pub get` 报找不到 `git` / 克隆失败 | 依赖是 git 地址；工具进程 `PATH` 里有 `files/bin/git`，但跨 bionic/glibc 或窄权限不保证能直接调，`builtin` 也不是自动拦截器 | 如实说明这个包在手机上装不了；建议改用 pub 上的正式版本；不要去装 git |
| `dart pub get` 下载失败 / 校验值不对 | 网络不稳，或镜像那一刻没同步到 | 把原文告诉用户，稍后重试；**不要换源**（源设死也换不了）、不要关证书校验 |
| 证书校验报错 | 代理、系统时间异常或站点证书无效（`SSL_CERT_FILE` 已提供公共 CA） | **严禁关闭证书校验**；把原文告诉用户确认网络环境 |
| 某个选项不认识，或照网上文档做不通 | 版本是 3.13.7，不是最新版（3.14 起在这台手机上跑不了） | 以 `dart --help`、`dart <子命令> --help` 为准；如实说明版本钉在 3.13.7 |
| `Permission denied` / `No such file or directory`（碰了 Download、别的项目、工具家或受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| `dart test` 起不来 / 报缺包 | 项目没把 `test` 加进 `dev_dependencies`，或这一项没在手机上验证 | 先加 `test` 依赖；带 `test` 包真跑用例在手机上还没验证，如实告诉用户 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 编译 / 分析大工程耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run` 分步做 |
