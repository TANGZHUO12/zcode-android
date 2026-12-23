// 外置 Pandoc（Debian 13 trixie 官方包，动态 glibc arm64）的包清单：7 个 .deb，装的时候在设备上逐包下载、
// 校验、只取要的文件（和 curl / PHP / ImageMagick / SSH 同一个装法，archive: "deb-pick"）。不自己托管，不用任何私有存储。
//
// 由 tools/build-pandoc-packages.py 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：
//   python3 -I tools/build-pandoc-packages.py                     生成（缓存里没有的 .deb 从官方源 / 镜像下载）
//   python3 -I tools/build-pandoc-packages.py --check             只核对、不联网、不写：产物和现在重新算出来的一字不差
//   python3 -I tools/build-pandoc-packages.py --verify-sources    联网核每个来源（HEAD / 小请求核状态和字节数；加 --verify-sources-download 整个下回来核 sha256）
//
// 版本钉死：pandoc 3.1.11.1+ds-2（上游 3.1.11.1；glibc 2.41 符号上限，实际最高要 GLIBC_2.38；
//   引擎的 engine/glibc241 提供 libc / 加载器 / libm / libz，不再取）+ pandoc-data 3.1.11.1-3（模板和 reference 文档）
//   + 5 个运行时库包：libffi8 3.4.8-2、libgmp10 2:6.3.0+dfsg-3、liblua5.4-0 5.4.7-1+b2、libnuma1 2.0.19-1、libyaml-0-2 0.2.5-2。
// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。
// 来源顺序：官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot（按文件 SHA1 兜底）。哪个来源下回来的都照样按 bytes / sha256 核对。
// NEEDED 闭包：pandoc 要 libm.so.6、libz.so.1、libyaml-0.so.2、liblua5.4.so.0、libgmp.so.10、libc.so.6、libffi.so.8、libnuma.so.1；其中 libc.so.6、libm.so.6、libz.so.1
//   由 glibc241 提供，其余 5 个从各库包取真文件按 NEEDED 名落到 lib/；5 个库自己的 NEEDED 也都落在这两处。
//
// 装好之后的布局（files/cli/pandoc/）：
//   bin/pandoc                      主程序（usr/bin/pandoc，203.2 MB，动态链接，PT_INTERP /lib/ld-linux-aarch64.so.1）
//   lib/<NEEDED 名>                 5 个依赖库平铺：lib/libffi.so.8、lib/libgmp.so.10、lib/liblua5.4.so.0、lib/libnuma.so.1、lib/libyaml-0.so.2（glibc241 那套已有的不收）
//   usr/share/pandoc/data/**   模板、reference 文档（docx / pptx / odt）、翻译、default.csl 等 177 个文件（按包内原路径落盘）
//   LICENSES/<包>_copyright         7 个包的 copyright 原文（从包里取）
//   LICENSES/ 里另有：GPL-2、GPL-3、LGPL-2.1、LGPL-3、MPL-1.1 全文和 pandoc-upstream_COPYRIGHT / _COPYING.md（附件）
//   usr/share/pandoc/data/templates/zcode.latex  从包里的 default.latex 改的中文模板（附件；去掉 lmodern，XeLaTeX 默认 CJKmainfont=FandolSong-Regular.otf 并配 Fandol 粗斜体）
//   usr/share/pandoc/data/docx/word/styles.xml  补了 w:eastAsia="宋体" 的 DOCX 样式（附件；包里那一份不取）
//   SOURCES.txt                     附件的来源说明（含完整的静态 Haskell + C 对应源码清单，不止两个顶层源码包）
//   Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data，所以数据按包内原路径落盘，必须靠清单条目的
//   redirect 把 /usr/share/pandoc 指到 {tool}/usr/share/pandoc（PANDOC_REDIRECT，垫片的 ZC_PATH_REDIRECT，和 PHP 的
//   /usr/share/zoneinfo 同一个做法）：真实 DOCX 已证明必须做重定向，单靠 --data-dir 不能替代 redirect。
//   默认数据目录路径常量 PANDOC_DEFAULT_DATA_DIR（及兼容别名 PANDOC_DATA_DIR）值都是 {tool}/usr/share/pandoc/data：
//   它是「默认数据目录的路径模板」，只是 JS 常量字符串，**不是环境变量名、不是环境变量值，也不是 --data-dir 的用户数据目录**！
//   默认数据目录由上面的 redirect 指到工具目录（编译期 /usr/share/pandoc/data 落在这）；--data-dir 改的是用户数据目录（默认在工具家），
//   不能替代 redirect；本清单不声明任何 PANDOC_* 环境变量，也不要往 env / cli_run 里传 PANDOC_DATA_DIR。
//
// 数字怎么来的（生成器从 .deb 里现算，不是估的）：
//   PANDOC_DOWNLOAD_BYTES = 27432972    7 个包在归档里的字节数之和（Packages 索引的 Size）。
//   PANDOC_PICK_BYTES = 214620934    从包里取的 190 个文件（按设备上 extractDebPick 的口径模拟 pick 命中的普通文件）。
//     = pandoc 213069001 + pandoc-data 402179 + 5 个库包 1149754。
//   PANDOC_PICK_FILES = 190    从包里取的 190 个文件。
//   附件 engine/cli/pandoc-support/：10 个文件（LICENSES 7 个、数据文件 2 个、SOURCES.txt），装的时候也落进工具目录。
//   PANDOC_INSTALLED_BYTES = 215236547    = 取件 214620934 + 附件 615613。
//   PANDOC_INSTALLED_FILES = 200    = 取件 190 + 附件 10。
//   PANDOC_PACKAGES_SHA256 = 037b440a53f12067cfc3c000067389170f7bdabe19d3697564a8344994b94be8
//     只含 7 个 .deb 的组指纹（file + sha256 拼接的 sha256）：仅作包集合标识，**不再单独用作 CATALOG / registry 的 sha256**。
//   PANDOC_SUPPORT_SHA256 = 88c2a345d39041dc5567b1aadb5c6cf2ec7a241f40e0195cf1d7181d8fb7dc96
//     全部附件（含 SOURCES.txt）逐文件「路径 sha256」的 sha256。
//   PANDOC_CONTENT_SHA256 = 5305248f62e8cfb5a3cc384986fdc681f3f821ea96798e551cedf13c05f546d1
//     安装内容指纹 = sha256(PANDOC_PACKAGES_SHA256 + 换行 + PANDOC_SUPPORT_SHA256 + 换行)。
//     CATALOG.sha256 和注册表 registry.sha256 都用它：support 模板 / 样式 / SOURCES 改了即使 version 没变，内容指纹也变，
//     该指纹只用于完整性/来源核对，不参与更新或附件修复判断；同 version 重复安装保持 already。
//   空间预检：PANDOC_DATA_TAR_PEAK_BYTES = 213176320（单包未压缩 data.tar 最大字节）；
//     PANDOC_UNPACK_PEAK_BYTES = 453678293（解完即删 deb 时 下载完成/解包步骤峰值最大值，不含旧目录与 100 MB 余量）。
//   6 个 ELF 都核过：AArch64、LOAD 段对齐 ≥ 0x4000（最小 0x10000）、没有 RPATH / RUNPATH、
//   符号版本不超上限（GLIBC 最高 GLIBC_2.38），NEEDED 闭包闭得上（lib/ 里的库 + glibc241）。
//
// 验证状态（详见 SOURCES.txt 第十一节；离线 check 与联网 --verify-sources 分开陈述，不混写）：
//   1. 离线静态核对（--check 每次实跑，不联网、不写文件）：7 包字节与 sha256、ELF NEEDED 闭包 / 16KB 对齐 / 符号版本、pick 模拟、许可与附件重算、
//      官方 .buildinfo 解析（其 .deb sha256 与本清单一致）+ 171 个 libghc-dev 源码闭包 + 二进制单元 ID 实证 + C 源码闭包核对。
//      --check 输出末尾如实打印运行时 glibcSourcesChecked=true/false（表示本次是否真核对了本地 engine/glibc241/SOURCES.txt）。
//   2. 联网 --verify-sources（单独命令，离线 --check 不含这一步，也不把离线通过当成 URL 可达证明）：逐 URL 实测全部清单来源；
//      最近一次在本生成机实测为 1147/1149 个地址通过（181 份 .dsc 内部哈希交叉核对 0 问题），2 个 raw.githubusercontent.com URL 因网络连接重置未过、
//      严格模式退出码 1（未通过）；同文件 api.github.com 官方备用 URL 已通过哈希核对。换网络环境以实际重跑输出为准。
//   3. 前期材料记录的真机验证（非本次重测）与本机未做项见 SOURCES.txt：本机未构建正式 APK、未操作设备；CJKmainfont 默认值改动后的真机 xelatex 编译、
//      设置安装与镜像切换、启停卸载、3 GB 看门狗与并发、超大 / 复杂文档与 pptx 版面均需验收。

