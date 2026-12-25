---
name: cli-libtv
description: "在手机上使用官方 Linux 版 libtv 命令行操作 LibTV：查看账户、工作区、画布、脚本、节点与分组，生成图片和视频，上传与下载产物，讲清登录必须由用户本人完成、本地绑定目录、窄权限与下载文件夹规矩、开关关着或失败怎么回话。这份技能随 libtv 出现，没装这个工具时不存在；开关关掉时也不出现；卸载工具后消失。"
when_to_use: "手机上已安装并开启 libtv，且任务涉及操作 LibTV 账号、工作区和画布、节点、生成图片或视频、上传媒体或下载产物时使用。"
---

# libtv（操作 LibTV 画布、生图与生视频）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了 `libtv`（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 `libtv` 1.2.0（内嵌 Node `v22.23.1`；不升版，新能力另立新工具）。

- **装了什么**：官方 Linux（glibc）版 `libtv` 命令行工具（真机基线 `1.2.0`），用于操作 LibTV 账户、项目（工作区）、画布、脚本、节点、分组，执行媒体上传、图片/视频生成与产物下载。
- **控制权**：`libtv` 没有内置替代工具，只配一个开关（无档位切换）；开关关掉后模型和用户终端都不能用。

---

## 一、怎么调用与本地绑定规矩

- **命令里直接写**（工作目录就是当前项目目录，支持相对路径、管道与重定向）：

  ```bash
  libtv --version
  libtv status
  libtv status | jq '.binding'
  ```

  `libtv`（以及 `zc_cli`）是交互 shell 里的函数，只在直接敲的命令里有。
- **写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run libtv status
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 libtv 自己的退出码。
- **用 `cli_run` 调**（要单独拿输出或指定超时时）：`{ "name": "libtv", "args": ["status"], "timeoutMs": 300000 }`。`cli_run` 不经 shell、不接 stdin、stdout/stderr 各截断 200 KB；默认超时 120 秒、上限 **600 秒**。路径尽量写绝对路径或工作区相对路径。
- **先查帮助，不编参数**：具体子命令与选项一律以 **`libtv --help`** 和 **`libtv <子命令> --help`** 为准。
- **本地绑定**：`libtv` 把当前目录绑定的工作区、画布和默认分组记在当前工作目录的 **`<cwd>/.libtv/project.json`**（由 `libtv workspace use`、`libtv project use`、`libtv group use` 维护）。依赖当前目录的操作优先在当前项目工作区里用命令行方式执行；若用 `cli_run` 操作节点，带 `-p <画布UUID>` 指明画布。
- **生成类命令（`--run`）耗时较长**：带 `--run` 会一直等到出结果才返回；用 `cli_run` 时把 `timeoutMs` 给到最大（`600000`），可能更久或需要用户交互（如登录）时改用命令行方式。

---

## 二、登录与退出登录（登录必须由用户本人完成）

1. **先查登录态**：排障和开工前先跑 `libtv status`；未登录时返回 JSON 中 `"auth": { "loggedIn": false, ... }`。凭据存在 `libtv` 自己的家里（`files/cli-home/libtv/.libtv/credentials.json`），**只有 `libtv` 进程能读写，模型连读都不许**；绝不要尝试读写或往 `files/cli-home/libtv/` 里塞文件。
2. **浏览器登录（`libtv login web`）**：
   - 会在手机上起临时回调服务、把登录链接写到 **stderr**，并一直等到用户在浏览器里登完才返回。
   - **不要用 `cli_run` 跑它**：未返回前拿不到链接，超时强杀后链接也会失效。
   - 用命令行放到后台并把 stderr 重定向到当前工作区的临时文件，两秒后读出链接原样发给用户：

     ```bash
     libtv login web 2> libtv-login.log & sleep 2; cat libtv-login.log
     ```

   - 请用户在**这台手机上的浏览器**里打开链接完成登录（手机号和验证码由用户自己输，不要问也不要猜）；之后用 `libtv status` 确认已登录，登上（或用户说先不登了）立刻删掉 `libtv-login.log`。
3. **手机号验证码登录（`libtv login phone`）**：短信验证码只能用户自己看、自己提供，分两步：先 `libtv login phone -p <手机号>` 发短信，再把用户收到的验证码填进去 `libtv login phone -p <手机号> -c <验证码>`（详细参数以 `libtv login --help` 为准）。
4. **退出登录**：用户可随时到「设置 → CLI」点「清除登录」；若让你代劳，执行 `libtv logout`（调用服务端退登并清本地凭据）。

登录态持久化在 `libtv` 自己的家里，下次不用再登。

---

