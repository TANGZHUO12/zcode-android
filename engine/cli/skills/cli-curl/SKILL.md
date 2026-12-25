---
name: cli-curl
description: "在手机上使用 curl（外置）7.74.0（Debian 11 官方包）以及和内置 fetch / requests / 内置浏览器的分工：讲清调用方式（第一个参数带 -q）、永远带 --max-time、下载落工作区与断点续传、上传与 cookie、HTTPS 证书校验（严禁 -k）、不碰工具自己的家、不主动访问内网和回环地址、开关关着怎么回话。这份技能随外置 curl 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 curl，且任务涉及命令行 HTTP/HTTPS 调试、接口测试、文件上传、断点续传、cookie、查看响应头与握手耗时，或者拿不准该用内置 fetch / requests / 浏览器还是外置 curl 时使用。"
---

# 外置 curl（和内置 `fetch` / `requests` / 内置浏览器怎么分工）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「curl（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 **7.74.0**（不升版，新能力另立新工具）。

- **装了什么**：`curl` **7.74.0**（Debian 包版本 `7.74.0-1.3+deb11u16`，带 Debian 后续安全补丁），官方 Linux（glibc，arm64）版，安装时直接从 **Debian 11 的官方软件包**（Debian 官方归档和国内镜像站）原样取出——程序和随包的 29 个共享库都是原文件，一字节没改。装好约 13.5 MB（程序加库），另带约 0.6 MB 许可说明（`LICENSES/`）。
- **控制权**：安装、卸载和开关全由用户在「设置 → CLI」做。`curl` 和内置工具有重叠，只配一个开关（**没有档位**，和 `libtv` 一样）。开工前拿不准是不是外置这一份，先 `curl -q --version` 看第一行是不是 `curl 7.74.0`。

---

## 一、和内置工具怎么分工：内置做不到的才用 `curl`

| 维度 | 内置 `fetch` / `python_run`（`requests`） | 内置浏览器（`zcode-browser`） | 外置 `curl`（CLI） |
|---|---|---|---|
| 适合的活 | 脚本里顺手发 HTTP/HTTPS 请求、拉小文件、边抓边解析 | 要跑页面 JS、复用登录态、过验证码、截图 / 转 PDF 的网页 | 命令行接口调试、上传、断点续传、跨命令保存 cookie、看响应头与握手耗时、排查代理 / DNS / TLS |
| 权限 | 工作区 + Download（跟随权限设置） | `.zcode/artifacts/<会话ID>/` | 窄权限：当前工作区、自己家、只读程序目录、CA 证书目录与系统只读；没有专属依赖子目录；**绝不碰 Download** |
| 保护 | 跟随引擎 / `python_run` | 独立浏览器面板 | 启动前过 **45% 后台内存预算**（按 **64 MB** 预估留量）；**没有运行期看门狗**，只有 `cli_run` 超时 |

1. **用户点名听用户的**：明确说用 curl 或贴了 curl 命令就照办；开关中途被关，按第三节如实告知去「设置 → CLI」打开，**不要换路子或绕过**（内置能先替着做时先征求同意）。
2. **默认走内置**：写 Node / Python 脚本顺手拉接口用自带的 `fetch` / `requests`；要页面渲染或登录态走内置浏览器。不要拿 `curl` 去硬抓空壳 HTML。
3. **内置做不到的才用 `curl`**：上传文件（`-T` / `-F`）；断点续传、分段、重试（`-C -`、`-r`、`--retry`）；跨命令 cookie（`-c` / `-b`）；响应头 / 状态码 / 耗时（`-I`、`-D`、`-w`、`%{json}`）；限速、连接超时、并发（`--limit-rate`、`--connect-timeout`、`-Z`）；排查代理 / DNS / TLS（`-v`、`-x`、`--resolve`）；非 HTTP 协议（只测过三种，见第四节）。

---

## 二、硬规矩（先读这一节）

