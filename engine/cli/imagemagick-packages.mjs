// 外置 ImageMagick 7.1.1（Debian 13 trixie 官方包）的包清单：Debian 13 arm64 main / trixie-security 里的 111 个 .deb，装的时候在设备上
// 逐包下载、校验、只取要的文件（和 curl / R / Octave / PHP 同一个装法，archive: "deb-pick"）。不自己托管，不用任何私有桶。
//
// 由 tools/build-imagemagick-packages.py 生成（2026-12-18），不要手改：要改规矩改生成器，再重新生成。本文件是生成物。
//   生成：python3 -I tools/build-imagemagick-packages.py
//   核对：python3 -I tools/build-imagemagick-packages.py --check
//
// 这一档：Debian 13（trixie）+ engine/glibc241（glibc 2.41）；功能包 109 个（ImageMagick 7.1.1 + 全部模块 + HEIC/AVIF 插件 +
//   Ghostscript 10.05.1 + 文泉驿微米黑 / 正黑），另有 2 个许可来源包：gcc-14-base（libgomp1 的 copyright）、base-files（通用许可全文）。
//
// 用法：state.mjs 的 imagemagick 条目写 archive: "deb-pick"、packages: IMAGEMAGICK_PACKAGES；bytes / installedBytes / sha256
// 用下面导出的常量（IMAGEMAGICK_INSTALLED_FILES 也导出，给摘要 / 测试用）。
// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。
// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径（exact / subtree；软链一律不落盘）：
//   { exact: "包内路径", dest: "工具目录里的相对路径", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字
//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。
//   { subtree: "包内前缀", dest, exclude?: [glob…] }          取子树里的普通文件；exclude 按子树内相对路径比。
// 入口：bin/magick 是 imagemagick-7.q16 包里的 usr/bin/magick-im7.q16（改个名，一字节没改）；bin/gs 是 ghostscript 的 usr/bin/gs；
// 另有 fontconfig 的 bin/fc-cache / fc-list / fc-match。Debian 里 convert / identify / mogrify / composite / montage / compare /
// conjure / stream 都是指向 magick 的软链，解包器不落软链，所以清单条目用 programs 把这 8 个做成映射入口（magick convert … 这种
// 写法 ImageMagick 7 认）：convert、identify、mogrify、composite、montage、compare、conjure、stream。
// 来源：每个包 7 个，按这个顺序写（同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：
//   主池   https://mirrors.aliyun.com/debian/
//   主池   https://mirrors.huaweicloud.com/debian/
//   主池   https://mirrors.tuna.tsinghua.edu.cn/debian/
//   主池   https://mirror.nju.edu.cn/debian/
//   主池   https://mirrors.cloud.tencent.com/debian/
//   主池   https://deb.debian.org/debian/
//   安全池 https://mirrors.aliyun.com/debian-security/
//   安全池 https://mirrors.huaweicloud.com/debian-security/
//   安全池 https://mirrors.tuna.tsinghua.edu.cn/debian-security/
//   安全池 https://mirror.nju.edu.cn/debian-security/
//   安全池 https://mirrors.cloud.tencent.com/debian-security/
//   安全池 https://deb.debian.org/debian-security/
//   兜底   https://snapshot.debian.org/file/<文件 SHA1>/<文件名>（SHA1 对缓存里的 .deb 现算；旧包被常规镜像撤掉时用）
//   版本取「主池和安全池索引里最高的那一个」；落在主池的包用主池六家拼 URL，落在安全池的用安全池六家拼 URL。
//   安装器测速换源按 urls 逐个试（download.mjs 的 rankUrls 对来源数量没有上限，7 个都带上）。
//
// 装好之后的布局（files/cli/imagemagick/）：
//   bin/magick                                      入口（imagemagick-7.q16 的 usr/bin/magick-im7.q16）
//   bin/gs                                          Ghostscript 10.05.1（ghostscript 的 usr/bin/gs）
//   bin/fc-cache、fc-list、fc-match                 fontconfig 的小工具
//   lib/<NEEDED 名>                                 94 个依赖库平铺（engine/glibc241 已有的不收；libmvec.so.1 由 glibc241 提供）
//   lib/ImageMagick-7.1.1/modules-Q16/coders/*.so   格式模块（133 个）
//   lib/ImageMagick-7.1.1/modules-Q16/filters/*.so  滤镜模块（1 个）
//   lib/ImageMagick-7.1.1/config-Q16/configure.xml
//   lib/libheif/plugins/*.so                        HEIC / AVIF 的编解码插件（7 个）
//   share/ghostscript/10.05.1/Resource/**           gs 的初始化脚本、各色资源、35 个 PostScript 字体（按软链名落成真文件）、
//                                                   poppler-data 的中日韩字符映射（Resource/CMap/**）
//   share/ghostscript/10.05.1/lib/**                gs 的设备参数
//   share/color/icc/ghostscript/**、share/poppler/**、etc/ghostscript/**  gs 的 ICC / poppler 其余数据 / gs 的 cidfmap.d、fontmap.d
//   etc/ImageMagick-7/*.xml                         配置（包里的 policy.xml / delegates.xml / type.xml 不取，换成附件里的三份）
//   etc/fonts/**                                    fontconfig 配置（包里的 fonts.conf 不取，换成附件里的模板展开）
//   share/fonts/**                                  DejaVu（core + mono）+ 文泉驿微米黑、正黑
//   share/ImageMagick-7/{english,locale}.xml、share/X11/XErrorDB
//   LICENSES/<包>_copyright                         每个被取到文件的包的 copyright 原文（109 个；libgomp1 共用 gcc-14-base 的那一份）
//   LICENSES/<名字>                                 copyright 里引用到的 common-licenses 全文（base-files，12 个）
//   locale/C.UTF-8/                                 C.UTF-8 的 locale 数据（附件，12 个文件）
//   SOURCES.txt                                     附件的来源说明（含每个包的来源 / 版本 / 字节数 / sha256 / sha1 / urls）
//
// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：
//   包数 111：功能包 109 个（从 bin/magick、bin/gs、bin/fc-*、133 个 coders、1 个 filter、7 个 heif 插件按 NEEDED 逐层算闭包，
//     真正被取到文件的才在清单里；libheif 插件是运行时 dlopen 的，显式当根包；另加 gcc-14-base、base-files 两个许可来源包）。
//     调研推演是 109 个包（842 个文件 / 148,953,967 字节）：那版没算 LICENSES（109 个 copyright + 12 个 common-licenses）和附件里的
//     locale / 四份模板，也没把换成附件的 4 个包内配置文件减掉；下载字节多出 gcc-14-base + base-files 两个包。
//   IMAGEMAGICK_DOWNLOAD_BYTES = 53730088    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。
//   IMAGEMAGICK_INSTALLED_BYTES = 153526362    = 从包里取的 151497378 + 附件的 2028984：
//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/imagemagick-support/ 里全部文件的字节数（装的时候都落进工具目录）。
//   IMAGEMAGICK_INSTALLED_FILES = 1110    = 从包里取的 1093 个 + 附件的 17 个。
//   IMAGEMAGICK_PACKAGES_SHA256 = ba8d5c761d92904c23cd2f2fc1179bcd9dbf03565463b254a634ccb26694e983
//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave / PHP 同一个算法；
//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。
//
// libmvec.so.1：由 glibc241 提供（engine/glibc241/ 里已经有 libmvec.so.1 了——主会话已加进第二套运行库；生成器不取 libc6 的这份、
//   也不往 engine/glibc241 放任何文件）。写 HEIC 的 libx265.so.215 需要它（NEEDED 和 verneed 的 GLIBC_2.39 / GLIBC_2.38 都指向它，已核过）。
//   除它之外没有别的待补库：engine/glibc241 已有的 21 个库照旧由它提供；libssl / libcrypto 这一版的 gs 闭包没用到（cups 走 gnutls）。
//
// Ghostscript / 字体的落盘：Resource/Font 的 35 个字体和 Resource/CIDFSubst/DroidSansFallback.ttf 在包里都是软链，
//   按链接名把目标（fonts-urw-base35 的 type1/*.t1、fonts-droid-fallback 的 DroidSansFallbackFull.ttf）落成真文件；
//   poppler-data 的 cMap/** 直接落到 Resource/CMap/**（Debian 里那个目录是指向 /var/lib/ghostscript/CMap 的软链）；
//   同一套 urw 字体在 fonts-urw-base35 里的另外两份拷贝（X11/Type1、opentype）不取。
//
// 附件 engine/cli/imagemagick-support/（也是这个生成器产出的；清单条目写 support: "imagemagick-support"，安装器的 copySupport
//   把它原样叠进工具目录，17 个文件、2028984 字节，都算在上面的装好字节数里）：
//   etc/ImageMagick-7/policy.xml.tmpl   加固过的策略（先全禁代理再按名单只放行 gs 的 10 条；关网络取图 / 管道 / MSL / 脚本类模块；资源收到手机档）
//   etc/ImageMagick-7/delegates.xml.tmpl   只留 gs 的 10 条代理，命令写成 {tool}/bin/gs
//   etc/ImageMagick-7/type.xml.tmpl   字体表：DejaVu、文泉驿、gs 的 35 个 Type1 字体，路径都指向 {tool} 工具目录
//   etc/fonts/fonts.conf.tmpl   fontconfig 配置（{tool}/share/fonts、{home}/.cache/fontconfig、字体别名）
//   locale/C.UTF-8/   12 个文件（和 engine/cli/jdk-support/locale/C.UTF-8/ 逐字节相同）
//   SOURCES.txt   上面各样和每个包的来源说明
//
// ELF 240 个（5 bin + 94 库 + 133 coders + 1 filter + 7 插件），都用 NDK 的 llvm-readelf 读过：
//   全是 aarch64；入口解释器是 /lib/ld-linux-aarch64.so.1；LOAD 段对齐最小 0x10000（都 >= 16384）；没有写死的绝对 RPATH / RUNPATH。
//   符号版本需求上限 GLIBC_2.41 / GLIBCXX_3.4.33 / CXXABI_1.3.15；GLIBC 最高要 GLIBC_2.39；GLIBCXX 最高要 GLIBCXX_3.4.32；CXXABI 最高要 CXXABI_1.3.15（都核过；verneed 记的库版本在提供方 verdef 里都有
//   ——含 libmvec.so.1 的 GLIBC_2.38 / GLIBC_2.39，glibc241 里那一份定义了它们）。
//   注：带 INTERP 的库 lib/libcap.so.2（Debian 的 libcap2 构建如此，作为库加载不受影响，只记录）。
//
// 没验的（要真机）：magick / gs 在手机 App 进程里起不起得来；MAGICK_CONFIGURE_PATH 和 GS_LIB 认不认冒号分隔的多个目录；
//   LIBHEIF_PLUGIN_PATH 的行为；policy 里「先全禁再放行」的语义和 10 条代理的匹配写法；附件 delegates.xml 能不能盖掉库里编着的默认表；
//   gs 在 App 进程里跑不跑得起来、-dSAFER 下的读写范围、中文 PDF 的字显示不显示；type.xml / fonts.conf 在真机上的字体效果。