## 三、常用命令速查（以 `libtv --help` 为准）

```bash
libtv status                                          # 登录态、生效账户/团队、当前目录绑定与状态文件路径
libtv account info                                    # 当前账号和团队
libtv workspace list                                  # 项目（工作区）列表
libtv project list                                    # 画布列表
libtv node create 名字 -t image --prompt "…" --run    # 建节点并生成一次（不加 --run 只建不生成）
libtv download -n 节点名 --watermark false -o .       # 下载到当前工作区（--watermark 必填：会员 false / 非会员 true）
```

- `--watermark` 不确定传哪个时先试传一个值，报错会明确告知该传哪一个。
- 其他子命令（`upload` 媒体上传、`image`、`video`、`script`、`group`、`model`、`--verbose` 排障输出）以 `libtv <子命令> --help` 为准。

---

## 四、权限、下载文件夹、证书、临时文件与内置命令

- **窄权限**：`libtv` 只能读写**当前工作区**和**工具自己的家（`files/cli-home/libtv`，模型不可碰）**；只能只读自身程序目录、glibc 运行库、CA 证书目录（`cli-certs`）和系统只读目录。即使「文件访问范围」开了「整个存储」，外置工具仍走窄规则。通用规则见 `cli`。
- **HTTPS 证书校验**：启动器已通过 `SSL_CERT_FILE` 指向引擎内的 `cli-certs/cacert.pem`，HTTPS 正常校验；**严禁关闭证书校验**。
- **绝不碰下载文件夹（`Download`）**：`libtv download -o` 始终写**当前工作区**（如 `.` 或 `.zcode/artifacts/...`），不要把 `-o` 指到下载文件夹（会被窄护栏拦截）。产物落工作区后用 `present_file` 交付最终图片/视频出卡；用户明确要求放进下载文件夹时再由你单独搬运。要上传下载文件夹里的素材，先由你拷进当前工作区再交给 `libtv`。
- **临时文件**：工具进程临时目录由启动器指到 `libtv` 家目录下的 `tmp/`；**模型与工具交接不要用模型 shell 的 `$TMPDIR`**（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`）；工作区里的 `libtv-login.log` 等临时文件用完立刻删。
- **内存预算**：启动前过 **45% 后台内存预算检查**（按 **128 MB** 预估留量），常规命令占用较轻，预算不足时被启动器拒启（退出码 126）。
- **`cc` / `builtin` / `serve` 都不适用**：`cc libtv` 没有 libtv 开发头（只按通用 C 库带 glibc 头），libtv 命令行不加载 `.so`；`cc` 也不能当工具内部编译器（窄权限读不到工具链）。libtv 自身不调外部命令，`builtin` 十个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`）在它内部用不上；包装脚本里若在工具子进程里要调内置命令，显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（整机护栏，白名单不是隔离）。其余命令（第二批 `bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`，以及只有 shell 函数的 `zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）走模型转递：不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`）；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。**`serve`（`cli_serve`）只支持 php / python，不含 libtv**。

---

## 五、遇到失败怎么回话

通用退出码 125 / 126 / 127 / 124、证书、权限、预算回话见 `cli`；本工具专属：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 提示「已停用」（退出码 126） | 用户在「设置 → CLI」关了 `libtv` | 如实告知当前关闭（模型和终端都不能用），请用户到「设置 → CLI」打开开关；**不要换路子或绕过** |
| `status` 返回 `"loggedIn": false` 或未登录 | 还没登录，或凭据已失效 / 被清除 | 按第二节引导用户自己完成浏览器登录或手机号验证码登录 |
| `--watermark` 相关报错 | 会员与非会员水印参数传反 | 按报错切换 `--watermark false` / `true` 后重试 |
| `Permission denied`（碰了 Download、其他项目或 `files/cli-home/libtv`） | 被窄护栏拦下 | 绝不绕过；Download 上传 / 导出按第四节搬运；凭据或受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 生成任务较久，或误用 `cli_run` 跑交互登录 | 生成类命令把 `timeoutMs` 设到 `600000` 或改用命令行 / `zc-tool run`；登录严禁走 `cli_run` |
| 退出码 126 且有启动器 / 预算提示，或被信号终止 | 后台内存超 45% 预算被拒启，或被系统信号结束 | 把退出码 / 信号和原文告诉用户；预算不足时等其他重任务结束后重试 |
| 网络或 TLS 证书报错 | 连不上服务端、登录异常，或代理 / 证书问题 | 先 `libtv status` 核对登录态，必要时加 `--verbose` 看简明报错（切勿泄露凭据、**严禁关证书校验**），如实告知用户 |