export const PANDOC_VERSION = "3.1.11.1";
export const PANDOC_DEBIAN_VERSION = "3.1.11.1+ds-2";
export const PANDOC_DATA_VERSION = "3.1.11.1-3";
export const PANDOC_PACKAGES_SHA256 = "037b440a53f12067cfc3c000067389170f7bdabe19d3697564a8344994b94be8";
export const PANDOC_SUPPORT_SHA256 = "88c2a345d39041dc5567b1aadb5c6cf2ec7a241f40e0195cf1d7181d8fb7dc96";
export const PANDOC_CONTENT_SHA256 = "5305248f62e8cfb5a3cc384986fdc681f3f821ea96798e551cedf13c05f546d1";
export const PANDOC_DATA_TAR_PEAK_BYTES = 213176320;
export const PANDOC_UNPACK_PEAK_BYTES = 453678293;
export const PANDOC_SOURCE_MANIFEST_SHA256 = "af06bd3f3860d9b46942eeaa65b64d49bff3dc0fa6e3170cbe747fd289c4416f";
export const PANDOC_DOWNLOAD_BYTES = 27432972;
export const PANDOC_PICK_BYTES = 214620934;
export const PANDOC_PICK_FILES = 190;
export const PANDOC_SUPPORT_BYTES = 615613;
export const PANDOC_SUPPORT_FILES = 10;
export const PANDOC_INSTALLED_BYTES = 215236547;
export const PANDOC_INSTALLED_FILES = 200;
// 主线清单条目直接用：Debian 编的 pandoc 把数据目录写死成 /usr/share/pandoc/data，必须靠 redirect 指到工具目录里（垫片的 ZC_PATH_REDIRECT）。
export const PANDOC_REDIRECT = Object.freeze({ "/usr/share/pandoc": "{tool}/usr/share/pandoc" });
// 默认数据目录路径模板（非环境变量、非 --data-dir 值）：与 PANDOC_REDIRECT 配套；不能单独替代 redirect，也不作为环境变量传给工具。
export const PANDOC_DEFAULT_DATA_DIR = "{tool}/usr/share/pandoc/data";
// 兼容旧名别名：值与 PANDOC_DEFAULT_DATA_DIR 完全相同（默认数据目录路径常量，不是环境变量名）。
export const PANDOC_DATA_DIR = PANDOC_DEFAULT_DATA_DIR;

