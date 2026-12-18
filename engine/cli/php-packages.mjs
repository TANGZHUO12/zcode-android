// 外置 PHP 8.4（Debian 13 trixie 官方包）的包清单：Debian 13 arm64 main / trixie-security 里的 83 个 .deb，装的时候在设备上
// 逐包下载、校验、只取要的文件（和 curl / R / Octave 同一个装法，archive: "deb-pick"）。不自己托管，不用任何私有桶。
//
// 由 tools/build-php-packages.py 生成（2026-12-18），不要手改：要改规矩改生成器，再重新生成。
//   生成：python3 -I tools/build-php-packages.py
//   核对：python3 -I tools/build-php-packages.py --check
//
// 这一档：Debian 13（trixie）+ PHP 8.4 + engine/glibc241（glibc 2.41）；旧的 bookworm / glibc 2.36 档已取消，生成器不再提供 --suite。
//
// 用法：state.mjs 的 php 条目写 archive: "deb-pick"、packages: PHP_PACKAGES；bytes / installedBytes / sha256 用下面导出的常量。
// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。
// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径（exact / subtree；软链一律不落盘）：
//   { exact: "包内路径", dest: "工具目录里的相对路径", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字
//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。
//   { subtree: "包内前缀", dest, exclude?: [glob…] }          取子树里的普通文件；exclude 按子树内相对路径比。tzdata 用它取时区文件。
// 来源（主池四家、安全池五家，按这个顺序写；同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：
//   主池   https://deb.debian.org/debian/
//   主池   https://mirrors.aliyun.com/debian/
//   主池   https://mirrors.huaweicloud.com/debian/
//   主池   https://mirrors.tuna.tsinghua.edu.cn/debian/
//   安全池 https://deb.debian.org/debian-security/
//   安全池 https://security.debian.org/debian-security/
//   安全池 https://mirrors.aliyun.com/debian-security/
//   安全池 https://mirrors.huaweicloud.com/debian-security/
//   安全池 https://mirrors.tuna.tsinghua.edu.cn/debian-security/
//   版本取「主池和安全池索引里最高的那一个」；落在主池的包用主池四家拼 URL，落在安全池的用安全池五家拼 URL。
//   镜像同步有先后（安全池尤其如此；实测 huawei / tuna 有时比 deb / aliyun 晚几个小时），由 --verify-sources 逐条 HEAD 实测。
//
// 装好之后的布局（PHP_INI_SCAN_DIR 指 {tool}/etc/php/conf.d，没有主 php.ini）：
//   bin/php                                          入口（php8.4-cli 包里的 usr/bin/php8.4）
//   lib/php/20240924/<扩展>.so                      29 个扩展（bcmath、bz2、calendar、ctype、curl、dom、exif、fileinfo、ftp、gd、gettext、iconv、intl、mbstring、opcache、pdo、pdo_sqlite、phar、posix、readline、simplexml、sockets、sqlite3、tokenizer、xml、xmlreader、xmlwriter、xsl、zip）
//   lib/<NEEDED 名>                                  94 个依赖库平铺（glibc241 那套已有的不收）
//   etc/php/conf.d/zz-zcode.ini                      附件模板展开（extension_dir、extension=…、opcache、临时目录、证书路径）
//   etc/ssl/cacert.pem                               附件里的公共 CA 根证书包
//   usr/share/zoneinfo/**                          固定路径时区数据（tzdata、tzdata-legacy，pick 437 个文件 / 473087 字节
//                                                   + 附件别名 162 个文件 / 245172 字节；不是 NEEDED 进来的，
//                                                   启动器按清单条目的 redirect 把 /usr/share/zoneinfo 指到这里）
//   LICENSES/<包>_copyright                          每个被取的包的 copyright 原文
//   SOURCES.txt                                      附件的来源说明（含每个包的来源、版本、字节数、sha256）
//
// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：
//   包数 83：从 bin/php 和 29 个扩展 .so 按 NEEDED 逐层算闭包，真正被取到文件的才在清单里；
//     glibc241（engine/glibc241/）里已有的库不取、由它提供（libc6 / libgcc-s1 / libstdc++6 / libatomic1 / zlib1g / libexpat1 /
//     libzstd1 / liblzma5 / libbz2-1.0 这些包不进清单）；另加固定路径数据包 tzdata、tzdata-legacy（不是 NEEDED，见下面）。
//   PHP_DOWNLOAD_BYTES = 35862236    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。
//   PHP_INSTALLED_BYTES = 115845805    = 从包里取的 115307836 + 附件的 537969：
//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/php-support/ 里全部文件的字节数（装的时候都落进工具目录）。
//   PHP_INSTALLED_FILES = 796    = 从包里取的 631 个 + 附件的 165 个。
//   PHP_PACKAGES_SHA256 = 8e1eff1221a3264910b040bb5febb1bb6e1f1a9e8f4a86c6a6dee8690f5fedba
//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave 同一个算法；
//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。
//
// 可选扩展（默认都收；装好总量超过 150 MB 时从 gd 往前自动去掉；某个可选自己的库核不过上限时去掉它）：
//   收了的：php8.4-bcmath、php8.4-bz2、php8.4-intl、php8.4-gd
//   没收的：无
//
// 固定路径数据（tzdata + tzdata-legacy，不在 NEEDED 闭包里）：
//   PHP 的 Debian 补丁（0006 / 0020）把系统时区库路径写死为 /usr/share/zoneinfo：create_location_table 读 zone.tab，
//   map_tzfile / timelib_timezone_id_is_valid 读 /usr/share/zoneinfo/%s，create_zone_index 递归读 /usr/share/zoneinfo/%s/%s；
//   启动器按清单条目的 redirect 把 /usr/share/zoneinfo 重定向到工具目录的 usr/share/zoneinfo。
//   subtree usr/share/zoneinfo -> usr/share/zoneinfo，exclude：posix/**、right/**、tzdata.zi、leap-seconds.list、leapseconds、iso3166.tab、zone1970.tab、zonenow.tab、localtime、posixrules
//     zone.tab + 各地区 tzfile（PHP 按写死的 /usr/share/zoneinfo 路径读）
//   posix/、right/（Leap 秒重复变体；trixie 在 tzdata-legacy 里，本包没有）、tzdata.zi、leap-seconds.list、leapseconds、
//   iso3166.tab、zone1970.tab、zonenow.tab、localtime、posixrules 都不取（PHP 源码不读这些；localtime/posixrules 是软链）。
//   Etc/UTC 真文件按原路径落盘；两个数据包共 326 条软链解包器不落盘：
//   162 条指向真 tzfile 的别名（tzdata 的 UTC、GMT、Etc/UCT、Asia/Chongqing 等 + tzdata-legacy 的 US/Pacific、Japan、PRC、GB 等）
//   复制目标内容到附件 usr/share/zoneinfo/<别名路径>（245172 字节，见 SOURCES.txt）；
//   没补的：tzdata: localtime、posixrules（不是时区名（glibc 用的））；tzdata-legacy: 162 条（被 exclude 排除（posix/right 等）；如 right/Africa/Asmera、right/Africa/Timbuktu、right/America/Argentina/ComodRivadavia、right/America/Atka 等）。
//   tzdata-legacy 的 436 个 zoneinfo 真文件全在 right/ 下（已排除），没有可按 subtree 落的真 tzfile，清单里只取 copyright + 附件别名。
//
// 不可用的东西（没带就是没带，不要换路子去凑）：
//   · php8.4-common 里的 ffi.so 不取（FFI 能调任意系统调用，不开）；shmop.so / sysvmsg.so / sysvsem.so / sysvshm.so 不取
//     （System V IPC / 共享内存在安卓的系统调用白名单里过不去）。
//   · Debian 13 的 php8.4-common 包里没有 filter.so / filter.ini（filter 编在 CLI 二进制里），所以没有 filter 这个扩展文件。
//   · fpm / apache / phpdbg / pear / dev 包不收。
//
// 附件 engine/cli/php-support/（也是这个生成器产出的；清单条目写 support: "php-support"，安装器的 copySupport 把它原样叠进
//   工具目录，165 个文件、537969 字节，都算在上面的装好字节数里）：
//   etc/php/conf.d/zz-zcode.ini.tmpl
//     PHP 唯一的配置来源（清单 env 设 PHP_INI_SCAN_DIR={tool}/etc/php/conf.d）。安装时去掉 .tmpl，把 {tool} / {home} 展开。
//     extension_dir、extension=…、zend_extension=opcache.so、opcache.enable_cli=0 / jit=off / lockfile_path={home}/tmp、
//     sys_temp_dir={home}/tmp、openssl.cafile / curl.cainfo 指向 {tool}/etc/ssl/cacert.pem、user_agent="PHP/8.4"
//     （PHP 的 http 流默认不发 User-Agent，阿里云镜像 / GitHub 接口会 403）。
//     不设 date.timezone：PHP 8.4 默认就是 UTC，也不读 TZ 环境变量（ext/date/php_date.c）；脚本要本地时间就
//     date_default_timezone_set(...) 或用 DateTimeZone。不设 memory_limit：PHP 8.4 CLI 在没有任何 php.ini 时的内置默认是 128M
//     （php-src php-8.4.29 的 main/main.c；sapi/cli/php_cli.c 没有为 CLI 改它），真机核过 php -r 输出 128M。
//   etc/ssl/cacert.pem
//     从 engine/cli-certs/cacert.pem 原样拷（curl.se 的公共 CA 根证书包，MPL-2.0）。
//   SOURCES.txt：每个包的来源、版本、字节数、sha256，证书包的来源，模板的说明，时区别名的来源。
//
// LOAD 段对齐：124/124 个 ELF 都 >= 16384（最小 0x10000）。
// 符号版本：需求上限 GLIBC_2.41 / GLIBCXX_3.4.33 / CXXABI_1.3.15；GLIBC 最高要 GLIBC_2.38；GLIBCXX 最高要 GLIBCXX_3.4.32；CXXABI 最高要 CXXABI_1.3.15（都核过）。
//
// 没验的：电脑上只能做静态核对（ELF、闭包、符号版本上限）；PHP 在手机上起不起得来、扩展加载、证书、DNS、临时目录、内存，要真机验。