export const IMAGEMAGICK_PACKAGES_SHA256 = "ba8d5c761d92904c23cd2f2fc1179bcd9dbf03565463b254a634ccb26694e983";
export const IMAGEMAGICK_DOWNLOAD_BYTES = 53730088;
export const IMAGEMAGICK_INSTALLED_BYTES = 153526362;
export const IMAGEMAGICK_INSTALLED_FILES = 1110;

export const IMAGEMAGICK_PACKAGES = [
  {
    file: "pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://deb.debian.org/debian/pool/main/b/base-files/base-files_13.8+deb13u8_arm64.deb",
      "https://snapshot.debian.org/file/f67a9f240116999521efd14390709d6589869355/base-files_13.8+deb13u8_arm64.deb",
    ],
    bytes: 88320,
    sha256: "893616b7ce203a05a0528652f7d754cc5e3de7e8eff3b396f95383a5b8b1c668",
    pick: [
      { exact: "usr/share/common-licenses/Apache-2.0", dest: "LICENSES/Apache-2.0", mode: 0o644 },
      { exact: "usr/share/common-licenses/Artistic", dest: "LICENSES/Artistic", mode: 0o644 },
      { exact: "usr/share/common-licenses/CC0-1.0", dest: "LICENSES/CC0-1.0", mode: 0o644 },
      { exact: "usr/share/common-licenses/GFDL-1.2", dest: "LICENSES/GFDL-1.2", mode: 0o644 },
      { exact: "usr/share/common-licenses/GFDL-1.3", dest: "LICENSES/GFDL-1.3", mode: 0o644 },
      { exact: "usr/share/common-licenses/GPL-1", dest: "LICENSES/GPL-1", mode: 0o644 },
      { exact: "usr/share/common-licenses/GPL-2", dest: "LICENSES/GPL-2", mode: 0o644 },
      { exact: "usr/share/common-licenses/GPL-3", dest: "LICENSES/GPL-3", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-2", dest: "LICENSES/LGPL-2", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-2.1", dest: "LICENSES/LGPL-2.1", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-3", dest: "LICENSES/LGPL-3", mode: 0o644 },
      { exact: "usr/share/common-licenses/MPL-1.1", dest: "LICENSES/MPL-1.1", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/f/fontconfig/fontconfig_2.15.0-2.3_arm64.deb",
      "https://snapshot.debian.org/file/d993b70200df178b4763dc53c7d1fa708bf91517/fontconfig_2.15.0-2.3_arm64.deb",
    ],
    bytes: 463008,
    sha256: "f899e800435bc3bd3ecc6139bfcb2b45b3dbd2ffa59c4b9b3cc246e9661052af",
    pick: [
      { exact: "usr/bin/fc-cache", dest: "bin/fc-cache", mode: 0o755 },
      { exact: "usr/bin/fc-list", dest: "bin/fc-list", mode: 0o755 },
      { exact: "usr/bin/fc-match", dest: "bin/fc-match", mode: 0o755 },
      { exact: "usr/share/doc/fontconfig/copyright", dest: "LICENSES/fontconfig_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/f/fontconfig/fontconfig-config_2.15.0-2.3_arm64.deb",
      "https://snapshot.debian.org/file/eba09ae6af3f9ed7ab2ca567c468dd03360f9a1d/fontconfig-config_2.15.0-2.3_arm64.deb",
    ],
    bytes: 318304,
    sha256: "10f643f467b51cf25fc18d1945bc61246dd8d8d1fe6bc712a2b1712c74ebc4d6",
    pick: [
      { subtree: "etc/fonts", dest: "etc/fonts", exclude: ["fonts.conf"] },
      { exact: "usr/share/doc/fontconfig-config/copyright", dest: "LICENSES/fontconfig-config_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb",
      "https://snapshot.debian.org/file/475722decc50725f650e326d52dfdd0c66853a6b/fonts-dejavu-core_2.37-8_all.deb",
    ],
    bytes: 840460,
    sha256: "86635b3d25b3655fc11cb3ecc3af59f0bf19643b02b94f2de48bd10253cdba12",
    pick: [
      { subtree: "usr/share/fonts/truetype/dejavu", dest: "share/fonts/truetype/dejavu" },
      { subtree: "etc/fonts/conf.avail", dest: "etc/fonts/conf.avail" },
      { exact: "usr/share/doc/fonts-dejavu-core/copyright", dest: "LICENSES/fonts-dejavu-core_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb",
      "https://snapshot.debian.org/file/aa243c859895c91f0fb48f4974a9d7b6b67065da/fonts-dejavu-mono_2.37-8_all.deb",
    ],
    bytes: 488808,
    sha256: "3003e98a5debfdeadc7040a7f715fe9fe6fb67f68deacf6049b54e30f07fc014",
    pick: [
      { subtree: "usr/share/fonts/truetype/dejavu", dest: "share/fonts/truetype/dejavu" },
      { subtree: "etc/fonts/conf.avail", dest: "etc/fonts/conf.avail" },
      { exact: "usr/share/doc/fonts-dejavu-mono/copyright", dest: "LICENSES/fonts-dejavu-mono_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-android/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
      "https://snapshot.debian.org/file/bfbce7a3cf84b2650c5538af46a6617ec6c3ed29/fonts-droid-fallback_8.1.0r7-1~1.gbp36536b_all.deb",
    ],
    bytes: 1807416,
    sha256: "7603265fad00f4f2cee75e25a3c1a44c8c751e15fba45714b5c954404c042c7c",
    pick: [
      { subtree: "etc/fonts/conf.avail", dest: "etc/fonts/conf.avail" },
      { exact: "usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", dest: "share/ghostscript/10.05.1/Resource/CIDFSubst/DroidSansFallback.ttf", mode: 0o644 },
      { exact: "usr/share/doc/fonts-droid-fallback/copyright", dest: "LICENSES/fonts-droid-fallback_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-urw-base35/fonts-urw-base35_20200910-8_all.deb",
      "https://snapshot.debian.org/file/8f241396425049e55b25631bc2541b67f4230d98/fonts-urw-base35_20200910-8_all.deb",
    ],
    bytes: 10802992,
    sha256: "4ac978a355a84024ec94d0249d411de9eb50c89c8e39d292e303e61d1afa3f84",
    pick: [
      { subtree: "etc/ghostscript", dest: "etc/ghostscript" },
      { exact: "usr/share/fonts/type1/urw-base35/C059-BdIta.t1", dest: "share/ghostscript/10.05.1/Resource/Font/C059-BdIta", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/C059-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/C059-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/C059-Italic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/C059-Italic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/C059-Roman.t1", dest: "share/ghostscript/10.05.1/Resource/Font/C059-Roman", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/D050000L.t1", dest: "share/ghostscript/10.05.1/Resource/Font/D050000L", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusMonoPS-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusMonoPS-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusMonoPS-BoldItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusMonoPS-BoldItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusMonoPS-Italic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusMonoPS-Italic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusMonoPS-Regular.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusMonoPS-Regular", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusRoman-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusRoman-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusRoman-BoldItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusRoman-BoldItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusRoman-Italic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusRoman-Italic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusRoman-Regular.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusRoman-Regular", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSans-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSans-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSans-BoldItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSans-BoldItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSans-Italic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSans-Italic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSans-Regular.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSans-Regular", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSansNarrow-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSansNarrow-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSansNarrow-BoldOblique.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSansNarrow-BoldOblique", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSansNarrow-Oblique.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSansNarrow-Oblique", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/NimbusSansNarrow-Regular.t1", dest: "share/ghostscript/10.05.1/Resource/Font/NimbusSansNarrow-Regular", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/P052-Bold.t1", dest: "share/ghostscript/10.05.1/Resource/Font/P052-Bold", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/P052-BoldItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/P052-BoldItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/P052-Italic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/P052-Italic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/P052-Roman.t1", dest: "share/ghostscript/10.05.1/Resource/Font/P052-Roman", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/StandardSymbolsPS.t1", dest: "share/ghostscript/10.05.1/Resource/Font/StandardSymbolsPS", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWBookman-Demi.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWBookman-Demi", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWBookman-DemiItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWBookman-DemiItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWBookman-Light.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWBookman-Light", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWBookman-LightItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWBookman-LightItalic", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWGothic-Book.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWGothic-Book", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWGothic-BookOblique.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWGothic-BookOblique", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWGothic-Demi.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWGothic-Demi", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/URWGothic-DemiOblique.t1", dest: "share/ghostscript/10.05.1/Resource/Font/URWGothic-DemiOblique", mode: 0o644 },
      { exact: "usr/share/fonts/type1/urw-base35/Z003-MediumItalic.t1", dest: "share/ghostscript/10.05.1/Resource/Font/Z003-MediumItalic", mode: 0o644 },
      { exact: "usr/share/doc/fonts-urw-base35/copyright", dest: "LICENSES/fonts-urw-base35_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
      "https://snapshot.debian.org/file/94c35d1a75542ce0fdb4e49e66333b88961e6a5e/fonts-wqy-microhei_0.2.0-beta-4_all.deb",
    ],
    bytes: 1603588,
    sha256: "3fb0ff79033124b863bf9d28af56c62646d5b74774d26be0ce8a5beefe2fed55",
    pick: [
      { subtree: "usr/share/fonts/truetype/wqy", dest: "share/fonts/truetype/wqy" },
      { exact: "usr/share/doc/fonts-wqy-microhei/copyright", dest: "LICENSES/fonts-wqy-microhei_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://deb.debian.org/debian/pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
      "https://snapshot.debian.org/file/eaf1d2323f8bc668f4077eb5765041ecb3b3a6cb/fonts-wqy-zenhei_0.9.45-8_all.deb",
    ],
    bytes: 7478908,
    sha256: "cfed2c29164ff2f133e40ed2046610b172b8618d174840936ac4ec9b6fd668e7",
    pick: [
      { subtree: "usr/share/fonts/truetype/wqy", dest: "share/fonts/truetype/wqy" },
      { subtree: "etc/fonts/conf.avail", dest: "etc/fonts/conf.avail" },
      { exact: "usr/share/doc/fonts-wqy-zenhei/copyright", dest: "LICENSES/fonts-wqy-zenhei_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://deb.debian.org/debian/pool/main/g/gcc-14/gcc-14-base_14.2.0-19_arm64.deb",
      "https://snapshot.debian.org/file/87c09e6876e5e1f88c9ed4a8bb7d1bbaaf2b77f8/gcc-14-base_14.2.0-19_arm64.deb",
    ],
    bytes: 49444,
    sha256: "34ee90679b018c0e64234747a4c4c0ae6b7f63541115037465a8627c2dfbc594",
    pick: [
      { exact: "usr/share/doc/gcc-14-base/copyright", dest: "LICENSES/gcc-14-base_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/g/ghostscript/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/72e518cc159e2e702cef73c0f0bd05ed00f6e5f3/ghostscript_10.05.1~dfsg-1+deb13u3_arm64.deb",
    ],
    bytes: 50704,
    sha256: "2cad3dde61ab1ddb094d1fedb5dacd71453361c95ae4fb623873edb508411683",
    pick: [
      { exact: "usr/bin/gs", dest: "bin/gs", mode: 0o755 },
      { exact: "usr/share/doc/ghostscript/copyright", dest: "LICENSES/ghostscript_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/i/imagemagick/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
      "https://snapshot.debian.org/file/af817dce7e832893846be707ec2527e7142963b3/imagemagick-7-common_7.1.1.43+dfsg1-1+deb13u15_all.deb",
    ],
    bytes: 84344,
    sha256: "92ce51a2ec6cfa4958ceacb6d5c5a249f61c47a5575a007910197fd1d82b452a",
    pick: [
      { subtree: "etc/ImageMagick-7", dest: "etc/ImageMagick-7", exclude: ["policy.xml", "delegates.xml", "type.xml"] },
      { exact: "usr/share/ImageMagick-7/english.xml", dest: "share/ImageMagick-7/english.xml", mode: 0o644 },
      { exact: "usr/share/ImageMagick-7/locale.xml", dest: "share/ImageMagick-7/locale.xml", mode: 0o644 },
      { exact: "usr/share/doc/imagemagick-7-common/copyright", dest: "LICENSES/imagemagick-7-common_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/i/imagemagick/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://snapshot.debian.org/file/bb895b03e6f7c145b9dc3856da0f9465d1ebac6b/imagemagick-7.q16_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    ],
    bytes: 743124,
    sha256: "7295ef097edc80d2445365eeb5930e0c4303878e8b4e848fa4ea7ff6e832df1e",
    pick: [
      { exact: "usr/bin/magick-im7.q16", dest: "bin/magick", mode: 0o755 },
      { exact: "usr/share/doc/imagemagick-7.q16/copyright", dest: "LICENSES/imagemagick-7.q16_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/a/aom/libaom3_3.12.1-1+deb13u1_arm64.deb",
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
    file: "pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://deb.debian.org/debian/pool/main/a/avahi/libavahi-client3_0.8-16_arm64.deb",
      "https://snapshot.debian.org/file/19d4a0d2fc8f831d4fb3de8170f27d04262ea3d2/libavahi-client3_0.8-16_arm64.deb",
    ],
    bytes: 46740,
    sha256: "aad7c1a4f0e8b9131881ebdd61150bb9e15f11534aafe4877e61fefc266f1586",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libavahi-client.so.3.2.9", dest: "lib/libavahi-client.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libavahi-client3/copyright", dest: "LICENSES/libavahi-client3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://deb.debian.org/debian/pool/main/a/avahi/libavahi-common3_0.8-16_arm64.deb",
      "https://snapshot.debian.org/file/4634099f51491d9077f6a95fbde33c3af466e533/libavahi-common3_0.8-16_arm64.deb",
    ],
    bytes: 43340,
    sha256: "495d3502dbaed9e71c54cd0030fd135d62140b7c780620cc14a0a8a615adda14",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libavahi-common.so.3.5.4", dest: "lib/libavahi-common.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libavahi-common3/copyright", dest: "LICENSES/libavahi-common3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libblkid1_2.41.5-0+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/9f696b0017a347f60e6fad4e19865012a4219e94/libblkid1_2.41.5-0+deb13u1_arm64.deb",
    ],
    bytes: 166472,
    sha256: "d7d122b4c7a0a8ae6135a1687c9c4ce80a88f9e498c01998f634dd32caab9016",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libblkid.so.1.1.0", dest: "lib/libblkid.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libblkid1/copyright", dest: "LICENSES/libblkid1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/b/brotli/libbrotli1_1.1.0-2+deb13u1_arm64.deb",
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
    file: "pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/c/cairo/libcairo2_1.18.4-1+b1_arm64.deb",
      "https://snapshot.debian.org/file/cfe1aa671eecc7e39d6505819286de0de37b8c8d/libcairo2_1.18.4-1+b1_arm64.deb",
    ],
    bytes: 483084,
    sha256: "de0e190f4566b51942387fb84fe85f064d23da896b8e2080930d53879a11630d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcairo.so.2.11804.4", dest: "lib/libcairo.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcairo2/copyright", dest: "LICENSES/libcairo2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://snapshot.debian.org/file/2f11f716354a7ab401a65d0779de2579965dca5d/libcap2_2.75-10+deb13u1+b3_arm64.deb",
    ],
    bytes: 28568,
    sha256: "863aa5b9cdf6f80010b48982d4639126b09a89eeef2c0c5c7be226297c811581",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcap.so.2.75", dest: "lib/libcap.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcap2/copyright", dest: "LICENSES/libcap2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://deb.debian.org/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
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
    file: "pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/c/cups/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/8dbae968fdef329347ccfb3bcb1d22d396322ef3/libcups2t64_2.4.10-3+deb13u1_arm64.deb",
    ],
    bytes: 235612,
    sha256: "db60b136533c89cda258785465f0db2d6e69241cca7fd3117c33e519843bd75e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcups.so.2", dest: "lib/libcups.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcups2t64/copyright", dest: "LICENSES/libcups2t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libd/libdatrie/libdatrie1_0.2.13-3+b1_arm64.deb",
      "https://snapshot.debian.org/file/9a90c350d5833791cf328acb183be02a40702b5c/libdatrie1_0.2.13-3+b1_arm64.deb",
    ],
    bytes: 37596,
    sha256: "d513d0602836c4df782c15dc9472c17ab5a815343aabc9ebe7dc9604c0acfaa0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdatrie.so.1.4.0", dest: "lib/libdatrie.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libdatrie1/copyright", dest: "LICENSES/libdatrie1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/d/dav1d/libdav1d7_1.5.1-1_arm64.deb",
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
    file: "pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/d/dbus/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/e0b3ef66d2cbbff49ba916e82263870c247e9598/libdbus-1-3_1.16.6-0+deb13u1_arm64.deb",
    ],
    bytes: 172340,
    sha256: "7d13d05db22254e52543a80774e1218ac0acb1a8cb95a492090467d60263c489",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdbus-1.so.3.38.5", dest: "lib/libdbus-1.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libdbus-1-3/copyright", dest: "LICENSES/libdbus-1-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libd/libde265/libde265-0_1.1.3-0+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/6033bd9b1b23093d726cfd855177f5bd287388f9/libde265-0_1.1.3-0+deb13u1_arm64.deb",
    ],
    bytes: 153604,
    sha256: "ae0dfd9166a2e6b9c6d795d6ec547eb9b9f56f9295b1ba0b87a350fcb1a7fa0c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libde265.so.0.2.3", dest: "lib/libde265.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libde265-0/copyright", dest: "LICENSES/libde265-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_arm64.deb",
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
    file: "pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/d/djvulibre/libdjvulibre21_3.5.28-2.2_arm64.deb",
      "https://snapshot.debian.org/file/b2e0e5e8c0b6bee03489bbc50386d2bfb5411b87/libdjvulibre21_3.5.28-2.2_arm64.deb",
    ],
    bytes: 538400,
    sha256: "85934a20ca3c5df2ebcdceddde4d861ccfdfb8aa9abc2f61c5f676e19603938c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdjvulibre.so.21.7.0", dest: "lib/libdjvulibre.so.21", mode: 0o755 },
      { exact: "usr/share/doc/libdjvulibre21/copyright", dest: "LICENSES/libdjvulibre21_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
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
    file: "pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/f/fftw3/libfftw3-double3_3.3.10-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/e8f968d0510c08b6a0918dfc633e6024efe71fd1/libfftw3-double3_3.3.10-2+b1_arm64.deb",
    ],
    bytes: 336668,
    sha256: "afdec5b3cdc381b1c9e80892ba12a054dbf6e529e8a8a518a8611064fdafaa0e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfftw3.so.3.6.10", dest: "lib/libfftw3.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libfftw3-double3/copyright", dest: "LICENSES/libfftw3-double3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/f/fontconfig/libfontconfig1_2.15.0-2.3_arm64.deb",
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
    file: "pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/f/freetype/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/218fd3daa2391ba367cdd38ff4f8f79f6b3757e1/libfreetype6_2.13.3+dfsg-1+deb13u1_arm64.deb",
    ],
    bytes: 422284,
    sha256: "0c426e83f1af816b9a4df9056fd2238463d1cd07969ee640965da9fb6ecaf107",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfreetype.so.6.20.2", dest: "lib/libfreetype.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libfreetype6/copyright", dest: "LICENSES/libfreetype6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/f/fribidi/libfribidi0_1.0.16-1_arm64.deb",
      "https://snapshot.debian.org/file/859b302ab5fde6d681e47510aced93ce59de4778/libfribidi0_1.0.16-1_arm64.deb",
    ],
    bytes: 26460,
    sha256: "5f5bfdf6ef126b0a38f8ebb8751cbbb845fe2cd4e1dd5258d241be243e09897f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfribidi.so.0.4.0", dest: "lib/libfribidi.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libfribidi0/copyright", dest: "LICENSES/libfribidi0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://deb.debian.org/debian/pool/main/g/glib2.0/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
      "https://snapshot.debian.org/file/f03f8c72728bd9bb77e96e90d7171e695ea079f1/libglib2.0-0t64_2.84.4-3~deb13u5_arm64.deb",
    ],
    bytes: 1428508,
    sha256: "d446f0ea85fb9dc411219ce861e59e5eabe1981c796918771a7d2aa97cc72481",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgio-2.0.so.0.8400.4", dest: "lib/libgio-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libglib-2.0.so.0.8400.4", dest: "lib/libglib-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libgmodule-2.0.so.0.8400.4", dest: "lib/libgmodule-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libgobject-2.0.so.0.8400.4", dest: "lib/libgobject-2.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libglib2.0-0t64/copyright", dest: "LICENSES/libglib2.0-0t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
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
    file: "pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/g/gnutls28/libgnutls30t64_3.8.9-3+deb13u4_arm64.deb",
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
      "https://mirrors.aliyun.com/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://deb.debian.org/debian/pool/main/g/gcc-14/libgomp1_14.2.0-19_arm64.deb",
      "https://snapshot.debian.org/file/a4c77962e01764215646ae523d4b1d4dde544e4a/libgomp1_14.2.0-19_arm64.deb",
    ],
    bytes: 123520,
    sha256: "43e84cb7971d8a4d8870cab6204e998ea4f23ee1339bb0ff556dd881bac82d25",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgomp.so.1.0.0", dest: "lib/libgomp.so.1", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/eac497eeb31c895ce4c509da482bda2c8ac81e3b/libgraphite2-3_1.3.14-2+deb13u1_arm64.deb",
    ],
    bytes: 70348,
    sha256: "b0c3414b113de62be1dc28fa2c899ac0856256e2f094d92c36c3275a5053311a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgraphite2.so.3.2.1", dest: "lib/libgraphite2.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libgraphite2-3/copyright", dest: "LICENSES/libgraphite2-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/g/ghostscript/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://snapshot.debian.org/file/7cc863b908124012078accbfde065faef0100c8a/libgs-common_10.05.1~dfsg-1+deb13u3_all.deb",
    ],
    bytes: 148352,
    sha256: "345d3eba04c00f652903e2aac59c5347ea74054e53fcf5d0dbc7500ea5e93a48",
    pick: [
      { subtree: "usr/share/color/icc/ghostscript", dest: "share/ghostscript/10.05.1/iccprofiles" },
      { exact: "usr/share/doc/libgs-common/copyright", dest: "LICENSES/libgs-common_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/g/ghostscript/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
      "https://snapshot.debian.org/file/5113f0e064fb0ae7ec1ffb24f00b70d2aeeeea70/libgs10_10.05.1~dfsg-1+deb13u3_arm64.deb",
    ],
    bytes: 2357324,
    sha256: "8361ebee8f50378e00e3ba668979a683b872126c03db9d5e1862a6cce2ccd91e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgs.so.10.05", dest: "lib/libgs.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libgs10/copyright", dest: "LICENSES/libgs10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/g/ghostscript/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
      "https://snapshot.debian.org/file/4d210db366083ea95488a8f1b647d6b7db01388b/libgs10-common_10.05.1~dfsg-1+deb13u3_all.deb",
    ],
    bytes: 479360,
    sha256: "d068356a8e7285cf8e74d2c66b3c198822570120704becf7211beed2f05c094f",
    pick: [
      { subtree: "usr/share/ghostscript/10.05.1/Resource", dest: "share/ghostscript/10.05.1/Resource", exclude: ["CMap", "CMap/**", "Font", "Font/**", "CIDFSubst", "CIDFSubst/**", "iccprofiles"] },
      { subtree: "usr/share/ghostscript/10.05.1/lib", dest: "share/ghostscript/10.05.1/lib" },
      { exact: "usr/share/doc/libgs10-common/copyright", dest: "LICENSES/libgs10-common_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libgssapi-krb5-2_1.21.3-5+deb13u2_arm64.deb",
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
    file: "pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/h/harfbuzz/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/ff64e910d0a569088c9b8f817c9772f216923e77/libharfbuzz0b_10.2.0-1+deb13u1_arm64.deb",
    ],
    bytes: 441932,
    sha256: "3ff928f981b54b491ee12e4cf68558cc5d61c652bdab276cd4c4c3fbbcee16ca",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libharfbuzz.so.0.61020.0", dest: "lib/libharfbuzz.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libharfbuzz0b/copyright", dest: "LICENSES/libharfbuzz0b_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/31352a6b2ae8074492963a0e90223ecbbe3994eb/libheif-plugin-aomdec_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 16876,
    sha256: "bd8e02b0f8ae6c185c414de5d82c1d3d4f786ab5be914f6572828c358859bfe7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-aomdec.so", dest: "lib/libheif/plugins/libheif-aomdec.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-aomdec/copyright", dest: "LICENSES/libheif-plugin-aomdec_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/d92257c4d9d44e149f0cc270367fb473792c285d/libheif-plugin-aomenc_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 30484,
    sha256: "bd3f3079f4beb775a40f50eb550cdd48f5d291cb5cecd8c3dc1e467c530619ae",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-aomenc.so", dest: "lib/libheif/plugins/libheif-aomenc.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-aomenc/copyright", dest: "LICENSES/libheif-plugin-aomenc_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/8e115dd37ee030be2f4d33a0b42e1ca3c5ad7b45/libheif-plugin-dav1d_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 22904,
    sha256: "126d68c9da8566a7eaaa5d870c6ef20bd897f858245b750583b966f53798926a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-dav1d.so", dest: "lib/libheif/plugins/libheif-dav1d.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-dav1d/copyright", dest: "LICENSES/libheif-plugin-dav1d_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/eafe2d646f11e301e84a32a972bb540be4fc23ca/libheif-plugin-jpegdec_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 16140,
    sha256: "92994a82da49b238dad8c36bb8ff9c19e72c366a11fd8abae2e8f1284c8aa4ad",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-jpegdec.so", dest: "lib/libheif/plugins/libheif-jpegdec.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-jpegdec/copyright", dest: "LICENSES/libheif-plugin-jpegdec_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/52ce2572a2077e8d77205d2d4d1f7cbcc63a13b3/libheif-plugin-jpegenc_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 15952,
    sha256: "53bbbea8ea842b7a5a66025b9d15b762d19128c7153568721748c45dbc06593a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-jpegenc.so", dest: "lib/libheif/plugins/libheif-jpegenc.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-jpegenc/copyright", dest: "LICENSES/libheif-plugin-jpegenc_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/b82058da3065ff7428d27162e6501ba490d11fab/libheif-plugin-libde265_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 21116,
    sha256: "d5a4bbd092497225849e05e46f6506b67603f69ad06e97a9662a92cefafe6092",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-libde265.so", dest: "lib/libheif/plugins/libheif-libde265.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-libde265/copyright", dest: "LICENSES/libheif-plugin-libde265_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/33b720363fee8da49032bf6fb53d1675501d3a24/libheif-plugin-x265_1.23.7-2~deb13u1_arm64.deb",
    ],
    bytes: 27732,
    sha256: "b66da01f3ebbfb73d2ee6d3a2ca8c115ead6a47cebc1b46144c0db0c0ff22736",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libheif/plugins/libheif-x265.so", dest: "lib/libheif/plugins/libheif-x265.so", mode: 0o755 },
      { exact: "usr/share/doc/libheif-plugin-x265/copyright", dest: "LICENSES/libheif-plugin-x265_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libh/libheif/libheif1_1.23.7-2~deb13u1_arm64.deb",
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
      "https://mirrors.aliyun.com/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/n/nettle/libhogweed6t64_3.10.1-1_arm64.deb",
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
    file: "pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libi/libice/libice6_1.1.1-1_arm64.deb",
      "https://snapshot.debian.org/file/2c32ba01093f5bd889f96d3a0902566b6c033bfb/libice6_1.1.1-1_arm64.deb",
    ],
    bytes: 62148,
    sha256: "048874f2296660a5e925844635f4d050cb054e7d3459cb15b4c30afb113fbecb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libICE.so.6.3.0", dest: "lib/libICE.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libice6/copyright", dest: "LICENSES/libice6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libi/libidn/libidn12_1.43-1_arm64.deb",
      "https://snapshot.debian.org/file/8da700618ddbfb095254217c6418b19abe7813c6/libidn12_1.43-1_arm64.deb",
    ],
    bytes: 47180,
    sha256: "064baf9620ae19823c1fec373dddde0b68f70754e434a2ad367f50b3649dcc48",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libidn.so.12.6.6", dest: "lib/libidn.so.12", mode: 0o755 },
      { exact: "usr/share/doc/libidn12/copyright", dest: "LICENSES/libidn12_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libi/libidn2/libidn2-0_2.3.8-2_arm64.deb",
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
    file: "pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/i/ijs/libijs-0.35_0.35-15.2_arm64.deb",
      "https://snapshot.debian.org/file/fb9038d20a4cc41302797b7652cb8f4103959243/libijs-0.35_0.35-15.2_arm64.deb",
    ],
    bytes: 14564,
    sha256: "5c420438efd19cef98634f43dca4fd9166e9768503090d2af2c4f72bedd846b9",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libijs-0.35.so", dest: "lib/libijs-0.35.so", mode: 0o755 },
      { exact: "usr/share/doc/libijs-0.35/copyright", dest: "LICENSES/libijs-0.35_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/i/imath/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
      "https://snapshot.debian.org/file/7d9775582b3f7b7db94591c85ca2526d5759c8bb/libimath-3-1-29t64_3.1.12-1+b3_arm64.deb",
    ],
    bytes: 37972,
    sha256: "924d8126ef2360ca4ea8d56bbf75553803d72b7b49c8dd5f992e65026de69d80",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libImath-3_1.so.29.11.0", dest: "lib/libImath-3_1.so.29", mode: 0o755 },
      { exact: "usr/share/doc/libimath-3-1-29t64/copyright", dest: "LICENSES/libimath-3-1-29t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/j/jbigkit/libjbig0_2.1-6.1+b2_arm64.deb",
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
    file: "pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/j/jbig2dec/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/0bb5332829a2a3669e58e93b900c698cbd4f08f9/libjbig2dec0_0.20-1+deb13u1_arm64.deb",
    ],
    bytes: 59880,
    sha256: "9dce9b15737e5f76595b698482881e90a38369d18e1589587eab5f255513514a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjbig2dec.so.0.0.0", dest: "lib/libjbig2dec.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libjbig2dec0/copyright", dest: "LICENSES/libjbig2dec0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.1.5-4_arm64.deb",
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
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libk5crypto3_1.21.3-5+deb13u2_arm64.deb",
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
      "https://mirrors.aliyun.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://deb.debian.org/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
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
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5-3_1.21.3-5+deb13u2_arm64.deb",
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
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/k/krb5/libkrb5support0_1.21.3-5+deb13u2_arm64.deb",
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
    file: "pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/l/lcms2/liblcms2-2_2.16-2+deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/9f15dfc3e0cff9948bb6598f793cc42931095a46/liblcms2-2_2.16-2+deb13u2_arm64.deb",
    ],
    bytes: 151540,
    sha256: "6636997fc488327a8d0951a038df6e5178a52b3f5e5cc2386d42655621f5672d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblcms2.so.2.0.16", dest: "lib/liblcms2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/liblcms2-2/copyright", dest: "LICENSES/liblcms2-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
      "https://deb.debian.org/debian/pool/main/l/lerc/liblerc4_4.0.0+ds-5_arm64.deb",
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
    file: "pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libl/liblqr/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
      "https://snapshot.debian.org/file/1aca20e75c972c7165469e6741b36870e81f55fe/liblqr-1-0_0.4.2-2.1+b2_arm64.deb",
    ],
    bytes: 26984,
    sha256: "5d09916f6af1096bfd4d23b092c4072eb29dfc020c821bf1e073118bdbc4d4dd",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblqr-1.so.0.3.2", dest: "lib/liblqr-1.so.0", mode: 0o755 },
      { exact: "usr/share/doc/liblqr-1-0/copyright", dest: "LICENSES/liblqr-1-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libt/libtool/libltdl7_2.5.4-4_arm64.deb",
      "https://snapshot.debian.org/file/58133ff8c1c1686c00d8d48ad4100026831555c8/libltdl7_2.5.4-4_arm64.deb",
    ],
    bytes: 414952,
    sha256: "f8877edda0d64026421de4e73c306903be05cf291721c6d0b9dee01af2445180",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libltdl.so.7.3.3", dest: "lib/libltdl.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libltdl7/copyright", dest: "LICENSES/libltdl7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://snapshot.debian.org/file/140f418da634ebd11bd0c534b7417f119b9097f1/libmagickcore-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    ],
    bytes: 1677488,
    sha256: "be0838ded71160f5734ef3916476a6f15c81347962964410f8f9916de85138e4",
    pick: [
      { subtree: "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/coders", dest: "lib/ImageMagick-7.1.1/modules-Q16/coders" },
      { subtree: "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/filters", dest: "lib/ImageMagick-7.1.1/modules-Q16/filters" },
      { exact: "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/config-Q16/configure.xml", dest: "lib/ImageMagick-7.1.1/config-Q16/configure.xml", mode: 0o644 },
      { exact: "usr/lib/aarch64-linux-gnu/libMagickCore-7.Q16.so.10.0.2", dest: "lib/libMagickCore-7.Q16.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libmagickcore-7.q16-10/copyright", dest: "LICENSES/libmagickcore-7.q16-10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/i/imagemagick/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://snapshot.debian.org/file/df47ace5d39e737a5a511207e63038239534e02e/libmagickcore-7.q16-10-extra_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    ],
    bytes: 85952,
    sha256: "684df413d6148cf54a1de76fa2053f7fd39b300ee48563e6a6915e500b379b9c",
    pick: [
      { subtree: "usr/lib/aarch64-linux-gnu/ImageMagick-7.1.1/modules-Q16/coders", dest: "lib/ImageMagick-7.1.1/modules-Q16/coders" },
      { exact: "usr/share/doc/libmagickcore-7.q16-10-extra/copyright", dest: "LICENSES/libmagickcore-7.q16-10-extra_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/i/imagemagick/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
      "https://snapshot.debian.org/file/4878ee1fc64fb33fc97b05ead45ba0fa6c6aa8b4/libmagickwand-7.q16-10_7.1.1.43+dfsg1-1+deb13u15_arm64.deb",
    ],
    bytes: 286344,
    sha256: "100515c858274dfa79efcac6721747dc7f691ca569573a5468ba50b126baec3d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libMagickWand-7.Q16.so.10.0.2", dest: "lib/libMagickWand-7.Q16.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libmagickwand-7.q16-10/copyright", dest: "LICENSES/libmagickwand-7.q16-10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libmount1_2.41.5-0+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/be681b8a439475a222cf782d1ad6e8ba88adc0d7/libmount1_2.41.5-0+deb13u1_arm64.deb",
    ],
    bytes: 200668,
    sha256: "14e2d555459f3c0b1442bb49dd2d266ea202a003198c86f65508a1dbfaa18732",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmount.so.1.1.0", dest: "lib/libmount.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libmount1/copyright", dest: "LICENSES/libmount1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/n/nettle/libnettle8t64_3.10.1-1_arm64.deb",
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
    file: "pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://snapshot.debian.org/file/7dbd3f22d035491b4512c40a2e8f04ffa51b405a/libnuma1_2.0.19-1_arm64.deb",
    ],
    bytes: 21612,
    sha256: "23bd0d4ecdc8cb44438791c10aab969bc9eb11a4b635aae573376c4e23994ff5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnuma.so.1.0.0", dest: "lib/libnuma.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libnuma1/copyright", dest: "LICENSES/libnuma1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/o/openexr/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/09887e9e278055210e82815467c5ec23eea79a94/libopenexr-3-1-30_3.2.12-1~deb13u2_arm64.deb",
    ],
    bytes: 913380,
    sha256: "907a9deccec424d9f381d740bf30cdd7f4c7577f7b3b16541a8cd9b06cbb77e2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libIex-3_1.so.30.3.2.12", dest: "lib/libIex-3_1.so.30", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libIlmThread-3_1.so.30.3.2.12", dest: "lib/libIlmThread-3_1.so.30", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libOpenEXR-3_1.so.30.3.2.12", dest: "lib/libOpenEXR-3_1.so.30", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libOpenEXRCore-3_1.so.30.3.2.12", dest: "lib/libOpenEXRCore-3_1.so.30", mode: 0o755 },
      { exact: "usr/share/doc/libopenexr-3-1-30/copyright", dest: "LICENSES/libopenexr-3-1-30_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/o/openjpeg2/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
      "https://snapshot.debian.org/file/6aed8fdf5c8fcd01c112e73a8e1a9fc1760358de/libopenjp2-7_2.5.3-2.1~deb13u2_arm64.deb",
    ],
    bytes: 189464,
    sha256: "e27f4d03d4b5836473be3210b16567aa9435a337f8c4537868773a123f9c9e57",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libopenjp2.so.2.5.3", dest: "lib/libopenjp2.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libopenjp2-7/copyright", dest: "LICENSES/libopenjp2-7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/p/p11-kit/libp11-kit0_0.25.5-3_arm64.deb",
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
    file: "pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/p/pango1.0/libpango-1.0-0_1.56.3-1_arm64.deb",
      "https://snapshot.debian.org/file/26548692f07ae5fa7c5ae1d33e61110e919668fe/libpango-1.0-0_1.56.3-1_arm64.deb",
    ],
    bytes: 212956,
    sha256: "5c5c6061afdff84a76418c9c2cf8bd4f3b6174aa7bf39ddf58bfa7702a59d3f2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpango-1.0.so.0.5600.3", dest: "lib/libpango-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpango-1.0-0/copyright", dest: "LICENSES/libpango-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/p/pango1.0/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
      "https://snapshot.debian.org/file/50bdd7eba1bdcbff2836a9e71f18d24d69b2d834/libpangocairo-1.0-0_1.56.3-1_arm64.deb",
    ],
    bytes: 33676,
    sha256: "1bb68c8dfa0f829cf9834a2dec4af49f82a8dd211e3a9c1fa0446b3f32fa6991",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpangocairo-1.0.so.0.5600.3", dest: "lib/libpangocairo-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpangocairo-1.0-0/copyright", dest: "LICENSES/libpangocairo-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/p/pango1.0/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
      "https://snapshot.debian.org/file/968afdd0724d684ee99c014db39ecf7312706a99/libpangoft2-1.0-0_1.56.3-1_arm64.deb",
    ],
    bytes: 52940,
    sha256: "f0e32d579c7b40dee0ed43355dd832857cf5d477cfb50b0bda56097eca8a81c0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpangoft2-1.0.so.0.5600.3", dest: "lib/libpangoft2-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpangoft2-1.0-0/copyright", dest: "LICENSES/libpangoft2-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libp/libpaper/libpaper2_2.2.5-0.3+b2_arm64.deb",
      "https://snapshot.debian.org/file/9231a64a302be2c00270a964340e407c23650415/libpaper2_2.2.5-0.3+b2_arm64.deb",
    ],
    bytes: 16640,
    sha256: "a5fbafa769017b5b2e0b4f967ca1fd33d3dc72228e7a1626df7c7f4d6acc56a7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpaper.so.2.2.5", dest: "lib/libpaper.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libpaper2/copyright", dest: "LICENSES/libpaper2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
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
    file: "pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/p/pixman/libpixman-1-0_0.44.0-3_arm64.deb",
      "https://snapshot.debian.org/file/27ea3a1ea6b1e8a07714747bb0a984f1bf72e478/libpixman-1-0_0.44.0-3_arm64.deb",
    ],
    bytes: 168440,
    sha256: "b502cd8b1ece222f42b44c42c33a300d84152c20089660167b9422ad2ebb6132",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpixman-1.so.0.44.0", dest: "lib/libpixman-1.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpixman-1-0/copyright", dest: "LICENSES/libpixman-1-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libp/libpng1.6/libpng16-16t64_1.6.48-1+deb13u6_arm64.deb",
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
    file: "pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libr/libraw/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/833b81eb1798a24cf99f2ca887fec5a9ded2b5a9/libraw23t64_0.21.4-2+deb13u1_arm64.deb",
    ],
    bytes: 371216,
    sha256: "4f66673dc192d1bc0d555e463b7ba78aeb608854e0568a79670fd32a5b279f3b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libraw_r.so.23.0.0", dest: "lib/libraw_r.so.23", mode: 0o755 },
      { exact: "usr/share/doc/libraw23t64/copyright", dest: "LICENSES/libraw23t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://snapshot.debian.org/file/fb4a4673feba6e9418143e9bf3f43743f94bb494/libselinux1_3.8.1-1_arm64.deb",
    ],
    bytes: 79352,
    sha256: "fc13da4c7783b8f4361d92ef1045931f298d1b0ac78ed1a85c2232615f49fc6f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libselinux.so.1", dest: "lib/libselinux.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libselinux1/copyright", dest: "LICENSES/libselinux1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libsharpyuv0_1.5.0-0.1_arm64.deb",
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
    file: "pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libs/libsm/libsm6_1.2.6-1_arm64.deb",
      "https://snapshot.debian.org/file/82dd5d4608ec93b25819550c7583df5b2d1b1484/libsm6_1.2.6-1_arm64.deb",
    ],
    bytes: 36364,
    sha256: "4906619bbec923da6808cb7e4e817a7667d13cd43bc7d98c77702a03bb103f42",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libSM.so.6.0.1", dest: "lib/libSM.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libsm6/copyright", dest: "LICENSES/libsm6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/s/systemd/libsystemd0_257.13-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/12182690ab7a5cafb5bfe829891b8e145e85910c/libsystemd0_257.13-1~deb13u1_arm64.deb",
    ],
    bytes: 422500,
    sha256: "d2f63c408549c29eaefb6f4c948393edce99f45ee8e43c991391bef63fb7d54b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsystemd.so.0.40.0", dest: "lib/libsystemd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libsystemd0/copyright", dest: "LICENSES/libsystemd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.20.0-2+deb13u1_arm64.deb",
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
    file: "pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libt/libthai/libthai0_0.1.29-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/3f532d9e26f6a509fe9f1c594019523e96d364e2/libthai0_0.1.29-2+b1_arm64.deb",
    ],
    bytes: 48440,
    sha256: "4ea5b9d09449023a30e4d5237b8a69e19d6b3e576e36570818c87a093e2b5eec",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libthai.so.0.3.1", dest: "lib/libthai.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libthai0/copyright", dest: "LICENSES/libthai0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/t/tiff/libtiff6_4.7.0-3+deb13u3_arm64.deb",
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
    file: "pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libu/libunistring/libunistring5_1.3-2_arm64.deb",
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
    file: "pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libuuid1_2.41.5-0+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/1ad299a5af2ee4ca4fbfafaf32cc83b09bf937c7/libuuid1_2.41.5-0+deb13u1_arm64.deb",
    ],
    bytes: 37648,
    sha256: "448ad6b190184dbff24508ef2eda88bd737a5ffc0f9750eb779fcf9885292bea",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libuuid.so.1.3.0", dest: "lib/libuuid.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libuuid1/copyright", dest: "LICENSES/libuuid1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libwebp7_1.5.0-0.1_arm64.deb",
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
    file: "pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libwebpdemux2_1.5.0-0.1_arm64.deb",
      "https://snapshot.debian.org/file/ed610b83b22b340a751a53b87f7fcf804e48c0d7/libwebpdemux2_1.5.0-0.1_arm64.deb",
    ],
    bytes: 113008,
    sha256: "3ce742d0420c9b4c7f875a150eebed63e2e2fb1c7191edb0bdd482c28cc52f51",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebpdemux.so.2.0.16", dest: "lib/libwebpdemux.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libwebpdemux2/copyright", dest: "LICENSES/libwebpdemux2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libw/libwebp/libwebpmux3_1.5.0-0.1_arm64.deb",
      "https://snapshot.debian.org/file/54127f2cdf7899ff6d414ed0412ad74a4fcdb945/libwebpmux3_1.5.0-0.1_arm64.deb",
    ],
    bytes: 124504,
    sha256: "84a98af076003c5a502afb95b2a1412e14dbe029e10272ddcdf2ac6f75d8c0d1",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebpmux.so.3.1.1", dest: "lib/libwebpmux.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libwebpmux3/copyright", dest: "LICENSES/libwebpmux3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libw/libwmf/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
      "https://snapshot.debian.org/file/1752f45320da3dd924ddf1085b3651b655872f11/libwmflite-0.2-7_0.2.13-1.1+b3_arm64.deb",
    ],
    bytes: 71980,
    sha256: "9e1e53c57ce99b132d9b6d159dcad600b45389503dd183a874c6b8636a514202",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwmflite-0.2.so.7.0.6", dest: "lib/libwmflite-0.2.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libwmflite-0.2-7/copyright", dest: "LICENSES/libwmflite-0.2-7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libx11/libx11-6_1.8.12-1_arm64.deb",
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
    file: "pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://deb.debian.org/debian/pool/main/libx/libx11/libx11-data_1.8.12-1_all.deb",
      "https://snapshot.debian.org/file/7791f7c6ff038c7fad4677f8ce9be34d80f25284/libx11-data_1.8.12-1_all.deb",
    ],
    bytes: 343072,
    sha256: "c54f87069888f80ba4da586da6147d74c7598ccdd8b90906dbc4271fa414c738",
    pick: [
      { exact: "usr/share/X11/XErrorDB", dest: "share/X11/XErrorDB", mode: 0o644 },
      { exact: "usr/share/doc/libx11-data/copyright", dest: "LICENSES/libx11-data_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/x/x265/libx265-215_4.1-2_arm64.deb",
      "https://snapshot.debian.org/file/3216747749acba082e75bde90eae0235232bb78c/libx265-215_4.1-2_arm64.deb",
    ],
    bytes: 1856972,
    sha256: "c786ffe37393781b39fa99100aaa93891436dc0d8e0a4a5209cc1102679ebe22",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libx265.so.215", dest: "lib/libx265.so.215", mode: 0o755 },
      { exact: "usr/share/doc/libx265-215/copyright", dest: "LICENSES/libx265-215_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxau/libxau6_1.0.11-1_arm64.deb",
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
    file: "pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxcb/libxcb-render0_1.17.0-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/676542e987e4de116e1088ea6472a26a3a5e5717/libxcb-render0_1.17.0-2+b1_arm64.deb",
    ],
    bytes: 114896,
    sha256: "7d6faf0afad0b27a047bbf320bf80999e94b7e6a0f73e42069e8b08958910466",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb-render.so.0.0.0", dest: "lib/libxcb-render.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libxcb-render0/copyright", dest: "LICENSES/libxcb-render0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxcb/libxcb-shm0_1.17.0-2+b1_arm64.deb",
      "https://snapshot.debian.org/file/e1b950f41398e3d562a13ff456b19065c2581589/libxcb-shm0_1.17.0-2+b1_arm64.deb",
    ],
    bytes: 105480,
    sha256: "e9e871dc5d2f9265eb5d3028f0d0545cb6f8b748a68997b4c43f5a9416c7ead7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb-shm.so.0.0.0", dest: "lib/libxcb-shm.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libxcb-shm0/copyright", dest: "LICENSES/libxcb-shm0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxcb/libxcb1_1.17.0-2+b1_arm64.deb",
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
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.5-1_arm64.deb",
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
    file: "pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxext/libxext6_1.3.4-1+b3_arm64.deb",
      "https://snapshot.debian.org/file/50fcb7a2147f0adaef17b4ac06560dafe4db4bf2/libxext6_1.3.4-1+b3_arm64.deb",
    ],
    bytes: 49244,
    sha256: "27cf208c6d2924b22ed3b9ceff304b992e1f07ef7b0ef00239585595581dac99",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXext.so.6.4.0", dest: "lib/libXext.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxext6/copyright", dest: "LICENSES/libxext6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://deb.debian.org/debian-security/pool/updates/main/libx/libxml2/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/0e19b12ad8685aabdd6c26baff8bed0cc5b5580a/libxml2_2.12.7+dfsg+really2.9.14-2.1+deb13u1_arm64.deb",
    ],
    bytes: 631164,
    sha256: "32baac0386190ff9d0a3994dcb6c18048dff90b69fb0c10861add5efc6c7c8f5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxml2.so.2.9.14", dest: "lib/libxml2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libxml2/copyright", dest: "LICENSES/libxml2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxrender/libxrender1_0.9.12-1_arm64.deb",
      "https://snapshot.debian.org/file/550f124ce116dca504d2e3894963e5a1350fceed/libxrender1_0.9.12-1_arm64.deb",
    ],
    bytes: 27024,
    sha256: "28396c96e460288d5851913121b053609f7ff34f996d78d7a38c1d2b6ab9f006",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXrender.so.1.3.0", dest: "lib/libXrender.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxrender1/copyright", dest: "LICENSES/libxrender1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://deb.debian.org/debian/pool/main/libx/libxt/libxt6t64_1.2.1-1.2+b2_arm64.deb",
      "https://snapshot.debian.org/file/a19d784bea1124d90c421e5af297618722273719/libxt6t64_1.2.1-1.2+b2_arm64.deb",
    ],
    bytes: 173304,
    sha256: "5890026a20d10d0e3c031b93d0b831d398b38f66f15f351035c802beaa6d726a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXt.so.6.0.0", dest: "lib/libXt.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxt6t64/copyright", dest: "LICENSES/libxt6t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
    urls: [
      "https://mirrors.aliyun.com/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://mirrors.cloud.tencent.com/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://deb.debian.org/debian/pool/main/p/poppler-data/poppler-data_0.4.12-1_all.deb",
      "https://snapshot.debian.org/file/bd1f74fba824e8172dbc4ef93106e660016ba57d/poppler-data_0.4.12-1_all.deb",
    ],
    bytes: 1601364,
    sha256: "7951512a24fc4ea05c246a0f9891dd1ec9844a886de6550ebd8c50e57db5441d",
    pick: [
      { subtree: "usr/share/poppler/cMap", dest: "share/ghostscript/10.05.1/Resource/CMap" },
      { subtree: "usr/share/poppler/cidToUnicode", dest: "share/poppler/cidToUnicode" },
      { subtree: "usr/share/poppler/nameToUnicode", dest: "share/poppler/nameToUnicode" },
      { subtree: "usr/share/poppler/unicodeMap", dest: "share/poppler/unicodeMap" },
      { subtree: "etc/ghostscript", dest: "etc/ghostscript" },
      { exact: "usr/share/doc/poppler-data/copyright", dest: "LICENSES/poppler-data_copyright", mode: 0o644 },
    ],
  },
];
