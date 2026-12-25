---
name: cli-dotnet
description: "在手机上使用外置 C#（微软官方 .NET 10 SDK 10.0.405，长期支持版，入口 dotnet、子命令写成 dotnet <子命令>）：版本钉死不换版本、下载源只有微软官方服务器、NuGet 源已配好不要改、常用流程（new / build / run / test / publish）、能做什么和做不到什么、编出来的程序在工作区里直接跑、12 GB 内存建议、窄权限、退出码与失败回话。这份技能随 C#（外置）出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「C#（外置）」，且任务涉及编写、编译、运行、测试或发布 C# / .NET 工程（.csproj / .sln、控制台、类库、ASP.NET Core、单元测试、NuGet 包）时使用。"
---

# 外置 C#（微软官方 .NET 10 SDK 10.0.405）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「C#（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 .NET 10 SDK 10.0.405（运行时 10.0.16，长期支持到 2028 年 11 月；不升版，新能力另立新工具）。

- **装了什么**：**微软官方 .NET 10 SDK 10.0.405**（Linux arm64）。包含 C# 编译器、运行时、ASP.NET Core、NuGet 客户端，以及完整的语言和时区数据（ICU）。**下载源只有微软官方服务器（国内没有镜像）**。下载约 **237 MB**、装好约 **689 MB**（以「设置 → CLI」里显示的大小为准）。
- **设备建议**：**建议 12 GB 内存及以上的手机使用。** 手机内置没有 .NET，所以它**只有开关、没有档位**。
- **平台差异**：用**第二套 glibc（2.41）**；本地时区**跟设备走**；它是唯一让垫片对 `/proc/self/exe` 如实回答的工具（别的工具不变）。
- **真机验证过的**：`dotnet --version` = 10.0.405、`dotnet --info`、新建控制台工程并 build/run、新建 xUnit 工程并 `dotnet test`、新建 Web API 工程并 build、ASP.NET Core 起在 `127.0.0.1` 能取到返回、`dotnet nuget list source` 列出官方 + 华为云两个源、中文格式与本地时区正确；小工程峰值约 65–176 MB。
- **还没有逐项验证的**：`dotnet publish`、类库/NUnit/MSTest 模板、ASP.NET Core 经内置浏览器访问、看门狗 125 触发。

---

## 一、入口：只有一个 `dotnet`

```bash
dotnet --version
dotnet --info
dotnet new console -n Hello
dotnet build
dotnet run
dotnet test
dotnet publish -c Release
dotnet nuget list source
```

用 `cli_run` 调时**不给 `program`**（只有一个入口）：

```json
{ "name": "dotnet", "args": ["--version"] }
{ "name": "dotnet", "args": ["build"], "timeoutMs": 300000 }
{ "name": "dotnet", "args": ["test"], "timeoutMs": 600000 }
```

**写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run dotnet build
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 dotnet 自己的退出码。

五条硬规矩：

