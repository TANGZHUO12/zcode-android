---
name: cli-ssh
description: "在手机上使用外置 SSH（OpenSSH 10.0p2 客户端）：密钥自己用 ssh-keygen 生成在工具的家、公钥给用户去加，ssh 执行远端命令、scp / sftp 传文件、端口转发，以及 git 走 SSH（github.com 等）。讲清只能密钥认证、没有伪终端、只能 IPv4、未知主机直接拒绝不挂起，以及必须知道的风险（私钥可能被外传、护栏管文件不管网络、远端权限等于密钥在服务器上的权限）。"
when_to_use: "用户装了并打开外置 SSH，且任务要连远程主机（ssh / scp / sftp）、把工作区文件传到远端或取回来、做端口转发，或者让 git clone / fetch / push 走 git@ 或 ssh:// 地址时使用。"
---

# 外置 SSH（OpenSSH 客户端）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「SSH（外置）」（没装或开关关掉时这份技能不存在）。

- **装了什么**：OpenSSH **10.0p2**（Debian 13 trixie 官方包 `openssh-client 1:10.0p1-7+deb13u4`，linux/arm64，用引擎已有的第二套 glibc 2.41）。18 个 Debian 包，下载约 5 MB、装好约 15 MB（48 个文件，另带 `SOURCES.txt` 和 `LICENSES/`）。全部可执行文件都装了（外置工具清单共 17 个；OpenSSH 版本钉死 10.0p2，不升版，新能力另立新工具）：
  - 主入口 `ssh`，另有 `scp`、`sftp`、`ssh-keygen`、`ssh-keyscan`、`ssh-add`、`ssh-agent`（`cli_run` 的 `program` 选，或直接写同名命令）；
  - 磁盘上还有 `ssh-argv0`、`ssh-copy-id`（`#!` 脚本，经启动器跑不了，**不要调用**）和 `lib/openssh/` 下三个 helper（只落盘）；
  - `etc/ssh/ssh_config`（系统配置默认不读，命令里建议 `-F /dev/null`）。
- **控制权**：安装、卸载、开关都在「设置 → CLI」里由用户做，你没有安装或改设置的工具。没有档位。

## 一、先读：硬限制和风险

### 硬限制（不解决就白试）

1. **只能密钥认证，没有交互终端（伪终端）**。密码、密钥口令、键盘交互、未知主机的「yes/no」确认都做不了；读不到终端一律按「否」处理，**直接拒、不挂起**。所以：
   - 密钥必须**没有口令**（`-N ''`）；
   - 命令里加 `-o BatchMode=yes`（不重试、不提示）；
   - 没记录过的主机会直接失败（`Host key verification failed`），第一次连用 `-o StrictHostKeyChecking=accept-new`（首次自动记录，之后主机密钥变了就拒），或先记录再连；
   - 不能用 `ssh` 登录后开交互 shell；远端命令写成 `ssh 主机 '命令'`。
2. **只能连 IPv4**。垫片的 DNS 只查 A 记录：IPv4 地址和域名正常，IPv6 字面量 / 只有 AAAA 的主机连不上（会明确失败）。GitHub 的 22 端口被挡时用 `ssh.github.com:443`（`ssh -p 443 git@ssh.github.com`）。
3. **`~` 是 SSH 工具的家，不是你 shell 的家**。
   - 工具的家是 `<App>/files/cli-home/ssh`，`~/.ssh/` 就是 `<App>/files/cli-home/ssh/.ssh/`（`pw_dir`，由启动器设的 `ZC_PASSWD` 提供）。
   - 在你的 bash 里写 `~` 会被 shell 展开成 `<App>/files/home`（错的地方）；要写工具的家，用 `"$HOME/../../files/cli-home/ssh/.ssh/…"`（`$HOME` 是 `<App>/files/home`，往上一级是 `files`、再往上一级就是 App 目录）。
   - `ssh -i '~/.ssh/id_ed25519'`（**单引号**，让 OpenSSH 自己按 `pw_dir` 展开）或直接给绝对路径都行；`ssh-keygen -f` **不展开 `~`**，必须给绝对路径（或 shell 展开后的 `$HOME/../../files/cli-home/ssh/...`）。
   - `cli_run` 不经 shell：`~`、`$VAR` 不会展开，路径请用绝对路径（`ssh -i` 除外，OpenSSH 自己会展开开头的 `~`）。
