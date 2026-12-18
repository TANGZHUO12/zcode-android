---
name: cli-php
description: "在手机上使用外置 PHP 8.4（Debian 13 官方包，入口 php、只有命令行）：脚本和单行代码的写法、带了哪些扩展、Composer 用官方 phar、exec/shell_exec 走 /bin/sh、HTTPS 证书与 DNS 限制、时区默认 UTC、不可用的 mail() 和 System V IPC / FFI、窄权限边界、临时目录、126 / 125 退出码。这份技能随外置 PHP 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 PHP，且任务涉及编写、运行或排查 PHP 脚本、用 PHP 处理数据或发 HTTP 请求、或者需要用 Composer 安装 / 运行 PHP 项目依赖时使用。"
---

# 外置 PHP 8.4（Debian 13 官方包）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「PHP（外置）」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：PHP 8.4.29（Debian 13 官方包，只有命令行 `php`；用第二套 glibc 2.41），带 29 个扩展（见第二节）；**下载约 35 MB、装好约 111 MB**（796 个文件）。程序和依赖库都是 Debian 官方包里的原文件，一字节没改；另外带了一份系统时区数据库（tzdata + tzdata-legacy 的老名字），由启动器重定向给 PHP 读。
- **没带什么**：没有 fpm / apache / phpdbg / pear / pecl，不能编译扩展；**不随工具带 Composer**（要用就下官方 `composer.phar` 到当前工作区用 `php composer.phar` 调）；没有 FFI、没有 System V IPC 的那几个扩展（见第二节）。
- **什么时候用**：用户手里有 PHP 脚本、点名 PHP，或者要跑一个 PHP 项目 / 用 Composer 管依赖时。普通的算数、文本处理、HTTP 请求，内置 `python_run` / `fetch` 或外置 `curl` 更顺手，不必绕到 PHP 来。
- **控制权**：安装、卸载和开关**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。手机内置没有 PHP，所以它**只有开关、没有档位**。开关关掉以后，模型和用户终端都不能用它，这份技能也会同步消失。
- **设备建议**：**建议 8 GB 内存及以上的手机使用**；启动前预留 **256 MB**、运行期看门狗 **1 GB**；PHP 自己的 `memory_limit` 保持内置默认 **128M**（脚本可用 `-d memory_limit=…` 调）。实测：只启动约 25 MB，常规脚本 25–150 MB，大 JSON / 大 XML 能到 450 MB 左右；不限上限一直分配时约 1 秒被看门狗停掉（退出码 125）。

---

## 一、入口：只有一个 `php`

`php` 就是命令行版 PHP CLI（只从 `{tool}/etc/php/conf.d/zz-zcode.ini` 这套扫描配置启动，没有主 `php.ini`）。常用的写法：

```bash
php -v
php -m
php -r 'echo json_encode(["a" => 1 + 2], JSON_UNESCAPED_UNICODE), "\n";'
php 脚本.php
php 脚本.php 参数1 参数2
```

用 `cli_run` 调时**不给 `program`**（这个工具只有一个入口）：

```json
{ "name": "php", "args": ["-r", "echo PHP_VERSION;"] }
{ "name": "php", "args": ["脚本.php", "参数1"], "timeoutMs": 300000 }
```

五条硬规矩：

1. **没有 `php-cgi`、`php-fpm`、`phpdbg` 这些别的入口**，子命令和参数都跟在 `php` 后面。
2. **不要交互模式**：`php -a` 在等人敲命令，`cli_run` 不接标准输入，不要用；跑一段代码用 `php -r '…'` 或写成 `.php` 文件。
3. **`zc_cli php …` 等价于 `php …`**。
4. **写进独立 `.sh` 脚本文件时函数就不在了**（`php` 是交互 shell 里的函数）：改用 `cli_run`；一定要写进脚本时，照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器调 `files/cli/php/bin/php`。
5. **不要把大对象整个打印出来**：`cli_run` 的 stdout、stderr 各截断 **200 KB**，看结果用 `var_export` 截断、`json_encode` 后取前几项或写文件；`cli_run` 默认超时 **120 秒**、最长 **600 秒**，跑不完的分步、把中间结果写成文件。

脚本参数用 `$argv` / `$argc` 取（`php script.php a b` 时 `$argv = ['script.php', 'a', 'b']`）。函数和扩展以 **`php -m`**、**`php --ri 扩展名`**、**`php --help`** 为准，不要凭记忆猜。