1. **没有 `dotnet-build`、`dotnet-test` 这类带前缀的入口**，子命令一律跟在 `dotnet` 后面。
2. **不要直接调 `sdk/`、`shared/` 或 `host/` 里的内部程序**；统一走 `dotnet`。看 SDK / 运行时信息用 `dotnet --info`。
3. **`zc_cli dotnet …` 等价于 `dotnet …`**。
4. **不要把常驻进程交给 `cli_run`**：`dotnet watch`、ASP.NET Core 的 `dotnet run` 起网站不会自己结束，`cli_run` 最长 **600 秒**（默认 **120 秒**），到点会被整组杀掉。**它们也不在 `cli_serve` 范围里**（`cli_serve` 这一版只支持 `php` / `python`，不支持 `dotnet`）；要起本地网站先真机确认真机支持和停止办法，没确认前如实说明这一项还没验证。
5. **写进独立 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run dotnet …` 写法，别直接写 `dotnet`。

`dotnet` 的 stdout、stderr 在 `cli_run` 里各截断 **200 KB**，不打印整个构建日志或大对象；子命令和参数以 **`dotnet <子命令> --help`**、**`dotnet --info`** 为准。

---

## 二、能做什么、做不到什么

- **能做**：控制台程序 / 类库（`dotnet new` / `build` / `run` / `publish`）；ASP.NET Core（Web API、MVC、最小 API，可本机监听 `127.0.0.1`）；单元测试（xUnit / NUnit / MSTest + `dotnet test`）；第三方 NuGet 包（使用已配好的源，`dotnet add package <包名>`）；**会编译**，编出来的程序**可以在当前工作区里直接跑**（见第五节）；带 ICU，中文格式正确，本地时区跟设备走。
- **不能做（如实说）**：
  - **WinForms / WPF**：只能在 Windows 上跑；**MAUI、Blazor 混合**：要安卓等工作负载，不建议也不要装。
  - **NativeAOT 发布仍然不带**：SDK 里没有 ILCompiler（原生编译包），而且还要 clang 等原生工具链；**Blazor WASM 的 AOT** 要 wasm 工具链，也不带。
  - **`dotnet watch` 这类常驻进程**：不要拿 `cli_run` 跑（最长 600 秒），也不在 `cli_serve` 范围。
  - **装工作负载**：不建议、也不要尝试。
  - **带原生库的 NuGet 包**：要看有没有 linux-arm64 版本；没有就装不了 / 跑不了，如实告知。
  - **要求 Windows / macOS / x86_64 的工程**：这台手机跑不了。

---

## 三、常用流程

```bash
dotnet new console -n Hello    # 1. 新建控制台工程
cd Hello
dotnet build                   # 2. 编译
dotnet run                     # 3. 运行
dotnet test                    # 4. 单元测试（xUnit / NUnit / MSTest 工程）
dotnet publish -c Release      # 5. 发布
dotnet nuget list source       # 看 NuGet 源（安装时已配好，不要改配置文件）
```

- 模板选择用参数（`-n`、`-o`、`--no-restore` 等）；不要靠交互式提示，`cli_run` 不接标准输入。
- 构建和测试耗时长时把 `timeoutMs` 调大（最多 `600000`），拆成先 `dotnet build` 再 `dotnet test`，不要把整条长链塞进一次 `cli_run`。
- 产物、`bin/`、`obj/` 都在当前工作区；不要把中间文件写到工具的家或下载文件夹。

---

## 四、NuGet：源已经配好，不要改

- 安装工具时已经往工具自己的家里预置了 NuGet 配置，配了**两个源：nuget.org（官方）+ 华为云**，哪个通用哪个；**用户不需要手动配置**，你也不要让用户去配。
- **不要去改 `NuGet.Config`**（它在工具自己的家里，模型连读都不许），也不要往工作区里另写一份源配置；要确认源用 `dotnet nuget list source`。
- **NuGet 包和 HTTP 缓存按项目隔离**：启动器用 `NUGET_PACKAGES={deps}/packages`、`NUGET_HTTP_CACHE_PATH={deps}/http-cache` 指向当前项目依赖目录的 `nuget`；在「设置 → 项目管理 → 项目依赖」里按项目看占用、清理。
- 还原 / 装包走 HTTPS；遇到源不通、证书或包不存在，把原文告诉用户。**严禁关闭证书校验**、不要换不明来源的源、不要拿别的包硬凑。
- 第三方包带原生库时先确认有 linux-arm64 版本；没有的话装上也跑不了，如实说明。

---

## 五、编译产物、运行边界与 `cc`

- **会编译**：`dotnet build` / `publish` 编出来的程序（apphost）是当前工作区里的 glibc 程序，**当前工作区里直接跑**；拷到下载文件夹、别的项目或外部存储去跑一律被拒绝（退出码 **126**）。编出来的程序同样在窄权限下，而且**比工具本身更窄**：只能读写当前工作区，**拿不到工具自己的家**；绝不能碰下载文件夹、其他项目、App 配置与凭据或受保护目录。命令行直跑没有 `cli_run` 运行期看门狗，只有启动器启动前的内存预算检查。
- **常驻服务**：ASP.NET Core 网站是常驻进程；`cli_run` 会等到超时（最长 600 秒），**也不在 `cli_serve` 范围**（只支持 php / python）。不要拿 `cli_run` 跑；用户要本地调试网站时先按已知真机方式处理（能监听 `127.0.0.1` 并返回，内置浏览器访问没单独验），没确认前如实说明。
- **`/proc/self/exe`**：只有这个工具让垫片如实回答（别的工具不变，已真机验证）；这是 dotnet 启动依赖的平台行为，不要改它。
- **用 `cc dotnet` 编 C 库给 C# 调用**（产物零依赖、无解释器；`cc dotnet` 没有 .NET 专属头，只编纯 C）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" cc dotnet add.c -o lib/libadd.so
  ```

  ```csharp
  [DllImport("lib/libadd.so", CallingConvention = CallingConvention.Cdecl)]
  static extern int add(int a, int b);
  // 或 NativeLibrary.Load("/绝对工作区路径/lib/libadd.so") 后取符号
  ```

  `[DllImport]` 建议用工作区里的绝对路径（或 `NativeLibrary.Load` 传绝对路径），别依赖系统库搜索路径。`cc` 只收 `.c` / `.i` / `.o` / `.a`，拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared`；`-o` 必须是工作区相对 `.so`。
- **`cc` 不能当工具内部编译器**：MSBuild 的 C/C++ 项目、构建脚本里调 gcc/clang 会失败（窄权限读不到工具链），改成模型分步做：先 `cc dotnet` 编好库，再 `dotnet build`。

---

## 六、内置命令、转递与 `Process.Start` / MSBuild `Exec`

- **`builtin` 只放行第一批十个**：`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`。C# 程序或 MSBuild 目标里可能用到 `git`、`make`、`node`、`zip`、`xz`、`7zz`、`jq`、`rg`、`tree`、`patch`。工具进程 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`（`files/bin` 有这些命令），但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 也不是自动拦截器；**`Process.Start` 和 MSBuild `<Exec>` 仍必须显式写成**：

  ```csharp
  new ProcessStartInfo("$ZCODE_NATIVE_DIR/libzctool.so", "builtin git --version")
  ```

  ```xml
  <Exec Command="&quot;$(ZCODE_NATIVE_DIR)/libzctool.so&quot; builtin jq -r .version package.json" />
  ```

  内置子进程跑整机护栏，白名单不是隔离。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的会失败（如 MSBuild 目标里调 `bash` / `cc`、`dotnet watch`），如实说「改成模型分步做」。