1. **不往工具自己的家写东西，不建 `.curlrc`；调用时第一个参数带 `-q`**。启动器把 `HOME` 换成了 `curl` 自己的家（`files/cli-home/curl`），`curl` 进程可读写而你（模型）**连读都不许**。`curl` 默认每次启动都加载家目录下的 `.curlrc`，建了它之后每次都会静默加载、你读不回来——所以**不建 `.curlrc`**；`-o` / `-c` / `-D` / `--trace` / `--cacert` / `-K` 的路径一律放当前工作区；**`-q` 永远放第一个参数**：命令行写 `curl -q …`，`cli_run` 写 `"args": ["-q", …]`。要配置文件用 `-K <工作区里的文件>`；不用 `-n` / `--netrc`。
2. **永远带 `--max-time`**（建议再加 `--connect-timeout`），不让它挂到被外层超时强杀。
3. **不主动访问内网和回环地址**：不拿 `curl` 去探 `127.0.0.1`、`localhost`、`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`、`*.local`、`::1`，也不连别的 App 的本地套接字。用户明确要求时才做，并在回话写明目标。护栏只管文件、**不管网络连接**——判断的是目标的实质，不是写法。
4. **严禁关闭证书校验**：绝不加 `-k` / `--insecure`（原因见第四节）。
5. **严禁把下载的内容直接交给 shell**：`curl … | sh`、`curl … | bash` 属于命令底线，永远不会执行；也不要下成脚本不核对就悄悄执行。
6. **下载先落工作区**：`-o` 目标永远是当前工作区里的路径（先写 `.part`，确认退出码 0 再改名）；**绝不碰 Download**。下载完成并改名后，白名单内成品用 `present_file` 出卡，其它文件直接给路径；用户明确要求进 Download 时再单独搬。
7. **大文件上传用 `-T`**，不用 `--data-binary @大文件`（会整个读进内存）；并发下载给 `--parallel-max`（默认 50 路），一般不超过 4。

---

## 三、怎么调用（含脚本写法）

- **命令里直接写**（工作目录就是当前项目目录，支持相对路径、管道与 `jq` 配合）：

  ```bash
  curl -q --version
  curl -q -fsSL --connect-timeout 15 --max-time 120 -o data.json.part https://example.com/data.json \
    && mv data.json.part data.json
  curl -q -fsS -D headers.txt -o body.bin --max-time 60 https://example.com/api
  ```

  `curl`（以及 `zc_cli`）是交互 shell 里的函数，只在直接敲的命令里有。
- **写进 `.sh` 脚本 / 构建系统 / 在别的工具里跨工具调用**：用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run curl -q -sS -I --max-time 30 https://example.com
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 curl 自己的退出码。
- **用 `cli_run` 调**（要指定超时或单独拿输出时）：

  ```json
  { "name": "curl", "args": ["-q", "-sS", "-I", "--max-time", "30", "https://example.com"], "timeoutMs": 60000 }
  ```

  `cli_run` 不经 shell、不接 stdin（`-T -`、`@-` 用不了）、stdout / stderr 各截断 **200 KB**（参数最多 64 个，每个不超过 4096 字符）；默认超时 120 秒、上限 **600 秒**。下载文件务必带 `-o <工作区内的路径>`，别让二进制吐到 stdout。
- **这个版本要注意的**：选项以 **`curl -q --help`** / **`curl -q --help all`** / **`curl -q --version`** 为准。**7.74.0 没有** `--json`（发 JSON 用 `-H 'Content-Type: application/json' --data '…'`）、`--fail-with-body`、`--no-clobber`、`--rate`、`--variable`、`--aws-sigv4`；**有** `-Z` / `--parallel`、`--parallel-max`、`--retry-all-errors`、`--etag-save` / `--etag-compare`、`%{json}`、`--compressed`、`--unix-socket`。
- **安全习惯**：先写 `.part` 再改名；敏感凭据不泄露（传认证头不配合 `-v` 刷进对话，排查完删掉临时 cookie jar 和响应头文件）。

---

## 四、证书、代理、DNS 与权限边界