4. **`/etc/passwd` 不存在**。启动器给这个工具设了 `ZC_PASSWD`，垫片如实回答 `getpwuid` / `getpwnam`（`~` 展开靠它）；别绕过启动器直接跑二进制（也跑不了）。
5. **`scp` / `sftp` 必须带 `-S` 指定 ssh 程序**。这两个程序里写死的 ssh 路径是 Debian 的 `/usr/bin/ssh`，安卓上不存在；`-S` 传工具目录里的 `ssh` 绝对路径（`"$HOME/../../files/cli/ssh/bin/ssh"`，shell 里 `$HOME` 是 `<App>/files/home`，展开后就是 `<App>/files/cli/ssh/bin/ssh`），护栏会把子进程 ssh 转交回 CLI 启动器带着窄权限跑。不加 `-S` 会报 `execvp: No such file or directory`。`cli_run` 不经 shell、不展开变量，`-S` 后面先在 shell 里用 `echo "$ZCODE_P26_APP_DIR/files/cli/ssh/bin/ssh"` 展开出真实绝对路径再填进去（不要手写死路径）。

### 风险（必须如实告诉用户，自己也守住）

- **模型能把你工具家里的私钥外传**：`scp` / `sftp` 和 `ssh` 都是工具进程，能读自己的家。只要连得到一台外部主机，`scp ~/.ssh/id_ed25519 对方:…` 就能把私钥送走。**不要主动导出私钥，也不要把私钥内容打进对话**；公钥要用 `ssh-keygen -y -f <私钥>` 打在标准输出里拿（不要用 `cat`，你的 shell 读不了那个家）。
- **密码箱做好之前，用专门的低权限密钥**：只给这台手机生成一把单独的钥匙，不要复制用户个人主密钥 / root 密钥；建议用户在服务器 `authorized_keys` 里加 `restrict`（先关掉转发 / agent / X11 / pty / rc），需要什么再逐项开；按需加 `from="网段/地址"`、`command="固定脚本"`（脚本把 `SSH_ORIGINAL_COMMAND` 当不可信输入，不要 `eval`）。
- **护栏管文件、不管网络**。外置 SSH 走的是和其余工具同一把启动器、同一套窄权限、同一层 glibc 护栏和垫片，文件访问照样受限；但**网络没有护栏**：模型能连任意主机和端口、做 `-L` / `-R` / `-D` 转发，`-o ProxyCommand=…`、`sftp` 的 `!命令` 起的本地命令只受整机护栏、没有这个工具的窄权限（和 PHP 的 `system()` 一样）。**不要主动访问本机回环 / 局域网服务**，不要用 `-R` 把手机回环端口（引擎、桥、终端网关）暴露给远端；`-A` 代理转发默认不要开。
- **远端权限 = 那把密钥在服务器上的权限**，手机护栏完全管不到远端：模型在远端执行什么，服务器就按那个账号的权限做。推送到 GitHub 前照旧先得到用户同意。
- **未知主机首次信任是 TOFU**（`accept-new`）：第一次的指纹要和用户带外核对（服务器控制台 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`；GitHub 的指纹以 GitHub 官方文档为准）。

## 二、密钥和 known_hosts（都在工具的家）

密钥目录：`$HOME/../../files/cli-home/ssh/.ssh/`（0700，模型的文件工具和 shell 读写不到；只有外置 SSH 的工具进程能碰）。

生成一把 ed25519 无口令密钥（`-f` 给绝对路径，`ssh-keygen` 会自己建 `.ssh` 目录）：

```bash
ssh-keygen -t ed25519 -N '' -C 'zcode-ssh' -f "$HOME/../../files/cli-home/ssh/.ssh/id_ed25519"
```

或者用 `cli_run`（不经 shell，先把 `$ZCODE_P26_APP_DIR/files/cli-home/ssh/.ssh/id_ed25519` 在 shell 里展开成真实绝对路径再填进 `args`）：

```json
{ "name": "ssh", "program": "ssh-keygen", "args": ["-t", "ed25519", "-N", "", "-C", "zcode-ssh", "-f", "$ZCODE_P26_APP_DIR/files/cli-home/ssh/.ssh/id_ed25519"] }
```

拿到**公钥**给用户去加（会打印在标准输出，模型能看见，不会泄露私钥）：

```bash
ssh-keygen -y -f "$HOME/../../files/cli-home/ssh/.ssh/id_ed25519"
ssh-keygen -l -f "$HOME/../../files/cli-home/ssh/.ssh/id_ed25519.pub"   # SHA256 指纹
```

把公钥原文贴给用户，请用户加到服务器 / GitHub 账号的 `authorized_keys` / SSH keys 里。**不要**把私钥贴出来或复制到工作区、下载文件夹、别的项目。`ssh-copy-id` 是 `#!` 脚本、经启动器跑不了，别调用它；让用户手动加公钥。

