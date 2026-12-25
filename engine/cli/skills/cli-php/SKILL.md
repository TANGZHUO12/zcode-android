---
name: cli-php
description: "在手机上使用外置 PHP 8.4（Debian 13 官方包，入口 php、只有命令行）：脚本和单行代码的写法、带了哪些扩展、Composer 用官方 phar、exec/shell_exec 走 /bin/sh、HTTPS 证书与 DNS 限制、时区默认 UTC、不可用的 mail() 和 System V IPC / FFI、窄权限边界、临时目录、126 / 125 退出码。这份技能随外置 PHP 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 PHP，且任务涉及编写、运行或排查 PHP 脚本、用 PHP 处理数据或发 HTTP 请求、或者需要用 Composer 安装 / 运行 PHP 项目依赖时使用。"
---

# 外置 PHP 8.4（Debian 13 官方包）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「PHP（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 PHP 8.4.29（不升版，新能力另立新工具）。

- **装了什么**：PHP 8.4.29（Debian 13 官方包，只有命令行 `php`；用第二套 glibc 2.41），带 29 个扩展（见第二节）；**下载约 35 MB、装好约 111 MB**（796 个文件）。程序与依赖库都是 Debian 官方包原文件；另带一份系统时区数据库（tzdata + tzdata-legacy 老名字），由启动器重定向给 PHP 读。
- **没带什么**：没有 fpm / apache / phpdbg / pear / pecl，不能编译扩展（**没带 PHP 开发包**：没有 php.h / phpize / php-config）；**不随工具带 Composer**（要用就下官方 `composer.phar` 到当前工作区用 `php composer.phar` 调）；没有 FFI、没有 System V IPC 那几个扩展（见第二节）。
- **设备建议**：**建议 8 GB 内存及以上的手机使用**；启动前预留 **256 MB**、运行期看门狗 **1 GB**；PHP 自己的 `memory_limit` 保持内置默认 **128M**（脚本可用 `-d memory_limit=…` 调）。手机内置没有 PHP，所以它**只有开关、没有档位**。

---

## 一、入口：只有一个 `php`

`php` 就是命令行版 PHP CLI（只从 `{tool}/etc/php/conf.d/zz-zcode.ini` 这套扫描配置启动，没有主 `php.ini`）：

```bash
php -v
php -m
php -r 'echo json_encode(["a" => 1 + 2], JSON_UNESCAPED_UNICODE), "\n";'
php 脚本.php
php 脚本.php 参数1 参数2
```

用 `cli_run` 调时**不给 `program`**（只有一个入口）：

```json
{ "name": "php", "args": ["-r", "echo PHP_VERSION;"] }
{ "name": "php", "args": ["脚本.php", "参数1"], "timeoutMs": 300000 }
```

**写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run php 脚本.php 参数1
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 PHP 自己的退出码。

五条硬规矩：