export const PHP_PACKAGES_SHA256 = "8e1eff1221a3264910b040bb5febb1bb6e1f1a9e8f4a86c6a6dee8690f5fedba";
export const PHP_DOWNLOAD_BYTES = 35862236;
export const PHP_INSTALLED_BYTES = 115845805;
export const PHP_INSTALLED_FILES = 796;

export const PHP_PACKAGES = [
  {
    file: "pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/b5f8c16f42dc562bca491ba1eea1e3fae4b49358/php8.4-cli_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 1697712,
    sha256: "42defe6b27dca3857339a037a9c46cd6b37373078e040c8cfc90cc7d9e873a0a",
    pick: [
      { exact: "usr/bin/php8.4", dest: "bin/php", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/81a2d5a448e68a3974703f80d706f8262a2c28be/php8.4-common_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 773540,
    sha256: "1b009b13c93f758267adf3936d2367ec36a8f3668250c0ab0fbd4d2a965a13e7",
    pick: [
      { exact: "usr/lib/php/20240924/calendar.so", dest: "lib/php/20240924/calendar.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/ctype.so", dest: "lib/php/20240924/ctype.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/exif.so", dest: "lib/php/20240924/exif.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/fileinfo.so", dest: "lib/php/20240924/fileinfo.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/ftp.so", dest: "lib/php/20240924/ftp.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/gettext.so", dest: "lib/php/20240924/gettext.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/iconv.so", dest: "lib/php/20240924/iconv.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/pdo.so", dest: "lib/php/20240924/pdo.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/phar.so", dest: "lib/php/20240924/phar.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/posix.so", dest: "lib/php/20240924/posix.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/sockets.so", dest: "lib/php/20240924/sockets.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/tokenizer.so", dest: "lib/php/20240924/tokenizer.so", mode: 0o755 },
      { exact: "usr/share/doc/php8.4-common/copyright", dest: "LICENSES/php8.4-common_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/b209cf84661a618eb74ef2584739475806c37324/php8.4-opcache_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 372232,
    sha256: "8a99a877a4f235df0a71fc8ba04a1129425828b2471c17835f961d41c0c74a4f",
    pick: [
      { exact: "usr/lib/php/20240924/opcache.so", dest: "lib/php/20240924/opcache.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/9a76d8feafdb65dda499c3cfe3888100a0fdb0a1/php8.4-readline_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 12540,
    sha256: "53e10dcd5e3e8977314ec77b006efe7d5fdc62a9ba176bf06576ab38256a2dcb",
    pick: [
      { exact: "usr/lib/php/20240924/readline.so", dest: "lib/php/20240924/readline.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/5d508415b79f370adf8c067084eb68faec2d7948/php8.4-mbstring_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 437556,
    sha256: "cedec8870943b5c70ba4d457041cb445a1bb680ef2227c3c3a3e4dbb257a48f0",
    pick: [
      { exact: "usr/lib/php/20240924/mbstring.so", dest: "lib/php/20240924/mbstring.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/fd35e45b3338f72fab128558c566d512671646b7/php8.4-xml_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 556168,
    sha256: "ec47b2a510b7e8a77631cc94787473a2a7e1addd50dc25206a6b1fe34a165e83",
    pick: [
      { exact: "usr/lib/php/20240924/dom.so", dest: "lib/php/20240924/dom.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/simplexml.so", dest: "lib/php/20240924/simplexml.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/xml.so", dest: "lib/php/20240924/xml.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/xmlreader.so", dest: "lib/php/20240924/xmlreader.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/xmlwriter.so", dest: "lib/php/20240924/xmlwriter.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/xsl.so", dest: "lib/php/20240924/xsl.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/25d92e384bc09bde8d896bbb80b035fc8f613e94/php8.4-curl_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 37676,
    sha256: "887a2f162249da23ddc2ec8fd5604a9a9a3c54730d4887b6dd23b6272583aff2",
    pick: [
      { exact: "usr/lib/php/20240924/curl.so", dest: "lib/php/20240924/curl.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/bc6e31612882e83641cab54ee437d50bf0b38c58/php8.4-sqlite3_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 33216,
    sha256: "e6314b1d59505fd40107bc7e6a04f13e27832e988f45f5a56131964f77184a29",
    pick: [
      { exact: "usr/lib/php/20240924/sqlite3.so", dest: "lib/php/20240924/sqlite3.so", mode: 0o755 },
      { exact: "usr/lib/php/20240924/pdo_sqlite.so", dest: "lib/php/20240924/pdo_sqlite.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/302d6c9ab20cd6c71e8f21d1c5cd8fde20d098f3/php8.4-zip_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 27788,
    sha256: "2f8c52e9cfbbcdf050855fc8b75cf20582cada76842fe5a28a336bbac003d513",
    pick: [
      { exact: "usr/lib/php/20240924/zip.so", dest: "lib/php/20240924/zip.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/fe6861cf1d674c0991e5ab4d85645319efdfdcee/php8.4-bcmath_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 24364,
    sha256: "221b335bc6a0256e91bb917fd379d825e48dd374ce02d6eae4dec3234d3d5666",
    pick: [
      { exact: "usr/lib/php/20240924/bcmath.so", dest: "lib/php/20240924/bcmath.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/fe4e425dbe6afe6c90c24c8ef6232aedc2d6ea83/php8.4-bz2_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 10824,
    sha256: "02aaaebbd9d37b2ecab1fabf814655314a637bb2e09d58c70de41d64ff5cb0be",
    pick: [
      { exact: "usr/lib/php/20240924/bz2.so", dest: "lib/php/20240924/bz2.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/f9f029179a7bdfb00e336c61e8fcd3cd41c4d39e/php8.4-intl_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 142576,
    sha256: "ee2ff9e5a0852b121f9e7870e8955c129f6f0fed906bc6b7510c1b2b76b64c02",
    pick: [
      { exact: "usr/lib/php/20240924/intl.so", dest: "lib/php/20240924/intl.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/php8.4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/0b1a7ff0eeb6e2ac5a09563f9e6610e1a1593de4/php8.4-gd_8.4.29-1~deb13u1_arm64.deb",
    ],
    bytes: 32776,
    sha256: "4322c90ec16a2d33bdee7c5b4aadd6316cabb04ff3929b4ae65e6173d88894c1",
    pick: [
      { exact: "usr/lib/php/20240924/gd.so", dest: "lib/php/20240924/gd.so", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://snapshot.debian.org/file/87c09e6876e5e1f88c9ed4a8bb7d1bbaaf2b77f8/gcc-14-base_14.2.0-19_arm64.deb",
    ],
    bytes: 49444,
    sha256: "34ee90679b018c0e64234747a4c4c0ae6b7f63541115037465a8627c2dfbc594",
    pick: [
      { exact: "usr/share/doc/gcc-14-base/copyright", dest: "LICENSES/gcc-14-base_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/a/abseil/libabsl20240722_20240722.0-4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/a/abseil/libabsl20240722_20240722.0-4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/a/abseil/libabsl20240722_20240722.0-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/a/abseil/libabsl20240722_20240722.0-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/abseil/libabsl20240722_20240722.0-4_arm64.deb",
      "https://snapshot.debian.org/file/5d2479b3bcedb7edb2ae86964c2c4627b1f8148f/libabsl20240722_20240722.0-4_arm64.deb",
    ],
    bytes: 452500,
    sha256: "eb6648c73cd69c577a2bc18c8d66d44de897c0207a734ffdb55f91945404d0ac",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_base.so.20240722.0.0", dest: "lib/libabsl_base.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_debugging_internal.so.20240722.0.0", dest: "lib/libabsl_debugging_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_decode_rust_punycode.so.20240722.0.0", dest: "lib/libabsl_decode_rust_punycode.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_demangle_internal.so.20240722.0.0", dest: "lib/libabsl_demangle_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_demangle_rust.so.20240722.0.0", dest: "lib/libabsl_demangle_rust.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_graphcycles_internal.so.20240722.0.0", dest: "lib/libabsl_graphcycles_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_kernel_timeout_internal.so.20240722.0.0", dest: "lib/libabsl_kernel_timeout_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_malloc_internal.so.20240722.0.0", dest: "lib/libabsl_malloc_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_raw_logging_internal.so.20240722.0.0", dest: "lib/libabsl_raw_logging_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_spinlock_wait.so.20240722.0.0", dest: "lib/libabsl_spinlock_wait.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_stacktrace.so.20240722.0.0", dest: "lib/libabsl_stacktrace.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_string_view.so.20240722.0.0", dest: "lib/libabsl_string_view.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_strings.so.20240722.0.0", dest: "lib/libabsl_strings.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_strings_internal.so.20240722.0.0", dest: "lib/libabsl_strings_internal.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_symbolize.so.20240722.0.0", dest: "lib/libabsl_symbolize.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_synchronization.so.20240722.0.0", dest: "lib/libabsl_synchronization.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_throw_delegate.so.20240722.0.0", dest: "lib/libabsl_throw_delegate.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_time.so.20240722.0.0", dest: "lib/libabsl_time.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_time_zone.so.20240722.0.0", dest: "lib/libabsl_time_zone.so.20240722", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libabsl_utf8_for_code_point.so.20240722.0.0", dest: "lib/libabsl_utf8_for_code_point.so.20240722", mode: 0o755 },
      { exact: "usr/share/doc/libabsl20240722/copyright", dest: "LICENSES/libabsl20240722_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/2df3419f1ff8be8ce001e80a7a987b7c4a605c71/libaom3_3.12.1-1+deb13u1_arm64.deb",
    ],
    bytes: 1670644,
    sha256: "552e2bd21772a39713a0c63e814039f558b355d048f0d0bfc4009658253cc1e9",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libaom.so.3.12.1", dest: "lib/libaom.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libaom3/copyright", dest: "LICENSES/libaom3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/a/argon2/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/a/argon2/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/a/argon2/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/a/argon2/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/argon2/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
      "https://snapshot.debian.org/file/8c8723a121de46281fd71e07e823e69de88899c5/libargon2-1_0~20190702+dfsg-4+b2_arm64.deb",
    ],
    bytes: 21076,
    sha256: "318fa693b30b3a4a2a0264916bee3541b72ad9878b50bc549c80045040302c3e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libargon2.so.1", dest: "lib/libargon2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libargon2-1/copyright", dest: "LICENSES/libargon2-1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/liba/libavif/libavif16_1.2.1-1.2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/liba/libavif/libavif16_1.2.1-1.2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/liba/libavif/libavif16_1.2.1-1.2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/liba/libavif/libavif16_1.2.1-1.2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/liba/libavif/libavif16_1.2.1-1.2_arm64.deb",
      "https://snapshot.debian.org/file/4e27be989e083e4461691089881c798b1d75e5dd/libavif16_1.2.1-1.2_arm64.deb",
    ],
    bytes: 125176,
    sha256: "1435e95c019f54b062b5526119664121dbb05d2b76f50f6733f90abc2ef700bc",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libavif.so.16.2.1", dest: "lib/libavif.so.16", mode: 0o755 },
      { exact: "usr/share/doc/libavif16/copyright", dest: "LICENSES/libavif16_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/67c1797ab7da58ed6a2cd694ba8c250a53fd382a/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
    ],
    bytes: 293896,
    sha256: "a8caceeddd3a407888234ef488e0a773299e05fac703c8695166a0a9bc86587f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlicommon.so.1.1.0", dest: "lib/libbrotlicommon.so.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlidec.so.1.1.0", dest: "lib/libbrotlidec.so.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlienc.so.1.1.0", dest: "lib/libbrotlienc.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libbrotli1/copyright", dest: "LICENSES/libbrotli1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://snapshot.debian.org/file/bf9e11cc725cba043e9bc68835837aa9deaf746c/libbsd0_0.12.2-2_arm64.deb",
    ],
    bytes: 128944,
    sha256: "6827c1b3ad8dcbf3478803f9150359433e3376a3bde01c4503888a22eb3924e3",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbsd.so.0.12.2", dest: "lib/libbsd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libbsd0/copyright", dest: "LICENSES/libbsd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://snapshot.debian.org/file/2e84eee074d761fce690376c1cf7e052fca6c3e6/libcom-err2_1.47.2-3+b12_arm64.deb",
    ],
    bytes: 24932,
    sha256: "1acba7e14a17a3f4b8008454e1a75840a5cdff4259d3c1d369092d82089ea0d8",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcom_err.so.2.1", dest: "lib/libcom_err.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcom-err2/copyright", dest: "LICENSES/libcom-err2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/c/curl/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/c/curl/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/c/curl/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/c/curl/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/c/curl/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
      "https://snapshot.debian.org/file/9f2369f563565bb853e9eaa45e618e78e7d8639e/libcurl4t64_8.14.1-2+deb13u7_arm64.deb",
    ],
    bytes: 361184,
    sha256: "264718feb6d2466fff82da4dd783a1f221ae73031fbda7a9e398cc5861fd2303",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcurl.so.4.8.0", dest: "lib/libcurl.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libcurl4t64/copyright", dest: "LICENSES/libcurl4t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://snapshot.debian.org/file/b46997f4cabaf874dcf80ce7de7bab255523283e/libdav1d7_1.5.1-1_arm64.deb",
    ],
    bytes: 252128,
    sha256: "bcb430fa4c5f05bc3fa4dd9f18b7b0498ec9701c23e83bf57a29996216c3a245",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdav1d.so.7.0.0", dest: "lib/libdav1d.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libdav1d7/copyright", dest: "LICENSES/libdav1d7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://snapshot.debian.org/file/7eec5cb1cd0acb9f0f4743a5de7c736b17570baf/libdeflate0_1.23-2_arm64.deb",
    ],
    bytes: 42376,
    sha256: "ddd23094f9608f2ff9ea2256df2e917e315524371a6a82cb9daa921557c5a595",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdeflate.so.0", dest: "lib/libdeflate.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libdeflate0/copyright", dest: "LICENSES/libdeflate0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://snapshot.debian.org/file/15b1682c4cc74efa277bd7f8793a26f17ed48f24/libedit2_3.1-20250104-1_arm64.deb",
    ],
    bytes: 89296,
    sha256: "496c31df89fac9cb7e98102fcc21daf887376dcd9914f6322c86dd5bd4360ff1",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libedit.so.2.0.75", dest: "lib/libedit.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libedit2/copyright", dest: "LICENSES/libedit2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://snapshot.debian.org/file/4c9a0dae1e87367e6794583e71d9bac024e71ac7/libffi8_3.4.8-2_arm64.deb",
    ],
    bytes: 21260,
    sha256: "d84a783b818f2386627604e64b793eb4ac5bb9ea1ba321a194a1c9c82fe09a01",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libffi.so.8.1.4", dest: "lib/libffi.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libffi8/copyright", dest: "LICENSES/libffi8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://snapshot.debian.org/file/7c9ab3453844b67002474d221073824a504a7e9c/libfontconfig1_2.15.0-2.3_arm64.deb",
    ],
    bytes: 387092,
    sha256: "872781cf62926b68c34a4302a3caae334ff8d4d83a2b2477f8fb454460aadc99",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfontconfig.so.1.12.1", dest: "lib/libfontconfig.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libfontconfig1/copyright", dest: "LICENSES/libfontconfig1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/06f8b8be3b088ce5186f20f28aeb7c2aa171fca7/libfreetype6_2.13.3+dfsg-1+deb13u2_arm64.deb",
    ],
    bytes: 422360,
    sha256: "e743a5b04183fcc2fc8347abadcecb30c82528012bd446f8168195bd1552721a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfreetype.so.6.20.2", dest: "lib/libfreetype.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libfreetype6/copyright", dest: "LICENSES/libfreetype6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libgav1/libgav1-1_0.19.0-3+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libg/libgav1/libgav1-1_0.19.0-3+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libg/libgav1/libgav1-1_0.19.0-3+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libgav1/libgav1-1_0.19.0-3+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libgav1/libgav1-1_0.19.0-3+b1_arm64.deb",
      "https://snapshot.debian.org/file/418e457ffa79e726f99df426e57b3bb28b66c243/libgav1-1_0.19.0-3+b1_arm64.deb",
    ],
    bytes: 490940,
    sha256: "441bdfa9e19df94067968de72aafa71d7b09877fa14153f456f828e140f8e3ff",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgav1.so.1.0.0", dest: "lib/libgav1.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libgav1-1/copyright", dest: "LICENSES/libgav1-1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libgcrypt20/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/f5012f4a719bed6887f57d133758be7805428c25/libgcrypt20_1.11.0-7+deb13u1_arm64.deb",
    ],
    bytes: 741128,
    sha256: "243a42b879c6675348279a3f9a40e535d57185af00dbfd51b7481e777f163da6",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgcrypt.so.20.5.0", dest: "lib/libgcrypt.so.20", mode: 0o755 },
      { exact: "usr/share/doc/libgcrypt20/copyright", dest: "LICENSES/libgcrypt20_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libg/libgd2/libgd3_2.3.3-14~deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/b531fdacb2973856eba4a86bb6cb5a16988056bc/libgd3_2.3.3-14~deb13u3_arm64.deb",
    ],
    bytes: 115604,
    sha256: "1747fbbae88276ce6b2f1a1bcd6139a5bf0f0a1ccb231b26f15e4de248736bb2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgd.so.3.0.11", dest: "lib/libgd.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libgd3/copyright", dest: "LICENSES/libgd3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://snapshot.debian.org/file/a83ac683df04ef61869b581222c88731009d2028/libgmp10_6.3.0+dfsg-3_arm64.deb",
    ],
    bytes: 535088,
    sha256: "a27bbc27f119161ea9702c8dd66f54131cdf0d2ca73000f50ea91ef2fdfef0fb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgmp.so.10.5.0", dest: "lib/libgmp.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libgmp10/copyright", dest: "LICENSES/libgmp10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://snapshot.debian.org/file/cd179066d4266a1c6c26038dcc8c1133186a9a07/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
    ],
    bytes: 1378804,
    sha256: "337ef41ab360015d051d6a07f85f8aa6706b35712e3dea23157eba9c902196e2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgnutls.so.30.40.3", dest: "lib/libgnutls.so.30", mode: 0o755 },
      { exact: "usr/share/doc/libgnutls30t64/copyright", dest: "LICENSES/libgnutls30t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://snapshot.debian.org/file/a4c77962e01764215646ae523d4b1d4dde544e4a/libgomp1_14.2.0-19_arm64.deb",
    ],
    bytes: 123520,
    sha256: "43e84cb7971d8a4d8870cab6204e998ea4f23ee1339bb0ff556dd881bac82d25",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgomp.so.1.0.0", dest: "lib/libgomp.so.1", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/libg/libgpg-error/libgpg-error0_1.51-4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libg/libgpg-error/libgpg-error0_1.51-4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libg/libgpg-error/libgpg-error0_1.51-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libgpg-error/libgpg-error0_1.51-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libgpg-error/libgpg-error0_1.51-4_arm64.deb",
      "https://snapshot.debian.org/file/9610bcd5aa0df7f5cbc28456fff7efb37a4f48a4/libgpg-error0_1.51-4_arm64.deb",
    ],
    bytes: 78544,
    sha256: "f9a8ee3f325360dbbb1c98331c60c7aa454a054a8a4564bc36b3e52fb53e019e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgpg-error.so.0.38.0", dest: "lib/libgpg-error.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libgpg-error0/copyright", dest: "LICENSES/libgpg-error0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/8a0e3be94ba0d3290d0f6111fa5df5539e0ebfe7/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
    ],
    bytes: 127872,
    sha256: "10eed2ae453ec56135bf23fbf8b2b19cc6536017a3fe7702814c2bc6e185bf8c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgssapi_krb5.so.2.2", dest: "lib/libgssapi_krb5.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libgssapi-krb5-2/copyright", dest: "LICENSES/libgssapi-krb5-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/5a1fe7a8de7d52dfcc7f20d91fb03320d7359616/libheif1_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 725108,
    sha256: "54db852bffb83fe74e2b554f78ce0e0979d9db1def2593cb8ecaa8422bcdeeb5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif.so.1.23.7", dest: "lib/libheif.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libheif1/copyright", dest: "LICENSES/libheif1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://snapshot.debian.org/file/e6f5e29df343af123b6c0c1cffe57858d2c4cd0c/libhogweed6t64_3.10.1-1_arm64.deb",
    ],
    bytes: 331628,
    sha256: "cb92d5a51c4fd6c7b7cbb62aaa60c7af830d0bea5b410fb1f47ee685e26944d1",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libhogweed.so.6.10", dest: "lib/libhogweed.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libhogweed6t64/copyright", dest: "LICENSES/libhogweed6t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/i/icu/libicu76_76.1-4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/i/icu/libicu76_76.1-4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/i/icu/libicu76_76.1-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/i/icu/libicu76_76.1-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/i/icu/libicu76_76.1-4_arm64.deb",
      "https://snapshot.debian.org/file/8bfd53ff793d1cb46b0fe3905bb123634e1c5830/libicu76_76.1-4_arm64.deb",
    ],
    bytes: 9523672,
    sha256: "62eb15577c881b7d02aa861e3eb860902335630cc8174daf525b48c2fa39298f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libicudata.so.76.1", dest: "lib/libicudata.so.76", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicui18n.so.76.1", dest: "lib/libicui18n.so.76", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicuio.so.76.1", dest: "lib/libicuio.so.76", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicuuc.so.76.1", dest: "lib/libicuuc.so.76", mode: 0o755 },
      { exact: "usr/share/doc/libicu76/copyright", dest: "LICENSES/libicu76_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://snapshot.debian.org/file/9ee3325aae6efd56bd85e55eb6d8968e8fcda1bc/libidn2-0_2.3.8-2_arm64.deb",
    ],
    bytes: 107232,
    sha256: "d2e5cef812f15db1eeb35f0a193158ee102a9e94284036c0e293521f2761d2d7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libidn2.so.0.4.0", dest: "lib/libidn2.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libidn2-0/copyright", dest: "LICENSES/libidn2-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libimagequant/libimagequant0_2.18.0-1+b2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libi/libimagequant/libimagequant0_2.18.0-1+b2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libi/libimagequant/libimagequant0_2.18.0-1+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libimagequant/libimagequant0_2.18.0-1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libimagequant/libimagequant0_2.18.0-1+b2_arm64.deb",
      "https://snapshot.debian.org/file/4dd5f959745fde6c4baabf66ad0bd39460692f54/libimagequant0_2.18.0-1+b2_arm64.deb",
    ],
    bytes: 34596,
    sha256: "cac78241d9022f4107c9e167aa9e3fe68878eb8b0c6388b780b99ea1ad7eb628",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libimagequant.so.0", dest: "lib/libimagequant.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libimagequant0/copyright", dest: "LICENSES/libimagequant0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://snapshot.debian.org/file/67848c5723c8af1efc7e651164fc5f95a36d6961/libjbig0_2.1-6.1+b2_arm64.deb",
    ],
    bytes: 30360,
    sha256: "dbecef09dbafd82ff6444aa1cb45053b6331985b20ab2590eff052d7d6b1bb18",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjbig.so.0", dest: "lib/libjbig.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libjbig0/copyright", dest: "LICENSES/libjbig0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://snapshot.debian.org/file/f1b51df93dc6344f4cb30d3cb7e0984aedbb2b36/libjpeg62-turbo_2.1.5-4_arm64.deb",
    ],
    bytes: 172784,
    sha256: "e4989073bb0bac8a6ec043c7adb80e1dfe601d8552233da48bb24ab45d1a1d4a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjpeg.so.62.3.0", dest: "lib/libjpeg.so.62", mode: 0o755 },
      { exact: "usr/share/doc/libjpeg62-turbo/copyright", dest: "LICENSES/libjpeg62-turbo_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/e4b7c6786c1285ac1262516b5a845ae6116de16f/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
    ],
    bytes: 82180,
    sha256: "1982449c930a9b52de8f976cb53af9e8aafb4382e63d7f619659a1e408a2cc5c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libk5crypto.so.3.1", dest: "lib/libk5crypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libk5crypto3/copyright", dest: "LICENSES/libk5crypto3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://snapshot.debian.org/file/bcb2ef3b92a9a8dd5652b73efa8b1beeb5e07d0a/libkeyutils1_1.6.3-6_arm64.deb",
    ],
    bytes: 9716,
    sha256: "5e680f317a6613161986417fb3ed63007c9228343f5ac2348551b103cc7fd7b4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkeyutils.so.1.10", dest: "lib/libkeyutils.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libkeyutils1/copyright", dest: "LICENSES/libkeyutils1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/2e27d7c6b55403a792128be0c84c50eb91bccd7b/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
    ],
    bytes: 309152,
    sha256: "613608b23bf38abc0ddbf167e6498e443e3cfb3d48e397f01a1af4d3497779f7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5.so.3.3", dest: "lib/libkrb5.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5-3/copyright", dest: "LICENSES/libkrb5-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/f76e7a513ea86ece4a7db62d43fc26356af383aa/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
    ],
    bytes: 33236,
    sha256: "637bc4633e83c7d46c08aa00e1680440bd63a1329e5e552955dab59579ddf1d4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5support.so.0.1", dest: "lib/libkrb5support.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5support0/copyright", dest: "LICENSES/libkrb5support0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/o/openldap/libldap2_2.6.10+dfsg-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/o/openldap/libldap2_2.6.10+dfsg-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/o/openldap/libldap2_2.6.10+dfsg-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/o/openldap/libldap2_2.6.10+dfsg-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/openldap/libldap2_2.6.10+dfsg-1_arm64.deb",
      "https://snapshot.debian.org/file/429adcc30fcd80af242e094a7c35387fe9dfea94/libldap2_2.6.10+dfsg-1_arm64.deb",
    ],
    bytes: 179312,
    sha256: "38fae6af20d41e4b0a8ea1b96d0b81a7a5551a61595bc866c9af870eadfdf1bd",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblber.so.2.0.200", dest: "lib/liblber.so.2", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libldap.so.2.0.200", dest: "lib/libldap.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libldap2/copyright", dest: "LICENSES/libldap2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://snapshot.debian.org/file/13f6bbea5eb49960b69f605fc29e7a479015d6f8/liblerc4_4.0.0+ds-5_arm64.deb",
    ],
    bytes: 146184,
    sha256: "db015dc1888371e490594f8aaaaa55356313478d744fa69e242e034e4c2a0019",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libLerc.so.4", dest: "lib/libLerc.so.4", mode: 0o755 },
      { exact: "usr/share/doc/liblerc4/copyright", dest: "LICENSES/liblerc4_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/8116ea5ad4527d00e5555b62a35aae2869ebd51c/libmd0_1.1.0-2+b1_arm64.deb",
    ],
    bytes: 33664,
    sha256: "772e86842fd3fa1816a0cfee4833a73996aaa550461491543b886b9c8f999052",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmd.so.0.1.0", dest: "lib/libmd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libmd0/copyright", dest: "LICENSES/libmd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://snapshot.debian.org/file/4cfc08ba3e0c52f6c4e89a8cbc9b9298e5d04a49/libnettle8t64_3.10.1-1_arm64.deb",
    ],
    bytes: 310548,
    sha256: "16107ce5a7b522da021fa8aba42d42af9c5e90ddabfcda3710aff6ea95808ee0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnettle.so.8.10", dest: "lib/libnettle.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libnettle8t64/copyright", dest: "LICENSES/libnettle8t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nghttp2/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/nghttp2/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/nghttp2/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nghttp2/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nghttp2/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/6c529ea056238024520bfaeb480bb3e67398e9d7/libnghttp2-14_1.64.0-1.1+deb13u2_arm64.deb",
    ],
    bytes: 71608,
    sha256: "968f022ccb34f89c7ac4df0567b4d916f05f9235ad39fe2cf1ab6a12bacf5d80",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnghttp2.so.14.28.3", dest: "lib/libnghttp2.so.14", mode: 0o755 },
      { exact: "usr/share/doc/libnghttp2-14/copyright", dest: "LICENSES/libnghttp2-14_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nghttp3/libnghttp3-9_1.8.0-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/nghttp3/libnghttp3-9_1.8.0-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/nghttp3/libnghttp3-9_1.8.0-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nghttp3/libnghttp3-9_1.8.0-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nghttp3/libnghttp3-9_1.8.0-1_arm64.deb",
      "https://snapshot.debian.org/file/49fc3e3b40589d073a3ff868bb451efd40b45562/libnghttp3-9_1.8.0-1_arm64.deb",
    ],
    bytes: 63232,
    sha256: "26bfb8d1bead043f57d95663bab02f7611e7078fb7cf71383fa480c4b4c24d81",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnghttp3.so.9.2.6", dest: "lib/libnghttp3.so.9", mode: 0o755 },
      { exact: "usr/share/doc/libnghttp3-9/copyright", dest: "LICENSES/libnghttp3-9_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libo/libonig/libonig5_6.9.9-1+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libo/libonig/libonig5_6.9.9-1+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libo/libonig/libonig5_6.9.9-1+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libo/libonig/libonig5_6.9.9-1+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libo/libonig/libonig5_6.9.9-1+b1_arm64.deb",
      "https://snapshot.debian.org/file/113662b38ef8e746107870fcfd4e2cf5141981a1/libonig5_6.9.9-1+b1_arm64.deb",
    ],
    bytes: 180512,
    sha256: "137e708575c0622d347815d19cb471a107546b16e9602805ee27afad7bba107f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libonig.so.5.4.0", dest: "lib/libonig.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libonig5/copyright", dest: "LICENSES/libonig5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://snapshot.debian.org/file/004d7654aee74c5b3f4944cd8996657bbd4487ec/libp11-kit0_0.25.5-3_arm64.deb",
    ],
    bytes: 409108,
    sha256: "78bfc746e68a5217e845f488f69100ed89d10c8886fbd3ffce937acb6a7d88fb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libp11-kit.so.0.4.1", dest: "lib/libp11-kit.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libp11-kit0/copyright", dest: "LICENSES/libp11-kit0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/278de97d430c18fce681d027ecd0b3b13fb667ef/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
    ],
    bytes: 262648,
    sha256: "1a02b7129990690ea095fd35d7ace6853742923d158019e1fb4ef27efd2c51a7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpcre2-8.so.0.14.0", dest: "lib/libpcre2-8.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpcre2-8-0/copyright", dest: "LICENSES/libpcre2-8-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://snapshot.debian.org/file/8dd9e06ee1100a26770a77ef9cbd6ed27d67d221/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
    ],
    bytes: 275220,
    sha256: "57177299a638e30032a7191cc32a1b25fe4de7565164d770685d6d7f56771317",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpng16.so.16.48.0", dest: "lib/libpng16.so.16", mode: 0o755 },
      { exact: "usr/share/doc/libpng16-16t64/copyright", dest: "LICENSES/libpng16-16t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpsl/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libp/libpsl/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libp/libpsl/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpsl/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpsl/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
      "https://snapshot.debian.org/file/e2dd263921705bcc2d84ddd13e6c719223630a4b/libpsl5t64_0.21.2-1.1+b1_arm64.deb",
    ],
    bytes: 57076,
    sha256: "7ea03d8a7d16edce7b1b1e94980c058c0f1fb3c595eb9154b0e8590d0e7f75af",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpsl.so.5.3.4", dest: "lib/libpsl.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libpsl5t64/copyright", dest: "LICENSES/libpsl5t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/rust-rav1e/librav1e0.7_0.7.1-9+b2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/r/rust-rav1e/librav1e0.7_0.7.1-9+b2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/r/rust-rav1e/librav1e0.7_0.7.1-9+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/r/rust-rav1e/librav1e0.7_0.7.1-9+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/r/rust-rav1e/librav1e0.7_0.7.1-9+b2_arm64.deb",
      "https://snapshot.debian.org/file/da45bb0633bcab08213dc5ddab0ef41e983c3860/librav1e0.7_0.7.1-9+b2_arm64.deb",
    ],
    bytes: 661792,
    sha256: "1b81b3c3494033bb32573442ce49f253dc76e262de8b28d4bfa3f433cd9783d4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/librav1e.so.0.7.2", dest: "lib/librav1e.so.0.7", mode: 0o755 },
      { exact: "usr/share/doc/librav1e0.7/copyright", dest: "LICENSES/librav1e0.7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
      "https://snapshot.debian.org/file/52c73625cf9757cab13603cb176c76e5822c42b2/librtmp1_2.4+20151223.gitfa8646d.1-2+b5_arm64.deb",
    ],
    bytes: 56840,
    sha256: "20d52d20c4834158e956ae8e1d42a61d22330062052116d5422daa2d3b1d433b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/librtmp.so.1", dest: "lib/librtmp.so.1", mode: 0o755 },
      { exact: "usr/share/doc/librtmp1/copyright", dest: "LICENSES/librtmp1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/c/cyrus-sasl2/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
      "https://snapshot.debian.org/file/f4d51b39388744bebe4397b78f9e2f1f9f9827fc/libsasl2-2_2.1.28+dfsg1-9_arm64.deb",
    ],
    bytes: 55628,
    sha256: "6431628c62524c8397255c1c4a7c7ef63661b801f3be9a59ad41e7a2e46e6210",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsasl2.so.2.0.25", dest: "lib/libsasl2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsasl2-2/copyright", dest: "LICENSES/libsasl2-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://snapshot.debian.org/file/07d6d6a041b734251cedf017131bd89b7c73c468/libsharpyuv0_1.5.0-0.1_arm64.deb",
    ],
    bytes: 114456,
    sha256: "5a37f40f806df4b67a2bdaa750add7a9ff29abd3119a8ceac773b886cbf3d9f9",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsharpyuv.so.0.1.1", dest: "lib/libsharpyuv.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libsharpyuv0/copyright", dest: "LICENSES/libsharpyuv0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libsodium/libsodium23_1.0.18-1+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libs/libsodium/libsodium23_1.0.18-1+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libs/libsodium/libsodium23_1.0.18-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libsodium/libsodium23_1.0.18-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libsodium/libsodium23_1.0.18-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/283449abed3611000399635e3d5dc333b29c4c08/libsodium23_1.0.18-1+deb13u1_arm64.deb",
    ],
    bytes: 120444,
    sha256: "d94fc46204b65a965e356ebc19f9f88aeb20a9c777cb9a6569e75f75d0ae5523",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsodium.so.23.3.0", dest: "lib/libsodium.so.23", mode: 0o755 },
      { exact: "usr/share/doc/libsodium23/copyright", dest: "LICENSES/libsodium23_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/sqlite3/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/s/sqlite3/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/s/sqlite3/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/s/sqlite3/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/sqlite3/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/03fff34863ff04ed2c95c454bef9950ce5509d16/libsqlite3-0_3.46.1-7+deb13u2_arm64.deb",
    ],
    bytes: 854152,
    sha256: "5b09efca71cb7a16d67f5453af3989ae1a84fe6b68c6dd3913de527cb0ca23aa",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsqlite3.so.0.8.6", dest: "lib/libsqlite3.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libsqlite3-0/copyright", dest: "LICENSES/libsqlite3-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libssh2/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libs/libssh2/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libs/libssh2/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libssh2/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libssh2/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/cab9e9d683b356819226c760882fc18b5b639a93/libssh2-1t64_1.11.1-1+deb13u2_arm64.deb",
    ],
    bytes: 236268,
    sha256: "245565f4ce5493d67a3c54e26bc3d9cf28b1b70eeb912de7cda61af52268017d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssh2.so.1.0.1", dest: "lib/libssh2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libssh2-1t64/copyright", dest: "LICENSES/libssh2-1t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian-security/pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
      "https://security.debian.org/debian-security/pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/4862f730fdc245eacb70aee01d24e0ab3525a176/libssl3t64_3.5.10-1~deb13u1_arm64.deb",
    ],
    bytes: 2781672,
    sha256: "4b4eaf64e5c5eccbbd561f30620f4e37e66b32de0cde5f90c7c44f5c2a42fc56",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcrypto.so.3", dest: "lib/libcrypto.so.3", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libssl.so.3", dest: "lib/libssl.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libssl3t64/copyright", dest: "LICENSES/libssl3t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/svt-av1/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/s/svt-av1/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/s/svt-av1/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/s/svt-av1/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/svt-av1/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
      "https://snapshot.debian.org/file/2fe5e8a3ffde4f1d24e5c6318a5e72758469cbc4/libsvtav1enc2_2.3.0+dfsg-1_arm64.deb",
    ],
    bytes: 1557884,
    sha256: "9b7de4fcdaba3fdc0fe8eed956cd5ce270158c858493db901bfcb9bd4a432fb6",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libSvtAv1Enc.so.2.3.0", dest: "lib/libSvtAv1Enc.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsvtav1enc2/copyright", dest: "LICENSES/libsvtav1enc2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/2cb2efefcc23a14be23a188f9f31e172c60ce261/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
    ],
    bytes: 47304,
    sha256: "e421da949cd26245f24c594265d6a01900b5e060e80793f68b977f7bfaa009ef",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtasn1.so.6.6.4", dest: "lib/libtasn1.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtasn1-6/copyright", dest: "LICENSES/libtasn1-6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/5e4fec5c53e730725b92a01b3e6663878562fa79/libtiff6_4.7.0-3+deb13u3_arm64.deb",
    ],
    bytes: 325232,
    sha256: "208e9fdc14ed88a30f31fdfb993d1e8ab19f9ab29f3cd8546ffb4ea3f74f5a3f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtiff.so.6.1.0", dest: "lib/libtiff.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtiff6/copyright", dest: "LICENSES/libtiff6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://snapshot.debian.org/file/50dda313e588973a1657f81fce4cbb1d3b000055/libtinfo6_6.5+20250216-2_arm64.deb",
    ],
    bytes: 341360,
    sha256: "2a747f7fff3c2347c357387a7133df997410f07ba1b1df1a1461a97bd7fbc2fc",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtinfo.so.6.5", dest: "lib/libtinfo.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtinfo6/copyright", dest: "LICENSES/libtinfo6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://snapshot.debian.org/file/1fa10cb479bb203c4e004130ddfdfd8fa3258724/libunistring5_1.3-2_arm64.deb",
    ],
    bytes: 452856,
    sha256: "4847467a0e47039837895e88f5a99a4a86a3d8266be40c3c896fc7c10d552dc7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libunistring.so.5.2.0", dest: "lib/libunistring.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libunistring5/copyright", dest: "LICENSES/libunistring5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://snapshot.debian.org/file/77d229cc2065a218bc9860ff1cac67f9bb1ba993/libwebp7_1.5.0-0.1_arm64.deb",
    ],
    bytes: 271148,
    sha256: "d5ebdb920770ee135c4e319babb2bcef61e9f37283a37a8cb4e673769dd0d676",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebp.so.7.1.10", dest: "lib/libwebp.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libwebp7/copyright", dest: "LICENSES/libwebp7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://snapshot.debian.org/file/4195307cb11c46508bd19548a650565d5aa70177/libx11-6_1.8.12-1_arm64.deb",
    ],
    bytes: 794952,
    sha256: "646f2d3f2165c8eebceb7f4aaca31e97a818bb11a045964833a9f764b738bac2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libX11.so.6.4.0", dest: "lib/libX11.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libx11-6/copyright", dest: "LICENSES/libx11-6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://snapshot.debian.org/file/51c8766644614fccde2eca41745aa0a6ca1272c7/libxau6_1.0.11-1_arm64.deb",
    ],
    bytes: 20576,
    sha256: "ac1061728670f4626adaa1288953a0e6fb801c9cae72ee1c3231e63e2609d23a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXau.so.6.0.0", dest: "lib/libXau.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxau6/copyright", dest: "LICENSES/libxau6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/e966957e4699677442fcae8914b375b653164f02/libxcb1_1.17.0-2+b1_arm64.deb",
    ],
    bytes: 143168,
    sha256: "d0178198e80ed4cacdececabe2c112ec88c7a9258cc11a55b8e267ab14a90d82",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb.so.1.1.0", dest: "lib/libxcb.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxcb1/copyright", dest: "LICENSES/libxcb1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://snapshot.debian.org/file/c9ad9b7de45a31b874b5d81f43a1788090a1371e/libxdmcp6_1.1.5-1_arm64.deb",
    ],
    bytes: 27752,
    sha256: "e10bbb0802181992ecf091e9425171850eee16068729c109214ba4924f81fb52",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXdmcp.so.6.0.0", dest: "lib/libXdmcp.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxdmcp6/copyright", dest: "LICENSES/libxdmcp6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/2134e5dafdd15479196fd07e3362c3d3424832da/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u3_arm64.deb",
    ],
    bytes: 631428,
    sha256: "a66b9c960acef8ed9653223cbd00b155a92ebb758ea13a788c41609246c23bc7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxml2.so.2.9.14", dest: "lib/libxml2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libxml2/copyright", dest: "LICENSES/libxml2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxpm/libxpm4_3.5.17-1+deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxpm/libxpm4_3.5.17-1+deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxpm/libxpm4_3.5.17-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxpm/libxpm4_3.5.17-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxpm/libxpm4_3.5.17-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/5d4bf77d10b9254a69f0921429d33ca2df851fc4/libxpm4_3.5.17-1+deb13u1_arm64.deb",
    ],
    bytes: 52884,
    sha256: "7af00645e130ee865951795dee7b504e82f59e871ec1c6e255904edcb8ed266f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXpm.so.4.11.0", dest: "lib/libXpm.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libxpm4/copyright", dest: "LICENSES/libxpm4_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxslt/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libx/libxslt/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxslt/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxslt/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxslt/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/a49066e3efb5a329e5558c5fe3b62d5970257644/libxslt1.1_1.1.35-1.2+deb13u3_arm64.deb",
    ],
    bytes: 222332,
    sha256: "590a5d177dcfa2bf432f0d7db80b936ac7afadfebdb7f077d0c3305da20d1897",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libexslt.so.0.8.20", dest: "lib/libexslt.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libxslt.so.1.1.35", dest: "lib/libxslt.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxslt1.1/copyright", dest: "LICENSES/libxslt1.1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/liby/libyuv/libyuv0_0.0.1904.20250204-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/liby/libyuv/libyuv0_0.0.1904.20250204-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/liby/libyuv/libyuv0_0.0.1904.20250204-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/liby/libyuv/libyuv0_0.0.1904.20250204-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/liby/libyuv/libyuv0_0.0.1904.20250204-1_arm64.deb",
      "https://snapshot.debian.org/file/b95fc45a5d48a3c907dd9e244b772e9997abac58/libyuv0_0.0.1904.20250204-1_arm64.deb",
    ],
    bytes: 136900,
    sha256: "46d8d7bf6e333b460aaeac9cec0a410ed8f1988a47cb481c191ddc689c02215a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libyuv.so.0.0.1904", dest: "lib/libyuv.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libyuv0/copyright", dest: "LICENSES/libyuv0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libz/libzip/libzip5_1.11.3-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libz/libzip/libzip5_1.11.3-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libz/libzip/libzip5_1.11.3-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libz/libzip/libzip5_1.11.3-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libz/libzip/libzip5_1.11.3-2_arm64.deb",
      "https://snapshot.debian.org/file/0c90a4ac697a07b722336c26a5c5c77aa07134de/libzip5_1.11.3-2_arm64.deb",
    ],
    bytes: 59424,
    sha256: "35a46f58b02f7b5a843a89f937863a2e487845fadac99a444af0ad898199c376",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libzip.so.5.5", dest: "lib/libzip.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libzip5/copyright", dest: "LICENSES/libzip5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
      "https://mirrors.aliyun.com/debian/pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/tzdata/tzdata_2026f-0+deb13u1_all.deb",
      "https://snapshot.debian.org/file/9b8f6cc58caf882d3013519edabc88e1794239b6/tzdata_2026f-0+deb13u1_all.deb",
    ],
    bytes: 267528,
    sha256: "2c1c561091402883430d0d47c57a3c0aa00b44afc8a6239265065a87211a5c11",
    pick: [
      { subtree: "usr/share/zoneinfo", dest: "usr/share/zoneinfo", exclude: ["posix/**", "right/**", "tzdata.zi", "leap-seconds.list", "leapseconds", "iso3166.tab", "zone1970.tab", "zonenow.tab", "localtime", "posixrules"] },
      { exact: "usr/share/doc/tzdata/copyright", dest: "LICENSES/tzdata_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
      "https://mirrors.aliyun.com/debian/pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/tzdata/tzdata-legacy_2026f-0+deb13u1_all.deb",
      "https://snapshot.debian.org/file/bbad2d917ab03167dd99ca2cf986b97c99b4fa1a/tzdata-legacy_2026f-0+deb13u1_all.deb",
    ],
    bytes: 186704,
    sha256: "92bb8f5ee8f87e6ee641ec3b24876d2d83b64dd1d7fe864b1cceac4cea7f1549",
    pick: [
      { exact: "usr/share/doc/tzdata-legacy/copyright", dest: "LICENSES/tzdata-legacy_copyright", mode: 0o644 },
    ],
  },
];