`known_hosts` 在工具家：`$HOME/../../files/cli-home/ssh/.ssh/known_hosts`。第一次连接用 `-o StrictHostKeyChecking=accept-new`：连接成功时 `ssh` 自己把主机密钥写进去；之后一律用 `StrictHostKeyChecking=yes`（主机密钥变了直接拒）。要提前看主机密钥指纹可以用 `ssh-keyscan -t ed25519 主机`（输出打到 stdout，和用户带外核对），但**你的 shell 写不进工具的家**，别用 `>> known_hosts` 重定向——让 `ssh` 用 `accept-new` 记录。

## 三、怎么用

### 1. 两种跑法

- **命令里直接写**（交互 shell 函数，工作目录是当前工作区）：
  ```bash
  ssh -V
  ssh -F /dev/null -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=30 \
      -i '~/.ssh/id_ed25519' user@host 'uname -a'
  scp -S "$HOME/../../files/cli/ssh/bin/ssh" -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
      ./dist/app.tar.gz user@host:/tmp/app.tar.gz
  sftp -S "$HOME/../../files/cli/ssh/bin/ssh" -b upload.sftp user@host
  ssh -F /dev/null -N -o ExitOnForwardFailure=yes -L 8080:127.0.0.1:80 user@host
  ```
  主入口是 `ssh`；`scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent` 各有同名 shell 函数；`zc_cli ssh …` 等价于主入口。
- **写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）；子入口用 `--program` 选，`scp` / `sftp` 的 `-S` 指向工具目录里的 ssh（`"$ZCODE_P26_APP_DIR/files/cli/ssh/bin/ssh"`）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run ssh -F /dev/null -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new user@host 'uname -a'
  "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/scp ssh -S "$ZCODE_P26_APP_DIR/files/cli/ssh/bin/ssh" -F /dev/null -o BatchMode=yes ./app.tar.gz user@host:/tmp/app.tar.gz
  "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/ssh-keygen ssh -t ed25519 -N '' -f "$ZCODE_P26_APP_DIR/files/cli-home/ssh/.ssh/id_ed25519"
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 OpenSSH 自己的退出码（255 等）。
- **用 `cli_run` 调**（要单独拿输出或指定超时时）：
  ```json
  { "name": "ssh", "args": ["-F", "/dev/null", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "user@host", "echo ok"], "timeoutMs": 60000 }
  { "name": "ssh", "program": "scp", "args": ["-S", "$ZCODE_P26_APP_DIR/files/cli/ssh/bin/ssh", "-F", "/dev/null", "-o", "BatchMode=yes", "file.txt", "user@host:/tmp/file.txt"], "timeoutMs": 120000 }
  { "name": "ssh", "program": "ssh-keygen", "args": ["-y", "-f", "$ZCODE_P26_APP_DIR/files/cli-home/ssh/.ssh/id_ed25519"] }
  ```
  `cli_run` 不经 shell、不接标准输入，stdout / stderr 各截断 200 KB（参数最多 64 个，每个不超过 4096 字符）；默认超时 120 秒、最多 **600 秒**。路径写绝对路径或当前工作区的相对路径（不经 shell，`~`、通配符不展开；`ssh -i` 的 `~` 由 OpenSSH 自己按 `pw_dir` 展开）。