---

## 七、内存、窄权限与失败回话

- **内存**：启动前过 45% 后台内存预算（预留 **768 MB**，不够退出码 **126**）；经 `cli_run` 跑有 **2 GB** 运行期看门狗（退出码 **125**）。真机峰值（小工程）：`--info` 约 65 MB、新建工程约 161 MB、编译控制台约 167 MB、运行约 116 MB、xUnit 测试约 173 MB、编译 WebAPI 约 176 MB。启动器已关掉常驻的 MSBuild / Roslyn 服务（别自己开）。**一次只跑一个大活**（别和媒体、ffmpeg、Rust / JDK / Dart 大编译、Python / R / Octave 大计算同时跑）。先 `build` 再 `test`，不要并行多个 `dotnet build`。
- **窄权限**：只能读写当前工作区、工具自己的家（`files/cli-home/dotnet`，模型连读都不许）；只读自己的程序目录、配套 glibc 2.41 运行库、CA 证书目录（`cli-certs`）、系统只读目录；本项目可读写 `nuget`（`NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH`）。即使开了「整个存储」仍走窄规则；**绝不让 dotnet 或编出来的程序直接读写 Download**；输入先拷进工作区；文档、zip 等白名单内成品用 `present_file` 出卡，二进制等其它文件直接给路径。**临时文件**：工具进程的临时目录在工具家 `tmp/`；模型与工具之间不要用模型 shell 的 `$TMPDIR` 交接（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完删。通用规则见 `cli`。
- **退出码**：0 正常；126 被拒（预算 / 停用 / 工作区不合 / 要跑的程序不在工作区）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 报）；其它原样透传。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「C#（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；说明建议 12 GB 及以上；等其他重任务结束再试 |
| `dotnet: command not found` / 找不到 SDK / 运行时 | 没装、被停用或安装损坏 | 确认入口和版本；没装让用户去「设置 → CLI」安装，不要下载别的 SDK |
| NuGet 还原失败 / 找不到包 / 源超时 | 网络不通、包不存在，或只有微软源在慢网下很慢 | 把原文告诉用户；确认 `dotnet nuget list source` 两个源都在；**不要改 NuGet.Config**、不要换来源、不要关证书校验 |
| NuGet 包带原生库，还原或运行失败 | 包里没有 linux-arm64 版本，或需要现场编译 | 如实说明这个包在手机上跑不了；建议换纯托管包或上电脑 |
| WinForms / WPF / MAUI / Blazor 混合 / **NativeAOT** 报错或找不到目标 | 需要 Windows / 安卓工作负载 / 原生工具链（NativeAOT 还要 SDK 没有的 ILCompiler 和 clang） | 如实说明不支持；不要装工作负载或换 SDK 硬试 |
| `dotnet watch` / 网站起不来或命令超时（超过 600 秒） | 常驻进程不能拿 `cli_run` 跑；也不在 `cli_serve` 范围 | 不要拿 `cli_run` 跑常驻进程；编译 / 测试耗时长就调大 `timeoutMs`（上限 `600000`）或分步做 |
| 运行编出来的程序返回 126 | 产物不在当前工作区，或没经启动器 | 把产物放回当前工作区再跑；工作区之外就是跑不了 |
| 中文格式 / 时间不对 | 语言数据没加载，或时区环境不对 | 先跑 `dotnet --info` 看实际信息；如实转告用户，不要自己设环境变量绕 |
| `Permission denied`（碰了 Download、别的项目、工具家、受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 编译 / 测试耗时长 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run` 分步做 |