---

## 二、能用的和用不了的

- **带了的扩展**（以 `php -m` 为准）：`bcmath`、`bz2`、`calendar`、`ctype`、`curl`、`dom`、`exif`、`fileinfo`、`ftp`、`gd`、`gettext`、`iconv`、`intl`、`mbstring`、`opcache`、`pdo`、`pdo_sqlite`、`phar`、`posix`、`readline`、`simplexml`、`sockets`、`sqlite3`、`tokenizer`、`xml`、`xmlreader`、`xmlwriter`、`xsl`、`zip`；`openssl` 和 `pcntl` 编在 CLI 二进制里；`filter`、`json`、`pcre` 这些是内置的。
  - 数据库：SQLite 直接用 `PDO("sqlite:数据.db")` 或 `SQLite3`；没有 `mysqli` / `pdo_mysql` / `pdo_pgsql`，要连 MySQL / PostgreSQL 用内置 Python 或外置工具，不要尝试装扩展。
  - XML：`DOMDocument`、`SimpleXML`、`XMLReader` / `XMLWriter`、`XSLTProcessor` 都在。
  - 压缩：`zip` 扩展、`bz2`、`zlib`（内置）可用。
  - 图片：`gd` 带了（`imagecreate*`、`imagepng` / `imagejpeg` / `imagegif` / `imagewebp`、`getimagesize` 都能用）；复杂批量处理仍可用内置 Python 的 Pillow / matplotlib。
- **用不了的**（没带就是没带，不要换路子去装）：
  - **`mail()`**：安卓上没有 sendmail，`mail()` 发不出去；要发邮件用 SMTP 库（Composer 装）或外部 API。
  - **System V IPC / 共享内存**：`sysvmsg`、`sysvsem`、`sysvshm`、`shmop` 这四个扩展都没带（安卓的系统调用白名单拦 `shmget` / `semget` 这一类）。对应函数不存在，不要写 `shmop_open` / `msg_get_queue` / `sem_get` 这类代码。
  - **FFI 没开**：`ffi.so` 没带，`FFI` 类和 `FFI::cdef()` 用不了（FFI 能调任意系统调用，不开）。
  - **opcache 在命令行下默认关**：`zend_extension=opcache.so` 加载了，但配置里写死 `opcache.enable_cli=0`、`opcache.jit=off`；命令行不会缓存字节码，不要指望 opcache 加速，也不要试着自己打开。
  - **没有 fpm / apache / phpdbg / pear / pecl**，没有编译器，装不了 PECL 扩展，也没有 `phpize`。
  - **没有 `mysqli` / `pdo_mysql` / `pdo_pgsql` / `ffi` / `imap` / `ldap` / `soap` 这些扩展**（Debian 单独打包的，这份清单没带）。
- **版本以机器上报的为准**：`php -v`、`php -m`、`php --ri 扩展名`，**不要凭记忆报扩展或版本号**。
- **不要往程序目录里写 `php.ini` / 改 ini**：程序目录只读；临时要改某个设置（比如内存上限）用命令行 `-d 设置=值`，或在脚本里 `ini_set()`（只对允许的 INI 项生效）。

---

## 三、Composer 和依赖目录

- **Composer 不随工具带**：需要时从官方站点把 `composer.phar` 下到**当前工作区**（先核对官方 SHA-256；不要 `curl … | php` 直接执行），然后：

  ```bash
  php composer.phar --version
  php composer.phar install
  php composer.phar require monolog/monolog
  ```

  Composer 的 `vendor/`、`composer.json`、`composer.lock` 都落在当前工作区里；**这个工具没有项目依赖目录**（`vendor/` 就在当前工作区里），不要把依赖装到工具家或别处。实测 Composer 2.11.4 能跑，`php composer.phar require psr/log` 可以装上（约 6.6 秒，峰值约 62 MB）。
- **它需要的扩展都带了**：`openssl`、`zip`、`mbstring`、`phar`、`curl`、`dom`、`xml`、`json`、`tokenizer`、`filter`，`php composer.phar` 一般能直接跑；如果某个包要 `ext-ffi`、`ext-pdo_mysql` 这类没带的扩展，`composer` 会报缺扩展，如实告诉用户，不要绕过 `--ignore-platform-req` 硬装（装上也跑不了）。
- **装包要联网**：走 HTTPS，证书和 DNS 的限制见第四节；工作区里的 `vendor/` 可能有很多文件，装之前先问清用户是不是必须用 Composer（能不用尽量不装一堆依赖进项目）。
- Composer 调 `git` / `unzip` 等外部程序时可能走 `/bin/sh`（安卓上有 `/bin/sh`，但 PATH 里只有 `/system/bin:/system/xbin`，没有 git）；纯 `dist` / `zip` 包安装不依赖 shell。