- **窄权限**：`curl` 只能读写当前工作区、工具自己的家；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录。即使开了「整个存储」仍走窄规则；它没有专属依赖子目录。**绝不碰 Download**；输入先拷进工作区，白名单内最终成品用 `present_file` 出卡，其它文件直接给路径。通用规则见 `cli`。
- **HTTPS 证书校验**：启动器通过 `SSL_CERT_FILE` 指向引擎内置公共 CA 根证书包（`cli-certs/cacert.pem`），标准 HTTPS 正常校验；安卓上没有它编译时默认的证书包，校验**全靠**启动器设的这个变量。**严禁 `-k` / `--insecure` 关闭校验**：证书过期、自签名或代理证书报错（退出码 60）时把原文告诉用户确认站点或网络环境。
- **代理**：命令行和 `cli_run` 两条路都继承 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`（含小写）。要确保走或不走某个代理，显式写 `-x` / `--noproxy`。
- **DNS 与解析**：只解析 IPv4（垫片只做 A 记录）——`-4` 正常，**`-6` 解析不了**，只有 IPv6 地址的站点连不上。没有 `/etc/hosts`：`localhost` 由 DNS 解析、不保证，访问回环服务一律写 `127.0.0.1`（并遵守第二节第 3 条）。
- **协议**：只验证过 `http`、`https`、`file`，这份技能也只讲这三种；`--version` 里列着的另外 21 种（`ftp` / `sftp` / `scp` / `smtp` / `imap` / `ldap` / `mqtt` / `rtmp` / `rtsp` / `smb` / `telnet` 等）都没实测过，不要主动用；用户点名时先说明没验证过，失败如实报告。**没有 HTTP/3**；`https` 支持 HTTP/2。
- **本地套接字**：`--unix-socket` 只连当前工作区里你自己起的；不主动连别的 App 的。
- **内存**：启动前 45% 预算按 **64 MB** 预估（不够退出码 126）；**没有运行期看门狗**，两条路都只有超时兜底。真机峰值：`--version` 3–7 MB、限速下载小包 11 MB；大文件、多路并发峰值没测过，守第二节第 7 条。
- **临时文件**：工具进程的临时目录在工具家下的 `tmp/`；模型与工具之间不要用模型 shell 的 `$TMPDIR` 交接（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完删。

---

## 五、内置命令、转递与 `cc`

- **`builtin` 白名单不含 curl**：工具里要调 curl 时走 `"$ZCODE_NATIVE_DIR/libzctool.so" run curl …`，不能写成 `builtin curl`（会被拒）。`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`；curl 相关脚本里可能配合 `jq`、`zip`、`xz`、`7zz`、`tree`、`rg`、`patch`、`make`、`node`、`git`，工具内部要调时必须显式 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（内置子进程跑整机护栏，白名单不是隔离）。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的会失败，如实说「改成模型分步做」。
- **`cc` 与本工具无关**：`cc curl` 没有 libcurl 开发头（只按通用 C 库带 glibc 头），curl 命令行本身不加载 `.so`；要写 C 调 HTTP 不在本工具范围。`cc` 也不能当工具内部编译器（窄权限读不到工具链）。

---

## 六、遇到失败怎么回话

通用退出码 125 / 126 / 127 / 124、证书、权限、预算回话见 `cli`；本工具专属：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 提示「已停用」（退出码 126） | 用户关了「curl（外置）」 | 如实告知当前是关闭状态，请用户去「设置 → CLI」打开开关；**不要换路子或绕过**（内置能先替着做时先征求同意） |
| stderr 写着「用的是系统自带的 `/system/bin/curl`」 | 外置版没装或被停用，命令行里的 `curl` 回落到系统自带的旧版 | 如实说明现在跑的不是外置版，请用户到「设置 → CLI」安装或打开开关；不要拿系统 `curl` 硬凑 |
| 退出码 60（证书校验没过） | 站点证书过期、自签名，或代理 / 系统时间异常 | **严禁加 `-k` / `--insecure`**；把原文告诉用户确认站点或网络环境 |
| 退出码 77 | 读不了 CA 文件（`--cacert` 指的文件读不到，或引擎 `cacert.pem` 不在） | 检查 `--cacert` 是否工作区里读得到的文件；否则照实告知证书包有问题 |
| 退出码 6 / 7 / 35 | DNS 解析不了（含只有 IPv6 的站点）、网络不通、代理端口不对、目标拒连 | 把退出码和 stderr 原文告诉用户；先怀疑 `-6` 或代理变量，去掉再试 |
| 退出码 28（超时） | 到了 `--max-time` / `--connect-timeout`，或 `cli_run` 的 `timeoutMs` | 适当调大 `--max-time`（`timeoutMs` 上限 600000）；大文件改命令行并 `-C -` 续传 |
| 退出码 23 / 37 | `-o` 目标或 `file://` / `@文件` 指的文件在范围外（Download、引擎、别的项目），被窄护栏拦下 | 绝不绕过；Download 按第二节第 6 条由你在工作区和下载文件夹之间搬运；其余照实说不允许访问 |
| `[命令底线]` 拒绝执行 | 触发命令底线（如 `curl … \| sh`） | 绝不绕过；如实告知被拦截，改为先下载到工作区、看清内容再处理 |
| 退出码 126 且有启动器 / 预算提示，或被信号终止 | 后台内存超 45% 预算被拒启，或被系统信号结束 | 清理或保留工作区 `.part`；把退出码 / 信号和原文告诉用户，预算不足建议等其他重任务结束 |