### 2. scp / sftp 传文件

- 本地 → 远端、远端 → 本地都用工作区里的路径（工具的 cwd 是当前工作区）；目标/来源远端路径写 `user@host:/路径`。`scp -r` 递归目录。这个版本 `scp` 默认走 SFTP 协议（`-O` 可切回旧协议）。**每条 `scp` / `sftp` 都要带 `-S`**（见第一节第 5 条）。
- 没有交互终端：`sftp` 要用批处理 `-b <工作区里的脚本>`（不能交互输入）；`sftp` 的 `!命令` 会起本地 shell（只有整机护栏、没有窄权限），不要用。
- 拿不准 `scp` / `sftp` 的 `-S` 路径时，也可以用 `ssh` 直接搬：上传 `ssh 主机 'cat > /tmp/文件' < 工作区文件`，下载 `ssh 主机 'cat /tmp/文件' > 工作区文件`（二进制安全，受同一个窄权限约束）。
- 文件只能读写当前工作区和工具的家；**绝不碰 `Download`**（成品写到工作区，白名单内用 `present_file` 出卡，其它文件直接给路径）。
- 传完敏感文件记得在工作区里删掉凑出来的临时明文；不要把密钥当普通文件传来传去。

### 3. 端口转发

- `-L 本地端口:目标:端口`（把远端可达的端口转到本机）、`-R 远端端口:本机:端口`（把手机回环暴露给远端）、`-D 本地端口`（SOCKS 代理）都能用；加 `-N` 不跑远端命令，`-o ExitOnForwardFailure=yes` 起不来就失败。
- 跑在命令行的前台进程会被外层进程组管理；`cli_run` 最长 600 秒，别用 `-f` / `ControlPersist` 留在后台（会脱离进程组，管不到）。`-R` 暴露手机回环风险高，没有用户明确要求不要用；`-A`（agent 转发）默认不要开。

### 4. git 走 SSH

- 外置 SSH **已装且没被停用**时，引擎会给模型命令的环境预置：`GIT_SSH_COMMAND=<nativeDir>/libzctool.so run ssh` 和 `GIT_SSH_VARIANT=ssh`（引擎启动 / 装好 / 开关时同步）。之后照常用 `git@github.com:用户/仓库.git`、`ssh://git@主机/路径` 的地址（子模块同理），git 会把 `-o SendEnv=GIT_PROTOCOL`、`-p`、`用户@主机`、远端命令拼好交给统一入口，ssh 仍由启动器带着窄权限和 glibc 2.41 护栏运行。
- 如果当前会话里环境里没有这两个变量（比如装好后引擎还没重启），可以自己 export 一次：
  ```bash
  export GIT_SSH_COMMAND="$ZCODE_NATIVE_DIR/libzctool.so run ssh"
  export GIT_SSH_VARIANT=ssh
  ```
- 没记录过的主机 git 走 SSH 也会被直接拒（没有终端确认）：先用 `ssh -o StrictHostKeyChecking=accept-new -T git@github.com` 连一次把主机密钥记进工具的家，或第一次 `git` 命令时在 `GIT_SSH_COMMAND` 后面加 `-o StrictHostKeyChecking=accept-new`（不建议长期用，记录后再核对指纹）。
- 推送前先告诉用户要推的分支 / 提交并得到同意；公钥要先加到 GitHub / Gitee 账号。端口 22 被挡时 GitHub 用 `ssh -p 443 git@ssh.github.com` 先把主机密钥记下来；git 用 `ssh://git@ssh.github.com:443/用户/仓库.git`（端口写进 ssh:// 地址，git 会传 `-p 443`）。模型写不了 `~/.ssh/config`。

## 四、窄权限、内存和排障