---

## 四、联网：HTTPS 证书与 DNS 的限制

- **HTTPS 证书能校验**：模板里 `openssl.cafile` 和 `curl.cainfo` 都指向附件里的公共 CA 根证书包 `{tool}/etc/ssl/cacert.pem`（和引擎的 `cli-certs/cacert.pem` 逐字节相同）。`file_get_contents("https://…")`、cURL 扩展、Composer 都会用它；**严禁关闭证书校验**（不设 `CURLOPT_SSL_VERIFYPEER => false`、`CURLOPT_SSL_VERIFYHOST => 0`、stream context 的 `verify_peer => false`、`verify_peer_name => false`）——遇到证书报错把原文告诉用户。
- **默认带 User-Agent**：PHP 的 http 流默认不发 `User-Agent`（阿里云镜像、GitHub 接口等对没有 UA 的请求回 403），模板里设了 `user_agent="PHP/8.4"`；脚本要换可传 stream context 的 `http.user_agent` 或 `ini_set('user_agent', …)`。
- **证书校验用的是快照包**：`cacert.pem` 是 curl 官方从 Mozilla 抽出来的根证书包（`https://curl.se/ca/cacert.pem`，MPL-2.0），由 App 随引擎带；如果目标站点证书链用到很新的根证书，可能报校验失败。不要为此关校验，如实告诉用户。
- **DNS 的限制**（和 curl 同一套环境垫片）：
  - **只解析 IPv4**：垫片只做 A 记录查询，**只有 IPv6（AAAA）地址的站点连不上**；`localhost` / 回环服务一律写 `127.0.0.1`，不要写 `localhost`。本地起监听服务用 `stream_socket_server("tcp://127.0.0.1:0")` 可以（实测能监听）。
  - **没有 `/etc/hosts`**：不能靠它做域名映射；`localhost` 由 DNS 解析，结果不保证。
  - 代理变量（`HTTP_PROXY` / `HTTPS_PROXY` 等）继承自启动器环境；要确保走或不走某个代理，用 cURL 的 `CURLOPT_PROXY` 显式写，不要靠猜。
- 不主动拿 PHP 的 cURL / socket 去访问内网和回环地址（`127.0.0.1`、`localhost`、`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`、`*.local`、`::1`），也不连别的 App 的本地套接字；只有用户明确要求访问某个局域网或本机服务时才做，并在回话里写明目标。护栏只管文件、**不管网络连接**——判断的是目标的实质，不是写法。

---

## 五、外部命令：`exec` / `shell_exec` 走 `/bin/sh`（能用，但子进程只有整机护栏）

- 安卓上有 `/bin/sh`（指向系统 shell）；PHP 的 `exec()`、`shell_exec()`、反引号、`proc_open()`（字符串和数组两种写法）实测都能用，能拿到正常输出和退出码。
- **但 PHP 起的子进程只有整机护栏、没有这个工具的窄权限**（能读到项目的日志、App 的配置等）——所以**不要**拿 `exec` / `shell_exec` / `proc_open` 去读下载文件夹、别的项目、App 配置与凭据或工具的家，也不要用它绕过窄权限；需要子进程时只做用户明确要的事、用完即止。
- 读取 / 写入文件用 PHP 自己的 `fopen` / `file_get_contents` / `file_put_contents` / `SplFileObject` / PDO SQLite。
- `mail()` 是例外：它经 `popen` 找 `/usr/sbin/sendmail`（安卓上没有），会失败并在 stderr 留一行 `sh: /usr/sbin/sendmail: inaccessible or not found`——那是预期，不是脚本坏了。

---

## 六、环境变量、时区、中文与临时目录