1. **没有 `php-cgi`、`php-fpm`、`phpdbg` 这些别的入口**，子命令和参数都跟在 `php` 后面。
2. **不要交互模式**：`php -a` 在等人敲命令，`cli_run` 不接标准输入；跑一段代码用 `php -r '…'` 或写成 `.php` 文件。
3. **`zc_cli php …` 等价于 `php …`**。
4. **写进独立 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run php …` 写法，别直接写 `php`。
5. **不要把大对象整个打印出来**：`cli_run` 的 stdout、stderr 各截断 **200 KB**；默认超时 **120 秒**、最长 **600 秒**，跑不完的分步、把中间结果写成文件。

脚本参数用 `$argv` / `$argc` 取；函数和扩展以 **`php -m`**、**`php --ri 扩展名`**、**`php --help`** 为准，不要凭记忆猜。

---

## 二、能用的和用不了的

- **带了的扩展**（以 `php -m` 为准）：`bcmath`、`bz2`、`calendar`、`ctype`、`curl`、`dom`、`exif`、`fileinfo`、`ftp`、`gd`、`gettext`、`iconv`、`intl`、`mbstring`、`opcache`、`pdo`、`pdo_sqlite`、`phar`、`posix`、`readline`、`simplexml`、`sockets`、`sqlite3`、`tokenizer`、`xml`、`xmlreader`、`xmlwriter`、`xsl`、`zip`；`openssl` 和 `pcntl` 编在 CLI 二进制里；`filter`、`json`、`pcre` 是内置的。
  - 数据库：SQLite 直接用 `PDO("sqlite:数据.db")` 或 `SQLite3`；**没有 `mysqli` / `pdo_mysql` / `pdo_pgsql`**，要连 MySQL / PostgreSQL 用内置 Python 或外置 SQLLine，不要尝试装扩展。
  - XML、压缩（zip / bz2 / zlib）、图片（`gd` 带了）都可用；复杂批量处理仍可用内置 Python 的 Pillow / matplotlib。
- **用不了的**（没带就是没带，不要换路子去装）：
  - **`mail()`**：安卓上没有 sendmail，发不出去；要发邮件用 SMTP 库（Composer 装）或外部 API。
  - **System V IPC / 共享内存**：`sysvmsg`、`sysvsem`、`sysvshm`、`shmop` 都没带（安卓系统调用白名单拦 `shmget` / `semget`）。
  - **FFI 没开**：`ffi.so` 没带，`FFI` 类和 `FFI::cdef()` 用不了。
  - **opcache 在命令行下默认关**：加载了 `opcache.so` 但配置写死 `opcache.enable_cli=0`、`opcache.jit=off`；不要试着自己打开。
  - **没有 fpm / apache / phpdbg / pear / pecl**；**不能编译扩展**——这个版本**没带 PHP 开发包**（没有 `php.h` / `phpize` / `php-config`），内置 GCC 也是安卓版，和外置 PHP 的 glibc 2.41 对不上，`cc php` 会直接拒绝（127）。
  - **没有 `mysqli` / `pdo_mysql` / `pdo_pgsql` / `ffi` / `imap` / `ldap` / `soap`**（Debian 单独打包的，这份清单没带）。
- **版本以机器上报的为准**：`php -v`、`php -m`、`php --ri 扩展名`，**不要凭记忆报扩展或版本号**。不要往程序目录写 `php.ini` / 改 ini（只读）；临时改设置用 `-d 设置=值` 或脚本里 `ini_set()`。

---

## 三、Composer 和依赖目录

- **Composer 不随工具带**：需要时从官方站点把 `composer.phar` 下到**当前工作区**（先核对官方 SHA-256；不要 `curl … | php` 直接执行），然后：

  ```bash
  php composer.phar --version
  php composer.phar install
  php composer.phar require monolog/monolog
  ```

  `vendor/`、`composer.json`、`composer.lock` 都落在当前工作区；Composer 的下载缓存由启动器通过 `COMPOSER_CACHE_DIR` 指到**本项目依赖目录**的 `composer-cache`（`~/.zcode/projects/<哈希>/composer-cache`，在「设置 → 项目管理 → 项目依赖」里按项目清理）；工具自己的家只放 Composer 配置。不要把依赖装到工具家或别处。实测 Composer 2.11.4 能跑，`php composer.phar require psr/log` 可装（约 6.6 秒，峰值约 62 MB）。
- **它需要的扩展都带了**：`openssl`、`zip`、`mbstring`、`phar`、`curl`、`dom`、`xml`、`json`、`tokenizer`、`filter` 一般能直接跑；如果包要 `ext-ffi`、`ext-pdo_mysql` 这类没带的扩展，Composer 会报缺扩展，如实告诉用户，不要绕过 `--ignore-platform-req` 硬装。
- **Composer 调外部程序与 `PATH`**：工具进程的 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`，`files/bin` 里有 `git`、`/system/bin` 里有 `unzip`。但外置 PHP 是 glibc 进程、走窄权限，`files/bin` 不在它的只读名单里，跨 bionic/glibc 或权限不保证 Composer 能直接调起这些程序；`builtin` **不是自动拦截器**，Composer 不会自动改走 `builtin`。Composer 调 `git` 需要时显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin git …`（`git` 在白名单十个里，用隔离家目录、禁用钩子、**读不到用户的 git 凭据**，详见 `cli`）；`unzip` 不在白名单，解压用 PHP 自带 `zip` 扩展或交给模型分步转递。纯 `dist` / `zip` 包安装不依赖 shell（优先 `--prefer-dist`）。
- **装包要联网**：走 HTTPS，证书和 DNS 限制见第四节；`vendor/` 文件多，装之前先问清用户是否必须用 Composer。

---

## 四、联网：HTTPS 证书与 DNS 的限制

- **HTTPS 证书能校验**：模板里 `openssl.cafile` 和 `curl.cainfo` 都指向附件里的公共 CA 根证书包 `{tool}/etc/ssl/cacert.pem`（和引擎 `cli-certs/cacert.pem` 逐字节相同）；`file_get_contents("https://…")`、cURL 扩展、Composer 都会用它。**严禁关闭证书校验**（不设 `CURLOPT_SSL_VERIFYPEER => false`、`CURLOPT_SSL_VERIFYHOST => 0`、`verify_peer => false`、`verify_peer_name => false`）。
- **默认带 User-Agent**：模板设了 `user_agent="PHP/8.4"`；脚本要换可传 stream context 或 `ini_set('user_agent', …)`。
- **证书包是快照**：`cacert.pem` 是 curl 官方从 Mozilla 抽的根证书包；目标站点用到很新的根证书可能校验失败，不要为此关校验。
- **DNS 限制**：只解析 IPv4（只有 A 记录），**只有 IPv6（AAAA）的站点连不上**；`localhost` / 回环服务一律写 `127.0.0.1`；没有 `/etc/hosts`。代理变量（`HTTP_PROXY` / `HTTPS_PROXY` 等）继承自启动器环境；要指定用 `CURLOPT_PROXY` 显式写。
- 不主动拿 PHP 的 cURL / socket 去访问内网和回环地址（`127.0.0.1`、`localhost`、`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`、`*.local`、`::1`），也不连别的 App 的本地套接字。护栏只管文件、**不管网络连接**。

---

## 五、外部命令：`exec` / `shell_exec` 走 `/bin/sh`（子进程只有整机护栏）

- 安卓有 `/bin/sh`；PHP 的 `exec()`、`shell_exec()`、反引号、`proc_open()`（字符串和数组两种写法）实测都能用，能拿到正常输出和退出码。
- **但 PHP 起的子进程只有整机护栏、没有这个工具的窄权限**（能读到项目日志、App 配置等）——**不要**拿 `exec` / `shell_exec` / `proc_open` 去读下载文件夹、别的项目、App 配置与凭据或工具的家，也不要用它绕过窄权限。读写文件用 PHP 自己的 `fopen` / `file_get_contents` / `file_put_contents` / `SplFileObject` / PDO SQLite。
- **工具里要用内置命令**：`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`；PHP 脚本里可能用到 `zip`、`xz`、`7zz`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`make`。工具进程 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`（`files/bin` 有这些命令），但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 也不是自动拦截器；要显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`；内置子进程跑整机护栏，白名单不是隔离。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的不能保证成功（`composer` 调 `git`、`unzip` 不会自动改走 `builtin`，`builtin` 不是自动拦截器且 `unzip` 不在白名单里），如实说「改成模型分步做」，或改用显式 `builtin git` / 工作区转递。
- `mail()` 例外：它经 `popen` 找 `/usr/sbin/sendmail`（安卓没有），失败并在 stderr 留一行 `sh: /usr/sbin/sendmail: inaccessible or not found`——预期，不是脚本坏了。

---

## 六、常驻本地服务用 `cli_serve`

PHP 的内置服务器这类常驻服务**不要拿 `cli_run` 跑**（它会等到 600 秒超时），用模型工具 `cli_serve` / `cli_stop` / `cli_services`（前两个需要用户确认）：

- 起本地服务用 `cli_serve`（它会关掉 opcache）；直接 `php -S` 在这台手机上会因为 opcache 要建锁而失败。
- 这一版 `cli_serve` 只支持 `php` / `python`（**php 在放行名单里**）；必须显式给端口（1024–65535）并绑 `127.0.0.1`（垫片不解析 `localhost`，`0.0.0.0` 会被拒）。例如：`args: ["-S", "127.0.0.1:8000", "-t", "."]`，同时 `port: 8000`。
- 拒绝 `--reload` / `watch` / `--debug` 这类会自己起子进程的开关；**不套 600 秒超时**，看门狗和 45% 内存预算照旧。日志在 `<工作区>/.zcode/artifacts/cli-serve/<id>.log`，停止用 `cli_services` 给的 id 调 `cli_stop`。
- 本地起临时监听用 `stream_socket_server("tcp://127.0.0.1:0")` 可以（实测能监听）。

---

## 七、`cc` 不能给 PHP 编译扩展

`cc php` 会直接拒绝（退出码 127）：**这个版本没带 PHP 开发包**（没有 `php.h` / `phpize` / `php-config`），而且 FFI 没开、`cc` 只支持纯 C，无法构建 PHP 扩展。**`cc` 也不能当工具内部编译器**（窄权限读不到工具链）；不要尝试装扩展或绕过，做不到就如实告诉用户，改用 PHP 自带扩展 / 内置 Python / 外置 SQLLine。

---

## 八、环境变量、时区、中文与临时文件

- **启动器按清单设死了** `PHP_INI_SCAN_DIR={tool}/etc/php/conf.d`、`LC_ALL=C.UTF-8`；**你改不了**（不在传给工具的环境变量白名单里），在命令前写 `PHP_INI_SCAN_DIR=… php …` 也不会生效。启动器还给 PHP 设了路径重定向（`ZC_PATH_REDIRECT`）让 PHP 读到工具目录里的时区数据库；`HOME` / 工具目录也是启动器定的。
- **中文文件名、中文输出**：`LC_ALL=C.UTF-8` 已设（这套 glibc 2.41 内置 C.UTF-8），读写 `中文结果.txt`、输出中文都正常。乱码先确认用的是本工具的 `php` 入口。
- **时区**：时区数据库已带上，`new DateTimeZone("Asia/Shanghai")`、`date_default_timezone_set("Asia/Shanghai")` 都能用。**但 PHP 8.4 默认时区是 UTC，而且不读 `TZ` 环境变量**：要本地时间要自己 `date_default_timezone_set('Asia/Shanghai')` 或用 `DateTimeZone` 显式指定（`date_default_timezone_get()` 看到的是 `UTC`）。
- **临时文件**：PHP 进程的 `HOME` 是工具自己的家（`files/cli-home/php`），`sys_temp_dir` 和 `sys_get_temp_dir()` 指到 `{home}/tmp`；用完删掉。**模型与工具交接不要用模型 shell 的 `$TMPDIR`**（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`）；工作区里的临时测试文件用完立刻删。`/tmp`、`/etc`、`/usr` 都不可写。