export const PANDOC_PACKAGES = [
  {
    file: "pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/p/pandoc/pandoc_3.1.11.1+ds-2_arm64.deb",
      "https://snapshot.debian.org/file/90dbc5e299375aa4a6a8aad5a3e87c788d034a2d/pandoc_3.1.11.1+ds-2_arm64.deb",
    ],
    bytes: 26212992,
    sha256: "07c935c85ded7751a75b56c67d4471741e3a9f77f81d93b16b6806284b36963d",
    pick: [
      { exact: "usr/bin/pandoc", dest: "bin/pandoc", mode: 0o755 },
      { exact: "usr/share/doc/pandoc/copyright", dest: "LICENSES/pandoc_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://mirrors.aliyun.com/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://mirrors.tencent.com/debian/pool/main/h/haskell-pandoc/pandoc-data_3.1.11.1-3_all.deb",
      "https://snapshot.debian.org/file/cfda157043304c867aa64eb8b8753aaac415a755/pandoc-data_3.1.11.1-3_all.deb",
    ],
    bytes: 458988,
    sha256: "68cd7e251886eb84a3865a0ac5fbe202fd464b66ce66d4c203e29657e669af84",
    pick: [
      { subtree: "usr/share/pandoc/data", exclude: ["docx/word/styles.xml"] },
      { exact: "usr/share/doc/pandoc-data/copyright", dest: "LICENSES/pandoc-data_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libf/libffi/libffi8_3.4.8-2_arm64.deb",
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
    file: "pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/g/gmp/libgmp10_6.3.0+dfsg-3_arm64.deb",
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
    file: "pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/l/lua5.4/liblua5.4-0_5.4.7-1+b2_arm64.deb",
      "https://snapshot.debian.org/file/809e0aee7cd0e82771c1f766415af728feb3f2c0/liblua5.4-0_5.4.7-1+b2_arm64.deb",
    ],
    bytes: 133868,
    sha256: "56c90caee447f0c9bc9390f822cb1d8ffd37e44041c736e2d8d86040c23547d8",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblua5.4.so.0.0.0", dest: "lib/liblua5.4.so.0", mode: 0o755 },
      { exact: "usr/share/doc/liblua5.4-0/copyright", dest: "LICENSES/liblua5.4-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/n/numactl/libnuma1_2.0.19-1_arm64.deb",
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
    file: "pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/liby/libyaml/libyaml-0-2_0.2.5-2_arm64.deb",
      "https://snapshot.debian.org/file/e9938f6d799596cd5b79fc0a93377008a9832b3f/libyaml-0-2_0.2.5-2_arm64.deb",
    ],
    bytes: 49164,
    sha256: "c81500b4c93e29ac28cdded7ec5bf9950c75f8c76c386669ccb6fb854c4daf72",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libyaml-0.so.2.0.9", dest: "lib/libyaml-0.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libyaml-0-2/copyright", dest: "LICENSES/libyaml-0-2_copyright", mode: 0o644 },
    ],
  },
];