- **窄权限**：ssh / scp / sftp 等进程只能读写**当前工作区**和**工具自己的家**（`.ssh`、known_hosts）；只读自己的程序目录（`files/cli/ssh`）、glibc 2.41（`engine/glibc241`）、CA 证书目录（`cli-certs/cacert.pem`）和系统只读目录。**下载文件夹、别的项目、App 配置和凭据、引擎其余目录、日志、别的工具的家一律拒绝**（即使「文件访问范围」选「整个存储」，外置工具仍走窄规则）。它没有专属依赖子目录。
- **内存**：启动前过 45% 后台内存预算检查（按 **64 MB** 预估留量）；没有运行期看门狗，`cli_run` 只有超时兜底；客户端典型峰值十几 MB，未知。
- **常见失败**：

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `No user exists for uid …`（退出码 255） | 启动器没设上 `ZC_PASSWD` 或绕过了启动器 | 别绕过启动器；把原文告诉用户（这是环境问题，不是密钥 / 网络） |
| `Host key verification failed` / `REMOTE HOST IDENTIFICATION HAS CHANGED` | 没记录过主机（首次）或主机密钥变了 | 首次用 `-o StrictHostKeyChecking=accept-new` 并和用户带外核对指纹；**变了就停手**，把两边指纹给用户，不要删行绕过 |
| `Permission denied (publickey)` | 公钥没加到服务器 / 用户名不对 / 私钥路径不对 / 文件权限不对 | 用 `ssh -v` 看用了哪把钥匙；确认公钥已加到目标账号的 `authorized_keys`（或 GitHub SSH keys）；公钥用 `ssh-keygen -y -f <私钥>` 取 |
| 卡一下后 `Connection timed out` / `Connection refused` | 网络不通、端口不对、服务器没开 SSH；或域名只有 IPv6（垫片只做 IPv4） | 检查地址和端口；IPv4 可直连，IPv6 不支持；GitHub 22 被挡试 443 端口 |
| `cannot run ssh` / `unable to fork`（git） | 外置 SSH 没装或被停用了（`GIT_SSH_COMMAND` 没设 / 启动器 126） | 让用户到「设置 → CLI」装好并打开「SSH（外置）」；或先用 https 地址 |
| `ssh-copy-id` 报错、`cannot execute binary file` 之类 | 它是 `#!` 脚本，经启动器跑不了 | 不要用它；把公钥交给用户手动加到服务器 |
| `scp` / `sftp` 报 `execvp: No such file or directory`（或 `No such file or directory` 指向 `/usr/bin/ssh`） | 没带 `-S`，它去找 Debian 的 `/usr/bin/ssh`（安卓上没有） | 加 `-S "$HOME/../../files/cli/ssh/bin/ssh"`（`cli_run` 写真实绝对路径），见第一节第 5 条 |
| 停用 / 未装（退出码 126 / 127） | 用户在「设置 → CLI」里关了或没装 | 如实告诉用户，请用户在设置里打开 / 安装；**不要换路子或绕过** |
| `Permission denied` 读写某个路径 | 触发了窄权限（不碰 `Download`、别的项目、App 配置） | 绝不绕过；输入从工作区来、输出落工作区 |

- **不要做**：不要为了能连而关掉主机密钥检查（`StrictHostKeyChecking=no` 只用于你自己清楚风险的测试，不建议）；不要用 `-A`；不要把私钥打进对话 / 日志；不要在服务器上留下比需要更大的权限；不要把 `scp` / `sftp` 的目标指向 `Download` 或其他项目。
- **`cc` / `builtin` / `serve`**：`cc ssh` 没有专属头（只按通用 C 库带 glibc 头），SSH 命令行不加载 `.so`，用不上；`cc` 也不能当工具内部编译器。`builtin` 十个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`）里和 SSH 相关的是 `git`（走 `GIT_SSH_COMMAND` 调 `"$ZCODE_NATIVE_DIR/libzctool.so" run ssh`，用隔离家目录、禁用钩子、读不到用户凭据）以及传文件前打包用的 `zip` / `xz` / `7zz`、`tree` / `rg` / `jq` / `patch` / `make` / `node`；在工具子进程里要调内置命令必须显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（整机护栏，白名单不是隔离）。**其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。**`serve` 只支持 php / python，不含 SSH**；`sftp` 的 `!命令` 起的本地命令只有整机护栏，不要用。
- 其它工具的分工：git 的 https、令牌、提交身份等见 `git` 技能；外置工具通用规矩见 `cli` 技能；用户自己的 SSH 远程主机功能与这里无关。