---

## 九、内存、耗时、窄权限与失败回话

- **内存**：启动前过 45% 后台内存预算（按 **256 MB** 预留，不够退出码 **126**）；经 `cli_run` 跑有 **1 GB** 运行期看门狗（退出码 **125**，实测不限上限一直分配约 1.15 秒被停掉）。**PHP 自己的 `memory_limit` 保持默认 128M**；要更多用 `-d memory_limit=256M` 或 `ini_set('memory_limit', …)`（仍受 1 GB 看门狗限制）。**一次只跑一个大活**（别和媒体、ffmpeg、其他大编译、R / Octave 大计算同时跑）。大文件用 `fgets` / `fgetcsv` 逐行读、SQLite 用事务分批写、用完 `unset()`。`cli_run` 默认 120 秒、上限 600 秒。
- **窄权限**：只能读写当前工作区、工具自己的家（`files/cli-home/php`，模型连读都不许）；只读自己的程序目录、glibc 2.41 运行库、CA 证书目录（`cli-certs`）、系统只读目录；本项目可读写 `composer-cache`（`COMPOSER_CACHE_DIR`）。即使开了「整个存储」仍走窄规则；**绝不让 PHP 直接读写 Download**；输入先拷进工作区，最终成品用 `present_file` 出卡，白名单外文件直接给路径；用户明确要求时再单独搬运。通用规则见 `cli`。
- **退出码**：0 正常；126 启动前被拒（停用 / 内存预算 / 工作区不合法 / 清单环境变量没设上）；127 没装或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 报）；其它是 PHP 自己的退出码（`exit(n)`；语法错误 / 未捕获异常 255）。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「PHP（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；建议等其他重任务结束或拆小任务再试 |
| `Fatal error: Allowed memory size ... exhausted`（255） | 超过 `memory_limit`（默认 128M） | 用 `-d memory_limit=…` 或 `ini_set` 调大（仍受 1 GB 限制），或分块处理；不要往 ini 写 |
| `Call to undefined function ...`（`msg_get_queue`、`shmop_open`、`sem_get`、`FFI`、`mysqli_*`） | 对应扩展没带（System V IPC / shmop / FFI / mysqli 都不在） | 看第二节：用 PHP 自带 SQLite / 文件 / 内置 Python / SQLLine 替代；做不到就如实说，**不要换路子**装扩展 |
| `mail()` 报错或返回 `false` | 安卓上没有 sendmail | 如实说明发不了邮件；建议 SMTP 库或外部服务 |
| 时间比本地晚 8 小时 / `date_default_timezone_get()` 是 UTC | PHP 8.4 默认时区 UTC、不读 TZ | 脚本里用 `date_default_timezone_set('Asia/Shanghai')` 或 `new DateTimeZone(...)` 显式指定 |
| cURL / `file_get_contents` 报证书失败 | 根证书包里没有该站点的新根证书，或系统时间 / 代理异常 | **严禁关闭证书校验**；把原文告诉用户确认站点或网络环境 |
| `Could not resolve host` | DNS 垫片只解析 IPv4，只有 IPv6 的站点连不上；或网络 / 代理不对 | 把原文告诉用户；IPv6-only 站点如实说明不支持 |
| Composer 报缺扩展（`ext-ffi`、`ext-pdo_mysql`） | 该扩展没带 | 如实说明没有这个扩展，不要 `--ignore-platform-req` 硬装；看内置 Python / SQLLine 能否做 |
| `Permission denied`（碰了 Download、别的项目、工具家、受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 脚本循环太久或数据太大 | 调大 `timeoutMs`（上限 `600000`）或改用命令行 / `zc-tool run`；中间结果存文件分步做 |