- **该设的启动器都按清单设死了**：`PHP_INI_SCAN_DIR={tool}/etc/php/conf.d`、`LC_ALL=C.UTF-8`；**你改不了**（它们不在传给工具的环境变量白名单里），在命令前写 `PHP_INI_SCAN_DIR=… php …` 也不会生效，不要试着换。启动器还给 PHP 设了路径重定向（`ZC_PATH_REDIRECT`），让 PHP 能读到工具目录里的时区数据库；`TMPDIR` / `HOME` / 工具目录也是启动器定的。
- **中文文件名、中文输出**：`LC_ALL=C.UTF-8` 已设好（这套 glibc 2.41 内置 C.UTF-8 locale，不用额外 locale 数据文件）；读写 `中文结果.txt`、输出中文都正常，按 UTF-8 处理。遇到乱码先确认跑的是本工具的 `php` 入口，再把报错原文告诉用户。
- **时区**：时区数据库已经带上（常用时区名、老名字如 `US/Pacific` / `Japan` / `PRC`、夏令时都正常），`new DateTimeZone("Asia/Shanghai")`、`date_default_timezone_set("Asia/Shanghai")` 都能用。**但 PHP 8.4 的默认时区是 UTC，而且不读 `TZ` 环境变量**：脚本里要用本地时间要自己 `date_default_timezone_set('Asia/Shanghai')` 或用 `DateTimeZone` 显式指定；不要假设默认就是用户手机所在时区（`date_default_timezone_get()` 看到的是 `UTC`）。
- **临时文件**：启动器把 `HOME` 指到工具自己的家（`files/cli-home/php`），`TMPDIR` 指到 `{home}/tmp`；模板也设了 `sys_temp_dir="{home}/tmp"` 和 `opcache.lockfile_path="{home}/tmp"`。PHP 里用 `sys_get_temp_dir()` 拿临时目录，用完删掉；`/tmp`、`/etc`、`/usr` 都不可写。当前工作区里的临时测试文件用完立刻删。

---

## 七、内存与耗时

- **启动前会过 45% 后台内存预算检查**：按清单里的预留量 **256 MB** 算，不够直接拒（退出码 **126**，stderr 里有「内存不够，不启动」的人话提示）；**经 `cli_run` 跑有运行期看门狗**：进程组内存超过 **1 GB** 就整组停掉，退出码 **125**（实测不限上限一直分配约 1.15 秒被停掉）。
- **PHP 自己的 `memory_limit` 不设**：配置里没有 `memory_limit`，PHP 8.4 CLI 在没有任何 `php.ini` 时的内置默认是 **128M**（`php -r 'echo ini_get("memory_limit");'` 实测输出 `128M`）。脚本要更多内存时用 `php -d memory_limit=256M 脚本.php` 或在脚本里 `ini_set('memory_limit', '256M')`；不要把它写进工具目录的 ini（只读）。看门狗 1 GB 仍是硬上限。
- **实测峰值**：只启动约 25 MB；各扩展轻量使用约 60 MB；SQLite 30 万行约 46 MB；Zip 200 个文件约 54 MB；intl 30 万次约 59 MB；Composer 装一个小包约 62 MB；mbstring 处理 20 MB 文本约 148 MB；GD 画 4000×3000 约 122 MB；JSON 30 万行（不限上限）约 444 MB；DOM 解析 30 MB XML 约 458 MB（最高的一项）。
- **大任务分块**：PHP 是整块读数据进内存的，大文件用 `fgets` / `fgetcsv` 逐行读、SQLite 用事务分批写、用完大数组及时 `unset()`；大数组用 `json_encode` / `serialize` 要留出两三倍内存余量。
- **一次只跑一个大活**：PHP 的大任务，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。
- **算得快不快**：小脚本秒出；长时间循环或大数据处理记得调大 `timeoutMs`（默认 120 秒、最多 600 秒），跑不完的分步、把中间结果存成文件。

---

## 八、窄权限与下载文件夹

- 外置 PHP 自己只能读写：**当前工作区**、**工具自己的家（`files/cli-home/php`，模型连读都不许）**；只能只读：自己的程序目录、配套的 glibc 运行库（glibc 2.41）、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。它**没有项目依赖目录**。即使「文件访问范围」开了「整个存储」，外置工具依然走窄规则。
- **绝不让 PHP 直接读写下载文件夹（`Download`）**，它也看不到其他项目、App 配置与凭据、引擎、日志和其他工具的家。
- **需要用下载文件夹里的数据，或交付产物时**：读输入先由你用正常文件操作拷进当前工作区；交付时把产物留在当前工作区，把路径写进回话出产物卡片（用户可点「存到下载文件夹」）；只有用户明确要求存进下载文件夹时，再由你单独搬运。
- **工作区里的临时文件**（测试脚本、中间 CSV / JSON / SQLite）用完立刻删，不要留下几千个 `vendor/` 之外的垃圾文件。

---

## 九、退出码

| 码 | 含义 |
|---|---|
| 0 | 正常 |
| 126 | 启动前被拒：工具被停用 / 内存预算不够 / 工作区不合法 / 清单钉死的环境变量没设上 |
| 127 | 没装或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 其它 | PHP 自己的退出码，原样透传（`exit(n)`；语法错误 / 未捕获异常退出码 255） |

## 十、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；建议等其他重任务结束或拆小任务再试 |
| 退出码 126（提示已停用） | 用户把「PHP（外置）」的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「环境变量 … 设不上」 | 启动器按清单设 `PHP_INI_SCAN_DIR` / `LC_ALL` 时没设上（正常不该出现） | 把报错原文如实告诉用户，请用户到「设置 → CLI」里删掉重装；不要自己去设这些变量绕 |
| 退出码 127 | 没装或程序文件不在 | 没装就告知去「设置 → CLI」安装；程序文件不在就请用户到那里删掉重装；你没有安装工具 |
| 退出码 125（`cli_run`），返回里带「内存超过上限」 | 进程组内存超过 1 GB 看门狗上限 | 如实把退出码和报错原文告诉用户；建议分块读、只保留要用的数据，不要并行跑重活 |
| `Fatal error: Allowed memory size ... exhausted`（退出码 255） | 超过 PHP 的 `memory_limit`（默认 128M） | 用 `-d memory_limit=…` 或 `ini_set` 调大（仍受看门狗 1 GB 限制），或分块处理；不要往 ini 里写 |
| `Call to undefined function ...`（`msg_get_queue`、`shmop_open`、`sem_get`、`FFI`、`mysqli_*` 这一类） | 对应的扩展没带（System V IPC / shmop / FFI / mysqli 都不在） | 看第二节：用 PHP 自带的 SQLite / 文件 / 内置 Python 替代；做不到就如实说，**不要换路子**去装扩展 |
| `mail()` 报错或返回 `false`（stderr 有找不到 sendmail 的一行） | 安卓上没有 sendmail | 如实说明发不了邮件；建议用 Composer 的 SMTP 库（如果网络允许）或交给外部服务 |
| 时间比本地晚 8 小时 / `date_default_timezone_get()` 是 UTC | PHP 8.4 默认时区是 UTC、不读 TZ | 脚本里用 `date_default_timezone_set('Asia/Shanghai')` 或 `new DateTimeZone(...)` 显式指定 |
| cURL / `file_get_contents` 报证书校验失败 | 根证书包里没有该站点的新根证书，或系统时间 / 代理异常 | **严禁关闭证书校验**；把报错原文如实告诉用户确认站点或网络环境 |
| `Could not resolve host` / 解析不了域名 | DNS 垫片只解析 IPv4，只有 IPv6 的站点连不上；或网络不通 / 代理不对 | 把报错原文如实告诉用户；若是 IPv6-only 站点如实说明不支持，不要改 `verify_peer` 之类去硬试 |
| 脚本读 `https://…` 时证书相关报错，但 `openssl.cafile` 看似设了 | 没走本工具的 `php` 入口，或 `cacert.pem` 不在 / 被改过 | 确认入口是 `php`；检查 `{tool}/etc/ssl/cacert.pem` 还在；不要把校验关掉 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目、工具的家或受保护目录） | 被外置工具的窄护栏拦下 | 绝不绕过；涉及下载文件夹的输入 / 产物按第八节先由你在工作区与下载文件夹之间搬运；涉及受保护目录或工具家目录照实告知不允许访问 |
| Composer 报缺扩展（`ext-ffi`、`ext-pdo_mysql` 等） | 该扩展没带 | 如实说明手机上的 PHP 没有这个扩展，不要 `--ignore-platform-req` 硬装；看内置 Python 或其他工具能不能做 |
| 中文乱码 / 变问号 | 多半跑的不是本工具的入口（`LC_ALL=C.UTF-8` 是启动器按入口设的） | 确认用的是 `php`；还不好就把报错原文告诉用户 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 脚本循环太久或数据太大 | 调大 `timeoutMs`（上限 `600000`）或改用命令行方式；把中间结果存成文件，分步做 |
